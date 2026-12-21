import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  STELE_LIMESTONE_COPING_LIGHT,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
  type FloorThemeSpec,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  EXPLORED_WALL_FOG_ALPHA,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawFloorCoupledSealPedestal,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Photometry, CIELAB & Machado 2009 Severity-1.0 CVD Utilities
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

const MACHADO_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

const ALL_19_FOREGROUNDS: readonly (readonly [string, Rgb])[] = [
  ['textPrimary', hexToRgb(PALETTE.textPrimary)],
  ['textSecondary', hexToRgb(PALETTE.textSecondary)],
  ['textMuted', hexToRgb(PALETTE.textMuted)],
  ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
  ['amberBright', hexToRgb(PALETTE.amberBright)],
  ['allyTeal', hexToRgb(PALETTE.allyTeal)],
  ['foeOchre', hexToRgb(PALETTE.foeOchre)],
  ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
  ['jadeBright', hexToRgb(PALETTE.jadeBright)],
  ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
  ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
  ['clanEcho', hexToRgb(PALETTE.clanEcho)],
  ['clanEmber', hexToRgb(PALETTE.clanEmber)],
  ['wallRimColor', hexToRgb(FLOOR_THEMES[2].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

const EXPECTED_COPING_LIGHT = '#96A882';

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function addLightRgb(bg: Rgb, light: Rgb, alpha: number): Rgb {
  return {
    r: Math.min(255, bg.r + light.r * alpha),
    g: Math.min(255, bg.g + light.g * alpha),
    b: Math.min(255, bg.b + light.b * alpha),
  };
}

function compositeRgbaOver(fg: Rgba, bg: Rgb): Rgb {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function parseColorStyle(style: string): Rgba | null {
  if (style.startsWith('#') && style.length === 7) {
    const rgb = hexToRgb(style);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
  if (m === null) {
    return null;
  }
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: Number(m[4]),
  };
}

function rgbToHsv(rgb: Rgb): { readonly hue: number; readonly satPct: number; readonly valPct: number } {
  const mx = Math.max(rgb.r, rgb.g, rgb.b);
  const mn = Math.min(rgb.r, rgb.g, rgb.b);
  const d = mx - mn;
  let hue = 0;
  if (d > 0) {
    if (mx === rgb.r) {
      hue = ((rgb.g - rgb.b) / d) % 6;
    } else if (mx === rgb.g) {
      hue = (rgb.b - rgb.r) / d + 2;
    } else {
      hue = (rgb.r - rgb.g) / d + 4;
    }
    hue *= 60;
    if (hue < 0) {
      hue += 360;
    }
  }
  const satPct = mx === 0 ? 0 : (d / mx) * 100;
  const valPct = (mx / 255) * 100;
  return { hue, satPct, valPct };
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function rgbToLab(rgb: Rgb): { readonly L: number; readonly a: number; readonly b: number } {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

function deltaERgb(a: Rgb, b: Rgb): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

// =============================================================================
// Exact Headless Canvas2D Geometry & Gradient Recorder
// =============================================================================

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly style: string;
  readonly mode: 'fill' | 'stroke';
  readonly batchId: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly lineWidth: number;
  readonly style: string;
  readonly mode: 'fill' | 'stroke';
  readonly seq: number;
}

interface RecordedGradient {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: Array<readonly [number, string]>;
}

interface RecordedOpEvent {
  readonly kind: 'fillRect' | 'stroke' | 'fill' | 'arc';
  readonly style: string;
  readonly seq: number;
}

interface ExactRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly rects: RecordedRect[];
  readonly gradients: RecordedGradient[];
  readonly styles: string[];
  readonly events: RecordedOpEvent[];
  readonly arcCount: () => number;
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createExactRecorder(opts?: {
  readonly throwOnStroke?: boolean;
  readonly throwOnFillRect?: boolean;
}): ExactRecorder {
  const segs: RecordedSeg[] = [];
  const rects: RecordedRect[] = [];
  const gradients: RecordedGradient[] = [];
  const styles: string[] = [];
  const events: RecordedOpEvent[] = [];

  let saveDepth = 0;
  let arcs = 0;
  let batchSeq = 0;
  let eventSeq = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let curAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  interface StackFrame {
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly curAlpha: number;
    readonly globalCompositeOperation: GlobalCompositeOperation;
  }
  const stack: StackFrame[] = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const toWorldX = (lx: number): number => tx + lx * sx;
  const toWorldY = (ly: number): number => ty + ly * sy;
  const fmtStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { readonly __gradKey: string }).__gradKey);
    }
    return 'gradient';
  };

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = fmtStyle(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = fmtStyle(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        tx,
        ty,
        sx,
        sy,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        curAlpha,
        globalCompositeOperation,
      });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        curAlpha = prev.curAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(nsx: number, nsy: number): void {
      sx *= nsx;
      sy *= nsy;
    },
    rotate(): void {},
    beginPath(): void {
      pendingSegs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    lineTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      } else {
        subStart = [wx, wy];
      }
      curPt = [wx, wy];
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      pendingSegs.push(
        [wx, wy, wx + ww, wy],
        [wx + ww, wy, wx + ww, wy + wh],
        [wx + ww, wy + wh, wx, wy + wh],
        [wx, wy + wh, wx, wy],
      );
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    arc(): void {
      arcs += 1;
      eventSeq += 1;
      events.push({ kind: 'arc', style: fillStyle, seq: eventSeq });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wcpx = toWorldX(cpx);
      const wcpy = toWorldY(cpy);
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wcpx, wcpy], [wcpx, wcpy, wx, wy]);
      }
      curPt = [wx, wy];
    },
    closePath(): void {
      if (curPt !== null && subStart !== null) {
        if (Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
          pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        }
        curPt = subStart;
      }
    },
    clip(): void {},
    setLineDash(): void {},
    clearRect(): void {},
    drawImage(): void {},
    fill(): void {
      styles.push(fillStyle);
      batchSeq += 1;
      eventSeq += 1;
      events.push({ kind: 'fill', style: fillStyle, seq: eventSeq });
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth: 0, lineCap, lineJoin, style: fillStyle, mode: 'fill', batchId: batchSeq });
      }
    },
    stroke(): void {
      if (opts?.throwOnStroke === true) {
        throw new Error('simulated ctx.stroke failure');
      }
      styles.push(strokeStyle);
      batchSeq += 1;
      eventSeq += 1;
      events.push({ kind: 'stroke', style: strokeStyle, seq: eventSeq });
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({
          x0,
          y0,
          x1,
          y1,
          lineWidth,
          lineCap,
          lineJoin,
          style: strokeStyle,
          mode: 'stroke',
          batchId: batchSeq,
        });
      }
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      if (opts?.throwOnFillRect === true) {
        throw new Error('simulated ctx.fillRect failure');
      }
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      eventSeq += 1;
      events.push({ kind: 'fillRect', style: fillStyle, seq: eventSeq });
      rects.push({ x: wx, y: wy, w: ww, h: wh, lineWidth: 0, style: fillStyle, mode: 'fill', seq: eventSeq });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(strokeStyle);
      eventSeq += 1;
      events.push({ kind: 'stroke', style: strokeStyle, seq: eventSeq });
      rects.push({ x: wx, y: wy, w: ww, h: wh, lineWidth, style: strokeStyle, mode: 'stroke', seq: eventSeq });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const rec: RecordedGradient = { x0, y0, x1, y1, stops: [] };
      gradients.push(rec);
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string): void {
          rec.stops.push([offset, color]);
          styles.push(color);
          grad.__gradKey = `L(${rec.stops.map(([o, c]) => `${o}:${c}`).join('|')})`;
        },
      };
      return grad;
    },
    createRadialGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `R(${stops.join('|')})`;
        },
      };
      return grad;
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: () => curAlpha,
    set: (v: number) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        curAlpha = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    segs,
    rects,
    gradients,
    styles,
    events,
    arcCount: () => arcs,
    getSaveDepth: () => saveDepth,
    reset: () => {
      segs.length = 0;
      rects.length = 0;
      gradients.length = 0;
      styles.length = 0;
      events.length = 0;
      arcs = 0;
      batchSeq = 0;
      eventSeq = 0;
    },
  };
}

function assertBoxBounds(
  rec: ExactRecorder,
  ox: number,
  oy: number,
  sz: number,
  label: string,
): void {
  const eps = 1e-4;
  for (const r of rec.rects) {
    const hw = r.mode === 'stroke' ? r.lineWidth * 0.5 : 0;
    expect(r.x - hw, `${label} rect(${r.style}) minX >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
    expect(r.x + r.w + hw, `${label} rect(${r.style}) maxX <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
    expect(r.y - hw, `${label} rect(${r.style}) minY >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
    expect(r.y + r.h + hw, `${label} rect(${r.style}) maxY <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
  }
  for (const s of rec.segs) {
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    const len = Math.hypot(dx, dy);
    const hw = s.mode === 'stroke' ? s.lineWidth * 0.5 : 0;
    const nx = len > 1e-6 ? (-dy / len) * hw : hw;
    const ny = len > 1e-6 ? (dx / len) * hw : hw;
    const capX = s.mode === 'stroke' && s.lineCap !== 'butt' && len > 1e-6 ? (dx / len) * hw : 0;
    const capY = s.mode === 'stroke' && s.lineCap !== 'butt' && len > 1e-6 ? (dy / len) * hw : 0;
    const pts: readonly (readonly [number, number])[] =
      len <= 1e-6
        ? [
            [s.x0 - hw, s.y0 - hw],
            [s.x0 + hw, s.y0 + hw],
          ]
        : [
            [s.x0 + nx - capX, s.y0 + ny - capY],
            [s.x0 - nx - capX, s.y0 - ny - capY],
            [s.x1 + nx + capX, s.y1 + ny + capY],
            [s.x1 - nx + capX, s.y1 - ny + capY],
          ];
    for (const [px, py] of pts) {
      expect(px, `${label} seg(${s.style}) px=${px.toFixed(4)} >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
      expect(px, `${label} seg(${s.style}) px=${px.toFixed(4)} <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
      expect(py, `${label} seg(${s.style}) py=${py.toFixed(4)} >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
      expect(py, `${label} seg(${s.style}) py=${py.toFixed(4)} <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
    }
  }
}

// =============================================================================
// Exact 48x48 Software Pixel Rasterizer for Live Tile Photometry
// =============================================================================

interface LinearGradObj {
  readonly __isSoftGrad: true;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: Array<readonly [number, Rgba]>;
}

function sampleLinearGrad(grad: LinearGradObj, lx: number, ly: number): Rgba {
  const dx = grad.x1 - grad.x0;
  const dy = grad.y1 - grad.y0;
  const denom = dx * dx + dy * dy;
  const tRaw = denom > 1e-9 ? ((lx - grad.x0) * dx + (ly - grad.y0) * dy) / denom : 0;
  const t = Math.max(0, Math.min(1, tRaw));
  const stops = grad.stops;
  if (stops.length === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const first = stops[0];
  if (first === undefined || t <= first[0]) return first ? first[1] : { r: 0, g: 0, b: 0, a: 0 };
  for (let i = 0; i < stops.length - 1; i += 1) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (s0 !== undefined && s1 !== undefined && t >= s0[0] && t <= s1[0]) {
      const span = s1[0] - s0[0];
      const u = span > 1e-9 ? (t - s0[0]) / span : 0;
      const c0 = s0[1];
      const c1 = s1[1];
      // Canvas2D premultiplied linear gradient interpolation
      const a = c0.a * (1 - u) + c1.a * u;
      if (a <= 1e-9) return { r: 0, g: 0, b: 0, a: 0 };
      const pr = c0.r * c0.a * (1 - u) + c1.r * c1.a * u;
      const pg = c0.g * c0.a * (1 - u) + c1.g * c1.a * u;
      const pb = c0.b * c0.a * (1 - u) + c1.b * c1.a * u;
      return { r: pr / a, g: pg / a, b: pb / a, a };
    }
  }
  const last = stops[stops.length - 1];
  return last !== undefined ? last[1] : { r: 0, g: 0, b: 0, a: 0 };
}

function pointToSegDist(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-9) return Math.hypot(px - x0, py - y0);
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function createSoftRasterCtx(width: number, height: number): {
  readonly ctx: CanvasRenderingContext2D;
  readonly regionMeanRgb: (x0: number, y0: number, x1: number, y1: number) => Rgb;
} {
  const buf = new Float64Array(width * height * 3);
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let curAlpha = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    curAlpha: number;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingArcs: Array<{ cx: number; cy: number; rx: number; ry: number }> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const blendPixel = (px: number, py: number, src: Rgba, coverage = 1): void => {
    if (px < 0 || px >= width || py < 0 || py >= height) return;
    const a = Math.max(0, Math.min(1, src.a * curAlpha * coverage));
    if (a <= 1e-9) return;
    const idx = (py * width + px) * 3;
    const inv = 1 - a;
    buf[idx] = src.r * a + (buf[idx] ?? 0) * inv;
    buf[idx + 1] = src.g * a + (buf[idx + 1] ?? 0) * inv;
    buf[idx + 2] = src.b * a + (buf[idx + 2] ?? 0) * inv;
  };

  const resolveColorAt = (style: unknown, lx: number, ly: number): Rgba | null => {
    if (typeof style === 'string') return parseColorStyle(style);
    if (style !== null && typeof style === 'object' && '__isSoftGrad' in style) {
      return sampleLinearGrad(style as LinearGradObj, lx, ly);
    }
    return null;
  };

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    save(): void {
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, curAlpha, tx, ty, sx, sy });
    },
    restore(): void {
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        curAlpha = top.curAlpha;
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(nsx: number, nsy: number): void {
      sx *= nsx;
      sy *= nsy;
    },
    rotate(): void {},
    beginPath(): void {
      pendingSegs = [];
      pendingArcs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      } else {
        subStart = [wx, wy];
      }
      curPt = [wx, wy];
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const ww = w * sx;
      const wh = h * sy;
      pendingSegs.push(
        [wx, wy, wx + ww, wy],
        [wx + ww, wy, wx + ww, wy + wh],
        [wx + ww, wy + wh, wx, wy + wh],
        [wx, wy + wh, wx, wy],
      );
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    arc(cx: number, cy: number, r: number): void {
      pendingArcs.push({
        cx: tx + cx * sx,
        cy: ty + cy * sy,
        rx: Math.abs(r * sx),
        ry: Math.abs(r * sy),
      });
    },
    closePath(): void {
      if (curPt !== null && subStart !== null) {
        if (Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
          pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        }
        curPt = subStart;
      }
    },
    clip(): void {},
    setLineDash(): void {},
    clearRect(): void {},
    drawImage(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = wx0 + w * sx;
      const wy1 = wy0 + h * sy;
      const minX = Math.max(0, Math.floor(Math.min(wx0, wx1)));
      const maxX = Math.min(width - 1, Math.floor(Math.max(wx0, wx1)));
      const minY = Math.max(0, Math.floor(Math.min(wy0, wy1)));
      const maxY = Math.min(height - 1, Math.floor(Math.max(wy0, wy1)));
      const loX = Math.min(wx0, wx1);
      const hiX = Math.max(wx0, wx1);
      const loY = Math.min(wy0, wy1);
      const hiY = Math.max(wy0, wy1);
      for (let py = minY; py <= maxY; py += 1) {
        const covY = Math.max(0, Math.min(py + 1, hiY) - Math.max(py, loY));
        if (covY <= 0) continue;
        for (let px = minX; px <= maxX; px += 1) {
          const covX = Math.max(0, Math.min(px + 1, hiX) - Math.max(px, loX));
          if (covX <= 0) continue;
          const lx = sx !== 0 ? (px + 0.5 - tx) / sx : 0;
          const ly = sy !== 0 ? (py + 0.5 - ty) / sy : 0;
          const c = resolveColorAt(fillStyle, lx, ly);
          if (c !== null) blendPixel(px, py, c, covX * covY);
        }
      }
    },
    fill(): void {
      const solid = typeof fillStyle === 'string' ? parseColorStyle(fillStyle) : null;
      if (solid === null) return;
      for (const a of pendingArcs) {
        if (a.rx <= 0 || a.ry <= 0) continue;
        const minX = Math.max(0, Math.floor(a.cx - a.rx - 1));
        const maxX = Math.min(width - 1, Math.ceil(a.cx + a.rx + 1));
        const minY = Math.max(0, Math.floor(a.cy - a.ry - 1));
        const maxY = Math.min(height - 1, Math.ceil(a.cy + a.ry + 1));
        for (let py = minY; py <= maxY; py += 1) {
          for (let px = minX; px <= maxX; px += 1) {
            const dx = (px + 0.5 - a.cx) / a.rx;
            const dy = (py + 0.5 - a.cy) / a.ry;
            if (dx * dx + dy * dy <= 1) {
              blendPixel(px, py, solid, 1);
            }
          }
        }
      }
      if (pendingSegs.length >= 3) {
        let minX = width;
        let maxX = -1;
        let minY = height;
        let maxY = -1;
        for (const [x0, y0, x1, y1] of pendingSegs) {
          minX = Math.min(minX, x0, x1);
          maxX = Math.max(maxX, x0, x1);
          minY = Math.min(minY, y0, y1);
          maxY = Math.max(maxY, y0, y1);
        }
        const xStart = Math.max(0, Math.floor(minX));
        const xEnd = Math.min(width - 1, Math.ceil(maxX));
        const yStart = Math.max(0, Math.floor(minY));
        const yEnd = Math.min(height - 1, Math.ceil(maxY));
        for (let py = yStart; py <= yEnd; py += 1) {
          const cy = py + 0.5;
          for (let px = xStart; px <= xEnd; px += 1) {
            const cx = px + 0.5;
            let inside = false;
            for (const [x0, y0, x1, y1] of pendingSegs) {
              if ((y0 > cy) !== (y1 > cy)) {
                const ix = x0 + ((cy - y0) * (x1 - x0)) / (y1 - y0);
                if (cx < ix) inside = !inside;
              }
            }
            if (inside) blendPixel(px, py, solid, 1);
          }
        }
      }
    },
    stroke(): void {
      const solid = typeof strokeStyle === 'string' ? parseColorStyle(strokeStyle) : null;
      if (solid === null || pendingSegs.length === 0) return;
      const hw = Math.max(0.25, lineWidth * 0.5);
      // Track per-pixel max coverage across segments in this single stroke() batch (matches Canvas2D non-double-blending)
      let minX = width;
      let maxX = -1;
      let minY = height;
      let maxY = -1;
      for (const [x0, y0, x1, y1] of pendingSegs) {
        minX = Math.min(minX, x0, x1);
        maxX = Math.max(maxX, x0, x1);
        minY = Math.min(minY, y0, y1);
        maxY = Math.max(maxY, y0, y1);
      }
      const xStart = Math.max(0, Math.floor(minX - hw - 1));
      const xEnd = Math.min(width - 1, Math.ceil(maxX + hw + 1));
      const yStart = Math.max(0, Math.floor(minY - hw - 1));
      const yEnd = Math.min(height - 1, Math.ceil(maxY + hw + 1));
      for (let py = yStart; py <= yEnd; py += 1) {
        const cy = py + 0.5;
        for (let px = xStart; px <= xEnd; px += 1) {
          const cx = px + 0.5;
          let minD = Number.POSITIVE_INFINITY;
          for (const [x0, y0, x1, y1] of pendingSegs) {
            const d = pointToSegDist(cx, cy, x0, y0, x1, y1);
            if (d < minD) minD = d;
          }
          const cov = Math.max(0, Math.min(1, hw + 0.5 - minD));
          if (cov > 0) blendPixel(px, py, solid, cov);
        }
      }
    },
    strokeRect(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const grad: LinearGradObj = { __isSoftGrad: true, x0, y0, x1, y1, stops: [] };
      return {
        ...grad,
        addColorStop(offset: number, color: string): void {
          const parsed = parseColorStyle(color);
          if (parsed !== null) grad.stops.push([offset, parsed]);
        },
      };
    },
    createRadialGradient() {
      return { addColorStop(): void {} };
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: () => curAlpha,
    set: (v: number) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) curAlpha = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    regionMeanRgb: (x0: number, y0: number, x1: number, y1: number): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * width + px) * 3;
          r += buf[idx] ?? 0;
          g += buf[idx + 1] ?? 0;
          b += buf[idx + 2] ?? 0;
          count += 1;
        }
      }
      return count > 0 ? { r: r / count, g: g / count, b: b / count } : { r: 0, g: 0, b: 0 };
    },
  };
}

function makeCell(
  x: number,
  y: number,
  opts: { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: false,
  };
}

function installSpyDom(): {
  readonly offscreen: ReadonlyArray<{ readonly rec: ExactRecorder }>;
  readonly restore: () => void;
} {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const offscreen: Array<{ readonly rec: ExactRecorder }> = [];
  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const rec = createExactRecorder();
        offscreen.push({ rec });
        return {
          width: 0,
          height: 0,
          getContext(kind: string) {
            return kind === '2d' ? rec.ctx : null;
          },
        };
      }
      return {};
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  return {
    offscreen,
    restore: () => {
      if (prevDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDesc);
      }
    },
  };
}

let activeDom: { readonly restore: () => void } | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Commit 203 ([WORLD-VIS-2F-WALL-FLOOR-RELIEF]) Test Suite — 5 Pillars
// =============================================================================

describe('[Commit 203][WORLD-VIS-2F-WALL-FLOOR-RELIEF] 2F Wall-Floor Relief & Architectural Readability', () => {
  // ---------------------------------------------------------------------------
  // Pillar 1: Moonlit Limestone Coping Plateau & 2F-Only Isolation
  // ---------------------------------------------------------------------------
  it('1. exports STELE_LIMESTONE_COPING_LIGHT (#96A882, G>R>B, H in [85°,92°], >=90° from #5CD6E4), applies exact 4-stop 2F wallCap & wallFace gradients, keeps FLOOR_THEMES[2].palette locked, and preserves 0-change parity on Floors 1/3/4/5', () => {
    // 1a. Coping highlight pigment identity & hue isolation from 2F frost-aqua #5CD6E4
    expect(STELE_LIMESTONE_COPING_LIGHT).toBe(EXPECTED_COPING_LIGHT);
    const copingRgb = hexToRgb(STELE_LIMESTONE_COPING_LIGHT);
    const copingHsv = rgbToHsv(copingRgb);
    const frostHsv = rgbToHsv(hexToRgb(FLOOR_THEMES[2].palette.accentBright));

    expect(copingRgb.g, 'G > R').toBeGreaterThan(copingRgb.r);
    expect(copingRgb.r, 'R > B').toBeGreaterThan(copingRgb.b);
    expect(copingHsv.hue, `H=${copingHsv.hue.toFixed(2)}° >= 85°`).toBeGreaterThanOrEqual(85);
    expect(copingHsv.hue, `H=${copingHsv.hue.toFixed(2)}° <= 92°`).toBeLessThanOrEqual(92);
    expect(copingHsv.satPct, `S=${copingHsv.satPct.toFixed(2)}% in [20%, 26%]`).toBeGreaterThanOrEqual(20);
    expect(copingHsv.satPct).toBeLessThanOrEqual(26);
    expect(
      circularHueGap(copingHsv.hue, frostHsv.hue),
      'coping light hue gap vs #5CD6E4 >= 90°',
    ).toBeGreaterThanOrEqual(90);

    // 1b. FLOOR_THEMES[2].palette remains 100% locked verbatim
    const p2 = FLOOR_THEMES[2].palette;
    expect(p2.abyssBg).toBe('#040603');
    expect(p2.abyssGlint).toBe('#242F21');
    expect(p2.floorBase).toBe('#0C130A');
    expect(p2.floorWash).toBe('#151F12');
    expect(p2.wallFace).toBe('#1C2618');
    expect(p2.wallCap).toBe('#343E24');
    expect(p2.wallShadowInk).toBe('#090F07');
    expect(p2.wallTrimSubtle).toBe('#455341');
    expect(p2.wallTrimStrong).toBe('#80937E');
    expect(p2.wallRimColor).toBe('#B8C6B6');
    expect(p2.accentDark).toBe('#194045');
    expect(p2.accentMid).toBe('#277580');
    expect(p2.accentBright).toBe('#5CD6E4');
    expect(p2.crackInk).toBe('#060A05');

    // 1c. Exact 4-stop 2F wallCap & wallFace gradients
    const rec2 = createExactRecorder();
    drawDungeonTile(
      rec2.ctx,
      { floor: 2, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      48,
      0,
    );
    expect(rec2.getSaveDepth()).toBe(0);
    // Gradient order in drawThemedRuinWall: [0] wallFace, [1] wallCap, [2] wallDrop
    expect(rec2.gradients.length).toBeGreaterThanOrEqual(3);
    const f2FaceGrad = rec2.gradients[0];
    const f2CapGrad = rec2.gradients[1];
    expect(f2FaceGrad?.stops).toEqual([
      [0, withAlpha(p2.abyssBg, 0.38)],
      [0.28, withAlpha(p2.wallFace, 0)],
      [0.72, withAlpha(p2.wallShadowInk, 0.2)],
      [1, withAlpha(p2.abyssBg, 0.68)],
    ]);
    expect(f2CapGrad?.stops).toEqual([
      [0, withAlpha(EXPECTED_COPING_LIGHT, 0.25)],
      [0.62, withAlpha(EXPECTED_COPING_LIGHT, 0.26)],
      [0.88, withAlpha(EXPECTED_COPING_LIGHT, 0.27)],
      [1, withAlpha(p2.wallShadowInk, 0.06)],
    ]);

    // 1d. Bit-identical 0-change parity on Floors 1, 3, 4, 5
    const copingPrefix = `rgba(${copingRgb.r}, ${copingRgb.g}, ${copingRgb.b},`;
    for (const floor of [1, 3, 4, 5] as const) {
      disposeTileCaches();
      const pf = FLOOR_THEMES[floor].palette;
      const rec = createExactRecorder();
      drawDungeonTile(
        rec.ctx,
        { floor, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.styles.some((s) => s.startsWith(copingPrefix) || s.toUpperCase() === EXPECTED_COPING_LIGHT),
        `${floor}F wall must NEVER emit STELE_LIMESTONE_COPING_LIGHT`,
      ).toBe(false);

      // Must NOT emit Pass A / Pass B / Pass C 2F-only relief strokes
      expect(rec.styles.includes(withAlpha(pf.wallRimColor, 0.28)), `${floor}F must not emit 2F Pass A rim`).toBe(false);
      expect(rec.styles.includes(withAlpha(pf.wallShadowInk, 0.44)), `${floor}F must not emit 2F Pass A shadow`).toBe(false);
      expect(rec.styles.includes(withAlpha(pf.wallRimColor, 0.42)), `${floor}F must not emit 2F Pass B glaze`).toBe(false);
      expect(rec.styles.includes(withAlpha(pf.wallShadowInk, 0.56)), `${floor}F must not emit 2F Pass C pilaster`).toBe(false);

      const faceGrad = rec.gradients[0];
      const capGrad = rec.gradients[1];
      if (floor === 1) {
        expect(faceGrad?.stops).toEqual([
          [0, withAlpha(PALETTE.bgAbyss, 0.42)],
          [0.28, withAlpha(PALETTE.bgPanel, 0)],
          [0.7, withAlpha(PALETTE.inkDeep, 0.25)],
          [1, withAlpha(PALETTE.bgAbyss, 0.72)],
        ]);
        expect(capGrad?.stops).toEqual([
          [0, withAlpha(PALETTE.borderStrong, 0.14)],
          [0.45, withAlpha(PALETTE.inkWash, 0)],
          [1, withAlpha(PALETTE.inkDeep, 0.22)],
        ]);
      } else {
        expect(faceGrad?.stops).toEqual([
          [0, withAlpha(pf.abyssBg, 0.44)],
          [0.28, withAlpha(pf.wallFace, 0)],
          [0.7, withAlpha(pf.wallShadowInk, 0.28)],
          [1, withAlpha(pf.abyssBg, 0.74)],
        ]);
        expect(capGrad?.stops).toEqual([
          [0, withAlpha(pf.wallTrimStrong, 0.16)],
          [0.45, withAlpha(pf.wallCap, 0)],
          [1, withAlpha(pf.wallShadowInk, 0.24)],
        ]);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Pillar 2: 2F Wall Architectural Primitives, LOD Gating, Bounds & Zero .xx5 Drift
  // ---------------------------------------------------------------------------
  it('2. renders 2F Pass A cornice (>=24px, suppressed on marked/deferred, clear of upperY/edgeW), Pass C colonnade lintel & twin pilasters (>=24px), Pass B overhang glaze (>=40px), strict bounds across [1..64], 0 .xx5/.x5 drift across [48..64], and safe throw unwinding', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const passARimStyle = withAlpha(p2.wallRimColor, 0.28);
    const passAShadowStyle = withAlpha(p2.wallShadowInk, 0.44);
    const passBGlazeStyle = withAlpha(p2.wallRimColor, 0.42);
    const passCLintelStyle = withAlpha(EXPECTED_COPING_LIGHT, 0.22);
    const passCFluteStyle = withAlpha(p2.wallShadowInk, 0.56);
    const passCLipStyle = withAlpha(EXPECTED_COPING_LIGHT, 0.18);

    // 2a. LOD gating & exact geometry across sizes [1, 4, 6, 8, 12, 16, 24, 32, 40, 48, 64] and origins
    const allSizes = [1, 4, 6, 8, 12, 16, 24, 32, 40, 48, 64] as const;
    for (const sz of allSizes) {
      for (const [ox, oy] of [
        [0, 0],
        [48, 96],
        [-96, -144],
      ] as const) {
        const rec = createExactRecorder();
        drawDungeonTile(
          rec.ctx,
          { floor: 2, gridX: 3, gridY: 5, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          ox,
          oy,
          sz,
          0,
        );
        expect(rec.getSaveDepth()).toBe(0);
        // Full-tile unclipped bounds hold for >= 8px (where existing wallDrop shadowH=2 fits in faceH);
        // Pass A/B/C strokes themselves must stay strictly inside [ox..ox+sz] x [oy..oy+sz] across ALL sizes [1..64].
        if (sz >= 8) {
          assertBoxBounds(rec, ox, oy, sz, `2F wall @${sz}px (${ox},${oy})`);
        }
        const reliefTracked = new Set([
          passARimStyle,
          passAShadowStyle,
          passBGlazeStyle,
          passCLintelStyle,
          passCFluteStyle,
          passCLipStyle,
        ]);
        for (const s of rec.segs) {
          if (!reliefTracked.has(s.style)) continue;
          const hw = s.lineWidth * 0.5;
          const isHoriz = Math.abs(s.y0 - s.y1) < 1e-6;
          const minX = Math.min(s.x0, s.x1) - (isHoriz ? 0 : hw);
          const maxX = Math.max(s.x0, s.x1) + (isHoriz ? 0 : hw);
          const minY = Math.min(s.y0, s.y1) - (isHoriz ? hw : 0);
          const maxY = Math.max(s.y0, s.y1) + (isHoriz ? hw : 0);
          expect(minX, `2F relief @${sz}px (${s.style}) minX >= ${ox}`).toBeGreaterThanOrEqual(ox - 1e-4);
          expect(maxX, `2F relief @${sz}px (${s.style}) maxX <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + 1e-4);
          expect(minY, `2F relief @${sz}px (${s.style}) minY >= ${oy}`).toBeGreaterThanOrEqual(oy - 1e-4);
          expect(maxY, `2F relief @${sz}px (${s.style}) maxY <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + 1e-4);
        }

        const scale = sz / TILE_METRICS.size;
        const capH = sz * 0.68;
        const faceY = oy + capH;
        const faceH = sz - capH;
        const recessedBandH = Math.min(faceH * 0.4, Math.max(2, Math.round(faceH * 0.25)));
        const plinthH = Math.min(faceH * 0.4, Math.max(2, Math.round(scale * 2)));

        // Untouched anchor bands & coping highlights
        expect(rec.rects.some((r) => r.style === withAlpha(p2.wallShadowInk, 0.36))).toBe(true);
        expect(rec.rects.some((r) => r.style === withAlpha(p2.wallShadowInk, 0.78))).toBe(true);
        expect(rec.segs.some((s) => s.style === withAlpha(p2.wallTrimStrong, 0.96))).toBe(true);
        expect(rec.segs.some((s) => s.style === withAlpha(p2.wallTrimStrong, 0.94))).toBe(true);

        // Pass A (>= 24px)
        const aRimSegs = rec.segs.filter((s) => s.style === passARimStyle);
        const aShadSegs = rec.segs.filter((s) => s.style === passAShadowStyle);
        if (sz < 24) {
          expect(aRimSegs).toHaveLength(0);
          expect(aShadSegs).toHaveLength(0);
        } else {
          expect(aRimSegs).toHaveLength(2);
          expect(aShadSegs).toHaveLength(2);
          const cx0 = ox + sz * 0.08;
          const cx1 = ox + sz * 0.92;
          const cy0 = oy + capH * 0.11;
          const cy1 = oy + capH * 0.89;
          const lwA1 = Math.max(0.76, 0.96 * scale);
          const lwA2 = Math.max(0.84, 1.06 * scale);
          expect(aRimSegs[0]?.lineWidth).toBeCloseTo(lwA1, 6);
          expect(aShadSegs[0]?.lineWidth).toBeCloseTo(lwA2, 6);
          // Strictly clear of upperY coping stroke and side edgeW highlight edges
          const edgeW = Math.max(1, 1.25 * scale);
          const upperLw = Math.min(capH * 0.45, Math.max(1.2, 1.6 * scale));
          const upperY = oy + Math.max(upperLw * 0.5 + Math.min(capH * 0.05, 0.04), 0.96 * scale);
          const upperBot = upperY + upperLw * 0.5;
          expect(cy0 - lwA1 * 0.5, `@${sz}px Pass A top clears upperBot`).toBeGreaterThan(upperBot);
          expect(cx0 - lwA1 * 0.5, `@${sz}px Pass A left clears edgeW`).toBeGreaterThan(ox + edgeW);
          expect(cx1 + lwA2 * 0.5, `@${sz}px Pass A right clears edgeW`).toBeLessThan(ox + sz - edgeW);
          // Strictly outside drawThemedWallCapRelief [0.16..0.84] x [0.22..0.78]
          expect(cx0 + lwA2 * 0.5).toBeLessThan(ox + sz * 0.16);
          expect(cx1 - lwA2 * 0.5).toBeGreaterThan(ox + sz * 0.84);
          expect(cy0 + lwA2 * 0.5).toBeLessThan(oy + capH * 0.22);
          expect(cy1 - lwA2 * 0.5).toBeGreaterThan(oy + capH * 0.78);
          // Strictly clear of front coping lip top edge
          const frontLipTop = faceY - scale * 0.65 - Math.max(1.1, 1.25 * scale) * 0.5;
          expect(cy1 + lwA2 * 0.5).toBeLessThan(frontLipTop);
        }

        // Pass B (>= 40px)
        const bSegs = rec.segs.filter((s) => s.style === passBGlazeStyle);
        if (sz < 40) {
          expect(bSegs).toHaveLength(0);
        } else {
          expect(bSegs).toHaveLength(1);
          const seg = bSegs[0];
          const glazeY = faceY - scale * 1.97;
          const lwB = Math.max(0.8, 0.96 * scale);
          expect(seg?.x0).toBeCloseTo(ox, 6);
          expect(seg?.x1).toBeCloseTo(ox + sz, 6);
          expect(seg?.y0).toBeCloseTo(glazeY, 6);
          expect(seg?.y1).toBeCloseTo(glazeY, 6);
          expect(seg?.lineWidth).toBeCloseTo(lwB, 6);
          // Disjoint from Pass A cornice bottom edge & front coping lip top edge
          const cy1Bot = oy + capH * 0.89 + Math.max(0.84, 1.06 * scale) * 0.5;
          const frontLipTop = faceY - scale * 0.65 - Math.max(1.1, 1.25 * scale) * 0.5;
          expect(glazeY - lwB * 0.5).toBeGreaterThan(cy1Bot);
          expect(glazeY + lwB * 0.5).toBeLessThan(frontLipTop);
        }

        // Pass C (>= 24px)
        const cLintelSegs = rec.segs.filter((s) => s.style === passCLintelStyle);
        const cFluteSegs = rec.segs.filter((s) => s.style === passCFluteStyle);
        const cLipSegs = rec.segs.filter((s) => s.style === passCLipStyle);
        if (sz < 24) {
          expect(cLintelSegs).toHaveLength(0);
          expect(cFluteSegs).toHaveLength(0);
          expect(cLipSegs).toHaveLength(0);
        } else {
          const bandBot = faceY + recessedBandH;
          const plinthTop = oy + sz - plinthH;
          const lintelY = bandBot + scale * 0.83;
          const lwCL = Math.max(0.75, 0.84 * scale);
          const pilTop = bandBot + scale * 0.55;
          const pilBot = plinthTop - scale * 0.53;

          expect(cLintelSegs).toHaveLength(1);
          expect(cLintelSegs[0]?.y0).toBeCloseTo(lintelY, 6);
          expect(cLintelSegs[0]?.y1).toBeCloseTo(lintelY, 6);
          expect(cLintelSegs[0]?.lineWidth).toBeCloseTo(lwCL, 6);
          expect((cLintelSegs[0]?.y0 ?? 0) - lwCL * 0.5).toBeGreaterThanOrEqual(bandBot - 1e-6);
          expect((cLintelSegs[0]?.y0 ?? 0) + lwCL * 0.5).toBeLessThanOrEqual(plinthTop + 1e-6);

          // Twin pilasters batched in 1 stroke call each (flute batch & highlight lip batch)
          expect(cFluteSegs).toHaveLength(2);
          expect(cFluteSegs[0]?.batchId).toBe(cFluteSegs[1]?.batchId);
          expect(cFluteSegs[0]?.lineWidth).toBeCloseTo(Math.max(0.84, 1.06 * scale), 6);
          expect(cFluteSegs[0]?.x0).toBeCloseTo(ox + sz * 0.22, 6);
          expect(cFluteSegs[1]?.x0).toBeCloseTo(ox + sz * 0.78, 6);
          expect(cFluteSegs[0]?.y0).toBeCloseTo(pilTop, 6);
          expect(cFluteSegs[0]?.y1).toBeCloseTo(pilBot, 6);

          expect(cLipSegs).toHaveLength(2);
          expect(cLipSegs[0]?.batchId).toBe(cLipSegs[1]?.batchId);
          expect(cLipSegs[0]?.lineWidth).toBeCloseTo(Math.max(0.7, 0.84 * scale), 6);
          expect(cLipSegs[0]?.x0).toBeCloseTo(ox + sz * 0.22 + scale * 0.95, 6);
          expect(cLipSegs[1]?.x0).toBeCloseTo(ox + sz * 0.78 + scale * 0.95, 6);
          expect(cLipSegs[0]?.y0).toBeCloseTo(pilTop, 6);
          expect(cLipSegs[0]?.y1).toBeCloseTo(pilBot, 6);
          expect(pilTop).toBeGreaterThanOrEqual(bandBot);
          expect(pilBot).toBeLessThanOrEqual(plinthTop);
        }
      }
    }

    // 2b. Pass A suppression when wall has active marker OR deferred wall seal in viewport Pass 1
    for (const marker of ['boss', 'exit', 'vault', 'secret'] as const) {
      const rec = createExactRecorder();
      drawDungeonTile(
        rec.ctx,
        { floor: 2, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker, hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.styles.includes(passARimStyle), `marker=${marker} suppresses Pass A rim`).toBe(false);
      expect(rec.styles.includes(passAShadowStyle), `marker=${marker} suppresses Pass A shadow`).toBe(false);
      // Pass B & Pass C still render on south wall face & front overhang
      expect(rec.styles.includes(passBGlazeStyle), `marker=${marker} keeps Pass B overhang glaze`).toBe(true);
      expect(rec.styles.includes(passCFluteStyle), `marker=${marker} keeps Pass C south pilasters`).toBe(true);
    }

    // Verify viewport Pass 1 static cache defers marked wall seal & suppresses Pass A on marked wall, while unmarked walls keep Pass A
    const dom = installSpyDom();
    activeDom = dom;
    const vpRec = createExactRecorder();
    const cells: DungeonRenderCell[] = [
      makeCell(0, 0, { walkable: false, marker: 'boss' }),
      makeCell(1, 0, { walkable: false, marker: 'none' }),
      makeCell(0, 1, { walkable: true }),
      makeCell(1, 1, { walkable: true }),
    ];
    const view: DungeonRenderView = {
      floor: 2,
      width: 2,
      height: 2,
      cells,
      playerX: 0,
      playerY: 1,
    };
    drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0);
    expect(vpRec.getSaveDepth()).toBe(0);
    const staticOffscreen = dom.offscreen.find((c) => c.rec.styles.includes(p2.wallCap));
    expect(staticOffscreen).toBeDefined();
    if (staticOffscreen !== undefined) {
      // Unmarked wall (1,0) emits exactly 2 Pass A rim segments (not 4, so marked wall (0,0) suppressed Pass A)
      expect(staticOffscreen.rec.segs.filter((s) => s.style === passARimStyle)).toHaveLength(2);
    }

    // 2c. ZERO arc() calls introduced by Pass A / Pass B / Pass C (verified on a 2F wall tile with no mortar lichen)
    let foundZeroLichenWall = false;
    for (let gx = 0; gx < 16; gx += 1) {
      const rec = createExactRecorder();
      drawDungeonTile(
        rec.ctx,
        { floor: 2, gridX: gx, gridY: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      if (rec.arcCount() === 0) {
        foundZeroLichenWall = true;
        expect(rec.styles.includes(passARimStyle)).toBe(true);
        expect(rec.styles.includes(passBGlazeStyle)).toBe(true);
        expect(rec.styles.includes(passCFluteStyle)).toBe(true);
        break;
      }
    }
    expect(foundZeroLichenWall, '2F Pass A/B/C must introduce 0 ctx.arc calls').toBe(true);

    // 2d. ZERO .xx5 centipixel ties AND exact toFixed(2) scroll-shift parity across EVERY integer size in [48..64]
    const trackedStyles = new Set([
      passARimStyle,
      passAShadowStyle,
      passBGlazeStyle,
      passCLintelStyle,
      passCFluteStyle,
      passCLipStyle,
    ]);
    const shiftOffsets = [1, 17, 48, 96, 137, 513] as const;
    for (let sz = 48; sz <= 64; sz += 1) {
      const refRec = createExactRecorder();
      drawDungeonTile(
        refRec.ctx,
        { floor: 2, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        sz,
        0,
      );
      const refSegs = refRec.segs.filter((s) => trackedStyles.has(s.style));
      expect(refSegs.length, `@${sz}px expected 10 Pass A/B/C segments`).toBe(10);

      for (let i = 0; i < refSegs.length; i += 1) {
        const seg = refSegs[i];
        if (seg === undefined) continue;
        const hw = seg.lineWidth * 0.5;
        const isHoriz = Math.abs(seg.y0 - seg.y1) < 1e-6;
        const coordsToCheck = isHoriz
          ? [seg.x0, seg.x1, seg.y0, seg.y0 - hw, seg.y0 + hw]
          : [seg.y0, seg.y1, seg.x0, seg.x0 - hw, seg.x0 + hw];
        for (const val of coordsToCheck) {
          const fracCenti = (((val * 100) % 1) + 1) % 1;
          expect(
            Math.abs(fracCenti - 0.5),
            `@${sz}px seg[${i}] (${seg.style}) val=${val.toFixed(6)} must avoid exact .xx5 centipixel tie`,
          ).toBeGreaterThan(1e-4);
        }
      }

      for (const shift of shiftOffsets) {
        const shiftRec = createExactRecorder();
        drawDungeonTile(
          shiftRec.ctx,
          { floor: 2, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          shift,
          shift,
          sz,
          0,
        );
        const shiftSegs = shiftRec.segs.filter((s) => trackedStyles.has(s.style));
        expect(shiftSegs).toHaveLength(refSegs.length);
        for (let i = 0; i < refSegs.length; i += 1) {
          const a = refSegs[i];
          const b = shiftSegs[i];
          if (a === undefined || b === undefined) continue;
          expect(Math.round(Number(b.x0.toFixed(2)) * 100)).toBe(Math.round(Number(a.x0.toFixed(2)) * 100) + shift * 100);
          expect(Math.round(Number(b.y0.toFixed(2)) * 100)).toBe(Math.round(Number(a.y0.toFixed(2)) * 100) + shift * 100);
          expect(Math.round(Number(b.x1.toFixed(2)) * 100)).toBe(Math.round(Number(a.x1.toFixed(2)) * 100) + shift * 100);
          expect(Math.round(Number(b.y1.toFixed(2)) * 100)).toBe(Math.round(Number(a.y1.toFixed(2)) * 100) + shift * 100);
        }
      }
    }

    // 2e. Throwing getters / hostile inputs & throwing ctx never leak saveDepth
    const throwingTile = {
      get floor() {
        throw new Error('hostile floor getter');
      },
      gridX: 0,
      gridY: 0,
      walkable: false,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    } as unknown as TileRenderInput;
    const safeRec = createExactRecorder();
    expect(() => drawDungeonTile(safeRec.ctx, throwingTile, 0, 0, 48, 0)).not.toThrow();
    expect(safeRec.getSaveDepth()).toBe(0);

    const throwStrokeRec = createExactRecorder({ throwOnStroke: true });
    expect(() =>
      drawDungeonTile(
        throwStrokeRec.ctx,
        { floor: 2, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      ),
    ).toThrow('simulated ctx.stroke failure');
    expect(throwStrokeRec.getSaveDepth(), 'ctx.restore() MUST unwind on stroke throw').toBe(0);

    const throwingTheme = {
      get palette() {
        throw new Error('hostile palette getter');
      },
      floor: 2,
      motif: 'stele_slab',
    } as unknown as FloorThemeSpec;
    const floorSafeRec = createExactRecorder();
    expect(() => drawThemedFloorSurface(floorSafeRec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(floorSafeRec.getSaveDepth()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // Pillar 3: 2F Recessed Plain-Flagstone Bezel Well
  // ---------------------------------------------------------------------------
  it('3. fills plain 2F flagstone bezel depression with solid p.floorBase (#0C130A) right before bezel catchlight (>=16px, gated <16px), preserves allRoomRgba <= 24, and leaks 0 frost-aqua across 2F static stone', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const bezelCatchlight = withAlpha(p2.wallTrimSubtle, 0.01);
    const plaqueFill = withAlpha(p2.floorWash, 0.84);

    const frostHexes = [p2.accentDark, p2.accentMid, p2.accentBright] as const;
    const frostPrefixes = frostHexes.map((hex) => {
      const rgb = hexToRgb(hex);
      return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
    });
    const isFrostAqua = (style: string): boolean => {
      for (const hex of frostHexes) {
        if (style.toUpperCase() === hex.toUpperCase()) return true;
      }
      for (const pref of frostPrefixes) {
        if (style.startsWith(pref)) return true;
      }
      return false;
    };

    const allRoomRgba = new Set<string>();
    let plainWithWellCount = 0;
    let plaqueCount = 0;
    let samplePlainCoord: readonly [number, number] | null = null;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        expect(rec.getSaveDepth()).toBe(0);
        assertBoxBounds(rec, 0, 0, 48, `2F room (${gx},${gy})`);

        for (const s of rec.styles) {
          if (s.startsWith('rgba(')) allRoomRgba.add(s);
          expect(isFrostAqua(s), `2F room (${gx},${gy}) must not leak frost-aqua ${s}`).toBe(false);
        }

        const isPlaque = rec.styles.includes(plaqueFill);
        const floorBaseRects = rec.rects.filter((r) => r.mode === 'fill' && r.style === p2.floorBase);
        if (isPlaque) {
          plaqueCount += 1;
          // Plaque tiles return early before plain-flagstone bezel depression (zero plain bezel catchlight)
          expect(rec.styles.includes(bezelCatchlight)).toBe(false);
        } else {
          if (samplePlainCoord === null) samplePlainCoord = [gx, gy];
          // Plain flagstone emits full-tile base fillRect + recessed bezel depression well fillRect
          expect(floorBaseRects.length, `2F plain (${gx},${gy}) must emit recessed basalt well`).toBe(2);
          const well = floorBaseRects[1];
          expect(well).toBeDefined();
          if (well !== undefined) {
            expect(well.x).toBeGreaterThan(0);
            expect(well.y).toBeGreaterThan(0);
            expect(well.x + well.w).toBeLessThan(48);
            expect(well.y + well.h).toBeLessThan(48);
            expect(well.w).toBeGreaterThan(2);
            expect(well.h).toBeGreaterThan(1.4);

            // Must be emitted IMMEDIATELY before the bezel catchlight stroke
            const catchlightEvent = rec.events.find(
              (ev) => ev.kind === 'stroke' && ev.style === bezelCatchlight,
            );
            expect(catchlightEvent).toBeDefined();
            expect(well.seq, 'recessed well fillRect must occur right before bezel catchlight stroke').toBe(
              (catchlightEvent?.seq ?? -1) - 1,
            );
            plainWithWellCount += 1;
          }
        }
      }
    }

    expect(plaqueCount).toBeGreaterThan(0);
    expect(plainWithWellCount).toBeGreaterThanOrEqual(36);
    expect(allRoomRgba.size, `allRoomRgba.size=${allRoomRgba.size} must remain <= 24`).toBeLessThanOrEqual(24);
    expect(samplePlainCoord).not.toBeNull();

    // LOD gating (<16px gated, >=16px rendered) & strict bounds across sizes and origins
    if (samplePlainCoord !== null) {
      const [pgx, pgy] = samplePlainCoord;
      for (const sz of [1, 4, 6, 8, 12, 15, 16, 24, 32, 40, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [48, 96],
          [-96, -144],
        ] as const) {
          const rec = createExactRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, pgx, pgy, ox, oy, sz, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          if (sz >= 6) {
            assertBoxBounds(rec, ox, oy, sz, `2F plain well @${sz}px (${ox},${oy})`);
          }
          const baseRects = rec.rects.filter((r) => r.mode === 'fill' && r.style === p2.floorBase);
          if (sz < 16) {
            expect(baseRects, `2F plain @${sz}px gates recessed well <16px`).toHaveLength(1);
          } else {
            expect(baseRects, `2F plain @${sz}px emits recessed well >=16px`).toHaveLength(2);
            const wellRect = baseRects[1];
            expect(wellRect).toBeDefined();
            if (wellRect !== undefined) {
              expect(wellRect.x).toBeGreaterThan(ox);
              expect(wellRect.y).toBeGreaterThan(oy);
              expect(wellRect.x + wellRect.w).toBeLessThan(ox + sz);
              expect(wellRect.y + wellRect.h).toBeLessThan(oy + sz);
            }
          }
        }
      }
    }

    // Zero frost-aqua leakage across 2F corridors, walls, wall-cap reliefs, and floor-coupled pedestals
    for (const axis of ['horizontal', 'vertical'] as readonly CorridorAxis[]) {
      for (let i = 0; i < 12; i += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, 4 + i, 3, 0, 0, 48, axis);
        expect(rec.getSaveDepth()).toBe(0);
        for (const s of rec.styles) {
          expect(isFrostAqua(s), `2F ${axis} corridor must not leak frost-aqua ${s}`).toBe(false);
        }
      }
    }
    for (const variant of [0, 1] as const) {
      const capRec = createExactRecorder();
      drawThemedWallCapRelief(capRec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, variant);
      for (const s of capRec.styles) {
        expect(isFrostAqua(s), `2F wall-cap relief v${variant} must not leak frost-aqua ${s}`).toBe(false);
      }
    }
    for (let gx = 0; gx < 12; gx += 1) {
      const wallRec = createExactRecorder();
      drawDungeonTile(
        wallRec.ctx,
        { floor: 2, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      for (const s of wallRec.styles) {
        expect(isFrostAqua(s), `2F wall (${gx},2) must not leak frost-aqua ${s}`).toBe(false);
      }
    }
    const pedRec = createExactRecorder();
    drawFloorCoupledSealPedestal(pedRec.ctx, 2, 24, 24, 48);
    expect(pedRec.getSaveDepth()).toBe(0);
    for (const s of pedRec.styles) {
      expect(isFrostAqua(s), `2F floor-coupled pedestal must not leak frost-aqua ${s}`).toBe(false);
    }
  });

  // ---------------------------------------------------------------------------
  // Pillar 4: Full Photometry & CVD Gate (Normal + Machado 2009 P/D/T)
  // ---------------------------------------------------------------------------
  it('4. clears full rendered photometry & Machado P/D/T CVD gates (wallCap lift >= 0.08 & +100% over base, unlit/lit/mist/explored CR, rim/seal/secret/brazier CR, 8-stack floor <= 0.022 & >= 4.5:1, cross-floor CIELAB ΔE >= 18.5)', () => {
    const p2 = FLOOR_THEMES[2].palette;

    // Rasterize real rendered wall cap interior plateau (y in [2, 30), strictly between north upperY
    // bottom edge 1.76px & south overhang glaze top edge 30.19px) averaged across 16 wall tiles, plus 2F plain floors.
    const measureFloorCapMean = (floor: FloorNumber): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      const count = 16;
      for (let i = 0; i < count; i += 1) {
        disposeTileCaches();
        const soft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          soft.ctx,
          { floor, gridX: i % 4, gridY: Math.floor(i / 4), walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const m = soft.regionMeanRgb(0, 2, 48, 30);
        r += m.r;
        g += m.g;
        b += m.b;
      }
      return { r: r / count, g: g / count, b: b / count };
    };

    const measure2FFloorMean = (): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      const count = 16;
      for (let i = 0; i < count; i += 1) {
        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, FLOOR_THEMES[2], i % 4, Math.floor(i / 4), 0, 0, 48, 'none');
        const m = soft.regionMeanRgb(0, 0, 48, 48);
        r += m.r;
        g += m.g;
        b += m.b;
      }
      return { r: r / count, g: g / count, b: b / count };
    };

    const cap2Mean = measureFloorCapMean(2);
    const floor2Mean = measure2FFloorMean();

    const baseCapLum = relativeLuminance(p2.wallCap);
    const cap2Lum = rgbLuminance(cap2Mean);
    const floor2Lum = rgbLuminance(floor2Mean);

    // Measure live rendered wallCap gradient plateau directly from drawDungeonTile's emitted wallCap base + capShade stops
    const measureLiveWallCapGradientMean = (floor: FloorNumber): Rgb => {
      disposeTileCaches();
      const rec = createExactRecorder();
      drawDungeonTile(
        rec.ctx,
        { floor, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      const baseRgb = hexToRgb(FLOOR_THEMES[floor].palette.wallCap);
      const capGrad = rec.gradients[1];
      expect(capGrad, `${floor}F must emit wallCap linear gradient`).toBeDefined();
      const stops: Array<readonly [number, Rgba]> = [];
      for (const [off, col] of capGrad?.stops ?? []) {
        const parsed = parseColorStyle(col);
        if (parsed !== null) stops.push([off, parsed]);
      }
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      const samples = 200;
      for (let i = 0; i < samples; i += 1) {
        const t = (i + 0.5) / samples;
        let pr = 0;
        let pg = 0;
        let pb = 0;
        let a = 0;
        for (let s = 0; s < stops.length - 1; s += 1) {
          const s0 = stops[s];
          const s1 = stops[s + 1];
          if (s0 !== undefined && s1 !== undefined && t >= s0[0] && t <= s1[0]) {
            const span = s1[0] - s0[0];
            const u = span > 1e-9 ? (t - s0[0]) / span : 0;
            pr = s0[1].r * s0[1].a * (1 - u) + s1[1].r * s1[1].a * u;
            pg = s0[1].g * s0[1].a * (1 - u) + s1[1].g * s1[1].a * u;
            pb = s0[1].b * s0[1].a * (1 - u) + s1[1].b * s1[1].a * u;
            a = s0[1].a * (1 - u) + s1[1].a * u;
            break;
          }
        }
        sumR += pr + baseRgb.r * (1 - a);
        sumG += pg + baseRgb.g * (1 - a);
        sumB += pb + baseRgb.b * (1 - a);
      }
      return { r: sumR / samples, g: sumG / samples, b: sumB / samples };
    };

    // 4a. Rendered wallCap luminance lift >= 0.078 AND +100% lift on live 2F wallCap gradient plateau over #343E24 base
    expect(cap2Lum, `rendered 2F wallCap L=${cap2Lum.toFixed(5)} >= 0.078`).toBeGreaterThanOrEqual(0.078);
    const cap2PlateauMean = measureLiveWallCapGradientMean(2);
    const cap2PlateauLum = rgbLuminance(cap2PlateauMean);
    expect(
      cap2PlateauLum / baseCapLum,
      `2F wallCap gradient plateau lift ${(cap2PlateauLum / baseCapLum).toFixed(2)}x >= 2.00x (+100%) over #343E24 base`,
    ).toBeGreaterThanOrEqual(2.0);

    // 4b. Rendered wallCap / floor separation across unlit, room-lit, tight 5-tile mist, and explored states
    const unlitCr = lumContrastRatio(cap2Lum, floor2Lum);
    expect(unlitCr, `unlit CR=${unlitCr.toFixed(3)} >= 2.15`).toBeGreaterThanOrEqual(2.15);

    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const litWall = addLightRgb(cap2Mean, amberRgb, 0.165 * 0.34);
    const litFloor = addLightRgb(floor2Mean, amberRgb, 0.165 * 0.68);
    const roomLitCr = lumContrastRatio(rgbLuminance(litWall), rgbLuminance(litFloor));
    expect(roomLitCr, `room-lit CR=${roomLitCr.toFixed(3)} >= 1.75`).toBeGreaterThanOrEqual(1.75);

    const mistRibRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const accentMidRgb = hexToRgb(p2.accentMid);
    const accentDarkRgb = hexToRgb(p2.accentDark);
    let tightMistFloor = blendRgb(mistRibRgb, floor2Mean, 0.065);
    tightMistFloor = blendRgb(mistFilRgb, tightMistFloor, 0.016);
    tightMistFloor = addLightRgb(tightMistFloor, amberRgb, 0.165 * 0.68);
    tightMistFloor = blendRgb(accentMidRgb, tightMistFloor, 0.035);
    const tightMistWall = blendRgb(accentDarkRgb, addLightRgb(cap2Mean, amberRgb, 0.165 * 0.34), 0.12);
    const tightMistCr = lumContrastRatio(rgbLuminance(tightMistWall), rgbLuminance(tightMistFloor));
    expect(tightMistCr, `tight 5-tile mist CR=${tightMistCr.toFixed(3)} >= 1.65`).toBeGreaterThanOrEqual(1.65);

    const abyssRgb = hexToRgb(p2.abyssBg);
    const exploredWall = blendRgb(abyssRgb, cap2Mean, EXPLORED_WALL_FOG_ALPHA);
    const exploredFloor = blendRgb(abyssRgb, floor2Mean, EXPLORED_FLOOR_FOG_ALPHA);
    const exploredCr = lumContrastRatio(rgbLuminance(exploredWall), rgbLuminance(exploredFloor));
    expect(exploredCr, `explored CR=${exploredCr.toFixed(3)} >= 1.65`).toBeGreaterThanOrEqual(1.65);

    // 4c. wallRimColor vs rendered cap & peak cap (0.27 at t=0.88) >= 3.5:1; explored rim vs BOTH rendered cap AND peak cap >= 3.0:1 across Normal + Machado P/D/T
    const rimRgb = hexToRgb(p2.wallRimColor);
    const peakCapRgb = blendRgb(hexToRgb(STELE_LIMESTONE_COPING_LIGHT), hexToRgb(p2.wallCap), 0.27);
    const exploredPeakWall = blendRgb(abyssRgb, peakCapRgb, 0.3);
    expect(lumContrastRatio(rgbLuminance(rimRgb), cap2Lum)).toBeGreaterThanOrEqual(3.5);
    expect(lumContrastRatio(rgbLuminance(rimRgb), rgbLuminance(peakCapRgb))).toBeGreaterThanOrEqual(3.5);

    const exploredRim = blendRgb(rimRgb, exploredWall, 0.56);
    const exploredRimOnPeak = blendRgb(rimRgb, exploredPeakWall, 0.56);
    expect(lumContrastRatio(rgbLuminance(exploredRim), rgbLuminance(exploredWall))).toBeGreaterThanOrEqual(3.0);
    expect(lumContrastRatio(rgbLuminance(exploredRimOnPeak), rgbLuminance(exploredPeakWall))).toBeGreaterThanOrEqual(3.0);

    for (const [modeName, matrix] of MACHADO_MODES) {
      expect(
        lumContrastRatio(cvdLuminance(rimRgb, matrix), cvdLuminance(cap2Mean, matrix)),
        `wallRim vs rendered cap [${modeName}] >= 3.5`,
      ).toBeGreaterThanOrEqual(3.5);
      expect(
        lumContrastRatio(cvdLuminance(rimRgb, matrix), cvdLuminance(peakCapRgb, matrix)),
        `wallRim vs peak cap [${modeName}] >= 3.5`,
      ).toBeGreaterThanOrEqual(3.5);
      expect(
        lumContrastRatio(cvdLuminance(exploredRim, matrix), cvdLuminance(exploredWall, matrix)),
        `explored rim vs rendered cap [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        lumContrastRatio(cvdLuminance(exploredRimOnPeak, matrix), cvdLuminance(exploredPeakWall, matrix)),
        `explored rim vs exploredPeakWall [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }

    // 4d. drawWallRoomSeal socket (abyssBg@0.56 over cap at cy=0.30*size) minCR >= 3.1:1 across Normal + Machado P/D/T
    const sealAlpha = 0.25 + (0.26 - 0.25) * (0.3 / 0.68 / 0.62);
    const capAtSeal = blendRgb(hexToRgb(STELE_LIMESTONE_COPING_LIGHT), hexToRgb(p2.wallCap), sealAlpha);
    const sealSocket = blendRgb(abyssRgb, capAtSeal, 0.56);
    const sealRingTokens: readonly (readonly [string, Rgb])[] = [
      ['borderStrong', hexToRgb(PALETTE.borderStrong)],
      ['foeOchre', hexToRgb(PALETTE.foeOchre)],
      ['jadeBright', hexToRgb(PALETTE.jadeBright)],
      ['amberBright', hexToRgb(PALETTE.amberBright)],
      ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
      ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
      ['textPrimary', hexToRgb(PALETTE.textPrimary)],
    ];
    for (const [name, fgRgb] of sealRingTokens) {
      expect(
        lumContrastRatio(rgbLuminance(fgRgb), rgbLuminance(sealSocket)),
        `drawWallRoomSeal socket vs ${name} [Normal] >= 3.1`,
      ).toBeGreaterThanOrEqual(3.1);
      for (const [modeName, matrix] of MACHADO_MODES) {
        expect(
          lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(sealSocket, matrix)),
          `drawWallRoomSeal socket vs ${name} [${modeName}] >= 3.1`,
        ).toBeGreaterThanOrEqual(3.1);
      }
    }

    // 4e. Secret-wall crack (jadeBright@0.78 glint vs ACTUAL bare lifted cap at y=0.10 & y=0.30, AND vs dark crackInk@0.94 cleft) >= 3.0:1 across Normal + P/D/T
    const jadeRgb = hexToRgb(PALETTE.jadeBright);
    const crackInkRgb = hexToRgb(p2.crackInk);
    const capAtY10Alpha = 0.25 + (0.26 - 0.25) * (0.1 / 0.68 / 0.62);
    const capAtY10 = blendRgb(hexToRgb(STELE_LIMESTONE_COPING_LIGHT), hexToRgb(p2.wallCap), capAtY10Alpha);
    const crackCleft = blendRgb(crackInkRgb, capAtSeal, 0.94);
    const crackGlintOnY10 = blendRgb(jadeRgb, capAtY10, 0.78);
    const crackGlintOnSeal = blendRgb(jadeRgb, capAtSeal, 0.78);
    expect(lumContrastRatio(rgbLuminance(crackGlintOnY10), rgbLuminance(capAtY10))).toBeGreaterThanOrEqual(3.0);
    expect(lumContrastRatio(rgbLuminance(crackGlintOnSeal), rgbLuminance(capAtSeal))).toBeGreaterThanOrEqual(3.0);
    expect(lumContrastRatio(rgbLuminance(crackGlintOnSeal), rgbLuminance(crackCleft))).toBeGreaterThanOrEqual(3.0);
    for (const [modeName, matrix] of MACHADO_MODES) {
      expect(
        lumContrastRatio(cvdLuminance(crackGlintOnY10, matrix), cvdLuminance(capAtY10, matrix)),
        `secret crack glint vs bare cap@y=0.10 [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        lumContrastRatio(cvdLuminance(crackGlintOnSeal, matrix), cvdLuminance(capAtSeal, matrix)),
        `secret crack glint vs bare cap@y=0.30 [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        lumContrastRatio(cvdLuminance(crackGlintOnSeal, matrix), cvdLuminance(crackCleft, matrix)),
        `secret crack glint vs dark cleft [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }

    // 4f. Unlit #5CD6E4 brazier contrast (>= 10:1 floor, >= 4.5:1 rendered wallCap)
    const frostLum = relativeLuminance(p2.accentBright);
    const brazierFloorCr = lumContrastRatio(frostLum, floor2Lum);
    const brazierCapCr = lumContrastRatio(frostLum, cap2Lum);
    expect(brazierFloorCr, `unlit #5CD6E4 vs 2F floor CR=${brazierFloorCr.toFixed(2)} >= 10.0`).toBeGreaterThanOrEqual(10.0);
    expect(brazierCapCr, `unlit #5CD6E4 vs rendered 2F cap CR=${brazierCapCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);

    // 4g. Worst live 8-stack 2F floor (sampled directly from drawThemedFloorSurface:
    //     seam moss dark/mid + worst 6-fleck lichen cluster over floorWash & recessed floorBase well):
    //     L <= 0.022 and minCR >= 4.5:1 across all 19 FGs x Normal + Machado P/D/T
    const nonMossPrefixes = new Set(
      [
        p2.floorBase,
        p2.floorWash,
        p2.wallTrimSubtle,
        p2.wallTrimStrong,
        p2.crackInk,
        p2.abyssBg,
        p2.wallShadowInk,
      ].map((hex) => {
        const rgb = hexToRgb(hex);
        return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
      }),
    );
    const isLiveMossStyle = (style: string): boolean => {
      if (!style.startsWith('rgba(')) return false;
      for (const pref of nonMossPrefixes) {
        if (style.startsWith(pref)) return false;
      }
      return true;
    };
    let liveWorst8: readonly Rgba[] | null = null;
    for (let gy = 0; gy < 10 && liveWorst8 === null; gy += 1) {
      for (let gx = 0; gx < 10 && liveWorst8 === null; gx += 1) {
        const probe = createExactRecorder();
        drawThemedFloorSurface(probe.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, 48, 'none');
        if (probe.styles.includes(withAlpha(p2.floorWash, 0.84))) continue;
        const seamFillEv = probe.events.find((e) => e.kind === 'fillRect' && isLiveMossStyle(e.style));
        const seamStrokeEv = probe.events.find((e) => e.kind === 'stroke' && isLiveMossStyle(e.style));
        const lichenFillEvs = probe.events.filter((e) => e.kind === 'fill' && isLiveMossStyle(e.style));
        if (seamFillEv !== undefined && seamStrokeEv !== undefined && lichenFillEvs.length === 6) {
          const parsed: Rgba[] = [];
          const sf = parseColorStyle(seamFillEv.style);
          const ss = parseColorStyle(seamStrokeEv.style);
          if (sf !== null) parsed.push(sf);
          if (ss !== null) parsed.push(ss);
          for (const ev of lichenFillEvs) {
            const p = parseColorStyle(ev.style);
            if (p !== null) parsed.push(p);
          }
          if (parsed.length === 8) {
            liveWorst8 = parsed;
          }
        }
      }
    }
    expect(liveWorst8, 'must capture live worst-case 8-stack 2F floor patina').not.toBeNull();
    const worst8Layers: readonly Rgba[] = liveWorst8 ?? [];
    expect(worst8Layers).toHaveLength(8);
    for (const [subName, subRgb] of [
      ['floorWash', hexToRgb(p2.floorWash)],
      ['recessedWell(floorBase)', hexToRgb(p2.floorBase)],
    ] as const) {
      let cur = subRgb;
      for (const layer of worst8Layers) {
        cur = compositeRgbaOver(layer, cur);
      }
      const lum = rgbLuminance(cur);
      expect(lum, `worst 8-stack over ${subName} L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
        expect(
          lumContrastRatio(rgbLuminance(fgRgb), lum),
          `8-stack(${subName}) vs ${fgName} [Normal] >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of MACHADO_MODES) {
          expect(
            lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(cur, matrix)),
            `8-stack(${subName}) vs ${fgName} [${modeName}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 4h. Cross-floor rendered wallCap pairwise CIELAB ΔE >= 18.5 for 2F vs 1F, 3F, 4F, 5F
    for (const otherFloor of [1, 3, 4, 5] as const) {
      const otherCapPlateau = measureLiveWallCapGradientMean(otherFloor);
      const de = deltaERgb(cap2PlateauMean, otherCapPlateau);
      expect(
        de,
        `rendered wallCap CIELAB ΔE(2F vs ${otherFloor}F)=${de.toFixed(2)} >= 18.5`,
      ).toBeGreaterThanOrEqual(18.5);
    }
  });

  // ---------------------------------------------------------------------------
  // Pillar 5: Tier-1 Zero-Churn & Static Redlines
  // ---------------------------------------------------------------------------
  it('5. achieves 0 Map.set/Map.delete Tier-1 churn on STELE_LIMESTONE_COPING_LIGHT & warmed 2F wall/floor draws, saveDepth===0, and passes all static redlines across floorThemes.ts & tiles.ts', () => {
    // 5a. Direct Tier-1 zero-churn proof for STELE_LIMESTONE_COPING_LIGHT (NO warmup!)
    const copingRgb = hexToRgb(STELE_LIMESTONE_COPING_LIGHT);
    const setSpyDirect = vi.spyOn(Map.prototype, 'set');
    const delSpyDirect = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const alpha of [0.18, 0.22, 0.25, 0.26, 0.27] as const) {
        expect(withAlpha(STELE_LIMESTONE_COPING_LIGHT, alpha)).toBe(
          `rgba(${copingRgb.r}, ${copingRgb.g}, ${copingRgb.b}, ${alpha.toFixed(3)})`,
        );
      }
      expect(setSpyDirect, 'STELE_LIMESTONE_COPING_LIGHT must hit Tier-1 table with 0 Map.set').toHaveBeenCalledTimes(0);
      expect(delSpyDirect, 'STELE_LIMESTONE_COPING_LIGHT must trigger 0 Map.delete').toHaveBeenCalledTimes(0);
    } finally {
      setSpyDirect.mockRestore();
      delSpyDirect.mockRestore();
    }

    // 5b. Warmed 2F wall & floor renders trigger 0 Map.set / Map.delete & leave saveDepth === 0
    const rec = createExactRecorder();
    drawDungeonTile(
      rec.ctx,
      { floor: 2, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      48,
      0,
    );
    drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], 0, 0, 0, 0, 48, 'none');

    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 1; i <= 12; i += 1) {
        drawDungeonTile(
          rec.ctx,
          { floor: 2, gridX: i, gridY: i & 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          i * 48,
          0,
          48,
          0,
        );
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], i, i & 3, i * 48, 48, 48, 'none');
      }
      expect(rec.getSaveDepth()).toBe(0);
      expect(setSpy, 'warmed 2F wall & floor draws must trigger 0 Map.set').toHaveBeenCalledTimes(0);
      expect(delSpy, 'warmed 2F wall & floor draws must trigger 0 Map.delete').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 5c. Static redline hygiene across BOTH src/render/floorThemes.ts & src/render/tiles.ts
    const shadowToken = 'shadow' + 'Blur';
    const bareGlobalAlphaRe = new RegExp('\\.' + 'global' + 'Alpha\\b', 'g');
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectErrorToken = '@' + 'ts-expect-error';
    const eslintDisableToken = 'eslint-' + 'disable';
    const postfixBangRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    const forbiddenTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];

    const floorThemesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');

    for (const [name, src] of [
      ['src/render/floorThemes.ts', floorThemesSrc],
      ['src/render/tiles.ts', tilesSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(codeOnly.includes(shadowToken), `0 shadow-blur in ${name}`).toBe(false);
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `0 any in ${name}`).toBe(false);
      expect(src.includes(tsIgnoreToken), `0 ts-ignore in ${name}`).toBe(false);
      expect(src.includes(tsExpectErrorToken), `0 ts-expect-error in ${name}`).toBe(false);
      expect(src.includes(eslintDisableToken), `0 lint-disable directives in ${name}`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `0 postfix bang in ${name}`).toBe(false);
      const lower = src.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower.includes(term), `0 forbidden terms in ${name}`).toBe(false);
      }
    }

    // 0 bare alpha writes in floorThemes.ts, and in tiles.ts ONLY inside readSafeGlobalAlpha/writeSafeGlobalAlpha
    const ftCodeOnly = floorThemesSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(bareGlobalAlphaRe.test(ftCodeOnly), '0 bare alpha writes in floorThemes.ts').toBe(false);

    const drawRuinWallStart = tilesSrc.indexOf('function drawThemedRuinWall(');
    const drawRuinWallEnd = tilesSrc.indexOf('function hasKnownRoomMarkerStyle(');
    expect(drawRuinWallStart).toBeGreaterThan(0);
    expect(drawRuinWallEnd).toBeGreaterThan(drawRuinWallStart);
    const drawRuinWallCode = tilesSrc
      .slice(drawRuinWallStart, drawRuinWallEnd)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    bareGlobalAlphaRe.lastIndex = 0;
    expect(bareGlobalAlphaRe.test(drawRuinWallCode), '0 bare alpha writes in drawThemedRuinWall').toBe(false);
    expect(
      /\[\s*\[\s*0\s*,\s*withAlpha\s*\(/.test(drawRuinWallCode),
      '0 inline [[0, withAlpha( arrays in drawThemedRuinWall',
    ).toBe(false);

    // 0 `new Map` / `new Uint8Array` inside tryIncrementalStaticPatch..drawDungeonViewport
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(0);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotSlice = tilesSrc
      .slice(patchStart, vpStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(/\bnew\s+Map\b/.test(hotSlice), '0 new Map in tryIncrementalStaticPatch..drawDungeonViewport').toBe(false);
    expect(
      /\bnew\s+Uint8Array\b/.test(hotSlice),
      '0 new Uint8Array in tryIncrementalStaticPatch..drawDungeonViewport',
    ).toBe(false);
  });
});
