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
const HEX_COS: readonly number[] = [1, 0.5, -0.5, -1, -0.5, 0.5];
const HEX_SIN: readonly number[] = [
  0,
  0.8660254037844386,
  0.8660254037844386,
  0,
  -0.8660254037844386,
  -0.8660254037844386,
];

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

function safeSetLineDash(ctx: CanvasRenderingContext2D, segments: number[]): void {
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash(segments);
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
 * O(1) fast-path check allowing callers (e.g. ExploreScene) to skip units
 * that have zero active on-creature status visuals.
 */
export function hasVisibleStatusAura(
  input: Pick<UnitStatusAuraInput, 'shield' | 'weakness' | 'statuses' | 'clanTelemetry'>,
): boolean {
  if (!input) {
    return false;
  }
  if (safeNonNeg(input.shield) > 0 || safeNonNeg(input.weakness) > 0) {
    return true;
  }
  const t = input.clanTelemetry;
  if (t != null) {
    if (
      safeNonNeg(t.corrodeStacks) > 0 ||
      safeNonNeg(t.sealStacks) > 0 ||
      safeNonNeg(t.sealSlow) > 0 ||
      safeNonNeg(t.echoStacks) > 0 ||
      safeNonNeg(t.pendingEcho) > 0 ||
      safeNonNeg(t.emberStacks) > 0 ||
      safeNonNeg(t.emberBonusPct) > 0
    ) {
      return true;
    }
  }
  const statuses = input.statuses;
  if (Array.isArray(statuses)) {
    for (let i = 0; i < statuses.length; i += 1) {
      const st = statuses[i];
      if (st == null || safeNonNeg(st.stacks) <= 0) {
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
): void {
  const pulse = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 4.4);
  const ryScale = isFront ? 1 : 0.72;

  // Outer warm brazier glow
  ctx.fillStyle = withAlpha(PALETTE.clanEmber, 0.15 + 0.09 * pulse);
  traceEllipseArc(ctx, plinthX, plinthY, size * 0.5, size * 0.17 * ryScale, 0, TWO_PI);
  ctx.fill();

  // Inner hearth core glow (omitted in 3+ multi-status stacks to keep plinth crisp)
  if (!dense) {
    ctx.fillStyle = withAlpha(PALETTE.elFire, 0.14 + 0.08 * pulse);
    traceEllipseArc(ctx, plinthX, plinthY, size * 0.34, size * 0.11 * ryScale, 0, TWO_PI);
    ctx.fill();
  }

  // Warm front ember rim accent
  ctx.strokeStyle = withAlpha(PALETTE.amberPrimary, 0.44 + 0.18 * pulse);
  ctx.lineWidth = Math.max(0.6, (isFront ? 1.4 : 1.0) * sizeFactor);
  traceEllipseArc(ctx, plinthX, plinthY, size * 0.46, size * 0.15 * ryScale, 0.18, Math.PI - 0.18);
  ctx.stroke();
}

function drawCorrodePlinthArc(
  ctx: CanvasRenderingContext2D,
  plinthX: number,
  plinthY: number,
  size: number,
  sizeFactor: number,
  isFront: boolean,
): void {
  const ryScale = isFront ? 1 : 0.72;
  ctx.lineCap = 'round';
  ctx.strokeStyle = RGBA_CORRODE_78;
  ctx.lineWidth = Math.max(0.7, (isFront ? 2.2 : 1.5) * sizeFactor);
  safeSetLineDash(ctx, DASH_CORRODE_RING);
  traceEllipseArc(ctx, plinthX, plinthY, size * 0.52, size * 0.18 * ryScale, 0.22, Math.PI * 1.18);
  ctx.stroke();
  safeSetLineDash(ctx, DASH_EMPTY);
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
  const rx = size * 0.58;
  // Back-row tightens vertical radius so shackle clears drawBackFoeMiniPlate (pillY=384) by >= 4.5px
  const ry = size * (isFront ? 0.21 : 0.15);

  // Dark ink backing for crisp contrast over any stage floor
  ctx.strokeStyle = RGBA_INK_55;
  ctx.lineWidth = Math.max(1.2, (isFront ? 3.4 : 2.4) * sizeFactor);
  traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0, TWO_PI);
  ctx.stroke();

  // Pulsing dashed amber shackle ring
  ctx.strokeStyle = withAlpha(PALETTE.amberBright, 0.68 + 0.28 * pulse);
  ctx.lineWidth = Math.max(0.8, (isFront ? 2.0 : 1.4) * sizeFactor);
  safeSetLineDash(ctx, DASH_SEAL_SLOW);
  traceEllipseArc(ctx, plinthX, plinthY, rx, ry, 0, TWO_PI);
  ctx.stroke();
  safeSetLineDash(ctx, DASH_EMPTY);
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
  const echoRingStyles = calmDense ? RGBA_ECHO_RING_CALM_DENSE : RGBA_ECHO_RING_NORMAL;
  const pulse = calmMotion ? 0 : Math.sin(animTime * 3.4) * (2.6 * sizeFactor);
  ctx.lineCap = 'round';

  for (let i = 0; i < rings; i += 1) {
    const ringR = safeRadius(r * (0.96 + i * 0.14) + pulse);
    const arcSpan = Math.PI * (0.25 - i * 0.025);
    const lw = Math.max(0.7, (isFront ? 2.1 - i * 0.25 : 1.5 - i * 0.18) * sizeFactor);

    // Subtle dark ink halo on primary arc for instant legibility
    if (i === 0) {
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
    const primaryR = safeRadius(r * 0.96 + pulse);
    const arcSpan = Math.PI * 0.25;
    const cosA = Math.cos(arcSpan);
    const sinA = Math.sin(arcSpan);
    const nodePulse = calmMotion ? 1 : 0.9 + 0.18 * Math.sin(animTime * 5.2);
    const nodeR = safeRadius((isFront ? 3.6 : 2.6) * sizeFactor * nodePulse);

    ctx.lineJoin = 'miter';
    ctx.fillStyle = calmDense ? RGBA_JADE_80 : RGBA_JADE_95;
    ctx.strokeStyle = calmDense ? RGBA_INK_76 : RGBA_INK_88;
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
): void {
  const denom = Math.max(1, safeNonNeg(maxHp) * 0.45);
  const strength = clamp(shield / denom, 0.2, 1);
  const calmDense = calmMotion && dense;
  const shimmer = calmMotion ? 0.5 : 0.5 + 0.5 * Math.sin(animTime * 2.6);
  const breathScale = calmMotion ? 1 : 1 + Math.sin(animTime * 2.2) * 0.015;
  const hexR = safeRadius(r * 1.14 * breathScale);
  const innerR = safeRadius(hexR * 0.89);

  // 1. Translucent ice-jade hexagonal crystal dome fill
  ctx.fillStyle = withAlpha(PALETTE.elWater, 0.1 + strength * 0.08);
  traceHexagon(ctx, cx, cy, hexR);
  ctx.fill();

  // 2. Crisp outer hexagonal rim (PALETTE.elWater)
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'round';
  ctx.strokeStyle = withAlpha(
    PALETTE.elWater,
    calmDense ? 0.56 + strength * 0.2 : 0.64 + strength * 0.26 + shimmer * 0.06,
  );
  ctx.lineWidth = Math.max(0.8, (isFront ? 2.2 : 1.5) * sizeFactor);
  traceHexagon(ctx, cx, cy, hexR);
  ctx.stroke();

  // 3. Inner dashed hexagonal crystalline ring (PALETTE.jadeBright)
  ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.34 + strength * 0.22 + shimmer * 0.1);
  ctx.lineWidth = Math.max(0.6, (isFront ? 1.15 : 0.85) * sizeFactor);
  safeSetLineDash(ctx, DASH_SHIELD_FACET);
  traceHexagon(ctx, cx, cy, innerR);
  ctx.stroke();
  safeSetLineDash(ctx, DASH_EMPTY);

  // 4. Solid faceted highlight bevels on top-left (3->4->5) and bottom-right (0->1->2) edges
  ctx.strokeStyle = withAlpha(
    PALETTE.jadeBright,
    calmDense ? 0.6 + strength * 0.18 : 0.72 + strength * 0.2 + shimmer * 0.08,
  );
  ctx.lineWidth = Math.max(0.75, (isFront ? 1.7 : 1.2) * sizeFactor);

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

    // Compact colorblind-safe 135° diagonal shimmer hatch ticks (2 batched lines in dense 3+ stacks)
    ctx.strokeStyle = withAlpha(
      PALETTE.jadeBright,
      calmDense ? 0.52 + strength * 0.2 : 0.58 + strength * 0.24 + shimmer * 0.08,
    );
    ctx.lineWidth = Math.max(0.65, (isFront ? 1.45 : 1.05) * sizeFactor);
    ctx.beginPath();
    for (let k = 0; k < 2; k += 1) {
      const step = k * (innerR * 0.068);
      const hx = cx - innerR * 0.54 + step;
      const hy = cy - innerR * 0.62 + step;
      const hl = innerR * (0.115 - k * 0.01);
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

  // 5. Colorblind-safe 135° diagonal shimmer hatch ticks inside upper-left corner (ART.md §3.2)
  // Exact 135° lines satisfy dy = -dx (running bottom-left to top-right, tucked cleanly inside the upper-left corner).
  const hatchCount = strength >= 0.72 ? 4 : strength >= 0.38 ? 3 : 2;
  ctx.strokeStyle = withAlpha(PALETTE.jadeBright, 0.58 + strength * 0.24 + shimmer * 0.08);
  ctx.lineWidth = Math.max(0.65, (isFront ? 1.45 : 1.05) * sizeFactor);
  for (let k = 0; k < hatchCount; k += 1) {
    const step = k * (innerR * 0.068);
    const hx = cx - innerR * 0.54 + step;
    const hy = cy - innerR * 0.62 + step;
    const hl = innerR * (0.115 - k * 0.01);
    ctx.beginPath();
    ctx.moveTo(hx - hl, hy + hl);
    ctx.lineTo(hx + hl, hy - hl);
    ctx.stroke();
  }

  // 6. Six bright corner crystal nodes along hexagon vertices
  const nodeR = Math.max(1.2, (isFront ? 2.8 : 2.0) * sizeFactor * (0.85 + strength * 0.3));
  ctx.fillStyle = withAlpha(PALETTE.jadeBright, 0.8 + shimmer * 0.18);
  ctx.strokeStyle = RGBA_INK_78;
  ctx.lineWidth = Math.max(0.55, (isFront ? 1.0 : 0.8) * sizeFactor);
  for (let i = 0; i < 6; i += 1) {
    const vx = cx + (HEX_COS[i] ?? 0) * hexR;
    const vy = cy + (HEX_SIN[i] ?? 0) * hexR;
    traceDiamond(ctx, vx, vy, nodeR, nodeR);
    ctx.fill();
    ctx.stroke();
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
    safeSetLineDash(ctx, DASH_EMPTY);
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
  const dropR = Math.max(1.2, (isFront ? 4.4 : 3.0) * sizeFactor);
  const specR = Math.max(0.55, dropR * 0.28);
  const dropOutlineW = Math.max(0.7, (isFront ? 1.35 : 1.0) * sizeFactor);

  for (let i = 0; i < dropCount; i += 1) {
    const phase = calmMotion
      ? 0.22 + ((i + 0.5) / (dropCount + 0.5)) * 0.56
      : wrap01(animTime * 0.52 + i / dropCount);
    const side = i % 2 === 0 ? -1 : 1;
    const lane = i === 4 ? 0.48 : 0.66 + (i >> 1) * 0.19;
    const dx = cx + side * r * lane;
    const dy = cy - r * 0.34 + phase * (r * 1.12);
    const dropAlpha = calmMotion ? 0.48 : 0.08 + 0.86 * Math.sin(phase * Math.PI);

    ctx.fillStyle = withAlpha(PALETTE.clanCorrode, dropAlpha);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, dropAlpha * 0.95);
    ctx.lineWidth = dropOutlineW;
    traceTeardrop(ctx, dx, dy, dropR);
    ctx.fill();
    ctx.stroke();

    // Bright jade specular pinpoint on upper-left of teardrop belly (omitted in dense 3+ or calm multi-status stacks)
    if (!dense && !calmTrim) {
      ctx.fillStyle = withAlpha(PALETTE.jadeBright, dropAlpha * 0.95);
      ctx.beginPath();
      ctx.arc(dx - dropR * 0.28, dy + dropR * 0.14, specR, 0, TWO_PI);
      ctx.fill();
    }
  }

  // 3. Small hollow rising venom bubbles
  const bubbleStrokeW = Math.max(0.65, (isFront ? 1.35 : 1.0) * sizeFactor);
  for (let i = 0; i < bubbleCount; i += 1) {
    const phase = calmMotion
      ? 0.2 + ((i + 0.45) / (bubbleCount + 0.3)) * 0.62
      : wrap01(animTime * 0.42 + i * 0.37 + 0.18);
    const side = i % 2 === 0 ? 1 : -1;
    const wobble = calmMotion ? 0 : Math.sin(animTime * 3.8 + i * 2.1) * (r * 0.055);
    const bx = cx + side * r * (0.46 + i * 0.14) + wobble;
    const by = bodyBaseY - r * 0.12 - phase * (r * 0.94);
    const br = safeRadius((isFront ? 2.6 + (i % 2) * 0.85 : 1.9 + (i % 2) * 0.55) * sizeFactor, 0.9);
    const bAlpha = calmMotion ? 0.45 : 0.08 + 0.78 * Math.sin(phase * Math.PI);

    ctx.strokeStyle = withAlpha(PALETTE.clanCorrode, bAlpha);
    ctx.lineWidth = bubbleStrokeW;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, TWO_PI);
    ctx.stroke();

    // Tiny rim highlight glint on upper-left of hollow bubble (omitted in dense 3+ or calm multi-status stacks)
    if (!dense && !calmTrim) {
      ctx.fillStyle = withAlpha(PALETTE.jadeBright, bAlpha * 0.85);
      ctx.beginPath();
      ctx.arc(bx - br * 0.35, by - br * 0.35, Math.max(0.5, br * 0.24), 0, TWO_PI);
      ctx.fill();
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
  ctx.fillStyle = calmMotion ? RGBA_FIRE_52 : RGBA_FIRE_92;
  ctx.fill();
  ctx.strokeStyle = calmMotion ? RGBA_INK_62 : RGBA_INK_92;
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
  ctx.fillStyle = calmMotion ? RGBA_AMBER_BRIGHT_55 : RGBA_AMBER_BRIGHT_95;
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
  for (let i = 0; i < cinderCount; i += 1) {
    const phase = calmMotion
      ? 0.18 + ((i + 0.4) / (cinderCount + 0.4)) * 0.66
      : wrap01(animTime * 0.72 + i / cinderCount);
    const spread = ((i - (cinderCount - 1) * 0.5) / ((cinderCount - 1) * 0.5)) * (r * 0.62);
    const drift = calmMotion ? 0 : Math.sin(animTime * 4.8 + i * 1.9) * (r * 0.065);
    const ex = cx + spread + drift;
    const ey = Math.max(maxCinderY, bodyBaseY - r * 0.16 - phase * (r * 0.92));
    const fadeIn = phase < 0.14 ? phase / 0.14 : 1;
    const alpha = calmMotion
      ? 0.48
      : clamp(0.08 + 0.86 * fadeIn * (1 - phase * 0.9), 0.08, 0.94);

    ctx.fillStyle = withAlpha(i % 2 === 0 ? PALETTE.amberBright : PALETTE.clanEmber, alpha);
    ctx.strokeStyle = withAlpha(PALETTE.inkDeep, alpha * 0.78);
    ctx.lineWidth = cinderStrokeW;
    traceDiamond(ctx, ex, ey, sz * 0.72, sz * 1.32);
    ctx.fill();
    ctx.stroke();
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
  const fillColor = sealSlow > 0 ? PALETTE.amberBright : PALETTE.clanSeal;
  const tabletFillStyle = calmDense ? (sealSlow > 0 ? RGBA_AMBER_BRIGHT_80 : RGBA_CLAN_SEAL_80) : fillColor;
  const tabletInkStyle = calmDense ? RGBA_INK_80 : PALETTE.inkDeep;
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

  ctx.strokeStyle = withAlpha(
    PALETTE.amberPrimary,
    dense ? 0.56 + 0.14 * pulse : 0.74 + 0.18 * pulse,
  );
  ctx.lineWidth = amberCoreW;
  ctx.beginPath();
  ctx.moveTo(cx - halfSpan * 0.92, barY - crossDy * 0.92);
  ctx.lineTo(cx + halfSpan * 0.92, barY + crossDy * 0.92);
  ctx.moveTo(cx - halfSpan * 0.92, barY + crossDy * 0.92);
  ctx.lineTo(cx + halfSpan * 0.92, barY - crossDy * 0.92);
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
  ctx.fillStyle = RGBA_INK_95;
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
  const hasGlobalAlpha = typeof ctx.globalAlpha === 'number' && Number.isFinite(ctx.globalAlpha);
  const prevGlobalAlpha = hasGlobalAlpha ? ctx.globalAlpha : 1;
  if (calmDense && hasGlobalAlpha) {
    // Attenuate composite chevron alpha to <= 0.82 (0.96 * 0.85 = 0.816) without altering stroke palette token
    ctx.globalAlpha = clamp(prevGlobalAlpha * 0.85, 0, 1);
  }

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

    ctx.strokeStyle = calmDense ? RGBA_INK_78 : RGBA_INK_92;
    ctx.lineWidth = backW;
    ctx.stroke();

    ctx.strokeStyle = RGBA_CORAL_96;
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

      ctx.strokeStyle = RGBA_INK_85;
      ctx.lineWidth = echoBackW;
      ctx.stroke();

      ctx.strokeStyle = vulnerableStacks >= 2 ? RGBA_CORAL_92 : RGBA_CORAL_72;
      ctx.lineWidth = echoCoralW;
      ctx.stroke();
    }
  }

  if (calmDense && hasGlobalAlpha) {
    ctx.globalAlpha = prevGlobalAlpha;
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

  // High-contrast dark inkDeep halo backing
  ctx.strokeStyle = calmDense ? RGBA_INK_74 : RGBA_INK_88;
  ctx.lineWidth = haloW;
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, leftStart, leftEnd);
  ctx.stroke();
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, rightStart, rightEnd);
  ctx.stroke();

  // Primary amethyst crown arcs
  ctx.strokeStyle = (calmDense ? RGBA_WEAKNESS_ARC_CALM_DENSE : RGBA_WEAKNESS_ARC_NORMAL)[stacks - 1] ?? PALETTE.weaknessViolet;
  ctx.lineWidth = mainW;
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, leftStart, leftEnd);
  ctx.stroke();
  traceEllipseArc(ctx, cx, arcCenterY, crownRx, crownRy, rightStart, rightEnd);
  ctx.stroke();

  // At >= 3 stacks, reinforce fracture severity with an inner dashed amethyst arc (trimmed in dense 3+ stacks)
  if (stacks >= 3 && !dense) {
    ctx.strokeStyle = RGBA_WEAKNESS_INNER_ARC[stacks - 1] ?? PALETTE.weaknessViolet;
    ctx.lineWidth = Math.max(0.7, (isFront ? 1.35 : 1.0) * sizeFactor);
    safeSetLineDash(ctx, DASH_WEAKNESS_CROWN);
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
    safeSetLineDash(ctx, DASH_EMPTY);
  }

  // 2. min(5, weakness) crisp downward-pointing fracture chevrons (`▼`)
  const cw = Math.max(2.0, (isFront ? 4.5 : 3.3) * sizeFactor * (0.9 + intensity * 0.2));
  const ch = Math.max(2.4, (isFront ? 5.4 : 3.9) * sizeFactor * (0.9 + intensity * 0.2));
  const chevStrokeW = Math.max(0.8, (isFront ? 1.7 : 1.25) * sizeFactor);
  const chevLift = (isFront ? 3.2 : 1.6) * sizeFactor;
  const chevCount = dense ? Math.min(3, stacks) : stacks;
  const spanHalf = 0.26 + chevCount * 0.1;

  ctx.fillStyle = calmDense ? RGBA_WEAKNESS_82 : (RGBA_WEAKNESS_CHEVRON_NORMAL[stacks - 1] ?? PALETTE.weaknessViolet);
  ctx.strokeStyle = calmDense ? RGBA_INK_78 : RGBA_INK_95;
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
  const size = input.size;
  const reach = size * 2;
  if (
    !Number.isFinite(input.x) ||
    !Number.isFinite(input.y) ||
    !Number.isFinite(size) ||
    size <= 0 ||
    !Number.isFinite(reach) ||
    !Number.isFinite(input.x + reach) ||
    !Number.isFinite(input.x - reach) ||
    !Number.isFinite(input.y + reach) ||
    !Number.isFinite(input.y - reach)
  ) {
    return;
  }

  // Resolve all 8 status quantities into stack-local scalars (zero heap allocations).
  const shield = safeNonNeg(input.shield);
  const t = input.clanTelemetry;

  let corrodeStacks = safeNonNeg(t?.corrodeStacks);
  let sealStacks = safeNonNeg(t?.sealStacks);
  const sealSlow = safeNonNeg(t?.sealSlow);
  let echoStacks = safeNonNeg(t?.echoStacks);
  let pendingEcho = safeNonNeg(t?.pendingEcho);
  let emberStacks = safeNonNeg(t?.emberStacks);
  const emberBonusPct = safeNonNeg(t?.emberBonusPct);
  let weakness = safeNonNeg(input.weakness);
  let vulnerableStacks = 0;
  let chargeLockStacks = 0;

  const statuses = input.statuses;
  if (Array.isArray(statuses)) {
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

  const layer: StatusAuraLayer = input.layer ?? 'all';
  const drawUnderlay = layer !== 'overlay';
  const drawOverlay = layer !== 'underlay';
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

  if (!(drawUnderlay && hasUnderlayVisual) && !(drawOverlay && hasOverlayVisual)) {
    return;
  }

  const cx = input.x;
  const cy = input.y;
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

  ctx.save();
  try {
    if (typeof ctx.globalAlpha === 'number') {
      if (!Number.isFinite(ctx.globalAlpha)) {
        ctx.globalAlpha = 1;
      } else if (ctx.globalAlpha < 0 || ctx.globalAlpha > 1) {
        ctx.globalAlpha = clamp(ctx.globalAlpha, 0, 1);
      }
    }
    safeSetLineDash(ctx, DASH_EMPTY);
    if (typeof ctx.lineDashOffset === 'number') {
      ctx.lineDashOffset = 0;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 3;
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
    }

    if (drawOverlay) {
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
    }
  } finally {
    // Ensure dash state is reset cleanly even on minimal mocks that don't snapshot lineDash.
    safeSetLineDash(ctx, DASH_EMPTY);
    ctx.restore();
  }
}
