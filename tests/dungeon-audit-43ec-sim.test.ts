import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  applyPatrolLanternVisibility,
  createPatrolLanterns,
  generateDungeonFloor,
  movePlayer,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import { countRoomDoorways } from '../src/sim/dungeon/generator';
import type {
  Direction,
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  PatrolLanternNode,
  Point,
  Room,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function pointInRoom(p: Point, r: Room): boolean {
  return (
    p.x >= r.x &&
    p.x < r.x + r.width &&
    p.y >= r.y &&
    p.y < r.y + r.height
  );
}

const ALL_SIX_FLAGS = {
  useFloorProfile: true,
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
} as const satisfies DungeonConfig;

function maxBossHallPerimeterRun(floor: DungeonFloor): {
  readonly maxRun: number;
  readonly north: number;
  readonly south: number;
  readonly west: number;
  readonly east: number;
} {
  const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
  if (bossRoom === undefined) {
    return { maxRun: 0, north: 0, south: 0, west: 0, east: 0 };
  }
  const isOpen = (x: number, y: number): boolean =>
    x >= 0 &&
    x < floor.width &&
    y >= 0 &&
    y < floor.height &&
    floor.tiles[y * floor.width + x] !== 'wall';
  const scanLine = (coords: readonly Point[]): number => {
    let best = 0;
    let cur = 0;
    for (const c of coords) {
      if (isOpen(c.x, c.y)) {
        cur += 1;
        if (cur > best) best = cur;
      } else {
        cur = 0;
      }
    }
    return best;
  };
  const northCoords: Point[] = [];
  const southCoords: Point[] = [];
  for (let x = bossRoom.x; x < bossRoom.x + bossRoom.width; x += 1) {
    northCoords.push({ x, y: bossRoom.y - 1 });
    southCoords.push({ x, y: bossRoom.y + bossRoom.height });
  }
  const westCoords: Point[] = [];
  const eastCoords: Point[] = [];
  for (let y = bossRoom.y; y < bossRoom.y + bossRoom.height; y += 1) {
    westCoords.push({ x: bossRoom.x - 1, y });
    eastCoords.push({ x: bossRoom.x + bossRoom.width, y });
  }
  const north = scanLine(northCoords);
  const south = scanLine(southCoords);
  const west = scanLine(westCoords);
  const east = scanLine(eastCoords);
  return {
    maxRun: Math.max(north, south, west, east),
    north,
    south,
    west,
    east,
  };
}

function findTurn1InvisibleBossAggroInSpawn(floor: DungeonFloor): readonly string[] {
  const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
  const boss = floor.encounters.find((e) => e.tier === 'boss');
  if (spawnRoom === undefined || boss === undefined) {
    return [];
  }
  const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
  const hits: string[] = [];
  for (const dir of dirs) {
    const moveRes = movePlayer(floor, dir);
    if (!moveRes.moved) continue;
    if (!pointInRoom(moveRes.floor.playerPos, spawnRoom)) continue;
    const bossIdx = boss.pos.y * moveRes.floor.width + boss.pos.x;
    if (moveRes.floor.visible[bossIdx] === true) continue;
    const adv = advanceEncounters(moveRes.floor);
    const bossAfter = adv.floor.encounters.find((e) => e.id === boss.id);
    if (bossAfter?.aiState === 'chasing') {
      hits.push(
        `dir=${dir} step=(${moveRes.floor.playerPos.x},${moveRes.floor.playerPos.y}) boss=(${boss.pos.x},${boss.pos.y}) vis=false`,
      );
    }
  }
  return hits;
}

function classifyBossHallPillarArchetype(floor: DungeonFloor): string {
  const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
  if (bossRoom === undefined) return 'none';
  const relPillars: string[] = [];
  for (let y = bossRoom.y + 1; y < bossRoom.y + bossRoom.height - 1; y += 1) {
    for (let x = bossRoom.x + 1; x < bossRoom.x + bossRoom.width - 1; x += 1) {
      if (floor.tiles[y * floor.width + x] === 'wall') {
        const dx = x - bossRoom.x;
        const dy = y - bossRoom.y;
        const symDx = Math.min(dx, bossRoom.width - 1 - dx);
        const symDy = Math.min(dy, bossRoom.height - 1 - dy);
        relPillars.push(`${symDx},${symDy}`);
      }
    }
  }
  relPillars.sort();
  return `n=${relPillars.length}:[${relPillars.join('|')}]`;
}

function measureDualLanternOverlap(
  lanterns: readonly PatrolLanternNode[],
): {
  readonly l2UniqueTiles: number;
  readonly l2TotalTiles: number;
  readonly sharedTiles: number;
  readonly overlapRatio: number;
} {
  const l1 = lanterns[0];
  const l2 = lanterns[1];
  if (l1 === undefined || l2 === undefined) {
    return { l2UniqueTiles: 0, l2TotalTiles: 0, sharedTiles: 0, overlapRatio: 0 };
  }
  const set1 = new Set<string>(l1.route.map((p) => `${p.x},${p.y}`));
  const set2 = new Set<string>(l2.route.map((p) => `${p.x},${p.y}`));
  let sharedTiles = 0;
  for (const key of set2) {
    if (set1.has(key)) {
      sharedTiles += 1;
    }
  }
  const l2TotalTiles = set2.size;
  const l2UniqueTiles = l2TotalTiles - sharedTiles;
  const overlapRatio = l2TotalTiles > 0 ? sharedTiles / l2TotalTiles : 0;
  return { l2UniqueTiles, l2TotalTiles, sharedTiles, overlapRatio };
}

function lanternEntersRoom(lantern: PatrolLanternNode, room: Room): boolean {
  return lantern.route.some((p) => pointInRoom(p, room));
}

describe('Audit 43eced51 Simulation Fixes (#4, #5, #6, #7)', () => {
  describe('Finding #4 [P1]: 3F/5F Boss Hall perimeter walls free of 2-3 wide corridor gashes', () => {
    it('eliminates 2+-wide Boss Hall perimeter wall gashes on verified repro seeds (44x28 F3 s=4,9,59 & F5 s=1,17,18,20,41)', () => {
      const repros: readonly (readonly [number, number])[] = [
        [3, 4],
        [3, 9],
        [3, 59],
        [5, 1],
        [5, 17],
        [5, 18],
        [5, 20],
        [5, 41],
      ];

      for (const [floorIndex, seed] of repros) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          ...ALL_SIX_FLAGS,
        });
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `44x28 F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`).toBe(true);

        const gash = maxBossHallPerimeterRun(floor);
        expect(
          gash.maxRun,
          `44x28 F${floorIndex} s=${seed} Boss Hall perimeter run=${JSON.stringify(gash)}`,
        ).toBeLessThanOrEqual(1);

        const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
        expect(bossRoom).toBeDefined();
        if (bossRoom !== undefined) {
          expect(
            countRoomDoorways(floor.tiles, floor.width, floor.height, bossRoom),
            `44x28 F${floorIndex} s=${seed} Boss Hall doorway count`,
          ).toBeGreaterThanOrEqual(1);
        }
      }
    });

    it('keeps 0/1600 2+-wide Boss Hall perimeter gashes and 0 validator errors across 3F & 5F on 44x28, 36x24, 28x20, 24x18 (200 seeds each)', () => {
      const gashViolations: string[] = [];
      const valErrors: string[] = [];
      let totalFloors = 0;

      for (const [width, height] of [
        [44, 28],
        [36, 24],
        [28, 20],
        [24, 18],
      ] as const) {
        for (const floorIndex of [3, 5] as const) {
          for (let seed = 1; seed <= 200; seed += 1) {
            totalFloors += 1;
            const floor = generateDungeonFloor(createCursorRng(seed), {
              width,
              height,
              floorIndex,
              ...ALL_SIX_FLAGS,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              valErrors.push(`${width}x${height} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
            }
            const gash = maxBossHallPerimeterRun(floor);
            if (gash.maxRun >= 2) {
              gashViolations.push(
                `${width}x${height} F${floorIndex} s=${seed}: maxRun=${gash.maxRun} (${JSON.stringify(gash)})`,
              );
            }
          }
        }
      }

      expect(totalFloors).toBe(1600);
      expect(valErrors).toEqual([]);
      expect(
        gashViolations,
        `Found ${gashViolations.length}/1600 2+-wide Boss Hall gashes (first 10): ${gashViolations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });

    it('keeps legacy useFloorProfile: false (44x28) completely untouched and deterministic', () => {
      for (const floorIndex of [1, 3, 5] as const) {
        for (const seed of [1, 9, 59]) {
          const a = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            useFloorProfile: false,
          });
          const b = generateDungeonFloor(createCursorRng(seed), {
            width: 44,
            height: 28,
            floorIndex,
            useFloorProfile: false,
          });
          expect(a).toEqual(b);
          expect(validateDungeonFloor(a).errors).toEqual([]);
        }
      }
    });
  });

  describe('Finding #5 [P1]: 5F bell_echo zero Turn-1 invisible Boss aggro inside spawnRoom on compact grids', () => {
    it('prevents Turn-1 invisible Boss aggro inside spawnRoom on verified 28x20 (s=25,75,82,85) and 24x18 (s=1,5,13,18,33,39) repro seeds with zero RNG drift', () => {
      const repros: readonly (readonly [number, number, number])[] = [
        [28, 20, 25],
        [28, 20, 75],
        [28, 20, 82],
        [28, 20, 85],
        [24, 18, 1],
        [24, 18, 5],
        [24, 18, 13],
        [24, 18, 18],
        [24, 18, 33],
        [24, 18, 39],
      ];

      for (const [width, height, seed] of repros) {
        const rngAll = createCursorRng(seed);
        const floor = generateDungeonFloor(rngAll, {
          width,
          height,
          floorIndex: 5,
          ...ALL_SIX_FLAGS,
        });
        const rngBase = createCursorRng(seed);
        const baseFloor = generateDungeonFloor(rngBase, {
          width,
          height,
          floorIndex: 5,
          useFloorProfile: true,
        });

        expect(rngAll.nextInt(0, 1_000_000), `${width}x${height} F5 s=${seed} zero RNG drift`).toBe(
          rngBase.nextInt(0, 1_000_000),
        );
        expect(validateDungeonFloor(floor, { requireBossHall: true }).errors).toEqual([]);
        expect(validateDungeonFloor(baseFloor, { requireBossHall: true }).errors).toEqual([]);

        // Turn-0 safety remains intact
        const t0 = advanceEncounters(floor);
        expect(
          t0.floor.encounters.filter((e) => e.aiState === 'chasing'),
          `${width}x${height} F5 s=${seed} Turn-0 chasing encounters`,
        ).toEqual([]);

        // Turn-1 cardinal step inside spawnRoom must never wake Boss invisibly
        const hitsAll = findTurn1InvisibleBossAggroInSpawn(floor);
        expect(
          hitsAll,
          `${width}x${height} F5 s=${seed} (all6) Turn-1 invisible Boss aggro`,
        ).toEqual([]);
        const hitsBase = findTurn1InvisibleBossAggroInSpawn(baseFloor);
        expect(
          hitsBase,
          `${width}x${height} F5 s=${seed} (base) Turn-1 invisible Boss aggro`,
        ).toEqual([]);
      }
    });

    it('keeps 0 Turn-1 invisible Boss aggro inside spawnRoom across 300 seeds each of 28x20 and 24x18 5F floors', () => {
      const violations: string[] = [];
      const valErrors: string[] = [];
      let checked = 0;

      for (const [width, height] of [
        [28, 20],
        [24, 18],
      ] as const) {
        for (let seed = 1; seed <= 300; seed += 1) {
          checked += 1;
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width,
            height,
            floorIndex: 5,
            ...ALL_SIX_FLAGS,
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          if (!val.ok) {
            valErrors.push(`${width}x${height} F5 s=${seed}: ${val.errors.join(' | ')}`);
          }
          const hits = findTurn1InvisibleBossAggroInSpawn(floor);
          if (hits.length > 0) {
            violations.push(`${width}x${height} F5 s=${seed}: ${hits.join(', ')}`);
          }
        }
      }

      expect(checked).toBe(600);
      expect(valErrors).toEqual([]);
      expect(
        violations,
        `Found ${violations.length}/600 Turn-1 invisible Boss aggro inside spawnRoom (first 10): ${violations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #6 [P2]: 5F twin_wing_gallery symmetric pillar diversity on even-sized halls (10x8 & 12x8)', () => {
    it('produces >= 3 distinct valid symmetric pillar layouts for 10x8 and 12x8 5F Boss Halls across 200 seeds with zero RNG drift and base/trial tile parity', () => {
      const layoutsByDim = new Map<string, Map<string, number>>();
      const valErrors: string[] = [];
      const tileMismatches: string[] = [];
      const rngDrifts: string[] = [];

      for (let seed = 1; seed <= 200; seed += 1) {
        const rngBase = createCursorRng(seed);
        const baseFloor = generateDungeonFloor(rngBase, {
          width: 44,
          height: 28,
          floorIndex: 5,
          useFloorProfile: true,
        });
        const rngTrial = createCursorRng(seed);
        const trialFloor = generateDungeonFloor(rngTrial, {
          width: 44,
          height: 28,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeTraps: true,
        });

        if (rngBase.nextInt(0, 1_000_000) !== rngTrial.nextInt(0, 1_000_000)) {
          rngDrifts.push(`s=${seed}`);
        }
        if (
          baseFloor.tiles.length !== trialFloor.tiles.length ||
          baseFloor.tiles.some((t, i) => t !== trialFloor.tiles[i])
        ) {
          tileMismatches.push(`s=${seed}`);
        }

        const val = validateDungeonFloor(trialFloor, { requireBossHall: true });
        if (!val.ok) {
          valErrors.push(`F5 s=${seed}: ${val.errors.join(' | ')}`);
        }
        expect(val.metrics.stairsRoomPillarCount).toBeGreaterThanOrEqual(4);

        const bossRoom = trialFloor.rooms.find((r) => r.kind === 'stairs');
        if (bossRoom === undefined) continue;
        const dimKey = `${bossRoom.width}x${bossRoom.height}`;
        let archCounts = layoutsByDim.get(dimKey);
        if (archCounts === undefined) {
          archCounts = new Map<string, number>();
          layoutsByDim.set(dimKey, archCounts);
        }
        const arch = classifyBossHallPillarArchetype(trialFloor);
        archCounts.set(arch, (archCounts.get(arch) ?? 0) + 1);
      }

      expect(valErrors).toEqual([]);
      expect(rngDrifts).toEqual([]);
      expect(tileMismatches).toEqual([]);

      const layouts10x8 = layoutsByDim.get('10x8') ?? new Map<string, number>();
      const layouts12x8 = layoutsByDim.get('12x8') ?? new Map<string, number>();
      expect(
        layouts10x8.size,
        `5F 10x8 Boss Hall pillar archetypes: ${JSON.stringify(Object.fromEntries(layouts10x8))}`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        layouts12x8.size,
        `5F 12x8 Boss Hall pillar archetypes: ${JSON.stringify(Object.fromEntries(layouts12x8))}`,
      ).toBeGreaterThanOrEqual(3);
    });
  });

  describe('Finding #7 [P2]: 3F Patrol Lanterns avoid Boss Hall & Spawn traversal and reduce dual-route overlap', () => {
    it('prevents Lantern 2 from duplicating Lantern 1 on 24x18 F3 s=165 and 44x28 F3 s=124', () => {
      const repros: readonly (readonly [number, number, number])[] = [
        [24, 18, 165],
        [44, 28, 124],
      ];

      for (const [width, height, seed] of repros) {
        const floor = generateDungeonFloor(createCursorRng(seed), {
          width,
          height,
          floorIndex: 3,
          ...ALL_SIX_FLAGS,
        });
        const lanterns = createPatrolLanterns(floor);
        expect(lanterns.length, `${width}x${height} F3 s=${seed} lantern count`).toBe(2);

        const overlap = measureDualLanternOverlap(lanterns);
        expect(
          overlap.l2UniqueTiles,
          `${width}x${height} F3 s=${seed} Lantern 2 unique tiles (${JSON.stringify(overlap)})`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          overlap.overlapRatio,
          `${width}x${height} F3 s=${seed} Lantern 2 overlap ratio (${JSON.stringify(overlap)})`,
        ).toBeLessThan(0.8);
      }
    });

    it('drastically eliminates Boss Hall & Spawn traversal and 100% dual-route overlap across 44x28, 28x20, 24x18 F3 (200 seeds each)', () => {
      const summary: string[] = [];
      for (const [width, height, maxBossRate, maxSpawnRate] of [
        [44, 28, 0.02, 0.05],
        [28, 20, 0.05, 0.30],
        [24, 18, 0.15, 0.30],
      ] as const) {
        let total = 0;
        let bossTraversalCount = 0;
        let spawnTraversalCount = 0;
        let l1Spawn = 0;
        let l2Spawn = 0;
        let l1Boss = 0;
        let l2Boss = 0;
        let twoLanterns = 0;
        let fullOverlapCount = 0;
        let highOverlapCount = 0;
        let bossTurn0LeakCount = 0;

        for (let seed = 1; seed <= 200; seed += 1) {
          total += 1;
          const floor = generateDungeonFloor(createCursorRng(seed), {
            width,
            height,
            floorIndex: 3,
            ...ALL_SIX_FLAGS,
          });
          const lanterns = createPatrolLanterns(floor);
          expect(lanterns.length, `${width}x${height} F3 s=${seed}`).toBeGreaterThanOrEqual(1);
          if (lanterns.length === 2) twoLanterns += 1;

          // Verify every route remains a valid closed step-1 walkable loop
          for (const lantern of lanterns) {
            expect(lantern.route.length).toBeGreaterThanOrEqual(2);
            for (let i = 0; i < lantern.route.length; i += 1) {
              const cur = lantern.route[i];
              const nxt = lantern.route[(i + 1) % lantern.route.length];
              expect(cur).toBeDefined();
              expect(nxt).toBeDefined();
              if (cur === undefined || nxt === undefined) continue;
              expect(floor.tiles[cur.y * floor.width + cur.x]).not.toBe('wall');
              expect(Math.abs(cur.x - nxt.x) + Math.abs(cur.y - nxt.y)).toBe(1);
            }
          }

          const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
          const spawnRoom = floor.rooms.find((r) => r.kind === 'spawn');
          if (bossRoom !== undefined) {
            if (lanterns[0] !== undefined && lanternEntersRoom(lanterns[0], bossRoom)) l1Boss += 1;
            if (lanterns[1] !== undefined && lanternEntersRoom(lanterns[1], bossRoom)) l2Boss += 1;
            if (lanterns.some((l) => lanternEntersRoom(l, bossRoom))) bossTraversalCount += 1;
          }
          if (spawnRoom !== undefined) {
            if (lanterns[0] !== undefined && lanternEntersRoom(lanterns[0], spawnRoom)) l1Spawn += 1;
            if (lanterns[1] !== undefined && lanternEntersRoom(lanterns[1], spawnRoom)) l2Spawn += 1;
            if (lanterns.some((l) => lanternEntersRoom(l, spawnRoom))) spawnTraversalCount += 1;
          }
          if (lanterns.length === 2) {
            const ov = measureDualLanternOverlap(lanterns);
            if (ov.l2UniqueTiles === 0) {
              fullOverlapCount += 1;
            }
            if (ov.overlapRatio >= 0.9) {
              highOverlapCount += 1;
            }
          }
          const bossEnc = floor.encounters.find((e) => e.tier === 'boss');
          if (bossEnc !== undefined) {
            const lit = applyPatrolLanternVisibility(floor, lanterns);
            if (lit.visible[bossEnc.pos.y * floor.width + bossEnc.pos.x] === true) {
              bossTurn0LeakCount += 1;
            }
          }
        }

        summary.push(
          `${width}x${height}: boss=${bossTraversalCount}/${total}(L1=${l1Boss},L2=${l2Boss}) spawn=${spawnTraversalCount}/${total}(L1=${l1Spawn},L2=${l2Spawn}) 2L=${twoLanterns} fullOv=${fullOverlapCount} hiOv=${highOverlapCount} t0Leak=${bossTurn0LeakCount}`,
        );

        expect(
          bossTraversalCount / total,
          `${width}x${height} F3 Boss Hall traversal [${summary.join(' || ')}]`,
        ).toBeLessThanOrEqual(maxBossRate);
        expect(
          spawnTraversalCount / total,
          `${width}x${height} F3 Spawn traversal [${summary.join(' || ')}]`,
        ).toBeLessThanOrEqual(maxSpawnRate);
        expect(
          fullOverlapCount,
          `${width}x${height} F3 100% dual-lantern overlap [${summary.join(' || ')}]`,
        ).toBe(0);
        expect(
          highOverlapCount / total,
          `${width}x${height} F3 >=90% dual-lantern overlap [${summary.join(' || ')}]`,
        ).toBeLessThanOrEqual(0.05);
        expect(
          bossTurn0LeakCount / total,
          `${width}x${height} F3 Boss Turn-0 visibility leaks [${summary.join(' || ')}]`,
        ).toBeLessThan(0.05);
      }
    });
  });
});
