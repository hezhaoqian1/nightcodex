/**
 * Procedural Canvas2D floor-themed battle-stage atmosphere renderer for Nightcodex (夜谱).
 *
 * Enriches the dueling dais with unmistakable architectural identity and subtle ambient rim
 * depth for each dungeon floor (`1F` through `5F`) while preserving razor-sharp contrast
 * for foreground creature silhouettes, HP bars, shields, status auras, and HUD controls.
 *
 * Design & engineering redlines:
 * - 100% pure Canvas2D procedural geometry (zero external assets, zero gameplay logic).
 * - Strictly backed by `FLOOR_THEMES` and `PALETTE` tokens (zero pure black or pure white hex).
 * - Every fill, gradient stop, and stroke keeps Alpha-Over composited background relative
 *   luminance strictly bounded (`L <= 0.045`) across Normal and Machado (2009) P/D/T CVD.
 * - All `withAlpha(...)` color strings are precomputed once at module init after Tier-1
 *   `registerAlphaTableHexes` registration (zero runtime `withAlpha()` or cache churn).
 * - Zero canvas shadow blur, zero non-deterministic RNG, zero per-frame array/object allocations.
 * - Deterministic static geometry when `reducedMotion` or `reducedStimulus` is enabled.
 * - Full Canvas2D entry-point primitive guard, finite-number parameter validation,
 *   balanced `ctx.save()` / `ctx.restore()`, and graceful `createRadialGradient` fallback.
 */

import {
  FLOOR_THEMES,
  getFloorTheme,
  resolveFloorNumber,
  type FloorNumber,
  type FloorSurfaceMotif,
  type FloorThemeId,
} from './floorThemes';
import { PALETTE, registerAlphaTableHexes, withAlpha } from './palette';

export interface FloorBattleAtmospherePalette {
  readonly floor: FloorNumber;
  readonly themeId: FloorThemeId;
  readonly motif: FloorSurfaceMotif;
  /** Center radial ambient wash fill (low-luminance floor tone). */
  readonly ambientInnerFill: string;
  /** Mid-radius radial ambient wash fill (subtle floor material hue). */
  readonly ambientMidFill: string;
  /** Transparent radial outer stop matching the floor's base hex at alpha 0. */
  readonly ambientEdgeClear: string;
  /** Solid fallback wash used when `createRadialGradient` is unavailable or throws. */
  readonly ambientFallbackFill: string;
  /** Primary carved stone seam or structural architectural stroke. */
  readonly primaryStroke: string;
  /** Secondary finer architectural trim or hairline border stroke. */
  readonly secondaryStroke: string;
  /** Recessed stone trough, tablet interior, or inlay backing fill. */
  readonly inlayFill: string;
  /** Floor-specific material accent stroke (lantern, jade vein, bronze axial, caustic, harmonic). */
  readonly accentStroke: string;
  /** Subtle ambient floor-edge rim stroke (gently modulated only when calm modes are off). */
  readonly ambientRimStroke: string;
  /** Micro finial / nodal glint fill (lantern flecks, seal pins, nodal ticks). */
  readonly accentGlintFill: string;
  /** Boss ceremonial outer aura rim stroke (drawn only when `isBoss: true`). */
  readonly bossOuterRim: string;
  /** Boss ceremonial companion ring & corner bracket stroke (drawn only when `isBoss: true`). */
  readonly bossInnerAccent: string;
  /** Boss ceremonial cardinal finial diamond fill (drawn only when `isBoss: true`). */
  readonly bossFinialFill: string;
}

export interface BattleStageAtmosphereParams {
  readonly floor: number;
  readonly width: number;
  readonly height: number;
  readonly daisCx: number;
  readonly daisCy: number;
  readonly outerRx: number;
  readonly outerRy: number;
  readonly innerRx: number;
  readonly innerRy: number;
  readonly elapsedSec: number;
  readonly reducedMotion: boolean;
  readonly reducedStimulus: boolean;
  readonly isBoss: boolean;
}

const TWO_PI = Math.PI * 2;
const BREATH_OMEGA = 1.15;
const BREATH_PERIOD_SEC = TWO_PI / BREATH_OMEGA;
const CAUSTIC_OMEGA = 0.85;
const CAUSTIC_PERIOD_SEC = TWO_PI / CAUSTIC_OMEGA;
const MOTE_PERIOD_SEC = 12;
const MOTE_MIN_OUTER_RX = 28;
const MOTE_MIN_OUTER_RY = 16;
const ALL_FLOORS: readonly FloorNumber[] = Object.freeze([1, 2, 3, 4, 5]);
const AMBIENT_WASH_FLOOR_SLOTS = 5;
const MAX_CONSECUTIVE_AMBIENT_WASH_GRADIENT_FAILURES = 5;

// Per-context cached unit-circle ambient dais wash radial gradients (5 fixed floor slots 0..4).
let ambientWashGradientCacheByCtx = new WeakMap<
  CanvasRenderingContext2D,
  Array<CanvasGradient | undefined>
>();
// Per-context consecutive gradient creation/stop failure latch (resets on success).
let ambientWashGradientFailuresByCtx = new WeakMap<CanvasRenderingContext2D, number>();
// Monotonic cache epoch incremented on every disposal so re-entrant disposal during
// createRadialGradient / addColorStop never writes a stale handle or failure latch back.
let atmosphereCacheEpoch = 0;

// Pre-allocated frozen dash patterns — zero per-frame allocations.
const EMPTY_DASH: readonly number[] = Object.freeze([]);
const STELE_CURB_DASH: readonly number[] = Object.freeze([10, 6]);
const SEAL_RING_DASH: readonly number[] = Object.freeze([7, 5]);
const BELL_WAVE_DASH: readonly number[] = Object.freeze([11, 7]);

// Precomputed 8-vertex rotated octagon unit coordinates (pi/8 + k * pi/4) for 1F courtyard flagstones.
const OCT_COS: readonly number[] = Object.freeze([
  Math.cos(Math.PI * 0.125),
  Math.cos(Math.PI * 0.375),
  Math.cos(Math.PI * 0.625),
  Math.cos(Math.PI * 0.875),
  Math.cos(Math.PI * 1.125),
  Math.cos(Math.PI * 1.375),
  Math.cos(Math.PI * 1.625),
  Math.cos(Math.PI * 1.875),
]);
const OCT_SIN: readonly number[] = Object.freeze([
  Math.sin(Math.PI * 0.125),
  Math.sin(Math.PI * 0.375),
  Math.sin(Math.PI * 0.625),
  Math.sin(Math.PI * 0.875),
  Math.sin(Math.PI * 1.125),
  Math.sin(Math.PI * 1.375),
  Math.sin(Math.PI * 1.625),
  Math.sin(Math.PI * 1.875),
]);

// Four diagonal sign pairs for corner brackets & ceremonial framing.
const QUAD_SIGN_X: readonly number[] = Object.freeze([-1, 1, 1, -1]);
const QUAD_SIGN_Y: readonly number[] = Object.freeze([-1, -1, 1, 1]);

// Precomputed 12 harmonic nodal points (k * pi/6) for 5F resonant bell gallery.
const NODE12_COS: readonly number[] = Object.freeze([
  Math.cos(0),
  Math.cos(Math.PI / 6),
  Math.cos(Math.PI / 3),
  Math.cos(Math.PI / 2),
  Math.cos((2 * Math.PI) / 3),
  Math.cos((5 * Math.PI) / 6),
  Math.cos(Math.PI),
  Math.cos((7 * Math.PI) / 6),
  Math.cos((4 * Math.PI) / 3),
  Math.cos((3 * Math.PI) / 2),
  Math.cos((5 * Math.PI) / 3),
  Math.cos((11 * Math.PI) / 6),
]);
const NODE12_SIN: readonly number[] = Object.freeze([
  Math.sin(0),
  Math.sin(Math.PI / 6),
  Math.sin(Math.PI / 3),
  Math.sin(Math.PI / 2),
  Math.sin((2 * Math.PI) / 3),
  Math.sin((5 * Math.PI) / 6),
  Math.sin(Math.PI),
  Math.sin((7 * Math.PI) / 6),
  Math.sin((4 * Math.PI) / 3),
  Math.sin((3 * Math.PI) / 2),
  Math.sin((5 * Math.PI) / 3),
  Math.sin((11 * Math.PI) / 6),
]);

// Normalized horizontal offsets for 4F aqueduct sluice grate ribs (center omitted to clear keystone diamond).
const SLUICE_RIB_OFFSETS: readonly number[] = Object.freeze([
  -0.24, -0.18, -0.12, -0.06, 0.06, 0.12, 0.18, 0.24,
]);

// Normalized radial louver angles for 4F aqueduct inter-ring conduit ribs (disjoint from caustic shimmer arc spans).
const CONDUIT_RIB_ANGLES: readonly number[] = Object.freeze([
  Math.PI * 0.06,
  Math.PI * 0.5,
  Math.PI * 0.94,
  Math.PI * 1.06,
  Math.PI * 1.5,
  Math.PI * 1.94,
]);
const CONDUIT_RIB_COS: readonly number[] = Object.freeze(
  CONDUIT_RIB_ANGLES.map((a) => Math.cos(a)),
);
const CONDUIT_RIB_SIN: readonly number[] = Object.freeze(
  CONDUIT_RIB_ANGLES.map((a) => Math.sin(a)),
);

// Normalized 3F axial calibration tick fractions along horizontal and vertical axes.
const SEAL_AXIS_TICKS: readonly number[] = Object.freeze([0.36, 0.58, 0.78]);

// Precomputed 7-point (6-chord) quarter-arc unit LUTs (0..pi/2) for 5F Boss bell-gallery corner arcs.
const BOSS_BELL_CORNER_COS: readonly number[] = Object.freeze([
  Math.cos(0),
  Math.cos(Math.PI / 12),
  Math.cos(Math.PI / 6),
  Math.cos(Math.PI / 4),
  Math.cos(Math.PI / 3),
  Math.cos((5 * Math.PI) / 12),
  Math.cos(Math.PI / 2),
]);
const BOSS_BELL_CORNER_SIN: readonly number[] = Object.freeze([
  Math.sin(0),
  Math.sin(Math.PI / 12),
  Math.sin(Math.PI / 6),
  Math.sin(Math.PI / 4),
  Math.sin(Math.PI / 3),
  Math.sin((5 * Math.PI) / 12),
  Math.sin(Math.PI / 2),
]);
// Precomputed unit endpoints for 5F Boss paired inner harmonic resonance chord bars.
const BOSS_BELL_RES_OUTER_COS0 = Math.cos(Math.PI * 0.08);
const BOSS_BELL_RES_OUTER_SIN0 = Math.sin(Math.PI * 0.08);
const BOSS_BELL_RES_OUTER_COS1 = Math.cos(Math.PI * 0.42);
const BOSS_BELL_RES_OUTER_SIN1 = Math.sin(Math.PI * 0.42);
const BOSS_BELL_RES_INNER_COS0 = Math.cos(Math.PI * 0.14);
const BOSS_BELL_RES_INNER_SIN0 = Math.sin(Math.PI * 0.14);
const BOSS_BELL_RES_INNER_COS1 = Math.cos(Math.PI * 0.36);
const BOSS_BELL_RES_INNER_SIN1 = Math.sin(Math.PI * 0.36);

interface AmbientDaisMoteSlot {
  readonly u: number;
  readonly v: number;
  readonly radius: number;
  readonly phaseOffset: number;
  readonly swaySign: number;
}

// Six pre-allocated outer-shadow perimeter pockets strictly clear of central creature standing zones,
// Boss corner altar brackets, Boss cardinal finials, and 5F outer bell-wave arcs (zero per-frame heap allocs).
const AMBIENT_DAIS_MOTE_SLOTS: readonly AmbientDaisMoteSlot[] = Object.freeze([
  Object.freeze({ u: -1.13, v: 0.58, radius: 2.55, phaseOffset: 0.08, swaySign: 1 }),
  Object.freeze({ u: -0.54, v: -1.17, radius: 2.95, phaseOffset: 0.24, swaySign: -1 }),
  Object.freeze({ u: 0.51, v: -1.18, radius: 2.25, phaseOffset: 0.41, swaySign: 1 }),
  Object.freeze({ u: 1.13, v: 0.56, radius: 3.15, phaseOffset: 0.58, swaySign: -1 }),
  Object.freeze({ u: 0.55, v: 1.16, radius: 2.65, phaseOffset: 0.74, swaySign: 1 }),
  Object.freeze({ u: -0.51, v: 1.17, radius: 2.15, phaseOffset: 0.9, swaySign: -1 }),
]);

// Ensure every floor theme hex is registered in Tier-1 PALETTE_ALPHA_TABLES before precomputing styles.
{
  const hexesToRegister: string[] = [
    PALETTE.amberPrimary,
    PALETTE.borderSubtle,
    PALETTE.borderStrong,
  ];
  for (let i = 0; i < ALL_FLOORS.length; i += 1) {
    const f = ALL_FLOORS[i];
    if (f === undefined) continue;
    const p = FLOOR_THEMES[f].palette;
    hexesToRegister.push(
      p.abyssBg,
      p.floorBase,
      p.floorWash,
      p.wallTrimSubtle,
      p.wallTrimStrong,
      p.accentDark,
      p.accentMid,
      p.accentBright,
      p.lanternCorePrimary,
      p.lanternCoreMuted,
    );
  }
  registerAlphaTableHexes(hexesToRegister);
}

function buildFloorBattleAtmospherePalette(floor: FloorNumber): FloorBattleAtmospherePalette {
  const spec = getFloorTheme(floor);
  const p = spec.palette;

  switch (floor) {
    case 1:
      // 1F 残灯外庭: deep indigo flagstones + warm amber courtyard lantern reflections
      return Object.freeze({
        floor: spec.floor,
        themeId: spec.id,
        motif: spec.motif,
        ambientInnerFill: withAlpha(p.lanternCoreMuted, 0.11),
        ambientMidFill: withAlpha(p.lanternCoreMuted, 0.06),
        ambientEdgeClear: withAlpha(p.floorBase, 0),
        ambientFallbackFill: withAlpha(p.lanternCoreMuted, 0.075),
        primaryStroke: withAlpha(p.lanternCoreMuted, 0.23),
        secondaryStroke: withAlpha(p.wallTrimStrong, 0.2),
        inlayFill: withAlpha(p.accentDark, 0.16),
        accentStroke: withAlpha(p.lanternCorePrimary, 0.16),
        ambientRimStroke: withAlpha(p.lanternCorePrimary, 0.125),
        accentGlintFill: withAlpha(p.lanternCorePrimary, 0.16),
        bossOuterRim: withAlpha(p.lanternCorePrimary, 0.1),
        bossInnerAccent: withAlpha(p.wallTrimStrong, 0.18),
        bossFinialFill: withAlpha(p.lanternCorePrimary, 0.095),
      });
    case 2:
      // 2F 残碑回廊: moonlit slate carved stele tablets + jade-silver mineral vein arcs
      return Object.freeze({
        floor: spec.floor,
        themeId: spec.id,
        motif: spec.motif,
        ambientInnerFill: withAlpha(p.floorWash, 0.26),
        ambientMidFill: withAlpha(p.accentDark, 0.18),
        ambientEdgeClear: withAlpha(p.floorBase, 0),
        ambientFallbackFill: withAlpha(p.floorWash, 0.2),
        primaryStroke: withAlpha(p.wallTrimSubtle, 0.3),
        secondaryStroke: withAlpha(p.wallTrimStrong, 0.14),
        inlayFill: withAlpha(p.floorBase, 0.36),
        accentStroke: withAlpha(p.accentMid, 0.2),
        ambientRimStroke: withAlpha(p.accentBright, 0.12),
        accentGlintFill: withAlpha(p.wallTrimStrong, 0.17),
        bossOuterRim: withAlpha(p.accentBright, 0.09),
        bossInnerAccent: withAlpha(p.wallTrimStrong, 0.13),
        bossFinialFill: withAlpha(p.accentBright, 0.095),
      });
    case 3:
      // 3F 镇碑古庭: ceremonial bronze seal notches + warm ochre axial alignment inlays
      return Object.freeze({
        floor: spec.floor,
        themeId: spec.id,
        motif: spec.motif,
        ambientInnerFill: withAlpha(p.accentDark, 0.275),
        ambientMidFill: withAlpha(p.accentDark, 0.18),
        ambientEdgeClear: withAlpha(p.floorBase, 0),
        ambientFallbackFill: withAlpha(p.floorWash, 0.215),
        primaryStroke: withAlpha(p.wallTrimSubtle, 0.36),
        secondaryStroke: withAlpha(p.accentMid, 0.22),
        inlayFill: withAlpha(p.accentDark, 0.2),
        accentStroke: withAlpha(p.accentBright, 0.165),
        ambientRimStroke: withAlpha(p.accentBright, 0.125),
        accentGlintFill: withAlpha(p.accentBright, 0.165),
        bossOuterRim: withAlpha(p.accentBright, 0.11),
        bossInnerAccent: withAlpha(p.accentMid, 0.22),
        bossFinialFill: withAlpha(p.accentBright, 0.13),
      });
    case 4:
      // 4F 蚀渊暗渠: verdigris grated sluice ribs + damp jade caustic shimmer arcs
      return Object.freeze({
        floor: spec.floor,
        themeId: spec.id,
        motif: spec.motif,
        ambientInnerFill: withAlpha(p.floorWash, 0.28),
        ambientMidFill: withAlpha(p.accentDark, 0.18),
        ambientEdgeClear: withAlpha(p.floorBase, 0),
        ambientFallbackFill: withAlpha(p.floorWash, 0.22),
        primaryStroke: withAlpha(p.wallTrimSubtle, 0.36),
        secondaryStroke: withAlpha(p.wallTrimStrong, 0.19),
        inlayFill: withAlpha(p.accentDark, 0.22),
        accentStroke: withAlpha(p.accentMid, 0.21),
        ambientRimStroke: withAlpha(p.accentBright, 0.12),
        accentGlintFill: withAlpha(p.accentBright, 0.14),
        bossOuterRim: withAlpha(p.accentBright, 0.1),
        bossInnerAccent: withAlpha(p.wallTrimStrong, 0.18),
        bossFinialFill: withAlpha(p.accentBright, 0.09),
      });
    case 5:
      // 5F 幽鸣钟廊: resonant amethyst-violet harmonic bell-wave arcs + gold-violet nodal ticks
      return Object.freeze({
        floor: spec.floor,
        themeId: spec.id,
        motif: spec.motif,
        ambientInnerFill: withAlpha(p.floorWash, 0.26),
        ambientMidFill: withAlpha(p.accentDark, 0.18),
        ambientEdgeClear: withAlpha(p.floorBase, 0),
        ambientFallbackFill: withAlpha(p.floorWash, 0.2),
        primaryStroke: withAlpha(p.wallTrimSubtle, 0.38),
        secondaryStroke: withAlpha(p.wallTrimStrong, 0.2),
        inlayFill: withAlpha(p.accentDark, 0.18),
        accentStroke: withAlpha(p.accentBright, 0.165),
        ambientRimStroke: withAlpha(p.wallTrimStrong, 0.18),
        accentGlintFill: withAlpha(p.lanternCorePrimary, 0.155),
        bossOuterRim: withAlpha(p.accentBright, 0.11),
        bossInnerAccent: withAlpha(p.wallTrimStrong, 0.2),
        bossFinialFill: withAlpha(p.lanternCorePrimary, 0.135),
      });
  }
}

const FLOOR_BATTLE_ATMOSPHERE_PALETTES: Readonly<
  Record<FloorNumber, FloorBattleAtmospherePalette>
> = Object.freeze({
  1: buildFloorBattleAtmospherePalette(1),
  2: buildFloorBattleAtmospherePalette(2),
  3: buildFloorBattleAtmospherePalette(3),
  4: buildFloorBattleAtmospherePalette(4),
  5: buildFloorBattleAtmospherePalette(5),
});

// Precomputed ultra-restrained low-alpha floor mote fills (strictly L <= 0.045 stacked over wash/substrates
// across Normal & Machado P/D/T CVD, and distinct from every existing floor fill token).
const FLOOR_AMBIENT_MOTE_FILLS: Readonly<Record<FloorNumber, string>> = Object.freeze({
  1: withAlpha(FLOOR_THEMES[1].palette.lanternCorePrimary, 0.115),
  2: withAlpha(FLOOR_THEMES[2].palette.wallTrimStrong, 0.145),
  3: withAlpha(FLOOR_THEMES[3].palette.wallTrimStrong, 0.135),
  4: withAlpha(FLOOR_THEMES[4].palette.accentBright, 0.12),
  5: withAlpha(FLOOR_THEMES[5].palette.wallTrimStrong, 0.145),
});

/**
 * Returns the precomputed, frozen battle-stage atmosphere palette for the given dungeon floor.
 * Safely clamps/normalizes non-finite or out-of-range floors into `1..5` with zero runtime allocations.
 */
export function getFloorBattleAtmospherePalette(floor: number): FloorBattleAtmospherePalette {
  return FLOOR_BATTLE_ATMOSPHERE_PALETTES[resolveFloorNumber(floor)];
}

/**
 * Complete Canvas2D entry-point primitive guard for battle stage atmosphere rendering.
 * Validates all 11 required Canvas2D drawing primitives before any `ctx.save()` is called.
 */
export function hasBattleAtmosphereDrawPrimitives(
  ctx: unknown,
): ctx is CanvasRenderingContext2D {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') {
    return false;
  }
  try {
    const c = ctx as Partial<CanvasRenderingContext2D>;
    return (
      typeof c.save === 'function' &&
      typeof c.restore === 'function' &&
      typeof c.translate === 'function' &&
      typeof c.scale === 'function' &&
      typeof c.beginPath === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function' &&
      typeof c.closePath === 'function' &&
      typeof c.arc === 'function' &&
      typeof c.stroke === 'function' &&
      typeof c.fill === 'function'
    );
  } catch {
    return false;
  }
}

function getFiniteGlobalAlpha(ctx: CanvasRenderingContext2D): number {
  try {
    const a = ctx.globalAlpha;
    if (typeof a !== 'number' || !Number.isFinite(a)) {
      return 1;
    }
    return a < 0 ? 0 : a > 1 ? 1 : a;
  } catch {
    return 1;
  }
}

function setGlobalAlphaSafe(ctx: CanvasRenderingContext2D, alpha: number): void {
  try {
    ctx.globalAlpha = alpha;
  } catch {
    // Degrade cleanly on read-only or throwing canvas mocks without leaking ctx.save().
  }
}

function setLineDashSafe(ctx: CanvasRenderingContext2D, segments: readonly number[]): void {
  try {
    const fn = ctx.setLineDash;
    if (typeof fn === 'function') {
      fn.call(ctx, segments as number[]);
    }
  } catch {
    // Degrade cleanly on minimal or throwing canvas mocks without leaking ctx.save().
  }
}

function setLineCapSafe(ctx: CanvasRenderingContext2D, cap: CanvasLineCap): void {
  try {
    ctx.lineCap = cap;
  } catch {
    // Degrade cleanly on getter-only or throwing canvas mocks without leaking ctx.save().
  }
}

function setLineJoinSafe(ctx: CanvasRenderingContext2D, join: CanvasLineJoin): void {
  try {
    ctx.lineJoin = join;
  } catch {
    // Degrade cleanly on getter-only or throwing canvas mocks without leaking ctx.save().
  }
}

function getEllipseFnSafe(
  ctx: CanvasRenderingContext2D,
): CanvasRenderingContext2D['ellipse'] | null {
  try {
    const fn = ctx.ellipse;
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function traceEllipseSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  ctx.beginPath();
  const ellipseFn = getEllipseFnSafe(ctx);
  if (ellipseFn !== null) {
    try {
      ellipseFn.call(ctx, cx, cy, rx, ry, 0, 0, TWO_PI);
      return;
    } catch {
      ctx.beginPath();
    }
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.arc(0, 0, 1, 0, TWO_PI);
  } finally {
    ctx.restore();
  }
}

function traceEllipticalArcSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
): void {
  ctx.beginPath();
  const ellipseFn = getEllipseFnSafe(ctx);
  if (ellipseFn !== null) {
    try {
      ellipseFn.call(ctx, cx, cy, rx, ry, 0, startAngle, endAngle);
      return;
    } catch {
      ctx.beginPath();
    }
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.arc(0, 0, 1, startAngle, endAngle);
  } finally {
    ctx.restore();
  }
}

function fillDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, cy - ry);
  ctx.lineTo(cx + rx, cy);
  ctx.lineTo(cx, cy + ry);
  ctx.lineTo(cx - rx, cy);
  ctx.closePath();
  ctx.fill();
}

function recordAmbientWashGradientFailure(ctx: CanvasRenderingContext2D): void {
  const next = (ambientWashGradientFailuresByCtx.get(ctx) ?? 0) + 1;
  ambientWashGradientFailuresByCtx.set(ctx, next);
}

function resetAmbientWashGradientFailures(ctx: CanvasRenderingContext2D): void {
  if (ambientWashGradientFailuresByCtx.has(ctx)) {
    ambientWashGradientFailuresByCtx.delete(ctx);
  }
}

function getOrCreateAmbientWashGradient(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
): CanvasGradient | null {
  const floorIdx = palette.floor - 1;
  const existingSlots = ambientWashGradientCacheByCtx.get(ctx);
  if (existingSlots !== undefined) {
    const cached = existingSlots[floorIdx];
    if (cached !== undefined) {
      return cached;
    }
  }

  if (
    (ambientWashGradientFailuresByCtx.get(ctx) ?? 0) >=
    MAX_CONSECUTIVE_AMBIENT_WASH_GRADIENT_FAILURES
  ) {
    return null;
  }

  const epoch = atmosphereCacheEpoch;
  try {
    if (typeof ctx.createRadialGradient !== 'function') {
      return null;
    }
    const candidate = ctx.createRadialGradient(0, 0, 0.08, 0, 0, 1) as
      | CanvasGradient
      | null
      | undefined;
    if (candidate == null || typeof candidate.addColorStop !== 'function') {
      if (epoch === atmosphereCacheEpoch) {
        recordAmbientWashGradientFailure(ctx);
      }
      return null;
    }
    candidate.addColorStop(0, palette.ambientInnerFill);
    candidate.addColorStop(0.62, palette.ambientMidFill);
    candidate.addColorStop(1, palette.ambientEdgeClear);

    if (epoch === atmosphereCacheEpoch) {
      let slots = ambientWashGradientCacheByCtx.get(ctx);
      if (slots === undefined) {
        slots = new Array<CanvasGradient | undefined>(AMBIENT_WASH_FLOOR_SLOTS);
        ambientWashGradientCacheByCtx.set(ctx, slots);
      }
      slots[floorIdx] = candidate;
      resetAmbientWashGradientFailures(ctx);
    }
    return candidate;
  } catch {
    if (epoch === atmosphereCacheEpoch) {
      recordAmbientWashGradientFailure(ctx);
    }
    return null;
  }
}

/**
 * Releases cached Canvas2D ambient dais wash radial gradients and circuit-breaker failure latches.
 *
 * - When `ctx` is provided (non-null object or function), clears only that context's 5-slot
 *   gradient cache array and removes `ctx` from both WeakMaps without affecting other live
 *   contexts (e.g., on direct-canvas `contextrestored`).
 * - When `ctx` is omitted (`undefined` or `null`), replaces both WeakMaps with fresh instances
 *   so all cached gradients and failure latches across all contexts are released (e.g., on
 *   scene teardown).
 * - Never throws on `null`, `undefined`, primitives, or hostile/revoked proxies.
 */
export function disposeBattleStageAtmosphereCaches(ctx?: CanvasRenderingContext2D | null): void {
  if (ctx === undefined || ctx === null) {
    atmosphereCacheEpoch += 1;
    ambientWashGradientCacheByCtx = new WeakMap<
      CanvasRenderingContext2D,
      Array<CanvasGradient | undefined>
    >();
    ambientWashGradientFailuresByCtx = new WeakMap<CanvasRenderingContext2D, number>();
    return;
  }
  if (typeof ctx !== 'object' && typeof ctx !== 'function') {
    return;
  }
  atmosphereCacheEpoch += 1;
  try {
    const existingSlots = ambientWashGradientCacheByCtx.get(ctx);
    if (existingSlots !== undefined) {
      existingSlots.fill(undefined);
    }
    ambientWashGradientCacheByCtx.delete(ctx);
    ambientWashGradientFailuresByCtx.delete(ctx);
  } catch {
    // Degrade cleanly on hostile/revoked proxies or invalid WeakMap keys.
  }
}

function drawAmbientDaisWash(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  washRx: number,
  washRy: number,
): void {
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(washRx, washRy);

    const grad = getOrCreateAmbientWashGradient(ctx, palette);

    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TWO_PI);
    ctx.closePath();
    ctx.fillStyle = grad !== null ? grad : palette.ambientFallbackFill;
    ctx.fill();
  } finally {
    ctx.restore();
  }
}

function drawFloor1CourtyardAtmosphere(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  clampHalfX: number,
  clampHalfY: number,
  baseAlpha: number,
  breath: number,
): void {
  const octHalfLw = 1.25 * 0.5;
  const octMaxRx = (clampHalfX - octHalfLw) / OCT_COS[0]!;
  const octMaxRy = (clampHalfY - octHalfLw) / OCT_SIN[1]!;
  const octRx = Math.min(outerRx * 1.05, octMaxRx);
  const octRy = Math.min(outerRy * 1.07, octMaxRy);

  // 1. Octagonal outer courtyard flagstone perimeter
  if (octRx > 0 && octRy > 0) {
    ctx.strokeStyle = palette.primaryStroke;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < 8; i += 1) {
      const x = cx + OCT_COS[i]! * octRx;
      const y = cy + OCT_SIN[i]! * octRy;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.closePath();
    ctx.stroke();
  }

  // 2. Eight radial flagstone facet mortar seams inset strictly inside the outer octagon vertices
  const seamHalfLw = 1 * 0.5;
  const seamMaxRx = (clampHalfX - seamHalfLw) / OCT_COS[0]!;
  const seamMaxRy = (clampHalfY - seamHalfLw) / OCT_SIN[1]!;
  const seamOutRx = Math.min(innerRx + (outerRx * 1.05 - innerRx) * 0.82, seamMaxRx);
  const seamOutRy = Math.min(innerRy + (outerRy * 1.07 - innerRy) * 0.78, seamMaxRy);
  const seamInRx = Math.min(innerRx, seamOutRx * 0.95);
  const seamInRy = Math.min(innerRy, seamOutRy * 0.95);
  if (seamOutRx > 0 && seamOutRy > 0) {
    ctx.strokeStyle = palette.secondaryStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < 8; i += 1) {
      const ux = OCT_COS[i]!;
      const uy = OCT_SIN[i]!;
      ctx.moveTo(cx + ux * seamInRx, cy + uy * seamInRy);
      ctx.lineTo(cx + ux * seamOutRx, cy + uy * seamOutRy);
    }
    ctx.stroke();
  }

  // 3. Four courtyard lantern corner brackets in clear outer sightlines + warm amber glints
  const bracketHalfLw = 1.3 * 0.5;
  const maxBracketX = clampHalfX - bracketHalfLw;
  const maxBracketY = clampHalfY - bracketHalfLw;
  const bxOff = maxBracketX > 0 ? Math.min(outerRx * 0.93, maxBracketX) : 0;
  const byOff = maxBracketY > 0 ? Math.min(outerRy * 1.13, maxBracketY) : 0;
  const armX = Math.min(Math.max(8, outerRx * 0.045), outerRx * 0.22, bxOff * 0.75);
  const armY = Math.min(Math.max(5, outerRy * 0.13), outerRy * 0.28, byOff * 0.35);
  const glintR = Math.min(
    Math.max(2.6, Math.min(4.2, outerRy * 0.065)),
    outerRx * 0.18,
    outerRy * 0.22,
  );
  const threshXOff = outerRx * 0.22;
  const threshYOff = Math.min(outerRy * 1.052, clampHalfY - glintR * 0.42);

  if (bxOff > 0 && byOff > 0) {
    ctx.strokeStyle = palette.accentStroke;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    for (let i = 0; i < 4; i += 1) {
      const sx = QUAD_SIGN_X[i]!;
      const sy = QUAD_SIGN_Y[i]!;
      const vx = cx + sx * bxOff;
      const vy = cy + sy * byOff;
      ctx.moveTo(vx - sx * armX, vy);
      ctx.lineTo(vx, vy);
      ctx.lineTo(vx, vy - sy * armY);
    }
    ctx.stroke();
  }

  ctx.save();
  try {
    setGlobalAlphaSafe(ctx, baseAlpha * breath);
    ctx.fillStyle = palette.accentGlintFill;
    if (bxOff > 0 && byOff > 0) {
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const gx = cx + sx * (bxOff - armX * 0.62);
        const gy = cy + sy * (byOff - armY * 0.68);
        fillDiamond(ctx, gx, gy, glintR * 1.12, glintR * 0.62);
      }
    }

    // Paired north/south warm amber courtyard threshold glints cleanly between octagon edge and Boss companion ring
    for (let i = 0; i < 4; i += 1) {
      const sx = QUAD_SIGN_X[i]!;
      const sy = QUAD_SIGN_Y[i]!;
      fillDiamond(ctx, cx + sx * threshXOff, cy + sy * threshYOff, glintR * 0.95, glintR * 0.42);
    }

    // 4. Faint warm amber inner courtyard lantern reflection arcs (disjoint from octagon, seams & Boss rings)
    const reflHalfLw = 2.4 * 0.5;
    const reflRx = Math.min(innerRx * 0.92, clampHalfX - reflHalfLw);
    const reflRy = Math.min(innerRy * 0.9, clampHalfY - reflHalfLw);
    if (reflRx > 0 && reflRy > 0) {
      ctx.strokeStyle = palette.ambientRimStroke;
      ctx.lineWidth = 2.4;
      traceEllipticalArcSafe(ctx, cx, cy, reflRx, reflRy, Math.PI * 0.22, Math.PI * 0.78);
      ctx.stroke();
      traceEllipticalArcSafe(ctx, cx, cy, reflRx, reflRy, Math.PI * 1.22, Math.PI * 1.78);
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }
}

function drawFloor2CloisterAtmosphere(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  clampHalfX: number,
  clampHalfY: number,
  baseAlpha: number,
  breath: number,
): void {
  // 1. Paired horizontal carved stele epigraph tablets along unobstructed north & south central corridor
  const steleHalfLw = 1.15 * 0.5;
  const maxSteleY = clampHalfY - steleHalfLw;
  const slabHalfW = outerRx * 0.24;
  const slabHalfH = Math.min(
    outerRy * 0.4,
    maxSteleY > 0 ? maxSteleY * 0.4 : 0,
    Math.max(4.1, Math.min(4.5, outerRy * 0.075)),
  );
  const steleOffsetY =
    maxSteleY > slabHalfH ? Math.min(outerRy * 1.105, maxSteleY - slabHalfH) : 0;
  const bevel = Math.min(3.2, slabHalfW * 0.22, slabHalfH * 0.65);
  const insetX = Math.min(Math.max(3.5, slabHalfW * 0.06), slabHalfW * 0.42);
  const insetY = Math.min(Math.max(1.75, slabHalfH * 0.38), slabHalfH * 0.44);
  const innerHalfW = slabHalfW - insetX;
  const rowOff = Math.min(
    (slabHalfH - insetY) * 0.5,
    Math.max(0.65, (slabHalfH - insetY) * 0.28),
  );
  const capGap = Math.min(4.5, outerRx * 0.014);
  const capW = Math.min(5.5, outerRx * 0.018);
  const capHalfH = slabHalfH * 0.62;

  if (
    slabHalfH > 0 &&
    steleOffsetY > 0 &&
    clampHalfX >= slabHalfW + steleHalfLw &&
    clampHalfX >= slabHalfW + capGap + capW + 0.85 * 0.5
  ) {
    for (let dir = -1; dir <= 1; dir += 2) {
      const sy = cy + dir * steleOffsetY;
      const x0 = cx - slabHalfW;
      const x1 = cx + slabHalfW;
      const y0 = sy - slabHalfH;
      const y1 = sy + slabHalfH;

      // Stele recessed chamfered slate body
      ctx.beginPath();
      ctx.moveTo(x0 + bevel, y0);
      ctx.lineTo(x1 - bevel, y0);
      ctx.lineTo(x1, y0 + bevel);
      ctx.lineTo(x1, y1 - bevel);
      ctx.lineTo(x1 - bevel, y1);
      ctx.lineTo(x0 + bevel, y1);
      ctx.lineTo(x0, y1 - bevel);
      ctx.lineTo(x0, y0 + bevel);
      ctx.closePath();
      ctx.fillStyle = palette.inlayFill;
      ctx.fill();
      ctx.strokeStyle = palette.secondaryStroke;
      ctx.lineWidth = 1.15;
      ctx.stroke();

      // Inner stele hairline tablet frame (clamped on both axes so left < right & top < bottom at extreme aspect ratios)
      ctx.beginPath();
      ctx.moveTo(x0 + insetX, y0 + insetY);
      ctx.lineTo(x1 - insetX, y0 + insetY);
      ctx.lineTo(x1 - insetX, y1 - insetY);
      ctx.lineTo(x0 + insetX, y1 - insetY);
      ctx.closePath();
      ctx.strokeStyle = palette.primaryStroke;
      ctx.lineWidth = 0.9;
      ctx.stroke();

      // Two horizontal carved epigraph chisel strokes + flanking chamfer end-caps
      ctx.strokeStyle = palette.secondaryStroke;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(cx - innerHalfW * 0.72, sy - rowOff);
      ctx.lineTo(cx + innerHalfW * 0.72, sy - rowOff);
      ctx.moveTo(cx - innerHalfW * 0.54, sy + rowOff);
      ctx.lineTo(cx + innerHalfW * 0.54, sy + rowOff);
      // West flanking chamfer end-cap chevron
      ctx.moveTo(x0 - capGap, sy - capHalfH);
      ctx.lineTo(x0 - capGap - capW, sy);
      ctx.lineTo(x0 - capGap, sy + capHalfH);
      // East flanking chamfer end-cap chevron
      ctx.moveTo(x1 + capGap, sy - capHalfH);
      ctx.lineTo(x1 + capGap + capW, sy);
      ctx.lineTo(x1 + capGap, sy + capHalfH);
      ctx.stroke();
    }
  }

  // 2. Longitudinal cloister dashed gallery curbs flanking the north & south stele tablets (inside Boss companion ring)
  const curbHalfLw = 1.1 * 0.5;
  const maxCurbX = clampHalfX - curbHalfLw;
  const maxCurbY = clampHalfY - curbHalfLw;
  const curbHalfW = Math.min(outerRx * 0.45, maxCurbX);
  const curbGapHalfW = Math.min(outerRx * 0.305, curbHalfW * 0.7);
  const curbOffsetY = Math.min(outerRy * 0.95, maxCurbY);
  if (curbHalfW > curbGapHalfW && curbOffsetY > 0) {
    ctx.strokeStyle = palette.primaryStroke;
    ctx.lineWidth = 1.1;
    setLineDashSafe(ctx, STELE_CURB_DASH);
    try {
      ctx.beginPath();
      for (let dir = -1; dir <= 1; dir += 2) {
        const cyCurb = cy + dir * curbOffsetY;
        ctx.moveTo(cx - curbHalfW, cyCurb);
        ctx.lineTo(cx - curbGapHalfW, cyCurb);
        ctx.moveTo(cx + curbGapHalfW, cyCurb);
        ctx.lineTo(cx + curbHalfW, cyCurb);
      }
      ctx.stroke();
    } finally {
      setLineDashSafe(ctx, EMPTY_DASH);
    }
  }

  // 3. Four crisp outer-corner jade-slate stele corner pins in clear outer sightlines
  const mountHalfLw = 1.15 * 0.5;
  const maxMountX = clampHalfX - mountHalfLw;
  const maxMountY = clampHalfY - mountHalfLw;
  const pinRx = Math.min(
    outerRx * 0.12,
    maxMountX > 0 ? maxMountX * 0.35 : 0,
    Math.max(2.6, Math.min(4.4, outerRx * 0.013)),
  );
  const pinRy = Math.min(
    outerRy * 0.2,
    maxMountY > 0 ? maxMountY * 0.35 : 0,
    Math.max(2.4, Math.min(3.8, outerRy * 0.058)),
  );
  const mountPadX = pinRx + Math.min(2.6, outerRx * 0.01);
  const mountPadY = pinRy + Math.min(2.2, outerRy * 0.04);
  const pinXOff = maxMountX > mountPadX ? Math.min(outerRx * 0.92, maxMountX - mountPadX) : 0;
  const pinYOff = maxMountY > mountPadY ? Math.min(outerRy * 1.09, maxMountY - mountPadY) : 0;
  const mountX = Math.min(Math.max(8, pinRx * 2 + 4), outerRx * 0.14, (pinXOff + mountPadX) * 0.85);
  const mountY = Math.min(Math.max(6, pinRy * 2 + 3.5), outerRy * 0.24, (pinYOff + mountPadY) * 0.85);

  if (pinRx > 0 && pinRy > 0 && pinXOff > 0 && pinYOff > 0) {
    ctx.fillStyle = palette.accentGlintFill;
    for (let i = 0; i < 4; i += 1) {
      const sx = QUAD_SIGN_X[i]!;
      const sy = QUAD_SIGN_Y[i]!;
      fillDiamond(ctx, cx + sx * pinXOff, cy + sy * pinYOff, pinRx, pinRy);
    }
  }

  // 4. Jade-slate corner stele mount ticks + mineral vein fractures & elliptical rim arcs
  const bandRx = outerRx * 0.5 + innerRx * 0.5;
  const bandRy = outerRy * 0.5 + innerRy * 0.5;

  if (maxMountX > 0 && maxMountY > 0) {
    const veinScaleX = outerRx * 0.64 > maxMountX ? maxMountX / (outerRx * 0.64) : 1;
    const veinScaleY = outerRy * 0.94 > maxMountY ? maxMountY / (outerRy * 0.94) : 1;
    ctx.strokeStyle = palette.accentStroke;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    if (pinXOff > 0 && pinYOff > 0) {
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const mx = cx + sx * (pinXOff + mountPadX);
        const my = cy + sy * (pinYOff + mountPadY);
        ctx.moveTo(mx - sx * mountX, my);
        ctx.lineTo(mx, my);
        ctx.lineTo(mx, my - sy * mountY);
      }
    }
    // Northwest-to-north mineral vein
    ctx.moveTo(cx - outerRx * 0.62 * veinScaleX, cy - outerRy * 0.68 * veinScaleY);
    ctx.lineTo(cx - bandRx * 0.38 * veinScaleX, cy - bandRy * 0.82 * veinScaleY);
    ctx.lineTo(cx - innerRx * 0.14 * veinScaleX, cy - outerRy * 0.92 * veinScaleY);
    // Southeast-to-south mineral vein
    ctx.moveTo(cx + outerRx * 0.64 * veinScaleX, cy + outerRy * 0.64 * veinScaleY);
    ctx.lineTo(cx + bandRx * 0.36 * veinScaleX, cy + bandRy * 0.84 * veinScaleY);
    ctx.lineTo(cx + innerRx * 0.12 * veinScaleX, cy + outerRy * 0.94 * veinScaleY);
    ctx.stroke();
  }

  const rimBandRx = Math.min(bandRx, clampHalfX - 1.6 * 0.5);
  const rimBandRy = Math.min(bandRy, clampHalfY - 1.6 * 0.5);
  if (rimBandRx > 0 && rimBandRy > 0) {
    ctx.save();
    try {
      setGlobalAlphaSafe(ctx, baseAlpha * breath);
      ctx.strokeStyle = palette.ambientRimStroke;
      ctx.lineWidth = 1.6;
      traceEllipticalArcSafe(ctx, cx, cy, rimBandRx, rimBandRy, Math.PI * 0.62, Math.PI * 1.18);
      ctx.stroke();
      traceEllipticalArcSafe(ctx, cx, cy, rimBandRx, rimBandRy, -Math.PI * 0.38, Math.PI * 0.18);
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }
}

function drawFloor3SealCourtAtmosphere(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  clampHalfX: number,
  clampHalfY: number,
  baseAlpha: number,
  breath: number,
): void {
  // 1. Ceremonial bronze double-border corner seal notches (回字纹 corner frames)
  const frameHalfLw = 1.3 * 0.5;
  const maxFrameX = clampHalfX - frameHalfLw;
  const maxFrameY = clampHalfY - frameHalfLw;
  const frameX = maxFrameX > 0 ? Math.min(outerRx * 0.92, maxFrameX) : 0;
  const frameY = maxFrameY > 0 ? Math.min(outerRy * 1.15, maxFrameY) : 0;
  const armX = Math.min(Math.max(12, outerRx * 0.095), frameX * 0.45);
  const armY = Math.min(Math.max(7, outerRy * 0.24), frameY * 0.45);
  const stepX = Math.min(Math.max(4, armX * 0.34), armX * 0.44);
  const stepY = Math.min(Math.max(3, armY * 0.36), armY * 0.44);
  const pinHalf = Math.min(
    Math.max(1.8, Math.min(2.5, outerRy * 0.04)),
    frameX * 0.18,
    frameY * 0.18,
  );
  const pinClearX = Math.min(
    stepX + pinHalf + Math.min(2.4, outerRx * 0.01),
    (frameX - pinHalf) * 0.85,
  );
  const pinClearY = Math.min(
    stepY + pinHalf + Math.min(2.2, outerRy * 0.04),
    (frameY - pinHalf) * 0.85,
  );

  if (frameX > 0 && frameY > 0) {
    ctx.strokeStyle = palette.secondaryStroke;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    for (let i = 0; i < 4; i += 1) {
      const sx = QUAD_SIGN_X[i]!;
      const sy = QUAD_SIGN_Y[i]!;
      const vx = cx + sx * frameX;
      const vy = cy + sy * frameY;
      // Outer bronze corner bracket
      ctx.moveTo(vx - sx * armX, vy);
      ctx.lineTo(vx, vy);
      ctx.lineTo(vx, vy - sy * armY);
      // Inner stepped bronze seal notch
      ctx.moveTo(vx - sx * (armX - stepX), vy - sy * stepY);
      ctx.lineTo(vx - sx * stepX, vy - sy * stepY);
      ctx.lineTo(vx - sx * stepX, vy - sy * (armY - stepY));
    }
    ctx.stroke();

    // Four tiny recessed square bronze seal pins cleanly seated inside each inner stepped corner cavity
    ctx.fillStyle = palette.accentGlintFill;
    for (let i = 0; i < 4; i += 1) {
      const sx = QUAD_SIGN_X[i]!;
      const sy = QUAD_SIGN_Y[i]!;
      const px = cx + sx * (frameX - pinClearX);
      const py = cy + sy * (frameY - pinClearY);
      ctx.beginPath();
      ctx.moveTo(px - pinHalf, py - pinHalf);
      ctx.lineTo(px + pinHalf, py - pinHalf);
      ctx.lineTo(px + pinHalf, py + pinHalf);
      ctx.lineTo(px - pinHalf, py + pinHalf);
      ctx.closePath();
      ctx.fill();
    }
  }

  // 2. Warm ochre cardinal axial alignment lines broken cleanly across the dashed seal ring
  const midRx = outerRx * 0.5 + innerRx * 0.5;
  const midRy = outerRy * 0.5 + innerRy * 0.5;
  const sealGapX = Math.min(Math.max(4, (outerRx - innerRx) * 0.08), (outerRx - midRx) * 0.55);
  const sealGapY = Math.min(Math.max(3, (outerRy - innerRy) * 0.24), (outerRy - midRy) * 0.55);
  const axisHalfLw = 1.1 * 0.5;
  const maxAxisX = clampHalfX - axisHalfLw;
  const maxAxisY = clampHalfY - axisHalfLw;

  const rawEwOuterEnd = outerRx * 1.04;
  const rawEwOuterStart = midRx + sealGapX;
  const rawEwInnerEnd = midRx - sealGapX;
  const rawEwInnerStart = innerRx * 0.34;
  let ewOuterEnd = Math.min(rawEwOuterEnd, maxAxisX);
  let ewOuterStart = rawEwOuterStart;
  let ewInnerEnd = rawEwInnerEnd;
  let ewInnerStart = rawEwInnerStart;
  let tickScaleX = 1;
  if (maxAxisX > 0 && ewOuterEnd <= rawEwOuterStart) {
    tickScaleX = maxAxisX / rawEwOuterEnd;
    ewOuterEnd = maxAxisX;
    ewOuterStart = rawEwOuterStart * tickScaleX;
    ewInnerEnd = rawEwInnerEnd * tickScaleX;
    ewInnerStart = rawEwInnerStart * tickScaleX;
  }

  const rawNsOuterEnd = outerRy * 1.0;
  const rawNsOuterStart = midRy + sealGapY;
  const rawNsInnerEnd = midRy - sealGapY;
  const rawNsInnerStart = innerRy * 0.34;
  let nsOuterEnd = Math.min(rawNsOuterEnd, maxAxisY);
  let nsOuterStart = rawNsOuterStart;
  let nsInnerEnd = rawNsInnerEnd;
  let nsInnerStart = rawNsInnerStart;
  if (maxAxisY > 0 && nsOuterEnd <= rawNsOuterStart) {
    const scaleY = maxAxisY / rawNsOuterEnd;
    nsOuterEnd = maxAxisY;
    nsOuterStart = rawNsOuterStart * scaleY;
    nsInnerEnd = rawNsInnerEnd * scaleY;
    nsInnerStart = rawNsInnerStart * scaleY;
  }

  if (maxAxisX > 0 && maxAxisY > 0) {
    ctx.strokeStyle = palette.accentStroke;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    // West & east axial alignment rails (gapped around center & dashed seal ring; trimmed inside Boss companion ring)
    ctx.moveTo(cx - ewOuterEnd, cy);
    ctx.lineTo(cx - ewOuterStart, cy);
    ctx.moveTo(cx - ewInnerEnd, cy);
    ctx.lineTo(cx - ewInnerStart, cy);
    ctx.moveTo(cx + ewInnerStart, cy);
    ctx.lineTo(cx + ewInnerEnd, cy);
    ctx.moveTo(cx + ewOuterStart, cy);
    ctx.lineTo(cx + ewOuterEnd, cy);
    // North & south axial alignment rails (gapped around center & dashed seal ring; trimmed inside 3F rim arcs & Boss companion)
    ctx.moveTo(cx, cy - nsOuterEnd);
    ctx.lineTo(cx, cy - nsOuterStart);
    ctx.moveTo(cx, cy - nsInnerEnd);
    ctx.lineTo(cx, cy - nsInnerStart);
    ctx.moveTo(cx, cy + nsInnerStart);
    ctx.lineTo(cx, cy + nsInnerEnd);
    ctx.moveTo(cx, cy + nsOuterStart);
    ctx.lineTo(cx, cy + nsOuterEnd);
    // Perpendicular bronze calibration ticks along east/west axes
    const tickH = Math.min(outerRy * 0.25, Math.max(3, outerRy * 0.065), maxAxisY);
    for (let i = 0; i < SEAL_AXIS_TICKS.length; i += 1) {
      const frac = SEAL_AXIS_TICKS[i]!;
      const tx = Math.min(outerRx * frac * tickScaleX, maxAxisX);
      ctx.moveTo(cx - tx, cy - tickH);
      ctx.lineTo(cx - tx, cy + tickH);
      ctx.moveTo(cx + tx, cy - tickH);
      ctx.lineTo(cx + tx, cy + tickH);
    }
    ctx.stroke();
  }

  // 3. Recessed dashed inner bronze seal ring
  const sealRingRx = Math.min(midRx, clampHalfX - 1 * 0.5);
  const sealRingRy = Math.min(midRy, clampHalfY - 1 * 0.5);
  if (sealRingRx > 0 && sealRingRy > 0) {
    ctx.strokeStyle = palette.primaryStroke;
    ctx.lineWidth = 1;
    setLineDashSafe(ctx, SEAL_RING_DASH);
    try {
      traceEllipseSafe(ctx, cx, cy, sealRingRx, sealRingRy);
      ctx.stroke();
    } finally {
      setLineDashSafe(ctx, EMPTY_DASH);
    }
  }

  // 4. Twin warm ochre ceremonial outer rim arcs
  const rimHalfLw = 2 * 0.5;
  const maxRimX = clampHalfX - rimHalfLw;
  const maxRimY = clampHalfY - rimHalfLw;
  const rimRx = maxRimX > 0 ? Math.min(outerRx * 1.03, maxRimX) : 0;
  const rimRy = maxRimY > 0 ? Math.min(outerRy * 1.06, maxRimY) : 0;
  if (rimRx > 0 && rimRy > 0) {
    ctx.save();
    try {
      setGlobalAlphaSafe(ctx, baseAlpha * breath);
      ctx.strokeStyle = palette.ambientRimStroke;
      ctx.lineWidth = 2;
      traceEllipticalArcSafe(ctx, cx, cy, rimRx, rimRy, Math.PI * 0.2, Math.PI * 0.8);
      ctx.stroke();
      traceEllipticalArcSafe(ctx, cx, cy, rimRx, rimRy, Math.PI * 1.2, Math.PI * 1.8);
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }
}

function drawFloor4AqueductAtmosphere(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  clampHalfX: number,
  clampHalfY: number,
  baseAlpha: number,
  breath: number,
  causticShiftRad: number,
): void {
  // 1. North & south verdigris aqueduct grated sluice channels (cleanly inside Boss 1.13*outerRy companion ring)
  const troughHalfLw = 1.1 * 0.5;
  const maxTroughY = clampHalfY - troughHalfLw;
  const troughHalfW = outerRx * 0.28;
  const troughH = Math.min(
    outerRy * 0.65,
    maxTroughY > 0 ? maxTroughY * 0.8 : 0,
    Math.max(6.8, outerRy * 0.12),
  );
  const troughYOff =
    maxTroughY > troughH * 0.5 ? Math.min(outerRy * 0.985, maxTroughY - troughH * 0.5) : 0;
  const ribPad = Math.min(Math.max(2.1, troughH * 0.26), troughH * 0.38);

  if (troughH > 0 && troughYOff > 0 && clampHalfX >= troughHalfW + troughHalfLw) {
    const canDrawRibs =
      troughYOff + troughH * 0.5 - ribPad <= clampHalfY - 1.25 * 0.5 &&
      outerRx * 0.24 <= clampHalfX - 1.25 * 0.5;
    for (let dir = -1; dir <= 1; dir += 2) {
      const tyCenter = cy + dir * troughYOff;
      const ty0 = tyCenter - troughH * 0.5;
      const ty1 = tyCenter + troughH * 0.5;
      const x0 = cx - troughHalfW;
      const x1 = cx + troughHalfW;

      // Recessed damp culvert channel fill
      ctx.beginPath();
      ctx.moveTo(x0, ty0);
      ctx.lineTo(x1, ty0);
      ctx.lineTo(x1, ty1);
      ctx.lineTo(x0, ty1);
      ctx.closePath();
      ctx.fillStyle = palette.inlayFill;
      ctx.fill();

      // Twin horizontal culvert rail edges
      ctx.strokeStyle = palette.primaryStroke;
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // 8 vertical verdigris sluice grate ribs inset cleanly between culvert rails and flanking the center keystone
      if (canDrawRibs) {
        ctx.strokeStyle = palette.secondaryStroke;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        for (let i = 0; i < SLUICE_RIB_OFFSETS.length; i += 1) {
          const rx = cx + SLUICE_RIB_OFFSETS[i]! * outerRx;
          ctx.moveTo(rx, ty0 + ribPad);
          ctx.lineTo(rx, ty1 - ribPad);
        }
        ctx.stroke();
      }

      // Central sluice gate keystone diamond (strictly bounded inside troughHalfW and innermost sluice grate ribs)
      const keyRx = Math.min(troughHalfW * 0.25, outerRx * 0.055, Math.max(3, troughH * 0.42));
      ctx.fillStyle = palette.accentGlintFill;
      fillDiamond(ctx, cx, tyCenter, keyRx, troughH * 0.32);
    }
  }

  // 2. Inter-ring radial drainage louver bars in angular gaps disjoint from caustic shimmer arcs and inside culvert rails
  const louverHalfLw = 1.15 * 0.5;
  const louverMaxX = clampHalfX - louverHalfLw;
  const louverMaxY = clampHalfY - louverHalfLw;
  const louverOutRx = Math.min(outerRx * 0.9, louverMaxX);
  const louverOutRy = Math.min(outerRy * 0.88, louverMaxY);
  const louverInRx = Math.min(innerRx * 0.96, louverOutRx * 0.93);
  const rawLouverInRy = Math.min(innerRy * 0.96, outerRy * 0.82);
  const louverInRy = rawLouverInRy < louverOutRy ? rawLouverInRy : louverOutRy * 0.93;
  if (louverOutRx > 0 && louverOutRy > 0) {
    ctx.strokeStyle = palette.accentStroke;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    for (let i = 0; i < CONDUIT_RIB_COS.length; i += 1) {
      const ux = CONDUIT_RIB_COS[i]!;
      const uy = CONDUIT_RIB_SIN[i]!;
      ctx.moveTo(cx + ux * louverInRx, cy + uy * louverInRy);
      ctx.lineTo(cx + ux * louverOutRx, cy + uy * louverOutRy);
    }
    ctx.stroke();
  }

  // 3. Four staggered damp jade caustic shimmer arcs
  const midRx = outerRx * 0.5 + innerRx * 0.5;
  const midRy = outerRy * 0.5 + innerRy * 0.5;
  const causticHalfLw = 1.85 * 0.5;
  const causticMaxX = clampHalfX - causticHalfLw;
  const causticMaxY = clampHalfY - causticHalfLw;
  const causticOuterRx = Math.min(midRx * 0.96, causticMaxX);
  const causticOuterRy = Math.min(midRy * 0.96, causticMaxY);
  const causticInnerRx = Math.min(midRx * 0.9, causticMaxX);
  const causticInnerRy = Math.min(midRy * 0.9, causticMaxY);
  const hasOuterCaustic = causticOuterRx > 0 && causticOuterRy > 0;
  const hasInnerCaustic = causticInnerRx > 0 && causticInnerRy > 0;

  if (hasOuterCaustic || hasInnerCaustic) {
    ctx.save();
    try {
      setGlobalAlphaSafe(ctx, baseAlpha * breath);
      ctx.strokeStyle = palette.ambientRimStroke;
      ctx.lineWidth = 1.85;
      if (hasOuterCaustic) {
        traceEllipticalArcSafe(
          ctx,
          cx,
          cy,
          causticOuterRx,
          causticOuterRy,
          Math.PI * 0.14 + causticShiftRad,
          Math.PI * 0.42 + causticShiftRad,
        );
        ctx.stroke();
      }
      if (hasInnerCaustic) {
        traceEllipticalArcSafe(
          ctx,
          cx,
          cy,
          causticInnerRx,
          causticInnerRy,
          Math.PI * 0.58 - causticShiftRad,
          Math.PI * 0.86 - causticShiftRad,
        );
        ctx.stroke();
      }
      if (hasOuterCaustic) {
        traceEllipticalArcSafe(
          ctx,
          cx,
          cy,
          causticOuterRx,
          causticOuterRy,
          Math.PI * 1.14 - causticShiftRad,
          Math.PI * 1.42 - causticShiftRad,
        );
        ctx.stroke();
      }
      if (hasInnerCaustic) {
        traceEllipticalArcSafe(
          ctx,
          cx,
          cy,
          causticInnerRx,
          causticInnerRy,
          Math.PI * 1.58 + causticShiftRad,
          Math.PI * 1.86 + causticShiftRad,
        );
        ctx.stroke();
      }
    } finally {
      ctx.restore();
    }
  }
}

function drawFloor5BellGalleryAtmosphere(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  clampHalfX: number,
  clampHalfY: number,
  baseAlpha: number,
  breath: number,
): void {
  // 1. Three concentric resonant amethyst-violet harmonic bell-wave arcs flanking west & east
  //    Nested cleanly around Boss companion (1.085/1.13), Boss aura (1.12/1.185), and Boss E/W finials.
  //    When the dais fits inside the viewport, compress tiers proportionally into [outerRx, clampHalfX - halfLw]
  //    (and Y into [outerRy, clampHalfY - halfLw]) while staying 100% bit-identical on standard viewports.
  const maxTierX = clampHalfX - 1.65 * 0.5;
  const maxTierY = clampHalfY - 1.65 * 0.5;
  let tier1Rx: number;
  let tier2Rx: number;
  let tier3Rx: number;
  if (outerRx * 1.18 <= maxTierX) {
    tier1Rx = outerRx * 1.03;
    tier2Rx = outerRx * 1.1025;
    tier3Rx = outerRx * 1.18;
  } else if (maxTierX > outerRx) {
    const spanX = maxTierX - outerRx;
    tier1Rx = outerRx + spanX * (0.03 / 0.18);
    tier2Rx = outerRx + spanX * (0.1025 / 0.18);
    tier3Rx = maxTierX;
  } else if (maxTierX > 0) {
    tier1Rx = maxTierX * (1.03 / 1.18);
    tier2Rx = maxTierX * (1.1025 / 1.18);
    tier3Rx = maxTierX;
  } else {
    tier1Rx = 0;
    tier2Rx = 0;
    tier3Rx = 0;
  }

  let tier1Ry: number;
  let tier2Ry: number;
  let tier3Ry: number;
  if (outerRy * 1.24 <= maxTierY) {
    tier1Ry = outerRy * 1.0;
    tier2Ry = outerRy * 1.1575;
    tier3Ry = outerRy * 1.24;
  } else if (maxTierY > outerRy) {
    const spanY = maxTierY - outerRy;
    tier1Ry = outerRy;
    tier2Ry = outerRy + spanY * (0.1575 / 0.24);
    tier3Ry = maxTierY;
  } else if (maxTierY > 0) {
    tier1Ry = maxTierY * (1.0 / 1.24);
    tier2Ry = maxTierY * (1.1575 / 1.24);
    tier3Ry = maxTierY;
  } else {
    tier1Ry = 0;
    tier2Ry = 0;
    tier3Ry = 0;
  }

  // Inner solid wave pair (disjoint from intermediate pi/6 nodal dots and Boss companion ring)
  if (tier1Rx > 0 && tier1Ry > 0) {
    ctx.strokeStyle = palette.secondaryStroke;
    ctx.lineWidth = 1.3;
    traceEllipticalArcSafe(ctx, cx, cy, tier1Rx, tier1Ry, Math.PI * 0.86, Math.PI * 1.14);
    ctx.stroke();
    traceEllipticalArcSafe(ctx, cx, cy, tier1Rx, tier1Ry, -Math.PI * 0.14, Math.PI * 0.14);
    ctx.stroke();
  }

  // Middle dashed harmonic wave pair (tucked cleanly between Boss companion 1.085/1.13 and aura 1.12/1.185)
  if (tier2Rx > 0 && tier2Ry > 0) {
    ctx.strokeStyle = palette.primaryStroke;
    ctx.lineWidth = 1.15;
    setLineDashSafe(ctx, BELL_WAVE_DASH);
    try {
      traceEllipticalArcSafe(ctx, cx, cy, tier2Rx, tier2Ry, Math.PI * 0.89, Math.PI * 1.11);
      ctx.stroke();
      traceEllipticalArcSafe(ctx, cx, cy, tier2Rx, tier2Ry, -Math.PI * 0.11, Math.PI * 0.11);
      ctx.stroke();
    } finally {
      setLineDashSafe(ctx, EMPTY_DASH);
    }
  }

  // Outer ambient resonant wave pair + faint inner resonance ellipse (modulated gently when not calm)
  ctx.save();
  try {
    setGlobalAlphaSafe(ctx, baseAlpha * breath);
    if (tier3Rx > 0 && tier3Ry > 0) {
      ctx.strokeStyle = palette.ambientRimStroke;
      ctx.lineWidth = 1.65;
      traceEllipticalArcSafe(ctx, cx, cy, tier3Rx, tier3Ry, Math.PI * 0.9, Math.PI * 1.1);
      ctx.stroke();
      traceEllipticalArcSafe(ctx, cx, cy, tier3Rx, tier3Ry, -Math.PI * 0.1, Math.PI * 0.1);
      ctx.stroke();
    }

    const innerResRx = Math.min(innerRx * 0.94, clampHalfX - 1.25 * 0.5);
    const innerResRy = Math.min(innerRy * 0.94, clampHalfY - 1.25 * 0.5);
    if (innerResRx > 0 && innerResRy > 0) {
      ctx.strokeStyle = palette.accentStroke;
      ctx.lineWidth = 1.25;
      traceEllipseSafe(ctx, cx, cy, innerResRx, innerResRy);
      ctx.stroke();
    }
  } finally {
    ctx.restore();
  }

  // 2. Twelve gold-violet harmonic nodal ticks & tuning pins around the outer harmonic ring
  const tickHalfLw = 1.25 * 0.5;
  const maxTickX = clampHalfX - tickHalfLw;
  const maxTickY = clampHalfY - tickHalfLw;
  const nodeRingRx = Math.min(outerRx * 1.055, clampHalfX);
  const nodeRingRy = Math.min(outerRy * 1.055, clampHalfY);
  const majorOutRx = maxTickX > 0 ? Math.min(outerRx * 1.07, maxTickX) : 0;
  const majorOutRy = maxTickY > 0 ? Math.min(outerRy * 1.055, maxTickY) : 0;
  const majorInRx = Math.min(outerRx * 1.045, majorOutRx * 0.98);
  const majorInRy = Math.min(outerRy * 0.99, majorOutRy * 0.94);
  const dotR = Math.min(
    outerRx * 0.12,
    outerRy * 0.15,
    clampHalfX - nodeRingRx * NODE12_COS[1]!,
    clampHalfY - nodeRingRy * NODE12_COS[1]!,
    Math.max(1.8, Math.min(2.8, outerRy * 0.042)),
  );

  // Four cardinal harmonic tuning ticks (E/W ticks sit strictly between tier1 1.03*outerRx and Boss 1.085*outerRx / tier2 1.1025*outerRx)
  if (majorOutRx > 0 && majorOutRy > 0) {
    ctx.strokeStyle = palette.secondaryStroke;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < 12; i += 3) {
      const ux = NODE12_COS[i]!;
      const uy = NODE12_SIN[i]!;
      ctx.moveTo(cx + ux * majorInRx, cy + uy * majorInRy);
      ctx.lineTo(cx + ux * majorOutRx, cy + uy * majorOutRy);
    }
    ctx.stroke();
  }

  // Eight intermediate gold-tinted nodal resonance dots
  if (dotR > 0) {
    ctx.fillStyle = palette.accentGlintFill;
    for (let i = 0; i < 12; i += 1) {
      if (i % 3 === 0) continue;
      const nx = cx + NODE12_COS[i]! * nodeRingRx;
      const ny = cy + NODE12_SIN[i]! * nodeRingRy;
      ctx.beginPath();
      ctx.arc(nx, ny, dotR, 0, TWO_PI);
      ctx.closePath();
      ctx.fill();
    }
  }
}

const BATTLE_BANNER_BOTTOM_RESERVE_COMPACT = 252;
const BATTLE_BANNER_BOTTOM_RESERVE_DESKTOP = 280;
const BATTLE_BANNER_BOTTOM_RESERVE_TALL = 356;

function resolveBattleBannerBottomY(height: number): number {
  const reserve =
    height <= 680
      ? BATTLE_BANNER_BOTTOM_RESERVE_COMPACT
      : height <= 780
        ? BATTLE_BANNER_BOTTOM_RESERVE_DESKTOP
        : BATTLE_BANNER_BOTTOM_RESERVE_TALL;
  return height - reserve;
}

function moveCornerClamped(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): void {
  ctx.moveTo(x < minX ? minX : x > maxX ? maxX : x, y < minY ? minY : y > maxY ? maxY : y);
}

function lineCornerClamped(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): void {
  ctx.lineTo(x < minX ? minX : x > maxX ? maxX : x, y < minY ? minY : y > maxY ? maxY : y);
}

/**
 * Traces the four Boss ceremonial corner altar brackets in a single `ctx.stroke()` pass using
 * canonical 1F–5F floor-distinct Eastern architectural silhouettes (100% monochrome-distinguishable
 * and strictly isolated inside the clean outer corner zone).
 */
function traceFloorBossCornerBrackets(
  ctx: CanvasRenderingContext2D,
  floor: FloorNumber,
  bossInnerAccent: string,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  width: number,
  height: number,
): void {
  const bracketHalfLw = 1.25 * 0.5;
  if (width <= bracketHalfLw * 2 || height <= bracketHalfLw * 2) {
    return;
  }
  const minX = width > 2 ? 1 : bracketHalfLw;
  const maxX = width > 2 ? width - 1 : width - bracketHalfLw;
  const minY = height > 2 ? 1 : bracketHalfLw;
  const maxY = height > 2 ? height - 1 : height - bracketHalfLw;
  const maxHalfX = Math.min(cx - minX, maxX - cx);
  const maxHalfY = Math.min(cy - minY, maxY - cy);

  let cornerX = outerRx * 1.03;
  let cornerY = outerRy * 1.08;
  // Shrink corner anchor inward (reserving outward eave/step protrusion) so outer & inner
  // brackets stay cleanly separated instead of collapsing onto the canvas border.
  if (maxHalfX > 0) {
    const provCornerX = Math.min(cornerX, maxHalfX);
    const provLegX = Math.min(Math.max(10, outerRx * 0.065), provCornerX * 0.35);
    const outPadX = floor === 1 ? Math.min(provLegX * 0.16, outerRx * 0.011) : 0;
    const safeMaxCornerX = maxHalfX - outPadX;
    if (cornerX > safeMaxCornerX) {
      cornerX = safeMaxCornerX;
    }
  }
  if (maxHalfY > 0) {
    const provCornerY = Math.min(cornerY, maxHalfY);
    const provLegY = Math.min(Math.max(6, outerRy * 0.19), provCornerY * 0.45);
    const outPadY =
      floor === 1
        ? Math.min(provLegY * 0.24, outerRy * 0.042)
        : floor === 2
          ? Math.min(provLegY * 0.24, Math.max(1.8, provLegY * 0.2)) * 0.45
          : 0;
    const safeMaxCornerY = maxHalfY - outPadY;
    if (cornerY > safeMaxCornerY) {
      cornerY = safeMaxCornerY;
    }
  }

  const legX = Math.min(Math.max(10, outerRx * 0.065), cornerX * 0.35);
  const legY = Math.min(Math.max(6, outerRy * 0.19), cornerY * 0.45);
  const offsetX = Math.min(Math.max(4, legX * 0.35), legX * 0.42);
  const offsetY = Math.min(Math.max(3, legY * 0.35), legY * 0.5);
  const innerOffY = Math.min(offsetY, legY * 0.36);

  ctx.strokeStyle = bossInnerAccent;
  ctx.lineWidth = 1.25;
  ctx.beginPath();

  switch (floor) {
    case 1: {
      // 1F 残灯外庭: Courtyard upturned eave double-bracket with crisp upturned outer eave tips & recessed lantern tick
      const eaveLiftY = Math.min(legY * 0.24, outerRy * 0.042);
      const eaveFlareX = Math.min(legX * 0.16, outerRx * 0.011);
      const eaveBevelX = legX * 0.22;
      const eaveBevelY = legY * 0.28;
      const tickXOff = offsetX + Math.min(legX * 0.22, Math.max(2.6, legX * 0.18));
      const tickYStart = innerOffY + Math.min(Math.max(2.2, legY * 0.22), legY * 0.38);
      const tickYEnd = Math.min(
        legY,
        tickYStart + Math.min(Math.max(2.0, legY * 0.18), legY * 0.34),
      );
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const vx = cx + sx * cornerX;
        const vy = cy + sy * cornerY;
        moveCornerClamped(ctx, vx - sx * legX, vy + sy * eaveLiftY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * (legX - eaveBevelX), vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy - sy * (legY - eaveBevelY), minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx + sx * eaveFlareX, vy - sy * legY, minX, maxX, minY, maxY);

        moveCornerClamped(ctx, vx - sx * (legX - offsetX), vy - sy * innerOffY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * offsetX, vy - sy * innerOffY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * offsetX, vy - sy * (legY - innerOffY), minX, maxX, minY, maxY);

        moveCornerClamped(ctx, vx - sx * tickXOff, vy - sy * tickYStart, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * tickXOff, vy - sy * tickYEnd, minX, maxX, minY, maxY);
      }
      break;
    }
    case 2: {
      // 2F 残碑回廊: Chiseled broken-stele notched L-plinth with stepped asymmetric fissure break along the outer leg
      const notchStepY = Math.min(legY * 0.24, Math.max(1.8, legY * 0.2));
      const chamferX = Math.min(legX * 0.22, Math.max(2.2, legX * 0.16));
      const chamferY = Math.min(legY * 0.28, Math.max(1.8, legY * 0.22));
      const plinthInX = offsetX * 0.92;
      const plinthInY = innerOffY + legY * 0.14;
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const vx = cx + sx * cornerX;
        const vy = cy + sy * cornerY;
        // Detached outer broken-stele shard with jagged inward fracture tooth
        moveCornerClamped(ctx, vx - sx * legX, vy - sy * notchStepY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * (legX * 0.78), vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * (legX * 0.54), vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * (legX * 0.6), vy - sy * notchStepY, minX, maxX, minY, maxY);
        // Main corner stele plinth with stepped asymmetric fissure lip & chiseled corner bevel
        moveCornerClamped(ctx, vx - sx * (legX * 0.4), vy + sy * (notchStepY * 0.45), minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * (legX * 0.34), vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * chamferX, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy - sy * chamferY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy - sy * legY, minX, maxX, minY, maxY);
        // Recessed inner stele epigraph plinth bar
        moveCornerClamped(ctx, vx - sx * (legX * 0.56), vy - sy * plinthInY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * plinthInX, vy - sy * plinthInY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * plinthInX, vy - sy * (legY * 0.88), minX, maxX, minY, maxY);
      }
      break;
    }
    case 3: {
      // 3F 镇碑古庭: Rectilinear bronze hui-wen key-fret inward meander return on the corner brackets
      const fretDepthY = Math.min(offsetY, legY * 0.34);
      const fretReturnX = legX * 0.22;
      const fretHookX = legX * 0.2;
      const fretHookY = legY * 0.24;
      const coreInX = legX * 0.34;
      const coreSpanX = legX * 0.56;
      const coreTailX = legX * 0.48;
      const coreDepthY = legY * 0.65;
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const vx = cx + sx * cornerX;
        const vy = cy + sy * cornerY;
        moveCornerClamped(ctx, vx - sx * (legX - fretReturnX), vy - sy * fretDepthY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * legX, vy - sy * fretDepthY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * legX, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy - sy * legY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * fretHookX, vy - sy * legY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * fretHookX, vy - sy * (legY - fretHookY), minX, maxX, minY, maxY);

        moveCornerClamped(ctx, vx - sx * coreSpanX, vy - sy * innerOffY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * coreInX, vy - sy * innerOffY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * coreInX, vy - sy * coreDepthY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * coreTailX, vy - sy * coreDepthY, minX, maxX, minY, maxY);
      }
      break;
    }
    case 4: {
      // 4F 蚀渊暗渠: Recessed aqueduct sluice-grate corner frame with paired parallel drainage bar ticks
      const channelX = legX * 0.38;
      const channelY = legY * 0.42;
      const vBar1 = legX * 0.84;
      const vBar2 = legX * 0.6;
      const hBar1 = legY * 0.64;
      const hBar2 = legY * 0.9;
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const vx = cx + sx * cornerX;
        const vy = cy + sy * cornerY;
        moveCornerClamped(ctx, vx - sx * legX, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx, vy - sy * legY, minX, maxX, minY, maxY);

        moveCornerClamped(ctx, vx - sx * legX, vy - sy * channelY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * channelX, vy - sy * channelY, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * channelX, vy - sy * legY, minX, maxX, minY, maxY);

        moveCornerClamped(ctx, vx - sx * vBar1, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * vBar1, vy - sy * channelY, minX, maxX, minY, maxY);
        moveCornerClamped(ctx, vx - sx * vBar2, vy, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * vBar2, vy - sy * channelY, minX, maxX, minY, maxY);

        moveCornerClamped(ctx, vx, vy - sy * hBar1, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * channelX, vy - sy * hBar1, minX, maxX, minY, maxY);
        moveCornerClamped(ctx, vx, vy - sy * hBar2, minX, maxX, minY, maxY);
        lineCornerClamped(ctx, vx - sx * channelX, vy - sy * hBar2, minX, maxX, minY, maxY);
      }
      break;
    }
    case 5: {
      // 5F 幽鸣钟廊: Curved harmonic bell-gallery corner arc (polyline-safe chord curve) cradling paired inner resonance bars
      const resOuterRx = legX * 0.64;
      const resOuterRy = legY * 0.64;
      const resInnerRx = legX * 0.38;
      const resInnerRy = legY * 0.38;
      for (let i = 0; i < 4; i += 1) {
        const sx = QUAD_SIGN_X[i]!;
        const sy = QUAD_SIGN_Y[i]!;
        const arcCx = cx + sx * (cornerX - legX);
        const arcCy = cy + sy * (cornerY - legY);
        for (let k = 0; k < BOSS_BELL_CORNER_COS.length; k += 1) {
          const px = arcCx + sx * legX * BOSS_BELL_CORNER_COS[k]!;
          const py = arcCy + sy * legY * BOSS_BELL_CORNER_SIN[k]!;
          if (k === 0) {
            moveCornerClamped(ctx, px, py, minX, maxX, minY, maxY);
          } else {
            lineCornerClamped(ctx, px, py, minX, maxX, minY, maxY);
          }
        }
        moveCornerClamped(
          ctx,
          arcCx + sx * resOuterRx * BOSS_BELL_RES_OUTER_COS0,
          arcCy + sy * resOuterRy * BOSS_BELL_RES_OUTER_SIN0,
          minX,
          maxX,
          minY,
          maxY,
        );
        lineCornerClamped(
          ctx,
          arcCx + sx * resOuterRx * BOSS_BELL_RES_OUTER_COS1,
          arcCy + sy * resOuterRy * BOSS_BELL_RES_OUTER_SIN1,
          minX,
          maxX,
          minY,
          maxY,
        );
        moveCornerClamped(
          ctx,
          arcCx + sx * resInnerRx * BOSS_BELL_RES_INNER_COS0,
          arcCy + sy * resInnerRy * BOSS_BELL_RES_INNER_SIN0,
          minX,
          maxX,
          minY,
          maxY,
        );
        lineCornerClamped(
          ctx,
          arcCx + sx * resInnerRx * BOSS_BELL_RES_INNER_COS1,
          arcCy + sy * resInnerRy * BOSS_BELL_RES_INNER_SIN1,
          minX,
          maxX,
          minY,
          maxY,
        );
      }
      break;
    }
  }

  ctx.stroke();
}

function drawBossCeremonialElevation(
  ctx: CanvasRenderingContext2D,
  palette: FloorBattleAtmospherePalette,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  width: number,
  height: number,
  clampHalfX: number,
  clampHalfY: number,
  baseAlpha: number,
  breath: number,
): void {
  // Keep vertical Boss rings strictly inside ExploreScene Phase I altar apex (+/-76 @720p)
  // and resolveBattleBannerBottomY(h), while preserving Art R8-B horizontal radii (1.085 / 1.12)
  // and compressing proportionally inside [0, width] x [0, height] (including half-stroke width) on tight viewports.
  const maxAuraX = clampHalfX - 2.1 * 0.5;
  const maxAuraY = clampHalfY - 2.1 * 0.5;
  const maxCompX = clampHalfX - 1.05 * 0.5;
  const maxCompY = clampHalfY - 1.05 * 0.5;

  let auraRx: number;
  let companionRx: number;
  if (outerRx * 1.12 <= maxAuraX) {
    auraRx = outerRx * 1.12;
    companionRx = outerRx * 1.085;
  } else if (maxAuraX > outerRx) {
    const spanX = maxAuraX - outerRx;
    companionRx = outerRx + spanX * (0.085 / 0.12);
    auraRx = maxAuraX;
  } else if (maxAuraX > 0) {
    auraRx = maxAuraX;
    companionRx = maxAuraX * (1.085 / 1.12);
  } else {
    auraRx = 0;
    companionRx = maxCompX > 0 ? Math.min(outerRx * 1.085, maxCompX) : 0;
  }

  let auraRy: number;
  let companionRy: number;
  if (outerRy * 1.185 <= maxAuraY) {
    auraRy = outerRy * 1.185;
    companionRy = outerRy * 1.13;
  } else if (maxAuraY > outerRy) {
    const spanY = maxAuraY - outerRy;
    companionRy = outerRy + spanY * (0.13 / 0.185);
    auraRy = maxAuraY;
  } else if (maxAuraY > 0) {
    auraRy = maxAuraY;
    companionRy = maxAuraY * (1.13 / 1.185);
  } else {
    auraRy = 0;
    companionRy = maxCompY > 0 ? Math.min(outerRy * 1.13, maxCompY) : 0;
  }

  // 1. Refined ceremonial double-ring outer aura rim
  if (auraRx > 0 && auraRy > 0) {
    ctx.save();
    try {
      setGlobalAlphaSafe(ctx, baseAlpha * breath);
      ctx.strokeStyle = palette.bossOuterRim;
      ctx.lineWidth = 2.1;
      traceEllipseSafe(ctx, cx, cy, auraRx, auraRy);
      ctx.stroke();
    } finally {
      ctx.restore();
    }
  }

  if (companionRx > 0 && companionRy > 0) {
    ctx.strokeStyle = palette.bossInnerAccent;
    ctx.lineWidth = 1.05;
    traceEllipseSafe(ctx, cx, cy, companionRx, companionRy);
    ctx.stroke();
  }

  // 2. Four floor-distinct Eastern architectural corner altar brackets framing the boss stage perimeter
  traceFloorBossCornerBrackets(
    ctx,
    palette.floor,
    palette.bossInnerAccent,
    cx,
    cy,
    outerRx,
    outerRy,
    width,
    height,
  );

  // 3. Four cardinal ceremonial finial diamonds seated cleanly between Phase I altar (+/-76)
  //    & E/W vertex brackets (+/-374) and Phase II (+/-84) / Charge Halo (+/-88) / 5F tier3Rx,
  //    while monotonically clamping inside resolveBattleBannerBottomY(h).
  const finRx = Math.max(3.5, Math.min(4.6, outerRx * 0.0145));
  const finRy = Math.max(1.6, Math.min(1.75, outerRy * 0.029));
  const minFinOffsetY = auraRy + finRy + 1.5;
  let finOffsetY = Math.max(outerRy * 1.3065, minFinOffsetY);
  const bannerHeadroom = resolveBattleBannerBottomY(height) - cy;
  const maxSafeFinOffsetY = Math.max(minFinOffsetY, bannerHeadroom - finRy - 0.4);
  if (finOffsetY > maxSafeFinOffsetY) {
    finOffsetY = maxSafeFinOffsetY;
  }
  const maxCanvasHalfX = Math.min(cx - 1, width - cx - 1);
  const maxCanvasHalfY = Math.min(cy - 1, height - cy - 1);
  const maxCanvasFinOffsetY = maxCanvasHalfY - finRy;
  const targetEwFinRx = Math.max(3.5, Math.min(5.2, outerRx * 0.0155));
  const ewFinRy = Math.max(1.5, Math.min(1.85, outerRy * 0.03));
  const targetFinOffsetX = Math.max(outerRx * 1.155, auraRx + targetEwFinRx + 1.5);
  ctx.fillStyle = palette.bossFinialFill;
  // Guard N/S finials against canvas vertical [1, height - 1] & horizontal [1, width - 1] bounds,
  // pulling inward or compacting cleanly clear of Boss aura (auraRy + 1.5), or omitting when headroom < 2.0px.
  if (maxCanvasHalfX >= finRx) {
    if (finOffsetY <= maxCanvasFinOffsetY) {
      fillDiamond(ctx, cx, cy - finOffsetY, finRx, finRy);
      fillDiamond(ctx, cx, cy + finOffsetY, finRx, finRy);
    } else if (maxCanvasFinOffsetY >= minFinOffsetY) {
      fillDiamond(ctx, cx, cy - maxCanvasFinOffsetY, finRx, finRy);
      fillDiamond(ctx, cx, cy + maxCanvasFinOffsetY, finRx, finRy);
    } else {
      const minNsEdge = auraRy + 1.5;
      const availH = maxCanvasHalfY - minNsEdge;
      if (availH >= 2.0) {
        const compactFinRy = Math.min(finRy, availH * 0.5);
        const compactFinOffsetY = minNsEdge + availH * 0.5;
        fillDiamond(ctx, cx, cy - compactFinOffsetY, finRx, compactFinRy);
        fillDiamond(ctx, cx, cy + compactFinOffsetY, finRx, compactFinRy);
      }
    }
  }

  // Guard E/W finials against Boss aura outer raster edge (auraRx + 1.40),
  // 5F tier3Rx inner raster edge (tier3BoundRx - 1.175), and canvas bounds [1, width - 1] x [1, height - 1],
  // while keeping 1280x720 and 1024x640 desktop geometry bit-identical.
  const ewSafePad = 1.0;
  const minEwEdge = auraRx + 1.4 + ewSafePad;
  const tier3BoundRx = Math.min(outerRx * 1.18, clampHalfX - 1.65 * 0.5);
  const maxEwEdge = Math.min(tier3BoundRx - 1.175 - ewSafePad, maxCanvasHalfX);
  if (maxCanvasHalfY >= ewFinRy) {
    if (
      targetFinOffsetX - targetEwFinRx >= minEwEdge &&
      targetFinOffsetX + targetEwFinRx <= maxEwEdge
    ) {
      fillDiamond(ctx, cx - targetFinOffsetX, cy, targetEwFinRx, ewFinRy);
      fillDiamond(ctx, cx + targetFinOffsetX, cy, targetEwFinRx, ewFinRy);
    } else {
      const availW = maxEwEdge - minEwEdge;
      if (availW >= 2.4) {
        const compactEwFinRx = Math.min(targetEwFinRx, availW * 0.5);
        const compactFinOffsetX = minEwEdge + availW * 0.5;
        fillDiamond(ctx, cx - compactFinOffsetX, cy, compactEwFinRx, ewFinRy);
        fillDiamond(ctx, cx + compactFinOffsetX, cy, compactEwFinRx, ewFinRy);
      }
    }
  }
}

/**
 * Traces one floor-distinct monochrome mote silhouette centered at `(mx, my)` with radius `r`:
 * - 1F (`courtyard`): 4-vertex symmetric vertical lantern ember diamond.
 * - 2F (`cloister`): 5-vertex asymmetric beveled vertical broken-stele shard.
 * - 3F (`seal_court`): 8-vertex chamfered square bronze incense-ash seal stamp.
 * - 4F (`aqueduct`): 4-vertex asymmetric horizontal streamlined water-drop kite.
 * - 5F (`bell_gallery`): 6-vertex concave crescent moon harmonic chime shard.
 */
function traceFloorAmbientMotePath(
  ctx: CanvasRenderingContext2D,
  floor: FloorNumber,
  mx: number,
  my: number,
  r: number,
): void {
  ctx.beginPath();
  switch (floor) {
    case 1: {
      const rx = r * 0.72;
      const ry = r * 1.15;
      ctx.moveTo(mx, my - ry);
      ctx.lineTo(mx + rx, my);
      ctx.lineTo(mx, my + ry);
      ctx.lineTo(mx - rx, my);
      break;
    }
    case 2: {
      ctx.moveTo(mx - r * 0.45, my - r * 1.15);
      ctx.lineTo(mx + r * 0.52, my - r * 0.72);
      ctx.lineTo(mx + r * 0.36, my + r * 0.68);
      ctx.lineTo(mx - r * 0.08, my + r * 1.18);
      ctx.lineTo(mx - r * 0.56, my + r * 0.34);
      break;
    }
    case 3: {
      const s = r * 0.92;
      const c = r * 0.34;
      const sc = s - c;
      ctx.moveTo(mx - sc, my - s);
      ctx.lineTo(mx + sc, my - s);
      ctx.lineTo(mx + s, my - sc);
      ctx.lineTo(mx + s, my + sc);
      ctx.lineTo(mx + sc, my + s);
      ctx.lineTo(mx - sc, my + s);
      ctx.lineTo(mx - s, my + sc);
      ctx.lineTo(mx - s, my - sc);
      break;
    }
    case 4: {
      ctx.moveTo(mx + r * 1.28, my);
      ctx.lineTo(mx - r * 0.36, my + r * 0.68);
      ctx.lineTo(mx - r * 0.92, my);
      ctx.lineTo(mx - r * 0.36, my - r * 0.68);
      break;
    }
    case 5: {
      ctx.moveTo(mx + r * 0.42, my - r * 1.12);
      ctx.lineTo(mx - r * 0.62, my - r * 0.56);
      ctx.lineTo(mx - r * 0.62, my + r * 0.56);
      ctx.lineTo(mx + r * 0.42, my + r * 1.12);
      ctx.lineTo(mx - r * 0.06, my + r * 0.38);
      ctx.lineTo(mx - r * 0.06, my - r * 0.38);
      break;
    }
  }
  ctx.closePath();
}

/**
 * Draws six restrained, floor-distinct procedural ambient motes drifting slowly through the
 * outer shadow perimeter band of the battle dais (strictly animated-only, zero heap allocations,
 * strictly bounded to `[1, width - 1] x [1, height - 1]` and clear of top banner, central unit
 * standing zones, Boss corner brackets, and `L <= 0.045` multi-layer luminance ceiling).
 */
function drawFloorAmbientDaisMotes(
  ctx: CanvasRenderingContext2D,
  floor: FloorNumber,
  cx: number,
  cy: number,
  outerRx: number,
  outerRy: number,
  width: number,
  height: number,
  safeElapsed: number,
  baseAlpha: number,
): void {
  if (
    outerRx < MOTE_MIN_OUTER_RX ||
    outerRy < MOTE_MIN_OUTER_RY ||
    width < 64 ||
    height < 48 ||
    cx < 0 ||
    cx > width ||
    cy < 0 ||
    cy > height ||
    outerRx > width ||
    outerRy > height
  ) {
    return;
  }

  const moteFill = FLOOR_AMBIENT_MOTE_FILLS[floor];
  const rawCycle = (safeElapsed % MOTE_PERIOD_SEC) / MOTE_PERIOD_SEC;
  const wrappedCycle = rawCycle < 0 ? rawCycle + 1 : rawCycle;
  const cyclePhase = wrappedCycle >= 1 ? 0 : wrappedCycle;

  const sizeScaleRaw = Math.min(outerRx / 220, outerRy / 50);
  const sizeScale = sizeScaleRaw < 0.85 ? 0.85 : sizeScaleRaw > 1.06 ? 1.06 : sizeScaleRaw;
  const driftX = Math.min(outerRx * 0.03, 9);
  const driftY = Math.min(outerRy * 0.055, 3.4);

  const safePadX = width > 4 ? 1 : 0;
  const topBannerClearY =
    height >= 200 ? Math.min(64, Math.max(48, Math.round(height * 0.12))) : 1;
  const safeMinYBase = height > 4 ? topBannerClearY : 0;
  const safeMaxYBase = height > 4 ? height - 1 : height;

  ctx.save();
  try {
    ctx.fillStyle = moteFill;

    for (let i = 0; i < AMBIENT_DAIS_MOTE_SLOTS.length; i += 1) {
      const slot = AMBIENT_DAIS_MOTE_SLOTS[i]!;
      const pRaw = cyclePhase + slot.phaseOffset;
      const p = pRaw >= 1 ? pRaw - 1 : pRaw;
      const r = slot.radius * sizeScale;
      const padR = r * 1.32;

      const minX = safePadX + padR;
      const maxX = width - safePadX - padR;
      const minY = safeMinYBase + padR;
      const maxY = safeMaxYBase - padR;
      if (maxX <= minX || maxY <= minY) {
        continue;
      }

      const wave = Math.sin(TWO_PI * p);
      const linearCentered = p - 0.5;
      let dx = 0;
      let dy = 0;
      let alphaScale = 0.85;

      switch (floor) {
        case 1:
          dx = slot.swaySign * driftX * 0.42 * wave;
          dy = -linearCentered * (driftY * 2);
          alphaScale = 0.08 + 0.84 * Math.sin(Math.PI * p);
          break;
        case 2:
          dx = slot.swaySign * driftX * 0.32 * wave;
          dy = linearCentered * (driftY * 2);
          alphaScale = 0.08 + 0.84 * Math.sin(Math.PI * p);
          break;
        case 3:
          dx = slot.swaySign * driftX * 0.78 * wave;
          dy = driftY * 0.62 * Math.sin(TWO_PI * p * 2);
          alphaScale = 0.46 + 0.44 * (0.5 + 0.5 * Math.cos(TWO_PI * p));
          break;
        case 4:
          dx = linearCentered * (driftX * 2);
          dy = -slot.swaySign * driftY * 0.75 * Math.sin(Math.PI * p);
          alphaScale = 0.08 + 0.84 * Math.sin(Math.PI * p);
          break;
        case 5:
          dx = slot.swaySign * driftX * (0.35 * wave + 0.25 * Math.sin(TWO_PI * p * 2));
          dy = -linearCentered * (driftY * 2);
          alphaScale = 0.08 + 0.84 * Math.sin(Math.PI * p);
          break;
      }

      const rawX = cx + slot.u * outerRx + dx;
      const rawY = cy + slot.v * outerRy + dy;
      const mx = rawX < minX ? minX : rawX > maxX ? maxX : rawX;
      const my = rawY < minY ? minY : rawY > maxY ? maxY : rawY;

      const nx = (mx - cx) / outerRx;
      const ny = (my - cy) / outerRy;
      if (nx * nx + ny * ny < 1.0) {
        continue;
      }

      setGlobalAlphaSafe(ctx, baseAlpha * alphaScale);
      traceFloorAmbientMotePath(ctx, floor, mx, my, r);
      ctx.fill();
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Draws floor-specific procedural architectural geometry and subtle ambient rim accents
 * onto the battle dueling dais (strictly beneath foreground units, plinths, and VFX).
 *
 * Returns `true` if drawn cleanly, or `false` (with zero `ctx.save()` calls) when `ctx`
 * lacks any required Canvas2D primitive or `params` contains invalid/non-positive dimensions.
 */
export function drawFloorBattleDaisAtmosphere(
  ctx: CanvasRenderingContext2D,
  params: BattleStageAtmosphereParams,
): boolean {
  if (!hasBattleAtmosphereDrawPrimitives(ctx)) {
    return false;
  }
  if (params === null || params === undefined || typeof params !== 'object') {
    return false;
  }

  let width: unknown;
  let height: unknown;
  let daisCx: unknown;
  let daisCy: unknown;
  let outerRx: unknown;
  let outerRy: unknown;
  let innerRx: unknown;
  let innerRy: unknown;
  let rawFloor: unknown;
  let rawElapsedSec: unknown;
  let rawReducedMotion: unknown;
  let rawReducedStimulus: unknown;
  let rawIsBoss: unknown;
  try {
    width = params.width;
    height = params.height;
    daisCx = params.daisCx;
    daisCy = params.daisCy;
    outerRx = params.outerRx;
    outerRy = params.outerRy;
    innerRx = params.innerRx;
    innerRy = params.innerRy;
    rawFloor = params.floor;
    rawElapsedSec = params.elapsedSec;
    rawReducedMotion = params.reducedMotion;
    rawReducedStimulus = params.reducedStimulus;
    rawIsBoss = params.isBoss;
  } catch {
    return false;
  }
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    typeof daisCx !== 'number' ||
    typeof daisCy !== 'number' ||
    typeof outerRx !== 'number' ||
    typeof outerRy !== 'number' ||
    typeof innerRx !== 'number' ||
    typeof innerRy !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(daisCx) ||
    !Number.isFinite(daisCy) ||
    !Number.isFinite(outerRx) ||
    !Number.isFinite(outerRy) ||
    !Number.isFinite(innerRx) ||
    !Number.isFinite(innerRy) ||
    width <= 0 ||
    height <= 0 ||
    outerRx <= 0 ||
    outerRy <= 0 ||
    innerRx <= 0 ||
    innerRy <= 0
  ) {
    return false;
  }

  // Reject extreme finite radii/origins whose scaled outer bounds (including Boss finials) would overflow IEEE-754 finite space.
  const boundRx = Math.max(outerRx * 1.28, outerRx * 1.18 + 16, 28);
  const boundRy = Math.max(outerRy * 1.45, outerRy * 1.24 + 16, 28);
  if (
    !Number.isFinite(boundRx) ||
    !Number.isFinite(boundRy) ||
    !Number.isFinite(daisCx + boundRx) ||
    !Number.isFinite(daisCx - boundRx) ||
    !Number.isFinite(daisCy + boundRy) ||
    !Number.isFinite(daisCy - boundRy)
  ) {
    return false;
  }

  const floor = resolveFloorNumber(rawFloor as number);
  const palette = FLOOR_BATTLE_ATMOSPHERE_PALETTES[floor];
  const safeElapsed =
    typeof rawElapsedSec === 'number' && Number.isFinite(rawElapsedSec) ? rawElapsedSec : 0;
  const isCalm = rawReducedMotion === true || rawReducedStimulus === true;
  const isBoss = rawIsBoss === true;

  // Clamp effective inner radii below outer radii so inter-ring stonework never inverts.
  const effInnerRx = innerRx < outerRx * 0.92 ? innerRx : outerRx * 0.92;
  const effInnerRy = innerRy < outerRy * 0.92 ? innerRy : outerRy * 0.92;

  // Bound outer normal stonework anchors to viewport edges when the dais itself fits inside the viewport,
  // keeping standard viewports bit-identical while preventing tiny/edge-hugging canvases from overflowing [0, w] x [0, h].
  const maxCanvasHalfX =
    daisCx >= 0 && daisCx <= width ? Math.min(daisCx, width - daisCx) : Number.POSITIVE_INFINITY;
  const maxCanvasHalfY =
    daisCy >= 0 && daisCy <= height ? Math.min(daisCy, height - daisCy) : Number.POSITIVE_INFINITY;
  const clampHalfX = outerRx <= maxCanvasHalfX ? maxCanvasHalfX : Number.POSITIVE_INFINITY;
  const clampHalfY = outerRy <= maxCanvasHalfY ? maxCanvasHalfY : Number.POSITIVE_INFINITY;

  // Subtle slow ambient breathing bounded strictly to [0.80, 1.00] (static 1.00 in calm modes).
  // Modulo period wrapping guarantees finite trig phase even for huge finite elapsedSec values.
  const breathPhase = isCalm ? 0 : (safeElapsed % BREATH_PERIOD_SEC) * BREATH_OMEGA;
  const causticPhase = isCalm ? 0 : (safeElapsed % CAUSTIC_PERIOD_SEC) * CAUSTIC_OMEGA;
  const breath = isCalm ? 1 : 0.8 + 0.2 * (0.5 + 0.5 * Math.sin(breathPhase));
  const causticShiftRad = isCalm ? 0 : 0.032 * Math.sin(causticPhase);
  const baseAlpha = getFiniteGlobalAlpha(ctx);

  ctx.save();
  try {
    setLineCapSafe(ctx, 'round');
    setLineJoinSafe(ctx, 'round');
    setLineDashSafe(ctx, EMPTY_DASH);

    // 1. Subtle floor-tinted elliptical ambient wash beneath architectural stonework
    drawAmbientDaisWash(
      ctx,
      palette,
      daisCx,
      daisCy,
      Math.min(outerRx * 1.18, clampHalfX),
      Math.min(outerRy * 1.24, clampHalfY),
    );

    // 2. Floor-specific architectural identity layer
    switch (floor) {
      case 1:
        drawFloor1CourtyardAtmosphere(
          ctx,
          palette,
          daisCx,
          daisCy,
          outerRx,
          outerRy,
          effInnerRx,
          effInnerRy,
          clampHalfX,
          clampHalfY,
          baseAlpha,
          breath,
        );
        break;
      case 2:
        drawFloor2CloisterAtmosphere(
          ctx,
          palette,
          daisCx,
          daisCy,
          outerRx,
          outerRy,
          effInnerRx,
          effInnerRy,
          clampHalfX,
          clampHalfY,
          baseAlpha,
          breath,
        );
        break;
      case 3:
        drawFloor3SealCourtAtmosphere(
          ctx,
          palette,
          daisCx,
          daisCy,
          outerRx,
          outerRy,
          effInnerRx,
          effInnerRy,
          clampHalfX,
          clampHalfY,
          baseAlpha,
          breath,
        );
        break;
      case 4:
        drawFloor4AqueductAtmosphere(
          ctx,
          palette,
          daisCx,
          daisCy,
          outerRx,
          outerRy,
          effInnerRx,
          effInnerRy,
          clampHalfX,
          clampHalfY,
          baseAlpha,
          breath,
          causticShiftRad,
        );
        break;
      case 5:
        drawFloor5BellGalleryAtmosphere(
          ctx,
          palette,
          daisCx,
          daisCy,
          outerRx,
          outerRy,
          effInnerRx,
          effInnerRy,
          clampHalfX,
          clampHalfY,
          baseAlpha,
          breath,
        );
        break;
    }

    // 2b. Living outer-shadow ambient motes (animated mode only; skipped in calm modes & tiny daises)
    if (!isCalm) {
      drawFloorAmbientDaisMotes(
        ctx,
        floor,
        daisCx,
        daisCy,
        outerRx,
        outerRy,
        width,
        height,
        safeElapsed,
        baseAlpha,
      );
    }

    // 3. Optional ceremonial Boss elevation double-ring & corner altar brackets
    if (isBoss) {
      drawBossCeremonialElevation(
        ctx,
        palette,
        daisCx,
        daisCy,
        outerRx,
        outerRy,
        width,
        height,
        clampHalfX,
        clampHalfY,
        baseAlpha,
        breath,
      );
    }

    setLineDashSafe(ctx, EMPTY_DASH);
  } finally {
    ctx.restore();
  }

  return true;
}
