/**
 * Pure deterministic dungeon floor structural, reachability, placement, and
 * playability validator plus batch diagnostic runner.
 *
 * Strictly pure logic: zero external runtime dependencies, zero side effects,
 * and zero mutable module state.
 */

import { computeVisible } from './fov';
import { MAX_DISENGAGE_GRACE_STEPS } from './movement';
import {
  BASE_BOSS_AGGRO_RADIUS,
  BASE_NORMAL_AGGRO_RADIUS,
  COURTYARD_HEARTH_KINDLED_TURNS,
  COURTYARD_HEARTH_MAX_COUNT,
  getFloorStructuralProfile,
} from './themes';
import type { CourtyardHearthNode, CourtyardHearthState } from './themes';
import type {
  AltarKind,
  AltarNode,
  DungeonFloor,
  EliteTrialKind,
  EliteTrialNode,
  EliteTrialRewardKind,
  EncounterAiState,
  EncounterNode,
  EncounterTier,
  Point,
  Room,
  RoomKind,
  SanctuaryNode,
  SecretRoomKind,
  SecretRoomNode,
  ShrineNode,
  TileKind,
  TrapKind,
  TrapNode,
  VaultNode,
} from './types';

export interface ValidateDungeonOptions {
  readonly allowEncountersInSpawn?: boolean;
  readonly allowPlayerOutsideSpawn?: boolean;
  readonly allowBossOutsideStairs?: boolean;
  readonly allowSanctuaryInSpawn?: boolean;
  readonly requireBossHall?: boolean;
  readonly allowTrapOnCriticalPath?: boolean;
  readonly requireTrapSafeVaultGuard?: boolean;
}

export interface DungeonMetricRange {
  readonly min: number;
  readonly max: number;
  readonly avg: number;
}

export interface DungeonFloorMetrics {
  readonly roomCount: number;
  readonly roomKindCounts: Readonly<Record<RoomKind, number>>;
  readonly walkableTiles: number;
  readonly stairsDistance: number;
  readonly encounterCount: number;
  readonly shrineCount: number;
  readonly sanctuaryCount: number;
  readonly vaultCount: number;
  readonly altarCount: number;
  readonly eliteTrialCount: number;
  readonly trapCount: number;
  readonly secretRoomCount: number;
  readonly hasDetourLoop: boolean;
  readonly stairsRoomWidth: number;
  readonly stairsRoomHeight: number;
  readonly stairsRoomPillarCount: number;
  readonly meanRoomAspectRatio: number;
  readonly corridorEncounterCount: number;
}

export interface DungeonValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly metrics: DungeonFloorMetrics;
}

export interface DungeonBatchFailure {
  readonly seed: number;
  readonly floorIndex: number;
  readonly errors: readonly string[];
}

export interface DungeonBatchReport {
  readonly totalSeeds: number;
  readonly passedSeeds: number;
  readonly failedSeeds: number;
  readonly firstFailures: readonly DungeonBatchFailure[];
  readonly roomCount: DungeonMetricRange;
  readonly roomKindTotals: Readonly<Record<RoomKind, number>>;
  readonly stairsDistance: DungeonMetricRange;
  readonly encounterCount: DungeonMetricRange;
  readonly shrineCount: DungeonMetricRange;
  readonly sanctuaryCount: DungeonMetricRange;
  readonly vaultCount: DungeonMetricRange;
  readonly altarCount: DungeonMetricRange;
  readonly eliteTrialCount: DungeonMetricRange;
  readonly trapCount: DungeonMetricRange;
  readonly secretRoomCount: DungeonMetricRange;
  readonly floorsWithDetourLoop: number;
  readonly detourLoopRatePct: number;
}

const MAX_RECORDED_FAILURES = 10;
const VAULT_ALERT_WALK_SLACK = 4;
const MAX_VALIDATOR_GRID_CELLS = 1_000_000;
const MAX_VALIDATOR_COLLECTION_LEN = 65_536;
const MAX_RECORDED_ROOM_OVERLAPS = 64;
const ROOM_OVERLAP_DIRECT_THRESHOLD = 128;
const MAX_VAULT_GUARD_BFS_VISITS = 1_000_000;
const MAX_RECORDED_VAULT_GUARD_ERRORS = 64;
const MAX_ELITE_BYPASS_BFS_CHECKS = 64;
const MAX_ELITE_BYPASS_BFS_VISITS = 1_500_000;
const MAX_RECORDED_ELITE_BYPASS_ERRORS = 64;
const MAX_ELITE_IDS_IN_LABEL = 16;

const CARDINAL_DX: readonly number[] = [0, 1, 0, -1];
const CARDINAL_DY: readonly number[] = [-1, 0, 1, 0];
const OCTILE_DX: readonly number[] = [0, 1, 1, 1, 0, -1, -1, -1];
const OCTILE_DY: readonly number[] = [-1, -1, 0, 1, 1, 1, 0, -1];

const VALID_TILE_KINDS: Readonly<Record<TileKind, true>> = {
  wall: true,
  floor: true,
  corridor: true,
  stairs_down: true,
};

const VALID_ROOM_KINDS: Readonly<Record<RoomKind, true>> = {
  spawn: true,
  normal: true,
  shrine: true,
  stairs: true,
  vault: true,
  altar: true,
  elite: true,
};

const VALID_ENCOUNTER_TIERS: Readonly<Record<EncounterTier, true>> = {
  common: true,
  elite: true,
  boss: true,
};

const VALID_ENCOUNTER_AI_STATES: Readonly<Record<EncounterAiState, true>> = {
  idle: true,
  chasing: true,
};

const VALID_ALTAR_KINDS: Readonly<Record<AltarKind, true>> = {
  vitality_pact: true,
  charge_pact: true,
  sight_pact: true,
};

const VALID_ELITE_TRIAL_KINDS: Readonly<Record<EliteTrialKind, true>> = {
  iron_gauntlet: true,
  ember_crucible: true,
  echo_duel: true,
};

const VALID_ELITE_TRIAL_REWARD_KINDS: Readonly<
  Record<EliteTrialRewardKind, true>
> = {
  rare_relic: true,
  high_bond_sigil: true,
};

const VALID_TRAP_KINDS: Readonly<Record<TrapKind, true>> = {
  spike_plate: true,
  ember_vent: true,
  corrode_snare: true,
};

const VALID_SECRET_ROOM_KINDS: Readonly<Record<SecretRoomKind, true>> = {
  relic_cache: true,
  shrine_alcove: true,
  lore_vault: true,
};

function isValidTileKind(value: unknown): value is TileKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_TILE_KINDS, value)
  );
}

function isWalkableTile(value: unknown): boolean {
  return value === 'floor' || value === 'corridor' || value === 'stairs_down';
}

function isValidRoomKind(value: unknown): value is RoomKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ROOM_KINDS, value)
  );
}

function isValidEncounterTier(value: unknown): value is EncounterTier {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ENCOUNTER_TIERS, value)
  );
}

function isValidEncounterAiState(value: unknown): value is EncounterAiState {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ENCOUNTER_AI_STATES, value)
  );
}

function isValidAltarKind(value: unknown): value is AltarKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ALTAR_KINDS, value)
  );
}

function isValidEliteTrialKind(value: unknown): value is EliteTrialKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ELITE_TRIAL_KINDS, value)
  );
}

function isValidEliteTrialRewardKind(
  value: unknown,
): value is EliteTrialRewardKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_ELITE_TRIAL_REWARD_KINDS, value)
  );
}

function isValidTrapKind(value: unknown): value is TrapKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_TRAP_KINDS, value)
  );
}

function isValidSecretRoomKind(value: unknown): value is SecretRoomKind {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_SECRET_ROOM_KINDS, value)
  );
}

function isPlainObject(value: unknown): boolean {
  if (value === undefined || value === null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function isPlainObjectStrict(value: unknown): boolean {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

function formatValue(value: unknown): string {
  if (
    value === undefined ||
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (typeof value === 'symbol') {
    return value.toString();
  }
  try {
    return String(value);
  } catch {
    return '[object]';
  }
}

function isPointInBounds(
  p: Point | null | undefined,
  width: number,
  height: number,
): boolean {
  if (p === null || p === undefined || !isPlainObject(p)) {
    return false;
  }
  const { x, y } = p;
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height
  );
}

function isInteriorPointInBounds(
  p: Point | null | undefined,
  width: number,
  height: number,
): boolean {
  if (p === null || p === undefined || !isPlainObject(p)) {
    return false;
  }
  const { x, y } = p;
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 1 &&
    x <= width - 2 &&
    y >= 1 &&
    y <= height - 2
  );
}

function isRoomGeometryValid(room: RoomSnapshot | null | undefined): boolean {
  if (room === null || room === undefined || !isPlainObject(room)) {
    return false;
  }
  const { x, y, width, height } = room;
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1
  );
}

function isPointInRoom(
  p: Point | null | undefined,
  room: RoomSnapshot | null | undefined,
): boolean {
  if (p === null || p === undefined || !isPlainObject(p)) {
    return false;
  }
  if (room === null || room === undefined || !isPlainObject(room)) {
    return false;
  }
  const { x, y } = p;
  const { x: rx, y: ry, width: rw, height: rh } = room;
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    Number.isInteger(rx) &&
    Number.isInteger(ry) &&
    Number.isInteger(rw) &&
    Number.isInteger(rh) &&
    rw >= 1 &&
    rh >= 1 &&
    x >= rx &&
    x < rx + rw &&
    y >= ry &&
    y < ry + rh
  );
}

function manhattanDistance(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function roomsOverlap(a: RoomSnapshot, b: RoomSnapshot): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  );
}

/**
 * Checks pairwise axis-aligned room overlaps with strict O(N log N) worst-case
 * complexity and bounded error output (`<= MAX_RECORDED_ROOM_OVERLAPS + 1`).
 *
 * - For `N <= ROOM_OVERLAP_DIRECT_THRESHOLD` (128), runs the exact direct pair
 *   loop to preserve 100% deterministic `(i, j)` pair ordering on normal floors.
 * - For `N > 128`, runs an x-axis sweep-line backed by a flat typed-array AVL
 *   interval tree over y-intervals `[y, y + height)` (augmented with subtree
 *   `maxY1`), defeating horizontal, vertical-column, and concentric quadratic
 *   DoS layouts in strict O((N + K) log N) time and O(N) memory.
 */
function checkRoomOverlaps(
  rooms: readonly RoomSnapshot[],
  errors: string[],
): boolean {
  const validRooms: RoomSnapshot[] = [];
  const validOrigIndices: number[] = [];
  for (let i = 0; i < rooms.length; i++) {
    const room = rooms[i];
    if (room !== undefined && isRoomGeometryValid(room)) {
      validRooms.push(room);
      validOrigIndices.push(i);
    }
  }

  const count = validRooms.length;
  if (count <= 1) {
    return false;
  }

  let overlapCount = 0;
  let truncated = false;
  const recordOverlap = (
    a: RoomSnapshot,
    aOrigIdx: number,
    b: RoomSnapshot,
    bOrigIdx: number,
  ): boolean => {
    if (overlapCount >= MAX_RECORDED_ROOM_OVERLAPS) {
      if (!truncated) {
        truncated = true;
        errors.push(
          `Room overlap checks truncated after ${MAX_RECORDED_ROOM_OVERLAPS} overlaps`,
        );
      }
      return true;
    }
    overlapCount++;
    const first = aOrigIdx <= bOrigIdx ? a : b;
    const second = aOrigIdx <= bOrigIdx ? b : a;
    errors.push(
      `Room #${formatValue(first.id)} overlaps room #${formatValue(second.id)}`,
    );
    return false;
  };

  if (count <= ROOM_OVERLAP_DIRECT_THRESHOLD) {
    for (let i = 0; i < count; i++) {
      const a = validRooms[i];
      if (a === undefined) continue;
      const aOrig = validOrigIndices[i] ?? i;
      for (let j = i + 1; j < count; j++) {
        const b = validRooms[j];
        if (b === undefined) continue;
        if (roomsOverlap(a, b)) {
          if (recordOverlap(a, aOrig, b, validOrigIndices[j] ?? j)) {
            return true;
          }
        }
      }
    }
    return overlapCount > 0;
  }

  const y0Arr = new Float64Array(count);
  const y1Arr = new Float64Array(count);
  const left = new Int32Array(count);
  const right = new Int32Array(count);
  const nodeHeight = new Int8Array(count);
  const maxY1 = new Float64Array(count);
  left.fill(-1);
  right.fill(-1);

  const eventX = new Float64Array(count * 2);
  const eventMeta = new Int32Array(count * 2);
  let eventCount = 0;

  for (let i = 0; i < count; i++) {
    const room = validRooms[i];
    if (room === undefined) continue;
    const x0 = room.x;
    const x1 = room.x + room.width;
    y0Arr[i] = room.y;
    y1Arr[i] = room.y + room.height;
    if (x0 < x1) {
      // kind 0 = remove at x1, kind 2 = insert at x0 (removals run before inserts at equal x)
      eventX[eventCount] = x0;
      eventMeta[eventCount] = (i << 2) | 2;
      eventCount++;
      eventX[eventCount] = x1;
      eventMeta[eventCount] = (i << 2) | 0;
      eventCount++;
    } else {
      // Degenerate float64 precision-loss room (|x| > 2^53 where x + width === x):
      // overlaps active rooms strictly spanning x0 (after removals, before inserts).
      eventX[eventCount] = x0;
      eventMeta[eventCount] = (i << 2) | 1;
      eventCount++;
    }
  }

  const eventOrder = new Int32Array(eventCount);
  for (let e = 0; e < eventCount; e++) {
    eventOrder[e] = e;
  }
  eventOrder.sort((ia, ib) => {
    const xa = eventX[ia] ?? 0;
    const xb = eventX[ib] ?? 0;
    if (xa < xb) return -1;
    if (xa > xb) return 1;
    const ma = eventMeta[ia] ?? 0;
    const mb = eventMeta[ib] ?? 0;
    const ka = ma & 3;
    const kb = mb & 3;
    if (ka !== kb) return ka - kb;
    return (ma >>> 2) - (mb >>> 2);
  });

  const getHeight = (u: number): number =>
    u === -1 ? 0 : (nodeHeight[u] ?? 0);

  const updateNode = (u: number): void => {
    const l = left[u] ?? -1;
    const r = right[u] ?? -1;
    const lh = l === -1 ? 0 : (nodeHeight[l] ?? 0);
    const rh = r === -1 ? 0 : (nodeHeight[r] ?? 0);
    nodeHeight[u] = (lh > rh ? lh : rh) + 1;
    let m = y1Arr[u] ?? Number.NEGATIVE_INFINITY;
    if (l !== -1) {
      const lm = maxY1[l] ?? m;
      if (lm > m) m = lm;
    }
    if (r !== -1) {
      const rm = maxY1[r] ?? m;
      if (rm > m) m = rm;
    }
    maxY1[u] = m;
  };

  const rotateRight = (y: number): number => {
    const x = left[y] ?? -1;
    if (x === -1) return y;
    const t2 = right[x] ?? -1;
    right[x] = y;
    left[y] = t2;
    updateNode(y);
    updateNode(x);
    return x;
  };

  const rotateLeft = (x: number): number => {
    const y = right[x] ?? -1;
    if (y === -1) return x;
    const t2 = left[y] ?? -1;
    left[y] = x;
    right[x] = t2;
    updateNode(x);
    updateNode(y);
    return y;
  };

  const rebalance = (u: number): number => {
    updateNode(u);
    const l = left[u] ?? -1;
    const r = right[u] ?? -1;
    const balance = getHeight(l) - getHeight(r);
    if (balance > 1) {
      const ll = left[l] ?? -1;
      const lr = right[l] ?? -1;
      if (getHeight(ll) < getHeight(lr)) {
        left[u] = rotateLeft(l);
      }
      return rotateRight(u);
    }
    if (balance < -1) {
      const rl = left[r] ?? -1;
      const rr = right[r] ?? -1;
      if (getHeight(rr) < getHeight(rl)) {
        right[u] = rotateRight(r);
      }
      return rotateLeft(u);
    }
    return u;
  };

  const isLess = (a: number, b: number): boolean => {
    const ay = y0Arr[a] ?? 0;
    const by = y0Arr[b] ?? 0;
    return ay < by || (ay === by && a < b);
  };

  const insertNode = (root: number, u: number): number => {
    if (root === -1) {
      left[u] = -1;
      right[u] = -1;
      nodeHeight[u] = 1;
      maxY1[u] = y1Arr[u] ?? Number.NEGATIVE_INFINITY;
      return u;
    }
    if (isLess(u, root)) {
      left[root] = insertNode(left[root] ?? -1, u);
    } else {
      right[root] = insertNode(right[root] ?? -1, u);
    }
    return rebalance(root);
  };

  let detachedMin = -1;
  const detachMin = (u: number): number => {
    const l = left[u] ?? -1;
    if (l === -1) {
      detachedMin = u;
      return right[u] ?? -1;
    }
    left[u] = detachMin(l);
    return rebalance(u);
  };

  const deleteNode = (root: number, target: number): number => {
    if (root === -1) {
      return -1;
    }
    if (target === root) {
      const l = left[root] ?? -1;
      const r = right[root] ?? -1;
      left[root] = -1;
      right[root] = -1;
      nodeHeight[root] = 0;
      if (l === -1) {
        return r;
      }
      if (r === -1) {
        return l;
      }
      const newRight = detachMin(r);
      const succ = detachedMin;
      left[succ] = l;
      right[succ] = newRight;
      return rebalance(succ);
    }
    if (isLess(target, root)) {
      left[root] = deleteNode(left[root] ?? -1, target);
    } else {
      right[root] = deleteNode(right[root] ?? -1, target);
    }
    return rebalance(root);
  };

  const queryStack: number[] = [];
  const queryOverlaps = (root: number, curIdx: number): boolean => {
    if (root === -1) {
      return false;
    }
    const curRoom = validRooms[curIdx];
    if (curRoom === undefined) {
      return false;
    }
    const curOrig = validOrigIndices[curIdx] ?? curIdx;
    const qy0 = y0Arr[curIdx] ?? 0;
    const qy1 = y1Arr[curIdx] ?? 0;

    queryStack.length = 0;
    if ((maxY1[root] ?? Number.NEGATIVE_INFINITY) > qy0) {
      queryStack.push(root);
    }

    while (queryStack.length > 0) {
      const u = queryStack.pop();
      if (u === undefined) {
        break;
      }
      const uY0 = y0Arr[u] ?? 0;
      const uY1 = y1Arr[u] ?? 0;

      if (uY0 < qy1) {
        const r = right[u] ?? -1;
        if (r !== -1 && (maxY1[r] ?? Number.NEGATIVE_INFINITY) > qy0) {
          queryStack.push(r);
        }
      }
      const l = left[u] ?? -1;
      if (l !== -1 && (maxY1[l] ?? Number.NEGATIVE_INFINITY) > qy0) {
        queryStack.push(l);
      }

      if (uY0 < qy1 && uY1 > qy0) {
        const otherRoom = validRooms[u];
        if (otherRoom !== undefined && roomsOverlap(otherRoom, curRoom)) {
          if (
            recordOverlap(
              otherRoom,
              validOrigIndices[u] ?? u,
              curRoom,
              curOrig,
            )
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };

  let root = -1;
  for (let e = 0; e < eventCount; e++) {
    const ev = eventOrder[e];
    if (ev === undefined) continue;
    const meta = eventMeta[ev] ?? 0;
    const kind = meta & 3;
    const idx = meta >>> 2;
    if (kind === 0) {
      root = deleteNode(root, idx);
    } else if (kind === 1) {
      if (queryOverlaps(root, idx)) {
        return true;
      }
    } else {
      if (queryOverlaps(root, idx)) {
        return true;
      }
      root = insertNode(root, idx);
    }
  }
  return overlapCount > 0;
}

/**
 * Builds a flat tile -> room-index lookup table in strict O(W * H) total time.
 * Caller MUST guarantee that all valid rooms are pairwise disjoint
 * (`hasRoomOverlap === false`), ensuring total clipped cell area <= W * H.
 */
function buildTileRoomIndex(
  width: number,
  height: number,
  rooms: readonly RoomSnapshot[],
): {
  readonly tileRoomIndex: Int32Array;
  readonly hasOutOfBoundsValidRoom: boolean;
} {
  const total = width * height;
  const tileRoomIndex = new Int32Array(total);
  tileRoomIndex.fill(-1);
  let hasOutOfBoundsValidRoom = false;

  for (let rIdx = 0; rIdx < rooms.length; rIdx++) {
    const room = rooms[rIdx];
    if (room === undefined || !isRoomGeometryValid(room)) {
      continue;
    }
    if (
      room.x < 0 ||
      room.y < 0 ||
      room.x + room.width > width ||
      room.y + room.height > height
    ) {
      hasOutOfBoundsValidRoom = true;
    }
    const x0 = Math.max(0, room.x);
    const y0 = Math.max(0, room.y);
    const x1 = Math.min(width, room.x + room.width);
    const y1 = Math.min(height, room.y + room.height);
    for (let y = y0; y < y1; y++) {
      const rowOffset = y * width;
      for (let x = x0; x < x1; x++) {
        tileRoomIndex[rowOffset + x] = rIdx;
      }
    }
  }

  return { tileRoomIndex, hasOutOfBoundsValidRoom };
}

function lowerBoundFloat64(
  sorted: Float64Array,
  len: number,
  target: number,
): number {
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] ?? 0) < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Offline batch point-in-rectangle lookup returning for each point `pi` the
 * index into `rooms` of a valid room containing `points[pi]` (or `-1`).
 *
 * Uses a flat typed-array x-axis sweep with an AVL interval tree over active
 * y-intervals `[y, y + height)` (CLRS Theorem 14.1 single-branch descent),
 * guaranteeing strict O((R + P) log R) worst-case time even when all R rooms
 * overlap every query point.
 */
function findFirstContainingRoomBatch(
  rooms: readonly RoomSnapshot[],
  points: readonly Point[],
): Int32Array {
  const out = new Int32Array(points.length);
  out.fill(-1);
  if (rooms.length === 0 || points.length === 0) {
    return out;
  }

  const validRooms: RoomSnapshot[] = [];
  const validOrigRoomIndices: number[] = [];
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    if (
      r !== undefined &&
      isRoomGeometryValid(r) &&
      r.x < r.x + r.width &&
      r.y < r.y + r.height
    ) {
      validRooms.push(r);
      validOrigRoomIndices.push(i);
    }
  }

  const rCount = validRooms.length;
  if (rCount === 0) {
    return out;
  }

  if (rCount <= 4 || rCount * points.length <= 2_048) {
    for (let pi = 0; pi < points.length; pi++) {
      const p = points[pi];
      if (p === undefined || !Number.isInteger(p.x) || !Number.isInteger(p.y)) {
        continue;
      }
      for (let ri = 0; ri < rCount; ri++) {
        const r = validRooms[ri];
        if (
          r !== undefined &&
          p.x >= r.x &&
          p.x < r.x + r.width &&
          p.y >= r.y &&
          p.y < r.y + r.height
        ) {
          out[pi] = validOrigRoomIndices[ri] ?? -1;
          break;
        }
      }
    }
    return out;
  }

  const validPointIndices: number[] = [];
  for (let pi = 0; pi < points.length; pi++) {
    const p = points[pi];
    if (p !== undefined && Number.isInteger(p.x) && Number.isInteger(p.y)) {
      validPointIndices.push(pi);
    }
  }
  const pCount = validPointIndices.length;
  if (pCount === 0) {
    return out;
  }

  const y0Arr = new Float64Array(rCount);
  const y1Arr = new Float64Array(rCount);
  const left = new Int32Array(rCount);
  const right = new Int32Array(rCount);
  const nodeHeight = new Int8Array(rCount);
  const maxY1 = new Float64Array(rCount);
  left.fill(-1);
  right.fill(-1);

  const eventCount = rCount * 2 + pCount;
  const eventX = new Float64Array(eventCount);
  const eventMeta = new Int32Array(eventCount);
  let eIdx = 0;

  // Event kinds at equal X: 0 = remove room at x1, 1 = insert room at x0, 2 = query point at p.x
  for (let ri = 0; ri < rCount; ri++) {
    const r = validRooms[ri];
    if (r === undefined) continue;
    y0Arr[ri] = r.y;
    y1Arr[ri] = r.y + r.height;
    eventX[eIdx] = r.x;
    eventMeta[eIdx] = (ri << 2) | 1;
    eIdx++;
    eventX[eIdx] = r.x + r.width;
    eventMeta[eIdx] = (ri << 2) | 0;
    eIdx++;
  }
  for (let qi = 0; qi < pCount; qi++) {
    const origPi = validPointIndices[qi] ?? 0;
    const p = points[origPi];
    if (p === undefined) continue;
    eventX[eIdx] = p.x;
    eventMeta[eIdx] = (qi << 2) | 2;
    eIdx++;
  }

  const eventOrder = new Int32Array(eIdx);
  for (let i = 0; i < eIdx; i++) {
    eventOrder[i] = i;
  }
  eventOrder.sort((ia, ib) => {
    const xa = eventX[ia] ?? 0;
    const xb = eventX[ib] ?? 0;
    if (xa < xb) return -1;
    if (xa > xb) return 1;
    const ma = eventMeta[ia] ?? 0;
    const mb = eventMeta[ib] ?? 0;
    const ka = ma & 3;
    const kb = mb & 3;
    if (ka !== kb) return ka - kb;
    return (ma >>> 2) - (mb >>> 2);
  });

  const getHeight = (u: number): number =>
    u === -1 ? 0 : (nodeHeight[u] ?? 0);

  const updateNode = (u: number): void => {
    const l = left[u] ?? -1;
    const r = right[u] ?? -1;
    const lh = l === -1 ? 0 : (nodeHeight[l] ?? 0);
    const rh = r === -1 ? 0 : (nodeHeight[r] ?? 0);
    nodeHeight[u] = (lh > rh ? lh : rh) + 1;
    let m = y1Arr[u] ?? Number.NEGATIVE_INFINITY;
    if (l !== -1) {
      const lm = maxY1[l] ?? m;
      if (lm > m) m = lm;
    }
    if (r !== -1) {
      const rm = maxY1[r] ?? m;
      if (rm > m) m = rm;
    }
    maxY1[u] = m;
  };

  const rotateRight = (y: number): number => {
    const x = left[y] ?? -1;
    if (x === -1) return y;
    const t2 = right[x] ?? -1;
    right[x] = y;
    left[y] = t2;
    updateNode(y);
    updateNode(x);
    return x;
  };

  const rotateLeft = (x: number): number => {
    const y = right[x] ?? -1;
    if (y === -1) return x;
    const t2 = left[y] ?? -1;
    left[y] = x;
    right[x] = t2;
    updateNode(x);
    updateNode(y);
    return y;
  };

  const rebalance = (u: number): number => {
    updateNode(u);
    const l = left[u] ?? -1;
    const r = right[u] ?? -1;
    const balance = getHeight(l) - getHeight(r);
    if (balance > 1) {
      const ll = left[l] ?? -1;
      const lr = right[l] ?? -1;
      if (getHeight(ll) < getHeight(lr)) {
        left[u] = rotateLeft(l);
      }
      return rotateRight(u);
    }
    if (balance < -1) {
      const rl = left[r] ?? -1;
      const rr = right[r] ?? -1;
      if (getHeight(rr) < getHeight(rl)) {
        right[u] = rotateRight(r);
      }
      return rotateLeft(u);
    }
    return u;
  };

  const isLess = (a: number, b: number): boolean => {
    const ay = y0Arr[a] ?? 0;
    const by = y0Arr[b] ?? 0;
    return ay < by || (ay === by && a < b);
  };

  const insertNode = (root: number, u: number): number => {
    if (root === -1) {
      left[u] = -1;
      right[u] = -1;
      nodeHeight[u] = 1;
      maxY1[u] = y1Arr[u] ?? Number.NEGATIVE_INFINITY;
      return u;
    }
    if (isLess(u, root)) {
      left[root] = insertNode(left[root] ?? -1, u);
    } else {
      right[root] = insertNode(right[root] ?? -1, u);
    }
    return rebalance(root);
  };

  let detachedMin = -1;
  const detachMin = (u: number): number => {
    const l = left[u] ?? -1;
    if (l === -1) {
      detachedMin = u;
      return right[u] ?? -1;
    }
    left[u] = detachMin(l);
    return rebalance(u);
  };

  const deleteNode = (root: number, target: number): number => {
    if (root === -1) {
      return -1;
    }
    if (target === root) {
      const l = left[root] ?? -1;
      const r = right[root] ?? -1;
      left[root] = -1;
      right[root] = -1;
      nodeHeight[root] = 0;
      if (l === -1) {
        return r;
      }
      if (r === -1) {
        return l;
      }
      const newRight = detachMin(r);
      const succ = detachedMin;
      left[succ] = l;
      right[succ] = newRight;
      return rebalance(succ);
    }
    if (isLess(target, root)) {
      left[root] = deleteNode(left[root] ?? -1, target);
    } else {
      right[root] = deleteNode(right[root] ?? -1, target);
    }
    return rebalance(root);
  };

  let root = -1;
  for (let i = 0; i < eIdx; i++) {
    const ev = eventOrder[i];
    if (ev === undefined) continue;
    const meta = eventMeta[ev] ?? 0;
    const kind = meta & 3;
    const payload = meta >>> 2;
    if (kind === 0) {
      root = deleteNode(root, payload);
    } else if (kind === 1) {
      root = insertNode(root, payload);
    } else {
      const origPi = validPointIndices[payload] ?? -1;
      const p = origPi >= 0 ? points[origPi] : undefined;
      if (p === undefined || root === -1) continue;
      const py = p.y;
      let u = root;
      while (u !== -1) {
        const uy0 = y0Arr[u] ?? 0;
        const uy1 = y1Arr[u] ?? 0;
        if (uy0 <= py && py < uy1) {
          out[origPi] = validOrigRoomIndices[u] ?? -1;
          break;
        }
        const l = left[u] ?? -1;
        if (l !== -1 && (maxY1[l] ?? Number.NEGATIVE_INFINITY) > py) {
          u = l;
        } else if (uy0 > py) {
          break;
        } else {
          u = right[u] ?? -1;
        }
      }
    }
  }

  return out;
}

/**
 * Offline batch rectangle-contains-any-point query returning a `Uint8Array`
 * indexed by `rooms` (`1` iff valid `rooms[ri]` contains >= 1 point).
 *
 * Uses an x-axis sweep + coordinate-compressed Fenwick tree (BIT) over Y,
 * guaranteeing strict O((R + P) log(R + P)) worst-case time even when all R
 * rooms overlap all P points.
 */
function markRoomsContainingAnyPoint(
  rooms: readonly RoomSnapshot[],
  points: readonly Point[],
): Uint8Array {
  const hasPoint = new Uint8Array(rooms.length);
  if (rooms.length === 0 || points.length === 0) {
    return hasPoint;
  }

  if (rooms.length * points.length <= 2_048) {
    for (let ri = 0; ri < rooms.length; ri++) {
      const r = rooms[ri];
      if (r === undefined || !isRoomGeometryValid(r)) continue;
      for (let pi = 0; pi < points.length; pi++) {
        const p = points[pi];
        if (p !== undefined && isPointInRoom(p, r)) {
          hasPoint[ri] = 1;
          break;
        }
      }
    }
    return hasPoint;
  }

  const validPx: number[] = [];
  const validPy: number[] = [];
  for (let pi = 0; pi < points.length; pi++) {
    const p = points[pi];
    if (p !== undefined && Number.isInteger(p.x) && Number.isInteger(p.y)) {
      validPx.push(p.x);
      validPy.push(p.y);
    }
  }
  const pCount = validPx.length;
  if (pCount === 0) {
    return hasPoint;
  }

  const sortedY = new Float64Array(pCount);
  for (let i = 0; i < pCount; i++) {
    sortedY[i] = validPy[i] ?? 0;
  }
  sortedY.sort();
  let uniqueYCount = 0;
  for (let i = 0; i < pCount; i++) {
    const yVal = sortedY[i] ?? 0;
    if (uniqueYCount === 0 || (sortedY[uniqueYCount - 1] ?? 0) !== yVal) {
      sortedY[uniqueYCount++] = yVal;
    }
  }

  const roomLoY = new Int32Array(rooms.length);
  const roomHiY = new Int32Array(rooms.length);
  const maxEvents = rooms.length * 2 + pCount;
  const eventX = new Float64Array(maxEvents);
  const eventMeta = new Int32Array(maxEvents);
  let eIdx = 0;

  // Event kinds at equal X: 0 = rect start query (before points), 1 = rect end query (before points), 2 = insert point
  for (let ri = 0; ri < rooms.length; ri++) {
    const r = rooms[ri];
    if (
      r === undefined ||
      !isRoomGeometryValid(r) ||
      !(r.x < r.x + r.width) ||
      !(r.y < r.y + r.height)
    ) {
      continue;
    }
    const lo = lowerBoundFloat64(sortedY, uniqueYCount, r.y);
    const hi = lowerBoundFloat64(sortedY, uniqueYCount, r.y + r.height) - 1;
    if (lo > hi) {
      continue;
    }
    roomLoY[ri] = lo + 1;
    roomHiY[ri] = hi + 1;
    eventX[eIdx] = r.x;
    eventMeta[eIdx] = (ri << 2) | 0;
    eIdx++;
    eventX[eIdx] = r.x + r.width;
    eventMeta[eIdx] = (ri << 2) | 1;
    eIdx++;
  }
  if (eIdx === 0) {
    return hasPoint;
  }
  for (let qi = 0; qi < pCount; qi++) {
    eventX[eIdx] = validPx[qi] ?? 0;
    eventMeta[eIdx] = (qi << 2) | 2;
    eIdx++;
  }

  const eventOrder = new Int32Array(eIdx);
  for (let i = 0; i < eIdx; i++) {
    eventOrder[i] = i;
  }
  eventOrder.sort((ia, ib) => {
    const xa = eventX[ia] ?? 0;
    const xb = eventX[ib] ?? 0;
    if (xa < xb) return -1;
    if (xa > xb) return 1;
    const ma = eventMeta[ia] ?? 0;
    const mb = eventMeta[ib] ?? 0;
    const ka = ma & 3;
    const kb = mb & 3;
    if (ka !== kb) return ka - kb;
    return (ma >>> 2) - (mb >>> 2);
  });

  const bit = new Int32Array(uniqueYCount + 1);
  const bitAdd = (idx: number): void => {
    for (let i = idx; i <= uniqueYCount; i += i & -i) {
      bit[i] = (bit[i] ?? 0) + 1;
    }
  };
  const bitSum = (idx: number): number => {
    let s = 0;
    for (let i = idx; i > 0; i -= i & -i) {
      s += bit[i] ?? 0;
    }
    return s;
  };

  const countBefore = new Int32Array(rooms.length);
  for (let i = 0; i < eIdx; i++) {
    const ev = eventOrder[i];
    if (ev === undefined) continue;
    const meta = eventMeta[ev] ?? 0;
    const kind = meta & 3;
    const payload = meta >>> 2;
    if (kind === 0) {
      const lo = roomLoY[payload] ?? 1;
      const hi = roomHiY[payload] ?? 0;
      countBefore[payload] = bitSum(hi) - bitSum(lo - 1);
    } else if (kind === 1) {
      const lo = roomLoY[payload] ?? 1;
      const hi = roomHiY[payload] ?? 0;
      const countAfter = bitSum(hi) - bitSum(lo - 1);
      if (countAfter > (countBefore[payload] ?? 0)) {
        hasPoint[payload] = 1;
      }
    } else {
      const cy = lowerBoundFloat64(sortedY, uniqueYCount, validPy[payload] ?? 0) + 1;
      bitAdd(cy);
    }
  }

  return hasPoint;
}

interface EpochBfsScratch {
  readonly visitEpoch: Int32Array;
  readonly dist: Int32Array;
  readonly queue: Int32Array;
  epoch: number;
}

function advanceScratchEpoch(scratch: EpochBfsScratch): number {
  if (scratch.epoch >= 0x7fff_fffe) {
    scratch.visitEpoch.fill(0);
    scratch.epoch = 1;
  } else {
    scratch.epoch += 1;
  }
  return scratch.epoch;
}

/**
 * Early-exit, epoch-stamped obstacle-aware BFS testing whether ANY idle
 * non-boss sentinel marked in `sentinelMask` is reachable from `origin` within
 * `maxDistance` walk steps while satisfying `2 <= manhattan(p, origin) <= alertRadius`.
 *
 * Mirrors `alertEncountersNear` / `findPath` obstacle-endpoint semantics:
 * blocked obstacle tiles remain reachable as endpoints without expanding through them.
 */
function hasAlertableVaultSentinelInWalkRange(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  origin: Point,
  alertRadius: number,
  maxDistance: number,
  blockedMask: Uint8Array,
  sentinelMask: Uint8Array,
  scratch: EpochBfsScratch,
  visitBudget: number,
): {
  readonly found: boolean;
  readonly visits: number;
  readonly budgetExceeded: boolean;
} {
  const startIdx = origin.y * width + origin.x;
  if (!isWalkableTile(tiles[startIdx])) {
    return { found: false, visits: 0, budgetExceeded: false };
  }

  const epoch = advanceScratchEpoch(scratch);
  const visitEpoch = scratch.visitEpoch;
  const dist = scratch.dist;
  const queue = scratch.queue;
  const limit = Math.min(Math.floor(maxDistance), width * height);

  let head = 0;
  let tail = 0;
  let visits = 1;
  visitEpoch[startIdx] = epoch;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    const curDist = dist[cur] ?? 0;
    if (curDist >= limit) {
      continue;
    }
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (let dir = 0; dir < 4; dir++) {
      const nx = cx + (CARDINAL_DX[dir] ?? 0);
      const ny = cy + (CARDINAL_DY[dir] ?? 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (visitEpoch[nIdx] === epoch) {
        continue;
      }
      if (!isWalkableTile(tiles[nIdx])) {
        continue;
      }
      visitEpoch[nIdx] = epoch;
      dist[nIdx] = curDist + 1;
      visits += 1;

      if (sentinelMask[nIdx] === 1) {
        const md = Math.abs(nx - origin.x) + Math.abs(ny - origin.y);
        if (md >= 2 && md <= alertRadius) {
          return { found: true, visits, budgetExceeded: false };
        }
      }

      if (visitBudget > 0 && visits >= visitBudget) {
        return { found: false, visits, budgetExceeded: true };
      }

      // Blocked obstacle tiles remain reachable as endpoints (matching
      // `alertEncountersNear` / `findPath`) without expanding through them.
      if (blockedMask[nIdx] !== 1) {
        queue[tail++] = nIdx;
      }
    }
  }

  return { found: false, visits, budgetExceeded: false };
}

function computeBfsDistances(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  start: Point | null | undefined,
  blockedMask?: Uint8Array,
): Int32Array {
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  if (
    start === null ||
    start === undefined ||
    !isPointInBounds(start, width, height)
  ) {
    return dist;
  }
  const startIdx = start.y * width + start.x;
  const startTile = tiles[startIdx];
  if (!isWalkableTile(startTile) || blockedMask?.[startIdx] === 1) {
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
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (let dir = 0; dir < 4; dir++) {
      const nx = cx + (CARDINAL_DX[dir] ?? 0);
      const ny = cy + (CARDINAL_DY[dir] ?? 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1 || blockedMask?.[nIdx] === 1) {
        continue;
      }
      const nTile = tiles[nIdx];
      if (!isWalkableTile(nTile)) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      queue[tail++] = nIdx;
    }
  }

  return dist;
}

/**
 * Exact O(W * H) topological detour-loop detector based on the Discrete Jordan
 * Curve Theorem on Z^2 (4-connected reachable walkable paths are dual to
 * 8-connected non-reachable barrier regions).
 *
 * Flood-fills the exterior non-reachable region (`dist[idx] < 0`) via 8-way
 * connectivity from the outer perimeter. Any remaining interior 8-connected
 * hole component is enclosed by a 4-connected cycle of `playerPos`-reachable
 * walkable tiles. A hole counts as a genuine tactical detour loop iff its
 * 8-adjacent reachable boundary includes an outside-room corridor tile or
 * spans at least two distinct rooms (excluding interior single-room pillars).
 */
function detectDetourLoop(
  width: number,
  height: number,
  rooms: readonly RoomSnapshot[],
  dist: Int32Array,
  precomputedTileRoom: Int32Array | null,
): boolean {
  const total = width * height;
  if (total <= 0 || rooms.length === 0 || dist.length !== total) {
    return false;
  }

  let tileRoom: Int32Array;
  if (precomputedTileRoom !== null && precomputedTileRoom.length === total) {
    // Non-overlapping rooms: reuse the precomputed O(W * H) tile->room index directly.
    // Note: `tileRoom` is only read below on reachable tiles (`dist[nIdx] >= 0`),
    // where `precomputedTileRoom[nIdx]` is identical to the reachable-only paint.
    tileRoom = precomputedTileRoom;
  } else {
    // Overlapping rooms: guard against O(R * W * H) hostile full-grid overlap floods.
    let totalClippedArea = 0;
    for (let rIdx = 0; rIdx < rooms.length; rIdx++) {
      const room = rooms[rIdx];
      if (room === undefined || !isRoomGeometryValid(room)) {
        continue;
      }
      const x0 = Math.max(0, room.x);
      const y0 = Math.max(0, room.y);
      const x1 = Math.min(width, room.x + room.width);
      const y1 = Math.min(height, room.y + room.height);
      if (x1 > x0 && y1 > y0) {
        totalClippedArea += (x1 - x0) * (y1 - y0);
        if (totalClippedArea > total) {
          return false;
        }
      }
    }

    tileRoom = new Int32Array(total);
    tileRoom.fill(-1);

    for (let rIdx = 0; rIdx < rooms.length; rIdx++) {
      const room = rooms[rIdx];
      if (room === undefined || !isRoomGeometryValid(room)) {
        continue;
      }
      const x0 = Math.max(0, room.x);
      const y0 = Math.max(0, room.y);
      const x1 = Math.min(width, room.x + room.width);
      const y1 = Math.min(height, room.y + room.height);
      for (let y = y0; y < y1; y++) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x++) {
          const idx = rowOffset + x;
          if ((dist[idx] ?? -1) >= 0 && tileRoom[idx] === -1) {
            tileRoom[idx] = rIdx;
          }
        }
      }
    }
  }

  // 8-connected exterior flood fill over all non-reachable tiles (walls + unreachable pockets).
  const outside = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const seedOutside = (x: number, y: number): void => {
    const idx = y * width + x;
    if ((dist[idx] ?? -1) < 0 && outside[idx] === 0) {
      outside[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    seedOutside(x, 0);
    if (height > 1) {
      seedOutside(x, height - 1);
    }
  }
  for (let y = 1; y < height - 1; y++) {
    seedOutside(0, y);
    if (width > 1) {
      seedOutside(width - 1, y);
    }
  }

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) break;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);
    for (let dir = 0; dir < 8; dir++) {
      const nx = cx + (OCTILE_DX[dir] ?? 0);
      const ny = cy + (OCTILE_DY[dir] ?? 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if ((dist[nIdx] ?? -1) < 0 && outside[nIdx] === 0) {
        outside[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }

  // Inspect each enclosed interior hole component (`dist < 0 && outside === 0`).
  const holeVisited = new Uint8Array(total);
  for (let y = 1; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x++) {
      const startIdx = rowOffset + x;
      if (
        (dist[startIdx] ?? -1) >= 0 ||
        outside[startIdx] === 1 ||
        holeVisited[startIdx] === 1
      ) {
        continue;
      }

      let hHead = 0;
      let hTail = 0;
      holeVisited[startIdx] = 1;
      queue[hTail++] = startIdx;

      let firstRoom = -1;

      while (hHead < hTail) {
        const cur = queue[hHead++];
        if (cur === undefined) break;
        const cx = cur % width;
        const cy = Math.trunc(cur / width);

        for (let dir = 0; dir < 8; dir++) {
          const nx = cx + (OCTILE_DX[dir] ?? 0);
          const ny = cy + (OCTILE_DY[dir] ?? 0);
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;

          if ((dist[nIdx] ?? -1) < 0) {
            if (outside[nIdx] === 0 && holeVisited[nIdx] === 0) {
              holeVisited[nIdx] = 1;
              queue[hTail++] = nIdx;
            }
          } else {
            const tr = tileRoom[nIdx] ?? -1;
            if (tr === -1) {
              // Enclosed hole borders an outside-room corridor tile -> genuine detour loop.
              return true;
            }
            if (firstRoom === -1) {
              firstRoom = tr;
            } else if (tr !== firstRoom) {
              // Enclosed hole separates at least two distinct rooms -> genuine multi-room loop.
              return true;
            }
          }
        }
      }
    }
  }

  return false;
}

interface RoomSnapshot {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly center: Point | null;
  readonly centerInvalidLabel: string | null;
  readonly kind: RoomKind;
}

interface SecretRoomSnapshot {
  readonly id: string;
  readonly kind: SecretRoomKind;
  readonly revealed: boolean;
  readonly claimed: boolean;
  readonly crackedWallPos: Point | null;
  readonly pos: Point | null;
  readonly chamberTiles: readonly (Point | null)[] | null;
  readonly chamberTilesOverCap?: boolean;
}

function createEmptyFloorMetrics(): DungeonFloorMetrics {
  return {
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
}

interface ValidationReadState {
  context: string;
  index: number;
}

function readSafeArrayLengthOrThrow(arr: readonly unknown[]): number {
  const len: unknown = arr.length;
  if (
    typeof len !== 'number' ||
    !Number.isInteger(len) ||
    len < 0 ||
    len > 0xffffffff
  ) {
    throw new RangeError('Invalid array length');
  }
  return len;
}

/**
 * Validates every structural, reachability, placement, FOV, boss-contract,
 * shrine-integrity, vault-integrity, altar-integrity, elite-trial-integrity,
 * and secret-room-integrity invariant on a single `DungeonFloor`.
 */
export function validateDungeonFloor(
  floor: DungeonFloor,
  options?: ValidateDungeonOptions,
): DungeonValidationResult {
  if (!isPlainObject(floor)) {
    return {
      ok: false,
      errors: ['Floor must be a plain object'],
      metrics: createEmptyFloorMetrics(),
    };
  }
  const readState: ValidationReadState = { context: 'floor', index: -1 };
  try {
    return validateDungeonFloorCore(floor, options, readState);
  } catch {
    const location =
      readState.index >= 0
        ? `${readState.context}[${readState.index}]`
        : readState.context;
    return {
      ok: false,
      errors: [`Failed to read ${location}: property getter or proxy threw`],
      metrics: createEmptyFloorMetrics(),
    };
  }
}

function validateDungeonFloorCore(
  floor: DungeonFloor,
  options: ValidateDungeonOptions | undefined,
  readState: ValidationReadState,
): DungeonValidationResult {
  const errors: string[] = [];
  readState.context = 'floor.width';
  const width = floor.width;
  readState.context = 'floor.height';
  const height = floor.height;
  readState.context = 'floor.floorIndex';
  const floorIndex = floor.floorIndex;
  readState.context = 'floor.visionRadius';
  const visionRadius = floor.visionRadius;
  readState.context = 'floor.tiles';
  const rawTiles = floor.tiles;
  readState.context = 'floor.visible';
  const rawVisible = floor.visible;
  readState.context = 'floor.explored';
  const rawExplored = floor.explored;
  readState.context = 'floor.rooms';
  const rawRooms = floor.rooms;
  readState.context = 'floor.isBossFloor';
  const isBossFloor = floor.isBossFloor;
  readState.context = 'floor.stairsUnlocked';
  const stairsUnlocked = floor.stairsUnlocked;
  readState.context = 'floor.playerPos';
  const rawPlayerPos = floor.playerPos;
  readState.context = 'floor.stairsPos';
  const rawStairsPos = floor.stairsPos;
  const widthValid = Number.isInteger(width) && width >= 1;
  const heightValid = Number.isInteger(height) && height >= 1;
  const dimsValid = widthValid && heightValid;
  const expectedTiles = dimsValid ? width * height : 0;
  const expectedTilesSafe =
    dimsValid &&
    Number.isSafeInteger(expectedTiles) &&
    expectedTiles >= 1 &&
    expectedTiles <= MAX_VALIDATOR_GRID_CELLS;

  readState.context = 'floor.tiles';
  const tilesArrayValid = Array.isArray(rawTiles);
  const rawTilesLength = tilesArrayValid
    ? readSafeArrayLengthOrThrow(rawTiles)
    : 0;
  const canSnapshotTiles =
    tilesArrayValid && expectedTilesSafe && rawTilesLength === expectedTiles;
  const tiles: TileKind[] = canSnapshotTiles
    ? new Array<TileKind>(rawTilesLength)
    : [];
  if (canSnapshotTiles) {
    for (let i = 0; i < rawTilesLength; i++) {
      readState.index = i;
      tiles[i] = rawTiles[i] as TileKind;
    }
    readState.index = -1;
  }
  readState.context = 'floor.visible';
  const visibleArrayValid = Array.isArray(rawVisible);
  const rawVisibleLength = visibleArrayValid
    ? readSafeArrayLengthOrThrow(rawVisible)
    : 0;
  const canSnapshotVisible =
    visibleArrayValid &&
    expectedTilesSafe &&
    tilesArrayValid &&
    rawTilesLength === expectedTiles &&
    rawVisibleLength === expectedTiles;
  const visible: unknown[] = canSnapshotVisible
    ? new Array<unknown>(rawVisibleLength)
    : [];
  if (canSnapshotVisible) {
    for (let i = 0; i < rawVisibleLength; i++) {
      readState.index = i;
      visible[i] = rawVisible[i];
    }
    readState.index = -1;
  }
  readState.context = 'floor.explored';
  const exploredArrayValid = Array.isArray(rawExplored);
  const rawExploredLength = exploredArrayValid
    ? readSafeArrayLengthOrThrow(rawExplored)
    : 0;
  const canSnapshotExplored =
    exploredArrayValid &&
    expectedTilesSafe &&
    tilesArrayValid &&
    rawTilesLength === expectedTiles &&
    rawExploredLength === expectedTiles;
  const explored: unknown[] = canSnapshotExplored
    ? new Array<unknown>(rawExploredLength)
    : [];
  if (canSnapshotExplored) {
    for (let i = 0; i < rawExploredLength; i++) {
      readState.index = i;
      explored[i] = rawExplored[i];
    }
    readState.index = -1;
  }
  readState.context = 'floor.playerPos';
  const playerPos: Point | null = isPlainObjectStrict(rawPlayerPos)
    ? Object.freeze({ x: rawPlayerPos.x, y: rawPlayerPos.y })
    : null;
  readState.context = 'floor.stairsPos';
  const stairsPos: Point | null = isPlainObjectStrict(rawStairsPos)
    ? Object.freeze({ x: rawStairsPos.x, y: rawStairsPos.y })
    : null;
  readState.context = 'floor.rooms';
  const roomsArrayValid = Array.isArray(rawRooms);
  const rawRoomsLength = roomsArrayValid
    ? readSafeArrayLengthOrThrow(rawRooms)
    : 0;
  const rooms: RoomSnapshot[] = [];
  const rawRoomSlots: Array<RoomSnapshot | string> = [];
  if (roomsArrayValid && rawRoomsLength <= MAX_VALIDATOR_COLLECTION_LEN) {
    for (let i = 0; i < rawRoomsLength; i++) {
      readState.index = i;
      const rawRoom: Room | undefined = rawRooms[i];
      if (rawRoom === undefined || !isPlainObjectStrict(rawRoom)) {
        rawRoomSlots.push(
          Array.isArray(rawRoom) ? '[array]' : formatValue(rawRoom),
        );
        continue;
      }
      const id: number = rawRoom.id;
      const x: number = rawRoom.x;
      const y: number = rawRoom.y;
      const roomWidth: number = rawRoom.width;
      const roomHeight: number = rawRoom.height;
      const kind: RoomKind = rawRoom.kind;
      const rawCenter: Point = rawRoom.center;
      const center: Point | null = isPlainObjectStrict(rawCenter)
        ? Object.freeze({ x: rawCenter.x, y: rawCenter.y })
        : null;
      const centerInvalidLabel: string | null =
        center === null
          ? Array.isArray(rawCenter)
            ? '[array]'
            : formatValue(rawCenter)
          : null;
      const snapshot: RoomSnapshot = Object.freeze({
        id,
        x,
        y,
        width: roomWidth,
        height: roomHeight,
        center,
        centerInvalidLabel,
        kind,
      });
      rawRoomSlots.push(snapshot);
      rooms.push(snapshot);
    }
    readState.index = -1;
  }
  readState.context = 'options';
  const allowEncountersInSpawn = options?.allowEncountersInSpawn === true;
  const allowPlayerOutsideSpawn = options?.allowPlayerOutsideSpawn === true;
  const allowBossOutsideStairs = options?.allowBossOutsideStairs === true;
  const allowSanctuaryInSpawn = options?.allowSanctuaryInSpawn === true;
  const requireBossHall = options?.requireBossHall === true;
  const allowTrapOnCriticalPath = options?.allowTrapOnCriticalPath === true;
  const requireTrapSafeVaultGuard =
    options?.requireTrapSafeVaultGuard ?? requireBossHall;
  readState.context = 'floor';

  // 1. Dimensions, floor metadata, and flat array length checks.
  if (!widthValid) {
    errors.push(`Invalid floor width: ${String(width)} (expected integer >= 1)`);
  }
  if (!heightValid) {
    errors.push(`Invalid floor height: ${String(height)} (expected integer >= 1)`);
  }
  if (dimsValid && !expectedTilesSafe) {
    errors.push(
      `Floor dimensions ${width}x${height} (${expectedTiles} tiles) exceed maximum supported grid size ${MAX_VALIDATOR_GRID_CELLS}`,
    );
  }
  const floorIndexValid = Number.isInteger(floorIndex) && floorIndex >= 1;
  if (!floorIndexValid) {
    errors.push(
      `Invalid floorIndex: ${formatValue(floorIndex)} (expected integer >= 1)`,
    );
  }
  const visionRadiusValid =
    Number.isInteger(visionRadius) && visionRadius >= 1;
  if (!visionRadiusValid) {
    errors.push(
      `Invalid visionRadius: ${formatValue(visionRadius)} (expected integer >= 1)`,
    );
  }

  if (!tilesArrayValid) {
    errors.push(
      `Invalid tiles: expected array (${formatValue(rawTiles)})`,
    );
  } else {
    if (rawTilesLength > MAX_VALIDATOR_GRID_CELLS) {
      errors.push(
        `Invalid tiles: array length (${rawTilesLength}) exceeds maximum ${MAX_VALIDATOR_GRID_CELLS}`,
      );
    }
    if (dimsValid && rawTilesLength !== expectedTiles) {
      errors.push(
        `tiles.length (${rawTilesLength}) does not match width * height (${expectedTiles})`,
      );
    }
  }
  if (!visibleArrayValid) {
    errors.push(
      `Invalid visible: expected array (${formatValue(rawVisible)})`,
    );
  } else {
    if (rawVisibleLength > MAX_VALIDATOR_GRID_CELLS) {
      errors.push(
        `Invalid visible: array length (${rawVisibleLength}) exceeds maximum ${MAX_VALIDATOR_GRID_CELLS}`,
      );
    }
    if (tilesArrayValid) {
      if (rawVisibleLength !== rawTilesLength) {
        errors.push(
          `visible.length (${rawVisibleLength}) does not match tiles.length (${rawTilesLength})`,
        );
      }
    } else if (dimsValid && rawVisibleLength !== expectedTiles) {
      errors.push(
        `visible.length (${rawVisibleLength}) does not match width * height (${expectedTiles})`,
      );
    }
  }
  if (!exploredArrayValid) {
    errors.push(
      `Invalid explored: expected array (${formatValue(rawExplored)})`,
    );
  } else {
    if (rawExploredLength > MAX_VALIDATOR_GRID_CELLS) {
      errors.push(
        `Invalid explored: array length (${rawExploredLength}) exceeds maximum ${MAX_VALIDATOR_GRID_CELLS}`,
      );
    }
    if (tilesArrayValid) {
      if (rawExploredLength !== rawTilesLength) {
        errors.push(
          `explored.length (${rawExploredLength}) does not match tiles.length (${rawTilesLength})`,
        );
      }
    } else if (dimsValid && rawExploredLength !== expectedTiles) {
      errors.push(
        `explored.length (${rawExploredLength}) does not match width * height (${expectedTiles})`,
      );
    }
  }

  const gridUsable =
    expectedTilesSafe && tilesArrayValid && rawTilesLength === expectedTiles;

  let walkableTiles = 0;
  let invalidTileCount = 0;
  let firstInvalidTileIdx = -1;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    if (!isValidTileKind(t)) {
      invalidTileCount++;
      if (firstInvalidTileIdx === -1) {
        firstInvalidTileIdx = i;
      }
    } else if (t !== 'wall') {
      walkableTiles++;
    }
  }
  if (invalidTileCount > 0) {
    errors.push(
      `Found ${invalidTileCount} invalid tile kind(s) (first at index ${firstInvalidTileIdx})`,
    );
  }

  // 2. Solid outer wall border.
  if (gridUsable) {
    let borderBreaches = 0;
    let firstBreachX = -1;
    let firstBreachY = -1;
    let firstBreachTile = '';

    const checkBorder = (x: number, y: number): void => {
      const t = tiles[y * width + x];
      if (t !== 'wall') {
        borderBreaches++;
        if (firstBreachX === -1) {
          firstBreachX = x;
          firstBreachY = y;
          firstBreachTile = formatValue(t);
        }
      }
    };

    for (let x = 0; x < width; x++) {
      checkBorder(x, 0);
      if (height > 1) {
        checkBorder(x, height - 1);
      }
    }
    for (let y = 1; y < height - 1; y++) {
      checkBorder(0, y);
      if (width > 1) {
        checkBorder(width - 1, y);
      }
    }

    if (borderBreaches > 0) {
      errors.push(
        `Outer wall border breached at ${borderBreaches} tile(s) (first at (${firstBreachX}, ${firstBreachY}) = "${firstBreachTile}")`,
      );
    }
  }

  // 3. Rooms structural and role checks.
  const roomKindCounts: Record<RoomKind, number> = {
    spawn: 0,
    normal: 0,
    shrine: 0,
    stairs: 0,
    vault: 0,
    altar: 0,
    elite: 0,
  };

  if (!roomsArrayValid) {
    errors.push(
      `Invalid rooms: expected array (${formatValue(rawRooms)})`,
    );
  } else if (rawRoomsLength > MAX_VALIDATOR_COLLECTION_LEN) {
    errors.push(
      `Invalid floor.rooms: array length (${rawRoomsLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
    );
  } else if (rawRoomsLength === 0) {
    errors.push('Floor has zero rooms');
  }

  const seenRoomIds = new Set<number>();
  const spawnRooms: RoomSnapshot[] = [];
  const shrineRooms: RoomSnapshot[] = [];
  const stairsRooms: RoomSnapshot[] = [];
  const vaultRooms: RoomSnapshot[] = [];
  const altarRooms: RoomSnapshot[] = [];
  const eliteRooms: RoomSnapshot[] = [];

  for (let i = 0; i < rawRoomSlots.length; i++) {
    const slot = rawRoomSlots[i];
    if (slot === undefined) continue;
    if (typeof slot === 'string') {
      errors.push(`Room at index ${i} is invalid (${slot})`);
      continue;
    }
    const room = slot;

    if (!Number.isInteger(room.id)) {
      errors.push(`Room at index ${i} has non-integer id: ${formatValue(room.id)}`);
    } else if (seenRoomIds.has(room.id)) {
      errors.push(`Duplicate room id: ${room.id}`);
    } else {
      seenRoomIds.add(room.id);
    }

    if (!isValidRoomKind(room.kind)) {
      errors.push(`Room #${formatValue(room.id)} has invalid kind "${formatValue(room.kind)}"`);
    } else {
      roomKindCounts[room.kind]++;
      if (room.kind === 'spawn') spawnRooms.push(room);
      if (room.kind === 'shrine') shrineRooms.push(room);
      if (room.kind === 'stairs') stairsRooms.push(room);
      if (room.kind === 'vault') vaultRooms.push(room);
      if (room.kind === 'altar') altarRooms.push(room);
      if (room.kind === 'elite') eliteRooms.push(room);
    }

    const roomGeomValid = isRoomGeometryValid(room);

    if (!roomGeomValid) {
      errors.push(
        `Room #${formatValue(room.id)} has invalid dimensions (${formatValue(room.x)}, ${formatValue(room.y)}, ${formatValue(room.width)}x${formatValue(room.height)})`,
      );
    } else if (dimsValid) {
      if (
        room.x < 1 ||
        room.y < 1 ||
        room.x + room.width > width - 1 ||
        room.y + room.height > height - 1
      ) {
        errors.push(
          `Room #${formatValue(room.id)} bounds [${room.x}..${room.x + room.width - 1}, ${room.y}..${room.y + room.height - 1}] violate outer wall border`,
        );
      }
    }

    if (room.center === null) {
      errors.push(
        `Room #${formatValue(room.id)} center is invalid (${room.centerInvalidLabel ?? 'null'})`,
      );
    } else if (!isPointInRoom(room.center, room)) {
      errors.push(
        `Room #${formatValue(room.id)} center (${formatValue(room.center.x)}, ${formatValue(room.center.y)}) lies outside room bounds`,
      );
    } else if (gridUsable) {
      if (!isPointInBounds(room.center, width, height)) {
        errors.push(
          `Room #${formatValue(room.id)} center (${formatValue(room.center.x)}, ${formatValue(room.center.y)}) is out of floor bounds`,
        );
      } else if (!isWalkableTile(tiles[room.center.y * width + room.center.x])) {
        errors.push(
          `Room #${formatValue(room.id)} center (${room.center.x}, ${room.center.y}) is not walkable`,
        );
      }
    }
  }

  const hasRoomOverlap = checkRoomOverlaps(rooms, errors);
  const tileRoomInfo =
    gridUsable && !hasRoomOverlap && rooms.length > 0
      ? buildTileRoomIndex(width, height, rooms)
      : null;
  const tileRoomIndex = tileRoomInfo !== null ? tileRoomInfo.tileRoomIndex : null;
  const hasOutOfBoundsValidRoom =
    tileRoomInfo !== null ? tileRoomInfo.hasOutOfBoundsValidRoom : false;

  const roomToKindLocalIdx = new Int32Array(rooms.length);
  roomToKindLocalIdx.fill(-1);
  const eliteRoomGlobalIndices = new Int32Array(eliteRooms.length);
  {
    let spawnLocal = 0;
    let shrineLocal = 0;
    let stairsLocal = 0;
    let vaultLocal = 0;
    let altarLocal = 0;
    let eliteLocal = 0;
    for (let ri = 0; ri < rooms.length; ri++) {
      const rm = rooms[ri];
      if (rm === undefined) continue;
      if (rm.kind === 'spawn') roomToKindLocalIdx[ri] = spawnLocal++;
      else if (rm.kind === 'shrine') roomToKindLocalIdx[ri] = shrineLocal++;
      else if (rm.kind === 'stairs') roomToKindLocalIdx[ri] = stairsLocal++;
      else if (rm.kind === 'vault') roomToKindLocalIdx[ri] = vaultLocal++;
      else if (rm.kind === 'altar') roomToKindLocalIdx[ri] = altarLocal++;
      else if (rm.kind === 'elite') {
        eliteRoomGlobalIndices[eliteLocal] = ri;
        roomToKindLocalIdx[ri] = eliteLocal++;
      }
    }
  }

  // O(1) when disjoint & in-bounds (or <= 1 target room), else O((R + P) log R) via sweep-line AVL interval tree.
  const findPointsContainingKindRoom = (
    targetKind: RoomKind,
    kindRooms: readonly RoomSnapshot[],
    points: readonly Point[],
  ): Int32Array => {
    const res = new Int32Array(points.length);
    res.fill(-1);
    if (kindRooms.length === 0 || points.length === 0) {
      return res;
    }
    if (kindRooms.length === 1) {
      const single = kindRooms[0];
      if (single !== undefined && isRoomGeometryValid(single)) {
        for (let i = 0; i < points.length; i++) {
          const p = points[i];
          if (p !== undefined && isPointInRoom(p, single)) {
            res[i] = 0;
          }
        }
      }
      return res;
    }
    if (tileRoomIndex !== null) {
      let oobIndices: number[] | null = null;
      let oobPoints: Point[] | null = null;
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (p === undefined || !Number.isInteger(p.x) || !Number.isInteger(p.y)) {
          continue;
        }
        if (p.x >= 0 && p.x < width && p.y >= 0 && p.y < height) {
          const rIdx = tileRoomIndex[p.y * width + p.x] ?? -1;
          if (rIdx >= 0 && rooms[rIdx]?.kind === targetKind) {
            res[i] = roomToKindLocalIdx[rIdx] ?? -1;
          }
        } else if (hasOutOfBoundsValidRoom) {
          if (oobIndices === null) {
            oobIndices = [];
            oobPoints = [];
          }
          oobIndices.push(i);
          oobPoints?.push(p);
        }
      }
      if (oobIndices !== null && oobPoints !== null) {
        const oobMatched = findFirstContainingRoomBatch(kindRooms, oobPoints);
        for (let k = 0; k < oobIndices.length; k++) {
          const origIdx = oobIndices[k] ?? 0;
          res[origIdx] = oobMatched[k] ?? -1;
        }
      }
      return res;
    }
    return findFirstContainingRoomBatch(kindRooms, points);
  };

  // O(P) when disjoint & in-bounds (or <= 1 target room), else O((R + P) log(R + P)) via Fenwick BIT sweep.
  const findKindRoomsWithAnyPoint = (
    targetKind: RoomKind,
    kindRooms: readonly RoomSnapshot[],
    points: readonly Point[],
  ): Uint8Array => {
    const res = new Uint8Array(kindRooms.length);
    if (kindRooms.length === 0 || points.length === 0) {
      return res;
    }
    if (kindRooms.length === 1) {
      const single = kindRooms[0];
      if (single !== undefined && isRoomGeometryValid(single)) {
        for (let i = 0; i < points.length; i++) {
          const p = points[i];
          if (p !== undefined && isPointInRoom(p, single)) {
            res[0] = 1;
            break;
          }
        }
      }
      return res;
    }
    if (tileRoomIndex !== null) {
      let oobPoints: Point[] | null = null;
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (p === undefined || !Number.isInteger(p.x) || !Number.isInteger(p.y)) {
          continue;
        }
        if (p.x >= 0 && p.x < width && p.y >= 0 && p.y < height) {
          const rIdx = tileRoomIndex[p.y * width + p.x] ?? -1;
          if (rIdx >= 0 && rooms[rIdx]?.kind === targetKind) {
            const localIdx = roomToKindLocalIdx[rIdx] ?? -1;
            if (localIdx >= 0) {
              res[localIdx] = 1;
            }
          }
        } else if (hasOutOfBoundsValidRoom) {
          if (oobPoints === null) {
            oobPoints = [];
          }
          oobPoints.push(p);
        }
      }
      if (oobPoints !== null) {
        const oobRooms = markRoomsContainingAnyPoint(kindRooms, oobPoints);
        for (let ri = 0; ri < kindRooms.length; ri++) {
          if (oobRooms[ri] === 1) {
            res[ri] = 1;
          }
        }
      }
      return res;
    }
    return markRoomsContainingAnyPoint(kindRooms, points);
  };

  // Inline O(1) check for entity-in-spawnRooms / entity-in-stairsRooms; returns `null` only when
  // overlapping multiple spawn/stairs rooms require deferred O((R + P) log R) batch resolution.
  const checkPointInKindRoomsInline = (
    pos: Point,
    targetKind: RoomKind,
    kindRooms: readonly RoomSnapshot[],
  ): boolean | null => {
    if (kindRooms.length === 0) {
      return false;
    }
    if (kindRooms.length === 1) {
      const single = kindRooms[0];
      return single !== undefined && isRoomGeometryValid(single) && isPointInRoom(pos, single);
    }
    if (tileRoomIndex !== null) {
      if (isPointInBounds(pos, width, height)) {
        const rIdx = tileRoomIndex[pos.y * width + pos.x] ?? -1;
        return rIdx >= 0 && rooms[rIdx]?.kind === targetKind;
      }
      return hasOutOfBoundsValidRoom ? null : false;
    }
    return null;
  };

  if (rooms.length > 0) {
    if (spawnRooms.length !== 1) {
      errors.push(`Expected exactly 1 spawn room, found ${spawnRooms.length}`);
    }
    if (rooms.length >= 2) {
      if (stairsRooms.length !== 1) {
        errors.push(`Expected exactly 1 stairs room, found ${stairsRooms.length}`);
      } else if (
        spawnRooms.length === 1 &&
        spawnRooms[0] !== undefined &&
        stairsRooms[0] !== undefined &&
        spawnRooms[0].id === stairsRooms[0].id
      ) {
        errors.push('Spawn room and stairs room must be distinct');
      }
    }
  }

  // 4. Player and stairs tile checks (including global stairs_down uniqueness and room containment).
  const playerInBounds =
    gridUsable && playerPos !== null && isPointInBounds(playerPos, width, height);
  const stairsInBounds =
    gridUsable && stairsPos !== null && isPointInBounds(stairsPos, width, height);

  if (playerPos === null) {
    errors.push(
      `playerPos is invalid (${Array.isArray(rawPlayerPos) ? '[array]' : formatValue(rawPlayerPos)})`,
    );
  }
  if (stairsPos === null) {
    errors.push(
      `stairsPos is invalid (${Array.isArray(rawStairsPos) ? '[array]' : formatValue(rawStairsPos)})`,
    );
  }

  if (gridUsable) {
    if (playerPos !== null) {
      if (!playerInBounds) {
        errors.push(
          `playerPos (${formatValue(playerPos.x)}, ${formatValue(playerPos.y)}) is out of bounds`,
        );
      } else if (!isWalkableTile(tiles[playerPos.y * width + playerPos.x])) {
        errors.push(
          `playerPos (${playerPos.x}, ${playerPos.y}) is not on a walkable tile`,
        );
      }
    }

    if (stairsPos !== null) {
      if (!stairsInBounds) {
        errors.push(
          `stairsPos (${formatValue(stairsPos.x)}, ${formatValue(stairsPos.y)}) is out of bounds`,
        );
      } else {
        const stairsTile = tiles[stairsPos.y * width + stairsPos.x];
        if (stairsTile !== 'stairs_down') {
          errors.push(
            `stairsPos (${stairsPos.x}, ${stairsPos.y}) tile is "${formatValue(stairsTile)}", expected "stairs_down"`,
          );
        }
      }
    }

    const stairsPosIdx =
      stairsInBounds && stairsPos !== null
        ? stairsPos.y * width + stairsPos.x
        : -1;
    let stairsTileCount = 0;
    let firstExtraStairsIdx = -1;
    for (let i = 0; i < expectedTiles; i++) {
      if (tiles[i] === 'stairs_down') {
        stairsTileCount++;
        if (i !== stairsPosIdx && firstExtraStairsIdx === -1) {
          firstExtraStairsIdx = i;
        }
      }
    }
    if (stairsTileCount !== 1) {
      if (stairsTileCount > 1 && firstExtraStairsIdx >= 0) {
        const ex = firstExtraStairsIdx % width;
        const ey = Math.trunc(firstExtraStairsIdx / width);
        errors.push(
          `Expected exactly 1 "stairs_down" tile, found ${stairsTileCount} (extra at (${ex}, ${ey}))`,
        );
      } else {
        errors.push(
          `Expected exactly 1 "stairs_down" tile, found ${stairsTileCount}`,
        );
      }
    }

    const uniqueSpawnRoom = spawnRooms.length === 1 ? spawnRooms[0] : undefined;
    if (
      uniqueSpawnRoom !== undefined &&
      isRoomGeometryValid(uniqueSpawnRoom) &&
      !allowPlayerOutsideSpawn &&
      playerInBounds &&
      playerPos !== null &&
      !isPointInRoom(playerPos, uniqueSpawnRoom)
    ) {
      errors.push(
        `playerPos (${playerPos.x}, ${playerPos.y}) is outside spawn room #${formatValue(uniqueSpawnRoom.id)}`,
      );
    }

    if (rooms.length >= 2) {
      const uniqueStairsRoom = stairsRooms.length === 1 ? stairsRooms[0] : undefined;
      if (
        uniqueStairsRoom !== undefined &&
        isRoomGeometryValid(uniqueStairsRoom) &&
        stairsInBounds &&
        stairsPos !== null &&
        !isPointInRoom(stairsPos, uniqueStairsRoom)
      ) {
        errors.push(
          `stairsPos (${stairsPos.x}, ${stairsPos.y}) is outside stairs room #${formatValue(uniqueStairsRoom.id)}`,
        );
      }
    }
  }

  // Snapshot `floor.secretRooms` ONCE before Step 5 so both Step 5 (unrevealed
  // secret-chamber pocket exemption) and Step 6 (secret-room schema,
  // connectivity, occupancy, trap bypass, and Vault obstacle mask) evaluate the
  // exact same immutable snapshot (zero TOCTOU drift).
  readState.context = 'floor.secretRooms';
  const rawSecretRooms = floor.secretRooms;
  let secretRoomSnapshots: Array<SecretRoomSnapshot | null> | null = null;
  if (Array.isArray(rawSecretRooms)) {
    const rawSecretRoomLength = readSafeArrayLengthOrThrow(rawSecretRooms);
    if (rawSecretRoomLength > MAX_VALIDATOR_COLLECTION_LEN) {
      errors.push(
        `Invalid floor.secretRooms: array length (${rawSecretRoomLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
      );
      secretRoomSnapshots = [];
    } else {
      secretRoomSnapshots = new Array<SecretRoomSnapshot | null>(
        rawSecretRoomLength,
      );
      let totalChamberTiles = 0;
      for (let si = 0; si < rawSecretRoomLength; si++) {
        readState.index = si;
        const rawSr: SecretRoomNode | undefined = rawSecretRooms[si];
        if (rawSr === undefined || !isPlainObjectStrict(rawSr)) {
          secretRoomSnapshots[si] = null;
          continue;
        }
        const id: string = rawSr.id;
        const kind: SecretRoomKind = rawSr.kind;
        const revealed: boolean = rawSr.revealed;
        const claimed: boolean = rawSr.claimed;

        const rawCwPos: Point = rawSr.crackedWallPos;
        const crackedWallPos: Point | null = isPlainObjectStrict(rawCwPos)
          ? { x: rawCwPos.x, y: rawCwPos.y }
          : null;

        const rawPos: Point = rawSr.pos;
        const pos: Point | null = isPlainObjectStrict(rawPos)
          ? { x: rawPos.x, y: rawPos.y }
          : null;

        const rawChamberTiles: readonly Point[] = rawSr.chamberTiles;
        let chamberTiles: Array<Point | null> | null = null;
        let chamberTilesOverCap = false;
        if (Array.isArray(rawChamberTiles)) {
          const rawChamberLength = readSafeArrayLengthOrThrow(rawChamberTiles);
          if (rawChamberLength > MAX_VALIDATOR_COLLECTION_LEN) {
            chamberTilesOverCap = true;
            errors.push(
              `Invalid floor.secretRooms[${si}].chamberTiles: array length (${rawChamberLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
            );
          } else if (
            totalChamberTiles + rawChamberLength >
            MAX_VALIDATOR_COLLECTION_LEN
          ) {
            chamberTilesOverCap = true;
            errors.push(
              `Invalid floor.secretRooms[${si}].chamberTiles: cumulative chamberTiles total (${totalChamberTiles + rawChamberLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
            );
          } else {
            totalChamberTiles += rawChamberLength;
            chamberTiles = new Array<Point | null>(rawChamberLength);
            for (let ci = 0; ci < rawChamberLength; ci++) {
              const rawCt: Point | undefined = rawChamberTiles[ci];
              chamberTiles[ci] =
                rawCt !== undefined && isPlainObjectStrict(rawCt)
                  ? { x: rawCt.x, y: rawCt.y }
                  : null;
            }
          }
        }

        secretRoomSnapshots[si] = {
          id,
          kind,
          revealed,
          claimed,
          crackedWallPos,
          pos,
          chamberTiles,
          ...(chamberTilesOverCap ? { chamberTilesOverCap: true } : {}),
        };
      }
      readState.index = -1;
    }
  }
  readState.context = 'floor';

  // 5. Single-pass BFS reachability from playerPos (including full walkable connectivity).
  const dist = gridUsable
    ? computeBfsDistances(width, height, tiles, playerPos)
    : new Int32Array(0);
  const stairsDistance =
    gridUsable && stairsInBounds && stairsPos !== null
      ? (dist[stairsPos.y * width + stairsPos.x] ?? -1)
      : -1;

  if (gridUsable && stairsInBounds && stairsPos !== null && stairsDistance < 0) {
    errors.push(
      `stairsPos (${stairsPos.x}, ${stairsPos.y}) is unreachable from playerPos`,
    );
  }

  if (gridUsable) {
    // Exempt interior `'floor'` tiles belonging to unrevealed secret rooms from
    // the generic unreachable-walkable-pocket error; Step 6 enforces full
    // isolation, connectivity, room non-overlap, and cracked-wall invariants.
    let unrevealedSecretChamberMask: Uint8Array | null = null;
    if (secretRoomSnapshots !== null && secretRoomSnapshots.length > 0) {
      if (tileRoomIndex !== null) {
        for (const sr of secretRoomSnapshots) {
          if (sr === null || sr.revealed !== false || sr.chamberTiles === null) {
            continue;
          }
          for (const ct of sr.chamberTiles) {
            if (ct === null || !isInteriorPointInBounds(ct, width, height)) {
              continue;
            }
            const tIdx = ct.y * width + ct.x;
            if (tiles[tIdx] !== 'floor' || (dist[tIdx] ?? -1) >= 0) {
              continue;
            }
            if ((tileRoomIndex[tIdx] ?? -1) >= 0) {
              continue;
            }
            if (unrevealedSecretChamberMask === null) {
              unrevealedSecretChamberMask = new Uint8Array(expectedTiles);
            }
            unrevealedSecretChamberMask[tIdx] = 1;
          }
        }
      } else {
        const candidatePts: Point[] = [];
        const candidateTileIndices: number[] = [];
        for (const sr of secretRoomSnapshots) {
          if (sr === null || sr.revealed !== false || sr.chamberTiles === null) {
            continue;
          }
          for (const ct of sr.chamberTiles) {
            if (ct === null || !isInteriorPointInBounds(ct, width, height)) {
              continue;
            }
            const tIdx = ct.y * width + ct.x;
            if (tiles[tIdx] !== 'floor' || (dist[tIdx] ?? -1) >= 0) {
              continue;
            }
            candidatePts.push(ct);
            candidateTileIndices.push(tIdx);
          }
        }
        if (candidatePts.length > 0) {
          const matchedRooms = findFirstContainingRoomBatch(rooms, candidatePts);
          for (let ci = 0; ci < candidatePts.length; ci++) {
            if ((matchedRooms[ci] ?? -1) === -1) {
              const tIdx = candidateTileIndices[ci] ?? -1;
              if (tIdx >= 0) {
                if (unrevealedSecretChamberMask === null) {
                  unrevealedSecretChamberMask = new Uint8Array(expectedTiles);
                }
                unrevealedSecretChamberMask[tIdx] = 1;
              }
            }
          }
        }
      }
    }

    let unreachableCount = 0;
    let firstUnreachableIdx = -1;
    for (let i = 0; i < expectedTiles; i++) {
      if (!isWalkableTile(tiles[i])) {
        continue;
      }
      if ((dist[i] ?? -1) >= 0) {
        continue;
      }
      if (
        unrevealedSecretChamberMask !== null &&
        unrevealedSecretChamberMask[i] === 1
      ) {
        continue;
      }
      unreachableCount++;
      if (firstUnreachableIdx === -1) {
        firstUnreachableIdx = i;
      }
    }
    if (unreachableCount > 0) {
      const fx = firstUnreachableIdx >= 0 ? firstUnreachableIdx % width : -1;
      const fy = firstUnreachableIdx >= 0 ? Math.trunc(firstUnreachableIdx / width) : -1;
      errors.push(
        `Unreachable walkable pocket: ${unreachableCount} walkable tile(s) cannot be reached from playerPos (first at (${fx}, ${fy}))`,
      );
    }

    for (const room of rooms) {
      if (
        room.center !== null &&
        isPointInBounds(room.center, width, height) &&
        isWalkableTile(tiles[room.center.y * width + room.center.x]) &&
        (dist[room.center.y * width + room.center.x] ?? -1) < 0
      ) {
        errors.push(
          `Room #${formatValue(room.id)} (${formatValue(room.kind)}) center (${room.center.x}, ${room.center.y}) is unreachable from playerPos`,
        );
      }
    }
  }

  // 6. Zero entity overlap, unique IDs, walkability, and reachability.
  // Static POIs (stairs, shrines, sanctuaries, vaults, altars, elite trials,
  // and traps) and unresolved encounters are tracked in separate slots
  // independently of `playerPos` so:
  // - Static-vs-static collisions (active OR spent) are never masked in either
  //   fresh or mid-run mode.
  // - Fresh-floor validation (`allowPlayerOutsideSpawn: false`) rejects any
  //   overlap among player, unresolved encounters, and static POIs/traps
  //   (active OR spent).
  // - Mid-run validation (`allowPlayerOutsideSpawn: true`) permits stepping
  //   onto static POIs/traps by the player, permits stepping onto a validly
  //   disengaged idle non-boss encounter (`disengageGraceSteps` in
  //   `1..MAX_DISENGAGE_GRACE_STEPS`, matching `movePlayer` pass-through), and
  //   permits unresolved encounters to cross spent traps
  //   (`triggered === true || disarmed === true`) and spent static POIs
  //   (`claimed`/`used`/`opened`/`resolved === true`), while still rejecting
  //   non-disengaged/boss encounters overlapping `playerPos`, any two unresolved
  //   encounters sharing a tile, or any unresolved encounter overlapping
  //   `stairsPos`, any active static POI, or any active trap.
  const staticOccupiedBy = gridUsable
    ? new Array<string | undefined>(expectedTiles)
    : null;
  const activeStaticOccupiedBy = gridUsable
    ? new Array<string | undefined>(expectedTiles)
    : null;
  const encounterOccupiedBy = gridUsable
    ? new Array<string | undefined>(expectedTiles)
    : null;
  const playerIdx =
    playerInBounds && playerPos !== null
      ? playerPos.y * width + playerPos.x
      : -1;

  const recordStaticOccupancy = (
    label: string,
    pos: Point,
    idx: number,
    isActive: boolean,
  ): void => {
    if (
      staticOccupiedBy === null ||
      activeStaticOccupiedBy === null ||
      encounterOccupiedBy === null
    ) {
      return;
    }
    const prevStatic = staticOccupiedBy[idx];
    if (prevStatic !== undefined) {
      errors.push(
        `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with ${prevStatic}`,
      );
    } else {
      staticOccupiedBy[idx] = label;
    }
    if (isActive && activeStaticOccupiedBy[idx] === undefined) {
      activeStaticOccupiedBy[idx] = label;
    }
    const prevEnc = encounterOccupiedBy[idx];
    if (prevEnc !== undefined && (!allowPlayerOutsideSpawn || isActive)) {
      errors.push(
        `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with ${prevEnc}`,
      );
    }
    if (!allowPlayerOutsideSpawn && idx === playerIdx) {
      errors.push(
        `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with player`,
      );
    }
  };

  const recordEncounterOccupancy = (
    label: string,
    pos: Point,
    idx: number,
    allowPlayerOverlap = false,
  ): void => {
    if (
      staticOccupiedBy === null ||
      activeStaticOccupiedBy === null ||
      encounterOccupiedBy === null
    ) {
      return;
    }
    const prevEnc = encounterOccupiedBy[idx];
    if (prevEnc !== undefined) {
      errors.push(
        `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with ${prevEnc}`,
      );
    } else {
      encounterOccupiedBy[idx] = label;
    }
    const conflictingStatic = allowPlayerOutsideSpawn
      ? activeStaticOccupiedBy[idx]
      : staticOccupiedBy[idx];
    if (conflictingStatic !== undefined) {
      errors.push(
        `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with ${conflictingStatic}`,
      );
    }
    if (idx === playerIdx && !allowPlayerOverlap) {
      errors.push(
        `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with player`,
      );
    }
  };

  if (gridUsable && stairsInBounds && stairsPos !== null) {
    recordStaticOccupancy(
      'stairs',
      stairsPos,
      stairsPos.y * width + stairsPos.x,
      true,
    );
  }

  const checkEntityPosition = (
    label: string,
    pos: Point,
    enforceOverlap: boolean,
    kind: 'static' | 'encounter',
    isActive: boolean,
    allowEncounterPlayerOverlap = false,
  ): void => {
    if (!gridUsable) return;
    if (!isPointInBounds(pos, width, height)) {
      errors.push(
        `${label} position (${formatValue(pos.x)}, ${formatValue(pos.y)}) is out of bounds`,
      );
      return;
    }
    const idx = pos.y * width + pos.x;
    if (!isWalkableTile(tiles[idx])) {
      errors.push(`${label} at (${pos.x}, ${pos.y}) is not on a walkable tile`);
    } else if ((dist[idx] ?? -1) < 0) {
      errors.push(`${label} at (${pos.x}, ${pos.y}) is unreachable from playerPos`);
    }
    if (enforceOverlap) {
      if (kind === 'encounter') {
        recordEncounterOccupancy(label, pos, idx, allowEncounterPlayerOverlap);
      } else {
        recordStaticOccupancy(label, pos, idx, isActive);
      }
    }
  };

  // Shrines
  const validShrineEntries: Array<{
    readonly pos: Point;
    readonly idLabel: string;
    readonly index: number;
    readonly isActiveObstacle: boolean;
  }> = [];
  let validShrineCount = 0;
  readState.context = 'floor.shrines';
  const rawShrines = floor.shrines;
  if (!Array.isArray(rawShrines)) {
    errors.push('floor.shrines must be an array');
  } else {
    const seenShrineIds = new Set<string>();
    const rawShrineLength = readSafeArrayLengthOrThrow(rawShrines);
    if (rawShrineLength > MAX_VALIDATOR_COLLECTION_LEN) {
      errors.push(
        `Invalid floor.shrines: array length (${rawShrineLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
      );
    } else {
      for (let si = 0; si < rawShrineLength; si++) {
      readState.index = si;
      const shrine: ShrineNode | undefined = rawShrines[si];
      if (shrine === undefined || !isPlainObjectStrict(shrine)) {
        errors.push(`Shrine at index ${si} is not a valid object`);
        continue;
      }
      validShrineCount++;
      const shrineId: string = shrine.id;
      const shrineIdLabel: string =
        typeof shrineId === 'string' && shrineId.trim().length > 0
          ? `"${shrineId}"`
          : `#${si}`;

      if (
        typeof shrineId !== 'string' ||
        shrineId.trim().length === 0 ||
        shrineId !== shrineId.trim()
      ) {
        errors.push(`Shrine ${shrineIdLabel} has empty or untrimmed id`);
      } else if (seenShrineIds.has(shrineId)) {
        errors.push(`Duplicate shrine id: "${shrineId}"`);
      } else {
        seenShrineIds.add(shrineId);
      }

      const claimed: boolean = shrine.claimed;
      if (typeof claimed !== 'boolean') {
        errors.push(
          `Shrine ${shrineIdLabel} has non-boolean claimed: ${formatValue(claimed)}`,
        );
      }

      const rawPos: Point = shrine.pos;
      if (!isPlainObjectStrict(rawPos)) {
        errors.push(`Shrine ${shrineIdLabel} has invalid pos`);
        continue;
      }
      const pos: Point = { x: rawPos.x, y: rawPos.y };

      validShrineEntries.push({
        pos,
        idLabel: shrineIdLabel,
        index: si,
        isActiveObstacle: typeof shrineId === 'string' && claimed === false,
      });
      checkEntityPosition(
        `shrine ${shrineIdLabel}`,
        pos,
        true,
        'static',
        claimed !== true,
      );
      }
      readState.index = -1;
    }
  }
  readState.context = 'floor';

  // Sanctuaries (optional)
  const uniqueSpawnRoomForEntities = spawnRooms.length === 1 ? spawnRooms[0] : undefined;
  const uniqueStairsRoomForEntities = stairsRooms.length === 1 ? stairsRooms[0] : undefined;
  const validSanctuaryEntries: Array<{
    readonly pos: Point;
    readonly idLabel: string;
    readonly index: number;
    readonly isActiveObstacle: boolean;
  }> = [];
  let validSanctuaryCount = 0;
  readState.context = 'floor.sanctuaries';
  const rawSanctuaries = floor.sanctuaries;
  if (rawSanctuaries !== undefined) {
    if (!Array.isArray(rawSanctuaries)) {
      errors.push('floor.sanctuaries must be an array when defined');
    } else {
      const seenSanctuaryIds = new Set<string>();
      const rawSanctuaryLength = readSafeArrayLengthOrThrow(rawSanctuaries);
      if (rawSanctuaryLength > MAX_VALIDATOR_COLLECTION_LEN) {
        errors.push(
          `Invalid floor.sanctuaries: array length (${rawSanctuaryLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
        );
      } else {
        for (let sani = 0; sani < rawSanctuaryLength; sani++) {
        readState.index = sani;
        const sanctuary: SanctuaryNode | undefined = rawSanctuaries[sani];
        if (sanctuary === undefined || !isPlainObjectStrict(sanctuary)) {
          errors.push(`Sanctuary at index ${sani} is not a valid object`);
          continue;
        }
        validSanctuaryCount++;
        const sanctuaryId: string = sanctuary.id;
        const sanctuaryIdLabel: string =
          typeof sanctuaryId === 'string' && sanctuaryId.trim().length > 0
            ? `"${sanctuaryId}"`
            : `#${sani}`;

        if (
          typeof sanctuaryId !== 'string' ||
          sanctuaryId.trim().length === 0 ||
          sanctuaryId !== sanctuaryId.trim()
        ) {
          errors.push(`Sanctuary ${sanctuaryIdLabel} has empty or untrimmed id`);
        } else if (seenSanctuaryIds.has(sanctuaryId)) {
          errors.push(`Duplicate sanctuary id: "${sanctuaryId}"`);
        } else {
          seenSanctuaryIds.add(sanctuaryId);
        }

        const used: boolean = sanctuary.used;
        if (typeof used !== 'boolean') {
          errors.push(
            `Sanctuary ${sanctuaryIdLabel} has non-boolean used: ${formatValue(used)}`,
          );
        }

        const rawPos: Point = sanctuary.pos;
        if (!isPlainObjectStrict(rawPos)) {
          errors.push(`Sanctuary ${sanctuaryIdLabel} has invalid pos`);
          continue;
        }
        const pos: Point = { x: rawPos.x, y: rawPos.y };

        validSanctuaryEntries.push({
          pos,
          idLabel: sanctuaryIdLabel,
          index: sani,
          isActiveObstacle: typeof sanctuaryId === 'string' && used === false,
        });

        if (
          !allowSanctuaryInSpawn &&
          rooms.length >= 2 &&
          uniqueSpawnRoomForEntities !== undefined &&
          isRoomGeometryValid(uniqueSpawnRoomForEntities) &&
          isPointInRoom(pos, uniqueSpawnRoomForEntities)
        ) {
          errors.push(
            `Sanctuary ${sanctuaryIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the spawn room`,
          );
        }
        if (rooms.length >= 2) {
          const inStairsInline = checkPointInKindRoomsInline(
            pos,
            'stairs',
            stairsRooms,
          );
          if (inStairsInline === true) {
            errors.push(
              `Sanctuary ${sanctuaryIdLabel} at (${formatValue(pos.x)}, ${formatValue(pos.y)}) cannot be placed inside the stairs room`,
            );
          }
        }
        checkEntityPosition(
          `sanctuary ${sanctuaryIdLabel}`,
          pos,
          true,
          'static',
          used !== true,
        );
        }
        readState.index = -1;
        if (
          rooms.length >= 2 &&
          stairsRooms.length > 1 &&
          (tileRoomIndex === null || hasOutOfBoundsValidRoom) &&
          validSanctuaryEntries.length > 0
        ) {
          const deferredPts: Point[] = [];
          const deferredLabels: string[] = [];
          for (const entry of validSanctuaryEntries) {
            if (
              checkPointInKindRoomsInline(entry.pos, 'stairs', stairsRooms) ===
              null
            ) {
              deferredPts.push(entry.pos);
              deferredLabels.push(entry.idLabel);
            }
          }
          if (deferredPts.length > 0) {
            const matched = findFirstContainingRoomBatch(
              stairsRooms,
              deferredPts,
            );
            for (let k = 0; k < deferredPts.length; k++) {
              if ((matched[k] ?? -1) >= 0) {
                const pt = deferredPts[k];
                const lbl = deferredLabels[k] ?? '';
                if (pt !== undefined) {
                  errors.push(
                    `Sanctuary ${lbl} at (${formatValue(pt.x)}, ${formatValue(pt.y)}) cannot be placed inside the stairs room`,
                  );
                }
              }
            }
          }
        }
      }
    }
  }
  readState.context = 'floor';

  // Vaults (optional)
  const validVaultEntries: Array<{
    readonly pos: Point;
    readonly idLabel: string;
    readonly index: number;
    readonly opened: boolean;
    readonly alertRadius: number;
    readonly hasValidGuardMeta: boolean;
    readonly isActiveObstacle: boolean;
  }> = [];
  let validVaultCount = 0;
  readState.context = 'floor.vaults';
  const rawVaults = floor.vaults;
  if (rawVaults !== undefined) {
    if (!Array.isArray(rawVaults)) {
      errors.push('floor.vaults must be an array when defined');
    } else {
      const seenVaultIds = new Set<string>();
      const rawVaultLength = readSafeArrayLengthOrThrow(rawVaults);
      if (rawVaultLength > MAX_VALIDATOR_COLLECTION_LEN) {
        errors.push(
          `Invalid floor.vaults: array length (${rawVaultLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
        );
      } else {
        for (let vi = 0; vi < rawVaultLength; vi++) {
        readState.index = vi;
        const vault: VaultNode | undefined = rawVaults[vi];
        if (vault === undefined || !isPlainObjectStrict(vault)) {
          errors.push(`Vault at index ${vi} is not a valid object`);
          continue;
        }
        validVaultCount++;
        const vaultId: string = vault.id;
        const vaultIdLabel: string =
          typeof vaultId === 'string' && vaultId.trim().length > 0
            ? `"${vaultId}"`
            : `#${vi}`;

        if (
          typeof vaultId !== 'string' ||
          vaultId.trim().length === 0 ||
          vaultId !== vaultId.trim()
        ) {
          errors.push(`Vault ${vaultIdLabel} has empty or untrimmed id`);
        } else if (seenVaultIds.has(vaultId)) {
          errors.push(`Duplicate vault id: "${vaultId}"`);
        } else {
          seenVaultIds.add(vaultId);
        }

        const opened: boolean = vault.opened;
        const openedValid = typeof opened === 'boolean';
        if (!openedValid) {
          errors.push(
            `Vault ${vaultIdLabel} has non-boolean opened: ${formatValue(opened)}`,
          );
        }
        const alertRadius: number = vault.alertRadius;
        const alertRadiusValid = Number.isInteger(alertRadius) && alertRadius >= 0;
        if (!alertRadiusValid) {
          errors.push(
            `Vault ${vaultIdLabel} has invalid alertRadius: ${formatValue(alertRadius)}`,
          );
        }

        const rawPos: Point = vault.pos;
        if (!isPlainObjectStrict(rawPos)) {
          errors.push(`Vault ${vaultIdLabel} has invalid pos`);
          continue;
        }
        const pos: Point = { x: rawPos.x, y: rawPos.y };

        validVaultEntries.push({
          pos,
          idLabel: vaultIdLabel,
          index: vi,
          opened,
          alertRadius,
          hasValidGuardMeta: openedValid && alertRadiusValid,
          isActiveObstacle: typeof vaultId === 'string' && opened === false,
        });
        checkEntityPosition(
          `vault ${vaultIdLabel}`,
          pos,
          true,
          'static',
          opened !== true,
        );
        }
        readState.index = -1;
      }
    }
  }
  readState.context = 'floor';

  // Altars (optional)
  const validAltarEntries: Array<{
    readonly pos: Point;
    readonly used: boolean;
    readonly idLabel: string;
    readonly isActiveObstacle: boolean;
  }> = [];
  let validAltarCount = 0;
  readState.context = 'floor.altars';
  const rawAltars = floor.altars;
  if (rawAltars !== undefined) {
    if (!Array.isArray(rawAltars)) {
      errors.push('floor.altars must be an array when defined');
    } else {
      const seenAltarIds = new Set<string>();
      const rawAltarLength = readSafeArrayLengthOrThrow(rawAltars);

      if (rawAltarLength > MAX_VALIDATOR_COLLECTION_LEN) {
        errors.push(
          `Invalid floor.altars: array length (${rawAltarLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
        );
      } else {
        for (let ai = 0; ai < rawAltarLength; ai++) {
        readState.index = ai;
        const altar: AltarNode | undefined = rawAltars[ai];
        if (altar === undefined || !isPlainObjectStrict(altar)) {
          errors.push(`Altar at index ${ai} is not a valid object`);
          continue;
        }
        validAltarCount++;
        const altarId: string = altar.id;
        const altarIdLabel: string =
          typeof altarId === 'string' && altarId.trim().length > 0
            ? `"${altarId}"`
            : `#${ai}`;

        if (
          typeof altarId !== 'string' ||
          altarId.trim().length === 0 ||
          altarId !== altarId.trim()
        ) {
          errors.push(`Altar ${altarIdLabel} has empty or untrimmed id`);
        } else if (seenAltarIds.has(altarId)) {
          errors.push(`Duplicate altar id: "${altarId}"`);
        } else {
          seenAltarIds.add(altarId);
        }

        const kind: AltarKind = altar.kind;
        if (!isValidAltarKind(kind)) {
          errors.push(
            `Altar ${altarIdLabel} has invalid kind "${formatValue(kind)}"`,
          );
        }
        const used: boolean = altar.used;
        if (typeof used !== 'boolean') {
          errors.push(
            `Altar ${altarIdLabel} has non-boolean used: ${formatValue(used)}`,
          );
        }
        const hpCostPct: number = altar.hpCostPct;
        if (
          !Number.isInteger(hpCostPct) ||
          hpCostPct < 10 ||
          hpCostPct > 40
        ) {
          errors.push(
            `Altar ${altarIdLabel} has invalid hpCostPct: ${formatValue(hpCostPct)} (expected integer 10..40)`,
          );
        }

        const rawPos: Point = altar.pos;
        if (!isPlainObjectStrict(rawPos)) {
          errors.push(`Altar ${altarIdLabel} has invalid pos`);
          continue;
        }
        const pos: Point = { x: rawPos.x, y: rawPos.y };

        validAltarEntries.push({
          pos,
          used,
          idLabel: altarIdLabel,
          isActiveObstacle: typeof altarId === 'string' && used === false,
        });

        if (gridUsable) {
          if (!isPointInBounds(pos, width, height)) {
            errors.push(
              `altar ${altarIdLabel} position (${formatValue(pos.x)}, ${formatValue(pos.y)}) is out of bounds`,
            );
            continue;
          }

          const idx = pos.y * width + pos.x;
          const tile = tiles[idx];
          if (!isWalkableTile(tile)) {
            errors.push(
              `altar ${altarIdLabel} at (${pos.x}, ${pos.y}) is not on a walkable tile`,
            );
          } else {
            if (tile === 'stairs_down') {
              errors.push(
                `Altar ${altarIdLabel} at (${pos.x}, ${pos.y}) cannot be placed on a stairs_down tile`,
              );
            }
            if ((dist[idx] ?? -1) < 0) {
              errors.push(
                `altar ${altarIdLabel} at (${pos.x}, ${pos.y}) is unreachable from playerPos`,
              );
            }
          }

          if (rooms.length >= 2) {
            const inSpawnInline = checkPointInKindRoomsInline(
              pos,
              'spawn',
              spawnRooms,
            );
            if (inSpawnInline === true) {
              errors.push(
                `Altar ${altarIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the spawn room`,
              );
            }
            const inStairsInline = checkPointInKindRoomsInline(
              pos,
              'stairs',
              stairsRooms,
            );
            if (inStairsInline === true) {
              errors.push(
                `Altar ${altarIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the stairs room`,
              );
            }
          }

          recordStaticOccupancy(
            `altar ${altarIdLabel}`,
            pos,
            idx,
            used !== true,
          );
        }
        }
        readState.index = -1;
        if (gridUsable && rooms.length >= 2 && tileRoomIndex === null) {
          if (spawnRooms.length > 1 && validAltarEntries.length > 0) {
            const inBoundsAltars = validAltarEntries.filter((e) =>
              isPointInBounds(e.pos, width, height),
            );
            const matched = findFirstContainingRoomBatch(
              spawnRooms,
              inBoundsAltars.map((e) => e.pos),
            );
            for (let k = 0; k < inBoundsAltars.length; k++) {
              const entry = inBoundsAltars[k];
              if (entry !== undefined && (matched[k] ?? -1) >= 0) {
                errors.push(
                  `Altar ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the spawn room`,
                );
              }
            }
          }
          if (stairsRooms.length > 1 && validAltarEntries.length > 0) {
            const inBoundsAltars = validAltarEntries.filter((e) =>
              isPointInBounds(e.pos, width, height),
            );
            const matched = findFirstContainingRoomBatch(
              stairsRooms,
              inBoundsAltars.map((e) => e.pos),
            );
            for (let k = 0; k < inBoundsAltars.length; k++) {
              const entry = inBoundsAltars[k];
              if (entry !== undefined && (matched[k] ?? -1) >= 0) {
                errors.push(
                  `Altar ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the stairs room`,
                );
              }
            }
          }
        }
      }
    }
  }
  readState.context = 'floor';

  // Elite Trials (optional)
  const validEliteTrialEntries: Array<{
    readonly pos: Point;
    readonly resolved: boolean;
    readonly idLabel: string;
    readonly isActiveObstacle: boolean;
  }> = [];
  let validEliteTrialCount = 0;
  readState.context = 'floor.eliteTrials';
  const rawEliteTrials = floor.eliteTrials;
  if (rawEliteTrials !== undefined) {
    if (!Array.isArray(rawEliteTrials)) {
      errors.push('floor.eliteTrials must be an array when defined');
    } else {
      const seenEliteTrialIds = new Set<string>();
      const rawEliteTrialLength = readSafeArrayLengthOrThrow(rawEliteTrials);

      if (rawEliteTrialLength > MAX_VALIDATOR_COLLECTION_LEN) {
        errors.push(
          `Invalid floor.eliteTrials: array length (${rawEliteTrialLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
        );
      } else {
        for (let ei = 0; ei < rawEliteTrialLength; ei++) {
        readState.index = ei;
        const trial: EliteTrialNode | undefined = rawEliteTrials[ei];
        if (trial === undefined || !isPlainObjectStrict(trial)) {
          errors.push(`Elite trial at index ${ei} is not a valid object`);
          continue;
        }
        validEliteTrialCount++;
        const trialId: string = trial.id;
        const trialIdLabel: string =
          typeof trialId === 'string' && trialId.trim().length > 0
            ? `"${trialId}"`
            : `#${ei}`;

        if (
          typeof trialId !== 'string' ||
          trialId.trim().length === 0 ||
          trialId !== trialId.trim()
        ) {
          errors.push(`Elite trial ${trialIdLabel} has empty or untrimmed id`);
        } else if (seenEliteTrialIds.has(trialId)) {
          errors.push(`Duplicate elite trial id: "${trialId}"`);
        } else {
          seenEliteTrialIds.add(trialId);
        }

        const kind: EliteTrialKind = trial.kind;
        if (!isValidEliteTrialKind(kind)) {
          errors.push(
            `Elite trial ${trialIdLabel} has invalid kind "${formatValue(kind)}"`,
          );
        }
        const rewardKind: EliteTrialRewardKind = trial.rewardKind;
        if (!isValidEliteTrialRewardKind(rewardKind)) {
          errors.push(
            `Elite trial ${trialIdLabel} has invalid rewardKind "${formatValue(rewardKind)}"`,
          );
        }
        const resolved: boolean = trial.resolved;
        if (typeof resolved !== 'boolean') {
          errors.push(
            `Elite trial ${trialIdLabel} has non-boolean resolved: ${formatValue(resolved)}`,
          );
        }

        const rawPos: Point = trial.pos;
        if (!isPlainObjectStrict(rawPos)) {
          errors.push(`Elite trial ${trialIdLabel} has invalid pos`);
          continue;
        }
        const pos: Point = { x: rawPos.x, y: rawPos.y };

        validEliteTrialEntries.push({
          pos,
          resolved,
          idLabel: trialIdLabel,
          isActiveObstacle: typeof trialId === 'string' && resolved === false,
        });

        if (gridUsable) {
          if (!isPointInBounds(pos, width, height)) {
            errors.push(
              `elite trial ${trialIdLabel} position (${formatValue(pos.x)}, ${formatValue(pos.y)}) is out of bounds`,
            );
            continue;
          }

          const idx = pos.y * width + pos.x;
          const tile = tiles[idx];
          if (!isWalkableTile(tile)) {
            errors.push(
              `elite trial ${trialIdLabel} at (${pos.x}, ${pos.y}) is not on a walkable tile`,
            );
          } else {
            if (tile === 'stairs_down') {
              errors.push(
                `Elite trial ${trialIdLabel} at (${pos.x}, ${pos.y}) cannot be placed on a stairs_down tile`,
              );
            }
            if ((dist[idx] ?? -1) < 0) {
              errors.push(
                `elite trial ${trialIdLabel} at (${pos.x}, ${pos.y}) is unreachable from playerPos`,
              );
            }
          }

          if (rooms.length >= 2) {
            const inSpawnInline = checkPointInKindRoomsInline(
              pos,
              'spawn',
              spawnRooms,
            );
            if (inSpawnInline === true) {
              errors.push(
                `Elite trial ${trialIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the spawn room`,
              );
            }
            const inStairsInline = checkPointInKindRoomsInline(
              pos,
              'stairs',
              stairsRooms,
            );
            if (inStairsInline === true) {
              errors.push(
                `Elite trial ${trialIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the stairs room`,
              );
            }
          }

          recordStaticOccupancy(
            `elite trial ${trialIdLabel}`,
            pos,
            idx,
            resolved !== true,
          );
        }
        }
        readState.index = -1;
        if (gridUsable && rooms.length >= 2 && tileRoomIndex === null) {
          if (spawnRooms.length > 1 && validEliteTrialEntries.length > 0) {
            const inBoundsTrials = validEliteTrialEntries.filter((e) =>
              isPointInBounds(e.pos, width, height),
            );
            const matched = findFirstContainingRoomBatch(
              spawnRooms,
              inBoundsTrials.map((e) => e.pos),
            );
            for (let k = 0; k < inBoundsTrials.length; k++) {
              const entry = inBoundsTrials[k];
              if (entry !== undefined && (matched[k] ?? -1) >= 0) {
                errors.push(
                  `Elite trial ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the spawn room`,
                );
              }
            }
          }
          if (stairsRooms.length > 1 && validEliteTrialEntries.length > 0) {
            const inBoundsTrials = validEliteTrialEntries.filter((e) =>
              isPointInBounds(e.pos, width, height),
            );
            const matched = findFirstContainingRoomBatch(
              stairsRooms,
              inBoundsTrials.map((e) => e.pos),
            );
            for (let k = 0; k < inBoundsTrials.length; k++) {
              const entry = inBoundsTrials[k];
              if (entry !== undefined && (matched[k] ?? -1) >= 0) {
                errors.push(
                  `Elite trial ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the stairs room`,
                );
              }
            }
          }
        }
      }
    }
  }
  readState.context = 'floor';

  // Secret Rooms (optional) — evaluated from the single Step 5 snapshot.
  let validSecretRoomCount = 0;
  let secretChamberOwnerIdx: Int32Array | null = null;
  let secretCrackedWallOwnerIdx: Int32Array | null = null;
  let secretOwnerLabels: Array<string | undefined> = [];
  const parsedSecretRooms: Array<{
    readonly si: number;
    readonly idLabel: string;
    readonly hasStringId: boolean;
    readonly revealed: boolean | null;
    readonly claimed: boolean | null;
    readonly cwPos: Point | null;
    readonly cwIdx: number;
    readonly pos: Point | null;
    readonly posIdx: number;
    readonly chamberIndices: ReadonlySet<number>;
  }> = [];
  if (rawSecretRooms !== undefined) {
    if (secretRoomSnapshots === null) {
      errors.push('floor.secretRooms must be an array when defined');
    } else {
      const seenSecretRoomIds = new Set<string>();
      secretChamberOwnerIdx = gridUsable ? new Int32Array(expectedTiles) : null;
      if (secretChamberOwnerIdx !== null) {
        secretChamberOwnerIdx.fill(-1);
      }
      secretCrackedWallOwnerIdx = gridUsable ? new Int32Array(expectedTiles) : null;
      if (secretCrackedWallOwnerIdx !== null) {
        secretCrackedWallOwnerIdx.fill(-1);
      }
      secretOwnerLabels = new Array<string | undefined>(
        secretRoomSnapshots.length,
      );

      // When rooms overlap (`tileRoomIndex === null`), precompute a single
      // O((R + S + C) log R) point-in-room map for all secret crackedWallPos
      // and chamberTiles so Step 6 avoids both O((S + C) * R) scans and
      // unbounded O((S + C) * R) error explosions.
      let overlappingSecretTileRoomMap: Map<number, number> | null = null;
      if (gridUsable && tileRoomIndex === null && rooms.length > 0) {
        const uniquePts: Point[] = [];
        const uniqueTileIndices: number[] = [];
        const seenSecretTileIdx = new Set<number>();
        const addSecretPt = (pt: Point | null): void => {
          if (pt === null || !isInteriorPointInBounds(pt, width, height)) {
            return;
          }
          const idx = pt.y * width + pt.x;
          if (!seenSecretTileIdx.has(idx)) {
            seenSecretTileIdx.add(idx);
            uniquePts.push(pt);
            uniqueTileIndices.push(idx);
          }
        };
        for (const sr of secretRoomSnapshots) {
          if (sr === null) continue;
          addSecretPt(sr.crackedWallPos);
          if (sr.chamberTiles !== null) {
            for (const ct of sr.chamberTiles) {
              addSecretPt(ct);
            }
          }
        }
        if (uniquePts.length > 0) {
          const matched = findFirstContainingRoomBatch(rooms, uniquePts);
          overlappingSecretTileRoomMap = new Map<number, number>();
          for (let i = 0; i < uniquePts.length; i++) {
            const rIdx = matched[i] ?? -1;
            const tIdx = uniqueTileIndices[i] ?? -1;
            if (rIdx >= 0 && tIdx >= 0) {
              overlappingSecretTileRoomMap.set(tIdx, rIdx);
            }
          }
        }
      }

      for (let si = 0; si < secretRoomSnapshots.length; si++) {
        const sr: SecretRoomSnapshot | null | undefined = secretRoomSnapshots[si];
        if (sr === undefined || sr === null) {
          errors.push(`Secret room at index ${si} is not a valid object`);
          continue;
        }
        validSecretRoomCount++;
        const srId: string = sr.id;
        const srIdLabel: string =
          typeof srId === 'string' && srId.trim().length > 0
            ? `"${srId}"`
            : `#${si}`;
        const srOwnerLabel: string = `secret room ${srIdLabel}`;
        secretOwnerLabels[si] = srOwnerLabel;

        if (
          typeof srId !== 'string' ||
          srId.trim().length === 0 ||
          srId !== srId.trim()
        ) {
          errors.push(`Secret room ${srIdLabel} has empty or untrimmed id`);
        } else if (seenSecretRoomIds.has(srId)) {
          errors.push(`Duplicate secret room id: "${srId}"`);
        } else {
          seenSecretRoomIds.add(srId);
        }

        if (!isValidSecretRoomKind(sr.kind)) {
          errors.push(
            `Secret room ${srIdLabel} has invalid kind "${formatValue(sr.kind)}"`,
          );
        }
        if (typeof sr.revealed !== 'boolean') {
          errors.push(
            `Secret room ${srIdLabel} has non-boolean revealed: ${formatValue(sr.revealed)}`,
          );
        }
        if (typeof sr.claimed !== 'boolean') {
          errors.push(
            `Secret room ${srIdLabel} has non-boolean claimed: ${formatValue(sr.claimed)}`,
          );
        }
        if (sr.claimed === true && sr.revealed === false) {
          errors.push(
            `Secret room ${srIdLabel} cannot be claimed while unrevealed`,
          );
        }

        let cwIdx: number = -1;
        let validCwPos: Point | null = null;
        const cwPos: Point | null = sr.crackedWallPos;
        if (cwPos === null) {
          errors.push(`Secret room ${srIdLabel} has invalid crackedWallPos`);
        } else if (gridUsable) {
          if (!isPointInBounds(cwPos, width, height)) {
            errors.push(
              `Secret room ${srIdLabel} crackedWallPos (${formatValue(cwPos.x)}, ${formatValue(cwPos.y)}) is out of bounds`,
            );
          } else if (!isInteriorPointInBounds(cwPos, width, height)) {
            errors.push(
              `Secret room ${srIdLabel} crackedWallPos (${cwPos.x}, ${cwPos.y}) violates outer wall border`,
            );
          } else {
            cwIdx = cwPos.y * width + cwPos.x;
            validCwPos = cwPos;
            const cwTile: TileKind | undefined = tiles[cwIdx];
            if (sr.revealed === false) {
              if (cwTile !== 'wall') {
                errors.push(
                  `Secret room ${srIdLabel} crackedWallPos (${cwPos.x}, ${cwPos.y}) must be "wall" while unrevealed (found "${formatValue(cwTile)}")`,
                );
              }
            } else if (sr.revealed === true) {
              if (cwTile !== 'floor' && cwTile !== 'corridor') {
                errors.push(
                  `Secret room ${srIdLabel} crackedWallPos (${cwPos.x}, ${cwPos.y}) must be walkable "floor" or "corridor" while revealed (found "${formatValue(cwTile)}")`,
                );
              } else if ((dist[cwIdx] ?? -1) < 0) {
                errors.push(
                  `Secret room ${srIdLabel} crackedWallPos (${cwPos.x}, ${cwPos.y}) is unreachable from playerPos`,
                );
              }
            }
            const cwRoomIdx =
              tileRoomIndex !== null
                ? (tileRoomIndex[cwIdx] ?? -1)
                : (overlappingSecretTileRoomMap?.get(cwIdx) ?? -1);
            if (cwRoomIdx >= 0) {
              const room = rooms[cwRoomIdx];
              if (room !== undefined) {
                errors.push(
                  `Secret room ${srIdLabel} crackedWallPos (${cwPos.x}, ${cwPos.y}) overlaps room #${formatValue(room.id)}`,
                );
              }
            }
            recordStaticOccupancy(
              `${srOwnerLabel} cracked wall`,
              cwPos,
              cwIdx,
              sr.revealed !== true,
            );
            if (
              secretCrackedWallOwnerIdx !== null &&
              secretCrackedWallOwnerIdx[cwIdx] === -1
            ) {
              secretCrackedWallOwnerIdx[cwIdx] = si;
            }
          }
        }

        let posIdx: number = -1;
        let validPos: Point | null = null;
        const pos: Point | null = sr.pos;
        if (pos === null) {
          errors.push(`Secret room ${srIdLabel} has invalid pos`);
        } else if (gridUsable) {
          if (!isPointInBounds(pos, width, height)) {
            errors.push(
              `Secret room ${srIdLabel} pos (${formatValue(pos.x)}, ${formatValue(pos.y)}) is out of bounds`,
            );
          } else if (!isInteriorPointInBounds(pos, width, height)) {
            errors.push(
              `Secret room ${srIdLabel} pos (${pos.x}, ${pos.y}) violates outer wall border`,
            );
          } else {
            posIdx = pos.y * width + pos.x;
            validPos = pos;
            const posTile: TileKind | undefined = tiles[posIdx];
            if (posTile !== 'floor') {
              errors.push(
                `Secret room ${srIdLabel} pos (${pos.x}, ${pos.y}) must be on a "floor" tile (found "${formatValue(posTile)}")`,
              );
            } else if (sr.revealed === true && (dist[posIdx] ?? -1) < 0) {
              errors.push(
                `Secret room ${srIdLabel} pos (${pos.x}, ${pos.y}) is unreachable from playerPos`,
              );
            }
            recordStaticOccupancy(
              srOwnerLabel,
              pos,
              posIdx,
              sr.claimed !== true,
            );
          }
        }

        const chamberIdxSet = new Set<number>();
        const chamberTiles = sr.chamberTiles;
        if (sr.chamberTilesOverCap === true) {
          // Over-cap chamberTiles error already recorded during single-pass snapshot.
        } else if (chamberTiles === null || chamberTiles.length === 0) {
          errors.push(
            `Secret room ${srIdLabel} chamberTiles must be a non-empty array`,
          );
        } else {
          let posFoundInChamber = false;
          let leakedCount = 0;
          let firstLeaked: Point | null = null;
          let unreachableChamberCount = 0;
          let firstUnreachableChamber: Point | null = null;

          for (let ci = 0; ci < chamberTiles.length; ci++) {
            const ct: Point | null | undefined = chamberTiles[ci];
            if (ct === undefined || ct === null) {
              errors.push(
                `Secret room ${srIdLabel} chamberTiles[${ci}] is not a valid point`,
              );
              continue;
            }
            if (gridUsable) {
              if (!isPointInBounds(ct, width, height)) {
                errors.push(
                  `Secret room ${srIdLabel} chamber tile (${formatValue(ct.x)}, ${formatValue(ct.y)}) is out of bounds`,
                );
                continue;
              }
              if (!isInteriorPointInBounds(ct, width, height)) {
                errors.push(
                  `Secret room ${srIdLabel} chamber tile (${ct.x}, ${ct.y}) violates outer wall border`,
                );
                continue;
              }
              const tIdx: number = ct.y * width + ct.x;
              if (chamberIdxSet.has(tIdx)) {
                errors.push(
                  `Secret room ${srIdLabel} chamberTiles contains duplicate tile (${ct.x}, ${ct.y})`,
                );
                continue;
              }
              chamberIdxSet.add(tIdx);

              if (posIdx >= 0 && tIdx === posIdx) {
                posFoundInChamber = true;
              }
              if (cwIdx >= 0 && tIdx === cwIdx) {
                errors.push(
                  `Secret room ${srIdLabel} chamberTiles cannot overlap crackedWallPos (${ct.x}, ${ct.y})`,
                );
              }
              const tile: TileKind | undefined = tiles[tIdx];
              if (tile !== 'floor') {
                errors.push(
                  `Secret room ${srIdLabel} chamber tile (${ct.x}, ${ct.y}) is "${formatValue(tile)}", expected "floor"`,
                );
              }

              const ctRoomIdx =
                tileRoomIndex !== null
                  ? (tileRoomIndex[tIdx] ?? -1)
                  : (overlappingSecretTileRoomMap?.get(tIdx) ?? -1);
              if (ctRoomIdx >= 0) {
                const room = rooms[ctRoomIdx];
                if (room !== undefined) {
                  errors.push(
                    `Secret room ${srIdLabel} chamber tile (${ct.x}, ${ct.y}) overlaps room #${formatValue(room.id)}`,
                  );
                }
              }

              let prevOwnerSi: number = -1;
              let prevOwnerLabel: string | undefined;
              if (secretChamberOwnerIdx !== null) {
                prevOwnerSi = secretChamberOwnerIdx[tIdx] ?? -1;
                if (prevOwnerSi !== -1) {
                  prevOwnerLabel =
                    secretOwnerLabels[prevOwnerSi] ?? `secret room #${prevOwnerSi}`;
                  errors.push(
                    `Secret room ${srIdLabel} chamber tile (${ct.x}, ${ct.y}) overlaps ${prevOwnerLabel}`,
                  );
                } else {
                  secretChamberOwnerIdx[tIdx] = si;
                }
              }

              if (tIdx !== posIdx && tIdx !== cwIdx) {
                if (staticOccupiedBy !== null) {
                  const existingStatic = staticOccupiedBy[tIdx];
                  if (
                    existingStatic !== undefined &&
                    (prevOwnerSi === -1 || existingStatic !== prevOwnerLabel)
                  ) {
                    errors.push(
                      `Secret room ${srIdLabel} chamber tile (${ct.x}, ${ct.y}) overlaps ${existingStatic}`,
                    );
                  }
                }
                if (!allowPlayerOutsideSpawn && tIdx === playerIdx) {
                  errors.push(
                    `Entity overlap at (${ct.x}, ${ct.y}): ${srOwnerLabel} chamber tile collides with player`,
                  );
                }
              }

              if (sr.revealed === false) {
                if ((dist[tIdx] ?? -1) >= 0) {
                  leakedCount++;
                  if (firstLeaked === null) {
                    firstLeaked = ct;
                  }
                }
              } else if (sr.revealed === true) {
                if (tile === 'floor' && (dist[tIdx] ?? -1) < 0) {
                  unreachableChamberCount++;
                  if (firstUnreachableChamber === null) {
                    firstUnreachableChamber = ct;
                  }
                }
              }
            } else if (
              pos !== null &&
              Number.isInteger(ct.x) &&
              Number.isInteger(ct.y) &&
              ct.x === pos.x &&
              ct.y === pos.y
            ) {
              posFoundInChamber = true;
            }
          }

          if (pos !== null && !posFoundInChamber) {
            errors.push(
              `Secret room ${srIdLabel} pos (${formatValue(pos.x)}, ${formatValue(pos.y)}) is not contained in chamberTiles`,
            );
          }
          if (leakedCount > 0 && firstLeaked !== null) {
            errors.push(
              `Secret room ${srIdLabel} is not isolated while unrevealed: ${leakedCount} chamber tile(s) reachable from playerPos (first at (${firstLeaked.x}, ${firstLeaked.y}))`,
            );
          }
          if (unreachableChamberCount > 0 && firstUnreachableChamber !== null) {
            errors.push(
              `Secret room ${srIdLabel} has ${unreachableChamberCount} unreachable chamber tile(s) while revealed (first at (${firstUnreachableChamber.x}, ${firstUnreachableChamber.y}))`,
            );
          }
        }

        if (gridUsable && cwIdx >= 0 && validCwPos !== null && chamberIdxSet.size > 0) {
          const chamberSeedIndices: number[] = [];
          for (let dir = 0; dir < 4; dir++) {
            const nx: number = validCwPos.x + (CARDINAL_DX[dir] ?? 0);
            const ny: number = validCwPos.y + (CARDINAL_DY[dir] ?? 0);
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
              continue;
            }
            const nIdx: number = ny * width + nx;
            if (chamberIdxSet.has(nIdx)) {
              chamberSeedIndices.push(nIdx);
            }
          }

          if (chamberSeedIndices.length === 0) {
            errors.push(
              `Secret room ${srIdLabel} crackedWallPos (${validCwPos.x}, ${validCwPos.y}) is not adjacent to any tile in chamberTiles`,
            );
          } else {
            const chamberVisited = new Set<number>();
            const chamberQueue: number[] = [];
            for (const seedIdx of chamberSeedIndices) {
              if (tiles[seedIdx] === 'floor' && !chamberVisited.has(seedIdx)) {
                chamberVisited.add(seedIdx);
                chamberQueue.push(seedIdx);
              }
            }
            let cHead = 0;
            while (cHead < chamberQueue.length) {
              const cur: number | undefined = chamberQueue[cHead++];
              if (cur === undefined) break;
              const cx: number = cur % width;
              const cy: number = Math.trunc(cur / width);
              for (let dir = 0; dir < 4; dir++) {
                const nx: number = cx + (CARDINAL_DX[dir] ?? 0);
                const ny: number = cy + (CARDINAL_DY[dir] ?? 0);
                if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
                const nIdx: number = ny * width + nx;
                if (
                  chamberIdxSet.has(nIdx) &&
                  tiles[nIdx] === 'floor' &&
                  !chamberVisited.has(nIdx)
                ) {
                  chamberVisited.add(nIdx);
                  chamberQueue.push(nIdx);
                }
              }
            }

            let disconnectedCount = 0;
            let firstDisconnected = -1;
            for (const tIdx of chamberIdxSet) {
              if (tiles[tIdx] === 'floor' && !chamberVisited.has(tIdx)) {
                disconnectedCount++;
                if (firstDisconnected === -1) {
                  firstDisconnected = tIdx;
                }
              }
            }
            if (disconnectedCount > 0) {
              const dx: number =
                firstDisconnected >= 0 ? firstDisconnected % width : -1;
              const dy: number =
                firstDisconnected >= 0
                  ? Math.trunc(firstDisconnected / width)
                  : -1;
              errors.push(
                `Secret room ${srIdLabel} has ${disconnectedCount} chamber tile(s) disconnected from crackedWallPos (first at (${dx}, ${dy}))`,
              );
            }
          }
        }

        if (gridUsable) {
          parsedSecretRooms.push({
            si,
            idLabel: srIdLabel,
            hasStringId: typeof sr.id === 'string',
            revealed: typeof sr.revealed === 'boolean' ? sr.revealed : null,
            claimed: typeof sr.claimed === 'boolean' ? sr.claimed : null,
            cwPos: validCwPos,
            cwIdx,
            pos: validPos,
            posIdx,
            chamberIndices: chamberIdxSet,
          });
        }
      }

      // Cross-secret-room, perimeter-seal & main-graph post-pass:
      // 1. crackedWallPos cannot overlap another secret room's chamberTiles (checked by entry index so duplicate IDs never mask overlaps).
      // 2. crackedWallPos must border (cardinally) at least one true main-graph reachable walkable tile (outside ALL secret chambers and cracked walls), preventing chained secret rooms from passing once the outer room is revealed.
      // 3. Distinct secret chambers must never touch orthogonally or diagonally without a separating wall, no crackedWallPos may border (orthogonally or diagonally) a different secret room's chamberTiles, and every chamber tile's 8-neighbors outside chamberTiles and crackedWallPos must remain sealed wall (guaranteeing closure under revealSecretRoom and preventing diagonal wall-pinch FOV leaks, back-doors, truncated chamberTiles, and bridge-tile chains).
      if (
        gridUsable &&
        secretChamberOwnerIdx !== null &&
        secretCrackedWallOwnerIdx !== null
      ) {
        const reportedTouchingPairs = new Set<string>();

        for (const entry of parsedSecretRooms) {
          if (entry.cwIdx >= 0 && entry.cwPos !== null) {
            const chamberOwnerSi: number = secretChamberOwnerIdx[entry.cwIdx] ?? -1;
            if (chamberOwnerSi !== -1 && chamberOwnerSi !== entry.si) {
              const chamberOwnerLabel =
                secretOwnerLabels[chamberOwnerSi] ?? `secret room #${chamberOwnerSi}`;
              errors.push(
                `Secret room ${entry.idLabel} crackedWallPos (${entry.cwPos.x}, ${entry.cwPos.y}) overlaps ${chamberOwnerLabel} chamberTiles`,
              );
            }

            let hasMainReachableNeighbor = false;
            const reportedAdjOwners = new Set<number>();
            for (let dir = 0; dir < 8; dir++) {
              const dx: number = OCTILE_DX[dir] ?? 0;
              const dy: number = OCTILE_DY[dir] ?? 0;
              const nx: number = entry.cwPos.x + dx;
              const ny: number = entry.cwPos.y + dy;
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
                continue;
              }
              const nIdx: number = ny * width + nx;
              const adjChamberSi: number = secretChamberOwnerIdx[nIdx] ?? -1;
              if (adjChamberSi !== -1 && adjChamberSi !== entry.si) {
                if (!reportedAdjOwners.has(adjChamberSi)) {
                  reportedAdjOwners.add(adjChamberSi);
                  const adjOwnerLabel =
                    secretOwnerLabels[adjChamberSi] ?? `secret room #${adjChamberSi}`;
                  errors.push(
                    `Secret room ${entry.idLabel} crackedWallPos (${entry.cwPos.x}, ${entry.cwPos.y}) is adjacent to ${adjOwnerLabel} chamberTiles`,
                  );
                }
              } else if (
                (dx === 0 || dy === 0) &&
                adjChamberSi === -1 &&
                (secretCrackedWallOwnerIdx[nIdx] ?? -1) === -1 &&
                isWalkableTile(tiles[nIdx]) &&
                (dist[nIdx] ?? -1) >= 0
              ) {
                hasMainReachableNeighbor = true;
              }
            }

            if (!hasMainReachableNeighbor) {
              errors.push(
                `Secret room ${entry.idLabel} crackedWallPos (${entry.cwPos.x}, ${entry.cwPos.y}) is not adjacent to any reachable main-graph walkable tile`,
              );
            }
          }

          let reportedPerimeterLeak = false;
          for (const tIdx of entry.chamberIndices) {
            if ((secretChamberOwnerIdx[tIdx] ?? -1) !== entry.si) {
              continue;
            }
            const tx: number = tIdx % width;
            const ty: number = Math.trunc(tIdx / width);
            for (let dir = 0; dir < 8; dir++) {
              const nx: number = tx + (OCTILE_DX[dir] ?? 0);
              const ny: number = ty + (OCTILE_DY[dir] ?? 0);
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
                continue;
              }
              const nIdx: number = ny * width + nx;
              if (entry.chamberIndices.has(nIdx) || nIdx === entry.cwIdx) {
                continue;
              }
              const otherOwnerSi: number = secretChamberOwnerIdx[nIdx] ?? -1;
              if (otherOwnerSi !== -1) {
                if (otherOwnerSi > entry.si) {
                  const pairKey = `${entry.si}:${otherOwnerSi}`;
                  if (!reportedTouchingPairs.has(pairKey)) {
                    reportedTouchingPairs.add(pairKey);
                    const otherOwnerLabel =
                      secretOwnerLabels[otherOwnerSi] ?? `secret room #${otherOwnerSi}`;
                    errors.push(
                      `Secret room ${entry.idLabel} chamber tile (${tx}, ${ty}) is adjacent to ${otherOwnerLabel} chamberTiles without a separating wall`,
                    );
                  }
                }
                continue;
              }
              if ((secretCrackedWallOwnerIdx[nIdx] ?? -1) !== -1) {
                continue;
              }
              if (!reportedPerimeterLeak && isWalkableTile(tiles[nIdx])) {
                reportedPerimeterLeak = true;
                errors.push(
                  `Secret room ${entry.idLabel} chamber tile (${tx}, ${ty}) is adjacent to walkable tile (${nx}, ${ny}) outside chamberTiles and crackedWallPos`,
                );
              }
            }
          }
        }
      }
    }
  }

  // Encounters
  const validEncounterEntries: Array<{
    readonly pos: Point;
    readonly idLabel: string;
    readonly hasStringId: boolean;
    readonly index: number;
    readonly tier: EncounterTier;
    readonly aiState: EncounterAiState;
    readonly aggroRadius: number;
    readonly hasValidAggroRadius: boolean;
    readonly isResolvedFalse: boolean;
    readonly isUnresolved: boolean;
    readonly isUnresolvedBoss: boolean;
    readonly hasRuntimeActiveDisengageGrace: boolean;
  }> = [];
  let validEncounterCount = 0;
  let bossCount = 0;
  let unresolvedBossCount = 0;
  let corridorEncounterCount = 0;

  readState.context = 'floor.encounters';
  const rawEncounters = floor.encounters;
  if (!Array.isArray(rawEncounters)) {
    errors.push('floor.encounters must be an array');
  } else {
    const seenEncounterIds = new Set<string>();
    const rawEncounterLength = readSafeArrayLengthOrThrow(rawEncounters);
    if (rawEncounterLength > MAX_VALIDATOR_COLLECTION_LEN) {
      errors.push(
        `Invalid floor.encounters: array length (${rawEncounterLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
      );
    } else {
      for (let ei = 0; ei < rawEncounterLength; ei++) {
      readState.index = ei;
      const enc: EncounterNode | undefined = rawEncounters[ei];
      if (enc === undefined || !isPlainObjectStrict(enc)) {
        errors.push(`Encounter at index ${ei} is not a valid object`);
        continue;
      }
      validEncounterCount++;
      const encId: string = enc.id;
      const encIdLabel: string =
        typeof encId === 'string' && encId.trim().length > 0
          ? `"${encId}"`
          : `#${ei}`;

      if (
        typeof encId !== 'string' ||
        encId.trim().length === 0 ||
        encId !== encId.trim()
      ) {
        errors.push(`Encounter ${encIdLabel} has empty or untrimmed id`);
      } else if (seenEncounterIds.has(encId)) {
        errors.push(`Duplicate encounter id: "${encId}"`);
      } else {
        seenEncounterIds.add(encId);
      }

      const speciesId: string = enc.speciesId;
      if (
        typeof speciesId !== 'string' ||
        speciesId.trim().length === 0 ||
        speciesId !== speciesId.trim()
      ) {
        errors.push(`Encounter ${encIdLabel} has empty or invalid speciesId`);
      }
      const tier: EncounterTier = enc.tier;
      if (!isValidEncounterTier(tier)) {
        errors.push(
          `Encounter ${encIdLabel} has invalid tier "${formatValue(tier)}"`,
        );
      }
      const aiState: EncounterAiState = enc.aiState;
      if (!isValidEncounterAiState(aiState)) {
        errors.push(
          `Encounter ${encIdLabel} has invalid aiState "${formatValue(aiState)}"`,
        );
      }
      const aggroRadius: number = enc.aggroRadius;
      const aggroRadiusValid = Number.isInteger(aggroRadius) && aggroRadius >= 0;
      if (!aggroRadiusValid) {
        errors.push(
          `Encounter ${encIdLabel} has invalid aggroRadius: ${formatValue(aggroRadius)}`,
        );
      }
      const resolved: boolean = enc.resolved;
      if (typeof resolved !== 'boolean') {
        errors.push(
          `Encounter ${encIdLabel} has non-boolean resolved: ${formatValue(resolved)}`,
        );
      }

      const isResolvedFalse: boolean = resolved === false;
      const isUnresolved: boolean = resolved !== true;
      const isBoss: boolean = tier === 'boss';
      if (isBoss) {
        bossCount++;
        if (isUnresolved) {
          unresolvedBossCount++;
        }
      }

      const disengageGraceSteps: number | undefined = enc.disengageGraceSteps;
      const isValidDisengageGraceValue: boolean =
        typeof disengageGraceSteps === 'number' &&
        Number.isInteger(disengageGraceSteps) &&
        disengageGraceSteps >= 1 &&
        disengageGraceSteps <= MAX_DISENGAGE_GRACE_STEPS;
      const isRuntimePositiveIntGrace: boolean =
        typeof disengageGraceSteps === 'number' &&
        Number.isInteger(disengageGraceSteps) &&
        disengageGraceSteps > 0;
      if (disengageGraceSteps !== undefined) {
        if (!isValidDisengageGraceValue) {
          errors.push(
            `Encounter ${encIdLabel} has invalid disengageGraceSteps: ${formatValue(disengageGraceSteps)} (expected integer 1..${MAX_DISENGAGE_GRACE_STEPS})`,
          );
        }
        if (resolved === true) {
          errors.push(
            `Resolved encounter ${encIdLabel} cannot have disengageGraceSteps: ${formatValue(disengageGraceSteps)}`,
          );
        }
        if (isBoss) {
          errors.push(
            `Boss encounter ${encIdLabel} cannot have disengageGraceSteps: ${formatValue(disengageGraceSteps)}`,
          );
        }
        if (aiState === 'chasing') {
          errors.push(
            `Chasing encounter ${encIdLabel} cannot have disengageGraceSteps: ${formatValue(disengageGraceSteps)}`,
          );
        }
        if (!allowPlayerOutsideSpawn) {
          errors.push(
            `Turn-0 encounter ${encIdLabel} cannot have disengageGraceSteps: ${formatValue(disengageGraceSteps)}`,
          );
        }
      }
      const hasValidActiveDisengageGrace: boolean =
        isResolvedFalse &&
        (tier === 'common' || tier === 'elite') &&
        aiState === 'idle' &&
        isValidDisengageGraceValue;
      const hasRuntimeActiveDisengageGrace: boolean =
        isResolvedFalse && !isBoss && isRuntimePositiveIntGrace;

      const rawPos: Point = enc.pos;
      if (!isPlainObjectStrict(rawPos)) {
        errors.push(`Encounter ${encIdLabel} has invalid pos`);
        continue;
      }
      const pos: Point = { x: rawPos.x, y: rawPos.y };

      validEncounterEntries.push({
        pos,
        idLabel: encIdLabel,
        hasStringId: typeof encId === 'string',
        index: ei,
        tier,
        aiState,
        aggroRadius,
        hasValidAggroRadius: aggroRadiusValid,
        isResolvedFalse,
        isUnresolved,
        isUnresolvedBoss: isBoss && isUnresolved,
        hasRuntimeActiveDisengageGrace,
      });

      if (
        gridUsable &&
        isPointInBounds(pos, width, height) &&
        tiles[pos.y * width + pos.x] === 'corridor'
      ) {
        corridorEncounterCount++;
      }
      if (
        isBoss &&
        isUnresolved &&
        !allowBossOutsideStairs &&
        isBossFloor === true &&
        rooms.length >= 2 &&
        uniqueStairsRoomForEntities !== undefined &&
        isRoomGeometryValid(uniqueStairsRoomForEntities) &&
        !isPointInRoom(pos, uniqueStairsRoomForEntities)
      ) {
        errors.push(
          `Unresolved boss encounter ${encIdLabel} at (${formatValue(pos.x)}, ${formatValue(pos.y)}) is outside stairs room #${formatValue(uniqueStairsRoomForEntities.id)}`,
        );
      }
      if (isUnresolved && !allowEncountersInSpawn) {
        const inSpawnInline = checkPointInKindRoomsInline(
          pos,
          'spawn',
          spawnRooms,
        );
        if (inSpawnInline === true) {
          errors.push(
            `Unresolved encounter ${encIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the spawn room`,
          );
        }
      }
      const label =
        isBoss && isUnresolved
          ? `unresolved boss encounter ${encIdLabel}`
          : `encounter ${encIdLabel}`;
      if (
        isUnresolved &&
        !allowPlayerOutsideSpawn &&
        gridUsable &&
        secretChamberOwnerIdx !== null &&
        isPointInBounds(pos, width, height)
      ) {
        const eIdx = pos.y * width + pos.x;
        const chamberOwnerSi = secretChamberOwnerIdx[eIdx] ?? -1;
        if (chamberOwnerSi !== -1) {
          const chamberOwnerLabel =
            secretOwnerLabels[chamberOwnerSi] ?? `secret room #${chamberOwnerSi}`;
          if (staticOccupiedBy === null || staticOccupiedBy[eIdx] !== chamberOwnerLabel) {
            errors.push(
              `Entity overlap at (${pos.x}, ${pos.y}): ${label} collides with ${chamberOwnerLabel} chamber tile`,
            );
          }
        }
      }
      checkEntityPosition(
        label,
        pos,
        isUnresolved,
        'encounter',
        true,
        allowPlayerOutsideSpawn && hasValidActiveDisengageGrace,
      );
      }
      readState.index = -1;
      if (
        !allowEncountersInSpawn &&
        spawnRooms.length > 1 &&
        (tileRoomIndex === null || hasOutOfBoundsValidRoom) &&
        validEncounterEntries.length > 0
      ) {
        const deferredEncs: Array<{ readonly pos: Point; readonly idLabel: string }> = [];
        for (const entry of validEncounterEntries) {
          if (
            entry.isUnresolved &&
            checkPointInKindRoomsInline(entry.pos, 'spawn', spawnRooms) === null
          ) {
            deferredEncs.push({ pos: entry.pos, idLabel: entry.idLabel });
          }
        }
        if (deferredEncs.length > 0) {
          const matched = findFirstContainingRoomBatch(
            spawnRooms,
            deferredEncs.map((e) => e.pos),
          );
          for (let k = 0; k < deferredEncs.length; k++) {
            const entry = deferredEncs[k];
            if (entry !== undefined && (matched[k] ?? -1) >= 0) {
              errors.push(
                `Unresolved encounter ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the spawn room`,
              );
            }
          }
        }
      }
    }
  }
  readState.context = 'floor';

  // Traps (optional)
  let trapCount = 0;
  const activeTrapIndices: number[] = [];
  const activeTrapObstacleIndices: number[] = [];
  readState.context = 'floor.traps';
  const rawTraps = floor.traps;
  if (rawTraps !== undefined) {
    if (!Array.isArray(rawTraps)) {
      errors.push('floor.traps must be an array when defined');
    } else {
      const seenTrapIds = new Set<string>();
      const rawTrapLength = readSafeArrayLengthOrThrow(rawTraps);
      if (rawTrapLength > MAX_VALIDATOR_COLLECTION_LEN) {
        errors.push(
          `Invalid floor.traps: array length (${rawTrapLength}) exceeds maximum ${MAX_VALIDATOR_COLLECTION_LEN}`,
        );
      } else {
        trapCount = rawTrapLength;
        const deferredTrapSpawnCheck: Array<{
          readonly pos: Point;
          readonly idLabel: string;
        }> = [];
        const deferredTrapStairsCheck: Array<{
          readonly pos: Point;
          readonly idLabel: string;
        }> = [];

        for (let ti = 0; ti < rawTrapLength; ti++) {
        readState.index = ti;
        const trap: TrapNode | undefined = rawTraps[ti];
        if (trap === undefined || !isPlainObjectStrict(trap)) {
          errors.push(`Trap at index ${ti} is not a valid object`);
          continue;
        }
        const trapId: string = trap.id;
        const trapIdLabel: string =
          typeof trapId === 'string' && trapId.trim().length > 0
            ? `"${trapId}"`
            : `#${ti}`;

        if (
          typeof trapId !== 'string' ||
          trapId.trim().length === 0 ||
          trapId !== trapId.trim()
        ) {
          errors.push(`Trap ${trapIdLabel} has empty or untrimmed id`);
        } else if (seenTrapIds.has(trapId)) {
          errors.push(`Duplicate trap id: "${trapId}"`);
        } else {
          seenTrapIds.add(trapId);
        }

        const kind: TrapKind = trap.kind;
        if (!isValidTrapKind(kind)) {
          errors.push(`Trap ${trapIdLabel} has invalid kind "${formatValue(kind)}"`);
        }
        const triggered: boolean = trap.triggered;
        if (typeof triggered !== 'boolean') {
          errors.push(
            `Trap ${trapIdLabel} has non-boolean triggered: ${formatValue(triggered)}`,
          );
        }
        const disarmed: boolean = trap.disarmed;
        if (typeof disarmed !== 'boolean') {
          errors.push(
            `Trap ${trapIdLabel} has non-boolean disarmed: ${formatValue(disarmed)}`,
          );
        }
        const trapVisible: boolean = trap.visible;
        if (typeof trapVisible !== 'boolean') {
          errors.push(
            `Trap ${trapIdLabel} has non-boolean visible: ${formatValue(trapVisible)}`,
          );
        }
        if (triggered === true && disarmed === true) {
          errors.push(
            `Trap ${trapIdLabel} cannot be both triggered and disarmed`,
          );
        }
        if (
          (triggered === true || disarmed === true) &&
          trapVisible === false
        ) {
          errors.push(
            `Trap ${trapIdLabel} must be visible once triggered or disarmed`,
          );
        }

        const rawPos: Point = trap.pos;
        if (!isPlainObjectStrict(rawPos)) {
          errors.push(`Trap ${trapIdLabel} has invalid pos`);
          continue;
        }
        const pos: Point = { x: rawPos.x, y: rawPos.y };

        if (gridUsable) {
          if (!isPointInBounds(pos, width, height)) {
            errors.push(
              `trap ${trapIdLabel} position (${formatValue(pos.x)}, ${formatValue(pos.y)}) is out of bounds`,
            );
            continue;
          }

          const idx = pos.y * width + pos.x;
          const tile = tiles[idx];
          if (!isWalkableTile(tile)) {
            errors.push(
              `trap ${trapIdLabel} at (${pos.x}, ${pos.y}) is not on a walkable tile`,
            );
          } else {
            if (tile === 'stairs_down') {
              errors.push(
                `Trap ${trapIdLabel} at (${pos.x}, ${pos.y}) cannot be placed on a stairs_down tile`,
              );
            }
            if ((dist[idx] ?? -1) < 0) {
              errors.push(
                `trap ${trapIdLabel} at (${pos.x}, ${pos.y}) is unreachable from playerPos`,
              );
            }
          }

          if (rooms.length >= 2) {
            const inSpawnInline = checkPointInKindRoomsInline(
              pos,
              'spawn',
              spawnRooms,
            );
            if (inSpawnInline === true) {
              errors.push(
                `Trap ${trapIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the spawn room`,
              );
            } else if (inSpawnInline === null) {
              deferredTrapSpawnCheck.push({ pos, idLabel: trapIdLabel });
            }
            const inStairsInline = checkPointInKindRoomsInline(
              pos,
              'stairs',
              stairsRooms,
            );
            if (inStairsInline === true) {
              errors.push(
                `Trap ${trapIdLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the stairs room`,
              );
            } else if (inStairsInline === null) {
              deferredTrapStairsCheck.push({ pos, idLabel: trapIdLabel });
            }
          }

          const trapLabel = `trap ${trapIdLabel}`;
          const prevStaticBeforeTrap =
            staticOccupiedBy !== null ? staticOccupiedBy[idx] : undefined;
          recordStaticOccupancy(
            trapLabel,
            pos,
            idx,
            triggered !== true && disarmed !== true,
          );
          if (secretChamberOwnerIdx !== null) {
            const chamberOwnerSi = secretChamberOwnerIdx[idx] ?? -1;
            if (chamberOwnerSi !== -1) {
              const chamberOwnerLabel =
                secretOwnerLabels[chamberOwnerSi] ?? `secret room #${chamberOwnerSi}`;
              if (prevStaticBeforeTrap !== chamberOwnerLabel) {
                errors.push(
                  `Entity overlap at (${pos.x}, ${pos.y}): ${trapLabel} collides with ${chamberOwnerLabel} chamber tile`,
                );
              }
            }
          }

          if (
            triggered === false &&
            disarmed === false &&
            isWalkableTile(tile)
          ) {
            activeTrapIndices.push(idx);
            if (typeof trapId === 'string') {
              activeTrapObstacleIndices.push(idx);
            }
          }
        }
        }
        readState.index = -1;
        if (deferredTrapSpawnCheck.length > 0) {
          const matched = findFirstContainingRoomBatch(
            spawnRooms,
            deferredTrapSpawnCheck.map((t) => t.pos),
          );
          for (let k = 0; k < deferredTrapSpawnCheck.length; k++) {
            const entry = deferredTrapSpawnCheck[k];
            if (entry !== undefined && (matched[k] ?? -1) >= 0) {
              errors.push(
                `Trap ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the spawn room`,
              );
            }
          }
        }
        if (deferredTrapStairsCheck.length > 0) {
          const matched = findFirstContainingRoomBatch(
            stairsRooms,
            deferredTrapStairsCheck.map((t) => t.pos),
          );
          for (let k = 0; k < deferredTrapStairsCheck.length; k++) {
            const entry = deferredTrapStairsCheck[k];
            if (entry !== undefined && (matched[k] ?? -1) >= 0) {
              errors.push(
                `Trap ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) cannot be placed inside the stairs room`,
              );
            }
          }
        }
      }
    }
  }
  readState.context = 'floor';

  // Trap-free bypass path invariant: active traps must never seal off stairs,
  // shrines, sanctuaries, vaults, unused altars, unresolved elite trials,
  // unclaimed secret rooms, unresolved bosses, or any room when bypass is required.
  let activeTrapMask: Uint8Array | null = null;
  let trapFreeDist: Int32Array | null = null;
  const trapBlockedTargets = new Set<string>();
  if (gridUsable && !allowTrapOnCriticalPath && activeTrapIndices.length > 0) {
    activeTrapMask = new Uint8Array(expectedTiles);
    for (const tIdx of activeTrapIndices) {
      activeTrapMask[tIdx] = 1;
    }

    let bypassOrigin: Point | null = playerPos;
    let switchedBypassOrigin = false;
    if (
      allowPlayerOutsideSpawn &&
      playerInBounds &&
      playerPos !== null &&
      playerIdx >= 0 &&
      activeTrapMask[playerIdx] === 1 &&
      uniqueSpawnRoomForEntities !== undefined
    ) {
      let fallbackOrigin: Point | undefined;
      if (
        uniqueSpawnRoomForEntities.center !== null &&
        isPointInBounds(uniqueSpawnRoomForEntities.center, width, height)
      ) {
        const scIdx =
          uniqueSpawnRoomForEntities.center.y * width +
          uniqueSpawnRoomForEntities.center.x;
        if (
          isWalkableTile(tiles[scIdx]) &&
          (dist[scIdx] ?? -1) >= 0 &&
          activeTrapMask[scIdx] === 0
        ) {
          fallbackOrigin = uniqueSpawnRoomForEntities.center;
        }
      }
      if (
        fallbackOrigin === undefined &&
        isRoomGeometryValid(uniqueSpawnRoomForEntities)
      ) {
        const x0 = Math.max(0, uniqueSpawnRoomForEntities.x);
        const y0 = Math.max(0, uniqueSpawnRoomForEntities.y);
        const x1 = Math.min(
          width,
          uniqueSpawnRoomForEntities.x + uniqueSpawnRoomForEntities.width,
        );
        const y1 = Math.min(
          height,
          uniqueSpawnRoomForEntities.y + uniqueSpawnRoomForEntities.height,
        );
        for (let ry = y0; ry < y1 && fallbackOrigin === undefined; ry++) {
          const rowOffset = ry * width;
          for (let rx = x0; rx < x1 && fallbackOrigin === undefined; rx++) {
            const rIdx = rowOffset + rx;
            if (
              isWalkableTile(tiles[rIdx]) &&
              (dist[rIdx] ?? -1) >= 0 &&
              activeTrapMask[rIdx] === 0
            ) {
              fallbackOrigin = { x: rx, y: ry };
            }
          }
        }
      }
      if (fallbackOrigin !== undefined) {
        bypassOrigin = fallbackOrigin;
        switchedBypassOrigin =
          fallbackOrigin.x !== playerPos.x ||
          fallbackOrigin.y !== playerPos.y;
      }
    }

    trapFreeDist = computeBfsDistances(
      width,
      height,
      tiles,
      bypassOrigin,
      activeTrapMask,
    );

    if (switchedBypassOrigin && playerInBounds && playerPos !== null) {
      let hasReachableNeighbor = false;
      let hasTrapFreeExit = false;
      for (let dir = 0; dir < 4; dir++) {
        const nx = playerPos.x + (CARDINAL_DX[dir] ?? 0);
        const ny = playerPos.y + (CARDINAL_DY[dir] ?? 0);
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (isWalkableTile(tiles[nIdx]) && (dist[nIdx] ?? -1) >= 0) {
          hasReachableNeighbor = true;
          if ((trapFreeDist[nIdx] ?? -1) >= 0) {
            hasTrapFreeExit = true;
            break;
          }
        }
      }
      if (hasReachableNeighbor && !hasTrapFreeExit) {
        errors.push(
          `Trap-free bypass violation: playerPos (${playerPos.x}, ${playerPos.y}) has no trap-free exit`,
        );
      }
    }

    if (stairsInBounds && stairsPos !== null) {
      const sIdx = stairsPos.y * width + stairsPos.x;
      if ((dist[sIdx] ?? -1) >= 0 && (trapFreeDist[sIdx] ?? -1) < 0) {
        trapBlockedTargets.add('stairs');
        errors.push(
          `Trap-free bypass violation: stairsPos (${stairsPos.x}, ${stairsPos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    for (const { pos, idLabel, index } of validShrineEntries) {
      if (!isPointInBounds(pos, width, height)) {
        continue;
      }
      const idx = pos.y * width + pos.x;
      if (
        isWalkableTile(tiles[idx]) &&
        (dist[idx] ?? -1) >= 0 &&
        (trapFreeDist[idx] ?? -1) < 0
      ) {
        trapBlockedTargets.add(`shrine:${index}`);
        errors.push(
          `Trap-free bypass violation: shrine ${idLabel} at (${pos.x}, ${pos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    for (const { pos, idLabel, index } of validSanctuaryEntries) {
      if (!isPointInBounds(pos, width, height)) {
        continue;
      }
      const idx = pos.y * width + pos.x;
      if (
        isWalkableTile(tiles[idx]) &&
        (dist[idx] ?? -1) >= 0 &&
        (trapFreeDist[idx] ?? -1) < 0
      ) {
        trapBlockedTargets.add(`sanctuary:${index}`);
        errors.push(
          `Trap-free bypass violation: sanctuary ${idLabel} at (${pos.x}, ${pos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    for (const { pos, idLabel, index } of validVaultEntries) {
      if (!isPointInBounds(pos, width, height)) {
        continue;
      }
      const idx = pos.y * width + pos.x;
      if (
        isWalkableTile(tiles[idx]) &&
        (dist[idx] ?? -1) >= 0 &&
        (trapFreeDist[idx] ?? -1) < 0
      ) {
        trapBlockedTargets.add(`vault:${index}`);
        errors.push(
          `Trap-free bypass violation: vault ${idLabel} at (${pos.x}, ${pos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    for (let ai = 0; ai < validAltarEntries.length; ai++) {
      const entry = validAltarEntries[ai];
      if (entry === undefined) continue;
      const { pos, used, idLabel } = entry;
      if (used !== false) continue;
      if (!isPointInBounds(pos, width, height)) continue;
      const idx = pos.y * width + pos.x;
      if (
        isWalkableTile(tiles[idx]) &&
        (dist[idx] ?? -1) >= 0 &&
        (trapFreeDist[idx] ?? -1) < 0
      ) {
        trapBlockedTargets.add(`altar:${ai}`);
        errors.push(
          `Trap-free bypass violation: unused altar ${idLabel} at (${pos.x}, ${pos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    for (const { pos, resolved, idLabel } of validEliteTrialEntries) {
      if (resolved !== false) continue;
      if (!isPointInBounds(pos, width, height)) continue;
      const idx = pos.y * width + pos.x;
      if (
        isWalkableTile(tiles[idx]) &&
        (dist[idx] ?? -1) >= 0 &&
        (trapFreeDist[idx] ?? -1) < 0
      ) {
        errors.push(
          `Trap-free bypass violation: unresolved elite trial ${idLabel} at (${pos.x}, ${pos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    for (const entry of parsedSecretRooms) {
      if (entry.claimed !== false) continue;
      if (entry.revealed === true) {
        if (
          entry.pos !== null &&
          entry.posIdx >= 0 &&
          isWalkableTile(tiles[entry.posIdx]) &&
          (dist[entry.posIdx] ?? -1) >= 0 &&
          (trapFreeDist[entry.posIdx] ?? -1) < 0
        ) {
          trapBlockedTargets.add(`secret:${entry.si}`);
          errors.push(
            `Trap-free bypass violation: secret room ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) is unreachable without stepping on an active trap`,
          );
        }
      } else if (
        entry.revealed === false &&
        entry.cwPos !== null &&
        secretChamberOwnerIdx !== null &&
        secretCrackedWallOwnerIdx !== null
      ) {
        let hasReachableMainNeighbor = false;
        let hasTrapFreeMainNeighbor = false;
        for (let dir = 0; dir < 4; dir++) {
          const nx: number = entry.cwPos.x + (CARDINAL_DX[dir] ?? 0);
          const ny: number = entry.cwPos.y + (CARDINAL_DY[dir] ?? 0);
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx: number = ny * width + nx;
          if (
            (secretChamberOwnerIdx[nIdx] ?? -1) === -1 &&
            (secretCrackedWallOwnerIdx[nIdx] ?? -1) === -1 &&
            isWalkableTile(tiles[nIdx]) &&
            (dist[nIdx] ?? -1) >= 0
          ) {
            hasReachableMainNeighbor = true;
            if ((trapFreeDist[nIdx] ?? -1) >= 0) {
              hasTrapFreeMainNeighbor = true;
              break;
            }
          }
        }
        if (hasReachableMainNeighbor && !hasTrapFreeMainNeighbor) {
          trapBlockedTargets.add(`secret:${entry.si}`);
          errors.push(
            `Trap-free bypass violation: secret room ${entry.idLabel} crackedWallPos (${entry.cwPos.x}, ${entry.cwPos.y}) is unreachable without stepping on an active trap`,
          );
        }
      }
    }

    for (const { pos, idLabel, index, isUnresolvedBoss } of validEncounterEntries) {
      if (!isUnresolvedBoss) continue;
      if (!isPointInBounds(pos, width, height)) continue;
      const idx = pos.y * width + pos.x;
      if (
        isWalkableTile(tiles[idx]) &&
        (dist[idx] ?? -1) >= 0 &&
        (trapFreeDist[idx] ?? -1) < 0
      ) {
        trapBlockedTargets.add(`boss:${index}`);
        errors.push(
          `Trap-free bypass violation: unresolved boss encounter ${idLabel} at (${pos.x}, ${pos.y}) is unreachable without stepping on an active trap`,
        );
      }
    }

    let trapRoomScanBudget = Math.max(expectedTiles * 2, 2_000_000);
    let trapRoomScanTruncated = false;
    for (let ri = 0; ri < rooms.length; ri++) {
      const room = rooms[ri];
      if (room === undefined || !isRoomGeometryValid(room)) continue;
      if (
        room.center !== null &&
        isPointInBounds(room.center, width, height) &&
        isWalkableTile(tiles[room.center.y * width + room.center.x]) &&
        activeTrapMask[room.center.y * width + room.center.x] === 0
      ) {
        const cIdx = room.center.y * width + room.center.x;
        if ((dist[cIdx] ?? -1) >= 0 && (trapFreeDist[cIdx] ?? -1) < 0) {
          trapBlockedTargets.add(`room:${ri}`);
          errors.push(
            `Trap-free bypass violation: room #${formatValue(room.id)} (${formatValue(room.kind)}) center (${room.center.x}, ${room.center.y}) is unreachable without stepping on an active trap`,
          );
        }
      } else if (!trapRoomScanTruncated) {
        const x0 = Math.max(0, room.x);
        const y0 = Math.max(0, room.y);
        const x1 = Math.min(width, room.x + room.width);
        const y1 = Math.min(height, room.y + room.height);
        let hasReachableWalkable = false;
        let hasTrapFreeWalkable = false;
        for (let ry = y0; ry < y1; ry++) {
          const rowOffset = ry * width;
          for (let rx = x0; rx < x1; rx++) {
            trapRoomScanBudget -= 1;
            if (trapRoomScanBudget < 0) {
              trapRoomScanTruncated = true;
              errors.push(
                'Trap-free bypass room scan truncated after tile budget exceeded on overlapping rooms',
              );
              break;
            }
            const rIdx = rowOffset + rx;
            if (isWalkableTile(tiles[rIdx]) && (dist[rIdx] ?? -1) >= 0) {
              hasReachableWalkable = true;
              if ((trapFreeDist[rIdx] ?? -1) >= 0) {
                hasTrapFreeWalkable = true;
                break;
              }
            }
          }
          if (hasTrapFreeWalkable || trapRoomScanTruncated) {
            break;
          }
        }
        if (!trapRoomScanTruncated && hasReachableWalkable && !hasTrapFreeWalkable) {
          trapBlockedTargets.add(`room:${ri}`);
          errors.push(
            `Trap-free bypass violation: room #${formatValue(room.id)} (${formatValue(room.kind)}) is unreachable without stepping on an active trap`,
          );
        }
      }
    }
  }

  // 7. Boss floor contract.
  const isBossFloorValid = typeof isBossFloor === 'boolean';
  const stairsUnlockedValid = typeof stairsUnlocked === 'boolean';
  if (!isBossFloorValid) {
    errors.push(
      `Invalid isBossFloor: ${formatValue(isBossFloor)} (expected boolean)`,
    );
  }
  if (!stairsUnlockedValid) {
    errors.push(
      `Invalid stairsUnlocked: ${formatValue(stairsUnlocked)} (expected boolean)`,
    );
  }
  if (isBossFloorValid) {
    if (isBossFloor) {
      if (bossCount === 0) {
        errors.push('Boss floor is missing a tier="boss" encounter');
      }
      const expectedUnlocked = unresolvedBossCount === 0;
      if (stairsUnlockedValid && stairsUnlocked !== expectedUnlocked) {
        errors.push(
          `Boss floor stairsUnlocked is ${String(stairsUnlocked)}, expected ${String(expectedUnlocked)}`,
        );
      }
    } else {
      if (bossCount > 0) {
        errors.push(`Non-boss floor contains ${bossCount} tier="boss" encounter(s)`);
      }
      if (stairsUnlockedValid && stairsUnlocked !== true) {
        errors.push('Non-boss floor must have stairsUnlocked === true');
      }
    }
  }

  // 8. FOV mask consistency.
  if (
    gridUsable &&
    canSnapshotVisible &&
    canSnapshotExplored
  ) {
    if (
      playerInBounds &&
      playerPos !== null &&
      visible[playerPos.y * width + playerPos.x] !== true
    ) {
      errors.push(
        `FOV inconsistency: playerPos (${playerPos.x}, ${playerPos.y}) is not marked visible`,
      );
    }
    let nonBooleanVisibleCount = 0;
    let firstNonBooleanVisibleIdx = -1;
    let nonBooleanExploredCount = 0;
    let firstNonBooleanExploredIdx = -1;
    let fovMismatchCount = 0;
    let firstMismatchIdx = -1;
    for (let i = 0; i < expectedTiles; i++) {
      const visVal = visible[i];
      const expVal = explored[i];
      if (typeof visVal !== 'boolean') {
        nonBooleanVisibleCount++;
        if (firstNonBooleanVisibleIdx === -1) {
          firstNonBooleanVisibleIdx = i;
        }
      }
      if (typeof expVal !== 'boolean') {
        nonBooleanExploredCount++;
        if (firstNonBooleanExploredIdx === -1) {
          firstNonBooleanExploredIdx = i;
        }
      }
      if (visVal === true && expVal !== true) {
        fovMismatchCount++;
        if (firstMismatchIdx === -1) {
          firstMismatchIdx = i;
        }
      }
    }
    if (nonBooleanVisibleCount > 0) {
      errors.push(
        `FOV inconsistency: visible contains ${nonBooleanVisibleCount} non-boolean entry/entries (first at index ${firstNonBooleanVisibleIdx}, (${firstNonBooleanVisibleIdx % width}, ${Math.trunc(firstNonBooleanVisibleIdx / width)}) = ${formatValue(visible[firstNonBooleanVisibleIdx])})`,
      );
    }
    if (nonBooleanExploredCount > 0) {
      errors.push(
        `FOV inconsistency: explored contains ${nonBooleanExploredCount} non-boolean entry/entries (first at index ${firstNonBooleanExploredIdx}, (${firstNonBooleanExploredIdx % width}, ${Math.trunc(firstNonBooleanExploredIdx / width)}) = ${formatValue(explored[firstNonBooleanExploredIdx])})`,
      );
    }
    if (fovMismatchCount > 0) {
      errors.push(
        `FOV inconsistency: ${fovMismatchCount} visible tile(s) are not marked explored (first at (${firstMismatchIdx % width}, ${Math.trunc(firstMismatchIdx / width)}))`,
      );
    }
    for (const entry of parsedSecretRooms) {
      if (entry.revealed !== false) {
        continue;
      }
      let leakedFovCount = 0;
      let firstLeakedFovIdx = -1;
      for (const tIdx of entry.chamberIndices) {
        if (tIdx < 0 || tIdx >= expectedTiles) {
          continue;
        }
        if (visible[tIdx] === true || explored[tIdx] === true) {
          leakedFovCount++;
          if (firstLeakedFovIdx === -1) {
            firstLeakedFovIdx = tIdx;
          }
        }
      }
      if (leakedFovCount > 0 && firstLeakedFovIdx >= 0) {
        errors.push(
          `FOV inconsistency: unrevealed secret room ${entry.idLabel} has ${leakedFovCount} visible/explored chamber tile(s) (first at (${firstLeakedFovIdx % width}, ${Math.trunc(firstLeakedFovIdx / width)}))`,
        );
      }
    }
  }

  // 9. Shrine, vault, and altar bidirectional integrity.
  if (rooms.length > 0 && (shrineRooms.length > 0 || validShrineEntries.length > 0)) {
    const shrinePoints = validShrineEntries.map((e) => e.pos);
    const shrineRoomHasNode = findKindRoomsWithAnyPoint(
      'shrine',
      shrineRooms,
      shrinePoints,
    );
    for (let si = 0; si < shrineRooms.length; si++) {
      const shrineRoom = shrineRooms[si];
      if (shrineRoom === undefined) continue;
      if (shrineRoomHasNode[si] !== 1) {
        errors.push(
          `Shrine room #${formatValue(shrineRoom.id)} has no corresponding ShrineNode inside its bounds`,
        );
      }
    }
    const shrineInRoomIdx = findPointsContainingKindRoom(
      'shrine',
      shrineRooms,
      shrinePoints,
    );
    for (let si = 0; si < validShrineEntries.length; si++) {
      const entry = validShrineEntries[si];
      if (entry === undefined) continue;
      if ((shrineInRoomIdx[si] ?? -1) < 0) {
        errors.push(
          `Shrine ${entry.idLabel} at (${formatValue(entry.pos.x)}, ${formatValue(entry.pos.y)}) is not placed inside any shrine room`,
        );
      }
    }
  }

  const vaultPoints = validVaultEntries.map((e) => e.pos);
  const vaultRoomHasNode = findKindRoomsWithAnyPoint(
    'vault',
    vaultRooms,
    vaultPoints,
  );
  for (let vi = 0; vi < vaultRooms.length; vi++) {
    const vaultRoom = vaultRooms[vi];
    if (vaultRoom === undefined) continue;
    if (vaultRoomHasNode[vi] !== 1) {
      errors.push(
        `Vault room #${formatValue(vaultRoom.id)} has no corresponding VaultNode inside its bounds`,
      );
    }
  }

  const vaultInSpawnIdx = findPointsContainingKindRoom(
    'spawn',
    spawnRooms,
    vaultPoints,
  );
  const vaultInVaultRoomIdx = findPointsContainingKindRoom(
    'vault',
    vaultRooms,
    vaultPoints,
  );
  for (let vi = 0; vi < validVaultEntries.length; vi++) {
    const entry = validVaultEntries[vi];
    if (entry === undefined) continue;
    const { pos, idLabel } = entry;
    if (gridUsable && isPointInBounds(pos, width, height)) {
      if (tiles[pos.y * width + pos.x] === 'stairs_down') {
        errors.push(
          `Vault ${idLabel} at (${pos.x}, ${pos.y}) cannot be placed on a stairs_down tile`,
        );
      }
    }
    if ((vaultInSpawnIdx[vi] ?? -1) >= 0) {
      errors.push(
        `Vault ${idLabel} at (${pos.x}, ${pos.y}) cannot be placed inside the spawn room`,
      );
    }
    if ((vaultInVaultRoomIdx[vi] ?? -1) < 0) {
      errors.push(
        `Vault ${idLabel} at (${formatValue(pos.x)}, ${formatValue(pos.y)}) is not placed inside any vault room`,
      );
    }
  }

  let sharedBfsScratch: EpochBfsScratch | null = null;
  const getSharedBfsScratch = (): EpochBfsScratch => {
    if (sharedBfsScratch === null) {
      sharedBfsScratch = {
        visitEpoch: new Int32Array(expectedTiles),
        dist: new Int32Array(expectedTiles),
        queue: new Int32Array(expectedTiles),
        epoch: 0,
      };
    }
    return sharedBfsScratch;
  };

  // Turn-0 fairness: Unopened Vault guardability.
  // Enforced whenever at least one unresolved encounter exists on the floor
  // (including boss-only or chasing-only floors so 0-alert freebie Vaults cannot
  // slip through when `unresolvedNonBossIdle` is empty), while still permitting
  // cleared (`allResolved`) floors and synthetic `encounters: []` fixtures.
  // Uses the already-snapshotted POI/trap/encounter metadata so no floor
  // containers or getters are re-read (preserving single-snapshot TOCTOU safety).
  if (
    !allowPlayerOutsideSpawn &&
    gridUsable &&
    validVaultEntries.length > 0 &&
    vaultRooms.length > 0
  ) {
    const hasUnresolvedEncounter = validEncounterEntries.some(
      (entry) => entry.isResolvedFalse,
    );
    if (hasUnresolvedEncounter) {
      let sentinelMask: Uint8Array | null = null;
      let sentinelCount = 0;
      let minSentinelX = width;
      let maxSentinelX = -1;
      let minSentinelY = height;
      let maxSentinelY = -1;
      for (const entry of validEncounterEntries) {
        if (
          entry.hasStringId &&
          entry.isResolvedFalse &&
          entry.tier !== 'boss' &&
          entry.aiState === 'idle' &&
          !entry.hasRuntimeActiveDisengageGrace &&
          isPointInBounds(entry.pos, width, height)
        ) {
          if (sentinelMask === null) {
            sentinelMask = new Uint8Array(expectedTiles);
          }
          sentinelMask[entry.pos.y * width + entry.pos.x] = 1;
          sentinelCount += 1;
          if (entry.pos.x < minSentinelX) minSentinelX = entry.pos.x;
          if (entry.pos.x > maxSentinelX) maxSentinelX = entry.pos.x;
          if (entry.pos.y < minSentinelY) minSentinelY = entry.pos.y;
          if (entry.pos.y > maxSentinelY) maxSentinelY = entry.pos.y;
        }
      }

      let vaultObstacleMask: Uint8Array | null = null;
      const getVaultObstacleMask = (): Uint8Array => {
        if (vaultObstacleMask !== null) {
          return vaultObstacleMask;
        }
        const mask = new Uint8Array(expectedTiles);
        const markPos = (p: Point): void => {
          if (isPointInBounds(p, width, height)) {
            mask[p.y * width + p.x] = 1;
          }
        };
        if (stairsInBounds && stairsPos !== null) {
          mask[stairsPos.y * width + stairsPos.x] = 1;
        }
        for (const s of validShrineEntries) {
          if (s.isActiveObstacle) markPos(s.pos);
        }
        for (const sc of validSanctuaryEntries) {
          if (sc.isActiveObstacle) markPos(sc.pos);
        }
        for (const v of validVaultEntries) {
          if (v.isActiveObstacle) markPos(v.pos);
        }
        for (const a of validAltarEntries) {
          if (a.isActiveObstacle) markPos(a.pos);
        }
        for (const et of validEliteTrialEntries) {
          if (et.isActiveObstacle) markPos(et.pos);
        }
        for (const sr of parsedSecretRooms) {
          if (
            sr.hasStringId &&
            sr.revealed === true &&
            sr.claimed === false &&
            sr.posIdx >= 0 &&
            sr.posIdx < expectedTiles
          ) {
            mask[sr.posIdx] = 1;
          }
        }
        if (requireTrapSafeVaultGuard) {
          for (const tIdx of activeTrapObstacleIndices) {
            mask[tIdx] = 1;
          }
        }
        vaultObstacleMask = mask;
        return mask;
      };

      let vaultGuardBfsChecks = 0;
      let vaultGuardBfsVisits = 0;
      let vaultGuardErrorCount = 0;

      for (let vi = 0; vi < validVaultEntries.length; vi++) {
        const entry = validVaultEntries[vi];
        if (entry === undefined) continue;
        const { pos, idLabel, opened, alertRadius, hasValidGuardMeta } = entry;
        if (
          !hasValidGuardMeta ||
          opened !== false ||
          !isPointInBounds(pos, width, height) ||
          !isWalkableTile(tiles[pos.y * width + pos.x])
        ) {
          continue;
        }
        const vrLocalIdx = vaultInVaultRoomIdx[vi] ?? -1;
        const vaultRoom = vrLocalIdx >= 0 ? vaultRooms[vrLocalIdx] : undefined;
        if (vaultRoom === undefined || !isRoomGeometryValid(vaultRoom)) {
          continue;
        }

        // Mirror `alertEncountersNear`'s 1-turn blind-corner telegraph guard:
        // when the player stands on `vault.pos` to break the seal, idle encounters
        // at manhattan <= 1 are skipped (`md >= 2` required to actually alert).
        let hasAlertableSentinel = false;
        if (sentinelCount > 0 && sentinelMask !== null && alertRadius >= 2) {
          const dxBox =
            pos.x < minSentinelX
              ? minSentinelX - pos.x
              : pos.x > maxSentinelX
                ? pos.x - maxSentinelX
                : 0;
          const dyBox =
            pos.y < minSentinelY
              ? minSentinelY - pos.y
              : pos.y > maxSentinelY
                ? pos.y - maxSentinelY
                : 0;
          if (dxBox + dyBox <= alertRadius) {
            if (
              vaultGuardBfsChecks > 0 &&
              vaultGuardBfsVisits >= MAX_VAULT_GUARD_BFS_VISITS
            ) {
              errors.push(
                `Vault guardability checks truncated after ${vaultGuardBfsChecks} BFS check(s) (${vaultGuardBfsVisits} tile visits)`,
              );
              break;
            }
            const visitBudget =
              vaultGuardBfsChecks === 0
                ? 0
                : Math.max(1, MAX_VAULT_GUARD_BFS_VISITS - vaultGuardBfsVisits);
            const maxWalkDistance = alertRadius + VAULT_ALERT_WALK_SLACK;
            const bfsRes = hasAlertableVaultSentinelInWalkRange(
              width,
              height,
              tiles,
              pos,
              alertRadius,
              maxWalkDistance,
              getVaultObstacleMask(),
              sentinelMask,
              getSharedBfsScratch(),
              visitBudget,
            );
            vaultGuardBfsChecks += 1;
            vaultGuardBfsVisits += bfsRes.visits;
            if (bfsRes.budgetExceeded) {
              errors.push(
                `Vault guardability checks truncated after ${vaultGuardBfsChecks} BFS check(s) (${vaultGuardBfsVisits} tile visits)`,
              );
              break;
            }
            hasAlertableSentinel = bfsRes.found;
          }
        }
        if (!hasAlertableSentinel) {
          if (vaultGuardErrorCount >= MAX_RECORDED_VAULT_GUARD_ERRORS) {
            errors.push(
              `Vault guardability checks truncated after ${MAX_RECORDED_VAULT_GUARD_ERRORS} unguarded vaults`,
            );
            break;
          }
          vaultGuardErrorCount += 1;
          errors.push(
            `Unguarded vault ${idLabel} at (${pos.x}, ${pos.y}) in vault room #${formatValue(vaultRoom.id)} has no alertable idle non-boss guard within alertRadius=${alertRadius} (manhattan >= 2)`,
          );
        }
      }
    }
  }

  // Turn-0 fairness: Spawn aggro & LOS invariant.
  // Enforced on multi-room Turn-0 floors (`rooms.length >= 2`,
  // `allowPlayerOutsideSpawn !== true`, `playerPos` anywhere inside the unique
  // spawn room): rejects unresolved non-spawn encounters starting in
  // `aiState="chasing"` as well as unresolved idle encounters in unobstructed
  // player LOS within `aggroRadius` (including 5F `bell_echo` extended LOS).
  if (
    !allowPlayerOutsideSpawn &&
    gridUsable &&
    playerInBounds &&
    playerPos !== null &&
    visionRadiusValid &&
    rooms.length >= 2 &&
    uniqueSpawnRoomForEntities !== undefined &&
    isRoomGeometryValid(uniqueSpawnRoomForEntities) &&
    isPointInRoom(playerPos, uniqueSpawnRoomForEntities) &&
    validEncounterEntries.length > 0
  ) {
    const floorProfile = floorIndexValid
      ? getFloorStructuralProfile(floorIndex)
      : null;
    const echoRadiusDelta =
      floorProfile !== null &&
      floorProfile.aggroRadiusDelta > 0 &&
      visionRadius >= floorProfile.baseVisionRadius
        ? floorProfile.aggroRadiusDelta
        : 0;
    const echoLosRadius =
      echoRadiusDelta > 0
        ? visionRadius + echoRadiusDelta
        : visionRadius;

    let playerLos: readonly boolean[] | null = null;
    let echoPlayerLos: readonly boolean[] | null = null;

    for (const entry of validEncounterEntries) {
      if (
        !entry.isResolvedFalse ||
        !isPointInBounds(entry.pos, width, height)
      ) {
        continue;
      }
      const inSpawnRoom = spawnRooms.some((sr) => isPointInRoom(entry.pos, sr));
      if (inSpawnRoom) {
        continue;
      }
      if (entry.aiState === 'chasing') {
        const distToPlayer = manhattanDistance(entry.pos, playerPos);
        errors.push(
          `Turn-0 aggro violation: unresolved encounter ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) starts in aiState="chasing" (manhattan=${distToPlayer})`,
        );
        continue;
      }
      if (entry.aiState !== 'idle' || !entry.hasValidAggroRadius) {
        continue;
      }
      const distToPlayer = manhattanDistance(entry.pos, playerPos);
      if (distToPlayer > entry.aggroRadius) {
        continue;
      }
      const encIdx = entry.pos.y * width + entry.pos.x;
      if (playerLos === null) {
        playerLos = computeVisible(
          width,
          height,
          tiles,
          playerPos,
          visionRadius,
        );
      }
      let spottedOnTurn0 = playerLos[encIdx] === true;
      if (!spottedOnTurn0 && echoRadiusDelta > 0) {
        const baseTierAggro =
          entry.tier === 'boss'
            ? BASE_BOSS_AGGRO_RADIUS
            : BASE_NORMAL_AGGRO_RADIUS;
        if (
          entry.aggroRadius > visionRadius &&
          entry.aggroRadius > baseTierAggro
        ) {
          if (echoPlayerLos === null) {
            echoPlayerLos = computeVisible(
              width,
              height,
              tiles,
              playerPos,
              echoLosRadius,
            );
          }
          spottedOnTurn0 = echoPlayerLos[encIdx] === true;
        }
      }
      if (spottedOnTurn0) {
        errors.push(
          `Turn-0 aggro violation: unresolved idle encounter ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y}) is in unobstructed player LOS within aggroRadius=${entry.aggroRadius} (manhattan=${distToPlayer})`,
        );
      }
    }
  }

  const altarPoints = validAltarEntries.map((e) => e.pos);
  const altarRoomHasNode = findKindRoomsWithAnyPoint(
    'altar',
    altarRooms,
    altarPoints,
  );
  for (let ai = 0; ai < altarRooms.length; ai++) {
    const altarRoom = altarRooms[ai];
    if (altarRoom === undefined) continue;
    if (altarRoomHasNode[ai] !== 1) {
      errors.push(
        `Altar room #${formatValue(altarRoom.id)} has no corresponding AltarNode inside its bounds`,
      );
    }
  }

  const altarInRoomIdx = findPointsContainingKindRoom(
    'altar',
    altarRooms,
    altarPoints,
  );
  for (let ai = 0; ai < validAltarEntries.length; ai++) {
    const entry = validAltarEntries[ai];
    if (entry === undefined) continue;
    if ((altarInRoomIdx[ai] ?? -1) < 0) {
      errors.push(
        `Altar ${entry.idLabel} at (${formatValue(entry.pos.x)}, ${formatValue(entry.pos.y)}) is not placed inside any altar room`,
      );
    }
  }

  const eliteTrialPoints = validEliteTrialEntries.map((e) => e.pos);
  const eliteRoomHasNode = findKindRoomsWithAnyPoint(
    'elite',
    eliteRooms,
    eliteTrialPoints,
  );
  for (let ei = 0; ei < eliteRooms.length; ei++) {
    const eliteRoom = eliteRooms[ei];
    if (eliteRoom === undefined) continue;
    if (eliteRoomHasNode[ei] !== 1) {
      errors.push(
        `Elite room #${formatValue(eliteRoom.id)} has no corresponding EliteTrialNode inside its bounds`,
      );
    }
  }

  const eliteTrialInRoomIdx = findPointsContainingKindRoom(
    'elite',
    eliteRooms,
    eliteTrialPoints,
  );
  for (let ei = 0; ei < validEliteTrialEntries.length; ei++) {
    const entry = validEliteTrialEntries[ei];
    if (entry === undefined) continue;
    if ((eliteTrialInRoomIdx[ei] ?? -1) < 0) {
      errors.push(
        `Elite trial ${entry.idLabel} at (${formatValue(entry.pos.x)}, ${formatValue(entry.pos.y)}) is not placed inside any elite room`,
      );
    }
  }

  // Optional side-chamber topology invariant: removing any valid 'elite' room's
  // interior tiles (or all valid 'elite' rooms jointly when >= 2 exist, or all
  // active traps + valid 'elite' rooms jointly when traps require a bypass) must
  // still keep spawnRoom connected to stairsPos, all mandatory non-elite POIs,
  // and all other non-excluded rooms.
  if (
    gridUsable &&
    rooms.length >= 2 &&
    eliteRooms.length > 0 &&
    uniqueSpawnRoomForEntities !== undefined &&
    isRoomGeometryValid(uniqueSpawnRoomForEntities)
  ) {
    const validEliteRooms: RoomSnapshot[] = [];
    const validEliteGlobalIndices: number[] = [];
    for (let ei = 0; ei < eliteRooms.length; ei++) {
      const r = eliteRooms[ei];
      if (r !== undefined && isRoomGeometryValid(r)) {
        validEliteRooms.push(r);
        validEliteGlobalIndices.push(eliteRoomGlobalIndices[ei] ?? -1);
      }
    }
    if (validEliteRooms.length > 0) {
      const stairsIdx =
        stairsInBounds && stairsPos !== null
          ? stairsPos.y * width + stairsPos.x
          : -1;
      const stairsWalkable =
        stairsIdx >= 0 && stairsPos !== null && isWalkableTile(tiles[stairsIdx]);
      // Fast path: when playerPos reaches stairsPos, `dist` already identifies the
      // exact connected component containing stairsPos; otherwise BFS from stairsPos.
      const connectedToStairs =
        stairsWalkable && stairsPos !== null
          ? (dist[stairsIdx] ?? -1) >= 0
            ? dist
            : computeBfsDistances(width, height, tiles, stairsPos)
          : null;

      let spawnOriginLastScanned = 0;
      const findSpawnOriginWithCond = (
        cond: (sIdx: number) => boolean,
      ): Point | undefined => {
        spawnOriginLastScanned = 0;
        if (
          uniqueSpawnRoomForEntities.center !== null &&
          isPointInBounds(uniqueSpawnRoomForEntities.center, width, height)
        ) {
          spawnOriginLastScanned += 1;
          const scIdx =
            uniqueSpawnRoomForEntities.center.y * width +
            uniqueSpawnRoomForEntities.center.x;
          if (isWalkableTile(tiles[scIdx]) && cond(scIdx)) {
            return uniqueSpawnRoomForEntities.center;
          }
        }
        const sx0: number = Math.max(0, uniqueSpawnRoomForEntities.x);
        const sy0: number = Math.max(0, uniqueSpawnRoomForEntities.y);
        const sx1: number = Math.min(
          width,
          uniqueSpawnRoomForEntities.x + uniqueSpawnRoomForEntities.width,
        );
        const sy1: number = Math.min(
          height,
          uniqueSpawnRoomForEntities.y + uniqueSpawnRoomForEntities.height,
        );
        for (let y: number = sy0; y < sy1; y++) {
          const rowOffset: number = y * width;
          for (let x: number = sx0; x < sx1; x++) {
            spawnOriginLastScanned += 1;
            const sIdx: number = rowOffset + x;
            if (isWalkableTile(tiles[sIdx]) && cond(sIdx)) {
              return { x, y };
            }
          }
        }
        return undefined;
      };

      const unmaskedSpawnOrigin =
        (connectedToStairs !== null
          ? findSpawnOriginWithCond((sIdx) => (connectedToStairs[sIdx] ?? -1) >= 0)
          : undefined) ?? findSpawnOriginWithCond(() => true);

      if (unmaskedSpawnOrigin !== undefined) {
        const unmaskedOriginIdx =
          unmaskedSpawnOrigin.y * width + unmaskedSpawnOrigin.x;
        const baseSpawnDist =
          (dist[unmaskedOriginIdx] ?? -1) >= 0
            ? dist
            : connectedToStairs !== null &&
                (connectedToStairs[unmaskedOriginIdx] ?? -1) >= 0
              ? connectedToStairs
              : computeBfsDistances(width, height, tiles, unmaskedSpawnOrigin);

        let baseRoomReached: Uint8Array | null = null;
        if (tileRoomIndex !== null) {
          baseRoomReached = new Uint8Array(rooms.length);
          for (let i = 0; i < expectedTiles; i++) {
            if ((baseSpawnDist[i] ?? -1) >= 0 && isWalkableTile(tiles[i])) {
              const rIdx = tileRoomIndex[i] ?? -1;
              if (rIdx >= 0) {
                baseRoomReached[rIdx] = 1;
              }
            }
          }
        }

        let eliteBypassBfsChecks = 0;
        let eliteBypassBfsVisits = 0;
        let eliteBypassErrorCount = 0;
        let eliteBypassTruncated = false;

        const maxElitePaintArea = Math.max(expectedTiles * 2, 2_000_000);
        const psStride = width + 1;
        const directScanPromoteThreshold = Math.max(256, expectedTiles >>> 2);
        let eliteTargetRoomScanBudget = Math.max(expectedTiles * 2, 2_000_000);
        let eliteTargetRoomScanTruncated = false;

        let distReachPrefixSum: Int32Array | null = null;
        let distReachPrefixSumSource: Int32Array | null = null;
        let distDirectScanSource: Int32Array | null = null;
        let distDirectScanCells = 0;

        let epochReachPrefixSum: Int32Array | null = null;
        let epochReachPrefixSumEpoch = 0;
        let epochDirectScanEpoch = 0;
        let epochDirectScanCells = 0;

        const markEliteTargetRoomScanTruncated = (): void => {
          if (!eliteBypassTruncated) {
            eliteBypassTruncated = true;
            errors.push(
              'Elite room bypass checks truncated: overlapping room reachability scan exceeded tile budget',
            );
          }
        };

        const queryPrefixSumRect = (
          ps: Int32Array,
          rx0: number,
          ry0: number,
          rx1: number,
          ry1: number,
        ): boolean => {
          if (rx1 <= rx0 || ry1 <= ry0) {
            return false;
          }
          const sum =
            (ps[ry1 * psStride + rx1] ?? 0) -
            (ps[ry0 * psStride + rx1] ?? 0) -
            (ps[ry1 * psStride + rx0] ?? 0) +
            (ps[ry0 * psStride + rx0] ?? 0);
          return sum > 0;
        };

        const buildDistReachPrefixSum = (distArr: Int32Array): Int32Array => {
          if (distReachPrefixSum === null) {
            distReachPrefixSum = new Int32Array((width + 1) * (height + 1));
          }
          const ps = distReachPrefixSum;
          ps.fill(0, 0, psStride);
          for (let y = 0; y < height; y++) {
            const rowOffset = y * width;
            const prevPsRow = y * psStride;
            const curPsRow = (y + 1) * psStride;
            ps[curPsRow] = 0;
            let rowSum = 0;
            for (let x = 0; x < width; x++) {
              const idx = rowOffset + x;
              if (isWalkableTile(tiles[idx]) && (distArr[idx] ?? -1) >= 0) {
                rowSum += 1;
              }
              ps[curPsRow + x + 1] = (ps[prevPsRow + x + 1] ?? 0) + rowSum;
            }
          }
          distReachPrefixSumSource = distArr;
          return ps;
        };

        const buildEpochReachPrefixSum = (
          visitEpoch: Int32Array,
          reachEpoch: number,
        ): Int32Array => {
          if (epochReachPrefixSum === null) {
            epochReachPrefixSum = new Int32Array((width + 1) * (height + 1));
          }
          const ps = epochReachPrefixSum;
          ps.fill(0, 0, psStride);
          for (let y = 0; y < height; y++) {
            const rowOffset = y * width;
            const prevPsRow = y * psStride;
            const curPsRow = (y + 1) * psStride;
            ps[curPsRow] = 0;
            let rowSum = 0;
            for (let x = 0; x < width; x++) {
              const idx = rowOffset + x;
              if (isWalkableTile(tiles[idx]) && visitEpoch[idx] === reachEpoch) {
                rowSum += 1;
              }
              ps[curPsRow + x + 1] = (ps[prevPsRow + x + 1] ?? 0) + rowSum;
            }
          }
          epochReachPrefixSumEpoch = reachEpoch;
          return ps;
        };

        const hasReachableRoomTile = (
          room: RoomSnapshot,
          distArr: Int32Array | null,
          useEliteBudget: boolean,
        ): boolean => {
          if (distArr === null) {
            return false;
          }
          if (room.center !== null && isPointInBounds(room.center, width, height)) {
            const cIdx = room.center.y * width + room.center.x;
            if (isWalkableTile(tiles[cIdx]) && (distArr[cIdx] ?? -1) >= 0) {
              return true;
            }
          }
          const rx0 = Math.max(0, room.x);
          const ry0 = Math.max(0, room.y);
          const rx1 = Math.min(width, room.x + room.width);
          const ry1 = Math.min(height, room.y + room.height);
          if (rx1 <= rx0 || ry1 <= ry0) {
            return false;
          }
          if (tileRoomIndex === null) {
            if (
              distReachPrefixSum !== null &&
              distReachPrefixSumSource === distArr
            ) {
              return queryPrefixSumRect(distReachPrefixSum, rx0, ry0, rx1, ry1);
            }
            if (distDirectScanSource !== distArr) {
              distDirectScanSource = distArr;
              distDirectScanCells = 0;
            }
            let promoted = false;
            for (let ry = ry0; ry < ry1 && !promoted; ry++) {
              const rowOffset = ry * width;
              for (let rx = rx0; rx < rx1; rx++) {
                if (useEliteBudget) {
                  if (eliteTargetRoomScanBudget <= 0) {
                    eliteTargetRoomScanTruncated = true;
                    return false;
                  }
                  eliteTargetRoomScanBudget -= 1;
                }
                distDirectScanCells += 1;
                const rIdx = rowOffset + rx;
                if (isWalkableTile(tiles[rIdx]) && (distArr[rIdx] ?? -1) >= 0) {
                  return true;
                }
                if (distDirectScanCells >= directScanPromoteThreshold) {
                  promoted = true;
                  break;
                }
              }
            }
            if (promoted) {
              if (useEliteBudget) {
                if (eliteTargetRoomScanBudget <= 0) {
                  eliteTargetRoomScanTruncated = true;
                  return false;
                }
                eliteTargetRoomScanBudget -= expectedTiles;
              }
              const ps = buildDistReachPrefixSum(distArr);
              return queryPrefixSumRect(ps, rx0, ry0, rx1, ry1);
            }
            return false;
          }
          for (let ry = ry0; ry < ry1; ry++) {
            const rowOffset = ry * width;
            for (let rx = rx0; rx < rx1; rx++) {
              const rIdx = rowOffset + rx;
              if (isWalkableTile(tiles[rIdx]) && (distArr[rIdx] ?? -1) >= 0) {
                return true;
              }
            }
          }
          return false;
        };

        const isRoomReachableIn = (
          room: RoomSnapshot,
          distArr: Int32Array | null,
          trapMaskForCenter: Uint8Array | null,
        ): boolean => {
          if (distArr === null) {
            return false;
          }
          if (room.center !== null && isPointInBounds(room.center, width, height)) {
            const cIdx = room.center.y * width + room.center.x;
            if (
              isWalkableTile(tiles[cIdx]) &&
              (baseSpawnDist[cIdx] ?? -1) >= 0 &&
              (trapMaskForCenter === null || trapMaskForCenter[cIdx] === 0)
            ) {
              return (distArr[cIdx] ?? -1) >= 0;
            }
          }
          return hasReachableRoomTile(room, distArr, true);
        };

        interface BypassTarget {
          readonly key: string;
          readonly label: string;
          readonly tileIdx: number;
          readonly roomRef: RoomSnapshot | null;
          readonly roomGlobalIdx: number;
          readonly secretMainNeighborIndices?: readonly number[];
          readonly secretCwIdx?: number;
          readonly isMidRunMobileBoss?: boolean;
        }

        const bypassTargets: BypassTarget[] = [];
        if (stairsWalkable && stairsPos !== null && (baseSpawnDist[stairsIdx] ?? -1) >= 0) {
          bypassTargets.push({
            key: 'stairs',
            label: `stairsPos (${stairsPos.x}, ${stairsPos.y})`,
            tileIdx: stairsIdx,
            roomRef: null,
            roomGlobalIdx: -1,
          });
        }
        for (const { pos, idLabel, index } of validShrineEntries) {
          if (!isPointInBounds(pos, width, height)) {
            continue;
          }
          const idx = pos.y * width + pos.x;
          if (isWalkableTile(tiles[idx]) && (baseSpawnDist[idx] ?? -1) >= 0) {
            bypassTargets.push({
              key: `shrine:${index}`,
              label: `shrine ${idLabel} at (${pos.x}, ${pos.y})`,
              tileIdx: idx,
              roomRef: null,
              roomGlobalIdx: -1,
            });
          }
        }
        for (const { pos, idLabel, index } of validSanctuaryEntries) {
          if (!isPointInBounds(pos, width, height)) {
            continue;
          }
          const idx = pos.y * width + pos.x;
          if (isWalkableTile(tiles[idx]) && (baseSpawnDist[idx] ?? -1) >= 0) {
            bypassTargets.push({
              key: `sanctuary:${index}`,
              label: `sanctuary ${idLabel} at (${pos.x}, ${pos.y})`,
              tileIdx: idx,
              roomRef: null,
              roomGlobalIdx: -1,
            });
          }
        }
        for (const { pos, idLabel, index } of validVaultEntries) {
          if (!isPointInBounds(pos, width, height)) {
            continue;
          }
          const idx = pos.y * width + pos.x;
          if (isWalkableTile(tiles[idx]) && (baseSpawnDist[idx] ?? -1) >= 0) {
            bypassTargets.push({
              key: `vault:${index}`,
              label: `vault ${idLabel} at (${pos.x}, ${pos.y})`,
              tileIdx: idx,
              roomRef: null,
              roomGlobalIdx: -1,
            });
          }
        }
        for (let ai = 0; ai < validAltarEntries.length; ai++) {
          const entry = validAltarEntries[ai];
          if (entry === undefined) continue;
          const { pos, used, idLabel } = entry;
          if (used !== false || !isPointInBounds(pos, width, height)) {
            continue;
          }
          const idx = pos.y * width + pos.x;
          if (isWalkableTile(tiles[idx]) && (baseSpawnDist[idx] ?? -1) >= 0) {
            bypassTargets.push({
              key: `altar:${ai}`,
              label: `unused altar ${idLabel} at (${pos.x}, ${pos.y})`,
              tileIdx: idx,
              roomRef: null,
              roomGlobalIdx: -1,
            });
          }
        }
        for (const entry of parsedSecretRooms) {
          if (entry.claimed !== false) {
            continue;
          }
          if (entry.revealed === true) {
            if (
              entry.pos !== null &&
              entry.posIdx >= 0 &&
              isWalkableTile(tiles[entry.posIdx]) &&
              (baseSpawnDist[entry.posIdx] ?? -1) >= 0
            ) {
              bypassTargets.push({
                key: `secret:${entry.si}`,
                label: `secret room ${entry.idLabel} at (${entry.pos.x}, ${entry.pos.y})`,
                tileIdx: entry.posIdx,
                roomRef: null,
                roomGlobalIdx: -1,
              });
            }
          } else if (
            entry.revealed === false &&
            entry.cwPos !== null &&
            secretChamberOwnerIdx !== null &&
            secretCrackedWallOwnerIdx !== null
          ) {
            const mainNeighborIndices: number[] = [];
            for (let dir = 0; dir < 4; dir++) {
              const nx: number = entry.cwPos.x + (CARDINAL_DX[dir] ?? 0);
              const ny: number = entry.cwPos.y + (CARDINAL_DY[dir] ?? 0);
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
                continue;
              }
              const nIdx: number = ny * width + nx;
              if (
                (secretChamberOwnerIdx[nIdx] ?? -1) === -1 &&
                (secretCrackedWallOwnerIdx[nIdx] ?? -1) === -1 &&
                isWalkableTile(tiles[nIdx]) &&
                (baseSpawnDist[nIdx] ?? -1) >= 0
              ) {
                mainNeighborIndices.push(nIdx);
              }
            }
            if (mainNeighborIndices.length > 0) {
              bypassTargets.push({
                key: `secret:${entry.si}`,
                label: `secret room ${entry.idLabel} crackedWallPos (${entry.cwPos.x}, ${entry.cwPos.y})`,
                tileIdx: -1,
                roomRef: null,
                roomGlobalIdx: -1,
                secretMainNeighborIndices: mainNeighborIndices,
                secretCwIdx: entry.cwIdx,
              });
            }
          }
        }
        const isMidRunMobileBoss =
          allowBossOutsideStairs && allowPlayerOutsideSpawn;
        for (const { pos, idLabel, index, isUnresolvedBoss } of validEncounterEntries) {
          if (!isUnresolvedBoss || !isPointInBounds(pos, width, height)) {
            continue;
          }
          const idx = pos.y * width + pos.x;
          if (isWalkableTile(tiles[idx]) && (baseSpawnDist[idx] ?? -1) >= 0) {
            bypassTargets.push({
              key: `boss:${index}`,
              label: `unresolved boss encounter ${idLabel} at (${pos.x}, ${pos.y})`,
              tileIdx: idx,
              roomRef: null,
              roomGlobalIdx: -1,
              isMidRunMobileBoss,
            });
          }
        }
        for (let ri = 0; ri < rooms.length; ri++) {
          const room = rooms[ri];
          if (room === undefined || !isRoomGeometryValid(room)) continue;
          let roomHasBaseReachable = false;
          if (baseRoomReached !== null) {
            roomHasBaseReachable = baseRoomReached[ri] === 1;
            if (
              !roomHasBaseReachable &&
              room.center !== null &&
              isPointInBounds(room.center, width, height)
            ) {
              const cIdx = room.center.y * width + room.center.x;
              if (isWalkableTile(tiles[cIdx]) && (baseSpawnDist[cIdx] ?? -1) >= 0) {
                roomHasBaseReachable = true;
              }
            }
          } else {
            roomHasBaseReachable = hasReachableRoomTile(room, baseSpawnDist, false);
          }
          if (roomHasBaseReachable) {
            bypassTargets.push({
              key: `room:${ri}`,
              label: `room #${formatValue(room.id)} (${formatValue(room.kind)})`,
              tileIdx: -1,
              roomRef: room,
              roomGlobalIdx: ri,
            });
          }
        }

        const isTargetReachableIn = (
          target: BypassTarget,
          distArr: Int32Array | null,
          trapMaskForCenter: Uint8Array | null,
          blockedMaskForSecretCw: Uint8Array | null,
        ): boolean => {
          if (distArr === null) {
            return false;
          }
          if (target.roomRef !== null) {
            return isRoomReachableIn(target.roomRef, distArr, trapMaskForCenter);
          }
          if (target.secretMainNeighborIndices !== undefined) {
            if (
              blockedMaskForSecretCw !== null &&
              target.secretCwIdx !== undefined &&
              target.secretCwIdx >= 0 &&
              blockedMaskForSecretCw[target.secretCwIdx] === 1
            ) {
              return false;
            }
            for (const nIdx of target.secretMainNeighborIndices) {
              if ((distArr[nIdx] ?? -1) >= 0) {
                return true;
              }
            }
            return false;
          }
          return (distArr[target.tileIdx] ?? -1) >= 0;
        };

        // Epoch-stamped reusable scratch BFS for elite-bypass checks (O(1) clear,
        // zero per-iteration 8MB Int32Array allocations, O(1) room reachability on disjoint rooms).
        let roomReachedEpoch: Int32Array | null = null;
        const runEliteEpochBfs = (
          start: Point | undefined,
          blockedMask: Uint8Array,
          visitBudget: number,
        ): {
          readonly epoch: number;
          readonly visits: number;
          readonly budgetExceeded: boolean;
        } => {
          if (start === undefined || !isPointInBounds(start, width, height)) {
            return { epoch: 0, visits: 0, budgetExceeded: false };
          }
          const startIdx = start.y * width + start.x;
          if (!isWalkableTile(tiles[startIdx]) || blockedMask[startIdx] === 1) {
            return { epoch: 0, visits: 0, budgetExceeded: false };
          }
          const scratch = getSharedBfsScratch();
          const epoch = advanceScratchEpoch(scratch);
          const visitEpoch = scratch.visitEpoch;
          const queue = scratch.queue;
          if (tileRoomIndex !== null && roomReachedEpoch === null) {
            roomReachedEpoch = new Int32Array(rooms.length);
          }
          if (roomReachedEpoch !== null && epoch === 1) {
            roomReachedEpoch.fill(0);
          }
          if (epoch === 1) {
            epochReachPrefixSumEpoch = 0;
            epochDirectScanEpoch = 0;
            epochDirectScanCells = 0;
          }

          let head = 0;
          let tail = 0;
          let visits = 1;
          visitEpoch[startIdx] = epoch;
          queue[tail++] = startIdx;
          if (tileRoomIndex !== null && roomReachedEpoch !== null) {
            const sRoom = tileRoomIndex[startIdx] ?? -1;
            if (sRoom >= 0) {
              roomReachedEpoch[sRoom] = epoch;
            }
          }

          while (head < tail) {
            const cur = queue[head++];
            if (cur === undefined) break;
            const cx = cur % width;
            const cy = Math.trunc(cur / width);
            for (let dir = 0; dir < 4; dir++) {
              const nx = cx + (CARDINAL_DX[dir] ?? 0);
              const ny = cy + (CARDINAL_DY[dir] ?? 0);
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
              const nIdx = ny * width + nx;
              if (visitEpoch[nIdx] === epoch || blockedMask[nIdx] === 1) {
                continue;
              }
              if (!isWalkableTile(tiles[nIdx])) {
                continue;
              }
              visitEpoch[nIdx] = epoch;
              queue[tail++] = nIdx;
              visits += 1;
              if (tileRoomIndex !== null && roomReachedEpoch !== null) {
                const nRoom = tileRoomIndex[nIdx] ?? -1;
                if (nRoom >= 0) {
                  roomReachedEpoch[nRoom] = epoch;
                }
              }
              if (visitBudget > 0 && visits >= visitBudget) {
                return { epoch, visits, budgetExceeded: true };
              }
            }
          }

          return { epoch, visits, budgetExceeded: false };
        };

        const isTargetReachableInEpoch = (
          target: BypassTarget,
          reachEpoch: number,
          trapMaskForCenter: Uint8Array | null,
          blockedMaskForSecretCw: Uint8Array | null,
        ): boolean => {
          if (reachEpoch <= 0 || sharedBfsScratch === null) {
            return false;
          }
          const visitEpoch = sharedBfsScratch.visitEpoch;
          if (target.roomRef !== null) {
            const room = target.roomRef;
            if (room.center !== null && isPointInBounds(room.center, width, height)) {
              const cIdx = room.center.y * width + room.center.x;
              if (
                isWalkableTile(tiles[cIdx]) &&
                (baseSpawnDist[cIdx] ?? -1) >= 0 &&
                (trapMaskForCenter === null || trapMaskForCenter[cIdx] === 0)
              ) {
                return visitEpoch[cIdx] === reachEpoch;
              }
            }
            if (roomReachedEpoch !== null && target.roomGlobalIdx >= 0) {
              return roomReachedEpoch[target.roomGlobalIdx] === reachEpoch;
            }
            const rx0 = Math.max(0, room.x);
            const ry0 = Math.max(0, room.y);
            const rx1 = Math.min(width, room.x + room.width);
            const ry1 = Math.min(height, room.y + room.height);
            if (rx1 <= rx0 || ry1 <= ry0) {
              return false;
            }
            if (
              epochReachPrefixSum !== null &&
              epochReachPrefixSumEpoch === reachEpoch
            ) {
              return queryPrefixSumRect(epochReachPrefixSum, rx0, ry0, rx1, ry1);
            }
            if (epochDirectScanEpoch !== reachEpoch) {
              epochDirectScanEpoch = reachEpoch;
              epochDirectScanCells = 0;
            }
            let promoted = false;
            for (let ry = ry0; ry < ry1 && !promoted; ry++) {
              const rowOffset = ry * width;
              for (let rx = rx0; rx < rx1; rx++) {
                if (eliteTargetRoomScanBudget <= 0) {
                  eliteTargetRoomScanTruncated = true;
                  return true;
                }
                eliteTargetRoomScanBudget -= 1;
                eliteBypassBfsVisits += 1;
                epochDirectScanCells += 1;
                const rIdx = rowOffset + rx;
                if (isWalkableTile(tiles[rIdx]) && visitEpoch[rIdx] === reachEpoch) {
                  return true;
                }
                if (epochDirectScanCells >= directScanPromoteThreshold) {
                  promoted = true;
                  break;
                }
              }
            }
            if (promoted) {
              if (eliteTargetRoomScanBudget <= 0) {
                eliteTargetRoomScanTruncated = true;
                return true;
              }
              eliteTargetRoomScanBudget -= expectedTiles;
              eliteBypassBfsVisits += expectedTiles;
              const ps = buildEpochReachPrefixSum(visitEpoch, reachEpoch);
              return queryPrefixSumRect(ps, rx0, ry0, rx1, ry1);
            }
            return false;
          }
          if (target.secretMainNeighborIndices !== undefined) {
            if (
              blockedMaskForSecretCw !== null &&
              target.secretCwIdx !== undefined &&
              target.secretCwIdx >= 0 &&
              blockedMaskForSecretCw[target.secretCwIdx] === 1
            ) {
              return false;
            }
            for (const nIdx of target.secretMainNeighborIndices) {
              if (visitEpoch[nIdx] === reachEpoch) {
                return true;
              }
            }
            return false;
          }
          return visitEpoch[target.tileIdx] === reachEpoch;
        };

        const findSpawnOriginForMask = (
          blockedMask: Uint8Array,
        ): Point | undefined => {
          if (blockedMask[unmaskedOriginIdx] === 0) {
            spawnOriginLastScanned = 0;
            return unmaskedSpawnOrigin;
          }
          return findSpawnOriginWithCond(
            (sIdx) => (baseSpawnDist[sIdx] ?? -1) >= 0 && blockedMask[sIdx] === 0,
          );
        };

        const getClippedRoomArea = (room: RoomSnapshot): number => {
          const ex0 = Math.max(0, room.x);
          const ey0 = Math.max(0, room.y);
          const ex1 = Math.min(width, room.x + room.width);
          const ey1 = Math.min(height, room.y + room.height);
          return ex1 > ex0 && ey1 > ey0 ? (ex1 - ex0) * (ey1 - ey0) : 0;
        };

        const markRoomOnMask = (mask: Uint8Array, room: RoomSnapshot): void => {
          const ex0 = Math.max(0, room.x);
          const ey0 = Math.max(0, room.y);
          const ex1 = Math.min(width, room.x + room.width);
          const ey1 = Math.min(height, room.y + room.height);
          for (let y = ey0; y < ey1; y++) {
            const rowOffset = y * width;
            for (let x = ex0; x < ex1; x++) {
              mask[rowOffset + x] = 1;
            }
          }
        };

        const clearRoomOnMask = (mask: Uint8Array, room: RoomSnapshot): void => {
          const ex0 = Math.max(0, room.x);
          const ey0 = Math.max(0, room.y);
          const ex1 = Math.min(width, room.x + room.width);
          const ey1 = Math.min(height, room.y + room.height);
          for (let y = ey0; y < ey1; y++) {
            const rowOffset = y * width;
            for (let x = ex0; x < ex1; x++) {
              mask[rowOffset + x] = 0;
            }
          }
        };

        // 1-Tile Cyclic Ring Connectivity Theorem:
        // If `unmaskedSpawnOrigin` lies outside `eliteRoom` and every base-reachable
        // doorway tile adjacent to `eliteRoom` belongs to at most ONE contiguous
        // 4-connected walkable arc along the 1-tile perimeter ring surrounding
        // `eliteRoom`, then masking `eliteRoom` CANNOT disconnect any tile outside
        // `eliteRoom` from `unmaskedSpawnOrigin`. Only non-self targets lying inside
        // `eliteRoom` itself can be blocked.
        const canEliteRoomAvoidDisconnectingExterior = (
          eliteRoom: RoomSnapshot,
        ): boolean => {
          const ex0 = Math.max(0, eliteRoom.x);
          const ey0 = Math.max(0, eliteRoom.y);
          const ex1 = Math.min(width, eliteRoom.x + eliteRoom.width);
          const ey1 = Math.min(height, eliteRoom.y + eliteRoom.height);
          if (ex1 <= ex0 || ey1 <= ey0) {
            return true;
          }

          let stepIdx = 0;
          let inRun = false;
          let runHasDoor = false;
          let firstPassable = false;
          let firstRunClosed = false;
          let firstRunHasDoor = false;
          let closedDoorArcs = 0;

          const visitRingCell = (
            rx: number,
            ry: number,
            isCorner: boolean,
            inX: number,
            inY: number,
          ): void => {
            let passable = false;
            let isDoorway = false;
            if (rx >= 0 && rx < width && ry >= 0 && ry < height) {
              const rIdx = ry * width + rx;
              if (isWalkableTile(tiles[rIdx]) && (baseSpawnDist[rIdx] ?? -1) >= 0) {
                passable = true;
                if (!isCorner) {
                  const inIdx = inY * width + inX;
                  if (
                    isWalkableTile(tiles[inIdx]) &&
                    (baseSpawnDist[inIdx] ?? -1) >= 0
                  ) {
                    isDoorway = true;
                  }
                }
              }
            }
            if (stepIdx === 0) {
              firstPassable = passable;
            }
            stepIdx += 1;
            if (passable) {
              if (!inRun) {
                inRun = true;
                runHasDoor = isDoorway;
              } else if (isDoorway) {
                runHasDoor = true;
              }
            } else {
              if (inRun) {
                if (!firstRunClosed) {
                  firstRunHasDoor = runHasDoor;
                } else if (runHasDoor) {
                  closedDoorArcs += 1;
                }
                inRun = false;
                runHasDoor = false;
              }
              firstRunClosed = true;
            }
          };

          // Top strip left-to-right, then top-right corner
          for (let x = ex0; x < ex1; x++) {
            visitRingCell(x, ey0 - 1, false, x, ey0);
          }
          visitRingCell(ex1, ey0 - 1, true, 0, 0);
          // Right strip top-to-bottom, then bottom-right corner
          for (let y = ey0; y < ey1; y++) {
            visitRingCell(ex1, y, false, ex1 - 1, y);
          }
          visitRingCell(ex1, ey1, true, 0, 0);
          // Bottom strip right-to-left, then bottom-left corner
          for (let x = ex1 - 1; x >= ex0; x--) {
            visitRingCell(x, ey1, false, x, ey1 - 1);
          }
          visitRingCell(ex0 - 1, ey1, true, 0, 0);
          // Left strip bottom-to-top, then top-left corner
          for (let y = ey1 - 1; y >= ey0; y--) {
            visitRingCell(ex0 - 1, y, false, ex0, y);
          }
          visitRingCell(ex0 - 1, ey0 - 1, true, 0, 0);

          if (!firstRunClosed) {
            return true;
          }
          let totalDoorArcs = closedDoorArcs;
          if (inRun) {
            if (firstPassable) {
              if (firstRunHasDoor || runHasDoor) {
                totalDoorArcs += 1;
              }
            } else {
              if (firstRunHasDoor) totalDoorArcs += 1;
              if (runHasDoor) totalDoorArcs += 1;
            }
          } else if (firstRunHasDoor) {
            totalDoorArcs += 1;
          }
          return totalDoorArcs <= 1;
        };

        // Pre-index any non-self bypass targets that sit directly inside an elite room
        // (for O(1) exact reporting when the Ring Connectivity Theorem skips BFS).
        let eliteRoomContainedTargets: Map<number, BypassTarget[]> | null = null;
        if (tileRoomIndex !== null) {
          eliteRoomContainedTargets = new Map<number, BypassTarget[]>();
          const pushContained = (rIdx: number, target: BypassTarget): void => {
            if (rIdx < 0 || rooms[rIdx]?.kind !== 'elite') return;
            let list = eliteRoomContainedTargets?.get(rIdx);
            if (list === undefined) {
              list = [];
              eliteRoomContainedTargets?.set(rIdx, list);
            }
            list.push(target);
          };
          for (const target of bypassTargets) {
            if (target.roomRef !== null) {
              const room = target.roomRef;
              if (room.center !== null && isPointInBounds(room.center, width, height)) {
                const cIdx = room.center.y * width + room.center.x;
                if (isWalkableTile(tiles[cIdx]) && (baseSpawnDist[cIdx] ?? -1) >= 0) {
                  const cRoomIdx = tileRoomIndex[cIdx] ?? -1;
                  if (cRoomIdx >= 0 && cRoomIdx !== target.roomGlobalIdx) {
                    pushContained(cRoomIdx, target);
                  }
                }
              }
            } else if (target.secretMainNeighborIndices !== undefined) {
              let cwRoomIdx = -1;
              if (
                target.secretCwIdx !== undefined &&
                target.secretCwIdx >= 0 &&
                target.secretCwIdx < expectedTiles
              ) {
                cwRoomIdx = tileRoomIndex[target.secretCwIdx] ?? -1;
                if (cwRoomIdx >= 0) {
                  pushContained(cwRoomIdx, target);
                }
              }
              let commonNeighborRoom = -2;
              for (const nIdx of target.secretMainNeighborIndices) {
                const nRoom = tileRoomIndex[nIdx] ?? -1;
                if (commonNeighborRoom === -2) {
                  commonNeighborRoom = nRoom;
                } else if (commonNeighborRoom !== nRoom) {
                  commonNeighborRoom = -1;
                  break;
                }
              }
              if (commonNeighborRoom >= 0 && commonNeighborRoom !== cwRoomIdx) {
                pushContained(commonNeighborRoom, target);
              }
            } else if (
              target.tileIdx >= 0 &&
              target.tileIdx < expectedTiles &&
              target.isMidRunMobileBoss !== true
            ) {
              const tRoomIdx = tileRoomIndex[target.tileIdx] ?? -1;
              if (tRoomIdx >= 0) {
                pushContained(tRoomIdx, target);
              }
            }
          }
        }

        const validEliteRoomSet = new Set<RoomSnapshot>(validEliteRooms);
        const eliteMask = new Uint8Array(expectedTiles);
        const individuallyBlockedByElite = new Set<string>();
        const blockedByElite = new Set<string>();

        const recordEliteBypassError = (msg: string): boolean => {
          if (eliteBypassErrorCount >= MAX_RECORDED_ELITE_BYPASS_ERRORS) {
            if (!eliteBypassTruncated) {
              eliteBypassTruncated = true;
              errors.push(
                `Elite room bypass checks truncated after ${MAX_RECORDED_ELITE_BYPASS_ERRORS} violations`,
              );
            }
            return true;
          }
          eliteBypassErrorCount += 1;
          errors.push(msg);
          return false;
        };

        let individualElitePaintArea = 0;
        for (let ei = 0; ei < validEliteRooms.length; ei++) {
          const eliteRoom = validEliteRooms[ei];
          if (eliteRoom === undefined) continue;
          const erGlobalIdx = validEliteGlobalIndices[ei] ?? -1;

          if (
            tileRoomIndex !== null &&
            erGlobalIdx >= 0 &&
            !isPointInRoom(unmaskedSpawnOrigin, eliteRoom) &&
            canEliteRoomAvoidDisconnectingExterior(eliteRoom)
          ) {
            const directTargets = eliteRoomContainedTargets?.get(erGlobalIdx);
            if (directTargets !== undefined) {
              for (const target of directTargets) {
                individuallyBlockedByElite.add(target.key);
                blockedByElite.add(target.key);
                if (
                  recordEliteBypassError(
                    `Elite room #${formatValue(eliteRoom.id)} blocks the critical path between spawn room #${formatValue(uniqueSpawnRoomForEntities.id)} and ${target.label}`,
                  )
                ) {
                  break;
                }
              }
            }
            if (eliteBypassTruncated) {
              break;
            }
            continue;
          }

          if (
            eliteBypassBfsChecks >= MAX_ELITE_BYPASS_BFS_CHECKS ||
            (eliteBypassBfsChecks >= 2 &&
              eliteBypassBfsVisits >= MAX_ELITE_BYPASS_BFS_VISITS)
          ) {
            eliteBypassTruncated = true;
            errors.push(
              `Elite room bypass checks truncated after ${eliteBypassBfsChecks} BFS check(s) (${eliteBypassBfsVisits} tile visits)`,
            );
            break;
          }

          const eliteRoomPaintCost = getClippedRoomArea(eliteRoom) * 2;
          if (
            eliteBypassBfsChecks > 0 &&
            individualElitePaintArea + eliteRoomPaintCost > maxElitePaintArea
          ) {
            eliteBypassTruncated = true;
            errors.push(
              `Elite room bypass checks truncated after ${eliteBypassBfsChecks} BFS check(s): overlapping elite room paint area exceeds grid budget`,
            );
            break;
          }
          individualElitePaintArea += eliteRoomPaintCost;

          markRoomOnMask(eliteMask, eliteRoom);
          const spawnOrigin = findSpawnOriginForMask(eliteMask);
          individualElitePaintArea += spawnOriginLastScanned;
          const visitBudget =
            eliteBypassBfsChecks < 2
              ? 0
              : Math.max(1, MAX_ELITE_BYPASS_BFS_VISITS - eliteBypassBfsVisits);
          const bfsRes = runEliteEpochBfs(spawnOrigin, eliteMask, visitBudget);
          eliteBypassBfsChecks += 1;
          eliteBypassBfsVisits += bfsRes.visits;

          if (bfsRes.budgetExceeded) {
            clearRoomOnMask(eliteMask, eliteRoom);
            eliteBypassTruncated = true;
            errors.push(
              `Elite room bypass checks truncated after ${eliteBypassBfsChecks} BFS check(s) (${eliteBypassBfsVisits} tile visits)`,
            );
            break;
          }

          for (const target of bypassTargets) {
            if (target.roomRef === eliteRoom) {
              continue;
            }
            if (
              target.isMidRunMobileBoss === true &&
              target.tileIdx >= 0 &&
              eliteMask[target.tileIdx] === 1
            ) {
              continue;
            }
            const targetReachable = isTargetReachableInEpoch(
              target,
              bfsRes.epoch,
              null,
              eliteMask,
            );
            if (eliteTargetRoomScanTruncated) {
              markEliteTargetRoomScanTruncated();
              break;
            }
            if (!targetReachable) {
              individuallyBlockedByElite.add(target.key);
              blockedByElite.add(target.key);
              if (
                recordEliteBypassError(
                  `Elite room #${formatValue(eliteRoom.id)} blocks the critical path between spawn room #${formatValue(uniqueSpawnRoomForEntities.id)} and ${target.label}`,
                )
              ) {
                break;
              }
            }
          }

          clearRoomOnMask(eliteMask, eliteRoom);
          if (eliteBypassTruncated) {
            break;
          }
        }

        const needJointMultiElite =
          !eliteBypassTruncated && validEliteRooms.length >= 2;
        const needJointTrapElite =
          !eliteBypassTruncated &&
          !allowTrapOnCriticalPath &&
          activeTrapIndices.length > 0 &&
          activeTrapMask !== null;

        let allEliteMaskReady = false;
        if (needJointMultiElite || needJointTrapElite) {
          let totalEliteArea = 0;
          let eliteAreaExceeded = false;
          for (const eliteRoom of validEliteRooms) {
            const roomArea = getClippedRoomArea(eliteRoom);
            if (roomArea > 0) {
              totalEliteArea += roomArea;
              if (totalEliteArea > maxElitePaintArea) {
                eliteAreaExceeded = true;
                break;
              }
            }
          }
          if (eliteAreaExceeded) {
            eliteBypassTruncated = true;
            errors.push(
              `Elite room joint bypass checks truncated: overlapping elite room area exceeds grid budget`,
            );
          } else {
            for (const eliteRoom of validEliteRooms) {
              markRoomOnMask(eliteMask, eliteRoom);
            }
            allEliteMaskReady = true;
          }
        }

        const eliteRoomIdsLabel =
          validEliteRooms.length <= MAX_ELITE_IDS_IN_LABEL
            ? validEliteRooms.map((r) => `#${formatValue(r.id)}`).join(', ')
            : `${validEliteRooms
                .slice(0, MAX_ELITE_IDS_IN_LABEL)
                .map((r) => `#${formatValue(r.id)}`)
                .join(', ')}, ... (+${validEliteRooms.length - MAX_ELITE_IDS_IN_LABEL} more)`;

        // Joint optionality check when multiple 'elite' rooms exist: catches
        // parallel-bridge layouts where removing any single elite room still leaves
        // another elite room as the only remaining path to a target. Per-target
        // tracking ensures an individual block on one target never masks a joint
        // block on another target.
        if (allEliteMaskReady && validEliteRooms.length >= 2 && !eliteBypassTruncated) {
          const jointOrigin = findSpawnOriginForMask(eliteMask);
          const jointRes = runEliteEpochBfs(jointOrigin, eliteMask, 0);
          for (const target of bypassTargets) {
            if (target.roomRef !== null && validEliteRoomSet.has(target.roomRef)) {
              continue;
            }
            if (
              target.isMidRunMobileBoss === true &&
              target.tileIdx >= 0 &&
              eliteMask[target.tileIdx] === 1
            ) {
              continue;
            }
            const targetReachable = isTargetReachableInEpoch(
              target,
              jointRes.epoch,
              null,
              eliteMask,
            );
            if (eliteTargetRoomScanTruncated) {
              markEliteTargetRoomScanTruncated();
              break;
            }
            if (!targetReachable) {
              blockedByElite.add(target.key);
              if (!individuallyBlockedByElite.has(target.key)) {
                if (
                  recordEliteBypassError(
                    `Elite rooms (${eliteRoomIdsLabel}) jointly block all non-elite critical paths between spawn room #${formatValue(uniqueSpawnRoomForEntities.id)} and ${target.label}`,
                  )
                ) {
                  break;
                }
              }
            }
          }
        }

        // Joint activeTraps U validEliteRooms bypass check: verifies that active
        // traps never block the sole non-elite bypass path to stairsPos, non-elite
        // mandatory POIs, or non-elite rooms (only reporting targets not already
        // disconnected by active traps alone or by elite rooms alone).
        if (
          allEliteMaskReady &&
          !eliteBypassTruncated &&
          !allowTrapOnCriticalPath &&
          activeTrapIndices.length > 0 &&
          activeTrapMask !== null
        ) {
          const jointTrapEliteMask = new Uint8Array(expectedTiles);
          for (let i = 0; i < expectedTiles; i++) {
            if (activeTrapMask[i] === 1 || eliteMask[i] === 1) {
              jointTrapEliteMask[i] = 1;
            }
          }
          const jointTrapEliteOrigin = findSpawnOriginForMask(jointTrapEliteMask);
          const jointTrapEliteRes = runEliteEpochBfs(
            jointTrapEliteOrigin,
            jointTrapEliteMask,
            0,
          );

          let spawnTrapOnlyDist: Int32Array | null | undefined;
          const isReachableWithTrapsOnly = (target: BypassTarget): boolean => {
            if (trapBlockedTargets.has(target.key)) {
              return false;
            }
            if (
              trapFreeDist !== null &&
              (trapFreeDist[unmaskedOriginIdx] ?? -1) >= 0
            ) {
              return isTargetReachableIn(
                target,
                trapFreeDist,
                activeTrapMask,
                activeTrapMask,
              );
            }
            if (spawnTrapOnlyDist === undefined) {
              const trapOnlyOrigin = findSpawnOriginForMask(activeTrapMask);
              spawnTrapOnlyDist =
                trapOnlyOrigin !== undefined
                  ? computeBfsDistances(
                      width,
                      height,
                      tiles,
                      trapOnlyOrigin,
                      activeTrapMask,
                    )
                  : null;
            }
            return isTargetReachableIn(
              target,
              spawnTrapOnlyDist,
              activeTrapMask,
              activeTrapMask,
            );
          };

          for (const target of bypassTargets) {
            if (target.roomRef !== null && validEliteRoomSet.has(target.roomRef)) {
              continue;
            }
            if (
              target.isMidRunMobileBoss === true &&
              target.tileIdx >= 0 &&
              eliteMask[target.tileIdx] === 1
            ) {
              continue;
            }
            const reachableInJoint = isTargetReachableInEpoch(
              target,
              jointTrapEliteRes.epoch,
              activeTrapMask,
              jointTrapEliteMask,
            );
            if (eliteTargetRoomScanTruncated) {
              markEliteTargetRoomScanTruncated();
              break;
            }
            if (!reachableInJoint && !blockedByElite.has(target.key)) {
              const reachableWithTrapsOnly = isReachableWithTrapsOnly(target);
              if (eliteTargetRoomScanTruncated) {
                markEliteTargetRoomScanTruncated();
                break;
              }
              if (reachableWithTrapsOnly) {
                if (
                  recordEliteBypassError(
                    `Trap-free & non-elite bypass violation: active traps and elite room(s) (${eliteRoomIdsLabel}) jointly block all safe non-elite paths between spawn room #${formatValue(uniqueSpawnRoomForEntities.id)} and ${target.label}`,
                  )
                ) {
                  break;
                }
              }
            }
          }
        }
      }
    }
  }

  const hasDetourLoop = gridUsable
    ? detectDetourLoop(width, height, rooms, dist, tileRoomIndex)
    : false;

  // 10. Room proportion & boss-hall structural metrics (+ optional strict boss-hall contract).
  let validRoomCount = 0;
  let roomAspectSum = 0;
  for (const room of rooms) {
    if (!isRoomGeometryValid(room)) continue;
    validRoomCount++;
    roomAspectSum +=
      Math.max(room.width, room.height) / Math.min(room.width, room.height);
  }
  const meanRoomAspectRatio =
    validRoomCount > 0 ? roomAspectSum / validRoomCount : 0;

  let stairsRoomWidth = 0;
  let stairsRoomHeight = 0;
  let stairsRoomPillarCount = 0;
  const stairsRoomInteriorPillars: Point[] = [];

  if (
    uniqueStairsRoomForEntities !== undefined &&
    isRoomGeometryValid(uniqueStairsRoomForEntities)
  ) {
    stairsRoomWidth = uniqueStairsRoomForEntities.width;
    stairsRoomHeight = uniqueStairsRoomForEntities.height;
    if (gridUsable) {
      const innerMinX = Math.max(0, uniqueStairsRoomForEntities.x + 1);
      const innerMaxX = Math.min(
        width - 1,
        uniqueStairsRoomForEntities.x + uniqueStairsRoomForEntities.width - 2,
      );
      const innerMinY = Math.max(0, uniqueStairsRoomForEntities.y + 1);
      const innerMaxY = Math.min(
        height - 1,
        uniqueStairsRoomForEntities.y + uniqueStairsRoomForEntities.height - 2,
      );
      for (let y = innerMinY; y <= innerMaxY; y++) {
        const rowOffset = y * width;
        for (let x = innerMinX; x <= innerMaxX; x++) {
          if (tiles[rowOffset + x] === 'wall') {
            stairsRoomPillarCount++;
            stairsRoomInteriorPillars.push({ x, y });
          }
        }
      }
    }
  }

  if (requireBossHall && floorIndexValid && isBossFloor === true && gridUsable) {
    const bossHallSpec = getFloorStructuralProfile(floorIndex).bossHall;
    if (
      bossHallSpec !== null &&
      width >= bossHallSpec.minWidth + 4 &&
      height >= bossHallSpec.minHeight + 4
    ) {
      if (
        uniqueStairsRoomForEntities === undefined ||
        !isRoomGeometryValid(uniqueStairsRoomForEntities)
      ) {
        errors.push(
          `Boss hall validation failed: floor ${formatValue(floorIndex)} is missing a unique valid stairs room`,
        );
      } else {
        if (
          uniqueStairsRoomForEntities.width < bossHallSpec.minWidth ||
          uniqueStairsRoomForEntities.height < bossHallSpec.minHeight
        ) {
          errors.push(
            `Boss hall room #${formatValue(uniqueStairsRoomForEntities.id)} dimensions ${uniqueStairsRoomForEntities.width}x${uniqueStairsRoomForEntities.height} are smaller than required ${bossHallSpec.minWidth}x${bossHallSpec.minHeight} for floor ${formatValue(floorIndex)}`,
          );
        }
        if (bossHallSpec.symmetricPillars) {
          if (stairsRoomPillarCount < 4) {
            errors.push(
              `Boss hall room #${formatValue(uniqueStairsRoomForEntities.id)} has ${stairsRoomPillarCount} interior pillar(s), expected at least 4 symmetric pillars`,
            );
          }
          const xMin = uniqueStairsRoomForEntities.x;
          const xMax =
            uniqueStairsRoomForEntities.x + uniqueStairsRoomForEntities.width - 1;
          const yMin = uniqueStairsRoomForEntities.y;
          const yMax =
            uniqueStairsRoomForEntities.y + uniqueStairsRoomForEntities.height - 1;
          for (const pillar of stairsRoomInteriorPillars) {
            const mirrorX = xMin + xMax - pillar.x;
            const mirrorY = yMin + yMax - pillar.y;
            const hasHorizontalMirror =
              isPointInBounds({ x: mirrorX, y: pillar.y }, width, height) &&
              tiles[pillar.y * width + mirrorX] === 'wall';
            const hasVerticalMirror =
              isPointInBounds({ x: pillar.x, y: mirrorY }, width, height) &&
              tiles[mirrorY * width + pillar.x] === 'wall';
            if (!hasHorizontalMirror || !hasVerticalMirror) {
              errors.push(
                `Boss hall room #${formatValue(uniqueStairsRoomForEntities.id)} interior pillars are not horizontally and vertically symmetric (first mismatch at (${pillar.x}, ${pillar.y}))`,
              );
              break;
            }
          }
        }
      }
    }
  }

  const metrics: DungeonFloorMetrics = {
    roomCount: rooms.length,
    roomKindCounts,
    walkableTiles,
    stairsDistance,
    encounterCount: validEncounterCount,
    shrineCount: validShrineCount,
    sanctuaryCount: validSanctuaryCount,
    vaultCount: validVaultCount,
    altarCount: validAltarCount,
    eliteTrialCount: validEliteTrialCount,
    trapCount,
    secretRoomCount: validSecretRoomCount,
    hasDetourLoop,
    stairsRoomWidth,
    stairsRoomHeight,
    stairsRoomPillarCount,
    meanRoomAspectRatio,
    corridorEncounterCount,
  };

  return {
    ok: errors.length === 0,
    errors,
    metrics,
  };
}

interface MetricAccumulator {
  min: number;
  max: number;
  sum: number;
  count: number;
}

function createAccumulator(): MetricAccumulator {
  return {
    min: Number.MAX_SAFE_INTEGER,
    max: Number.MIN_SAFE_INTEGER,
    sum: 0,
    count: 0,
  };
}

function pushMetric(acc: MetricAccumulator, value: number): void {
  if (value < acc.min) acc.min = value;
  if (value > acc.max) acc.max = value;
  acc.sum += value;
  acc.count++;
}

function finalizeRange(acc: MetricAccumulator): DungeonMetricRange {
  if (acc.count === 0) {
    return { min: 0, max: 0, avg: 0 };
  }
  return {
    min: acc.min,
    max: acc.max,
    avg: Math.round((acc.sum * 100) / acc.count) / 100,
  };
}

/**
 * Runs `validateDungeonFloor` deterministically across a batch of seeds and
 * aggregates summary statistics and up to 10 failure records.
 */
export function validateDungeonBatch(
  seeds: readonly number[],
  generateForSeed: (seed: number, index: number) => DungeonFloor,
  options?: ValidateDungeonOptions,
): DungeonBatchReport {
  let rawSeedCount = 0;
  if (typeof generateForSeed === 'function') {
    try {
      if (Array.isArray(seeds)) {
        const len = readSafeArrayLengthOrThrow(seeds);
        if (len <= MAX_VALIDATOR_COLLECTION_LEN) {
          rawSeedCount = len;
        }
      }
    } catch {
      rawSeedCount = 0;
    }
  }
  let totalSeeds = 0;
  let passedSeeds = 0;
  let failedSeeds = 0;
  const firstFailures: DungeonBatchFailure[] = [];

  const roomCountAcc = createAccumulator();
  const stairsDistAcc = createAccumulator();
  const encounterCountAcc = createAccumulator();
  const shrineCountAcc = createAccumulator();
  const sanctuaryCountAcc = createAccumulator();
  const vaultCountAcc = createAccumulator();
  const altarCountAcc = createAccumulator();
  const eliteTrialCountAcc = createAccumulator();
  const trapCountAcc = createAccumulator();
  const secretRoomCountAcc = createAccumulator();

  const roomKindTotals: Record<RoomKind, number> = {
    spawn: 0,
    normal: 0,
    shrine: 0,
    stairs: 0,
    vault: 0,
    altar: 0,
    elite: 0,
  };

  let floorsWithDetourLoop = 0;

  for (let i = 0; i < rawSeedCount; i++) {
    let seed: number | undefined;
    try {
      seed = seeds[i];
    } catch {
      totalSeeds++;
      failedSeeds++;
      if (firstFailures.length < MAX_RECORDED_FAILURES) {
        firstFailures.push({
          seed: Number.NaN,
          floorIndex: 0,
          errors: [`Failed to read seeds[${i}]: property getter or proxy threw`],
        });
      }
      continue;
    }
    if (seed === undefined) continue;
    totalSeeds++;
    const floor = generateForSeed(seed, i);
    const result = validateDungeonFloor(floor, options);

    if (result.ok) {
      passedSeeds++;
    } else {
      failedSeeds++;
      if (firstFailures.length < MAX_RECORDED_FAILURES) {
        let failureFloorIndex = 0;
        if (isPlainObject(floor)) {
          try {
            const rawFloorIndex: unknown = floor.floorIndex;
            if (
              typeof rawFloorIndex === 'number' &&
              Number.isFinite(rawFloorIndex)
            ) {
              failureFloorIndex = rawFloorIndex;
            }
          } catch {
            failureFloorIndex = 0;
          }
        }
        firstFailures.push({
          seed,
          floorIndex: failureFloorIndex,
          errors: result.errors,
        });
      }
    }

    const m = result.metrics;
    pushMetric(roomCountAcc, m.roomCount);
    pushMetric(stairsDistAcc, m.stairsDistance);
    pushMetric(encounterCountAcc, m.encounterCount);
    pushMetric(shrineCountAcc, m.shrineCount);
    pushMetric(sanctuaryCountAcc, m.sanctuaryCount);
    pushMetric(vaultCountAcc, m.vaultCount);
    pushMetric(altarCountAcc, m.altarCount);
    pushMetric(eliteTrialCountAcc, m.eliteTrialCount);
    pushMetric(trapCountAcc, m.trapCount);
    pushMetric(secretRoomCountAcc, m.secretRoomCount);

    roomKindTotals.spawn += m.roomKindCounts.spawn;
    roomKindTotals.normal += m.roomKindCounts.normal;
    roomKindTotals.shrine += m.roomKindCounts.shrine;
    roomKindTotals.stairs += m.roomKindCounts.stairs;
    roomKindTotals.vault += m.roomKindCounts.vault;
    roomKindTotals.altar += m.roomKindCounts.altar;
    roomKindTotals.elite += m.roomKindCounts.elite;

    if (m.hasDetourLoop) {
      floorsWithDetourLoop++;
    }
  }

  const detourLoopRatePct =
    totalSeeds === 0
      ? 0
      : Math.round((floorsWithDetourLoop * 10000) / totalSeeds) / 100;

  return {
    totalSeeds,
    passedSeeds,
    failedSeeds,
    firstFailures,
    roomCount: finalizeRange(roomCountAcc),
    roomKindTotals,
    stairsDistance: finalizeRange(stairsDistAcc),
    encounterCount: finalizeRange(encounterCountAcc),
    shrineCount: finalizeRange(shrineCountAcc),
    sanctuaryCount: finalizeRange(sanctuaryCountAcc),
    vaultCount: finalizeRange(vaultCountAcc),
    altarCount: finalizeRange(altarCountAcc),
    eliteTrialCount: finalizeRange(eliteTrialCountAcc),
    trapCount: finalizeRange(trapCountAcc),
    secretRoomCount: finalizeRange(secretRoomCountAcc),
    floorsWithDetourLoop,
    detourLoopRatePct,
  };
}

export interface CourtyardHearthValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly hearthCount: number;
  readonly kindledCount: number;
  readonly emberCount: number;
  readonly dimCount: number;
}

const VALID_COURTYARD_HEARTH_STATES: Readonly<
  Record<CourtyardHearthState, true>
> = {
  dim: true,
  kindled: true,
  embers: true,
};

function isValidCourtyardHearthState(
  value: unknown,
): value is CourtyardHearthState {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(VALID_COURTYARD_HEARTH_STATES, value)
  );
}

interface CourtyardHearthSnapshot {
  readonly index: number;
  readonly id: unknown;
  readonly pos: Point | null;
  readonly posInvalidLabel: string | null;
  readonly roomId: unknown;
  readonly state: unknown;
  readonly turnsRemaining: unknown;
  readonly kindledRadius: unknown;
  readonly emberRadius: unknown;
}

function isLocalWalkableBottleneckInGrid(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  x: number,
  y: number,
): boolean {
  let ringMask = 0;
  for (let i = 0; i < 8; i++) {
    const nx = x + (OCTILE_DX[i] ?? 0);
    const ny = y + (OCTILE_DY[i] ?? 0);
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    if (isWalkableTile(tiles[ny * width + nx])) {
      ringMask |= 1 << i;
    }
  }
  const cardinalMask = ringMask & 0b01010101;
  if (cardinalMask === 0 || (cardinalMask & (cardinalMask - 1)) === 0) {
    return false;
  }
  let startBit = 0;
  while ((cardinalMask & (1 << startBit)) === 0) {
    startBit += 2;
  }
  let visited = 1 << startBit;
  for (let step = 1; step < 8; step++) {
    const idx = (startBit + step) & 7;
    if ((ringMask & (1 << idx)) === 0) {
      break;
    }
    visited |= 1 << idx;
  }
  for (let step = 1; step < 8; step++) {
    const idx = (startBit - step + 8) & 7;
    if ((ringMask & (1 << idx)) === 0) {
      break;
    }
    visited |= 1 << idx;
  }
  return (visited & cardinalMask) !== cardinalMask;
}

function isHearthRoomDoorwayOrSecretEntry(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  x: number,
  y: number,
  secretEntryMask: Uint8Array | null,
): boolean {
  for (let dir = 0; dir < 4; dir++) {
    const nx = x + (CARDINAL_DX[dir] ?? 0);
    const ny = y + (CARDINAL_DY[dir] ?? 0);
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    const nIdx = ny * width + nx;
    const nTile = tiles[nIdx];
    if (nTile === 'corridor') {
      return true;
    }
    if (secretEntryMask !== null && secretEntryMask[nIdx] === 1) {
      return true;
    }
    const outsideRoom = nx < minX || nx > maxX || ny < minY || ny > maxY;
    if (outsideRoom && isWalkableTile(nTile)) {
      return true;
    }
  }
  return false;
}

function createFailedHearthValidation(
  error: string,
): CourtyardHearthValidationResult {
  return {
    ok: false,
    errors: [error],
    hearthCount: 0,
    kindledCount: 0,
    emberCount: 0,
    dimCount: 0,
  };
}

/**
 * Standalone pure fail-closed validator for 1F Courtyard Hearths ("残灯石炉").
 *
 * Reads every inspected property on `floor` and every `CourtyardHearthNode` at
 * most once and validates:
 * - Non-1F (`ruleId !== 'standard_lantern'`) floors have strictly `0` hearths.
 * - Count `<= COURTYARD_HEARTH_MAX_COUNT` (`3`) and `kindledCount <= 1`.
 * - Unique non-empty `id` and unique `(x, y)` coordinates.
 * - Valid `state`, `turnsRemaining` (`0` for `'dim'`/`'embers'`, integer `1..8`
 *   for `'kindled'`), and radii (`kindledRadius > emberRadius >= 1`).
 * - In-bounds `'floor'` tile reachable from `playerPos`, inside a valid
 *   matching non-`spawn`/non-`stairs` room, non-doorway, non-bottleneck, and
 *   strictly disjoint from `stairsPos`, static POIs, traps, secret rooms, and
 *   unresolved encounters (while explicitly allowing `playerPos === hearth.pos`
 *   for mid-run states).
 */
export function validateCourtyardHearths(
  floor: DungeonFloor,
  hearths: readonly CourtyardHearthNode[],
): CourtyardHearthValidationResult {
  if (!isPlainObject(floor)) {
    return createFailedHearthValidation('Floor must be a plain object');
  }
  let hearthsIsArray = false;
  try {
    hearthsIsArray = Array.isArray(hearths);
  } catch {
    return createFailedHearthValidation(
      'Failed to inspect hearths: property getter or proxy threw',
    );
  }
  if (!hearthsIsArray) {
    return createFailedHearthValidation(
      `Invalid hearths: expected array (${formatValue(hearths)})`,
    );
  }
  const readState: ValidationReadState = { context: 'hearths', index: -1 };
  try {
    return validateCourtyardHearthsCore(floor, hearths, readState);
  } catch {
    const location =
      readState.index >= 0
        ? `${readState.context}[${readState.index}]`
        : readState.context;
    return createFailedHearthValidation(
      `Failed to read ${location}: property getter or proxy threw`,
    );
  }
}

const MAX_COURTYARD_HEARTH_VALIDATOR_GRID_CELLS = MAX_VALIDATOR_GRID_CELLS;
const MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN = MAX_VALIDATOR_COLLECTION_LEN;

function snapshotOptionalPosListForHearths(
  rawList: unknown,
  label: string,
  required: boolean,
  readState: ValidationReadState,
  errors: string[],
): readonly Point[] {
  readState.context = label;
  readState.index = -1;
  if (rawList === undefined) {
    if (required) {
      errors.push(`Invalid ${label}: expected array (undefined)`);
    }
    return [];
  }
  if (!Array.isArray(rawList)) {
    errors.push(`Invalid ${label}: expected array (${formatValue(rawList)})`);
    return [];
  }
  const len = readSafeArrayLengthOrThrow(rawList);
  if (len > MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN) {
    errors.push(
      `Invalid ${label}: array length (${len}) exceeds maximum ${MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN}`,
    );
    return [];
  }
  const points: Point[] = [];
  for (let i = 0; i < len; i++) {
    readState.index = i;
    const item: unknown = rawList[i];
    if (!isPlainObjectStrict(item)) {
      continue;
    }
    const rawPos: unknown = (item as Record<string, unknown>)['pos'];
    if (!isPlainObjectStrict(rawPos)) {
      continue;
    }
    const posObj = rawPos as Record<string, unknown>;
    const px = posObj['x'];
    const py = posObj['y'];
    if (typeof px === 'number' && typeof py === 'number') {
      points.push({ x: px, y: py });
    }
  }
  readState.index = -1;
  return points;
}

function validateCourtyardHearthsCore(
  floor: DungeonFloor,
  hearths: readonly CourtyardHearthNode[],
  readState: ValidationReadState,
): CourtyardHearthValidationResult {
  const errors: string[] = [];

  // 1. Single-pass upfront snapshot of hearths (guarded by readSafeArrayLengthOrThrow
  //    and bounded by COURTYARD_HEARTH_MAX_COUNT before allocation/iteration).
  readState.context = 'hearths';
  readState.index = -1;
  const rawHearthsLength = readSafeArrayLengthOrThrow(hearths);
  const hearthSnapshots: Array<CourtyardHearthSnapshot | string> =
    rawHearthsLength <= COURTYARD_HEARTH_MAX_COUNT
      ? new Array<CourtyardHearthSnapshot | string>(rawHearthsLength)
      : [];
  if (rawHearthsLength <= COURTYARD_HEARTH_MAX_COUNT) {
    for (let i = 0; i < rawHearthsLength; i++) {
      readState.index = i;
      const rawHearth: unknown = hearths[i];
      if (!isPlainObjectStrict(rawHearth)) {
        hearthSnapshots[i] = Array.isArray(rawHearth)
          ? '[array]'
          : formatValue(rawHearth);
        continue;
      }
      const hObj = rawHearth as Record<string, unknown>;
      const id = hObj['id'];
      const rawPos = hObj['pos'];
      let pos: Point | null = null;
      let posInvalidLabel: string | null = null;
      if (isPlainObjectStrict(rawPos)) {
        const pObj = rawPos as Record<string, unknown>;
        const px = pObj['x'];
        const py = pObj['y'];
        if (typeof px === 'number' && typeof py === 'number') {
          pos = Object.freeze({ x: px, y: py });
        } else {
          posInvalidLabel = `(${formatValue(px)}, ${formatValue(py)})`;
        }
      } else {
        posInvalidLabel = Array.isArray(rawPos) ? '[array]' : formatValue(rawPos);
      }
      const roomId = hObj['roomId'];
      const state = hObj['state'];
      const turnsRemaining = hObj['turnsRemaining'];
      const kindledRadius = hObj['kindledRadius'];
      const emberRadius = hObj['emberRadius'];
      hearthSnapshots[i] = Object.freeze({
        index: i,
        id,
        pos,
        posInvalidLabel,
        roomId,
        state,
        turnsRemaining,
        kindledRadius,
        emberRadius,
      });
    }
    readState.index = -1;
  }

  // 2. Single-pass upfront snapshot of all required floor properties.
  readState.context = 'floor.width';
  const width = floor.width;
  readState.context = 'floor.height';
  const height = floor.height;
  readState.context = 'floor.floorIndex';
  const floorIndex = floor.floorIndex;
  readState.context = 'floor.tiles';
  const rawTiles = floor.tiles;
  readState.context = 'floor.playerPos';
  const rawPlayerPos = floor.playerPos;
  readState.context = 'floor.stairsPos';
  const rawStairsPos = floor.stairsPos;
  readState.context = 'floor.rooms';
  const rawRooms = floor.rooms;
  readState.context = 'floor.shrines';
  const rawShrines = floor.shrines;
  readState.context = 'floor.sanctuaries';
  const rawSanctuaries = floor.sanctuaries;
  readState.context = 'floor.vaults';
  const rawVaults = floor.vaults;
  readState.context = 'floor.altars';
  const rawAltars = floor.altars;
  readState.context = 'floor.eliteTrials';
  const rawEliteTrials = floor.eliteTrials;
  readState.context = 'floor.traps';
  const rawTraps = floor.traps;
  readState.context = 'floor.secretRooms';
  const rawSecretRooms = floor.secretRooms;
  readState.context = 'floor.encounters';
  const rawEncounters = floor.encounters;

  const widthValid = Number.isInteger(width) && width >= 1;
  const heightValid = Number.isInteger(height) && height >= 1;
  const dimsValid = widthValid && heightValid;
  const expectedTiles = dimsValid ? width * height : 0;
  const expectedTilesSafe =
    dimsValid &&
    Number.isSafeInteger(expectedTiles) &&
    expectedTiles >= 1 &&
    expectedTiles <= MAX_COURTYARD_HEARTH_VALIDATOR_GRID_CELLS;

  readState.context = 'floor.tiles';
  const tilesArrayValid = Array.isArray(rawTiles);
  const rawTilesLength = tilesArrayValid
    ? readSafeArrayLengthOrThrow(rawTiles)
    : 0;
  const canSnapshotTiles =
    tilesArrayValid && expectedTilesSafe && rawTilesLength === expectedTiles;
  const tiles: TileKind[] = canSnapshotTiles
    ? new Array<TileKind>(rawTilesLength)
    : [];
  if (canSnapshotTiles) {
    for (let i = 0; i < rawTilesLength; i++) {
      readState.index = i;
      tiles[i] = rawTiles[i] as TileKind;
    }
    readState.index = -1;
  }

  readState.context = 'floor.playerPos';
  const playerPos: Point | null = isPlainObjectStrict(rawPlayerPos)
    ? Object.freeze({ x: rawPlayerPos.x, y: rawPlayerPos.y })
    : null;
  readState.context = 'floor.stairsPos';
  const stairsPos: Point | null = isPlainObjectStrict(rawStairsPos)
    ? Object.freeze({ x: rawStairsPos.x, y: rawStairsPos.y })
    : null;

  readState.context = 'floor.rooms';
  const roomsArrayValid = Array.isArray(rawRooms);
  const rawRoomsLength = roomsArrayValid
    ? readSafeArrayLengthOrThrow(rawRooms)
    : 0;
  const roomById = new Map<number, RoomSnapshot>();
  const duplicateRoomIds = new Set<number>();
  if (roomsArrayValid) {
    if (rawRoomsLength > MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN) {
      errors.push(
        `Invalid floor.rooms: array length (${rawRoomsLength}) exceeds maximum ${MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN}`,
      );
    } else {
      for (let i = 0; i < rawRoomsLength; i++) {
        readState.index = i;
        const rawRoom: Room | undefined = rawRooms[i];
        if (rawRoom === undefined || !isPlainObjectStrict(rawRoom)) {
          continue;
        }
        const id = rawRoom.id;
        const rx = rawRoom.x;
        const ry = rawRoom.y;
        const rw = rawRoom.width;
        const rh = rawRoom.height;
        const kind = rawRoom.kind;
        const snap: RoomSnapshot = Object.freeze({
          id,
          x: rx,
          y: ry,
          width: rw,
          height: rh,
          center: null,
          centerInvalidLabel: null,
          kind,
        });
        if (Number.isInteger(id)) {
          if (roomById.has(id)) {
            duplicateRoomIds.add(id);
          } else {
            roomById.set(id, snap);
          }
        }
      }
      readState.index = -1;
    }
  } else {
    errors.push(`Invalid floor.rooms: expected array (${formatValue(rawRooms)})`);
  }

  const shrinePositions = snapshotOptionalPosListForHearths(
    rawShrines,
    'floor.shrines',
    true,
    readState,
    errors,
  );
  const sanctuaryPositions = snapshotOptionalPosListForHearths(
    rawSanctuaries,
    'floor.sanctuaries',
    false,
    readState,
    errors,
  );
  const vaultPositions = snapshotOptionalPosListForHearths(
    rawVaults,
    'floor.vaults',
    false,
    readState,
    errors,
  );
  const altarPositions = snapshotOptionalPosListForHearths(
    rawAltars,
    'floor.altars',
    false,
    readState,
    errors,
  );
  const eliteTrialPositions = snapshotOptionalPosListForHearths(
    rawEliteTrials,
    'floor.eliteTrials',
    false,
    readState,
    errors,
  );
  const trapPositions = snapshotOptionalPosListForHearths(
    rawTraps,
    'floor.traps',
    false,
    readState,
    errors,
  );

  // Snapshot secretRooms (pos, crackedWallPos, chamberTiles) strictly once.
  readState.context = 'floor.secretRooms';
  readState.index = -1;
  const secretOverlapPositions: Point[] = [];
  const secretEntryPositions: Point[] = [];
  if (rawSecretRooms !== undefined) {
    if (!Array.isArray(rawSecretRooms)) {
      errors.push(
        `Invalid floor.secretRooms: expected array (${formatValue(rawSecretRooms)})`,
      );
    } else {
      const srLen = readSafeArrayLengthOrThrow(rawSecretRooms);
      if (srLen > MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN) {
        errors.push(
          `Invalid floor.secretRooms: array length (${srLen}) exceeds maximum ${MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN}`,
        );
      } else {
        let totalChamberTiles = 0;
        for (let i = 0; i < srLen; i++) {
          readState.index = i;
          const rawSr: unknown = rawSecretRooms[i];
          if (!isPlainObjectStrict(rawSr)) {
            continue;
          }
          const srObj = rawSr as Record<string, unknown>;
          const srPos = srObj['pos'];
          if (isPlainObjectStrict(srPos)) {
            const p = srPos as Record<string, unknown>;
            const px = p['x'];
            const py = p['y'];
            if (typeof px === 'number' && typeof py === 'number') {
              secretOverlapPositions.push({ x: px, y: py });
            }
          }
          const srCw = srObj['crackedWallPos'];
          if (isPlainObjectStrict(srCw)) {
            const p = srCw as Record<string, unknown>;
            const px = p['x'];
            const py = p['y'];
            if (typeof px === 'number' && typeof py === 'number') {
              const cwPt: Point = { x: px, y: py };
              secretOverlapPositions.push(cwPt);
              secretEntryPositions.push(cwPt);
            }
          }
          const rawChambers = srObj['chamberTiles'];
          if (Array.isArray(rawChambers)) {
            const ctLen = readSafeArrayLengthOrThrow(rawChambers);
            if (ctLen > MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN) {
              errors.push(
                `Invalid floor.secretRooms[${i}].chamberTiles: array length (${ctLen}) exceeds maximum ${MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN}`,
              );
            } else if (
              totalChamberTiles + ctLen >
              MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN
            ) {
              errors.push(
                `Invalid floor.secretRooms[${i}].chamberTiles: cumulative chamberTiles total (${totalChamberTiles + ctLen}) exceeds maximum ${MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN}`,
              );
            } else {
              totalChamberTiles += ctLen;
              for (let j = 0; j < ctLen; j++) {
                const ct: unknown = rawChambers[j];
                if (isPlainObjectStrict(ct)) {
                  const p = ct as Record<string, unknown>;
                  const px = p['x'];
                  const py = p['y'];
                  if (typeof px === 'number' && typeof py === 'number') {
                    secretOverlapPositions.push({ x: px, y: py });
                  }
                }
              }
            }
          }
        }
        readState.index = -1;
      }
    }
  }

  // Snapshot unresolved encounters strictly once.
  readState.context = 'floor.encounters';
  readState.index = -1;
  const unresolvedEncounterPositions: Point[] = [];
  if (!Array.isArray(rawEncounters)) {
    errors.push(
      `Invalid floor.encounters: expected array (${formatValue(rawEncounters)})`,
    );
  } else {
    const encLen = readSafeArrayLengthOrThrow(rawEncounters);
    if (encLen > MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN) {
      errors.push(
        `Invalid floor.encounters: array length (${encLen}) exceeds maximum ${MAX_COURTYARD_HEARTH_VALIDATOR_COLLECTION_LEN}`,
      );
    } else {
      for (let i = 0; i < encLen; i++) {
        readState.index = i;
        const rawEnc: unknown = rawEncounters[i];
        if (!isPlainObjectStrict(rawEnc)) {
          continue;
        }
        const encObj = rawEnc as Record<string, unknown>;
        const resolved = encObj['resolved'];
        if (resolved === true) {
          continue;
        }
        const rawPos = encObj['pos'];
        if (isPlainObjectStrict(rawPos)) {
          const p = rawPos as Record<string, unknown>;
          const px = p['x'];
          const py = p['y'];
          if (typeof px === 'number' && typeof py === 'number') {
            unresolvedEncounterPositions.push({ x: px, y: py });
          }
        }
      }
      readState.index = -1;
    }
  }

  // 3. Validate floor dimensions, grid, and floorIndex.
  if (!widthValid) {
    errors.push(`Invalid floor width: ${formatValue(width)} (expected integer >= 1)`);
  }
  if (!heightValid) {
    errors.push(`Invalid floor height: ${formatValue(height)} (expected integer >= 1)`);
  }
  if (dimsValid && !expectedTilesSafe) {
    errors.push(
      `Floor dimensions ${width}x${height} (${expectedTiles} tiles) exceed maximum supported grid size ${MAX_COURTYARD_HEARTH_VALIDATOR_GRID_CELLS}`,
    );
  }
  const floorIndexValid = Number.isInteger(floorIndex) && floorIndex >= 1;
  if (!floorIndexValid) {
    errors.push(
      `Invalid floorIndex: ${formatValue(floorIndex)} (expected integer >= 1)`,
    );
  }
  if (!tilesArrayValid) {
    errors.push(`Invalid floor.tiles: expected array (${formatValue(rawTiles)})`);
  } else if (dimsValid && rawTilesLength !== expectedTiles) {
    errors.push(
      `floor.tiles.length (${rawTilesLength}) does not match width * height (${expectedTiles})`,
    );
  }
  const gridUsable =
    expectedTilesSafe && tilesArrayValid && rawTilesLength === expectedTiles;

  // 4. Floor-rule gating and count checks.
  const hearthCount = rawHearthsLength;
  if (floorIndexValid) {
    const profile = getFloorStructuralProfile(floorIndex);
    if (profile.ruleId !== 'standard_lantern' && hearthCount > 0) {
      errors.push(
        `Non-1F floor ${floorIndex} (${profile.ruleId}) must have 0 courtyard hearths, found ${hearthCount}`,
      );
    }
  }
  if (hearthCount > COURTYARD_HEARTH_MAX_COUNT) {
    errors.push(
      `Courtyard hearth count (${hearthCount}) exceeds maximum ${COURTYARD_HEARTH_MAX_COUNT}`,
    );
  }

  // Build spatial exclusion masks and reachability BFS when grid is usable and hearths exist.
  let playerDist: Int32Array | null = null;
  let playerPosUsable = false;
  let secretEntryMask: Uint8Array | null = null;
  const overlapReasonByTile = new Map<number, string>();

  if (gridUsable && hearthSnapshots.length > 0) {
    const markOverlap = (pt: Point | null, reason: string): void => {
      if (pt !== null && isPointInBounds(pt, width, height)) {
        const idx = pt.y * width + pt.x;
        if (!overlapReasonByTile.has(idx)) {
          overlapReasonByTile.set(idx, reason);
        }
      }
    };

    markOverlap(stairsPos, 'stairsPos');
    for (const p of shrinePositions) markOverlap(p, 'shrine');
    for (const p of sanctuaryPositions) markOverlap(p, 'sanctuary');
    for (const p of vaultPositions) markOverlap(p, 'vault');
    for (const p of altarPositions) markOverlap(p, 'altar');
    for (const p of eliteTrialPositions) markOverlap(p, 'eliteTrial');
    for (const p of trapPositions) markOverlap(p, 'trap');
    for (const p of secretOverlapPositions) markOverlap(p, 'secretRoom');
    for (const p of unresolvedEncounterPositions) {
      markOverlap(p, 'unresolved encounter');
    }

    for (const cw of secretEntryPositions) {
      if (isPointInBounds(cw, width, height)) {
        if (secretEntryMask === null) {
          secretEntryMask = new Uint8Array(expectedTiles);
        }
        secretEntryMask[cw.y * width + cw.x] = 1;
      }
    }

    if (
      playerPos !== null &&
      isPointInBounds(playerPos, width, height) &&
      isWalkableTile(tiles[playerPos.y * width + playerPos.x])
    ) {
      playerPosUsable = true;
      playerDist = computeBfsDistances(width, height, tiles, playerPos);
    } else {
      errors.push(
        `floor.playerPos is invalid or unwalkable; cannot verify courtyard hearth reachability`,
      );
    }
  }

  // 5. Per-hearth validation.
  const seenIds = new Set<string>();
  const seenCoords = new Set<string>();
  const seenRoomIds = new Set<number>();
  let kindledCount = 0;
  let emberCount = 0;
  let dimCount = 0;

  for (let i = 0; i < hearthSnapshots.length; i++) {
    const slot = hearthSnapshots[i];
    if (slot === undefined) {
      continue;
    }
    if (typeof slot === 'string') {
      errors.push(`Courtyard hearth at index ${i} is invalid (${slot})`);
      continue;
    }

    // id check
    let idLabel = `#${i}`;
    if (typeof slot.id !== 'string' || slot.id.length === 0) {
      errors.push(
        `Courtyard hearth at index ${i} has invalid empty/non-string id: ${formatValue(slot.id)}`,
      );
    } else {
      idLabel = `"${slot.id}"`;
      if (seenIds.has(slot.id)) {
        errors.push(`Duplicate courtyard hearth id: "${slot.id}"`);
      } else {
        seenIds.add(slot.id);
      }
    }

    // state & turnsRemaining checks
    if (!isValidCourtyardHearthState(slot.state)) {
      errors.push(
        `Courtyard hearth ${idLabel} has invalid state "${formatValue(slot.state)}"`,
      );
    } else if (slot.state === 'dim') {
      dimCount += 1;
      if (typeof slot.turnsRemaining !== 'number' || slot.turnsRemaining !== 0) {
        errors.push(
          `Courtyard hearth ${idLabel} in state "dim" must have turnsRemaining === 0 (got ${formatValue(slot.turnsRemaining)})`,
        );
      }
    } else if (slot.state === 'embers') {
      emberCount += 1;
      if (typeof slot.turnsRemaining !== 'number' || slot.turnsRemaining !== 0) {
        errors.push(
          `Courtyard hearth ${idLabel} in state "embers" must have turnsRemaining === 0 (got ${formatValue(slot.turnsRemaining)})`,
        );
      }
    } else {
      kindledCount += 1;
      if (
        typeof slot.turnsRemaining !== 'number' ||
        !Number.isInteger(slot.turnsRemaining) ||
        slot.turnsRemaining < 1 ||
        slot.turnsRemaining > COURTYARD_HEARTH_KINDLED_TURNS
      ) {
        errors.push(
          `Courtyard hearth ${idLabel} in state "kindled" must have integer turnsRemaining in 1..${COURTYARD_HEARTH_KINDLED_TURNS} (got ${formatValue(slot.turnsRemaining)})`,
        );
      }
    }

    // radii checks: kindledRadius > emberRadius >= 1 (safe integers)
    const emberValid =
      typeof slot.emberRadius === 'number' &&
      Number.isSafeInteger(slot.emberRadius) &&
      slot.emberRadius >= 1;
    const kindledValid =
      typeof slot.kindledRadius === 'number' &&
      Number.isSafeInteger(slot.kindledRadius) &&
      slot.kindledRadius >= 1;
    if (!emberValid) {
      errors.push(
        `Courtyard hearth ${idLabel} has invalid emberRadius: ${formatValue(slot.emberRadius)} (expected integer >= 1)`,
      );
    }
    if (!kindledValid) {
      errors.push(
        `Courtyard hearth ${idLabel} has invalid kindledRadius: ${formatValue(slot.kindledRadius)} (expected integer >= 1)`,
      );
    }
    if (
      emberValid &&
      kindledValid &&
      (slot.kindledRadius as number) <= (slot.emberRadius as number)
    ) {
      errors.push(
        `Courtyard hearth ${idLabel} kindledRadius (${formatValue(slot.kindledRadius)}) must exceed emberRadius (${formatValue(slot.emberRadius)})`,
      );
    }

    // pos & coordinate uniqueness checks
    let posInBounds = false;
    if (slot.pos === null) {
      errors.push(
        `Courtyard hearth ${idLabel} has invalid pos (${slot.posInvalidLabel ?? 'null'})`,
      );
    } else if (!Number.isInteger(slot.pos.x) || !Number.isInteger(slot.pos.y)) {
      errors.push(
        `Courtyard hearth ${idLabel} pos (${formatValue(slot.pos.x)}, ${formatValue(slot.pos.y)}) must have integer coordinates`,
      );
    } else {
      const coordKey = `${slot.pos.x},${slot.pos.y}`;
      if (seenCoords.has(coordKey)) {
        errors.push(
          `Duplicate courtyard hearth coordinates (${slot.pos.x}, ${slot.pos.y}) at ${idLabel}`,
        );
      } else {
        seenCoords.add(coordKey);
      }
      if (dimsValid) {
        if (!isPointInBounds(slot.pos, width, height)) {
          errors.push(
            `Courtyard hearth ${idLabel} pos (${slot.pos.x}, ${slot.pos.y}) is out of floor bounds ${width}x${height}`,
          );
        } else {
          posInBounds = true;
        }
      }
    }

    // roomId matching check (non-spawn, non-stairs, valid in-bounds room containing pos)
    let matchedRoom: RoomSnapshot | null = null;
    if (typeof slot.roomId !== 'number' || !Number.isInteger(slot.roomId)) {
      errors.push(
        `Courtyard hearth ${idLabel} has non-integer roomId: ${formatValue(slot.roomId)}`,
      );
    } else if (duplicateRoomIds.has(slot.roomId)) {
      errors.push(
        `Courtyard hearth ${idLabel} references ambiguous duplicate roomId ${slot.roomId}`,
      );
    } else {
      if (seenRoomIds.has(slot.roomId)) {
        errors.push(
          `Duplicate courtyard hearth roomId ${slot.roomId} at ${idLabel} (at most 1 hearth per distinct room)`,
        );
      } else {
        seenRoomIds.add(slot.roomId);
      }
      const room = roomById.get(slot.roomId);
      if (room === undefined) {
        errors.push(
          `Courtyard hearth ${idLabel} references missing roomId ${slot.roomId}`,
        );
      } else if (!isRoomGeometryValid(room)) {
        errors.push(
          `Courtyard hearth ${idLabel} references room #${slot.roomId} with invalid geometry`,
        );
      } else if (
        dimsValid &&
        (room.x < 0 ||
          room.y < 0 ||
          room.x + room.width > width ||
          room.y + room.height > height)
      ) {
        errors.push(
          `Courtyard hearth ${idLabel} references out-of-bounds room #${slot.roomId}`,
        );
      } else if (!isValidRoomKind(room.kind)) {
        errors.push(
          `Courtyard hearth ${idLabel} references room #${slot.roomId} with invalid kind: ${formatValue(room.kind)}`,
        );
      } else if (room.kind === 'spawn' || room.kind === 'stairs') {
        errors.push(
          `Courtyard hearth ${idLabel} cannot be placed in "${room.kind}" room #${slot.roomId}`,
        );
      } else {
        matchedRoom = room;
        if (slot.pos !== null && !isPointInRoom(slot.pos, room)) {
          errors.push(
            `Courtyard hearth ${idLabel} pos (${slot.pos.x}, ${slot.pos.y}) lies outside room #${slot.roomId} bounds`,
          );
        }
      }
    }

    // Grid, reachability, doorway, bottleneck, and overlap checks
    if (gridUsable && posInBounds && slot.pos !== null) {
      const idx = slot.pos.y * width + slot.pos.x;
      const tile = tiles[idx];
      if (tile !== 'floor') {
        errors.push(
          `Courtyard hearth ${idLabel} at (${slot.pos.x}, ${slot.pos.y}) must stand on a "floor" tile (found "${formatValue(tile)}")`,
        );
      } else {
        if (
          matchedRoom !== null &&
          isPointInRoom(slot.pos, matchedRoom) &&
          isHearthRoomDoorwayOrSecretEntry(
            width,
            height,
            tiles,
            matchedRoom.x,
            matchedRoom.x + matchedRoom.width - 1,
            matchedRoom.y,
            matchedRoom.y + matchedRoom.height - 1,
            slot.pos.x,
            slot.pos.y,
            secretEntryMask,
          )
        ) {
          errors.push(
            `Courtyard hearth ${idLabel} at (${slot.pos.x}, ${slot.pos.y}) cannot sit on a room doorway or secret-entry tile`,
          );
        }

        if (
          isLocalWalkableBottleneckInGrid(
            width,
            height,
            tiles,
            slot.pos.x,
            slot.pos.y,
          )
        ) {
          errors.push(
            `Courtyard hearth ${idLabel} at (${slot.pos.x}, ${slot.pos.y}) cannot sit on a 1-tile local bottleneck`,
          );
        }
      }

      if (playerPosUsable && playerDist !== null && (playerDist[idx] ?? -1) < 0) {
        errors.push(
          `Courtyard hearth ${idLabel} at (${slot.pos.x}, ${slot.pos.y}) is unreachable from playerPos`,
        );
      }

      const overlapReason = overlapReasonByTile.get(idx);
      if (overlapReason !== undefined) {
        errors.push(
          `Courtyard hearth ${idLabel} at (${slot.pos.x}, ${slot.pos.y}) overlaps ${overlapReason}`,
        );
      }
    }
  }

  if (kindledCount > 1) {
    errors.push(
      `Expected at most 1 kindled courtyard hearth (single-peak relay), found ${kindledCount}`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    hearthCount,
    kindledCount,
    emberCount,
    dimCount,
  };
}
