/**
 * Stateless procedural Canvas2D renderers for Nightcodex (夜谱) WuXing (五行)
 * 4-phase elemental hit choreography:
 *   1. `drawCastSigil` — caster launch sigil at source anchor
 *   2. `drawElementProjectile` — directional elemental travel across stage
 *   3. `drawFireStrike` / `drawWaterStrike` / `drawWoodStrike` / `drawMetalStrike` / `drawEarthStrike`
 *      (+ `drawUltimateSealRing`) — target-localized elemental impact geometry
 *   4. `drawElementResidue` — lingering post-impact ground/air mark
 *
 * Design & performance invariants:
 * - Zero class coupling, zero gameplay logic, zero per-frame heap allocations.
 * - 100% locked `PALETTE.*`, `ELEMENT_COLORS.*`, or Tier-1 registered `WARM_IVORY_GLOW`.
 * - Deterministic procedural geometry only: no non-deterministic RNG, no blur filters,
 *   and no pure white or pure black hex literals.
 * - Metal stays strictly razor-angular (0 `bezierCurveTo` calls across all 4 phases).
 * - Full `reducedMotion` & `reducedStimulus` suppression (0 time-varying rotations/flickers,
 *   fill alpha <= 0.25 & 0% ivory glow in `reducedMotion`, 0.35x ivory glow in `reducedStimulus`).
 * - Safe on minimal Canvas2D mocks lacking `ellipse`, `quadraticCurveTo`, or `bezierCurveTo`.
 */

import type { Point2D } from './coords';
import type { SkillVisualTier } from './fxSkillCatalog';
import {
  ELEMENT_COLORS,
  PALETTE,
  registerAlphaTableHex,
  withAlpha,
  type ElementId,
} from './palette';

export const WARM_IVORY_GLOW = '#FFF6DF';
registerAlphaTableHex(WARM_IVORY_GLOW);

export const REDUCED_STIMULUS_IVORY_FACTOR = 0.35;
const REDUCED_STIMULUS_MOTION_SPEED = 0;
const REDUCED_STIMULUS_FILL_FACTOR = 0.72;
const REDUCED_STIMULUS_STROKE_FACTOR = 0.72;
const RESISTED_FILL_FACTOR = 0.68;
const RESISTED_STROKE_FACTOR = 0.74;
const SUPPRESSED_CORE_FLARE_FACTOR = 0;
const RESIDUE_ONSET_DELAY_MS = 55;
const MAX_PROJECTILE_ARC_CURVATURE = 46;
const MAX_AOE_SWEEP_HALF_BAND = 23;
const MAX_AOE_SWEEP_DOWN_BAND = 32;
const MAX_COLOR_STRING_LEN = 64;

export interface ElementalDrawOptions {
  readonly reducedMotion: boolean;
  readonly reducedStimulus: boolean;
}

export interface ElementalEffectView {
  readonly ageMs: number;
  readonly durationMs: number;
  readonly x: number;
  readonly y: number;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly color: string;
  readonly secondaryColor: string;
  readonly angle: number;
  readonly scale: number;
  readonly seedPhase: number;
  readonly isHeavy: boolean;
  readonly element?: ElementId | null;
  readonly skillTier?: SkillVisualTier;
  readonly isDetonate?: boolean;
  readonly isBackRow?: boolean;
  readonly isCrit?: boolean;
  readonly isDisadvantage?: boolean;
  readonly suppressCoreFlare?: boolean;
  readonly arcCurvature?: number;
  readonly strikeTiltOffsetRad?: number;
  readonly spanX?: number;
  readonly spanY?: number;
}

const OPTS_NORMAL: ElementalDrawOptions = Object.freeze({
  reducedMotion: false,
  reducedStimulus: false,
});
const OPTS_STIMULUS: ElementalDrawOptions = Object.freeze({
  reducedMotion: false,
  reducedStimulus: true,
});
const OPTS_MOTION: ElementalDrawOptions = Object.freeze({
  reducedMotion: true,
  reducedStimulus: false,
});
const OPTS_BOTH: ElementalDrawOptions = Object.freeze({
  reducedMotion: true,
  reducedStimulus: true,
});

const METAL_PROJ_OFFSETS_LIGHT = [-6.5, 6.5] as const;
const METAL_PROJ_OFFSETS_ULT = [-13, 0, 13] as const;
const METAL_PROJ_FAN_LIGHT = [-0.025, 0.025] as const;
const METAL_PROJ_FAN_ULT = [-0.07, 0, 0.07] as const;
const METAL_SLASH_OFFSETS_STD = [-0.56, 0.56] as const;
const METAL_SLASH_OFFSETS_ULT = [-0.62, 0, 0.62] as const;

function assertNever(_value: never): void {
  void _value;
}

function clamp(value: number, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
  if (!Number.isFinite(value)) return safeMin;
  if (value < safeMin) return safeMin;
  if (value > safeMax) return safeMax;
  return value;
}

interface StagedElementalEffect {
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  sourceX: number;
  sourceY: number;
  color: string;
  secondaryColor: string;
  angle: number;
  scale: number;
  seedPhase: number;
  isHeavy: boolean;
  element: ElementId | null;
  skillTier: SkillVisualTier | undefined;
  isDetonate: boolean;
  isBackRow: boolean | undefined;
  isCrit: boolean;
  isDisadvantage: boolean;
  suppressCoreFlare: boolean;
  arcCurvature: number;
  strikeTiltOffsetRad: number;
  spanX: number;
  spanY: number;
}

const STAGED_EFFECT: StagedElementalEffect = {
  ageMs: Number.NaN,
  durationMs: Number.NaN,
  x: Number.NaN,
  y: Number.NaN,
  sourceX: Number.NaN,
  sourceY: Number.NaN,
  color: '',
  secondaryColor: '',
  angle: 0,
  scale: Number.NaN,
  seedPhase: 0,
  isHeavy: false,
  element: null,
  skillTier: undefined,
  isDetonate: false,
  isBackRow: undefined,
  isCrit: false,
  isDisadvantage: false,
  suppressCoreFlare: false,
  arcCurvature: 0,
  strikeTiltOffsetRad: 0,
  spanX: Number.NaN,
  spanY: Number.NaN,
};

const STAGED_CTX_CAPS = {
  hasBezier: false,
  hasQuad: false,
};

function readElementalDrawOptions(opts: unknown): ElementalDrawOptions | null {
  if (opts === OPTS_NORMAL) return OPTS_NORMAL;
  if (opts === OPTS_STIMULUS) return OPTS_STIMULUS;
  if (opts === OPTS_MOTION) return OPTS_MOTION;
  if (opts === OPTS_BOTH) return OPTS_BOTH;
  if (!opts || typeof opts !== 'object') {
    return null;
  }
  let reducedMotion: unknown;
  let reducedStimulus: unknown;
  try {
    reducedMotion = (opts as ElementalDrawOptions).reducedMotion;
    reducedStimulus = (opts as ElementalDrawOptions).reducedStimulus;
  } catch {
    return null;
  }
  return getElementalDrawOptions(Boolean(reducedMotion), Boolean(reducedStimulus));
}

function stageElementalEffect(effect: unknown): boolean {
  if (!effect || typeof effect !== 'object') {
    return false;
  }
  const raw = effect as ElementalEffectView;
  let rawAgeMs: unknown;
  let rawDurationMs: unknown;
  let rawX: unknown;
  let rawY: unknown;
  let rawSourceX: unknown;
  let rawSourceY: unknown;
  let rawColor: unknown;
  let rawSecondaryColor: unknown;
  let rawAngle: unknown;
  let rawScale: unknown;
  let rawSeedPhase: unknown;
  let rawIsHeavy: unknown;
  let rawElement: unknown;
  let rawSkillTier: unknown;
  let rawIsDetonate: unknown;
  let rawIsBackRow: unknown;
  let rawIsCrit: unknown;
  let rawIsDisadvantage: unknown;
  let rawSuppressCoreFlare: unknown;
  let rawArcCurvature: unknown;
  let rawStrikeTiltOffsetRad: unknown;
  let rawSpanX: unknown;
  let rawSpanY: unknown;
  try {
    rawAgeMs = raw.ageMs;
    rawDurationMs = raw.durationMs;
    rawX = raw.x;
    rawY = raw.y;
    rawSourceX = raw.sourceX;
    rawSourceY = raw.sourceY;
    rawColor = raw.color;
    rawSecondaryColor = raw.secondaryColor;
    rawAngle = raw.angle;
    rawScale = raw.scale;
    rawSeedPhase = raw.seedPhase;
    rawIsHeavy = raw.isHeavy;
    rawElement = raw.element;
    rawSkillTier = raw.skillTier;
    rawIsDetonate = raw.isDetonate;
    rawIsBackRow = raw.isBackRow;
    rawIsCrit = raw.isCrit;
    rawIsDisadvantage = raw.isDisadvantage;
    rawSuppressCoreFlare = raw.suppressCoreFlare;
    rawArcCurvature = raw.arcCurvature;
    rawStrikeTiltOffsetRad = raw.strikeTiltOffsetRad;
    rawSpanX = raw.spanX;
    rawSpanY = raw.spanY;
  } catch {
    return false;
  }

  STAGED_EFFECT.ageMs =
    typeof rawAgeMs === 'number' && Number.isFinite(rawAgeMs) ? rawAgeMs : Number.NaN;
  STAGED_EFFECT.durationMs =
    typeof rawDurationMs === 'number' && Number.isFinite(rawDurationMs)
      ? rawDurationMs
      : Number.NaN;
  STAGED_EFFECT.x = typeof rawX === 'number' && Number.isFinite(rawX) ? rawX : Number.NaN;
  STAGED_EFFECT.y = typeof rawY === 'number' && Number.isFinite(rawY) ? rawY : Number.NaN;
  STAGED_EFFECT.sourceX =
    typeof rawSourceX === 'number' && Number.isFinite(rawSourceX) ? rawSourceX : Number.NaN;
  STAGED_EFFECT.sourceY =
    typeof rawSourceY === 'number' && Number.isFinite(rawSourceY) ? rawSourceY : Number.NaN;
  STAGED_EFFECT.color =
    typeof rawColor === 'string' && rawColor.length <= MAX_COLOR_STRING_LEN ? rawColor : '';
  STAGED_EFFECT.secondaryColor =
    typeof rawSecondaryColor === 'string' && rawSecondaryColor.length <= MAX_COLOR_STRING_LEN
      ? rawSecondaryColor
      : '';
  STAGED_EFFECT.angle =
    typeof rawAngle === 'number' && Number.isFinite(rawAngle) ? rawAngle : 0;
  STAGED_EFFECT.scale =
    typeof rawScale === 'number' && Number.isFinite(rawScale) ? rawScale : Number.NaN;
  STAGED_EFFECT.seedPhase =
    typeof rawSeedPhase === 'number' && Number.isFinite(rawSeedPhase) ? rawSeedPhase : 0;
  STAGED_EFFECT.isHeavy = rawIsHeavy === true;
  STAGED_EFFECT.element = isValidElementId(rawElement) ? rawElement : null;
  STAGED_EFFECT.skillTier =
    rawSkillTier === 'light' || rawSkillTier === 'heavy' || rawSkillTier === 'ultimate'
      ? rawSkillTier
      : undefined;
  STAGED_EFFECT.isDetonate = rawIsDetonate === true;
  STAGED_EFFECT.isBackRow = typeof rawIsBackRow === 'boolean' ? rawIsBackRow : undefined;
  STAGED_EFFECT.isCrit = rawIsCrit === true;
  STAGED_EFFECT.isDisadvantage = rawIsDisadvantage === true;
  STAGED_EFFECT.suppressCoreFlare = rawSuppressCoreFlare === true;
  STAGED_EFFECT.arcCurvature =
    typeof rawArcCurvature === 'number' && Number.isFinite(rawArcCurvature) ? rawArcCurvature : 0;
  STAGED_EFFECT.strikeTiltOffsetRad =
    typeof rawStrikeTiltOffsetRad === 'number' && Number.isFinite(rawStrikeTiltOffsetRad)
      ? rawStrikeTiltOffsetRad
      : 0;
  STAGED_EFFECT.spanX =
    typeof rawSpanX === 'number' && Number.isFinite(rawSpanX) ? rawSpanX : Number.NaN;
  STAGED_EFFECT.spanY =
    typeof rawSpanY === 'number' && Number.isFinite(rawSpanY) ? rawSpanY : Number.NaN;
  return true;
}

function isValidStagedTimedEffect(effect: StagedElementalEffect): boolean {
  return (
    Number.isFinite(effect.x) &&
    Number.isFinite(effect.y) &&
    Number.isFinite(effect.ageMs) &&
    effect.ageMs >= 0 &&
    Number.isFinite(effect.durationMs) &&
    effect.durationMs > 0 &&
    effect.ageMs < effect.durationMs &&
    Number.isFinite(effect.scale) &&
    effect.scale > 0
  );
}

function isValidStagedStrikeInput(
  effect: StagedElementalEffect,
  t: number,
  e: number,
  alpha: number,
): boolean {
  return (
    Number.isFinite(effect.x) &&
    Number.isFinite(effect.y) &&
    Number.isFinite(effect.durationMs) &&
    effect.durationMs > 0 &&
    Number.isFinite(effect.scale) &&
    effect.scale > 0 &&
    Number.isFinite(t) &&
    Number.isFinite(e) &&
    Number.isFinite(alpha) &&
    alpha > 0.01
  );
}

function computeStrikeElevationTilt(
  x: number,
  y: number,
  sourceX: number,
  sourceY: number,
  angle: number,
): number {
  if (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(sourceX) &&
    Number.isFinite(sourceY)
  ) {
    const dx = x - sourceX;
    const dy = y - sourceY;
    if (Math.hypot(dx, dy) >= 1) {
      return Math.atan2(dy, Math.max(1, Math.abs(dx))) * 0.25;
    }
  }
  const safeAngle = Number.isFinite(angle) ? angle : 0;
  const cosA = Math.cos(safeAngle);
  const sinA = Math.sin(safeAngle);
  return Math.atan2(sinA, Math.max(0.001, Math.abs(cosA))) * 0.25;
}

function resolveStrikeTiltOffset(
  strikeTiltOffsetRad: number,
  opts: ElementalDrawOptions,
): number {
  if (
    opts.reducedMotion ||
    opts.reducedStimulus ||
    !Number.isFinite(strikeTiltOffsetRad) ||
    strikeTiltOffsetRad === 0
  ) {
    return 0;
  }
  return clamp(strikeTiltOffsetRad, -Math.PI * 0.5, Math.PI * 0.5);
}

export function isResistedStrike(effect: ElementalEffectView): boolean {
  if (!effect || typeof effect !== 'object') {
    return false;
  }
  try {
    return effect.isDisadvantage === true && effect.isCrit !== true;
  } catch {
    return false;
  }
}

export function isAdvantageStrike(effect: ElementalEffectView): boolean {
  if (!effect || typeof effect !== 'object') {
    return false;
  }
  try {
    return (
      effect.isHeavy === true &&
      effect.isDisadvantage !== true &&
      effect.isCrit !== true &&
      effect.color === PALETTE.amberBright
    );
  } catch {
    return false;
  }
}

/**
 * Stroke-only backward-facing blunt deflection bar + twin rebound splinter ticks on the
 * incoming side for resisted (`isDisadvantage`) strikes. Skipped for plain `light` and
 * unspecified-tier non-heavy, non-detonate strikes where `BattleVfxDirector` spawns a
 * dedicated `resisted_deflect` StageEffect (avoiding double-stacked deflection bars and
 * preserving Lever-1 stroke parity).
 * Pure scalar cos/sin (0 save/restore, 0 rotate, 0 fills/arcs/curves, 0 #FFF6DF);
 * geometry frozen via safeE/geomT in calm modes.
 */
function drawResistedFractureAccent(
  ctx: CanvasRenderingContext2D,
  resisted: boolean,
  skillTier: SkillVisualTier | undefined,
  isHeavy: boolean,
  isDetonate: boolean,
  backRow: boolean,
  scale: number,
  dirAngle: number,
  safeT: number,
  safeE: number,
  safeAlpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !resisted ||
    ((skillTier === undefined || skillTier === 'light') && !isHeavy && !isDetonate)
  ) {
    return;
  }
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const geomT = calm ? 0.45 : safeT;
  const sClamp = Math.min(backRow ? 0.9 : 1.2, scale);
  const strokeMul = !rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const fx = Math.cos(dirAngle);
  const fy = Math.sin(dirAngle);
  const px = -fy;
  const py = fx;
  const r = Math.min(backRow ? 26 : 36, (20 + 10 * safeE) * sClamp);

  const barBack = -0.44 * r;
  const barTipBack = -0.58 * r;
  const barShoulderW = 0.34 * r;
  const barHalfW = 0.56 * r;
  const tickStartF = -0.3 * r;
  const tickEndF = -0.78 * r;
  const tickStartP = 0.24 * r;
  const tickEndP = 0.48 * r;

  ctx.beginPath();
  // Blunt backward-facing deflection stop-bar across the incoming face
  ctx.moveTo(fx * barTipBack - px * barHalfW, fy * barTipBack - py * barHalfW);
  ctx.lineTo(fx * barBack - px * barShoulderW, fy * barBack - py * barShoulderW);
  ctx.lineTo(fx * barBack + px * barShoulderW, fy * barBack + py * barShoulderW);
  ctx.lineTo(fx * barTipBack + px * barHalfW, fy * barTipBack + py * barHalfW);
  // Twin glancing rebound splinter ticks on the incoming side
  ctx.moveTo(fx * tickStartF + px * tickStartP, fy * tickStartF + py * tickStartP);
  ctx.lineTo(fx * tickEndF + px * tickEndP, fy * tickEndF + py * tickEndP);
  ctx.moveTo(fx * tickStartF - px * tickStartP, fy * tickStartF - py * tickStartP);
  ctx.lineTo(fx * tickEndF - px * tickEndP, fy * tickEndF - py * tickEndP);

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.3 : 0.72 * strokeMul));
  ctx.lineWidth = Math.max(2.0, 3.4 * (1 - geomT * 0.35));
  ctx.stroke();

  ctx.strokeStyle = withAlpha(PALETTE.textSecondary, safeAlpha * (rm ? 0.34 : 0.62 * strokeMul));
  ctx.lineWidth = Math.max(1.0, 1.7 * (1 - geomT * 0.35));
  ctx.stroke();
}

/**
 * Stroke-only forward-piercing breakthrough chevron (`>`) + twin asymmetric exit breach rays
 * (`dirAngle ± 0.38 rad`) for elemental advantage strikes. Pure scalar cos/sin (0 save/restore,
 * 0 rotate, 0 fills/arcs/curves, 0 #FFF6DF); strictly HUD-capped and frozen in calm modes.
 */
function drawAdvantageBreakthroughAccent(
  ctx: CanvasRenderingContext2D,
  isAdvantage: boolean,
  backRow: boolean,
  scale: number,
  dirAngle: number,
  safeT: number,
  safeE: number,
  safeAlpha: number,
  opts: ElementalDrawOptions,
): void {
  if (!isAdvantage) {
    return;
  }
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const geomT = calm ? 0.45 : safeT;
  const sClamp = Math.min(backRow ? 0.9 : 1.2, scale);
  const strokeMul = !rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const fx = Math.cos(dirAngle);
  const fy = Math.sin(dirAngle);
  const px = -fy;
  const py = fx;
  const r = Math.min(backRow ? 34 : 54, (24 + 14 * safeE) * sClamp);

  const chevBack = 0.28 * r;
  const chevTip = 0.94 * r;
  const chevWing = 0.56 * r;
  const cosP = Math.cos(dirAngle + 0.38);
  const sinP = Math.sin(dirAngle + 0.38);
  const cosM = Math.cos(dirAngle - 0.38);
  const sinM = Math.sin(dirAngle - 0.38);

  ctx.beginPath();
  // Forward-piercing breakthrough chevron (>)
  ctx.moveTo(fx * chevBack + px * chevWing, fy * chevBack + py * chevWing);
  ctx.lineTo(fx * chevTip, fy * chevTip);
  ctx.lineTo(fx * chevBack - px * chevWing, fy * chevBack - py * chevWing);
  // Twin asymmetric exit breach rays (dirAngle ± 0.38 rad)
  ctx.moveTo(cosP * (r * 0.48), sinP * (r * 0.48));
  ctx.lineTo(cosP * r, sinP * r);
  ctx.moveTo(cosM * (r * 0.44), sinM * (r * 0.44));
  ctx.lineTo(cosM * (r * 0.86), sinM * (r * 0.86));

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.32 : 0.86 * strokeMul));
  ctx.lineWidth = Math.max(2.2, 4.0 * (1 - geomT * 0.35));
  ctx.stroke();

  ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.42 : 0.9 * strokeMul));
  ctx.lineWidth = Math.max(1.1, 2.0 * (1 - geomT * 0.35));
  ctx.stroke();
}

/**
 * Subtle stroke-only twin forward piercing-notch accents tying advantage Phase 4 residue to the
 * Phase 3 breakthrough silhouette (0 fills, 0 arcs/curves, 0 #FFF6DF, bounded <= 32 / 48).
 */
function drawAdvantageResidueNotches(
  ctx: CanvasRenderingContext2D,
  isAdvantageResidue: boolean,
  dirAngle: number,
  backRow: boolean,
  s: number,
  e: number,
  geomT: number,
  alpha: number,
  strokeMul: number,
  rm: boolean,
  rmAlpha: number,
): void {
  if (!isAdvantageResidue) {
    return;
  }
  const fx = Math.cos(dirAngle);
  const fy = Math.sin(dirAngle);
  const px = -fy;
  const py = fx;
  const r = Math.min(backRow ? 32 : 48, (18 + 10 * e) * s);

  ctx.beginPath();
  // Upper forward piercing notch
  ctx.moveTo(fx * (0.42 * r) + px * (0.34 * r), fy * (0.42 * r) + py * (0.34 * r));
  ctx.lineTo(fx * (0.86 * r) + px * (0.18 * r), fy * (0.86 * r) + py * (0.18 * r));
  ctx.lineTo(fx * (0.58 * r) + px * (0.08 * r), fy * (0.58 * r) + py * (0.08 * r));
  // Lower forward piercing notch
  ctx.moveTo(fx * (0.36 * r) - px * (0.32 * r), fy * (0.36 * r) - py * (0.32 * r));
  ctx.lineTo(fx * (0.78 * r) - px * (0.16 * r), fy * (0.78 * r) - py * (0.16 * r));
  ctx.lineTo(fx * (0.52 * r) - px * (0.06 * r), fy * (0.52 * r) - py * (0.06 * r));

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  if (rm) {
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmAlpha * 0.65);
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, rmAlpha * 0.85);
    ctx.lineWidth = 1.2;
    ctx.stroke();
  } else {
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.64 * strokeMul);
    ctx.lineWidth = Math.max(1.8, 2.8 * (1 - geomT * 0.35));
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.76 * strokeMul);
    ctx.lineWidth = Math.max(0.9, 1.4 * (1 - geomT * 0.35));
    ctx.stroke();
  }
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

function easeOutQuad(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u;
}

function easeInOutQuad(t: number): number {
  const c = clamp(t, 0, 1);
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) * 0.5;
}

/**
 * Runtime own-property guard validating that an unknown input is a canonical WuXing ElementId
 * (rejects prototype keys such as `'__proto__'`, `'constructor'`, and `'toString'`).
 */
export function isValidElementId(value: unknown): value is ElementId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(ELEMENT_COLORS, value)
  );
}

/**
 * Returns one of 4 frozen singleton option objects (zero per-frame allocation).
 */
export function getElementalDrawOptions(
  reducedMotion: boolean,
  reducedStimulus: boolean,
): ElementalDrawOptions {
  if (reducedMotion) {
    return reducedStimulus ? OPTS_BOTH : OPTS_MOTION;
  }
  return reducedStimulus ? OPTS_STIMULUS : OPTS_NORMAL;
}

export function isBackRowX(x: number): boolean {
  return Number.isFinite(x) && (x <= 320 || x >= 900);
}

export function targetRowScale(pos: Point2D): number {
  if (!pos || typeof pos !== 'object') {
    return 1;
  }
  let x: unknown;
  try {
    x = pos.x;
  } catch {
    return 1;
  }
  return isBackRowX(x as number) ? 0.74 : 1;
}

export function resolveIvoryAlpha(baseAlpha: number, opts: ElementalDrawOptions): number {
  if (!Number.isFinite(baseAlpha) || baseAlpha <= 0) {
    return 0;
  }
  const safeOpts = readElementalDrawOptions(opts);
  if (safeOpts === null || safeOpts.reducedMotion) {
    return 0;
  }
  const safeAlpha = clamp(baseAlpha, 0, 1);
  return safeOpts.reducedStimulus ? safeAlpha * REDUCED_STIMULUS_IVORY_FACTOR : safeAlpha;
}

function hasVfxElementDrawContext(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (!ctx || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  try {
    const ok =
      typeof c.save === 'function' &&
      typeof c.restore === 'function' &&
      typeof c.translate === 'function' &&
      typeof c.rotate === 'function' &&
      typeof c.scale === 'function' &&
      typeof c.beginPath === 'function' &&
      typeof c.moveTo === 'function' &&
      typeof c.lineTo === 'function' &&
      typeof c.closePath === 'function' &&
      typeof c.arc === 'function' &&
      typeof c.stroke === 'function' &&
      typeof c.fill === 'function';
    if (!ok) {
      return false;
    }
    const hasBezier = typeof c.bezierCurveTo === 'function';
    const hasQuad = typeof c.quadraticCurveTo === 'function';
    // Probe optional ellipse getter so hostile/revoked contexts fail closed before ctx.save()
    void c.ellipse;
    STAGED_CTX_CAPS.hasBezier = hasBezier;
    STAGED_CTX_CAPS.hasQuad = hasQuad;
    return true;
  } catch {
    return false;
  }
}

export function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(halfW) ||
    !Number.isFinite(halfH)
  ) {
    return;
  }
  const topY = cy - halfH;
  const bottomY = cy + halfH;
  const leftX = cx - halfW;
  const rightX = cx + halfW;
  if (
    !Number.isFinite(topY) ||
    !Number.isFinite(bottomY) ||
    !Number.isFinite(leftX) ||
    !Number.isFinite(rightX)
  ) {
    return;
  }
  let moveTo: unknown;
  let lineTo: unknown;
  let closePath: unknown;
  try {
    moveTo = ctx.moveTo;
    lineTo = ctx.lineTo;
    closePath = ctx.closePath;
  } catch {
    return;
  }
  if (
    typeof moveTo !== 'function' ||
    typeof lineTo !== 'function' ||
    typeof closePath !== 'function'
  ) {
    return;
  }
  (moveTo as CanvasRenderingContext2D['moveTo']).call(ctx, cx, topY);
  (lineTo as CanvasRenderingContext2D['lineTo']).call(ctx, rightX, cy);
  (lineTo as CanvasRenderingContext2D['lineTo']).call(ctx, cx, bottomY);
  (lineTo as CanvasRenderingContext2D['lineTo']).call(ctx, leftX, cy);
  (closePath as CanvasRenderingContext2D['closePath']).call(ctx);
}

export function traceFourPointStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(outerR) ||
    !Number.isFinite(innerR)
  ) {
    return;
  }
  const topY = cy - outerR;
  const bottomY = cy + outerR;
  const leftX = cx - outerR;
  const rightX = cx + outerR;
  const inTopY = cy - innerR;
  const inBottomY = cy + innerR;
  const inLeftX = cx - innerR;
  const inRightX = cx + innerR;
  if (
    !Number.isFinite(topY) ||
    !Number.isFinite(bottomY) ||
    !Number.isFinite(leftX) ||
    !Number.isFinite(rightX) ||
    !Number.isFinite(inTopY) ||
    !Number.isFinite(inBottomY) ||
    !Number.isFinite(inLeftX) ||
    !Number.isFinite(inRightX)
  ) {
    return;
  }
  let moveTo: unknown;
  let lineTo: unknown;
  let closePath: unknown;
  try {
    moveTo = ctx.moveTo;
    lineTo = ctx.lineTo;
    closePath = ctx.closePath;
  } catch {
    return;
  }
  if (
    typeof moveTo !== 'function' ||
    typeof lineTo !== 'function' ||
    typeof closePath !== 'function'
  ) {
    return;
  }
  const move = moveTo as CanvasRenderingContext2D['moveTo'];
  const line = lineTo as CanvasRenderingContext2D['lineTo'];
  const close = closePath as CanvasRenderingContext2D['closePath'];
  move.call(ctx, cx, topY);
  line.call(ctx, inRightX, inTopY);
  line.call(ctx, rightX, cy);
  line.call(ctx, inRightX, inBottomY);
  line.call(ctx, cx, bottomY);
  line.call(ctx, inLeftX, inBottomY);
  line.call(ctx, leftX, cy);
  line.call(ctx, inLeftX, inTopY);
  close.call(ctx);
}

export function traceLeafShape(
  ctx: CanvasRenderingContext2D,
  halfLen: number,
  curveHalfW: number,
  fallbackHalfW: number,
  hasQuad: boolean,
): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(halfLen) ||
    !Number.isFinite(curveHalfW) ||
    !Number.isFinite(fallbackHalfW)
  ) {
    return;
  }
  let moveTo: unknown;
  let closePath: unknown;
  let quadTo: unknown;
  let lineTo: unknown;
  try {
    moveTo = ctx.moveTo;
    closePath = ctx.closePath;
    if (hasQuad) {
      quadTo = ctx.quadraticCurveTo;
    }
    if (typeof quadTo !== 'function') {
      lineTo = ctx.lineTo;
    }
  } catch {
    return;
  }
  if (typeof moveTo !== 'function' || typeof closePath !== 'function') {
    return;
  }
  const useQuad = typeof quadTo === 'function';
  if (!useQuad && typeof lineTo !== 'function') {
    return;
  }
  (moveTo as CanvasRenderingContext2D['moveTo']).call(ctx, -halfLen, 0);
  if (useQuad) {
    const quad = quadTo as CanvasRenderingContext2D['quadraticCurveTo'];
    quad.call(ctx, 0, -curveHalfW, halfLen, 0);
    quad.call(ctx, 0, curveHalfW, -halfLen, 0);
  } else {
    const line = lineTo as CanvasRenderingContext2D['lineTo'];
    line.call(ctx, 0, -fallbackHalfW);
    line.call(ctx, halfLen, 0);
    line.call(ctx, 0, fallbackHalfW);
  }
  (closePath as CanvasRenderingContext2D['closePath']).call(ctx);
}

export function traceWoodRibbon(
  ctx: CanvasRenderingContext2D,
  tailX: number,
  headX: number,
  midX: number,
  c1x: number,
  c2x: number,
  amp: number,
  hasQuad: boolean,
): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(tailX) ||
    !Number.isFinite(headX) ||
    !Number.isFinite(midX) ||
    !Number.isFinite(c1x) ||
    !Number.isFinite(c2x) ||
    !Number.isFinite(amp)
  ) {
    return;
  }
  let beginPath: unknown;
  let moveTo: unknown;
  let quadTo: unknown;
  let lineTo: unknown;
  try {
    beginPath = ctx.beginPath;
    moveTo = ctx.moveTo;
    if (hasQuad) {
      quadTo = ctx.quadraticCurveTo;
    }
    if (typeof quadTo !== 'function') {
      lineTo = ctx.lineTo;
    }
  } catch {
    return;
  }
  if (typeof beginPath !== 'function' || typeof moveTo !== 'function') {
    return;
  }
  const useQuad = typeof quadTo === 'function';
  if (!useQuad && typeof lineTo !== 'function') {
    return;
  }
  (beginPath as CanvasRenderingContext2D['beginPath']).call(ctx);
  (moveTo as CanvasRenderingContext2D['moveTo']).call(ctx, tailX, 0);
  if (useQuad) {
    const quad = quadTo as CanvasRenderingContext2D['quadraticCurveTo'];
    quad.call(ctx, c1x, -amp, midX, 0);
    quad.call(ctx, c2x, amp, headX, 0);
  } else {
    const line = lineTo as CanvasRenderingContext2D['lineTo'];
    line.call(ctx, midX, -amp * 0.45);
    line.call(ctx, headX, 0);
  }
}

export function traceWoodVine(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cpx1: number,
  cpy1: number,
  mx: number,
  my: number,
  cpx2: number,
  cpy2: number,
  x2: number,
  y2: number,
  hasQuad: boolean,
): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(cpx1) ||
    !Number.isFinite(cpy1) ||
    !Number.isFinite(mx) ||
    !Number.isFinite(my) ||
    !Number.isFinite(cpx2) ||
    !Number.isFinite(cpy2) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return;
  }
  let beginPath: unknown;
  let moveTo: unknown;
  let quadTo: unknown;
  let lineTo: unknown;
  try {
    beginPath = ctx.beginPath;
    moveTo = ctx.moveTo;
    if (hasQuad) {
      quadTo = ctx.quadraticCurveTo;
    }
    if (typeof quadTo !== 'function') {
      lineTo = ctx.lineTo;
    }
  } catch {
    return;
  }
  if (typeof beginPath !== 'function' || typeof moveTo !== 'function') {
    return;
  }
  const useQuad = typeof quadTo === 'function';
  if (!useQuad && typeof lineTo !== 'function') {
    return;
  }
  (beginPath as CanvasRenderingContext2D['beginPath']).call(ctx);
  (moveTo as CanvasRenderingContext2D['moveTo']).call(ctx, x0, y0);
  if (useQuad) {
    const quad = quadTo as CanvasRenderingContext2D['quadraticCurveTo'];
    quad.call(ctx, cpx1, cpy1, mx, my);
    quad.call(ctx, cpx2, cpy2, x2, y2);
  } else {
    const line = lineTo as CanvasRenderingContext2D['lineTo'];
    line.call(ctx, mx, my);
    line.call(ctx, x2, y2);
  }
}

export function traceEllipseSafe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(rx) ||
    !Number.isFinite(ry)
  ) {
    return;
  }
  const safeRx = Math.max(0.001, rx);
  const safeRy = Math.max(0.001, ry);
  let ellipseFn: unknown;
  try {
    ellipseFn = ctx.ellipse;
  } catch {
    return;
  }
  if (typeof ellipseFn === 'function') {
    (ellipseFn as CanvasRenderingContext2D['ellipse']).call(
      ctx,
      cx,
      cy,
      safeRx,
      safeRy,
      0,
      0,
      Math.PI * 2,
    );
    return;
  }
  const scaleY = safeRy / safeRx;
  if (!Number.isFinite(scaleY)) {
    return;
  }
  let saveFn: unknown;
  let restoreFn: unknown;
  let translateFn: unknown;
  let scaleFn: unknown;
  let arcFn: unknown;
  try {
    saveFn = ctx.save;
    restoreFn = ctx.restore;
    translateFn = ctx.translate;
    scaleFn = ctx.scale;
    arcFn = ctx.arc;
  } catch {
    return;
  }
  if (
    typeof saveFn !== 'function' ||
    typeof restoreFn !== 'function' ||
    typeof translateFn !== 'function' ||
    typeof scaleFn !== 'function' ||
    typeof arcFn !== 'function'
  ) {
    return;
  }
  (saveFn as CanvasRenderingContext2D['save']).call(ctx);
  try {
    (translateFn as CanvasRenderingContext2D['translate']).call(ctx, cx, cy);
    (scaleFn as CanvasRenderingContext2D['scale']).call(ctx, 1, scaleY);
    (arcFn as CanvasRenderingContext2D['arc']).call(ctx, 0, 0, safeRx, 0, Math.PI * 2);
  } finally {
    (restoreFn as CanvasRenderingContext2D['restore']).call(ctx);
  }
}

// =============================================================================
// Phase 1: Cast Sigil (出手印记)
// =============================================================================

export function drawCastSigil(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect)) {
    return;
  }
  const element = STAGED_EFFECT.element;
  if (element === null || !isValidStagedTimedEffect(STAGED_EFFECT)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const y = STAGED_EFFECT.y;
  const ageMs = STAGED_EFFECT.ageMs;
  const durationMs = STAGED_EFFECT.durationMs;
  const scale = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const angle = STAGED_EFFECT.angle;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const suppressFlare = STAGED_EFFECT.suppressCoreFlare;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasBezier = STAGED_CTX_CAPS.hasBezier;
  const hasQuad = STAGED_CTX_CAPS.hasQuad;

  const t = clamp(ageMs / durationMs, 0, 1);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const alpha =
    t < 0.12
      ? 0.72 * (0.85 + 0.15 * (t / 0.12))
      : 0.72 * (1 - easeOutCubic((t - 0.12) / 0.88));
  if (alpha <= 0.01) return;

  const backRow = isBackRow ?? isBackRowX(x);
  const s = Math.min(backRow ? 0.96 : 1.3, scale);
  const isHeavyTier = skillTier === 'heavy';
  const isUlt = skillTier === 'ultimate' || isDetonate;
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const fillMul = opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1;
  const strokeMul = opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;

  ctx.save();
  try {
  ctx.translate(x, y);

  // Reduced motion: 5 pairwise-distinct static ink-backed stroke-only CVD emblems (0 fills, 0 rotations, alpha <= 0.34)
  if (opts.reducedMotion) {
    const rmAlpha = Math.min(0.34, alpha * 0.34);
    const rmInkAlpha = rmAlpha * 0.6;
    const r = Math.min(backRow ? 22 : 28, 20 * Math.min(1.15, s));
    const elemColor = ELEMENT_COLORS[element];
    if (element === 'metal') {
      // Diamond + 4 short outer crosshair ticks (pure moveTo/lineTo, 0 curves, 0 arcs)
      const dR = r * 0.78;
      ctx.beginPath();
      traceDiamond(ctx, 0, 0, dR, dR);
      ctx.moveTo(0, -dR);
      ctx.lineTo(0, -r);
      ctx.moveTo(dR, 0);
      ctx.lineTo(r, 0);
      ctx.moveTo(0, dR);
      ctx.lineTo(0, r);
      ctx.moveTo(-dR, 0);
      ctx.lineTo(-r, 0);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (element === 'earth') {
      // Flat ground-plane hexagon + central vertical stone pillar tick
      const gy = backRow ? 22 : 28;
      ctx.beginPath();
      for (let v = 0; v < 6; v++) {
        const a = (v / 6) * Math.PI * 2;
        const px = Math.cos(a) * (r * 1.2);
        const py = gy + Math.sin(a) * (r * 0.48);
        if (v === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.moveTo(0, gy + r * 0.16);
      ctx.lineTo(0, gy - r * 0.72);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (element === 'fire') {
      // Upward-pointing 3-lobe flame crest (peak at (0, -r * 1.05) + cupped base)
      ctx.beginPath();
      ctx.moveTo(-r * 0.64, r * 0.48);
      if (hasBezier) {
        ctx.bezierCurveTo(-r * 0.88, r * 0.05, -r * 0.72, -r * 0.32, -r * 0.48, -r * 0.42);
        ctx.bezierCurveTo(-r * 0.34, -r * 0.14, -r * 0.24, -r * 0.68, 0, -r * 1.05);
        ctx.bezierCurveTo(r * 0.24, -r * 0.68, r * 0.34, -r * 0.14, r * 0.48, -r * 0.42);
        ctx.bezierCurveTo(r * 0.72, -r * 0.32, r * 0.88, r * 0.05, r * 0.64, r * 0.48);
        ctx.bezierCurveTo(r * 0.28, r * 0.76, -r * 0.28, r * 0.76, -r * 0.64, r * 0.48);
      } else {
        ctx.lineTo(-r * 0.52, -r * 0.42);
        ctx.lineTo(-r * 0.24, -r * 0.18);
        ctx.lineTo(0, -r * 1.05);
        ctx.lineTo(r * 0.24, -r * 0.18);
        ctx.lineTo(r * 0.52, -r * 0.42);
        ctx.lineTo(r * 0.64, r * 0.48);
        ctx.lineTo(0, r * 0.72);
      }
      ctx.closePath();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (element === 'water') {
      // Crescent tide arc (-PI*0.78..+PI*0.18) + concentric inner ripple ellipse
      ctx.beginPath();
      ctx.arc(0, 0, r, -Math.PI * 0.78, Math.PI * 0.18);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      traceEllipseSafe(ctx, 0, 0, r * 0.85, r * 0.32);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      // Wood: twin broken orbital vine arcs + 2 opposite static leaf-point chevrons
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 0.78);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r, Math.PI, Math.PI * 1.78);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      for (let i = 0; i < 2; i++) {
        const leafAng = i === 0 ? Math.PI * 0.88 : Math.PI * 1.88;
        const cx = Math.cos(leafAng);
        const sy = Math.sin(leafAng);
        const tx = -sy;
        const ty = cx;
        const baseR = r * 0.72;
        const wing = r * 0.16;
        ctx.moveTo(cx * baseR + tx * wing, sy * baseR + ty * wing);
        ctx.lineTo(cx * r, sy * r);
        ctx.lineTo(cx * baseR - tx * wing, sy * baseR - ty * wing);
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    return;
  }

  switch (element) {
    case 'metal': {
      // Pure angular sword-draw chevrons + silver diamond crosshair (0 bezier curves, 0 arcs!)
      ctx.save();
      try {
        ctx.rotate(angle);
        const maxSpan = backRow ? 54 : 74;
        const layers = isUlt ? 4 : isHeavyTier ? 3 : 2;
        for (let l = 0; l < layers; l++) {
          const shift = Math.min(maxSpan - 12, (6 + 13 * e + l * 8.5) * s);
          const spanY = Math.min(maxSpan * 0.72, (16 + 7 * e + l * 6.5) * s);
          const tipX = Math.min(maxSpan, shift + (13 + l * 4) * s);
          const thick = Math.max(2.2, (5.8 - l * 0.9) * s);
          ctx.beginPath();
          ctx.moveTo(shift - thick, -spanY);
          ctx.lineTo(tipX, 0);
          ctx.lineTo(shift - thick, spanY);
          ctx.lineTo(shift - thick * 2.0, spanY * 0.72);
          ctx.lineTo(tipX - thick * 1.35, 0);
          ctx.lineTo(shift - thick * 2.0, -spanY * 0.72);
          ctx.closePath();
          ctx.fillStyle = withAlpha(
            l % 2 === 0 ? PALETTE.elMetal : PALETTE.amberBright,
            alpha * (0.8 - l * 0.08) * fillMul,
          );
          ctx.fill();
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.9 * strokeMul);
          ctx.lineWidth = Math.max(1, 1.5 * (1 - t * 0.35));
          ctx.stroke();
        }
      } finally {
        ctx.restore();
      }

      const dR = Math.min(backRow ? 28 : 38, (15 + 10 * e) * s);
      ctx.beginPath();
      traceDiamond(ctx, 0, 0, dR, dR);
      if (!suppressFlare) {
        const diamondIvoryAlpha = resolveIvoryAlpha(alpha * 0.2, opts);
        if (diamondIvoryAlpha > 0.005) {
          ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, diamondIvoryAlpha);
          ctx.fill();
        }
      }
      ctx.strokeStyle = withAlpha(PALETTE.elMetal, alpha * 0.92 * strokeMul);
      ctx.lineWidth = Math.max(1, 1.8 * (1 - t * 0.35));
      ctx.stroke();

      const tickIvoryAlpha = resolveIvoryAlpha(alpha * 0.85 * coreFlareMul, opts);
      if (tickIvoryAlpha > 0.005) {
        const tickLen = Math.min(backRow ? 46 : 62, dR * (isUlt ? 1.55 : 1.3));
        ctx.beginPath();
        ctx.moveTo(-tickLen, 0);
        ctx.lineTo(tickLen, 0);
        ctx.moveTo(0, -tickLen);
        ctx.lineTo(0, tickLen);
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, tickIvoryAlpha);
        ctx.lineWidth = Math.max(0.9, 1.4 * (1 - t * 0.35));
        ctx.stroke();
      }

      if (isUlt) {
        const ultDiamondR = Math.min(backRow ? 42 : 56, dR * 1.45);
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, ultDiamondR, ultDiamondR);
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.78 * strokeMul);
        ctx.lineWidth = Math.max(1, 1.6 * (1 - t * 0.4));
        ctx.stroke();
      }
      break;
    }

    case 'wood': {
      // Spiraling botanical twin-arc sigil + sprouting leaf-barbs
      const ringCount = isUlt ? 2 : 1;
      for (let rIdx = 0; rIdx < ringCount; rIdx++) {
        const r = Math.min(backRow ? 40 : 56, (18 + 10 * e + rIdx * 10) * s);
        const rot = seedPhase + t * (rIdx === 0 ? 2.1 : -1.6) * motionMul;
        ctx.strokeStyle = withAlpha(
          rIdx === 0 ? PALETTE.elWood : PALETTE.jadeBright,
          alpha * 0.88 * strokeMul,
        );
        ctx.lineWidth = Math.max(1, (2.2 - rIdx * 0.5) * (1 - t * 0.35));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, r, rot, rot + Math.PI * 0.85);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, r, rot + Math.PI, rot + Math.PI * 1.85);
        ctx.stroke();
      }

      const leafCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      const leafR = Math.min(backRow ? 34 : 48, (20 + 11 * e) * s);
      const leafTipR = Math.min(backRow ? 46 : 64, leafR + 12 * s);
      for (let i = 0; i < leafCount; i++) {
        const ang = angle + (i / leafCount) * Math.PI * 2 + t * 0.9 * motionMul;
        const lx = Math.cos(ang) * leafR;
        const ly = Math.sin(ang) * leafR;
        const tipX = Math.cos(ang) * leafTipR;
        const tipY = Math.sin(ang) * leafTipR;
        const px = -Math.sin(ang) * 4.5 * s;
        const py = Math.cos(ang) * 4.5 * s;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        if (hasQuad) {
          ctx.quadraticCurveTo((lx + tipX) * 0.5 + px, (ly + tipY) * 0.5 + py, tipX, tipY);
          ctx.quadraticCurveTo((lx + tipX) * 0.5 - px, (ly + tipY) * 0.5 - py, lx, ly);
        } else {
          ctx.lineTo((lx + tipX) * 0.5 + px, (ly + tipY) * 0.5 + py);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo((lx + tipX) * 0.5 - px, (ly + tipY) * 0.5 - py);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          i % 2 === 0 ? PALETTE.elWood : PALETTE.jadeBright,
          alpha * 0.86 * fillMul,
        );
        ctx.fill();
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.85 * strokeMul);
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      break;
    }

    case 'water': {
      // Swelling concentric crescent tide rings + gathering water crest
      const ringLayers = isUlt ? 4 : isHeavyTier ? 3 : 2;
      for (let i = 0; i < ringLayers; i++) {
        const r = Math.min(backRow ? 44 : 60, (13 + 9 * e + i * 6.5) * s);
        const startA = angle - Math.PI * 0.62 + i * 0.18;
        const endA = angle + Math.PI * 0.62 - i * 0.18;
        ctx.beginPath();
        ctx.arc(0, 0, r, startA, endA);
        ctx.strokeStyle = withAlpha(
          i % 2 === 0 ? PALETTE.elWater : PALETTE.jadeBright,
          alpha * Math.max(0.32, 0.9 - i * 0.14) * strokeMul,
        );
        ctx.lineWidth = Math.max(1, (2.5 - i * 0.35) * (1 - t * 0.35));
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.save();
      try {
        ctx.rotate(angle);
        const crestSpan = Math.min(backRow ? 30 : 42, (18 + 8 * e) * s);
        ctx.beginPath();
        ctx.moveTo(4 * s, -crestSpan);
        if (hasQuad) {
          ctx.quadraticCurveTo(22 * s, 0, 4 * s, crestSpan);
          ctx.quadraticCurveTo(13 * s, 0, 4 * s, -crestSpan);
        } else {
          ctx.lineTo(20 * s, 0);
          ctx.lineTo(4 * s, crestSpan);
          ctx.lineTo(12 * s, 0);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(PALETTE.elWater, alpha * 0.56 * fillMul);
        ctx.fill();
        const crestIvoryAlpha = resolveIvoryAlpha(alpha * 0.88 * coreFlareMul, opts);
        if (crestIvoryAlpha > 0.005) {
          ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, crestIvoryAlpha);
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      } finally {
        ctx.restore();
      }
      break;
    }

    case 'fire': {
      // Flaring ember crown with curling bezier flame wisps
      const baseR = Math.min(backRow ? 30 : 42, (16 + 10 * e) * s);
      ctx.beginPath();
      ctx.arc(0, 2 * s, baseR, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(PALETTE.elFire, alpha * 0.16 * fillMul);
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.elFire, alpha * 0.86 * strokeMul);
      ctx.lineWidth = Math.max(1.1, 2.4 * (1 - t * 0.4));
      ctx.stroke();

      if (isUlt) {
        ctx.beginPath();
        ctx.arc(0, 2 * s, Math.min(backRow ? 44 : 60, baseR * 1.42), 0, Math.PI * 2);
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.78 * strokeMul);
        ctx.lineWidth = Math.max(1, 1.8 * (1 - t * 0.4));
        ctx.stroke();
      }

      const wispCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let i = 0; i < wispCount; i++) {
        const norm = (i / (wispCount - 1)) * 2 - 1;
        const bx = norm * Math.min(backRow ? 18 : 24, 16 * s);
        const by = 8 * s;
        const wh = Math.min(backRow ? 40 : 56, (24 + 12 * e - Math.abs(norm) * 6) * s);
        const curl = Math.sin(seedPhase + i * 1.7 + t * 5.0 * motionMul) * 8 * s + norm * 5 * s;
        const hw = 5.5 * s;
        ctx.beginPath();
        ctx.moveTo(bx - hw, by);
        if (hasBezier) {
          ctx.bezierCurveTo(
            bx - hw * 1.2,
            by - wh * 0.45,
            bx + curl - hw * 0.5,
            by - wh * 0.8,
            bx + curl,
            by - wh,
          );
          ctx.bezierCurveTo(
            bx + curl + hw * 0.5,
            by - wh * 0.72,
            bx + hw * 1.1,
            by - wh * 0.35,
            bx + hw,
            by,
          );
        } else {
          ctx.lineTo(bx + curl, by - wh);
          ctx.lineTo(bx + hw, by);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          i % 2 === 0 ? PALETTE.elFire : PALETTE.amberBright,
          alpha * 0.76 * fillMul,
        );
        ctx.fill();
      }
      break;
    }

    case 'earth': {
      // Heavy hexagonal monolithic rune stamp + upward tectonic tremor ticks at unscaled ground plane
      const gy = backRow ? 22 : 28;
      const hexLayers = isUlt ? 2 : 1;
      for (let l = 0; l < hexLayers; l++) {
        const rx = Math.min(backRow ? 48 : 68, (24 + 14 * e + l * 14) * s);
        const ry = rx * 0.42;
        ctx.beginPath();
        for (let v = 0; v < 6; v++) {
          const a = (v / 6) * Math.PI * 2 + (l === 0 ? 0 : Math.PI / 6);
          const px = Math.cos(a) * rx;
          const py = gy + Math.sin(a) * ry;
          if (v === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        if (l === 0) {
          ctx.fillStyle = withAlpha(PALETTE.elEarth, alpha * 0.16 * fillMul);
          ctx.fill();
        }
        ctx.strokeStyle = withAlpha(
          l === 0 ? PALETTE.elEarth : PALETTE.amberBright,
          alpha * 0.92 * strokeMul,
        );
        ctx.lineWidth = Math.max(1.1, (2.5 - l * 0.6) * (1 - t * 0.35));
        ctx.stroke();
      }

      const tickCount = isUlt ? 6 : isHeavyTier ? 5 : 4;
      for (let i = 0; i < tickCount; i++) {
        const norm = (i / (tickCount - 1)) * 2 - 1;
        const tx = norm * Math.min(backRow ? 26 : 36, 24 * s);
        const th = Math.min(backRow ? 34 : 48, (18 + 14 * e - Math.abs(norm) * 5) * s);
        ctx.beginPath();
        ctx.moveTo(tx, gy);
        ctx.lineTo(tx + (i % 2 === 0 ? -3 : 3) * s, gy - th * 0.55);
        ctx.lineTo(tx, gy - th);
        ctx.strokeStyle = withAlpha(
          i % 2 === 0 ? PALETTE.amberBright : PALETTE.elEarth,
          alpha * 0.88 * strokeMul,
        );
        ctx.lineWidth = Math.max(1, 1.8 * (1 - t * 0.4));
        ctx.stroke();
      }
      break;
    }

    default:
      assertNever(element);
  }
  } finally {
    ctx.restore();
  }
}

// =============================================================================
// Phase 2: Elemental Projectile (五行弹道)
// =============================================================================

export function drawElementProjectile(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect)) {
    return;
  }
  const element = STAGED_EFFECT.element;
  const x = STAGED_EFFECT.x;
  const y = STAGED_EFFECT.y;
  const sourceX = STAGED_EFFECT.sourceX;
  const sourceY = STAGED_EFFECT.sourceY;
  if (
    element === null ||
    !isValidStagedTimedEffect(STAGED_EFFECT) ||
    !Number.isFinite(sourceX) ||
    !Number.isFinite(sourceY)
  ) {
    return;
  }
  const ageMs = STAGED_EFFECT.ageMs;
  const durationMs = STAGED_EFFECT.durationMs;
  const scale = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const suppressFlare = STAGED_EFFECT.suppressCoreFlare;
  const arcCurvature = STAGED_EFFECT.arcCurvature;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasBezier = STAGED_CTX_CAPS.hasBezier;
  const hasQuad = STAGED_CTX_CAPS.hasQuad;

  const dx = x - sourceX;
  const dy = y - sourceY;
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist < 4) {
    return;
  }

  const t = clamp(ageMs / durationMs, 0, 1);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const geomT = calm ? 0.45 : t;
  const alpha =
    t < 0.15
      ? 0.78 * (0.88 + 0.12 * (t / 0.15))
      : 0.78 * (1 - easeOutCubic((t - 0.15) / 0.85));
  if (alpha <= 0.01) return;

  const backRow = isBackRow ?? isBackRowX(x);
  const s = Math.min(backRow ? 0.96 : 1.3, scale);
  const isHeavyTier = skillTier === 'heavy';
  const isUlt = skillTier === 'ultimate' || isDetonate;
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const fillMul = opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1;
  const strokeMul = opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;
  const rawCurv =
    !opts.reducedMotion && !opts.reducedStimulus && arcCurvature !== 0
      ? clamp(arcCurvature, -MAX_PROJECTILE_ARC_CURVATURE, MAX_PROJECTILE_ARC_CURVATURE)
      : 0;
  const hasCurvature = Math.abs(rawCurv) > 0.5;

  // Calm, non-flashing directional beam in reducedMotion (safe padding for short distances)
  if (opts.reducedMotion) {
    const padStart = Math.min(14, dist * 0.2);
    const padEnd = Math.min(10, dist * 0.2);
    ctx.save();
    try {
      ctx.translate(sourceX, sourceY);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.beginPath();
      ctx.moveTo(padStart, 0);
      ctx.lineTo(Math.max(padStart + 1, dist - padEnd), 0);
      ctx.strokeStyle = withAlpha(ELEMENT_COLORS[element], alpha * 0.38);
      ctx.lineWidth = Math.max(1.2, (isUlt ? 2.8 : 1.8) * Math.min(1.15, s));
      ctx.lineCap = 'round';
      ctx.stroke();
    } finally {
      ctx.restore();
    }
    return;
  }

  // Earth erupts upright along the world-space floor vector so basalt pillars ALWAYS
  // rise skyward regardless of ally->foe or foe->ally (dx < 0) direction.
  if (element === 'earth') {
    const headFrac = clamp(0.68 + 0.32 * e, 0.12, 1);
    const startFrac = Math.min(0.08, 10 / dist);
    const gyStart = isBackRowX(sourceX) ? 22 : 28;
    const gyEnd = backRow ? 22 : 28;
    const dirSign = dx < 0 ? -1 : 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const faultLw = Math.max(
      1.8,
      (isUlt ? 4.2 : isHeavyTier ? 3.4 : 2.8) * s * (1 - geomT * 0.3),
    );

    ctx.save();
    try {
    ctx.translate(sourceX, sourceY);
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';

    // 1. Bold PALETTE.inkDeep-backed tectonic ground fissure with amber fracture core
    ctx.beginPath();
    if (hasCurvature) {
      const latStart = 2 * startFrac * (1 - startFrac) * rawCurv;
      const latHead = 2 * headFrac * (1 - headFrac) * rawCurv;
      const latCtrl = (startFrac + headFrac - 2 * startFrac * headFrac) * rawCurv;
      const uMid = (startFrac + headFrac) * 0.5;
      const latMid = 2 * uMid * (1 - uMid) * rawCurv;
      const sx0 = dx * startFrac + nx * latStart;
      const sy0 = gyStart + (gyEnd - gyStart) * startFrac + dy * startFrac + ny * latStart;
      const sx2 = dx * headFrac + nx * latHead;
      const sy2 = gyStart + (gyEnd - gyStart) * headFrac + dy * headFrac + ny * latHead;
      ctx.moveTo(sx0, sy0);
      if (hasQuad) {
        ctx.quadraticCurveTo(
          dx * uMid + nx * latCtrl,
          gyStart + (gyEnd - gyStart) * uMid + dy * uMid + ny * latCtrl,
          sx2,
          sy2,
        );
      } else {
        ctx.lineTo(
          dx * uMid + nx * latMid,
          gyStart + (gyEnd - gyStart) * uMid + dy * uMid + ny * latMid,
        );
        ctx.lineTo(sx2, sy2);
      }
    } else {
      ctx.moveTo(dx * startFrac, gyStart + (gyEnd - gyStart) * startFrac + dy * startFrac);
      const crackSteps = isUlt ? 8 : isHeavyTier ? 7 : 6;
      const jagAmp = Math.min(8.2, (isUlt ? 7.2 : isHeavyTier ? 6.0 : 5.0) * s);
      for (let k = 1; k <= crackSteps; k++) {
        const u = startFrac + (headFrac - startFrac) * (k / crackSteps);
        const cx = dx * u;
        const gyU = gyStart + (gyEnd - gyStart) * u;
        const cy = gyU + dy * u + (k % 2 === 0 ? -jagAmp : jagAmp) * (1 - (k / crackSteps) * 0.28);
        ctx.lineTo(cx, cy);
      }
    }
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.92 * strokeMul);
    ctx.lineWidth = faultLw + 2.8;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.elEarth, alpha * 0.94 * strokeMul);
    ctx.lineWidth = faultLw;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.82 * strokeMul);
    ctx.lineWidth = Math.max(0.9, faultLw * 0.42);
    ctx.stroke();

    // 2. Wider shock-fracture ground spur ticks branching off the fault chasm (strictly bounded in Y)
    const spurCount = isUlt ? 6 : isHeavyTier ? 4 : 2;
    const headDist = dist * headFrac;
    const spurLw = Math.max(1.1, (isUlt ? 2.0 : 1.5) * s * (1 - geomT * 0.3));
    for (let k = 0; k < spurCount; k++) {
      const frac = startFrac + ((k + 0.5) / (spurCount + 0.4)) * (0.88 - startFrac);
      if (dist * frac > headDist + 16) {
        continue;
      }
      const latFrac = hasCurvature ? 2 * frac * (1 - frac) * rawCurv : 0;
      const bx = dx * frac + nx * latFrac;
      const by = gyStart + (gyEnd - gyStart) * frac + dy * frac + ny * latFrac;
      const sideY = k % 2 === 0 ? -1 : 1;
      const spurDx = dirSign * Math.min(20, (11 + (isUlt ? 6 : 2)) * s);
      const spurDy = sideY * Math.min(7.5, (5.2 + (isUlt ? 2.2 : 0.8)) * s);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + spurDx * 0.52, by + spurDy * 0.45);
      ctx.lineTo(bx + spurDx, by + spurDy);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86 * strokeMul);
      ctx.lineWidth = spurLw + 2.0;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elEarth, alpha * 0.9 * strokeMul);
      ctx.lineWidth = spurLw;
      ctx.stroke();
    }

    // 3. Rising faceted trapezoidal basalt/bronze monolith pillars (3 light / 4 heavy / 5 ultimate)
    const spikeCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
    const maxPillarH = backRow ? 44 : 68;
    const maxBaseW = backRow ? 14 : 20;
    for (let i = 0; i < spikeCount; i++) {
      const frac = (i + 0.8) / (spikeCount + 0.3);
      const curDist = dist * frac;
      if (curDist > headDist + 24) {
        continue;
      }
      const rise = clamp((headDist - curDist + 32) / 56, 0.24, 1);
      const latFrac = hasCurvature ? 2 * frac * (1 - frac) * rawCurv : 0;
      const sx = dx * frac + nx * latFrac;
      const gyFrac = gyStart + (gyEnd - gyStart) * frac;
      const sy = gyFrac + dy * frac + ny * latFrac;
      const pillarH = Math.min(
        maxPillarH,
        (isUlt ? 26 + frac * 42 : isHeavyTier ? 22 + frac * 30 : 18 + frac * 22) *
          s *
          rise *
          (1 - geomT * 0.22),
      );
      const baseW = Math.min(
        maxBaseW,
        (isUlt ? 11.5 + frac * 7.5 : isHeavyTier ? 9.5 + frac * 5.2 : 8.0 + frac * 3.8) * s,
      );
      const crownW = baseW * 0.52;
      const lead = dirSign;

      const txBase = sx - lead * baseW;
      const txShoulder = sx - lead * baseW * 0.78;
      const tyShoulder = sy - pillarH * 0.68;
      const txCrown = sx - lead * crownW * 0.42;
      const tyCrown = sy - pillarH * 0.9;
      const lxPeak = sx + lead * crownW * 0.62;
      const lyPeak = sy - pillarH;
      const lxShoulder = sx + lead * baseW * 0.82;
      const lyShoulder = sy - pillarH * 0.46;
      const lxBase = sx + lead * baseW;

      ctx.beginPath();
      ctx.moveTo(txBase, sy);
      ctx.lineTo(txShoulder, tyShoulder);
      ctx.lineTo(txCrown, tyCrown);
      ctx.lineTo(lxPeak, lyPeak);
      ctx.lineTo(lxShoulder, lyShoulder);
      ctx.lineTo(lxBase, sy);
      ctx.closePath();
      ctx.fillStyle = withAlpha(i % 2 === 0 ? PALETTE.elEarth : PALETTE.inkMid, alpha * 0.96 * fillMul);
      ctx.fill();

      // Inner carved basalt facet plane for unmistakable 3D stone mass
      ctx.beginPath();
      ctx.moveTo(txBase, sy);
      ctx.lineTo(txShoulder, tyShoulder);
      ctx.lineTo(txCrown, tyCrown);
      ctx.lineTo(sx + lead * baseW * 0.08, sy - pillarH * 0.78);
      ctx.lineTo(sx - lead * baseW * 0.06, sy);
      ctx.closePath();
      ctx.fillStyle = withAlpha(i % 2 === 0 ? PALETTE.inkMid : PALETTE.elEarth, alpha * 0.78 * fillMul);
      ctx.fill();

      // Heavy dark-ink monolith contour outline
      ctx.beginPath();
      ctx.moveTo(txBase, sy);
      ctx.lineTo(txShoulder, tyShoulder);
      ctx.lineTo(txCrown, tyCrown);
      ctx.lineTo(lxPeak, lyPeak);
      ctx.lineTo(lxShoulder, lyShoulder);
      ctx.lineTo(lxBase, sy);
      ctx.closePath();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.94 * strokeMul);
      ctx.lineWidth = isUlt ? 2.2 : 1.8;
      ctx.stroke();

      // Crisp sunlit amber fracture rim along crown & leading edge
      ctx.beginPath();
      ctx.moveTo(txCrown, tyCrown);
      ctx.lineTo(lxPeak, lyPeak);
      ctx.lineTo(lxShoulder, lyShoulder);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.94 * strokeMul);
      ctx.lineWidth = isUlt ? 1.7 : 1.3;
      ctx.stroke();
    }
    } finally {
      ctx.restore();
    }
    return;
  }

  ctx.save();
  try {
  ctx.translate(sourceX, sourceY);
  ctx.rotate(Math.atan2(dy, dx));

  const headFrac = clamp(0.68 + 0.32 * e, 0.1, 1);
  const headX = dist * headFrac;
  const tailX = Math.max(0, headX - dist * (0.56 + 0.2 * (1 - geomT)));
  const tailFrac = clamp(tailX / dist, 0, 1);
  const segLen = Math.max(8, headX - tailX);
  // When shooting right-to-left (dx < 0), rotation by ~PI flips local Y; upY keeps arches skyward.
  const upY = dx < 0 ? 1 : -1;
  const uMid = (tailFrac + headFrac) * 0.5;
  const midArcX = tailX + (headX - tailX) * 0.5;
  const arcY0 = hasCurvature ? 2 * tailFrac * (1 - tailFrac) * rawCurv : 0;
  const arcY2 = hasCurvature ? 2 * headFrac * (1 - headFrac) * rawCurv : 0;
  const arcCtrlY = hasCurvature ? (tailFrac + headFrac - 2 * tailFrac * headFrac) * rawCurv : 0;
  const arcMidY = hasCurvature ? 2 * uMid * (1 - uMid) * rawCurv : 0;

  switch (element) {
    case 'metal': {
      // High-velocity razor silver-gold sword beams / needle streaks (strictly 0 bezier/quad curves!)
      const offsets = isUlt ? METAL_PROJ_OFFSETS_ULT : METAL_PROJ_OFFSETS_LIGHT;
      const fanAngles = isUlt ? METAL_PROJ_FAN_ULT : METAL_PROJ_FAN_LIGHT;
      const needleIvoryAlpha =
        opts.reducedStimulus || suppressFlare
          ? 0
          : resolveIvoryAlpha(alpha * 0.94 * coreFlareMul, opts);
      if (hasCurvature) {
        // Crisp 2-segment angular ricochet polyline bending at 0.5 * rawCurv (matching quadratic Bezier peak <= 23px)
        const bendX = dist * 0.5;
        const bendY = rawCurv * 0.5;
        const tailRailMul = tailFrac <= 0.5 ? tailFrac * 2 : (1 - tailFrac) * 2;
        const headRailMul = headFrac <= 0.5 ? headFrac * 2 : (1 - headFrac) * 2;
        const tailPy = bendY * tailRailMul;
        const headPy = bendY * headRailMul;
        const crossesBend = tailFrac < 0.5 && headFrac > 0.5;

        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        for (let i = 0; i < offsets.length; i++) {
          const oy = (offsets[i] ?? 0) * s * 0.28;
          const baseW = (i === 1 && isUlt ? 4.4 : isHeavyTier ? 3.4 : 2.8) * s * (1 - geomT * 0.32);
          ctx.beginPath();
          ctx.moveTo(tailX, tailPy + oy * tailRailMul);
          if (crossesBend) {
            ctx.lineTo(bendX, bendY + oy);
          }
          ctx.lineTo(headX, headPy + oy * headRailMul);
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.88 * strokeMul);
          ctx.lineWidth = Math.max(1.8, baseW + 2.2);
          ctx.stroke();

          ctx.strokeStyle = withAlpha(
            i % 2 !== 0 ? PALETTE.amberBright : PALETTE.elMetal,
            alpha * 0.88 * strokeMul,
          );
          ctx.lineWidth = Math.max(1.1, baseW);
          ctx.stroke();

          if (needleIvoryAlpha > 0.005) {
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, needleIvoryAlpha);
            ctx.lineWidth = Math.max(0.9, baseW * 0.45);
            ctx.stroke();
          }
        }

        // Razor geometric spearhead tip aligned with post-ricochet segment
        const headAng = crossesBend
          ? Math.atan2(headPy - bendY, Math.max(1, headX - bendX))
          : Math.atan2(headPy - tailPy, Math.max(1, headX - tailX));
        const tipLen = (14 + (isUlt ? 6 : 2)) * s * (1 - geomT * 0.25);
        const tipW = (4.6 + (isHeavyTier ? 1.2 : 0)) * s;
        ctx.save();
        try {
          ctx.translate(headX, headPy);
          ctx.rotate(headAng);
          ctx.beginPath();
          ctx.moveTo(-tipLen, 0);
          ctx.lineTo(-tipLen * 0.25, -tipW);
          ctx.lineTo(tipLen * 0.45, 0);
          ctx.lineTo(-tipLen * 0.25, tipW);
          ctx.closePath();
          ctx.fillStyle = withAlpha(PALETTE.elMetal, alpha * 0.9 * fillMul);
          ctx.fill();
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.88 * strokeMul);
          ctx.lineWidth = 1.2;
          ctx.stroke();
        } finally {
          ctx.restore();
        }

        // Crisp angular geometric ricochet glint node right at the bend
        if (crossesBend) {
          const glintR = (10 + (isUlt ? 5 : isHeavyTier ? 3 : 0)) * s * (1 - geomT * 0.35);
          ctx.beginPath();
          traceDiamond(ctx, bendX, bendY, glintR * 0.65, glintR * 0.65);
          ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.86 * strokeMul);
          ctx.lineWidth = 1.3;
          ctx.stroke();

          ctx.beginPath();
          traceFourPointStar(ctx, bendX, bendY, glintR, glintR * 0.18);
          const glintIvory =
            opts.reducedStimulus || suppressFlare
              ? 0
              : resolveIvoryAlpha(alpha * 0.82 * coreFlareMul, opts);
          if (glintIvory > 0.005) {
            ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, glintIvory);
            ctx.fill();
          }
          ctx.strokeStyle = withAlpha(PALETTE.elMetal, alpha * 0.92 * strokeMul);
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
        break;
      }

      for (let i = 0; i < offsets.length; i++) {
        const oy = (offsets[i] ?? 0) * s;
        const fanA = fanAngles[i] ?? 0;
        const beamHalfW =
          (i === 1 && isUlt ? 4.8 : isHeavyTier ? 3.8 : 3.2) * s * (1 - geomT * 0.35);
        ctx.save();
        try {
          ctx.translate(0, oy);
          ctx.rotate(fanA);
          ctx.beginPath();
          ctx.moveTo(tailX, 0);
          ctx.lineTo(tailX + segLen * 0.68, -beamHalfW);
          ctx.lineTo(headX, 0);
          ctx.lineTo(tailX + segLen * 0.68, beamHalfW);
          ctx.closePath();
          ctx.fillStyle = withAlpha(
            i % 2 !== 0 ? PALETTE.amberBright : PALETTE.elMetal,
            alpha * 0.84 * fillMul,
          );
          ctx.fill();
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.85 * strokeMul);
          ctx.lineWidth = 1.5;
          ctx.stroke();

          if (needleIvoryAlpha > 0.005) {
            ctx.beginPath();
            ctx.moveTo(tailX, 0);
            ctx.lineTo(headX, 0);
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, needleIvoryAlpha);
            ctx.lineWidth = Math.max(0.9, (isHeavyTier ? 2.0 : 1.6) * (1 - geomT * 0.35));
            ctx.stroke();
          }
        } finally {
          ctx.restore();
        }
      }
      break;
    }

    case 'wood': {
      // Sinuous whipping thorn-vine ribbon with triangular barbs & trailing jade leaves
      const vineCount = isUlt ? 2 : 1;
      for (let v = 0; v < vineCount; v++) {
        if (hasCurvature) {
          const vShift = vineCount === 2 ? (v === 0 ? -5.5 : 5.5) * s : 0;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tailX, arcY0 + vShift);
          if (hasQuad) {
            ctx.quadraticCurveTo(midArcX, arcCtrlY + vShift, headX, arcY2 + vShift);
          } else {
            ctx.lineTo(midArcX, arcMidY + vShift);
            ctx.lineTo(headX, arcY2 + vShift);
          }
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86 * strokeMul);
          ctx.lineWidth = Math.max(
            1.6,
            (isUlt ? 6.4 : isHeavyTier ? 5.4 : 4.6) * s * (1 - t * 0.35),
          );
          ctx.stroke();

          ctx.strokeStyle = withAlpha(
            v === 0 ? PALETTE.elWood : PALETTE.jadeBright,
            alpha * 0.94 * strokeMul,
          );
          ctx.lineWidth = Math.max(
            1,
            (isUlt ? 3.2 : isHeavyTier ? 2.8 : 2.4) * s * (1 - t * 0.35),
          );
          ctx.stroke();

          const barbCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
          for (let b = 0; b < barbCount; b++) {
            const frac = (b + 0.5) / barbCount;
            const u = tailFrac + (headFrac - tailFrac) * frac;
            const bx = dist * u;
            const by = 2 * u * (1 - u) * rawCurv + vShift;
            const side = (b + v) % 2 === 0 ? -1 : 1;
            ctx.beginPath();
            ctx.moveTo(bx - 3.5 * s, by);
            ctx.lineTo(bx + 2 * s, by + side * 8.0 * s);
            ctx.lineTo(bx + 3.5 * s, by);
            ctx.closePath();
            ctx.fillStyle = withAlpha(PALETTE.amberBright, alpha * 0.88 * fillMul);
            ctx.fill();
          }

          const leafCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
          for (let lf = 0; lf < leafCount; lf++) {
            const frac = (lf + 0.35) / (leafCount + 0.2);
            const u = tailFrac + (headFrac - tailFrac) * frac;
            const lx = dist * u;
            const side = (lf + v) % 2 === 0 ? 1 : -1;
            const ly = 2 * u * (1 - u) * rawCurv + vShift + side * (6 + 3.5 * e) * s;
            const lr = (5.0 + (lf % 2) * 1.4) * s * (1 - geomT * 0.25);
            ctx.save();
            try {
              ctx.translate(lx, ly);
              ctx.rotate(side * (0.45 + 0.25 * t * motionMul));
              ctx.beginPath();
              traceLeafShape(ctx, lr, lr * 0.72, lr * 0.55, hasQuad);
              ctx.fillStyle = withAlpha(
                lf % 2 === 0 ? PALETTE.jadeBright : PALETTE.elWood,
                alpha * 0.84 * fillMul,
              );
              ctx.fill();
              ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.75 * strokeMul);
              ctx.lineWidth = 0.9;
              ctx.stroke();
            } finally {
              ctx.restore();
            }
          }
          continue;
        }

        const amp = (20 + 8 * s) * (v % 2 === 0 ? 1 : -1);
        const midX = tailX + segLen * 0.5;
        const c1x = tailX + segLen * 0.25;
        const c2x = tailX + segLen * 0.75;

        ctx.lineCap = 'round';
        traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, amp, hasQuad);
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86 * strokeMul);
        ctx.lineWidth = Math.max(
          1.6,
          (isUlt ? 6.6 : isHeavyTier ? 5.6 : 4.8) * s * (1 - t * 0.35),
        );
        ctx.stroke();

        traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, amp, hasQuad);
        ctx.strokeStyle = withAlpha(
          v === 0 ? PALETTE.elWood : PALETTE.jadeBright,
          alpha * 0.94 * strokeMul,
        );
        ctx.lineWidth = Math.max(
          1,
          (isUlt ? 3.4 : isHeavyTier ? 2.9 : 2.5) * s * (1 - t * 0.35),
        );
        ctx.stroke();

        const barbCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
        for (let b = 0; b < barbCount; b++) {
          const u = (b + 0.5) / barbCount;
          const bx = tailX + segLen * u;
          const by = Math.sin(u * Math.PI * 2) * (-amp * 0.45);
          const side = (b + v) % 2 === 0 ? -1 : 1;
          ctx.beginPath();
          ctx.moveTo(bx - 3.5 * s, by);
          ctx.lineTo(bx + 2 * s, by + side * 8.5 * s);
          ctx.lineTo(bx + 3.5 * s, by);
          ctx.closePath();
          ctx.fillStyle = withAlpha(PALETTE.amberBright, alpha * 0.88 * fillMul);
          ctx.fill();
        }

        const leafCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
        for (let lf = 0; lf < leafCount; lf++) {
          const u = (lf + 0.35) / (leafCount + 0.2);
          const lx = tailX + segLen * u;
          const side = (lf + v) % 2 === 0 ? 1 : -1;
          const ly = Math.sin(u * Math.PI * 2) * (-amp * 0.42) + side * (7 + 4 * e) * s;
          const lr = (5.2 + (lf % 2) * 1.4) * s * (1 - geomT * 0.25);
          ctx.save();
          try {
            ctx.translate(lx, ly);
            ctx.rotate(side * (0.45 + 0.25 * t * motionMul));
            ctx.beginPath();
            traceLeafShape(ctx, lr, lr * 0.72, lr * 0.55, hasQuad);
            ctx.fillStyle = withAlpha(
              lf % 2 === 0 ? PALETTE.jadeBright : PALETTE.elWood,
              alpha * 0.84 * fillMul,
            );
            ctx.fill();
            ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.75 * strokeMul);
            ctx.lineWidth = 0.9;
            ctx.stroke();
          } finally {
            ctx.restore();
          }
        }
      }
      break;
    }

    case 'water': {
      // Sweeping curved surging wave-ribbon with foaming warm-ivory crest and spray arcs (always arching skyward!)
      const crestCount = isUlt ? 2 : 1;
      for (let c = 0; c < crestCount; c++) {
        if (hasCurvature) {
          const ribbonHalf = (8.5 + c * 4.5) * s * (1 - geomT * 0.25);
          const baseShift = -upY * c * 5 * s;
          ctx.beginPath();
          ctx.moveTo(tailX, arcY0 + baseShift);
          if (hasQuad) {
            ctx.quadraticCurveTo(
              midArcX,
              arcCtrlY + baseShift + upY * ribbonHalf,
              headX,
              arcY2 + baseShift,
            );
            ctx.quadraticCurveTo(
              midArcX,
              arcCtrlY + baseShift - upY * ribbonHalf * 0.55,
              tailX,
              arcY0 + baseShift,
            );
          } else {
            ctx.lineTo(midArcX, arcMidY + baseShift + upY * ribbonHalf);
            ctx.lineTo(headX, arcY2 + baseShift);
            ctx.lineTo(midArcX, arcMidY + baseShift - upY * ribbonHalf * 0.55);
          }
          ctx.closePath();
          ctx.fillStyle = withAlpha(c === 0 ? PALETTE.elWater : PALETTE.jadeBright, alpha * 0.54 * fillMul);
          ctx.fill();

          const waveFoamAlpha = resolveIvoryAlpha(alpha * 0.88 * coreFlareMul, opts);
          if (waveFoamAlpha > 0.005) {
            ctx.beginPath();
            ctx.moveTo(tailX, arcY0 + baseShift);
            if (hasQuad) {
              ctx.quadraticCurveTo(
                midArcX,
                arcCtrlY + baseShift + upY * (ribbonHalf - 1.5),
                headX,
                arcY2 + baseShift,
              );
            } else {
              ctx.lineTo(midArcX, arcMidY + baseShift + upY * (ribbonHalf - 1.5));
              ctx.lineTo(headX, arcY2 + baseShift);
            }
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, waveFoamAlpha);
            ctx.lineWidth = Math.max(1.1, 2.2 * s * (1 - t * 0.35));
            ctx.lineCap = 'round';
            ctx.stroke();
          }
          continue;
        }

        const archLift = 22 + 12 * s + c * 11 * s;
        const baseShift = -upY * c * 8 * s;
        ctx.beginPath();
        ctx.moveTo(tailX, baseShift - upY * 4 * s);
        if (hasQuad) {
          ctx.quadraticCurveTo(
            tailX + segLen * 0.55,
            baseShift + upY * archLift,
            headX,
            baseShift + upY * 2 * s,
          );
          ctx.quadraticCurveTo(
            tailX + segLen * 0.5,
            baseShift + upY * archLift * 0.38,
            tailX,
            baseShift - upY * 4 * s,
          );
        } else {
          ctx.lineTo(tailX + segLen * 0.55, baseShift + upY * archLift);
          ctx.lineTo(headX, baseShift + upY * 2 * s);
          ctx.lineTo(tailX + segLen * 0.5, baseShift + upY * archLift * 0.38);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(c === 0 ? PALETTE.elWater : PALETTE.jadeBright, alpha * 0.52 * fillMul);
        ctx.fill();

        const waveFoamAlpha = resolveIvoryAlpha(alpha * 0.88 * coreFlareMul, opts);
        if (waveFoamAlpha > 0.005) {
          ctx.beginPath();
          ctx.moveTo(tailX + segLen * 0.1, baseShift - upY * 2 * s);
          if (hasQuad) {
            ctx.quadraticCurveTo(
              tailX + segLen * 0.55,
              baseShift + upY * (archLift - 2 * s),
              headX,
              baseShift + upY * 2 * s,
            );
          } else {
            ctx.lineTo(headX, baseShift + upY * 2 * s);
          }
          ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, waveFoamAlpha);
          ctx.lineWidth = Math.max(1.1, 2.4 * s * (1 - t * 0.35));
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }

      const sprayCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
      for (let k = 0; k < sprayCount; k++) {
        const sx = headX - (10 + k * 12) * s;
        const uSpray = clamp(sx / dist, 0, 1);
        const sy =
          (hasCurvature ? 2 * uSpray * (1 - uSpray) * rawCurv : 0) + upY * (8 + k * 4.5) * s;
        ctx.beginPath();
        ctx.arc(
          sx,
          sy,
          Math.max(1.2, (4.2 - k * 0.55) * s * (1 - geomT * 0.3)),
          upY < 0 ? -Math.PI * 0.8 : -Math.PI * 0.25,
          upY < 0 ? Math.PI * 0.25 : Math.PI * 0.8,
        );
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.85 * strokeMul);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      break;
    }

    case 'fire': {
      // Blazing sinuous flame lance with incandescent amber heart & curling flame licks
      const plumeW = (isUlt ? 16 : isHeavyTier ? 12 : 9.5) * s * (1 - geomT * 0.3);
      if (hasCurvature) {
        const halfPlume = plumeW * 0.88;
        ctx.beginPath();
        ctx.moveTo(tailX, arcY0);
        if (hasQuad) {
          ctx.quadraticCurveTo(midArcX, arcCtrlY - halfPlume, headX, arcY2);
          ctx.quadraticCurveTo(midArcX, arcCtrlY + halfPlume, tailX, arcY0);
        } else {
          ctx.lineTo(midArcX, arcMidY - halfPlume);
          ctx.lineTo(headX, arcY2);
          ctx.lineTo(midArcX, arcMidY + halfPlume);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(PALETTE.elFire, alpha * 0.84 * fillMul);
        ctx.fill();
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.84 * strokeMul);
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Incandescent inner flame heart (executes in both full & reducedStimulus for exact fill parity)
        const heartHalf = halfPlume * 0.56;
        const heartTailX = tailX + (headX - tailX) * 0.1;
        const heartHeadX = tailX + Math.max(1, (headX - tailX) * 0.985);
        const heartTailFrac = clamp(heartTailX / dist, 0, 1);
        const heartHeadFrac = clamp(heartHeadX / dist, 0, 1);
        const heartY0 = 2 * heartTailFrac * (1 - heartTailFrac) * rawCurv;
        const heartY2 = 2 * heartHeadFrac * (1 - heartHeadFrac) * rawCurv;
        const heartCtrlY = (heartTailFrac + heartHeadFrac - 2 * heartTailFrac * heartHeadFrac) * rawCurv;
        const heartMidX = heartTailX + (heartHeadX - heartTailX) * 0.5;
        const heartUMid = (heartTailFrac + heartHeadFrac) * 0.5;
        const heartMidY = 2 * heartUMid * (1 - heartUMid) * rawCurv;
        ctx.beginPath();
        ctx.moveTo(heartTailX, heartY0);
        if (hasQuad) {
          ctx.quadraticCurveTo(heartMidX, heartCtrlY - heartHalf, heartHeadX, heartY2);
          ctx.quadraticCurveTo(heartMidX, heartCtrlY + heartHalf, heartTailX, heartY0);
        } else {
          ctx.lineTo(heartMidX, heartMidY - heartHalf);
          ctx.lineTo(heartHeadX, heartY2);
          ctx.lineTo(heartMidX, heartMidY + heartHalf);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.96 * fillMul);
        ctx.fill();

        // Vibrant leading-edge amber rim contrast stroke
        ctx.beginPath();
        ctx.moveTo(heartTailX, heartY0 - halfPlume * 0.25);
        if (hasQuad) {
          ctx.quadraticCurveTo(heartMidX, heartCtrlY - halfPlume * 0.88, headX, arcY2);
        } else {
          ctx.lineTo(heartMidX, heartMidY - halfPlume * 0.88);
          ctx.lineTo(headX, arcY2);
        }
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.96 * strokeMul);
        ctx.lineWidth = Math.max(1.2, (isUlt ? 2.4 : 1.7) * (1 - geomT * 0.3));
        ctx.lineCap = 'round';
        ctx.stroke();

        const lickCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
        for (let k = 0; k < lickCount; k++) {
          const side = k % 2 === 0 ? -1 : 1;
          const frac = 0.26 + (k / Math.max(1, lickCount)) * 0.48;
          const u = tailFrac + (headFrac - tailFrac) * frac;
          const lx = dist * u;
          const lyBase = 2 * u * (1 - u) * rawCurv;
          const tipX = lx - (18 + (isUlt ? 10 : 4)) * s;
          const tipY = lyBase + side * (halfPlume * 1.45);
          ctx.beginPath();
          ctx.moveTo(lx + 5 * s, lyBase + side * halfPlume * 0.35);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(lx - 7 * s, lyBase + side * halfPlume * 0.2);
          ctx.closePath();
          ctx.fillStyle = withAlpha(
            k % 2 === 0 ? PALETTE.amberBright : PALETTE.elFire,
            alpha * 0.84 * fillMul,
          );
          ctx.fill();
        }

        const fireCoreAlpha = resolveIvoryAlpha(alpha * 0.92 * coreFlareMul, opts);
        if (fireCoreAlpha > 0.005) {
          ctx.beginPath();
          ctx.moveTo(tailX, arcY0);
          if (hasQuad) {
            ctx.quadraticCurveTo(midArcX, arcCtrlY, headX, arcY2);
          } else {
            ctx.lineTo(midArcX, arcMidY);
            ctx.lineTo(headX, arcY2);
          }
          ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, fireCoreAlpha);
          ctx.lineWidth = Math.max(
            1.2,
            (isUlt ? 4.0 : isHeavyTier ? 3.2 : 2.4) * s * (1 - geomT * 0.35),
          );
          ctx.lineCap = 'round';
          ctx.stroke();
        }
        break;
      }

      const sway = Math.sin(seedPhase + t * 8 * motionMul) * 10 * s;
      ctx.beginPath();
      ctx.moveTo(tailX, 0);
      if (hasBezier) {
        ctx.bezierCurveTo(
          tailX + segLen * 0.32,
          -plumeW * 1.4 + sway,
          tailX + segLen * 0.72,
          -plumeW * 1.1 - sway * 0.5,
          headX,
          0,
        );
        ctx.bezierCurveTo(
          tailX + segLen * 0.72,
          plumeW * 1.1 - sway * 0.5,
          tailX + segLen * 0.32,
          plumeW * 1.4 + sway,
          tailX,
          0,
        );
      } else {
        ctx.lineTo(tailX + segLen * 0.55, -plumeW);
        ctx.lineTo(headX, 0);
        ctx.lineTo(tailX + segLen * 0.55, plumeW);
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.elFire, alpha * 0.84 * fillMul);
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.84 * strokeMul);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Incandescent inner flame heart (executes identically in full & reducedStimulus)
      const heartW = plumeW * 0.56;
      const heartTailX = tailX + (headX - tailX) * 0.1;
      const heartHeadX = tailX + Math.max(1, (headX - tailX) * 0.985);
      const heartSeg = Math.max(1, heartHeadX - heartTailX);
      ctx.beginPath();
      ctx.moveTo(heartTailX, 0);
      if (hasBezier) {
        ctx.bezierCurveTo(
          heartTailX + heartSeg * 0.34,
          -heartW * 1.35 + sway * 0.72,
          heartTailX + heartSeg * 0.74,
          -heartW * 1.05 - sway * 0.36,
          heartHeadX,
          0,
        );
        ctx.bezierCurveTo(
          heartTailX + heartSeg * 0.74,
          heartW * 1.05 - sway * 0.36,
          heartTailX + heartSeg * 0.34,
          heartW * 1.35 + sway * 0.72,
          heartTailX,
          0,
        );
      } else {
        ctx.lineTo(heartTailX + heartSeg * 0.55, -heartW);
        ctx.lineTo(heartHeadX, 0);
        ctx.lineTo(heartTailX + heartSeg * 0.55, heartW);
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.amberPrimary, alpha * 0.96 * fillMul);
      ctx.fill();

      // Crisp leading-edge amber rim highlight across all tiers
      ctx.beginPath();
      ctx.moveTo(tailX + segLen * 0.14, -plumeW * 0.52 + sway * 0.42);
      if (hasBezier) {
        ctx.bezierCurveTo(
          tailX + segLen * 0.42,
          -plumeW * 1.32 + sway * 0.86,
          tailX + segLen * 0.75,
          -plumeW * 1.02 - sway * 0.44,
          headX,
          0,
        );
      } else {
        ctx.lineTo(tailX + segLen * 0.55, -plumeW * 0.96);
        ctx.lineTo(headX, 0);
      }
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.96 * strokeMul);
      ctx.lineWidth = Math.max(1.2, (isUlt ? 2.4 : 1.7) * (1 - geomT * 0.3));
      ctx.lineCap = 'round';
      ctx.stroke();

      const lickCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
      for (let k = 0; k < lickCount; k++) {
        const side = k % 2 === 0 ? -1 : 1;
        const u = 0.26 + (k / Math.max(1, lickCount)) * 0.48;
        const lx = tailX + segLen * u;
        const ly = side * plumeW * 0.72;
        const tipX = lx - (22 + (isUlt ? 14 : 6)) * s;
        const tipY =
          side *
          (plumeW * (isUlt ? 2.15 : 1.75) +
            Math.sin(seedPhase + k * 2.1 + t * 6 * motionMul) * 4 * s);
        ctx.beginPath();
        ctx.moveTo(lx + 6 * s, ly * 0.55);
        if (hasBezier) {
          ctx.bezierCurveTo(lx - 4 * s, ly * 1.45, tipX + 10 * s, tipY, tipX, tipY);
          ctx.bezierCurveTo(
            tipX + 12 * s,
            ly * 1.05,
            lx - 6 * s,
            ly * 0.75,
            lx - 8 * s,
            ly * 0.35,
          );
        } else {
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(lx - 8 * s, ly * 0.35);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          k % 2 === 0 ? PALETTE.amberBright : PALETTE.elFire,
          alpha * 0.84 * fillMul,
        );
        ctx.fill();
      }

      if (isUlt) {
        ctx.beginPath();
        ctx.moveTo(tailX + segLen * 0.08, -plumeW * 1.35);
        if (hasBezier) {
          ctx.bezierCurveTo(
            tailX + segLen * 0.42,
            -plumeW * 2.15 + sway,
            tailX + segLen * 0.78,
            -plumeW * 1.65 - sway * 0.5,
            headX + 6 * s,
            0,
          );
        } else {
          ctx.lineTo(headX + 6 * s, 0);
        }
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.84 * strokeMul);
        ctx.lineWidth = Math.max(1.2, 2.4 * (1 - geomT * 0.35));
        ctx.stroke();
      }

      const fireCoreAlpha = resolveIvoryAlpha(alpha * 0.92 * coreFlareMul, opts);
      if (fireCoreAlpha > 0.005) {
        ctx.beginPath();
        ctx.moveTo(tailX + segLen * 0.18, 0);
        if (hasBezier) {
          ctx.bezierCurveTo(
            tailX + segLen * 0.45,
            sway * 0.5,
            tailX + segLen * 0.76,
            -sway * 0.4,
            headX - 3,
            0,
          );
        } else {
          ctx.lineTo(headX - 3, 0);
        }
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, fireCoreAlpha);
        ctx.lineWidth = Math.max(
          1.2,
          (isUlt ? 4.4 : isHeavyTier ? 3.4 : 2.6) * s * (1 - geomT * 0.35),
        );
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      break;
    }

    default:
      assertNever(element);
  }
  } finally {
    ctx.restore();
  }
}

// =============================================================================
// Phase 3: Elemental Impact Strikes (五行命中爆发)
// =============================================================================

export function drawFireStrike(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedStrikeInput(STAGED_EFFECT, t, e, alpha)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const s = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const angle = STAGED_EFFECT.angle;
  const color = STAGED_EFFECT.color;
  const isHeavy = STAGED_EFFECT.isHeavy;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;
  const rawSuppressFlare = STAGED_EFFECT.suppressCoreFlare;
  const strikeTiltOffsetRad = STAGED_EFFECT.strikeTiltOffsetRad;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasBezier = STAGED_CTX_CAPS.hasBezier;

  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = isBackRow ?? isBackRowX(x);
  const sClamp = Math.min(backRow ? 0.92 : 1.25, s);
  const sBaseClamp = Math.min(backRow ? 0.88 : 1.15, s);
  const sCurlClamp = Math.min(backRow ? 0.88 : 1.2, s);
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const resisted = isDisadvantage && !isCrit;
  const isAdvantage = isHeavy && !isDisadvantage && !isCrit && color === PALETTE.amberBright;
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const suppressFlare = rawSuppressFlare || resisted;
  const coronaR = Math.min(backRow ? 43 : 66, (26 + 20 * safeE) * s);
  const innerR = Math.min(backRow ? 34 : 54, (16 + 12 * safeE) * s);

  // 1. Blazing amber-orange scorch corona rings (>= 2 arc() calls)
  const coronaLw = Math.max(1.2, 3.2 * sClamp * (1 - safeT * 0.45));
  ctx.beginPath();
  ctx.arc(0, 2 * Math.min(backRow ? 0.85 : 1.1, s), coronaR, 0, Math.PI * 2);
  ctx.fillStyle = withAlpha(PALETTE.elFire, safeAlpha * (rm ? 0.12 * resistFillMul : 0.16 * fillMul));
  ctx.fill();
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.84 * strokeMul));
  ctx.lineWidth = coronaLw + 2.4;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.elFire, safeAlpha * (rm ? 0.45 * resistStrokeMul : 0.9 * strokeMul));
  ctx.lineWidth = coronaLw;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 2 * Math.min(backRow ? 0.85 : 1.1, s), innerR, 0, Math.PI * 2);
  ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.86 * strokeMul));
  ctx.lineWidth = Math.max(1, 2.0 * sClamp * (1 - safeT * 0.45));
  ctx.stroke();

  // 2. Surging asymmetrical flame tongues capped to 3 / 4 / 5 (light / heavy / ultimate)
  const isUltimate = skillTier === 'ultimate' || isDetonate;
  const tongueCount = isUltimate ? 5 : isHeavy || skillTier === 'heavy' ? 4 : 3;
  const motionTime = calm ? 0 : safeT;
  const tilt = resolveStrikeTiltOffset(strikeTiltOffsetRad, opts);
  const hasTilt = Math.abs(tilt) > 0.0001;
  if (hasTilt) {
    ctx.save();
  }
  try {
  if (hasTilt) {
    ctx.rotate(tilt * 0.55);
  }
  for (let i = 0; i < tongueCount; i++) {
    const norm = (i / (tongueCount - 1)) * 2 - 1;
    const baseX = norm * 22 * sClamp;
    const baseY = (14 - Math.abs(norm) * 5) * sBaseClamp;
    const h = Math.min(backRow ? 50 : 88, (44 - Math.abs(norm) * 10 + 14 * safeE) * s);
    const halfW = (11 - Math.abs(norm) * 2.5) * sClamp * (1 - motionTime * 0.3);
    const curl =
      Math.sin(seedPhase + i * 1.9 + motionTime * 5.2 * motionMul) * 12 * sCurlClamp +
      norm * 6 * sCurlClamp;
    const tipX = baseX + curl;
    const tipY = baseY - h;

    ctx.beginPath();
    ctx.moveTo(baseX - halfW, baseY);
    if (hasBezier) {
      ctx.bezierCurveTo(
        baseX - halfW * 1.35,
        baseY - h * 0.36,
        tipX - halfW * 0.72,
        baseY - h * 0.74,
        tipX,
        tipY,
      );
      ctx.bezierCurveTo(
        tipX + halfW * 0.65,
        baseY - h * 0.66,
        baseX + halfW * 1.25,
        baseY - h * 0.28,
        baseX + halfW,
        baseY,
      );
    } else {
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(baseX + halfW, baseY);
    }
    ctx.closePath();
    ctx.fillStyle = withAlpha(
      i % 2 === 0 ? PALETTE.elFire : PALETTE.amberBright,
      safeAlpha * (rm ? 0.2 * resistFillMul : 0.54 * fillMul),
    );
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.82 * strokeMul));
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Translucent inner flame core lick (suppressed in reducedMotion or governor-suppressed flare)
    if (!rm && !suppressFlare) {
      const coreH = h * 0.54;
      const coreW = halfW * 0.42;
      ctx.beginPath();
      ctx.moveTo(baseX - coreW, baseY - 2);
      if (hasBezier) {
        ctx.bezierCurveTo(
          baseX - coreW * 0.9,
          baseY - coreH * 0.5,
          baseX + curl * 0.55,
          baseY - coreH * 0.8,
          baseX + curl * 0.55,
          baseY - coreH,
        );
        ctx.bezierCurveTo(
          baseX + curl * 0.55 + coreW * 0.5,
          baseY - coreH * 0.65,
          baseX + coreW * 0.9,
          baseY - coreH * 0.35,
          baseX + coreW,
          baseY - 2,
        );
      } else {
        ctx.lineTo(baseX + curl * 0.55, baseY - coreH);
        ctx.lineTo(baseX + coreW, baseY - 2);
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, resolveIvoryAlpha(safeAlpha * 0.46, opts));
      ctx.fill();
    } else if (!rm && suppressFlare) {
      // Subtle non-ivory mineral inner ridge when core flare is suppressed (stroke-only, 0 #FFF6DF)
      const coreH = h * 0.5;
      const ridgeAlpha = Math.min(0.32, safeAlpha * 0.32 * strokeMul);
      if (ridgeAlpha > 0.005) {
        ctx.beginPath();
        ctx.moveTo(baseX, baseY - 3);
        if (hasBezier) {
          ctx.bezierCurveTo(
            baseX + curl * 0.18,
            baseY - coreH * 0.42,
            baseX + curl * 0.45,
            baseY - coreH * 0.78,
            baseX + curl * 0.52,
            baseY - coreH,
          );
        } else {
          ctx.lineTo(baseX + curl * 0.52, baseY - coreH);
        }
        ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, ridgeAlpha);
        ctx.lineWidth = Math.max(1.0, 1.35 * sClamp);
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }
  }
  } finally {
    if (hasTilt) {
      ctx.restore();
    }
  }
  drawResistedFractureAccent(
    ctx,
    resisted,
    skillTier,
    isHeavy,
    isDetonate,
    backRow,
    s,
    angle,
    safeT,
    safeE,
    safeAlpha,
    opts,
  );
  drawAdvantageBreakthroughAccent(ctx, isAdvantage, backRow, s, angle, safeT, safeE, safeAlpha, opts);
}

export function drawWaterStrike(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedStrikeInput(STAGED_EFFECT, t, e, alpha)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const y = STAGED_EFFECT.y;
  const sourceX = STAGED_EFFECT.sourceX;
  const sourceY = STAGED_EFFECT.sourceY;
  const s = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const angle = STAGED_EFFECT.angle;
  const color = STAGED_EFFECT.color;
  const isHeavy = STAGED_EFFECT.isHeavy;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;
  const rawSuppressFlare = STAGED_EFFECT.suppressCoreFlare;
  const strikeTiltOffsetRad = STAGED_EFFECT.strikeTiltOffsetRad;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasQuad = STAGED_CTX_CAPS.hasQuad;

  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = isBackRow ?? isBackRowX(x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const sBaseClamp = Math.min(backRow ? 0.88 : 1.15, s);
  const resisted = isDisadvantage && !isCrit;
  const isAdvantage = isHeavy && !isDisadvantage && !isCrit && color === PALETTE.amberBright;
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const suppressFlare = rawSuppressFlare || resisted;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;
  const groundY = backRow ? 22 : 28;

  // 1. Twin expanding concentric water ripple ellipses at unscaled ground plane
  const rxOuter = Math.min(backRow ? 54 : 80, (32 + 32 * safeE) * s);
  const ryOuter = rxOuter * 0.36;
  const rxInner = Math.min(backRow ? 36 : 54, (18 + 22 * (calm ? 0.45 : easeOutQuad(safeT))) * s);
  const ryInner = rxInner * 0.36;

  const outerRippleLw = Math.max(1.2, 2.6 * Math.min(backRow ? 0.92 : 1.25, s) * (1 - safeT * 0.42));
  ctx.beginPath();
  traceEllipseSafe(ctx, 0, groundY, rxOuter, ryOuter);
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.82 * strokeMul));
  ctx.lineWidth = outerRippleLw + 2.2;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.elWater, safeAlpha * (rm ? 0.48 * resistStrokeMul : 0.92 * strokeMul));
  ctx.lineWidth = outerRippleLw;
  ctx.stroke();

  ctx.beginPath();
  traceEllipseSafe(ctx, 0, groundY, rxInner, ryInner);
  ctx.strokeStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.84 * strokeMul));
  ctx.lineWidth = Math.max(1, 1.8 * Math.min(backRow ? 0.92 : 1.25, s) * (1 - safeT * 0.4));
  ctx.stroke();

  // 2. Sweeping crescent surging wave-crest wrapping across target (branch-cut-free elevation tilt; damped on back row for [J]/[K] clearance)
  ctx.save();
  try {
  ctx.rotate(
    computeStrikeElevationTilt(x, y, sourceX, sourceY, angle) -
      0.18 +
      resolveStrikeTiltOffset(strikeTiltOffsetRad, opts) * (backRow ? 0.35 : 1),
  );
  const span = Math.min(backRow ? 46 : 74, (40 + 18 * safeE) * s);
  const archH = Math.min(backRow ? 38 : 60, (30 + 12 * safeE) * s);
  const crestThick = (14 + 4 * (1 - (calm ? 0.45 : safeT))) * sClamp;

  ctx.beginPath();
  ctx.moveTo(-span, 10 * sBaseClamp);
  if (hasQuad) {
    ctx.quadraticCurveTo(-span * 0.15, -archH, span * 0.96, -8 * sBaseClamp);
    ctx.quadraticCurveTo(span * 0.25, -archH + crestThick * 1.45, -span, 10 * sBaseClamp);
  } else {
    ctx.lineTo(0, -archH);
    ctx.lineTo(span * 0.96, -8 * sBaseClamp);
    ctx.lineTo(0, -archH + crestThick);
  }
  ctx.closePath();
  ctx.fillStyle = withAlpha(PALETTE.elWater, safeAlpha * (rm ? 0.2 * resistFillMul : 0.56 * fillMul));
  ctx.fill();
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.44 * resistStrokeMul : 0.84 * strokeMul));
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const foamAlpha = resolveIvoryAlpha(safeAlpha * 0.86 * coreFlareMul, opts);
  if (foamAlpha > 0.005) {
    ctx.beginPath();
    ctx.moveTo(-span * 0.86, 5 * sBaseClamp);
    if (hasQuad) {
      ctx.quadraticCurveTo(-span * 0.08, -archH + 3, span * 0.92, -10 * sBaseClamp);
    } else {
      ctx.lineTo(span * 0.92, -10 * sBaseClamp);
    }
    ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, foamAlpha);
    ctx.lineWidth = Math.max(1.2, 2.6 * sClamp * (1 - safeT * 0.38));
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  const counterWaveLw = Math.max(1, 2.0 * sClamp * (1 - safeT * 0.4));
  ctx.beginPath();
  ctx.moveTo(-span * 0.68, 16 * sBaseClamp);
  if (hasQuad) {
    ctx.quadraticCurveTo(span * 0.06, -archH * 0.42, span * 0.72, 4 * sBaseClamp);
  } else {
    ctx.lineTo(span * 0.72, 4 * sBaseClamp);
  }
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.8 * strokeMul));
  ctx.lineWidth = counterWaveLw + 2.0;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.8 * strokeMul));
  ctx.lineWidth = counterWaveLw;
  ctx.stroke();

  const isUltimate = skillTier === 'ultimate' || isDetonate;
  if (isUltimate) {
    const ultArchH = Math.min(backRow ? 40 : 76, archH * 1.28);
    ctx.beginPath();
    ctx.moveTo(-span * 0.92, -4);
    if (hasQuad) {
      ctx.quadraticCurveTo(0, -ultArchH, span * 0.96, -18);
      ctx.quadraticCurveTo(span * 0.18, -ultArchH * 0.72, -span * 0.92, -4);
    } else {
      ctx.lineTo(0, -ultArchH);
      ctx.lineTo(span * 0.96, -18);
      ctx.lineTo(0, -ultArchH * 0.72);
    }
    ctx.closePath();
    ctx.fillStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.18 * resistFillMul : 0.4 * fillMul));
    ctx.fill();
    const ultFoamAlpha = resolveIvoryAlpha(safeAlpha * 0.82 * coreFlareMul, opts);
    if (ultFoamAlpha > 0.005) {
      ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, ultFoamAlpha);
      ctx.lineWidth = Math.max(1.1, 2.0 * sClamp * (1 - safeT * 0.35));
      ctx.stroke();
    }
  }

  const dropCount = isUltimate ? 4 : skillTier === 'heavy' ? 3 : 2;
  for (let k = 0; k < dropCount; k++) {
    const cx = backRow
      ? Math.min(34, span * (0.42 + k * 0.14))
      : Math.min(78, span * (0.48 + k * 0.18));
    const cy = Math.max(backRow ? -30 : -72, (-14 - k * 4.5 - 8 * safeE) * sClamp);
    ctx.beginPath();
    ctx.arc(
      cx,
      cy,
      Math.max(1.5, (5.2 - k * 0.85) * sClamp * (1 - (calm ? 0.45 : safeT) * 0.35)),
      -Math.PI * 0.9,
      Math.PI * 0.35,
    );
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.44 * resistStrokeMul : 0.88 * strokeMul));
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  } finally {
    ctx.restore();
  }
  drawResistedFractureAccent(
    ctx,
    resisted,
    skillTier,
    isHeavy,
    isDetonate,
    backRow,
    s,
    angle,
    safeT,
    safeE,
    safeAlpha,
    opts,
  );
  drawAdvantageBreakthroughAccent(ctx, isAdvantage, backRow, s, angle, safeT, safeE, safeAlpha, opts);
}

export function drawWoodStrike(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedStrikeInput(STAGED_EFFECT, t, e, alpha)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const y = STAGED_EFFECT.y;
  const sourceX = STAGED_EFFECT.sourceX;
  const sourceY = STAGED_EFFECT.sourceY;
  const s = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const angle = STAGED_EFFECT.angle;
  const color = STAGED_EFFECT.color;
  const isHeavy = STAGED_EFFECT.isHeavy;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;
  const strikeTiltOffsetRad = STAGED_EFFECT.strikeTiltOffsetRad;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasQuad = STAGED_CTX_CAPS.hasQuad;

  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = isBackRow ?? isBackRowX(x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const resisted = isDisadvantage && !isCrit;
  const isAdvantage = isHeavy && !isDisadvantage && !isCrit && color === PALETTE.amberBright;
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const isUltimate = skillTier === 'ultimate' || isDetonate;
  const isHeavyTier = skillTier === 'heavy';
  const lashCount = isHeavy || isUltimate ? 3 : 2;

  ctx.save();
  try {
  ctx.rotate(
    computeStrikeElevationTilt(x, y, sourceX, sourceY, angle) +
      resolveStrikeTiltOffset(strikeTiltOffsetRad, opts),
  );

  for (let v = 0; v < lashCount; v++) {
    const yShift = (v - (lashCount - 1) * 0.5) * 18 * sClamp;
    const span = Math.min(backRow ? 52 : 76, (40 + 18 * safeE) * s);
    const waveAmp = Math.min(backRow ? 24 : 34, (20 + 8 * safeE) * s) * (v % 2 === 0 ? 1 : -1);
    const x0 = -span;
    const y0 = yShift + waveAmp * 0.35;
    const cpx1 = -span * 0.35;
    const cpy1 = yShift - waveAmp;
    const mx = 0;
    const my = yShift;
    const cpx2 = span * 0.38;
    const cpy2 = yShift + waveAmp;
    const x2 = span;
    const y2 = yShift - waveAmp * 0.25;

    ctx.lineCap = 'round';
    traceWoodVine(ctx, x0, y0, cpx1, cpy1, mx, my, cpx2, cpy2, x2, y2, hasQuad);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.45 * resistStrokeMul : 0.86 * strokeMul));
    ctx.lineWidth = Math.max(1.5, (isHeavy ? 6.8 : 5.2) * sClamp * (1 - safeT * 0.4));
    ctx.stroke();

    traceWoodVine(ctx, x0, y0, cpx1, cpy1, mx, my, cpx2, cpy2, x2, y2, hasQuad);
    ctx.strokeStyle = withAlpha(
      v % 2 === 0 ? PALETTE.elWood : PALETTE.jadeMid,
      safeAlpha * (rm ? 0.5 * resistStrokeMul : 0.94 * strokeMul),
    );
    ctx.lineWidth = Math.max(1, (isHeavy ? 3.5 : 2.6) * sClamp * (1 - safeT * 0.4));
    ctx.stroke();

    traceWoodVine(ctx, x0, y0, cpx1, cpy1, mx, my, cpx2, cpy2, x2, y2, hasQuad);
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.72 * strokeMul));
    ctx.lineWidth = Math.max(0.8, 1.3 * sClamp * (1 - safeT * 0.4));
    ctx.stroke();

    const thornsPerLash = isHeavy || isHeavyTier ? 4 : 3;
    for (let k = 0; k < thornsPerLash; k++) {
      const u = (k + 0.5) / thornsPerLash;
      const px = x0 + (x2 - x0) * u;
      const py = yShift + Math.sin(u * Math.PI * 2 + v * 1.4) * waveAmp * 0.45;
      const side = (k + v) % 2 === 0 ? -1 : 1;
      const thornLen = (9 + 3.5 * safeE) * sClamp;
      const thornBase = 4.0 * sClamp;

      ctx.beginPath();
      ctx.moveTo(px - thornBase, py);
      ctx.lineTo(px + side * thornLen * 0.45, py + side * thornLen);
      ctx.lineTo(px + thornBase, py);
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.2 * resistFillMul : 0.88 * fillMul));
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.45 * resistStrokeMul : 0.82 * strokeMul));
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Swirling petal whorl ring framing the lash strike (frozen rotation in reducedMotion || reducedStimulus)
  const whorlR = Math.min(backRow ? 36 : 64, (26 + 18 * safeE) * s);
  const spinA = calm ? seedPhase : seedPhase + safeT * 1.6 * motionMul;
  ctx.beginPath();
  ctx.arc(0, 0, whorlR, spinA, spinA + Math.PI * 0.85);
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.32 * resistStrokeMul : 0.76 * strokeMul));
  ctx.lineWidth = 3.6;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.elWood, safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.72 * strokeMul));
  ctx.lineWidth = 1.6;
  ctx.stroke();
  if (isUltimate) {
    const spinB = calm ? seedPhase + Math.PI : seedPhase - safeT * 1.4 * motionMul + Math.PI;
    ctx.beginPath();
    ctx.arc(0, 0, Math.min(backRow ? 44 : 82, whorlR * 1.26), spinB, spinB + Math.PI * 1.15);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.32 * resistStrokeMul : 0.78 * strokeMul));
    ctx.lineWidth = 3.8;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.78 * strokeMul));
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }
  } finally {
    ctx.restore();
  }
  drawResistedFractureAccent(
    ctx,
    resisted,
    skillTier,
    isHeavy,
    isDetonate,
    backRow,
    s,
    angle,
    safeT,
    safeE,
    safeAlpha,
    opts,
  );
  drawAdvantageBreakthroughAccent(ctx, isAdvantage, backRow, s, angle, safeT, safeE, safeAlpha, opts);
}

export function drawMetalStrike(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedStrikeInput(STAGED_EFFECT, t, e, alpha)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const s = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const rawAngle = STAGED_EFFECT.angle;
  const color = STAGED_EFFECT.color;
  const isHeavy = STAGED_EFFECT.isHeavy;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;
  const rawSuppressFlare = STAGED_EFFECT.suppressCoreFlare;
  const strikeTiltOffsetRad = STAGED_EFFECT.strikeTiltOffsetRad;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }

  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = isBackRow ?? isBackRowX(x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const angle = rawAngle + resolveStrikeTiltOffset(strikeTiltOffsetRad, opts);
  const resisted = isDisadvantage && !isCrit;
  const isAdvantage = isHeavy && !isDisadvantage && !isCrit && color === PALETTE.amberBright;
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const isUltimate = skillTier === 'ultimate' || isDetonate;
  const bladeLen = Math.min(backRow ? 44 : 68, (48 + 22 * safeE) * s);
  const halfW =
    (6.2 + 2.0 * (1 - (calm ? 0.45 : safeT))) * sClamp * (1 - (calm ? 0.2 : safeT * 0.42));

  // 1. Twin (or triple on ultimate) razor-sharp metallic cross-slash sword beams (pure angular polygons, 0 beziers!)
  const suppressFlare = rawSuppressFlare || resisted;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;
  const slashOffsets = isUltimate ? METAL_SLASH_OFFSETS_ULT : METAL_SLASH_OFFSETS_STD;
  for (let i = 0; i < slashOffsets.length; i++) {
    const ang = angle + (slashOffsets[i] ?? 0);
    ctx.save();
    try {
    ctx.rotate(ang);

    ctx.beginPath();
    ctx.moveTo(-bladeLen, 0);
    ctx.lineTo(-bladeLen * 0.14, -halfW);
    ctx.lineTo(bladeLen, 0);
    ctx.lineTo(bladeLen * 0.14, halfW);
    ctx.closePath();
    ctx.fillStyle = withAlpha(
      i % 2 === 0 ? PALETTE.elMetal : PALETTE.amberBright,
      safeAlpha * (rm ? 0.2 * resistFillMul : 0.82 * fillMul),
    );
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.45 * resistStrokeMul : 0.9 * strokeMul));
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const coreStrokeAlpha = resolveIvoryAlpha(safeAlpha * 0.92 * coreFlareMul, opts);
    if (coreStrokeAlpha > 0.005) {
      ctx.beginPath();
      ctx.moveTo(-bladeLen * 0.94, 0);
      ctx.lineTo(bladeLen * 0.94, 0);
      ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, coreStrokeAlpha);
      ctx.lineWidth = Math.max(1.1, (isHeavy ? 2.8 : 2.0) * (1 - safeT * 0.4));
      ctx.lineCap = 'butt';
      ctx.stroke();
    }

    const offsetY = (i % 2 === 0 ? -1 : 1) * (11 + 7 * safeE) * sClamp;
    ctx.beginPath();
    ctx.moveTo(-bladeLen * 0.52, offsetY);
    ctx.lineTo(bladeLen * 0.58, offsetY);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.32 * resistStrokeMul : 0.72 * strokeMul));
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.elMetal, safeAlpha * (rm ? 0.35 * resistStrokeMul : 0.62 * strokeMul));
    ctx.lineWidth = 1.1;
    ctx.stroke();

    if (skillTier === 'heavy' || isUltimate) {
      const outerGleamAlpha = resolveIvoryAlpha(safeAlpha * 0.56 * coreFlareMul, opts);
      if (outerGleamAlpha > 0.005) {
        const outerY = offsetY * 1.45;
        ctx.beginPath();
        ctx.moveTo(-bladeLen * 0.36, outerY);
        ctx.lineTo(bladeLen * 0.42, outerY);
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, outerGleamAlpha);
        ctx.lineWidth = 1.0;
        ctx.stroke();
      }
    }
    } finally {
      ctx.restore();
    }
  }

  // 2. Crisp 4-point specular metallic glint right at the X-intersection (stroke-only in reducedMotion or governor-suppressed flare)
  const glintR = Math.min(backRow ? 26 : 36, (16 + 12 * safeE) * s);
  ctx.beginPath();
  traceFourPointStar(ctx, 0, 0, glintR, glintR * 0.16);
  if (!rm && !suppressFlare) {
    const glintFillAlpha = resolveIvoryAlpha(safeAlpha * 0.82, opts);
    if (glintFillAlpha > 0.005) {
      ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, glintFillAlpha);
      ctx.fill();
    }
  }
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.82 * strokeMul));
  ctx.lineWidth = 3.0;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.elMetal, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.9 * strokeMul));
  ctx.lineWidth = 1.2;
  ctx.stroke();

  if (!rm && suppressFlare) {
    // Subtle non-ivory mineral inner cross-edge at the X-intersection (stroke-only, 0 #FFF6DF, 0 curves)
    const innerEdgeR = glintR * 0.62;
    const innerEdgeAlpha = Math.min(0.32, safeAlpha * 0.32 * strokeMul);
    if (innerEdgeAlpha > 0.005) {
      ctx.beginPath();
      ctx.moveTo(-innerEdgeR, 0);
      ctx.lineTo(innerEdgeR, 0);
      ctx.moveTo(0, -innerEdgeR);
      ctx.lineTo(0, innerEdgeR);
      ctx.strokeStyle = withAlpha(PALETTE.elMetal, innerEdgeAlpha);
      ctx.lineWidth = 1.1;
      ctx.lineCap = 'butt';
      ctx.stroke();
    }
  }
  drawResistedFractureAccent(
    ctx,
    resisted,
    skillTier,
    isHeavy,
    isDetonate,
    backRow,
    s,
    rawAngle,
    safeT,
    safeE,
    safeAlpha,
    opts,
  );
  drawAdvantageBreakthroughAccent(
    ctx,
    isAdvantage,
    backRow,
    s,
    rawAngle,
    safeT,
    safeE,
    safeAlpha,
    opts,
  );
}

export function drawEarthStrike(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedStrikeInput(STAGED_EFFECT, t, e, alpha)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const s = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const angle = STAGED_EFFECT.angle;
  const color = STAGED_EFFECT.color;
  const isHeavy = STAGED_EFFECT.isHeavy;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;
  const strikeTiltOffsetRad = STAGED_EFFECT.strikeTiltOffsetRad;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }

  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const geomT = calm ? 0.45 : safeT;
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = isBackRow ?? isBackRowX(x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const sStrokeClamp = Math.min(backRow ? 0.92 : 1.25, s);
  const resisted = isDisadvantage && !isCrit;
  const isAdvantage = isHeavy && !isDisadvantage && !isCrit && color === PALETTE.amberBright;
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const isUltimate = skillTier === 'ultimate' || isDetonate;
  const isHeavyTier = skillTier === 'heavy';
  const groundY = backRow ? 22 : 28;

  // 1. Heavy downward seismic slam crush monolith plunging onto target (frozen under reducedMotion || reducedStimulus)
  const slamProgress = calm ? 1 : clamp(safeT / 0.28, 0, 1);
  const slamY = calm ? 0 : -(backRow ? 16 : 24) * sClamp * (1 - easeOutCubic(slamProgress));
  const monoMul = isUltimate ? 1.24 : isHeavyTier ? 1.1 : 1;
  const slamW = Math.min(backRow ? 32 : 44, (24 + 6 * (1 - geomT)) * s * monoMul);
  const slamH = Math.min(backRow ? 38 : 74, (40 + 10 * (1 - geomT)) * s * monoMul);
  const monoLw = Math.max(1.6, (isUltimate ? 3.2 : 2.6) * sStrokeClamp * (1 - geomT * 0.35));
  const tilt = resolveStrikeTiltOffset(strikeTiltOffsetRad, opts);
  const hasTilt = Math.abs(tilt) > 0.0001;
  if (hasTilt) {
    ctx.save();
  }
  try {
    if (hasTilt) {
      ctx.translate(0, groundY);
      ctx.rotate(tilt * 0.45);
      ctx.translate(0, -groundY);
    }

    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(0, groundY + slamY * 0.35);
    ctx.lineTo(slamW, groundY - slamH * 0.42 + slamY);
    ctx.lineTo(slamW * 0.65, groundY - slamH + slamY);
    ctx.lineTo(-slamW * 0.65, groundY - slamH + slamY);
    ctx.lineTo(-slamW, groundY - slamH * 0.42 + slamY);
    ctx.closePath();
    ctx.fillStyle = withAlpha(PALETTE.inkMid, safeAlpha * (rm ? 0.2 * resistFillMul : 0.62 * fillMul));
    ctx.fill();
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.9 * strokeMul));
    ctx.lineWidth = monoLw + 2.4;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.elEarth, safeAlpha * (rm ? 0.5 * resistStrokeMul : 0.95 * strokeMul));
    ctx.lineWidth = monoLw;
    ctx.stroke();

    // Sunlit right basalt-bronze bevel plane inside the plunging monolith
    ctx.beginPath();
    ctx.moveTo(0, groundY + slamY * 0.35);
    ctx.lineTo(slamW * 0.92, groundY - slamH * 0.42 + slamY);
    ctx.lineTo(slamW * 0.6, groundY - slamH * 0.94 + slamY);
    ctx.lineTo(0, groundY - slamH * 0.82 + slamY);
    ctx.closePath();
    ctx.fillStyle = withAlpha(PALETTE.elEarth, safeAlpha * (rm ? 0.16 * resistFillMul : 0.52 * fillMul));
    ctx.fill();

    // Crisp sunlit crown fracture ridge (independent path so 3 vertical crush lines stay uniquely ink-backed)
    ctx.beginPath();
    ctx.moveTo(-slamW * 0.58, groundY - slamH * 0.95 + slamY);
    ctx.lineTo(slamW * 0.6, groundY - slamH * 0.95 + slamY);
    ctx.lineTo(slamW * 0.92, groundY - slamH * 0.42 + slamY);
    ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.36 * resistStrokeMul : 0.86 * strokeMul));
    ctx.lineWidth = Math.max(1.2, (isUltimate ? 2.1 : 1.5) * sStrokeClamp * (1 - geomT * 0.3));
    ctx.stroke();

    // Downward kinetic crush velocity streaks
    for (let k = -1; k <= 1; k++) {
      const lx = k * 14 * sClamp;
      const crushLw = k === 0 ? 2.2 : 1.3;
      ctx.beginPath();
      ctx.moveTo(lx, groundY - slamH * 1.08);
      ctx.lineTo(lx, groundY - slamH * 0.25);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.3 * resistStrokeMul : 0.72 * strokeMul));
      ctx.lineWidth = crushLw + 1.8;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.35 * resistStrokeMul : 0.72 * strokeMul));
      ctx.lineWidth = crushLw;
      ctx.stroke();
    }
  } finally {
    if (hasTilt) {
      ctx.restore();
    }
  }

  // 2. Fractured basalt ground shockwave ellipse(s)
  const rx = Math.min(backRow ? 54 : 80, (34 + 38 * safeE) * s);
  const ry = rx * 0.34;
  const shockLw = Math.max(1.5, (isUltimate ? 3.8 : 3.2) * sStrokeClamp * (1 - geomT * 0.4));
  ctx.beginPath();
  traceEllipseSafe(ctx, 0, groundY, rx, ry);
  ctx.fillStyle = withAlpha(PALETTE.elEarth, safeAlpha * (rm ? 0.1 * resistFillMul : 0.22 * fillMul));
  ctx.fill();
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.86 * strokeMul));
  ctx.lineWidth = shockLw + 2.6;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.elEarth, safeAlpha * (rm ? 0.48 * resistStrokeMul : 0.94 * strokeMul));
  ctx.lineWidth = shockLw;
  ctx.stroke();

  if (isHeavyTier || isUltimate) {
    const innerShockLw = Math.max(1.1, (isUltimate ? 2.4 : 1.8) * sStrokeClamp * (1 - geomT * 0.4));
    ctx.beginPath();
    traceEllipseSafe(ctx, 0, groundY, rx * 0.62, ry * 0.62);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.3 * resistStrokeMul : 0.78 * strokeMul));
    ctx.lineWidth = innerShockLw + 2.2;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.elEarth, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.86 * strokeMul));
    ctx.lineWidth = innerShockLw;
    ctx.stroke();
  }

  // 3. Heavy inkDeep-backed jagged radiating basalt ground fissure cracks
  const crackCount = isUltimate ? 8 : isHeavy || isHeavyTier ? 6 : 5;
  const crackLw = Math.max(1.3, (isUltimate ? 2.4 : 1.8) * sStrokeClamp * (1 - geomT * 0.35));
  for (let i = 0; i < crackCount; i++) {
    const ang = (i / crackCount) * Math.PI * 2 + seedPhase * 0.4;
    const len = Math.min(backRow ? 50 : 74, (28 + 34 * safeE) * s);
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang) * 0.42;
    const perpX = -Math.sin(ang);
    const perpY = Math.cos(ang) * 0.42;
    const jag = (i % 2 === 0 ? 1 : -1) * 7.2 * sClamp;

    const x1 = cosA * len * 0.36 + perpX * jag;
    const y1 = groundY + sinA * len * 0.36 + perpY * jag;
    const x2 = cosA * len * 0.72 - perpX * jag * 0.85;
    const y2 = groundY + sinA * len * 0.72 - perpY * jag * 0.85;
    const x3 = cosA * len;
    const y3 = groundY + sinA * len;

    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.45 * resistStrokeMul : 0.92 * strokeMul));
    ctx.lineWidth = crackLw + 2.8;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.elEarth, safeAlpha * (rm ? 0.48 * resistStrokeMul : 0.94 * strokeMul));
    ctx.lineWidth = crackLw;
    ctx.stroke();

    if (isUltimate && i % 2 === 0) {
      // Inner sunlit amber fracture glint along primary ultimate fault lines (independent pathId)
      ctx.beginPath();
      ctx.moveTo(0, groundY);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.32 * resistStrokeMul : 0.78 * strokeMul));
      ctx.lineWidth = Math.max(0.9, crackLw * 0.45);
      ctx.stroke();
    }
  }

  // 4. Erupting faceted trapezoidal basalt/bronze monolith flank pillars
  const toothPairs = isUltimate ? 2 : 1;
  for (let pair = 0; pair < toothPairs; pair++) {
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const side = sideIdx === 0 ? -1 : 1;
      const px = side * Math.min(backRow ? 42 : 62, (22 + 10 * safeE + pair * 17) * sClamp);
      const py = groundY;
      const ph = Math.min(
        backRow ? 38 : 56,
        ((isUltimate ? 28 : isHeavyTier ? 24 : 20) +
          14 * safeE +
          (pair === 0 && isUltimate ? 10 : -5 * pair)) *
          sClamp *
          (1 - (calm ? 0.15 : safeT * 0.3)),
      );
      const pw = Math.min(
        backRow ? 11.5 : 15.5,
        ((isUltimate ? 12.5 : isHeavyTier ? 11 : 9.2) - pair * 2.2) * sClamp,
      );
      const innerBaseX = px - side * pw * 0.85;
      const innerCrownX = px - side * pw * 0.42;
      const innerCrownY = py - ph * 0.86;
      const outerPeakX = px + side * pw * 0.48;
      const outerPeakY = py - ph;
      const outerShoulderX = px + side * pw * 0.88;
      const outerShoulderY = py - ph * 0.48;
      const outerBaseX = px + side * pw;

      ctx.beginPath();
      ctx.moveTo(innerBaseX, py);
      ctx.lineTo(innerCrownX, innerCrownY);
      ctx.lineTo(outerPeakX, outerPeakY);
      ctx.lineTo(outerShoulderX, outerShoulderY);
      ctx.lineTo(outerBaseX, py);
      ctx.closePath();
      ctx.fillStyle = withAlpha(
        pair === 0 ? PALETTE.elEarth : PALETTE.amberMuted,
        safeAlpha * (rm ? 0.2 * resistFillMul : 0.8 * fillMul),
      );
      ctx.fill();

      // Shaded inner basalt bevel facet for weighty 3D rock volume
      ctx.beginPath();
      ctx.moveTo(innerBaseX, py);
      ctx.lineTo(innerCrownX, innerCrownY);
      ctx.lineTo(px + side * pw * 0.06, py - ph * 0.78);
      ctx.lineTo(px - side * pw * 0.05, py);
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.inkMid, safeAlpha * (rm ? 0.16 * resistFillMul : 0.64 * fillMul));
      ctx.fill();

      // Heavy dark-ink monolith outline
      ctx.beginPath();
      ctx.moveTo(innerBaseX, py);
      ctx.lineTo(innerCrownX, innerCrownY);
      ctx.lineTo(outerPeakX, outerPeakY);
      ctx.lineTo(outerShoulderX, outerShoulderY);
      ctx.lineTo(outerBaseX, py);
      ctx.closePath();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.45 * resistStrokeMul : 0.92 * strokeMul));
      ctx.lineWidth = isUltimate ? 2.0 : 1.7;
      ctx.stroke();

      // Crisp sunlit amber fracture rim along crown & outer edge (independent pathId)
      ctx.beginPath();
      ctx.moveTo(innerCrownX, innerCrownY);
      ctx.lineTo(outerPeakX, outerPeakY);
      ctx.lineTo(outerShoulderX, outerShoulderY);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * (rm ? 0.36 * resistStrokeMul : 0.88 * strokeMul));
      ctx.lineWidth = isUltimate ? 1.6 : 1.2;
      ctx.stroke();
    }
  }
  drawResistedFractureAccent(
    ctx,
    resisted,
    skillTier,
    isHeavy,
    isDetonate,
    backRow,
    s,
    angle,
    safeT,
    safeE,
    safeAlpha,
    opts,
  );
  drawAdvantageBreakthroughAccent(ctx, isAdvantage, backRow, s, angle, safeT, safeE, safeAlpha, opts);
}

export function drawUltimateSealRing(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedStrikeInput(STAGED_EFFECT, t, e, alpha)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const scale = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const element = STAGED_EFFECT.element;
  const secondaryColor = STAGED_EFFECT.secondaryColor;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }

  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const geomT = calm ? 0.45 : safeT;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = isBackRow ?? isBackRowX(x);
  const sealR = Math.min(backRow ? 44 : 68, (40 + 30 * safeE) * scale);
  const resisted = isDisadvantage && !isCrit;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const ringAlphaMul = rm ? 0.35 * resistStrokeMul : 0.82 * strokeMul;
  const sealLw = Math.max(1.1, 2.4 * (1 - geomT * 0.45));
  const detLw = Math.max(1, 1.8 * (1 - geomT * 0.45));
  const sealInkAlpha = safeAlpha * (rm ? 0.3 * resistStrokeMul : 0.78 * strokeMul);
  const outerRingColor =
    resisted && secondaryColor.trim().toUpperCase() === WARM_IVORY_GLOW
      ? element !== null
        ? ELEMENT_COLORS[element]
        : PALETTE.textSecondary
      : secondaryColor;
  if (element === 'metal' || element === 'earth') {
    // Pure angular octagonal seal (0 bezier curves!)
    ctx.beginPath();
    for (let v = 0; v < 8; v++) {
      const ang = (v / 8) * Math.PI * 2 + seedPhase * 0.25;
      const px = Math.cos(ang) * sealR;
      const py = Math.sin(ang) * sealR;
      if (v === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, sealInkAlpha);
    ctx.lineWidth = sealLw + 2.4;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(outerRingColor, safeAlpha * ringAlphaMul);
    ctx.lineWidth = sealLw;
    ctx.stroke();

    if (isDetonate) {
      const detR = sealR * 0.72;
      ctx.beginPath();
      for (let v = 0; v < 8; v++) {
        const ang = (v / 8) * Math.PI * 2 - seedPhase * 0.25 + Math.PI / 8;
        const px = Math.cos(ang) * detR;
        const py = Math.sin(ang) * detR;
        if (v === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * ringAlphaMul);
      ctx.lineWidth = detLw;
      ctx.stroke();
    }
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, sealR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, sealInkAlpha);
    ctx.lineWidth = sealLw + 2.4;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(outerRingColor, safeAlpha * ringAlphaMul);
    ctx.lineWidth = sealLw;
    ctx.stroke();

    if (isDetonate) {
      ctx.beginPath();
      ctx.arc(0, 0, sealR * 0.72, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, safeAlpha * ringAlphaMul);
      ctx.lineWidth = detLw;
      ctx.stroke();
    }
  }
}

// =============================================================================
// Phase 4: Post-Impact Elemental Residue (五行残痕)
// =============================================================================

export function drawElementResidue(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect)) {
    return;
  }
  const element = STAGED_EFFECT.element;
  const ageMs = STAGED_EFFECT.ageMs;
  const durationMs = STAGED_EFFECT.durationMs;
  if (
    element === null ||
    !isValidStagedTimedEffect(STAGED_EFFECT) ||
    ageMs < RESIDUE_ONSET_DELAY_MS ||
    ageMs >= durationMs ||
    durationMs <= RESIDUE_ONSET_DELAY_MS
  ) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const y = STAGED_EFFECT.y;
  const scale = STAGED_EFFECT.scale;
  const isBackRow = STAGED_EFFECT.isBackRow;
  const angle = STAGED_EFFECT.angle;
  const seedPhase = STAGED_EFFECT.seedPhase;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const isCrit = STAGED_EFFECT.isCrit;
  const isDisadvantage = STAGED_EFFECT.isDisadvantage;
  const color = STAGED_EFFECT.color;
  const suppressFlare = STAGED_EFFECT.suppressCoreFlare;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasBezier = STAGED_CTX_CAPS.hasBezier;
  const hasQuad = STAGED_CTX_CAPS.hasQuad;

  const activeDurationMs = Math.max(1, durationMs - RESIDUE_ONSET_DELAY_MS);
  const t = clamp((ageMs - RESIDUE_ONSET_DELAY_MS) / activeDurationMs, 0, 1);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const geomT = calm ? 0.45 : t;
  // Blooms cleanly after impact clears (>=55ms stagger -> ramps 0..0.42), then fades smoothly
  const alpha =
    t < 0.22
      ? 0.42 * easeOutQuad(t / 0.22)
      : 0.42 * (1 - easeInOutQuad((t - 0.22) / 0.78));
  if (alpha <= 0.01) return;

  const backRow = isBackRow ?? isBackRowX(x);
  const s = Math.min(backRow ? 0.94 : 1.26, scale);
  const gy = backRow ? 22 : 28;
  const isHeavyTier = skillTier === 'heavy';
  const isUlt = skillTier === 'ultimate' || isDetonate;
  const resisted = isDisadvantage && !isCrit;
  const isAdvantageResidue = color === PALETTE.amberBright && !isDisadvantage && !isCrit;
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const fillMul = (opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const suppressIvory = suppressFlare || resisted;
  const coreFlareMul = suppressIvory ? SUPPRESSED_CORE_FLARE_FACTOR : 1;

  ctx.save();
  try {
  ctx.translate(x, y);

  // Reduced motion: 5 pairwise-distinct static ink-backed stroke-only CVD marks fading smoothly (0 fills, 0 rotations)
  if (opts.reducedMotion) {
    const rmAlpha = Math.min(0.35, alpha * 0.85) * resistStrokeMul;
    const rmInkAlpha = rmAlpha * 0.6;
    if (element === 'metal') {
      // X-slash scar + tiny center diamond reticle (0 curves, 0 arcs)
      ctx.beginPath();
      ctx.moveTo(-22 * s, -12 * s);
      ctx.lineTo(22 * s, 12 * s);
      ctx.moveTo(-18 * s, 14 * s);
      ctx.lineTo(18 * s, -14 * s);
      traceDiamond(ctx, 0, 0, 5.5 * s, 5.5 * s);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elMetal, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (element === 'wood') {
      // Curved vine arch + 2 static stroke-only V-thorn notches along the arch
      ctx.beginPath();
      ctx.moveTo(-24 * s, gy);
      if (hasQuad) {
        ctx.quadraticCurveTo(0, gy - 12 * s, 24 * s, gy);
      } else {
        ctx.lineTo(0, gy - 6 * s);
        ctx.lineTo(24 * s, gy);
      }
      ctx.moveTo(-15 * s, gy - 3.5 * s);
      ctx.lineTo(-11.5 * s, gy - 11 * s);
      ctx.lineTo(-8.5 * s, gy - 5.2 * s);
      ctx.moveTo(8.5 * s, gy - 5.2 * s);
      ctx.lineTo(11.5 * s, gy - 11 * s);
      ctx.lineTo(15 * s, gy - 3.5 * s);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elWood, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (element === 'water') {
      // Twin concentric ground-plane ripple ellipses (rx = 30*s and 17*s)
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, gy, 30 * s, 11 * s);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elWater, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      traceEllipseSafe(ctx, 0, gy, 17 * s, 6.2 * s);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elWater, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (element === 'fire') {
      // Ground-plane scorch ellipse + 2 static rising flame-wisp strokes above gy (h <= 18*s)
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, gy, 24 * s, 8.5 * s);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elFire, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      const wispH1 = 18 * s;
      const wispH2 = 14 * s;
      ctx.moveTo(-8 * s, gy - 2 * s);
      if (hasBezier) {
        ctx.bezierCurveTo(-13 * s, gy - wispH1 * 0.45, -4 * s, gy - wispH1 * 0.78, -6 * s, gy - wispH1);
      } else {
        ctx.lineTo(-10 * s, gy - wispH1 * 0.55);
        ctx.lineTo(-6 * s, gy - wispH1);
      }
      ctx.moveTo(9 * s, gy - 2 * s);
      if (hasBezier) {
        ctx.bezierCurveTo(14 * s, gy - wispH2 * 0.45, 6 * s, gy - wispH2 * 0.78, 8 * s, gy - wispH2);
      } else {
        ctx.lineTo(11 * s, gy - wispH2 * 0.55);
        ctx.lineTo(8 * s, gy - wispH2);
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elFire, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      // Earth: jagged main ground fissure + forked secondary hairline crack (lineTo only)
      ctx.beginPath();
      ctx.moveTo(-26 * s, gy + 1 * s);
      ctx.lineTo(-10 * s, gy - 4 * s);
      ctx.lineTo(6 * s, gy + 2 * s);
      ctx.lineTo(24 * s, gy - 2 * s);
      ctx.moveTo(-10 * s, gy - 4 * s);
      ctx.lineTo(-2 * s, gy - 11 * s);
      ctx.lineTo(8 * s, gy - 8 * s);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, rmInkAlpha);
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elEarth, rmAlpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    drawAdvantageResidueNotches(
      ctx,
      isAdvantageResidue,
      angle,
      backRow,
      s,
      e,
      geomT,
      alpha,
      strokeMul,
      true,
      rmAlpha,
    );
    return;
  }

  switch (element) {
    case 'metal': {
      // Lingering diagonal metallic slash-scar gleam lines slowly cooling & vanishing (0 beziers, 0 arcs!)
      const scarCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
      const useIvoryScar = !opts.reducedStimulus && !suppressIvory && t < 0.35;
      const scarColor = useIvoryScar
        ? WARM_IVORY_GLOW
        : geomT < 0.7
          ? PALETTE.elMetal
          : PALETTE.borderStrong;
      const scarAlpha = useIvoryScar
        ? resolveIvoryAlpha(alpha * 0.82 * coreFlareMul, opts)
        : alpha * 0.82 * strokeMul;
      const useIvoryTick = !opts.reducedStimulus && !suppressIvory;
      const tickColor = useIvoryTick ? WARM_IVORY_GLOW : PALETTE.elMetal;
      const tickAlpha =
        opts.reducedStimulus || suppressFlare
          ? 0
          : useIvoryTick
            ? resolveIvoryAlpha(alpha * 0.65 * coreFlareMul, opts)
            : alpha * 0.65 * strokeMul;
      for (let i = 0; i < scarCount; i++) {
        const ang =
          angle +
          (i % 2 === 0 ? -0.58 : 0.58) +
          (i >= 2 ? (i === 2 ? -0.22 : 0.22) : 0);
        const len = Math.min(backRow ? 44 : 64, (34 + 14 * e + (i < 2 ? 8 : 0)) * s);
        const ox = (i - (scarCount - 1) * 0.5) * 6 * s;
        const oy = (i % 2 === 0 ? -4 : 4) * s;
        const dx = Math.cos(ang) * len;
        const dy = Math.sin(ang) * len;
        if (scarAlpha > 0.005) {
          const scarLw = Math.max(0.8, (2.2 - geomT * 1.2) * (i < 2 ? 1 : 0.75));
          ctx.beginPath();
          ctx.moveTo(ox - dx, oy - dy);
          ctx.lineTo(ox + dx, oy + dy);
          ctx.lineCap = 'butt';
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.64 * strokeMul);
          ctx.lineWidth = scarLw + 1.8;
          ctx.stroke();
          ctx.strokeStyle = withAlpha(scarColor, scarAlpha);
          ctx.lineWidth = scarLw;
          ctx.stroke();
        }

        if (tickAlpha > 0.005) {
          const tick = 5.5 * s * (1 - geomT * 0.5);
          ctx.beginPath();
          ctx.moveTo(ox - tick, oy);
          ctx.lineTo(ox + tick, oy);
          ctx.moveTo(ox, oy - tick);
          ctx.lineTo(ox, oy + tick);
          ctx.strokeStyle = withAlpha(tickColor, tickAlpha);
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
      }
      break;
    }

    case 'wood': {
      // Uncoiling faded thorn ring + slowly drifting cut leaf-blades
      const ringR = Math.min(backRow ? 36 : 50, (20 + 18 * e) * s);
      const ringLw = Math.max(0.9, 1.8 * (1 - geomT * 0.45));
      ctx.beginPath();
      ctx.arc(
        0,
        12 * s,
        ringR,
        seedPhase + t * 0.8 * motionMul,
        seedPhase + t * 0.8 * motionMul + Math.PI * 1.15,
      );
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.64 * strokeMul);
      ctx.lineWidth = ringLw + 1.8;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elWood, alpha * 0.58 * strokeMul);
      ctx.lineWidth = ringLw;
      ctx.stroke();

      const leafCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let i = 0; i < leafCount; i++) {
        const ang = seedPhase + (i / leafCount) * Math.PI * 2 + t * 0.6 * motionMul;
        const drift = Math.min(backRow ? 38 : 52, (16 + 24 * e) * s);
        const lx = Math.cos(ang) * drift;
        const ly = Math.sin(ang) * drift * 0.55 + (calm ? 6 * s : 14 * t * s);
        const r = (5.5 + (i % 2) * 1.8) * s * (1 - geomT * 0.25);
        ctx.save();
        try {
          ctx.translate(lx, ly);
          ctx.rotate(ang + t * 2.2 * motionMul);
          ctx.beginPath();
          traceLeafShape(ctx, r, r * 0.75, r * 0.55, hasQuad);
          ctx.fillStyle = withAlpha(
            i % 2 === 0 ? PALETTE.elWood : PALETTE.jadeBright,
            alpha * 0.76 * fillMul,
          );
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(-r * 0.7, 0);
          ctx.lineTo(r * 0.7, 0);
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.7 * strokeMul);
          ctx.lineWidth = 0.9;
          ctx.stroke();
        } finally {
          ctx.restore();
        }
      }
      break;
    }

    case 'water': {
      // Slow expanding tranquil water ripples & rising translucent mist beads at unscaled ground plane
      const rippleCount = isUlt ? 3 : 2;
      for (let i = 0; i < rippleCount; i++) {
        const rx = Math.min(backRow ? 50 : 76, (22 + 34 * e + i * 14 * e) * s);
        const ry = rx * 0.34;
        const rippleLw = Math.max(0.9, (2.0 - i * 0.4) * (1 - geomT * 0.4));
        ctx.beginPath();
        traceEllipseSafe(ctx, 0, gy, rx, ry);
        ctx.strokeStyle = withAlpha(
          PALETTE.inkDeep,
          alpha * (i === 0 ? 0.64 : 0.52) * strokeMul,
        );
        ctx.lineWidth = rippleLw + 1.8;
        ctx.stroke();
        ctx.strokeStyle = withAlpha(
          i % 2 === 0 ? PALETTE.elWater : PALETTE.jadeBright,
          alpha * (0.72 - i * 0.16) * strokeMul,
        );
        ctx.lineWidth = rippleLw;
        ctx.stroke();
      }

      const beadCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let i = 0; i < beadCount; i++) {
        const norm = (i / Math.max(1, beadCount - 1)) * 2 - 1;
        const bx = norm * 28 * s + Math.sin(seedPhase + i * 2.1 + t * 3.5 * motionMul) * 4 * s;
        const by = Math.max(gy - (backRow ? 46 : 66), gy - (10 + 34 * e + (i % 3) * 8) * s);
        const br = Math.max(1.2, (2.8 + (i % 2) * 0.9) * s * (1 - geomT * 0.3));
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        const useIvoryBead = i % 2 !== 0 && !opts.reducedStimulus && !suppressIvory;
        ctx.fillStyle = withAlpha(
          useIvoryBead ? WARM_IVORY_GLOW : PALETTE.jadeBright,
          useIvoryBead ? resolveIvoryAlpha(alpha * 0.62, opts) : alpha * 0.62 * fillMul,
        );
        ctx.fill();
      }
      break;
    }

    case 'fire': {
      // Glowing scorched earth ember-rune ring with faint rising bezier heat wisps
      const rx = Math.min(backRow ? 46 : 64, (26 + 22 * e) * s);
      const ry = rx * 0.35;
      const scorchLw = Math.max(1, 2.2 * (1 - geomT * 0.45));
      ctx.beginPath();
      traceEllipseSafe(ctx, 0, gy, rx, ry);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.64 * strokeMul);
      ctx.lineWidth = scorchLw + 1.8;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elFire, alpha * 0.78 * strokeMul);
      ctx.lineWidth = scorchLw;
      ctx.stroke();

      const wispCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let i = 0; i < wispCount; i++) {
        const norm = (i / Math.max(1, wispCount - 1)) * 2 - 1;
        const bx = norm * 22 * s;
        const wh = Math.min(backRow ? 44 : 62, (22 + 28 * e - Math.abs(norm) * 6) * s);
        const sway = Math.sin(seedPhase + i * 2.3 + t * 6 * motionMul) * 7 * s;
        ctx.beginPath();
        ctx.moveTo(bx, gy);
        if (hasBezier) {
          ctx.bezierCurveTo(
            bx - sway,
            gy - wh * 0.35,
            bx + sway,
            gy - wh * 0.7,
            bx + sway * 0.5,
            gy - wh,
          );
        } else {
          ctx.lineTo(bx + sway * 0.5, gy - wh);
        }
        ctx.strokeStyle = withAlpha(
          i % 2 === 0 ? PALETTE.amberBright : PALETTE.elFire,
          alpha * 0.76 * strokeMul,
        );
        ctx.lineWidth = Math.max(0.9, 1.8 * (1 - geomT * 0.45));
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      break;
    }

    case 'earth': {
      // Lingering cracked basalt ground fissures & settling angular stone dust wedges
      const crackCount = isUlt ? 6 : isHeavyTier ? 5 : 4;
      for (let i = 0; i < crackCount; i++) {
        const ang = (i / crackCount) * Math.PI * 2 + seedPhase * 0.5;
        const len = Math.min(backRow ? 46 : 64, (24 + 26 * e) * s);
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang) * 0.38;
        const jag = (i % 2 === 0 ? 1 : -1) * 5.5 * s;
        const crackLw = Math.max(0.9, 1.8 * (1 - geomT * 0.45));
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cosA * len * 0.5 - sinA * jag, gy + sinA * len * 0.5 + cosA * jag * 0.35);
        ctx.lineTo(cosA * len, gy + sinA * len);
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.64 * strokeMul);
        ctx.lineWidth = crackLw + 1.8;
        ctx.stroke();
        ctx.strokeStyle = withAlpha(PALETTE.elEarth, alpha * 0.76 * strokeMul);
        ctx.lineWidth = crackLw;
        ctx.stroke();
      }

      const wedgeCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
      for (let i = 0; i < wedgeCount; i++) {
        const norm = (i / Math.max(1, wedgeCount - 1)) * 2 - 1;
        const wx = norm * 28 * s;
        const settleY = gy - (1 - e) * 14 * s;
        const ws = 5.5 * s;
        ctx.beginPath();
        ctx.moveTo(wx - ws, settleY);
        ctx.lineTo(wx + norm * 2 * s, settleY - ws * 1.15);
        ctx.lineTo(wx + ws, settleY);
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          i % 2 === 0 ? PALETTE.elEarth : PALETTE.inkMid,
          alpha * 0.72 * fillMul,
        );
        ctx.fill();
      }
      break;
    }

    default:
      assertNever(element);
  }
  drawAdvantageResidueNotches(
    ctx,
    isAdvantageResidue,
    angle,
    backRow,
    s,
    e,
    geomT,
    alpha,
    strokeMul,
    false,
    0,
  );
  } finally {
    ctx.restore();
  }
}

// =============================================================================
// AoE Cross-Row Sweeping Wave (全排横扫波)
// =============================================================================

export function drawAoeSweepEffect(
  ctx: CanvasRenderingContext2D,
  rawEffect: ElementalEffectView,
  rawOpts: ElementalDrawOptions,
): void {
  if (!ctx || typeof ctx !== 'object') {
    return;
  }
  const opts = readElementalDrawOptions(rawOpts);
  if (opts === null || !stageElementalEffect(rawEffect) || !isValidStagedTimedEffect(STAGED_EFFECT)) {
    return;
  }
  const x = STAGED_EFFECT.x;
  const y = STAGED_EFFECT.y;
  const sourceX = STAGED_EFFECT.sourceX;
  const sourceY = STAGED_EFFECT.sourceY;
  const spanX = STAGED_EFFECT.spanX;
  const spanY = STAGED_EFFECT.spanY;
  const ageMs = STAGED_EFFECT.ageMs;
  const durationMs = STAGED_EFFECT.durationMs;
  const scale = STAGED_EFFECT.scale;
  const safeAngle = STAGED_EFFECT.angle;
  const element = STAGED_EFFECT.element;
  const color = STAGED_EFFECT.color;
  const isHeavy = STAGED_EFFECT.isHeavy;
  const skillTier = STAGED_EFFECT.skillTier;
  const isDetonate = STAGED_EFFECT.isDetonate;
  const suppressFlare = STAGED_EFFECT.suppressCoreFlare;

  if (!hasVfxElementDrawContext(ctx)) {
    return;
  }
  const hasBezier = STAGED_CTX_CAPS.hasBezier;
  const hasQuad = STAGED_CTX_CAPS.hasQuad;

  const t = clamp(ageMs / durationMs, 0, 1);
  const rm = opts.reducedMotion;
  const rs = opts.reducedStimulus;
  const calm = rm || rs;

  // Calm modes use a shorter, restrained static/fading silhouette (capped opacity <= 0.38, zero bright flare)
  if (calm && t >= 0.75) {
    return;
  }

  const s = Math.min(1.25, scale);
  let startX = x;
  let startY = y;
  let endX: number;
  let endY: number;

  const explicitSpanDist =
    Number.isFinite(spanX) && Number.isFinite(spanY) ? Math.hypot(spanX - x, spanY - y) : 0;
  const hasExplicitSpan = Number.isFinite(explicitSpanDist) && explicitSpanDist >= 8;

  if (hasExplicitSpan) {
    endX = spanX;
    endY = spanY;
  } else {
    let dirX = Math.cos(safeAngle);
    let dirY = Math.sin(safeAngle);
    if (Number.isFinite(sourceX) && Number.isFinite(sourceY)) {
      const sdx = x - sourceX;
      const sdy = y - sourceY;
      const sDist = Math.hypot(sdx, sdy);
      if (Number.isFinite(sDist) && sDist >= 4) {
        dirX = sdx / sDist;
        dirY = sdy / sDist;
      }
    }
    const halfFallback = Math.min(80, 66 * s);
    startX = x - dirX * halfFallback;
    startY = y - dirY * halfFallback;
    endX = x + dirX * halfFallback;
    endY = y + dirY * halfFallback;
  }

  const spanDx = endX - startX;
  const spanDy = endY - startY;
  const spanLen = Math.hypot(spanDx, spanDy);
  if (!Number.isFinite(spanLen) || spanLen < 4) {
    return;
  }

  const sweepAngle = Math.atan2(spanDy, spanDx);
  const upY = spanDx < 0 ? 1 : -1;
  const elemColor = element !== null ? ELEMENT_COLORS[element] : color;
  const isHeavyTier = skillTier === 'heavy' || isHeavy;
  const isUlt = skillTier === 'ultimate' || isDetonate;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;

  ctx.save();
  try {
  ctx.translate(startX, startY);
  ctx.rotate(sweepAngle);

  // Calm modes (reducedMotion || reducedStimulus): low-alpha static/fading geometric silhouette (<= 0.38, 0 bright flares)
  if (calm) {
    const calmT = clamp(t / 0.75, 0, 1);
    const calmAlpha = (rm ? 0.32 : 0.35) * (1 - easeOutQuad(calmT));
    if (calmAlpha <= 0.01) {
      return;
    }
    const calmBand = Math.min(MAX_AOE_SWEEP_HALF_BAND * 0.85, 18 * s);
    const midX = spanLen * 0.5;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (element === 'metal') {
      // Strictly 0 bezierCurveTo & 0 quadraticCurveTo — pure angular twin chevron rails
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      ctx.moveTo(0, -calmBand * 0.55);
      ctx.lineTo(spanLen * 0.84, 0);
      ctx.lineTo(0, calmBand * 0.55);
      ctx.strokeStyle = withAlpha(PALETTE.elMetal, calmAlpha);
      ctx.lineWidth = 2.0;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(spanLen * 0.16, -calmBand * 0.34);
      ctx.lineTo(spanLen, 0);
      ctx.lineTo(spanLen * 0.16, calmBand * 0.34);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, calmAlpha * 0.78);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else if (element === 'wood') {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      if (hasQuad) {
        ctx.quadraticCurveTo(midX, upY * calmBand * 0.72, spanLen, 0);
      } else {
        ctx.lineTo(midX, upY * calmBand * 0.6);
        ctx.lineTo(spanLen, 0);
      }
      ctx.strokeStyle = withAlpha(PALETTE.elWood, calmAlpha);
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(spanLen * 0.18, -upY * calmBand * 0.25);
      ctx.lineTo(midX, upY * calmBand * 0.18);
      ctx.lineTo(spanLen * 0.85, -upY * calmBand * 0.2);
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, calmAlpha * 0.78);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else if (element === 'water') {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      if (hasQuad) {
        ctx.quadraticCurveTo(midX, upY * calmBand * 0.85, spanLen, 0);
      } else {
        ctx.lineTo(midX, upY * calmBand * 0.7);
        ctx.lineTo(spanLen, 0);
      }
      if (!rm) {
        ctx.fillStyle = withAlpha(PALETTE.elWater, calmAlpha * 0.36);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(PALETTE.elWater, calmAlpha);
      ctx.lineWidth = 2.0;
      ctx.stroke();

      ctx.beginPath();
      traceEllipseSafe(
        ctx,
        midX,
        -upY * calmBand * 0.28,
        Math.min(spanLen * 0.38, 92),
        Math.min(11, 9 * s),
      );
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, calmAlpha * 0.75);
      ctx.lineWidth = 1.3;
      ctx.stroke();
    } else if (element === 'fire') {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      if (hasBezier) {
        ctx.bezierCurveTo(
          spanLen * 0.3,
          upY * calmBand * 0.9,
          spanLen * 0.7,
          upY * calmBand * 0.65,
          spanLen,
          0,
        );
      } else {
        ctx.lineTo(midX, upY * calmBand * 0.72);
        ctx.lineTo(spanLen, 0);
      }
      if (!rm) {
        ctx.fillStyle = withAlpha(PALETTE.elFire, calmAlpha * 0.34);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(PALETTE.elFire, calmAlpha);
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (element === 'earth') {
      ctx.beginPath();
      ctx.moveTo(0, -upY * 14);
      ctx.lineTo(spanLen * 0.32, -upY * 22);
      ctx.lineTo(spanLen * 0.66, -upY * 12);
      ctx.lineTo(spanLen, -upY * 18);
      ctx.strokeStyle = withAlpha(PALETTE.elEarth, calmAlpha);
      ctx.lineWidth = 2.4;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(spanLen * 0.14, -upY * 16);
      ctx.lineTo(midX, upY * calmBand * 0.52);
      ctx.lineTo(spanLen * 0.86, -upY * 16);
      ctx.strokeStyle = withAlpha(PALETTE.amberBright, calmAlpha * 0.72);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      if (hasQuad) {
        ctx.quadraticCurveTo(midX, upY * calmBand * 0.7, spanLen, 0);
      } else {
        ctx.lineTo(midX, upY * calmBand * 0.55);
        ctx.lineTo(spanLen, 0);
      }
      ctx.strokeStyle = withAlpha(elemColor, calmAlpha);
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }

    return;
  }

  // Full motion: sweeping wave racing cleanly from front target -> back target,
  // strictly clearing back-row [J]/[K] snipe pills (y <= 288) above and mini-plates (y >= 384) below.
  const e = easeOutCubic(t);
  const alpha =
    t < 0.16
      ? 0.84 * (0.85 + 0.15 * (t / 0.16))
      : 0.84 * (1 - easeOutCubic((t - 0.16) / 0.84));
  if (alpha <= 0.01) {
    return;
  }

  const headX = spanLen * clamp(0.36 + 0.64 * e, 0.18, 1);
  const tailX = Math.max(0, headX - spanLen * (0.64 + 0.2 * (1 - t)));
  const segLen = Math.max(12, headX - tailX);
  const midX = tailX + segLen * 0.5;
  const halfBand = Math.min(MAX_AOE_SWEEP_HALF_BAND, (16 + 5 * e) * s);
  const minLocalY = upY < 0 ? -MAX_AOE_SWEEP_HALF_BAND : -MAX_AOE_SWEEP_DOWN_BAND;
  const maxLocalY = upY < 0 ? MAX_AOE_SWEEP_DOWN_BAND : MAX_AOE_SWEEP_HALF_BAND;
  const ivoryAlpha = resolveIvoryAlpha(alpha * 0.86 * coreFlareMul, opts);

  switch (element) {
    case 'metal': {
      // Crisp twin geometric chevron / blade-fan polyline (strictly 0 bezierCurveTo & 0 quadraticCurveTo!)
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      const chevrons = isUlt ? 3 : 2;
      for (let c = 0; c < chevrons; c++) {
        const tipX = Math.max(tailX + 10, headX - c * Math.min(34, segLen * 0.22));
        const baseX = Math.max(0, tipX - Math.min(segLen * 0.65, (64 - c * 10) * s));
        const wingY = Math.min(MAX_AOE_SWEEP_HALF_BAND, halfBand * (1 - c * 0.22));
        const thick = Math.max(3.5, (8.5 - c * 1.6) * s * (1 - t * 0.3));
        const innerTipX = Math.max(baseX, tipX - thick * 1.4);

        ctx.beginPath();
        ctx.moveTo(baseX, -wingY);
        ctx.lineTo(tipX, 0);
        ctx.lineTo(baseX, wingY);
        ctx.lineTo(Math.max(0, baseX - thick), wingY * 0.78);
        ctx.lineTo(innerTipX, 0);
        ctx.lineTo(Math.max(0, baseX - thick), -wingY * 0.78);
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          c % 2 === 0 ? PALETTE.elMetal : PALETTE.amberBright,
          alpha * (0.76 - c * 0.1),
        );
        ctx.fill();
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.88);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Twin parallel razor blade-fan slash rails spanning the sweep corridor
      for (let side = -1; side <= 1; side += 2) {
        const ry = side * Math.min(MAX_AOE_SWEEP_HALF_BAND * 0.72, halfBand * 0.62);
        ctx.beginPath();
        ctx.moveTo(tailX, ry * 0.65);
        ctx.lineTo(midX, ry);
        ctx.lineTo(headX, ry * 0.22);
        ctx.strokeStyle = withAlpha(PALETTE.elMetal, alpha * 0.82);
        ctx.lineWidth = Math.max(1.1, 2.0 * (1 - t * 0.35));
        ctx.stroke();
      }

      // Crisp 4-point angular glint at leading spearhead
      const glintR = Math.min(18, (11 + (isUlt ? 5 : 3)) * s * (1 - t * 0.35));
      ctx.beginPath();
      traceFourPointStar(ctx, headX, 0, glintR, glintR * 0.18);
      if (!suppressFlare && ivoryAlpha > 0.005) {
        ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, ivoryAlpha);
        ctx.fill();
      }
      ctx.strokeStyle = withAlpha(PALETTE.elMetal, alpha * 0.9);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      break;
    }

    case 'wood': {
      // Sweeping tendril crest + twin angular leaf barbs
      const amp = Math.min(MAX_AOE_SWEEP_HALF_BAND - 2, halfBand * 0.9);
      const c1x = tailX + segLen * 0.25;
      const c2x = tailX + segLen * 0.75;

      ctx.lineCap = 'round';
      traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, upY * amp, hasQuad);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86);
      ctx.lineWidth = Math.max(2.0, (isUlt ? 7.0 : 5.6) * s * (1 - t * 0.35));
      ctx.stroke();

      traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, upY * amp, hasQuad);
      ctx.strokeStyle = withAlpha(PALETTE.elWood, alpha * 0.94);
      ctx.lineWidth = Math.max(1.2, (isUlt ? 3.8 : 3.0) * s * (1 - t * 0.35));
      ctx.stroke();

      // Secondary jade crest sweeping mirror-phase
      traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, -upY * amp * 0.65, hasQuad);
      ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.78);
      ctx.lineWidth = Math.max(1.0, 2.0 * s * (1 - t * 0.35));
      ctx.stroke();

      // Twin angular leaf barbs & sweeping jade leaf blades along the wave
      const barbPairs = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let b = 0; b < barbPairs; b++) {
        const u = (b + 0.5) / barbPairs;
        const bx = tailX + segLen * u;
        const waveY = Math.sin(u * Math.PI * 2) * (-upY * amp * 0.45);
        for (let side = -1; side <= 1; side += 2) {
          const tipY = clamp(waveY + side * (11 + 3 * e) * s, minLocalY + 1, maxLocalY - 1);
          ctx.beginPath();
          ctx.moveTo(bx - 5 * s, waveY);
          ctx.lineTo(bx + 4 * s, tipY);
          ctx.lineTo(bx + 6 * s, waveY);
          ctx.closePath();
          ctx.fillStyle = withAlpha(
            side < 0 ? PALETTE.amberBright : PALETTE.jadeBright,
            alpha * 0.86,
          );
          ctx.fill();
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.78);
          ctx.lineWidth = 1.0;
          ctx.stroke();
        }
        const lr = Math.min(6.0, 5.0 * s * (1 - t * 0.25));
        const leafPad = lr + 1;
        const leafY = clamp(
          waveY + (b % 2 === 0 ? 1 : -1) * (12 + 4 * e) * s,
          minLocalY + leafPad,
          maxLocalY - leafPad,
        );
        ctx.save();
        try {
          ctx.translate(bx, leafY);
          ctx.rotate((b % 2 === 0 ? 0.35 : -0.35));
          ctx.beginPath();
          traceLeafShape(ctx, lr, lr * 0.7, lr * 0.52, hasQuad);
          ctx.fillStyle = withAlpha(b % 2 === 0 ? PALETTE.elWood : PALETTE.jadeBright, alpha * 0.82);
          ctx.fill();
        } finally {
          ctx.restore();
        }
      }
      break;
    }

    case 'water': {
      // Crescent tidal arc + concentric ripple crest
      const archH = Math.min(MAX_AOE_SWEEP_HALF_BAND - 1, halfBand * 0.96);
      const innerH = archH * 0.44;
      ctx.beginPath();
      ctx.moveTo(tailX, -upY * 5 * s);
      if (hasQuad) {
        ctx.quadraticCurveTo(tailX + segLen * 0.56, upY * archH, headX, upY * 3.5 * s);
        ctx.quadraticCurveTo(tailX + segLen * 0.48, upY * innerH, tailX, -upY * 5 * s);
      } else {
        ctx.lineTo(tailX + segLen * 0.56, upY * archH);
        ctx.lineTo(headX, upY * 3.5 * s);
        ctx.lineTo(tailX + segLen * 0.48, upY * innerH);
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.elWater, alpha * 0.54);
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.78);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Foaming crescent crest highlight
      if (!suppressFlare && ivoryAlpha > 0.005) {
        ctx.beginPath();
        ctx.moveTo(tailX + segLen * 0.08, -upY * 2 * s);
        if (hasQuad) {
          ctx.quadraticCurveTo(tailX + segLen * 0.56, upY * (archH - 2.5), headX, upY * 3.5 * s);
        } else {
          ctx.lineTo(tailX + segLen * 0.56, upY * (archH - 2.5));
          ctx.lineTo(headX, upY * 3.5 * s);
        }
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, ivoryAlpha);
        ctx.lineWidth = Math.max(1.2, 2.6 * s * (1 - t * 0.35));
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Concentric ripple crests along the sweeping wake
      const rippleCount = isUlt ? 3 : 2;
      const groundOffsetY = -upY * 13;
      for (let r = 0; r < rippleCount; r++) {
        const rx = Math.min(segLen * 0.45, (34 + 26 * e + r * 18) * s);
        const ry = Math.min(13, rx * 0.22);
        const rcx = tailX + segLen * (0.42 + r * 0.16);
        ctx.beginPath();
        traceEllipseSafe(ctx, rcx, groundOffsetY, rx, ry);
        ctx.strokeStyle = withAlpha(
          r % 2 === 0 ? PALETTE.jadeBright : PALETTE.elWater,
          alpha * (0.82 - r * 0.16),
        );
        ctx.lineWidth = Math.max(1.0, (2.2 - r * 0.35) * (1 - t * 0.35));
        ctx.stroke();
      }

      // Leading tidal spray arcs
      for (let k = 0; k < 3; k++) {
        const sx = Math.max(tailX, headX - (12 + k * 16) * s);
        const sr = Math.max(1.8, (4.8 - k * 0.9) * s * (1 - t * 0.3));
        const sy = upY * Math.min(MAX_AOE_SWEEP_HALF_BAND - sr - 1, (8 + k * 4.5) * s);
        ctx.beginPath();
        ctx.arc(
          sx,
          sy,
          sr,
          upY < 0 ? -Math.PI * 0.85 : -Math.PI * 0.2,
          upY < 0 ? Math.PI * 0.2 : Math.PI * 0.85,
        );
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.86);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      break;
    }

    case 'fire': {
      // Sweeping flame fan + ember ridge
      const fanH = Math.min(MAX_AOE_SWEEP_HALF_BAND - 2, halfBand * 0.92);
      const baseOff = -upY * Math.min(10, 7 * s);

      ctx.beginPath();
      ctx.moveTo(tailX, baseOff);
      if (hasBezier) {
        ctx.bezierCurveTo(
          tailX + segLen * 0.32,
          upY * fanH,
          tailX + segLen * 0.74,
          upY * fanH * 0.88,
          headX,
          0,
        );
        ctx.bezierCurveTo(
          tailX + segLen * 0.72,
          upY * fanH * 0.28,
          tailX + segLen * 0.34,
          -upY * Math.min(15, 11 * s),
          tailX,
          baseOff,
        );
      } else {
        ctx.lineTo(tailX + segLen * 0.55, upY * fanH);
        ctx.lineTo(headX, 0);
        ctx.lineTo(tailX + segLen * 0.45, -upY * Math.min(12, 9 * s));
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(PALETTE.elFire, alpha * 0.62);
      ctx.fill();
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.8);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Jagged ember ridge licks sweeping skyward along the corridor
      const lickCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let k = 0; k < lickCount; k++) {
        const u = 0.18 + (k / Math.max(1, lickCount)) * 0.68;
        const bx = tailX + segLen * u;
        const h = Math.min(
          MAX_AOE_SWEEP_HALF_BAND - 1,
          (14 + (k % 2 === 0 ? 5 : 2) + 4 * e) * s,
        );
        const hw = (7.5 - (k % 2) * 1.4) * s;
        const tipX = Math.min(spanLen, bx + 10 * s);
        const tipY = upY * h;
        ctx.beginPath();
        ctx.moveTo(bx - hw, 0);
        if (hasBezier) {
          ctx.bezierCurveTo(bx - hw * 0.8, tipY * 0.45, tipX - hw * 0.5, tipY * 0.82, tipX, tipY);
          ctx.bezierCurveTo(tipX + hw * 0.4, tipY * 0.72, bx + hw * 0.9, tipY * 0.38, bx + hw, 0);
        } else {
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(bx + hw, 0);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          k % 2 === 0 ? PALETTE.amberBright : PALETTE.elFire,
          alpha * 0.78,
        );
        ctx.fill();
      }

      if (!suppressFlare && ivoryAlpha > 0.005) {
        ctx.beginPath();
        ctx.moveTo(tailX + segLen * 0.1, 0);
        if (hasBezier) {
          ctx.bezierCurveTo(
            tailX + segLen * 0.38,
            upY * fanH * 0.42,
            tailX + segLen * 0.7,
            upY * fanH * 0.34,
            headX,
            0,
          );
        } else {
          ctx.lineTo(midX, upY * fanH * 0.36);
          ctx.lineTo(headX, 0);
        }
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, ivoryAlpha);
        ctx.lineWidth = Math.max(1.2, 3.0 * s * (1 - t * 0.35));
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      break;
    }

    case 'earth': {
      // Sweeping tectonic fissure ridge + monolithic slab shards
      const groundY = -upY * 18;
      ctx.beginPath();
      ctx.moveTo(tailX, groundY);
      const ridgeSteps = 6;
      for (let k = 1; k <= ridgeSteps; k++) {
        const u = k / ridgeSteps;
        const rx = tailX + segLen * u;
        const jag = (k % 2 === 0 ? -1 : 1) * 4.5 * s;
        ctx.lineTo(rx, groundY + jag);
      }
      ctx.strokeStyle = withAlpha(PALETTE.bgAbyss, alpha * 0.9);
      ctx.lineWidth = Math.max(1.8, 4.4 * (1 - t * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elEarth, alpha * 0.94);
      ctx.lineWidth = Math.max(1.1, 2.0 * (1 - t * 0.35));
      ctx.stroke();

      // Monolithic basalt slab shards erupting along the ridge (strictly bounded within snipe-pill safe band)
      const slabCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
      for (let i = 0; i < slabCount; i++) {
        const u = (i + 0.5) / slabCount;
        const sx = tailX + segLen * u;
        const slabH = Math.min(
          18 + MAX_AOE_SWEEP_HALF_BAND - 1,
          (20 + (i % 2 === 0 ? 10 : 4) + 6 * e) * s * (1 - t * 0.25),
        );
        const slabW = (8.5 + (i % 2) * 2.0) * s;
        const peakY = groundY + upY * slabH;

        ctx.beginPath();
        ctx.moveTo(sx - slabW, groundY);
        ctx.lineTo(sx - slabW * 0.52, groundY + upY * slabH * 0.78);
        ctx.lineTo(sx + slabW * 0.22, peakY);
        ctx.lineTo(sx + slabW, groundY);
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          i % 2 === 0 ? PALETTE.elEarth : PALETTE.inkMid,
          alpha * 0.86,
        );
        ctx.fill();
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.88);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      break;
    }

    default: {
      // Untyped neutral sweeping calligraphic arc fallback
      const archH = Math.min(MAX_AOE_SWEEP_HALF_BAND - 1, halfBand * 0.85);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tailX, 0);
      if (hasQuad) {
        ctx.quadraticCurveTo(midX, upY * archH, headX, 0);
      } else {
        ctx.lineTo(midX, upY * archH * 0.78);
        ctx.lineTo(headX, 0);
      }
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.84);
      ctx.lineWidth = Math.max(2.0, 6.2 * (1 - t * 0.35));
      ctx.stroke();
      ctx.strokeStyle = withAlpha(elemColor, alpha * 0.92);
      ctx.lineWidth = Math.max(1.2, 3.0 * (1 - t * 0.35));
      ctx.stroke();
      break;
    }
  }
  } finally {
    ctx.restore();
  }
}
