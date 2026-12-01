import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { mergeCodexMonotonic } from '../../src/save/progression';
import {
  DEFAULT_STARTER_SPECIES_IDS,
  DEFAULT_UNLOCK_RULES,
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  computeMetaHash,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadMetaSave,
  loadRunSave,
  resolvePackUnlockRules,
  saveMetaProgress,
  saveRunState,
  type HubLastRunSummary,
  type MetaHashInput,
  type MetaProgress,
  type MetaSavePayload,
  type SaveWriteResult,
  type StorageLike,
} from '../../src/save/storage';
import {
  createRun,
  stateHash,
  type CodexEntry,
  type CodexSnapshot,
  type RelicInstance,
  type RunState,
  type UnlockRuleDef,
} from '../../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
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

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function buildCodexSnapshot(
  boundSpeciesIds: readonly string[],
  extraEntries?: Readonly<Record<string, CodexEntry>>,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const id of boundSpeciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  if (extraEntries !== undefined) {
    for (const [id, entry] of Object.entries(extraEntries)) {
      entries[id] = entry;
    }
  }
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  const globalBonusBp = Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount));
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function writeHashValidRunSave(storage: StorageLike, tamperedState: RunState): void {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1796100500000,
    stateHash: stateHash(tamperedState),
    state: tamperedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

describe('Regression Guard #5: Save v1->v2 lossless migration, anti-tamper & malformed payload resilience (40d71b3, 52f5214, 874cdba, b6953fa, 5bd90f6)', () => {
  it('upgrades legacy schemaVersion: 1 meta saves losslessly to v2, initializes Hub defaults, and auto-computes earned unlocks', () => {
    const storage = new MemoryStorage();
    const defaultStarters: readonly string[] = [...DEFAULT_STARTER_SPECIES_IDS];
    const extraSpecies = CONTENT_PACK.species
      .map((sp) => sp.id)
      .filter((id) => !defaultStarters.includes(id));
    const bound6 = [...defaultStarters, ...extraSpecies.slice(0, 3)];
    const seenOnlySpeciesId = extraSpecies[3]!;
    const leadStarterId = defaultStarters[0]!;
    const sampleAffixes = CONTENT_PACK.affixes.slice(0, 3).map((a) => a.id);
    const sampleRelics = CONTENT_PACK.relics.slice(0, 2).map((r) => r.id);

    const legacyCodex = buildCodexSnapshot(bound6, {
      [leadStarterId]: {
        speciesId: leadStarterId,
        seenCount: 5,
        pactedCount: 2,
        discoveredAffixes: [sampleAffixes[0]!, sampleAffixes[1]!],
      },
      [seenOnlySpeciesId]: {
        speciesId: seenOnlySpeciesId,
        seenCount: 3,
        pactedCount: 0,
        discoveredAffixes: [sampleAffixes[2]!],
      },
    });

    const legacyV1Payload = {
      schemaVersion: 1,
      savedAt: 1796000000000,
      codex: legacyCodex,
      unlockedRelicIds: sampleRelics,
      bestFloor: 3,
      runsCompleted: 0,
      runsAttempted: 4,
    };
    storage.setItem(META_STORAGE_KEY, JSON.stringify(legacyV1Payload));

    const migrated = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(migrated.status).toBe('ok');
    if (migrated.status !== 'ok') {
      return;
    }

    expect(migrated.data.schemaVersion).toBe(META_SCHEMA_VERSION);
    expect(migrated.data.migratedFromVersion).toBe(1);
    expect(migrated.data.metaHash).toMatch(/^[0-9a-f]{16}$/);
    expect(migrated.data.bestFloor).toBe(3);
    expect(migrated.data.runsCompleted).toBe(0);
    expect(migrated.data.runsAttempted).toBe(4);
    expect(migrated.data.unlockedRelicIds).toEqual(sampleRelics);
    expect(migrated.data.codex.pactedSpeciesCount).toBe(6);
    expect(migrated.data.codex.entries[leadStarterId]?.discoveredAffixes).toEqual([
      sampleAffixes[0]!,
      sampleAffixes[1]!,
    ]);
    expect(migrated.data.codex.entries[seenOnlySpeciesId]).toEqual({
      speciesId: seenOnlySpeciesId,
      seenCount: 3,
      pactedCount: 0,
      discoveredAffixes: [sampleAffixes[2]!],
    });
    expect(migrated.data.selectedStarterIds).toEqual([...DEFAULT_STARTER_SPECIES_IDS]);
    expect(migrated.data.selectedStartingRelicId).toBeNull();
    expect(migrated.data.selectedDifficultyId).toBe('standard');
    expect(migrated.data.lastRunSummary).toBeNull();
    expect(migrated.data.lastRunUnlocks).toEqual([]);

    // Earned unlocks MUST match dynamic evaluation of CONTENT_PACK rules at 6 bound species / bestFloor 3 / 0 clears!
    const expectedEval = evaluateMetaProgress(migrated.data, CONTENT_PACK);
    expect(migrated.data.unlockedStarterIds).toEqual(expectedEval.unlockedStarterIds);
    expect(migrated.data.unlockedStartingRelicIds).toEqual(expectedEval.unlockedStartingRelicIds);
    expect(migrated.data.unlockedDifficultyIds).toEqual(expectedEval.unlockedDifficultyIds);
    expect(migrated.data.unlockedStarterIds.length).toBeGreaterThan(defaultStarters.length);
    expect(migrated.data.unlockedStartingRelicIds.length).toBeGreaterThanOrEqual(1);
    expect(migrated.data.unlockedDifficultyIds).toEqual(['standard']);

    // Persisting the migrated payload writes a valid v2 save that reloads cleanly.
    const writeRes = saveMetaProgress(migrated.data, storage, () => 1796100500000, {
      content: CONTENT_PACK,
    });
    expect(writeRes).toEqual({ ok: true });

    const reloadedV2 = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(reloadedV2.status).toBe('ok');
    if (reloadedV2.status === 'ok') {
      expect(reloadedV2.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(reloadedV2.data.migratedFromVersion).toBeUndefined();
      expect(reloadedV2.data.unlockedStarterIds).toEqual(migrated.data.unlockedStarterIds);
      expect(reloadedV2.data.unlockedStartingRelicIds).toEqual(
        migrated.data.unlockedStartingRelicIds,
      );
      expect(reloadedV2.data.codex.pactedSpeciesCount).toBe(6);
    }

    // Legacy v1 payload with 12 bound species + 1 completed run unlocks both `ashen` and `abyssal` difficulties.
    const twelveBound = CONTENT_PACK.species.slice(0, 12).map((sp) => sp.id);
    const veteranStorage = new MemoryStorage();
    veteranStorage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1796000000000,
        codex: buildCodexSnapshot(twelveBound),
        unlockedRelicIds: ['relic_night_lantern'],
        bestFloor: 5,
        runsCompleted: 1,
        runsAttempted: 2,
      }),
    );
    const veteranLoaded = loadMetaSave(veteranStorage, { content: CONTENT_PACK });
    expect(veteranLoaded.status).toBe('ok');
    if (veteranLoaded.status === 'ok') {
      expect(veteranLoaded.data.migratedFromVersion).toBe(1);
      expect(veteranLoaded.data.unlockedDifficultyIds).toContain('ashen');
      expect(veteranLoaded.data.unlockedDifficultyIds).toContain('abyssal');
    }

    // Future unknown schemaVersion returns clean `version_mismatch` without throwing.
    const futureStorage = new MemoryStorage();
    futureStorage.setItem(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 99 }));
    expect(loadMetaSave(futureStorage, { content: CONTENT_PACK })).toEqual({
      status: 'version_mismatch',
      foundVersion: 99,
    });
  });

  it('rejects hash-valid tampered RunState and MetaSave payloads (unowned/>4/dup/non-starting-pool startingRelicIds, pactedCount>seenCount, unsafe keys, forged unlocks) without throwing', () => {
    const cleanRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // Control: untampered run save loads cleanly.
    const controlStorage = new MemoryStorage();
    expect(saveRunState(cleanRun, controlStorage, () => 1796100500000)).toEqual({ ok: true });
    expect(loadRunSave(controlStorage).status).toBe('ok');

    // Dynamically derive the starting-relic pool and a guaranteed non-starting shrine relic from
    // `resolvePackUnlockRules(CONTENT_PACK)` + `CONTENT_PACK.relics` (never hardcoding relic IDs).
    const knownRelicIdSet = new Set(CONTENT_PACK.relics.map((relic) => relic.id));
    const isStartingRelicRule = (
      rule: UnlockRuleDef,
    ): rule is UnlockRuleDef & {
      readonly reward: { readonly kind: 'starting_relic'; readonly relicId: string };
    } => rule.reward.kind === 'starting_relic';
    const startingRelicPool: readonly string[] = Array.from(
      new Set(
        resolvePackUnlockRules(CONTENT_PACK)
          .filter(isStartingRelicRule)
          .map((rule) => rule.reward.relicId)
          .filter((id) => knownRelicIdSet.has(id)),
      ),
    );
    expect(
      startingRelicPool.length,
      'CONTENT_PACK should define >= 5 starting-relic unlock rules',
    ).toBeGreaterThanOrEqual(5);

    const allowedStartingRelicSet = new Set<string>([
      ...startingRelicPool,
      ...DEFAULT_UNLOCK_RULES.filter(isStartingRelicRule).map((rule) => rule.reward.relicId),
    ]);
    const nonStartingShrineRelicId = CONTENT_PACK.relics.find(
      (relic) => !allowedStartingRelicSet.has(relic.id),
    )?.id;
    expect(
      nonStartingShrineRelicId,
      'CONTENT_PACK should include at least one non-starting shrine relic',
    ).toBeDefined();
    if (nonStartingShrineRelicId === undefined) {
      return;
    }

    const fiveStartingRelicIds = startingRelicPool.slice(0, 5);
    const firstStartingRelicId = fiveStartingRelicIds[0]!;

    // (a) Unowned startingRelicIds (relic not present in state.relics).
    const unownedRelicRun: RunState = {
      ...cleanRun,
      relics: [],
      startingRelicIds: [firstStartingRelicId],
    };
    const storageA = new MemoryStorage();
    writeHashValidRunSave(storageA, unownedRelicRun);
    let loadedA: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      loadedA = loadRunSave(storageA);
    }).not.toThrow();
    expect(loadedA).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(storageA.getItem(RUN_STORAGE_KEY)).toBeNull();

    // (b) startingRelicIds exceeding cap (> 4), even when all 5 genuine starting-pool relics are
    //     owned in state.relics (4 owned starting-pool relics pass as a positive control so ONLY
    //     the `> 4` cap guard can reject the 5-relic variant, unmasked by 5bd90f6's pool check).
    const fiveRelicInstances: RelicInstance[] = fiveStartingRelicIds.map((id) => ({
      id,
      active: true,
      charges: 0,
      maxCharges: 0,
      triggeredCount: 0,
    }));
    const validFourStartingRunA: RunState = {
      ...cleanRun,
      relics: fiveRelicInstances.slice(0, 4),
      startingRelicIds: fiveStartingRelicIds.slice(0, 4),
    };
    const storageBControlA = new MemoryStorage();
    writeHashValidRunSave(storageBControlA, validFourStartingRunA);
    expect(loadRunSave(storageBControlA).status).toBe('ok');

    const validFourStartingRunB: RunState = {
      ...cleanRun,
      relics: fiveRelicInstances.slice(1, 5),
      startingRelicIds: fiveStartingRelicIds.slice(1, 5),
    };
    const storageBControlB = new MemoryStorage();
    writeHashValidRunSave(storageBControlB, validFourStartingRunB);
    expect(loadRunSave(storageBControlB).status).toBe('ok');

    const overCapRelicRun: RunState = {
      ...cleanRun,
      relics: fiveRelicInstances,
      startingRelicIds: [...fiveStartingRelicIds],
    };
    const storageB = new MemoryStorage();
    writeHashValidRunSave(storageB, overCapRelicRun);
    expect(loadRunSave(storageB)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (b2) Duplicate startingRelicIds even when owned, in starting pool, and <= 4.
    const dupRelicRun: RunState = {
      ...cleanRun,
      relics: [fiveRelicInstances[0]!],
      startingRelicIds: [firstStartingRelicId, firstStartingRelicId],
    };
    const storageB2 = new MemoryStorage();
    writeHashValidRunSave(storageB2, dupRelicRun);
    expect(loadRunSave(storageB2)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (b3) Owned non-starting-pool shrine relic in startingRelicIds (5bd90f6 R18 P0-1).
    const shrineOnlyStartingRun: RunState = {
      ...cleanRun,
      relics: [
        {
          id: nonStartingShrineRelicId,
          active: true,
          charges: 0,
          maxCharges: 0,
          triggeredCount: 0,
        },
      ],
      startingRelicIds: [nonStartingShrineRelicId],
    };
    const storageB3 = new MemoryStorage();
    writeHashValidRunSave(storageB3, shrineOnlyStartingRun);
    expect(loadRunSave(storageB3)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (c) pactedCount > seenCount in RunState.codex.
    const invalidCodexRun: RunState = {
      ...cleanRun,
      codex: {
        ...cleanRun.codex,
        entries: {
          ...cleanRun.codex.entries,
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 1,
            pactedCount: 2,
            discoveredAffixes: [],
          },
        },
      },
    };
    const storageC = new MemoryStorage();
    writeHashValidRunSave(storageC, invalidCodexRun);
    expect(loadRunSave(storageC)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (d) Raw JSON with nested own "__proto__", "constructor", and "prototype" keys in an extra
    //     top-level wrapper property (both object-nested and array-nested, keeping `state` and
    //     `stateHash` 100% valid so ONLY `containsUnsafeOwnKey` can reject it).
    const baseRunJson = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796100500000,
      stateHash: stateHash(cleanRun),
      state: cleanRun,
    });
    const runSafeExtraVariants = [
      { label: 'object-nested safe extra', suffix: ',"extra":{"safeKey":{"ok":true}}}' },
      { label: 'array-nested safe extra', suffix: ',"extra":[{"safeKey":{"ok":true}}]}' },
    ] as const;
    for (const variant of runSafeExtraVariants) {
      const runSafeExtraJson = baseRunJson.replace(/\}$/, variant.suffix);
      expect(runSafeExtraJson, variant.label).not.toBe(baseRunJson);
      const runSafeExtraStorage = new MemoryStorage();
      runSafeExtraStorage.setItem(RUN_STORAGE_KEY, runSafeExtraJson);
      expect(loadRunSave(runSafeExtraStorage).status, variant.label).toBe('ok');
    }

    for (const unsafeKey of ['__proto__', 'constructor', 'prototype'] as const) {
      const runUnsafeVariants = [
        {
          label: `object-nested ${unsafeKey}`,
          suffix: `,"extra":{"${unsafeKey}":{"polluted":true}}}`,
          extractTarget: (parsed: { readonly extra: unknown }): Record<string, unknown> =>
            parsed.extra as Record<string, unknown>,
        },
        {
          label: `array-nested ${unsafeKey}`,
          suffix: `,"extra":[{"${unsafeKey}":{"polluted":true}}]}`,
          extractTarget: (parsed: { readonly extra: unknown }): Record<string, unknown> =>
            (parsed.extra as readonly Record<string, unknown>[])[0]!,
        },
      ] as const;

      for (const variant of runUnsafeVariants) {
        const injectedJson = baseRunJson.replace(/\}$/, variant.suffix);
        expect(injectedJson, `RunState ${variant.label}`).not.toBe(baseRunJson);
        const parsedRunCheck = JSON.parse(injectedJson) as { readonly extra: unknown };
        expect(
          Object.prototype.hasOwnProperty.call(variant.extractTarget(parsedRunCheck), unsafeKey),
          `RunState own key check ${variant.label}`,
        ).toBe(true);
        const s = new MemoryStorage();
        s.setItem(RUN_STORAGE_KEY, injectedJson);
        let loaded: ReturnType<typeof loadRunSave> | undefined;
        expect(() => {
          loaded = loadRunSave(s);
        }).not.toThrow();
        expect(loaded, `RunState unsafe key ${variant.label}`).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
        expect(s.getItem(RUN_STORAGE_KEY), `RunState cleared ${variant.label}`).toBeNull();
      }
    }

    // (e) MetaSave with nested "__proto__"/"constructor"/"prototype" inside an extra wrapper property
    //     (both object-nested and array-nested, keeping canonical meta fields & metaHash 100% valid
    //     so ONLY `containsUnsafeOwnKey` rejects), plus pactedCount > seenCount and forged unearned
    //     unlock with valid metaHash.
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const seedMetaStorage = new MemoryStorage();
    expect(
      saveMetaProgress(baseMeta, seedMetaStorage, () => 1796100500000, { content: CONTENT_PACK }),
    ).toEqual({ ok: true });
    const rawValidMeta = seedMetaStorage.getItem(META_STORAGE_KEY)!;
    const metaSafeExtraVariants = [
      { label: 'object-nested safe extra', suffix: ',"extra":{"safeKey":{"ok":true}}}' },
      { label: 'array-nested safe extra', suffix: ',"extra":[{"safeKey":{"ok":true}}]}' },
    ] as const;
    for (const variant of metaSafeExtraVariants) {
      const metaSafeExtraJson = rawValidMeta.replace(/\}$/, variant.suffix);
      expect(metaSafeExtraJson, variant.label).not.toBe(rawValidMeta);
      const metaSafeExtraStorage = new MemoryStorage();
      metaSafeExtraStorage.setItem(META_STORAGE_KEY, metaSafeExtraJson);
      expect(
        loadMetaSave(metaSafeExtraStorage, { content: CONTENT_PACK }).status,
        variant.label,
      ).toBe('ok');
    }

    for (const unsafeKey of ['__proto__', 'constructor', 'prototype'] as const) {
      const metaUnsafeVariants = [
        {
          label: `object-nested ${unsafeKey}`,
          suffix: `,"extra":{"${unsafeKey}":{"polluted":true}}}`,
          extractTarget: (parsed: { readonly extra: unknown }): Record<string, unknown> =>
            parsed.extra as Record<string, unknown>,
        },
        {
          label: `array-nested ${unsafeKey}`,
          suffix: `,"extra":[{"${unsafeKey}":{"polluted":true}}]}`,
          extractTarget: (parsed: { readonly extra: unknown }): Record<string, unknown> =>
            (parsed.extra as readonly Record<string, unknown>[])[0]!,
        },
      ] as const;

      for (const variant of metaUnsafeVariants) {
        const injectedMetaJson = rawValidMeta.replace(/\}$/, variant.suffix);
        expect(injectedMetaJson, `MetaSave ${variant.label}`).not.toBe(rawValidMeta);
        const parsedMetaCheck = JSON.parse(injectedMetaJson) as { readonly extra: unknown };
        expect(
          Object.prototype.hasOwnProperty.call(variant.extractTarget(parsedMetaCheck), unsafeKey),
          `MetaSave own key check ${variant.label}`,
        ).toBe(true);
        const s = new MemoryStorage();
        s.setItem(META_STORAGE_KEY, injectedMetaJson);
        let loadedMeta: ReturnType<typeof loadMetaSave> | undefined;
        expect(() => {
          loadedMeta = loadMetaSave(s, { content: CONTENT_PACK });
        }).not.toThrow();
        expect(loadedMeta, `MetaSave unsafe key ${variant.label}`).toEqual({
          status: 'corrupted',
          reason: 'invalid_meta_fields',
        });
      }
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    const invalidPactCodex: CodexSnapshot = {
      entries: {
        echo_eave: {
          speciesId: 'echo_eave',
          seenCount: 1,
          pactedCount: 2,
          discoveredAffixes: [],
        },
      },
      pactedSpeciesCount: 1,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: Math.floor(1000 / CONTENT_PACK.species.length),
    };
    const badMetaBody: MetaHashInput = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: invalidPactCodex,
      unlockedRelicIds: [],
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      unlockedStartingRelicIds: [],
      unlockedDifficultyIds: ['standard'],
      unlockedRuleIds: [
        'default_starter_echo_eave',
        'default_starter_corrode_moss',
        'default_starter_ember_candle',
        'default_difficulty_standard',
      ],
      selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      selectedStartingRelicId: null,
      selectedDifficultyId: 'standard',
      lastRunSummary: null,
      lastRunUnlocks: [],
    };
    const badPactMetaStorage = new MemoryStorage();
    badPactMetaStorage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...badMetaBody,
        savedAt: 1796100500000,
        metaHash: computeMetaHash(badMetaBody),
      }),
    );
    expect(loadMetaSave(badPactMetaStorage, { content: CONTENT_PACK })).toEqual({
      status: 'corrupted',
      reason: 'invalid_meta_fields',
    });

    const forgedBody: MetaHashInput = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: baseMeta.codex,
      unlockedRelicIds: [],
      bestFloor: 0,
      runsCompleted: 0,
      runsAttempted: 0,
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_script'],
      unlockedStartingRelicIds: [],
      unlockedDifficultyIds: ['standard'],
      unlockedRuleIds: [
        'default_starter_echo_eave',
        'default_starter_corrode_moss',
        'default_starter_ember_candle',
        'default_difficulty_standard',
        'starter_seal_script',
      ],
      selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      selectedStartingRelicId: null,
      selectedDifficultyId: 'standard',
      lastRunSummary: null,
      lastRunUnlocks: [],
    };
    const forgedMetaStorage = new MemoryStorage();
    forgedMetaStorage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...forgedBody,
        savedAt: 1796100500000,
        metaHash: computeMetaHash(forgedBody),
      }),
    );
    expect(loadMetaSave(forgedMetaStorage, { content: CONTENT_PACK })).toEqual({
      status: 'corrupted',
      reason: 'tampered_meta_unlocks',
    });
  });

  it('handles malformed codex, entries, entry objects, discoveredAffixes, and lastRunSummary in evaluateMetaProgress, mergeCodexMonotonic, and saveMetaProgress without throwing TypeError', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const sampleSummary = {
      outcome: 'gameover' as const,
      floorReached: 1,
      maxFloors: 5,
      newlyPactedSpeciesIds: ['echo_eave'],
      battlesWon: 1,
      difficultyId: 'standard',
      deathCause: 'party_defeated',
    };

    const emptyPactSummary = {
      ...sampleSummary,
      newlyPactedSpeciesIds: [] as readonly string[],
    };

    // Controls:
    // 1. Valid codex with pacted `echo_eave` writes cleanly (`{ ok: true }`) and preserves `sampleSummary`.
    //    Its serialized payload also serves as the pre-seeded valid save baseline for non-destructive
    //    rejection checks under 5bd90f6 (R18 P0-2).
    // 2. Valid empty codex (`entries: {}`) writes cleanly (`{ ok: true }`) and preserves `emptyPactSummary`
    //    (proving rejections on malformed `codex.entries` with `emptyPactSummary` are caused solely by
    //    malformed `entries`, not by `emptyPactSummary`).
    const controlValidStorage = new MemoryStorage();
    const controlValidMeta: MetaProgress = {
      ...baseMeta,
      bestFloor: 1,
      runsAttempted: 1,
      lastRunSummary: sampleSummary,
      codex: buildCodexSnapshot(['echo_eave']),
    };
    expect(
      saveMetaProgress(controlValidMeta, controlValidStorage, () => 1796100600000, {
        content: CONTENT_PACK,
      }),
    ).toEqual({ ok: true });
    const baselineValidRaw = controlValidStorage.getItem(META_STORAGE_KEY);
    expect(baselineValidRaw).not.toBeNull();
    expect(loadMetaSave(controlValidStorage, { content: CONTENT_PACK }).status).toBe('ok');
    const controlWritten = JSON.parse(baselineValidRaw!) as {
      readonly lastRunSummary?: unknown;
    };
    expect(controlWritten.lastRunSummary).toEqual(sampleSummary);

    const controlEmptyPactStorage = new MemoryStorage();
    const controlEmptyPactMeta: MetaProgress = {
      ...baseMeta,
      bestFloor: 1,
      runsAttempted: 1,
      lastRunSummary: emptyPactSummary,
      codex: buildCodexSnapshot([]),
    };
    expect(
      saveMetaProgress(controlEmptyPactMeta, controlEmptyPactStorage, () => 1796100600000, {
        content: CONTENT_PACK,
      }),
    ).toEqual({ ok: true });
    const controlEmptyWritten = JSON.parse(
      controlEmptyPactStorage.getItem(META_STORAGE_KEY)!,
    ) as { readonly lastRunSummary?: unknown };
    expect(controlEmptyWritten.lastRunSummary).toEqual(emptyPactSummary);

    type MalformedMetaCase =
      | {
          readonly label: string;
          readonly meta: MetaProgress;
          readonly expectedWrite: 'reject_invalid';
        }
      | {
          readonly label: string;
          readonly meta: MetaProgress;
          readonly expectedWrite: 'sanitize_ok';
          readonly expectedLastRunSummary: HubLastRunSummary | null;
          readonly assertReloaded: (data: MetaSavePayload) => void;
        };

    const malformedCases: ReadonlyArray<MalformedMetaCase> = [
      {
        label: 'meta itself is null (5bd90f6 invalid_meta_fields)',
        meta: null as unknown as MetaProgress,
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'meta itself is undefined (5bd90f6 invalid_meta_fields)',
        meta: undefined as unknown as MetaProgress,
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'meta itself is an array (5bd90f6 invalid_meta_fields)',
        meta: [] as unknown as MetaProgress,
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'meta itself is a primitive string (5bd90f6 invalid_meta_fields)',
        meta: 'corrupted' as unknown as MetaProgress,
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex is null with non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: null as unknown as CodexSnapshot,
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex is undefined with non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: undefined as unknown as CodexSnapshot,
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex is an array with non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: [] as unknown as CodexSnapshot,
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex is non-object string with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: 'corrupted' as unknown as CodexSnapshot,
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex.entries is null with non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: null as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex.entries is undefined with empty-pact lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: emptyPactSummary,
          codex: {
            entries: undefined as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex.entries is an array with non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: [] as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 1,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 20,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex.entries is an array with empty-pact lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: emptyPactSummary,
          codex: {
            entries: [] as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'codex.entries is non-object string with non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: 'corrupted' as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'codex.entries is non-object string with empty-pact lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: emptyPactSummary,
          codex: {
            entries: 'corrupted' as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: 0) with null entry and non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {
              echo_eave: null as unknown as CodexEntry,
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: 0,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: 0) with non-object entry and non-null lastRunSummary (b6953fa, 5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {
              echo_eave: 42 as unknown as CodexEntry,
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: 0,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: NaN) with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: Number.NaN,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: Infinity) with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: Number.POSITIVE_INFINITY,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: -1) with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: -1,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: 0.5 fractional < 1) with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: 0.5,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: numeric string "19") with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: '19' as unknown as number,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: undefined) with non-null lastRunSummary (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: undefined as unknown as number,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'post-sanitization codex floor rejection (totalSpeciesCount: 1 < MIN_VALID_CODEX_TOTAL_SPECIES) (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: 1,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label:
          'post-sanitization codex floor rejection (totalSpeciesCount: 18 < MIN_VALID_CODEX_TOTAL_SPECIES 19) (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {},
            pactedSpeciesCount: 0,
            totalSpeciesCount: 18,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'reject_invalid',
      },
      {
        label: 'non-object entry + null discoveredAffixes + inconsistent lastRunSummary',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: {
            entries: {
              echo_eave: null as unknown as CodexEntry,
              corrode_moss: 42 as unknown as CodexEntry,
              ember_candle: {
                speciesId: 'ember_candle',
                seenCount: 2,
                pactedCount: 1,
                discoveredAffixes: null as unknown as readonly string[],
              },
            },
            pactedSpeciesCount: 2,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 40,
          },
        },
        expectedWrite: 'sanitize_ok',
        expectedLastRunSummary: null,
        assertReloaded: (data) => {
          expect(data.codex.pactedSpeciesCount).toBe(1);
          expect(data.codex.entries['echo_eave']).toBeUndefined();
          expect(data.codex.entries['corrode_moss']).toBeUndefined();
          expect(data.codex.entries['ember_candle']).toEqual({
            speciesId: 'ember_candle',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [],
          });
        },
      },
      {
        label: 'non-array discoveredAffixes object',
        meta: {
          ...baseMeta,
          codex: {
            entries: {
              echo_eave: {
                speciesId: 'echo_eave',
                seenCount: 1,
                pactedCount: 1,
                discoveredAffixes: { bad: true } as unknown as readonly string[],
              },
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 20,
          },
        },
        expectedWrite: 'sanitize_ok',
        expectedLastRunSummary: null,
        assertReloaded: (data) => {
          expect(data.codex.pactedSpeciesCount).toBe(1);
          expect(data.codex.entries['echo_eave']).toEqual({
            speciesId: 'echo_eave',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          });
        },
      },
      {
        label:
          'consistent lastRunSummary preserved at totalSpeciesCount: 19 floor with non-array unlockedRelicIds & discoveredAffixes + pactedCount > seenCount (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          unlockedRelicIds: 'relic_night_lantern' as unknown as readonly string[],
          lastRunSummary: sampleSummary,
          codex: {
            entries: {
              echo_eave: {
                speciesId: 'echo_eave',
                seenCount: 1,
                pactedCount: 2,
                discoveredAffixes: { bad: true } as unknown as readonly string[],
              },
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: 19,
            globalBonusBp: 0,
          },
        },
        expectedWrite: 'sanitize_ok',
        expectedLastRunSummary: sampleSummary,
        assertReloaded: (data) => {
          expect(data.unlockedRelicIds).toEqual([]);
          expect(data.codex.totalSpeciesCount).toBe(19);
          expect(data.codex.pactedSpeciesCount).toBe(1);
          expect(data.codex.entries['echo_eave']).toEqual({
            speciesId: 'echo_eave',
            seenCount: 2,
            pactedCount: 2,
            discoveredAffixes: [],
          });
        },
      },
      {
        label:
          'unknown species & affix retry filter + dirty unlockedRelicIds + inconsistent lastRunSummary referencing dropped species (5bd90f6)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          unlockedRelicIds: [
            'relic_unknown_ghost',
            'relic_night_lantern',
            'relic_corrode_censer',
          ],
          lastRunSummary: {
            ...sampleSummary,
            newlyPactedSpeciesIds: ['unknown_ghost_species'],
          },
          codex: {
            entries: {
              echo_eave: {
                speciesId: 'echo_eave',
                seenCount: 2,
                pactedCount: 1,
                discoveredAffixes: ['affix_sharp_fang', 'affix_unknown_ghost'],
              },
              unknown_ghost_species: {
                speciesId: 'unknown_ghost_species',
                seenCount: 2,
                pactedCount: 1,
                discoveredAffixes: [],
              },
            },
            pactedSpeciesCount: 2,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 40,
          },
        },
        expectedWrite: 'sanitize_ok',
        expectedLastRunSummary: null,
        assertReloaded: (data) => {
          expect(data.unlockedRelicIds).toEqual(['relic_corrode_censer', 'relic_night_lantern']);
          expect(data.codex.pactedSpeciesCount).toBe(1);
          expect(data.codex.entries['unknown_ghost_species']).toBeUndefined();
          expect(data.codex.entries['echo_eave']).toEqual({
            speciesId: 'echo_eave',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: ['affix_sharp_fang'],
          });
        },
      },
    ];

    for (const tc of malformedCases) {
      let evaluated: ReturnType<typeof evaluateMetaProgress> | undefined;
      expect(() => {
        evaluated = evaluateMetaProgress(tc.meta, CONTENT_PACK);
      }, `evaluate: ${tc.label}`).not.toThrow();
      expect(evaluated?.unlockedStarterIds, `evaluate default starters: ${tc.label}`).toEqual(
        expect.arrayContaining([...DEFAULT_STARTER_SPECIES_IDS]),
      );
      expect(evaluated?.unlockedDifficultyIds, `evaluate default difficulty: ${tc.label}`).toContain(
        'standard',
      );

      if (tc.expectedWrite === 'reject_invalid') {
        // 1. Pre-seeded valid storage must be rejected non-destructively (0 writes/removals, byte-identical, still loadable).
        const seededStorage = new MemoryStorage();
        seededStorage.setItem(META_STORAGE_KEY, baselineValidRaw!);
        const setCallsBefore = seededStorage.setCalls;
        const removeCallsBefore = seededStorage.removeCalls;

        let writeResult: SaveWriteResult | undefined;
        expect(() => {
          writeResult = saveMetaProgress(tc.meta, seededStorage, () => 1796100700000, {
            content: CONTENT_PACK,
          });
        }, `save (seeded): ${tc.label}`).not.toThrow();

        expect(writeResult, `save result (seeded): ${tc.label}`).toEqual({
          ok: false,
          reason: 'invalid_meta_fields',
        });
        expect(seededStorage.setCalls, `no setItem on reject (seeded): ${tc.label}`).toBe(
          setCallsBefore,
        );
        expect(seededStorage.removeCalls, `no removeItem on reject (seeded): ${tc.label}`).toBe(
          removeCallsBefore,
        );
        expect(
          seededStorage.getItem(META_STORAGE_KEY),
          `pre-existing valid meta save untouched: ${tc.label}`,
        ).toBe(baselineValidRaw);
        expect(
          loadMetaSave(seededStorage, { content: CONTENT_PACK }).status,
          `preserved valid meta still loadable: ${tc.label}`,
        ).toBe('ok');

        // 2. Empty storage must also reject cleanly with 0 writes and stay null.
        const emptyStorage = new MemoryStorage();
        let emptyWriteResult: SaveWriteResult | undefined;
        expect(() => {
          emptyWriteResult = saveMetaProgress(tc.meta, emptyStorage, () => 1796100700000, {
            content: CONTENT_PACK,
          });
        }, `save (empty): ${tc.label}`).not.toThrow();

        expect(emptyWriteResult, `save result (empty): ${tc.label}`).toEqual({
          ok: false,
          reason: 'invalid_meta_fields',
        });
        expect(emptyStorage.setCalls, `no setItem on reject (empty): ${tc.label}`).toBe(0);
        expect(emptyStorage.removeCalls, `no removeItem on reject (empty): ${tc.label}`).toBe(0);
        expect(
          emptyStorage.getItem(META_STORAGE_KEY),
          `empty storage remains null: ${tc.label}`,
        ).toBeNull();
      } else {
        const storage = new MemoryStorage();
        let writeResult: SaveWriteResult | undefined;
        expect(() => {
          writeResult = saveMetaProgress(tc.meta, storage, () => 1796100700000, {
            content: CONTENT_PACK,
          });
        }, `save: ${tc.label}`).not.toThrow();

        expect(writeResult, `save result: ${tc.label}`).toEqual({ ok: true });

        const rawWritten = storage.getItem(META_STORAGE_KEY);
        expect(rawWritten, `written meta json: ${tc.label}`).not.toBeNull();
        const parsedWritten = JSON.parse(rawWritten!) as { readonly lastRunSummary?: unknown };
        expect(parsedWritten.lastRunSummary, `written lastRunSummary: ${tc.label}`).toEqual(
          tc.expectedLastRunSummary,
        );

        const reloadedCase = loadMetaSave(storage, { content: CONTENT_PACK });
        expect(reloadedCase.status, `reloaded meta status: ${tc.label}`).toBe('ok');
        if (reloadedCase.status === 'ok') {
          expect(reloadedCase.data.schemaVersion, `reloaded schemaVersion: ${tc.label}`).toBe(
            META_SCHEMA_VERSION,
          );
          expect(reloadedCase.data.lastRunSummary, `reloaded lastRunSummary: ${tc.label}`).toEqual(
            tc.expectedLastRunSummary,
          );
          tc.assertReloaded(reloadedCase.data);
        }
      }
    }

    // `mergeCodexMonotonic` must also tolerate malformed prev/incoming/entries/discoveredAffixes without throwing.
    const mergedMalformed = mergeCodexMonotonic(
      null as unknown as CodexSnapshot,
      {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 1,
            pactedCount: 2,
            discoveredAffixes: 123 as unknown as readonly string[],
          },
          corrode_moss: null as unknown as CodexEntry,
        },
        pactedSpeciesCount: 2,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
      CONTENT_PACK.species.length,
    );
    expect(mergedMalformed.pactedSpeciesCount).toBe(1);
    expect(mergedMalformed.entries['corrode_moss']).toBeUndefined();
    expect(mergedMalformed.entries['echo_eave']).toEqual({
      speciesId: 'echo_eave',
      seenCount: 2, // normalized seenCount >= pactedCount
      pactedCount: 2,
      discoveredAffixes: [],
    });
  });
});
