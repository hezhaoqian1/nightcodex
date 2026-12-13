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

function isOpaqueAt(
  width: number,
  height: number,
  tiles: readonly TileKind[],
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
  let raw: unknown;
  try {
    raw = tiles[y * width + x];
  } catch {
    return true;
  }
  return raw !== 'floor' && raw !== 'corridor' && raw !== 'stairs_down';
}

function isNonArrayObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  return (
    total <= 0xffffffff &&
    Array.isArray(tiles) &&
    tiles.length === total
  );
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

  const rawX = origin.x;
  const rawY = origin.y;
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
        const opaque = isOpaqueAt(width, height, tiles, pt.x, pt.y);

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
  if (!isNonArrayObject(floor)) {
    return floor;
  }

  const width = floor.width;
  const height = floor.height;
  const tiles = floor.tiles;
  if (!isValidGrid(width, height, tiles)) {
    return floor;
  }

  const total = width * height;
  const visible = computeVisibleValidated(
    width,
    height,
    tiles,
    floor.playerPos,
    floor.visionRadius,
    total,
  );
  const prevExplored = Array.isArray(floor.explored) ? floor.explored : null;
  const prevExploredLen = prevExplored !== null ? prevExplored.length : 0;
  const explored = new Array<boolean>(total);
  for (let i = 0; i < total; i++) {
    explored[i] =
      (prevExplored !== null && i < prevExploredLen && prevExplored[i] === true) ||
      visible[i] === true;
  }
  return {
    ...floor,
    visible,
    explored,
  };
}
