import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  applyPatrolLanternVisibility,
  computeVisible,
  findPath,
  generateDungeonFloor,
  updateFloorVisibility,
  validateDungeonFloor,
} from '../src/sim/dungeon';
import {
  chooseBossSafeCorridorPoints,
  collectTwoBendCorridorPoints,
  computeEffectiveExternalGuardWalkDist,
  countRoomDoorways,
} from '../src/sim/dungeon/generator';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  PatrolLanternNode,
  Point,
  Room,
  TileKind,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

function createMulberryRng(seed: number): DungeonRng {
  let state = seed >>> 0;
  const nextUint32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextFloat(): number {
      return nextUint32() / 0x1_0000_0000;
    },
    nextInt(min: number, maxInclusive: number): number {
      if (maxInclusive <= min) return min;
      return min + (nextUint32() % (maxInclusive - min + 1));
    },
  };
}

function createCursorRng(seed: number): DungeonRng {
  return createRngCursor(createRngState(seed));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreeze(prop);
    }
  }
  return value;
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

function makeSyntheticFloor(
  rows: readonly string[],
  playerPos: Point,
  options: {
    readonly floorIndex: number;
    readonly visionRadius: number;
    readonly encounters: readonly EncounterNode[];
    readonly isBossFloor?: boolean;
  },
): DungeonFloor {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  let stairsPos: Point = { x: Math.max(1, width - 2), y: Math.max(1, height - 2) };
  for (let y = 0; y < height; y += 1) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x += 1) {
      const ch = row[x];
      if (ch === '#') {
        tiles.push('wall');
      } else if (ch === ',') {
        tiles.push('corridor');
      } else if (ch === '>') {
        tiles.push('stairs_down');
        stairsPos = { x, y };
      } else {
        tiles.push('floor');
      }
    }
  }
  const total = width * height;
  const isBossFloor = options.isBossFloor ?? false;
  const base: DungeonFloor = {
    width,
    height,
    floorIndex: options.floorIndex,
    isBossFloor,
    stairsUnlocked: !isBossFloor,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: Math.max(1, width - 2),
        height: Math.max(1, height - 2),
        center: playerPos,
        kind: 'spawn',
      },
    ],
    playerPos,
    stairsPos,
    encounters: options.encounters,
    shrines: [],
    visionRadius: options.visionRadius,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };
  return updateFloorVisibility(base);
}

describe('Audit 58015cfb Simulation Fixes (#5, #1, #3, #4)', () => {
  describe('Finding #5 [P1]: Step 7 excludes Boss Hall from wild non-boss spawns', () => {
    it('keeps 28x20 F3 s=18 and F5 s=22 free of non-boss wild encounters inside the Boss Hall', () => {
      for (const [floorIndex, seed] of [
        [3, 18],
        [5, 22],
      ] as const) {
        for (const allFlags of [false, true]) {
          const floor = generateDungeonFloor(createMulberryRng(seed), {
            width: 28,
            height: 20,
            floorIndex,
            useFloorProfile: true,
            ...(allFlags
              ? {
                  includeSanctuary: true,
                  includeVault: true,
                  includeAltar: true,
                  includeEliteTrial: true,
                  includeTraps: true,
                  includeSecretRoom: true,
                }
              : {}),
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          expect(val.ok, `28x20 F${floorIndex} s=${seed} allFlags=${String(allFlags)}: ${val.errors.join('; ')}`).toBe(true);

          const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
          expect(bossRoom).toBeDefined();
          if (bossRoom === undefined) continue;
          const bossCount = floor.encounters.filter(
            (e) => e.tier === 'boss' && pointInRoom(e.pos, bossRoom),
          ).length;
          expect(bossCount).toBe(1);

          const wildsInBossHall = floor.encounters.filter(
            (e) => e.tier !== 'boss' && pointInRoom(e.pos, bossRoom),
          );
          expect(
            wildsInBossHall,
            `28x20 F${floorIndex} s=${seed} allFlags=${String(allFlags)} spawned wild(s) in Boss Hall`,
          ).toEqual([]);
        }
      }
    });

    it('eliminates Step 7 wild spawns inside 3F/5F Boss Halls across 200 seeds each on 28x20, 24x18, and 22x16', () => {
      const violations: string[] = [];
      const validationErrors: string[] = [];
      let checkedFloors = 0;

      for (const [width, height] of [
        [28, 20],
        [24, 18],
        [22, 16],
      ] as const) {
        for (const floorIndex of [3, 5] as const) {
          for (let seed = 1; seed <= 200; seed += 1) {
            checkedFloors += 1;
            const floor = generateDungeonFloor(createMulberryRng(seed), {
              width,
              height,
              floorIndex,
              useFloorProfile: true,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              validationErrors.push(`${width}x${height} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
            }
            const bossRoom = floor.rooms.find((r) => r.kind === 'stairs');
            if (bossRoom === undefined) continue;
            const wilds = floor.encounters.filter(
              (e) => e.tier !== 'boss' && pointInRoom(e.pos, bossRoom),
            );
            if (wilds.length > 0) {
              violations.push(
                `${width}x${height} F${floorIndex} s=${seed}: ${wilds.map((e) => `${e.id}(${e.tier})`).join(',')}`,
              );
            }
          }
        }
      }

      expect(checkedFloors).toBe(1200);
      expect(validationErrors).toEqual([]);
      expect(
        violations,
        `Found ${violations.length} floors with Step 7 wilds in Boss Hall (first 10): ${violations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #1 [P1]: Boss Hall perimeter walls protected from tangential corridor gashes', () => {
    it('eliminates >= 4-tile Boss Hall perimeter gashes on F3 s=1, F5 s=4, and F5 s=31 (44x28, useFloorProfile: true)', () => {
      for (const [floorIndex, seed] of [
        [3, 1],
        [5, 4],
        [5, 31],
      ] as const) {
        const floor = generateDungeonFloor(createMulberryRng(seed), {
          width: 44,
          height: 28,
          floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `F${floorIndex} s=${seed}: ${val.errors.join('; ')}`).toBe(true);

        const gash = maxBossHallPerimeterRun(floor);
        expect(
          gash.maxRun,
          `F${floorIndex} s=${seed} Boss Hall perimeter gash=${JSON.stringify(gash)}`,
        ).toBeLessThan(4);
      }
    });

    it('eliminates >= 4-tile Boss Hall perimeter gashes across 200 seeds each of 3F and 5F on 44x28 and 28x20 while keeping 100% validity and >=95% detour loops', () => {
      const gashViolations: string[] = [];
      const validationErrors: string[] = [];
      let totalFloors = 0;
      let loopsCount = 0;

      for (const [width, height] of [
        [44, 28],
        [28, 20],
      ] as const) {
        for (const floorIndex of [3, 5] as const) {
          for (let seed = 1; seed <= 200; seed += 1) {
            totalFloors += 1;
            const floor = generateDungeonFloor(createMulberryRng(seed), {
              width,
              height,
              floorIndex,
              useFloorProfile: true,
              includeSanctuary: true,
              includeVault: true,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              validationErrors.push(`${width}x${height} F${floorIndex} s=${seed}: ${val.errors.join(' | ')}`);
            }
            if (val.metrics.hasDetourLoop) {
              loopsCount += 1;
            }
            const gash = maxBossHallPerimeterRun(floor);
            if (gash.maxRun >= 4) {
              gashViolations.push(
                `${width}x${height} F${floorIndex} s=${seed}: maxRun=${gash.maxRun} (${JSON.stringify(gash)})`,
              );
            }
          }
        }
      }

      expect(totalFloors).toBe(800);
      expect(validationErrors).toEqual([]);
      expect(loopsCount / totalFloors).toBeGreaterThanOrEqual(0.95);
      expect(
        gashViolations,
        `Found ${gashViolations.length}/800 Boss Hall >=4-tile gashes (first 10): ${gashViolations.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });
  });

  describe('Finding #3 [P1]: 5F bell_echo Boss (aggroRadius=8 > visionRadius=7) aggros at unobstructed dist 8', () => {
    it('wakes 5F bell_echo Boss at unobstructed dist 8 on F5 s=4 and F5 s=2 even when beyond floor.visionRadius=7', () => {
      for (const seed of [2, 4]) {
        const base = generateDungeonFloor(createMulberryRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const boss = base.encounters.find((e) => e.tier === 'boss');
        expect(boss, `F5 s=${seed} boss`).toBeDefined();
        if (boss === undefined) continue;
        expect(base.visionRadius).toBe(7);
        expect(boss.aggroRadius).toBe(8);

        // Find a walkable tile at exact Manhattan distance 8 with unobstructed LOS at radius 8
        // that is NOT visible at floor.visionRadius = 7 (the clipped bell_echo ring).
        const vis7 = computeVisible(base.width, base.height, base.tiles, boss.pos, 7);
        const vis8 = computeVisible(base.width, base.height, base.tiles, boss.pos, 8);
        let probeTile: Point | undefined;
        for (let y = 1; y < base.height - 1 && probeTile === undefined; y += 1) {
          for (let x = 1; x < base.width - 1 && probeTile === undefined; x += 1) {
            const idx = y * base.width + x;
            if (base.tiles[idx] === 'wall') continue;
            const p: Point = { x, y };
            if (manhattan(p, boss.pos) === 8 && vis8[idx] === true && vis7[idx] !== true) {
              probeTile = p;
            }
          }
        }
        expect(probeTile, `F5 s=${seed} should have an unobstructed dist-8 clipped tile`).toBeDefined();
        if (probeTile === undefined) continue;

        const positioned = deepFreeze(
          updateFloorVisibility({
            ...base,
            playerPos: probeTile,
            encounters: [boss],
          }),
        );
        const bossIdx = boss.pos.y * positioned.width + boss.pos.x;
        // Confirm tile is indeed outside player's visionRadius=7 FOV mask
        expect(positioned.visible[bossIdx]).toBe(false);

        const adv = advanceEncounters(positioned);
        const bossAfter = adv.floor.encounters[0];
        expect(
          bossAfter?.aiState,
          `F5 s=${seed}: 5F bell_echo Boss (aggroRadius=8) at unobstructed dist 8 from (${probeTile.x},${probeTile.y}) must aggro`,
        ).toBe('chasing');
        expect(adv.movedEncounters.length).toBe(1);
      }
    });

    it('aggros 5F bell_echo Boss at axial/near-axial dist 8 while blocking wall-occluded targets, dist 9, 3F patrol lantern beyond vision, 2F stele_mist beyond vision, and malformed visible', () => {
      // 1. Open 5F corridor: player at (1, 1), Boss at (9, 1) (axial dist 8, visionRadius 7) -> MUST aggro!
      const openRows = [
        '#############',
        '#...........#',
        '#...........#',
        '#############',
      ];
      const f5Axial = deepFreeze(
        makeSyntheticFloor(openRows, { x: 1, y: 1 }, {
          floorIndex: 5,
          visionRadius: 7,
          isBossFloor: true,
          encounters: [
            {
              id: 'boss_5f_dist8',
              speciesId: 'boss_ruin_warden',
              pos: { x: 9, y: 1 }, // Manhattan = 8, Euclidean = 8 > visionRadius 7
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 8,
              resolved: false,
            },
            {
              id: 'boss_5f_dist9',
              speciesId: 'boss_ruin_warden',
              pos: { x: 10, y: 1 }, // Manhattan = 9 > aggroRadius 8 -> stays idle
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 8,
              resolved: false,
            },
            {
              id: 'common_5f_dist8',
              speciesId: 'wild_echo_01',
              pos: { x: 9, y: 2 }, // Manhattan = 9 > aggroRadius 7 -> stays idle
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 7,
              resolved: false,
            },
            {
              id: 'boss_5f_7_1',
              speciesId: 'boss_ruin_warden',
              pos: { x: 8, y: 2 }, // dx=7, dy=1 -> Manhattan=8, distSq=50 > 49 -> MUST aggro!
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 8,
              resolved: false,
            },
          ],
        }),
      );
      expect(f5Axial.visible[1 * f5Axial.width + 9]).toBe(false);
      expect(f5Axial.visible[2 * f5Axial.width + 8]).toBe(false);
      const res5F = advanceEncounters(f5Axial);
      expect(res5F.floor.encounters[0]?.aiState).toBe('chasing');
      expect(res5F.floor.encounters[1]?.aiState).toBe('idle');
      expect(res5F.floor.encounters[2]?.aiState).toBe('idle');
      expect(res5F.floor.encounters[3]?.aiState).toBe('chasing');

      // 2. Wall-occluded 5F Boss at dist 8 MUST NEVER aggro through a solid wall
      const walledRows = [
        '#############',
        '#....#......#',
        '#....#......#',
        '#...........#',
        '#############',
      ];
      const f5Walled = deepFreeze(
        makeSyntheticFloor(walledRows, { x: 1, y: 1 }, {
          floorIndex: 5,
          visionRadius: 7,
          isBossFloor: true,
          encounters: [
            {
              id: 'boss_5f_walled',
              speciesId: 'boss_ruin_warden',
              pos: { x: 9, y: 1 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 8,
              resolved: false,
            },
          ],
        }),
      );
      const resWalled = advanceEncounters(f5Walled);
      expect(resWalled.floor.encounters[0]?.aiState).toBe('idle');
      expect(resWalled.movedEncounters).toEqual([]);

      // 3. 2F stele_mist (visionRadius 5, aggroRadius 6) at dist 6 MUST stay idle (mist hides enemy)
      const f2Mist = deepFreeze(
        makeSyntheticFloor(openRows, { x: 1, y: 1 }, {
          floorIndex: 2,
          visionRadius: 5,
          encounters: [
            {
              id: 'enc_2f_mist',
              speciesId: 'wild_seal_01',
              pos: { x: 7, y: 1 }, // Manhattan = 6 <= aggroRadius 6, > visionRadius 5
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 6,
              resolved: false,
            },
          ],
        }),
      );
      expect(advanceEncounters(f2Mist).floor.encounters[0]?.aiState).toBe('idle');

      // 4. 3F patrol lantern illuminating enemy beyond visionRadius 3 MUST stay idle
      const f3Base = makeSyntheticFloor(openRows, { x: 1, y: 1 }, {
        floorIndex: 3,
        visionRadius: 3,
        encounters: [
          {
            id: 'enc_3f_lantern',
            speciesId: 'wild_seal_01',
            pos: { x: 5, y: 1 }, // dist 4 <= 6, > visionRadius 3
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
        ],
      });
      const lantern: readonly PatrolLanternNode[] = [
        { id: 'patrol_lantern_1', route: [{ x: 6, y: 1 }, { x: 7, y: 1 }], routeIndex: 0, lightRadius: 3 },
      ];
      const f3Lit = deepFreeze(applyPatrolLanternVisibility(f3Base, lantern));
      expect(f3Lit.visible[1 * f3Lit.width + 5]).toBe(true);
      expect(advanceEncounters(f3Lit).floor.encounters[0]?.aiState).toBe('idle');

      // 5. Malformed floor.visible === null on 5F MUST fail closed
      const badVis5F = deepFreeze({
        ...f5Axial,
        visible: null as unknown as readonly boolean[],
      });
      const badVisRes = advanceEncounters(badVis5F);
      expect(badVisRes.floor).toBe(badVis5F);
      expect(badVisRes.movedEncounters).toEqual([]);
    });

    it('wakes 100% of unobstructed dist-8 5F Bosses across a 200-seed 5F sweep with 0 Turn-1 spawn ambushes', () => {
      let seedsWithDist8Sightline = 0;
      let missedAggros = 0;
      let turn1Ambushes = 0;

      for (let seed = 1; seed <= 200; seed += 1) {
        const floor = generateDungeonFloor(createMulberryRng(seed), {
          width: 44,
          height: 28,
          floorIndex: 5,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });

        // Turn-0 safety from actual playerPos
        const t1 = advanceEncounters(floor);
        if (t1.triggeredEncounterId !== undefined || t1.floor.encounters.some((e) => e.aiState === 'chasing')) {
          turn1Ambushes += 1;
        }

        const boss = floor.encounters.find((e) => e.tier === 'boss');
        if (boss === undefined) continue;
        const vis7 = computeVisible(floor.width, floor.height, floor.tiles, boss.pos, 7);
        const vis8 = computeVisible(floor.width, floor.height, floor.tiles, boss.pos, 8);
        let probe: Point | undefined;
        for (let y = 1; y < floor.height - 1 && probe === undefined; y += 1) {
          for (let x = 1; x < floor.width - 1 && probe === undefined; x += 1) {
            const idx = y * floor.width + x;
            if (floor.tiles[idx] === 'wall') continue;
            const p: Point = { x, y };
            if (manhattan(p, boss.pos) === 8 && vis8[idx] === true && vis7[idx] !== true) {
              probe = p;
            }
          }
        }
        if (probe === undefined) continue;
        seedsWithDist8Sightline += 1;

        const staged = updateFloorVisibility({
          ...floor,
          playerPos: probe,
          encounters: [boss],
        });
        const adv = advanceEncounters(staged);
        if (adv.floor.encounters[0]?.aiState !== 'chasing') {
          missedAggros += 1;
        }
      }

      expect(seedsWithDist8Sightline).toBeGreaterThanOrEqual(100);
      expect(turn1Ambushes).toBe(0);
      expect(missedAggros).toBe(0);
    });
  });

  describe('Finding #4 [P1]: Multi-doorway Vault guard proximity tightening (zero RNG drift)', () => {
    it('assigns an in-room guard or close (walkDist <= 5) external guard on concrete multi-doorway Vault repros with zero RNG drift and intact tiles', () => {
      const repros: readonly {
        readonly label: string;
        readonly rngKind: 'mulberry' | 'cursor';
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: 'cursor 44x28 F1 s=21', rngKind: 'cursor', width: 44, height: 28, floorIndex: 1, seed: 21 },
        { label: 'cursor 44x28 F1 s=37', rngKind: 'cursor', width: 44, height: 28, floorIndex: 1, seed: 37 },
        { label: 'mulberry 44x28 F1 s=2', rngKind: 'mulberry', width: 44, height: 28, floorIndex: 1, seed: 2 },
        { label: 'mulberry 44x28 F1 s=3', rngKind: 'mulberry', width: 44, height: 28, floorIndex: 1, seed: 3 },
        { label: 'mulberry 44x28 F1 s=10', rngKind: 'mulberry', width: 44, height: 28, floorIndex: 1, seed: 10 },
        { label: 'mulberry 44x28 F2 s=9', rngKind: 'mulberry', width: 44, height: 28, floorIndex: 2, seed: 9 },
        { label: 'mulberry 28x20 F2 s=7', rngKind: 'mulberry', width: 28, height: 20, floorIndex: 2, seed: 7 },
      ];

      for (const tc of repros) {
        const mk = tc.rngKind === 'cursor' ? createCursorRng : createMulberryRng;
        const rngWith = mk(tc.seed);
        const rngWithout = mk(tc.seed);

        const floor = generateDungeonFloor(rngWith, {
          ...ALL_SIX_FLAGS,
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
        });
        const floorNoVault = generateDungeonFloor(rngWithout, {
          ...ALL_SIX_FLAGS,
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          includeVault: false,
        });

        const floorNoSecretWithVault = generateDungeonFloor(mk(tc.seed), {
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
        });
        const floorNoSecretNoVault = generateDungeonFloor(mk(tc.seed), {
          ...ALL_SIX_FLAGS,
          includeSecretRoom: false,
          includeVault: false,
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
        });

        // Zero extra RNG drift & zero Step 9 tiles mutation (Step 11 secret chamber excluded)
        expect(rngWith.nextInt(0, 1_000_000), `${tc.label} RNG drift`).toBe(
          rngWithout.nextInt(0, 1_000_000),
        );
        expect(floorNoSecretWithVault.tiles, `${tc.label} Step 9 tiles parity`).toEqual(
          floorNoSecretNoVault.tiles,
        );

        const val = validateDungeonFloor(floor, { requireBossHall: true });
        expect(val.ok, `${tc.label}: ${val.errors.join('; ')}`).toBe(true);

        const vault = floor.vaults?.[0];
        const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
        expect(vault, `${tc.label} vault`).toBeDefined();
        expect(vaultRoom, `${tc.label} vaultRoom`).toBeDefined();
        if (vault === undefined || vaultRoom === undefined) continue;

        const hasInRoomGuard = floor.encounters.some(
          (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, vaultRoom),
        );
        let minExtWalk = Number.MAX_SAFE_INTEGER;
        for (const e of floor.encounters) {
          if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) continue;
          const path = findPath(floor, vault.pos, e.pos);
          if (path !== null && path.length - 1 < minExtWalk) {
            minExtWalk = path.length - 1;
          }
        }
        const deg = countRoomDoorways(floor.tiles, floor.width, floor.height, vaultRoom);
        const tightlyGuarded = deg <= 1 || hasInRoomGuard || minExtWalk <= 5;
        expect(
          tightlyGuarded,
          `${tc.label}: multi-doorway vault (deg=${deg}) has inRoom=${String(hasInRoomGuard)} and nearest external guard walkDist=${minExtWalk} (> 5)`,
        ).toBe(true);
      }
    });

    it('keeps >=95% of multi-doorway Vaults tightly guarded (in-room or walkDist <= 5) across 200 floors each (mulberry & cursor) with 0 RNG drift and intact alertEncountersNear', () => {
      for (const [label, mk] of [
        ['mulberry', createMulberryRng],
        ['cursor', createCursorRng],
      ] as const) {
        let multiDoorTotal = 0;
        let looselyGuarded = 0;
        const looseSamples: string[] = [];
        let rngDriftCount = 0;
        let validationFailures = 0;
        let bossAlerts = 0;

        for (let floorIndex = 1; floorIndex <= 5; floorIndex += 1) {
          for (let seed = 1; seed <= 40; seed += 1) {
            const rngWith = mk(seed);
            const rngWithout = mk(seed);
            const floor = generateDungeonFloor(rngWith, {
              ...ALL_SIX_FLAGS,
              width: 44,
              height: 28,
              floorIndex,
            });
            generateDungeonFloor(rngWithout, {
              ...ALL_SIX_FLAGS,
              width: 44,
              height: 28,
              floorIndex,
              includeVault: false,
            });
            if (rngWith.nextInt(0, 1_000_000) !== rngWithout.nextInt(0, 1_000_000)) {
              rngDriftCount += 1;
            }
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              validationFailures += 1;
            }
            const vault = floor.vaults?.[0];
            const vaultRoom = floor.rooms.find((r) => r.kind === 'vault');
            if (vault === undefined || vaultRoom === undefined) continue;

            const alertRes = alertEncountersNear(floor, vault.pos, vault.alertRadius);
            for (const id of alertRes.alertedIds) {
              const e = floor.encounters.find((x) => x.id === id);
              if (e?.tier === 'boss') bossAlerts += 1;
            }

            const deg = countRoomDoorways(floor.tiles, floor.width, floor.height, vaultRoom);
            if (deg < 2) continue;
            multiDoorTotal += 1;

            const hasInRoom = floor.encounters.some(
              (e) => !e.resolved && e.tier !== 'boss' && pointInRoom(e.pos, vaultRoom),
            );
            let minExtWalk = Number.MAX_SAFE_INTEGER;
            for (const e of floor.encounters) {
              if (e.resolved || e.tier === 'boss' || pointInRoom(e.pos, vaultRoom)) continue;
              const p = findPath(floor, vault.pos, e.pos);
              if (p !== null && p.length - 1 < minExtWalk) {
                minExtWalk = p.length - 1;
              }
            }
            if (!hasInRoom && minExtWalk > 5) {
              looselyGuarded += 1;
              if (looseSamples.length < 10) {
                looseSamples.push(`F${floorIndex}s${seed}(deg=${deg},w=${minExtWalk})`);
              }
            }
          }
        }

        expect(rngDriftCount, `${label} RNG drift`).toBe(0);
        expect(validationFailures, `${label} validation failures`).toBe(0);
        expect(bossAlerts, `${label} boss alerts`).toBe(0);
        expect(multiDoorTotal).toBeGreaterThanOrEqual(180);
        // Tight guard rate must be >= 95% (at most 10/200 loosely guarded vs 68-74/200 baseline)
        expect(
          looselyGuarded,
          `${label}: ${looselyGuarded}/${multiDoorTotal} multi-doorway vaults loosely guarded (${looseSamples.join(', ')})`,
        ).toBeLessThanOrEqual(10);
      }
    });
  });

  describe('Audit R2 Findings (#1..#6): 5F bell_echo Turn-1 safety, echo ring isolation, and generator hardening', () => {
    it('[R2 P1 #1] prevents Turn-1 bell_echo Boss ambushes on concrete 18x14, 24x18, 28x20, and 32x22 5F repros', () => {
      const repros: readonly {
        readonly label: string;
        readonly rngKind: 'mulberry' | 'cursor';
        readonly width: number;
        readonly height: number;
        readonly seed: number;
      }[] = [
        { label: 'mulberry 24x18 F5 s=4', rngKind: 'mulberry', width: 24, height: 18, seed: 4 },
        { label: 'mulberry 24x18 F5 s=10', rngKind: 'mulberry', width: 24, height: 18, seed: 10 },
        { label: 'mulberry 24x18 F5 s=41', rngKind: 'mulberry', width: 24, height: 18, seed: 41 },
        { label: 'cursor 24x18 F5 s=2', rngKind: 'cursor', width: 24, height: 18, seed: 2 },
        { label: 'cursor 24x18 F5 s=50', rngKind: 'cursor', width: 24, height: 18, seed: 50 },
        { label: 'cursor 24x18 F5 s=66', rngKind: 'cursor', width: 24, height: 18, seed: 66 },
        { label: 'cursor 24x18 F5 s=79', rngKind: 'cursor', width: 24, height: 18, seed: 79 },
        { label: 'mulberry 28x20 F5 s=18', rngKind: 'mulberry', width: 28, height: 20, seed: 18 },
        { label: 'mulberry 28x20 F5 s=44', rngKind: 'mulberry', width: 28, height: 20, seed: 44 },
        { label: 'mulberry 28x20 F5 s=46', rngKind: 'mulberry', width: 28, height: 20, seed: 46 },
        { label: 'cursor 28x20 F5 s=111', rngKind: 'cursor', width: 28, height: 20, seed: 111 },
        { label: 'cursor 28x20 F5 s=176', rngKind: 'cursor', width: 28, height: 20, seed: 176 },
        { label: 'cursor 28x20 F5 s=182', rngKind: 'cursor', width: 28, height: 20, seed: 182 },
        { label: 'mulberry 32x22 F5 s=100', rngKind: 'mulberry', width: 32, height: 22, seed: 100 },
        { label: 'mulberry 32x22 F5 s=303', rngKind: 'mulberry', width: 32, height: 22, seed: 303 },
        { label: 'mulberry 18x14 F5 s=168', rngKind: 'mulberry', width: 18, height: 14, seed: 168 },
        { label: 'mulberry 18x14 F5 s=305', rngKind: 'mulberry', width: 18, height: 14, seed: 305 },
      ];

      const ambushes: string[] = [];
      for (const tc of repros) {
        const mk = tc.rngKind === 'cursor' ? createCursorRng : createMulberryRng;
        for (const allFlags of [false, true]) {
          const floor = generateDungeonFloor(mk(tc.seed), {
            width: tc.width,
            height: tc.height,
            floorIndex: 5,
            useFloorProfile: true,
            ...(allFlags
              ? {
                  includeSanctuary: true,
                  includeVault: true,
                  includeAltar: true,
                  includeEliteTrial: true,
                  includeTraps: true,
                  includeSecretRoom: true,
                }
              : {}),
          });
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          expect(val.ok, `${tc.label} allFlags=${String(allFlags)}: ${val.errors.join('; ')}`).toBe(true);

          const t1 = advanceEncounters(floor);
          const chasers = t1.floor.encounters.filter((e) => e.aiState === 'chasing');
          if (t1.triggeredEncounterId !== undefined || chasers.length > 0) {
            ambushes.push(
              `${tc.label} allFlags=${String(allFlags)}: trig=${String(t1.triggeredEncounterId)} chasers=${chasers.map((e) => `${e.id}(${e.tier},d=${manhattan(e.pos, floor.playerPos)})`).join(',')}`,
            );
          }
        }
      }

      expect(ambushes, `Turn-1 bell_echo ambushes: ${ambushes.join('; ')}`).toEqual([]);
    });

    it('[R2 P1 #1] sweeps 5F Turn-1 Spawn Safety across 18x14, 24x18, 28x20, and 32x22 (mulberry & cursor) with 0 Turn-1 ambushes', () => {
      const ambushes: string[] = [];
      const validationErrors: string[] = [];
      let checked = 0;

      for (const [width, height] of [
        [18, 14],
        [24, 18],
        [28, 20],
        [32, 22],
      ] as const) {
        for (const [rngLabel, mk] of [
          ['mulberry', createMulberryRng],
          ['cursor', createCursorRng],
        ] as const) {
          for (let seed = 1; seed <= 100; seed += 1) {
            checked += 1;
            const floor = generateDungeonFloor(mk(seed), {
              width,
              height,
              floorIndex: 5,
              useFloorProfile: true,
              includeSanctuary: true,
              includeVault: true,
            });
            const val = validateDungeonFloor(floor, { requireBossHall: true });
            if (!val.ok) {
              validationErrors.push(`${rngLabel} ${width}x${height} F5 s=${seed}: ${val.errors.join(' | ')}`);
            }
            const t1 = advanceEncounters(floor);
            const chasers = t1.floor.encounters.filter((e) => e.aiState === 'chasing');
            if (t1.triggeredEncounterId !== undefined || chasers.length > 0) {
              ambushes.push(
                `${rngLabel} ${width}x${height} F5 s=${seed}: ${chasers.map((e) => `${e.id}(${e.tier},d=${manhattan(e.pos, floor.playerPos)})`).join(',')}`,
              );
            }
          }
        }
      }

      expect(checked).toBe(800);
      expect(validationErrors).toEqual([]);
      expect(
        ambushes,
        `Found ${ambushes.length}/800 Turn-1 ambushes (first 10): ${ambushes.slice(0, 10).join('; ')}`,
      ).toEqual([]);
    });

    it('[R2 P1 #2] blocks close-range floor.visible[enc]=false bypass, legacy useFloorProfile=false 5F leak, and reduced-vision 5F leak', () => {
      // (a) Close-range bypass: 44x28 F5 s=4 Boss at unobstructed dist=2 with floor.visible[player]=true, floor.visible[boss]=false
      const f5Profile = generateDungeonFloor(createMulberryRng(4), {
        width: 44,
        height: 28,
        floorIndex: 5,
        useFloorProfile: true,
        includeSanctuary: true,
        includeVault: true,
      });
      const boss5 = f5Profile.encounters.find((e) => e.tier === 'boss');
      expect(boss5).toBeDefined();
      if (boss5 !== undefined) {
        const vis2 = computeVisible(f5Profile.width, f5Profile.height, f5Profile.tiles, boss5.pos, 2);
        let closePlayerPos: Point | undefined;
        for (let y = 1; y < f5Profile.height - 1 && closePlayerPos === undefined; y += 1) {
          for (let x = 1; x < f5Profile.width - 1 && closePlayerPos === undefined; x += 1) {
            const idx = y * f5Profile.width + x;
            if (f5Profile.tiles[idx] === 'wall') continue;
            const p: Point = { x, y };
            if (manhattan(p, boss5.pos) === 2 && vis2[idx] === true) {
              closePlayerPos = p;
            }
          }
        }
        expect(closePlayerPos).toBeDefined();
        if (closePlayerPos !== undefined) {
          const stagedClose = updateFloorVisibility({
            ...f5Profile,
            playerPos: closePlayerPos,
            encounters: [boss5],
          });
          const hiddenVis = stagedClose.visible.slice();
          const bossIdx = boss5.pos.y * stagedClose.width + boss5.pos.x;
          const playerIdx = closePlayerPos.y * stagedClose.width + closePlayerPos.x;
          expect(hiddenVis[playerIdx]).toBe(true);
          hiddenVis[bossIdx] = false;
          const maskedFloor = deepFreeze({ ...stagedClose, visible: hiddenVis });
          const resClose = advanceEncounters(maskedFloor);
          expect(
            resClose.floor.encounters[0]?.aiState,
            'Close-range floor.visible[bossIdx]===false must NOT be bypassed by echo ring',
          ).toBe('idle');
        }
      }

      // (b) Legacy useFloorProfile: false 5F floor (visionRadius: 6, boss aggroRadius: 7) at dist=7, vis=false -> MUST stay idle
      const f5Legacy = generateDungeonFloor(createMulberryRng(4), {
        width: 44,
        height: 28,
        floorIndex: 5,
        isBossFloor: true,
        useFloorProfile: false,
        visionRadius: 6,
      });
      const legacyBoss = f5Legacy.encounters.find((e) => e.tier === 'boss');
      expect(legacyBoss).toBeDefined();
      if (legacyBoss !== undefined) {
        expect(f5Legacy.visionRadius).toBe(6);
        expect(legacyBoss.aggroRadius).toBe(7);
        const vis6 = computeVisible(f5Legacy.width, f5Legacy.height, f5Legacy.tiles, legacyBoss.pos, 6);
        const vis7 = computeVisible(f5Legacy.width, f5Legacy.height, f5Legacy.tiles, legacyBoss.pos, 7);
        let probe7: Point | undefined;
        for (let y = 1; y < f5Legacy.height - 1 && probe7 === undefined; y += 1) {
          for (let x = 1; x < f5Legacy.width - 1 && probe7 === undefined; x += 1) {
            const idx = y * f5Legacy.width + x;
            if (f5Legacy.tiles[idx] === 'wall') continue;
            const p: Point = { x, y };
            if (manhattan(p, legacyBoss.pos) === 7 && vis7[idx] === true && vis6[idx] !== true) {
              probe7 = p;
            }
          }
        }
        expect(probe7).toBeDefined();
        if (probe7 !== undefined) {
          const stagedLegacy = deepFreeze(
            updateFloorVisibility({
              ...f5Legacy,
              playerPos: probe7,
              encounters: [legacyBoss],
            }),
          );
          expect(stagedLegacy.visible[legacyBoss.pos.y * stagedLegacy.width + legacyBoss.pos.x]).toBe(false);
          const resLegacy = advanceEncounters(stagedLegacy);
          expect(
            resLegacy.floor.encounters[0]?.aiState,
            'Legacy useFloorProfile=false 5F Boss (aggroRadius=7, visionRadius=6) at dist=7 vis=false must stay idle',
          ).toBe('idle');
        }
      }

      // (c) Reduced-vision profile 5F floor (useFloorProfile: true, visionRadius: 5, common aggroRadius: 7) at dist=6, vis=false -> MUST stay idle
      const f5Reduced = generateDungeonFloor(createMulberryRng(4), {
        width: 44,
        height: 28,
        floorIndex: 5,
        useFloorProfile: true,
        visionRadius: 5,
      });
      const common5 = f5Reduced.encounters.find((e) => e.tier === 'common');
      expect(common5).toBeDefined();
      if (common5 !== undefined) {
        expect(f5Reduced.visionRadius).toBe(5);
        expect(common5.aggroRadius).toBe(7);
        const vis5 = computeVisible(f5Reduced.width, f5Reduced.height, f5Reduced.tiles, common5.pos, 5);
        const vis6 = computeVisible(f5Reduced.width, f5Reduced.height, f5Reduced.tiles, common5.pos, 6);
        let probe6: Point | undefined;
        for (let y = 1; y < f5Reduced.height - 1 && probe6 === undefined; y += 1) {
          for (let x = 1; x < f5Reduced.width - 1 && probe6 === undefined; x += 1) {
            const idx = y * f5Reduced.width + x;
            if (f5Reduced.tiles[idx] === 'wall') continue;
            const p: Point = { x, y };
            if (manhattan(p, common5.pos) === 6 && vis6[idx] === true && vis5[idx] !== true) {
              probe6 = p;
            }
          }
        }
        expect(probe6).toBeDefined();
        if (probe6 !== undefined) {
          const stagedReduced = deepFreeze(
            updateFloorVisibility({
              ...f5Reduced,
              playerPos: probe6,
              encounters: [common5],
            }),
          );
          expect(stagedReduced.visible[common5.pos.y * stagedReduced.width + common5.pos.x]).toBe(false);
          const resReduced = advanceEncounters(stagedReduced);
          expect(
            resReduced.floor.encounters[0]?.aiState,
            'Reduced-vision profile 5F common (aggroRadius=7, visionRadius=5) at dist=6 vis=false must stay idle',
          ).toBe('idle');
        }
      }
    });

    it('[R2 P2 #4] Step 7.4 prefers Turn-0-safe Boss Hall tiles over Turn-1 spawn ambushes on compact 3F/5F maps', () => {
      const ambushes: string[] = [];
      let checked = 0;
      for (const [width, height] of [
        [18, 14],
        [20, 14],
        [22, 16],
      ] as const) {
        for (const floorIndex of [3, 5] as const) {
          for (let seed = 1; seed <= 50; seed += 1) {
            checked += 1;
            const floor = generateDungeonFloor(createMulberryRng(seed), {
              width,
              height,
              floorIndex,
              useFloorProfile: true,
              includeSanctuary: true,
              includeVault: true,
            });
            const t1 = advanceEncounters(floor);
            const chasers = t1.floor.encounters.filter((e) => e.aiState === 'chasing');
            if (t1.triggeredEncounterId !== undefined || chasers.length > 0) {
              ambushes.push(
                `${width}x${height} F${floorIndex} s=${seed}: ${chasers.map((e) => `${e.id}(${e.tier})`).join(',')}`,
              );
            }
          }
        }
      }
      expect(checked).toBe(300);
      expect(ambushes).toEqual([]);
    });

    it('[R2 P2 #5] collectTwoBendCorridorPoints rejects collinear fold-back stubs and loop routing prioritizes shorter lengthPenalty before extra newWalls', () => {
      // 1. Collinear fold-back prevention
      expect(
        collectTwoBendCorridorPoints({ x: 8, y: 4 }, { x: 8, y: 12 }, 'midY', 2, 24, 18),
      ).toBeNull();
      expect(
        collectTwoBendCorridorPoints({ x: 4, y: 8 }, { x: 14, y: 8 }, 'midX', 2, 24, 18),
      ).toBeNull();

      // Non-collinear bends still succeed with zero duplicate/retracing coordinates
      const validMidY = collectTwoBendCorridorPoints(
        { x: 4, y: 6 },
        { x: 12, y: 6 },
        'midY',
        3,
        24,
        18,
      );
      expect(validMidY).not.toBeNull();
      if (validMidY !== null) {
        const uniqueKeys = new Set(validMidY.map((p) => `${p.x},${p.y}`));
        expect(uniqueKeys.size).toBe(validMidY.length);
      }

      const validMidX = collectTwoBendCorridorPoints(
        { x: 6, y: 4 },
        { x: 6, y: 12 },
        'midX',
        3,
        24,
        18,
      );
      expect(validMidX).not.toBeNull();
      if (validMidX !== null) {
        const uniqueKeys = new Set(validMidX.map((p) => `${p.x},${p.y}`));
        expect(uniqueKeys.size).toBe(validMidX.length);
      }

      // 2. mode === 'loop' prioritizes lengthPenalty < best.lengthPenalty ahead of newWalls > best.newWalls
      const width = 28;
      const height = 20;
      const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
      const bossRoom: Pick<Room, 'x' | 'y' | 'width' | 'height' | 'center'> = {
        x: 9,
        y: 7,
        width: 10,
        height: 6,
        center: { x: 14, y: 10 },
      };
      for (let y = bossRoom.y; y < bossRoom.y + bossRoom.height; y += 1) {
        for (let x = bossRoom.x; x < bossRoom.x + bossRoom.width; x += 1) {
          tiles[y * width + x] = 'floor';
        }
      }
      // Route along y = 6 (north perimeter of bossRoom) from (8, 6) to (19, 6) -> 10-tile gash!
      const from: Point = { x: 8, y: 6 };
      const to: Point = { x: 19, y: 6 };
      const gashPts: Point[] = [];
      for (let x = from.x; x <= to.x; x += 1) {
        gashPts.push({ x, y: 6 });
      }
      const chosen = chooseBossSafeCorridorPoints(
        tiles,
        width,
        height,
        bossRoom,
        from,
        to,
        gashPts,
        true,
        'loop',
        2,
      );
      // Shortest safe detour uses midY = by0 - 2 = 5 (length = 11 + 2 = 13 -> 14 pts),
      // NOT the needlessly huge south detour midY = by1 + 2 = 14 (length = 11 + 16 = 27 -> 28 pts).
      expect(chosen.length).toBeLessThanOrEqual(14);
      expect(chosen.every((p) => p.y <= 6)).toBe(true);
    });

    it('[R2 P2 #6] computeEffectiveExternalGuardWalkDist excludes the relocated encounter pre-move distance', () => {
      // Sole close guard (encIndex=0, walkDist=4) relocated to walkDist=7 -> must report 7, NOT stale 4!
      expect(
        computeEffectiveExternalGuardWalkDist(
          [{ encIndex: 0, walkDist: 4 }],
          { encIndex: 0, walkDist: 7 },
        ),
      ).toBe(7);

      // Sole close guard relocated to walkDist=7 while a distant guard (encIndex=2, walkDist=9) exists -> 7
      expect(
        computeEffectiveExternalGuardWalkDist(
          [
            { encIndex: 0, walkDist: 4 },
            { encIndex: 2, walkDist: 9 },
          ],
          { encIndex: 0, walkDist: 7 },
        ),
      ).toBe(7);

      // Relocating encIndex=0 (walkDist=4 -> 7) when another close guard (encIndex=2, walkDist=5) stays -> 5
      expect(
        computeEffectiveExternalGuardWalkDist(
          [
            { encIndex: 0, walkDist: 4 },
            { encIndex: 2, walkDist: 5 },
          ],
          { encIndex: 0, walkDist: 7 },
        ),
      ).toBe(5);

      // Relocating a non-closest encounter (encIndex=1 -> 7) preserves encIndex=0's walkDist=4
      expect(
        computeEffectiveExternalGuardWalkDist(
          [{ encIndex: 0, walkDist: 4 }],
          { encIndex: 1, walkDist: 7 },
        ),
      ).toBe(4);

      // Null relocation preserves exact pre-relocation minimum (or MAX_SAFE_INTEGER if none)
      expect(
        computeEffectiveExternalGuardWalkDist(
          [
            { encIndex: 0, walkDist: 8 },
            { encIndex: 1, walkDist: 5 },
          ],
          null,
        ),
      ).toBe(5);
      expect(computeEffectiveExternalGuardWalkDist([], null)).toBe(Number.MAX_SAFE_INTEGER);
    });

    it('[R2 RedTeam 0c4d54f8 P2] Step 4.5 altCandidates populates externalGuards for off-center guarded vaults on compact 24x18 seeds', () => {
      const cases = [
        { floorIndex: 2, seed: 251 },
        { floorIndex: 3, seed: 389 },
        { floorIndex: 5, seed: 304 },
      ] as const;
      for (const tc of cases) {
        const floor = generateDungeonFloor(createRngCursor(createRngState(tc.seed)), {
          width: 24,
          height: 18,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
          includeTraps: true,
          includeAltar: true,
          includeEliteTrial: true,
          includeSecretRoom: true,
        });
        expect(validateDungeonFloor(floor, { requireBossHall: tc.floorIndex === 3 || tc.floorIndex === 5 }).errors).toEqual([]);
        const vaults = floor.vaults ?? [];
        expect(vaults.length).toBeGreaterThanOrEqual(1);
        for (const v of vaults) {
          const alert = alertEncountersNear(floor, v.pos, 9);
          expect(alert.alertedIds.length, `24x18 F${tc.floorIndex} s=${tc.seed} vault must be guarded`).toBeGreaterThanOrEqual(1);
        }
      }
      // Structural regression guard: Step 4.5 altCandidates.push must explicitly populate externalGuards (never inherit stale []).
      const genSrc = readFileSync(resolve('src/sim/dungeon/generator.ts'), 'utf8');
      const altPushIdx = genSrc.indexOf('altCandidates.push({');
      expect(altPushIdx).toBeGreaterThan(-1);
      const altPushBlock = genSrc.slice(altPushIdx, genSrc.indexOf('});', altPushIdx) + 3);
      expect(altPushBlock).toContain('externalGuards: altExternalGuards');
    });
  });
});
