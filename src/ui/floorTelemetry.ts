/**
 * Pure, deterministic, anti-spoiler explore-phase floor objective telemetry.
 *
 * Architectural & anti-spoiler invariants:
 * - Imports ONLY simulation contract types from `../sim/index` and view types from `./viewModel`.
 * - Pure integer arithmetic, zero side effects, zero hot-path temporary collections.
 * - `exploredPct` counts strictly walkable tiles (`tile !== 'wall'`) where `explored[idx] === true`.
 * - `discoveredUnclaimedRelics`, `discoveredUnclaimedSanctuaries`, `discoveredUnopenedVaults`,
 *   `discoveredActiveTraps`, & `altarUnspent` ONLY count nodes on explored/visible tiles
 *   (and `trap.visible !== false` for traps), never leaking undiscovered floor contents.
 * - Optional `modes` gates sanctuaries/vaults/traps/altars strictly on `=== true` when provided
 *   (omitting `modes` preserves backward-compatible counting for standalone telemetry callers).
 * - `stairsStatus` reports `'undiscovered'` whenever the stairs tile is not yet `explored === true`,
 *   never spoiling whether a Boss locks the stairs before the player discovers them.
 */

import type { DungeonFloor } from '../sim/index';
import type { FloorStairsStatus, FloorTelemetryView } from './viewModel';

export type { FloorStairsStatus, FloorTelemetryView };

export interface FloorTelemetryModeFlags {
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly trapMode?: boolean;
  readonly altarMode?: boolean;
}

export const FLOOR_STAIRS_LABELS: Readonly<Record<FloorStairsStatus, string>> = {
  undiscovered: '石阶·未寻',
  locked_boss: '石阶·镇守锁',
  unlocked: '石阶·已启',
};

const MAX_TELEMETRY_DIM = 128;
const MAX_TELEMETRY_CELLS = MAX_TELEMETRY_DIM * MAX_TELEMETRY_DIM;
const MAX_TELEMETRY_NODES = 256;

function isSafeRecord(val: unknown): val is Record<string, unknown> {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(val);
  } catch {
    return false;
  }
}

function isSafeArray(val: unknown): val is readonly unknown[] {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return Array.isArray(val);
  } catch {
    return false;
  }
}

function safeProp(obj: unknown, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function safeHasIndex(arr: readonly unknown[], idx: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, idx);
  } catch {
    return false;
  }
}

function safeBoundedLength(arr: readonly unknown[], cap: number): number {
  try {
    const raw = arr.length;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
      return 0;
    }
    return Math.min(Math.floor(raw), cap);
  } catch {
    return 0;
  }
}

function isWalkableTile(tile: unknown): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function readInBoundsTileIndex(
  pos: unknown,
  width: number,
  height: number,
): number {
  if (!isSafeRecord(pos)) {
    return -1;
  }
  const x = safeProp(pos, 'x');
  const y = safeProp(pos, 'y');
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
    return -1;
  }
  return y * width + x;
}

function isIndexFlagTrue(
  flags: readonly unknown[],
  flagsLimit: number,
  idx: number,
): boolean {
  if (idx < 0 || idx >= flagsLimit || !safeHasIndex(flags, idx)) {
    return false;
  }
  return safeProp(flags, String(idx)) === true;
}

function isTileExploredAt(
  pos: unknown,
  width: number,
  height: number,
  explored: readonly unknown[],
  exploredLimit: number,
): boolean {
  const idx = readInBoundsTileIndex(pos, width, height);
  return isIndexFlagTrue(explored, exploredLimit, idx);
}

const EMPTY_FLOOR_TELEMETRY: FloorTelemetryView = Object.freeze({
  exploredPct: 0,
  remainingRoamers: 0,
  discoveredUnclaimedRelics: 0,
  discoveredUnclaimedSanctuaries: 0,
  stairsStatus: 'undiscovered',
  stairsLabel: FLOOR_STAIRS_LABELS.undiscovered,
});

export function computeFloorTelemetry(
  dungeon: DungeonFloor | null | undefined,
  modes?: FloorTelemetryModeFlags,
): FloorTelemetryView {
  if (!isSafeRecord(dungeon)) {
    return { ...EMPTY_FLOOR_TELEMETRY };
  }

  const safeModes = isSafeRecord(modes) ? modes : undefined;
  const allowSanctuaries = safeModes === undefined || safeProp(safeModes, 'sanctuaryMode') === true;
  const allowVaults = safeModes === undefined || safeProp(safeModes, 'vaultMode') === true;
  const allowTraps = safeModes === undefined || safeProp(safeModes, 'trapMode') === true;
  const allowAltars = safeModes === undefined || safeProp(safeModes, 'altarMode') === true;

  const rawWidth = safeProp(dungeon, 'width');
  const rawHeight = safeProp(dungeon, 'height');
  const width =
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0
      ? Math.min(Math.floor(rawWidth), MAX_TELEMETRY_DIM)
      : 0;
  const height =
    typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0
      ? Math.min(Math.floor(rawHeight), MAX_TELEMETRY_DIM)
      : 0;
  const totalCells = Math.min(width * height, MAX_TELEMETRY_CELLS);

  const rawTiles = safeProp(dungeon, 'tiles');
  const rawVisible = safeProp(dungeon, 'visible');
  const rawExplored = safeProp(dungeon, 'explored');
  const tiles = isSafeArray(rawTiles) ? rawTiles : [];
  const visible = isSafeArray(rawVisible) ? rawVisible : [];
  const explored = isSafeArray(rawExplored) ? rawExplored : [];
  const tilesLimit = safeBoundedLength(tiles, MAX_TELEMETRY_CELLS);
  const visibleLimit = safeBoundedLength(visible, MAX_TELEMETRY_CELLS);
  const exploredLimit = safeBoundedLength(explored, MAX_TELEMETRY_CELLS);
  const scanCells = Math.min(totalCells, tilesLimit);

  let totalWalkable = 0;
  let exploredWalkable = 0;
  let exploredStairsTileFound = false;

  for (let i = 0; i < scanCells; i += 1) {
    if (!safeHasIndex(tiles, i)) {
      continue;
    }
    const tile = safeProp(tiles, String(i));
    if (!isWalkableTile(tile)) {
      continue;
    }
    totalWalkable += 1;
    if (i < exploredLimit && safeHasIndex(explored, i) && safeProp(explored, String(i)) === true) {
      exploredWalkable += 1;
      if (tile === 'stairs_down') {
        exploredStairsTileFound = true;
      }
    }
  }

  const exploredPct =
    totalWalkable === 0
      ? 0
      : Math.max(0, Math.min(100, Math.floor((exploredWalkable * 100) / totalWalkable)));

  let remainingRoamers = 0;
  const rawEncounters = safeProp(dungeon, 'encounters');
  if (isSafeArray(rawEncounters)) {
    const encLimit = safeBoundedLength(rawEncounters, MAX_TELEMETRY_NODES);
    for (let i = 0; i < encLimit; i += 1) {
      if (!safeHasIndex(rawEncounters, i)) continue;
      const enc = safeProp(rawEncounters, String(i));
      if (isSafeRecord(enc) && safeProp(enc, 'resolved') !== true) {
        remainingRoamers += 1;
      }
    }
  }

  let discoveredUnclaimedRelics = 0;
  const rawShrines = safeProp(dungeon, 'shrines');
  if (totalCells > 0 && isSafeArray(rawShrines)) {
    const shrineLimit = safeBoundedLength(rawShrines, MAX_TELEMETRY_NODES);
    for (let i = 0; i < shrineLimit; i += 1) {
      if (!safeHasIndex(rawShrines, i)) continue;
      const shrine = safeProp(rawShrines, String(i));
      if (
        isSafeRecord(shrine) &&
        safeProp(shrine, 'claimed') !== true &&
        isTileExploredAt(safeProp(shrine, 'pos'), width, height, explored, exploredLimit)
      ) {
        discoveredUnclaimedRelics += 1;
      }
    }
  }

  let discoveredUnclaimedSanctuaries = 0;
  const rawSanctuaries = safeProp(dungeon, 'sanctuaries');
  if (allowSanctuaries && totalCells > 0 && isSafeArray(rawSanctuaries)) {
    const sanctLimit = safeBoundedLength(rawSanctuaries, MAX_TELEMETRY_NODES);
    for (let i = 0; i < sanctLimit; i += 1) {
      if (!safeHasIndex(rawSanctuaries, i)) continue;
      const sanctuary = safeProp(rawSanctuaries, String(i));
      if (
        isSafeRecord(sanctuary) &&
        safeProp(sanctuary, 'used') !== true &&
        isTileExploredAt(safeProp(sanctuary, 'pos'), width, height, explored, exploredLimit)
      ) {
        discoveredUnclaimedSanctuaries += 1;
      }
    }
  }

  let discoveredUnopenedVaults = 0;
  const rawVaults = safeProp(dungeon, 'vaults');
  if (allowVaults && totalCells > 0 && isSafeArray(rawVaults)) {
    const vaultLimit = safeBoundedLength(rawVaults, MAX_TELEMETRY_NODES);
    for (let i = 0; i < vaultLimit; i += 1) {
      if (!safeHasIndex(rawVaults, i)) continue;
      const vault = safeProp(rawVaults, String(i));
      if (
        isSafeRecord(vault) &&
        safeProp(vault, 'opened') !== true &&
        isTileExploredAt(safeProp(vault, 'pos'), width, height, explored, exploredLimit)
      ) {
        discoveredUnopenedVaults += 1;
      }
    }
  }

  let discoveredActiveTraps = 0;
  const rawTraps = safeProp(dungeon, 'traps');
  if (allowTraps && totalCells > 0 && isSafeArray(rawTraps)) {
    const trapLimit = safeBoundedLength(rawTraps, MAX_TELEMETRY_NODES);
    for (let i = 0; i < trapLimit; i += 1) {
      if (!safeHasIndex(rawTraps, i)) continue;
      const trap = safeProp(rawTraps, String(i));
      if (
        isSafeRecord(trap) &&
        safeProp(trap, 'triggered') !== true &&
        safeProp(trap, 'disarmed') !== true &&
        safeProp(trap, 'visible') !== false &&
        isTileExploredAt(safeProp(trap, 'pos'), width, height, explored, exploredLimit)
      ) {
        discoveredActiveTraps += 1;
      }
    }
  }

  let altarUnspent = 0;
  const rawAltars = safeProp(dungeon, 'altars');
  if (allowAltars && totalCells > 0 && isSafeArray(rawAltars)) {
    const altarLimit = safeBoundedLength(rawAltars, MAX_TELEMETRY_NODES);
    for (let i = 0; i < altarLimit; i += 1) {
      if (!safeHasIndex(rawAltars, i)) continue;
      const altar = safeProp(rawAltars, String(i));
      if (isSafeRecord(altar) && safeProp(altar, 'used') !== true) {
        const altarIdx = readInBoundsTileIndex(safeProp(altar, 'pos'), width, height);
        if (
          altarIdx >= 0 &&
          (isIndexFlagTrue(explored, exploredLimit, altarIdx) ||
            isIndexFlagTrue(visible, visibleLimit, altarIdx))
        ) {
          altarUnspent += 1;
        }
      }
    }
  }

  const stairsIdx =
    totalCells > 0 ? readInBoundsTileIndex(safeProp(dungeon, 'stairsPos'), width, height) : -1;
  const stairsDiscovered =
    totalCells > 0 &&
    (stairsIdx >= 0 ? isIndexFlagTrue(explored, exploredLimit, stairsIdx) : exploredStairsTileFound);

  let stairsStatus: FloorStairsStatus;
  if (!stairsDiscovered) {
    stairsStatus = 'undiscovered';
  } else if (safeProp(dungeon, 'stairsUnlocked') !== true) {
    stairsStatus = 'locked_boss';
  } else {
    stairsStatus = 'unlocked';
  }

  return {
    exploredPct,
    remainingRoamers,
    discoveredUnclaimedRelics,
    discoveredUnclaimedSanctuaries,
    ...(discoveredUnopenedVaults > 0 ? { discoveredUnopenedVaults } : {}),
    ...(discoveredActiveTraps > 0 ? { discoveredActiveTraps } : {}),
    ...(altarUnspent > 0 ? { altarUnspent } : {}),
    stairsStatus,
    stairsLabel: FLOOR_STAIRS_LABELS[stairsStatus],
  };
}
