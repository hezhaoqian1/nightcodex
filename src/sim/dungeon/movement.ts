/**
 * Pure grid movement, bump-to-engage interaction resolution, and deterministic
 * 4-directional BFS pathfinding for nocturnal ruin floors.
 */

import { computeVisible, updateFloorVisibility } from './fov';
import { isWalkable, tileAt } from './generator';
import {
  BASE_BOSS_AGGRO_RADIUS,
  BASE_NORMAL_AGGRO_RADIUS,
  getFloorStructuralProfile,
} from './themes';
import type {
  AdvanceEncountersResult,
  AlertEncountersOptions,
  AlertEncountersResult,
  Direction,
  DungeonFloor,
  EncounterNode,
  EncounterStepEvent,
  FindPathOptions,
  MoveResult,
  Point,
  RevealSecretRoomResult,
  TileKind,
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
    height <= 0 ||
    tilesLength !== width * height
  ) {
    return null;
  }
  return { width, height, tiles };
}

function isValidGrid(floor: DungeonFloor): boolean {
  return snapshotValidGrid(floor) !== null;
}

function isPlainObject(value: unknown): boolean {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

function isIntegerPointInBounds(
  p: Point,
  width: number,
  height: number,
): boolean {
  return (
    isPlainObject(p) &&
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    p.x >= 0 &&
    p.x < width &&
    p.y >= 0 &&
    p.y < height
  );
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
  const x = candidate.x;
  const y = candidate.y;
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

function isInteriorPointInBounds(
  p: Point,
  width: number,
  height: number,
): boolean {
  return (
    isPlainObject(p) &&
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    p.x >= 1 &&
    p.x <= width - 2 &&
    p.y >= 1 &&
    p.y <= height - 2
  );
}

function markActiveTraps(
  floor: DungeonFloor,
  existingMask: Uint8Array | null,
  skipStartIdx: number,
  skipGoalIdx: number,
): Uint8Array | null {
  const traps = floor.traps;
  if (!Array.isArray(traps) || traps.length === 0) {
    return existingMask;
  }
  const width = floor.width;
  const height = floor.height;
  const total = width * height;
  let mask = existingMask;
  for (const trap of traps) {
    if (
      isPlainObject(trap) &&
      typeof trap.id === 'string' &&
      trap.triggered === false &&
      trap.disarmed === false &&
      isIntegerPointInBounds(trap.pos, width, height)
    ) {
      const tIdx = trap.pos.y * width + trap.pos.x;
      if (tIdx !== skipStartIdx && tIdx !== skipGoalIdx) {
        if (mask === null) {
          mask = new Uint8Array(total);
        }
        mask[tIdx] = 1;
      }
    }
  }
  return mask;
}

function markActiveStaticPois(
  floor: DungeonFloor,
  existingMask: Uint8Array | null,
  skipStartIdx: number,
  skipGoalIdx: number,
): Uint8Array | null {
  const width = floor.width;
  const height = floor.height;
  const total = width * height;
  let mask = existingMask;

  const markPoint = (pos: Point): void => {
    if (!isIntegerPointInBounds(pos, width, height)) {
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

  markPoint(floor.stairsPos);

  if (Array.isArray(floor.shrines)) {
    for (const shrine of floor.shrines) {
      if (
        isPlainObject(shrine) &&
        typeof shrine.id === 'string' &&
        shrine.claimed === false
      ) {
        markPoint(shrine.pos);
      }
    }
  }

  if (Array.isArray(floor.sanctuaries)) {
    for (const sanctuary of floor.sanctuaries) {
      if (
        isPlainObject(sanctuary) &&
        typeof sanctuary.id === 'string' &&
        sanctuary.used === false
      ) {
        markPoint(sanctuary.pos);
      }
    }
  }

  if (Array.isArray(floor.vaults)) {
    for (const vault of floor.vaults) {
      if (
        isPlainObject(vault) &&
        typeof vault.id === 'string' &&
        vault.opened === false
      ) {
        markPoint(vault.pos);
      }
    }
  }

  if (Array.isArray(floor.altars)) {
    for (const altar of floor.altars) {
      if (
        isPlainObject(altar) &&
        typeof altar.id === 'string' &&
        altar.used === false
      ) {
        markPoint(altar.pos);
      }
    }
  }

  if (Array.isArray(floor.eliteTrials)) {
    for (const trial of floor.eliteTrials) {
      if (
        isPlainObject(trial) &&
        typeof trial.id === 'string' &&
        trial.resolved === false
      ) {
        markPoint(trial.pos);
      }
    }
  }

  if (Array.isArray(floor.secretRooms)) {
    for (const secretRoom of floor.secretRooms) {
      if (
        isPlainObject(secretRoom) &&
        typeof secretRoom.id === 'string' &&
        secretRoom.revealed === true &&
        secretRoom.claimed === false
      ) {
        markPoint(secretRoom.pos);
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
  if (
    !isValidGrid(floor) ||
    !isIntegerPointInBounds(floor.playerPos, floor.width, floor.height)
  ) {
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
  const targetX = floor.playerPos.x + delta.x;
  const targetY = floor.playerPos.y + delta.y;

  if (
    !isIntegerPointInBounds({ x: targetX, y: targetY }, floor.width, floor.height) ||
    !isWalkable(floor, targetX, targetY)
  ) {
    return {
      floor,
      moved: false,
      outcome: 'blocked',
    };
  }

  const encounter = Array.isArray(floor.encounters)
    ? floor.encounters.find(
        (e) =>
          isPlainObject(e) &&
          typeof e.id === 'string' &&
          e.resolved === false &&
          getActiveDisengageGraceSteps(e) < 2 &&
          isPlainObject(e.pos) &&
          e.pos.x === targetX &&
          e.pos.y === targetY,
      )
    : undefined;
  if (encounter !== undefined) {
    return {
      floor,
      moved: false,
      outcome: 'encounter',
      encounterId: encounter.id,
    };
  }

  const movedFloor = updateFloorVisibility({
    ...floor,
    playerPos: { x: targetX, y: targetY },
  });

  const shrine = Array.isArray(movedFloor.shrines)
    ? movedFloor.shrines.find(
        (s) =>
          isPlainObject(s) &&
          typeof s.id === 'string' &&
          s.claimed === false &&
          isPlainObject(s.pos) &&
          s.pos.x === targetX &&
          s.pos.y === targetY,
      )
    : undefined;
  if (shrine !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'shrine',
      shrineId: shrine.id,
    };
  }

  const sanctuary = Array.isArray(movedFloor.sanctuaries)
    ? movedFloor.sanctuaries.find(
        (s) =>
          isPlainObject(s) &&
          typeof s.id === 'string' &&
          s.used === false &&
          isPlainObject(s.pos) &&
          s.pos.x === targetX &&
          s.pos.y === targetY,
      )
    : undefined;
  if (sanctuary !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'sanctuary',
      sanctuaryId: sanctuary.id,
    };
  }

  const vault = Array.isArray(movedFloor.vaults)
    ? movedFloor.vaults.find(
        (v) =>
          isPlainObject(v) &&
          typeof v.id === 'string' &&
          v.opened === false &&
          isPlainObject(v.pos) &&
          v.pos.x === targetX &&
          v.pos.y === targetY,
      )
    : undefined;
  if (vault !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'vault',
      vaultId: vault.id,
    };
  }

  const altar = Array.isArray(movedFloor.altars)
    ? movedFloor.altars.find(
        (a) =>
          isPlainObject(a) &&
          typeof a.id === 'string' &&
          a.used === false &&
          isPlainObject(a.pos) &&
          a.pos.x === targetX &&
          a.pos.y === targetY,
      )
    : undefined;
  if (altar !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'altar',
      altarId: altar.id,
    };
  }

  const eliteTrial = Array.isArray(movedFloor.eliteTrials)
    ? movedFloor.eliteTrials.find(
        (t) =>
          isPlainObject(t) &&
          typeof t.id === 'string' &&
          t.resolved === false &&
          isPlainObject(t.pos) &&
          t.pos.x === targetX &&
          t.pos.y === targetY,
      )
    : undefined;
  if (eliteTrial !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'elite_trial',
      eliteTrialId: eliteTrial.id,
    };
  }

  if (tileAt(movedFloor, targetX, targetY) === 'stairs_down') {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'stairs',
    };
  }

  const secretRoom = Array.isArray(movedFloor.secretRooms)
    ? movedFloor.secretRooms.find(
        (s) =>
          isPlainObject(s) &&
          typeof s.id === 'string' &&
          s.revealed === true &&
          s.claimed === false &&
          isPlainObject(s.pos) &&
          s.pos.x === targetX &&
          s.pos.y === targetY,
      )
    : undefined;
  if (secretRoom !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'secret',
      secretRoomId: secretRoom.id,
    };
  }

  const activeTrap = Array.isArray(movedFloor.traps)
    ? movedFloor.traps.find(
        (t) =>
          isPlainObject(t) &&
          typeof t.id === 'string' &&
          t.triggered === false &&
          t.disarmed === false &&
          isPlainObject(t.pos) &&
          t.pos.x === targetX &&
          t.pos.y === targetY,
      )
    : undefined;
  if (activeTrap !== undefined) {
    return {
      floor: movedFloor,
      moved: true,
      outcome: 'trap',
      trapId: activeTrap.id,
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
  const existingList = floor.encounters;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (e) =>
      isPlainObject(e) &&
      typeof e.id === 'string' &&
      e.id === encounterId &&
      e.resolved === false,
  );
  if (idx === -1) {
    return floor;
  }
  const encounters = existingList.map((e, i) =>
    i === idx ? { ...omitDisengageGraceSteps(e), resolved: true } : e,
  );
  const stairsUnlocked =
    floor.stairsUnlocked === true
      ? true
      : !encounters.some(
          (e) =>
            isPlainObject(e) &&
            typeof e.id === 'string' &&
            e.tier === 'boss' &&
            e.resolved === false,
        );
  return {
    ...floor,
    encounters,
    stairsUnlocked,
  };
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
  const existingList = floor.shrines;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (s) =>
      isPlainObject(s) &&
      typeof s.id === 'string' &&
      s.id === shrineId &&
      s.claimed === false,
  );
  if (idx === -1) {
    return floor;
  }
  const shrines = existingList.map((s, i) =>
    i === idx ? { ...s, claimed: true } : s,
  );
  return {
    ...floor,
    shrines,
  };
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
  const existingList = floor.sanctuaries;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (s) =>
      isPlainObject(s) &&
      typeof s.id === 'string' &&
      s.id === sanctuaryId &&
      s.used === false,
  );
  if (idx === -1) {
    return floor;
  }
  const sanctuaries = existingList.map((s, i) =>
    i === idx ? { ...s, used: true } : s,
  );
  return {
    ...floor,
    sanctuaries,
  };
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
  const existingList = floor.vaults;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (v) =>
      isPlainObject(v) &&
      typeof v.id === 'string' &&
      v.id === vaultId &&
      v.opened === false,
  );
  if (idx === -1) {
    return floor;
  }
  const vaults = existingList.map((v, i) =>
    i === idx ? { ...v, opened: true } : v,
  );
  return {
    ...floor,
    vaults,
  };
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
  const existingList = floor.altars;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (a) =>
      isPlainObject(a) &&
      typeof a.id === 'string' &&
      a.id === altarId &&
      a.used === false,
  );
  if (idx === -1) {
    return floor;
  }
  const altars = existingList.map((a, i) =>
    i === idx ? { ...a, used: true } : a,
  );
  return {
    ...floor,
    altars,
  };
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
  const existingList = floor.eliteTrials;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (t) =>
      isPlainObject(t) &&
      typeof t.id === 'string' &&
      t.id === eliteTrialId &&
      t.resolved === false,
  );
  if (idx === -1) {
    return floor;
  }
  const eliteTrials = existingList.map((t, i) =>
    i === idx ? { ...t, resolved: true } : t,
  );
  return {
    ...floor,
    eliteTrials,
  };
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
  if (!isValidGrid(floor)) {
    return { floor, revealed: false };
  }
  const existingList = floor.secretRooms;
  if (!Array.isArray(existingList)) {
    return { floor, revealed: false };
  }

  let matchById: string | null = null;
  let matchByPos: Point | null = null;
  if (typeof secretRoomIdOrPos === 'string') {
    matchById = secretRoomIdOrPos;
  } else if (
    isInteriorPointInBounds(secretRoomIdOrPos, floor.width, floor.height)
  ) {
    matchByPos = secretRoomIdOrPos;
  } else {
    return { floor, revealed: false };
  }

  const width = floor.width;
  const height = floor.height;
  const idx = existingList.findIndex((s) => {
    if (
      !isPlainObject(s) ||
      typeof s.id !== 'string' ||
      s.revealed !== false ||
      s.claimed !== false ||
      !isInteriorPointInBounds(s.crackedWallPos, width, height)
    ) {
      return false;
    }
    const wallIdx = s.crackedWallPos.y * width + s.crackedWallPos.x;
    if (floor.tiles[wallIdx] !== 'wall') {
      return false;
    }
    if (matchById !== null) {
      return s.id === matchById;
    }
    return (
      matchByPos !== null &&
      s.crackedWallPos.x === matchByPos.x &&
      s.crackedWallPos.y === matchByPos.y
    );
  });

  if (idx === -1) {
    return { floor, revealed: false };
  }

  const target = existingList[idx];
  if (target === undefined) {
    return { floor, revealed: false };
  }

  const tiles = floor.tiles.slice();
  tiles[target.crackedWallPos.y * width + target.crackedWallPos.x] = 'floor';

  const secretRooms = existingList.map((s, i) =>
    i === idx ? { ...s, revealed: true } : s,
  );

  const updatedFloor = updateFloorVisibility({
    ...floor,
    tiles,
    secretRooms,
  });

  return {
    floor: updatedFloor,
    revealed: true,
    secretRoomId: target.id,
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
  const existingList = floor.secretRooms;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  const idx = existingList.findIndex(
    (s) =>
      isPlainObject(s) &&
      typeof s.id === 'string' &&
      s.id === secretRoomId &&
      s.revealed === true &&
      s.claimed === false,
  );
  if (idx === -1) {
    return floor;
  }
  const secretRooms = existingList.map((s, i) =>
    i === idx ? { ...s, claimed: true } : s,
  );
  return {
    ...floor,
    secretRooms,
  };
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
  const existingList = floor.traps;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  let idx = existingList.findIndex(
    (t) =>
      isPlainObject(t) &&
      typeof t.id === 'string' &&
      t.id === trapId &&
      t.triggered === false &&
      t.disarmed === false,
  );
  if (idx === -1) {
    idx = existingList.findIndex(
      (t) =>
        isPlainObject(t) &&
        typeof t.id === 'string' &&
        t.id === trapId &&
        t.triggered === true &&
        t.disarmed === false &&
        t.visible !== true,
    );
  }
  if (idx === -1) {
    return floor;
  }
  const traps = existingList.map((t, i) =>
    i === idx ? { ...t, triggered: true, visible: true } : t,
  );
  return {
    ...floor,
    traps,
  };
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
  const existingList = floor.traps;
  if (!Array.isArray(existingList)) {
    return floor;
  }
  let idx = existingList.findIndex(
    (t) =>
      isPlainObject(t) &&
      typeof t.id === 'string' &&
      t.id === trapId &&
      t.triggered === false &&
      t.disarmed === false,
  );
  if (idx === -1) {
    idx = existingList.findIndex(
      (t) =>
        isPlainObject(t) &&
        typeof t.id === 'string' &&
        t.id === trapId &&
        t.triggered === false &&
        t.disarmed === true &&
        t.visible !== true,
    );
  }
  if (idx === -1) {
    return floor;
  }
  const traps = existingList.map((t, i) =>
    i === idx ? { ...t, disarmed: true, visible: true } : t,
  );
  return {
    ...floor,
    traps,
  };
}

function isWalkableTileAtIndex(
  tiles: readonly TileKind[],
  index: number,
): boolean {
  let raw: unknown;
  try {
    raw = tiles[index];
  } catch {
    return false;
  }
  return raw === 'floor' || raw === 'corridor' || raw === 'stairs_down';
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
    blocked = markActiveTraps(floor, blocked, startIdx, -1);
  }
  if (avoidStaticPois) {
    blocked = markActiveStaticPois(floor, blocked, startIdx, -1);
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
  const rawMaxWalk = safeOptions?.maxWalkDistance;
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return {
      floor,
      alertedIds: [],
    };
  }
  const { width, height } = grid;
  const encounters = floor.encounters;
  const originPos = snapshotIntegerPointInBounds(origin, width, height);
  if (
    !Array.isArray(encounters) ||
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

  const playerPos = snapshotIntegerPointInBounds(
    floor.playerPos,
    width,
    height,
  );
  const includeBoss = safeOptions?.includeBoss === true;
  const avoidTraps = safeOptions?.avoidTraps !== false;
  const avoidStaticPois = safeOptions?.avoidStaticPois !== false;
  const maxWalkDistance = rawMaxWalk !== undefined ? rawMaxWalk : radius + 4;
  const useBfsGate = Number.isFinite(maxWalkDistance);

  const alertedIds: string[] = [];
  let nextEncounters: EncounterNode[] | null = null;
  let walkDistMap: Int32Array | null = null;

  for (let i = 0; i < encounters.length; i++) {
    const enc = encounters[i];
    if (
      enc === undefined ||
      !isPlainObject(enc) ||
      typeof enc.id !== 'string' ||
      enc.resolved !== false ||
      enc.aiState !== 'idle' ||
      getActiveDisengageGraceSteps(enc) > 0
    ) {
      continue;
    }
    if (!includeBoss && enc.tier === 'boss') {
      continue;
    }
    const encPos = snapshotIntegerPointInBounds(enc.pos, width, height);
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
    if (nextEncounters === null) {
      nextEncounters = encounters.slice();
    }
    nextEncounters[i] = { ...enc, aiState: 'chasing' };
    alertedIds.push(enc.id);
  }

  if (nextEncounters === null) {
    return {
      floor,
      alertedIds,
    };
  }

  return {
    floor: {
      ...floor,
      encounters: nextEncounters,
    },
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
  const grid = snapshotValidGrid(floor);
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
  const allowGoalEncounter = safeOptions?.allowGoalEncounter === true;
  const allowDisengagedPassThrough =
    safeOptions?.allowDisengagedPassThrough === true;
  const total = width * height;

  if (startIdx === goalIdx) {
    if (
      safeOptions?.avoidEncounters === true &&
      !allowGoalEncounter &&
      Array.isArray(floor.encounters)
    ) {
      const ignoreId = safeOptions.ignoreEncounterId;
      for (const enc of floor.encounters) {
        if (
          !isPlainObject(enc) ||
          typeof enc.id !== 'string' ||
          enc.resolved !== false ||
          enc.id === ignoreId
        ) {
          continue;
        }
        const encPos = snapshotIntegerPointInBounds(enc.pos, width, height);
        if (
          encPos !== null &&
          encPos.x === toPos.x &&
          encPos.y === toPos.y &&
          (!allowDisengagedPassThrough ||
            getActiveDisengageGraceSteps(enc) < 2)
        ) {
          return null;
        }
      }
    }
    return [{ x: fromPos.x, y: fromPos.y }];
  }

  let blocked: Uint8Array | null = null;
  if (safeOptions?.avoidEncounters === true && Array.isArray(floor.encounters)) {
    const ignoreId = safeOptions.ignoreEncounterId;
    blocked = new Uint8Array(total);
    for (const enc of floor.encounters) {
      if (
        !isPlainObject(enc) ||
        typeof enc.id !== 'string' ||
        enc.resolved !== false ||
        enc.id === ignoreId
      ) {
        continue;
      }
      const encPos = snapshotIntegerPointInBounds(enc.pos, width, height);
      if (encPos === null) {
        continue;
      }
      const eIdx = encPos.y * width + encPos.x;
      if (allowGoalEncounter && eIdx === goalIdx) {
        continue;
      }
      if (
        allowDisengagedPassThrough &&
        getActiveDisengageGraceSteps(enc) >= 2
      ) {
        continue;
      }
      blocked[eIdx] = 1;
    }
    if (blocked[goalIdx] === 1) {
      return null;
    }
  }

  if (safeOptions?.avoidTraps === true) {
    blocked = markActiveTraps(floor, blocked, startIdx, goalIdx);
  }

  if (safeOptions?.avoidStaticPois === true) {
    blocked = markActiveStaticPois(floor, blocked, startIdx, goalIdx);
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
  if (!Array.isArray(floor.vaults)) {
    return 0;
  }
  let leashFloor = 0;
  for (const vault of floor.vaults) {
    if (
      !isPlainObject(vault) ||
      typeof vault.id !== 'string' ||
      vault.opened !== true ||
      typeof vault.alertRadius !== 'number' ||
      !Number.isFinite(vault.alertRadius)
    ) {
      continue;
    }
    const floored = Math.floor(vault.alertRadius);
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
  if (
    !isValidGrid(floor) ||
    !isIntegerPointInBounds(floor.playerPos, floor.width, floor.height) ||
    !Array.isArray(floor.encounters)
  ) {
    return {
      floor,
      movedEncounters: [],
    };
  }

  const floorVisible = Array.isArray(floor.visible) ? floor.visible : null;
  const playerIdx = floor.playerPos.y * floor.width + floor.playerPos.x;
  const safeVisionRadius =
    typeof floor.visionRadius === 'number' &&
    Number.isFinite(floor.visionRadius) &&
    floor.visionRadius >= 0
      ? Math.floor(floor.visionRadius)
      : 0;
  const floorProfile =
    typeof floor.floorIndex === 'number' && Number.isFinite(floor.floorIndex)
      ? getFloorStructuralProfile(floor.floorIndex)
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

  const canIdleEncounterSpotPlayer = (
    enc: EncounterNode,
    dist: number,
  ): boolean => {
    if (
      floorVisible === null ||
      typeof enc.aggroRadius !== 'number' ||
      Number.isNaN(enc.aggroRadius) ||
      dist > enc.aggroRadius
    ) {
      return false;
    }
    const encIdx = enc.pos.y * floor.width + enc.pos.x;
    if (floorVisible[encIdx] === true) {
      if (playerLos === null) {
        playerLos = computeVisible(
          floor.width,
          floor.height,
          floor.tiles,
          floor.playerPos,
          floor.visionRadius,
        );
      }
      if (playerLos[encIdx] === true) {
        return true;
      }
    }
    const baseTierAggro =
      enc.tier === 'boss' ? BASE_BOSS_AGGRO_RADIUS : BASE_NORMAL_AGGRO_RADIUS;
    if (
      echoRadiusDelta > 0 &&
      enc.aggroRadius > safeVisionRadius &&
      enc.aggroRadius > baseTierAggro &&
      floorVisible[playerIdx] === true
    ) {
      if (playerLos === null) {
        playerLos = computeVisible(
          floor.width,
          floor.height,
          floor.tiles,
          floor.playerPos,
          floor.visionRadius,
        );
      }
      if (playerLos[encIdx] !== true) {
        if (echoPlayerLos === null) {
          echoPlayerLos = computeVisible(
            floor.width,
            floor.height,
            floor.tiles,
            floor.playerPos,
            echoLosRadius,
          );
        }
        return echoPlayerLos[encIdx] === true;
      }
    }
    return false;
  };

  // Pass 1: Pre-movement immediate-engagement scan so combat-trigger turns
  // never grant free chase steps to earlier encounters in array order.
  for (let i = 0; i < floor.encounters.length; i++) {
    const enc = floor.encounters[i];
    if (
      enc === undefined ||
      !isPlainObject(enc) ||
      typeof enc.id !== 'string' ||
      enc.resolved !== false ||
      !isIntegerPointInBounds(enc.pos, floor.width, floor.height)
    ) {
      continue;
    }

    const dist = manhattan(enc.pos, floor.playerPos);
    const graceSteps = getActiveDisengageGraceSteps(enc);
    if (graceSteps > 0) {
      if (graceSteps === 1 && dist === 0) {
        const nextEncounters: EncounterNode[] = floor.encounters.slice();
        nextEncounters[i] = { ...omitDisengageGraceSteps(enc), aiState: 'chasing' };
        return {
          floor: { ...floor, encounters: nextEncounters },
          movedEncounters: [],
          triggeredEncounterId: enc.id,
        };
      }
      continue;
    }

    if (enc.aiState === 'chasing' && dist <= 1) {
      return {
        floor,
        movedEncounters: [],
        triggeredEncounterId: enc.id,
      };
    }

    if (
      enc.aiState === 'idle' &&
      dist === 0 &&
      canIdleEncounterSpotPlayer(enc, dist)
    ) {
      const nextEncounters: EncounterNode[] = floor.encounters.slice();
      nextEncounters[i] = { ...enc, aiState: 'chasing' };
      return {
        floor: { ...floor, encounters: nextEncounters },
        movedEncounters: [],
        triggeredEncounterId: enc.id,
      };
    }
  }

  // Pass 2: No immediate engagement this turn — resolve wakeups, leash de-aggro,
  // and 1-tile chase steps.
  const nextEncounters: EncounterNode[] = floor.encounters.slice();
  const movedEncounters: EncounterStepEvent[] = [];
  let changed = false;
  const openedVaultLeashFloor = computeOpenedVaultLeashFloor(floor);

  const floorTraps = floor.traps;
  let activeTrapMask: Uint8Array | null = null;
  let activeTrapsChecked =
    !Array.isArray(floorTraps) || floorTraps.length === 0;

  let activeStaticPoiMask: Uint8Array | null = null;
  let activeStaticPoisChecked = false;

  const ensureObstacleMasks = (): void => {
    if (!activeTrapsChecked && Array.isArray(floorTraps)) {
      activeTrapsChecked = true;
      for (const trap of floorTraps) {
        if (
          isPlainObject(trap) &&
          typeof trap.id === 'string' &&
          trap.triggered === false &&
          trap.disarmed === false &&
          isIntegerPointInBounds(trap.pos, floor.width, floor.height)
        ) {
          if (activeTrapMask === null) {
            activeTrapMask = new Uint8Array(floor.width * floor.height);
          }
          activeTrapMask[trap.pos.y * floor.width + trap.pos.x] = 1;
        }
      }
    }

    if (!activeStaticPoisChecked) {
      activeStaticPoisChecked = true;
      activeStaticPoiMask = markActiveStaticPois(floor, null, -1, -1);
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
    if (
      rawEnc === undefined ||
      !isPlainObject(rawEnc) ||
      typeof rawEnc.id !== 'string' ||
      rawEnc.resolved !== false ||
      !isIntegerPointInBounds(rawEnc.pos, floor.width, floor.height)
    ) {
      continue;
    }

    const graceSteps = getActiveDisengageGraceSteps(rawEnc);
    if (graceSteps > 0) {
      const nextGrace = graceSteps - 1;
      const baseEnc =
        rawEnc.aiState === 'idle' ? rawEnc : { ...rawEnc, aiState: 'idle' as const };
      nextEncounters[i] =
        nextGrace > 0
          ? { ...baseEnc, disengageGraceSteps: nextGrace }
          : omitDisengageGraceSteps(baseEnc);
      changed = true;
      continue;
    }

    let enc: EncounterNode = rawEnc;
    if (rawEnc.disengageGraceSteps !== undefined) {
      enc = omitDisengageGraceSteps(rawEnc);
      nextEncounters[i] = enc;
      changed = true;
    }

    const dist = manhattan(enc.pos, floor.playerPos);
    let aiState = enc.aiState;
    let wokeThisTurn = false;

    if (aiState === 'idle' && canIdleEncounterSpotPlayer(enc, dist)) {
      aiState = 'chasing';
      wokeThisTurn = true;
      nextEncounters[i] = { ...enc, aiState };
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
      if (!wokeThisTurn && enc.tier !== 'boss') {
        const leashRadius = Math.max(
          computeLeashRadius(enc.aggroRadius),
          openedVaultLeashFloor,
        );
        if (dist > leashRadius) {
          if (fullLos === null) {
            fullLos = computeVisible(
              floor.width,
              floor.height,
              floor.tiles,
              floor.playerPos,
              floor.width + floor.height,
            );
          }
          const encIdx = enc.pos.y * floor.width + enc.pos.x;
          if (fullLos[encIdx] !== true) {
            const leashPath = findPath(
              floor,
              enc.pos,
              floor.playerPos,
              getStaticObstaclePathOptions(),
            );
            const walkLeash = leashRadius + WALK_LEASH_BUFFER;
            if (leashPath === null || leashPath.length - 1 > walkLeash) {
              nextEncounters[i] = { ...enc, aiState: 'idle' };
              changed = true;
              continue;
            }
            precomputedFallbackPath = leashPath;
          }
        }
      }

      const fallbackOptions = getStaticObstaclePathOptions();
      const workingFloor: DungeonFloor = {
        ...floor,
        encounters: nextEncounters,
      };
      const primaryOptions: FindPathOptions = {
        avoidEncounters: true,
        ignoreEncounterId: enc.id,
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
        const blockedByOtherEncounter = precomputedFallbackPath.some(
          (step, stepIdx) =>
            stepIdx > 0 &&
            stepIdx < lastStepIdx &&
            nextEncounters.some((other) => {
              if (
                !isPlainObject(other) ||
                typeof other.id !== 'string' ||
                other.resolved !== false ||
                other.id === enc.id
              ) {
                return false;
              }
              const otherPos = snapshotIntegerPointInBounds(
                other.pos,
                floor.width,
                floor.height,
              );
              return (
                otherPos !== null &&
                otherPos.x === step.x &&
                otherPos.y === step.y
              );
            }),
        );
        path = blockedByOtherEncounter
          ? (findPath(workingFloor, enc.pos, floor.playerPos, primaryOptions) ??
            precomputedFallbackPath)
          : precomputedFallbackPath;
      } else {
        path =
          findPath(workingFloor, enc.pos, floor.playerPos, primaryOptions) ??
          findPath(workingFloor, enc.pos, floor.playerPos, fallbackOptions);
      }

      const nextStep = path !== null && path.length >= 2 ? path[1] : undefined;
      if (
        nextStep !== undefined &&
        (nextStep.x !== floor.playerPos.x || nextStep.y !== floor.playerPos.y)
      ) {
        const occupiedByOther = nextEncounters.some(
          (other) =>
            isPlainObject(other) &&
            typeof other.id === 'string' &&
            other.resolved === false &&
            other.id !== enc.id &&
            isIntegerPointInBounds(other.pos, floor.width, floor.height) &&
            other.pos.x === nextStep.x &&
            other.pos.y === nextStep.y,
        );
        const nextStepInBounds = isIntegerPointInBounds(
          nextStep,
          floor.width,
          floor.height,
        );
        const nextStepIdx = nextStepInBounds
          ? nextStep.y * floor.width + nextStep.x
          : -1;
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
          const from: Point = { x: enc.pos.x + 0, y: enc.pos.y + 0 };
          const to: Point = { x: nextStep.x, y: nextStep.y };
          nextEncounters[i] = {
            ...enc,
            aiState: 'chasing',
            pos: to,
          };
          changed = true;
          movedEncounters.push({
            encounterId: enc.id,
            from,
            to,
            aiState: 'chasing',
          });
        }
      }
    }
  }

  const nextFloor: DungeonFloor = changed
    ? { ...floor, encounters: nextEncounters }
    : floor;

  return {
    floor: nextFloor,
    movedEncounters,
  };
}
