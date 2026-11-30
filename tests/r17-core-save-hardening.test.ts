import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  mergeCodexMonotonic,
  resolveDefaultStarterSpeciesIds,
  type MetaProgress,
} from '../src/save/progression';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type FloorEncounterEntry,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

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

function writeHashValidRun(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796100000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function cloneSpeciesWithId(base: SpeciesDef, id: string, overrides?: Partial<SpeciesDef>): SpeciesDef {
  return {
    ...base,
    ...overrides,
    id,
  };
}

function buildCodexFromPacted(
  pactedSpeciesIds: readonly string[],
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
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

function descendToFloor(seed: number, targetFloor: number, pack: ContentPack): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: Math.max(5, targetFloor),
    content: pack,
  });
  for (let f = 1; f < targetFloor; f += 1) {
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { ...state.dungeon.stairsPos },
          stairsUnlocked: true,
        },
      },
      { type: 'descend' },
      pack,
    );
  }
  return state;
}

describe('R17 Core & Save Hardening regressions (Bugs 1, 3, 4, 5)', () => {
  // ---------------------------------------------------------------------------
  // [P1] Bug 1: Encounter spawn weight cap 50 -> 200 in buildDungeonConfig & pickWeightedSpeciesId
  // ---------------------------------------------------------------------------
  it('[Bug 1] preserves encounter spawn weights above 50 (up to 200) in both buildDungeonConfig and pickWeightedSpeciesId without truncating enc_f3_shrine_soot (52)', () => {
    // 1. Verify runtime exports gate remains strictly ['createRun', 'stateHash', 'step']
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // 2. Real CONTENT_PACK Floor-3 enc_f3_shrine_soot has LCM weight 52 (and all entries <= 200)
    const shrineSootEntries = CONTENT_PACK.encounters.filter(
      (e) => e.encounterId === 'enc_f3_shrine_soot',
    );
    expect(shrineSootEntries.length).toBeGreaterThan(0);
    expect(shrineSootEntries.some((e) => e.weight === 52)).toBe(true);
    const maxPackWeight = Math.max(...CONTENT_PACK.encounters.map((e) => e.weight));
    expect(maxPackWeight).toBeLessThanOrEqual(200);

    // 3. Weight 52 vs weight 50 MUST NOT be silently clamped to identical 50-slot pools
    const buildTwoEntryPack = (wA: number, wB: number): ContentPack => {
      const encounters: readonly FloorEncounterEntry[] = [
        { floorMin: 1, floorMax: 1, speciesId: 'ember_shrine', weight: wA, tier: 'common' },
        { floorMin: 1, floorMax: 1, speciesId: 'corrode_moss', weight: wB, tier: 'common' },
      ];
      return { ...CONTENT_PACK, encounters };
    };
    const pack52 = buildTwoEntryPack(52, 50);
    const pack50 = buildTwoEntryPack(50, 50);
    let divergedCount = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      const r52 = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: pack52,
      });
      const r50 = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: pack50,
      });
      if (stateHash(r52) !== stateHash(r50)) {
        divergedCount += 1;
      }
    }
    // Under the old cap=50 bug, weight 52 clamped to 50 so divergedCount === 0!
    expect(divergedCount).toBeGreaterThan(0);

    // 4. buildDungeonConfig common & elite pools: weight 150 vs 50 MUST reflect ~75% / 25% (not ~50% / 50%)
    const weightedPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        { floorMin: 1, floorMax: 2, speciesId: 'ember_shrine', weight: 150, tier: 'common' },
        { floorMin: 1, floorMax: 2, speciesId: 'corrode_moss', weight: 50, tier: 'common' },
        { floorMin: 1, floorMax: 2, speciesId: 'seal_rime', weight: 150, tier: 'elite' },
        { floorMin: 1, floorMax: 2, speciesId: 'echo_drum', weight: 50, tier: 'elite' },
      ],
    };
    let commonA = 0;
    let commonTotal = 0;
    let eliteA = 0;
    let eliteTotal = 0;
    for (let seed = 1001; seed <= 1250; seed += 1) {
      const run = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: weightedPack,
      });
      for (const enc of run.dungeon.encounters) {
        if (enc.tier === 'common') {
          commonTotal += 1;
          if (enc.speciesId === 'ember_shrine') commonA += 1;
        } else if (enc.tier === 'elite') {
          eliteTotal += 1;
          if (enc.speciesId === 'seal_rime') eliteA += 1;
        }
      }
    }
    expect(commonTotal).toBeGreaterThan(200);
    expect(commonA / commonTotal).toBeGreaterThan(0.68);
    expect(commonA / commonTotal).toBeLessThan(0.82);
    if (eliteTotal > 50) {
      expect(eliteA / eliteTotal).toBeGreaterThan(0.65);
      expect(eliteA / eliteTotal).toBeLessThan(0.85);
    }

    // 5. pickWeightedSpeciesId boss pool on Floor 3: weight 150 vs 50 MUST reflect ~75% / 25%
    const bossSpecies = CONTENT_PACK.species.filter((s) => s.rarity === 'rare');
    expect(bossSpecies.length).toBeGreaterThanOrEqual(2);
    const bossAId = bossSpecies[0]!.id;
    const bossBId = bossSpecies[1]!.id;
    const bossWeightedPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        { floorMin: 1, floorMax: 5, speciesId: 'corrode_moss', weight: 20, tier: 'common' },
        { floorMin: 3, floorMax: 3, speciesId: bossAId, weight: 150, tier: 'boss' },
        { floorMin: 3, floorMax: 3, speciesId: bossBId, weight: 50, tier: 'boss' },
      ],
    };
    let bossACount = 0;
    let bossTotal = 0;
    for (let seed = 2001; seed <= 2250; seed += 1) {
      const f3 = descendToFloor(seed, 3, bossWeightedPack);
      const bossEnc = f3.dungeon.encounters.find((e) => e.tier === 'boss');
      expect(bossEnc).toBeDefined();
      bossTotal += 1;
      if (bossEnc?.speciesId === bossAId) {
        bossACount += 1;
      }
    }
    expect(bossTotal).toBe(250);
    expect(bossACount / bossTotal).toBeGreaterThan(0.66);
    expect(bossACount / bossTotal).toBeLessThan(0.84);

    // 6. Upper anti-DoS cap 200 still holds: weight 1000 vs 200 clamps both to 200 (~50% / 50%)
    const cappedPack = buildTwoEntryPack(1000, 200);
    let cappedA = 0;
    let cappedTotal = 0;
    for (let seed = 3001; seed <= 3200; seed += 1) {
      const run = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: cappedPack,
      });
      for (const enc of run.dungeon.encounters) {
        if (enc.tier === 'common') {
          cappedTotal += 1;
          if (enc.speciesId === 'ember_shrine') cappedA += 1;
        }
      }
    }
    expect(cappedTotal).toBeGreaterThan(150);
    expect(cappedA / cappedTotal).toBeGreaterThan(0.42);
    expect(cappedA / cappedTotal).toBeLessThan(0.58);
  });

  // ---------------------------------------------------------------------------
  // [P1] Bug 3: resolveDefaultStarterSpeciesIds fallback routes through pickFrom() sanitization
  // ---------------------------------------------------------------------------
  it('[Bug 3] sanitizes duplicate, empty, whitespace, and unsafe species IDs in resolveDefaultStarterSpeciesIds fallback', () => {
    const baseSp = CONTENT_PACK.species[0]!;
    const storage = new MemoryStorage();

    // 1. Custom ContentPack with duplicate species IDs MUST dedupe and round-trip cleanly through save/load
    const dupPack: ContentPack = {
      ...CONTENT_PACK,
      defaultStarterSpeciesIds: undefined,
      unlockRules: [],
      species: [
        cloneSpeciesWithId(baseSp, 'custom_alpha'),
        cloneSpeciesWithId(baseSp, 'custom_alpha'),
        cloneSpeciesWithId(baseSp, 'custom_beta'),
      ],
    };
    expect(resolveDefaultStarterSpeciesIds(dupPack)).toEqual(['custom_alpha', 'custom_beta']);
    const dupMeta = createDefaultMetaProgress(dupPack);
    expect(dupMeta.selectedStarterIds).toEqual(['custom_alpha', 'custom_beta']);
    expect(dupMeta.unlockedStarterIds).toEqual(['custom_alpha', 'custom_beta']);
    expect(saveMetaProgress(dupMeta, storage, () => 1796100001000, { content: dupPack }).ok).toBe(
      true,
    );
    const loadedDup = loadMetaSave(storage, { content: dupPack });
    expect(loadedDup.status).toBe('ok');

    // 2. Custom ContentPack with unsafe/empty/untrimmed species IDs before valid ones MUST skip them
    const dirtyPack: ContentPack = {
      ...CONTENT_PACK,
      defaultStarterSpeciesIds: undefined,
      unlockRules: [],
      species: [
        cloneSpeciesWithId(baseSp, '__proto__'),
        cloneSpeciesWithId(baseSp, '   '),
        cloneSpeciesWithId(baseSp, 'constructor'),
        cloneSpeciesWithId(baseSp, 'prototype'),
        cloneSpeciesWithId(baseSp, ' padded_species '),
        cloneSpeciesWithId(baseSp, 'custom_valid_one'),
        cloneSpeciesWithId(baseSp, 'custom_valid_one'),
        cloneSpeciesWithId(baseSp, 'custom_valid_two'),
      ],
    };
    expect(resolveDefaultStarterSpeciesIds(dirtyPack)).toEqual([
      'custom_valid_one',
      'custom_valid_two',
    ]);
    // Must not throw RangeError in createRun(1, buildHubRunLoadout(null, dirtyPack))
    const dirtyRun = createRun(1, buildHubRunLoadout(null, dirtyPack));
    expect(dirtyRun.party.members.map((m) => m.speciesId)).toEqual([
      'custom_valid_one',
      'custom_valid_two',
    ]);
    expect(
      saveMetaProgress(createDefaultMetaProgress(dirtyPack), storage, () => 1796100002000, {
        content: dirtyPack,
      }).ok,
    ).toBe(true);
    expect(loadMetaSave(storage, { content: dirtyPack }).status).toBe('ok');

    // 3. Custom ContentPack where ALL species IDs are invalid/unsafe MUST fall back to DEFAULT_STARTER_SPECIES_IDS
    const allBadPack: ContentPack = {
      ...CONTENT_PACK,
      defaultStarterSpeciesIds: undefined,
      unlockRules: [],
      species: [
        cloneSpeciesWithId(baseSp, ''),
        cloneSpeciesWithId(baseSp, '   '),
        cloneSpeciesWithId(baseSp, '__proto__'),
        cloneSpeciesWithId(baseSp, 'constructor'),
        cloneSpeciesWithId(baseSp, 'prototype'),
        cloneSpeciesWithId(baseSp, ' untrimmed_only '),
      ],
    };
    expect(resolveDefaultStarterSpeciesIds(allBadPack)).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    const fallbackRun = createRun(1, buildHubRunLoadout(null, allBadPack));
    expect(fallbackRun.party.members.map((m) => m.speciesId)).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
  });

  // ---------------------------------------------------------------------------
  // [P1] Bug 4: loadRunSave enforces startingRelicIds.length <= 4 AND ownership in state.relics
  // ---------------------------------------------------------------------------
  it('[Bug 4] rejects RunState with >4 startingRelicIds or unowned startingRelicIds while accepting 1..4 owned starting relics', () => {
    const storage = new MemoryStorage();
    const startingPoolRelics = (CONTENT_PACK.unlockRules ?? [])
      .filter(
        (r): r is (typeof r) & { readonly reward: { readonly kind: 'starting_relic'; readonly relicId: string } } =>
          r.reward.kind === 'starting_relic',
      )
      .map((r) => r.reward.relicId);
    const extraPickupRelic = CONTENT_PACK.relics.find(
      (r) => !startingPoolRelics.includes(r.id),
    )!.id;
    expect(startingPoolRelics.length).toBeGreaterThanOrEqual(5);

    // 1. Legitimate run with 4 owned starting relics + 1 extra picked-up relic reloads cleanly
    const legit4 = createRun(44001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      startingRelicIds: startingPoolRelics.slice(0, 4),
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(legit4.startingRelicIds).toEqual(startingPoolRelics.slice(0, 4));
    expect(legit4.relics.map((r) => r.id)).toEqual(startingPoolRelics.slice(0, 4));
    const legit4PlusPickup: RunState = {
      ...legit4,
      relics: [
        ...legit4.relics,
        {
          id: extraPickupRelic,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    expect(saveRunState(legit4PlusPickup, storage, () => 1796100010000).ok).toBe(true);
    const loadedLegit = loadRunSave(storage);
    expect(loadedLegit.status).toBe('ok');

    // 2. Tampered run with 5 startingRelicIds (even when all 5 ARE owned in state.relics!) MUST be rejected
    const fiveStarting: RunState = {
      ...legit4,
      relics: [
        ...legit4.relics,
        {
          id: startingPoolRelics[4]!,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      startingRelicIds: startingPoolRelics.slice(0, 5),
    };
    writeHashValidRun(storage, fiveStarting);
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 3. Tampered run with 1 unowned known starting relic in startingRelicIds (state.relics is empty) MUST be rejected
    const baseNoRelics = createRun(44002, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(baseNoRelics.relics).toEqual([]);
    const unownedSingle: RunState = {
      ...baseNoRelics,
      startingRelicIds: [startingPoolRelics[0]!],
    };
    writeHashValidRun(storage, unownedSingle);
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4. Tampered run with partial ownership (1st relic owned, 2nd relic unowned) MUST be rejected
    const legit1 = createRun(44003, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: [startingPoolRelics[0]!],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const partialUnowned: RunState = {
      ...legit1,
      startingRelicIds: [startingPoolRelics[0]!, startingPoolRelics[1]!],
    };
    writeHashValidRun(storage, partialUnowned);
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  // ---------------------------------------------------------------------------
  // [P2] Bug 5: mergeMetaFromRun consistency + unlock refresh, mergeCodexMonotonic key guard, saveMetaProgress codex hygiene
  // ---------------------------------------------------------------------------
  it('[Bug 5] keeps mergeMetaFromRun counters/unlocks consistent, strips empty/untrimmed codex keys, and sanitizes codex on saveMetaProgress', () => {
    const storage = new MemoryStorage();
    const baseRun = createRun(55001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // 1. mergeMetaFromRun MUST NEVER produce runsCompleted > runsAttempted
    const completedFromNull = mergeMetaFromRun(null, baseRun, { incrementCompleted: true });
    expect(completedFromNull.runsCompleted).toBe(1);
    expect(completedFromNull.runsAttempted).toBe(1);

    const completedFromZero = mergeMetaFromRun(
      { ...createDefaultMetaProgress(), runsCompleted: 0, runsAttempted: 0 },
      baseRun,
      { incrementCompleted: true },
    );
    expect(completedFromZero.runsCompleted).toBe(1);
    expect(completedFromZero.runsAttempted).toBe(1);
    expect(saveMetaProgress(completedFromZero, storage, () => 1796100020000).ok).toBe(true);
    expect(loadMetaSave(storage).status).toBe('ok');

    // 2. mergeMetaFromRun MUST refresh v2 unlocked* fields when prev has them (zero in-memory vs on-disk drift)
    const initialV2 = createDefaultMetaProgress();
    expect(initialV2.unlockedStarterIds).not.toContain('corrode_rust');
    expect(initialV2.unlockedStartingRelicIds).not.toContain('relic_night_lantern');
    expect(initialV2.unlockedDifficultyIds).not.toContain('abyssal');

    const richCodex = buildCodexFromPacted([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'corrode_rust',
      'corrode_salt',
      'seal_stele',
    ]);
    const victoryRun: RunState = {
      ...baseRun,
      phase: 'victory',
      floor: 5,
      codex: richCodex,
      stats: { ...baseRun.stats, maxFloorReached: 5 },
    };
    const mergedV2 = mergeMetaFromRun(initialV2, victoryRun, {
      incrementCompleted: true,
      incrementAttempted: true,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(mergedV2.unlockedStarterIds).toContain('corrode_rust');
    expect(mergedV2.unlockedStartingRelicIds).toContain('relic_night_lantern');
    expect(mergedV2.unlockedDifficultyIds).toContain('abyssal');
    expect(mergedV2.unlockedRuleIds).toContain('starter_corrode_rust');
    expect(mergedV2.unlockedRuleIds).toContain('relic_start_night_lantern');
    expect(mergedV2.unlockedRuleIds).toContain('difficulty_abyssal');

    // Persist and verify ZERO in-memory vs on-disk drift
    expect(saveMetaProgress(mergedV2, storage, () => 1796100021000).ok).toBe(true);
    const reloadedV2 = loadMetaSave(storage);
    expect(reloadedV2.status).toBe('ok');
    if (reloadedV2.status === 'ok') {
      expect(mergedV2.unlockedStarterIds).toEqual(reloadedV2.data.unlockedStarterIds);
      expect(mergedV2.unlockedStartingRelicIds).toEqual(reloadedV2.data.unlockedStartingRelicIds);
      expect(mergedV2.unlockedDifficultyIds).toEqual(reloadedV2.data.unlockedDifficultyIds);
      expect(mergedV2.unlockedRuleIds).toEqual(reloadedV2.data.unlockedRuleIds);
    }

    // 3. mergeCodexMonotonic MUST reject empty "" and leading/trailing whitespace keys in BOTH branches
    const dirtyIncoming: CodexSnapshot = {
      entries: {
        '': { speciesId: '', seenCount: 2, pactedCount: 1, discoveredAffixes: [] },
        '   ': { speciesId: '   ', seenCount: 2, pactedCount: 1, discoveredAffixes: [] },
        ' echo_eave ': {
          speciesId: ' echo_eave ',
          seenCount: 3,
          pactedCount: 1,
          discoveredAffixes: [],
        },
        '\tcorrode_moss': {
          speciesId: '\tcorrode_moss',
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        },
        echo_eave: {
          speciesId: 'echo_eave',
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        },
      },
      pactedSpeciesCount: 5,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 100,
    };
    const mergedFromUndef = mergeCodexMonotonic(undefined, dirtyIncoming);
    expect(Object.keys(mergedFromUndef.entries)).toEqual(['echo_eave']);
    expect(mergedFromUndef.pactedSpeciesCount).toBe(1);

    const dirtyPrev: CodexSnapshot = {
      entries: {
        '': { speciesId: '', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
        ' ember_candle ': {
          speciesId: ' ember_candle ',
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        },
        corrode_moss: {
          speciesId: 'corrode_moss',
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        },
      },
      pactedSpeciesCount: 3,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 60,
    };
    const mergedBoth = mergeCodexMonotonic(dirtyPrev, dirtyIncoming);
    expect(Object.keys(mergedBoth.entries).sort()).toEqual(['corrode_moss', 'echo_eave']);
    expect(mergedBoth.pactedSpeciesCount).toBe(2);

    // 4. saveMetaProgress sanitizes dirty meta.codex when totalSpeciesCount > 0 so loadMetaSave succeeds
    const dirtyMetaToSave: MetaProgress = {
      ...createDefaultMetaProgress(),
      codex: {
        entries: {
          '': { speciesId: '', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
          ' echo_eave ': {
            speciesId: ' echo_eave ',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [],
          },
          corrode_moss: {
            speciesId: 'wrong_species_id',
            seenCount: 1,
            pactedCount: 3,
            discoveredAffixes: [
              ' affix_stone_shell ',
              'affix_sharp_fang',
              'affix_stone_shell',
              '__proto__',
            ],
          },
        },
        pactedSpeciesCount: 999,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 9999,
      },
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(dirtyMetaToSave, storage, () => 1796100022000).ok).toBe(true);
    const loadedSanitized = loadMetaSave(storage);
    expect(loadedSanitized.status).toBe('ok');
    if (loadedSanitized.status === 'ok') {
      expect(Object.keys(loadedSanitized.data.codex.entries)).toEqual(['corrode_moss']);
      expect(loadedSanitized.data.codex.entries['corrode_moss']).toEqual({
        speciesId: 'corrode_moss',
        seenCount: 3,
        pactedCount: 3,
        discoveredAffixes: ['affix_sharp_fang', 'affix_stone_shell'],
      });
      expect(loadedSanitized.data.codex.pactedSpeciesCount).toBe(1);
      expect(loadedSanitized.data.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(loadedSanitized.data.codex.globalBonusBp).toBe(
        Math.floor(1000 / CONTENT_PACK.species.length),
      );
    }

    // 4b. saveMetaProgress preserves legacy 24-species totalSpeciesCount while sanitizing dirty entries
    const legacy24Storage = new MemoryStorage();
    const legacy24Dirty: MetaProgress = {
      ...createDefaultMetaProgress(),
      codex: {
        entries: {
          '': { speciesId: '', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
          echo_eave: { speciesId: 'wrong', seenCount: 0, pactedCount: 1, discoveredAffixes: [] },
        },
        pactedSpeciesCount: 99,
        totalSpeciesCount: 24,
        globalBonusBp: 999,
      },
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(legacy24Dirty, legacy24Storage, () => 1796100022500).ok).toBe(true);
    const loadedLegacy24 = loadMetaSave(legacy24Storage);
    expect(loadedLegacy24.status).toBe('ok');
    if (loadedLegacy24.status === 'ok') {
      expect(loadedLegacy24.data.codex.totalSpeciesCount).toBe(24);
      expect(loadedLegacy24.data.codex.pactedSpeciesCount).toBe(1);
      expect(Object.keys(loadedLegacy24.data.codex.entries)).toEqual(['echo_eave']);
    }

    // 5. saveMetaProgress rejects totalSpeciesCount: 0 without fabricating a positive total or clobbering storage (R18 P0-2)
    const zeroStorage = new MemoryStorage();
    const zeroMeta: MetaProgress = {
      codex: {
        entries: {
          corrode_moss: {
            speciesId: 'corrode_moss',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 0,
        globalBonusBp: 0,
      },
      unlockedRelicIds: [],
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(zeroMeta, zeroStorage, () => 1796100023000)).toEqual({
      ok: false,
      reason: 'invalid_meta_fields',
    });
    expect(zeroStorage.getItem(META_STORAGE_KEY)).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // [P2] Bug 5 RedTeam R1 regression: malformed codex/entries/affixes must never throw TypeError
  // ---------------------------------------------------------------------------
  it('[Bug 5 R2] handles malformed codex, entries, entry objects, and discoveredAffixes without TypeError while preserving __proto__ sanitization and totalSpeciesCount: 0 behavior', () => {
    const baseMeta = createDefaultMetaProgress();
    const baseSummary = {
      outcome: 'gameover' as const,
      floorReached: 1,
      maxFloors: 5,
      newlyPactedSpeciesIds: ['echo_eave'],
      battlesWon: 0,
      difficultyId: 'standard',
      deathCause: 'battle_defeat',
    };

    // 1. saveMetaProgress with malformed codex / entries / entry / discoveredAffixes: ZERO uncaught TypeErrors
    const malformedMetaCases: readonly { readonly label: string; readonly meta: MetaProgress }[] = [
      {
        label: 'codex: null',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: null as unknown as CodexSnapshot,
        },
      },
      {
        label: 'codex: undefined',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: undefined as unknown as CodexSnapshot,
        },
      },
      {
        label: 'entries: null',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: {
            entries: null as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
      },
      {
        label: "entries: 'oops'",
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: {
            entries: 'oops' as unknown as Record<string, CodexEntry>,
            pactedSpeciesCount: 0,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 0,
          },
        },
      },
      {
        label: 'entries: { echo_eave: null }',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: {
            entries: {
              echo_eave: null as unknown as CodexEntry,
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 20,
          },
        },
      },
      {
        label: 'discoveredAffixes: null',
        meta: {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: {
            entries: {
              echo_eave: {
                speciesId: 'echo_eave',
                seenCount: 2,
                pactedCount: 1,
                discoveredAffixes: null as unknown as readonly string[],
              },
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 20,
          },
        },
      },
    ];

    for (const tc of malformedMetaCases) {
      const storage = new MemoryStorage();
      expect(() => saveMetaProgress(tc.meta, storage, () => 1796100030000), tc.label).not.toThrow();
    }

    // 1b. entries: { echo_eave: null } & discoveredAffixes: null still sanitize cleanly to reloadable v2 saves
    const nullEntryStorage = new MemoryStorage();
    expect(
      saveMetaProgress(
        {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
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
        },
        nullEntryStorage,
        () => 1796100031000,
      ).ok,
    ).toBe(true);
    const reloadedNullEntry = loadMetaSave(nullEntryStorage);
    expect(reloadedNullEntry.status).toBe('ok');
    if (reloadedNullEntry.status === 'ok') {
      expect(Object.keys(reloadedNullEntry.data.codex.entries)).toEqual(['corrode_moss']);
      expect(reloadedNullEntry.data.codex.entries['corrode_moss']?.discoveredAffixes).toEqual([]);
      expect(reloadedNullEntry.data.codex.pactedSpeciesCount).toBe(1);
    }

    // 2. mergeCodexMonotonic with malformed prev/incoming entries, null entry, and null discoveredAffixes
    const nullEntriesCodex = {
      entries: null as unknown as Record<string, CodexEntry>,
      pactedSpeciesCount: 0,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 0,
    };
    const stringEntriesCodex = {
      entries: 'oops' as unknown as Record<string, CodexEntry>,
      pactedSpeciesCount: 0,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 0,
    };
    const nullEntryValueCodex: CodexSnapshot = {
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
    };

    expect(() => mergeCodexMonotonic(undefined, nullEntriesCodex)).not.toThrow();
    expect(() => mergeCodexMonotonic(undefined, stringEntriesCodex)).not.toThrow();
    expect(() => mergeCodexMonotonic(nullEntriesCodex, stringEntriesCodex)).not.toThrow();
    expect(() => mergeCodexMonotonic(nullEntryValueCodex, nullEntryValueCodex)).not.toThrow();

    const sanitizedMerged = mergeCodexMonotonic(undefined, nullEntryValueCodex);
    expect(Object.keys(sanitizedMerged.entries)).toEqual(['corrode_moss']);
    expect(sanitizedMerged.entries['corrode_moss']?.discoveredAffixes).toEqual([]);
    expect(sanitizedMerged.pactedSpeciesCount).toBe(1);

    const mergedWithNullPrev = mergeCodexMonotonic(nullEntriesCodex, nullEntryValueCodex);
    expect(Object.keys(mergedWithNullPrev.entries)).toEqual(['corrode_moss']);
    expect(mergedWithNullPrev.entries['corrode_moss']?.discoveredAffixes).toEqual([]);

    // 3. __proto__ own-key sanitization MUST still run in saveMetaProgress (never bypassed by isPlainRecord!)
    const protoEntries = JSON.parse(
      '{"__proto__":{"speciesId":"__proto__","seenCount":1,"pactedCount":1,"discoveredAffixes":[]},"echo_eave":{"speciesId":"echo_eave","seenCount":2,"pactedCount":1,"discoveredAffixes":["affix_sharp_fang"]}}',
    ) as Record<string, CodexEntry>;
    const protoStorage = new MemoryStorage();
    expect(
      saveMetaProgress(
        {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          codex: {
            entries: protoEntries,
            pactedSpeciesCount: 2,
            totalSpeciesCount: CONTENT_PACK.species.length,
            globalBonusBp: 40,
          },
        },
        protoStorage,
        () => 1796100032000,
      ).ok,
    ).toBe(true);
    const reloadedProto = loadMetaSave(protoStorage);
    expect(reloadedProto.status).toBe('ok');
    if (reloadedProto.status === 'ok') {
      expect(Object.keys(reloadedProto.data.codex.entries)).toEqual(['echo_eave']);
      expect(reloadedProto.data.codex.pactedSpeciesCount).toBe(1);
    }

    // 4. totalSpeciesCount: 0 with null entry rejects cleanly without throwing or writing corrupted storage (R18 P0-2)
    const zeroNullStorage = new MemoryStorage();
    expect(
      saveMetaProgress(
        {
          ...baseMeta,
          bestFloor: 1,
          runsAttempted: 1,
          lastRunSummary: baseSummary,
          codex: {
            entries: { echo_eave: null as unknown as CodexEntry },
            pactedSpeciesCount: 0,
            totalSpeciesCount: 0,
            globalBonusBp: 0,
          },
        },
        zeroNullStorage,
        () => 1796100033000,
      ),
    ).toEqual({ ok: false, reason: 'invalid_meta_fields' });
    expect(zeroNullStorage.getItem(META_STORAGE_KEY)).toBeNull();
  });
});
