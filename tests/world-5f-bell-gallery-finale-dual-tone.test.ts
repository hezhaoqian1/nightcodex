import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BELL_GALLERY_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorMinimapPalette,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  CHAMBER_FRAMING_PIGMENTS,
  EXPLORED_FLOOR_FOG_ALPHA,
  EXPLORED_WALL_FOG_ALPHA,
  disposeTileCaches,
  drawDungeonTile,
} from '../src/render/tiles';

// =============================================================================
// Photometry, Color-Space, WCAG 2.1 AA & Machado (2009) Severity-1.0 CVD Helpers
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
  ['wallRimColor5F', hexToRgb(FLOOR_THEMES[5].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

function channelToLinear(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function rgbRec709Y(rgb: Rgb): number {
  return 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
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

function lumContrast(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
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

function parseColorStyle(style: string): Rgba | null {
  if (style.startsWith('#') && style.length === 7) {
    const rgb = hexToRgb(style);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
  if (m === null) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
}

function rgbToHsv(rgb: Rgb): { readonly hue: number; readonly satPct: number; readonly valPct: number } {
  const mx = Math.max(rgb.r, rgb.g, rgb.b);
  const mn = Math.min(rgb.r, rgb.g, rgb.b);
  const d = mx - mn;
  let hue = 0;
  if (d > 0) {
    if (mx === rgb.r) hue = ((rgb.g - rgb.b) / d) % 6;
    else if (mx === rgb.g) hue = (rgb.b - rgb.r) / d + 2;
    else hue = (rgb.r - rgb.g) / d + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  const satPct = mx === 0 ? 0 : (d / mx) * 100;
  const valPct = (mx / 255) * 100;
  return { hue, satPct, valPct };
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

// =============================================================================
// Headless Exact Vector Recorder & Accurate Butt-Capped Software Pixel Rasterizer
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
}

interface RecordedPoly {
  readonly points: readonly (readonly [number, number])[];
  readonly style: string;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
}

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly start: number;
  readonly end: number;
  readonly ccw: boolean;
  readonly lineWidth: number;
  readonly style: string;
  readonly mode: 'fill' | 'stroke';
}

interface VectorRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly polys: RecordedPoly[];
  readonly rects: RecordedRect[];
  readonly arcs: RecordedArc[];
  readonly styles: string[];
  readonly ops: string[];
  readonly getSaveDepth: () => number;
  readonly fillCount: () => number;
  readonly strokeCount: () => number;
  readonly rectOpCount: () => number;
  readonly closePathOpCount: () => number;
}

const ALPHA_PROP_NAME = 'global' + 'Alpha';

function createVectorRecorder(opts?: {
  readonly omitOptional?: boolean;
  readonly throwOn?: 'fill' | 'stroke';
}): VectorRecorder {
  const omitOptional = opts?.omitOptional === true;
  const throwOn = opts?.throwOn;
  const segs: RecordedSeg[] = [];
  const polys: RecordedPoly[] = [];
  const rects: RecordedRect[] = [];
  const arcs: RecordedArc[] = [];
  const styles: string[] = [];
  const ops: string[] = [];
  let saveDepth = 0;
  let fills = 0;
  let strokes = 0;
  let rectOps = 0;
  let closePathOps = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let alphaValue = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alphaValue: number;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingPolys: Array<Array<readonly [number, number]>> = [];
  let curPoly: Array<readonly [number, number]> | null = null;
  let pendingArcs: Array<{ cx: number; cy: number; rx: number; ry: number; start: number; end: number; ccw: boolean }> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const toX = (lx: number): number => tx + lx * sx;
  const toY = (ly: number): number => ty + ly * sy;

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : 'gradient';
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
    beginPath(): void {
      pendingSegs = [];
      pendingPolys = [];
      curPoly = null;
      pendingArcs = [];
      subStart = null;
      curPt = null;
      ops.push('B');
    },
    moveTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
      curPoly = [[wx, wy]];
      pendingPolys.push(curPoly);
      ops.push(`M(${wx.toFixed(4)},${wy.toFixed(4)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      if (curPt !== null) pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      else subStart = [wx, wy];
      curPt = [wx, wy];
      if (curPoly !== null) curPoly.push([wx, wy]);
      else {
        curPoly = [[wx, wy]];
        pendingPolys.push(curPoly);
      }
      ops.push(`L(${wx.toFixed(4)},${wy.toFixed(4)})`);
    },
    fill(): void {
      if (throwOn === 'fill') throw new Error('injected fill failure');
      fills += 1;
      styles.push(fillStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth: 0, lineCap, lineJoin, style: fillStyle, mode: 'fill' });
      }
      if (pendingArcs.length === 0) {
        for (const poly of pendingPolys) {
          const clean =
            poly.length >= 2 &&
            Math.hypot(
              (poly[0]?.[0] ?? 0) - (poly[poly.length - 1]?.[0] ?? 0),
              (poly[0]?.[1] ?? 0) - (poly[poly.length - 1]?.[1] ?? 0),
            ) < 1e-6
              ? poly.slice(0, -1)
              : poly.slice();
          if (clean.length >= 3) {
            polys.push({ points: clean, style: fillStyle });
          }
        }
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth: 0, style: fillStyle, mode: 'fill' });
      }
      ops.push(`fill:${fillStyle}`);
    },
    stroke(): void {
      if (throwOn === 'stroke') throw new Error('injected stroke failure');
      strokes += 1;
      styles.push(strokeStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth, lineCap, lineJoin, style: strokeStyle, mode: 'stroke' });
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth, style: strokeStyle, mode: 'stroke' });
      }
      ops.push(`stroke:${strokeStyle}`);
    },
  };

  Object.defineProperty(raw, ALPHA_PROP_NAME, {
    get: () => alphaValue,
    set: (v: number) => {
      alphaValue = v;
    },
    enumerable: true,
    configurable: true,
  });

  if (!omitOptional) {
    raw.save = (): void => {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, alphaValue, tx, ty, sx, sy });
      ops.push('save');
    };
    raw.restore = (): void => {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        alphaValue = top.alphaValue;
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
      }
      ops.push('restore');
    };
    raw.translate = (dx: number, dy: number): void => {
      tx += dx * sx;
      ty += dy * sy;
    };
    raw.scale = (nsx: number, nsy: number): void => {
      sx *= nsx;
      sy *= nsy;
    };
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      rectOps += 1;
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      pendingSegs.push(
        [wx, wy, wx + ww, wy],
        [wx + ww, wy, wx + ww, wy + wh],
        [wx + ww, wy + wh, wx, wy + wh],
        [wx, wy + wh, wx, wy],
      );
      pendingPolys.push([
        [wx, wy],
        [wx + ww, wy],
        [wx + ww, wy + wh],
        [wx, wy + wh],
      ]);
      curPoly = null;
      subStart = [wx, wy];
      curPt = [wx, wy];
      ops.push(`R(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)})`);
    };
    raw.arc = (cx: number, cy: number, r: number, start: number, end: number, ccw = false): void => {
      const wcx = toX(cx);
      const wcy = toY(cy);
      const wrx = Math.abs(r * sx);
      const wry = Math.abs(r * sy);
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end, ccw });
      curPt = [wcx + wrx * Math.cos(end), wcy + wry * Math.sin(end)];
      if (subStart === null) subStart = [wcx + wrx * Math.cos(start), wcy + wry * Math.sin(start)];
      ops.push(`A(${wcx.toFixed(4)},${wcy.toFixed(4)},${wrx.toFixed(4)},${wry.toFixed(4)})`);
    };
    raw.closePath = (): void => {
      closePathOps += 1;
      if (curPt !== null && subStart !== null && Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
        pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
      curPoly = null;
      ops.push('Z');
    };
    raw.fillRect = (x: number, y: number, w: number, h: number): void => {
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle });
      ops.push(`FR(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)}):${fillStyle}`);
    };
    raw.strokeRect = (): void => {
      strokes += 1;
    };
    raw.setLineDash = (): void => {};
    raw.createLinearGradient = () => ({
      addColorStop(_o: number, color: string): void {
        styles.push(color);
      },
    });
    raw.createRadialGradient = () => ({
      addColorStop(_o: number, color: string): void {
        styles.push(color);
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    segs,
    polys,
    rects,
    arcs,
    styles,
    ops,
    getSaveDepth: () => saveDepth,
    fillCount: () => fills,
    strokeCount: () => strokes,
    rectOpCount: () => rectOps,
    closePathOpCount: () => closePathOps,
  };
}

interface SoftGrad {
  readonly __softGrad: true;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: Array<readonly [number, Rgba]>;
}

function sampleSoftGrad(g: SoftGrad, lx: number, ly: number): Rgba {
  const dx = g.x1 - g.x0;
  const dy = g.y1 - g.y0;
  const d2 = dx * dx + dy * dy;
  const t = d2 > 1e-9 ? Math.max(0, Math.min(1, ((lx - g.x0) * dx + (ly - g.y0) * dy) / d2)) : 0;
  const first = g.stops[0];
  if (first === undefined || t <= first[0]) return first ? first[1] : { r: 0, g: 0, b: 0, a: 0 };
  for (let i = 0; i < g.stops.length - 1; i += 1) {
    const s0 = g.stops[i];
    const s1 = g.stops[i + 1];
    if (s0 !== undefined && s1 !== undefined && t >= s0[0] && t <= s1[0]) {
      const span = s1[0] - s0[0];
      const u = span > 1e-9 ? (t - s0[0]) / span : 0;
      const a = s0[1].a * (1 - u) + s1[1].a * u;
      if (a <= 1e-9) return { r: 0, g: 0, b: 0, a: 0 };
      const pr = s0[1].r * s0[1].a * (1 - u) + s1[1].r * s1[1].a * u;
      const pg = s0[1].g * s0[1].a * (1 - u) + s1[1].g * s1[1].a * u;
      const pb = s0[1].b * s0[1].a * (1 - u) + s1[1].b * s1[1].a * u;
      return { r: pr / a, g: pg / a, b: pb / a, a };
    }
  }
  const last = g.stops[g.stops.length - 1];
  return last ? last[1] : { r: 0, g: 0, b: 0, a: 0 };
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
  readonly getPixelRgb: (px: number, py: number) => Rgb;
  readonly regionMeanRgb: (x0: number, y0: number, x1: number, y1: number) => Rgb;
  readonly directionalGradientEnergy: () => { readonly horizEdge: number; readonly vertEdge: number };
} {
  const buf = new Float64Array(width * height * 3);
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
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
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingArcs: Array<{ cx: number; cy: number; rx: number; ry: number; start: number; end: number }> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const blendPx = (px: number, py: number, src: Rgba, cov = 1): void => {
    if (px < 0 || px >= width || py < 0 || py >= height) return;
    const a = Math.max(0, Math.min(1, src.a * cov));
    if (a <= 1e-9) return;
    const idx = (py * width + px) * 3;
    const inv = 1 - a;
    buf[idx] = src.r * a + (buf[idx] ?? 0) * inv;
    buf[idx + 1] = src.g * a + (buf[idx + 1] ?? 0) * inv;
    buf[idx + 2] = src.b * a + (buf[idx + 2] ?? 0) * inv;
  };

  const resolveColor = (style: unknown, lx: number, ly: number): Rgba | null => {
    if (typeof style === 'string') return parseColorStyle(style);
    if (style !== null && typeof style === 'object' && '__softGrad' in style) {
      return sampleSoftGrad(style as SoftGrad, lx, ly);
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
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
    },
    restore(): void {
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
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
      if (curPt !== null) pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      else subStart = [wx, wy];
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
    arc(cx: number, cy: number, r: number, start: number, end: number): void {
      const wcx = tx + cx * sx;
      const wcy = ty + cy * sy;
      const wrx = Math.abs(r * sx);
      const wry = Math.abs(r * sy);
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end });
      const steps = 16;
      const endA = end < start ? end + Math.PI * 2 : end;
      let prevX = wcx + Math.cos(start) * wrx;
      let prevY = wcy + Math.sin(start) * wry;
      for (let k = 1; k <= steps; k += 1) {
        const ang = start + ((endA - start) * k) / steps;
        const nx = wcx + Math.cos(ang) * wrx;
        const ny = wcy + Math.sin(ang) * wry;
        pendingSegs.push([prevX, prevY, nx, ny]);
        prevX = nx;
        prevY = ny;
      }
      curPt = [prevX, prevY];
    },
    closePath(): void {
      if (curPt !== null && subStart !== null && Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
        pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
    },
    setLineDash(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = wx0 + w * sx;
      const wy1 = wy0 + h * sy;
      const loX = Math.min(wx0, wx1);
      const hiX = Math.max(wx0, wx1);
      const loY = Math.min(wy0, wy1);
      const hiY = Math.max(wy0, wy1);
      const minX = Math.max(0, Math.floor(loX));
      const maxX = Math.min(width - 1, Math.floor(hiX));
      const minY = Math.max(0, Math.floor(loY));
      const maxY = Math.min(height - 1, Math.floor(hiY));
      for (let py = minY; py <= maxY; py += 1) {
        const covY = Math.max(0, Math.min(py + 1, hiY) - Math.max(py, loY));
        if (covY <= 0) continue;
        for (let px = minX; px <= maxX; px += 1) {
          const covX = Math.max(0, Math.min(px + 1, hiX) - Math.max(px, loX));
          if (covX <= 0) continue;
          const lx = sx !== 0 ? (px + 0.5 - tx) / sx : 0;
          const ly = sy !== 0 ? (py + 0.5 - ty) / sy : 0;
          const c = resolveColor(fillStyle, lx, ly);
          if (c !== null) blendPx(px, py, c, covX * covY);
        }
      }
    },
    fill(): void {
      const solid = typeof fillStyle === 'string' ? parseColorStyle(fillStyle) : null;
      if (solid === null) return;
      for (const a of pendingArcs) {
        if (Math.abs(a.end - a.start) >= Math.PI * 1.9 && a.rx > 0 && a.ry > 0) {
          const minX = Math.max(0, Math.floor(a.cx - a.rx - 1));
          const maxX = Math.min(width - 1, Math.ceil(a.cx + a.rx + 1));
          const minY = Math.max(0, Math.floor(a.cy - a.ry - 1));
          const maxY = Math.min(height - 1, Math.ceil(a.cy + a.ry + 1));
          for (let py = minY; py <= maxY; py += 1) {
            for (let px = minX; px <= maxX; px += 1) {
              const dx = (px + 0.5 - a.cx) / a.rx;
              const dy = (py + 0.5 - a.cy) / a.ry;
              if (dx * dx + dy * dy <= 1) blendPx(px, py, solid, 1);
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
        const xs = Math.max(0, Math.floor(minX));
        const xe = Math.min(width - 1, Math.ceil(maxX));
        const ys = Math.max(0, Math.floor(minY));
        const ye = Math.min(height - 1, Math.ceil(maxY));
        for (let py = ys; py <= ye; py += 1) {
          const cy = py + 0.5;
          for (let px = xs; px <= xe; px += 1) {
            const cx = px + 0.5;
            let inside = false;
            for (const [x0, y0, x1, y1] of pendingSegs) {
              if ((y0 > cy) !== (y1 > cy)) {
                const ix = x0 + ((cy - y0) * (x1 - x0)) / (y1 - y0);
                if (cx < ix) inside = !inside;
              }
            }
            if (inside) blendPx(px, py, solid, 1);
          }
        }
      }
    },
    stroke(): void {
      const solid = typeof strokeStyle === 'string' ? parseColorStyle(strokeStyle) : null;
      if (solid === null || pendingSegs.length === 0) return;
      const hw = Math.max(0.25, lineWidth * 0.5);
      const isButt = lineCap === 'butt';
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
      const xs = Math.max(0, Math.floor(minX - hw - 1));
      const xe = Math.min(width - 1, Math.ceil(maxX + hw + 1));
      const ys = Math.max(0, Math.floor(minY - hw - 1));
      const ye = Math.min(height - 1, Math.ceil(maxY + hw + 1));
      for (let py = ys; py <= ye; py += 1) {
        const cy = py + 0.5;
        for (let px = xs; px <= xe; px += 1) {
          const cx = px + 0.5;
          let maxCov = 0;
          for (const [x0, y0, x1, y1] of pendingSegs) {
            let cov = 0;
            if (isButt && Math.abs(y0 - y1) < 1e-6) {
              const loX = Math.min(x0, x1);
              const hiX = Math.max(x0, x1);
              const covX = Math.max(0, Math.min(px + 1, hiX) - Math.max(px, loX));
              const covY = Math.max(0, Math.min(py + 1, y0 + hw) - Math.max(py, y0 - hw));
              cov = covX * covY;
            } else if (isButt && Math.abs(x0 - x1) < 1e-6) {
              const loY = Math.min(y0, y1);
              const hiY = Math.max(y0, y1);
              const covX = Math.max(0, Math.min(px + 1, x0 + hw) - Math.max(px, x0 - hw));
              const covY = Math.max(0, Math.min(py + 1, hiY) - Math.max(py, loY));
              cov = covX * covY;
            } else {
              const d = pointToSegDist(cx, cy, x0, y0, x1, y1);
              cov = Math.max(0, Math.min(1, hw + 0.5 - d));
            }
            if (cov > maxCov) maxCov = cov;
          }
          if (maxCov > 0) blendPx(px, py, solid, maxCov);
        }
      }
    },
    strokeRect(): void {},
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const grad: SoftGrad = { __softGrad: true, x0, y0, x1, y1, stops: [] };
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

  const getPixelRgb = (px: number, py: number): Rgb => {
    const idx = (py * width + px) * 3;
    return { r: buf[idx] ?? 0, g: buf[idx + 1] ?? 0, b: buf[idx + 2] ?? 0 };
  };

  const pxLum = (px: number, py: number): number => rgbLuminance(getPixelRgb(px, py));

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    getPixelRgb,
    regionMeanRgb: (x0: number, y0: number, x1: number, y1: number): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * width + px) * 3;
          r += buf[idx] ?? 0;
          g += buf[idx + 1] ?? 0;
          b += buf[idx + 2] ?? 0;
          n += 1;
        }
      }
      return n > 0 ? { r: r / n, g: g / n, b: b / n } : { r: 0, g: 0, b: 0 };
    },
    directionalGradientEnergy: () => {
      let horizEdge = 0;
      let vertEdge = 0;
      for (let py = 1; py < height - 1; py += 1) {
        for (let px = 1; px < width - 1; px += 1) {
          const l = pxLum(px, py);
          horizEdge += Math.abs(pxLum(px, py + 1) - l);
          vertEdge += Math.abs(pxLum(px + 1, py) - l);
        }
      }
      return { horizEdge, vertEdge };
    },
  };
}

interface Box2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function segPaintedBox(s: RecordedSeg): Box2D {
  const hw = s.mode === 'stroke' ? s.lineWidth * 0.5 : 0;
  const isHoriz = Math.abs(s.y0 - s.y1) < 1e-6;
  const isVert = Math.abs(s.x0 - s.x1) < 1e-6;
  const padX = isHoriz && s.lineCap === 'butt' ? 0 : hw;
  const padY = isVert && s.lineCap === 'butt' ? 0 : hw;
  return {
    minX: Math.min(s.x0, s.x1) - padX,
    maxX: Math.max(s.x0, s.x1) + padX,
    minY: Math.min(s.y0, s.y1) - padY,
    maxY: Math.max(s.y0, s.y1) + padY,
  };
}

function polyBounds(pts: readonly (readonly [number, number])[]): Box2D {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of pts) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return { minX, maxX, minY, maxY };
}

function boxesOverlap(a: Box2D, b: Box2D, eps = 1e-4): boolean {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ox > eps && oy > eps;
}

function polySignedArea(pts: readonly (readonly [number, number])[]): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a === undefined || b === undefined) continue;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 * 0.5;
}

function segsProperlyIntersect(
  ax0: number,
  ay0: number,
  ax1: number,
  ay1: number,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
): boolean {
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax0, ay0, ax1, ay1, bx0, by0);
  const o2 = orient(ax0, ay0, ax1, ay1, bx1, by1);
  const o3 = orient(bx0, by0, bx1, by1, ax0, ay0);
  const o4 = orient(bx0, by0, bx1, by1, ax1, ay1);
  return ((o1 > 1e-6 && o2 < -1e-6) || (o1 < -1e-6 && o2 > 1e-6)) &&
    ((o3 > 1e-6 && o4 < -1e-6) || (o3 < -1e-6 && o4 > 1e-6));
}

function isSimplePolygon(pts: readonly (readonly [number, number])[]): boolean {
  const n = pts.length;
  if (n < 3 || Math.abs(polySignedArea(pts)) <= 1e-6) return false;
  for (let i = 0; i < n; i += 1) {
    const a0 = pts[i];
    const a1 = pts[(i + 1) % n];
    if (a0 === undefined || a1 === undefined) return false;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const b0 = pts[j];
      const b1 = pts[(j + 1) % n];
      if (b0 === undefined || b1 === undefined) return false;
      if (segsProperlyIntersect(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1])) {
        return false;
      }
    }
  }
  return true;
}

function pointInPolygon(px: number, py: number, pts: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const pi = pts[i];
    const pj = pts[j];
    if (pi === undefined || pj === undefined) continue;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function assertRecorderInBox(
  rec: VectorRecorder,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  label: string,
  eps = 1e-4,
): void {
  for (const r of rec.rects) {
    expect(r.w, `${label} rect w >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.h, `${label} rect h >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.x, `${label} rect minX`).toBeGreaterThanOrEqual(bx0 - eps);
    expect(r.x + r.w, `${label} rect maxX`).toBeLessThanOrEqual(bx1 + eps);
    expect(r.y, `${label} rect minY`).toBeGreaterThanOrEqual(by0 - eps);
    expect(r.y + r.h, `${label} rect maxY`).toBeLessThanOrEqual(by1 + eps);
  }
  for (const s of rec.segs) {
    const box = segPaintedBox(s);
    expect(box.minX, `${label} seg(${s.style}) minX`).toBeGreaterThanOrEqual(bx0 - eps);
    expect(box.maxX, `${label} seg(${s.style}) maxX`).toBeLessThanOrEqual(bx1 + eps);
    expect(box.minY, `${label} seg(${s.style}) minY`).toBeGreaterThanOrEqual(by0 - eps);
    expect(box.maxY, `${label} seg(${s.style}) maxY`).toBeLessThanOrEqual(by1 + eps);
  }
  for (const pl of rec.polys) {
    for (const [px, py] of pl.points) {
      expect(px, `${label} poly(${pl.style}) minX`).toBeGreaterThanOrEqual(bx0 - eps);
      expect(px, `${label} poly(${pl.style}) maxX`).toBeLessThanOrEqual(bx1 + eps);
      expect(py, `${label} poly(${pl.style}) minY`).toBeGreaterThanOrEqual(by0 - eps);
      expect(py, `${label} poly(${pl.style}) maxY`).toBeLessThanOrEqual(by1 + eps);
    }
  }
  for (const a of rec.arcs) {
    const hw = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
    const endA = a.end < a.start ? a.end + Math.PI * 2 : a.end;
    for (let k = 0; k <= 16; k += 1) {
      const theta = a.start + ((endA - a.start) * k) / 16;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const px = a.cx + cosT * a.rx;
      const py = a.cy + sinT * a.ry;
      const radDx = hw * Math.abs(cosT);
      const radDy = hw * Math.abs(sinT);
      expect(px - radDx, `${label} arc(${a.style}) minX`).toBeGreaterThanOrEqual(bx0 - eps);
      expect(px + radDx, `${label} arc(${a.style}) maxX`).toBeLessThanOrEqual(bx1 + eps);
      expect(py - radDy, `${label} arc(${a.style}) minY`).toBeGreaterThanOrEqual(by0 - eps);
      expect(py + radDy, `${label} arc(${a.style}) maxY`).toBeLessThanOrEqual(by1 + eps);
    }
  }
}

function assertMinimalStubMiterBounds(
  rec: VectorRecorder,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  label: string,
): void {
  assertRecorderInBox(rec, bx0, by0, bx1, by1, label);
  const eps = 1e-4;
  const strokeSegs = rec.segs.filter((s) => s.mode === 'stroke');
  for (let i = 0; i < strokeSegs.length - 1; i += 1) {
    const s1 = strokeSegs[i];
    const s2 = strokeSegs[i + 1];
    if (s1 === undefined || s2 === undefined || s1.style !== s2.style) continue;
    if (Math.hypot(s1.x1 - s2.x0, s1.y1 - s2.y0) > 1e-4) continue;
    const l1 = Math.hypot(s1.x1 - s1.x0, s1.y1 - s1.y0);
    const l2 = Math.hypot(s2.x1 - s2.x0, s2.y1 - s2.y0);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const u1x = (s1.x1 - s1.x0) / l1;
    const u1y = (s1.y1 - s1.y0) / l1;
    const u2x = (s2.x1 - s2.x0) / l2;
    const u2y = (s2.y1 - s2.y0) / l2;
    const cross = u1x * u2y - u1y * u2x;
    const dot = u1x * u2x + u1y * u2y;
    if (Math.abs(cross) < 1e-5 || 1 + dot < 1e-5) continue;
    const hw = s1.lineWidth * 0.5;
    const sign = cross > 0 ? -1 : 1;
    const n1x = -u1y;
    const n1y = u1x;
    const n2x = -u2y;
    const n2y = u2x;
    if (s1.lineJoin === 'miter') {
      const mx = s1.x1 + ((sign * hw) / (1 + dot)) * (n1x + n2x);
      const my = s1.y1 + ((sign * hw) / (1 + dot)) * (n1y + n2y);
      expect(mx, `${label} miter minX`).toBeGreaterThanOrEqual(bx0 - eps);
      expect(mx, `${label} miter maxX`).toBeLessThanOrEqual(bx1 + eps);
      expect(my, `${label} miter minY`).toBeGreaterThanOrEqual(by0 - eps);
      expect(my, `${label} miter maxY`).toBeLessThanOrEqual(by1 + eps);
    } else {
      for (const [bx, by] of [
        [s1.x1 + sign * hw * n1x, s1.y1 + sign * hw * n1y],
        [s1.x1 + sign * hw * n2x, s1.y1 + sign * hw * n2y],
      ] as const) {
        expect(bx, `${label} bevel minX`).toBeGreaterThanOrEqual(bx0 - eps);
        expect(bx, `${label} bevel maxX`).toBeLessThanOrEqual(bx1 + eps);
        expect(by, `${label} bevel minY`).toBeGreaterThanOrEqual(by0 - eps);
        expect(by, `${label} bevel maxY`).toBeLessThanOrEqual(by1 + eps);
      }
    }
  }
}

function assertTranslationParity(
  base: VectorRecorder,
  shifted: VectorRecorder,
  dx: number,
  dy: number,
  label: string,
): void {
  expect(shifted.ops.length, `${label} op count parity`).toBe(base.ops.length);
  expect(shifted.styles, `${label} style sequence parity`).toEqual(base.styles);
  expect(shifted.segs.length, `${label} seg count parity`).toBe(base.segs.length);
  expect(shifted.arcs.length, `${label} arc count parity`).toBe(base.arcs.length);
  expect(shifted.polys.length, `${label} poly count parity`).toBe(base.polys.length);
  expect(shifted.rects.length, `${label} rect count parity`).toBe(base.rects.length);
  for (let i = 0; i < base.segs.length; i += 1) {
    const a = base.segs[i];
    const b = shifted.segs[i];
    if (a === undefined || b === undefined) continue;
    expect(b.mode, `${label} seg[${i}] mode`).toBe(a.mode);
    expect(b.style, `${label} seg[${i}] style`).toBe(a.style);
    expect(b.lineWidth, `${label} seg[${i}] lineWidth`).toBeCloseTo(a.lineWidth, 6);
    expect(b.lineCap, `${label} seg[${i}] lineCap`).toBe(a.lineCap);
    expect(b.lineJoin, `${label} seg[${i}] lineJoin`).toBe(a.lineJoin);
    expect(b.x0 - a.x0, `${label} seg[${i}] dx0`).toBeCloseTo(dx, 6);
    expect(b.y0 - a.y0, `${label} seg[${i}] dy0`).toBeCloseTo(dy, 6);
    expect(b.x1 - a.x1, `${label} seg[${i}] dx1`).toBeCloseTo(dx, 6);
    expect(b.y1 - a.y1, `${label} seg[${i}] dy1`).toBeCloseTo(dy, 6);
  }
  for (let i = 0; i < base.polys.length; i += 1) {
    const a = base.polys[i];
    const b = shifted.polys[i];
    if (a === undefined || b === undefined) continue;
    expect(b.style, `${label} poly[${i}] style`).toBe(a.style);
    expect(b.points.length, `${label} poly[${i}] vertex count`).toBe(a.points.length);
    for (let j = 0; j < a.points.length; j += 1) {
      const pa = a.points[j];
      const pb = b.points[j];
      if (pa === undefined || pb === undefined) continue;
      expect(pb[0] - pa[0], `${label} poly[${i}][${j}] dx`).toBeCloseTo(dx, 6);
      expect(pb[1] - pa[1], `${label} poly[${i}][${j}] dy`).toBeCloseTo(dy, 6);
    }
  }
  for (let i = 0; i < base.arcs.length; i += 1) {
    const a = base.arcs[i];
    const b = shifted.arcs[i];
    if (a === undefined || b === undefined) continue;
    expect(b.mode, `${label} arc[${i}] mode`).toBe(a.mode);
    expect(b.style, `${label} arc[${i}] style`).toBe(a.style);
    expect(b.cx - a.cx, `${label} arc[${i}] dcx`).toBeCloseTo(dx, 6);
    expect(b.cy - a.cy, `${label} arc[${i}] dcy`).toBeCloseTo(dy, 6);
    expect(b.rx, `${label} arc[${i}] rx`).toBeCloseTo(a.rx, 6);
    expect(b.ry, `${label} arc[${i}] ry`).toBeCloseTo(a.ry, 6);
  }
}

function isHalfCentipixel(val: number): boolean {
  return Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;
}

function assertZeroDriftSeg(sb: RecordedSeg, ss: RecordedSeg, ctxLabel: string): void {
  for (const v of [sb.x0, sb.y0, sb.x1, sb.y1]) {
    expect(isHalfCentipixel(v), `${ctxLabel} (${sb.style}) val=${v.toFixed(5)} avoids .xx5 tie`).toBe(false);
  }
  expect(Math.round(ss.x0 * 100), `${ctxLabel} x0 shift`).toBe(Math.round(sb.x0 * 100) + 13700);
  expect(Math.round(ss.y0 * 100), `${ctxLabel} y0 shift`).toBe(Math.round(sb.y0 * 100) + 51300);
  expect(Math.round(ss.x1 * 100), `${ctxLabel} x1 shift`).toBe(Math.round(sb.x1 * 100) + 13700);
  expect(Math.round(ss.y1 * 100), `${ctxLabel} y1 shift`).toBe(Math.round(sb.y1 * 100) + 51300);
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 217 — [WORLD-VIS-5F-BELL-GALLERY-FINALE-DUAL-TONE-ELEVATION]
// =============================================================================

describe('[Commit 217][WORLD-VIS-5F-BELL-GALLERY-FINALE-DUAL-TONE-ELEVATION] 5F Dual-Tone Finale Elevation', () => {
  it('1. exports frozen Tier-1 BELL_GALLERY_ARCHITECTURE_PIGMENTS, locks 5F palette/minimap, satisfies WCAG 2.1 AA + Machado P/D/T >= 4.5:1 (walkable) & >= 4.0:1 (wall crest), and incurs 0 Map.set/delete churn', () => {
    expect(BELL_GALLERY_ARCHITECTURE_PIGMENTS).toBeDefined();
    expect(Object.isFrozen(BELL_GALLERY_ARCHITECTURE_PIGMENTS)).toBe(true);
    expect(BELL_GALLERY_ARCHITECTURE_PIGMENTS).toEqual({
      bellGoldInlay: '#281D07',
      sanctumSlate: '#281C2F',
      belfryGoldCrest: '#5A4918',
    });

    // Floor 5 palette & minimap remain 100% locked
    const p5 = FLOOR_THEMES[5].palette;
    const mini5 = getFloorMinimapPalette(5);
    expect(p5.abyssBg).toBe('#0B0812');
    expect(p5.floorBase).toBe('#130D1F');
    expect(p5.floorWash).toBe('#20172D');
    expect(p5.wallCap).toBe('#433358');
    expect(p5.wallRimColor).toBe('#C2B0D6');
    expect(mini5.bg).toBe(p5.abyssBg);
    expect(mini5.wallRim).toBe(p5.wallRimColor);

    const wallCapLum = relativeLuminance(p5.wallCap);
    const walkablePigments: readonly (readonly [string, string])[] = [
      ['bellGoldInlay', BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay],
      ['sanctumSlate', BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate],
    ];

    for (const [name, hex] of walkablePigments) {
      const bgRgb = hexToRgb(hex);
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `5F ${name} (${hex}) L=${bgLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(bgLum, `5F ${name} (${hex}) L < L(wallCap)`).toBeLessThan(wallCapLum);

      for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
        const crNormal = lumContrast(rgbLuminance(fgRgb), bgLum);
        expect(crNormal, `5F ${name} vs ${fgName} [Normal] CR=${crNormal.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(
          4.5,
        );
        for (const [modeName, matrix] of MACHADO_MODES) {
          const crCvd = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix));
          expect(
            crCvd,
            `5F ${name} vs ${fgName} [${modeName}] CR=${crCvd.toFixed(2)} >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Hue contrast: antique bell-gold opposes 5F amethyst violet by >= 120°; sanctumSlate stays inside amethyst band
    const goldHsv = rgbToHsv(hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay));
    const slateHsv = rgbToHsv(hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate));
    const washHsv = rgbToHsv(hexToRgb(p5.floorWash));
    expect(circularHueGap(goldHsv.hue, washHsv.hue), 'bellGoldInlay hue complement >= 120° vs 5F violet').toBeGreaterThanOrEqual(120);
    expect(slateHsv.hue, 'sanctumSlate hue inside 5F amethyst band [255°, 295°]').toBeGreaterThanOrEqual(255);
    expect(slateHsv.hue, 'sanctumSlate hue inside 5F amethyst band [255°, 295°]').toBeLessThanOrEqual(295);

    // Non-walkable belfryGoldCrest clears wallRimColor >= 4.0:1 across Normal + Machado P/D/T
    const crestRgb = hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.belfryGoldCrest);
    const rimRgb = hexToRgb(p5.wallRimColor);
    const crCrestNormal = lumContrast(rgbLuminance(rimRgb), rgbLuminance(crestRgb));
    expect(crCrestNormal, `5F belfryGoldCrest vs wallRim [Normal] CR=${crCrestNormal.toFixed(2)} >= 4.0`).toBeGreaterThanOrEqual(4.0);
    for (const [modeName, matrix] of MACHADO_MODES) {
      const crCrestCvd = lumContrast(cvdLuminance(rimRgb, matrix), cvdLuminance(crestRgb, matrix));
      expect(
        crCrestCvd,
        `5F belfryGoldCrest vs wallRim [${modeName}] CR=${crCrestCvd.toFixed(2)} >= 4.0`,
      ).toBeGreaterThanOrEqual(4.0);
    }

    // Tier-1 pre-registration: 0 Map.prototype.set / delete churn across withAlpha + live 5F draws
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of Object.values(BELL_GALLERY_ARCHITECTURE_PIGMENTS)) {
        expect(withAlpha(hex, 0.5)).toContain('rgba(');
      }
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy] of [
          [-7, -5],
          [0, 0],
          [2, 0],
          [3, 4],
        ] as const) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, -48, -96, 48, axis);
          expect(rec.getSaveDepth()).toBe(0);
        }
      }
      for (const v of [0, 1] as const) {
        const wRec = createVectorRecorder();
        drawThemedWallCapRelief(wRec.ctx, FLOOR_THEMES[5], 0, 0, 48, 48 * 0.68, 1, v);
        expect(wRec.getSaveDepth()).toBe(0);
      }
      expect(setSpy, '5F Tier-1 lookup & draws must trigger 0 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '5F Tier-1 lookup & draws must trigger 0 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }
  });

  it('2. Pillar 1: renders 5F room 2x2 raised sanctum bays (sanctumSlate + gilded L-frame) & recessed obsidian wells (sanctumSlate curb + abyssBg + hub octagonal resonator chevron), delivering stdY >= 11.0, goldPct >= 4%, lRoom in [0.0095, 0.015], lWall/lRoom >= 3.5x, <24px untouched, and 0 .xx5 drift across 48..64px', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const sanctumSlate = BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate;
    const bellGold = BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay;
    const mortarStyle = withAlpha(p5.crackInk, 0.62);

    // 2a. Structural geometry across BOTH positive 8x8 & negative 8x8 windows
    for (const [label, baseX, baseY] of [
      ['positive 8x8', 0, 0],
      ['negative 8x8', -8, -8],
    ] as const) {
      let raisedTiles = 0;
      let recessedTiles = 0;

      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, 48, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, 0, 0, 48, 48, `5F Pillar 1 ${label} (${gx},${gy})`);

          // Exact 2 full-tile fillRects preserved (floorBase + floorWash -> 0 new fillRect)
          expect(rec.rects.length, `${label} (${gx},${gy}) preserves 2 fillRects`).toBe(2);

          const slatePolys = rec.polys.filter((pl) => pl.style === sanctumSlate);
          const abyssPolys = rec.polys.filter((pl) => pl.style === p5.abyssBg);
          const goldPolys = rec.polys.filter((pl) => pl.style === bellGold);

          // Painted BEFORE Section 1 mortar stroke
          const mortarIdx = rec.ops.indexOf(`stroke:${mortarStyle}`);
          expect(mortarIdx).toBeGreaterThan(-1);

          if (blockBias === 0) {
            raisedTiles += 1;
            expect(slatePolys.length, `${label} raised (${gx},${gy}) emits 1 sanctumSlate quad`).toBe(1);
            expect(goldPolys.length, `${label} raised (${gx},${gy}) emits 1 simple bellGoldInlay L-band`).toBe(1);
            expect(abyssPolys.length, `${label} raised (${gx},${gy}) omits abyssBg basin`).toBe(0);

            const sp = slatePolys[0];
            const gp = goldPolys[0];
            expect(sp).toBeDefined();
            expect(gp).toBeDefined();
            if (sp !== undefined && gp !== undefined) {
              expect(isSimplePolygon(sp.points), `${label} raised (${gx},${gy}) slate poly simple`).toBe(true);
              expect(isSimplePolygon(gp.points), `${label} raised (${gx},${gy}) gold L-band simple non-overlapping`).toBe(
                true,
              );
              expect(gp.points.length, `${label} raised (${gx},${gy}) gold L-band is 6-vertex simple polygon`).toBe(6);
            }

            const slateIdx = rec.ops.indexOf(`fill:${sanctumSlate}`);
            const goldIdx = rec.ops.indexOf(`fill:${bellGold}`);
            expect(slateIdx).toBeGreaterThan(-1);
            expect(goldIdx).toBeGreaterThan(slateIdx);
            expect(mortarIdx).toBeGreaterThan(goldIdx);
          } else {
            recessedTiles += 1;
            expect(slatePolys.length, `${label} recessed (${gx},${gy}) emits 1 simple sanctumSlate curb L-frame`).toBe(1);
            expect(abyssPolys.length, `${label} recessed (${gx},${gy}) emits 1 abyssBg sunken basin`).toBe(1);
            expect(goldPolys.length, `${label} recessed (${gx},${gy}) emits 1 bellGoldInlay hub chevron`).toBe(1);

            const sp = slatePolys[0];
            const ap = abyssPolys[0];
            const gp = goldPolys[0];
            expect(sp).toBeDefined();
            expect(ap).toBeDefined();
            expect(gp).toBeDefined();
            if (sp !== undefined && ap !== undefined && gp !== undefined) {
              expect(isSimplePolygon(sp.points), `${label} recessed (${gx},${gy}) curb L-frame simple`).toBe(true);
              expect(sp.points.length, `${label} recessed (${gx},${gy}) curb L-frame is 6-vertex simple polygon`).toBe(6);
              expect(isSimplePolygon(ap.points), `${label} recessed (${gx},${gy}) basin poly simple`).toBe(true);
              expect(isSimplePolygon(gp.points), `${label} recessed (${gx},${gy}) hub chevron simple`).toBe(true);
              // Hub resonator chevron strictly inside sunken basin box
              const ab = polyBounds(ap.points);
              const gb = polyBounds(gp.points);
              expect(gb.minX).toBeGreaterThanOrEqual(ab.minX - 1e-4);
              expect(gb.maxX).toBeLessThanOrEqual(ab.maxX + 1e-4);
              expect(gb.minY).toBeGreaterThanOrEqual(ab.minY - 1e-4);
              expect(gb.maxY).toBeLessThanOrEqual(ab.maxY + 1e-4);
            }

            const slateIdx = rec.ops.indexOf(`fill:${sanctumSlate}`);
            const abyssIdx = rec.ops.indexOf(`fill:${p5.abyssBg}`);
            const goldIdx = rec.ops.indexOf(`fill:${bellGold}`);
            expect(slateIdx).toBeGreaterThan(-1);
            expect(abyssIdx).toBeGreaterThan(slateIdx);
            expect(goldIdx).toBeGreaterThan(abyssIdx);
            expect(mortarIdx).toBeGreaterThan(goldIdx);
          }
        }
      }
      expect(raisedTiles).toBe(32);
      expect(recessedTiles).toBe(32);
    }

    // 2b. Size gating: < 24px leaves 5F room completely untouched (0 Pillar 1 polygons)
    for (const sz of [1, 4, 8, 12, 16, 23] as const) {
      for (const [gx, gy] of [
        [0, 0],
        [2, 0],
      ] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, sz, 'none');
        expect(rec.styles.includes(sanctumSlate), `5F room @${sz}px < 24 omits sanctumSlate`).toBe(false);
        expect(rec.styles.includes(bellGold), `5F room @${sz}px < 24 omits bellGoldInlay`).toBe(false);
        expect(rec.styles.includes(p5.abyssBg), `5F room @${sz}px < 24 omits abyssBg well`).toBe(false);
      }
    }

    // 2c. Zero .xx5 centipixel drift + exact (0,0) vs (137,513) shift parity across 48..64px & bounds across 24..64px
    const bayStyles = new Set<string>([sanctumSlate, bellGold, p5.abyssBg]);
    for (const sz of [24, 32, 48, 56, 64] as const) {
      for (const [gx, gy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [2, 0],
        [3, 0],
        [2, 1],
        [3, 1],
      ] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, gx, gy, -48, -96, sz, 'none');
        assertRecorderInBox(rec, -48, -96, -48 + sz, -96 + sz, `5F Pillar 1 @${sz}px (${gx},${gy})`);
      }
    }
    for (let sz = 48; sz <= 64; sz += 1) {
      for (const [gx, gy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [2, 0],
        [3, 0],
        [2, 1],
        [3, 1],
      ] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme5, gx, gy, 0, 0, sz, 'none');
        drawThemedFloorSurface(shifted.ctx, theme5, gx, gy, 137, 513, sz, 'none');
        const bayBase = base.segs.filter((s) => s.mode === 'fill' && bayStyles.has(s.style));
        const bayShift = shifted.segs.filter((s) => s.mode === 'fill' && bayStyles.has(s.style));
        expect(bayBase.length, `5F room @${sz}px (${gx},${gy}) non-vacuous Pillar 1 poly edges`).toBeGreaterThanOrEqual(
          10,
        );
        expect(bayShift.length).toBe(bayBase.length);
        for (let i = 0; i < bayBase.length; i += 1) {
          const sb = bayBase[i];
          const ss = bayShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `5F Pillar 1 @${sz}px (${gx},${gy})`);
          }
        }
      }
    }

    // 2d. Soft-rasterized 4x4 room photometry at 48px
    const roomYs: number[] = [];
    let goldPxCount = 0;
    let totalRoomPx = 0;
    let roomR = 0;
    let roomG = 0;
    let roomB = 0;
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;
    let roomHorizEdge = 0;
    let roomVertEdge = 0;

    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme5, gx, gy, 0, 0, 48, 'none');
        const m = soft.regionMeanRgb(0, 0, 48, 48);
        roomR += m.r;
        roomG += m.g;
        roomB += m.b;
        const re = soft.directionalGradientEnergy();
        roomHorizEdge += re.horizEdge;
        roomVertEdge += re.vertEdge;

        for (let py = 0; py < 48; py += 1) {
          for (let px = 0; px < 48; px += 1) {
            const rgb = soft.getPixelRgb(px, py);
            roomYs.push(rgbRec709Y(rgb));
            totalRoomPx += 1;
            const hsv = rgbToHsv(rgb);
            if (hsv.hue >= 25 && hsv.hue <= 65 && hsv.satPct >= 25 && rgb.r > rgb.b) {
              goldPxCount += 1;
            }
          }
        }

        disposeTileCaches();
        const wallSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wallSoft.ctx,
          { floor: 5, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const wm = wallSoft.regionMeanRgb(0, 2, 48, 30);
        wallR += wm.r;
        wallG += wm.g;
        wallB += wm.b;
      }
    }

    const meanY = roomYs.reduce((acc, v) => acc + v, 0) / roomYs.length;
    const varY = roomYs.reduce((acc, v) => acc + (v - meanY) * (v - meanY), 0) / roomYs.length;
    const stdY = Math.sqrt(varY);
    const goldPct = (goldPxCount / totalRoomPx) * 100;

    const roomMean: Rgb = { r: roomR / 16, g: roomG / 16, b: roomB / 16 };
    const wallMean: Rgb = { r: wallR / 16, g: wallG / 16, b: wallB / 16 };
    const lRoom = rgbLuminance(roomMean);
    const lWall = rgbLuminance(wallMean);
    const h5Room = rgbToHsv(roomMean).hue;
    const roomAniso =
      Math.max(roomHorizEdge, roomVertEdge) / Math.max(1e-6, Math.min(roomHorizEdge, roomVertEdge));

    expect(stdY, `5F room static stdY=${stdY.toFixed(2)} >= 11.0 (>= +78% over 6.18 baseline)`).toBeGreaterThanOrEqual(
      11.0,
    );
    expect(goldPct, `5F room antique bell-gold share=${goldPct.toFixed(1)}% >= 4%`).toBeGreaterThanOrEqual(4.0);
    expect(lRoom, `5F room meanL=${lRoom.toFixed(5)} >= 0.0095`).toBeGreaterThanOrEqual(0.0095);
    expect(lRoom, `5F room meanL=${lRoom.toFixed(5)} <= 0.015`).toBeLessThanOrEqual(0.015);
    expect(lWall / lRoom, `5F lWall/lRoom=${(lWall / lRoom).toFixed(2)}x >= 3.5x`).toBeGreaterThanOrEqual(3.5);
    expect(h5Room, `5F room hue=${h5Room.toFixed(1)}° in [255°, 295°]`).toBeGreaterThanOrEqual(255);
    expect(h5Room, `5F room hue=${h5Room.toFixed(1)}° in [255°, 295°]`).toBeLessThanOrEqual(295);
    expect(roomAniso, `5F room anisotropy=${roomAniso.toFixed(2)} < 1.35`).toBeLessThan(1.35);

    // Lit & explored anti-inversion
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const lLitWall = rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34));
    const lLitRoom = rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68));
    expect(lLitWall, `5F lit wall (${lLitWall.toFixed(5)}) > lit room (${lLitRoom.toFixed(5)})`).toBeGreaterThan(
      lLitRoom,
    );

    const abyssRgb = hexToRgb(p5.abyssBg);
    const lExpWall = rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA));
    const lExpRoom = rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA));
    expect(lExpWall / lExpRoom, `5F explored wall/room=${(lExpWall / lExpRoom).toFixed(2)}x >= 3.0x`).toBeGreaterThanOrEqual(
      3.0,
    );
  });

  it('3. Pillar 2: deepens 5F corridor obsidian troughs & central nave channel and adds continuous bellGoldInlay harmonic runner rails, achieving Floor/Corr (Y) >= 1.38 on H & V, lWall/lCorr >= 4.0x, 0 new fills/fillRects/rgba, and exact rail clearance across 24..64px', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const bellGold = BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay;
    const spineGrooveStyle = withAlpha(p5.crackInk, 0.6);
    const ribMidStyle = withAlpha(p5.accentMid, 0.3);
    const spineInnerStyle = withAlpha(p5.wallTrimStrong, 0.22);
    const patinaDarkStyle = withAlpha(p5.crackInk, 0.28);
    const patinaSheenStyle = withAlpha(p5.wallTrimSubtle, 0.12);
    const studCollarStyle = withAlpha(p5.crackInk, 0.5);
    const studCoreStyle = withAlpha(p5.accentMid, 0.3);

    const corrRgba = new Set<string>();
    const combinedRgba = new Set<string>();

    // Room & wall means over 4x4 grid
    let roomYSum = 0;
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        const roomSoft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(roomSoft.ctx, theme5, gx, gy, 0, 0, 48, 'none');
        roomYSum += rgbRec709Y(roomSoft.regionMeanRgb(0, 0, 48, 48));

        const roomVec = createVectorRecorder();
        drawThemedFloorSurface(roomVec.ctx, theme5, gx, gy, 0, 0, 48, 'none');
        for (const s of roomVec.styles) if (s.startsWith('rgba(')) combinedRgba.add(s);

        disposeTileCaches();
        const wallSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wallSoft.ctx,
          { floor: 5, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const wm = wallSoft.regionMeanRgb(0, 2, 48, 30);
        wallR += wm.r;
        wallG += wm.g;
        wallB += wm.b;
      }
    }
    const roomMeanY = roomYSum / 16;
    const lWall = rgbLuminance({ r: wallR / 16, g: wallG / 16, b: wallB / 16 });

    let hCorrYSum = 0;
    let vCorrYSum = 0;
    let hCorrR = 0;
    let hCorrG = 0;
    let hCorrB = 0;
    let vCorrR = 0;
    let vCorrG = 0;
    let vCorrB = 0;

    for (let i = 0; i < 16; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;

        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme5, gx, gy, 0, 0, 48, axis);
        const m = soft.regionMeanRgb(0, 0, 48, 48);
        if (horiz) {
          hCorrYSum += rgbRec709Y(m);
          hCorrR += m.r;
          hCorrG += m.g;
          hCorrB += m.b;
        } else {
          vCorrYSum += rgbRec709Y(m);
          vCorrR += m.r;
          vCorrG += m.g;
          vCorrB += m.b;
        }

        const vec = createVectorRecorder();
        drawThemedFloorSurface(vec.ctx, theme5, gx, gy, 0, 0, 48, axis);
        expect(vec.getSaveDepth()).toBe(0);
        assertRecorderInBox(vec, 0, 0, 48, 48, `5F ${axis} (${gx},${gy})`);
        for (const s of vec.styles) {
          if (s.startsWith('rgba(')) {
            corrRgba.add(s);
            combinedRgba.add(s);
          }
        }

        // Zero new fillRects (1 base + 2 chambers + 1 nave wash = 4) and zero new path fills
        expect(vec.rects.length, `5F ${axis} (${gx},${gy}) preserves 4 fillRects`).toBe(4);
        const patinaArcs = vec.arcs.filter(
          (a) => a.mode === 'fill' && (a.style === patinaDarkStyle || a.style === patinaSheenStyle),
        );
        const studPolys = vec.polys.filter((pl) => pl.style === studCollarStyle || pl.style === studCoreStyle);
        expect(vec.fillCount(), `5F ${axis} (${gx},${gy}) 0 new path fill()`).toBe(
          patinaArcs.length + studPolys.length,
        );

        // Step 2b + 2c: 5 continuous abyssBg channels (2 outer troughs lw=0.14 + 2 runner bays lw=0.12 + 1 central nave lw=0.24)
        const abyssSegs = vec.segs.filter((s) => s.mode === 'stroke' && s.style === p5.abyssBg);
        expect(abyssSegs.length, `5F ${axis} (${gx},${gy}) emits 5 continuous abyssBg channels`).toBe(5);
        const outerTroughs = abyssSegs.filter((s) => Math.abs(s.lineWidth - 48 * 0.14) < 1e-4);
        const runnerBays = abyssSegs.filter((s) => Math.abs(s.lineWidth - 48 * 0.12) < 1e-4);
        const centralNave = abyssSegs.filter(
          (s) =>
            Math.abs(s.lineWidth - 48 * 0.24) < 1e-4 &&
            (horiz
              ? Math.abs(s.y0 - 24) < 1e-4 && Math.abs(s.y1 - 24) < 1e-4 && Math.abs(s.x0) < 1e-4 && Math.abs(s.x1 - 48) < 1e-4
              : Math.abs(s.x0 - 24) < 1e-4 && Math.abs(s.x1 - 24) < 1e-4 && Math.abs(s.y0) < 1e-4 && Math.abs(s.y1 - 48) < 1e-4),
        );
        expect(outerTroughs.length).toBe(2);
        expect(runnerBays.length).toBe(2);
        expect(centralNave.length, `5F ${axis} (${gx},${gy}) emits central velvet-obsidian nave channel`).toBe(1);

        // Step 2d: 2 continuous bellGoldInlay runner rails (lw=0.02 at 0.31 & 0.69)
        const goldRails = vec.segs.filter((s) => s.mode === 'stroke' && s.style === bellGold);
        expect(goldRails.length, `5F ${axis} (${gx},${gy}) emits 2 continuous bellGoldInlay runner rails`).toBe(2);
        for (const gr of goldRails) {
          expect(gr.lineCap).toBe('butt');
          expect(gr.lineWidth).toBeCloseTo(48 * 0.02, 5);
          if (horiz) {
            expect(gr.x0).toBe(0);
            expect(gr.x1).toBe(48);
          } else {
            expect(gr.y0).toBe(0);
            expect(gr.y1).toBe(48);
          }
        }
      }
    }

    // Photometric separation thresholds
    const hCorrMeanY = hCorrYSum / 16;
    const vCorrMeanY = vCorrYSum / 16;
    const lHCorr = rgbLuminance({ r: hCorrR / 16, g: hCorrG / 16, b: hCorrB / 16 });
    const lVCorr = rgbLuminance({ r: vCorrR / 16, g: vCorrG / 16, b: vCorrB / 16 });

    expect(roomMeanY / hCorrMeanY, `5F Floor/H-Corr (Y)=${(roomMeanY / hCorrMeanY).toFixed(2)} >= 1.38`).toBeGreaterThanOrEqual(1.38);
    expect(roomMeanY / vCorrMeanY, `5F Floor/V-Corr (Y)=${(roomMeanY / vCorrMeanY).toFixed(2)} >= 1.38`).toBeGreaterThanOrEqual(1.38);
    expect(lWall / lHCorr, `5F lWall/lHCorr=${(lWall / lHCorr).toFixed(2)}x >= 4.0x`).toBeGreaterThanOrEqual(4.0);
    expect(lWall / lVCorr, `5F lWall/lVCorr=${(lWall / lVCorr).toFixed(2)}x >= 4.0x`).toBeGreaterThanOrEqual(4.0);
    expect(corrRgba.size, `5F corridor rgba budget=${corrRgba.size} <= 18`).toBeLessThanOrEqual(18);
    expect(combinedRgba.size, `5F combined rgba budget=${combinedRgba.size} <= 22`).toBeLessThanOrEqual(22);

    // Size gating (< 24 omits bellGoldInlay rails; < 16 omits Step 2c channels)
    for (const sz of [8, 12, 16, 23] as const) {
      const rec = createVectorRecorder();
      drawThemedFloorSurface(rec.ctx, theme5, 7, 3, 0, 0, sz, 'horizontal');
      expect(rec.styles.includes(bellGold), `5F corr @${sz}px < 24 omits bellGoldInlay rails`).toBe(false);
    }

    // Exact zero stroke edge overlap between bellGoldInlay rails and sleeper ribs / spine grooves across 24..64px
    for (const sz of [24, 25, 32, 48, 56, 64] as const) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, 7, 3, 0, 0, sz, axis);
        assertRecorderInBox(rec, 0, 0, sz, sz, `5F corr Pillar 2 @${sz}px ${axis}`);

        const goldRails = rec.segs.filter((s) => s.mode === 'stroke' && s.style === bellGold);
        const sleeperRibs = rec.segs.filter(
          (s) =>
            s.mode === 'stroke' &&
            (s.style === p5.wallShadowInk || s.style === ribMidStyle || s.style === spineInnerStyle) &&
            (horiz ? Math.abs(s.x0 - s.x1) < 1e-4 : Math.abs(s.y0 - s.y1) < 1e-4),
        );
        const spineGrooves = rec.segs.filter(
          (s) =>
            s.mode === 'stroke' &&
            s.style === spineGrooveStyle &&
            (horiz
              ? Math.abs(s.y0 - s.y1) < 1e-4 && Math.abs(s.x0) < 1e-4 && Math.abs(s.x1 - sz) < 1e-4
              : Math.abs(s.x0 - s.x1) < 1e-4 && Math.abs(s.y0) < 1e-4 && Math.abs(s.y1 - sz) < 1e-4),
        );

        expect(goldRails.length).toBe(2);
        expect(sleeperRibs.length).toBe(12);
        expect(spineGrooves.length).toBe(2);

        for (const gr of goldRails) {
          const grBox = segPaintedBox(gr);
          for (const rb of sleeperRibs) {
            expect(
              boxesOverlap(grBox, segPaintedBox(rb), 1e-4),
              `5F ${axis} @${sz}px bellGoldInlay rail must not overlap sleeper rib (${rb.style})`,
            ).toBe(false);
          }
          for (const sg of spineGrooves) {
            expect(
              boxesOverlap(grBox, segPaintedBox(sg), 1e-4),
              `5F ${axis} @${sz}px bellGoldInlay rail must clear spine groove`,
            ).toBe(false);
          }
        }
      }
    }

    // Zero .xx5 centipixel drift across 48..64px on all Pillar 2 strokes
    for (let sz = 48; sz <= 64; sz += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme5, 7, 3, 0, 0, sz, axis);
        drawThemedFloorSurface(shifted.ctx, theme5, 7, 3, 137, 513, sz, axis);
        const goldBase = base.segs.filter((s) => s.mode === 'stroke' && s.style === bellGold);
        const goldShift = shifted.segs.filter((s) => s.mode === 'stroke' && s.style === bellGold);
        expect(goldBase.length).toBe(2);
        expect(goldShift.length).toBe(2);
        for (let i = 0; i < goldBase.length; i += 1) {
          const sb = goldBase[i];
          const ss = goldShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `5F ${axis} Pillar 2 goldRail @${sz}px`);
          }
        }
      }
    }
  });

  it('4. Pillar 3: renders 5F wall-cap v1 origin-free cast bell-gold medallion & twin cheek plaques with v0 bit-identical, exact translation invariance across 48..64px, >= 1,500 fuzz boxes + 5-method stub, 0 collisions, and 0 rect/closePath calls', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const goldCrest = BELL_GALLERY_ARCHITECTURE_PIGMENTS.belfryGoldCrest;
    const bellAccentStyle = withAlpha(p5.accentMid, 0.44);
    const corniceStyle = withAlpha(p5.wallTrimStrong, 0.68);
    const frameStyle = withAlpha(p5.wallShadowInk, 0.72);

    // 4a. v0 stays 100% bit-identical
    const v0Rec = createVectorRecorder();
    drawThemedWallCapRelief(v0Rec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0Rec.getSaveDepth()).toBe(0);
    expect(v0Rec.styles).toEqual([withAlpha(p5.wallTrimStrong, 0.3), frameStyle]);
    expect(v0Rec.polys).toHaveLength(0);
    expect(v0Rec.styles.includes(goldCrest)).toBe(false);

    // 4b. v1 at 48px emits 1 single belfryGoldCrest fill() pass with inner bell medallion + 2 symmetrical cheek plaques
    const v1Rec = createVectorRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    expect(v1Rec.rectOpCount(), '5F wallCap v1 emits 0 ctx.rect()').toBe(0);
    expect(v1Rec.styles.filter((s) => s === goldCrest).length, '5F wallCap v1 emits 1 single belfryGoldCrest fill pass').toBe(1);

    // Minimal 5-method stub (no closePath/rect/arc): closes all 3 belfryGoldCrest sub-polygons via lineTo
    const v1MinRec = createVectorRecorder({ omitOptional: true });
    drawThemedWallCapRelief(v1MinRec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1MinRec.styles.filter((s) => s === goldCrest).length).toBe(1);
    expect(v1MinRec.polys.filter((pl) => pl.style === goldCrest).length).toBe(3);

    const goldPolys = v1Rec.polys.filter((pl) => pl.style === goldCrest);
    expect(goldPolys.length, '5F wallCap v1 emits 3 belfryGoldCrest sub-polygons (1 bell medallion + 2 cheek plaques)').toBe(3);

    const goldBell = goldPolys.find((pl) => pl.points.length === 6);
    const goldPlaques = goldPolys.filter((pl) => pl.points.length === 4);
    expect(goldBell, '5F wallCap v1 emits 6-vertex cast-gold bell medallion').toBeDefined();
    expect(goldPlaques.length, '5F wallCap v1 emits 2 symmetrical 4-vertex cheek plaques').toBe(2);

    // Paint order: bell fill -> belfryGoldCrest fill -> flutes/clapper stroke -> outer frame stroke
    const idxBellFill = v1Rec.ops.indexOf(`fill:${bellAccentStyle}`);
    const idxGoldFill = v1Rec.ops.indexOf(`fill:${goldCrest}`);
    const idxFluteStroke = v1Rec.ops.indexOf(`stroke:${bellAccentStyle}`);
    const idxFrameStroke = v1Rec.ops.indexOf(`stroke:${frameStyle}`);
    expect(idxBellFill).toBeGreaterThan(-1);
    expect(idxGoldFill).toBeGreaterThan(idxBellFill);
    expect(idxFluteStroke).toBeGreaterThan(idxGoldFill);
    expect(idxFrameStroke).toBeGreaterThan(idxFluteStroke);

    // Cast-gold bell medallion strictly contained inside carved bell silhouette
    const outerBellPoly = v1Rec.polys.find((pl) => pl.style === bellAccentStyle);
    expect(outerBellPoly).toBeDefined();
    if (goldBell !== undefined && outerBellPoly !== undefined) {
      expect(isSimplePolygon(goldBell.points)).toBe(true);
      for (const [px, py] of goldBell.points) {
        expect(
          pointInPolygon(px, py, outerBellPoly.points),
          `gold bell vertex (${px.toFixed(2)},${py.toFixed(2)}) strictly inside carved bell silhouette`,
        ).toBe(true);
      }
    }

    // 4c. Exact origin-free translation invariance across (0,0) vs (-48.25,-31.75), (137,513), (100000,-100000)
    //     + zero .xx5 centipixel drift across 48..64px
    const shifts: readonly (readonly [number, number])[] = [
      [-48.25, -31.75],
      [137, 513],
      [100000, -100000],
    ];
    for (let sz = 48; sz <= 64; sz += 1) {
      const capH = sz * 0.68;
      const scale = sz / 48;
      const base = createVectorRecorder();
      drawThemedWallCapRelief(base.ctx, theme5, 0, 0, sz, capH, scale, 1);
      for (const [dx, dy] of shifts) {
        const shifted = createVectorRecorder();
        drawThemedWallCapRelief(shifted.ctx, theme5, dx, dy, sz, capH, scale, 1);
        assertTranslationParity(base, shifted, dx, dy, `5F wallCap v1 @${sz}px shift(${dx},${dy})`);
      }
      const shiftedStd = createVectorRecorder();
      drawThemedWallCapRelief(shiftedStd.ctx, theme5, 137, 513, sz, capH, scale, 1);
      const goldBaseSegs = base.segs.filter((s) => s.mode === 'fill' && s.style === goldCrest);
      const goldShiftSegs = shiftedStd.segs.filter((s) => s.mode === 'fill' && s.style === goldCrest);
      expect(goldBaseSegs.length).toBe(14);
      expect(goldShiftSegs.length).toBe(14);
      for (let i = 0; i < goldBaseSegs.length; i += 1) {
        const sb = goldBaseSegs[i];
        const ss = goldShiftSegs[i];
        if (sb !== undefined && ss !== undefined) {
          assertZeroDriftSeg(sb, ss, `5F wallCap v1 belfryGoldCrest @${sz}px`);
        }
      }
    }

    // 4d. >= 1,500 fuzz boxes + 5-method minimal stub + zero OOB & zero collisions with flutes/bell/frame/cornice
    const fuzzSizes = [8.9, 10, 12, 16, 20, 24, 32, 40, 48, 56, 64, 96] as const;
    const fuzzCapHs = [7.2, 8.5, 11, 14, 18, 24, 32.64, 44, 64] as const;
    const fuzzScales = [0.15, 0.33, 0.6, 1, 2.5, 6] as const;
    const fuzzOrigins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-48.25, -31.75],
      [137, 513],
    ];
    let fuzzCount = 0;
    let sawGoldBellFuzz = 0;
    let sawGoldPlaquesFuzz = 0;

    for (const sz of fuzzSizes) {
      for (const capH of fuzzCapHs) {
        const padX = sz * 0.16;
        const padY = capH * 0.22;
        const rw = sz - padX * 2;
        const rh = capH - padY * 2;
        if (rw < 6 || rh < 4) continue;
        for (const sc of fuzzScales) {
          for (const [ox, oy] of fuzzOrigins) {
            fuzzCount += 1;
            const fullRec = createVectorRecorder();
            fullRec.ctx.lineCap = 'round';
            fullRec.ctx.lineJoin = 'bevel';
            fullRec.ctx.lineWidth = 2.5;
            fullRec.ctx.strokeStyle = '#112233';
            fullRec.ctx.fillStyle = '#332211';
            drawThemedWallCapRelief(fullRec.ctx, theme5, ox, oy, sz, capH, sc, 1);
            expect(fullRec.getSaveDepth()).toBe(0);
            expect(fullRec.ctx.lineCap).toBe('round');
            expect(fullRec.ctx.lineJoin).toBe('bevel');
            expect(fullRec.ctx.lineWidth).toBe(2.5);
            expect(fullRec.ctx.strokeStyle).toBe('#112233');
            expect(fullRec.ctx.fillStyle).toBe('#332211');
            expect(fullRec.rectOpCount()).toBe(0);
            assertRecorderInBox(
              fullRec,
              ox + padX,
              oy + padY,
              ox + padX + rw,
              oy + padY + rh,
              `5F wallCap v1 fuzz(${sz}x${capH}@s=${sc})@(${ox},${oy})`,
            );

            const fuzzGoldPolys = fullRec.polys.filter((pl) => pl.style === goldCrest);
            const fuzzOuterBell = fullRec.polys.find((pl) => pl.style === bellAccentStyle);
            const fuzzFrameSegs = fullRec.segs.filter((s) => s.mode === 'stroke' && s.style === frameStyle);
            const fuzzCorniceSegs = fullRec.segs.filter((s) => s.mode === 'stroke' && s.style === corniceStyle);
            const fuzzAccentSegs = fullRec.segs.filter((s) => s.mode === 'stroke' && s.style === bellAccentStyle);
            const cx = ox + padX + rw * 0.5;
            const fuzzFlutes = fuzzAccentSegs.filter(
              (s) => Math.abs(s.x0 - s.x1) < 1e-4 && Math.abs(s.x0 - cx) > 0.2,
            );

            const fuzzGoldBell = fuzzGoldPolys.find((pl) => pl.points.length === 6);
            const fuzzGoldPlaques = fuzzGoldPolys.filter((pl) => pl.points.length === 4);

            if (fuzzGoldBell !== undefined) {
              sawGoldBellFuzz += 1;
              expect(isSimplePolygon(fuzzGoldBell.points)).toBe(true);
              expect(fuzzOuterBell).toBeDefined();
              if (fuzzOuterBell !== undefined) {
                for (const [px, py] of fuzzGoldBell.points) {
                  expect(pointInPolygon(px, py, fuzzOuterBell.points)).toBe(true);
                }
              }
              const gbBox = polyBounds(fuzzGoldBell.points);
              for (const fsSeg of fuzzFrameSegs) {
                expect(boxesOverlap(gbBox, segPaintedBox(fsSeg))).toBe(false);
              }
              for (const fl of fuzzFlutes) {
                expect(boxesOverlap(gbBox, segPaintedBox(fl))).toBe(false);
              }
            }

            if (fuzzGoldPlaques.length > 0) {
              sawGoldPlaquesFuzz += 1;
              expect(fuzzGoldPlaques.length).toBe(2);
              const outerBellBox = fuzzOuterBell !== undefined ? polyBounds(fuzzOuterBell.points) : null;
              for (const pl of fuzzGoldPlaques) {
                expect(isSimplePolygon(pl.points)).toBe(true);
                const plBox = polyBounds(pl.points);
                for (const fl of fuzzFlutes) {
                  expect(boxesOverlap(plBox, segPaintedBox(fl))).toBe(false);
                }
                for (const fsSeg of fuzzFrameSegs) {
                  expect(boxesOverlap(plBox, segPaintedBox(fsSeg))).toBe(false);
                }
                for (const csSeg of fuzzCorniceSegs) {
                  expect(boxesOverlap(plBox, segPaintedBox(csSeg))).toBe(false);
                }
                if (outerBellBox !== null) {
                  expect(boxesOverlap(plBox, outerBellBox)).toBe(false);
                }
              }
              const p0 = fuzzGoldPlaques[0];
              const p1 = fuzzGoldPlaques[1];
              if (p0 !== undefined && p1 !== undefined) {
                expect(boxesOverlap(polyBounds(p0.points), polyBounds(p1.points))).toBe(false);
              }
            }

            if (ox === 0 && oy === 0) {
              const minRec = createVectorRecorder({ omitOptional: true });
              expect(() => drawThemedWallCapRelief(minRec.ctx, theme5, ox, oy, sz, capH, sc, 1)).not.toThrow();
              expect(minRec.styles.length).toBeGreaterThanOrEqual(2);
              assertMinimalStubMiterBounds(
                minRec,
                ox + padX,
                oy + padY,
                ox + padX + rw,
                oy + padY + rh,
                `5F wallCap v1 5-method fuzz(${sz}x${capH}@s=${sc})`,
              );
            }
          }
        }
      }
    }
    expect(fuzzCount, `5F wallCap v1 verified >= 1,500 fuzz boxes (actual=${fuzzCount})`).toBeGreaterThanOrEqual(1500);
    expect(sawGoldBellFuzz, `5F wallCap v1 fuzz exercised gold bell medallions (actual=${sawGoldBellFuzz})`).toBeGreaterThan(800);
    expect(sawGoldPlaquesFuzz, `5F wallCap v1 fuzz exercised twin gold cheek plaques (actual=${sawGoldPlaquesFuzz})`).toBeGreaterThan(200);

    // 4e. Throwing fill/stroke unwinds pen state cleanly with saveDepth === 0
    for (const failOp of ['fill', 'stroke'] as const) {
      const throwRec = createVectorRecorder({ throwOn: failOp });
      throwRec.ctx.lineCap = 'round';
      throwRec.ctx.lineJoin = 'bevel';
      throwRec.ctx.lineWidth = 3.25;
      throwRec.ctx.strokeStyle = '#123456';
      throwRec.ctx.fillStyle = '#654321';
      expect(() => drawThemedWallCapRelief(throwRec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, 1)).toThrow(
        `injected ${failOp} failure`,
      );
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.ctx.lineCap).toBe('round');
      expect(throwRec.ctx.lineJoin).toBe('bevel');
      expect(throwRec.ctx.lineWidth).toBe(3.25);
      expect(throwRec.ctx.strokeStyle).toBe('#123456');
      expect(throwRec.ctx.fillStyle).toBe('#654321');
    }
  });

  it('5. enforces source redlines, zero render-hot-path allocations, Tier-1 registration, origin-free wall-cap code, and zero cross-floor drift on 1F..4F', () => {
    // 5a. Static source-guard redlines on BOTH src/render/floorThemes.ts AND this test file
    const shadowToken = 'shadow' + 'Blur';
    const alphaToken = 'global' + 'Alpha';
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectToken = '@' + 'ts-expect-error';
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

    for (const relPath of [
      'src/render/floorThemes.ts',
      'tests/world-5f-bell-gallery-finale-dual-tone.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src.includes(shadowToken), `${relPath}: 0 shadow blur token`).toBe(false);
      expect(src.includes(alphaToken), `${relPath}: 0 raw global alpha token`).toBe(false);
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${relPath}: 0 any`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath}: 0 lint-disable`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${relPath}: 0 postfix bang`).toBe(false);
      const lower = src.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower.includes(term), `${relPath}: 0 forbidden terminology`).toBe(false);
      }
    }

    // 5b. Non-vacuous static guards on src/render/floorThemes.ts hot paths & Tier-1 registration
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const regBlockStart = themesSrc.indexOf('const uniqueThemeHexes = new Set<string>();');
    const regBlockEnd = themesSrc.indexOf('registerAlphaTableHexes(Array.from(uniqueThemeHexes));', regBlockStart);
    expect(regBlockStart).toBeGreaterThan(-1);
    expect(regBlockEnd).toBeGreaterThan(regBlockStart);
    const regBlock = themesSrc.slice(regBlockStart, regBlockEnd);
    expect(regBlock, 'Tier-1 init block registers BELL_GALLERY_ARCHITECTURE_PIGMENTS').toContain(
      'BELL_GALLERY_ARCHITECTURE_PIGMENTS',
    );

    const extractFnBody = (fnSignature: string): string => {
      const start = themesSrc.indexOf(fnSignature);
      expect(start, `locate ${fnSignature}`).toBeGreaterThan(-1);
      const nextFn = themesSrc.indexOf('\nfunction ', start + fnSignature.length);
      const nextExport = themesSrc.indexOf('\nexport ', start + fnSignature.length);
      const end =
        nextFn === -1
          ? nextExport
          : nextExport === -1
            ? nextFn
            : Math.min(nextFn, nextExport);
      return themesSrc.slice(start, end === -1 ? themesSrc.length : end);
    };

    const hotAllocRe = /\bnew\s+(?:Map|Set|Uint\d+Array|Int\d+Array|Float\d+Array)\b/;
    const fnCorr = extractFnBody('function drawBellGalleryCorridor(');
    const fnFloor = extractFnBody('function drawBellGalleryFloor(');
    const fnWall = extractFnBody('function drawBellGalleryWallCapArchitraveRelief(');

    expect(hotAllocRe.test(fnCorr), 'drawBellGalleryCorridor: 0 render-hot-path allocations').toBe(false);
    expect(hotAllocRe.test(fnFloor), 'drawBellGalleryFloor: 0 render-hot-path allocations').toBe(false);
    expect(hotAllocRe.test(fnWall), 'drawBellGalleryWallCapArchitraveRelief: 0 render-hot-path allocations').toBe(false);
    expect(fnWall, 'drawBellGalleryWallCapArchitraveRelief uses origin-free innerW = rw - strokeW').toContain(
      'const innerW = rw - strokeW;',
    );
    expect(fnWall, 'drawBellGalleryWallCapArchitraveRelief uses origin-free innerH = rh - strokeW').toContain(
      'const innerH = rh - strokeW;',
    );
    expect(fnWall.includes('.closePath('), 'drawBellGalleryWallCapArchitraveRelief: 0 direct closePath calls').toBe(
      false,
    );

    // 5c. Zero cross-floor drift on Floors 1..4 (deterministic rooms, corridors, wall caps)
    const otherFloors: readonly FloorNumber[] = [1, 2, 3, 4];
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    for (const floor of otherFloors) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of axes) {
        for (const [gx, gy] of [
          [0, 0],
          [3, 2],
          [-2, -1],
        ] as const) {
          const a = createVectorRecorder();
          const b = createVectorRecorder();
          drawThemedFloorSurface(a.ctx, theme, gx, gy, 0, 0, 48, axis);
          drawThemedFloorSurface(b.ctx, theme, gx, gy, 0, 0, 48, axis);
          expect(a.getSaveDepth()).toBe(0);
          expect(a.ops.length).toBeGreaterThan(0);
          expect(a.ops).toEqual(b.ops);
        }
      }
      for (const variant of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        drawThemedWallCapRelief(wb.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops.length).toBeGreaterThan(0);
        expect(wa.ops).toEqual(wb.ops);
      }
    }
  });

  it('6. enforces stacked static + dynamic Machado P/D/T >= 4.5:1 & anti-inversion on bellGoldInlay and sanctumSlate across 5F room motifs, Pass 2a-bell, Pass 2a-chamber-framing, Pass 2c-bell, and Pass 3', () => {
    const p5 = FLOOR_THEMES[5].palette;
    const wallCapRgb = hexToRgb(p5.wallCap);
    const wallCapLum = rgbLuminance(wallCapRgb);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const litWallCap165 = rgbLuminance(addLightRgb(wallCapRgb, amberRgb, 0.165 * 0.34));
    const litWallCap209 = rgbLuminance(addLightRgb(wallCapRgb, amberRgb, 0.209 * 0.34));

    const all20Fgs: readonly (readonly [string, Rgb])[] = [
      ...ALL_19_FOREGROUNDS,
      ['clanSeal', hexToRgb(PALETTE.clanSeal)],
    ];
    expect(all20Fgs).toHaveLength(20);

    const assertFullWcagAndAntiInversion = (
      comp: Rgb,
      label: string,
      maxLum: number,
    ): void => {
      const lum = rgbLuminance(comp);
      expect(lum, `${label} L=${lum.toFixed(5)} <= ${maxLum}`).toBeLessThanOrEqual(maxLum);
      expect(lum, `${label} L=${lum.toFixed(5)} < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
      for (const [fgName, fgRgb] of all20Fgs) {
        const normalCr = lumContrast(rgbLuminance(fgRgb), lum);
        expect(normalCr, `${label} vs ${fgName} [Normal] CR=${normalCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of MACHADO_MODES) {
          const cvdCr = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(comp, matrix));
          expect(
            cvdCr,
            `${label} vs ${fgName} [${modeName}] CR=${cvdCr.toFixed(2)} >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    };

    const assertNormalWcagAndAntiInversion = (comp: Rgb, label: string): void => {
      const lum = rgbLuminance(comp);
      expect(lum, `${label} L=${lum.toFixed(5)} < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
      for (const [fgName, fgRgb] of all20Fgs) {
        const normalCr = lumContrast(rgbLuminance(fgRgb), lum);
        expect(normalCr, `${label} vs ${fgName} [Normal] CR=${normalCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
      }
    };

    const subtleRgb = hexToRgb(p5.wallTrimSubtle);
    const accentMidRgb = hexToRgb(p5.accentMid);
    const accentBrightRgb = hexToRgb(p5.accentBright);
    const emberRgb = hexToRgb(PALETTE.clanEmber);
    const crackRgb = hexToRgb(p5.crackInk);
    const poolRgb = hexToRgb(BELL_NODAL_AMETHYST_POOL);
    const filigreeRgb = hexToRgb(BELL_NODAL_CHIME_FILIGREE);

    const walkableSubstrates: readonly (readonly [string, string, Rgb])[] = [
      [
        'bellGoldInlay',
        BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay,
        hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay),
      ],
      [
        'sanctumSlate',
        BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate,
        hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate),
      ],
    ];

    for (const [name, hex, subRgb] of walkableSubstrates) {
      // 6a. Walkable pigment sits cleanly in stacked headroom sweet spot (L <= 0.016 << 0.022)
      const baseLum = rgbLuminance(subRgb);
      expect(baseLum, `5F ${name} (${hex}) bare L=${baseLum.toFixed(5)} <= 0.016`).toBeLessThanOrEqual(0.016);

      // 6b. Static 5F room motifs drawn over walkable substrate
      assertFullWcagAndAntiInversion(blendRgb(subtleRgb, subRgb, 0.12), `${name}+wallTrimSubtle@0.12`, 0.022);
      assertFullWcagAndAntiInversion(blendRgb(subtleRgb, subRgb, 0.2), `${name}+wallTrimSubtle@0.20`, 0.022);
      assertFullWcagAndAntiInversion(blendRgb(subtleRgb, subRgb, 0.24), `${name}+wallTrimSubtle@0.24`, 0.024);
      assertFullWcagAndAntiInversion(blendRgb(subtleRgb, subRgb, 0.28), `${name}+wallTrimSubtle@0.28`, 0.024);
      const collarRgb = blendRgb(crackRgb, subRgb, 0.5);
      assertFullWcagAndAntiInversion(
        blendRgb(subtleRgb, collarRgb, 0.28),
        `${name}+studCollar->wallTrimSubtle@0.28`,
        0.022,
      );
      assertNormalWcagAndAntiInversion(blendRgb(subtleRgb, subRgb, 0.36), `${name}+wallTrimSubtle@0.36`);
      assertNormalWcagAndAntiInversion(blendRgb(accentMidRgb, subRgb, 0.2), `${name}+accentMid@0.20`);
      assertNormalWcagAndAntiInversion(
        blendRgb(accentMidRgb, collarRgb, 0.3),
        `${name}+studCollar->accentMid@0.30`,
      );
      expect(
        rgbLuminance(blendRgb(accentMidRgb, subRgb, 0.3)),
        `${name}+accentMid@0.30 direct < L(wallCap)`,
      ).toBeLessThan(wallCapLum);
      expect(
        rgbLuminance(blendRgb(emberRgb, subRgb, 0.2)),
        `${name}+clanEmber@0.20 < L(wallCap) (zero static wall-cap inversion)`,
      ).toBeLessThan(wallCapLum);
      if (name === 'bellGoldInlay') {
        assertFullWcagAndAntiInversion(blendRgb(subtleRgb, subRgb, 0.36), `${name}+wallTrimSubtle@0.36 [full CVD]`, 0.025);
      }

      // 6c. Dynamic Pass 2a-bell (drawBellGalleryNodalResonanceOverlayInternal) at peak & min-breath alphas
      for (const [pLabel, pRgb, alpha] of [
        ['Pass2a-bell Pool@0.76', poolRgb, 0.76],
        ['Pass2a-bell Pool@0.68', poolRgb, 0.68],
        ['Pass2a-bell Pool@0.62', poolRgb, 0.62],
        ['Pass2a-bell Pool@minBreath', poolRgb, 0.62 * 0.48],
        ['Pass2a-bell Filigree@0.84', filigreeRgb, 0.84],
        ['Pass2a-bell Filigree@0.76', filigreeRgb, 0.76],
        ['Pass2a-bell Filigree@0.70', filigreeRgb, 0.7],
        ['Pass2a-bell Filigree@minBreath', filigreeRgb, 0.7 * 0.48],
      ] as const) {
        assertFullWcagAndAntiInversion(blendRgb(pRgb, subRgb, alpha), `${name}+${pLabel}`, 0.022);
      }

      // 6d. Dynamic Pass 2a-chamber-framing (CHAMBER_FRAMING_PIGMENTS[5], all 7 rooms x apron/rail)
      for (const [room, pig] of Object.entries(CHAMBER_FRAMING_PIGMENTS[5])) {
        const apronAlpha = room === 'boss' ? 0.86 : 0.84;
        const railAlpha = room === 'boss' ? 0.88 : 0.86;
        assertFullWcagAndAntiInversion(
          blendRgb(hexToRgb(pig.apron), subRgb, apronAlpha),
          `${name}+chamberFraming.${room}.apron@${apronAlpha}`,
          0.022,
        );
        assertFullWcagAndAntiInversion(
          blendRgb(hexToRgb(pig.rail), subRgb, railAlpha),
          `${name}+chamberFraming.${room}.rail@${railAlpha}`,
          0.022,
        );
      }

      // 6e. Dynamic Pass 2a-bell Pool + Pass 2c-bell (player 0.11) AND solo Pass 2c-bell (echo & primary)
      const poolOverSub = blendRgb(poolRgb, subRgb, 0.76);
      assertFullWcagAndAntiInversion(
        blendRgb(accentBrightRgb, poolOverSub, 0.11),
        `${name}+Pass2aPool@0.76+Pass2c@0.11`,
        0.022,
      );
      assertFullWcagAndAntiInversion(
        blendRgb(accentBrightRgb, subRgb, 0.11 * 0.55),
        `${name}+Pass2cEcho@0.0605`,
        0.024,
      );
      assertNormalWcagAndAntiInversion(
        blendRgb(accentBrightRgb, subRgb, 0.15 * 0.55),
        `${name}+Pass2cEcho@0.0825`,
      );
      if (name === 'bellGoldInlay') {
        assertFullWcagAndAntiInversion(
          blendRgb(accentBrightRgb, subRgb, 0.15 * 0.55),
          `${name}+Pass2cEcho@0.0825 [full CVD]`,
          0.024,
        );
      }
      assertNormalWcagAndAntiInversion(
        blendRgb(accentBrightRgb, subRgb, 0.11),
        `${name}+Pass2cPrimary@0.11`,
      );
      expect(
        rgbLuminance(blendRgb(accentBrightRgb, subRgb, 0.15)),
        `${name}+Pass2cPrimary@0.15 < L(wallCap) (zero resonance inversion)`,
      ).toBeLessThan(wallCapLum);

      // 6f. Dynamic Pass 3 additive amber lantern anti-inversion (both nominal 0.165*0.68 & peak 0.209)
      const litNominal = rgbLuminance(addLightRgb(subRgb, amberRgb, 0.165 * 0.68));
      const litPeak = rgbLuminance(addLightRgb(subRgb, amberRgb, 0.209));
      expect(
        litNominal,
        `${name}+Pass3@0.1122 L=${litNominal.toFixed(5)} < L(litWallCap@0.165)=${litWallCap165.toFixed(5)}`,
      ).toBeLessThan(litWallCap165);
      expect(
        litPeak,
        `${name}+Pass3@0.209 L=${litPeak.toFixed(5)} < L(litWallCap@0.209)=${litWallCap209.toFixed(5)}`,
      ).toBeLessThan(litWallCap209);
    }
  });
});
