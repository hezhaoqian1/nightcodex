/**
 * Coordinate conventions, layout bands, sprite metrics, and presentation-only
 * deterministic visual hashing for Nightcodex (夜谱).
 *
 * Coordinate system:
 * - Viewport canvas uses top-left origin (0, 0), +X right, +Y down.
 * - Canonical resolution: 1280 x 720 (16:9).
 * - Creature sprite local space: centered at (0, 0), normalized unit box [-1, +1]
 *   scaled by `radius = size * 0.44` so silhouettes preserve clean padding at 32px, 64px, and 128px.
 * - Dungeon tile local space: top-left (0, 0) to (TILE_SIZE, TILE_SIZE), default TILE_SIZE = 48px.
 */

export const VIEWPORT = Object.freeze({
  width: 1280,
  height: 720,
  minFontPx: 12,
  safePadding: 16,
} as const);

export const HUD_BANDS = Object.freeze({
  topBarHeight: 48,
  bottomDockHeight: 112,
  minimapSize: 164,
  partySlotWidth: 168,
  partySlotHeight: 92,
  relicSlotSize: 44,
  /** Unobstructed central stage rectangle inside 1280x720. */
  stageRect: Object.freeze({
    x: 16,
    y: 60,
    width: 1248,
    height: 536,
  } as const),
} as const);

export const TILE_METRICS = Object.freeze({
  size: 48,
  bevelHeight: 6,
  mortarWidth: 1.5,
  lanternRadiusTiles: 3.4,
} as const);

export const SPRITE_SIZES = Object.freeze({
  icon: 32,
  card: 64,
  portrait: 128,
  emblemSmall: 16,
  emblemMedium: 24,
  emblemLarge: 32,
} as const);

export const SPRITE_NORMALIZED = Object.freeze({
  /** Margin factor so 32px strokes never clip against texture bounds. */
  radiusFactor: 0.44,
  /** Visual ground contact shadow baseline in normalized [-1, 1] Y coordinates. */
  groundY: 0.84,
  /** Vertical focal center of the core ink-and-jade hull. */
  bodyCenterY: 0.04,
  /** Maximum floating rune excursion in normalized units (kept compact for 32px legibility). */
  runeOrbitRadius: 0.86,
} as const);

export type FogState = 'hidden' | 'explored' | 'visible';
export type RoomMarker =
  | 'none'
  | 'entrance'
  | 'encounter'
  | 'relic'
  | 'sanctuary'
  | 'exit'
  | 'boss'
  | 'vault'
  | 'trap'
  | 'altar'
  | 'elite'
  | 'secret';

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

/**
 * Canonical 1280x720 battle stage anchors tuned to clear the permanent top bar,
 * top-right minimap (including at 1024x640 compact breakpoint), and bottom
 * binding/party dock with zero overlap.
 */
const ALLY_BACK_SLOTS: readonly [Point2D, Point2D] = Object.freeze([
  Object.freeze({ x: 196, y: 222 }),
  Object.freeze({ x: 256, y: 318 }),
] as const);

const FOE_BACK_SLOTS: readonly [Point2D, Point2D] = Object.freeze([
  Object.freeze({ x: 966, y: 334 }),
  Object.freeze({ x: 1156, y: 334 }),
] as const);

export const BATTLE_STAGE_SLOTS: Readonly<{
  allyFront: Point2D;
  allyBack: Point2D;
  allyBackSlots: readonly [Point2D, Point2D];
  foeFront: Point2D;
  foeBack: Point2D;
  foeBackSlots: readonly [Point2D, Point2D];
}> = Object.freeze({
  allyFront: Object.freeze({ x: 430, y: 312 }),
  allyBack: ALLY_BACK_SLOTS[0],
  allyBackSlots: ALLY_BACK_SLOTS,
  foeFront: Object.freeze({ x: 780, y: 312 }),
  foeBack: FOE_BACK_SLOTS[0],
  foeBackSlots: FOE_BACK_SLOTS,
});

/**
 * Invariant screen-space anchors for the four core combat readability pillars
 * (turn order rail, fixed foe status/intent plate, callout origin offset, and swap trajectory origin).
 * Every battle renders these four elements in the exact same coordinates so players never hunt.
 */
export const BATTLE_FIXED_ANCHORS = Object.freeze({
  turnOrderRail: Object.freeze({ x: 640, y: 68 } as const),
  foePrimaryPlate: Object.freeze({ cx: 780, y: 104, width: 268, height: 90 } as const),
  calloutOffsetY: -52,
  swapLanding: Object.freeze({ x: 430, y: 312 } as const),
} as const);

/**
 * Pure presentation-only FNV-1a 32-bit hash for deterministic visual motifs
 * (flagstone cracks, moss flecks, species geometric variations).
 * NEVER used for simulation or gameplay RNG.
 */
export function hashVisualSeed(input: string): number {
  const safeInput =
    typeof input === 'string'
      ? input
      : typeof input === 'number' || typeof input === 'boolean' || typeof input === 'bigint'
        ? String(input)
        : '';
  let hash = 0x811c9dc5;
  for (let i = 0; i < safeInput.length; i++) {
    hash ^= safeInput.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Pure presentation-only Mulberry32 generator returning numbers in [0, 1).
 * Strictly for deterministic visual details (texture grain, stone cracks, species facets).
 */
export function createVisualRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
