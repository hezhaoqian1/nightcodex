import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createPatrolLanterns,
  generateDungeonFloor,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  PatrolLanternNode,
  Point,
  Room,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  useFloorProfile: true,
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

const LEGACY_HASH_50 =
  '0fed9051f7978050f94bb522826e2938b481aeb507e144b7b7a55f58860f7684';

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function createCountingRng(seed: number): {
  readonly rng: DungeonRng;
  readonly counts: { floats: number; ints: number };
} {
  const base = createCursorRng(seed);
  const counts = { floats: 0, ints: 0 };
  return {
    counts,
    rng: {
      nextFloat(): number {
        counts.floats += 1;
        return base.nextFloat();
      },
      nextInt(min: number, maxInclusive: number): number {
        counts.ints += 1;
        return base.nextInt(min, maxInclusive);
      },
    },
  };
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function pointInRoom(p: Point, r: Room): boolean {
  return (
    p.x >= r.x &&
    p.x < r.x + r.width &&
    p.y >= r.y &&
    p.y < r.y + r.height
  );
}

function collectRoomPillars(floor: DungeonFloor, room: Room): Point[] {
  const pts: Point[] = [];
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) {
      if (floor.tiles[y * floor.width + x] === 'wall') {
        pts.push({ x, y });
      }
    }
  }
  return pts;
}

function isReflectionSymmetric(room: Room, pts: readonly Point[]): boolean {
  if (pts.length === 0) return true;
  const set = new Set<string>(pts.map((p) => `${p.x},${p.y}`));
  const mirrorX = pts.every((p) =>
    set.has(`${2 * room.x + room.width - 1 - p.x},${p.y}`),
  );
  const mirrorY = pts.every((p) =>
    set.has(`${p.x},${2 * room.y + room.height - 1 - p.y}`),
  );
  return mirrorX || mirrorY;
}

function measureDualLanternOverlap(lanterns: readonly PatrolLanternNode[]): {
  readonly l2UniqueTiles: number;
  readonly l2TotalTiles: number;
  readonly sharedTiles: number;
} {
  const l1 = lanterns[0];
  const l2 = lanterns[1];
  if (l1 === undefined || l2 === undefined) {
    return { l2UniqueTiles: 0, l2TotalTiles: 0, sharedTiles: 0 };
  }
  const set1 = new Set<string>(l1.route.map((p) => `${p.x},${p.y}`));
  const set2 = new Set<string>(l2.route.map((p) => `${p.x},${p.y}`));
  let sharedTiles = 0;
  for (const key of set2) {
    if (set1.has(key)) {
      sharedTiles += 1;
    }
  }
  return {
    l2UniqueTiles: set2.size - sharedTiles,
    l2TotalTiles: set2.size,
    sharedTiles,
  };
}

function assertClosedStep1Routes(
  floor: DungeonFloor,
  lanterns: readonly PatrolLanternNode[],
  label: string,
): void {
  expect(lanterns.length, `${label}: count >= 1`).toBeGreaterThanOrEqual(1);
  expect(lanterns.length, `${label}: count <= 2`).toBeLessThanOrEqual(2);
  for (const lantern of lanterns) {
    expect(lantern.route.length, `${label} ${lantern.id}: len >= 2`).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < lantern.route.length; i += 1) {
      const cur = lantern.route[i];
      const next = lantern.route[(i + 1) % lantern.route.length];
      expect(cur, `${label} cur`).toBeDefined();
      expect(next, `${label} next`).toBeDefined();
      if (cur === undefined || next === undefined) continue;
      expect(floor.tiles[cur.y * floor.width + cur.x], `${label} walkable`).not.toBe('wall');
      expect(manhattan(cur, next), `${label} step-1`).toBe(1);
    }
  }
}

function lanternEntersBossOrSpawn(
  floor: DungeonFloor,
  lantern: PatrolLanternNode,
): boolean {
  for (const room of floor.rooms) {
    const isSpawn = room.kind === 'spawn';
    const isBoss = floor.isBossFloor === true && room.kind === 'stairs';
    if (!isSpawn && !isBoss) continue;
    for (const pt of lantern.route) {
      if (pointInRoom(pt, room)) {
        return true;
      }
    }
  }
  return false;
}

describe('Audit 7384 sim fixes (#1, #3, #4, #5)', () => {
  describe('7384 #1 [P1]: symmetric atomic non-boss pillars and stairs_down safety', () => {
    it('eliminates asymmetric pillars on exact repro seeds (31905 F1, 7977 F1, 11965 F1, 4987 F2, 20271206 F5)', () => {
      const cases: readonly (readonly [number, number])[] = [
        [31905, 1],
        [7977, 1],
        [11965, 1],
        [4987, 2],
        [20271206, 5],
      ];

      let checkedPillaredRooms = 0;

      for (const [seed, floorIndex] of cases) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        expect(validateDungeonFloor(floor).ok, `s=${seed} F${floorIndex} valid`).toBe(true);

        for (const room of floor.rooms) {
          if (floor.isBossFloor && room.kind === 'stairs') continue;
          const pts = collectRoomPillars(floor, room);
          if (pts.length === 0) continue;
          checkedPillaredRooms += 1;
          expect(
            pts.length === 2 || pts.length === 4,
            `s=${seed} F${floorIndex} room=${room.id} (${room.kind} ${room.width}x${room.height}) count=${pts.length}`,
          ).toBe(true);
          expect(
            isReflectionSymmetric(room, pts),
            `s=${seed} F${floorIndex} room=${room.id} symmetric pts=${JSON.stringify(pts)}`,
          ).toBe(true);
        }

        if (seed === 4987 && floorIndex === 2) {
          const stairsRoom = floor.rooms.find((r) => r.kind === 'stairs');
          expect(stairsRoom).toBeDefined();
          if (stairsRoom !== undefined) {
            const pts = collectRoomPillars(floor, stairsRoom);
            // 2F vertical 5x6 stairs room must never be clipped to a 2-pillar top-only remnant.
            expect(
              pts.length === 0 || pts.length === 4,
              `4987 F2 5x6 stairs room pillar count=${pts.length}`,
            ).toBe(true);
          }
        }
      }

      expect(checkedPillaredRooms).toBeGreaterThanOrEqual(cases.length);
    });

    it('produces 0 asymmetric non-boss pillared rooms and supports full 4-corner 6x5/6x6 stairs colonnades across 1,000 profiled floors', () => {
      let pillaredRooms = 0;
      let asymmetricRooms = 0;
      let oddRooms = 0;
      let stairs6x5or6x6Pillared = 0;
      let stairs6x5or6x6FourPillar = 0;
      let stairs2FVert5AdjViolations = 0;

      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 200; seed += 1) {
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          expect(validateDungeonFloor(floor).ok, `s=${seed} F${floorIndex} valid`).toBe(true);
          for (const room of floor.rooms) {
            if (floor.isBossFloor && room.kind === 'stairs') continue;
            const pts = collectRoomPillars(floor, room);
            if (pts.length === 0) continue;
            pillaredRooms += 1;
            if (pts.length % 2 === 1) oddRooms += 1;
            if (!isReflectionSymmetric(room, pts)) asymmetricRooms += 1;
            if (
              room.kind === 'stairs' &&
              room.width === 6 &&
              (room.height === 5 || room.height === 6)
            ) {
              stairs6x5or6x6Pillared += 1;
              if (pts.length === 4) stairs6x5or6x6FourPillar += 1;
            }
            if (floorIndex === 2 && room.width === 5 && room.height >= 6) {
              for (const p of pts) {
                for (let dy = -1; dy <= 1; dy += 1) {
                  for (let dx = -1; dx <= 1; dx += 1) {
                    if (dx === 0 && dy === 0) continue;
                    if (floor.tiles[(p.y + dy) * floor.width + (p.x + dx)] === 'stairs_down') {
                      stairs2FVert5AdjViolations += 1;
                    }
                  }
                }
              }
            }
          }
        }
      }

      expect(pillaredRooms).toBeGreaterThan(2000);
      expect(oddRooms).toBe(0);
      expect(asymmetricRooms).toBe(0);
      expect(stairs6x5or6x6Pillared).toBeGreaterThan(20);
      expect(stairs6x5or6x6FourPillar).toBeGreaterThan(5);
      expect(stairs2FVert5AdjViolations).toBe(0);
    }, 20_000);
  });

  describe('7384 #3 [P1]: 3F dual patrol lantern recovery with strict Boss/Spawn & overlap safety', () => {
    it('recovers 2 valid Boss/Spawn-safe low-overlap lanterns on exact 44x28 3F repro seeds', () => {
      const seeds = [
        634664, 285550, 719420, 766843, 814266, 919202, 51462, 155389,
      ] as const;

      for (const seed of seeds) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, `F3 s=${seed}`);
        expect(lanterns.length, `F3 s=${seed} should emit 2 lanterns`).toBe(2);

        const l2 = lanterns[1];
        expect(l2).toBeDefined();
        if (l2 !== undefined) {
          expect(lanternEntersBossOrSpawn(floor, l2), `F3 s=${seed} L2 avoids boss/spawn`).toBe(false);
        }
        const ov = measureDualLanternOverlap(lanterns);
        expect(ov.l2UniqueTiles, `F3 s=${seed} unique >= 4`).toBeGreaterThanOrEqual(4);
        expect(
          ov.l2UniqueTiles * 20,
          `F3 s=${seed} distinct >= 35% (${ov.l2UniqueTiles}/${ov.l2TotalTiles})`,
        ).toBeGreaterThanOrEqual(ov.l2TotalTiles * 7);

        // Room-order permutation invariance
        const reversedFloor: DungeonFloor = {
          ...floor,
          rooms: [...floor.rooms].reverse(),
        };
        expect(createPatrolLanterns(reversedFloor)).toEqual(lanterns);
      }
    });

    it('sharply cuts 44x28 3F single-lantern collapse across 1,000 floors with 0 Boss/Spawn or overlap violations', () => {
      let singleLantern = 0;
      let bossSpawnEntries = 0;
      let overlapViolations = 0;

      for (let seed = 1; seed <= 1000; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, `F3 s=${seed}`);
        if (lanterns.length < 2) {
          singleLantern += 1;
          continue;
        }
        const l2 = lanterns[1];
        if (l2 !== undefined && lanternEntersBossOrSpawn(floor, l2)) {
          bossSpawnEntries += 1;
        }
        const ov = measureDualLanternOverlap(lanterns);
        if (ov.l2UniqueTiles < 4 || ov.l2UniqueTiles * 20 < ov.l2TotalTiles * 7) {
          overlapViolations += 1;
        }
      }

      expect(singleLantern).toBeLessThanOrEqual(1);
      expect(bossSpawnEntries).toBe(0);
      expect(overlapViolations).toBe(0);
    }, 20_000);
  });

  describe('7384 #4 [P1]: Step 4 shrines preserve strictly-optional chamber for Elite Trials', () => {
    it('recovers eliteTrials.length === 1 on exact 1F and 3F repro seeds', () => {
      const cases: readonly (readonly [number, number])[] = [
        [290593, 1],
        [83748, 1],
        [106955, 1],
        [184648, 1],
        [199783, 1],
        [300683, 1],
        [419747, 3],
      ];

      for (const [seed, floorIndex] of cases) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        expect(validateDungeonFloor(floor).ok, `s=${seed} F${floorIndex} valid`).toBe(true);
        expect(
          floor.eliteTrials?.length ?? 0,
          `s=${seed} F${floorIndex} should spawn 1 Elite Trial`,
        ).toBe(1);
      }
    });

    it('cuts 44x28 1F Elite Trial starvation across 1,000 floors with 0 validation failures and 0 unguarded shrines', () => {
      let missingElite = 0;
      let validationFailures = 0;
      let shrinesChecked = 0;
      let unguardedShrines = 0;

      for (let seed = 1; seed <= 1000; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 1,
          ...ALL_SIX_FLAGS,
        });
        if (!validateDungeonFloor(floor).ok) {
          validationFailures += 1;
        }
        if ((floor.eliteTrials?.length ?? 0) === 0) {
          missingElite += 1;
        }
        for (const shrine of floor.shrines) {
          shrinesChecked += 1;
          const shrineRoom = floor.rooms.find((r) => pointInRoom(shrine.pos, r));
          const guarded =
            shrineRoom !== undefined &&
            floor.encounters.some((enc) => !enc.resolved && pointInRoom(enc.pos, shrineRoom));
          if (!guarded) {
            unguardedShrines += 1;
          }
        }
      }

      expect(validationFailures).toBe(0);
      expect(shrinesChecked).toBeGreaterThan(1000);
      expect(unguardedShrines).toBe(0);
      expect(missingElite).toBeLessThanOrEqual(2);
    }, 20_000);
  });

  describe('7384 #5 [P2]: post-eviction centering for Step 9.5 Altar and Step 9.6 Elite Trial', () => {
    it('centers Altar and Elite Trial on exact repro seeds including 59822 F2', () => {
      const eliteCases: readonly (readonly [number, number])[] = [
        [59822, 2],
        [5, 2],
        [12, 1],
        [15, 3],
        [19, 1],
        [39, 1],
      ];
      for (const [seed, floorIndex] of eliteCases) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        expect(validateDungeonFloor(floor).ok, `elite s=${seed} F${floorIndex}`).toBe(true);
        const trial = floor.eliteTrials?.[0];
        expect(trial, `elite s=${seed} F${floorIndex} present`).toBeDefined();
        if (trial === undefined) continue;
        const room = floor.rooms.find((r) => pointInRoom(trial.pos, r));
        expect(room).toBeDefined();
        if (room === undefined) continue;
        expect(
          trial.pos,
          `elite s=${seed} F${floorIndex} room=${room.id} centered`,
        ).toEqual(room.center);
      }

      const altarCases: readonly (readonly [number, number])[] = [
        [72, 3],
        [152, 3],
        [163, 3],
        [190, 1],
        [204, 3],
      ];
      for (const [seed, floorIndex] of altarCases) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        expect(validateDungeonFloor(floor).ok, `altar s=${seed} F${floorIndex}`).toBe(true);
        const altar = floor.altars?.[0];
        expect(altar, `altar s=${seed} F${floorIndex} present`).toBeDefined();
        if (altar === undefined) continue;
        const room = floor.rooms.find((r) => pointInRoom(altar.pos, r));
        expect(room).toBeDefined();
        if (room === undefined) continue;
        expect(
          altar.pos,
          `altar s=${seed} F${floorIndex} room=${room.id} centered`,
        ).toEqual(room.center);
      }
    });

    it('drops Altar and Elite Trial off-center rate to ~0% across 1,500 profiled floors (F1..F3 x 500)', () => {
      let altarsChecked = 0;
      let elitesChecked = 0;
      let altarOffCenter = 0;
      let eliteOffCenter = 0;
      let spacingViolations = 0;

      for (let seed = 1; seed <= 500; seed += 1) {
        for (const floorIndex of [1, 2, 3] as const) {
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            ...ALL_SIX_FLAGS,
          });
          for (const altar of floor.altars ?? []) {
            altarsChecked += 1;
            const room = floor.rooms.find((r) => pointInRoom(altar.pos, r));
            if (
              room !== undefined &&
              (altar.pos.x !== room.center.x || altar.pos.y !== room.center.y)
            ) {
              altarOffCenter += 1;
            }
            for (const enc of floor.encounters) {
              if (!enc.resolved && manhattan(altar.pos, enc.pos) < 2) {
                spacingViolations += 1;
              }
            }
          }
          for (const trial of floor.eliteTrials ?? []) {
            elitesChecked += 1;
            const room = floor.rooms.find((r) => pointInRoom(trial.pos, r));
            if (
              room !== undefined &&
              (trial.pos.x !== room.center.x || trial.pos.y !== room.center.y)
            ) {
              eliteOffCenter += 1;
            }
            for (const enc of floor.encounters) {
              if (!enc.resolved && manhattan(trial.pos, enc.pos) < 2) {
                spacingViolations += 1;
              }
            }
          }
        }
      }

      expect(altarsChecked).toBeGreaterThanOrEqual(1450);
      expect(elitesChecked).toBeGreaterThanOrEqual(1350);
      expect(altarOffCenter).toBeLessThanOrEqual(1);
      expect(eliteOffCenter).toBeLessThanOrEqual(2);
      expect(spacingViolations).toBe(0);
    }, 20_000);
  });

  describe('legacy isolation and toggle parity', () => {
    it('keeps legacy useFloorProfile: false 100% bit-identical across 50 floors (F1..F5)', () => {
      const h = createHash('sha256');
      for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
        for (let seed = 1; seed <= 10; seed += 1) {
          const floor = generateDungeonFloor(
            createCursorRng(seed * 101 + floorIndex),
            {
              width: 44,
              height: 28,
              floorIndex,
              useFloorProfile: false,
              includeSanctuary: true,
              includeVault: true,
              includeAltar: true,
              includeEliteTrial: true,
              includeTraps: true,
              includeSecretRoom: true,
            },
          );
          h.update(JSON.stringify(floor));
        }
      }
      expect(h.digest('hex')).toBe(LEGACY_HASH_50);
    });

    it('preserves toggle-invariant RNG consumption, tiles, and shrine assignments on profiled floors', () => {
      for (const [seed, floorIndex] of [
        [31905, 1],
        [4987, 2],
        [290593, 1],
        [419747, 3],
        [20271206, 5],
      ] as const) {
        const base = createCountingRng(seed);
        const full = createCountingRng(seed);
        const fBase = generateDungeonFloor(base.rng, {
          width: 44,
          height: 28,
          floorIndex,
          useFloorProfile: true,
        });
        const fFull = generateDungeonFloor(full.rng, {
          width: 44,
          height: 28,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        expect(full.counts, `s=${seed} F${floorIndex} RNG counts`).toEqual(base.counts);
        expect(fFull.shrines, `s=${seed} F${floorIndex} shrines`).toEqual(fBase.shrines);
        // Base geometry tiles outside sealed secret-room chambers stay 100% invariant
        const secretChamberIndices = new Set<number>();
        for (const sr of fFull.secretRooms ?? []) {
          for (const ct of sr.chamberTiles) {
            secretChamberIndices.add(ct.y * fFull.width + ct.x);
          }
        }
        const maskedFullTiles = fFull.tiles.map((t, idx) =>
          secretChamberIndices.has(idx) ? 'wall' : t,
        );
        expect(maskedFullTiles, `s=${seed} F${floorIndex} tiles`).toEqual(fBase.tiles);
      }
    });
  });
});
