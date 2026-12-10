import { describe, expect, it } from 'vitest';
import {
  computeVisible,
  createPatrolLanterns,
  generateDungeonFloor,
  getPatrolLanternPosition,
} from '../src/sim/dungeon';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  PatrolLanternNode,
  Point,
  Room,
  ShrineNode,
  TileKind,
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

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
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

function pointKey(p: Point): string {
  return `${p.x},${p.y}`;
}

function isRoomIlluminatedFrom(
  floor: DungeonFloor,
  origin: Point,
  lightRadius: number,
  room: Room,
): boolean {
  const vis = computeVisible(
    floor.width,
    floor.height,
    floor.tiles,
    origin,
    lightRadius,
  );
  for (let y = room.y; y < room.y + room.height; y += 1) {
    const rowOff = y * floor.width;
    for (let x = room.x; x < room.x + room.width; x += 1) {
      if (vis[rowOff + x] === true) {
        return true;
      }
    }
  }
  return false;
}

function isPointIlluminatedFrom(
  floor: DungeonFloor,
  origin: Point,
  lightRadius: number,
  target: Point,
): boolean {
  const dx = origin.x - target.x;
  const dy = origin.y - target.y;
  if (dx * dx + dy * dy > lightRadius * lightRadius) {
    return false;
  }
  const vis = computeVisible(
    floor.width,
    floor.height,
    floor.tiles,
    origin,
    lightRadius,
  );
  return vis[target.y * floor.width + target.x] === true;
}

function countUniqueRoomEntries(
  lantern: PatrolLanternNode,
  room: Room,
): number {
  const seen = new Set<string>();
  let hits = 0;
  for (const pt of lantern.route) {
    const key = pointKey(pt);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (pointInRoom(pt, room)) {
      hits += 1;
    }
  }
  return hits;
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
  const set1 = new Set<string>(l1.route.map(pointKey));
  const set2 = new Set<string>(l2.route.map(pointKey));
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

function hasSharedEndpoints(lanterns: readonly PatrolLanternNode[]): boolean {
  const l1 = lanterns[0];
  const l2 = lanterns[1];
  if (l1 === undefined || l2 === undefined) {
    return false;
  }
  const a0 = l1.route[0];
  const a1 = l1.route[Math.floor(l1.route.length / 2)];
  const b0 = l2.route[0];
  const b1 = l2.route[Math.floor(l2.route.length / 2)];
  if (
    a0 === undefined ||
    a1 === undefined ||
    b0 === undefined ||
    b1 === undefined
  ) {
    return false;
  }
  const l1Endpoints = new Set<string>([pointKey(a0), pointKey(a1)]);
  return l1Endpoints.has(pointKey(b0)) || l1Endpoints.has(pointKey(b1));
}

function isSameRoomMicroLoop(
  floor: DungeonFloor,
  lantern: PatrolLanternNode,
): boolean {
  const ep0 = lantern.route[0];
  const ep1 = lantern.route[Math.floor(lantern.route.length / 2)];
  if (ep0 === undefined || ep1 === undefined) {
    return false;
  }
  const r0 = floor.rooms.find((r) => pointInRoom(ep0, r));
  const r1 = floor.rooms.find((r) => pointInRoom(ep1, r));
  return r0 !== undefined && r1 !== undefined && r0.id === r1.id;
}

function assertClosedStep1Routes(
  floor: DungeonFloor,
  lanterns: readonly PatrolLanternNode[],
  label: string,
): void {
  expect(lanterns.length, `${label}: count >= 1`).toBeGreaterThanOrEqual(1);
  expect(lanterns.length, `${label}: count <= 2`).toBeLessThanOrEqual(2);
  const t0Positions = new Set<string>();
  for (const lantern of lanterns) {
    expect(
      lantern.route.length,
      `${label} ${lantern.id}: len >= 2`,
    ).toBeGreaterThanOrEqual(2);
    const pos0 = getPatrolLanternPosition(lantern);
    expect(pos0, `${label} ${lantern.id}: Turn-0 pos`).not.toBeNull();
    if (pos0 !== null) {
      t0Positions.add(pointKey(pos0));
    }
    for (let i = 0; i < lantern.route.length; i += 1) {
      const cur = lantern.route[i];
      const next = lantern.route[(i + 1) % lantern.route.length];
      expect(cur, `${label} cur`).toBeDefined();
      expect(next, `${label} next`).toBeDefined();
      if (cur === undefined || next === undefined) {
        continue;
      }
      expect(
        floor.tiles[cur.y * floor.width + cur.x],
        `${label} walkable at (${cur.x},${cur.y})`,
      ).not.toBe('wall');
      expect(manhattan(cur, next), `${label} step-1`).toBe(1);
    }
  }
  expect(t0Positions.size, `${label}: distinct Turn-0 positions`).toBe(
    lanterns.length,
  );
}

interface SyntheticGridBuilder {
  carveRoom(
    id: number,
    x: number,
    y: number,
    rw: number,
    rh: number,
    kind: Room['kind'],
  ): Room;
  carveCorridorH(x0: number, x1: number, y: number): void;
  carveCorridorV(x: number, y0: number, y1: number): void;
  build(
    playerPos: Point,
    stairsPos: Point,
    shrines?: readonly ShrineNode[],
  ): DungeonFloor;
}

function createSyntheticBuilder(
  width: number,
  height: number,
): SyntheticGridBuilder {
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const rooms: Room[] = [];

  const setTile = (x: number, y: number, kind: TileKind): void => {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      tiles[y * width + x] = kind;
    }
  };

  return {
    carveRoom(id, x, y, rw, rh, kind) {
      for (let ry = y; ry < y + rh; ry += 1) {
        for (let rx = x; rx < x + rw; rx += 1) {
          setTile(rx, ry, 'floor');
        }
      }
      const room: Room = {
        id,
        x,
        y,
        width: rw,
        height: rh,
        center: { x: x + Math.floor(rw / 2), y: y + Math.floor(rh / 2) },
        kind,
      };
      rooms.push(room);
      return room;
    },
    carveCorridorH(x0, x1, y) {
      const lo = Math.min(x0, x1);
      const hi = Math.max(x0, x1);
      for (let x = lo; x <= hi; x += 1) {
        if (tiles[y * width + x] === 'wall') {
          setTile(x, y, 'corridor');
        }
      }
    },
    carveCorridorV(x, y0, y1) {
      const lo = Math.min(y0, y1);
      const hi = Math.max(y0, y1);
      for (let y = lo; y <= hi; y += 1) {
        if (tiles[y * width + x] === 'wall') {
          setTile(x, y, 'corridor');
        }
      }
    },
    build(playerPos, stairsPos, shrines = []) {
      const clonedTiles = [...tiles];
      clonedTiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
      return {
        width,
        height,
        floorIndex: 3,
        isBossFloor: true,
        stairsUnlocked: false,
        tiles: clonedTiles,
        rooms: [...rooms],
        playerPos,
        stairsPos,
        encounters: [],
        shrines: [...shrines],
        visionRadius: 7,
        visible: new Array<boolean>(width * height).fill(false),
        explored: new Array<boolean>(width * height).fill(false),
      };
    },
  };
}

describe('3F Patrol Lanterns quality closure (P1 #6: Turn-0/mid-path leaks, compact spawn avoidance, L2 integrity)', () => {
  describe('Issue #1: Turn-0 and mid-path Boss Hall / Spawn Room visibility leak elimination', () => {
    it('achieves 0 Turn-0 Spawn/Boss illumination on exact 44x28 3F repro seeds (639, 375, 415, 977, 792, 84) and keeps seed 84 Lantern 2 full-path clear of boss encounter', () => {
      const reproSeeds = [639, 375, 415, 977, 792, 84] as const;

      for (const seed of reproSeeds) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const bossEnc = floor.encounters.find((e) => e.tier === 'boss');
        expect(spawnRoom, `s=${seed} spawnRoom`).toBeDefined();
        expect(bossRoom, `s=${seed} bossRoom`).toBeDefined();
        expect(bossEnc, `s=${seed} bossEnc`).toBeDefined();
        if (
          spawnRoom === undefined ||
          bossRoom === undefined ||
          bossEnc === undefined
        ) {
          continue;
        }

        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, `44x28 F3 s=${seed}`);
        expect(lanterns.length, `s=${seed} emits 2 lanterns`).toBe(2);
        expect(
          hasSharedEndpoints(lanterns),
          `s=${seed} no shared endpoints`,
        ).toBe(false);

        for (const lantern of lanterns) {
          expect(
            countUniqueRoomEntries(lantern, spawnRoom),
            `s=${seed} ${lantern.id} enters spawnRoom`,
          ).toBe(0);
          expect(
            countUniqueRoomEntries(lantern, bossRoom),
            `s=${seed} ${lantern.id} enters bossRoom`,
          ).toBe(0);

          const pos0 = getPatrolLanternPosition(lantern);
          expect(pos0, `s=${seed} ${lantern.id} Turn-0 pos`).not.toBeNull();
          if (pos0 === null) {
            continue;
          }
          expect(
            isRoomIlluminatedFrom(floor, pos0, lantern.lightRadius, spawnRoom),
            `s=${seed} ${lantern.id} Turn-0 (${pos0.x},${pos0.y}) must NOT illuminate spawnRoom`,
          ).toBe(false);
          expect(
            isRoomIlluminatedFrom(floor, pos0, lantern.lightRadius, bossRoom),
            `s=${seed} ${lantern.id} Turn-0 (${pos0.x},${pos0.y}) must NOT illuminate bossRoom`,
          ).toBe(false);
        }

        const l2 = lanterns[1];
        expect(l2, `s=${seed} L2`).toBeDefined();
        if (l2 !== undefined) {
          expect(
            isSameRoomMicroLoop(floor, l2),
            `s=${seed} L2 must not be single-room micro-loop`,
          ).toBe(false);
          const ov = measureDualLanternOverlap(lanterns);
          expect(ov.l2UniqueTiles, `s=${seed} L2 unique >= 4`).toBeGreaterThanOrEqual(4);
          expect(
            ov.l2UniqueTiles * 20,
            `s=${seed} L2 distinct >= 35%`,
          ).toBeGreaterThanOrEqual(ov.l2TotalTiles * 7);

          if (seed === 84) {
            for (const pt of l2.route) {
              expect(
                isPointIlluminatedFrom(floor, pt, l2.lightRadius, bossEnc.pos),
                `s=84 L2 tile (${pt.x},${pt.y}) must NOT illuminate bossEnc (${bossEnc.pos.x},${bossEnc.pos.y})`,
              ).toBe(false);
            }
          }
        }

        // Room-order permutation invariance
        const reversedFloor: DungeonFloor = {
          ...floor,
          rooms: [...floor.rooms].reverse(),
        };
        expect(
          createPatrolLanterns(reversedFloor),
          `s=${seed} room-order permutation invariance`,
        ).toEqual(lanterns);
      }
    });

    it('enforces 0 Turn-0 Spawn/Boss leaks, 0 Boss/Spawn entries, 0 shared endpoints, 0 overlap violations, and <= 1 single-lantern across 1,000 standard 44x28 3F seeds', () => {
      let singleLantern = 0;
      let bossSpawnEntries = 0;
      let t0SpawnLit = 0;
      let t0BossLit = 0;
      let sharedEndpointViolations = 0;
      let sameRoomMicroLoops = 0;
      let overlapViolations = 0;
      let permutationMismatches = 0;

      for (let seed = 1; seed <= 1000; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, `44x28 F3 s=${seed}`);

        if (lanterns.length < 2) {
          singleLantern += 1;
        }

        for (const lantern of lanterns) {
          if (
            (spawnRoom !== undefined &&
              countUniqueRoomEntries(lantern, spawnRoom) > 0) ||
            (bossRoom !== undefined &&
              countUniqueRoomEntries(lantern, bossRoom) > 0)
          ) {
            bossSpawnEntries += 1;
          }
          const pos0 = getPatrolLanternPosition(lantern);
          if (pos0 !== null) {
            if (
              spawnRoom !== undefined &&
              isRoomIlluminatedFrom(floor, pos0, lantern.lightRadius, spawnRoom)
            ) {
              t0SpawnLit += 1;
            }
            if (
              bossRoom !== undefined &&
              isRoomIlluminatedFrom(floor, pos0, lantern.lightRadius, bossRoom)
            ) {
              t0BossLit += 1;
            }
          }
        }

        if (lanterns.length === 2) {
          if (hasSharedEndpoints(lanterns)) {
            sharedEndpointViolations += 1;
          }
          const l2 = lanterns[1];
          if (l2 !== undefined && isSameRoomMicroLoop(floor, l2)) {
            sameRoomMicroLoops += 1;
          }
          const ov = measureDualLanternOverlap(lanterns);
          if (ov.l2UniqueTiles < 4 || ov.l2UniqueTiles * 20 < ov.l2TotalTiles * 7) {
            overlapViolations += 1;
          }
        }

        if (seed <= 50) {
          const reversedFloor: DungeonFloor = {
            ...floor,
            rooms: [...floor.rooms].reverse(),
          };
          const revLanterns = createPatrolLanterns(reversedFloor);
          if (JSON.stringify(revLanterns) !== JSON.stringify(lanterns)) {
            permutationMismatches += 1;
          }
        }
      }

      expect(singleLantern).toBeLessThanOrEqual(1);
      expect(bossSpawnEntries).toBe(0);
      expect(t0SpawnLit).toBe(0);
      expect(t0BossLit).toBe(0);
      expect(sharedEndpointViolations).toBe(0);
      expect(sameRoomMicroLoops).toBe(0);
      expect(overlapViolations).toBe(0);
      expect(permutationMismatches).toBe(0);
    }, 20_000);
  });

  describe('Issue #2: Compact 3F Lantern 1 avoids Spawn Room traversal and playerPos', () => {
    it('keeps Lantern 1 off playerPos and out of Spawn Room & Boss Hall on 28x20 F3 s=17702 and s=101 with room-order invariance', () => {
      for (const seed of [17702, 101] as const) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        expect(spawnRoom, `28x20 s=${seed} spawnRoom`).toBeDefined();
        expect(bossRoom, `28x20 s=${seed} bossRoom`).toBeDefined();
        if (spawnRoom === undefined || bossRoom === undefined) {
          continue;
        }

        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, `28x20 F3 s=${seed}`);
        const l1 = lanterns[0];
        expect(l1, `28x20 s=${seed} L1`).toBeDefined();
        if (l1 === undefined) {
          continue;
        }

        const stepsOnPlayer = l1.route.some(
          (pt) => pt.x === floor.playerPos.x && pt.y === floor.playerPos.y,
        );
        expect(
          stepsOnPlayer,
          `28x20 s=${seed} L1 must NOT step on playerPos`,
        ).toBe(false);
        expect(
          countUniqueRoomEntries(l1, bossRoom),
          `28x20 s=${seed} L1 boss entries`,
        ).toBe(0);
        expect(
          countUniqueRoomEntries(l1, spawnRoom),
          `28x20 s=${seed} L1 strict 0 spawn entries via single-component avoidance`,
        ).toBe(0);

        const reversedFloor: DungeonFloor = {
          ...floor,
          rooms: [...floor.rooms].reverse(),
        };
        expect(
          createPatrolLanterns(reversedFloor),
          `28x20 s=${seed} room-order permutation invariance`,
        ).toEqual(lanterns);
      }
    });

    it('eliminates playerPos hits and sharply cuts Spawn Room traversal across 200 compact 28x20 3F seeds', () => {
      let playerPosHits = 0;
      let bossRoomEntries = 0;
      let spawnRoomEntries = 0;
      let maxSpawnTiles = 0;
      let sharedEndpointViolations = 0;
      let sameRoomMicroLoops = 0;

      for (let seed = 1; seed <= 200; seed += 1) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, `28x20 F3 s=${seed}`);

        for (const lantern of lanterns) {
          if (
            lantern.route.some(
              (pt) => pt.x === floor.playerPos.x && pt.y === floor.playerPos.y,
            )
          ) {
            playerPosHits += 1;
          }
          if (bossRoom !== undefined && countUniqueRoomEntries(lantern, bossRoom) > 0) {
            bossRoomEntries += 1;
          }
          if (spawnRoom !== undefined) {
            const sHits = countUniqueRoomEntries(lantern, spawnRoom);
            if (sHits > 0) {
              spawnRoomEntries += 1;
              if (sHits > maxSpawnTiles) {
                maxSpawnTiles = sHits;
              }
            }
          }
        }

        if (lanterns.length === 2) {
          if (hasSharedEndpoints(lanterns)) {
            sharedEndpointViolations += 1;
          }
          const l2 = lanterns[1];
          if (l2 !== undefined && isSameRoomMicroLoop(floor, l2)) {
            sameRoomMicroLoops += 1;
          }
        }
      }

      expect(playerPosHits).toBe(0);
      expect(bossRoomEntries).toBe(0);
      expect(spawnRoomEntries).toBeLessThanOrEqual(2);
      expect(maxSpawnTiles).toBeLessThanOrEqual(2);
      expect(sharedEndpointViolations).toBe(0);
      expect(sameRoomMicroLoops).toBe(0);
    }, 20_000);
  });

  describe('Issue #3: Lantern 2 endpoint uniqueness, cross-room patrol, and 6-room compact recovery', () => {
    it('forbids Lantern 2 from sharing an endpoint with Lantern 1 inside selectSecondaryLanternRoute', () => {
      const g = createSyntheticBuilder(40, 14);
      const rSpawn = g.carveRoom(0, 21, 5, 3, 3, 'spawn');
      const rBoss = g.carveRoom(6, 36, 5, 3, 3, 'stairs');
      g.carveRoom(1, 2, 2, 1, 1, 'normal'); // (2,2) -> L1 endpoint 0
      g.carveRoom(3, 22, 2, 1, 1, 'normal'); // (22,2)
      g.carveRoom(4, 26, 2, 1, 1, 'normal'); // (26,2)
      g.carveRoom(5, 37, 2, 1, 1, 'normal'); // (37,2) -> L1 endpoint 1
      g.carveCorridorH(3, 36, 2);
      g.carveCorridorV(22, 3, 4);
      g.carveCorridorV(37, 3, 4);
      g.carveRoom(2, 7, 6, 1, 1, 'normal'); // (7,6)
      g.carveCorridorV(7, 3, 5);
      g.carveCorridorH(2, 6, 6);
      g.carveCorridorV(2, 3, 5);

      const shrines: readonly ShrineNode[] = [
        { id: 's1', pos: { x: 2, y: 3 }, claimed: false },
        { id: 's2', pos: { x: 2, y: 4 }, claimed: false },
        { id: 's3', pos: { x: 2, y: 5 }, claimed: false },
        { id: 's4', pos: { x: 2, y: 6 }, claimed: false },
        { id: 's5', pos: { x: 3, y: 6 }, claimed: false },
        { id: 's6', pos: { x: 4, y: 6 }, claimed: false },
        { id: 's7', pos: { x: 5, y: 6 }, claimed: false },
        { id: 's8', pos: { x: 6, y: 6 }, claimed: false },
      ];
      const floor = g.build(rSpawn.center, rBoss.center, shrines);
      const lanterns = createPatrolLanterns(floor);
      assertClosedStep1Routes(floor, lanterns, 'synthetic shared-endpoint');
      expect(lanterns.length).toBe(2);
      expect(hasSharedEndpoints(lanterns)).toBe(false);

      const reversedFloor: DungeonFloor = {
        ...floor,
        rooms: [...floor.rooms].reverse(),
      };
      expect(createPatrolLanterns(reversedFloor)).toEqual(lanterns);
    });

    it('forbids Lantern 2 from forming a single-room micro-loop inside selectSecondaryLanternRoute', () => {
      const g = createSyntheticBuilder(40, 14);
      const r2 = g.carveRoom(2, 1, 5, 11, 7, 'normal'); // large room x=1..11, y=5..11
      const rSpawn = g.carveRoom(0, 14, 7, 3, 3, 'spawn');
      g.carveCorridorH(12, 13, 8); // 2-tile stub toward spawn
      g.carveCorridorV(6, 2, 4); // clean 3-tile north corridor out of r2
      g.carveRoom(1, 18, 2, 1, 1, 'normal');
      g.carveRoom(3, 24, 2, 1, 1, 'normal');
      g.carveRoom(4, 30, 2, 1, 1, 'normal');
      g.carveRoom(5, 36, 2, 1, 1, 'normal');
      const rBoss = g.carveRoom(6, 35, 6, 3, 3, 'stairs');
      g.carveCorridorH(19, 35, 2);
      g.carveCorridorV(18, 3, 8);
      g.carveCorridorH(17, 18, 8);
      g.carveCorridorV(36, 3, 5);

      const floor = g.build(rSpawn.center, rBoss.center);
      const lanterns = createPatrolLanterns(floor);
      assertClosedStep1Routes(floor, lanterns, 'synthetic same-room micro-loop');
      expect(lanterns.length).toBe(2);

      const l2 = lanterns[1];
      expect(l2).toBeDefined();
      if (l2 !== undefined) {
        expect(isSameRoomMicroLoop(floor, l2)).toBe(false);
        const ep0 = l2.route[0];
        const ep1 = l2.route[Math.floor(l2.route.length / 2)];
        expect(ep0).toBeDefined();
        expect(ep1).toBeDefined();
        if (ep0 !== undefined && ep1 !== undefined) {
          expect(pointInRoom(ep0, r2) && pointInRoom(ep1, r2)).toBe(false);
        }
        const pos0 = getPatrolLanternPosition(l2);
        expect(pos0).not.toBeNull();
        if (pos0 !== null) {
          expect(
            isRoomIlluminatedFrom(floor, pos0, l2.lightRadius, rSpawn),
          ).toBe(false);
          expect(
            isRoomIlluminatedFrom(floor, pos0, l2.lightRadius, rBoss),
          ).toBe(false);
        }
      }

      const reversedFloor: DungeonFloor = {
        ...floor,
        rooms: [...floor.rooms].reverse(),
      };
      expect(createPatrolLanterns(reversedFloor)).toEqual(lanterns);
    });

    it('recovers dual lanterns on real 6-room compact 3F maps (28x20 & 32x22) with strict Boss/Spawn, light, overlap, and permutation safety', () => {
      const cases: readonly (readonly [number, number, number])[] = [
        [28, 20, 3],
        [28, 20, 8],
        [28, 20, 124],
        [32, 22, 23],
        [32, 22, 25],
        [32, 22, 62],
        [32, 22, 64],
      ];

      for (const [width, height, seed] of cases) {
        const label = `${width}x${height} F3 s=${seed}`;
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width,
          height,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        expect(floor.rooms.length, `${label} is 6-room`).toBe(6);

        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, label);
        expect(lanterns.length, `${label} recovers 2 lanterns`).toBe(2);
        expect(hasSharedEndpoints(lanterns), `${label} no shared endpoints`).toBe(
          false,
        );

        for (const lantern of lanterns) {
          if (spawnRoom !== undefined) {
            expect(
              countUniqueRoomEntries(lantern, spawnRoom),
              `${label} ${lantern.id} 0 spawn entries`,
            ).toBe(0);
          }
          if (bossRoom !== undefined) {
            expect(
              countUniqueRoomEntries(lantern, bossRoom),
              `${label} ${lantern.id} 0 boss entries`,
            ).toBe(0);
          }
          const pos0 = getPatrolLanternPosition(lantern);
          expect(pos0, `${label} ${lantern.id} pos0`).not.toBeNull();
          if (pos0 !== null) {
            if (spawnRoom !== undefined) {
              expect(
                isRoomIlluminatedFrom(
                  floor,
                  pos0,
                  lantern.lightRadius,
                  spawnRoom,
                ),
                `${label} ${lantern.id} Turn-0 no spawn leak`,
              ).toBe(false);
            }
            if (bossRoom !== undefined) {
              expect(
                isRoomIlluminatedFrom(
                  floor,
                  pos0,
                  lantern.lightRadius,
                  bossRoom,
                ),
                `${label} ${lantern.id} Turn-0 no boss leak`,
              ).toBe(false);
            }
          }
        }

        const l2 = lanterns[1];
        expect(l2).toBeDefined();
        if (l2 !== undefined) {
          expect(
            isSameRoomMicroLoop(floor, l2),
            `${label} L2 not single-room micro-loop`,
          ).toBe(false);
        }
        const ov = measureDualLanternOverlap(lanterns);
        expect(ov.l2UniqueTiles, `${label} unique >= 4`).toBeGreaterThanOrEqual(
          4,
        );
        expect(
          ov.l2UniqueTiles * 20,
          `${label} distinct >= 35%`,
        ).toBeGreaterThanOrEqual(ov.l2TotalTiles * 7);

        const reversedFloor: DungeonFloor = {
          ...floor,
          rooms: [...floor.rooms].reverse(),
        };
        expect(
          createPatrolLanterns(reversedFloor),
          `${label} room-order permutation invariance`,
        ).toEqual(lanterns);
      }
    });
  });

  describe('Red Team R1 regressions (P1 #1 Turn-0 collision, P1 #2 Turn-0 internal POI avoidance, P2 #4 malformed room count)', () => {
    it('[P1 #1] keeps Lantern 1 and Lantern 2 on distinct Turn-0 tiles even when L1 internal fallback lands on an unused L2 anchor', () => {
      const g = createSyntheticBuilder(32, 14);
      const rSpawn = g.carveRoom(0, 1, 4, 3, 3, 'spawn'); // x=1..3, y=4..6
      const rBoss = g.carveRoom(1, 26, 4, 3, 3, 'stairs'); // x=26..28, y=4..6
      // L1 endpoints both illuminate Spawn/Boss; r1<->r2 = 28 steps (strictly longest pair)
      g.carveRoom(2, 1, 8, 1, 1, 'normal'); // (1,8) -> illuminates rSpawn (dy=2)
      g.carveRoom(3, 27, 9, 1, 1, 'normal'); // (27,9) -> illuminates rBoss (dy=2)
      g.carveCorridorV(1, 7, 9);
      g.carveCorridorH(2, 27, 9);
      g.carveCorridorV(27, 7, 8);
      // Along L1: (1,8) & (1,9) have vertical LOS to rSpawn(1,6); wall at (2,7)-(2,8) makes (2,9)
      // the FIRST unlit internal tile on L1 -> L1 Turn-0 lands at (2,9), which is also L2's unused anchor!
      g.carveRoom(4, 2, 9, 1, 1, 'normal'); // (2,9) -> L1 internal Turn-0 & L2 start anchor
      // L2 opposite anchor (5,5) has open horizontal LOS into rSpawn (3,5) (dx=2 -> lit=true);
      // route (5,5)->(6,5)->(6,12)->(2,12)->(2,9) has d=12 < d(r1,r2)=27 and oppPt=(2,9) === firstStart!
      g.carveRoom(5, 5, 5, 1, 1, 'normal'); // (5,5) -> illuminates rSpawn via open (4,5)
      g.carveCorridorH(4, 4, 5); // clear LOS between rSpawn (3,5) and (5,5)
      g.carveCorridorV(2, 10, 12);
      g.carveCorridorH(3, 6, 12);
      g.carveCorridorV(6, 5, 11);

      const floor = g.build(rSpawn.center, rBoss.center);
      const lanterns = createPatrolLanterns(floor);
      assertClosedStep1Routes(floor, lanterns, 'synthetic Turn-0 collision');
      expect(lanterns.length).toBe(2);

      const pos0 = lanterns[0] !== undefined ? getPatrolLanternPosition(lanterns[0]) : null;
      const pos1 = lanterns[1] !== undefined ? getPatrolLanternPosition(lanterns[1]) : null;
      expect(pos0).not.toBeNull();
      expect(pos1).not.toBeNull();
      if (pos0 !== null && pos1 !== null) {
        expect(
          pos0.x === pos1.x && pos0.y === pos1.y,
          `Turn-0 L1@(${pos0.x},${pos0.y}) and L2@(${pos1.x},${pos1.y}) must be distinct`,
        ).toBe(false);
        expect(isRoomIlluminatedFrom(floor, pos0, 3, rSpawn)).toBe(false);
        expect(isRoomIlluminatedFrom(floor, pos0, 3, rBoss)).toBe(false);
        expect(isRoomIlluminatedFrom(floor, pos1, 3, rSpawn)).toBe(false);
        expect(isRoomIlluminatedFrom(floor, pos1, 3, rBoss)).toBe(false);
      }
    });

    it('[P1 #2] skips static POIs and stairs_down during selectTurn0RouteIndex internal fallback scan', () => {
      const g = createSyntheticBuilder(30, 12);
      const rSpawn = g.carveRoom(0, 1, 4, 3, 3, 'spawn'); // x=1..3, y=4..6
      const rBoss = g.carveRoom(1, 25, 4, 3, 3, 'stairs'); // x=25..27, y=4..6
      g.carveRoom(2, 5, 5, 1, 1, 'normal'); // (5,5) -> illuminates rSpawn
      g.carveRoom(3, 23, 5, 1, 1, 'normal'); // (23,5) -> illuminates rBoss
      g.carveCorridorH(4, 24, 5);

      // First unlit internal tile (7,5) holds a Shrine POI; (8,5) is clean unlit corridor
      const shrines: readonly ShrineNode[] = [
        { id: 'shrine_turn0_block', pos: { x: 7, y: 5 }, claimed: false },
      ];
      const floor = g.build(rSpawn.center, rBoss.center, shrines);
      const lanterns = createPatrolLanterns(floor);
      assertClosedStep1Routes(floor, lanterns, 'synthetic Turn-0 POI skip');
      expect(lanterns.length).toBe(1);

      const pos0 = lanterns[0] !== undefined ? getPatrolLanternPosition(lanterns[0]) : null;
      expect(pos0).not.toBeNull();
      if (pos0 !== null) {
        expect(
          pos0.x === 7 && pos0.y === 5,
          `Turn-0 lantern must not park on static Shrine@(7,5), got (${pos0.x},${pos0.y})`,
        ).toBe(false);
        expect(isRoomIlluminatedFrom(floor, pos0, 3, rSpawn)).toBe(false);
        expect(isRoomIlluminatedFrom(floor, pos0, 3, rBoss)).toBe(false);
      }
    });

    it('[P2 #4] ignores malformed room objects when counting rooms for the 6-room secondary-lantern threshold', () => {
      // 5 valid rooms on a non-boss floor (1 spawn separating west wing [r1,r2,r3] from east wing [r4]):
      // L1 pairs r1<->r2; remaining unused anchors r3 & r4 sit in separate spawn-free components, so
      // selectWithRoomAvoidance(allowSpawnFallback=false) returns null and falls into selectSecondaryLanternRoute.
      // With validRoomCount === 5 < 6 it must stay single-lantern even if malformed rooms are appended.
      const g = createSyntheticBuilder(36, 12);
      const rSpawn = g.carveRoom(0, 16, 4, 3, 3, 'spawn'); // x=16..18, y=4..6
      // West wing: r1, r2 (L1 endpoints) + r3
      g.carveRoom(1, 2, 5, 1, 1, 'normal');
      g.carveRoom(2, 10, 5, 1, 1, 'normal');
      g.carveRoom(3, 6, 9, 1, 1, 'normal');
      g.carveCorridorH(3, 15, 5);
      g.carveCorridorV(6, 6, 8);
      // East wing (across spawn): r4 + 6-tile dead-end corridor far from spawn
      g.carveRoom(4, 24, 5, 1, 1, 'normal');
      g.carveCorridorH(19, 23, 5);
      g.carveCorridorH(25, 32, 5);

      const baseFloor: DungeonFloor = {
        ...g.build(rSpawn.center, { x: 2, y: 5 }),
        isBossFloor: false,
      };
      const cleanLanterns = createPatrolLanterns(baseFloor);
      expect(cleanLanterns.length).toBe(1);

      const malformedRooms = [
        ...baseFloor.rooms,
        {
          id: 98,
          x: 1,
          y: 1,
          width: Number.POSITIVE_INFINITY,
          height: 3,
          kind: 'normal',
          center: { x: 2, y: 2 },
        } as unknown as Room,
        {
          id: 99,
          x: 1,
          y: 1,
          width: '3',
          height: 3,
          kind: 'normal',
          center: { x: 2, y: 2 },
        } as unknown as Room,
      ];
      const pollutedFloor: DungeonFloor = {
        ...baseFloor,
        rooms: malformedRooms,
      };
      expect(createPatrolLanterns(pollutedFloor)).toEqual(cleanLanterns);
    });
  });

  describe('[WORLD-AUD-4.3][P2] Turn-0 endpoint static POI avoidance (L1 & L2) and L1 Boss/Spawn sightline-mask avoidance', () => {
    it('[Defect 1a] avoids parking L1 Turn-0 on static POI or stairs_down endpoints when a clean endpoint or internal tile exists', () => {
      // Subcase 1a-1: route[0] is an unlit 1x1 Shrine, route[halfIndex] is an unlit clean room -> must pick halfIndex
      {
        const g = createSyntheticBuilder(24, 11);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn'); // x=1..3, y=1..3
        const rBoss = g.carveRoom(1, 20, 1, 3, 3, 'stairs'); // x=20..22, y=1..3
        const rShrine = g.carveRoom(2, 2, 7, 1, 1, 'shrine'); // (2,7) unlit Shrine POI
        const rClean = g.carveRoom(3, 18, 7, 3, 3, 'normal'); // center (19,8) unlit clean
        g.carveCorridorH(3, 17, 7);
        g.carveCorridorH(4, 10, 2);
        g.carveCorridorV(10, 2, 7);
        g.carveCorridorH(15, 19, 2);
        g.carveCorridorV(15, 2, 7);

        const floor = g.build(rSpawn.center, rBoss.center, [
          { id: 'shrine_l1_start', pos: rShrine.center, claimed: false },
        ]);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, '1a-1 L1 start POI -> clean opp');
        expect(lanterns.length).toBe(1);
        const pos0 = lanterns[0] !== undefined ? getPatrolLanternPosition(lanterns[0]) : null;
        expect(pos0).toEqual(rClean.center);
      }

      // Subcase 1a-2: BOTH route[0] and route[halfIndex] are unlit 1x1 Shrines -> must pick clean internal tile
      {
        const g = createSyntheticBuilder(24, 11);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn');
        const rBoss = g.carveRoom(1, 20, 1, 3, 3, 'stairs');
        const rShrineA = g.carveRoom(2, 2, 7, 1, 1, 'shrine'); // (2,7)
        const rShrineB = g.carveRoom(3, 18, 7, 1, 1, 'shrine'); // (18,7)
        g.carveCorridorH(3, 17, 7);
        g.carveCorridorH(4, 10, 2);
        g.carveCorridorV(10, 2, 7);
        g.carveCorridorH(15, 19, 2);
        g.carveCorridorV(15, 2, 7);

        const floor = g.build(rSpawn.center, rBoss.center, [
          { id: 'shrine_a', pos: rShrineA.center, claimed: false },
          { id: 'shrine_b', pos: rShrineB.center, claimed: false },
        ]);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, '1a-2 L1 both endpoints POI');
        expect(lanterns.length).toBe(1);
        const pos0 = lanterns[0] !== undefined ? getPatrolLanternPosition(lanterns[0]) : null;
        expect(pos0).not.toBeNull();
        if (pos0 !== null) {
          expect(pos0).not.toEqual(rShrineA.center);
          expect(pos0).not.toEqual(rShrineB.center);
          expect(pos0).toEqual({ x: 3, y: 7 });
        }
      }

      // Subcase 1a-3: route[0] illuminates Spawn, route[halfIndex] is unlit stairs_down (non-boss 3F) -> must pick clean internal tile
      {
        const g = createSyntheticBuilder(24, 10);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn'); // x=1..3, y=1..3
        g.carveRoom(1, 2, 5, 1, 1, 'normal'); // (2,5) illuminates rSpawn via (2,4)
        const rStairs = g.carveRoom(2, 18, 5, 1, 1, 'stairs'); // (18,5) unlit stairs_down
        g.carveCorridorV(2, 4, 4);
        g.carveCorridorH(3, 17, 5);

        const floor: DungeonFloor = {
          ...g.build(rSpawn.center, rStairs.center),
          isBossFloor: false,
        };
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, '1a-3 L1 lit start + stairs opp');
        expect(lanterns.length).toBe(1);
        const pos0 = lanterns[0] !== undefined ? getPatrolLanternPosition(lanterns[0]) : null;
        expect(pos0).not.toBeNull();
        if (pos0 !== null) {
          expect(pos0).not.toEqual(rStairs.center);
          expect(floor.tiles[pos0.y * floor.width + pos0.x]).not.toBe('stairs_down');
          expect(isRoomIlluminatedFrom(floor, pos0, 3, rSpawn)).toBe(false);
        }
      }
    });

    it('[Defect 1b] avoids parking L2 Turn-0 on static POI endpoints across all 3 L2 early-return branches', () => {
      // Subcase 1b-1: !startLit && !oppLit with BOTH L2 endpoints on unlit 1x1 Shrines
      {
        const g = createSyntheticBuilder(34, 16);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn');
        const rBoss = g.carveRoom(1, 30, 1, 3, 3, 'stairs');
        g.carveRoom(2, 1, 13, 1, 1, 'normal'); // L1 start (1,13)
        g.carveRoom(3, 32, 13, 1, 1, 'normal'); // L1 goal (32,13), dist=31
        g.carveCorridorV(1, 4, 12);
        g.carveCorridorV(32, 4, 12);
        g.carveCorridorH(2, 31, 13);

        const rL2A = g.carveRoom(4, 8, 8, 1, 1, 'shrine'); // (8,8) unlit Shrine
        const rL2B = g.carveRoom(5, 20, 8, 1, 1, 'shrine'); // (20,8) unlit Shrine
        g.carveCorridorH(9, 19, 8);
        g.carveCorridorV(16, 9, 12);

        const floor = g.build(rSpawn.center, rBoss.center, [
          { id: 'l2_shrine_a', pos: rL2A.center, claimed: false },
          { id: 'l2_shrine_b', pos: rL2B.center, claimed: false },
        ]);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, '1b-1 L2 both endpoints unlit POI');
        expect(lanterns.length).toBe(2);
        const l2Pos = lanterns[1] !== undefined ? getPatrolLanternPosition(lanterns[1]) : null;
        expect(l2Pos).not.toBeNull();
        if (l2Pos !== null) {
          expect(l2Pos).not.toEqual(rL2A.center);
          expect(l2Pos).not.toEqual(rL2B.center);
          expect(isRoomIlluminatedFrom(floor, l2Pos, 3, rSpawn)).toBe(false);
          expect(isRoomIlluminatedFrom(floor, l2Pos, 3, rBoss)).toBe(false);
        }
      }

      // Subcase 1b-2: !startLit && oppLit && startDistinct where L2 start is unlit Shrine
      {
        const g = createSyntheticBuilder(34, 16);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn');
        const rBoss = g.carveRoom(1, 22, 1, 3, 3, 'stairs'); // x=22..24, y=1..3
        g.carveRoom(2, 1, 13, 1, 1, 'normal'); // L1 start (1,13)
        g.carveRoom(3, 32, 13, 1, 1, 'normal'); // L1 goal (32,13), dist=31
        g.carveCorridorV(1, 4, 12);
        g.carveCorridorH(2, 31, 13);

        const rL2A = g.carveRoom(4, 12, 6, 1, 1, 'shrine'); // (12,6) unlit Shrine (startIdx)
        g.carveRoom(5, 23, 6, 1, 1, 'normal'); // (23,6) illuminates rBoss via (23,4..5) (goalIdx)
        g.carveCorridorV(23, 4, 5);
        g.carveCorridorH(13, 22, 6);
        g.carveCorridorV(16, 7, 12);

        const floor = g.build(rSpawn.center, rBoss.center, [
          { id: 'l2_start_shrine', pos: rL2A.center, claimed: false },
        ]);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, '1b-2 L2 unlit Shrine start + lit opp');
        expect(lanterns.length).toBe(2);
        const l2Pos = lanterns[1] !== undefined ? getPatrolLanternPosition(lanterns[1]) : null;
        expect(l2Pos).not.toBeNull();
        if (l2Pos !== null) {
          expect(l2Pos).not.toEqual(rL2A.center);
          expect(isRoomIlluminatedFrom(floor, l2Pos, 3, rSpawn)).toBe(false);
          expect(isRoomIlluminatedFrom(floor, l2Pos, 3, rBoss)).toBe(false);
        }
      }

      // Subcase 1b-3: startLit && !oppLit && oppDistinct where L2 opp is unlit Shrine
      {
        const g = createSyntheticBuilder(34, 16);
        const rSpawn = g.carveRoom(0, 10, 1, 3, 3, 'spawn'); // x=10..12, y=1..3
        const rBoss = g.carveRoom(1, 30, 1, 3, 3, 'stairs'); // x=30..32, y=1..3
        g.carveRoom(2, 1, 13, 1, 1, 'normal'); // L1 start (1,13)
        g.carveRoom(3, 32, 13, 1, 1, 'normal'); // L1 goal (32,13), dist=31
        g.carveCorridorV(32, 4, 12);
        g.carveCorridorH(2, 31, 13);

        g.carveRoom(4, 11, 6, 1, 1, 'normal'); // (11,6) illuminates rSpawn via (11,4..5) (startIdx)
        const rL2B = g.carveRoom(5, 22, 6, 1, 1, 'shrine'); // (22,6) unlit Shrine (goalIdx)
        g.carveCorridorV(11, 4, 5);
        g.carveCorridorH(12, 21, 6);
        g.carveCorridorV(16, 7, 12);

        const floor = g.build(rSpawn.center, rBoss.center, [
          { id: 'l2_opp_shrine', pos: rL2B.center, claimed: false },
        ]);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, '1b-3 L2 lit start + unlit Shrine opp');
        expect(lanterns.length).toBe(2);
        const l2Pos = lanterns[1] !== undefined ? getPatrolLanternPosition(lanterns[1]) : null;
        expect(l2Pos).not.toBeNull();
        if (l2Pos !== null) {
          expect(l2Pos).not.toEqual(rL2B.center);
          expect(isRoomIlluminatedFrom(floor, l2Pos, 3, rSpawn)).toBe(false);
          expect(isRoomIlluminatedFrom(floor, l2Pos, 3, rBoss)).toBe(false);
        }
      }
    });

    it('[Defect 2] routes Lantern 1 through getAvoidBossSpawnAndLightMask() when a sightline-safe non-Boss/non-Spawn path exists', () => {
      // Synthetic 2a: shorter north corridor leaks rSpawn sightline at (14,6),
      // while south detour at y=11 avoids all Spawn/Boss illumination.
      {
        const g = createSyntheticBuilder(30, 14);
        const rSpawn = g.carveRoom(0, 13, 1, 3, 3, 'spawn'); // x=13..15, y=1..3
        const rBoss = g.carveRoom(1, 25, 1, 3, 3, 'stairs'); // x=25..27, y=1..3
        g.carveRoom(2, 3, 5, 3, 3, 'normal'); // anchor (4,6)
        g.carveRoom(3, 20, 5, 3, 3, 'normal'); // anchor (21,6)
        // Shorter north corridor (leaks Spawn sightline via (14,4..5))
        g.carveCorridorH(6, 19, 6);
        g.carveCorridorV(14, 4, 5);
        // Sightline-safe south detour
        g.carveCorridorV(4, 8, 11);
        g.carveCorridorH(4, 21, 11);
        g.carveCorridorV(21, 8, 11);
        // Connect rBoss cleanly to south detour far from rB
        g.carveCorridorV(26, 4, 11);
        g.carveCorridorH(22, 25, 11);

        const floor = g.build(rSpawn.center, rBoss.center);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, 'Defect 2a L1 sightline detour');
        const l1 = lanterns[0];
        expect(l1).toBeDefined();
        if (l1 !== undefined) {
          for (const pt of l1.route) {
            expect(
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, rSpawn),
              `2a L1 tile (${pt.x},${pt.y}) must NOT illuminate rSpawn`,
            ).toBe(false);
            expect(
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, rBoss),
              `2a L1 tile (${pt.x},${pt.y}) must NOT illuminate rBoss`,
            ).toBe(false);
          }
        }
      }

      // Synthetic 2b: longer anchor pair includes Spawn-leaking anchor (2,5),
      // while clean pair rCleanA<->rCleanB has 0 sightline leaks across its full route.
      {
        const g = createSyntheticBuilder(34, 13);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn'); // x=1..3, y=1..3
        const rBoss = g.carveRoom(1, 29, 1, 3, 3, 'stairs'); // x=29..31, y=1..3
        g.carveRoom(2, 2, 5, 1, 1, 'normal'); // (2,5) illuminates rSpawn via (2,4)
        g.carveRoom(3, 8, 8, 3, 3, 'normal'); // anchor (9,9) clean
        g.carveRoom(4, 22, 8, 3, 3, 'normal'); // anchor (23,9) clean
        g.carveCorridorV(2, 4, 9);
        g.carveCorridorH(3, 7, 9);
        g.carveCorridorH(11, 21, 9);
        g.carveCorridorV(30, 4, 9);
        g.carveCorridorH(25, 29, 9);

        const floor = g.build(rSpawn.center, rBoss.center);
        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, 'Defect 2b L1 clean anchor pair');
        const l1 = lanterns[0];
        expect(l1).toBeDefined();
        if (l1 !== undefined) {
          for (const pt of l1.route) {
            expect(
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, rSpawn),
              `2b L1 tile (${pt.x},${pt.y}) must NOT illuminate rSpawn`,
            ).toBe(false);
            expect(
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, rBoss),
              `2b L1 tile (${pt.x},${pt.y}) must NOT illuminate rBoss`,
            ).toBe(false);
          }
        }
      }

      // Synthetic 2c: room center holds a static Shrine POI (unlit), and its row-major
      // first d=1 neighbor (18,8) illuminates Boss Hall, while (17,9), (19,9), (18,10)
      // are unlit non-POI tiles -> findRoomWalkableAnchor must prefer an unlit non-POI
      // anchor rather than shifting north into Boss sightline (compact 28x20 seeds 61/64/79).
      {
        const g = createSyntheticBuilder(24, 15);
        const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn'); // x=1..3, y=1..3
        const rBoss = g.carveRoom(1, 16, 2, 5, 4, 'stairs'); // x=16..20, y=2..5
        g.carveRoom(2, 6, 8, 3, 3, 'normal'); // x=6..8, y=8..10, center (7,9)
        const rShrine = g.carveRoom(3, 16, 7, 5, 5, 'shrine'); // x=16..20, y=7..11, center (18,9)
        g.carveCorridorV(18, 6, 6);
        g.carveCorridorH(9, 15, 9);
        g.carveCorridorV(2, 4, 9);
        g.carveCorridorH(3, 5, 9);

        const floor = g.build(rSpawn.center, rBoss.center, [
          { id: 'shrine_anchor_shift', pos: rShrine.center, claimed: false },
        ]);
        expect(isRoomIlluminatedFrom(floor, { x: 18, y: 8 }, 3, rBoss)).toBe(true);
        expect(isRoomIlluminatedFrom(floor, { x: 17, y: 9 }, 3, rBoss)).toBe(false);

        const lanterns = createPatrolLanterns(floor);
        assertClosedStep1Routes(floor, lanterns, 'Defect 2c POI anchor shift avoids Boss sightline');
        const l1 = lanterns[0];
        expect(l1).toBeDefined();
        if (l1 !== undefined) {
          for (const pt of l1.route) {
            expect(
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, rSpawn),
              `2c L1 tile (${pt.x},${pt.y}) must NOT illuminate rSpawn`,
            ).toBe(false);
            expect(
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, rBoss),
              `2c L1 tile (${pt.x},${pt.y}) must NOT illuminate rBoss`,
            ).toBe(false);
          }
          const ep0 = l1.route[0];
          const ep1 = l1.route[Math.floor(l1.route.length / 2)];
          expect(ep0).not.toEqual(rShrine.center);
          expect(ep1).not.toEqual(rShrine.center);
        }
        const reversedFloor: DungeonFloor = {
          ...floor,
          rooms: [...floor.rooms].reverse(),
        };
        expect(createPatrolLanterns(reversedFloor)).toEqual(lanterns);
      }
    });

    it('[Defect 2 sweep] achieves 0 avoidable L1 Boss/Spawn mid-path sightline leaks across 200 standard 44x28 and 200 compact 28x20 3F seeds', () => {
      const checkAvoidableL1Leak = (floor: DungeonFloor): boolean => {
        const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        if (spawnRoom === undefined || bossRoom === undefined) {
          return false;
        }
        const lanterns = createPatrolLanterns(floor);
        const l1 = lanterns[0];
        if (l1 === undefined) {
          return false;
        }
        const l1Leaks = l1.route.some(
          (pt) =>
            isRoomIlluminatedFrom(floor, pt, l1.lightRadius, spawnRoom) ||
            isRoomIlluminatedFrom(floor, pt, l1.lightRadius, bossRoom),
        );
        if (!l1Leaks) {
          return false;
        }
        // Check if ANY two non-spawn/non-boss room walkable anchors have a sightline-safe path
        const { width, height, tiles } = floor;
        const total = width * height;
        const safeWalkable = new Uint8Array(total);
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const idx = y * width + x;
            const t = tiles[idx];
            if (t === undefined || t === 'wall') {
              continue;
            }
            const pt = { x, y };
            if (
              pointInRoom(pt, spawnRoom) ||
              pointInRoom(pt, bossRoom) ||
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, spawnRoom) ||
              isRoomIlluminatedFrom(floor, pt, l1.lightRadius, bossRoom)
            ) {
              continue;
            }
            safeWalkable[idx] = 1;
          }
        }
        const roomSafeIndices: number[] = [];
        for (const r of floor.rooms) {
          if (r.kind === 'spawn' || r.kind === 'stairs') {
            continue;
          }
          const cIdx = r.center.y * width + r.center.x;
          if (safeWalkable[cIdx] === 1) {
            roomSafeIndices.push(cIdx);
          }
        }
        if (roomSafeIndices.length < 2) {
          return false;
        }
        const safeRoomSet = new Set<number>(roomSafeIndices);
        const dirs = [
          [0, -1],
          [1, 0],
          [0, 1],
          [-1, 0],
        ] as const;
        for (const startIdx of roomSafeIndices) {
          const visited = new Uint8Array(total);
          visited[startIdx] = 1;
          const q: number[] = [startIdx];
          let head = 0;
          while (head < q.length) {
            const cur = q[head++];
            if (cur === undefined) {
              break;
            }
            if (cur !== startIdx && safeRoomSet.has(cur)) {
              return true;
            }
            const cx = cur % width;
            const cy = (cur - cx) / width;
            for (const [dx, dy] of dirs) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
                continue;
              }
              const nxt = ny * width + nx;
              if (visited[nxt] === 0 && safeWalkable[nxt] === 1) {
                visited[nxt] = 1;
                q.push(nxt);
              }
            }
          }
        }
        return false;
      };

      let avoidableStdLeaks = 0;
      let avoidableCompactLeaks = 0;
      for (let seed = 1; seed <= 200; seed += 1) {
        const stdFloor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        if (checkAvoidableL1Leak(stdFloor)) {
          avoidableStdLeaks += 1;
        }
        const compactFloor = generateDungeonFloor(createCursorRng(seed), {
          width: 28,
          height: 20,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        if (checkAvoidableL1Leak(compactFloor)) {
          avoidableCompactLeaks += 1;
        }
      }

      expect(avoidableStdLeaks).toBe(0);
      expect(avoidableCompactLeaks).toBe(0);
    }, 20_000);
  });
});
