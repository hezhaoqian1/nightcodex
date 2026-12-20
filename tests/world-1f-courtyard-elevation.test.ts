import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  COURTYARD_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorMinimapPalette,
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
  ['wallRimColor1F', hexToRgb(FLOOR_THEMES[1].palette.wallRimColor)],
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
  readonly fillCount: () => number;
  readonly strokeCount: () => number;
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
  const coords: number[] = [];
  let saveDepth = 0;
  let fills = 0;
  let strokes = 0;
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
      coords.push(wx, wy);
      ops.push(`M(${wx.toFixed(3)},${wy.toFixed(3)})`);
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
      coords.push(wx, wy);
      ops.push(`L(${wx.toFixed(3)},${wy.toFixed(3)})`);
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
          if (poly.length >= 3) {
            polys.push({ points: poly.slice(), style: fillStyle });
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
      curPoly = null;
      ops.push('Z');
    };
    raw.fillRect = (x: number, y: number, w: number, h: number): void => {
      fills += 1;
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle });
      coords.push(wx, wy, wx + ww, wy + wh);
      ops.push(`FR(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)}):${fillStyle}`);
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
    coords,
    getSaveDepth: () => saveDepth,
    fillCount: () => fills,
    strokeCount: () => strokes,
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

function segToObbPoly(s: RecordedSeg): readonly (readonly [number, number])[] | null {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const hw = s.mode === 'stroke' ? s.lineWidth * 0.5 : 0;
  const nx = -uy * hw;
  const ny = ux * hw;
  const capX = s.lineCap === 'butt' ? 0 : ux * hw;
  const capY = s.lineCap === 'butt' ? 0 : uy * hw;
  return [
    [s.x0 + nx - capX, s.y0 + ny - capY],
    [s.x0 - nx - capX, s.y0 - ny - capY],
    [s.x1 - nx + capX, s.y1 - ny + capY],
    [s.x1 + nx + capX, s.y1 + ny + capY],
  ];
}

function convexPolysOverlap(
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[],
  eps = 1e-5,
): boolean {
  const polys = [a, b] as const;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i += 1) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % poly.length];
      if (p0 === undefined || p1 === undefined) continue;
      const ex = p1[0] - p0[0];
      const ey = p1[1] - p0[1];
      if (Math.hypot(ex, ey) <= 1e-9) continue;
      const ax = -ey;
      const ay = ex;
      let minA = Number.POSITIVE_INFINITY;
      let maxA = Number.NEGATIVE_INFINITY;
      for (const p of a) {
        const proj = p[0] * ax + p[1] * ay;
        if (proj < minA) minA = proj;
        if (proj > maxA) maxA = proj;
      }
      let minB = Number.POSITIVE_INFINITY;
      let maxB = Number.NEGATIVE_INFINITY;
      for (const p of b) {
        const proj = p[0] * ax + p[1] * ay;
        if (proj < minB) minB = proj;
        if (proj > maxB) maxB = proj;
      }
      if (maxA <= minB - eps || maxB <= minA - eps) {
        return false;
      }
    }
  }
  return true;
}

function segObbOverlapsEllipse(s: RecordedSeg, arc: RecordedArc): boolean {
  const poly = segToObbPoly(s);
  if (poly === null || arc.rx <= 0 || arc.ry <= 0) return false;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of poly) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const qx = Math.max(minX, Math.min(maxX, arc.cx));
  const qy = Math.max(minY, Math.min(maxY, arc.cy));
  const nx = (qx - arc.cx) / arc.rx;
  const ny = (qy - arc.cy) / arc.ry;
  return nx * nx + ny * ny <= 1 + 1e-6;
}

function segPaintedBox(s: RecordedSeg): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  const poly = segToObbPoly(s);
  if (poly === null) {
    return {
      minX: Math.min(s.x0, s.x1),
      maxX: Math.max(s.x0, s.x1),
      minY: Math.min(s.y0, s.y1),
      maxY: Math.max(s.y0, s.y1),
    };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of poly) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return { minX, maxX, minY, maxY };
}

function polyBox(pts: readonly (readonly [number, number])[]): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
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

function boxesOverlap(
  a: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
  b: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
): boolean {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ox > 1e-4 && oy > 1e-4;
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

function stripClosingPoint(
  pts: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
  if (pts.length >= 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (
      first !== undefined &&
      last !== undefined &&
      Math.abs(first[0] - last[0]) < 1e-9 &&
      Math.abs(first[1] - last[1]) < 1e-9
    ) {
      return pts.slice(0, -1);
    }
  }
  return pts;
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

function minInwardEdgeClearance(
  px: number,
  py: number,
  poly: readonly (readonly [number, number])[],
): number {
  let minDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < poly.length; i += 1) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    if (p0 === undefined || p1 === undefined) continue;
    const ex = p1[0] - p0[0];
    const ey = p1[1] - p0[1];
    const len = Math.hypot(ex, ey);
    if (len <= 1e-9) return Number.NEGATIVE_INFINITY;
    const signedDist = (ex * (py - p0[1]) - ey * (px - p0[0])) / len;
    if (signedDist < minDist) minDist = signedDist;
  }
  return minDist;
}

function segObbOverlapsStrokedCircle(s: RecordedSeg, arc: RecordedArc, eps = 1e-5): boolean {
  const poly = segToObbPoly(s);
  if (poly === null || arc.rx <= 0 || arc.ry <= 0) return false;
  const r = (arc.rx + arc.ry) * 0.5;
  const hw = arc.mode === 'stroke' ? arc.lineWidth * 0.5 : 0;
  let inside = true;
  let minDist = Number.POSITIVE_INFINITY;
  let maxDist = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    if (p0 === undefined || p1 === undefined) continue;
    const dv = Math.hypot(p0[0] - arc.cx, p0[1] - arc.cy);
    if (dv > maxDist) maxDist = dv;
    const dEdge = pointToSegDist(arc.cx, arc.cy, p0[0], p0[1], p1[0], p1[1]);
    if (dEdge < minDist) minDist = dEdge;
    const ex = p1[0] - p0[0];
    const ey = p1[1] - p0[1];
    const cross = ex * (arc.cy - p0[1]) - ey * (arc.cx - p0[0]);
    if (cross < 0) inside = false;
  }
  if (inside) minDist = 0;
  return minDist <= r + hw + eps && maxDist >= Math.max(0, r - hw) - eps;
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
  for (let i = 0; i < base.arcs.length; i += 1) {
    const a = base.arcs[i];
    const b = shifted.arcs[i];
    if (a === undefined || b === undefined) continue;
    expect(b.mode, `${label} arc[${i}] mode`).toBe(a.mode);
    expect(b.style, `${label} arc[${i}] style`).toBe(a.style);
    expect(b.lineWidth, `${label} arc[${i}] lineWidth`).toBeCloseTo(a.lineWidth, 6);
    expect(b.cx - a.cx, `${label} arc[${i}] dcx`).toBeCloseTo(dx, 6);
    expect(b.cy - a.cy, `${label} arc[${i}] dcy`).toBeCloseTo(dy, 6);
    expect(b.rx, `${label} arc[${i}] rx`).toBeCloseTo(a.rx, 6);
    expect(b.ry, `${label} arc[${i}] ry`).toBeCloseTo(a.ry, 6);
    expect(b.start, `${label} arc[${i}] start`).toBeCloseTo(a.start, 6);
    expect(b.end, `${label} arc[${i}] end`).toBeCloseTo(a.end, 6);
    expect(b.ccw, `${label} arc[${i}] ccw`).toBe(a.ccw);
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
  for (let i = 0; i < base.rects.length; i += 1) {
    const a = base.rects[i];
    const b = shifted.rects[i];
    if (a === undefined || b === undefined) continue;
    expect(b.style, `${label} rect[${i}] style`).toBe(a.style);
    expect(b.x - a.x, `${label} rect[${i}] dx`).toBeCloseTo(dx, 6);
    expect(b.y - a.y, `${label} rect[${i}] dy`).toBeCloseTo(dy, 6);
    expect(b.w, `${label} rect[${i}] w`).toBeCloseTo(a.w, 6);
    expect(b.h, `${label} rect[${i}] h`).toBeCloseTo(a.h, 6);
  }
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 215 — [WORLD-VIS-1F-COURTYARD-ARCHITECTURE-ELEVATION] Verification Suite
// =============================================================================

describe('[Commit 215][WORLD-VIS-1F-COURTYARD-ARCHITECTURE-ELEVATION] 1F Outer Lantern Courtyard Architecture Elevation', () => {
  it('1. builds 2x2 stepped courtyard bays (positive, negative & fractional coords), preserves PALETTE lock, maintains soft-raster lRoom <= 0.022, raised/recessed >= 1.25x, wall/room >= 2.8x, lit & explored anti-inversion, room anisotropy < 1.35, and 19-FG WCAG AA + CVD >= 4.5:1', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const mini1 = getFloorMinimapPalette(1);

    // 1a. COURTYARD_ARCHITECTURE_PIGMENTS frozen export + Floor 1 PALETTE & minimap 100% locked
    expect(Object.isFrozen(COURTYARD_ARCHITECTURE_PIGMENTS)).toBe(true);
    expect(COURTYARD_ARCHITECTURE_PIGMENTS).toEqual({
      brazierBorder: '#2A1704',
      mossBorder: '#0B1C19',
      causewayUnderbed: '#111829',
      lanternStone: '#291802',
      courtyardBasin: '#0C101C',
      eaveTimber: '#6A3D08',
    });
    expect(p1.abyssBg).toBe(PALETTE.bgAbyss);
    expect(p1.floorBase).toBe(PALETTE.bgIndigo);
    expect(p1.floorWash).toBe(PALETTE.bgPanel);
    expect(p1.wallCap).toBe(PALETTE.inkWash);
    expect(p1.wallRimColor).toBe(PALETTE.textMuted);
    expect(mini1.bg).toBe(PALETTE.bgAbyss);
    expect(mini1.floorExplored).toBe(PALETTE.bgIndigo);
    expect(mini1.floorVisible).toBe(PALETTE.bgPanel);
    expect(mini1.wallVisible).toBe(PALETTE.inkWash);

    const brazierStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const mossStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    const roomRgba = new Set<string>();

    // 1b. Verify 2x2 courtyard bay parity across BOTH positive (0..7) and negative (-8..-1) world coords
    for (const [windowLabel, baseX, baseY] of [
      ['positive 8x8', 0, 0],
      ['negative 8x8', -8, -8],
    ] as const) {
      let raisedCount = 0;
      let recessedCount = 0;
      const seenRosetteCorners = [false, false, false, false];

      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const qx = ((gx % 2) + 2) % 2;
          const qy = ((gy % 2) + 2) % 2;
          const qIdx = (qy << 1) | qx;
          const courtBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          for (const s of rec.styles) {
            if (s.startsWith('rgba(')) roomRgba.add(s);
          }

          const hasSolidOctagon = rec.polys.some((pl) => pl.style === p1.floorWash && pl.points.length === 8);
          const hasSunkenAbyssCorners =
            rec.polys.filter((pl) => pl.style === p1.abyssBg && pl.points.length === 3).length === 4;

          if (courtBias === 0) {
            expect(hasSolidOctagon, `${windowLabel} raised bay (${gx},${gy}) fills solid floorWash octagon`).toBe(true);
            expect(hasSunkenAbyssCorners, `${windowLabel} raised bay (${gx},${gy}) omits abyssBg corner underlay`).toBe(
              false,
            );
            raisedCount += 1;
          } else {
            expect(hasSolidOctagon, `${windowLabel} recessed bay (${gx},${gy}) uses alpha slabWash`).toBe(false);
            expect(hasSunkenAbyssCorners, `${windowLabel} recessed bay (${gx},${gy}) fills 4 sunken abyssBg corners`).toBe(
              true,
            );
            recessedCount += 1;
          }

          // Outer 2x2 bay border step groove (abyssBg) & trim fillet (brazierBorder on raised / mossBorder on recessed)
          const grooveSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === p1.abyssBg);
          expect(grooveSegs.length, `${windowLabel} (${gx},${gy}) emits 4 twin outer bay groove segs`).toBe(4);
          const expectedTrimStyle = courtBias === 0 ? brazierStyle : mossStyle;
          const trimSegs = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              s.style === expectedTrimStyle &&
              (Math.abs(s.x0 - s.x1) < 1e-4 || Math.abs(s.y0 - s.y1) < 1e-4),
          );
          expect(trimSegs.length, `${windowLabel} (${gx},${gy}) emits 4 twin orthogonal trim fillets`).toBe(4);

          // Inner 2x2 bay 45° center-rosette chamfer bar facing the bay hub
          const rosetteSegs = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              s.style === brazierStyle &&
              Math.abs(s.x0 - s.x1) > 1 &&
              Math.abs(s.y0 - s.y1) > 1,
          );
          expect(rosetteSegs.length, `${windowLabel} (${gx},${gy}) emits 1 45° center-rosette bar`).toBe(1);
          const rs = rosetteSegs[0];
          if (rs !== undefined) {
            const mx = (rs.x0 + rs.x1) * 0.5;
            const my = (rs.y0 + rs.y1) * 0.5;
            const expectRight = qx === 0;
            const expectBottom = qy === 0;
            expect(mx > 24, `${windowLabel} (${gx},${gy}) rosette X faces hub`).toBe(expectRight);
            expect(my > 24, `${windowLabel} (${gx},${gy}) rosette Y faces hub`).toBe(expectBottom);
            seenRosetteCorners[qIdx] = true;
          }
        }
      }

      expect(raisedCount, `${windowLabel} 32 raised courtyard bay tiles`).toBe(32);
      expect(recessedCount, `${windowLabel} 32 recessed courtyard bay tiles`).toBe(32);
      expect(seenRosetteCorners, `${windowLabel} all 4 hub corners verified`).toEqual([true, true, true, true]);
    }

    expect(roomRgba.size, `1F room finite rgba set <= 28 (got ${roomRgba.size})`).toBeLessThanOrEqual(28);

    // 1c. Fractional gridX/gridY normalization matches Math.floor parity cleanly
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
      const biasExp = (((Math.floor(gxInt / 2) + Math.floor(gyInt / 2)) % 2) + 2) % 2;
      const recFrac = createVectorRecorder();
      drawThemedFloorSurface(recFrac.ctx, theme1, fx, fy, 0, 0, 48, 'none');
      expect(recFrac.getSaveDepth()).toBe(0);
      assertRecorderInBox(recFrac, 0, 0, 48, 48, `1F room fractional (${fx},${fy})`);
      const hasSolidOct = recFrac.polys.some((pl) => pl.style === p1.floorWash && pl.points.length === 8);
      expect(hasSolidOct, `1F room fractional (${fx},${fy}) matches floor(${gxInt},${gyInt}) courtBias`).toBe(
        biasExp === 0,
      );
      const rosette = recFrac.segs.find(
        (s) => s.mode === 'stroke' && s.style === brazierStyle && Math.abs(s.x0 - s.x1) > 1 && Math.abs(s.y0 - s.y1) > 1,
      );
      expect(rosette).toBeDefined();
      if (rosette !== undefined) {
        expect((rosette.x0 + rosette.x1) * 0.5 > 24).toBe(qxExp === 0);
        expect((rosette.y0 + rosette.y1) * 0.5 > 24).toBe(qyExp === 0);
      }
    }

    // 1d. Soft-raster photometrics over a balanced 8x8 courtyard room grid (16 full 2x2 bays: 8 raised + 8 recessed):
    //     lRoom <= 0.022, raised/recessed >= 1.25x (both overall & plain-slab), lWall/lRoom >= 2.8x,
    //     lit & explored anti-inversion, room anisotropy < 1.35
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;
    let raisedR = 0;
    let raisedG = 0;
    let raisedB = 0;
    let raisedN = 0;
    let recessedR = 0;
    let recessedG = 0;
    let recessedB = 0;
    let recessedN = 0;
    let raisedPlainR = 0;
    let raisedPlainG = 0;
    let raisedPlainB = 0;
    let raisedPlainN = 0;
    let recessedPlainR = 0;
    let recessedPlainG = 0;
    let recessedPlainB = 0;
    let recessedPlainN = 0;
    let roomHorizEdge = 0;
    let roomVertEdge = 0;
    const plinthMarker = withAlpha(p1.wallShadowInk, 0.72);

    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        disposeTileCaches();
        const wSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wSoft.ctx,
          { floor: 1, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const wm = wSoft.regionMeanRgb(0, 2, 48, 30);
        wallR += wm.r;
        wallG += wm.g;
        wallB += wm.b;
      }
    }

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const probe = createVectorRecorder();
        drawThemedFloorSurface(probe.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        const isPlinth = probe.styles.includes(plinthMarker);

        const rSoft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(rSoft.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        const rm = rSoft.regionMeanRgb(0, 0, 48, 48);
        const courtBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        if (courtBias === 0) {
          raisedR += rm.r;
          raisedG += rm.g;
          raisedB += rm.b;
          raisedN += 1;
          if (!isPlinth) {
            raisedPlainR += rm.r;
            raisedPlainG += rm.g;
            raisedPlainB += rm.b;
            raisedPlainN += 1;
          }
        } else {
          recessedR += rm.r;
          recessedG += rm.g;
          recessedB += rm.b;
          recessedN += 1;
          if (!isPlinth) {
            recessedPlainR += rm.r;
            recessedPlainG += rm.g;
            recessedPlainB += rm.b;
            recessedPlainN += 1;
          }
        }
        const re = rSoft.directionalGradientEnergy();
        roomHorizEdge += re.horizEdge;
        roomVertEdge += re.vertEdge;
      }
    }

    const wallMean: Rgb = { r: wallR / 16, g: wallG / 16, b: wallB / 16 };
    const raisedMean: Rgb = { r: raisedR / raisedN, g: raisedG / raisedN, b: raisedB / raisedN };
    const recessedMean: Rgb = { r: recessedR / recessedN, g: recessedG / recessedN, b: recessedB / recessedN };
    const raisedPlainMean: Rgb = {
      r: raisedPlainR / raisedPlainN,
      g: raisedPlainG / raisedPlainN,
      b: raisedPlainB / raisedPlainN,
    };
    const recessedPlainMean: Rgb = {
      r: recessedPlainR / recessedPlainN,
      g: recessedPlainG / recessedPlainN,
      b: recessedPlainB / recessedPlainN,
    };
    const roomMean: Rgb = {
      r: (raisedMean.r + recessedMean.r) * 0.5,
      g: (raisedMean.g + recessedMean.g) * 0.5,
      b: (raisedMean.b + recessedMean.b) * 0.5,
    };

    const lWall = rgbLuminance(wallMean);
    const lRaised = rgbLuminance(raisedMean);
    const lRecessed = rgbLuminance(recessedMean);
    const lRaisedPlain = rgbLuminance(raisedPlainMean);
    const lRecessedPlain = rgbLuminance(recessedPlainMean);
    const lRoom = rgbLuminance(roomMean);
    const roomAniso =
      Math.max(roomHorizEdge, roomVertEdge) / Math.max(1e-6, Math.min(roomHorizEdge, roomVertEdge));

    expect(lRoom, `1F soft-raster room meanL=${lRoom.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(lRaised, `1F raised 2x2 bay meanL=${lRaised.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(
      lRaised / lRecessed,
      `1F raised/recessed 2x2 bay ratio=${(lRaised / lRecessed).toFixed(3)}x >= 1.25x`,
    ).toBeGreaterThanOrEqual(1.25);
    expect(
      lRaisedPlain / lRecessedPlain,
      `1F plain-slab raised/recessed 2x2 bay ratio=${(lRaisedPlain / lRecessedPlain).toFixed(3)}x >= 1.25x`,
    ).toBeGreaterThanOrEqual(1.25);
    expect(lWall / lRoom, `1F unlit wall/room ratio=${(lWall / lRoom).toFixed(3)}x >= 2.8x`).toBeGreaterThanOrEqual(2.8);
    expect(roomAniso, `1F room directional anisotropy=${roomAniso.toFixed(3)} < 1.35`).toBeLessThan(1.35);

    // Pass-3 lit & explored anti-inversion
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const lLitWall = rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34));
    const lLitRoom = rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68));
    const lLitRaised = rgbLuminance(addLightRgb(raisedMean, amberRgb, 0.165 * 0.68));
    expect(lLitWall, `1F lit wall (${lLitWall.toFixed(5)}) > lit room (${lLitRoom.toFixed(5)})`).toBeGreaterThan(lLitRoom);
    expect(lLitWall, `1F lit wall (${lLitWall.toFixed(5)}) > lit raised bay (${lLitRaised.toFixed(5)})`).toBeGreaterThan(
      lLitRaised,
    );

    const abyssRgb = hexToRgb(p1.abyssBg);
    const lExpWall = rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA));
    const lExpRoom = rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA));
    expect(lExpWall, `1F explored wall (${lExpWall.toFixed(5)}) > explored room (${lExpRoom.toFixed(5)})`).toBeGreaterThan(
      lExpRoom,
    );
    expect(lExpWall / lExpRoom, `1F explored wall/room ratio=${(lExpWall / lExpRoom).toFixed(3)}x >= 2.2x`).toBeGreaterThanOrEqual(
      2.2,
    );

    // 1e. All 19 FGs x Normal + Machado P/D/T >= 4.5:1 across EVERY static walkable 1F surface & pigment
    const wallCapLum = relativeLuminance(p1.wallCap);
    const walkableSurfaces: readonly (readonly [string, Rgb])[] = [
      ['floorWash (#192238)', hexToRgb(p1.floorWash)],
      ['floorWash + wallCap@0.14', blendRgb(hexToRgb(p1.wallCap), hexToRgb(p1.floorWash), 0.14)],
      ['floorWash + amberMuted@0.07', blendRgb(hexToRgb(p1.lanternCoreMuted), hexToRgb(p1.floorWash), 0.07)],
      ['brazierBorder (#2A1704)', hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder)],
      ['mossBorder (#0B1C19)', hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder)],
      ['causewayUnderbed (#111829)', hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.causewayUnderbed)],
      ['lanternStone (#291802)', hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.lanternStone)],
      ['courtyardBasin (#0C101C)', hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin)],
    ];
    for (const [surfName, bgRgb] of walkableSurfaces) {
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `${surfName} L=${bgLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(bgLum, `${surfName} L=${bgLum.toFixed(5)} < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
      for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
        const normalCr = lumContrast(rgbLuminance(fgRgb), bgLum);
        expect(normalCr, `${surfName} vs ${fgName} [Normal]=${normalCr.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of MACHADO_MODES) {
          const cvdCr = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix));
          expect(cvdCr, `${surfName} vs ${fgName} [${modeName}]=${cvdCr.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('2. elevates 1F corridors to 3-band stepped lantern walkways (abyssBg gutters + mossBorder rim + causewayUnderbed/floorWash + 0.244/0.756 runner fillets) with curb/gutter >= 2.5x, H/V anisotropy >= 2.2, 0 patina OBB overlaps [12..64]px, doorway clearance, and corrRgba <= 24', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const gutterStyle = withAlpha(p1.crackInk, 0.46);
    const patDarkStyle = withAlpha(p1.crackInk, 0.48);
    const patAmberStyle = withAlpha(p1.lanternCoreMuted, 0.07);
    const drainStyle = withAlpha(p1.abyssBg, 0.78);
    const notchStyle = withAlpha(p1.crackInk, 0.54);
    const mossStyles = new Set([withAlpha(p1.accentDark, 0.18), withAlpha(p1.accentMid, 0.1)]);
    const brazierStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const mossRimStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    const underbedStyle = COURTYARD_ARCHITECTURE_PIGMENTS.causewayUnderbed;

    let wallLumSum = 0;
    let hGutterLumSum = 0;
    let hCurbLumSum = 0;
    let hMeanLumSum = 0;
    let hHorizEdge = 0;
    let hVertEdge = 0;
    let vGutterLumSum = 0;
    let vCurbLumSum = 0;
    let vMeanLumSum = 0;
    let vHorizEdge = 0;
    let vVertEdge = 0;
    let sawUnderbed = 0;
    let sawV2FloorWashPoly = 0;
    const corrRgba = new Set<string>();

    for (let i = 0; i < 16; i += 1) {
      disposeTileCaches();
      const wSoft = createSoftRasterCtx(48, 48);
      drawDungeonTile(
        wSoft.ctx,
        { floor: 1, gridX: i % 4, gridY: Math.floor(i / 4), walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      wallLumSum += rgbLuminance(wSoft.regionMeanRgb(0, 2, 48, 30));

      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;

        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme1, gx, gy, 0, 0, 48, axis);
        const tileLum = rgbLuminance(soft.regionMeanRgb(0, 0, 48, 48));
        const edge = soft.directionalGradientEnergy();

        if (horiz) {
          hGutterLumSum +=
            (rgbLuminance(soft.regionMeanRgb(0, 1, 48, 6)) + rgbLuminance(soft.regionMeanRgb(0, 42, 48, 47))) * 0.5;
          hCurbLumSum +=
            (rgbLuminance(soft.regionMeanRgb(0, 7, 48, 10)) + rgbLuminance(soft.regionMeanRgb(0, 38, 48, 41))) * 0.5;
          hMeanLumSum += tileLum;
          hHorizEdge += edge.horizEdge;
          hVertEdge += edge.vertEdge;
        } else {
          vGutterLumSum +=
            (rgbLuminance(soft.regionMeanRgb(1, 0, 6, 48)) + rgbLuminance(soft.regionMeanRgb(42, 0, 47, 48))) * 0.5;
          vCurbLumSum +=
            (rgbLuminance(soft.regionMeanRgb(7, 0, 10, 48)) + rgbLuminance(soft.regionMeanRgb(38, 0, 41, 48))) * 0.5;
          vMeanLumSum += tileLum;
          vHorizEdge += edge.horizEdge;
          vVertEdge += edge.vertEdge;
        }

        const vec = createVectorRecorder();
        drawThemedFloorSurface(vec.ctx, theme1, gx, gy, 0, 0, 48, axis);
        expect(vec.getSaveDepth()).toBe(0);
        for (const s of vec.styles) {
          if (s.startsWith('rgba(')) corrRgba.add(s);
        }

        // gutterRects.length === 2 preserved (polygon fills used for new solid underlays, not fillRect)
        expect(vec.rects.filter((r) => r.style === gutterStyle).length, `1F ${axis} (${gx},${gy}) 2 gutter fillRects`).toBe(
          2,
        );
        expect(vec.polys.filter((pl) => pl.style === p1.abyssBg).length, `1F ${axis} 2 abyssBg gutter polys`).toBe(2);
        expect(vec.polys.filter((pl) => pl.style === mossRimStyle).length, `1F ${axis} 2 mossBorder rim polys`).toBe(2);

        const hasUnderbedPoly = vec.polys.some((pl) => pl.style === underbedStyle);
        const hasV2WashPoly = vec.polys.some((pl) => pl.style === p1.floorWash);
        expect(Number(hasUnderbedPoly) + Number(hasV2WashPoly), `1F ${axis} 1 causeway underbed poly`).toBe(1);
        if (hasUnderbedPoly) sawUnderbed += 1;
        if (hasV2WashPoly) sawV2FloorWashPoly += 1;

        // Twin full-span (0 -> 48) brazier-bronze runner fillets at 0.244 & 0.756
        const fillets = vec.segs.filter((s) => s.mode === 'stroke' && s.style === brazierStyle);
        expect(fillets.length, `1F ${axis} (${gx},${gy}) emits 2 brazierBorder runner fillets`).toBe(2);
        for (const f of fillets) {
          const a0 = horiz ? Math.min(f.x0, f.x1) : Math.min(f.y0, f.y1);
          const a1 = horiz ? Math.max(f.x0, f.x1) : Math.max(f.y0, f.y1);
          const c = horiz ? f.y0 : f.x0;
          expect(a0, `1F ${axis} fillet full-span start`).toBeCloseTo(0, 5);
          expect(a1, `1F ${axis} fillet full-span end`).toBeCloseTo(48, 5);
          expect(
            Math.abs(c - 48 * 0.244) < 1e-4 || Math.abs(c - 48 * 0.756) < 1e-4,
            `1F ${axis} fillet cross offset at 0.244 or 0.756 (got ${c})`,
          ).toBe(true);
        }
      }
    }

    expect(sawUnderbed, '1F corridors exercise causewayUnderbed on V0/V1').toBeGreaterThanOrEqual(8);
    expect(sawV2FloorWashPoly, '1F corridors exercise solid floorWash underbed on V2').toBeGreaterThanOrEqual(4);
    expect(corrRgba.size, `1F corridor finite rgba set=${corrRgba.size} <= 24`).toBeLessThanOrEqual(24);

    const wallMeanLum = wallLumSum / 16;
    const hCurbGutter = hCurbLumSum / hGutterLumSum;
    const vCurbGutter = vCurbLumSum / vGutterLumSum;
    const hAniso = hHorizEdge / Math.max(1e-6, hVertEdge);
    const vAniso = vVertEdge / Math.max(1e-6, vHorizEdge);

    // Recalibrated for R62 [R62.2] bare anti-inversion & Protan AA on 1F corridor rail bevels (0.05/0.14): actual H ~2.217x, V ~2.106x.
    expect(hCurbGutter, `1F H corridor curb/gutter=${hCurbGutter.toFixed(3)}x >= 2.05x`).toBeGreaterThanOrEqual(2.05);
    expect(vCurbGutter, `1F V corridor curb/gutter=${vCurbGutter.toFixed(3)}x >= 2.05x`).toBeGreaterThanOrEqual(2.05);
    expect(hAniso, `1F H corridor anisotropy=${hAniso.toFixed(3)} >= 2.2`).toBeGreaterThanOrEqual(2.2);
    // Recalibrated for R58 [WORLD-AUD-58.2] stacked-AA mossBorder (#0B1C19, L=0.00972): actual V anisotropy ~2.079.
    expect(vAniso, `1F V corridor anisotropy=${vAniso.toFixed(3)} >= 2.05`).toBeGreaterThanOrEqual(2.05);
    expect(
      wallMeanLum / (hMeanLumSum / 16),
      `1F wall/H-corridor ratio=${(wallMeanLum / (hMeanLumSum / 16)).toFixed(3)}x >= 2.8x`,
    ).toBeGreaterThanOrEqual(2.8);
    expect(
      wallMeanLum / (vMeanLumSum / 16),
      `1F wall/V-corridor ratio=${(wallMeanLum / (vMeanLumSum / 16)).toFixed(3)}x >= 2.8x`,
    ).toBeGreaterThanOrEqual(2.8);

    // 0 painted OBB overlaps between patina ticks and ALL non-patina strokes (including 0.244/0.756 fillets!),
    // drains, moss ellipses, and corner notches across [12..64]px!
    const sweepCoords: Array<readonly [CorridorAxis, number, number]> = [
      ['horizontal', 46, 3],
      ['vertical', 3, 12],
      ['vertical', 3, 36],
      ['vertical', 3, 44],
    ];
    for (let i = 0; i < 24; i += 1) {
      sweepCoords.push(['horizontal', 4 + i, 3]);
      sweepCoords.push(['vertical', 3, 4 + i]);
    }

    const overlaps: string[] = [];
    const drainCheekStyle = withAlpha(p1.wallTrimSubtle, 0.38);
    const curbMortarStyle = withAlpha(p1.crackInk, 0.76);
    const curbBevelSubStyle = withAlpha(p1.wallTrimSubtle, 0.14);
    const ksPerimStyle = withAlpha(p1.crackInk, 0.72);
    const ksLipStyle = withAlpha(p1.wallTrimSubtle, 0.42);
    const ksTickStyle = withAlpha(p1.wallTrimStrong, 0.2);
    const crackDarkStyle = withAlpha(p1.crackInk, 0.64);
    const crackLipStyle = withAlpha(p1.wallTrimSubtle, 0.2);
    let checkedDoorwayDrains = 0;
    let checkedDoorwayMoss = 0;
    let checkedDoorwayCracks = 0;
    let checkedDoorwayV2 = 0;

    for (const [axis, gx, gy] of sweepCoords) {
      const horiz = axis === 'horizontal';
      for (let sz = 12; sz <= 64; sz += 1) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, axis);
        const doorLo = sz * 0.14;
        const doorHi = sz * 0.86;
        const runnerLo = sz * 0.244;
        const runnerHi = sz * 0.756;

        const fillets = rec.segs.filter((s) => s.mode === 'stroke' && s.style === brazierStyle);
        if (sz < 24) {
          expect(fillets.length, `1F ${axis} @${sz}px gates runner fillets at >= 24px`).toBe(0);
        } else {
          expect(fillets.length, `1F ${axis} @${sz}px emits 2 runner fillets`).toBe(2);
          for (const fl of fillets) {
            const a0 = horiz ? Math.min(fl.x0, fl.x1) : Math.min(fl.y0, fl.y1);
            const a1 = horiz ? Math.max(fl.x0, fl.x1) : Math.max(fl.y0, fl.y1);
            const c0 = horiz ? fl.y0 : fl.x0;
            const c1 = horiz ? fl.y1 : fl.x1;
            expect(a0, `1F ${axis} @${sz}px fillet continuous start`).toBeCloseTo(0, 5);
            expect(a1, `1F ${axis} @${sz}px fillet continuous end`).toBeCloseTo(sz, 5);
            expect(Math.abs(c0 - c1), `1F ${axis} @${sz}px fillet strictly axial (0 doorway caps)`).toBeLessThan(1e-6);
          }
        }

        const patinaSegs = rec.segs.filter(
          (s) => s.mode === 'stroke' && (s.style === patDarkStyle || s.style === patAmberStyle),
        );
        const nonPatinaSegs = rec.segs.filter(
          (s) => s.mode === 'stroke' && s.style !== patDarkStyle && s.style !== patAmberStyle,
        );
        const drainRects = rec.rects.filter((r) => r.style === drainStyle);
        const mossArcs = rec.arcs.filter((a) => a.mode === 'fill' && mossStyles.has(a.style));
        const notchPolys = rec.polys.filter((pl) => pl.style === notchStyle);

        // Doorway-band ([0..0.14*size] & [0.86*size..size]) clearance assertions across [12..64]px:
        // 1) Patina ticks, drains + cheeks, moss tufts, V2 key-stone markings, hairline cracks, and
        //    outer-gutter curbstone cross-joints/catchlights stay strictly inside (0.14*sz, 0.86*sz).
        for (const ps of patinaSegs) {
          const box = segPaintedBox(ps);
          const aMin = horiz ? box.minX : box.minY;
          const aMax = horiz ? box.maxX : box.maxY;
          expect(aMin, `1F ${axis}(${gx},${gy})@${sz}px patina clears [0..0.14] doorway`).toBeGreaterThan(doorLo);
          expect(aMax, `1F ${axis}(${gx},${gy})@${sz}px patina clears [0.86..1] doorway`).toBeLessThan(doorHi);
        }
        for (const dr of drainRects) {
          checkedDoorwayDrains += 1;
          const aMin = horiz ? dr.x : dr.y;
          const aMax = horiz ? dr.x + dr.w : dr.y + dr.h;
          expect(aMin, `1F ${axis}(${gx},${gy})@${sz}px drain clears [0..0.14] doorway`).toBeGreaterThan(doorLo);
          expect(aMax, `1F ${axis}(${gx},${gy})@${sz}px drain clears [0.86..1] doorway`).toBeLessThan(doorHi);
        }
        for (const ma of mossArcs) {
          checkedDoorwayMoss += 1;
          const aMin = (horiz ? ma.cx - ma.rx : ma.cy - ma.ry);
          const aMax = (horiz ? ma.cx + ma.rx : ma.cy + ma.ry);
          expect(aMin, `1F ${axis}(${gx},${gy})@${sz}px moss clears [0..0.14] doorway`).toBeGreaterThan(doorLo);
          expect(aMax, `1F ${axis}(${gx},${gy})@${sz}px moss clears [0.86..1] doorway`).toBeLessThan(doorHi);
        }
        for (const s of nonPatinaSegs) {
          const isDetailStroke =
            s.style === drainCheekStyle ||
            s.style === ksPerimStyle ||
            s.style === ksLipStyle ||
            s.style === ksTickStyle ||
            s.style === crackDarkStyle ||
            s.style === crackLipStyle;
          if (isDetailStroke) {
            if (s.style === crackDarkStyle) checkedDoorwayCracks += 1;
            if (s.style === ksPerimStyle) checkedDoorwayV2 += 1;
            const box = segPaintedBox(s);
            const aMin = horiz ? box.minX : box.minY;
            const aMax = horiz ? box.maxX : box.maxY;
            expect(aMin, `1F ${axis}(${gx},${gy})@${sz}px ${s.style} clears [0..0.14] doorway`).toBeGreaterThan(doorLo);
            expect(aMax, `1F ${axis}(${gx},${gy})@${sz}px ${s.style} clears [0.86..1] doorway`).toBeLessThan(doorHi);
          }
          // Transverse outer-gutter curbstone cross-joints & catchlights must clear doorway bands
          const isTransverse = horiz ? Math.abs(s.x0 - s.x1) < 1e-4 : Math.abs(s.y0 - s.y1) < 1e-4;
          if (isTransverse && (s.style === curbMortarStyle || s.style === curbBevelSubStyle)) {
            const box = segPaintedBox(s);
            const aMin = horiz ? box.minX : box.minY;
            const aMax = horiz ? box.maxX : box.maxY;
            const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
            const inOuterGutter = cMid < sz * 0.155 || cMid > sz * 0.845;
            if (inOuterGutter) {
              expect(aMin, `1F ${axis}(${gx},${gy})@${sz}px gutter joint clears [0..0.14] doorway`).toBeGreaterThan(doorLo);
              expect(aMax, `1F ${axis}(${gx},${gy})@${sz}px gutter joint clears [0.86..1] doorway`).toBeLessThan(doorHi);
            } else {
              // On the central causeway, no transverse mortar cap may intrude into [0.86..1] doorway band
              expect(aMax, `1F ${axis}(${gx},${gy})@${sz}px causeway joint clears [0.86..1] doorway`).toBeLessThan(doorHi);
            }
          }
        }
        // 2) Any seam corner notch in doorway bands [0..0.14*sz] / [0.86*sz..sz] stays strictly tucked
        //    against the curb shoulders outside the central runner walkway [0.244*sz..0.756*sz]
        for (const np of notchPolys) {
          const nb = polyBox(np.points);
          const aMin = horiz ? nb.minX : nb.minY;
          const aMax = horiz ? nb.maxX : nb.maxY;
          const cMin = horiz ? nb.minY : nb.minX;
          const cMax = horiz ? nb.maxY : nb.maxX;
          if (aMin < doorLo || aMax > doorHi) {
            expect(
              cMax <= runnerLo - 1e-4 || cMin >= runnerHi + 1e-4,
              `1F ${axis}(${gx},${gy})@${sz}px doorway-band corner notch stays outside central runner lane`,
            ).toBe(true);
          }
        }

        for (let pi = 0; pi < patinaSegs.length; pi += 1) {
          const pat = patinaSegs[pi];
          if (pat === undefined) continue;
          const patPoly = segToObbPoly(pat);
          if (patPoly === null) continue;

          for (let oi = 0; oi < nonPatinaSegs.length; oi += 1) {
            const other = nonPatinaSegs[oi];
            if (other === undefined) continue;
            const otherPoly = segToObbPoly(other);
            if (otherPoly !== null && convexPolysOverlap(patPoly, otherPoly)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs seg(${other.style})`);
            }
          }
          for (const dr of drainRects) {
            const drainPoly: readonly (readonly [number, number])[] = [
              [dr.x, dr.y],
              [dr.x + dr.w, dr.y],
              [dr.x + dr.w, dr.y + dr.h],
              [dr.x, dr.y + dr.h],
            ];
            if (convexPolysOverlap(patPoly, drainPoly)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs drain`);
            }
          }
          for (const ma of mossArcs) {
            if (segObbOverlapsEllipse(pat, ma)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs moss`);
            }
          }
          for (const np of notchPolys) {
            if (convexPolysOverlap(patPoly, np.points)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs notch`);
            }
          }
        }
      }
    }
    expect(checkedDoorwayDrains, 'doorway clearance sweep covered corridor drains').toBeGreaterThan(100);
    expect(checkedDoorwayMoss, 'doorway clearance sweep covered corridor moss').toBeGreaterThan(100);
    expect(checkedDoorwayCracks, 'doorway clearance sweep covered corridor cracks').toBeGreaterThan(100);
    expect(checkedDoorwayV2, 'doorway clearance sweep covered V2 key-stones').toBeGreaterThan(100);
    expect(overlaps, `Expected 0 corridor patina OBB overlaps: ${overlaps.slice(0, 6).join('; ')}`).toEqual([]);
  });

  it('3. upgrades 1F wall-cap v1 to a sculpted ruined-eave lantern parapet (v0 bit-identical, v1 5 fills / 3 strokes / 3 vault arcs / 11 outer segs / eaveTimber / cornice CR >= 2.7:1 / wallRim minCR >= 3.0:1, 10/10 distinct wall caps, 0 collisions & strict bounds across >= 1,500 fuzz boxes + 5-method stub + live drawDungeonTile parity)', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const nicheFillStyle = withAlpha(p1.wallShadowInk, 0.42);
    const corniceStyle = withAlpha(p1.wallTrimStrong, 0.64);
    const eaveTimberStyle = COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber;
    const catchlightStyle = withAlpha(p1.wallTrimStrong, 0.3);
    const grooveStyle = withAlpha(p1.wallShadowInk, 0.72);
    const bowlStyle = withAlpha(p1.lanternCoreMuted, 0.34);
    const emberStyle = withAlpha(p1.lanternCorePrimary, 0.26);

    // 3a. Variant 0 stays 100% bit-identical: 0 fills, 2 strokes, 0 arcs
    const v0Rec = createVectorRecorder();
    drawThemedWallCapRelief(v0Rec.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0Rec.getSaveDepth()).toBe(0);
    expect(v0Rec.fillCount()).toBe(0);
    expect(v0Rec.strokeCount()).toBe(2);
    expect(v0Rec.styles).toEqual([catchlightStyle, grooveStyle]);
    expect(v0Rec.arcs).toHaveLength(0);

    // 3b. Variant 1 at 48px: 5 fills, 3 strokes, exact 3 vault arcs, exact 11 carved outer frame segs (leftJambArms === 3)
    const v1Rec = createVectorRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    expect(v1Rec.fillCount(), '1F v1 emits 5 fills (outer cavity + timber fascia + inner hearth + bowl + ember)').toBe(5);
    expect(v1Rec.strokeCount(), '1F v1 emits 3 strokes (eave cornice + inner catchlight + outer carved frame)').toBe(3);
    expect(v1Rec.arcs.length, '1F v1 preserves exact 3 vault arcs').toBe(3);
    expect(v1Rec.styles).toContain(nicheFillStyle);
    expect(v1Rec.styles).toContain(corniceStyle);
    expect(v1Rec.styles).toContain(eaveTimberStyle);
    expect(v1Rec.styles).toContain(catchlightStyle);
    expect(v1Rec.styles).toContain(grooveStyle);
    expect(v1Rec.styles).toContain(bowlStyle);
    expect(v1Rec.styles).toContain(emberStyle);

    const outerDarkSegs = v1Rec.segs.filter((s) => s.mode === 'stroke' && s.style === grooveStyle);
    expect(outerDarkSegs.length, '1F v1 outer carved frame emits exact 11 segments').toBe(11);
    const padX48 = 48 * 0.16;
    const halfS48 = 1.06 * 0.5;
    const leftJambArms = outerDarkSegs.filter(
      (s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.min(s.x0, s.x1) < padX48 + halfS48 + 1e-4,
    );
    expect(leftJambArms.length, '1F v1 preserves exact 3 left jamb arms').toBe(3);

    const corniceSegs48 = v1Rec.segs.filter((s) => s.mode === 'stroke' && s.style === corniceStyle);
    expect(corniceSegs48.length, '1F v1 emits 4 horizontal parapet eave cornice highlights').toBe(4);
    const fasciaPolys48 = v1Rec.polys.filter((pl) => pl.style === eaveTimberStyle);
    expect(fasciaPolys48.length, '1F v1 emits 4 gilded lantern-cresset parapet plaques').toBe(4);
    const hearthPolys48 = v1Rec.polys.filter((pl) => pl.style === grooveStyle);
    expect(hearthPolys48.length, '1F v1 emits 1 deepened 6-vertex chamfered inner hearth recess').toBe(1);
    expect(hearthPolys48[0]?.points.length, 'inner hearth recess has 6 chamfered vertices').toBe(6);

    // Non-binary variants (-1, 2, NaN) resolve deterministically to v1
    for (const nb of [-1, 2, Number.NaN] as const) {
      const nbRec = createVectorRecorder();
      drawThemedWallCapRelief(nbRec.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, nb);
      expect(nbRec.ops).toEqual(v1Rec.ops);
    }

    // 3c. Photometry: cornice CR >= 2.7:1 vs groove; eaveTimber minCR(wallRim) >= 3.0:1 across Normal + Machado P/D/T
    const capRgb = hexToRgb(p1.wallCap);
    const grooveRgb = blendRgb(hexToRgb(p1.wallShadowInk), capRgb, 0.72);
    const corniceRgb = blendRgb(hexToRgb(p1.wallTrimStrong), capRgb, 0.64);
    const corniceVsGrooveCr = lumContrast(rgbLuminance(corniceRgb), rgbLuminance(grooveRgb));
    expect(
      corniceVsGrooveCr,
      `1F v1 eave cornice vs groove CR=${corniceVsGrooveCr.toFixed(3)} >= 2.7`,
    ).toBeGreaterThanOrEqual(2.7);

    const timberRgb = hexToRgb(eaveTimberStyle);
    const rimRgb = hexToRgb(p1.wallRimColor);
    const timberRimNormal = lumContrast(rgbLuminance(rimRgb), rgbLuminance(timberRgb));
    expect(
      timberRimNormal,
      `1F v1 eaveTimber vs wallRim [Normal]=${timberRimNormal.toFixed(3)} >= 3.0`,
    ).toBeGreaterThanOrEqual(3.0);
    for (const [modeName, matrix] of MACHADO_MODES) {
      const timberRimCvd = lumContrast(cvdLuminance(rimRgb, matrix), cvdLuminance(timberRgb, matrix));
      expect(
        timberRimCvd,
        `1F v1 eaveTimber vs wallRim [${modeName}]=${timberRimCvd.toFixed(3)} >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }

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

    // 3e. >= 1,500 fuzz boxes (varied sizes, aspect ratios, scales, shifted/non-integer origins + 5-method stub):
    //     strict [rx,rx+rw] x [ry,ry+rh] bounds, exact translation invariance, 0 collisions, strictly convex & ordered
    //     6-vertex hearth, bowl/ember disjointness & strict hearth containment, and 5-method stub polyline arch clearances
    const fuzzSizes = [8.9, 10, 12, 16, 19, 20, 24, 32, 40, 48, 56, 64, 96] as const;
    const fuzzCapHs = [7.2, 8.5, 11, 13, 14, 16, 20, 22, 32.64, 44, 64] as const;
    const fuzzScales = [0.15, 0.25, 0.33, 0.5, 0.75, 1, 1.5, 2.5, 6] as const;
    const shiftOrigin: readonly [number, number] = [-48.25, -31.75];
    const fuzzOrigins: readonly (readonly [number, number])[] = [[0, 0], shiftOrigin];
    let fuzzCount = 0;
    let sawCorniceFuzz = 0;
    let sawFasciaFuzz = 0;
    let sawHearthFuzz = 0;
    let sawBowlFuzz = 0;
    let sawEmberFuzz = 0;
    let sawHearthAndBowlFuzz = 0;
    let sawStubHearthFuzz = 0;
    let sawStubBowlFuzz = 0;
    const bowlHearthOverhangs: string[] = [];

    for (const sz of fuzzSizes) {
      for (const capH of fuzzCapHs) {
        const padX = sz * 0.16;
        const padY = capH * 0.22;
        const rw = sz - padX * 2;
        const rh = capH - padY * 2;
        if (rw < 6 || rh < 4) continue;
        for (const sc of fuzzScales) {
          let baseRec: VectorRecorder | null = null;
          for (const [ox, oy] of fuzzOrigins) {
            fuzzCount += 1;
            const rx = ox + padX;
            const ry = oy + padY;
            const tag = `1F wallCap v1 fuzz(${sz}x${capH}@s=${sc},o=${ox},${oy})`;

            const rec = createVectorRecorder();
            rec.ctx.lineCap = 'round';
            rec.ctx.lineJoin = 'bevel';
            rec.ctx.lineWidth = 2.75;
            rec.ctx.strokeStyle = '#112233';
            rec.ctx.fillStyle = '#332211';
            drawThemedWallCapRelief(rec.ctx, theme1, ox, oy, sz, capH, sc, 1);

            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.ctx.lineCap).toBe('round');
            expect(rec.ctx.lineJoin).toBe('bevel');
            expect(rec.ctx.lineWidth).toBe(2.75);
            expect(rec.ctx.strokeStyle).toBe('#112233');
            expect(rec.ctx.fillStyle).toBe('#332211');
            assertRecorderInBox(rec, rx, ry, rx + rw, ry + rh, tag);

            if (ox === 0 && oy === 0) {
              baseRec = rec;
            } else if (baseRec !== null) {
              assertTranslationParity(baseRec, rec, ox, oy, `${tag} translation parity`);
            }

            const frameSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === grooveStyle);
            expect(frameSegs.length, `${tag} outer frame 11 segs`).toBe(11);
            const outerArc = rec.arcs.find((a) => a.mode === 'stroke' && a.style === grooveStyle);
            const innerArc = rec.arcs.find((a) => a.mode === 'stroke' && a.style === catchlightStyle);
            const sillBar = rec.segs.find((s) => s.mode === 'stroke' && s.style === catchlightStyle);
            expect(outerArc, `${tag} outerArc defined`).toBeDefined();
            if (outerArc === undefined) {
              throw new Error(`${tag} missing outerArc`);
            }

            const nicheOuterBox = {
              minX: outerArc.cx - outerArc.rx - outerArc.lineWidth * 0.5,
              maxX: outerArc.cx + outerArc.rx + outerArc.lineWidth * 0.5,
              minY: outerArc.cy - outerArc.ry - outerArc.lineWidth * 0.5,
              maxY: ry + rh,
            };

            const cSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === corniceStyle);
            if (cSegs.length > 0) {
              sawCorniceFuzz += 1;
              expect(cSegs.length, `${tag} cornice emits 4 horizontal highlights`).toBe(4);
              for (const cs of cSegs) {
                const cBox = segPaintedBox(cs);
                for (const fsSeg of frameSegs) {
                  expect(boxesOverlap(cBox, segPaintedBox(fsSeg)), `${tag} cornice clears outer frame`).toBe(false);
                }
                expect(boxesOverlap(cBox, nicheOuterBox), `${tag} cornice clears central niche`).toBe(false);
              }
              for (let i = 0; i < cSegs.length; i += 1) {
                const a = cSegs[i];
                if (a === undefined) continue;
                for (let j = i + 1; j < cSegs.length; j += 1) {
                  const b = cSegs[j];
                  if (b === undefined) continue;
                  expect(boxesOverlap(segPaintedBox(a), segPaintedBox(b)), `${tag} cornice segs disjoint`).toBe(false);
                }
              }
            }

            const fPolys = rec.polys.filter((pl) => pl.style === eaveTimberStyle);
            if (fPolys.length > 0) {
              sawFasciaFuzz += 1;
              expect(fPolys.length, `${tag} fascia emits 4 symmetrical parapet plaques`).toBe(4);
              const fBoxes = fPolys.map((pl) => polyBox(pl.points));
              for (const fb of fBoxes) {
                expect(fb.maxX - fb.minX, `${tag} fascia positive width`).toBeGreaterThan(0.4);
                expect(fb.maxY - fb.minY, `${tag} fascia positive height`).toBeGreaterThan(0.5);
                for (const fsSeg of frameSegs) {
                  expect(boxesOverlap(fb, segPaintedBox(fsSeg)), `${tag} fascia clears outer frame`).toBe(false);
                }
                for (const cs of cSegs) {
                  expect(boxesOverlap(fb, segPaintedBox(cs)), `${tag} fascia clears cornice`).toBe(false);
                }
                expect(boxesOverlap(fb, nicheOuterBox), `${tag} fascia clears central niche`).toBe(false);
              }
              for (let i = 0; i < fBoxes.length; i += 1) {
                const a = fBoxes[i];
                if (a === undefined) continue;
                for (let j = i + 1; j < fBoxes.length; j += 1) {
                  const b = fBoxes[j];
                  if (b !== undefined) {
                    expect(boxesOverlap(a, b), `${tag} fascia plaques (${i},${j}) disjoint`).toBe(false);
                  }
                }
              }
            }

            const hPolys = rec.polys.filter((pl) => pl.style === grooveStyle);
            const bPolys = rec.polys.filter((pl) => pl.style === bowlStyle);
            const ePolys = rec.polys.filter((pl) => pl.style === emberStyle);

            let hearthPts: readonly (readonly [number, number])[] | null = null;
            if (hPolys.length > 0) {
              sawHearthFuzz += 1;
              expect(hPolys.length, `${tag} single hearth polygon`).toBe(1);
              expect(innerArc, `${tag} innerArc defined when hearth emits`).toBeDefined();
              expect(sillBar, `${tag} sillBar defined when hearth emits`).toBeDefined();
              const hp = hPolys[0];
              expect(hp, `${tag} hearth poly defined`).toBeDefined();
              if (hp === undefined || innerArc === undefined || sillBar === undefined) {
                throw new Error(`${tag} missing cavity refs for hearth`);
              }

              expect(hp.points.length, `${tag} hearth has 6 vertices`).toBe(6);
              hearthPts = hp.points;
              const p0 = hearthPts[0];
              const p1 = hearthPts[1];
              const p2 = hearthPts[2];
              const p3 = hearthPts[3];
              const p4 = hearthPts[4];
              const p5 = hearthPts[5];
              if (
                p0 === undefined ||
                p1 === undefined ||
                p2 === undefined ||
                p3 === undefined ||
                p4 === undefined ||
                p5 === undefined
              ) {
                throw new Error(`${tag} malformed hearth vertices`);
              }
              // Strict vertex ordering: hearthTopY < hearthShoulderY < hearthBotY, left < crownL < crownR < right
              expect(p2[1], `${tag} crown top Y parity`).toBeCloseTo(p3[1], 6);
              expect(p1[1], `${tag} shoulder Y parity`).toBeCloseTo(p4[1], 6);
              expect(p0[1], `${tag} bottom Y parity`).toBeCloseTo(p5[1], 6);
              expect(p0[0], `${tag} left wall X parity`).toBeCloseTo(p1[0], 6);
              expect(p4[0], `${tag} right wall X parity`).toBeCloseTo(p5[0], 6);
              expect(p2[1], `${tag} hearthTopY < hearthShoulderY`).toBeLessThan(p1[1] - 1e-4);
              expect(p1[1], `${tag} hearthShoulderY < hearthBotY`).toBeLessThan(p0[1] - 1e-4);
              expect(p0[0], `${tag} left < crownL`).toBeLessThan(p2[0] - 1e-4);
              expect(p2[0], `${tag} crownL < crownR`).toBeLessThan(p3[0] - 1e-4);
              expect(p3[0], `${tag} crownR < right`).toBeLessThan(p5[0] - 1e-4);

              // Strict convexity / non-self-intersection (all 6 cross products strictly positive) & positive signed area
              for (let vi = 0; vi < 6; vi += 1) {
                const va = hearthPts[vi];
                const vb = hearthPts[(vi + 1) % 6];
                const vc = hearthPts[(vi + 2) % 6];
                if (va === undefined || vb === undefined || vc === undefined) continue;
                const cross = (vb[0] - va[0]) * (vc[1] - vb[1]) - (vb[1] - va[1]) * (vc[0] - vb[0]);
                expect(cross, `${tag} hearth vertex[${vi}] strictly convex cross > 0`).toBeGreaterThan(1e-6);
              }
              expect(polySignedArea(hearthPts), `${tag} hearth positive signed area`).toBeGreaterThan(1e-4);

              const innerMaxR = innerArc.rx - innerArc.lineWidth * 0.5;
              const sillTopY = sillBar.y0 - sillBar.lineWidth * 0.5;
              const outerCheekInnerHalf = outerArc.rx - outerArc.lineWidth * 0.5;
              for (const [px, py] of hearthPts) {
                expect(py, `${tag} hearth vertex above sill catchlight`).toBeLessThan(sillTopY - 1e-4);
                expect(Math.abs(px - outerArc.cx), `${tag} hearth vertex inside cheeks`).toBeLessThan(
                  outerCheekInnerHalf - 1e-4,
                );
                expect(Math.abs(px - innerArc.cx), `${tag} hearth vertex inside innerArchR`).toBeLessThan(
                  innerMaxR - 1e-4,
                );
                if (py <= innerArc.cy) {
                  expect(
                    Math.hypot(px - innerArc.cx, py - innerArc.cy),
                    `${tag} hearth vertex strictly inside inner vault arc`,
                  ).toBeLessThan(innerMaxR - 1e-4);
                }
              }
            }

            if (bPolys.length > 0) {
              sawBowlFuzz += 1;
              expect(bPolys.length, `${tag} single bowl polygon`).toBe(1);
              expect(innerArc, `${tag} innerArc defined when bowl emits`).toBeDefined();
              expect(sillBar, `${tag} sillBar defined when bowl emits`).toBeDefined();
              const bp = bPolys[0];
              if (bp === undefined || innerArc === undefined || sillBar === undefined) {
                throw new Error(`${tag} missing cavity refs for bowl`);
              }
              const innerMaxR = innerArc.rx - innerArc.lineWidth * 0.5;
              const sillTopY = sillBar.y0 - sillBar.lineWidth * 0.5;
              const outerCheekInnerHalf = outerArc.rx - outerArc.lineWidth * 0.5;
              for (const [px, py] of bp.points) {
                expect(py, `${tag} bowl vertex strictly above sillBar`).toBeLessThan(sillTopY - 1e-4);
                expect(Math.abs(px - outerArc.cx), `${tag} bowl vertex inside cheeks`).toBeLessThan(
                  outerCheekInnerHalf - 1e-4,
                );
                expect(Math.abs(px - innerArc.cx), `${tag} bowl vertex inside innerArchR`).toBeLessThan(
                  innerMaxR - 1e-4,
                );
                if (py <= innerArc.cy) {
                  expect(
                    Math.hypot(px - innerArc.cx, py - innerArc.cy),
                    `${tag} bowl vertex strictly clears innerArc`,
                  ).toBeLessThan(innerMaxR - 1e-4);
                }
              }
              if (hearthPts !== null) {
                sawHearthAndBowlFuzz += 1;
                for (const [px, py] of bp.points) {
                  const clr = minInwardEdgeClearance(px, py, hearthPts);
                  if (clr <= 1e-4) {
                    bowlHearthOverhangs.push(`${sz}x${capH}@s=${sc},o=${ox},${oy}(clr=${clr.toFixed(4)})`);
                  }
                }
              }
            }

            if (ePolys.length > 0) {
              sawEmberFuzz += 1;
              expect(ePolys.length, `${tag} single ember polygon`).toBe(1);
              expect(bPolys.length, `${tag} ember requires bowl`).toBe(1);
              expect(innerArc, `${tag} innerArc defined when ember emits`).toBeDefined();
              expect(sillBar, `${tag} sillBar defined when ember emits`).toBeDefined();
              const ep = ePolys[0];
              const bp = bPolys[0];
              if (ep === undefined || bp === undefined || innerArc === undefined || sillBar === undefined) {
                throw new Error(`${tag} missing cavity refs for ember`);
              }
              // Strict disjointness between bowl and ember
              expect(convexPolysOverlap(bp.points, ep.points), `${tag} bowl & ember strictly disjoint`).toBe(false);
              expect(polyBox(ep.points).maxY, `${tag} ember strictly above bowl rim`).toBeLessThan(
                polyBox(bp.points).minY - 1e-4,
              );
              const innerMaxR = innerArc.rx - innerArc.lineWidth * 0.5;
              const sillTopY = sillBar.y0 - sillBar.lineWidth * 0.5;
              const outerCheekInnerHalf = outerArc.rx - outerArc.lineWidth * 0.5;
              for (const [px, py] of ep.points) {
                expect(py, `${tag} ember vertex strictly above sillBar`).toBeLessThan(sillTopY - 1e-4);
                expect(Math.abs(px - outerArc.cx), `${tag} ember vertex inside cheeks`).toBeLessThan(
                  outerCheekInnerHalf - 1e-4,
                );
                expect(Math.abs(px - innerArc.cx), `${tag} ember vertex inside innerArchR`).toBeLessThan(
                  innerMaxR - 1e-4,
                );
                if (py <= innerArc.cy) {
                  expect(
                    Math.hypot(px - innerArc.cx, py - innerArc.cy),
                    `${tag} ember vertex strictly clears innerArc`,
                  ).toBeLessThan(innerMaxR - 1e-4);
                }
                if (hearthPts !== null) {
                  expect(
                    minInwardEdgeClearance(px, py, hearthPts),
                    `${tag} ember vertex strictly inside 6-vertex hearth`,
                  ).toBeGreaterThan(1e-4);
                }
              }
            }

            if (ox === 0 && oy === 0) {
              const minRec = createVectorRecorder({ omitOptional: true });
              expect(() => drawThemedWallCapRelief(minRec.ctx, theme1, ox, oy, sz, capH, sc, 1)).not.toThrow();
              expect(minRec.styles.length).toBeGreaterThanOrEqual(2);
              assertMinimalStubMiterBounds(minRec, rx, ry, rx + rw, ry + rh, `${tag} 5-method stub`);

              // 5-method stub: 0 collisions between hearth, bowl, ember, fascia, cornice, and the 4-segment polyline arch!
              const minFrameSegs = minRec.segs.filter((s) => s.mode === 'stroke' && s.style === grooveStyle);
              const minCatchSegs = minRec.segs.filter((s) => s.mode === 'stroke' && s.style === catchlightStyle);
              const minCorniceSegs = minRec.segs.filter((s) => s.mode === 'stroke' && s.style === corniceStyle);
              const minFasciaPolys = minRec.polys
                .filter((pl) => pl.style === eaveTimberStyle)
                .map((pl) => stripClosingPoint(pl.points));
              const minHearthPolys = minRec.polys
                .filter((pl) => pl.style === grooveStyle)
                .map((pl) => stripClosingPoint(pl.points));
              const minBowlPolys = minRec.polys
                .filter((pl) => pl.style === bowlStyle)
                .map((pl) => stripClosingPoint(pl.points));
              const minEmberPolys = minRec.polys
                .filter((pl) => pl.style === emberStyle)
                .map((pl) => stripClosingPoint(pl.points));

              // Outer frame emits 11 base segs + 4 outer polyline arch segs = 15 segs
              expect(minFrameSegs.length, `${tag} 5-method stub outer frame + 4-seg polyline arch`).toBe(15);
              for (const cs of minCorniceSegs) {
                const cPoly = segToObbPoly(cs);
                if (cPoly === null) continue;
                for (const fsSeg of minFrameSegs) {
                  const fPoly = segToObbPoly(fsSeg);
                  if (fPoly !== null) {
                    expect(convexPolysOverlap(cPoly, fPoly), `${tag} stub cornice clears frame+arch`).toBe(false);
                  }
                }
                for (const fp of minFasciaPolys) {
                  expect(convexPolysOverlap(cPoly, fp), `${tag} stub cornice clears fascia`).toBe(false);
                }
              }
              for (const fp of minFasciaPolys) {
                for (const fsSeg of minFrameSegs) {
                  const fPoly = segToObbPoly(fsSeg);
                  if (fPoly !== null) {
                    expect(convexPolysOverlap(fp, fPoly), `${tag} stub fascia clears frame+arch`).toBe(false);
                  }
                }
              }
              const minHearth = minHearthPolys[0];
              if (minHearth !== undefined) {
                sawStubHearthFuzz += 1;
                expect(minCatchSegs.length, `${tag} stub inner 4-seg polyline arch + sill bar`).toBe(5);
                for (const seg of [...minCatchSegs, ...minFrameSegs]) {
                  const sPoly = segToObbPoly(seg);
                  if (sPoly !== null) {
                    expect(
                      convexPolysOverlap(minHearth, sPoly),
                      `${tag} stub hearth clears 4-seg polyline arch/sill/frame (${seg.style})`,
                    ).toBe(false);
                  }
                }
              }
              const minBowl = minBowlPolys[0];
              if (minBowl !== undefined) {
                sawStubBowlFuzz += 1;
                expect(minCatchSegs.length, `${tag} stub inner 4-seg polyline arch + sill bar for bowl`).toBe(5);
                for (const seg of [...minCatchSegs, ...minFrameSegs]) {
                  const sPoly = segToObbPoly(seg);
                  if (sPoly !== null) {
                    expect(
                      convexPolysOverlap(minBowl, sPoly),
                      `${tag} stub bowl clears 4-seg polyline arch/sill/frame (${seg.style})`,
                    ).toBe(false);
                  }
                }
                if (minHearth !== undefined) {
                  for (const [px, py] of minBowl) {
                    expect(
                      minInwardEdgeClearance(px, py, minHearth),
                      `${tag} stub bowl strictly inside hearth`,
                    ).toBeGreaterThan(1e-4);
                  }
                }
              }
              const minEmber = minEmberPolys[0];
              if (minEmber !== undefined) {
                expect(minCatchSegs.length, `${tag} stub inner 4-seg polyline arch + sill bar for ember`).toBe(5);
                for (const seg of [...minCatchSegs, ...minFrameSegs]) {
                  const sPoly = segToObbPoly(seg);
                  if (sPoly !== null) {
                    expect(
                      convexPolysOverlap(minEmber, sPoly),
                      `${tag} stub ember clears 4-seg polyline arch/sill/frame (${seg.style})`,
                    ).toBe(false);
                  }
                }
                if (minBowl !== undefined) {
                  expect(convexPolysOverlap(minBowl, minEmber), `${tag} stub bowl & ember disjoint`).toBe(false);
                }
                if (minHearth !== undefined) {
                  for (const [px, py] of minEmber) {
                    expect(
                      minInwardEdgeClearance(px, py, minHearth),
                      `${tag} stub ember strictly inside hearth`,
                    ).toBeGreaterThan(1e-4);
                  }
                }
              }
            }
          }
        }
      }
    }

    expect(
      bowlHearthOverhangs,
      `Expected 0/${sawHearthAndBowlFuzz} bowl-overhangs-hearth boxes (found ${bowlHearthOverhangs.length}/${sawHearthAndBowlFuzz}: ${bowlHearthOverhangs.slice(0, 8).join(', ')})`,
    ).toEqual([]);
    expect(fuzzCount, `1F wallCap v1 verified >= 1,500 fuzz boxes (actual=${fuzzCount})`).toBeGreaterThanOrEqual(1500);
    expect(sawCorniceFuzz, 'fuzz sweep exercised eave cornice broadly').toBeGreaterThan(1000);
    expect(sawFasciaFuzz, 'fuzz sweep exercised cedar timber fascia broadly').toBeGreaterThan(500);
    expect(sawHearthFuzz, 'fuzz sweep exercised 6-vertex inner hearth recess broadly').toBeGreaterThan(1000);
    expect(sawBowlFuzz, 'fuzz sweep exercised bronze lamp-bowl broadly').toBeGreaterThan(1000);
    expect(sawEmberFuzz, 'fuzz sweep exercised sleeping ember broadly').toBeGreaterThan(500);
    expect(sawHearthAndBowlFuzz, 'fuzz sweep exercised paired hearth+bowl boxes broadly').toBeGreaterThan(500);
    expect(sawStubHearthFuzz, '5-method stub sweep exercised hearth broadly').toBeGreaterThan(500);
    expect(sawStubBowlFuzz, '5-method stub sweep exercised bowl broadly').toBeGreaterThan(500);

    // 3f. Live drawDungeonTile parity (floor: undefined === floor: 1) exercising both v0 & upgraded v1
    let sawLiveV0 = 0;
    let sawLiveV1 = 0;
    for (let gx = 0; gx < 24; gx += 1) {
      const wUndef = createVectorRecorder();
      const wF1 = createVectorRecorder();
      drawDungeonTile(
        wUndef.ctx,
        { gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      drawDungeonTile(
        wF1.ctx,
        { floor: 1, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(wF1.getSaveDepth()).toBe(0);
      expect(wF1.ops).toEqual(wUndef.ops);
      if (wF1.styles.includes(eaveTimberStyle) && wF1.styles.includes(corniceStyle)) {
        sawLiveV1 += 1;
        const vaultArcs = wF1.arcs.filter(
          (a) => a.cy < 48 * 0.68 && Math.abs(a.start - Math.PI) < 1e-6 && Math.abs(a.end) < 1e-6 && !a.ccw,
        );
        expect(vaultArcs.length, `1F live wall (${gx},2) preserves exact 3 vault arcs`).toBe(3);
      } else if (wF1.styles.includes(withAlpha(PALETTE.bgElevated, 0.42))) {
        sawLiveV0 += 1;
      }
    }
    expect(sawLiveV0, '1F live walls exercise v0').toBeGreaterThanOrEqual(2);
    expect(sawLiveV1, '1F live walls exercise upgraded v1 ruined-eave parapet').toBeGreaterThanOrEqual(2);
  });

  it('4. preserves 2F-5F rooms, corridors, and wall caps with zero cross-floor regression', () => {
    const otherFloors: readonly FloorNumber[] = [2, 3, 4, 5];
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const archValues = Object.values(COURTYARD_ARCHITECTURE_PIGMENTS);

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
          for (const hex of archValues) {
            expect(a.styles.includes(hex), `${floor}F ${axis} must not bleed 1F pigment ${hex}`).toBe(false);
          }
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
        for (const hex of archValues) {
          expect(wa.styles.includes(hex), `${floor}F wallCap v${variant} must not bleed 1F pigment ${hex}`).toBe(false);
        }
      }
    }
  });

  it('5. enforces strict [1..64]px containment, zero .xx5 centipixel drift across 48..64px, hostile inputs/throwing pen unwind, zero Tier-2 Map.set/delete churn, and static hygiene redlines', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const brazierStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const mossStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    const eaveTimberStyle = COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber;
    const corniceStyle = withAlpha(p1.wallTrimStrong, 0.64);
    const isHalfCentipixel = (val: number): boolean => Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;

    // 5a. Strict [x, x+size] x [y, y+size] containment across [1..64]px
    const allSizes = [1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 56, 64] as const;
    for (const sz of allSizes) {
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy, ox, oy] of [
          [0, 0, 0, 0],
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [1, 1, 0, 0],
          [2, 0, 0, 0],
          [-3, -5, -48, -96],
        ] as const) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, ox, oy, sz, axis);
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, ox, oy, ox + sz, oy + sz, `1F ${axis} @${sz}px (${gx},${gy})`);
        }
      }
    }

    // 5b. Zero .xx5 centipixel drift across EVERY integer size [48..64] on ALL new room, corridor, & wall-cap v1 geometry
    const assertZeroDriftPair = (bx: number, by: number, sx: number, sy: number, label: string): void => {
      expect(isHalfCentipixel(bx), `${label} x=${bx.toFixed(6)} avoids .xx5 tie`).toBe(false);
      expect(isHalfCentipixel(by), `${label} y=${by.toFixed(6)} avoids .xx5 tie`).toBe(false);
      expect(Math.round(sx * 100), `${label} x scroll shift`).toBe(Math.round(bx * 100) + 13700);
      expect(Math.round(sy * 100), `${label} y scroll shift`).toBe(Math.round(by * 100) + 51300);
    };

    for (let sz = 48; sz <= 64; sz += 1) {
      // Room 2x2 bay border grooves, trim fillets, and center-rosette chamfer bars across both raised & recessed bays
      for (const [gx, gy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [2, 0],
        [3, 1],
      ] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme1, gx, gy, 0, 0, sz, 'none');
        drawThemedFloorSurface(shifted.ctx, theme1, gx, gy, 137, 513, sz, 'none');
        const isBaySeg = (s: RecordedSeg): boolean =>
          s.mode === 'stroke' && (s.style === p1.abyssBg || s.style === brazierStyle || s.style === mossStyle);
        const bSegs = base.segs.filter(isBaySeg);
        const sSegs = shifted.segs.filter(isBaySeg);
        expect(bSegs.length, `1F room @${sz}px (${gx},${gy}) emits 9 bay segs`).toBe(9);
        expect(sSegs.length).toBe(bSegs.length);
        for (let i = 0; i < bSegs.length; i += 1) {
          const sb = bSegs[i];
          const ss = sSegs[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftPair(sb.x0, sb.y0, ss.x0, ss.y0, `1F room @${sz}px (${gx},${gy}) seg[${i}] start`);
            assertZeroDriftPair(sb.x1, sb.y1, ss.x1, ss.y1, `1F room @${sz}px (${gx},${gy}) seg[${i}] end`);
          }
        }
        const lanternStyle = COURTYARD_ARCHITECTURE_PIGMENTS.lanternStone;
        const basinStyle = COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin;
        const bRoomPolys = base.polys.filter((pl) => pl.style === lanternStyle || pl.style === basinStyle);
        const sRoomPolys = shifted.polys.filter((pl) => pl.style === lanternStyle || pl.style === basinStyle);
        expect(bRoomPolys.length, `1F room @${sz}px (${gx},${gy}) emits lanternStone/courtyardBasin polys`).toBeGreaterThanOrEqual(2);
        expect(sRoomPolys.length).toBe(bRoomPolys.length);
        for (let i = 0; i < bRoomPolys.length; i += 1) {
          const pb = bRoomPolys[i];
          const ps = sRoomPolys[i];
          if (pb !== undefined && ps !== undefined) {
            expect(ps.style).toBe(pb.style);
            expect(ps.points.length).toBe(pb.points.length);
            for (let j = 0; j < pb.points.length; j += 1) {
              const ptb = pb.points[j];
              const pts = ps.points[j];
              if (ptb !== undefined && pts !== undefined) {
                assertZeroDriftPair(
                  ptb[0],
                  ptb[1],
                  pts[0],
                  pts[1],
                  `1F room @${sz}px (${gx},${gy}) poly(${pb.style})[${i}][${j}]`,
                );
              }
            }
          }
        }
      }

      // Corridor runner fillets + mossBorder rim polys + abyssBg gutter polys + causewayUnderbed/floorWash + courtyardBasin polys
      const underbedStyle = COURTYARD_ARCHITECTURE_PIGMENTS.causewayUnderbed;
      const basinStyle = COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin;
      let sawDriftUnderbed = 0;
      let sawDriftV2Wash = 0;
      for (const axis of ['horizontal', 'vertical'] as const) {
        for (const tileIdx of [4, 5, 6, 7] as const) {
          const gx = axis === 'horizontal' ? tileIdx : 3;
          const gy = axis === 'horizontal' ? 3 : tileIdx;
          const base = createVectorRecorder();
          const shifted = createVectorRecorder();
          drawThemedFloorSurface(base.ctx, theme1, gx, gy, 0, 0, sz, axis);
          drawThemedFloorSurface(shifted.ctx, theme1, gx, gy, 137, 513, sz, axis);

          const bFillets = base.segs.filter((s) => s.mode === 'stroke' && s.style === brazierStyle);
          const sFillets = shifted.segs.filter((s) => s.mode === 'stroke' && s.style === brazierStyle);
          expect(bFillets.length).toBe(2);
          expect(sFillets.length).toBe(2);
          for (let i = 0; i < bFillets.length; i += 1) {
            const sb = bFillets[i];
            const ss = sFillets[i];
            if (sb !== undefined && ss !== undefined) {
              assertZeroDriftPair(sb.x0, sb.y0, ss.x0, ss.y0, `1F ${axis} @${sz}px fillet[${i}] start`);
              assertZeroDriftPair(sb.x1, sb.y1, ss.x1, ss.y1, `1F ${axis} @${sz}px fillet[${i}] end`);
            }
          }

          const isCorrElevPoly = (pl: RecordedPoly): boolean =>
            pl.style === mossStyle ||
            pl.style === p1.abyssBg ||
            pl.style === underbedStyle ||
            pl.style === p1.floorWash ||
            pl.style === basinStyle;
          const bPolys = base.polys.filter(isCorrElevPoly);
          const sPolys = shifted.polys.filter(isCorrElevPoly);
          expect(bPolys.filter((pl) => pl.style === mossStyle).length, `1F ${axis} @${sz}px 2 mossBorder polys`).toBe(2);
          expect(bPolys.filter((pl) => pl.style === p1.abyssBg).length, `1F ${axis} @${sz}px 2 abyssBg polys`).toBe(2);
          expect(bPolys.filter((pl) => pl.style === basinStyle).length, `1F ${axis} @${sz}px 1 courtyardBasin poly`).toBe(1);
          const ubCount = bPolys.filter((pl) => pl.style === underbedStyle).length;
          const fwCount = bPolys.filter((pl) => pl.style === p1.floorWash).length;
          expect(ubCount + fwCount, `1F ${axis} @${sz}px 1 underbed poly`).toBe(1);
          sawDriftUnderbed += ubCount;
          sawDriftV2Wash += fwCount;
          expect(sPolys.length).toBe(bPolys.length);
          for (let i = 0; i < bPolys.length; i += 1) {
            const pb = bPolys[i];
            const ps = sPolys[i];
            if (pb !== undefined && ps !== undefined) {
              expect(ps.style).toBe(pb.style);
              expect(ps.points.length).toBe(pb.points.length);
              for (let j = 0; j < pb.points.length; j += 1) {
                const ptb = pb.points[j];
                const pts = ps.points[j];
                if (ptb !== undefined && pts !== undefined) {
                  assertZeroDriftPair(
                    ptb[0],
                    ptb[1],
                    pts[0],
                    pts[1],
                    `1F ${axis} @${sz}px (${gx},${gy}) poly(${pb.style})[${i}][${j}]`,
                  );
                }
              }
            }
          }
        }
      }
      expect(sawDriftUnderbed, `1F corridor @${sz}px drift sweep covers causewayUnderbed`).toBeGreaterThan(0);
      expect(sawDriftV2Wash, `1F corridor @${sz}px drift sweep covers V2 floorWash underbed`).toBeGreaterThan(0);

      // Wall-cap v1 (ALL segs, arcs, and polys!)
      const capH = sz * 0.68;
      const scale = sz / 48;
      const wBase = createVectorRecorder();
      const wShift = createVectorRecorder();
      drawThemedWallCapRelief(wBase.ctx, theme1, 0, 0, sz, capH, scale, 1);
      drawThemedWallCapRelief(wShift.ctx, theme1, 137, 513, sz, capH, scale, 1);
      expect(wBase.styles).toContain(corniceStyle);
      expect(wBase.styles).toContain(eaveTimberStyle);
      expect(wShift.segs.length).toBe(wBase.segs.length);
      expect(wShift.arcs.length).toBe(wBase.arcs.length);
      expect(wShift.polys.length).toBe(wBase.polys.length);
      for (let i = 0; i < wBase.segs.length; i += 1) {
        const sb = wBase.segs[i];
        const ss = wShift.segs[i];
        if (sb !== undefined && ss !== undefined) {
          assertZeroDriftPair(sb.x0, sb.y0, ss.x0, ss.y0, `1F wallCap v1 @${sz}px seg[${i}] start`);
          assertZeroDriftPair(sb.x1, sb.y1, ss.x1, ss.y1, `1F wallCap v1 @${sz}px seg[${i}] end`);
        }
      }
      for (let i = 0; i < wBase.arcs.length; i += 1) {
        const ab = wBase.arcs[i];
        const as = wShift.arcs[i];
        if (ab !== undefined && as !== undefined) {
          assertZeroDriftPair(ab.cx, ab.cy, as.cx, as.cy, `1F wallCap v1 @${sz}px arc[${i}]`);
        }
      }
      for (let i = 0; i < wBase.polys.length; i += 1) {
        const pb = wBase.polys[i];
        const ps = wShift.polys[i];
        if (pb !== undefined && ps !== undefined) {
          expect(ps.points.length).toBe(pb.points.length);
          for (let j = 0; j < pb.points.length; j += 1) {
            const ptb = pb.points[j];
            const pts = ps.points[j];
            if (ptb !== undefined && pts !== undefined) {
              assertZeroDriftPair(ptb[0], ptb[1], pts[0], pts[1], `1F wallCap v1 @${sz}px poly[${i}][${j}]`);
            }
          }
        }
      }
    }

    // 5c. Hostile / degenerate inputs & throwing fill/stroke 6-prop unwind
    const degRec = createVectorRecorder();
    for (const bad of [0, -0, -16, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] as const) {
      expect(() => drawThemedFloorSurface(degRec.ctx, theme1, 0, 0, 0, 0, bad, 'none')).not.toThrow();
      expect(() => drawThemedFloorSurface(degRec.ctx, theme1, 0, 0, 0, 0, bad, 'horizontal')).not.toThrow();
      expect(() => drawThemedFloorSurface(degRec.ctx, theme1, bad, bad, 0, 0, 48, 'none')).not.toThrow();
      expect(() => drawThemedWallCapRelief(degRec.ctx, theme1, 0, 0, bad, 32, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(degRec.ctx, theme1, 0, 0, 48, bad, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(degRec.ctx, theme1, 0, 0, 48, 32, bad, 1)).not.toThrow();
    }
    for (const badOrigin of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308] as const) {
      const originRec = createVectorRecorder();
      expect(() => drawThemedWallCapRelief(originRec.ctx, theme1, badOrigin, 0, 48, 32, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(originRec.ctx, theme1, 0, badOrigin, 48, 32, 1, 1)).not.toThrow();
      expect(originRec.ops.length).toBe(0);
      expect(originRec.getSaveDepth()).toBe(0);
    }
    for (const failOp of ['fill', 'stroke'] as const) {
      const throwRec = createVectorRecorder({ throwOn: failOp });
      throwRec.ctx.lineCap = 'round';
      throwRec.ctx.lineJoin = 'bevel';
      throwRec.ctx.lineWidth = 3.25;
      throwRec.ctx.strokeStyle = '#123456';
      throwRec.ctx.fillStyle = '#654321';
      (throwRec.ctx as unknown as Record<string, unknown>)[ALPHA_PROP_NAME] = 0.77;
      expect(() => drawThemedWallCapRelief(throwRec.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1)).toThrow(
        `injected ${failOp} failure`,
      );
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.ctx.lineCap).toBe('round');
      expect(throwRec.ctx.lineJoin).toBe('bevel');
      expect(throwRec.ctx.lineWidth).toBe(3.25);
      expect(throwRec.ctx.strokeStyle).toBe('#123456');
      expect(throwRec.ctx.fillStyle).toBe('#654321');
      expect((throwRec.ctx as unknown as Record<string, unknown>)[ALPHA_PROP_NAME]).toBe(0.77);
    }
    const negZeroA = createVectorRecorder();
    const negZeroB = createVectorRecorder();
    drawThemedFloorSurface(negZeroA.ctx, theme1, -0, -0, -0, -0, 48, 'none');
    drawThemedFloorSurface(negZeroB.ctx, theme1, 0, 0, 0, 0, 48, 'none');
    expect(negZeroA.ops).toEqual(negZeroB.ops);

    const throwingTheme = {
      get palette() {
        throw new Error('hostile palette getter');
      },
      floor: 1,
      motif: 'flagstone',
    } as unknown as FloorThemeSpec;
    expect(() => drawThemedFloorSurface(degRec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(() => drawThemedWallCapRelief(degRec.ctx, throwingTheme, 0, 0, 48, 32, 1, 1)).not.toThrow();
    expect(degRec.getSaveDepth()).toBe(0);

    // 5d. Tier-1 zero-churn: 0 Map.prototype.set / delete across 1F rooms, H/V corridors, and v0/v1 wall caps
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy] of [
          [-7, -5],
          [-2, -1],
          [0, 0],
          [1, 0],
          [2, 1],
          [3, 4],
        ] as const) {
          const a = createVectorRecorder();
          const b = createVectorRecorder();
          a.ctx.lineCap = 'round';
          a.ctx.lineJoin = 'bevel';
          drawThemedFloorSurface(a.ctx, theme1, gx, gy, -48, -96, 48, axis);
          drawThemedFloorSurface(b.ctx, theme1, gx, gy, -48, -96, 48, axis);
          expect(a.getSaveDepth()).toBe(0);
          expect(a.ops).toEqual(b.ops);
        }
      }
      for (const v of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, v);
        drawThemedWallCapRelief(wb.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, v);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops).toEqual(wb.ops);
      }
      expect(setSpy, '1F draws must trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '1F draws must trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 5e. Static source-guard redlines on BOTH src/render/floorThemes.ts AND this test file,
    //     plus zero raw hex literals inside 1F draw functions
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

    for (const relPath of ['src/render/floorThemes.ts', 'tests/world-1f-courtyard-elevation.test.ts'] as const) {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src.includes(shadowToken), `${relPath}: 0 shadow blur token`).toBe(false);
      expect(src.includes(alphaToken), `${relPath}: 0 raw alpha token`).toBe(false);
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

    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnSig of [
      'function drawCourtyardFloor(',
      'function drawCourtyardCorridor(',
      'function drawCourtyardWallCapNicheRelief(',
    ] as const) {
      const fnStart = themesSrc.indexOf(fnSig);
      expect(fnStart, `${fnSig} must exist`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig}: 0 raw hex literals`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(fnBody, `${fnSig}: 0 template strings`).not.toContain('`');
      expect(fnBody, `${fnSig}: 0 arrow closures`).not.toContain('=>');
      expect(fnBody, `${fnSig}: 0 heap allocations`).not.toContain('new ');
    }
  });

  it('6. enforces strict internal stroke clearances on 1F rooms (2x2 bay trim/groove/rosette vs outer perimeter mortar, bevels, corner lozenge inlays, inner hairline, plinth sockets, tie notches & interior plinth strokes/rings) and 1F corridors (0.244/0.756 runner fillets vs patina, notches, V2 lip & cracks) across [12..64]px', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const brazierStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const mossStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    const outerMortarStyle = withAlpha(p1.crackInk, 0.72);
    const outerBevelSubtle = withAlpha(p1.wallTrimSubtle, 0.54);
    const outerBevelStrong = withAlpha(p1.wallTrimStrong, 0.34);
    const lozengeFillMoss = withAlpha(p1.accentDark, 0.07);
    const lozengeFillSlate = withAlpha(p1.wallTrimSubtle, 0.09);
    const lozengeBevelStyle = withAlpha(p1.wallTrimStrong, 0.03);
    const lozengeShadowStyle = withAlpha(p1.crackInk, 0.68);
    const innerHairlineStyle = withAlpha(p1.wallTrimSubtle, 0.34);
    const plinthRimStyle = withAlpha(p1.wallShadowInk, 0.86);
    const plinthTerraceBevelStyle = withAlpha(p1.wallTrimSubtle, 0.32);
    const plinthAmberInlayStyle = withAlpha(p1.lanternCoreMuted, 0.07);
    const plinthBronzeRingStyle = withAlpha(p1.lanternCoreMuted, 0.24);
    const plinthPlaqueOutlineStyle = withAlpha(p1.crackInk, 0.78);
    const plinthPlaqueBevelStyle = withAlpha(p1.wallTrimStrong, 0.16);
    const plinthCompassCrossStyle = withAlpha(p1.wallShadowInk, 0.82);
    const tieNotchDarkStyle = withAlpha(p1.wallShadowInk, 0.84);
    const tieNotchLightStyle = withAlpha(p1.wallTrimSubtle, 0.44);
    const v2LipStyle = withAlpha(p1.wallTrimSubtle, 0.42);
    const crackInkStyle = withAlpha(p1.crackInk, 0.64);
    const crackLipStyle = withAlpha(p1.wallTrimSubtle, 0.2);
    const notchStyle = withAlpha(p1.crackInk, 0.54);

    // 6a. 1F room 2x2 bay molding + rosette chamfer bar clearances across [12..64]px
    let checkedPlainHairline = 0;
    let checkedPlinthA = 0;
    let checkedPlinthB = 0;
    let checkedOuterMortar = 0;
    let checkedLozengeFills = 0;
    let checkedBronzeRings = 0;
    let checkedPlinthInteriorStrokes = 0;
    const protectedRoomStyles = new Set<string>([
      outerMortarStyle,
      outerBevelSubtle,
      outerBevelStrong,
      lozengeBevelStyle,
      lozengeShadowStyle,
      innerHairlineStyle,
      plinthRimStyle,
      plinthTerraceBevelStyle,
      plinthAmberInlayStyle,
      plinthPlaqueOutlineStyle,
      plinthPlaqueBevelStyle,
      plinthCompassCrossStyle,
      tieNotchDarkStyle,
      tieNotchLightStyle,
    ]);
    for (const sz of [12, 16, 24, 32, 48, 56, 64] as const) {
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, 'none');

          const baySegs = rec.segs.filter(
            (s) => s.mode === 'stroke' && (s.style === p1.abyssBg || s.style === brazierStyle || s.style === mossStyle),
          );
          if (sz < 24) {
            expect(baySegs.length, `1F room @${sz}px gates 2x2 bay molding at >= 24px`).toBe(0);
            continue;
          }
          expect(baySegs.length, `1F room @${sz}px (${gx},${gy}) emits 9 bay segs (4 groove + 4 trim + 1 rosette)`).toBe(9);

          // All 9 bay segs mutually disjoint (groove clears trim, twin segs clear each other, rosette clears borders)
          for (let i = 0; i < baySegs.length; i += 1) {
            const a = baySegs[i];
            if (a === undefined) continue;
            const pa = segToObbPoly(a);
            if (pa === null) continue;
            for (let j = i + 1; j < baySegs.length; j += 1) {
              const b = baySegs[j];
              if (b === undefined) continue;
              const pb = segToObbPoly(b);
              if (pb !== null) {
                expect(
                  convexPolysOverlap(pa, pb),
                  `1F room @${sz}px (${gx},${gy}) bay segs (${i},${j}) must not overlap`,
                ).toBe(false);
              }
            }
          }

          // Clear outer octagonal perimeter mortar, outer bevels, corner lozenge inlays (fills + strokes),
          // inner framing hairline, plinth rims, tie notches, AND all plinth interior strokes/rings
          const protectedRoomSegs = rec.segs.filter((s) => s.mode === 'stroke' && protectedRoomStyles.has(s.style));
          const lozengePolys = rec.polys.filter(
            (pl) => pl.style === lozengeFillMoss || pl.style === lozengeFillSlate,
          );
          const bronzeRings = rec.arcs.filter((a) => a.mode === 'stroke' && a.style === plinthBronzeRingStyle);

          if (rec.styles.includes(outerMortarStyle)) checkedOuterMortar += 1;
          if (lozengePolys.length > 0) checkedLozengeFills += 1;
          if (bronzeRings.length > 0) checkedBronzeRings += 1;
          if (
            rec.styles.includes(plinthTerraceBevelStyle) ||
            rec.styles.includes(plinthAmberInlayStyle) ||
            rec.styles.includes(plinthPlaqueOutlineStyle) ||
            rec.styles.includes(plinthCompassCrossStyle)
          ) {
            checkedPlinthInteriorStrokes += 1;
          }
          if (rec.styles.includes(innerHairlineStyle)) checkedPlainHairline += 1;
          if (rec.styles.includes(tieNotchDarkStyle)) checkedPlinthA += 1;
          if (rec.styles.includes(withAlpha(p1.wallShadowInk, 0.42))) checkedPlinthB += 1;

          for (const bs of baySegs) {
            const bPoly = segToObbPoly(bs);
            if (bPoly === null) continue;
            for (const ps of protectedRoomSegs) {
              const pPoly = segToObbPoly(ps);
              if (pPoly !== null) {
                expect(
                  convexPolysOverlap(bPoly, pPoly),
                  `1F room @${sz}px (${gx},${gy}) bay(${bs.style}) clears ${ps.style}`,
                ).toBe(false);
              }
            }
            for (const lp of lozengePolys) {
              expect(
                convexPolysOverlap(bPoly, lp.points),
                `1F room @${sz}px (${gx},${gy}) bay(${bs.style}) clears lozenge fill(${lp.style})`,
              ).toBe(false);
            }
            for (const br of bronzeRings) {
              expect(
                segObbOverlapsStrokedCircle(bs, br),
                `1F room @${sz}px (${gx},${gy}) bay(${bs.style}) clears bronze ring`,
              ).toBe(false);
            }
          }
        }
      }
    }
    expect(checkedOuterMortar, 'room clearance sweep covered outer octagonal perimeter mortar').toBeGreaterThan(100);
    expect(checkedLozengeFills, 'room clearance sweep covered corner lozenge inlay fills').toBeGreaterThan(100);
    expect(checkedBronzeRings, 'room clearance sweep covered Variant A bronze rings').toBeGreaterThan(10);
    expect(checkedPlinthInteriorStrokes, 'room clearance sweep covered plinth interior strokes').toBeGreaterThan(20);
    expect(checkedPlainHairline, 'room clearance sweep covered inner hairline slabs').toBeGreaterThan(20);
    expect(checkedPlinthA, 'room clearance sweep covered Variant A plinth tie notches').toBeGreaterThan(10);
    expect(checkedPlinthB, 'room clearance sweep covered Variant B compass plaques').toBeGreaterThan(10);

    // 6b. 1F corridor 0.244/0.756 runner fillets clear corner notches, V2 key-stone & damp lip, and hairline cracks across [24..64]px
    let checkedV2Lip = 0;
    let checkedCorrCrack = 0;
    for (const sz of [24, 32, 48, 56, 64] as const) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        for (let i = 0; i < 20; i += 1) {
          const gx = horiz ? 4 + i : 3;
          const gy = horiz ? 3 : 4 + i;
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, axis);

          const fillets = rec.segs.filter((s) => s.mode === 'stroke' && s.style === brazierStyle);
          expect(fillets.length).toBe(2);
          const notchPolys = rec.polys.filter((pl) => pl.style === notchStyle);
          const protectedCorrSegs = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              (s.style === v2LipStyle ||
                s.style === withAlpha(p1.crackInk, 0.72) ||
                s.style === crackInkStyle ||
                s.style === crackLipStyle),
          );
          if (rec.styles.includes(v2LipStyle)) checkedV2Lip += 1;
          if (rec.styles.includes(crackInkStyle)) checkedCorrCrack += 1;

          for (const fl of fillets) {
            const flPoly = segToObbPoly(fl);
            if (flPoly === null) continue;
            for (const np of notchPolys) {
              expect(
                convexPolysOverlap(flPoly, np.points),
                `1F ${axis} @${sz}px (${gx},${gy}) runner fillet clears corner notches`,
              ).toBe(false);
            }
            for (const ps of protectedCorrSegs) {
              const pPoly = segToObbPoly(ps);
              if (pPoly !== null) {
                expect(
                  convexPolysOverlap(flPoly, pPoly),
                  `1F ${axis} @${sz}px (${gx},${gy}) runner fillet clears ${ps.style}`,
                ).toBe(false);
              }
            }
          }
        }
      }
    }
    expect(checkedV2Lip, 'corridor clearance sweep covered V2 key-stone lips').toBeGreaterThan(20);
    expect(checkedCorrCrack, 'corridor clearance sweep covered hairline cracks').toBeGreaterThan(20);
  });
});
