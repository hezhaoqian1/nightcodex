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

function isWalkableTile(tile: unknown): boolean {
  return tile === 'floor' || tile === 'corridor' || tile === 'stairs_down';
}

function isInBoundsPoint(
  pos: Point | null | undefined,
  width: number,
  height: number,
): pos is Point {
  if (!pos || !Number.isInteger(pos.x) || !Number.isInteger(pos.y)) {
    return false;
  }
  return pos.x >= 0 && pos.x < width && pos.y >= 0 && pos.y < height;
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
  return explored[idx] === true;
}

export function computeFloorTelemetry(
  dungeon: DungeonFloor | null | undefined,
  modes?: FloorTelemetryModeFlags,
): FloorTelemetryView {
  if (!dungeon) {
    return {
      exploredPct: 0,
      remainingRoamers: 0,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: FLOOR_STAIRS_LABELS.undiscovered,
    };
  }

  const allowSanctuaries = modes === undefined || modes.sanctuaryMode === true;
  const allowVaults = modes === undefined || modes.vaultMode === true;
  const allowTraps = modes === undefined || modes.trapMode === true;
  const allowAltars = modes === undefined || modes.altarMode === true;

  const width =
    typeof dungeon.width === 'number' && Number.isFinite(dungeon.width) && dungeon.width > 0
      ? Math.floor(dungeon.width)
      : 0;
  const height =
    typeof dungeon.height === 'number' && Number.isFinite(dungeon.height) && dungeon.height > 0
      ? Math.floor(dungeon.height)
      : 0;
  const totalCells = width * height;

  const tiles = Array.isArray(dungeon.tiles) ? dungeon.tiles : [];
  const visible = Array.isArray(dungeon.visible) ? dungeon.visible : [];
  const explored = Array.isArray(dungeon.explored) ? dungeon.explored : [];
  const scanCells = Math.min(totalCells, tiles.length);

  let totalWalkable = 0;
  let exploredWalkable = 0;
  let exploredStairsTileFound = false;

  for (let i = 0; i < scanCells; i += 1) {
    const tile = tiles[i];
    if (!isWalkableTile(tile)) {
      continue;
    }
    totalWalkable += 1;
    if (explored[i] === true) {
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
  if (Array.isArray(dungeon.encounters)) {
    for (let i = 0; i < dungeon.encounters.length; i += 1) {
      const enc = dungeon.encounters[i];
      if (enc !== undefined && enc !== null && enc.resolved !== true) {
        remainingRoamers += 1;
      }
    }
  }

  let discoveredUnclaimedRelics = 0;
  if (totalCells > 0 && Array.isArray(dungeon.shrines)) {
    for (let i = 0; i < dungeon.shrines.length; i += 1) {
      const shrine = dungeon.shrines[i];
      if (
        shrine !== undefined &&
        shrine !== null &&
        shrine.claimed !== true &&
        isTileExploredAt(shrine.pos, width, height, explored)
      ) {
        discoveredUnclaimedRelics += 1;
      }
    }
  }

  let discoveredUnclaimedSanctuaries = 0;
  if (allowSanctuaries && totalCells > 0 && Array.isArray(dungeon.sanctuaries)) {
    for (let i = 0; i < dungeon.sanctuaries.length; i += 1) {
      const sanctuary = dungeon.sanctuaries[i];
      if (
        typeof sanctuary === 'object' &&
        sanctuary !== null &&
        sanctuary.used !== true &&
        isTileExploredAt(sanctuary.pos, width, height, explored)
      ) {
        discoveredUnclaimedSanctuaries += 1;
      }
    }
  }

  let discoveredUnopenedVaults = 0;
  if (allowVaults && totalCells > 0 && Array.isArray(dungeon.vaults)) {
    for (let i = 0; i < dungeon.vaults.length; i += 1) {
      const vault = dungeon.vaults[i];
      if (
        typeof vault === 'object' &&
        vault !== null &&
        vault.opened !== true &&
        isTileExploredAt(vault.pos, width, height, explored)
      ) {
        discoveredUnopenedVaults += 1;
      }
    }
  }

  let discoveredActiveTraps = 0;
  if (allowTraps && totalCells > 0 && Array.isArray(dungeon.traps)) {
    for (let i = 0; i < dungeon.traps.length; i += 1) {
      const trap = dungeon.traps[i];
      if (
        typeof trap === 'object' &&
        trap !== null &&
        trap.triggered !== true &&
        trap.disarmed !== true &&
        trap.visible !== false &&
        isTileExploredAt(trap.pos, width, height, explored)
      ) {
        discoveredActiveTraps += 1;
      }
    }
  }

  let altarUnspent = 0;
  if (allowAltars && totalCells > 0 && Array.isArray(dungeon.altars)) {
    for (let i = 0; i < dungeon.altars.length; i += 1) {
      const altar = dungeon.altars[i];
      if (
        typeof altar === 'object' &&
        altar !== null &&
        altar.used !== true &&
        (isTileExploredAt(altar.pos, width, height, explored) ||
          isTileExploredAt(altar.pos, width, height, visible))
      ) {
        altarUnspent += 1;
      }
    }
  }

  const stairsDiscovered =
    totalCells > 0 &&
    (isInBoundsPoint(dungeon.stairsPos, width, height)
      ? isTileExploredAt(dungeon.stairsPos, width, height, explored)
      : exploredStairsTileFound);

  let stairsStatus: FloorStairsStatus;
  if (!stairsDiscovered) {
    stairsStatus = 'undiscovered';
  } else if (dungeon.stairsUnlocked !== true) {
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
