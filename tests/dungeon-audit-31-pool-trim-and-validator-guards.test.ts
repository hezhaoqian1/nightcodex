import { describe, expect, it } from 'vitest';
import {
  generateDungeonFloor,
  isWalkable,
  tileAt,
  validateDungeonBatch,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function makeRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function asFloor(value: unknown): DungeonFloor {
  return value as unknown as DungeonFloor;
}

function asConfig(value: unknown): DungeonConfig {
  return value as unknown as DungeonConfig;
}

function asSeeds(value: unknown): readonly number[] {
  return value as unknown as readonly number[];
}

function asGenerator(
  value: unknown,
): (seed: number, index: number) => DungeonFloor {
  return value as unknown as (seed: number, index: number) => DungeonFloor;
}

describe('R31 [WORLD-AUD-31.1] generateDungeonFloor species pool trimming & Array.isArray guards', () => {
  it('trims untrimmed speciesPool entries so generated floors pass validateDungeonFloor', () => {
    const rawPool = Object.freeze([' ember_hound ', '\tshade_moth\n', '   ', '']);
    const floor = generateDungeonFloor(makeRng(101), {
      floorIndex: 1,
      speciesPool: rawPool,
    });

    expect(floor.encounters.length).toBeGreaterThan(0);
    for (const enc of floor.encounters) {
      expect(['ember_hound', 'shade_moth']).toContain(enc.speciesId);
      expect(enc.speciesId).toBe(enc.speciesId.trim());
    }

    const validation = validateDungeonFloor(floor);
    expect(validation.ok, validation.errors.join('; ')).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(rawPool).toEqual([' ember_hound ', '\tshade_moth\n', '   ', '']);
  });

  it('trims untrimmed eliteSpeciesPool and bossSpeciesId on floors with elite and boss encounters', () => {
    // Floor 3 with includeVault + includeEliteTrial spawns common, elite, and boss encounters.
    let foundElite = false;
    let foundBoss = false;

    for (let seed = 1; seed <= 20; seed++) {
      const floor = generateDungeonFloor(makeRng(seed * 97 + 13), {
        floorIndex: 3,
        isBossFloor: true,
        useFloorProfile: true,
        includeVault: true,
        includeEliteTrial: true,
        speciesPool: ['  ember_hound  '],
        eliteSpeciesPool: ['\t iron_golem \n', '   '],
        bossSpeciesId: '  ashen_warden  ',
      });

      const validation = validateDungeonFloor(floor, { requireBossHall: true });
      expect(validation.ok, `seed=${seed}: ${validation.errors.join('; ')}`).toBe(true);
      expect(validation.errors).toEqual([]);

      for (const enc of floor.encounters) {
        expect(enc.speciesId).toBe(enc.speciesId.trim());
        if (enc.tier === 'common') {
          expect(enc.speciesId).toBe('ember_hound');
        } else if (enc.tier === 'elite') {
          expect(enc.speciesId).toBe('iron_golem');
          foundElite = true;
        } else if (enc.tier === 'boss') {
          expect(enc.speciesId).toBe('ashen_warden');
          foundBoss = true;
        }
      }
    }

    expect(foundElite).toBe(true);
    expect(foundBoss).toBe(true);
  });

  it('falls back safely when speciesPool or eliteSpeciesPool is a non-array truthy value or whitespace-only', () => {
    const malformedPools: readonly unknown[] = [
      'ember_hound',
      42,
      true,
      {},
      { filter: 123 },
      { 0: 'ember_hound', length: 1 },
      ['   ', '\t\n', 123, null, undefined],
    ];

    for (let i = 0; i < malformedPools.length; i++) {
      const badPool = malformedPools[i];
      const floor = generateDungeonFloor(
        makeRng(500 + i),
        asConfig({
          floorIndex: 3,
          isBossFloor: true,
          includeVault: true,
          speciesPool: badPool,
          eliteSpeciesPool: badPool,
          bossSpeciesId: '   ',
        }),
      );

      expect(floor.encounters.length).toBeGreaterThan(0);
      const boss = floor.encounters.find((e) => e.tier === 'boss');
      expect(boss?.speciesId).toBe('boss_ruin_warden');

      const validation = validateDungeonFloor(floor);
      expect(validation.ok, `case=${i}: ${validation.errors.join('; ')}`).toBe(true);
    }
  });

  it('produces bit-identical floors and post-call RNG cursor for clean vs whitespace-padded identical pools', () => {
    const rngClean = makeRng(2026);
    const floorClean = generateDungeonFloor(rngClean, {
      floorIndex: 3,
      isBossFloor: true,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
      includeSecretRoom: true,
      speciesPool: ['ember_hound', 'shade_moth'],
      eliteSpeciesPool: ['iron_golem', 'thorn_stalker'],
      bossSpeciesId: 'ashen_warden',
    });
    const postClean = [rngClean.nextInt(0, 1_000_000), rngClean.nextFloat()];

    const rngPadded = makeRng(2026);
    const floorPadded = generateDungeonFloor(rngPadded, {
      floorIndex: 3,
      isBossFloor: true,
      useFloorProfile: true,
      includeSanctuary: true,
      includeVault: true,
      includeAltar: true,
      includeEliteTrial: true,
      includeTraps: true,
      includeSecretRoom: true,
      speciesPool: [' ember_hound ', '\tshade_moth\n'],
      eliteSpeciesPool: ['  iron_golem', 'thorn_stalker  '],
      bossSpeciesId: '  ashen_warden\t',
    });
    const postPadded = [rngPadded.nextInt(0, 1_000_000), rngPadded.nextFloat()];

    expect(floorPadded).toEqual(floorClean);
    expect(postPadded).toEqual(postClean);
    expect(validateDungeonFloor(floorPadded).ok).toBe(true);
  });
});

describe('R31 [WORLD-AUD-31.2] validator, batch, and tileAt/isWalkable malformed-input guards', () => {
  it('validateDungeonFloor rejects nullish, primitive, array, and function floors without throwing', () => {
    const expectedEmptyMetrics = {
      roomCount: 0,
      roomKindCounts: {
        spawn: 0,
        normal: 0,
        shrine: 0,
        stairs: 0,
        vault: 0,
        altar: 0,
        elite: 0,
      },
      walkableTiles: 0,
      stairsDistance: -1,
      encounterCount: 0,
      shrineCount: 0,
      sanctuaryCount: 0,
      vaultCount: 0,
      altarCount: 0,
      eliteTrialCount: 0,
      trapCount: 0,
      secretRoomCount: 0,
      hasDetourLoop: false,
      stairsRoomWidth: 0,
      stairsRoomHeight: 0,
      stairsRoomPillarCount: 0,
      meanRoomAspectRatio: 0,
      corridorEncounterCount: 0,
    };

    const invalidInputs: readonly unknown[] = [
      null,
      undefined,
      0,
      42,
      'floor',
      true,
      false,
      [],
      [1, 2, 3],
      () => ({}),
    ];

    for (const input of invalidInputs) {
      const res = validateDungeonFloor(asFloor(input));
      expect(res.ok).toBe(false);
      expect(res.errors).toEqual(['Floor must be a plain object']);
      expect(res.metrics).toEqual(expectedEmptyMetrics);
    }

    // Purity check: returned metrics object must be fresh per call (no shared mutable state)
    const first = validateDungeonFloor(asFloor(null));
    const second = validateDungeonFloor(asFloor(undefined));
    expect(first.metrics).not.toBe(second.metrics);
    expect(first.metrics.roomKindCounts).not.toBe(second.metrics.roomKindCounts);
  });

  it('validateDungeonBatch handles generators returning null/non-objects without throwing and preserves valid floorIndex', () => {
    const nullReport = validateDungeonBatch([10, 20, 30], () => asFloor(null));
    expect(nullReport.totalSeeds).toBe(3);
    expect(nullReport.passedSeeds).toBe(0);
    expect(nullReport.failedSeeds).toBe(3);
    expect(nullReport.passedSeeds + nullReport.failedSeeds).toBe(nullReport.totalSeeds);
    expect(nullReport.firstFailures).toEqual([
      { seed: 10, floorIndex: 0, errors: ['Floor must be a plain object'] },
      { seed: 20, floorIndex: 0, errors: ['Floor must be a plain object'] },
      { seed: 30, floorIndex: 0, errors: ['Floor must be a plain object'] },
    ]);
    expect(nullReport.detourLoopRatePct).toBe(0);

    const mixedOutputs: readonly unknown[] = [
      undefined,
      42,
      [],
      { floorIndex: 'not-a-number' },
      { floorIndex: Number.NaN },
      { floorIndex: 4 },
    ];
    const mixedReport = validateDungeonBatch([1, 2, 3, 4, 5, 6], (_seed, idx) =>
      asFloor(mixedOutputs[idx]),
    );
    expect(mixedReport.totalSeeds).toBe(6);
    expect(mixedReport.passedSeeds).toBe(0);
    expect(mixedReport.failedSeeds).toBe(6);
    expect(mixedReport.passedSeeds + mixedReport.failedSeeds).toBe(mixedReport.totalSeeds);
    expect(mixedReport.firstFailures.map((f) => f.floorIndex)).toEqual([
      0, 0, 0, 0, 0, 4,
    ]);
  });

  it('validateDungeonBatch handles sparse seeds arrays cleanly so passedSeeds + failedSeeds === totalSeeds and detourLoopRatePct uses evaluated count', () => {
    // Pick two deterministic seeds verified to have detour loops so the rate assertion is non-vacuous.
    const detourSeeds: number[] = [];
    for (let s = 1; s <= 100 && detourSeeds.length < 2; s++) {
      const f = generateDungeonFloor(makeRng(s * 7919 + 17), { floorIndex: 1 });
      const res = validateDungeonFloor(f);
      if (res.ok && res.metrics.hasDetourLoop) {
        detourSeeds.push(s * 7919 + 17);
      }
    }
    expect(detourSeeds.length).toBe(2);
    const seedA = detourSeeds[0] ?? 7936;
    const seedB = detourSeeds[1] ?? 15855;

    // Sparse array with a real hole at index 1: [seedA, <empty>, seedB]
    const sparseSeeds: number[] = [];
    sparseSeeds[0] = seedA;
    sparseSeeds[2] = seedB;
    expect(sparseSeeds.length).toBe(3);

    const sparseReport = validateDungeonBatch(sparseSeeds, (seed) =>
      generateDungeonFloor(makeRng(seed), { floorIndex: 1 }),
    );
    expect(sparseReport.totalSeeds).toBe(2);
    expect(sparseReport.passedSeeds).toBe(2);
    expect(sparseReport.failedSeeds).toBe(0);
    expect(sparseReport.passedSeeds + sparseReport.failedSeeds).toBe(
      sparseReport.totalSeeds,
    );
    expect(sparseReport.floorsWithDetourLoop).toBe(2);
    expect(sparseReport.detourLoopRatePct).toBe(100);

    // All-sparse array must return 0 evaluated seeds and 0% detour rate
    const allHoles = new Array<number>(4);
    const holesReport = validateDungeonBatch(allHoles, (seed) =>
      generateDungeonFloor(makeRng(seed), { floorIndex: 1 }),
    );
    expect(holesReport.totalSeeds).toBe(0);
    expect(holesReport.passedSeeds).toBe(0);
    expect(holesReport.failedSeeds).toBe(0);
    expect(holesReport.passedSeeds + holesReport.failedSeeds).toBe(
      holesReport.totalSeeds,
    );
    expect(holesReport.detourLoopRatePct).toBe(0);
  });

  it('validateDungeonBatch handles non-array seeds and malformed generateForSeed without throwing', () => {
    const emptyRange = { min: 0, max: 0, avg: 0 };
    const badSeedsInputs: readonly unknown[] = [
      null,
      undefined,
      42,
      '123',
      { length: 3, 0: 1, 1: 2, 2: 3 },
    ];

    for (const badSeeds of badSeedsInputs) {
      const report = validateDungeonBatch(asSeeds(badSeeds), (seed) =>
        generateDungeonFloor(makeRng(seed), { floorIndex: 1 }),
      );
      expect(report.totalSeeds).toBe(0);
      expect(report.passedSeeds).toBe(0);
      expect(report.failedSeeds).toBe(0);
      expect(report.firstFailures).toEqual([]);
      expect(report.roomCount).toEqual(emptyRange);
      expect(report.stairsDistance).toEqual(emptyRange);
      expect(report.floorsWithDetourLoop).toBe(0);
      expect(report.detourLoopRatePct).toBe(0);
    }

    const badGenerators: readonly unknown[] = [null, undefined, 42, 'fn', {}];
    for (const badGen of badGenerators) {
      const report = validateDungeonBatch([1, 2, 3], asGenerator(badGen));
      expect(report.passedSeeds).toBe(0);
      expect(report.passedSeeds + report.failedSeeds).toBe(report.totalSeeds);
      expect(report.totalSeeds).toBe(0);
      expect(report.detourLoopRatePct).toBe(0);
    }
  });

  it('tileAt and isWalkable safely return wall/false on nullish, non-object, and malformed-tiles floors', () => {
    const badFloors: readonly unknown[] = [
      null,
      undefined,
      0,
      42,
      'floor',
      true,
      [],
      {},
      { width: 5, height: 5 },
      { width: 5, height: 5, tiles: null },
      { width: 5, height: 5, tiles: undefined },
      { width: 5, height: 5, tiles: '.........................' },
      { width: 5, height: 5, tiles: { length: 25, 6: 'floor' } },
      { width: -5, height: 5, tiles: [] },
      { width: 5, height: 5.5, tiles: new Array(25).fill('floor') },
    ];

    for (const badFloor of badFloors) {
      expect(tileAt(asFloor(badFloor), 1, 1)).toBe('wall');
      expect(isWalkable(asFloor(badFloor), 1, 1)).toBe(false);
      expect(tileAt(asFloor(badFloor), 0, 0)).toBe('wall');
      expect(isWalkable(asFloor(badFloor), 0, 0)).toBe(false);
    }

    // Positive baseline: valid generated floor still works normally
    const validFloor = generateDungeonFloor(makeRng(77), { floorIndex: 1 });
    expect(tileAt(validFloor, validFloor.playerPos.x, validFloor.playerPos.y)).toBe('floor');
    expect(isWalkable(validFloor, validFloor.playerPos.x, validFloor.playerPos.y)).toBe(true);
    expect(tileAt(validFloor, validFloor.stairsPos.x, validFloor.stairsPos.y)).toBe('stairs_down');
    expect(isWalkable(validFloor, validFloor.stairsPos.x, validFloor.stairsPos.y)).toBe(true);
    expect(tileAt(validFloor, 0, 0)).toBe('wall');
    expect(isWalkable(validFloor, 0, 0)).toBe(false);
  });
});
