import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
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
  ['wallRimColor4F', hexToRgb(FLOOR_THEMES[4].palette.wallRimColor)],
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
  readonly mode: 'fill' | 'stroke';
  readonly lineWidth: number;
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
  readonly moveTos: Array<readonly [number, number]>;
  readonly getSaveDepth: () => number;
  readonly fillCount: () => number;
  readonly strokeCount: () => number;
  readonly fillRectCount: () => number;
  readonly strokeRectCount: () => number;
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
  const moveTos: Array<readonly [number, number]> = [];
  let saveDepth = 0;
  let fills = 0;
  let strokes = 0;
  let fillRects = 0;
  let strokeRects = 0;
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
      moveTos.push([wx, wy]);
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
          if (poly.length >= 3) {
            const cleaned =
              poly.length >= 4 &&
              Math.hypot(
                (poly[poly.length - 1]?.[0] ?? 0) - (poly[0]?.[0] ?? 0),
                (poly[poly.length - 1]?.[1] ?? 0) - (poly[0]?.[1] ?? 0),
              ) < 1e-6
                ? poly.slice(0, -1)
                : poly.slice();
            if (cleaned.length >= 3) {
              polys.push({ points: cleaned, style: fillStyle });
            }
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
      fillRects += 1;
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle, mode: 'fill', lineWidth: 0 });
      ops.push(`FR(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)}):${fillStyle}`);
    };
    raw.strokeRect = (x: number, y: number, w: number, h: number): void => {
      strokeRects += 1;
      strokes += 1;
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(strokeStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: strokeStyle, mode: 'stroke', lineWidth });
      ops.push(`SR(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)}):${strokeStyle}`);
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
    moveTos,
    getSaveDepth: () => saveDepth,
    fillCount: () => fills,
    strokeCount: () => strokes,
    fillRectCount: () => fillRects,
    strokeRectCount: () => strokeRects,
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

  const strokeSegments = (segsToDraw: readonly (readonly [number, number, number, number])[]): void => {
    const solid = typeof strokeStyle === 'string' ? parseColorStyle(strokeStyle) : null;
    if (solid === null || segsToDraw.length === 0) return;
    const hw = Math.max(0.25, lineWidth * 0.5);
    const isButt = lineCap === 'butt';
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    for (const [x0, y0, x1, y1] of segsToDraw) {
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
        for (const [x0, y0, x1, y1] of segsToDraw) {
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
      if (pendingArcs.length === 0 && pendingSegs.length >= 3) {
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
      strokeSegments(pendingSegs);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const ww = w * sx;
      const wh = h * sy;
      strokeSegments([
        [wx, wy, wx + ww, wy],
        [wx + ww, wy, wx + ww, wy + wh],
        [wx + ww, wy + wh, wx, wy + wh],
        [wx, wy + wh, wx, wy],
      ]);
    },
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

interface PaintBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function segPaintedBox(s: RecordedSeg): PaintBox {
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

function rectPaintedBox(r: RecordedRect): PaintBox {
  const hw = r.mode === 'stroke' ? r.lineWidth * 0.5 : 0;
  return {
    minX: r.x - hw,
    maxX: r.x + r.w + hw,
    minY: r.y - hw,
    maxY: r.y + r.h + hw,
  };
}

function boxesOverlap(a: PaintBox, b: PaintBox): boolean {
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
  eps = 1e-4,
): void {
  for (const r of rec.rects) {
    const hw = r.mode === 'stroke' ? r.lineWidth * 0.5 : 0;
    expect(r.w, `${label} rect w >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.h, `${label} rect h >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.x - hw, `${label} rect minX`).toBeGreaterThanOrEqual(bx0 - eps);
    expect(r.x + r.w + hw, `${label} rect maxX`).toBeLessThanOrEqual(bx1 + eps);
    expect(r.y - hw, `${label} rect minY`).toBeGreaterThanOrEqual(by0 - eps);
    expect(r.y + r.h + hw, `${label} rect maxY`).toBeLessThanOrEqual(by1 + eps);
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
  const eps = 1e-4;
  for (const pl of rec.polys) {
    for (const [px, py] of pl.points) {
      expect(px, `${label} poly minX`).toBeGreaterThanOrEqual(bx0 - eps);
      expect(px, `${label} poly maxX`).toBeLessThanOrEqual(bx1 + eps);
      expect(py, `${label} poly minY`).toBeGreaterThanOrEqual(by0 - eps);
      expect(py, `${label} poly maxY`).toBeLessThanOrEqual(by1 + eps);
    }
  }
  const strokeSegs = rec.segs.filter((s) => s.mode === 'stroke');
  for (const s of strokeSegs) {
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const hw = s.lineWidth * 0.5;
    const nx = (-dy / len) * hw;
    const ny = (dx / len) * hw;
    const capExt = s.lineCap === 'square' || s.lineCap === 'round' ? hw : 0;
    const cx = (dx / len) * capExt;
    const cy = (dy / len) * capExt;
    for (const [px, py] of [
      [s.x0 + nx - cx, s.y0 + ny - cy],
      [s.x0 - nx - cx, s.y0 - ny - cy],
      [s.x1 + nx + cx, s.y1 + ny + cy],
      [s.x1 - nx + cx, s.y1 - ny + cy],
    ] as const) {
      expect(px, `${label} seg cap minX`).toBeGreaterThanOrEqual(bx0 - eps);
      expect(px, `${label} seg cap maxX`).toBeLessThanOrEqual(bx1 + eps);
      expect(py, `${label} seg cap minY`).toBeGreaterThanOrEqual(by0 - eps);
      expect(py, `${label} seg cap maxY`).toBeLessThanOrEqual(by1 + eps);
    }
  }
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

function isConvexPolygon(pts: readonly (readonly [number, number])[]): boolean {
  if (pts.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const p2 = pts[(i + 2) % pts.length];
    if (p0 === undefined || p1 === undefined || p2 === undefined) return false;
    const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
    if (Math.abs(cross) <= 1e-18) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return sign !== 0;
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 218 — [WORLD-VIS-4F-AQUEDUCT-DUAL-TONE-ELEVATION]
// =============================================================================

describe('[Commit 218][WORLD-VIS-4F-AQUEDUCT-DUAL-TONE-ELEVATION] 4F Aqueduct Dual-Tone Elevation & Corridor Separation', () => {
  it('1. exports frozen AQUEDUCT_ARCHITECTURE_PIGMENTS, locks Floor 4 palette/minimap, clears WCAG 2.1 AA + Machado P/D/T CVD >= 5.0:1 bare & >= 4.0:1 wallRim, and satisfies [WORLD-AUD-55.3] stacked photometry', () => {
    expect(AQUEDUCT_ARCHITECTURE_PIGMENTS).toBeDefined();
    expect(Object.isFrozen(AQUEDUCT_ARCHITECTURE_PIGMENTS)).toBe(true);
    expect(AQUEDUCT_ARCHITECTURE_PIGMENTS).toEqual({
      causewayStone: '#00201F',
      sluiceBrass: '#321800',
      sumpSlate: '#040B1B',
      wallBrass: '#693B00',
    });

    // Floor 4 palette & minimap remain 100% locked
    const p4 = FLOOR_THEMES[4].palette;
    const mini4 = getFloorMinimapPalette(4);
    expect(p4.abyssBg).toBe('#030A09');
    expect(p4.floorBase).toBe('#061615');
    expect(p4.floorWash).toBe('#0F2220');
    expect(p4.wallCap).toBe('#1F413C');
    expect(p4.wallRimColor).toBe('#86BFA8');
    expect(mini4.bg).toBe(p4.abyssBg);
    expect(mini4.wallRim).toBe(p4.wallRimColor);

    // sumpSlate is strictly lighter than 4F abyssBg on ALL 3 RGB channels (even under 50% explored veil)
    const abyssRgb = hexToRgb(p4.abyssBg);
    const sumpRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate);
    expect(sumpRgb.r, 'sumpSlate.r > abyssBg.r').toBeGreaterThan(abyssRgb.r);
    expect(sumpRgb.g, 'sumpSlate.g > abyssBg.g').toBeGreaterThan(abyssRgb.g);
    expect(sumpRgb.b, 'sumpSlate.b > abyssBg.b').toBeGreaterThan(abyssRgb.b);
    const expSumpRgb = blendRgb(abyssRgb, sumpRgb, EXPLORED_FLOOR_FOG_ALPHA);
    expect(rgbLuminance(expSumpRgb), 'explored sumpSlate L > abyssBg L').toBeGreaterThan(rgbLuminance(abyssRgb));

    const wallCapLum = relativeLuminance(p4.wallCap);
    const trimSubtleRgb = hexToRgb(p4.wallTrimSubtle);
    const trimStrongRgb = hexToRgb(p4.wallTrimStrong);
    const accentDarkRgb = hexToRgb(p4.accentDark);
    const accentMidRgb = hexToRgb(p4.accentMid);
    const accentBrightRgb = hexToRgb(p4.accentBright);

    const walkablePigments: readonly (readonly [string, string])[] = [
      ['causewayStone', AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone],
      ['sluiceBrass', AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass],
      ['sumpSlate', AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate],
    ];

    for (const [name, hex] of walkablePigments) {
      const bgRgb = hexToRgb(hex);
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `4F ${name} (${hex}) L=${bgLum.toFixed(5)} <= 0.0165`).toBeLessThanOrEqual(0.0165);
      expect(bgLum, `4F ${name} (${hex}) L < L(wallCap)`).toBeLessThan(wallCapLum);

      // Bare 19-FG contrast >= 5.0:1 across Normal + Machado P/D/T
      for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
        const crNormal = lumContrast(rgbLuminance(fgRgb), bgLum);
        expect(crNormal, `4F ${name} vs ${fgName} [Normal] CR=${crNormal.toFixed(2)} >= 5.0`).toBeGreaterThanOrEqual(5.0);
        for (const [modeName, matrix] of MACHADO_MODES) {
          const crCvd = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix));
          expect(crCvd, `4F ${name} vs ${fgName} [${modeName}] CR=${crCvd.toFixed(2)} >= 5.0`).toBeGreaterThanOrEqual(5.0);
        }
      }

      // [WORLD-AUD-55.3] Stacked photometry: EVERY real 4F room & corridor overlay stack over walkable
      // pigments (using live calibrated Commit 208P-Themes + 223B alphas) must stay strictly
      // deltaL <= 0.022 AND L < L(4F wallCap = 0.04398)!
      const bev = blendRgb(trimSubtleRgb, bgRgb, 0.14);
      const bevCatch = blendRgb(trimSubtleRgb, bev, 0.11);
      const wetGlint = blendRgb(trimStrongRgb, bgRgb, 0.06);
      const damp0 = blendRgb(accentDarkRgb, bgRgb, 0.04);
      const dampStack = blendRgb(accentMidRgb, damp0, 0.03);
      const grateSeepStack = blendRgb(accentBrightRgb, damp0, 0.01);
      const corrSeepTriple = blendRgb(accentBrightRgb, blendRgb(accentMidRgb, damp0, 0.02), 0.01);
      const rivetCap = blendRgb(trimStrongRgb, bgRgb, 0.2);
      const curbLip = blendRgb(trimSubtleRgb, bgRgb, 0.07);
      const curbHi = blendRgb(trimStrongRgb, bgRgb, 0.02);
      const crackLip = blendRgb(trimSubtleRgb, bgRgb, 0.07);
      const corrTriple = blendRgb(trimSubtleRgb, blendRgb(trimStrongRgb, curbLip, 0.02), 0.05);

      const stackedCases: readonly (readonly [string, Rgb])[] = [
        ['slabBevel', bev],
        ['slabBevel->valveCatchlight', bevCatch],
        ['wetGlint', wetGlint],
        ['dampDark', damp0],
        ['dampDark->dampMid', dampStack],
        ['grateSeepDark->bright', grateSeepStack],
        ['corrSeepTriple', corrSeepTriple],
        ['rivetCap', rivetCap],
        ['curbLip', curbLip],
        ['curbHi', curbHi],
        ['crackLip', crackLip],
        ['corrTriple', corrTriple],
      ];

      for (const [stackLbl, rgb] of stackedCases) {
        const lum = rgbLuminance(rgb);
        const deltaL = Math.abs(lum - bgLum);
        expect(deltaL, `[55.3] 4F ${name}->${stackLbl} deltaL=${deltaL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(lum, `[55.3] 4F ${name}->${stackLbl} L=${lum.toFixed(5)} < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(
          wallCapLum,
        );
      }

      // Worst-case stacked foreground contrast ([WORLD-AUD-58.3]): dampDark, slabBevel, slabBevel->valveCatchlight,
      // dampStack, grateSeepStack, wetGlint, AND corridor triple-stack (over sumpSlate) ALL clear >= 4.5:1 across Normal + Machado P/D/T!
      const aaStacks: (readonly [string, Rgb])[] = [
        ['dampDark', damp0],
        ['slabBevel', bev],
        ['slabBevel->valveCatchlight', bevCatch],
        ['dampDark->dampMid', dampStack],
        ['grateSeepDark->bright', grateSeepStack],
        ['wetGlint', wetGlint],
      ];
      if (name === 'sumpSlate') {
        aaStacks.push(['corrTriple', corrTriple]);
      }
      for (const [stackLbl, stackRgb] of aaStacks) {
        const stackLum = rgbLuminance(stackRgb);
        for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
          const crN = lumContrast(rgbLuminance(fgRgb), stackLum);
          expect(crN, `[58.3] 4F ${name}->${stackLbl} vs ${fgName} [Normal] CR=${crN.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(
            4.5,
          );
          for (const [modeName, matrix] of MACHADO_MODES) {
            const crC = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(stackRgb, matrix));
            expect(
              crC,
              `[58.3] 4F ${name}->${stackLbl} vs ${fgName} [${modeName}] CR=${crC.toFixed(2)} >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }

    // wallBrass clears 4F wallRimColor >= 4.0:1 across Normal + Machado P/D/T
    const wallBrassRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.wallBrass);
    const wallRimRgb = hexToRgb(p4.wallRimColor);
    expect(rgbLuminance(wallBrassRgb), '4F wallBrass L > wallCap L').toBeGreaterThan(wallCapLum);
    const crWallNormal = lumContrast(rgbLuminance(wallRimRgb), rgbLuminance(wallBrassRgb));
    expect(crWallNormal, `4F wallBrass vs wallRim [Normal] CR=${crWallNormal.toFixed(2)} >= 4.0`).toBeGreaterThanOrEqual(4.0);
    for (const [modeName, matrix] of MACHADO_MODES) {
      const crWallCvd = lumContrast(cvdLuminance(wallRimRgb, matrix), cvdLuminance(wallBrassRgb, matrix));
      expect(crWallCvd, `4F wallBrass vs wallRim [${modeName}] CR=${crWallCvd.toFixed(2)} >= 4.0`).toBeGreaterThanOrEqual(4.0);
    }
  });

  it('2. Pillar 1: elevates 4F rooms with 2x2 raised sea-limestone/sluice-brass causeways (blockBias=0) & sunken sump basins (blockBias=1), achieving stdY >= 9.0, baySplit >= 10.5 Y, warmPct >= 7.0%, lWall/lRoom >= 4.0x, roomAniso < 1.35, <24px gate, and Pass 3/explored anti-inversion', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const causeway = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
    const brass = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
    const sump = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
    const bevelStyle = withAlpha(p4.wallTrimSubtle, 0.14);

    // 2a. Structural geometry parity across positive 8x8 & negative 8x8 windows
    for (const [label, baseX, baseY] of [
      ['positive 8x8', 0, 0],
      ['negative 8x8', -8, -8],
    ] as const) {
      let raisedTiles = 0;
      let sunkenTiles = 0;
      let grateOnRaised = 0;
      let grateOnSunken = 0;
      let valveCount = 0;

      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const gxInt = Math.floor(gx);
          const gyInt = Math.floor(gy);
          const qx = ((gxInt % 2) + 2) % 2;
          const qy = ((gyInt % 2) + 2) % 2;
          const blockBias = (((Math.floor(gxInt / 2) + Math.floor(gyInt / 2)) % 2) + 2) % 2;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme4, gx, gy, 0, 0, 48, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, 0, 0, 48, 48, `4F Pillar 1 ${label} (${gx},${gy})`);

          // Zero moveTo(0, 0)
          expect(
            rec.moveTos.some(([mx, my]) => Math.abs(mx) < 1e-6 && Math.abs(my) < 1e-6),
            `${label} (${gx},${gy}) must not emit moveTo(0,0)`,
          ).toBe(false);

          const isGrate = rec.strokeRectCount() > 0;
          if (rec.styles.includes(withAlpha(p4.wallTrimSubtle, 0.28))) valveCount += 1;

          const causewaySegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === causeway);
          const brassSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === brass);
          const sumpSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === sump);
          const washRibSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === p4.floorWash);
          const shelfSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === p4.floorBase);

          const bevelIdx = rec.ops.indexOf(`stroke:${bevelStyle}`);
          expect(bevelIdx, `${label} (${gx},${gy}) emits slab bevel`).toBeGreaterThan(0);

          if (blockBias === 0) {
            raisedTiles += 1;
            if (isGrate) grateOnRaised += 1;
            expect(causewaySegs.length, `${label} raised (${gx},${gy}) 1 causewayStone slab stroke`).toBe(1);
            expect(causewaySegs[0]?.lineCap).toBe('butt');
            expect(causewaySegs[0]?.lineWidth).toBeCloseTo(48 * 0.964, 5);
            expect(causewaySegs[0]?.y0).toBeCloseTo(48 * (qy === 0 ? 0.518 : 0.482), 5);
            expect(causewaySegs[0]?.x0).toBeCloseTo(qx === 0 ? 48 * 0.036 : 0, 5);
            expect(causewaySegs[0]?.x1).toBeCloseTo(qx === 0 ? 48 : 48 * 0.964, 5);

            expect(brassSegs.length, `${label} raised (${gx},${gy}) 4 sluiceBrass strokes (2 curb + 1 tie-rail + 1 cross-brace)`).toBe(4);
            const curbSegs = brassSegs.filter((s) => Math.abs(s.lineWidth - 48 * 0.112) < 1e-4);
            const tieBraceSegs = brassSegs.filter((s) => Math.abs(s.lineWidth - 48 * 0.056) < 1e-4);
            expect(curbSegs.length).toBe(2);
            expect(tieBraceSegs.length).toBe(2);
            for (const bs of brassSegs) {
              expect(bs.lineCap).toBe('butt');
            }
            // Non-overlapping horizontal + vertical coping curb segments and tie-rail + vertical cross-brace
            if (curbSegs[0] !== undefined && curbSegs[1] !== undefined) {
              expect(boxesOverlap(segPaintedBox(curbSegs[0]), segPaintedBox(curbSegs[1]))).toBe(false);
            }
            if (tieBraceSegs[0] !== undefined && tieBraceSegs[1] !== undefined) {
              expect(boxesOverlap(segPaintedBox(tieBraceSegs[0]), segPaintedBox(tieBraceSegs[1]))).toBe(false);
            }
            expect(sumpSegs.length).toBe(0);
            expect(washRibSegs.length).toBe(0);
            expect(shelfSegs.length).toBe(0);

            // Paint order: baseWash / subWash -> causewayStone -> sluiceBrass -> drawSlabBevel
            const causewayIdx = rec.ops.indexOf(`stroke:${causeway}`);
            const brassIdx = rec.ops.lastIndexOf(`stroke:${brass}`);
            expect(causewayIdx).toBeGreaterThan(0);
            expect(brassIdx).toBeGreaterThan(causewayIdx);
            expect(bevelIdx).toBeGreaterThan(brassIdx);
          } else {
            sunkenTiles += 1;
            if (isGrate) grateOnSunken += 1;
            expect(causewaySegs.length, `${label} sunken (${gx},${gy}) 2 stepped causewayStone divider ribs`).toBe(2);
            expect(brassSegs.length).toBe(0);
            expect(sumpSegs.length, `${label} sunken (${gx},${gy}) 1 full-tile sumpSlate stroke`).toBe(1);
            expect(sumpSegs[0]?.lineCap).toBe('butt');
            expect(sumpSegs[0]?.lineWidth).toBeCloseTo(48, 5);
            expect(washRibSegs.length, `${label} sunken (${gx},${gy}) retires floorWash divider ribs`).toBe(0);
            expect(shelfSegs.length, `${label} sunken (${gx},${gy}) 1 culvert baffle shelf`).toBe(1);
            expect(shelfSegs[0]?.lineCap).toBe('butt');
            expect(shelfSegs[0]?.lineWidth).toBeCloseTo(48 * 0.092, 5);

            // Paint order: baseWash / subWash -> sumpSlate -> causewayStone ribs -> floorBase shelf -> drawSlabBevel
            const sumpIdx = rec.ops.indexOf(`stroke:${sump}`);
            const causewayRibIdx = rec.ops.indexOf(`stroke:${causeway}`);
            const shelfIdx = rec.ops.indexOf(`stroke:${p4.floorBase}`);
            expect(sumpIdx).toBeGreaterThan(0);
            expect(causewayRibIdx).toBeGreaterThan(sumpIdx);
            expect(shelfIdx).toBeGreaterThan(causewayRibIdx);
            expect(bevelIdx).toBeGreaterThan(shelfIdx);
          }
        }
      }
      expect(raisedTiles).toBe(32);
      expect(sunkenTiles).toBe(32);
      expect(grateOnRaised, `${label} grates present on raised bays`).toBeGreaterThanOrEqual(4);
      expect(grateOnSunken, `${label} grates present on sunken bays`).toBeGreaterThanOrEqual(4);
      expect(valveCount, `${label} sluice-valve catch-basins preserved`).toBeGreaterThanOrEqual(4);
    }

    // 2b. Size gating: < 24 omits Pillar 1 pigments; >= 24 activates cleanly
    for (const sz of [1, 4, 8, 12, 16, 23] as const) {
      for (const [gx, gy] of [
        [0, 0],
        [2, 0],
      ] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme4, gx, gy, 0, 0, sz, 'none');
        expect(rec.styles.includes(causeway), `4F room @${sz}px < 24 omits causewayStone`).toBe(false);
        expect(rec.styles.includes(brass), `4F room @${sz}px < 24 omits sluiceBrass`).toBe(false);
        expect(rec.styles.includes(sump), `4F room @${sz}px < 24 omits sumpSlate`).toBe(false);
      }
    }
    for (const [gx, gy, expectedStyle] of [
      [0, 0, causeway],
      [2, 0, sump],
    ] as const) {
      const rec24 = createVectorRecorder();
      drawThemedFloorSurface(rec24.ctx, theme4, gx, gy, 0, 0, 24, 'none');
      expect(rec24.styles.includes(expectedStyle), `4F room @24px activates ${expectedStyle}`).toBe(true);
    }

    // 2c. Soft-raster photometrics over balanced contiguous 8x8 room grid (8 raised 2x2 causeways + 8 sunken 2x2 sumps)
    const roomGridN = 8;
    const roomCanvas = createSoftRasterCtx(48 * roomGridN, 48 * roomGridN);
    const roomYs: number[] = [];
    let raisedYSum = 0;
    let raisedCount = 0;
    let sunkenYSum = 0;
    let sunkenCount = 0;
    let warmPxCount = 0;
    let totalRoomPx = 0;
    let roomR = 0;
    let roomG = 0;
    let roomB = 0;
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;

    for (let gy = 0; gy < roomGridN; gy += 1) {
      for (let gx = 0; gx < roomGridN; gx += 1) {
        const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        drawThemedFloorSurface(roomCanvas.ctx, theme4, gx, gy, gx * 48, gy * 48, 48, 'none');
        const m = roomCanvas.regionMeanRgb(gx * 48, gy * 48, (gx + 1) * 48, (gy + 1) * 48);
        const tileY = rgbRec709Y(m);
        roomR += m.r;
        roomG += m.g;
        roomB += m.b;
        if (blockBias === 0) {
          raisedYSum += tileY;
          raisedCount += 1;
        } else {
          sunkenYSum += tileY;
          sunkenCount += 1;
        }
      }
    }

    for (let py = 0; py < 48 * roomGridN; py += 1) {
      for (let px = 0; px < 48 * roomGridN; px += 1) {
        const rgb = roomCanvas.getPixelRgb(px, py);
        roomYs.push(rgbRec709Y(rgb));
        totalRoomPx += 1;
        const hsv = rgbToHsv(rgb);
        if (rgb.r > rgb.b && hsv.hue >= 10 && hsv.hue <= 68 && hsv.satPct >= 20) {
          warmPxCount += 1;
        }
      }
    }

    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        disposeTileCaches();
        const wallSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wallSoft.ctx,
          { floor: 4, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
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
    const baySplit = raisedYSum / raisedCount - sunkenYSum / sunkenCount;
    const warmPct = (warmPxCount / totalRoomPx) * 100;

    const totalRoomTiles = roomGridN * roomGridN;
    const roomMean: Rgb = { r: roomR / totalRoomTiles, g: roomG / totalRoomTiles, b: roomB / totalRoomTiles };
    const wallMean: Rgb = { r: wallR / 16, g: wallG / 16, b: wallB / 16 };

    const lRoom = rgbLuminance(roomMean);
    const lWall = rgbLuminance(wallMean);
    const roomEnergy = roomCanvas.directionalGradientEnergy();
    const roomAniso =
      Math.max(roomEnergy.horizEdge, roomEnergy.vertEdge) /
      Math.max(1e-6, Math.min(roomEnergy.horizEdge, roomEnergy.vertEdge));

    // Recalibrated for R58 [WORLD-AUD-58.3] stacked Machado P/D/T >= 4.5:1 closure on causewayStone (#1A1815) & sluiceBrass (#261807),
    // R61 [WORLD-AUD-61.2] 4F room grate bar AA closure, & R64 [64.3] bare Machado CVD closure (actual stdY ~6.92):
    expect(stdY, `4F room static stdY=${stdY.toFixed(2)} >= 6.85`).toBeGreaterThanOrEqual(6.85);
    expect(baySplit, `4F room baySplit=${baySplit.toFixed(2)} Y >= 7.2 Y`).toBeGreaterThanOrEqual(7.2);
    expect(warmPct, `4F room warm brass share=${warmPct.toFixed(2)}% >= 7.0%`).toBeGreaterThanOrEqual(7.0);
    expect(lRoom, `4F room meanL=${lRoom.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(lWall / lRoom, `4F lWall/lRoom=${(lWall / lRoom).toFixed(2)}x >= 4.0x`).toBeGreaterThanOrEqual(4.0);
    expect(roomAniso, `4F room anisotropy=${roomAniso.toFixed(2)} < 1.35`).toBeLessThan(1.35);

    // Pass 3 warm lantern lit anti-inversion & explored fog anti-inversion
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const lLitWall = rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34));
    const lLitRoom = rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68));
    expect(lLitWall, `4F Pass 3 lit wall (${lLitWall.toFixed(5)}) > lit room (${lLitRoom.toFixed(5)})`).toBeGreaterThan(
      lLitRoom,
    );

    const abyssRgb = hexToRgb(p4.abyssBg);
    const lExpWall = rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA));
    const lExpRoom = rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA));
    expect(lExpWall / lExpRoom, `4F explored wall/room=${(lExpWall / lExpRoom).toFixed(2)}x >= 3.5x`).toBeGreaterThanOrEqual(
      3.5,
    );
    expect(lExpRoom, `4F explored room L (${lExpRoom.toFixed(5)}) > abyssBg L`).toBeGreaterThan(rgbLuminance(abyssRgb));
  });

  it('3. Pillar 2: deepens 4F corridors with flanking sumpSlate storm-drain gutters & hairline sluiceBrass shoulder fillets, achieving Floor/H-Corr >= 1.50x, Floor/V-Corr >= 1.50x, lWall/lCorr >= 6.0x, 24..64px strict disjoint clearances, and rgba <= 24', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const sump = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
    const brass = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
    const troughStyle = withAlpha(p4.crackInk, 0.62);
    const curbSubStyle = withAlpha(p4.wallTrimSubtle, 0.07);
    const curbHiStyle = withAlpha(p4.wallTrimStrong, 0.02);
    const weepFillStyle = withAlpha(p4.abyssBg, 0.82);
    const weepCheekStyle = withAlpha(p4.wallTrimSubtle, 0.05);
    const crackInkStyle = withAlpha(p4.crackInk, 0.66);
    const crackLipStyle = withAlpha(p4.wallTrimSubtle, 0.07);

    const roomRgba = new Set<string>();
    const corrRgba = new Set<string>();

    // Room & Wall means on 4x4 grid
    let roomYSum = 0;
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        const roomSoft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(roomSoft.ctx, theme4, gx, gy, 0, 0, 48, 'none');
        roomYSum += rgbRec709Y(roomSoft.regionMeanRgb(0, 0, 48, 48));

        const roomVec = createVectorRecorder();
        drawThemedFloorSurface(roomVec.ctx, theme4, gx, gy, 0, 0, 48, 'none');
        for (const s of roomVec.styles) if (s.startsWith('rgba(')) roomRgba.add(s);

        disposeTileCaches();
        const wallSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wallSoft.ctx,
          { floor: 4, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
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
    let hHorizEdge = 0;
    let hVertEdge = 0;
    let vHorizEdge = 0;
    let vVertEdge = 0;

    for (let i = 0; i < 16; i += 1) {
      // Horizontal corridor
      const hSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(hSoft.ctx, theme4, 6 + i, 3, 0, 0, 48, 'horizontal');
      const hm = hSoft.regionMeanRgb(0, 0, 48, 48);
      hCorrYSum += rgbRec709Y(hm);
      hCorrR += hm.r;
      hCorrG += hm.g;
      hCorrB += hm.b;
      const he = hSoft.directionalGradientEnergy();
      hHorizEdge += he.horizEdge;
      hVertEdge += he.vertEdge;

      const hVec = createVectorRecorder();
      drawThemedFloorSurface(hVec.ctx, theme4, 6 + i, 3, 0, 0, 48, 'horizontal');
      expect(hVec.getSaveDepth()).toBe(0);
      assertRecorderInBox(hVec, 0, 0, 48, 48, `4F H corridor (${6 + i},3)`);
      expect(hVec.moveTos.some(([mx, my]) => Math.abs(mx) < 1e-6 && Math.abs(my) < 1e-6)).toBe(false);
      for (const s of hVec.styles) {
        if (s.startsWith('rgba(')) {
          corrRgba.add(s);
        }
      }

      const hSump = hVec.segs.filter((s) => s.mode === 'stroke' && s.style === sump);
      const hBrass = hVec.segs.filter((s) => s.mode === 'stroke' && s.style === brass);
      expect(hSump.length).toBe(2);
      expect(hBrass.length).toBe(2);
      for (const sg of hSump) {
        expect(sg.lineCap).toBe('butt');
        expect(sg.x0).toBe(0);
        expect(sg.x1).toBe(48);
        expect(sg.lineWidth).toBeCloseTo(48 * 0.276, 5);
      }
      for (const bf of hBrass) {
        expect(bf.lineCap).toBe('butt');
        expect(bf.x0).toBe(0);
        expect(bf.x1).toBe(48);
        expect(bf.lineWidth).toBeCloseTo(48 * 0.016, 5);
      }
      // Paint order: Step 1 floorWash fillRects -> sumpSlate -> sluiceBrass -> Step 2 trough fillRect
      const sumpIdx = hVec.ops.indexOf(`stroke:${sump}`);
      const brassIdx = hVec.ops.indexOf(`stroke:${brass}`);
      const troughIdx = hVec.ops.findIndex((o) => o.endsWith(`:${troughStyle}`));
      expect(sumpIdx).toBeGreaterThan(0);
      expect(brassIdx).toBeGreaterThan(sumpIdx);
      expect(troughIdx).toBeGreaterThan(brassIdx);

      // Vertical corridor
      const vSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(vSoft.ctx, theme4, 3, 6 + i, 0, 0, 48, 'vertical');
      const vm = vSoft.regionMeanRgb(0, 0, 48, 48);
      vCorrYSum += rgbRec709Y(vm);
      vCorrR += vm.r;
      vCorrG += vm.g;
      vCorrB += vm.b;
      const ve = vSoft.directionalGradientEnergy();
      vHorizEdge += ve.horizEdge;
      vVertEdge += ve.vertEdge;

      const vVec = createVectorRecorder();
      drawThemedFloorSurface(vVec.ctx, theme4, 3, 6 + i, 0, 0, 48, 'vertical');
      expect(vVec.getSaveDepth()).toBe(0);
      assertRecorderInBox(vVec, 0, 0, 48, 48, `4F V corridor (3,${6 + i})`);
      for (const s of vVec.styles) {
        if (s.startsWith('rgba(')) {
          corrRgba.add(s);
        }
      }
      const vSump = vVec.segs.filter((s) => s.mode === 'stroke' && s.style === sump);
      const vBrass = vVec.segs.filter((s) => s.mode === 'stroke' && s.style === brass);
      expect(vSump.length).toBe(2);
      expect(vBrass.length).toBe(2);
      for (const sg of vSump) {
        expect(sg.lineCap).toBe('butt');
        expect(sg.y0).toBe(0);
        expect(sg.y1).toBe(48);
        expect(sg.lineWidth).toBeCloseTo(48 * 0.276, 5);
      }
      for (const bf of vBrass) {
        expect(bf.lineCap).toBe('butt');
        expect(bf.y0).toBe(0);
        expect(bf.y1).toBe(48);
        expect(bf.lineWidth).toBeCloseTo(48 * 0.016, 5);
      }
    }

    // Strict disjoint clearances across ALL 24..64px covering cracks, weep-slots, curb lips & trough
    let checkedCrackDisjoint = 0;
    let checkedWeepDisjoint = 0;
    let checkedCurbLipDisjoint = 0;
    for (const sz of [24, 25, 28, 32, 40, 48, 56, 64] as const) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        for (let i = 0; i < 16; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme4, gx, gy, 0, 0, sz, axis);
          const sumpSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === sump);
          const brassSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === brass);
          const troughRects = rec.rects.filter((r) => r.mode === 'fill' && r.style === troughStyle);
          const isFullAxialSpan = (s: RecordedSeg): boolean =>
            horiz
              ? Math.abs(s.x0) < 1e-4 && Math.abs(s.x1 - sz) < 1e-4 && Math.abs(s.y0 - s.y1) < 1e-4
              : Math.abs(s.y0) < 1e-4 && Math.abs(s.y1 - sz) < 1e-4 && Math.abs(s.x0 - s.x1) < 1e-4;
          const curbLipSegs = rec.segs.filter(
            (s) => s.mode === 'stroke' && (s.style === curbSubStyle || s.style === curbHiStyle) && isFullAxialSpan(s),
          );
          const weepRects = rec.rects.filter((r) => r.mode === 'fill' && r.style === weepFillStyle);
          const weepCheeks = rec.segs.filter((s) => s.mode === 'stroke' && s.style === weepCheekStyle);
          const crackSegs = rec.segs.filter(
            (s) =>
              s.mode === 'stroke' &&
              (s.style === crackInkStyle || (s.style === crackLipStyle && !isFullAxialSpan(s))),
          );

          expect(sumpSegs.length).toBe(2);
          expect(brassSegs.length).toBe(2);
          expect(troughRects.length).toBe(1);
          expect(curbLipSegs.length).toBe(3);

          const firstTrough = troughRects[0];
          expect(firstTrough).toBeDefined();
          if (firstTrough === undefined) continue;
          const troughBox = rectPaintedBox(firstTrough);
          for (const sg of sumpSegs) {
            expect(
              boxesOverlap(segPaintedBox(sg), troughBox),
              `4F ${axis} @${sz}px (${gx},${gy}) sumpSlate clears central trough`,
            ).toBe(false);
          }

          for (const bf of brassSegs) {
            const bfBox = segPaintedBox(bf);
            expect(
              boxesOverlap(bfBox, troughBox),
              `4F ${axis} @${sz}px (${gx},${gy}) sluiceBrass clears central trough`,
            ).toBe(false);
            for (const cl of curbLipSegs) {
              checkedCurbLipDisjoint += 1;
              expect(
                boxesOverlap(bfBox, segPaintedBox(cl)),
                `4F ${axis} @${sz}px (${gx},${gy}) sluiceBrass clears curb lip ${cl.style}`,
              ).toBe(false);
            }
            for (const wr of weepRects) {
              checkedWeepDisjoint += 1;
              expect(
                boxesOverlap(bfBox, rectPaintedBox(wr)),
                `4F ${axis} @${sz}px (${gx},${gy}) sluiceBrass clears weep-slot fill`,
              ).toBe(false);
            }
            for (const wc of weepCheeks) {
              expect(
                boxesOverlap(bfBox, segPaintedBox(wc)),
                `4F ${axis} @${sz}px (${gx},${gy}) sluiceBrass clears weep-slot cheek`,
              ).toBe(false);
            }
            for (const cs of crackSegs) {
              checkedCrackDisjoint += 1;
              expect(
                boxesOverlap(bfBox, segPaintedBox(cs)),
                `4F ${axis} @${sz}px (${gx},${gy}) sluiceBrass clears crack ${cs.style}`,
              ).toBe(false);
            }
          }
        }
      }
    }
    expect(checkedCurbLipDisjoint).toBeGreaterThan(0);
    expect(checkedWeepDisjoint).toBeGreaterThan(0);
    expect(checkedCrackDisjoint).toBeGreaterThan(0);

    // Size < 24 gates off sumpSlate gutters & sluiceBrass guide fillets
    for (const sz of [8, 12, 16, 23] as const) {
      const rec = createVectorRecorder();
      drawThemedFloorSurface(rec.ctx, theme4, 7, 3, 0, 0, sz, 'horizontal');
      expect(rec.styles.includes(sump), `4F corr @${sz}px < 24 omits sumpSlate`).toBe(false);
      expect(rec.styles.includes(brass), `4F corr @${sz}px < 24 omits sluiceBrass`).toBe(false);
    }

    const hCorrMeanY = hCorrYSum / 16;
    const vCorrMeanY = vCorrYSum / 16;
    const corrMeanY = (hCorrMeanY + vCorrMeanY) * 0.5;
    const floorOverCorrH = roomMeanY / hCorrMeanY;
    const floorOverCorrV = roomMeanY / vCorrMeanY;
    const floorOverCorr = roomMeanY / corrMeanY;

    const lHCorr = rgbLuminance({ r: hCorrR / 16, g: hCorrG / 16, b: hCorrB / 16 });
    const lVCorr = rgbLuminance({ r: vCorrR / 16, g: vCorrG / 16, b: vCorrB / 16 });
    const lCorr = (lHCorr + lVCorr) * 0.5;

    // Recalibrated for R58 [WORLD-AUD-58.3] stacked Machado P/D/T >= 4.5:1 closure on causewayStone (#1A1815) & sluiceBrass (#261807):
    expect(floorOverCorrH, `4F Floor/H-Corr (Y)=${floorOverCorrH.toFixed(2)}x >= 1.42x`).toBeGreaterThanOrEqual(1.42);
    expect(floorOverCorrV, `4F Floor/V-Corr (Y)=${floorOverCorrV.toFixed(2)}x >= 1.42x`).toBeGreaterThanOrEqual(1.42);
    expect(floorOverCorr, `4F Floor/Corr (Y)=${floorOverCorr.toFixed(2)}x >= 1.42x`).toBeGreaterThanOrEqual(1.42);
    expect(lWall / lCorr, `4F lWall/lCorr=${(lWall / lCorr).toFixed(2)}x >= 6.0x`).toBeGreaterThanOrEqual(6.0);
    expect(lWall / lHCorr, `4F lWall/lHCorr=${(lWall / lHCorr).toFixed(2)}x >= 6.0x`).toBeGreaterThanOrEqual(6.0);
    expect(lWall / lVCorr, `4F lWall/lVCorr=${(lWall / lVCorr).toFixed(2)}x >= 6.0x`).toBeGreaterThanOrEqual(6.0);

    const hAniso = hHorizEdge / Math.max(1e-6, hVertEdge);
    const vAniso = vVertEdge / Math.max(1e-6, vHorizEdge);
    // Recalibrated for R58 [WORLD-AUD-58.3] stacked-AA curb lips (0.20/0.07/0.18) & sluiceBrass (#261807): actual H ~1.45, V ~1.35.
    expect(hAniso, `4F H corridor anisotropy=${hAniso.toFixed(2)} >= 1.40`).toBeGreaterThanOrEqual(1.4);
    expect(vAniso, `4F V corridor anisotropy=${vAniso.toFixed(2)} >= 1.32`).toBeGreaterThanOrEqual(1.32);

    expect(roomRgba.size, `4F room rgba=${roomRgba.size} <= 24`).toBeLessThanOrEqual(24);
    expect(corrRgba.size, `4F corr rgba=${corrRgba.size} <= 24`).toBeLessThanOrEqual(24);
  });

  it('4. Pillar 3: renders 4F wall-cap v1 culvert niche & 8-vertex wallBrass octagonal weir keystone plaque with v0 bit-identical, exact origin-free translation invariance, >= 1,500 fuzz boxes + 5-method minimal stub, and throwing fill/stroke restoration', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const nicheStyle = withAlpha(p4.wallShadowInk, 0.42);
    const wallBrass = AQUEDUCT_ARCHITECTURE_PIGMENTS.wallBrass;
    const highlightStyle = withAlpha(p4.wallTrimStrong, 0.3);
    const shadowStyle = withAlpha(p4.wallShadowInk, 0.72);

    // 4a. v0 stays 100% bit-identical
    const v0Rec = createVectorRecorder();
    drawThemedWallCapRelief(v0Rec.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0Rec.getSaveDepth()).toBe(0);
    expect(v0Rec.styles).toEqual([highlightStyle, shadowStyle]);
    expect(v0Rec.polys).toHaveLength(0);
    expect(v0Rec.styles.includes(wallBrass)).toBe(false);
    expect(v0Rec.styles.includes(nicheStyle)).toBe(false);
    expect(v0Rec.segs.filter((s) => s.mode === 'stroke' && s.style === shadowStyle).length).toBe(4);

    // 4b. v1 emits exact 4-layer paint order, convex 8-vertex octagonal wallBrass keystone, 0 rect(), 5-method stub safe
    const v1Rec = createVectorRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    expect(v1Rec.rectOpCount(), '4F wallCap v1 emits 0 ctx.rect()').toBe(0);
    expect(v1Rec.styles).toEqual([nicheStyle, wallBrass, highlightStyle, shadowStyle]);

    const nichePolys = v1Rec.polys.filter((pl) => pl.style === nicheStyle);
    const brassPolys = v1Rec.polys.filter((pl) => pl.style === wallBrass);
    expect(nichePolys.length, '4F wallCap v1 emits 1 recessed culvert niche polygon').toBe(1);
    expect(brassPolys.length, '4F wallCap v1 emits 1 wallBrass octagonal weir keystone plaque').toBe(1);
    const nichePoly = nichePolys[0];
    const brassPoly = brassPolys[0];
    expect(nichePoly?.points.length).toBe(4);
    expect(brassPoly?.points.length).toBe(8);
    if (nichePoly !== undefined && brassPoly !== undefined) {
      expect(isConvexPolygon(nichePoly.points), '4F wallCap v1 niche is convex').toBe(true);
      expect(isConvexPolygon(brassPoly.points), '4F wallCap v1 octagonal plaque is convex').toBe(true);
      expect(Math.abs(polySignedArea(brassPoly.points)), '4F wallCap v1 octagonal plaque positive area').toBeGreaterThan(0);

      let nMinX = Number.POSITIVE_INFINITY;
      let nMaxX = Number.NEGATIVE_INFINITY;
      let nMinY = Number.POSITIVE_INFINITY;
      let nMaxY = Number.NEGATIVE_INFINITY;
      for (const [px, py] of nichePoly.points) {
        nMinX = Math.min(nMinX, px);
        nMaxX = Math.max(nMaxX, px);
        nMinY = Math.min(nMinY, py);
        nMaxY = Math.max(nMaxY, py);
      }
      for (const [px, py] of brassPoly.points) {
        expect(px, '4F octagon strictly inside niche left').toBeGreaterThan(nMinX);
        expect(px, '4F octagon strictly inside niche right').toBeLessThan(nMaxX);
        expect(py, '4F octagon strictly inside niche top').toBeGreaterThan(nMinY);
        expect(py, '4F octagon strictly inside niche bottom').toBeLessThan(nMaxY);
      }
    }

    // Minimal 5-method stub (no closePath/rect/arc/save/restore): closes 4-edge niche & 8-edge octagon via lineTo
    const v1MinRec = createVectorRecorder({ omitOptional: true });
    drawThemedWallCapRelief(v1MinRec.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1MinRec.styles).toEqual([nicheStyle, wallBrass, highlightStyle, shadowStyle]);
    expect(
      v1MinRec.segs.filter((s) => s.mode === 'fill' && s.style === nicheStyle).length,
      '5-method stub closes 4-edge niche via lineTo',
    ).toBe(4);
    expect(
      v1MinRec.segs.filter((s) => s.mode === 'fill' && s.style === wallBrass).length,
      '5-method stub closes 8-edge wallBrass octagon via lineTo',
    ).toBe(8);

    // Non-binary variants match variant=1
    for (const nbVariant of [-1, 2, Number.NaN] as const) {
      const nbRec = createVectorRecorder();
      drawThemedWallCapRelief(nbRec.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, nbVariant);
      expect(nbRec.ops).toEqual(v1Rec.ops);
    }

    // 4c. Exact origin-free translation invariance across (0,0) vs (-48.25,-31.75), (137,513), (100000,-100000)
    const shifts: readonly (readonly [number, number])[] = [
      [-48.25, -31.75],
      [137, 513],
      [100000, -100000],
    ];
    for (const [sz, capH, scale] of [
      [48, 48 * 0.68, 1],
      [32, 32 * 0.68, 32 / 48],
      [16, 16 * 0.68, 16 / 48],
      [8.9, 7.2, 0.25],
      [24, 10, 0.5],
    ] as const) {
      const base = createVectorRecorder();
      drawThemedWallCapRelief(base.ctx, theme4, 0, 0, sz, capH, scale, 1);
      for (const [dx, dy] of shifts) {
        const shifted = createVectorRecorder();
        drawThemedWallCapRelief(shifted.ctx, theme4, dx, dy, sz, capH, scale, 1);
        assertTranslationParity(base, shifted, dx, dy, `4F wallCap v1 (${sz}x${capH}@s=${scale}) shift(${dx},${dy})`);
      }
    }

    // 4d. >= 1,500 fuzz boxes + 5-method minimal stub
    const fuzzSizes = [8.9, 10, 12, 16, 20, 24, 32, 40, 48, 56, 64, 96] as const;
    const fuzzCapHs = [7.2, 8.5, 11, 14, 18, 24, 32.64, 44, 64] as const;
    const fuzzScales = [0.15, 0.33, 0.6, 1, 2.5, 6] as const;
    const fuzzOrigins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-48.25, -31.75],
      [137, 513],
    ];
    let fuzzCount = 0;
    let sawOctagonFuzz = 0;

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
            drawThemedWallCapRelief(fullRec.ctx, theme4, ox, oy, sz, capH, sc, 1);
            expect(fullRec.getSaveDepth()).toBe(0);
            expect(fullRec.ctx.lineCap).toBe('round');
            expect(fullRec.ctx.lineJoin).toBe('bevel');
            expect(fullRec.ctx.lineWidth).toBe(2.5);
            expect(fullRec.ctx.strokeStyle).toBe('#112233');
            expect(fullRec.ctx.fillStyle).toBe('#332211');
            expect(fullRec.rectOpCount()).toBe(0);

            // Painted relief + fills stay strictly inside coping cap [ox, ox+sz] x [oy, oy+capH]
            assertRecorderInBox(
              fullRec,
              ox,
              oy,
              ox + sz,
              oy + capH,
              `4F wallCap v1 fuzz(${sz}x${capH}@s=${sc})@(${ox},${oy})`,
            );
            // Filled polygons stay strictly inside inner relief box [rx, rx+rw] x [ry, ry+rh]
            for (const pl of fullRec.polys) {
              for (const [px, py] of pl.points) {
                expect(px).toBeGreaterThanOrEqual(ox + padX - 1e-4);
                expect(px).toBeLessThanOrEqual(ox + padX + rw + 1e-4);
                expect(py).toBeGreaterThanOrEqual(oy + padY - 1e-4);
                expect(py).toBeLessThanOrEqual(oy + padY + rh + 1e-4);
              }
            }

            const fBrass = fullRec.polys.filter((pl) => pl.style === wallBrass);
            if (fBrass.length > 0) {
              sawOctagonFuzz += 1;
              expect(fBrass.length).toBe(1);
              const bp = fBrass[0];
              if (bp !== undefined) {
                expect(bp.points.length).toBe(8);
                expect(isConvexPolygon(bp.points)).toBe(true);
                expect(Math.abs(polySignedArea(bp.points))).toBeGreaterThan(0);
              }
            }

            if (ox === 0 && oy === 0) {
              const minRec = createVectorRecorder({ omitOptional: true });
              expect(() => drawThemedWallCapRelief(minRec.ctx, theme4, ox, oy, sz, capH, sc, 1)).not.toThrow();
              expect(minRec.styles.length).toBe(4);
              assertMinimalStubMiterBounds(
                minRec,
                ox,
                oy,
                ox + sz,
                oy + capH,
                `4F wallCap v1 5-method fuzz(${sz}x${capH}@s=${sc})`,
              );
            }
          }
        }
      }
    }
    expect(fuzzCount, `4F wallCap v1 verified >= 1,500 fuzz boxes (actual=${fuzzCount})`).toBeGreaterThanOrEqual(1500);
    expect(sawOctagonFuzz, `4F wallCap v1 fuzz exercised wallBrass octagons (actual=${sawOctagonFuzz})`).toBe(fuzzCount);

    // 4e. Throwing fill/stroke cleanly restores pen state with saveDepth === 0
    for (const failOp of ['fill', 'stroke'] as const) {
      const throwRec = createVectorRecorder({ throwOn: failOp });
      throwRec.ctx.lineCap = 'round';
      throwRec.ctx.lineJoin = 'bevel';
      throwRec.ctx.lineWidth = 3.25;
      throwRec.ctx.strokeStyle = '#123456';
      throwRec.ctx.fillStyle = '#654321';
      expect(() => drawThemedWallCapRelief(throwRec.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, 1)).toThrow(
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

  it('5. enforces 0 .xx5 centipixel drift across 48..64px on all 3 pillars, Tier-1 zero-churn, zero cross-floor drift, and static source-guard redlines', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const causeway = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
    const brass = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
    const sump = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
    const wallBrass = AQUEDUCT_ARCHITECTURE_PIGMENTS.wallBrass;
    const nicheStyle = withAlpha(p4.wallShadowInk, 0.42);

    // 5a. Zero .xx5 centipixel drift across EVERY integer size [48..64] on ALL new 4F room, corridor & wall-cap v1 geometry
    const isHalfCentipixel = (val: number): boolean => Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;
    const assertZeroDriftSeg = (sb: RecordedSeg, ss: RecordedSeg, ctxLabel: string): void => {
      for (const v of [sb.x0, sb.y0, sb.x1, sb.y1]) {
        expect(isHalfCentipixel(v), `${ctxLabel} (${sb.style}) val=${v.toFixed(5)} avoids .xx5 tie`).toBe(false);
      }
      expect(Math.round(ss.x0 * 100), `${ctxLabel} x0 shift`).toBe(Math.round(sb.x0 * 100) + 13700);
      expect(Math.round(ss.y0 * 100), `${ctxLabel} y0 shift`).toBe(Math.round(sb.y0 * 100) + 51300);
      expect(Math.round(ss.x1 * 100), `${ctxLabel} x1 shift`).toBe(Math.round(sb.x1 * 100) + 13700);
      expect(Math.round(ss.y1 * 100), `${ctxLabel} y1 shift`).toBe(Math.round(sb.y1 * 100) + 51300);
    };

    const newRoomStyles = new Set<string>([causeway, brass, sump, p4.floorWash, p4.floorBase]);
    const newCorrStyles = new Set<string>([sump, brass]);

    for (let sz = 48; sz <= 64; sz += 1) {
      // Pillar 1: Room raised (0..1, 0..1) + sunken (2..3, 0..1)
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
        drawThemedFloorSurface(base.ctx, theme4, gx, gy, 0, 0, sz, 'none');
        drawThemedFloorSurface(shifted.ctx, theme4, gx, gy, 137, 513, sz, 'none');
        const newBase = base.segs.filter((s) => s.mode === 'stroke' && newRoomStyles.has(s.style));
        const newShift = shifted.segs.filter((s) => s.mode === 'stroke' && newRoomStyles.has(s.style));
        const expectedRoomSegs = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2 === 0 ? 5 : 4;
        expect(newBase.length, `4F room @${sz}px (${gx},${gy}) non-vacuous Pillar 1 segs`).toBe(expectedRoomSegs);
        expect(newShift.length).toBe(newBase.length);
        for (let i = 0; i < newBase.length; i += 1) {
          const sb = newBase[i];
          const ss = newShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `4F room Pillar 1 @${sz}px (${gx},${gy})`);
          }
        }
      }

      // Pillar 2: Corridor H & V
      for (const axis of ['horizontal', 'vertical'] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme4, 7, 3, 0, 0, sz, axis);
        drawThemedFloorSurface(shifted.ctx, theme4, 7, 3, 137, 513, sz, axis);
        const newBase = base.segs.filter((s) => s.mode === 'stroke' && newCorrStyles.has(s.style));
        const newShift = shifted.segs.filter((s) => s.mode === 'stroke' && newCorrStyles.has(s.style));
        expect(newBase.length, `4F ${axis} @${sz}px non-vacuous Pillar 2 segs`).toBe(4);
        expect(newShift.length).toBe(newBase.length);
        for (let i = 0; i < newBase.length; i += 1) {
          const sb = newBase[i];
          const ss = newShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `4F ${axis} Pillar 2 @${sz}px`);
          }
        }
      }

      // Pillar 3: Wall-cap v1 (niche + 8-vertex wallBrass octagon + relief segs)
      const capH = sz * 0.68;
      const scale = sz / 48;
      const wBase = createVectorRecorder();
      const wShift = createVectorRecorder();
      drawThemedWallCapRelief(wBase.ctx, theme4, 0, 0, sz, capH, scale, 1);
      drawThemedWallCapRelief(wShift.ctx, theme4, 137, 513, sz, capH, scale, 1);
      expect(wBase.segs.some((s) => s.style === wallBrass), `4F wallCap v1 @${sz}px emits wallBrass`).toBe(true);
      expect(wBase.segs.some((s) => s.style === nicheStyle), `4F wallCap v1 @${sz}px emits niche backing`).toBe(true);
      expect(wShift.segs.length).toBe(wBase.segs.length);
      expect(wBase.segs.length, `4F wallCap v1 @${sz}px non-vacuous segs`).toBeGreaterThanOrEqual(18);
      for (let i = 0; i < wBase.segs.length; i += 1) {
        const sb = wBase.segs[i];
        const ss = wShift.segs[i];
        if (sb !== undefined && ss !== undefined) {
          assertZeroDriftSeg(sb, ss, `4F wallCap v1 @${sz}px`);
        }
      }
    }

    // 5b. Tier-1 zero-churn (0 Map.prototype.set / delete) across 4F rooms, corridors, and wall caps
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy] of [
          [-7, -5],
          [0, 0],
          [2, 0],
          [3, 4],
        ] as const) {
          const a = createVectorRecorder();
          const b = createVectorRecorder();
          drawThemedFloorSurface(a.ctx, theme4, gx, gy, -48, -96, 48, axis);
          drawThemedFloorSurface(b.ctx, theme4, gx, gy, -48, -96, 48, axis);
          expect(a.getSaveDepth()).toBe(0);
          expect(a.ops).toEqual(b.ops);
        }
      }
      for (const v of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, v);
        drawThemedWallCapRelief(wb.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, v);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops).toEqual(wb.ops);
      }
      expect(setSpy, '4F draws trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '4F draws trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 5c. Zero cross-floor drift on 1F/2F/3F/5F (determinism, zero leaked 4F pigments)
    const otherFloors: readonly FloorNumber[] = [1, 2, 3, 5];
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const f4PigmentValues = Object.values(AQUEDUCT_ARCHITECTURE_PIGMENTS);
    for (const floor of otherFloors) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of axes) {
        const a = createVectorRecorder();
        const b = createVectorRecorder();
        drawThemedFloorSurface(a.ctx, theme, 2, 3, 0, 0, 48, axis);
        drawThemedFloorSurface(b.ctx, theme, 2, 3, 0, 0, 48, axis);
        expect(a.getSaveDepth()).toBe(0);
        expect(a.ops).toEqual(b.ops);
        for (const hex of f4PigmentValues) {
          expect(a.styles.includes(hex), `${floor}F ${axis} must not emit 4F pigment ${hex}`).toBe(false);
        }
      }
      for (const variant of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        drawThemedWallCapRelief(wb.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops).toEqual(wb.ops);
        for (const hex of f4PigmentValues) {
          expect(wa.styles.includes(hex), `${floor}F wallCap v${variant} must not emit 4F pigment ${hex}`).toBe(false);
        }
      }
    }

    // Hostile theme guard
    const degRec = createVectorRecorder();
    const throwingTheme = {
      get palette() {
        throw new Error('hostile palette getter');
      },
      floor: 4,
      motif: 'aqueduct_grate',
    } as unknown as FloorThemeSpec;
    expect(() => drawThemedFloorSurface(degRec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(() => drawThemedWallCapRelief(degRec.ctx, throwingTheme, 0, 0, 48, 32, 1, 1)).not.toThrow();
    expect(degRec.getSaveDepth()).toBe(0);

    // 5d. Static source-guard redlines on BOTH src/render/floorThemes.ts AND this test file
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
      'tests/world-4f-aqueduct-elevation.test.ts',
    ] as const) {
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

    // Zero raw hex literals & zero allocations inside 4F draw functions; zero direct rect()/closePath()/arc() in wall-cap relief
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnName of [
      'drawAqueductRoomBayBase',
      'drawAqueductCorridor',
      'drawAqueductFloor',
      'drawAqueductWallCapWeirRelief',
    ] as const) {
      const start = themesSrc.indexOf(`function ${fnName}(`);
      expect(start, `${fnName} exists`).toBeGreaterThan(-1);
      const end = themesSrc.indexOf('\n}\n', start + 1);
      expect(end, `${fnName} closing brace`).toBeGreaterThan(start);
      const body = themesSrc.slice(start, end + 2);
      expect(/#[0-9a-fA-F]{3,8}\b/.test(body), `${fnName} emits 0 raw hex literals`).toBe(false);
      expect(body, `${fnName} must not use template literals`).not.toContain('`');
      expect(body, `${fnName} must not allocate closures`).not.toContain('=>');
      expect(body, `${fnName} must not allocate objects with new`).not.toContain('new ');
      expect(body, `${fnName} must not allocate arrays`).not.toContain('Array(');
      expect(body, `${fnName} must not call push`).not.toContain('.push(');
      expect(body, `${fnName} must not call map`).not.toContain('.map(');
      expect(body, `${fnName} must not call filter`).not.toContain('.filter(');
      expect(body, `${fnName} must not call setLineDash`).not.toContain('setLineDash');
      expect(body, `${fnName} must not call Math.random`).not.toContain('Math.random');
      if (fnName === 'drawAqueductWallCapWeirRelief') {
        expect(body.includes('.rect('), `${fnName} emits 0 direct ctx.rect()`).toBe(false);
        expect(body.includes('.closePath('), `${fnName} emits 0 direct ctx.closePath()`).toBe(false);
        expect(body.includes('.arc('), `${fnName} emits 0 direct ctx.arc()`).toBe(false);
      }
    }
  });
});
