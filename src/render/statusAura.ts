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

import { hexToRgb, PALETTE, withAlpha } from './palette';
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
  readonly maxHp: number;
  readonly weakness: number;
  readonly statuses?: readonly StatusEffectView[];
  readonly clanTelemetry?: UnitClanTelemetryView;
  readonly animTimeSec: number;
  readonly reducedMotion: boolean;
  readonly reducedStimulus?: boolean;
  readonly layer?: StatusAuraLayer;
}

const TWO_PI = Math.PI * 2;

// Module-level dash tables — reused across frames with zero GC churn.
const DASH_EMPTY: number[] = [];
const DASH_SHIELD_FACET: number[] = [7, 5];
const DASH_CORRODE_RING: number[] = [7, 5];
const DASH_SEAL_SLOW: number[] = [5, 4];
const DASH_WEAKNESS_CROWN: number[] = [6, 4];

// Precomputed unit vectors for a flat-top regular hexagon (0°, 60°, 120°, 180°, 240°, 300°).
// Flat-top geometry contrasts cleanly against circular arcs and diamond target reticles,
// while exposing natural top-left (3->4) and bottom-right (0->1) crystal bevel facets.
const HEX_SIN_60 = 0.8660254037844386;
const HEX_BEVEL_TOP_X = -0.5 * 0.45 + 0.5 * 0.55;
const HEX_BEVEL_BOT_X = 0.5 * 0.45 + -0.5 * 0.55;

// Precomputed trig constants for Echo diamond tips (45°) and Corrode miasma arc angles.
const ECHO_TIP_COS = Math.cos(Math.PI * 0.25);
const ECHO_TIP_SIN = Math.sin(Math.PI * 0.25);
const CORRODE_DENSE_L0 = Math.PI * 0.64;
const CORRODE_DENSE_L1 = Math.PI * 1.16;
const CORRODE_DENSE_R0 = -Math.PI * 0.16;
const CORRODE_DENSE_R1 = Math.PI * 0.36;
const CORRODE_L0_A = Math.PI * 0.62;
const CORRODE_L1_A = Math.PI * 0.94;
const CORRODE_L0_B = Math.PI * 1.02;
const CORRODE_L1_B = Math.PI * 1.18;
const CORRODE_R0_A = -Math.PI * 0.18;
const CORRODE_R1_A = Math.PI * 0.02;
const CORRODE_R0_B = Math.PI * 0.09;
const CORRODE_R1_B = Math.PI * 0.38;

// Precomputed unit vectors for Weakness crown chevrons (chevCount = 1..5) — eliminates up to 10 trig calls/unit.
const WEAKNESS_CHEV_COS: readonly (readonly number[])[] = [[], ...[1, 2, 3, 4, 5].map((count) => {
  const spanHalf = 0.26 + count * 0.1;
  const arr: number[] = [];
  for (let k = 0; k < count; k += 1) {
    const t = count === 1 ? 0 : (k / (count - 1)) * 2 - 1;
    arr.push(Math.cos(Math.PI * 1.5 + t * spanHalf));
  }
  return arr;
})];
const WEAKNESS_CHEV_SIN: readonly (readonly number[])[] = [[], ...[1, 2, 3, 4, 5].map((count) => {
  const spanHalf = 0.26 + count * 0.1;
  const arr: number[] = [];
  for (let k = 0; k < count; k += 1) {
    const t = count === 1 ? 0 : (k / (count - 1)) * 2 - 1;
    arr.push(Math.sin(Math.PI * 1.5 + t * spanHalf));
  }
  return arr;
})];

// Direct flat quantized alpha LUTs for dynamic/pulsing locked PALETTE.* tokens.
// Zero runtime withAlpha() calls, zero Map.prototype.get hash lookups, PACKED_ELEMENTS dense arrays,
// and 100% IEEE-754 bit-exact parity with palette.ts withAlpha() (including half-millesimal ties).
const ALPHA_QUANT_STEPS = 1000;
const ALPHA_DECIMALS: string[] = new Array<string>(ALPHA_QUANT_STEPS + 1).fill('');

interface DirectAlphaLut {
  readonly prefix: string;
  readonly slots: string[];
}

function createDirectAlphaLut(hex: string): DirectAlphaLut {
  const { r, g, b } = hexToRgb(hex);
  return {
    prefix: `rgba(${r}, ${g}, ${b}, `,
    slots: new Array<string>(ALPHA_QUANT_STEPS + 1).fill(''),
  };
}

function lookupAlpha(lut: DirectAlphaLut, alpha: number): string {
  const clamped = alpha > 0 ? (alpha < 1 ? alpha : alpha < Infinity ? 1 : 0) : 0;
  const scaled = clamped * ALPHA_QUANT_STEPS;
  const rounded = Math.round(scaled);
  const q =
    rounded - scaled === 0.5
      ? Math.round(Number(clamped.toFixed(3)) * ALPHA_QUANT_STEPS)
      : rounded;
  const slots = lut.slots;
  const cached = slots[q];
  if (cached) {
    return cached;
  }
  let dec = ALPHA_DECIMALS[q];
  if (!dec) {
    dec = (q / ALPHA_QUANT_STEPS).toFixed(3);
    ALPHA_DECIMALS[q] = dec;
  }
  const rgba = `${lut.prefix}${dec})`;
  slots[q] = rgba;
  return rgba;
}

const LUT_CLAN_EMBER = createDirectAlphaLut(PALETTE.clanEmber);
const LUT_EL_FIRE = createDirectAlphaLut(PALETTE.elFire);
const LUT_AMBER_PRIMARY = createDirectAlphaLut(PALETTE.amberPrimary);
const LUT_AMBER_BRIGHT = createDirectAlphaLut(PALETTE.amberBright);
const LUT_EL_WATER = createDirectAlphaLut(PALETTE.elWater);
const LUT_JADE_BRIGHT = createDirectAlphaLut(PALETTE.jadeBright);
const LUT_CLAN_CORRODE = createDirectAlphaLut(PALETTE.clanCorrode);
const LUT_INK_DEEP = createDirectAlphaLut(PALETTE.inkDeep);

// Precomputed calmMotion static RGBA strings (zero arithmetic or LUT indexing under reducedMotion/reducedStimulus).
const RGBA_EMBER_195 = withAlpha(PALETTE.clanEmber, 0.15 + 0.09 * 0.5);
const RGBA_FIRE_180 = withAlpha(PALETTE.elFire, 0.14 + 0.08 * 0.5);
const RGBA_AMBER_PRIMARY_530 = withAlpha(PALETTE.amberPrimary, 0.44 + 0.18 * 0.5);
const RGBA_AMBER_BRIGHT_820 = withAlpha(PALETTE.amberBright, 0.68 + 0.28 * 0.5);
const RGBA_JADE_890 = withAlpha(PALETTE.jadeBright, 0.8 + 0.5 * 0.18);
const RGBA_CORRODE_480 = withAlpha(PALETTE.clanCorrode, 0.48);
const RGBA_INK_456 = withAlpha(PALETTE.inkDeep, 0.48 * 0.95);
const RGBA_JADE_456 = withAlpha(PALETTE.jadeBright, 0.48 * 0.95);
const RGBA_CORRODE_450 = withAlpha(PALETTE.clanCorrode, 0.45);
const RGBA_JADE_383 = withAlpha(PALETTE.jadeBright, 0.45 * 0.85);
const RGBA_AMBER_BRIGHT_480 = withAlpha(PALETTE.amberBright, 0.48);
const RGBA_EMBER_480 = withAlpha(PALETTE.clanEmber, 0.48);
const RGBA_INK_374 = withAlpha(PALETTE.inkDeep, 0.48 * 0.78);
const RGBA_AMBER_PRIMARY_630 = withAlpha(PALETTE.amberPrimary, 0.56 + 0.14 * 0.5);
const RGBA_AMBER_PRIMARY_830 = withAlpha(PALETTE.amberPrimary, 0.74 + 0.18 * 0.5);

// Precomputed invariant RGBA strings (computed once at module load to eliminate hot-path withAlpha lookups).
const RGBA_INK_52 = withAlpha(PALETTE.inkDeep, 0.52);
const RGBA_INK_55 = withAlpha(PALETTE.inkDeep, 0.55);
const RGBA_INK_58 = withAlpha(PALETTE.inkDeep, 0.58);
const RGBA_INK_62 = withAlpha(PALETTE.inkDeep, 0.62);
const RGBA_INK_68 = withAlpha(PALETTE.inkDeep, 0.68);
const RGBA_INK_74 = withAlpha(PALETTE.inkDeep, 0.74);
const RGBA_INK_76 = withAlpha(PALETTE.inkDeep, 0.76);
const RGBA_INK_78 = withAlpha(PALETTE.inkDeep, 0.78);
const RGBA_INK_80 = withAlpha(PALETTE.inkDeep, 0.8);
const RGBA_INK_85 = withAlpha(PALETTE.inkDeep, 0.85);
const RGBA_INK_88 = withAlpha(PALETTE.inkDeep, 0.88);
const RGBA_INK_92 = withAlpha(PALETTE.inkDeep, 0.92);
const RGBA_INK_94 = withAlpha(PALETTE.inkDeep, 0.94);
const RGBA_INK_95 = withAlpha(PALETTE.inkDeep, 0.95);
const RGBA_CORRODE_78 = withAlpha(PALETTE.clanCorrode, 0.78);
const RGBA_JADE_56 = withAlpha(PALETTE.jadeBright, 0.56);
const RGBA_JADE_80 = withAlpha(PALETTE.jadeBright, 0.8);
const RGBA_JADE_95 = withAlpha(PALETTE.jadeBright, 0.95);
const RGBA_FIRE_52 = withAlpha(PALETTE.elFire, 0.52);
const RGBA_FIRE_92 = withAlpha(PALETTE.elFire, 0.92);
const RGBA_AMBER_BRIGHT_55 = withAlpha(PALETTE.amberBright, 0.55);
const RGBA_AMBER_BRIGHT_80 = withAlpha(PALETTE.amberBright, 0.8);
const RGBA_AMBER_BRIGHT_95 = withAlpha(PALETTE.amberBright, 0.95);
const RGBA_AMBER_PRIMARY_82 = withAlpha(PALETTE.amberPrimary, 0.82);
const RGBA_CLAN_SEAL_80 = withAlpha(PALETTE.clanSeal, 0.8);
const RGBA_CORAL_72 = withAlpha(PALETTE.dangerCoral, 0.72);
const RGBA_CORAL_78 = withAlpha(PALETTE.dangerCoral, 0.78);
const RGBA_CORAL_90 = withAlpha(PALETTE.dangerCoral, 0.9);
const RGBA_CORAL_92 = withAlpha(PALETTE.dangerCoral, 0.92);
const RGBA_CORAL_96 = withAlpha(PALETTE.dangerCoral, 0.96);
const RGBA_WEAKNESS_82 = withAlpha(PALETTE.weaknessViolet, 0.82);
const RGBA_ECHO_RING_NORMAL: readonly [string, string, string] = [withAlpha(PALETTE.clanEcho, 0.84), withAlpha(PALETTE.jadeBright, 0.68), withAlpha(PALETTE.clanEcho, 0.52)];
const RGBA_ECHO_RING_CALM_DENSE: readonly [string, string, string] = [withAlpha(PALETTE.clanEcho, 0.76), withAlpha(PALETTE.jadeBright, 0.6), withAlpha(PALETTE.clanEcho, 0.44)];
const WEAKNESS_LEVELS = [0.2, 0.4, 0.6, 0.8, 1] as const;
const RGBA_WEAKNESS_ARC_NORMAL = WEAKNESS_LEVELS.map((k) => withAlpha(PALETTE.weaknessViolet, 0.78 + k * 0.2));
const RGBA_WEAKNESS_ARC_CALM_DENSE = WEAKNESS_LEVELS.map((k) => withAlpha(PALETTE.weaknessViolet, 0.68 + k * 0.12));
const RGBA_WEAKNESS_INNER_ARC = WEAKNESS_LEVELS.map((k) => withAlpha(PALETTE.weaknessViolet, 0.56 + k * 0.22));
const RGBA_WEAKNESS_CHEVRON_NORMAL = WEAKNESS_LEVELS.map((k) => withAlpha(PALETTE.weaknessViolet, 0.92 + k * 0.08));

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) {
    return v > hi ? hi : lo;
  }
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function safeRadius(v: number, minR = 0.5): number {
  return v > minR && v < Infinity ? v : minR;
}

function isPosFinite(v: number | undefined): boolean {
  return typeof v === 'number' && v > 0 && v < Infinity;
}

function safeNonNeg(v: number | undefined): number {
  return typeof v === 'number' && v > 0 && v < Infinity ? v : 0;
}

function stackCount(stacks: number, maxCount: number): number {
  if (!(stacks > 0 && stacks < Infinity)) {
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

function traceEllipseArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
  hasEllipse: boolean,
): void {
  const safeRx = safeRadius(rx);
  const safeRy = safeRadius(ry);
  ctx.beginPath();
  if (hasEllipse) {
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
  ctx.moveTo(cx, cy - halfH);
  ctx.lineTo(cx + halfW, cy);
  ctx.lineTo(cx, cy + halfH);
  ctx.lineTo(cx - halfW, cy);
  ctx.closePath();
}

function traceHexagon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
): void {
  const safeR = safeRadius(radius);
  const halfR = 0.5 * safeR;
  const sinR = HEX_SIN_60 * safeR;
  ctx.beginPath();
  ctx.moveTo(cx + safeR, cy);
  ctx.lineTo(cx + halfR, cy + sinR);
  ctx.lineTo(cx - halfR, cy + sinR);
  ctx.lineTo(cx - safeR, cy);
  ctx.lineTo(cx - halfR, cy - sinR);
  ctx.lineTo(cx + halfR, cy - sinR);
  ctx.closePath();
}

function traceChamferSquarePrecomputed(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  hs: number,
  c: number,
): void {
  const left = cx - hs;
  const right = cx + hs;
  const top = cy - hs;
  const bot = cy + hs;
  ctx.beginPath();
  ctx.moveTo(left + c, top);
  ctx.lineTo(right - c, top);
  ctx.lineTo(right, top + c);
  ctx.lineTo(right, bot - c);
  ctx.lineTo(right - c, bot);
  ctx.lineTo(left + c, bot);
  ctx.lineTo(left, bot - c);
  ctx.lineTo(left, top + c);
  ctx.closePath();
}

function traceTeardropPrecomputed(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  tdTop: number,
  tdBot: number,
  tdMid: number,
  tdCpX1: number,
  tdCpY1: number,
  tdMidX: number,
  tdCpX2: number,
  hasQuadTo: boolean,
): void {
  const topY = cy - tdTop;
  const botY = cy + tdBot;
  const midY = cy + tdMid;
  const cpY1 = cy - tdCpY1;
  ctx.beginPath();
  ctx.moveTo(cx, topY);
  if (hasQuadTo) {
    ctx.quadraticCurveTo(cx + tdCpX1, cpY1, cx + tdMidX, midY);
    ctx.quadraticCurveTo(cx + tdCpX2, botY, cx, botY);
    ctx.quadraticCurveTo(cx - tdCpX2, botY, cx - tdMidX, midY);
    ctx.quadraticCurveTo(cx - tdCpX1, cpY1, cx, topY);
  } else {
    ctx.lineTo(cx + tdCpX1, cpY1);
    ctx.lineTo(cx + tdMidX, midY);
    ctx.lineTo(cx + tdCpX2, botY);
    ctx.lineTo(cx, botY);
    ctx.lineTo(cx - tdCpX2, botY);
    ctx.lineTo(cx - tdMidX, midY);
    ctx.lineTo(cx - tdCpX1, cpY1);
    ctx.lineTo(cx, topY);
  }
  ctx.closePath();
}

/**
 * O(1) fast-path check allowing callers (e.g. ExploreScene) to skip units
 * that have zero active on-creature status visuals.
 */
export function hasVisibleStatusAura(
  input: Pick<UnitStatusAuraInput, 'shield' | 'weakness' | 'statuses' | 'clanTelemetry'>,
): boolean {
  if (!input) {
    return false;
  }
  if (isPosFinite(input.shield) || isPosFinite(input.weakness)) {
    return true;
  }
  const t = input.clanTelemetry;
  if (t != null) {
    if (
      isPosFinite(t.corrodeStacks) ||
      isPosFinite(t.sealStacks) ||
      isPosFinite(t.sealSlow) ||
      isPosFinite(t.echoStacks) ||
      isPosFinite(t.pendingEcho) ||
      isPosFinite(t.emberStacks) ||
      isPosFinite(t.emberBonusPct)
    ) {
      return true;
    }
  }
  const statuses = input.statuses;
  if (statuses !== undefined && Array.isArray(statuses)) {
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (st == null || !isPosFinite(st.stacks)) {
        continue;
      }
      const id = st.id;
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
  hasEllipse: boolean,
): void {
  const pulse = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 4.4);
  const ryScale = isFront ? 1 : 0.72;

  // Outer warm brazier glow
  ctx.fillStyle = calmMotion
    ? RGBA_EMBER_195
    : lookupAlpha(LUT_CLAN_EMBER, 0.15 + 0.09 * pulse);
  traceEllipseArc(ctx, plinthX, plinthY, size * 0.5, size * 0.17 * ryScale, 0, TWO_PI, hasEllipse);
  ctx.fill();

  // Inner hearth core glow (omitted in 3+ multi-status stacks to keep plinth crisp)
  if (!dense) {
    ctx.fillStyle = calmMotion
      ? RGBA_FIRE_180
      : lookupAlpha(LUT_EL_FIRE, 0.14 + 0.08 * pulse);
    traceEllipseArc(ctx, plinthX, plinthY, size * 0.34, size * 0.11 * ryScale, 0, TWO_PI, hasEllipse);
    ctx.fill();
  }

  // Warm front ember rim accent
  ctx.strokeStyle = calmMotion
    ? RGBA_AMBER_PRIMARY_530
    : lookupAlpha(LUT_AMBER_PRIMARY, 0.44 + 0.18 * pulse);
  ctx.lineWidth = Math.max(0.6, (isFront ? 1.4 : 1.0) * sizeFactor);
  traceEllipseArc(
    ctx,
    plinthX,
    plinthY,
    size * 0.46,
    size * 0.15 * ryScale,
    0.18,
    Math.PI - 0.18,
    hasEllipse,
  );
  ctx.stroke();
}

function drawCorrodePlinthArc(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
  hasEllipse: boolean,
  hasSetLineDash: boolean,
): void {
  const ryScale = isFront ? 1 : 0.72;
  ctx.strokeStyle = RGBA_CORRODE_78;
  ctx.lineWidth = Math.max(0.7, (isFront ? 2.2 : 1.5) * sizeFactor);
  if (hasSetLineDash) {
    ctx.setLineDash(DASH_CORRODE_RING);
  }
  traceEllipseArc(
    ctx,
    plinthX,
    plinthY,
    size * 0.52,
    size * 0.18 * ryScale,
    0.22,
    Math.PI * 1.18,
    hasEllipse,
  );
  ctx.stroke();
  if (hasSetLineDash) {
    ctx.setLineDash(DASH_EMPTY);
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
  hasEllipse: boolean,
  hasSetLineDash: boolean,
): void {
  const rx = size * 0.58;
  // Back-row tightens vertical radius so shackle clears drawBackFoeMiniPlate (pillY=384) by >= 4.5px
  const ry = size * (isFront ? 0.21 : 0.15);

  // Dark ink backing for crisp contrast over any stage floor
  ctx.strokeStyle = RGBA_INK_55;
  ctx.lineWidth = Math.max(1.2, (isFront ? 3.4 : 2.4) * sizeFactor);
  traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0, TWO_PI, hasEllipse);
  ctx.stroke();

  // Pulsing dashed amber shackle ring
  ctx.strokeStyle = calmMotion
    ? RGBA_AMBER_BRIGHT_820
    : lookupAlpha(LUT_AMBER_BRIGHT, 0.68 + 0.28 * (0.5 + 0.5 * Math.sin(animTime * 3.8)));
  ctx.lineWidth = Math.max(0.8, (isFront ? 2.0 : 1.4) * sizeFactor);
  if (hasSetLineDash) {
    ctx.setLineDash(DASH_SEAL_SLOW);
  }
  traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0, TWO_PI, hasEllipse);
  ctx.stroke();
  if (hasSetLineDash) {
    ctx.setLineDash(DASH_EMPTY);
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
  joinIsMiter: boolean,
): boolean {
  const maxRings = reducedVeryDense ? 1 : dense ? 2 : 3;
  const rings = Math.min(maxRings, Math.max(stackCount(echoStacks, maxRings), pendingEcho > 0 ? 1 : 0));
  if (rings <= 0) {
    return joinIsMiter;
  }
  const calmDense = calmMotion && dense;
  const echoRingStyles = calmDense ? RGBA_ECHO_RING_CALM_DENSE : RGBA_ECHO_RING_NORMAL;
  const pulse = calmMotion ? 0 : Math.sin(animTime * 3.4) * (2.6 * sizeFactor);
  let primaryR = 0;

  for (let i = 0; i < rings; i += 1) {
    const ringR = safeRadius(r * (0.96 + i * 0.14) + pulse);
    const arcSpan = Math.PI * (0.25 - i * 0.025);
    const lw = Math.max(0.7, (isFront ? 2.1 - i * 0.25 : 1.5 - i * 0.18) * sizeFactor);

    // Subtle dark ink halo on primary arc for instant legibility
    if (i === 0) {
      primaryR = ringR;
      ctx.strokeStyle = RGBA_INK_52;
      ctx.lineWidth = lw + Math.max(0.8, 1.4 * sizeFactor);
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, -arcSpan, arcSpan);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, Math.PI - arcSpan, Math.PI + arcSpan);
      ctx.stroke();
    }

    ctx.strokeStyle = echoRingStyles[i] ?? echoRingStyles[2];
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
      ctx.strokeStyle = RGBA_JADE_56;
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
    const nodePulse = calmMotion ? 1 : 0.9 + 0.18 * Math.sin(animTime * 5.2);
    const nodeR = safeRadius((isFront ? 3.6 : 2.6) * sizeFactor * nodePulse);
    const nodeH = nodeR * 1.15;
    const dx = ECHO_TIP_COS * primaryR;
    const dy = ECHO_TIP_SIN * primaryR;

    if (!joinIsMiter) {
      ctx.lineJoin = 'miter';
    }
    ctx.fillStyle = calmDense ? RGBA_JADE_80 : RGBA_JADE_95;
    ctx.strokeStyle = calmDense ? RGBA_INK_76 : RGBA_INK_88;
    ctx.lineWidth = Math.max(0.6, (isFront ? 1.2 : 0.95) * sizeFactor);

    if (dense) {
      ctx.beginPath();
      addDiamondSubpath(ctx, cx - dx, cy - dy, nodeR, nodeH);
      addDiamondSubpath(ctx, cx - dx, cy + dy, nodeR, nodeH);
      addDiamondSubpath(ctx, cx + dx, cy - dy, nodeR, nodeH);
      addDiamondSubpath(ctx, cx + dx, cy + dy, nodeR, nodeH);
      ctx.fill();
      ctx.stroke();
    } else {
      traceDiamond(ctx, cx - dx, cy - dy, nodeR, nodeH);
      ctx.fill();
      ctx.stroke();
      traceDiamond(ctx, cx - dx, cy + dy, nodeR, nodeH);
      ctx.fill();
      ctx.stroke();
      traceDiamond(ctx, cx + dx, cy - dy, nodeR, nodeH);
      ctx.fill();
      ctx.stroke();
      traceDiamond(ctx, cx + dx, cy + dy, nodeR, nodeH);
      ctx.fill();
      ctx.stroke();
    }
    return true;
  }

  return joinIsMiter;
}

function drawShieldBarrier(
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
  hasSetLineDash: boolean,
): void {
  const denom = Math.max(1, safeNonNeg(maxHp) * 0.45);
  const strength = clamp(shield / denom, 0.2, 1);
  const calmDense = calmMotion && dense;
  const shimmer = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 2.6);
  const breathScale = calmMotion ? 1 : 1 + Math.sin(animTime * 2.2) * 0.015;
  const hexR = safeRadius(r * 1.14 * breathScale);
  const innerR = safeRadius(hexR * 0.89);

  // 1. Translucent ice-jade hexagonal crystal dome fill
  ctx.fillStyle = lookupAlpha(LUT_EL_WATER, 0.1 + strength * 0.08);
  traceHexagon(ctx, cx, cy, hexR);
  ctx.fill();

  // 2. Crisp outer hexagonal rim (PALETTE.elWater)
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = lookupAlpha(
    LUT_EL_WATER,
    calmDense ? 0.56 + strength * 0.2 : 0.64 + strength * 0.26 + shimmer * 0.06,
  );
  ctx.lineWidth = Math.max(0.8, (isFront ? 2.2 : 1.5) * sizeFactor);
  traceHexagon(ctx, cx, cy, hexR);
  ctx.stroke();

  // 3. Inner dashed hexagonal crystalline ring (PALETTE.jadeBright)
  ctx.strokeStyle = lookupAlpha(LUT_JADE_BRIGHT, 0.34 + strength * 0.22 + shimmer * 0.1);
  ctx.lineWidth = Math.max(0.6, (isFront ? 1.15 : 0.85) * sizeFactor);
  if (hasSetLineDash) {
    ctx.setLineDash(DASH_SHIELD_FACET);
  }
  traceHexagon(ctx, cx, cy, innerR);
  ctx.stroke();
  if (hasSetLineDash) {
    ctx.setLineDash(DASH_EMPTY);
  }

  // 4. Solid faceted highlight bevels on top-left (3->4->5) and bottom-right (0->1->2) edges
  ctx.strokeStyle = lookupAlpha(
    LUT_JADE_BRIGHT,
    calmDense ? 0.6 + strength * 0.18 : 0.72 + strength * 0.2 + shimmer * 0.08,
  );
  ctx.lineWidth = Math.max(0.75, (isFront ? 1.7 : 1.2) * sizeFactor);

  const halfInnerR = 0.5 * innerR;
  const sinInnerR = HEX_SIN_60 * innerR;
  const topBevelEndX = cx + HEX_BEVEL_TOP_X * innerR;
  const botBevelEndX = cx + HEX_BEVEL_BOT_X * innerR;

  if (dense) {
    ctx.beginPath();
    ctx.moveTo(cx - innerR, cy);
    ctx.lineTo(cx - halfInnerR, cy - sinInnerR);
    ctx.lineTo(topBevelEndX, cy - sinInnerR);
    ctx.moveTo(cx + innerR, cy);
    ctx.lineTo(cx + halfInnerR, cy + sinInnerR);
    ctx.lineTo(botBevelEndX, cy + sinInnerR);
    ctx.stroke();

    // Compact colorblind-safe 135° diagonal shimmer hatch ticks (2 batched lines in dense 3+ stacks)
    ctx.strokeStyle = lookupAlpha(
      LUT_JADE_BRIGHT,
      calmDense ? 0.52 + strength * 0.2 : 0.58 + strength * 0.24 + shimmer * 0.08,
    );
    ctx.lineWidth = Math.max(0.65, (isFront ? 1.45 : 1.05) * sizeFactor);
    const stepUnit = innerR * 0.068;
    const baseHx = cx - innerR * 0.54;
    const baseHy = cy - innerR * 0.62;
    ctx.beginPath();
    for (let k = 0; k < 2; k += 1) {
      const step = k * stepUnit;
      const hx = baseHx + step;
      const hy = baseHy + step;
      const hl = innerR * (0.115 - k * 0.01);
      ctx.moveTo(hx - hl, hy + hl);
      ctx.lineTo(hx + hl, hy - hl);
    }
    ctx.stroke();
    return;
  }

  // Top-left bevel facet (left -> top-left -> top-right partial)
  ctx.beginPath();
  ctx.moveTo(cx - innerR, cy);
  ctx.lineTo(cx - halfInnerR, cy - sinInnerR);
  ctx.lineTo(topBevelEndX, cy - sinInnerR);
  ctx.stroke();

  // Bottom-right bevel facet (right -> bottom-right -> bottom-left partial)
  ctx.beginPath();
  ctx.moveTo(cx + innerR, cy);
  ctx.lineTo(cx + halfInnerR, cy + sinInnerR);
  ctx.lineTo(botBevelEndX, cy + sinInnerR);
  ctx.stroke();

  // 5. Colorblind-safe 135° diagonal shimmer hatch ticks inside upper-left corner (ART.md §3.2)
  // Exact 135° lines satisfy dy = -dx (running bottom-left to top-right, tucked cleanly inside the upper-left corner).
  const hatchCount = strength >= 0.72 ? 4 : strength >= 0.38 ? 3 : 2;
  ctx.strokeStyle = lookupAlpha(LUT_JADE_BRIGHT, 0.58 + strength * 0.24 + shimmer * 0.08);
  ctx.lineWidth = Math.max(0.65, (isFront ? 1.45 : 1.05) * sizeFactor);
  const stepUnit = innerR * 0.068;
  const baseHx = cx - innerR * 0.54;
  const baseHy = cy - innerR * 0.62;
  for (let k = 0; k < hatchCount; k += 1) {
    const step = k * stepUnit;
    const hx = baseHx + step;
    const hy = baseHy + step;
    const hl = innerR * (0.115 - k * 0.01);
    ctx.beginPath();
    ctx.moveTo(hx - hl, hy + hl);
    ctx.lineTo(hx + hl, hy - hl);
    ctx.stroke();
  }

  // 6. Six bright corner crystal nodes along hexagon vertices
  const nodeR = Math.max(1.2, (isFront ? 2.8 : 2.0) * sizeFactor * (0.85 + strength * 0.3));
  ctx.fillStyle = calmMotion
    ? RGBA_JADE_890
    : lookupAlpha(LUT_JADE_BRIGHT, 0.8 + shimmer * 0.18);
  ctx.strokeStyle = RGBA_INK_78;
  ctx.lineWidth = Math.max(0.55, (isFront ? 1.0 : 0.8) * sizeFactor);
  const halfHexR = 0.5 * hexR;
  const sinHexR = HEX_SIN_60 * hexR;
  traceDiamond(ctx, cx + hexR, cy, nodeR, nodeR);
  ctx.fill();
  ctx.stroke();
  traceDiamond(ctx, cx + halfHexR, cy + sinHexR, nodeR, nodeR);
  ctx.fill();
  ctx.stroke();
  traceDiamond(ctx, cx - halfHexR, cy + sinHexR, nodeR, nodeR);
  ctx.fill();
  ctx.stroke();
  traceDiamond(ctx, cx - hexR, cy, nodeR, nodeR);
  ctx.fill();
  ctx.stroke();
  traceDiamond(ctx, cx - halfHexR, cy - sinHexR, nodeR, nodeR);
  ctx.fill();
  ctx.stroke();
  traceDiamond(ctx, cx + halfHexR, cy - sinHexR, nodeR, nodeR);
  ctx.fill();
  ctx.stroke();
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
  joinIsMiter: boolean,
  hasSetLineDash: boolean,
  hasQuadTo: boolean,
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
  if (joinIsMiter) {
    ctx.lineJoin = 'round';
  }

  const inkMiasmaW = Math.max(1.2, (isFront ? 4.0 : 2.9) * sizeFactor);
  const mainMiasmaW = Math.max(0.8, (isFront ? 2.4 : 1.7) * sizeFactor);

  if (dense) {
    // Compact dashed fractured C-crescent pair in 3+ multi-status stacks
    const leftStart = CORRODE_DENSE_L0 + sway;
    const leftEnd = CORRODE_DENSE_L1 + sway;
    const rightStart = CORRODE_DENSE_R0 - sway;
    const rightEnd = CORRODE_DENSE_R1 - sway;

    if (hasSetLineDash) {
      ctx.setLineDash(DASH_CORRODE_RING);
    }
    ctx.strokeStyle = RGBA_INK_58;
    ctx.lineWidth = inkMiasmaW;
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, leftStart, leftEnd);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, rightStart, rightEnd);
    ctx.stroke();

    ctx.strokeStyle = RGBA_CORRODE_78;
    ctx.lineWidth = mainMiasmaW;
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, leftStart, leftEnd);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, arcCenterY, arcR, rightStart, rightEnd);
    ctx.stroke();
    if (hasSetLineDash) {
      ctx.setLineDash(DASH_EMPTY);
    }
  } else {
    // Left broken C-crescent (two fractured segments)
    const leftStartA = CORRODE_L0_A + sway;
    const leftEndA = CORRODE_L1_A + sway;
    const leftStartB = CORRODE_L0_B + sway;
    const leftEndB = CORRODE_L1_B + sway;
    // Right broken C-crescent (two fractured segments)
    const rightStartA = CORRODE_R0_A - sway;
    const rightEndA = CORRODE_R1_A - sway;
    const rightStartB = CORRODE_R0_B - sway;
    const rightEndB = CORRODE_R1_B - sway;

    // Dark ink backing for readability over any creature silhouette
    ctx.strokeStyle = RGBA_INK_58;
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
    ctx.strokeStyle = RGBA_CORRODE_78;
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

  // 2. Bold teardrop acid droplets dripping down flanks
  const showSpec = !dense && !calmTrim;
  if (dropCount > 0) {
    const dropR = Math.max(1.2, (isFront ? 4.4 : 3.0) * sizeFactor);
    const safeDropR = safeRadius(dropR);
    const tdTop = safeDropR * 1.5;
    const tdBot = safeDropR * 1.05;
    const tdMid = safeDropR * 0.25;
    const tdCpX1 = safeDropR * 1.05;
    const tdCpY1 = safeDropR * 0.25;
    const tdMidX = safeDropR * 0.92;
    const tdCpX2 = safeDropR * 0.8;
    const specR = Math.max(0.55, dropR * 0.28);
    const specOffX = dropR * 0.28;
    const specOffY = dropR * 0.14;
    const dropBaseY = cy - r * 0.34;
    const dropSpanY = r * 1.12;
    ctx.lineWidth = Math.max(0.7, (isFront ? 1.35 : 1.0) * sizeFactor);

    if (calmMotion) {
      ctx.strokeStyle = RGBA_INK_456;
      if (!showSpec) {
        ctx.fillStyle = RGBA_CORRODE_480;
      }
      const dropDenom = dropCount + 0.5;
      for (let i = 0; i < dropCount; i += 1) {
        const phase = 0.22 + ((i + 0.5) / dropDenom) * 0.56;
        const side = i % 2 === 0 ? -1 : 1;
        const lane = i === 4 ? 0.48 : 0.66 + (i >> 1) * 0.19;
        const dx = cx + side * r * lane;
        const dy = dropBaseY + phase * dropSpanY;

        if (showSpec) {
          ctx.fillStyle = RGBA_CORRODE_480;
        }
        traceTeardropPrecomputed(
          ctx,
          dx,
          dy,
          tdTop,
          tdBot,
          tdMid,
          tdCpX1,
          tdCpY1,
          tdMidX,
          tdCpX2,
          hasQuadTo,
        );
        ctx.fill();
        ctx.stroke();

        // Bright jade specular pinpoint on upper-left of teardrop belly (omitted in dense 3+ or calm multi-status stacks)
        if (showSpec) {
          ctx.fillStyle = RGBA_JADE_456;
          ctx.beginPath();
          ctx.arc(dx - specOffX, dy + specOffY, specR, 0, TWO_PI);
          ctx.fill();
        }
      }
    } else {
      const animDropBase = animTime * 0.52;
      for (let i = 0; i < dropCount; i += 1) {
        const phase = wrap01(animDropBase + i / dropCount);
        const side = i % 2 === 0 ? -1 : 1;
        const lane = i === 4 ? 0.48 : 0.66 + (i >> 1) * 0.19;
        const dx = cx + side * r * lane;
        const dy = dropBaseY + phase * dropSpanY;
        const dropAlpha = 0.08 + 0.86 * Math.sin(phase * Math.PI);

        ctx.fillStyle = lookupAlpha(LUT_CLAN_CORRODE, dropAlpha);
        ctx.strokeStyle = lookupAlpha(LUT_INK_DEEP, dropAlpha * 0.95);
        traceTeardropPrecomputed(
          ctx,
          dx,
          dy,
          tdTop,
          tdBot,
          tdMid,
          tdCpX1,
          tdCpY1,
          tdMidX,
          tdCpX2,
          hasQuadTo,
        );
        ctx.fill();
        ctx.stroke();

        // Bright jade specular pinpoint on upper-left of teardrop belly (omitted in dense 3+ or calm multi-status stacks)
        if (showSpec) {
          ctx.fillStyle = lookupAlpha(LUT_JADE_BRIGHT, dropAlpha * 0.95);
          ctx.beginPath();
          ctx.arc(dx - specOffX, dy + specOffY, specR, 0, TWO_PI);
          ctx.fill();
        }
      }
    }
  }

  // 3. Small hollow rising venom bubbles
  if (bubbleCount > 0) {
    const bubbleBaseY = bodyBaseY - r * 0.12;
    const bubbleSpanY = r * 0.94;
    ctx.lineWidth = Math.max(0.65, (isFront ? 1.35 : 1.0) * sizeFactor);

    if (calmMotion) {
      ctx.strokeStyle = RGBA_CORRODE_450;
      if (showSpec) {
        ctx.fillStyle = RGBA_JADE_383;
      }
      const bubbleDenom = bubbleCount + 0.3;
      for (let i = 0; i < bubbleCount; i += 1) {
        const phase = 0.2 + ((i + 0.45) / bubbleDenom) * 0.62;
        const side = i % 2 === 0 ? 1 : -1;
        const bx = cx + side * r * (0.46 + i * 0.14);
        const by = bubbleBaseY - phase * bubbleSpanY;
        const br = safeRadius((isFront ? 2.6 + (i % 2) * 0.85 : 1.9 + (i % 2) * 0.55) * sizeFactor, 0.9);

        ctx.beginPath();
        ctx.arc(bx, by, br, 0, TWO_PI);
        ctx.stroke();

        // Tiny rim highlight glint on upper-left of hollow bubble (omitted in dense 3+ or calm multi-status stacks)
        if (showSpec) {
          ctx.beginPath();
          ctx.arc(bx - br * 0.35, by - br * 0.35, Math.max(0.5, br * 0.24), 0, TWO_PI);
          ctx.fill();
        }
      }
    } else {
      const animBubbleBase = animTime * 0.42;
      const animWobbleBase = animTime * 3.8;
      const wobbleScale = r * 0.055;
      for (let i = 0; i < bubbleCount; i += 1) {
        const phase = wrap01(animBubbleBase + i * 0.37 + 0.18);
        const side = i % 2 === 0 ? 1 : -1;
        const wobble = Math.sin(animWobbleBase + i * 2.1) * wobbleScale;
        const bx = cx + side * r * (0.46 + i * 0.14) + wobble;
        const by = bubbleBaseY - phase * bubbleSpanY;
        const br = safeRadius((isFront ? 2.6 + (i % 2) * 0.85 : 1.9 + (i % 2) * 0.55) * sizeFactor, 0.9);
        const bAlpha = 0.08 + 0.78 * Math.sin(phase * Math.PI);

        ctx.strokeStyle = lookupAlpha(LUT_CLAN_CORRODE, bAlpha);
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, TWO_PI);
        ctx.stroke();

        // Tiny rim highlight glint on upper-left of hollow bubble (omitted in dense 3+ or calm multi-status stacks)
        if (showSpec) {
          ctx.fillStyle = lookupAlpha(LUT_JADE_BRIGHT, bAlpha * 0.85);
          ctx.beginPath();
          ctx.arc(bx - br * 0.35, by - br * 0.35, Math.max(0.5, br * 0.24), 0, TWO_PI);
          ctx.fill();
        }
      }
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
  outerFill: string,
  coreFill: string,
  hasQuadTo: boolean,
): void {
  const tipX = ax + lean * fw * 0.48 + sway;
  const tipY = ay - fh;
  const fw75 = fw * 0.75;
  const fw118 = fw * 1.18;

  // Outer curling flame tongue (PALETTE.elFire + hoisted inkDeep outline; attenuated in calmMotion)
  ctx.beginPath();
  ctx.moveTo(ax - fw75, ay);
  if (hasQuadTo) {
    ctx.quadraticCurveTo(ax - fw118, ay - fh * 0.44, tipX, tipY);
    ctx.quadraticCurveTo(ax + fw118 + sway * 0.45, ay - fh * 0.36, ax + fw75, ay);
    ctx.quadraticCurveTo(ax, ay + fw * 0.42, ax - fw75, ay);
  } else {
    ctx.lineTo(ax - fw118, ay - fh * 0.44);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(ax + fw118 + sway * 0.45, ay - fh * 0.36);
    ctx.lineTo(ax + fw75, ay);
    ctx.lineTo(ax, ay + fw * 0.42);
    ctx.lineTo(ax - fw75, ay);
  }
  ctx.closePath();
  ctx.fillStyle = outerFill;
  ctx.fill();
  ctx.stroke();

  // Hot luminous inner flame core (PALETTE.amberBright; attenuated in calmMotion)
  const fw38 = fw * 0.38;
  const fw54 = fw * 0.54;
  const baseCoreY = ay - fh * 0.04;
  ctx.beginPath();
  ctx.moveTo(ax - fw38, baseCoreY);
  if (hasQuadTo) {
    ctx.quadraticCurveTo(
      ax - fw54,
      ay - fh * 0.34,
      ax + lean * fw * 0.22 + sway * 0.62,
      ay - fh * 0.64,
    );
    ctx.quadraticCurveTo(ax + fw54 + sway * 0.28, ay - fh * 0.28, ax + fw38, baseCoreY);
  } else {
    ctx.lineTo(ax - fw54, ay - fh * 0.34);
    ctx.lineTo(ax + lean * fw * 0.22 + sway * 0.62, ay - fh * 0.64);
    ctx.lineTo(ax + fw54 + sway * 0.28, ay - fh * 0.28);
    ctx.lineTo(ax + fw38, baseCoreY);
  }
  ctx.closePath();
  ctx.fillStyle = coreFill;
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
  joinIsMiter: boolean,
  hasQuadTo: boolean,
): boolean {
  // 1. Bold upward-curling flame tongues (capped to 3 in 3-status dense stacks, 2 in 4+ stacks)
  const tongueCount = veryDense
    ? 2
    : dense
      ? Math.min(3, Math.max(2, stackCount(emberStacks, 3)))
      : Math.min(4, Math.max(2, stackCount(emberStacks, 4)));
  const outlineW = Math.max(0.75, (isFront ? 1.55 : 1.15) * sizeFactor);
  if (joinIsMiter) {
    ctx.lineJoin = 'round';
  }
  ctx.strokeStyle = calmMotion ? RGBA_INK_62 : RGBA_INK_92;
  ctx.lineWidth = outlineW;
  const outerFill = calmMotion ? RGBA_FIRE_52 : RGBA_FIRE_92;
  const coreFill = calmMotion ? RGBA_AMBER_BRIGHT_55 : RGBA_AMBER_BRIGHT_95;
  const swayScale = r * 0.07;

  for (let i = 0; i < tongueCount; i += 1) {
    const isOuter = i < 2;
    const side = i % 2 === 0 ? -1 : 1;
    const ax = cx + side * r * (isOuter ? 0.72 : 0.44);
    const ay = bodyBaseY + (isOuter ? -r * 0.05 : r * 0.02);
    const fw = safeRadius(r * (isOuter ? 0.175 : 0.145));
    const baseH = r * (isOuter ? 0.56 : 0.46);
    const hScale = calmMotion ? 1 : 0.92 + 0.14 * Math.sin(animTime * 5.4 + i * 2.1);
    const sway = calmMotion ? 0 : Math.sin(animTime * 6.2 + i * 1.7) * swayScale;
    drawFlameTongue(
      ctx,
      ax,
      ay,
      fw,
      safeRadius(baseH * hScale, 0.8),
      side,
      sway,
      outerFill,
      coreFill,
      hasQuadTo,
    );
  }

  // 2. Rising angular diamond cinders drifting skyward (trimmed under calmMotion && activeCount >= 2 or veryDense 4+ stacks)
  const rawCinders = Math.max(stackCount(emberStacks, 5), Math.ceil(emberBonusPct / 12));
  const cinderCount = calmTrim || veryDense ? 0 : dense ? 2 : Math.min(5, Math.max(2, rawCinders));
  if (cinderCount <= 0) {
    return false;
  }
  const sz = safeRadius((isFront ? 4.0 : 2.8) * sizeFactor);
  const diamondW = sz * 0.72;
  const diamondH = sz * 1.32;
  ctx.lineWidth = Math.max(0.55, (isFront ? 0.95 : 0.75) * sizeFactor);
  ctx.lineJoin = 'miter';

  const maxCinderY = cy - r * 0.4;
  const cinderBaseY = bodyBaseY - r * 0.16;
  const cinderSpanY = r * 0.92;
  const halfSpanIdx = (cinderCount - 1) * 0.5;
  const spreadScale = r * 0.62;

  if (calmMotion) {
    ctx.strokeStyle = RGBA_INK_374;
    const cinderDenom = cinderCount + 0.4;
    for (let i = 0; i < cinderCount; i += 1) {
      const phase = 0.18 + ((i + 0.4) / cinderDenom) * 0.66;
      const spread = ((i - halfSpanIdx) / halfSpanIdx) * spreadScale;
      const ex = cx + spread;
      const ey = Math.max(maxCinderY, cinderBaseY - phase * cinderSpanY);

      ctx.fillStyle = i % 2 === 0 ? RGBA_AMBER_BRIGHT_480 : RGBA_EMBER_480;
      traceDiamond(ctx, ex, ey, diamondW, diamondH);
      ctx.fill();
      ctx.stroke();
    }
  } else {
    const animCinderBase = animTime * 0.72;
    const animDriftBase = animTime * 4.8;
    const driftScale = r * 0.065;
    for (let i = 0; i < cinderCount; i += 1) {
      const phase = wrap01(animCinderBase + i / cinderCount);
      const spread = ((i - halfSpanIdx) / halfSpanIdx) * spreadScale;
      const drift = Math.sin(animDriftBase + i * 1.9) * driftScale;
      const ex = cx + spread + drift;
      const ey = Math.max(maxCinderY, cinderBaseY - phase * cinderSpanY);
      const fadeIn = phase < 0.14 ? phase / 0.14 : 1;
      const alpha = clamp(0.08 + 0.86 * fadeIn * (1 - phase * 0.9), 0.08, 0.94);

      ctx.fillStyle = lookupAlpha(i % 2 === 0 ? LUT_AMBER_BRIGHT : LUT_CLAN_EMBER, alpha);
      ctx.strokeStyle = lookupAlpha(LUT_INK_DEEP, alpha * 0.78);
      traceDiamond(ctx, ex, ey, diamondW, diamondH);
      ctx.fill();
      ctx.stroke();
    }
  }
  return true;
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
  joinIsMiter: boolean,
): boolean {
  const pips = stackCount(sealStacks, dense ? 3 : 5);
  if (pips <= 0) {
    return joinIsMiter;
  }
  const calmDense = calmMotion && dense;
  const pipSize = Math.max(3.0, (isFront ? 8.5 : 6.0) * sizeFactor);
  const halfPip = pipSize * 0.5;
  const safeHalfPip = safeRadius(halfPip);
  const safeChamfer = clamp(pipSize * 0.22, 0, safeHalfPip * 0.48);
  const stepX = pipSize * 1.56;
  const arcSpanRx = Math.max(1, size * 0.48);
  const arcDipRy = size * (isFront ? 0.1 : 0.072);
  const baseY = plinthY - (isFront ? 4.5 : 3.2) * sizeFactor;
  const fillColor = sealSlow > 0 ? PALETTE.amberBright : PALETTE.clanSeal;
  const tabletFillStyle = calmDense ? (sealSlow > 0 ? RGBA_AMBER_BRIGHT_80 : RGBA_CLAN_SEAL_80) : fillColor;
  const tabletInkStyle = calmDense ? RGBA_INK_80 : PALETTE.inkDeep;
  const frameW = Math.max(0.75, (isFront ? 1.5 : 1.15) * sizeFactor);
  const glyphW = Math.max(0.6, (isFront ? 1.25 : 0.95) * sizeFactor);
  const glyphHalf = halfPip * 0.46;
  const specFar = halfPip * 0.52;
  const specNear = halfPip * 0.22;
  const specW = Math.max(0.55, glyphW * 0.85);
  const halfPips = (pips - 1) * 0.5;

  if (!joinIsMiter) {
    ctx.lineJoin = 'miter';
  }
  ctx.fillStyle = tabletFillStyle;
  if (dense) {
    ctx.strokeStyle = tabletInkStyle;
  }

  for (let i = 0; i < pips; i += 1) {
    const dx = (i - halfPips) * stepX;
    const norm = clamp(dx / arcSpanRx, -0.92, 0.92);
    const py = baseY + Math.sqrt(Math.max(0, 1 - norm * norm)) * arcDipRy;
    const px = plinthX + dx;

    // Chamfered jade-gold seal tablet body + crisp inkDeep frame
    traceChamferSquarePrecomputed(ctx, px, py, safeHalfPip, safeChamfer);
    ctx.fill();
    if (!dense) {
      ctx.strokeStyle = tabletInkStyle;
    }
    ctx.lineWidth = frameW;
    ctx.stroke();

    // Inner carved vertical seal glyph bar (inherits PALETTE.inkDeep from frame stroke)
    ctx.lineWidth = glyphW;
    ctx.beginPath();
    ctx.moveTo(px, py - glyphHalf);
    ctx.lineTo(px, py + glyphHalf);
    ctx.stroke();

    // Top-left carved jade specular tick (omitted in dense 3+ multi-status stacks)
    if (!dense) {
      ctx.strokeStyle = PALETTE.jadeBright;
      ctx.lineWidth = specW;
      ctx.beginPath();
      ctx.moveTo(px - specFar, py - specNear);
      ctx.lineTo(px - specNear, py - specFar);
      ctx.stroke();
    }
  }
  return true;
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
  joinIsMiter: boolean,
): void {
  const barY = cy + r * 0.26;
  const halfSpan = r * 0.86;
  const crossDy = r * 0.068;

  const inkBarW = Math.max(1.4, (isFront ? 5.0 : 3.6) * sizeFactor);
  const coralBarW = Math.max(0.9, (isFront ? 2.4 : 1.7) * sizeFactor);
  const amberCoreW = Math.max(0.55, (isFront ? 1.0 : 0.75) * sizeFactor);

  ctx.lineCap = 'square';
  if (!joinIsMiter) {
    ctx.lineJoin = 'miter';
  }

  // Crossed horizontal restraint bar segments (softened in dense 3+ stacks to keep silhouette clear)
  ctx.strokeStyle = dense ? RGBA_INK_68 : RGBA_INK_92;
  ctx.lineWidth = inkBarW;
  ctx.beginPath();
  ctx.moveTo(cx - halfSpan, barY - crossDy);
  ctx.lineTo(cx + halfSpan, barY + crossDy);
  ctx.moveTo(cx - halfSpan, barY + crossDy);
  ctx.lineTo(cx + halfSpan, barY - crossDy);
  ctx.stroke();

  ctx.strokeStyle = dense ? RGBA_CORAL_72 : RGBA_CORAL_90;
  ctx.lineWidth = coralBarW;
  ctx.beginPath();
  ctx.moveTo(cx - halfSpan, barY - crossDy);
  ctx.lineTo(cx + halfSpan, barY + crossDy);
  ctx.moveTo(cx - halfSpan, barY + crossDy);
  ctx.lineTo(cx + halfSpan, barY - crossDy);
  ctx.stroke();

  ctx.strokeStyle = calmMotion
    ? dense
      ? RGBA_AMBER_PRIMARY_630
      : RGBA_AMBER_PRIMARY_830
    : lookupAlpha(
        LUT_AMBER_PRIMARY,
        dense
          ? 0.56 + 0.14 * (0.5 + 0.5 * Math.sin(animTime * 3.2))
          : 0.74 + 0.18 * (0.5 + 0.5 * Math.sin(animTime * 3.2)),
      );
  ctx.lineWidth = amberCoreW;
  const innerSpan = halfSpan * 0.92;
  const innerDy = crossDy * 0.92;
  ctx.beginPath();
  ctx.moveTo(cx - innerSpan, barY - innerDy);
  ctx.lineTo(cx + innerSpan, barY + innerDy);
  ctx.moveTo(cx - innerSpan, barY + innerDy);
  ctx.lineTo(cx + innerSpan, barY - innerDy);
  ctx.stroke();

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
    ctx.fillStyle = RGBA_INK_74;
    ctx.fill();
    ctx.strokeStyle = RGBA_CORAL_78;
    ctx.lineWidth = claspStrokeW;
    ctx.stroke();

    ctx.fillStyle = RGBA_AMBER_PRIMARY_82;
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

  ctx.strokeStyle = PALETTE.dangerCoral;
  ctx.lineWidth = claspStrokeW;
  const rivetOffY = claspHalfH * 0.48;

  for (let side = -1; side <= 1; side += 2) {
    const lx = cx + side * halfSpan;
    ctx.beginPath();
    ctx.moveTo(lx - claspHalfW, barY - claspHalfH);
    ctx.lineTo(lx + claspHalfW, barY - claspHalfH);
    ctx.lineTo(lx + claspHalfW, barY + claspHalfH);
    ctx.lineTo(lx - claspHalfW, barY + claspHalfH);
    ctx.closePath();
    ctx.fillStyle = RGBA_INK_94;
    ctx.fill();
    ctx.stroke();

    // Top & bottom amber rivets on each lock clasp
    ctx.fillStyle = PALETTE.amberPrimary;
    ctx.beginPath();
    ctx.arc(lx, barY - rivetOffY, rivetR, 0, TWO_PI);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(lx, barY + rivetOffY, rivetR, 0, TWO_PI);
    ctx.fill();
  }

  // Center lock junction seal square + central amber rivet
  ctx.beginPath();
  ctx.moveTo(cx - midHalf, barY - midHalf);
  ctx.lineTo(cx + midHalf, barY - midHalf);
  ctx.lineTo(cx + midHalf, barY + midHalf);
  ctx.lineTo(cx - midHalf, barY + midHalf);
  ctx.closePath();
  ctx.fillStyle = RGBA_INK_95;
  ctx.fill();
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
  capIsRound: boolean,
  joinIsMiter: boolean,
  hasGlobalAlpha: boolean,
  baseGlobalAlpha: number,
): void {
  const pinch = calmMotion ? 0 : Math.sin(animTime * 4.0) * (r * 0.045);
  const centerY = cy - r * 0.04;
  const wx = r * 0.24;
  const wy = r * 0.27;
  const wy30 = wy * 0.3;
  const wy20 = wy * 0.2;
  const backW = Math.max(1.4, (isFront ? 4.8 : 3.4) * sizeFactor);
  const coralW = Math.max(0.9, (isFront ? 2.4 : 1.7) * sizeFactor);
  const echoBackW = Math.max(1.0, (isFront ? 3.2 : 2.3) * sizeFactor);
  const echoCoralW = Math.max(0.7, (isFront ? 1.55 : 1.15) * sizeFactor);

  const calmDense = calmMotion && dense;
  if (calmDense && hasGlobalAlpha) {
    // Attenuate composite chevron alpha to <= 0.82 (0.96 * 0.85 = 0.816) without altering stroke palette token
    ctx.globalAlpha = clamp(baseGlobalAlpha * 0.85, 0, 1);
  }

  if (!joinIsMiter) {
    ctx.lineJoin = 'miter';
  }
  if (capIsRound) {
    ctx.lineCap = 'square';
  }

  const inkBackStyle = calmDense ? RGBA_INK_78 : RGBA_INK_92;
  const outerCoralStyle = vulnerableStacks >= 2 ? RGBA_CORAL_92 : RGBA_CORAL_72;
  const tipOffset = r * 0.74 - pinch;
  const outerStep = r * 0.17;
  const owx = wx * 0.65;
  const owy = wy * 0.62;

  // Left (dir = +1, `>` pointing inward right) and Right (dir = -1, `<` pointing inward left)
  for (let dir = -1; dir <= 1; dir += 2) {
    const tipX = cx - dir * tipOffset;
    const dwx = dir * wx;

    // Primary sharp jagged armor-breach chevron
    ctx.beginPath();
    ctx.moveTo(tipX - dwx, centerY - wy);
    ctx.lineTo(tipX - dwx * 0.36, centerY - wy30);
    ctx.lineTo(tipX - dwx * 0.58, centerY - wy20);
    ctx.lineTo(tipX, centerY);
    ctx.lineTo(tipX - dwx * 0.58, centerY + wy20);
    ctx.lineTo(tipX - dwx * 0.36, centerY + wy30);
    ctx.lineTo(tipX - dwx, centerY + wy);

    ctx.strokeStyle = inkBackStyle;
    ctx.lineWidth = backW;
    ctx.stroke();

    ctx.strokeStyle = RGBA_CORAL_96;
    ctx.lineWidth = coralW;
    ctx.stroke();

    // Secondary crisp outer breach chevron reinforcing split-armor silhouette (trimmed in dense 3+ stacks)
    if (!dense) {
      const outerTipX = tipX - dir * outerStep;
      const dowx = dir * owx;
      ctx.beginPath();
      ctx.moveTo(outerTipX - dowx, centerY - owy);
      ctx.lineTo(outerTipX, centerY);
      ctx.lineTo(outerTipX - dowx, centerY + owy);

      ctx.strokeStyle = RGBA_INK_85;
      ctx.lineWidth = echoBackW;
      ctx.stroke();

      ctx.strokeStyle = outerCoralStyle;
      ctx.lineWidth = echoCoralW;
      ctx.stroke();
    }
  }

  if (calmDense && hasGlobalAlpha) {
    ctx.globalAlpha = baseGlobalAlpha;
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
  capIsRound: boolean,
  joinIsMiter: boolean,
  hasEllipse: boolean,
  hasSetLineDash: boolean,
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

  if (!capIsRound) {
    ctx.lineCap = 'round';
  }
  if (!joinIsMiter) {
    ctx.lineJoin = 'miter';
  }

  // 1. Fractured split amethyst crown arcs (deliberate gap at top apex)
  const calmDense = calmMotion && dense;
  const leftStart = Math.PI * 1.08;
  const leftEnd = Math.PI * 1.43;
  const rightStart = Math.PI * 1.57;
  const rightEnd = Math.PI * 1.92;

  // High-contrast dark inkDeep halo backing
  ctx.strokeStyle = calmDense ? RGBA_INK_74 : RGBA_INK_88;
  ctx.lineWidth = haloW;
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, leftStart, leftEnd, hasEllipse);
  ctx.stroke();
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, rightStart, rightEnd, hasEllipse);
  ctx.stroke();

  // Primary amethyst crown arcs
  ctx.strokeStyle = (calmDense ? RGBA_WEAKNESS_ARC_CALM_DENSE : RGBA_WEAKNESS_ARC_NORMAL)[stacks - 1] ?? PALETTE.weaknessViolet;
  ctx.lineWidth = mainW;
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, leftStart, leftEnd, hasEllipse);
  ctx.stroke();
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, rightStart, rightEnd, hasEllipse);
  ctx.stroke();

  // At >= 3 stacks, reinforce fracture severity with an inner dashed amethyst arc (trimmed in dense 3+ stacks)
  if (stacks >= 3 && !dense) {
    ctx.strokeStyle = RGBA_WEAKNESS_INNER_ARC[stacks - 1] ?? PALETTE.weaknessViolet;
    ctx.lineWidth = Math.max(0.7, (isFront ? 1.35 : 1.0) * sizeFactor);
    if (hasSetLineDash) {
      ctx.setLineDash(DASH_WEAKNESS_CROWN);
    }
    traceEllipseArc(
      ctx,
      cx,
      arcCenterY + (isFront ? 3.5 : 2.5) * sizeFactor,
      crownRx * 0.82,
      crownRy * 0.76,
      Math.PI * 1.14,
      Math.PI * 1.86,
      hasEllipse,
    );
    ctx.stroke();
    if (hasSetLineDash) {
      ctx.setLineDash(DASH_EMPTY);
    }
  }

  // 2. min(5, weakness) crisp downward-pointing fracture chevrons (`▼`)
  const cw = Math.max(2.0, (isFront ? 4.5 : 3.3) * sizeFactor * (0.9 + intensity * 0.2));
  const ch = Math.max(2.4, (isFront ? 5.4 : 3.9) * sizeFactor * (0.9 + intensity * 0.2));
  const chevStrokeW = Math.max(0.8, (isFront ? 1.7 : 1.25) * sizeFactor);
  const chevLift = (isFront ? 3.2 : 1.6) * sizeFactor;
  const chevCount = dense ? Math.min(3, stacks) : stacks;
  const chevCos = WEAKNESS_CHEV_COS[chevCount] ?? DASH_EMPTY;
  const chevSin = WEAKNESS_CHEV_SIN[chevCount] ?? DASH_EMPTY;
  const chevRx = crownRx * 0.9;
  const chevRy = crownRy * 1.18;
  const ch52 = ch * 0.52;
  const ch10 = ch * 0.1;
  const ch72 = ch * 0.72;

  ctx.fillStyle = calmDense ? RGBA_WEAKNESS_82 : (RGBA_WEAKNESS_CHEVRON_NORMAL[stacks - 1] ?? PALETTE.weaknessViolet);
  ctx.strokeStyle = calmDense ? RGBA_INK_78 : RGBA_INK_95;
  ctx.lineWidth = chevStrokeW;

  if (dense) {
    ctx.beginPath();
    for (let k = 0; k < chevCount; k += 1) {
      const vx = cx + (chevCos[k] ?? 0) * chevRx;
      const vy = arcCenterY + (chevSin[k] ?? -1) * chevRy - chevLift;

      ctx.moveTo(vx - cw, vy - ch52);
      ctx.lineTo(vx, vy - ch10);
      ctx.lineTo(vx + cw, vy - ch52);
      ctx.lineTo(vx, vy + ch72);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
    return;
  }

  for (let k = 0; k < chevCount; k += 1) {
    const vx = cx + (chevCos[k] ?? 0) * chevRx;
    const vy = arcCenterY + (chevSin[k] ?? -1) * chevRy - chevLift;

    ctx.beginPath();
    ctx.moveTo(vx - cw, vy - ch52);
    ctx.lineTo(vx, vy - ch10);
    ctx.lineTo(vx + cw, vy - ch52);
    ctx.lineTo(vx, vy + ch72);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

export function drawUnitStatusAuras(
  ctx: CanvasRenderingContext2D,
  input: UnitStatusAuraInput,
): void {
  if (!ctx || !input) {
    return;
  }
  const cx = input.x;
  const cy = input.y;
  const size = input.size;
  const reach = size * 2;
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    typeof size !== 'number' ||
    !(size > 0 && size < Infinity) ||
    !Number.isFinite(reach) ||
    !Number.isFinite(cx + reach) ||
    !Number.isFinite(cx - reach) ||
    !Number.isFinite(cy + reach) ||
    !Number.isFinite(cy - reach)
  ) {
    return;
  }

  const layer: StatusAuraLayer = input.layer ?? 'all';
  const drawUnderlay = layer !== 'overlay';
  const drawOverlay = layer !== 'underlay';
  const t = input.clanTelemetry;
  const statuses = input.statuses;
  const hasStatusList = statuses !== undefined && Array.isArray(statuses) && statuses.length > 0;

  // Underlay-only fast path: return immediately with 0 ctx calls and skip irrelevant overlay
  // telemetry/status fields when a unit has 0 underlay visuals (e.g. shield/weakness/echo/vulnerable-only).
  if (!drawOverlay) {
    let hasCorrode = t != null && isPosFinite(t.corrodeStacks);
    const hasSealSlow = t != null && isPosFinite(t.sealSlow);
    let hasEmber = t != null && (isPosFinite(t.emberStacks) || isPosFinite(t.emberBonusPct));

    let stSeal = false;
    let stEcho = false;
    let stWeakness = false;
    let stVulnerable = false;
    let stChargeLock = false;

    if (hasStatusList) {
      for (let i = 0; i < statuses.length; i += 1) {
        const st = statuses[i];
        if (st == null || !isPosFinite(st.stacks)) {
          continue;
        }
        switch (st.id) {
          case 'corrode':
            hasCorrode = true;
            break;
          case 'ember':
            hasEmber = true;
            break;
          case 'seal':
            stSeal = true;
            break;
          case 'echo':
          case 'pending_echo':
            stEcho = true;
            break;
          case 'weakness':
            stWeakness = true;
            break;
          case 'vulnerable':
            stVulnerable = true;
            break;
          case 'charge_lock':
            stChargeLock = true;
            break;
          default:
            break;
        }
      }
    }

    if (!hasEmber && !hasCorrode && !hasSealSlow) {
      return;
    }

    // Only drawEmberPlinthHalo depends on dense (activeCount >= 3).
    let dense = false;
    if (hasEmber) {
      let activeCount = 1 + (hasCorrode ? 1 : 0);
      if (hasSealSlow || stSeal || (t != null && isPosFinite(t.sealStacks))) {
        activeCount += 1;
      }
      if (activeCount < 3 && isPosFinite(input.shield)) {
        activeCount += 1;
      }
      if (activeCount < 3 && (stWeakness || isPosFinite(input.weakness))) {
        activeCount += 1;
      }
      if (
        activeCount < 3 &&
        (stEcho || (t != null && (isPosFinite(t.echoStacks) || isPosFinite(t.pendingEcho))))
      ) {
        activeCount += 1;
      }
      if (activeCount < 3 && stVulnerable) {
        activeCount += 1;
      }
      if (activeCount < 3 && stChargeLock) {
        activeCount += 1;
      }
      dense = activeCount >= 3;
    }

    const bodyBaseY = cy + size * 0.37;
    const plinthX =
      Number.isFinite(input.plinthX) &&
      Number.isFinite(input.plinthX + reach) &&
      Number.isFinite(input.plinthX - reach)
        ? input.plinthX
        : cx;
    const plinthY =
      Number.isFinite(input.plinthY) &&
      Number.isFinite(input.plinthY + reach) &&
      Number.isFinite(input.plinthY - reach)
        ? input.plinthY
        : bodyBaseY;
    const isFront = Boolean(input.isFront);
    const calmMotion = Boolean(input.reducedMotion) || Boolean(input.reducedStimulus);
    const rawAnim = Number.isFinite(input.animTimeSec) ? input.animTimeSec : 0;
    const animTime = Math.abs(rawAnim) > 1e6 ? rawAnim % 1e6 : rawAnim;
    const sizeFactor = clamp(size / (isFront ? 128 : 86), 0.35, 1.8);
    const hasSetLineDash = typeof ctx.setLineDash === 'function';
    const hasEllipse = typeof ctx.ellipse === 'function';

    ctx.save();
    try {
      const rawAlpha = ctx.globalAlpha;
      if (typeof rawAlpha === 'number' && !(rawAlpha >= 0 && rawAlpha <= 1)) {
        ctx.globalAlpha = Number.isFinite(rawAlpha) ? (rawAlpha < 0 ? 0 : 1) : 1;
      }
      if (hasSetLineDash) {
        ctx.setLineDash(DASH_EMPTY);
      }
      const rawDashOffset = ctx.lineDashOffset;
      if (typeof rawDashOffset === 'number' && rawDashOffset !== 0) {
        ctx.lineDashOffset = 0;
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.miterLimit = 3;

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
          hasEllipse,
        );
      }
      if (hasCorrode) {
        drawCorrodePlinthArc(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          hasEllipse,
          hasSetLineDash,
        );
      }
      if (hasSealSlow) {
        drawSealSlowShackle(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          animTime,
          calmMotion,
          hasEllipse,
          hasSetLineDash,
        );
      }
    } finally {
      try {
        if (hasSetLineDash) {
          ctx.setLineDash(DASH_EMPTY);
        }
      } finally {
        ctx.restore();
      }
    }
    return;
  }

  // Resolve all 8 status quantities into stack-local scalars (zero heap allocations).
  const shield = safeNonNeg(input.shield);
  let corrodeStacks = t != null ? safeNonNeg(t.corrodeStacks) : 0;
  let sealStacks = t != null ? safeNonNeg(t.sealStacks) : 0;
  const sealSlow = t != null ? safeNonNeg(t.sealSlow) : 0;
  let echoStacks = t != null ? safeNonNeg(t.echoStacks) : 0;
  let pendingEcho = t != null ? safeNonNeg(t.pendingEcho) : 0;
  let emberStacks = t != null ? safeNonNeg(t.emberStacks) : 0;
  const emberBonusPct = t != null ? safeNonNeg(t.emberBonusPct) : 0;
  let weakness = safeNonNeg(input.weakness);
  let vulnerableStacks = 0;
  let chargeLockStacks = 0;

  if (hasStatusList) {
    let stCorrode = 0;
    let stSeal = 0;
    let stEcho = 0;
    let stPendingEcho = 0;
    let stEmber = 0;
    let stWeakness = 0;
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (st == null) {
        continue;
      }
      const stacks = safeNonNeg(st.stacks);
      if (stacks <= 0) {
        continue;
      }
      switch (st.id) {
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

  const activeCount =
    (hasShield ? 1 : 0) +
    (hasCorrode ? 1 : 0) +
    (hasEmber ? 1 : 0) +
    (hasWeakness ? 1 : 0) +
    (hasVulnerable ? 1 : 0) +
    (hasChargeLock ? 1 : 0) +
    (hasSeal ? 1 : 0) +
    (hasEcho ? 1 : 0);

  if (activeCount === 0) {
    return;
  }

  const hasUnderlayVisual = hasEmber || hasCorrode || sealSlow > 0;
  const hasOverlayVisual =
    hasShield ||
    hasEcho ||
    hasCorrode ||
    hasEmber ||
    sealStacks > 0 ||
    hasChargeLock ||
    hasVulnerable ||
    hasWeakness;

  if (!(drawUnderlay && hasUnderlayVisual) && !hasOverlayVisual) {
    return;
  }

  const bodyBaseY = cy + size * 0.37;
  const plinthX =
    Number.isFinite(input.plinthX) &&
    Number.isFinite(input.plinthX + reach) &&
    Number.isFinite(input.plinthX - reach)
      ? input.plinthX
      : cx;
  const plinthY =
    Number.isFinite(input.plinthY) &&
    Number.isFinite(input.plinthY + reach) &&
    Number.isFinite(input.plinthY - reach)
      ? input.plinthY
      : bodyBaseY;
  const isFront = Boolean(input.isFront);
  const reducedMotion = Boolean(input.reducedMotion);
  const calmMotion = reducedMotion || Boolean(input.reducedStimulus);
  const dense = activeCount >= 3;
  const veryDense = activeCount >= 4;
  const calmTrim = calmMotion && activeCount >= 2;
  const heavyCalmTrim = calmMotion && veryDense;
  const reducedVeryDense = reducedMotion && veryDense;
  const rawAnim = Number.isFinite(input.animTimeSec) ? input.animTimeSec : 0;
  const animTime = Math.abs(rawAnim) > 1e6 ? rawAnim % 1e6 : rawAnim;
  const r = size * 0.46;
  const sizeFactor = clamp(size / (isFront ? 128 : 86), 0.35, 1.8);

  const hasSetLineDash = typeof ctx.setLineDash === 'function';
  const needsEllipse = (drawUnderlay && hasUnderlayVisual) || hasWeakness;
  const hasEllipse = needsEllipse && typeof ctx.ellipse === 'function';
  const hasQuadTo = (hasCorrode || hasEmber) && typeof ctx.quadraticCurveTo === 'function';

  ctx.save();
  try {
    const rawAlpha = ctx.globalAlpha;
    const hasGlobalAlpha = typeof rawAlpha === 'number';
    let baseGlobalAlpha = 1;
    if (hasGlobalAlpha) {
      if (!(rawAlpha >= 0 && rawAlpha <= 1)) {
        baseGlobalAlpha = Number.isFinite(rawAlpha) ? (rawAlpha < 0 ? 0 : 1) : 1;
        ctx.globalAlpha = baseGlobalAlpha;
      } else {
        baseGlobalAlpha = rawAlpha;
      }
    }
    if (hasSetLineDash) {
      ctx.setLineDash(DASH_EMPTY);
    }
    const rawDashOffset = ctx.lineDashOffset;
    if (typeof rawDashOffset === 'number' && rawDashOffset !== 0) {
      ctx.lineDashOffset = 0;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 3;

    let capIsRound = true;
    let joinIsMiter = false;

    // Back-to-front visual layering so stacked statuses remain crisp & distinct:

    // Layer 1 (underlay): Ground / plinth auras (anchored to stationary pedestal, drawn behind creature)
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
          hasEllipse,
        );
      }
      if (hasCorrode) {
        drawCorrodePlinthArc(
          ctx,
          plinthX,
          plinthY,
          size,
          sizeFactor,
          isFront,
          hasEllipse,
          hasSetLineDash,
        );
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
          hasEllipse,
          hasSetLineDash,
        );
      }
    }

    // Layer 2: Translucent hexagonal shield barrier behind crisp outer echo resonance arcs
    if (hasShield) {
      drawShieldBarrier(
        ctx,
        cx,
        cy,
        r,
        sizeFactor,
        isFront,
        shield,
        input.maxHp,
        animTime,
        calmMotion,
        dense,
        hasSetLineDash,
      );
      joinIsMiter = true;
    }
    if (hasEcho) {
      joinIsMiter = drawEchoAura(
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
        joinIsMiter,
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
        joinIsMiter,
        hasSetLineDash,
        hasQuadTo,
      );
      joinIsMiter = false;
    }
    if (hasEmber) {
      joinIsMiter = drawEmberFlamesAndCinders(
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
        joinIsMiter,
        hasQuadTo,
      );
    }

    // Layer 4: Foreground high-contrast tactical indicators
    if (sealStacks > 0) {
      joinIsMiter = drawSealTablets(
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
        joinIsMiter,
      );
    }
    if (hasChargeLock) {
      drawChargeLockSeal(
        ctx,
        cx,
        cy,
        r,
        sizeFactor,
        isFront,
        animTime,
        calmMotion,
        dense,
        joinIsMiter,
      );
      capIsRound = false;
      joinIsMiter = true;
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
        capIsRound,
        joinIsMiter,
        hasGlobalAlpha,
        baseGlobalAlpha,
      );
      capIsRound = false;
      joinIsMiter = true;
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
        capIsRound,
        joinIsMiter,
        hasEllipse,
        hasSetLineDash,
      );
    }
  } finally {
    // Ensure dash state is reset cleanly even on minimal mocks that don't snapshot lineDash.
    try {
      if (hasSetLineDash) {
        ctx.setLineDash(DASH_EMPTY);
      }
    } finally {
      ctx.restore();
    }
  }
}
