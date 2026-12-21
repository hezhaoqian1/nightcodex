/**
 * Five-floor structural archetypes and floor-exclusive deterministic rule engines
 * for Nightcodex (夜谱), aligned with `docs/WORLD.md`.
 *
 * Strictly pure simulation module:
 * - Zero rendering/runtime/IO dependencies and zero module-level mutable state.
 * - Fully deterministic (no non-deterministic sampling or clock reads).
 * - Never mutates input floor/lantern/mask structures.
 */

import { computeVisible } from './fov';
import type {
  DungeonFloor,
  EncounterNode,
  Point,
  TileKind,
} from './types';

// =============================================================================
// 1. Five-Floor Structural Archetypes & Rule Specifications
// =============================================================================

export type CampaignFloorNumber = 1 | 2 | 3 | 4 | 5;

export type FloorArchetypeId =
  | 'courtyard'
  | 'cloister'
  | 'seal_court'
  | 'aqueduct'
  | 'bell_gallery';

export type FloorRuleId =
  | 'standard_lantern'
  | 'stele_mist'
  | 'patrol_lantern'
  | 'corrode_tide'
  | 'bell_echo';

export interface BossHallSpec {
  readonly layout: 'ceremonial_axis' | 'twin_wing_gallery';
  readonly minWidth: number;
  readonly minHeight: number;
  readonly symmetricPillars: boolean;
  readonly prepRoomCount: number;
}

export interface FloorStructuralProfile {
  readonly floor: CampaignFloorNumber;
  readonly archetype: FloorArchetypeId;
  readonly ruleId: FloorRuleId;
  readonly baseVisionRadius: number;
  readonly aggroRadiusDelta: number;
  readonly roomCountRange: readonly [number, number];
  readonly roomWidthRange: readonly [number, number];
  readonly roomHeightRange: readonly [number, number];
  readonly preferElongatedRooms: boolean;
  readonly extraLoopRange: readonly [number, number];
  readonly corridorChokepointChancePct: number;
  readonly bossHall: BossHallSpec | null;
  readonly patrolLanternLightRadius: number;
  readonly corrodeTidePeriod: number;
}

export const MIN_VISION_RADIUS = 3;
export const MAX_VISION_RADIUS = 10;
export const BASE_NORMAL_AGGRO_RADIUS = 6;
export const BASE_BOSS_AGGRO_RADIUS = 7;

function freezeRange(min: number, max: number): readonly [number, number] {
  return Object.freeze([min, max] as const);
}

export const FLOOR_STRUCTURAL_PROFILES: Readonly<
  Record<CampaignFloorNumber, FloorStructuralProfile>
> = Object.freeze({
  1: Object.freeze({
    floor: 1,
    archetype: 'courtyard',
    ruleId: 'standard_lantern',
    baseVisionRadius: 7,
    aggroRadiusDelta: 0,
    roomCountRange: freezeRange(7, 9),
    roomWidthRange: freezeRange(5, 8),
    roomHeightRange: freezeRange(4, 6),
    preferElongatedRooms: false,
    extraLoopRange: freezeRange(1, 2),
    corridorChokepointChancePct: 10,
    bossHall: null,
    patrolLanternLightRadius: 0,
    corrodeTidePeriod: 0,
  }),
  2: Object.freeze({
    floor: 2,
    archetype: 'cloister',
    ruleId: 'stele_mist',
    baseVisionRadius: 5,
    aggroRadiusDelta: 0,
    roomCountRange: freezeRange(8, 10),
    roomWidthRange: freezeRange(6, 10),
    roomHeightRange: freezeRange(4, 5),
    preferElongatedRooms: true,
    extraLoopRange: freezeRange(2, 4),
    corridorChokepointChancePct: 15,
    bossHall: null,
    patrolLanternLightRadius: 0,
    corrodeTidePeriod: 0,
  }),
  3: Object.freeze({
    floor: 3,
    archetype: 'seal_court',
    ruleId: 'patrol_lantern',
    baseVisionRadius: 7,
    aggroRadiusDelta: 0,
    roomCountRange: freezeRange(7, 9),
    roomWidthRange: freezeRange(5, 8),
    roomHeightRange: freezeRange(5, 7),
    preferElongatedRooms: false,
    extraLoopRange: freezeRange(1, 3),
    corridorChokepointChancePct: 10,
    bossHall: Object.freeze({
      layout: 'ceremonial_axis',
      minWidth: 9,
      minHeight: 7,
      symmetricPillars: true,
      prepRoomCount: 2,
    }),
    patrolLanternLightRadius: 3,
    corrodeTidePeriod: 0,
  }),
  4: Object.freeze({
    floor: 4,
    archetype: 'aqueduct',
    ruleId: 'corrode_tide',
    baseVisionRadius: 7,
    aggroRadiusDelta: 0,
    roomCountRange: freezeRange(8, 10),
    roomWidthRange: freezeRange(5, 9),
    roomHeightRange: freezeRange(4, 6),
    preferElongatedRooms: false,
    extraLoopRange: freezeRange(2, 4),
    corridorChokepointChancePct: 40,
    bossHall: null,
    patrolLanternLightRadius: 0,
    corrodeTidePeriod: 4,
  }),
  5: Object.freeze({
    floor: 5,
    archetype: 'bell_gallery',
    ruleId: 'bell_echo',
    baseVisionRadius: 7,
    aggroRadiusDelta: 1,
    roomCountRange: freezeRange(7, 9),
    roomWidthRange: freezeRange(6, 9),
    roomHeightRange: freezeRange(4, 6),
    preferElongatedRooms: false,
    extraLoopRange: freezeRange(2, 3),
    corridorChokepointChancePct: 20,
    bossHall: Object.freeze({
      layout: 'twin_wing_gallery',
      minWidth: 10,
      minHeight: 7,
      symmetricPillars: true,
      prepRoomCount: 2,
    }),
    patrolLanternLightRadius: 0,
    corrodeTidePeriod: 0,
  }),
});

/**
 * Clamps any numeric floor index into the canonical five-floor campaign range `1..5`.
 * Non-finite inputs safely fall back to Floor 1.
 */
export function normalizeCampaignFloor(floorIndex: number): CampaignFloorNumber {
  if (!Number.isFinite(floorIndex)) {
    return 1;
  }
  const floored = Math.floor(floorIndex);
  if (floored <= 1) return 1;
  if (floored === 2) return 2;
  if (floored === 3) return 3;
  if (floored === 4) return 4;
  return 5;
}

/**
 * Returns the frozen structural profile for `floorIndex` (clamped to `1..5`).
 */
export function getFloorStructuralProfile(floorIndex: number): FloorStructuralProfile {
  return FLOOR_STRUCTURAL_PROFILES[normalizeCampaignFloor(floorIndex)];
}

/**
 * Computes effective floor vision radius (`baseVisionRadius + delta`),
 * clamped to `[3, 10]`, with non-finite deltas falling back safely to `0`.
 */
export function computeFloorVisionRadius(
  floorIndex: number,
  visionRadiusDelta = 0,
): number {
  const profile = getFloorStructuralProfile(floorIndex);
  const safeDelta = Number.isFinite(visionRadiusDelta)
    ? Math.trunc(visionRadiusDelta)
    : 0;
  const raw = profile.baseVisionRadius + safeDelta;
  return Math.max(MIN_VISION_RADIUS, Math.min(MAX_VISION_RADIUS, raw));
}

/**
 * Computes effective encounter alert radius for a floor (`6` normal / `7` boss,
 * plus the floor's `aggroRadiusDelta` — yielding `7` / `8` on 5F).
 */
export function computeFloorAggroRadius(floorIndex: number, isBoss: boolean): number {
  const profile = getFloorStructuralProfile(floorIndex);
  const base = isBoss ? BASE_BOSS_AGGRO_RADIUS : BASE_NORMAL_AGGRO_RADIUS;
  return base + profile.aggroRadiusDelta;
}

// =============================================================================
// Internal Grid & Deterministic BFS Helpers
// =============================================================================

const CARDINAL_DIRS: readonly (readonly [number, number])[] = Object.freeze([
  Object.freeze([0, -1] as const),
  Object.freeze([1, 0] as const),
  Object.freeze([0, 1] as const),
  Object.freeze([-1, 0] as const),
]);

type SafeReadResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false };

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

function safeIsArray(value: unknown): value is readonly unknown[] {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function tryReadProp(target: unknown, key: string): SafeReadResult {
  if (!isNonArrayObject(target)) {
    return { ok: false };
  }
  try {
    return { ok: true, value: (target as Record<string, unknown>)[key] };
  } catch {
    return { ok: false };
  }
}

const MAX_THEME_GRID_CELLS = 1_000_000;
const MAX_THEME_ROOM_TILE_SCANS = 2_000_000;
const STELE_ALERT_MANHATTAN_STAMP_UNIQUE_LIMIT = 4_096;
const MAX_PASS2_LOCAL_ALERT_BFS_CALLS = 2_048;
const MAX_STELE_VISION_GAIN_PROBES = 256;
const MAX_STELE_ROOM_VISION_RELOC_PROBES_TRAP = 16;
const MAX_STELE_ROOM_VISION_RELOC_PROBES_UPGRADE = 8;
const STELE_VISION_PROBE_RADIUS = 8;
const STELE_VISION_PROBE_SIDE = STELE_VISION_PROBE_RADIUS * 2 + 1;
const STELE_VISION_PROBE_CELLS =
  STELE_VISION_PROBE_SIDE * STELE_VISION_PROBE_SIDE;
const STELE_VISION_FALLBACK_WINDOW = 8;
const MAX_PATROL_ANCHOR_CANDIDATES = 32;
const MAX_PATROL_PHASE1_TILE_WORK = 800_000;
const MAX_PATROL_PHASE2_PRIMARY_TILE_WORK = 400_000;
const MAX_PATROL_PHASE2_SECONDARY_TILE_WORK = 600_000;
const MAX_SNAPSHOT_ARRAY_LEN = 65_536;
const MAX_ACTIVE_THEME_LIGHT_SOURCES = 64;
const MAX_THEME_LIGHT_RADIUS = 32;
const MAX_CORRODE_ELITE_GUARD_ROOMS = 16;
const MAX_CORRODE_TIDE_BFS_WORK = 800_000;
const MAX_CORRODE_LOOP_SNAPSHOT_WORK = 1_000_000;
const MAX_CORRODE_DOORWAY_CONSTRAINTS = 4_096;

interface GridBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RoomTileScanBudget {
  remaining: number;
}

function createRoomTileScanBudget(totalTiles: number): RoomTileScanBudget {
  return {
    remaining: Math.min(
      MAX_THEME_ROOM_TILE_SCANS,
      Math.max(totalTiles * 2, 65_536),
    ),
  };
}

function buildEncounterAdjMask(
  width: number,
  height: number,
  positions: readonly Point[],
): Uint8Array | null {
  if (positions.length === 0) {
    return null;
  }
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < positions.length; i++) {
    const ep = positions[i];
    if (ep === undefined) {
      continue;
    }
    const x = ep.x + 0;
    const y = ep.y + 0;
    if (x < 0 || x >= width || y < 0 || y >= height) {
      continue;
    }
    const idx = y * width + x;
    mask[idx] = 1;
    if (x > 0) {
      mask[idx - 1] = 1;
    }
    if (x + 1 < width) {
      mask[idx + 1] = 1;
    }
    if (y > 0) {
      mask[idx - width] = 1;
    }
    if (y + 1 < height) {
      mask[idx + width] = 1;
    }
  }
  return mask;
}

function createRoomSpecialPoiMatcher(
  width: number,
  height: number,
  roomCount: number,
  poiLists: readonly (readonly SafePoiSnapshotItem[])[],
): (minX: number, maxX: number, minY: number, maxY: number) => boolean {
  const points: Point[] = [];
  for (let l = 0; l < poiLists.length; l++) {
    const list = poiLists[l];
    if (list === undefined) {
      continue;
    }
    for (let i = 0; i < list.length; i++) {
      const pt = list[i]?.pos;
      if (
        pt !== null &&
        pt !== undefined &&
        isPointInBounds(width, height, pt)
      ) {
        points.push(pt);
      }
    }
  }
  if (points.length === 0) {
    return () => false;
  }
  const total = width * height;
  if (points.length * roomCount <= total) {
    return (minX: number, maxX: number, minY: number, maxY: number): boolean => {
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        if (
          pt !== undefined &&
          pt.x >= minX &&
          pt.x <= maxX &&
          pt.y >= minY &&
          pt.y <= maxY
        ) {
          return true;
        }
      }
      return false;
    };
  }
  const stride = width + 1;
  const prefix = new Int32Array(stride * (height + 1));
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (pt !== undefined) {
      prefix[(pt.y + 1) * stride + (pt.x + 1)] = 1;
    }
  }
  for (let y = 1; y <= height; y++) {
    const rowOff = y * stride;
    const prevRowOff = (y - 1) * stride;
    let rowSum = 0;
    for (let x = 1; x <= width; x++) {
      rowSum += prefix[rowOff + x] ?? 0;
      prefix[rowOff + x] = rowSum + (prefix[prevRowOff + x] ?? 0);
    }
  }
  return (minX: number, maxX: number, minY: number, maxY: number): boolean => {
    const cMinX = minX < 0 ? 0 : minX;
    const cMaxX = maxX >= width ? width - 1 : maxX;
    const cMinY = minY < 0 ? 0 : minY;
    const cMaxY = maxY >= height ? height - 1 : maxY;
    if (cMinX > cMaxX || cMinY > cMaxY) {
      return false;
    }
    const y0 = cMinY * stride;
    const y1 = (cMaxY + 1) * stride;
    const x0 = cMinX;
    const x1 = cMaxX + 1;
    const sum =
      (prefix[y1 + x1] ?? 0) -
      (prefix[y0 + x1] ?? 0) -
      (prefix[y1 + x0] ?? 0) +
      (prefix[y0 + x0] ?? 0);
    return sum > 0;
  };
}

function fillBoxesIntoMask(
  width: number,
  height: number,
  boxes: readonly GridBox[],
  mask: Uint8Array,
): boolean {
  if (boxes.length === 0) {
    return false;
  }
  const total = width * height;
  let totalArea = 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b !== undefined) {
      totalArea += (b.maxX - b.minX + 1) * (b.maxY - b.minY + 1);
    }
  }
  if (totalArea <= total) {
    let anyMarked = false;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b === undefined) {
        continue;
      }
      for (let y = b.minY; y <= b.maxY; y++) {
        const rowOff = y * width;
        for (let x = b.minX; x <= b.maxX; x++) {
          mask[rowOff + x] = 1;
          anyMarked = true;
        }
      }
    }
    return anyMarked;
  }

  const stride = width + 1;
  const diff = new Int32Array(stride * (height + 1));
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b === undefined) {
      continue;
    }
    const y0 = b.minY * stride;
    const y1 = (b.maxY + 1) * stride;
    const x0 = b.minX;
    const x1 = b.maxX + 1;
    diff[y0 + x0] = (diff[y0 + x0] ?? 0) + 1;
    diff[y0 + x1] = (diff[y0 + x1] ?? 0) - 1;
    diff[y1 + x0] = (diff[y1 + x0] ?? 0) - 1;
    diff[y1 + x1] = (diff[y1 + x1] ?? 0) + 1;
  }
  let anyMarked = false;
  for (let y = 0; y < height; y++) {
    const dRow = y * stride;
    const dPrevRow = (y - 1) * stride;
    const mRow = y * width;
    let rowRunning = 0;
    for (let x = 0; x < width; x++) {
      rowRunning += diff[dRow + x] ?? 0;
      const cellVal =
        y > 0 ? rowRunning + (diff[dPrevRow + x] ?? 0) : rowRunning;
      diff[dRow + x] = cellVal;
      if (cellVal > 0) {
        mask[mRow + x] = 1;
        anyMarked = true;
      }
    }
  }
  return anyMarked;
}

function buildChebyshevDilationMask(
  width: number,
  height: number,
  sourceMask: Uint8Array,
  radius: number,
): Uint8Array {
  const total = width * height;
  const horiz = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let last = -radius - 1;
    for (let x = 0; x < width; x++) {
      if (sourceMask[rowOff + x] === 1) {
        last = x;
      }
      if (x - last <= radius) {
        horiz[rowOff + x] = 1;
      }
    }
    last = width + radius;
    for (let x = width - 1; x >= 0; x--) {
      if (sourceMask[rowOff + x] === 1) {
        last = x;
      }
      if (last - x <= radius) {
        horiz[rowOff + x] = 1;
      }
    }
  }
  const dilated = new Uint8Array(total);
  for (let x = 0; x < width; x++) {
    let last = -radius - 1;
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      if (horiz[idx] === 1) {
        last = y;
      }
      if (y - last <= radius) {
        dilated[idx] = 1;
      }
    }
    last = height + radius;
    for (let y = height - 1; y >= 0; y--) {
      const idx = y * width + x;
      if (horiz[idx] === 1) {
        last = y;
      }
      if (last - y <= radius) {
        dilated[idx] = 1;
      }
    }
  }
  return dilated;
}

const STELE_BRAZIER_PRESNAP_KEYS: Readonly<Record<string, true>> = Object.freeze({
  id: true,
  pos: true,
  roomId: true,
  state: true,
  turnsRemaining: true,
  lightRadius: true,
  alertRadius: true,
});

const COURTYARD_HEARTH_PRESNAP_KEYS: Readonly<Record<string, true>> = Object.freeze({
  id: true,
  pos: true,
  roomId: true,
  state: true,
  turnsRemaining: true,
  kindledRadius: true,
  emberRadius: true,
});

function validateExtraOwnEnumerablePropsSafe(
  source: unknown,
  presnapKeys: Readonly<Record<string, true>>,
): boolean {
  if (!isNonArrayObject(source)) {
    return false;
  }
  let keys: string[];
  try {
    keys = Object.getOwnPropertyNames(source as object);
  } catch {
    return false;
  }
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === undefined) {
      continue;
    }
    let isEnum = false;
    try {
      isEnum = Object.prototype.propertyIsEnumerable.call(source, key);
    } catch {
      return false;
    }
    if (!isEnum) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(presnapKeys, key)) {
      continue;
    }
    const read = tryReadProp(source, key);
    if (!read.ok) {
      return false;
    }
  }
  return true;
}

/**
 * Computes symmetric shadowcast FOV strictly within the `[ox - r .. ox + r] x
 * [oy - r .. oy + r]` bounding box around `origin` (bit-for-bit identical to
 * full-grid `computeVisible` since shadowcast scan rows only inspect tiles
 * within Chebyshev distance `<= clampedRadius`) and merges illuminated non-secret
 * tiles directly into `targetMask` in `O(r^2)` time and memory.
 */
function accumulateLocalVisibleIntoMask(
  width: number,
  height: number,
  tiles: readonly TileKind[],
  origin: Point,
  radius: number,
  targetMask: Uint8Array,
  unrevealedSecretMask: Uint8Array | null,
): void {
  const ox = origin.x + 0;
  const oy = origin.y + 0;
  if (
    !Number.isInteger(ox) ||
    !Number.isInteger(oy) ||
    ox < 0 ||
    ox >= width ||
    oy < 0 ||
    oy >= height
  ) {
    return;
  }
  const clampedRadius =
    typeof radius === 'number' && !Number.isNaN(radius)
      ? Math.min(Math.max(0, Math.floor(radius)), width + height)
      : 0;
  if (clampedRadius === 0) {
    const oIdx = oy * width + ox;
    if (unrevealedSecretMask === null || unrevealedSecretMask[oIdx] !== 1) {
      targetMask[oIdx] = 1;
    }
    return;
  }

  const minX = Math.max(0, ox - clampedRadius);
  const maxX = Math.min(width - 1, ox + clampedRadius);
  const minY = Math.max(0, oy - clampedRadius);
  const maxY = Math.min(height - 1, oy + clampedRadius);
  const subW = maxX - minX + 1;
  const subH = maxY - minY + 1;

  if (subW === width && subH === height) {
    const lit = computeVisible(
      width,
      height,
      tiles,
      { x: ox, y: oy },
      clampedRadius,
    );
    const total = width * height;
    for (let i = 0; i < total; i++) {
      if (
        lit[i] === true &&
        (unrevealedSecretMask === null || unrevealedSecretMask[i] !== 1)
      ) {
        targetMask[i] = 1;
      }
    }
    return;
  }

  const subTiles = new Array<TileKind>(subW * subH);
  for (let ly = 0; ly < subH; ly++) {
    const srcRowOffset = (minY + ly) * width + minX;
    const dstRowOffset = ly * subW;
    for (let lx = 0; lx < subW; lx++) {
      subTiles[dstRowOffset + lx] = tiles[srcRowOffset + lx] ?? 'wall';
    }
  }
  const lit = computeVisible(
    subW,
    subH,
    subTiles,
    { x: ox - minX, y: oy - minY },
    clampedRadius,
  );
  for (let ly = 0; ly < subH; ly++) {
    const srcRowOffset = ly * subW;
    const dstRowOffset = (minY + ly) * width + minX;
    for (let lx = 0; lx < subW; lx++) {
      if (lit[srcRowOffset + lx] === true) {
        const gIdx = dstRowOffset + lx;
        if (unrevealedSecretMask === null || unrevealedSecretMask[gIdx] !== 1) {
          targetMask[gIdx] = 1;
        }
      }
    }
  }
}

function tryReadArrayLength(
  value: unknown,
  maxLength = MAX_SNAPSHOT_ARRAY_LEN,
): number | null {
  if (!safeIsArray(value)) {
    return null;
  }
  const cap =
    Number.isInteger(maxLength) && maxLength >= 0 && maxLength <= 0xffffffff
      ? maxLength
      : MAX_SNAPSHOT_ARRAY_LEN;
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

function cloneObjectSafe<T>(
  source: unknown,
  overrides: Readonly<Record<string, unknown>>,
  presnapshotted?: Readonly<Record<string, unknown>>,
): T | null {
  if (!isNonArrayObject(source)) {
    return null;
  }
  let keys: string[];
  try {
    keys = Object.getOwnPropertyNames(source as object);
  } catch {
    return null;
  }
  const cloned: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === undefined) {
      continue;
    }
    let isEnum = false;
    try {
      isEnum = Object.prototype.propertyIsEnumerable.call(source, key);
    } catch {
      return null;
    }
    if (!isEnum) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      setOwnProperty(cloned, key, overrides[key]);
      continue;
    }
    if (
      presnapshotted !== undefined &&
      Object.prototype.hasOwnProperty.call(presnapshotted, key)
    ) {
      setOwnProperty(cloned, key, presnapshotted[key]);
      continue;
    }
    const read = tryReadProp(source, key);
    if (!read.ok) {
      return null;
    }
    setOwnProperty(cloned, key, read.value);
  }
  for (const key in overrides) {
    if (
      Object.prototype.hasOwnProperty.call(overrides, key) &&
      !Object.prototype.hasOwnProperty.call(cloned, key)
    ) {
      setOwnProperty(cloned, key, overrides[key]);
    }
  }
  return cloned as unknown as T;
}

function cloneFloorSafe(
  floor: DungeonFloor,
  overrides: Readonly<Record<string, unknown>>,
  presnapshotted?: Readonly<Record<string, unknown>>,
): DungeonFloor | null {
  return cloneObjectSafe<DungeonFloor>(floor, overrides, presnapshotted);
}

interface ValidGridSnapshot {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
  readonly rawTiles: readonly TileKind[];
  readonly tilesSnapshotted: boolean;
}

function isWallOrMissingTile(tile: unknown): boolean {
  return tile !== 'floor' && tile !== 'corridor' && tile !== 'stairs_down';
}

function readSafeTileAtIndex(
  tiles: readonly TileKind[],
  idx: number,
): TileKind {
  let raw: unknown;
  try {
    raw = tiles[idx];
  } catch {
    return 'wall';
  }
  return raw === 'floor' || raw === 'corridor' || raw === 'stairs_down'
    ? raw
    : 'wall';
}

function snapshotValidGrid(floor: DungeonFloor): ValidGridSnapshot | null {
  if (floor === null || floor === undefined || typeof floor !== 'object') {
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
    height <= 0
  ) {
    return null;
  }
  const total = width * height;
  if (
    !Number.isSafeInteger(total) ||
    total > MAX_THEME_GRID_CELLS ||
    tilesLength !== total
  ) {
    return null;
  }
  return {
    width,
    height,
    tiles,
    rawTiles: tiles,
    tilesSnapshotted: false,
  };
}

/**
 * Produces a normalized, immutable `TileKind[]` copy of `grid.rawTiles` in a
 * single pass (reusing an already-read `presnapIdx` tile if provided) so
 * multi-pass visibility + alert BFS helpers read every `floor.tiles[i]` <= 1x
 * while keeping `grid.rawTiles` intact for `cloneFloorSafe` reference identity.
 */
function snapshotGridTiles(
  grid: ValidGridSnapshot,
  presnapIdx = -1,
  presnapTile?: TileKind,
): ValidGridSnapshot {
  if (grid.tilesSnapshotted) {
    return grid;
  }
  const total = grid.width * grid.height;
  const rawTiles = grid.rawTiles;
  const snap = new Array<TileKind>(total);
  const copyRange = (start: number, end: number): void => {
    let i = start;
    while (i < end) {
      try {
        for (; i < end; i++) {
          const raw: unknown = rawTiles[i];
          snap[i] =
            raw === 'floor' || raw === 'corridor' || raw === 'stairs_down'
              ? raw
              : 'wall';
        }
      } catch {
        snap[i] = 'wall';
        i += 1;
      }
    }
  };
  if (presnapIdx >= 0 && presnapIdx < total && presnapTile !== undefined) {
    copyRange(0, presnapIdx);
    snap[presnapIdx] = presnapTile;
    copyRange(presnapIdx + 1, total);
  } else {
    copyRange(0, total);
  }
  return {
    width: grid.width,
    height: grid.height,
    tiles: snap,
    rawTiles,
    tilesSnapshotted: true,
  };
}

function readSafeFloorIndex(floor: DungeonFloor): number {
  if (floor === null || floor === undefined || typeof floor !== 'object') {
    return 1;
  }
  try {
    if (Array.isArray(floor)) {
      return 1;
    }
    const raw: unknown = floor.floorIndex;
    return typeof raw === 'number' ? raw : 1;
  } catch {
    return 1;
  }
}

function isInBounds(width: number, height: number, x: number, y: number): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height
  );
}

function isPointInBounds(
  width: number,
  height: number,
  point: Point | null | undefined,
): boolean {
  if (point === null || point === undefined || !isNonArrayObject(point)) {
    return false;
  }
  return isInBounds(width, height, point.x, point.y);
}

type OptionalPointSnapshot =
  | { readonly ok: true; readonly point: Point | null }
  | { readonly ok: false };

function snapshotOptionalPoint(
  width: number,
  height: number,
  raw: unknown,
): OptionalPointSnapshot {
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return { ok: true, point: null };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(raw);
  } catch {
    return { ok: false };
  }
  if (isArr) {
    return { ok: true, point: null };
  }
  const obj = raw as Record<string, unknown>;
  let x: unknown;
  let y: unknown;
  try {
    x = obj['x'];
    y = obj['y'];
  } catch {
    return { ok: false };
  }
  if (
    typeof x === 'number' &&
    typeof y === 'number' &&
    isInBounds(width, height, x, y)
  ) {
    return { ok: true, point: { x: x + 0, y: y + 0 } };
  }
  return { ok: true, point: null };
}

type OptionalPointPropSnapshot =
  | { readonly ok: true; readonly raw: unknown; readonly point: Point | null }
  | { readonly ok: false };

function snapshotOptionalPointProp(
  target: unknown,
  key: string,
  width: number,
  height: number,
): OptionalPointPropSnapshot {
  const read = tryReadProp(target, key);
  if (!read.ok) {
    return { ok: false };
  }
  const pt = snapshotOptionalPoint(width, height, read.value);
  if (!pt.ok) {
    return { ok: false };
  }
  return { ok: true, raw: read.value, point: pt.point };
}

type OptionalArrayPropSnapshot =
  | {
      readonly ok: true;
      readonly raw: unknown;
      readonly items: readonly unknown[] | null;
    }
  | { readonly ok: false };

function snapshotOptionalArrayProp(
  target: unknown,
  key: string,
  maxLength?: number,
): OptionalArrayPropSnapshot {
  const read = tryReadProp(target, key);
  if (!read.ok) {
    return { ok: false };
  }
  return snapshotOptionalArrayValue(read.value, maxLength);
}

function snapshotOptionalArrayValue(
  raw: unknown,
  maxLength = MAX_SNAPSHOT_ARRAY_LEN,
): OptionalArrayPropSnapshot {
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return { ok: true, raw, items: null };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(raw);
  } catch {
    return { ok: false };
  }
  if (!isArr) {
    return { ok: true, raw, items: null };
  }
  const arr = raw as readonly unknown[];
  const cap =
    Number.isInteger(maxLength) && maxLength >= 0
      ? Math.min(maxLength, MAX_SNAPSHOT_ARRAY_LEN)
      : MAX_SNAPSHOT_ARRAY_LEN;
  const len = tryReadArrayLength(arr, cap);
  if (len === null) {
    return { ok: false };
  }
  const items = new Array<unknown>(len);
  for (let i = 0; i < len; i++) {
    const elem = tryReadArrayElement(arr, i);
    if (!elem.ok) {
      return { ok: false };
    }
    items[i] = elem.value;
  }
  return { ok: true, raw, items };
}

interface SafeRoomSnapshot {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly kind: string;
  readonly center: Point | null;
}

type SafeRoomsPropSnapshot =
  | {
      readonly ok: true;
      readonly raw: unknown;
      readonly hasArray: boolean;
      readonly rawLength: number;
      readonly rooms: readonly SafeRoomSnapshot[];
    }
  | { readonly ok: false };

function snapshotSafeRoomsProp(floor: DungeonFloor): SafeRoomsPropSnapshot {
  const arrSnap = snapshotOptionalArrayProp(floor, 'rooms');
  if (!arrSnap.ok) {
    return { ok: false };
  }
  if (arrSnap.items === null) {
    return {
      ok: true,
      raw: arrSnap.raw,
      hasArray: false,
      rawLength: 0,
      rooms: [],
    };
  }
  const rooms: SafeRoomSnapshot[] = [];
  for (let i = 0; i < arrSnap.items.length; i++) {
    const rawRoom = arrSnap.items[i];
    if (rawRoom === undefined || rawRoom === null || typeof rawRoom !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(rawRoom);
    } catch {
      return { ok: false };
    }
    if (isArr) {
      continue;
    }
    const idRead = tryReadProp(rawRoom, 'id');
    const xRead = tryReadProp(rawRoom, 'x');
    const yRead = tryReadProp(rawRoom, 'y');
    const wRead = tryReadProp(rawRoom, 'width');
    const hRead = tryReadProp(rawRoom, 'height');
    const kindRead = tryReadProp(rawRoom, 'kind');
    const centerRead = tryReadProp(rawRoom, 'center');
    if (
      !idRead.ok ||
      !xRead.ok ||
      !yRead.ok ||
      !wRead.ok ||
      !hRead.ok ||
      !kindRead.ok ||
      !centerRead.ok
    ) {
      return { ok: false };
    }
    let center: Point | null = null;
    const rawCenter = centerRead.value;
    if (
      rawCenter !== undefined &&
      rawCenter !== null &&
      typeof rawCenter === 'object'
    ) {
      let centerIsArr: boolean;
      try {
        centerIsArr = Array.isArray(rawCenter);
      } catch {
        return { ok: false };
      }
      if (!centerIsArr) {
        const cxRead = tryReadProp(rawCenter, 'x');
        const cyRead = tryReadProp(rawCenter, 'y');
        if (!cxRead.ok || !cyRead.ok) {
          return { ok: false };
        }
        center = {
          x: typeof cxRead.value === 'number' ? cxRead.value : Number.NaN,
          y: typeof cyRead.value === 'number' ? cyRead.value : Number.NaN,
        };
      }
    }
    rooms.push({
      id: typeof idRead.value === 'number' ? idRead.value : Number.NaN,
      x: typeof xRead.value === 'number' ? xRead.value : Number.NaN,
      y: typeof yRead.value === 'number' ? yRead.value : Number.NaN,
      width: typeof wRead.value === 'number' ? wRead.value : Number.NaN,
      height: typeof hRead.value === 'number' ? hRead.value : Number.NaN,
      kind: typeof kindRead.value === 'string' ? kindRead.value : '',
      center,
    });
  }
  return {
    ok: true,
    raw: arrSnap.raw,
    hasArray: true,
    rawLength: arrSnap.items.length,
    rooms,
  };
}

interface SafeSecretRoomSnapshot {
  readonly id: unknown;
  readonly revealed: unknown;
  readonly claimed: unknown;
  readonly pos: Point | null;
  readonly crackedWallPos: Point | null;
  readonly chamberTiles: readonly Point[];
}

type SafeSecretRoomsPropSnapshot =
  | {
      readonly ok: true;
      readonly raw: unknown;
      readonly items: readonly SafeSecretRoomSnapshot[];
    }
  | { readonly ok: false };

function snapshotSafeSecretRoomsProp(
  floor: DungeonFloor,
  width: number,
  height: number,
): SafeSecretRoomsPropSnapshot {
  const arrSnap = snapshotOptionalArrayProp(floor, 'secretRooms');
  if (!arrSnap.ok) {
    return { ok: false };
  }
  if (arrSnap.items === null) {
    return { ok: true, raw: arrSnap.raw, items: [] };
  }
  const items: SafeSecretRoomSnapshot[] = [];
  let totalChamberTiles = 0;
  for (let i = 0; i < arrSnap.items.length; i++) {
    const rawSr = arrSnap.items[i];
    if (rawSr === undefined || rawSr === null || typeof rawSr !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(rawSr);
    } catch {
      return { ok: false };
    }
    if (isArr) {
      continue;
    }
    const idRead = tryReadProp(rawSr, 'id');
    const revealedRead = tryReadProp(rawSr, 'revealed');
    const claimedRead = tryReadProp(rawSr, 'claimed');
    const posSnap = snapshotOptionalPointProp(rawSr, 'pos', width, height);
    const cwSnap = snapshotOptionalPointProp(
      rawSr,
      'crackedWallPos',
      width,
      height,
    );
    const chamberSnap = snapshotOptionalArrayProp(
      rawSr,
      'chamberTiles',
      Math.max(0, MAX_SNAPSHOT_ARRAY_LEN - totalChamberTiles),
    );
    if (
      !idRead.ok ||
      !revealedRead.ok ||
      !claimedRead.ok ||
      !posSnap.ok ||
      !cwSnap.ok ||
      !chamberSnap.ok
    ) {
      return { ok: false };
    }
    const chamberTiles: Point[] = [];
    if (chamberSnap.items !== null) {
      totalChamberTiles += chamberSnap.items.length;
      for (let j = 0; j < chamberSnap.items.length; j++) {
        const ctSnap = snapshotOptionalPoint(width, height, chamberSnap.items[j]);
        if (!ctSnap.ok) {
          return { ok: false };
        }
        if (ctSnap.point !== null) {
          chamberTiles.push(ctSnap.point);
        }
      }
    }
    items.push({
      id: idRead.value,
      revealed: revealedRead.value,
      claimed: claimedRead.value,
      pos: posSnap.point,
      crackedWallPos: cwSnap.point,
      chamberTiles,
    });
  }
  return { ok: true, raw: arrSnap.raw, items };
}

interface SafePoiSnapshotItem {
  readonly id: unknown;
  readonly flag: unknown;
  readonly pos: Point | null;
}

type SafePoiPropSnapshot =
  | {
      readonly ok: true;
      readonly raw: unknown;
      readonly items: readonly SafePoiSnapshotItem[];
    }
  | { readonly ok: false };

function snapshotSafePoiProp(
  floor: DungeonFloor,
  key: string,
  width: number,
  height: number,
  flagKey?: string,
): SafePoiPropSnapshot {
  const arrSnap = snapshotOptionalArrayProp(floor, key);
  if (!arrSnap.ok) {
    return { ok: false };
  }
  if (arrSnap.items === null) {
    return { ok: true, raw: arrSnap.raw, items: [] };
  }
  const items: SafePoiSnapshotItem[] = [];
  for (let i = 0; i < arrSnap.items.length; i++) {
    const rawItem = arrSnap.items[i];
    if (rawItem === undefined || rawItem === null || typeof rawItem !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(rawItem);
    } catch {
      return { ok: false };
    }
    if (isArr) {
      continue;
    }
    let idVal: unknown = undefined;
    let flagVal: unknown = undefined;
    if (flagKey !== undefined) {
      const idRead = tryReadProp(rawItem, 'id');
      const flagRead = tryReadProp(rawItem, flagKey);
      if (!idRead.ok || !flagRead.ok) {
        return { ok: false };
      }
      idVal = idRead.value;
      flagVal = flagRead.value;
    }
    const posSnap = snapshotOptionalPointProp(rawItem, 'pos', width, height);
    if (!posSnap.ok) {
      return { ok: false };
    }
    items.push({
      id: idVal,
      flag: flagVal,
      pos: posSnap.point,
    });
  }
  return { ok: true, raw: arrSnap.raw, items };
}

interface SafeTrapSnapshotItem {
  readonly id: unknown;
  readonly triggered: unknown;
  readonly disarmed: unknown;
  readonly pos: Point | null;
}

type SafeTrapsPropSnapshot =
  | {
      readonly ok: true;
      readonly raw: unknown;
      readonly items: readonly SafeTrapSnapshotItem[];
    }
  | { readonly ok: false };

function snapshotSafeTrapsProp(
  floor: DungeonFloor,
  width: number,
  height: number,
  includeId: boolean,
): SafeTrapsPropSnapshot {
  const arrSnap = snapshotOptionalArrayProp(floor, 'traps');
  if (!arrSnap.ok) {
    return { ok: false };
  }
  if (arrSnap.items === null) {
    return { ok: true, raw: arrSnap.raw, items: [] };
  }
  const items: SafeTrapSnapshotItem[] = [];
  for (let i = 0; i < arrSnap.items.length; i++) {
    const rawTrap = arrSnap.items[i];
    if (rawTrap === undefined || rawTrap === null || typeof rawTrap !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(rawTrap);
    } catch {
      return { ok: false };
    }
    if (isArr) {
      continue;
    }
    let idVal: unknown = undefined;
    if (includeId) {
      const idRead = tryReadProp(rawTrap, 'id');
      if (!idRead.ok) {
        return { ok: false };
      }
      idVal = idRead.value;
    }
    const triggeredRead = tryReadProp(rawTrap, 'triggered');
    const disarmedRead = tryReadProp(rawTrap, 'disarmed');
    const posSnap = snapshotOptionalPointProp(rawTrap, 'pos', width, height);
    if (!triggeredRead.ok || !disarmedRead.ok || !posSnap.ok) {
      return { ok: false };
    }
    items.push({
      id: idVal,
      triggered: triggeredRead.value,
      disarmed: disarmedRead.value,
      pos: posSnap.point,
    });
  }
  return { ok: true, raw: arrSnap.raw, items };
}

interface SafeVisibilityMaskSnapshot {
  readonly exactDense: boolean;
  // 0 = false, 1 = true, 2 = non-boolean / missing / threw
  readonly codes: Uint8Array | null;
}

type VisibilityMaskPropSnapshot =
  | {
      readonly ok: true;
      readonly raw: unknown;
      readonly mask: SafeVisibilityMaskSnapshot;
    }
  | { readonly ok: false };

function snapshotVisibilityMaskProp(
  floor: DungeonFloor,
  key: 'visible' | 'explored',
  total: number,
  checkExtraKeys: boolean,
): VisibilityMaskPropSnapshot {
  const read = tryReadProp(floor, key);
  if (!read.ok) {
    return { ok: false };
  }
  const raw = read.value;
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return { ok: true, raw, mask: { exactDense: false, codes: null } };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(raw);
  } catch {
    return { ok: false };
  }
  if (!isArr) {
    return { ok: true, raw, mask: { exactDense: false, codes: null } };
  }
  const arr = raw as readonly unknown[];
  const len = tryReadArrayLength(arr, MAX_THEME_GRID_CELLS);
  if (len === null) {
    return { ok: false };
  }
  const codes = new Uint8Array(total);
  let exactDense = len === total;
  const copyLen = Math.min(len, total);
  for (let i = 0; i < copyLen; i++) {
    let hasOwn = true;
    try {
      hasOwn = Object.prototype.hasOwnProperty.call(arr, i);
    } catch {
      hasOwn = false;
    }
    const elem = tryReadArrayElement(arr, i);
    if (!elem.ok || !hasOwn) {
      exactDense = false;
      codes[i] = 2;
    } else if (elem.value === true) {
      codes[i] = 1;
    } else if (elem.value === false) {
      codes[i] = 0;
    } else {
      exactDense = false;
      codes[i] = 2;
    }
  }
  if (checkExtraKeys && exactDense) {
    try {
      if (Object.keys(arr).length !== total) {
        exactDense = false;
      }
    } catch {
      exactDense = false;
    }
  }
  return { ok: true, raw, mask: { exactDense, codes } };
}

function hasFiniteRoomBounds(room: SafeRoomSnapshot): boolean {
  return (
    Number.isFinite(room.x) &&
    Number.isFinite(room.y) &&
    Number.isFinite(room.width) &&
    Number.isFinite(room.height)
  );
}

function isStrictBooleanMask(
  mask: readonly boolean[] | undefined,
  expectedLength: number,
): mask is readonly boolean[] {
  const len = tryReadArrayLength(mask, MAX_THEME_GRID_CELLS);
  if (len === null || len !== expectedLength || !safeIsArray(mask)) {
    return false;
  }
  for (let i = 0; i < expectedLength; i++) {
    const elem = tryReadArrayElement(mask, i);
    if (!elem.ok || (elem.value !== true && elem.value !== false)) {
      return false;
    }
  }
  try {
    return Object.keys(mask).length === expectedLength;
  } catch {
    return false;
  }
}

function isValidInBoundsRoom(
  room: SafeRoomSnapshot,
  width: number,
  height: number,
): boolean {
  return (
    Number.isInteger(room.x) &&
    Number.isInteger(room.y) &&
    Number.isInteger(room.width) &&
    Number.isInteger(room.height) &&
    room.width >= 1 &&
    room.height >= 1 &&
    room.x >= 0 &&
    room.y >= 0 &&
    room.x < width &&
    room.y < height &&
    room.width <= width - room.x &&
    room.height <= height - room.y
  );
}

function isWalkableAt(
  floor: DungeonFloor,
  x: number,
  y: number,
  gridSnapshot?: ValidGridSnapshot,
): boolean {
  const grid = gridSnapshot ?? snapshotValidGrid(floor);
  if (grid === null || !isInBounds(grid.width, grid.height, x, y)) {
    return false;
  }
  return !isWallOrMissingTile(
    readSafeTileAtIndex(grid.tiles, y * grid.width + x),
  );
}

function buildUnrevealedSecretChamberMaskFromSnapshots(
  secretRooms: readonly SafeSecretRoomSnapshot[],
  width: number,
  height: number,
): Uint8Array | null {
  if (secretRooms.length === 0) {
    return null;
  }
  let mask: Uint8Array | null = null;
  const markPoint = (pt: Point | null): void => {
    if (pt === null) {
      return;
    }
    if (mask === null) {
      mask = new Uint8Array(width * height);
    }
    mask[pt.y * width + pt.x] = 1;
  };

  for (let i = 0; i < secretRooms.length; i++) {
    const sr = secretRooms[i];
    if (sr === undefined || sr.revealed === true) {
      continue;
    }
    markPoint(sr.pos);
    for (let j = 0; j < sr.chamberTiles.length; j++) {
      const ct = sr.chamberTiles[j];
      if (ct !== undefined) {
        markPoint(ct);
      }
    }
  }
  return mask;
}

function positiveMod(value: number, modulus: number): number {
  const rem = value % modulus;
  if (rem < 0) {
    return rem + modulus;
  }
  return rem === 0 ? 0 : rem;
}

function compareFiniteNum(a: number, b: number): number {
  const aFin = Number.isFinite(a);
  const bFin = Number.isFinite(b);
  if (aFin && bFin) {
    return a - b;
  }
  if (aFin !== bFin) {
    return aFin ? -1 : 1;
  }
  return 0;
}

function compareRoomsDeterministic(
  a: SafeRoomSnapshot,
  b: SafeRoomSnapshot,
): number {
  const aCenterY = a.center !== null ? a.center.y : Number.NaN;
  const bCenterY = b.center !== null ? b.center.y : Number.NaN;
  const aCenterX = a.center !== null ? a.center.x : Number.NaN;
  const bCenterX = b.center !== null ? b.center.x : Number.NaN;
  return (
    compareFiniteNum(a.id, b.id) ||
    compareFiniteNum(a.y, b.y) ||
    compareFiniteNum(a.x, b.x) ||
    compareFiniteNum(a.height, b.height) ||
    compareFiniteNum(a.width, b.width) ||
    compareFiniteNum(aCenterY, bCenterY) ||
    compareFiniteNum(aCenterX, bCenterX) ||
    (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
  );
}

interface BfsTree {
  readonly dist: Int32Array;
  readonly parent: Int32Array;
}

const UNOCCUPIED_PATROL_TILE_COST = 1;
const OCCUPIED_PATROL_TILE_COST = 4;
const SPAWN_AVOID_PATROL_TILE_COST = 17;
const MIN_LANTERN2_UNIQUE_TILES = 4;
const MIN_SINGLE_COMPONENT_PATROL_STEPS = 4;

interface PatrolSearchBudget {
  remainingTileWork: number;
}

function createPatrolSearchBudget(
  totalTiles: number,
  baseLimit: number,
  minMultiplier = 1,
): PatrolSearchBudget {
  return {
    remainingTileWork: Math.max(totalTiles * minMultiplier, baseLimit),
  };
}

function tryConsumePatrolSearchBudget(
  budget: PatrolSearchBudget | undefined,
  workUnits: number,
): boolean {
  if (budget === undefined) {
    return true;
  }
  if (budget.remainingTileWork < workUnits) {
    return false;
  }
  budget.remainingTileWork -= workUnits;
  return true;
}

function strideSortedIndices(
  sorted: readonly number[],
  maxCount: number,
): readonly number[] {
  const len = sorted.length;
  if (maxCount <= 0) {
    return [];
  }
  if (len <= maxCount) {
    return sorted;
  }
  if (maxCount === 1) {
    const first = sorted[0];
    return first !== undefined ? [first] : [];
  }
  const out: number[] = [];
  for (let k = 0; k < maxCount; k++) {
    const idx = Math.floor((k * (len - 1)) / (maxCount - 1));
    const val = sorted[idx];
    if (val !== undefined) {
      out.push(val);
    }
  }
  return out;
}

function strideStartOrdinals(
  totalCount: number,
  maxCount: number,
): readonly number[] {
  if (totalCount <= 0 || maxCount <= 0) {
    return [];
  }
  if (totalCount <= maxCount) {
    const all: number[] = [];
    for (let i = 0; i < totalCount; i++) {
      all.push(i);
    }
    return all;
  }
  if (maxCount === 1) {
    return [0];
  }
  const out: number[] = [];
  for (let k = 0; k < maxCount; k++) {
    out.push(Math.floor((k * (totalCount - 1)) / (maxCount - 1)));
  }
  return out;
}

function prepareBoundedAnchorCandidates(
  anchorIndices: readonly number[],
  excludedIndices: ReadonlySet<number>,
  blockedMask: Uint8Array | undefined,
  totalTiles: number,
  maxCandidates: number = MAX_PATROL_ANCHOR_CANDIDATES,
): readonly number[] {
  const unique: number[] = [];
  if (anchorIndices.length <= 64) {
    for (let i = 0; i < anchorIndices.length; i++) {
      const idx = anchorIndices[i];
      if (
        idx === undefined ||
        idx < 0 ||
        idx >= totalTiles ||
        excludedIndices.has(idx) ||
        (blockedMask !== undefined && blockedMask[idx] === 1)
      ) {
        continue;
      }
      let dup = false;
      for (let j = 0; j < unique.length; j++) {
        if (unique[j] === idx) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        unique.push(idx);
      }
    }
  } else {
    const seen = new Uint8Array(totalTiles);
    for (let i = 0; i < anchorIndices.length; i++) {
      const idx = anchorIndices[i];
      if (
        idx === undefined ||
        idx < 0 ||
        idx >= totalTiles ||
        seen[idx] === 1 ||
        excludedIndices.has(idx) ||
        (blockedMask !== undefined && blockedMask[idx] === 1)
      ) {
        continue;
      }
      seen[idx] = 1;
      unique.push(idx);
    }
  }
  unique.sort((a, b) => a - b);
  return strideSortedIndices(unique, maxCandidates);
}

interface WeightedSearchTree {
  readonly dist: Int32Array;
  readonly steps: Int32Array;
  readonly parent: Int32Array;
  readonly penaltyTileCost: number;
  readonly startPenalty: number;
  readonly hasTarget: Uint8Array | null;
}

function computeWeightedPathMaskHits(
  weighted: WeightedSearchTree,
  goalIdx: number,
): number {
  const d = weighted.steps[goalIdx] ?? -1;
  const wDist = weighted.dist[goalIdx] ?? -1;
  const extraPerPenalty =
    weighted.penaltyTileCost - UNOCCUPIED_PATROL_TILE_COST;
  if (d < 0 || wDist < d || extraPerPenalty <= 0) {
    return Number.MAX_SAFE_INTEGER;
  }
  return weighted.startPenalty + (wDist - d) / extraPerPenalty;
}

function computeWeightedPathUniqueCount(
  weighted: WeightedSearchTree,
  goalIdx: number,
): number {
  const d = weighted.steps[goalIdx] ?? -1;
  const wDist = weighted.dist[goalIdx] ?? -1;
  const extraPerPenalty =
    weighted.penaltyTileCost - UNOCCUPIED_PATROL_TILE_COST;
  if (d < 0 || wDist < d || extraPerPenalty <= 0) {
    return 0;
  }
  return d + 1 - (weighted.startPenalty + (wDist - d) / extraPerPenalty);
}

function runWalkableWeightedSearch(
  grid: ValidGridSnapshot,
  startIdx: number,
  penaltyTiles: Uint8Array,
  blockedMask?: Uint8Array,
  penaltyTileCost: number = OCCUPIED_PATROL_TILE_COST,
  trackTargetIdx = -1,
): WeightedSearchTree {
  const { width, height, tiles, tilesSnapshotted } = grid;
  const total = width * height;
  const dist = new Int32Array(total).fill(-1);
  const steps = new Int32Array(total).fill(-1);
  const parent = new Int32Array(total).fill(-1);
  const trackValid =
    trackTargetIdx >= 0 &&
    trackTargetIdx < total &&
    (blockedMask === undefined || blockedMask[trackTargetIdx] !== 1);
  const hasTarget = trackValid ? new Uint8Array(total) : null;

  if (startIdx < 0 || startIdx >= total) {
    return {
      dist,
      steps,
      parent,
      penaltyTileCost,
      startPenalty: 0,
      hasTarget,
    };
  }
  const isStartBlocked =
    (blockedMask !== undefined && blockedMask[startIdx] === 1) ||
    (tilesSnapshotted
      ? tiles[startIdx] === 'wall'
      : isWallOrMissingTile(readSafeTileAtIndex(tiles, startIdx)));
  if (isStartBlocked) {
    return {
      dist,
      steps,
      parent,
      penaltyTileCost,
      startPenalty: 0,
      hasTarget,
    };
  }

  const startPenalty = penaltyTiles[startIdx] === 1 ? 1 : 0;
  dist[startIdx] = 0;
  steps[startIdx] = 0;
  if (hasTarget !== null && startIdx === trackTargetIdx) {
    hasTarget[startIdx] = 1;
  }

  // Dial's algorithm with exact integer weights {1, penaltyTileCost} over cyclic buckets:
  // deterministic cardinal expansion (N, E, S, W), O(V + E), zero floating-point math.
  const bucketCount = Math.max(2, penaltyTileCost + 1);
  const buckets: number[][] = [];
  const heads: number[] = [];
  for (let b = 0; b < bucketCount; b++) {
    buckets.push([]);
    heads.push(0);
  }
  const startBucket = buckets[0];
  if (startBucket !== undefined) {
    startBucket.push(startIdx);
  }
  let remaining = 1;
  let curDist = 0;

  if (tilesSnapshotted) {
    while (remaining > 0) {
      const bucketIdx = curDist % bucketCount;
      const bucket = buckets[bucketIdx];
      const head = heads[bucketIdx] ?? 0;
      if (bucket === undefined || head >= bucket.length) {
        if (bucket !== undefined && bucket.length > 0) {
          bucket.length = 0;
          heads[bucketIdx] = 0;
        }
        curDist += 1;
        continue;
      }

      const cur = bucket[head];
      heads[bucketIdx] = head + 1;
      remaining -= 1;
      if (cur === undefined || (dist[cur] ?? -1) !== curDist) {
        continue;
      }

      const cy = (cur / width) | 0;
      const cx = cur - cy * width;
      const nextSteps = (steps[cur] ?? 0) + 1;
      const curHasTarget = hasTarget !== null && hasTarget[cur] === 1;

      // Exact CARDINAL_DIRS order: North, East, South, West
      if (cy > 0) {
        const nextIdx = cur - width;
        if (
          (blockedMask === undefined || blockedMask[nextIdx] !== 1) &&
          tiles[nextIdx] !== 'wall'
        ) {
          const nextDist =
            curDist +
            (penaltyTiles[nextIdx] === 1
              ? penaltyTileCost
              : UNOCCUPIED_PATROL_TILE_COST);
          const prevDist = dist[nextIdx] ?? -1;
          if (prevDist === -1 || nextDist < prevDist) {
            dist[nextIdx] = nextDist;
            steps[nextIdx] = nextSteps;
            parent[nextIdx] = cur;
            if (hasTarget !== null) {
              hasTarget[nextIdx] =
                curHasTarget || nextIdx === trackTargetIdx ? 1 : 0;
            }
            const targetBucket = buckets[nextDist % bucketCount];
            if (targetBucket !== undefined) {
              targetBucket.push(nextIdx);
              remaining += 1;
            }
          }
        }
      }
      if (cx + 1 < width) {
        const nextIdx = cur + 1;
        if (
          (blockedMask === undefined || blockedMask[nextIdx] !== 1) &&
          tiles[nextIdx] !== 'wall'
        ) {
          const nextDist =
            curDist +
            (penaltyTiles[nextIdx] === 1
              ? penaltyTileCost
              : UNOCCUPIED_PATROL_TILE_COST);
          const prevDist = dist[nextIdx] ?? -1;
          if (prevDist === -1 || nextDist < prevDist) {
            dist[nextIdx] = nextDist;
            steps[nextIdx] = nextSteps;
            parent[nextIdx] = cur;
            if (hasTarget !== null) {
              hasTarget[nextIdx] =
                curHasTarget || nextIdx === trackTargetIdx ? 1 : 0;
            }
            const targetBucket = buckets[nextDist % bucketCount];
            if (targetBucket !== undefined) {
              targetBucket.push(nextIdx);
              remaining += 1;
            }
          }
        }
      }
      if (cy + 1 < height) {
        const nextIdx = cur + width;
        if (
          (blockedMask === undefined || blockedMask[nextIdx] !== 1) &&
          tiles[nextIdx] !== 'wall'
        ) {
          const nextDist =
            curDist +
            (penaltyTiles[nextIdx] === 1
              ? penaltyTileCost
              : UNOCCUPIED_PATROL_TILE_COST);
          const prevDist = dist[nextIdx] ?? -1;
          if (prevDist === -1 || nextDist < prevDist) {
            dist[nextIdx] = nextDist;
            steps[nextIdx] = nextSteps;
            parent[nextIdx] = cur;
            if (hasTarget !== null) {
              hasTarget[nextIdx] =
                curHasTarget || nextIdx === trackTargetIdx ? 1 : 0;
            }
            const targetBucket = buckets[nextDist % bucketCount];
            if (targetBucket !== undefined) {
              targetBucket.push(nextIdx);
              remaining += 1;
            }
          }
        }
      }
      if (cx > 0) {
        const nextIdx = cur - 1;
        if (
          (blockedMask === undefined || blockedMask[nextIdx] !== 1) &&
          tiles[nextIdx] !== 'wall'
        ) {
          const nextDist =
            curDist +
            (penaltyTiles[nextIdx] === 1
              ? penaltyTileCost
              : UNOCCUPIED_PATROL_TILE_COST);
          const prevDist = dist[nextIdx] ?? -1;
          if (prevDist === -1 || nextDist < prevDist) {
            dist[nextIdx] = nextDist;
            steps[nextIdx] = nextSteps;
            parent[nextIdx] = cur;
            if (hasTarget !== null) {
              hasTarget[nextIdx] =
                curHasTarget || nextIdx === trackTargetIdx ? 1 : 0;
            }
            const targetBucket = buckets[nextDist % bucketCount];
            if (targetBucket !== undefined) {
              targetBucket.push(nextIdx);
              remaining += 1;
            }
          }
        }
      }
    }

    return {
      dist,
      steps,
      parent,
      penaltyTileCost,
      startPenalty,
      hasTarget,
    };
  }

  while (remaining > 0) {
    const bucketIdx = curDist % bucketCount;
    const bucket = buckets[bucketIdx];
    const head = heads[bucketIdx] ?? 0;
    if (bucket === undefined || head >= bucket.length) {
      if (bucket !== undefined && bucket.length > 0) {
        bucket.length = 0;
        heads[bucketIdx] = 0;
      }
      curDist += 1;
      continue;
    }

    const cur = bucket[head];
    heads[bucketIdx] = head + 1;
    remaining -= 1;
    if (cur === undefined) {
      continue;
    }
    if ((dist[cur] ?? -1) !== curDist) {
      continue;
    }

    const cx = cur % width;
    const cy = (cur - cx) / width;
    const curSteps = steps[cur] ?? 0;
    const curHasTarget = hasTarget !== null && hasTarget[cur] === 1;

    for (const [dx, dy] of CARDINAL_DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nextIdx = ny * width + nx;
      if (blockedMask !== undefined && blockedMask[nextIdx] === 1) {
        continue;
      }
      const tile = readSafeTileAtIndex(tiles, nextIdx);
      if (isWallOrMissingTile(tile)) {
        continue;
      }
      const stepCost =
        penaltyTiles[nextIdx] === 1
          ? penaltyTileCost
          : UNOCCUPIED_PATROL_TILE_COST;
      const nextDist = curDist + stepCost;
      const prevDist = dist[nextIdx] ?? -1;
      if (prevDist === -1 || nextDist < prevDist) {
        dist[nextIdx] = nextDist;
        steps[nextIdx] = curSteps + 1;
        parent[nextIdx] = cur;
        if (hasTarget !== null) {
          hasTarget[nextIdx] =
            curHasTarget || nextIdx === trackTargetIdx ? 1 : 0;
        }
        const targetBucket = buckets[nextDist % bucketCount];
        if (targetBucket !== undefined) {
          targetBucket.push(nextIdx);
          remaining += 1;
        }
      }
    }
  }

  return {
    dist,
    steps,
    parent,
    penaltyTileCost,
    startPenalty,
    hasTarget,
  };
}

function runWalkableDistBfs(
  grid: ValidGridSnapshot,
  startIdx: number,
  blockedMask?: Uint8Array,
): Int32Array {
  const { width, height, tiles, tilesSnapshotted } = grid;
  const total = width * height;
  const dist = new Int32Array(total).fill(-1);

  if (startIdx < 0 || startIdx >= total) {
    return dist;
  }
  const isStartBlocked =
    (blockedMask !== undefined && blockedMask[startIdx] === 1) ||
    (tilesSnapshotted
      ? tiles[startIdx] === 'wall'
      : isWallOrMissingTile(readSafeTileAtIndex(tiles, startIdx)));
  if (isStartBlocked) {
    return dist;
  }

  dist[startIdx] = 0;
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;

  if (tilesSnapshotted) {
    if (blockedMask === undefined) {
      while (head < tail) {
        const cur = queue[head++] ?? 0;
        const cy = (cur / width) | 0;
        const cx = cur - cy * width;
        const nextDist = (dist[cur] ?? 0) + 1;

        if (cy > 0) {
          const nIdx = cur - width;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            queue[tail++] = nIdx;
          }
        }
        if (cx + 1 < width) {
          const nIdx = cur + 1;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            queue[tail++] = nIdx;
          }
        }
        if (cy + 1 < height) {
          const nIdx = cur + width;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            queue[tail++] = nIdx;
          }
        }
        if (cx > 0) {
          const nIdx = cur - 1;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            queue[tail++] = nIdx;
          }
        }
      }
      return dist;
    }

    while (head < tail) {
      const cur = queue[head++] ?? 0;
      const cy = (cur / width) | 0;
      const cx = cur - cy * width;
      const nextDist = (dist[cur] ?? 0) + 1;

      if (cy > 0) {
        const nIdx = cur - width;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          queue[tail++] = nIdx;
        }
      }
      if (cx + 1 < width) {
        const nIdx = cur + 1;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          queue[tail++] = nIdx;
        }
      }
      if (cy + 1 < height) {
        const nIdx = cur + width;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          queue[tail++] = nIdx;
        }
      }
      if (cx > 0) {
        const nIdx = cur - 1;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          queue[tail++] = nIdx;
        }
      }
    }
    return dist;
  }

  return runWalkableBfs(grid, startIdx, blockedMask).dist;
}

function runWalkableBfs(
  grid: ValidGridSnapshot,
  startIdx: number,
  blockedMask?: Uint8Array,
): BfsTree {
  const { width, height, tiles, tilesSnapshotted } = grid;
  const total = width * height;
  const dist = new Int32Array(total).fill(-1);
  const parent = new Int32Array(total).fill(-1);

  if (startIdx < 0 || startIdx >= total) {
    return { dist, parent };
  }
  const isBlockedWalk = (idx: number): boolean => {
    if (blockedMask !== undefined && blockedMask[idx] === 1) {
      return true;
    }
    const tile = tilesSnapshotted
      ? tiles[idx]
      : readSafeTileAtIndex(tiles, idx);
    return tile === 'wall' || tile === undefined;
  };
  if (isBlockedWalk(startIdx)) {
    return { dist, parent };
  }

  dist[startIdx] = 0;
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;

  if (tilesSnapshotted) {
    if (blockedMask === undefined) {
      while (head < tail) {
        const cur = queue[head++] ?? 0;
        const cy = (cur / width) | 0;
        const cx = cur - cy * width;
        const nextDist = (dist[cur] ?? 0) + 1;

        // Exact CARDINAL_DIRS order: North [0,-1], East [1,0], South [0,1], West [-1,0]
        if (cy > 0) {
          const nIdx = cur - width;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            parent[nIdx] = cur;
            queue[tail++] = nIdx;
          }
        }
        if (cx + 1 < width) {
          const nIdx = cur + 1;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            parent[nIdx] = cur;
            queue[tail++] = nIdx;
          }
        }
        if (cy + 1 < height) {
          const nIdx = cur + width;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            parent[nIdx] = cur;
            queue[tail++] = nIdx;
          }
        }
        if (cx > 0) {
          const nIdx = cur - 1;
          if (dist[nIdx] === -1 && tiles[nIdx] !== 'wall') {
            dist[nIdx] = nextDist;
            parent[nIdx] = cur;
            queue[tail++] = nIdx;
          }
        }
      }
      return { dist, parent };
    }

    while (head < tail) {
      const cur = queue[head++] ?? 0;
      const cy = (cur / width) | 0;
      const cx = cur - cy * width;
      const nextDist = (dist[cur] ?? 0) + 1;

      // Exact CARDINAL_DIRS order: North [0,-1], East [1,0], South [0,1], West [-1,0]
      if (cy > 0) {
        const nIdx = cur - width;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          parent[nIdx] = cur;
          queue[tail++] = nIdx;
        }
      }
      if (cx + 1 < width) {
        const nIdx = cur + 1;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          parent[nIdx] = cur;
          queue[tail++] = nIdx;
        }
      }
      if (cy + 1 < height) {
        const nIdx = cur + width;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          parent[nIdx] = cur;
          queue[tail++] = nIdx;
        }
      }
      if (cx > 0) {
        const nIdx = cur - 1;
        if (
          dist[nIdx] === -1 &&
          blockedMask[nIdx] !== 1 &&
          tiles[nIdx] !== 'wall'
        ) {
          dist[nIdx] = nextDist;
          parent[nIdx] = cur;
          queue[tail++] = nIdx;
        }
      }
    }
    return { dist, parent };
  }

  while (head < tail) {
    const cur = queue[head++] ?? 0;
    const cy = (cur / width) | 0;
    const cx = cur - cy * width;
    const nextDist = (dist[cur] ?? 0) + 1;

    // Exact CARDINAL_DIRS order: North [0,-1], East [1,0], South [0,1], West [-1,0]
    if (cy > 0) {
      const nIdx = cur - width;
      if (dist[nIdx] === -1 && !isBlockedWalk(nIdx)) {
        dist[nIdx] = nextDist;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }
    if (cx + 1 < width) {
      const nIdx = cur + 1;
      if (dist[nIdx] === -1 && !isBlockedWalk(nIdx)) {
        dist[nIdx] = nextDist;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }
    if (cy + 1 < height) {
      const nIdx = cur + width;
      if (dist[nIdx] === -1 && !isBlockedWalk(nIdx)) {
        dist[nIdx] = nextDist;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }
    if (cx > 0) {
      const nIdx = cur - 1;
      if (dist[nIdx] === -1 && !isBlockedWalk(nIdx)) {
        dist[nIdx] = nextDist;
        parent[nIdx] = cur;
        queue[tail++] = nIdx;
      }
    }
  }

  return { dist, parent };
}

function reconstructPathFromBfs(
  width: number,
  parent: Int32Array,
  startIdx: number,
  goalIdx: number,
): Point[] {
  const reversed: Point[] = [];
  let cur = goalIdx;
  while (cur !== -1) {
    const x = cur % width;
    const y = (cur - x) / width;
    reversed.push({ x, y });
    if (cur === startIdx) {
      reversed.reverse();
      return reversed;
    }
    cur = parent[cur] ?? -1;
  }
  return [];
}

function buildClosedBackAndForthRoute(path: readonly Point[]): readonly Point[] {
  if (path.length < 2) {
    return [];
  }
  const route: Point[] = [];
  for (let i = 0; i < path.length; i++) {
    const pt = path[i];
    if (pt !== undefined) {
      route.push({ x: pt.x, y: pt.y });
    }
  }
  for (let i = path.length - 2; i >= 1; i--) {
    const pt = path[i];
    if (pt !== undefined) {
      route.push({ x: pt.x, y: pt.y });
    }
  }
  return route;
}

// =============================================================================
// 2. 3F "镇印巡灯" Deterministic Patrol Lanterns
// =============================================================================

export interface PatrolLanternNode {
  readonly id: string;
  readonly route: readonly Point[];
  readonly routeIndex: number;
  readonly lightRadius: number;
}

function addStaticPoiIndex(
  occupied: Set<number>,
  width: number,
  height: number,
  point: Point | null | undefined,
): void {
  if (point !== null && point !== undefined && isPointInBounds(width, height, point)) {
    occupied.add(point.y * width + point.x);
  }
}

function collectStaticPoiIndicesSafe(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  secretRooms: readonly SafeSecretRoomSnapshot[],
): ReadonlySet<number> | null {
  const occupied = new Set<number>();
  const { width, height } = grid;

  const stairsSnap = snapshotOptionalPointProp(floor, 'stairsPos', width, height);
  if (!stairsSnap.ok) {
    return null;
  }
  addStaticPoiIndex(occupied, width, height, stairsSnap.point);

  for (const key of [
    'shrines',
    'sanctuaries',
    'vaults',
    'altars',
    'eliteTrials',
  ] as const) {
    const poiSnap = snapshotSafePoiProp(floor, key, width, height);
    if (!poiSnap.ok) {
      return null;
    }
    for (let i = 0; i < poiSnap.items.length; i++) {
      const item = poiSnap.items[i];
      if (item !== undefined) {
        addStaticPoiIndex(occupied, width, height, item.pos);
      }
    }
  }

  for (let i = 0; i < secretRooms.length; i++) {
    const sr = secretRooms[i];
    if (sr !== undefined) {
      addStaticPoiIndex(occupied, width, height, sr.pos);
    }
  }

  return occupied;
}

function findRoomWalkableAnchor(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  room: SafeRoomSnapshot,
  occupiedPoiIndices: ReadonlySet<number>,
  reachableDist: Int32Array | null = null,
  illuminatesBossOrSpawn?: (idx: number) => boolean,
  blockedMask: Uint8Array | null = null,
  scanBudget?: RoomTileScanBudget,
): Point | null {
  const { width, height, tiles, tilesSnapshotted } = grid;
  if (scanBudget !== undefined) {
    if (scanBudget.remaining <= 0) {
      return null;
    }
    scanBudget.remaining -= 1;
  }
  const isBlockedIdx = (idx: number): boolean =>
    blockedMask !== null && blockedMask[idx] === 1;
  const isReachableIdx = (idx: number): boolean =>
    reachableDist === null || (reachableDist[idx] ?? -1) >= 0;
  const isLitIdx = (idx: number): boolean =>
    illuminatesBossOrSpawn !== undefined && illuminatesBossOrSpawn(idx);

  const validCenter =
    room.center !== null &&
    isPointInBounds(width, height, room.center) &&
    isWalkableAt(floor, room.center.x, room.center.y, grid)
      ? room.center
      : null;
  const rawCenterIdx =
    validCenter !== null ? validCenter.y * width + validCenter.x : -1;
  const hasWalkableCenter = validCenter !== null && !isBlockedIdx(rawCenterIdx);
  const centerIdx = hasWalkableCenter ? rawCenterIdx : -1;
  const centerReachable = hasWalkableCenter && isReachableIdx(centerIdx);
  const centerIsPoi =
    hasWalkableCenter &&
    (occupiedPoiIndices.has(centerIdx) ||
      readSafeTileAtIndex(tiles, centerIdx) === 'stairs_down');
  const centerIsLit = hasWalkableCenter && isLitIdx(centerIdx);
  if (
    hasWalkableCenter &&
    validCenter !== null &&
    !centerIsPoi &&
    !centerIsLit &&
    centerReachable
  ) {
    return { x: validCenter.x + 0, y: validCenter.y + 0 };
  }
  if (!hasFiniteRoomBounds(room)) {
    return hasWalkableCenter && validCenter !== null
      ? { x: validCenter.x + 0, y: validCenter.y + 0 }
      : null;
  }

  const minX = Math.max(0, Math.floor(room.x));
  const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
  const minY = Math.max(0, Math.floor(room.y));
  const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
  if (!(minX <= maxX && minY <= maxY)) {
    return hasWalkableCenter && validCenter !== null
      ? { x: validCenter.x + 0, y: validCenter.y + 0 }
      : null;
  }

  const centerX = room.center !== null ? room.center.x : Number.NaN;
  const centerY = room.center !== null ? room.center.y : Number.NaN;
  const targetX = Number.isFinite(centerX)
    ? centerX
    : minX + Math.floor((maxX - minX) / 2);
  const targetY = Number.isFinite(centerY)
    ? centerY
    : minY + Math.floor((maxY - minY) / 2);

  // Strict anchor priority tiers (lower is better):
  //   bit 2: reachable from playerPos (0 = reachable, 4 = unreachable)
  //   bit 1: non-POI / non-stairs tile (0 = free, 2 = static POI / stairs)
  //   bit 0: outside Boss/Spawn light sightline (0 = unlit, 1 = lit)
  const computeTier = (
    reachable: boolean,
    isPoi: boolean,
    isLit: boolean,
  ): number => (reachable ? 0 : 4) + (isPoi ? 2 : 0) + (isLit ? 1 : 0);

  let bestPoint: Point | null =
    hasWalkableCenter && validCenter !== null
      ? { x: validCenter.x + 0, y: validCenter.y + 0 }
      : null;
  let bestTier = hasWalkableCenter
    ? computeTier(centerReachable, centerIsPoi, centerIsLit)
    : 8;
  let bestDist = hasWalkableCenter ? 0 : Number.POSITIVE_INFINITY;

  if (scanBudget !== undefined) {
    const roomArea = (maxX - minX + 1) * (maxY - minY + 1);
    if (scanBudget.remaining < roomArea) {
      return bestPoint;
    }
    scanBudget.remaining -= roomArea;
  }

  for (let y = minY; y <= maxY; y++) {
    const rowOff = y * width;
    const dy = Math.abs(y - targetY);
    for (let x = minX; x <= maxX; x++) {
      const idx = rowOff + x;
      if (
        tilesSnapshotted
          ? tiles[idx] === 'wall'
          : !isWalkableAt(floor, x, y, grid)
      ) {
        continue;
      }
      if (isBlockedIdx(idx)) {
        continue;
      }
      const d = Math.abs(x - targetX) + dy;
      const isPoi =
        occupiedPoiIndices.has(idx) ||
        (tilesSnapshotted
          ? tiles[idx] === 'stairs_down'
          : readSafeTileAtIndex(tiles, idx) === 'stairs_down');
      const reachable = isReachableIdx(idx);
      const baseTier = (reachable ? 0 : 4) + (isPoi ? 2 : 0);
      if (baseTier > bestTier || (baseTier === bestTier && d >= bestDist)) {
        continue;
      }
      const isLit = isLitIdx(idx);
      const tier = baseTier + (isLit ? 1 : 0);
      if (tier < bestTier || (tier === bestTier && d < bestDist)) {
        bestTier = tier;
        bestDist = d;
        bestPoint = { x: x + 0, y: y + 0 };
      }
    }
  }

  return bestPoint;
}

interface AnchorPairSelection {
  readonly startIdx: number;
  readonly goalIdx: number;
  readonly route: readonly Point[];
}

function selectLongestConnectedAnchorPair(
  grid: ValidGridSnapshot,
  anchorIndices: readonly number[],
  excludedIndices: ReadonlySet<number>,
  blockedMask?: Uint8Array,
  occupiedRouteTiles?: Uint8Array,
  referenceDistMask?: Uint8Array,
  searchBudget?: PatrolSearchBudget,
): AnchorPairSelection | null {
  const width = grid.width;
  const totalTiles = width * grid.height;
  const candidates = prepareBoundedAnchorCandidates(
    anchorIndices,
    excludedIndices,
    blockedMask,
    totalTiles,
  );
  if (candidates.length < 2) {
    return null;
  }

  const useReferenceDist =
    occupiedRouteTiles === undefined &&
    referenceDistMask !== undefined &&
    candidates.length > 2;
  const searchWorkPerCall =
    occupiedRouteTiles !== undefined ? totalTiles * 2 : totalTiles;
  const startPairCount = candidates.length - 1;
  const estCostPerStart =
    occupiedRouteTiles !== undefined
      ? searchWorkPerCall
      : totalTiles * (useReferenceDist ? 2 : 1);
  let maxStarts = startPairCount;
  if (searchBudget !== undefined) {
    const affordable = Math.floor(
      searchBudget.remainingTileWork / Math.max(1, estCostPerStart),
    );
    maxStarts =
      affordable > 0
        ? affordable
        : searchBudget.remainingTileWork >= searchWorkPerCall
          ? 1
          : 0;
  }
  const startOrdinals = strideStartOrdinals(startPairCount, maxStarts);
  if (startOrdinals.length === 0) {
    return null;
  }

  let bestUnique = -1;
  let bestRankDist = 0;
  let bestDist =
    occupiedRouteTiles !== undefined || useReferenceDist
      ? Number.MAX_SAFE_INTEGER
      : 0;
  let bestStart = -1;
  let bestGoal = -1;
  let bestParent: Int32Array | null = null;

  for (let s = 0; s < startOrdinals.length; s++) {
    const i = startOrdinals[s];
    if (i === undefined) {
      continue;
    }
    const startIdx = candidates[i];
    if (startIdx === undefined) {
      continue;
    }
    if (blockedMask !== undefined && blockedMask[startIdx] === 1) {
      continue;
    }
    if (!tryConsumePatrolSearchBudget(searchBudget, searchWorkPerCall)) {
      break;
    }
    const weighted =
      occupiedRouteTiles !== undefined
        ? runWalkableWeightedSearch(
            grid,
            startIdx,
            occupiedRouteTiles,
            blockedMask,
          )
        : null;
    const bfs =
      weighted === null
        ? runWalkableBfs(grid, startIdx, blockedMask)
        : null;
    const stepLookup = weighted !== null ? weighted.steps : bfs?.dist;
    const parentLookup = weighted !== null ? weighted.parent : bfs?.parent;
    if (stepLookup === undefined || parentLookup === undefined) {
      continue;
    }
    let refDistLookup: Int32Array | null = null;
    let refDistAttempted = false;
    for (let j = i + 1; j < candidates.length; j++) {
      const goalIdx = candidates[j];
      if (goalIdx === undefined) {
        continue;
      }
      const d = stepLookup[goalIdx] ?? -1;
      if (d <= 0) {
        continue;
      }
      const uniqueTiles =
        weighted !== null
          ? computeWeightedPathUniqueCount(weighted, goalIdx)
          : -1;
      if (occupiedRouteTiles !== undefined) {
        const pathTileCount = d + 1;
        if (
          uniqueTiles < MIN_LANTERN2_UNIQUE_TILES ||
          uniqueTiles * 20 < pathTileCount * 7
        ) {
          continue;
        }
      }
      let rankDist = d;
      if (useReferenceDist && referenceDistMask !== undefined) {
        if (!refDistAttempted) {
          refDistAttempted = true;
          if (tryConsumePatrolSearchBudget(searchBudget, totalTiles)) {
            refDistLookup = runWalkableDistBfs(
              grid,
              startIdx,
              referenceDistMask,
            );
          }
        }
        const refD = refDistLookup !== null ? (refDistLookup[goalIdx] ?? -1) : -1;
        if (refD > 0) {
          rankDist = refD;
        }
      }
      const isBetter =
        occupiedRouteTiles !== undefined
          ? uniqueTiles > bestUnique ||
            (uniqueTiles === bestUnique &&
              (d < bestDist ||
                (d === bestDist &&
                  (startIdx < bestStart ||
                    (startIdx === bestStart && goalIdx < bestGoal)))))
          : useReferenceDist
            ? rankDist > bestRankDist ||
              (rankDist === bestRankDist &&
                (d < bestDist ||
                  (d === bestDist &&
                    (startIdx < bestStart ||
                      (startIdx === bestStart && goalIdx < bestGoal)))))
            : d > bestDist ||
              (d === bestDist &&
                (startIdx < bestStart ||
                  (startIdx === bestStart && goalIdx < bestGoal)));
      if (isBetter) {
        bestUnique = uniqueTiles;
        bestRankDist = rankDist;
        bestDist = d;
        bestStart = startIdx;
        bestGoal = goalIdx;
        bestParent = parentLookup;
      }
    }
  }

  if (bestParent === null || bestStart === -1 || bestGoal === -1) {
    return null;
  }

  const path = reconstructPathFromBfs(width, bestParent, bestStart, bestGoal);
  const route = buildClosedBackAndForthRoute(path);
  if (route.length < 2) {
    return null;
  }

  return {
    startIdx: bestStart,
    goalIdx: bestGoal,
    route,
  };
}

function isOrthogonallyAdjacentToMask(
  width: number,
  height: number,
  idx: number,
  mask: Uint8Array,
): boolean {
  const x = idx % width;
  const y = (idx - x) / width;
  for (const [dx, dy] of CARDINAL_DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    if (mask[ny * width + nx] === 1) {
      return true;
    }
  }
  return false;
}

function buildNonSpawnBossRoomOwnerMap(
  isBossFloor: boolean,
  grid: ValidGridSnapshot,
  sortedRooms: readonly SafeRoomSnapshot[],
): Int32Array {
  const { width, height } = grid;
  const total = width * height;
  const roomOwnerByTile = new Int32Array(total).fill(-1);
  const scanBudget = createRoomTileScanBudget(total);
  for (let roomOrd = 0; roomOrd < sortedRooms.length; roomOrd++) {
    const room = sortedRooms[roomOrd];
    if (room === undefined) {
      continue;
    }
    const isBossRoom = isBossFloor && room.kind === 'stairs';
    if (room.kind === 'spawn' || isBossRoom || !hasFiniteRoomBounds(room)) {
      continue;
    }
    const minX = Math.max(0, Math.floor(room.x));
    const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
    const minY = Math.max(0, Math.floor(room.y));
    const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
    if (minX > maxX || minY > maxY) {
      continue;
    }
    const roomArea = (maxX - minX + 1) * (maxY - minY + 1);
    if (scanBudget.remaining < roomArea) {
      break;
    }
    scanBudget.remaining -= roomArea;
    for (let y = minY; y <= maxY; y++) {
      const rowOffset = y * width;
      for (let x = minX; x <= maxX; x++) {
        roomOwnerByTile[rowOffset + x] = roomOrd;
      }
    }
  }
  return roomOwnerByTile;
}

function selectSingleComponentNonSpawnRoute(
  isBossFloor: boolean,
  grid: ValidGridSnapshot,
  sortedRooms: readonly SafeRoomSnapshot[],
  anchorPool: readonly number[],
  usedEndpoints: ReadonlySet<number>,
  occupiedPoiIndices: ReadonlySet<number>,
  avoidBossAndSpawnMask: Uint8Array,
  avoidBossAndSpawnBlockedMask: Uint8Array,
  avoidBossSpawnAndLightMask: Uint8Array,
  reachableDist: Int32Array | null,
  illuminatesBossOrSpawn: (idx: number) => boolean,
  searchBudget?: PatrolSearchBudget,
): AnchorPairSelection | null {
  const { width, height, tiles, tilesSnapshotted } = grid;
  const total = width * height;
  const eligibleStarts = prepareBoundedAnchorCandidates(
    anchorPool,
    usedEndpoints,
    avoidBossAndSpawnBlockedMask,
    total,
  );
  if (eligibleStarts.length < 2) {
    return null;
  }
  if (searchBudget !== undefined && searchBudget.remainingTileWork < total) {
    return null;
  }

  const roomOwnerByTile = buildNonSpawnBossRoomOwnerMap(
    isBossFloor,
    grid,
    sortedRooms,
  );

  const runStage = (
    searchBlockedMask: Uint8Array,
    requireOutsideStartRoom: boolean,
    excludeAdjacentAndLitGoals: boolean,
  ): AnchorPairSelection | null => {
    if (searchBudget !== undefined && searchBudget.remainingTileWork < total) {
      return null;
    }
    const rawStageStarts = eligibleStarts.filter(
      (idx) => searchBlockedMask[idx] !== 1,
    );
    if (rawStageStarts.length === 0) {
      return null;
    }
    const maxStageStarts =
      searchBudget !== undefined
        ? Math.floor(searchBudget.remainingTileWork / Math.max(1, total))
        : rawStageStarts.length;
    const stageStarts = strideSortedIndices(rawStageStarts, maxStageStarts);
    if (stageStarts.length === 0) {
      return null;
    }

    const candidateGoals: number[] = [];
    for (let idx = 0; idx < total; idx++) {
      if (searchBlockedMask[idx] === 1) {
        continue;
      }
      if (reachableDist !== null && (reachableDist[idx] ?? -1) < 0) {
        continue;
      }
      const tile = tilesSnapshotted
        ? tiles[idx]
        : readSafeTileAtIndex(tiles, idx);
      if (
        (tilesSnapshotted ? tile === 'wall' : isWallOrMissingTile(tile)) ||
        tile === 'stairs_down'
      ) {
        continue;
      }
      if (occupiedPoiIndices.has(idx)) {
        continue;
      }
      if (tile !== 'corridor' && (roomOwnerByTile[idx] ?? -1) < 0) {
        continue;
      }
      if (
        excludeAdjacentAndLitGoals &&
        (isOrthogonallyAdjacentToMask(
          width,
          height,
          idx,
          avoidBossAndSpawnMask,
        ) ||
          illuminatesBossOrSpawn(idx))
      ) {
        continue;
      }
      candidateGoals.push(idx);
    }
    if (candidateGoals.length === 0) {
      return null;
    }

    let bestGoalLit = 2;
    let bestDist = 0;
    let bestStart = -1;
    let bestGoal = -1;
    let bestParent: Int32Array | null = null;

    for (const startIdx of stageStarts) {
      if (searchBlockedMask[startIdx] === 1) {
        continue;
      }
      if (!tryConsumePatrolSearchBudget(searchBudget, total)) {
        break;
      }
      const bfs = runWalkableBfs(grid, startIdx, searchBlockedMask);
      const startRoomOrd = roomOwnerByTile[startIdx] ?? -1;
      for (const goalIdx of candidateGoals) {
        if (goalIdx === startIdx) {
          continue;
        }
        if (
          requireOutsideStartRoom &&
          startRoomOrd >= 0 &&
          roomOwnerByTile[goalIdx] === startRoomOrd
        ) {
          continue;
        }
        const d = bfs.dist[goalIdx] ?? -1;
        if (d < MIN_SINGLE_COMPONENT_PATROL_STEPS) {
          continue;
        }
        const goalLit = illuminatesBossOrSpawn(goalIdx) ? 1 : 0;
        const isBetter =
          goalLit < bestGoalLit ||
          (goalLit === bestGoalLit &&
            (d > bestDist ||
              (d === bestDist &&
                (startIdx < bestStart ||
                  (startIdx === bestStart && goalIdx < bestGoal)))));
        if (isBetter) {
          bestGoalLit = goalLit;
          bestDist = d;
          bestStart = startIdx;
          bestGoal = goalIdx;
          bestParent = bfs.parent;
        }
      }
    }

    if (bestParent === null || bestStart === -1 || bestGoal === -1) {
      return null;
    }
    const path = reconstructPathFromBfs(width, bestParent, bestStart, bestGoal);
    const route = buildClosedBackAndForthRoute(path);
    if (route.length < 2) {
      return null;
    }
    return {
      startIdx: bestStart,
      goalIdx: bestGoal,
      route,
    };
  };

  return (
    runStage(avoidBossSpawnAndLightMask, true, true) ??
    runStage(avoidBossAndSpawnBlockedMask, true, true) ??
    runStage(avoidBossAndSpawnBlockedMask, true, false) ??
    runStage(avoidBossAndSpawnBlockedMask, false, false)
  );
}

function selectSpawnPenalizedAnchorPair(
  grid: ValidGridSnapshot,
  anchorIndices: readonly number[],
  excludedIndices: ReadonlySet<number>,
  spawnPenaltyMask: Uint8Array,
  playerPosIdx: number,
  hardBlockedMask?: Uint8Array,
  searchBudget?: PatrolSearchBudget,
): AnchorPairSelection | null {
  const { width, height } = grid;
  const total = width * height;
  const candidates = prepareBoundedAnchorCandidates(
    anchorIndices,
    excludedIndices,
    hardBlockedMask,
    total,
  );
  if (candidates.length < 2) {
    return null;
  }

  const searchWorkPerCall = total * 2;
  const searchWithMask = (
    blockedMask: Uint8Array | undefined,
  ): AnchorPairSelection | null => {
    if (
      searchBudget !== undefined &&
      searchBudget.remainingTileWork < searchWorkPerCall
    ) {
      return null;
    }
    const stageCandidates =
      blockedMask === hardBlockedMask
        ? candidates
        : candidates.filter(
            (idx) => blockedMask === undefined || blockedMask[idx] !== 1,
          );
    if (stageCandidates.length < 2) {
      return null;
    }
    const startPairCount = stageCandidates.length - 1;
    const maxStarts =
      searchBudget !== undefined
        ? Math.floor(
            searchBudget.remainingTileWork / Math.max(1, searchWorkPerCall),
          )
        : startPairCount;
    const startOrdinals = strideStartOrdinals(startPairCount, maxStarts);
    if (startOrdinals.length === 0) {
      return null;
    }

    const trackPlayerIdx =
      playerPosIdx >= 0 &&
      playerPosIdx < total &&
      (blockedMask === undefined || blockedMask[playerPosIdx] !== 1)
        ? playerPosIdx
        : -1;

    let bestPlayerHits = 2;
    let bestSpawnHits = Number.MAX_SAFE_INTEGER;
    let bestDist = 0;
    let bestStart = -1;
    let bestGoal = -1;
    let bestParent: Int32Array | null = null;

    for (let s = 0; s < startOrdinals.length; s++) {
      const i = startOrdinals[s];
      if (i === undefined) {
        continue;
      }
      const startIdx = stageCandidates[i];
      if (startIdx === undefined) {
        continue;
      }
      if (blockedMask !== undefined && blockedMask[startIdx] === 1) {
        continue;
      }
      if (!tryConsumePatrolSearchBudget(searchBudget, searchWorkPerCall)) {
        break;
      }
      const weighted = runWalkableWeightedSearch(
        grid,
        startIdx,
        spawnPenaltyMask,
        blockedMask,
        SPAWN_AVOID_PATROL_TILE_COST,
        trackPlayerIdx,
      );
      for (let j = i + 1; j < stageCandidates.length; j++) {
        const goalIdx = stageCandidates[j];
        if (goalIdx === undefined) {
          continue;
        }
        const d = weighted.steps[goalIdx] ?? -1;
        if (d <= 0) {
          continue;
        }
        const playerHits =
          weighted.hasTarget !== null && weighted.hasTarget[goalIdx] === 1
            ? 1
            : 0;
        const spawnHits = computeWeightedPathMaskHits(weighted, goalIdx);
        const isBetter =
          playerHits < bestPlayerHits ||
          (playerHits === bestPlayerHits &&
            (spawnHits < bestSpawnHits ||
              (spawnHits === bestSpawnHits &&
                (d > bestDist ||
                  (d === bestDist &&
                    (startIdx < bestStart ||
                      (startIdx === bestStart && goalIdx < bestGoal)))))));
        if (isBetter) {
          bestPlayerHits = playerHits;
          bestSpawnHits = spawnHits;
          bestDist = d;
          bestStart = startIdx;
          bestGoal = goalIdx;
          bestParent = weighted.parent;
        }
      }
    }

    if (bestParent === null || bestStart === -1 || bestGoal === -1) {
      return null;
    }

    const path = reconstructPathFromBfs(width, bestParent, bestStart, bestGoal);
    const route = buildClosedBackAndForthRoute(path);
    if (route.length < 2) {
      return null;
    }

    return {
      startIdx: bestStart,
      goalIdx: bestGoal,
      route,
    };
  };

  if (playerPosIdx >= 0 && playerPosIdx < total) {
    const hardAndPlayerMask =
      hardBlockedMask !== undefined
        ? new Uint8Array(hardBlockedMask)
        : new Uint8Array(total);
    hardAndPlayerMask[playerPosIdx] = 1;
    const withoutPlayer = searchWithMask(hardAndPlayerMask);
    if (withoutPlayer !== null) {
      return withoutPlayer;
    }
  }

  return searchWithMask(hardBlockedMask);
}

function selectSecondaryLanternRoute(
  isBossFloor: boolean,
  grid: ValidGridSnapshot,
  sortedRooms: readonly SafeRoomSnapshot[],
  anchorPool: readonly number[],
  usedEndpoints: ReadonlySet<number>,
  firstSelectionStartIdx: number,
  occupiedRouteTiles: Uint8Array,
  occupiedPoiIndices: ReadonlySet<number>,
  avoidBossAndSpawnMask: Uint8Array | undefined,
  baseBlockedMask: Uint8Array | undefined,
  avoidBossSpawnAndLightMask: Uint8Array | undefined,
  reachableDist: Int32Array | null,
  illuminatesBossOrSpawn: (idx: number) => boolean,
  searchBudget?: PatrolSearchBudget,
): AnchorPairSelection | null {
  const { width, height, tiles, tilesSnapshotted } = grid;
  const total = width * height;
  const rawUnusedStarts = prepareBoundedAnchorCandidates(
    anchorPool,
    usedEndpoints,
    baseBlockedMask,
    total,
  );

  // Determine eligible secondary start anchors:
  // - >= 3 unused non-spawn/non-boss anchors (>= 5 non-spawn/non-boss rooms): all eligible.
  // - 2 unused anchors on >= 6-room floors:
  //   * If both unused anchors share Lantern 1's Boss/Spawn-free component (>= 4 connected
  //     non-spawn/non-boss rooms), both are eligible.
  //   * Otherwise, only unused anchors in a separate Boss/Spawn-free component from Lantern 1
  //     (completely unpatrolled wings) are eligible — keeping 3-connected + 1-alcove fixtures
  //     like `buildMultiRoomFloor(3)` single-lantern when the alcove sits right behind Boss Hall.
  let validRoomCount = 0;
  for (const room of sortedRooms) {
    if (
      hasFiniteRoomBounds(room) &&
      Math.max(0, Math.floor(room.x)) <=
        Math.min(width - 1, Math.floor(room.x + room.width) - 1) &&
      Math.max(0, Math.floor(room.y)) <=
        Math.min(height - 1, Math.floor(room.y + room.height) - 1)
    ) {
      validRoomCount += 1;
    }
  }

  let eligibleStarts: readonly number[];
  if (rawUnusedStarts.length >= 3) {
    eligibleStarts = rawUnusedStarts;
  } else if (rawUnusedStarts.length === 2 && validRoomCount >= 6) {
    const l1CompDist = runWalkableDistBfs(
      grid,
      firstSelectionStartIdx,
      baseBlockedMask,
    );
    const inL1Comp = rawUnusedStarts.filter(
      (idx) => (l1CompDist[idx] ?? -1) >= 0,
    );
    const outsideL1Comp = rawUnusedStarts.filter(
      (idx) => (l1CompDist[idx] ?? -1) < 0,
    );
    eligibleStarts = inL1Comp.length >= 2 ? rawUnusedStarts : outsideL1Comp;
    if (eligibleStarts.length === 0) {
      return null;
    }
  } else {
    return null;
  }

  const searchWorkPerCall = total * 2;
  if (
    searchBudget !== undefined &&
    searchBudget.remainingTileWork < searchWorkPerCall
  ) {
    return null;
  }

  const roomOwnerByTile = buildNonSpawnBossRoomOwnerMap(
    isBossFloor,
    grid,
    sortedRooms,
  );
  const anchorSet = new Set<number>(anchorPool);

  const searchWithMask = (
    searchBlockedMask: Uint8Array | undefined,
  ): AnchorPairSelection | null => {
    if (
      searchBudget !== undefined &&
      searchBudget.remainingTileWork < searchWorkPerCall
    ) {
      return null;
    }
    const rawStageStarts =
      searchBlockedMask === undefined
        ? eligibleStarts
        : eligibleStarts.filter((idx) => searchBlockedMask[idx] !== 1);
    if (rawStageStarts.length === 0) {
      return null;
    }
    const maxStageStarts =
      searchBudget !== undefined
        ? Math.floor(
            searchBudget.remainingTileWork / Math.max(1, searchWorkPerCall),
          )
        : rawStageStarts.length;
    const stageStarts = strideSortedIndices(rawStageStarts, maxStageStarts);
    if (stageStarts.length === 0) {
      return null;
    }

    const secondaryGoals: number[] = [];
    for (let idx = 0; idx < total; idx++) {
      if (usedEndpoints.has(idx)) {
        continue;
      }
      if (searchBlockedMask !== undefined && searchBlockedMask[idx] === 1) {
        continue;
      }
      if (reachableDist !== null && (reachableDist[idx] ?? -1) < 0) {
        continue;
      }
      const tile = tilesSnapshotted
        ? tiles[idx]
        : readSafeTileAtIndex(tiles, idx);
      if (
        (tilesSnapshotted ? tile === 'wall' : isWallOrMissingTile(tile)) ||
        tile === 'stairs_down'
      ) {
        continue;
      }
      if (
        avoidBossAndSpawnMask !== undefined &&
        isOrthogonallyAdjacentToMask(width, height, idx, avoidBossAndSpawnMask)
      ) {
        continue;
      }
      if (illuminatesBossOrSpawn(idx)) {
        continue;
      }
      if (anchorSet.has(idx)) {
        secondaryGoals.push(idx);
        continue;
      }
      if (
        occupiedRouteTiles[idx] === 0 &&
        !occupiedPoiIndices.has(idx) &&
        (tile === 'corridor' || (roomOwnerByTile[idx] ?? -1) >= 0)
      ) {
        secondaryGoals.push(idx);
      }
    }
    if (secondaryGoals.length === 0) {
      return null;
    }

    let bestUnique = -1;
    let bestDist = Number.MAX_SAFE_INTEGER;
    let bestStart = -1;
    let bestGoal = -1;
    let bestParent: Int32Array | null = null;

    for (const startIdx of stageStarts) {
      if (searchBlockedMask !== undefined && searchBlockedMask[startIdx] === 1) {
        continue;
      }
      if (!tryConsumePatrolSearchBudget(searchBudget, searchWorkPerCall)) {
        break;
      }
      const startRoomOrd = roomOwnerByTile[startIdx] ?? -1;
      const weighted = runWalkableWeightedSearch(
        grid,
        startIdx,
        occupiedRouteTiles,
        searchBlockedMask,
      );
      for (const goalIdx of secondaryGoals) {
        if (goalIdx === startIdx) {
          continue;
        }
        if (startRoomOrd >= 0 && roomOwnerByTile[goalIdx] === startRoomOrd) {
          continue;
        }
        const d = weighted.steps[goalIdx] ?? -1;
        if (d <= 0) {
          continue;
        }
        const uniqueTiles = computeWeightedPathUniqueCount(weighted, goalIdx);
        const pathTileCount = d + 1;
        if (
          uniqueTiles < MIN_LANTERN2_UNIQUE_TILES ||
          uniqueTiles * 20 < pathTileCount * 7
        ) {
          continue;
        }
        const isBetter =
          uniqueTiles > bestUnique ||
          (uniqueTiles === bestUnique &&
            (d < bestDist ||
              (d === bestDist &&
                (startIdx < bestStart ||
                  (startIdx === bestStart && goalIdx < bestGoal)))));
        if (isBetter) {
          bestUnique = uniqueTiles;
          bestDist = d;
          bestStart = startIdx;
          bestGoal = goalIdx;
          bestParent = weighted.parent;
        }
      }
    }

    if (bestParent === null || bestStart === -1 || bestGoal === -1) {
      return null;
    }

    const path = reconstructPathFromBfs(width, bestParent, bestStart, bestGoal);
    const route = buildClosedBackAndForthRoute(path);
    if (route.length < 2) {
      return null;
    }

    return {
      startIdx: bestStart,
      goalIdx: bestGoal,
      route,
    };
  };

  if (avoidBossSpawnAndLightMask !== undefined) {
    const lightSafe = searchWithMask(avoidBossSpawnAndLightMask);
    if (lightSafe !== null) {
      return lightSafe;
    }
  }

  return searchWithMask(baseBlockedMask);
}

function hasWalkableCardinalNeighbor(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  x: number,
  y: number,
  blockedMask?: Uint8Array | null,
): boolean {
  const width = grid.width;
  for (const [dx, dy] of CARDINAL_DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (!isWalkableAt(floor, nx, ny, grid)) {
      continue;
    }
    if (
      blockedMask !== undefined &&
      blockedMask !== null &&
      blockedMask[ny * width + nx] === 1
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function findFallbackWalkableRoute(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  validPlayerPos: Point | null,
  unrevealedSecretMask: Uint8Array | null,
): readonly Point[] {
  const { width, height, tiles } = grid;
  const total = width * height;
  const isUnrevealedSecret = (idx: number): boolean =>
    unrevealedSecretMask !== null && unrevealedSecretMask[idx] === 1;

  // Prefer the connected walkable component containing `playerPos` (when valid, non-secret, and non-isolated).
  let seedIdx = -1;
  if (
    validPlayerPos !== null &&
    isWalkableAt(floor, validPlayerPos.x, validPlayerPos.y, grid)
  ) {
    const playerIdx = validPlayerPos.y * width + validPlayerPos.x;
    if (
      !isUnrevealedSecret(playerIdx) &&
      hasWalkableCardinalNeighbor(
        floor,
        grid,
        validPlayerPos.x,
        validPlayerPos.y,
        unrevealedSecretMask,
      )
    ) {
      seedIdx = playerIdx;
    }
  }

  // Otherwise pick the largest walkable connected component of size >= 2 (deterministic scanline tie-break),
  // strictly excluding unrevealed secret room chambers.
  if (seedIdx === -1) {
    const visited = new Uint8Array(total);
    let bestComponentSize = 1;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const startIdx = y * width + x;
        if (visited[startIdx] === 1 || isUnrevealedSecret(startIdx)) {
          continue;
        }
        const tile = readSafeTileAtIndex(tiles, startIdx);
        if (isWallOrMissingTile(tile)) {
          continue;
        }

        visited[startIdx] = 1;
        const queue: number[] = [startIdx];
        let head = 0;
        while (head < queue.length) {
          const cur = queue[head++];
          if (cur === undefined) {
            break;
          }
          const cx = cur % width;
          const cy = (cur - cx) / width;
          for (const [dx, dy] of CARDINAL_DIRS) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
              continue;
            }
            const nxt = ny * width + nx;
            if (visited[nxt] === 1 || isUnrevealedSecret(nxt)) {
              continue;
            }
            const nextTile = readSafeTileAtIndex(tiles, nxt);
            if (isWallOrMissingTile(nextTile)) {
              continue;
            }
            visited[nxt] = 1;
            queue.push(nxt);
          }
        }

        if (queue.length > bestComponentSize) {
          bestComponentSize = queue.length;
          seedIdx = startIdx;
        }
      }
    }
  }

  if (seedIdx === -1) {
    return [];
  }

  const bfsBlockedMask = unrevealedSecretMask ?? undefined;
  const bfs1 = runWalkableBfs(grid, seedIdx, bfsBlockedMask);
  let endA = seedIdx;
  let maxDist1 = -1;
  for (let idx = 0; idx < total; idx++) {
    const d = bfs1.dist[idx] ?? -1;
    if (d > maxDist1) {
      maxDist1 = d;
      endA = idx;
    }
  }

  const bfs2 = runWalkableBfs(grid, endA, bfsBlockedMask);
  let endB = endA;
  let maxDist2 = 0;
  for (let idx = 0; idx < total; idx++) {
    const d = bfs2.dist[idx] ?? -1;
    if (d > maxDist2) {
      maxDist2 = d;
      endB = idx;
    }
  }

  if (maxDist2 <= 0 || endA === endB) {
    return [];
  }

  const path = reconstructPathFromBfs(width, bfs2.parent, endA, endB);
  return buildClosedBackAndForthRoute(path);
}

/**
 * Deterministically creates 1 to 2 patrol lantern nodes on Floor 3 (`seal_court`),
 * or an empty array on all other floors.
 *
 * Every generated route is guaranteed to:
 * - Contain at least 2 walkable tiles (`tiles[idx] !== 'wall'`).
 * - Form a closed step-1 loop where consecutive points (including wrap-around)
 *   always have Manhattan distance === 1.
 */
export function createPatrolLanterns(floor: DungeonFloor): readonly PatrolLanternNode[] {
  const rawGrid = snapshotValidGrid(floor);
  if (rawGrid === null) {
    return [];
  }
  const profile = getFloorStructuralProfile(readSafeFloorIndex(floor));
  if (profile.patrolLanternLightRadius <= 0) {
    return [];
  }

  const { width, height } = rawGrid;
  const lightRadius = profile.patrolLanternLightRadius;

  // Single-snapshot all floor metadata upfront so throwing/flipping getters fail closed cleanly.
  const roomsSnap = snapshotSafeRoomsProp(floor);
  if (!roomsSnap.ok) {
    return [];
  }
  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return [];
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return [];
  }
  const isBossRead = tryReadProp(floor, 'isBossFloor');
  if (!isBossRead.ok) {
    return [];
  }
  const isBossFloor = isBossRead.value === true;

  // Single-pass normalized TileKind[] snapshot so isWalkableAt / runWalkableBfs /
  // illuminatesBossOrSpawn / computeVisible / weighted routing read every floor.tiles[i] <= 1x.
  const grid = snapshotGridTiles(rawGrid);
  const { tiles } = grid;

  // Deterministic room ordering independent of input array permutation.
  const sortedRooms = roomsSnap.rooms.slice().sort(compareRoomsDeterministic);

  // Prefer room anchors reachable from `playerPos` so disconnected secret alcoves
  // or walled-off interior room pockets cannot hijack patrol lantern placement away
  // from the playable dungeon component.
  const unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
    secretRoomsSnap.items,
    width,
    height,
  );
  const validPlayerPos = playerPosSnap.point;
  const validPlayerIdx =
    validPlayerPos !== null ? validPlayerPos.y * width + validPlayerPos.x : -1;
  const hasPlayablePlayerComponent =
    validPlayerPos !== null &&
    isWalkableAt(floor, validPlayerPos.x, validPlayerPos.y, grid) &&
    (unrevealedSecretMask === null ||
      unrevealedSecretMask[validPlayerIdx] !== 1) &&
    hasWalkableCardinalNeighbor(
      floor,
      grid,
      validPlayerPos.x,
      validPlayerPos.y,
      unrevealedSecretMask,
    );
  const playerDist =
    sortedRooms.length > 0 && hasPlayablePlayerComponent && validPlayerPos !== null
      ? runWalkableDistBfs(
          grid,
          validPlayerIdx,
          unrevealedSecretMask ?? undefined,
        )
      : null;

  // Build avoidance masks marking Boss Hall and Spawn Room interior tiles so room
  // anchor selection and patrol routing avoid Boss Halls and Spawn sightlines.
  const totalTiles = width * height;
  const avoidBossAndSpawnMask = new Uint8Array(totalTiles);
  const avoidBossOnlyMask = new Uint8Array(totalTiles);
  const spawnOnlyMask = new Uint8Array(totalTiles);
  const bossAndSpawnBoxes: GridBox[] = [];
  const bossOnlyBoxes: GridBox[] = [];
  const spawnOnlyBoxes: GridBox[] = [];
  const seenBossAndSpawnBoxKeys = new Set<string>();
  for (const room of sortedRooms) {
    const isBossRoom = isBossFloor && room.kind === 'stairs';
    const isSpawnRoom = room.kind === 'spawn';
    if ((!isBossRoom && !isSpawnRoom) || !hasFiniteRoomBounds(room)) {
      continue;
    }
    const minX = Math.max(0, Math.floor(room.x));
    const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
    const minY = Math.max(0, Math.floor(room.y));
    const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
    if (minX > maxX || minY > maxY) {
      continue;
    }
    const box: GridBox = { minX, maxX, minY, maxY };
    const boxKey = `${minX},${maxX},${minY},${maxY}`;
    if (!seenBossAndSpawnBoxKeys.has(boxKey)) {
      seenBossAndSpawnBoxKeys.add(boxKey);
      bossAndSpawnBoxes.push(box);
    }
    if (isBossRoom) {
      bossOnlyBoxes.push(box);
    }
    if (isSpawnRoom) {
      spawnOnlyBoxes.push(box);
    }
  }
  const hasAvoidedBossAndSpawn = fillBoxesIntoMask(
    width,
    height,
    bossAndSpawnBoxes,
    avoidBossAndSpawnMask,
  );
  const hasAvoidedBossOnly = fillBoxesIntoMask(
    width,
    height,
    bossOnlyBoxes,
    avoidBossOnlyMask,
  );
  const hasAvoidedSpawn = fillBoxesIntoMask(
    width,
    height,
    spawnOnlyBoxes,
    spawnOnlyMask,
  );

  const clampedLightRadius = Math.min(
    Math.max(0, Math.floor(lightRadius)),
    width + height,
  );
  const lightRadiusSq = lightRadius * lightRadius;
  const illuminatesBossOrSpawnCache = new Int8Array(totalTiles);
  illuminatesBossOrSpawnCache.fill(-1);
  const illuminatesBossOrSpawn = (idx: number): boolean => {
    if (!hasAvoidedBossAndSpawn || idx < 0 || idx >= totalTiles) {
      return false;
    }
    const cached = illuminatesBossOrSpawnCache[idx];
    if (cached !== undefined && cached !== -1) {
      return cached === 1;
    }
    if (avoidBossAndSpawnMask[idx] === 1) {
      illuminatesBossOrSpawnCache[idx] = 1;
      return true;
    }
    if (tiles[idx] === 'wall') {
      illuminatesBossOrSpawnCache[idx] = 0;
      return false;
    }
    const y = (idx / width) | 0;
    const x = idx - y * width;
    // Exact O(r) straight cardinal-ray sightline fast path: along col=0 (slope 0),
    // any tile reached through transparent tiles within clampedLightRadius is always visible.
    if (clampedLightRadius >= 1) {
      for (let d = 1; d <= clampedLightRadius && y - d >= 0; d++) {
        const nIdx = idx - d * width;
        if (avoidBossAndSpawnMask[nIdx] === 1) {
          illuminatesBossOrSpawnCache[idx] = 1;
          return true;
        }
        if (tiles[nIdx] === 'wall') {
          break;
        }
      }
      for (let d = 1; d <= clampedLightRadius && y + d < height; d++) {
        const nIdx = idx + d * width;
        if (avoidBossAndSpawnMask[nIdx] === 1) {
          illuminatesBossOrSpawnCache[idx] = 1;
          return true;
        }
        if (tiles[nIdx] === 'wall') {
          break;
        }
      }
      for (let d = 1; d <= clampedLightRadius && x - d >= 0; d++) {
        const nIdx = idx - d;
        if (avoidBossAndSpawnMask[nIdx] === 1) {
          illuminatesBossOrSpawnCache[idx] = 1;
          return true;
        }
        if (tiles[nIdx] === 'wall') {
          break;
        }
      }
      for (let d = 1; d <= clampedLightRadius && x + d < width; d++) {
        const nIdx = idx + d;
        if (avoidBossAndSpawnMask[nIdx] === 1) {
          illuminatesBossOrSpawnCache[idx] = 1;
          return true;
        }
        if (tiles[nIdx] === 'wall') {
          break;
        }
      }
    }
    const minX = Math.max(0, x - clampedLightRadius);
    const maxX = Math.min(width - 1, x + clampedLightRadius);
    const minY = Math.max(0, y - clampedLightRadius);
    const maxY = Math.min(height - 1, y + clampedLightRadius);
    let withinRadius = false;
    if (bossAndSpawnBoxes.length <= 16) {
      for (let i = 0; i < bossAndSpawnBoxes.length; i++) {
        const box = bossAndSpawnBoxes[i];
        if (box === undefined) {
          continue;
        }
        const dx =
          x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
        const dy =
          y < box.minY ? box.minY - y : y > box.maxY ? y - box.maxY : 0;
        if (dx * dx + dy * dy <= lightRadiusSq) {
          withinRadius = true;
          break;
        }
      }
    } else {
      for (let ry = minY; ry <= maxY && !withinRadius; ry++) {
        const dy = ry - y;
        const dySq = dy * dy;
        const rowOff = ry * width;
        for (let rx = minX; rx <= maxX; rx++) {
          if (avoidBossAndSpawnMask[rowOff + rx] === 1) {
            const dx = rx - x;
            if (dx * dx + dySq <= lightRadiusSq) {
              withinRadius = true;
              break;
            }
          }
        }
      }
    }
    if (!withinRadius) {
      illuminatesBossOrSpawnCache[idx] = 0;
      return false;
    }

    const subW = maxX - minX + 1;
    const subH = maxY - minY + 1;
    let lit = false;
    if (subW === width && subH === height) {
      const vis = computeVisible(
        width,
        height,
        tiles,
        { x, y },
        clampedLightRadius,
      );
      for (let i = 0; i < totalTiles; i++) {
        if (vis[i] === true && avoidBossAndSpawnMask[i] === 1) {
          lit = true;
          break;
        }
      }
    } else {
      const subTiles = new Array<TileKind>(subW * subH);
      for (let ly = 0; ly < subH; ly++) {
        const srcRowOffset = (minY + ly) * width + minX;
        const dstRowOffset = ly * subW;
        for (let lx = 0; lx < subW; lx++) {
          subTiles[dstRowOffset + lx] = tiles[srcRowOffset + lx] ?? 'wall';
        }
      }
      const vis = computeVisible(
        subW,
        subH,
        subTiles,
        { x: x - minX, y: y - minY },
        clampedLightRadius,
      );
      for (let ly = 0; ly < subH && !lit; ly++) {
        const vRowOff = ly * subW;
        const gRowOff = (minY + ly) * width + minX;
        for (let lx = 0; lx < subW; lx++) {
          if (
            vis[vRowOff + lx] === true &&
            avoidBossAndSpawnMask[gRowOff + lx] === 1
          ) {
            lit = true;
            break;
          }
        }
      }
    }
    illuminatesBossOrSpawnCache[idx] = lit ? 1 : 0;
    return lit;
  };

  const occupiedPoiIndices = collectStaticPoiIndicesSafe(
    floor,
    grid,
    secretRoomsSnap.items,
  );
  if (occupiedPoiIndices === null) {
    return [];
  }
  const nonSpawnAnchors: number[] = [];
  const spawnAnchors: number[] = [];
  const seenAnchors = new Set<number>();
  const anchorScanBudget = createRoomTileScanBudget(totalTiles);

  for (const room of sortedRooms) {
    const isAvoidedRoom =
      room.kind === 'spawn' || (isBossFloor && room.kind === 'stairs');
    const anchor = findRoomWalkableAnchor(
      floor,
      grid,
      room,
      occupiedPoiIndices,
      playerDist,
      !isAvoidedRoom && hasAvoidedBossAndSpawn
        ? illuminatesBossOrSpawn
        : undefined,
      unrevealedSecretMask,
      anchorScanBudget,
    );
    if (anchor === null) {
      continue;
    }
    const idx = anchor.y * width + anchor.x;
    if (seenAnchors.has(idx)) {
      continue;
    }
    seenAnchors.add(idx);
    if (isAvoidedRoom) {
      spawnAnchors.push(idx);
    } else {
      nonSpawnAnchors.push(idx);
    }
  }

  const allAnchors = [...nonSpawnAnchors, ...spawnAnchors];

  let reachableNonSpawnAnchors = nonSpawnAnchors;
  let reachableAllAnchors = allAnchors;
  if (playerDist !== null) {
    reachableNonSpawnAnchors = nonSpawnAnchors.filter(
      (idx) => (playerDist[idx] ?? -1) >= 0,
    );
    reachableAllAnchors = allAnchors.filter(
      (idx) => (playerDist[idx] ?? -1) >= 0,
    );
  }

  const usedEndpoints = new Set<number>();
  const lanterns: PatrolLanternNode[] = [];

  let cachedAvoidBossAndSpawnOrSecretMask: Uint8Array | null = null;
  const getAvoidBossAndSpawnOrSecretMask = (): Uint8Array => {
    if (unrevealedSecretMask === null) {
      return avoidBossAndSpawnMask;
    }
    if (cachedAvoidBossAndSpawnOrSecretMask !== null) {
      return cachedAvoidBossAndSpawnOrSecretMask;
    }
    const combined = new Uint8Array(avoidBossAndSpawnMask);
    for (let i = 0; i < totalTiles; i++) {
      if (unrevealedSecretMask[i] === 1) {
        combined[i] = 1;
      }
    }
    cachedAvoidBossAndSpawnOrSecretMask = combined;
    return combined;
  };

  let cachedAvoidBossOnlyOrSecretMask: Uint8Array | null = null;
  const getAvoidBossOnlyOrSecretMask = (): Uint8Array | undefined => {
    if (!hasAvoidedBossOnly) {
      return unrevealedSecretMask ?? undefined;
    }
    if (unrevealedSecretMask === null) {
      return avoidBossOnlyMask;
    }
    if (cachedAvoidBossOnlyOrSecretMask !== null) {
      return cachedAvoidBossOnlyOrSecretMask;
    }
    const combined = new Uint8Array(avoidBossOnlyMask);
    for (let i = 0; i < totalTiles; i++) {
      if (unrevealedSecretMask[i] === 1) {
        combined[i] = 1;
      }
    }
    cachedAvoidBossOnlyOrSecretMask = combined;
    return combined;
  };

  let cachedAvoidBossSpawnAndLightMask: Uint8Array | null = null;
  const getAvoidBossSpawnAndLightMask = (): Uint8Array => {
    if (cachedAvoidBossSpawnAndLightMask !== null) {
      return cachedAvoidBossSpawnAndLightMask;
    }
    const mask = new Uint8Array(getAvoidBossAndSpawnOrSecretMask());
    if (!hasAvoidedBossAndSpawn || clampedLightRadius <= 0) {
      cachedAvoidBossSpawnAndLightMask = mask;
      return mask;
    }

    let totalApronTiles = 0;
    for (let i = 0; i < bossAndSpawnBoxes.length; i++) {
      const box = bossAndSpawnBoxes[i];
      if (box === undefined) {
        continue;
      }
      const scanMinX = Math.max(0, box.minX - clampedLightRadius);
      const scanMaxX = Math.min(width - 1, box.maxX + clampedLightRadius);
      const scanMinY = Math.max(0, box.minY - clampedLightRadius);
      const scanMaxY = Math.min(height - 1, box.maxY + clampedLightRadius);
      const outerArea = (scanMaxX - scanMinX + 1) * (scanMaxY - scanMinY + 1);
      const innerArea = (box.maxX - box.minX + 1) * (box.maxY - box.minY + 1);
      totalApronTiles += Math.max(0, outerArea - innerArea);
    }

    if (totalApronTiles <= totalTiles) {
      const checkApronTile = (box: GridBox, x: number, y: number): void => {
        const idx = y * width + x;
        if (mask[idx] === 1 || tiles[idx] === 'wall') {
          return;
        }
        const dx =
          x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
        const dy =
          y < box.minY ? box.minY - y : y > box.maxY ? y - box.maxY : 0;
        if (dx * dx + dy * dy <= lightRadiusSq && illuminatesBossOrSpawn(idx)) {
          mask[idx] = 1;
        }
      };

      for (let i = 0; i < bossAndSpawnBoxes.length; i++) {
        const box = bossAndSpawnBoxes[i];
        if (box === undefined) {
          continue;
        }
        const scanMinX = Math.max(0, box.minX - clampedLightRadius);
        const scanMaxX = Math.min(width - 1, box.maxX + clampedLightRadius);
        const scanMinY = Math.max(0, box.minY - clampedLightRadius);
        const scanMaxY = Math.min(height - 1, box.maxY + clampedLightRadius);
        // Top strip
        for (let y = scanMinY; y < box.minY; y++) {
          for (let x = scanMinX; x <= scanMaxX; x++) {
            checkApronTile(box, x, y);
          }
        }
        // Bottom strip
        for (let y = box.maxY + 1; y <= scanMaxY; y++) {
          for (let x = scanMinX; x <= scanMaxX; x++) {
            checkApronTile(box, x, y);
          }
        }
        // Left & right strips alongside box interior
        for (let y = box.minY; y <= box.maxY; y++) {
          for (let x = scanMinX; x < box.minX; x++) {
            checkApronTile(box, x, y);
          }
          for (let x = box.maxX + 1; x <= scanMaxX; x++) {
            checkApronTile(box, x, y);
          }
        }
      }
    } else {
      const apronMask = buildChebyshevDilationMask(
        width,
        height,
        avoidBossAndSpawnMask,
        clampedLightRadius,
      );
      for (let idx = 0; idx < totalTiles; idx++) {
        if (
          apronMask[idx] === 1 &&
          mask[idx] === 0 &&
          tiles[idx] !== 'wall' &&
          illuminatesBossOrSpawn(idx)
        ) {
          mask[idx] = 1;
        }
      }
    }
    cachedAvoidBossSpawnAndLightMask = mask;
    return mask;
  };

  const selectTurn0RouteIndex = (
    route: readonly Point[],
    avoidOtherStart: Point | undefined,
  ): number => {
    const len = route.length;
    if (len < 2) {
      return 0;
    }
    const halfIndex = Math.floor(len / 2);
    const startPt = route[0];
    const oppPt = route[halfIndex];
    if (startPt === undefined || oppPt === undefined) {
      return 0;
    }
    const startIdx = startPt.y * width + startPt.x;
    const oppIdx = oppPt.y * width + oppPt.x;
    const startLit = illuminatesBossOrSpawn(startIdx);
    const oppLit = illuminatesBossOrSpawn(oppIdx);

    const isStaticPoiTile = (idx: number): boolean =>
      occupiedPoiIndices.has(idx) ||
      readSafeTileAtIndex(tiles, idx) === 'stairs_down';

    const startPoi = isStaticPoiTile(startIdx);
    if (avoidOtherStart === undefined) {
      if (!startLit && !startPoi) {
        return 0;
      }
      const oppPoi = isStaticPoiTile(oppIdx);
      if (!oppLit && !oppPoi) {
        return halfIndex;
      }
      let fallbackUnlitIdx = -1;
      let fallbackNonPoiIdx = -1;
      for (let i = 1; i < halfIndex; i++) {
        const pt = route[i];
        if (pt === undefined) {
          continue;
        }
        const idx = pt.y * width + pt.x;
        if (!illuminatesBossOrSpawn(idx)) {
          if (!isStaticPoiTile(idx)) {
            return i;
          }
          if (fallbackUnlitIdx === -1) {
            fallbackUnlitIdx = i;
          }
        } else if (
          fallbackNonPoiIdx === -1 &&
          startPoi &&
          oppPoi &&
          !isStaticPoiTile(idx)
        ) {
          fallbackNonPoiIdx = i;
        }
      }
      if (!startLit) {
        return 0;
      }
      if (!oppLit) {
        return halfIndex;
      }
      if (fallbackUnlitIdx !== -1) {
        return fallbackUnlitIdx;
      }
      if (!startPoi) {
        return 0;
      }
      if (!oppPoi) {
        return halfIndex;
      }
      return fallbackNonPoiIdx !== -1 ? fallbackNonPoiIdx : 0;
    }

    const oppPoi = isStaticPoiTile(oppIdx);
    const startClean = !startLit && !startPoi;
    const oppClean = !oppLit && !oppPoi;
    const startDistinct =
      startPt.x !== avoidOtherStart.x || startPt.y !== avoidOtherStart.y;
    const oppDistinct =
      oppPt.x !== avoidOtherStart.x || oppPt.y !== avoidOtherStart.y;
    const distStart =
      Math.abs(startPt.x - avoidOtherStart.x) +
      Math.abs(startPt.y - avoidOtherStart.y);
    const distOpp =
      Math.abs(oppPt.x - avoidOtherStart.x) +
      Math.abs(oppPt.y - avoidOtherStart.y);

    if (startClean && oppClean) {
      if (startDistinct && !oppDistinct) {
        return 0;
      }
      if (oppDistinct && !startDistinct) {
        return halfIndex;
      }
      if (startDistinct && oppDistinct) {
        return distOpp > distStart ? halfIndex : 0;
      }
    }
    if (startClean && !oppClean && startDistinct) {
      return 0;
    }
    if (!startClean && oppClean && oppDistinct) {
      return halfIndex;
    }

    let bestIdx = -1;
    let bestDistinct = -1;
    let bestNonPoi = -1;
    let bestDist = -1;
    let bestLitIdx = -1;
    let bestLitDistinct = -1;
    let bestLitNonPoi = -1;
    let bestLitDist = -1;
    for (let i = 0; i <= halfIndex; i++) {
      const pt = route[i];
      if (pt === undefined) {
        continue;
      }
      const idx = pt.y * width + pt.x;
      const distinct =
        pt.x !== avoidOtherStart.x || pt.y !== avoidOtherStart.y ? 1 : 0;
      const nonPoi = isStaticPoiTile(idx) ? 0 : 1;
      const dist =
        Math.abs(pt.x - avoidOtherStart.x) + Math.abs(pt.y - avoidOtherStart.y);
      if (illuminatesBossOrSpawn(idx)) {
        if (
          distinct > bestLitDistinct ||
          (distinct === bestLitDistinct &&
            (nonPoi > bestLitNonPoi ||
              (nonPoi === bestLitNonPoi && dist > bestLitDist)))
        ) {
          bestLitDistinct = distinct;
          bestLitNonPoi = nonPoi;
          bestLitDist = dist;
          bestLitIdx = i;
        }
        continue;
      }
      if (
        distinct > bestDistinct ||
        (distinct === bestDistinct &&
          (nonPoi > bestNonPoi || (nonPoi === bestNonPoi && dist > bestDist)))
      ) {
        bestDistinct = distinct;
        bestNonPoi = nonPoi;
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1 && bestDistinct === 1) {
      return bestIdx;
    }
    if (!startPoi && !oppPoi) {
      if (oppDistinct && (!startDistinct || distOpp > distStart)) {
        return halfIndex;
      }
      return startDistinct ? 0 : distOpp > distStart ? halfIndex : 0;
    }
    if (!startPoi && startDistinct) {
      return 0;
    }
    if (!oppPoi && oppDistinct) {
      return halfIndex;
    }
    if (bestLitIdx !== -1 && bestLitDistinct === 1) {
      return bestLitIdx;
    }
    if (oppDistinct && (!startDistinct || distOpp > distStart)) {
      return halfIndex;
    }
    return startDistinct ? 0 : distOpp > distStart ? halfIndex : 0;
  };

  const selectWithRoomAvoidance = (
    pool: readonly number[],
    occupiedRouteTiles?: Uint8Array,
    allowBossFallback = true,
    allowSpawnFallback = true,
    reachableFilter: Int32Array | null = null,
    searchBudget?: PatrolSearchBudget,
  ): AnchorPairSelection | null => {
    let unusedPoolCount = 0;
    for (let i = 0; i < pool.length; i++) {
      const idx = pool[i];
      if (idx !== undefined && !usedEndpoints.has(idx)) {
        unusedPoolCount += 1;
        if (unusedPoolCount >= 2) {
          break;
        }
      }
    }
    if (unusedPoolCount < 2) {
      return null;
    }
    if (hasAvoidedBossAndSpawn) {
      const avoidBossAndSpawnOrSecretMask = getAvoidBossAndSpawnOrSecretMask();
      const avoidedLightAndRooms = selectLongestConnectedAnchorPair(
        grid,
        pool,
        usedEndpoints,
        getAvoidBossSpawnAndLightMask(),
        occupiedRouteTiles,
        occupiedRouteTiles === undefined
          ? avoidBossAndSpawnOrSecretMask
          : undefined,
        searchBudget,
      );
      if (avoidedLightAndRooms !== null) {
        return avoidedLightAndRooms;
      }
      const avoidedBoth = selectLongestConnectedAnchorPair(
        grid,
        pool,
        usedEndpoints,
        avoidBossAndSpawnOrSecretMask,
        occupiedRouteTiles,
        undefined,
        searchBudget,
      );
      if (avoidedBoth !== null) {
        return avoidedBoth;
      }
      // When Boss/Spawn rooms partition >= 2 non-spawn/non-boss anchors into isolated
      // components for Lantern 1, try a strict Boss/Spawn-free single-component patrol
      // route before relaxing `avoidBossAndSpawnMask` to traverse Spawn Room.
      if (occupiedRouteTiles === undefined && allowSpawnFallback) {
        const singleComponentRoute = selectSingleComponentNonSpawnRoute(
          isBossFloor,
          grid,
          sortedRooms,
          pool,
          usedEndpoints,
          occupiedPoiIndices,
          avoidBossAndSpawnMask,
          avoidBossAndSpawnOrSecretMask,
          getAvoidBossSpawnAndLightMask(),
          reachableFilter,
          illuminatesBossOrSpawn,
          searchBudget,
        );
        if (singleComponentRoute !== null) {
          return singleComponentRoute;
        }
      }
    }
    if (
      hasAvoidedSpawn &&
      allowSpawnFallback &&
      occupiedRouteTiles === undefined
    ) {
      const spawnSkirted = selectSpawnPenalizedAnchorPair(
        grid,
        pool,
        usedEndpoints,
        spawnOnlyMask,
        validPlayerIdx,
        getAvoidBossOnlyOrSecretMask(),
        searchBudget,
      );
      if (spawnSkirted !== null) {
        return spawnSkirted;
      }
    }
    if (
      (hasAvoidedBossOnly && !allowBossFallback) ||
      (hasAvoidedSpawn && !allowSpawnFallback)
    ) {
      return null;
    }
    return selectLongestConnectedAnchorPair(
      grid,
      pool,
      usedEndpoints,
      unrevealedSecretMask ?? undefined,
      occupiedRouteTiles,
      undefined,
      searchBudget,
    );
  };

  // Deterministic phase search budgets: far above any procedural 3F 44x28 floor
  // (0% drift on valid floors) while bounding huge adversarial grids to O(1) searches.
  const phase1Budget = createPatrolSearchBudget(
    totalTiles,
    MAX_PATROL_PHASE1_TILE_WORK,
    2,
  );
  const phase2PrimaryBudget = createPatrolSearchBudget(
    totalTiles,
    MAX_PATROL_PHASE2_PRIMARY_TILE_WORK,
    2,
  );
  const phase2SecondaryBudget = createPatrolSearchBudget(
    totalTiles,
    MAX_PATROL_PHASE2_SECONDARY_TILE_WORK,
    2,
  );

  // Lantern 1: when `playerPos` sits in a playable component (>= 2 connected walkable
  // tiles), strictly stay within that component (falling through to `findFallbackWalkableRoute`
  // if fewer than 2 playable rooms exist, rather than jumping to an unreachable secret wing).
  const reachableFirst = hasPlayablePlayerComponent
    ? selectWithRoomAvoidance(
        reachableNonSpawnAnchors,
        undefined,
        true,
        true,
        playerDist,
        phase1Budget,
      ) ??
      selectLongestConnectedAnchorPair(
        grid,
        reachableAllAnchors,
        usedEndpoints,
        unrevealedSecretMask ?? undefined,
        undefined,
        undefined,
        phase1Budget,
      )
    : null;
  const firstSelection = hasPlayablePlayerComponent
    ? reachableFirst
    : selectWithRoomAvoidance(
        nonSpawnAnchors,
        undefined,
        true,
        true,
        null,
        phase1Budget,
      ) ??
      selectLongestConnectedAnchorPair(
        grid,
        allAnchors,
        usedEndpoints,
        unrevealedSecretMask ?? undefined,
        undefined,
        undefined,
        phase1Budget,
      );

  if (firstSelection !== null) {
    usedEndpoints.add(firstSelection.startIdx);
    usedEndpoints.add(firstSelection.goalIdx);
    const firstRouteIndex = selectTurn0RouteIndex(
      firstSelection.route,
      undefined,
    );
    lanterns.push({
      id: 'patrol_lantern_1',
      route: firstSelection.route,
      routeIndex: firstRouteIndex,
      lightRadius,
    });

    // Lantern 2: spawn a second distinct patrol lantern when at least 2 unused non-spawn rooms exist,
    // maximizing distinct tile coverage outside Lantern 1's route before raw length.
    const occupiedRouteTiles = new Uint8Array(totalTiles);
    for (const pt of firstSelection.route) {
      if (isPointInBounds(width, height, pt)) {
        occupiedRouteTiles[pt.y * width + pt.x] = 1;
      }
    }
    const secondPool =
      reachableFirst !== null ? reachableNonSpawnAnchors : nonSpawnAnchors;
    const secondSelection =
      selectWithRoomAvoidance(
        secondPool,
        occupiedRouteTiles,
        false,
        false,
        null,
        phase2PrimaryBudget,
      ) ??
      selectSecondaryLanternRoute(
        isBossFloor,
        grid,
        sortedRooms,
        secondPool,
        usedEndpoints,
        firstSelection.startIdx,
        occupiedRouteTiles,
        occupiedPoiIndices,
        hasAvoidedBossAndSpawn ? avoidBossAndSpawnMask : undefined,
        hasAvoidedBossAndSpawn
          ? getAvoidBossAndSpawnOrSecretMask()
          : (unrevealedSecretMask ?? undefined),
        hasAvoidedBossAndSpawn ? getAvoidBossSpawnAndLightMask() : undefined,
        reachableFirst !== null ? playerDist : null,
        illuminatesBossOrSpawn,
        phase2SecondaryBudget,
      );
    if (secondSelection !== null) {
      const firstStart = firstSelection.route[firstRouteIndex];
      const routeIndex = selectTurn0RouteIndex(
        secondSelection.route,
        firstStart,
      );
      lanterns.push({
        id: 'patrol_lantern_2',
        route: secondSelection.route,
        routeIndex,
        lightRadius,
      });
    }

    return lanterns;
  }

  const fallbackRoute = findFallbackWalkableRoute(
    floor,
    grid,
    validPlayerPos,
    unrevealedSecretMask,
  );
  if (fallbackRoute.length >= 2) {
    lanterns.push({
      id: 'patrol_lantern_1',
      route: fallbackRoute,
      routeIndex: selectTurn0RouteIndex(fallbackRoute, undefined),
      lightRadius,
    });
  }

  return lanterns;
}

function normalizeRouteIndex(routeIndex: number, routeLength: number): number {
  if (routeLength <= 0 || !Number.isFinite(routeIndex)) {
    return 0;
  }
  const floored = Math.floor(routeIndex);
  return positiveMod(floored, routeLength);
}

/**
 * Purely advances each patrol lantern along its closed route by `steps` turns
 * (non-negative integer; wraps modulo `route.length`; empty routes preserved as-is).
 */
export function advancePatrolLanterns(
  lanterns: readonly PatrolLanternNode[],
  steps = 1,
): readonly PatrolLanternNode[] {
  if (!safeIsArray(lanterns)) {
    return [];
  }
  const arrSnap = snapshotOptionalArrayValue(lanterns);
  if (!arrSnap.ok || arrSnap.items === null) {
    return [];
  }
  const safeSteps =
    typeof steps === 'number' && Number.isFinite(steps) && steps > 0
      ? Math.floor(steps)
      : 0;

  const items = arrSnap.items;
  const result = new Array<PatrolLanternNode>(items.length);

  for (let i = 0; i < items.length; i++) {
    const lantern = items[i];
    if (lantern === undefined || lantern === null || typeof lantern !== 'object') {
      result[i] = lantern as unknown as PatrolLanternNode;
      continue;
    }
    let isLanternArr: boolean;
    try {
      isLanternArr = Array.isArray(lantern);
    } catch {
      return lanterns;
    }
    if (isLanternArr) {
      result[i] = lantern as unknown as PatrolLanternNode;
      continue;
    }

    const routeRead = tryReadProp(lantern, 'route');
    const routeIndexRead = tryReadProp(lantern, 'routeIndex');
    const idRead = tryReadProp(lantern, 'id');
    const lightRadiusRead = tryReadProp(lantern, 'lightRadius');
    if (
      !routeRead.ok ||
      !routeIndexRead.ok ||
      !idRead.ok ||
      !lightRadiusRead.ok
    ) {
      return lanterns;
    }

    const rawRoute = routeRead.value;
    if (rawRoute === undefined || rawRoute === null || typeof rawRoute !== 'object') {
      result[i] = lantern as unknown as PatrolLanternNode;
      continue;
    }
    let isRouteArr: boolean;
    try {
      isRouteArr = Array.isArray(rawRoute);
    } catch {
      return lanterns;
    }
    if (!isRouteArr) {
      result[i] = lantern as unknown as PatrolLanternNode;
      continue;
    }
    const len = tryReadArrayLength(rawRoute);
    if (len === null) {
      return lanterns;
    }
    if (len === 0) {
      result[i] = lantern as unknown as PatrolLanternNode;
      continue;
    }

    const rawRouteIndex = routeIndexRead.value;
    if (typeof rawRouteIndex !== 'number' || !Number.isFinite(rawRouteIndex)) {
      result[i] = lantern as unknown as PatrolLanternNode;
      continue;
    }
    const baseIndex = normalizeRouteIndex(rawRouteIndex, len);
    const nextIndex = (baseIndex + (safeSteps % len)) % len;
    result[i] = {
      id: idRead.value as string,
      route: rawRoute as readonly Point[],
      routeIndex: nextIndex,
      lightRadius: lightRadiusRead.value as number,
    };
  }

  return result;
}

/**
 * Returns the current tile coordinates of a patrol lantern, or `null` if its
 * route is empty or its route index is non-finite.
 */
export function getPatrolLanternPosition(lantern: PatrolLanternNode): Point | null {
  if (!isNonArrayObject(lantern)) {
    return null;
  }
  const routeRead = tryReadProp(lantern, 'route');
  if (!routeRead.ok) {
    return null;
  }
  const len = tryReadArrayLength(routeRead.value);
  if (len === null || len === 0 || !safeIsArray(routeRead.value)) {
    return null;
  }
  const idxRead = tryReadProp(lantern, 'routeIndex');
  if (
    !idxRead.ok ||
    typeof idxRead.value !== 'number' ||
    !Number.isFinite(idxRead.value)
  ) {
    return null;
  }
  const idx = normalizeRouteIndex(idxRead.value, len);
  const ptRead = tryReadArrayElement(routeRead.value, idx);
  if (!ptRead.ok || !isNonArrayObject(ptRead.value)) {
    return null;
  }
  const xRead = tryReadProp(ptRead.value, 'x');
  const yRead = tryReadProp(ptRead.value, 'y');
  if (
    !xRead.ok ||
    !yRead.ok ||
    typeof xRead.value !== 'number' ||
    typeof yRead.value !== 'number' ||
    !Number.isInteger(xRead.value) ||
    !Number.isInteger(yRead.value)
  ) {
    return null;
  }
  return { x: xRead.value + 0, y: yRead.value + 0 };
}

interface SafePatrolLanternVisibilitySnapshot {
  readonly pos: Point;
  readonly lightRadius: number;
}

type SafePatrolLanternVisResult =
  | {
      readonly ok: true;
      readonly snapshot: SafePatrolLanternVisibilitySnapshot | null;
    }
  | { readonly ok: false };

function snapshotPatrolLanternForVisibility(
  lantern: unknown,
): SafePatrolLanternVisResult {
  if (lantern === null || lantern === undefined || typeof lantern !== 'object') {
    return { ok: true, snapshot: null };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(lantern);
  } catch {
    return { ok: false };
  }
  if (isArr) {
    return { ok: true, snapshot: null };
  }

  const lrRead = tryReadProp(lantern, 'lightRadius');
  if (!lrRead.ok) {
    return { ok: false };
  }
  const routeRead = tryReadProp(lantern, 'route');
  if (!routeRead.ok) {
    return { ok: false };
  }
  const idxRead = tryReadProp(lantern, 'routeIndex');
  if (!idxRead.ok) {
    return { ok: false };
  }

  const rawRoute = routeRead.value;
  if (
    rawRoute === null ||
    rawRoute === undefined ||
    typeof rawRoute !== 'object'
  ) {
    return { ok: true, snapshot: null };
  }
  let routeIsArr: boolean;
  try {
    routeIsArr = Array.isArray(rawRoute);
  } catch {
    return { ok: false };
  }
  if (!routeIsArr) {
    return { ok: true, snapshot: null };
  }

  const routeArr = rawRoute as readonly unknown[];
  const len = tryReadArrayLength(routeArr);
  if (len === null) {
    return { ok: false };
  }
  if (
    len === 0 ||
    typeof idxRead.value !== 'number' ||
    !Number.isFinite(idxRead.value)
  ) {
    return { ok: true, snapshot: null };
  }

  const idx = normalizeRouteIndex(idxRead.value, len);
  const ptRead = tryReadArrayElement(routeArr, idx);
  if (!ptRead.ok) {
    return { ok: false };
  }

  const rawPt = ptRead.value;
  if (rawPt === null || rawPt === undefined || typeof rawPt !== 'object') {
    return { ok: true, snapshot: null };
  }
  let ptIsArr: boolean;
  try {
    ptIsArr = Array.isArray(rawPt);
  } catch {
    return { ok: false };
  }
  if (ptIsArr) {
    return { ok: true, snapshot: null };
  }

  const xRead = tryReadProp(rawPt, 'x');
  const yRead = tryReadProp(rawPt, 'y');
  if (!xRead.ok || !yRead.ok) {
    return { ok: false };
  }

  if (
    typeof lrRead.value !== 'number' ||
    !Number.isFinite(lrRead.value) ||
    Math.floor(lrRead.value) <= 0 ||
    typeof xRead.value !== 'number' ||
    typeof yRead.value !== 'number' ||
    !Number.isInteger(xRead.value) ||
    !Number.isInteger(yRead.value)
  ) {
    return { ok: true, snapshot: null };
  }

  return {
    ok: true,
    snapshot: {
      pos: { x: xRead.value + 0, y: yRead.value + 0 },
      lightRadius: lrRead.value,
    },
  };
}

/**
 * Purely recomputes clean player shadowcast FOV (`computeVisible` from
 * `floor.playerPos` within `floor.visionRadius`), unions real shadowcast FOV
 * from every active patrol lantern, strictly masks out any unrevealed
 * `secretRooms` interior chamber tiles (while still revealing main-side
 * `crackedWallPos` wall tiles), and merges illuminated tiles into
 * `floor.explored` — strictly preserving `visible ⊆ explored` and cleanly
 * decaying vacated lantern tiles back to `visible: false, explored: true`
 * on stationary `'wait'` turns without mutating `floor`.
 *
 * Returns `floor` unchanged (by reference) when `visible` and `explored`
 * already match the recomputed masks element-by-element.
 */
export function applyPatrolLanternVisibility(
  floor: DungeonFloor,
  lanterns: readonly PatrolLanternNode[],
): DungeonFloor {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return floor;
  }

  const { width, height, rawTiles } = grid;
  const total = width * height;
  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return floor;
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return floor;
  }
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  if (!visionRadiusRead.ok) {
    return floor;
  }
  const prevVisSnap = snapshotVisibilityMaskProp(floor, 'visible', total, true);
  if (!prevVisSnap.ok) {
    return floor;
  }
  const prevExpSnap = snapshotVisibilityMaskProp(floor, 'explored', total, true);
  if (!prevExpSnap.ok) {
    return floor;
  }

  let lanternsIsArr = false;
  if (
    lanterns !== null &&
    lanterns !== undefined &&
    typeof lanterns === 'object'
  ) {
    try {
      lanternsIsArr = Array.isArray(lanterns);
    } catch {
      return floor;
    }
  }
  const lanternsLen = lanternsIsArr ? tryReadArrayLength(lanterns) : null;
  if (lanternsIsArr && lanternsLen === null) {
    return floor;
  }

  let lanternsVisList: SafePatrolLanternVisibilitySnapshot[] | null = null;
  if (lanternsLen !== null && lanternsIsArr) {
    lanternsVisList = [];
    for (let li = 0; li < lanternsLen; li++) {
      const elem = tryReadArrayElement(lanterns, li);
      if (!elem.ok) {
        return floor;
      }
      const snapRes = snapshotPatrolLanternForVisibility(elem.value);
      if (!snapRes.ok) {
        return floor;
      }
      if (snapRes.snapshot !== null) {
        lanternsVisList.push(snapRes.snapshot);
      }
    }
  }

  let snapGrid: ValidGridSnapshot | null = null;
  const getSnapGrid = (): ValidGridSnapshot => {
    if (snapGrid === null) {
      snapGrid = snapshotGridTiles(grid);
    }
    return snapGrid;
  };

  const unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
    secretRoomsSnap.items,
    width,
    height,
  );
  const visionRadius =
    typeof visionRadiusRead.value === 'number' ? visionRadiusRead.value : 0;
  let mergedLit: Uint8Array | null = null;
  if (playerPosSnap.point !== null) {
    mergedLit = new Uint8Array(total);
    accumulateLocalVisibleIntoMask(
      width,
      height,
      getSnapGrid().tiles,
      playerPosSnap.point,
      visionRadius,
      mergedLit,
      unrevealedSecretMask,
    );
  }

  if (lanternsVisList !== null && lanternsVisList.length > 0) {
    const activeLanternsByTile = new Map<number, number>();
    const effectiveGrid = getSnapGrid();
    for (let li = 0; li < lanternsVisList.length; li++) {
      const snap: SafePatrolLanternVisibilitySnapshot | undefined =
        lanternsVisList[li];
      if (snap === undefined) {
        continue;
      }
      const pos: Point = snap.pos;
      if (!isWalkableAt(floor, pos.x, pos.y, effectiveGrid)) {
        continue;
      }
      const lIdx = pos.y * width + pos.x;
      if (unrevealedSecretMask !== null && unrevealedSecretMask[lIdx] === 1) {
        continue;
      }
      const effRadius = Math.min(
        Math.floor(snap.lightRadius),
        MAX_THEME_LIGHT_RADIUS,
      );
      if (effRadius <= 0) {
        continue;
      }
      const prevRadius = activeLanternsByTile.get(lIdx);
      if (prevRadius !== undefined) {
        if (effRadius > prevRadius) {
          activeLanternsByTile.set(lIdx, effRadius);
        }
      } else if (activeLanternsByTile.size < MAX_ACTIVE_THEME_LIGHT_SOURCES) {
        activeLanternsByTile.set(lIdx, effRadius);
      }
    }
    if (activeLanternsByTile.size > 0) {
      if (mergedLit === null) {
        mergedLit = new Uint8Array(total);
      }
      for (const [lIdx, effRadius] of activeLanternsByTile) {
        accumulateLocalVisibleIntoMask(
          width,
          height,
          effectiveGrid.tiles,
          { x: lIdx % width, y: Math.trunc(lIdx / width) },
          effRadius,
          mergedLit,
          unrevealedSecretMask,
        );
      }
    }
  }

  const prevVisCodes = prevVisSnap.mask.codes;
  const prevExpCodes = prevExpSnap.mask.codes;
  let changed = !prevVisSnap.mask.exactDense || !prevExpSnap.mask.exactDense;
  if (!changed && prevVisCodes !== null && prevExpCodes !== null) {
    for (let i = 0; i < total; i++) {
      const maskedSecret =
        unrevealedSecretMask !== null && unrevealedSecretMask[i] === 1;
      const nextVis = maskedSecret
        ? false
        : mergedLit !== null && mergedLit[i] === 1;
      const prevVisCode = prevVisCodes[i] ?? 2;
      const prevExpCode = prevExpCodes[i] ?? 2;
      const nextExp = prevExpCode === 1 || nextVis;
      if (
        prevVisCode !== (nextVis ? 1 : 0) ||
        prevExpCode !== (nextExp ? 1 : 0)
      ) {
        changed = true;
        break;
      }
    }
  }

  if (!changed) {
    return floor;
  }

  const nextVisible = new Array<boolean>(total);
  const nextExplored = new Array<boolean>(total);
  for (let i = 0; i < total; i++) {
    const maskedSecret =
      unrevealedSecretMask !== null && unrevealedSecretMask[i] === 1;
    const vis = maskedSecret
      ? false
      : mergedLit !== null && mergedLit[i] === 1;
    nextVisible[i] = vis;
    nextExplored[i] = (prevExpCodes !== null && prevExpCodes[i] === 1) || vis;
  }

  const cloned = cloneFloorSafe(
    floor,
    {
      visible: nextVisible,
      explored: nextExplored,
    },
    {
      width,
      height,
      tiles: rawTiles,
      secretRooms: secretRoomsSnap.raw,
      playerPos: playerPosSnap.raw,
      visionRadius: visionRadiusRead.value,
    },
  );
  return cloned ?? floor;
}

// =============================================================================
// 3. 4F "蚀潮漫阶" Deterministic 4-Turn Corrode Tide
// =============================================================================

export type CorrodeTidePhase = 'calm' | 'warning' | 'surge';

export interface CorrodeTideTileState {
  readonly period: number;
  readonly turn: number;
  readonly phase: CorrodeTidePhase;
  readonly floodedMask: readonly boolean[];
}

/**
 * Computes the deterministic tide phase for a given turn and cycle period
 * (default `period = 4`: `0,1 -> calm`, `2 -> warning`, `3 -> surge`).
 * Non-finite inputs or invalid `period <= 1` safely return `'calm'`.
 */
export function computeCorrodeTidePhase(
  turn: number,
  period = 4,
): CorrodeTidePhase {
  if (!Number.isFinite(turn) || !Number.isFinite(period)) {
    return 'calm';
  }
  const normalizedPeriod = Math.floor(period);
  if (normalizedPeriod <= 1 || !Number.isSafeInteger(normalizedPeriod)) {
    return 'calm';
  }
  const normalizedTurn = Math.floor(turn);
  const mod = positiveMod(normalizedTurn, normalizedPeriod);

  if (mod === normalizedPeriod - 1) {
    return 'surge';
  }
  if (mod === normalizedPeriod - 2) {
    return 'warning';
  }
  return 'calm';
}

const TIDE_TILE_WALL = 0;
const TIDE_TILE_CORRIDOR = 1;
const TIDE_TILE_FLOOR = 2;
const TIDE_TILE_OTHER_WALKABLE = 3;

interface CorrodeWorkBudget {
  remaining: number;
}

interface TarjanScratch {
  readonly disc: Int32Array;
  readonly low: Int32Array;
  readonly parent: Int32Array;
  readonly stackNode: Int32Array;
  readonly stackDir: Uint8Array;
}

interface MaskArticulationCache {
  readonly mask: Uint8Array;
  articulation: Uint8Array | null;
  valid: boolean;
  bfsWorkSinceDirty: number;
}

function createMaskArticulationCache(mask: Uint8Array): MaskArticulationCache {
  return {
    mask,
    articulation: null,
    valid: false,
    bfsWorkSinceDirty: 0,
  };
}

function computeMaskArticulationPoints(
  width: number,
  height: number,
  mask: Uint8Array,
  articulation: Uint8Array,
  scratch: TarjanScratch,
): void {
  const total = width * height;
  const { disc, low, parent, stackNode, stackDir } = scratch;
  disc.fill(0);
  articulation.fill(0);
  let timer = 0;

  for (let start = 0; start < total; start++) {
    if (mask[start] !== 1 || disc[start] !== 0) {
      continue;
    }
    timer++;
    disc[start] = timer;
    low[start] = timer;
    parent[start] = -1;
    let rootChildCount = 0;
    stackNode[0] = start;
    stackDir[0] = 0;
    let sp = 1;

    while (sp > 0) {
      const top = sp - 1;
      const u = stackNode[top] ?? 0;
      const dir = stackDir[top] ?? 0;
      if (dir < 4) {
        stackDir[top] = dir + 1;
        const ux = u % width;
        const uy = (u - ux) / width;
        let v = -1;
        if (dir === 0 && uy > 0) {
          v = u - width;
        } else if (dir === 1 && ux + 1 < width) {
          v = u + 1;
        } else if (dir === 2 && uy + 1 < height) {
          v = u + width;
        } else if (dir === 3 && ux > 0) {
          v = u - 1;
        }
        if (v === -1 || mask[v] !== 1) {
          continue;
        }
        const vDisc = disc[v] ?? 0;
        if (vDisc === 0) {
          parent[v] = u;
          if (u === start) {
            rootChildCount++;
          }
          timer++;
          disc[v] = timer;
          low[v] = timer;
          stackNode[sp] = v;
          stackDir[sp] = 0;
          sp++;
        } else if (v !== (parent[u] ?? -1)) {
          if (vDisc < (low[u] ?? 0)) {
            low[u] = vDisc;
          }
        }
      } else {
        sp--;
        const p = parent[u] ?? -1;
        if (p !== -1) {
          const lowU = low[u] ?? 0;
          if (lowU < (low[p] ?? 0)) {
            low[p] = lowU;
          }
          if (p !== start && lowU >= (disc[p] ?? 0)) {
            articulation[p] = 1;
          }
        }
      }
    }

    if (rootChildCount >= 2) {
      articulation[start] = 1;
    }
  }
}

function isPointInGridBox(x: number, y: number, box: GridBox): boolean {
  return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
}

function hasCardinalMaskDifference(
  width: number,
  height: number,
  subMask: Uint8Array,
  superMask: Uint8Array,
  x: number,
  y: number,
  idx: number,
): boolean {
  if (y > 0) {
    const nIdx = idx - width;
    if (superMask[nIdx] !== subMask[nIdx]) return true;
  }
  if (x + 1 < width) {
    const nIdx = idx + 1;
    if (superMask[nIdx] !== subMask[nIdx]) return true;
  }
  if (y + 1 < height) {
    const nIdx = idx + width;
    if (superMask[nIdx] !== subMask[nIdx]) return true;
  }
  if (x > 0) {
    const nIdx = idx - 1;
    if (superMask[nIdx] !== subMask[nIdx]) return true;
  }
  return false;
}

function hasDryCardinalNeighborInMask(
  width: number,
  height: number,
  dry: Uint8Array,
  checkMask: Uint8Array,
  x: number,
  y: number,
  idx: number,
): boolean {
  if (y > 0) {
    const nIdx = idx - width;
    if (dry[nIdx] === 1 && checkMask[nIdx] === 1) return true;
  }
  if (x + 1 < width) {
    const nIdx = idx + 1;
    if (dry[nIdx] === 1 && checkMask[nIdx] === 1) return true;
  }
  if (y + 1 < height) {
    const nIdx = idx + width;
    if (dry[nIdx] === 1 && checkMask[nIdx] === 1) return true;
  }
  if (x > 0) {
    const nIdx = idx - 1;
    if (dry[nIdx] === 1 && checkMask[nIdx] === 1) return true;
  }
  return false;
}

function countMaskTilesInBoxes(
  width: number,
  height: number,
  mask: Uint8Array,
  boxes: readonly GridBox[],
): Int32Array {
  const counts = new Int32Array(boxes.length);
  if (boxes.length === 0) {
    return counts;
  }
  const total = width * height;
  let totalArea = 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b !== undefined) {
      totalArea += (b.maxX - b.minX + 1) * (b.maxY - b.minY + 1);
    }
  }
  if (totalArea <= total) {
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b === undefined) {
        continue;
      }
      let sum = 0;
      for (let y = b.minY; y <= b.maxY; y++) {
        const rowOff = y * width;
        for (let x = b.minX; x <= b.maxX; x++) {
          if (mask[rowOff + x] === 1) {
            sum++;
          }
        }
      }
      counts[i] = sum;
    }
    return counts;
  }

  const stride = width + 1;
  const prefix = new Int32Array(stride * (height + 1));
  for (let y = 1; y <= height; y++) {
    const rowOff = y * stride;
    const prevRowOff = (y - 1) * stride;
    const maskRowOff = (y - 1) * width;
    let rowSum = 0;
    for (let x = 1; x <= width; x++) {
      rowSum += mask[maskRowOff + (x - 1)] === 1 ? 1 : 0;
      prefix[rowOff + x] = rowSum + (prefix[prevRowOff + x] ?? 0);
    }
  }
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b === undefined) {
      continue;
    }
    const y0 = b.minY * stride;
    const y1 = (b.maxY + 1) * stride;
    const x0 = b.minX;
    const x1 = b.maxX + 1;
    counts[i] =
      (prefix[y1 + x1] ?? 0) -
      (prefix[y0 + x1] ?? 0) -
      (prefix[y1 + x0] ?? 0) +
      (prefix[y0 + x0] ?? 0);
  }
  return counts;
}

function canRemoveWithoutDisconnectingDry(
  width: number,
  height: number,
  dry: Uint8Array,
  visitedStamp: Int32Array,
  stamp: number,
  bfsQueue: Int32Array,
  x: number,
  y: number,
  bfsBudget: CorrodeWorkBudget,
  articulationCache: MaskArticulationCache | null,
  getTarjanScratch: (() => TarjanScratch) | null,
): boolean {
  const idx = y * width + x;
  const n = y > 0 && dry[idx - width] === 1;
  const e = x + 1 < width && dry[idx + 1] === 1;
  const s = y + 1 < height && dry[idx + width] === 1;
  const w = x > 0 && dry[idx - 1] === 1;

  const degree = (n ? 1 : 0) + (e ? 1 : 0) + (s ? 1 : 0) + (w ? 1 : 0);
  if (degree === 0) {
    return false;
  }
  if (degree === 1) {
    return true;
  }

  // O(1) local 8-ring connectivity certificate.
  const ne = n && e && dry[idx - width + 1] === 1;
  const se = s && e && dry[idx + width + 1] === 1;
  const sw = s && w && dry[idx + width - 1] === 1;
  const nw = n && w && dry[idx - width - 1] === 1;

  if (degree === 2) {
    if ((n && e && ne) || (e && s && se) || (s && w && sw) || (w && n && nw)) {
      return true;
    }
  } else if (degree === 3) {
    if (
      (n && e && s && ne && se) ||
      (e && s && w && se && sw) ||
      (s && w && n && sw && nw) ||
      (w && n && e && nw && ne)
    ) {
      return true;
    }
  } else {
    const diagCount = (ne ? 1 : 0) + (se ? 1 : 0) + (sw ? 1 : 0) + (nw ? 1 : 0);
    if (diagCount >= 3) {
      return true;
    }
  }

  const total = width * height;
  if (articulationCache !== null) {
    if (articulationCache.valid && articulationCache.articulation !== null) {
      return articulationCache.articulation[idx] === 0;
    }
    const tarjanTrigger = Math.max(4_096, total >>> 1);
    if (
      !articulationCache.valid &&
      articulationCache.bfsWorkSinceDirty >= tarjanTrigger &&
      getTarjanScratch !== null
    ) {
      if (bfsBudget.remaining < total) {
        return false;
      }
      bfsBudget.remaining -= total;
      if (articulationCache.articulation === null) {
        articulationCache.articulation = new Uint8Array(total);
      }
      computeMaskArticulationPoints(
        width,
        height,
        dry,
        articulationCache.articulation,
        getTarjanScratch(),
      );
      articulationCache.valid = true;
      articulationCache.bfsWorkSinceDirty = 0;
      return articulationCache.articulation[idx] === 0;
    }
  }

  // Exact early-exit BFS in `dry \ {idx}` checking mutual reachability of all dry 4-neighbors
  // using pre-allocated integer scratch buffers (zero per-call heap allocations).
  let start = -1;
  let t1 = -1;
  let t2 = -1;
  let t3 = -1;
  let neighborCount = 0;

  if (n) {
    start = idx - width;
    neighborCount = 1;
  }
  if (e) {
    const nIdx = idx + 1;
    if (neighborCount === 0) start = nIdx;
    else t1 = nIdx;
    neighborCount++;
  }
  if (s) {
    const nIdx = idx + width;
    if (neighborCount === 0) start = nIdx;
    else if (neighborCount === 1) t1 = nIdx;
    else t2 = nIdx;
    neighborCount++;
  }
  if (w) {
    const nIdx = idx - 1;
    if (neighborCount === 0) start = nIdx;
    else if (neighborCount === 1) t1 = nIdx;
    else if (neighborCount === 2) t2 = nIdx;
    else t3 = nIdx;
    neighborCount++;
  }

  if (start === -1) {
    return false;
  }
  let remainingTargets = neighborCount - 1;

  visitedStamp[idx] = stamp;
  visitedStamp[start] = stamp;
  let head = 0;
  let tail = 0;
  bfsQueue[tail++] = start;

  while (head < tail && remainingTargets > 0) {
    if (bfsBudget.remaining <= 0) {
      return false;
    }
    bfsBudget.remaining--;
    if (articulationCache !== null) {
      articulationCache.bfsWorkSinceDirty++;
    }
    const cur = bfsQueue[head++] ?? 0;
    const cx = cur % width;
    const cy = (cur - cx) / width;

    if (cy > 0) {
      const nxt = cur - width;
      if (dry[nxt] === 1 && visitedStamp[nxt] !== stamp) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cx + 1 < width) {
      const nxt = cur + 1;
      if (dry[nxt] === 1 && visitedStamp[nxt] !== stamp) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cy + 1 < height) {
      const nxt = cur + width;
      if (dry[nxt] === 1 && visitedStamp[nxt] !== stamp) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cx > 0) {
      const nxt = cur - 1;
      if (dry[nxt] === 1 && visitedStamp[nxt] !== stamp) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
  }

  return remainingTargets === 0;
}

function canRemoveWithoutDisconnectingDryExcludingBox(
  width: number,
  height: number,
  dry: Uint8Array,
  excludedBox: GridBox,
  visitedStamp: Int32Array,
  stamp: number,
  bfsQueue: Int32Array,
  x: number,
  y: number,
  bfsBudget: CorrodeWorkBudget,
): boolean {
  const { minX, maxX, minY, maxY } = excludedBox;
  const idx = y * width + x;
  const isActive = (tx: number, ty: number, tIdx: number): boolean =>
    dry[tIdx] === 1 && !(tx >= minX && tx <= maxX && ty >= minY && ty <= maxY);

  const n = y > 0 && isActive(x, y - 1, idx - width);
  const e = x + 1 < width && isActive(x + 1, y, idx + 1);
  const s = y + 1 < height && isActive(x, y + 1, idx + width);
  const w = x > 0 && isActive(x - 1, y, idx - 1);

  const degree = (n ? 1 : 0) + (e ? 1 : 0) + (s ? 1 : 0) + (w ? 1 : 0);
  if (degree === 0) {
    return false;
  }
  if (degree === 1) {
    return true;
  }

  const ne = n && e && isActive(x + 1, y - 1, idx - width + 1);
  const se = s && e && isActive(x + 1, y + 1, idx + width + 1);
  const sw = s && w && isActive(x - 1, y + 1, idx + width - 1);
  const nw = n && w && isActive(x - 1, y - 1, idx - width - 1);

  if (degree === 2) {
    if ((n && e && ne) || (e && s && se) || (s && w && sw) || (w && n && nw)) {
      return true;
    }
  } else if (degree === 3) {
    if (
      (n && e && s && ne && se) ||
      (e && s && w && se && sw) ||
      (s && w && n && sw && nw) ||
      (w && n && e && nw && ne)
    ) {
      return true;
    }
  } else {
    const diagCount = (ne ? 1 : 0) + (se ? 1 : 0) + (sw ? 1 : 0) + (nw ? 1 : 0);
    if (diagCount >= 3) {
      return true;
    }
  }

  let start = -1;
  let t1 = -1;
  let t2 = -1;
  let t3 = -1;
  let neighborCount = 0;

  if (n) {
    start = idx - width;
    neighborCount = 1;
  }
  if (e) {
    const nIdx = idx + 1;
    if (neighborCount === 0) start = nIdx;
    else t1 = nIdx;
    neighborCount++;
  }
  if (s) {
    const nIdx = idx + width;
    if (neighborCount === 0) start = nIdx;
    else if (neighborCount === 1) t1 = nIdx;
    else t2 = nIdx;
    neighborCount++;
  }
  if (w) {
    const nIdx = idx - 1;
    if (neighborCount === 0) start = nIdx;
    else if (neighborCount === 1) t1 = nIdx;
    else if (neighborCount === 2) t2 = nIdx;
    else t3 = nIdx;
    neighborCount++;
  }

  if (start === -1) {
    return false;
  }
  let remainingTargets = neighborCount - 1;

  visitedStamp[idx] = stamp;
  visitedStamp[start] = stamp;
  let head = 0;
  let tail = 0;
  bfsQueue[tail++] = start;

  while (head < tail && remainingTargets > 0) {
    if (bfsBudget.remaining <= 0) {
      return false;
    }
    bfsBudget.remaining--;
    const cur = bfsQueue[head++] ?? 0;
    const cx = cur % width;
    const cy = (cur - cx) / width;

    if (cy > 0) {
      const ny = cy - 1;
      const nxt = cur - width;
      if (
        visitedStamp[nxt] !== stamp &&
        dry[nxt] === 1 &&
        !(cx >= minX && cx <= maxX && ny >= minY && ny <= maxY)
      ) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cx + 1 < width) {
      const nx = cx + 1;
      const nxt = cur + 1;
      if (
        visitedStamp[nxt] !== stamp &&
        dry[nxt] === 1 &&
        !(nx >= minX && nx <= maxX && cy >= minY && cy <= maxY)
      ) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cy + 1 < height) {
      const ny = cy + 1;
      const nxt = cur + width;
      if (
        visitedStamp[nxt] !== stamp &&
        dry[nxt] === 1 &&
        !(cx >= minX && cx <= maxX && ny >= minY && ny <= maxY)
      ) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cx > 0) {
      const nx = cx - 1;
      const nxt = cur - 1;
      if (
        visitedStamp[nxt] !== stamp &&
        dry[nxt] === 1 &&
        !(nx >= minX && nx <= maxX && cy >= minY && cy <= maxY)
      ) {
        visitedStamp[nxt] = stamp;
        if (nxt === t1 || nxt === t2 || nxt === t3) remainingTargets--;
        bfsQueue[tail++] = nxt;
      }
    }
  }

  return remainingTargets === 0;
}

function markProtectedPoint(
  protectedMask: Uint8Array,
  width: number,
  height: number,
  point: Point | null | undefined,
): void {
  if (point !== null && point !== undefined && isPointInBounds(width, height, point)) {
    protectedMask[point.y * width + point.x] = 1;
  }
}

interface MaskView {
  readonly mask: Uint8Array;
  readonly excludedBox: GridBox | null;
}

interface MaskNeighborGroup {
  readonly view: MaskView;
  readonly group: readonly number[];
}

function isIdxActiveInView(
  width: number,
  view: MaskView,
  idx: number,
): boolean {
  if (view.mask[idx] !== 1) {
    return false;
  }
  const box = view.excludedBox;
  if (box === null) {
    return true;
  }
  const x = idx % width;
  const y = (idx - x) / width;
  return !isPointInGridBox(x, y, box);
}

function hasOtherActiveTile(
  width: number,
  view: MaskView,
  indices: readonly number[],
  excludeIdx: number,
): boolean {
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    if (
      idx !== undefined &&
      idx !== excludeIdx &&
      isIdxActiveInView(width, view, idx)
    ) {
      return true;
    }
  }
  return false;
}

function partitionIndicesByMaskComponent(
  width: number,
  height: number,
  view: MaskView,
  indices: readonly number[],
  visitedStamp: Int32Array,
  stampState: { value: number },
  bfsQueue: Int32Array,
  bfsBudget: CorrodeWorkBudget,
): number[][] | null {
  const groups: number[][] = [];
  const assigned = new Uint8Array(indices.length);
  const activeMask = view.mask;
  const box = view.excludedBox;

  for (let i = 0; i < indices.length; i++) {
    if (assigned[i] === 1) {
      continue;
    }
    const startIdx = indices[i];
    if (startIdx === undefined || !isIdxActiveInView(width, view, startIdx)) {
      assigned[i] = 1;
      continue;
    }
    assigned[i] = 1;
    const group: number[] = [startIdx];

    let remainingTargets = 0;
    for (let j = i + 1; j < indices.length; j++) {
      const targetIdx = indices[j];
      if (
        assigned[j] === 0 &&
        targetIdx !== undefined &&
        isIdxActiveInView(width, view, targetIdx)
      ) {
        remainingTargets++;
      }
    }
    if (remainingTargets === 0) {
      groups.push(group);
      continue;
    }

    stampState.value += 1;
    const curStamp = stampState.value;
    visitedStamp[startIdx] = curStamp;
    let head = 0;
    let tail = 0;
    bfsQueue[tail++] = startIdx;

    while (head < tail && remainingTargets > 0) {
      if (bfsBudget.remaining <= 0) {
        return null;
      }
      bfsBudget.remaining--;
      const cur = bfsQueue[head++] ?? 0;
      const cx = cur % width;
      const cy = (cur - cx) / width;
      for (const [dx, dy] of CARDINAL_DIRS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
          continue;
        }
        const nxt = ny * width + nx;
        if (
          activeMask[nxt] !== 1 ||
          visitedStamp[nxt] === curStamp ||
          (box !== null && isPointInGridBox(nx, ny, box))
        ) {
          continue;
        }
        visitedStamp[nxt] = curStamp;
        for (let j = i + 1; j < indices.length; j++) {
          if (assigned[j] === 0 && indices[j] === nxt) {
            assigned[j] = 1;
            group.push(nxt);
            remainingTargets--;
          }
        }
        bfsQueue[tail++] = nxt;
      }
    }

    groups.push(group);
  }

  return groups;
}

const MAX_CORRIDOR_FLOOD_RUN = 2;

function wouldExceedCorridorFloodRunLimit(
  width: number,
  height: number,
  tileKind: Uint8Array,
  mask: readonly boolean[],
  startIdx: number,
  maxRunSize: number,
  visitedStamp: Int32Array,
  stamp: number,
  bfsQueue: Int32Array,
): boolean {
  if (tileKind[startIdx] !== TIDE_TILE_CORRIDOR) {
    return false;
  }
  visitedStamp[startIdx] = stamp;
  let seenCount = 1;
  if (seenCount > maxRunSize) {
    return true;
  }
  let head = 0;
  let tail = 0;
  bfsQueue[tail++] = startIdx;

  while (head < tail) {
    const cur = bfsQueue[head++] ?? 0;
    const cx = cur % width;
    const cy = (cur - cx) / width;

    if (cy > 0) {
      const nxt = cur - width;
      if (
        visitedStamp[nxt] !== stamp &&
        tileKind[nxt] === TIDE_TILE_CORRIDOR &&
        mask[nxt] === true
      ) {
        visitedStamp[nxt] = stamp;
        seenCount++;
        if (seenCount > maxRunSize) return true;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cx + 1 < width) {
      const nxt = cur + 1;
      if (
        visitedStamp[nxt] !== stamp &&
        tileKind[nxt] === TIDE_TILE_CORRIDOR &&
        mask[nxt] === true
      ) {
        visitedStamp[nxt] = stamp;
        seenCount++;
        if (seenCount > maxRunSize) return true;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cy + 1 < height) {
      const nxt = cur + width;
      if (
        visitedStamp[nxt] !== stamp &&
        tileKind[nxt] === TIDE_TILE_CORRIDOR &&
        mask[nxt] === true
      ) {
        visitedStamp[nxt] = stamp;
        seenCount++;
        if (seenCount > maxRunSize) return true;
        bfsQueue[tail++] = nxt;
      }
    }
    if (cx > 0) {
      const nxt = cur - 1;
      if (
        visitedStamp[nxt] !== stamp &&
        tileKind[nxt] === TIDE_TILE_CORRIDOR &&
        mask[nxt] === true
      ) {
        visitedStamp[nxt] = stamp;
        seenCount++;
        if (seenCount > maxRunSize) return true;
        bfsQueue[tail++] = nxt;
      }
    }
  }

  return seenCount > maxRunSize;
}

function hasFloodedCorridorNeighbor(
  width: number,
  height: number,
  tileKind: Uint8Array,
  mask: readonly boolean[],
  x: number,
  y: number,
  idx: number,
): boolean {
  if (y > 0) {
    const nxt = idx - width;
    if (tileKind[nxt] === TIDE_TILE_CORRIDOR && mask[nxt] === true) return true;
  }
  if (x + 1 < width) {
    const nxt = idx + 1;
    if (tileKind[nxt] === TIDE_TILE_CORRIDOR && mask[nxt] === true) return true;
  }
  if (y + 1 < height) {
    const nxt = idx + width;
    if (tileKind[nxt] === TIDE_TILE_CORRIDOR && mask[nxt] === true) return true;
  }
  if (x > 0) {
    const nxt = idx - 1;
    if (tileKind[nxt] === TIDE_TILE_CORRIDOR && mask[nxt] === true) return true;
  }
  return false;
}

function hasFloodedNonCorridorNeighbor(
  width: number,
  height: number,
  tileKind: Uint8Array,
  mask: readonly boolean[],
  x: number,
  y: number,
  idx: number,
): boolean {
  if (y > 0) {
    const nxt = idx - width;
    if ((tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR && mask[nxt] === true) return true;
  }
  if (x + 1 < width) {
    const nxt = idx + 1;
    if ((tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR && mask[nxt] === true) return true;
  }
  if (y + 1 < height) {
    const nxt = idx + width;
    if ((tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR && mask[nxt] === true) return true;
  }
  if (x > 0) {
    const nxt = idx - 1;
    if ((tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR && mask[nxt] === true) return true;
  }
  return false;
}

const OCTILE_DX: readonly number[] = Object.freeze([0, 1, 1, 1, 0, -1, -1, -1]);
const OCTILE_DY: readonly number[] = Object.freeze([-1, -1, 0, 1, 1, 1, 0, -1]);

function mayTileRemovalReduceTacticalLoops(
  width: number,
  height: number,
  tileKind: Uint8Array,
  dry: Uint8Array,
  x: number,
  y: number,
  idx: number,
): boolean {
  if (tileKind[idx] === TIDE_TILE_CORRIDOR) {
    return true;
  }

  let dryCount = 0;
  let transitions = 0;
  let prevNonDry = false;
  let firstNonDry = false;

  for (let d = 0; d < 8; d++) {
    const nx = x + (OCTILE_DX[d] ?? 0);
    const ny = y + (OCTILE_DY[d] ?? 0);
    let isNonDry = true;
    if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
      const nIdx = ny * width + nx;
      if (dry[nIdx] === 1) {
        if (tileKind[nIdx] === TIDE_TILE_CORRIDOR) {
          return true;
        }
        isNonDry = false;
        dryCount++;
      }
    }
    if (d === 0) {
      firstNonDry = isNonDry;
    } else if (isNonDry && !prevNonDry) {
      transitions++;
    }
    prevNonDry = isNonDry;
  }
  if (firstNonDry && !prevNonDry) {
    transitions++;
  }

  // When all non-dry 8-neighbors form <= 1 contiguous arc in the 8-ring and
  // all dry 8-neighbors are non-corridor (forming the complementary contiguous
  // 4-connected arc), removing (x, y) cannot merge non-dry components, split
  // any dry room component, or detach any corridor/room boundary from a hole.
  return dryCount === 0 || transitions > 1;
}

interface TacticalLoopScratch {
  readonly roomComp: Int32Array;
  readonly compId: Int32Array;
  readonly queueIdx: Int32Array;
  readonly queueX: Int32Array;
  readonly queueY: Int32Array;
  readonly octOffsets: Int32Array;
}

interface TacticalLoopTracker {
  readonly mask: Uint8Array;
  readonly minLoops: number;
  readonly roomComp: Int32Array;
  readonly compId: Int32Array;
  readonly holeIsTactical: Uint8Array;
  currentLoops: number;
  minGuaranteedLoops: number;
  dirty: boolean;
  roomCompDirty: boolean;
}

function computeDryRoomComponents(
  width: number,
  height: number,
  tileKind: Uint8Array,
  dry: Uint8Array,
  roomComp: Int32Array,
  qi: Int32Array,
  qx: Int32Array,
  qy: Int32Array,
): void {
  roomComp.fill(-1);
  let roomCount = 0;
  let idx = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++, idx++) {
      if (
        roomComp[idx] !== -1 ||
        dry[idx] !== 1 ||
        (tileKind[idx] ?? 0) < TIDE_TILE_FLOOR
      ) {
        continue;
      }
      const id = roomCount++;
      roomComp[idx] = id;
      let qHead = 0;
      let qTail = 0;
      qi[qTail] = idx;
      qx[qTail] = x;
      qy[qTail] = y;
      qTail++;

      while (qHead < qTail) {
        const cur = qi[qHead] ?? 0;
        const cx = qx[qHead] ?? 0;
        const cy = qy[qHead] ?? 0;
        qHead++;

        if (cy > 0) {
          const nxt = cur - width;
          if (
            roomComp[nxt] === -1 &&
            dry[nxt] === 1 &&
            (tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR
          ) {
            roomComp[nxt] = id;
            qi[qTail] = nxt;
            qx[qTail] = cx;
            qy[qTail] = cy - 1;
            qTail++;
          }
        }
        if (cx + 1 < width) {
          const nxt = cur + 1;
          if (
            roomComp[nxt] === -1 &&
            dry[nxt] === 1 &&
            (tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR
          ) {
            roomComp[nxt] = id;
            qi[qTail] = nxt;
            qx[qTail] = cx + 1;
            qy[qTail] = cy;
            qTail++;
          }
        }
        if (cy + 1 < height) {
          const nxt = cur + width;
          if (
            roomComp[nxt] === -1 &&
            dry[nxt] === 1 &&
            (tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR
          ) {
            roomComp[nxt] = id;
            qi[qTail] = nxt;
            qx[qTail] = cx;
            qy[qTail] = cy + 1;
            qTail++;
          }
        }
        if (cx > 0) {
          const nxt = cur - 1;
          if (
            roomComp[nxt] === -1 &&
            dry[nxt] === 1 &&
            (tileKind[nxt] ?? 0) >= TIDE_TILE_FLOOR
          ) {
            roomComp[nxt] = id;
            qi[qTail] = nxt;
            qx[qTail] = cx - 1;
            qy[qTail] = cy;
            qTail++;
          }
        }
      }
    }
  }
}

/**
 * Exact O(W * H) topological tactical-loop counter via the Discrete Jordan Curve
 * Theorem on Z^2 (4-connected dry walkable paths are dual to 8-connected non-dry
 * barrier regions).
 *
 * Counts finite interior 8-connected non-dry hole components that:
 * 1. Contain at least one architectural `'wall'` tile (so room-interior flooded
 *    drainage trenches never masquerade as new flanking loops), AND
 * 2. Border at least one dry `'corridor'` tile or span >= 2 distinct 4-connected
 *    dry non-corridor room regions (excluding isolated single-room interior pillars).
 *
 * Also writes `compId` (`0` = outside, `1..N` = finite interior hole ID, `-1` = dry)
 * and optional `holeIsTactical[holeId]` (`0 | 1`) so subsequent single-tile loop queries
 * can apply exact O(1) topological neighborhood bounds before running a full scan.
 */
function computeTacticalLoopSnapshot(
  width: number,
  height: number,
  tileKind: Uint8Array,
  dry: Uint8Array,
  roomComp: Int32Array,
  compId: Int32Array,
  holeIsTactical: Uint8Array | null,
  qi: Int32Array,
  qx: Int32Array,
  qy: Int32Array,
  octOffsets: Int32Array,
  reuseRoomComp: boolean,
): number {
  if (width < 3 || height < 3) {
    return 0;
  }

  if (!reuseRoomComp) {
    computeDryRoomComponents(width, height, tileKind, dry, roomComp, qi, qx, qy);
  }

  compId.fill(-1);
  let outHead = 0;
  let outTail = 0;
  const lastRowOffset = (height - 1) * width;

  for (let x = 0; x < width; x++) {
    if (dry[x] === 0 && compId[x] === -1) {
      compId[x] = 0;
      qi[outTail] = x;
      qx[outTail] = x;
      qy[outTail] = 0;
      outTail++;
    }
    const bottomIdx = lastRowOffset + x;
    if (dry[bottomIdx] === 0 && compId[bottomIdx] === -1) {
      compId[bottomIdx] = 0;
      qi[outTail] = bottomIdx;
      qx[outTail] = x;
      qy[outTail] = height - 1;
      outTail++;
    }
  }
  for (let y = 1; y < height - 1; y++) {
    const leftIdx = y * width;
    if (dry[leftIdx] === 0 && compId[leftIdx] === -1) {
      compId[leftIdx] = 0;
      qi[outTail] = leftIdx;
      qx[outTail] = 0;
      qy[outTail] = y;
      outTail++;
    }
    const rightIdx = leftIdx + width - 1;
    if (dry[rightIdx] === 0 && compId[rightIdx] === -1) {
      compId[rightIdx] = 0;
      qi[outTail] = rightIdx;
      qx[outTail] = width - 1;
      qy[outTail] = y;
      outTail++;
    }
  }

  while (outHead < outTail) {
    const cur = qi[outHead] ?? 0;
    const cx = qx[outHead] ?? 0;
    const cy = qy[outHead] ?? 0;
    outHead++;

    const hasN = cy > 0;
    const hasS = cy + 1 < height;
    const hasW = cx > 0;
    const hasE = cx + 1 < width;

    if (hasN) {
      const row = cur - width;
      const ny = cy - 1;
      if (dry[row] === 0 && compId[row] === -1) {
        compId[row] = 0;
        qi[outTail] = row;
        qx[outTail] = cx;
        qy[outTail] = ny;
        outTail++;
      }
      if (hasW) {
        const nxt = row - 1;
        if (dry[nxt] === 0 && compId[nxt] === -1) {
          compId[nxt] = 0;
          qi[outTail] = nxt;
          qx[outTail] = cx - 1;
          qy[outTail] = ny;
          outTail++;
        }
      }
      if (hasE) {
        const nxt = row + 1;
        if (dry[nxt] === 0 && compId[nxt] === -1) {
          compId[nxt] = 0;
          qi[outTail] = nxt;
          qx[outTail] = cx + 1;
          qy[outTail] = ny;
          outTail++;
        }
      }
    }
    if (hasW) {
      const nxt = cur - 1;
      if (dry[nxt] === 0 && compId[nxt] === -1) {
        compId[nxt] = 0;
        qi[outTail] = nxt;
        qx[outTail] = cx - 1;
        qy[outTail] = cy;
        outTail++;
      }
    }
    if (hasE) {
      const nxt = cur + 1;
      if (dry[nxt] === 0 && compId[nxt] === -1) {
        compId[nxt] = 0;
        qi[outTail] = nxt;
        qx[outTail] = cx + 1;
        qy[outTail] = cy;
        outTail++;
      }
    }
    if (hasS) {
      const row = cur + width;
      const ny = cy + 1;
      if (dry[row] === 0 && compId[row] === -1) {
        compId[row] = 0;
        qi[outTail] = row;
        qx[outTail] = cx;
        qy[outTail] = ny;
        outTail++;
      }
      if (hasW) {
        const nxt = row - 1;
        if (dry[nxt] === 0 && compId[nxt] === -1) {
          compId[nxt] = 0;
          qi[outTail] = nxt;
          qx[outTail] = cx - 1;
          qy[outTail] = ny;
          outTail++;
        }
      }
      if (hasE) {
        const nxt = row + 1;
        if (dry[nxt] === 0 && compId[nxt] === -1) {
          compId[nxt] = 0;
          qi[outTail] = nxt;
          qx[outTail] = cx + 1;
          qy[outTail] = ny;
          outTail++;
        }
      }
    }
  }

  let nextHoleId = 1;
  let tacticalLoops = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x++) {
      const startIdx = rowOffset + x;
      if (dry[startIdx] === 1 || compId[startIdx] !== -1) {
        continue;
      }
      const holeId = nextHoleId++;
      let hHead = 0;
      let hTail = 0;
      compId[startIdx] = holeId;
      qi[hTail++] = startIdx;

      let containsWall = tileKind[startIdx] === TIDE_TILE_WALL;
      let touchesCorridor = false;
      let firstRoomComp = -1;
      let spansMultipleRooms = false;

      // Every tile inside a finite interior hole has 1 <= x <= width - 2 and
      // 1 <= y <= height - 2 (perimeter non-dry tiles were already labeled `0`),
      // so all 8 octile offsets are strictly in-bounds.
      while (hHead < hTail) {
        const cur = qi[hHead++] ?? 0;
        if (!containsWall && tileKind[cur] === TIDE_TILE_WALL) {
          containsWall = true;
        }
        for (let d = 0; d < 8; d++) {
          const nxt = cur + (octOffsets[d] ?? 0);
          if (dry[nxt] === 0) {
            if (compId[nxt] === -1) {
              compId[nxt] = holeId;
              qi[hTail++] = nxt;
            }
          } else if (tileKind[nxt] === TIDE_TILE_CORRIDOR) {
            touchesCorridor = true;
          } else {
            const rc = roomComp[nxt] ?? -1;
            if (rc !== -1) {
              if (firstRoomComp === -1) {
                firstRoomComp = rc;
              } else if (rc !== firstRoomComp) {
                spansMultipleRooms = true;
              }
            }
          }
        }
      }

      const isTactical = containsWall && (touchesCorridor || spansMultipleRooms);
      if (holeIsTactical !== null) {
        holeIsTactical[holeId] = isTactical ? 1 : 0;
      }
      if (isTactical) {
        tacticalLoops++;
      }
    }
  }

  return tacticalLoops;
}

/**
 * Inspects the 8-neighborhood of `(x, y)` in `compId` (`0` = outside, `>0` = hole ID).
 * Packs `(tacticalCount & 7) | (touchesOutside ? 8 : 0) | (hasAnyHole ? 16 : 0)`.
 * At most 4 distinct 8-connected components can touch any single cell in Z^2.
 */
function inspectTacticalNeighborhood(
  width: number,
  height: number,
  compId: Int32Array,
  holeIsTactical: Uint8Array,
  x: number,
  y: number,
  idx: number,
): number {
  let touchesOutside = x === 0 || x + 1 === width || y === 0 || y + 1 === height;
  let hasAnyHole = false;
  let th0 = 0;
  let th1 = 0;
  let th2 = 0;
  let th3 = 0;
  let tacticalCount = 0;

  const visitComp = (cid: number): void => {
    if (cid === 0) {
      touchesOutside = true;
    } else if (cid > 0) {
      hasAnyHole = true;
      if (
        holeIsTactical[cid] === 1 &&
        cid !== th0 &&
        cid !== th1 &&
        cid !== th2 &&
        cid !== th3
      ) {
        if (tacticalCount === 0) th0 = cid;
        else if (tacticalCount === 1) th1 = cid;
        else if (tacticalCount === 2) th2 = cid;
        else th3 = cid;
        tacticalCount++;
      }
    }
  };

  const hasN = y > 0;
  const hasS = y + 1 < height;
  const hasW = x > 0;
  const hasE = x + 1 < width;

  if (hasN) {
    const row = idx - width;
    visitComp(compId[row] ?? -1);
    if (hasW) visitComp(compId[row - 1] ?? -1);
    if (hasE) visitComp(compId[row + 1] ?? -1);
  }
  if (hasW) visitComp(compId[idx - 1] ?? -1);
  if (hasE) visitComp(compId[idx + 1] ?? -1);
  if (hasS) {
    const row = idx + width;
    visitComp(compId[row] ?? -1);
    if (hasW) visitComp(compId[row - 1] ?? -1);
    if (hasE) visitComp(compId[row + 1] ?? -1);
  }

  return tacticalCount | (touchesOutside ? 8 : 0) | (hasAnyHole ? 16 : 0);
}

function createTacticalLoopTracker(
  width: number,
  height: number,
  total: number,
  tileKind: Uint8Array,
  mask: Uint8Array,
  scratch: TacticalLoopScratch,
): TacticalLoopTracker | null {
  if (width < 3 || height < 3) {
    return null;
  }
  const roomComp = new Int32Array(total);
  const compId = new Int32Array(total);
  const holeIsTactical = new Uint8Array(total + 1);
  const baseLoops = computeTacticalLoopSnapshot(
    width,
    height,
    tileKind,
    mask,
    roomComp,
    compId,
    holeIsTactical,
    scratch.queueIdx,
    scratch.queueX,
    scratch.queueY,
    scratch.octOffsets,
    false,
  );
  if (baseLoops < 2) {
    return null;
  }
  return {
    mask,
    minLoops: Math.max(1, Math.floor(baseLoops / 2)),
    roomComp,
    compId,
    holeIsTactical,
    currentLoops: baseLoops,
    minGuaranteedLoops: baseLoops,
    dirty: false,
    roomCompDirty: false,
  };
}

function checkTrackerAllowsRemoval(
  width: number,
  height: number,
  tileKind: Uint8Array,
  tracker: TacticalLoopTracker,
  scratch: TacticalLoopScratch,
  x: number,
  y: number,
  idx: number,
  isCorridorTile: boolean,
  loopSnapshotBudget: CorrodeWorkBudget,
): boolean {
  // Exact O(1) lazy lower bound: removing any single tile touches at most 4 distinct
  // 8-connected holes in N8(idx), so even if every accepted tile since the last
  // snapshot plus this candidate dropped tactical loops by 4, loops remain >= minLoops.
  if (tracker.minGuaranteedLoops - 4 >= tracker.minLoops) {
    return true;
  }

  const total = width * height;
  if (tracker.dirty) {
    if (loopSnapshotBudget.remaining < total) {
      return false;
    }
    loopSnapshotBudget.remaining -= total;
    tracker.currentLoops = computeTacticalLoopSnapshot(
      width,
      height,
      tileKind,
      tracker.mask,
      tracker.roomComp,
      tracker.compId,
      tracker.holeIsTactical,
      scratch.queueIdx,
      scratch.queueX,
      scratch.queueY,
      scratch.octOffsets,
      !tracker.roomCompDirty,
    );
    tracker.minGuaranteedLoops = tracker.currentLoops;
    tracker.dirty = false;
    tracker.roomCompDirty = false;
  }

  const info = inspectTacticalNeighborhood(
    width,
    height,
    tracker.compId,
    tracker.holeIsTactical,
    x,
    y,
    idx,
  );
  const tacticalCount = info & 7;
  const touchesOutside = (info & 8) !== 0;
  const hasAnyHole = (info & 16) !== 0;

  // Exact O(1) lower bound: holes outside N8(idx) cannot lose tactical status.
  if (tracker.currentLoops - tacticalCount >= tracker.minLoops) {
    return true;
  }

  // Exact O(1) corridor reject: removing a corridor tile leaves `roomComp` invariant,
  // so touching OUTSIDE swallows exactly `tacticalCount` tactical holes, while an
  // interior merge of adjacent holes yields at most 1 tactical hole.
  if (isCorridorTile) {
    if (touchesOutside) {
      return false;
    }
    if (
      tracker.currentLoops - tacticalCount + (hasAnyHole ? 1 : 0) <
      tracker.minLoops
    ) {
      return false;
    }
  }

  if (loopSnapshotBudget.remaining < total) {
    return false;
  }
  loopSnapshotBudget.remaining -= total;
  tracker.mask[idx] = 0;
  const nextLoops = computeTacticalLoopSnapshot(
    width,
    height,
    tileKind,
    tracker.mask,
    isCorridorTile ? tracker.roomComp : scratch.roomComp,
    scratch.compId,
    null,
    scratch.queueIdx,
    scratch.queueX,
    scratch.queueY,
    scratch.octOffsets,
    isCorridorTile,
  );
  tracker.mask[idx] = 1;
  return nextLoops >= tracker.minLoops;
}

function findSpawnRoomProtectedTile(
  width: number,
  height: number,
  room: SafeRoomSnapshot,
  dry: Uint8Array,
  scanBudget: RoomTileScanBudget,
): Point | null {
  if (
    room.center !== null &&
    isPointInBounds(width, height, room.center) &&
    dry[room.center.y * width + room.center.x] === 1
  ) {
    return room.center;
  }
  if (!hasFiniteRoomBounds(room)) {
    return null;
  }

  const minX = Math.max(0, Math.floor(room.x));
  const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
  const minY = Math.max(0, Math.floor(room.y));
  const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
  if (!(minX <= maxX && minY <= maxY)) {
    return null;
  }

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (scanBudget.remaining <= 0) {
        return null;
      }
      scanBudget.remaining--;
      if (dry[y * width + x] === 1) {
        return { x, y };
      }
    }
  }

  return null;
}

/**
 * Deterministically builds the `width * height` low-lying tide mask for a floor.
 *
 * - Non-4F floors return an all-`false` array of length `width * height`.
 * - On 4F (`aqueduct`), marks redundant aqueduct corridors and varied local room
 *   drainage trenches while strictly protecting:
 *   1. Walls and stairs tiles, valid `spawn` room centers (falling back to
 *      `playerPos` only when no valid `spawn` room exists), `stairsPos`, every
 *      unresolved `'idle'` `encounter`, and every `shrine`, `sanctuary`, `vault`,
 *      `altar`, `eliteTrial`, active (untriggered, undisarmed) `trap` tile, and
 *      every `secretRoom` (`pos`, `crackedWallPos`, all `chamberTiles`, plus a dry
 *      main-side threshold neighbor for unrevealed cracked walls so mid-run reveal
 *      never encounters a flooded cut-vertex).
 *   2. Dry-tile graph connectivity (`G \ floodedTiles`), dry+trap-free connectivity
 *      (`G \ (activeTraps ∪ floodedTiles)`), and — when `'elite'` rooms exist —
 *      non-elite dry (`G \ (eliteRooms ∪ floodedTiles)`) and non-elite safe
 *      (`G \ (activeTraps ∪ eliteRooms ∪ floodedTiles)`) bypass connectivity so
 *      sole non-elite / hazard-free bypass corridors are never flooded and active
 *      traps are never marooned.
 *   3. Fair corridor timing (4-connected flooded corridor runs never exceed 2 tiles
 *      so every flooded shortcut is cleanly crossable within the 4-turn tide period)
 *      and flanking loops (floors with >= 2 base dry loops retain >= 1 dry flanking
 *      loop in `G \ floodedTiles`, and floors with >= 2 base dry+trap-free loops
 *      retain >= 1 simultaneously dry+trap-free flanking loop in
 *      `G \ (activeTraps ∪ floodedTiles)` — and analogously for non-elite bypass
 *      graphs when `'elite'` rooms exist — during surge).
 *   4. Raised safe walkways inside every room (>= 60% of each room's walkable tiles
 *      remain dry and trap-free when available).
 */
export function buildCorrodeTideMask(floor: DungeonFloor): readonly boolean[] {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return [];
  }
  return buildCorrodeTideMaskFromGrid(floor, grid, readSafeFloorIndex(floor));
}

function buildCorrodeTideMaskFromGrid(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  floorIndex: number,
): readonly boolean[] {
  const { width, height, tiles } = grid;
  const total = width * height;
  const mask = new Array<boolean>(total).fill(false);

  const profile = getFloorStructuralProfile(floorIndex);
  if (profile.corrodeTidePeriod <= 0) {
    return mask;
  }

  // 1. Mark all walkable tiles as initially dry, classify tile kinds, and record protected tiles.
  const dry = new Uint8Array(total);
  const protectedMask = new Uint8Array(total);
  const tileKind = new Uint8Array(total);
  let totalWalkable = 0;

  for (let i = 0; i < total; i++) {
    const tile = readSafeTileAtIndex(tiles, i);
    if (!isWallOrMissingTile(tile)) {
      dry[i] = 1;
      totalWalkable++;
      if (tile === 'corridor') {
        tileKind[i] = TIDE_TILE_CORRIDOR;
      } else if (tile === 'floor') {
        tileKind[i] = TIDE_TILE_FLOOR;
      } else {
        tileKind[i] = TIDE_TILE_OTHER_WALKABLE;
        if (tile === 'stairs_down') {
          protectedMask[i] = 1;
        }
      }
    } else {
      protectedMask[i] = 1;
    }
  }

  if (totalWalkable <= 1) {
    return mask;
  }

  // Single-snapshot all floor metadata upfront so throwing/flipping getters fail closed
  // with an all-false (dry) mask and every floor.* property is read at most once.
  const roomsSnap = snapshotSafeRoomsProp(floor);
  if (!roomsSnap.ok) {
    return mask;
  }
  const stairsPosSnap = snapshotOptionalPointProp(
    floor,
    'stairsPos',
    width,
    height,
  );
  if (!stairsPosSnap.ok) {
    return mask;
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return mask;
  }
  const encountersSnap = snapshotOptionalArrayProp(floor, 'encounters');
  if (!encountersSnap.ok) {
    return mask;
  }
  const shrinesSnap = snapshotSafePoiProp(floor, 'shrines', width, height);
  if (!shrinesSnap.ok) {
    return mask;
  }
  const sanctuariesSnap = snapshotSafePoiProp(
    floor,
    'sanctuaries',
    width,
    height,
  );
  if (!sanctuariesSnap.ok) {
    return mask;
  }
  const vaultsSnap = snapshotSafePoiProp(floor, 'vaults', width, height);
  if (!vaultsSnap.ok) {
    return mask;
  }
  const altarsSnap = snapshotSafePoiProp(floor, 'altars', width, height);
  if (!altarsSnap.ok) {
    return mask;
  }
  const eliteTrialsSnap = snapshotSafePoiProp(
    floor,
    'eliteTrials',
    width,
    height,
  );
  if (!eliteTrialsSnap.ok) {
    return mask;
  }
  const trapsSnap = snapshotSafeTrapsProp(floor, width, height, false);
  if (!trapsSnap.ok) {
    return mask;
  }
  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return mask;
  }

  // Sort rooms deterministically up front so spawn protection and room drainage are
  // completely invariant to `floor.rooms` array order.
  const sortedRooms = roomsSnap.rooms.slice().sort(compareRoomsDeterministic);

  markProtectedPoint(protectedMask, width, height, stairsPosSnap.point);
  if (encountersSnap.items !== null) {
    for (let i = 0; i < encountersSnap.items.length; i++) {
      const encounter = encountersSnap.items[i];
      if (
        encounter === undefined ||
        encounter === null ||
        typeof encounter !== 'object'
      ) {
        continue;
      }
      let isArr: boolean;
      try {
        isArr = Array.isArray(encounter);
      } catch {
        return mask;
      }
      if (isArr) {
        continue;
      }
      const resolvedRead = tryReadProp(encounter, 'resolved');
      if (!resolvedRead.ok) {
        return mask;
      }
      if (resolvedRead.value) {
        continue;
      }
      const aiStateRead = tryReadProp(encounter, 'aiState');
      if (!aiStateRead.ok) {
        return mask;
      }
      if (aiStateRead.value !== 'idle') {
        continue;
      }
      const posSnap = snapshotOptionalPointProp(
        encounter,
        'pos',
        width,
        height,
      );
      if (!posSnap.ok) {
        return mask;
      }
      markProtectedPoint(protectedMask, width, height, posSnap.point);
    }
  }
  for (const poiList of [
    shrinesSnap.items,
    sanctuariesSnap.items,
    vaultsSnap.items,
    altarsSnap.items,
    eliteTrialsSnap.items,
  ]) {
    for (let i = 0; i < poiList.length; i++) {
      const item = poiList[i];
      if (item !== undefined) {
        markProtectedPoint(protectedMask, width, height, item.pos);
      }
    }
  }
  for (let i = 0; i < trapsSnap.items.length; i++) {
    const trap = trapsSnap.items[i];
    if (trap !== undefined && !trap.triggered && !trap.disarmed) {
      markProtectedPoint(protectedMask, width, height, trap.pos);
    }
  }
  for (let i = 0; i < secretRoomsSnap.items.length; i++) {
    const secretRoom = secretRoomsSnap.items[i];
    if (secretRoom === undefined) {
      continue;
    }
    markProtectedPoint(protectedMask, width, height, secretRoom.pos);
    markProtectedPoint(protectedMask, width, height, secretRoom.crackedWallPos);
    for (let j = 0; j < secretRoom.chamberTiles.length; j++) {
      markProtectedPoint(
        protectedMask,
        width,
        height,
        secretRoom.chamberTiles[j],
      );
    }
  }

  // 2. Map tiles to their enclosing room (if any) and establish per-room dry high-ground quotas.
  const roomIndexByTile = new Int32Array(total).fill(-1);
  const roomDryCount = new Int32Array(sortedRooms.length);
  const roomMinDry = new Int32Array(sortedRooms.length);
  const roomAssignScanBudget = createRoomTileScanBudget(total);
  let roomAssignExhausted = false;
  let assignedRoomLimit = sortedRooms.length;

  for (let r = 0; r < sortedRooms.length; r++) {
    const room = sortedRooms[r];
    if (room === undefined || !hasFiniteRoomBounds(room)) {
      continue;
    }
    const minX = Math.max(0, Math.floor(room.x));
    const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
    const minY = Math.max(0, Math.floor(room.y));
    const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
    if (!(minX <= maxX && minY <= maxY)) {
      continue;
    }
    const roomArea = (maxX - minX + 1) * (maxY - minY + 1);
    if (roomAssignScanBudget.remaining < roomArea) {
      roomAssignExhausted = true;
      assignedRoomLimit = r;
      break;
    }
    roomAssignScanBudget.remaining -= roomArea;
    let walkableInRoom = 0;
    for (let y = minY; y <= maxY; y++) {
      const rowOff = y * width;
      for (let x = minX; x <= maxX; x++) {
        const idx = rowOff + x;
        if (dry[idx] === 1 && roomIndexByTile[idx] === -1) {
          roomIndexByTile[idx] = r;
          walkableInRoom++;
        }
      }
    }
    roomDryCount[r] = walkableInRoom;
    roomMinDry[r] =
      walkableInRoom > 0 ? Math.max(1, Math.floor((walkableInRoom * 3 + 4) / 5)) : 0;
  }

  // Mark active traps as non-safe in `dry` so connectivity and tactical-loop checks
  // preserve G \ (activeTraps U floodedTiles), while keeping a `walkableDry` snapshot
  // so flooding never maroons an active trap tile or collapses dry flanking loops
  // in G \ floodedTiles.
  let walkableDry: Uint8Array | null = null;
  for (let i = 0; i < trapsSnap.items.length; i++) {
    const trap: SafeTrapSnapshotItem | undefined = trapsSnap.items[i];
    if (
      trap === undefined ||
      trap.triggered ||
      trap.disarmed ||
      trap.pos === null
    ) {
      continue;
    }
    const idx = trap.pos.y * width + trap.pos.x;
    if (dry[idx] === 1) {
      if (walkableDry === null) {
        walkableDry = dry.slice();
      }
      dry[idx] = 0;
      const r = roomIndexByTile[idx] ?? -1;
      if (r !== -1) {
        roomDryCount[r] = (roomDryCount[r] ?? 0) - 1;
      }
    }
  }

  // When valid `'elite'` rooms exist, also track `nonEliteDry` (G \ (activeTraps U eliteRooms U floodedTiles))
  // and `nonEliteWalkableDry` (G \ (eliteRooms U floodedTiles)) via O(E + W*H) difference-array
  // box filling so flooding can never sever a sole non-elite (or sole clean non-elite) bypass
  // corridor while leaving floors without `'elite'` rooms 100% bit-identical. When 2..16 distinct
  // `'elite'` rooms exist, track compact `GridBox` bounds (zero per-elite full-grid mask clones!)
  // for per-elite-room connectivity (G \ (activeTraps U E_i U floodedTiles) and G \ (E_i U floodedTiles)).
  const eliteBoxes: GridBox[] = [];
  const seenEliteBounds = new Set<string>();
  for (const room of sortedRooms) {
    if (room.kind === 'elite' && isValidInBoundsRoom(room, width, height)) {
      const boundsKey = `${room.x},${room.y},${room.width},${room.height}`;
      if (!seenEliteBounds.has(boundsKey)) {
        seenEliteBounds.add(boundsKey);
        eliteBoxes.push({
          minX: room.x,
          maxX: room.x + room.width - 1,
          minY: room.y,
          maxY: room.y + room.height - 1,
        });
      }
    }
  }
  let allEliteMask: Uint8Array | null = null;
  let nonEliteDry: Uint8Array | null = null;
  let nonEliteWalkableDry: Uint8Array | null = null;
  let eliteGuardOverflow = false;
  const singleEliteDryBoxes: GridBox[] = [];
  const singleEliteWalkableDryBoxes: GridBox[] = [];
  if (eliteBoxes.length > 0) {
    allEliteMask = new Uint8Array(total);
    fillBoxesIntoMask(width, height, eliteBoxes, allEliteMask);
    nonEliteDry = dry.slice();
    nonEliteWalkableDry = walkableDry !== null ? walkableDry.slice() : null;
    let nonEliteDryZeroed = 0;
    let nonEliteWalkableDryZeroed = 0;
    for (let i = 0; i < total; i++) {
      if (allEliteMask[i] !== 1) {
        continue;
      }
      if (nonEliteDry[i] === 1) {
        nonEliteDry[i] = 0;
        nonEliteDryZeroed++;
      }
      if (nonEliteWalkableDry !== null && nonEliteWalkableDry[i] === 1) {
        nonEliteWalkableDry[i] = 0;
        nonEliteWalkableDryZeroed++;
      }
    }
    if (nonEliteDryZeroed === 0) {
      nonEliteDry = null;
    }
    if (nonEliteWalkableDryZeroed === 0) {
      nonEliteWalkableDry = null;
    }
    if (
      eliteBoxes.length >= 2 &&
      eliteBoxes.length <= MAX_CORRODE_ELITE_GUARD_ROOMS
    ) {
      if (nonEliteDryZeroed > 0) {
        const singleDryCounts = countMaskTilesInBoxes(
          width,
          height,
          dry,
          eliteBoxes,
        );
        for (let i = 0; i < eliteBoxes.length; i++) {
          const box = eliteBoxes[i];
          const zeroed = singleDryCounts[i] ?? 0;
          if (box !== undefined && zeroed > 0 && zeroed < nonEliteDryZeroed) {
            singleEliteDryBoxes.push(box);
          }
        }
      }
      if (walkableDry !== null && nonEliteWalkableDryZeroed > 0) {
        const singleWalkableCounts = countMaskTilesInBoxes(
          width,
          height,
          walkableDry,
          eliteBoxes,
        );
        for (let i = 0; i < eliteBoxes.length; i++) {
          const box = eliteBoxes[i];
          const zeroed = singleWalkableCounts[i] ?? 0;
          if (
            box !== undefined &&
            zeroed > 0 &&
            zeroed < nonEliteWalkableDryZeroed
          ) {
            singleEliteWalkableDryBoxes.push(box);
          }
        }
      }
    } else if (
      eliteBoxes.length > MAX_CORRODE_ELITE_GUARD_ROOMS &&
      (nonEliteDryZeroed > 0 || nonEliteWalkableDryZeroed > 0)
    ) {
      // Fail-closed O(W * H) multi-elite overflow guard: by exact non-elite dominance,
      // any tile outside `allEliteMask` and non-adjacent to `allEliteMask` preserves
      // every single-elite graph `G \ (E_i U ...)` whenever it preserves `nonEliteDry`
      // and `nonEliteWalkableDry`. Protecting `allEliteMask` and its 4-orthogonal
      // neighborhood preserves all single-elite connectivity with zero extra RAM.
      eliteGuardOverflow = true;
      for (let y = 0; y < height; y++) {
        const rowOff = y * width;
        for (let x = 0; x < width; x++) {
          const i = rowOff + x;
          if (allEliteMask[i] !== 1) {
            continue;
          }
          protectedMask[i] = 1;
          if (y > 0) {
            protectedMask[i - width] = 1;
          }
          if (x + 1 < width) {
            protectedMask[i + 1] = 1;
          }
          if (y + 1 < height) {
            protectedMask[i + width] = 1;
          }
          if (x > 0) {
            protectedMask[i - 1] = 1;
          }
        }
      }
    }
  }

  // For each unrevealed secret room whose cracked wall separates its chamber from
  // main-dungeon walkable tiles, preserve at least one dry main-side threshold neighbor
  // per connected component across every active connectivity mask (`dry`, `walkableDry`,
  // `nonEliteDry`, `nonEliteWalkableDry`, `singleElite*`) so mid-run `revealSecretRoom`
  // never encounters a flooded cut-vertex or loses a trap-free / non-elite bypass.
  let doorwayGroupsByTile: Map<number, MaskNeighborGroup[]> | null = null;
  let unrevealedDoorwayNeighborMask: Uint8Array | null = null;
  if (secretRoomsSnap.items.length > 0) {
    const connectivityViews: MaskView[] = [{ mask: dry, excludedBox: null }];
    if (walkableDry !== null) {
      connectivityViews.push({ mask: walkableDry, excludedBox: null });
    }
    if (nonEliteDry !== null) {
      connectivityViews.push({ mask: nonEliteDry, excludedBox: null });
    }
    if (nonEliteWalkableDry !== null) {
      connectivityViews.push({ mask: nonEliteWalkableDry, excludedBox: null });
    }
    for (const box of singleEliteDryBoxes) {
      connectivityViews.push({ mask: dry, excludedBox: box });
    }
    if (walkableDry !== null) {
      for (const box of singleEliteWalkableDryBoxes) {
        connectivityViews.push({ mask: walkableDry, excludedBox: box });
      }
    }

    const allSecretTileIndices = new Set<number>();
    for (let i = 0; i < secretRoomsSnap.items.length; i++) {
      const secretRoom = secretRoomsSnap.items[i];
      if (secretRoom === undefined) {
        continue;
      }
      if (secretRoom.pos !== null) {
        allSecretTileIndices.add(secretRoom.pos.y * width + secretRoom.pos.x);
      }
      if (secretRoom.crackedWallPos !== null) {
        allSecretTileIndices.add(
          secretRoom.crackedWallPos.y * width + secretRoom.crackedWallPos.x,
        );
      }
      for (let j = 0; j < secretRoom.chamberTiles.length; j++) {
        const tilePos = secretRoom.chamberTiles[j];
        if (tilePos !== undefined) {
          allSecretTileIndices.add(tilePos.y * width + tilePos.x);
        }
      }
    }

    let doorwayVisitedStamp: Int32Array | null = null;
    let doorwayBfsQueue: Int32Array | null = null;
    const doorwayStampState = { value: 0 };
    const doorwayBfsBudget: CorrodeWorkBudget = {
      remaining: MAX_CORRODE_TIDE_BFS_WORK,
    };
    let doorwayConstraintCount = 0;
    const processedCrackedWalls = new Set<number>();

    for (let i = 0; i < secretRoomsSnap.items.length; i++) {
      const secretRoom: SafeSecretRoomSnapshot | undefined =
        secretRoomsSnap.items[i];
      if (secretRoom === undefined || secretRoom.crackedWallPos === null) {
        continue;
      }
      const cwX: number = secretRoom.crackedWallPos.x;
      const cwY: number = secretRoom.crackedWallPos.y;
      const cwIdx = cwY * width + cwX;
      if (tileKind[cwIdx] !== TIDE_TILE_WALL || processedCrackedWalls.has(cwIdx)) {
        continue;
      }

      const ownChamberIndices = new Set<number>();
      if (secretRoom.pos !== null) {
        ownChamberIndices.add(secretRoom.pos.y * width + secretRoom.pos.x);
      }
      for (let j = 0; j < secretRoom.chamberTiles.length; j++) {
        const tilePos = secretRoom.chamberTiles[j];
        if (tilePos !== undefined) {
          ownChamberIndices.add(tilePos.y * width + tilePos.x);
        }
      }

      let hasChamberNeighbor = false;
      const mainNeighbors: number[] = [];
      for (const [dx, dy] of CARDINAL_DIRS) {
        const nx = cwX + dx;
        const ny = cwY + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
          continue;
        }
        const nIdx = ny * width + nx;
        if (tileKind[nIdx] === TIDE_TILE_WALL) {
          continue;
        }
        if (ownChamberIndices.has(nIdx)) {
          hasChamberNeighbor = true;
        } else if (!allSecretTileIndices.has(nIdx)) {
          mainNeighbors.push(nIdx);
        }
      }

      if (!hasChamberNeighbor || mainNeighbors.length === 0) {
        continue;
      }
      processedCrackedWalls.add(cwIdx);

      if (eliteGuardOverflow) {
        for (const nIdx of mainNeighbors) {
          protectedMask[nIdx] = 1;
        }
        continue;
      }

      if (mainNeighbors.length === 1) {
        const soleIdx = mainNeighbors[0];
        if (soleIdx !== undefined) {
          for (const activeView of connectivityViews) {
            if (isIdxActiveInView(width, activeView, soleIdx)) {
              protectedMask[soleIdx] = 1;
              break;
            }
          }
        }
        continue;
      }

      if (
        doorwayBfsBudget.remaining <= 0 ||
        doorwayConstraintCount >= MAX_CORRODE_DOORWAY_CONSTRAINTS
      ) {
        for (const nIdx of mainNeighbors) {
          protectedMask[nIdx] = 1;
        }
        continue;
      }

      if (doorwayVisitedStamp === null) {
        doorwayVisitedStamp = new Int32Array(total);
        doorwayBfsQueue = new Int32Array(total);
      }
      const bfsQ = doorwayBfsQueue;
      if (bfsQ === null) {
        continue;
      }

      for (const activeView of connectivityViews) {
        if (
          doorwayBfsBudget.remaining <= 0 ||
          doorwayConstraintCount >= MAX_CORRODE_DOORWAY_CONSTRAINTS
        ) {
          for (const nIdx of mainNeighbors) {
            protectedMask[nIdx] = 1;
          }
          break;
        }
        const groups = partitionIndicesByMaskComponent(
          width,
          height,
          activeView,
          mainNeighbors,
          doorwayVisitedStamp,
          doorwayStampState,
          bfsQ,
          doorwayBfsBudget,
        );
        if (groups === null) {
          // Fail closed when doorway BFS work budget is exhausted: protect all main-side
          // threshold neighbors so unrevealed secret room entry stays strictly dry.
          for (const nIdx of mainNeighbors) {
            protectedMask[nIdx] = 1;
          }
          break;
        }
        for (const group of groups) {
          if (group.length === 1) {
            const soleIdx = group[0];
            if (soleIdx !== undefined) {
              protectedMask[soleIdx] = 1;
            }
          } else if (group.length >= 2) {
            doorwayConstraintCount++;
            const constraint: MaskNeighborGroup = { view: activeView, group };
            if (doorwayGroupsByTile === null) {
              doorwayGroupsByTile = new Map<number, MaskNeighborGroup[]>();
            }
            if (unrevealedDoorwayNeighborMask === null) {
              unrevealedDoorwayNeighborMask = new Uint8Array(total);
            }
            for (const nIdx of group) {
              unrevealedDoorwayNeighborMask[nIdx] = 1;
              let tileConstraints = doorwayGroupsByTile.get(nIdx);
              if (tileConstraints === undefined) {
                tileConstraints = [];
                doorwayGroupsByTile.set(nIdx, tileConstraints);
              }
              tileConstraints.push(constraint);
            }
          }
        }
      }
    }
  }

  // Protect a dry+trap-free anchor inside each valid `spawn` room (falling back to
  // `playerPos` only when no `spawn` room contains a dry+trap-free tile).
  let hasValidSpawnRoom = false;
  const spawnScanBudget = createRoomTileScanBudget(total);
  for (const room of sortedRooms) {
    if (room.kind !== 'spawn') {
      continue;
    }
    const spawnAnchor = findSpawnRoomProtectedTile(
      width,
      height,
      room,
      dry,
      spawnScanBudget,
    );
    if (spawnAnchor !== null) {
      markProtectedPoint(protectedMask, width, height, spawnAnchor);
      hasValidSpawnRoom = true;
    }
  }
  if (!hasValidSpawnRoom) {
    markProtectedPoint(protectedMask, width, height, playerPosSnap.point);
  }

  const loopScratch: TacticalLoopScratch = {
    roomComp: new Int32Array(total),
    compId: new Int32Array(total),
    queueIdx: new Int32Array(total),
    queueX: new Int32Array(total),
    queueY: new Int32Array(total),
    octOffsets: new Int32Array([
      -width - 1,
      -width,
      -width + 1,
      -1,
      1,
      width - 1,
      width,
      width + 1,
    ]),
  };
  const dryLoopTracker = createTacticalLoopTracker(
    width,
    height,
    total,
    tileKind,
    dry,
    loopScratch,
  );
  const walkableDryLoopTracker =
    walkableDry !== null
      ? createTacticalLoopTracker(
          width,
          height,
          total,
          tileKind,
          walkableDry,
          loopScratch,
        )
      : null;
  const nonEliteDryLoopTracker =
    nonEliteDry !== null
      ? createTacticalLoopTracker(
          width,
          height,
          total,
          tileKind,
          nonEliteDry,
          loopScratch,
        )
      : null;
  const nonEliteWalkableDryLoopTracker =
    nonEliteWalkableDry !== null
      ? createTacticalLoopTracker(
          width,
          height,
          total,
          tileKind,
          nonEliteWalkableDry,
          loopScratch,
        )
      : null;

  const visitedStamp = new Int32Array(total);
  const bfsQueue = loopScratch.queueIdx;
  const bfsBudget: CorrodeWorkBudget = {
    remaining: MAX_CORRODE_TIDE_BFS_WORK,
  };
  const loopSnapshotBudget: CorrodeWorkBudget = {
    remaining: MAX_CORRODE_LOOP_SNAPSHOT_WORK,
  };
  const dryArtCache = createMaskArticulationCache(dry);
  const walkableDryArtCache =
    walkableDry !== null ? createMaskArticulationCache(walkableDry) : null;
  const nonEliteDryArtCache =
    nonEliteDry !== null ? createMaskArticulationCache(nonEliteDry) : null;
  const nonEliteWalkableDryArtCache =
    nonEliteWalkableDry !== null
      ? createMaskArticulationCache(nonEliteWalkableDry)
      : null;
  let tarjanScratch: TarjanScratch | null = null;
  const getTarjanScratch = (): TarjanScratch => {
    if (tarjanScratch === null) {
      tarjanScratch = {
        disc: new Int32Array(total),
        low: new Int32Array(total),
        parent: new Int32Array(total),
        stackNode: new Int32Array(total),
        stackDir: new Uint8Array(total),
      };
    }
    return tarjanScratch;
  };
  let stamp = 0;
  let floodedCount = 0;

  const nextStamp = (): number => {
    if (stamp === 0x7fffffff) {
      visitedStamp.fill(0);
      stamp = 1;
      return stamp;
    }
    stamp++;
    return stamp;
  };

  const tryFloodTile = (x: number, y: number): boolean => {
    const idx = y * width + x;
    if (dry[idx] !== 1 || protectedMask[idx] === 1) {
      return false;
    }
    const r = roomIndexByTile[idx] ?? -1;
    if (r === -1) {
      if (roomAssignExhausted) {
        return false;
      }
    } else if ((roomDryCount[r] ?? 0) <= (roomMinDry[r] ?? 0)) {
      return false;
    }
    if (
      unrevealedDoorwayNeighborMask !== null &&
      unrevealedDoorwayNeighborMask[idx] === 1 &&
      doorwayGroupsByTile !== null
    ) {
      const tileConstraints = doorwayGroupsByTile.get(idx);
      if (tileConstraints !== undefined) {
        for (let i = 0; i < tileConstraints.length; i++) {
          const constraint = tileConstraints[i];
          if (
            constraint !== undefined &&
            isIdxActiveInView(width, constraint.view, idx) &&
            !hasOtherActiveTile(width, constraint.view, constraint.group, idx)
          ) {
            return false;
          }
        }
      }
    }
    const isCorridorTile = tileKind[idx] === TIDE_TILE_CORRIDOR;
    if (isCorridorTile) {
      if (
        wouldExceedCorridorFloodRunLimit(
          width,
          height,
          tileKind,
          mask,
          idx,
          MAX_CORRIDOR_FLOOD_RUN,
          visitedStamp,
          nextStamp(),
          bfsQueue,
        ) ||
        hasFloodedNonCorridorNeighbor(width, height, tileKind, mask, x, y, idx)
      ) {
        return false;
      }
    } else if (hasFloodedCorridorNeighbor(width, height, tileKind, mask, x, y, idx)) {
      return false;
    }
    if (
      !canRemoveWithoutDisconnectingDry(
        width,
        height,
        dry,
        visitedStamp,
        nextStamp(),
        bfsQueue,
        x,
        y,
        bfsBudget,
        dryArtCache,
        getTarjanScratch,
      )
    ) {
      return false;
    }
    if (
      walkableDry !== null &&
      hasCardinalMaskDifference(width, height, dry, walkableDry, x, y, idx)
    ) {
      if (
        !canRemoveWithoutDisconnectingDry(
          width,
          height,
          walkableDry,
          visitedStamp,
          nextStamp(),
          bfsQueue,
          x,
          y,
          bfsBudget,
          walkableDryArtCache,
          getTarjanScratch,
        )
      ) {
        return false;
      }
    }
    const isNonEliteDryTile = nonEliteDry !== null && nonEliteDry[idx] === 1;
    if (nonEliteDry !== null && isNonEliteDryTile) {
      if (
        !canRemoveWithoutDisconnectingDry(
          width,
          height,
          nonEliteDry,
          visitedStamp,
          nextStamp(),
          bfsQueue,
          x,
          y,
          bfsBudget,
          nonEliteDryArtCache,
          getTarjanScratch,
        )
      ) {
        return false;
      }
    }
    const isNonEliteWalkableDryTile =
      nonEliteWalkableDry !== null && nonEliteWalkableDry[idx] === 1;
    if (
      nonEliteWalkableDry !== null &&
      isNonEliteWalkableDryTile &&
      (nonEliteDry === null ||
        !isNonEliteDryTile ||
        hasCardinalMaskDifference(
          width,
          height,
          nonEliteDry,
          nonEliteWalkableDry,
          x,
          y,
          idx,
        ))
    ) {
      if (
        !canRemoveWithoutDisconnectingDry(
          width,
          height,
          nonEliteWalkableDry,
          visitedStamp,
          nextStamp(),
          bfsQueue,
          x,
          y,
          bfsBudget,
          nonEliteWalkableDryArtCache,
          getTarjanScratch,
        )
      ) {
        return false;
      }
    }
    if (singleEliteDryBoxes.length > 0) {
      // Exact non-elite dominance: when `idx` and all its dry 4-neighbors lie outside
      // every elite room, `nonEliteDry \ {idx}` already connects all dry 4-neighbors
      // inside `(dry \ E_i) \ {idx}` for every elite room E_i.
      const dominatedByNonElite =
        isNonEliteDryTile &&
        allEliteMask !== null &&
        !hasDryCardinalNeighborInMask(
          width,
          height,
          dry,
          allEliteMask,
          x,
          y,
          idx,
        );
      if (!dominatedByNonElite) {
        for (let i = 0; i < singleEliteDryBoxes.length; i++) {
          const box = singleEliteDryBoxes[i];
          if (box !== undefined && !isPointInGridBox(x, y, box)) {
            if (
              !canRemoveWithoutDisconnectingDryExcludingBox(
                width,
                height,
                dry,
                box,
                visitedStamp,
                nextStamp(),
                bfsQueue,
                x,
                y,
                bfsBudget,
              )
            ) {
              return false;
            }
          }
        }
      }
    }
    if (walkableDry !== null && singleEliteWalkableDryBoxes.length > 0) {
      const dominatedByNonEliteWalkable =
        isNonEliteWalkableDryTile &&
        allEliteMask !== null &&
        !hasDryCardinalNeighborInMask(
          width,
          height,
          walkableDry,
          allEliteMask,
          x,
          y,
          idx,
        );
      if (!dominatedByNonEliteWalkable) {
        for (let i = 0; i < singleEliteWalkableDryBoxes.length; i++) {
          const box = singleEliteWalkableDryBoxes[i];
          if (box !== undefined && !isPointInGridBox(x, y, box)) {
            if (
              !canRemoveWithoutDisconnectingDryExcludingBox(
                width,
                height,
                walkableDry,
                box,
                visitedStamp,
                nextStamp(),
                bfsQueue,
                x,
                y,
                bfsBudget,
              )
            ) {
              return false;
            }
          }
        }
      }
    }

    if (
      dryLoopTracker !== null &&
      mayTileRemovalReduceTacticalLoops(width, height, tileKind, dry, x, y, idx) &&
      !checkTrackerAllowsRemoval(
        width,
        height,
        tileKind,
        dryLoopTracker,
        loopScratch,
        x,
        y,
        idx,
        isCorridorTile,
        loopSnapshotBudget,
      )
    ) {
      return false;
    }
    if (
      walkableDryLoopTracker !== null &&
      walkableDry !== null &&
      mayTileRemovalReduceTacticalLoops(
        width,
        height,
        tileKind,
        walkableDry,
        x,
        y,
        idx,
      ) &&
      !checkTrackerAllowsRemoval(
        width,
        height,
        tileKind,
        walkableDryLoopTracker,
        loopScratch,
        x,
        y,
        idx,
        isCorridorTile,
        loopSnapshotBudget,
      )
    ) {
      return false;
    }
    if (
      nonEliteDryLoopTracker !== null &&
      nonEliteDry !== null &&
      isNonEliteDryTile &&
      mayTileRemovalReduceTacticalLoops(
        width,
        height,
        tileKind,
        nonEliteDry,
        x,
        y,
        idx,
      ) &&
      !checkTrackerAllowsRemoval(
        width,
        height,
        tileKind,
        nonEliteDryLoopTracker,
        loopScratch,
        x,
        y,
        idx,
        isCorridorTile,
        loopSnapshotBudget,
      )
    ) {
      return false;
    }
    if (
      nonEliteWalkableDryLoopTracker !== null &&
      nonEliteWalkableDry !== null &&
      isNonEliteWalkableDryTile &&
      mayTileRemovalReduceTacticalLoops(
        width,
        height,
        tileKind,
        nonEliteWalkableDry,
        x,
        y,
        idx,
      ) &&
      !checkTrackerAllowsRemoval(
        width,
        height,
        tileKind,
        nonEliteWalkableDryLoopTracker,
        loopScratch,
        x,
        y,
        idx,
        isCorridorTile,
        loopSnapshotBudget,
      )
    ) {
      return false;
    }

    const updateTrackerOnAccept = (tracker: TacticalLoopTracker | null): void => {
      if (tracker === null) return;
      if (!tracker.dirty && isCorridorTile) {
        const info = inspectTacticalNeighborhood(
          width,
          height,
          tracker.compId,
          tracker.holeIsTactical,
          x,
          y,
          idx,
        );
        const touchesOutside = (info & 8) !== 0;
        const hasAnyHole = (info & 16) !== 0;
        if (touchesOutside && !hasAnyHole) {
          tracker.compId[idx] = 0;
          return;
        }
      }
      tracker.dirty = true;
      if (!isCorridorTile) {
        tracker.roomCompDirty = true;
      }
      tracker.minGuaranteedLoops = Math.max(0, tracker.minGuaranteedLoops - 4);
    };

    dry[idx] = 0;
    dryArtCache.valid = false;
    dryArtCache.bfsWorkSinceDirty = 0;
    updateTrackerOnAccept(dryLoopTracker);
    if (walkableDry !== null) {
      walkableDry[idx] = 0;
      if (walkableDryArtCache !== null) {
        walkableDryArtCache.valid = false;
        walkableDryArtCache.bfsWorkSinceDirty = 0;
      }
      updateTrackerOnAccept(walkableDryLoopTracker);
    }
    if (nonEliteDry !== null && isNonEliteDryTile) {
      nonEliteDry[idx] = 0;
      if (nonEliteDryArtCache !== null) {
        nonEliteDryArtCache.valid = false;
        nonEliteDryArtCache.bfsWorkSinceDirty = 0;
      }
      updateTrackerOnAccept(nonEliteDryLoopTracker);
    }
    if (nonEliteWalkableDry !== null && isNonEliteWalkableDryTile) {
      nonEliteWalkableDry[idx] = 0;
      if (nonEliteWalkableDryArtCache !== null) {
        nonEliteWalkableDryArtCache.valid = false;
        nonEliteWalkableDryArtCache.bfsWorkSinceDirty = 0;
      }
      updateTrackerOnAccept(nonEliteWalkableDryLoopTracker);
    }
    mask[idx] = true;
    floodedCount++;
    if (r !== -1) {
      roomDryCount[r] = (roomDryCount[r] ?? 0) - 1;
    }
    return true;
  };

  // Pass 1: Prioritize aqueduct corridor segments, alternating segments so flooded
  // shortcuts (capped to <= 2 consecutive tiles) and dry high-ground flanking loops
  // stay balanced while unique connectivity bottlenecks remain strictly dry.
  const corridorVisited = new Uint8Array(total);
  const corridorSegments: number[][] = [];

  for (let i = 0; i < total; i++) {
    if (tileKind[i] !== TIDE_TILE_CORRIDOR || corridorVisited[i] === 1) {
      continue;
    }
    const seg: number[] = [i];
    corridorVisited[i] = 1;
    let head = 0;
    while (head < seg.length) {
      const cur = seg[head++];
      if (cur === undefined) {
        break;
      }
      const cx = cur % width;
      const cy = (cur - cx) / width;
      // Preserve exact CARDINAL_DIRS (N, E, S, W) BFS traversal order for deterministic segment indexing.
      if (cy > 0) {
        const nxt = cur - width;
        if (tileKind[nxt] === TIDE_TILE_CORRIDOR && corridorVisited[nxt] === 0) {
          corridorVisited[nxt] = 1;
          seg.push(nxt);
        }
      }
      if (cx + 1 < width) {
        const nxt = cur + 1;
        if (tileKind[nxt] === TIDE_TILE_CORRIDOR && corridorVisited[nxt] === 0) {
          corridorVisited[nxt] = 1;
          seg.push(nxt);
        }
      }
      if (cy + 1 < height) {
        const nxt = cur + width;
        if (tileKind[nxt] === TIDE_TILE_CORRIDOR && corridorVisited[nxt] === 0) {
          corridorVisited[nxt] = 1;
          seg.push(nxt);
        }
      }
      if (cx > 0) {
        const nxt = cur - 1;
        if (tileKind[nxt] === TIDE_TILE_CORRIDOR && corridorVisited[nxt] === 0) {
          corridorVisited[nxt] = 1;
          seg.push(nxt);
        }
      }
    }
    corridorSegments.push(seg);
  }

  const floodSegment = (seg: readonly number[]): number => {
    const len = seg.length;
    if (len === 0) {
      return 0;
    }
    const firstIdx = seg[0];
    let startOffset = 0;
    if (len >= 3 && firstIdx !== undefined) {
      const x0 = firstIdx % width;
      const y0 = Math.trunc(firstIdx / width);
      const segSeed =
        (Math.imul(x0 + 1, 73856093) ^
          Math.imul(y0 + 1, 19349663) ^
          Math.imul(len, 83492791)) >>>
        0;
      const placementMode = segSeed % 3;
      if (placementMode === 1) {
        startOffset = Math.max(1, Math.floor((len - 1) / 2));
      } else if (placementMode === 2) {
        startOffset = len - 2;
      }
    }
    let floodedInSeg = 0;
    for (let k = 0; k < len; k++) {
      const idx = seg[(startOffset + k) % len];
      if (idx === undefined) {
        continue;
      }
      const x = idx % width;
      const y = (idx - x) / width;
      if (tryFloodTile(x, y)) {
        floodedInSeg++;
      }
    }
    return floodedInSeg;
  };

  let startParity = 0;
  if (corridorSegments.length > 0) {
    const firstSeg = corridorSegments[0];
    const lastSeg = corridorSegments[corridorSegments.length - 1];
    const firstTile = firstSeg !== undefined ? (firstSeg[0] ?? 0) : 0;
    const lastTile =
      lastSeg !== undefined && lastSeg.length > 0
        ? (lastSeg[lastSeg.length - 1] ?? 0)
        : 0;
    const stairsKey =
      stairsPosSnap.point !== null
        ? stairsPosSnap.point.y * width + stairsPosSnap.point.x
        : 0;
    let parityHash =
      (Math.imul(width + 1, 73856093) ^
        Math.imul(height + 1, 19349663) ^
        Math.imul(corridorSegments.length + 1, 83492791) ^
        Math.imul(firstTile + 1, 2971215073) ^
        Math.imul(lastTile + 1, 2654435761) ^
        Math.imul(stairsKey + 1, 2246822519)) >>>
      0;
    parityHash ^= parityHash >>> 16;
    parityHash = Math.imul(parityHash, 0x85ebca6b) >>> 0;
    parityHash ^= parityHash >>> 13;
    parityHash = Math.imul(parityHash, 0xc2b2ae35) >>> 0;
    parityHash ^= parityHash >>> 16;
    startParity = (parityHash >>> 7) & 1;
  }

  let floodedCorridorTiles = 0;
  for (let s = startParity; s < corridorSegments.length; s += 2) {
    const seg = corridorSegments[s];
    if (seg !== undefined) {
      floodedCorridorTiles += floodSegment(seg);
    }
  }
  if (floodedCorridorTiles === 0) {
    const fallbackParity = 1 - startParity;
    const maxFallbackSegments = Math.max(
      1,
      Math.floor(corridorSegments.length / 2),
    );
    let floodedFallbackSegments = 0;
    for (
      let s = fallbackParity;
      s < corridorSegments.length &&
      floodedFallbackSegments < maxFallbackSegments;
      s += 2
    ) {
      const seg = corridorSegments[s];
      if (seg !== undefined && floodSegment(seg) > 0) {
        floodedFallbackSegments++;
      }
    }
  }

  // Pass 2: Local drainage trenches / grate bands inside rooms (preserving raised dry walkways).
  const pass2ScanBudget = createRoomTileScanBudget(total);
  const tryFloodRoomFloorTile = (x: number, y: number): boolean => {
    if (tileKind[y * width + x] !== TIDE_TILE_FLOOR) {
      return false;
    }
    return tryFloodTile(x, y);
  };
  const tryFloodPass2RoomTile = (x: number, y: number): boolean => {
    if (pass2ScanBudget.remaining <= 0) {
      return false;
    }
    pass2ScanBudget.remaining--;
    return tryFloodRoomFloorTile(x, y);
  };

  for (let r = 0; r < assignedRoomLimit && pass2ScanBudget.remaining > 0; r++) {
    const room = sortedRooms[r];
    if (room === undefined || !hasFiniteRoomBounds(room)) {
      continue;
    }
    const minX = Math.max(0, Math.floor(room.x));
    const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
    const minY = Math.max(0, Math.floor(room.y));
    const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
    const rw = maxX - minX + 1;
    const rh = maxY - minY + 1;
    if (!(rw > 0 && rh > 0)) {
      continue;
    }

    if (rw >= 4 && rh >= 4) {
      // Deterministic coordinate/dimension hash independent of `floor.rooms` order.
      // Every pattern is <= 1 tile thick strictly inside [minX+1..maxX-1] x [minY+1..maxY-1]
      // so dry perimeter walkways and dry interior cardinal neighbors remain intact even for rh >= 8.
      const patternSeed =
        (Math.imul(minX + 1, 73856093) ^
          Math.imul(minY + 1, 19349663) ^
          Math.imul(rw, 83492791) ^
          Math.imul(rh, 2971215073)) >>>
        0;
      const variant = patternSeed % 4;
      const isTall = rh > rw;

      if (variant === 0) {
        // Center drainage channel along the longer axis leaving perimeter walkways dry.
        if (isTall) {
          const trenchX = Math.floor((minX + maxX) / 2);
          for (
            let y = minY + 1;
            y <= maxY - 1 && pass2ScanBudget.remaining > 0;
            y++
          ) {
            tryFloodPass2RoomTile(trenchX, y);
          }
        } else {
          const trenchY = minY + Math.floor(rh / 2);
          for (
            let x = minX + 1;
            x <= maxX - 1 && pass2ScanBudget.remaining > 0;
            x++
          ) {
            tryFloodPass2RoomTile(x, trenchY);
          }
        }
      } else if (variant === 1) {
        if (isTall) {
          // Split vertical dual-end sumps along the center axis, keeping perimeter walkways
          // and central crossing dry while never collapsing tall chambers to horizontal-only drains.
          const trenchX = Math.floor((minX + maxX) / 2);
          const floodedEnds =
            (tryFloodPass2RoomTile(trenchX, minY + 1) ? 1 : 0) +
            (tryFloodPass2RoomTile(trenchX, maxY - 1) ? 1 : 0);
          if (floodedEnds === 0) {
            tryFloodPass2RoomTile(trenchX, minY + Math.floor(rh / 2));
          }
        } else {
          // Vertical interior drainage channel leaving perimeter walkways dry.
          const trenchX = Math.floor((minX + maxX) / 2);
          for (
            let y = minY + 1;
            y <= maxY - 1 && pass2ScanBudget.remaining > 0;
            y++
          ) {
            tryFloodPass2RoomTile(trenchX, y);
          }
        }
      } else if (variant === 2) {
        // Offset perimeter-safe side channel along the longer axis keeping edges and center distinct.
        if (isTall) {
          const sideX =
            rw === 4
              ? maxX - 1
              : ((patternSeed >>> 4) & 1) === 0
                ? minX + 1
                : maxX - 1;
          for (
            let y = minY + 1;
            y <= maxY - 1 && pass2ScanBudget.remaining > 0;
            y++
          ) {
            tryFloodPass2RoomTile(sideX, y);
          }
        } else {
          const sideY =
            rh === 4
              ? minY + 1
              : ((patternSeed >>> 4) & 1) === 0
                ? minY + 1
                : maxY - 1;
          for (
            let x = minX + 1;
            x <= maxX - 1 && pass2ScanBudget.remaining > 0;
            x++
          ) {
            tryFloodPass2RoomTile(x, sideY);
          }
        }
      } else {
        // Staggered twin interior drainage basins at opposite interior quadrants, leaving center dry.
        // On compact 4x4 rooms, (maxX-1, maxY-1) coincides with room.center=(minX+2, minY+2),
        // so prefer the anti-diagonal pair first to keep room.center dry.
        const mirror =
          (rw === 4 && rh === 4) || ((patternSeed >>> 4) & 1) === 1;
        const ax = mirror ? maxX - 1 : minX + 1;
        const bx = mirror ? minX + 1 : maxX - 1;
        const floodedPrimary =
          (tryFloodPass2RoomTile(ax, minY + 1) ? 1 : 0) +
          (tryFloodPass2RoomTile(bx, maxY - 1) ? 1 : 0);
        if (floodedPrimary === 0) {
          tryFloodPass2RoomTile(bx, minY + 1);
          tryFloodPass2RoomTile(ax, maxY - 1);
        }
      }
    } else if (rw >= 4 && rh === 3) {
      // Elongated 3-high horizontal chamber: inner horizontal trench preserving full perimeter.
      const trenchY = minY + 1;
      for (
        let x = minX + 1;
        x <= maxX - 1 && pass2ScanBudget.remaining > 0;
        x++
      ) {
        tryFloodPass2RoomTile(x, trenchY);
      }
    } else if (rw === 3 && rh >= 4) {
      // Elongated 3-wide vertical chamber: inner vertical trench preserving full perimeter.
      const trenchX = minX + 1;
      for (
        let y = minY + 1;
        y <= maxY - 1 && pass2ScanBudget.remaining > 0;
        y++
      ) {
        tryFloodPass2RoomTile(trenchX, y);
      }
    } else if (rw >= 3 && rh >= 3) {
      // Compact 3x3 room: flood central basin while preserving the full perimeter walkway.
      const cx = minX + Math.floor(rw / 2);
      const cy = minY + Math.floor(rh / 2);
      tryFloodPass2RoomTile(cx, cy);
    } else {
      // Minimal 2x2 room fallback: checkerboard selection gated by dry quota & connectivity.
      for (let y = minY; y <= maxY && pass2ScanBudget.remaining > 0; y++) {
        for (let x = minX; x <= maxX && pass2ScanBudget.remaining > 0; x++) {
          if (((x - minX) + (y - minY)) % 2 === 1) {
            tryFloodPass2RoomTile(x, y);
          }
        }
      }
    }
  }

  // Pass 2b: Deterministic compact fallback when Pass 1 + Pass 2 flooded 0 tiles.
  // Scans non-protected room `'floor'` tiles (interior first, then non-doorway perimeter,
  // then remaining perimeter) through `tryFloodTile` so dry connectivity, trap/elite/secret
  // bypasses, tactical loops, and per-room >= 60% dry quotas remain 100% intact.
  if (floodedCount === 0) {
    const pass2bScanBudget: RoomTileScanBudget = {
      remaining: Math.min(MAX_THEME_ROOM_TILE_SCANS, Math.max(total * 3, 65_536)),
    };
    const isAdjacentToCorridor = (x: number, y: number): boolean => {
      for (const [dx, dy] of CARDINAL_DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          if (tileKind[ny * width + nx] === TIDE_TILE_CORRIDOR) {
            return true;
          }
        }
      }
      return false;
    };
    for (const mode of ['interior', 'non_doorway', 'any'] as const) {
      for (
        let r = 0;
        r < assignedRoomLimit &&
        floodedCount === 0 &&
        pass2bScanBudget.remaining > 0;
        r++
      ) {
        const room = sortedRooms[r];
        if (room === undefined || !hasFiniteRoomBounds(room)) {
          continue;
        }
        const minX = Math.max(0, Math.floor(room.x));
        const maxX = Math.min(width - 1, Math.floor(room.x + room.width) - 1);
        const minY = Math.max(0, Math.floor(room.y));
        const maxY = Math.min(height - 1, Math.floor(room.y + room.height) - 1);
        const scanMinX = mode === 'interior' ? minX + 1 : minX;
        const scanMaxX = mode === 'interior' ? maxX - 1 : maxX;
        const scanMinY = mode === 'interior' ? minY + 1 : minY;
        const scanMaxY = mode === 'interior' ? maxY - 1 : maxY;
        if (!(scanMinX <= scanMaxX && scanMinY <= scanMaxY)) {
          continue;
        }
        for (
          let y = scanMinY;
          y <= scanMaxY &&
          floodedCount === 0 &&
          pass2bScanBudget.remaining > 0;
          y++
        ) {
          for (
            let x = scanMinX;
            x <= scanMaxX &&
            floodedCount === 0 &&
            pass2bScanBudget.remaining > 0;
            x++
          ) {
            pass2bScanBudget.remaining--;
            if (mode === 'non_doorway' && isAdjacentToCorridor(x, y)) {
              continue;
            }
            tryFloodRoomFloorTile(x, y);
          }
        }
      }
    }
  }

  // Pass 3: Unassigned walkable `'floor'` tiles (e.g. room-less fixtures) get spaced grate pockets.
  if (!roomAssignExhausted) {
    const unassignedQuotaDry = Math.max(
      1,
      Math.floor((totalWalkable * 3 + 4) / 5),
    );
    let currentDry = 0;
    for (let i = 0; i < total; i++) {
      if (dry[i] === 1) currentDry++;
    }

    for (let y = 0; y < height && currentDry > unassignedQuotaDry; y++) {
      for (let x = 0; x < width && currentDry > unassignedQuotaDry; x++) {
        const idx = y * width + x;
        if (
          roomIndexByTile[idx] !== -1 ||
          tileKind[idx] !== TIDE_TILE_FLOOR ||
          dry[idx] !== 1
        ) {
          continue;
        }
        if (x % 2 === 1 && y % 2 === 1) {
          if (tryFloodTile(x, y)) {
            currentDry--;
          }
        }
      }
    }
  }

  return mask;
}

/**
 * Evaluates the deterministic 4F corrode tide state at `turn`.
 * Reuses `existingMask` when provided with matching grid size on a tide-active floor;
 * non-tide floors always return `'calm'` with an all-`false` mask.
 *
 * Callers stepping mid-run turns should pass the Turn-0 `existingMask` or use
 * `advanceCorrodeTide(prevState, nextTurn)` so the Turn-0 flooded mask remains
 * immutable across turns even when encounters chase or resolve.
 */
export function evaluateCorrodeTide(
  floor: DungeonFloor,
  turn: number,
  existingMask?: readonly boolean[],
): CorrodeTideTileState {
  const floorIndex = readSafeFloorIndex(floor);
  const profile = getFloorStructuralProfile(floorIndex);
  const period = profile.corrodeTidePeriod;
  const normalizedTurn = Number.isFinite(turn) ? Math.floor(turn) || 0 : 0;
  const phase = computeCorrodeTidePhase(normalizedTurn, period);

  const grid = snapshotValidGrid(floor);
  const total = grid !== null ? grid.width * grid.height : 0;
  const canReuseExisting =
    grid !== null &&
    period > 0 &&
    isStrictBooleanMask(existingMask, total);

  const floodedMask = canReuseExisting
    ? existingMask
    : grid !== null
      ? period > 0
        ? buildCorrodeTideMaskFromGrid(floor, grid, floorIndex)
        : new Array<boolean>(total).fill(false)
      : [];

  return {
    period,
    turn: normalizedTurn,
    phase,
    floodedMask,
  };
}

/**
 * Purely advances an existing `CorrodeTideTileState` to `nextTurn` while reusing
 * `prev.floodedMask` verbatim so mid-run player movement, chasing enemies, or
 * encounter resolution never trigger unwarned surge mask flips.
 *
 * Returns `prev` by reference when the normalized turn and phase are unchanged.
 */
export function advanceCorrodeTide(
  prev: CorrodeTideTileState,
  nextTurn: number,
): CorrodeTideTileState {
  const normalizedTurn =
    typeof nextTurn === 'number' && Number.isFinite(nextTurn)
      ? Math.floor(nextTurn) || 0
      : 0;
  const failClosed = (): CorrodeTideTileState => ({
    period: 0,
    turn: normalizedTurn,
    phase: 'calm',
    floodedMask: [],
  });
  if (!isNonArrayObject(prev)) {
    return failClosed();
  }
  const periodRead = tryReadProp(prev, 'period');
  const turnRead = tryReadProp(prev, 'turn');
  const phaseRead = tryReadProp(prev, 'phase');
  const maskRead = tryReadProp(prev, 'floodedMask');
  if (!periodRead.ok || !turnRead.ok || !phaseRead.ok || !maskRead.ok) {
    return failClosed();
  }
  const rawPeriod = periodRead.value;
  const rawTurn = turnRead.value;
  const rawPhase = phaseRead.value;
  const rawMask = maskRead.value;

  const period =
    typeof rawPeriod === 'number' && Number.isFinite(rawPeriod) ? rawPeriod : 0;
  const phase = computeCorrodeTidePhase(normalizedTurn, period);
  const floodedMask: readonly boolean[] =
    safeIsArray(rawMask) &&
    tryReadArrayLength(rawMask, MAX_THEME_GRID_CELLS) !== null
      ? (rawMask as readonly boolean[])
      : [];

  if (
    Object.is(normalizedTurn, rawTurn) &&
    phase === rawPhase &&
    Object.is(period, rawPeriod) &&
    floodedMask === rawMask
  ) {
    return prev;
  }

  return {
    period,
    turn: normalizedTurn,
    phase,
    floodedMask,
  };
}

/**
 * Returns `true` strictly when the tide is in `'surge'` phase, `(x, y)` is an
 * in-bounds integer coordinate for `width`, and `floodedMask[y * width + x] === true`.
 */
export function isTileUnderCorrodeTide(
  state: CorrodeTideTileState,
  x: number,
  y: number,
  width: number,
): boolean {
  if (!isNonArrayObject(state)) {
    return false;
  }
  if (
    typeof width !== 'number' ||
    !Number.isInteger(width) ||
    width <= 0 ||
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    x >= width ||
    y < 0
  ) {
    return false;
  }
  const phaseRead = tryReadProp(state, 'phase');
  if (!phaseRead.ok || phaseRead.value !== 'surge') {
    return false;
  }
  const maskRead = tryReadProp(state, 'floodedMask');
  if (!maskRead.ok || !safeIsArray(maskRead.value)) {
    return false;
  }
  const mask = maskRead.value;
  const len = tryReadArrayLength(mask, MAX_THEME_GRID_CELLS);
  if (len === null) {
    return false;
  }
  const idx = y * width + x;
  if (!Number.isSafeInteger(idx) || idx < 0 || idx >= len) {
    return false;
  }
  const elem = tryReadArrayElement(mask, idx);
  return elem.ok && elem.value === true;
}

// =============================================================================
// 4. 2F "残碑引雾灯" Deterministic Stele Mist-Braziers
// =============================================================================

export const STELE_BRAZIER_LIGHT_RADIUS = 6;
export const STELE_BRAZIER_DURATION_TURNS = 6;
export const STELE_BRAZIER_ALERT_RADIUS = 7;
export const STELE_BRAZIER_MAX_COUNT = 3;

const STELE_BRAZIER_MIN_TRIPLE_SEPARATION = 7;
const STELE_BRAZIER_EXACT_SUBSET_LIMIT = 24;
const STELE_BRAZIER_ALERT_WALK_SLACK = 4;

export type SteleBrazierState = 'unlit' | 'lit' | 'spent';

export interface SteleBrazierNode {
  readonly id: string;
  readonly pos: Point;
  readonly roomId: number;
  readonly state: SteleBrazierState;
  readonly turnsRemaining: number;
  readonly lightRadius: number;
  readonly alertRadius: number;
}

export interface IgniteSteleBrazierResult {
  readonly floor: DungeonFloor;
  readonly braziers: readonly SteleBrazierNode[];
  readonly ignitedId?: string;
  readonly alertedIds: readonly string[];
}

interface SteleBrazierRoomCandidate {
  readonly roomId: number;
  readonly pos: Point;
  readonly tileIdx: number;
  readonly tileTier: number;
  readonly spawnDist: number;
  readonly alertableCount: number;
  readonly visionTier: number;
  readonly isSpecialRoom: boolean;
  readonly geoHash: number;
}

interface SteleBrazierTileCandidate {
  readonly idx: number;
  readonly x: number;
  readonly y: number;
  readonly tier: number;
  readonly centerDist: number;
  readonly tileHash: number;
}

interface SteleBrazierSubsetScore {
  readonly doorwayCount: number;
  readonly ambushCount: number;
  readonly meetsTripleSep: number;
  readonly freebieCount: number;
  readonly zeroWalkVisionCount: number;
  readonly lowVisionCount: number;
  readonly visionTierSum: number;
  readonly specialRoomCount: number;
  readonly minSpread: number;
  readonly minPairDist: number;
  readonly sumPairDist: number;
  readonly sumSpawnDist: number;
  readonly geoHash: number;
}

function mixSteleHash(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function manhattanPoints(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function isRoomDoorwayOrSecretEntryTile(
  grid: ValidGridSnapshot,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  x: number,
  y: number,
  secretEntryMask: Uint8Array | null,
): boolean {
  const { width, height, tiles, tilesSnapshotted } = grid;
  if (tilesSnapshotted) {
    const idx = y * width + x;
    if (y > 0) {
      const nIdx = idx - width;
      const nTile = tiles[nIdx];
      if (
        nTile === 'corridor' ||
        (secretEntryMask !== null && secretEntryMask[nIdx] === 1) ||
        (y - 1 < minY && nTile !== 'wall')
      ) {
        return true;
      }
    }
    if (x + 1 < width) {
      const nIdx = idx + 1;
      const nTile = tiles[nIdx];
      if (
        nTile === 'corridor' ||
        (secretEntryMask !== null && secretEntryMask[nIdx] === 1) ||
        (x + 1 > maxX && nTile !== 'wall')
      ) {
        return true;
      }
    }
    if (y + 1 < height) {
      const nIdx = idx + width;
      const nTile = tiles[nIdx];
      if (
        nTile === 'corridor' ||
        (secretEntryMask !== null && secretEntryMask[nIdx] === 1) ||
        (y + 1 > maxY && nTile !== 'wall')
      ) {
        return true;
      }
    }
    if (x > 0) {
      const nIdx = idx - 1;
      const nTile = tiles[nIdx];
      if (
        nTile === 'corridor' ||
        (secretEntryMask !== null && secretEntryMask[nIdx] === 1) ||
        (x - 1 < minX && nTile !== 'wall')
      ) {
        return true;
      }
    }
    return false;
  }
  for (const [dx, dy] of CARDINAL_DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    const nIdx = ny * width + nx;
    const nTile = readSafeTileAtIndex(tiles, nIdx);
    if (nTile === 'corridor') {
      return true;
    }
    if (secretEntryMask !== null && secretEntryMask[nIdx] === 1) {
      return true;
    }
    const outsideRoom = nx < minX || nx > maxX || ny < minY || ny > maxY;
    if (outsideRoom && !isWallOrMissingTile(nTile)) {
      return true;
    }
  }
  return false;
}

function scoreSteleBrazierSubset(
  subset: readonly SteleBrazierRoomCandidate[],
  enforceTripleSep: boolean,
): SteleBrazierSubsetScore {
  let doorwayCount = 0;
  let ambushCount = 0;
  let freebieCount = 0;
  let zeroWalkVisionCount = 0;
  let lowVisionCount = 0;
  let visionTierSum = 0;
  let specialRoomCount = 0;
  let minSpawnDist = Number.MAX_SAFE_INTEGER;
  let sumSpawnDist = 0;
  let geoHash = 0;

  for (let i = 0; i < subset.length; i++) {
    const item = subset[i];
    if (item === undefined) {
      continue;
    }
    if (item.tileTier >= 4) {
      doorwayCount += 1;
    }
    if (item.tileTier === 2 || item.tileTier === 3 || item.tileTier === 5) {
      ambushCount += 1;
    }
    if (item.alertableCount === 0) {
      freebieCount += 1;
    }
    if (item.visionTier < 2) {
      zeroWalkVisionCount += 1;
    }
    if (item.visionTier < 3) {
      lowVisionCount += 1;
    }
    visionTierSum += item.visionTier;
    if (item.isSpecialRoom) {
      specialRoomCount += 1;
    }
    if (item.spawnDist < minSpawnDist) {
      minSpawnDist = item.spawnDist;
    }
    sumSpawnDist += item.spawnDist;
    geoHash = mixSteleHash(geoHash ^ Math.imul(item.geoHash + 1, 2654435761));
  }

  let minPairDist = Number.MAX_SAFE_INTEGER;
  let sumPairDist = 0;
  if (subset.length < 2) {
    minPairDist = minSpawnDist;
  } else {
    for (let i = 0; i < subset.length - 1; i++) {
      const a = subset[i];
      if (a === undefined) {
        continue;
      }
      for (let j = i + 1; j < subset.length; j++) {
        const b = subset[j];
        if (b === undefined) {
          continue;
        }
        const d = manhattanPoints(a.pos, b.pos);
        if (d < minPairDist) {
          minPairDist = d;
        }
        sumPairDist += d;
      }
    }
  }

  const meetsTripleSep =
    enforceTripleSep && subset.length >= 2
      ? minPairDist >= STELE_BRAZIER_MIN_TRIPLE_SEPARATION
        ? 0
        : 1
      : 0;
  const minSpread = Math.min(minPairDist, minSpawnDist);
  return {
    doorwayCount,
    ambushCount,
    meetsTripleSep,
    freebieCount,
    zeroWalkVisionCount,
    lowVisionCount,
    visionTierSum,
    specialRoomCount,
    minSpread,
    minPairDist,
    sumPairDist,
    sumSpawnDist,
    geoHash,
  };
}

function isBetterSteleBrazierSubset(
  candidate: SteleBrazierSubsetScore,
  best: SteleBrazierSubsetScore,
): boolean {
  if (candidate.doorwayCount !== best.doorwayCount) {
    return candidate.doorwayCount < best.doorwayCount;
  }
  if (candidate.ambushCount !== best.ambushCount) {
    return candidate.ambushCount < best.ambushCount;
  }
  if (candidate.freebieCount !== best.freebieCount) {
    return candidate.freebieCount < best.freebieCount;
  }
  if (candidate.zeroWalkVisionCount !== best.zeroWalkVisionCount) {
    return candidate.zeroWalkVisionCount < best.zeroWalkVisionCount;
  }
  if (candidate.meetsTripleSep !== best.meetsTripleSep) {
    return candidate.meetsTripleSep < best.meetsTripleSep;
  }
  if (candidate.specialRoomCount !== best.specialRoomCount) {
    return candidate.specialRoomCount < best.specialRoomCount;
  }
  if (candidate.lowVisionCount !== best.lowVisionCount) {
    return candidate.lowVisionCount < best.lowVisionCount;
  }
  if (candidate.visionTierSum !== best.visionTierSum) {
    return candidate.visionTierSum > best.visionTierSum;
  }
  if (candidate.minSpread !== best.minSpread) {
    return candidate.minSpread > best.minSpread;
  }
  if (candidate.minPairDist !== best.minPairDist) {
    return candidate.minPairDist > best.minPairDist;
  }
  if (candidate.sumPairDist !== best.sumPairDist) {
    return candidate.sumPairDist > best.sumPairDist;
  }
  if (candidate.sumSpawnDist !== best.sumSpawnDist) {
    return candidate.sumSpawnDist > best.sumSpawnDist;
  }
  return candidate.geoHash < best.geoHash;
}

function hasPreventableSteleBrazierFlaw(
  score: SteleBrazierSubsetScore,
  hasAlertableEncounters: boolean,
): boolean {
  return (
    score.doorwayCount > 0 ||
    score.ambushCount > 0 ||
    (hasAlertableEncounters && score.freebieCount > 0) ||
    score.zeroWalkVisionCount > 0
  );
}

function reducesPreventableSteleBrazierFlaw(
  smaller: SteleBrazierSubsetScore,
  larger: SteleBrazierSubsetScore,
  hasAlertableEncounters: boolean,
): boolean {
  if (
    smaller.doorwayCount > larger.doorwayCount ||
    smaller.ambushCount > larger.ambushCount
  ) {
    return false;
  }
  if (smaller.doorwayCount < larger.doorwayCount) {
    return true;
  }
  if (smaller.ambushCount < larger.ambushCount) {
    return true;
  }
  if (hasAlertableEncounters) {
    if (smaller.freebieCount > larger.freebieCount) {
      return false;
    }
    if (smaller.freebieCount < larger.freebieCount) {
      return true;
    }
  }
  return smaller.zeroWalkVisionCount < larger.zeroWalkVisionCount;
}

function selectBestSteleBrazierSubset(
  candidates: readonly SteleBrazierRoomCandidate[],
  count: number,
): readonly SteleBrazierRoomCandidate[] {
  const n = candidates.length;
  if (!Number.isInteger(count) || count <= 0 || n === 0) {
    return [];
  }
  if (n <= count) {
    return candidates.slice();
  }

  if (count === 1) {
    let bestCandidate: SteleBrazierRoomCandidate | null = null;
    let bestScore: SteleBrazierSubsetScore | null = null;
    for (let i = 0; i < n; i++) {
      const c = candidates[i];
      if (c === undefined) continue;
      const score = scoreSteleBrazierSubset([c], false);
      if (bestScore === null || isBetterSteleBrazierSubset(score, bestScore)) {
        bestScore = score;
        bestCandidate = c;
      }
    }
    return bestCandidate !== null ? [bestCandidate] : [];
  }

  const enforceTripleSep = count === STELE_BRAZIER_MAX_COUNT;

  if (
    n <= STELE_BRAZIER_EXACT_SUBSET_LIMIT &&
    (count === 2 || count === 3)
  ) {
    let bestSubset: readonly SteleBrazierRoomCandidate[] | null = null;
    let bestScore: SteleBrazierSubsetScore | null = null;

    if (count === 2) {
      for (let i = 0; i < n - 1; i++) {
        const a = candidates[i];
        if (a === undefined) continue;
        for (let j = i + 1; j < n; j++) {
          const b = candidates[j];
          if (b === undefined) continue;
          const pair: readonly SteleBrazierRoomCandidate[] = [a, b];
          const score = scoreSteleBrazierSubset(pair, enforceTripleSep);
          if (bestScore === null || isBetterSteleBrazierSubset(score, bestScore)) {
            bestScore = score;
            bestSubset = pair;
          }
        }
      }
    } else {
      for (let i = 0; i < n - 2; i++) {
        const a = candidates[i];
        if (a === undefined) continue;
        for (let j = i + 1; j < n - 1; j++) {
          const b = candidates[j];
          if (b === undefined) continue;
          for (let k = j + 1; k < n; k++) {
            const c = candidates[k];
            if (c === undefined) continue;
            const triple: readonly SteleBrazierRoomCandidate[] = [a, b, c];
            const score = scoreSteleBrazierSubset(triple, enforceTripleSep);
            if (bestScore === null || isBetterSteleBrazierSubset(score, bestScore)) {
              bestScore = score;
              bestSubset = triple;
            }
          }
        }
      }
    }

    return bestSubset ?? [];
  }

  // Deterministic farthest-point greedy fallback for oversized synthetic room arrays.
  const picked: SteleBrazierRoomCandidate[] = [];
  const used = new Uint8Array(n);
  for (let step = 0; step < count; step++) {
    let bestIdx = -1;
    let bestScore: SteleBrazierSubsetScore | null = null;
    for (let i = 0; i < n; i++) {
      if (used[i] === 1) continue;
      const c = candidates[i];
      if (c === undefined) continue;
      const trial = [...picked, c];
      const score = scoreSteleBrazierSubset(trial, enforceTripleSep);
      if (bestScore === null || isBetterSteleBrazierSubset(score, bestScore)) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) {
      break;
    }
    const chosen = candidates[bestIdx];
    if (chosen !== undefined) {
      used[bestIdx] = 1;
      picked.push(chosen);
    }
  }
  return picked;
}

/**
 * Deterministically creates 2 to 3 (up to available eligible rooms, at least 1 if
 * any eligible room exists) unlit Stele Mist-Brazier nodes on Floor 2 (`stele_mist`),
 * or an empty array on all other floors.
 *
 * Strictly pure and RNG-free:
 * - Selects distinct non-`spawn`, non-`stairs` rooms maximizing pairwise spatial
 *   separation and distance from the spawn room.
 * - Places each brazier on a reachable `'floor'` tile strictly unoccupied by
 *   `playerPos`, `stairsPos`, static POIs, traps, secret rooms, or unresolved
 *   encounters, preferring non-doorway interior tiles at `manhattan >= 2` from
 *   every unresolved encounter.
 * - Invariant to `floor.rooms` array ordering and never mutates `floor`.
 */
export function createSteleBraziers(floor: DungeonFloor): readonly SteleBrazierNode[] {
  const rawGrid = snapshotValidGrid(floor);
  if (rawGrid === null) {
    return [];
  }
  const profile = getFloorStructuralProfile(readSafeFloorIndex(floor));
  if (profile.ruleId !== 'stele_mist') {
    return [];
  }

  const { width, height } = rawGrid;
  const total = width * height;

  // Single-snapshot all floor metadata upfront so throwing/flipping getters fail closed
  // cleanly and every floor.* property is read at most once.
  const roomsSnap = snapshotSafeRoomsProp(floor);
  if (!roomsSnap.ok || !roomsSnap.hasArray || roomsSnap.rawLength === 0) {
    return [];
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok || playerPosSnap.point === null) {
    return [];
  }
  const playerIdx = playerPosSnap.point.y * width + playerPosSnap.point.x;
  const playerTile = readSafeTileAtIndex(rawGrid.rawTiles, playerIdx);
  if (isWallOrMissingTile(playerTile)) {
    return [];
  }
  const stairsPosSnap = snapshotOptionalPointProp(
    floor,
    'stairsPos',
    width,
    height,
  );
  if (!stairsPosSnap.ok) {
    return [];
  }
  const shrinesSnap = snapshotSafePoiProp(floor, 'shrines', width, height, 'claimed');
  if (!shrinesSnap.ok) {
    return [];
  }
  const sanctuariesSnap = snapshotSafePoiProp(
    floor,
    'sanctuaries',
    width,
    height,
    'used',
  );
  if (!sanctuariesSnap.ok) {
    return [];
  }
  const vaultsSnap = snapshotSafePoiProp(floor, 'vaults', width, height, 'opened');
  if (!vaultsSnap.ok) {
    return [];
  }
  const altarsSnap = snapshotSafePoiProp(floor, 'altars', width, height, 'used');
  if (!altarsSnap.ok) {
    return [];
  }
  const eliteTrialsSnap = snapshotSafePoiProp(
    floor,
    'eliteTrials',
    width,
    height,
    'resolved',
  );
  if (!eliteTrialsSnap.ok) {
    return [];
  }
  const trapsSnap = snapshotSafeTrapsProp(floor, width, height, true);
  if (!trapsSnap.ok) {
    return [];
  }
  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return [];
  }
  const encountersSnap = snapshotOptionalArrayProp(floor, 'encounters');
  if (!encountersSnap.ok) {
    return [];
  }

  // Single-pass normalized TileKind[] snapshot (reusing playerIdx read) so runWalkableBfs,
  // walkableCount, countAlertableEncountersAt -> computeObstacleSafeAlertDistancesWithMask,
  // and room candidate scans read every floor.tiles[i] <= 1x with 0 per-candidate copies.
  const grid = snapshotGridTiles(rawGrid, playerIdx, playerTile);
  const { tiles } = grid;

  const playerX = playerPosSnap.point.x;
  const playerY = playerPosSnap.point.y;
  const playerDist = runWalkableDistBfs(grid, playerY * width + playerX);

  const sortedRooms = roomsSnap.rooms.slice().sort(compareRoomsDeterministic);

  let walkableCount = 0;
  let hasAnyCorridorTile = false;
  for (let i = 0; i < total; i++) {
    const t = tiles[i];
    if (t !== 'wall') {
      walkableCount += 1;
      if (t === 'corridor') {
        hasAnyCorridorTile = true;
      }
    }
  }

  let floorGeoHash = mixSteleHash(
    Math.imul(width + 1, 73856093) ^
      Math.imul(height + 1, 19349663) ^
      Math.imul(walkableCount + 1, 83492791) ^
      Math.imul(sortedRooms.length + 1, 2971215073),
  );
  for (const room of sortedRooms) {
    if (!isValidInBoundsRoom(room, width, height)) {
      continue;
    }
    floorGeoHash = mixSteleHash(
      floorGeoHash ^
        Math.imul(room.x + 1, 73856093) ^
        Math.imul(room.y + 1, 19349663) ^
        Math.imul(room.width + 1, 83492791) ^
        Math.imul(room.height + 1, 2654435761),
    );
  }

  // Reference spawn anchor for spreading braziers away from the starting chamber.
  let spawnRef: Point = { x: playerX, y: playerY };
  for (const room of sortedRooms) {
    if (
      room.kind === 'spawn' &&
      isValidInBoundsRoom(room, width, height) &&
      room.center !== null &&
      isPointInBounds(width, height, room.center)
    ) {
      spawnRef = { x: room.center.x + 0, y: room.center.y + 0 };
      break;
    }
  }

  // Build hard exclusion mask: playerPos, stairsPos, all POIs, all traps, all secret rooms,
  // and all unresolved encounters.
  const occupiedMask = new Uint8Array(total);
  const markOccupied = (pt: Point | null | undefined): void => {
    if (pt !== null && pt !== undefined && isPointInBounds(width, height, pt)) {
      occupiedMask[(pt.y + 0) * width + (pt.x + 0)] = 1;
    }
  };

  markOccupied(playerPosSnap.point);
  markOccupied(stairsPosSnap.point);

  for (const poiList of [
    shrinesSnap.items,
    sanctuariesSnap.items,
    vaultsSnap.items,
    altarsSnap.items,
    eliteTrialsSnap.items,
  ]) {
    for (let i = 0; i < poiList.length; i++) {
      markOccupied(poiList[i]?.pos);
    }
  }
  for (let i = 0; i < trapsSnap.items.length; i++) {
    markOccupied(trapsSnap.items[i]?.pos);
  }

  let secretEntryMask: Uint8Array | null = null;
  for (let i = 0; i < secretRoomsSnap.items.length; i++) {
    const sr = secretRoomsSnap.items[i];
    if (sr === undefined) {
      continue;
    }
    markOccupied(sr.pos);
    markOccupied(sr.crackedWallPos);
    if (sr.crackedWallPos !== null) {
      if (secretEntryMask === null) {
        secretEntryMask = new Uint8Array(total);
      }
      secretEntryMask[sr.crackedWallPos.y * width + sr.crackedWallPos.x] = 1;
    }
    for (let j = 0; j < sr.chamberTiles.length; j++) {
      markOccupied(sr.chamberTiles[j]);
    }
  }

  const unresolvedEncounterPositions: Point[] = [];
  const alertableEncounterPositions: Point[] = [];
  if (encountersSnap.items !== null) {
    for (let i = 0; i < encountersSnap.items.length; i++) {
      const enc = encountersSnap.items[i];
      if (enc === undefined || enc === null || typeof enc !== 'object') {
        continue;
      }
      let isArr: boolean;
      try {
        isArr = Array.isArray(enc);
      } catch {
        return [];
      }
      if (isArr) {
        continue;
      }
      const resolvedRead = tryReadProp(enc, 'resolved');
      if (!resolvedRead.ok) {
        return [];
      }
      if (resolvedRead.value === true) {
        continue;
      }
      const posSnap = snapshotOptionalPointProp(enc, 'pos', width, height);
      if (!posSnap.ok) {
        return [];
      }
      if (posSnap.point === null) {
        continue;
      }
      const pt = posSnap.point;
      occupiedMask[pt.y * width + pt.x] = 1;
      unresolvedEncounterPositions.push(pt);

      const idRead = tryReadProp(enc, 'id');
      const aiStateRead = tryReadProp(enc, 'aiState');
      const tierRead = tryReadProp(enc, 'tier');
      if (!idRead.ok || !aiStateRead.ok || !tierRead.ok) {
        return [];
      }
      if (
        typeof idRead.value === 'string' &&
        resolvedRead.value === false &&
        aiStateRead.value === 'idle' &&
        tierRead.value !== 'boss'
      ) {
        alertableEncounterPositions.push(pt);
      }
    }
  }

  const encounterAdjMask = buildEncounterAdjMask(
    width,
    height,
    unresolvedEncounterPositions,
  );

  let cachedObstacleMask: Uint8Array | null | undefined = undefined;
  const getObstacleMask = (): Uint8Array | null => {
    if (cachedObstacleMask === undefined) {
      cachedObstacleMask = buildSteleAlertObstacleMaskFromSnapshots(
        width,
        height,
        stairsPosSnap.point,
        trapsSnap.items,
        shrinesSnap.items,
        sanctuariesSnap.items,
        vaultsSnap.items,
        altarsSnap.items,
        eliteTrialsSnap.items,
        secretRoomsSnap.items,
      );
    }
    return cachedObstacleMask;
  };

  const maxAlertWalk =
    STELE_BRAZIER_ALERT_RADIUS + STELE_BRAZIER_ALERT_WALK_SLACK;

  let alertableCountAtTile: Int32Array | null = null;
  let alertableManhattanMask: Uint8Array | null = null;
  let reachableWithinAlertWalkMask: Uint8Array | null = null;
  let riskBoundMinX = width;
  let riskBoundMaxX = -1;
  let riskBoundMinY = height;
  let riskBoundMaxY = -1;

  const getAlertableCountAtTile = (): Int32Array => {
    if (alertableCountAtTile !== null) {
      return alertableCountAtTile;
    }
    const countGrid = new Int32Array(total);
    for (let e = 0; e < alertableEncounterPositions.length; e++) {
      const ep = alertableEncounterPositions[e];
      if (ep !== undefined) {
        const idx = ep.y * width + ep.x;
        countGrid[idx] = (countGrid[idx] ?? 0) + 1;
      }
    }
    alertableCountAtTile = countGrid;
    return countGrid;
  };

  if (alertableEncounterPositions.length > 0) {
    const blocked = getObstacleMask();
    // Exact reachability pre-filter: every alertable encounter counted at md >= 2
    // MUST be non-wall and have >= 1 in-bounds cardinal neighbor that is both
    // non-wall and non-blocked (since its predecessor on any path of length >= 2
    // is an intermediate enqueued node). Filtering unreachable encounters before
    // stamping prevents walled-off encounters from generating Pass-2 false positives.
    const hasReachableAlertCardinalNeighbor = (uIdx: number): boolean => {
      if (tiles[uIdx] === 'wall') {
        return false;
      }
      const ey = (uIdx / width) | 0;
      const ex = uIdx - ey * width;
      if (ey > 0) {
        const nIdx = uIdx - width;
        if (
          tiles[nIdx] !== 'wall' &&
          (blocked === null || blocked[nIdx] !== 1)
        ) {
          return true;
        }
      }
      if (ex + 1 < width) {
        const nIdx = uIdx + 1;
        if (
          tiles[nIdx] !== 'wall' &&
          (blocked === null || blocked[nIdx] !== 1)
        ) {
          return true;
        }
      }
      if (ey + 1 < height) {
        const nIdx = uIdx + width;
        if (
          tiles[nIdx] !== 'wall' &&
          (blocked === null || blocked[nIdx] !== 1)
        ) {
          return true;
        }
      }
      if (ex > 0) {
        const nIdx = uIdx - 1;
        if (
          tiles[nIdx] !== 'wall' &&
          (blocked === null || blocked[nIdx] !== 1)
        ) {
          return true;
        }
      }
      return false;
    };

    const uniqueAlertableIndices: number[] = [];
    if (alertableEncounterPositions.length <= 64) {
      const seenUnique = new Set<number>();
      for (let e = 0; e < alertableEncounterPositions.length; e++) {
        const ep = alertableEncounterPositions[e];
        if (ep === undefined) {
          continue;
        }
        const idx = ep.y * width + ep.x;
        if (!seenUnique.has(idx)) {
          seenUnique.add(idx);
          if (hasReachableAlertCardinalNeighbor(idx)) {
            uniqueAlertableIndices.push(idx);
          }
        }
      }
    } else {
      const countGrid = new Int32Array(total);
      for (let e = 0; e < alertableEncounterPositions.length; e++) {
        const ep = alertableEncounterPositions[e];
        if (ep === undefined) {
          continue;
        }
        const idx = ep.y * width + ep.x;
        const prev = countGrid[idx] ?? 0;
        countGrid[idx] = prev + 1;
        if (prev === 0 && hasReachableAlertCardinalNeighbor(idx)) {
          uniqueAlertableIndices.push(idx);
        }
      }
      alertableCountAtTile = countGrid;
    }

    if (uniqueAlertableIndices.length > 0) {
      const manhattanMask = new Uint8Array(total);
      if (
        uniqueAlertableIndices.length <= STELE_ALERT_MANHATTAN_STAMP_UNIQUE_LIMIT
      ) {
        for (let i = 0; i < uniqueAlertableIndices.length; i++) {
          const uIdx = uniqueAlertableIndices[i];
          if (uIdx === undefined) {
            continue;
          }
          const ey = (uIdx / width) | 0;
          const ex = uIdx - ey * width;
          const yMin = Math.max(0, ey - STELE_BRAZIER_ALERT_RADIUS);
          const yMax = Math.min(height - 1, ey + STELE_BRAZIER_ALERT_RADIUS);
          for (let y = yMin; y <= yMax; y++) {
            const rem = STELE_BRAZIER_ALERT_RADIUS - Math.abs(y - ey);
            const xMin = Math.max(0, ex - rem);
            const xMax = Math.min(width - 1, ex + rem);
            const rowOff = y * width;
            for (let x = xMin; x <= xMax; x++) {
              manhattanMask[rowOff + x] = 1;
            }
          }
        }
      } else {
        // Exact O(W*H) 2-pass L1 Manhattan distance transform for dense alertable encounters.
        const inf = STELE_BRAZIER_ALERT_RADIUS + 1;
        manhattanMask.fill(inf);
        for (let i = 0; i < uniqueAlertableIndices.length; i++) {
          const uIdx = uniqueAlertableIndices[i];
          if (uIdx !== undefined) {
            manhattanMask[uIdx] = 0;
          }
        }
        for (let y = 0; y < height; y++) {
          const rowOff = y * width;
          for (let x = 0; x < width; x++) {
            const idx = rowOff + x;
            let best = manhattanMask[idx] ?? inf;
            if (x > 0) {
              const left = (manhattanMask[idx - 1] ?? inf) + 1;
              if (left < best) {
                best = left;
              }
            }
            if (y > 0) {
              const up = (manhattanMask[idx - width] ?? inf) + 1;
              if (up < best) {
                best = up;
              }
            }
            manhattanMask[idx] = best;
          }
        }
        for (let y = height - 1; y >= 0; y--) {
          const rowOff = y * width;
          for (let x = width - 1; x >= 0; x--) {
            const idx = rowOff + x;
            let best = manhattanMask[idx] ?? inf;
            if (x + 1 < width) {
              const right = (manhattanMask[idx + 1] ?? inf) + 1;
              if (right < best) {
                best = right;
              }
            }
            if (y + 1 < height) {
              const down = (manhattanMask[idx + width] ?? inf) + 1;
              if (down < best) {
                best = down;
              }
            }
            manhattanMask[idx] = best;
          }
        }
        for (let i = 0; i < total; i++) {
          manhattanMask[i] =
            (manhattanMask[i] ?? inf) <= STELE_BRAZIER_ALERT_RADIUS ? 1 : 0;
        }
      }
      alertableManhattanMask = manhattanMask;

      // Single O(W*H) multi-source reverse BFS from all reachable alertable encounters up to
      // maxAlertWalk; every tile left at 0 is provably unreachable within maxAlertWalk (0 BFS needed).
      const revDistPlus1 = new Uint8Array(total);
      const revQueue = new Int32Array(total);
      let revHead = 0;
      let revTail = 0;
      for (let i = 0; i < uniqueAlertableIndices.length; i++) {
        const uIdx = uniqueAlertableIndices[i];
        if (uIdx === undefined) {
          continue;
        }
        if (revDistPlus1[uIdx] === 0) {
          revDistPlus1[uIdx] = 1;
          revQueue[revTail++] = uIdx;
        }
      }
      const limitPlus1 = maxAlertWalk + 1;
      const visitRevNeighbor = (
        nIdx: number,
        nx: number,
        ny: number,
        nextDistPlus1: number,
      ): void => {
        if (revDistPlus1[nIdx] !== 0 || tiles[nIdx] === 'wall') {
          return;
        }
        revDistPlus1[nIdx] = nextDistPlus1;
        if (
          occupiedMask[nIdx] === 0 &&
          manhattanMask[nIdx] === 1 &&
          tiles[nIdx] === 'floor'
        ) {
          if (nx < riskBoundMinX) riskBoundMinX = nx;
          if (nx > riskBoundMaxX) riskBoundMaxX = nx;
          if (ny < riskBoundMinY) riskBoundMinY = ny;
          if (ny > riskBoundMaxY) riskBoundMaxY = ny;
        }
        if (blocked === null || blocked[nIdx] !== 1) {
          revQueue[revTail++] = nIdx;
        }
      };
      while (revHead < revTail) {
        const cur = revQueue[revHead++] ?? 0;
        const curDistPlus1 = revDistPlus1[cur] ?? 0;
        if (curDistPlus1 >= limitPlus1) {
          continue;
        }
        const cy = (cur / width) | 0;
        const cx = cur - cy * width;
        const nextDistPlus1 = curDistPlus1 + 1;
        if (cy > 0) {
          visitRevNeighbor(cur - width, cx, cy - 1, nextDistPlus1);
        }
        if (cx + 1 < width) {
          visitRevNeighbor(cur + 1, cx + 1, cy, nextDistPlus1);
        }
        if (cy + 1 < height) {
          visitRevNeighbor(cur + width, cx, cy + 1, nextDistPlus1);
        }
        if (cx > 0) {
          visitRevNeighbor(cur - 1, cx - 1, cy, nextDistPlus1);
        }
      }
      reachableWithinAlertWalkMask = revDistPlus1;
    }
  }

  const localAlertRadius = maxAlertWalk;
  const localAlertSide = localAlertRadius * 2 + 1;
  const localAlertCells = localAlertSide * localAlertSide;
  let localAlertDist: Int8Array | null = null;
  let localAlertQueue: Int16Array | null = null;
  let alertableCountCache: Int32Array | null = null;
  let localAlertBfsCalls = 0;

  const countAlertableEncountersAt = (candidatePos: Point): number => {
    if (
      alertableManhattanMask === null ||
      reachableWithinAlertWalkMask === null ||
      !isPointInBounds(width, height, candidatePos)
    ) {
      return 0;
    }
    const cx = candidatePos.x + 0;
    const cy = candidatePos.y + 0;
    const startIdx = cy * width + cx;
    if (tiles[startIdx] === 'wall') {
      return 0;
    }
    if (
      alertableManhattanMask[startIdx] === 0 ||
      reachableWithinAlertWalkMask[startIdx] === 0
    ) {
      return 0;
    }
    if (alertableCountCache !== null) {
      const cached = alertableCountCache[startIdx];
      if (cached !== undefined && cached !== -1) {
        return cached;
      }
    }
    const countGrid = getAlertableCountAtTile();
    if (localAlertDist === null || localAlertQueue === null) {
      localAlertDist = new Int8Array(localAlertCells);
      localAlertQueue = new Int16Array(localAlertCells);
    }
    const distBuf: Int8Array = localAlertDist;
    const queueBuf: Int16Array = localAlertQueue;
    localAlertBfsCalls += 1;
    if (alertableCountCache === null && localAlertBfsCalls > 32) {
      alertableCountCache = new Int32Array(total);
      alertableCountCache.fill(-1);
    }
    distBuf.fill(-1);
    const blocked = getObstacleMask();
    const originLocal = localAlertRadius * localAlertSide + localAlertRadius;
    let head = 0;
    let tail = 0;
    distBuf[originLocal] = 0;
    queueBuf[tail++] = originLocal;

    const baseX = cx - localAlertRadius;
    const baseY = cy - localAlertRadius;
    let count = 0;

    while (head < tail) {
      const curLocal = queueBuf[head++];
      if (curLocal === undefined) {
        break;
      }
      const curDist = distBuf[curLocal] ?? -1;
      if (curDist >= maxAlertWalk) {
        continue;
      }
      const ly = (curLocal / localAlertSide) | 0;
      const lx = curLocal - ly * localAlertSide;
      const gx = baseX + lx;
      const gy = baseY + ly;
      const nextDist = curDist + 1;

      if (ly > 0 && gy > 0) {
        const nLocal = curLocal - localAlertSide;
        if (distBuf[nLocal] === -1) {
          const gIdx = (gy - 1) * width + gx;
          if (tiles[gIdx] !== 'wall') {
            distBuf[nLocal] = nextDist;
            const encHere = countGrid[gIdx] ?? 0;
            if (encHere > 0) {
              const md = Math.abs(gx - cx) + Math.abs(gy - 1 - cy);
              if (md >= 2 && md <= STELE_BRAZIER_ALERT_RADIUS) {
                count += encHere;
              }
            }
            if (blocked === null || blocked[gIdx] !== 1) {
              queueBuf[tail++] = nLocal;
            }
          }
        }
      }
      if (lx + 1 < localAlertSide && gx + 1 < width) {
        const nLocal = curLocal + 1;
        if (distBuf[nLocal] === -1) {
          const gIdx = gy * width + (gx + 1);
          if (tiles[gIdx] !== 'wall') {
            distBuf[nLocal] = nextDist;
            const encHere = countGrid[gIdx] ?? 0;
            if (encHere > 0) {
              const md = Math.abs(gx + 1 - cx) + Math.abs(gy - cy);
              if (md >= 2 && md <= STELE_BRAZIER_ALERT_RADIUS) {
                count += encHere;
              }
            }
            if (blocked === null || blocked[gIdx] !== 1) {
              queueBuf[tail++] = nLocal;
            }
          }
        }
      }
      if (ly + 1 < localAlertSide && gy + 1 < height) {
        const nLocal = curLocal + localAlertSide;
        if (distBuf[nLocal] === -1) {
          const gIdx = (gy + 1) * width + gx;
          if (tiles[gIdx] !== 'wall') {
            distBuf[nLocal] = nextDist;
            const encHere = countGrid[gIdx] ?? 0;
            if (encHere > 0) {
              const md = Math.abs(gx - cx) + Math.abs(gy + 1 - cy);
              if (md >= 2 && md <= STELE_BRAZIER_ALERT_RADIUS) {
                count += encHere;
              }
            }
            if (blocked === null || blocked[gIdx] !== 1) {
              queueBuf[tail++] = nLocal;
            }
          }
        }
      }
      if (lx > 0 && gx > 0) {
        const nLocal = curLocal - 1;
        if (distBuf[nLocal] === -1) {
          const gIdx = gy * width + (gx - 1);
          if (tiles[gIdx] !== 'wall') {
            distBuf[nLocal] = nextDist;
            const encHere = countGrid[gIdx] ?? 0;
            if (encHere > 0) {
              const md = Math.abs(gx - 1 - cx) + Math.abs(gy - cy);
              if (md >= 2 && md <= STELE_BRAZIER_ALERT_RADIUS) {
                count += encHere;
              }
            }
            if (blocked === null || blocked[gIdx] !== 1) {
              queueBuf[tail++] = nLocal;
            }
          }
        }
      }
    }

    if (alertableCountCache !== null) {
      alertableCountCache[startIdx] = count;
    }
    return count;
  };

  let visionProbeSubTiles: TileKind[] | null = null;
  let unrevealedSecretMask: Uint8Array | null | undefined = undefined;
  let visionGainProbes = 0;

  const getUnrevealedSecretMask = (): Uint8Array | null => {
    if (unrevealedSecretMask === undefined) {
      unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
        secretRoomsSnap.items,
        width,
        height,
      );
    }
    return unrevealedSecretMask;
  };

  // Single bounded 17x17 local shadowcast (r=8) over ALREADY-snapshotted `grid.tiles`
  // (0 extra reads of `floor.tiles`). Because symmetric shadowcast visibility at r=5,6,7
  // is an exact Euclidean-radius subset of r=8, one probe computes all three rings on
  // genuine walkable non-secret tiles (wall-only reveals are downgraded strictly below
  // any walkable reveal so sealed perimeter walls never mask a 0-walkable pure trap):
  // - tier 4: reveals >= 1 walkable non-secret tile in (5,6], (6,7], AND (7,8] (preferred during Pass 3)
  // - tier 3: reveals >= 1 walkable non-secret tile in (5,6] AND (6,7], plus >= 1 non-secret tile
  //           (walkable or wall) in (7,8] (satisfies base 2F, +1 relic, and sight_pact > 0; stops Pass 3
  //           on initial center tiles and scores equally as full visionTier=3 in subset selection)
  // - tier 2: reveals >= 1 walkable non-secret tile in (5,6] (also neutral sentinel on probe cap)
  // - tier 1: 0 walkable tiles in (5,6], but >= 1 walkable tile in (6,7] or (7,8],
  //           or >= 1 non-secret wall tile in (5,6] (fallback above total-blind tier 0)
  // - tier 0: pure trap (+0 extra tiles at base 2F visionRadius=5 and 0 walkable in r=5..8)
  const probeSteleVisionGainTier = (ox: number, oy: number): number => {
    if (visionGainProbes >= MAX_STELE_VISION_GAIN_PROBES) {
      return 2;
    }
    visionGainProbes += 1;
    if (visionProbeSubTiles === null) {
      visionProbeSubTiles = new Array<TileKind>(STELE_VISION_PROBE_CELLS);
    }
    const subTiles = visionProbeSubTiles;
    const baseX = ox - STELE_VISION_PROBE_RADIUS;
    const baseY = oy - STELE_VISION_PROBE_RADIUS;
    for (let ly = 0; ly < STELE_VISION_PROBE_SIDE; ly++) {
      const gy = baseY + ly;
      const dstRow = ly * STELE_VISION_PROBE_SIDE;
      if (gy < 0 || gy >= height) {
        for (let lx = 0; lx < STELE_VISION_PROBE_SIDE; lx++) {
          subTiles[dstRow + lx] = 'wall';
        }
        continue;
      }
      const srcRow = gy * width;
      for (let lx = 0; lx < STELE_VISION_PROBE_SIDE; lx++) {
        const gx = baseX + lx;
        subTiles[dstRow + lx] =
          gx >= 0 && gx < width ? (tiles[srcRow + gx] ?? 'wall') : 'wall';
      }
    }
    const lit = computeVisible(
      STELE_VISION_PROBE_SIDE,
      STELE_VISION_PROBE_SIDE,
      subTiles,
      { x: STELE_VISION_PROBE_RADIUS, y: STELE_VISION_PROBE_RADIUS },
      STELE_VISION_PROBE_RADIUS,
    );
    const secretMask = getUnrevealedSecretMask();
    let hasWalk56 = false;
    let hasWalk67 = false;
    let hasWalk78 = false;
    let hasAny78 = false;
    let hasWall56 = false;
    for (let ly = 0; ly < STELE_VISION_PROBE_SIDE; ly++) {
      const gy = baseY + ly;
      if (gy < 0 || gy >= height) {
        continue;
      }
      const dy = ly - STELE_VISION_PROBE_RADIUS;
      const dySq = dy * dy;
      const litRow = ly * STELE_VISION_PROBE_SIDE;
      const gRow = gy * width;
      for (let lx = 0; lx < STELE_VISION_PROBE_SIDE; lx++) {
        const localIdx = litRow + lx;
        if (lit[localIdx] !== true) {
          continue;
        }
        const gx = baseX + lx;
        if (gx < 0 || gx >= width) {
          continue;
        }
        const dx = lx - STELE_VISION_PROBE_RADIUS;
        const dSq = dx * dx + dySq;
        if (dSq <= 25) {
          continue;
        }
        if (secretMask !== null && secretMask[gRow + gx] === 1) {
          continue;
        }
        const isWalkable = subTiles[localIdx] !== 'wall';
        if (dSq <= 36) {
          if (isWalkable) {
            hasWalk56 = true;
            if (hasWalk67 && hasWalk78) {
              return 4;
            }
          } else {
            hasWall56 = true;
          }
        } else if (dSq <= 49) {
          if (isWalkable) {
            hasWalk67 = true;
            if (hasWalk56 && hasWalk78) {
              return 4;
            }
          }
        } else if (dSq <= 64) {
          hasAny78 = true;
          if (isWalkable) {
            hasWalk78 = true;
            if (hasWalk56 && hasWalk67) {
              return 4;
            }
          }
        }
      }
    }
    if (hasWalk56) {
      if (hasWalk67 && hasAny78) {
        return 3;
      }
      return 2;
    }
    if (hasWalk67 || hasWalk78 || hasWall56) {
      return 1;
    }
    return 0;
  };

  const roomHasSpecialPoi = createRoomSpecialPoiMatcher(
    width,
    height,
    sortedRooms.length,
    [
      sanctuariesSnap.items,
      vaultsSnap.items,
      altarsSnap.items,
      eliteTrialsSnap.items,
    ],
  );
  const roomScanBudget = createRoomTileScanBudget(total);

  const roomCandidates: SteleBrazierRoomCandidate[] = [];
  const allSeenRoomIds = new Set<number>();
  const duplicateRoomIds = new Set<number>();
  for (const room of sortedRooms) {
    if (!Number.isInteger(room.id)) {
      continue;
    }
    if (allSeenRoomIds.has(room.id)) {
      duplicateRoomIds.add(room.id);
    } else {
      allSeenRoomIds.add(room.id);
    }
  }
  const seenRoomIds = new Set<number>();
  let remainingEligibleRooms = 0;
  for (const room of sortedRooms) {
    if (
      (room.kind === 'normal' ||
        room.kind === 'shrine' ||
        room.kind === 'vault' ||
        room.kind === 'altar' ||
        room.kind === 'elite') &&
      Number.isInteger(room.id) &&
      !duplicateRoomIds.has(room.id) &&
      isValidInBoundsRoom(room, width, height)
    ) {
      remainingEligibleRooms += 1;
    }
  }
  let usedTileMask: Uint8Array | null = null;

  for (const room of sortedRooms) {
    if (
      (room.kind !== 'normal' &&
        room.kind !== 'shrine' &&
        room.kind !== 'vault' &&
        room.kind !== 'altar' &&
        room.kind !== 'elite') ||
      !Number.isInteger(room.id) ||
      duplicateRoomIds.has(room.id) ||
      seenRoomIds.has(room.id) ||
      !isValidInBoundsRoom(room, width, height)
    ) {
      continue;
    }
    if (remainingEligibleRooms > 0) {
      remainingEligibleRooms -= 1;
    }

    const roomArea = room.width * room.height;
    if (roomScanBudget.remaining < roomArea) {
      break;
    }
    roomScanBudget.remaining -= roomArea;

    const minX = room.x + 0;
    const maxX = minX + room.width - 1;
    const minY = room.y + 0;
    const maxY = minY + room.height - 1;
    const validCenter =
      room.center !== null && isPointInBounds(width, height, room.center)
        ? room.center
        : null;
    const targetX =
      validCenter !== null
        ? validCenter.x + 0
        : minX + Math.floor((maxX - minX) / 2);
    const targetY =
      validCenter !== null
        ? validCenter.y + 0
        : minY + Math.floor((maxY - minY) / 2);

    const roomMayHaveRiskCandidates =
      riskBoundMaxX >= minX &&
      riskBoundMinX <= maxX &&
      riskBoundMaxY >= minY &&
      riskBoundMinY <= maxY;

    // Probe a tiny radius-2 diamond around (targetX, targetY) for an eligible tier-0 tile
    // to tighten the exact scanline diamond bounds for Pass 1 (bit-for-bit identical tie-breaking
    // in ascending y, x order; Pass 2 collects risk candidates only if the center choice has 0 risk).
    let tier0DistBound = Number.POSITIVE_INFINITY;
    if (roomArea > 64) {
      const pMinY = Math.max(minY + 1, targetY - 2);
      const pMaxY = Math.min(maxY - 1, targetY + 2);
      for (let py = pMinY; py <= pMaxY; py++) {
        const pDy = Math.abs(py - targetY);
        if (pDy >= tier0DistBound) {
          continue;
        }
        const pRem = Math.min(2 - pDy, tier0DistBound - pDy - 1);
        const pMinX = Math.max(minX + 1, targetX - pRem);
        const pMaxX = Math.min(maxX - 1, targetX + pRem);
        const pRow = py * width;
        for (let px = pMinX; px <= pMaxX; px++) {
          const pDist = Math.abs(px - targetX) + pDy;
          if (pDist >= tier0DistBound) {
            continue;
          }
          const pIdx = pRow + px;
          if (
            tiles[pIdx] !== 'floor' ||
            occupiedMask[pIdx] === 1 ||
            (usedTileMask !== null && usedTileMask[pIdx] === 1) ||
            (playerDist[pIdx] ?? -1) < 0 ||
            (encounterAdjMask !== null && encounterAdjMask[pIdx] === 1)
          ) {
            continue;
          }
          const pDoorway =
            !hasAnyCorridorTile && secretEntryMask === null
              ? false
              : isRoomDoorwayOrSecretEntryTile(
                  grid,
                  minX,
                  maxX,
                  minY,
                  maxY,
                  px,
                  py,
                  secretEntryMask,
                );
          if (!pDoorway) {
            tier0DistBound = pDist;
          }
        }
      }
    }

    const scanMinY =
      tier0DistBound < Number.POSITIVE_INFINITY
        ? Math.max(minY, targetY - tier0DistBound)
        : minY;
    const scanMaxY =
      tier0DistBound < Number.POSITIVE_INFINITY
        ? Math.min(maxY, targetY + tier0DistBound)
        : maxY;

    let bestTileIdx = -1;
    let bestTileX = -1;
    let bestTileY = -1;
    let bestTier = 99;
    let bestCenterDist = Number.POSITIVE_INFINITY;
    let bestTileHash = 0xffffffff;

    for (let y = scanMinY; y <= scanMaxY; y++) {
      const rowOffset = y * width;
      const isInteriorY = y > minY && y < maxY;
      const dyTarget = Math.abs(y - targetY);
      const rowMinX =
        tier0DistBound < Number.POSITIVE_INFINITY
          ? Math.max(minX, targetX - (tier0DistBound - dyTarget))
          : minX;
      const rowMaxX =
        tier0DistBound < Number.POSITIVE_INFINITY
          ? Math.min(maxX, targetX + (tier0DistBound - dyTarget))
          : maxX;
      for (let x = rowMinX; x <= rowMaxX; x++) {
        const idx = rowOffset + x;
        if (
          tiles[idx] !== 'floor' ||
          occupiedMask[idx] === 1 ||
          (usedTileMask !== null && usedTileMask[idx] === 1) ||
          (playerDist[idx] ?? -1) < 0
        ) {
          continue;
        }

        const centerDist = Math.abs(x - targetX) + dyTarget;
        if (bestTier === 0 && centerDist > bestCenterDist) {
          continue;
        }

        const isInterior = isInteriorY && x > minX && x < maxX;
        const isDoorway =
          isInterior && !hasAnyCorridorTile && secretEntryMask === null
            ? false
            : isRoomDoorwayOrSecretEntryTile(
                grid,
                minX,
                maxX,
                minY,
                maxY,
                x,
                y,
                secretEntryMask,
              );

        const safeFromEncounters =
          encounterAdjMask === null || encounterAdjMask[idx] !== 1;

        // Priority tiers (lower is better):
        // 0: strict interior, non-doorway, manhattan >= 2 from all unresolved encounters
        // 1: non-doorway perimeter, manhattan >= 2 from all unresolved encounters
        // 2: strict interior, non-doorway, adjacent to an encounter
        // 3: non-doorway perimeter, adjacent to an encounter
        // 4: doorway fallback, manhattan >= 2 from all unresolved encounters
        // 5: doorway fallback, adjacent to an encounter
        const tier = isDoorway
          ? safeFromEncounters
            ? 4
            : 5
          : safeFromEncounters
            ? isInterior
              ? 0
              : 1
            : isInterior
              ? 2
              : 3;

        if (
          tier > bestTier ||
          (tier === bestTier && centerDist > bestCenterDist)
        ) {
          continue;
        }

        const tileHash = mixSteleHash(
          floorGeoHash ^
            Math.imul(x + 1, 73856093) ^
            Math.imul(y + 1, 19349663),
        );

        if (
          tier < bestTier ||
          (tier === bestTier &&
            (centerDist < bestCenterDist ||
              (centerDist === bestCenterDist && tileHash < bestTileHash)))
        ) {
          bestTier = tier;
          bestCenterDist = centerDist;
          bestTileHash = tileHash;
          bestTileIdx = idx;
          bestTileX = x;
          bestTileY = y;
        }
      }
    }

    if (bestTileIdx === -1) {
      continue;
    }

    let pos: Point = { x: bestTileX + 0, y: bestTileY + 0 };
    let alertableCount = countAlertableEncountersAt(pos);

    // If the center-closest safe tile is a 0-risk freebie, deterministically prefer the
    // best safe non-doorway tile (tier <= 1) in the same room that alerts >= 1 encounter
    // via an obstacle-safe path, collecting candidates lazily only in this rare fallback.
    if (
      alertableCount === 0 &&
      bestTier <= 1 &&
      roomMayHaveRiskCandidates &&
      localAlertBfsCalls < MAX_PASS2_LOCAL_ALERT_BFS_CALLS &&
      alertableManhattanMask !== null &&
      reachableWithinAlertWalkMask !== null
    ) {
      const riskTileCandidates: SteleBrazierTileCandidate[] = [];
      const rMinY = Math.max(minY, riskBoundMinY);
      const rMaxY = Math.min(maxY, riskBoundMaxY);
      const rMinX = Math.max(minX, riskBoundMinX);
      const rMaxX = Math.min(maxX, riskBoundMaxX);
      for (let y = rMinY; y <= rMaxY; y++) {
        const rowOffset = y * width;
        const isInteriorY = y > minY && y < maxY;
        const dyTarget = Math.abs(y - targetY);
        for (let x = rMinX; x <= rMaxX; x++) {
          const idx = rowOffset + x;
          if (
            idx === bestTileIdx ||
            alertableManhattanMask[idx] !== 1 ||
            reachableWithinAlertWalkMask[idx] === 0 ||
            tiles[idx] !== 'floor' ||
            occupiedMask[idx] === 1 ||
            (usedTileMask !== null && usedTileMask[idx] === 1) ||
            (playerDist[idx] ?? -1) < 0 ||
            (encounterAdjMask !== null && encounterAdjMask[idx] === 1)
          ) {
            continue;
          }
          const isInterior = isInteriorY && x > minX && x < maxX;
          const isDoorway =
            isInterior && !hasAnyCorridorTile && secretEntryMask === null
              ? false
              : isRoomDoorwayOrSecretEntryTile(
                  grid,
                  minX,
                  maxX,
                  minY,
                  maxY,
                  x,
                  y,
                  secretEntryMask,
                );
          if (isDoorway) {
            continue;
          }
          const tier = isInterior ? 0 : 1;
          const centerDist = Math.abs(x - targetX) + dyTarget;
          const tileHash = mixSteleHash(
            floorGeoHash ^
              Math.imul(x + 1, 73856093) ^
              Math.imul(y + 1, 19349663),
          );
          riskTileCandidates.push({
            idx,
            x,
            y,
            tier,
            centerDist,
            tileHash,
          });
        }
      }
      if (riskTileCandidates.length > 0) {
        riskTileCandidates.sort(
          (a, b) =>
            a.tier - b.tier ||
            a.centerDist - b.centerDist ||
            (a.tileHash < b.tileHash ? -1 : a.tileHash > b.tileHash ? 1 : 0) ||
            a.y - b.y ||
            a.x - b.x,
        );
        for (let i = 0; i < riskTileCandidates.length; i++) {
          if (localAlertBfsCalls >= MAX_PASS2_LOCAL_ALERT_BFS_CALLS) {
            break;
          }
          const cand = riskTileCandidates[i];
          if (cand === undefined) {
            continue;
          }
          const candPos: Point = { x: cand.x + 0, y: cand.y + 0 };
          const candAlertable = countAlertableEncountersAt(candPos);
          if (candAlertable > 0) {
            bestTileIdx = cand.idx;
            bestTileX = cand.x;
            bestTileY = cand.y;
            bestTier = cand.tier;
            bestTileHash = cand.tileHash;
            pos = candPos;
            alertableCount = candAlertable;
            break;
          }
        }
      }
    }

    // Pass 3 ([WORLD-AUD-61.3] / [R64-64.1]): avoid pure-trap placements where igniting
    // reveals +0 walkable non-secret tiles at base 2F (r=5->6) or +1 vision relic (r=6->7).
    // Reserves 1 initial center probe per remaining eligible room and bounds per-room Pass-3
    // relocation probes so earlier baffled rooms can never starve later rooms or award fake
    // elevated visionTier on budget exhaustion. Doorway/ambush fallback tiles (bestTier >= 2)
    // are already penalized above visionTier in subset scoring and skip probing.
    let roomVisionTier =
      bestTier <= 1 && visionGainProbes < MAX_STELE_VISION_GAIN_PROBES
        ? probeSteleVisionGainTier(pos.x, pos.y)
        : 2;
    const relocGlobalLimit = Math.max(
      0,
      MAX_STELE_VISION_GAIN_PROBES - remainingEligibleRooms,
    );
    if (
      bestTier <= 1 &&
      roomVisionTier < 3 &&
      visionGainProbes < relocGlobalLimit
    ) {
      const requireAlertable = alertableCount > 0;
      const vMinY = Math.max(minY, bestTileY - STELE_VISION_FALLBACK_WINDOW);
      const vMaxY = Math.min(maxY, bestTileY + STELE_VISION_FALLBACK_WINDOW);
      const vMinX = Math.max(minX, bestTileX - STELE_VISION_FALLBACK_WINDOW);
      const vMaxX = Math.min(maxX, bestTileX + STELE_VISION_FALLBACK_WINDOW);
      const visionCandidates: SteleBrazierTileCandidate[] = [];
      for (let y = vMinY; y <= vMaxY; y++) {
        const rowOffset = y * width;
        const isInteriorY = y > minY && y < maxY;
        const dyTarget = Math.abs(y - targetY);
        for (let x = vMinX; x <= vMaxX; x++) {
          const idx = rowOffset + x;
          if (
            idx === bestTileIdx ||
            tiles[idx] !== 'floor' ||
            occupiedMask[idx] === 1 ||
            (usedTileMask !== null && usedTileMask[idx] === 1) ||
            (playerDist[idx] ?? -1) < 0 ||
            (encounterAdjMask !== null && encounterAdjMask[idx] === 1)
          ) {
            continue;
          }
          if (
            requireAlertable &&
            (alertableManhattanMask === null ||
              reachableWithinAlertWalkMask === null ||
              alertableManhattanMask[idx] !== 1 ||
              reachableWithinAlertWalkMask[idx] === 0)
          ) {
            continue;
          }
          const isInterior = isInteriorY && x > minX && x < maxX;
          const isDoorway =
            isInterior && !hasAnyCorridorTile && secretEntryMask === null
              ? false
              : isRoomDoorwayOrSecretEntryTile(
                  grid,
                  minX,
                  maxX,
                  minY,
                  maxY,
                  x,
                  y,
                  secretEntryMask,
                );
          if (isDoorway) {
            continue;
          }
          const tier = isInterior ? 0 : 1;
          const centerDist = Math.abs(x - targetX) + dyTarget;
          const tileHash = mixSteleHash(
            floorGeoHash ^
              Math.imul(x + 1, 73856093) ^
              Math.imul(y + 1, 19349663),
          );
          visionCandidates.push({
            idx,
            x,
            y,
            tier,
            centerDist,
            tileHash,
          });
        }
      }
      if (visionCandidates.length > 0) {
        visionCandidates.sort(
          (a, b) =>
            a.tier - b.tier ||
            a.centerDist - b.centerDist ||
            (a.tileHash < b.tileHash ? -1 : a.tileHash > b.tileHash ? 1 : 0) ||
            a.y - b.y ||
            a.x - b.x,
        );
        let bestGainCandidate: SteleBrazierTileCandidate | null = null;
        let bestGainAlertable = alertableCount;
        let bestGainTier = roomVisionTier;
        const maxRoomRelocProbes =
          roomVisionTier < 2
            ? MAX_STELE_ROOM_VISION_RELOC_PROBES_TRAP
            : MAX_STELE_ROOM_VISION_RELOC_PROBES_UPGRADE;
        let roomRelocProbes = 0;
        for (let i = 0; i < visionCandidates.length; i++) {
          if (
            roomRelocProbes >= maxRoomRelocProbes ||
            visionGainProbes >= relocGlobalLimit
          ) {
            break;
          }
          const cand = visionCandidates[i];
          if (cand === undefined) {
            continue;
          }
          let candAlertable = 0;
          if (requireAlertable) {
            if (localAlertBfsCalls >= MAX_PASS2_LOCAL_ALERT_BFS_CALLS) {
              break;
            }
            candAlertable = countAlertableEncountersAt({
              x: cand.x + 0,
              y: cand.y + 0,
            });
            if (candAlertable <= 0) {
              continue;
            }
          }
          roomRelocProbes += 1;
          const candVisionTier = probeSteleVisionGainTier(cand.x, cand.y);
          if (candVisionTier > bestGainTier) {
            bestGainTier = candVisionTier;
            bestGainCandidate = cand;
            bestGainAlertable = candAlertable;
            if (bestGainTier === 4) {
              break;
            }
          }
        }
        if (bestGainCandidate !== null) {
          bestTileIdx = bestGainCandidate.idx;
          bestTileX = bestGainCandidate.x;
          bestTileY = bestGainCandidate.y;
          bestTier = bestGainCandidate.tier;
          bestTileHash = bestGainCandidate.tileHash;
          pos = { x: bestGainCandidate.x + 0, y: bestGainCandidate.y + 0 };
          alertableCount = bestGainAlertable;
          roomVisionTier = bestGainTier;
        }
      }
    }
    const candidateVisionTier = roomVisionTier > 3 ? 3 : roomVisionTier;

    seenRoomIds.add(room.id);
    if (sortedRooms.length > 1) {
      if (usedTileMask === null) {
        usedTileMask = new Uint8Array(total);
      }
      usedTileMask[bestTileIdx] = 1;
    }

    const isSpecialRoom =
      room.kind === 'vault' ||
      room.kind === 'altar' ||
      room.kind === 'elite' ||
      roomHasSpecialPoi(minX, maxX, minY, maxY);

    roomCandidates.push({
      roomId: room.id + 0,
      pos,
      tileIdx: bestTileIdx,
      tileTier: bestTier,
      spawnDist: manhattanPoints(pos, spawnRef),
      alertableCount,
      visionTier: candidateVisionTier,
      isSpecialRoom,
      geoHash: bestTileHash,
    });
  }

  if (roomCandidates.length === 0) {
    return [];
  }

  const hasAlertableEncounters = alertableEncounterPositions.length > 0;

  let selected: readonly SteleBrazierRoomCandidate[];
  if (roomCandidates.length >= STELE_BRAZIER_MAX_COUNT) {
    const bestTriple = selectBestSteleBrazierSubset(
      roomCandidates,
      STELE_BRAZIER_MAX_COUNT,
    );
    const tripleScore = scoreSteleBrazierSubset(bestTriple, true);
    if (
      bestTriple.length === STELE_BRAZIER_MAX_COUNT &&
      tripleScore.minPairDist >= STELE_BRAZIER_MIN_TRIPLE_SEPARATION
    ) {
      if (hasPreventableSteleBrazierFlaw(tripleScore, hasAlertableEncounters)) {
        const bestPair = selectBestSteleBrazierSubset(roomCandidates, 2);
        const pairScore =
          bestPair.length === 2
            ? scoreSteleBrazierSubset(bestPair, false)
            : null;
        selected =
          pairScore !== null &&
          reducesPreventableSteleBrazierFlaw(
            pairScore,
            tripleScore,
            hasAlertableEncounters,
          )
            ? bestPair
            : bestTriple;
      } else {
        selected = bestTriple;
      }
    } else {
      selected = selectBestSteleBrazierSubset(roomCandidates, 2);
    }
  } else {
    selected = selectBestSteleBrazierSubset(
      roomCandidates,
      roomCandidates.length,
    );
  }

  if (selected.length === 2) {
    const pairScore = scoreSteleBrazierSubset(selected, false);
    if (hasPreventableSteleBrazierFlaw(pairScore, hasAlertableEncounters)) {
      const bestSingle = selectBestSteleBrazierSubset(roomCandidates, 1);
      const singleScore =
        bestSingle.length === 1
          ? scoreSteleBrazierSubset(bestSingle, false)
          : null;
      if (
        singleScore !== null &&
        reducesPreventableSteleBrazierFlaw(
          singleScore,
          pairScore,
          hasAlertableEncounters,
        )
      ) {
        selected = bestSingle;
      }
    }
  }

  // Canonical deterministic spatial sort before assigning IDs.
  const ordered = selected.slice().sort(
    (a, b) =>
      a.pos.y - b.pos.y || a.pos.x - b.pos.x || a.roomId - b.roomId,
  );

  return ordered.map((item, idx) => ({
    id: `stele_brazier_f${profile.floor}_${idx}`,
    pos: { x: item.pos.x + 0, y: item.pos.y + 0 },
    roomId: item.roomId,
    state: 'unlit',
    turnsRemaining: 0,
    lightRadius: STELE_BRAZIER_LIGHT_RADIUS,
    alertRadius: STELE_BRAZIER_ALERT_RADIUS,
  }));
}

/**
 * Purely recomputes clean player shadowcast FOV (`computeVisible` from
 * `floor.playerPos` within `floor.visionRadius`), unions symmetric shadowcast
 * FOV from every `'lit'` Stele Mist-Brazier with `turnsRemaining > 0`, strictly
 * masks out any unrevealed `secretRooms` interior chamber tiles (while still
 * revealing main-side `crackedWallPos` wall tiles), and merges illuminated
 * tiles into `floor.explored`.
 *
 * Returns `floor` unchanged (by reference) when `visible` and `explored`
 * already match the recomputed masks element-by-element.
 */
interface ComputedVisibilityDiff {
  readonly changed: boolean;
  readonly nextVisible: readonly boolean[];
  readonly nextExplored: readonly boolean[];
}

interface SafeSteleBrazierVisibilitySnapshot {
  readonly state: unknown;
  readonly turnsRemaining: unknown;
  readonly lightRadius: unknown;
  readonly pos: Point | null;
}

type SafeLitBrazierVisResult =
  | {
      readonly ok: true;
      readonly snapshot: SafeSteleBrazierVisibilitySnapshot | null;
    }
  | { readonly ok: false };

function snapshotLitBrazierForVisibility(
  brazier: unknown,
  width: number,
  height: number,
  preReadState?: SafeReadResult,
): SafeLitBrazierVisResult {
  if (brazier === null || brazier === undefined || typeof brazier !== 'object') {
    return { ok: true, snapshot: null };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(brazier);
  } catch {
    return { ok: false };
  }
  if (isArr) {
    return { ok: true, snapshot: null };
  }
  const stateRead = preReadState ?? tryReadProp(brazier, 'state');
  if (!stateRead.ok) {
    return { ok: false };
  }
  if (stateRead.value !== 'lit') {
    return { ok: true, snapshot: null };
  }
  const turnsRead = tryReadProp(brazier, 'turnsRemaining');
  if (!turnsRead.ok) {
    return { ok: false };
  }
  const lightRead = tryReadProp(brazier, 'lightRadius');
  if (!lightRead.ok) {
    return { ok: false };
  }
  const posSnap = snapshotOptionalPointProp(brazier, 'pos', width, height);
  if (!posSnap.ok) {
    return { ok: false };
  }
  if (
    typeof turnsRead.value !== 'number' ||
    !Number.isFinite(turnsRead.value) ||
    Math.floor(turnsRead.value) <= 0 ||
    typeof lightRead.value !== 'number' ||
    !Number.isFinite(lightRead.value) ||
    Math.floor(lightRead.value) <= 0 ||
    posSnap.point === null
  ) {
    return { ok: true, snapshot: null };
  }
  return {
    ok: true,
    snapshot: {
      state: 'lit',
      turnsRemaining: turnsRead.value,
      lightRadius: lightRead.value,
      pos: posSnap.point,
    },
  };
}

function computeSteleBrazierVisibilityFromSnapshots(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  unrevealedSecretMask: Uint8Array | null,
  playerPos: Point | null,
  visionRadius: number,
  braziers: readonly SafeSteleBrazierVisibilitySnapshot[] | null,
  prevVisMask: SafeVisibilityMaskSnapshot,
  prevExpMask: SafeVisibilityMaskSnapshot,
): ComputedVisibilityDiff {
  const { width, height } = grid;
  const total = width * height;
  let snapGrid: ValidGridSnapshot | null = grid.tilesSnapshotted ? grid : null;
  const getSnapGrid = (): ValidGridSnapshot => {
    if (snapGrid === null) {
      snapGrid = snapshotGridTiles(grid);
    }
    return snapGrid;
  };

  let mergedLit: Uint8Array | null = null;
  if (playerPos !== null) {
    mergedLit = new Uint8Array(total);
    accumulateLocalVisibleIntoMask(
      width,
      height,
      getSnapGrid().tiles,
      playerPos,
      visionRadius,
      mergedLit,
      unrevealedSecretMask,
    );
  }

  if (braziers !== null && braziers.length > 0) {
    const activeBraziersByTile = new Map<number, number>();
    let effectiveGrid: ValidGridSnapshot | null = null;
    for (let bi = 0; bi < braziers.length; bi++) {
      const brazier: SafeSteleBrazierVisibilitySnapshot | undefined =
        braziers[bi];
      if (brazier === undefined || brazier.state !== 'lit') {
        continue;
      }
      if (
        typeof brazier.turnsRemaining !== 'number' ||
        !Number.isFinite(brazier.turnsRemaining) ||
        Math.floor(brazier.turnsRemaining) <= 0
      ) {
        continue;
      }
      if (
        typeof brazier.lightRadius !== 'number' ||
        !Number.isFinite(brazier.lightRadius) ||
        Math.floor(brazier.lightRadius) <= 0
      ) {
        continue;
      }
      const pos: Point | null = brazier.pos;
      if (pos === null) {
        continue;
      }
      if (effectiveGrid === null) {
        effectiveGrid = getSnapGrid();
      }
      if (!isWalkableAt(floor, pos.x, pos.y, effectiveGrid)) {
        continue;
      }

      const bx: number = pos.x;
      const by: number = pos.y;
      const bIdx = by * width + bx;
      if (unrevealedSecretMask !== null && unrevealedSecretMask[bIdx] === 1) {
        continue;
      }

      const rawRadius = Math.floor(brazier.lightRadius);
      const safeVision =
        Number.isFinite(visionRadius) && visionRadius > 0
          ? Math.floor(visionRadius)
          : 0;
      const boostedRadius =
        rawRadius >= STELE_BRAZIER_LIGHT_RADIUS
          ? Math.max(rawRadius, safeVision + 1)
          : rawRadius;
      const effRadius = Math.min(boostedRadius, MAX_THEME_LIGHT_RADIUS);
      if (effRadius <= 0) {
        continue;
      }
      const prevRadius = activeBraziersByTile.get(bIdx);
      if (prevRadius !== undefined) {
        if (effRadius > prevRadius) {
          activeBraziersByTile.set(bIdx, effRadius);
        }
      } else if (activeBraziersByTile.size < MAX_ACTIVE_THEME_LIGHT_SOURCES) {
        activeBraziersByTile.set(bIdx, effRadius);
      }
    }
    if (activeBraziersByTile.size > 0 && effectiveGrid !== null) {
      if (mergedLit === null) {
        mergedLit = new Uint8Array(total);
      }
      for (const [bIdx, effRadius] of activeBraziersByTile) {
        accumulateLocalVisibleIntoMask(
          width,
          height,
          effectiveGrid.tiles,
          { x: bIdx % width, y: Math.trunc(bIdx / width) },
          effRadius,
          mergedLit,
          unrevealedSecretMask,
        );
      }
    }
  }

  const prevVisCodes = prevVisMask.codes;
  const prevExpCodes = prevExpMask.codes;
  let changed = !prevVisMask.exactDense || !prevExpMask.exactDense;
  if (!changed && prevVisCodes !== null && prevExpCodes !== null) {
    for (let i = 0; i < total; i++) {
      const maskedSecret =
        unrevealedSecretMask !== null && unrevealedSecretMask[i] === 1;
      const nextVis = maskedSecret
        ? false
        : mergedLit !== null && mergedLit[i] === 1;
      const prevVisCode = prevVisCodes[i] ?? 2;
      const prevExpCode = prevExpCodes[i] ?? 2;
      const nextExp = prevExpCode === 1 || nextVis;
      if (
        prevVisCode !== (nextVis ? 1 : 0) ||
        prevExpCode !== (nextExp ? 1 : 0)
      ) {
        changed = true;
        break;
      }
    }
  }

  if (!changed) {
    return { changed: false, nextVisible: [], nextExplored: [] };
  }

  const nextVisible = new Array<boolean>(total);
  const nextExplored = new Array<boolean>(total);
  for (let i = 0; i < total; i++) {
    const maskedSecret =
      unrevealedSecretMask !== null && unrevealedSecretMask[i] === 1;
    const vis = maskedSecret
      ? false
      : mergedLit !== null && mergedLit[i] === 1;
    nextVisible[i] = vis;
    nextExplored[i] = (prevExpCodes !== null && prevExpCodes[i] === 1) || vis;
  }

  return { changed: true, nextVisible, nextExplored };
}

export function applySteleBrazierVisibility(
  floor: DungeonFloor,
  braziers: readonly SteleBrazierNode[],
): DungeonFloor {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return floor;
  }
  const { width, height, tiles } = grid;
  const total = width * height;

  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return floor;
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return floor;
  }
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  if (!visionRadiusRead.ok) {
    return floor;
  }
  const prevVisSnap = snapshotVisibilityMaskProp(floor, 'visible', total, false);
  if (!prevVisSnap.ok) {
    return floor;
  }
  const prevExpSnap = snapshotVisibilityMaskProp(floor, 'explored', total, false);
  if (!prevExpSnap.ok) {
    return floor;
  }

  let braziersIsArr = false;
  if (
    braziers !== null &&
    braziers !== undefined &&
    typeof braziers === 'object'
  ) {
    try {
      braziersIsArr = Array.isArray(braziers);
    } catch {
      return floor;
    }
  }
  const braziersLen = braziersIsArr ? tryReadArrayLength(braziers) : null;
  if (braziersIsArr && braziersLen === null) {
    return floor;
  }

  let braziersVisList: SafeSteleBrazierVisibilitySnapshot[] | null = null;
  if (braziersLen !== null && braziersIsArr) {
    braziersVisList = [];
    for (let i = 0; i < braziersLen; i++) {
      const elem = tryReadArrayElement(braziers, i);
      if (!elem.ok) {
        return floor;
      }
      const snapRes = snapshotLitBrazierForVisibility(elem.value, width, height);
      if (!snapRes.ok) {
        return floor;
      }
      if (snapRes.snapshot !== null) {
        braziersVisList.push(snapRes.snapshot);
      }
    }
  }

  const unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
    secretRoomsSnap.items,
    width,
    height,
  );
  const visionRadius =
    typeof visionRadiusRead.value === 'number' ? visionRadiusRead.value : 0;

  const diff = computeSteleBrazierVisibilityFromSnapshots(
    floor,
    grid,
    unrevealedSecretMask,
    playerPosSnap.point,
    visionRadius,
    braziersVisList,
    prevVisSnap.mask,
    prevExpSnap.mask,
  );
  if (!diff.changed) {
    return floor;
  }

  const cloned = cloneFloorSafe(
    floor,
    {
      visible: diff.nextVisible,
      explored: diff.nextExplored,
    },
    {
      width,
      height,
      tiles,
      secretRooms: secretRoomsSnap.raw,
      playerPos: playerPosSnap.raw,
      visionRadius: visionRadiusRead.value,
    },
  );
  return cloned ?? floor;
}

function buildSteleAlertObstacleMaskFromSnapshots(
  width: number,
  height: number,
  stairsPos: Point | null,
  traps: readonly SafeTrapSnapshotItem[],
  shrines: readonly SafePoiSnapshotItem[],
  sanctuaries: readonly SafePoiSnapshotItem[],
  vaults: readonly SafePoiSnapshotItem[],
  altars: readonly SafePoiSnapshotItem[],
  eliteTrials: readonly SafePoiSnapshotItem[],
  secretRooms: readonly SafeSecretRoomSnapshot[],
): Uint8Array | null {
  const total = width * height;
  let mask: Uint8Array | null = null;

  const markPoint = (pos: Point | null): void => {
    if (pos === null) {
      return;
    }
    if (mask === null) {
      mask = new Uint8Array(total);
    }
    mask[pos.y * width + pos.x] = 1;
  };

  for (let i = 0; i < traps.length; i++) {
    const trap = traps[i];
    if (
      trap !== undefined &&
      typeof trap.id === 'string' &&
      trap.triggered === false &&
      trap.disarmed === false
    ) {
      markPoint(trap.pos);
    }
  }

  markPoint(stairsPos);

  for (const poiList of [shrines, sanctuaries, vaults, altars, eliteTrials]) {
    for (let i = 0; i < poiList.length; i++) {
      const item = poiList[i];
      if (
        item !== undefined &&
        typeof item.id === 'string' &&
        item.flag === false
      ) {
        markPoint(item.pos);
      }
    }
  }

  for (let i = 0; i < secretRooms.length; i++) {
    const secretRoom = secretRooms[i];
    if (
      secretRoom !== undefined &&
      typeof secretRoom.id === 'string' &&
      secretRoom.revealed === true &&
      secretRoom.claimed === false
    ) {
      markPoint(secretRoom.pos);
    }
  }

  return mask;
}

function computeObstacleSafeAlertDistancesWithMask(
  floor: DungeonFloor,
  origin: Point,
  maxDistance: number,
  grid: ValidGridSnapshot,
  blocked: Uint8Array | null,
): Int32Array {
  if (!isPointInBounds(grid.width, grid.height, origin)) {
    return new Int32Array(0);
  }
  const safeGrid = grid.tilesSnapshotted ? grid : snapshotGridTiles(grid);
  if (!isWalkableAt(floor, origin.x, origin.y, safeGrid)) {
    return new Int32Array(0);
  }

  const { width, height, tiles } = safeGrid;
  const total = width * height;
  const dist = new Int32Array(total);
  dist.fill(-1);

  const startIdx = (origin.y + 0) * width + (origin.x + 0);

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
    const cy = (cur - cx) / width;
    for (const [dx, dy] of CARDINAL_DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const nIdx = ny * width + nx;
      if (dist[nIdx] !== -1) {
        continue;
      }
      if (isWallOrMissingTile(readSafeTileAtIndex(tiles, nIdx))) {
        continue;
      }
      dist[nIdx] = curDist + 1;
      if (blocked === null || blocked[nIdx] !== 1) {
        queue[tail++] = nIdx;
      }
    }
  }

  return dist;
}

type AlertEncountersSnapshotResult =
  | {
      readonly ok: true;
      readonly nextEncounters: readonly EncounterNode[] | null;
      readonly alertedIds: readonly string[];
    }
  | { readonly ok: false };

function alertEncountersForSteleBrazierFromSnapshots(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  rawEncounterItems: readonly unknown[] | null,
  playerPos: Point | null,
  origin: Point,
  radius: number,
  secretRooms: readonly SafeSecretRoomSnapshot[],
  presnapshotted: Record<string, unknown>,
): AlertEncountersSnapshotResult {
  if (
    rawEncounterItems === null ||
    !isPointInBounds(grid.width, grid.height, origin) ||
    typeof radius !== 'number' ||
    !Number.isFinite(radius) ||
    radius < 0
  ) {
    return { ok: true, nextEncounters: null, alertedIds: [] };
  }

  const { width, height } = grid;
  const maxWalkDistance = radius + STELE_BRAZIER_ALERT_WALK_SLACK;
  const alertedIds: string[] = [];
  let nextEncounters: EncounterNode[] | null = null;
  let walkDistMap: Int32Array | null = null;

  for (let i = 0; i < rawEncounterItems.length; i++) {
    const enc = rawEncounterItems[i];
    if (enc === undefined || enc === null || typeof enc !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(enc);
    } catch {
      return { ok: false };
    }
    if (isArr) {
      continue;
    }

    const idRead = tryReadProp(enc, 'id');
    const resolvedRead = tryReadProp(enc, 'resolved');
    const aiStateRead = tryReadProp(enc, 'aiState');
    const tierRead = tryReadProp(enc, 'tier');
    const graceRead = tryReadProp(enc, 'disengageGraceSteps');
    if (
      !idRead.ok ||
      !resolvedRead.ok ||
      !aiStateRead.ok ||
      !tierRead.ok ||
      !graceRead.ok
    ) {
      return { ok: false };
    }

    const encId = idRead.value;
    const encResolved = resolvedRead.value;
    const encAiState = aiStateRead.value;
    const encTier = tierRead.value;
    const encGrace = graceRead.value;

    if (
      typeof encId !== 'string' ||
      encResolved !== false ||
      encAiState !== 'idle' ||
      encTier === 'boss' ||
      (typeof encGrace === 'number' &&
        Number.isInteger(encGrace) &&
        encGrace > 0)
    ) {
      continue;
    }

    // Snapshot enc.pos strictly ONCE into plain coordinates before range,
    // blind-corner telegraph, walk-distance, and encounter cloning.
    const posSnap = snapshotOptionalPointProp(enc, 'pos', width, height);
    if (!posSnap.ok) {
      return { ok: false };
    }
    const encPos = posSnap.point;
    if (encPos === null || !(manhattanPoints(encPos, origin) <= radius)) {
      continue;
    }

    // Preserve 1-turn blind-corner telegraph: never flip an idle encounter at
    // manhattan <= 1 from playerPos straight to 'chasing', which would cause
    // advanceEncounters Pass 1 to trigger a zero-telegraph same-turn ambush.
    if (playerPos !== null && manhattanPoints(encPos, playerPos) <= 1) {
      continue;
    }

    if (walkDistMap === null) {
      const stairsPosSnap = snapshotOptionalPointProp(
        floor,
        'stairsPos',
        width,
        height,
      );
      if (!stairsPosSnap.ok) {
        return { ok: false };
      }
      presnapshotted['stairsPos'] = stairsPosSnap.raw;

      const trapsSnap = snapshotSafeTrapsProp(floor, width, height, true);
      if (!trapsSnap.ok) {
        return { ok: false };
      }
      presnapshotted['traps'] = trapsSnap.raw;

      const shrinesSnap = snapshotSafePoiProp(
        floor,
        'shrines',
        width,
        height,
        'claimed',
      );
      if (!shrinesSnap.ok) {
        return { ok: false };
      }
      presnapshotted['shrines'] = shrinesSnap.raw;

      const sanctuariesSnap = snapshotSafePoiProp(
        floor,
        'sanctuaries',
        width,
        height,
        'used',
      );
      if (!sanctuariesSnap.ok) {
        return { ok: false };
      }
      presnapshotted['sanctuaries'] = sanctuariesSnap.raw;

      const vaultsSnap = snapshotSafePoiProp(
        floor,
        'vaults',
        width,
        height,
        'opened',
      );
      if (!vaultsSnap.ok) {
        return { ok: false };
      }
      presnapshotted['vaults'] = vaultsSnap.raw;

      const altarsSnap = snapshotSafePoiProp(
        floor,
        'altars',
        width,
        height,
        'used',
      );
      if (!altarsSnap.ok) {
        return { ok: false };
      }
      presnapshotted['altars'] = altarsSnap.raw;

      const eliteTrialsSnap = snapshotSafePoiProp(
        floor,
        'eliteTrials',
        width,
        height,
        'resolved',
      );
      if (!eliteTrialsSnap.ok) {
        return { ok: false };
      }
      presnapshotted['eliteTrials'] = eliteTrialsSnap.raw;

      const obstacleMask = buildSteleAlertObstacleMaskFromSnapshots(
        width,
        height,
        stairsPosSnap.point,
        trapsSnap.items,
        shrinesSnap.items,
        sanctuariesSnap.items,
        vaultsSnap.items,
        altarsSnap.items,
        eliteTrialsSnap.items,
        secretRooms,
      );
      walkDistMap = computeObstacleSafeAlertDistancesWithMask(
        floor,
        origin,
        maxWalkDistance,
        grid,
        obstacleMask,
      );
    }

    if (walkDistMap.length === 0) {
      break;
    }
    const walkDist = walkDistMap[encPos.y * width + encPos.x] ?? -1;
    if (walkDist < 0 || walkDist > maxWalkDistance) {
      continue;
    }

    const clonedEnc = cloneObjectSafe<EncounterNode>(
      enc,
      {
        id: encId,
        resolved: encResolved,
        aiState: 'chasing',
        tier: encTier,
        pos: { x: encPos.x, y: encPos.y },
      },
      {
        disengageGraceSteps: encGrace,
      },
    );
    if (clonedEnc === null) {
      return { ok: false };
    }
    if (nextEncounters === null) {
      nextEncounters = rawEncounterItems.slice() as unknown as EncounterNode[];
    }
    nextEncounters[i] = clonedEnc;
    alertedIds.push(encId);
  }

  return { ok: true, nextEncounters, alertedIds };
}

/**
 * Purely ignites an `'unlit'` Stele Mist-Brazier at `targetPos`:
 * - Transitions the matching `'unlit'` brazier to `'lit'` with
 *   `turnsRemaining = STELE_BRAZIER_DURATION_TURNS` (ignoring `'lit'` / `'spent'`).
 * - Wakes nearby idle non-boss encounters within obstacle-safe `brazier.alertRadius`
 *   (matching `alertEncountersNear` semantics — never waking bosses or beasts
 *   blocked by walls, active traps, or active static POIs).
 * - Updates `floor.visible` and `floor.explored` via `applySteleBrazierVisibility`.
 *
 * Fails closed returning `{ floor, braziers, alertedIds: [] }` with zero mutation
 * when no `'unlit'` brazier exists at `targetPos` or inputs are invalid.
 */
export function igniteSteleBrazier(
  floor: DungeonFloor,
  braziers: readonly SteleBrazierNode[],
  targetPos: Point,
): IgniteSteleBrazierResult {
  const safeBraziers = safeIsArray(braziers) ? braziers : [];
  const failClosed = (): IgniteSteleBrazierResult => ({
    floor,
    braziers: safeBraziers,
    alertedIds: [],
  });

  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return failClosed();
  }
  const braziersArrSnap = snapshotOptionalArrayValue(braziers);
  if (!braziersArrSnap.ok || braziersArrSnap.items === null) {
    return failClosed();
  }

  const { width, height, rawTiles } = grid;
  const total = width * height;
  const targetPosSnap = snapshotOptionalPoint(width, height, targetPos);
  if (!targetPosSnap.ok || targetPosSnap.point === null) {
    return failClosed();
  }
  const tx = targetPosSnap.point.x;
  const ty = targetPosSnap.point.y;
  const targetIdx = ty * width + tx;
  let targetTileRead = false;
  let targetTile: TileKind = 'wall';
  const isTargetTileWalkable = (): boolean => {
    if (!targetTileRead) {
      targetTileRead = true;
      targetTile = readSafeTileAtIndex(rawTiles, targetIdx);
    }
    return !isWallOrMissingTile(targetTile);
  };

  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return failClosed();
  }
  const unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
    secretRoomsSnap.items,
    width,
    height,
  );

  let matchedIdx = -1;
  let ignitedBrazier: SteleBrazierNode | null = null;
  let ignitedVisSnapshot: SafeSteleBrazierVisibilitySnapshot | null = null;
  const brazierVisSnapshots: SafeSteleBrazierVisibilitySnapshot[] = [];

  // Single-pass scan over braziers: every sibling brazier's properties are read
  // at most once, capturing already-'lit' siblings into immutable visibility
  // snapshots while locating and igniting the first matching 'unlit' target.
  for (let i = 0; i < braziersArrSnap.items.length; i++) {
    const b = braziersArrSnap.items[i];
    if (b === undefined || b === null || typeof b !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(b);
    } catch {
      return failClosed();
    }
    if (isArr) {
      continue;
    }
    const stateRead = tryReadProp(b, 'state');
    if (!stateRead.ok) {
      return failClosed();
    }
    if (stateRead.value === 'lit') {
      const litRes = snapshotLitBrazierForVisibility(
        b,
        width,
        height,
        stateRead,
      );
      if (!litRes.ok) {
        return failClosed();
      }
      if (litRes.snapshot !== null) {
        brazierVisSnapshots.push(litRes.snapshot);
      }
      continue;
    }
    if (stateRead.value !== 'unlit') {
      continue;
    }
    // Snapshot b.pos strictly ONCE into plain coordinates for every 'unlit'
    // sibling (both before and after matchedIdx) so throwing .pos getters
    // fail closed independent of array order.
    const posSnap = snapshotOptionalPointProp(b, 'pos', width, height);
    if (!posSnap.ok) {
      return failClosed();
    }
    if (posSnap.point === null) {
      continue;
    }
    const bPos = posSnap.point;
    if (
      bPos.x !== tx ||
      bPos.y !== ty ||
      !isTargetTileWalkable()
    ) {
      continue;
    }
    const bIdx = bPos.y * width + bPos.x;
    if (unrevealedSecretMask !== null && unrevealedSecretMask[bIdx] === 1) {
      continue;
    }

    // Validate all target properties strictly <= 1x for every 'unlit' candidate
    // at targetPos (whether before or after matchedIdx, and before skipping
    // malformed id/radii) so throwing getters fail closed independent of order
    // while non-target-pos siblings still skip reading non-pos properties.
    const idRead = tryReadProp(b, 'id');
    const lightRead = tryReadProp(b, 'lightRadius');
    const alertRead = tryReadProp(b, 'alertRadius');
    const roomIdRead = tryReadProp(b, 'roomId');
    const turnsRead = tryReadProp(b, 'turnsRemaining');
    if (
      !idRead.ok ||
      !lightRead.ok ||
      !alertRead.ok ||
      !roomIdRead.ok ||
      !turnsRead.ok
    ) {
      return failClosed();
    }
    if (
      matchedIdx !== -1 ||
      typeof idRead.value !== 'string' ||
      typeof lightRead.value !== 'number' ||
      !Number.isFinite(lightRead.value) ||
      Math.floor(lightRead.value) <= 0 ||
      typeof alertRead.value !== 'number' ||
      !Number.isFinite(alertRead.value) ||
      alertRead.value < 0
    ) {
      // Mirror cloneObjectSafe's own-enumerable property enumeration on every
      // same-pos 'unlit' candidate (whether malformed or trailing matchedIdx)
      // so extra throwing getters / hostile ownKeys/descriptor Proxy traps fail
      // closed independent of array order, while preserving <= 1x reads on all
      // known fields and 0x non-pos reads on other-pos siblings.
      if (
        !validateExtraOwnEnumerablePropsSafe(b, STELE_BRAZIER_PRESNAP_KEYS)
      ) {
        return failClosed();
      }
      continue;
    }

    const clonedBrazier = cloneObjectSafe<SteleBrazierNode>(b, {
      id: idRead.value,
      pos: { x: bPos.x, y: bPos.y },
      roomId: roomIdRead.value,
      state: 'lit',
      turnsRemaining: STELE_BRAZIER_DURATION_TURNS,
      lightRadius: lightRead.value,
      alertRadius: alertRead.value,
    });
    if (clonedBrazier === null) {
      return failClosed();
    }

    matchedIdx = i;
    ignitedBrazier = clonedBrazier;
    ignitedVisSnapshot = {
      state: 'lit',
      turnsRemaining: STELE_BRAZIER_DURATION_TURNS,
      lightRadius: lightRead.value,
      pos: { x: bPos.x, y: bPos.y },
    };
  }

  if (
    matchedIdx === -1 ||
    ignitedBrazier === null ||
    ignitedVisSnapshot === null
  ) {
    return failClosed();
  }
  // Place the newly ignited brazier first so it is always illuminated even if
  // > MAX_ACTIVE_THEME_LIGHT_SOURCES already-lit braziers precede it in input.
  const orderedBrazierVisSnapshots: SafeSteleBrazierVisibilitySnapshot[] = [
    ignitedVisSnapshot,
    ...brazierVisSnapshots,
  ];

  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return failClosed();
  }
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  if (!visionRadiusRead.ok) {
    return failClosed();
  }
  const encountersSnap = snapshotOptionalArrayProp(floor, 'encounters');
  if (!encountersSnap.ok) {
    return failClosed();
  }
  const prevVisSnap = snapshotVisibilityMaskProp(floor, 'visible', total, false);
  if (!prevVisSnap.ok) {
    return failClosed();
  }
  const prevExpSnap = snapshotVisibilityMaskProp(floor, 'explored', total, false);
  if (!prevExpSnap.ok) {
    return failClosed();
  }

  const presnapshotted: Record<string, unknown> = {
    width,
    height,
    tiles: rawTiles,
    secretRooms: secretRoomsSnap.raw,
    playerPos: playerPosSnap.raw,
    visionRadius: visionRadiusRead.value,
    encounters: encountersSnap.raw,
    visible: prevVisSnap.raw,
    explored: prevExpSnap.raw,
  };

  const snapGrid = snapshotGridTiles(
    grid,
    targetTileRead ? targetIdx : -1,
    targetTileRead ? targetTile : undefined,
  );

  const nextBraziers = braziersArrSnap.items.slice() as unknown as SteleBrazierNode[];
  nextBraziers[matchedIdx] = ignitedBrazier;

  const alerted = alertEncountersForSteleBrazierFromSnapshots(
    floor,
    snapGrid,
    encountersSnap.items,
    playerPosSnap.point,
    ignitedBrazier.pos,
    ignitedBrazier.alertRadius,
    secretRoomsSnap.items,
    presnapshotted,
  );
  if (!alerted.ok) {
    return failClosed();
  }

  const visionRadius =
    typeof visionRadiusRead.value === 'number' ? visionRadiusRead.value : 0;
  const visDiff = computeSteleBrazierVisibilityFromSnapshots(
    floor,
    snapGrid,
    unrevealedSecretMask,
    playerPosSnap.point,
    visionRadius,
    orderedBrazierVisSnapshots,
    prevVisSnap.mask,
    prevExpSnap.mask,
  );

  const overrides: Record<string, unknown> = {};
  let hasOverrides = false;
  if (alerted.nextEncounters !== null) {
    overrides['encounters'] = alerted.nextEncounters;
    hasOverrides = true;
  }
  if (visDiff.changed) {
    overrides['visible'] = visDiff.nextVisible;
    overrides['explored'] = visDiff.nextExplored;
    hasOverrides = true;
  }

  let nextFloor = floor;
  if (hasOverrides) {
    const clonedFloor = cloneFloorSafe(floor, overrides, presnapshotted);
    if (clonedFloor === null) {
      return failClosed();
    }
    nextFloor = clonedFloor;
  }

  return {
    floor: nextFloor,
    braziers: nextBraziers,
    ignitedId: ignitedBrazier.id,
    alertedIds: alerted.alertedIds,
  };
}

/**
 * Purely advances all Stele Mist-Braziers by 1 turn:
 * - Decrements `turnsRemaining` by `1` on every `'lit'` brazier.
 * - Transitions any `'lit'` brazier whose remaining turns reach `<= 0` to
 *   `{ ...b, state: 'spent', turnsRemaining: 0 }`.
 * - Returns the input array unchanged (by reference) when no brazier is `'lit'`.
 */
export function advanceSteleBraziers(
  braziers: readonly SteleBrazierNode[],
): readonly SteleBrazierNode[] {
  if (!safeIsArray(braziers)) {
    return [];
  }
  const arrSnap = snapshotOptionalArrayValue(braziers);
  if (!arrSnap.ok || arrSnap.items === null) {
    return [];
  }

  const items = arrSnap.items;
  let next: SteleBrazierNode[] | null = null;

  for (let i = 0; i < items.length; i++) {
    const b = items[i];
    if (b === undefined || b === null || typeof b !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(b);
    } catch {
      return braziers;
    }
    if (isArr) {
      continue;
    }

    const stateRead = tryReadProp(b, 'state');
    if (!stateRead.ok) {
      return braziers;
    }
    if (stateRead.value !== 'lit') {
      continue;
    }

    const turnsRead = tryReadProp(b, 'turnsRemaining');
    if (!turnsRead.ok) {
      return braziers;
    }
    const rawTurns = turnsRead.value;
    const floored =
      typeof rawTurns === 'number' && Number.isFinite(rawTurns)
        ? Math.floor(rawTurns)
        : 0;
    const current = Number.isSafeInteger(floored) ? floored : 0;
    const nextRemaining = current - 1;

    const cloned = cloneObjectSafe<SteleBrazierNode>(
      b,
      nextRemaining <= 0
        ? { state: 'spent', turnsRemaining: 0 }
        : { state: 'lit', turnsRemaining: nextRemaining },
    );
    if (cloned === null) {
      return braziers;
    }
    if (next === null) {
      next = items.slice() as unknown as SteleBrazierNode[];
    }
    next[i] = cloned;
  }

  return next ?? braziers;
}

// =============================================================================
// 5. 1F "残灯石炉" Deterministic Courtyard Hearths (Single-Peak Relay)
// =============================================================================

export const COURTYARD_HEARTH_KINDLED_RADIUS = 5;
export const COURTYARD_HEARTH_EMBER_RADIUS = 2;
export const COURTYARD_HEARTH_KINDLED_TURNS = 8;
export const COURTYARD_HEARTH_MAX_COUNT = 3;

const COURTYARD_HEARTH_MIN_TRIPLE_SEPARATION = 7;
const COURTYARD_HEARTH_EXACT_SUBSET_LIMIT = 24;

const RING_3X3_DX: readonly number[] = Object.freeze([0, 1, 1, 1, 0, -1, -1, -1]);
const RING_3X3_DY: readonly number[] = Object.freeze([-1, -1, 0, 1, 1, 1, 0, -1]);

export type CourtyardHearthState = 'dim' | 'kindled' | 'embers';

export interface CourtyardHearthNode {
  readonly id: string;
  readonly pos: Point;
  readonly roomId: number;
  readonly state: CourtyardHearthState;
  readonly turnsRemaining: number;
  readonly kindledRadius: number;
  readonly emberRadius: number;
}

export interface KindleCourtyardHearthResult {
  readonly floor: DungeonFloor;
  readonly hearths: readonly CourtyardHearthNode[];
  readonly kindledId?: string;
  readonly bankedId?: string;
  readonly newlyRevealedTiles: number;
  readonly revealedCrackedWallIds: readonly string[];
}

interface CourtyardHearthRoomCandidate {
  readonly roomId: number;
  readonly pos: Point;
  readonly tileIdx: number;
  readonly inInitialFov: boolean;
  readonly isSpecialRoom: boolean;
  readonly isJunctionRoom: boolean;
  readonly spawnDist: number;
  readonly geoHash: number;
}

interface CourtyardHearthSubsetScore {
  readonly inInitialFovCount: number;
  readonly meetsTripleSep: number;
  readonly specialRoomCount: number;
  readonly junctionRoomCount: number;
  readonly minSpread: number;
  readonly minPairDist: number;
  readonly sumPairDist: number;
  readonly sumSpawnDist: number;
  readonly geoHash: number;
}

interface SafeCourtyardHearthVisibilitySnapshot {
  readonly pos: Point;
  readonly radius: number;
  readonly precomputedMask?: Uint8Array;
}

interface KindledSiblingSnapshot {
  readonly ok: boolean;
  readonly index: number;
  readonly raw: unknown;
  readonly id: unknown;
  readonly rawPos: unknown;
  readonly pos: Point | null;
  readonly roomId: unknown;
  readonly kindledRadius: unknown;
  readonly emberRadius: unknown;
  readonly effectiveEmberRadius: number;
}

interface CourtyardVisibilityDiff {
  readonly changed: boolean;
  readonly nextVisible: readonly boolean[];
  readonly nextExplored: readonly boolean[];
  readonly newlyRevealedTiles: number;
}

function readPositiveSafeRadius(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 0;
  }
  const floored = Math.floor(raw);
  return floored >= 1 && Number.isSafeInteger(floored) ? floored : 0;
}

function isLocalWalkableBottleneck(
  grid: ValidGridSnapshot,
  x: number,
  y: number,
): boolean {
  const { width, height, tiles, tilesSnapshotted } = grid;
  let ringMask = 0;
  for (let i = 0; i < 8; i++) {
    const nx = x + (RING_3X3_DX[i] ?? 0);
    const ny = y + (RING_3X3_DY[i] ?? 0);
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
      continue;
    }
    const nIdx = ny * width + nx;
    const walkable = tilesSnapshotted
      ? tiles[nIdx] !== 'wall'
      : !isWallOrMissingTile(readSafeTileAtIndex(tiles, nIdx));
    if (walkable) {
      ringMask |= 1 << i;
    }
  }
  const cardinalMask = ringMask & 0b01010101;
  if (cardinalMask === 0 || (cardinalMask & (cardinalMask - 1)) === 0) {
    return false;
  }
  let startBit = 0;
  while ((cardinalMask & (1 << startBit)) === 0) {
    startBit += 2;
  }
  let visited = 1 << startBit;
  for (let step = 1; step < 8; step++) {
    const idx = (startBit + step) & 7;
    if ((ringMask & (1 << idx)) === 0) {
      break;
    }
    visited |= 1 << idx;
  }
  for (let step = 1; step < 8; step++) {
    const idx = (startBit - step + 8) & 7;
    if ((ringMask & (1 << idx)) === 0) {
      break;
    }
    visited |= 1 << idx;
  }
  return (visited & cardinalMask) !== cardinalMask;
}

function scoreCourtyardHearthSubset(
  subset: readonly CourtyardHearthRoomCandidate[],
  enforceTripleSep: boolean,
): CourtyardHearthSubsetScore {
  let inInitialFovCount = 0;
  let specialRoomCount = 0;
  let junctionRoomCount = 0;
  let minSpawnDist = Number.MAX_SAFE_INTEGER;
  let sumSpawnDist = 0;
  let geoHash = 0;

  for (let i = 0; i < subset.length; i++) {
    const item = subset[i];
    if (item === undefined) {
      continue;
    }
    if (item.inInitialFov) {
      inInitialFovCount += 1;
    }
    if (item.isSpecialRoom) {
      specialRoomCount += 1;
    }
    if (item.isJunctionRoom) {
      junctionRoomCount += 1;
    }
    if (item.spawnDist < minSpawnDist) {
      minSpawnDist = item.spawnDist;
    }
    sumSpawnDist += item.spawnDist;
    geoHash = mixSteleHash(geoHash ^ Math.imul(item.geoHash + 1, 2654435761));
  }

  let minPairDist = Number.MAX_SAFE_INTEGER;
  let sumPairDist = 0;
  if (subset.length < 2) {
    minPairDist = minSpawnDist;
  } else {
    for (let i = 0; i < subset.length - 1; i++) {
      const a = subset[i];
      if (a === undefined) {
        continue;
      }
      for (let j = i + 1; j < subset.length; j++) {
        const b = subset[j];
        if (b === undefined) {
          continue;
        }
        const d = manhattanPoints(a.pos, b.pos);
        if (d < minPairDist) {
          minPairDist = d;
        }
        sumPairDist += d;
      }
    }
  }

  const meetsTripleSep =
    enforceTripleSep && subset.length >= 2
      ? minPairDist >= COURTYARD_HEARTH_MIN_TRIPLE_SEPARATION
        ? 0
        : 1
      : 0;
  const minSpread = Math.min(minPairDist, minSpawnDist);

  return {
    inInitialFovCount,
    meetsTripleSep,
    specialRoomCount,
    junctionRoomCount,
    minSpread,
    minPairDist,
    sumPairDist,
    sumSpawnDist,
    geoHash,
  };
}

function isBetterCourtyardHearthSubset(
  candidate: CourtyardHearthSubsetScore,
  best: CourtyardHearthSubsetScore,
): boolean {
  if (candidate.inInitialFovCount !== best.inInitialFovCount) {
    return candidate.inInitialFovCount < best.inInitialFovCount;
  }
  if (candidate.meetsTripleSep !== best.meetsTripleSep) {
    return candidate.meetsTripleSep < best.meetsTripleSep;
  }
  if (candidate.specialRoomCount !== best.specialRoomCount) {
    return candidate.specialRoomCount < best.specialRoomCount;
  }
  if (candidate.junctionRoomCount !== best.junctionRoomCount) {
    return candidate.junctionRoomCount > best.junctionRoomCount;
  }
  if (candidate.minSpread !== best.minSpread) {
    return candidate.minSpread > best.minSpread;
  }
  if (candidate.minPairDist !== best.minPairDist) {
    return candidate.minPairDist > best.minPairDist;
  }
  if (candidate.sumPairDist !== best.sumPairDist) {
    return candidate.sumPairDist > best.sumPairDist;
  }
  if (candidate.sumSpawnDist !== best.sumSpawnDist) {
    return candidate.sumSpawnDist > best.sumSpawnDist;
  }
  return candidate.geoHash < best.geoHash;
}

function selectBestCourtyardHearthSubset(
  candidates: readonly CourtyardHearthRoomCandidate[],
  count: number,
): readonly CourtyardHearthRoomCandidate[] {
  const n = candidates.length;
  if (!Number.isInteger(count) || count <= 0 || n === 0) {
    return [];
  }
  if (n <= count) {
    return candidates.slice();
  }

  if (count === 1) {
    let bestCandidate: CourtyardHearthRoomCandidate | null = null;
    let bestScore: CourtyardHearthSubsetScore | null = null;
    for (let i = 0; i < n; i++) {
      const c = candidates[i];
      if (c === undefined) continue;
      const score = scoreCourtyardHearthSubset([c], false);
      if (bestScore === null || isBetterCourtyardHearthSubset(score, bestScore)) {
        bestScore = score;
        bestCandidate = c;
      }
    }
    return bestCandidate !== null ? [bestCandidate] : [];
  }

  const enforceTripleSep = count === COURTYARD_HEARTH_MAX_COUNT;

  if (
    n <= COURTYARD_HEARTH_EXACT_SUBSET_LIMIT &&
    (count === 2 || count === 3)
  ) {
    let bestSubset: readonly CourtyardHearthRoomCandidate[] | null = null;
    let bestScore: CourtyardHearthSubsetScore | null = null;

    if (count === 2) {
      for (let i = 0; i < n - 1; i++) {
        const a = candidates[i];
        if (a === undefined) continue;
        for (let j = i + 1; j < n; j++) {
          const b = candidates[j];
          if (b === undefined) continue;
          const pair: readonly CourtyardHearthRoomCandidate[] = [a, b];
          const score = scoreCourtyardHearthSubset(pair, enforceTripleSep);
          if (
            bestScore === null ||
            isBetterCourtyardHearthSubset(score, bestScore)
          ) {
            bestScore = score;
            bestSubset = pair;
          }
        }
      }
    } else {
      for (let i = 0; i < n - 2; i++) {
        const a = candidates[i];
        if (a === undefined) continue;
        for (let j = i + 1; j < n - 1; j++) {
          const b = candidates[j];
          if (b === undefined) continue;
          for (let k = j + 1; k < n; k++) {
            const c = candidates[k];
            if (c === undefined) continue;
            const triple: readonly CourtyardHearthRoomCandidate[] = [a, b, c];
            const score = scoreCourtyardHearthSubset(triple, enforceTripleSep);
            if (
              bestScore === null ||
              isBetterCourtyardHearthSubset(score, bestScore)
            ) {
              bestScore = score;
              bestSubset = triple;
            }
          }
        }
      }
    }

    return bestSubset ?? [];
  }

  // Deterministic farthest-point greedy fallback for oversized synthetic room arrays.
  const picked: CourtyardHearthRoomCandidate[] = [];
  const used = new Uint8Array(n);
  for (let step = 0; step < count; step++) {
    let bestIdx = -1;
    let bestScore: CourtyardHearthSubsetScore | null = null;
    for (let i = 0; i < n; i++) {
      if (used[i] === 1) continue;
      const c = candidates[i];
      if (c === undefined) continue;
      const trial = [...picked, c];
      const score = scoreCourtyardHearthSubset(trial, enforceTripleSep);
      if (bestScore === null || isBetterCourtyardHearthSubset(score, bestScore)) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) {
      break;
    }
    const chosen = candidates[bestIdx];
    if (chosen !== undefined) {
      used[bestIdx] = 1;
      picked.push(chosen);
    }
  }
  return picked;
}

/**
 * Deterministically creates 2 to 3 (or fewer when eligible rooms are scarce)
 * `'dim'` Courtyard Hearth nodes on Floor 1 (`standard_lantern`), or an empty
 * array on Floors 2–5 and invalid inputs.
 *
 * Strictly pure and zero-RNG:
 * - Selects distinct non-`spawn`, non-`stairs` rooms maximizing Turn-0 FOV
 *   avoidance, triple separation (`>= 7`), non-special junction rooms, and
 *   spatial spread away from spawn.
 * - Hard-rejects doorway/secret-entry tiles, 1-tile local bottlenecks, tiles
 *   overlapping POIs/traps/secret rooms/unresolved encounters, and tiles with
 *   `manhattan(tile, encPos) < 2` from any unresolved encounter.
 * - Strictly invariant to `floor.rooms` ordering and reads every `floor.*`
 *   property at most once.
 */
export function createCourtyardHearths(
  floor: DungeonFloor,
): readonly CourtyardHearthNode[] {
  const rawGrid = snapshotValidGrid(floor);
  if (rawGrid === null) {
    return [];
  }
  const floorIndexRead = tryReadProp(floor, 'floorIndex');
  if (
    !floorIndexRead.ok ||
    typeof floorIndexRead.value !== 'number' ||
    !Number.isInteger(floorIndexRead.value) ||
    floorIndexRead.value < 1
  ) {
    return [];
  }
  const profile = getFloorStructuralProfile(floorIndexRead.value);
  if (profile.ruleId !== 'standard_lantern') {
    return [];
  }

  const { width, height } = rawGrid;
  const total = width * height;

  const roomsSnap = snapshotSafeRoomsProp(floor);
  if (!roomsSnap.ok || !roomsSnap.hasArray || roomsSnap.rawLength === 0) {
    return [];
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok || playerPosSnap.point === null) {
    return [];
  }
  const playerIdx = playerPosSnap.point.y * width + playerPosSnap.point.x;
  const playerTile = readSafeTileAtIndex(rawGrid.rawTiles, playerIdx);
  if (isWallOrMissingTile(playerTile)) {
    return [];
  }
  const stairsPosSnap = snapshotOptionalPointProp(
    floor,
    'stairsPos',
    width,
    height,
  );
  if (!stairsPosSnap.ok) {
    return [];
  }
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  if (!visionRadiusRead.ok) {
    return [];
  }
  const shrinesSnap = snapshotSafePoiProp(floor, 'shrines', width, height);
  if (!shrinesSnap.ok) {
    return [];
  }
  const sanctuariesSnap = snapshotSafePoiProp(
    floor,
    'sanctuaries',
    width,
    height,
  );
  if (!sanctuariesSnap.ok) {
    return [];
  }
  const vaultsSnap = snapshotSafePoiProp(floor, 'vaults', width, height);
  if (!vaultsSnap.ok) {
    return [];
  }
  const altarsSnap = snapshotSafePoiProp(floor, 'altars', width, height);
  if (!altarsSnap.ok) {
    return [];
  }
  const eliteTrialsSnap = snapshotSafePoiProp(
    floor,
    'eliteTrials',
    width,
    height,
  );
  if (!eliteTrialsSnap.ok) {
    return [];
  }
  const trapsSnap = snapshotSafePoiProp(floor, 'traps', width, height);
  if (!trapsSnap.ok) {
    return [];
  }
  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return [];
  }
  const encountersSnap = snapshotOptionalArrayProp(floor, 'encounters');
  if (!encountersSnap.ok) {
    return [];
  }

  // Single-pass normalized TileKind[] snapshot (reusing playerIdx read) so runWalkableBfs,
  // initialVisible computeVisible, walkableCount, doorway/bottleneck checks, and room scans
  // read every floor.tiles[i] <= 1x.
  const grid = snapshotGridTiles(rawGrid, playerIdx, playerTile);
  const { tiles } = grid;

  const playerX = playerPosSnap.point.x;
  const playerY = playerPosSnap.point.y;
  const playerDist = runWalkableDistBfs(grid, playerY * width + playerX);
  const initialVisionRadius =
    typeof visionRadiusRead.value === 'number' &&
    Number.isFinite(visionRadiusRead.value) &&
    visionRadiusRead.value >= 1
      ? visionRadiusRead.value
      : profile.baseVisionRadius;
  const initialVisible = computeVisible(
    width,
    height,
    tiles,
    playerPosSnap.point,
    initialVisionRadius,
  );

  const sortedRooms = roomsSnap.rooms.slice().sort(compareRoomsDeterministic);

  let walkableCount = 0;
  let hasAnyCorridorTile = false;
  for (let i = 0; i < total; i++) {
    const t = tiles[i];
    if (t !== 'wall') {
      walkableCount += 1;
      if (t === 'corridor') {
        hasAnyCorridorTile = true;
      }
    }
  }

  let floorGeoHash = mixSteleHash(
    Math.imul(width + 1, 73856093) ^
      Math.imul(height + 1, 19349663) ^
      Math.imul(walkableCount + 1, 83492791) ^
      Math.imul(sortedRooms.length + 1, 2971215073),
  );
  for (const room of sortedRooms) {
    if (!isValidInBoundsRoom(room, width, height)) {
      continue;
    }
    floorGeoHash = mixSteleHash(
      floorGeoHash ^
        Math.imul(room.x + 1, 73856093) ^
        Math.imul(room.y + 1, 19349663) ^
        Math.imul(room.width + 1, 83492791) ^
        Math.imul(room.height + 1, 2654435761),
    );
  }

  let spawnRef: Point = { x: playerX, y: playerY };
  for (const room of sortedRooms) {
    if (
      room.kind === 'spawn' &&
      isValidInBoundsRoom(room, width, height) &&
      room.center !== null &&
      isPointInBounds(width, height, room.center)
    ) {
      spawnRef = { x: room.center.x + 0, y: room.center.y + 0 };
      break;
    }
  }

  const occupiedMask = new Uint8Array(total);
  const markOccupied = (pt: Point | null | undefined): void => {
    if (pt !== null && pt !== undefined && isPointInBounds(width, height, pt)) {
      occupiedMask[(pt.y + 0) * width + (pt.x + 0)] = 1;
    }
  };

  markOccupied(playerPosSnap.point);
  markOccupied(stairsPosSnap.point);

  for (const poiList of [
    shrinesSnap.items,
    sanctuariesSnap.items,
    vaultsSnap.items,
    altarsSnap.items,
    eliteTrialsSnap.items,
    trapsSnap.items,
  ]) {
    for (let i = 0; i < poiList.length; i++) {
      markOccupied(poiList[i]?.pos);
    }
  }

  let secretEntryMask: Uint8Array | null = null;
  for (let i = 0; i < secretRoomsSnap.items.length; i++) {
    const sr: SafeSecretRoomSnapshot | undefined = secretRoomsSnap.items[i];
    if (sr === undefined) {
      continue;
    }
    markOccupied(sr.pos);
    markOccupied(sr.crackedWallPos);
    if (sr.crackedWallPos !== null) {
      if (secretEntryMask === null) {
        secretEntryMask = new Uint8Array(total);
      }
      secretEntryMask[sr.crackedWallPos.y * width + sr.crackedWallPos.x] = 1;
    }
    for (let j = 0; j < sr.chamberTiles.length; j++) {
      markOccupied(sr.chamberTiles[j]);
    }
  }

  const unresolvedEncounterPositions: Point[] = [];
  if (encountersSnap.items !== null) {
    for (let i = 0; i < encountersSnap.items.length; i++) {
      const enc = encountersSnap.items[i];
      if (enc === undefined || enc === null || typeof enc !== 'object') {
        continue;
      }
      let isArr: boolean;
      try {
        isArr = Array.isArray(enc);
      } catch {
        return [];
      }
      if (isArr) {
        continue;
      }
      const resolvedRead = tryReadProp(enc, 'resolved');
      if (!resolvedRead.ok) {
        return [];
      }
      if (resolvedRead.value === true) {
        continue;
      }
      const posSnap = snapshotOptionalPointProp(enc, 'pos', width, height);
      if (!posSnap.ok) {
        return [];
      }
      if (posSnap.point === null) {
        continue;
      }
      const pt = posSnap.point;
      occupiedMask[pt.y * width + pt.x] = 1;
      unresolvedEncounterPositions.push(pt);
    }
  }

  const encounterAdjMask = buildEncounterAdjMask(
    width,
    height,
    unresolvedEncounterPositions,
  );
  const roomHasSpecialPoi = createRoomSpecialPoiMatcher(
    width,
    height,
    sortedRooms.length,
    [
      sanctuariesSnap.items,
      vaultsSnap.items,
      altarsSnap.items,
      eliteTrialsSnap.items,
    ],
  );
  const roomScanBudget = createRoomTileScanBudget(total);

  const roomCandidates: CourtyardHearthRoomCandidate[] = [];
  const allSeenRoomIds = new Set<number>();
  const duplicateRoomIds = new Set<number>();
  for (const room of sortedRooms) {
    if (!Number.isInteger(room.id)) {
      continue;
    }
    if (allSeenRoomIds.has(room.id)) {
      duplicateRoomIds.add(room.id);
    } else {
      allSeenRoomIds.add(room.id);
    }
  }
  const seenRoomIds = new Set<number>();
  const usedTileMask = new Uint8Array(total);

  for (const room of sortedRooms) {
    if (
      (room.kind !== 'normal' &&
        room.kind !== 'shrine' &&
        room.kind !== 'vault' &&
        room.kind !== 'altar' &&
        room.kind !== 'elite') ||
      !Number.isInteger(room.id) ||
      duplicateRoomIds.has(room.id) ||
      seenRoomIds.has(room.id) ||
      !isValidInBoundsRoom(room, width, height)
    ) {
      continue;
    }

    const roomArea = room.width * room.height;
    if (roomScanBudget.remaining < roomArea) {
      break;
    }
    roomScanBudget.remaining -= roomArea;

    const minX = room.x + 0;
    const maxX = minX + room.width - 1;
    const minY = room.y + 0;
    const maxY = minY + room.height - 1;
    const validCenter =
      room.center !== null && isPointInBounds(width, height, room.center)
        ? room.center
        : null;
    const targetX =
      validCenter !== null
        ? validCenter.x + 0
        : minX + Math.floor((maxX - minX) / 2);
    const targetY =
      validCenter !== null
        ? validCenter.y + 0
        : minY + Math.floor((maxY - minY) / 2);

    let doorwayCount = 0;
    let bestTileIdx = -1;
    let bestTileX = -1;
    let bestTileY = -1;
    let bestPerimeterRank = 99;
    let bestFovRank = 99;
    let bestCenterDist = Number.POSITIVE_INFINITY;
    let bestTileHash = 0xffffffff;

    for (let y = minY; y <= maxY; y++) {
      const rowOffset = y * width;
      const isInteriorY = y > minY && y < maxY;
      const dyTarget = Math.abs(y - targetY);
      for (let x = minX; x <= maxX; x++) {
        const idx = rowOffset + x;
        const tile = tiles[idx];
        const isInterior = isInteriorY && x > minX && x < maxX;
        const isPlainDoorway =
          tile !== 'wall' &&
          tile !== undefined &&
          !(isInterior && !hasAnyCorridorTile) &&
          isRoomDoorwayOrSecretEntryTile(
            grid,
            minX,
            maxX,
            minY,
            maxY,
            x,
            y,
            null,
          );
        if (isPlainDoorway) {
          doorwayCount += 1;
        }

        if (
          tile !== 'floor' ||
          isPlainDoorway ||
          occupiedMask[idx] === 1 ||
          usedTileMask[idx] === 1 ||
          (playerDist[idx] ?? -1) < 0
        ) {
          continue;
        }

        const perimeterRank = isInterior ? 0 : 1;
        const fovRank = initialVisible[idx] === true ? 1 : 0;
        const centerDist = Math.abs(x - targetX) + dyTarget;
        if (
          perimeterRank > bestPerimeterRank ||
          (perimeterRank === bestPerimeterRank &&
            (fovRank > bestFovRank ||
              (fovRank === bestFovRank && centerDist > bestCenterDist)))
        ) {
          continue;
        }

        if (
          (encounterAdjMask !== null && encounterAdjMask[idx] === 1) ||
          (secretEntryMask !== null &&
            isOrthogonallyAdjacentToMask(
              width,
              height,
              idx,
              secretEntryMask,
            )) ||
          isLocalWalkableBottleneck(grid, x, y)
        ) {
          continue;
        }

        const tileHash = mixSteleHash(
          floorGeoHash ^
            Math.imul(x + 1, 73856093) ^
            Math.imul(y + 1, 19349663),
        );

        if (
          perimeterRank < bestPerimeterRank ||
          (perimeterRank === bestPerimeterRank &&
            (fovRank < bestFovRank ||
              (fovRank === bestFovRank &&
                (centerDist < bestCenterDist ||
                  (centerDist === bestCenterDist && tileHash < bestTileHash)))))
        ) {
          bestPerimeterRank = perimeterRank;
          bestFovRank = fovRank;
          bestCenterDist = centerDist;
          bestTileHash = tileHash;
          bestTileIdx = idx;
          bestTileX = x;
          bestTileY = y;
        }
      }
    }

    if (bestTileIdx === -1) {
      continue;
    }

    seenRoomIds.add(room.id);
    usedTileMask[bestTileIdx] = 1;

    const isSpecialRoom =
      room.kind === 'vault' ||
      room.kind === 'altar' ||
      room.kind === 'elite' ||
      roomHasSpecialPoi(minX, maxX, minY, maxY);

    const pos: Point = { x: bestTileX + 0, y: bestTileY + 0 };
    roomCandidates.push({
      roomId: room.id + 0,
      pos,
      tileIdx: bestTileIdx,
      inInitialFov: bestFovRank === 1,
      isSpecialRoom,
      isJunctionRoom: doorwayCount >= 2,
      spawnDist: manhattanPoints(pos, spawnRef),
      geoHash: bestTileHash,
    });
  }

  if (roomCandidates.length === 0) {
    return [];
  }

  let selected: readonly CourtyardHearthRoomCandidate[];
  if (roomCandidates.length >= COURTYARD_HEARTH_MAX_COUNT) {
    const bestTriple = selectBestCourtyardHearthSubset(
      roomCandidates,
      COURTYARD_HEARTH_MAX_COUNT,
    );
    const tripleScore = scoreCourtyardHearthSubset(bestTriple, true);
    if (
      bestTriple.length === COURTYARD_HEARTH_MAX_COUNT &&
      tripleScore.minPairDist >= COURTYARD_HEARTH_MIN_TRIPLE_SEPARATION
    ) {
      selected = bestTriple;
    } else {
      selected = selectBestCourtyardHearthSubset(roomCandidates, 2);
    }
  } else {
    selected = selectBestCourtyardHearthSubset(
      roomCandidates,
      roomCandidates.length,
    );
  }

  const ordered = selected.slice().sort(
    (a, b) =>
      a.pos.y - b.pos.y || a.pos.x - b.pos.x || a.roomId - b.roomId,
  );

  return ordered.map((item, idx) => ({
    id: `courtyard_hearth_f${profile.floor}_${idx}`,
    pos: { x: item.pos.x + 0, y: item.pos.y + 0 },
    roomId: item.roomId,
    state: 'dim',
    turnsRemaining: 0,
    kindledRadius: COURTYARD_HEARTH_KINDLED_RADIUS,
    emberRadius: COURTYARD_HEARTH_EMBER_RADIUS,
  }));
}

/**
 * Returns the effective light radius of a Courtyard Hearth.
 * - `'dim'` -> `0`
 * - `'kindled'` with positive safe integer `turnsRemaining` -> `kindledRadius`
 * - `'kindled'` with expired/invalid `turnsRemaining <= 0` -> falls back to `emberRadius`
 * - `'embers'` -> `emberRadius`
 * Fails closed to `0` on invalid/throwing/revoked inputs, reading each property `<= 1x`.
 */
export function getCourtyardHearthLightRadius(
  hearth: CourtyardHearthNode,
): number {
  if (!isNonArrayObject(hearth)) {
    return 0;
  }
  const stateRead = tryReadProp(hearth, 'state');
  if (!stateRead.ok) {
    return 0;
  }
  if (stateRead.value === 'dim') {
    return 0;
  }
  if (stateRead.value === 'kindled') {
    const turnsRead = tryReadProp(hearth, 'turnsRemaining');
    if (!turnsRead.ok) {
      return 0;
    }
    const rawTurns = turnsRead.value;
    const activeKindled =
      typeof rawTurns === 'number' &&
      Number.isFinite(rawTurns) &&
      Math.floor(rawTurns) > 0 &&
      Number.isSafeInteger(Math.floor(rawTurns));
    if (activeKindled) {
      const kindledRead = tryReadProp(hearth, 'kindledRadius');
      return kindledRead.ok ? readPositiveSafeRadius(kindledRead.value) : 0;
    }
    const emberRead = tryReadProp(hearth, 'emberRadius');
    return emberRead.ok ? readPositiveSafeRadius(emberRead.value) : 0;
  }
  if (stateRead.value === 'embers') {
    const emberRead = tryReadProp(hearth, 'emberRadius');
    return emberRead.ok ? readPositiveSafeRadius(emberRead.value) : 0;
  }
  return 0;
}

type SafeActiveHearthVisResult =
  | {
      readonly ok: true;
      readonly snapshot: SafeCourtyardHearthVisibilitySnapshot | null;
    }
  | { readonly ok: false };

function snapshotActiveHearthForVisibility(
  hearth: unknown,
  width: number,
  height: number,
  preReadState?: SafeReadResult,
): SafeActiveHearthVisResult {
  if (hearth === null || hearth === undefined || typeof hearth !== 'object') {
    return { ok: true, snapshot: null };
  }
  let isArr: boolean;
  try {
    isArr = Array.isArray(hearth);
  } catch {
    return { ok: false };
  }
  if (isArr) {
    return { ok: true, snapshot: null };
  }
  const stateRead = preReadState ?? tryReadProp(hearth, 'state');
  if (!stateRead.ok) {
    return { ok: false };
  }
  let radius = 0;
  if (stateRead.value === 'kindled') {
    const turnsRead = tryReadProp(hearth, 'turnsRemaining');
    if (!turnsRead.ok) {
      return { ok: false };
    }
    const rawTurns = turnsRead.value;
    const activeKindled =
      typeof rawTurns === 'number' &&
      Number.isFinite(rawTurns) &&
      Math.floor(rawTurns) > 0 &&
      Number.isSafeInteger(Math.floor(rawTurns));
    if (activeKindled) {
      const kindledRead = tryReadProp(hearth, 'kindledRadius');
      if (!kindledRead.ok) {
        return { ok: false };
      }
      radius = readPositiveSafeRadius(kindledRead.value);
    } else {
      const emberRead = tryReadProp(hearth, 'emberRadius');
      if (!emberRead.ok) {
        return { ok: false };
      }
      radius = readPositiveSafeRadius(emberRead.value);
    }
  } else if (stateRead.value === 'embers') {
    const emberRead = tryReadProp(hearth, 'emberRadius');
    if (!emberRead.ok) {
      return { ok: false };
    }
    radius = readPositiveSafeRadius(emberRead.value);
  } else {
    return { ok: true, snapshot: null };
  }
  const posSnap = snapshotOptionalPointProp(hearth, 'pos', width, height);
  if (!posSnap.ok) {
    return { ok: false };
  }
  if (radius <= 0 || posSnap.point === null) {
    return { ok: true, snapshot: null };
  }
  return { ok: true, snapshot: { pos: posSnap.point, radius } };
}

function computeCourtyardHearthVisibilityFromSnapshots(
  floor: DungeonFloor,
  grid: ValidGridSnapshot,
  unrevealedSecretMask: Uint8Array | null,
  playerPos: Point | null,
  visionRadius: number,
  hearths: readonly SafeCourtyardHearthVisibilitySnapshot[] | null,
  prevVisMask: SafeVisibilityMaskSnapshot,
  prevExpMask: SafeVisibilityMaskSnapshot,
): CourtyardVisibilityDiff {
  const { width, height } = grid;
  const total = width * height;
  let snapGrid: ValidGridSnapshot | null = grid.tilesSnapshotted ? grid : null;
  const getSnapGrid = (): ValidGridSnapshot => {
    if (snapGrid === null) {
      snapGrid = snapshotGridTiles(grid);
    }
    return snapGrid;
  };

  let mergedLit: Uint8Array | null = null;
  if (playerPos !== null) {
    mergedLit = new Uint8Array(total);
    accumulateLocalVisibleIntoMask(
      width,
      height,
      getSnapGrid().tiles,
      playerPos,
      visionRadius,
      mergedLit,
      unrevealedSecretMask,
    );
  }

  if (hearths !== null && hearths.length > 0) {
    for (let hi = 0; hi < hearths.length; hi++) {
      const hearth: SafeCourtyardHearthVisibilitySnapshot | undefined =
        hearths[hi];
      if (hearth === undefined || hearth.radius <= 0) {
        continue;
      }
      const pos: Point = hearth.pos;
      const hx: number = pos.x;
      const hy: number = pos.y;
      const effectiveGrid = getSnapGrid();
      if (!isWalkableAt(floor, hx, hy, effectiveGrid)) {
        continue;
      }
      const hIdx = hy * width + hx;
      if (unrevealedSecretMask !== null && unrevealedSecretMask[hIdx] === 1) {
        continue;
      }
      const effRadius = Math.min(
        Math.floor(hearth.radius),
        MAX_THEME_LIGHT_RADIUS,
      );
      if (effRadius <= 0) {
        continue;
      }
      if (mergedLit === null) {
        mergedLit = new Uint8Array(total);
      }
      if (hearth.precomputedMask !== undefined) {
        const mask = hearth.precomputedMask;
        const minX = Math.max(0, hx - effRadius);
        const maxX = Math.min(width - 1, hx + effRadius);
        const minY = Math.max(0, hy - effRadius);
        const maxY = Math.min(height - 1, hy + effRadius);
        for (let y = minY; y <= maxY; y++) {
          const rowOff = y * width;
          for (let x = minX; x <= maxX; x++) {
            const idx = rowOff + x;
            if (
              mask[idx] === 1 &&
              (unrevealedSecretMask === null || unrevealedSecretMask[idx] !== 1)
            ) {
              mergedLit[idx] = 1;
            }
          }
        }
      } else {
        accumulateLocalVisibleIntoMask(
          width,
          height,
          effectiveGrid.tiles,
          { x: hx, y: hy },
          effRadius,
          mergedLit,
          unrevealedSecretMask,
        );
      }
    }
  }

  const prevVisCodes = prevVisMask.codes;
  const prevExpCodes = prevExpMask.codes;
  let changed = !prevVisMask.exactDense || !prevExpMask.exactDense;
  if (!changed && prevVisCodes !== null && prevExpCodes !== null) {
    for (let i = 0; i < total; i++) {
      const maskedSecret =
        unrevealedSecretMask !== null && unrevealedSecretMask[i] === 1;
      const nextVis = maskedSecret
        ? false
        : mergedLit !== null && mergedLit[i] === 1;
      const prevVisCode = prevVisCodes[i] ?? 2;
      const prevExpCode = prevExpCodes[i] ?? 2;
      const nextExp = prevExpCode === 1 || nextVis;
      if (
        prevVisCode !== (nextVis ? 1 : 0) ||
        prevExpCode !== (nextExp ? 1 : 0)
      ) {
        changed = true;
        break;
      }
    }
  }

  if (!changed) {
    return {
      changed: false,
      nextVisible: [],
      nextExplored: [],
      newlyRevealedTiles: 0,
    };
  }

  const nextVisible = new Array<boolean>(total);
  const nextExplored = new Array<boolean>(total);
  let newlyRevealedTiles = 0;
  for (let i = 0; i < total; i++) {
    const maskedSecret =
      unrevealedSecretMask !== null && unrevealedSecretMask[i] === 1;
    const vis = maskedSecret
      ? false
      : mergedLit !== null && mergedLit[i] === 1;
    const wasExplored = prevExpCodes !== null && prevExpCodes[i] === 1;
    const exp = wasExplored || vis;
    nextVisible[i] = vis;
    nextExplored[i] = exp;
    if (!wasExplored && exp) {
      newlyRevealedTiles += 1;
    }
  }

  return { changed: true, nextVisible, nextExplored, newlyRevealedTiles };
}

/**
 * Purely recomputes clean player shadowcast FOV unioned with all active
 * Courtyard Hearths (`'kindled'` at `kindledRadius`, expired `'kindled'` and
 * `'embers'` at `emberRadius`), masking out unrevealed `secretRooms` interior
 * chamber tiles while preserving main-side `crackedWallPos`.
 *
 * Returns `floor` unchanged (by reference) when `visible` and `explored`
 * already match element-by-element.
 */
export function applyCourtyardHearthVisibility(
  floor: DungeonFloor,
  hearths: readonly CourtyardHearthNode[],
): DungeonFloor {
  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return floor;
  }
  const { width, height, tiles } = grid;
  const total = width * height;

  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return floor;
  }
  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return floor;
  }
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  if (!visionRadiusRead.ok) {
    return floor;
  }
  const prevVisSnap = snapshotVisibilityMaskProp(floor, 'visible', total, false);
  if (!prevVisSnap.ok) {
    return floor;
  }
  const prevExpSnap = snapshotVisibilityMaskProp(
    floor,
    'explored',
    total,
    false,
  );
  if (!prevExpSnap.ok) {
    return floor;
  }

  const hearthsArrSnap = snapshotOptionalArrayValue(
    hearths,
    COURTYARD_HEARTH_MAX_COUNT,
  );
  if (!hearthsArrSnap.ok) {
    return floor;
  }
  let hearthsVisList: SafeCourtyardHearthVisibilitySnapshot[] | null = null;
  if (hearthsArrSnap.items !== null) {
    hearthsVisList = [];
    for (let i = 0; i < hearthsArrSnap.items.length; i++) {
      const snapRes = snapshotActiveHearthForVisibility(
        hearthsArrSnap.items[i],
        width,
        height,
      );
      if (!snapRes.ok) {
        return floor;
      }
      if (snapRes.snapshot !== null) {
        hearthsVisList.push(snapRes.snapshot);
      }
    }
  }

  const unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
    secretRoomsSnap.items,
    width,
    height,
  );
  const visionRadius =
    typeof visionRadiusRead.value === 'number' ? visionRadiusRead.value : 0;

  const diff = computeCourtyardHearthVisibilityFromSnapshots(
    floor,
    grid,
    unrevealedSecretMask,
    playerPosSnap.point,
    visionRadius,
    hearthsVisList,
    prevVisSnap.mask,
    prevExpSnap.mask,
  );
  if (!diff.changed) {
    return floor;
  }

  const cloned = cloneFloorSafe(
    floor,
    {
      visible: diff.nextVisible,
      explored: diff.nextExplored,
    },
    {
      width,
      height,
      tiles,
      secretRooms: secretRoomsSnap.raw,
      playerPos: playerPosSnap.raw,
      visionRadius: visionRadiusRead.value,
    },
  );
  return cloned ?? floor;
}

/**
 * Purely kindles a `'dim'` Courtyard Hearth at `targetPos` ("一火传薪"
 * Single-Peak Relay):
 * - Transitions the matching `'dim'` hearth to `'kindled'` (`turnsRemaining = 8`,
 *   radius 5, zero encounter aggro pull).
 * - Atomically banks any earlier `'kindled'` sibling hearth into `'embers'`
 *   (`turnsRemaining = 0`, permanent radius 2, recording `bankedId`).
 * - Stepping onto `'kindled'` or `'embers'`, OOB/wall tiles, or unrevealed
 *   secret chamber tiles fails closed as an idempotent no-op.
 * - Single-pass sibling snapshot guarantees every property on `floor`, each
 *   hearth, and `targetPos` is read `<= 1x`.
 */
export function kindleCourtyardHearth(
  floor: DungeonFloor,
  hearths: readonly CourtyardHearthNode[],
  targetPos: Point,
): KindleCourtyardHearthResult {
  const safeHearths = safeIsArray(hearths) ? hearths : [];
  const failClosed = (): KindleCourtyardHearthResult => ({
    floor,
    hearths: safeHearths,
    newlyRevealedTiles: 0,
    revealedCrackedWallIds: [],
  });

  const grid = snapshotValidGrid(floor);
  if (grid === null) {
    return failClosed();
  }
  const hearthsArrSnap = snapshotOptionalArrayValue(
    hearths,
    COURTYARD_HEARTH_MAX_COUNT,
  );
  if (!hearthsArrSnap.ok || hearthsArrSnap.items === null) {
    return failClosed();
  }

  const { width, height, rawTiles } = grid;
  const total = width * height;
  const targetPosSnap = snapshotOptionalPoint(width, height, targetPos);
  if (!targetPosSnap.ok || targetPosSnap.point === null) {
    return failClosed();
  }
  const tx = targetPosSnap.point.x;
  const ty = targetPosSnap.point.y;
  const targetIdx = ty * width + tx;
  let targetTileRead = false;
  let targetTile: TileKind = 'wall';
  const isTargetTileWalkable = (): boolean => {
    if (!targetTileRead) {
      targetTileRead = true;
      targetTile = readSafeTileAtIndex(rawTiles, targetIdx);
    }
    return !isWallOrMissingTile(targetTile);
  };

  const secretRoomsSnap = snapshotSafeSecretRoomsProp(floor, width, height);
  if (!secretRoomsSnap.ok) {
    return failClosed();
  }
  const unrevealedSecretMask = buildUnrevealedSecretChamberMaskFromSnapshots(
    secretRoomsSnap.items,
    width,
    height,
  );

  let matchedIdx = -1;
  let kindledHearth: CourtyardHearthNode | null = null;
  let kindledPos: Point | null = null;
  let kindledEffectiveRadius = 0;
  const otherHearthVisSnapshots: SafeCourtyardHearthVisibilitySnapshot[] = [];
  const kindledSiblings: KindledSiblingSnapshot[] = [];

  // Single-pass scan over hearths: every sibling's properties are read at most
  // once, capturing 'embers' siblings for visibility, 'kindled' siblings for
  // atomic banking, and locating the first matching valid 'dim' target.
  for (let i = 0; i < hearthsArrSnap.items.length; i++) {
    const h = hearthsArrSnap.items[i];
    if (h === undefined || h === null || typeof h !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(h);
    } catch {
      return failClosed();
    }
    if (isArr) {
      continue;
    }
    const stateRead = tryReadProp(h, 'state');
    if (!stateRead.ok) {
      return failClosed();
    }
    if (stateRead.value === 'embers') {
      const emberRes = snapshotActiveHearthForVisibility(
        h,
        width,
        height,
        stateRead,
      );
      if (!emberRes.ok) {
        return failClosed();
      }
      if (emberRes.snapshot !== null) {
        otherHearthVisSnapshots.push(emberRes.snapshot);
      }
      continue;
    }
    if (stateRead.value === 'kindled') {
      const idRead = tryReadProp(h, 'id');
      const posSnap = snapshotOptionalPointProp(h, 'pos', width, height);
      const roomIdRead = tryReadProp(h, 'roomId');
      const turnsRead = tryReadProp(h, 'turnsRemaining');
      const kRadRead = tryReadProp(h, 'kindledRadius');
      const eRadRead = tryReadProp(h, 'emberRadius');
      if (
        !idRead.ok ||
        !posSnap.ok ||
        !roomIdRead.ok ||
        !turnsRead.ok ||
        !kRadRead.ok ||
        !eRadRead.ok
      ) {
        kindledSiblings.push({
          ok: false,
          index: i,
          raw: h,
          id: undefined,
          rawPos: undefined,
          pos: null,
          roomId: undefined,
          kindledRadius: undefined,
          emberRadius: undefined,
          effectiveEmberRadius: 0,
        });
      } else {
        kindledSiblings.push({
          ok: true,
          index: i,
          raw: h,
          id: idRead.value,
          rawPos: posSnap.raw,
          pos: posSnap.point,
          roomId: roomIdRead.value,
          kindledRadius: kRadRead.value,
          emberRadius: eRadRead.value,
          effectiveEmberRadius: readPositiveSafeRadius(eRadRead.value),
        });
      }
      continue;
    }
    if (stateRead.value !== 'dim') {
      continue;
    }

    const posSnap = snapshotOptionalPointProp(h, 'pos', width, height);
    if (!posSnap.ok) {
      return failClosed();
    }
    if (posSnap.point === null) {
      continue;
    }
    const hPos = posSnap.point;
    if (
      hPos.x !== tx ||
      hPos.y !== ty ||
      !isTargetTileWalkable()
    ) {
      continue;
    }
    const hIdx = hPos.y * width + hPos.x;
    if (unrevealedSecretMask !== null && unrevealedSecretMask[hIdx] === 1) {
      continue;
    }

    // Validate all target properties strictly <= 1x for every 'dim' candidate
    // at targetPos (whether before or after matchedIdx, and before skipping
    // malformed id/radii) so throwing getters fail closed independent of order
    // while non-target-pos siblings still skip reading non-pos properties.
    const idRead = tryReadProp(h, 'id');
    const kindledRadiusRead = tryReadProp(h, 'kindledRadius');
    const emberRadiusRead = tryReadProp(h, 'emberRadius');
    const roomIdRead = tryReadProp(h, 'roomId');
    const turnsRead = tryReadProp(h, 'turnsRemaining');
    if (
      !idRead.ok ||
      !kindledRadiusRead.ok ||
      !emberRadiusRead.ok ||
      !roomIdRead.ok ||
      !turnsRead.ok
    ) {
      return failClosed();
    }
    const effKindled = readPositiveSafeRadius(kindledRadiusRead.value);
    const effEmber = readPositiveSafeRadius(emberRadiusRead.value);
    if (
      matchedIdx !== -1 ||
      typeof idRead.value !== 'string' ||
      idRead.value.length === 0 ||
      effEmber < 1 ||
      effKindled <= effEmber
    ) {
      // Mirror cloneObjectSafe's own-enumerable property enumeration on every
      // same-pos 'dim' candidate (whether malformed or trailing matchedIdx) so
      // extra throwing getters / hostile ownKeys/descriptor Proxy traps fail
      // closed independent of array order, while preserving <= 1x reads on all
      // known fields and 0x non-pos reads on other-pos siblings.
      if (
        !validateExtraOwnEnumerablePropsSafe(h, COURTYARD_HEARTH_PRESNAP_KEYS)
      ) {
        return failClosed();
      }
      continue;
    }

    const clonedHearth = cloneObjectSafe<CourtyardHearthNode>(h, {
      id: idRead.value,
      pos: { x: hPos.x, y: hPos.y },
      roomId: roomIdRead.value,
      state: 'kindled',
      turnsRemaining: COURTYARD_HEARTH_KINDLED_TURNS,
      kindledRadius: kindledRadiusRead.value,
      emberRadius: emberRadiusRead.value,
    });
    if (clonedHearth === null) {
      return failClosed();
    }

    matchedIdx = i;
    kindledHearth = clonedHearth;
    kindledPos = { x: hPos.x, y: hPos.y };
    kindledEffectiveRadius = effKindled;
  }

  if (matchedIdx === -1 || kindledHearth === null || kindledPos === null) {
    return failClosed();
  }

  const nextHearths =
    hearthsArrSnap.items.slice() as unknown as CourtyardHearthNode[];
  nextHearths[matchedIdx] = kindledHearth;

  let bankedId: string | undefined;
  for (let i = 0; i < kindledSiblings.length; i++) {
    const ks = kindledSiblings[i];
    if (ks === undefined) {
      continue;
    }
    if (!ks.ok) {
      return failClosed();
    }
    const bankOverrides: Record<string, unknown> = {
      state: 'embers',
      turnsRemaining: 0,
    };
    const bankPresnap: Record<string, unknown> = {
      id: ks.id,
      roomId: ks.roomId,
      kindledRadius: ks.kindledRadius,
      emberRadius: ks.emberRadius,
    };
    if (ks.pos !== null) {
      bankOverrides['pos'] = { x: ks.pos.x, y: ks.pos.y };
    } else {
      bankPresnap['pos'] = ks.rawPos;
    }
    const bankedHearth = cloneObjectSafe<CourtyardHearthNode>(
      ks.raw,
      bankOverrides,
      bankPresnap,
    );
    if (bankedHearth === null) {
      return failClosed();
    }
    nextHearths[ks.index] = bankedHearth;
    if (bankedId === undefined && typeof ks.id === 'string' && ks.id.length > 0) {
      bankedId = ks.id;
    }
    if (ks.pos !== null && ks.effectiveEmberRadius > 0) {
      otherHearthVisSnapshots.push({
        pos: ks.pos,
        radius: ks.effectiveEmberRadius,
      });
    }
  }

  const playerPosSnap = snapshotOptionalPointProp(
    floor,
    'playerPos',
    width,
    height,
  );
  if (!playerPosSnap.ok) {
    return failClosed();
  }
  const visionRadiusRead = tryReadProp(floor, 'visionRadius');
  if (!visionRadiusRead.ok) {
    return failClosed();
  }
  const prevVisSnap = snapshotVisibilityMaskProp(floor, 'visible', total, false);
  if (!prevVisSnap.ok) {
    return failClosed();
  }
  const prevExpSnap = snapshotVisibilityMaskProp(
    floor,
    'explored',
    total,
    false,
  );
  if (!prevExpSnap.ok) {
    return failClosed();
  }

  const snapGrid = snapshotGridTiles(
    grid,
    targetTileRead ? targetIdx : -1,
    targetTileRead ? targetTile : undefined,
  );

  const clampedKindledRadius = Math.min(
    kindledEffectiveRadius,
    MAX_THEME_LIGHT_RADIUS,
  );
  const kindledLitMask = new Uint8Array(total);
  accumulateLocalVisibleIntoMask(
    width,
    height,
    snapGrid.tiles,
    kindledPos,
    clampedKindledRadius,
    kindledLitMask,
    unrevealedSecretMask,
  );

  const revealedCrackedWallSet = new Set<string>();
  for (let i = 0; i < secretRoomsSnap.items.length; i++) {
    const sr: SafeSecretRoomSnapshot | undefined = secretRoomsSnap.items[i];
    if (
      sr === undefined ||
      sr.revealed !== false ||
      typeof sr.id !== 'string' ||
      sr.id.length === 0 ||
      sr.crackedWallPos === null
    ) {
      continue;
    }
    const cwIdx = sr.crackedWallPos.y * width + sr.crackedWallPos.x;
    if (
      (unrevealedSecretMask === null || unrevealedSecretMask[cwIdx] !== 1) &&
      kindledLitMask[cwIdx] === 1
    ) {
      revealedCrackedWallSet.add(sr.id);
    }
  }
  const revealedCrackedWallIds = Array.from(revealedCrackedWallSet).sort(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  );

  otherHearthVisSnapshots.push({
    pos: kindledPos,
    radius: clampedKindledRadius,
    precomputedMask: kindledLitMask,
  });

  const visionRadius =
    typeof visionRadiusRead.value === 'number' ? visionRadiusRead.value : 0;
  const visDiff = computeCourtyardHearthVisibilityFromSnapshots(
    floor,
    snapGrid,
    unrevealedSecretMask,
    playerPosSnap.point,
    visionRadius,
    otherHearthVisSnapshots,
    prevVisSnap.mask,
    prevExpSnap.mask,
  );

  let nextFloor = floor;
  if (visDiff.changed) {
    const clonedFloor = cloneFloorSafe(
      floor,
      {
        visible: visDiff.nextVisible,
        explored: visDiff.nextExplored,
      },
      {
        width,
        height,
        tiles: rawTiles,
        secretRooms: secretRoomsSnap.raw,
        playerPos: playerPosSnap.raw,
        visionRadius: visionRadiusRead.value,
      },
    );
    if (clonedFloor === null) {
      return failClosed();
    }
    nextFloor = clonedFloor;
  }

  return {
    floor: nextFloor,
    hearths: nextHearths,
    kindledId: kindledHearth.id,
    ...(bankedId !== undefined ? { bankedId } : {}),
    newlyRevealedTiles: visDiff.newlyRevealedTiles,
    revealedCrackedWallIds,
  };
}

/**
 * Purely advances all Courtyard Hearths by 1 turn:
 * - Decrements `turnsRemaining` by `1` on every `'kindled'` hearth.
 * - Transitions any `'kindled'` hearth whose remaining turns reach `<= 0` to
 *   permanent `'embers'` (`turnsRemaining: 0`).
 * - Leaves `'dim'` and `'embers'` hearths untouched and returns the input array
 *   unchanged (by reference) when no hearth is `'kindled'`.
 */
export function advanceCourtyardHearths(
  hearths: readonly CourtyardHearthNode[],
): readonly CourtyardHearthNode[] {
  if (!safeIsArray(hearths)) {
    return [];
  }
  const arrSnap = snapshotOptionalArrayValue(
    hearths,
    COURTYARD_HEARTH_MAX_COUNT,
  );
  if (!arrSnap.ok || arrSnap.items === null) {
    return [];
  }

  const items = arrSnap.items;
  let next: CourtyardHearthNode[] | null = null;

  for (let i = 0; i < items.length; i++) {
    const h = items[i];
    if (h === undefined || h === null || typeof h !== 'object') {
      continue;
    }
    let isArr: boolean;
    try {
      isArr = Array.isArray(h);
    } catch {
      return hearths;
    }
    if (isArr) {
      continue;
    }

    const stateRead = tryReadProp(h, 'state');
    if (!stateRead.ok) {
      return hearths;
    }
    if (stateRead.value !== 'kindled') {
      continue;
    }

    const turnsRead = tryReadProp(h, 'turnsRemaining');
    if (!turnsRead.ok) {
      return hearths;
    }
    const rawTurns = turnsRead.value;
    const floored =
      typeof rawTurns === 'number' && Number.isFinite(rawTurns)
        ? Math.floor(rawTurns)
        : 0;
    const current = Number.isSafeInteger(floored) ? floored : 0;
    const nextRemaining = current - 1;

    const cloned = cloneObjectSafe<CourtyardHearthNode>(
      h,
      nextRemaining <= 0
        ? { state: 'embers', turnsRemaining: 0 }
        : { state: 'kindled', turnsRemaining: nextRemaining },
    );
    if (cloned === null) {
      return hearths;
    }
    if (next === null) {
      next = items.slice() as unknown as CourtyardHearthNode[];
    }
    next[i] = cloned;
  }

  return next ?? hearths;
}
