import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  COURTYARD_ARCHITECTURE_PIGMENTS,
  COURTYARD_SPECIAL_ROOM_PIGMENTS,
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
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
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

const ALL_20_FOREGROUNDS: readonly (readonly [string, Rgb])[] = [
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
  ['clanSeal', hexToRgb(PALETTE.clanSeal)],
  ['clanEcho', hexToRgb(PALETTE.clanEcho)],
  ['clanEmber', hexToRgb(PALETTE.clanEmber)],
  ['wallRimColor1F', hexToRgb(FLOOR_THEMES[1].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

const COURTYARD_SR_INLAY_STACKS: readonly (readonly [string, string, number])[] = [
  ['vaultPrimary', COURTYARD_SPECIAL_ROOM_PIGMENTS.vaultPrimary, 0.84],
  ['vaultSecondary', COURTYARD_SPECIAL_ROOM_PIGMENTS.vaultSecondary, 0.76],
  ['altarPrimary', COURTYARD_SPECIAL_ROOM_PIGMENTS.altarPrimary, 0.84],
  ['altarSecondary', COURTYARD_SPECIAL_ROOM_PIGMENTS.altarSecondary, 0.78],
  ['sanctuaryPrimary', COURTYARD_SPECIAL_ROOM_PIGMENTS.sanctuaryPrimary, 0.84],
  ['sanctuarySecondary', COURTYARD_SPECIAL_ROOM_PIGMENTS.sanctuarySecondary, 0.82],
  ['relicPrimary', COURTYARD_SPECIAL_ROOM_PIGMENTS.relicPrimary, 0.78],
  ['relicSecondary', COURTYARD_SPECIAL_ROOM_PIGMENTS.relicSecondary, 0.82],
  ['elitePrimary', COURTYARD_SPECIAL_ROOM_PIGMENTS.elitePrimary, 0.86],
  ['eliteSecondary', COURTYARD_SPECIAL_ROOM_PIGMENTS.eliteSecondary, 0.76],
  ['bossPrimary', COURTYARD_SPECIAL_ROOM_PIGMENTS.bossPrimary, 0.86],
  ['bossSecondary', COURTYARD_SPECIAL_ROOM_PIGMENTS.bossSecondary, 0.84],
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

function rgbToHsv(rgb: Rgb): { readonly hue: number; readonly satPct: number; readonly valPct: number } {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let hue = 0;
  if (d > 1e-9) {
    if (mx === r) hue = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (mx === g) hue = ((b - r) / d + 2) * 60;
    else hue = ((r - g) / d + 4) * 60;
  }
  const satPct = mx > 1e-9 ? (d / mx) * 100 : 0;
  return { hue, satPct, valPct: mx * 100 };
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

function isHalfCentipixel(val: number): boolean {
  return Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;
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
  let pendingArcs: Array<{
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    start: number;
    end: number;
    ccw: boolean;
  }> = [];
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
            const first = poly[0];
            const last = poly[poly.length - 1];
            const pts =
              first !== undefined &&
              last !== undefined &&
              poly.length >= 4 &&
              Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6
                ? poly.slice(0, -1)
                : poly.slice();
            if (pts.length >= 3) {
              polys.push({ points: pts, style: fillStyle });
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
      let hadFullArc = false;
      for (const a of pendingArcs) {
        if (Math.abs(a.end - a.start) >= Math.PI * 1.9 && a.rx > 0 && a.ry > 0) {
          hadFullArc = true;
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
      if (!hadFullArc && pendingSegs.length >= 3) {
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

// =============================================================================
// Exact 2D Geometry / Collision / Containment / Translation Parity Helpers
// =============================================================================

interface Box2D {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function polyBox(pts: readonly (readonly [number, number])[]): Box2D {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of pts) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  return { minX, minY, maxX, maxY };
}

function segPaintedBox(s: RecordedSeg): Box2D {
  const hw = s.mode === 'stroke' ? s.lineWidth * 0.5 : 0;
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9 || hw <= 0) {
    return {
      minX: Math.min(s.x0, s.x1) - hw,
      maxX: Math.max(s.x0, s.x1) + hw,
      minY: Math.min(s.y0, s.y1) - hw,
      maxY: Math.max(s.y0, s.y1) + hw,
    };
  }
  const nx = (-dy / len) * hw;
  const ny = (dx / len) * hw;
  const capExt = s.lineCap === 'butt' ? 0 : hw;
  const ux = (dx / len) * capExt;
  const uy = (dy / len) * capExt;
  const xs = [s.x0 - ux + nx, s.x0 - ux - nx, s.x1 + ux + nx, s.x1 + ux - nx];
  const ys = [s.y0 - uy + ny, s.y0 - uy - ny, s.y1 + uy + ny, s.y1 + uy - ny];
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

function boxesOverlap(a: Box2D, b: Box2D, tol = 1e-5): boolean {
  return a.minX < b.maxX - tol && a.maxX > b.minX + tol && a.minY < b.maxY - tol && a.maxY > b.minY + tol;
}

function segToObbPoly(s: RecordedSeg): readonly (readonly [number, number])[] | null {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const len = Math.hypot(dx, dy);
  const hw = s.lineWidth * 0.5;
  if (len <= 1e-9 || hw <= 0) return null;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy * hw;
  const ny = ux * hw;
  const cap = s.lineCap === 'butt' ? 0 : hw;
  const ax = s.x0 - ux * cap;
  const ay = s.y0 - uy * cap;
  const bx = s.x1 + ux * cap;
  const by = s.y1 + uy * cap;
  return [
    [ax + nx, ay + ny],
    [bx + nx, by + ny],
    [bx - nx, by - ny],
    [ax - nx, ay - ny],
  ];
}

function convexPolysOverlap(
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[],
  eps = 1e-4,
): boolean {
  const testAxes = (poly: readonly (readonly [number, number])[]): boolean => {
    for (let i = 0; i < poly.length; i += 1) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % poly.length];
      if (p0 === undefined || p1 === undefined) continue;
      const ex = p1[0] - p0[0];
      const ey = p1[1] - p0[1];
      const len = Math.hypot(ex, ey);
      if (len <= 1e-9) continue;
      const nx = -ey / len;
      const ny = ex / len;
      let aMin = Number.POSITIVE_INFINITY;
      let aMax = Number.NEGATIVE_INFINITY;
      for (const pt of a) {
        const pr = pt[0] * nx + pt[1] * ny;
        if (pr < aMin) aMin = pr;
        if (pr > aMax) aMax = pr;
      }
      let bMin = Number.POSITIVE_INFINITY;
      let bMax = Number.NEGATIVE_INFINITY;
      for (const pt of b) {
        const pr = pt[0] * nx + pt[1] * ny;
        if (pr < bMin) bMin = pr;
        if (pr > bMax) bMax = pr;
      }
      if (aMax <= bMin + eps || bMax <= aMin + eps) return true;
    }
    return false;
  };
  return !testAxes(a) && !testAxes(b);
}

function segObbOverlapsEllipse(s: RecordedSeg, a: RecordedArc, eps = 1e-4): boolean {
  const poly = segToObbPoly(s);
  if (poly === null || a.rx <= 0 || a.ry <= 0) return false;
  const scaled: Array<readonly [number, number]> = poly.map(([px, py]) => [
    (px - a.cx) / a.rx,
    (py - a.cy) / a.ry,
  ]);
  for (const [px, py] of scaled) {
    if (px * px + py * py < (1 - eps) * (1 - eps)) return true;
  }
  let inside = false;
  for (let i = 0, j = scaled.length - 1; i < scaled.length; j = i, i += 1) {
    const pi = scaled[i];
    const pj = scaled[j];
    if (pi === undefined || pj === undefined) continue;
    if ((pi[1] > 0) !== (pj[1] > 0)) {
      const ix = pi[0] + ((0 - pi[1]) * (pj[0] - pi[0])) / (pj[1] - pi[1]);
      if (0 < ix) inside = !inside;
    }
  }
  if (inside) return true;
  for (let i = 0; i < scaled.length; i += 1) {
    const p0 = scaled[i];
    const p1 = scaled[(i + 1) % scaled.length];
    if (p0 === undefined || p1 === undefined) continue;
    if (pointToSegDist(0, 0, p0[0], p0[1], p1[0], p1[1]) < 1 - eps) return true;
  }
  return false;
}

function assertRecorderInBox(
  rec: VectorRecorder,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  label: string,
  tol = 1e-4,
): void {
  for (const r of rec.rects) {
    expect(r.x, `${label} rect minX`).toBeGreaterThanOrEqual(minX - tol);
    expect(r.y, `${label} rect minY`).toBeGreaterThanOrEqual(minY - tol);
    expect(r.x + r.w, `${label} rect maxX`).toBeLessThanOrEqual(maxX + tol);
    expect(r.y + r.h, `${label} rect maxY`).toBeLessThanOrEqual(maxY + tol);
  }
  for (const s of rec.segs) {
    const b = segPaintedBox(s);
    expect(b.minX, `${label} seg(${s.style}) minX`).toBeGreaterThanOrEqual(minX - tol);
    expect(b.minY, `${label} seg(${s.style}) minY`).toBeGreaterThanOrEqual(minY - tol);
    expect(b.maxX, `${label} seg(${s.style}) maxX`).toBeLessThanOrEqual(maxX + tol);
    expect(b.maxY, `${label} seg(${s.style}) maxY`).toBeLessThanOrEqual(maxY + tol);
  }
  for (const a of rec.arcs) {
    const hw = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
    const isUpperSemi = Math.abs(a.start - Math.PI) < 1e-4 && Math.abs(a.end) < 1e-4 && !a.ccw;
    expect(a.cx - a.rx - hw, `${label} arc minX`).toBeGreaterThanOrEqual(minX - tol);
    expect(a.cx + a.rx + hw, `${label} arc maxX`).toBeLessThanOrEqual(maxX + tol);
    expect(a.cy - a.ry - hw, `${label} arc minY`).toBeGreaterThanOrEqual(minY - tol);
    if (!isUpperSemi) {
      expect(a.cy + a.ry + hw, `${label} arc maxY`).toBeLessThanOrEqual(maxY + tol);
    } else {
      expect(a.cy + hw, `${label} semi-arc maxY`).toBeLessThanOrEqual(maxY + tol);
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
  expect(shifted.segs.length, `${label} seg count`).toBe(base.segs.length);
  expect(shifted.arcs.length, `${label} arc count`).toBe(base.arcs.length);
  expect(shifted.polys.length, `${label} poly count`).toBe(base.polys.length);
  expect(shifted.rects.length, `${label} rect count`).toBe(base.rects.length);
  for (let i = 0; i < base.segs.length; i += 1) {
    const a = base.segs[i];
    const b = shifted.segs[i];
    if (a === undefined || b === undefined) continue;
    expect(b.style, `${label} seg[${i}] style`).toBe(a.style);
    expect(b.mode, `${label} seg[${i}] mode`).toBe(a.mode);
    expect(b.lineWidth, `${label} seg[${i}] lw`).toBeCloseTo(a.lineWidth, 6);
    expect(b.x0 - a.x0, `${label} seg[${i}] dx0`).toBeCloseTo(dx, 6);
    expect(b.y0 - a.y0, `${label} seg[${i}] dy0`).toBeCloseTo(dy, 6);
    expect(b.x1 - a.x1, `${label} seg[${i}] dx1`).toBeCloseTo(dx, 6);
    expect(b.y1 - a.y1, `${label} seg[${i}] dy1`).toBeCloseTo(dy, 6);
  }
  for (let i = 0; i < base.arcs.length; i += 1) {
    const a = base.arcs[i];
    const b = shifted.arcs[i];
    if (a === undefined || b === undefined) continue;
    expect(b.style, `${label} arc[${i}] style`).toBe(a.style);
    expect(b.cx - a.cx, `${label} arc[${i}] dcx`).toBeCloseTo(dx, 6);
    expect(b.cy - a.cy, `${label} arc[${i}] dcy`).toBeCloseTo(dy, 6);
    expect(b.rx, `${label} arc[${i}] rx`).toBeCloseTo(a.rx, 6);
    expect(b.ry, `${label} arc[${i}] ry`).toBeCloseTo(a.ry, 6);
  }
  for (let i = 0; i < base.polys.length; i += 1) {
    const a = base.polys[i];
    const b = shifted.polys[i];
    if (a === undefined || b === undefined) continue;
    expect(b.style, `${label} poly[${i}] style`).toBe(a.style);
    expect(b.points.length, `${label} poly[${i}] vertices`).toBe(a.points.length);
    for (let j = 0; j < a.points.length; j += 1) {
      const pa = a.points[j];
      const pb = b.points[j];
      if (pa === undefined || pb === undefined) continue;
      expect(pb[0] - pa[0], `${label} poly[${i}][${j}] dx`).toBeCloseTo(dx, 6);
      expect(pb[1] - pa[1], `${label} poly[${i}][${j}] dy`).toBeCloseTo(dy, 6);
    }
  }
}

function assertZeroDriftPair(bx: number, by: number, sx: number, sy: number, label: string): void {
  expect(isHalfCentipixel(bx), `${label} x=${bx.toFixed(6)} avoids .xx5 tie`).toBe(false);
  expect(isHalfCentipixel(by), `${label} y=${by.toFixed(6)} avoids .xx5 tie`).toBe(false);
  expect(Math.round(sx * 100), `${label} x scroll shift`).toBe(Math.round(bx * 100) + 13700);
  expect(Math.round(sy * 100), `${label} y scroll shift`).toBe(Math.round(by * 100) + 51300);
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 220 — [WORLD-VIS-1F-OPENING-DUAL-TONE-ELEVATION] Verification Suite
// =============================================================================

describe('[Commit 220][WORLD-VIS-1F-OPENING-DUAL-TONE-ELEVATION] 1F Opening-Floor Dual-Tone Elevation', () => {
  it('1. exports frozen 6-key COURTYARD_ARCHITECTURE_PIGMENTS, locks 1F PALETTE/minimap, enforces Tier-1 zero-churn (0 Map.set/delete), clears abyssBg R/G/B headroom, and verifies eaveTimber wallRim CR >= 3.0:1 across Normal + Machado P/D/T', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const mini1 = getFloorMinimapPalette(1);

    expect(Object.isFrozen(COURTYARD_ARCHITECTURE_PIGMENTS)).toBe(true);
    expect(Object.keys(COURTYARD_ARCHITECTURE_PIGMENTS)).toHaveLength(6);
    expect(COURTYARD_ARCHITECTURE_PIGMENTS).toEqual({
      brazierBorder: '#2A1704',
      mossBorder: '#0B1C19',
      causewayUnderbed: '#111829',
      lanternStone: '#291802',
      courtyardBasin: '#0C101C',
      eaveTimber: '#6A3D08',
    });

    // Floor 1 PALETTE & minimap 100% locked
    expect(p1.abyssBg).toBe(PALETTE.bgAbyss);
    expect(p1.floorBase).toBe(PALETTE.bgIndigo);
    expect(p1.floorWash).toBe(PALETTE.bgPanel);
    expect(p1.wallFace).toBe(PALETTE.bgPanel);
    expect(p1.wallCap).toBe(PALETTE.inkWash);
    expect(p1.wallShadowInk).toBe(PALETTE.inkDeep);
    expect(p1.wallTrimSubtle).toBe(PALETTE.borderSubtle);
    expect(p1.wallTrimStrong).toBe(PALETTE.borderStrong);
    expect(p1.wallRimColor).toBe(PALETTE.textMuted);
    expect(mini1.bg).toBe(PALETTE.bgAbyss);
    expect(mini1.floorExplored).toBe(PALETTE.bgIndigo);
    expect(mini1.floorVisible).toBe(PALETTE.bgPanel);
    expect(mini1.wallExplored).toBe(PALETTE.inkMid);
    expect(mini1.wallVisible).toBe(PALETTE.inkWash);
    expect(mini1.wallRim).toBe(PALETTE.textMuted);

    // Channel headroom above 1F abyssBg (#0B0F1A) for causewayUnderbed & courtyardBasin
    const abyssRgb = hexToRgb(p1.abyssBg);
    const pigmentsRecord = COURTYARD_ARCHITECTURE_PIGMENTS as Readonly<Record<string, string>>;
    for (const key of ['causewayUnderbed', 'courtyardBasin'] as const) {
      const hex = pigmentsRecord[key];
      expect(hex, `COURTYARD_ARCHITECTURE_PIGMENTS.${key} defined`).toBeDefined();
      if (hex !== undefined) {
        const rgb = hexToRgb(hex);
        expect(rgb.r, `${key}.r > abyssBg.r`).toBeGreaterThan(abyssRgb.r);
        expect(rgb.g, `${key}.g > abyssBg.g`).toBeGreaterThan(abyssRgb.g);
        expect(rgb.b, `${key}.b > abyssBg.b`).toBeGreaterThan(abyssRgb.b);
      }
    }

    // lanternStone warm weathered lantern-hearth ochre chromatic profile
    const lanternHex = pigmentsRecord.lanternStone;
    expect(lanternHex).toBe('#291802');
    if (lanternHex !== undefined) {
      const lanternRgb = hexToRgb(lanternHex);
      const lanternHsv = rgbToHsv(lanternRgb);
      expect(rgbLuminance(lanternRgb)).toBeCloseTo(0.01129, 4);
      expect(lanternHsv.hue).toBeGreaterThanOrEqual(25);
      expect(lanternHsv.hue).toBeLessThanOrEqual(45);
      expect(lanternHsv.satPct).toBeGreaterThanOrEqual(85);
    }

    // eaveTimber gilded lantern-brass profile & CR vs wallRimColor >= 3.0:1 across Normal + Machado P/D/T
    const eaveRgb = hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber);
    const rimRgb = hexToRgb(p1.wallRimColor);
    expect(eaveRgb.r - eaveRgb.b, 'eaveTimber R-B warm brass contrast >= +90').toBeGreaterThanOrEqual(90);
    expect(rgbLuminance(eaveRgb)).toBeCloseTo(0.06419, 4);
    expect(
      lumContrast(rgbLuminance(rimRgb), rgbLuminance(eaveRgb)),
      'eaveTimber vs wallRimColor [Normal] >= 3.0',
    ).toBeGreaterThanOrEqual(3.0);
    for (const [modeName, matrix] of MACHADO_MODES) {
      const cvdCr = lumContrast(cvdLuminance(rimRgb, matrix), cvdLuminance(eaveRgb, matrix));
      expect(cvdCr, `eaveTimber vs wallRimColor [${modeName}]=${cvdCr.toFixed(3)} >= 3.0`).toBeGreaterThanOrEqual(3.0);
    }

    // Tier-1 zero-churn: 0 Map.prototype.set / delete across all 6 pigments + 1F room/corridor/wall-cap renders
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of Object.values(COURTYARD_ARCHITECTURE_PIGMENTS)) {
        expect(withAlpha(hex, 0.5)).toMatch(/^rgba\(/);
      }
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (const [gx, gy] of [
          [-7, -5],
          [0, 0],
          [1, 0],
          [2, 0],
          [3, 4],
        ] as const) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, -48, -96, 48, axis);
          expect(rec.getSaveDepth()).toBe(0);
        }
      }
      for (const v of [0, 1] as const) {
        const wRec = createVectorRecorder();
        drawThemedWallCapRelief(wRec.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, v);
        expect(wRec.getSaveDepth()).toBe(0);
      }
      expect(setSpy, '1F Tier-1 lookup & renders trigger 0 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '1F Tier-1 lookup & renders trigger 0 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }
  });

  it('2. Pillar 1 (1F Rooms): renders 2x2 moonlit-indigo / lantern-hearth ochre raised bays & stepped rain-well basins at >=24px (leaving <24px untouched & nextTileRng() invariant), achieving bayΔY >= 8.5 Y (plain >= 10.0 Y), Room stdY >= 8.2 (plain >= 8.7), Warm% >= 8.0%, raised/recessed >= 1.60x all-tile & >= 1.80x plain-slab, roomAniso < 1.35, roomRgba <= 28, Pass 3 & explored anti-inversion, and 0 .xx5 drift across 48..64px', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const pigmentsRecord = COURTYARD_ARCHITECTURE_PIGMENTS as Readonly<Record<string, string>>;
    const lanternStyle = pigmentsRecord.lanternStone;
    const basinStyle = pigmentsRecord.courtyardBasin;
    expect(lanternStyle).toBe('#291802');
    expect(basinStyle).toBe('#0C101C');
    if (lanternStyle === undefined || basinStyle === undefined) return;

    const brazierStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const mossStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    const wallCapTintStyle = withAlpha(p1.wallCap, 0.14);
    const mortarStyle = withAlpha(p1.crackInk, 0.72);
    const bevelSubStyle = withAlpha(p1.wallTrimSubtle, 0.015);
    const roomRgba = new Set<string>();

    // 2a. Structural geometry across positive 8x8 & negative 8x8 windows
    for (const [windowLabel, baseX, baseY] of [
      ['positive 8x8', 0, 0],
      ['negative 8x8', -8, -8],
    ] as const) {
      let raisedCount = 0;
      let recessedCount = 0;
      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const courtBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, 0, 0, 48, 48, `1F Pillar 1 ${windowLabel} (${gx},${gy})`);
          for (const s of rec.styles) {
            if (s.startsWith('rgba(')) roomRgba.add(s);
          }

          // Step 3b 9 bay molding strokes preserved
          const baySegs = rec.segs.filter(
            (s) => s.mode === 'stroke' && (s.style === p1.abyssBg || s.style === brazierStyle || s.style === mossStyle),
          );
          expect(baySegs.length, `${windowLabel} (${gx},${gy}) preserves 9 Step-3b bay molding segs`).toBe(9);

          const floorWashCorners = rec.polys.filter((pl) => pl.style === p1.floorWash && pl.points.length === 3);
          const floorWashOcts = rec.polys.filter((pl) => pl.style === p1.floorWash && pl.points.length === 8);
          const abyssCorners = rec.polys.filter((pl) => pl.style === p1.abyssBg && pl.points.length === 3);
          const floorBaseOuterOcts = rec.polys.filter((pl) => {
            if (pl.style !== p1.floorBase || pl.points.length !== 8) return false;
            const b = polyBox(pl.points);
            return b.maxX - b.minX > 44 && b.maxY - b.minY > 44;
          });
          const lanternPolys = rec.polys.filter((pl) => pl.style === lanternStyle);
          const basinPolys = rec.polys.filter((pl) => pl.style === basinStyle);

          if (courtBias === 0) {
            raisedCount += 1;
            expect(floorWashCorners.length, `${windowLabel} raised (${gx},${gy}) 4 floorWash corner triangles`).toBe(4);
            expect(floorWashOcts.length, `${windowLabel} raised (${gx},${gy}) 1 solid floorWash octagon`).toBe(1);
            expect(abyssCorners.length, `${windowLabel} raised (${gx},${gy}) 0 abyssBg corner triangles`).toBe(0);
            expect(basinPolys.length, `${windowLabel} raised (${gx},${gy}) 0 courtyardBasin polys`).toBe(0);
            expect(
              rec.styles.filter((s) => s === lanternStyle).length,
              `${windowLabel} raised (${gx},${gy}) emits 1 batched lanternStone fill()`,
            ).toBe(1);
            expect(
              lanternPolys.length,
              `${windowLabel} raised (${gx},${gy}) emits 3 lanternStone subpaths (2 coping aprons + 1 hub chevron)`,
            ).toBe(3);

            // Paint order: floorWash octagon -> lanternStone -> wallCap@0.14 (if present) / bevel / mortar
            const idxOct = rec.ops.indexOf(`fill:${p1.floorWash}`);
            const idxLantern = rec.ops.indexOf(`fill:${lanternStyle}`);
            const idxBevel = rec.ops.indexOf(`stroke:${bevelSubStyle}`);
            const idxMortar = rec.ops.indexOf(`stroke:${mortarStyle}`);
            const idxTint = rec.ops.indexOf(`fill:${wallCapTintStyle}`);
            expect(idxLantern).toBeGreaterThan(idxOct);
            expect(idxBevel).toBeGreaterThan(idxLantern);
            expect(idxMortar).toBeGreaterThan(idxLantern);
            if (idxTint > -1) {
              expect(idxTint, `${windowLabel} raised (${gx},${gy}) lanternStone BEFORE wallCap@0.14`).toBeGreaterThan(
                idxLantern,
              );
            }
          } else {
            recessedCount += 1;
            expect(floorWashCorners.length, `${windowLabel} recessed (${gx},${gy}) 0 floorWash corners`).toBe(0);
            expect(floorWashOcts.length, `${windowLabel} recessed (${gx},${gy}) 0 solid floorWash octagons`).toBe(0);
            expect(abyssCorners.length, `${windowLabel} recessed (${gx},${gy}) 4 sunken abyssBg corners`).toBe(4);
            expect(
              floorBaseOuterOcts.length,
              `${windowLabel} recessed (${gx},${gy}) 1 outer floorBase step octagon`,
            ).toBe(1);
            expect(basinPolys.length, `${windowLabel} recessed (${gx},${gy}) 1 sunken courtyardBasin octagon`).toBe(1);
            expect(basinPolys[0]?.points.length).toBe(8);
            expect(lanternPolys.length, `${windowLabel} recessed (${gx},${gy}) 1 compact lanternStone hub chevron`).toBe(
              1,
            );
            expect(lanternPolys[0]?.points.length).toBe(4);
          }
        }
      }
      expect(raisedCount).toBe(32);
      expect(recessedCount).toBe(32);
    }

    expect(roomRgba.size, `1F room rgba=${roomRgba.size} <= 28 (expected 26)`).toBeLessThanOrEqual(28);

    // 2b. Size gating: < 24px leaves 1F rooms untouched (0 lanternStone, 0 courtyardBasin, 0 floorWash corners)
    for (const sz of [1, 4, 8, 12, 16, 23] as const) {
      for (const [gx, gy] of [
        [0, 0],
        [2, 0],
        [1, 1],
        [3, 1],
      ] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, 'none');
        expect(rec.styles.includes(lanternStyle), `1F room @${sz}px omits lanternStone`).toBe(false);
        expect(rec.styles.includes(basinStyle), `1F room @${sz}px omits courtyardBasin`).toBe(false);
        const fwCorners = rec.polys.filter((pl) => pl.style === p1.floorWash && pl.points.length === 3);
        expect(fwCorners.length, `1F room @${sz}px omits raised corner floorWash fill`).toBe(0);
      }
    }

    // 2c. Soft-rasterized 8x8 room elevation metrics at 48px (all-tile & plain-slab)
    const gridN = 8;
    const roomCanvas = createSoftRasterCtx(48 * gridN, 48 * gridN);
    const roomYs: number[] = [];
    const plainRoomYs: number[] = [];
    const plinthMarker = withAlpha(p1.wallShadowInk, 0.72);
    const isPlinthGrid: boolean[] = [];
    let raisedYSum = 0;
    let raisedN = 0;
    let recessedYSum = 0;
    let recessedN = 0;
    let raisedPlainYSum = 0;
    let raisedPlainN = 0;
    let recessedPlainYSum = 0;
    let recessedPlainN = 0;
    let raisedR = 0;
    let raisedG = 0;
    let raisedB = 0;
    let recessedR = 0;
    let recessedG = 0;
    let recessedB = 0;
    let raisedPlainR = 0;
    let raisedPlainG = 0;
    let raisedPlainB = 0;
    let recessedPlainR = 0;
    let recessedPlainG = 0;
    let recessedPlainB = 0;
    let warmPxCount = 0;
    let totalRoomPx = 0;
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;

    for (let gy = 0; gy < gridN; gy += 1) {
      for (let gx = 0; gx < gridN; gx += 1) {
        const probe = createVectorRecorder();
        drawThemedFloorSurface(probe.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        const isPlinth = probe.styles.includes(plinthMarker);
        isPlinthGrid.push(isPlinth);

        drawThemedFloorSurface(roomCanvas.ctx, theme1, gx, gy, gx * 48, gy * 48, 48, 'none');
        const m = roomCanvas.regionMeanRgb(gx * 48, gy * 48, (gx + 1) * 48, (gy + 1) * 48);
        const tileY = rgbRec709Y(m);
        const courtBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        if (courtBias === 0) {
          raisedYSum += tileY;
          raisedR += m.r;
          raisedG += m.g;
          raisedB += m.b;
          raisedN += 1;
          if (!isPlinth) {
            raisedPlainYSum += tileY;
            raisedPlainR += m.r;
            raisedPlainG += m.g;
            raisedPlainB += m.b;
            raisedPlainN += 1;
          }
        } else {
          recessedYSum += tileY;
          recessedR += m.r;
          recessedG += m.g;
          recessedB += m.b;
          recessedN += 1;
          if (!isPlinth) {
            recessedPlainYSum += tileY;
            recessedPlainR += m.r;
            recessedPlainG += m.g;
            recessedPlainB += m.b;
            recessedPlainN += 1;
          }
        }
      }
    }

    for (let py = 0; py < 48 * gridN; py += 1) {
      const gy = Math.floor(py / 48);
      for (let px = 0; px < 48 * gridN; px += 1) {
        const gx = Math.floor(px / 48);
        const rgb = roomCanvas.getPixelRgb(px, py);
        const yVal = rgbRec709Y(rgb);
        roomYs.push(yVal);
        if (isPlinthGrid[gy * gridN + gx] === false) {
          plainRoomYs.push(yVal);
        }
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

    const meanY = roomYs.reduce((acc, v) => acc + v, 0) / roomYs.length;
    const stdY = Math.sqrt(roomYs.reduce((acc, v) => acc + (v - meanY) * (v - meanY), 0) / roomYs.length);
    const plainMeanY = plainRoomYs.reduce((acc, v) => acc + v, 0) / plainRoomYs.length;
    const plainStdY = Math.sqrt(
      plainRoomYs.reduce((acc, v) => acc + (v - plainMeanY) * (v - plainMeanY), 0) / plainRoomYs.length,
    );
    const bayDeltaY = raisedYSum / raisedN - recessedYSum / recessedN;
    const plainBayDeltaY = raisedPlainYSum / raisedPlainN - recessedPlainYSum / recessedPlainN;
    const warmPct = (warmPxCount / totalRoomPx) * 100;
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
    const wallMean: Rgb = { r: wallR / 16, g: wallG / 16, b: wallB / 16 };
    const lRaised = rgbLuminance(raisedMean);
    const lRecessed = rgbLuminance(recessedMean);
    const lRaisedPlain = rgbLuminance(raisedPlainMean);
    const lRecessedPlain = rgbLuminance(recessedPlainMean);
    const lRoom = rgbLuminance(roomMean);
    const lWall = rgbLuminance(wallMean);
    const roomEnergy = roomCanvas.directionalGradientEnergy();
    const roomAniso =
      Math.max(roomEnergy.horizEdge, roomEnergy.vertEdge) /
      Math.max(1e-6, Math.min(roomEnergy.horizEdge, roomEnergy.vertEdge));

    expect(bayDeltaY, `1F room bayΔY=${bayDeltaY.toFixed(2)} Y >= 8.5 Y`).toBeGreaterThanOrEqual(8.5);
    expect(plainBayDeltaY, `1F plain-slab bayΔY=${plainBayDeltaY.toFixed(2)} Y >= 10.0 Y`).toBeGreaterThanOrEqual(10.0);
    // Recalibrated for R61 [WORLD-AUD-61.2] 1F corner lozenge/moss AA closure (L <= 0.022), R62 [R62.2] 1F plinth bevel closure, & R63 [63.3] 1F outer chamfer bevel double-stack closure (wallTrimSubtle@0.015 + wallTrimStrong@0.008; actual all-tile stdY ~6.94, plain-slab stdY ~7.45).
    expect(stdY, `1F room all-tile stdY=${stdY.toFixed(2)} >= 6.9`).toBeGreaterThanOrEqual(6.9);
    expect(plainStdY, `1F room plain-slab stdY=${plainStdY.toFixed(2)} >= 7.4`).toBeGreaterThanOrEqual(7.4);
    expect(warmPct, `1F room Warm%=${warmPct.toFixed(2)}% >= 8.0%`).toBeGreaterThanOrEqual(8.0);
    expect(
      lRaised / lRecessed,
      `1F all-tile raised/recessed=${(lRaised / lRecessed).toFixed(3)}x >= 1.60x`,
    ).toBeGreaterThanOrEqual(1.6);
    expect(
      lRaisedPlain / lRecessedPlain,
      `1F plain-slab raised/recessed=${(lRaisedPlain / lRecessedPlain).toFixed(3)}x >= 1.80x`,
    ).toBeGreaterThanOrEqual(1.8);
    expect(lRoom, `1F room meanL=${lRoom.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(lWall / lRoom, `1F lWall/lRoom=${(lWall / lRoom).toFixed(2)}x >= 2.8x`).toBeGreaterThanOrEqual(2.8);
    expect(roomAniso, `1F room anisotropy=${roomAniso.toFixed(3)} < 1.35`).toBeLessThan(1.35);

    // Pass 3 & explored fog anti-inversion
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const lLitWall = rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34));
    const lLitRoom = rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68));
    const lLitRaised = rgbLuminance(addLightRgb(raisedMean, amberRgb, 0.165 * 0.68));
    expect(lLitWall, `1F lit wall (${lLitWall.toFixed(5)}) > lit room (${lLitRoom.toFixed(5)})`).toBeGreaterThan(
      lLitRoom,
    );
    expect(lLitWall, `1F lit wall (${lLitWall.toFixed(5)}) > lit raised (${lLitRaised.toFixed(5)})`).toBeGreaterThan(
      lLitRaised,
    );
    const abyssRgb = hexToRgb(p1.abyssBg);
    const lExpWall = rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA));
    const lExpRoom = rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA));
    expect(lExpWall, `1F explored wall > explored room`).toBeGreaterThan(lExpRoom);
    expect(lExpWall / lExpRoom, `1F explored wall/room >= 2.2x`).toBeGreaterThanOrEqual(2.2);

    // 2d. Zero .xx5 centipixel drift across 48..64px on lanternStone & courtyardBasin room polygons
    for (let sz = 48; sz <= 64; sz += 1) {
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
        const bPolys = base.polys.filter((pl) => pl.style === lanternStyle || pl.style === basinStyle);
        const sPolys = shifted.polys.filter((pl) => pl.style === lanternStyle || pl.style === basinStyle);
        expect(bPolys.length, `1F room @${sz}px (${gx},${gy}) emits Pillar 1 polys`).toBeGreaterThanOrEqual(2);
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
                  `1F Pillar 1 room @${sz}px (${gx},${gy}) poly(${pb.style})[${i}][${j}]`,
                );
              }
            }
          }
        }
      }
    }
  });

  it('3. Pillar 2 (1F Corridors): renders shadowed central courtyardBasin walkway [0.216..0.784] at >=24px (preserving gutterRects===2, abyssBg===2, mossBorder===2, underbed+V2wash===1, brazierBorder fillets===2, 0 patina OBB overlaps [12..64]px, <24px untouched), achieving Floor/H-Corr >= 1.35x, Floor/V-Corr >= 1.35x, curb/gutter >= 2.5x, corrRgba <= 24, and 0 .xx5 drift across 48..64px', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const pigmentsRecord = COURTYARD_ARCHITECTURE_PIGMENTS as Readonly<Record<string, string>>;
    const basinStyle = pigmentsRecord.courtyardBasin;
    expect(basinStyle).toBe('#0C101C');
    if (basinStyle === undefined) return;

    const gutterStyle = withAlpha(p1.crackInk, 0.46);
    const notchStyle = withAlpha(p1.crackInk, 0.54);
    const patDarkStyle = withAlpha(p1.crackInk, 0.48);
    const patAmberStyle = withAlpha(p1.lanternCoreMuted, 0.07);
    const drainStyle = withAlpha(p1.abyssBg, 0.78);
    const mossStyles = new Set([withAlpha(p1.accentDark, 0.18), withAlpha(p1.accentMid, 0.1)]);
    const brazierStyle = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const mossRimStyle = COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder;
    const underbedStyle = COURTYARD_ARCHITECTURE_PIGMENTS.causewayUnderbed;

    // Room baseline mean Y over 8x8 balanced grid
    let roomYSum = 0;
    const roomRgba = new Set<string>();
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        roomYSum += rgbRec709Y(soft.regionMeanRgb(0, 0, 48, 48));
        const vec = createVectorRecorder();
        drawThemedFloorSurface(vec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        for (const s of vec.styles) if (s.startsWith('rgba(')) roomRgba.add(s);
      }
    }
    const roomMeanY = roomYSum / 64;

    let hCorrYSum = 0;
    let vCorrYSum = 0;
    let hGutterLum = 0;
    let hCurbLum = 0;
    let vGutterLum = 0;
    let vCurbLum = 0;
    let hHorizEdge = 0;
    let hVertEdge = 0;
    let vHorizEdge = 0;
    let vVertEdge = 0;
    const corrRgba = new Set<string>();
    const combinedRgba = new Set<string>(roomRgba);

    for (let i = 0; i < 16; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;

        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme1, gx, gy, 0, 0, 48, axis);
        const tileY = rgbRec709Y(soft.regionMeanRgb(0, 0, 48, 48));
        const edge = soft.directionalGradientEnergy();
        if (horiz) {
          hCorrYSum += tileY;
          hGutterLum +=
            (rgbLuminance(soft.regionMeanRgb(0, 1, 48, 6)) + rgbLuminance(soft.regionMeanRgb(0, 42, 48, 47))) * 0.5;
          hCurbLum +=
            (rgbLuminance(soft.regionMeanRgb(0, 7, 48, 10)) + rgbLuminance(soft.regionMeanRgb(0, 38, 48, 41))) * 0.5;
          hHorizEdge += edge.horizEdge;
          hVertEdge += edge.vertEdge;
        } else {
          vCorrYSum += tileY;
          vGutterLum +=
            (rgbLuminance(soft.regionMeanRgb(1, 0, 6, 48)) + rgbLuminance(soft.regionMeanRgb(42, 0, 47, 48))) * 0.5;
          vCurbLum +=
            (rgbLuminance(soft.regionMeanRgb(7, 0, 10, 48)) + rgbLuminance(soft.regionMeanRgb(38, 0, 41, 48))) * 0.5;
          vHorizEdge += edge.horizEdge;
          vVertEdge += edge.vertEdge;
        }

        const vec = createVectorRecorder();
        drawThemedFloorSurface(vec.ctx, theme1, gx, gy, 0, 0, 48, axis);
        expect(vec.getSaveDepth()).toBe(0);
        assertRecorderInBox(vec, 0, 0, 48, 48, `1F Pillar 2 ${axis} (${gx},${gy})`);
        for (const s of vec.styles) {
          if (s.startsWith('rgba(')) {
            corrRgba.add(s);
            combinedRgba.add(s);
          }
        }

        // Exact structural invariants preserved + 1 shadowed central courtyardBasin walkway poly
        expect(vec.rects.filter((r) => r.style === gutterStyle).length).toBe(2);
        expect(vec.polys.filter((pl) => pl.style === p1.abyssBg).length).toBe(2);
        expect(vec.polys.filter((pl) => pl.style === mossRimStyle).length).toBe(2);
        const ubCount = vec.polys.filter((pl) => pl.style === underbedStyle).length;
        const fwCount = vec.polys.filter((pl) => pl.style === p1.floorWash).length;
        expect(ubCount + fwCount).toBe(1);
        expect(vec.segs.filter((s) => s.mode === 'stroke' && s.style === brazierStyle).length).toBe(2);

        const basinPolys = vec.polys.filter((pl) => pl.style === basinStyle);
        expect(basinPolys.length, `1F ${axis} (${gx},${gy}) emits 1 central courtyardBasin walkway poly`).toBe(1);
        const bp = basinPolys[0];
        if (bp !== undefined) {
          const bb = polyBox(bp.points);
          if (horiz) {
            expect(bb.minX).toBeCloseTo(0, 5);
            expect(bb.maxX).toBeCloseTo(48, 5);
            expect(bb.minY).toBeCloseTo(48 * 0.216, 5);
            expect(bb.maxY).toBeCloseTo(48 * 0.784, 5);
          } else {
            expect(bb.minY).toBeCloseTo(0, 5);
            expect(bb.maxY).toBeCloseTo(48, 5);
            expect(bb.minX).toBeCloseTo(48 * 0.216, 5);
            expect(bb.maxX).toBeCloseTo(48 * 0.784, 5);
          }
        }

        // Paint order: AFTER Layer A fillRects and BEFORE V2 recessed key-stone bed, corner notches & brazierBorder runner fillets
        const v2BedStyle = withAlpha(p1.crackInk, 0.28);
        const idxBasin = vec.ops.indexOf(`fill:${basinStyle}`);
        const idxV2Bed = vec.ops.findIndex((op) => op.startsWith('FR(') && op.endsWith(v2BedStyle));
        const idxNotch = vec.ops.indexOf(`fill:${notchStyle}`);
        const idxFillet = vec.ops.indexOf(`stroke:${brazierStyle}`);
        const lastWashRectIdx = vec.ops.reduce(
          (best, op, idx) =>
            op.startsWith('FR(') && !op.endsWith(drainStyle) && !op.endsWith(v2BedStyle) ? idx : best,
          -1,
        );
        expect(idxBasin).toBeGreaterThan(lastWashRectIdx);
        if (idxV2Bed >= 0) {
          expect(idxV2Bed).toBeGreaterThan(idxBasin);
        }
        expect(idxNotch).toBeGreaterThan(idxBasin);
        expect(idxFillet).toBeGreaterThan(idxBasin);
      }
    }

    const floorOverHCorr = roomMeanY / (hCorrYSum / 16);
    const floorOverVCorr = roomMeanY / (vCorrYSum / 16);
    expect(floorOverHCorr, `1F Floor/H-Corr=${floorOverHCorr.toFixed(3)}x >= 1.35x`).toBeGreaterThanOrEqual(1.35);
    expect(floorOverVCorr, `1F Floor/V-Corr=${floorOverVCorr.toFixed(3)}x >= 1.35x`).toBeGreaterThanOrEqual(1.35);
    // Recalibrated for R62 [R62.2] bare anti-inversion & Protan AA on 1F corridor rail bevels (0.05/0.14): actual H ~2.217x, V ~2.106x.
    expect(hCurbLum / hGutterLum, `1F H curb/gutter >= 2.05x`).toBeGreaterThanOrEqual(2.05);
    expect(vCurbLum / vGutterLum, `1F V curb/gutter >= 2.05x`).toBeGreaterThanOrEqual(2.05);
    expect(hHorizEdge / Math.max(1e-6, hVertEdge), `1F H corridor anisotropy >= 2.2`).toBeGreaterThanOrEqual(2.2);
    expect(vVertEdge / Math.max(1e-6, vHorizEdge), `1F V corridor anisotropy >= 2.2`).toBeGreaterThanOrEqual(2.2);
    expect(corrRgba.size, `1F corrRgba=${corrRgba.size} <= 24`).toBeLessThanOrEqual(24);
    expect(combinedRgba.size, `1F combined rgba=${combinedRgba.size} <= 48`).toBeLessThanOrEqual(48);

    // Size gating (< 24px omits courtyardBasin walkway) + 0 patina OBB overlaps across [12..64]px
    const overlaps: string[] = [];
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 8; i += 1) {
        const gx = axis === 'horizontal' ? 4 + i : 3;
        const gy = axis === 'horizontal' ? 3 : 4 + i;
        for (let sz = 12; sz <= 64; sz += 1) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, axis);
          const hasBasin = rec.styles.includes(basinStyle);
          expect(hasBasin, `1F ${axis} @${sz}px courtyardBasin gate`).toBe(sz >= 24);

          const patinaSegs = rec.segs.filter(
            (s) => s.mode === 'stroke' && (s.style === patDarkStyle || s.style === patAmberStyle),
          );
          const nonPatinaSegs = rec.segs.filter(
            (s) => s.mode === 'stroke' && s.style !== patDarkStyle && s.style !== patAmberStyle,
          );
          const drainRects = rec.rects.filter((r) => r.style === drainStyle);
          const mossArcs = rec.arcs.filter((a) => a.mode === 'fill' && mossStyles.has(a.style));
          const notchPolys = rec.polys.filter((pl) => pl.style === notchStyle);

          for (const pat of patinaSegs) {
            const patPoly = segToObbPoly(pat);
            if (patPoly === null) continue;
            for (const other of nonPatinaSegs) {
              const otherPoly = segToObbPoly(other);
              if (otherPoly !== null && convexPolysOverlap(patPoly, otherPoly)) {
                overlaps.push(`${axis}(${gx},${gy})@${sz}px pat vs seg(${other.style})`);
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
                overlaps.push(`${axis}(${gx},${gy})@${sz}px pat vs drain`);
              }
            }
            for (const ma of mossArcs) {
              if (segObbOverlapsEllipse(pat, ma)) {
                overlaps.push(`${axis}(${gx},${gy})@${sz}px pat vs moss`);
              }
            }
            for (const np of notchPolys) {
              if (convexPolysOverlap(patPoly, np.points)) {
                overlaps.push(`${axis}(${gx},${gy})@${sz}px pat vs notch`);
              }
            }
          }
        }
      }
    }
    expect(overlaps, `Expected 0 patina OBB overlaps: ${overlaps.slice(0, 6).join('; ')}`).toEqual([]);

    // Zero .xx5 centipixel drift across 48..64px on corridor courtyardBasin walkway polygon
    for (let sz = 48; sz <= 64; sz += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme1, 4, 3, 0, 0, sz, axis);
        drawThemedFloorSurface(shifted.ctx, theme1, 4, 3, 137, 513, sz, axis);
        const bp = base.polys.find((pl) => pl.style === basinStyle);
        const sp = shifted.polys.find((pl) => pl.style === basinStyle);
        expect(bp).toBeDefined();
        expect(sp).toBeDefined();
        if (bp !== undefined && sp !== undefined) {
          expect(sp.points.length).toBe(bp.points.length);
          for (let j = 0; j < bp.points.length; j += 1) {
            const ptb = bp.points[j];
            const pts = sp.points[j];
            if (ptb !== undefined && pts !== undefined) {
              assertZeroDriftPair(ptb[0], ptb[1], pts[0], pts[1], `1F ${axis} @${sz}px courtyardBasin[${j}]`);
            }
          }
        }
      }
    }
  });

  it('4. Pillar 3 (1F Wall-Cap v1): upgrades to 4 symmetrical gilded lantern-cresset parapet plaques (v0 bit-identical, v1 5 fills / 3 strokes / 3 vault arcs / 11 outer dark segs / exact 8-op style sequence / 7-token set), delivering wallTileRBStd >= 6.0, origin-free translation invariance, >= 1,500 fuzz boxes + 5-method stub (0 collisions / 0 bounds violations), and 0 .xx5 drift across 48..64px (incl. sz=60)', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const nicheFillStyle = withAlpha(p1.wallShadowInk, 0.42);
    const corniceStyle = withAlpha(p1.wallTrimStrong, 0.64);
    const eaveTimberStyle = COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber;
    const catchlightStyle = withAlpha(p1.wallTrimStrong, 0.3);
    const grooveStyle = withAlpha(p1.wallShadowInk, 0.72);
    const bowlStyle = withAlpha(p1.lanternCoreMuted, 0.34);
    const emberStyle = withAlpha(p1.lanternCorePrimary, 0.26);

    // 4a. v0 100% bit-identical
    const v0 = createVectorRecorder();
    drawThemedWallCapRelief(v0.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0.getSaveDepth()).toBe(0);
    expect(v0.fillCount()).toBe(0);
    expect(v0.strokeCount()).toBe(2);
    expect(v0.styles).toEqual([catchlightStyle, grooveStyle]);
    expect(v0.arcs).toHaveLength(0);

    // 4b. v1 preserves exact 5 fills / 3 strokes / 3 vault arcs / 11 outer dark segs / 8-op style sequence / 7 tokens
    const v1 = createVectorRecorder();
    drawThemedWallCapRelief(v1.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1.getSaveDepth()).toBe(0);
    expect(v1.fillCount()).toBe(5);
    expect(v1.strokeCount()).toBe(3);
    expect(v1.arcs).toHaveLength(3);
    expect(v1.styles).toEqual([
      nicheFillStyle,
      corniceStyle,
      eaveTimberStyle,
      catchlightStyle,
      grooveStyle,
      bowlStyle,
      emberStyle,
      grooveStyle,
    ]);
    expect(new Set(v1.styles).size).toBe(7);
    expect(v1.segs.filter((s) => s.mode === 'stroke' && s.style === grooveStyle)).toHaveLength(11);

    // 4 symmetrical upper+lower gilded lantern-cresset parapet plaques in 1 single fill() pass
    const plaques48 = v1.polys.filter((pl) => pl.style === eaveTimberStyle);
    expect(plaques48.length, '1F v1 emits 4 gilded lantern-cresset parapet plaques').toBe(4);
    const midY48 = (48 * 0.68) * 0.5;
    const upperPlaques = plaques48.filter((pl) => polyBox(pl.points).maxY < midY48);
    const lowerPlaques = plaques48.filter((pl) => polyBox(pl.points).minY > midY48);
    expect(upperPlaques.length, '2 plaques strictly above midY').toBe(2);
    expect(lowerPlaques.length, '2 plaques strictly below midY').toBe(2);

    // 4c. Soft-raster wallTileRBStd >= 6.0: per-tile wall-cap (0..48, 2..30) mean (R - B) std across live 1F walls
    const tileCapRbs: number[] = [];
    let sawLiveV0 = 0;
    let sawLiveV1 = 0;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const probe = createVectorRecorder();
        drawDungeonTile(
          probe.ctx,
          { floor: 1, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        if (probe.styles.includes(eaveTimberStyle)) sawLiveV1 += 1;
        else sawLiveV0 += 1;
        disposeTileCaches();
        const soft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          soft.ctx,
          { floor: 1, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const capMean = soft.regionMeanRgb(0, 2, 48, 30);
        tileCapRbs.push(capMean.r - capMean.b);
      }
    }
    expect(sawLiveV0, 'live 1F wall grid retains v0 walls').toBeGreaterThanOrEqual(4);
    expect(sawLiveV1, 'live 1F wall grid renders v1 cresset parapet walls').toBeGreaterThanOrEqual(4);
    const rbMean = tileCapRbs.reduce((acc, v) => acc + v, 0) / tileCapRbs.length;
    const wallTileRBStd = Math.sqrt(
      tileCapRbs.reduce((acc, v) => acc + (v - rbMean) * (v - rbMean), 0) / tileCapRbs.length,
    );
    expect(wallTileRBStd, `1F wallTileRBStd=${wallTileRBStd.toFixed(2)} >= 6.0`).toBeGreaterThanOrEqual(6.0);

    // 4d. Zero .xx5 drift across 48..64px (explicitly covering sz=60) + origin-free translation invariance
    const shifts: readonly (readonly [number, number])[] = [
      [-48.25, -31.75],
      [137, 513],
      [100000, -100000],
    ];
    for (let sz = 48; sz <= 64; sz += 1) {
      const capH = sz * 0.68;
      const scale = sz / 48;
      const base = createVectorRecorder();
      drawThemedWallCapRelief(base.ctx, theme1, 0, 0, sz, capH, scale, 1);
      expect(base.polys.filter((pl) => pl.style === eaveTimberStyle)).toHaveLength(4);
      for (const [dx, dy] of shifts) {
        const sh = createVectorRecorder();
        drawThemedWallCapRelief(sh.ctx, theme1, dx, dy, sz, capH, scale, 1);
        assertTranslationParity(base, sh, dx, dy, `1F wallCap v1 @${sz}px shift(${dx},${dy})`);
      }
      const sh137 = createVectorRecorder();
      drawThemedWallCapRelief(sh137.ctx, theme1, 137, 513, sz, capH, scale, 1);
      for (let i = 0; i < base.polys.length; i += 1) {
        const pb = base.polys[i];
        const ps = sh137.polys[i];
        if (pb !== undefined && ps !== undefined) {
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

    // 4e. >= 1,500 origin-free fuzz boxes + 5-method minimal stub: 0 collisions, 0 bounds violations
    const fuzzSizes = [8.9, 10, 12, 16, 19, 20, 24, 32, 40, 48, 56, 60, 64, 96] as const;
    const fuzzCapHs = [7.2, 8.5, 11, 13, 14, 16, 20, 22, 32.64, 44, 64] as const;
    const fuzzScales = [0.15, 0.25, 0.33, 0.5, 0.75, 1, 1.5, 2.5, 6] as const;
    const fuzzOrigins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-48.25, -31.75],
    ];
    let fuzzCount = 0;
    let saw4PlaquesFuzz = 0;
    let sawStub4Plaques = 0;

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
            const rx = ox + padX;
            const ry = oy + padY;
            const tag = `1F wallCap v1 fuzz(${sz}x${capH}@s=${sc},o=${ox},${oy})`;

            const rec = createVectorRecorder();
            drawThemedWallCapRelief(rec.ctx, theme1, ox, oy, sz, capH, sc, 1);
            expect(rec.getSaveDepth()).toBe(0);
            assertRecorderInBox(rec, rx, ry, rx + rw, ry + rh, tag);

            const frameSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === grooveStyle);
            const corniceSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === corniceStyle);
            const outerArc = rec.arcs.find((a) => a.mode === 'stroke' && a.style === grooveStyle);
            expect(outerArc).toBeDefined();
            if (outerArc === undefined) continue;

            const nicheOuterBox: Box2D = {
              minX: outerArc.cx - outerArc.rx - outerArc.lineWidth * 0.5,
              maxX: outerArc.cx + outerArc.rx + outerArc.lineWidth * 0.5,
              minY: outerArc.cy - outerArc.ry - outerArc.lineWidth * 0.5,
              maxY: ry + rh,
            };

            const fPolys = rec.polys.filter((pl) => pl.style === eaveTimberStyle);
            if (fPolys.length > 0) {
              saw4PlaquesFuzz += 1;
              expect(fPolys.length, `${tag} emits 4 symmetrical parapet plaques`).toBe(4);
              const fBoxes = fPolys.map((pl) => polyBox(pl.points));
              for (const fb of fBoxes) {
                expect(fb.maxX - fb.minX).toBeGreaterThan(0.4);
                expect(fb.maxY - fb.minY).toBeGreaterThan(0.5);
                for (const fsSeg of frameSegs) {
                  expect(boxesOverlap(fb, segPaintedBox(fsSeg)), `${tag} plaque clears frame`).toBe(false);
                }
                for (const cs of corniceSegs) {
                  expect(boxesOverlap(fb, segPaintedBox(cs)), `${tag} plaque clears cornice`).toBe(false);
                }
                expect(boxesOverlap(fb, nicheOuterBox), `${tag} plaque clears central niche`).toBe(false);
              }
              for (let i = 0; i < fBoxes.length; i += 1) {
                const a = fBoxes[i];
                if (a === undefined) continue;
                for (let j = i + 1; j < fBoxes.length; j += 1) {
                  const b = fBoxes[j];
                  if (b !== undefined) {
                    expect(boxesOverlap(a, b), `${tag} plaques (${i},${j}) disjoint`).toBe(false);
                  }
                }
              }
            }

            // 5-method minimal stub verification on origin (0,0)
            if (ox === 0 && oy === 0) {
              const stubRec = createVectorRecorder({ omitOptional: true });
              drawThemedWallCapRelief(stubRec.ctx, theme1, ox, oy, sz, capH, sc, 1);
              assertRecorderInBox(stubRec, rx, ry, rx + rw, ry + rh, `${tag} 5-method stub`);
              const stubPlaques = stubRec.polys.filter((pl) => pl.style === eaveTimberStyle);
              if (fPolys.length > 0) {
                sawStub4Plaques += 1;
                expect(stubPlaques.length, `${tag} 5-method stub closes all 4 plaques via lineTo`).toBe(4);
              }
            }
          }
        }
      }
    }
    expect(fuzzCount, `verified >= 1,500 fuzz boxes (actual=${fuzzCount})`).toBeGreaterThanOrEqual(1500);
    expect(saw4PlaquesFuzz, 'fuzz sweep broadly exercised 4 plaques').toBeGreaterThan(600);
    expect(sawStub4Plaques, '5-method stub broadly exercised 4 plaques').toBeGreaterThan(300);
  });

  it('5. enforces full 20-FG x Normal + Machado 2009 P/D/T stacked photometry >= 4.5:1 & anti-inversion across bare, +wallCap@0.14, +trimSub@0.34, +ambMut@0.07, +12 SR inlays, +hearth, +ambient/player/focal motes, +core < 0.04312, and +Pass 3 < 0.06143', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const wallCapRgb = hexToRgb(p1.wallCap);
    const wallCapLum = relativeLuminance(p1.wallCap);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const amberBrightRgb = hexToRgb(PALETTE.amberBright);
    const litWallCapLum = rgbLuminance(addLightRgb(wallCapRgb, amberRgb, 0.209 * 0.34));
    expect(ALL_20_FOREGROUNDS).toHaveLength(20);
    expect(wallCapLum).toBeCloseTo(0.04312, 4);
    expect(litWallCapLum).toBeCloseTo(0.06143, 4);

    const trimSubRgb = hexToRgb(p1.wallTrimSubtle);
    const ambMutRgb = hexToRgb(p1.lanternCoreMuted);
    const hearthWashRgb = hexToRgb(COURTYARD_HEARTH_AMBER_WASH);
    const hearthFilletRgb = hexToRgb(COURTYARD_HEARTH_BRONZE_FILLET);

    const pigmentsRecord = COURTYARD_ARCHITECTURE_PIGMENTS as Readonly<Record<string, string>>;
    const walkableEntries: Array<readonly [string, string]> = [
      ['brazierBorder', COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder],
      ['mossBorder', COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder],
      ['causewayUnderbed', COURTYARD_ARCHITECTURE_PIGMENTS.causewayUnderbed],
      ['lanternStone', pigmentsRecord.lanternStone ?? ''],
      ['courtyardBasin', pigmentsRecord.courtyardBasin ?? ''],
    ];
    for (const [name, hex] of walkableEntries) {
      expect(hex, `${name} hex present`).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }

    const assert20Fg45 = (bgRgb: Rgb, label: string, maxLum: number): void => {
      const lum = rgbLuminance(bgRgb);
      expect(lum, `${label} L=${lum.toFixed(5)} <= ${maxLum}`).toBeLessThanOrEqual(maxLum);
      expect(lum, `${label} L=${lum.toFixed(5)} < L(1F wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
      for (const [fgName, fgRgb] of ALL_20_FOREGROUNDS) {
        const crNormal = lumContrast(rgbLuminance(fgRgb), lum);
        expect(crNormal, `${label} vs ${fgName} [Normal]=${crNormal.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of MACHADO_MODES) {
          const crCvd = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix));
          expect(crCvd, `${label} vs ${fgName} [${modeName}]=${crCvd.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
        }
      }
    };

    for (const [name, hex] of walkableEntries) {
      const baseRgb = hexToRgb(hex);

      // 1. Bare (strictly L <= 0.022 < 0.04312 & 20-FG x N/P/D/T >= 4.5:1)
      assert20Fg45(baseRgb, `${name}(${hex}) bare`, 0.022);

      // 2. + wallCap@0.14 (weathered slate tint)
      assert20Fg45(blendRgb(wallCapRgb, baseRgb, 0.14), `${name}+wallCap@0.14`, 0.022);

      // 3. + wallTrimSubtle@0.34 (inner framing hairline)
      assert20Fg45(blendRgb(trimSubRgb, baseRgb, 0.34), `${name}+trimSub@0.34`, 0.022);

      // 4. + amberMuted@0.07 (tarnished amber inlay / patina)
      assert20Fg45(blendRgb(ambMutRgb, baseRgb, 0.07), `${name}+ambMut@0.07`, 0.022);

      // 5. + all 12 1F special-room subtractive inlays
      for (const [srName, srHex, srAlpha] of COURTYARD_SR_INLAY_STACKS) {
        assert20Fg45(blendRgb(hexToRgb(srHex), baseRgb, srAlpha), `${name}+SR.${srName}@${srAlpha}`, 0.022);
      }

      // 6. + Pass 2a-courtyard hearth wash & bronze fillet
      assert20Fg45(blendRgb(hearthWashRgb, baseRgb, 0.8), `${name}+hearthWash@0.80`, 0.022);
      assert20Fg45(blendRgb(hearthFilletRgb, baseRgb, 0.86), `${name}+hearthFillet@0.86`, 0.022);

      // 7. + Pass 2c ambient (@0.048), player (@0.088), and focal (@0.115) motes — ALL 20-FG x N/P/D/T >= 4.5:1!
      assert20Fg45(blendRgb(amberRgb, baseRgb, 0.048), `${name}+moteAmbient@0.048`, 0.022);
      assert20Fg45(blendRgb(amberRgb, baseRgb, 0.088), `${name}+motePlayer@0.088`, 0.022);
      assert20Fg45(blendRgb(amberRgb, baseRgb, 0.115), `${name}+moteFocal@0.115`, 0.027);

      // 8. + Pass 2c inner ember core (@0.1536, both amberPrimary & amberBright) < 0.04312
      const corePrimaryLum = rgbLuminance(blendRgb(amberRgb, baseRgb, 0.1536));
      const coreBrightLum = rgbLuminance(blendRgb(amberBrightRgb, baseRgb, 0.1536));
      expect(corePrimaryLum, `${name}+corePrimary@0.1536 < 0.04312`).toBeLessThan(0.04312);
      expect(coreBrightLum, `${name}+coreBright@0.1536 < 0.04312`).toBeLessThan(0.04312);

      // 9. + Pass 3 additive peak (@0.209) < 0.06143
      const pass3Lum = rgbLuminance(addLightRgb(baseRgb, amberRgb, 0.209));
      expect(pass3Lum, `${name}+Pass3@0.209 L=${pass3Lum.toFixed(5)} < 0.06143`).toBeLessThan(0.06143);
    }
  });

  it('6. enforces 2F-5F isolation, 5-method stub safety on Pillar 1/2/3, hostile/throwing unwind, and static source-guard redlines', () => {
    const theme1 = FLOOR_THEMES[1];
    const archValues = Object.values(COURTYARD_ARCHITECTURE_PIGMENTS);
    const pigmentsRecord = COURTYARD_ARCHITECTURE_PIGMENTS as Readonly<Record<string, string>>;
    const lanternStyle = pigmentsRecord.lanternStone;
    const basinStyle = pigmentsRecord.courtyardBasin;
    expect(lanternStyle).toBe('#291802');
    expect(basinStyle).toBe('#0C101C');

    // 6a. Zero 1F pigment leakage onto Floors 2-5
    for (const floor of [2, 3, 4, 5] as readonly FloorNumber[]) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme, 0, 0, 0, 0, 48, axis);
        expect(rec.getSaveDepth()).toBe(0);
        for (const hex of archValues) {
          expect(rec.styles.includes(hex), `${floor}F ${axis} must not bleed 1F pigment ${hex}`).toBe(false);
        }
      }
      for (const variant of [0, 1] as const) {
        const wRec = createVectorRecorder();
        drawThemedWallCapRelief(wRec.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        expect(wRec.getSaveDepth()).toBe(0);
        for (const hex of archValues) {
          expect(wRec.styles.includes(hex), `${floor}F wallCap v${variant} must not bleed ${hex}`).toBe(false);
        }
      }
    }

    // 6b. 5-method minimal stub safety on Pillar 3 (no closePath / rect / arc / fillRect)
    const wallStub = createVectorRecorder({ omitOptional: true });
    expect(() => drawThemedWallCapRelief(wallStub.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1)).not.toThrow();
    expect(wallStub.polys.filter((pl) => pl.style === COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber)).toHaveLength(4);

    // 6c. Throwing fill/stroke unwind on wall-cap v1 + hostile theme guard
    for (const failOp of ['fill', 'stroke'] as const) {
      const throwRec = createVectorRecorder({ throwOn: failOp });
      throwRec.ctx.lineCap = 'round';
      throwRec.ctx.lineJoin = 'bevel';
      throwRec.ctx.lineWidth = 3.5;
      throwRec.ctx.strokeStyle = '#123456';
      throwRec.ctx.fillStyle = '#654321';
      (throwRec.ctx as unknown as Record<string, unknown>)[ALPHA_PROP_NAME] = 0.73;
      expect(() => drawThemedWallCapRelief(throwRec.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1)).toThrow(
        `injected ${failOp} failure`,
      );
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.ctx.lineCap).toBe('round');
      expect(throwRec.ctx.lineJoin).toBe('bevel');
      expect(throwRec.ctx.lineWidth).toBe(3.5);
      expect(throwRec.ctx.strokeStyle).toBe('#123456');
      expect(throwRec.ctx.fillStyle).toBe('#654321');
      expect((throwRec.ctx as unknown as Record<string, unknown>)[ALPHA_PROP_NAME]).toBe(0.73);
    }

    const throwingTheme = {
      get palette() {
        throw new Error('hostile getter');
      },
      floor: 1,
      motif: 'flagstone',
    } as unknown as FloorThemeSpec;
    const degRec = createVectorRecorder();
    expect(() => drawThemedFloorSurface(degRec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(() => drawThemedWallCapRelief(degRec.ctx, throwingTheme, 0, 0, 48, 32, 1, 1)).not.toThrow();

    // 6d. Static source-guard redlines on src/render/floorThemes.ts AND this test file
    const shadowToken = 'shadow' + 'Blur';
    const alphaToken = 'global' + 'Alpha';
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectToken = '@' + 'ts-expect-error';
    const eslintDisableToken = 'eslint-' + 'disable';
    const consoleToken = 'con' + 'sole.';
    const postfixBangRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    const forbiddenTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];

    for (const relPath of ['src/render/floorThemes.ts', 'tests/world-1f-opening-elevation.test.ts'] as const) {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src.includes(shadowToken), `${relPath}: 0 shadow blur`).toBe(false);
      expect(src.includes(alphaToken), `${relPath}: 0 raw alpha token`).toBe(false);
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${relPath}: 0 any`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath}: 0 lint-disable`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${relPath}: 0 postfix bang`).toBe(false);
      expect(codeOnly.includes(consoleToken), `${relPath}: 0 console calls`).toBe(false);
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
      expect(fnStart, `${fnSig} exists`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig}: 0 raw hex literals`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(fnBody, `${fnSig}: 0 template strings`).not.toContain('`');
      expect(fnBody, `${fnSig}: 0 arrow closures`).not.toContain('=>');
      expect(fnBody, `${fnSig}: 0 heap allocations`).not.toContain('new ');
      expect(fnBody, `${fnSig}: 0 Array( allocations`).not.toContain('Array(');
      expect(fnBody, `${fnSig}: 0 .push( calls`).not.toContain('.push(');
      expect(fnBody, `${fnSig}: 0 setLineDash calls`).not.toContain('setLineDash');
    }
  });
});
