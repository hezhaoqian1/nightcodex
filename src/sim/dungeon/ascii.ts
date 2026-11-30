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
 * - `#` visible wall
 * - `.` visible room floor
 * - `,` visible stone corridor
 * - `:` explored-but-not-currently-visible floor or corridor ('fog' mode)
 * - `+` explored-but-not-currently-visible wall ('fog' mode)
 * - ` ` unexplored tile ('fog' mode)
 */

import type { DungeonFloor, EncounterNode, ShrineNode, VaultNode } from './types';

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
