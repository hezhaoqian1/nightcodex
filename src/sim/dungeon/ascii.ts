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

import type { DungeonFloor, Point, TileKind } from './types';

export type AsciiRenderMode = 'fog' | 'full';

const MAX_ASCII_GRID_CELLS = 1_000_000;
const MAX_ASCII_COLLECTION_LEN = 65_536;

type SafeReadResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === undefined || value === null || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function safeIsArray(value: unknown): value is readonly unknown[] {
  if (value === undefined || value === null || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function tryReadProp(target: unknown, key: string): SafeReadResult {
  if (!isPlainObject(target)) {
    return { ok: false };
  }
  try {
    return { ok: true, value: target[key] };
  } catch {
    return { ok: false };
  }
}

function tryReadArrayLength(
  value: unknown,
  maxLength = MAX_ASCII_COLLECTION_LEN,
): number | null {
  if (!safeIsArray(value)) {
    return null;
  }
  const cap =
    Number.isInteger(maxLength) &&
    maxLength >= 0 &&
    maxLength <= MAX_ASCII_GRID_CELLS
      ? maxLength
      : MAX_ASCII_COLLECTION_LEN;
  try {
    const len: unknown = value.length;
    return typeof len === 'number' &&
      Number.isInteger(len) &&
      len >= 0 &&
      len <= cap
      ? len
      : null;
  } catch {
    return null;
  }
}

function tryReadArrayElement(
  arr: readonly unknown[],
  index: number,
): SafeReadResult {
  try {
    return { ok: true, value: arr[index] };
  } catch {
    return { ok: false };
  }
}

function snapshotInBoundsPoint(
  raw: unknown,
  width: number,
  height: number,
): Point | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  let x: unknown;
  let y: unknown;
  try {
    x = raw['x'];
    y = raw['y'];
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

function readSafeTileAtIndex(
  tiles: readonly unknown[],
  idx: number,
): TileKind {
  const elem = tryReadArrayElement(tiles, idx);
  if (!elem.ok) {
    return 'wall';
  }
  const raw = elem.value;
  return raw === 'floor' || raw === 'corridor' || raw === 'stairs_down'
    ? raw
    : 'wall';
}

function readSafeBooleanAtIndex(
  arr: readonly unknown[] | null,
  len: number,
  idx: number,
): boolean {
  if (arr === null || idx < 0 || idx >= len) {
    return false;
  }
  const elem = tryReadArrayElement(arr, idx);
  return elem.ok && elem.value === true;
}

function snapshotArrayProp(
  floor: DungeonFloor,
  key: string,
  maxLength = MAX_ASCII_COLLECTION_LEN,
): { readonly arr: readonly unknown[]; readonly len: number } | null {
  const read = tryReadProp(floor, key);
  if (!read.ok || !safeIsArray(read.value)) {
    return null;
  }
  const len = tryReadArrayLength(read.value, maxLength);
  if (len === null) {
    return null;
  }
  return { arr: read.value, len };
}

function indexActivePoiLayer(
  floor: DungeonFloor,
  key: string,
  flagKey: string,
  width: number,
  height: number,
  total: number,
): Uint8Array | null {
  let layer: Uint8Array | null = null;
  const snap = snapshotArrayProp(floor, key);
  if (snap === null || snap.len === 0) {
    return null;
  }
  for (let i = 0; i < snap.len; i++) {
    const elem = tryReadArrayElement(snap.arr, i);
    if (!elem.ok || !isPlainObject(elem.value)) {
      continue;
    }
    const idRead = tryReadProp(elem.value, 'id');
    if (!idRead.ok || typeof idRead.value !== 'string') {
      continue;
    }
    const flagRead = tryReadProp(elem.value, flagKey);
    if (!flagRead.ok || flagRead.value !== false) {
      continue;
    }
    const posRead = tryReadProp(elem.value, 'pos');
    const pos: Point | null = posRead.ok
      ? snapshotInBoundsPoint(posRead.value, width, height)
      : null;
    if (pos === null) {
      continue;
    }
    if (layer === null) {
      layer = new Uint8Array(total);
    }
    layer[pos.y * width + pos.x] = 1;
  }
  return layer;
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

  const widthRead = tryReadProp(floor, 'width');
  const heightRead = tryReadProp(floor, 'height');
  if (!widthRead.ok || !heightRead.ok) {
    return '';
  }

  const rawWidth = widthRead.value;
  const rawHeight = heightRead.value;
  if (
    typeof rawWidth !== 'number' ||
    typeof rawHeight !== 'number' ||
    !Number.isInteger(rawWidth) ||
    !Number.isInteger(rawHeight) ||
    rawWidth <= 0 ||
    rawHeight <= 0
  ) {
    return '';
  }

  const total = rawWidth * rawHeight;
  if (!Number.isSafeInteger(total) || total > MAX_ASCII_GRID_CELLS) {
    return '';
  }

  const tilesRead = tryReadProp(floor, 'tiles');
  if (!tilesRead.ok || !safeIsArray(tilesRead.value)) {
    return '';
  }
  const rawTiles = tilesRead.value;
  const tilesLen = tryReadArrayLength(rawTiles, MAX_ASCII_GRID_CELLS);
  if (tilesLen === null || tilesLen !== total) {
    return '';
  }
  const width: number = rawWidth;
  const height: number = rawHeight;

  const visibleSnap =
    mode === 'full'
      ? null
      : snapshotArrayProp(floor, 'visible', MAX_ASCII_GRID_CELLS);
  const exploredSnap =
    mode === 'full'
      ? null
      : snapshotArrayProp(floor, 'explored', MAX_ASCII_GRID_CELLS);
  const visible = visibleSnap !== null ? visibleSnap.arr : null;
  const visibleLen = visibleSnap !== null ? visibleSnap.len : 0;
  const explored = exploredSnap !== null ? exploredSnap.arr : null;
  const exploredLen = exploredSnap !== null ? exploredSnap.len : 0;

  const playerPosRead = tryReadProp(floor, 'playerPos');
  const playerPos = playerPosRead.ok
    ? snapshotInBoundsPoint(playerPosRead.value, width, height)
    : null;
  const playerX = playerPos !== null ? playerPos.x : -1;
  const playerY = playerPos !== null ? playerPos.y : -1;

  // Local lookup tables for O(1) per-cell rendering (not persisted in DungeonFloor).
  // encounterAt encodes 0 = none, 1 = common ('E'), 2 = elite/boss/other ('X').
  let encounterAt: Uint8Array | null = null;
  const encountersSnap = snapshotArrayProp(floor, 'encounters');
  if (encountersSnap !== null && encountersSnap.len > 0) {
    for (let i = 0; i < encountersSnap.len; i++) {
      const elem = tryReadArrayElement(encountersSnap.arr, i);
      if (!elem.ok || !isPlainObject(elem.value)) {
        continue;
      }
      const idRead = tryReadProp(elem.value, 'id');
      if (!idRead.ok || typeof idRead.value !== 'string') {
        continue;
      }
      const resolvedRead = tryReadProp(elem.value, 'resolved');
      if (!resolvedRead.ok || resolvedRead.value !== false) {
        continue;
      }
      const posRead = tryReadProp(elem.value, 'pos');
      const pos = posRead.ok
        ? snapshotInBoundsPoint(posRead.value, width, height)
        : null;
      if (pos === null) {
        continue;
      }
      const tierRead = tryReadProp(elem.value, 'tier');
      if (!tierRead.ok) {
        continue;
      }
      const cellIdx = pos.y * width + pos.x;
      if (encounterAt === null) {
        encounterAt = new Uint8Array(total);
      }
      if (encounterAt[cellIdx] === 0) {
        encounterAt[cellIdx] = tierRead.value === 'common' ? 1 : 2;
      }
    }
  }

  const shrineAt = indexActivePoiLayer(
    floor,
    'shrines',
    'claimed',
    width,
    height,
    total,
  );
  const sanctuaryAt = indexActivePoiLayer(
    floor,
    'sanctuaries',
    'used',
    width,
    height,
    total,
  );
  const vaultAt = indexActivePoiLayer(
    floor,
    'vaults',
    'opened',
    width,
    height,
    total,
  );
  const altarAt = indexActivePoiLayer(
    floor,
    'altars',
    'used',
    width,
    height,
    total,
  );
  const eliteTrialAt = indexActivePoiLayer(
    floor,
    'eliteTrials',
    'resolved',
    width,
    height,
    total,
  );

  let secretRoomAt: Uint8Array | null = null;
  const secretRoomsSnap = snapshotArrayProp(floor, 'secretRooms');
  if (secretRoomsSnap !== null && secretRoomsSnap.len > 0) {
    for (let i = 0; i < secretRoomsSnap.len; i++) {
      const elem = tryReadArrayElement(secretRoomsSnap.arr, i);
      if (!elem.ok || !isPlainObject(elem.value)) {
        continue;
      }
      const idRead = tryReadProp(elem.value, 'id');
      if (!idRead.ok || typeof idRead.value !== 'string') {
        continue;
      }
      const claimedRead = tryReadProp(elem.value, 'claimed');
      if (!claimedRead.ok || claimedRead.value !== false) {
        continue;
      }
      const revealedRead = tryReadProp(elem.value, 'revealed');
      if (!revealedRead.ok) {
        continue;
      }
      if (revealedRead.value === false) {
        const cwRead = tryReadProp(elem.value, 'crackedWallPos');
        const cwPos = cwRead.ok
          ? snapshotInBoundsPoint(cwRead.value, width, height)
          : null;
        if (cwPos !== null) {
          if (secretRoomAt === null) {
            secretRoomAt = new Uint8Array(total);
          }
          secretRoomAt[cwPos.y * width + cwPos.x] = 1;
        }
      } else if (revealedRead.value === true) {
        const posRead = tryReadProp(elem.value, 'pos');
        const pos = posRead.ok
          ? snapshotInBoundsPoint(posRead.value, width, height)
          : null;
        if (pos !== null) {
          if (secretRoomAt === null) {
            secretRoomAt = new Uint8Array(total);
          }
          secretRoomAt[pos.y * width + pos.x] = 1;
        }
      }
    }
  }

  let trapAt: Uint8Array | null = null;
  const trapsSnap = snapshotArrayProp(floor, 'traps');
  if (trapsSnap !== null && trapsSnap.len > 0) {
    for (let i = 0; i < trapsSnap.len; i++) {
      const elem = tryReadArrayElement(trapsSnap.arr, i);
      if (!elem.ok || !isPlainObject(elem.value)) {
        continue;
      }
      const idRead = tryReadProp(elem.value, 'id');
      if (!idRead.ok || typeof idRead.value !== 'string') {
        continue;
      }
      const triggeredRead = tryReadProp(elem.value, 'triggered');
      if (!triggeredRead.ok || triggeredRead.value !== false) {
        continue;
      }
      const disarmedRead = tryReadProp(elem.value, 'disarmed');
      if (!disarmedRead.ok || disarmedRead.value !== false) {
        continue;
      }
      const visibleRead = tryReadProp(elem.value, 'visible');
      if (!visibleRead.ok || visibleRead.value !== true) {
        continue;
      }
      const posRead = tryReadProp(elem.value, 'pos');
      const pos = posRead.ok
        ? snapshotInBoundsPoint(posRead.value, width, height)
        : null;
      if (pos === null) {
        continue;
      }
      if (trapAt === null) {
        trapAt = new Uint8Array(total);
      }
      trapAt[pos.y * width + pos.x] = 1;
    }
  }

  const lines: string[] = new Array<string>(height);

  for (let y = 0; y < height; y++) {
    let row = '';
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x;
      const tile = readSafeTileAtIndex(rawTiles, idx);
      const isVis =
        mode === 'full' || readSafeBooleanAtIndex(visible, visibleLen, idx);
      const isExp =
        mode === 'full' || readSafeBooleanAtIndex(explored, exploredLen, idx);

      if (!isVis && !isExp) {
        row += ' ';
        continue;
      }

      if (isVis) {
        if (x === playerX && y === playerY) {
          row += '@';
          continue;
        }
        const encMark = encounterAt !== null ? (encounterAt[idx] ?? 0) : 0;
        if (encMark !== 0) {
          row += encMark === 1 ? 'E' : 'X';
          continue;
        }
        if (shrineAt !== null && shrineAt[idx] === 1) {
          row += '!';
          continue;
        }
        if (sanctuaryAt !== null && sanctuaryAt[idx] === 1) {
          row += 'H';
          continue;
        }
        if (vaultAt !== null && vaultAt[idx] === 1) {
          row += '$';
          continue;
        }
        if (tile === 'stairs_down') {
          row += '>';
          continue;
        }
        if (altarAt !== null && altarAt[idx] === 1) {
          row += '&';
          continue;
        }
        if (eliteTrialAt !== null && eliteTrialAt[idx] === 1) {
          row += '*';
          continue;
        }
        if (secretRoomAt !== null && secretRoomAt[idx] === 1) {
          row += '?';
          continue;
        }
        if (trapAt !== null && trapAt[idx] === 1) {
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
        if (shrineAt !== null && shrineAt[idx] === 1) {
          row += '!';
        } else if (sanctuaryAt !== null && sanctuaryAt[idx] === 1) {
          row += 'H';
        } else if (vaultAt !== null && vaultAt[idx] === 1) {
          row += '$';
        } else if (tile === 'stairs_down') {
          row += '>';
        } else if (altarAt !== null && altarAt[idx] === 1) {
          row += '&';
        } else if (eliteTrialAt !== null && eliteTrialAt[idx] === 1) {
          row += '*';
        } else if (secretRoomAt !== null && secretRoomAt[idx] === 1) {
          row += '?';
        } else if (trapAt !== null && trapAt[idx] === 1) {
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
