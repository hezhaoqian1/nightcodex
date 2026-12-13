import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { normalizeTransferCodeInput } from '../src/save/chronicle';
import {
  BACKUP_CODE_PREFIX,
  MAX_BACKUP_CODE_CHARS,
  MAX_CHRONICLE_ENTRIES,
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  commitSettledRunToStorage,
  compareChronicleNewestFirst,
  computeBackupChecksum,
  computeMetaHash,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  exportMetaBackupCode,
  importMetaBackupCode,
  importMetaBackupToStorage,
  inspectMetaBackupCode,
  isValidDifficultyClearRecord,
  isValidDifficultyRecords,
  isValidMetaProgress,
  isValidRunChronicle,
  loadMetaSave,
  mergeChronicleEntries,
  mergeDifficultyRecords,
  mergeMetaFromRun,
  mergeMetaProgressMonotonic,
  recordRunChronicleEntry,
  saveMetaProgress,
  settleRunToMeta,
  summarizeMetaChronicle,
  updateDifficultyRecords,
  type DifficultyClearRecord,
  type DifficultyId,
  type MetaProgress,
  type MetaSavePayload,
  type RunChronicleEntry,
  type StorageLike,
} from '../src/save/storage';
import {
  createRun,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type RunState,
  type UnlockRuleDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public setCalls = 0;
  public removeCalls = 0;
  public throwOnSet = false;
  public throwOnGet = false;

  public getItem(key: string): string | null {
    if (this.throwOnGet) {
      throw new Error('SecurityError');
    }
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw new Error('QuotaExceededError');
    }
    this.setCalls += 1;
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.store.delete(key);
  }
}

function buildCodexFromPacted(
  pactedSpeciesIds: readonly string[],
  affixesBySpecies?: Readonly<Record<string, readonly string[]>>,
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: affixesBySpecies?.[speciesId] ? [...affixesBySpecies[speciesId]!] : [],
    };
  }
  const pactedCount = Object.keys(entries).length;
  const total = Math.max(totalSpeciesCount, pactedCount);
  return {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount: total,
    globalBonusBp: total > 0 ? Math.min(1000, Math.floor((pactedCount * 1000) / total)) : 0,
  };
}

function buildTerminalRun(
  seed: number,
  outcome: 'victory' | 'gameover',
  options?: {
    readonly difficultyId?: DifficultyId;
    readonly floor?: number;
    readonly maxFloors?: number;
    readonly tick?: number;
    readonly battlesWon?: number;
    readonly pactsSucceeded?: number;
    readonly pactedExtraSpeciesIds?: readonly string[];
    readonly relics?: readonly string[];
    readonly deathCause?: string | null;
    readonly finalFoeSpeciesId?: string;
  },
): RunState {
  const maxFloors = options?.maxFloors ?? 5;
  const floor = options?.floor ?? (outcome === 'victory' ? maxFloors : 2);
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors,
    content: CONTENT_PACK,
  });
  const allPacted = new Set<string>(Object.keys(base.codex.entries));
  const newlyPacted: string[] = [];
  for (const extra of options?.pactedExtraSpeciesIds ?? []) {
    if (!allPacted.has(extra)) {
      allPacted.add(extra);
      newlyPacted.push(extra);
    }
  }
  const codex = buildCodexFromPacted([...allPacted], undefined, CONTENT_PACK.species.length);
  const relics = (options?.relics ?? []).map((id) => ({
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
  const battle =
    options?.finalFoeSpeciesId !== undefined
      ? {
          turn: 3,
          encounterId: 'enc_final_test',
          enemies: [
            {
              ...base.party.members[0]!,
              uid: 'foe_final_0',
              speciesId: options.finalFoeSpeciesId,
            },
          ],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: 'foe_final_0',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            breakdown: {
              baseBp: 2500,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
            },
            chanceBp: 2500,
            bondCondition: null,
            conditionMet: true,
          },
          awaitingAction: 'resolved' as const,
          isBoss: true,
        }
      : null;

  return {
    ...base,
    tick: options?.tick ?? 24,
    phase: outcome,
    floor,
    maxFloors,
    codex,
    relics,
    battle,
    ...(options?.difficultyId !== undefined && options.difficultyId !== 'standard'
      ? { difficultyId: options.difficultyId }
      : {}),
    stats: {
      ...base.stats,
      stepsTaken: options?.tick ?? 24,
      battlesWon: options?.battlesWon ?? 5,
      pactsAttempted: options?.pactsSucceeded ?? newlyPacted.length,
      pactsSucceeded: options?.pactsSucceeded ?? newlyPacted.length,
      newlyPactedSpeciesIds: newlyPacted,
      maxFloorReached: Math.max(floor, base.stats.maxFloorReached),
      deathFloor: outcome === 'gameover' ? floor : null,
      deathCause: outcome === 'gameover' ? (options?.deathCause ?? '阵亡于遗迹') : null,
    },
  };
}

function encodeBase64UrlForTest(json: string): string {
  return Buffer.from(json, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function forgeSignedBackupCode(rawJson: string, prefix = BACKUP_CODE_PREFIX): string {
  const b64 = encodeBase64UrlForTest(rawJson);
  const checksum = computeBackupChecksum(prefix, b64);
  return `${prefix}-${checksum}-${b64}`;
}

describe('Run Chronicle (夜行志) & Per-Difficulty Mastery Records', () => {
  it('omits chronicle and difficultyRecords on fresh default meta, then records newest-first chronicle capped strictly at 10 entries', () => {
    const fresh = createDefaultMetaProgress(CONTENT_PACK);
    expect(fresh.chronicle).toBeUndefined();
    expect(fresh.difficultyRecords).toBeUndefined();

    const freshSummary = summarizeMetaChronicle(fresh, CONTENT_PACK);
    expect(freshSummary.totalRuns).toBe(0);
    expect(freshSummary.totalVictories).toBe(0);
    expect(freshSummary.winRateBp).toBe(0);
    expect(freshSummary.bestWinStreak).toBe(0);
    expect(freshSummary.fastestVictoryTurns).toBeNull();
    expect(freshSummary.clearedDifficultyCount).toBe(0);
    expect(freshSummary.totalDifficultyCount).toBe(3);
    expect(freshSummary.recentRuns).toEqual([]);

    // Unlock all 3 difficulties on Run 1 by binding 12 species + clearing standard
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    let meta: MetaProgress = fresh;
    const snapshots: MetaProgress[] = [];

    for (let i = 1; i <= 12; i += 1) {
      const outcome: 'victory' | 'gameover' = i % 3 === 0 ? 'gameover' : 'victory';
      const difficultyId: DifficultyId =
        i === 1 ? 'standard' : i % 3 === 1 ? 'ashen' : i % 3 === 2 ? 'abyssal' : 'standard';
      const runState = buildTerminalRun(1000 + i, outcome, {
        difficultyId,
        floor: outcome === 'victory' ? 5 : 2 + (i % 3),
        maxFloors: 5,
        tick: 40 - i,
        battlesWon: 3 + i,
        pactsSucceeded: i % 2,
        pactedExtraSpeciesIds: i === 1 ? twelveSpecies : [],
        relics: i % 2 === 0 ? ['relic_night_lantern'] : ['relic_moss_gourd'],
        finalFoeSpeciesId: 'corrode_abyss',
      });
      const nextMeta = settleRunToMeta(meta, runState, CONTENT_PACK, {
        recordedOrder: 100 + i,
      });
      // Pure immutability check: prior meta snapshot is untouched
      if (meta.chronicle !== undefined) {
        expect(meta.chronicle.length).toBeLessThanOrEqual(MAX_CHRONICLE_ENTRIES);
      }
      snapshots.push(nextMeta);
      meta = nextMeta;
    }

    expect(meta.runsAttempted).toBe(12);
    expect(meta.runsCompleted).toBe(8);
    expect(meta.chronicle).toBeDefined();
    expect(meta.chronicle?.length).toBe(MAX_CHRONICLE_ENTRIES);
    // Newest-first: runNumber 12 down to 3 (runs 1 and 2 evicted cleanly)
    expect(meta.chronicle?.map((e) => e.runNumber)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(meta.chronicle?.[0]).toEqual<RunChronicleEntry>({
      runNumber: 12,
      seed: 1012,
      difficulty: 'standard',
      outcome: 'defeat',
      maxFloor: 2,
      turns: 28,
      defeatedCount: 15,
      bondedCount: 0,
      partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      relicIds: ['relic_night_lantern'],
      finalFoeSpeciesId: 'corrode_abyss',
      recordedOrder: 112,
    });
    expect(snapshots[0]?.chronicle?.length).toBe(1);
    expect(snapshots[0]?.chronicle?.[0]?.runNumber).toBe(1);

    // Non-terminal settle & mid-run mergeMetaFromRun MUST preserve chronicle and difficultyRecords
    const activeExplore = createRun(7777, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const afterNonTerminal = settleRunToMeta(meta, activeExplore, CONTENT_PACK);
    expect(afterNonTerminal.chronicle).toEqual(meta.chronicle);
    expect(afterNonTerminal.difficultyRecords).toEqual(meta.difficultyRecords);

    const afterMidRun = mergeMetaFromRun(meta, activeExplore, {
      content: CONTENT_PACK,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(afterMidRun.chronicle).toEqual(meta.chronicle);
    expect(afterMidRun.difficultyRecords).toEqual(meta.difficultyRecords);
  });

  it('tracks per-difficulty streaks, streak breaks, fastest victory turns, and UI summary across all 3 difficulties', () => {
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    let meta: MetaProgress = createDefaultMetaProgress(CONTENT_PACK);

    // 1. Standard win #1 (45 turns) -> streak 1/1, fastest 45, unlocks ashen (12 bound) & abyssal (1 win)
    meta = settleRunToMeta(
      meta,
      buildTerminalRun(2001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 45,
        pactedExtraSpeciesIds: twelveSpecies,
      }),
      CONTENT_PACK,
    );
    expect(meta.difficultyRecords?.standard).toEqual<DifficultyClearRecord>({
      runs: 1,
      victories: 1,
      currentStreak: 1,
      bestStreak: 1,
      bestFloor: 5,
      fastestVictoryTurns: 45,
    });

    // 2. Standard win #2 (31 turns) -> streak 2/2, fastest 31
    meta = settleRunToMeta(
      meta,
      buildTerminalRun(2002, 'victory', { difficultyId: 'standard', floor: 5, tick: 31 }),
      CONTENT_PACK,
    );
    expect(meta.difficultyRecords?.standard).toEqual<DifficultyClearRecord>({
      runs: 2,
      victories: 2,
      currentStreak: 2,
      bestStreak: 2,
      bestFloor: 5,
      fastestVictoryTurns: 31,
    });

    // 3. Standard loss -> currentStreak resets to 0, bestStreak stays 2, fastestVictoryTurns stays 31
    meta = settleRunToMeta(
      meta,
      buildTerminalRun(2003, 'gameover', { difficultyId: 'standard', floor: 3, tick: 12 }),
      CONTENT_PACK,
    );
    expect(meta.difficultyRecords?.standard).toEqual<DifficultyClearRecord>({
      runs: 3,
      victories: 2,
      currentStreak: 0,
      bestStreak: 2,
      bestFloor: 5,
      fastestVictoryTurns: 31,
    });

    // 4. Ashen defeat -> fastestVictoryTurns MUST be omitted when victories === 0
    meta = settleRunToMeta(
      meta,
      buildTerminalRun(2004, 'gameover', { difficultyId: 'ashen', floor: 4, tick: 19 }),
      CONTENT_PACK,
    );
    expect(meta.difficultyRecords?.ashen).toEqual<DifficultyClearRecord>({
      runs: 1,
      victories: 0,
      currentStreak: 0,
      bestStreak: 0,
      bestFloor: 4,
    });
    expect('fastestVictoryTurns' in (meta.difficultyRecords?.ashen ?? {})).toBe(false);

    // 5. Abyssal victory (26 turns) -> independent record, fastest 26
    meta = settleRunToMeta(
      meta,
      buildTerminalRun(2005, 'victory', { difficultyId: 'abyssal', floor: 5, tick: 26 }),
      CONTENT_PACK,
    );
    expect(meta.difficultyRecords?.abyssal).toEqual<DifficultyClearRecord>({
      runs: 1,
      victories: 1,
      currentStreak: 1,
      bestStreak: 1,
      bestFloor: 5,
      fastestVictoryTurns: 26,
    });

    // 6. Subsequent casual standard loss overwrites lastRunSummary, but NEVER erases abyssal/ashen records!
    meta = settleRunToMeta(
      meta,
      buildTerminalRun(2006, 'gameover', { difficultyId: 'standard', floor: 1, tick: 8 }),
      CONTENT_PACK,
    );
    expect(meta.lastRunSummary?.difficultyId).toBe('standard');
    expect(meta.lastRunSummary?.outcome).toBe('gameover');
    expect(meta.difficultyRecords?.abyssal?.victories).toBe(1);
    expect(meta.difficultyRecords?.ashen?.bestFloor).toBe(4);
    expect(meta.difficultyRecords?.standard).toEqual<DifficultyClearRecord>({
      runs: 4,
      victories: 2,
      currentStreak: 0,
      bestStreak: 2,
      bestFloor: 5,
      fastestVictoryTurns: 31,
    });

    const summary = summarizeMetaChronicle(meta, CONTENT_PACK);
    expect(summary.totalRuns).toBe(6);
    expect(summary.totalVictories).toBe(3);
    expect(summary.winRateBp).toBe(5000); // exact pure-integer 50.00%
    expect(summary.bestWinStreak).toBe(2);
    expect(summary.currentBestStreak).toBe(1); // abyssal active streak = 1
    expect(summary.fastestVictoryTurns).toBe(26);
    expect(summary.clearedDifficultyCount).toBe(2); // standard + abyssal
    expect(summary.totalDifficultyCount).toBe(3);
    expect(summary.difficulties.map((d) => ({
      difficulty: d.difficulty,
      unlocked: d.unlocked,
      cleared: d.cleared,
      winRateBp: d.winRateBp,
      fastestVictoryTurns: d.fastestVictoryTurns,
    }))).toEqual([
      { difficulty: 'standard', unlocked: true, cleared: true, winRateBp: 5000, fastestVictoryTurns: 31 },
      { difficulty: 'ashen', unlocked: true, cleared: false, winRateBp: 0, fastestVictoryTurns: null },
      { difficulty: 'abyssal', unlocked: true, cleared: true, winRateBp: 10000, fastestVictoryTurns: 26 },
    ]);
    expect(summary.recentRuns.length).toBe(6);
    expect(summary.recentRuns[0]?.seed).toBe(2006);

    // Pure helpers `recordRunChronicleEntry` & `updateDifficultyRecords` work standalone and stay immutable
    const rec0 = updateDifficultyRecords(undefined, {
      difficulty: 'ashen',
      outcome: 'victory',
      maxFloor: 5,
      turns: 50,
    });
    const rec1 = updateDifficultyRecords(rec0, {
      difficulty: 'ashen',
      outcome: 'victory',
      maxFloor: 5,
      turns: 33,
    });
    const rec2 = updateDifficultyRecords(rec1, {
      difficulty: 'ashen',
      outcome: 'defeat',
      maxFloor: 2,
      turns: 10,
    });
    expect(rec0.ashen?.fastestVictoryTurns).toBe(50);
    expect(rec1.ashen).toEqual({
      runs: 2,
      victories: 2,
      currentStreak: 2,
      bestStreak: 2,
      bestFloor: 5,
      fastestVictoryTurns: 33,
    });
    expect(rec2.ashen).toEqual({
      runs: 3,
      victories: 2,
      currentStreak: 0,
      bestStreak: 2,
      bestFloor: 5,
      fastestVictoryTurns: 33,
    });

    const list1 = recordRunChronicleEntry(undefined, {
      runNumber: 1,
      seed: 10,
      difficulty: 'standard',
      outcome: 'victory',
      maxFloor: 5,
      turns: 20,
      defeatedCount: 4,
      bondedCount: 1,
      partySpeciesIds: ['echo_eave'],
      relicIds: [],
    });
    expect(list1.length).toBe(1);
  });
});

describe('Backward Compatibility with Legacy v1 & Legacy v2 Meta Saves', () => {
  it('loads legacy v1 and legacy v2 saves lacking chronicle/difficultyRecords with bit-identical metaHash and seamlessly appends new runs', () => {
    const storage = new MemoryStorage();

    // 1. Legacy v1 save (no chronicle, no difficultyRecords, no v2 fields)
    const legacyV1 = {
      schemaVersion: 1,
      savedAt: 1796000000000,
      codex: buildCodexFromPacted(CONTENT_PACK.species.slice(0, 6).map((s) => s.id)),
      unlockedRelicIds: ['relic_night_lantern'],
      bestFloor: 4,
      runsCompleted: 1,
      runsAttempted: 3,
    };
    storage.setItem(META_STORAGE_KEY, JSON.stringify(legacyV1));
    const loadedV1 = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loadedV1.status).toBe('ok');
    if (loadedV1.status !== 'ok') return;
    expect(loadedV1.data.migratedFromVersion).toBe(1);
    expect(loadedV1.data.chronicle).toBeUndefined();
    expect(loadedV1.data.difficultyRecords).toBeUndefined();

    // 2. Legacy v2 save (signed without chronicle/difficultyRecords) keeps identical metaHash
    const baseV2: Omit<MetaSavePayload, 'metaHash'> = {
      schemaVersion: META_SCHEMA_VERSION,
      savedAt: 1796000100000,
      codex: loadedV1.data.codex,
      unlockedRelicIds: loadedV1.data.unlockedRelicIds,
      bestFloor: 4,
      runsCompleted: 1,
      runsAttempted: 3,
      unlockedStarterIds: loadedV1.data.unlockedStarterIds,
      unlockedStartingRelicIds: loadedV1.data.unlockedStartingRelicIds,
      unlockedDifficultyIds: loadedV1.data.unlockedDifficultyIds,
      unlockedRuleIds: loadedV1.data.unlockedRuleIds,
      selectedStarterIds: loadedV1.data.selectedStarterIds,
      selectedStartingRelicId: null,
      selectedDifficultyId: 'standard',
      lastRunSummary: null,
      lastRunUnlocks: [],
    };
    const legacyV2Hash = computeMetaHash(baseV2);
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ ...baseV2, metaHash: legacyV2Hash }));
    const loadedV2 = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loadedV2.status).toBe('ok');
    if (loadedV2.status !== 'ok') return;
    expect(loadedV2.data.metaHash).toBe(legacyV2Hash);
    expect(loadedV2.data.chronicle).toBeUndefined();
    expect(loadedV2.data.difficultyRecords).toBeUndefined();

    // 3. Settling a new run on top of legacy v2 records chronicle & difficultyRecords cleanly
    const committed = commitSettledRunToStorage(
      loadedV2.data,
      buildTerminalRun(3001, 'victory', { difficultyId: 'abyssal', floor: 5, tick: 35 }),
      CONTENT_PACK,
      storage,
      () => 1796000200000,
    );
    expect(committed.metaWrite).toEqual({ ok: true });
    const reloaded = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') return;
    expect(reloaded.data.runsAttempted).toBe(4);
    expect(reloaded.data.runsCompleted).toBe(2);
    expect(reloaded.data.difficultyRecords?.abyssal).toEqual({
      runs: 1,
      victories: 1,
      currentStreak: 1,
      bestStreak: 1,
      bestFloor: 5,
      fastestVictoryTurns: 35,
    });
    expect(reloaded.data.chronicle?.length).toBe(1);
    expect(reloaded.data.chronicle?.[0]?.runNumber).toBe(4);
  });
});

describe('Portable Anti-Tamper Meta Backup Code (Export / Import / Replace / Merge / Storage)', () => {
  it('round-trips deterministically with UTF-8 Chinese text, ignores surrounding whitespace, and matches MetaSavePayload exports', () => {
    const storage = new MemoryStorage();
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const settled = commitSettledRunToStorage(
      null,
      buildTerminalRun(4001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 29,
        pactedExtraSpeciesIds: twelveSpecies,
        relics: ['relic_night_lantern', 'relic_moss_gourd'],
        finalFoeSpeciesId: 'corrode_abyss',
      }),
      CONTENT_PACK,
      storage,
      () => 1796100000000,
    );
    expect(settled.metaWrite).toEqual({ ok: true });
    expect(settled.meta.lastRunUnlocks && settled.meta.lastRunUnlocks.length > 0).toBe(true);

    const exportedFromMeta = exportMetaBackupCode(settled.meta, { content: CONTENT_PACK });
    expect(exportedFromMeta.ok).toBe(true);
    if (!exportedFromMeta.ok) return;
    expect(exportedFromMeta.code).toMatch(/^NC1-[0-9a-f]{16}-[A-Za-z0-9_-]+$/);
    expect(exportedFromMeta.code.length).toBeLessThanOrEqual(MAX_BACKUP_CODE_CHARS);

    // Exporting MetaSavePayload (with different savedAt timestamp) produces BIT-IDENTICAL backup code!
    const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') return;
    const exportedFromPayload = exportMetaBackupCode(loaded.data, { content: CONTENT_PACK });
    expect(exportedFromPayload).toEqual(exportedFromMeta);

    // Importing with leading/trailing whitespace and newlines in replace mode recovers exact state
    const paddedCode = `  \n\t ${exportedFromMeta.code} \r\n  `;
    const importedReplace = importMetaBackupCode(paddedCode, undefined, {
      mode: 'replace',
      content: CONTENT_PACK,
    });
    expect(importedReplace.ok).toBe(true);
    if (!importedReplace.ok) return;
    expect(importedReplace.mode).toBe('replace');
    expect(importedReplace.meta.codex).toEqual(loaded.data.codex);
    expect(importedReplace.meta.unlockedRelicIds).toEqual(loaded.data.unlockedRelicIds);
    expect(importedReplace.meta.unlockedDifficultyIds).toEqual(loaded.data.unlockedDifficultyIds);
    expect(importedReplace.meta.chronicle).toEqual(loaded.data.chronicle);
    expect(importedReplace.meta.difficultyRecords).toEqual(loaded.data.difficultyRecords);
    expect(importedReplace.meta.lastRunUnlocks).toEqual(loaded.data.lastRunUnlocks);
    expect(isValidMetaProgress(importedReplace.meta, { content: CONTENT_PACK })).toBe(true);

    // Persisting via importMetaBackupToStorage writes valid v2 payload loadable by loadMetaSave
    const targetStorage = new MemoryStorage();
    const storedRes = importMetaBackupToStorage(paddedCode, targetStorage, {
      mode: 'replace',
      content: CONTENT_PACK,
      now: () => 1796200000000,
    });
    expect(storedRes.ok).toBe(true);
    const reloaded = loadMetaSave(targetStorage, { content: CONTENT_PACK });
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') return;
    expect(reloaded.data.savedAt).toBe(1796200000000);
    expect(reloaded.data.metaHash).toBe(computeMetaHash(reloaded.data));
    expect(reloaded.data.chronicle).toEqual(loaded.data.chronicle);
    expect(reloaded.data.difficultyRecords).toEqual(loaded.data.difficultyRecords);
  });

  it('monotonically merges disjoint progress across two devices (codex, relics, difficulties, records, chronicle) and is idempotent', () => {
    const corrodeIds = CONTENT_PACK.species.filter((s) => s.clan === 'corrode').map((s) => s.id);
    const sealIds = CONTENT_PACK.species.filter((s) => s.clan === 'seal').map((s) => s.id);
    const echoIds = CONTENT_PACK.species.filter((s) => s.clan === 'echo').map((s) => s.id);

    // Device A: corrode clan + standard win (42 turns) + abyssal win (50 turns) + relic_night_lantern
    let deviceA = settleRunToMeta(
      null,
      buildTerminalRun(5001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 42,
        pactedExtraSpeciesIds: corrodeIds.slice(0, 6),
        relics: ['relic_night_lantern'],
      }),
      CONTENT_PACK,
      { recordedOrder: 10 },
    );
    deviceA = settleRunToMeta(
      deviceA,
      buildTerminalRun(5002, 'victory', {
        difficultyId: 'abyssal',
        floor: 5,
        tick: 50,
        relics: ['relic_night_lantern'],
      }),
      CONTENT_PACK,
      { recordedOrder: 20 },
    );

    // Device B: seal + echo clans (12 bound -> unlocks ashen!) + faster standard win (27 turns) + ashen win (33 turns) + relic_moss_gourd
    let deviceB = settleRunToMeta(
      null,
      buildTerminalRun(6001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 27,
        pactedExtraSpeciesIds: [...sealIds.slice(0, 6), ...echoIds.slice(0, 6)],
        relics: ['relic_moss_gourd'],
      }),
      CONTENT_PACK,
      { recordedOrder: 15 },
    );
    deviceB = settleRunToMeta(
      deviceB,
      buildTerminalRun(6002, 'victory', {
        difficultyId: 'ashen',
        floor: 5,
        tick: 33,
        relics: ['relic_moss_gourd'],
      }),
      CONTENT_PACK,
      { recordedOrder: 25 },
    );

    const exportedB = exportMetaBackupCode(deviceB, { content: CONTENT_PACK });
    expect(exportedB.ok).toBe(true);
    if (!exportedB.ok) return;

    const deviceASnapshotBefore = JSON.stringify(deviceA);
    const mergedRes = importMetaBackupCode(exportedB.code, deviceA, {
      mode: 'merge',
      content: CONTENT_PACK,
    });
    expect(mergedRes.ok).toBe(true);
    if (!mergedRes.ok) return;
    expect(mergedRes.mode).toBe('merge');
    // Original existingMeta object is NEVER mutated
    expect(JSON.stringify(deviceA)).toBe(deviceASnapshotBefore);

    const merged = mergedRes.meta;
    // Union of codex species & unlocked starters & relics & all 3 difficulties
    for (const id of corrodeIds.slice(0, 6)) {
      expect(merged.codex.entries[id]?.pactedCount).toBeGreaterThanOrEqual(1);
    }
    for (const id of [...sealIds.slice(0, 6), ...echoIds.slice(0, 6)]) {
      expect(merged.codex.entries[id]?.pactedCount).toBeGreaterThanOrEqual(1);
    }
    expect(merged.unlockedRelicIds).toEqual(['relic_moss_gourd', 'relic_night_lantern']);
    expect(merged.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);
    expect(merged.unlockedStarterIds).toContain('corrode_rust');
    expect(merged.unlockedStarterIds).toContain('seal_vermilion');
    expect(merged.unlockedStarterIds).toContain('echo_well');

    // Difficulty records merged monotonically: fastest turns takes min (27), all 3 difficulties retained
    expect(merged.difficultyRecords?.standard).toEqual({
      runs: 1,
      victories: 1,
      currentStreak: 1,
      bestStreak: 1,
      bestFloor: 5,
      fastestVictoryTurns: 27,
    });
    expect(merged.difficultyRecords?.ashen).toEqual({
      runs: 1,
      victories: 1,
      currentStreak: 1,
      bestStreak: 1,
      bestFloor: 5,
      fastestVictoryTurns: 33,
    });
    expect(merged.difficultyRecords?.abyssal).toEqual({
      runs: 1,
      victories: 1,
      currentStreak: 1,
      bestStreak: 1,
      bestFloor: 5,
      fastestVictoryTurns: 50,
    });
    // Career totals stay consistent with sum(difficultyRecords)
    expect(merged.runsAttempted).toBeGreaterThanOrEqual(3);
    expect(merged.runsCompleted).toBeGreaterThanOrEqual(3);
    // Chronicle merges all 4 unique entries ordered newest-first by recordedOrder (25, 20, 15, 10)
    expect(merged.chronicle?.map((e) => e.seed)).toEqual([6002, 5002, 6001, 5001]);

    // Idempotence: merging the exact same backup code a second time changes NOTHING!
    const mergedAgain = importMetaBackupCode(exportedB.code, merged, {
      mode: 'merge',
      content: CONTENT_PACK,
    });
    expect(mergedAgain.ok).toBe(true);
    if (mergedAgain.ok) {
      expect(mergedAgain.meta).toEqual(merged);
    }

    // End-to-end storage merge onto a pre-existing legacy v1 save
    const storage = new MemoryStorage();
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1796000000000,
        codex: buildCodexFromPacted(corrodeIds.slice(0, 6)),
        unlockedRelicIds: ['relic_night_lantern'],
        bestFloor: 4,
        runsCompleted: 0,
        runsAttempted: 2,
      }),
    );
    const mergedToStorage = importMetaBackupToStorage(exportedB.code, storage, {
      mode: 'merge',
      content: CONTENT_PACK,
      now: () => 1796300000000,
    });
    expect(mergedToStorage.ok).toBe(true);
    const reloadedMerged = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(reloadedMerged.status).toBe('ok');
    if (reloadedMerged.status === 'ok') {
      expect(reloadedMerged.data.unlockedRelicIds).toEqual(['relic_moss_gourd', 'relic_night_lantern']);
      expect(reloadedMerged.data.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);
      expect(reloadedMerged.data.difficultyRecords?.ashen?.victories).toBe(1);
    }
  });

  it('rejects oversized exports cleanly when payload exceeds MAX_BACKUP_CODE_CHARS', () => {
    const customAffixIds = Array.from(
      { length: 200 },
      (_, i) => `custom_long_affix_identifier_${String(i).padStart(3, '0')}_padding`,
    );
    const customAffixes = [
      ...CONTENT_PACK.affixes,
      ...customAffixIds.map((id) => ({
        ...CONTENT_PACK.affixes[0]!,
        id,
      })),
    ];
    const customSpecies = [
      ...CONTENT_PACK.species,
      ...Array.from({ length: 60 }, (_, i) => ({
        ...CONTENT_PACK.species[0]!,
        id: `custom_species_${String(i).padStart(3, '0')}`,
      })),
    ];
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      species: customSpecies,
      affixes: customAffixes,
    };
    const meta = createDefaultMetaProgress(customPack);
    const entries: Record<string, {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }> = {};
    for (const sp of customSpecies) {
      entries[sp.id] = {
        speciesId: sp.id,
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: customAffixIds,
      };
    }
    const bigMeta: MetaProgress = {
      ...meta,
      codex: {
        totalSpeciesCount: customSpecies.length,
        pactedSpeciesCount: customSpecies.length,
        globalBonusBp: 1000,
        entries,
      },
    };
    expect(isValidMetaProgress(bigMeta, { content: customPack })).toBe(true);
    const exportRes = exportMetaBackupCode(bigMeta, { content: customPack });
    expect(exportRes).toEqual({ ok: false, reason: 'oversized' });
  });

  it('inspects NC1 backup codes read-only and detects downgrade vs current meta progress (Stage 7.5)', () => {
    const starterMeta = createDefaultMetaProgress(CONTENT_PACK);
    const richerMeta = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7501, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 32,
        pactedExtraSpeciesIds: CONTENT_PACK.species.slice(0, 6).map((s) => s.id),
        relics: ['relic_night_lantern'],
      }),
      CONTENT_PACK,
    );
    const starterCodeRes = exportMetaBackupCode(starterMeta, { content: CONTENT_PACK });
    const richerCodeRes = exportMetaBackupCode(richerMeta, { content: CONTENT_PACK });
    expect(starterCodeRes.ok && richerCodeRes.ok).toBe(true);
    if (!starterCodeRes.ok || !richerCodeRes.ok) return;

    // 1. Valid backup with no currentMeta -> no downgrade, exact incoming metrics
    const noCurrent = inspectMetaBackupCode(richerCodeRes.code, null, { content: CONTENT_PACK });
    expect(noCurrent.ok).toBe(true);
    if (!noCurrent.ok) return;
    expect(noCurrent.current).toBeNull();
    expect(noCurrent.isDowngradeVsCurrent).toBe(false);
    expect(noCurrent.incoming.runsAttempted).toBe(richerMeta.runsAttempted);
    expect(noCurrent.incoming.runsCompleted).toBe(richerMeta.runsCompleted);
    expect(noCurrent.incoming.bestFloor).toBe(5);
    expect(noCurrent.incoming.boundSpeciesCount).toBe(richerMeta.codex.pactedSpeciesCount);
    expect(noCurrent.incoming.clearedDifficultyCount).toBeGreaterThanOrEqual(1);

    // 2. Older/smaller backup vs richer currentMeta -> flags downgrade with both snapshots
    const downgrade = inspectMetaBackupCode(starterCodeRes.code, richerMeta, {
      content: CONTENT_PACK,
    });
    expect(downgrade.ok).toBe(true);
    if (!downgrade.ok) return;
    expect(downgrade.isDowngradeVsCurrent).toBe(true);
    expect(downgrade.current?.bestFloor).toBe(5);
    expect(downgrade.incoming.bestFloor).toBe(0);

    // 3. Strictly richer or identical backup vs currentMeta -> NOT a downgrade
    const upgrade = inspectMetaBackupCode(richerCodeRes.code, starterMeta, {
      content: CONTENT_PACK,
    });
    expect(upgrade.ok).toBe(true);
    if (upgrade.ok) {
      expect(upgrade.isDowngradeVsCurrent).toBe(false);
    }
    const equal = inspectMetaBackupCode(richerCodeRes.code, richerMeta, { content: CONTENT_PACK });
    expect(equal.ok).toBe(true);
    if (equal.ok) {
      expect(equal.isDowngradeVsCurrent).toBe(false);
    }

    // 4. Tampered / unsupported / empty codes fail closed with exact reasons
    const tampered = `${richerCodeRes.code.slice(0, -1)}${richerCodeRes.code.endsWith('A') ? 'B' : 'A'}`;
    expect(inspectMetaBackupCode(tampered, richerMeta, { content: CONTENT_PACK })).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });
    expect(inspectMetaBackupCode(`NC2${richerCodeRes.code.slice(3)}`, richerMeta)).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });
    expect(inspectMetaBackupCode('   ', richerMeta)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });

    // 5. [Audit #2] Set-difference downgrades with equal counts MUST still flag isDowngradeVsCurrent=true
    const sameSpecies = CONTENT_PACK.species.slice(0, 6).map((s) => s.id);
    // 5a. Equal-count relic swap (relic_night_lantern vs relic_moss_gourd)
    const metaRelicA = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7511, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 30,
        pactedExtraSpeciesIds: sameSpecies,
        relics: ['relic_night_lantern'],
      }),
      CONTENT_PACK,
    );
    const metaRelicB = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7512, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 30,
        pactedExtraSpeciesIds: sameSpecies,
        relics: ['relic_moss_gourd'],
      }),
      CONTENT_PACK,
    );
    const codeRelicB = exportMetaBackupCode(metaRelicB, { content: CONTENT_PACK });
    expect(codeRelicB.ok).toBe(true);
    if (codeRelicB.ok) {
      const inspectedRelicSwap = inspectMetaBackupCode(codeRelicB.code, metaRelicA, {
        content: CONTENT_PACK,
      });
      expect(inspectedRelicSwap.ok).toBe(true);
      if (inspectedRelicSwap.ok) {
        expect(inspectedRelicSwap.incoming.boundSpeciesCount).toBe(
          inspectedRelicSwap.current?.boundSpeciesCount,
        );
        expect(inspectedRelicSwap.isDowngradeVsCurrent).toBe(true);
        expect(inspectedRelicSwap.downgradeReasons).toContain('unlocked_relics');
      }
    }

    // 5b. Equal-count bound species swap (loses species A while gaining species B)
    const sp0 = CONTENT_PACK.species[0]!.id;
    const sp1 = CONTENT_PACK.species[1]!.id;
    const sp2 = CONTENT_PACK.species[2]!.id;
    const metaSpeciesA = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7513, 'gameover', {
        difficultyId: 'standard',
        floor: 2,
        tick: 15,
        pactedExtraSpeciesIds: [sp0, sp1],
      }),
      CONTENT_PACK,
    );
    const metaSpeciesB = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7514, 'gameover', {
        difficultyId: 'standard',
        floor: 2,
        tick: 15,
        pactedExtraSpeciesIds: [sp0, sp2],
      }),
      CONTENT_PACK,
    );
    const codeSpeciesB = exportMetaBackupCode(metaSpeciesB, { content: CONTENT_PACK });
    expect(codeSpeciesB.ok).toBe(true);
    if (codeSpeciesB.ok) {
      const inspectedSpeciesSwap = inspectMetaBackupCode(codeSpeciesB.code, metaSpeciesA, {
        content: CONTENT_PACK,
      });
      expect(inspectedSpeciesSwap.ok).toBe(true);
      if (inspectedSpeciesSwap.ok) {
        expect(inspectedSpeciesSwap.incoming.boundSpeciesCount).toBe(
          inspectedSpeciesSwap.current?.boundSpeciesCount,
        );
        expect(inspectedSpeciesSwap.isDowngradeVsCurrent).toBe(true);
        expect(inspectedSpeciesSwap.downgradeReasons).toContain('bound_species');
      }
    }

    // 5c. Equal-count cleared-difficulty swap (ashen clear vs standard clear, identical 12 species & floor)
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const metaClearedAshen = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7515, 'victory', {
        difficultyId: 'ashen',
        floor: 5,
        tick: 28,
        pactedExtraSpeciesIds: twelveSpecies,
      }),
      CONTENT_PACK,
    );
    const metaClearedStandard = settleRunToMeta(
      starterMeta,
      buildTerminalRun(7516, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 28,
        pactedExtraSpeciesIds: twelveSpecies,
      }),
      CONTENT_PACK,
    );
    const codeClearedStandard = exportMetaBackupCode(metaClearedStandard, {
      content: CONTENT_PACK,
    });
    expect(codeClearedStandard.ok).toBe(true);
    if (codeClearedStandard.ok) {
      const inspectedDiffSwap = inspectMetaBackupCode(codeClearedStandard.code, metaClearedAshen, {
        content: CONTENT_PACK,
      });
      expect(inspectedDiffSwap.ok).toBe(true);
      if (inspectedDiffSwap.ok) {
        expect(inspectedDiffSwap.incoming.clearedDifficultyCount).toBe(1);
        expect(inspectedDiffSwap.current?.clearedDifficultyCount).toBe(1);
        expect(inspectedDiffSwap.isDowngradeVsCurrent).toBe(true);
        expect(inspectedDiffSwap.downgradeReasons).toContain('cleared_difficulties');
      }
    }

    // 5d. Monotonic superset (adds a relic without dropping any existing unlock) -> NOT a downgrade
    const metaSuperset = settleRunToMeta(
      metaRelicA,
      buildTerminalRun(7517, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 25,
        pactedExtraSpeciesIds: sameSpecies,
        relics: ['relic_moss_gourd'],
      }),
      CONTENT_PACK,
    );
    const codeSuperset = exportMetaBackupCode(metaSuperset, { content: CONTENT_PACK });
    expect(codeSuperset.ok).toBe(true);
    if (codeSuperset.ok) {
      const inspectedSuperset = inspectMetaBackupCode(codeSuperset.code, metaRelicA, {
        content: CONTENT_PACK,
      });
      expect(inspectedSuperset.ok).toBe(true);
      if (inspectedSuperset.ok) {
        expect(inspectedSuperset.isDowngradeVsCurrent).toBe(false);
        expect(inspectedSuperset.downgradeReasons).toBeUndefined();
      }
    }

    // 5e. [Stage 9.2] Dropping a discovered codex affix on an otherwise identical bound species -> downgrade!
    const affixId = CONTENT_PACK.affixes[0]!.id;
    const spAffixEntry = metaSpeciesA.codex.entries[sp0]!;
    const metaWithAffix: MetaProgress = {
      ...metaSpeciesA,
      codex: {
        ...metaSpeciesA.codex,
        entries: {
          ...metaSpeciesA.codex.entries,
          [sp0]: {
            ...spAffixEntry,
            discoveredAffixes: [affixId],
          },
        },
      },
    };
    const codeWithoutAffix = exportMetaBackupCode(metaSpeciesA, { content: CONTENT_PACK });
    expect(codeWithoutAffix.ok).toBe(true);
    if (codeWithoutAffix.ok) {
      const inspectedAffixDrop = inspectMetaBackupCode(codeWithoutAffix.code, metaWithAffix, {
        content: CONTENT_PACK,
      });
      expect(inspectedAffixDrop.ok).toBe(true);
      if (inspectedAffixDrop.ok) {
        expect(inspectedAffixDrop.isDowngradeVsCurrent).toBe(true);
        expect(inspectedAffixDrop.downgradeReasons).toEqual(['codex_affixes']);
      }
    }
    const codeWithAffix = exportMetaBackupCode(metaWithAffix, { content: CONTENT_PACK });
    expect(codeWithAffix.ok).toBe(true);
    if (codeWithAffix.ok) {
      const inspectedAffixUpgrade = inspectMetaBackupCode(codeWithAffix.code, metaSpeciesA, {
        content: CONTENT_PACK,
      });
      expect(inspectedAffixUpgrade.ok).toBe(true);
      if (inspectedAffixUpgrade.ok) {
        expect(inspectedAffixUpgrade.isDowngradeVsCurrent).toBe(false);
        expect(inspectedAffixUpgrade.downgradeReasons).toBeUndefined();
      }
    }

    // 5f. [Audit R2 #2] Dropping a seen/discovered species (seenCount > 0, pactedCount === 0) -> downgrade!
    const metaSeenOnly: MetaProgress = {
      ...starterMeta,
      codex: {
        ...starterMeta.codex,
        entries: {
          [sp0]: {
            speciesId: sp0,
            seenCount: 2,
            pactedCount: 0,
            discoveredAffixes: [],
          },
        },
      },
    };
    const inspectedSeenDrop = inspectMetaBackupCode(starterCodeRes.code, metaSeenOnly, {
      content: CONTENT_PACK,
    });
    expect(inspectedSeenDrop.ok).toBe(true);
    if (inspectedSeenDrop.ok) {
      expect(inspectedSeenDrop.isDowngradeVsCurrent).toBe(true);
      expect(inspectedSeenDrop.downgradeReasons).toEqual(['seen_species']);
    }
    const codeSeenOnly = exportMetaBackupCode(metaSeenOnly, { content: CONTENT_PACK });
    expect(codeSeenOnly.ok).toBe(true);
    if (codeSeenOnly.ok) {
      const inspectedSeenUpgrade = inspectMetaBackupCode(codeSeenOnly.code, starterMeta, {
        content: CONTENT_PACK,
      });
      expect(inspectedSeenUpgrade.ok).toBe(true);
      if (inspectedSeenUpgrade.ok) {
        expect(inspectedSeenUpgrade.isDowngradeVsCurrent).toBe(false);
        expect(inspectedSeenUpgrade.downgradeReasons).toBeUndefined();
      }
    }

    // 5g. [Stage 16.2] Multi-dimension downgrade lists deterministic ordered reasons; no-current/equal omits downgradeReasons
    if (noCurrent.ok) {
      expect(noCurrent.downgradeReasons).toBeUndefined();
    }
    if (equal.ok) {
      expect(equal.downgradeReasons).toBeUndefined();
    }
    if (downgrade.ok) {
      expect(downgrade.downgradeReasons).toBeDefined();
      expect(downgrade.downgradeReasons).toContain('bound_species');
      expect(downgrade.downgradeReasons).toContain('best_floor');
      expect(downgrade.downgradeReasons).toContain('runs_completed');
      expect(downgrade.downgradeReasons).toContain('runs_attempted');
    }
  });
});

describe('Adversarial Anti-Tamper Matrix (Backup Codes & LocalStorage v2 Saves)', () => {
  it('detects every single-character flip, truncation, version spoof, DoS length, malformed payload, and preserves storage untouched', () => {
    const storage = new MemoryStorage();
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const validMeta = settleRunToMeta(
      null,
      buildTerminalRun(8001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 30,
        pactedExtraSpeciesIds: twelveSpecies,
        relics: ['relic_night_lantern'],
      }),
      CONTENT_PACK,
    );
    expect(saveMetaProgress(validMeta, storage, () => 1796400000000, { content: CONTENT_PACK }).ok).toBe(
      true,
    );
    const baselineRaw = storage.getItem(META_STORAGE_KEY)!;
    const setCallsBefore = storage.setCalls;
    const removeCallsBefore = storage.removeCalls;

    const exported = exportMetaBackupCode(validMeta, { content: CONTENT_PACK });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const code = exported.code;

    // 1. Single-character bit/char flips across checksum AND payload positions -> 100% checksum_mismatch!
    const firstDash = code.indexOf('-');
    const secondDash = code.indexOf('-', firstDash + 1);
    const flipPositions = [
      firstDash + 1,
      firstDash + 8,
      secondDash - 1,
      secondDash + 1,
      secondDash + Math.floor((code.length - secondDash) / 2),
      code.length - 1,
    ];
    for (const pos of flipPositions) {
      const orig = code[pos]!;
      const replacement = pos < secondDash ? (orig === '0' ? '1' : '0') : orig === 'A' ? 'B' : 'A';
      const flipped = `${code.slice(0, pos)}${replacement}${code.slice(pos + 1)}`;
      expect(importMetaBackupCode(flipped, validMeta), `flip at pos ${pos}`).toEqual({
        ok: false,
        reason: 'checksum_mismatch',
      });
      expect(importMetaBackupToStorage(flipped, storage)).toEqual({
        ok: false,
        reason: 'checksum_mismatch',
      });
    }

    // 2. Truncation
    expect(importMetaBackupCode(code.slice(0, -1))).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });
    expect(importMetaBackupCode(code.slice(0, secondDash + 1))).toEqual({
      ok: false,
      reason: 'invalid_format',
    });

    // 3. Version spoof & format corruption
    expect(importMetaBackupCode(`NC2${code.slice(3)}`)).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });
    expect(importMetaBackupCode(`NC0${code.slice(3)}`)).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });
    expect(importMetaBackupCode(`XX1${code.slice(3)}`)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(importMetaBackupCode('')).toEqual({ ok: false, reason: 'invalid_format' });
    expect(importMetaBackupCode('   \n\t  ')).toEqual({ ok: false, reason: 'invalid_format' });
    expect(importMetaBackupCode(null as unknown as string)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });

    // 4. DoS oversized input (> MAX_BACKUP_CODE_CHARS)
    expect(importMetaBackupCode('A'.repeat(MAX_BACKUP_CODE_CHARS + 1))).toEqual({
      ok: false,
      reason: 'oversized',
    });
    expect(
      importMetaBackupCode(`${' '.repeat(MAX_BACKUP_CODE_CHARS - code.length + 1)}${code}`),
    ).toEqual({
      ok: false,
      reason: 'oversized',
    });

    // 5. Valid checksum over invalid base64url / invalid UTF-8 / invalid JSON -> invalid_payload
    const badB64Payload = 'not+valid/base64===';
    const badB64Code = `${BACKUP_CODE_PREFIX}-${computeBackupChecksum(BACKUP_CODE_PREFIX, badB64Payload)}-${badB64Payload}`;
    expect(importMetaBackupCode(badB64Code)).toEqual({ ok: false, reason: 'invalid_payload' });

    // Invalid UTF-8 byte sequence (0xff, 0xfe) encoded in valid base64url
    const badUtf8B64 = '__4'; // decodes to [0xff, 0xfe]
    const badUtf8Code = `${BACKUP_CODE_PREFIX}-${computeBackupChecksum(BACKUP_CODE_PREFIX, badUtf8B64)}-${badUtf8B64}`;
    expect(importMetaBackupCode(badUtf8Code)).toEqual({ ok: false, reason: 'invalid_payload' });

    const badJsonCode = forgeSignedBackupCode('{broken_json');
    expect(importMetaBackupCode(badJsonCode)).toEqual({ ok: false, reason: 'invalid_payload' });

    // Storage remained 100% untouched across all failed imports
    expect(storage.setCalls).toBe(setCallsBefore);
    expect(storage.removeCalls).toBe(removeCallsBefore);
    expect(storage.getItem(META_STORAGE_KEY)).toBe(baselineRaw);
  });

  it('rejects every structural, numerical, prototype-pollution, and unlock-forgery tamper in BOTH backup codes and signed v2 storage', () => {
    const storage = new MemoryStorage();
    const baseMeta = settleRunToMeta(
      null,
      buildTerminalRun(9001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 30,
        relics: ['relic_night_lantern'],
      }),
      CONTENT_PACK,
    );
    expect(saveMetaProgress(baseMeta, storage, () => 1796500000000).ok).toBe(true);
    const validSaved = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;

    const validEntry = baseMeta.chronicle![0]!;
    const validDiffRecord = baseMeta.difficultyRecords!.standard!;

    const expectTamperedRejected = (
      label: string,
      mutatedMeta: Record<string, unknown>,
      expectedLoadReason: 'invalid_meta_fields' | 'tampered_meta_unlocks' = 'invalid_meta_fields',
    ): void => {
      // 1. Export must reject invalid meta
      expect(exportMetaBackupCode(mutatedMeta as unknown as MetaProgress), `export: ${label}`).toEqual(
        { ok: false, reason: 'invalid_meta' },
      );

      // 2. Forged checksum-valid backup code must reject with invalid_meta
      const forgedCode = forgeSignedBackupCode(JSON.stringify(mutatedMeta));
      expect(importMetaBackupCode(forgedCode), `backup import: ${label}`).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });

      // 3. Re-signed v2 storage payload must reject as corrupted in loadMetaSave
      const testStorage = new MemoryStorage();
      const signedV2: Record<string, unknown> = {
        ...validSaved,
        ...mutatedMeta,
      };
      // Only compute hash when object has no unsafe keys (loadMetaSave rejects unsafe keys before hash anyway)
      const hasUnsafe =
        JSON.stringify(signedV2).includes('"__proto__"') ||
        JSON.stringify(signedV2).includes('"constructor"') ||
        JSON.stringify(signedV2).includes('"prototype"');
      if (!hasUnsafe) {
        signedV2['metaHash'] = computeMetaHash(signedV2 as unknown as MetaSavePayload);
      }
      testStorage.setItem(META_STORAGE_KEY, JSON.stringify(signedV2));
      const loaded = loadMetaSave(testStorage);
      expect(loaded, `loadMetaSave: ${label}`).toEqual({
        status: 'corrupted',
        reason: expectedLoadReason,
      });
    };

    const stripWrapper = (p: MetaSavePayload): Record<string, unknown> => {
      const { schemaVersion: _sv, savedAt: _sa, metaHash: _mh, migratedFromVersion: _mv, ...rest } = p;
      void _sv;
      void _sa;
      void _mh;
      void _mv;
      return rest;
    };
    const clean = stripWrapper(validSaved);

    // Null chronicle / null difficultyRecords
    expectTamperedRejected('chronicle: null', { ...clean, chronicle: null });
    expectTamperedRejected('difficultyRecords: null', { ...clean, difficultyRecords: null });

    // Chronicle length 11 (> 10)
    expectTamperedRejected('chronicle length 11', {
      ...clean,
      chronicle: Array.from({ length: 11 }, (_, idx) => ({ ...validEntry, runNumber: idx + 1 })),
    });

    // Extra unknown key on chronicle entry & difficulty record
    expectTamperedRejected('extra key in chronicle entry', {
      ...clean,
      chronicle: [{ ...validEntry, rogueField: 123 }],
    });
    expectTamperedRejected('extra key in difficulty record', {
      ...clean,
      difficultyRecords: { standard: { ...validDiffRecord, rogueField: true } },
    });

    // Numerical invariants on DifficultyClearRecord
    expectTamperedRejected('victories > runs', {
      ...clean,
      runsAttempted: 2,
      runsCompleted: 2,
      difficultyRecords: { standard: { ...validDiffRecord, runs: 1, victories: 2 } },
    });
    expectTamperedRejected('bestStreak < currentStreak', {
      ...clean,
      runsAttempted: 2,
      runsCompleted: 2,
      difficultyRecords: {
        standard: { ...validDiffRecord, runs: 2, victories: 2, currentStreak: 2, bestStreak: 1 },
      },
    });
    expectTamperedRejected('bestStreak > victories', {
      ...clean,
      runsAttempted: 2,
      runsCompleted: 1,
      difficultyRecords: {
        standard: { ...validDiffRecord, runs: 2, victories: 1, currentStreak: 0, bestStreak: 2 },
      },
    });
    expectTamperedRejected('victories === 0 with fastestVictoryTurns', {
      ...clean,
      difficultyRecords: {
        standard: {
          runs: 1,
          victories: 0,
          currentStreak: 0,
          bestStreak: 0,
          bestFloor: 3,
          fastestVictoryTurns: 12,
        },
      },
    });
    expectTamperedRejected('invalid difficulty key', {
      ...clean,
      difficultyRecords: { nightmare: validDiffRecord },
    });
    expectTamperedRejected('float turns in chronicle', {
      ...clean,
      chronicle: [{ ...validEntry, turns: 12.5 }],
    });
    expectTamperedRejected('negative turns in chronicle', {
      ...clean,
      chronicle: [{ ...validEntry, turns: -1 }],
    });
    expectTamperedRejected('maxFloor out of 1..5 range (6)', {
      ...clean,
      bestFloor: 6,
      chronicle: [{ ...validEntry, maxFloor: 6 }],
    });
    expectTamperedRejected('bestFloor out of 1..5 range (0)', {
      ...clean,
      difficultyRecords: { standard: { ...validDiffRecord, bestFloor: 0 } },
    });
    expectTamperedRejected('empty string in partySpeciesIds', {
      ...clean,
      chronicle: [{ ...validEntry, partySpeciesIds: [''] }],
    });
    expectTamperedRejected('partySpeciesIds length > 4', {
      ...clean,
      chronicle: [
        {
          ...validEntry,
          partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele', 'corrode_rust'],
        },
      ],
    });
    expectTamperedRejected('relicIds length > 32', {
      ...clean,
      chronicle: [
        {
          ...validEntry,
          relicIds: Array.from({ length: 33 }, (_, i) => `relic_${i}`),
        },
      ],
    });
    expectTamperedRejected('finalFoeSpeciesId > 64 chars', {
      ...clean,
      chronicle: [{ ...validEntry, finalFoeSpeciesId: 'a'.repeat(65) }],
    });

    // Cross-field aggregate totals violation
    expectTamperedRejected('sum(difficultyRecords.runs) > runsAttempted', {
      ...clean,
      runsAttempted: 1,
      runsCompleted: 1,
      difficultyRecords: {
        standard: { ...validDiffRecord, runs: 2, victories: 1 },
      },
    });
    expectTamperedRejected('chronicle maxFloor > meta.bestFloor', {
      ...clean,
      bestFloor: 2,
      lastRunSummary: null,
      difficultyRecords: { standard: { ...validDiffRecord, bestFloor: 2 } },
      chronicle: [{ ...validEntry, maxFloor: 4 }],
    });

    // Forged locked difficulty ('ashen' requires 12 bound species; baseMeta only has 3!)
    expectTamperedRejected(
      'forged locked ashen difficulty record',
      {
        ...clean,
        difficultyRecords: { ashen: validDiffRecord },
      },
      'tampered_meta_unlocks',
    );
    expectTamperedRejected(
      'forged locked ashen chronicle entry',
      {
        ...clean,
        chronicle: [{ ...validEntry, difficulty: 'ashen' }],
      },
      'tampered_meta_unlocks',
    );

    // Top-level unknown extra key rejected in backup code
    const extraTopLevelCode = forgeSignedBackupCode(JSON.stringify({ ...clean, extraEvil: 1 }));
    expect(importMetaBackupCode(extraTopLevelCode)).toEqual({
      ok: false,
      reason: 'invalid_meta',
    });

    // Prototype pollution via raw JSON (__proto__, constructor, prototype)
    for (const unsafeKey of ['__proto__', 'constructor', 'prototype'] as const) {
      const poisonedDiffJson = JSON.stringify(clean).replace(
        '"difficultyRecords":{',
        `"difficultyRecords":{"${unsafeKey}":{"runs":1,"victories":1,"currentStreak":1,"bestStreak":1,"bestFloor":5},`,
      );
      expect(importMetaBackupCode(forgeSignedBackupCode(poisonedDiffJson)), unsafeKey).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });

      const poisonedV2Json = JSON.stringify(validSaved).replace(
        '"difficultyRecords":{',
        `"difficultyRecords":{"${unsafeKey}":{"runs":1,"victories":1,"currentStreak":1,"bestStreak":1,"bestFloor":5},`,
      );
      const pollStorage = new MemoryStorage();
      pollStorage.setItem(META_STORAGE_KEY, poisonedV2Json);
      expect(loadMetaSave(pollStorage), `loadMetaSave ${unsafeKey}`).toEqual({
        status: 'corrupted',
        reason: 'invalid_meta_fields',
      });
    }

    // Storage resilience: unavailable, throwing setItem, unreadable existing save on merge
    const validCode = exportMetaBackupCode(baseMeta);
    expect(validCode.ok).toBe(true);
    if (!validCode.ok) return;

    expect(importMetaBackupToStorage(validCode.code, null)).toEqual({
      ok: false,
      reason: 'storage_unavailable',
    });

    const quotaStorage = new MemoryStorage();
    quotaStorage.throwOnSet = true;
    expect(importMetaBackupToStorage(validCode.code, quotaStorage)).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
    });

    const futureStorage = new MemoryStorage();
    const futureRaw = JSON.stringify({ schemaVersion: 99, savedAt: 1000 });
    futureStorage.setItem(META_STORAGE_KEY, futureRaw);
    const futureSetsBefore = futureStorage.setCalls;
    expect(importMetaBackupToStorage(validCode.code, futureStorage, { mode: 'merge' })).toEqual({
      ok: false,
      reason: 'existing_meta_unreadable',
    });
    expect(futureStorage.setCalls).toBe(futureSetsBefore);
    expect(futureStorage.getItem(META_STORAGE_KEY)).toBe(futureRaw);

    // Direct validator guards
    expect(isValidRunChronicle(null)).toBe(false);
    expect(isValidDifficultyRecords(null)).toBe(false);
    expect(evaluateMetaProgress(baseMeta, CONTENT_PACK).unlockedDifficultyIds).toEqual([
      'standard',
      'abyssal',
    ]);
  });
});

describe('RedTeam Audit Regression Guards (P1-1, P1-2, P1-3, P2-1, P2-2)', () => {
  it('[P1-1] rejects runs === 0 in difficultyRecords across validation, backup codes, storage load, and monotonic merge without forging locked difficulties or bestFloor', () => {
    const forgedZeroRecord: DifficultyClearRecord = {
      runs: 0,
      victories: 0,
      currentStreak: 0,
      bestStreak: 0,
      bestFloor: 5,
    };

    // 1. Direct validator must require runs >= 1
    expect(isValidDifficultyClearRecord(forgedZeroRecord)).toBe(false);
    expect(isValidDifficultyRecords({ abyssal: forgedZeroRecord })).toBe(false);

    // 2. Meta with only 1 standard floor-1 defeat (ashen & abyssal strictly LOCKED)
    const storage = new MemoryStorage();
    const legitDefeat = settleRunToMeta(
      null,
      buildTerminalRun(11001, 'gameover', {
        difficultyId: 'standard',
        floor: 1,
        tick: 12,
      }),
      CONTENT_PACK,
    );
    expect(legitDefeat.bestFloor).toBe(1);
    expect(legitDefeat.runsCompleted).toBe(0);
    expect(legitDefeat.unlockedDifficultyIds).toEqual(['standard']);
    expect(saveMetaProgress(legitDefeat, storage, () => 1796600000000).ok).toBe(true);
    const savedBase = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    const {
      schemaVersion: _sv,
      savedAt: _sa,
      metaHash: _mh,
      migratedFromVersion: _mv,
      ...cleanBase
    } = savedBase;
    void _sv;
    void _sa;
    void _mh;
    void _mv;

    const poisonedMeta: MetaProgress = {
      ...(cleanBase as unknown as MetaProgress),
      difficultyRecords: {
        standard: legitDefeat.difficultyRecords!.standard!,
        abyssal: forgedZeroRecord,
      },
    };

    // Must fail isValidMetaProgress, exportMetaBackupCode, importMetaBackupCode, AND loadMetaSave!
    expect(isValidMetaProgress(poisonedMeta, { content: CONTENT_PACK })).toBe(false);
    expect(exportMetaBackupCode(poisonedMeta, { content: CONTENT_PACK })).toEqual({
      ok: false,
      reason: 'invalid_meta',
    });
    const forgedCode = forgeSignedBackupCode(JSON.stringify(poisonedMeta));
    expect(importMetaBackupCode(forgedCode, legitDefeat, { mode: 'merge' })).toEqual({
      ok: false,
      reason: 'invalid_meta',
    });

    const poisonedStorage = new MemoryStorage();
    const signedV2: Record<string, unknown> = {
      ...savedBase,
      difficultyRecords: poisonedMeta.difficultyRecords,
    };
    signedV2['metaHash'] = computeMetaHash(signedV2 as unknown as MetaSavePayload);
    poisonedStorage.setItem(META_STORAGE_KEY, JSON.stringify(signedV2));
    expect(loadMetaSave(poisonedStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_meta_fields',
    });

    // 3. mergeDifficultyRecords & mergeMetaProgressMonotonic must NEVER accept runs === 0 or forge bestFloor
    const mergedRecs = mergeDifficultyRecords(
      { standard: { runs: 1, victories: 0, currentStreak: 0, bestStreak: 0, bestFloor: 1 } },
      { standard: forgedZeroRecord, abyssal: forgedZeroRecord },
    );
    expect(mergedRecs?.standard?.bestFloor).toBe(1);
    expect(mergedRecs?.abyssal).toBeUndefined();

    const mergedMeta = mergeMetaProgressMonotonic(legitDefeat, poisonedMeta, CONTENT_PACK);
    expect(mergedMeta.bestFloor).toBe(1);
    expect(mergedMeta.difficultyRecords?.abyssal).toBeUndefined();
    expect(mergedMeta.difficultyRecords?.standard?.bestFloor).toBe(1);
    expect(isValidMetaProgress(mergedMeta, { content: CONTENT_PACK })).toBe(true);

    // 4. Exhausted runsAttempted budget during save sanitization must OMIT overflowed difficulties instead of emitting runs === 0
    const exhaustStorage = new MemoryStorage();
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const unlockedAll = settleRunToMeta(
      null,
      buildTerminalRun(11002, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 30,
        pactedExtraSpeciesIds: twelveSpecies,
      }),
      CONTENT_PACK,
    );
    const overBudgetMeta: MetaProgress = {
      ...unlockedAll,
      runsAttempted: 1,
      runsCompleted: 1,
      difficultyRecords: {
        standard: { runs: 1, victories: 1, currentStreak: 1, bestStreak: 1, bestFloor: 5, fastestVictoryTurns: 30 },
        ashen: { runs: 2, victories: 0, currentStreak: 0, bestStreak: 0, bestFloor: 4 },
      },
    };
    expect(saveMetaProgress(overBudgetMeta, exhaustStorage, () => 1796600001000).ok).toBe(true);
    const reloadedExhaust = loadMetaSave(exhaustStorage);
    expect(reloadedExhaust.status).toBe('ok');
    if (reloadedExhaust.status === 'ok') {
      expect(reloadedExhaust.data.difficultyRecords?.standard?.runs).toBe(1);
      expect(reloadedExhaust.data.difficultyRecords?.ashen).toBeUndefined();
    }
  });

  it('[P1-2] enforces unknown forward-compat codex cap (totalSpeciesCount - known & MAX_CODEX_ENTRIES=512) during cross-device merge and guards localStorage writes with isValidMetaProgress', () => {
    const allKnownIds = CONTENT_PACK.species.map((s) => s.id);
    const knownCount = allKnownIds.length;

    const buildForwardCompatMeta = (
      unknownEntries: ReadonlyArray<{
        readonly id: string;
        readonly seenCount: number;
        readonly pactedCount: number;
      }>,
      totalSpeciesCount: number,
    ): MetaProgress => {
      const entries: Record<string, CodexEntry> = {};
      for (const spId of allKnownIds) {
        entries[spId] = {
          speciesId: spId,
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      let pactedCount = allKnownIds.length;
      for (const u of unknownEntries) {
        entries[u.id] = {
          speciesId: u.id,
          seenCount: u.seenCount,
          pactedCount: u.pactedCount,
          discoveredAffixes: [],
        };
        if (u.pactedCount > 0) {
          pactedCount += 1;
        }
      }
      const codex: CodexSnapshot = {
        entries,
        pactedSpeciesCount: pactedCount,
        totalSpeciesCount,
        globalBonusBp: Math.min(1000, Math.floor((pactedCount * 1000) / totalSpeciesCount)),
      };
      const base: MetaProgress = {
        codex,
        unlockedRelicIds: [],
        bestFloor: 5,
        runsCompleted: 1,
        runsAttempted: 1,
      };
      const evaluated = evaluateMetaProgress(base, CONTENT_PACK);
      return {
        ...base,
        unlockedStarterIds: evaluated.unlockedStarterIds,
        unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
        unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
        unlockedRuleIds: evaluated.unlockedRuleIds,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        selectedStartingRelicId: null,
        selectedDifficultyId: 'standard',
        lastRunSummary: null,
        lastRunUnlocks: [],
      };
    };

    // Case A: Disjoint seen-only forward-compat unknown entries exceeding totalSpeciesCount - KNOWN_SPECIES_COUNT
    const totalA = knownCount + 2;
    const deviceA = buildForwardCompatMeta(
      [
        { id: 'future_a1', seenCount: 2, pactedCount: 0 },
        { id: 'future_a2', seenCount: 2, pactedCount: 0 },
      ],
      totalA,
    );
    const deviceB = buildForwardCompatMeta(
      [
        { id: 'future_b1', seenCount: 3, pactedCount: 1 },
        { id: 'future_b2', seenCount: 2, pactedCount: 0 },
      ],
      totalA,
    );
    expect(isValidMetaProgress(deviceA)).toBe(true);
    expect(isValidMetaProgress(deviceB)).toBe(true);

    const exportA = exportMetaBackupCode(deviceA);
    const exportB = exportMetaBackupCode(deviceB);
    expect(exportA.ok).toBe(true);
    expect(exportB.ok).toBe(true);
    if (!exportA.ok || !exportB.ok) return;

    // Cross-device backup merge MUST produce valid MetaProgress & NOT brick localStorage
    const storageA = new MemoryStorage();
    expect(saveMetaProgress(deviceA, storageA, () => 1796700000000).ok).toBe(true);
    expect(loadMetaSave(storageA).status).toBe('ok');

    const storageMergeRes = importMetaBackupToStorage(exportB.code, storageA, {
      mode: 'merge',
      now: () => 1796700001000,
    });
    expect(storageMergeRes.ok).toBe(true);
    if (!storageMergeRes.ok) return;
    expect(isValidMetaProgress(storageMergeRes.meta)).toBe(true);

    const mergedUnknownKeys = Object.keys(storageMergeRes.meta.codex.entries).filter(
      (k) => !allKnownIds.includes(k),
    );
    expect(mergedUnknownKeys.length).toBeLessThanOrEqual(
      storageMergeRes.meta.codex.totalSpeciesCount - knownCount,
    );
    expect(Object.keys(storageMergeRes.meta.codex.entries).length).toBeLessThanOrEqual(512);
    // Pacted unknown entry (future_b1) is deterministically prioritized over seen-only entries
    expect(mergedUnknownKeys).toContain('future_b1');

    // Authoritative reload MUST succeed (never brick localStorage!)
    const reloadedA = loadMetaSave(storageA);
    expect(reloadedA.status).toBe('ok');

    // Commutative & idempotent deterministic tie-break
    const mergeAB = importMetaBackupCode(exportB.code, deviceA, { mode: 'merge' });
    const mergeBA = importMetaBackupCode(exportA.code, deviceB, { mode: 'merge' });
    expect(mergeAB.ok).toBe(true);
    expect(mergeBA.ok).toBe(true);
    if (mergeAB.ok && mergeBA.ok) {
      expect(mergeAB.meta.codex).toEqual(mergeBA.meta.codex);
      const mergeAgain = importMetaBackupCode(exportB.code, mergeAB.meta, { mode: 'merge' });
      expect(mergeAgain.ok).toBe(true);
      if (mergeAgain.ok) {
        expect(mergeAgain.meta.codex).toEqual(mergeAB.meta.codex);
      }
    }

    // Case B: Disjoint forward-compat unknown entries exceeding MAX_CODEX_ENTRIES = 512
    // Device A sits at the 512-entry cap in localStorage (60 known + 452 unknown);
    // Device B exports a compact NC1 backup code carrying 50 DIFFERENT unknown entries (512 + 50 = 562 > 512).
    const bigUnknownA = Array.from({ length: 512 - knownCount }, (_, i) => ({
      id: `a${i}`,
      seenCount: 2,
      pactedCount: 1,
    }));
    const bigUnknownB = Array.from({ length: 50 }, (_, i) => ({
      id: `b${i}`,
      seenCount: 5,
      pactedCount: 2,
    }));
    const bigDeviceA = buildForwardCompatMeta(bigUnknownA, 800);
    const bigDeviceB = buildForwardCompatMeta(bigUnknownB, 800);
    expect(isValidMetaProgress(bigDeviceA)).toBe(true);
    expect(isValidMetaProgress(bigDeviceB)).toBe(true);

    const bigCodeB = exportMetaBackupCode(bigDeviceB);
    expect(bigCodeB.ok).toBe(true);
    if (!bigCodeB.ok) return;

    const bigStorage = new MemoryStorage();
    expect(saveMetaProgress(bigDeviceA, bigStorage, () => 1796700002000).ok).toBe(true);
    const bigMergeRes = importMetaBackupToStorage(bigCodeB.code, bigStorage, {
      mode: 'merge',
      now: () => 1796700003000,
    });
    expect(bigMergeRes.ok).toBe(true);
    if (!bigMergeRes.ok) return;
    expect(Object.keys(bigMergeRes.meta.codex.entries).length).toBe(512);
    expect(isValidMetaProgress(bigMergeRes.meta)).toBe(true);
    expect(loadMetaSave(bigStorage).status).toBe('ok');

    // Direct monotonic merge of 452 + 452 disjoint unknown entries also stays strictly <= 512 and valid
    const bigDeviceBFull = buildForwardCompatMeta(
      Array.from({ length: 512 - knownCount }, (_, i) => ({
        id: `z${i}`,
        seenCount: 2,
        pactedCount: 1,
      })),
      1000,
    );
    const directMerged = mergeMetaProgressMonotonic(bigDeviceA, bigDeviceBFull);
    expect(Object.keys(directMerged.codex.entries).length).toBe(512);
    expect(isValidMetaProgress(directMerged)).toBe(true);
  });

  it('[P1-3] compareChronicleNewestFirst obeys strict weak/total ordering (transitivity, antisymmetry, irreflexivity) and permutation-invariant mergeChronicleEntries across mixed recordedOrder entries', () => {
    const makeEntry = (
      runNumber: number,
      seed: number,
      recordedOrder?: number,
    ): RunChronicleEntry => ({
      runNumber,
      seed,
      difficulty: 'standard',
      outcome: 'victory',
      maxFloor: 5,
      turns: 25,
      defeatedCount: 5,
      bondedCount: 1,
      partySpeciesIds: ['echo_eave'],
      relicIds: [],
      ...(recordedOrder !== undefined ? { recordedOrder } : {}),
    });

    // Exact RedTeam counterexample triple (A, B, C) that formed non-transitive cycle C < B < A < C,
    // plus boundary recordedOrder === 0 and tied runNumber / recordedOrder / turns / difficulty entries
    const entries: readonly RunChronicleEntry[] = [
      makeEntry(1, 101, 100), // A: high recordedOrder, low runNumber
      makeEntry(2, 102, undefined), // B: missing recordedOrder, mid runNumber
      makeEntry(3, 103, 50), // C: lower recordedOrder, high runNumber
      makeEntry(4, 104, 0), // D: recordedOrder === 0 (must not collide with missing!)
      makeEntry(2, 105, undefined), // E: tied runNumber with B, missing recordedOrder
      makeEntry(1, 106, 100), // F: tied recordedOrder & runNumber with A
      { ...makeEntry(2, 102, undefined), outcome: 'defeat', turns: 18 }, // G: tied runNumber/seed, defeat
      { ...makeEntry(2, 102, undefined), difficulty: 'abyssal', turns: 25 }, // H: tied runNumber/seed, abyssal
    ];

    // Direct mathematical strict total order property check across ALL N^3 triples (8^3 = 512 triples):
    for (let i = 0; i < entries.length; i += 1) {
      const x = entries[i]!;
      // Irreflexivity / reflexivity of equality
      expect(compareChronicleNewestFirst(x, x)).toBe(0);
      for (let j = 0; j < entries.length; j += 1) {
        const y = entries[j]!;
        const xy = Math.sign(compareChronicleNewestFirst(x, y));
        const yx = Math.sign(compareChronicleNewestFirst(y, x));
        // Antisymmetry
        expect(xy).toBe(yx === 0 ? 0 : -yx);
        if (i !== j) {
          // Strict totality on distinct entries
          expect(xy).not.toBe(0);
        }
        for (let k = 0; k < entries.length; k += 1) {
          const z = entries[k]!;
          const yz = Math.sign(compareChronicleNewestFirst(y, z));
          const xz = Math.sign(compareChronicleNewestFirst(x, z));
          // Transitivity
          if (xy < 0 && yz < 0) {
            expect(xz, `transitivity failed for (${i}, ${j}, ${k})`).toBeLessThan(0);
          }
          if (xy === 0 && yz === 0) {
            expect(xz).toBe(0);
          }
        }
      }
    }

    // Generate all 24 permutations of the core 4 entries [A, B, C, D]
    const permute = <T,>(items: readonly T[]): T[][] => {
      if (items.length <= 1) return [[...items]];
      const out: T[][] = [];
      for (let i = 0; i < items.length; i += 1) {
        const rest = [...items.slice(0, i), ...items.slice(i + 1)];
        for (const sub of permute(rest)) {
          out.push([items[i]!, ...sub]);
        }
      }
      return out;
    };

    const core4 = entries.slice(0, 4);
    const perms4 = permute(core4);
    const canonical4 = mergeChronicleEntries(perms4[0], undefined);
    expect(canonical4?.length).toBe(4);
    for (let i = 1; i < perms4.length; i += 1) {
      expect(mergeChronicleEntries(perms4[i], undefined), `perm #${i} of 4`).toEqual(canonical4);
    }

    // Also test all 6 permutations of the 3-cycle [A, B, C] split across (existing, incoming)
    const core3 = entries.slice(0, 3);
    const perms3 = permute(core3);
    const canonical3 = mergeChronicleEntries(perms3[0], undefined);
    for (const p of perms3) {
      expect(mergeChronicleEntries([p[0]!], [p[1]!, p[2]!])).toEqual(canonical3);
      expect(mergeChronicleEntries([p[0]!, p[1]!], [p[2]!])).toEqual(canonical3);
    }

    // Also verify all 6 entries yield identical order in reverse vs forward
    const forward6 = mergeChronicleEntries(entries, undefined);
    const reverse6 = mergeChronicleEntries([...entries].reverse(), undefined);
    expect(forward6).toEqual(reverse6);
  });

  it('[P2-1] settleRunToMeta enforces MAX_BOUNDED_RUN_INT sum cap across difficultyRecords so settled MetaProgress always passes isValidMetaProgress & backup export', () => {
    const MAX_CAP = 1_000_000_000;
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const unlockedBase = settleRunToMeta(
      null,
      buildTerminalRun(12001, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 30,
        pactedExtraSpeciesIds: twelveSpecies,
      }),
      CONTENT_PACK,
    );

    // Case 1: sum(difficultyRecords.runs) already === MAX_BOUNDED_RUN_INT across standard + ashen
    const atCapMeta: MetaProgress = {
      ...unlockedBase,
      runsAttempted: MAX_CAP,
      runsCompleted: MAX_CAP,
      difficultyRecords: {
        standard: {
          runs: MAX_CAP - 1,
          victories: MAX_CAP - 1,
          currentStreak: 1,
          bestStreak: 1,
          bestFloor: 5,
          fastestVictoryTurns: 30,
        },
        ashen: {
          runs: 1,
          victories: 1,
          currentStreak: 1,
          bestStreak: 1,
          bestFloor: 5,
          fastestVictoryTurns: 30,
        },
      },
    };
    expect(isValidMetaProgress(atCapMeta, { content: CONTENT_PACK })).toBe(true);

    const settledAshen = settleRunToMeta(
      atCapMeta,
      buildTerminalRun(12002, 'victory', { difficultyId: 'ashen', floor: 5, tick: 22 }),
      CONTENT_PACK,
    );
    expect(isValidMetaProgress(settledAshen, { content: CONTENT_PACK })).toBe(true);
    expect(exportMetaBackupCode(settledAshen, { content: CONTENT_PACK }).ok).toBe(true);
    const sumRunsAshen =
      (settledAshen.difficultyRecords?.standard?.runs ?? 0) +
      (settledAshen.difficultyRecords?.ashen?.runs ?? 0) +
      (settledAshen.difficultyRecords?.abyssal?.runs ?? 0);
    expect(sumRunsAshen).toBeLessThanOrEqual(settledAshen.runsAttempted);
    expect(settledAshen.runsAttempted).toBeLessThanOrEqual(MAX_CAP);
    expect(settledAshen.difficultyRecords?.ashen?.fastestVictoryTurns).toBe(22);

    // Case 2: single difficulty already holds full MAX_BOUNDED_RUN_INT, settling a new difficulty (abyssal)
    const singleAtCapMeta: MetaProgress = {
      ...unlockedBase,
      runsAttempted: MAX_CAP,
      runsCompleted: MAX_CAP,
      difficultyRecords: {
        standard: {
          runs: MAX_CAP,
          victories: MAX_CAP,
          currentStreak: 1,
          bestStreak: 1,
          bestFloor: 5,
          fastestVictoryTurns: 30,
        },
      },
    };
    expect(isValidMetaProgress(singleAtCapMeta, { content: CONTENT_PACK })).toBe(true);

    const settledAbyssal = settleRunToMeta(
      singleAtCapMeta,
      buildTerminalRun(12003, 'victory', { difficultyId: 'abyssal', floor: 5, tick: 19 }),
      CONTENT_PACK,
    );
    expect(isValidMetaProgress(settledAbyssal, { content: CONTENT_PACK })).toBe(true);
    expect(exportMetaBackupCode(settledAbyssal, { content: CONTENT_PACK }).ok).toBe(true);
    const capStorage = new MemoryStorage();
    expect(saveMetaProgress(settledAbyssal, capStorage, () => 1796800000000).ok).toBe(true);
    expect(loadMetaSave(capStorage).status).toBe('ok');
  });

  it('[P2-2] keeps src/save module graph strictly acyclic with zero duplicated storage/progression helpers in chronicle.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const saveDir = path.join(repoRoot, 'src/save');
    const chronicleSrc = fs.readFileSync(path.join(saveDir, 'chronicle.ts'), 'utf8');
    const progressionSrc = fs.readFileSync(path.join(saveDir, 'progression.ts'), 'utf8');
    const storageSrc = fs.readFileSync(path.join(saveDir, 'storage.ts'), 'utf8');

    // chronicle.ts must NOT import storage.ts or duplicate storage hashing / localStorage import logic
    expect(chronicleSrc).not.toMatch(/from\s+['"]\.\/storage['"]/);
    expect(chronicleSrc).not.toContain('Fnv1a64HasherLocal');
    expect(chronicleSrc).not.toContain('computeV2MetaPayloadHash');
    expect(chronicleSrc).not.toContain('parseExistingStoredMeta');
    expect(chronicleSrc).not.toContain('export function importMetaBackupToStorage');

    // progression.ts must NOT duplicate chronicle sanitization helpers
    expect(progressionSrc).not.toContain('cloneSanitizedChronicleList');
    expect(progressionSrc).not.toContain('cloneSanitizedDifficultyRecords');
    expect(progressionSrc).not.toContain('MAX_CHRONICLE_ENTRIES_LOCAL');

    // storage.ts owns importMetaBackupToStorage and validates with isValidMetaProgress before writing
    expect(storageSrc).toContain('export function importMetaBackupToStorage');

    // Static DFS cycle detector across ALL src/save/*.ts local relative imports (value + type!)
    const tsFiles = fs
      .readdirSync(saveDir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => f.replace(/\.ts$/, ''));
    const edges = new Map<string, string[]>();
    const importRe = /\bfrom\s+['"]\.\/([A-Za-z0-9_-]+)['"]/g;
    for (const mod of tsFiles) {
      const src = fs.readFileSync(path.join(saveDir, `${mod}.ts`), 'utf8');
      const deps = new Set<string>();
      for (const m of src.matchAll(importRe)) {
        if (m[1] !== undefined) {
          deps.add(m[1]);
        }
      }
      edges.set(mod, [...deps]);
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of edges.get(node) ?? []) {
        if (hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };
    for (const mod of tsFiles) {
      expect(hasCycle(mod), `import cycle detected starting at src/save/${mod}.ts`).toBe(false);
    }
  });
});

describe('Stage 12.1 — Cross-Device Chat/Clipboard Copy-Paste Tolerance (NC1)', () => {
  it('accepts line-wrapped, backticked, Markdown-fenced, quoted, nested, and zero-width/BOM NC1 codes in import, inspect, and storage import', () => {
    const extraSpecies = CONTENT_PACK.species.slice(3, 5).map((s) => s.id);
    const sampleRelicId = CONTENT_PACK.relics[0]!.id;
    const meta = settleRunToMeta(
      createDefaultMetaProgress(CONTENT_PACK),
      buildTerminalRun(12101, 'victory', {
        difficultyId: 'standard',
        floor: 5,
        tick: 28,
        pactedExtraSpeciesIds: extraSpecies,
        relics: [sampleRelicId],
      }),
      CONTENT_PACK,
    );
    const exported = exportMetaBackupCode(meta, { content: CONTENT_PACK });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const code = exported.code;

    const firstDash = code.indexOf('-');
    const secondDash = code.indexOf('-', firstDash + 1);
    const splitA = code.slice(0, firstDash + 6);
    const splitB = code.slice(firstDash + 6, secondDash + 12);
    const splitC = code.slice(secondDash + 12);

    const wrappedVariants: readonly { readonly label: string; readonly input: string }[] = [
      {
        label: 'CRLF + spaces line wrap',
        input: `  ${splitA}\r\n  ${splitB}\n\t${splitC}  `,
      },
      {
        label: 'inline backticks',
        input: `\`${code}\``,
      },
      {
        label: 'Markdown triple-backtick text fence + internal line wrap',
        input: `\`\`\`text\n${splitA}\r\n${splitB}\n${splitC}\n\`\`\``,
      },
      {
        label: 'Markdown triple-backtick fence without language tag',
        input: `\`\`\`\n${code}\n\`\`\``,
      },
      {
        label: 'Markdown triple-backtick fence starting directly with NC1 line-wrap (NC tag preserved)',
        input: `\`\`\`${code.slice(0, 10)}\n${code.slice(10)}\`\`\``,
      },
      {
        label: 'Chinese curly double quotes',
        input: `“${code}”`,
      },
      {
        label: 'Chinese corner brackets 「...」',
        input: `「${code}」`,
      },
      {
        label: 'Chinese white corner brackets 『...』',
        input: `『${code}』`,
      },
      {
        label: 'Chinese lenticular brackets 【...】',
        input: `【${code}】`,
      },
      {
        label: 'straight double / single / curly single / angle brackets',
        input: `<${code}>`,
      },
      {
        label: 'straight double quotes',
        input: `"${code}"`,
      },
      {
        label: 'straight single quotes',
        input: `'${code}'`,
      },
      {
        label: 'curly single quotes',
        input: `‘${code}’`,
      },
      {
        label: '2-layer nested quotes + inline backticks',
        input: `“ \u200B \`${splitA} ${splitB}\r\n${splitC}\` \uFEFF ”`,
      },
      {
        label: '2-layer nested brackets + Markdown fence',
        input: `「\`\`\`txt\r\n${code}\r\n\`\`\`」`,
      },
      {
        label: 'BOM + zero-width space/joiner + word-joiner + soft-hyphen',
        input: `\uFEFF\u200B${splitA}\u200C${splitB}\u200D\u2060\u00AD${splitC}\u200B\uFEFF`,
      },
      {
        label: '[Audit #3a] Markdown fence with leading space & zero-width char before language tag',
        input: `\`\`\` \u200Btext\r\n${splitA}\n${splitB}${splitC}\n\`\`\``,
      },
    ];

    for (const variant of wrappedVariants) {
      const imported = importMetaBackupCode(variant.input, undefined, {
        mode: 'replace',
        content: CONTENT_PACK,
      });
      expect(imported.ok, `importMetaBackupCode failed for: ${variant.label}`).toBe(true);
      if (imported.ok) {
        expect(imported.meta, variant.label).toEqual(meta);
      }

      const inspected = inspectMetaBackupCode(variant.input, meta, { content: CONTENT_PACK });
      expect(inspected.ok, `inspectMetaBackupCode failed for: ${variant.label}`).toBe(true);
      if (inspected.ok) {
        expect(inspected.incoming.runsAttempted).toBe(meta.runsAttempted);
        expect(inspected.isDowngradeVsCurrent).toBe(false);
      }
    }

    // Storage import wrapper also accepts chat-wrapped codes end-to-end
    const storage = new MemoryStorage();
    const storageImported = importMetaBackupToStorage(
      `\uFEFF\`\`\`text\n${splitA}\r\n${splitB}\u200B${splitC}\n\`\`\``,
      storage,
      { mode: 'replace', content: CONTENT_PACK, now: () => 1797000000000 },
    );
    expect(storageImported.ok).toBe(true);
    const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(loaded.status).toBe('ok');
  });

  it('preserves fail-closed DoS caps, checksum tamper rejection, version checks, and unmatched wrapper rejection', () => {
    const meta = settleRunToMeta(
      createDefaultMetaProgress(CONTENT_PACK),
      buildTerminalRun(12102, 'victory', { difficultyId: 'standard', floor: 5, tick: 20 }),
      CONTENT_PACK,
    );
    const exported = exportMetaBackupCode(meta, { content: CONTENT_PACK });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const code = exported.code;

    // 1. Oversized whitespace & zero-width bombs MUST fail with oversized BEFORE normalization
    expect(
      importMetaBackupCode(`${' '.repeat(MAX_BACKUP_CODE_CHARS - code.length + 1)}${code}`),
    ).toEqual({ ok: false, reason: 'oversized' });
    expect(
      importMetaBackupCode(`${'\u200B'.repeat(MAX_BACKUP_CODE_CHARS - code.length + 1)}${code}`),
    ).toEqual({ ok: false, reason: 'oversized' });
    expect(
      inspectMetaBackupCode(`${'\uFEFF'.repeat(MAX_BACKUP_CODE_CHARS + 16)}${code}`),
    ).toEqual({ ok: false, reason: 'oversized' });

    // 2. Single-char tamper inside fenced code MUST still fail with checksum_mismatch
    const lastChar = code[code.length - 1]!;
    const tamperedCode = `${code.slice(0, -1)}${lastChar === 'A' ? 'B' : 'A'}`;
    expect(importMetaBackupCode(`\`\`\`text\n${tamperedCode}\n\`\`\``)).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });

    // 3. Truncated code inside fenced code MUST still fail with checksum_mismatch
    expect(importMetaBackupCode(`「${code.slice(0, -1)}」`)).toEqual({
      ok: false,
      reason: 'checksum_mismatch',
    });

    // 4. Unsupported version prefix inside wrappers MUST still fail with unsupported_version
    expect(importMetaBackupCode(`\`\`\`text\nNC2${code.slice(3)}\n\`\`\``)).toEqual({
      ok: false,
      reason: 'unsupported_version',
    });

    // 5. Unmatched / mismatched wrappers & 3+ nested wrappers MUST still fail with invalid_format
    expect(importMetaBackupCode(`\`${code}`)).toEqual({ ok: false, reason: 'invalid_format' });
    expect(importMetaBackupCode(`“${code}」`)).toEqual({ ok: false, reason: 'invalid_format' });
    expect(importMetaBackupCode(`「${code}`)).toEqual({ ok: false, reason: 'invalid_format' });
    expect(importMetaBackupCode(`\`\`\`text\n${code}`)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(importMetaBackupCode(`“「\`${code}\`」”`)).toEqual({
      ok: false,
      reason: 'invalid_format',
    });

    // 6. Zero-width-only or empty wrapper strings MUST fail with invalid_format
    expect(importMetaBackupCode('\uFEFF\u200B\u200C\u200D\u2060\u00AD')).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(importMetaBackupCode('```\n```')).toEqual({ ok: false, reason: 'invalid_format' });
    expect(importMetaBackupCode('""')).toEqual({ ok: false, reason: 'invalid_format' });

    // 7. Direct unit assertions on exported normalizeTransferCodeInput
    expect(normalizeTransferCodeInput(`\`\`\`text\n${code}\n\`\`\``)).toBe(code);
    expect(normalizeTransferCodeInput(`“\`${code}\`”`)).toBe(code);
    expect(normalizeTransferCodeInput(`\`\`\`nc1-abc\nrest\`\`\``)).toBe('nc1-abcrest');
    expect(normalizeTransferCodeInput(`\`\`\`c++\r\n${code}\r\n\`\`\``)).toBe(code);
    expect(normalizeTransferCodeInput('“「`abc`」”')).toBe('`abc`');
  });
});

describe('Originality Redline & Pure Browser-Portability Guard', () => {
  it('contains zero forbidden terms across all touched save/test files and zero Node-only crypto/Buffer usage in src/save/chronicle.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const filesToScan = [
      'src/save/chronicleCore.ts',
      'src/save/chronicle.ts',
      'src/save/progression.ts',
      'src/save/storage.ts',
      'tests/meta-chronicle-and-backup.test.ts',
    ];
    for (const rel of filesToScan) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(findForbiddenTerm(content), `forbidden term in ${rel}`).toBeNull();
    }

    for (const rel of ['src/save/chronicleCore.ts', 'src/save/chronicle.ts'] as const) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(src.includes('node:crypto'), rel).toBe(false);
      expect(/\bBuffer\b/.test(src), rel).toBe(false);
      expect(src.includes('localeCompare'), rel).toBe(false);
      expect(src.includes('Math.random'), rel).toBe(false);
    }
  });
});
