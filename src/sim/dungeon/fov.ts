/**
 * Symmetric shadowcasting field-of-view (Albert Ford's bevelled-wall formulation)
 * implemented with exact rational slopes so visibility between walkable tiles
 * is mathematically symmetric with zero floating-point drift.
 */

import type { DungeonFloor, Point, TileKind } from './types';

interface Fraction {
  readonly num: number;
  readonly den: number;
}

interface ScanRow {
  readonly depth: number;
  readonly startSlope: Fraction;
  readonly endSlope: Fraction;
}

const NEG_ONE: Fraction = { num: -1, den: 1 };
const POS_ONE: Fraction = { num: 1, den: 1 };
const MAX_FOV_GRID_CELLS = 1_000_000;

function floorDiv(a: number, b: number): number {
  if (a >= 0) {
    return Math.trunc(a / b);
  }
  return -Math.trunc((-a + b - 1) / b);
}

function ceilDiv(a: number, b: number): number {
  if (a >= 0) {
    return Math.trunc((a + b - 1) / b);
  }
  const q = Math.trunc(-a / b);
  return q === 0 ? 0 : -q;
}

function roundTiesUp(depth: number, slope: Fraction): number {
  return floorDiv(2 * depth * slope.num + slope.den, 2 * slope.den);
}

function roundTiesDown(depth: number, slope: Fraction): number {
  return ceilDiv(2 * depth * slope.num - slope.den, 2 * slope.den);
}

function tileSlope(depth: number, col: number): Fraction {
  return { num: 2 * col - 1, den: 2 * depth };
}

function isSymmetric(
  depth: number,
  col: number,
  startSlope: Fraction,
  endSlope: Fraction,
): boolean {
  return (
    col * startSlope.den >= depth * startSlope.num &&
    col * endSlope.den <= depth * endSlope.num
  );
}

type Quadrant = 0 | 1 | 2 | 3;

function transformQuadrant(
  ox: number,
  oy: number,
  quadrant: Quadrant,
  depth: number,
  col: number,
): Point {
  switch (quadrant) {
    case 0: // North
      return { x: ox + col, y: oy - depth };
    case 1: // South
      return { x: ox + col, y: oy + depth };
    case 2: // East
      return { x: ox + depth, y: oy + col };
    case 3: // West
      return { x: ox - depth, y: oy + col };
  }
}

function isOpaqueAtCached(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  opacityCache: Uint8Array,
  x: number,
  y: number,
): boolean {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    x >= width ||
    y < 0 ||
    y >= height
  ) {
    return true;
  }
  const idx = y * width + x;
  const cached = opacityCache[idx];
  if (cached === 1) {
    return false;
  }
  if (cached === 2) {
    return true;
  }
  let raw: unknown;
  try {
    raw = tiles[idx];
  } catch {
    opacityCache[idx] = 2;
    return true;
  }
  const opaque = raw !== 'floor' && raw !== 'corridor' && raw !== 'stairs_down';
  opacityCache[idx] = opaque ? 2 : 1;
  return opaque;
}

function isNonArrayObject(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

function isValidGrid(
  width: number,
  height: number,
  tiles: readonly TileKind[],
): boolean {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return false;
  }
  const total = width * height;
  if (!Number.isSafeInteger(total) || total > MAX_FOV_GRID_CELLS) {
    return false;
  }
  try {
    return Array.isArray(tiles) && tiles.length === total;
  } catch {
    return false;
  }
}

interface FloorVisibilitySnapshot {
  readonly width: number;
  readonly height: number;
  readonly total: number;
  readonly tiles: readonly TileKind[];
  readonly playerPos: Point;
  readonly visionRadius: number;
}

function snapshotValidGrid(
  floor: DungeonFloor,
): FloorVisibilitySnapshot | null {
  if (floor === null || floor === undefined || typeof floor !== 'object') {
    return null;
  }
  let width: number;
  let height: number;
  let tiles: readonly TileKind[];
  let tilesLength: number;
  let playerPos: Point;
  let visionRadius: number;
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
    if (!Number.isSafeInteger(total) || total > MAX_FOV_GRID_CELLS) {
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
    playerPos = floor.playerPos;
    visionRadius = floor.visionRadius;
    return { width, height, total, tiles, playerPos, visionRadius };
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

function cloneFloorSafe(
  floor: DungeonFloor,
  explicitOverrides: Readonly<Record<string, unknown>>,
  cachedValues: Readonly<Record<string, unknown>>,
): DungeonFloor | null {
  try {
    const result: Record<string, unknown> = {};
    const keys = Object.keys(floor);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === undefined) {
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
          (floor as unknown as Record<string, unknown>)[key],
        );
      }
    }
    const overrideKeys = Object.keys(explicitOverrides);
    for (let i = 0; i < overrideKeys.length; i++) {
      const key = overrideKeys[i];
      if (
        key !== undefined &&
        !Object.prototype.hasOwnProperty.call(result, key)
      ) {
        setOwnProperty(result, key, explicitOverrides[key]);
      }
    }
    return result as unknown as DungeonFloor;
  } catch {
    return null;
  }
}

function isValidOriginCoords(
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height
  );
}

function computeVisibleValidated(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  origin: Point,
  radius: number,
  total: number,
): boolean[] {
  const visible: boolean[] = new Array<boolean>(total).fill(false);

  if (!isNonArrayObject(origin)) {
    return visible;
  }

  let rawX: number;
  let rawY: number;
  try {
    rawX = origin.x;
    rawY = origin.y;
  } catch {
    return visible;
  }
  if (!isValidOriginCoords(rawX, rawY, width, height)) {
    return visible;
  }

  const ox = rawX + 0;
  const oy = rawY + 0;
  visible[oy * width + ox] = true;

  const clampedRadius =
    typeof radius === 'number' && !Number.isNaN(radius)
      ? Math.min(Math.max(0, Math.floor(radius)), width + height)
      : 0;
  if (clampedRadius === 0) {
    return visible;
  }
  const maxRadius = clampedRadius;
  const maxRadiusSq = maxRadius * maxRadius;
  // Tri-state per-tile opacity memo (0 = unread, 1 = transparent, 2 = opaque)
  // so every index in `tiles` is read at most once across all 4 quadrants.
  const opacityCache = new Uint8Array(total);

  const quadrants: readonly Quadrant[] = [0, 1, 2, 3];
  for (const quadrant of quadrants) {
    const stack: ScanRow[] = [
      { depth: 1, startSlope: NEG_ONE, endSlope: POS_ONE },
    ];

    while (stack.length > 0) {
      const row = stack.pop();
      if (row === undefined || row.depth > maxRadius) {
        continue;
      }

      let startSlope = row.startSlope;
      const endSlope = row.endSlope;
      const minCol = roundTiesUp(row.depth, startSlope);
      const maxCol = roundTiesDown(row.depth, endSlope);

      let hasPrev = false;
      let prevOpaque = false;

      for (let col = minCol; col <= maxCol; col++) {
        const pt = transformQuadrant(ox, oy, quadrant, row.depth, col);
        const opaque = isOpaqueAtCached(
          width,
          height,
          tiles,
          opacityCache,
          pt.x,
          pt.y,
        );

        if (opaque || isSymmetric(row.depth, col, startSlope, endSlope)) {
          if (
            pt.x >= 0 &&
            pt.x < width &&
            pt.y >= 0 &&
            pt.y < height &&
            row.depth * row.depth + col * col <= maxRadiusSq
          ) {
            visible[pt.y * width + pt.x] = true;
          }
        }

        if (hasPrev) {
          if (prevOpaque && !opaque) {
            startSlope = tileSlope(row.depth, col);
          } else if (!prevOpaque && opaque) {
            if (row.depth + 1 <= maxRadius) {
              stack.push({
                depth: row.depth + 1,
                startSlope,
                endSlope: tileSlope(row.depth, col),
              });
            }
          }
        }

        hasPrev = true;
        prevOpaque = opaque;
      }

      if (hasPrev && !prevOpaque && row.depth + 1 <= maxRadius) {
        stack.push({
          depth: row.depth + 1,
          startSlope,
          endSlope,
        });
      }
    }
  }

  return visible;
}

/**
 * Computes a row-major visibility mask from `origin` up to Euclidean `radius`.
 *
 * Guarantees:
 * - Origin tile (if in bounds) is always visible.
 * - For any two non-wall tiles A and B within `radius`, A sees B iff B sees A.
 * - Opaque wall tiles hit by sight rays are themselves revealed, while tiles
 *   behind them remain hidden.
 */
export function computeVisible(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  origin: Point,
  radius: number,
): boolean[] {
  if (!isValidGrid(width, height, tiles)) {
    return [];
  }
  return computeVisibleValidated(
    width,
    height,
    tiles,
    origin,
    radius,
    width * height,
  );
}

/**
 * Purely recomputes `visible` from `floor.playerPos` and merges it into `explored`.
 * Never mutates the input `floor`.
 */
export function updateFloorVisibility(floor: DungeonFloor): DungeonFloor {
  const snapshot = snapshotValidGrid(floor);
  if (snapshot === null) {
    return floor;
  }

  const { width, height, total, tiles, playerPos, visionRadius } = snapshot;
  const visible = computeVisibleValidated(
    width,
    height,
    tiles,
    playerPos,
    visionRadius,
    total,
  );

  let prevExplored: readonly boolean[] | null = null;
  let prevExploredLen = 0;
  try {
    const rawExplored = floor.explored;
    if (Array.isArray(rawExplored)) {
      const len = rawExplored.length;
      if (Number.isInteger(len) && len >= 0 && len <= MAX_FOV_GRID_CELLS) {
        prevExplored = rawExplored;
        prevExploredLen = len;
      }
    }
  } catch {
    prevExplored = null;
    prevExploredLen = 0;
  }

  const explored = new Array<boolean>(total);
  for (let i = 0; i < total; i++) {
    let wasExplored = false;
    if (prevExplored !== null && i < prevExploredLen) {
      try {
        wasExplored = prevExplored[i] === true;
      } catch {
        wasExplored = false;
      }
    }
    explored[i] = wasExplored || visible[i] === true;
  }

  return (
    cloneFloorSafe(
      floor,
      { width, height, tiles, visible, explored },
      { playerPos, visionRadius },
    ) ?? floor
  );
}
