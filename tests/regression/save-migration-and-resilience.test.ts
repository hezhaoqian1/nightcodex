import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { mergeCodexMonotonic } from '../../src/save/progression';
import {
  DEFAULT_STARTER_SPECIES_IDS,
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  computeMetaHash,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaHashInput,
  type MetaProgress,
  type StorageLike,
} from '../../src/save/storage';
import {
  createRun,
  stateHash,
  type CodexEntry,
  type CodexSnapshot,
  type RelicInstance,
  type RunState,
} from '../../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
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

describe('Regression Guard #5: Save v1->v2 lossless migration, anti-tamper & malformed payload resilience (40d71b3, 52f5214, 874cdba, b6953fa)', () => {
  it('upgrades legacy schemaVersion: 1 meta saves losslessly to v2, initializes Hub defaults, and auto-computes earned unlocks', () => {
    const storage = new MemoryStorage();
    const bound6 = [
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'corrode_salt',
      'seal_jade',
      'echo_bamboo',
    ] as const;
    const legacyCodex = buildCodexSnapshot(bound6, {
      echo_eave: {
        speciesId: 'echo_eave',
        seenCount: 5,
        pactedCount: 2,
        discoveredAffixes: ['affix_night_stride', 'affix_sharp_fang'],
      },
      corrode_rust: {
        speciesId: 'corrode_rust',
        seenCount: 3,
        pactedCount: 0,
        discoveredAffixes: ['affix_stone_shell'],
      },
    });

    const legacyV1Payload = {
      schemaVersion: 1,
      savedAt: 1796000000000,
      codex: legacyCodex,
      unlockedRelicIds: ['relic_corrode_censer', 'relic_night_lantern'],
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
    expect(migrated.data.unlockedRelicIds).toEqual(['relic_corrode_censer', 'relic_night_lantern']);
    expect(migrated.data.codex.pactedSpeciesCount).toBe(6);
    expect(migrated.data.codex.entries['echo_eave']?.discoveredAffixes).toEqual([
      'affix_night_stride',
      'affix_sharp_fang',
    ]);
    expect(migrated.data.codex.entries['corrode_rust']).toEqual({
      speciesId: 'corrode_rust',
      seenCount: 3,
      pactedCount: 0,
      discoveredAffixes: ['affix_stone_shell'],
    });
    expect(migrated.data.selectedStarterIds).toEqual([...DEFAULT_STARTER_SPECIES_IDS]);
    expect(migrated.data.selectedStartingRelicId).toBeNull();
    expect(migrated.data.selectedDifficultyId).toBe('standard');
    expect(migrated.data.lastRunSummary).toBeNull();
    expect(migrated.data.lastRunUnlocks).toEqual([]);

    // Earned unlocks auto-derived from 6 bound species: seal_stele (5) + relic_night_lantern (6).
    expect(migrated.data.unlockedStarterIds).toContain('seal_stele');
    expect(migrated.data.unlockedStartingRelicIds).toContain('relic_night_lantern');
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

  it('rejects hash-valid tampered RunState and MetaSave payloads (unowned/>4/dup startingRelicIds, pactedCount>seenCount, unsafe keys, forged unlocks) without throwing', () => {
    const cleanRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // Control: untampered run save loads cleanly.
    const controlStorage = new MemoryStorage();
    expect(saveRunState(cleanRun, controlStorage, () => 1796100500000)).toEqual({ ok: true });
    expect(loadRunSave(controlStorage).status).toBe('ok');

    // (a) Unowned startingRelicIds (relic not present in state.relics).
    const unownedRelicRun: RunState = {
      ...cleanRun,
      relics: [],
      startingRelicIds: ['relic_night_lantern'],
    };
    const storageA = new MemoryStorage();
    writeHashValidRunSave(storageA, unownedRelicRun);
    let loadedA: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      loadedA = loadRunSave(storageA);
    }).not.toThrow();
    expect(loadedA).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(storageA.getItem(RUN_STORAGE_KEY)).toBeNull();

    // (b) startingRelicIds exceeding cap (> 4), even when all 5 relics are owned in state.relics.
    const fiveRelicIds = [
      'relic_corrode_censer',
      'relic_seal_tablet',
      'relic_echo_bell',
      'relic_ember_wick',
      'relic_night_lantern',
    ] as const;
    const fiveRelicInstances: RelicInstance[] = fiveRelicIds.map((id) => ({
      id,
      active: true,
      charges: 0,
      maxCharges: 0,
      triggeredCount: 0,
    }));
    const overCapRelicRun: RunState = {
      ...cleanRun,
      relics: fiveRelicInstances,
      startingRelicIds: [...fiveRelicIds],
    };
    const storageB = new MemoryStorage();
    writeHashValidRunSave(storageB, overCapRelicRun);
    expect(loadRunSave(storageB)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // (b2) Duplicate startingRelicIds even when owned and <= 4.
    const dupRelicRun: RunState = {
      ...cleanRun,
      relics: [fiveRelicInstances[4]!],
      startingRelicIds: ['relic_night_lantern', 'relic_night_lantern'],
    };
    const storageB2 = new MemoryStorage();
    writeHashValidRunSave(storageB2, dupRelicRun);
    expect(loadRunSave(storageB2)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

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
    // 1. Valid codex with pacted `echo_eave` preserves `sampleSummary`.
    // 2. Valid empty codex preserves `emptyPactSummary` (so clearing `emptyPactSummary` on
    //    `codex.entries: []` or `'corrupted'` proves `Array.isArray(entries)` / `typeof entries !== 'object'`
    //    in `isConsistentHubLastRunSummary` is the SOLE rejecting guard, unmasked by the speciesId loop).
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
    const controlWritten = JSON.parse(controlValidStorage.getItem(META_STORAGE_KEY)!) as {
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

    const malformedCases: ReadonlyArray<{ readonly label: string; readonly meta: MetaProgress }> = [
      {
        label: 'codex is null with non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: null as unknown as CodexSnapshot,
        },
      },
      {
        label:
          'codex is undefined with non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: undefined as unknown as CodexSnapshot,
        },
      },
      {
        label:
          'codex is an array with non-null lastRunSummary (b6953fa hasSanitizableCodex & isConsistentHubLastRunSummary)',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: sampleSummary,
          codex: [] as unknown as CodexSnapshot,
        },
      },
      {
        label:
          'codex.entries is null with non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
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
      },
      {
        label:
          'codex.entries is undefined with empty-pact lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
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
      },
      {
        label:
          'codex.entries is an array with non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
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
      },
      {
        label:
          'codex.entries is an array with empty-pact lastRunSummary (unmasked Array.isArray guard in b6953fa)',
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
      },
      {
        label:
          'codex.entries is non-object string with non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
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
      },
      {
        label:
          'codex.entries is non-object string with empty-pact lastRunSummary (unmasked typeof guard in b6953fa)',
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
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: 0) with null entry and non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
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
      },
      {
        label:
          'unsanitizable codex (totalSpeciesCount: 0) with non-object entry and non-null lastRunSummary (b6953fa isConsistentHubLastRunSummary)',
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
      },
      {
        label: 'non-object entry + null discoveredAffixes + non-null lastRunSummary',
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
      },
    ];

    for (const tc of malformedCases) {
      expect(() => evaluateMetaProgress(tc.meta, CONTENT_PACK), `evaluate: ${tc.label}`).not.toThrow();

      const storage = new MemoryStorage();
      let writeResult: { readonly ok: boolean } | undefined;
      expect(() => {
        writeResult = saveMetaProgress(tc.meta, storage, () => 1796100600000, {
          content: CONTENT_PACK,
        });
      }, `save: ${tc.label}`).not.toThrow();
      expect(writeResult, `save result: ${tc.label}`).toEqual({ ok: true });

      const rawWritten = storage.getItem(META_STORAGE_KEY);
      expect(rawWritten, `written meta json: ${tc.label}`).not.toBeNull();
      const parsedWritten = JSON.parse(rawWritten!) as { readonly lastRunSummary?: unknown };
      if (tc.meta.lastRunSummary !== undefined && tc.meta.lastRunSummary !== null) {
        expect(
          parsedWritten.lastRunSummary,
          `cleared inconsistent lastRunSummary: ${tc.label}`,
        ).toBeNull();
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

    // Sanitizable malformed entry case WITH inconsistent lastRunSummary MUST save cleanly,
    // drop invalid entry & inconsistent summary, and reload as a valid v2 meta save.
    const sanitizableStorage = new MemoryStorage();
    const sanitizableMeta: MetaProgress = {
      ...baseMeta,
      bestFloor: 1,
      runsAttempted: 1,
      lastRunSummary: sampleSummary,
      codex: {
        entries: {
          echo_eave: null as unknown as CodexEntry,
          corrode_moss: {
            speciesId: 'corrode_moss',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: null as unknown as readonly string[],
          },
        },
        pactedSpeciesCount: 2,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 40,
      },
    };
    expect(
      saveMetaProgress(sanitizableMeta, sanitizableStorage, () => 1796100600000, {
        content: CONTENT_PACK,
      }),
    ).toEqual({ ok: true });

    const reloaded = loadMetaSave(sanitizableStorage, { content: CONTENT_PACK });
    expect(reloaded.status).toBe('ok');
    if (reloaded.status === 'ok') {
      expect(reloaded.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(reloaded.data.codex.pactedSpeciesCount).toBe(1);
      expect(reloaded.data.codex.entries['echo_eave']).toBeUndefined();
      expect(reloaded.data.codex.entries['corrode_moss']).toEqual({
        speciesId: 'corrode_moss',
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      });
      expect(reloaded.data.lastRunSummary).toBeNull();
    }
  });
});
