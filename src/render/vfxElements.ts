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
 *   fill alpha <= 0.25 in `reducedMotion`, 0% `#FFF6DF` ivory glow in `reducedMotion` &
 *   `reducedStimulus` render paths; `resolveIvoryAlpha` retains its 0.35x helper contract).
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
const METAL_GRAZE_ANGLES_LIGHT = [-0.34, 0.34] as const;
const METAL_GRAZE_ANGLES_HEAVY = [-0.42, 0, 0.42] as const;
const METAL_GRAZE_ANGLES_ULT = [-0.46, -0.15, 0.15, 0.46] as const;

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

function isValidTimedEffect(effect: ElementalEffectView): boolean {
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

function isValidStrikeInput(
  effect: ElementalEffectView,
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

function computeStrikeElevationTilt(effect: ElementalEffectView): number {
  if (
    Number.isFinite(effect.x) &&
    Number.isFinite(effect.y) &&
    Number.isFinite(effect.sourceX) &&
    Number.isFinite(effect.sourceY)
  ) {
    const dx = effect.x - effect.sourceX;
    const dy = effect.y - effect.sourceY;
    if (Math.hypot(dx, dy) >= 1) {
      return Math.atan2(dy, Math.max(1, Math.abs(dx))) * 0.25;
    }
  }
  const safeAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
  const cosA = Math.cos(safeAngle);
  const sinA = Math.sin(safeAngle);
  return Math.atan2(sinA, Math.max(0.001, Math.abs(cosA))) * 0.25;
}

function resolveStrikeTiltOffset(
  effect: ElementalEffectView,
  opts: ElementalDrawOptions,
): number {
  if (
    opts.reducedMotion ||
    opts.reducedStimulus ||
    effect.strikeTiltOffsetRad === undefined ||
    !Number.isFinite(effect.strikeTiltOffsetRad)
  ) {
    return 0;
  }
  return clamp(effect.strikeTiltOffsetRad, -Math.PI * 0.5, Math.PI * 0.5);
}

export function isResistedStrike(effect: ElementalEffectView): boolean {
  if (!effect || typeof effect !== 'object') {
    return false;
  }
  return effect.isDisadvantage === true && effect.isCrit !== true;
}

function isPlainLightOrResistedStrike(effect: ElementalEffectView, resisted: boolean): boolean {
  return (
    resisted ||
    (effect.isCrit !== true &&
      !effect.isHeavy &&
      effect.skillTier === 'light' &&
      effect.isDetonate !== true)
  );
}

export function isAdvantageStrike(effect: ElementalEffectView): boolean {
  if (!effect || typeof effect !== 'object') {
    return false;
  }
  return (
    effect.isHeavy === true &&
    effect.isDisadvantage !== true &&
    effect.isCrit !== true &&
    effect.color === PALETTE.amberBright
  );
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
  effect: ElementalEffectView,
  safeT: number,
  safeE: number,
  safeAlpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !isResistedStrike(effect) ||
    ((effect.skillTier === undefined || effect.skillTier === 'light') &&
      !effect.isHeavy &&
      effect.isDetonate !== true)
  ) {
    return;
  }
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const geomT = calm ? 0.45 : safeT;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const isAllyBackLower = isAllyBackLowerAnchor(effect, backRow);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, effect.scale);
  const strokeMul = !rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const dirAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
  const fx = Math.cos(dirAngle);
  const fy = Math.sin(dirAngle);
  const px = -fy;
  const py = fx;
  const r = Math.min(isAllyBackLower ? 24 : backRow ? 26 : 36, (20 + 10 * safeE) * sClamp);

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
  effect: ElementalEffectView,
  safeT: number,
  safeE: number,
  safeAlpha: number,
  opts: ElementalDrawOptions,
): void {
  if (!isAdvantageStrike(effect)) {
    return;
  }
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const geomT = calm ? 0.45 : safeT;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const isAllyBackLower = isAllyBackLowerAnchor(effect, backRow);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, effect.scale);
  const strokeMul = !rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const dirAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
  const fx = Math.cos(dirAngle);
  const fy = Math.sin(dirAngle);
  const px = -fy;
  const py = fx;
  const r = Math.min(isAllyBackLower ? 26 : backRow ? 34 : 54, (24 + 14 * safeE) * sClamp);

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
  effect: ElementalEffectView,
  backRow: boolean,
  s: number,
  e: number,
  geomT: number,
  alpha: number,
  strokeMul: number,
  rm: boolean,
  rmAlpha: number,
): void {
  if (
    effect.color !== PALETTE.amberBright ||
    effect.isDisadvantage === true ||
    effect.isCrit === true
  ) {
    return;
  }
  const dirAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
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

function isAllyBackLowerAnchor(effect: ElementalEffectView, backRow: boolean): boolean {
  return (
    backRow &&
    Number.isFinite(effect.x) &&
    Number.isFinite(effect.y) &&
    effect.x < 340 &&
    effect.y > 270
  );
}

export function targetRowScale(pos: Point2D): number {
  return isBackRowX(pos.x) ? 0.74 : 1;
}

export function resolveIvoryAlpha(baseAlpha: number, opts: ElementalDrawOptions): number {
  if (!Number.isFinite(baseAlpha) || baseAlpha <= 0 || opts.reducedMotion) {
    return 0;
  }
  const safeAlpha = clamp(baseAlpha, 0, 1);
  return opts.reducedStimulus ? safeAlpha * REDUCED_STIMULUS_IVORY_FACTOR : safeAlpha;
}

function hasVfxElementDrawContext(ctx: unknown): ctx is CanvasRenderingContext2D {
  if (!ctx || typeof ctx !== 'object') {
    return false;
  }
  const c = ctx as Partial<CanvasRenderingContext2D>;
  return (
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
    typeof c.fill === 'function'
  );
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
    typeof ctx.moveTo !== 'function' ||
    typeof ctx.lineTo !== 'function' ||
    typeof ctx.closePath !== 'function' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(halfW) ||
    !Number.isFinite(halfH)
  ) {
    return;
  }
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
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
    typeof ctx.moveTo !== 'function' ||
    typeof ctx.lineTo !== 'function' ||
    typeof ctx.closePath !== 'function' ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(outerR) ||
    !Number.isFinite(innerR)
  ) {
    return;
  }
  ctx.moveTo(cx, cy - outerR);
  ctx.lineTo(cx + innerR, cy - innerR);
  ctx.lineTo(cx + outerR, cy);
  ctx.lineTo(cx + innerR, cy + innerR);
  ctx.lineTo(cx, cy + outerR);
  ctx.lineTo(cx - innerR, cy + innerR);
  ctx.lineTo(cx - outerR, cy);
  ctx.lineTo(cx - innerR, cy - innerR);
  ctx.closePath();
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
    typeof ctx.moveTo !== 'function' ||
    typeof ctx.closePath !== 'function' ||
    !Number.isFinite(halfLen) ||
    !Number.isFinite(curveHalfW) ||
    !Number.isFinite(fallbackHalfW)
  ) {
    return;
  }
  const useQuad = hasQuad && typeof ctx.quadraticCurveTo === 'function';
  if (!useQuad && typeof ctx.lineTo !== 'function') {
    return;
  }
  ctx.moveTo(-halfLen, 0);
  if (useQuad) {
    ctx.quadraticCurveTo(0, -curveHalfW, halfLen, 0);
    ctx.quadraticCurveTo(0, curveHalfW, -halfLen, 0);
  } else {
    ctx.lineTo(0, -fallbackHalfW);
    ctx.lineTo(halfLen, 0);
    ctx.lineTo(0, fallbackHalfW);
  }
  ctx.closePath();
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
    typeof ctx.beginPath !== 'function' ||
    typeof ctx.moveTo !== 'function' ||
    !Number.isFinite(tailX) ||
    !Number.isFinite(headX) ||
    !Number.isFinite(midX) ||
    !Number.isFinite(c1x) ||
    !Number.isFinite(c2x) ||
    !Number.isFinite(amp)
  ) {
    return;
  }
  const useQuad = hasQuad && typeof ctx.quadraticCurveTo === 'function';
  if (!useQuad && typeof ctx.lineTo !== 'function') {
    return;
  }
  ctx.beginPath();
  ctx.moveTo(tailX, 0);
  if (useQuad) {
    ctx.quadraticCurveTo(c1x, -amp, midX, 0);
    ctx.quadraticCurveTo(c2x, amp, headX, 0);
  } else {
    ctx.lineTo(midX, -amp * 0.45);
    ctx.lineTo(headX, 0);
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
    typeof ctx.beginPath !== 'function' ||
    typeof ctx.moveTo !== 'function' ||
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
  const useQuad = hasQuad && typeof ctx.quadraticCurveTo === 'function';
  if (!useQuad && typeof ctx.lineTo !== 'function') {
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  if (useQuad) {
    ctx.quadraticCurveTo(cpx1, cpy1, mx, my);
    ctx.quadraticCurveTo(cpx2, cpy2, x2, y2);
  } else {
    ctx.lineTo(mx, my);
    ctx.lineTo(x2, y2);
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
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, safeRx, safeRy, 0, 0, Math.PI * 2);
    return;
  }
  if (
    typeof ctx.save !== 'function' ||
    typeof ctx.restore !== 'function' ||
    typeof ctx.translate !== 'function' ||
    typeof ctx.scale !== 'function' ||
    typeof ctx.arc !== 'function'
  ) {
    return;
  }
  ctx.save();
  try {
    ctx.translate(cx, cy);
    ctx.scale(1, safeRy / safeRx);
    ctx.arc(0, 0, safeRx, 0, Math.PI * 2);
  } finally {
    ctx.restore();
  }
}

// =============================================================================
// Phase 1: Cast Sigil (出手印记)
// =============================================================================

export function drawCastSigil(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  opts: ElementalDrawOptions,
): void {
  if (!hasVfxElementDrawContext(ctx) || !effect || typeof effect !== 'object' || !opts || typeof opts !== 'object') {
    return;
  }
  const element = effect.element;
  if (!isValidElementId(element) || !isValidTimedEffect(effect)) {
    return;
  }
  const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const geomT = calm ? 0.45 : t;
  const alpha =
    t < 0.12
      ? 0.72 * (0.85 + 0.15 * (t / 0.12))
      : 0.72 * (1 - easeOutCubic((t - 0.12) / 0.88));
  if (alpha <= 0.01) return;

  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const s = Math.min(backRow ? 0.96 : 1.3, effect.scale);
  const angle = Number.isFinite(effect.angle) ? effect.angle : 0;
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const isHeavyTier = effect.skillTier === 'heavy';
  const isUlt = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const hasBezier = typeof ctx.bezierCurveTo === 'function';
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const fillMul = opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1;
  const strokeMul = opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const suppressFlare = effect.suppressCoreFlare === true || isResistedStrike(effect);
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;

  ctx.save();
  try {
  ctx.translate(effect.x, effect.y);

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
          ctx.lineWidth = Math.max(1, 1.5 * (1 - geomT * 0.35));
          ctx.stroke();
        }
      } finally {
        ctx.restore();
      }

      const dR = Math.min(backRow ? 28 : 38, (15 + 10 * e) * s);
      ctx.beginPath();
      traceDiamond(ctx, 0, 0, dR, dR);
      const plainLightOrResisted =
        isResistedStrike(effect) ||
        (effect.isCrit !== true &&
          !effect.isHeavy &&
          effect.skillTier === 'light' &&
          effect.isDetonate !== true &&
          effect.color !== PALETTE.amberBright);
      if (opts.reducedStimulus) {
        if (!plainLightOrResisted && alpha * 0.2 > 0.005) {
          ctx.fillStyle = withAlpha(PALETTE.elMetal, Math.min(0.16, alpha * 0.16 * fillMul));
          ctx.fill();
        }
      } else if (!suppressFlare) {
        const diamondIvoryAlpha = resolveIvoryAlpha(alpha * 0.2, opts);
        if (diamondIvoryAlpha > 0.005) {
          ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, diamondIvoryAlpha);
          ctx.fill();
        }
      }
      ctx.strokeStyle = withAlpha(PALETTE.elMetal, alpha * 0.92 * strokeMul);
      ctx.lineWidth = Math.max(1, 1.8 * (1 - geomT * 0.35));
      ctx.stroke();

      const tickIvoryAlpha =
        opts.reducedStimulus || suppressFlare
          ? 0
          : resolveIvoryAlpha(alpha * 0.85 * coreFlareMul, opts);
      if (tickIvoryAlpha > 0.005) {
        const tickLen = Math.min(backRow ? 46 : 62, dR * (isUlt ? 1.55 : 1.3));
        ctx.beginPath();
        ctx.moveTo(-tickLen, 0);
        ctx.lineTo(tickLen, 0);
        ctx.moveTo(0, -tickLen);
        ctx.lineTo(0, tickLen);
        ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, tickIvoryAlpha);
        ctx.lineWidth = Math.max(0.9, 1.4 * (1 - geomT * 0.35));
        ctx.stroke();
      }

      if (isUlt) {
        const ultDiamondR = Math.min(backRow ? 42 : 56, dR * 1.45);
        ctx.beginPath();
        traceDiamond(ctx, 0, 0, ultDiamondR, ultDiamondR);
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.78 * strokeMul);
        ctx.lineWidth = Math.max(1, 1.6 * (1 - geomT * 0.4));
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
        ctx.lineWidth = Math.max(1, (2.2 - rIdx * 0.5) * (1 - geomT * 0.35));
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
        ctx.lineWidth = Math.max(1, (2.5 - i * 0.35) * (1 - geomT * 0.35));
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
        const crestIvoryAlpha =
          opts.reducedStimulus || suppressFlare
            ? 0
            : resolveIvoryAlpha(alpha * 0.88 * coreFlareMul, opts);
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
      ctx.lineWidth = Math.max(1.1, 2.4 * (1 - geomT * 0.4));
      ctx.stroke();

      if (isUlt) {
        ctx.beginPath();
        ctx.arc(0, 2 * s, Math.min(backRow ? 44 : 60, baseR * 1.42), 0, Math.PI * 2);
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.78 * strokeMul);
        ctx.lineWidth = Math.max(1, 1.8 * (1 - geomT * 0.4));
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
        ctx.lineWidth = Math.max(1.1, (2.5 - l * 0.6) * (1 - geomT * 0.35));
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
        ctx.lineWidth = Math.max(1, 1.8 * (1 - geomT * 0.4));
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
  effect: ElementalEffectView,
  opts: ElementalDrawOptions,
): void {
  if (!hasVfxElementDrawContext(ctx) || !effect || typeof effect !== 'object' || !opts || typeof opts !== 'object') {
    return;
  }
  const element = effect.element;
  if (
    !isValidElementId(element) ||
    !isValidTimedEffect(effect) ||
    !Number.isFinite(effect.sourceX) ||
    !Number.isFinite(effect.sourceY)
  ) {
    return;
  }
  const dx = effect.x - effect.sourceX;
  const dy = effect.y - effect.sourceY;
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist < 4) {
    return;
  }

  const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const geomT = calm ? 0.45 : t;
  const rawCurv =
    !opts.reducedMotion &&
    !opts.reducedStimulus &&
    effect.arcCurvature !== undefined &&
    Number.isFinite(effect.arcCurvature)
      ? clamp(effect.arcCurvature, -MAX_PROJECTILE_ARC_CURVATURE, MAX_PROJECTILE_ARC_CURVATURE)
      : 0;
  const hasCurvature = Math.abs(rawCurv) > 0.5;
  const fadeU = clamp((t - 0.15) / 0.85, 0, 1);
  const alpha =
    t < 0.15
      ? 0.78 * (0.88 + 0.12 * (t / 0.15))
      : element === 'metal' && hasCurvature
        ? 0.78 * (1 - fadeU * fadeU * fadeU)
        : 0.78 * (1 - easeOutCubic(fadeU));
  if (alpha <= 0.01) return;

  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const s = Math.min(backRow ? 0.96 : 1.3, effect.scale);
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const isHeavyTier = effect.skillTier === 'heavy';
  const isUlt = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const hasBezier = typeof ctx.bezierCurveTo === 'function';
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const fillMul = opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1;
  const strokeMul = opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1;
  const suppressFlare = effect.suppressCoreFlare === true;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;

  // Calm, non-flashing directional beam in reducedMotion (safe padding for short distances)
  if (opts.reducedMotion) {
    const padStart = Math.min(14, dist * 0.2);
    const padEnd = Math.min(10, dist * 0.2);
    ctx.save();
    try {
      ctx.translate(effect.sourceX, effect.sourceY);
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
    const earthEntersCorridorX = effect.sourceX >= 886 || effect.x >= 886;
    const earthBackRow =
      backRow ||
      isBackRowX(effect.sourceX) ||
      isBackRowX(effect.x) ||
      earthEntersCorridorX;
    const earthS = earthBackRow ? Math.min(0.96, s) : s;
    const earthResisted = isResistedStrike(effect);
    const earthAdv = !earthResisted && effect.color === PALETTE.amberBright;
    const headFrac =
      calm || isUlt
        ? clamp(0.68 + 0.32 * e, 0.12, 1)
        : clamp(0.76 + 0.24 * e, 0.12, 1);
    const faultHeadFrac = calm ? headFrac : clamp(0.88 + 0.12 * e, 0.12, 1);
    const startFrac = Math.min(0.08, 10 / dist);
    const gyStart = isBackRowX(effect.sourceX) ? 22 : 28;
    const gyEnd = (effect.isBackRow ?? isBackRowX(effect.x)) ? 22 : 28;
    const dirSign = dx < 0 ? -1 : 1;
    const nx = -dy / dist;
    const ny = dx / dist;

    let earthCorridorActive = false;
    let groundMinEnd = 0;
    let groundMaxEnd = 0;
    if (earthEntersCorridorX) {
      const groundStartY = effect.sourceY + gyStart;
      const groundEndY = effect.y + gyEnd;
      let yMinEnd: number;
      if (Math.abs(dx) <= 1) {
        yMinEnd = Math.min(effect.sourceY, effect.y);
        groundMinEnd = Math.min(groundStartY, groundEndY);
        groundMaxEnd = Math.max(groundStartY, groundEndY);
      } else {
        const entryX = Math.max(
          Math.min(effect.sourceX, effect.x),
          886 - Math.abs(dy / dist) * 26,
        );
        const uEdge = clamp((entryX - effect.sourceX) / dx, 0, 1);
        const yEdge = effect.sourceY + dy * uEdge;
        const groundYEdge = groundStartY + (groundEndY - groundStartY) * uEdge;
        yMinEnd = Math.min(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        groundMinEnd = Math.min(
          effect.sourceX >= 886 ? groundStartY : groundYEdge,
          effect.x >= 886 ? groundEndY : groundYEdge,
        );
        groundMaxEnd = Math.max(
          effect.sourceX >= 886 ? groundStartY : groundYEdge,
          effect.x >= 886 ? groundEndY : groundYEdge,
        );
      }
      earthCorridorActive = groundMaxEnd > 288 && yMinEnd < 384;
    }

    const earthSafeSeismicZone = earthCorridorActive || !earthEntersCorridorX;
    const earthBackRowBoost = !calm && earthBackRow && earthSafeSeismicZone;
    const earthMassS = earthBackRow
      ? earthBackRowBoost
        ? Math.min(0.98, 0.5 + 0.44 * Math.sqrt(earthS))
        : Math.min(0.92, 0.24 + 0.56 * Math.sqrt(earthS))
      : Math.min(1.18, 0.34 + 0.66 * Math.sqrt(earthS));
    const effMassMul = earthAdv ? 1.06 : earthResisted ? 0.96 : 1.0;

    const faultLw = calm
      ? Math.max(
          1.8,
          (isUlt ? 4.2 : isHeavyTier ? 3.4 : 2.8) * earthS * (1 - geomT * 0.3),
        )
      : earthBackRowBoost
        ? Math.max(
            isUlt ? 5.3 : isHeavyTier ? 4.9 : 4.6,
            (isUlt ? 7.2 : isHeavyTier ? 6.3 : 5.6) * earthMassS * (1 - geomT * 0.3),
          )
        : Math.max(
            earthBackRow ? 3.2 : 3.8,
            (earthBackRow
              ? isUlt
                ? 5.4
                : isHeavyTier
                  ? 4.9
                  : 4.4
              : isUlt
                ? 8.0
                : isHeavyTier
                  ? 6.8
                  : 5.8) *
              earthS *
              (1 - geomT * 0.3),
          );
    const faultInkExtra = calm ? 2.8 : earthBackRow ? (earthBackRowBoost ? 4.0 : 3.2) : 4.2;
    const faultPad = (faultLw + faultInkExtra) * 0.5;
    const faultMinY = 295;
    const faultMaxY = Math.min(380, 383 - faultPad);
    const faultCorridorX = 885.5 - faultPad;

    let earthCurv = rawCurv * (earthBackRow ? 0.55 : 1);
    if (earthCorridorActive) {
      const groundHeadroom = Math.min(groundMinEnd - faultMinY, faultMaxY - groundMaxEnd);
      if (groundHeadroom < 26) {
        earthCurv *= clamp(groundHeadroom / 26, 0, 1);
      }
    }

    ctx.save();
    try {
    ctx.translate(effect.sourceX, effect.sourceY);
    ctx.lineJoin = 'bevel';
    ctx.lineCap = 'butt';

    // 1. Bold PALETTE.inkDeep-backed tectonic ground fissure with amber fracture core
    ctx.beginPath();
    if (hasCurvature) {
      const latStart = 2 * startFrac * (1 - startFrac) * earthCurv;
      const latHead = 2 * faultHeadFrac * (1 - faultHeadFrac) * earthCurv;
      const latCtrl = (startFrac + faultHeadFrac - 2 * startFrac * faultHeadFrac) * earthCurv;
      const uMid = (startFrac + faultHeadFrac) * 0.5;
      const latMid = 2 * uMid * (1 - uMid) * earthCurv;
      const sx0 = dx * startFrac + nx * latStart;
      let sy0 = gyStart + (gyEnd - gyStart) * startFrac + dy * startFrac + ny * latStart;
      if (earthCorridorActive && effect.sourceX + sx0 >= faultCorridorX) {
        sy0 = clamp(effect.sourceY + sy0, faultMinY, faultMaxY) - effect.sourceY;
      }
      const sx2 = dx * faultHeadFrac + nx * latHead;
      let sy2 = gyStart + (gyEnd - gyStart) * faultHeadFrac + dy * faultHeadFrac + ny * latHead;
      if (earthCorridorActive && effect.sourceX + sx2 >= faultCorridorX) {
        sy2 = clamp(effect.sourceY + sy2, faultMinY, faultMaxY) - effect.sourceY;
      }
      ctx.moveTo(sx0, sy0);
      if (hasQuad) {
        const sxCtrl = dx * uMid + nx * latCtrl;
        let syCtrl = gyStart + (gyEnd - gyStart) * uMid + dy * uMid + ny * latCtrl;
        if (earthCorridorActive && effect.sourceX + sxCtrl >= faultCorridorX) {
          syCtrl = clamp(effect.sourceY + syCtrl, faultMinY, faultMaxY) - effect.sourceY;
        }
        const wx0 = effect.sourceX + sx0;
        const wx2 = effect.sourceX + sx2;
        if (
          earthCorridorActive &&
          ((wx0 < faultCorridorX && wx2 >= faultCorridorX) ||
            (wx0 >= faultCorridorX && wx2 < faultCorridorX))
        ) {
          const wxc = effect.sourceX + sxCtrl;
          const ax = wx0 - 2 * wxc + wx2;
          const bx = 2 * (wxc - wx0);
          const cx0 = wx0 - faultCorridorX;
          let sEdge = clamp((faultCorridorX - wx0) / (wx2 - wx0), 0, 1);
          if (Math.abs(ax) > 1e-4) {
            const disc = bx * bx - 4 * ax * cx0;
            if (disc >= 0) {
              const sqrtD = Math.sqrt(disc);
              const r1 = (-bx + sqrtD) / (2 * ax);
              const r2 = (-bx - sqrtD) / (2 * ax);
              if (r1 >= 0 && r1 <= 1) sEdge = r1;
              else if (r2 >= 0 && r2 <= 1) sEdge = r2;
            }
          } else if (Math.abs(bx) > 1e-4) {
            sEdge = clamp(-cx0 / bx, 0, 1);
          }
          const q0x = sx0 + (sxCtrl - sx0) * sEdge;
          let q0y = sy0 + (syCtrl - sy0) * sEdge;
          const q1x = sxCtrl + (sx2 - sxCtrl) * sEdge;
          let q1y = syCtrl + (sy2 - syCtrl) * sEdge;
          const mx = q0x + (q1x - q0x) * sEdge;
          let my = q0y + (q1y - q0y) * sEdge;
          const rightInCorridor = wx2 >= faultCorridorX;
          const myW = effect.sourceY + my;
          const corrCtrlW = effect.sourceY + (rightInCorridor ? q1y : q0y);
          if (
            myW < faultMinY ||
            myW > faultMaxY ||
            corrCtrlW < faultMinY ||
            corrCtrlW > faultMaxY
          ) {
            my = clamp(myW, faultMinY, faultMaxY) - effect.sourceY;
            if (rightInCorridor) {
              q1y = clamp(effect.sourceY + q1y, faultMinY, faultMaxY) - effect.sourceY;
              if (effect.sourceX + q0x >= faultCorridorX) {
                q0y = clamp(effect.sourceY + q0y, faultMinY, faultMaxY) - effect.sourceY;
              }
            } else {
              q0y = clamp(effect.sourceY + q0y, faultMinY, faultMaxY) - effect.sourceY;
              if (effect.sourceX + q1x >= faultCorridorX) {
                q1y = clamp(effect.sourceY + q1y, faultMinY, faultMaxY) - effect.sourceY;
              }
            }
            ctx.quadraticCurveTo(q0x, q0y, mx, my);
            ctx.quadraticCurveTo(q1x, q1y, sx2, sy2);
          } else {
            ctx.quadraticCurveTo(sxCtrl, syCtrl, sx2, sy2);
          }
        } else {
          ctx.quadraticCurveTo(sxCtrl, syCtrl, sx2, sy2);
        }
      } else {
        const sxMid = dx * uMid + nx * latMid;
        let syMid = gyStart + (gyEnd - gyStart) * uMid + dy * uMid + ny * latMid;
        if (earthCorridorActive && effect.sourceX + sxMid >= faultCorridorX) {
          syMid = clamp(effect.sourceY + syMid, faultMinY, faultMaxY) - effect.sourceY;
        }
        if (earthCorridorActive) {
          const w0x = effect.sourceX + sx0;
          const wmx = effect.sourceX + sxMid;
          if (
            (w0x < faultCorridorX && wmx >= faultCorridorX) ||
            (w0x >= faultCorridorX && wmx < faultCorridorX)
          ) {
            const fracE = (faultCorridorX - w0x) / (wmx - w0x);
            const wyE = effect.sourceY + sy0 + (syMid - sy0) * fracE;
            if (wyE < faultMinY || wyE > faultMaxY) {
              ctx.lineTo(
                faultCorridorX - effect.sourceX,
                clamp(wyE, faultMinY, faultMaxY) - effect.sourceY,
              );
            }
          }
        }
        ctx.lineTo(sxMid, syMid);
        if (earthCorridorActive) {
          const wmx = effect.sourceX + sxMid;
          const w2x = effect.sourceX + sx2;
          if (
            (wmx < faultCorridorX && w2x >= faultCorridorX) ||
            (wmx >= faultCorridorX && w2x < faultCorridorX)
          ) {
            const fracE = (faultCorridorX - wmx) / (w2x - wmx);
            const wyE = effect.sourceY + syMid + (sy2 - syMid) * fracE;
            if (wyE < faultMinY || wyE > faultMaxY) {
              ctx.lineTo(
                faultCorridorX - effect.sourceX,
                clamp(wyE, faultMinY, faultMaxY) - effect.sourceY,
              );
            }
          }
        }
        ctx.lineTo(sx2, sy2);
      }
    } else {
      const sx0 = dx * startFrac;
      let sy0 = gyStart + (gyEnd - gyStart) * startFrac + dy * startFrac;
      if (earthCorridorActive && effect.sourceX + sx0 >= faultCorridorX) {
        sy0 = clamp(effect.sourceY + sy0, faultMinY, faultMaxY) - effect.sourceY;
      }
      ctx.moveTo(sx0, sy0);
      let prevX = sx0;
      let prevY = sy0;
      const crackSteps = isUlt ? 8 : isHeavyTier ? 7 : 6;
      const jagAmp =
        calm || earthBackRow
          ? Math.min(8.2, (isUlt ? 7.2 : isHeavyTier ? 6.0 : 5.0) * earthS)
          : Math.min(9.4, (isUlt ? 8.2 : isHeavyTier ? 7.0 : 6.0) * earthS);
      for (let k = 1; k <= crackSteps; k++) {
        const u = startFrac + (faultHeadFrac - startFrac) * (k / crackSteps);
        const cx = dx * u;
        const gyU = gyStart + (gyEnd - gyStart) * u;
        let cy = gyU + dy * u + (k % 2 === 0 ? -jagAmp : jagAmp) * (1 - (k / crackSteps) * 0.28);
        if (earthCorridorActive && effect.sourceX + cx >= faultCorridorX) {
          cy = clamp(effect.sourceY + cy, faultMinY, faultMaxY) - effect.sourceY;
        }
        if (earthCorridorActive) {
          const wPrevX = effect.sourceX + prevX;
          const wCurX = effect.sourceX + cx;
          if (
            (wPrevX < faultCorridorX && wCurX >= faultCorridorX) ||
            (wPrevX >= faultCorridorX && wCurX < faultCorridorX)
          ) {
            const fracE = (faultCorridorX - wPrevX) / (wCurX - wPrevX);
            const wyE = effect.sourceY + prevY + (cy - prevY) * fracE;
            if (wyE < faultMinY || wyE > faultMaxY) {
              ctx.lineTo(
                faultCorridorX - effect.sourceX,
                clamp(wyE, faultMinY, faultMaxY) - effect.sourceY,
              );
            }
          }
        }
        ctx.lineTo(cx, cy);
        prevX = cx;
        prevY = cy;
      }
    }
    const faultCoreLw = calm
      ? Math.max(1.2, faultLw * 0.58)
      : earthBackRowBoost
        ? Math.max(isUlt ? 3.55 : isHeavyTier ? 3.25 : 3.05, faultLw * 0.66)
        : Math.max(earthBackRow ? 2.15 : 2.6, faultLw * 0.66);
    const faultCoreStyle = withAlpha(
      PALETTE.amberBright,
      alpha *
        (calm
          ? earthAdv
            ? 0.98
            : earthResisted
              ? 0.86
              : 0.94
          : earthAdv
            ? 1.0
            : earthResisted
              ? 0.94
              : 0.97) *
        strokeMul,
    );
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (calm ? 0.92 : 0.97) * strokeMul);
    ctx.lineWidth = faultLw + faultInkExtra;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(PALETTE.elEarth, alpha * (calm ? 0.94 : 0.97) * strokeMul);
    ctx.lineWidth = faultLw;
    ctx.stroke();
    ctx.strokeStyle = faultCoreStyle;
    ctx.lineWidth = faultCoreLw;
    ctx.stroke();
    if (!calm) {
      // Warm molten ochre lava slope wall strictly nested inside elEarth (0 faultPad expansion),
      // crowned by topmost incandescent amberBright core
      ctx.strokeStyle = withAlpha(
        PALETTE.amberPrimary,
        alpha * (earthAdv ? 0.98 : earthResisted ? 0.9 : 0.94) * strokeMul,
      );
      ctx.lineWidth = faultLw * 0.88;
      ctx.stroke();
      ctx.strokeStyle = faultCoreStyle;
      ctx.lineWidth = faultCoreLw;
      ctx.stroke();
    }

    // 2. Wider shock-fracture ground spur ticks branching off the fault chasm (strictly bounded in Y)
    const spurCount = isUlt ? 6 : isHeavyTier ? 4 : 2;
    const headDist = dist * headFrac;
    const spurLw = calm
      ? Math.max(
          1.1,
          (isUlt ? 2.0 : isHeavyTier ? 1.75 : 1.5) * earthS * (1 - geomT * 0.3),
        )
      : earthBackRowBoost
        ? Math.max(
            isUlt ? 2.45 : isHeavyTier ? 2.25 : 2.05,
            (isUlt ? 3.1 : isHeavyTier ? 2.75 : 2.45) * earthMassS * (1 - geomT * 0.3),
          )
        : Math.max(
            earthBackRow ? 1.85 : 2.2,
            (earthBackRow
              ? isUlt
                ? 2.65
                : isHeavyTier
                  ? 2.35
                  : 2.1
              : isUlt
                ? 3.4
                : isHeavyTier
                  ? 3.0
                  : 2.65) *
              earthS *
              (1 - geomT * 0.3),
          );
    const spurInkExtra = calm ? 2.0 : earthBackRow ? (earthBackRowBoost ? 2.8 : 2.4) : 3.1;
    const spurPad = (spurLw + spurInkExtra) * 0.5;
    const spurMinY = 289 + spurPad;
    const spurMaxY = 383 - spurPad;
    for (let k = 0; k < spurCount; k++) {
      const frac = startFrac + ((k + 0.5) / (spurCount + 0.4)) * (0.88 - startFrac);
      if (dist * frac > headDist + 16) {
        continue;
      }
      const latFrac = hasCurvature ? 2 * frac * (1 - frac) * earthCurv : 0;
      const bx = dx * frac + nx * latFrac;
      let by = gyStart + (gyEnd - gyStart) * frac + dy * frac + ny * latFrac;
      const sideY = k % 2 === 0 ? -1 : 1;
      const spurDx =
        dirSign *
        (calm || earthBackRow
          ? Math.min(20, (11 + (isUlt ? 6 : 2)) * earthS)
          : Math.min(22, (12.5 + (isUlt ? 6.5 : 2.5)) * earthMassS));
      const spurDy =
        sideY *
        (calm || earthBackRow
          ? Math.min(7.5, (5.2 + (isUlt ? 2.2 : 0.8)) * earthS)
          : Math.min(8.5, (5.8 + (isUlt ? 2.4 : 1.0)) * earthMassS));
      const spurInCorridor =
        earthCorridorActive &&
        Math.max(effect.sourceX + bx, effect.sourceX + bx + spurDx) + spurPad >= 886;
      if (spurInCorridor) {
        by = clamp(effect.sourceY + by, faultMinY, faultMaxY) - effect.sourceY;
      }
      let spurMidY = by + spurDy * 0.45;
      let spurEndY = by + spurDy;
      if (spurInCorridor) {
        spurMidY = clamp(effect.sourceY + spurMidY, spurMinY, spurMaxY) - effect.sourceY;
        spurEndY = clamp(effect.sourceY + spurEndY, spurMinY, spurMaxY) - effect.sourceY;
      }
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + spurDx * 0.52, spurMidY);
      ctx.lineTo(bx + spurDx, spurEndY);
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (calm ? 0.86 : 0.94) * strokeMul);
      ctx.lineWidth = spurLw + spurInkExtra;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(PALETTE.elEarth, alpha * (calm ? 0.9 : 0.96) * strokeMul);
      ctx.lineWidth = spurLw;
      ctx.stroke();
      ctx.strokeStyle = withAlpha(
        k % 2 === 0 ? PALETTE.amberBright : PALETTE.amberPrimary,
        alpha *
          (calm
            ? earthAdv
              ? 0.96
              : earthResisted
                ? 0.84
                : 0.9
            : earthAdv
              ? 0.99
              : earthResisted
                ? 0.91
                : 0.95) *
          strokeMul,
      );
      ctx.lineWidth = calm
        ? Math.max(0.95, spurLw * 0.56)
        : earthBackRowBoost
          ? Math.max(isUlt ? 1.85 : isHeavyTier ? 1.65 : 1.5, spurLw * 0.66)
          : Math.max(earthBackRow ? 1.4 : 1.75, spurLw * 0.66);
      ctx.stroke();
    }

    // 3. Rising faceted trapezoidal basalt/bronze monolith pillars (3 light / 4 heavy / 5 ultimate)
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 2;
    const spikeCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
    const maxPillarH = earthBackRow
      ? earthBackRowBoost
        ? isUlt
          ? 56
          : isHeavyTier
            ? 55
            : 53.8
        : 44
      : 68;
    const maxBaseW = earthBackRow
      ? earthBackRowBoost
        ? isUlt
          ? 18
          : isHeavyTier
            ? 17.85
            : 17.7
        : 14
      : 20;
    const pillarInkLw = calm
      ? isUlt
        ? 2.2
        : isHeavyTier
          ? 2.0
          : 1.8
      : earthBackRow
        ? isUlt
          ? 2.9
          : isHeavyTier
            ? 2.65
            : 2.45
        : isUlt
          ? 3.3
          : isHeavyTier
            ? 2.95
            : 2.65;
    const crownRimLw = calm
      ? isUlt
        ? 2.1
        : isHeavyTier
          ? 1.85
          : 1.65
      : earthBackRow
        ? isUlt
          ? 2.7
          : isHeavyTier
            ? 2.45
            : 2.2
        : isUlt
          ? 3.05
          : isHeavyTier
            ? 2.7
            : 2.4;
    const counterShoulderLw = calm
      ? isUlt
        ? 1.6
        : isHeavyTier
          ? 1.45
          : 1.3
      : earthBackRow
        ? isUlt
          ? 2.2
          : isHeavyTier
            ? 1.95
            : 1.75
        : isUlt
          ? 2.45
          : isHeavyTier
            ? 2.15
            : 1.9;
    const pillarPad = pillarInkLw * 0.5;
    const pillarTopY = 291 + Math.max(0, Math.max(pillarInkLw, crownRimLw) - 2.2);
    const longSpan = !calm && dist > 450;
    const lastFrac = (spikeCount - 0.2) / (spikeCount + 0.3);
    const clusterCompress = longSpan
      ? isUlt
        ? 0.72
        : isHeavyTier
          ? 0.6
          : 0.5
      : isUlt
        ? 0.88
        : isHeavyTier
          ? 0.72
          : 0.64;
    const pillarLeadPx = longSpan ? Math.max(24, dist * 0.068) : 24;
    const baseCrackAmberLw = isUlt ? 2.0 : isHeavyTier ? 1.8 : 1.6;
    const baseCrackInkLw = baseCrackAmberLw + 2.0;
    const baseCrackPad = baseCrackInkLw * 0.5;
    const baseCrackMinY = 289.2 + baseCrackPad;
    const baseCrackMaxY = 382.8 - baseCrackPad;
    for (let i = 0; i < spikeCount; i++) {
      const rawFrac = (i + 0.8) / (spikeCount + 0.3);
      const frac = calm ? rawFrac : lastFrac - (lastFrac - rawFrac) * clusterCompress;
      const curDist = dist * frac;
      if (curDist > headDist + pillarLeadPx) {
        continue;
      }
      const riseDist = longSpan ? (headFrac - frac) * 350 : headDist - curDist;
      const rise = calm
        ? clamp((headDist - curDist + 32) / 56, 0.24, 1)
        : clamp((riseDist + 56) / 50, 0.68, 1);
      const latFrac = hasCurvature ? 2 * frac * (1 - frac) * earthCurv : 0;
      const sx = dx * frac + nx * latFrac;
      const gyFrac = gyStart + (gyEnd - gyStart) * frac;
      let sy = gyFrac + dy * frac + ny * latFrac;
      const baseWRise = calm ? 1 : 0.64 + 0.36 * rise;
      const baseW = Math.min(
        maxBaseW,
        calm
          ? (isUlt
              ? 11.5 + frac * 7.5
              : isHeavyTier
                ? 9.5 + frac * 5.2
                : 8.0 + frac * 3.8) * earthS
          : earthBackRowBoost
            ? (isUlt
                ? 13.2 + frac * 13.4
                : isHeavyTier
                  ? 12.0 + frac * 12.6
                  : 10.9 + frac * 12.1) *
                earthMassS *
                effMassMul *
                baseWRise
            : (isUlt
                ? 13.4 + frac * 9.0
                : isHeavyTier
                  ? 11.8 + frac * 8.6
                  : 10.8 + frac * 8.6) *
                earthMassS *
                effMassMul *
                baseWRise,
      );
      const pillarInCorridor =
        earthCorridorActive && effect.sourceX + sx + baseW + pillarPad * 2 >= 886;
      if (pillarInCorridor) {
        sy = clamp(effect.sourceY + sy, faultMinY, faultMaxY) - effect.sourceY;
      }
      let pillarH = Math.min(
        maxPillarH,
        (calm
          ? (isUlt
              ? 26 + frac * 42
              : isHeavyTier
                ? 22 + frac * 30
                : 18 + frac * 22) * earthS
          : earthBackRowBoost
            ? (isUlt
                ? 29.5 + frac * 58.0
                : isHeavyTier
                  ? 26.0 + frac * 55.0
                  : 22.0 + frac * 52.5) *
                earthMassS *
                effMassMul
            : (isUlt
                ? 37 + frac * 42
                : isHeavyTier
                  ? 33 + frac * 36
                  : 29 + frac * 31) *
                earthMassS *
                effMassMul) *
          rise *
          (1 - geomT * 0.22),
      );
      if (pillarInCorridor) {
        const syWorld = effect.sourceY + sy;
        pillarH = Math.min(pillarH, Math.max(4, syWorld - pillarTopY));
      }
      const crownW = baseW * 0.52;
      const lead = dirSign;

      // Two short stroke-only ground-break base cracks erupting beneath full-mode monolith foot
      // (0 new fills; strictly bounded to [sy - 4, sy + 5] and corridor y in (289, 383))
      if (!calm) {
        const baseCrackInkStyle = withAlpha(PALETTE.inkDeep, alpha * 0.95 * strokeMul);
        const baseCrackAmberStyle = withAlpha(
          PALETTE.amberPrimary,
          alpha * (earthAdv ? 0.96 : earthResisted ? 0.87 : 0.92) * strokeMul,
        );
        for (let c = 0; c < 2; c++) {
          const side = c === 0 ? -lead : lead;
          const c0x = sx + side * baseW * (c === 0 ? 0.72 : 0.62);
          const c1x = sx + side * baseW * (c === 0 ? 1.12 : 1.14);
          let c0y = sy - (c === 0 ? 1.5 : 1.0);
          let c1y = sy + (c === 0 ? 4.2 : 4.6);
          if (
            earthCorridorActive &&
            effect.sourceX + Math.max(c0x, c1x) + baseCrackPad >= 886
          ) {
            c0y = clamp(effect.sourceY + c0y, baseCrackMinY, baseCrackMaxY) - effect.sourceY;
            c1y = clamp(effect.sourceY + c1y, baseCrackMinY, baseCrackMaxY) - effect.sourceY;
          }
          ctx.beginPath();
          ctx.moveTo(c0x, c0y);
          ctx.lineTo(c1x, c1y);
          ctx.strokeStyle = baseCrackInkStyle;
          ctx.lineWidth = baseCrackInkLw;
          ctx.stroke();
          ctx.strokeStyle = baseCrackAmberStyle;
          ctx.lineWidth = baseCrackAmberLw;
          ctx.stroke();
        }
      }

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
      ctx.fillStyle = withAlpha(
        calm ? (i % 2 === 0 ? PALETTE.elEarth : PALETTE.inkMid) : PALETTE.elEarth,
        alpha * (calm ? 0.96 : 0.98) * fillMul,
      );
      ctx.fill();

      // Inner carved basalt facet plane: sunlit warm ochre face in full mode,
      // restrained dual-tone shaded facet in calm mode (exact 2 fills per monolith)
      ctx.beginPath();
      if (calm) {
        ctx.moveTo(txBase, sy);
        ctx.lineTo(txShoulder, tyShoulder);
        ctx.lineTo(txCrown, tyCrown);
        ctx.lineTo(sx + lead * baseW * 0.08, sy - pillarH * 0.78);
        ctx.lineTo(sx - lead * baseW * 0.06, sy);
      } else {
        ctx.moveTo(sx - lead * baseW * 0.04, sy);
        ctx.lineTo(sx + lead * baseW * 0.06, sy - pillarH * 0.8);
        ctx.lineTo(lxPeak, lyPeak);
        ctx.lineTo(lxShoulder, lyShoulder);
        ctx.lineTo(lxBase, sy);
      }
      ctx.closePath();
      ctx.fillStyle = withAlpha(
        calm ? (i % 2 === 0 ? PALETTE.inkMid : PALETTE.elEarth) : PALETTE.amberPrimary,
        alpha *
          (calm
            ? 0.78
            : earthAdv
              ? 0.94
              : earthResisted
                ? 0.82
                : 0.88) *
          fillMul,
      );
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
      ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * (calm ? 0.94 : 0.98) * strokeMul);
      ctx.lineWidth = pillarInkLw;
      ctx.stroke();

      // Trailing warm ochre-gold counter-shoulder bevel lifting charcoal basalt shard off dark floor
      // (stroked before sunlit crown rim so amberBright cleanly sits on top of amberPrimary)
      ctx.beginPath();
      ctx.moveTo(txBase, sy);
      ctx.lineTo(txShoulder, tyShoulder);
      ctx.lineTo(txCrown, tyCrown);
      ctx.strokeStyle = withAlpha(
        PALETTE.amberPrimary,
        alpha *
          (calm
            ? earthAdv
              ? 0.94
              : earthResisted
                ? 0.82
                : 0.88
            : earthAdv
              ? 0.98
              : earthResisted
                ? 0.89
                : 0.94) *
          strokeMul,
      );
      ctx.lineWidth = counterShoulderLw;
      ctx.stroke();

      // Crisp sunlit amber fracture rim along crown, leading edge & central fault chisel spine
      ctx.beginPath();
      ctx.moveTo(txShoulder, tyShoulder);
      ctx.lineTo(txCrown, tyCrown);
      ctx.lineTo(lxPeak, lyPeak);
      ctx.lineTo(lxShoulder, lyShoulder);
      ctx.moveTo(lxPeak, lyPeak);
      ctx.lineTo(sx, sy);
      ctx.strokeStyle = withAlpha(
        PALETTE.amberBright,
        alpha *
          (calm
            ? earthAdv
              ? 0.98
              : earthResisted
                ? 0.88
                : 0.95
            : earthAdv
              ? 1.0
              : earthResisted
                ? 0.94
                : 0.97) *
          strokeMul,
      );
      ctx.lineWidth = crownRimLw;
      ctx.stroke();
    }
    } finally {
      ctx.restore();
    }
    return;
  }

  ctx.save();
  try {
  ctx.translate(effect.sourceX, effect.sourceY);
  ctx.rotate(Math.atan2(dy, dx));

  const headFrac = clamp(0.68 + 0.32 * e, 0.1, 1);
  const headX = dist * headFrac;
  const tailX = Math.max(0, headX - dist * (0.56 + 0.2 * (1 - geomT)));
  const tailFrac = clamp(tailX / dist, 0, 1);
  const segLen = Math.max(8, headX - tailX);
  // When shooting right-to-left (dx < 0), rotation by ~PI flips local Y; upY keeps arches skyward.
  const upY = dx < 0 ? 1 : -1;
  const uMid = (tailFrac + headFrac) * 0.5;
  const midArcX = (tailX + headX) * 0.5;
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

      const metalBackRow =
        backRow ||
        isBackRowX(effect.sourceX) ||
        isBackRowX(effect.x) ||
        effect.sourceX >= 886 ||
        effect.x >= 886 ||
        effect.sourceX <= 324 ||
        effect.x <= 324;
      let corridorTrueHeadroom = Number.POSITIVE_INFINITY;
      let crossesCorridorEdge = false;
      let foeTrueHeadroom = Number.POSITIVE_INFINITY;
      let foeCrossesEdge = false;
      let allyTrueHeadroom = Number.POSITIVE_INFINITY;
      let allyCrossesEdge = false;
      if (metalBackRow && (effect.sourceX >= 886 || effect.x >= 886)) {
        const yEdge =
          Math.abs(dx) > 1e-6
            ? effect.sourceY + dy * clamp((886 - effect.sourceX) / dx, 0, 1)
            : effect.sourceX >= 886
              ? effect.y
              : effect.sourceY;
        const yMinEnd = Math.min(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        const yMaxEnd = Math.max(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        if (yMaxEnd > 288 && yMinEnd < 384) {
          const minHeadroom = Math.min(yMinEnd - 290, 382 - yMaxEnd);
          foeTrueHeadroom = minHeadroom + 2;
          foeCrossesEdge = (effect.sourceX < 886) !== (effect.x < 886);
          corridorTrueHeadroom = Math.min(corridorTrueHeadroom, foeTrueHeadroom);
          crossesCorridorEdge = crossesCorridorEdge || foeCrossesEdge;
        }
      }
      if (metalBackRow && (effect.sourceX <= 324 || effect.x <= 324)) {
        const yEdgeAlly =
          Math.abs(dx) > 1e-6
            ? effect.sourceY + dy * clamp((324 - effect.sourceX) / dx, 0, 1)
            : effect.sourceX <= 324
              ? effect.y
              : effect.sourceY;
        const yMinAlly = Math.min(
          effect.sourceX <= 324 ? effect.sourceY : yEdgeAlly,
          effect.x <= 324 ? effect.y : yEdgeAlly,
        );
        const yMaxAlly = Math.max(
          effect.sourceX <= 324 ? effect.sourceY : yEdgeAlly,
          effect.x <= 324 ? effect.y : yEdgeAlly,
        );
        if (yMaxAlly > 270 && yMinAlly < 370) {
          const allyHeadroom = Math.min(yMinAlly - 272, 368 - yMaxAlly);
          allyTrueHeadroom = allyHeadroom + 2;
          allyCrossesEdge = (effect.sourceX > 324) !== (effect.x > 324);
          corridorTrueHeadroom = Math.min(corridorTrueHeadroom, allyTrueHeadroom);
          crossesCorridorEdge = crossesCorridorEdge || allyCrossesEdge;
        }
      }
      const hasCorridorClamp = Number.isFinite(corridorTrueHeadroom);
      let allowedHalfY = Number.POSITIVE_INFINITY;
      let effectiveAllowedHalfY = Number.POSITIVE_INFINITY;
      let metalStrokeScale = 1;
      if (hasCorridorClamp) {
        const minHeadroom = corridorTrueHeadroom - 2;
        const safeCap =
          corridorTrueHeadroom > 1.2
            ? corridorTrueHeadroom - 0.6
            : Math.max(1e-4, corridorTrueHeadroom * 0.5);
        allowedHalfY = Math.max(
          1e-4,
          Math.min(
            safeCap,
            Math.max(corridorTrueHeadroom * 0.65, minHeadroom - 1.5),
          ),
        );
        effectiveAllowedHalfY = crossesCorridorEdge
          ? allowedHalfY * (Math.abs(dx) / dist)
          : allowedHalfY;
        if (effectiveAllowedHalfY < 2.4) {
          metalStrokeScale = clamp((effectiveAllowedHalfY * 0.5) / 1.2, 1e-4, 1);
        }
      }

      if (hasCurvature) {
        // Crisp 2-segment angular ricochet polyline bending at <= 0.5 * rawCurv with widened rail
        // spacing capped inside the ±26.4px outer bend envelope (and active back-row corridor
        // headroom) so [J]/[K] snipe pills, mini-plates, and ally [3] badge stay 100% clear.
        const bendX = dist * 0.5;
        const curvedS = metalBackRow ? Math.min(0.96, s) : s;
        const sFloor = Math.min(1, curvedS / 0.5);
        let oyScale = isUlt
          ? Math.min(0.56, Math.max(0.48 * sFloor, curvedS * 0.48))
          : Math.min(0.64, Math.max(0.46 * sFloor, curvedS * 0.5));
        const maxAbsOffset = isUlt ? 13 : 6.5;
        const outerDiamondLw = isUlt ? 2.0 : isHeavyTier ? 1.7 : 1.5;
        const innerDiamondLw = isUlt ? 1.55 : isHeavyTier ? 1.35 : 1.2;
        const baseGlintStarLw = Math.max(
          0.6,
          (isUlt ? 1.45 : isHeavyTier ? 1.3 : 1.15) * sFloor,
        );
        const curvedStrokeScale =
          hasCorridorClamp && effectiveAllowedHalfY < 9.0
            ? clamp((effectiveAllowedHalfY * 0.5) / 4.5, 1e-4, 1)
            : 1;
        const glintStarLw = baseGlintStarLw * curvedStrokeScale;
        const glintStarHalf = glintStarLw * 0.5;
        const outerDiamondInkHalf = (outerDiamondLw + 2.0) * curvedStrokeScale * 0.5;
        const peakOuterBodyW = Math.max(
          (isUlt ? 4.4 : isHeavyTier ? 3.9 : 3.4) * sFloor,
          (isUlt ? 5.8 : isHeavyTier ? 5.4 : 4.8) * curvedS,
        );
        const peakOuterInkHalf =
          Math.max(2.6, Math.max(1.4, peakOuterBodyW) + 2.6) * curvedStrokeScale * 0.5;
        const peakCenterInkHalf = isUlt
          ? Math.max(
              2.6,
              Math.max(1.4, Math.max(4.4 * sFloor, 6.6 * curvedS)) + 2.6,
            ) *
            curvedStrokeScale *
            0.5
          : 0;

        let maxBendY = Math.max(0, 26.4 - maxAbsOffset * oyScale);
        let glintEnvelopeCap = Number.POSITIVE_INFINITY;
        let tipAllowedHalfY = Number.POSITIVE_INFINITY;
        let tipEffHalfY = Number.POSITIVE_INFINITY;
        let tipMaxRailMul = 0;

        if (metalBackRow) {
          const glintFloor = (isUlt ? 11.5 : isHeavyTier ? 10.2 : 9.0) * sFloor;
          maxBendY = Math.min(
            maxBendY,
            Math.max(0, 26.4 - maxAbsOffset * oyScale - peakOuterInkHalf),
            Math.max(0, 26.4 - glintFloor - glintStarHalf),
            Math.max(0, 26.4 - glintFloor * 0.76 - outerDiamondInkHalf),
          );
          glintEnvelopeCap = 26.4;
        }

        if (hasCorridorClamp) {
          const absDxOverDist = Math.abs(dx) / dist;
          const absDyOverDist = Math.abs(dy) / dist;
          const midX = (effect.sourceX + effect.x) * 0.5;
          const xPad = 26.4 * absDyOverDist + 12;
          const tipExitPad = 26.4 * absDyOverDist + 24;
          const bendPad = 26.4 * absDyOverDist + 20;
          let railPeakCap = Number.POSITIVE_INFINITY;
          let centerBendCap = Number.POSITIVE_INFINITY;

          if (Number.isFinite(foeTrueHeadroom)) {
            const foeMinH = foeTrueHeadroom - 2;
            const foeSafeCap =
              foeTrueHeadroom > 1.2
                ? foeTrueHeadroom - 0.6
                : Math.max(1e-4, foeTrueHeadroom * 0.5);
            const foeAllowedHalfY = Math.max(
              1e-4,
              Math.min(foeSafeCap, Math.max(foeTrueHeadroom * 0.65, foeMinH - 1.5)),
            );
            const foeEffHalfY = foeCrossesEdge
              ? foeAllowedHalfY * absDxOverDist
              : foeAllowedHalfY;
            let sideMaxRailMul = 1;
            let sideBendNear = true;
            let sideHeadNear = true;
            if (effect.sourceX < 886 && effect.x >= 886) {
              const uEdge = (886 - effect.sourceX) / Math.max(1e-6, dx);
              const uEntry = clamp(uEdge - xPad / Math.max(1e-6, dx), 0, 1);
              sideMaxRailMul = uEntry <= 0.5 ? 1 : 2 * (1 - uEntry);
              sideBendNear = midX + bendPad >= 886;
              sideHeadNear = true;
            } else if (effect.sourceX >= 886 && effect.x < 886) {
              const uEdge = (886 - effect.sourceX) / Math.min(-1e-6, dx);
              const uExit = clamp(uEdge + xPad / Math.max(1e-6, -dx), 0, 1);
              const uExitTip = clamp(uEdge + tipExitPad / Math.max(1e-6, -dx), 0, 1);
              sideMaxRailMul = uExit >= 0.5 ? 1 : 2 * uExit;
              sideBendNear = midX + bendPad >= 886;
              sideHeadNear = uExitTip >= 0.65;
            }
            railPeakCap = Math.min(
              railPeakCap,
              Math.max(0, (foeEffHalfY - peakOuterInkHalf) / Math.max(1e-4, sideMaxRailMul)),
            );
            if (isUlt) {
              centerBendCap = Math.min(
                centerBendCap,
                Math.max(0, (foeEffHalfY - peakCenterInkHalf) / Math.max(1e-4, sideMaxRailMul)),
              );
            }
            if (sideBendNear) {
              glintEnvelopeCap = Math.min(glintEnvelopeCap, foeEffHalfY);
            }
            if (sideHeadNear) {
              tipAllowedHalfY = Math.min(tipAllowedHalfY, foeAllowedHalfY);
              tipEffHalfY = Math.min(tipEffHalfY, foeEffHalfY);
              tipMaxRailMul = Math.max(tipMaxRailMul, sideMaxRailMul);
            }
          }

          if (Number.isFinite(allyTrueHeadroom)) {
            const allyMinH = allyTrueHeadroom - 2;
            const allySafeCap =
              allyTrueHeadroom > 1.2
                ? allyTrueHeadroom - 0.6
                : Math.max(1e-4, allyTrueHeadroom * 0.5);
            const allyAllowedHalfY = Math.max(
              1e-4,
              Math.min(allySafeCap, Math.max(allyTrueHeadroom * 0.65, allyMinH - 1.5)),
            );
            const allyEffHalfY = allyCrossesEdge
              ? allyAllowedHalfY * absDxOverDist
              : allyAllowedHalfY;
            let sideMaxRailMul = 1;
            let sideBendNear = true;
            let sideHeadNear = true;
            if (effect.sourceX > 324 && effect.x <= 324) {
              const uEdge = (324 - effect.sourceX) / Math.min(-1e-6, dx);
              const uEntry = clamp(uEdge - xPad / Math.max(1e-6, -dx), 0, 1);
              sideMaxRailMul = uEntry <= 0.5 ? 1 : 2 * (1 - uEntry);
              sideBendNear = midX - bendPad <= 324;
              sideHeadNear = true;
            } else if (effect.sourceX <= 324 && effect.x > 324) {
              const uEdge = (324 - effect.sourceX) / Math.max(1e-6, dx);
              const uExit = clamp(uEdge + xPad / Math.max(1e-6, dx), 0, 1);
              const uExitTip = clamp(uEdge + tipExitPad / Math.max(1e-6, dx), 0, 1);
              sideMaxRailMul = uExit >= 0.5 ? 1 : 2 * uExit;
              sideBendNear = midX - bendPad <= 324;
              sideHeadNear = uExitTip >= 0.65;
            }
            railPeakCap = Math.min(
              railPeakCap,
              Math.max(0, (allyEffHalfY - peakOuterInkHalf) / Math.max(1e-4, sideMaxRailMul)),
            );
            if (isUlt) {
              centerBendCap = Math.min(
                centerBendCap,
                Math.max(0, (allyEffHalfY - peakCenterInkHalf) / Math.max(1e-4, sideMaxRailMul)),
              );
            }
            if (sideBendNear) {
              glintEnvelopeCap = Math.min(glintEnvelopeCap, allyEffHalfY);
            }
            if (sideHeadNear) {
              tipAllowedHalfY = Math.min(tipAllowedHalfY, allyAllowedHalfY);
              tipEffHalfY = Math.min(tipEffHalfY, allyEffHalfY);
              tipMaxRailMul = Math.max(tipMaxRailMul, sideMaxRailMul);
            }
          }

          if (Number.isFinite(railPeakCap)) {
            if (maxAbsOffset * oyScale > railPeakCap) {
              oyScale = railPeakCap / maxAbsOffset;
            }
            maxBendY = Math.min(
              maxBendY,
              Math.max(0, railPeakCap - maxAbsOffset * oyScale),
              centerBendCap,
            );
          }
          if (Number.isFinite(glintEnvelopeCap) && glintEnvelopeCap < 26.4) {
            maxBendY = Math.min(
              maxBendY,
              Math.max(0, glintEnvelopeCap - glintStarHalf),
              Math.max(0, glintEnvelopeCap - outerDiamondInkHalf),
            );
          }
        }

        const bendY = clamp(rawCurv * 0.5, -maxBendY, maxBendY);
        const tailRailMul = tailFrac <= 0.5 ? tailFrac * 2 : (1 - tailFrac) * 2;
        const headRailMul = headFrac <= 0.5 ? headFrac * 2 : (1 - headFrac) * 2;
        const tailPy = bendY * tailRailMul;
        const headPy = bendY * headRailMul;
        const crossesBend = tailFrac < 0.5 && headFrac > 0.5;
        const shaftHighlightAlpha = alpha * (isUlt ? 1.0 : isHeavyTier ? 0.98 : 0.96) * strokeMul;

        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        for (let i = 0; i < offsets.length; i++) {
          const oy = (offsets[i] ?? 0) * oyScale;
          const baseW = Math.max(
            (isUlt ? 4.4 : isHeavyTier ? 3.9 : 3.4) * sFloor,
            (i === 1 && isUlt ? 6.6 : isUlt ? 5.8 : isHeavyTier ? 5.4 : 4.8) *
              curvedS *
              (1 - geomT * 0.16),
          );
          const bodyLw = Math.max(1.4, baseW);
          const coreLw = Math.max(0.4, Math.min(bodyLw * 0.65, Math.max(1.25 * sFloor, baseW * 0.44)));
          ctx.beginPath();
          ctx.moveTo(tailX, tailPy + oy * tailRailMul);
          if (crossesBend) {
            ctx.lineTo(bendX, bendY + oy);
          }
          ctx.lineTo(headX, headPy + oy * headRailMul);
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.92 * strokeMul);
          ctx.lineWidth = Math.max(2.6, bodyLw + 2.6) * curvedStrokeScale;
          ctx.stroke();

          ctx.strokeStyle = withAlpha(
            i % 2 !== 0 ? PALETTE.amberBright : PALETTE.elMetal,
            alpha * 0.98 * strokeMul,
          );
          ctx.lineWidth = bodyLw * curvedStrokeScale;
          ctx.stroke();

          if (needleIvoryAlpha > 0.005) {
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, needleIvoryAlpha);
            ctx.lineWidth = coreLw * curvedStrokeScale;
            ctx.stroke();
          }

          if (needleIvoryAlpha <= 0.005) {
            // Crisp stroke-only core metallic bevel spine tracing the 2-segment ricochet polyline
            // when core ivory flare is suppressed or calm (independent pathId; 0 fills, 0 curves/arcs, 0 #FFF6DF)
            ctx.beginPath();
            ctx.moveTo(tailX, tailPy + oy * tailRailMul);
            if (crossesBend) {
              ctx.lineTo(bendX, bendY + oy);
            }
            ctx.lineTo(headX, headPy + oy * headRailMul);
            ctx.strokeStyle = withAlpha(
              i % 2 !== 0 ? PALETTE.amberBright : PALETTE.textPrimary,
              shaftHighlightAlpha,
            );
            ctx.lineWidth = coreLw * curvedStrokeScale;
            ctx.stroke();
          }
        }

        // Razor geometric spearhead tip aligned with post-ricochet segment
        const headAng = crossesBend
          ? Math.atan2(headPy - bendY, Math.max(1, headX - bendX))
          : Math.atan2(headPy - tailPy, Math.max(1, headX - tailX));
        let tipLen = Math.max(
          (13 + (isUlt ? 4 : isHeavyTier ? 2.5 : 0)) * sFloor,
          (16 + (isUlt ? 6 : isHeavyTier ? 3.5 : 1.5)) * curvedS * (1 - geomT * 0.2),
        );
        let tipW = Math.min(
          9.5,
          Math.max(
            (4.6 + (isUlt ? 1.4 : isHeavyTier ? 0.8 : 0)) * sFloor,
            (5.2 + (isUlt ? 1.8 : isHeavyTier ? 1.0 : 0)) * curvedS,
          ),
        );
        const tipInkLw = 1.6 * curvedStrokeScale;
        const curvedRidgeLw =
          Math.max(
            0.6,
            (isUlt ? 1.65 : isHeavyTier ? 1.4 : 1.2) * (1 - geomT * 0.2) * sFloor,
          ) * curvedStrokeScale;
        if (Number.isFinite(tipEffHalfY)) {
          const tipStrokeHalf = Math.max(tipInkLw, curvedRidgeLw) * 0.5;
          const absSinT = Math.abs(dy) / dist;
          const absSinHead = Math.abs(Math.sin(headAng));
          if (absSinT > 1e-4) {
            const tipOverhangCap = Math.max(
              0,
              (tipAllowedHalfY - tipStrokeHalf) / (0.45 * absSinT),
            );
            tipLen = Math.min(tipLen, tipOverhangCap);
          }
          const tipHeadYBound = Math.abs(bendY) * tipMaxRailMul;
          if (absSinHead > 1e-4) {
            const tipTailCap = Math.max(
              0,
              (tipEffHalfY - tipHeadYBound - tipStrokeHalf) / absSinHead,
            );
            tipLen = Math.min(tipLen, tipTailCap);
          }
          const tipWingRotPad = tipLen * 0.25 * absSinHead;
          const tipWBudget = Math.max(
            0,
            tipEffHalfY - tipHeadYBound - tipWingRotPad - tipStrokeHalf,
          );
          tipW = Math.min(tipW, tipWBudget);
        }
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
          ctx.fillStyle = withAlpha(PALETTE.elMetal, alpha * 0.96 * fillMul);
          ctx.fill();
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.92 * strokeMul);
          ctx.lineWidth = tipInkLw;
          ctx.stroke();

          // Crisp non-ivory beveled diamond ridge inside curved spearhead tip (0 fills, 0 curves/arcs, 0 #FFF6DF)
          const curvedRidgeAlpha = alpha * (isUlt ? 1.0 : isHeavyTier ? 0.98 : 0.96) * strokeMul;
          ctx.beginPath();
          ctx.moveTo(-tipLen * 0.86, 0);
          ctx.lineTo(tipLen * 0.42, 0);
          ctx.moveTo(-tipLen * 0.25, -tipW * 0.72);
          ctx.lineTo(tipLen * 0.42, 0);
          ctx.lineTo(-tipLen * 0.25, tipW * 0.72);
          ctx.strokeStyle = withAlpha(PALETTE.textPrimary, curvedRidgeAlpha);
          ctx.lineWidth = curvedRidgeLw;
          ctx.stroke();
        } finally {
          ctx.restore();
        }

        // Crisp angular geometric ricochet glint node right at the bend
        if (crossesBend) {
          let glintR = Math.min(
            18,
            Math.max(
              (isUlt ? 11.5 : isHeavyTier ? 10.2 : 9.0) * sFloor,
              (12.5 + (isUlt ? 5.5 : isHeavyTier ? 3.2 : 0.8)) * curvedS * (1 - geomT * 0.18),
            ),
          );
          if (Number.isFinite(glintEnvelopeCap)) {
            const maxGlintByStar = Math.max(0, glintEnvelopeCap - Math.abs(bendY) - glintStarHalf);
            const maxGlintByDiamond = Math.max(
              0,
              (glintEnvelopeCap - Math.abs(bendY) - outerDiamondInkHalf) / 0.76,
            );
            glintR = Math.min(glintR, maxGlintByStar, maxGlintByDiamond);
          }

          // inkDeep-backed sculpted double-diamond collar (stroke-only, 0 fills, 0 curves/arcs, 0 #FFF6DF)
          ctx.beginPath();
          traceDiamond(ctx, bendX, bendY, glintR * 0.76, glintR * 0.76);
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.92 * strokeMul);
          ctx.lineWidth = (outerDiamondLw + 2.0) * curvedStrokeScale;
          ctx.stroke();
          ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.98 * strokeMul);
          ctx.lineWidth = outerDiamondLw * curvedStrokeScale;
          ctx.stroke();

          ctx.beginPath();
          traceDiamond(ctx, bendX, bendY, glintR * 0.4, glintR * 0.4);
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.88 * strokeMul);
          ctx.lineWidth = (innerDiamondLw + 1.1) * curvedStrokeScale;
          ctx.stroke();
          ctx.strokeStyle = withAlpha(PALETTE.textPrimary, shaftHighlightAlpha);
          ctx.lineWidth = innerDiamondLw * curvedStrokeScale;
          ctx.stroke();

          ctx.beginPath();
          traceFourPointStar(ctx, bendX, bendY, glintR, glintR * 0.18);
          const glintIvory =
            opts.reducedStimulus || suppressFlare
              ? 0
              : resolveIvoryAlpha(alpha * 0.86 * coreFlareMul, opts);
          if (glintIvory > 0.005) {
            ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, glintIvory);
            ctx.fill();
          }
          ctx.strokeStyle = withAlpha(PALETTE.elMetal, alpha * 0.96 * strokeMul);
          ctx.lineWidth = glintStarLw;
          ctx.stroke();
        }
        break;
      }

      let metalS = metalBackRow ? Math.min(0.96, s) : s;
      let metalFanScale = 1;
      if (hasCorridorClamp) {
        const peakStrokePad = isUlt ? 1.2 : isHeavyTier ? 1.0 : 0.8;
        const maxStrokePad = peakStrokePad * metalStrokeScale;
        const geomBudget = Math.max(1e-4, effectiveAllowedHalfY - maxStrokePad);
        const absSinT = Math.abs(dy) / dist;
        const maxAbsOffset = isUlt ? 13 : 6.5;
        const maxAbsFanA = isUlt ? 0.07 : 0.025;
        const outerDiamondBase = (isHeavyTier ? 4.8 : 4.0) * 1.16;
        const tipBase = isUlt ? 4.6 : isHeavyTier ? 3.2 : 2.0;
        const staticPerS = maxAbsOffset + Math.max(outerDiamondBase, tipBase * absSinT);
        const baseStaticHalfY = staticPerS * metalS;
        const baseTipExtend = Math.min(dist * 0.12, tipBase * metalS);
        const maxTipReach = Math.max(1, dist + baseTipExtend);
        const fanHalfY = maxTipReach * maxAbsFanA;
        if (baseStaticHalfY + fanHalfY > geomBudget) {
          if (baseStaticHalfY >= geomBudget) {
            metalFanScale = 0;
            metalS *= clamp(geomBudget / Math.max(1e-6, baseStaticHalfY), 1e-5, 1);
          } else {
            metalFanScale = clamp((geomBudget - baseStaticHalfY) / Math.max(1e-6, fanHalfY), 0, 1);
          }
        }
      }

      for (let i = 0; i < offsets.length; i++) {
        const oy = (offsets[i] ?? 0) * metalS;
        const fanA = (fanAngles[i] ?? 0) * metalFanScale;
        const beamHalfW =
          (i === 1 && isUlt ? 5.8 : isHeavyTier ? 4.8 : 4.0) * metalS * (1 - geomT * 0.32);
        const shoulderX = tailX + segLen * 0.68;
        const tipExtend = Math.min(dist * 0.12, (isUlt ? 4.6 : isHeavyTier ? 3.2 : 2.0) * metalS);
        const diamondBackX = tailX + segLen * 0.56;
        const diamondW = beamHalfW * 1.16;
        ctx.save();
        try {
          ctx.translate(0, oy);
          ctx.rotate(fanA);
          ctx.beginPath();
          ctx.moveTo(tailX, 0);
          ctx.lineTo(shoulderX, -beamHalfW);
          ctx.lineTo(headX, 0);
          ctx.lineTo(shoulderX, beamHalfW);
          ctx.closePath();
          ctx.fillStyle = withAlpha(
            i % 2 !== 0 ? PALETTE.amberBright : PALETTE.elMetal,
            alpha * 0.9 * fillMul,
          );
          ctx.fill();
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86 * strokeMul);
          ctx.lineWidth = (isUlt ? 2.0 : isHeavyTier ? 1.8 : 1.6) * metalStrokeScale;
          ctx.stroke();

          // Crisp dual-rail metallic bevel, shaft spine & beveled diamond spearhead collar
          // (stroke-only, 0 curves/arcs, 0 #FFF6DF; keeps plain light cross-row projectiles crisp)
          ctx.beginPath();
          ctx.moveTo(tailX + segLen * 0.14, -beamHalfW * 0.18);
          ctx.lineTo(shoulderX, -beamHalfW * 0.86);
          ctx.lineTo(headX, 0);
          ctx.moveTo(tailX + segLen * 0.24, beamHalfW * 0.16);
          ctx.lineTo(shoulderX, beamHalfW * 0.72);
          ctx.lineTo(headX, 0);
          ctx.moveTo(tailX + segLen * 0.06, 0);
          ctx.lineTo(headX - Math.min(segLen * 0.1, 1.2 * metalS), 0);
          ctx.moveTo(diamondBackX, 0);
          ctx.lineTo(shoulderX, -diamondW);
          ctx.lineTo(headX + tipExtend, 0);
          ctx.lineTo(shoulderX, diamondW);
          ctx.closePath();
          ctx.lineCap = 'butt';
          ctx.lineJoin = 'miter';
          const shaftHighlightAlpha = alpha * (isUlt ? 1.0 : isHeavyTier ? 0.98 : 0.96) * strokeMul;
          ctx.strokeStyle = withAlpha(
            i % 2 !== 0 ? PALETTE.amberBright : PALETTE.textPrimary,
            shaftHighlightAlpha,
          );
          ctx.lineWidth =
            Math.max(1.05, (isUlt ? 1.8 : isHeavyTier ? 1.5 : 1.2) * (1 - geomT * 0.28)) *
            metalStrokeScale;
          ctx.stroke();

          if (needleIvoryAlpha > 0.005) {
            ctx.beginPath();
            ctx.moveTo(tailX, 0);
            ctx.lineTo(headX, 0);
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, needleIvoryAlpha);
            ctx.lineWidth =
              Math.max(1.0, (isUlt ? 2.4 : isHeavyTier ? 2.0 : 1.6) * (1 - geomT * 0.35)) *
              metalStrokeScale;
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
      const woodBackRow =
        backRow ||
        isBackRowX(effect.sourceX) ||
        isBackRowX(effect.x) ||
        effect.sourceX >= 886 ||
        effect.x >= 886;
      let woodS = woodBackRow ? Math.min(0.96, s) : s;
      let woodCurvMul = woodBackRow ? 0.55 : 1;
      let woodAmpScale = 1;
      if (woodBackRow && (effect.sourceX >= 886 || effect.x >= 886)) {
        const yEdge =
          Math.abs(dx) > 1
            ? effect.sourceY + dy * clamp((886 - effect.sourceX) / dx, 0, 1)
            : effect.sourceY;
        const yMinEnd = Math.min(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        const yMaxEnd = Math.max(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        const minHeadroom = Math.min(yMinEnd - 290, 382 - yMaxEnd);
        if (yMaxEnd > 288 && yMinEnd < 384 && minHeadroom < 36) {
          const corridorScale = clamp((minHeadroom - 1) / 35, 0.04, 1);
          woodS *= corridorScale;
          woodCurvMul *= corridorScale;
          woodAmpScale = corridorScale;
        }
      }
      const woodStrokeScale = clamp(woodAmpScale * 4, 0.25, 1);
      const woodCurv = rawCurv * woodCurvMul;
      const woodArcY0 = arcY0 * woodCurvMul;
      const woodArcY2 = arcY2 * woodCurvMul;
      const woodArcCtrlY = arcCtrlY * woodCurvMul;
      const woodArcMidY = arcMidY * woodCurvMul;
      const vineCount = isUlt ? 2 : 1;
      for (let v = 0; v < vineCount; v++) {
        if (hasCurvature) {
          const vShift = vineCount === 2 ? (v === 0 ? -5.5 : 5.5) * woodS : 0;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tailX, woodArcY0 + vShift);
          if (hasQuad) {
            ctx.quadraticCurveTo(midArcX, woodArcCtrlY + vShift, headX, woodArcY2 + vShift);
          } else {
            ctx.lineTo(midArcX, woodArcMidY + vShift);
            ctx.lineTo(headX, woodArcY2 + vShift);
          }
          ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86 * strokeMul);
          ctx.lineWidth = Math.max(
            1.6 * woodStrokeScale,
            (isUlt ? 6.4 : isHeavyTier ? 5.4 : 4.6) * woodS * (1 - geomT * 0.35),
          );
          ctx.stroke();

          ctx.strokeStyle = withAlpha(
            v === 0 ? PALETTE.elWood : PALETTE.jadeBright,
            alpha * 0.94 * strokeMul,
          );
          ctx.lineWidth = Math.max(
            1 * woodStrokeScale,
            (isUlt ? 3.2 : isHeavyTier ? 2.8 : 2.4) * woodS * (1 - geomT * 0.35),
          );
          ctx.stroke();

          const barbCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
          for (let b = 0; b < barbCount; b++) {
            const frac = (b + 0.5) / barbCount;
            const u = tailFrac + (headFrac - tailFrac) * frac;
            const bx = dist * u;
            const by = 2 * u * (1 - u) * woodCurv + vShift;
            const side = (b + v) % 2 === 0 ? -1 : 1;
            ctx.beginPath();
            ctx.moveTo(bx - 3.5 * woodS, by);
            ctx.lineTo(bx + 2 * woodS, by + side * 8.0 * woodS);
            ctx.lineTo(bx + 3.5 * woodS, by);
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
            const ly = 2 * u * (1 - u) * woodCurv + vShift + side * (6 + 3.5 * e) * woodS;
            const lr = (5.0 + (lf % 2) * 1.4) * woodS * (1 - geomT * 0.25);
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
              ctx.lineWidth = 0.9 * woodStrokeScale;
              ctx.stroke();
            } finally {
              ctx.restore();
            }
          }
          continue;
        }

        const amp = (20 * woodAmpScale + 8 * woodS) * (v % 2 === 0 ? 1 : -1);
        const midX = tailX + segLen * 0.5;
        const c1x = tailX + segLen * 0.25;
        const c2x = tailX + segLen * 0.75;

        ctx.lineCap = 'round';
        traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, amp, hasQuad);
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.86 * strokeMul);
        ctx.lineWidth = Math.max(
          1.6 * woodStrokeScale,
          (isUlt ? 6.6 : isHeavyTier ? 5.6 : 4.8) * woodS * (1 - geomT * 0.35),
        );
        ctx.stroke();

        traceWoodRibbon(ctx, tailX, headX, midX, c1x, c2x, amp, hasQuad);
        ctx.strokeStyle = withAlpha(
          v === 0 ? PALETTE.elWood : PALETTE.jadeBright,
          alpha * 0.94 * strokeMul,
        );
        ctx.lineWidth = Math.max(
          1 * woodStrokeScale,
          (isUlt ? 3.4 : isHeavyTier ? 2.9 : 2.5) * woodS * (1 - geomT * 0.35),
        );
        ctx.stroke();

        const barbCount = isUlt ? 5 : isHeavyTier ? 4 : 3;
        for (let b = 0; b < barbCount; b++) {
          const u = (b + 0.5) / barbCount;
          const bx = tailX + segLen * u;
          const by = Math.sin(u * Math.PI * 2) * (-amp * 0.45);
          const side = (b + v) % 2 === 0 ? -1 : 1;
          ctx.beginPath();
          ctx.moveTo(bx - 3.5 * woodS, by);
          ctx.lineTo(bx + 2 * woodS, by + side * 8.5 * woodS);
          ctx.lineTo(bx + 3.5 * woodS, by);
          ctx.closePath();
          ctx.fillStyle = withAlpha(PALETTE.amberBright, alpha * 0.88 * fillMul);
          ctx.fill();
        }

        const leafCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
        for (let lf = 0; lf < leafCount; lf++) {
          const u = (lf + 0.35) / (leafCount + 0.2);
          const lx = tailX + segLen * u;
          const side = (lf + v) % 2 === 0 ? 1 : -1;
          const ly = Math.sin(u * Math.PI * 2) * (-amp * 0.42) + side * (7 + 4 * e) * woodS;
          const lr = (5.2 + (lf % 2) * 1.4) * woodS * (1 - geomT * 0.25);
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
            ctx.lineWidth = 0.9 * woodStrokeScale;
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
      const waterBackRow =
        backRow ||
        isBackRowX(effect.sourceX) ||
        isBackRowX(effect.x) ||
        effect.sourceX >= 886 ||
        effect.x >= 886;
      let waterS = waterBackRow ? Math.min(0.96, s) : s;
      let waterCurvMul = waterBackRow ? 0.55 : 1;
      let waterArchScale = 1;
      if (waterBackRow && (effect.sourceX >= 886 || effect.x >= 886)) {
        const yEdge =
          Math.abs(dx) > 1
            ? effect.sourceY + dy * clamp((886 - effect.sourceX) / dx, 0, 1)
            : effect.sourceY;
        const yMinEnd = Math.min(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        const yMaxEnd = Math.max(
          effect.sourceX >= 886 ? effect.sourceY : yEdge,
          effect.x >= 886 ? effect.y : yEdge,
        );
        const minHeadroom = Math.min(yMinEnd - 290, 382 - yMaxEnd);
        if (yMaxEnd > 288 && yMinEnd < 384 && minHeadroom < 39) {
          const corridorScale = clamp((minHeadroom - 2) / 37, 0.04, 1);
          waterS *= corridorScale;
          waterCurvMul *= corridorScale;
          waterArchScale = corridorScale;
        }
      }
      const waterStrokeScale = clamp(waterArchScale * 4, 0.25, 1);
      const waterCurv = rawCurv * waterCurvMul;
      const waterArcY0 = arcY0 * waterCurvMul;
      const waterArcY2 = arcY2 * waterCurvMul;
      const waterArcCtrlY = arcCtrlY * waterCurvMul;
      const waterArcMidY = arcMidY * waterCurvMul;
      const crestCount = isUlt ? 2 : 1;
      for (let c = 0; c < crestCount; c++) {
        if (hasCurvature) {
          const ribbonHalf = (8.5 + c * 4.5) * waterS * (1 - geomT * 0.25);
          const baseShift = -upY * c * 5 * waterS;
          ctx.beginPath();
          ctx.moveTo(tailX, waterArcY0 + baseShift);
          if (hasQuad) {
            ctx.quadraticCurveTo(
              midArcX,
              waterArcCtrlY + baseShift + upY * ribbonHalf,
              headX,
              waterArcY2 + baseShift,
            );
            ctx.quadraticCurveTo(
              midArcX,
              waterArcCtrlY + baseShift - upY * ribbonHalf * 0.55,
              tailX,
              waterArcY0 + baseShift,
            );
          } else {
            ctx.lineTo(midArcX, waterArcMidY + baseShift + upY * ribbonHalf);
            ctx.lineTo(headX, waterArcY2 + baseShift);
            ctx.lineTo(midArcX, waterArcMidY + baseShift - upY * ribbonHalf * 0.55);
          }
          ctx.closePath();
          ctx.fillStyle = withAlpha(c === 0 ? PALETTE.elWater : PALETTE.jadeBright, alpha * 0.54 * fillMul);
          ctx.fill();

          const waveFoamAlpha =
            opts.reducedStimulus || suppressFlare
              ? 0
              : resolveIvoryAlpha(alpha * 0.88 * coreFlareMul, opts);
          if (waveFoamAlpha > 0.005) {
            const foamInset = 1.5 * waterArchScale;
            ctx.beginPath();
            ctx.moveTo(tailX, waterArcY0 + baseShift);
            if (hasQuad) {
              ctx.quadraticCurveTo(
                midArcX,
                waterArcCtrlY + baseShift + upY * Math.max(0, ribbonHalf - foamInset),
                headX,
                waterArcY2 + baseShift,
              );
            } else {
              ctx.lineTo(
                midArcX,
                waterArcMidY + baseShift + upY * Math.max(0, ribbonHalf - foamInset),
              );
              ctx.lineTo(headX, waterArcY2 + baseShift);
            }
            ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, waveFoamAlpha);
            ctx.lineWidth = Math.max(1.1 * waterStrokeScale, 2.2 * waterS * (1 - t * 0.35));
            ctx.lineCap = 'round';
            ctx.stroke();
          }
          continue;
        }

        const archLift = 22 * waterArchScale + 12 * waterS + c * 11 * waterS;
        const baseShift = -upY * c * 8 * waterS;
        ctx.beginPath();
        ctx.moveTo(tailX, baseShift - upY * 4 * waterS);
        if (hasQuad) {
          ctx.quadraticCurveTo(
            tailX + segLen * 0.55,
            baseShift + upY * archLift,
            headX,
            baseShift + upY * 2 * waterS,
          );
          ctx.quadraticCurveTo(
            tailX + segLen * 0.5,
            baseShift + upY * archLift * 0.38,
            tailX,
            baseShift - upY * 4 * waterS,
          );
        } else {
          ctx.lineTo(tailX + segLen * 0.55, baseShift + upY * archLift);
          ctx.lineTo(headX, baseShift + upY * 2 * waterS);
          ctx.lineTo(tailX + segLen * 0.5, baseShift + upY * archLift * 0.38);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(c === 0 ? PALETTE.elWater : PALETTE.jadeBright, alpha * 0.52 * fillMul);
        ctx.fill();

        const waveFoamAlpha =
          opts.reducedStimulus || suppressFlare
            ? 0
            : resolveIvoryAlpha(alpha * 0.88 * coreFlareMul, opts);
        if (waveFoamAlpha > 0.005) {
          ctx.beginPath();
          ctx.moveTo(tailX + segLen * 0.1, baseShift - upY * 2 * waterS);
          if (hasQuad) {
            ctx.quadraticCurveTo(
              tailX + segLen * 0.55,
              baseShift + upY * (archLift - 2 * waterS),
              headX,
              baseShift + upY * 2 * waterS,
            );
          } else {
            ctx.lineTo(headX, baseShift + upY * 2 * waterS);
          }
          ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, waveFoamAlpha);
          ctx.lineWidth = Math.max(1.1 * waterStrokeScale, 2.4 * waterS * (1 - t * 0.35));
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      }

      const sprayCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
      for (let k = 0; k < sprayCount; k++) {
        const sx = headX - (10 + k * 12) * waterS;
        const uSpray = clamp(sx / dist, 0, 1);
        const sy =
          (hasCurvature ? 2 * uSpray * (1 - uSpray) * waterCurv : 0) + upY * (8 + k * 4.5) * waterS;
        ctx.beginPath();
        ctx.arc(
          sx,
          sy,
          Math.max(1.2 * waterArchScale, (4.2 - k * 0.55) * waterS * (1 - geomT * 0.3)),
          upY < 0 ? -Math.PI * 0.8 : -Math.PI * 0.25,
          upY < 0 ? Math.PI * 0.25 : Math.PI * 0.8,
        );
        ctx.strokeStyle = withAlpha(PALETTE.jadeBright, alpha * 0.85 * strokeMul);
        ctx.lineWidth = 1.4 * waterStrokeScale;
        ctx.stroke();
      }
      break;
    }

    case 'fire': {
      // Blazing sinuous flame lance with incandescent amber heart & curling flame licks
      const fireBackRow =
        backRow ||
        isBackRowX(effect.sourceX) ||
        isBackRowX(effect.x) ||
        effect.sourceX >= 886 ||
        effect.x >= 886;
      let fireS = fireBackRow ? Math.min(0.96, s) : s;
      let fireCurvMul = fireBackRow ? 0.55 : 1;
      let fireAmpScale = 1;
      if (fireBackRow && (effect.sourceX >= 886 || effect.x >= 886)) {
        let yMinEnd: number;
        let yMaxEnd: number;
        if (Math.abs(dx) <= 1) {
          yMinEnd = Math.min(effect.sourceY, effect.y);
          yMaxEnd = Math.max(effect.sourceY, effect.y);
        } else {
          const entryX = Math.max(
            Math.min(effect.sourceX, effect.x),
            886 - Math.abs(dy / dist) * 32,
          );
          const yEdge = effect.sourceY + dy * clamp((entryX - effect.sourceX) / dx, 0, 1);
          yMinEnd = Math.min(
            effect.sourceX >= 886 ? effect.sourceY : yEdge,
            effect.x >= 886 ? effect.y : yEdge,
          );
          yMaxEnd = Math.max(
            effect.sourceX >= 886 ? effect.sourceY : yEdge,
            effect.x >= 886 ? effect.y : yEdge,
          );
        }
        const minHeadroom = Math.min(yMinEnd - 290, 382 - yMaxEnd);
        if (yMaxEnd > 288 && yMinEnd < 384 && minHeadroom < 36) {
          const corridorScale = clamp((minHeadroom - 1) / 35, 0.04, 1);
          fireS *= corridorScale;
          fireCurvMul *= corridorScale;
          fireAmpScale = corridorScale;
        }
      }
      const fireStrokeScale = clamp(fireAmpScale * 4, 0.25, 1);
      const plumeW = (isUlt ? 16 : isHeavyTier ? 12 : 9.5) * fireS * (1 - geomT * 0.3);
      if (hasCurvature) {
        const fireCurv = rawCurv * fireCurvMul;
        const fireArcY0 = arcY0 * fireCurvMul;
        const fireArcY2 = arcY2 * fireCurvMul;
        const fireArcCtrlY = arcCtrlY * fireCurvMul;
        const fireArcMidY = arcMidY * fireCurvMul;
        const halfPlume = plumeW * 0.88;
        ctx.beginPath();
        ctx.moveTo(tailX, fireArcY0);
        if (hasQuad) {
          ctx.quadraticCurveTo(midArcX, fireArcCtrlY - halfPlume, headX, fireArcY2);
          ctx.quadraticCurveTo(midArcX, fireArcCtrlY + halfPlume, tailX, fireArcY0);
        } else {
          ctx.lineTo(midArcX, fireArcMidY - halfPlume);
          ctx.lineTo(headX, fireArcY2);
          ctx.lineTo(midArcX, fireArcMidY + halfPlume);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(PALETTE.elFire, alpha * 0.84 * fillMul);
        ctx.fill();
        ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.84 * strokeMul);
        ctx.lineWidth = 1.5 * fireStrokeScale;
        ctx.stroke();

        // Incandescent inner flame heart (executes in both full & reducedStimulus for exact fill parity)
        const heartHalf = halfPlume * 0.56;
        const heartTailX = tailX + (headX - tailX) * 0.1;
        const heartHeadX = tailX + Math.max(1, (headX - tailX) * 0.985);
        const heartTailFrac = clamp(heartTailX / dist, 0, 1);
        const heartHeadFrac = clamp(heartHeadX / dist, 0, 1);
        const heartY0 = 2 * heartTailFrac * (1 - heartTailFrac) * fireCurv;
        const heartY2 = 2 * heartHeadFrac * (1 - heartHeadFrac) * fireCurv;
        const heartCtrlY =
          (heartTailFrac + heartHeadFrac - 2 * heartTailFrac * heartHeadFrac) * fireCurv;
        const heartMidX = (heartTailX + heartHeadX) * 0.5;
        const heartUMid = (heartTailFrac + heartHeadFrac) * 0.5;
        const heartMidY = 2 * heartUMid * (1 - heartUMid) * fireCurv;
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
          ctx.quadraticCurveTo(heartMidX, heartCtrlY - halfPlume * 0.88, headX, fireArcY2);
        } else {
          ctx.lineTo(heartMidX, heartMidY - halfPlume * 0.88);
          ctx.lineTo(headX, fireArcY2);
        }
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.96 * strokeMul);
        ctx.lineWidth = Math.max(
          1.2 * fireStrokeScale,
          (isUlt ? 2.4 : 1.7) * fireStrokeScale * (1 - geomT * 0.3),
        );
        ctx.lineCap = 'round';
        ctx.stroke();

        const lickCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
        const curvedLickMul = fireBackRow ? 1.25 : 1.45;
        for (let k = 0; k < lickCount; k++) {
          const side = k % 2 === 0 ? -1 : 1;
          const frac = 0.26 + (k / Math.max(1, lickCount)) * 0.48;
          const u = tailFrac + (headFrac - tailFrac) * frac;
          const lx = dist * u;
          const lyBase = 2 * u * (1 - u) * fireCurv;
          const tipX = lx - (18 + (isUlt ? 10 : 4)) * fireS;
          const tipY = lyBase + side * (halfPlume * curvedLickMul);
          ctx.beginPath();
          ctx.moveTo(lx + 5 * fireS, lyBase + side * halfPlume * 0.35);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(lx - 7 * fireS, lyBase + side * halfPlume * 0.2);
          ctx.closePath();
          ctx.fillStyle = withAlpha(
            k % 2 === 0 ? PALETTE.amberBright : PALETTE.elFire,
            alpha * 0.84 * fillMul,
          );
          ctx.fill();
        }

        const fireCoreAlpha =
          opts.reducedStimulus || suppressFlare
            ? 0
            : resolveIvoryAlpha(alpha * 0.92 * coreFlareMul, opts);
        if (fireCoreAlpha > 0.005) {
          ctx.beginPath();
          ctx.moveTo(tailX, fireArcY0);
          if (hasQuad) {
            ctx.quadraticCurveTo(midArcX, fireArcCtrlY, headX, fireArcY2);
          } else {
            ctx.lineTo(midArcX, fireArcMidY);
            ctx.lineTo(headX, fireArcY2);
          }
          ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, fireCoreAlpha);
          ctx.lineWidth = Math.max(
            1.2 * fireStrokeScale,
            (isUlt ? 4.0 : isHeavyTier ? 3.2 : 2.4) * fireS * (1 - geomT * 0.35),
          );
          ctx.lineCap = 'round';
          ctx.stroke();
        }
        break;
      }

      const sway = Math.sin(seedPhase + t * 8 * motionMul) * (fireBackRow ? 7 : 10) * fireS;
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
      ctx.lineWidth = 1.5 * fireStrokeScale;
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
      ctx.lineWidth = Math.max(
        1.2 * fireStrokeScale,
        (isUlt ? 2.4 : 1.7) * fireStrokeScale * (1 - geomT * 0.3),
      );
      ctx.lineCap = 'round';
      ctx.stroke();

      const lickCount = isUlt ? 4 : isHeavyTier ? 3 : 2;
      const straightLickMul = fireBackRow ? (isUlt ? 1.85 : 1.55) : isUlt ? 2.15 : 1.75;
      const straightLickWobble = (fireBackRow ? 3 : 4) * fireS;
      for (let k = 0; k < lickCount; k++) {
        const side = k % 2 === 0 ? -1 : 1;
        const u = 0.26 + (k / Math.max(1, lickCount)) * 0.48;
        const lx = tailX + segLen * u;
        const ly = side * plumeW * 0.72;
        const tipX = lx - (22 + (isUlt ? 14 : 6)) * fireS;
        const tipY =
          side *
          (plumeW * straightLickMul +
            Math.sin(seedPhase + k * 2.1 + t * 6 * motionMul) * straightLickWobble);
        ctx.beginPath();
        ctx.moveTo(lx + 6 * fireS, ly * 0.55);
        if (hasBezier) {
          ctx.bezierCurveTo(lx - 4 * fireS, ly * 1.45, tipX + 10 * fireS, tipY, tipX, tipY);
          ctx.bezierCurveTo(
            tipX + 12 * fireS,
            ly * 1.05,
            lx - 6 * fireS,
            ly * 0.75,
            lx - 8 * fireS,
            ly * 0.35,
          );
        } else {
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(lx - 8 * fireS, ly * 0.35);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha(
          k % 2 === 0 ? PALETTE.amberBright : PALETTE.elFire,
          alpha * 0.84 * fillMul,
        );
        ctx.fill();
      }

      if (isUlt) {
        const ultRibStart = fireBackRow ? 1.15 : 1.35;
        const ultRibPeak = fireBackRow ? 1.8 : 2.15;
        const ultRibMid = fireBackRow ? 1.4 : 1.65;
        ctx.beginPath();
        ctx.moveTo(tailX + segLen * 0.08, -plumeW * ultRibStart);
        if (hasBezier) {
          ctx.bezierCurveTo(
            tailX + segLen * 0.42,
            -plumeW * ultRibPeak + sway,
            tailX + segLen * 0.78,
            -plumeW * ultRibMid - sway * 0.5,
            headX + 6 * fireS,
            0,
          );
        } else {
          ctx.lineTo(headX + 6 * fireS, 0);
        }
        ctx.strokeStyle = withAlpha(PALETTE.amberBright, alpha * 0.84 * strokeMul);
        ctx.lineWidth = Math.max(1.2 * fireStrokeScale, 2.4 * fireStrokeScale * (1 - geomT * 0.35));
        ctx.stroke();
      }

      const fireCoreAlpha =
        opts.reducedStimulus || suppressFlare
          ? 0
          : resolveIvoryAlpha(alpha * 0.92 * coreFlareMul, opts);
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
          1.2 * fireStrokeScale,
          (isUlt ? 4.4 : isHeavyTier ? 3.4 : 2.6) * fireS * (1 - geomT * 0.35),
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
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidStrikeInput(effect, t, e, alpha)
  ) {
    return;
  }
  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const rs = opts.reducedStimulus;
  const calm = rm || rs;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const geomT = calm ? 0.45 : safeT;
  const safeAlpha = clamp(alpha, 0, 1);
  const s = effect.scale;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const isAllyBackLower = isAllyBackLowerAnchor(effect, backRow);
  const sClamp = Math.min(backRow ? 0.92 : 1.25, s);
  const sBaseClamp = Math.min(backRow ? 0.88 : 1.15, s);
  const sCurlClamp = Math.min(backRow ? 0.88 : 1.2, s);
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const motionMul = rs ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const resisted = isResistedStrike(effect);
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && rs ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && rs ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const suppressFlare = effect.suppressCoreFlare === true || resisted;
  const plainLightOrResisted = isPlainLightOrResistedStrike(effect, resisted);
  const showCoreFill = !rm && (rs ? !plainLightOrResisted : !suppressFlare);
  const showMineralRidge = !rm && (rs ? plainLightOrResisted : suppressFlare);
  const coronaR = Math.min(isAllyBackLower ? 25 : backRow ? 43 : 66, (26 + 20 * safeE) * s);
  const innerR = Math.min(isAllyBackLower ? 19 : backRow ? 34 : 54, (16 + 12 * safeE) * s);

  // 1. Blazing amber-orange scorch corona rings (>= 2 arc() calls)
  const coronaLw = Math.max(1.2, 3.2 * sClamp * (1 - geomT * 0.45));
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
  ctx.lineWidth = Math.max(1, 2.0 * sClamp * (1 - geomT * 0.45));
  ctx.stroke();

  // 2. Surging asymmetrical flame tongues capped to 3 / 4 / 5 (light / heavy / ultimate)
  const isUltimate = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const isHeavyTier = effect.isHeavy || effect.skillTier === 'heavy';
  const tongueCount = isUltimate ? 5 : isHeavyTier ? 4 : 3;
  const hasBezier = typeof ctx.bezierCurveTo === 'function';
  const motionTime = calm ? 0 : safeT;
  const tilt = resolveStrikeTiltOffset(effect, opts);
  const hasTilt = Math.abs(tilt) > 0.0001;
  if (hasTilt) {
    ctx.save();
  }
  try {
  if (hasTilt) {
    ctx.rotate(isAllyBackLower ? clamp(tilt * 0.14, -0.1, 0.1) : tilt * (backRow ? 0.25 : 0.55));
  }
  const tierHeightCap = isAllyBackLower
    ? isUltimate
      ? 45
      : isHeavyTier
        ? 40
        : 35
    : backRow
      ? 50
      : 88;
  const tierHeightBonus = isAllyBackLower ? (isUltimate ? 6 : isHeavyTier ? 3 : 0) : 0;
  for (let i = 0; i < tongueCount; i++) {
    const norm = (i / (tongueCount - 1)) * 2 - 1;
    const baseX = (isAllyBackLower ? 8 + norm * 12 : norm * 22) * sClamp;
    const baseY = (14 - Math.abs(norm) * 5) * sBaseClamp;
    const h = Math.min(
      tierHeightCap,
      (44 + tierHeightBonus - Math.abs(norm) * 10 + 14 * safeE) * s,
    );
    const halfW =
      ((isAllyBackLower ? 6.8 : 11) - Math.abs(norm) * (isAllyBackLower ? 1.5 : 2.5)) *
      sClamp *
      (1 - motionTime * 0.3);
    const curl =
      Math.sin(seedPhase + i * 1.9 + motionTime * 5.2 * motionMul) *
        (isAllyBackLower ? 4.5 : 12) *
        sCurlClamp +
      norm * (isAllyBackLower ? 2.0 : 6) * sCurlClamp;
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

    // Translucent inner flame core lick (damped non-ivory amber in reducedStimulus for comfortFills &
    // steady/live parity; stroke-only mineral ridge on plain light / resisted / full governor-suppressed flare)
    if (showCoreFill) {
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
      ctx.fillStyle = rs
        ? withAlpha(PALETTE.amberPrimary, Math.min(0.22, safeAlpha * 0.22 * fillMul))
        : withAlpha(WARM_IVORY_GLOW, resolveIvoryAlpha(safeAlpha * 0.46, opts));
      ctx.fill();
    } else if (showMineralRidge) {
      // Subtle non-ivory mineral inner ridge when core flare is suppressed or on plain light/resisted strikes (stroke-only, 0 #FFF6DF)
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
  drawResistedFractureAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
  drawAdvantageBreakthroughAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
}

export function drawWaterStrike(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidStrikeInput(effect, t, e, alpha)
  ) {
    return;
  }
  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const geomT = calm ? 0.45 : safeT;
  const safeAlpha = clamp(alpha, 0, 1);
  const s = effect.scale;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const sBaseClamp = Math.min(backRow ? 0.88 : 1.15, s);
  const resisted = isResistedStrike(effect);
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const suppressFlare = effect.suppressCoreFlare === true || resisted;
  const coreFlareMul = suppressFlare ? SUPPRESSED_CORE_FLARE_FACTOR : 1;
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const groundY = backRow ? 22 : 28;

  // 1. Twin expanding concentric water ripple ellipses at unscaled ground plane
  const rxOuter = Math.min(backRow ? 54 : 80, (32 + 32 * safeE) * s);
  const ryOuter = rxOuter * 0.36;
  const rxInner = Math.min(backRow ? 36 : 54, (18 + 22 * (calm ? 0.45 : easeOutQuad(safeT))) * s);
  const ryInner = rxInner * 0.36;

  const outerRippleLw = Math.max(1.2, 2.6 * Math.min(backRow ? 0.92 : 1.25, s) * (1 - geomT * 0.42));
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
  ctx.lineWidth = Math.max(1, 1.8 * Math.min(backRow ? 0.92 : 1.25, s) * (1 - geomT * 0.4));
  ctx.stroke();

  // 2. Sweeping crescent surging wave-crest wrapping across target (branch-cut-free elevation tilt; damped on back row for [J]/[K] clearance)
  ctx.save();
  try {
  ctx.rotate(
    computeStrikeElevationTilt(effect) -
      0.18 +
      resolveStrikeTiltOffset(effect, opts) * (backRow ? 0.35 : 1),
  );
  const span = Math.min(backRow ? 46 : 74, (40 + 18 * safeE) * s);
  const archH = Math.min(backRow ? 38 : 60, (30 + 12 * safeE) * s);
  const crestThick = (14 + 4 * (1 - geomT)) * sClamp;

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

  const foamAlpha =
    opts.reducedStimulus || suppressFlare
      ? 0
      : resolveIvoryAlpha(safeAlpha * 0.86 * coreFlareMul, opts);
  if (foamAlpha > 0.005) {
    ctx.beginPath();
    ctx.moveTo(-span * 0.86, 5 * sBaseClamp);
    if (hasQuad) {
      ctx.quadraticCurveTo(-span * 0.08, -archH + 3, span * 0.92, -10 * sBaseClamp);
    } else {
      ctx.lineTo(span * 0.92, -10 * sBaseClamp);
    }
    ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, foamAlpha);
    ctx.lineWidth = Math.max(1.2, 2.6 * sClamp * (1 - geomT * 0.38));
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  const counterWaveLw = Math.max(1, 2.0 * sClamp * (1 - geomT * 0.4));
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

  const isUltimate = effect.skillTier === 'ultimate' || effect.isDetonate === true;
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
    const ultFoamAlpha =
      opts.reducedStimulus || suppressFlare
        ? 0
        : resolveIvoryAlpha(safeAlpha * 0.82 * coreFlareMul, opts);
    if (ultFoamAlpha > 0.005) {
      ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, ultFoamAlpha);
      ctx.lineWidth = Math.max(1.1, 2.0 * sClamp * (1 - geomT * 0.35));
      ctx.stroke();
    }
  }

  const dropCount = isUltimate ? 4 : effect.skillTier === 'heavy' ? 3 : 2;
  for (let k = 0; k < dropCount; k++) {
    const cx = backRow
      ? Math.min(34, span * (0.42 + k * 0.14))
      : Math.min(78, span * (0.48 + k * 0.18));
    const cy = Math.max(backRow ? -30 : -72, (-14 - k * 4.5 - 8 * safeE) * sClamp);
    ctx.beginPath();
    ctx.arc(
      cx,
      cy,
      Math.max(1.5, (5.2 - k * 0.85) * sClamp * (1 - geomT * 0.35)),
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
  drawResistedFractureAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
  drawAdvantageBreakthroughAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
}

export function drawWoodStrike(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidStrikeInput(effect, t, e, alpha)
  ) {
    return;
  }
  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const geomT = calm ? 0.45 : safeT;
  const safeAlpha = clamp(alpha, 0, 1);
  const s = effect.scale;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const isAllyBackLower = isAllyBackLowerAnchor(effect, backRow);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const resisted = isResistedStrike(effect);
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const isUltimate = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const isHeavyTier = effect.skillTier === 'heavy';
  const lashCount = effect.isHeavy || isUltimate ? 3 : 2;

  ctx.save();
  try {
  const rawRot = computeStrikeElevationTilt(effect) + resolveStrikeTiltOffset(effect, opts);
  ctx.rotate(
    isAllyBackLower ? clamp(rawRot * 0.2, -0.14, 0.14) : rawRot * (backRow ? 0.35 : 0.8),
  );

  for (let v = 0; v < lashCount; v++) {
    const yShift = isAllyBackLower
      ? ((v - (lashCount - 1) * 0.5) * 10 + 5) * sClamp
      : (v - (lashCount - 1) * 0.5) * 18 * sClamp;
    const span = Math.min(
      isAllyBackLower ? 34 : backRow ? 48 : 76,
      (isAllyBackLower ? 28 + 10 * safeE : 40 + 18 * safeE) * s,
    );
    const waveAmp =
      Math.min(
        isAllyBackLower ? 11 : backRow ? 24 : 34,
        (isAllyBackLower ? 9 + 3 * safeE : 20 + 8 * safeE) * s,
      ) * (v % 2 === 0 ? 1 : -1);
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
    ctx.lineWidth = Math.max(1.5, (effect.isHeavy ? 6.8 : 5.2) * sClamp * (1 - geomT * 0.4));
    ctx.stroke();

    traceWoodVine(ctx, x0, y0, cpx1, cpy1, mx, my, cpx2, cpy2, x2, y2, hasQuad);
    ctx.strokeStyle = withAlpha(
      v % 2 === 0 ? PALETTE.elWood : PALETTE.jadeMid,
      safeAlpha * (rm ? 0.5 * resistStrokeMul : 0.94 * strokeMul),
    );
    ctx.lineWidth = Math.max(1, (effect.isHeavy ? 3.5 : 2.6) * sClamp * (1 - geomT * 0.4));
    ctx.stroke();

    traceWoodVine(ctx, x0, y0, cpx1, cpy1, mx, my, cpx2, cpy2, x2, y2, hasQuad);
    ctx.strokeStyle = withAlpha(PALETTE.jadeBright, safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.72 * strokeMul));
    ctx.lineWidth = Math.max(0.8, 1.3 * sClamp * (1 - geomT * 0.4));
    ctx.stroke();

    const thornsPerLash = effect.isHeavy || isHeavyTier ? 4 : 3;
    for (let k = 0; k < thornsPerLash; k++) {
      const u = (k + 0.5) / thornsPerLash;
      const px = x0 + (x2 - x0) * u;
      const py = yShift + Math.sin(u * Math.PI * 2 + v * 1.4) * waveAmp * 0.45;
      const side = (k + v) % 2 === 0 ? -1 : 1;
      const thornLen = (isAllyBackLower ? 6.5 + 2.0 * safeE : 9 + 3.5 * safeE) * sClamp;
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
  const whorlR = Math.min(
    isAllyBackLower ? 21.5 : backRow ? 36 : 64,
    (isAllyBackLower ? 18 + 8 * safeE : 26 + 18 * safeE) * s,
  );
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
    ctx.arc(
      0,
      0,
      Math.min(
        isAllyBackLower ? 26 : backRow ? 43 : 68,
        whorlR * (isAllyBackLower ? 1.22 : 1.26),
      ),
      spinB,
      spinB + Math.PI * 1.15,
    );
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
  drawResistedFractureAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
  drawAdvantageBreakthroughAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
}

export function drawMetalStrike(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidStrikeInput(effect, t, e, alpha)
  ) {
    return;
  }
  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const rs = opts.reducedStimulus;
  const calm = rm || rs;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const geomT = calm ? 0.45 : safeT;
  const safeAlpha = clamp(alpha, 0, 1);
  const s = effect.scale;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const angle =
    (Number.isFinite(effect.angle) ? effect.angle : 0) + resolveStrikeTiltOffset(effect, opts);
  const resisted = isResistedStrike(effect);
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && rs ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && rs ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const isUltimate = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const bladeLen = Math.min(backRow ? 44 : 68, (48 + 22 * safeE) * s);
  const halfW =
    (6.2 + 2.0 * (1 - (calm ? 0.45 : safeT))) * sClamp * (1 - (calm ? 0.2 : safeT * 0.42));

  // 1. Twin (or triple on ultimate) razor-sharp metallic cross-slash sword beams (pure angular polygons, 0 beziers!)
  const suppressFlare = effect.suppressCoreFlare === true || resisted;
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

    const coreStrokeAlpha =
      rs || suppressFlare ? 0 : resolveIvoryAlpha(safeAlpha * 0.92 * coreFlareMul, opts);
    if (coreStrokeAlpha > 0.005) {
      ctx.beginPath();
      ctx.moveTo(-bladeLen * 0.94, 0);
      ctx.lineTo(bladeLen * 0.94, 0);
      ctx.strokeStyle = withAlpha(WARM_IVORY_GLOW, coreStrokeAlpha);
      ctx.lineWidth = Math.max(1.1, (effect.isHeavy ? 2.8 : 2.0) * (1 - safeT * 0.4));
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

    if (effect.skillTier === 'heavy' || isUltimate) {
      const outerGleamAlpha =
        rs || suppressFlare ? 0 : resolveIvoryAlpha(safeAlpha * 0.56 * coreFlareMul, opts);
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

  // 2. Crisp 4-point specular metallic glint right at the X-intersection
  //    (damped non-ivory elMetal fill in reducedStimulus for comfortFills & steady/live parity;
  //     stroke-only mineral inner cross-edge on plain light / resisted / full governor-suppressed flare)
  const plainLightOrResisted = isPlainLightOrResistedStrike(effect, resisted);
  const showGlintFill = !rm && (rs ? !plainLightOrResisted : !suppressFlare);
  const showInnerCross = !rm && (rs ? plainLightOrResisted : suppressFlare);
  const glintR = Math.min(backRow ? 26 : 36, (16 + 12 * safeE) * s);
  ctx.beginPath();
  traceFourPointStar(ctx, 0, 0, glintR, glintR * 0.16);
  if (showGlintFill) {
    if (rs) {
      if (safeAlpha * 0.82 > 0.005) {
        ctx.fillStyle = withAlpha(PALETTE.elMetal, Math.min(0.22, safeAlpha * 0.22 * fillMul));
        ctx.fill();
      }
    } else {
      const glintFillAlpha = resolveIvoryAlpha(safeAlpha * 0.82, opts);
      if (glintFillAlpha > 0.005) {
        ctx.fillStyle = withAlpha(WARM_IVORY_GLOW, glintFillAlpha);
        ctx.fill();
      }
    }
  }
  ctx.strokeStyle = withAlpha(PALETTE.inkDeep, safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.82 * strokeMul));
  ctx.lineWidth = 3.0;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(PALETTE.elMetal, safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.9 * strokeMul));
  ctx.lineWidth = 1.2;
  ctx.stroke();

  if (showInnerCross) {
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

  // 3. Restrained outward angular graze spark needles (strictly straight lines, 0 curves/arcs/fills, 0 #FFF6DF)
  const isHeavyTier = effect.skillTier === 'heavy' || effect.isHeavy;
  const grazeAngles = isUltimate
    ? METAL_GRAZE_ANGLES_ULT
    : isHeavyTier
      ? METAL_GRAZE_ANGLES_HEAVY
      : METAL_GRAZE_ANGLES_LIGHT;
  const grazeCapR = backRow ? 43.5 : 67.5;
  const grazeTierMul = isUltimate ? 1.0 : isHeavyTier ? 0.91 : 0.82;
  const grazeScale = backRow ? Math.min(1.0, s * 1.32) : Math.min(1.22, s);
  const grazeOuterR = Math.min(
    grazeCapR,
    (backRow ? 43 + 11 * safeE : 58 + 18 * safeE) * grazeScale * grazeTierMul,
  );
  const grazeInnerR = grazeOuterR * (isUltimate ? 0.44 : 0.5);
  const grazeMidR = (grazeInnerR + grazeOuterR) * 0.56;
  const grazeKink = (backRow ? 2.4 : 3.6) * grazeTierMul;
  const grazeLw = Math.max(
    1.05,
    (isUltimate ? 2.0 : isHeavyTier ? 1.65 : 1.35) * sClamp * (1 - geomT * 0.35),
  );
  ctx.beginPath();
  for (let g = 0; g < grazeAngles.length; g++) {
    const gAng = angle + (grazeAngles[g] ?? 0);
    const cosG = Math.cos(gAng);
    const sinG = Math.sin(gAng);
    const sideSign = g % 2 === 0 ? -1 : 1;
    const midX = cosG * grazeMidR - sinG * (grazeKink * sideSign);
    const midY = sinG * grazeMidR + cosG * (grazeKink * sideSign);
    ctx.moveTo(cosG * grazeInnerR, sinG * grazeInnerR);
    ctx.lineTo(midX, midY);
    ctx.lineTo(cosG * grazeOuterR, sinG * grazeOuterR);
  }
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = withAlpha(
    PALETTE.inkDeep,
    safeAlpha * (rm ? 0.34 * resistStrokeMul : 0.82 * strokeMul),
  );
  ctx.lineWidth = grazeLw + 1.8;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(
    PALETTE.textPrimary,
    safeAlpha * (rm ? 0.42 * resistStrokeMul : 0.9 * strokeMul),
  );
  ctx.lineWidth = grazeLw;
  ctx.stroke();

  drawResistedFractureAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
  drawAdvantageBreakthroughAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
}

export function drawEarthStrike(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidStrikeInput(effect, t, e, alpha)
  ) {
    return;
  }
  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const geomT = calm ? 0.45 : safeT;
  const safeAlpha = clamp(alpha, 0, 1);
  const s = effect.scale;
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const sClamp = Math.min(backRow ? 0.9 : 1.2, s);
  const sStrokeClamp = Math.min(backRow ? 0.92 : 1.25, s);
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const resisted = isResistedStrike(effect);
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const fillMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const isUltimate = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const isHeavyTier = effect.skillTier === 'heavy';
  const groundY = backRow ? 22 : 28;

  // 1. Heavy downward seismic slam crush monolith plunging onto target (frozen under reducedMotion || reducedStimulus)
  const slamProgress = calm ? 1 : clamp(safeT / 0.28, 0, 1);
  const slamY = calm ? 0 : -(backRow ? 16 : 24) * sClamp * (1 - easeOutCubic(slamProgress));
  const monoMul = isUltimate ? 1.24 : isHeavyTier ? 1.1 : 1;
  const slamW = Math.min(backRow ? 32 : 44, (24 + 6 * (1 - geomT)) * s * monoMul);
  const slamH = Math.min(backRow ? 38 : 74, (40 + 10 * (1 - geomT)) * s * monoMul);
  const monoLw = Math.max(1.6, (isUltimate ? 3.2 : 2.6) * sStrokeClamp * (1 - geomT * 0.35));
  const tilt = resolveStrikeTiltOffset(effect, opts);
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

    // Crisp sunlit crown, chisel-tip rim & center fault spine (independent pathId)
    ctx.beginPath();
    ctx.moveTo(-slamW * 0.62, groundY - slamH * 0.96 + slamY);
    ctx.lineTo(slamW * 0.62, groundY - slamH * 0.96 + slamY);
    ctx.lineTo(slamW * 0.94, groundY - slamH * 0.42 + slamY);
    ctx.lineTo(0, groundY + slamY * 0.35);
    ctx.moveTo(0, groundY - slamH * 0.88 + slamY);
    ctx.lineTo(0, groundY + slamY * 0.35);
    ctx.strokeStyle = withAlpha(
      PALETTE.amberBright,
      safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.92 * strokeMul),
    );
    ctx.lineWidth = Math.max(
      1.4,
      (isUltimate ? 2.4 : isHeavyTier ? 2.0 : 1.7) * sStrokeClamp * (1 - geomT * 0.3),
    );
    ctx.stroke();

    // Counter-side warm mineral ochre-gold shoulder bevel lifting shadow monolith edge off dark floor
    ctx.beginPath();
    ctx.moveTo(-slamW * 0.94, groundY - slamH * 0.42 + slamY);
    ctx.lineTo(-slamW * 0.62, groundY - slamH * 0.96 + slamY);
    ctx.strokeStyle = withAlpha(
      PALETTE.amberPrimary,
      safeAlpha * (rm ? 0.32 * resistStrokeMul : 0.82 * strokeMul),
    );
    ctx.lineWidth = Math.max(
      1.1,
      (isUltimate ? 1.8 : isHeavyTier ? 1.5 : 1.25) * sStrokeClamp * (1 - geomT * 0.3),
    );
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

  // High-contrast chiseled warm sand-gold crater-lip rim strictly inside shockwave ellipse (0 curves, 0 fills)
  ctx.beginPath();
  for (let v = 0; v < 8; v++) {
    const a = (v / 8) * Math.PI * 2 + seedPhase * 0.25;
    const bevelRad = v % 2 === 0 ? 0.93 : 0.86;
    const cx = Math.cos(a) * rx * bevelRad;
    const cy = groundY + Math.sin(a) * ry * bevelRad;
    if (v === 0) ctx.moveTo(cx, cy);
    else ctx.lineTo(cx, cy);
  }
  ctx.closePath();
  ctx.strokeStyle = withAlpha(
    PALETTE.amberBright,
    safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.92 * strokeMul),
  );
  ctx.lineWidth = Math.max(
    1.25,
    (isUltimate ? 2.2 : isHeavyTier ? 1.75 : 1.45) * sStrokeClamp * (1 - geomT * 0.35),
  );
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
  const crackCount = isUltimate ? 8 : effect.isHeavy || isHeavyTier ? 6 : 5;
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

    // High-contrast warm mineral sand-gold / ochre inner fissure bevel lines across ALL tiers (independent pathId)
    const isPrimaryBevel = isHeavyTier ? i % 3 !== 2 : i % 2 === 0;
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    if (isUltimate && isPrimaryBevel) {
      ctx.lineTo(x3, y3);
    }
    ctx.strokeStyle = withAlpha(
      isPrimaryBevel ? PALETTE.amberBright : PALETTE.amberPrimary,
      safeAlpha *
        (rm
          ? (isPrimaryBevel ? 0.36 : 0.3) * resistStrokeMul
          : (isPrimaryBevel ? (isUltimate ? 0.95 : isHeavyTier ? 0.94 : 0.92) : 0.82) * strokeMul),
    );
    ctx.lineWidth = Math.max(
      1.0,
      (isPrimaryBevel ? (isUltimate ? 1.75 : isHeavyTier ? 1.45 : 1.2) : isUltimate ? 1.3 : 1.05) *
        sStrokeClamp *
        (1 - geomT * 0.32),
    );
    ctx.stroke();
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

      // Crisp warm sand-gold fracture rim along crown, outer bevel & inner chisel seam (independent pathId)
      ctx.beginPath();
      ctx.moveTo(innerCrownX, innerCrownY);
      ctx.lineTo(outerPeakX, outerPeakY);
      ctx.lineTo(outerShoulderX, outerShoulderY);
      ctx.lineTo(outerBaseX, py);
      ctx.moveTo(outerPeakX, outerPeakY);
      ctx.lineTo(px + side * pw * 0.06, py - ph * 0.78);
      ctx.lineTo(px - side * pw * 0.05, py);
      ctx.strokeStyle = withAlpha(
        PALETTE.amberBright,
        safeAlpha * (rm ? 0.38 * resistStrokeMul : 0.92 * strokeMul),
      );
      ctx.lineWidth = Math.max(
        1.3,
        (isUltimate ? 2.0 : isHeavyTier ? 1.7 : 1.45) * (1 - geomT * 0.25),
      );
      ctx.stroke();
    }
  }
  drawResistedFractureAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
  drawAdvantageBreakthroughAccent(ctx, effect, safeT, safeE, safeAlpha, opts);
}

export function drawUltimateSealRing(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  t: number,
  e: number,
  alpha: number,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidStrikeInput(effect, t, e, alpha)
  ) {
    return;
  }
  const safeT = clamp(t, 0, 1);
  const rm = opts.reducedMotion;
  const calm = rm || opts.reducedStimulus;
  const geomT = calm ? 0.45 : safeT;
  const safeE = calm ? 0.45 : clamp(e, 0, 1);
  const safeAlpha = clamp(alpha, 0, 1);
  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const sealR = Math.min(backRow ? 44 : 68, (40 + 30 * safeE) * effect.scale);
  const resisted = isResistedStrike(effect);
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const strokeMul = (!rm && opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const ringAlphaMul = rm ? 0.35 * resistStrokeMul : 0.82 * strokeMul;
  const sealLw = Math.max(1.1, 2.4 * (1 - geomT * 0.45));
  const detLw = Math.max(1, 1.8 * (1 - geomT * 0.45));
  const sealInkAlpha = safeAlpha * (rm ? 0.3 * resistStrokeMul : 0.78 * strokeMul);
  const outerRingColor =
    (resisted || calm || effect.suppressCoreFlare === true) &&
    typeof effect.secondaryColor === 'string' &&
    effect.secondaryColor.trim().toUpperCase() === WARM_IVORY_GLOW
      ? isValidElementId(effect.element)
        ? ELEMENT_COLORS[effect.element]
        : PALETTE.textSecondary
      : effect.secondaryColor;
  if (effect.element === 'metal' || effect.element === 'earth') {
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

    if (effect.isDetonate === true) {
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

    if (effect.isDetonate === true) {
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
  effect: ElementalEffectView,
  opts: ElementalDrawOptions,
): void {
  if (!hasVfxElementDrawContext(ctx) || !effect || typeof effect !== 'object' || !opts || typeof opts !== 'object') {
    return;
  }
  const element = effect.element;
  if (
    !isValidElementId(element) ||
    !isValidTimedEffect(effect) ||
    effect.ageMs < RESIDUE_ONSET_DELAY_MS ||
    effect.ageMs >= effect.durationMs ||
    effect.durationMs <= RESIDUE_ONSET_DELAY_MS
  ) {
    return;
  }
  const activeDurationMs = Math.max(1, effect.durationMs - RESIDUE_ONSET_DELAY_MS);
  const t = clamp((effect.ageMs - RESIDUE_ONSET_DELAY_MS) / activeDurationMs, 0, 1);
  const calm = opts.reducedMotion || opts.reducedStimulus;
  const e = calm ? 0.45 : easeOutCubic(t);
  const geomT = calm ? 0.45 : t;
  // Blooms cleanly after impact clears (>=55ms stagger -> ramps 0..0.42), then fades smoothly
  const alpha =
    t < 0.22
      ? 0.42 * easeOutQuad(t / 0.22)
      : 0.42 * (1 - easeInOutQuad((t - 0.22) / 0.78));
  if (alpha <= 0.01) return;

  const backRow = effect.isBackRow ?? isBackRowX(effect.x);
  const s = Math.min(backRow ? 0.94 : 1.26, effect.scale);
  const angle = Number.isFinite(effect.angle) ? effect.angle : 0;
  const seedPhase = Number.isFinite(effect.seedPhase) ? effect.seedPhase : 0;
  const gy = backRow ? 22 : 28;
  const isHeavyTier = effect.skillTier === 'heavy';
  const isUlt = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const hasBezier = typeof ctx.bezierCurveTo === 'function';
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const resisted = isResistedStrike(effect);
  const resistFillMul = resisted ? RESISTED_FILL_FACTOR : 1;
  const resistStrokeMul = resisted ? RESISTED_STROKE_FACTOR : 1;
  const motionMul = opts.reducedStimulus ? REDUCED_STIMULUS_MOTION_SPEED : 1;
  const fillMul = (opts.reducedStimulus ? REDUCED_STIMULUS_FILL_FACTOR : 1) * resistFillMul;
  const strokeMul = (opts.reducedStimulus ? REDUCED_STIMULUS_STROKE_FACTOR : 1) * resistStrokeMul;
  const suppressFlare = effect.suppressCoreFlare === true;
  const suppressIvory = suppressFlare || resisted;
  const coreFlareMul = suppressIvory ? SUPPRESSED_CORE_FLARE_FACTOR : 1;

  ctx.save();
  try {
  ctx.translate(effect.x, effect.y);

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
    drawAdvantageResidueNotches(ctx, effect, backRow, s, e, geomT, alpha, strokeMul, true, rmAlpha);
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
  drawAdvantageResidueNotches(ctx, effect, backRow, s, e, geomT, alpha, strokeMul, false, 0);
  } finally {
    ctx.restore();
  }
}

// =============================================================================
// AoE Cross-Row Sweeping Wave (全排横扫波)
// =============================================================================

export function drawAoeSweepEffect(
  ctx: CanvasRenderingContext2D,
  effect: ElementalEffectView,
  opts: ElementalDrawOptions,
): void {
  if (
    !hasVfxElementDrawContext(ctx) ||
    !effect ||
    typeof effect !== 'object' ||
    !opts ||
    typeof opts !== 'object' ||
    !isValidTimedEffect(effect)
  ) {
    return;
  }

  const t = clamp(effect.ageMs / effect.durationMs, 0, 1);
  const rm = opts.reducedMotion;
  const rs = opts.reducedStimulus;
  const calm = rm || rs;

  // Calm modes use a shorter, restrained static/fading silhouette (capped opacity <= 0.38, zero bright flare)
  if (calm && t >= 0.75) {
    return;
  }

  const s = Math.min(1.25, effect.scale);
  const safeAngle = Number.isFinite(effect.angle) ? effect.angle : 0;
  let startX = effect.x;
  let startY = effect.y;
  let endX: number;
  let endY: number;

  const hasExplicitSpan =
    effect.spanX !== undefined &&
    effect.spanY !== undefined &&
    Number.isFinite(effect.spanX) &&
    Number.isFinite(effect.spanY) &&
    Math.hypot(effect.spanX - effect.x, effect.spanY - effect.y) >= 8;

  if (hasExplicitSpan) {
    endX = effect.spanX!;
    endY = effect.spanY!;
  } else {
    let dirX = Math.cos(safeAngle);
    let dirY = Math.sin(safeAngle);
    if (Number.isFinite(effect.sourceX) && Number.isFinite(effect.sourceY)) {
      const sdx = effect.x - effect.sourceX;
      const sdy = effect.y - effect.sourceY;
      const sDist = Math.hypot(sdx, sdy);
      if (sDist >= 4) {
        dirX = sdx / sDist;
        dirY = sdy / sDist;
      }
    }
    const halfFallback = Math.min(80, 66 * s);
    startX = effect.x - dirX * halfFallback;
    startY = effect.y - dirY * halfFallback;
    endX = effect.x + dirX * halfFallback;
    endY = effect.y + dirY * halfFallback;
  }

  const spanDx = endX - startX;
  const spanDy = endY - startY;
  const spanLen = Math.hypot(spanDx, spanDy);
  if (!Number.isFinite(spanLen) || spanLen < 4) {
    return;
  }

  const sweepAngle = Math.atan2(spanDy, spanDx);
  const upY = spanDx < 0 ? 1 : -1;
  const element: ElementId | null = isValidElementId(effect.element) ? effect.element : null;
  const elemColor = element !== null ? ELEMENT_COLORS[element] : effect.color;
  const isHeavyTier = effect.skillTier === 'heavy' || effect.isHeavy;
  const isUlt = effect.skillTier === 'ultimate' || effect.isDetonate === true;
  const hasBezier = typeof ctx.bezierCurveTo === 'function';
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const suppressFlare = effect.suppressCoreFlare === true || isResistedStrike(effect);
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
      const calmFallbackColor =
        typeof elemColor === 'string' && elemColor.trim().toUpperCase() === WARM_IVORY_GLOW
          ? PALETTE.amberPrimary
          : elemColor;
      ctx.strokeStyle = withAlpha(calmFallbackColor, calmAlpha);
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
      const fallbackColor =
        suppressFlare &&
        typeof elemColor === 'string' &&
        elemColor.trim().toUpperCase() === WARM_IVORY_GLOW
          ? PALETTE.amberPrimary
          : elemColor;
      ctx.strokeStyle = withAlpha(fallbackColor, alpha * 0.92);
      ctx.lineWidth = Math.max(1.2, 3.0 * (1 - t * 0.35));
      ctx.stroke();
      break;
    }
  }
  } finally {
    ctx.restore();
  }
}
