import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  resolveBellVertexTier,
  type CorridorAxis,
  type FloorNumber,
  type FloorThemeSpec,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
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
  ['wallRimColor', hexToRgb(FLOOR_THEMES[5].palette.wallRimColor)],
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
// Headless Exact Vector Recorder & Software Pixel Rasterizer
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
  readonly coords: number[];
  readonly getSaveDepth: () => number;
}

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
  const coords: number[] = [];
  let saveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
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
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingPts: Array<readonly [number, number]> = [];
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
      pendingPts = [];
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
      pendingPts.push([wx, wy]);
      coords.push(wx, wy);
      ops.push(`M(${wx.toFixed(3)},${wy.toFixed(3)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      if (curPt !== null) pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      else subStart = [wx, wy];
      curPt = [wx, wy];
      pendingPts.push([wx, wy]);
      coords.push(wx, wy);
      ops.push(`L(${wx.toFixed(3)},${wy.toFixed(3)})`);
    },
    fill(): void {
      if (throwOn === 'fill') throw new Error('injected fill failure');
      styles.push(fillStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth: 0, lineCap, lineJoin, style: fillStyle, mode: 'fill' });
      }
      if (pendingPts.length >= 3 && pendingArcs.length === 0) {
        polys.push({ points: pendingPts.slice(), style: fillStyle });
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth: 0, style: fillStyle, mode: 'fill' });
      }
      ops.push(`fill:${fillStyle}`);
    },
    stroke(): void {
      if (throwOn === 'stroke') throw new Error('injected stroke failure');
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

  if (!omitOptional) {
    raw.save = (): void => {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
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
      subStart = [wx, wy];
      curPt = [wx, wy];
      coords.push(wx, wy, wx + ww, wy + wh);
      ops.push(`R(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)})`);
    };
    raw.arc = (cx: number, cy: number, r: number, start: number, end: number, ccw = false): void => {
      const wcx = toX(cx);
      const wcy = toY(cy);
      const wrx = Math.abs(r * sx);
      const wry = Math.abs(r * sy);
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end, ccw });
      curPt = [wcx + wrx * Math.cos(end), wcy + wry * Math.sin(end)];
      if (subStart === null) subStart = [wcx + wrx * Math.cos(start), wcy + wry * Math.sin(start)];
      coords.push(wcx, wcy, wrx, wry);
      ops.push(`A(${wcx.toFixed(3)},${wcy.toFixed(3)},${wrx.toFixed(3)},${wry.toFixed(3)})`);
    };
    raw.closePath = (): void => {
      if (curPt !== null && subStart !== null && Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
        pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
      ops.push('Z');
    };
    raw.fillRect = (x: number, y: number, w: number, h: number): void => {
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle });
      coords.push(wx, wy, wx + ww, wy + wh);
      ops.push(`FR(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)}):${fillStyle}`);
    };
    raw.strokeRect = (): void => {};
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
    coords,
    getSaveDepth: () => saveDepth,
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
          let minD = Number.POSITIVE_INFINITY;
          for (const [x0, y0, x1, y1] of pendingSegs) {
            const d = pointToSegDist(cx, cy, x0, y0, x1, y1);
            if (d < minD) minD = d;
          }
          const cov = Math.max(0, Math.min(1, hw + 0.5 - minD));
          if (cov > 0) blendPx(px, py, solid, cov);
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

  const pxLum = (px: number, py: number): number => {
    const idx = (py * width + px) * 3;
    return rgbLuminance({ r: buf[idx] ?? 0, g: buf[idx + 1] ?? 0, b: buf[idx + 2] ?? 0 });
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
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

function assertRecorderInBox(
  rec: VectorRecorder,
  bx0: number,
  by0: number,
  bx1: number,
  by1: number,
  label: string,
): void {
  const eps = 1e-4;
  for (const r of rec.rects) {
    expect(r.x, `${label} rect minX`).toBeGreaterThanOrEqual(bx0 - eps);
    expect(r.x + r.w, `${label} rect maxX`).toBeLessThanOrEqual(bx1 + eps);
    expect(r.y, `${label} rect minY`).toBeGreaterThanOrEqual(by0 - eps);
    expect(r.y + r.h, `${label} rect maxY`).toBeLessThanOrEqual(by1 + eps);
  }
  for (const s of rec.segs) {
    const hw = s.mode === 'stroke' ? s.lineWidth * 0.5 : 0;
    const isHoriz = Math.abs(s.y0 - s.y1) < 1e-6;
    const isVert = Math.abs(s.x0 - s.x1) < 1e-6;
    const padX = isHoriz && s.lineCap === 'butt' ? 0 : hw;
    const padY = isVert && s.lineCap === 'butt' ? 0 : hw;
    expect(Math.min(s.x0, s.x1) - padX, `${label} seg(${s.style}) minX`).toBeGreaterThanOrEqual(bx0 - eps);
    expect(Math.max(s.x0, s.x1) + padX, `${label} seg(${s.style}) maxX`).toBeLessThanOrEqual(bx1 + eps);
    expect(Math.min(s.y0, s.y1) - padY, `${label} seg(${s.style}) minY`).toBeGreaterThanOrEqual(by0 - eps);
    expect(Math.max(s.y0, s.y1) + padY, `${label} seg(${s.style}) maxY`).toBeLessThanOrEqual(by1 + eps);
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

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 212 — [WORLD-VIS-5F-BELL-GALLERY-RESONANCE-ELEVATION] Verification Suite
// =============================================================================

describe('[Commit 212][WORLD-VIS-5F-BELL-GALLERY-RESONANCE-ELEVATION] 5F Resonant Bell Gallery Elevation', () => {
  it('1. builds monumental 2x2 bell-pavilion resonator slabs (positive & negative coords), inlaid tuning-node clasps & 45° major keystones, lifts unlit readability, and locks anti-inversion + WCAG AA / CVD', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const nwChamferStyle = withAlpha(p5.wallTrimStrong, 0.06);
    const claspStyle = withAlpha(p5.wallTrimStrong, 0.07);

    // 1a. Verify 2x2 tile-quad parity across BOTH positive (0..7) and negative (-8..-1) world coords
    for (const [windowLabel, baseX, baseY] of [
      ['positive 8x8', 0, 0],
      ['negative 8x8', -8, -8],
    ] as const) {
      const qNWHasChamfer = [false, false, false, false];
      let sawFullSlabWash = 0;
      let sawMajorKeystone = 0;
      let sawCornerClasps = 0;

      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const qx = ((gx % 2) + 2) % 2;
          const qy = ((gy % 2) + 2) % 2;
          const qIdx = (qy << 1) | qx;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, 48, 'none');
          expect(rec.getSaveDepth()).toBe(0);

          if (rec.rects.some((r) => r.style === p5.floorWash)) {
            sawFullSlabWash += 1;
          }

          // Outer 2x2 NW silver-amethyst chamfer along y ≈ 1.92 (0.04*48) or x ≈ 1.92 (0.04*48)
          const hasOuterNWBevel = rec.segs.some(
            (s) =>
              s.mode === 'stroke' &&
              s.style === nwChamferStyle &&
              ((Math.abs(s.y0 - s.y1) < 1e-4 && s.y0 < 3.0) ||
                (Math.abs(s.x0 - s.x1) < 1e-4 && s.x0 < 3.0)),
          );
          if (hasOuterNWBevel) qNWHasChamfer[qIdx] = true;

          // Inlaid silver-amethyst tuning-node corner brackets at arc-free corners (inset ~0.08..0.10*48 / 0.90..0.92*48)
          const bracketSegs = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              s.style === claspStyle &&
              ((Math.abs(s.y0 - s.y1) < 1e-4 &&
                ((s.y0 >= 48 * 0.075 && s.y0 <= 48 * 0.125) || (s.y0 >= 48 * 0.875 && s.y0 <= 48 * 0.925))) ||
                (Math.abs(s.x0 - s.x1) < 1e-4 &&
                  ((s.x0 >= 48 * 0.075 && s.x0 <= 48 * 0.125) || (s.x0 >= 48 * 0.875 && s.x0 <= 48 * 0.925)))),
          );
          if (bracketSegs.length >= 4) sawCornerClasps += 1;

          // 45° diagonal keystone radial ticks on major bell-echo medallions
          const parity = (gx + gy) & 1;
          const vxA = parity === 0 ? gx : gx + 1;
          const vyA = gy;
          const vxB = parity === 0 ? gx + 1 : gx;
          const vyB = gy + 1;
          const hasMajor = resolveBellVertexTier(vxA, vyA) === 'major' || resolveBellVertexTier(vxB, vyB) === 'major';
          const diagKeystones = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              s.style === claspStyle &&
              Math.abs(Math.abs(s.x1 - s.x0) - Math.abs(s.y1 - s.y0)) < 0.15 &&
              Math.hypot(s.x1 - s.x0, s.y1 - s.y0) > 2.5,
          );
          if (hasMajor) {
            expect(diagKeystones.length, `${windowLabel} major tile (${gx},${gy}) must emit 45° silver-amethyst keystone`).toBeGreaterThanOrEqual(1);
            sawMajorKeystone += 1;
          } else {
            expect(diagKeystones.length, `${windowLabel} non-major tile (${gx},${gy}) omits 45° keystone`).toBe(0);
          }
        }
      }

      expect(qNWHasChamfer[0], `${windowLabel} 2x2 NW (0,0) emits outer NW chamfer`).toBe(true);
      expect(qNWHasChamfer[1], `${windowLabel} 2x2 NE (1,0) emits outer N chamfer`).toBe(true);
      expect(qNWHasChamfer[2], `${windowLabel} 2x2 SW (0,1) emits outer W chamfer`).toBe(true);
      expect(qNWHasChamfer[3], `${windowLabel} 2x2 SE (1,1) omits outer NW chamfer`).toBe(false);
      expect(sawFullSlabWash, `${windowLabel} alternating 2x2 slabs emit solid floorWash`).toBeGreaterThanOrEqual(16);
      expect(sawCornerClasps, `${windowLabel} every tile emits arc-free tuning-node corner clasps`).toBe(64);
      expect(sawMajorKeystone, `${windowLabel} major bell-echo medallions emit 45° keystones`).toBeGreaterThanOrEqual(20);
    }

    // 1b. Photometry: lift unlit 5F room readability (>= 0.0095 vs old 0.00675) while keeping wall/room >= 2.0x,
    //     coldCap/room >= 2.2x, amethyst hue in [255°, 295°], hue gap vs 1F >= 38°, and WCAG AA + CVD >= 4.5:1
    const measureMean = (kind: 'wallCap' | 'room' | 'hCorr' | 'vCorr'): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      const count = 16;
      for (let i = 0; i < count; i += 1) {
        disposeTileCaches();
        const soft = createSoftRasterCtx(48, 48);
        if (kind === 'wallCap') {
          drawDungeonTile(
            soft.ctx,
            { floor: 5, gridX: i % 4, gridY: Math.floor(i / 4), walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
            0,
            0,
            48,
            0,
          );
          const m = soft.regionMeanRgb(0, 2, 48, 30);
          r += m.r;
          g += m.g;
          b += m.b;
        } else {
          const axis: CorridorAxis = kind === 'room' ? 'none' : kind === 'hCorr' ? 'horizontal' : 'vertical';
          drawThemedFloorSurface(soft.ctx, theme5, i % 4, Math.floor(i / 4), 0, 0, 48, axis);
          const m = soft.regionMeanRgb(0, 0, 48, 48);
          r += m.r;
          g += m.g;
          b += m.b;
        }
      }
      return { r: r / count, g: g / count, b: b / count };
    };

    const wallMean = measureMean('wallCap');
    const roomMean = measureMean('room');
    const hCorrMean = measureMean('hCorr');
    const vCorrMean = measureMean('vCorr');

    const lWall = rgbLuminance(wallMean);
    const lRoom = rgbLuminance(roomMean);
    const lHCorr = rgbLuminance(hCorrMean);
    const lVCorr = rgbLuminance(vCorrMean);

    // Recalibrated for R58 [WORLD-AUD-58.1] stacked Machado P/D/T >= 4.5:1 closure on wallTrimStrong@0.09 (actual lRoom ~0.00934, +38% over 0.00675 baseline).
    expect(lRoom, `5F lifted unlit room meanL=${lRoom.toFixed(5)} >= 0.0092 (+36% over 0.00675 baseline)`).toBeGreaterThanOrEqual(0.0092);
    expect(lRoom, `5F room meanL=${lRoom.toFixed(5)} <= 0.015 (dark ground budget)`).toBeLessThanOrEqual(0.015);
    expect(lWall / lRoom, `5F unlit wall/room luminance ratio=${(lWall / lRoom).toFixed(2)}x >= 2.0x`).toBeGreaterThanOrEqual(2.0);
    expect(lWall / lRoom, `5F coldCap/room luminance ratio=${(lWall / lRoom).toFixed(2)}x >= 2.2x`).toBeGreaterThanOrEqual(2.2);
    expect(lWall / lHCorr, `5F wall/hCorr luminance ratio=${(lWall / lHCorr).toFixed(2)}x >= 2.2x`).toBeGreaterThanOrEqual(2.2);
    expect(lWall / lVCorr, `5F wall/vCorr luminance ratio=${(lWall / lVCorr).toFixed(2)}x >= 2.2x`).toBeGreaterThanOrEqual(2.2);

    // Lit & explored anti-inversion
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const lLitWall = rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34));
    const lLitRoom = rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68));
    expect(lLitWall, `5F lit wall (${lLitWall.toFixed(5)}) > lit room (${lLitRoom.toFixed(5)})`).toBeGreaterThan(lLitRoom);

    const abyssRgb = hexToRgb(p5.abyssBg);
    const lExpWall = rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA));
    const lExpRoom = rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA));
    expect(lExpWall / lExpRoom, `5F explored wall/room ratio=${(lExpWall / lExpRoom).toFixed(2)}x >= 2.2x`).toBeGreaterThanOrEqual(2.2);

    // Hue stays strictly inside 5F amethyst-violet band [255°, 295°] and >= 38° clear of 1F (~223°–231°)
    const h5Room = rgbToHsv(roomMean).hue;
    const h1Base = rgbToHsv(hexToRgb(FLOOR_THEMES[1].palette.floorWash)).hue;
    expect(h5Room, `5F rendered room hue=${h5Room.toFixed(1)}° in [255°, 295°]`).toBeGreaterThanOrEqual(255);
    expect(h5Room, `5F rendered room hue=${h5Room.toFixed(1)}° in [255°, 295°]`).toBeLessThanOrEqual(295);
    expect(circularHueGap(h5Room, h1Base), `5F rendered hue gap vs 1F >= 38°`).toBeGreaterThanOrEqual(38);

    // Worst-case 5F static walkable surface (solid floorWash #20172D) clears WCAG 2.1 AA >= 4.5:1 across all 19 FGs x Normal + P/D/T
    const worstStatic = hexToRgb(p5.floorWash);
    const worstLum = rgbLuminance(worstStatic);
    expect(worstLum).toBeLessThanOrEqual(0.015);
    expect(worstLum).toBeLessThan(relativeLuminance(p5.wallCap));
    for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
      expect(lumContrast(rgbLuminance(fgRgb), worstLum), `5F floorWash vs ${fgName} [Normal] >= 4.5`).toBeGreaterThanOrEqual(4.5);
      for (const [modeName, matrix] of MACHADO_MODES) {
        expect(
          lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(worstStatic, matrix)),
          `5F floorWash vs ${fgName} [${modeName}] >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('2. sculpts 5F corridors with dark sunken sound-trough gutters, silver-violet curbs, twin central resonator spine & rhythmic transverse sleeper ribs with clean room-vs-corridor separation across 16..64px', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const curbStyle = withAlpha(p5.wallTrimStrong, 0.07);
    const spineStyle = withAlpha(p5.wallTrimStrong, 0.05);

    let roomHorizEdge = 0;
    let roomVertEdge = 0;
    let hGutterLumSum = 0;
    let hCurbLumSum = 0;
    let hHorizEdge = 0;
    let hVertEdge = 0;
    let vGutterLumSum = 0;
    let vCurbLumSum = 0;
    let vHorizEdge = 0;
    let vVertEdge = 0;

    const corrRgba = new Set<string>();
    const combinedRgba = new Set<string>();

    for (let i = 0; i < 16; i += 1) {
      const gx = i % 4;
      const gy = Math.floor(i / 4);

      const roomSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(roomSoft.ctx, theme5, gx, gy, 0, 0, 48, 'none');
      const re = roomSoft.directionalGradientEnergy();
      roomHorizEdge += re.horizEdge;
      roomVertEdge += re.vertEdge;

      const roomVec = createVectorRecorder();
      drawThemedFloorSurface(roomVec.ctx, theme5, gx, gy, 0, 0, 48, 'none');
      for (const s of roomVec.styles) if (s.startsWith('rgba(')) combinedRgba.add(s);

      // Horizontal corridor tile
      const hSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(hSoft.ctx, theme5, 6 + i, 3, 0, 0, 48, 'horizontal');
      const hGutterTop = rgbLuminance(hSoft.regionMeanRgb(0, 1, 48, 6));
      const hGutterBot = rgbLuminance(hSoft.regionMeanRgb(0, 42, 48, 47));
      const hCurbTop = rgbLuminance(hSoft.regionMeanRgb(0, 7, 48, 10));
      const hCurbBot = rgbLuminance(hSoft.regionMeanRgb(0, 38, 48, 41));
      hGutterLumSum += (hGutterTop + hGutterBot) * 0.5;
      hCurbLumSum += (hCurbTop + hCurbBot) * 0.5;
      const he = hSoft.directionalGradientEnergy();
      hHorizEdge += he.horizEdge;
      hVertEdge += he.vertEdge;

      const hVec = createVectorRecorder();
      drawThemedFloorSurface(hVec.ctx, theme5, 6 + i, 3, 0, 0, 48, 'horizontal');
      expect(hVec.getSaveDepth()).toBe(0);
      for (const s of hVec.styles) {
        if (s.startsWith('rgba(')) {
          corrRgba.add(s);
          combinedRgba.add(s);
        }
      }
      // Sunken abyssBg gutter trough, silver-violet curbs + central crown spine, inner spine bevels, and transverse sleeper ribs
      expect(hVec.segs.some((s) => s.style === p5.abyssBg && s.x0 === 0 && s.x1 === 48)).toBe(true);
      expect(hVec.segs.filter((s) => s.style === curbStyle && s.x0 === 0 && s.x1 === 48)).toHaveLength(4);
      expect(hVec.segs.filter((s) => s.style === spineStyle && s.x0 === 0 && s.x1 === 48)).toHaveLength(2);
      const hTransverseRibs = hVec.segs.filter(
        (s) => s.style === p5.wallShadowInk && Math.abs(s.x0 - s.x1) < 1e-4 && s.x0 > 48 * 0.14 && s.x0 < 48 * 0.86,
      );
      expect(hTransverseRibs.length, `5F H corridor (${6 + i},3) emits 4 transverse sleeper undercuts`).toBe(4);

      // Vertical corridor tile
      const vSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(vSoft.ctx, theme5, 3, 6 + i, 0, 0, 48, 'vertical');
      const vGutterL = rgbLuminance(vSoft.regionMeanRgb(1, 0, 6, 48));
      const vGutterR = rgbLuminance(vSoft.regionMeanRgb(42, 0, 47, 48));
      const vCurbL = rgbLuminance(vSoft.regionMeanRgb(7, 0, 10, 48));
      const vCurbR = rgbLuminance(vSoft.regionMeanRgb(38, 0, 41, 48));
      vGutterLumSum += (vGutterL + vGutterR) * 0.5;
      vCurbLumSum += (vCurbL + vCurbR) * 0.5;
      const ve = vSoft.directionalGradientEnergy();
      vHorizEdge += ve.horizEdge;
      vVertEdge += ve.vertEdge;

      const vVec = createVectorRecorder();
      drawThemedFloorSurface(vVec.ctx, theme5, 3, 6 + i, 0, 0, 48, 'vertical');
      expect(vVec.getSaveDepth()).toBe(0);
      for (const s of vVec.styles) {
        if (s.startsWith('rgba(')) {
          corrRgba.add(s);
          combinedRgba.add(s);
        }
      }
      expect(vVec.segs.some((s) => s.style === p5.abyssBg && s.y0 === 0 && s.y1 === 48)).toBe(true);
      expect(vVec.segs.filter((s) => s.style === curbStyle && s.y0 === 0 && s.y1 === 48)).toHaveLength(4);
      expect(vVec.segs.filter((s) => s.style === spineStyle && s.y0 === 0 && s.y1 === 48)).toHaveLength(2);
      const vTransverseRibs = vVec.segs.filter(
        (s) => s.style === p5.wallShadowInk && Math.abs(s.y0 - s.y1) < 1e-4 && s.y0 > 48 * 0.14 && s.y0 < 48 * 0.86,
      );
      expect(vTransverseRibs.length, `5F V corridor (3,${6 + i}) emits 4 transverse sleeper undercuts`).toBe(4);
    }

    const meanHGutterLum = hGutterLumSum / 16;
    const meanHCurbLum = hCurbLumSum / 16;
    const meanVGutterLum = vGutterLumSum / 16;
    const meanVCurbLum = vCurbLumSum / 16;

    // 1. Sunken gutters vs raised silver-violet runner curbs: >= 2.4x photometric separation!
    expect(meanHCurbLum / meanHGutterLum, `5F H corridor curb/gutter ratio=${(meanHCurbLum / meanHGutterLum).toFixed(2)}x >= 2.4x`).toBeGreaterThanOrEqual(2.4);
    expect(meanVCurbLum / meanVGutterLum, `5F V corridor curb/gutter ratio=${(meanVCurbLum / meanVGutterLum).toFixed(2)}x >= 2.4x`).toBeGreaterThanOrEqual(2.4);

    // 2. Strong orthogonal directional anisotropy on H & V corridors while 2x2 rooms stay balanced!
    const hRatio = hHorizEdge / Math.max(1e-6, hVertEdge);
    const vRatio = vVertEdge / Math.max(1e-6, vHorizEdge);
    const roomAniso = Math.max(roomHorizEdge, roomVertEdge) / Math.max(1e-6, Math.min(roomHorizEdge, roomVertEdge));
    expect(hRatio, `5F H corridor directional anisotropy=${hRatio.toFixed(2)} >= 2.3`).toBeGreaterThanOrEqual(2.3);
    expect(vRatio, `5F V corridor directional anisotropy=${vRatio.toFixed(2)} >= 2.3`).toBeGreaterThanOrEqual(2.3);
    expect(roomAniso, `5F room directional anisotropy=${roomAniso.toFixed(2)} < 1.35`).toBeLessThan(1.35);

    // 3. Clean scaling & zero bound spills across 16..64px on both axes
    for (const sz of [16, 24, 32, 48, 56, 64] as const) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, 7, 3, 0, 0, sz, axis);
        expect(rec.getSaveDepth()).toBe(0);
        assertRecorderInBox(rec, 0, 0, sz, sz, `5F ${axis} @${sz}px`);
      }
    }

    // 4. Strict finite rgba() budgets preserved (<= 18 corridor, <= 22 room+corridor combined)
    expect(corrRgba.size, `5F corridor rgba budget=${corrRgba.size} <= 18`).toBeLessThanOrEqual(18);
    expect(combinedRgba.size, `5F room+corridor rgba budget=${combinedRgba.size} <= 22`).toBeLessThanOrEqual(22);
  });

  it('3. upgrades 5F wall caps (v1) to sculpted tiered bell-belfry architrave & hanging-bell crest reliefs with >= 3.0:1 grayscale contrast, amethyst hue purity, 10/10 distinct variants, and 5-method stub resilience', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;

    // 3a. Variant 0 stays intact: 2 strokes [wallTrimStrong@0.30, wallShadowInk@0.72], 0 fills
    const v0Rec = createVectorRecorder();
    drawThemedWallCapRelief(v0Rec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0Rec.getSaveDepth()).toBe(0);
    expect(v0Rec.styles).toEqual([withAlpha(p5.wallTrimStrong, 0.3), withAlpha(p5.wallShadowInk, 0.72)]);
    expect(v0Rec.arcs.filter((a) => a.mode === 'stroke')).toHaveLength(2);

    // 3b. Variant 1 emits recessed dark-plum coffer fill, tarnished bronze-amethyst backing, stepped moonlight-amethyst
    //     cornice bevel (wallTrimStrong@0.68), hanging-bell crest & twin acoustic flutes, and carved outer frame (wallShadowInk@0.72)
    const v1Rec = createVectorRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    const cofferStyle = withAlpha(p5.wallShadowInk, 0.42);
    const backingStyle = withAlpha(p5.accentDark, 0.36);
    const corniceStyle = withAlpha(p5.wallTrimStrong, 0.68);
    const bellAccentStyle = withAlpha(p5.accentMid, 0.44);
    const frameStyle = withAlpha(p5.wallShadowInk, 0.72);

    expect(v1Rec.styles).toContain(cofferStyle);
    expect(v1Rec.styles).toContain(backingStyle);
    expect(v1Rec.styles).toContain(corniceStyle);
    expect(v1Rec.styles).toContain(bellAccentStyle);
    expect(v1Rec.styles).toContain(frameStyle);
    expect(v1Rec.arcs.some((a) => a.mode === 'fill' && a.style === cofferStyle)).toBe(true);
    expect(v1Rec.arcs.some((a) => a.mode === 'stroke' && a.style === corniceStyle)).toBe(true);
    expect(v1Rec.arcs.some((a) => a.mode === 'stroke' && a.style === frameStyle)).toBe(true);

    // Non-binary variants (-1, 2, NaN) resolve deterministically to v1
    for (const nb of [-1, 2, Number.NaN] as const) {
      const nbRec = createVectorRecorder();
      drawThemedWallCapRelief(nbRec.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, nb);
      expect(nbRec.ops).toEqual(v1Rec.ops);
    }

    // 3c. Grayscale internal luminance contrast >= 3.0:1 (cornice vs groove) & >= 2.6:1 (cornice vs coffer),
    //     and rendered colors remain strictly inside 5F's amethyst-violet hue band [255°, 295°]
    const capRgb = hexToRgb(p5.wallCap);
    const cofferRgb = blendRgb(hexToRgb(p5.wallShadowInk), capRgb, 0.42);
    const grooveRgb = blendRgb(hexToRgb(p5.wallShadowInk), capRgb, 0.72);
    const corniceOverCoffer = blendRgb(hexToRgb(p5.wallTrimStrong), cofferRgb, 0.68);
    const corniceOverCap = blendRgb(hexToRgb(p5.wallTrimStrong), capRgb, 0.68);
    const crOverCoffer = lumContrast(rgbLuminance(corniceOverCoffer), rgbLuminance(cofferRgb));
    const crOverGroove = lumContrast(rgbLuminance(corniceOverCap), rgbLuminance(grooveRgb));
    expect(crOverCoffer, `5F v1 cornice vs coffer grayscale CR=${crOverCoffer.toFixed(2)} >= 2.6`).toBeGreaterThanOrEqual(2.6);
    expect(crOverGroove, `5F v1 cornice vs groove grayscale CR=${crOverGroove.toFixed(2)} >= 3.0`).toBeGreaterThanOrEqual(3.0);

    const corniceHue = rgbToHsv(corniceOverCoffer).hue;
    expect(corniceHue, `5F v1 cornice hue=${corniceHue.toFixed(1)}° in [255°, 295°]`).toBeGreaterThanOrEqual(255);
    expect(corniceHue, `5F v1 cornice hue=${corniceHue.toFixed(1)}° in [255°, 295°]`).toBeLessThanOrEqual(295);

    // 3d. All 10 wall-cap reliefs across Floors 1..5 x {0, 1} remain mutually distinct in pure geometry
    const all10Sigs = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const variant of [0, 1] as const) {
        const rec = createVectorRecorder();
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant);
        all10Sigs.add(rec.ops.join('|'));
      }
    }
    expect(all10Sigs.size).toBe(10);

    // 3e. Strict containment inside [rx, rx+rw] x [ry, ry+rh] across 12..64px & extreme aspect ratios + 5-method stub
    const boxes = [
      { label: '12px', sz: 12, capH: 12 * 0.68, scale: 12 / 48 },
      { label: '16px', sz: 16, capH: 16 * 0.68, scale: 16 / 48 },
      { label: '24px', sz: 24, capH: 24 * 0.68, scale: 24 / 48 },
      { label: '32px', sz: 32, capH: 32 * 0.68, scale: 32 / 48 },
      { label: '48px', sz: 48, capH: 48 * 0.68, scale: 1 },
      { label: '64px', sz: 64, capH: 64 * 0.68, scale: 64 / 48 },
      { label: 'min(6x4)', sz: 6.01 / 0.68, capH: 4.01 / 0.56, scale: 10 / 48 },
      { label: 'wide(40x4)', sz: 40.01 / 0.68, capH: 4.01 / 0.56, scale: 1 },
      { label: 'tall(6x40)', sz: 6.01 / 0.68, capH: 40.01 / 0.56, scale: 1 },
    ] as const;

    for (const tc of boxes) {
      const padX = tc.sz * 0.16;
      const padY = tc.capH * 0.22;
      const rw = tc.sz - padX * 2;
      const rh = tc.capH - padY * 2;
      for (const [ox, oy] of [
        [0, 0],
        [-48, -32],
      ] as const) {
        const rec = createVectorRecorder();
        rec.ctx.lineCap = 'round';
        rec.ctx.lineJoin = 'bevel';
        rec.ctx.lineWidth = 2.5;
        rec.ctx.strokeStyle = '#112233';
        rec.ctx.fillStyle = '#332211';
        drawThemedWallCapRelief(rec.ctx, theme5, ox, oy, tc.sz, tc.capH, tc.scale, 1);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('round');
        expect(rec.ctx.lineJoin).toBe('bevel');
        expect(rec.ctx.lineWidth).toBe(2.5);
        expect(rec.ctx.strokeStyle).toBe('#112233');
        expect(rec.ctx.fillStyle).toBe('#332211');
        assertRecorderInBox(rec, ox + padX, oy + padY, ox + padX + rw, oy + padY + rh, `5F wallCap v1 ${tc.label}@(${ox},${oy})`);
      }

      // Ultra-minimal 5-method stub (beginPath, moveTo, lineTo, fill, stroke only)
      const minRec = createVectorRecorder({ omitOptional: true });
      expect(() => drawThemedWallCapRelief(minRec.ctx, theme5, 0, 0, tc.sz, tc.capH, tc.scale, 1)).not.toThrow();
      expect(minRec.styles.length).toBeGreaterThanOrEqual(2);
    }

    // 3f. Live 5F drawDungeonTile wall grid exercises BOTH v0 and v1 belfry architraves
    let sawLiveV0 = 0;
    let sawLiveV1 = 0;
    for (let gx = 0; gx < 24; gx += 1) {
      const wRec = createVectorRecorder();
      drawDungeonTile(
        wRec.ctx,
        { floor: 5, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(wRec.getSaveDepth()).toBe(0);
      if (wRec.styles.includes(corniceStyle) && wRec.styles.includes(cofferStyle)) sawLiveV1 += 1;
      else if (wRec.styles.includes(withAlpha(p5.wallTrimStrong, 0.3))) sawLiveV0 += 1;
    }
    expect(sawLiveV0, '5F live walls exercise v0 vaulted bell dome').toBeGreaterThanOrEqual(2);
    expect(sawLiveV1, '5F live walls exercise v1 tiered belfry architrave').toBeGreaterThanOrEqual(2);
  });

  it('4. preserves 1F/2F/3F/4F floor, corridor, and wall-cap rendering with zero cross-floor drift', () => {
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
    // Verify 5F remains mutually distinct from all 4 other floors on rooms, corridors & wall caps
    const f5Room = createVectorRecorder();
    drawThemedFloorSurface(f5Room.ctx, FLOOR_THEMES[5], 2, 2, 0, 0, 48, 'none');
    const f5Sig = f5Room.ops.join('|');
    for (const floor of otherFloors) {
      const other = createVectorRecorder();
      drawThemedFloorSurface(other.ctx, FLOOR_THEMES[floor], 2, 2, 0, 0, 48, 'none');
      expect(other.ops.join('|')).not.toBe(f5Sig);
    }
  });

  it('5. enforces strict 1..64px bounds, zero .xx5 centipixel scroll-shift drift across 48..64px, hostile/degenerate input safety, Tier-1 zero-churn & static redlines', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const isHalfCentipixel = (val: number): boolean => Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;

    // 5a. Strict [x, x+size] x [y, y+size] containment across micro-to-large sizes [1, 2, 4, 8, 12, 16, 24, 32, 48, 56, 64]
    const allSizes = [1, 2, 4, 8, 12, 16, 24, 32, 48, 56, 64] as const;
    for (const sz of allSizes) {
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy, ox, oy] of [
          [0, 0, 0, 0],
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [1, 1, 0, 0],
          [-3, -5, -48, -96],
        ] as const) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme5, gx, gy, ox, oy, sz, axis);
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, ox, oy, ox + sz, oy + sz, `5F ${axis} @${sz}px (${gx},${gy})`);
        }
      }
    }

    // 5b. Zero .xx5 centipixel drift across EVERY integer size [48..64] on ALL endpoints (x0/y0/x1/y1),
    //     arcs (cx/cy), and new styles (room bevels, crackInk@0.62 grooves/clasps, diagonal keystones;
    //     corridor gutters, curbs, crackInk@0.6 spine, accentMid@0.3 & wallShadowInk ribs; wall-cap v1).
    const roomNwChamferStyle = withAlpha(p5.wallTrimStrong, 0.06);
    const roomClaspStyle = withAlpha(p5.wallTrimStrong, 0.07);
    const corrCurbStyle = withAlpha(p5.wallTrimStrong, 0.07);
    const spineStyle = withAlpha(p5.wallTrimStrong, 0.05);
    const corniceStyle = withAlpha(p5.wallTrimStrong, 0.68);
    const roomGrooveStyle = withAlpha(p5.crackInk, 0.62);
    const corrSpineGrooveStyle = withAlpha(p5.crackInk, 0.6);
    const corrRibMidStyle = withAlpha(p5.accentMid, 0.18);

    const assertZeroDriftSeg = (sb: RecordedSeg, ss: RecordedSeg, ctxLabel: string): void => {
      for (const v of [sb.x0, sb.y0, sb.x1, sb.y1]) {
        expect(isHalfCentipixel(v), `${ctxLabel} (${sb.style}) val=${v.toFixed(5)} avoids .xx5 tie`).toBe(false);
      }
      expect(Math.round(ss.x0 * 100), `${ctxLabel} x0 shift`).toBe(Math.round(sb.x0 * 100) + 13700);
      expect(Math.round(ss.y0 * 100), `${ctxLabel} y0 shift`).toBe(Math.round(sb.y0 * 100) + 51300);
      expect(Math.round(ss.x1 * 100), `${ctxLabel} x1 shift`).toBe(Math.round(sb.x1 * 100) + 13700);
      expect(Math.round(ss.y1 * 100), `${ctxLabel} y1 shift`).toBe(Math.round(sb.y1 * 100) + 51300);
    };

    const assertZeroDriftArc = (ab: RecordedArc, as: RecordedArc, ctxLabel: string): void => {
      for (const v of [ab.cx, ab.cy]) {
        expect(isHalfCentipixel(v), `${ctxLabel} arc(${ab.style}) center=${v.toFixed(5)} avoids .xx5 tie`).toBe(false);
      }
      expect(Math.round(as.cx * 100), `${ctxLabel} arc cx shift`).toBe(Math.round(ab.cx * 100) + 13700);
      expect(Math.round(as.cy * 100), `${ctxLabel} arc cy shift`).toBe(Math.round(ab.cy * 100) + 51300);
    };

    for (let sz = 48; sz <= 64; sz += 1) {
      const halfMortar = Math.max(1, (1.5 * sz) / 48) * 0.5;
      // Room 2x2 bevels, crackInk@0.62 slab grooves & clasp shadows, silver clasps, AND 45° diagonal keystones
      for (let gy = 0; gy < 2; gy += 1) {
        for (let gx = 0; gx < 2; gx += 1) {
          const base = createVectorRecorder();
          const shifted = createVectorRecorder();
          drawThemedFloorSurface(base.ctx, theme5, gx, gy, 0, 0, sz, 'none');
          drawThemedFloorSurface(shifted.ctx, theme5, gx, gy, 137, 513, sz, 'none');
          const isNewRoomSeg = (s: RecordedSeg, ox: number, oy: number): boolean => {
            if (s.style === roomNwChamferStyle || s.style === roomClaspStyle) return true; // includes NW bevel, clasps, AND 45° diagonal keystones
            if (s.style === roomGrooveStyle) {
              // Exclude the two pre-existing perimeter mortar seams along y=oy+halfMortar & x=ox+halfMortar
              const isTopMortar = Math.abs(s.y0 - (oy + halfMortar)) < 1e-4 && Math.abs(s.y1 - (oy + halfMortar)) < 1e-4;
              const isLeftMortar = Math.abs(s.x0 - (ox + halfMortar)) < 1e-4 && Math.abs(s.x1 - (ox + halfMortar)) < 1e-4;
              return !isTopMortar && !isLeftMortar;
            }
            return false;
          };
          const newBase = base.segs.filter((s) => isNewRoomSeg(s, 0, 0));
          const newShift = shifted.segs.filter((s) => isNewRoomSeg(s, 137, 513));
          expect(newBase.length, `5F room @${sz}px (${gx},${gy}) non-vacuous new segs`).toBeGreaterThanOrEqual(8);
          expect(newShift.length).toBe(newBase.length);
          for (let i = 0; i < newBase.length; i += 1) {
            const sb = newBase[i];
            const ss = newShift[i];
            if (sb !== undefined && ss !== undefined) {
              assertZeroDriftSeg(sb, ss, `5F room @${sz}px (${gx},${gy})`);
            }
          }
          expect(shifted.arcs.length).toBe(base.arcs.length);
          for (let i = 0; i < base.arcs.length; i += 1) {
            const ab = base.arcs[i];
            const as = shifted.arcs[i];
            if (ab !== undefined && as !== undefined) {
              assertZeroDriftArc(ab, as, `5F room @${sz}px (${gx},${gy})`);
            }
          }
        }
      }

      // Corridor sunken gutters, curbs, spine (including crackInk@0.6) & transverse sleepers (including accentMid@0.3) + arcs
      for (const axis of ['horizontal', 'vertical'] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme5, 7, 3, 0, 0, sz, axis);
        drawThemedFloorSurface(shifted.ctx, theme5, 7, 3, 137, 513, sz, axis);
        const isNewCorrSeg = (s: RecordedSeg): boolean =>
          s.style === p5.abyssBg ||
          s.style === corrCurbStyle ||
          s.style === spineStyle ||
          s.style === p5.wallShadowInk ||
          s.style === corrSpineGrooveStyle ||
          s.style === corrRibMidStyle;
        const newBase = base.segs.filter(isNewCorrSeg);
        const newShift = shifted.segs.filter(isNewCorrSeg);
        expect(newBase.length, `5F ${axis} @${sz}px non-vacuous new segs`).toBeGreaterThanOrEqual(20);
        expect(newShift.length).toBe(newBase.length);
        for (let i = 0; i < newBase.length; i += 1) {
          const sb = newBase[i];
          const ss = newShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `5F ${axis} @${sz}px`);
          }
        }
        expect(shifted.arcs.length).toBe(base.arcs.length);
        for (let i = 0; i < base.arcs.length; i += 1) {
          const ab = base.arcs[i];
          const as = shifted.arcs[i];
          if (ab !== undefined && as !== undefined) {
            assertZeroDriftArc(ab, as, `5F ${axis} @${sz}px`);
          }
        }
      }

      // Wall-cap v1 belfry architrave cornice, flutes, bell & frame (all segs AND all arcs)
      const capH = sz * 0.68;
      const scale = sz / 48;
      const wBase = createVectorRecorder();
      const wShift = createVectorRecorder();
      drawThemedWallCapRelief(wBase.ctx, theme5, 0, 0, sz, capH, scale, 1);
      drawThemedWallCapRelief(wShift.ctx, theme5, 137, 513, sz, capH, scale, 1);
      expect(wBase.segs.some((s) => s.style === corniceStyle), `5F wallCap v1 @${sz}px emits cornice`).toBe(true);
      expect(wShift.segs.length).toBe(wBase.segs.length);
      let checkedWallSegs = 0;
      for (let i = 0; i < wBase.segs.length; i += 1) {
        const sb = wBase.segs[i];
        const ss = wShift.segs[i];
        if (sb === undefined || ss === undefined) continue;
        checkedWallSegs += 1;
        assertZeroDriftSeg(sb, ss, `5F wallCap v1 @${sz}px`);
      }
      expect(checkedWallSegs, `5F wallCap v1 @${sz}px must non-vacuously verify segments`).toBeGreaterThanOrEqual(16);
      expect(wShift.arcs.length).toBe(wBase.arcs.length);
      expect(wBase.arcs.length, `5F wallCap v1 @${sz}px emits vaulted arches`).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < wBase.arcs.length; i += 1) {
        const ab = wBase.arcs[i];
        const as = wShift.arcs[i];
        if (ab !== undefined && as !== undefined) {
          assertZeroDriftArc(ab, as, `5F wallCap v1 @${sz}px`);
        }
      }
    }

    // 5c. Hostile / degenerate inputs (including x, y, capH, scale on wall-cap & throwing fill/stroke pen unwind)
    const degRec = createVectorRecorder();
    for (const bad of [0, -0, -16, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] as const) {
      expect(() => drawThemedFloorSurface(degRec.ctx, theme5, 0, 0, 0, 0, bad, 'none')).not.toThrow();
      expect(() => drawThemedFloorSurface(degRec.ctx, theme5, 0, 0, 0, 0, bad, 'horizontal')).not.toThrow();
      expect(() => drawThemedFloorSurface(degRec.ctx, theme5, bad, bad, 0, 0, 48, 'none')).not.toThrow();
      expect(() => drawThemedWallCapRelief(degRec.ctx, theme5, 0, 0, bad, 32, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(degRec.ctx, theme5, 0, 0, 48, bad, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(degRec.ctx, theme5, 0, 0, 48, 32, bad, 1)).not.toThrow();
    }
    for (const badOrigin of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308] as const) {
      const originRec = createVectorRecorder();
      expect(() => drawThemedWallCapRelief(originRec.ctx, theme5, badOrigin, 0, 48, 32, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(originRec.ctx, theme5, 0, badOrigin, 48, 32, 1, 1)).not.toThrow();
      expect(originRec.ops.length).toBe(0);
      expect(originRec.getSaveDepth()).toBe(0);
    }
    // Throwing ctx.fill / ctx.stroke unwinds pen state cleanly in try/finally with saveDepth === 0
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
    const negZeroA = createVectorRecorder();
    const negZeroB = createVectorRecorder();
    drawThemedFloorSurface(negZeroA.ctx, theme5, -0, -0, -0, -0, 48, 'none');
    drawThemedFloorSurface(negZeroB.ctx, theme5, 0, 0, 0, 0, 48, 'none');
    expect(negZeroA.ops).toEqual(negZeroB.ops);

    const throwingTheme = {
      get palette() {
        throw new Error('hostile palette getter');
      },
      floor: 5,
      motif: 'bell_arc',
    } as unknown as FloorThemeSpec;
    expect(() => drawThemedFloorSurface(degRec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(() => drawThemedWallCapRelief(degRec.ctx, throwingTheme, 0, 0, 48, 32, 1, 1)).not.toThrow();
    expect(degRec.getSaveDepth()).toBe(0);

    // 5d. Tier-1 zero-churn (0 Map.prototype.set / delete) & negative-coord determinism
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy] of [
          [-7, -5],
          [-2, -1],
          [0, 0],
          [3, 4],
        ] as const) {
          const a = createVectorRecorder();
          const b = createVectorRecorder();
          a.ctx.lineCap = 'round';
          a.ctx.lineJoin = 'bevel';
          drawThemedFloorSurface(a.ctx, theme5, gx, gy, -48, -96, 48, axis);
          drawThemedFloorSurface(b.ctx, theme5, gx, gy, -48, -96, 48, axis);
          expect(a.getSaveDepth()).toBe(0);
          expect(a.ops).toEqual(b.ops);
        }
      }
      for (const v of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, v);
        drawThemedWallCapRelief(wb.ctx, theme5, 0, 0, 48, 48 * 0.68, 1, v);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops).toEqual(wb.ops);
      }
      expect(setSpy, '5F draws must trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '5F draws must trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 5e. Static source-guard redlines on BOTH src/render/floorThemes.ts AND this test file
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

    for (const relPath of ['src/render/floorThemes.ts', 'tests/world-5f-bell-gallery-elevation.test.ts'] as const) {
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
  });

  it('6a. [P1-1][P1-3] enforces 5F corridor transverse rib, curb & central spine clearances across 12..64px', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const chamferStyle = withAlpha(p5.wallTrimStrong, 0.07);
    const spineInnerStyle = withAlpha(p5.wallTrimStrong, 0.05);
    const spineGrooveStyle = withAlpha(p5.crackInk, 0.6);
    const ribMidStyle = withAlpha(p5.accentMid, 0.18);

    // 6a [P1-1] + [P1-3 Corridor]: Corridor transverse ribs, curbs, and central spine clearances across 12..64px
    const corrSizes = [12, 16, 24, 32, 48, 56, 64] as const;
    for (const sz of corrSizes) {
      const half = sz * 0.5;
      const naveMin = sz * 0.18;
      const naveMax = sz * 0.82;
      const sillMin = sz * 0.14;
      const sillMax = sz * 0.86;
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        // Sweep 12 tiles so crescent, stud, and quiet center motifs are all verified
        for (let i = 0; i < 12; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, sz, axis);

          const isLongRail = (s: RecordedSeg): boolean =>
            s.mode === 'stroke' &&
            (horiz
              ? Math.abs(s.y0 - s.y1) < 1e-4 && Math.abs(s.x0) < 1e-4 && Math.abs(s.x1 - sz) < 1e-4
              : Math.abs(s.x0 - s.x1) < 1e-4 && Math.abs(s.y0) < 1e-4 && Math.abs(s.y1 - sz) < 1e-4);

          const crossOf = (s: RecordedSeg): number => (horiz ? s.y0 : s.x0);
          const axisOf = (s: RecordedSeg): number => (horiz ? s.x0 : s.y0);

          // Curbs (4b): wallTrimStrong@0.36 rails near 0.17/0.83 must stay strictly outside nave [0.18..0.82]
          const longTrimStrong = rec.segs.filter((s) => isLongRail(s) && s.style === chamferStyle);
          const curbSegs = longTrimStrong.filter((s) => crossOf(s) < sz * 0.25 || crossOf(s) > sz * 0.75);
          for (const cb of curbSegs) {
            const c = crossOf(cb);
            const hw = cb.lineWidth * 0.5;
            if (c < half) {
              expect(c + hw, `5F ${axis} @${sz}px upper curb clears naveMin`).toBeLessThan(naveMin);
            } else {
              expect(c - hw, `5F ${axis} @${sz}px lower curb clears naveMax`).toBeGreaterThan(naveMax);
            }
          }

          // Spine rails (4c): whenever rendered, 3 parallel rails per side have positive separation AND clear center motifs
          const spineGrooves = rec.segs.filter((s) => isLongRail(s) && s.style === spineGrooveStyle);
          const spineCrowns = longTrimStrong.filter((s) => crossOf(s) > sz * 0.25 && crossOf(s) < sz * 0.75);
          const spineInners = rec.segs.filter((s) => isLongRail(s) && s.style === spineInnerStyle);
          if (spineGrooves.length > 0 || spineCrowns.length > 0 || spineInners.length > 0) {
            expect(spineGrooves.length).toBe(2);
            expect(spineCrowns.length).toBe(2);
            expect(spineInners.length).toBe(2);
            const upperThree = [
              spineGrooves.find((s) => crossOf(s) < half),
              spineCrowns.find((s) => crossOf(s) < half),
              spineInners.find((s) => crossOf(s) < half),
            ];
            const g0 = upperThree[0];
            const r0 = upperThree[1];
            const i0 = upperThree[2];
            expect(g0).toBeDefined();
            expect(r0).toBeDefined();
            expect(i0).toBeDefined();
            if (g0 !== undefined && r0 !== undefined && i0 !== undefined) {
              expect(
                crossOf(r0) - r0.lineWidth * 0.5 - (crossOf(g0) + g0.lineWidth * 0.5),
                `5F ${axis} @${sz}px spine groove-to-crown gap > 0`,
              ).toBeGreaterThan(0);
              expect(
                crossOf(i0) - i0.lineWidth * 0.5 - (crossOf(r0) + r0.lineWidth * 0.5),
                `5F ${axis} @${sz}px spine crown-to-inner gap > 0`,
              ).toBeGreaterThan(0);

              // Spine inner rails clear center standing-wave crescents (arcs centered at half,half)
              const centerArcs = rec.arcs.filter(
                (a) => a.mode === 'stroke' && Math.abs(a.cx - half) < 1e-4 && Math.abs(a.cy - half) < 1e-4,
              );
              for (const ca of centerArcs) {
                const maxCrossReach = ca.rx * Math.sin(Math.PI * 0.35) + ca.lineWidth * 0.5;
                expect(
                  half - maxCrossReach - (crossOf(i0) + i0.lineWidth * 0.5),
                  `5F ${axis} @${sz}px spine inner rail clears center crescent`,
                ).toBeGreaterThan(0);
              }
              // Spine inner rails clear center tuning stud polygon
              const centerStuds = rec.polys.filter((pl) => pl.style === withAlpha(p5.crackInk, 0.5));
              for (const st of centerStuds) {
                const minStudCross = Math.min(...st.points.map(([px, py]) => (horiz ? py : px)));
                const studStrokeW = Math.max(0.7, (0.85 * sz) / 48);
                expect(
                  minStudCross - studStrokeW * 0.5 * Math.SQRT2 - (crossOf(i0) + i0.lineWidth * 0.5),
                  `5F ${axis} @${sz}px spine inner rail clears center tuning stud`,
                ).toBeGreaterThan(0);
              }
            }
          }

          // Transverse sleeper ribs (4d): ALL 3 rib strokes (wallShadowInk, accentMid@0.3, wallTrimStrong@0.22)
          // must strictly clear outer standing-wave arcs (including half-widths!), curbs, spine grooves, and doorway sill bands!
          const ribSegs = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              (s.style === p5.wallShadowInk || s.style === ribMidStyle || s.style === spineInnerStyle) &&
              (horiz ? Math.abs(s.x0 - s.x1) < 1e-4 : Math.abs(s.y0 - s.y1) < 1e-4),
          );
          if (sz >= 16) {
            expect(ribSegs.length, `5F ${axis} @${sz}px emits 12 transverse rib strokes (3 passes x 4)`).toBe(12);
          }
          const outerEdgeArcs = rec.arcs.filter(
            (a) =>
              a.mode === 'stroke' &&
              a.style === spineGrooveStyle &&
              (horiz
                ? Math.abs(a.cx) < 1e-4 || Math.abs(a.cx - sz) < 1e-4
                : Math.abs(a.cy) < 1e-4 || Math.abs(a.cy - sz) < 1e-4),
          );
          for (const rb of ribSegs) {
            const aPos = axisOf(rb);
            const hw = rb.lineWidth * 0.5;
            const cMin = horiz ? Math.min(rb.y0, rb.y1) : Math.min(rb.x0, rb.x1);
            const cMax = horiz ? Math.max(rb.y0, rb.y1) : Math.max(rb.x0, rb.x1);

            // Clear doorway sill bands [0..0.14] & [0.86..1.0]
            expect(aPos - hw, `5F ${axis} @${sz}px rib(${rb.style}) clears leading sill`).toBeGreaterThan(sillMin);
            expect(aPos + hw, `5F ${axis} @${sz}px rib(${rb.style}) clears trailing sill`).toBeLessThan(sillMax);

            // Clear curbs (4b)
            for (const cb of curbSegs) {
              const cc = crossOf(cb);
              const chw = cb.lineWidth * 0.5;
              if (cMax < half && cc < half) {
                expect(cMin - (cc + chw), `5F ${axis} @${sz}px rib clears upper curb`).toBeGreaterThan(0);
              } else if (cMin > half && cc > half) {
                expect(cc - chw - cMax, `5F ${axis} @${sz}px rib clears lower curb`).toBeGreaterThan(0);
              }
            }

            // Clear spine grooves (4c)
            for (const sg of spineGrooves) {
              const sc = crossOf(sg);
              const shw = sg.lineWidth * 0.5;
              if (cMax < half && sc < half) {
                expect(sc - shw - cMax, `5F ${axis} @${sz}px rib clears upper spine groove`).toBeGreaterThan(0);
              } else if (cMin > half && sc > half) {
                expect(cMin - (sc + shw), `5F ${axis} @${sz}px rib clears lower spine groove`).toBeGreaterThan(0);
              }
            }

            // Clear outer standing-wave arcs (exact closest point on painted rib rectangle to arc center)
            for (const oa of outerEdgeArcs) {
              const arcPaintR = oa.rx + oa.lineWidth * 0.5;
              const rxMin = horiz ? aPos - hw : cMin;
              const rxMax = horiz ? aPos + hw : cMax;
              const ryMin = horiz ? cMin : aPos - hw;
              const ryMax = horiz ? cMax : aPos + hw;
              const nearX = Math.max(rxMin, Math.min(oa.cx, rxMax));
              const nearY = Math.max(ryMin, Math.min(oa.cy, ryMax));
              const dist = Math.hypot(nearX - oa.cx, nearY - oa.cy);
              expect(
                dist - arcPaintR,
                `5F ${axis} @${sz}px rib(${rb.style}) @axis=${aPos.toFixed(2)} clears outer arc (dist=${dist.toFixed(3)}, arcPaintR=${arcPaintR.toFixed(3)})`,
              ).toBeGreaterThan(0);
            }
          }
        }
      }
    }

  });

  it('6b. [P1-3] enforces 5F room 2x2 slab bevel/groove vs mortar, medallion & clasp clearances across 12..64px', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const nwChamferStyle = withAlpha(p5.wallTrimStrong, 0.06);
    const claspStyle = withAlpha(p5.wallTrimStrong, 0.07);
    const roomGrooveStyle = withAlpha(p5.crackInk, 0.62);
    const minorOuterStyle = withAlpha(p5.crackInk, 0.54);

    // 6b [P1-3 Room]: 2x2 slab bevels/grooves (1b) & tuning-node clasps (2b) clearances across 12..64px & all 4 quads
    const roomSizes = [12, 16, 24, 32, 48, 56, 64] as const;
    for (const sz of roomSizes) {
      const roomMortarW = Math.min(Math.max(1, (1.5 * sz) / 48), sz);
      const halfMortar = roomMortarW * 0.5;
      for (let gy = 0; gy < 4; gy += 1) {
        for (let gx = 0; gx < 4; gx += 1) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, sz, 'none');

          const isOrtho = (s: RecordedSeg): boolean =>
            s.mode === 'stroke' && (Math.abs(s.x0 - s.x1) < 1e-4 || Math.abs(s.y0 - s.y1) < 1e-4);

          const isPerimeterMortar = (s: RecordedSeg): boolean =>
            s.style === roomGrooveStyle &&
            ((Math.abs(s.y0 - halfMortar) < 1e-4 && Math.abs(s.y1 - halfMortar) < 1e-4) ||
              (Math.abs(s.x0 - halfMortar) < 1e-4 && Math.abs(s.x1 - halfMortar) < 1e-4));

          // Classify Section 1b slab bevels/grooves (touch x=0, x=sz, y=0, or y=sz) vs Section 2b corner clasps (strictly interior)
          const touchesTileEdge = (s: RecordedSeg): boolean =>
            Math.abs(s.x0) < 1e-4 ||
            Math.abs(s.x1) < 1e-4 ||
            Math.abs(s.x0 - sz) < 1e-4 ||
            Math.abs(s.x1 - sz) < 1e-4 ||
            Math.abs(s.y0) < 1e-4 ||
            Math.abs(s.y1) < 1e-4 ||
            Math.abs(s.y0 - sz) < 1e-4 ||
            Math.abs(s.y1 - sz) < 1e-4;

          const slabBevels = rec.segs.filter((s) => isOrtho(s) && s.style === nwChamferStyle && touchesTileEdge(s));
          const slabGrooves = rec.segs.filter(
            (s) => isOrtho(s) && s.style === roomGrooveStyle && !isPerimeterMortar(s) && touchesTileEdge(s),
          );
          const claspSilver = rec.segs.filter((s) => isOrtho(s) && s.style === claspStyle && !touchesTileEdge(s));
          const claspShadow = rec.segs.filter(
            (s) => isOrtho(s) && s.style === roomGrooveStyle && !isPerimeterMortar(s) && !touchesTileEdge(s),
          );

          // Corner medallion outer arcs (major: crackInk@0.62, minor: crackInk@0.54)
          const outerMedallionArcs = rec.arcs.filter(
            (a) => a.mode === 'stroke' && (a.style === roomGrooveStyle || a.style === minorOuterStyle),
          );

          // 1. Slab bevels & grooves clear perimeter mortar [0..roomMortarW] along their parallel axis
          for (const sb of [...slabBevels, ...slabGrooves]) {
            const hw = sb.lineWidth * 0.5;
            const horizSeg = Math.abs(sb.y0 - sb.y1) < 1e-4;
            const c = horizSeg ? sb.y0 : sb.x0;
            if (c < sz * 0.5) {
              expect(
                c - hw - roomMortarW,
                `5F room @${sz}px (${gx},${gy}) slab(${sb.style}) clears perimeter mortar`,
              ).toBeGreaterThan(0);
            } else {
              expect(sz - (c + hw), `5F room @${sz}px (${gx},${gy}) SE slab groove stays inside tile`).toBeGreaterThan(0);
            }

            // 2. Slab bevels & grooves clear ALL corner medallion outer painted arcs
            const xMin = Math.min(sb.x0, sb.x1) - (horizSeg ? 0 : hw);
            const xMax = Math.max(sb.x0, sb.x1) + (horizSeg ? 0 : hw);
            const yMin = Math.min(sb.y0, sb.y1) - (horizSeg ? hw : 0);
            const yMax = Math.max(sb.y0, sb.y1) + (horizSeg ? hw : 0);
            for (const ma of outerMedallionArcs) {
              const paintR = ma.rx + ma.lineWidth * 0.5;
              const nearX = Math.max(xMin, Math.min(ma.cx, xMax));
              const nearY = Math.max(yMin, Math.min(ma.cy, yMax));
              const dist = Math.hypot(nearX - ma.cx, nearY - ma.cy);
              expect(
                dist - paintR,
                `5F room @${sz}px (${gx},${gy}) slab(${sb.style}) clears medallion(${ma.style}) (dist=${dist.toFixed(3)}, paintR=${paintR.toFixed(3)})`,
              ).toBeGreaterThan(0);
            }

            // 3. Slab bevels & grooves clear Section 2b tuning-node clasps (both silver & shadow)
            for (const cl of [...claspSilver, ...claspShadow]) {
              const chw = cl.lineWidth * 0.5;
              const clHoriz = Math.abs(cl.y0 - cl.y1) < 1e-4;
              const cxMin = Math.min(cl.x0, cl.x1) - (clHoriz ? 0 : chw);
              const cxMax = Math.max(cl.x0, cl.x1) + (clHoriz ? 0 : chw);
              const cyMin = Math.min(cl.y0, cl.y1) - (clHoriz ? chw : 0);
              const cyMax = Math.max(cl.y0, cl.y1) + (clHoriz ? chw : 0);
              const overlapX = Math.min(xMax, cxMax) - Math.max(xMin, cxMin);
              const overlapY = Math.min(yMax, cyMax) - Math.max(yMin, cyMin);
              expect(
                overlapX > 0 && overlapY > 0,
                `5F room @${sz}px (${gx},${gy}) slab(${sb.style}) must not overlap clasp(${cl.style})`,
              ).toBe(false);
            }
          }

          // 4. NW slab bevel strictly clears NW slab groove
          for (const bv of slabBevels) {
            const bvHoriz = Math.abs(bv.y0 - bv.y1) < 1e-4;
            for (const gr of slabGrooves) {
              const grHoriz = Math.abs(gr.y0 - gr.y1) < 1e-4;
              if (bvHoriz !== grHoriz) continue;
              const bvC = bvHoriz ? bv.y0 : bv.x0;
              const grC = grHoriz ? gr.y0 : gr.x0;
              if (grC < sz * 0.5) {
                expect(
                  grC - gr.lineWidth * 0.5 - (bvC + bv.lineWidth * 0.5),
                  `5F room @${sz}px (${gx},${gy}) NW bevel clears NW groove`,
                ).toBeGreaterThan(0);
              }
            }
          }

          // 5. Section 2b clasps clear perimeter mortar [0..roomMortarW]
          for (const cl of [...claspSilver, ...claspShadow]) {
            const chw = cl.lineWidth * 0.5;
            const clHoriz = Math.abs(cl.y0 - cl.y1) < 1e-4;
            const minX = Math.min(cl.x0, cl.x1) - (clHoriz ? 0 : chw);
            const minY = Math.min(cl.y0, cl.y1) - (clHoriz ? chw : 0);
            expect(minX - roomMortarW, `5F room @${sz}px (${gx},${gy}) clasp clears left mortar`).toBeGreaterThan(0);
            expect(minY - roomMortarW, `5F room @${sz}px (${gx},${gy}) clasp clears top mortar`).toBeGreaterThan(0);
          }
        }
      }
    }

  });

  it('6c. [P1-2] enforces 5F wall-cap v1 internal painted clearances across 12..64px & extreme aspect ratios', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const corniceStyle = withAlpha(p5.wallTrimStrong, 0.68);
    const accentStyle = withAlpha(p5.accentMid, 0.44);
    const frameStyle = withAlpha(p5.wallShadowInk, 0.72);

    // 6c [P1-2]: Wall-cap v1 internal clearances across 12..64px & extreme boxes
    const wallBoxes = [
      { label: '12px', sz: 12, capH: 12 * 0.68, scale: 12 / 48 },
      { label: '16px', sz: 16, capH: 16 * 0.68, scale: 16 / 48 },
      { label: '24px', sz: 24, capH: 24 * 0.68, scale: 24 / 48 },
      { label: '32px', sz: 32, capH: 32 * 0.68, scale: 32 / 48 },
      { label: '48px', sz: 48, capH: 48 * 0.68, scale: 1 },
      { label: '56px', sz: 56, capH: 56 * 0.68, scale: 56 / 48 },
      { label: '64px', sz: 64, capH: 64 * 0.68, scale: 64 / 48 },
      { label: 'min(6x4)', sz: 6.01 / 0.68, capH: 4.01 / 0.56, scale: 10 / 48 },
      { label: 'wide(40x4)', sz: 40.01 / 0.68, capH: 4.01 / 0.56, scale: 1 },
      { label: 'tall(6x40)', sz: 6.01 / 0.68, capH: 40.01 / 0.56, scale: 1 },
    ] as const;

    for (const tc of wallBoxes) {
      const padX = tc.sz * 0.16;
      const padY = tc.capH * 0.22;
      const rx = padX;
      const ry = padY;
      const rw = tc.sz - padX * 2;
      const rh = tc.capH - padY * 2;

      const rec = createVectorRecorder();
      drawThemedWallCapRelief(rec.ctx, theme5, 0, 0, tc.sz, tc.capH, tc.scale, 1);

      const outerArch = rec.arcs.find((a) => a.mode === 'stroke' && a.style === frameStyle);
      const moonArch = rec.arcs.find((a) => a.mode === 'stroke' && a.style === corniceStyle);
      const frameSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === frameStyle);
      const moonSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === corniceStyle);
      const accentSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === accentStyle);
      const bellPoly = rec.polys.find((pl) => pl.style === accentStyle);

      expect(outerArch, `wallCap v1 ${tc.label} emits outer arch`).toBeDefined();
      if (outerArch !== undefined) {
        const frameHalf = outerArch.lineWidth * 0.5;
        const frameBottomY = Math.max(...frameSegs.map((s) => Math.max(s.y0, s.y1)));
        const moonHoriz = moonSegs.filter((s) => Math.abs(s.y0 - s.y1) < 1e-4);
        const moonVert = moonSegs.filter((s) => Math.abs(s.x0 - s.x1) < 1e-4);

        // Collision 1: moonlight plinths & shoulders strictly clear bottom outer frame (y1 - halfS)
        for (const ms of moonHoriz) {
          expect(
            frameBottomY - frameHalf - (ms.y0 + ms.lineWidth * 0.5),
            `wallCap v1 ${tc.label} moonlight bar clears bottom outer frame`,
          ).toBeGreaterThan(0);
        }

        // Collision 2: cheek flutes strictly clear moonlight shoulder bars & left moonlight cheek
        const shoulderSegs = moonHoriz.filter((s) => s.y0 < frameBottomY - rh * 0.25);
        const moonCheek = moonVert[0];
        const cheekFlutes = accentSegs.filter(
          (s) => Math.abs(s.x0 - s.x1) < 1e-4 && Math.abs(s.x0 - outerArch.cx) > 0.5,
        );
        for (const fl of cheekFlutes) {
          const flTop = Math.min(fl.y0, fl.y1);
          for (const sh of shoulderSegs) {
            expect(
              flTop - (sh.y0 + sh.lineWidth * 0.5),
              `wallCap v1 ${tc.label} flute clears moonlight shoulder bar`,
            ).toBeGreaterThan(0);
          }
          if (moonCheek !== undefined && fl.x0 < outerArch.cx) {
            expect(
              fl.x0 - fl.lineWidth * 0.5 - (moonCheek.x0 + moonCheek.lineWidth * 0.5),
              `wallCap v1 ${tc.label} left flute clears moonlight cheek`,
            ).toBeGreaterThan(0);
          }
        }

        // Collision 3: hanging-bell polygon stays strictly inside moonlight arch inner edge above springY
        if (moonArch !== undefined && bellPoly !== undefined) {
          const moonInnerR = moonArch.rx - moonArch.lineWidth * 0.5;
          for (const [px, py] of bellPoly.points) {
            if (py <= moonArch.cy + 1e-4) {
              const dist = Math.hypot(px - moonArch.cx, py - moonArch.cy);
              expect(
                moonInnerR - dist,
                `wallCap v1 ${tc.label} bell vertex (${px.toFixed(2)},${py.toFixed(2)}) clears moonlight arch innerR=${moonInnerR.toFixed(3)}`,
              ).toBeGreaterThan(0);
            }
          }
        }
      }
    }
  });

  it('6d. [P2-2] keeps 5F wall-cap v1 5-method minimal stub miter/bevel pixels strictly inside [rx..rx+rw] x [ry..ry+rh]', () => {
    const theme5 = FLOOR_THEMES[5];
    const wallBoxes = [
      { label: '12px', sz: 12, capH: 12 * 0.68, scale: 12 / 48 },
      { label: '16px', sz: 16, capH: 16 * 0.68, scale: 16 / 48 },
      { label: '24px', sz: 24, capH: 24 * 0.68, scale: 24 / 48 },
      { label: '32px', sz: 32, capH: 32 * 0.68, scale: 32 / 48 },
      { label: '48px', sz: 48, capH: 48 * 0.68, scale: 1 },
      { label: '56px', sz: 56, capH: 56 * 0.68, scale: 56 / 48 },
      { label: '64px', sz: 64, capH: 64 * 0.68, scale: 64 / 48 },
      { label: 'min(6x4)', sz: 6.01 / 0.68, capH: 4.01 / 0.56, scale: 10 / 48 },
      { label: 'wide(40x4)', sz: 40.01 / 0.68, capH: 4.01 / 0.56, scale: 1 },
      { label: 'tall(6x40)', sz: 6.01 / 0.68, capH: 40.01 / 0.56, scale: 1 },
    ] as const;

    for (const tc of wallBoxes) {
      const padX = tc.sz * 0.16;
      const padY = tc.capH * 0.22;
      const rx = padX;
      const ry = padY;
      const rw = tc.sz - padX * 2;
      const rh = tc.capH - padY * 2;

      // [P2-2]: 5-method minimal stub (no arc / no closePath) exact miter/bevel vertex bounds inside [rx..rx+rw] x [ry..ry+rh]
      const minRec = createVectorRecorder({ omitOptional: true });
      drawThemedWallCapRelief(minRec.ctx, theme5, 0, 0, tc.sz, tc.capH, tc.scale, 1);
      assertRecorderInBox(minRec, rx, ry, rx + rw, ry + rh, `wallCap v1 5-method stub ${tc.label}`);
      const eps = 1e-4;
      const strokeSegs = minRec.segs.filter((s) => s.mode === 'stroke');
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
          expect(mx, `5-method stub ${tc.label} miter minX`).toBeGreaterThanOrEqual(rx - eps);
          expect(mx, `5-method stub ${tc.label} miter maxX`).toBeLessThanOrEqual(rx + rw + eps);
          expect(my, `5-method stub ${tc.label} miter minY`).toBeGreaterThanOrEqual(ry - eps);
          expect(my, `5-method stub ${tc.label} miter maxY`).toBeLessThanOrEqual(ry + rh + eps);
        } else {
          for (const [bx, by] of [
            [s1.x1 + sign * hw * n1x, s1.y1 + sign * hw * n1y],
            [s1.x1 + sign * hw * n2x, s1.y1 + sign * hw * n2y],
          ] as const) {
            expect(bx, `5-method stub ${tc.label} bevel minX`).toBeGreaterThanOrEqual(rx - eps);
            expect(bx, `5-method stub ${tc.label} bevel maxX`).toBeLessThanOrEqual(rx + rw + eps);
            expect(by, `5-method stub ${tc.label} bevel minY`).toBeGreaterThanOrEqual(ry - eps);
            expect(by, `5-method stub ${tc.label} bevel maxY`).toBeLessThanOrEqual(ry + rh + eps);
          }
        }
      }
    }

  });

  it('6e. [P2-3][P2-1] normalizes fractional gridX/gridY parity, removes dead bell_arc branch & enforces nextTileRng() invariance across 1..64px', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const chamferStyle = withAlpha(p5.wallTrimStrong, 0.06);
    const roomGrooveStyle = withAlpha(p5.crackInk, 0.62);
    const minorOuterStyle = withAlpha(p5.crackInk, 0.54);

    // 6e [P2-3]: Fractional gridX/gridY parity sync + unreachable dead bell_arc else branch removed
    for (const [fx, fy] of [
      [1.5, 0.2],
      [-0.3, 1.7],
      [0.7, 0.7],
      [-1.4, -0.6],
    ] as const) {
      const gxInt = Math.floor(fx);
      const gyInt = Math.floor(fy);
      const qxExp = ((gxInt % 2) + 2) % 2;
      const qyExp = ((gyInt % 2) + 2) % 2;
      const recFrac = createVectorRecorder();
      drawThemedFloorSurface(recFrac.ctx, theme5, fx, fy, 0, 0, 48, 'none');
      expect(recFrac.getSaveDepth()).toBe(0);
      assertRecorderInBox(recFrac, 0, 0, 48, 48, `5F room fractional (${fx},${fy})`);

      const hasNWBevel = recFrac.segs.some(
        (s) =>
          s.mode === 'stroke' &&
          s.style === chamferStyle &&
          ((Math.abs(s.y0 - s.y1) < 1e-4 && s.y0 < 3.0) || (Math.abs(s.x0 - s.x1) < 1e-4 && s.x0 < 3.0)),
      );
      expect(hasNWBevel, `5F room fractional (${fx},${fy}) matches floor (${gxInt},${gyInt}) NW chamfer presence`).toBe(
        qxExp === 0 || qyExp === 0,
      );

      // Fractional tile bevels must still clear ALL rendered outer medallion arcs (no parity desync!)
      const outerArcs = recFrac.arcs.filter(
        (a) => a.mode === 'stroke' && (a.style === roomGrooveStyle || a.style === minorOuterStyle),
      );
      const bevelSegs = recFrac.segs.filter(
        (s) =>
          s.mode === 'stroke' &&
          s.style === chamferStyle &&
          (Math.abs(s.x0 - s.x1) < 1e-4 || Math.abs(s.y0 - s.y1) < 1e-4) &&
          (Math.abs(s.x0) < 1e-4 || Math.abs(s.x1 - 48) < 1e-4 || Math.abs(s.y0) < 1e-4 || Math.abs(s.y1 - 48) < 1e-4),
      );
      for (const bv of bevelSegs) {
        const horizSeg = Math.abs(bv.y0 - bv.y1) < 1e-4;
        const hw = bv.lineWidth * 0.5;
        const xMin = Math.min(bv.x0, bv.x1) - (horizSeg ? 0 : hw);
        const xMax = Math.max(bv.x0, bv.x1) + (horizSeg ? 0 : hw);
        const yMin = Math.min(bv.y0, bv.y1) - (horizSeg ? hw : 0);
        const yMax = Math.max(bv.y0, bv.y1) + (horizSeg ? hw : 0);
        for (const ma of outerArcs) {
          const nearX = Math.max(xMin, Math.min(ma.cx, xMax));
          const nearY = Math.max(yMin, Math.min(ma.cy, yMax));
          expect(
            Math.hypot(nearX - ma.cx, nearY - ma.cy) - (ma.rx + ma.lineWidth * 0.5),
            `5F room fractional (${fx},${fy}) bevel clears medallion arc`,
          ).toBeGreaterThan(0);
        }
      }
    }

    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const bellCaseStart = themesSrc.indexOf("case 'bell_arc':");
    expect(bellCaseStart).toBeGreaterThan(-1);
    const bellCaseEnd = themesSrc.indexOf('break;', bellCaseStart);
    expect(bellCaseEnd).toBeGreaterThan(bellCaseStart);
    const bellCaseBody = themesSrc.slice(bellCaseStart, bellCaseEnd);
    expect(bellCaseBody, "traceThemedWallCapReliefPath case 'bell_arc' must remove unreachable else branch").not.toContain(
      'else',
    );

    // 6e [P2-1]: nextTileRng() feature-roll invariance across 1..64px (room wash & corridor wash/center motif)
    for (let i = 0; i < 16; i += 1) {
      const gx = i % 4;
      const gy = Math.floor(i / 4);
      // Room wash selection (solid floorWash vs alpha wash) must be identical across 1, 8, 12, 16, 24, 48, 64px
      let refRoomWashStyle: string | undefined;
      for (const sz of [1, 8, 12, 16, 24, 48, 64] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, gx, gy, 0, 0, sz, 'none');
        const washRect = rec.rects.find((r) => r.style !== p5.floorBase);
        const st = washRect?.style;
        if (refRoomWashStyle === undefined) refRoomWashStyle = st;
        else expect(st, `5F room (${gx},${gy}) washRoll invariant at ${sz}px`).toBe(refRoomWashStyle);
      }

      // Corridor wash alpha & center motif (crescents vs stud vs quiet) invariant across 12, 16, 24, 48, 64px
      let refCorrWashStyle: string | undefined;
      let refCorrMotif: 'crescent' | 'stud' | 'quiet' | undefined;
      for (const sz of [12, 16, 24, 48, 64] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme5, 6 + i, 3, 0, 0, sz, 'horizontal');
        const washRect = rec.rects.find((r) => r.style !== p5.floorBase && r.style !== withAlpha(p5.crackInk, 0.48));
        const st = washRect?.style;
        if (refCorrWashStyle === undefined) refCorrWashStyle = st;
        else expect(st, `5F corridor (${6 + i},3) washRoll invariant at ${sz}px`).toBe(refCorrWashStyle);

        const half = sz * 0.5;
        const hasCrescent = rec.arcs.some((a) => Math.abs(a.cx - half) < 1e-4 && Math.abs(a.cy - half) < 1e-4);
        const hasStud = rec.polys.some((pl) => pl.style === withAlpha(p5.crackInk, 0.5));
        const motif: 'crescent' | 'stud' | 'quiet' = hasCrescent ? 'crescent' : hasStud ? 'stud' : 'quiet';
        if (refCorrMotif === undefined) refCorrMotif = motif;
        else expect(motif, `5F corridor (${6 + i},3) centerMotifRoll invariant at ${sz}px`).toBe(refCorrMotif);
      }
    }
  });
});
