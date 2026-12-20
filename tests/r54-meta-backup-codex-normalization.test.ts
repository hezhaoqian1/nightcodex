import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { normalizeValidatedMetaProgress } from '../src/save/chronicle';
import {
  BACKUP_CODE_PREFIX,
  META_SCHEMA_VERSION,
  buildHubRunLoadout,
  computeBackupChecksum,
  computeMetaHash,
  evaluateMetaProgress,
  exportMetaBackupCode,
  importMetaBackupCode,
  importMetaBackupToStorage,
  isValidMetaProgress,
  loadMetaSave,
  saveMetaProgress,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import {
  createRun,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
} from '../src/sim/index';
import { buildBaseCampView } from '../src/ui/baseCampView';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public setCalls = 0;
  public removeCalls = 0;

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.store.delete(key);
  }
}

function encodeRawSignedBackupCode(payloadObj: unknown): string {
  const json = JSON.stringify(payloadObj);
  const b64url = Buffer.from(json, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  const checksum = computeBackupChecksum(BACKUP_CODE_PREFIX, b64url);
  return `${BACKUP_CODE_PREFIX}-${checksum}-${b64url}`;
}

function decodeRawBackupPayload(code: string): Record<string, unknown> {
  const parts = code.trim().split('-');
  expect(parts.length).toBe(3);
  const b64url = parts[2]!;
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const json = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(json) as Record<string, unknown>;
}

function buildValidMetaForCodex(
  pactedSpeciesIds: readonly string[],
  totalSpeciesCount: number,
  options?: {
    readonly content?: ContentPack;
    readonly extraUnknownEntries?: ReadonlyArray<{
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
    }>;
  },
): MetaProgress {
  const pack = options?.content ?? CONTENT_PACK;
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  for (const extra of options?.extraUnknownEntries ?? []) {
    entries[extra.speciesId] = {
      speciesId: extra.speciesId,
      seenCount: extra.seenCount,
      pactedCount: extra.pactedCount,
      discoveredAffixes: [],
    };
  }
  let pactedCount = 0;
  for (const key of Object.keys(entries)) {
    if ((entries[key]?.pactedCount ?? 0) > 0) {
      pactedCount += 1;
    }
  }
  const codex: CodexSnapshot = {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount,
    globalBonusBp:
      totalSpeciesCount > 0 ? Math.min(1000, Math.floor((pactedCount * 1000) / totalSpeciesCount)) : 0,
  };
  const base: MetaProgress = {
    codex,
    unlockedRelicIds: ['relic_night_lantern'],
    bestFloor: 5,
    runsCompleted: 1,
    runsAttempted: 2,
  };
  const evaluated = evaluateMetaProgress(base, pack);
  return {
    ...base,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedStarterIds: evaluated.unlockedStarterIds.slice(0, 3),
    selectedStartingRelicId: null,
    selectedDifficultyId: 'standard',
    lastRunSummary: {
      outcome: 'victory',
      floorReached: 5,
      maxFloors: 5,
      newlyPactedSpeciesIds: pactedSpeciesIds.slice(0, 1),
      battlesWon: 8,
      difficultyId: 'standard',
      deathCause: null,
      relicsCollected: 1,
      codexBoundBefore: Math.max(0, pactedCount - 1),
    },
    lastRunUnlocks: [],
  };
}

function expectedBonusPctFromBp(bp: number): { readonly pct: number; readonly label: string } {
  const pct = Math.round(Math.min(1000, bp) / 10) / 10;
  const label = Number.isInteger(pct) ? String(pct) : pct.toFixed(1).replace(/\.0$/, '');
  return { pct, label };
}

describe('[R54-1][P1] Meta backup codex totalSpeciesCount migration & anti-inflation normalization', () => {
  const authoritativeTotal = CONTENT_PACK.species.length;
  const allSpeciesIds = CONTENT_PACK.species.map((s) => s.id);

  it('upgrades legacy 72/72 NC1 backup to authoritative roster total and honest bp on replace AND merge (empty storage), matching BaseCampView & createRun', () => {
    expect(authoritativeTotal).toBe(CONTENT_PACK.species.length);
    expect(authoritativeTotal).toBeGreaterThanOrEqual(84);
    const legacy72Ids = allSpeciesIds.slice(0, 72);
    const legacy72Meta = buildValidMetaForCodex(legacy72Ids, 72);
    expect(legacy72Meta.codex.totalSpeciesCount).toBe(72);
    expect(legacy72Meta.codex.pactedSpeciesCount).toBe(72);
    expect(legacy72Meta.codex.globalBonusBp).toBe(1000);
    expect(isValidMetaProgress(legacy72Meta, { content: CONTENT_PACK })).toBe(true);

    // Raw NC1 code as exported by an older 72-species build
    const legacy72Code = encodeRawSignedBackupCode(legacy72Meta);
    const expected72Bp = Math.floor((72 * 1000) / authoritativeTotal);
    expect(expected72Bp).toBeGreaterThan(0);
    expect(expected72Bp).toBeLessThan(1000);

    // 1. importMetaBackupCode in replace mode
    const replaced = importMetaBackupCode(legacy72Code, undefined, {
      mode: 'replace',
      content: CONTENT_PACK,
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.meta.codex.pactedSpeciesCount).toBe(72);
    expect(replaced.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(replaced.meta.codex.globalBonusBp).toBe(expected72Bp);
    expect(isValidMetaProgress(replaced.meta, { content: CONTENT_PACK })).toBe(true);

    // 2. importMetaBackupCode in merge mode with existingMeta === undefined (empty storage)
    const mergedEmpty = importMetaBackupCode(legacy72Code, undefined, {
      mode: 'merge',
      content: CONTENT_PACK,
    });
    expect(mergedEmpty.ok).toBe(true);
    if (!mergedEmpty.ok) return;
    expect(mergedEmpty.meta.codex.pactedSpeciesCount).toBe(72);
    expect(mergedEmpty.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(mergedEmpty.meta.codex.globalBonusBp).toBe(expected72Bp);

    // 3. importMetaBackupToStorage in replace mode -> reload -> valid metaHash + normalized codex
    const replaceStorage = new MemoryStorage();
    const storedReplace = importMetaBackupToStorage(legacy72Code, replaceStorage, {
      mode: 'replace',
      content: CONTENT_PACK,
      now: () => 1797000000000,
    });
    expect(storedReplace.ok).toBe(true);
    if (!storedReplace.ok) return;
    expect(storedReplace.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(storedReplace.meta.codex.globalBonusBp).toBe(expected72Bp);

    const reloadedReplace = loadMetaSave(replaceStorage, { content: CONTENT_PACK });
    expect(reloadedReplace.status).toBe('ok');
    if (reloadedReplace.status !== 'ok') return;
    expect(reloadedReplace.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(reloadedReplace.data.metaHash).toBe(computeMetaHash(reloadedReplace.data));
    expect(reloadedReplace.data.codex.pactedSpeciesCount).toBe(72);
    expect(reloadedReplace.data.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(reloadedReplace.data.codex.globalBonusBp).toBe(expected72Bp);

    // 4. importMetaBackupToStorage in merge mode into empty storage -> reload -> valid metaHash + normalized codex
    const mergeEmptyStorage = new MemoryStorage();
    const storedMergeEmpty = importMetaBackupToStorage(legacy72Code, mergeEmptyStorage, {
      mode: 'merge',
      content: CONTENT_PACK,
      now: () => 1797000001000,
    });
    expect(storedMergeEmpty.ok).toBe(true);
    if (!storedMergeEmpty.ok) return;
    expect(storedMergeEmpty.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(storedMergeEmpty.meta.codex.globalBonusBp).toBe(expected72Bp);

    const reloadedMergeEmpty = loadMetaSave(mergeEmptyStorage, { content: CONTENT_PACK });
    expect(reloadedMergeEmpty.status).toBe('ok');
    if (reloadedMergeEmpty.status !== 'ok') return;
    expect(reloadedMergeEmpty.data.metaHash).toBe(computeMetaHash(reloadedMergeEmpty.data));
    expect(reloadedMergeEmpty.data.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(reloadedMergeEmpty.data.codex.globalBonusBp).toBe(expected72Bp);

    // 5. BaseCampView & sim createRun (resolveCarriedCodexBonusBp) agree cleanly — NO +10% inflation!
    const baseCampView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: reloadedReplace.data,
    });
    const expected72Bonus = expectedBonusPctFromBp(expected72Bp);
    expect(baseCampView.codexBoundCount).toBe(72);
    expect(baseCampView.codexTotalSpecies).toBe(authoritativeTotal);
    expect(baseCampView.globalBonusPct).toBe(expected72Bonus.pct);
    expect(baseCampView.globalBonusSummary).toContain(
      `+${expected72Bonus.label}%（72/${authoritativeTotal}，满谱 +10%）`,
    );
    expect(baseCampView.globalBonusSummary).not.toContain(`+10%（72/${authoritativeTotal}`);

    const liveRun = createRun(
      5401,
      buildHubRunLoadout(reloadedReplace.data, CONTENT_PACK, { maxFloors: 5 }),
    );
    expect(liveRun.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(liveRun.codex.globalBonusBp).toBe(expected72Bp);
  });

  it('neutralizes crafted low-denominator 19/19 (1000 bp) NC1 backup inflation on replace AND merge (empty storage)', () => {
    const forged19Ids = allSpeciesIds.slice(0, 19);
    const forged19Meta = buildValidMetaForCodex(forged19Ids, 19);
    expect(forged19Meta.codex.totalSpeciesCount).toBe(19);
    expect(forged19Meta.codex.pactedSpeciesCount).toBe(19);
    expect(forged19Meta.codex.globalBonusBp).toBe(1000);
    expect(isValidMetaProgress(forged19Meta, { content: CONTENT_PACK })).toBe(true);

    const forged19Code = encodeRawSignedBackupCode(forged19Meta);
    const expected19Bp = Math.floor((19 * 1000) / authoritativeTotal);
    expect(expected19Bp).toBeGreaterThan(0);
    expect(expected19Bp).toBeLessThan(1000);

    // Replace mode (in-memory + storage)
    const replaced = importMetaBackupCode(forged19Code, undefined, {
      mode: 'replace',
      content: CONTENT_PACK,
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(replaced.meta.codex.pactedSpeciesCount).toBe(19);
    expect(replaced.meta.codex.globalBonusBp).toBe(expected19Bp);

    const replaceStorage = new MemoryStorage();
    const storedReplace = importMetaBackupToStorage(forged19Code, replaceStorage, {
      mode: 'replace',
      content: CONTENT_PACK,
      now: () => 1797000002000,
    });
    expect(storedReplace.ok).toBe(true);
    if (!storedReplace.ok) return;
    expect(storedReplace.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(storedReplace.meta.codex.globalBonusBp).toBe(expected19Bp);

    // Merge mode into fresh/empty storage
    const mergedEmpty = importMetaBackupCode(forged19Code, undefined, {
      mode: 'merge',
      content: CONTENT_PACK,
    });
    expect(mergedEmpty.ok).toBe(true);
    if (!mergedEmpty.ok) return;
    expect(mergedEmpty.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(mergedEmpty.meta.codex.globalBonusBp).toBe(expected19Bp);

    const mergeStorage = new MemoryStorage();
    const storedMergeEmpty = importMetaBackupToStorage(forged19Code, mergeStorage, {
      mode: 'merge',
      content: CONTENT_PACK,
      now: () => 1797000003000,
    });
    expect(storedMergeEmpty.ok).toBe(true);
    if (!storedMergeEmpty.ok) return;
    expect(storedMergeEmpty.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(storedMergeEmpty.meta.codex.globalBonusBp).toBe(expected19Bp);

    const reloaded = loadMetaSave(mergeStorage, { content: CONTENT_PACK });
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') return;
    expect(reloaded.data.metaHash).toBe(computeMetaHash(reloaded.data));
    expect(reloaded.data.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(reloaded.data.codex.globalBonusBp).toBe(expected19Bp);

    // BaseCampView & sim createRun agree on honest bp, NOT inflated 1000 bp (+10%)
    const view = buildBaseCampView({ content: CONTENT_PACK, meta: reloaded.data });
    const expected19Bonus = expectedBonusPctFromBp(expected19Bp);
    expect(view.codexBoundCount).toBe(19);
    expect(view.codexTotalSpecies).toBe(authoritativeTotal);
    expect(view.globalBonusPct).toBe(expected19Bonus.pct);
    expect(view.globalBonusSummary).toContain(
      `+${expected19Bonus.label}%（19/${authoritativeTotal}，满谱 +10%）`,
    );
    expect(view.globalBonusSummary).not.toContain(`+10%（19/${authoritativeTotal}`);

    const liveRun = createRun(
      5402,
      buildHubRunLoadout(reloaded.data, CONTENT_PACK, { maxFloors: 5 }),
    );
    expect(liveRun.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(liveRun.codex.globalBonusBp).toBe(expected19Bp);
  });

  it('normalizes stale 72/72 and 19/19 meta during exportMetaBackupCode (both raw encoded payload and re-imported result)', () => {
    const legacy72Meta = buildValidMetaForCodex(allSpeciesIds.slice(0, 72), 72);
    const forged19Meta = buildValidMetaForCodex(allSpeciesIds.slice(0, 19), 19);

    const exp72 = exportMetaBackupCode(legacy72Meta, { content: CONTENT_PACK });
    expect(exp72.ok).toBe(true);
    if (!exp72.ok) return;
    const rawPayload72 = decodeRawBackupPayload(exp72.code);
    const rawCodex72 = rawPayload72['codex'] as CodexSnapshot;
    expect(rawCodex72.totalSpeciesCount).toBe(authoritativeTotal);
    expect(rawCodex72.pactedSpeciesCount).toBe(72);
    expect(rawCodex72.globalBonusBp).toBe(Math.floor((72 * 1000) / authoritativeTotal));

    // Exporting with omitted options defaults to CONTENT_PACK and produces identical normalized output
    const exp72Default = exportMetaBackupCode(legacy72Meta);
    expect(exp72Default).toEqual(exp72);

    // Idempotent re-export after import
    const reimported72 = importMetaBackupCode(exp72.code, undefined, { mode: 'replace' });
    expect(reimported72.ok).toBe(true);
    if (!reimported72.ok) return;
    expect(exportMetaBackupCode(reimported72.meta, { content: CONTENT_PACK })).toEqual(exp72);

    const exp19 = exportMetaBackupCode(forged19Meta, { content: CONTENT_PACK });
    expect(exp19.ok).toBe(true);
    if (!exp19.ok) return;
    const rawPayload19 = decodeRawBackupPayload(exp19.code);
    const rawCodex19 = rawPayload19['codex'] as CodexSnapshot;
    expect(rawCodex19.totalSpeciesCount).toBe(authoritativeTotal);
    expect(rawCodex19.pactedSpeciesCount).toBe(19);
    expect(rawCodex19.globalBonusBp).toBe(Math.floor((19 * 1000) / authoritativeTotal));
  });

  it('preserves forward-compatible totalSpeciesCount (> authoritativeTotal) across normalize, export, replace, merge, and storage round-trip', () => {
    const futureTotal = authoritativeTotal + 12;

    // Case A: 72 known species pacted under future expanded roster (0 unknown entries)
    const futurePartialMeta = buildValidMetaForCodex(allSpeciesIds.slice(0, 72), futureTotal);
    const expectedPartialBp = Math.floor((72 * 1000) / futureTotal);
    expect(expectedPartialBp).toBeGreaterThan(0);
    expect(expectedPartialBp).toBeLessThan(Math.floor((72 * 1000) / authoritativeTotal));
    expect(isValidMetaProgress(futurePartialMeta)).toBe(true);

    const partialCode = encodeRawSignedBackupCode(futurePartialMeta);
    const partialImported = importMetaBackupCode(partialCode, undefined, {
      mode: 'replace',
      content: CONTENT_PACK,
    });
    expect(partialImported.ok).toBe(true);
    if (!partialImported.ok) return;
    expect(partialImported.meta.codex.totalSpeciesCount).toBe(futureTotal);
    expect(partialImported.meta.codex.pactedSpeciesCount).toBe(72);
    expect(partialImported.meta.codex.globalBonusBp).toBe(expectedPartialBp);

    // Case B: Full authoritative known + 12 future species pacted under future roster (1000 bp)
    const futureExtras = Array.from({ length: 12 }, (_, idx) => ({
      speciesId: `future_species_${String(idx + 1).padStart(2, '0')}`,
      seenCount: 2,
      pactedCount: 1,
    }));
    const futureFullMeta = buildValidMetaForCodex(allSpeciesIds, futureTotal, {
      extraUnknownEntries: futureExtras,
    });
    expect(futureFullMeta.codex.totalSpeciesCount).toBe(futureTotal);
    expect(futureFullMeta.codex.pactedSpeciesCount).toBe(futureTotal);
    expect(futureFullMeta.codex.globalBonusBp).toBe(1000);
    expect(isValidMetaProgress(futureFullMeta)).toBe(true);

    const exportedFuture = exportMetaBackupCode(futureFullMeta);
    expect(exportedFuture.ok).toBe(true);
    if (!exportedFuture.ok) return;
    const rawFuture = decodeRawBackupPayload(exportedFuture.code)['codex'] as CodexSnapshot;
    expect(rawFuture.totalSpeciesCount).toBe(futureTotal);
    expect(rawFuture.pactedSpeciesCount).toBe(futureTotal);
    expect(rawFuture.globalBonusBp).toBe(1000);

    const storage = new MemoryStorage();
    const storedFuture = importMetaBackupToStorage(exportedFuture.code, storage, {
      mode: 'replace',
      now: () => 1797000004000,
    });
    expect(storedFuture.ok).toBe(true);
    if (!storedFuture.ok) return;
    expect(storedFuture.meta.codex.totalSpeciesCount).toBe(futureTotal);
    expect(storedFuture.meta.codex.pactedSpeciesCount).toBe(futureTotal);
    expect(storedFuture.meta.codex.globalBonusBp).toBe(1000);

    const reloadedFuture = loadMetaSave(storage);
    expect(reloadedFuture.status).toBe('ok');
    if (reloadedFuture.status !== 'ok') return;
    expect(reloadedFuture.data.metaHash).toBe(computeMetaHash(reloadedFuture.data));
    expect(reloadedFuture.data.codex.totalSpeciesCount).toBe(futureTotal);
    expect(reloadedFuture.data.codex.globalBonusBp).toBe(1000);
  });

  it('respects custom ContentPack species count and merges existing legacy storage cleanly', () => {
    // Custom 24-species pack: 19/19 backup upgrades to 24 (NOT 84), bp = floor(19000 / 24) = 791
    const custom24Pack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.slice(0, 24),
    };
    const custom19Meta = buildValidMetaForCodex(
      custom24Pack.species.slice(0, 19).map((s) => s.id),
      19,
      { content: custom24Pack },
    );
    expect(isValidMetaProgress(custom19Meta, { content: custom24Pack })).toBe(true);

    const customCode = encodeRawSignedBackupCode(custom19Meta);
    const importedCustom = importMetaBackupCode(customCode, undefined, {
      mode: 'replace',
      content: custom24Pack,
    });
    expect(importedCustom.ok).toBe(true);
    if (!importedCustom.ok) return;
    expect(importedCustom.meta.codex.totalSpeciesCount).toBe(24);
    expect(importedCustom.meta.codex.globalBonusBp).toBe(Math.floor((19 * 1000) / 24));

    // Existing legacy 72/72 meta saved in storage + merge with incoming 19/19 backup -> upgraded 84 total
    const legacyStorage = new MemoryStorage();
    const existingLegacy72 = buildValidMetaForCodex(allSpeciesIds.slice(0, 72), 72);
    expect(saveMetaProgress(existingLegacy72, legacyStorage, () => 1797000005000).ok).toBe(true);

    const incoming19 = buildValidMetaForCodex(allSpeciesIds.slice(60, 79), 19);
    const incoming19Code = encodeRawSignedBackupCode(incoming19);
    const mergedRes = importMetaBackupToStorage(incoming19Code, legacyStorage, {
      mode: 'merge',
      content: CONTENT_PACK,
      now: () => 1797000006000,
    });
    expect(mergedRes.ok).toBe(true);
    if (!mergedRes.ok) return;
    expect(mergedRes.meta.codex.pactedSpeciesCount).toBe(79);
    expect(mergedRes.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(mergedRes.meta.codex.globalBonusBp).toBe(Math.floor((79 * 1000) / authoritativeTotal));

    const reloadedMerged = loadMetaSave(legacyStorage, { content: CONTENT_PACK });
    expect(reloadedMerged.status).toBe('ok');
    if (reloadedMerged.status !== 'ok') return;
    expect(reloadedMerged.data.metaHash).toBe(computeMetaHash(reloadedMerged.data));
    expect(reloadedMerged.data.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(reloadedMerged.data.codex.globalBonusBp).toBe(
      Math.floor((79 * 1000) / authoritativeTotal),
    );

    // Direct normalizeValidatedMetaProgress check
    const normalizedDirect = normalizeValidatedMetaProgress(existingLegacy72, CONTENT_PACK);
    expect(normalizedDirect.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(normalizedDirect.codex.globalBonusBp).toBe(Math.floor((72 * 1000) / authoritativeTotal));
  });
});
