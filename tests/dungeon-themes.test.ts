import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import * as dungeonBarrel from '../src/sim/dungeon';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import { generateDungeonFloor } from '../src/sim/dungeon/generator';
import { advanceEncounters, movePlayer } from '../src/sim/dungeon/movement';
import {
  BASE_BOSS_AGGRO_RADIUS,
  BASE_NORMAL_AGGRO_RADIUS,
  FLOOR_STRUCTURAL_PROFILES,
  MAX_VISION_RADIUS,
  MIN_VISION_RADIUS,
  advanceCorrodeTide,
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
  AltarNode,
  DungeonFloor,
  DungeonRng,
  EliteTrialNode,
  EncounterNode,
  Point,
  Room,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  TrapNode,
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
    readonly encounters?: readonly EncounterNode[];
    readonly shrines?: readonly ShrineNode[];
    readonly sanctuaries?: readonly SanctuaryNode[];
    readonly vaults?: readonly VaultNode[];
    readonly traps?: readonly TrapNode[];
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
        encounters: opts.encounters ?? [],
        shrines: opts.shrines ?? [],
        sanctuaries: opts.sanctuaries ?? [],
        vaults: opts.vaults ?? [],
        ...(opts.traps !== undefined ? { traps: opts.traps } : {}),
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

function getMaxFloodedCorridorRun(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
): number {
  const { width, height, tiles } = floor;
  const total = width * height;
  const visited = new Uint8Array(total);
  const dirs = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;

  let maxRun = 0;
  for (let i = 0; i < total; i++) {
    if (visited[i] === 1 || tiles[i] !== 'corridor' || floodedMask[i] !== true) {
      continue;
    }
    visited[i] = 1;
    const queue: number[] = [i];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nxt = ny * width + nx;
        if (visited[nxt] === 1) continue;
        if (tiles[nxt] === 'corridor' && floodedMask[nxt] === true) {
          visited[nxt] = 1;
          queue.push(nxt);
        }
      }
    }
    if (queue.length > maxRun) {
      maxRun = queue.length;
    }
  }
  return maxRun;
}

function createDeterministicTestRng(seed: number): DungeonRng {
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

function getMaxFloodedWalkableCompTouchingCorridor(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
): number {
  const { width, height, tiles } = floor;
  const total = width * height;
  const visited = new Uint8Array(total);
  const dirs = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;

  let maxComp = 0;
  for (let i = 0; i < total; i++) {
    if (visited[i] === 1 || floodedMask[i] !== true || tiles[i] === 'wall' || tiles[i] === undefined) {
      continue;
    }
    visited[i] = 1;
    const queue: number[] = [i];
    let touchesCorridor = tiles[i] === 'corridor';
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nxt = ny * width + nx;
        if (visited[nxt] === 1) continue;
        if (floodedMask[nxt] === true && tiles[nxt] !== 'wall' && tiles[nxt] !== undefined) {
          visited[nxt] = 1;
          if (tiles[nxt] === 'corridor') {
            touchesCorridor = true;
          }
          queue.push(nxt);
        }
      }
    }
    if (touchesCorridor && queue.length > maxComp) {
      maxComp = queue.length;
    }
  }
  return maxComp;
}

function countDryCorridorLoops(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
): number {
  const { width, height, tiles } = floor;
  if (width < 3 || height < 3) return 0;
  const total = width * height;
  const cardDirs = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;
  const octDirs = [
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
  ] as const;

  const isDry = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const t = tiles[i];
    if (t !== undefined && t !== 'wall' && floodedMask[i] !== true) {
      isDry[i] = 1;
    }
  }

  const roomComp = new Int32Array(total).fill(-1);
  let roomCount = 0;
  for (let i = 0; i < total; i++) {
    if (roomComp[i] !== -1 || isDry[i] !== 1 || tiles[i] === 'corridor') continue;
    const id = roomCount++;
    roomComp[i] = id;
    const queue: number[] = [i];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      for (const [dx, dy] of cardDirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nxt = ny * width + nx;
        if (roomComp[nxt] === -1 && isDry[nxt] === 1 && tiles[nxt] !== 'corridor') {
          roomComp[nxt] = id;
          queue.push(nxt);
        }
      }
    }
  }

  const outside = new Uint8Array(total);
  const outQueue: number[] = [];
  let outHead = 0;
  const seedOutside = (x: number, y: number): void => {
    const idx = y * width + x;
    if (isDry[idx] === 0 && outside[idx] === 0) {
      outside[idx] = 1;
      outQueue.push(idx);
    }
  };
  for (let x = 0; x < width; x++) {
    seedOutside(x, 0);
    seedOutside(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    seedOutside(0, y);
    seedOutside(width - 1, y);
  }
  while (outHead < outQueue.length) {
    const cur = outQueue[outHead++]!;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (const [dx, dy] of octDirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nxt = ny * width + nx;
      if (isDry[nxt] === 0 && outside[nxt] === 0) {
        outside[nxt] = 1;
        outQueue.push(nxt);
      }
    }
  }

  const holeVisited = new Uint8Array(total);
  let loops = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const start = y * width + x;
      if (isDry[start] === 1 || outside[start] === 1 || holeVisited[start] === 1) continue;
      holeVisited[start] = 1;
      const q: number[] = [start];
      let head = 0;
      let containsWall = tiles[start] === 'wall';
      let touchesCorridor = false;
      let firstRC = -1;
      let spansMultipleRooms = false;
      while (head < q.length) {
        const cur = q[head++]!;
        if (tiles[cur] === 'wall') containsWall = true;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        for (const [dx, dy] of octDirs) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nxt = ny * width + nx;
          if (isDry[nxt] === 0) {
            if (outside[nxt] === 0 && holeVisited[nxt] === 0) {
              holeVisited[nxt] = 1;
              q.push(nxt);
            }
          } else if (tiles[nxt] === 'corridor') {
            touchesCorridor = true;
          } else {
            const rc = roomComp[nxt]!;
            if (firstRC === -1) firstRC = rc;
            else if (rc !== firstRC) spansMultipleRooms = true;
          }
        }
      }
      if (containsWall && (touchesCorridor || spansMultipleRooms)) {
        loops++;
      }
    }
  }

  return loops;
}

function buildActiveTrapMask(floor: DungeonFloor): boolean[] {
  const { width, height } = floor;
  const trapMask = new Array<boolean>(width * height).fill(false);
  for (const trap of floor.traps ?? []) {
    if (trap.triggered || trap.disarmed) continue;
    const { x, y } = trap.pos;
    if (
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      x < width &&
      y >= 0 &&
      y < height
    ) {
      trapMask[y * width + x] = true;
    }
  }
  return trapMask;
}

function combineHazardMasks(
  a: readonly boolean[],
  b: readonly boolean[],
): boolean[] {
  const len = Math.max(a.length, b.length);
  const out = new Array<boolean>(len).fill(false);
  for (let i = 0; i < len; i++) {
    out[i] = a[i] === true || b[i] === true;
  }
  return out;
}

function computeSafeDryReachable(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
  activeTrapMask: readonly boolean[],
): Uint8Array {
  const { width, height, tiles, playerPos } = floor;
  const total = width * height;
  const visited = new Uint8Array(total);
  const startIdx = playerPos.y * width + playerPos.x;
  if (
    !Number.isInteger(playerPos.x) ||
    !Number.isInteger(playerPos.y) ||
    playerPos.x < 0 ||
    playerPos.x >= width ||
    playerPos.y < 0 ||
    playerPos.y >= height
  ) {
    return visited;
  }
  const startTile = tiles[startIdx];
  if (
    startTile === undefined ||
    startTile === 'wall' ||
    floodedMask[startIdx] === true ||
    activeTrapMask[startIdx] === true
  ) {
    return visited;
  }

  const dirs = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ] as const;
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    for (const [dx, dy] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nxt = ny * width + nx;
      if (visited[nxt] === 1) continue;
      const nt = tiles[nxt];
      if (
        nt !== undefined &&
        nt !== 'wall' &&
        floodedMask[nxt] !== true &&
        activeTrapMask[nxt] !== true
      ) {
        visited[nxt] = 1;
        queue[tail++] = nxt;
      }
    }
  }

  return visited;
}

function assertSafeDryWalkableConnectivity(
  floor: DungeonFloor,
  floodedMask: readonly boolean[],
): void {
  const activeTrapMask = buildActiveTrapMask(floor);
  const { width, height, tiles } = floor;
  const total = width * height;

  // 1. No active trap tile may ever be flooded.
  for (let i = 0; i < total; i++) {
    if (activeTrapMask[i]) {
      expect(floodedMask[i], `Active trap at idx ${i} must never flood`).toBe(false);
    }
  }

  // 2. Every walkable tile in G \ (activeTraps U floodedTiles) must be reachable from playerPos.
  const reachable = computeSafeDryReachable(floor, floodedMask, activeTrapMask);
  let safeCount = 0;
  let reachedCount = 0;
  for (let i = 0; i < total; i++) {
    const t = tiles[i];
    if (t !== undefined && t !== 'wall' && floodedMask[i] !== true && activeTrapMask[i] !== true) {
      safeCount++;
      if (reachable[i] === 1) reachedCount++;
    }
  }
  expect(safeCount).toBeGreaterThan(0);
  expect(reachedCount).toBe(safeCount);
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
        visionRadius: 0,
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

  it('[P0-2a] does not telepathically aggro idle enemies or bosses illuminated by a patrol lantern across a solid wall or outside player visionRadius', () => {
    // 1. Solid wall separating player (3, 2) from common enemy (5, 2) & boss (5, 3),
    //    with a doorway at (4, 5) so enemies are BFS-reachable around the wall if aggroed.
    const gWall = createGridBuilder(10, 7);
    gWall.carveRoom(0, 1, 1, 8, 5, 'normal');
    for (let y = 1; y <= 4; y++) {
      gWall.setTile(4, y, 'wall');
    }
    const baseWalledFloor = deepFreeze(
      updateFloorVisibility(
        gWall.buildFloor({
          floorIndex: 3,
          playerPos: { x: 3, y: 2 },
          stairsPos: { x: 8, y: 5 },
          encounters: [
            {
              id: 'enc_common_behind_wall',
              speciesId: 'seal_warden',
              pos: { x: 5, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 6,
              resolved: false,
            },
            {
              id: 'enc_boss_behind_wall',
              speciesId: 'abyss_boss',
              pos: { x: 5, y: 3 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 7,
              resolved: false,
            },
          ],
        }),
      ),
    );

    // Before patrol lantern: player cannot see behind the solid wall
    expect(baseWalledFloor.visible[2 * 10 + 5]).toBe(false);
    expect(baseWalledFloor.visible[3 * 10 + 5]).toBe(false);

    // Patrol lantern at (6, 2) illuminates both enemies behind the wall for scouting
    const scoutingLantern: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'patrol_lantern_1',
        route: [
          { x: 6, y: 2 },
          { x: 7, y: 2 },
        ],
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);
    const litWalledFloor = deepFreeze(
      applyPatrolLanternVisibility(baseWalledFloor, scoutingLantern),
    );
    expect(litWalledFloor.visible[2 * 10 + 5]).toBe(true);
    expect(litWalledFloor.visible[3 * 10 + 5]).toBe(true);

    // advanceEncounters MUST NOT telepathically aggro either enemy or boss through the solid wall!
    const walledStep = advanceEncounters(litWalledFloor);
    expect(walledStep.triggeredEncounterId).toBeUndefined();
    expect(walledStep.movedEncounters).toEqual([]);
    expect(walledStep.floor.encounters[0]!.aiState).toBe('idle');
    expect(walledStep.floor.encounters[0]!.pos).toEqual({ x: 5, y: 2 });
    expect(walledStep.floor.encounters[1]!.aiState).toBe('idle');
    expect(walledStep.floor.encounters[1]!.pos).toEqual({ x: 5, y: 3 });

    // Once player walks around the wall to (5, 5) with direct unobstructed LOS within aggroRadius,
    // both enemies aggro normally.
    const walkedAroundFloor = deepFreeze(
      applyPatrolLanternVisibility(
        updateFloorVisibility({
          ...baseWalledFloor,
          playerPos: { x: 5, y: 5 },
        }),
        scoutingLantern,
      ),
    );
    const directLosStep = advanceEncounters(walkedAroundFloor);
    expect(directLosStep.floor.encounters[0]!.aiState).toBe('chasing');
    expect(directLosStep.floor.encounters[1]!.aiState).toBe('chasing');

    // 2. Open hallway: enemy at dist 4 is within aggroRadius (6) but OUTSIDE player visionRadius (3),
    //    illuminated only by a distant patrol lantern -> MUST remain idle until player enters direct LOS.
    const gHall = createGridBuilder(12, 5);
    gHall.carveRoom(0, 1, 1, 10, 3, 'normal');
    const baseHall = deepFreeze(
      updateFloorVisibility(
        gHall.buildFloor({
          floorIndex: 3,
          playerPos: { x: 1, y: 2 },
          stairsPos: { x: 10, y: 2 },
          visionRadius: 3,
          encounters: [
            {
              id: 'enc_beyond_vision',
              speciesId: 'seal_warden',
              pos: { x: 5, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 6,
              resolved: false,
            },
          ],
        }),
      ),
    );
    expect(baseHall.visible[2 * 12 + 5]).toBe(false);
    const hallLantern: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'hall_lantern',
        route: [
          { x: 6, y: 2 },
          { x: 7, y: 2 },
        ],
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);
    const litHall = deepFreeze(applyPatrolLanternVisibility(baseHall, hallLantern));
    expect(litHall.visible[2 * 12 + 5]).toBe(true);

    const hallBlockedAggro = advanceEncounters(litHall);
    expect(hallBlockedAggro.floor.encounters[0]!.aiState).toBe('idle');
    expect(hallBlockedAggro.movedEncounters).toEqual([]);

    // Player steps 1 tile closer to (2, 2): dist 3 <= visionRadius 3 -> direct LOS aggro triggers!
    const movedCloser = movePlayer(litHall, 'right');
    expect(movedCloser.moved).toBe(true);
    const hallAggroed = advanceEncounters(
      deepFreeze(applyPatrolLanternVisibility(movedCloser.floor, hallLantern)),
    );
    expect(hallAggroed.floor.encounters[0]!.aiState).toBe('chasing');

    // 3. Mixed turn: on the same walled floor, an idle enemy in direct player LOS aggros
    //    while the lantern-lit enemy behind the solid wall stays idle.
    const mixedFloor = deepFreeze(
      applyPatrolLanternVisibility(
        updateFloorVisibility({
          ...baseWalledFloor,
          encounters: [
            ...baseWalledFloor.encounters,
            {
              id: 'enc_direct_los',
              speciesId: 'courtyard_scout',
              pos: { x: 1, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 6,
              resolved: false,
            },
          ],
        }),
        scoutingLantern,
      ),
    );
    const mixedStep = advanceEncounters(mixedFloor);
    expect(mixedStep.floor.encounters[0]!.aiState).toBe('idle');
    expect(mixedStep.floor.encounters[1]!.aiState).toBe('idle');
    expect(mixedStep.floor.encounters[2]!.aiState).toBe('chasing');

    // 4. Degenerate non-integer / NaN playerPos must never trigger telepathic aggro
    //    or corrupt visibility arrays in applyPatrolLanternVisibility / advanceEncounters.
    for (const badPos of [
      { x: 3.5, y: 2 },
      { x: Number.NaN, y: 2 },
    ]) {
      const corruptFloor = deepFreeze({
        ...litWalledFloor,
        playerPos: badPos,
      });
      const sanitized = applyPatrolLanternVisibility(corruptFloor, []);
      expect(sanitized.visible.every((v) => v === false)).toBe(true);
      expect(Object.keys(sanitized.visible).every((k) => /^\d+$/.test(k))).toBe(true);
      const corruptStep = advanceEncounters(corruptFloor);
      expect(corruptStep.movedEncounters).toEqual([]);
      expect(corruptStep.floor.encounters[0]!.aiState).toBe('idle');
      expect(corruptStep.floor.encounters[1]!.aiState).toBe('idle');
    }
  });

  it('[P0-2b] decays vacated patrol lantern tiles back to visible=false and explored=true on stationary wait turns and when lanterns become empty/inert', () => {
    const g = createGridBuilder(22, 7);
    g.carveRoom(0, 1, 1, 20, 5, 'normal');

    const cleanBase = deepFreeze(
      updateFloorVisibility(
        g.buildFloor({
          floorIndex: 3,
          playerPos: { x: 2, y: 3 },
          stairsPos: { x: 20, y: 3 },
          visionRadius: 4,
        }),
      ),
    );

    // Clean floor with no lanterns returns exact reference identity
    expect(applyPatrolLanternVisibility(cleanBase, [])).toBe(cleanBase);

    // Patrol lantern moves east across (10,3) -> (18,3) while player executes stationary 'wait' turns
    const route: Point[] = [];
    for (let x = 10; x <= 18; x++) route.push({ x, y: 3 });
    for (let x = 17; x >= 11; x--) route.push({ x, y: 3 });

    let lanterns: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'patrol_lantern_wait',
        route,
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);

    let floor = applyPatrolLanternVisibility(cleanBase, lanterns);
    // Turn 0: lantern at (10, 3) illuminates (8, 3)..(13, 3)
    expect(floor.visible[3 * 22 + 8]).toBe(true);
    expect(floor.visible[3 * 22 + 10]).toBe(true);
    expect(floor.explored[3 * 22 + 8]).toBe(true);
    expect(floor.explored[3 * 22 + 10]).toBe(true);

    // Simulate 5 consecutive 'wait' turns (no movePlayer call, only advancePatrolLanterns + applyPatrolLanternVisibility)
    for (let t = 0; t < 5; t++) {
      lanterns = advancePatrolLanterns(lanterns, 1);
      floor = applyPatrolLanternVisibility(deepFreeze(floor), lanterns);
      for (let i = 0; i < 22 * 7; i++) {
        if (floor.visible[i]) {
          expect(floor.explored[i]).toBe(true);
        }
      }
    }

    // Lantern is now at (15, 3) with radius 3 -> reaches x = 12..18, NOT x = 8..11.
    expect(getPatrolLanternPosition(lanterns[0]!)).toEqual({ x: 15, y: 3 });
    for (const vacatedX of [8, 9, 10, 11]) {
      expect(
        floor.visible[3 * 22 + vacatedX],
        `Vacated lantern tile (${vacatedX}, 3) must decay to visible=false`,
      ).toBe(false);
      expect(
        floor.explored[3 * 22 + vacatedX],
        `Vacated lantern tile (${vacatedX}, 3) must remain explored=true`,
      ).toBe(true);
    }

    // Newly illuminated tiles & player's own FOV remain visible
    expect(floor.visible[3 * 22 + 15]).toBe(true);
    expect(floor.visible[3 * 22 + 18]).toBe(true);
    expect(floor.visible[3 * 22 + 2]).toBe(true);
    expect(floor.visible[3 * 22 + 6]).toBe(true);

    // Clearing all lanterns (empty list or inert radius=0) also decays remaining lantern tiles cleanly
    const extinguished = applyPatrolLanternVisibility(deepFreeze(floor), []);
    expect(extinguished.visible[3 * 22 + 15]).toBe(false);
    expect(extinguished.explored[3 * 22 + 15]).toBe(true);
    expect(extinguished.visible[3 * 22 + 2]).toBe(true);

    const dimmed = applyPatrolLanternVisibility(deepFreeze(floor), [
      { id: 'dim', route: [{ x: 15, y: 3 }], routeIndex: 0, lightRadius: 0 },
    ]);
    expect(dimmed.visible[3 * 22 + 15]).toBe(false);
    expect(dimmed.explored[3 * 22 + 15]).toBe(true);
  });

  it('[P1] avoids parking 3F patrol lantern anchors on stairsPos and all static POIs (shrines/sanctuaries/vaults/altars/eliteTrials) with deterministic tie-breaking and safe fallback', () => {
    // 1. Two non-spawn rooms where centers hold stairsPos & shrine:
    //    both endpoints must shift off room.center to closest walkable non-POI tile
    //    with deterministic tie-break (Manhattan distance ASC, then y ASC, then x ASC).
    const gTwo = createGridBuilder(19, 9);
    const rLeft = gTwo.carveRoom(0, 1, 2, 5, 5, 'shrine'); // center (3, 4)
    const rRight = gTwo.carveRoom(1, 13, 2, 5, 5, 'stairs'); // center (15, 4)
    gTwo.carveCorridorH(6, 12, 4);
    const stairsAndShrineFloor = deepFreeze(
      gTwo.buildFloor({
        floorIndex: 3,
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: rRight.center.x, y: rRight.center.y },
        shrines: [
          {
            id: 'shrine_center',
            pos: { x: rLeft.center.x, y: rLeft.center.y },
            claimed: false,
          },
        ],
      }),
    );

    const lanterns1 = createPatrolLanterns(stairsAndShrineFloor);
    expect(lanterns1.length).toBe(1);
    const l1 = lanterns1[0];
    expect(l1).toBeDefined();
    if (l1 === undefined) {
      return;
    }
    const start1 = getPatrolLanternPosition(l1);
    const opposite1 = l1.route[Math.floor(l1.route.length / 2)];
    expect(start1).toEqual({ x: rLeft.center.x, y: rLeft.center.y - 1 });
    expect(opposite1).toEqual({ x: rRight.center.x, y: rRight.center.y - 1 });
    expect(start1).not.toEqual(rLeft.center);
    expect(opposite1).not.toEqual(rRight.center);

    // 2. Tie-break order: when (cx, cy - 1) is blocked by a wall, must choose (cx - 1, cy)
    //    (distance 1, y === cy, smaller x) ahead of (cx + 1, cy) and (cx, cy + 1).
    const gTie = createGridBuilder(19, 9);
    const tLeft = gTie.carveRoom(0, 1, 2, 5, 5, 'normal'); // center (3, 4)
    const tRight = gTie.carveRoom(1, 13, 2, 5, 5, 'stairs'); // center (15, 4)
    gTie.carveCorridorH(6, 12, 4);
    gTie.setTile(tLeft.center.x, tLeft.center.y - 1, 'wall');
    gTie.setTile(tRight.center.x, tRight.center.y - 1, 'wall');
    const tieFloor = deepFreeze(
      gTie.buildFloor({
        floorIndex: 3,
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: tRight.center.x, y: tRight.center.y },
        sanctuaries: [
          {
            id: 'sanc_center',
            pos: { x: tLeft.center.x, y: tLeft.center.y },
            used: false,
          },
        ],
      }),
    );
    const tieLanterns = createPatrolLanterns(tieFloor);
    expect(tieLanterns.length).toBe(1);
    const tieL = tieLanterns[0];
    expect(tieL).toBeDefined();
    if (tieL === undefined) {
      return;
    }
    expect(tieL.route[0]).toEqual({ x: tLeft.center.x - 1, y: tLeft.center.y });
    expect(tieL.route[Math.floor(tieL.route.length / 2)]).toEqual({
      x: tRight.center.x - 1,
      y: tRight.center.y,
    });

    // 2b. Boss-hall center pillar (unwalkable center) with a POI on (cx, cy - 1):
    //     must skip the blocked center AND the adjacent POI tile, landing on (cx - 1, cy).
    const gPillarPoi = createGridBuilder(19, 9);
    const ppLeft = gPillarPoi.carveRoom(0, 1, 2, 5, 5, 'normal');
    const ppRight = gPillarPoi.carveRoom(1, 13, 2, 5, 5, 'stairs');
    gPillarPoi.carveCorridorH(6, 12, 4);
    gPillarPoi.setTile(ppRight.center.x, ppRight.center.y, 'wall');
    const pillarPoiFloor = deepFreeze(
      gPillarPoi.buildFloor({
        floorIndex: 3,
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: ppRight.center.x, y: ppRight.center.y - 1 },
      }),
    );
    const ppLanterns = createPatrolLanterns(pillarPoiFloor);
    expect(ppLanterns.length).toBe(1);
    const ppL = ppLanterns[0];
    expect(ppL).toBeDefined();
    if (ppL === undefined) {
      return;
    }
    expect(ppL.route[0]).toEqual(ppLeft.center);
    expect(ppL.route[Math.floor(ppL.route.length / 2)]).toEqual({
      x: ppRight.center.x - 1,
      y: ppRight.center.y,
    });

    // 3. Vaults, altars, and eliteTrials occupying room.center must also be avoided.
    const poiCases: readonly {
      readonly label: string;
      readonly patch: (
        base: DungeonFloor,
        leftCenter: Point,
        rightCenter: Point,
      ) => DungeonFloor;
    }[] = [
      {
        label: 'vaults + sanctuaries',
        patch: (base, leftCenter, rightCenter) => ({
          ...base,
          vaults: [
            {
              id: 'vault_center',
              pos: leftCenter,
              opened: false,
              alertRadius: 5,
            },
          ],
          sanctuaries: [
            {
              id: 'sanctuary_center',
              pos: rightCenter,
              used: false,
            },
          ],
        }),
      },
      {
        label: 'altars + eliteTrials',
        patch: (base, leftCenter, rightCenter) => {
          const altars: readonly AltarNode[] = [
            {
              id: 'altar_center',
              pos: leftCenter,
              kind: 'vitality_pact',
              used: false,
              hpCostPct: 20,
            },
          ];
          const eliteTrials: readonly EliteTrialNode[] = [
            {
              id: 'trial_center',
              pos: rightCenter,
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: false,
            },
          ];
          return {
            ...base,
            altars,
            eliteTrials,
          };
        },
      },
    ];

    for (const poiCase of poiCases) {
      const gPoi = createGridBuilder(19, 9);
      const pLeft = gPoi.carveRoom(0, 1, 2, 5, 5, 'normal');
      const pRight = gPoi.carveRoom(1, 13, 2, 5, 5, 'normal');
      gPoi.carveCorridorH(6, 12, 4);
      const basePoi = gPoi.buildFloor({
        floorIndex: 3,
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: 17, y: 6 },
      });
      const floorWithPois = deepFreeze(
        poiCase.patch(basePoi, pLeft.center, pRight.center),
      );
      const poiLanterns = createPatrolLanterns(floorWithPois);
      expect(poiLanterns.length, poiCase.label).toBe(1);
      const pl = poiLanterns[0];
      expect(pl, poiCase.label).toBeDefined();
      if (pl === undefined) {
        return;
      }
      expect(pl.route[0], `${poiCase.label} start avoids POI center`).toEqual({
        x: pLeft.center.x,
        y: pLeft.center.y - 1,
      });
      expect(
        pl.route[Math.floor(pl.route.length / 2)],
        `${poiCase.label} opposite avoids POI center`,
      ).toEqual({
        x: pRight.center.x,
        y: pRight.center.y - 1,
      });
    }

    // 4. Fallback: when a room is a 1x1 cell whose sole walkable tile is a POI/stairs,
    //    must gracefully fall back to room.center instead of dropping the room anchor.
    const gFallback = createGridBuilder(13, 5);
    const soloA = gFallback.carveRoom(0, 2, 2, 1, 1, 'shrine');
    const soloB = gFallback.carveRoom(1, 10, 2, 1, 1, 'stairs');
    gFallback.carveCorridorH(3, 9, 2);
    const fallbackFloor = deepFreeze(
      gFallback.buildFloor({
        floorIndex: 3,
        playerPos: { x: 4, y: 2 },
        stairsPos: soloB.center,
        shrines: [{ id: 'solo_shrine', pos: soloA.center, claimed: false }],
      }),
    );
    const fbLanterns = createPatrolLanterns(fallbackFloor);
    expect(fbLanterns.length).toBe(1);
    const fbL = fbLanterns[0];
    expect(fbL).toBeDefined();
    if (fbL === undefined) {
      return;
    }
    expect(fbL.route[0]).toEqual(soloA.center);
    expect(fbL.route[Math.floor(fbL.route.length / 2)]).toEqual(soloB.center);

    // 5. Real generated 3F dungeons (20 deterministic seeds with all POI types enabled):
    //    no Turn-0 patrol lantern position or room-anchor endpoint may park on stairsPos or any static POI.
    for (let seed = 301; seed <= 320; seed += 1) {
      const gen3F = deepFreeze(
        generateDungeonFloor(createDeterministicTestRng(seed), {
          floorIndex: 3,
          includeSanctuary: true,
          includeVault: true,
          includeAltar: true,
          includeEliteTrial: true,
        }),
      );
      const poiKeys = new Set<string>();
      poiKeys.add(`${gen3F.stairsPos.x},${gen3F.stairsPos.y}`);
      for (const s of gen3F.shrines) poiKeys.add(`${s.pos.x},${s.pos.y}`);
      for (const s of gen3F.sanctuaries ?? []) poiKeys.add(`${s.pos.x},${s.pos.y}`);
      for (const v of gen3F.vaults ?? []) poiKeys.add(`${v.pos.x},${v.pos.y}`);
      for (const a of gen3F.altars ?? []) poiKeys.add(`${a.pos.x},${a.pos.y}`);
      for (const e of gen3F.eliteTrials ?? []) poiKeys.add(`${e.pos.x},${e.pos.y}`);

      const genLanterns = createPatrolLanterns(gen3F);
      expect(genLanterns.length, `seed ${seed} lantern count`).toBeGreaterThanOrEqual(1);
      for (const gl of genLanterns) {
        const turn0Pos = getPatrolLanternPosition(gl);
        expect(turn0Pos, `seed ${seed} ${gl.id} Turn-0 pos`).not.toBeNull();
        if (turn0Pos !== null) {
          expect(
            poiKeys.has(`${turn0Pos.x},${turn0Pos.y}`),
            `seed ${seed} ${gl.id} Turn-0 (${turn0Pos.x},${turn0Pos.y}) must not sit on stairs/POI`,
          ).toBe(false);
        }
        const ep0 = gl.route[0];
        const ep1 = gl.route[Math.floor(gl.route.length / 2)];
        if (ep0 !== undefined) {
          expect(
            poiKeys.has(`${ep0.x},${ep0.y}`),
            `seed ${seed} ${gl.id} endpoint 0 (${ep0.x},${ep0.y}) must not sit on stairs/POI`,
          ).toBe(false);
        }
        if (ep1 !== undefined) {
          expect(
            poiKeys.has(`${ep1.x},${ep1.y}`),
            `seed ${seed} ${gl.id} endpoint 1 (${ep1.x},${ep1.y}) must not sit on stairs/POI`,
          ).toBe(false);
        }
      }
    }

    // 6. Malformed POI fields must never throw and must preserve deterministic valid lanterns.
    const malformedPoiFloor = deepFreeze({
      ...stairsAndShrineFloor,
      shrines: null as unknown as DungeonFloor['shrines'],
      sanctuaries: 'bad' as unknown as DungeonFloor['sanctuaries'],
      vaults: [null, { pos: null }, { pos: { x: Number.NaN, y: 4 } }] as unknown as DungeonFloor['vaults'],
      altars: [42, { pos: { x: 999, y: -1 } }] as unknown as DungeonFloor['altars'],
      eliteTrials: undefined,
    });
    expect(() => createPatrolLanterns(malformedPoiFloor)).not.toThrow();
    const malformedLanterns = createPatrolLanterns(malformedPoiFloor);
    expect(malformedLanterns.length).toBe(1);
    const ml = malformedLanterns[0];
    expect(ml).toBeDefined();
    if (ml !== undefined) {
      // With shrines nulled out, rLeft anchors at (3,4) (idx 79) while rRight shifts off
      // stairsPos (15,4) to (15,3) (idx 72 < 79), so route[0] is (15,3) and opposite is (3,4).
      expect(ml.route[0]).toEqual({
        x: rRight.center.x,
        y: rRight.center.y - 1,
      });
      expect(ml.route[Math.floor(ml.route.length / 2)]).toEqual(rLeft.center);
    }

    // 7. Reachability-aware anchor selection inside split rooms:
    //    when a room contains a walled-off unreachable walkable pocket closer to (or tied with smaller y than)
    //    room.center, findRoomWalkableAnchor must choose the closest REACHABLE non-POI tile in that room
    //    rather than selecting the unreachable pocket and dropping the entire room from patrol routing!
    const gSplit = createGridBuilder(19, 9);
    const sLeft = gSplit.carveRoom(0, 1, 2, 5, 5, 'normal'); // center (3, 4)
    const sRight = gSplit.carveRoom(1, 13, 2, 5, 5, 'stairs'); // center (15, 4)
    gSplit.carveCorridorH(6, 12, 4);
    // Place a center wall pillar at (15, 4) and walls at (14, 3), (16, 3), (15, 2) to seal off
    // unreachable walkable pocket (15, 3) (dist 1, y=3); reachable POI stairsPos sits at (14, 4),
    // leaving (16, 4) (dist 1, y=4) as the reachable non-POI winner.
    gSplit.setTile(15, 4, 'wall');
    gSplit.setTile(14, 3, 'wall');
    gSplit.setTile(16, 3, 'wall');
    gSplit.setTile(15, 2, 'wall');
    const splitFloor = deepFreeze(
      gSplit.buildFloor({
        floorIndex: 3,
        playerPos: sLeft.center,
        stairsPos: { x: 14, y: 4 },
      }),
    );
    const splitLanterns = createPatrolLanterns(splitFloor);
    expect(splitLanterns.length).toBe(1);
    const sl = splitLanterns[0];
    expect(sl).toBeDefined();
    if (sl !== undefined) {
      // Must route between sLeft.center (3,4) and sRight's reachable non-POI (16,4),
      // NOT drop sRight into findFallbackWalkableRoute (whose farthest corner would be (17,2) or (17,6))!
      expect(sl.route[0]).toEqual(sLeft.center);
      expect(sl.route[Math.floor(sl.route.length / 2)]).toEqual({ x: 16, y: 4 });
    }

    // 7b. When a room's ONLY reachable tile is a POI at room.center while an unreachable non-POI pocket exists
    //     inside the room's bounding box, must fall back to reachable room.center rather than picking the
    //     unreachable pocket and dropping the room.
    const gSplitPoiOnly = createGridBuilder(19, 9);
    const spLeft = gSplitPoiOnly.carveRoom(0, 1, 2, 5, 5, 'normal'); // center (3, 4)
    const spRight = gSplitPoiOnly.carveRoom(1, 13, 2, 5, 5, 'stairs'); // center (15, 4)
    gSplitPoiOnly.carveCorridorH(6, 12, 4);
    // Wall off all of spRight except corridor entry (13,4)->(14,4)->(15,4) where (13,4),(14,4),(15,4) are POIs,
    // plus an unreachable non-POI pocket at (15, 2) surrounded by walls!
    for (let y = 2; y <= 6; y += 1) {
      for (let x = 13; x <= 17; x += 1) {
        gSplitPoiOnly.setTile(x, y, 'wall');
      }
    }
    gSplitPoiOnly.setTile(13, 4, 'floor');
    gSplitPoiOnly.setTile(14, 4, 'floor');
    gSplitPoiOnly.setTile(15, 4, 'stairs_down');
    gSplitPoiOnly.setTile(15, 2, 'floor'); // unreachable non-POI pocket inside spRight
    const splitPoiOnlyFloor = deepFreeze(
      gSplitPoiOnly.buildFloor({
        floorIndex: 3,
        playerPos: spLeft.center,
        stairsPos: spRight.center,
        shrines: [
          { id: 'block_shrine_1', pos: { x: 13, y: 4 }, claimed: false },
          { id: 'block_shrine_2', pos: { x: 14, y: 4 }, claimed: false },
        ],
      }),
    );
    const spPoiLanterns = createPatrolLanterns(splitPoiOnlyFloor);
    expect(spPoiLanterns.length).toBe(1);
    const spl = spPoiLanterns[0];
    expect(spl).toBeDefined();
    if (spl !== undefined) {
      expect(spl.route[0]).toEqual(spLeft.center);
      expect(spl.route[Math.floor(spl.route.length / 2)]).toEqual(spRight.center);
    }

    // 8. Room-less floor (rooms: []) with a playable playerPos skips the redundant playerDist BFS
    //    and runs only the 2 fallback diameter BFS passes while returning the exact expected route.
    const gRoomless = createGridBuilder(9, 5);
    gRoomless.carveCorridorH(1, 7, 2);
    const baseRoomless = gRoomless.buildFloor({
      floorIndex: 3,
      playerPos: { x: 1, y: 2 },
      stairsPos: { x: 7, y: 2 },
    });
    const farTileIdx = 2 * baseRoomless.width + 7; // (7, 2): >1 step from playerPos, only read by BFS
    let farTileReads = 0;
    const trackedTiles = new Proxy(baseRoomless.tiles, {
      get(target, prop, receiver) {
        if (prop === String(farTileIdx)) {
          farTileReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const roomlessFloor: DungeonFloor = {
      ...baseRoomless,
      rooms: [],
      tiles: trackedTiles,
    };
    const roomlessLanterns = createPatrolLanterns(roomlessFloor);
    expect(farTileReads).toBe(2);
    expect(roomlessLanterns.length).toBe(1);
    const rl = roomlessLanterns[0];
    expect(rl).toBeDefined();
    if (rl !== undefined) {
      expect(rl.route[0]).toEqual({ x: 7, y: 2 });
      expect(rl.route[Math.floor(rl.route.length / 2)]).toEqual({ x: 1, y: 2 });
      expect(rl.route.length).toBe(12);
    }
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

  it('[P1-3a] caps consecutive flooded corridor runs to <= 2 tiles across L=6, L=12, and L-shaped corridors so every shortcut is crossable within period=4', () => {
    // 1. Standard multi-room 4F fixture (L=6 dual corridors)
    const { floor: floor4 } = buildMultiRoomFloor(4);
    const mask4 = buildCorrodeTideMask(deepFreeze(floor4));
    const maxRun4 = getMaxFloodedCorridorRun(floor4, mask4);
    expect(maxRun4).toBeGreaterThanOrEqual(1);
    expect(maxRun4).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(floor4, mask4);

    // 2. Long L=12 dual parallel aqueduct corridors
    const gLong = createGridBuilder(24, 11);
    const lRoomA = gLong.carveRoom(0, 1, 2, 4, 7, 'spawn');
    const lRoomB = gLong.carveRoom(1, 17, 2, 4, 7, 'stairs');
    gLong.carveCorridorH(5, 16, 3); // L=12 north corridor
    gLong.carveCorridorH(5, 16, 7); // L=12 south corridor
    const longFloor = deepFreeze(
      gLong.buildFloor({
        floorIndex: 4,
        playerPos: lRoomA.center,
        stairsPos: lRoomB.center,
      }),
    );
    const longMask = buildCorrodeTideMask(longFloor);
    const longMaxRun = getMaxFloodedCorridorRun(longFloor, longMask);
    expect(longMaxRun).toBeGreaterThanOrEqual(1);
    expect(longMaxRun).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(longFloor, longMask);

    // 3. L-shaped bent corridor loop (bent 90-degree corner must not form a 3-tile flooded corner run)
    const gBent = createGridBuilder(18, 14);
    const bRoomA = gBent.carveRoom(0, 1, 1, 4, 4, 'spawn');
    const bRoomB = gBent.carveRoom(1, 12, 8, 4, 4, 'stairs');
    // Upper-right L-corridor: (5..14, 2) + (14, 3..7) -> 15 tiles with 90-deg corner at (14, 2)
    gBent.carveCorridorH(5, 14, 2);
    gBent.carveCorridorV(14, 3, 7);
    // Lower-left L-corridor: (2, 5..10) + (3..11, 10)
    gBent.carveCorridorV(2, 5, 10);
    gBent.carveCorridorH(3, 11, 10);
    const bentFloor = deepFreeze(
      gBent.buildFloor({
        floorIndex: 4,
        playerPos: bRoomA.center,
        stairsPos: bRoomB.center,
      }),
    );
    const bentMask = buildCorrodeTideMask(bentFloor);
    const bentMaxRun = getMaxFloodedCorridorRun(bentFloor, bentMask);
    expect(bentMaxRun).toBeGreaterThanOrEqual(1);
    expect(bentMaxRun).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(bentFloor, bentMask);

    // 4. Compact 2x2 rooms connected by a dual corridor loop: room doorway tiles abutting
    //    a flooded corridor tile must stay dry so crossing never exceeds 2 flooded steps.
    const gCompact = createGridBuilder(11, 8);
    gCompact.carveRoom(0, 1, 2, 2, 2, 'spawn'); // x:1..2, y:2..3
    gCompact.carveRoom(1, 8, 2, 2, 2, 'stairs'); // x:8..9, y:2..3
    gCompact.carveCorridorH(3, 7, 2); // north corridor (y=2)
    gCompact.carveCorridorV(1, 4, 6);
    gCompact.carveCorridorH(2, 8, 6);
    gCompact.carveCorridorV(8, 4, 5); // south bypass
    const compactFloor = deepFreeze(
      gCompact.buildFloor({
        floorIndex: 4,
        playerPos: { x: 1, y: 2 },
        stairsPos: { x: 9, y: 3 },
      }),
    );
    const compactMask = buildCorrodeTideMask(compactFloor);
    expect(getMaxFloodedCorridorRun(compactFloor, compactMask)).toBeGreaterThanOrEqual(1);
    expect(getMaxFloodedCorridorRun(compactFloor, compactMask)).toBeLessThanOrEqual(2);
    expect(getMaxFloodedWalkableCompTouchingCorridor(compactFloor, compactMask)).toBeLessThanOrEqual(2);
    // Doorway tile (2, 2) immediately west of flooded corridor (3, 2) must remain dry
    expect(compactMask[2 * 11 + 3]).toBe(true);
    expect(compactMask[2 * 11 + 2]).toBe(false);
    assertDryWalkableConnectivity(compactFloor, compactMask);

    // 5. Corridor tile embedded inside a room bounding box must NOT be flooded in Pass 2
    //    adjacent to a flooded room trench (no merged corridor+room flooded run >= 3).
    const gEmbedded = createGridBuilder(13, 9);
    const eRoom = gEmbedded.carveRoom(0, 1, 1, 7, 5, 'spawn'); // x:1..7, y:1..5; trench y=3
    gEmbedded.setTile(4, 3, 'corridor'); // embedded corridor right in the room trench row
    gEmbedded.carveRoom(1, 9, 1, 3, 5, 'stairs');
    gEmbedded.carveCorridorH(8, 8, 2);
    gEmbedded.carveCorridorH(8, 8, 4);
    const embeddedFloor = deepFreeze(
      gEmbedded.buildFloor({
        floorIndex: 4,
        playerPos: { x: eRoom.x, y: eRoom.y },
        stairsPos: { x: 10, y: 3 },
      }),
    );
    const embeddedMask = buildCorrodeTideMask(embeddedFloor);
    expect(getMaxFloodedWalkableCompTouchingCorridor(embeddedFloor, embeddedMask)).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(embeddedFloor, embeddedMask);
  });

  it('[P1-3b] preserves at least one completely dry flanking loop during surge on multi-loop 4F floors instead of collapsing into a 0-loop tree', () => {
    // 1. buildMultiRoomFloor(4) has 2 independent base loops -> must retain >= 1 dry loop during surge
    const { floor: floor4 } = buildMultiRoomFloor(4);
    const baseAllDry = new Array<boolean>(floor4.width * floor4.height).fill(false);
    expect(countDryCorridorLoops(floor4, baseAllDry)).toBeGreaterThanOrEqual(2);

    const mask4 = buildCorrodeTideMask(deepFreeze(floor4));
    expect(countDryCorridorLoops(floor4, mask4)).toBeGreaterThanOrEqual(1);
    assertDryWalkableConnectivity(floor4, mask4);

    // 2. 2x3 room aqueduct grid with 3 independent loops -> floods >= 1 corridor shortcut AND retains >= 1 dry loop
    const gGrid = createGridBuilder(29, 17);
    const r0 = gGrid.carveRoom(0, 1, 1, 5, 5, 'spawn');
    gGrid.carveRoom(1, 12, 1, 5, 5, 'shrine');
    gGrid.carveRoom(2, 23, 1, 5, 5, 'normal');
    gGrid.carveRoom(3, 1, 11, 5, 5, 'normal');
    gGrid.carveRoom(4, 12, 11, 5, 5, 'vault');
    const r5 = gGrid.carveRoom(5, 23, 11, 5, 5, 'stairs');
    // Horizontal links (top & bottom rows)
    gGrid.carveCorridorH(6, 11, 3);
    gGrid.carveCorridorH(17, 22, 3);
    gGrid.carveCorridorH(6, 11, 13);
    gGrid.carveCorridorH(17, 22, 13);
    // Vertical links (all 3 columns) -> 6 rooms, 7 corridors, 2 cycles + extra parallel top corridor = 3 cycles
    gGrid.carveCorridorV(3, 6, 10);
    gGrid.carveCorridorV(14, 6, 10);
    gGrid.carveCorridorV(25, 6, 10);
    gGrid.carveCorridorH(6, 11, 5);
    const gridFloor = deepFreeze(
      gGrid.buildFloor({
        floorIndex: 4,
        playerPos: r0.center,
        stairsPos: r5.center,
      }),
    );
    const gridBaseDry = new Array<boolean>(gridFloor.width * gridFloor.height).fill(false);
    expect(countDryCorridorLoops(gridFloor, gridBaseDry)).toBe(3);

    const gridMask = buildCorrodeTideMask(gridFloor);
    expect(getMaxFloodedCorridorRun(gridFloor, gridMask)).toBeGreaterThanOrEqual(1);
    expect(getMaxFloodedCorridorRun(gridFloor, gridMask)).toBeLessThanOrEqual(2);
    expect(countDryCorridorLoops(gridFloor, gridMask)).toBeGreaterThanOrEqual(1);
    assertDryWalkableConnectivity(gridFloor, gridMask);

    // 3. Merged cross-linked T-junction corridor mega-component (2 independent loops inside
    //    ONE 4-connected corridor component!) must still retain >= 1 dry flanking loop.
    const gMega = createGridBuilder(19, 11);
    const mA = gMega.carveRoom(0, 1, 2, 4, 6, 'spawn');
    const mB = gMega.carveRoom(1, 14, 2, 4, 6, 'stairs');
    gMega.carveCorridorH(5, 13, 3);
    gMega.carveCorridorH(5, 13, 6);
    gMega.carveCorridorV(9, 4, 5);
    const megaFloor = deepFreeze(
      gMega.buildFloor({
        floorIndex: 4,
        playerPos: mA.center,
        stairsPos: mB.center,
        shrines: [{ id: 'mega_shrine', pos: { x: 9, y: 3 }, claimed: false }],
      }),
    );
    const megaDry = new Array<boolean>(megaFloor.width * megaFloor.height).fill(false);
    expect(countDryCorridorLoops(megaFloor, megaDry)).toBe(2);
    const megaMask = buildCorrodeTideMask(megaFloor);
    expect(getMaxFloodedWalkableCompTouchingCorridor(megaFloor, megaMask)).toBeGreaterThanOrEqual(1);
    expect(getMaxFloodedWalkableCompTouchingCorridor(megaFloor, megaMask)).toBeLessThanOrEqual(2);
    expect(countDryCorridorLoops(megaFloor, megaMask)).toBeGreaterThanOrEqual(1);
    assertDryWalkableConnectivity(megaFloor, megaMask);

    // 4. 2x2 junction room sitting on the last remaining dry loop: Pass 2 room drainage
    //    must NEVER sever the final dry flanking loop!
    const gTwoByTwo = createGridBuilder(16, 12);
    const t0 = gTwoByTwo.carveRoom(0, 1, 1, 4, 4, 'spawn');
    gTwoByTwo.carveRoom(1, 11, 1, 4, 4, 'normal');
    gTwoByTwo.carveRoom(2, 11, 8, 2, 2, 'normal'); // 2x2 room on outer loop!
    const t3 = gTwoByTwo.carveRoom(3, 1, 7, 4, 4, 'stairs');
    gTwoByTwo.carveCorridorH(5, 10, 1);
    gTwoByTwo.carveCorridorH(5, 10, 3);
    gTwoByTwo.carveCorridorV(2, 5, 6);
    gTwoByTwo.carveCorridorH(5, 10, 9);
    gTwoByTwo.carveCorridorV(12, 5, 7);
    const twoByTwoFloor = deepFreeze(
      gTwoByTwo.buildFloor({
        floorIndex: 4,
        playerPos: t0.center,
        stairsPos: t3.center,
      }),
    );
    const twoByTwoDry = new Array<boolean>(twoByTwoFloor.width * twoByTwoFloor.height).fill(false);
    expect(countDryCorridorLoops(twoByTwoFloor, twoByTwoDry)).toBe(2);
    const twoByTwoMask = buildCorrodeTideMask(twoByTwoFloor);
    expect(countDryCorridorLoops(twoByTwoFloor, twoByTwoMask)).toBeGreaterThanOrEqual(1);
    expect(getMaxFloodedWalkableCompTouchingCorridor(twoByTwoFloor, twoByTwoMask)).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(twoByTwoFloor, twoByTwoMask);

    // 5. Room-less pure-corridor figure-8 maze (2 independent loops, 0 rooms) must also
    //    flood a <=2 shortcut while keeping >= 1 completely dry loop.
    const gFig8 = createGridBuilder(13, 7);
    gFig8.carveCorridorH(1, 11, 1);
    gFig8.carveCorridorH(1, 11, 5);
    gFig8.carveCorridorV(1, 1, 5);
    gFig8.carveCorridorV(6, 1, 5);
    gFig8.carveCorridorV(11, 1, 5);
    const fig8Floor = deepFreeze(
      gFig8.buildFloor({
        floorIndex: 4,
        playerPos: { x: 1, y: 3 },
        stairsPos: { x: 11, y: 3 },
      }),
    );
    const fig8Dry = new Array<boolean>(fig8Floor.width * fig8Floor.height).fill(false);
    expect(countDryCorridorLoops(fig8Floor, fig8Dry)).toBe(2);
    const fig8Mask = buildCorrodeTideMask(fig8Floor);
    expect(getMaxFloodedCorridorRun(fig8Floor, fig8Mask)).toBeGreaterThanOrEqual(1);
    expect(getMaxFloodedCorridorRun(fig8Floor, fig8Mask)).toBeLessThanOrEqual(2);
    expect(countDryCorridorLoops(fig8Floor, fig8Mask)).toBeGreaterThanOrEqual(1);
    assertDryWalkableConnectivity(fig8Floor, fig8Mask);

    // 6. Real procedural 4F seeds (including mega-corridor seeds 145 and 1868 with 3 and 5
    //    base loops) must preserve >= 1 dry loop, cap corridor runs <= 2, protect encounters,
    //    and maintain full dry connectivity.
    for (const seed of [1, 7, 42, 145, 1868]) {
      const procFloor = deepFreeze(
        generateDungeonFloor(createDeterministicTestRng(seed), { floorIndex: 4 }),
      );
      const procAllDry = new Array<boolean>(procFloor.width * procFloor.height).fill(false);
      const baseLoops = countDryCorridorLoops(procFloor, procAllDry);
      const procMask = buildCorrodeTideMask(procFloor);
      const dryLoops = countDryCorridorLoops(procFloor, procMask);
      if (baseLoops >= 2) {
        expect(dryLoops, `Procedural 4F seed ${seed} (baseLoops=${baseLoops}) collapsed to 0 dry loops`).toBeGreaterThanOrEqual(1);
      }
      expect(getMaxFloodedWalkableCompTouchingCorridor(procFloor, procMask)).toBeGreaterThanOrEqual(1);
      expect(getMaxFloodedWalkableCompTouchingCorridor(procFloor, procMask)).toBeLessThanOrEqual(2);
      for (const enc of procFloor.encounters) {
        if (!enc.resolved) {
          expect(procMask[enc.pos.y * procFloor.width + enc.pos.x]).toBe(false);
        }
      }
      assertDryWalkableConnectivity(procFloor, procMask);
    }
  });

  it('[P1-3c] strictly protects initial unresolved encounter tiles from flooding on corridors and room drainage trenches', () => {
    const { floor: baseFloor4 } = buildMultiRoomFloor(4);
    const baselineMask = buildCorrodeTideMask(deepFreeze(baseFloor4));

    // Confirm our target corridor & room trench tiles DO flood when unoccupied
    const corridorTarget: Point = { x: 7, y: 2 };
    const roomTrenchTarget: Point = { x: 3, y: 13 }; // central trench of Room 2 (x:1..6, y:11..15)
    expect(baselineMask[corridorTarget.y * baseFloor4.width + corridorTarget.x]).toBe(true);
    expect(baselineMask[roomTrenchTarget.y * baseFloor4.width + roomTrenchTarget.x]).toBe(true);

    const floorWithEncounters: DungeonFloor = deepFreeze({
      ...baseFloor4,
      encounters: [
        {
          id: 'enc_corridor_guard',
          speciesId: 'tide_stalker',
          pos: corridorTarget,
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_room_trench_elite',
          speciesId: 'aqueduct_elite',
          pos: roomTrenchTarget,
          tier: 'elite',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_oob_guard',
          speciesId: 'ghost',
          pos: { x: -5, y: 999 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_already_resolved',
          speciesId: 'cleared_foe',
          pos: { x: 4, y: 13 }, // resolved encounter on Room 2 trench need not block flooding
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: true,
        },
      ],
    });

    const maskWithEncounters = buildCorrodeTideMask(floorWithEncounters);
    expect(
      maskWithEncounters[corridorTarget.y * baseFloor4.width + corridorTarget.x],
      'Unresolved corridor encounter tile must never flood',
    ).toBe(false);
    expect(
      maskWithEncounters[roomTrenchTarget.y * baseFloor4.width + roomTrenchTarget.x],
      'Unresolved room trench encounter tile must never flood',
    ).toBe(false);
    expect(maskWithEncounters.filter(Boolean).length).toBeGreaterThan(0);
    assertDryWalkableConnectivity(floorWithEncounters, maskWithEncounters);

    // Multiple adjacent unresolved encounters on a 4-tile redundant corridor (c0,c1; c1,c2; c0,c3)
    // must keep all encounter tiles dry, stay connected, cap runs <= 2, and still flood >= 1 corridor tile.
    for (const [e1x, e2x] of [
      [5, 6],
      [6, 7],
      [5, 8],
    ] as const) {
      const gMultiEnc = createGridBuilder(14, 9);
      const rA = gMultiEnc.carveRoom(0, 1, 2, 4, 5, 'spawn');
      const rB = gMultiEnc.carveRoom(1, 9, 2, 4, 5, 'stairs');
      gMultiEnc.carveCorridorH(5, 8, 2); // 4-tile north corridor
      gMultiEnc.carveCorridorH(5, 8, 6); // 4-tile south bypass
      const multiEncFloor = deepFreeze(
        gMultiEnc.buildFloor({
          floorIndex: 4,
          playerPos: rA.center,
          stairsPos: rB.center,
          encounters: [
            {
              id: `e1_${e1x}`,
              speciesId: 'tide_stalker',
              pos: { x: e1x, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 6,
              resolved: false,
            },
            {
              id: `e2_${e2x}`,
              speciesId: 'tide_stalker',
              pos: { x: e2x, y: 2 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 6,
              resolved: false,
            },
          ],
        }),
      );
      const multiEncMask = buildCorrodeTideMask(multiEncFloor);
      expect(multiEncMask[2 * 14 + e1x]).toBe(false);
      expect(multiEncMask[2 * 14 + e2x]).toBe(false);
      expect(getMaxFloodedCorridorRun(multiEncFloor, multiEncMask)).toBeGreaterThanOrEqual(1);
      expect(getMaxFloodedCorridorRun(multiEncFloor, multiEncMask)).toBeLessThanOrEqual(2);
      assertDryWalkableConnectivity(multiEncFloor, multiEncMask);
    }
  });

  it('[P1-Finding#3] keeps 4F tide mask stable when playerPos or chasing encounters move onto flooded tiles and steps immutably via advanceCorrodeTide', () => {
    // 1. Synthetic 4F floor: moving playerPos onto a known flooded tile without passing existingMask
    //    must preserve the exact Turn-0 mask and report isTileUnderCorrodeTide === true at playerPos.
    const { floor: synthFloor } = buildMultiRoomFloor(4);
    deepFreeze(synthFloor);
    const synthBaseMask = buildCorrodeTideMask(synthFloor);
    const synthFloodedIdx = synthBaseMask.findIndex((v) => v === true);
    expect(synthFloodedIdx).toBeGreaterThanOrEqual(0);
    const sfx = synthFloodedIdx % synthFloor.width;
    const sfy = (synthFloodedIdx - sfx) / synthFloor.width;

    const movedSynthFloor: DungeonFloor = deepFreeze({
      ...synthFloor,
      playerPos: { x: sfx, y: sfy },
    });
    const movedSynthTide = evaluateCorrodeTide(movedSynthFloor, 3);
    expect(movedSynthTide.phase).toBe('surge');
    expect(movedSynthTide.floodedMask).toEqual(synthBaseMask);
    expect(
      isTileUnderCorrodeTide(
        movedSynthTide,
        movedSynthFloor.playerPos.x,
        movedSynthFloor.playerPos.y,
        movedSynthFloor.width,
      ),
    ).toBe(true);

    // 2. Procedural 4F floor: moving playerPos onto a flooded tile without existingMask keeps the
    //    exact same mask and triggers surge hazard under playerPos.
    const procFloor = deepFreeze(
      generateDungeonFloor(createDeterministicTestRng(42), {
        floorIndex: 4,
        useFloorProfile: true,
      }),
    );
    const procBaseMask = buildCorrodeTideMask(procFloor);
    const procFloodedIdx = procBaseMask.findIndex((v) => v === true);
    expect(procFloodedIdx).toBeGreaterThanOrEqual(0);
    const pfx = procFloodedIdx % procFloor.width;
    const pfy = (procFloodedIdx - pfx) / procFloor.width;

    const movedProcFloor: DungeonFloor = deepFreeze({
      ...procFloor,
      playerPos: { x: pfx, y: pfy },
    });
    const movedProcTide = evaluateCorrodeTide(movedProcFloor, 3);
    expect(movedProcTide.floodedMask).toEqual(procBaseMask);
    expect(
      isTileUnderCorrodeTide(
        movedProcTide,
        movedProcFloor.playerPos.x,
        movedProcFloor.playerPos.y,
        movedProcFloor.width,
      ),
    ).toBe(true);

    // 3. Spawn room with a pillar (wall) or OOB center falls back to the first walkable tile in
    //    that spawn room instead of re-protecting moved playerPos.
    const gPillarSpawn = createGridBuilder(16, 9);
    const pSpawn = gPillarSpawn.carveRoom(0, 1, 1, 5, 5, 'spawn');
    const pStairs = gPillarSpawn.carveRoom(1, 10, 1, 5, 5, 'stairs');
    gPillarSpawn.carveCorridorH(6, 9, 2);
    gPillarSpawn.carveCorridorH(6, 9, 4);
    gPillarSpawn.setTile(pSpawn.center.x, pSpawn.center.y, 'wall');
    const pillarSpawnBase = deepFreeze(
      gPillarSpawn.buildFloor({
        floorIndex: 4,
        playerPos: { x: pSpawn.x, y: pSpawn.y },
        stairsPos: pStairs.center,
      }),
    );
    const pillarSpawnMask = buildCorrodeTideMask(pillarSpawnBase);
    expect(pillarSpawnMask[pSpawn.y * pillarSpawnBase.width + pSpawn.x]).toBe(false);
    const pillarFloodIdx = pillarSpawnMask.findIndex((v) => v === true);
    expect(pillarFloodIdx).toBeGreaterThanOrEqual(0);
    const pbx = pillarFloodIdx % pillarSpawnBase.width;
    const pby = (pillarFloodIdx - pbx) / pillarSpawnBase.width;
    const pillarMovedTide = evaluateCorrodeTide(
      deepFreeze({ ...pillarSpawnBase, playerPos: { x: pbx, y: pby } }),
      3,
    );
    expect(pillarMovedTide.floodedMask).toEqual(pillarSpawnMask);
    expect(isTileUnderCorrodeTide(pillarMovedTide, pbx, pby, pillarSpawnBase.width)).toBe(true);

    // 3b. Spawn room with OOB center and valid bounds also falls back to first walkable spawn tile.
    const oobCenterSpawnFloor: DungeonFloor = deepFreeze({
      ...pillarSpawnBase,
      rooms: pillarSpawnBase.rooms.map((r) =>
        r.kind === 'spawn' ? { ...r, center: { x: -9, y: -9 } } : r,
      ),
      playerPos: { x: pbx, y: pby },
    });
    const oobCenterTide = evaluateCorrodeTide(oobCenterSpawnFloor, 3);
    expect(oobCenterTide.floodedMask).toEqual(pillarSpawnMask);
    expect(isTileUnderCorrodeTide(oobCenterTide, pbx, pby, oobCenterSpawnFloor.width)).toBe(true);

    // 3c. Roomless synthetic 4F floor (or floor with only invalid/all-wall spawn room) still
    //     falls back to protecting floor.playerPos.
    const gRoomless = createGridBuilder(7, 7);
    for (let y = 1; y <= 5; y++) {
      for (let x = 1; x <= 5; x++) {
        gRoomless.setTile(x, y, 'floor');
      }
    }
    const roomlessFloor = deepFreeze(
      gRoomless.buildFloor({
        floorIndex: 4,
        playerPos: { x: 3, y: 3 },
        stairsPos: { x: 5, y: 5 },
      }),
    );
    expect(buildCorrodeTideMask(roomlessFloor)[3 * 7 + 3]).toBe(false);

    const invalidSpawnRoomFloor: DungeonFloor = deepFreeze({
      ...roomlessFloor,
      rooms: [
        {
          id: 0,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          center: { x: 0, y: 0 }, // solid wall tile
          kind: 'spawn',
        },
      ],
    });
    expect(buildCorrodeTideMask(invalidSpawnRoomFloor)[3 * 7 + 3]).toBe(false);

    // 4. Chasing encounters walking onto flooded tiles must NOT dry them out, while Turn-0
    //    idle encounters stay 100% protected.
    const floodedIndices: number[] = [];
    for (let i = 0; i < synthBaseMask.length; i++) {
      if (synthBaseMask[i]) floodedIndices.push(i);
    }
    expect(floodedIndices.length).toBeGreaterThanOrEqual(3);
    const chaseIdxA = floodedIndices[0]!;
    const chaseIdxB = floodedIndices[Math.floor(floodedIndices.length / 2)]!;
    const idleIdx = floodedIndices[floodedIndices.length - 1]!;
    const toPoint = (idx: number, w: number): Point => ({
      x: idx % w,
      y: Math.trunc(idx / w),
    });

    const chasingOnlyFloor: DungeonFloor = deepFreeze({
      ...synthFloor,
      encounters: [
        {
          id: 'enc_chasing_a',
          speciesId: 'tide_stalker',
          pos: toPoint(chaseIdxA, synthFloor.width),
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
          resolved: false,
        },
        {
          id: 'enc_chasing_b',
          speciesId: 'aqueduct_elite',
          pos: toPoint(chaseIdxB, synthFloor.width),
          tier: 'elite',
          aiState: 'chasing',
          aggroRadius: 6,
          resolved: false,
        },
      ],
    });
    const chasingOnlyMask = buildCorrodeTideMask(chasingOnlyFloor);
    expect(chasingOnlyMask).toEqual(synthBaseMask);
    expect(chasingOnlyMask[chaseIdxA]).toBe(true);
    expect(chasingOnlyMask[chaseIdxB]).toBe(true);

    const mixedAiFloor: DungeonFloor = deepFreeze({
      ...chasingOnlyFloor,
      encounters: [
        ...chasingOnlyFloor.encounters,
        {
          id: 'enc_idle_turn0',
          speciesId: 'tide_stalker',
          pos: toPoint(idleIdx, synthFloor.width),
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
        },
      ],
    });
    const mixedAiMask = buildCorrodeTideMask(mixedAiFloor);
    expect(mixedAiMask[chaseIdxA]).toBe(true);
    expect(mixedAiMask[chaseIdxB]).toBe(true);
    expect(mixedAiMask[idleIdx]).toBe(false);

    // 5. advanceCorrodeTide carries Turn-0 floodedMask verbatim across turns 0 -> 1 -> 2 -> 3 -> 4
    //    with zero unwarned flips even as floor encounters chase or resolve, preserves reference
    //    identity on no-op turns, and normalizes degenerate turn inputs.
    const state0 = deepFreeze(evaluateCorrodeTide(procFloor, 0));
    const observedPhases: string[] = [state0.phase];
    let curState = state0;

    // No-op turn preserves exact object identity (including -0, fractional 0.9, and NaN)
    expect(advanceCorrodeTide(state0, 0)).toBe(state0);
    expect(advanceCorrodeTide(state0, -0)).toBe(state0);
    expect(advanceCorrodeTide(state0, 0.9)).toBe(state0);
    expect(advanceCorrodeTide(state0, Number.NaN)).toBe(state0);

    for (const nextTurn of [1, 2, 3, 4]) {
      const nextState = deepFreeze(advanceCorrodeTide(curState, nextTurn));
      expect(nextState.turn).toBe(nextTurn);
      expect(nextState.period).toBe(4);
      expect(nextState.floodedMask).toBe(state0.floodedMask);
      expect(nextState.floodedMask).toEqual(procBaseMask);
      expect(advanceCorrodeTide(nextState, nextTurn)).toBe(nextState);
      observedPhases.push(nextState.phase);
      curState = nextState;
    }
    expect(observedPhases).toEqual(['calm', 'calm', 'warning', 'surge', 'calm']);

    // Negative turn, stale-phase repair, -0 normalization, & non-4F floor state handling
    const negSurge = advanceCorrodeTide(state0, -1);
    expect(negSurge.turn).toBe(-1);
    expect(negSurge.phase).toBe('surge');
    expect(negSurge.floodedMask).toBe(state0.floodedMask);

    const negZeroState = deepFreeze({
      period: 4,
      turn: -0,
      phase: 'calm' as const,
      floodedMask: state0.floodedMask,
    });
    const normalizedZero = advanceCorrodeTide(negZeroState, 0);
    expect(Object.is(normalizedZero.turn, 0)).toBe(true);
    expect(normalizedZero.floodedMask).toBe(state0.floodedMask);

    const stalePhaseState = deepFreeze({
      period: 4,
      turn: 3,
      phase: 'calm' as const,
      floodedMask: state0.floodedMask,
    });
    const repairedPhase = advanceCorrodeTide(stalePhaseState, 3);
    expect(repairedPhase.phase).toBe('surge');
    expect(repairedPhase.floodedMask).toBe(state0.floodedMask);

    // Mid-run encounter state changes (idle -> chasing -> resolved) never alter the mask
    // carried by advanceCorrodeTide across turns.
    const floorWithResolvedAndChasing: DungeonFloor = deepFreeze({
      ...procFloor,
      playerPos: { x: pfx, y: pfy },
      encounters: procFloor.encounters.map((enc, idx) =>
        idx === 0
          ? { ...enc, pos: { x: pfx, y: pfy }, aiState: 'chasing' as const }
          : { ...enc, resolved: true },
      ),
    });
    const steppedSurge = advanceCorrodeTide(state0, 3);
    expect(steppedSurge.floodedMask).toBe(state0.floodedMask);
    expect(
      isTileUnderCorrodeTide(
        steppedSurge,
        floorWithResolvedAndChasing.playerPos.x,
        floorWithResolvedAndChasing.playerPos.y,
        floorWithResolvedAndChasing.width,
      ),
    ).toBe(true);

    // Procedural 4F chasing enemy on a flooded tile must NOT dry out that tile even on fresh mask build.
    const procChasingOnly: DungeonFloor = deepFreeze({
      ...procFloor,
      encounters: [
        ...procFloor.encounters,
        {
          id: 'proc_chasing_on_flood',
          speciesId: 'tide_stalker',
          pos: { x: pfx, y: pfy },
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
          resolved: false,
        },
      ],
    });
    expect(buildCorrodeTideMask(procChasingOnly)[procFloodedIdx]).toBe(true);

    const floor1State = deepFreeze(evaluateCorrodeTide(buildMultiRoomFloor(1).floor, 0));
    expect(advanceCorrodeTide(floor1State, 0)).toBe(floor1State);
    const floor1Turn3 = advanceCorrodeTide(floor1State, 3);
    expect(floor1Turn3.phase).toBe('calm');
    expect(floor1Turn3.turn).toBe(3);
    expect(floor1Turn3.floodedMask).toBe(floor1State.floodedMask);
  });

  it('[P2-Finding#6] varies 4F room drainage orientations and corridor start offsets while preserving room-permutation invariance and 500-seed procedural invariants', () => {
    // 1. Across 100 procedural 4F floors (useFloorProfile: true), verify diverse room drainage
    //    patterns (horizontal center, vertical channel, offset side channel, staggered twin basins)
    //    AND corridor start-offset variety (not pinned 100% to NW-most seg[0]).
    let horizontalCenterRooms = 0;
    let verticalChannelRooms = 0;
    let offsetSideChannelRooms = 0;
    let twinBasinRooms = 0;
    let tallerRoomsObserved = 0;
    let tallerRoomsHorizontalOnly = 0;

    let corridorStartsAtSeg0 = 0;
    let corridorStartsAwayFromSeg0 = 0;

    const dirs = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const;

    for (let seed = 1; seed <= 100; seed++) {
      const floor = deepFreeze(
        generateDungeonFloor(createDeterministicTestRng(seed), {
          floorIndex: 4,
          useFloorProfile: true,
        }),
      );
      const mask = buildCorrodeTideMask(floor);

      // Room-order permutation invariance across first 25 procedural 4F floors
      if (seed <= 25) {
        const shuffledRooms = [...floor.rooms].sort(
          (a, b) => ((b.id * 7 + seed) % 13) - ((a.id * 7 + seed) % 13),
        );
        const shuffledFloor = deepFreeze({
          ...floor,
          rooms: shuffledRooms,
        });
        expect(buildCorrodeTideMask(shuffledFloor)).toEqual(mask);
      }

      // Classify room interior drainage orientations
      for (const room of floor.rooms) {
        const minX = Math.max(0, Math.floor(room.x));
        const maxX = Math.min(floor.width - 1, Math.floor(room.x + room.width) - 1);
        const minY = Math.max(0, Math.floor(room.y));
        const maxY = Math.min(floor.height - 1, Math.floor(room.y + room.height) - 1);
        const rw = maxX - minX + 1;
        const rh = maxY - minY + 1;
        if (rw < 4 || rh < 4) continue;

        const floodedInterior: Point[] = [];
        for (let y = minY + 1; y <= maxY - 1; y++) {
          for (let x = minX + 1; x <= maxX - 1; x++) {
            const idx = y * floor.width + x;
            if (floor.tiles[idx] === 'floor' && mask[idx] === true) {
              floodedInterior.push({ x, y });
            }
          }
        }
        if (floodedInterior.length === 0) continue;

        const xs = new Set(floodedInterior.map((p) => p.x));
        const ys = new Set(floodedInterior.map((p) => p.y));
        const centerY = minY + Math.floor(rh / 2);

        if (rh > rw) {
          tallerRoomsObserved++;
          if (ys.size === 1 && xs.size >= 2) {
            tallerRoomsHorizontalOnly++;
          }
        }

        if (xs.size === 1 && ys.size >= 2) {
          verticalChannelRooms++;
        } else if (ys.size === 1 && xs.size >= 2) {
          const rowY = floodedInterior[0]!.y;
          if (rowY === centerY) {
            horizontalCenterRooms++;
          } else if (rowY === minY + 1 || rowY === maxY - 1) {
            offsetSideChannelRooms++;
          }
        } else if (floodedInterior.length === 2 && xs.size === 2 && ys.size === 2) {
          const [a, b] = floodedInterior;
          const isOppositeQuadrants =
            (a!.x === minX + 1 && a!.y === minY + 1 && b!.x === maxX - 1 && b!.y === maxY - 1) ||
            (a!.x === maxX - 1 && a!.y === minY + 1 && b!.x === minX + 1 && b!.y === maxY - 1);
          if (isOppositeQuadrants) {
            twinBasinRooms++;
          }
        }
      }

      // Inspect Pass-1 corridor segment flood start positions (segments of length >= 3)
      const corrVisited = new Uint8Array(floor.width * floor.height);
      for (let i = 0; i < floor.tiles.length; i++) {
        if (floor.tiles[i] !== 'corridor' || corrVisited[i] === 1) continue;
        const seg: number[] = [i];
        corrVisited[i] = 1;
        let head = 0;
        while (head < seg.length) {
          const cur = seg[head++]!;
          const cx = cur % floor.width;
          const cy = (cur - cx) / floor.width;
          for (const [dx, dy] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= floor.width || ny < 0 || ny >= floor.height) continue;
            const nxt = ny * floor.width + nx;
            if (floor.tiles[nxt] === 'corridor' && corrVisited[nxt] === 0) {
              corrVisited[nxt] = 1;
              seg.push(nxt);
            }
          }
        }
        if (seg.length >= 3 && seg.some((idx) => mask[idx] === true)) {
          if (mask[seg[0]!] === true) {
            corridorStartsAtSeg0++;
          } else {
            corridorStartsAwayFromSeg0++;
          }
        }
      }
    }

    expect(horizontalCenterRooms).toBeGreaterThan(0);
    expect(verticalChannelRooms).toBeGreaterThan(0);
    expect(offsetSideChannelRooms).toBeGreaterThan(0);
    expect(twinBasinRooms).toBeGreaterThan(0);
    expect(tallerRoomsObserved).toBeGreaterThan(0);
    expect(tallerRoomsHorizontalOnly).toBe(0);
    expect(corridorStartsAtSeg0).toBeGreaterThan(0);
    expect(corridorStartsAwayFromSeg0).toBeGreaterThan(0);

    // 2. Synthetic rh >= 8 even-height chambers never trap dry interior tiles with 0 dry neighbors.
    const gTall = createGridBuilder(28, 14);
    const tallA = gTall.carveRoom(0, 1, 1, 10, 8, 'spawn'); // rh = 8 (even)
    const tallB = gTall.carveRoom(1, 13, 1, 8, 8, 'normal'); // 8x8 (even)
    const tallC = gTall.carveRoom(2, 22, 1, 5, 10, 'stairs'); // 5x10 (rh = 10 > rw)
    gTall.carveCorridorH(11, 12, 3);
    gTall.carveCorridorH(11, 12, 6);
    gTall.carveCorridorH(21, 21, 4);
    gTall.carveCorridorH(21, 21, 7);
    const tallFloor = deepFreeze(
      gTall.buildFloor({
        floorIndex: 4,
        playerPos: tallA.center,
        stairsPos: tallC.center,
      }),
    );
    expect(tallB.height).toBe(8);
    const tallMask = buildCorrodeTideMask(tallFloor);
    assertDryWalkableConnectivity(tallFloor, tallMask);
    for (const room of tallFloor.rooms) {
      for (let y = room.y; y < room.y + room.height; y++) {
        for (let x = room.x; x < room.x + room.width; x++) {
          const idx = y * tallFloor.width + x;
          if (tallFloor.tiles[idx] === 'wall' || tallMask[idx] === true) continue;
          let dryNeighbors = 0;
          for (const [dx, dy] of dirs) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || nx >= tallFloor.width || ny < 0 || ny >= tallFloor.height) continue;
            const nIdx = ny * tallFloor.width + nx;
            if (tallFloor.tiles[nIdx] !== 'wall' && tallMask[nIdx] !== true) {
              dryNeighbors++;
            }
          }
          expect(
            dryNeighbors,
            `Dry room tile (${x},${y}) in tall chamber must retain >= 2 dry cardinal neighbors`,
          ).toBeGreaterThanOrEqual(2);
        }
      }
    }

    // 3. 500-seed procedural 4F invariant sweep (useFloorProfile: true):
    //    0 multi-loop collapses, max corridor flood run <= 2, 0 disconnected dry tiles,
    //    0 flooded Turn-0 idle encounters, >= 60% dry walkable tiles per room.
    for (let seed = 1; seed <= 500; seed++) {
      const floor = generateDungeonFloor(createDeterministicTestRng(seed), {
        floorIndex: 4,
        useFloorProfile: true,
      });
      const allDry = new Array<boolean>(floor.width * floor.height).fill(false);
      const baseLoops = countDryCorridorLoops(floor, allDry);
      const mask = buildCorrodeTideMask(floor);
      const dryLoops = countDryCorridorLoops(floor, mask);

      if (baseLoops >= 2) {
        expect(
          dryLoops,
          `4F seed ${seed} (baseLoops=${baseLoops}) must retain >= 1 dry flanking loop`,
        ).toBeGreaterThanOrEqual(1);
      }
      expect(getMaxFloodedCorridorRun(floor, mask)).toBeLessThanOrEqual(2);
      expect(getMaxFloodedWalkableCompTouchingCorridor(floor, mask)).toBeLessThanOrEqual(2);

      for (const enc of floor.encounters) {
        if (!enc.resolved && enc.aiState === 'idle') {
          expect(
            mask[enc.pos.y * floor.width + enc.pos.x],
            `4F seed ${seed} Turn-0 idle encounter ${enc.id} must never flood`,
          ).toBe(false);
        }
      }

      for (const room of floor.rooms) {
        let walkable = 0;
        let dry = 0;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const idx = y * floor.width + x;
            if (floor.tiles[idx] !== 'wall') {
              walkable++;
              if (!mask[idx]) dry++;
            }
          }
        }
        expect(dry).toBeGreaterThanOrEqual(Math.max(1, Math.ceil(walkable * 0.6)));
      }

      assertDryWalkableConnectivity(floor, mask);
    }
  });

  it('[P1-6ff0e6c3] protects active traps, preserves G \\ (activeTraps U floodedTiles) connectivity on minimal 11x5 2-corridor loops, and handles trap edge cases', () => {
    // Minimal 11x5 synthetic 2-corridor loop:
    //   Room 0 (spawn, 3x3 at x=1..3, y=1..3) <-> Room 1 (stairs, 3x3 at x=7..9, y=1..3)
    //   Corridor A (north): (4,1), (5,1), (6,1)
    //   Corridor B (south): (4,3), (5,3), (6,3)
    const buildLoop11x5 = (traps?: readonly TrapNode[]): DungeonFloor => {
      const g = createGridBuilder(11, 5);
      const rSpawn = g.carveRoom(0, 1, 1, 3, 3, 'spawn');
      const rStairs = g.carveRoom(1, 7, 1, 3, 3, 'stairs');
      g.carveCorridorH(4, 6, 1); // Corridor A
      g.carveCorridorH(4, 6, 3); // Corridor B
      return deepFreeze(
        g.buildFloor({
          floorIndex: 4,
          playerPos: rSpawn.center,
          stairsPos: rStairs.center,
          ...(traps !== undefined ? { traps } : {}),
        }),
      );
    };

    const baselineFloor = buildLoop11x5();
    const baselineMask = buildCorrodeTideMask(baselineFloor);
    // Baseline sanity: Corridor A floods (including (5,1)), Corridor B remains dry.
    expect(baselineMask[1 * 11 + 5]).toBe(true);
    expect([4, 5, 6].some((x) => baselineMask[3 * 11 + x])).toBe(false);
    // Undefined traps === empty traps array
    expect(buildCorrodeTideMask(buildLoop11x5([]))).toEqual(baselineMask);

    // Case A: Active trap directly on Corridor A tile (5, 1) -> MUST NOT flood!
    const caseAFloor = buildLoop11x5([
      {
        id: 'trap_corridor_a',
        pos: { x: 5, y: 1 },
        kind: 'corrode_snare',
        triggered: false,
        disarmed: false,
        visible: true,
      },
    ]);
    const caseAMask = buildCorrodeTideMask(caseAFloor);
    expect(
      caseAMask[1 * 11 + 5],
      'Case A: active trap on Corridor A must never be flooded',
    ).toBe(false);
    expect(getMaxFloodedCorridorRun(caseAFloor, caseAMask)).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(caseAFloor, caseAMask);
    assertSafeDryWalkableConnectivity(caseAFloor, caseAMask);

    // Case B: Active trap on Corridor B tile (5, 3) -> Corridor A is the SOLE hazard-free
    // bypass, so Corridor A MUST stay 100% dry & G \ (activeTraps U floodedTiles) connected!
    const caseBFloor = buildLoop11x5([
      {
        id: 'trap_corridor_b',
        pos: { x: 5, y: 3 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      },
    ]);
    const caseBMask = buildCorrodeTideMask(caseBFloor);
    expect(caseBMask[3 * 11 + 5]).toBe(false);
    for (const x of [4, 5, 6]) {
      expect(
        caseBMask[1 * 11 + x],
        `Case B: Corridor A tile (${x},1) must remain dry when Corridor B holds an active trap`,
      ).toBe(false);
    }
    const caseBReachable = computeSafeDryReachable(
      caseBFloor,
      caseBMask,
      buildActiveTrapMask(caseBFloor),
    );
    expect(caseBReachable[caseBFloor.stairsPos.y * 11 + caseBFloor.stairsPos.x]).toBe(1);
    assertSafeDryWalkableConnectivity(caseBFloor, caseBMask);
    // Also verify the active trap tile (5,3) is NOT marooned between two flooded tiles in G \ flooded.
    assertDryWalkableConnectivity(caseBFloor, caseBMask);

    // Case B resolved: once Corridor B's trap is triggered OR disarmed, Corridor A CAN flood again!
    const caseBTriggeredFloor = buildLoop11x5([
      {
        id: 'trap_corridor_b',
        pos: { x: 5, y: 3 },
        kind: 'spike_plate',
        triggered: true,
        disarmed: false,
        visible: true,
      },
    ]);
    const caseBTriggeredMask = buildCorrodeTideMask(caseBTriggeredFloor);
    expect(caseBTriggeredMask).toEqual(baselineMask);
    expect([4, 5, 6].some((x) => caseBTriggeredMask[1 * 11 + x])).toBe(true);

    const caseBDisarmedFloor = buildLoop11x5([
      {
        id: 'trap_corridor_b',
        pos: { x: 5, y: 3 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: true,
        visible: true,
      },
    ]);
    const caseBDisarmedMask = buildCorrodeTideMask(caseBDisarmedFloor);
    expect(caseBDisarmedMask).toEqual(baselineMask);
    expect([4, 5, 6].some((x) => caseBDisarmedMask[1 * 11 + x])).toBe(true);

    // Edge case 1: Malformed / OOB / fractional / NaN / wall trap coordinates are safely ignored.
    const malformedTrapsFloor = buildLoop11x5([
      {
        id: 'trap_oob_neg',
        pos: { x: -1, y: 1 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      },
      {
        id: 'trap_oob_high',
        pos: { x: 99, y: 99 },
        kind: 'ember_vent',
        triggered: false,
        disarmed: false,
        visible: true,
      },
      {
        id: 'trap_frac',
        pos: { x: 5.5, y: 1 },
        kind: 'corrode_snare',
        triggered: false,
        disarmed: false,
        visible: true,
      },
      {
        id: 'trap_nan',
        pos: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      },
      {
        id: 'trap_on_wall',
        pos: { x: 5, y: 2 },
        kind: 'spike_plate',
        triggered: false,
        disarmed: false,
        visible: true,
      },
    ]);
    expect(buildCorrodeTideMask(malformedTrapsFloor)).toEqual(baselineMask);

    // Edge case 2: Duplicate active traps inside a room & trap array permutation invariance.
    const gRoomTrap = createGridBuilder(15, 7);
    const rtA = gRoomTrap.carveRoom(0, 1, 1, 5, 5, 'spawn');
    const rtB = gRoomTrap.carveRoom(1, 9, 1, 5, 5, 'stairs');
    gRoomTrap.carveCorridorH(6, 8, 2);
    gRoomTrap.carveCorridorH(6, 8, 4);
    const roomTrapA: TrapNode = {
      id: 'room_trap_1',
      pos: { x: 10, y: 3 },
      kind: 'ember_vent',
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const roomTrapDup: TrapNode = {
      id: 'room_trap_dup',
      pos: { x: 10, y: 3 },
      kind: 'spike_plate',
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const roomTrapOther: TrapNode = {
      id: 'corr_trap_2',
      pos: { x: 7, y: 4 },
      kind: 'corrode_snare',
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const singleTrapFloor = deepFreeze(
      gRoomTrap.buildFloor({
        floorIndex: 4,
        playerPos: rtA.center,
        stairsPos: rtB.center,
        traps: [roomTrapA, roomTrapOther],
      }),
    );
    const dupTrapFloor = deepFreeze(
      gRoomTrap.buildFloor({
        floorIndex: 4,
        playerPos: rtA.center,
        stairsPos: rtB.center,
        traps: [roomTrapOther, roomTrapA, roomTrapDup],
      }),
    );
    const singleTrapMask = buildCorrodeTideMask(singleTrapFloor);
    const dupTrapMask = buildCorrodeTideMask(dupTrapFloor);
    expect(dupTrapMask).toEqual(singleTrapMask);
    expect(singleTrapMask[3 * 15 + 10]).toBe(false);
    expect(singleTrapMask[4 * 15 + 7]).toBe(false);
    assertDryWalkableConnectivity(singleTrapFloor, singleTrapMask);
    assertSafeDryWalkableConnectivity(singleTrapFloor, singleTrapMask);

    // Edge case 3: Active trap on a single-corridor bridge must NOT let adjacent bridge
    // corridor tiles flood and disconnect G \ floodedTiles.
    const gTrapBridge = createGridBuilder(11, 5);
    const tbSpawn = gTrapBridge.carveRoom(0, 1, 1, 3, 3, 'spawn');
    const tbStairs = gTrapBridge.carveRoom(1, 7, 1, 3, 3, 'stairs');
    gTrapBridge.carveCorridorH(4, 6, 2);
    const trapBridgeFloor = deepFreeze(
      gTrapBridge.buildFloor({
        floorIndex: 4,
        playerPos: tbSpawn.center,
        stairsPos: tbStairs.center,
        traps: [
          {
            id: 'bridge_trap',
            pos: { x: 5, y: 2 },
            kind: 'corrode_snare',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      }),
    );
    const trapBridgeMask = buildCorrodeTideMask(trapBridgeFloor);
    expect([4, 5, 6].every((x) => trapBridgeMask[2 * 11 + x] === false)).toBe(true);
    assertDryWalkableConnectivity(trapBridgeFloor, trapBridgeMask);

    // Edge case 4: 2-loop floor where an active trap reduces baseSafeLoops from 2 -> 1 must
    // still preserve >= 1 dry tactical loop in G \ floodedTiles (no 2 -> 0 dry loop collapse).
    const gTwoLoop = createGridBuilder(13, 11);
    const tl0 = gTwoLoop.carveRoom(0, 1, 1, 3, 3, 'spawn');
    gTwoLoop.carveRoom(1, 9, 1, 3, 3, 'normal');
    gTwoLoop.carveRoom(2, 9, 7, 3, 3, 'normal');
    const tl3 = gTwoLoop.carveRoom(3, 1, 7, 3, 3, 'stairs');
    gTwoLoop.carveCorridorH(4, 8, 1); // Loop A north (even seg 0)
    gTwoLoop.carveCorridorH(4, 8, 3); // Loop A south (odd seg 1)
    gTwoLoop.carveCorridorV(10, 4, 6); // Bridge R1 <-> R2 (even seg 2)
    gTwoLoop.carveCorridorH(4, 8, 7); // Loop B north (odd seg 3)
    gTwoLoop.carveCorridorH(4, 8, 9); // Loop B south (even seg 4)
    const twoLoopTrappedFloor = deepFreeze(
      gTwoLoop.buildFloor({
        floorIndex: 4,
        playerPos: tl0.center,
        stairsPos: tl3.center,
        traps: [
          {
            id: 'loop_a_trap',
            pos: { x: 6, y: 1 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      }),
    );
    const allFalseTwoLoop = new Array<boolean>(13 * 11).fill(false);
    const twoLoopTrapMask = buildActiveTrapMask(twoLoopTrappedFloor);
    expect(countDryCorridorLoops(twoLoopTrappedFloor, allFalseTwoLoop)).toBe(2);
    expect(countDryCorridorLoops(twoLoopTrappedFloor, twoLoopTrapMask)).toBe(1);
    const twoLoopMask = buildCorrodeTideMask(twoLoopTrappedFloor);
    expect(twoLoopMask[1 * 13 + 6]).toBe(false);
    expect(
      countDryCorridorLoops(twoLoopTrappedFloor, twoLoopMask),
      '2-loop floor with 1 active trap must retain >= 1 dry tactical loop in G \\ floodedTiles',
    ).toBeGreaterThanOrEqual(1);
    assertDryWalkableConnectivity(twoLoopTrappedFloor, twoLoopMask);
    assertSafeDryWalkableConnectivity(twoLoopTrappedFloor, twoLoopMask);

    // Edge case 5: Active trap occupying the entire 1x1 spawn room must fall back to
    // protecting floor.playerPos rather than treating the trapped tile as a valid safe spawn anchor.
    const gTrappedSpawn = createGridBuilder(7, 7);
    for (let y = 1; y <= 5; y++) {
      for (let x = 1; x <= 5; x++) {
        gTrappedSpawn.setTile(x, y, 'floor');
      }
    }
    const trappedSpawnBase = gTrappedSpawn.buildFloor({
      floorIndex: 4,
      playerPos: { x: 3, y: 3 },
      stairsPos: { x: 5, y: 5 },
      traps: [
        {
          id: 'spawn_trap',
          pos: { x: 1, y: 1 },
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        },
      ],
    });
    const trapped1x1SpawnFloor = deepFreeze({
      ...trappedSpawnBase,
      rooms: [
        {
          id: 0,
          x: 1,
          y: 1,
          width: 1,
          height: 1,
          center: { x: 1, y: 1 },
          kind: 'spawn' as const,
        },
      ],
    });
    const trapped1x1SpawnMask = buildCorrodeTideMask(trapped1x1SpawnFloor);
    expect(trapped1x1SpawnMask[1 * 7 + 1]).toBe(false);
    expect(
      trapped1x1SpawnMask[3 * 7 + 3],
      'Fallback playerPos protection must prevent Pass 3 from flooding playerPos when spawn room is fully trapped',
    ).toBe(false);
    assertDryWalkableConnectivity(trapped1x1SpawnFloor, trapped1x1SpawnMask);
    assertSafeDryWalkableConnectivity(trapped1x1SpawnFloor, trapped1x1SpawnMask);

    // Edge case 6: Heavily trapped 2x2 / 3x3 rooms and T1 - c - T2 corridor trap pairs.
    const gAdjTraps = createGridBuilder(15, 7);
    const atSpawn = gAdjTraps.carveRoom(0, 1, 1, 2, 2, 'spawn');
    const atStairs = gAdjTraps.carveRoom(1, 11, 1, 3, 5, 'stairs');
    gAdjTraps.carveCorridorH(3, 10, 1);
    gAdjTraps.carveCorridorH(3, 10, 5);
    gAdjTraps.carveCorridorV(2, 3, 5);
    const adjTrapsFloor = deepFreeze(
      gAdjTraps.buildFloor({
        floorIndex: 4,
        playerPos: atSpawn.center,
        stairsPos: atStairs.center,
        traps: [
          {
            id: 'room_small_trap',
            pos: { x: 1, y: 1 },
            kind: 'ember_vent',
            triggered: false,
            disarmed: false,
            visible: true,
          },
          {
            id: 'corr_t1',
            pos: { x: 5, y: 1 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
          {
            id: 'corr_t2',
            pos: { x: 7, y: 1 },
            kind: 'corrode_snare',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      }),
    );
    const adjTrapsMask = buildCorrodeTideMask(adjTrapsFloor);
    expect(adjTrapsMask[1 * 15 + 1]).toBe(false);
    expect(adjTrapsMask[1 * 15 + 5]).toBe(false);
    expect(adjTrapsMask[1 * 15 + 7]).toBe(false);
    expect(getMaxFloodedCorridorRun(adjTrapsFloor, adjTrapsMask)).toBeLessThanOrEqual(2);
    assertDryWalkableConnectivity(adjTrapsFloor, adjTrapsMask);
    // All 2x2 room tiles must remain dry because 1 active trap leaves 3 safe tiles == ceil(4*0.6)
    let smallRoomFlooded = 0;
    for (let y = 1; y <= 2; y++) {
      for (let x = 1; x <= 2; x++) {
        if (adjTrapsMask[y * 15 + x]) smallRoomFlooded++;
      }
    }
    expect(smallRoomFlooded).toBe(0);
  });

  it('[P1-6ff0e6c3] satisfies 500-seed procedural 4F trap+tide stress invariants with zero active-trap floods, zero safe-graph disconnects, and zero dry+trap-free multi-loop collapses', () => {
    let totalActiveTraps = 0;
    let floodedActiveTraps = 0;
    let disconnectedSafeFloors = 0;
    let disconnectedDryFloors = 0;
    let unreachablePoiFloors = 0;
    let multiLoopSafeFloors = 0;
    let collapsedSafeMultiLoopFloors = 0;
    let multiLoopDryFloors = 0;
    let collapsedDryMultiLoopFloors = 0;
    let exceededCorridorRunFloors = 0;
    let roomDryQuotaViolations = 0;
    let floorsWithFloodedTiles = 0;
    let floorsWithFloodedCorridors = 0;
    let maxObservedCorridorRun = 0;
    let maxObservedCorridorComp = 0;

    for (let seed = 1; seed <= 500; seed++) {
      const floor = generateDungeonFloor(createDeterministicTestRng(seed), {
        floorIndex: 4,
        useFloorProfile: true,
        includeVault: true,
        includeSanctuary: true,
        includeTraps: true,
      });
      const mask = buildCorrodeTideMask(floor);
      const allDryMask = new Array<boolean>(floor.width * floor.height).fill(false);
      const activeTrapMask = buildActiveTrapMask(floor);
      const combinedHazardMask = combineHazardMasks(mask, activeTrapMask);

      // 1. Active traps must NEVER be flooded.
      for (const trap of floor.traps ?? []) {
        if (!trap.triggered && !trap.disarmed) {
          totalActiveTraps++;
          if (mask[trap.pos.y * floor.width + trap.pos.x] === true) {
            floodedActiveTraps++;
          }
        }
      }

      // 2. G \ (activeTraps U floodedTiles) must stay 100% connected from playerPos
      //    to stairsPos, all shrines, sanctuaries, vaults, rooms, and idle encounters.
      const reachable = computeSafeDryReachable(floor, mask, activeTrapMask);
      let safeTotal = 0;
      let safeReached = 0;
      for (let i = 0; i < floor.width * floor.height; i++) {
        const t = floor.tiles[i];
        if (t !== undefined && t !== 'wall' && combinedHazardMask[i] !== true) {
          safeTotal++;
          if (reachable[i] === 1) safeReached++;
        }
      }
      if (safeTotal === 0 || safeReached !== safeTotal) {
        disconnectedSafeFloors++;
      }

      const requiredPoints: Point[] = [
        floor.playerPos,
        floor.stairsPos,
        ...floor.shrines.map((s) => s.pos),
        ...(floor.sanctuaries ?? []).map((s) => s.pos),
        ...(floor.vaults ?? []).map((v) => v.pos),
        ...floor.encounters
          .filter((e) => !e.resolved && e.aiState === 'idle')
          .map((e) => e.pos),
      ];
      let poiMissing = false;
      for (const pt of requiredPoints) {
        if (reachable[pt.y * floor.width + pt.x] !== 1) {
          poiMissing = true;
          break;
        }
      }
      if (!poiMissing) {
        for (const room of floor.rooms) {
          let roomReached = false;
          for (let y = room.y; y < room.y + room.height && !roomReached; y++) {
            for (let x = room.x; x < room.x + room.width && !roomReached; x++) {
              if (reachable[y * floor.width + x] === 1) {
                roomReached = true;
              }
            }
          }
          if (!roomReached) {
            poiMissing = true;
            break;
          }
        }
      }
      if (poiMissing) {
        unreachablePoiFloors++;
      }

      // 2b. G \ floodedTiles must also remain 100% connected (no marooned active trap islands).
      const allDryReachable = computeSafeDryReachable(floor, mask, allDryMask);
      let dryTotal = 0;
      let dryReached = 0;
      for (let i = 0; i < floor.width * floor.height; i++) {
        const t = floor.tiles[i];
        if (t !== undefined && t !== 'wall' && mask[i] !== true) {
          dryTotal++;
          if (allDryReachable[i] === 1) dryReached++;
        }
      }
      if (dryTotal === 0 || dryReached !== dryTotal) {
        disconnectedDryFloors++;
      }

      // 3. Multi-loop floors over BOTH dry+trap-free tiles AND dry walkable tiles must retain >= 1 loop.
      const baseSafeLoops = countDryCorridorLoops(floor, activeTrapMask);
      const finalSafeLoops = countDryCorridorLoops(floor, combinedHazardMask);
      if (baseSafeLoops >= 2) {
        multiLoopSafeFloors++;
        if (finalSafeLoops < 1) {
          collapsedSafeMultiLoopFloors++;
        }
      }
      const baseDryLoops = countDryCorridorLoops(floor, allDryMask);
      const finalDryLoops = countDryCorridorLoops(floor, mask);
      if (baseDryLoops >= 2) {
        multiLoopDryFloors++;
        if (finalDryLoops < 1) {
          collapsedDryMultiLoopFloors++;
        }
      }

      // 4. Max corridor flood run <= 2 and >= 60% dry walkable tiles per room.
      if (mask.some((v) => v === true)) {
        floorsWithFloodedTiles++;
      }
      const run = getMaxFloodedCorridorRun(floor, mask);
      if (run > 0) {
        floorsWithFloodedCorridors++;
      }
      const comp = getMaxFloodedWalkableCompTouchingCorridor(floor, mask);
      if (run > maxObservedCorridorRun) maxObservedCorridorRun = run;
      if (comp > maxObservedCorridorComp) maxObservedCorridorComp = comp;
      if (run > 2 || comp > 2) {
        exceededCorridorRunFloors++;
      }

      for (const room of floor.rooms) {
        let walkable = 0;
        let dry = 0;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const idx = y * floor.width + x;
            if (floor.tiles[idx] !== 'wall') {
              walkable++;
              if (!mask[idx]) dry++;
            }
          }
        }
        if (dry < Math.max(1, Math.ceil(walkable * 0.6))) {
          roomDryQuotaViolations++;
        }
      }
    }

    expect(totalActiveTraps).toBeGreaterThan(0);
    expect(multiLoopSafeFloors).toBeGreaterThan(0);
    expect(multiLoopDryFloors).toBeGreaterThan(0);
    expect(floorsWithFloodedTiles).toBe(500);
    expect(floorsWithFloodedCorridors).toBe(500);
    expect(
      {
        floodedActiveTraps,
        disconnectedSafeFloors,
        disconnectedDryFloors,
        unreachablePoiFloors,
        collapsedSafeMultiLoopFloors,
        collapsedDryMultiLoopFloors,
        exceededCorridorRunFloors,
        roomDryQuotaViolations,
      },
      `500-seed 4F trap+tide stress metrics (totalActiveTraps=${totalActiveTraps}, multiLoopSafeFloors=${multiLoopSafeFloors}, multiLoopDryFloors=${multiLoopDryFloors}, maxRun=${maxObservedCorridorRun}, maxComp=${maxObservedCorridorComp})`,
    ).toEqual({
      floodedActiveTraps: 0,
      disconnectedSafeFloors: 0,
      disconnectedDryFloors: 0,
      unreachablePoiFloors: 0,
      collapsedSafeMultiLoopFloors: 0,
      collapsedDryMultiLoopFloors: 0,
      exceededCorridorRunFloors: 0,
      roomDryQuotaViolations: 0,
    });

    // 5. Compact 18x14 4F trap+tide sweep (200 seeds) verifying cramped topologies preserve all invariants.
    let compactTraps = 0;
    let compactFloodedTraps = 0;
    let compactSafeDisc = 0;
    let compactDryDisc = 0;
    let compactSafeLoopCollapse = 0;
    let compactDryLoopCollapse = 0;
    let compactRunExceed = 0;
    let compactQuotaFail = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const floor = generateDungeonFloor(createDeterministicTestRng(seed), {
        width: 18,
        height: 14,
        floorIndex: 4,
        useFloorProfile: true,
        includeVault: true,
        includeSanctuary: true,
        includeTraps: true,
      });
      const mask = buildCorrodeTideMask(floor);
      const allDryMask = new Array<boolean>(floor.width * floor.height).fill(false);
      const activeTrapMask = buildActiveTrapMask(floor);
      const combinedHazardMask = combineHazardMasks(mask, activeTrapMask);

      for (const trap of floor.traps ?? []) {
        if (!trap.triggered && !trap.disarmed) {
          compactTraps++;
          if (mask[trap.pos.y * floor.width + trap.pos.x] === true) {
            compactFloodedTraps++;
          }
        }
      }

      const safeReach = computeSafeDryReachable(floor, mask, activeTrapMask);
      let safeTotal = 0;
      let safeReached = 0;
      const dryReach = computeSafeDryReachable(floor, mask, allDryMask);
      let dryTotal = 0;
      let dryReached = 0;
      for (let i = 0; i < floor.width * floor.height; i++) {
        const t = floor.tiles[i];
        if (t !== undefined && t !== 'wall') {
          if (combinedHazardMask[i] !== true) {
            safeTotal++;
            if (safeReach[i] === 1) safeReached++;
          }
          if (mask[i] !== true) {
            dryTotal++;
            if (dryReach[i] === 1) dryReached++;
          }
        }
      }
      if (safeTotal === 0 || safeReached !== safeTotal) compactSafeDisc++;
      if (dryTotal === 0 || dryReached !== dryTotal) compactDryDisc++;

      if (
        countDryCorridorLoops(floor, activeTrapMask) >= 2 &&
        countDryCorridorLoops(floor, combinedHazardMask) < 1
      ) {
        compactSafeLoopCollapse++;
      }
      if (
        countDryCorridorLoops(floor, allDryMask) >= 2 &&
        countDryCorridorLoops(floor, mask) < 1
      ) {
        compactDryLoopCollapse++;
      }
      if (
        getMaxFloodedCorridorRun(floor, mask) > 2 ||
        getMaxFloodedWalkableCompTouchingCorridor(floor, mask) > 2
      ) {
        compactRunExceed++;
      }
      for (const room of floor.rooms) {
        let walkable = 0;
        let dry = 0;
        for (let y = room.y; y < room.y + room.height; y++) {
          for (let x = room.x; x < room.x + room.width; x++) {
            const idx = y * floor.width + x;
            if (floor.tiles[idx] !== 'wall') {
              walkable++;
              if (!mask[idx]) dry++;
            }
          }
        }
        if (dry < Math.max(1, Math.ceil(walkable * 0.6))) {
          compactQuotaFail++;
        }
      }
    }
    expect(compactTraps).toBeGreaterThan(0);
    expect({
      compactFloodedTraps,
      compactSafeDisc,
      compactDryDisc,
      compactSafeLoopCollapse,
      compactDryLoopCollapse,
      compactRunExceed,
      compactQuotaFail,
    }).toEqual({
      compactFloodedTraps: 0,
      compactSafeDisc: 0,
      compactDryDisc: 0,
      compactSafeLoopCollapse: 0,
      compactDryLoopCollapse: 0,
      compactRunExceed: 0,
      compactQuotaFail: 0,
    });
  });

  it('re-exports advanceCorrodeTide from src/sim/dungeon/index.ts alongside evaluateCorrodeTide and buildCorrodeTideMask', () => {
    expect(dungeonBarrel.advanceCorrodeTide).toBe(advanceCorrodeTide);
    expect(dungeonBarrel.evaluateCorrodeTide).toBe(evaluateCorrodeTide);
    expect(dungeonBarrel.buildCorrodeTideMask).toBe(buildCorrodeTideMask);

    const { floor: floor4 } = buildMultiRoomFloor(4);
    const s0 = deepFreeze(dungeonBarrel.evaluateCorrodeTide(floor4, 0));
    const s3 = deepFreeze(dungeonBarrel.advanceCorrodeTide(s0, 3));
    expect(s3.phase).toBe('surge');
    expect(s3.floodedMask).toBe(s0.floodedMask);

    // Non-finite and negative fractional turn edge cases via barrel export
    expect(dungeonBarrel.advanceCorrodeTide(s0, Number.POSITIVE_INFINITY)).toBe(s0);
    expect(dungeonBarrel.advanceCorrodeTide(s0, Number.NEGATIVE_INFINITY)).toBe(s0);
    const resetFromInf = dungeonBarrel.advanceCorrodeTide(s3, Number.POSITIVE_INFINITY);
    expect(resetFromInf.turn).toBe(0);
    expect(resetFromInf.phase).toBe('calm');
    expect(resetFromInf.floodedMask).toBe(s0.floodedMask);
    const resetFromNegInf = dungeonBarrel.advanceCorrodeTide(s3, Number.NEGATIVE_INFINITY);
    expect(resetFromNegInf.turn).toBe(0);
    expect(resetFromNegInf.phase).toBe('calm');
    expect(resetFromNegInf.floodedMask).toBe(s0.floodedMask);
    const negFrac = dungeonBarrel.advanceCorrodeTide(s0, -0.5);
    expect(negFrac.turn).toBe(-1);
    expect(negFrac.phase).toBe('surge');
    expect(negFrac.floodedMask).toBe(s0.floodedMask);
  });
});

// =============================================================================
// 3b. [P2] Defensive Grid & Malformed-Input Hardening (Parity with fov.ts)
// =============================================================================

describe('[P2] Defensive grid & malformed-input hardening in themes.ts (parity with fov.ts)', () => {
  it('returns floor unchanged (no blackout) from applyPatrolLanternVisibility when 5x5 tiles are truncated (24) or overlong (26)', () => {
    const g = createGridBuilder(5, 5);
    g.carveRoom(0, 1, 1, 3, 3, 'spawn');
    const base = updateFloorVisibility(
      g.buildFloor({
        floorIndex: 3,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 3, y: 3 },
        visionRadius: 3,
      }),
    );
    expect(base.visible.some((v) => v === true)).toBe(true);

    const activeLantern: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'patrol_lantern_1',
        route: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
        ],
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);

    const truncatedFloor: DungeonFloor = deepFreeze({
      ...base,
      tiles: base.tiles.slice(0, 24),
    });
    const overlongFloor: DungeonFloor = deepFreeze({
      ...base,
      tiles: [...base.tiles, 'wall'],
    });

    // Must match updateFloorVisibility: return exact input floor unchanged, never wipe visible to all-false
    expect(updateFloorVisibility(truncatedFloor)).toBe(truncatedFloor);
    expect(updateFloorVisibility(overlongFloor)).toBe(overlongFloor);
    expect(applyPatrolLanternVisibility(truncatedFloor, [])).toBe(truncatedFloor);
    expect(applyPatrolLanternVisibility(overlongFloor, [])).toBe(overlongFloor);
    expect(applyPatrolLanternVisibility(truncatedFloor, activeLantern)).toBe(truncatedFloor);
    expect(applyPatrolLanternVisibility(overlongFloor, activeLantern)).toBe(overlongFloor);

    // Other grid-consuming theme APIs must also reject mismatched tiles cleanly
    expect(createPatrolLanterns(truncatedFloor)).toEqual([]);
    expect(createPatrolLanterns(overlongFloor)).toEqual([]);
    const truncated4F: DungeonFloor = deepFreeze({ ...truncatedFloor, floorIndex: 4 });
    const overlong4F: DungeonFloor = deepFreeze({ ...overlongFloor, floorIndex: 4 });
    expect(buildCorrodeTideMask(truncated4F)).toEqual([]);
    expect(buildCorrodeTideMask(overlong4F)).toEqual([]);
  });

  it('survives null/undefined/array floor, width*height > 0xffffffff, malformed playerPos, and non-array/short visible/explored without throwing', () => {
    const activeLantern: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'patrol_lantern_1',
        route: [
          { x: 2, y: 2 },
          { x: 3, y: 2 },
        ],
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);

    // 1. null / undefined / array floor inputs across all theme entry points
    for (const badFloor of [null, undefined, []] as unknown as readonly DungeonFloor[]) {
      expect(() => applyPatrolLanternVisibility(badFloor, [])).not.toThrow();
      expect(applyPatrolLanternVisibility(badFloor, [])).toBe(badFloor);
      expect(applyPatrolLanternVisibility(badFloor, activeLantern)).toBe(badFloor);

      expect(() => createPatrolLanterns(badFloor)).not.toThrow();
      expect(createPatrolLanterns(badFloor)).toEqual([]);

      expect(() => buildCorrodeTideMask(badFloor)).not.toThrow();
      expect(buildCorrodeTideMask(badFloor)).toEqual([]);

      let tideState = evaluateCorrodeTide(badFloor, 3);
      expect(tideState.floodedMask).toEqual([]);
      expect(tideState.phase).toBe('calm');
      expect(() => advanceCorrodeTide(tideState, 4)).not.toThrow();
      tideState = advanceCorrodeTide(tideState, 4);
      expect(tideState.floodedMask).toEqual([]);

      // Direct malformed prev state passed to advanceCorrodeTide & isTileUnderCorrodeTide
      const badState = badFloor as unknown as ReturnType<typeof evaluateCorrodeTide>;
      expect(() => advanceCorrodeTide(badState, 3)).not.toThrow();
      const recovered = advanceCorrodeTide(badState, 3);
      expect(recovered.phase).toBe('calm');
      expect(recovered.floodedMask).toEqual([]);
      expect(isTileUnderCorrodeTide(badState, 0, 0, 5)).toBe(false);
    }

    // 2. width * height > 0xffffffff (must not throw RangeError)
    const g5 = createGridBuilder(5, 5);
    g5.carveRoom(0, 1, 1, 3, 3, 'spawn');
    const valid3F = deepFreeze(
      updateFloorVisibility(
        g5.buildFloor({
          floorIndex: 3,
          playerPos: { x: 2, y: 2 },
          stairsPos: { x: 3, y: 3 },
          visionRadius: 3,
        }),
      ),
    );
    const valid4F = deepFreeze({ ...valid3F, floorIndex: 4 });

    const overflowFloor3F = deepFreeze({
      ...valid3F,
      width: 0x10000,
      height: 0x10000,
    });
    const overflowFloor4F = deepFreeze({
      ...valid4F,
      width: 0x10000,
      height: 0x10000,
    });

    expect(() => applyPatrolLanternVisibility(overflowFloor3F, [])).not.toThrow();
    expect(applyPatrolLanternVisibility(overflowFloor3F, [])).toBe(overflowFloor3F);
    expect(() => createPatrolLanterns(overflowFloor3F)).not.toThrow();
    expect(createPatrolLanterns(overflowFloor3F)).toEqual([]);
    expect(() => buildCorrodeTideMask(overflowFloor4F)).not.toThrow();
    expect(buildCorrodeTideMask(overflowFloor4F)).toEqual([]);
    expect(() => evaluateCorrodeTide(overflowFloor4F, 3)).not.toThrow();
    const overflowTide = evaluateCorrodeTide(overflowFloor4F, 3);
    expect(overflowTide.floodedMask).toEqual([]);
    expect(() => advanceCorrodeTide(overflowTide, 4)).not.toThrow();

    // 3. Malformed / null / undefined / array playerPos on valid 3F & 4F floors
    for (const badPos of [null, undefined, [], [2, 2], '2,2', 42] as unknown as readonly Point[]) {
      const badPos3F: DungeonFloor = deepFreeze({
        ...valid3F,
        playerPos: badPos,
      });
      const badPos4F: DungeonFloor = deepFreeze({
        ...valid4F,
        playerPos: badPos,
      });

      expect(() => applyPatrolLanternVisibility(badPos3F, [])).not.toThrow();
      const visNoLantern = applyPatrolLanternVisibility(badPos3F, []);
      expect(visNoLantern.visible.length).toBe(25);
      expect(visNoLantern.visible.every((v) => v === false)).toBe(true);
      expect(visNoLantern.explored.length).toBe(25);

      const visWithLantern = applyPatrolLanternVisibility(badPos3F, activeLantern);
      expect(visWithLantern.visible[2 * 5 + 2]).toBe(true);
      expect(visWithLantern.explored[2 * 5 + 2]).toBe(true);

      expect(() => createPatrolLanterns(badPos3F)).not.toThrow();
      expect(() => buildCorrodeTideMask(badPos4F)).not.toThrow();
      expect(buildCorrodeTideMask(badPos4F).length).toBe(25);
      expect(() => evaluateCorrodeTide(badPos4F, 3)).not.toThrow();
      expect(() => advanceCorrodeTide(evaluateCorrodeTide(badPos4F, 2), 3)).not.toThrow();
    }

    // 4. Non-array and short visible / explored arrays on valid 3F floor
    for (const badMask of [
      null,
      undefined,
      {},
      'true',
      [],
      [true, false],
    ] as unknown as readonly (readonly boolean[])[]) {
      const corruptVisExpFloor: DungeonFloor = deepFreeze({
        ...valid3F,
        visible: badMask,
        explored: badMask,
      });
      expect(() => applyPatrolLanternVisibility(corruptVisExpFloor, [])).not.toThrow();
      const repaired = applyPatrolLanternVisibility(corruptVisExpFloor, []);
      expect(Array.isArray(repaired.visible)).toBe(true);
      expect(Array.isArray(repaired.explored)).toBe(true);
      expect(repaired.visible.length).toBe(25);
      expect(repaired.explored.length).toBe(25);
      expect(repaired.visible[2 * 5 + 2]).toBe(true);
      for (let i = 0; i < 25; i++) {
        if (repaired.visible[i]) {
          expect(repaired.explored[i]).toBe(true);
        }
      }
      if (Array.isArray(badMask) && badMask[0] === true) {
        expect(repaired.explored[0]).toBe(true);
      }
    }

    // 5. Sparse/undefined-filled visible & explored arrays of exact length `total`
    // must be repaired to strict booleans rather than returned corrupt by reference
    const sparseVisible = new Array<boolean>(25);
    const sparseExplored = new Array<boolean>(25);
    const sparseFloor: DungeonFloor = deepFreeze({
      ...valid3F,
      playerPos: null as unknown as Point,
      visible: sparseVisible,
      explored: sparseExplored,
    });
    const repairedSparse = applyPatrolLanternVisibility(sparseFloor, []);
    expect(repairedSparse).not.toBe(sparseFloor);
    expect(repairedSparse.visible.every((v) => v === false)).toBe(true);
    expect(repairedSparse.explored.every((v) => v === false)).toBe(true);

    // 6. Null tile entries in `floor.tiles` are treated as opaque walls (parity with fov.ts)
    const tilesWithNull = [...valid3F.tiles];
    tilesWithNull[2 * 5 + 2] = null as unknown as TileKind;
    const nullTile3F: DungeonFloor = deepFreeze({
      ...valid3F,
      tiles: tilesWithNull,
    });
    const nullTile4F: DungeonFloor = deepFreeze({
      ...valid4F,
      tiles: tilesWithNull,
    });
    const lanternOnNullTile: readonly PatrolLanternNode[] = deepFreeze([
      {
        id: 'patrol_lantern_null',
        route: [
          { x: 2, y: 2 },
          { x: 3, y: 2 },
        ],
        routeIndex: 0,
        lightRadius: 3,
      },
    ]);
    const visWithNullLantern = applyPatrolLanternVisibility(
      deepFreeze({ ...nullTile3F, playerPos: { x: -1, y: -1 } }),
      lanternOnNullTile,
    );
    expect(visWithNullLantern.visible.every((v) => v === false)).toBe(true);
    for (const lantern of createPatrolLanterns(nullTile3F)) {
      for (const pt of lantern.route) {
        expect(pt.x === 2 && pt.y === 2).toBe(false);
      }
    }
    const nullTileTideMask = buildCorrodeTideMask(nullTile4F);
    expect(nullTileTideMask.length).toBe(25);
    expect(nullTileTideMask[2 * 5 + 2]).toBe(false);

    // 7. Non-boolean truthy entries, stray non-index keys, -0 playerPos, and odd-width fractional aliasing
    //    must match updateFloorVisibility (f0e3860) while keeping clean floors identical by reference
    expect(applyPatrolLanternVisibility(valid3F, [])).toBe(valid3F);
    const expectedKeys25 = Array.from({ length: 25 }, (_, i) => String(i));
    const truthyVis = valid3F.visible.map((v) => (v ? 1 : 0)) as unknown as boolean[];
    const truthyExp = valid3F.explored.map((v) => (v ? 'true' : '')) as unknown as boolean[];
    const repairedTruthy = applyPatrolLanternVisibility(
      deepFreeze({ ...valid3F, visible: truthyVis, explored: truthyExp }),
      [],
    );
    expect(repairedTruthy.visible).toEqual(valid3F.visible);
    expect(repairedTruthy.explored).toEqual(valid3F.visible);
    expect(repairedTruthy.visible.every((v) => typeof v === 'boolean')).toBe(true);
    expect(repairedTruthy.explored.every((v) => typeof v === 'boolean')).toBe(true);
    expect(Object.keys(repairedTruthy.visible)).toEqual(expectedKeys25);
    expect(Object.keys(repairedTruthy.explored)).toEqual(expectedKeys25);

    const strayVis = [...valid3F.visible];
    (strayVis as unknown as Record<string, unknown>)['37.5'] = true;
    const strayExp = [...valid3F.explored];
    (strayExp as unknown as Record<string, unknown>)['37.5'] = true;
    const strayVisFloor = deepFreeze({ ...valid3F, visible: strayVis });
    const strayExpFloor = deepFreeze({ ...valid3F, explored: strayExp });
    const cleanedStrayVis = applyPatrolLanternVisibility(strayVisFloor, []);
    const cleanedStrayExp = applyPatrolLanternVisibility(strayExpFloor, []);
    expect(cleanedStrayVis).not.toBe(strayVisFloor);
    expect(cleanedStrayExp).not.toBe(strayExpFloor);
    expect(Object.keys(cleanedStrayVis.visible)).toEqual(expectedKeys25);
    expect(Object.keys(cleanedStrayExp.explored)).toEqual(expectedKeys25);

    const negZeroVis = applyPatrolLanternVisibility(
      deepFreeze({
        ...valid3F,
        playerPos: { x: -0, y: -0 },
        visible: new Array<boolean>(25).fill(false),
        explored: new Array<boolean>(25).fill(false),
      }),
      [],
    );
    expect(negZeroVis.visible[0]).toBe(true);
    expect(Object.keys(negZeroVis.visible)).toEqual(expectedKeys25);

    // Odd-width 11x5 grid: { x: 1.5, y: 1.5 } aliases exact integer index 18 if unguarded
    const g11 = createGridBuilder(11, 5);
    g11.carveRoom(0, 1, 1, 9, 3, 'spawn');
    const oddFloor = deepFreeze(
      updateFloorVisibility(
        g11.buildFloor({
          floorIndex: 3,
          playerPos: { x: 2, y: 2 },
          stairsPos: { x: 8, y: 2 },
          visionRadius: 4,
        }),
      ),
    );
    const aliasedRes = applyPatrolLanternVisibility(
      deepFreeze({ ...oddFloor, playerPos: { x: 1.5, y: 1.5 } }),
      [],
    );
    expect(aliasedRes.visible.every((v) => v === false)).toBe(true);
    expect(Object.keys(aliasedRes.visible)).toEqual(
      Array.from({ length: 55 }, (_, i) => String(i)),
    );

    // 8. getPatrolLanternPosition rejects non-integer/NaN/Infinity route coordinates and normalizes -0
    expect(
      getPatrolLanternPosition({
        id: 'nan_pt',
        route: [{ x: Number.NaN, y: 2 }],
        routeIndex: 0,
        lightRadius: 3,
      }),
    ).toBeNull();
    expect(
      getPatrolLanternPosition({
        id: 'inf_pt',
        route: [{ x: Number.POSITIVE_INFINITY, y: 2 }],
        routeIndex: 0,
        lightRadius: 3,
      }),
    ).toBeNull();
    expect(
      getPatrolLanternPosition({
        id: 'frac_pt',
        route: [{ x: 1.5, y: 2 }],
        routeIndex: 0,
        lightRadius: 3,
      }),
    ).toBeNull();
    const negZeroLanternPos = getPatrolLanternPosition({
      id: 'neg_zero_pt',
      route: [{ x: -0, y: -0 }],
      routeIndex: 0,
      lightRadius: 3,
    });
    expect(negZeroLanternPos).toEqual({ x: 0, y: 0 });
    expect(Object.is(negZeroLanternPos?.x, 0)).toBe(true);
    expect(Object.is(negZeroLanternPos?.y, 0)).toBe(true);

    // 9. Malformed rooms (null/array/Infinity/string bounds) and malformed traps/eliteTrials
    //    must not throw or hijack buildCorrodeTideMask / createPatrolLanterns
    const gTwo = createGridBuilder(9, 5);
    gTwo.carveRoom(0, 1, 1, 3, 3, 'spawn');
    gTwo.carveRoom(1, 5, 1, 3, 3, 'stairs');
    gTwo.carveCorridorH(4, 4, 2);
    const cleanTwo4F = deepFreeze(
      gTwo.buildFloor({
        floorIndex: 4,
        playerPos: { x: 2, y: 2 },
        stairsPos: { x: 6, y: 2 },
      }),
    );
    const cleanTwoMask = buildCorrodeTideMask(cleanTwo4F);
    const malformedExtrasFloor = deepFreeze({
      ...cleanTwo4F,
      rooms: [
        ...cleanTwo4F.rooms,
        null as unknown as Room,
        [] as unknown as Room,
        {
          id: 98,
          x: 1,
          y: 1,
          width: Number.POSITIVE_INFINITY,
          height: 3,
          center: null as unknown as Point,
          kind: 'normal' as const,
        },
        {
          id: 99,
          x: 1,
          y: 1,
          width: '3' as unknown as number,
          height: '3' as unknown as number,
          center: null as unknown as Point,
          kind: 'normal' as const,
        },
      ],
      traps: [
        null,
        [],
        { id: 'bad_trap', pos: null, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
        { id: 'frac_trap', pos: { x: 1.5, y: 2 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      ] as unknown as DungeonFloor['traps'],
      eliteTrials: [
        null,
        [],
        { id: 'bad_trial', pos: { x: -1, y: 99 }, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false },
      ] as unknown as DungeonFloor['eliteTrials'],
    });
    expect(buildCorrodeTideMask(malformedExtrasFloor)).toEqual(cleanTwoMask);
    expect(() =>
      createPatrolLanterns(deepFreeze({ ...malformedExtrasFloor, floorIndex: 3 })),
    ).not.toThrow();

    // 10. evaluateCorrodeTide rejects sparse / non-boolean / stray-key existingMask while reusing valid masks by ref
    const validTwoTide = evaluateCorrodeTide(cleanTwo4F, 3, cleanTwoMask);
    expect(validTwoTide.floodedMask).toBe(cleanTwoMask);
    const sparseExisting = new Array<boolean>(cleanTwoMask.length);
    sparseExisting[0] = 1 as unknown as boolean;
    const rejectedSparseTide = evaluateCorrodeTide(cleanTwo4F, 3, sparseExisting);
    expect(rejectedSparseTide.floodedMask).not.toBe(sparseExisting);
    expect(rejectedSparseTide.floodedMask).toEqual(cleanTwoMask);
    const strayExisting = [...cleanTwoMask];
    (strayExisting as unknown as Record<string, unknown>)['37.5'] = true;
    const rejectedStrayTide = evaluateCorrodeTide(cleanTwo4F, 3, strayExisting);
    expect(rejectedStrayTide.floodedMask).not.toBe(strayExisting);
    expect(rejectedStrayTide.floodedMask).toEqual(cleanTwoMask);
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
