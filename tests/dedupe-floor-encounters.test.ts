import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { CODEX_DATASET, findForbiddenTerm } from '../src/data/index';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  type HubRunLoadoutOptions,
} from '../src/save/progression';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type FloorEncounterEntry,
  type RunState,
} from '../src/sim/index';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function unorderedPairKey(speciesIds: readonly string[]): string {
  return [...speciesIds].sort(compareCodeUnits).join('|');
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function descendOneFloor(state: RunState, content?: ContentPack): RunState {
  const readyToDescend: RunState = deepFreeze({
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: { ...state.dungeon.stairsPos },
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  });
  return step(readyToDescend, { type: 'descend' }, content);
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const otherOccupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || otherOccupied.has(`${String(px)},${String(py)}`)) {
      continue;
    }
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(
    `Could not step into encounter ${encounter.id} (${encounter.speciesId}) on floor ${String(state.floor)}`,
  );
}

function buildSyntheticPack(encounters: readonly FloorEncounterEntry[]): ContentPack {
  const neededSpecies = new Set<string>([
    'echo_eave',
    'corrode_moss',
    'ember_candle',
    'seal_stele',
    'corrode_salt',
    'echo_bamboo',
    'ember_pine',
    'seal_ink',
    'echo_ocarina',
    'seal_slip',
    'ember_spring',
    'corrode_silt',
    'corrode_rust',
  ]);
  for (const enc of encounters) {
    neededSpecies.add(enc.speciesId.trim());
    if (enc.partnerSpeciesId !== undefined) {
      neededSpecies.add(enc.partnerSpeciesId.trim());
    }
    for (const slot of enc.enemySlots ?? []) {
      neededSpecies.add(slot.speciesId.trim());
    }
  }
  return {
    ...CONTENT_PACK,
    species: CONTENT_PACK.species.filter((sp) => neededSpecies.has(sp.id)),
    encounters,
  };
}

function resolveLiveEncounterPairs(
  state: RunState,
  content: ContentPack,
): readonly { readonly enc: EncounterNode; readonly pairKey: string; readonly leadSpeciesId: string }[] {
  const resolved: {
    readonly enc: EncounterNode;
    readonly pairKey: string;
    readonly leadSpeciesId: string;
  }[] = [];
  for (const enc of state.dungeon.encounters) {
    if (enc.resolved) continue;
    const battle = stepIntoEncounter(state, enc, content);
    const enemies = battle.battle?.enemies ?? [];
    expect(enemies.length).toBeGreaterThanOrEqual(1);
    resolved.push({
      enc,
      pairKey: unorderedPairKey(enemies.map((e) => e.speciesId)),
      leadSpeciesId: enemies[0]!.speciesId,
    });
  }
  return resolved;
}

describe('Opt-In Zero-RNG-Drift Floor Encounter Deduplication (dedupeFloorEncounters)', () => {
  it('preserves strict runtime exports and bit-for-bit identical stateHash & rngState when omitted or false', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    for (const seed of [42, 20261201, 31337] as const) {
      let defaultState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      let explicitFalseState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        dedupeFloorEncounters: false,
      });

      expect('dedupeFloorEncounters' in defaultState).toBe(false);
      expect('dedupeFloorEncounters' in explicitFalseState).toBe(false);
      expect(explicitFalseState.rngState).toEqual(defaultState.rngState);
      expect(stateHash(explicitFalseState)).toBe(stateHash(defaultState));

      // Forged non-canonical dedupeFloorEncounters: false MUST NOT collide with canonical omitted stateHash
      const syntheticFalseState: RunState = {
        ...defaultState,
        dedupeFloorEncounters: false,
      };
      expect(stateHash(syntheticFalseState)).not.toBe(stateHash(defaultState));

      // Descend across all 5 floors with zero drift
      for (let floor = 2; floor <= 5; floor += 1) {
        defaultState = descendOneFloor(defaultState, CONTENT_PACK);
        explicitFalseState = descendOneFloor(explicitFalseState, CONTENT_PACK);
        expect('dedupeFloorEncounters' in defaultState).toBe(false);
        expect('dedupeFloorEncounters' in explicitFalseState).toBe(false);
        expect(explicitFalseState.rngState).toEqual(defaultState.rngState);
        expect(stateHash(explicitFalseState)).toBe(stateHash(defaultState));
      }

      // Restart with default/false stays bit-for-bit identical
      const restartedDefault = step(defaultState, { type: 'restart', seed: seed + 999 }, CONTENT_PACK);
      const restartedFalse = step(
        explicitFalseState,
        { type: 'restart', seed: seed + 999 },
        CONTENT_PACK,
      );
      expect('dedupeFloorEncounters' in restartedDefault).toBe(false);
      expect('dedupeFloorEncounters' in restartedFalse).toBe(false);
      expect(restartedFalse.rngState).toEqual(restartedDefault.rngState);
      expect(stateHash(restartedFalse)).toBe(stateHash(restartedDefault));

      // Synthetic false state descending also stays non-deduped and omits the flag
      const syntheticDescended = descendOneFloor(syntheticFalseState, CONTENT_PACK);
      const normalF2 = descendOneFloor(
        createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: CONTENT_PACK,
          maxFloors: 5,
        }),
        CONTENT_PACK,
      );
      expect('dedupeFloorEncounters' in syntheticDescended).toBe(false);
      expect(stateHash(syntheticDescended)).toBe(stateHash(normalF2));
    }
  });

  it('achieves 0.0% same-floor common duplicate pairs across 500 seeds x Floors 1..5 with ZERO rngState drift and sharp F2->F3 cross-floor repeat reduction', () => {
    const SEED_COUNT = 500;
    const SEED_START = 30001;

    const offDupFloors = [0, 0, 0, 0, 0, 0];
    const onDupFloors = [0, 0, 0, 0, 0, 0];
    const offCrossRepeats = [0, 0, 0, 0, 0, 0];
    const onCrossRepeats = [0, 0, 0, 0, 0, 0];
    const onGlobalPairsSeen = new Set<string>();
    let totalOnCommonCollisions = 0;

    for (let i = 0; i < SEED_COUNT; i += 1) {
      const seed = SEED_START + i;
      let offState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      let onState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        dedupeFloorEncounters: true,
      });

      let offPrevPairs = new Set<string>();
      let onPrevPairs = new Set<string>();

      for (let floor = 1; floor <= 5; floor += 1) {
        expect(onState.dedupeFloorEncounters).toBe(true);
        // 1. ZERO RNG DRIFT on every single floor of all 500 seeds!
        expect(onState.rngState, `seed=${seed} F${floor} rngState drift`).toEqual(offState.rngState);

        // 2. Bosses stay 100% untouched; non-boss-floor elites stay 100% untouched;
        //    boss-floor elites preserve id/pos/tier/state while avoiding same-species boss collisions.
        const offBosses = offState.dungeon.encounters.filter((e) => e.tier === 'boss');
        const onBosses = onState.dungeon.encounters.filter((e) => e.tier === 'boss');
        expect(onBosses, `seed=${seed} F${floor} boss preservation`).toEqual(offBosses);

        const offElites = offState.dungeon.encounters.filter((e) => e.tier === 'elite');
        const onElites = onState.dungeon.encounters.filter((e) => e.tier === 'elite');
        expect(onElites.length, `seed=${seed} F${floor} elite count`).toBe(offElites.length);
        if (offBosses.length === 0) {
          expect(onElites, `seed=${seed} F${floor} non-boss-floor elite preservation`).toEqual(
            offElites,
          );
        } else {
          const bossSpecies = new Set(offBosses.map((b) => b.speciesId));
          for (let ei = 0; ei < offElites.length; ei += 1) {
            const offE = offElites[ei]!;
            const onE = onElites[ei]!;
            expect({ ...onE, speciesId: '' }, `seed=${seed} F${floor} elite shape`).toEqual({
              ...offE,
              speciesId: '',
            });
            expect(bossSpecies.has(onE.speciesId), `seed=${seed} F${floor} elite != boss`).toBe(
              false,
            );
          }
        }

        // 3. Resolve EVERY live encounter pair on both off and on runs
        const offResolved = resolveLiveEncounterPairs(offState, CONTENT_PACK);
        const onResolved = resolveLiveEncounterPairs(onState, CONTENT_PACK);

        const offSeenCommon = new Set<string>();
        let offHasFloorDup = false;
        for (const item of offResolved) {
          if (item.enc.tier !== 'common') continue;
          if (offSeenCommon.has(item.pairKey)) {
            offHasFloorDup = true;
          }
          offSeenCommon.add(item.pairKey);
        }
        if (offHasFloorDup) {
          offDupFloors[floor] = (offDupFloors[floor] ?? 0) + 1;
        }

        const onSeenAll = new Set<string>();
        for (const item of onResolved) {
          onGlobalPairsSeen.add(item.pairKey);
          // Verify lead overworld species alignment stays intact for every encounter
          expect(item.leadSpeciesId, `seed=${seed} F${floor} ${item.enc.id} lead`).toBe(
            item.enc.speciesId,
          );
          if (item.enc.tier !== 'common') {
            onSeenAll.add(item.pairKey);
          }
        }
        let onHasFloorDup = false;
        for (const item of onResolved) {
          if (item.enc.tier !== 'common') continue;
          if (onSeenAll.has(item.pairKey)) {
            onHasFloorDup = true;
            totalOnCommonCollisions += 1;
          }
          onSeenAll.add(item.pairKey);
        }
        if (onHasFloorDup) {
          onDupFloors[floor] = (onDupFloors[floor] ?? 0) + 1;
        }

        if (floor > 1) {
          for (const item of offResolved) {
            if (item.enc.tier === 'common' && offPrevPairs.has(item.pairKey)) {
              offCrossRepeats[floor] = (offCrossRepeats[floor] ?? 0) + 1;
            }
          }
          for (const item of onResolved) {
            if (item.enc.tier === 'common' && onPrevPairs.has(item.pairKey)) {
              onCrossRepeats[floor] = (onCrossRepeats[floor] ?? 0) + 1;
            }
          }
        }
        offPrevPairs = new Set(offResolved.map((r) => r.pairKey));
        onPrevPairs = new Set(onResolved.map((r) => r.pairKey));

        if (floor < 5) {
          offState = descendOneFloor(offState, CONTENT_PACK);
          onState = descendOneFloor(onState, CONTENT_PACK);
        }
      }
    }

    // Baseline genuinely exhibits heavy same-floor duplicate rates across all 5 floors
    for (let floor = 1; floor <= 5; floor += 1) {
      expect(offDupFloors[floor]!, `baseline F${floor} duplicate floors`).toBeGreaterThan(20);
      expect(onDupFloors[floor]!, `deduped F${floor} duplicate floors MUST be 0`).toBe(0);
    }
    expect(totalOnCommonCollisions).toBe(0);

    // Cross-floor bridging repeats (F2->F3, F3->F4, F4->F5) drop sharply from positive baseline to 0!
    expect(offCrossRepeats[3]!, 'baseline F2->F3 repeats').toBeGreaterThanOrEqual(10);
    expect(offCrossRepeats[4]!, 'baseline F3->F4 repeats').toBeGreaterThanOrEqual(5);
    expect(offCrossRepeats[5]!, 'baseline F4->F5 repeats').toBeGreaterThanOrEqual(1);
    expect(onCrossRepeats[3]!, 'deduped F2->F3 repeats').toBe(0);
    expect(onCrossRepeats[4]!, 'deduped F3->F4 repeats').toBe(0);
    expect(onCrossRepeats[5]!, 'deduped F4->F5 repeats').toBe(0);

    // Every authored encounter in CODEX_DATASET remains 100% reachable under dedupeFloorEncounters: true
    const missingAuthored = CODEX_DATASET.encounters
      .filter((e) => !onGlobalPairsSeen.has(unorderedPairKey(e.enemies.map((s) => s.speciesId))))
      .map((e) => e.id);
    expect(missingAuthored).toEqual([]);
  }, 30_000);

  it('is 100% entry-order invariant when shuffling candidate entries in content.encounters and preserves determinism across JSON round-trip, descend, restart, and floorThemeMode', () => {
    const dominantEntry: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'corrode_moss',
      weight: 200,
      tier: 'common',
      encounterId: 'syn_dom',
      enemySlots: [
        { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const candB1: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'seal_stele',
      weight: 1,
      tier: 'common',
      encounterId: 'syn_b',
      enemySlots: [
        { speciesId: 'seal_stele', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'echo_eave', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const candC: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'corrode_salt',
      weight: 1,
      tier: 'common',
      encounterId: 'syn_c',
      enemySlots: [
        { speciesId: 'corrode_salt', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'echo_bamboo', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const candD: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'ember_pine',
      weight: 1,
      tier: 'common',
      encounterId: 'syn_d',
      enemySlots: [
        { speciesId: 'ember_pine', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'seal_ink', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const candE: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'echo_ocarina',
      weight: 1,
      tier: 'common',
      encounterId: 'syn_e',
      enemySlots: [
        { speciesId: 'echo_ocarina', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'seal_slip', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const candF: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'ember_spring',
      weight: 1,
      tier: 'common',
      encounterId: 'syn_f',
      enemySlots: [
        { speciesId: 'ember_spring', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'corrode_silt', row: 'back', levelScaleBp: 4000 },
      ],
    };

    const baseCandidates = [candB1, candC, candD, candE, candF] as const;
    const basePack = buildSyntheticPack([dominantEntry, ...baseCandidates]);

    // Find a seed where all raw common encounters collide on dominantEntry so every non-first common goes through dedupe candidate selection
    let collidingSeed = -1;
    for (let s = 1000; s < 1200; s += 1) {
      const raw = createRun(s, {
        starterParty: DEFAULT_STARTERS,
        content: basePack,
        maxFloors: 1,
      });
      const commons = raw.dungeon.encounters.filter((e) => e.tier === 'common');
      if (commons.length >= 3 && commons.every((e) => e.speciesId === 'corrode_moss')) {
        collidingSeed = s;
        break;
      }
    }
    expect(collidingSeed).toBeGreaterThanOrEqual(1000);

    const baselineDedup = createRun(collidingSeed, {
      starterParty: DEFAULT_STARTERS,
      content: basePack,
      maxFloors: 1,
      dedupeFloorEncounters: true,
    });
    const baselinePairs = resolveLiveEncounterPairs(baselineDedup, basePack).map((r) => r.pairKey);
    expect(new Set(baselinePairs).size).toBe(baselinePairs.length);

    // Every permutation of candidate entries produces BIT-FOR-BIT identical encounters & stateHash!
    const permutations: readonly (readonly FloorEncounterEntry[])[] = [
      [...baseCandidates].reverse(),
      [candD, candF, candB1, candE, candC],
      [candE, candC, candF, candB1, candD],
      [candC, candE, candD, candF, candB1],
    ];
    for (const perm of permutations) {
      const shuffledPack = buildSyntheticPack([dominantEntry, ...perm]);
      const run = createRun(collidingSeed, {
        starterParty: DEFAULT_STARTERS,
        content: shuffledPack,
        maxFloors: 1,
        dedupeFloorEncounters: true,
      });
      expect(run.dungeon.encounters).toEqual(baselineDedup.dungeon.encounters);
      expect(stateHash(run)).toBe(stateHash(baselineDedup));
    }

    // Reversing content.species order across Floors 1..5 MUST produce bit-for-bit identical encounters & stateHash
    const reversedSpeciesPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species].reverse(),
    };
    let forwardSpeciesRun = createRun(20261209, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      dedupeFloorEncounters: true,
    });
    let reversedSpeciesRun = createRun(20261209, {
      starterParty: DEFAULT_STARTERS,
      content: reversedSpeciesPack,
      maxFloors: 5,
      dedupeFloorEncounters: true,
    });
    for (let floor = 1; floor <= 5; floor += 1) {
      expect(reversedSpeciesRun.dungeon.encounters).toEqual(forwardSpeciesRun.dungeon.encounters);
      expect(stateHash(reversedSpeciesRun)).toBe(stateHash(forwardSpeciesRun));
      if (floor < 5) {
        forwardSpeciesRun = descendOneFloor(forwardSpeciesRun, CONTENT_PACK);
        reversedSpeciesRun = descendOneFloor(reversedSpeciesRun, reversedSpeciesPack);
      }
    }

    // Persistence across descend, restart (explicit + implicit seed), JSON round-trip, and combined opt-in modes
    const fullRunA = createRun(20261202, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      dedupeFloorEncounters: true,
      floorThemeMode: true,
      trapMode: true,
      vaultMode: true,
      sanctuaryMode: true,
      shrineChoiceMode: true,
    });
    const fullRunB = createRun(20261202, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      dedupeFloorEncounters: true,
      floorThemeMode: true,
      trapMode: true,
      vaultMode: true,
      sanctuaryMode: true,
      shrineChoiceMode: true,
    });
    expect(fullRunA.dedupeFloorEncounters).toBe(true);
    expect(stateHash(fullRunA)).toBe(stateHash(fullRunB));
    expect(stateHash(JSON.parse(JSON.stringify(fullRunA)) as RunState)).toBe(stateHash(fullRunA));

    const f2 = descendOneFloor(fullRunA, CONTENT_PACK);
    const f3 = descendOneFloor(f2, CONTENT_PACK);
    expect(f2.dedupeFloorEncounters).toBe(true);
    expect(f3.dedupeFloorEncounters).toBe(true);
    expect(stateHash(JSON.parse(JSON.stringify(f3)) as RunState)).toBe(stateHash(f3));

    const restartedExplicit = step(deepFreeze(f3), { type: 'restart', seed: 777123 }, CONTENT_PACK);
    const offRestarted = step(
      deepFreeze({ ...f3, dedupeFloorEncounters: false }),
      { type: 'restart', seed: 777123 },
      CONTENT_PACK,
    );
    expect(restartedExplicit.dedupeFloorEncounters).toBe(true);
    expect(restartedExplicit.floor).toBe(1);
    expect(restartedExplicit.rngState).toEqual(offRestarted.rngState);
    const restartedPairs = resolveLiveEncounterPairs(restartedExplicit, CONTENT_PACK)
      .filter((r) => r.enc.tier === 'common')
      .map((r) => r.pairKey);
    expect(new Set(restartedPairs).size).toBe(restartedPairs.length);

    const restartedImplicit = step(deepFreeze(f3), { type: 'restart' }, CONTENT_PACK);
    expect(restartedImplicit.dedupeFloorEncounters).toBe(true);
    expect(restartedImplicit.floor).toBe(1);

    // Contentless run with dedupeFloorEncounters: true stays clean across floors and restart
    const contentless = createRun(20261202, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 3,
      dedupeFloorEncounters: true,
    });
    expect(contentless.dedupeFloorEncounters).toBe(true);
    const contentlessF2 = descendOneFloor(contentless);
    expect(contentlessF2.dedupeFloorEncounters).toBe(true);
    const contentlessRestart = step(contentlessF2, { type: 'restart', seed: 888 });
    expect(contentlessRestart.dedupeFloorEncounters).toBe(true);
  });

  it('handles tiny 1-encounter packs, exhausted pools, elite-pair collisions, partnerSpeciesId fallback, and invalid weights gracefully without throwing or looping', () => {
    // 1. Tiny 1-encounter synthetic pack: zero throw, zero infinite loop, zero RNG drift
    const tinyPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_moss',
        weight: 25,
        tier: 'common',
        encounterId: 'tiny_only',
        enemySlots: [
          { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4000 },
        ],
      },
    ]);

    const tinyOff = createRun(4242, {
      starterParty: DEFAULT_STARTERS,
      content: tinyPack,
      maxFloors: 3,
    });
    const tinyOn = createRun(4242, {
      starterParty: DEFAULT_STARTERS,
      content: tinyPack,
      maxFloors: 3,
      dedupeFloorEncounters: true,
    });
    expect(tinyOn.rngState).toEqual(tinyOff.rngState);
    expect(tinyOn.dungeon.encounters).toEqual(tinyOff.dungeon.encounters);
    const tinyOnF2 = descendOneFloor(tinyOn, tinyPack);
    const tinyOffF2 = descendOneFloor(tinyOff, tinyPack);
    expect(tinyOnF2.rngState).toEqual(tinyOffF2.rngState);
    expect(tinyOnF2.dungeon.encounters).toEqual(tinyOffF2.dungeon.encounters);
    const tinyRestart = step(tinyOnF2, { type: 'restart', seed: 9999 }, tinyPack);
    expect(tinyRestart.dedupeFloorEncounters).toBe(true);

    // 2. Elite pair collision seeded into usedPairKeys: common avoids matching the elite's pair, elite untouched
    const eliteCollisionPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_rust',
        weight: 30,
        tier: 'elite',
        encounterId: 'syn_elite_shared',
        enemySlots: [
          { speciesId: 'corrode_rust', row: 'front', levelScaleBp: 5600 },
          { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4800 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_rust',
        weight: 200,
        tier: 'common',
        encounterId: 'syn_common_shared',
        enemySlots: [
          { speciesId: 'corrode_rust', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_stele',
        weight: 1,
        tier: 'common',
        encounterId: 'syn_common_alt1',
        enemySlots: [
          { speciesId: 'seal_stele', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'echo_eave', row: 'back', levelScaleBp: 4000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_salt',
        weight: 1,
        tier: 'common',
        encounterId: 'syn_common_alt2',
        enemySlots: [
          { speciesId: 'corrode_salt', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'echo_bamboo', row: 'back', levelScaleBp: 4000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'ember_pine',
        weight: 1,
        tier: 'common',
        encounterId: 'syn_common_alt3',
        enemySlots: [
          { speciesId: 'ember_pine', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'seal_ink', row: 'back', levelScaleBp: 4000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'echo_ocarina',
        weight: 1,
        tier: 'common',
        encounterId: 'syn_common_alt4',
        enemySlots: [
          { speciesId: 'echo_ocarina', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'seal_slip', row: 'back', levelScaleBp: 4000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'ember_spring',
        weight: 1,
        tier: 'common',
        encounterId: 'syn_common_alt5',
        enemySlots: [
          { speciesId: 'ember_spring', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'corrode_silt', row: 'back', levelScaleBp: 4000 },
        ],
      },
    ]);

    let checkedEliteCollision = false;
    for (let s = 2000; s < 2050; s += 1) {
      const run = createRun(s, {
        starterParty: DEFAULT_STARTERS,
        content: eliteCollisionPack,
        maxFloors: 1,
        dedupeFloorEncounters: true,
      });
      const elite = run.dungeon.encounters.find((e) => e.tier === 'elite');
      if (elite !== undefined) {
        checkedEliteCollision = true;
        expect(elite.speciesId).toBe('corrode_rust');
        const resolved = resolveLiveEncounterPairs(run, eliteCollisionPack);
        const elitePair = resolved.find((r) => r.enc.tier === 'elite')!.pairKey;
        const commonPairs = resolved.filter((r) => r.enc.tier === 'common').map((r) => r.pairKey);
        expect(commonPairs.includes(elitePair)).toBe(false);
        expect(new Set(commonPairs).size).toBe(commonPairs.length);
        break;
      }
    }
    expect(checkedEliteCollision).toBe(true);

    // 3. Cross-floor fallback when pool has only 2 pairs shared across F1 & F2 (prevFloor exhausted -> floorOnly fallback!)
    // Use heavily skewed weights (200 vs 1) so non-deduped baseline F2 collapses to 1 unique pair (non-vacuous!).
    const twoPairPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 2,
        speciesId: 'corrode_moss',
        weight: 200,
        tier: 'common',
        encounterId: 'two_a',
        enemySlots: [
          { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 2,
        speciesId: 'seal_stele',
        weight: 1,
        tier: 'common',
        encounterId: 'two_b',
        enemySlots: [
          { speciesId: 'seal_stele', row: 'front', levelScaleBp: 4700 },
          { speciesId: 'echo_eave', row: 'back', levelScaleBp: 4000 },
        ],
      },
    ]);
    let skewedTwoPairSeed = -1;
    for (let s = 5050; s < 5150; s += 1) {
      const rawF1 = createRun(s, {
        starterParty: DEFAULT_STARTERS,
        content: twoPairPack,
        maxFloors: 2,
      });
      const rawF2 = descendOneFloor(rawF1, twoPairPack);
      const rawF2Pairs = resolveLiveEncounterPairs(rawF2, twoPairPack)
        .filter((r) => r.enc.tier === 'common')
        .map((r) => r.pairKey);
      if (rawF2Pairs.length >= 2 && new Set(rawF2Pairs).size === 1) {
        skewedTwoPairSeed = s;
        break;
      }
    }
    expect(skewedTwoPairSeed).toBeGreaterThanOrEqual(5050);

    const twoOffF1 = createRun(skewedTwoPairSeed, {
      starterParty: DEFAULT_STARTERS,
      content: twoPairPack,
      maxFloors: 2,
    });
    const twoOffF2 = descendOneFloor(twoOffF1, twoPairPack);
    const twoOffF2CommonPairs = resolveLiveEncounterPairs(twoOffF2, twoPairPack)
      .filter((r) => r.enc.tier === 'common')
      .map((r) => r.pairKey);
    expect(new Set(twoOffF2CommonPairs).size).toBe(1);

    const twoF1 = createRun(skewedTwoPairSeed, {
      starterParty: DEFAULT_STARTERS,
      content: twoPairPack,
      maxFloors: 2,
      dedupeFloorEncounters: true,
    });
    const twoF1CommonPairs = resolveLiveEncounterPairs(twoF1, twoPairPack)
      .filter((r) => r.enc.tier === 'common')
      .map((r) => r.pairKey);
    // F1 contains BOTH pairs, so prevFloorPairKeys exhausts 100% of F2's pool and forces floorOnlyCandidates fallback!
    expect(new Set(twoF1CommonPairs).size).toBe(2);
    const twoF2 = descendOneFloor(twoF1, twoPairPack);
    expect(twoF2.rngState).toEqual(twoOffF2.rngState);
    const twoF2CommonPairs = resolveLiveEncounterPairs(twoF2, twoPairPack)
      .filter((r) => r.enc.tier === 'common')
      .map((r) => r.pairKey);
    expect(new Set(twoF2CommonPairs).size).toBe(2);

    // 4. Legacy partnerSpeciesId-only pack (no enemySlots):
    //    - Unordered mirrored partner collision (corrode_moss+ember_candle vs ember_candle+corrode_moss)
    //    - fallbackPartnerEntries (common corrode_moss inherits elite partnerSpeciesId)
    //    - Invalid weights (0, NaN) excluded + live battle pair verification
    const partnerOnlyPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_moss',
        partnerSpeciesId: 'ember_candle',
        weight: 200,
        tier: 'elite',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_moss',
        weight: 200,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'ember_candle',
        partnerSpeciesId: 'corrode_moss',
        weight: 200,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_stele',
        partnerSpeciesId: 'echo_eave',
        weight: 10,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_salt',
        partnerSpeciesId: 'echo_bamboo',
        weight: 10,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'ember_pine',
        partnerSpeciesId: 'seal_ink',
        weight: 10,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'echo_ocarina',
        partnerSpeciesId: 'seal_slip',
        weight: 10,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'ember_spring',
        partnerSpeciesId: 'corrode_silt',
        weight: 0,
        tier: 'common',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'corrode_rust',
        partnerSpeciesId: 'corrode_silt',
        weight: Number.NaN,
        tier: 'common',
      },
    ]);
    let mirroredPartnerSeed = -1;
    for (let s = 6060; s < 6160; s += 1) {
      const probe = createRun(s, {
        starterParty: DEFAULT_STARTERS,
        content: partnerOnlyPack,
        maxFloors: 1,
      });
      const hasElite = probe.dungeon.encounters.some((e) => e.tier === 'elite');
      const commonIds = probe.dungeon.encounters
        .filter((e) => e.tier === 'common')
        .map((e) => e.speciesId);
      if (
        hasElite &&
        commonIds.includes('corrode_moss') &&
        commonIds.includes('ember_candle')
      ) {
        mirroredPartnerSeed = s;
        break;
      }
    }
    expect(mirroredPartnerSeed).toBeGreaterThanOrEqual(6060);

    const partnerOff = createRun(mirroredPartnerSeed, {
      starterParty: DEFAULT_STARTERS,
      content: partnerOnlyPack,
      maxFloors: 1,
    });
    const partnerOffPairs = resolveLiveEncounterPairs(partnerOff, partnerOnlyPack);
    const partnerOffCommonPairs = partnerOffPairs
      .filter((r) => r.enc.tier === 'common')
      .map((r) => r.pairKey);
    // Baseline has mirrored corrode_moss|ember_candle duplicates (via fallbackPartnerEntries + mirrored entry)
    expect(partnerOffCommonPairs.filter((p) => p === 'corrode_moss|ember_candle').length).toBeGreaterThanOrEqual(2);

    const partnerOn = createRun(mirroredPartnerSeed, {
      starterParty: DEFAULT_STARTERS,
      content: partnerOnlyPack,
      maxFloors: 1,
      dedupeFloorEncounters: true,
    });
    expect(partnerOn.rngState).toEqual(partnerOff.rngState);
    const partnerCommonSpecies = partnerOn.dungeon.encounters
      .filter((e) => e.tier === 'common')
      .map((e) => e.speciesId);
    expect(partnerCommonSpecies.includes('ember_spring')).toBe(false);
    expect(partnerCommonSpecies.includes('corrode_rust')).toBe(false);
    const partnerOnLivePairs = resolveLiveEncounterPairs(partnerOn, partnerOnlyPack);
    const partnerOnElitePair = partnerOnLivePairs.find((r) => r.enc.tier === 'elite')!.pairKey;
    expect(partnerOnElitePair).toBe('corrode_moss|ember_candle');
    const partnerOnCommonPairs = partnerOnLivePairs
      .filter((r) => r.enc.tier === 'common')
      .map((r) => r.pairKey);
    // Neither corrode_moss (fallbackPartnerEntries) nor ember_candle (mirrored pair) may collide with elite or each other!
    expect(partnerOnCommonPairs.includes(partnerOnElitePair)).toBe(false);
    expect(new Set(partnerOnCommonPairs).size).toBe(partnerOnCommonPairs.length);
  });

  it('forwards dedupeFloorEncounters strictly when true in buildHubRunLoadout and validates save round-trip & tamper rejection', () => {
    const meta = createDefaultMetaProgress(CONTENT_PACK);

    const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK);
    expect('dedupeFloorEncounters' in defaultLoadout).toBe(false);

    const falseOpts: HubRunLoadoutOptions = { dedupeFloorEncounters: false };
    const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, falseOpts);
    expect('dedupeFloorEncounters' in falseLoadout).toBe(false);

    const trueOpts: HubRunLoadoutOptions = {
      maxFloors: 5,
      dedupeFloorEncounters: true,
      floorThemeMode: true,
    };
    const trueLoadout = buildHubRunLoadout(meta, CONTENT_PACK, trueOpts);
    expect(trueLoadout.dedupeFloorEncounters).toBe(true);
    expect(trueLoadout.floorThemeMode).toBe(true);

    const run = createRun(20261203, trueLoadout);
    expect(run.dedupeFloorEncounters).toBe(true);

    // Save / load round-trip on Floor 1 & Floor 2
    const storage = createMemoryStorage();
    const saveRes = saveRunState(run, storage, () => 1_700_000_000_000);
    expect(saveRes).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.dedupeFloorEncounters).toBe(true);
      expect(stateHash(loaded.data.state)).toBe(stateHash(run));
      const f2FromLoaded = descendOneFloor(loaded.data.state, CONTENT_PACK);
      expect(f2FromLoaded.dedupeFloorEncounters).toBe(true);
      const saveF2 = saveRunState(f2FromLoaded, storage, () => 1_700_000_000_100);
      expect(saveF2).toEqual({ ok: true });
      const loadedF2 = loadRunSave(storage);
      expect(loadedF2.status).toBe('ok');
      if (loadedF2.status === 'ok') {
        expect(loadedF2.data.state.dedupeFloorEncounters).toBe(true);
        expect(stateHash(loadedF2.data.state)).toBe(stateHash(f2FromLoaded));
      }
    }

    // Legacy run without dedupeFloorEncounters still saves & loads cleanly
    const legacyRun = createRun(20261203, defaultLoadout);
    expect(saveRunState(legacyRun, storage, () => 1_700_000_000_200)).toEqual({ ok: true });
    const loadedLegacy = loadRunSave(storage);
    expect(loadedLegacy.status).toBe('ok');
    if (loadedLegacy.status === 'ok') {
      expect('dedupeFloorEncounters' in loadedLegacy.data.state).toBe(false);
      expect(stateHash(loadedLegacy.data.state)).toBe(stateHash(legacyRun));
    }

    // Full combined-mode (all 6 opt-in modes) save/load round-trip across ALL 5 floors + mid-battle on deduped encounter
    const allModesLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
      maxFloors: 5,
      dedupeFloorEncounters: true,
      floorThemeMode: true,
      trapMode: true,
      vaultMode: true,
      sanctuaryMode: true,
      shrineChoiceMode: true,
    });
    let combinedRun = createRun(20261211, allModesLoadout);
    for (let floor = 1; floor <= 5; floor += 1) {
      const floorMem = createMemoryStorage();
      expect(saveRunState(combinedRun, floorMem, () => 1_700_000_000_210 + floor)).toEqual({ ok: true });
      const loadedFloor = loadRunSave(floorMem);
      expect(loadedFloor.status, `combined 6-mode explore F${String(floor)}`).toBe('ok');
      if (loadedFloor.status === 'ok') {
        expect(loadedFloor.data.state.dedupeFloorEncounters).toBe(true);
        expect(stateHash(loadedFloor.data.state)).toBe(stateHash(combinedRun));
      }
      // Also enter a live battle on a common encounter on this floor and round-trip mid-battle save
      const commonEnc = combinedRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common');
      expect(commonEnc).toBeDefined();
      const midBattle = stepIntoEncounter(combinedRun, commonEnc!, CONTENT_PACK);
      expect(midBattle.phase).toBe('battle');
      const battleMem = createMemoryStorage();
      expect(saveRunState(midBattle, battleMem, () => 1_700_000_000_250 + floor)).toEqual({ ok: true });
      const loadedBattle = loadRunSave(battleMem);
      expect(loadedBattle.status, `combined 6-mode mid-battle F${String(floor)}`).toBe('ok');
      if (loadedBattle.status === 'ok') {
        expect(loadedBattle.data.state.dedupeFloorEncounters).toBe(true);
        expect(stateHash(loadedBattle.data.state)).toBe(stateHash(midBattle));
      }
      if (floor < 5) {
        combinedRun = descendOneFloor(combinedRun, CONTENT_PACK);
      }
    }

    // Tampering dedupeFloorEncounters: deleting `true` or injecting `true` into legacy save without recomputing hash -> state_hash_mismatch
    const deleteTrueMem = createMemoryStorage();
    saveRunState(run, deleteTrueMem, () => 1_700_000_000_300);
    const rawTrueSaved = JSON.parse(deleteTrueMem.getItem(RUN_STORAGE_KEY)!) as {
      schemaVersion: number;
      savedAt: number;
      stateHash: string;
      state: Record<string, unknown>;
    };
    delete rawTrueSaved.state['dedupeFloorEncounters'];
    deleteTrueMem.setItem(RUN_STORAGE_KEY, JSON.stringify(rawTrueSaved));
    expect(loadRunSave(deleteTrueMem)).toEqual({
      status: 'corrupted',
      reason: 'state_hash_mismatch',
    });

    const injectTrueLegacyMem = createMemoryStorage();
    saveRunState(legacyRun, injectTrueLegacyMem, () => 1_700_000_000_310);
    const rawLegacySaved = JSON.parse(injectTrueLegacyMem.getItem(RUN_STORAGE_KEY)!) as {
      schemaVersion: number;
      savedAt: number;
      stateHash: string;
      state: Record<string, unknown>;
    };
    rawLegacySaved.state['dedupeFloorEncounters'] = true;
    injectTrueLegacyMem.setItem(RUN_STORAGE_KEY, JSON.stringify(rawLegacySaved));
    expect(loadRunSave(injectTrueLegacyMem)).toEqual({
      status: 'corrupted',
      reason: 'state_hash_mismatch',
    });

    // [P1] Anti-tamper: injecting non-canonical dedupeFloorEncounters: false into legacy OR dedupe saves
    // MUST be rejected (both with unchanged stateHash AND with recomputed matching stateHash!)
    const legacyFalseUnchangedMem = createMemoryStorage();
    saveRunState(legacyRun, legacyFalseUnchangedMem, () => 1_700_000_000_320);
    const rawLegacyFalse = JSON.parse(legacyFalseUnchangedMem.getItem(RUN_STORAGE_KEY)!) as {
      schemaVersion: number;
      savedAt: number;
      stateHash: string;
      state: Record<string, unknown>;
    };
    rawLegacyFalse.state['dedupeFloorEncounters'] = false;
    legacyFalseUnchangedMem.setItem(RUN_STORAGE_KEY, JSON.stringify(rawLegacyFalse));
    expect(loadRunSave(legacyFalseUnchangedMem)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const dedupeFalseUnchangedMem = createMemoryStorage();
    saveRunState(run, dedupeFalseUnchangedMem, () => 1_700_000_000_330);
    const rawDedupeFalse = JSON.parse(dedupeFalseUnchangedMem.getItem(RUN_STORAGE_KEY)!) as {
      schemaVersion: number;
      savedAt: number;
      stateHash: string;
      state: Record<string, unknown>;
    };
    rawDedupeFalse.state['dedupeFloorEncounters'] = false;
    dedupeFalseUnchangedMem.setItem(RUN_STORAGE_KEY, JSON.stringify(rawDedupeFalse));
    expect(loadRunSave(dedupeFalseUnchangedMem)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Tampered non-canonical / non-boolean values (even with recomputed matching stateHash!) MUST be rejected as invalid_run_fields
    const writeTampered = (tamperedState: unknown) => {
      const mem = createMemoryStorage();
      const payload = {
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1_700_000_000_400,
        stateHash: stateHash(tamperedState as RunState),
        state: tamperedState,
      };
      mem.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
      return loadRunSave(mem);
    };

    expect(
      writeTampered({ ...legacyRun, dedupeFloorEncounters: false }),
      'legacy run with forged dedupeFloorEncounters=false (recomputed hash)',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const badValues: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: 'boolean false', value: false },
      { label: 'string "yes"', value: 'yes' },
      { label: 'string "true"', value: 'true' },
      { label: 'number 1', value: 1 },
      { label: 'number 0', value: 0 },
      { label: 'null', value: null },
      { label: 'empty object', value: {} },
      { label: 'empty array', value: [] },
    ];
    for (const tc of badValues) {
      expect(
        writeTampered({ ...run, dedupeFloorEncounters: tc.value }),
        `tampered dedupeFloorEncounters=${tc.label}`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('contains zero forbidden originality terms across all touched files and preserves src/sim purity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const filesToScan = [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
      path.join(repoRoot, 'src', 'save', 'progression.ts'),
      path.join(repoRoot, 'src', 'save', 'storage.ts'),
      path.join(repoRoot, 'docs', 'API.md'),
      path.join(repoRoot, 'tests', 'dedupe-floor-encounters.test.ts'),
    ];
    for (const filePath of filesToScan) {
      const text = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(text), filePath).toBeNull();
    }

    for (const simFile of [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
    ]) {
      const text = fs.readFileSync(simFile, 'utf8');
      expect(text).not.toMatch(/\blocaleCompare\b/);
      expect(text).not.toMatch(/\bMath\.random\b/);
      expect(text).not.toMatch(/\bDate\.now\b/);
      expect(text).not.toMatch(/\.\.\/data\b/);
    }
  });
});
