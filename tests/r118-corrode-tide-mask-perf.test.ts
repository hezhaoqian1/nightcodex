import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildCorrodeTideMask,
  evaluateCorrodeTide,
  generateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type Room,
} from '../src/sim/dungeon';
import { createRun, step } from '../src/sim/index';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function makeLiveRunF4(seed: number): DungeonFloor {
  const starterParty = CONTENT_PACK.species.slice(0, 3).map((s) => ({ speciesId: s.id }));
  let run = createRun(seed, {
    starterParty,
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode: true,
    trapMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
  });
  for (let f = 1; f <= 3; f++) {
    const d = run.dungeon;
    run = step(
      { ...run, dungeon: { ...d, playerPos: d.stairsPos, stairsUnlocked: true } },
      { type: 'descend' },
    );
  }
  return run.dungeon;
}

function maskToBits(mask: readonly boolean[]): string {
  let out = '';
  for (let i = 0; i < mask.length; i++) {
    out += mask[i] ? '1' : '0';
  }
  return out;
}

function hashFloorTide(
  hasher: ReturnType<typeof createHash>,
  tag: string,
  floor: DungeonFloor,
): readonly boolean[] {
  const mask = buildCorrodeTideMask(floor);
  const st0 = evaluateCorrodeTide(floor, 0);
  const st2 = evaluateCorrodeTide(floor, 2, st0.floodedMask);
  const st3 = evaluateCorrodeTide(floor, 3, st0.floodedMask);
  hasher.update(
    `${tag}:${maskToBits(mask)}|${st0.period},${st0.phase},${st2.phase},${st3.phase},${maskToBits(st0.floodedMask)}\n`,
  );
  return mask;
}

function countConnectedComponents4(
  width: number,
  height: number,
  active: Uint8Array,
): number {
  const visited = new Uint8Array(width * height);
  let comps = 0;
  for (let i = 0; i < active.length; i++) {
    if (active[i] !== 1 || visited[i] === 1) continue;
    comps++;
    visited[i] = 1;
    const queue = [i];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      if (cy > 0 && active[cur - width] === 1 && visited[cur - width] === 0) {
        visited[cur - width] = 1;
        queue.push(cur - width);
      }
      if (cx + 1 < width && active[cur + 1] === 1 && visited[cur + 1] === 0) {
        visited[cur + 1] = 1;
        queue.push(cur + 1);
      }
      if (cy + 1 < height && active[cur + width] === 1 && visited[cur + width] === 0) {
        visited[cur + width] = 1;
        queue.push(cur + width);
      }
      if (cx > 0 && active[cur - 1] === 1 && visited[cur - 1] === 0) {
        visited[cur - 1] = 1;
        queue.push(cur - 1);
      }
    }
  }
  return comps;
}

describe('R118 Corrode Tide Mask Zero-Drift Performance Optimization', () => {
  it('matches pre-optimization reference bit-for-bit across seed=256, 100 standard, 40 compact/edge, 20 multi-elite, and 10 live runs', () => {
    // Bucket 1: seed=256 live 5-floor run F4 + direct seed=256 F4 across 44x28 / 56x36 / 64x44
    const h1 = createHash('sha256');
    const f256Live = makeLiveRunF4(256);
    const m256Live = hashFloorTide(h1, 'live256_F4', f256Live);
    expect(m256Live.filter(Boolean).length).toBe(27);
    for (const [w, h] of [
      [44, 28],
      [56, 36],
      [64, 44],
    ] as const) {
      const f = generateDungeonFloor(createRngCursor(createRngState(256)), {
        width: w,
        height: h,
        floorIndex: 4,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });
      hashFloorTide(h1, `direct256_${w}x${h}`, f);
    }
    expect(h1.digest('hex')).toBe(
      '155cf2c1dca075d88ec5cb28ae6bbf2ee3ff46dd5f8ef9af9065c69eda4493f7',
    );

    // Bucket 2: 100 diverse 44x28 4F floors (seed=1..100)
    const h2 = createHash('sha256');
    const floors100: DungeonFloor[] = [];
    for (let s = 1; s <= 100; s++) {
      const f = generateDungeonFloor(createRngCursor(createRngState(s)), {
        width: 44,
        height: 28,
        floorIndex: 4,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });
      floors100.push(f);
      hashFloorTide(h2, `std44x28_s${s}`, f);
    }
    expect(h2.digest('hex')).toBe(
      '43ce5715da000dc5983a2eb92366a56eb7383709c443b5cc263e06d56e413036',
    );

    // Bucket 3: 40 compact, edge, and large 4F floors
    const h3 = createHash('sha256');
    const dims: readonly (readonly [number, number])[] = [
      [18, 14],
      [24, 18],
      [28, 20],
      [44, 14],
      [18, 28],
      [60, 36],
    ];
    for (const [w, h] of dims) {
      for (let s = 1; s <= 5; s++) {
        const f = generateDungeonFloor(
          createRngCursor(createRngState(s * 97 + w * 7 + h)),
          {
            width: w,
            height: h,
            floorIndex: 4,
            useFloorProfile: true,
            ...ALL_SIX_FLAGS,
          },
        );
        hashFloorTide(h3, `dim_${w}x${h}_s${s}`, f);
      }
    }
    for (let s = 1; s <= 5; s++) {
      const fNoTraps = generateDungeonFloor(
        createRngCursor(createRngState(s * 131)),
        {
          width: 44,
          height: 28,
          floorIndex: 4,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
          includeTraps: false,
        },
      );
      hashFloorTide(h3, `noTraps_s${s}`, fNoTraps);
      const fNoSecret = generateDungeonFloor(
        createRngCursor(createRngState(s * 137)),
        {
          width: 44,
          height: 28,
          floorIndex: 4,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
        },
      );
      hashFloorTide(h3, `noSecret_s${s}`, fNoSecret);
    }
    expect(h3.digest('hex')).toBe(
      'aed7e37aa64aa6bca367896eb94b2d9e98374f72a4fa3f8f8723a3c0549330d8',
    );

    // Bucket 4: 20 multi-elite (2-3 elite rooms) + roomless pillar grid + 10 live 5-floor runs F4
    const h4 = createHash('sha256');
    for (let s = 1; s <= 20; s++) {
      const base = floors100[s - 1]!;
      let promoted = 0;
      const multiRooms: Room[] = base.rooms.map((r) => {
        if (
          r.kind !== 'spawn' &&
          r.kind !== 'stairs' &&
          r.kind !== 'elite' &&
          promoted < 2
        ) {
          promoted++;
          return { ...r, kind: 'elite' };
        }
        return r;
      });
      const multiFloor: DungeonFloor = { ...base, rooms: multiRooms };
      hashFloorTide(h4, `multiElite_s${s}`, multiFloor);
    }
    {
      const w = 15;
      const h = 11;
      const tiles = new Array<DungeonFloor['tiles'][number]>(w * h).fill('wall');
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          tiles[y * w + x] = 'floor';
        }
      }
      tiles[3 * w + 4] = 'wall';
      tiles[3 * w + 10] = 'wall';
      tiles[7 * w + 7] = 'wall';
      tiles[1 * w + 1] = 'stairs_down';
      const roomless: DungeonFloor = {
        floorIndex: 4,
        width: w,
        height: h,
        tiles,
        rooms: [],
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 1, y: 1 },
        stairsUnlocked: true,
        isBossFloor: false,
        visionRadius: 7,
        visible: new Array<boolean>(w * h).fill(false),
        explored: new Array<boolean>(w * h).fill(false),
        encounters: [],
        shrines: [],
      };
      hashFloorTide(h4, 'roomless_pillar_grid', roomless);
    }
    for (const s of [1, 7, 42, 68, 99, 128, 256, 512, 777, 1337]) {
      const fl = makeLiveRunF4(s);
      hashFloorTide(h4, `liveRunF4_s${s}`, fl);
    }
    expect(h4.digest('hex')).toBe(
      '3e23ba57e868e21a12f2795e995276ab408ff78921245b0e821c39a31edbd4a8',
    );
  });

  it('independently preserves dry, trap-free, and non-elite connectivity with zero component splits on seed=256 and multi-elite floors', () => {
    const f256Live = makeLiveRunF4(256);
    const floors: DungeonFloor[] = [f256Live];
    let multiEliteCount = 0;
    for (let s = 1; s <= 10; s++) {
      const f = generateDungeonFloor(createRngCursor(createRngState(s * 31)), {
        width: 44,
        height: 28,
        floorIndex: 4,
        useFloorProfile: true,
        ...ALL_SIX_FLAGS,
      });
      floors.push(f);
      if (s <= 3) {
        let promoted = 0;
        const multiRooms: Room[] = f.rooms.map((r) => {
          if (
            r.kind !== 'spawn' &&
            r.kind !== 'stairs' &&
            r.kind !== 'elite' &&
            promoted < 2
          ) {
            promoted++;
            return { ...r, kind: 'elite' };
          }
          return r;
        });
        const multiFloor: DungeonFloor = { ...f, rooms: multiRooms };
        if (multiFloor.rooms.filter((r) => r.kind === 'elite').length >= 2) {
          multiEliteCount++;
          floors.push(multiFloor);
        }
      }
    }
    expect(multiEliteCount).toBeGreaterThanOrEqual(3);

    for (const floor of floors) {
      const mask = buildCorrodeTideMask(floor);
      const width = floor.width;
      const height = floor.height;
      const total = width * height;

      const activeTrapMask = new Uint8Array(total);
      if (Array.isArray(floor.traps)) {
        for (const trap of floor.traps) {
          if (
            !trap.triggered &&
            !trap.disarmed &&
            trap.pos.x >= 0 &&
            trap.pos.x < width &&
            trap.pos.y >= 0 &&
            trap.pos.y < height
          ) {
            activeTrapMask[trap.pos.y * width + trap.pos.x] = 1;
          }
        }
      }

      const eliteTileMask = new Uint8Array(total);
      let hasEliteRoom = false;
      for (const room of floor.rooms) {
        if (room.kind !== 'elite') continue;
        hasEliteRoom = true;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            if (x >= 0 && x < width && y >= 0 && y < height) {
              eliteTileMask[y * width + x] = 1;
            }
          }
        }
      }

      const baseWalkable = new Uint8Array(total);
      const afterWalkable = new Uint8Array(total);
      const baseTrapFree = new Uint8Array(total);
      const afterTrapFree = new Uint8Array(total);
      const baseNonEliteTrapFree = new Uint8Array(total);
      const afterNonEliteTrapFree = new Uint8Array(total);

      for (let i = 0; i < total; i++) {
        if (floor.tiles[i] !== 'wall') {
          baseWalkable[i] = 1;
          if (!mask[i]) {
            afterWalkable[i] = 1;
          }
          if (activeTrapMask[i] === 0) {
            baseTrapFree[i] = 1;
            if (!mask[i]) {
              afterTrapFree[i] = 1;
            }
            if (eliteTileMask[i] === 0) {
              baseNonEliteTrapFree[i] = 1;
              if (!mask[i]) {
                afterNonEliteTrapFree[i] = 1;
              }
            }
          }
        }
      }

      expect(countConnectedComponents4(width, height, afterWalkable)).toBe(
        countConnectedComponents4(width, height, baseWalkable),
      );
      expect(countConnectedComponents4(width, height, afterTrapFree)).toBe(
        countConnectedComponents4(width, height, baseTrapFree),
      );
      if (hasEliteRoom) {
        expect(countConnectedComponents4(width, height, afterNonEliteTrapFree)).toBe(
          countConnectedComponents4(width, height, baseNonEliteTrapFree),
        );
      }
      // Determinism: second call produces bit-identical mask (no cross-call state leakage)
      expect(buildCorrodeTideMask(floor)).toEqual(mask);
    }
  });

  it('meets strict R118 performance budget: warm seed=256 live 4F < 6ms, large 64x44 < 12ms, and 30x 4F avg < 6ms/floor', () => {
    const f256Live = makeLiveRunF4(256);
    const f160Live = makeLiveRunF4(160);
    const f256Large = generateDungeonFloor(createRngCursor(createRngState(256)), {
      width: 64,
      height: 44,
      floorIndex: 4,
      useFloorProfile: true,
      ...ALL_SIX_FLAGS,
    });
    const batch30: DungeonFloor[] = [];
    for (let s = 1; s <= 30; s++) {
      batch30.push(
        generateDungeonFloor(createRngCursor(createRngState(s)), {
          width: 44,
          height: 28,
          floorIndex: 4,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        }),
      );
    }

    const measureMedianMs = (fn: () => void, samples: number): number => {
      const timings: number[] = [];
      for (let i = 0; i < samples; i++) {
        const start = performance.now();
        fn();
        timings.push(performance.now() - start);
      }
      timings.sort((a, b) => a - b);
      return timings[Math.floor(timings.length / 2)]!;
    };

    // Warmup JIT across every benchmark target (including f160Live and 64x44 f256Large)
    for (let i = 0; i < 5; i++) {
      buildCorrodeTideMask(f256Live);
      buildCorrodeTideMask(f160Live);
      buildCorrodeTideMask(f256Large);
      buildCorrodeTideMask(batch30[i]!);
    }

    // 1. Warm seed=256 live F4 median of 11 runs (was ~11-21ms warm, 32-46ms live)
    const seed256MedianMs = measureMedianMs(() => {
      buildCorrodeTideMask(f256Live);
    }, 11);

    // 2. Warm seed=160 live F4 median of 11 runs (heaviest live seed)
    const seed160MedianMs = measureMedianMs(() => {
      buildCorrodeTideMask(f160Live);
    }, 11);

    // 3. Warm 64x44 large F4 median of 11 runs (2.3x grid area, ~25-35ms unoptimized)
    const largeMedianMs = measureMedianMs(() => {
      buildCorrodeTideMask(f256Large);
    }, 11);

    // 4. 30x 44x28 F4 batch average
    const t30Start = performance.now();
    for (let i = 0; i < batch30.length; i++) {
      buildCorrodeTideMask(batch30[i]!);
    }
    const batch30AvgMs = (performance.now() - t30Start) / batch30.length;

    expect(
      seed256MedianMs,
      `warm seed=256 live 4F median took ${seed256MedianMs.toFixed(3)}ms (budget < 6ms)`,
    ).toBeLessThan(6);
    expect(
      seed160MedianMs,
      `warm seed=160 live 4F median took ${seed160MedianMs.toFixed(3)}ms (budget < 6ms)`,
    ).toBeLessThan(6);
    expect(
      largeMedianMs,
      `warm seed=256 64x44 4F median took ${largeMedianMs.toFixed(3)}ms (budget < 12ms)`,
    ).toBeLessThan(12);
    expect(
      batch30AvgMs,
      `30x 4F batch averaged ${batch30AvgMs.toFixed(3)}ms/floor (budget < 6ms/floor)`,
    ).toBeLessThan(6);
  });
});
