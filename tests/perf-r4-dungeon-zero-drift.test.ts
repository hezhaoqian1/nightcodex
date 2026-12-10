import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  generateDungeonFloor,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonRng,
} from '../src/sim/dungeon';
import { createRun, stateHash, step, type Direction } from '../src/sim/index';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function makeConstRng(val: number): DungeonRng {
  return {
    nextFloat: () => val,
    nextInt: (min: number, max: number) =>
      val <= 0 ? min : val >= 1 ? max : Math.floor(min + val * (max - min + 1)),
  };
}

interface GoldenCase {
  readonly id: string;
  readonly makeRng: () => DungeonRng;
  readonly config: DungeonConfig;
}

function digestCases(cases: readonly GoldenCase[]): string {
  const hasher = createHash('sha256');
  for (const c of cases) {
    const rng = c.makeRng();
    const floor = generateDungeonFloor(rng, c.config);
    const postRng = [rng.nextInt(0, 1_000_000), rng.nextFloat()];
    hasher.update(c.id);
    hasher.update(':');
    hasher.update(JSON.stringify({ floor, postRng }));
    hasher.update('\n');
  }
  return hasher.digest('hex');
}

describe('R4 Dungeon Generator Zero-Drift Performance Optimization', () => {
  it('matches pre-optimization HEAD bit-for-bit across 305 diverse floors (JSON + post-call RNG cursor)', () => {
    // Bucket A: 100 standard 44x28 all-6-features profiled floors (F1..F5 x 20 seeds)
    const stdProfiledCases: GoldenCase[] = [];
    for (let f = 1; f <= 5; f++) {
      for (let s = 1; s <= 20; s++) {
        const seed = s * 7919 + f * 31 + 17;
        stdProfiledCases.push({
          id: `44x28_prof_F${f}_s${seed}`,
          makeRng: () => createRngCursor(createRngState(seed)),
          config: { width: 44, height: 28, floorIndex: f, useFloorProfile: true, ...ALL_SIX_FLAGS },
        });
      }
    }
    expect(digestCases(stdProfiledCases)).toBe(
      'fb6e9ff9ce47354305ecc24861e809c18d5eeb6774d2444d5ac68240fb70c6da',
    );

    // Bucket B: 50 standard 44x28 all-6-features legacy floors (F1..F5 x 10 seeds)
    const stdLegacyCases: GoldenCase[] = [];
    for (let f = 1; f <= 5; f++) {
      for (let s = 1; s <= 10; s++) {
        const seed = s * 1009 + f * 13 + 7;
        stdLegacyCases.push({
          id: `44x28_leg_F${f}_s${seed}`,
          makeRng: () => createRngCursor(createRngState(seed)),
          config: { width: 44, height: 28, floorIndex: f, useFloorProfile: false, ...ALL_SIX_FLAGS },
        });
      }
    }
    expect(digestCases(stdLegacyCases)).toBe(
      '3cc3edf531253199d8eb997efe35b4bf583269ed5a92c8af112fcbe73253b908',
    );

    // Bucket C: 50 compact 28x20 all-6-features profiled floors (F1..F5 x 10 seeds, incl. F5 s=95)
    const compact28x20Cases: GoldenCase[] = [];
    for (let f = 1; f <= 5; f++) {
      for (let s = 1; s <= 10; s++) {
        const seed = s === 10 && f === 5 ? 95 : s * 37 + f;
        compact28x20Cases.push({
          id: `28x20_prof_F${f}_s${seed}`,
          makeRng: () => createRngCursor(createRngState(seed)),
          config: { width: 28, height: 20, floorIndex: f, useFloorProfile: true, ...ALL_SIX_FLAGS },
        });
      }
    }
    // Commit 115 [P1-3] fixed 28x20_prof_F5_s95 (enc-5-3 chase spike 9->33 eliminated; all other 326/327 cases 100% bit-identical).
    expect(digestCases(compact28x20Cases)).toBe(
      '61aee35ec82a441e6d59778c7d701281f00a222c3db2fee87b114224bef2ae85',
    );

    // Bucket D: 60 compact profiled floors (18x14, 44x14, 18x28, 24x18 x F1..F5 x 3 seeds; Audit D-2)
    const compactProfiledCases: GoldenCase[] = [];
    const compactDims: readonly (readonly [number, number])[] = [
      [18, 14],
      [44, 14],
      [18, 28],
      [24, 18],
    ];
    for (const [w, h] of compactDims) {
      for (let f = 1; f <= 5; f++) {
        for (let s = 1; s <= 3; s++) {
          const seed = s * 97 + f * 11;
          compactProfiledCases.push({
            id: `${w}x${h}_prof_F${f}_s${seed}`,
            makeRng: () => createRngCursor(createRngState(seed)),
            config: { width: w, height: h, floorIndex: f, useFloorProfile: true, ...ALL_SIX_FLAGS },
          });
        }
      }
    }
    expect(digestCases(compactProfiledCases)).toBe(
      'bdad67c2b3bcade17942594e9c3fcd30a8f82232b32bd9f1c015e073fbc1c595',
    );

    // Bucket E: 45 selective toggles, boss-explicit, 60x36, 120x80 & degenerate zero/mid/max RNGs
    const edgeCases: GoldenCase[] = [];
    const edgeConfigs: readonly (readonly [string, DungeonConfig])[] = [
      ['base', { width: 44, height: 28, useFloorProfile: true }],
      ['noSecret', { width: 44, height: 28, useFloorProfile: true, ...ALL_SIX_FLAGS, includeSecretRoom: false }],
      ['noTraps', { width: 44, height: 28, useFloorProfile: true, ...ALL_SIX_FLAGS, includeTraps: false }],
      ['sancVault18x14', { width: 18, height: 14, useFloorProfile: true, includeSanctuary: true, includeVault: true }],
      ['vaultTraps', { width: 44, height: 28, useFloorProfile: true, includeVault: true, includeTraps: true }],
      ['bossExplicit', { width: 44, height: 28, useFloorProfile: true, isBossFloor: true, ...ALL_SIX_FLAGS }],
      ['large60x36', { width: 60, height: 36, useFloorProfile: true, ...ALL_SIX_FLAGS }],
    ];
    for (const [tag, cfg] of edgeConfigs) {
      for (let s = 1; s <= 5; s++) {
        const f = ((s - 1) % 5) + 1;
        const seed = s * 53 + f * 7;
        edgeCases.push({
          id: `edge_${tag}_F${f}_s${seed}`,
          makeRng: () => createRngCursor(createRngState(seed)),
          config: { floorIndex: f, ...cfg },
        });
      }
    }
    const degenRngs: readonly (readonly [string, number])[] = [
      ['zero', 0],
      ['mid', 0.5],
      ['max', 0.9999999],
    ];
    const degenDims: readonly (readonly [number, number, number])[] = [
      [44, 28, 3],
      [28, 20, 5],
      [18, 14, 2],
    ];
    for (const [rngTag, val] of degenRngs) {
      for (const [w, h, f] of degenDims) {
        edgeCases.push({
          id: `degen_${rngTag}_${w}x${h}_F${f}`,
          makeRng: () => makeConstRng(val),
          config: { width: w, height: h, floorIndex: f, useFloorProfile: true, ...ALL_SIX_FLAGS },
        });
      }
    }
    edgeCases.push({
      id: 'large_120x80_F5_s42',
      makeRng: () => createRngCursor(createRngState(42)),
      config: { width: 120, height: 80, floorIndex: 5, useFloorProfile: true, ...ALL_SIX_FLAGS },
    });
    expect(edgeCases.length).toBe(45);
    expect(digestCases(edgeCases)).toBe(
      'cdf3879e0f2b91f70f37b7a3dec6a84684ce37f2f1f8bb6fa1fdddb8561b1f19',
    );
  });

  it('matches pre-optimization HEAD bit-for-bit across 10 createRun + step deterministic sim replays', () => {
    const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
    const starterParty = CONTENT_PACK.species.slice(0, 3).map((s) => ({ speciesId: s.id }));
    const replayHasher = createHash('sha256');
    for (const seed of [1, 42, 101, 512, 777, 1337, 2025, 4096, 8888, 99999]) {
      let run = createRun(seed, { starterParty, content: CONTENT_PACK });
      replayHasher.update(`s=${seed}:${stateHash(run)}`);
      for (let t = 0; t < 25; t++) {
        if (run.phase === 'explore') {
          const dir = dirs[(seed + t) % 4];
          if (dir !== undefined) {
            run = step(run, { type: 'move', dir });
          }
        } else {
          break;
        }
        replayHasher.update(`|${stateHash(run)}`);
      }
      replayHasher.update('\n');
    }
    expect(replayHasher.digest('hex')).toBe(
      'faa100fd6a16f6549911ca9996ea9a6f933732bc23c1b623bc1a6d259c6481e0',
    );
  });

  it('preserves zero-RNG-drift toggle parity for Step 10 traps (Audit D-3) and Step 9.7 secret rooms', () => {
    for (let i = 0; i < 40; i++) {
      const floorIndex = (i % 5) + 1;
      const useFloorProfile = i < 25;
      const seed = (i + 1) * 4099 + floorIndex * 13;
      const baseCfg: DungeonConfig = {
        width: i % 4 === 0 ? 28 : 44,
        height: i % 4 === 0 ? 20 : 28,
        floorIndex,
        useFloorProfile,
        includeSanctuary: true,
        includeVault: true,
        includeAltar: true,
        includeEliteTrial: true,
      };

      const rngNoTrap = createRngCursor(createRngState(seed));
      const rngWithTrap = createRngCursor(createRngState(seed));
      const rngAllSix = createRngCursor(createRngState(seed));

      const fNoTrap = generateDungeonFloor(rngNoTrap, {
        ...baseCfg,
        includeTraps: false,
        includeSecretRoom: false,
      });
      const fWithTrap = generateDungeonFloor(rngWithTrap, {
        ...baseCfg,
        includeTraps: true,
        includeSecretRoom: false,
      });
      const fAllSix = generateDungeonFloor(rngAllSix, {
        ...baseCfg,
        includeTraps: true,
        includeSecretRoom: true,
      });

      const probeNoTrap = rngNoTrap.nextInt(0, 1_000_000);
      expect(rngWithTrap.nextInt(0, 1_000_000)).toBe(probeNoTrap);
      expect(rngAllSix.nextInt(0, 1_000_000)).toBe(probeNoTrap);

      expect(fWithTrap.tiles).toEqual(fNoTrap.tiles);
      expect(fWithTrap.rooms).toEqual(fNoTrap.rooms);
      expect(fWithTrap.encounters).toEqual(fNoTrap.encounters);
      expect(fWithTrap.vaults).toEqual(fNoTrap.vaults);
      expect(fAllSix.traps).toEqual(fWithTrap.traps);
      expect(fAllSix.encounters).toEqual(fWithTrap.encounters);

      const val = validateDungeonFloor(
        fAllSix,
        useFloorProfile ? { requireBossHall: true } : undefined,
      );
      expect(val.errors).toEqual([]);
    }
  });

  it('meets R4 throughput target on 200x 44x28 all-6-features and 200x compact 18x14 profiled sweeps', () => {
    // Warmup JIT
    for (let i = 0; i < 20; i++) {
      generateDungeonFloor(createRngCursor(createRngState(90000 + i)), {
        width: 44,
        height: 28,
        floorIndex: (i % 5) + 1,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });
      generateDungeonFloor(createRngCursor(createRngState(95000 + i)), {
        width: 18,
        height: 14,
        floorIndex: (i % 5) + 1,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });
    }

    const t44Start = performance.now();
    let totalRooms44 = 0;
    const sampled44: ReturnType<typeof generateDungeonFloor>[] = [];
    for (let i = 0; i < 200; i++) {
      const floorIndex = (i % 5) + 1;
      const seed = Math.floor(i / 5) + 1;
      const floor = generateDungeonFloor(
        createRngCursor(createRngState(seed * 7919 + floorIndex * 17)),
        {
          width: 44,
          height: 28,
          floorIndex,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        },
      );
      totalRooms44 += floor.rooms.length;
      if (i < 25) {
        sampled44.push(floor);
      }
    }
    const elapsed44Ms = performance.now() - t44Start;

    const t18Start = performance.now();
    let totalRooms18 = 0;
    const sampled18: ReturnType<typeof generateDungeonFloor>[] = [];
    for (let i = 0; i < 200; i++) {
      const floorIndex = (i % 5) + 1;
      const seed = Math.floor(i / 5) + 1;
      const floor = generateDungeonFloor(
        createRngCursor(createRngState(seed * 7919 + floorIndex * 17)),
        {
          width: 18,
          height: 14,
          floorIndex,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        },
      );
      totalRooms18 += floor.rooms.length;
      if (i < 25) {
        sampled18.push(floor);
      }
    }
    const elapsed18Ms = performance.now() - t18Start;

    for (const floor of sampled44) {
      expect(validateDungeonFloor(floor, { requireBossHall: true }).errors).toEqual([]);
    }
    for (const floor of sampled18) {
      expect(validateDungeonFloor(floor, { requireBossHall: true }).errors).toEqual([]);
    }

    expect(totalRooms44).toBeGreaterThan(0);
    expect(totalRooms18).toBeGreaterThan(0);
    // Baseline: 44x28 = ~653 ms (3.26 ms/floor), 18x14 = ~202 ms (1.01 ms/floor).
    // Post-R4 runs at ~120 ms (0.60 ms/floor) & ~41 ms (0.20 ms/floor); guard with
    // generous CI-safe headroom well below baseline.
    expect(elapsed44Ms).toBeLessThan(400);
    expect(elapsed18Ms).toBeLessThan(200);
  });

  it('matches pre-R4 HEAD bit-for-bit and passes validation across 12 floors exercising Step 9 Tier 4.5 altCandidates', () => {
    const tier45Seeds: readonly (readonly [number, number, number, number])[] = [
      [18, 14, 2, 350],
      [18, 14, 4, 300],
      [24, 18, 2, 251],
      [24, 18, 3, 83],
      [24, 18, 3, 199],
      [24, 18, 3, 389],
      [24, 18, 3, 444],
      [24, 18, 3, 498],
      [24, 18, 5, 74],
      [24, 18, 5, 76],
      [24, 18, 5, 200],
      [24, 18, 5, 304],
    ];
    const cases: GoldenCase[] = tier45Seeds.map(([width, height, floorIndex, seed]) => ({
      id: `tier45_${width}x${height}_F${floorIndex}_s${seed}`,
      makeRng: () => createRngCursor(createRngState(seed)),
      config: { width, height, floorIndex, useFloorProfile: true, ...ALL_SIX_FLAGS },
    }));
    expect(digestCases(cases)).toBe(
      '6670ef26a60740bb13504359b984bff6026606d8eccec49367ff8d3d180e6d8c',
    );
    for (const c of cases) {
      const floor = generateDungeonFloor(c.makeRng(), c.config);
      expect(validateDungeonFloor(floor, { requireBossHall: true }).errors).toEqual([]);
    }
  });
});
