/**
 * Pure grid movement, bump-to-engage interaction resolution, and deterministic
 * 4-directional BFS pathfinding for nocturnal ruin floors.
 */

import { computeVisible, updateFloorVisibility } from './fov';
import {
  BASE_BOSS_AGGRO_RADIUS,
  BASE_NORMAL_AGGRO_RADIUS,
  getFloorStructuralProfile,
} from './themes';
import type {
  AdvanceEncountersResult,
  AlertEncountersOptions,
  AlertEncountersResult,
  AltarNode,
  Direction,
  DungeonFloor,
  EliteTrialNode,
  EncounterNode,
  EncounterStepEvent,
  FindPathOptions,
  MoveResult,
  Point,
  RevealSecretRoomResult,
  SanctuaryNode,
  SecretRoomNode,
  ShrineNode,
  TileKind,
  TrapNode,
  VaultNode,
} from './types';

export const FLEE_DISENGAGE_GRACE_STEPS = 3;
export const MAX_DISENGAGE_GRACE_STEPS = FLEE_DISENGAGE_GRACE_STEPS;

const OMIT_DISENGAGE_GRACE_KEYS: ReadonlySet<string> = new Set([
  'disengageGraceSteps',
]);

function computeActiveDisengageGraceSteps(
  resolved: unknown,
  tier: unknown,
  rawGrace: unknown,
): number {
  if (
    resolved === false &&
    tier !== 'boss' &&
    typeof rawGrace === 'number' &&
    Number.isInteger(rawGrace) &&
    rawGrace > 0
  ) {
    return Math.min(rawGrace, MAX_DISENGAGE_GRACE_STEPS);
  }
  return 0;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

const MAX_MOVEMENT_GRID_CELLS = 1_000_000;
const MAX_MOVEMENT_COLLECTION_LEN = 65_536;

interface ValidGridSnapshot {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
}

function snapshotValidGrid(floor: DungeonFloor): ValidGridSnapshot | null {
  if (floor === undefined || floor === null || typeof floor !== 'object') {
    return null;
  }
  let width: number;
  let height: number;
  let tiles: readonly TileKind[];
  let tilesLength: number;
  try {
    if (Array.isArray(floor)) {
      return null;
    }
    width = floor.width;
    height = floor.height;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return null;
    }
    const total = width * height;
    if (!Number.isSafeInteger(total) || total > MAX_MOVEMENT_GRID_CELLS) {
      return null;
    }
    tiles = floor.tiles;
    if (!Array.isArray(tiles)) {
      return null;
    }
    tilesLength = tiles.length;
    if (tilesLength !== total) {
      return null;
    }
  } catch {
    return null;
  }
  return { width, height, tiles };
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

type SafeReadResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

function tryReadProp<T extends object, K extends keyof T>(
  obj: T,
  key: K,
): SafeReadResult {
  try {
    return { ok: true, value: obj[key] };
  } catch {
    return { ok: false };
  }
}

interface ArraySnapshot {
  readonly items: readonly unknown[];
  readonly length: number;
}

function snapshotArray(
  raw: unknown,
  maxLength = MAX_MOVEMENT_COLLECTION_LEN,
): ArraySnapshot | null {
  try {
    if (!Array.isArray(raw)) {
      return null;
    }
    const cap =
      Number.isInteger(maxLength) && maxLength >= 0 && maxLength <= 0xffffffff
        ? maxLength
        : MAX_MOVEMENT_COLLECTION_LEN;
    const length = raw.length;
    if (!Number.isInteger(length) || length < 0 || length > cap) {
      return null;
    }
    return { items: raw, length };
  } catch {
    return null;
  }
}

function safeReadArrayWithLength(
  floor: DungeonFloor,
  key: keyof DungeonFloor,
): ArraySnapshot | null {
  const read = tryReadProp(floor, key);
  if (!read.ok) {
    return null;
  }
  return snapshotArray(read.value);
}

interface ArrayMatch {
  readonly idx: number;
  readonly item: unknown;
}

function safeReplaceArrayMatch<T>(
  snap: ArraySnapshot,
  match: ArrayMatch,
  buildReplacement: (item: T) => T | null,
  prefixItems?: readonly unknown[],
): T[] | null {
  try {
    const replacement = buildReplacement(match.item as T);
    if (replacement === null) {
      return null;
    }
    const next = new Array<T>(snap.length);
    const prefixLen = prefixItems !== undefined ? prefixItems.length : 0;
    for (let i = 0; i < snap.length; i++) {
      if (i === match.idx) {
        next[i] = replacement;
      } else if (i < prefixLen && prefixItems !== undefined) {
        next[i] = prefixItems[i] as T;
      } else {
        next[i] = snap.items[i] as T;
      }
    }
    return next;
  } catch {
    return null;
  }
}

function setOwnProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function cloneObjectSafe<T extends object>(
  source: T,
  explicitOverrides: Readonly<Record<string, unknown>>,
  cachedValues: Readonly<Record<string, unknown>>,
  omitKeys?: ReadonlySet<string>,
): T | null {
  try {
    const result: Record<string, unknown> = {};
    const keys = Object.keys(source);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === undefined) {
        continue;
      }
      if (omitKeys !== undefined && omitKeys.has(key)) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(explicitOverrides, key)) {
        setOwnProperty(result, key, explicitOverrides[key]);
      } else if (Object.prototype.hasOwnProperty.call(cachedValues, key)) {
        setOwnProperty(result, key, cachedValues[key]);
      } else {
        setOwnProperty(
          result,
          key,
          (source as unknown as Record<string, unknown>)[key],
        );
      }
    }
    const overrideKeys = Object.keys(explicitOverrides);
    for (let i = 0; i < overrideKeys.length; i++) {
      const key = overrideKeys[i];
      if (
        key !== undefined &&
        (omitKeys === undefined || !omitKeys.has(key)) &&
        !Object.prototype.hasOwnProperty.call(result, key)
      ) {
        setOwnProperty(result, key, explicitOverrides[key]);
      }
    }
    return result as unknown as T;
  } catch {
    return null;
  }
}

function cloneFloorSafe(
  floor: DungeonFloor,
  explicitOverrides: Readonly<Record<string, unknown>>,
  cachedValues: Readonly<Record<string, unknown>>,
): DungeonFloor | null {
  return cloneObjectSafe(floor, explicitOverrides, cachedValues);
}

function findMatchingPoiIdAt(
  floor: DungeonFloor,
  key:
    | 'shrines'
    | 'sanctuaries'
    | 'vaults'
    | 'altars'
    | 'eliteTrials'
    | 'secretRooms'
    | 'traps',
  targetX: number,
  targetY: number,
  width: number,
  height: number,
  predicate: (rec: Record<string, unknown>) => boolean,
): string | null {
  const snap = safeReadArrayWithLength(floor, key);
  if (snap === null) {
    return null;
  }
  for (let i = 0; i < snap.length; i++) {
    let item: unknown;
    try {
      item = snap.items[i];
    } catch {
      continue;
    }
    if (!isPlainObject(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    let id: unknown;
    let matched: boolean;
    let rawPos: unknown;
    try {
      id = rec['id'];
      if (typeof id !== 'string') {
        continue;
      }
      matched = predicate(rec);
      if (!matched) {
        continue;
      }
      rawPos = rec['pos'];
    } catch {
      continue;
    }
    const pos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (pos !== null && pos.x === targetX && pos.y === targetY) {
      return id;
    }
  }
  return null;
}

interface AdvanceEncounterSlot {
  readonly raw: EncounterNode;
  readonly id: string;
  readonly active: boolean;
  readonly tier: unknown;
  readonly rawDisengageGraceSteps: unknown;
  readonly graceSteps: number;
  readonly aiState: unknown;
  pos: Point;
  aggroRadiusState: 'unread' | 'ok' | 'threw';
  aggroRadius: unknown;
}

const ADVANCE_CROWD_ENCOUNTER_THRESHOLD = 64;
const MAX_ADVANCE_CANONICAL_TRACE_STEPS = 131_072;
const MAX_ADVANCE_DYNAMIC_BFS_EXPANSIONS = 131_072;
const MAX_ADVANCE_CROWD_SINGLE_BFS_EXPANSIONS = 1_024;

interface AdvanceEncounterOccupancy {
  readonly occCount: Int32Array;
  readonly duplicateIdSet: ReadonlySet<string> | null;
  readonly dupIdTileCounts: Map<string, Map<number, number>> | null;
}

function buildAdvanceEncounterOccupancy(
  slots: readonly (AdvanceEncounterSlot | null)[],
  width: number,
  total: number,
): AdvanceEncounterOccupancy {
  const occCount = new Int32Array(total);
  const seenIds = new Set<string>();
  let duplicateIdSet: Set<string> | null = null;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s === null || s === undefined) {
      continue;
    }
    const idx = s.pos.y * width + s.pos.x;
    occCount[idx] = (occCount[idx] ?? 0) + 1;
    if (seenIds.has(s.id)) {
      if (duplicateIdSet === null) {
        duplicateIdSet = new Set<string>();
      }
      duplicateIdSet.add(s.id);
    } else {
      seenIds.add(s.id);
    }
  }

  let dupIdTileCounts: Map<string, Map<number, number>> | null = null;
  if (duplicateIdSet !== null) {
    dupIdTileCounts = new Map<string, Map<number, number>>();
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s === null || s === undefined || !duplicateIdSet.has(s.id)) {
        continue;
      }
      const idx = s.pos.y * width + s.pos.x;
      let idCounts = dupIdTileCounts.get(s.id);
      if (idCounts === undefined) {
        idCounts = new Map<number, number>();
        dupIdTileCounts.set(s.id, idCounts);
      }
      idCounts.set(idx, (idCounts.get(idx) ?? 0) + 1);
    }
  }

  return {
    occCount,
    duplicateIdSet,
    dupIdTileCounts,
  };
}

function isTileOccupiedByOtherInOccupancy(
  occ: AdvanceEncounterOccupancy,
  selfId: string,
  selfIdx: number,
  targetIdx: number,
): boolean {
  const count = occ.occCount[targetIdx] ?? 0;
  if (count === 0) {
    return false;
  }
  if (occ.duplicateIdSet === null || !occ.duplicateIdSet.has(selfId)) {
    return targetIdx === selfIdx ? count > 1 : true;
  }
  const idCounts = occ.dupIdTileCounts?.get(selfId);
  return count > (idCounts?.get(targetIdx) ?? 0);
}

function moveSlotInOccupancy(
  occ: AdvanceEncounterOccupancy,
  selfId: string,
  fromIdx: number,
  toIdx: number,
): void {
  occ.occCount[fromIdx] = (occ.occCount[fromIdx] ?? 1) - 1;
  occ.occCount[toIdx] = (occ.occCount[toIdx] ?? 0) + 1;
  const idCounts = occ.dupIdTileCounts?.get(selfId);
  if (idCounts !== undefined) {
    const prevFrom = idCounts.get(fromIdx) ?? 0;
    if (prevFrom <= 1) {
      idCounts.delete(fromIdx);
    } else {
      idCounts.set(fromIdx, prevFrom - 1);
    }
    idCounts.set(toIdx, (idCounts.get(toIdx) ?? 0) + 1);
  }
}

/**
 * Single shared reverse BFS from `goalIdx` (`playerPos`) avoiding walls,
 * active traps, and active static POIs on intermediate tiles (while leaving
 * endpoints passable, matching `findPathInternal`). Yields exact static
 * shortest path lengths in `O(1)` for leash checks, reachability skips, and
 * clockwise-optimal fallback first steps without per-encounter `O(W * H)` BFS.
 */
function computeReverseStaticDistancesToPlayer(
  width: number,
  height: number,
  goalIdx: number,
  walkCache: Uint8Array,
  activeTrapMask: Uint8Array | null,
  activeStaticPoiMask: Uint8Array | null,
): Int32Array {
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);
  if (walkCache[goalIdx] !== 1) {
    return dist;
  }
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  dist[goalIdx] = 0;
  queue[tail++] = goalIdx;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    const curDist = dist[cur] ?? -1;
    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (let dIdx = 0; dIdx < 4; dIdx++) {
      const d = BFS_NEIGHBORS[dIdx];
      if (d === undefined) {
        continue;
      }
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1 || walkCache[nIdx] !== 1) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      const blocked =
        (activeTrapMask !== null && activeTrapMask[nIdx] === 1) ||
        (activeStaticPoiMask !== null && activeStaticPoiMask[nIdx] === 1);
      if (!blocked) {
        queue[tail++] = nIdx;
      }
    }
  }
  return dist;
}

function pickCanonicalStaticStep(
  curIdx: number,
  curDist: number,
  goalIdx: number,
  width: number,
  height: number,
  walkCache: Uint8Array,
  staticDistToPlayer: Int32Array,
  activeTrapMask: Uint8Array | null,
  activeStaticPoiMask: Uint8Array | null,
): number {
  const targetDist = curDist - 1;
  const cx = curIdx % width;
  const cy = Math.trunc(curIdx / width);
  for (let dIdx = 0; dIdx < 4; dIdx++) {
    const d = BFS_NEIGHBORS[dIdx];
    if (d === undefined) {
      continue;
    }
    const nx = cx + d.x;
    const ny = cy + d.y;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    const nIdx = ny * width + nx;
    if (nIdx === goalIdx && targetDist === 0) {
      return nIdx;
    }
    if (walkCache[nIdx] !== 1 || staticDistToPlayer[nIdx] !== targetDist) {
      continue;
    }
    if (
      (activeTrapMask !== null && activeTrapMask[nIdx] === 1) ||
      (activeStaticPoiMask !== null && activeStaticPoiMask[nIdx] === 1)
    ) {
      continue;
    }
    return nIdx;
  }
  return -1;
}

function pickUnoccupiedOptimalStaticStep(
  startIdx: number,
  startDist: number,
  goalIdx: number,
  width: number,
  height: number,
  walkCache: Uint8Array,
  staticDistToPlayer: Int32Array,
  activeTrapMask: Uint8Array | null,
  activeStaticPoiMask: Uint8Array | null,
  occ: AdvanceEncounterOccupancy,
  selfId: string,
): number {
  const targetDist = startDist - 1;
  const cx = startIdx % width;
  const cy = Math.trunc(startIdx / width);
  for (let dIdx = 0; dIdx < 4; dIdx++) {
    const d = BFS_NEIGHBORS[dIdx];
    if (d === undefined) {
      continue;
    }
    const nx = cx + d.x;
    const ny = cy + d.y;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    const nIdx = ny * width + nx;
    if (nIdx === goalIdx) {
      continue;
    }
    if (walkCache[nIdx] !== 1 || staticDistToPlayer[nIdx] !== targetDist) {
      continue;
    }
    if (
      (activeTrapMask !== null && activeTrapMask[nIdx] === 1) ||
      (activeStaticPoiMask !== null && activeStaticPoiMask[nIdx] === 1) ||
      isTileOccupiedByOtherInOccupancy(occ, selfId, startIdx, nIdx)
    ) {
      continue;
    }
    return nIdx;
  }
  return -1;
}

interface AdvanceBfsScratch {
  readonly visitedStamp: Int32Array;
  readonly parent: Int32Array;
  readonly queue: Int32Array;
  stamp: number;
}

interface DynamicStepResult {
  readonly stepIdx: number;
  readonly expansions: number;
  readonly budgetExceeded: boolean;
}

function findFirstStepAvoidingEncounters(
  startIdx: number,
  goalIdx: number,
  width: number,
  height: number,
  walkCache: Uint8Array,
  activeTrapMask: Uint8Array | null,
  activeStaticPoiMask: Uint8Array | null,
  occ: AdvanceEncounterOccupancy,
  selfId: string,
  scratch: AdvanceBfsScratch,
  maxExpansions: number,
): DynamicStepResult {
  if (maxExpansions <= 0) {
    return { stepIdx: -1, expansions: 0, budgetExceeded: true };
  }
  if (scratch.stamp >= 0x7fffffff) {
    scratch.visitedStamp.fill(0);
    scratch.stamp = 1;
  } else {
    scratch.stamp += 1;
  }
  const stamp = scratch.stamp;
  const { visitedStamp, parent, queue } = scratch;

  let head = 0;
  let tail = 0;
  visitedStamp[startIdx] = stamp;
  parent[startIdx] = -1;
  queue[tail++] = startIdx;

  let found = false;
  let expansions = 0;
  let budgetExceeded = false;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    if (cur === goalIdx) {
      found = true;
      break;
    }
    if (expansions >= maxExpansions) {
      budgetExceeded = true;
      break;
    }
    expansions += 1;

    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (let dIdx = 0; dIdx < 4; dIdx++) {
      const d = BFS_NEIGHBORS[dIdx];
      if (d === undefined) {
        continue;
      }
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (visitedStamp[nIdx] === stamp || walkCache[nIdx] !== 1) {
        continue;
      }
      if (nIdx !== goalIdx) {
        if (
          (activeTrapMask !== null && activeTrapMask[nIdx] === 1) ||
          (activeStaticPoiMask !== null && activeStaticPoiMask[nIdx] === 1) ||
          isTileOccupiedByOtherInOccupancy(occ, selfId, startIdx, nIdx)
        ) {
          continue;
        }
      }
      visitedStamp[nIdx] = stamp;
      parent[nIdx] = cur;
      if (nIdx === goalIdx) {
        found = true;
        break;
      }
      queue[tail++] = nIdx;
    }
    if (found) {
      break;
    }
  }

  if (!found) {
    return { stepIdx: -1, expansions, budgetExceeded };
  }

  let cursor = goalIdx;
  let prev = parent[cursor] ?? -1;
  while (prev !== -1 && prev !== startIdx) {
    cursor = prev;
    prev = parent[cursor] ?? -1;
  }
  return {
    stepIdx: prev === startIdx ? cursor : -1,
    expansions,
    budgetExceeded: false,
  };
}

function snapshotIntegerPointInBounds(
  p: unknown,
  width: number,
  height: number,
): Point | null {
  if (!isPlainObject(p)) {
    return null;
  }
  const candidate = p as { readonly x?: unknown; readonly y?: unknown };
  let x: unknown;
  let y: unknown;
  try {
    x = candidate.x;
    y = candidate.y;
  } catch {
    return null;
  }
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    x >= width ||
    y < 0 ||
    y >= height
  ) {
    return null;
  }
  return { x: x + 0, y: y + 0 };
}

function snapshotInteriorPointInBounds(
  p: unknown,
  width: number,
  height: number,
): Point | null {
  const pt = snapshotIntegerPointInBounds(p, width, height);
  if (
    pt === null ||
    pt.x < 1 ||
    pt.x > width - 2 ||
    pt.y < 1 ||
    pt.y > height - 2
  ) {
    return null;
  }
  return pt;
}

function markActiveTraps(
  floor: DungeonFloor,
  width: number,
  height: number,
  existingMask: Uint8Array | null,
  skipStartIdx: number,
  skipGoalIdx: number,
  trapsOverride?: ArraySnapshot | null,
): Uint8Array | null {
  const trapsSnap =
    trapsOverride !== undefined
      ? trapsOverride
      : safeReadArrayWithLength(floor, 'traps');
  if (trapsSnap === null || trapsSnap.length === 0) {
    return existingMask;
  }
  const total = width * height;
  let mask = existingMask;
  for (let i = 0; i < trapsSnap.length; i++) {
    let trap: unknown;
    try {
      trap = trapsSnap.items[i];
    } catch {
      continue;
    }
    if (!isPlainObject(trap)) {
      continue;
    }
    const rec = trap as {
      readonly id?: unknown;
      readonly triggered?: unknown;
      readonly disarmed?: unknown;
      readonly pos?: unknown;
    };
    let id: unknown;
    let triggered: unknown;
    let disarmed: unknown;
    let rawPos: unknown;
    try {
      id = rec.id;
      triggered = rec.triggered;
      disarmed = rec.disarmed;
      rawPos = rec.pos;
    } catch {
      continue;
    }
    if (typeof id !== 'string' || triggered !== false || disarmed !== false) {
      continue;
    }
    const trapPos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (trapPos === null) {
      continue;
    }
    const tIdx = trapPos.y * width + trapPos.x;
    if (tIdx !== skipStartIdx && tIdx !== skipGoalIdx) {
      if (mask === null) {
        mask = new Uint8Array(total);
      }
      mask[tIdx] = 1;
    }
  }
  return mask;
}

interface StaticPoiMaskOverrides {
  readonly hasStairsPos?: boolean;
  readonly stairsPos?: unknown;
  readonly shrines?: ArraySnapshot | null;
  readonly sanctuaries?: ArraySnapshot | null;
  readonly vaults?: ArraySnapshot | null;
  readonly vaultsActivePositions?: readonly Point[];
  readonly altars?: ArraySnapshot | null;
  readonly eliteTrials?: ArraySnapshot | null;
  readonly secretRooms?: ArraySnapshot | null;
}

function markActiveStaticPois(
  floor: DungeonFloor,
  width: number,
  height: number,
  existingMask: Uint8Array | null,
  skipStartIdx: number,
  skipGoalIdx: number,
  overrides?: StaticPoiMaskOverrides,
): Uint8Array | null {
  const total = width * height;
  let mask = existingMask;

  const markSnappedPoint = (pos: Point): void => {
    const idx = pos.y * width + pos.x;
    if (idx === skipStartIdx || idx === skipGoalIdx) {
      return;
    }
    if (mask === null) {
      mask = new Uint8Array(total);
    }
    mask[idx] = 1;
  };

  const markPoint = (rawPos: unknown): void => {
    const pos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (pos === null) {
      return;
    }
    markSnappedPoint(pos);
  };

  if (overrides?.hasStairsPos === true) {
    markPoint(overrides.stairsPos);
  } else {
    const stairsPosRead = tryReadProp(floor, 'stairsPos');
    if (stairsPosRead.ok) {
      markPoint(stairsPosRead.value);
    }
  }

  const shrines =
    overrides !== undefined && overrides.shrines !== undefined
      ? overrides.shrines
      : safeReadArrayWithLength(floor, 'shrines');
  if (shrines !== null) {
    for (let i = 0; i < shrines.length; i++) {
      let shrine: unknown;
      try {
        shrine = shrines.items[i];
      } catch {
        continue;
      }
      if (!isPlainObject(shrine)) {
        continue;
      }
      const rec = shrine as {
        readonly id?: unknown;
        readonly claimed?: unknown;
        readonly pos?: unknown;
      };
      try {
        if (typeof rec.id === 'string' && rec.claimed === false) {
          markPoint(rec.pos);
        }
      } catch {
        continue;
      }
    }
  }

  const sanctuaries =
    overrides !== undefined && overrides.sanctuaries !== undefined
      ? overrides.sanctuaries
      : safeReadArrayWithLength(floor, 'sanctuaries');
  if (sanctuaries !== null) {
    for (let i = 0; i < sanctuaries.length; i++) {
      let sanctuary: unknown;
      try {
        sanctuary = sanctuaries.items[i];
      } catch {
        continue;
      }
      if (!isPlainObject(sanctuary)) {
        continue;
      }
      const rec = sanctuary as {
        readonly id?: unknown;
        readonly used?: unknown;
        readonly pos?: unknown;
      };
      try {
        if (typeof rec.id === 'string' && rec.used === false) {
          markPoint(rec.pos);
        }
      } catch {
        continue;
      }
    }
  }

  if (overrides?.vaultsActivePositions !== undefined) {
    for (let i = 0; i < overrides.vaultsActivePositions.length; i++) {
      const pos = overrides.vaultsActivePositions[i];
      if (pos !== undefined) {
        markSnappedPoint(pos);
      }
    }
  } else {
    const vaults =
      overrides !== undefined && overrides.vaults !== undefined
        ? overrides.vaults
        : safeReadArrayWithLength(floor, 'vaults');
    if (vaults !== null) {
      for (let i = 0; i < vaults.length; i++) {
        let vault: unknown;
        try {
          vault = vaults.items[i];
        } catch {
          continue;
        }
        if (!isPlainObject(vault)) {
          continue;
        }
        const rec = vault as {
          readonly id?: unknown;
          readonly opened?: unknown;
          readonly pos?: unknown;
        };
        try {
          if (typeof rec.id === 'string' && rec.opened === false) {
            markPoint(rec.pos);
          }
        } catch {
          continue;
        }
      }
    }
  }

  const altars =
    overrides !== undefined && overrides.altars !== undefined
      ? overrides.altars
      : safeReadArrayWithLength(floor, 'altars');
  if (altars !== null) {
    for (let i = 0; i < altars.length; i++) {
      let altar: unknown;
      try {
        altar = altars.items[i];
      } catch {
        continue;
      }
      if (!isPlainObject(altar)) {
        continue;
      }
      const rec = altar as {
        readonly id?: unknown;
        readonly used?: unknown;
        readonly pos?: unknown;
      };
      try {
        if (typeof rec.id === 'string' && rec.used === false) {
          markPoint(rec.pos);
        }
      } catch {
        continue;
      }
    }
  }

  const eliteTrials =
    overrides !== undefined && overrides.eliteTrials !== undefined
      ? overrides.eliteTrials
      : safeReadArrayWithLength(floor, 'eliteTrials');
  if (eliteTrials !== null) {
    for (let i = 0; i < eliteTrials.length; i++) {
      let trial: unknown;
      try {
        trial = eliteTrials.items[i];
      } catch {
        continue;
      }
      if (!isPlainObject(trial)) {
        continue;
      }
      const rec = trial as {
        readonly id?: unknown;
        readonly resolved?: unknown;
        readonly pos?: unknown;
      };
      try {
        if (typeof rec.id === 'string' && rec.resolved === false) {
          markPoint(rec.pos);
        }
      } catch {
        continue;
      }
    }
  }

  const secretRooms =
    overrides !== undefined && overrides.secretRooms !== undefined
      ? overrides.secretRooms
      : safeReadArrayWithLength(floor, 'secretRooms');
  if (secretRooms !== null) {
    for (let i = 0; i < secretRooms.length; i++) {
      let secretRoom: unknown;
      try {
        secretRoom = secretRooms.items[i];
      } catch {
        continue;
      }
      if (!isPlainObject(secretRoom)) {
        continue;
      }
      const rec = secretRoom as {
        readonly id?: unknown;
        readonly revealed?: unknown;
        readonly claimed?: unknown;
        readonly pos?: unknown;
      };
      try {
        if (
          typeof rec.id === 'string' &&
          rec.revealed === true &&
          rec.claimed === false
        ) {
          markPoint(rec.pos);
        }
      } catch {
        continue;
      }
    }
  }

  return mask;
}

const DIRECTION_DELTAS: Readonly<Record<Direction, Point>> = {
  up: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

/** Fixed clockwise BFS neighbor order: up, right, down, left. */
const BFS_NEIGHBORS: readonly Point[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

/**
 * Purely moves the player one step in `dir`.
 *
 * Conventions:
 * - Invalid direction, invalid grid/player position, out-of-bounds, or `'wall'`
 *   tile -> `moved: false`, `outcome: 'blocked'`.
 * - Unresolved encounter on target tile -> **bump-to-engage**: player stays on
 *   their previous tile (`moved: false`, `outcome: 'encounter'`) so fleeing or
 *   probing pact conditions leaves the player on a valid open tile. Resolved
 *   encounters are walked over freely.
 * - Unclaimed shrine on target tile -> player steps onto the tile (`moved: true`,
 *   `outcome: 'shrine'`, FOV updated). Shrine remains unclaimed until the outer
 *   run state commits the player's choice via `markShrineClaimed`.
 * - Unused sanctuary on target tile -> player steps onto the tile (`moved: true`,
 *   `outcome: 'sanctuary'`, FOV updated).
 * - Unopened treasure vault on target tile -> player steps onto the tile
 *   (`moved: true`, `outcome: 'vault'`, `vaultId`, FOV updated). Opened vaults
 *   are walked over freely as `'moved'`.
 * - Unused blood-pact altar on target tile -> player steps onto the tile
 *   (`moved: true`, `outcome: 'altar'`, `altarId`, FOV updated). Used altars
 *   are walked over freely as `'moved'`.
 * - Unresolved elite trial chamber on target tile -> player steps onto the tile
 *   (`moved: true`, `outcome: 'elite_trial'`, `eliteTrialId`, FOV updated).
 *   Resolved elite trials are walked over freely as `'moved'`.
 * - `'stairs_down'` on target tile -> player steps onto the tile (`moved: true`,
 *   `outcome: 'stairs'`, FOV updated).
 * - Revealed unclaimed secret room reward (`revealed === true && claimed === false`)
 *   on target tile -> player steps onto the tile (`moved: true`,
 *   `outcome: 'secret'`, `secretRoomId`, FOV updated). Claimed secret rooms are
 *   walked over freely as `'moved'`.
 * - Active corridor trap (`triggered === false && disarmed === false`) on target tile -> player
 *   steps onto the tile (`moved: true`, `outcome: 'trap'`, `trapId`, FOV
 *   updated). Triggered or disarmed traps are walked over freely as `'moved'`.
 * - Open floor/corridor -> player steps onto the tile (`moved: true`,
 *   `outcome: 'moved'`, FOV updated).
 */
export function movePlayer(floor: DungeonFloor, dir: Direction): MoveResult {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  const { width, height, tiles } = grid;
  const playerPosRead = tryReadProp(floor, 'playerPos');
  if (!playerPosRead.ok) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }
  const playerPos = snapshotIntegerPointInBounds(
    playerPosRead.value,
    width,
    height,
  );
  if (playerPos === null) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  if (
    typeof dir !== 'string' ||
    !Object.prototype.hasOwnProperty.call(DIRECTION_DELTAS, dir)
  ) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  const delta = DIRECTION_DELTAS[dir];
  const targetX = playerPos.x + delta.x;
  const targetY = playerPos.y + delta.y;

  if (
    targetX < 0 ||
    targetX >= width ||
    targetY < 0 ||
    targetY >= height
  ) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  const targetTile = readTileAtIndex(tiles, targetY * width + targetX);
  if (targetTile === 'wall') {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  const encountersRead = tryReadProp(floor, 'encounters');
  if (!encountersRead.ok) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }
  const encountersSnap = snapshotArray(encountersRead.value);
  if (encountersSnap !== null) {
    for (let i = 0; i < encountersSnap.length; i++) {
      let rawEnc: unknown;
      try {
        rawEnc = encountersSnap.items[i];
      } catch {
        continue;
      }
      if (!isPlainObject(rawEnc)) {
        continue;
      }
      const enc = rawEnc as EncounterNode;
      let encId: unknown;
      let resolved: unknown;
      let rawPos: unknown;
      try {
        encId = enc.id;
        resolved = enc.resolved;
        if (typeof encId !== 'string' || resolved !== false) {
          continue;
        }
        rawPos = enc.pos;
      } catch {
        continue;
      }
      const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
      if (encPos !== null && encPos.x === targetX && encPos.y === targetY) {
        let graceSteps = 0;
        try {
          graceSteps = computeActiveDisengageGraceSteps(
            resolved,
            enc.tier,
            enc.disengageGraceSteps,
          );
        } catch {
          graceSteps = 0;
        }
        if (graceSteps >= 2) {
          continue;
        }
        return {
          floor,
          moved: false,
          outcome: 'encounter',
          encounterId: encId,
        };
      }
    }
  }

  const nextFloorBase = cloneFloorSafe(
    floor,
    { width, height, tiles, playerPos: { x: targetX, y: targetY } },
    { encounters: encountersRead.value },
  );
  if (nextFloorBase === null) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  const movedFloor = updateFloorVisibility(nextFloorBase);

  const shrineId = findMatchingPoiIdAt(
    movedFloor,
    'shrines',
    targetX,
    targetY,
    width,
    height,
    (s) => s['claimed'] === false,
  );
  if (shrineId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'shrine',
      shrineId,
    };
  }

  const sanctuaryId = findMatchingPoiIdAt(
    movedFloor,
    'sanctuaries',
    targetX,
    targetY,
    width,
    height,
    (s) => s['used'] === false,
  );
  if (sanctuaryId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'sanctuary',
      sanctuaryId,
    };
  }

  const vaultId = findMatchingPoiIdAt(
    movedFloor,
    'vaults',
    targetX,
    targetY,
    width,
    height,
    (v) => v['opened'] === false,
  );
  if (vaultId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'vault',
      vaultId,
    };
  }

  const altarId = findMatchingPoiIdAt(
    movedFloor,
    'altars',
    targetX,
    targetY,
    width,
    height,
    (a) => a['used'] === false,
  );
  if (altarId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'altar',
      altarId,
    };
  }

  const eliteTrialId = findMatchingPoiIdAt(
    movedFloor,
    'eliteTrials',
    targetX,
    targetY,
    width,
    height,
    (t) => t['resolved'] === false,
  );
  if (eliteTrialId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'elite_trial',
      eliteTrialId,
    };
  }

  if (targetTile === 'stairs_down') {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'stairs',
    };
  }

  const secretRoomId = findMatchingPoiIdAt(
    movedFloor,
    'secretRooms',
    targetX,
    targetY,
    width,
    height,
    (s) => s['revealed'] === true && s['claimed'] === false,
  );
  if (secretRoomId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'secret',
      secretRoomId,
    };
  }

  const trapId = findMatchingPoiIdAt(
    movedFloor,
    'traps',
    targetX,
    targetY,
    width,
    height,
    (t) => t['triggered'] === false && t['disarmed'] === false,
  );
  if (trapId !== null) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'trap',
      trapId,
    };
  }

  return {
    floor: movedFloor,
    moved: true,
    outcome: 'moved',
  };
}

type EncounterPrefixScanEntry =
  | { readonly kind: 'skip' }
  | { readonly kind: 'threw' }
  | { readonly kind: 'id_threw' }
  | { readonly kind: 'resolved_threw' }
  | { readonly kind: 'other_string_id' }
  | { readonly kind: 'other_resolved' };

function markSingleFlagPoi<T extends object>(
  floor: DungeonFloor,
  key: 'shrines' | 'sanctuaries' | 'vaults' | 'altars' | 'eliteTrials',
  targetId: string,
  flagKey: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof targetId !== 'string') {
    return floor;
  }
  const snap = safeReadArrayWithLength(floor, key);
  if (snap === null) {
    return floor;
  }
  let matchIdx = -1;
  let matchedItem: T | null = null;
  const prefixItems: unknown[] = [];

  for (let i = 0; i < snap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = snap.items[i];
    } catch {
      return floor;
    }
    prefixItems.push(rawItem);
    if (!isPlainObject(rawItem)) {
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    try {
      const id = rec['id'];
      if (typeof id !== 'string' || id !== targetId) {
        continue;
      }
      if (rec[flagKey] !== false) {
        continue;
      }
    } catch {
      continue;
    }
    matchIdx = i;
    matchedItem = rawItem as T;
    break;
  }

  if (matchIdx === -1 || matchedItem === null) {
    return floor;
  }

  const nextList = safeReplaceArrayMatch<T>(
    snap,
    { idx: matchIdx, item: matchedItem },
    (item) =>
      cloneObjectSafe(item, { [flagKey]: true }, { id: targetId }),
    prefixItems,
  );
  if (nextList === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { [key]: nextList }, {}) ?? floor;
}

/**
 * Pure helper to mark an encounter resolved (e.g. defeated, pacted, or dismissed).
 * Automatically unlocks stairs once all `'boss'` encounters on the floor are resolved.
 * Never mutates the input floor.
 */
export function markEncounterResolved(
  floor: DungeonFloor,
  encounterId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof encounterId !== 'string') {
    return floor;
  }
  const encountersSnap = safeReadArrayWithLength(floor, 'encounters');
  if (encountersSnap === null) {
    return floor;
  }

  let matchIdx = -1;
  let matchedItem: EncounterNode | null = null;
  const prefixItems: unknown[] = [];
  const prefixScan: EncounterPrefixScanEntry[] = [];

  for (let i = 0; i < encountersSnap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = encountersSnap.items[i];
    } catch {
      return floor;
    }
    prefixItems.push(rawItem);
    if (rawItem === undefined || rawItem === null || typeof rawItem !== 'object') {
      prefixScan.push({ kind: 'skip' });
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(rawItem);
    } catch {
      prefixScan.push({ kind: 'threw' });
      continue;
    }
    if (isArr) {
      prefixScan.push({ kind: 'skip' });
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    let id: unknown;
    try {
      id = rec['id'];
    } catch {
      prefixScan.push({ kind: 'id_threw' });
      continue;
    }
    if (typeof id !== 'string') {
      prefixScan.push({ kind: 'skip' });
      continue;
    }
    if (id !== encounterId) {
      prefixScan.push({ kind: 'other_string_id' });
      continue;
    }
    let resolved: unknown;
    try {
      resolved = rec['resolved'];
    } catch {
      prefixScan.push({ kind: 'resolved_threw' });
      continue;
    }
    if (resolved === false) {
      matchIdx = i;
      matchedItem = rawItem as EncounterNode;
      break;
    }
    prefixScan.push({ kind: 'other_resolved' });
  }

  if (matchIdx === -1 || matchedItem === null) {
    return floor;
  }

  const stairsUnlockedRead = tryReadProp(floor, 'stairsUnlocked');
  if (!stairsUnlockedRead.ok) {
    return floor;
  }

  const encounters = safeReplaceArrayMatch<EncounterNode>(
    encountersSnap,
    { idx: matchIdx, item: matchedItem },
    (e) =>
      cloneObjectSafe(
        e,
        { resolved: true },
        { id: encounterId },
        OMIT_DISENGAGE_GRACE_KEYS,
      ),
    prefixItems,
  );
  if (encounters === null) {
    return floor;
  }

  let hasUnresolvedBoss = false;
  if (stairsUnlockedRead.value !== true) {
    for (let i = 0; i < encounters.length; i++) {
      if (i === matchIdx) {
        continue;
      }
      const enc = encounters[i];
      if (i < matchIdx) {
        const seen = prefixScan[i];
        if (
          seen === undefined ||
          seen.kind === 'skip' ||
          seen.kind === 'other_resolved'
        ) {
          continue;
        }
        if (seen.kind === 'threw') {
          hasUnresolvedBoss = true;
          break;
        }
        if (enc === undefined || enc === null || typeof enc !== 'object') {
          continue;
        }
        try {
          if (enc.tier !== 'boss') {
            continue;
          }
          if (seen.kind === 'resolved_threw') {
            hasUnresolvedBoss = true;
            break;
          }
          if (enc.resolved === false) {
            // Both 'other_string_id' (valid string id) and 'id_threw' (boss
            // whose id getter threw) must fail closed and keep stairs locked.
            hasUnresolvedBoss = true;
            break;
          }
        } catch {
          hasUnresolvedBoss = true;
          break;
        }
      } else {
        if (enc === undefined || enc === null || typeof enc !== 'object') {
          continue;
        }
        try {
          if (Array.isArray(enc)) {
            continue;
          }
          if (enc.tier !== 'boss') {
            continue;
          }
          if (enc.resolved !== false) {
            continue;
          }
          if (typeof enc.id === 'string') {
            hasUnresolvedBoss = true;
            break;
          }
        } catch {
          hasUnresolvedBoss = true;
          break;
        }
      }
    }
  }
  const stairsUnlocked =
    stairsUnlockedRead.value === true ? true : !hasUnresolvedBoss;
  return (
    cloneFloorSafe(floor, { encounters, stairsUnlocked }, {}) ?? floor
  );
}

/**
 * Pure helper to mark a relic shrine claimed.
 * Never mutates the input floor.
 */
export function markShrineClaimed(
  floor: DungeonFloor,
  shrineId: string,
): DungeonFloor {
  return markSingleFlagPoi<ShrineNode>(floor, 'shrines', shrineId, 'claimed');
}

/**
 * Pure helper to mark a rest sanctuary node used.
 * Never mutates the input floor.
 */
export function markSanctuaryUsed(
  floor: DungeonFloor,
  sanctuaryId: string,
): DungeonFloor {
  return markSingleFlagPoi<SanctuaryNode>(
    floor,
    'sanctuaries',
    sanctuaryId,
    'used',
  );
}

/**
 * Pure helper to mark a treasure vault opened.
 * Idempotent and never mutates the input floor.
 */
export function markVaultOpened(
  floor: DungeonFloor,
  vaultId: string,
): DungeonFloor {
  return markSingleFlagPoi<VaultNode>(floor, 'vaults', vaultId, 'opened');
}

/**
 * Pure helper to mark a blood-pact altar used.
 * Idempotent and never mutates the input floor.
 */
export function markAltarUsed(
  floor: DungeonFloor,
  altarId: string,
): DungeonFloor {
  return markSingleFlagPoi<AltarNode>(floor, 'altars', altarId, 'used');
}

/**
 * Pure helper to mark an elite trial chamber resolved.
 * Idempotent and never mutates the input floor.
 */
export function markEliteTrialResolved(
  floor: DungeonFloor,
  eliteTrialId: string,
): DungeonFloor {
  return markSingleFlagPoi<EliteTrialNode>(
    floor,
    'eliteTrials',
    eliteTrialId,
    'resolved',
  );
}

/**
 * Pure, immutable, deterministic, idempotent helper to reveal a breakable-wall
 * secret room by `id` or by a `Point` matching `crackedWallPos`.
 *
 * Requires an unrevealed, unclaimed `SecretRoomNode` whose `crackedWallPos` is
 * strictly interior (`1 <= x <= width - 2`, `1 <= y <= height - 2`, never
 * breaching the outer perimeter border) and currently `'wall'`.
 *
 * When revealed, copies `tiles` turning `crackedWallPos` from `'wall'` to
 * `'floor'`, marks the matching secret room `{ ...s, revealed: true }`, and
 * recomputes `visible` and `explored` via `updateFloorVisibility`.
 * Fails closed returning `{ floor, revealed: false }` with the exact same
 * `floor` reference on invalid, missing, or already-revealed inputs.
 */
export function revealSecretRoom(
  floor: DungeonFloor,
  secretRoomIdOrPos: string | Point,
): RevealSecretRoomResult {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return { floor, revealed: false };
  }
  const { width, height, tiles: gridTiles } = grid;
  const secretRoomsRead = tryReadProp(floor, 'secretRooms');
  if (!secretRoomsRead.ok) {
    return { floor, revealed: false };
  }
  const secretRoomsSnap = snapshotArray(secretRoomsRead.value);
  if (secretRoomsSnap === null) {
    return { floor, revealed: false };
  }

  let matchById: string | null = null;
  let matchByPos: Point | null = null;
  if (typeof secretRoomIdOrPos === 'string') {
    matchById = secretRoomIdOrPos;
  } else {
    const interiorPos = snapshotInteriorPointInBounds(
      secretRoomIdOrPos,
      width,
      height,
    );
    if (interiorPos !== null) {
      matchByPos = interiorPos;
    } else {
      return { floor, revealed: false };
    }
  }

  let matchedIdx = -1;
  let matchedItem: SecretRoomNode | null = null;
  let matchedId: string | null = null;
  let matchedWallPos: Point | null = null;
  const prefixItems: unknown[] = [];
  let memoizedTiles: Map<number, SafeReadResult> | null = null;

  for (let i = 0; i < secretRoomsSnap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = secretRoomsSnap.items[i];
    } catch {
      return { floor, revealed: false };
    }
    prefixItems.push(rawItem);
    if (!isPlainObject(rawItem)) {
      continue;
    }
    const candidate = rawItem as SecretRoomNode;
    let itemId: unknown;
    let revealed: unknown;
    let claimed: unknown;
    let rawWallPos: unknown;
    try {
      itemId = candidate.id;
      revealed = candidate.revealed;
      claimed = candidate.claimed;
      if (typeof itemId !== 'string' || revealed !== false || claimed !== false) {
        continue;
      }
      rawWallPos = candidate.crackedWallPos;
    } catch {
      continue;
    }
    const wallPos = snapshotInteriorPointInBounds(rawWallPos, width, height);
    if (wallPos === null) {
      continue;
    }
    const matched =
      matchById !== null
        ? itemId === matchById
        : matchByPos !== null &&
          wallPos.x === matchByPos.x &&
          wallPos.y === matchByPos.y;
    if (!matched) {
      continue;
    }
    const wallIdx = wallPos.y * width + wallPos.x;
    let wallRead: SafeReadResult;
    const cachedWall = memoizedTiles?.get(wallIdx);
    if (cachedWall !== undefined) {
      wallRead = cachedWall;
    } else {
      try {
        wallRead = { ok: true, value: gridTiles[wallIdx] };
      } catch {
        wallRead = { ok: false };
      }
      if (memoizedTiles === null) {
        memoizedTiles = new Map<number, SafeReadResult>();
      }
      memoizedTiles.set(wallIdx, wallRead);
    }
    if (!wallRead.ok || wallRead.value !== 'wall') {
      continue;
    }
    matchedIdx = i;
    matchedItem = candidate;
    matchedId = itemId;
    matchedWallPos = wallPos;
    break;
  }

  if (
    matchedIdx === -1 ||
    matchedItem === null ||
    matchedId === null ||
    matchedWallPos === null
  ) {
    return { floor, revealed: false };
  }

  const chamberTilesRead = tryReadProp(matchedItem, 'chamberTiles');
  if (!chamberTilesRead.ok) {
    return { floor, revealed: false };
  }
  const rawChamberTiles = chamberTilesRead.value;
  if (rawChamberTiles !== undefined) {
    let chambersIsArray = false;
    try {
      chambersIsArray = Array.isArray(rawChamberTiles);
    } catch {
      return { floor, revealed: false };
    }
    if (chambersIsArray && snapshotArray(rawChamberTiles) === null) {
      return { floor, revealed: false };
    }
  }

  const matchedWallIdx = matchedWallPos.y * width + matchedWallPos.x;
  const total = width * height;
  const tiles = new Array<TileKind>(total);
  try {
    for (let i = 0; i < total; i++) {
      if (i === matchedWallIdx) {
        tiles[i] = 'floor';
      } else {
        const cached = memoizedTiles?.get(i);
        if (cached !== undefined) {
          if (!cached.ok) {
            return { floor, revealed: false };
          }
          tiles[i] = cached.value as TileKind;
        } else {
          tiles[i] = gridTiles[i] as TileKind;
        }
      }
    }
  } catch {
    return { floor, revealed: false };
  }

  const updatedSecret = cloneObjectSafe(
    matchedItem,
    {
      revealed: true,
      crackedWallPos: { x: matchedWallPos.x, y: matchedWallPos.y },
    },
    {
      id: matchedId,
      claimed: false,
      chamberTiles: rawChamberTiles,
    },
  );
  if (updatedSecret === null) {
    return { floor, revealed: false };
  }

  const secretRooms = safeReplaceArrayMatch<SecretRoomNode>(
    secretRoomsSnap,
    { idx: matchedIdx, item: matchedItem },
    () => updatedSecret,
    prefixItems,
  );
  if (secretRooms === null) {
    return { floor, revealed: false };
  }

  const nextFloorBase = cloneFloorSafe(
    floor,
    { width, height, tiles, secretRooms },
    {},
  );
  if (nextFloorBase === null) {
    return { floor, revealed: false };
  }

  const updatedFloor = updateFloorVisibility(nextFloorBase);

  return {
    floor: updatedFloor,
    revealed: true,
    secretRoomId: matchedId,
  };
}

/**
 * Pure helper to mark a revealed secret room's interior reward claimed.
 * Requires `revealed === true && claimed === false` (refuses claiming an
 * unrevealed secret room). Idempotent and never mutates the input floor.
 */
export function markSecretRoomClaimed(
  floor: DungeonFloor,
  secretRoomId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof secretRoomId !== 'string') {
    return floor;
  }
  const secretRoomsSnap = safeReadArrayWithLength(floor, 'secretRooms');
  if (secretRoomsSnap === null) {
    return floor;
  }
  let matchIdx = -1;
  let matchedItem: SecretRoomNode | null = null;
  const prefixItems: unknown[] = [];

  for (let i = 0; i < secretRoomsSnap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = secretRoomsSnap.items[i];
    } catch {
      return floor;
    }
    prefixItems.push(rawItem);
    if (!isPlainObject(rawItem)) {
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    try {
      const id = rec['id'];
      if (typeof id !== 'string' || id !== secretRoomId) {
        continue;
      }
      if (rec['revealed'] !== true || rec['claimed'] !== false) {
        continue;
      }
    } catch {
      continue;
    }
    matchIdx = i;
    matchedItem = rawItem as SecretRoomNode;
    break;
  }

  if (matchIdx === -1 || matchedItem === null) {
    return floor;
  }
  const secretRooms = safeReplaceArrayMatch<SecretRoomNode>(
    secretRoomsSnap,
    { idx: matchIdx, item: matchedItem },
    (s) =>
      cloneObjectSafe(
        s,
        { claimed: true },
        { id: secretRoomId, revealed: true },
      ),
    prefixItems,
  );
  if (secretRooms === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { secretRooms }, {}) ?? floor;
}

/**
 * Pure helper to mark a corridor trap triggered and reveal it (`visible: true`).
 * Enforces mutual exclusion against already-disarmed traps, fails closed on
 * corrupted non-boolean `triggered`/`disarmed` flags, heals legacy
 * `{ triggered: true, disarmed: false, visible: false }` entries, and is
 * idempotent once triggered and visible. Safely returns `floor` on malformed
 * inputs and never mutates input.
 */
export function markTrapTriggered(
  floor: DungeonFloor,
  trapId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof trapId !== 'string') {
    return floor;
  }
  const trapsSnap = safeReadArrayWithLength(floor, 'traps');
  if (trapsSnap === null) {
    return floor;
  }
  let matchIdx = -1;
  let matchedItem: TrapNode | null = null;
  let legacyMatchIdx = -1;
  let legacyMatchItem: TrapNode | null = null;
  const prefixItems: unknown[] = [];

  for (let i = 0; i < trapsSnap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = trapsSnap.items[i];
    } catch {
      return floor;
    }
    prefixItems.push(rawItem);
    if (!isPlainObject(rawItem)) {
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    try {
      const id = rec['id'];
      if (typeof id !== 'string' || id !== trapId) {
        continue;
      }
      const triggered = rec['triggered'];
      const disarmed = rec['disarmed'];
      if (disarmed !== false) {
        continue;
      }
      if (triggered === false) {
        matchIdx = i;
        matchedItem = rawItem as TrapNode;
        break;
      }
      if (
        triggered === true &&
        legacyMatchIdx === -1 &&
        rec['visible'] !== true
      ) {
        legacyMatchIdx = i;
        legacyMatchItem = rawItem as TrapNode;
      }
    } catch {
      continue;
    }
  }

  const finalIdx = matchIdx !== -1 ? matchIdx : legacyMatchIdx;
  const finalItem = matchedItem ?? legacyMatchItem;
  if (finalIdx === -1 || finalItem === null) {
    return floor;
  }
  const traps = safeReplaceArrayMatch<TrapNode>(
    trapsSnap,
    { idx: finalIdx, item: finalItem },
    (t) =>
      cloneObjectSafe(
        t,
        { triggered: true, visible: true },
        { id: trapId, disarmed: false },
      ),
    prefixItems,
  );
  if (traps === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { traps }, {}) ?? floor;
}

/**
 * Pure helper to mark a corridor trap disarmed and reveal it (`visible: true`).
 * Enforces mutual exclusion against already-triggered traps, fails closed on
 * corrupted non-boolean `triggered`/`disarmed` flags, heals legacy
 * `{ triggered: false, disarmed: true, visible: false }` entries, and is
 * idempotent once disarmed and visible. Safely returns `floor` on malformed
 * inputs and never mutates input.
 */
export function markTrapDisarmed(
  floor: DungeonFloor,
  trapId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof trapId !== 'string') {
    return floor;
  }
  const trapsSnap = safeReadArrayWithLength(floor, 'traps');
  if (trapsSnap === null) {
    return floor;
  }
  let matchIdx = -1;
  let matchedItem: TrapNode | null = null;
  let legacyMatchIdx = -1;
  let legacyMatchItem: TrapNode | null = null;
  const prefixItems: unknown[] = [];

  for (let i = 0; i < trapsSnap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = trapsSnap.items[i];
    } catch {
      return floor;
    }
    prefixItems.push(rawItem);
    if (!isPlainObject(rawItem)) {
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    try {
      const id = rec['id'];
      if (typeof id !== 'string' || id !== trapId) {
        continue;
      }
      const triggered = rec['triggered'];
      const disarmed = rec['disarmed'];
      if (triggered !== false) {
        continue;
      }
      if (disarmed === false) {
        matchIdx = i;
        matchedItem = rawItem as TrapNode;
        break;
      }
      if (
        disarmed === true &&
        legacyMatchIdx === -1 &&
        rec['visible'] !== true
      ) {
        legacyMatchIdx = i;
        legacyMatchItem = rawItem as TrapNode;
      }
    } catch {
      continue;
    }
  }

  const finalIdx = matchIdx !== -1 ? matchIdx : legacyMatchIdx;
  const finalItem = matchedItem ?? legacyMatchItem;
  if (finalIdx === -1 || finalItem === null) {
    return floor;
  }
  const traps = safeReplaceArrayMatch<TrapNode>(
    trapsSnap,
    { idx: finalIdx, item: finalItem },
    (t) =>
      cloneObjectSafe(
        t,
        { disarmed: true, visible: true },
        { id: trapId, triggered: false },
      ),
    prefixItems,
  );
  if (traps === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { traps }, {}) ?? floor;
}

function readTileAtIndex(
  tiles: readonly TileKind[],
  index: number,
): TileKind {
  let raw: unknown;
  try {
    raw = tiles[index];
  } catch {
    return 'wall';
  }
  return raw === 'floor' || raw === 'corridor' || raw === 'stairs_down'
    ? raw
    : 'wall';
}

function isWalkableTileAtIndex(
  tiles: readonly TileKind[],
  index: number,
): boolean {
  return readTileAtIndex(tiles, index) !== 'wall';
}

/**
 * Tri-state per-tile walkability memo (`0 = unread`, `1 = walkable`, `2 = wall`)
 * so every index in `tiles` is read at most once across endpoint checks and BFS.
 */
function isWalkableAtCached(
  tiles: readonly TileKind[],
  walkCache: Uint8Array,
  index: number,
): boolean {
  const cached = walkCache[index];
  if (cached === 1) {
    return true;
  }
  if (cached === 2) {
    return false;
  }
  const walkable = isWalkableTileAtIndex(tiles, index);
  walkCache[index] = walkable ? 1 : 2;
  return walkable;
}

type WalkDistancesResult =
  | { readonly ok: true; readonly dist: Int32Array }
  | { readonly ok: false };

function computeWalkDistances(
  floor: DungeonFloor,
  origin: Point,
  maxDistance: number,
  avoidTraps: boolean,
  avoidStaticPois: boolean,
  gridSnapshot?: ValidGridSnapshot,
  cachedFloorProps?: Record<string, unknown>,
): WalkDistancesResult {
  const grid = gridSnapshot ?? snapshotValidGrid(floor);
  if (grid === null) {
    return { ok: true, dist: new Int32Array(0) };
  }
  const { width, height, tiles } = grid;
  const originPos = snapshotIntegerPointInBounds(origin, width, height);
  if (originPos === null) {
    return { ok: true, dist: new Int32Array(0) };
  }
  const startIdx = originPos.y * width + originPos.x;
  if (!isWalkableTileAtIndex(tiles, startIdx)) {
    return { ok: true, dist: new Int32Array(0) };
  }

  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  const readOnceAndCache = (key: keyof DungeonFloor): SafeReadResult => {
    if (
      cachedFloorProps !== undefined &&
      Object.prototype.hasOwnProperty.call(cachedFloorProps, key)
    ) {
      return { ok: true, value: cachedFloorProps[key] };
    }
    const read = tryReadProp(floor, key);
    if (read.ok && cachedFloorProps !== undefined) {
      cachedFloorProps[key] = read.value;
    }
    return read;
  };

  let blocked: Uint8Array | null = null;
  if (avoidTraps) {
    const trapsRead = readOnceAndCache('traps');
    if (!trapsRead.ok) {
      return { ok: false };
    }
    blocked = markActiveTraps(
      floor,
      width,
      height,
      blocked,
      startIdx,
      -1,
      snapshotArray(trapsRead.value),
    );
  }
  if (avoidStaticPois) {
    const stairsPosRead = readOnceAndCache('stairsPos');
    const shrinesRead = readOnceAndCache('shrines');
    const sanctuariesRead = readOnceAndCache('sanctuaries');
    const vaultsRead = readOnceAndCache('vaults');
    const altarsRead = readOnceAndCache('altars');
    const eliteTrialsRead = readOnceAndCache('eliteTrials');
    const secretRoomsRead = readOnceAndCache('secretRooms');
    if (
      !stairsPosRead.ok ||
      !shrinesRead.ok ||
      !sanctuariesRead.ok ||
      !vaultsRead.ok ||
      !altarsRead.ok ||
      !eliteTrialsRead.ok ||
      !secretRoomsRead.ok
    ) {
      return { ok: false };
    }
    blocked = markActiveStaticPois(floor, width, height, blocked, startIdx, -1, {
      hasStairsPos: true,
      stairsPos: stairsPosRead.value,
      shrines: snapshotArray(shrinesRead.value),
      sanctuaries: snapshotArray(sanctuariesRead.value),
      vaults: snapshotArray(vaultsRead.value),
      altars: snapshotArray(altarsRead.value),
      eliteTrials: snapshotArray(eliteTrialsRead.value),
      secretRooms: snapshotArray(secretRoomsRead.value),
    });
  }

  const walkCache = new Uint8Array(total);
  walkCache[startIdx] = 1;
  const queue = new Int32Array(total);
  const limit = Math.floor(maxDistance);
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
    if (curDist >= limit) {
      continue;
    }

    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (const d of BFS_NEIGHBORS) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) {
        continue;
      }
      if (!isWalkableAtCached(tiles, walkCache, nIdx)) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      // Blocked obstacle tiles can still be reached as an endpoint (matching
      // `findPath` endpoint passability) but must never be expanded through as
      // intermediate tiles.
      if (blocked === null || blocked[nIdx] !== 1) {
        queue[tail++] = nIdx;
      }
    }
  }

  return { ok: true, dist };
}

/**
 * Purely wakes all unresolved `'idle'` encounters within Manhattan distance
 * `<= radius` of `origin` into `'chasing'` state (e.g. loud vault plundering).
 *
 * By default:
 * - Boss encounters (`tier === 'boss'`) are skipped unless `options?.includeBoss === true`.
 * - Idle encounters at Manhattan distance `<= 1` from a valid `floor.playerPos`
 *   are skipped to preserve the 1-turn blind-corner telegraph so
 *   `advanceEncounters` Pass 2 can wake them fairly on that turn without Pass 1
 *   triggering a zero-telegraph same-turn ambush.
 * - Encounters must also be reachable within `maxWalkDistance` walkable BFS steps
 *   (default `radius + 4`) without stepping through intermediate active traps
 *   (`avoidTraps !== false`) or active static POIs (`avoidStaticPois !== false`),
 *   matching `advanceEncounters` / `findPath` so alerts never pull beasts across
 *   solid walls or impassable obstacles that freeze/de-aggro them on the next turn.
 *   Pass `maxWalkDistance: Infinity` to disable BFS gating.
 *
 * Resolved, already-chasing, or out-of-range encounters are left untouched.
 * Never mutates the input floor.
 */
export function alertEncountersNear(
  floor: DungeonFloor,
  origin: Point,
  radius: number,
  options?: AlertEncountersOptions,
): AlertEncountersResult {
  const safeOptions = isPlainObject(options) ? options : undefined;
  let rawMaxWalk: unknown;
  let includeBoss = false;
  let avoidTraps = true;
  let avoidStaticPois = true;
  if (safeOptions !== undefined) {
    try {
      rawMaxWalk = safeOptions.maxWalkDistance;
      includeBoss = safeOptions.includeBoss === true;
      avoidTraps = safeOptions.avoidTraps !== false;
      avoidStaticPois = safeOptions.avoidStaticPois !== false;
    } catch {
      return {
        floor,
        alertedIds: [],
      };
    }
  }
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return {
      floor,
      alertedIds: [],
    };
  }
  const { width, height, tiles } = grid;
  const encountersRead = tryReadProp(floor, 'encounters');
  if (!encountersRead.ok) {
    return {
      floor,
      alertedIds: [],
    };
  }
  const encountersSnap = snapshotArray(encountersRead.value);
  const originPos = snapshotIntegerPointInBounds(origin, width, height);
  if (
    encountersSnap === null ||
    originPos === null ||
    typeof radius !== 'number' ||
    Number.isNaN(radius) ||
    radius < 0 ||
    (rawMaxWalk !== undefined &&
      (typeof rawMaxWalk !== 'number' ||
        Number.isNaN(rawMaxWalk) ||
        rawMaxWalk < 0))
  ) {
    return {
      floor,
      alertedIds: [],
    };
  }

  const playerPosRead = tryReadProp(floor, 'playerPos');
  if (!playerPosRead.ok) {
    return {
      floor,
      alertedIds: [],
    };
  }
  const playerPos = snapshotIntegerPointInBounds(
    playerPosRead.value,
    width,
    height,
  );
  const maxWalkDistance =
    typeof rawMaxWalk === 'number' ? rawMaxWalk : radius + 4;
  const useBfsGate = Number.isFinite(maxWalkDistance);

  const alertedIds: string[] = [];
  const prefixItems: EncounterNode[] = [];
  let nextEncounters: EncounterNode[] | null = null;
  let walkDistMap: Int32Array | null = null;
  const cachedFloorProps: Record<string, unknown> = {
    playerPos: playerPosRead.value,
  };

  for (let i = 0; i < encountersSnap.length; i++) {
    let rawEnc: unknown;
    try {
      rawEnc = encountersSnap.items[i];
    } catch {
      return {
        floor,
        alertedIds: [],
      };
    }
    const rawEncNode = rawEnc as EncounterNode;
    if (nextEncounters === null) {
      prefixItems.push(rawEncNode);
    } else {
      nextEncounters.push(rawEncNode);
    }
    if (!isPlainObject(rawEnc)) {
      continue;
    }
    const enc = rawEnc as EncounterNode;
    let encId: unknown;
    let resolved: unknown;
    let aiState: unknown;
    let tier: unknown;
    let rawGrace: unknown;
    let rawPos: unknown;
    try {
      encId = enc.id;
      resolved = enc.resolved;
      aiState = enc.aiState;
      if (
        typeof encId !== 'string' ||
        resolved !== false ||
        aiState !== 'idle'
      ) {
        continue;
      }
      tier = enc.tier;
      if (!includeBoss && tier === 'boss') {
        continue;
      }
      rawGrace = enc.disengageGraceSteps;
      if (computeActiveDisengageGraceSteps(resolved, tier, rawGrace) > 0) {
        continue;
      }
      rawPos = enc.pos;
    } catch {
      continue;
    }
    const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (encPos === null || !(manhattan(encPos, originPos) <= radius)) {
      continue;
    }
    // Preserve 1-turn blind-corner telegraph: never flip an idle encounter at
    // manhattan <= 1 from playerPos straight to 'chasing', which would cause
    // advanceEncounters Pass 1 to trigger a zero-telegraph same-turn ambush.
    if (playerPos !== null && manhattan(encPos, playerPos) <= 1) {
      continue;
    }
    if (useBfsGate) {
      if (walkDistMap === null) {
        const walkRes = computeWalkDistances(
          floor,
          originPos,
          maxWalkDistance,
          avoidTraps,
          avoidStaticPois,
          grid,
          cachedFloorProps,
        );
        if (!walkRes.ok) {
          return {
            floor,
            alertedIds: [],
          };
        }
        walkDistMap = walkRes.dist;
      }
      if (walkDistMap.length === 0) {
        break;
      }
      const walkDist = walkDistMap[encPos.y * width + encPos.x] ?? -1;
      if (walkDist < 0 || walkDist > maxWalkDistance) {
        continue;
      }
    }
    const updatedEnc = cloneObjectSafe(
      enc,
      {
        id: encId,
        resolved: false,
        aiState: 'chasing',
        tier,
        pos: { x: encPos.x, y: encPos.y },
      },
      {
        disengageGraceSteps: rawGrace,
      },
    );
    if (updatedEnc === null) {
      continue;
    }
    if (nextEncounters === null) {
      nextEncounters = prefixItems.slice();
    }
    nextEncounters[i] = updatedEnc;
    alertedIds.push(encId);
  }

  if (nextEncounters === null) {
    return {
      floor,
      alertedIds,
    };
  }

  const nextFloor = cloneFloorSafe(
    floor,
    { width, height, tiles, encounters: nextEncounters },
    cachedFloorProps,
  );
  if (nextFloor === null) {
    return {
      floor,
      alertedIds: [],
    };
  }

  return {
    floor: nextFloor,
    alertedIds,
  };
}

/**
 * Deterministic 4-directional shortest-path BFS with fixed neighbor order
 * (`up`, `right`, `down`, `left`).
 *
 * When `options?.avoidEncounters === true`, unresolved encounters (other than
 * `options?.ignoreEncounterId`) are treated as impassable. Passing
 * `options?.allowGoalEncounter === true` exempts encounters on the `to` goal
 * tile (including when `from` equals `to`) while keeping all intermediate
 * encounters impassable. Passing `options?.allowDisengagedPassThrough === true`
 * exempts unresolved non-boss encounters with active pass-through disengage
 * grace (`disengageGraceSteps >= 2`, matching `movePlayer`).
 *
 * When `options?.avoidTraps === true`, active traps
 * (`triggered === false && disarmed === false`) on intermediate tiles are treated
 * as impassable while leaving `from` and `to` passable so chasing encounters
 * can still approach a player standing on a trap.
 *
 * When `options?.avoidStaticPois === true`, `stairsPos` and all active static
 * POIs (unclaimed shrines, unused sanctuaries, unopened vaults, unused altars,
 * unresolved elite trials, and revealed unclaimed secret rooms where
 * `revealed === true && claimed === false`) on intermediate tiles are
 * treated as impassable while leaving `from` and `to` passable.
 *
 * Returns the inclusive path `[from, ..., to]` or `null` if either endpoint is
 * unwalkable/out-of-bounds or no path exists.
 */
export function findPath(
  floor: DungeonFloor,
  from: Point,
  to: Point,
  options?: FindPathOptions,
): readonly Point[] | null {
  return findPathInternal(floor, from, to, options);
}

function findPathInternal(
  floor: DungeonFloor,
  from: Point,
  to: Point,
  options?: FindPathOptions,
  gridSnapshot?: ValidGridSnapshot,
  encounterSlotsOverride?: readonly (AdvanceEncounterSlot | null)[],
  precomputedTrapMask?: Uint8Array | null,
  precomputedStaticPoiMask?: Uint8Array | null,
  walkCacheOverride?: Uint8Array,
): readonly Point[] | null {
  const grid = gridSnapshot ?? snapshotValidGrid(floor);
  if (grid === null) {
    return null;
  }

  const { width, height, tiles } = grid;
  const fromPos = snapshotIntegerPointInBounds(from, width, height);
  const toPos = snapshotIntegerPointInBounds(to, width, height);
  if (fromPos === null || toPos === null) {
    return null;
  }
  const startIdx = fromPos.y * width + fromPos.x;
  const goalIdx = toPos.y * width + toPos.x;
  if (walkCacheOverride !== undefined) {
    if (
      !isWalkableAtCached(tiles, walkCacheOverride, startIdx) ||
      (goalIdx !== startIdx &&
        !isWalkableAtCached(tiles, walkCacheOverride, goalIdx))
    ) {
      return null;
    }
  } else {
    if (
      !isWalkableTileAtIndex(tiles, startIdx) ||
      (goalIdx !== startIdx && !isWalkableTileAtIndex(tiles, goalIdx))
    ) {
      return null;
    }
  }

  const safeOptions = isPlainObject(options) ? options : undefined;
  let avoidEncounters = false;
  let ignoreEncounterId: unknown;
  let allowGoalEncounter = false;
  let allowDisengagedPassThrough = false;
  let avoidTraps = false;
  let avoidStaticPois = false;
  if (safeOptions !== undefined) {
    try {
      avoidEncounters = safeOptions.avoidEncounters === true;
      ignoreEncounterId = safeOptions.ignoreEncounterId;
      allowGoalEncounter = safeOptions.allowGoalEncounter === true;
      allowDisengagedPassThrough =
        safeOptions.allowDisengagedPassThrough === true;
      avoidTraps = safeOptions.avoidTraps === true;
      avoidStaticPois = safeOptions.avoidStaticPois === true;
    } catch {
      return null;
    }
  }
  const total = width * height;

  if (startIdx === goalIdx) {
    if (avoidEncounters && !allowGoalEncounter) {
      if (encounterSlotsOverride !== undefined) {
        for (let i = 0; i < encounterSlotsOverride.length; i++) {
          const slot = encounterSlotsOverride[i];
          if (
            slot === null ||
            slot === undefined ||
            slot.id === ignoreEncounterId
          ) {
            continue;
          }
          if (slot.pos.x === toPos.x && slot.pos.y === toPos.y) {
            if (!allowDisengagedPassThrough) {
              return null;
            }
            if (!slot.active || slot.graceSteps < 2) {
              return null;
            }
          }
        }
      } else {
        const encountersSnap = safeReadArrayWithLength(floor, 'encounters');
        if (encountersSnap !== null) {
          for (let i = 0; i < encountersSnap.length; i++) {
            let rawEnc: unknown;
            try {
              rawEnc = encountersSnap.items[i];
            } catch {
              continue;
            }
            if (!isPlainObject(rawEnc)) {
              continue;
            }
            const enc = rawEnc as EncounterNode;
            let encId: unknown;
            let resolved: unknown;
            let rawPos: unknown;
            try {
              encId = enc.id;
              resolved = enc.resolved;
              if (
                typeof encId !== 'string' ||
                resolved !== false ||
                encId === ignoreEncounterId
              ) {
                continue;
              }
              rawPos = enc.pos;
            } catch {
              continue;
            }
            const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
            if (encPos !== null && encPos.x === toPos.x && encPos.y === toPos.y) {
              if (!allowDisengagedPassThrough) {
                return null;
              }
              let graceSteps = 0;
              try {
                graceSteps = computeActiveDisengageGraceSteps(
                  resolved,
                  enc.tier,
                  enc.disengageGraceSteps,
                );
              } catch {
                graceSteps = 0;
              }
              if (graceSteps < 2) {
                return null;
              }
            }
          }
        }
      }
    }
    return [{ x: fromPos.x, y: fromPos.y }];
  }

  let blocked: Uint8Array | null = null;
  if (avoidEncounters) {
    if (encounterSlotsOverride !== undefined) {
      blocked = new Uint8Array(total);
      for (let i = 0; i < encounterSlotsOverride.length; i++) {
        const slot = encounterSlotsOverride[i];
        if (
          slot === null ||
          slot === undefined ||
          slot.id === ignoreEncounterId
        ) {
          continue;
        }
        const eIdx = slot.pos.y * width + slot.pos.x;
        if (allowGoalEncounter && eIdx === goalIdx) {
          continue;
        }
        if (allowDisengagedPassThrough && slot.active && slot.graceSteps >= 2) {
          continue;
        }
        blocked[eIdx] = 1;
      }
      if (blocked[goalIdx] === 1) {
        return null;
      }
    } else {
      const encountersSnap = safeReadArrayWithLength(floor, 'encounters');
      if (encountersSnap !== null) {
        blocked = new Uint8Array(total);
        for (let i = 0; i < encountersSnap.length; i++) {
          let rawEnc: unknown;
          try {
            rawEnc = encountersSnap.items[i];
          } catch {
            continue;
          }
          if (!isPlainObject(rawEnc)) {
            continue;
          }
          const enc = rawEnc as EncounterNode;
          let encId: unknown;
          let resolved: unknown;
          let rawPos: unknown;
          try {
            encId = enc.id;
            resolved = enc.resolved;
            if (
              typeof encId !== 'string' ||
              resolved !== false ||
              encId === ignoreEncounterId
            ) {
              continue;
            }
            rawPos = enc.pos;
          } catch {
            continue;
          }
          const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
          if (encPos === null) {
            continue;
          }
          const eIdx = encPos.y * width + encPos.x;
          if (allowGoalEncounter && eIdx === goalIdx) {
            continue;
          }
          if (allowDisengagedPassThrough) {
            let graceSteps = 0;
            try {
              graceSteps = computeActiveDisengageGraceSteps(
                resolved,
                enc.tier,
                enc.disengageGraceSteps,
              );
            } catch {
              graceSteps = 0;
            }
            if (graceSteps >= 2) {
              continue;
            }
          }
          blocked[eIdx] = 1;
        }
        if (blocked[goalIdx] === 1) {
          return null;
        }
      }
    }
  }

  if (avoidTraps && precomputedTrapMask === undefined) {
    blocked = markActiveTraps(
      floor,
      width,
      height,
      blocked,
      startIdx,
      goalIdx,
    );
  }

  if (avoidStaticPois && precomputedStaticPoiMask === undefined) {
    blocked = markActiveStaticPois(
      floor,
      width,
      height,
      blocked,
      startIdx,
      goalIdx,
    );
  }

  const usePrecomputedTraps =
    avoidTraps &&
    precomputedTrapMask !== undefined &&
    precomputedTrapMask !== null;
  const usePrecomputedStaticPois =
    avoidStaticPois &&
    precomputedStaticPoiMask !== undefined &&
    precomputedStaticPoiMask !== null;

  const parent = new Int32Array(total);
  parent.fill(-1);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let walkCache: Uint8Array;
  if (walkCacheOverride !== undefined) {
    walkCache = walkCacheOverride;
  } else {
    walkCache = new Uint8Array(total);
    walkCache[startIdx] = 1;
    walkCache[goalIdx] = 1;
  }

  let head = 0;
  let tail = 0;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  let found = false;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === undefined) {
      break;
    }
    if (cur === goalIdx) {
      found = true;
      break;
    }

    const cx = cur % width;
    const cy = Math.trunc(cur / width);

    for (const d of BFS_NEIGHBORS) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1) {
        continue;
      }
      if (!isWalkableAtCached(tiles, walkCache, nIdx)) {
        continue;
      }
      if (blocked !== null && blocked[nIdx] === 1) {
        continue;
      }
      if (
        nIdx !== goalIdx &&
        ((usePrecomputedTraps && precomputedTrapMask[nIdx] === 1) ||
          (usePrecomputedStaticPois && precomputedStaticPoiMask[nIdx] === 1))
      ) {
        continue;
      }
      visited[nIdx] = 1;
      parent[nIdx] = cur;
      queue[tail++] = nIdx;
    }
  }

  if (!found) {
    return null;
  }

  const reversed: Point[] = [];
  let cursor = goalIdx;
  while (cursor !== -1) {
    reversed.push({
      x: cursor % width,
      y: Math.trunc(cursor / width),
    });
    if (cursor === startIdx) {
      break;
    }
    cursor = parent[cursor] ?? -1;
  }
  reversed.reverse();
  return reversed;
}

const DEFAULT_FALLBACK_AGGRO_RADIUS = 6;
const LEASH_AGGRO_BUFFER = 6;
const MIN_LEASH_RADIUS = 12;
const WALK_LEASH_BUFFER = 4;
const DEFAULT_VAULT_ALERT_RADIUS = 9;
const MAX_EXPANDED_VAULT_ALERT_RADIUS = 64;
const EXPANDED_VAULT_LEASH_BUFFER = 4;

interface VaultAdvanceSnapshot {
  readonly openedVaultLeashFloor: number;
  readonly activeVaultPositions: readonly Point[];
}

function scanVaultsForAdvance(
  vaultsSnap: ArraySnapshot | null,
  width: number,
  height: number,
): VaultAdvanceSnapshot {
  if (vaultsSnap === null) {
    return { openedVaultLeashFloor: 0, activeVaultPositions: [] };
  }
  let leashFloor = 0;
  const activeVaultPositions: Point[] = [];
  for (let i = 0; i < vaultsSnap.length; i++) {
    let vault: unknown;
    try {
      vault = vaultsSnap.items[i];
    } catch {
      continue;
    }
    if (!isPlainObject(vault)) {
      continue;
    }
    const rec = vault as {
      readonly id?: unknown;
      readonly opened?: unknown;
      readonly alertRadius?: unknown;
      readonly pos?: unknown;
    };
    let id: unknown;
    let opened: unknown;
    try {
      id = rec.id;
      opened = rec.opened;
    } catch {
      continue;
    }
    if (typeof id !== 'string') {
      continue;
    }
    if (opened === false) {
      let rawPos: unknown;
      try {
        rawPos = rec.pos;
      } catch {
        continue;
      }
      const pos = snapshotIntegerPointInBounds(rawPos, width, height);
      if (pos !== null) {
        activeVaultPositions.push(pos);
      }
      continue;
    }
    if (opened !== true) {
      continue;
    }
    let alertRadius: unknown;
    try {
      alertRadius = rec.alertRadius;
    } catch {
      continue;
    }
    if (typeof alertRadius !== 'number' || !Number.isFinite(alertRadius)) {
      continue;
    }
    const floored = Math.floor(alertRadius);
    if (floored <= DEFAULT_VAULT_ALERT_RADIUS) {
      continue;
    }
    const clampedRadius = Math.min(floored, MAX_EXPANDED_VAULT_ALERT_RADIUS);
    const candidateLeash = clampedRadius + EXPANDED_VAULT_LEASH_BUFFER;
    if (candidateLeash > leashFloor) {
      leashFloor = candidateLeash;
    }
  }
  return { openedVaultLeashFloor: leashFloor, activeVaultPositions };
}

function computeLeashRadius(aggroRadius: number): number {
  const effAggroRadius =
    typeof aggroRadius === 'number' &&
    Number.isFinite(aggroRadius) &&
    aggroRadius >= 0
      ? aggroRadius
      : DEFAULT_FALLBACK_AGGRO_RADIUS;
  return Math.max(effAggroRadius + LEASH_AGGRO_BUFFER, MIN_LEASH_RADIUS);
}

/**
 * Deterministically advances all unresolved encounters on `floor` by one turn.
 *
 * Behavior (2-pass scan over unresolved encounters in array order):
 * - **Pass 1 (Pre-movement immediate-engagement scan)**: Before moving or
 *   mutating any other encounter, scans `floor.encounters` in order for any
 *   valid unresolved encounter that will engage immediately on this turn:
 *   - An encounter already in `'chasing'` state at Manhattan distance `<= 1`
 *     to `floor.playerPos` engages immediately (`triggeredEncounterId`) with
 *     `movedEncounters: []` and zero free steps for any preceding encounters.
 *   - An `'idle'` encounter sharing the exact same tile (`dist === 0`) as
 *     `floor.playerPos` that spots the player (`floor.visible`, valid
 *     `aggroRadius >= 0`, and direct symmetric player LOS via `computeVisible`)
 *     transitions to `'chasing'` and engages immediately (`triggeredEncounterId`)
 *     with `movedEncounters: []` and zero free steps for any preceding
 *     encounters.
 *   - An `'idle'` encounter newly exposed at `dist === 1` does NOT trigger in
 *     Pass 1 so the blind-corner adjacent wake telegraph is preserved.
 * - **Pass 2 (Wakeup, leash de-aggro, & 1-tile chase movement)**: Runs only
 *   when Pass 1 found no immediate engagement:
 *   - `'idle'` encounters check if they are visible (`floor.visible`), within
 *     Manhattan distance `<= enc.aggroRadius`, AND in direct symmetric player
 *     line-of-sight (`computeVisible` from `floor.playerPos` within
 *     `floor.visionRadius`) so external light sources (e.g. 3F patrol lanterns
 *     illuminating across a solid wall) never cause telepathic aggro. If
 *     spotted, they transition to `'chasing'`. When an `'idle'` encounter is
 *     exposed for the first time at Manhattan distance `=== 1` (e.g. around a
 *     blind corner or doorway chokepoint), it transitions to `'chasing'` to
 *     telegraph alert state without triggering same-turn enemy-initiated combat
 *     or stepping onto the player.
 *   - Already-`'chasing'` non-boss encounters (`enc.tier !== 'boss'`) check a
 *     distance & walk-path leash (`leashRadius = Math.max(effAggroRadius + 6, 12, openedVaultLeashFloor)`,
 *     `walkLeash = leashRadius + 4`, with non-finite/negative/missing
 *     `aggroRadius` falling back to `6`, and `openedVaultLeashFloor` raised to
 *     `Math.min(Math.floor(vault.alertRadius), 64) + 4` across valid opened
 *     vaults (`typeof vault.id === 'string'` and `vault.opened === true`) whose
 *     finite floored `alertRadius > 9`, or `0` otherwise so standard
 *     `Math.floor(alertRadius) <= 9` vaults retain zero leash change): if
 *     `dist > leashRadius`, there is no unobstructed wall-free geometric
 *     sightline to `floor.playerPos` (lazily computed once via
 *     `computeVisible(..., floor.width + floor.height)`), AND there is no
 *     static obstacle-safe walkable path (respecting walls, active traps, and
 *     active static POIs while ignoring dynamic encounter positions for
 *     array-order invariance) within `walkLeash` steps, the encounter
 *     de-aggros back to `'idle'` without moving. Encounters within
 *     `dist <= leashRadius` (including vault-alerted sentinels around U-shaped
 *     wall detours and opened expanded-radius Vault sentinels under
 *     `openedVaultLeashFloor`), encounters with direct unobstructed sightline,
 *     encounters with a static walkable detour within `walkLeash` steps, newly
 *     awakened encounters on this turn, and boss encounters
 *     (`enc.tier === 'boss'`) continue chasing.
 *   - Remaining `'chasing'` encounters step 1 tile along the shortest
 *     4-directional BFS path toward `floor.playerPos`, treating other unresolved
 *     encounters, active traps (`triggered === false && disarmed === false`),
 *     and active static POIs (`stairsPos`, unclaimed shrines, unused
 *     sanctuaries, unopened vaults, unused altars, unresolved elite trials, and
 *     revealed unclaimed secret rooms where `revealed === true && claimed === false`)
 *     as impassable so two beasts never occupy the same tile and chasing beasts
 *     never step onto armed traps or active interactive POIs. Spent traps and
 *     used/claimed/opened/resolved POIs remain freely traversable.
 *
 * Pure function: never mutates the input floor.
 */
export function advanceEncounters(floor: DungeonFloor): AdvanceEncountersResult {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return {
      floor,
      movedEncounters: [],
    };
  }
  const { width, height, tiles } = grid;
  const playerPosRead = tryReadProp(floor, 'playerPos');
  const encountersRead = tryReadProp(floor, 'encounters');
  if (!playerPosRead.ok || !encountersRead.ok) {
    return {
      floor,
      movedEncounters: [],
    };
  }
  const playerPos = snapshotIntegerPointInBounds(
    playerPosRead.value,
    width,
    height,
  );
  const encountersSnap = snapshotArray(encountersRead.value);
  if (playerPos === null || encountersSnap === null) {
    return {
      floor,
      movedEncounters: [],
    };
  }

  const visibleRead = tryReadProp(floor, 'visible');
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  const floorIndexRead = tryReadProp(floor, 'floorIndex');
  const trapsRead = tryReadProp(floor, 'traps');
  if (
    !visibleRead.ok ||
    !visionRadiusRead.ok ||
    !floorIndexRead.ok ||
    !trapsRead.ok
  ) {
    return {
      floor,
      movedEncounters: [],
    };
  }

  const visibleSnap = snapshotArray(visibleRead.value, MAX_MOVEMENT_GRID_CELLS);
  const floorVisible =
    visibleSnap !== null ? (visibleSnap.items as readonly boolean[]) : null;
  const playerIdx = playerPos.y * width + playerPos.x;
  const rawVisionRadius = visionRadiusRead.value;
  const visionRadiusArg =
    typeof rawVisionRadius === 'number' ? rawVisionRadius : 0;
  const safeVisionRadius =
    typeof rawVisionRadius === 'number' &&
    Number.isFinite(rawVisionRadius) &&
    rawVisionRadius >= 0
      ? Math.floor(rawVisionRadius)
      : 0;
  const rawFloorIndex = floorIndexRead.value;
  const floorProfile =
    typeof rawFloorIndex === 'number' && Number.isFinite(rawFloorIndex)
      ? getFloorStructuralProfile(rawFloorIndex)
      : null;
  const echoRadiusDelta =
    floorProfile !== null &&
    floorProfile.aggroRadiusDelta > 0 &&
    safeVisionRadius >= floorProfile.baseVisionRadius
      ? floorProfile.aggroRadiusDelta
      : 0;
  const echoLosRadius =
    echoRadiusDelta > 0 ? safeVisionRadius + echoRadiusDelta : safeVisionRadius;
  let playerLos: readonly boolean[] | null = null;
  let echoPlayerLos: readonly boolean[] | null = null;
  let fullLos: readonly boolean[] | null = null;
  let tilesSnapshot: {
    readonly grid: ValidGridSnapshot;
    readonly walkCache: Uint8Array;
  } | null = null;
  const ensureTilesSnapshot = (): {
    readonly grid: ValidGridSnapshot;
    readonly walkCache: Uint8Array;
  } => {
    if (tilesSnapshot === null) {
      const total = width * height;
      const snapTiles = new Array<TileKind>(total);
      const walkCache = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        const tile = readTileAtIndex(tiles, i);
        snapTiles[i] = tile;
        walkCache[i] = tile === 'wall' ? 2 : 1;
      }
      tilesSnapshot = {
        grid: { width, height, tiles: snapTiles },
        walkCache,
      };
    }
    return tilesSnapshot;
  };

  const readVisibleAt = (idx: number): boolean => {
    if (floorVisible === null) {
      return false;
    }
    try {
      return floorVisible[idx] === true;
    } catch {
      return false;
    }
  };

  const readSlotAggroRadius = (
    slot: AdvanceEncounterSlot,
  ): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
    if (slot.aggroRadiusState === 'ok') {
      return { ok: true, value: slot.aggroRadius };
    }
    if (slot.aggroRadiusState === 'threw') {
      return { ok: false };
    }
    const read = tryReadProp(slot.raw, 'aggroRadius');
    if (!read.ok) {
      slot.aggroRadiusState = 'threw';
      return { ok: false };
    }
    slot.aggroRadiusState = 'ok';
    slot.aggroRadius = read.value;
    return { ok: true, value: read.value };
  };

  const buildSlotCachedValues = (
    slot: AdvanceEncounterSlot,
  ): Record<string, unknown> => {
    const cached: Record<string, unknown> = {
      id: slot.id,
      resolved: false,
      tier: slot.tier,
      disengageGraceSteps: slot.rawDisengageGraceSteps,
      aiState: slot.aiState,
      pos: { x: slot.pos.x, y: slot.pos.y },
    };
    if (slot.aggroRadiusState === 'ok') {
      cached['aggroRadius'] = slot.aggroRadius;
    }
    return cached;
  };

  const canIdleEncounterSpotPlayer = (
    slot: AdvanceEncounterSlot,
    dist: number,
  ): boolean => {
    if (floorVisible === null) {
      return false;
    }
    const aggroRead = readSlotAggroRadius(slot);
    if (!aggroRead.ok) {
      return false;
    }
    const aggroRadius = aggroRead.value;
    const tier = slot.tier;
    if (
      typeof aggroRadius !== 'number' ||
      Number.isNaN(aggroRadius) ||
      dist > aggroRadius
    ) {
      return false;
    }
    const encIdx = slot.pos.y * width + slot.pos.x;
    if (readVisibleAt(encIdx)) {
      if (playerLos === null) {
        playerLos = computeVisible(
          width,
          height,
          ensureTilesSnapshot().grid.tiles,
          playerPos,
          visionRadiusArg,
        );
      }
      if (playerLos[encIdx] === true) {
        return true;
      }
    }
    const baseTierAggro =
      tier === 'boss' ? BASE_BOSS_AGGRO_RADIUS : BASE_NORMAL_AGGRO_RADIUS;
    if (
      echoRadiusDelta > 0 &&
      aggroRadius > safeVisionRadius &&
      aggroRadius > baseTierAggro &&
      readVisibleAt(playerIdx)
    ) {
      if (playerLos === null) {
        playerLos = computeVisible(
          width,
          height,
          ensureTilesSnapshot().grid.tiles,
          playerPos,
          visionRadiusArg,
        );
      }
      if (playerLos[encIdx] !== true) {
        if (echoPlayerLos === null) {
          echoPlayerLos = computeVisible(
            width,
            height,
            ensureTilesSnapshot().grid.tiles,
            playerPos,
            echoLosRadius,
          );
        }
        return echoPlayerLos[encIdx] === true;
      }
    }
    return false;
  };

  const cachedValues: Record<string, unknown> = {
    playerPos: playerPosRead.value,
    visible: visibleRead.value,
    visionRadius: visionRadiusRead.value,
    floorIndex: floorIndexRead.value,
    traps: trapsRead.value,
  };

  const encounterCount = encountersSnap.length;
  const slots: Array<AdvanceEncounterSlot | null> = new Array<
    AdvanceEncounterSlot | null
  >(encounterCount).fill(null);
  const rawItems: unknown[] = new Array<unknown>(encounterCount);
  let rawItemReadFailed = false;
  let unresolvedEncounterCount = 0;

  const buildNextEncountersCopy = (scannedCount: number): EncounterNode[] | null => {
    if (rawItemReadFailed) {
      return null;
    }
    const next = new Array<EncounterNode>(encounterCount);
    try {
      for (let j = 0; j < encounterCount; j++) {
        next[j] =
          j < scannedCount
            ? (rawItems[j] as EncounterNode)
            : (encountersSnap.items[j] as EncounterNode);
      }
      return next;
    } catch {
      return null;
    }
  };

  // Pass 1: Pre-movement immediate-engagement scan + single-snapshot capture
  // of every unresolved encounter so Pass 2, occupancy/BFS, and cloneObjectSafe
  // never re-read live getters or perform raw `{ ...enc }` spreads.
  for (let i = 0; i < encounterCount; i++) {
    let rawEnc: unknown;
    try {
      rawEnc = encountersSnap.items[i];
    } catch {
      rawItemReadFailed = true;
      continue;
    }
    rawItems[i] = rawEnc;
    if (!isPlainObject(rawEnc)) {
      continue;
    }
    const enc = rawEnc as EncounterNode;
    let encId: unknown;
    let resolved: unknown;
    let rawPos: unknown;
    try {
      encId = enc.id;
      resolved = enc.resolved;
      if (typeof encId !== 'string' || resolved !== false) {
        continue;
      }
      rawPos = enc.pos;
    } catch {
      continue;
    }
    const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (encPos === null) {
      continue;
    }

    let tier: unknown;
    let rawDisengageGraceSteps: unknown;
    let aiState: unknown;
    try {
      tier = enc.tier;
      rawDisengageGraceSteps = enc.disengageGraceSteps;
      aiState = enc.aiState;
    } catch {
      // Unresolved encounter with valid id & pos still occupies encPos for
      // other encounters' pathing even though it cannot act this turn.
      slots[i] = {
        raw: enc,
        id: encId,
        active: false,
        tier: undefined,
        rawDisengageGraceSteps: undefined,
        graceSteps: 0,
        aiState: undefined,
        pos: encPos,
        aggroRadiusState: 'unread',
        aggroRadius: undefined,
      };
      unresolvedEncounterCount += 1;
      continue;
    }

    const graceSteps = computeActiveDisengageGraceSteps(
      resolved,
      tier,
      rawDisengageGraceSteps,
    );
    const slot: AdvanceEncounterSlot = {
      raw: enc,
      id: encId,
      active: true,
      tier,
      rawDisengageGraceSteps,
      graceSteps,
      aiState,
      pos: encPos,
      aggroRadiusState: 'unread',
      aggroRadius: undefined,
    };
    slots[i] = slot;
    unresolvedEncounterCount += 1;

    const dist = manhattan(encPos, playerPos);
    if (graceSteps > 0) {
      if (graceSteps === 1 && dist === 0) {
        const nextEncounters = buildNextEncountersCopy(i + 1);
        if (nextEncounters === null) {
          return {
            floor,
            movedEncounters: [],
          };
        }
        const updatedEnc = cloneObjectSafe(
          slot.raw,
          { aiState: 'chasing', pos: { x: slot.pos.x, y: slot.pos.y } },
          buildSlotCachedValues(slot),
          OMIT_DISENGAGE_GRACE_KEYS,
        );
        if (updatedEnc === null) {
          return {
            floor,
            movedEncounters: [],
          };
        }
        nextEncounters[i] = updatedEnc;
        const nextFloor = cloneFloorSafe(
          floor,
          { width, height, tiles, encounters: nextEncounters },
          cachedValues,
        );
        if (nextFloor === null) {
          return {
            floor,
            movedEncounters: [],
          };
        }
        return {
          floor: nextFloor,
          movedEncounters: [],
          triggeredEncounterId: encId,
        };
      }
      continue;
    }

    if (aiState === 'chasing' && dist <= 1) {
      return {
        floor,
        movedEncounters: [],
        triggeredEncounterId: encId,
      };
    }

    if (
      aiState === 'idle' &&
      dist === 0 &&
      canIdleEncounterSpotPlayer(slot, dist)
    ) {
      const nextEncounters = buildNextEncountersCopy(i + 1);
      if (nextEncounters === null) {
        return {
          floor,
          movedEncounters: [],
        };
      }
      const updatedEnc = cloneObjectSafe(
        slot.raw,
        { aiState: 'chasing', pos: { x: slot.pos.x, y: slot.pos.y } },
        buildSlotCachedValues(slot),
      );
      if (updatedEnc === null) {
        return {
          floor,
          movedEncounters: [],
        };
      }
      nextEncounters[i] = updatedEnc;
      const nextFloor = cloneFloorSafe(
        floor,
        { width, height, tiles, encounters: nextEncounters },
        cachedValues,
      );
      if (nextFloor === null) {
        return {
          floor,
          movedEncounters: [],
        };
      }
      return {
        floor: nextFloor,
        movedEncounters: [],
        triggeredEncounterId: encId,
      };
    }
  }

  // Pass 2: No immediate engagement this turn — resolve wakeups, leash de-aggro,
  // and 1-tile chase steps using the immutable Pass-1 encounter snapshots and
  // single-snapshotted static POI obstacle masks.
  const nextEncounters = buildNextEncountersCopy(encounterCount);
  if (nextEncounters === null) {
    return {
      floor,
      movedEncounters: [],
    };
  }
  const movedEncounters: EncounterStepEvent[] = [];
  let changed = false;

  let staticPoiReadFailed = false;
  const readCachedFloorProp = (key: keyof DungeonFloor): SafeReadResult => {
    if (Object.prototype.hasOwnProperty.call(cachedValues, key)) {
      return { ok: true, value: cachedValues[key] };
    }
    const read = tryReadProp(floor, key);
    if (!read.ok) {
      staticPoiReadFailed = true;
      return { ok: false };
    }
    cachedValues[key] = read.value;
    return read;
  };

  let vaultsAdvanceSnap: VaultAdvanceSnapshot | null = null;
  const ensureVaultsSnapshot = (): VaultAdvanceSnapshot => {
    if (vaultsAdvanceSnap === null) {
      const vaultsRead = readCachedFloorProp('vaults');
      vaultsAdvanceSnap = scanVaultsForAdvance(
        vaultsRead.ok ? snapshotArray(vaultsRead.value) : null,
        width,
        height,
      );
    }
    return vaultsAdvanceSnap;
  };

  const floorTrapsSnap = snapshotArray(trapsRead.value);
  let activeTrapMask: Uint8Array | null = null;
  let activeTrapsChecked =
    floorTrapsSnap === null || floorTrapsSnap.length === 0;

  let activeStaticPoiMask: Uint8Array | null = null;
  let activeStaticPoisChecked = false;

  const ensureObstacleMasks = (): void => {
    if (!activeTrapsChecked && floorTrapsSnap !== null) {
      activeTrapsChecked = true;
      activeTrapMask = markActiveTraps(
        floor,
        width,
        height,
        null,
        -1,
        -1,
        floorTrapsSnap,
      );
    }

    if (!activeStaticPoisChecked) {
      activeStaticPoisChecked = true;
      const stairsPosRead = readCachedFloorProp('stairsPos');
      const shrinesRead = readCachedFloorProp('shrines');
      const sanctuariesRead = readCachedFloorProp('sanctuaries');
      const vaultsSnap = ensureVaultsSnapshot();
      const altarsRead = readCachedFloorProp('altars');
      const eliteTrialsRead = readCachedFloorProp('eliteTrials');
      const secretRoomsRead = readCachedFloorProp('secretRooms');
      activeStaticPoiMask = markActiveStaticPois(
        floor,
        width,
        height,
        null,
        -1,
        -1,
        {
          hasStairsPos: true,
          stairsPos: stairsPosRead.ok ? stairsPosRead.value : undefined,
          shrines: shrinesRead.ok ? snapshotArray(shrinesRead.value) : null,
          sanctuaries: sanctuariesRead.ok
            ? snapshotArray(sanctuariesRead.value)
            : null,
          vaultsActivePositions: vaultsSnap.activeVaultPositions,
          altars: altarsRead.ok ? snapshotArray(altarsRead.value) : null,
          eliteTrials: eliteTrialsRead.ok
            ? snapshotArray(eliteTrialsRead.value)
            : null,
          secretRooms: secretRoomsRead.ok
            ? snapshotArray(secretRoomsRead.value)
            : null,
        },
      );
    }
  };

  const total = width * height;
  let staticDistToPlayer: Int32Array | null = null;
  const ensureStaticDistToPlayer = (): Int32Array => {
    if (staticDistToPlayer === null) {
      ensureObstacleMasks();
      const tileSnap = ensureTilesSnapshot();
      staticDistToPlayer = computeReverseStaticDistancesToPlayer(
        width,
        height,
        playerIdx,
        tileSnap.walkCache,
        activeTrapMask,
        activeStaticPoiMask,
      );
    }
    return staticDistToPlayer;
  };

  let encounterOccupancy: AdvanceEncounterOccupancy | null = null;
  const ensureEncounterOccupancy = (): AdvanceEncounterOccupancy => {
    if (encounterOccupancy === null) {
      encounterOccupancy = buildAdvanceEncounterOccupancy(slots, width, total);
    }
    return encounterOccupancy;
  };

  let bfsScratch: AdvanceBfsScratch | null = null;
  const ensureBfsScratch = (): AdvanceBfsScratch => {
    if (bfsScratch === null) {
      bfsScratch = {
        visitedStamp: new Int32Array(total),
        parent: new Int32Array(total),
        queue: new Int32Array(total),
        stamp: 0,
      };
    }
    return bfsScratch;
  };

  let remainingCanonicalTraceSteps = MAX_ADVANCE_CANONICAL_TRACE_STEPS;
  let remainingDynamicBfsExpansions = MAX_ADVANCE_DYNAMIC_BFS_EXPANSIONS;

  for (let i = 0; i < encounterCount; i++) {
    const slot = slots[i];
    if (slot === null || slot === undefined || !slot.active) {
      continue;
    }

    if (slot.graceSteps > 0) {
      const nextGrace = slot.graceSteps - 1;
      const updatedGraceEnc =
        nextGrace > 0
          ? cloneObjectSafe(
              slot.raw,
              {
                aiState: 'idle',
                disengageGraceSteps: nextGrace,
                pos: { x: slot.pos.x, y: slot.pos.y },
              },
              buildSlotCachedValues(slot),
            )
          : cloneObjectSafe(
              slot.raw,
              {
                aiState: 'idle',
                pos: { x: slot.pos.x, y: slot.pos.y },
              },
              buildSlotCachedValues(slot),
              OMIT_DISENGAGE_GRACE_KEYS,
            );
      if (updatedGraceEnc === null) {
        continue;
      }
      nextEncounters[i] = updatedGraceEnc;
      changed = true;
      continue;
    }

    const stripGrace = slot.rawDisengageGraceSteps !== undefined;
    const omitKeys = stripGrace ? OMIT_DISENGAGE_GRACE_KEYS : undefined;
    const dist = manhattan(slot.pos, playerPos);
    let aiState = slot.aiState;
    let wokeThisTurn = false;

    if (aiState === 'idle' && canIdleEncounterSpotPlayer(slot, dist)) {
      aiState = 'chasing';
      wokeThisTurn = true;
    }

    let committedClone = false;

    if (aiState === 'chasing' && dist > 1) {
      const encIdx = slot.pos.y * width + slot.pos.x;

      // Distance & walk-path leash + LOS-loss de-aggro for already-chasing
      // non-boss encounters: once the player opens separation beyond
      // leashRadius, breaks wall-free geometric sightline, AND no static
      // obstacle-safe walkable path exists within walkLeash (ignoring dynamic
      // encounter positions for array-order invariance), calm back to 'idle'.
      // When an opened expanded-radius Vault (Math.floor(alertRadius) > 9) is
      // active on the floor, raise the floor leash to clampedFloorRadius + 4 so
      // alerted sentinels persist chasing as the player leaves the Vault room
      // (0 behavioral change for standard Math.floor(alertRadius) <= 9 Vaults).
      if (!wokeThisTurn) {
        const aggroRead = readSlotAggroRadius(slot);
        if (!aggroRead.ok) {
          continue;
        }
        if (slot.tier !== 'boss') {
          const openedVaultLeashFloor =
            ensureVaultsSnapshot().openedVaultLeashFloor;
          const leashRadius = Math.max(
            computeLeashRadius(aggroRead.value as number),
            openedVaultLeashFloor,
          );
          if (dist > leashRadius) {
            const tileSnap = ensureTilesSnapshot();
            if (fullLos === null) {
              fullLos = computeVisible(
                width,
                height,
                tileSnap.grid.tiles,
                playerPos,
                width + height,
              );
            }
            if (fullLos[encIdx] !== true) {
              const staticDistMap = ensureStaticDistToPlayer();
              const staticDist = staticDistMap[encIdx] ?? -1;
              const walkLeash = leashRadius + WALK_LEASH_BUFFER;
              if (staticDist < 0 || staticDist > walkLeash) {
                const calmedEnc = cloneObjectSafe(
                  slot.raw,
                  { aiState: 'idle', pos: { x: slot.pos.x, y: slot.pos.y } },
                  buildSlotCachedValues(slot),
                  omitKeys,
                );
                if (calmedEnc !== null) {
                  nextEncounters[i] = calmedEnc;
                  changed = true;
                }
                continue;
              }
            }
          }
        }
      }

      const staticDistMap = ensureStaticDistToPlayer();
      const staticDist = staticDistMap[encIdx] ?? -1;
      if (staticDist >= 2) {
        const occ = ensureEncounterOccupancy();
        const walkCache = ensureTilesSnapshot().walkCache;
        const staticFirstStepIdx = pickCanonicalStaticStep(
          encIdx,
          staticDist,
          playerIdx,
          width,
          height,
          walkCache,
          staticDistMap,
          activeTrapMask,
          activeStaticPoiMask,
        );

        let blockedByOtherEncounter = staticFirstStepIdx === -1;
        if (!blockedByOtherEncounter) {
          if (
            isTileOccupiedByOtherInOccupancy(
              occ,
              slot.id,
              encIdx,
              staticFirstStepIdx,
            )
          ) {
            blockedByOtherEncounter = true;
          } else if (staticDist - 1 <= remainingCanonicalTraceSteps) {
            let traceCur = staticFirstStepIdx;
            let traceDist = staticDist - 1;
            while (traceDist > 1) {
              remainingCanonicalTraceSteps -= 1;
              const traceNext = pickCanonicalStaticStep(
                traceCur,
                traceDist,
                playerIdx,
                width,
                height,
                walkCache,
                staticDistMap,
                activeTrapMask,
                activeStaticPoiMask,
              );
              if (
                traceNext === -1 ||
                isTileOccupiedByOtherInOccupancy(occ, slot.id, encIdx, traceNext)
              ) {
                blockedByOtherEncounter = true;
                break;
              }
              traceCur = traceNext;
              traceDist -= 1;
            }
          } else {
            blockedByOtherEncounter = true;
          }
        }

        let nextStepIdx: number;
        if (!blockedByOtherEncounter) {
          nextStepIdx = staticFirstStepIdx;
        } else {
          const singleCap =
            remainingDynamicBfsExpansions <= 0
              ? 0
              : unresolvedEncounterCount > ADVANCE_CROWD_ENCOUNTER_THRESHOLD
                ? Math.min(
                    MAX_ADVANCE_CROWD_SINGLE_BFS_EXPANSIONS,
                    remainingDynamicBfsExpansions,
                  )
                : remainingDynamicBfsExpansions;

          if (singleCap > 0) {
            const dyn = findFirstStepAvoidingEncounters(
              encIdx,
              playerIdx,
              width,
              height,
              walkCache,
              activeTrapMask,
              activeStaticPoiMask,
              occ,
              slot.id,
              ensureBfsScratch(),
              singleCap,
            );
            remainingDynamicBfsExpansions = Math.max(
              0,
              remainingDynamicBfsExpansions - dyn.expansions,
            );
            if (dyn.stepIdx !== -1) {
              nextStepIdx = dyn.stepIdx;
            } else if (dyn.budgetExceeded) {
              nextStepIdx = pickUnoccupiedOptimalStaticStep(
                encIdx,
                staticDist,
                playerIdx,
                width,
                height,
                walkCache,
                staticDistMap,
                activeTrapMask,
                activeStaticPoiMask,
                occ,
                slot.id,
              );
            } else {
              nextStepIdx = staticFirstStepIdx;
            }
          } else {
            nextStepIdx = pickUnoccupiedOptimalStaticStep(
              encIdx,
              staticDist,
              playerIdx,
              width,
              height,
              walkCache,
              staticDistMap,
              activeTrapMask,
              activeStaticPoiMask,
              occ,
              slot.id,
            );
          }
        }

        if (nextStepIdx !== -1 && nextStepIdx !== playerIdx) {
          const occupiedByOther = isTileOccupiedByOtherInOccupancy(
            occ,
            slot.id,
            encIdx,
            nextStepIdx,
          );
          const occupiedByActiveTrap =
            activeTrapMask !== null && activeTrapMask[nextStepIdx] === 1;
          const occupiedByActiveStaticPoi =
            activeStaticPoiMask !== null &&
            activeStaticPoiMask[nextStepIdx] === 1;
          if (
            !occupiedByOther &&
            !occupiedByActiveTrap &&
            !occupiedByActiveStaticPoi
          ) {
            const from: Point = { x: slot.pos.x, y: slot.pos.y };
            const to: Point = {
              x: nextStepIdx % width,
              y: Math.trunc(nextStepIdx / width),
            };
            const steppedEnc = cloneObjectSafe(
              slot.raw,
              { aiState: 'chasing', pos: to },
              buildSlotCachedValues(slot),
              omitKeys,
            );
            if (steppedEnc === null) {
              continue;
            }
            moveSlotInOccupancy(occ, slot.id, encIdx, nextStepIdx);
            slot.pos = to;
            nextEncounters[i] = steppedEnc;
            changed = true;
            committedClone = true;
            movedEncounters.push({
              encounterId: slot.id,
              from,
              to,
              aiState: 'chasing',
            });
          }
        }
      }
    }

    if (!committedClone && (wokeThisTurn || stripGrace)) {
      const updatedEnc = cloneObjectSafe(
        slot.raw,
        {
          ...(wokeThisTurn ? { aiState: 'chasing' } : {}),
          pos: { x: slot.pos.x, y: slot.pos.y },
        },
        buildSlotCachedValues(slot),
        omitKeys,
      );
      if (updatedEnc !== null) {
        nextEncounters[i] = updatedEnc;
        changed = true;
      }
    }
  }

  if (!changed || staticPoiReadFailed) {
    return {
      floor,
      movedEncounters: [],
    };
  }

  const nextFloor = cloneFloorSafe(
    floor,
    { width, height, tiles, encounters: nextEncounters },
    cachedValues,
  );
  if (nextFloor === null) {
    return {
      floor,
      movedEncounters: [],
    };
  }

  return {
    floor: nextFloor,
    movedEncounters,
  };
}
