import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { CODEX_DATASET } from '../src/data/index';
import * as simExports from '../src/sim/index';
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

const PREVIOUSLY_DEAD_ENCOUNTER_IDS = [
  'enc_f3_soot_brand',
  'enc_f4_locust_jade',
  'enc_f4_brand_knell',
  'enc_f23_drum_mirror',
  'enc_f23_loam_soot',
  'enc_f45_ruin_tide',
  'enc_f45_mercury_thorn',
] as const;

function unorderedPairKey(speciesIds: readonly string[]): string {
  return [...speciesIds].sort().join('|');
}

function descendOneFloor(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  const readyToDescend: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  return step(readyToDescend, { type: 'interact' }, content);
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
    'seal_jade',
    'corrode_soot',
    'ember_locust',
    'seal_brand',
    'echo_drum',
    'echo_knell',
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

interface FloorSimSummary {
  readonly globalPairCounts: Map<string, number>;
  readonly floorCommonPairCounts: Map<number, Map<string, number>>;
  readonly floorCommonTotals: Map<number, number>;
  readonly floorAllPairCounts: Map<number, Map<string, number>>;
}

function simulateLiveEncountersAcrossSeeds(seedStart: number, seedCount: number): FloorSimSummary {
  const globalPairCounts = new Map<string, number>();
  const floorCommonPairCounts = new Map<number, Map<string, number>>();
  const floorCommonTotals = new Map<number, number>();
  const floorAllPairCounts = new Map<number, Map<string, number>>();

  for (let floor = 1; floor <= 5; floor += 1) {
    floorCommonPairCounts.set(floor, new Map<string, number>());
    floorCommonTotals.set(floor, 0);
    floorAllPairCounts.set(floor, new Map<string, number>());
  }

  for (let i = 0; i < seedCount; i += 1) {
    const seed = seedStart + i;
    let floorState = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    for (let floor = 1; floor <= 5; floor += 1) {
      expect(floorState.floor).toBe(floor);
      const commonMap = floorCommonPairCounts.get(floor)!;
      const allMap = floorAllPairCounts.get(floor)!;

      for (const enc of floorState.dungeon.encounters) {
        if (enc.resolved) continue;
        const battleState = stepIntoEncounter(floorState, enc, CONTENT_PACK);
        const enemies = battleState.battle?.enemies ?? [];
        expect(enemies.length, `seed=${seed} F${floor} ${enc.id}`).toBeGreaterThanOrEqual(2);
        const pairKey = unorderedPairKey(enemies.map((enemy) => enemy.speciesId));

        globalPairCounts.set(pairKey, (globalPairCounts.get(pairKey) ?? 0) + 1);
        allMap.set(pairKey, (allMap.get(pairKey) ?? 0) + 1);
        if (enc.tier === 'common') {
          commonMap.set(pairKey, (commonMap.get(pairKey) ?? 0) + 1);
          floorCommonTotals.set(floor, (floorCommonTotals.get(floor) ?? 0) + 1);
        }
      }

      if (floor < 5) {
        floorState = descendOneFloor(floorState, CONTENT_PACK);
      }
    }
  }

  return {
    globalPairCounts,
    floorCommonPairCounts,
    floorCommonTotals,
    floorAllPairCounts,
  };
}

describe('R21 P1: Multi-floor encounter reachability & weighted selection parity', () => {
  const simSummary = simulateLiveEncountersAcrossSeeds(21001, 560);

  const pairKeyByEncounterId = new Map<string, string>();
  const encounterIdByPairKey = new Map<string, string>();
  for (const enc of CODEX_DATASET.encounters) {
    const pairKey = unorderedPairKey(enc.enemies.map((slot) => slot.speciesId));
    pairKeyByEncounterId.set(enc.id, pairKey);
    encounterIdByPairKey.set(pairKey, enc.id);
  }

  it('reaches ALL authored encounters (including all 7 previously-dead encounters) in live enterBattle across Floors 1-5', () => {
    expect(CODEX_DATASET.encounters.length).toBeGreaterThanOrEqual(80);
    expect(encounterIdByPairKey.size).toBe(CODEX_DATASET.encounters.length);

    const missingEncounters: string[] = [];
    for (const enc of CODEX_DATASET.encounters) {
      const pairKey = pairKeyByEncounterId.get(enc.id)!;
      const hits = simSummary.globalPairCounts.get(pairKey) ?? 0;
      if (hits === 0) {
        missingEncounters.push(enc.id);
      }
    }

    expect(
      missingEncounters,
      `Unreachable encounters in live enterBattle(): ${missingEncounters.join(', ')}`,
    ).toEqual([]);

    for (const deadId of PREVIOUSLY_DEAD_ENCOUNTER_IDS) {
      const pairKey = pairKeyByEncounterId.get(deadId)!;
      const hits = simSummary.globalPairCounts.get(pairKey) ?? 0;
      expect(hits, `Previously shadowed encounter ${deadId} (${pairKey}) must spawn live`).toBeGreaterThan(0);
    }
  });

  it('preserves authored live spawn-share weights on Floors 2-5 with zero 3.63x hijacking', () => {
    // Compute exact authored floor common weight shares from CONTENT_PACK.encounters
    const authoredFloorCommonShare = (floor: number, encounterId: string): number => {
      const active = CONTENT_PACK.encounters.filter(
        (e) => floor >= e.floorMin && floor <= e.floorMax && e.tier === 'common',
      );
      const totalWeight = active.reduce((sum, e) => sum + e.weight, 0);
      const encWeight = active
        .filter((e) => e.encounterId === encounterId)
        .reduce((sum, e) => sum + e.weight, 0);
      return totalWeight > 0 ? encWeight / totalWeight : 0;
    };

    const observedFloorCommonShare = (floor: number, encounterId: string): number => {
      const pairKey = pairKeyByEncounterId.get(encounterId)!;
      const hits = simSummary.floorCommonPairCounts.get(floor)?.get(pairKey) ?? 0;
      const total = simSummary.floorCommonTotals.get(floor) ?? 0;
      return total > 0 ? hits / total : 0;
    };

    const datasetFloorCommonShare = (floor: number, encounterId: string): number => {
      const active = CODEX_DATASET.encounters.filter(
        (e) => floor >= e.floorMin && floor <= e.floorMax && e.kind === 'normal',
      );
      const totalWeight = active.reduce((sum, e) => sum + e.weight, 0);
      const encWeight = active
        .filter((e) => e.id === encounterId)
        .reduce((sum, e) => sum + e.weight, 0);
      return totalWeight > 0 ? encWeight / totalWeight : 0;
    };

    // F4 enc_f34_jade_soot: previously hijacked to ~9.4% (3.63x!)
    const f4JadeSootAuthored = authoredFloorCommonShare(4, 'enc_f34_jade_soot');
    const f4JadeSootLive = observedFloorCommonShare(4, 'enc_f34_jade_soot');
    expect(f4JadeSootAuthored).toBeCloseTo(datasetFloorCommonShare(4, 'enc_f34_jade_soot'), 6);
    expect(f4JadeSootLive).toBeGreaterThan(f4JadeSootAuthored * 0.45);
    expect(f4JadeSootLive).toBeLessThan(f4JadeSootAuthored * 1.75);

    // F3 enc_f34_brand_drum: previously hijacked to ~7.1% (3.00x!)
    const f3BrandDrumAuthored = authoredFloorCommonShare(3, 'enc_f34_brand_drum');
    const f3BrandDrumLive = observedFloorCommonShare(3, 'enc_f34_brand_drum');
    expect(f3BrandDrumAuthored).toBeCloseTo(datasetFloorCommonShare(3, 'enc_f34_brand_drum'), 6);
    expect(f3BrandDrumLive).toBeGreaterThan(f3BrandDrumAuthored * 0.45);
    expect(f3BrandDrumLive).toBeLessThan(f3BrandDrumAuthored * 1.75);

    // Recovered F3 enc_f3_soot_brand (was 0.0%)
    const f3SootBrandAuthored = authoredFloorCommonShare(3, 'enc_f3_soot_brand');
    const f3SootBrandLive = observedFloorCommonShare(3, 'enc_f3_soot_brand');
    expect(f3SootBrandAuthored).toBeCloseTo(datasetFloorCommonShare(3, 'enc_f3_soot_brand'), 6);
    expect(f3SootBrandLive).toBeGreaterThan(f3SootBrandAuthored * 0.6);
    expect(f3SootBrandLive).toBeLessThan(f3SootBrandAuthored * 1.45);

    // Recovered F4 enc_f4_locust_jade (was 0.0%)
    const f4LocustJadeAuthored = authoredFloorCommonShare(4, 'enc_f4_locust_jade');
    const f4LocustJadeLive = observedFloorCommonShare(4, 'enc_f4_locust_jade');
    expect(f4LocustJadeAuthored).toBeCloseTo(datasetFloorCommonShare(4, 'enc_f4_locust_jade'), 6);
    expect(f4LocustJadeLive).toBeGreaterThan(f4LocustJadeAuthored * 0.65);
    expect(f4LocustJadeLive).toBeLessThan(f4LocustJadeAuthored * 1.4);

    // Recovered F4 enc_f4_brand_knell (was 0.0%)
    const f4BrandKnellAuthored = authoredFloorCommonShare(4, 'enc_f4_brand_knell');
    const f4BrandKnellLive = observedFloorCommonShare(4, 'enc_f4_brand_knell');
    expect(f4BrandKnellAuthored).toBeCloseTo(datasetFloorCommonShare(4, 'enc_f4_brand_knell'), 6);
    expect(f4BrandKnellLive).toBeGreaterThan(f4BrandKnellAuthored * 0.45);
    expect(f4BrandKnellLive).toBeLessThan(f4BrandKnellAuthored * 1.75);

    // Global anti-hijacking invariant across ALL Floors 2-5 common encounters:
    // Every active common encounter must spawn with empirical/authored ratio in [0.40, 1.90]
    for (const floor of [2, 3, 4, 5] as const) {
      const activeIds = new Set(
        CONTENT_PACK.encounters
          .filter((e) => floor >= e.floorMin && floor <= e.floorMax && e.tier === 'common')
          .map((e) => e.encounterId!)
          .filter((id) => id !== undefined),
      );
      for (const encId of activeIds) {
        const authored = authoredFloorCommonShare(floor, encId);
        const live = observedFloorCommonShare(floor, encId);
        const ratio = live / authored;
        expect(
          ratio,
          `F${floor} ${encId}: live ${(live * 100).toFixed(2)}% vs authored ${(authored * 100).toFixed(2)}% (ratio=${ratio.toFixed(2)}x)`,
        ).toBeGreaterThan(0.4);
        expect(
          ratio,
          `F${floor} ${encId}: live ${(live * 100).toFixed(2)}% vs authored ${(authored * 100).toFixed(2)}% (ratio=${ratio.toFixed(2)}x)`,
        ).toBeLessThan(1.9);
      }
    }
  });

  it('maintains strict determinism, encounter-entry order invariance, and exact runtime export surface', () => {
    expect(Object.keys(simExports).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Replay bit-identical determinism on Floors 3 & 4 (multi-match floors)
    const runReplay = (seed: number): { readonly hashes: string[]; readonly pairs: string[] } => {
      let floorState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      floorState = descendOneFloor(floorState, CONTENT_PACK);
      floorState = descendOneFloor(floorState, CONTENT_PACK); // Floor 3
      const hashes: string[] = [];
      const pairs: string[] = [];
      for (const floor of [3, 4] as const) {
        for (const enc of floorState.dungeon.encounters) {
          if (enc.resolved) continue;
          const battle = stepIntoEncounter(floorState, enc, CONTENT_PACK);
          hashes.push(stateHash(battle));
          pairs.push(battle.battle!.enemies.map((e) => `${e.speciesId}:${e.row}:${String(e.powerScaleBp)}`).join(','));
        }
        if (floor === 3) {
          floorState = descendOneFloor(floorState, CONTENT_PACK);
        }
      }
      return { hashes, pairs };
    };

    const replayA = runReplay(21042);
    const replayB = runReplay(21042);
    expect(replayA).toEqual(replayB);

    // Order invariance: consuming extra RNG ticks/waits or entering encounters in reverse order
    // MUST NOT alter the resolved enemy species/rows/stats for a target multi-match encounter!
    let floor4 = createRun(21042, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    floor4 = descendOneFloor(floor4, CONTENT_PACK);
    floor4 = descendOneFloor(floor4, CONTENT_PACK);
    floor4 = descendOneFloor(floor4, CONTENT_PACK); // Floor 4
    expect(floor4.floor).toBe(4);

    const unresolvedCommons = floor4.dungeon.encounters.filter(
      (e) => !e.resolved && e.tier === 'common',
    );
    expect(unresolvedCommons.length).toBeGreaterThanOrEqual(2);

    const targetEnc = unresolvedCommons[unresolvedCommons.length - 1]!;
    const directBattle = stepIntoEncounter(floor4, targetEnc, CONTENT_PACK);

    // Simulate entering after taking several wait steps (advancing tick + potentially rngState/ai)
    let delayedFloor4 = floor4;
    for (let w = 0; w < 5; w += 1) {
      const next = step(delayedFloor4, { type: 'wait' }, CONTENT_PACK);
      if (next.phase === 'explore') {
        delayedFloor4 = next;
      }
    }
    const targetAfterWait = delayedFloor4.dungeon.encounters.find((e) => e.id === targetEnc.id)!;
    const delayedBattle = stepIntoEncounter(delayedFloor4, targetAfterWait, CONTENT_PACK);

    const signature = (s: RunState): string =>
      (s.battle?.enemies ?? [])
        .map(
          (e) =>
            `${e.speciesId}|${e.row}|${String(e.maxHp)}|${String(e.atk)}|${String(e.def)}|${String(e.spd)}|${String(e.shield)}|${String(e.powerScaleBp)}`,
        )
        .join(';');

    expect(signature(delayedBattle)).toBe(signature(directBattle));
  });

  it('guarantees lead overworld species alignment at enemies[0] (front) and preserves F1/F3-boss/F5-boss parity', () => {
    for (const seed of [42, 101, 20261128, 21007, 21019] as const) {
      let floorState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });

      for (let floor = 1; floor <= 5; floor += 1) {
        for (const enc of floorState.dungeon.encounters) {
          if (enc.resolved) continue;
          const battleState = stepIntoEncounter(floorState, enc, CONTENT_PACK);
          const enemies = battleState.battle?.enemies ?? [];
          expect(enemies.length).toBeGreaterThanOrEqual(1);
          expect(enemies[0]?.speciesId, `seed=${seed} F${floor} ${enc.id} lead`).toBe(enc.speciesId);
          expect(enemies[0]?.row, `seed=${seed} F${floor} ${enc.id} front`).toBe('front');
          for (let idx = 1; idx < enemies.length; idx += 1) {
            expect(enemies[idx]?.row, `seed=${seed} F${floor} ${enc.id} back[${idx}]`).toBe('back');
          }
        }

        // Director sign-off (2026-12-01): Relaxed from a hardcoded `seal_edict`/`ember_brazier` F5 pin
        // so `mon-content` and `mon-boss` can add explicit Floor 5 `tier: 'boss'` (kind: 'boss')
        // encounters. Retains strict F5 Boss pool membership, frontline/backline alignment, and scaling
        // invariants, while preserving the exact `seal_edict` shield pin when running elite-fallback data.
        if (seed === 42 && floor === 5) {
          const bossNode = floorState.dungeon.encounters.find((e) => e.tier === 'boss');
          expect(bossNode).toBeDefined();
          const explicitF5Bosses = CONTENT_PACK.encounters.filter(
            (e) => e.floorMin <= 5 && e.floorMax >= 5 && e.tier === 'boss' && e.weight > 0,
          );
          const f5Pool =
            explicitF5Bosses.length > 0
              ? explicitF5Bosses
              : CONTENT_PACK.encounters.filter(
                  (e) => e.floorMin <= 5 && e.floorMax >= 5 && e.tier === 'elite' && e.weight > 0,
                );
          expect(f5Pool.some((e) => e.speciesId === bossNode!.speciesId)).toBe(true);

          const bossBattle = stepIntoEncounter(floorState, bossNode!, CONTENT_PACK);
          expect(bossBattle.battle?.enemies[0]?.speciesId).toBe(bossNode!.speciesId);
          expect(bossBattle.battle?.enemies[0]?.row).toBe('front');
          expect(bossBattle.battle?.enemies[0]?.powerScaleBp).toBeGreaterThanOrEqual(5900);
          if ((bossBattle.battle?.enemies.length ?? 0) >= 2) {
            expect(bossBattle.battle?.enemies[1]?.row).toBe('back');
            expect(bossBattle.battle?.enemies[1]?.powerScaleBp).toBeGreaterThanOrEqual(5000);
          }
          if (explicitF5Bosses.length === 0) {
            // R65: Registered 5F Boss archetype (`f5_warden_brazier`) canonicalizes `seal_edict` -> `ember_brazier`
            // so `ember_brazier` stays in front (`enemies[0]`) with full boss scaling & active 3-phase `bossState`.
            expect(bossNode?.speciesId).toBe('ember_brazier');
            expect(bossBattle.battle?.enemies[0]?.speciesId).toBe('ember_brazier');
            expect(bossBattle.battle?.enemies[0]?.powerScaleBp).toBe(6100);
            expect(bossBattle.battle?.enemies[1]?.speciesId).toBe('seal_edict');
            expect(bossBattle.battle?.enemies[1]?.powerScaleBp).toBe(5200);
            expect(bossBattle.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
          }
        }

        if (floor < 5) {
          floorState = descendOneFloor(floorState, CONTENT_PACK);
        }
      }
    }
  });

  it('handles synthetic duplicate weights (extreme/fractional/zero/negative/NaN) and partnerSpeciesId fallback cleanly', () => {
    // 1. Extreme, fractional, and invalid weights with duplicate (floor=1, tier='common', speciesId='seal_jade')
    const slotPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 0,
        encounterId: 'syn_zero',
        enemySlots: [
          { speciesId: 'seal_jade', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'echo_knell', row: 'back', levelScaleBp: 4300 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: -25,
        encounterId: 'syn_neg',
        enemySlots: [
          { speciesId: 'seal_jade', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'seal_brand', row: 'back', levelScaleBp: 4300 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: Number.NaN,
        encounterId: 'syn_nan',
        enemySlots: [
          { speciesId: 'seal_jade', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'echo_eave', row: 'back', levelScaleBp: 4300 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: Number.POSITIVE_INFINITY,
        encounterId: 'syn_inf',
        enemySlots: [
          { speciesId: 'seal_jade', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'corrode_moss', row: 'back', levelScaleBp: 4300 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 999999, // clamped to MAX_ENCOUNTER_ENTRY_WEIGHT (200)
        encounterId: 'syn_clamped_high',
        enemySlots: [
          { speciesId: 'ember_locust', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'seal_jade', row: 'back', levelScaleBp: 4300 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 200, // equal to clamped 999999 -> 50/50 split!
        encounterId: 'syn_equal_high',
        enemySlots: [
          { speciesId: 'seal_jade', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'corrode_soot', row: 'back', levelScaleBp: 4300 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 0.4, // fractional positive -> clamped to 1 (matching buildDungeonConfig)
        encounterId: 'syn_fractional',
        enemySlots: [
          { speciesId: 'seal_jade', row: 'front', levelScaleBp: 5000 },
          { speciesId: 'echo_drum', row: 'back', levelScaleBp: 4300 },
        ],
      },
    ]);

    const partnerCounts = new Map<string, number>();
    for (let s = 1; s <= 120; s += 1) {
      const run = createRun(50000 + s, {
        starterParty: DEFAULT_STARTERS,
        content: slotPack,
        maxFloors: 1,
      });
      for (const enc of run.dungeon.encounters) {
        if (enc.resolved || enc.tier !== 'common') continue;
        const battle = stepIntoEncounter(run, enc, slotPack);
        const enemies = battle.battle!.enemies;
        expect(enemies[0]?.speciesId).toBe('seal_jade');
        expect(enemies[0]?.row).toBe('front');
        const partner = enemies[1]?.speciesId ?? 'none';
        partnerCounts.set(partner, (partnerCounts.get(partner) ?? 0) + 1);
      }
    }

    // Invalid weight entries (0, -25, NaN, Infinity) MUST have 0 spawns
    expect(partnerCounts.get('echo_knell') ?? 0).toBe(0);
    expect(partnerCounts.get('seal_brand') ?? 0).toBe(0);
    expect(partnerCounts.get('echo_eave') ?? 0).toBe(0);
    expect(partnerCounts.get('corrode_moss') ?? 0).toBe(0);

    // 999999 (clamped to 200) vs 200 MUST split near 50/50 (not 999999:200!)
    const locustHits = partnerCounts.get('ember_locust') ?? 0;
    const sootHits = partnerCounts.get('corrode_soot') ?? 0;
    expect(locustHits).toBeGreaterThan(100);
    expect(sootHits).toBeGreaterThan(100);
    const ratio = locustHits / sootHits;
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.4);

    // 2. Legacy partnerSpeciesId fallback (no enemySlots) with duplicate (floor, tier, speciesId)
    const legacyPartnerPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 0,
        partnerSpeciesId: 'echo_knell',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 30,
        partnerSpeciesId: 'corrode_soot',
      },
      {
        floorMin: 1,
        floorMax: 1,
        speciesId: 'seal_jade',
        tier: 'common',
        weight: 30,
        partnerSpeciesId: 'ember_locust',
      },
    ]);

    const legacyCounts = new Map<string, number>();
    for (let s = 1; s <= 80; s += 1) {
      const run = createRun(60000 + s, {
        starterParty: DEFAULT_STARTERS,
        content: legacyPartnerPack,
        maxFloors: 1,
      });
      for (const enc of run.dungeon.encounters) {
        if (enc.resolved || enc.tier !== 'common') continue;
        const battle = stepIntoEncounter(run, enc, legacyPartnerPack);
        const enemies = battle.battle!.enemies;
        expect(enemies[0]?.speciesId).toBe('seal_jade');
        const partner = enemies[1]?.speciesId ?? 'none';
        legacyCounts.set(partner, (legacyCounts.get(partner) ?? 0) + 1);
      }
    }

    expect(legacyCounts.get('echo_knell') ?? 0).toBe(0);
    expect(legacyCounts.get('corrode_soot') ?? 0).toBeGreaterThan(50);
    expect(legacyCounts.get('ember_locust') ?? 0).toBeGreaterThan(50);
  });
});
