/**
 * ASCII visualization for dungeon floors in both full-map inspection mode and
 * fog-of-war gameplay mode.
 *
 * Legend:
 * - `@` player
 * - `E` unresolved common encounter
 * - `X` unresolved elite or boss encounter
 * - `!` unclaimed relic shrine
 * - `H` unused rest sanctuary
 * - `$` unopened treasure vault
 * - `>` stairs descending to the next floor
 * - `&` unused blood-pact altar
 * - `*` unresolved elite trial chamber
 * - `?` unrevealed secret cracked wall or revealed unclaimed secret room
 * - `^` active visible corridor trap
 * - `#` visible wall
 * - `.` visible room floor
 * - `,` visible stone corridor
 * - `:` explored-but-not-currently-visible floor or corridor ('fog' mode)
 * - `+` explored-but-not-currently-visible wall ('fog' mode)
 * - ` ` unexplored tile ('fog' mode)
 */

import type {
  AltarNode,
  DungeonFloor,
  EliteTrialNode,
  EncounterNode,
  Point,
  SanctuaryNode,
  SecretRoomNode,
  ShrineNode,
  TrapNode,
  VaultNode,
} from './types';

export type AsciiRenderMode = 'fog' | 'full';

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

/**
 * Renders `floor` into a multi-line ASCII string with `floor.height` rows of
 * `floor.width` characters each.
 */
export function renderDungeonAscii(
  floor: DungeonFloor,
  mode: AsciiRenderMode = 'fog',
): string {
  if (!isPlainObject(floor)) {
    return '';
  }

  const width = floor.width;
  const height = floor.height;
  const tiles = floor.tiles;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !Array.isArray(tiles) ||
    tiles.length !== width * height
  ) {
    return '';
  }

  const total = width * height;
  const visible = Array.isArray(floor.visible) ? floor.visible : null;
  const explored = Array.isArray(floor.explored) ? floor.explored : null;
  const hasPlayerPos = isIntegerPointInBounds(floor.playerPos, width, height);
  const playerX = hasPlayerPos ? floor.playerPos.x : -1;
  const playerY = hasPlayerPos ? floor.playerPos.y : -1;

  // Local lookup tables for O(1) per-cell rendering (not persisted in DungeonFloor).
  let encounterAt: Array<EncounterNode | undefined> | null = null;
  if (Array.isArray(floor.encounters) && floor.encounters.length > 0) {
    encounterAt = new Array<EncounterNode | undefined>(total);
    for (const enc of floor.encounters) {
      if (
        isPlainObject(enc) &&
        typeof enc.id === 'string' &&
        enc.resolved === false &&
        isIntegerPointInBounds(enc.pos, width, height)
      ) {
        const cellIdx = enc.pos.y * width + enc.pos.x;
        if (encounterAt[cellIdx] === undefined) {
          encounterAt[cellIdx] = enc;
        }
      }
    }
  }

  let shrineAt: Array<ShrineNode | undefined> | null = null;
  if (Array.isArray(floor.shrines) && floor.shrines.length > 0) {
    shrineAt = new Array<ShrineNode | undefined>(total);
    for (const shrine of floor.shrines) {
      if (
        isPlainObject(shrine) &&
        typeof shrine.id === 'string' &&
        shrine.claimed === false &&
        isIntegerPointInBounds(shrine.pos, width, height)
      ) {
        shrineAt[shrine.pos.y * width + shrine.pos.x] = shrine;
      }
    }
  }

  let sanctuaryAt: Array<SanctuaryNode | undefined> | null = null;
  if (Array.isArray(floor.sanctuaries) && floor.sanctuaries.length > 0) {
    sanctuaryAt = new Array<SanctuaryNode | undefined>(total);
    for (const sanctuary of floor.sanctuaries) {
      if (
        isPlainObject(sanctuary) &&
        typeof sanctuary.id === 'string' &&
        sanctuary.used === false &&
        isIntegerPointInBounds(sanctuary.pos, width, height)
      ) {
        sanctuaryAt[sanctuary.pos.y * width + sanctuary.pos.x] = sanctuary;
      }
    }
  }

  let vaultAt: Array<VaultNode | undefined> | null = null;
  if (Array.isArray(floor.vaults) && floor.vaults.length > 0) {
    vaultAt = new Array<VaultNode | undefined>(total);
    for (const vault of floor.vaults) {
      if (
        isPlainObject(vault) &&
        typeof vault.id === 'string' &&
        vault.opened === false &&
        isIntegerPointInBounds(vault.pos, width, height)
      ) {
        vaultAt[vault.pos.y * width + vault.pos.x] = vault;
      }
    }
  }

  let altarAt: Array<AltarNode | undefined> | null = null;
  if (Array.isArray(floor.altars) && floor.altars.length > 0) {
    altarAt = new Array<AltarNode | undefined>(total);
    for (const altar of floor.altars) {
      if (
        isPlainObject(altar) &&
        typeof altar.id === 'string' &&
        altar.used === false &&
        isIntegerPointInBounds(altar.pos, width, height)
      ) {
        altarAt[altar.pos.y * width + altar.pos.x] = altar;
      }
    }
  }

  let eliteTrialAt: Array<EliteTrialNode | undefined> | null = null;
  if (Array.isArray(floor.eliteTrials) && floor.eliteTrials.length > 0) {
    eliteTrialAt = new Array<EliteTrialNode | undefined>(total);
    for (const trial of floor.eliteTrials) {
      if (
        isPlainObject(trial) &&
        typeof trial.id === 'string' &&
        trial.resolved === false &&
        isIntegerPointInBounds(trial.pos, width, height)
      ) {
        eliteTrialAt[trial.pos.y * width + trial.pos.x] = trial;
      }
    }
  }

  let secretRoomAt: Array<SecretRoomNode | undefined> | null = null;
  if (Array.isArray(floor.secretRooms) && floor.secretRooms.length > 0) {
    secretRoomAt = new Array<SecretRoomNode | undefined>(total);
    for (const secretRoom of floor.secretRooms) {
      if (
        !isPlainObject(secretRoom) ||
        typeof secretRoom.id !== 'string' ||
        secretRoom.claimed !== false
      ) {
        continue;
      }
      if (
        secretRoom.revealed === false &&
        isIntegerPointInBounds(secretRoom.crackedWallPos, width, height)
      ) {
        secretRoomAt[
          secretRoom.crackedWallPos.y * width + secretRoom.crackedWallPos.x
        ] = secretRoom;
      } else if (
        secretRoom.revealed === true &&
        isIntegerPointInBounds(secretRoom.pos, width, height)
      ) {
        secretRoomAt[secretRoom.pos.y * width + secretRoom.pos.x] = secretRoom;
      }
    }
  }

  let trapAt: Array<TrapNode | undefined> | null = null;
  if (Array.isArray(floor.traps) && floor.traps.length > 0) {
    trapAt = new Array<TrapNode | undefined>(total);
    for (const trap of floor.traps) {
      if (
        isPlainObject(trap) &&
        typeof trap.id === 'string' &&
        trap.triggered === false &&
        trap.disarmed === false &&
        trap.visible === true &&
        isIntegerPointInBounds(trap.pos, width, height)
      ) {
        trapAt[trap.pos.y * width + trap.pos.x] = trap;
      }
    }
  }

  const lines: string[] = new Array<string>(height);

  for (let y = 0; y < height; y++) {
    let row = '';
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x;
      const tile = tiles[idx] ?? 'wall';
      const isVis = mode === 'full' || (visible !== null && visible[idx] === true);
      const isExp = mode === 'full' || (explored !== null && explored[idx] === true);

      if (!isVis && !isExp) {
        row += ' ';
        continue;
      }

      if (isVis) {
        if (x === playerX && y === playerY) {
          row += '@';
          continue;
        }
        const enc = encounterAt !== null ? encounterAt[idx] : undefined;
        if (enc !== undefined) {
          row += enc.tier === 'common' ? 'E' : 'X';
          continue;
        }
        if (shrineAt !== null && shrineAt[idx] !== undefined) {
          row += '!';
          continue;
        }
        if (sanctuaryAt !== null && sanctuaryAt[idx] !== undefined) {
          row += 'H';
          continue;
        }
        if (vaultAt !== null && vaultAt[idx] !== undefined) {
          row += '$';
          continue;
        }
        if (tile === 'stairs_down') {
          row += '>';
          continue;
        }
        if (altarAt !== null && altarAt[idx] !== undefined) {
          row += '&';
          continue;
        }
        if (eliteTrialAt !== null && eliteTrialAt[idx] !== undefined) {
          row += '*';
          continue;
        }
        if (secretRoomAt !== null && secretRoomAt[idx] !== undefined) {
          row += '?';
          continue;
        }
        if (trapAt !== null && trapAt[idx] !== undefined) {
          row += '^';
          continue;
        }
        if (tile === 'floor') {
          row += '.';
        } else if (tile === 'corridor') {
          row += ',';
        } else {
          row += '#';
        }
      } else {
        // Explored-but-not-currently-visible: static landmarks remain in memory,
        // living encounters remain hidden in fog.
        if (shrineAt !== null && shrineAt[idx] !== undefined) {
          row += '!';
        } else if (sanctuaryAt !== null && sanctuaryAt[idx] !== undefined) {
          row += 'H';
        } else if (vaultAt !== null && vaultAt[idx] !== undefined) {
          row += '$';
        } else if (tile === 'stairs_down') {
          row += '>';
        } else if (altarAt !== null && altarAt[idx] !== undefined) {
          row += '&';
        } else if (eliteTrialAt !== null && eliteTrialAt[idx] !== undefined) {
          row += '*';
        } else if (secretRoomAt !== null && secretRoomAt[idx] !== undefined) {
          row += '?';
        } else if (trapAt !== null && trapAt[idx] !== undefined) {
          row += '^';
        } else if (tile === 'floor' || tile === 'corridor') {
          row += ':';
        } else {
          row += '+';
        }
      }
    }

    lines[y] = row;
  }

  return lines.join('\n');
}
