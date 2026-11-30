/**
 * Procedural nocturnal ruin floor generator.
 *
 * Pipeline:
 * 1. Varied-proportion room placement (bounded attempts + deterministic fallback).
 * 2. Prim's MST corridor connection (guaranteed 100% connectivity).
 * 3. Deliberate tactical loop carving (1-3 verified cycle-forming corridors so
 *    players can flank or detour around dangerous encounters).
 * 4. Role assignment via true grid BFS distance (spawn, farthest stairs, side shrines).
 * 5. Topology-safe ruined stone pillars inside large rooms for FOV cover.
 * 6. Non-overlapping tactical placement of shrines and wild encounters (common/elite/boss).
 * 7. Initial symmetric FOV & explored mask calculation.
 */

import { computeVisible } from './fov';
import type {
  DungeonConfig,
  DungeonFloor,
  DungeonRng,
  EncounterNode,
  EncounterTier,
  Point,
  Room,
  RoomKind,
  SanctuaryNode,
  ShrineNode,
  TileKind,
  VaultNode,
} from './types';

const DEFAULT_WIDTH = 44;
const DEFAULT_HEIGHT = 28;
const DEFAULT_VISION_RADIUS = 7;
const DEFAULT_FLOOR_INDEX = 1;
const MIN_WIDTH = 18;
const MIN_HEIGHT = 14;
const MAX_WIDTH = 120;
const MAX_HEIGHT = 80;
const DEFAULT_SPECIES_POOL = [
  'wild_corrode_01',
  'wild_seal_01',
  'wild_echo_01',
  'wild_ember_01',
] as const;
const DEFAULT_BOSS_SPECIES_ID = 'boss_ruin_warden';
const DEFAULT_AGGRO_RADIUS = 6;
const BOSS_AGGRO_RADIUS = 7;
const VAULT_ALERT_RADIUS = 9;
const VAULT_ALERT_WALK_SLACK = 4;

interface MutableRoom {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly center: Point;
  kind: RoomKind;
}

const CARDINAL_DIRS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function safeInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.floor(value);
}

function randInt(rng: DungeonRng, min: number, maxInclusive: number): number {
  if (maxInclusive <= min) {
    return min;
  }
  return clamp(Math.floor(rng.nextInt(min, maxInclusive)), min, maxInclusive);
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function shuffleInPlace<T>(items: T[], rng: DungeonRng): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randInt(rng, 0, i);
    const tmp = items[i];
    const swap = items[j];
    if (tmp !== undefined && swap !== undefined) {
      items[i] = swap;
      items[j] = tmp;
    }
  }
}

/** Returns the tile at `(x, y)`, or `'wall'` when out of bounds. */
export function tileAt(floor: DungeonFloor, x: number, y: number): TileKind {
  if (x < 0 || x >= floor.width || y < 0 || y >= floor.height) {
    return 'wall';
  }
  return floor.tiles[y * floor.width + x] ?? 'wall';
}

/** Returns `true` iff `(x, y)` is in bounds and not a wall. */
export function isWalkable(floor: DungeonFloor, x: number, y: number): boolean {
  return tileAt(floor, x, y) !== 'wall';
}

function overlapsAny(
  x: number,
  y: number,
  w: number,
  h: number,
  rooms: readonly MutableRoom[],
  padding: number,
): boolean {
  for (const r of rooms) {
    const separated =
      x + w + padding <= r.x ||
      r.x + r.width + padding <= x ||
      y + h + padding <= r.y ||
      r.y + r.height + padding <= y;
    if (!separated) {
      return true;
    }
  }
  return false;
}

function createRoom(
  id: number,
  x: number,
  y: number,
  width: number,
  height: number,
): MutableRoom {
  return {
    id,
    x,
    y,
    width,
    height,
    center: {
      x: x + Math.floor(width / 2),
      y: y + Math.floor(height / 2),
    },
    kind: 'normal',
  };
}

function placeRooms(
  width: number,
  height: number,
  targetRooms: number,
  rng: DungeonRng,
): MutableRoom[] {
  const rooms: MutableRoom[] = [];
  const maxRoomW = clamp(Math.floor((width - 4) / 3), 4, 9);
  const maxRoomH = clamp(Math.floor((height - 4) / 3), 4, 7);
  const minRoomW = Math.min(4, maxRoomW);
  const minRoomH = Math.min(4, maxRoomH);

  const maxAttempts = targetRooms * 36;
  const relaxThreshold = Math.floor(maxAttempts / 2);

  for (let attempt = 0; attempt < maxAttempts && rooms.length < targetRooms; attempt++) {
    const rw = randInt(rng, minRoomW, maxRoomW);
    const rh = randInt(rng, minRoomH, maxRoomH);
    const maxX = width - rw - 2;
    const maxY = height - rh - 2;
    if (maxX < 1 || maxY < 1) {
      continue;
    }
    const rx = randInt(rng, 1, maxX);
    const ry = randInt(rng, 1, maxY);
    const padding = attempt < relaxThreshold ? 2 : 1;

    if (!overlapsAny(rx, ry, rw, rh, rooms, padding)) {
      rooms.push(createRoom(rooms.length, rx, ry, rw, rh));
    }
  }

  // Deterministic scan fallback guarantees >= 5 rooms on standard maps even
  // under pathological RNG streams (e.g. constant zero).
  const minRequired = Math.min(targetRooms, 5);
  if (rooms.length < minRequired) {
    const fallbackSizes: readonly (readonly [number, number])[] = [
      [5, 4],
      [4, 4],
      [3, 3],
    ];
    for (const [fw, fh] of fallbackSizes) {
      for (let ry = 1; ry <= height - fh - 1 && rooms.length < minRequired; ry++) {
        for (let rx = 1; rx <= width - fw - 1 && rooms.length < minRequired; rx++) {
          if (!overlapsAny(rx, ry, fw, fh, rooms, 1)) {
            rooms.push(createRoom(rooms.length, rx, ry, fw, fh));
          }
        }
      }
    }
    // Last-resort clean grid layout when random rooms jammed a compact floor.
    if (rooms.length < minRequired) {
      rooms.length = 0;
      const cellW = 4; // 3-wide room + 1-tile wall
      const cellH = 4; // 3-tall room + 1-tile wall
      for (let ry = 1; ry + 3 <= height - 1 && rooms.length < minRequired; ry += cellH) {
        for (let rx = 1; rx + 3 <= width - 1 && rooms.length < minRequired; rx += cellW) {
          rooms.push(createRoom(rooms.length, rx, ry, 3, 3));
        }
      }
    }
  }

  return rooms;
}

function carveRoom(tiles: TileKind[], width: number, room: MutableRoom): void {
  for (let y = room.y; y < room.y + room.height; y++) {
    const rowOffset = y * width;
    for (let x = room.x; x < room.x + room.width; x++) {
      tiles[rowOffset + x] = 'floor';
    }
  }
}

function collectLCorridorPoints(
  from: Point,
  to: Point,
  horizontalFirst: boolean,
): Point[] {
  const pts: Point[] = [];
  let cx = from.x;
  let cy = from.y;
  pts.push({ x: cx, y: cy });

  if (horizontalFirst) {
    const stepX = to.x >= cx ? 1 : -1;
    while (cx !== to.x) {
      cx += stepX;
      pts.push({ x: cx, y: cy });
    }
    const stepY = to.y >= cy ? 1 : -1;
    while (cy !== to.y) {
      cy += stepY;
      pts.push({ x: cx, y: cy });
    }
  } else {
    const stepY = to.y >= cy ? 1 : -1;
    while (cy !== to.y) {
      cy += stepY;
      pts.push({ x: cx, y: cy });
    }
    const stepX = to.x >= cx ? 1 : -1;
    while (cx !== to.x) {
      cx += stepX;
      pts.push({ x: cx, y: cy });
    }
  }

  return pts;
}

function countNewWallTiles(
  tiles: readonly TileKind[],
  width: number,
  pts: readonly Point[],
): number {
  let count = 0;
  for (const p of pts) {
    if (tiles[p.y * width + p.x] === 'wall') {
      count++;
    }
  }
  return count;
}

function countExistingCorridorTiles(
  tiles: readonly TileKind[],
  width: number,
  pts: readonly Point[],
): number {
  let count = 0;
  for (const p of pts) {
    if (tiles[p.y * width + p.x] === 'corridor') {
      count++;
    }
  }
  return count;
}

function carveCorridorPoints(
  tiles: TileKind[],
  width: number,
  pts: readonly Point[],
): void {
  for (const p of pts) {
    const idx = p.y * width + p.x;
    if (tiles[idx] === 'wall') {
      tiles[idx] = 'corridor';
    }
  }
}

function computeGridDistances(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  start: Point,
  maxDistance: number = Number.POSITIVE_INFINITY,
): Int32Array {
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  const startIdx = start.y * width + start.x;
  if (tiles[startIdx] === undefined || tiles[startIdx] === 'wall') {
    return dist;
  }

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    const curDist = dist[cur] ?? -1;
    if (curDist >= maxDistance) {
      continue;
    }
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (const d of CARDINAL_DIRS) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) {
        continue;
      }
      const tile = tiles[nIdx];
      if (tile === undefined || tile === 'wall') {
        continue;
      }
      dist[nIdx] = curDist + 1;
      queue[tail++] = nIdx;
    }
  }

  return dist;
}

function roomGraphHopDistance(
  adj: readonly (readonly number[])[],
  from: number,
  to: number,
): number {
  const n = adj.length;
  const dist = new Int32Array(n);
  dist.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  dist[from] = 0;
  queue[tail++] = from;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    const curDist = dist[cur] ?? -1;
    if (cur === to) {
      return curDist;
    }
    const neighbors = adj[cur];
    if (neighbors === undefined) {
      continue;
    }
    for (const nxt of neighbors) {
      if (dist[nxt] === -1) {
        dist[nxt] = curDist + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return -1;
}

function connectRoomsWithLoops(
  tiles: TileKind[],
  width: number,
  height: number,
  rooms: readonly MutableRoom[],
  rng: DungeonRng,
): number[][] {
  const n = rooms.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  if (n <= 1) {
    return adj;
  }

  const edgeKey = (a: number, b: number): number =>
    a < b ? a * n + b : b * n + a;
  const connectedEdges = new Uint8Array(n * n);

  // 1. Prim's Minimum Spanning Tree over room centers.
  const inTree = new Uint8Array(n);
  inTree[0] = 1;
  let treeCount = 1;

  while (treeCount < n) {
    let bestFrom = -1;
    let bestTo = -1;
    let bestDist = Number.POSITIVE_INFINITY;

    for (let i = 0; i < n; i++) {
      if (inTree[i] !== 1) continue;
      const ri = rooms[i];
      if (ri === undefined) continue;
      for (let j = 0; j < n; j++) {
        if (inTree[j] === 1) continue;
        const rj = rooms[j];
        if (rj === undefined) continue;
        const d = manhattan(ri.center, rj.center);
        if (d < bestDist) {
          bestDist = d;
          bestFrom = i;
          bestTo = j;
        }
      }
    }

    if (bestFrom === -1 || bestTo === -1) {
      break;
    }

    inTree[bestTo] = 1;
    treeCount++;
    connectedEdges[edgeKey(bestFrom, bestTo)] = 1;
    adj[bestFrom]?.push(bestTo);
    adj[bestTo]?.push(bestFrom);

    const rFrom = rooms[bestFrom];
    const rTo = rooms[bestTo];
    if (rFrom !== undefined && rTo !== undefined) {
      const horizFirst = randInt(rng, 0, 1) === 0;
      const pts = collectLCorridorPoints(rFrom.center, rTo.center, horizFirst);
      carveCorridorPoints(tiles, width, pts);
    }
  }

  // 2. Deliberate extra loop connections (1-3 edges) verified to create real cycles.
  if (n >= 3) {
    const desiredLoops = n >= 5 ? randInt(rng, 2, 3) : 1;

    interface LoopCandidate {
      readonly a: number;
      readonly b: number;
      readonly dist: number;
      readonly tieBreak: number;
    }

    const candidates: LoopCandidate[] = [];
    for (let i = 0; i < n; i++) {
      const ri = rooms[i];
      if (ri === undefined) continue;
      for (let j = i + 1; j < n; j++) {
        if (connectedEdges[edgeKey(i, j)] === 1) continue;
        const rj = rooms[j];
        if (rj === undefined) continue;
        candidates.push({
          a: i,
          b: j,
          dist: manhattan(ri.center, rj.center),
          tieBreak: rng.nextFloat(),
        });
      }
    }

    candidates.sort((u, v) =>
      u.dist !== v.dist ? u.dist - v.dist : u.tieBreak - v.tieBreak,
    );

    let loopsAdded = 0;
    const tryAddLoops = (minGridSavings: number, minNewWalls: number, preferLongHop: boolean): void => {
      for (const cand of candidates) {
        if (loopsAdded >= desiredLoops) {
          break;
        }
        if (connectedEdges[edgeKey(cand.a, cand.b)] === 1) {
          continue;
        }
        if (preferLongHop) {
          const hops = roomGraphHopDistance(adj, cand.a, cand.b);
          if (hops < 3) {
            continue;
          }
        }

        const ra = rooms[cand.a];
        const rb = rooms[cand.b];
        if (ra === undefined || rb === undefined) {
          continue;
        }

        const gridDistMap = computeGridDistances(tiles, width, height, ra.center);
        const curGridDist = gridDistMap[rb.center.y * width + rb.center.x] ?? -1;
        if (curGridDist >= 0 && curGridDist <= cand.dist + minGridSavings) {
          continue;
        }

        const horizPts = collectLCorridorPoints(ra.center, rb.center, true);
        const vertPts = collectLCorridorPoints(ra.center, rb.center, false);
        const horizWalls = countNewWallTiles(tiles, width, horizPts);
        const vertWalls = countNewWallTiles(tiles, width, vertPts);
        const horizOverlap = countExistingCorridorTiles(tiles, width, horizPts);
        const vertOverlap = countExistingCorridorTiles(tiles, width, vertPts);

        // Prefer the L-bend that carves fresh rock and avoids tracing existing hallways.
        let chosen: Point[];
        if (horizOverlap !== vertOverlap) {
          chosen = horizOverlap < vertOverlap ? horizPts : vertPts;
        } else if (horizWalls !== vertWalls) {
          chosen = horizWalls > vertWalls ? horizPts : vertPts;
        } else {
          chosen = randInt(rng, 0, 1) === 0 ? horizPts : vertPts;
        }

        if (countNewWallTiles(tiles, width, chosen) < minNewWalls) {
          continue;
        }

        carveCorridorPoints(tiles, width, chosen);
        connectedEdges[edgeKey(cand.a, cand.b)] = 1;
        adj[cand.a]?.push(cand.b);
        adj[cand.b]?.push(cand.a);
        loopsAdded++;
      }
    };

    // Pass 1: Prefer multi-room flanking cycles (hop >= 3) with substantial detour savings.
    tryAddLoops(4, 2, true);
    // Pass 2: Allow 2-hop loops with substantial savings if still below target.
    if (loopsAdded < desiredLoops) {
      tryAddLoops(4, 2, false);
    }
    // Pass 3: Fallback for compact floors so at least 1 loop is formed whenever possible.
    if (loopsAdded === 0) {
      tryAddLoops(1, 1, false);
    }
  }

  return adj;
}

function canPlacePillarSafely(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  if (x <= 1 || x >= width - 2 || y <= 1 || y >= height - 2) {
    return false;
  }
  if (tiles[y * width + x] !== 'floor') {
    return false;
  }
  // Requiring all 8 neighbors to be strictly 'floor' topologically guarantees
  // a closed 4-connected ring around the pillar, so it can never block a
  // doorway or disconnect any pair of walkable tiles.
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (tiles[(y + dy) * width + (x + dx)] !== 'floor') {
        return false;
      }
    }
  }
  return true;
}

function placeRuinedPillars(
  tiles: TileKind[],
  width: number,
  height: number,
  rooms: readonly MutableRoom[],
  protectedPositions: readonly Point[],
  rng: DungeonRng,
): void {
  const isProtected = (x: number, y: number): boolean => {
    for (const p of protectedPositions) {
      if (p.x === x && p.y === y) return true;
    }
    return false;
  };

  for (const room of rooms) {
    if (room.width < 6 || room.height < 5) {
      continue;
    }
    if (rng.nextFloat() >= 0.7) {
      continue;
    }

    // Inner colonnade 1 tile inset from room walls: guaranteed 1-tile perimeter
    // walkway, >=2-tile horizontal and >=1-tile vertical gap between columns,
    // and clear cardinal sightlines from the room center.
    const candidates: Point[] = [
      { x: room.x + 1, y: room.y + 1 },
      { x: room.x + room.width - 2, y: room.y + 1 },
      { x: room.x + 1, y: room.y + room.height - 2 },
      { x: room.x + room.width - 2, y: room.y + room.height - 2 },
    ];

    // Occasionally omit one or two pillars for a weathered ancient ruin feel.
    if (rng.nextFloat() < 0.5) {
      const dropIndex = randInt(rng, 0, candidates.length - 1);
      candidates.splice(dropIndex, 1);
    }

    for (const c of candidates) {
      if (isProtected(c.x, c.y)) {
        continue;
      }
      // Keep immediate cardinal neighbors of room center open.
      if (manhattan(c, room.center) <= 1) {
        continue;
      }
      if (canPlacePillarSafely(tiles, width, height, c.x, c.y)) {
        tiles[c.y * width + c.x] = 'wall';
      }
    }
  }
}

function pointInRoom(p: Point, room: MutableRoom): boolean {
  return (
    p.x >= room.x &&
    p.x < room.x + room.width &&
    p.y >= room.y &&
    p.y < room.y + room.height
  );
}

function isCorridorDoorway(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  if (tiles[y * width + x] !== 'corridor') {
    return false;
  }
  for (const d of CARDINAL_DIRS) {
    const nx = x + d.x;
    const ny = y + d.y;
    if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
      if (tiles[ny * width + nx] === 'floor') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Counts distinct physical doorway / escape exits around the 1-tile exterior
 * perimeter of `room`.
 *
 * - Each contiguous walkable perimeter segment with a single cardinal doorway
 *   tile counts strictly as 1 (preventing 1-tile chokepoints that fork outside
 *   from being misclassified as flankable).
 * - Wide multi-tile segments (e.g. an L-corridor grazing along a room's outer
 *   wall and branching off in 2+ directions) check for single-tile Ring1 cut
 *   vertices before counting distinct 4-connected outward exit clusters, capped
 *   by both cardinal doorway width and exiting Ring1 cell count.
 */
export function countRoomDoorways(
  tiles: readonly TileKind[],
  width: number,
  height: number,
  room: Pick<Room, 'x' | 'y' | 'width' | 'height'>,
): number {
  interface RingCell {
    readonly x: number;
    readonly y: number;
    readonly open: boolean;
    readonly isCorner: boolean;
  }

  const isTileWalkable = (x: number, y: number): boolean => {
    if (x < 0 || x >= width || y < 0 || y >= height) {
      return false;
    }
    const tile = tiles[y * width + x];
    return tile !== undefined && tile !== 'wall';
  };

  const x0 = room.x;
  const y0 = room.y;
  const x1 = room.x + room.width - 1;
  const y1 = room.y + room.height - 1;

  const isInRoomOrRing1 = (x: number, y: number): boolean =>
    x >= x0 - 1 && x <= x1 + 1 && y >= y0 - 1 && y <= y1 + 1;

  const ring: RingCell[] = [];

  // Top edge (left to right) + top-right corner
  for (let x = x0; x <= x1; x++) {
    ring.push({
      x,
      y: y0 - 1,
      open: isTileWalkable(x, y0 - 1) && isTileWalkable(x, y0),
      isCorner: false,
    });
  }
  ring.push({
    x: x1 + 1,
    y: y0 - 1,
    open: isTileWalkable(x1 + 1, y0 - 1),
    isCorner: true,
  });

  // Right edge (top to bottom) + bottom-right corner
  for (let y = y0; y <= y1; y++) {
    ring.push({
      x: x1 + 1,
      y,
      open: isTileWalkable(x1 + 1, y) && isTileWalkable(x1, y),
      isCorner: false,
    });
  }
  ring.push({
    x: x1 + 1,
    y: y1 + 1,
    open: isTileWalkable(x1 + 1, y1 + 1),
    isCorner: true,
  });

  // Bottom edge (right to left) + bottom-left corner
  for (let x = x1; x >= x0; x--) {
    ring.push({
      x,
      y: y1 + 1,
      open: isTileWalkable(x, y1 + 1) && isTileWalkable(x, y1),
      isCorner: false,
    });
  }
  ring.push({
    x: x0 - 1,
    y: y1 + 1,
    open: isTileWalkable(x0 - 1, y1 + 1),
    isCorner: true,
  });

  // Left edge (bottom to top) + top-left corner
  for (let y = y1; y >= y0; y--) {
    ring.push({
      x: x0 - 1,
      y,
      open: isTileWalkable(x0 - 1, y) && isTileWalkable(x0, y),
      isCorner: false,
    });
  }
  ring.push({
    x: x0 - 1,
    y: y0 - 1,
    open: isTileWalkable(x0 - 1, y0 - 1),
    isCorner: true,
  });

  const scoreSegment = (
    segment: readonly RingCell[],
    isFullRing: boolean,
  ): number => {
    let cardinalCount = 0;
    for (const cell of segment) {
      if (!cell.isCorner) {
        cardinalCount++;
      }
    }
    if (cardinalCount === 0) {
      return 0;
    }
    if (cardinalCount === 1) {
      return 1;
    }

    // Wide multi-tile opening: collect Ring2 outward cells and track which Ring1
    // cells actually connect out to Ring2 so single-tile articulation bottlenecks
    // (e.g. a wall-grazing corridor exiting through one corner or one base tile)
    // are never misclassified as multi-exit flankable rooms.
    const ring2Set = new Set<number>();
    const ring2Cells: Point[] = [];
    const hasRing2 = new Array<boolean>(segment.length).fill(false);
    let exitingSegmentCells = 0;

    for (let i = 0; i < segment.length; i++) {
      const cell = segment[i];
      if (cell === undefined) continue;
      let cellExits = false;
      for (const d of CARDINAL_DIRS) {
        const nx = cell.x + d.x;
        const ny = cell.y + d.y;
        if (!isTileWalkable(nx, ny) || isInRoomOrRing1(nx, ny)) {
          continue;
        }
        cellExits = true;
        const key = ny * width + nx;
        if (!ring2Set.has(key)) {
          ring2Set.add(key);
          ring2Cells.push({ x: nx, y: ny });
        }
      }
      if (cellExits) {
        hasRing2[i] = true;
        exitingSegmentCells++;
      }
    }

    let exitClusters = 0;
    const visited = new Set<number>();
    for (const start of ring2Cells) {
      const startKey = start.y * width + start.x;
      if (visited.has(startKey)) {
        continue;
      }
      exitClusters++;
      const queue: Point[] = [start];
      visited.add(startKey);
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        if (cur === undefined) {
          break;
        }
        for (const d of CARDINAL_DIRS) {
          const nx = cur.x + d.x;
          const ny = cur.y + d.y;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
            continue;
          }
          const nKey = ny * width + nx;
          if (ring2Set.has(nKey) && !visited.has(nKey)) {
            visited.add(nKey);
            queue.push({ x: nx, y: ny });
          }
        }
      }
    }

    if (exitClusters >= 2) {
      if (isFullRing) {
        if (exitingSegmentCells <= 1) {
          return 1;
        }
      } else {
        for (let skipIdx = 0; skipIdx < segment.length; skipIdx++) {
          let leftHasCardinal = false;
          let leftHasExit = false;
          for (let i = 0; i < skipIdx; i++) {
            const cell = segment[i];
            if (cell !== undefined && !cell.isCorner) leftHasCardinal = true;
            if (hasRing2[i]) leftHasExit = true;
          }
          let rightHasCardinal = false;
          let rightHasExit = false;
          for (let i = skipIdx + 1; i < segment.length; i++) {
            const cell = segment[i];
            if (cell !== undefined && !cell.isCorner) rightHasCardinal = true;
            if (hasRing2[i]) rightHasExit = true;
          }
          if (!(leftHasCardinal && leftHasExit) && !(rightHasCardinal && rightHasExit)) {
            return 1;
          }
        }
      }
    }

    return Math.min(
      cardinalCount,
      Math.max(1, exitingSegmentCells),
      Math.max(1, exitClusters),
    );
  };

  const firstClosed = ring.findIndex((cell) => !cell.open);
  if (firstClosed === -1) {
    return scoreSegment(ring, true);
  }

  let totalExits = 0;
  let currentSegment: RingCell[] = [];
  for (let k = 0; k < ring.length; k++) {
    const cell = ring[(firstClosed + k) % ring.length];
    if (cell === undefined) continue;
    if (cell.open) {
      currentSegment.push(cell);
    } else if (currentSegment.length > 0) {
      totalExits += scoreSegment(currentSegment, false);
      currentSegment = [];
    }
  }
  if (currentSegment.length > 0) {
    totalExits += scoreSegment(currentSegment, false);
  }
  return totalExits;
}

/**
 * Generates a deterministic procedural nocturnal ruin dungeon floor.
 */
export function generateDungeonFloor(
  rng: DungeonRng,
  config?: DungeonConfig,
): DungeonFloor {
  const width = clamp(
    safeInt(config?.width, DEFAULT_WIDTH),
    MIN_WIDTH,
    MAX_WIDTH,
  );
  const height = clamp(
    safeInt(config?.height, DEFAULT_HEIGHT),
    MIN_HEIGHT,
    MAX_HEIGHT,
  );
  const floorIndex = Math.max(1, safeInt(config?.floorIndex, DEFAULT_FLOOR_INDEX));
  const visionRadius = Math.max(1, safeInt(config?.visionRadius, DEFAULT_VISION_RADIUS));
  const targetRooms =
    config?.targetRooms !== undefined && Number.isFinite(config.targetRooms)
      ? clamp(Math.floor(config.targetRooms), 5, 16)
      : randInt(rng, 7, 9);
  const isBossFloor =
    config?.isBossFloor !== undefined
      ? config.isBossFloor
      : floorIndex % 3 === 0;
  const speciesPool: readonly string[] =
    config?.speciesPool !== undefined && config.speciesPool.length > 0
      ? config.speciesPool
      : DEFAULT_SPECIES_POOL;
  const eliteSpeciesPool: readonly string[] =
    config?.eliteSpeciesPool !== undefined && config.eliteSpeciesPool.length > 0
      ? config.eliteSpeciesPool
      : speciesPool;
  const bossSpeciesId =
    config?.bossSpeciesId !== undefined && config.bossSpeciesId.length > 0
      ? config.bossSpeciesId
      : DEFAULT_BOSS_SPECIES_ID;

  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');

  // 1. Place rooms and carve floor rectangles.
  const rooms = placeRooms(width, height, targetRooms, rng);
  for (const room of rooms) {
    carveRoom(tiles, width, room);
  }

  // 2. Connect rooms via MST + deliberate tactical loops.
  const adj = connectRoomsWithLoops(tiles, width, height, rooms, rng);

  // 3. Assign spawn room (prefer lower-degree entry chamber) and farthest stairs room.
  let spawnIndex = 0;
  if (rooms.length > 1) {
    const lowDegreeIndices: number[] = [];
    for (let i = 0; i < rooms.length; i++) {
      const deg = adj[i]?.length ?? 0;
      if (deg <= 2) {
        lowDegreeIndices.push(i);
      }
    }
    const pool = lowDegreeIndices.length > 0
      ? lowDegreeIndices
      : rooms.map((r) => r.id);
    spawnIndex = pool[randInt(rng, 0, pool.length - 1)] ?? 0;
  }

  const spawnRoom = rooms[spawnIndex];
  if (spawnRoom === undefined) {
    throw new Error('Dungeon generator failed to place any rooms.');
  }
  spawnRoom.kind = 'spawn';
  const playerPos: Point = { x: spawnRoom.center.x, y: spawnRoom.center.y };

  // Verify reachability of every room center from spawn; repair if ever needed.
  let distFromSpawn = computeGridDistances(tiles, width, height, playerPos);
  for (const room of rooms) {
    if ((distFromSpawn[room.center.y * width + room.center.x] ?? -1) === -1) {
      const repairPts = collectLCorridorPoints(playerPos, room.center, true);
      carveCorridorPoints(tiles, width, repairPts);
      distFromSpawn = computeGridDistances(tiles, width, height, playerPos);
    }
  }

  // Maximize true walkable BFS distance from spawn for stairs placement.
  let stairsIndex = spawnIndex === 0 && rooms.length > 1 ? 1 : 0;
  let bestStairsDist = -1;
  for (let i = 0; i < rooms.length; i++) {
    if (i === spawnIndex) continue;
    const room = rooms[i];
    if (room === undefined) continue;
    const d = distFromSpawn[room.center.y * width + room.center.x] ?? -1;
    if (d > bestStairsDist) {
      bestStairsDist = d;
      stairsIndex = i;
    }
  }

  const stairsRoom = rooms[stairsIndex] ?? spawnRoom;
  if (stairsRoom.id !== spawnRoom.id) {
    stairsRoom.kind = 'stairs';
  }
  const stairsPos: Point = { x: stairsRoom.center.x, y: stairsRoom.center.y };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';

  // 4. Assign 1-2 relic shrine rooms, preferring side / lower-degree rooms.
  const shrineCandidates: MutableRoom[] = rooms.filter(
    (r) => r.id !== spawnRoom.id && r.id !== stairsRoom.id,
  );
  shuffleInPlace(shrineCandidates, rng);
  shrineCandidates.sort((a, b) => {
    const degA = adj[a.id]?.length ?? 0;
    const degB = adj[b.id]?.length ?? 0;
    return degA - degB;
  });

  const shrineCount = Math.min(shrineCandidates.length, randInt(rng, 1, 2));
  const shrineRooms: MutableRoom[] = [];
  for (let i = 0; i < shrineCount; i++) {
    const sr = shrineCandidates[i];
    if (sr !== undefined) {
      sr.kind = 'shrine';
      shrineRooms.push(sr);
    }
  }

  // 5. Place optional ruined stone pillars inside large rooms for FOV cover.
  const protectedPoints: Point[] = [playerPos, stairsPos, ...rooms.map((r) => r.center)];
  placeRuinedPillars(tiles, width, height, rooms, protectedPoints, rng);

  // Recompute distances after pillar placement for entity placement checks.
  distFromSpawn = computeGridDistances(tiles, width, height, playerPos);

  // 6. Place shrines and tactical encounters with strict zero-overlap guarantees.
  const occupied = new Uint8Array(width * height);
  occupied[playerPos.y * width + playerPos.x] = 1;
  occupied[stairsPos.y * width + stairsPos.x] = 1;

  const shrines: ShrineNode[] = [];
  for (let i = 0; i < shrineRooms.length; i++) {
    const room = shrineRooms[i];
    if (room === undefined) continue;
    const pos: Point = { x: room.center.x, y: room.center.y };
    const idx = pos.y * width + pos.x;
    if (occupied[idx] === 0 && tiles[idx] !== 'wall') {
      occupied[idx] = 1;
      shrines.push({
        id: `shrine-${floorIndex}-${shrines.length}`,
        pos,
        claimed: false,
      });
    }
  }

  const desiredEncounters = randInt(rng, 4, 6);
  const remainingTiers: EncounterTier[] = [];
  if (isBossFloor) {
    remainingTiers.push('boss');
    if (desiredEncounters >= 4) {
      remainingTiers.push('elite');
    }
  } else {
    remainingTiers.push('elite');
  }
  while (remainingTiers.length < desiredEncounters) {
    remainingTiers.push('common');
  }

  const encounters: EncounterNode[] = [];
  const isAvailableTile = (p: Point): boolean => {
    const idx = p.y * width + p.x;
    return (
      tiles[idx] !== undefined &&
      tiles[idx] !== 'wall' &&
      occupied[idx] === 0 &&
      (distFromSpawn[idx] ?? -1) >= 0
    );
  };

  const pickSpeciesId = (tier: EncounterTier): string => {
    if (tier === 'boss') {
      return bossSpeciesId;
    }
    const pool = tier === 'elite' ? eliteSpeciesPool : speciesPool;
    const idx = randInt(rng, 0, pool.length - 1);
    return pool[idx] ?? DEFAULT_SPECIES_POOL[0];
  };

  const aggroRadiusForTier = (tier: EncounterTier): number =>
    tier === 'boss' ? BOSS_AGGRO_RADIUS : DEFAULT_AGGRO_RADIUS;

  const addEncounter = (pos: Point, tier: EncounterTier): void => {
    occupied[pos.y * width + pos.x] = 1;
    encounters.push({
      id: `enc-${floorIndex}-${encounters.length}`,
      speciesId: pickSpeciesId(tier),
      pos,
      tier,
      aiState: 'idle',
      aggroRadius: aggroRadiusForTier(tier),
      resolved: false,
    });
  };

  const collectRoomTiles = (room: MutableRoom): Point[] => {
    const pts: Point[] = [];
    for (let y = room.y; y < room.y + room.height; y++) {
      for (let x = room.x; x < room.x + room.width; x++) {
        const p: Point = { x, y };
        if (isAvailableTile(p)) {
          pts.push(p);
        }
      }
    }
    return pts;
  };

  const seededRooms = new Uint8Array(rooms.length);
  seededRooms[spawnRoom.id] = 1;

  // 1. Boss guards the stairs chamber (near stairs, never on stairs tile).
  if (remainingTiers[0] === 'boss') {
    const stairsTiles = collectRoomTiles(stairsRoom);
    if (stairsTiles.length > 0) {
      shuffleInPlace(stairsTiles, rng);
      stairsTiles.sort((a, b) => manhattan(a, stairsPos) - manhattan(b, stairsPos));
      const guardTile = stairsTiles[0];
      if (guardTile !== undefined) {
        addEncounter(guardTile, 'boss');
        remainingTiers.shift();
        seededRooms[stairsRoom.id] = 1;
      }
    }
  }

  // 2. Guarantee 1 encounter in a room adjacent to spawnRoom (preferring unseeded
  // non-stairs rooms closest to spawn) so players quickly spot a chasing wild beast.
  if (remainingTiers.length > 0) {
    const adjacentIds = adj[spawnRoom.id] ?? [];
    const adjacentRooms: MutableRoom[] = [];
    for (const id of adjacentIds) {
      const room = rooms[id];
      if (
        room !== undefined &&
        room.id !== spawnRoom.id &&
        !adjacentRooms.some((existing) => existing.id === room.id) &&
        collectRoomTiles(room).length > 0
      ) {
        adjacentRooms.push(room);
      }
    }

    let nearbyRoom: MutableRoom | undefined;
    if (adjacentRooms.length > 0) {
      shuffleInPlace(adjacentRooms, rng);
      adjacentRooms.sort((a, b) => {
        const seededDiff = (seededRooms[a.id] ?? 0) - (seededRooms[b.id] ?? 0);
        if (seededDiff !== 0) return seededDiff;
        const stairsDiff = (a.kind === 'stairs' ? 1 : 0) - (b.kind === 'stairs' ? 1 : 0);
        if (stairsDiff !== 0) return stairsDiff;
        const da = distFromSpawn[a.center.y * width + a.center.x] ?? Number.MAX_SAFE_INTEGER;
        const db = distFromSpawn[b.center.y * width + b.center.x] ?? Number.MAX_SAFE_INTEGER;
        return da - db;
      });
      nearbyRoom = adjacentRooms[0];
    } else {
      const fallbackRooms = rooms.filter(
        (r) => r.id !== spawnRoom.id && collectRoomTiles(r).length > 0,
      );
      fallbackRooms.sort((a, b) => {
        const seededDiff = (seededRooms[a.id] ?? 0) - (seededRooms[b.id] ?? 0);
        if (seededDiff !== 0) return seededDiff;
        const stairsDiff = (a.kind === 'stairs' ? 1 : 0) - (b.kind === 'stairs' ? 1 : 0);
        if (stairsDiff !== 0) return stairsDiff;
        const da = distFromSpawn[a.center.y * width + a.center.x] ?? Number.MAX_SAFE_INTEGER;
        const db = distFromSpawn[b.center.y * width + b.center.x] ?? Number.MAX_SAFE_INTEGER;
        return da - db;
      });
      nearbyRoom = fallbackRooms[0];
    }

    if (nearbyRoom !== undefined) {
      const roomTiles = collectRoomTiles(nearbyRoom);
      shuffleInPlace(roomTiles, rng);
      const chosen =
        roomTiles.find((p) =>
          encounters.every((e) => manhattan(p, e.pos) >= 3),
        ) ?? roomTiles[0];

      if (chosen !== undefined) {
        const preferredIdx =
          nearbyRoom.kind === 'shrine'
            ? 0
            : remainingTiers.findIndex((t) => t === 'common');
        const tierIdx = preferredIdx >= 0 ? preferredIdx : 0;
        const [tier] = remainingTiers.splice(tierIdx, 1);
        if (tier !== undefined) {
          addEncounter(chosen, tier);
          seededRooms[nearbyRoom.id] = 1;
        }
      }
    }
  }

  // 3. Spread remaining encounters across distinct unseeded non-spawn rooms,
  // prioritizing shrine rooms before normal rooms so shrines are guarded.
  const nonSpawnRooms = rooms.filter(
    (r) => r.id !== spawnRoom.id && seededRooms[r.id] === 0,
  );
  shuffleInPlace(nonSpawnRooms, rng);
  const roomPriority = (kind: RoomKind): number => {
    // Vault rooms are designated later in Step 9 (zero extra RNG), so only
    // spawn/shrine/normal/stairs exist during encounter seeding.
    switch (kind) {
      case 'shrine':
        return 0;
      case 'stairs':
        return 2;
      case 'spawn':
        return 3;
      default:
        return 1;
    }
  };
  nonSpawnRooms.sort((a, b) => roomPriority(a.kind) - roomPriority(b.kind));

  // Optional 1 corridor chokepoint encounter (away from spawn room) for tactical variety.
  const chokepointCandidates: Point[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p: Point = { x, y };
      if (!isAvailableTile(p)) continue;
      if (!isCorridorDoorway(tiles, width, height, x, y)) continue;
      if ((distFromSpawn[y * width + x] ?? 0) < 5) continue;
      chokepointCandidates.push(p);
    }
  }
  shuffleInPlace(chokepointCandidates, rng);

  // Place up to 1 encounter per distinct unseeded non-spawn room.
  for (const room of nonSpawnRooms) {
    if (remainingTiers.length === 0) break;

    const roomTiles = collectRoomTiles(room);
    if (roomTiles.length === 0) continue;
    shuffleInPlace(roomTiles, rng);

    // Prefer tiles spaced away from already placed encounters.
    const chosen =
      roomTiles.find((p) =>
        encounters.every((e) => manhattan(p, e.pos) >= 3),
      ) ?? roomTiles[0];

    if (chosen !== undefined) {
      const tier = remainingTiers.shift();
      if (tier !== undefined) {
        addEncounter(chosen, tier);
        seededRooms[room.id] = 1;
      }
    }
  }

  // Place one encounter in a corridor doorway chokepoint if we still have tiers left.
  if (remainingTiers.length > 0 && chokepointCandidates.length > 0) {
    const choke = chokepointCandidates.find(
      (p) =>
        isAvailableTile(p) &&
        encounters.every((e) => manhattan(p, e.pos) >= 3),
    );
    if (choke !== undefined) {
      const tier = remainingTiers.shift();
      if (tier !== undefined) {
        addEncounter(choke, tier);
      }
    }
  }

  // Fill any remaining encounters in non-spawn walkable tiles, spaced out.
  if (remainingTiers.length > 0) {
    const extraCandidates: Point[] = [];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const p: Point = { x, y };
        if (!isAvailableTile(p)) continue;
        if (pointInRoom(p, spawnRoom)) continue;
        extraCandidates.push(p);
      }
    }
    shuffleInPlace(extraCandidates, rng);

    for (const p of extraCandidates) {
      if (remainingTiers.length === 0) break;
      if (encounters.every((e) => manhattan(p, e.pos) >= 3)) {
        const tier = remainingTiers.shift();
        if (tier !== undefined) {
          addEncounter(p, tier);
        }
      }
    }

    // Relax spacing constraint if map is compact.
    for (const p of extraCandidates) {
      if (remainingTiers.length === 0) break;
      if (isAvailableTile(p)) {
        const tier = remainingTiers.shift();
        if (tier !== undefined) {
          addEncounter(p, tier);
        }
      }
    }
  }

  // 7. Compute initial FOV & explored state.
  const visible = computeVisible(width, height, tiles, playerPos, visionRadius);
  const explored = visible.slice();

  const finalizedRooms: readonly Room[] = rooms.map((r) => ({
    id: r.id,
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
    center: { x: r.center.x, y: r.center.y },
    kind: r.kind,
  }));

  // 8. Optional deterministic rest sanctuary placement (zero extra RNG; omitted unless opted in).
  let sanctuaries: readonly SanctuaryNode[] | undefined;
  if (config?.includeSanctuary === true) {
    if (floorIndex < 2) {
      sanctuaries = [];
    } else {
      const isFreeSanctuaryTile = (p: Point): boolean => {
        if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
          return false;
        }
        const idx = p.y * width + p.x;
        const tile = tiles[idx];
        if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
          return false;
        }
        return occupied[idx] === 0 && (distFromSpawn[idx] ?? -1) >= 0;
      };

      let chosenPos: Point | undefined;
      const nonSpawnRoomsForSanctuary = finalizedRooms.filter((r) => r.kind !== 'spawn');
      const normalCenterCandidates = nonSpawnRoomsForSanctuary.filter(
        (r) => r.kind === 'normal' && isFreeSanctuaryTile(r.center),
      );
      const otherCenterCandidates =
        normalCenterCandidates.length > 0
          ? normalCenterCandidates
          : nonSpawnRoomsForSanctuary.filter((r) => isFreeSanctuaryTile(r.center));

      if (otherCenterCandidates.length > 0) {
        const sortedCenters = [...otherCenterCandidates].sort((a, b) => {
          const da = manhattan(a.center, playerPos);
          const db = manhattan(b.center, playerPos);
          return da !== db ? da - db : a.id - b.id;
        });
        const pickedRoom = sortedCenters[Math.floor(sortedCenters.length / 2)];
        if (pickedRoom !== undefined) {
          chosenPos = { x: pickedRoom.center.x, y: pickedRoom.center.y };
        }
      }

      if (chosenPos === undefined) {
        const orderedRooms = [
          ...nonSpawnRoomsForSanctuary.filter((r) => r.kind === 'normal'),
          ...nonSpawnRoomsForSanctuary.filter((r) => r.kind !== 'normal'),
          ...finalizedRooms.filter((r) => r.kind === 'spawn'),
        ];
        for (const room of orderedRooms) {
          for (let y = room.y; y < room.y + room.height && chosenPos === undefined; y += 1) {
            for (let x = room.x; x < room.x + room.width && chosenPos === undefined; x += 1) {
              const p: Point = { x, y };
              if (isFreeSanctuaryTile(p)) {
                chosenPos = p;
              }
            }
          }
          if (chosenPos !== undefined) {
            break;
          }
        }
      }

      if (chosenPos === undefined) {
        for (const preferredTile of ['floor', 'corridor'] as const) {
          for (let y = 1; y < height - 1 && chosenPos === undefined; y += 1) {
            for (let x = 1; x < width - 1 && chosenPos === undefined; x += 1) {
              const p: Point = { x, y };
              if (tiles[y * width + x] === preferredTile && isFreeSanctuaryTile(p)) {
                chosenPos = p;
              }
            }
          }
          if (chosenPos !== undefined) {
            break;
          }
        }
      }

      if (chosenPos !== undefined) {
        occupied[chosenPos.y * width + chosenPos.x] = 1;
      }

      sanctuaries =
        chosenPos !== undefined
          ? [
              {
                id: `sanctuary_f${floorIndex}_0`,
                pos: chosenPos,
                used: false,
              },
            ]
          : [];
    }
  }

  // 9. Optional deterministic treasure vault placement (zero extra RNG; omitted unless opted in).
  let outputRooms: readonly Room[] = finalizedRooms;
  let vaults: readonly VaultNode[] | undefined;
  if (config?.includeVault === true) {
    const isFreeVaultTile = (p: Point): boolean => {
      if (p.x < 0 || p.x >= width || p.y < 0 || p.y >= height) {
        return false;
      }
      if (pointInRoom(p, spawnRoom)) {
        return false;
      }
      const idx = p.y * width + p.x;
      const tile = tiles[idx];
      if (tile === undefined || tile === 'wall' || tile === 'stairs_down') {
        return false;
      }
      return occupied[idx] === 0 && (distFromSpawn[idx] ?? -1) >= 0;
    };

    const spawnAdjacentIds = adj[spawnRoom.id] ?? [];
    const stairsAdjacentIds = adj[stairsRoom.id] ?? [];
    const maxVaultAlertWalkDist = VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK;

    interface VaultCandidate {
      readonly room: MutableRoom;
      readonly pos: Point;
      readonly centerFree: boolean;
      readonly hasSanctuary: boolean;
      readonly isAdjacentToSpawn: boolean;
      readonly isBossAdjacent: boolean;
      readonly realDegree: number;
      readonly hasExternalNearbyGuard: boolean;
      readonly spawnDist: number;
    }

    const candidates: VaultCandidate[] = [];
    for (const room of rooms) {
      if (room.kind !== 'normal') {
        continue;
      }

      let bestPos: Point | undefined;
      let centerFree = false;
      if (isFreeVaultTile(room.center)) {
        bestPos = { x: room.center.x, y: room.center.y };
        centerFree = true;
      } else {
        let bestCenterDist = Number.MAX_SAFE_INTEGER;
        for (let y = room.y; y < room.y + room.height; y += 1) {
          for (let x = room.x; x < room.x + room.width; x += 1) {
            const p: Point = { x, y };
            if (!isFreeVaultTile(p)) {
              continue;
            }
            const d = manhattan(p, room.center);
            if (d < bestCenterDist) {
              bestCenterDist = d;
              bestPos = p;
            }
          }
        }
      }

      if (bestPos === undefined) {
        continue;
      }

      const candidatePos = bestPos;
      const hasSanctuary =
        sanctuaries !== undefined &&
        sanctuaries.some((s) => pointInRoom(s.pos, room));
      const isAdjacentToSpawn = spawnAdjacentIds.includes(room.id);
      const isBossAdjacent = isBossFloor && stairsAdjacentIds.includes(room.id);
      const realDegree = countRoomDoorways(tiles, width, height, room);

      // Must match `alertEncountersNear` defaults: non-boss unresolved encounter
      // outside the vault room within Manhattan <= VAULT_ALERT_RADIUS AND actual
      // BFS walk distance <= VAULT_ALERT_RADIUS + VAULT_ALERT_WALK_SLACK.
      const manhattanExternalGuards = encounters.filter(
        (enc) =>
          !enc.resolved &&
          enc.tier !== 'boss' &&
          !pointInRoom(enc.pos, room) &&
          manhattan(enc.pos, candidatePos) <= VAULT_ALERT_RADIUS,
      );
      let hasExternalNearbyGuard = false;
      if (manhattanExternalGuards.length > 0) {
        const distFromVault = computeGridDistances(
          tiles,
          width,
          height,
          candidatePos,
          maxVaultAlertWalkDist,
        );
        hasExternalNearbyGuard = manhattanExternalGuards.some((enc) => {
          const walkDist = distFromVault[enc.pos.y * width + enc.pos.x] ?? -1;
          return walkDist >= 0 && walkDist <= maxVaultAlertWalkDist;
        });
      }

      const spawnDist = distFromSpawn[room.center.y * width + room.center.x] ?? 0;

      candidates.push({
        room,
        pos: candidatePos,
        centerFree,
        hasSanctuary,
        isAdjacentToSpawn,
        isBossAdjacent,
        realDegree,
        hasExternalNearbyGuard,
        spawnDist,
      });
    }

    candidates.sort((a, b) => {
      const sancDiff = (a.hasSanctuary ? 1 : 0) - (b.hasSanctuary ? 1 : 0);
      if (sancDiff !== 0) return sancDiff;
      const adjDiff = (a.isAdjacentToSpawn ? 1 : 0) - (b.isAdjacentToSpawn ? 1 : 0);
      if (adjDiff !== 0) return adjDiff;
      const guardDiff =
        (b.hasExternalNearbyGuard ? 1 : 0) - (a.hasExternalNearbyGuard ? 1 : 0);
      if (guardDiff !== 0) return guardDiff;
      const flankDiff =
        (b.realDegree >= 2 ? 1 : 0) - (a.realDegree >= 2 ? 1 : 0);
      if (flankDiff !== 0) return flankDiff;
      const degDiff = a.realDegree - b.realDegree;
      if (degDiff !== 0) return degDiff;
      const bossAdjDiff = (a.isBossAdjacent ? 1 : 0) - (b.isBossAdjacent ? 1 : 0);
      if (bossAdjDiff !== 0) return bossAdjDiff;
      const centerDiff = (b.centerFree ? 1 : 0) - (a.centerFree ? 1 : 0);
      if (centerDiff !== 0) return centerDiff;
      const distDiff = b.spawnDist - a.spawnDist;
      if (distDiff !== 0) return distDiff;
      return a.room.id - b.room.id;
    });

    const chosen = candidates[0];
    if (chosen !== undefined) {
      occupied[chosen.pos.y * width + chosen.pos.x] = 1;
      outputRooms = finalizedRooms.map((r) =>
        r.id === chosen.room.id ? { ...r, kind: 'vault' } : r,
      );
      vaults = [
        {
          id: `vault_f${floorIndex}_0`,
          pos: chosen.pos,
          opened: false,
          alertRadius: VAULT_ALERT_RADIUS,
        },
      ];
    } else {
      vaults = [];
    }
  }

  return {
    width,
    height,
    floorIndex,
    isBossFloor,
    stairsUnlocked: !isBossFloor,
    tiles,
    rooms: outputRooms,
    playerPos,
    stairsPos,
    encounters,
    shrines,
    ...(sanctuaries !== undefined ? { sanctuaries } : {}),
    ...(vaults !== undefined ? { vaults } : {}),
    visionRadius,
    visible,
    explored,
  };
}
