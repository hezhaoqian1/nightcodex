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

import type { DungeonFloor, Point } from '../sim/index';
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
const MAX_TELEMETRY_CELLS = 16_384;
const MAX_TELEMETRY_NODES = 1024;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getOwnProp(rec: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
}

function isWalkableTile(tile: unknown): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function isInBoundsPoint(
  pos: Point | null | undefined,
  width: number,
  height: number,
): pos is Point {
  if (!isPlainRecord(pos)) {
    return false;
  }
  const x = getOwnProp(pos, 'x');
  const y = getOwnProp(pos, 'y');
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isInteger(x) || !Number.isInteger(y)) {
    return false;
  }
  return x >= 0 && x < width && y >= 0 && y < height;
}

function isTileExploredAt(
  pos: Point | null | undefined,
  width: number,
  height: number,
  explored: readonly boolean[],
): boolean {
  if (!isInBoundsPoint(pos, width, height)) {
    return false;
  }
  const idx = pos.y * width + pos.x;
  return (
    idx >= 0 &&
    idx < explored.length &&
    Object.prototype.hasOwnProperty.call(explored, idx) &&
    explored[idx] === true
  );
}

export function computeFloorTelemetry(
  dungeon: DungeonFloor | null | undefined,
  modes?: FloorTelemetryModeFlags,
): FloorTelemetryView {
  if (!isPlainRecord(dungeon)) {
    return {
      exploredPct: 0,
      remainingRoamers: 0,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: FLOOR_STAIRS_LABELS.undiscovered,
    };
  }

  const dungeonRec = dungeon as unknown as Record<string, unknown>;
  const safeModes = isPlainRecord(modes) ? (modes as unknown as Record<string, unknown>) : null;
  const allowSanctuaries = safeModes === null || getOwnProp(safeModes, 'sanctuaryMode') === true;
  const allowVaults = safeModes === null || getOwnProp(safeModes, 'vaultMode') === true;
  const allowTraps = safeModes === null || getOwnProp(safeModes, 'trapMode') === true;
  const allowAltars = safeModes === null || getOwnProp(safeModes, 'altarMode') === true;

  const rawWidth = getOwnProp(dungeonRec, 'width');
  const rawHeight = getOwnProp(dungeonRec, 'height');
  const width =
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0
      ? Math.min(MAX_TELEMETRY_DIM, Math.floor(rawWidth))
      : 0;
  const height =
    typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0
      ? Math.min(MAX_TELEMETRY_DIM, Math.floor(rawHeight))
      : 0;
  const totalCells = Math.min(width * height, MAX_TELEMETRY_CELLS);

  const rawTiles = getOwnProp(dungeonRec, 'tiles');
  const rawVisible = getOwnProp(dungeonRec, 'visible');
  const rawExplored = getOwnProp(dungeonRec, 'explored');
  const tiles = Array.isArray(rawTiles) ? rawTiles : [];
  const visible = Array.isArray(rawVisible) ? rawVisible : [];
  const explored = Array.isArray(rawExplored) ? rawExplored : [];
  const scanCells = Math.min(totalCells, tiles.length);

  let totalWalkable = 0;
  let exploredWalkable = 0;
  let exploredStairsTileFound = false;

  for (let i = 0; i < scanCells; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(tiles, i)) {
      continue;
    }
    const tile = tiles[i];
    if (!isWalkableTile(tile)) {
      continue;
    }
    totalWalkable += 1;
    if (
      i < explored.length &&
      Object.prototype.hasOwnProperty.call(explored, i) &&
      explored[i] === true
    ) {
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
  const rawEncounters = getOwnProp(dungeonRec, 'encounters');
  if (Array.isArray(rawEncounters)) {
    const limit = Math.min(rawEncounters.length, MAX_TELEMETRY_NODES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawEncounters, i)) {
        continue;
      }
      const enc = rawEncounters[i];
      if (isPlainRecord(enc) && getOwnProp(enc, 'resolved') !== true) {
        remainingRoamers += 1;
      }
    }
  }

  let discoveredUnclaimedRelics = 0;
  const rawShrines = getOwnProp(dungeonRec, 'shrines');
  if (totalCells > 0 && Array.isArray(rawShrines)) {
    const limit = Math.min(rawShrines.length, MAX_TELEMETRY_NODES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawShrines, i)) {
        continue;
      }
      const shrine = rawShrines[i];
      if (
        isPlainRecord(shrine) &&
        getOwnProp(shrine, 'claimed') !== true &&
        isTileExploredAt(getOwnProp(shrine, 'pos') as Point | null | undefined, width, height, explored)
      ) {
        discoveredUnclaimedRelics += 1;
      }
    }
  }

  let discoveredUnclaimedSanctuaries = 0;
  const rawSanctuaries = getOwnProp(dungeonRec, 'sanctuaries');
  if (allowSanctuaries && totalCells > 0 && Array.isArray(rawSanctuaries)) {
    const limit = Math.min(rawSanctuaries.length, MAX_TELEMETRY_NODES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawSanctuaries, i)) {
        continue;
      }
      const sanctuary = rawSanctuaries[i];
      if (
        isPlainRecord(sanctuary) &&
        getOwnProp(sanctuary, 'used') !== true &&
        isTileExploredAt(getOwnProp(sanctuary, 'pos') as Point | null | undefined, width, height, explored)
      ) {
        discoveredUnclaimedSanctuaries += 1;
      }
    }
  }

  let discoveredUnopenedVaults = 0;
  const rawVaults = getOwnProp(dungeonRec, 'vaults');
  if (allowVaults && totalCells > 0 && Array.isArray(rawVaults)) {
    const limit = Math.min(rawVaults.length, MAX_TELEMETRY_NODES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawVaults, i)) {
        continue;
      }
      const vault = rawVaults[i];
      if (
        isPlainRecord(vault) &&
        getOwnProp(vault, 'opened') !== true &&
        isTileExploredAt(getOwnProp(vault, 'pos') as Point | null | undefined, width, height, explored)
      ) {
        discoveredUnopenedVaults += 1;
      }
    }
  }

  let discoveredActiveTraps = 0;
  const rawTraps = getOwnProp(dungeonRec, 'traps');
  if (allowTraps && totalCells > 0 && Array.isArray(rawTraps)) {
    const limit = Math.min(rawTraps.length, MAX_TELEMETRY_NODES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawTraps, i)) {
        continue;
      }
      const trap = rawTraps[i];
      if (
        isPlainRecord(trap) &&
        getOwnProp(trap, 'triggered') !== true &&
        getOwnProp(trap, 'disarmed') !== true &&
        getOwnProp(trap, 'visible') !== false &&
        isTileExploredAt(getOwnProp(trap, 'pos') as Point | null | undefined, width, height, explored)
      ) {
        discoveredActiveTraps += 1;
      }
    }
  }

  let altarUnspent = 0;
  const rawAltars = getOwnProp(dungeonRec, 'altars');
  if (allowAltars && totalCells > 0 && Array.isArray(rawAltars)) {
    const limit = Math.min(rawAltars.length, MAX_TELEMETRY_NODES);
    for (let i = 0; i < limit; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(rawAltars, i)) {
        continue;
      }
      const altar = rawAltars[i];
      const pos = isPlainRecord(altar) ? (getOwnProp(altar, 'pos') as Point | null | undefined) : undefined;
      if (
        isPlainRecord(altar) &&
        getOwnProp(altar, 'used') !== true &&
        (isTileExploredAt(pos, width, height, explored) ||
          isTileExploredAt(pos, width, height, visible))
      ) {
        altarUnspent += 1;
      }
    }
  }

  const rawStairsPos = getOwnProp(dungeonRec, 'stairsPos') as Point | null | undefined;
  const stairsDiscovered =
    totalCells > 0 &&
    (isInBoundsPoint(rawStairsPos, width, height)
      ? isTileExploredAt(rawStairsPos, width, height, explored)
      : exploredStairsTileFound);

  let stairsStatus: FloorStairsStatus;
  if (!stairsDiscovered) {
    stairsStatus = 'undiscovered';
  } else if (getOwnProp(dungeonRec, 'stairsUnlocked') !== true) {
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
