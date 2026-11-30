import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  BASE_BOSS_AGGRO_RADIUS,
  BASE_NORMAL_AGGRO_RADIUS,
  FLOOR_STRUCTURAL_PROFILES,
  MAX_VISION_RADIUS,
  MIN_VISION_RADIUS,
  advancePatrolLanterns,
  applyPatrolLanternVisibility,
  buildCorrodeTideMask,
  computeCorrodeTidePhase,
  computeFloorAggroRadius,
  computeFloorVisionRadius,
  createPatrolLanterns,
  evaluateCorrodeTide,
  getFloorStructuralProfile,
  getPatrolLanternPosition,
  isTileUnderCorrodeTide,
  normalizeCampaignFloor,
  type CampaignFloorNumber,
  type PatrolLanternNode,
} from '../src/sim/dungeon/themes';
import type {
  DungeonFloor,
  Point,
  Room,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  VaultNode,
} from '../src/sim/dungeon/types';

// =============================================================================
// Test Helpers
// =============================================================================

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
      deepFreeze(child);
    }
  }
  return value;
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

interface GridBuilder {
  readonly width: number;
  readonly height: number;
  readonly tiles: TileKind[];
  readonly rooms: Room[];
  carveRoom(
    id: number,
    x: number,
    y: number,
    w: number,
    h: number,
    kind: Room['kind'],
  ): Room;
  carveCorridorH(x0: number, x1: number, y: number): void;
  carveCorridorV(x: number, y0: number, y1: number): void;
  setTile(x: number, y: number, kind: TileKind): void;
  buildFloor(opts: {
    readonly floorIndex: number;
    readonly playerPos: Point;
    readonly stairsPos: Point;
    readonly shrines?: readonly ShrineNode[];
    readonly sanctuaries?: readonly SanctuaryNode[];
    readonly vaults?: readonly VaultNode[];
    readonly visionRadius?: number;
    readonly visible?: readonly boolean[];
    readonly explored?: readonly boolean[];
  }): DungeonFloor;
}

function createGridBuilder(width: number, height: number): GridBuilder {
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  const rooms: Room[] = [];

  const setTile = (x: number, y: number, kind: TileKind): void => {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      tiles[y * width + x] = kind;
    }
  };

  return {
    width,
    height,
    tiles,
    rooms,
    carveRoom(id, x, y, w, h, kind) {
      for (let ry = y; ry < y + h; ry++) {
        for (let rx = x; rx < x + w; rx++) {
          setTile(rx, ry, 'floor');
        }
      }
      const room: Room = {
        id,
        x,
        y,
        width: w,
        height: h,
        center: { x: x + Math.floor(w / 2), y: y + Math.floor(h / 2) },
        kind,
      };
      rooms.push(room);
      return room;
    },
    carveCorridorH(x0, x1, y) {
      const start = Math.min(x0, x1);
      const end = Math.max(x0, x1);
      for (let x = start; x <= end; x++) {
        if (tiles[y * width + x] === 'wall') {
          setTile(x, y, 'corridor');
        }
      }
    },
    carveCorridorV(x, y0, y1) {
      const start = Math.min(y0, y1);
      const end = Math.max(y0, y1);
      for (let y = start; y <= end; y++) {
        if (tiles[y * width + x] === 'wall') {
          setTile(x, y, 'corridor');
        }
      }
    },
    setTile,
    buildFloor(opts) {
      const total = width * height;
      const clonedTiles = [...tiles];
      if (
        opts.stairsPos.x >= 0 &&
        opts.stairsPos.x < width &&
        opts.stairsPos.y >= 0 &&
        opts.stairsPos.y < height
      ) {
        clonedTiles[opts.stairsPos.y * width + opts.stairsPos.x] = 'stairs_down';
      }
      const floorIndex = opts.floorIndex;
      const profile = getFloorStructuralProfile(floorIndex);
      return {
        width,
        height,
        floorIndex,
        isBossFloor: profile.bossHall !== null,
        stairsUnlocked: profile.bossHall === null,
        tiles: clonedTiles,
        rooms: [...rooms],
        playerPos: opts.playerPos,
        stairsPos: opts.stairsPos,
        encounters: [],
        shrines: opts.shrines ?? [],
        sanctuaries: opts.sanctuaries ?? [],
        vaults: opts.vaults ?? [],
        visionRadius: opts.visionRadius ?? profile.baseVisionRadius,
        visible: opts.visible ?? new Array<boolean>(total).fill(false),
        explored: opts.explored ?? new Array<boolean>(total).fill(false),
      };
    },
  };
}

/**
 * Builds a rich multi-room dungeon fixture with:
 * - Room 0 (spawn, top-left)
 * - Room 1 (shrine, top-right) connected to Room 0 via TWO parallel corridors (loop)
 * - Room 2 (normal, bottom-left) connected to Room 0 via a corridor
 * - Room 3 (vault, bottom-center) connected to Room 2 and Room 4
 * - Room 4 (stairs / boss hall, bottom-right, 9x7) with a symmetric central pillar
 * - Room 5 (sanctuary, far-right alcove) connected to Room 4 via a SINGLE unique bottleneck corridor
 */
function buildMultiRoomFloor(floorIndex: number): {
  readonly floor: DungeonFloor;
  readonly singleBottleneckTiles: readonly Point[];
  readonly loopNorthCorridor: readonly Point[];
  readonly loopSouthCorridor: readonly Point[];
} {
  const g = createGridBuilder(36, 22);

  const rSpawn = g.carveRoom(0, 1, 1, 6, 5, 'spawn'); // x:1..6, y:1..5
  const rShrine = g.carveRoom(1, 13, 1, 6, 5, 'shrine'); // x:13..18, y:1..5
  const rNormal = g.carveRoom(2, 1, 11, 6, 5, 'normal'); // x:1..6, y:11..15
  const rVault = g.carveRoom(3, 11, 11, 6, 5, 'vault'); // x:11..16, y:11..15
  const rBoss = g.carveRoom(4, 20, 10, 9, 7, 'stairs'); // x:20..28, y:10..16
  const rSanctuary = g.carveRoom(5, 31, 11, 4, 4, 'normal'); // x:31..34, y:11..14

  // Symmetric pillars inside the 9x7 hall (including center pillar to test anchor fallback).
  g.setTile(rBoss.center.x, rBoss.center.y, 'wall');
  g.setTile(rBoss.x + 2, rBoss.y + 2, 'wall');
  g.setTile(rBoss.x + 6, rBoss.y + 2, 'wall');
  g.setTile(rBoss.x + 2, rBoss.y + 4, 'wall');
  g.setTile(rBoss.x + 6, rBoss.y + 4, 'wall');

  // Dual parallel aqueduct corridors between Room 0 and Room 1 (loop!).
  g.carveCorridorH(7, 12, 2);
  g.carveCorridorH(7, 12, 4);
  const loopNorthCorridor: Point[] = [];
  const loopSouthCorridor: Point[] = [];
  for (let x = 7; x <= 12; x++) {
    loopNorthCorridor.push({ x, y: 2 });
    loopSouthCorridor.push({ x, y: 4 });
  }

  // Additional loop connections across lower rooms.
  g.carveCorridorV(3, 6, 10);
  g.carveCorridorH(7, 10, 13);
  g.carveCorridorV(15, 6, 10);
  g.carveCorridorH(17, 19, 13);

  // Single unique bottleneck corridor from Room 4 to Room 5 (NO alternate path!).
  g.carveCorridorH(29, 30, 12);
  const singleBottleneckTiles: Point[] = [
    { x: 29, y: 12 },
    { x: 30, y: 12 },
  ];

  const floor = g.buildFloor({
    floorIndex,
    playerPos: { x: rSpawn.center.x, y: rSpawn.center.y },
    stairsPos: { x: rBoss.x + 7, y: rBoss.y + 5 },
    shrines: [{ id: 'shrine_1', pos: { x: rShrine.center.x, y: rShrine.center.y }, claimed: false }],
    vaults: [{ id: 'vault_1', pos: { x: rVault.center.x, y: rVault.center.y }, opened: false, alertRadius: 5 }],
    sanctuaries: [{ id: 'sanc_1', pos: { x: rSanctuary.center.x, y: rSanctuary.center.y }, used: false }],
  });

  return { floor, singleBottleneckTiles, loopNorthCorridor, loopSouthCorridor };
}

function assertDryWalkableConnectivity(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
): void {
  const { width, height, tiles } = floor;
  const total = width * height;
  const dryIndices: number[] = [];
  for (let i = 0; i < total; i++) {
    if (tiles[i] !== undefined && tiles[i] !== 'wall' && floodedMask[i] !== true) {
      dryIndices.push(i);
    }
  }
  expect(dryIndices.length).toBeGreaterThan(0);

  const visited = new Set<number>([dryIndices[0]!]);
  const queue: number[] = [dryIndices[0]!];
  let head = 0;
  const dirs = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;

  while (head < queue.length) {
    const cur = queue[head++]!;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (const [dx, dy] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nxt = ny * width + nx;
      if (visited.has(nxt)) continue;
      if (tiles[nxt] !== undefined && tiles[nxt] !== 'wall' && floodedMask[nxt] !== true) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }

  expect(visited.size).toBe(dryIndices.length);
}

// =============================================================================
// 1. Five-Floor Structural Archetypes & Rule Specifications
// =============================================================================

describe('Five-floor structural profiles & campaign floor rules', () => {
  const allFloors: readonly CampaignFloorNumber[] = [1, 2, 3, 4, 5];

  it('defines deeply frozen, mutually distinct structural profiles across 1F-5F aligned with docs/WORLD.md', () => {
    expect(Object.isFrozen(FLOOR_STRUCTURAL_PROFILES)).toBe(true);

    const archetypes = new Set<string>();
    const ruleIds = new Set<string>();

    for (const f of allFloors) {
      const p = FLOOR_STRUCTURAL_PROFILES[f];
      expect(p.floor).toBe(f);
      expect(Object.isFrozen(p)).toBe(true);
      expect(Object.isFrozen(p.roomCountRange)).toBe(true);
      expect(Object.isFrozen(p.roomWidthRange)).toBe(true);
      expect(Object.isFrozen(p.roomHeightRange)).toBe(true);
      expect(Object.isFrozen(p.extraLoopRange)).toBe(true);
      if (p.bossHall !== null) {
        expect(Object.isFrozen(p.bossHall)).toBe(true);
      }

      expect(p.roomCountRange[0]).toBeGreaterThan(0);
      expect(p.roomCountRange[0]).toBeLessThanOrEqual(p.roomCountRange[1]);
      expect(p.roomWidthRange[0]).toBeGreaterThan(0);
      expect(p.roomWidthRange[0]).toBeLessThanOrEqual(p.roomWidthRange[1]);
      expect(p.roomHeightRange[0]).toBeGreaterThan(0);
      expect(p.roomHeightRange[0]).toBeLessThanOrEqual(p.roomHeightRange[1]);
      expect(p.extraLoopRange[0]).toBeGreaterThanOrEqual(0);
      expect(p.extraLoopRange[0]).toBeLessThanOrEqual(p.extraLoopRange[1]);
      expect(p.corridorChokepointChancePct).toBeGreaterThanOrEqual(0);
      expect(p.corridorChokepointChancePct).toBeLessThanOrEqual(100);

      archetypes.add(p.archetype);
      ruleIds.add(p.ruleId);
    }

    expect(archetypes).toEqual(
      new Set(['courtyard', 'cloister', 'seal_court', 'aqueduct', 'bell_gallery']),
    );
    expect(ruleIds).toEqual(
      new Set([
        'standard_lantern',
        'stele_mist',
        'patrol_lantern',
        'corrode_tide',
        'bell_echo',
      ]),
    );

    // Exact floor-specific invariants from docs/WORLD.md
    expect(FLOOR_STRUCTURAL_PROFILES[1].archetype).toBe('courtyard');
    expect(FLOOR_STRUCTURAL_PROFILES[1].ruleId).toBe('standard_lantern');
    expect(FLOOR_STRUCTURAL_PROFILES[1].baseVisionRadius).toBe(7);
    expect(FLOOR_STRUCTURAL_PROFILES[1].aggroRadiusDelta).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[1].preferElongatedRooms).toBe(false);
    expect(FLOOR_STRUCTURAL_PROFILES[1].bossHall).toBeNull();
    expect(FLOOR_STRUCTURAL_PROFILES[1].patrolLanternLightRadius).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[1].corrodeTidePeriod).toBe(0);

    expect(FLOOR_STRUCTURAL_PROFILES[2].archetype).toBe('cloister');
    expect(FLOOR_STRUCTURAL_PROFILES[2].ruleId).toBe('stele_mist');
    expect(FLOOR_STRUCTURAL_PROFILES[2].baseVisionRadius).toBe(5);
    expect(FLOOR_STRUCTURAL_PROFILES[2].aggroRadiusDelta).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[2].preferElongatedRooms).toBe(true);
    expect(FLOOR_STRUCTURAL_PROFILES[2].bossHall).toBeNull();
    expect(FLOOR_STRUCTURAL_PROFILES[2].patrolLanternLightRadius).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[2].corrodeTidePeriod).toBe(0);

    expect(FLOOR_STRUCTURAL_PROFILES[3].archetype).toBe('seal_court');
    expect(FLOOR_STRUCTURAL_PROFILES[3].ruleId).toBe('patrol_lantern');
    expect(FLOOR_STRUCTURAL_PROFILES[3].baseVisionRadius).toBe(7);
    expect(FLOOR_STRUCTURAL_PROFILES[3].aggroRadiusDelta).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[3].patrolLanternLightRadius).toBe(3);
    expect(FLOOR_STRUCTURAL_PROFILES[3].corrodeTidePeriod).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[3].bossHall).toEqual({
      layout: 'ceremonial_axis',
      minWidth: 9,
      minHeight: 7,
      symmetricPillars: true,
      prepRoomCount: 2,
    });

    expect(FLOOR_STRUCTURAL_PROFILES[4].archetype).toBe('aqueduct');
    expect(FLOOR_STRUCTURAL_PROFILES[4].ruleId).toBe('corrode_tide');
    expect(FLOOR_STRUCTURAL_PROFILES[4].baseVisionRadius).toBe(7);
    expect(FLOOR_STRUCTURAL_PROFILES[4].aggroRadiusDelta).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[4].corridorChokepointChancePct).toBe(40);
    expect(FLOOR_STRUCTURAL_PROFILES[4].corrodeTidePeriod).toBe(4);
    expect(FLOOR_STRUCTURAL_PROFILES[4].patrolLanternLightRadius).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[4].bossHall).toBeNull();

    expect(FLOOR_STRUCTURAL_PROFILES[5].archetype).toBe('bell_gallery');
    expect(FLOOR_STRUCTURAL_PROFILES[5].ruleId).toBe('bell_echo');
    expect(FLOOR_STRUCTURAL_PROFILES[5].baseVisionRadius).toBe(7);
    expect(FLOOR_STRUCTURAL_PROFILES[5].aggroRadiusDelta).toBe(1);
    expect(FLOOR_STRUCTURAL_PROFILES[5].patrolLanternLightRadius).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[5].corrodeTidePeriod).toBe(0);
    expect(FLOOR_STRUCTURAL_PROFILES[5].bossHall).toEqual({
      layout: 'twin_wing_gallery',
      minWidth: 10,
      minHeight: 7,
      symmetricPillars: true,
      prepRoomCount: 2,
    });
  });

  it('normalizes campaign floor indices and clamps boundary/degenerate inputs safely', () => {
    expect(normalizeCampaignFloor(1)).toBe(1);
    expect(normalizeCampaignFloor(2)).toBe(2);
    expect(normalizeCampaignFloor(3)).toBe(3);
    expect(normalizeCampaignFloor(4)).toBe(4);
    expect(normalizeCampaignFloor(5)).toBe(5);

    expect(normalizeCampaignFloor(0)).toBe(1);
    expect(normalizeCampaignFloor(-1)).toBe(1);
    expect(normalizeCampaignFloor(-999)).toBe(1);
    expect(normalizeCampaignFloor(Number.NaN)).toBe(1);
    expect(normalizeCampaignFloor(Number.POSITIVE_INFINITY)).toBe(1);
    expect(normalizeCampaignFloor(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(normalizeCampaignFloor(1.9)).toBe(1);
    expect(normalizeCampaignFloor(2.8)).toBe(2);
    expect(normalizeCampaignFloor(6)).toBe(5);
    expect(normalizeCampaignFloor(99)).toBe(5);

    expect(getFloorStructuralProfile(0)).toBe(FLOOR_STRUCTURAL_PROFILES[1]);
    expect(getFloorStructuralProfile(-1)).toBe(FLOOR_STRUCTURAL_PROFILES[1]);
    expect(getFloorStructuralProfile(Number.NaN)).toBe(FLOOR_STRUCTURAL_PROFILES[1]);
    expect(getFloorStructuralProfile(99)).toBe(FLOOR_STRUCTURAL_PROFILES[5]);
  });

  it('computes floor vision radius with 2F fog narrowing (5) and [3..10] clamping + non-finite fallback', () => {
    expect(MIN_VISION_RADIUS).toBe(3);
    expect(MAX_VISION_RADIUS).toBe(10);

    expect(computeFloorVisionRadius(1)).toBe(7);
    expect(computeFloorVisionRadius(2)).toBe(5);
    expect(computeFloorVisionRadius(3)).toBe(7);
    expect(computeFloorVisionRadius(4)).toBe(7);
    expect(computeFloorVisionRadius(5)).toBe(7);

    // Relic deltas on 2F & 1F with clamping
    expect(computeFloorVisionRadius(2, 2)).toBe(7);
    expect(computeFloorVisionRadius(2, 10)).toBe(10);
    expect(computeFloorVisionRadius(2, -2)).toBe(3);
    expect(computeFloorVisionRadius(2, -5)).toBe(3);
    expect(computeFloorVisionRadius(1, 5)).toBe(10);
    expect(computeFloorVisionRadius(1, -10)).toBe(3);

    // Non-finite deltas safely fall back to 0 (base vision radius)
    expect(computeFloorVisionRadius(2, Number.NaN)).toBe(5);
    expect(computeFloorVisionRadius(2, Number.POSITIVE_INFINITY)).toBe(5);
    expect(computeFloorVisionRadius(2, Number.NEGATIVE_INFINITY)).toBe(5);
    expect(computeFloorVisionRadius(Number.NaN, 1)).toBe(8);
  });

  it('computes floor aggro radius with 5F +1 bell-echo boost (7 normal / 8 boss)', () => {
    expect(BASE_NORMAL_AGGRO_RADIUS).toBe(6);
    expect(BASE_BOSS_AGGRO_RADIUS).toBe(7);

    for (const f of [1, 2, 3, 4] as const) {
      expect(computeFloorAggroRadius(f, false)).toBe(6);
      expect(computeFloorAggroRadius(f, true)).toBe(7);
    }
    expect(computeFloorAggroRadius(5, false)).toBe(7);
    expect(computeFloorAggroRadius(5, true)).toBe(8);

    // Clamped out-of-range floors
    expect(computeFloorAggroRadius(0, false)).toBe(6);
    expect(computeFloorAggroRadius(Number.NaN, true)).toBe(7);
    expect(computeFloorAggroRadius(99, false)).toBe(7);
    expect(computeFloorAggroRadius(99, true)).toBe(8);
  });
});

// =============================================================================
// 2. 3F "镇印巡灯" Deterministic Patrol Lanterns
// =============================================================================

describe('3F Patrol Lanterns (镇印巡灯)', () => {
  it('returns empty list on non-3F floors and generates 1..2 deterministic valid closed routes on 3F', () => {
    for (const f of [1, 2, 4, 5, 0, -1, 99]) {
      const { floor } = buildMultiRoomFloor(f);
      expect(createPatrolLanterns(deepFreeze(floor))).toEqual([]);
    }

    const { floor: floor3 } = buildMultiRoomFloor(3);
    deepFreeze(floor3);

    const lanternsA = createPatrolLanterns(floor3);
    const lanternsB = createPatrolLanterns(floor3);

    expect(lanternsA).toEqual(lanternsB);
    expect(lanternsA.length).toBeGreaterThanOrEqual(1);
    expect(lanternsA.length).toBeLessThanOrEqual(2);
    // Multi-room 3F fixture has 5 non-spawn rooms -> spawns 2 distinct patrol lanterns
    expect(lanternsA.length).toBe(2);

    const startKeys = new Set<string>();
    for (const lantern of lanternsA) {
      expect(lantern.lightRadius).toBe(3);
      expect(lantern.route.length).toBeGreaterThanOrEqual(2);
      expect(lantern.routeIndex).toBeGreaterThanOrEqual(0);
      expect(lantern.routeIndex).toBeLessThan(lantern.route.length);

      const startPos = getPatrolLanternPosition(lantern);
      expect(startPos).not.toBeNull();
      startKeys.add(`${startPos!.x},${startPos!.y}`);

      for (let i = 0; i < lantern.route.length; i++) {
        const cur = lantern.route[i]!;
        const nxt = lantern.route[(i + 1) % lantern.route.length]!;
        // Every point must be strictly walkable (never a wall)
        expect(floor3.tiles[cur.y * floor3.width + cur.x]).not.toBe('wall');
        expect(floor3.tiles[cur.y * floor3.width + cur.x]).toBeDefined();
        // Every consecutive step (including wrap-around) must have Manhattan distance === 1
        expect(manhattan(cur, nxt)).toBe(1);
      }
    }
    expect(startKeys.size).toBe(lanternsA.length);

    // Output must be invariant to permutation of input rooms array
    const reversedRoomsFloor: DungeonFloor = deepFreeze({
      ...floor3,
      rooms: [...floor3.rooms].reverse(),
    });
    expect(createPatrolLanterns(reversedRoomsFloor)).toEqual(lanternsA);
  });

  it('handles minimal 2-room, single-room, room-less, and degenerate 3F maps safely', () => {
    // 1. Minimal room-less 3F walkable chamber
    const gSingle = createGridBuilder(9, 7);
    for (let y = 2; y <= 4; y++) {
      for (let x = 2; x <= 6; x++) {
        gSingle.setTile(x, y, 'floor');
      }
    }
    const roomlessFloor = deepFreeze(
      gSingle.buildFloor({
        floorIndex: 3,
        playerPos: { x: 2, y: 3 },
        stairsPos: { x: 6, y: 3 },
      }),
    );
    const singleLanterns = createPatrolLanterns(roomlessFloor);
    expect(singleLanterns.length).toBe(1);
    const route = singleLanterns[0]!.route;
    expect(route.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < route.length; i++) {
      const a = route[i]!;
      const b = route[(i + 1) % route.length]!;
      expect(roomlessFloor.tiles[a.y * roomlessFloor.width + a.x]).not.toBe('wall');
      expect(manhattan(a, b)).toBe(1);
    }

    // 2. Two-room 3F floor where BOTH room centers are blocked by stone pillars
    const gPillars = createGridBuilder(17, 7);
    const pRoomA = gPillars.carveRoom(0, 1, 1, 5, 5, 'normal');
    const pRoomB = gPillars.carveRoom(1, 11, 1, 5, 5, 'stairs');
    gPillars.carveCorridorH(6, 10, 3);
    gPillars.setTile(pRoomA.center.x, pRoomA.center.y, 'wall');
    gPillars.setTile(pRoomB.center.x, pRoomB.center.y, 'wall');
    const pillarFloor = deepFreeze(
      gPillars.buildFloor({
        floorIndex: 3,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 15, y: 5 },
      }),
    );
    const pillarLanterns = createPatrolLanterns(pillarFloor);
    expect(pillarLanterns.length).toBe(1);
    const pillarRoute = pillarLanterns[0]!.route;
    expect(pillarRoute.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < pillarRoute.length; i++) {
      const a = pillarRoute[i]!;
      const b = pillarRoute[(i + 1) % pillarRoute.length]!;
      expect(pillarFloor.tiles[a.y * pillarFloor.width + a.x]).not.toBe('wall');
      expect(manhattan(a, b)).toBe(1);
    }

    // 3. Degenerate 3F floor with only a single isolated 1x1 walkable tile -> []
    const gIsolated = createGridBuilder(5, 5);
    gIsolated.setTile(2, 2, 'floor');
    const isolatedFloor = deepFreeze(
      gIsolated.buildFloor({
        floorIndex: 3,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 2, y: 2 },
      }),
    );
    expect(createPatrolLanterns(isolatedFloor)).toEqual([]);

    // 4. Degenerate 0x0 grid -> []
    const emptyFloor: DungeonFloor = deepFreeze({
      width: 0,
      height: 0,
      floorIndex: 3,
      isBossFloor: true,
      stairsUnlocked: false,
      tiles: [],
      rooms: [],
      playerPos: { x: 0, y: 0 },
      stairsPos: { x: 0, y: 0 },
      encounters: [],
      shrines: [],
      visionRadius: 7,
      visible: [],
      explored: [],
    });
    expect(createPatrolLanterns(emptyFloor)).toEqual([]);
  });

  it('advances patrol lanterns deterministically with wrap-around, preserves empty routes, and never mutates frozen inputs', () => {
    const { floor: floor3 } = buildMultiRoomFloor(3);
    const base = createPatrolLanterns(floor3);
    const emptyLantern: PatrolLanternNode = {
      id: 'empty_lantern',
      route: [],
      routeIndex: 0,
      lightRadius: 3,
    };
    const frozenInput = deepFreeze([...base, emptyLantern]);

    // Step-by-step advancement equals bulk advancement and wraps after full cycle
    let stepped: readonly PatrolLanternNode[] = frozenInput;
    const len0 = base[0]!.route.length;
    for (let s = 1; s <= len0; s++) {
      const prevPos = getPatrolLanternPosition(stepped[0]!)!;
      stepped = advancePatrolLanterns(stepped);
      const nextPos = getPatrolLanternPosition(stepped[0]!)!;
      expect(manhattan(prevPos, nextPos)).toBe(1);
      expect(stepped).toEqual(advancePatrolLanterns(frozenInput, s));
    }
    expect(stepped[0]!.routeIndex).toBe(base[0]!.routeIndex);
    expect(getPatrolLanternPosition(stepped[0]!)).toEqual(
      getPatrolLanternPosition(base[0]!),
    );

    // Empty route preserved intact
    expect(stepped[stepped.length - 1]!.route).toEqual([]);
    expect(getPatrolLanternPosition(stepped[stepped.length - 1]!)).toBeNull();

    // Non-positive, non-finite, and huge step counts handled cleanly
    expect(advancePatrolLanterns(frozenInput, 0)).toEqual(frozenInput);
    expect(advancePatrolLanterns(frozenInput, -5)).toEqual(frozenInput);
    expect(advancePatrolLanterns(frozenInput, Number.NaN)).toEqual(frozenInput);
    expect(advancePatrolLanterns(frozenInput, Number.POSITIVE_INFINITY)).toEqual(frozenInput);

    const hugeSteps = 1_000_000_000_003;
    const advancedHuge = advancePatrolLanterns(frozenInput, hugeSteps);
    expect(advancedHuge[0]!.routeIndex).toBe(
      (base[0]!.routeIndex + (hugeSteps % len0)) % len0,
    );

    // Position helper edge cases (negative integers & negative fractions follow floor modulo)
    expect(
      getPatrolLanternPosition({
        id: 'wrap_neg',
        route: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
          { x: 2, y: 2 },
        ],
        routeIndex: -1,
        lightRadius: 3,
      }),
    ).toEqual({ x: 2, y: 2 });
    expect(
      getPatrolLanternPosition({
        id: 'wrap_neg_frac',
        route: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
          { x: 2, y: 2 },
        ],
        routeIndex: -0.5,
        lightRadius: 3,
      }),
    ).toEqual({ x: 2, y: 2 });
    expect(
      getPatrolLanternPosition({
        id: 'nan_idx',
        route: [{ x: 1, y: 1 }],
        routeIndex: Number.NaN,
        lightRadius: 3,
      }),
    ).toBeNull();
  });

  it('applies shadowcast lantern visibility preserving visible ⊆ explored, respects wall occlusion, and returns unchanged ref when nothing changes', () => {
    // 11x7 open hall with an opaque partition wall at x = 6 (y = 1..5)
    const g = createGridBuilder(11, 7);
    g.carveRoom(0, 1, 1, 9, 5, 'normal');
    for (let y = 1; y <= 5; y++) {
      g.setTile(6, y, 'wall');
    }

    const total = 11 * 7;
    const initVisible = new Array<boolean>(total).fill(false);
    const initExplored = new Array<boolean>(total).fill(false);
    // Pre-existing player visibility at (1, 1)
    initVisible[1 * 11 + 1] = true;
    initExplored[1 * 11 + 1] = true;
    // Pre-existing explored-only tile at (9, 5)
    initExplored[5 * 11 + 9] = true;

    const floor = deepFreeze(
      g.buildFloor({
        floorIndex: 3,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 9, y: 5 },
        visible: initVisible,
        explored: initExplored,
      }),
    );

    // No lanterns -> returns exact floor reference
    expect(applyPatrolLanternVisibility(floor, [])).toBe(floor);

    // Lantern with empty route / disabled lightRadius / out-of-bounds -> exact floor reference
    const inertLanterns: readonly PatrolLanternNode[] = deepFreeze([
      { id: 'empty', route: [], routeIndex: 0, lightRadius: 3 },
      { id: 'dim', route: [{ x: 4, y: 3 }], routeIndex: 0, lightRadius: 0 },
      { id: 'oob', route: [{ x: 99, y: 99 }], routeIndex: 0, lightRadius: 3 },
    ]);
    expect(applyPatrolLanternVisibility(floor, inertLanterns)).toBe(floor);

    // Active lantern at (4, 3) with radius 3
    const activeLanterns: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'patrol_lantern_1',
        route: [
          { x: 4, y: 3 },
          { x: 5, y: 3 },
        ],
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);

    const updated = applyPatrolLanternVisibility(floor, activeLanterns);
    expect(updated).not.toBe(floor);

    // Origin & tiles within Euclidean radius 3 on left side of wall are lit
    expect(updated.visible[3 * 11 + 4]).toBe(true);
    expect(updated.visible[3 * 11 + 1]).toBe(true); // dist 3 west
    expect(updated.visible[3 * 11 + 6]).toBe(true); // wall face at x=6 hit by sight ray

    // Tile behind the solid wall at (7, 3) is within Euclidean dist 3, yet MUST be occluded!
    expect(updated.visible[3 * 11 + 7]).toBe(false);
    expect(updated.explored[3 * 11 + 7]).toBe(false);

    // Pre-existing player visibility and explored-only memory are preserved
    expect(updated.visible[1 * 11 + 1]).toBe(true);
    expect(updated.explored[5 * 11 + 9]).toBe(true);
    expect(updated.visible[5 * 11 + 9]).toBe(false);

    // Strict invariant: visible ⊆ explored across all tiles
    for (let i = 0; i < total; i++) {
      if (updated.visible[i]) {
        expect(updated.explored[i]).toBe(true);
      }
    }

    // Applying the exact same lantern again adds zero new tiles -> returns exact `updated` ref
    const frozenUpdated = deepFreeze(updated);
    expect(applyPatrolLanternVisibility(frozenUpdated, activeLanterns)).toBe(frozenUpdated);

    // Lantern positioned inside a solid wall must NOT illuminate through both sides of the wall,
    // and sub-1 fractional lightRadius (which floors to 0) must stay inert like radius 0
    const wallLantern: readonly PatrolLanternNode[] = deepFreeze([
      { id: 'inside_wall', route: [{ x: 6, y: 3 }], routeIndex: 0, lightRadius: 3 },
    ]);
    expect(applyPatrolLanternVisibility(floor, wallLantern)).toBe(floor);

    const subOneLantern: readonly PatrolLanternNode[] = deepFreeze([
      { id: 'sub_one_radius', route: [{ x: 4, y: 3 }], routeIndex: 0, lightRadius: 0.5 },
    ]);
    expect(applyPatrolLanternVisibility(floor, subOneLantern)).toBe(floor);

    // Merging multiple active lanterns on opposite sides of the wall illuminates both sides
    // while strictly preserving visible ⊆ explored
    const dualLanterns: readonly PatrolLanternNode[] = deepFreeze([
      { id: 'west_lantern', route: [{ x: 4, y: 3 }], routeIndex: 0, lightRadius: 3 },
      { id: 'east_lantern', route: [{ x: 8, y: 3 }], routeIndex: 0, lightRadius: 3 },
    ]);
    const dualUpdated = applyPatrolLanternVisibility(floor, dualLanterns);
    expect(dualUpdated.visible[3 * 11 + 4]).toBe(true);
    expect(dualUpdated.visible[3 * 11 + 8]).toBe(true);
    expect(dualUpdated.visible[3 * 11 + 7]).toBe(true);
    for (let i = 0; i < total; i++) {
      if (dualUpdated.visible[i]) {
        expect(dualUpdated.explored[i]).toBe(true);
      }
    }
  });

  it('prefers player-reachable components on disconnected 3F maps and spatially separates dual lantern spawns', () => {
    // 1. Disconnected 3F map: tiny 2-tile pocket in top-left + main playable room below with playerPos
    const gDisc = createGridBuilder(16, 14);
    gDisc.setTile(1, 1, 'floor');
    gDisc.setTile(2, 1, 'floor');
    for (let y = 6; y <= 11; y++) {
      for (let x = 3; x <= 12; x++) {
        gDisc.setTile(x, y, 'floor');
      }
    }
    const discFloor = deepFreeze(
      gDisc.buildFloor({
        floorIndex: 3,
        playerPos: { x: 5, y: 8 },
        stairsPos: { x: 11, y: 8 },
      }),
    );
    const discLanterns = createPatrolLanterns(discFloor);
    expect(discLanterns.length).toBe(1);
    const discPos = getPatrolLanternPosition(discLanterns[0]!)!;
    // Must spawn in player's playable main chamber (y >= 6), NOT the unreachable (1,1)-(2,1) pocket
    expect(discPos.y).toBeGreaterThanOrEqual(6);
    expect(discLanterns[0]!.route.length).toBeGreaterThan(2);

    // 1b. Same disconnected map with invalid/wall playerPos -> falls back to LARGEST component (y >= 6)
    const discInvalidPlayerFloor = deepFreeze({
      ...discFloor,
      playerPos: { x: 0, y: 0 },
    });
    const largestCompLanterns = createPatrolLanterns(discInvalidPlayerFloor);
    expect(largestCompLanterns.length).toBe(1);
    expect(getPatrolLanternPosition(largestCompLanterns[0]!)!.y).toBeGreaterThanOrEqual(6);

    // 2. Disconnected 3F room pair longer than playable room pair: must still pick playable rooms
    const gDiscRooms = createGridBuilder(24, 16);
    // Unreachable secret wing spanning x=1..22 at y=1..3 (distance ~18)
    const secretA = gDiscRooms.carveRoom(10, 1, 1, 3, 3, 'normal');
    const secretB = gDiscRooms.carveRoom(11, 20, 1, 3, 3, 'normal');
    gDiscRooms.carveCorridorH(4, 19, 2);
    // Playable dungeon below with playerPos spanning x=4..16 (distance ~10)
    const playSpawn = gDiscRooms.carveRoom(0, 2, 9, 4, 4, 'spawn');
    const playA = gDiscRooms.carveRoom(1, 8, 9, 4, 4, 'normal');
    const playB = gDiscRooms.carveRoom(2, 15, 9, 4, 4, 'stairs');
    gDiscRooms.carveCorridorH(6, 7, 10);
    gDiscRooms.carveCorridorH(12, 14, 10);
    const discRoomFloor = deepFreeze(
      gDiscRooms.buildFloor({
        floorIndex: 3,
        playerPos: playSpawn.center,
        stairsPos: playB.center,
      }),
    );
    expect(secretA.center.y).toBeLessThan(5);
    expect(secretB.center.y).toBeLessThan(5);
    expect(playA.center.y).toBeGreaterThanOrEqual(9);
    const playableLanterns = createPatrolLanterns(discRoomFloor);
    expect(playableLanterns.length).toBe(1);
    for (const pt of playableLanterns[0]!.route) {
      expect(pt.y).toBeGreaterThanOrEqual(9);
    }

    // 2b. Single playable spawn room + unreachable 2-room secret wing: must NOT jump to secret wing
    const gSinglePlayable = createGridBuilder(24, 16);
    gSinglePlayable.carveRoom(10, 1, 1, 3, 3, 'normal');
    gSinglePlayable.carveRoom(11, 20, 1, 3, 3, 'normal');
    gSinglePlayable.carveCorridorH(4, 19, 2);
    const soloSpawn = gSinglePlayable.carveRoom(0, 4, 9, 10, 5, 'spawn');
    const soloPlayableFloor = deepFreeze(
      gSinglePlayable.buildFloor({
        floorIndex: 3,
        playerPos: soloSpawn.center,
        stairsPos: { x: 12, y: 11 },
      }),
    );
    const soloLanterns = createPatrolLanterns(soloPlayableFloor);
    expect(soloLanterns.length).toBe(1);
    for (const pt of soloLanterns[0]!.route) {
      expect(pt.y).toBeGreaterThanOrEqual(9);
      expect(pt.y).toBeLessThanOrEqual(13);
    }

    // 3. Dual lanterns spatially separated: when pair2's lower-index start (rB) is right next
    //    to pair1's start (rA) while pair2's opposite endpoint (rC) is far away, lantern 2 MUST
    //    flip routeIndex to halfIndex (rC) rather than starting clustered at routeIndex = 0 (rB)
    const gSep = createGridBuilder(30, 16);
    const sSpawn = gSep.carveRoom(0, 13, 1, 4, 3, 'spawn');
    const rA = gSep.carveRoom(1, 1, 1, 4, 4, 'normal'); // center (3, 3), idx = 93
    const rB = gSep.carveRoom(2, 6, 1, 4, 4, 'normal'); // center (8, 3), idx = 98 (close to rA!)
    const rC = gSep.carveRoom(3, 24, 6, 4, 4, 'shrine'); // center (26, 8), idx = 266 (far from rA!)
    const rD = gSep.carveRoom(4, 24, 11, 4, 4, 'stairs'); // center (26, 13), idx = 416
    gSep.carveCorridorH(5, 5, 2);
    gSep.carveCorridorH(10, 26, 2);
    gSep.carveCorridorV(3, 5, 13);
    gSep.carveCorridorH(4, 23, 13);
    gSep.carveCorridorV(26, 2, 5);
    gSep.carveCorridorV(26, 10, 10);
    const sepFloor = deepFreeze(
      gSep.buildFloor({
        floorIndex: 3,
        playerPos: sSpawn.center,
        stairsPos: rD.center,
      }),
    );
    expect(rA.center.y).toBe(rB.center.y);
    expect(rC.center.x).toBeGreaterThan(20);
    const sepLanterns = createPatrolLanterns(sepFloor);
    expect(sepLanterns.length).toBe(2);
    const p1 = getPatrolLanternPosition(sepLanterns[0]!)!;
    const p2 = getPatrolLanternPosition(sepLanterns[1]!)!;
    expect(p1).toEqual(rA.center);
    expect(sepLanterns[1]!.route[0]).toEqual(rB.center);
    expect(p2).toEqual(rC.center);
    expect(sepLanterns[1]!.routeIndex).toBe(Math.floor(sepLanterns[1]!.route.length / 2));
    expect(sepLanterns[1]!.routeIndex).toBeGreaterThan(0);
    expect(manhattan(p1, p2)).toBeGreaterThan(15);
  });
});

// =============================================================================
// 3. 4F "蚀潮漫阶" Deterministic 4-Turn Corrode Tide
// =============================================================================

describe('4F Corrode Tide (蚀潮漫阶)', () => {
  it('cycles deterministically through calm -> calm -> warning -> surge -> calm and handles degenerate inputs', () => {
    const seq = Array.from({ length: 12 }, (_, t) => computeCorrodeTidePhase(t, 4));
    expect(seq).toEqual([
      'calm',
      'calm',
      'warning',
      'surge',
      'calm',
      'calm',
      'warning',
      'surge',
      'calm',
      'calm',
      'warning',
      'surge',
    ]);

    // Default period is 4
    expect(computeCorrodeTidePhase(2)).toBe('warning');
    expect(computeCorrodeTidePhase(3)).toBe('surge');

    // Negative & fractional turns
    expect(computeCorrodeTidePhase(-1, 4)).toBe('surge');
    expect(computeCorrodeTidePhase(-2, 4)).toBe('warning');
    expect(computeCorrodeTidePhase(-3, 4)).toBe('calm');
    expect(computeCorrodeTidePhase(-4, 4)).toBe('calm');
    expect(computeCorrodeTidePhase(2.9, 4)).toBe('warning');
    expect(computeCorrodeTidePhase(3.1, 4)).toBe('surge');

    // Large safe-integer period must not overflow precision when computing modulo
    expect(
      computeCorrodeTidePhase(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER),
    ).toBe('surge');
    expect(
      computeCorrodeTidePhase(Number.MAX_SAFE_INTEGER - 2, Number.MAX_SAFE_INTEGER),
    ).toBe('warning');

    // Shorter valid periods
    expect([0, 1, 2, 3].map((t) => computeCorrodeTidePhase(t, 2))).toEqual([
      'warning',
      'surge',
      'warning',
      'surge',
    ]);
    expect([0, 1, 2, 3].map((t) => computeCorrodeTidePhase(t, 3))).toEqual([
      'calm',
      'warning',
      'surge',
      'calm',
    ]);

    // Illegal periods, unsafe-integer periods & non-finite inputs safely fall back to 'calm'
    expect(computeCorrodeTidePhase(3, 0)).toBe('calm');
    expect(computeCorrodeTidePhase(3, 1)).toBe('calm');
    expect(computeCorrodeTidePhase(3, -4)).toBe('calm');
    expect(computeCorrodeTidePhase(-2, 1e20)).toBe('calm');
    expect(computeCorrodeTidePhase(-1, Number.MAX_SAFE_INTEGER + 3)).toBe('calm');
    expect(computeCorrodeTidePhase(3, Number.NaN)).toBe('calm');
    expect(computeCorrodeTidePhase(3, Number.POSITIVE_INFINITY)).toBe('calm');
    expect(computeCorrodeTidePhase(Number.NaN, 4)).toBe('calm');
    expect(computeCorrodeTidePhase(Number.POSITIVE_INFINITY, 4)).toBe('calm');
    expect(computeCorrodeTidePhase(Number.NEGATIVE_INFINITY, 4)).toBe('calm');
  });

  it('builds a deterministic 4F tide mask protecting walls/POIs/bottlenecks while keeping dry bypass paths fully connected', () => {
    // Non-4F floors always produce all-false masks of exact width * height length
    for (const f of [1, 2, 3, 5, 0, -1, 99]) {
      const { floor } = buildMultiRoomFloor(f);
      const mask = buildCorrodeTideMask(deepFreeze(floor));
      expect(mask.length).toBe(floor.width * floor.height);
      expect(mask.every((v) => v === false)).toBe(true);
    }

    const { floor: floor4, singleBottleneckTiles, loopNorthCorridor, loopSouthCorridor } =
      buildMultiRoomFloor(4);
    deepFreeze(floor4);

    const maskA = buildCorrodeTideMask(floor4);
    const maskB = buildCorrodeTideMask(floor4);
    expect(maskA).toEqual(maskB);
    expect(maskA.length).toBe(floor4.width * floor4.height);

    const floodedCount = maskA.filter(Boolean).length;
    expect(floodedCount).toBeGreaterThan(0);

    // 1. NEVER flood walls or stairs_down tiles
    for (let i = 0; i < maskA.length; i++) {
      if (maskA[i]) {
        expect(floor4.tiles[i]).not.toBe('wall');
        expect(floor4.tiles[i]).not.toBe('stairs_down');
      }
    }

    // 2. NEVER flood playerPos, stairsPos, shrines, sanctuaries, or vaults
    const forbiddenPoints: Point[] = [
      floor4.playerPos,
      floor4.stairsPos,
      ...floor4.shrines.map((s) => s.pos),
      ...(floor4.sanctuaries ?? []).map((s) => s.pos),
      ...(floor4.vaults ?? []).map((v) => v.pos),
    ];
    for (const pt of forbiddenPoints) {
      expect(
        maskA[pt.y * floor4.width + pt.x],
        `Protected tile (${pt.x},${pt.y}) must never flood`,
      ).toBe(false);
    }

    // 3. Unique single-corridor bottleneck to Sanctuary alcove MUST remain 100% dry
    for (const pt of singleBottleneckTiles) {
      expect(
        maskA[pt.y * floor4.width + pt.x],
        `Unique bottleneck (${pt.x},${pt.y}) must never flood`,
      ).toBe(false);
    }

    // 4. Dual corridor loop: one branch floods (shortcut) while the alternate stays 100% dry (detour)
    const northFlooded = loopNorthCorridor.filter(
      (pt) => maskA[pt.y * floor4.width + pt.x] === true,
    ).length;
    const southFlooded = loopSouthCorridor.filter(
      (pt) => maskA[pt.y * floor4.width + pt.x] === true,
    ).length;
    expect(northFlooded + southFlooded).toBeGreaterThan(0);
    expect(Math.min(northFlooded, southFlooded)).toBe(0);

    // 5. Every room retains abundant dry safe high-ground walkable tiles (>= 60%)
    for (const room of floor4.rooms) {
      let walkable = 0;
      let dry = 0;
      for (let y = room.y; y < room.y + room.height; y++) {
        for (let x = room.x; x < room.x + room.width; x++) {
          const idx = y * floor4.width + x;
          if (floor4.tiles[idx] !== 'wall') {
            walkable++;
            if (!maskA[idx]) dry++;
          }
        }
      }
      expect(dry).toBeGreaterThanOrEqual(Math.max(1, Math.ceil(walkable * 0.6)));
    }

    // 6. Strict dry-graph connectivity: all non-flooded walkable tiles stay mutually reachable
    assertDryWalkableConnectivity(floor4, maskA);
  });

  it('protects a pure single-corridor bottleneck map and supports room-less & degenerate 4F maps', () => {
    // Pure 1-tile corridor between playerPos and stairsPos (no loops, no rooms)
    const gBridge = createGridBuilder(9, 3);
    gBridge.carveCorridorH(1, 7, 1);
    const bridgeFloor = deepFreeze(
      gBridge.buildFloor({
        floorIndex: 4,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 7, y: 1 },
      }),
    );
    const bridgeMask = buildCorrodeTideMask(bridgeFloor);
    expect(bridgeMask.every((v) => v === false)).toBe(true);

    // Shrine placed directly inside a looped corridor segment must remain dry & dry-reachable
    const gMidShrine = createGridBuilder(15, 9);
    const mRoomA = gMidShrine.carveRoom(0, 1, 2, 4, 5, 'spawn');
    const mRoomB = gMidShrine.carveRoom(1, 10, 2, 4, 5, 'stairs');
    gMidShrine.carveCorridorH(5, 9, 2); // north loop with shrine at (7, 2)
    gMidShrine.carveCorridorH(5, 9, 6); // south loop
    const midShrineFloor = deepFreeze(
      gMidShrine.buildFloor({
        floorIndex: 4,
        playerPos: mRoomA.center,
        stairsPos: mRoomB.center,
        shrines: [{ id: 'corridor_shrine', pos: { x: 7, y: 2 }, claimed: false }],
      }),
    );
    const midShrineMask = buildCorrodeTideMask(midShrineFloor);
    expect(midShrineMask[2 * 15 + 7]).toBe(false);
    assertDryWalkableConnectivity(midShrineFloor, midShrineMask);

    // Room-less 7x7 open floor on 4F
    const gOpen = createGridBuilder(7, 7);
    for (let y = 1; y <= 5; y++) {
      for (let x = 1; x <= 5; x++) {
        gOpen.setTile(x, y, 'floor');
      }
    }
    const openFloor = deepFreeze(
      gOpen.buildFloor({
        floorIndex: 4,
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: 5, y: 5 },
      }),
    );
    const openMask = buildCorrodeTideMask(openFloor);
    expect(openMask.some(Boolean)).toBe(true);
    expect(openMask[1 * 7 + 1]).toBe(false);
    expect(openMask[5 * 7 + 5]).toBe(false);
    assertDryWalkableConnectivity(openFloor, openMask);

    // Degenerate 0x0 grid
    const emptyFloor: DungeonFloor = deepFreeze({
      width: 0,
      height: 0,
      floorIndex: 4,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: [],
      rooms: [],
      playerPos: { x: 0, y: 0 },
      stairsPos: { x: 0, y: 0 },
      encounters: [],
      shrines: [],
      visionRadius: 7,
      visible: [],
      explored: [],
    });
    expect(buildCorrodeTideMask(emptyFloor)).toEqual([]);
  });

  it('is invariant to room permutation, never wipes out isolated components, and drains elongated 3-high rooms & merged T-junction loops', () => {
    // 1. Room-order invariance on asymmetric overlapping rooms
    const gAdj = createGridBuilder(14, 9);
    const adjA = gAdj.carveRoom(0, 1, 1, 4, 5, 'spawn');
    const adjB = gAdj.carveRoom(1, 4, 1, 6, 6, 'stairs'); // asymmetric overlap on x=4 column
    const adjFloor = deepFreeze(
      gAdj.buildFloor({
        floorIndex: 4,
        playerPos: adjA.center,
        stairsPos: adjB.center,
      }),
    );
    const adjFloorReversed = deepFreeze({
      ...adjFloor,
      rooms: [...adjFloor.rooms].reverse(),
    });
    expect(buildCorrodeTideMask(adjFloorReversed)).toEqual(buildCorrodeTideMask(adjFloor));

    // 2. Isolated 2-tile walkable component with OOB player/stairs must retain >= 1 dry tile
    const gIsoComp = createGridBuilder(6, 4);
    gIsoComp.setTile(1, 1, 'corridor');
    gIsoComp.setTile(2, 1, 'corridor');
    const isoCompFloor = deepFreeze(
      gIsoComp.buildFloor({
        floorIndex: 4,
        playerPos: { x: -1, y: -1 },
        stairsPos: { x: -1, y: -1 },
      }),
    );
    const isoCompMask = buildCorrodeTideMask(isoCompFloor);
    const isoDryCount = [1 * 6 + 1, 1 * 6 + 2].filter((idx) => !isoCompMask[idx]).length;
    expect(isoDryCount).toBeGreaterThanOrEqual(1);

    // 3. Elongated 7x3 and 3x6 rooms with center shrines still get interior drainage while keeping perimeter dry
    const gElong = createGridBuilder(11, 11);
    const rElongH = gElong.carveRoom(0, 2, 1, 7, 3, 'shrine');
    const rElongV = gElong.carveRoom(1, 1, 4, 3, 6, 'normal');
    const elongFloor = deepFreeze(
      gElong.buildFloor({
        floorIndex: 4,
        playerPos: { x: 2, y: 1 },
        stairsPos: { x: 3, y: 9 },
        shrines: [
          { id: 's_center_h', pos: rElongH.center, claimed: false },
          { id: 's_center_v', pos: rElongV.center, claimed: false },
        ],
      }),
    );
    const elongMask = buildCorrodeTideMask(elongFloor);
    expect(elongMask[rElongH.center.y * 11 + rElongH.center.x]).toBe(false);
    expect(elongMask[rElongV.center.y * 11 + rElongV.center.x]).toBe(false);
    const hFlooded = [3, 4, 6, 7].filter((x) => elongMask[2 * 11 + x]).length;
    const vFlooded = [5, 6, 8].filter((y) => elongMask[y * 11 + 2]).length;
    expect(hFlooded).toBeGreaterThan(0);
    expect(vFlooded).toBeGreaterThan(0);
    assertDryWalkableConnectivity(elongFloor, elongMask);

    // 4. Merged T-junction corridor loop (single 4-connected corridor component with cross-link + mid-corridor shrine)
    const gJunction = createGridBuilder(19, 11);
    const jA = gJunction.carveRoom(0, 1, 2, 4, 6, 'spawn');
    const jB = gJunction.carveRoom(1, 14, 2, 4, 6, 'stairs');
    gJunction.carveCorridorH(5, 13, 3); // north corridor
    gJunction.carveCorridorH(5, 13, 6); // south corridor
    gJunction.carveCorridorV(9, 4, 5); // cross-link merging north & south into 1 mega-component
    const junctionFloor = deepFreeze(
      gJunction.buildFloor({
        floorIndex: 4,
        playerPos: jA.center,
        stairsPos: jB.center,
        shrines: [{ id: 'j_shrine', pos: { x: 9, y: 3 }, claimed: false }],
      }),
    );
    const junctionMask = buildCorrodeTideMask(junctionFloor);
    expect(junctionMask[3 * 19 + 9]).toBe(false); // shrine dry
    expect(junctionMask.filter(Boolean).length).toBeGreaterThan(0);
    assertDryWalkableConnectivity(junctionFloor, junctionMask);
  });

  it('evaluates tide state cleanly, enforces surge-only hazard checks, and guards bounds & floor transitions', () => {
    const { floor: floor4 } = buildMultiRoomFloor(4);
    const { floor: floor5 } = buildMultiRoomFloor(5);
    deepFreeze(floor4);
    deepFreeze(floor5);

    const cachedMask = deepFreeze(buildCorrodeTideMask(floor4));
    const floodedIdx = cachedMask.findIndex((v) => v === true);
    expect(floodedIdx).toBeGreaterThanOrEqual(0);
    const fx = floodedIdx % floor4.width;
    const fy = (floodedIdx - fx) / floor4.width;

    const calmState = evaluateCorrodeTide(floor4, 0, cachedMask);
    const warnState = evaluateCorrodeTide(floor4, 2, cachedMask);
    const surgeState = evaluateCorrodeTide(floor4, 3, cachedMask);

    expect(calmState.period).toBe(4);
    expect(calmState.phase).toBe('calm');
    expect(calmState.floodedMask).toBe(cachedMask);

    expect(warnState.phase).toBe('warning');
    expect(warnState.floodedMask).toBe(cachedMask);

    expect(surgeState.phase).toBe('surge');
    expect(surgeState.floodedMask).toBe(cachedMask);

    // Only returns true during 'surge' on an in-bounds flooded tile
    expect(isTileUnderCorrodeTide(calmState, fx, fy, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(warnState, fx, fy, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx, fy, floor4.width)).toBe(true);
    expect(
      isTileUnderCorrodeTide(surgeState, floor4.playerPos.x, floor4.playerPos.y, floor4.width),
    ).toBe(false);

    // Out-of-bounds, row-wrap, fractional, and invalid width guards
    expect(isTileUnderCorrodeTide(surgeState, -1, fy, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, floor4.width, fy, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx, -1, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx, floor4.height, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx + 0.5, fy, floor4.width)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx, fy, 0)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx, fy, -4)).toBe(false);
    expect(isTileUnderCorrodeTide(surgeState, fx, fy, Number.NaN)).toBe(false);

    // Mismatched cached mask length recomputes cleanly
    const recomputed = evaluateCorrodeTide(floor4, 3, [true, false]);
    expect(recomputed.floodedMask.length).toBe(floor4.width * floor4.height);
    expect(recomputed.floodedMask).toEqual(cachedMask);

    // Passing a stale 4F mask into 5F must NEVER leak tide hazards onto 5F
    const floor5State = evaluateCorrodeTide(floor5, 3, cachedMask);
    expect(floor5State.period).toBe(0);
    expect(floor5State.phase).toBe('calm');
    expect(floor5State.floodedMask.every((v) => v === false)).toBe(true);
    expect(isTileUnderCorrodeTide(floor5State, fx, fy, floor5.width)).toBe(false);

    // Negative zero & non-finite turn normalization
    const negZeroState = evaluateCorrodeTide(floor4, -0, cachedMask);
    expect(Object.is(negZeroState.turn, 0)).toBe(true);
    expect(negZeroState.phase).toBe('calm');
    const nanTurnState = evaluateCorrodeTide(floor4, Number.NaN, cachedMask);
    expect(nanTurnState.turn).toBe(0);
    expect(nanTurnState.phase).toBe('calm');
  });
});

// =============================================================================
// 4. Purity & Originality Redline Guards
// =============================================================================

describe('Purity and originality redline guards for src/sim/dungeon/themes.ts', () => {
  it('keeps src/sim/dungeon/themes.ts 100% pure, deterministic, typed, and original', () => {
    const source = fs.readFileSync(
      path.resolve('src/sim/dungeon/themes.ts'),
      'utf8',
    );
    const lower = source.toLowerCase();

    // Forbidden impure / non-sim runtime patterns
    const forbiddenPatterns: readonly RegExp[] = [
      /\bMath\.random\b/,
      /\bDate\.now\b/,
      /\bnew\s+Date\b/,
      /\bperformance\.now\b/,
      /\bphaser\b/i,
      /\bwindow\b/,
      /\bdocument\b/,
      /\bglobalThis\b/,
      /\bprocess\b/,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\bfetch\b/,
      /\bcrypto\b/,
      /\bHTMLCanvasElement\b/,
      /\bnode:/,
      /['"]\.\.\/data\b/,
      /:\s*any\b/,
      /\bas\s+any\b/,
      /<any>/,
      /@ts-ignore/,
      /@ts-expect-error/,
      /eslint-disable/,
      /^(?:export\s+)?(?:let|var)\s+/m,
    ];
    for (const pattern of forbiddenPatterns) {
      expect(source, `themes.ts must not match ${pattern}`).not.toMatch(pattern);
    }

    // Only allowed local sim/dungeon imports (./fov and ./types)
    const importMatches = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(
      (m) => m[1],
    );
    expect(importMatches.length).toBeGreaterThan(0);
    for (const specifier of importMatches) {
      expect(['./fov', './types']).toContain(specifier);
    }

    // Originality redline (zero non-original IP terminology)
    const forbiddenOriginalityTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];
    for (const term of forbiddenOriginalityTerms) {
      expect(
        lower.includes(term),
        'themes.ts must uphold Nightcodex originality terminology',
      ).toBe(false);
    }
  });
});
