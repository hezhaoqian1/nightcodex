/**
 * ASCII visualization for dungeon floors in both full-map inspection mode and
 * fog-of-war gameplay mode.
 *
 * Legend:
 * - `@` player
 * - `E` unresolved common encounter
 * - `X` unresolved elite or boss encounter
 * - `!` unclaimed relic shrine
 * - `$` unopened treasure vault
 * - `>` stairs descending to the next floor
 * - `&` unused blood-pact altar
 * - `*` unresolved elite trial chamber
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
  ShrineNode,
  TrapNode,
  VaultNode,
} from './types';

export type AsciiRenderMode = 'fog' | 'full';

/**
 * Renders `floor` into a multi-line ASCII string with `floor.height` rows of
 * `floor.width` characters each.
 */
export function renderDungeonAscii(
  floor: DungeonFloor,
  mode: AsciiRenderMode = 'fog',
): string {
  const { width, height, tiles, playerPos, visible, explored } = floor;

  // Local lookup tables for O(1) per-cell rendering (not persisted in DungeonFloor).
  const encounterAt = new Array<EncounterNode | undefined>(width * height);
  for (const enc of floor.encounters) {
    if (
      !enc.resolved &&
      enc.pos.x >= 0 &&
      enc.pos.x < width &&
      enc.pos.y >= 0 &&
      enc.pos.y < height
    ) {
      encounterAt[enc.pos.y * width + enc.pos.x] = enc;
    }
  }

  const shrineAt = new Array<ShrineNode | undefined>(width * height);
  for (const shrine of floor.shrines) {
    if (
      !shrine.claimed &&
      shrine.pos.x >= 0 &&
      shrine.pos.x < width &&
      shrine.pos.y >= 0 &&
      shrine.pos.y < height
    ) {
      shrineAt[shrine.pos.y * width + shrine.pos.x] = shrine;
    }
  }

  const vaultAt = new Array<VaultNode | undefined>(width * height);
  if (floor.vaults !== undefined) {
    for (const vault of floor.vaults) {
      if (
        !vault.opened &&
        Number.isInteger(vault.pos.x) &&
        Number.isInteger(vault.pos.y) &&
        vault.pos.x >= 0 &&
        vault.pos.x < width &&
        vault.pos.y >= 0 &&
        vault.pos.y < height
      ) {
        vaultAt[vault.pos.y * width + vault.pos.x] = vault;
      }
    }
  }

  let altarAt: Array<AltarNode | undefined> | null = null;
  if (Array.isArray(floor.altars) && floor.altars.length > 0) {
    altarAt = new Array<AltarNode | undefined>(width * height);
    for (const altar of floor.altars) {
      if (
        altar !== undefined &&
        altar !== null &&
        !altar.used &&
        altar.pos !== undefined &&
        altar.pos !== null &&
        Number.isInteger(altar.pos.x) &&
        Number.isInteger(altar.pos.y) &&
        altar.pos.x >= 0 &&
        altar.pos.x < width &&
        altar.pos.y >= 0 &&
        altar.pos.y < height
      ) {
        altarAt[altar.pos.y * width + altar.pos.x] = altar;
      }
    }
  }

  let eliteTrialAt: Array<EliteTrialNode | undefined> | null = null;
  if (Array.isArray(floor.eliteTrials) && floor.eliteTrials.length > 0) {
    eliteTrialAt = new Array<EliteTrialNode | undefined>(width * height);
    for (const trial of floor.eliteTrials) {
      if (
        trial !== undefined &&
        trial !== null &&
        typeof trial === 'object' &&
        !Array.isArray(trial) &&
        typeof trial.id === 'string' &&
        trial.resolved === false &&
        trial.pos !== undefined &&
        trial.pos !== null &&
        typeof trial.pos === 'object' &&
        !Array.isArray(trial.pos) &&
        Number.isInteger(trial.pos.x) &&
        Number.isInteger(trial.pos.y) &&
        trial.pos.x >= 0 &&
        trial.pos.x < width &&
        trial.pos.y >= 0 &&
        trial.pos.y < height
      ) {
        eliteTrialAt[trial.pos.y * width + trial.pos.x] = trial;
      }
    }
  }

  let trapAt: Array<TrapNode | undefined> | null = null;
  if (floor.traps !== undefined && floor.traps.length > 0) {
    trapAt = new Array<TrapNode | undefined>(width * height);
    for (const trap of floor.traps) {
      if (
        !trap.triggered &&
        !trap.disarmed &&
        trap.visible &&
        Number.isInteger(trap.pos.x) &&
        Number.isInteger(trap.pos.y) &&
        trap.pos.x >= 0 &&
        trap.pos.x < width &&
        trap.pos.y >= 0 &&
        trap.pos.y < height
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
      const isVis = mode === 'full' || (visible[idx] ?? false);
      const isExp = mode === 'full' || (explored[idx] ?? false);

      if (!isVis && !isExp) {
        row += ' ';
        continue;
      }

      if (isVis) {
        if (x === playerPos.x && y === playerPos.y) {
          row += '@';
          continue;
        }
        const enc = encounterAt[idx];
        if (enc !== undefined) {
          row += enc.tier === 'common' ? 'E' : 'X';
          continue;
        }
        if (shrineAt[idx] !== undefined) {
          row += '!';
          continue;
        }
        if (vaultAt[idx] !== undefined) {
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
        if (trapAt !== null && trapAt[idx] !== undefined) {
          row += '^';
          continue;
        }
        if (tile === 'wall') {
          row += '#';
        } else if (tile === 'corridor') {
          row += ',';
        } else {
          row += '.';
        }
      } else {
        // Explored-but-not-currently-visible: static landmarks remain in memory,
        // living encounters remain hidden in fog.
        if (shrineAt[idx] !== undefined) {
          row += '!';
        } else if (vaultAt[idx] !== undefined) {
          row += '$';
        } else if (tile === 'stairs_down') {
          row += '>';
        } else if (altarAt !== null && altarAt[idx] !== undefined) {
          row += '&';
        } else if (eliteTrialAt !== null && eliteTrialAt[idx] !== undefined) {
          row += '*';
        } else if (trapAt !== null && trapAt[idx] !== undefined) {
          row += '^';
        } else if (tile === 'wall') {
          row += '+';
        } else {
          row += ':';
        }
      }
    }

    lines[y] = row;
  }

  return lines.join('\n');
}
