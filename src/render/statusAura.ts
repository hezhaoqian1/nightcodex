/**
 * Procedural on-creature combat status aura renderer for Nightcodex (夜谱 · 表现组).
 *
 * Design & engineering redlines:
 * - 100% procedural Canvas2D geometry — zero external assets, zero gameplay logic.
 * - Strictly locked PALETTE.* tokens only (zero pure white or pure black, 100% Tier-1
 *   PALETTE_ALPHA_TABLES hits with zero LRU churn).
 * - Colorblind-safe multi-channel encoding (`docs/ART.md` §3): every status combines
 *   a distinct geometric silhouette, spatial anchor zone, orientation/pattern, and hue.
 * - Zero per-frame allocations (reused module-level dash & trig tables, no closures).
 * - Fully guarded against NaN/Infinity/non-positive dimensions and minimal Canvas2D mocks
 *   missing `ellipse`, `setLineDash`, or `quadraticCurveTo`.
 * - `reducedMotion: true` or `reducedStimulus: true` renders 100% static, deterministic,
 *   fully readable indicators independent of `animTimeSec`.
 */

import { PALETTE, withAlpha } from './palette';
import type { StatusEffectView, UnitClanTelemetryView } from '../ui/viewModel';

export type StatusAuraLayer = 'all' | 'underlay' | 'overlay';

export interface UnitStatusAuraInput {
  readonly x: number; // creature center X (pos.x + vfxOffsetX)
  readonly y: number; // creature center Y (pos.y + vfxOffsetY)
  readonly plinthX: number; // pedestal center X (pos.x)
  readonly plinthY: number; // pedestal center Y (pos.y + size * 0.37)
  readonly size: number; // sprite size (typically 128 front, 86 back)
  readonly isFront: boolean;
  readonly shield: number;
  readonly hp?: number; // current HP (omitted/undefined treated as healthy)
  readonly maxHp: number;
  readonly weakness: number;
  readonly statuses?: readonly StatusEffectView[];
  readonly clanTelemetry?: UnitClanTelemetryView;
  readonly animTimeSec: number;
  readonly reducedMotion: boolean;
  readonly reducedStimulus?: boolean;
  readonly layer?: StatusAuraLayer;
}

export const LOW_HP_CRISIS_THRESHOLD = 0.3;

const TWO_PI = Math.PI * 2;
const ECHO_BASE_RADIUS_RATIO = 1.06;

// Module-level frozen dash tables — reused across frames with zero GC churn.
const DASH_EMPTY: readonly number[] = Object.freeze([]);
const DASH_SHIELD_FACET: readonly number[] = Object.freeze([7, 5]);
const DASH_CORRODE_RING: readonly number[] = Object.freeze([7, 5]);
const DASH_SEAL_SLOW: readonly number[] = Object.freeze([5, 4]);
const DASH_WEAKNESS_CROWN: readonly number[] = Object.freeze([6, 4]);
const DASH_LOW_HP_CRISIS: readonly number[] = Object.freeze([8, 5]);

// Fixed pre-quantized PALETTE styles (zero per-frame withAlpha churn across animated frames).
const CRISIS_INK_BACKING_STYLE = withAlpha(PALETTE.inkDeep, 0.78);
const CRISIS_RING_CORAL_STYLE = withAlpha(PALETTE.dangerCoral, 0.88);
const CRISIS_RING_CORAL_DENSE_STYLE = withAlpha(PALETTE.dangerCoral, 0.80);
const CRISIS_CHEVRON_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.88);
const CRISIS_CHEVRON_INK_CALM_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.76);
const CRISIS_CHEVRON_CORAL_STYLE = withAlpha(PALETTE.dangerCoral, 0.92);
// R69-B9K ([R165-1]): Raise calm-dense crisis chevron 0.78 -> 0.80 (<=0.80 dense cap, min13=3.07:1 over #222E4A)
const CRISIS_CHEVRON_CORAL_CALM_DENSE_STYLE = withAlpha(PALETTE.dangerCoral, 0.8);

const CORRODE_PLINTH_ARC_STYLE = withAlpha(PALETTE.clanCorrode, 0.78);
const SEAL_SHACKLE_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.55);

const ECHO_INK_HALO_STYLE = withAlpha(PALETTE.inkDeep, 0.52);
const ECHO_INNER_SHIMMER_STYLE = withAlpha(PALETTE.jadeBright, 0.56);
const ECHO_NODE_FILL_STYLE = withAlpha(PALETTE.jadeBright, 0.95);
const ECHO_NODE_FILL_CALM_DENSE_STYLE = withAlpha(PALETTE.jadeBright, 0.8);
const ECHO_NODE_STROKE_STYLE = withAlpha(PALETTE.inkDeep, 0.88);
const ECHO_NODE_STROKE_CALM_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.76);
// R69-B9E ([R159-4][P1]): Lift 3rd Echo ring alpha 0.52 -> 0.64 (and calm-dense >= 0.60) so all 3 resonance rings clear >= 3.0:1 WCAG SC 1.4.11 across all 13 vision models on #192238/#1C2438/#1F2B44/#222E4A
const ECHO_RING_STYLES: readonly string[] = Object.freeze([
  withAlpha(PALETTE.clanEcho, 0.84),
  withAlpha(PALETTE.jadeBright, 0.68),
  withAlpha(PALETTE.clanEcho, 0.64),
]);
const ECHO_RING_CALM_DENSE_STYLES: readonly string[] = Object.freeze([
  withAlpha(PALETTE.clanEcho, 0.76),
  withAlpha(PALETTE.jadeBright, 0.64),
  withAlpha(PALETTE.clanEcho, 0.6),
]);

const SHIELD_VERTEX_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.78);
const SHIELD_FILL_ALPHA_MIN_Q = 116;
const SHIELD_FILL_STYLES: readonly string[] = (() => {
  const styles: string[] = [];
  for (let q = SHIELD_FILL_ALPHA_MIN_Q; q <= 180; q += 1) {
    styles.push(withAlpha(PALETTE.elWater, q / 1000));
  }
  return Object.freeze(styles);
})();

const CORRODE_MIASMA_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.58);
const CORRODE_MIASMA_MAIN_STYLE = withAlpha(PALETTE.clanCorrode, 0.78);
const CORRODE_DROP_STROKE_95_STYLE = withAlpha(PALETTE.inkDeep, 0.95);
const CORRODE_DROP_SPEC_95_STYLE = withAlpha(PALETTE.jadeBright, 0.95);
// R69-B9K ([R165-1]): Use locked PALETTE.textPrimary@0.55 so calm corrode teardrops clear >=3.74:1 across all 13 vision models over #222E4A while honoring <=0.55 cap
const CORRODE_DROP_CALM_FILL_STYLE = withAlpha(PALETTE.textPrimary, 0.55);
const CORRODE_DROP_CALM_STROKE_STYLE = withAlpha(PALETTE.inkDeep, 0.92);
const CORRODE_DROP_CALM_SPEC_STYLE = withAlpha(PALETTE.jadeBright, 0.56);
const CORRODE_BUBBLE_GLINT_85_STYLE = withAlpha(PALETTE.jadeBright, 0.85);
const CORRODE_BUBBLE_CALM_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.9);
// R69-B9K ([R164-2] + fx-r24): Single batched parchment under-rim (0.50) beneath verdigris PALETTE.clanCorrode@0.55
// preserves true corrode hue, <=0.55 calm cap, fx-r24 calmTrim paint reduction, and Normal=4.94:1 / 13-model min=3.72:1 over #222E4A
const CORRODE_BUBBLE_CALM_UNDER_RIM_STYLE = withAlpha(PALETTE.textPrimary, 0.5);
const CORRODE_BUBBLE_CALM_STROKE_STYLE = withAlpha(PALETTE.clanCorrode, 0.55);
const CORRODE_BUBBLE_CALM_GLINT_STYLE = withAlpha(PALETTE.jadeBright, 0.56);
// Reusable 0-alloc stride-3 [bx, by, br] scratch for <= 3 calm corrode bubbles
const CALM_BUBBLE_SCRATCH = new Float64Array(9);

const FLAME_OUTER_FILL_STYLE = withAlpha(PALETTE.elFire, 0.92);
// R69-B9K ([R165-1]): Use locked PALETTE.textPrimary at <=0.58/<=0.55 calm alphas so all calm ember flames & cinders clear >=3.74:1..3.98:1 across all 13 vision models (incl. Vienot-T) over #222E4A
const FLAME_OUTER_FILL_CALM_STYLE = withAlpha(PALETTE.textPrimary, 0.58);
const FLAME_OUTER_STROKE_STYLE = withAlpha(PALETTE.inkDeep, 0.92);
const FLAME_OUTER_STROKE_CALM_STYLE = withAlpha(PALETTE.inkDeep, 0.95);
const FLAME_INNER_FILL_STYLE = withAlpha(PALETTE.amberBright, 0.95);
const FLAME_INNER_FILL_CALM_STYLE = withAlpha(PALETTE.textPrimary, 0.58);

const EMBER_CINDER_STROKE_78_STYLE = withAlpha(PALETTE.inkDeep, 0.78);
const EMBER_CINDER_CALM_AMBER_STYLE = withAlpha(PALETTE.textPrimary, 0.55);
const EMBER_CINDER_CALM_CLAN_STYLE = withAlpha(PALETTE.textPrimary, 0.55);
const EMBER_CINDER_CALM_STROKE_STYLE = withAlpha(PALETTE.inkDeep, 0.95);

const SEAL_TABLET_AMBER_CALM_DENSE_STYLE = withAlpha(PALETTE.amberBright, 0.8);
// R69-B9K ([R165-1]): Use locked PALETTE.amberBright@0.80 so calm-dense seal tablets clear min13=4.04:1 over #222E4A
const SEAL_TABLET_CLAN_CALM_DENSE_STYLE = withAlpha(PALETTE.amberBright, 0.8);
const SEAL_TABLET_INK_CALM_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.8);

const CHARGE_LOCK_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.92);
const CHARGE_LOCK_INK_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.68);
const CHARGE_LOCK_CORAL_STYLE = withAlpha(PALETTE.dangerCoral, 0.9);
// R69-B9J ([R164-2]): Use locked PALETTE.amberBright at 0.78 alpha so Normal=5.46:1 & 13-model min=3.70:1 over #222E4A while honoring fx-status-aura isLockedPaletteColor & <=0.78 dense cap
const CHARGE_LOCK_CORAL_DENSE_STYLE = withAlpha(PALETTE.amberBright, 0.78);
const CHARGE_LOCK_CORE_STYLE = withAlpha(PALETTE.amberPrimary, 0.92);
const CHARGE_LOCK_CORE_DENSE_STYLE = withAlpha(PALETTE.amberPrimary, 0.7);
const CHARGE_LOCK_CLASP_INK_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.74);
// R69-B9J ([R164-2]): Align dense clasp stroke to locked PALETTE.amberBright@0.78 (13-model min>=3.68:1 over #222E4A & <=0.78 dense cap)
const CHARGE_LOCK_CLASP_CORAL_DENSE_STYLE = withAlpha(PALETTE.amberBright, 0.78);
// R69-B9K ([R165-1]): Use locked PALETTE.amberBright@0.82 so dense rivets clear min13=3.97:1 over clasp inkDeep@0.74
const CHARGE_LOCK_RIVET_DENSE_STYLE = withAlpha(PALETTE.amberBright, 0.82);
const CHARGE_LOCK_CLASP_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.94);
const CHARGE_LOCK_MID_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.95);

const VULN_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.92);
const VULN_INK_CALM_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.78);
const VULN_CORAL_STYLE = withAlpha(PALETTE.dangerCoral, 0.96);
const VULN_ECHO_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.85);
const VULN_ECHO_CORAL_HIGH_STYLE = withAlpha(PALETTE.dangerCoral, 0.92);
// R69-B9J ([R164-2]): Raise low-stack vulnerable echo stroke 0.72 -> 0.82 so 13-model min=3.16:1 over #222E4A
const VULN_ECHO_CORAL_LOW_STYLE = withAlpha(PALETTE.dangerCoral, 0.82);

const WEAKNESS_HALO_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.88);
const WEAKNESS_HALO_INK_CALM_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.74);
const WEAKNESS_CHEV_INK_STYLE = withAlpha(PALETTE.inkDeep, 0.95);
const WEAKNESS_CHEV_INK_CALM_DENSE_STYLE = withAlpha(PALETTE.inkDeep, 0.78);
const WEAKNESS_CHEV_FILL_CALM_DENSE_STYLE = withAlpha(PALETTE.weaknessViolet, 0.82);
const WEAKNESS_CROWN_STYLES: readonly string[] = Object.freeze([
  withAlpha(PALETTE.weaknessViolet, 0.78 + 0.2 * 0.2),
  withAlpha(PALETTE.weaknessViolet, 0.78 + 0.4 * 0.2),
  withAlpha(PALETTE.weaknessViolet, 0.78 + 0.6 * 0.2),
  withAlpha(PALETTE.weaknessViolet, 0.78 + 0.8 * 0.2),
  withAlpha(PALETTE.weaknessViolet, 0.78 + 1.0 * 0.2),
]);
const WEAKNESS_CROWN_CALM_DENSE_STYLES: readonly string[] = Object.freeze([
  withAlpha(PALETTE.weaknessViolet, 0.68 + 0.2 * 0.12),
  withAlpha(PALETTE.weaknessViolet, 0.68 + 0.4 * 0.12),
  withAlpha(PALETTE.weaknessViolet, 0.68 + 0.6 * 0.12),
  withAlpha(PALETTE.weaknessViolet, 0.68 + 0.8 * 0.12),
  withAlpha(PALETTE.weaknessViolet, 0.68 + 1.0 * 0.12),
]);
const WEAKNESS_INNER_DASH_STYLES: readonly string[] = Object.freeze([
  withAlpha(PALETTE.weaknessViolet, 0.62 + 0.2 * 0.22),
  withAlpha(PALETTE.weaknessViolet, 0.62 + 0.4 * 0.22),
  withAlpha(PALETTE.weaknessViolet, 0.62 + 0.6 * 0.22),
  withAlpha(PALETTE.weaknessViolet, 0.62 + 0.8 * 0.22),
  withAlpha(PALETTE.weaknessViolet, 0.62 + 1.0 * 0.22),
]);
const WEAKNESS_CHEV_FILL_STYLES: readonly string[] = Object.freeze([
  withAlpha(PALETTE.weaknessViolet, 0.92 + 0.2 * 0.08),
  withAlpha(PALETTE.weaknessViolet, 0.92 + 0.4 * 0.08),
  withAlpha(PALETTE.weaknessViolet, 0.92 + 0.6 * 0.08),
  withAlpha(PALETTE.weaknessViolet, 0.92 + 0.8 * 0.08),
  withAlpha(PALETTE.weaknessViolet, 0.92 + 1.0 * 0.08),
]);

// Precomputed unit vectors for a flat-top regular hexagon (0°, 60°, 120°, 180°, 240°, 300°).
// Flat-top geometry contrasts cleanly against circular arcs and diamond target reticles,
// while exposing natural top-left (3->4) and bottom-right (0->1) crystal bevel facets.
const HEX_COS: readonly number[] = [1, 0.5, -0.5, -1, -0.5, 0.5];
const HEX_SIN: readonly number[] = [
  0,
  0.8660254037844386,
  0.8660254037844386,
  0,
  -0.8660254037844386,
  -0.8660254037844386,
];

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) {
    return v > hi ? hi : lo;
  }
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function safeRadius(v: number, minR = 0.5): number {
  return Number.isFinite(v) && v > minR ? v : minR;
}

function safeNonNeg(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

function stackCount(stacks: number, maxCount: number): number {
  if (!Number.isFinite(stacks) || stacks <= 0) {
    return 0;
  }
  const n = stacks < 1 ? 1 : Math.floor(stacks);
  return n > maxCount ? maxCount : n;
}

function wrap01(v: number): number {
  if (!Number.isFinite(v)) {
    return 0;
  }
  const m = v - Math.floor(v);
  return m >= 1 || m < 0 ? 0 : m;
}

function safeSetLineDash(ctx: CanvasRenderingContext2D, segments: readonly number[]): void {
  if (typeof ctx.setLineDash === 'function') {
    try {
      ctx.setLineDash(segments as number[]);
    } catch {
      // Degrade cleanly on restricted/mock Canvas2D contexts without leaking ctx.save().
    }
  }
}

function readSafeGlobalAlpha(ctx: CanvasRenderingContext2D): number | null {
  try {
    const raw = ctx.globalAlpha;
    if (typeof raw !== 'number') {
      return null;
    }
    return Number.isFinite(raw) ? clamp(raw, 0, 1) : 1;
  } catch {
    return null;
  }
}

function writeSafeGlobalAlpha(ctx: CanvasRenderingContext2D, alpha: number): void {
  try {
    ctx.globalAlpha = clamp(alpha, 0, 1);
  } catch {
    // Degrade cleanly on restricted/read-only Canvas2D mocks whose globalAlpha setter throws.
  }
}

function safeQuadTo(
  ctx: CanvasRenderingContext2D,
  cpx: number,
  cpy: number,
  x: number,
  y: number,
): void {
  if (typeof ctx.quadraticCurveTo === 'function') {
    ctx.quadraticCurveTo(cpx, cpy, x, y);
  } else {
    ctx.lineTo(cpx, cpy);
    ctx.lineTo(x, y);
  }
}

function traceEllipseArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
): void {
  const safeRx = safeRadius(rx);
  const safeRy = safeRadius(ry);
  ctx.beginPath();
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, safeRx, safeRy, 0, startAngle, endAngle);
    return;
  }
  const steps = 18;
  const span = endAngle - startAngle;
  const isClosed = Math.abs(span) >= TWO_PI - 1e-4;
  const count = isClosed ? steps : steps + 1;
  for (let i = 0; i < count; i += 1) {
    const angle = startAngle + (span * i) / steps;
    const px = cx + Math.cos(angle) * safeRx;
    const py = cy + Math.sin(angle) * safeRy;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  if (isClosed) {
    ctx.closePath();
  }
}

function addDiamondSubpath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
}

function traceDiamond(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
): void {
  ctx.beginPath();
  addDiamondSubpath(ctx, cx, cy, halfW, halfH);
}

function traceHexagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
): void {
  const safeR = safeRadius(radius);
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const vx = cx + (HEX_COS[i] ?? 0) * safeR;
    const vy = cy + (HEX_SIN[i] ?? 0) * safeR;
    if (i === 0) {
      ctx.moveTo(vx, vy);
    } else {
      ctx.lineTo(vx, vy);
    }
  }
  ctx.closePath();
}

function traceChamferSquare(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  halfSize: number,
  chamfer: number,
): void {
  const hs = safeRadius(halfSize);
  const c = clamp(chamfer, 0, hs * 0.48);
  ctx.beginPath();
  ctx.moveTo(cx - hs + c, cy - hs);
  ctx.lineTo(cx + hs - c, cy - hs);
  ctx.lineTo(cx + hs, cy - hs + c);
  ctx.lineTo(cx + hs, cy + hs - c);
  ctx.lineTo(cx + hs - c, cy + hs);
  ctx.lineTo(cx - hs + c, cy + hs);
  ctx.lineTo(cx - hs, cy + hs - c);
  ctx.lineTo(cx - hs, cy - hs + c);
  ctx.closePath();
}

function traceTeardrop(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
): void {
  const r = safeRadius(radius);
  const topY = cy - r * 1.5;
  const botY = cy + r * 1.05;
  const midY = cy + r * 0.25;
  ctx.beginPath();
  ctx.moveTo(cx, topY);
  safeQuadTo(ctx, cx + r * 1.05, cy - r * 0.25, cx + r * 0.92, midY);
  safeQuadTo(ctx, cx + r * 0.8, botY, cx, botY);
  safeQuadTo(ctx, cx - r * 0.8, botY, cx - r * 0.92, midY);
  safeQuadTo(ctx, cx - r * 1.05, cy - r * 0.25, cx, topY);
  ctx.closePath();
}

/**
 * Pure threshold predicate for the Low-HP Crisis Aura (`0 < hp / maxHp <= 0.30`).
 * Missing/undefined, zero/negative, or non-finite values safely resolve to `false`.
 */
export function isLowHpCrisis(
  hp: number | undefined,
  maxHp: number | undefined,
): boolean {
  return (
    typeof hp === 'number' &&
    Number.isFinite(hp) &&
    hp > 0 &&
    typeof maxHp === 'number' &&
    Number.isFinite(maxHp) &&
    maxHp > 0 &&
    hp / maxHp <= LOW_HP_CRISIS_THRESHOLD
  );
}

const MAX_STATUS_AURA_ENTRIES = 32;

function isSafeAuraRecord(val: unknown): val is Record<string, unknown> {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return !Array.isArray(val);
  } catch {
    return false;
  }
}

function isSafeAuraArray(val: unknown): val is readonly unknown[] {
  if (val == null || typeof val !== 'object') {
    return false;
  }
  try {
    return Array.isArray(val);
  } catch {
    return false;
  }
}

function safeAuraBoundedLength(arr: readonly unknown[], cap: number): number {
  try {
    const len = arr.length;
    if (typeof len !== 'number' || !Number.isFinite(len) || len <= 0) {
      return 0;
    }
    return len > cap ? cap : Math.floor(len);
  } catch {
    return 0;
  }
}

function safeAuraHasIndex(arr: readonly unknown[], idx: number): boolean {
  try {
    return Object.prototype.hasOwnProperty.call(arr, idx);
  } catch {
    return false;
  }
}

function safeAuraProp<T>(obj: unknown, key: string, fallback: T): T {
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return fallback;
  }
}

/**
 * O(1) fast-path check allowing callers (e.g. ExploreScene) to skip units
 * that have zero active on-creature status visuals.
 */
export function hasVisibleStatusAura(
  input: Pick<UnitStatusAuraInput, 'shield' | 'weakness' | 'statuses' | 'clanTelemetry' | 'hp'> &
    Partial<Pick<UnitStatusAuraInput, 'maxHp'>>,
): boolean {
  if (!isSafeAuraRecord(input)) {
    return false;
  }
  if (
    safeNonNeg(safeAuraProp<number | undefined>(input, 'shield', 0)) > 0 ||
    safeNonNeg(safeAuraProp<number | undefined>(input, 'weakness', 0)) > 0 ||
    isLowHpCrisis(
      safeAuraProp<number | undefined>(input, 'hp', undefined),
      safeAuraProp<number | undefined>(input, 'maxHp', undefined),
    )
  ) {
    return true;
  }
  const t = safeAuraProp<unknown>(input, 'clanTelemetry', null);
  if (isSafeAuraRecord(t)) {
    if (
      safeNonNeg(safeAuraProp<number | undefined>(t, 'corrodeStacks', 0)) > 0 ||
      safeNonNeg(safeAuraProp<number | undefined>(t, 'sealStacks', 0)) > 0 ||
      safeNonNeg(safeAuraProp<number | undefined>(t, 'sealSlow', 0)) > 0 ||
      safeNonNeg(safeAuraProp<number | undefined>(t, 'echoStacks', 0)) > 0 ||
      safeNonNeg(safeAuraProp<number | undefined>(t, 'pendingEcho', 0)) > 0 ||
      safeNonNeg(safeAuraProp<number | undefined>(t, 'emberStacks', 0)) > 0 ||
      safeNonNeg(safeAuraProp<number | undefined>(t, 'emberBonusPct', 0)) > 0
    ) {
      return true;
    }
  }
  const statuses = safeAuraProp<unknown>(input, 'statuses', null);
  if (isSafeAuraArray(statuses)) {
    const limit = safeAuraBoundedLength(statuses, MAX_STATUS_AURA_ENTRIES);
    for (let i = 0; i < limit; i += 1) {
      if (!safeAuraHasIndex(statuses, i)) {
        continue;
      }
      const st = safeAuraProp<unknown>(statuses, String(i), null);
      if (!isSafeAuraRecord(st) || safeNonNeg(safeAuraProp<number | undefined>(st, 'stacks', 0)) <= 0) {
        continue;
      }
      const id = safeAuraProp<unknown>(st, 'id', '');
      if (
        id === 'corrode' ||
        id === 'ember' ||
        id === 'seal' ||
        id === 'echo' ||
        id === 'pending_echo' ||
        id === 'weakness' ||
        id === 'vulnerable' ||
        id === 'charge_lock'
      ) {
        return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Layer 1 (Ground / Plinth): Ember Hearth Halo, Corrode Erosion Arc, Seal Slow Shackle
// ---------------------------------------------------------------------------

function drawEmberPlinthHalo(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const pulse = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 4.4);
  const ryScale = isFront ? 1 : 0.72;
  const baseAlpha = readSafeGlobalAlpha(ctx);

  try {
    // Outer warm brazier glow (constant PALETTE.clanEmber + globalAlpha — zero per-frame withAlpha churn)
    ctx.fillStyle = PALETTE.clanEmber;
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * (0.15 + 0.09 * pulse));
    }
    traceEllipseArc(ctx, plinthX, plinthY, size * 0.5, size * 0.17 * ryScale, 0, TWO_PI);
    ctx.fill();

    // Inner hearth core glow (omitted in 3+ multi-status stacks to keep plinth crisp)
    if (!dense) {
      ctx.fillStyle = PALETTE.elFire;
      if (baseAlpha !== null) {
        writeSafeGlobalAlpha(ctx, baseAlpha * (0.14 + 0.08 * pulse));
      }
      traceEllipseArc(ctx, plinthX, plinthY, size * 0.34, size * 0.11 * ryScale, 0, TWO_PI);
      ctx.fill();
    }

    // Warm front ember rim accent (R69-B9D Audit R158-#7 + R69-B9L Audit R166-2/R2-4:
    // PALETTE.amberPrimary@(0.74..0.80) first (preserving r69-b7t/r69-b9d contract) topped by
    // PALETTE.amberBright@(0.74..0.80) clears >= 3.62:1 across all 13 vision models over own clanEmber@0.15..0.24 glow & >= 4.60:1 over #222E4A)
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * (0.74 + 0.06 * pulse));
    }
    ctx.lineWidth = Math.max(1.5, (isFront ? 1.8 : 1.5) * sizeFactor);
    const rimRx = size * (isFront ? 0.46 : 0.44);
    const rimRy = size * (isFront ? 0.15 : 0.135) * ryScale;
    ctx.strokeStyle = PALETTE.amberPrimary;
    traceEllipseArc(ctx, plinthX, plinthY, rimRx, rimRy, 0.18, Math.PI - 0.18);
    ctx.stroke();
    ctx.strokeStyle = PALETTE.amberBright;
    traceEllipseArc(ctx, plinthX, plinthY, rimRx, rimRy, 0.18, Math.PI - 0.18);
    ctx.stroke();
  } finally {
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }
}

function drawCorrodePlinthArc(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
): void {
  // Both rows tuck radially inside emberRim (front 0.46/0.15, back 0.46/0.108) so all 4
  // simultaneous plinth rings (corrode, emberRim, lowHpCrisis, sealSlowShackle) keep positive ink clearance.
  const rx = size * (isFront ? 0.38 : 0.34);
  const ry = size * (isFront ? 0.105 : 0.052);
  ctx.lineCap = 'round';
  ctx.strokeStyle = CORRODE_PLINTH_ARC_STYLE;
  ctx.lineWidth = Math.max(0.7, (isFront ? 2.2 : 1.5) * sizeFactor);
  safeSetLineDash(ctx, DASH_CORRODE_RING);
  try {
    traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0.22, Math.PI * 1.18);
    ctx.stroke();
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
  }
}

function drawSealSlowShackle(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
  animTime: number,
  calmMotion: boolean,
): void {
  const pulse = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 3.8);
  // Outer shackle ring clears lowHpCrisis (front 0.54/0.18, back 0.52/0.125) with positive ink clearance
  // while keeping back-row bottomEdge <= 379.5 (clears drawBackFoeMiniPlate pillY=384 by >= 4.5px).
  const rx = size * (isFront ? 0.60 : 0.62);
  const ry = size * (isFront ? 0.215 : 0.146);

  // Dark ink backing for crisp contrast over any stage floor
  ctx.strokeStyle = SEAL_SHACKLE_INK_STYLE;
  ctx.lineWidth = Math.max(1.2, (isFront ? 3.4 : 1.9) * sizeFactor);
  traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0, TWO_PI);
  ctx.stroke();

  // Pulsing dashed amber shackle ring (constant PALETTE.amberBright + globalAlpha)
  const baseAlpha = readSafeGlobalAlpha(ctx);
  try {
    ctx.strokeStyle = PALETTE.amberBright;
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * (0.68 + 0.28 * pulse));
    }
    ctx.lineWidth = Math.max(0.8, (isFront ? 2.0 : 1.25) * sizeFactor);
    safeSetLineDash(ctx, DASH_SEAL_SLOW);
    traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0, TWO_PI);
    ctx.stroke();
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }
}

function drawLowHpCrisisUnderlay(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  // Tight vertical footprint around plinthY so back-row rings stay strictly clear of mini-nameplates (<= 379.5)
  // and maintain positive ink clearance from emberRim (inner), corrode (>= 6.0px), and sealSlowShackle (outer).
  const rx = size * (isFront ? 0.54 : 0.52);
  const ry = size * (isFront ? 0.18 : 0.125);
  const inkW = Math.max(1.2, (isFront ? 3.8 : 1.9) * sizeFactor);
  const coralW = Math.max(0.8, (isFront ? 2.1 : 1.25) * sizeFactor);

  // Two opposing broken plinth flank arcs with front/rear fracture gaps
  const rightStart = -Math.PI * 0.34;
  const rightEnd = Math.PI * 0.38;
  const leftStart = Math.PI * 0.62;
  const leftEnd = Math.PI * 1.34;

  const prevGlobalAlpha = readSafeGlobalAlpha(ctx);
  if (!calmMotion && prevGlobalAlpha !== null) {
    // Gentle low-frequency breath (~0.35 Hz, zero flashing, zero animated withAlpha floats);
    // R69-B9K ([R165-1]): Hold dense floor at 1.0 (0.80 <= 0.80, min13=3.06:1) & non-dense floor at 0.90 (0.88*0.90=0.792, min13=3.04:1) across all 13 vision models incl. Vienot-T
    const breathFloor = dense ? 1.0 : 0.9;
    const breathAlpha = breathFloor + (1 - breathFloor) * (0.5 + 0.5 * Math.sin(animTime * 2.2));
    writeSafeGlobalAlpha(ctx, prevGlobalAlpha * breathAlpha);
  }
  try {
    ctx.lineCap = 'round';
    safeSetLineDash(ctx, DASH_LOW_HP_CRISIS);

    // Dark ink contrast backing
    ctx.strokeStyle = CRISIS_INK_BACKING_STYLE;
    ctx.lineWidth = inkW;
    traceEllipseArc(ctx, plinthX, plinthY, rx, ry, rightStart, rightEnd);
    ctx.stroke();
    traceEllipseArc(ctx, plinthX, plinthY, rx, ry, leftStart, leftEnd);
    ctx.stroke();

    // Broken dangerCoral crisis ring
    ctx.strokeStyle = dense ? CRISIS_RING_CORAL_DENSE_STYLE : CRISIS_RING_CORAL_STYLE;
    ctx.lineWidth = coralW;
    traceEllipseArc(ctx, plinthX, plinthY, rx, ry, rightStart, rightEnd);
    ctx.stroke();
    traceEllipseArc(ctx, plinthX, plinthY, rx, ry, leftStart, leftEnd);
    ctx.stroke();
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    if (!calmMotion && prevGlobalAlpha !== null) {
      writeSafeGlobalAlpha(ctx, prevGlobalAlpha);
    }
  }
}

function drawLowHpCrisisOverlay(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const calmDense = calmMotion && dense;
  const breath = calmMotion ? 0 : Math.sin(animTime * 2.2);
  const drift = calmMotion ? 0 : breath * (r * 0.018);

  const prevGlobalAlpha = readSafeGlobalAlpha(ctx);
  if (!calmMotion && prevGlobalAlpha !== null) {
    const breathAlpha = 0.86 + 0.14 * (0.5 + 0.5 * breath);
    writeSafeGlobalAlpha(ctx, prevGlobalAlpha * breathAlpha);
  }
  try {
    const armX = r * 0.13;
    const armY = r * 0.14;
    const inkW = Math.max(1.3, (isFront ? 4.0 : 2.9) * sizeFactor);
    const coralW = Math.max(0.85, (isFront ? 2.0 : 1.45) * sizeFactor);

    ctx.lineJoin = 'miter';
    ctx.lineCap = 'square';

    // Two crisp CVD-safe shoulder fracture/warning chevron ticks strictly outside 0.75 * r face core
    for (let side = -1; side <= 1; side += 2) {
      const sx = cx + side * (r * 0.78 + drift);
      const sy = cy - r * 0.5;

      ctx.beginPath();
      ctx.moveTo(sx - side * armX * 0.65, sy - armY);
      ctx.lineTo(sx + side * armX, sy - armY * 0.15);
      ctx.lineTo(sx + side * armX * 0.15, sy + armY);

      ctx.strokeStyle = calmDense ? CRISIS_CHEVRON_INK_CALM_DENSE_STYLE : CRISIS_CHEVRON_INK_STYLE;
      ctx.lineWidth = inkW;
      ctx.stroke();

      ctx.strokeStyle = calmDense ? CRISIS_CHEVRON_CORAL_CALM_DENSE_STYLE : CRISIS_CHEVRON_CORAL_STYLE;
      ctx.lineWidth = coralW;
      ctx.stroke();
    }
  } finally {
    if (!calmMotion && prevGlobalAlpha !== null) {
      writeSafeGlobalAlpha(ctx, prevGlobalAlpha);
    }
  }
}

// ---------------------------------------------------------------------------
// Layer 2 (Envelope): Echo Resonance Arcs & Shield Hexagonal Barrier Shell
// ---------------------------------------------------------------------------

function drawEchoAura(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  echoStacks: number,
  pendingEcho: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
  reducedVeryDense: boolean,
): void {
  const maxRings = reducedVeryDense ? 1 : dense ? 2 : 3;
  const rings = Math.min(maxRings, Math.max(stackCount(echoStacks, maxRings), pendingEcho > 0 ? 1 : 0));
  if (rings <= 0) {
    return;
  }
  const calmDense = calmMotion && dense;
  const pulse = calmMotion ? 0 : Math.sin(animTime * 3.4) * (2.6 * sizeFactor);
  ctx.lineCap = 'round';

  const ringStyles = calmDense ? ECHO_RING_CALM_DENSE_STYLES : ECHO_RING_STYLES;
  for (let i = 0; i < rings; i += 1) {
    const ringR = safeRadius(r * (ECHO_BASE_RADIUS_RATIO + i * 0.14) + pulse);
    const arcSpan = Math.PI * (0.25 - i * 0.025);
    // R69-B9E ([R159-4][P1]): Keep back-row echo ring strokes >= 1.5px at battle scale (sizeFactor >= 0.75, covering size=84 -> 84/86=0.977) for 1080p bilinear crispness
    const lw = Math.max(
      sizeFactor >= 0.75 ? 1.5 : 0.7,
      (isFront ? 2.1 - i * 0.25 : Math.max(1.5, 1.86 - i * 0.18)) * sizeFactor,
    );

    // Subtle dark ink halo on primary arc for instant legibility
    if (i === 0) {
      ctx.strokeStyle = ECHO_INK_HALO_STYLE;
      ctx.lineWidth = lw + Math.max(0.8, 1.4 * sizeFactor);
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, -arcSpan, arcSpan);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, Math.PI - arcSpan, Math.PI + arcSpan);
      ctx.stroke();
    }

    ctx.strokeStyle = ringStyles[i] ?? ECHO_RING_STYLES[0]!;
    ctx.lineWidth = lw;
    // Right flanking resonance arc
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, -arcSpan, arcSpan);
    ctx.stroke();
    // Left flanking resonance arc
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, Math.PI - arcSpan, Math.PI + arcSpan);
    ctx.stroke();

    // Inner jade shimmer pair on the primary soundwave (trimmed in dense 3+ stacks)
    if (i === 0 && !dense) {
      const innerR = safeRadius(ringR - (isFront ? 2.8 : 2.0) * sizeFactor);
      const innerSpan = arcSpan * 0.78;
      ctx.strokeStyle = ECHO_INNER_SHIMMER_STYLE;
      ctx.lineWidth = Math.max(0.6, (isFront ? 1.1 : 0.85) * sizeFactor);
      ctx.beginPath();
      ctx.arc(cx, cy, innerR, -innerSpan, innerSpan);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, innerR, Math.PI - innerSpan, Math.PI + innerSpan);
      ctx.stroke();
    }
  }

  // Stored pendingEcho damage: 4 diamond resonance nodes anchored at primary arc tips
  if (pendingEcho > 0) {
    const primaryR = safeRadius(r * ECHO_BASE_RADIUS_RATIO + pulse);
    const arcSpan = Math.PI * 0.25;
    const cosA = Math.cos(arcSpan);
    const sinA = Math.sin(arcSpan);
    const nodePulse = calmMotion ? 1 : 0.9 + 0.18 * Math.sin(animTime * 5.2);
    const nodeR = safeRadius((isFront ? 3.6 : 2.6) * sizeFactor * nodePulse);

    ctx.lineJoin = 'miter';
    ctx.fillStyle = calmDense ? ECHO_NODE_FILL_CALM_DENSE_STYLE : ECHO_NODE_FILL_STYLE;
    ctx.strokeStyle = calmDense ? ECHO_NODE_STROKE_CALM_DENSE_STYLE : ECHO_NODE_STROKE_STYLE;
    ctx.lineWidth = Math.max(0.6, (isFront ? 1.2 : 0.95) * sizeFactor);

    if (dense) {
      ctx.beginPath();
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sy = -1; sy <= 1; sy += 2) {
          addDiamondSubpath(
            ctx,
            cx + sx * cosA * primaryR,
            cy + sy * sinA * primaryR,
            nodeR,
            nodeR * 1.15,
          );
        }
      }
      ctx.fill();
      ctx.stroke();
    } else {
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sy = -1; sy <= 1; sy += 2) {
          const nx = cx + sx * cosA * primaryR;
          const ny = cy + sy * sinA * primaryR;
          traceDiamond(ctx, nx, ny, nodeR, nodeR * 1.15);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
  }
}

function drawShieldBarrierUnderlay(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  shield: number,
  maxHp: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const denom = Math.max(1, safeNonNeg(maxHp) * 0.45);
  const strength = clamp(shield / denom, 0.2, 1);
  const calmDense = calmMotion && dense;
  const shimmer = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 2.6);
  const breathScale = calmMotion ? 1 : 1 + Math.sin(animTime * 2.2) * 0.015;
  const hexR = safeRadius(r * 1.14 * breathScale);
  // R69-B9M ([R167-1]): Place dashed jadeBright halo strictly outside the elWater crystal fill (haloR > hexR)
  // so every strength [0.2..1.0] in both calm & non-calm modes renders directly over #222E4A (>=3.04:1 across all 13 models).
  const haloR = safeRadius(hexR * 1.07);

  // 1. Soft translucent ice-jade hexagonal crystal backing fill behind creature silhouette
  //    (pre-quantized strength lookup — zero per-frame withAlpha calls & exact style-alpha parity)
  const fillIdx = clamp(
    Math.round((0.1 + strength * 0.08) * 1000) - SHIELD_FILL_ALPHA_MIN_Q,
    0,
    SHIELD_FILL_STYLES.length - 1,
  );
  ctx.fillStyle = SHIELD_FILL_STYLES[fillIdx] ?? SHIELD_FILL_STYLES[0]!;
  traceHexagon(ctx, cx, cy, hexR);
  ctx.fill();

  const baseAlpha = readSafeGlobalAlpha(ctx);
  const outerAlpha = calmDense
    ? 0.68 + strength * 0.12
    : 0.64 + strength * 0.26 + shimmer * 0.06;
  const innerAlpha = calmMotion
    ? 0.58 + strength * 0.14
    : 0.34 + strength * 0.22 + shimmer * 0.1;

  try {
    // 2. Crisp outer hexagonal backing frame (constant PALETTE.elWater + globalAlpha)
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'round';
    ctx.strokeStyle = PALETTE.elWater;
    ctx.lineWidth = Math.max(0.8, (isFront ? 2.2 : 1.5) * sizeFactor);
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * outerAlpha);
    }
    traceHexagon(ctx, cx, cy, hexR);
    ctx.stroke();

    // 3. Outer dashed hexagonal crystalline halo ring (constant PALETTE.jadeBright + globalAlpha, strictly outside elWater fill)
    ctx.strokeStyle = PALETTE.jadeBright;
    ctx.lineWidth = Math.max(
      sizeFactor >= 0.75 ? 1.25 : 0.6,
      (isFront ? 1.5 : 1.25) * sizeFactor,
    );
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * innerAlpha);
    }
    safeSetLineDash(ctx, DASH_SHIELD_FACET);
    traceHexagon(ctx, cx, cy, haloR);
    ctx.stroke();
    // R69-B9G ([R161-5]) + R69-B9M ([R167-1]): Monotonic low-shield non-calm floor (>=0.56 effective alpha over #222E4A,
    // >=3.04:1 across all 13 vision models, zero cliff at innerAlpha=0.56) while preserving fx-status-aura 3-paint underlay count.
    if (!calmMotion && innerAlpha < 0.56 && baseAlpha !== null) {
      const boostAlpha = (0.56 - innerAlpha) / (1 - innerAlpha);
      writeSafeGlobalAlpha(ctx, baseAlpha * boostAlpha);
      ctx.stroke();
    }
  } finally {
    safeSetLineDash(ctx, DASH_EMPTY);
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }
}

function drawShieldBarrierOverlay(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  shield: number,
  maxHp: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const denom = Math.max(1, safeNonNeg(maxHp) * 0.45);
  const strength = clamp(shield / denom, 0.2, 1);
  const calmDense = calmMotion && dense;
  const shimmer = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 2.6);
  const breathScale = calmMotion ? 1 : 1 + Math.sin(animTime * 2.2) * 0.015;
  const hexR = safeRadius(r * 1.14 * breathScale);
  const innerR = safeRadius(hexR * 0.89);

  const baseAlpha = readSafeGlobalAlpha(ctx);
  // R69-B9M ([R167-1]): Lift bevel & hatch alphas so foreground jadeBright facets clear >=3.0:1 across all 13 models
  // directly over elWater@0.18/#222E4A in both calmDense (<=0.80 cap) and non-calm shimmer troughs.
  const bevelAlpha = calmDense
    ? 0.72 + strength * 0.08
    : 0.76 + strength * 0.16 + shimmer * 0.08;
  const hatchAlpha = calmDense
    ? 0.72 + strength * 0.08
    : 0.74 + strength * 0.18 + shimmer * 0.08;

  try {
    // 1. Lightweight foreground specular corner bevels (top-left 3->4->5 & bottom-right 0->1->2)
    // Positioned along innerR (>= 0.865 * r), keeping the inner 0.75 * r creature face core clear.
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'round';
    ctx.strokeStyle = PALETTE.jadeBright;
    ctx.lineWidth = Math.max(0.75, (isFront ? 1.7 : 1.2) * sizeFactor);
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * bevelAlpha);
    }

    if (dense) {
      ctx.beginPath();
      ctx.moveTo(cx + (HEX_COS[3] ?? -1) * innerR, cy + (HEX_SIN[3] ?? 0) * innerR);
      ctx.lineTo(cx + (HEX_COS[4] ?? -0.5) * innerR, cy + (HEX_SIN[4] ?? -0.866) * innerR);
      ctx.lineTo(
        cx + ((HEX_COS[4] ?? -0.5) * 0.45 + (HEX_COS[5] ?? 0.5) * 0.55) * innerR,
        cy + (HEX_SIN[4] ?? -0.866) * innerR,
      );
      ctx.moveTo(cx + (HEX_COS[0] ?? 1) * innerR, cy + (HEX_SIN[0] ?? 0) * innerR);
      ctx.lineTo(cx + (HEX_COS[1] ?? 0.5) * innerR, cy + (HEX_SIN[1] ?? 0.866) * innerR);
      ctx.lineTo(
        cx + ((HEX_COS[1] ?? 0.5) * 0.45 + (HEX_COS[2] ?? -0.5) * 0.55) * innerR,
        cy + (HEX_SIN[1] ?? 0.866) * innerR,
      );
      ctx.stroke();

      // Compact CVD-safe 135° diagonal etch ticks nestled in upper-left corner strictly outside 0.75 * r
      if (baseAlpha !== null) {
        writeSafeGlobalAlpha(ctx, baseAlpha * hatchAlpha);
      }
      ctx.lineWidth = Math.max(0.65, (isFront ? 1.45 : 1.05) * sizeFactor);
      ctx.beginPath();
      for (let k = 0; k < 2; k += 1) {
        const hx = cx - innerR * (0.5 - k * 0.012);
        const hy = cy - innerR * (0.785 - k * 0.052);
        const hl = innerR * (0.055 + k * 0.011);
        ctx.moveTo(hx - hl, hy + hl);
        ctx.lineTo(hx + hl, hy - hl);
      }
      ctx.stroke();
      return;
    }

    // Top-left bevel facet (left -> top-left -> top-right partial)
    ctx.beginPath();
    ctx.moveTo(cx + (HEX_COS[3] ?? -1) * innerR, cy + (HEX_SIN[3] ?? 0) * innerR);
    ctx.lineTo(cx + (HEX_COS[4] ?? -0.5) * innerR, cy + (HEX_SIN[4] ?? -0.866) * innerR);
    ctx.lineTo(
      cx + ((HEX_COS[4] ?? -0.5) * 0.45 + (HEX_COS[5] ?? 0.5) * 0.55) * innerR,
      cy + (HEX_SIN[4] ?? -0.866) * innerR,
    );
    ctx.stroke();

    // Bottom-right bevel facet (right -> bottom-right -> bottom-left partial)
    ctx.beginPath();
    ctx.moveTo(cx + (HEX_COS[0] ?? 1) * innerR, cy + (HEX_SIN[0] ?? 0) * innerR);
    ctx.lineTo(cx + (HEX_COS[1] ?? 0.5) * innerR, cy + (HEX_SIN[1] ?? 0.866) * innerR);
    ctx.lineTo(
      cx + ((HEX_COS[1] ?? 0.5) * 0.45 + (HEX_COS[2] ?? -0.5) * 0.55) * innerR,
      cy + (HEX_SIN[1] ?? 0.866) * innerR,
    );
    ctx.stroke();

    // 2. CVD-safe 135° diagonal etch ticks tucked in upper-left crystal corner strictly outside 0.75 * r
    // Exact 135° lines satisfy dy = -dx (running bottom-left to top-right).
    const hatchCount = strength >= 0.72 ? 4 : strength >= 0.38 ? 3 : 2;
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * hatchAlpha);
    }
    ctx.lineWidth = Math.max(0.65, (isFront ? 1.45 : 1.05) * sizeFactor);
    for (let k = 0; k < hatchCount; k += 1) {
      const hx = cx - innerR * (0.5 - k * 0.012);
      const hy = cy - innerR * (0.785 - k * 0.052);
      const hl = innerR * (0.055 + k * 0.011);
      ctx.beginPath();
      ctx.moveTo(hx - hl, hy + hl);
      ctx.lineTo(hx + hl, hy - hl);
      ctx.stroke();
    }

    // 3. Subtle corner crystal vertex accents along outer hexagon perimeter (1.14 * r)
    const nodeR = Math.max(1.1, (isFront ? 2.4 : 1.75) * sizeFactor * (0.85 + strength * 0.25));
    const vertexFillAlpha = 0.8 + shimmer * 0.18;
    ctx.fillStyle = PALETTE.jadeBright;
    ctx.strokeStyle = SHIELD_VERTEX_INK_STYLE;
    ctx.lineWidth = Math.max(0.55, (isFront ? 1.0 : 0.8) * sizeFactor);
    for (let i = 0; i < 6; i += 1) {
      const vx = cx + (HEX_COS[i] ?? 0) * hexR;
      const vy = cy + (HEX_SIN[i] ?? 0) * hexR;
      traceDiamond(ctx, vx, vy, nodeR, nodeR);
      if (baseAlpha !== null) {
        writeSafeGlobalAlpha(ctx, baseAlpha * vertexFillAlpha);
      }
      ctx.fill();
      if (baseAlpha !== null) {
        writeSafeGlobalAlpha(ctx, baseAlpha);
      }
      ctx.stroke();
    }
  } finally {
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }
}

// ---------------------------------------------------------------------------
// Layer 3 (Silhouette Flanks): Corrode Miasma & Droplets, Ember Flame Tongues & Cinders
// ---------------------------------------------------------------------------

function drawCorrodeMiasmaAndDrops(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  bodyBaseY: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  corrodeStacks: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
  veryDense: boolean,
  calmTrim: boolean,
  heavyCalmTrim: boolean,
): void {
  const rawDrops = stackCount(corrodeStacks, 5);
  const dropCount = dense ? Math.min(2, rawDrops) : rawDrops;
  const rawBubbles = stackCount(corrodeStacks, 3);
  const bubbleCount = heavyCalmTrim
    ? 0
    : veryDense
      ? Math.min(calmTrim ? 1 : 2, rawBubbles)
      : rawBubbles;
  const sway = calmMotion ? 0 : Math.sin(animTime * 2.5) * 0.06;

  // 1. Twin broken C-crescent verdigris miasma arcs hugging lower-mid silhouette
  const arcCenterY = cy + r * 0.1;
  const arcR = safeRadius(r * 0.88);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const inkMiasmaW = Math.max(1.2, (isFront ? 4.0 : 2.9) * sizeFactor);
  const mainMiasmaW = Math.max(0.8, (isFront ? 2.4 : 1.7) * sizeFactor);

  if (dense) {
    // Compact dashed fractured C-crescent pair in 3+ multi-status stacks
    const leftStart = Math.PI * 0.64 + sway;
    const leftEnd = Math.PI * 1.16 + sway;
    const rightStart = -Math.PI * 0.16 - sway;
    const rightEnd = Math.PI * 0.36 - sway;

    safeSetLineDash(ctx, DASH_CORRODE_RING);
    try {
      ctx.strokeStyle = CORRODE_MIASMA_INK_STYLE;
      ctx.lineWidth = inkMiasmaW;
      ctx.beginPath();
      ctx.arc(cx, arcCenterY, arcR, leftStart, leftEnd);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, arcCenterY, arcR, rightStart, rightEnd);
      ctx.stroke();

      ctx.strokeStyle = CORRODE_MIASMA_MAIN_STYLE;
      ctx.lineWidth = mainMiasmaW;
      ctx.beginPath();
      ctx.arc(cx, arcCenterY, arcR, leftStart, leftEnd);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, arcCenterY, arcR, rightStart, rightEnd);
      ctx.stroke();
    } finally {
      safeSetLineDash(ctx, DASH_EMPTY);
    }
  } else {
    // Left broken C-crescent (two fractured segments)
    const leftStartA = Math.PI * 0.62 + sway;
    const leftEndA = Math.PI * 0.94 + sway;
    const leftStartB = Math.PI * 1.02 + sway;
    const leftEndB = Math.PI * 1.18 + sway;
    // Right broken C-crescent (two fractured segments)
    const rightStartA = -Math.PI * 0.18 - sway;
    const rightEndA = Math.PI * 0.02 - sway;
    const rightStartB = Math.PI * 0.09 - sway;
    const rightEndB = Math.PI * 0.38 - sway;

    // Dark ink backing for readability over any creature silhouette
    ctx.strokeStyle = CORRODE_MIASMA_INK_STYLE;
    ctx.lineWidth = inkMiasmaW;
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, leftStartA, leftEndA);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, leftStartB, leftEndB);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, rightStartA, rightEndA);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, rightStartB, rightEndB);
    ctx.stroke();

    // Main verdigris miasma stroke
    ctx.strokeStyle = CORRODE_MIASMA_MAIN_STYLE;
    ctx.lineWidth = mainMiasmaW;
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, leftStartA, leftEndA);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, leftStartB, leftEndB);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, rightStartA, rightEndA);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, rightStartB, rightEndB);
    ctx.stroke();
  }

  // 2. Bold teardrop acid droplets dripping down flanks & 3. Small hollow rising venom bubbles
  const dropR = Math.max(1.2, (isFront ? 4.4 : 3.0) * sizeFactor);
  const specR = Math.max(0.55, dropR * 0.28);
  const dropOutlineW = Math.max(0.7, (isFront ? 1.35 : 1.0) * sizeFactor);
  const bubbleStrokeW = Math.max(0.65, (isFront ? 1.35 : 1.0) * sizeFactor);
  const baseAlpha = calmMotion ? null : readSafeGlobalAlpha(ctx);

  try {
    for (let i = 0; i < dropCount; i += 1) {
      const phase = calmMotion
        ? 0.22 + ((i + 0.5) / (dropCount + 0.5)) * 0.56
        : wrap01(animTime * 0.52 + i / dropCount);
      const side = i % 2 === 0 ? -1 : 1;
      const lane = i === 4 ? 0.48 : 0.66 + (i >> 1) * 0.19;
      const dx = cx + side * r * lane;
      const dy = cy - r * 0.34 + phase * (r * 1.12);

      if (calmMotion) {
        ctx.fillStyle = CORRODE_DROP_CALM_FILL_STYLE;
        ctx.strokeStyle = CORRODE_DROP_CALM_STROKE_STYLE;
      } else {
        const dropAlpha = 0.08 + 0.86 * Math.sin(phase * Math.PI);
        if (baseAlpha !== null) {
          writeSafeGlobalAlpha(ctx, baseAlpha * dropAlpha);
        }
        ctx.fillStyle = PALETTE.clanCorrode;
        ctx.strokeStyle = CORRODE_DROP_STROKE_95_STYLE;
      }
      ctx.lineWidth = dropOutlineW;
      traceTeardrop(ctx, dx, dy, dropR);
      ctx.fill();
      ctx.stroke();

      // Bright jade specular pinpoint on upper-left of teardrop belly (omitted in dense 3+ or calm multi-status stacks)
      if (!dense && !calmTrim) {
        ctx.fillStyle = calmMotion ? CORRODE_DROP_CALM_SPEC_STYLE : CORRODE_DROP_SPEC_95_STYLE;
        ctx.beginPath();
        ctx.arc(dx - dropR * 0.28, dy + dropR * 0.14, specR, 0, TWO_PI);
        ctx.fill();
      }
    }

    if (calmMotion && bubbleCount > 0) {
      const clampedBubbles = Math.min(bubbleCount, 3);
      const inkRingW = bubbleStrokeW + Math.max(0.8, 1.4 * sizeFactor);
      // Pass 1: Hollow dark-ink backing rings (2 semicircular arcs per bubble, strictly before verdigris strokes)
      for (let i = 0; i < clampedBubbles; i += 1) {
        const phase = 0.2 + ((i + 0.45) / (bubbleCount + 0.3)) * 0.62;
        const side = i % 2 === 0 ? 1 : -1;
        const bx = cx + side * r * (0.46 + i * 0.14);
        const by = bodyBaseY - r * 0.12 - phase * (r * 0.94);
        const br = safeRadius((isFront ? 2.6 + (i % 2) * 0.85 : 1.9 + (i % 2) * 0.55) * sizeFactor, 0.9);
        const off = i * 3;
        CALM_BUBBLE_SCRATCH[off] = bx;
        CALM_BUBBLE_SCRATCH[off + 1] = by;
        CALM_BUBBLE_SCRATCH[off + 2] = br;
        ctx.strokeStyle = CORRODE_BUBBLE_CALM_INK_STYLE;
        ctx.lineWidth = inkRingW;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI);
        ctx.arc(bx, by, br, Math.PI, TWO_PI);
        ctx.stroke();
      }
      // Pass 2: Single batched parchment under-rim across all calm bubbles (1 draw op total)
      ctx.strokeStyle = CORRODE_BUBBLE_CALM_UNDER_RIM_STYLE;
      ctx.lineWidth = bubbleStrokeW;
      ctx.beginPath();
      for (let i = 0; i < clampedBubbles; i += 1) {
        const off = i * 3;
        const bx = CALM_BUBBLE_SCRATCH[off]!;
        const by = CALM_BUBBLE_SCRATCH[off + 1]!;
        const br = CALM_BUBBLE_SCRATCH[off + 2]!;
        ctx.moveTo(bx + br, by);
        ctx.arc(bx, by, br, 0, Math.PI);
        ctx.arc(bx, by, br, Math.PI, TWO_PI);
      }
      ctx.stroke();
      // Pass 3: Verdigris PALETTE.clanCorrode@0.55 full-circle rings + optional specular glints
      for (let i = 0; i < clampedBubbles; i += 1) {
        const off = i * 3;
        const bx = CALM_BUBBLE_SCRATCH[off]!;
        const by = CALM_BUBBLE_SCRATCH[off + 1]!;
        const br = CALM_BUBBLE_SCRATCH[off + 2]!;
        ctx.strokeStyle = CORRODE_BUBBLE_CALM_STROKE_STYLE;
        ctx.lineWidth = bubbleStrokeW;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, TWO_PI);
        ctx.stroke();
        if (!dense && !calmTrim) {
          ctx.fillStyle = CORRODE_BUBBLE_CALM_GLINT_STYLE;
          ctx.beginPath();
          ctx.arc(bx - br * 0.35, by - br * 0.35, Math.max(0.5, br * 0.24), 0, TWO_PI);
          ctx.fill();
        }
      }
    } else {
      for (let i = 0; i < bubbleCount; i += 1) {
        const phase = wrap01(animTime * 0.42 + i * 0.37 + 0.18);
        const side = i % 2 === 0 ? 1 : -1;
        const wobble = Math.sin(animTime * 3.8 + i * 2.1) * (r * 0.055);
        const bx = cx + side * r * (0.46 + i * 0.14) + wobble;
        const by = bodyBaseY - r * 0.12 - phase * (r * 0.94);
        const br = safeRadius((isFront ? 2.6 + (i % 2) * 0.85 : 1.9 + (i % 2) * 0.55) * sizeFactor, 0.9);
        const bAlpha = 0.08 + 0.78 * Math.sin(phase * Math.PI);
        if (baseAlpha !== null) {
          writeSafeGlobalAlpha(ctx, baseAlpha * bAlpha);
        }
        ctx.strokeStyle = PALETTE.clanCorrode;
        ctx.lineWidth = bubbleStrokeW;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, TWO_PI);
        ctx.stroke();

        // Tiny rim highlight glint on upper-left of hollow bubble (omitted in dense 3+ or calm multi-status stacks)
        if (!dense && !calmTrim) {
          ctx.fillStyle = CORRODE_BUBBLE_GLINT_85_STYLE;
          ctx.beginPath();
          ctx.arc(bx - br * 0.35, by - br * 0.35, Math.max(0.5, br * 0.24), 0, TWO_PI);
          ctx.fill();
        }
      }
    }
  } finally {
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }
}

function drawFlameTongue(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  fw: number,
  fh: number,
  lean: number,
  sway: number,
  outlineWidth: number,
  calmMotion: boolean,
): void {
  const tipX = ax + lean * fw * 0.48 + sway;
  const tipY = ay - fh;

  // Outer curling flame tongue (PALETTE.elFire + inkDeep outline; attenuated in calmMotion)
  ctx.beginPath();
  ctx.moveTo(ax - fw * 0.75, ay);
  safeQuadTo(ctx, ax - fw * 1.18, ay - fh * 0.44, tipX, tipY);
  safeQuadTo(ctx, ax + fw * 1.18 + sway * 0.45, ay - fh * 0.36, ax + fw * 0.75, ay);
  safeQuadTo(ctx, ax, ay + fw * 0.42, ax - fw * 0.75, ay);
  ctx.closePath();
  ctx.fillStyle = calmMotion ? FLAME_OUTER_FILL_CALM_STYLE : FLAME_OUTER_FILL_STYLE;
  ctx.fill();
  ctx.strokeStyle = calmMotion ? FLAME_OUTER_STROKE_CALM_STYLE : FLAME_OUTER_STROKE_STYLE;
  ctx.lineWidth = outlineWidth;
  ctx.stroke();

  // Hot luminous inner flame core (PALETTE.amberBright; attenuated in calmMotion)
  ctx.beginPath();
  ctx.moveTo(ax - fw * 0.38, ay - fh * 0.04);
  safeQuadTo(
    ctx,
    ax - fw * 0.54,
    ay - fh * 0.34,
    ax + lean * fw * 0.22 + sway * 0.62,
    ay - fh * 0.64,
  );
  safeQuadTo(ctx, ax + fw * 0.54 + sway * 0.28, ay - fh * 0.28, ax + fw * 0.38, ay - fh * 0.04);
  ctx.closePath();
  ctx.fillStyle = calmMotion ? FLAME_INNER_FILL_CALM_STYLE : FLAME_INNER_FILL_STYLE;
  ctx.fill();
}

function drawEmberFlamesAndCinders(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  bodyBaseY: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  emberStacks: number,
  emberBonusPct: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
  veryDense: boolean,
  calmTrim: boolean,
): void {
  // 1. Bold upward-curling flame tongues (capped to 3 in 3-status dense stacks, 2 in 4+ stacks)
  const tongueCount = veryDense
    ? 2
    : dense
      ? Math.min(3, Math.max(2, stackCount(emberStacks, 3)))
      : Math.min(4, Math.max(2, stackCount(emberStacks, 4)));
  const outlineW = Math.max(0.75, (isFront ? 1.55 : 1.15) * sizeFactor);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < tongueCount; i += 1) {
    const isOuter = i < 2;
    const side = i % 2 === 0 ? -1 : 1;
    const ax = cx + side * r * (isOuter ? 0.72 : 0.44);
    const ay = bodyBaseY + (isOuter ? -r * 0.05 : r * 0.02);
    const fw = safeRadius(r * (isOuter ? 0.175 : 0.145));
    const baseH = r * (isOuter ? 0.56 : 0.46);
    const hScale = calmMotion ? 1 : 0.92 + 0.14 * Math.sin(animTime * 5.4 + i * 2.1);
    const sway = calmMotion ? 0 : Math.sin(animTime * 6.2 + i * 1.7) * (r * 0.07);
    drawFlameTongue(
      ctx,
      ax,
      ay,
      fw,
      safeRadius(baseH * hScale, 0.8),
      side,
      sway,
      outlineW,
      calmMotion,
    );
  }

  // 2. Rising angular diamond cinders drifting skyward (trimmed under calmMotion && activeCount >= 2 or veryDense 4+ stacks)
  const rawCinders = Math.max(stackCount(emberStacks, 5), Math.ceil(emberBonusPct / 12));
  const cinderCount = calmTrim || veryDense ? 0 : dense ? 2 : Math.min(5, Math.max(2, rawCinders));
  if (cinderCount <= 0) {
    return;
  }
  const sz = safeRadius((isFront ? 4.0 : 2.8) * sizeFactor);
  const cinderStrokeW = Math.max(0.55, (isFront ? 0.95 : 0.75) * sizeFactor);
  ctx.lineJoin = 'miter';

  const maxCinderY = cy - r * 0.4;
  const baseAlpha = calmMotion ? null : readSafeGlobalAlpha(ctx);
  try {
    for (let i = 0; i < cinderCount; i += 1) {
      const phase = calmMotion
        ? 0.18 + ((i + 0.4) / (cinderCount + 0.4)) * 0.66
        : wrap01(animTime * 0.72 + i / cinderCount);
      const spread = ((i - (cinderCount - 1) * 0.5) / ((cinderCount - 1) * 0.5)) * (r * 0.62);
      const drift = calmMotion ? 0 : Math.sin(animTime * 4.8 + i * 1.9) * (r * 0.065);
      const ex = cx + spread + drift;
      const ey = Math.max(maxCinderY, bodyBaseY - r * 0.16 - phase * (r * 0.92));

      if (calmMotion) {
        ctx.fillStyle = i % 2 === 0 ? EMBER_CINDER_CALM_AMBER_STYLE : EMBER_CINDER_CALM_CLAN_STYLE;
        ctx.strokeStyle = EMBER_CINDER_CALM_STROKE_STYLE;
      } else {
        const fadeIn = phase < 0.14 ? phase / 0.14 : 1;
        const alpha = clamp(0.08 + 0.86 * fadeIn * (1 - phase * 0.9), 0.08, 0.94);
        if (baseAlpha !== null) {
          writeSafeGlobalAlpha(ctx, baseAlpha * alpha);
        }
        ctx.fillStyle = i % 2 === 0 ? PALETTE.amberBright : PALETTE.clanEmber;
        ctx.strokeStyle = EMBER_CINDER_STROKE_78_STYLE;
      }
      ctx.lineWidth = cinderStrokeW;
      traceDiamond(ctx, ex, ey, sz * 0.72, sz * 1.32);
      ctx.fill();
      ctx.stroke();
    }
  } finally {
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }
}

// ---------------------------------------------------------------------------
// Layer 4 (Crisp Foreground Markers): Seal Tablets, Charge Lock, Vulnerable, Weakness
// ---------------------------------------------------------------------------

function drawSealTablets(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
  sealStacks: number,
  sealSlow: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const pips = stackCount(sealStacks, dense ? 3 : 5);
  if (pips <= 0) {
    return;
  }
  const calmDense = calmMotion && dense;
  const pipSize = Math.max(3.0, (isFront ? 8.5 : 6.0) * sizeFactor);
  const halfPip = pipSize * 0.5;
  const chamfer = pipSize * 0.22;
  const stepX = pipSize * 1.56;
  const arcSpanRx = Math.max(1, size * 0.48);
  const arcDipRy = size * (isFront ? 0.1 : 0.072);
  const baseY = plinthY - (isFront ? 4.5 : 3.2) * sizeFactor;
  const tabletFillStyle = calmDense
    ? sealSlow > 0
      ? SEAL_TABLET_AMBER_CALM_DENSE_STYLE
      : SEAL_TABLET_CLAN_CALM_DENSE_STYLE
    : sealSlow > 0
      ? PALETTE.amberBright
      : PALETTE.clanSeal;
  const tabletInkStyle = calmDense ? SEAL_TABLET_INK_CALM_DENSE_STYLE : PALETTE.inkDeep;
  const frameW = Math.max(0.75, (isFront ? 1.5 : 1.15) * sizeFactor);
  const glyphW = Math.max(0.6, (isFront ? 1.25 : 0.95) * sizeFactor);

  ctx.lineJoin = 'miter';
  ctx.lineCap = 'round';

  for (let i = 0; i < pips; i += 1) {
    const dx = (i - (pips - 1) * 0.5) * stepX;
    const norm = clamp(dx / arcSpanRx, -0.92, 0.92);
    const py = baseY + Math.sqrt(Math.max(0, 1 - norm * norm)) * arcDipRy;
    const px = plinthX + dx;

    // Chamfered jade-gold seal tablet body + crisp inkDeep frame
    traceChamferSquare(ctx, px, py, halfPip, chamfer);
    ctx.fillStyle = tabletFillStyle;
    ctx.fill();
    ctx.strokeStyle = tabletInkStyle;
    ctx.lineWidth = frameW;
    ctx.stroke();

    // Inner carved vertical seal glyph bar (inherits PALETTE.inkDeep from frame stroke)
    ctx.lineWidth = glyphW;
    ctx.beginPath();
    ctx.moveTo(px, py - halfPip * 0.46);
    ctx.lineTo(px, py + halfPip * 0.46);
    ctx.stroke();

    // Top-left carved jade specular tick (omitted in dense 3+ multi-status stacks)
    if (!dense) {
      ctx.strokeStyle = PALETTE.jadeBright;
      ctx.lineWidth = Math.max(0.55, glyphW * 0.85);
      ctx.beginPath();
      ctx.moveTo(px - halfPip * 0.52, py - halfPip * 0.22);
      ctx.lineTo(px - halfPip * 0.22, py - halfPip * 0.52);
      ctx.stroke();
    }
  }
}

function drawChargeLockSeal(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const barY = cy + r * 0.26;
  const halfSpan = r * 0.86;
  const crossDy = r * 0.068;
  const pulse = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 3.2);

  const inkBarW = Math.max(1.4, (isFront ? 5.0 : 3.6) * sizeFactor);
  const coralBarW = Math.max(0.9, (isFront ? 2.4 : 1.7) * sizeFactor);
  const amberCoreW = Math.max(0.55, (isFront ? 1.0 : 0.75) * sizeFactor);

  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';

  // Crossed horizontal restraint bar segments (softened in dense 3+ stacks to keep silhouette clear)
  ctx.strokeStyle = dense ? CHARGE_LOCK_INK_DENSE_STYLE : CHARGE_LOCK_INK_STYLE;
  ctx.lineWidth = inkBarW;
  ctx.beginPath();
  ctx.moveTo(cx - halfSpan, barY - crossDy);
  ctx.lineTo(cx + halfSpan, barY + crossDy);
  ctx.moveTo(cx - halfSpan, barY + crossDy);
  ctx.lineTo(cx + halfSpan, barY - crossDy);
  ctx.stroke();

  ctx.strokeStyle = dense ? CHARGE_LOCK_CORAL_DENSE_STYLE : CHARGE_LOCK_CORAL_STYLE;
  ctx.lineWidth = coralBarW;
  ctx.beginPath();
  ctx.moveTo(cx - halfSpan, barY - crossDy);
  ctx.lineTo(cx + halfSpan, barY + crossDy);
  ctx.moveTo(cx - halfSpan, barY + crossDy);
  ctx.lineTo(cx + halfSpan, barY - crossDy);
  ctx.stroke();

  const baseAlpha = readSafeGlobalAlpha(ctx);
  const corePulseFactor = dense
    ? (0.56 + 0.14 * pulse) / 0.7
    : (0.74 + 0.18 * pulse) / 0.92;
  try {
    ctx.strokeStyle = dense ? CHARGE_LOCK_CORE_DENSE_STYLE : CHARGE_LOCK_CORE_STYLE;
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha * corePulseFactor);
    }
    ctx.lineWidth = amberCoreW;
    ctx.beginPath();
    ctx.moveTo(cx - halfSpan * 0.92, barY - crossDy * 0.92);
    ctx.lineTo(cx + halfSpan * 0.92, barY + crossDy * 0.92);
    ctx.moveTo(cx - halfSpan * 0.92, barY + crossDy * 0.92);
    ctx.lineTo(cx + halfSpan * 0.92, barY - crossDy * 0.92);
    ctx.stroke();
  } finally {
    if (baseAlpha !== null) {
      writeSafeGlobalAlpha(ctx, baseAlpha);
    }
  }

  // Square lock clasps at both ends + center junction with bronze amberPrimary rivets
  const claspHalfW = Math.max(2.0, (isFront ? 4.4 : 3.2) * sizeFactor);
  const claspHalfH = Math.max(
    crossDy + (isFront ? 2.6 : 1.9) * sizeFactor,
    (isFront ? 6.4 : 4.6) * sizeFactor,
  );
  const rivetR = Math.max(0.75, (isFront ? 1.45 : 1.05) * sizeFactor);
  const claspStrokeW = Math.max(0.75, (isFront ? 1.6 : 1.2) * sizeFactor);
  const midHalf = Math.max(2.0, (isFront ? 4.0 : 3.0) * sizeFactor);

  if (dense) {
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      const lx = cx + side * halfSpan;
      ctx.moveTo(lx - claspHalfW, barY - claspHalfH);
      ctx.lineTo(lx + claspHalfW, barY - claspHalfH);
      ctx.lineTo(lx + claspHalfW, barY + claspHalfH);
      ctx.lineTo(lx - claspHalfW, barY + claspHalfH);
      ctx.closePath();
    }
    ctx.moveTo(cx - midHalf, barY - midHalf);
    ctx.lineTo(cx + midHalf, barY - midHalf);
    ctx.lineTo(cx + midHalf, barY + midHalf);
    ctx.lineTo(cx - midHalf, barY + midHalf);
    ctx.closePath();
    ctx.fillStyle = CHARGE_LOCK_CLASP_INK_DENSE_STYLE;
    ctx.fill();
    ctx.strokeStyle = CHARGE_LOCK_CLASP_CORAL_DENSE_STYLE;
    ctx.lineWidth = claspStrokeW;
    ctx.stroke();

    ctx.fillStyle = CHARGE_LOCK_RIVET_DENSE_STYLE;
    for (let side = -1; side <= 1; side += 2) {
      ctx.beginPath();
      ctx.arc(cx + side * halfSpan, barY, rivetR, 0, TWO_PI);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(cx, barY, rivetR * 1.1, 0, TWO_PI);
    ctx.fill();
    return;
  }

  for (let side = -1; side <= 1; side += 2) {
    const lx = cx + side * halfSpan;
    ctx.beginPath();
    ctx.moveTo(lx - claspHalfW, barY - claspHalfH);
    ctx.lineTo(lx + claspHalfW, barY - claspHalfH);
    ctx.lineTo(lx + claspHalfW, barY + claspHalfH);
    ctx.lineTo(lx - claspHalfW, barY + claspHalfH);
    ctx.closePath();
    ctx.fillStyle = CHARGE_LOCK_CLASP_INK_STYLE;
    ctx.fill();
    ctx.strokeStyle = PALETTE.dangerCoral;
    ctx.lineWidth = claspStrokeW;
    ctx.stroke();

    // Top & bottom amber rivets on each lock clasp
    ctx.fillStyle = PALETTE.amberPrimary;
    ctx.beginPath();
    ctx.arc(lx, barY - claspHalfH * 0.48, rivetR, 0, TWO_PI);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(lx, barY + claspHalfH * 0.48, rivetR, 0, TWO_PI);
    ctx.fill();
  }

  // Center lock junction seal square + central amber rivet
  ctx.beginPath();
  ctx.moveTo(cx - midHalf, barY - midHalf);
  ctx.lineTo(cx + midHalf, barY - midHalf);
  ctx.lineTo(cx + midHalf, barY + midHalf);
  ctx.lineTo(cx - midHalf, barY + midHalf);
  ctx.closePath();
  ctx.fillStyle = CHARGE_LOCK_MID_INK_STYLE;
  ctx.fill();
  ctx.strokeStyle = PALETTE.dangerCoral;
  ctx.lineWidth = claspStrokeW;
  ctx.stroke();

  ctx.fillStyle = PALETTE.amberPrimary;
  ctx.beginPath();
  ctx.arc(cx, barY, rivetR * 1.1, 0, TWO_PI);
  ctx.fill();
}

function drawVulnerableBreachMarks(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  vulnerableStacks: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const pinch = calmMotion ? 0 : Math.sin(animTime * 4.0) * (r * 0.045);
  const centerY = cy - r * 0.04;
  const wx = r * 0.24;
  const wy = r * 0.27;
  const backW = Math.max(1.4, (isFront ? 4.8 : 3.4) * sizeFactor);
  const coralW = Math.max(0.9, (isFront ? 2.4 : 1.7) * sizeFactor);
  const echoBackW = Math.max(1.0, (isFront ? 3.2 : 2.3) * sizeFactor);
  const echoCoralW = Math.max(0.7, (isFront ? 1.55 : 1.15) * sizeFactor);

  const calmDense = calmMotion && dense;
  const prevGlobalAlpha = readSafeGlobalAlpha(ctx);
  if (calmDense && prevGlobalAlpha !== null) {
    // Attenuate composite chevron alpha to <= 0.82 (0.96 * 0.85 = 0.816) without altering stroke palette token
    writeSafeGlobalAlpha(ctx, prevGlobalAlpha * 0.85);
  }
  try {
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'square';

    // Left (dir = +1, `>` pointing inward right) and Right (dir = -1, `<` pointing inward left)
    for (let dir = -1; dir <= 1; dir += 2) {
      const tipX = cx - dir * (r * 0.74 - pinch);

      // Primary sharp jagged armor-breach chevron
      ctx.beginPath();
      ctx.moveTo(tipX - dir * wx, centerY - wy);
      ctx.lineTo(tipX - dir * wx * 0.36, centerY - wy * 0.3);
      ctx.lineTo(tipX - dir * wx * 0.58, centerY - wy * 0.2);
      ctx.lineTo(tipX, centerY);
      ctx.lineTo(tipX - dir * wx * 0.58, centerY + wy * 0.2);
      ctx.lineTo(tipX - dir * wx * 0.36, centerY + wy * 0.3);
      ctx.lineTo(tipX - dir * wx, centerY + wy);

      ctx.strokeStyle = calmDense ? VULN_INK_CALM_DENSE_STYLE : VULN_INK_STYLE;
      ctx.lineWidth = backW;
      ctx.stroke();

      ctx.strokeStyle = VULN_CORAL_STYLE;
      ctx.lineWidth = coralW;
      ctx.stroke();

      // Secondary crisp outer breach chevron reinforcing split-armor silhouette (trimmed in dense 3+ stacks)
      if (!dense) {
        const outerTipX = tipX - dir * (r * 0.17);
        const owx = wx * 0.65;
        const owy = wy * 0.62;
        ctx.beginPath();
        ctx.moveTo(outerTipX - dir * owx, centerY - owy);
        ctx.lineTo(outerTipX, centerY);
        ctx.lineTo(outerTipX - dir * owx, centerY + owy);

        ctx.strokeStyle = VULN_ECHO_INK_STYLE;
        ctx.lineWidth = echoBackW;
        ctx.stroke();

        ctx.strokeStyle = vulnerableStacks >= 2 ? VULN_ECHO_CORAL_HIGH_STYLE : VULN_ECHO_CORAL_LOW_STYLE;
        ctx.lineWidth = echoCoralW;
        ctx.stroke();
      }
    }
  } finally {
    if (calmDense && prevGlobalAlpha !== null) {
      writeSafeGlobalAlpha(ctx, prevGlobalAlpha);
    }
  }
}

function drawWeaknessCrown(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  sizeFactor: number,
  isFront: boolean,
  weakness: number,
  animTime: number,
  calmMotion: boolean,
  dense: boolean,
): void {
  const stacks = stackCount(weakness, 5);
  if (stacks <= 0) {
    return;
  }
  const intensity = clamp(stacks / 5, 0.2, 1);
  const bob = calmMotion ? 0 : Math.sin(animTime * 2.8) * (r * (isFront ? 0.04 : 0.025));
  // Back-row sits tighter above head silhouette so slot-0 [2] badge stays clear of slot-1 crown
  const crownBaseY = cy - r * (isFront ? 0.72 : 0.6) + bob;
  const crownRx = safeRadius(r * (0.62 + intensity * 0.13));
  const crownRy = safeRadius(r * (isFront ? 0.21 : 0.16));
  const arcCenterY = crownBaseY + crownRy * 0.55;

  const haloW = Math.max(1.4, (isFront ? 4.4 : 3.1) * sizeFactor);
  const mainW = Math.max(0.9, (isFront ? 2.2 : 1.6) * sizeFactor);

  ctx.lineCap = 'round';
  ctx.lineJoin = 'miter';

  // 1. Fractured split amethyst crown arcs (deliberate gap at top apex)
  const calmDense = calmMotion && dense;
  const leftStart = Math.PI * 1.08;
  const leftEnd = Math.PI * 1.43;
  const rightStart = Math.PI * 1.57;
  const rightEnd = Math.PI * 1.92;

  const stackIdx = stacks - 1;
  // High-contrast dark inkDeep halo backing
  ctx.strokeStyle = calmDense ? WEAKNESS_HALO_INK_CALM_DENSE_STYLE : WEAKNESS_HALO_INK_STYLE;
  ctx.lineWidth = haloW;
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, leftStart, leftEnd);
  ctx.stroke();
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, rightStart, rightEnd);
  ctx.stroke();

  // Primary amethyst crown arcs
  ctx.strokeStyle = calmDense
    ? (WEAKNESS_CROWN_CALM_DENSE_STYLES[stackIdx] ?? WEAKNESS_CROWN_CALM_DENSE_STYLES[0]!)
    : (WEAKNESS_CROWN_STYLES[stackIdx] ?? WEAKNESS_CROWN_STYLES[0]!);
  ctx.lineWidth = mainW;
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, leftStart, leftEnd);
  ctx.stroke();
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, rightStart, rightEnd);
  ctx.stroke();

  // At >= 3 stacks, reinforce fracture severity with an inner dashed amethyst arc (trimmed in dense 3+ stacks)
  if (stacks >= 3 && !dense) {
    ctx.strokeStyle = WEAKNESS_INNER_DASH_STYLES[stackIdx] ?? WEAKNESS_INNER_DASH_STYLES[2]!;
    ctx.lineWidth = Math.max(sizeFactor >= 0.75 ? 1.25 : 0.7, (isFront ? 1.35 : 1.25) * sizeFactor);
    safeSetLineDash(ctx, DASH_WEAKNESS_CROWN);
    try {
      traceEllipseArc(
        ctx,
        cx,
        arcCenterY + (isFront ? 3.5 : 2.5) * sizeFactor,
        crownRx * 0.82,
        crownRy * 0.76,
        Math.PI * 1.14,
        Math.PI * 1.86,
      );
      ctx.stroke();
    } finally {
      safeSetLineDash(ctx, DASH_EMPTY);
    }
  }

  // 2. min(5, weakness) crisp downward-pointing fracture chevrons (`▼`)
  const cw = Math.max(2.0, (isFront ? 4.5 : 3.3) * sizeFactor * (0.9 + intensity * 0.2));
  const ch = Math.max(2.4, (isFront ? 5.4 : 3.9) * sizeFactor * (0.9 + intensity * 0.2));
  const chevStrokeW = Math.max(0.8, (isFront ? 1.7 : 1.25) * sizeFactor);
  const chevLift = (isFront ? 3.2 : 1.6) * sizeFactor;
  const chevCount = dense ? Math.min(3, stacks) : stacks;
  const spanHalf = 0.26 + chevCount * 0.1;

  ctx.fillStyle = calmDense
    ? WEAKNESS_CHEV_FILL_CALM_DENSE_STYLE
    : (WEAKNESS_CHEV_FILL_STYLES[stackIdx] ?? WEAKNESS_CHEV_FILL_STYLES[0]!);
  ctx.strokeStyle = calmDense ? WEAKNESS_CHEV_INK_CALM_DENSE_STYLE : WEAKNESS_CHEV_INK_STYLE;
  ctx.lineWidth = chevStrokeW;

  if (dense) {
    ctx.beginPath();
    for (let k = 0; k < chevCount; k += 1) {
      const t = chevCount === 1 ? 0 : (k / (chevCount - 1)) * 2 - 1;
      const angle = Math.PI * 1.5 + t * spanHalf;
      const vx = cx + Math.cos(angle) * (crownRx * 0.9);
      const vy = arcCenterY + Math.sin(angle) * (crownRy * 1.18) - chevLift;

      ctx.moveTo(vx - cw, vy - ch * 0.52);
      ctx.lineTo(vx, vy - ch * 0.1);
      ctx.lineTo(vx + cw, vy - ch * 0.52);
      ctx.lineTo(vx, vy + ch * 0.72);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
    return;
  }

  for (let k = 0; k < chevCount; k += 1) {
    const t = chevCount === 1 ? 0 : (k / (chevCount - 1)) * 2 - 1;
    const angle = Math.PI * 1.5 + t * spanHalf;
    const vx = cx + Math.cos(angle) * (crownRx * 0.9);
    const vy = arcCenterY + Math.sin(angle) * (crownRy * 1.18) - chevLift;

    ctx.beginPath();
    ctx.moveTo(vx - cw, vy - ch * 0.52);
    ctx.lineTo(vx, vy - ch * 0.1);
    ctx.lineTo(vx + cw, vy - ch * 0.52);
    ctx.lineTo(vx, vy + ch * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

function hasStatusAuraCanvasContext(
  ctx: CanvasRenderingContext2D | null | undefined,
): ctx is CanvasRenderingContext2D {
  if (ctx == null || typeof ctx !== 'object') {
    return false;
  }
  try {
    return (
      typeof ctx.beginPath === 'function' &&
      typeof ctx.moveTo === 'function' &&
      typeof ctx.lineTo === 'function' &&
      typeof ctx.closePath === 'function' &&
      typeof ctx.stroke === 'function' &&
      typeof ctx.fill === 'function' &&
      typeof ctx.arc === 'function'
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

export function drawUnitStatusAuras(
  ctx: CanvasRenderingContext2D,
  input: UnitStatusAuraInput,
): void {
  if (!hasStatusAuraCanvasContext(ctx) || !isSafeAuraRecord(input)) {
    return;
  }
  const rawX = safeAuraProp<unknown>(input, 'x', Number.NaN);
  const rawY = safeAuraProp<unknown>(input, 'y', Number.NaN);
  const rawSize = safeAuraProp<unknown>(input, 'size', Number.NaN);
  if (typeof rawX !== 'number' || typeof rawY !== 'number' || typeof rawSize !== 'number') {
    return;
  }
  const size = rawSize;
  const reach = size * 2;
  if (
    !Number.isFinite(rawX) ||
    !Number.isFinite(rawY) ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !Number.isFinite(reach) ||
    !Number.isFinite(rawX + reach) ||
    !Number.isFinite(rawX - reach) ||
    !Number.isFinite(rawY + reach) ||
    !Number.isFinite(rawY - reach)
  ) {
    return;
  }

  // Resolve all 8 status quantities into stack-local scalars (zero heap allocations).
  const shield = safeNonNeg(safeAuraProp<number | undefined>(input, 'shield', 0));
  const rawT = safeAuraProp<unknown>(input, 'clanTelemetry', null);
  const t = isSafeAuraRecord(rawT) ? rawT : null;

  let corrodeStacks = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'corrodeStacks', 0)) : 0;
  let sealStacks = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'sealStacks', 0)) : 0;
  const sealSlow = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'sealSlow', 0)) : 0;
  let echoStacks = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'echoStacks', 0)) : 0;
  let pendingEcho = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'pendingEcho', 0)) : 0;
  let emberStacks = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'emberStacks', 0)) : 0;
  const emberBonusPct = t !== null ? safeNonNeg(safeAuraProp<number | undefined>(t, 'emberBonusPct', 0)) : 0;
  let weakness = safeNonNeg(safeAuraProp<number | undefined>(input, 'weakness', 0));
  let vulnerableStacks = 0;
  let chargeLockStacks = 0;

  const statuses = safeAuraProp<unknown>(input, 'statuses', null);
  if (isSafeAuraArray(statuses)) {
    const statusLimit = safeAuraBoundedLength(statuses, MAX_STATUS_AURA_ENTRIES);
    let stCorrode = 0;
    let stSeal = 0;
    let stEcho = 0;
    let stPendingEcho = 0;
    let stEmber = 0;
    let stWeakness = 0;
    for (let i = 0; i < statusLimit; i += 1) {
      if (!safeAuraHasIndex(statuses, i)) {
        continue;
      }
      const st = safeAuraProp<unknown>(statuses, String(i), null);
      if (!isSafeAuraRecord(st)) {
        continue;
      }
      const stacks = safeNonNeg(safeAuraProp<number | undefined>(st, 'stacks', 0));
      if (stacks <= 0) {
        continue;
      }
      switch (safeAuraProp<unknown>(st, 'id', '')) {
        case 'corrode':
          stCorrode = Math.min(1e9, stCorrode + stacks);
          break;
        case 'seal':
          stSeal = Math.min(1e9, stSeal + stacks);
          break;
        case 'echo':
          stEcho = Math.min(1e9, stEcho + stacks);
          break;
        case 'pending_echo':
          stPendingEcho = Math.min(1e9, stPendingEcho + stacks);
          break;
        case 'ember':
          stEmber = Math.min(1e9, stEmber + stacks);
          break;
        case 'weakness':
          stWeakness = Math.min(1e9, stWeakness + stacks);
          break;
        case 'vulnerable':
          vulnerableStacks = Math.min(1e9, vulnerableStacks + stacks);
          break;
        case 'charge_lock':
          chargeLockStacks = Math.min(1e9, chargeLockStacks + stacks);
          break;
        default:
          break;
      }
    }
    if (stCorrode > corrodeStacks) corrodeStacks = stCorrode;
    if (stSeal > sealStacks) sealStacks = stSeal;
    if (stEcho > echoStacks) echoStacks = stEcho;
    if (stPendingEcho > pendingEcho) pendingEcho = stPendingEcho;
    if (stEmber > emberStacks) emberStacks = stEmber;
    if (stWeakness > weakness) weakness = stWeakness;
  }

  const hasCorrode = corrodeStacks > 0;
  const hasEmber = emberStacks > 0 || emberBonusPct > 0;
  const hasSeal = sealStacks > 0 || sealSlow > 0;
  const hasEcho = echoStacks > 0 || pendingEcho > 0;
  const hasShield = shield > 0;
  const hasWeakness = weakness > 0;
  const hasVulnerable = vulnerableStacks > 0;
  const hasChargeLock = chargeLockStacks > 0;
  const safeMaxHp = safeAuraProp<number | undefined>(input, 'maxHp', undefined);
  const hasLowHpCrisis = isLowHpCrisis(
    safeAuraProp<number | undefined>(input, 'hp', undefined),
    safeMaxHp,
  );

  const activeCount =
    (hasShield ? 1 : 0) +
    (hasCorrode ? 1 : 0) +
    (hasEmber ? 1 : 0) +
    (hasWeakness ? 1 : 0) +
    (hasVulnerable ? 1 : 0) +
    (hasChargeLock ? 1 : 0) +
    (hasSeal ? 1 : 0) +
    (hasEcho ? 1 : 0) +
    (hasLowHpCrisis ? 1 : 0);

  if (activeCount === 0) {
    return;
  }

  const rawLayer = safeAuraProp<unknown>(input, 'layer', 'all');
  const layer: StatusAuraLayer =
    rawLayer === 'underlay' || rawLayer === 'overlay' ? rawLayer : 'all';
  const drawUnderlay = layer !== 'overlay';
  const drawOverlay = layer !== 'underlay';
  const hasUnderlayVisual =
    hasEmber || hasCorrode || sealSlow > 0 || hasShield || hasLowHpCrisis;
  const hasOverlayVisual =
    hasShield ||
    hasLowHpCrisis ||
    hasEcho ||
    hasCorrode ||
    hasEmber ||
    sealStacks > 0 ||
    hasChargeLock ||
    hasVulnerable ||
    hasWeakness;

  if (!(drawUnderlay && hasUnderlayVisual) && !(drawOverlay && hasOverlayVisual)) {
    return;
  }

  const cx = rawX;
  const cy = rawY;
  const bodyBaseY = cy + size * 0.37;
  const rawPlinthX = safeAuraProp<unknown>(input, 'plinthX', Number.NaN);
  const plinthX =
    typeof rawPlinthX === 'number' &&
    Number.isFinite(rawPlinthX) &&
    Number.isFinite(rawPlinthX + reach) &&
    Number.isFinite(rawPlinthX - reach)
      ? rawPlinthX
      : cx;
  const rawPlinthY = safeAuraProp<unknown>(input, 'plinthY', Number.NaN);
  const plinthY =
    typeof rawPlinthY === 'number' &&
    Number.isFinite(rawPlinthY) &&
    Number.isFinite(rawPlinthY + reach) &&
    Number.isFinite(rawPlinthY - reach)
      ? rawPlinthY
      : bodyBaseY;
  const isFront = Boolean(safeAuraProp<unknown>(input, 'isFront', false));
  const reducedMotion = Boolean(safeAuraProp<unknown>(input, 'reducedMotion', false));
  const calmMotion = reducedMotion || Boolean(safeAuraProp<unknown>(input, 'reducedStimulus', false));
  const dense = activeCount >= 3;
  const veryDense = activeCount >= 4;
  const calmTrim = calmMotion && activeCount >= 2;
  const heavyCalmTrim = calmMotion && veryDense;
  const reducedVeryDense = reducedMotion && veryDense;
  const rawAnimVal = safeAuraProp<unknown>(input, 'animTimeSec', 0);
  const rawAnim = typeof rawAnimVal === 'number' && Number.isFinite(rawAnimVal) ? rawAnimVal : 0;
  const animTime = Math.abs(rawAnim) > 1e6 ? rawAnim % 1e6 : rawAnim;
  const r = size * 0.46;
  const sizeFactor = clamp(size / (isFront ? 128 : 86), 0.35, 1.8);

  // R69-B9L ([R166-6]): Guard ctx.save/restore/lineDashOffset property traps in try/catch
  let hasSaveRestore = false;
  try {
    hasSaveRestore =
      typeof ctx.save === 'function' && typeof ctx.restore === 'function';
  } catch {
    hasSaveRestore = false;
  }
  let hasGlobalAlpha = false;
  let hasFiniteInitialAlpha = false;
  let initialGlobalAlpha = 1;
  try {
    const rawAlpha = ctx.globalAlpha;
    if (typeof rawAlpha === 'number') {
      hasGlobalAlpha = true;
      if (Number.isFinite(rawAlpha)) {
        hasFiniteInitialAlpha = true;
        initialGlobalAlpha = clamp(rawAlpha, 0, 1);
      }
    }
  } catch {
    hasGlobalAlpha = false;
  }
  let savedCtx = false;
  if (hasSaveRestore) {
    try {
      ctx.save();
      savedCtx = true;
    } catch {
      savedCtx = false;
    }
  }
  try {
    if (hasGlobalAlpha) {
      writeSafeGlobalAlpha(ctx, initialGlobalAlpha);
    }
    safeSetLineDash(ctx, DASH_EMPTY);
    try {
      if (typeof ctx.lineDashOffset === 'number') {
        ctx.lineDashOffset = 0;
      }
    } catch {
      // ignore restricted/throwing lineDashOffset getter/setter
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 3;
    // Back-to-front visual layering so stacked statuses remain crisp & distinct:

    // Layer 1 (underlay): Ground / plinth auras & shield crystal backing (drawn behind creature)
    if (drawUnderlay) {
      if (hasEmber) {
        drawEmberPlinthHalo(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          animTime,
          calmMotion,
          dense,
        );
      }
      if (hasCorrode) {
        drawCorrodePlinthArc(ctx, plinthX, plinthY, size, sizeFactor, isFront);
      }
      if (sealSlow > 0) {
        drawSealSlowShackle(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          animTime,
          calmMotion,
        );
      }
      if (hasLowHpCrisis) {
        drawLowHpCrisisUnderlay(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          animTime,
          calmMotion,
          dense,
        );
      }
      if (hasShield) {
        drawShieldBarrierUnderlay(
          ctx,
          cx,
          cy,
          r,
          sizeFactor,
          isFront,
          shield,
          safeMaxHp ?? 0,
          animTime,
          calmMotion,
          dense,
        );
      }
    }

    if (drawOverlay) {
      // Layer 2: Lightweight foreground shield specular highlights & outer echo resonance arcs
      if (hasShield) {
        drawShieldBarrierOverlay(
          ctx,
          cx,
          cy,
          r,
          sizeFactor,
          isFront,
          shield,
          safeMaxHp ?? 0,
          animTime,
          calmMotion,
          dense,
        );
      }
      if (hasEcho) {
        drawEchoAura(
          ctx,
          cx,
          cy,
          r,
          sizeFactor,
          isFront,
          echoStacks,
          pendingEcho,
          animTime,
          calmMotion,
          dense,
          reducedVeryDense,
        );
      }

      // Layer 3: Silhouette environmental flank effects (anchored to creature body)
      if (hasCorrode) {
        drawCorrodeMiasmaAndDrops(
          ctx,
          cx,
          cy,
          bodyBaseY,
          r,
          sizeFactor,
          isFront,
          corrodeStacks,
          animTime,
          calmMotion,
          dense,
          veryDense,
          calmTrim,
          heavyCalmTrim,
        );
      }
      if (hasEmber) {
        drawEmberFlamesAndCinders(
          ctx,
          cx,
          cy,
          bodyBaseY,
          r,
          sizeFactor,
          isFront,
          emberStacks,
          emberBonusPct,
          animTime,
          calmMotion,
          dense,
          veryDense,
          calmTrim,
        );
      }

      // Layer 4: Foreground high-contrast tactical indicators
      if (sealStacks > 0) {
        drawSealTablets(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          sealStacks,
          sealSlow,
          calmMotion,
          dense,
        );
      }
      if (hasChargeLock) {
        drawChargeLockSeal(ctx, cx, cy, r, sizeFactor, isFront, animTime, calmMotion, dense);
      }
      if (hasVulnerable) {
        drawVulnerableBreachMarks(
          ctx,
          cx,
          cy,
          r,
          sizeFactor,
          isFront,
          vulnerableStacks,
          animTime,
          calmMotion,
          dense,
        );
      }
      if (hasWeakness) {
        drawWeaknessCrown(
          ctx,
          cx,
          cy,
          r,
          sizeFactor,
          isFront,
          weakness,
          animTime,
          calmMotion,
          dense,
        );
      }
      if (hasLowHpCrisis) {
        drawLowHpCrisisOverlay(
          ctx,
          cx,
          cy,
          r,
          sizeFactor,
          isFront,
          animTime,
          calmMotion,
          dense,
        );
      }
    }
  } finally {
    // Ensure dash and alpha state are reset cleanly even on minimal mocks that don't snapshot them.
    safeSetLineDash(ctx, DASH_EMPTY);
    if (hasFiniteInitialAlpha) {
      writeSafeGlobalAlpha(ctx, initialGlobalAlpha);
    }
    if (savedCtx) {
      try {
        ctx.restore();
      } catch {
        // ignore restricted/throwing restore getter
      }
    }
  }
}
