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

function getActiveDisengageGraceSteps(enc: EncounterNode): number {
  const raw = enc.disengageGraceSteps;
  if (
    enc.resolved === false &&
    enc.tier !== 'boss' &&
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw > 0
  ) {
    return Math.min(raw, MAX_DISENGAGE_GRACE_STEPS);
  }
  return 0;
}

function omitDisengageGraceSteps(enc: EncounterNode): EncounterNode {
  if (enc.disengageGraceSteps === undefined) {
    return enc;
  }
  const { disengageGraceSteps: _omitted, ...rest } = enc;
  void _omitted;
  return rest;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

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
    tiles = floor.tiles;
    if (!Array.isArray(tiles)) {
      return null;
    }
    tilesLength = tiles.length;
  } catch {
    return null;
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const total = width * height;
  if (total > 0xffffffff || tilesLength !== total) {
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

function snapshotArray(raw: unknown): ArraySnapshot | null {
  try {
    if (!Array.isArray(raw)) {
      return null;
    }
    const length = raw.length;
    if (!Number.isInteger(length) || length < 0) {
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

function copyArraySnapshot<T>(snap: ArraySnapshot): T[] | null {
  try {
    const copy = new Array<T>(snap.length);
    for (let i = 0; i < snap.length; i++) {
      copy[i] = snap.items[i] as T;
    }
    return copy;
  } catch {
    return null;
  }
}

interface ArrayMatch {
  readonly idx: number;
  readonly item: unknown;
}

function safeFindArrayMatch(
  snap: ArraySnapshot,
  predicate: (item: Record<string, unknown>) => boolean,
): ArrayMatch | null {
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
    try {
      if (predicate(item as Record<string, unknown>)) {
        return { idx: i, item };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function safeReplaceArrayMatch<T>(
  snap: ArraySnapshot,
  match: ArrayMatch,
  buildReplacement: (item: T) => T,
): T[] | null {
  try {
    const replacement = buildReplacement(match.item as T);
    const next = new Array<T>(snap.length);
    for (let i = 0; i < snap.length; i++) {
      next[i] = i === match.idx ? replacement : (snap.items[i] as T);
    }
    return next;
  } catch {
    return null;
  }
}

function cloneObjectSafe<T extends object>(
  source: T,
  explicitOverrides: Readonly<Record<string, unknown>>,
  cachedValues: Readonly<Record<string, unknown>>,
): T | null {
  try {
    const result: Record<string, unknown> = {};
    const keys = Object.keys(source);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === undefined) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(explicitOverrides, key)) {
        result[key] = explicitOverrides[key];
      } else if (Object.prototype.hasOwnProperty.call(cachedValues, key)) {
        result[key] = cachedValues[key];
      } else {
        result[key] = (source as unknown as Record<string, unknown>)[key];
      }
    }
    const overrideKeys = Object.keys(explicitOverrides);
    for (let i = 0; i < overrideKeys.length; i++) {
      const key = overrideKeys[i];
      if (
        key !== undefined &&
        !Object.prototype.hasOwnProperty.call(result, key)
      ) {
        result[key] = explicitOverrides[key];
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

function isTileOccupiedByOtherEncounter(
  encounters: readonly EncounterNode[],
  selfId: string,
  targetX: number,
  targetY: number,
  width: number,
  height: number,
): boolean {
  for (let j = 0; j < encounters.length; j++) {
    const other = encounters[j];
    if (other === undefined || !isPlainObject(other)) {
      continue;
    }
    let otherId: unknown;
    let otherResolved: unknown;
    let otherRawPos: unknown;
    try {
      otherId = other.id;
      otherResolved = other.resolved;
      if (
        typeof otherId !== 'string' ||
        otherResolved !== false ||
        otherId === selfId
      ) {
        continue;
      }
      otherRawPos = other.pos;
    } catch {
      continue;
    }
    const otherPos = snapshotIntegerPointInBounds(otherRawPos, width, height);
    if (otherPos !== null && otherPos.x === targetX && otherPos.y === targetY) {
      return true;
    }
  }
  return false;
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

function markActiveStaticPois(
  floor: DungeonFloor,
  width: number,
  height: number,
  existingMask: Uint8Array | null,
  skipStartIdx: number,
  skipGoalIdx: number,
): Uint8Array | null {
  const total = width * height;
  let mask = existingMask;

  const markPoint = (rawPos: unknown): void => {
    const pos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (pos === null) {
      return;
    }
    const idx = pos.y * width + pos.x;
    if (idx === skipStartIdx || idx === skipGoalIdx) {
      return;
    }
    if (mask === null) {
      mask = new Uint8Array(total);
    }
    mask[idx] = 1;
  };

  const stairsPosRead = tryReadProp(floor, 'stairsPos');
  if (stairsPosRead.ok) {
    markPoint(stairsPosRead.value);
  }

  const shrines = safeReadArrayWithLength(floor, 'shrines');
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

  const sanctuaries = safeReadArrayWithLength(floor, 'sanctuaries');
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

  const vaults = safeReadArrayWithLength(floor, 'vaults');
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

  const altars = safeReadArrayWithLength(floor, 'altars');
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

  const eliteTrials = safeReadArrayWithLength(floor, 'eliteTrials');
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

  const secretRooms = safeReadArrayWithLength(floor, 'secretRooms');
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
      let graceSteps: number;
      let rawPos: unknown;
      try {
        encId = enc.id;
        resolved = enc.resolved;
        if (typeof encId !== 'string' || resolved !== false) {
          continue;
        }
        graceSteps = getActiveDisengageGraceSteps(enc);
        if (graceSteps >= 2) {
          continue;
        }
        rawPos = enc.pos;
      } catch {
        continue;
      }
      const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
      if (encPos !== null && encPos.x === targetX && encPos.y === targetY) {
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
  const match = safeFindArrayMatch(
    encountersSnap,
    (e) =>
      typeof e['id'] === 'string' &&
      e['id'] === encounterId &&
      e['resolved'] === false,
  );
  if (match === null) {
    return floor;
  }
  const stairsUnlockedRead = tryReadProp(floor, 'stairsUnlocked');
  if (!stairsUnlockedRead.ok) {
    return floor;
  }
  const encounters = safeReplaceArrayMatch<EncounterNode>(
    encountersSnap,
    match,
    (e) => ({ ...omitDisengageGraceSteps(e), resolved: true }),
  );
  if (encounters === null) {
    return floor;
  }
  let hasUnresolvedBoss = false;
  if (stairsUnlockedRead.value !== true) {
    for (let i = 0; i < encounters.length; i++) {
      const enc = encounters[i];
      if (enc === undefined || !isPlainObject(enc)) {
        continue;
      }
      try {
        if (
          typeof enc.id === 'string' &&
          enc.tier === 'boss' &&
          enc.resolved === false
        ) {
          hasUnresolvedBoss = true;
          break;
        }
      } catch {
        continue;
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
  if (!isPlainObject(floor) || typeof shrineId !== 'string') {
    return floor;
  }
  const shrinesSnap = safeReadArrayWithLength(floor, 'shrines');
  if (shrinesSnap === null) {
    return floor;
  }
  const match = safeFindArrayMatch(
    shrinesSnap,
    (s) =>
      typeof s['id'] === 'string' &&
      s['id'] === shrineId &&
      s['claimed'] === false,
  );
  if (match === null) {
    return floor;
  }
  const shrines = safeReplaceArrayMatch<ShrineNode>(shrinesSnap, match, (s) => ({
    ...s,
    claimed: true,
  }));
  if (shrines === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { shrines }, {}) ?? floor;
}

/**
 * Pure helper to mark a rest sanctuary node used.
 * Never mutates the input floor.
 */
export function markSanctuaryUsed(
  floor: DungeonFloor,
  sanctuaryId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof sanctuaryId !== 'string') {
    return floor;
  }
  const sanctuariesSnap = safeReadArrayWithLength(floor, 'sanctuaries');
  if (sanctuariesSnap === null) {
    return floor;
  }
  const match = safeFindArrayMatch(
    sanctuariesSnap,
    (s) =>
      typeof s['id'] === 'string' &&
      s['id'] === sanctuaryId &&
      s['used'] === false,
  );
  if (match === null) {
    return floor;
  }
  const sanctuaries = safeReplaceArrayMatch<SanctuaryNode>(
    sanctuariesSnap,
    match,
    (s) => ({ ...s, used: true }),
  );
  if (sanctuaries === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { sanctuaries }, {}) ?? floor;
}

/**
 * Pure helper to mark a treasure vault opened.
 * Idempotent and never mutates the input floor.
 */
export function markVaultOpened(
  floor: DungeonFloor,
  vaultId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof vaultId !== 'string') {
    return floor;
  }
  const vaultsSnap = safeReadArrayWithLength(floor, 'vaults');
  if (vaultsSnap === null) {
    return floor;
  }
  const match = safeFindArrayMatch(
    vaultsSnap,
    (v) =>
      typeof v['id'] === 'string' &&
      v['id'] === vaultId &&
      v['opened'] === false,
  );
  if (match === null) {
    return floor;
  }
  const vaults = safeReplaceArrayMatch<VaultNode>(vaultsSnap, match, (v) => ({
    ...v,
    opened: true,
  }));
  if (vaults === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { vaults }, {}) ?? floor;
}

/**
 * Pure helper to mark a blood-pact altar used.
 * Idempotent and never mutates the input floor.
 */
export function markAltarUsed(
  floor: DungeonFloor,
  altarId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof altarId !== 'string') {
    return floor;
  }
  const altarsSnap = safeReadArrayWithLength(floor, 'altars');
  if (altarsSnap === null) {
    return floor;
  }
  const match = safeFindArrayMatch(
    altarsSnap,
    (a) =>
      typeof a['id'] === 'string' &&
      a['id'] === altarId &&
      a['used'] === false,
  );
  if (match === null) {
    return floor;
  }
  const altars = safeReplaceArrayMatch<AltarNode>(altarsSnap, match, (a) => ({
    ...a,
    used: true,
  }));
  if (altars === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { altars }, {}) ?? floor;
}

/**
 * Pure helper to mark an elite trial chamber resolved.
 * Idempotent and never mutates the input floor.
 */
export function markEliteTrialResolved(
  floor: DungeonFloor,
  eliteTrialId: string,
): DungeonFloor {
  if (!isPlainObject(floor) || typeof eliteTrialId !== 'string') {
    return floor;
  }
  const eliteTrialsSnap = safeReadArrayWithLength(floor, 'eliteTrials');
  if (eliteTrialsSnap === null) {
    return floor;
  }
  const match = safeFindArrayMatch(
    eliteTrialsSnap,
    (t) =>
      typeof t['id'] === 'string' &&
      t['id'] === eliteTrialId &&
      t['resolved'] === false,
  );
  if (match === null) {
    return floor;
  }
  const eliteTrials = safeReplaceArrayMatch<EliteTrialNode>(
    eliteTrialsSnap,
    match,
    (t) => ({ ...t, resolved: true }),
  );
  if (eliteTrials === null) {
    return floor;
  }
  return cloneFloorSafe(floor, { eliteTrials }, {}) ?? floor;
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
  let matchedRawWallPos: unknown;
  let matchedWallPos: Point | null = null;

  for (let i = 0; i < secretRoomsSnap.length; i++) {
    let rawItem: unknown;
    try {
      rawItem = secretRoomsSnap.items[i];
    } catch {
      continue;
    }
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
    const wallIdx = wallPos.y * width + wallPos.x;
    let rawWall: unknown;
    try {
      rawWall = gridTiles[wallIdx];
    } catch {
      continue;
    }
    if (rawWall !== 'wall') {
      continue;
    }
    const matched =
      matchById !== null
        ? itemId === matchById
        : matchByPos !== null &&
          wallPos.x === matchByPos.x &&
          wallPos.y === matchByPos.y;
    if (matched) {
      matchedIdx = i;
      matchedItem = candidate;
      matchedId = itemId;
      matchedRawWallPos = rawWallPos;
      matchedWallPos = wallPos;
      break;
    }
  }

  if (
    matchedIdx === -1 ||
    matchedItem === null ||
    matchedId === null ||
    matchedWallPos === null
  ) {
    return { floor, revealed: false };
  }

  const total = width * height;
  const tiles = new Array<TileKind>(total);
  try {
    for (let i = 0; i < total; i++) {
      tiles[i] = gridTiles[i] as TileKind;
    }
  } catch {
    return { floor, revealed: false };
  }
  tiles[matchedWallPos.y * width + matchedWallPos.x] = 'floor';

  const updatedSecret = cloneObjectSafe(
    matchedItem,
    { revealed: true },
    {
      id: matchedId,
      claimed: false,
      crackedWallPos: matchedRawWallPos,
    },
  );
  if (updatedSecret === null) {
    return { floor, revealed: false };
  }

  const secretRooms = safeReplaceArrayMatch<SecretRoomNode>(
    secretRoomsSnap,
    { idx: matchedIdx, item: matchedItem },
    () => updatedSecret,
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
  const match = safeFindArrayMatch(
    secretRoomsSnap,
    (s) =>
      typeof s['id'] === 'string' &&
      s['id'] === secretRoomId &&
      s['revealed'] === true &&
      s['claimed'] === false,
  );
  if (match === null) {
    return floor;
  }
  const secretRooms = safeReplaceArrayMatch<SecretRoomNode>(
    secretRoomsSnap,
    match,
    (s) => ({ ...s, claimed: true }),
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
  let match = safeFindArrayMatch(
    trapsSnap,
    (t) =>
      typeof t['id'] === 'string' &&
      t['id'] === trapId &&
      t['triggered'] === false &&
      t['disarmed'] === false,
  );
  if (match === null) {
    match = safeFindArrayMatch(
      trapsSnap,
      (t) =>
        typeof t['id'] === 'string' &&
        t['id'] === trapId &&
        t['triggered'] === true &&
        t['disarmed'] === false &&
        t['visible'] !== true,
    );
  }
  if (match === null) {
    return floor;
  }
  const traps = safeReplaceArrayMatch<TrapNode>(trapsSnap, match, (t) => ({
    ...t,
    triggered: true,
    visible: true,
  }));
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
  let match = safeFindArrayMatch(
    trapsSnap,
    (t) =>
      typeof t['id'] === 'string' &&
      t['id'] === trapId &&
      t['triggered'] === false &&
      t['disarmed'] === false,
  );
  if (match === null) {
    match = safeFindArrayMatch(
      trapsSnap,
      (t) =>
        typeof t['id'] === 'string' &&
        t['id'] === trapId &&
        t['triggered'] === false &&
        t['disarmed'] === true &&
        t['visible'] !== true,
    );
  }
  if (match === null) {
    return floor;
  }
  const traps = safeReplaceArrayMatch<TrapNode>(trapsSnap, match, (t) => ({
    ...t,
    disarmed: true,
    visible: true,
  }));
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

function computeWalkDistances(
  floor: DungeonFloor,
  origin: Point,
  maxDistance: number,
  avoidTraps: boolean,
  avoidStaticPois: boolean,
  gridSnapshot?: ValidGridSnapshot,
): Int32Array {
  const grid = gridSnapshot ?? snapshotValidGrid(floor);
  if (grid === null) {
    return new Int32Array(0);
  }
  const { width, height, tiles } = grid;
  const originPos = snapshotIntegerPointInBounds(origin, width, height);
  if (originPos === null) {
    return new Int32Array(0);
  }
  const startIdx = originPos.y * width + originPos.x;
  if (!isWalkableTileAtIndex(tiles, startIdx)) {
    return new Int32Array(0);
  }

  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  let blocked: Uint8Array | null = null;
  if (avoidTraps) {
    blocked = markActiveTraps(floor, width, height, blocked, startIdx, -1);
  }
  if (avoidStaticPois) {
    blocked = markActiveStaticPois(floor, width, height, blocked, startIdx, -1);
  }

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
      if (!isWalkableTileAtIndex(tiles, nIdx)) {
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

  return dist;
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
  let nextEncounters: EncounterNode[] | null = null;
  let walkDistMap: Int32Array | null = null;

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
    let aiState: unknown;
    let tier: unknown;
    let graceSteps: number;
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
      graceSteps = getActiveDisengageGraceSteps(enc);
      if (graceSteps > 0) {
        continue;
      }
      tier = enc.tier;
      if (!includeBoss && tier === 'boss') {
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
        walkDistMap = computeWalkDistances(
          floor,
          originPos,
          maxWalkDistance,
          avoidTraps,
          avoidStaticPois,
          grid,
        );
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
      { aiState: 'chasing' },
      { id: encId, resolved: false, tier, pos: rawPos },
    );
    if (updatedEnc === null) {
      continue;
    }
    if (nextEncounters === null) {
      nextEncounters = copyArraySnapshot<EncounterNode>(encountersSnap);
      if (nextEncounters === null) {
        return {
          floor,
          alertedIds: [],
        };
      }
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
    { playerPos: playerPosRead.value },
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
  encountersOverride?: readonly EncounterNode[],
  trapsSnapshot?: ArraySnapshot | null,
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
  if (
    !isWalkableTileAtIndex(tiles, startIdx) ||
    !isWalkableTileAtIndex(tiles, goalIdx)
  ) {
    return null;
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
      const encountersSnap =
        encountersOverride !== undefined
          ? { items: encountersOverride, length: encountersOverride.length }
          : safeReadArrayWithLength(floor, 'encounters');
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
            let graceSteps: number;
            try {
              graceSteps = getActiveDisengageGraceSteps(enc);
            } catch {
              continue;
            }
            if (graceSteps < 2) {
              return null;
            }
          }
        }
      }
    }
    return [{ x: fromPos.x, y: fromPos.y }];
  }

  let blocked: Uint8Array | null = null;
  if (avoidEncounters) {
    const encountersSnap =
      encountersOverride !== undefined
        ? { items: encountersOverride, length: encountersOverride.length }
        : safeReadArrayWithLength(floor, 'encounters');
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
          let graceSteps: number;
          try {
            graceSteps = getActiveDisengageGraceSteps(enc);
          } catch {
            continue;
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

  if (avoidTraps) {
    blocked = markActiveTraps(
      floor,
      width,
      height,
      blocked,
      startIdx,
      goalIdx,
      trapsSnapshot,
    );
  }

  if (avoidStaticPois) {
    blocked = markActiveStaticPois(
      floor,
      width,
      height,
      blocked,
      startIdx,
      goalIdx,
    );
  }

  const parent = new Int32Array(total);
  parent.fill(-1);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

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
      if (!isWalkableTileAtIndex(tiles, nIdx)) {
        continue;
      }
      if (blocked !== null && blocked[nIdx] === 1) {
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

function computeOpenedVaultLeashFloor(floor: DungeonFloor): number {
  const vaultsSnap = safeReadArrayWithLength(floor, 'vaults');
  if (vaultsSnap === null) {
    return 0;
  }
  let leashFloor = 0;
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
    };
    let id: unknown;
    let opened: unknown;
    let alertRadius: unknown;
    try {
      id = rec.id;
      opened = rec.opened;
      alertRadius = rec.alertRadius;
    } catch {
      continue;
    }
    if (
      typeof id !== 'string' ||
      opened !== true ||
      typeof alertRadius !== 'number' ||
      !Number.isFinite(alertRadius)
    ) {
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
  return leashFloor;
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

  const visibleSnap = snapshotArray(visibleRead.value);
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

  const canIdleEncounterSpotPlayer = (
    enc: EncounterNode,
    encPos: Point,
    dist: number,
  ): boolean => {
    if (floorVisible === null) {
      return false;
    }
    let aggroRadius: unknown;
    let tier: unknown;
    try {
      aggroRadius = enc.aggroRadius;
      tier = enc.tier;
    } catch {
      return false;
    }
    if (
      typeof aggroRadius !== 'number' ||
      Number.isNaN(aggroRadius) ||
      dist > aggroRadius
    ) {
      return false;
    }
    const encIdx = encPos.y * width + encPos.x;
    if (readVisibleAt(encIdx)) {
      if (playerLos === null) {
        playerLos = computeVisible(
          width,
          height,
          tiles,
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
          tiles,
          playerPos,
          visionRadiusArg,
        );
      }
      if (playerLos[encIdx] !== true) {
        if (echoPlayerLos === null) {
          echoPlayerLos = computeVisible(
            width,
            height,
            tiles,
            playerPos,
            echoLosRadius,
          );
        }
        return echoPlayerLos[encIdx] === true;
      }
    }
    return false;
  };

  const cachedValues: Readonly<Record<string, unknown>> = {
    playerPos: playerPosRead.value,
    visible: visibleRead.value,
    visionRadius: visionRadiusRead.value,
    floorIndex: floorIndexRead.value,
    traps: trapsRead.value,
  };

  // Pass 1: Pre-movement immediate-engagement scan so combat-trigger turns
  // never grant free chase steps to earlier encounters in array order.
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
    let graceSteps: number;
    let aiState: unknown;
    try {
      encId = enc.id;
      resolved = enc.resolved;
      if (typeof encId !== 'string' || resolved !== false) {
        continue;
      }
      rawPos = enc.pos;
      graceSteps = getActiveDisengageGraceSteps(enc);
      aiState = enc.aiState;
    } catch {
      continue;
    }
    const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (encPos === null) {
      continue;
    }

    const dist = manhattan(encPos, playerPos);
    if (graceSteps > 0) {
      if (graceSteps === 1 && dist === 0) {
        const nextEncounters = copyArraySnapshot<EncounterNode>(encountersSnap);
        if (nextEncounters === null) {
          return {
            floor,
            movedEncounters: [],
          };
        }
        try {
          nextEncounters[i] = {
            ...omitDisengageGraceSteps(enc),
            aiState: 'chasing',
          };
        } catch {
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
      canIdleEncounterSpotPlayer(enc, encPos, dist)
    ) {
      const nextEncounters = copyArraySnapshot<EncounterNode>(encountersSnap);
      if (nextEncounters === null) {
        return {
          floor,
          movedEncounters: [],
        };
      }
      try {
        nextEncounters[i] = { ...enc, aiState: 'chasing' };
      } catch {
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
        movedEncounters: [],
        triggeredEncounterId: encId,
      };
    }
  }

  // Pass 2: No immediate engagement this turn — resolve wakeups, leash de-aggro,
  // and 1-tile chase steps.
  const nextEncounters = copyArraySnapshot<EncounterNode>(encountersSnap);
  if (nextEncounters === null) {
    return {
      floor,
      movedEncounters: [],
    };
  }
  const movedEncounters: EncounterStepEvent[] = [];
  let changed = false;
  const openedVaultLeashFloor = computeOpenedVaultLeashFloor(floor);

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
      activeStaticPoiMask = markActiveStaticPois(
        floor,
        width,
        height,
        null,
        -1,
        -1,
      );
    }
  };

  const getStaticObstaclePathOptions = (): FindPathOptions | undefined => {
    ensureObstacleMasks();
    const avoidTraps = activeTrapMask !== null;
    const avoidStaticPois = activeStaticPoiMask !== null;
    if (!avoidTraps && !avoidStaticPois) {
      return undefined;
    }
    return {
      ...(avoidTraps ? { avoidTraps: true } : {}),
      ...(avoidStaticPois ? { avoidStaticPois: true } : {}),
    };
  };

  for (let i = 0; i < nextEncounters.length; i++) {
    const rawEnc = nextEncounters[i];
    if (rawEnc === undefined || !isPlainObject(rawEnc)) {
      continue;
    }
    let encId: unknown;
    let resolved: unknown;
    let rawPos: unknown;
    let graceSteps: number;
    let rawDisengageGraceSteps: unknown;
    let rawAiState: unknown;
    try {
      encId = rawEnc.id;
      resolved = rawEnc.resolved;
      if (typeof encId !== 'string' || resolved !== false) {
        continue;
      }
      rawPos = rawEnc.pos;
      graceSteps = getActiveDisengageGraceSteps(rawEnc);
      rawDisengageGraceSteps = rawEnc.disengageGraceSteps;
      rawAiState = rawEnc.aiState;
    } catch {
      continue;
    }
    const encPos = snapshotIntegerPointInBounds(rawPos, width, height);
    if (encPos === null) {
      continue;
    }

    if (graceSteps > 0) {
      const nextGrace = graceSteps - 1;
      try {
        const baseEnc =
          rawAiState === 'idle'
            ? rawEnc
            : { ...rawEnc, aiState: 'idle' as const };
        nextEncounters[i] =
          nextGrace > 0
            ? { ...baseEnc, disengageGraceSteps: nextGrace }
            : omitDisengageGraceSteps(baseEnc);
      } catch {
        continue;
      }
      changed = true;
      continue;
    }

    let enc: EncounterNode = rawEnc;
    if (rawDisengageGraceSteps !== undefined) {
      try {
        enc = omitDisengageGraceSteps(rawEnc);
      } catch {
        continue;
      }
      nextEncounters[i] = enc;
      changed = true;
    }

    const dist = manhattan(encPos, playerPos);
    let aiState = rawAiState;
    let wokeThisTurn = false;

    if (aiState === 'idle' && canIdleEncounterSpotPlayer(enc, encPos, dist)) {
      let wokenEnc: EncounterNode;
      try {
        wokenEnc = { ...enc, aiState: 'chasing' };
      } catch {
        continue;
      }
      enc = wokenEnc;
      aiState = 'chasing';
      wokeThisTurn = true;
      nextEncounters[i] = wokenEnc;
      changed = true;
    }

    if (aiState === 'chasing') {
      // Blind-corner telegraph: newly awakened idle encounter at dist === 1
      // alerts without triggering same-turn combat or stepping onto playerPos.
      if (dist <= 1) {
        continue;
      }

      let precomputedFallbackPath: readonly Point[] | null = null;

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
        let tier: unknown;
        let aggroRadius: number;
        try {
          tier = enc.tier;
          aggroRadius = enc.aggroRadius;
        } catch {
          continue;
        }
        if (tier !== 'boss') {
          const leashRadius = Math.max(
            computeLeashRadius(aggroRadius),
            openedVaultLeashFloor,
          );
          if (dist > leashRadius) {
            if (fullLos === null) {
              fullLos = computeVisible(
                width,
                height,
                tiles,
                playerPos,
                width + height,
              );
            }
            const encIdx = encPos.y * width + encPos.x;
            if (fullLos[encIdx] !== true) {
              const leashPath = findPathInternal(
                floor,
                encPos,
                playerPos,
                getStaticObstaclePathOptions(),
                grid,
                undefined,
                floorTrapsSnap,
              );
              const walkLeash = leashRadius + WALK_LEASH_BUFFER;
              if (leashPath === null || leashPath.length - 1 > walkLeash) {
                try {
                  nextEncounters[i] = { ...enc, aiState: 'idle' };
                } catch {
                  continue;
                }
                changed = true;
                continue;
              }
              precomputedFallbackPath = leashPath;
            }
          }
        }
      }

      const fallbackOptions = getStaticObstaclePathOptions();
      const primaryOptions: FindPathOptions = {
        avoidEncounters: true,
        ignoreEncounterId: encId,
        allowGoalEncounter: true,
        ...(fallbackOptions ?? {}),
      };

      let path: readonly Point[] | null;
      if (precomputedFallbackPath !== null) {
        // Reuse the static obstacle-safe path directly when no other unresolved
        // encounter sits on an intermediate step (identical BFS result, zero
        // extra BFS; goalIdx is allowed via allowGoalEncounter); otherwise try
        // routing around other encounters first and fall back.
        const lastStepIdx = precomputedFallbackPath.length - 1;
        let blockedByOtherEncounter = false;
        for (let stepIdx = 1; stepIdx < lastStepIdx; stepIdx++) {
          const step = precomputedFallbackPath[stepIdx];
          if (
            step !== undefined &&
            isTileOccupiedByOtherEncounter(
              nextEncounters,
              encId,
              step.x,
              step.y,
              width,
              height,
            )
          ) {
            blockedByOtherEncounter = true;
            break;
          }
        }
        path = blockedByOtherEncounter
          ? (findPathInternal(
              floor,
              encPos,
              playerPos,
              primaryOptions,
              grid,
              nextEncounters,
              floorTrapsSnap,
            ) ?? precomputedFallbackPath)
          : precomputedFallbackPath;
      } else {
        path =
          findPathInternal(
            floor,
            encPos,
            playerPos,
            primaryOptions,
            grid,
            nextEncounters,
            floorTrapsSnap,
          ) ??
          findPathInternal(
            floor,
            encPos,
            playerPos,
            fallbackOptions,
            grid,
            nextEncounters,
            floorTrapsSnap,
          );
      }

      const nextStep = path !== null && path.length >= 2 ? path[1] : undefined;
      if (
        nextStep !== undefined &&
        (nextStep.x !== playerPos.x || nextStep.y !== playerPos.y)
      ) {
        const occupiedByOther = isTileOccupiedByOtherEncounter(
          nextEncounters,
          encId,
          nextStep.x,
          nextStep.y,
          width,
          height,
        );
        const nextStepPos = snapshotIntegerPointInBounds(
          nextStep,
          width,
          height,
        );
        const nextStepIdx =
          nextStepPos !== null ? nextStepPos.y * width + nextStepPos.x : -1;
        const occupiedByActiveTrap =
          activeTrapMask !== null &&
          nextStepIdx >= 0 &&
          activeTrapMask[nextStepIdx] === 1;
        const occupiedByActiveStaticPoi =
          activeStaticPoiMask !== null &&
          nextStepIdx >= 0 &&
          activeStaticPoiMask[nextStepIdx] === 1;
        if (
          !occupiedByOther &&
          !occupiedByActiveTrap &&
          !occupiedByActiveStaticPoi
        ) {
          const from: Point = { x: encPos.x, y: encPos.y };
          const to: Point = { x: nextStep.x, y: nextStep.y };
          let steppedEnc: EncounterNode;
          try {
            steppedEnc = {
              ...enc,
              aiState: 'chasing',
              pos: to,
            };
          } catch {
            continue;
          }
          nextEncounters[i] = steppedEnc;
          changed = true;
          movedEncounters.push({
            encounterId: encId,
            from,
            to,
            aiState: 'chasing',
          });
        }
      }
    }
  }

  if (!changed) {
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
