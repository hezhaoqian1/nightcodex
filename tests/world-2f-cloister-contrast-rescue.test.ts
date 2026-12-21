import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
  ['wallRimColor', hexToRgb(FLOOR_THEMES[2].palette.wallRimColor)],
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
  readonly rects: RecordedRect[];
  readonly arcs: RecordedArc[];
  readonly styles: string[];
  readonly ops: string[];
  readonly getSaveDepth: () => number;
}

function createVectorRecorder(): VectorRecorder {
  const segs: RecordedSeg[] = [];
  const rects: RecordedRect[] = [];
  const arcs: RecordedArc[] = [];
  const styles: string[] = [];
  const ops: string[] = [];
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
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
      ops.push('save');
    },
    restore(): void {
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
      ops.push('B');
    },
    moveTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
      ops.push(`M(${wx.toFixed(3)},${wy.toFixed(3)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      if (curPt !== null) pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      else subStart = [wx, wy];
      curPt = [wx, wy];
      ops.push(`L(${wx.toFixed(3)},${wy.toFixed(3)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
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
      ops.push(`R(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)})`);
    },
    arc(cx: number, cy: number, r: number, start: number, end: number, ccw = false): void {
      const wcx = toX(cx);
      const wcy = toY(cy);
      const wrx = Math.abs(r * sx);
      const wry = Math.abs(r * sy);
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end, ccw });
      curPt = [wcx + wrx * Math.cos(end), wcy + wry * Math.sin(end)];
      if (subStart === null) subStart = [wcx + wrx * Math.cos(start), wcy + wry * Math.sin(start)];
      ops.push(`A(${wcx.toFixed(3)},${wcy.toFixed(3)},${wrx.toFixed(3)},${wry.toFixed(3)})`);
    },
    closePath(): void {
      if (curPt !== null && subStart !== null && Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
        pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
      ops.push('Z');
    },
    fill(): void {
      styles.push(fillStyle);
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth: 0, style: fillStyle, mode: 'fill' });
      }
      ops.push(`fill:${fillStyle}`);
    },
    stroke(): void {
      styles.push(strokeStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth, lineCap, style: strokeStyle });
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth, style: strokeStyle, mode: 'stroke' });
      }
      ops.push(`stroke:${strokeStyle}`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle });
      ops.push(`FR(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)}):${fillStyle}`);
    },
    strokeRect(): void {},
    setLineDash(): void {},
    createLinearGradient() {
      return {
        addColorStop(_o: number, color: string): void {
          styles.push(color);
        },
      };
    },
    createRadialGradient() {
      return {
        addColorStop(_o: number, color: string): void {
          styles.push(color);
        },
      };
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    segs,
    rects,
    arcs,
    styles,
    ops,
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
      // Approximate upper semicircular arcs as polyline segments for accurate stroke/fill rasterization.
      if (Math.abs(start - Math.PI) < 0.05 && Math.abs(end) < 0.05) {
        const steps = 12;
        let prevX = wcx - wrx;
        let prevY = wcy;
        for (let k = 1; k <= steps; k += 1) {
          const ang = Math.PI - (k / steps) * Math.PI;
          const nx = wcx + Math.cos(ang) * wrx;
          const ny = wcy - Math.sin(ang) * wry;
          pendingSegs.push([prevX, prevY, nx, ny]);
          prevX = nx;
          prevY = ny;
        }
        curPt = [wcx + wrx, wcy];
      }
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
      let horizEdge = 0; // |dL/dy| -> strong on horizontal corridor rails
      let vertEdge = 0; // |dL/dx| -> strong on vertical corridor rails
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

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 211 — [WORLD-VIS-2F-STELE-MIST-CONTRAST-RESCUE] Verification Suite
// =============================================================================

describe('[Commit 211][WORLD-VIS-2F-STELE-MIST-CONTRAST-RESCUE] 2F Broken-Stele Cloister Visual Rescue', () => {
  it('1. de-clutters 2F room floors into monumental 2x2 moonlit sanctuary tablets with expansive calm dark centers, NW moonlit chamfers, and zero mid-center brick grid noise', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const mortarStyle = withAlpha(p2.crackInk, 0.76);
    const nwChamferStyle = withAlpha(p2.wallTrimStrong, 0.007);
    const plaqueFill = withAlpha(p2.floorWash, 0.84);

    let plainTileCount = 0;
    let totalRecessedAreaRatio = 0;
    let totalCenterMortarHits = 0;
    const qNWHasChamfer = [false, false, false, false];

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        expect(rec.getSaveDepth()).toBe(0);

        const qIdx = ((gy & 1) << 1) | (gx & 1);
        const hasOuterChamferSeg = rec.segs.some(
          (s) =>
            s.style === nwChamferStyle &&
            ((Math.abs(s.y0 - s.y1) < 1e-4 && s.y0 < 6) || (Math.abs(s.x0 - s.x1) < 1e-4 && s.x0 < 6)),
        );
        if (hasOuterChamferSeg) qNWHasChamfer[qIdx] = true;

        const isPlaque = rec.styles.includes(plaqueFill);
        if (isPlaque) continue;

        plainTileCount += 1;
        // Expansive serene dark recessed sanctuary inner court (p.floorBase well covers >= 40% of plain tile vs old ~14%)
        const floorBaseRects = rec.rects.filter((r) => r.style === p2.floorBase);
        expect(floorBaseRects).toHaveLength(2);
        const well = floorBaseRects[1];
        expect(well).toBeDefined();
        if (well !== undefined) {
          const areaRatio = (well.w * well.h) / (48 * 48);
          expect(areaRatio, `2F plain (${gx},${gy}) calm recessed court area=${(areaRatio * 100).toFixed(1)}% >= 40%`).toBeGreaterThanOrEqual(0.4);
          totalRecessedAreaRatio += areaRatio;
        }

        // ZERO small-brick horizontal/vertical grid mortar lines slicing through the calm center [14..34] x [14..34]
        const mortarSegs = rec.segs.filter((s) => s.style === mortarStyle);
        for (const s of mortarSegs) {
          const isHoriz = Math.abs(s.y0 - s.y1) < 1e-4;
          const isVert = Math.abs(s.x0 - s.x1) < 1e-4;
          if (isHoriz && s.y0 > 13.5 && s.y0 < 34.5) totalCenterMortarHits += 1;
          if (isVert && s.x0 > 13.5 && s.x0 < 34.5 && Math.max(s.y0, s.y1) > 13.5 && Math.min(s.y0, s.y1) < 34.5) {
            totalCenterMortarHits += 1;
          }
        }
      }
    }

    expect(plainTileCount).toBeGreaterThanOrEqual(36);
    expect(totalRecessedAreaRatio / plainTileCount).toBeGreaterThanOrEqual(0.44);
    expect(totalCenterMortarHits, '2F plain room centers [14..34]^2 must have 0 small-brick grid mortar lines').toBe(0);

    // 2x2 superblock NW moonlit chamfer appears on qx=0 / qy=0 outer edges (NW, NE, SW) and NOT on SE inner quadrant
    expect(qNWHasChamfer[0], '2x2 NW quadrant (0,0) emits outer NW moonlit chamfer').toBe(true);
    expect(qNWHasChamfer[1], '2x2 NE quadrant (1,0) emits outer N moonlit chamfer').toBe(true);
    expect(qNWHasChamfer[2], '2x2 SW quadrant (0,1) emits outer W moonlit chamfer').toBe(true);
    expect(qNWHasChamfer[3], '2x2 SE quadrant (1,1) omits outer NW chamfer').toBe(false);
  });

  it('2. delivers measurable 2F room-vs-corridor architectural & photometric separation (sunken gutters, raised parallel moonlit runner curbs, transverse threshold sleepers & orthogonal directional edge energy)', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // Sample 16 room tiles, 16 horizontal corridor tiles, and 16 vertical corridor tiles at 48x48
    let roomMeanYSum = 0;
    let hCorrMeanYSum = 0;
    let vCorrMeanYSum = 0;
    let roomHorizEdge = 0;
    let roomVertEdge = 0;
    let hGutterLumSum = 0;
    let hCurbLumSum = 0;
    let hCorrCenterLumSum = 0;
    let hHorizEdge = 0;
    let hVertEdge = 0;
    let vGutterLumSum = 0;
    let vCurbLumSum = 0;
    let vCorrCenterLumSum = 0;
    let vHorizEdge = 0;
    let vVertEdge = 0;

    let hSawThresholdSleeper = 0;
    let vSawThresholdSleeper = 0;
    const roomRgba = new Set<string>();
    const corrRgba = new Set<string>();

    const rgbRec709Y = (c: Rgb): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

    for (let i = 0; i < 16; i += 1) {
      const gx = i % 4;
      const gy = Math.floor(i / 4);

      const roomSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(roomSoft.ctx, theme2, gx, gy, 0, 0, 48, 'none');
      roomMeanYSum += rgbRec709Y(roomSoft.regionMeanRgb(0, 0, 48, 48));
      const re = roomSoft.directionalGradientEnergy();
      roomHorizEdge += re.horizEdge;
      roomVertEdge += re.vertEdge;

      const roomVec = createVectorRecorder();
      drawThemedFloorSurface(roomVec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
      for (const s of roomVec.styles) if (s.startsWith('rgba(')) roomRgba.add(s);

      // Horizontal corridor tile
      const hSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(hSoft.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
      hCorrMeanYSum += rgbRec709Y(hSoft.regionMeanRgb(0, 0, 48, 48));
      const hGutterTop = rgbLuminance(hSoft.regionMeanRgb(0, 1, 48, 7));
      const hGutterBot = rgbLuminance(hSoft.regionMeanRgb(0, 41, 48, 47));
      const hCurbTop = rgbLuminance(hSoft.regionMeanRgb(0, 8, 48, 12));
      const hCurbBot = rgbLuminance(hSoft.regionMeanRgb(0, 36, 48, 40));
      hGutterLumSum += (hGutterTop + hGutterBot) * 0.5;
      hCurbLumSum += (hCurbTop + hCurbBot) * 0.5;
      hCorrCenterLumSum += rgbLuminance(hSoft.regionMeanRgb(0, 14, 48, 34));
      const he = hSoft.directionalGradientEnergy();
      hHorizEdge += he.horizEdge;
      hVertEdge += he.vertEdge;

      const hVec = createVectorRecorder();
      drawThemedFloorSurface(hVec.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
      expect(hVec.getSaveDepth()).toBe(0);
      for (const s of hVec.styles) if (s.startsWith('rgba(')) corrRgba.add(s);
      // Verify sunken gutter wallShadowInk + raised curb floorWash + transverse sleeper inside [0.15..0.85]
      expect(hVec.rects.some((r) => r.style === p2.wallShadowInk && r.w === 48 && r.h === 48)).toBe(true);
      expect(hVec.rects.some((r) => r.style === p2.floorWash && r.w === 48 && r.h < 6)).toBe(true);
      if (hVec.rects.some((r) => r.style === p2.floorWash && r.w > 1 && r.w < 6 && r.h > 20 && r.x > 48 * 0.14 && r.x + r.w < 48 * 0.86)) {
        hSawThresholdSleeper += 1;
      }

      // Vertical corridor tile
      const vSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(vSoft.ctx, theme2, 3, 4 + i, 0, 0, 48, 'vertical');
      vCorrMeanYSum += rgbRec709Y(vSoft.regionMeanRgb(0, 0, 48, 48));
      const vGutterL = rgbLuminance(vSoft.regionMeanRgb(1, 0, 7, 48));
      const vGutterR = rgbLuminance(vSoft.regionMeanRgb(41, 0, 47, 48));
      const vCurbL = rgbLuminance(vSoft.regionMeanRgb(8, 0, 12, 48));
      const vCurbR = rgbLuminance(vSoft.regionMeanRgb(36, 0, 40, 48));
      vGutterLumSum += (vGutterL + vGutterR) * 0.5;
      vCurbLumSum += (vCurbL + vCurbR) * 0.5;
      vCorrCenterLumSum += rgbLuminance(vSoft.regionMeanRgb(14, 0, 34, 48));
      const ve = vSoft.directionalGradientEnergy();
      vHorizEdge += ve.horizEdge;
      vVertEdge += ve.vertEdge;

      const vVec = createVectorRecorder();
      drawThemedFloorSurface(vVec.ctx, theme2, 3, 4 + i, 0, 0, 48, 'vertical');
      expect(vVec.getSaveDepth()).toBe(0);
      for (const s of vVec.styles) if (s.startsWith('rgba(')) corrRgba.add(s);
      if (vVec.rects.some((r) => r.style === p2.floorWash && r.h > 1 && r.h < 6 && r.w > 20 && r.y > 48 * 0.14 && r.y + r.h < 48 * 0.86)) {
        vSawThresholdSleeper += 1;
      }
    }

    const meanRoomY = roomMeanYSum / 16;
    const meanHCorrY = hCorrMeanYSum / 16;
    const meanVCorrY = vCorrMeanYSum / 16;
    const meanHGutterLum = hGutterLumSum / 16;
    const meanHCurbLum = hCurbLumSum / 16;
    const meanHCorrCenterLum = hCorrCenterLumSum / 16;
    const meanVGutterLum = vGutterLumSum / 16;
    const meanVCurbLum = vCurbLumSum / 16;
    const meanVCorrCenterLum = vCorrCenterLumSum / 16;

    // 1. Sunken gutters are strictly darker than raised parallel moonlit runner curbs (>= 2.2x luminance lift!)
    expect(meanHCurbLum / meanHGutterLum, `2F H corridor curb/gutter ratio=${(meanHCurbLum / meanHGutterLum).toFixed(2)}x >= 2.2x`).toBeGreaterThanOrEqual(2.2);
    expect(meanVCurbLum / meanVGutterLum, `2F V corridor curb/gutter ratio=${(meanVCurbLum / meanVGutterLum).toFixed(2)}x >= 2.2x`).toBeGreaterThanOrEqual(2.2);

    // 2. Commit 221 architectural room-vs-corridor separation (Floor/H-Corr >= 1.40x, Floor/V-Corr >= 1.40x)
    //    and raised runner curbs framing sunken obsidian cloister centers (>= 2.0x curb/center) with zero [61.1] spikes!
    expect(meanRoomY / meanHCorrY, `2F Floor/H-Corr separation=${(meanRoomY / meanHCorrY).toFixed(2)}x >= 1.40x`).toBeGreaterThanOrEqual(1.4);
    expect(meanRoomY / meanVCorrY, `2F Floor/V-Corr separation=${(meanRoomY / meanVCorrY).toFixed(2)}x >= 1.40x`).toBeGreaterThanOrEqual(1.4);
    expect(meanHCurbLum / meanHCorrCenterLum, `2F H corridor curb vs sunken channel=${(meanHCurbLum / meanHCorrCenterLum).toFixed(2)}x >= 2.0x`).toBeGreaterThanOrEqual(2.0);
    expect(meanVCurbLum / meanVCorrCenterLum, `2F V corridor curb vs sunken channel=${(meanVCurbLum / meanVCorrCenterLum).toFixed(2)}x >= 2.0x`).toBeGreaterThanOrEqual(2.0);

    // 3. Strong orthogonal directional anisotropy: H corridors strongly favor horizEdge, V corridors strongly favor vertEdge, while rooms stay balanced!
    const hRatio = hHorizEdge / Math.max(1e-6, hVertEdge);
    const vRatio = vVertEdge / Math.max(1e-6, vHorizEdge);
    const roomAniso = Math.max(roomHorizEdge, roomVertEdge) / Math.max(1e-6, Math.min(roomHorizEdge, roomVertEdge));
    expect(hRatio, `2F H corridor directional ratio=${hRatio.toFixed(2)} >= 2.0`).toBeGreaterThanOrEqual(2.0);
    expect(vRatio, `2F V corridor directional ratio=${vRatio.toFixed(2)} >= 2.0`).toBeGreaterThanOrEqual(2.0);
    expect(roomAniso, `2F room directional anisotropy=${roomAniso.toFixed(2)} < 1.35 (balanced 2x2 tablets)`).toBeLessThan(1.35);

    // 4. Every corridor tile (>=16px) renders spaced transverse broken-stele threshold sleepers strictly clearing [0.14, 0.86]
    expect(hSawThresholdSleeper).toBe(16);
    expect(vSawThresholdSleeper).toBe(16);

    // 5. Strict finite rgba() budgets preserved (<= 24 rooms, <= 24 corridors)
    expect(roomRgba.size, `2F room rgba budget=${roomRgba.size} <= 24`).toBeLessThanOrEqual(24);
    expect(corrRgba.size, `2F corridor rgba budget=${corrRgba.size} <= 24`).toBeLessThanOrEqual(24);
  });

  it('3. sculpts high-contrast, grayscale-legible 2.5D moonlit stele wall-cap reliefs (v0 arched stepped stele tablet & v1 moonlit cornice pediment) with zero .xx5 centipixel drift', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // 3a. Variant 0: Stepped-shoulder vaulted-arch stele tablet (0 fills, 2 strokes, arched crown, mutually distinct from all 10 variants)
    const v0Rec = createVectorRecorder();
    drawThemedWallCapRelief(v0Rec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0Rec.getSaveDepth()).toBe(0);
    expect(v0Rec.styles).toEqual([withAlpha(p2.wallTrimStrong, 0.3), withAlpha(p2.wallShadowInk, 0.72)]);
    expect(v0Rec.arcs.filter((a) => a.mode === 'stroke')).toHaveLength(2);

    const all10Sigs = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const variant of [0, 1] as const) {
        const rec = createVectorRecorder();
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant);
        all10Sigs.add(rec.ops.join('|'));
      }
    }
    expect(all10Sigs.size).toBe(10);

    // 3b. Variant 1: Capped moonlit wallTrimStrong@0.40 stepped pediment cornice highlight over
    //     opaque wallCeladonPlaque (#135243, R64 [64.2] dead wallShadowInk@0.42 removed) keeps
    //     wallRimColor CR >= 3.2:1 (N/P/D/T) while preserving >= 1.5:1 plaque relief & >= 2.6:1 groove contrast
    const v1Rec = createVectorRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    const moonCorniceStyle = withAlpha(p2.wallTrimStrong, 0.4);
    expect(v1Rec.styles).toContain(moonCorniceStyle);
    expect(v1Rec.arcs.some((a) => a.mode === 'stroke' && a.style === moonCorniceStyle)).toBe(true);

    const liftedCapRgb = blendRgb(hexToRgb(STELE_LIMESTONE_COPING_LIGHT), hexToRgb(p2.wallCap), 0.26);
    const plaqueRgb = hexToRgb('#135243');
    const grooveRgb = blendRgb(hexToRgb(p2.wallShadowInk), liftedCapRgb, 0.72);
    const moonCorniceRgb = blendRgb(hexToRgb(p2.wallTrimStrong), plaqueRgb, 0.4);
    const crOverPlaque = lumContrast(rgbLuminance(moonCorniceRgb), rgbLuminance(plaqueRgb));
    const crOverGroove = lumContrast(rgbLuminance(moonCorniceRgb), rgbLuminance(grooveRgb));
    const crVsWallRim = lumContrast(rgbLuminance(hexToRgb(p2.wallRimColor)), rgbLuminance(moonCorniceRgb));
    expect(crOverPlaque, `v1 moonlit cornice vs celadon plaque grayscale CR=${crOverPlaque.toFixed(2)} >= 1.5`).toBeGreaterThanOrEqual(1.5);
    expect(crOverGroove, `v1 moonlit cornice vs carved shadow groove grayscale CR=${crOverGroove.toFixed(2)} >= 2.6`).toBeGreaterThanOrEqual(2.6);
    expect(crVsWallRim, `v1 moonlit cornice vs wallRimColor CR=${crVsWallRim.toFixed(2)} >= 3.2`).toBeGreaterThanOrEqual(3.2);

    // 3c. Zero .xx5 centipixel ties on Variant 1 moonlit cornice across EVERY integer size [48..64]
    for (let sz = 48; sz <= 64; sz += 1) {
      const capH = sz * 0.68;
      const scale = sz / 48;
      const rec = createVectorRecorder();
      drawThemedWallCapRelief(rec.ctx, theme2, 0, 0, sz, capH, scale, 1);
      const moonSegs = rec.segs.filter((s) => s.style === moonCorniceStyle);
      expect(moonSegs.length, `@${sz}px v1 moonlit cornice must emit stepped cornice segments`).toBeGreaterThanOrEqual(4);
      for (const s of moonSegs) {
        for (const val of [s.x0, s.y0, s.x1, s.y1]) {
          const frac = (((val * 100) % 1) + 1) % 1;
          expect(Math.abs(frac - 0.5), `@${sz}px moonlit cornice val=${val.toFixed(5)} avoids .xx5 tie`).toBeGreaterThan(1e-4);
        }
      }
    }
  });

  it('4. enforces locked palette, zero frost-aqua leakage, 5-floor hue isolation, strengthened anti-inversion (L_floor < L_wall), and WCAG 2.1 AA >= 4.5:1 (Normal + Machado P/D/T)', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // 4a. Locked palette hexes unchanged
    expect(p2.abyssBg).toBe('#040603');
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

    // 4b. ZERO frost-aqua (H in [170°, 210°] with S >= 20% OR accentDark/Mid/Bright) across ALL static 2F surfaces
    const frostHexSet = new Set([p2.accentDark, p2.accentMid, p2.accentBright].map((h) => h.toUpperCase()));
    const checkNoFrostAqua = (style: string, ctxLabel: string): void => {
      if (frostHexSet.has(style.toUpperCase())) {
        throw new Error(`Frost-aqua hex leaked on ${ctxLabel}: ${style}`);
      }
      const parsed = parseColorStyle(style);
      if (parsed === null) return;
      const hsv = rgbToHsv(parsed);
      const isCyanFrost = hsv.hue >= 170 && hsv.hue <= 210 && hsv.satPct >= 20;
      expect(isCyanFrost, `${ctxLabel} style=${style} (H=${hsv.hue.toFixed(1)}°, S=${hsv.satPct.toFixed(1)}%) must not be frost-aqua`).toBe(false);
    };

    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, 48, axis);
          for (const st of rec.styles) checkNoFrostAqua(st, `2F ${axis} (${gx},${gy})`);
        }
      }
    }
    for (const v of [0, 1] as const) {
      const rec = createVectorRecorder();
      drawThemedWallCapRelief(rec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, v);
      for (const st of rec.styles) checkNoFrostAqua(st, `2F wallCap v${v}`);
    }
    for (let gx = 0; gx < 10; gx += 1) {
      const rec = createVectorRecorder();
      drawDungeonTile(rec.ctx, { floor: 2, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false }, 0, 0, 48, 0);
      for (const st of rec.styles) checkNoFrostAqua(st, `2F wall (${gx},2)`);
    }

    // 4c. Live rendered photometry: anti-inversion L_floor < L_wall across room & corridor, and strengthened wall/floor contrast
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
            { floor: 2, gridX: i % 4, gridY: Math.floor(i / 4), walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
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
          drawThemedFloorSurface(soft.ctx, theme2, i % 4, Math.floor(i / 4), 0, 0, 48, axis);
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

    expect(lRoom, `anti-inversion L_room=${lRoom.toFixed(5)} < L_wall=${lWall.toFixed(5)}`).toBeLessThan(lWall);
    expect(lHCorr, `anti-inversion L_hCorr=${lHCorr.toFixed(5)} < L_wall=${lWall.toFixed(5)}`).toBeLessThan(lWall);
    expect(lVCorr, `anti-inversion L_vCorr=${lVCorr.toFixed(5)} < L_wall=${lWall.toFixed(5)}`).toBeLessThan(lWall);
    expect(lRoom, `2F room mean L=${lRoom.toFixed(5)} <= 0.012`).toBeLessThanOrEqual(0.012);
    expect(lWall, `2F wallCap mean L=${lWall.toFixed(5)} >= 0.079`).toBeGreaterThanOrEqual(0.079);

    const unlitCr = lumContrast(lWall, lRoom);
    expect(unlitCr, `2F strengthened unlit wall/room CR=${unlitCr.toFixed(3)} >= 2.22`).toBeGreaterThanOrEqual(2.22);

    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const litCr = lumContrast(
      rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34)),
      rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68)),
    );
    expect(litCr, `2F room-lit wall/room CR=${litCr.toFixed(3)} >= 1.80`).toBeGreaterThanOrEqual(1.8);

    const abyssRgb = hexToRgb(p2.abyssBg);
    const exploredCr = lumContrast(
      rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA)),
      rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA)),
    );
    expect(exploredCr, `2F explored wall/room CR=${exploredCr.toFixed(3)} >= 1.68`).toBeGreaterThanOrEqual(1.68);

    // 4d. 2F walkable hue stays cleanly separated from 1F/3F/4F/5F walkable hues and >= 50° from frost-aqua #5CD6E4
    const h2Room = rgbToHsv(roomMean).hue;
    const frostHue = rgbToHsv(hexToRgb(p2.accentBright)).hue;
    expect(h2Room, `2F rendered room hue=${h2Room.toFixed(1)}° in [75°, 150°]`).toBeGreaterThanOrEqual(75);
    expect(h2Room).toBeLessThanOrEqual(150);
    expect(circularHueGap(h2Room, frostHue), '2F rendered room hue >= 50° from frost-aqua').toBeGreaterThanOrEqual(50);
    for (const otherFloor of [1, 3, 4, 5] as readonly FloorNumber[]) {
      const otherHue = rgbToHsv(hexToRgb(FLOOR_THEMES[otherFloor].palette.floorWash)).hue;
      expect(circularHueGap(h2Room, otherHue), `2F rendered room hue gap vs ${otherFloor}F >= 40°`).toBeGreaterThanOrEqual(40);
    }

    // 4e. Brightest static 2F walkable surface (solid floorWash #151F12 + worst 3-layer mist stack) clears WCAG 2.1 AA >= 4.5:1 across all 19 FGs x Normal + P/D/T
    const brightestStatic = hexToRgb(p2.floorWash);
    const mistA = blendRgb(hexToRgb(STELE_MIST_RIBBON_PIGMENT), brightestStatic, 0.065);
    const mistAB = blendRgb(hexToRgb(STELE_MIST_FILAMENT_PIGMENT), mistA, 0.016);
    const mistPlusUnlit = blendRgb(hexToRgb(p2.accentMid), mistAB, 0.024);
    const mistVigMid = blendRgb(hexToRgb(p2.accentMid), mistPlusUnlit, 0.035);
    for (const [label, bgRgb] of [
      ['brightestStatic(floorWash)', brightestStatic],
      ['floorWash+3layerAtmo', mistVigMid],
    ] as const) {
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `${label} L=${bgLum.toFixed(5)} <= 0.022 < L(wallCap)`).toBeLessThanOrEqual(0.022);
      expect(bgLum).toBeLessThan(relativeLuminance(p2.wallCap));
      for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS) {
        expect(lumContrast(rgbLuminance(fgRgb), bgLum), `${label} vs ${fgName} [Normal] >= 4.5`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of MACHADO_MODES) {
          expect(
            lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix)),
            `${label} vs ${fgName} [${modeName}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('5. guards hostile/degenerate inputs, preserves Tier-1 zero-churn & determinism across negative coords, and passes all static redlines on src/render/floorThemes.ts', () => {
    const theme2 = FLOOR_THEMES[2];

    // 5a. Hostile / degenerate inputs never throw and preserve saveDepth === 0
    const rec = createVectorRecorder();
    for (const badSize of [0, -16, Number.NaN, Number.POSITIVE_INFINITY] as const) {
      expect(() => drawThemedFloorSurface(rec.ctx, theme2, 0, 0, 0, 0, badSize, 'none')).not.toThrow();
      expect(() => drawThemedFloorSurface(rec.ctx, theme2, 0, 0, 0, 0, badSize, 'horizontal')).not.toThrow();
      expect(() => drawThemedWallCapRelief(rec.ctx, theme2, 0, 0, badSize, 32, 1, 1)).not.toThrow();
    }
    const throwingTheme = {
      get palette() {
        throw new Error('hostile palette getter');
      },
      floor: 2,
      motif: 'stele_slab',
    } as unknown as FloorThemeSpec;
    expect(() => drawThemedFloorSurface(rec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(() => drawThemedWallCapRelief(rec.ctx, throwingTheme, 0, 0, 48, 32, 1, 1)).not.toThrow();
    expect(rec.getSaveDepth()).toBe(0);

    // 5b. Determinism across negative coordinates + polluted lineCap/lineJoin + Tier-1 zero-churn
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
          drawThemedFloorSurface(a.ctx, theme2, gx, gy, -48, -96, 48, axis);
          drawThemedFloorSurface(b.ctx, theme2, gx, gy, -48, -96, 48, axis);
          expect(a.getSaveDepth()).toBe(0);
          expect(a.ops).toEqual(b.ops);
        }
      }
      for (const v of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, v);
        drawThemedWallCapRelief(wb.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, v);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops).toEqual(wb.ops);
      }
      expect(setSpy, '2F floor/corridor/wallCap draws must trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '2F floor/corridor/wallCap draws must trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 5c. Strict static redlines on src/render/floorThemes.ts
    const src = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const shadowToken = 'shadow' + 'Blur';
    const globalAlphaToken = 'global' + 'Alpha';
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectToken = '@' + 'ts-expect-error';
    const eslintDisableToken = 'eslint-' + 'disable';
    const postfixBangRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');

    expect(src.includes(shadowToken), '0 shadow-blur anywhere in floorThemes.ts').toBe(false);
    expect(src.includes(globalAlphaToken), '0 raw global-alpha anywhere in floorThemes.ts (even comments/strings)').toBe(false);
    expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), '0 any in floorThemes.ts').toBe(false);
    expect(src.includes(tsIgnoreToken), '0 ts-ignore in floorThemes.ts').toBe(false);
    expect(src.includes(tsExpectToken), '0 ts-expect-error in floorThemes.ts').toBe(false);
    expect(src.includes(eslintDisableToken), '0 eslint-disable in floorThemes.ts').toBe(false);
    expect(postfixBangRe.test(codeOnly), '0 postfix bang in floorThemes.ts').toBe(false);

    const lower = src.toLowerCase();
    const forbidden = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];
    for (const term of forbidden) {
      expect(lower.includes(term), '0 forbidden terminology in floorThemes.ts').toBe(false);
    }

    // 5d. R2 [P2-1/P2-2/P2-3] Zero .xx5 centipixel scroll-shift drift across 48..64px on 2F corridor
    //     sleepers & room sanctuary court, V2 sleeper-vs-cartouche clearance across 16..64px,
    //     and strict [x, x+size]x[y, y+size] bounds on 2F rooms at size=1..2!
    const isHalfCentipixel = (val: number): boolean => Math.abs((Math.abs(val) * 100) % 1 - 0.5) < 1e-6;
    for (let sz = 48; sz <= 64; sz += 1) {
      for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (let gy = 0; gy < 4; gy += 1) {
          for (let gx = 0; gx < 4; gx += 1) {
            const base = createVectorRecorder();
            const shifted = createVectorRecorder();
            drawThemedFloorSurface(base.ctx, theme2, gx, gy, 0, 0, sz, axis);
            drawThemedFloorSurface(shifted.ctx, theme2, gx, gy, 137, 513, sz, axis);
            expect(shifted.rects.length, `sz=${sz} axis=${axis} (${gx},${gy}) rect count parity`).toBe(
              base.rects.length,
            );
            for (let ri = 0; ri < base.rects.length; ri += 1) {
              const bRect = base.rects[ri];
              const sRect = shifted.rects[ri];
              if (bRect === undefined || sRect === undefined) {
                continue;
              }
              const isNewCourtOrSleeper =
                axis !== 'none'
                  ? bRect.style === theme2.palette.floorWash || bRect.style === theme2.palette.wallShadowInk
                  : ((gx + gy) & 1) === 1 &&
                    bRect.style === theme2.palette.floorBase &&
                    bRect.w < sz * 0.99;
              if (isNewCourtOrSleeper) {
                // Non-RNG-jittered edges (all corridor sleepers/curbs, plus room qy===1 top & midInset edges)
                if (axis !== 'none') {
                  for (const coord of [bRect.x, bRect.y, bRect.x + bRect.w, bRect.y + bRect.h]) {
                    expect(
                      isHalfCentipixel(coord),
                      `sz=${sz} axis=${axis} (${gx},${gy}) corridor sleeper edge ${coord} must not land on .xx5`,
                    ).toBe(false);
                  }
                } else {
                  const qx = gx & 1;
                  const qy = gy & 1;
                  const fixedEdges = [
                    qx === 0 ? bRect.x + bRect.w : bRect.x,
                    qy === 0 ? bRect.y + bRect.h : bRect.y,
                  ];
                  for (const coord of fixedEdges) {
                    expect(
                      isHalfCentipixel(coord),
                      `sz=${sz} room (${gx},${gy}) court fixed edge ${coord} must not land on .xx5`,
                    ).toBe(false);
                  }
                }
                expect(Math.round(sRect.x * 100)).toBe(Math.round(bRect.x * 100) + 13700);
                expect(Math.round(sRect.y * 100)).toBe(Math.round(bRect.y * 100) + 51300);
              }
            }
          }
        }
      }
    }

    // V2 corridor threshold sleeper bars strictly clear recessed cartouche outline [0.20*sz..0.80*sz] across 16..64px
    const v2CartoucheStyle = withAlpha(theme2.palette.crackInk, 0.42);
    let v2CheckedTiles = 0;
    let v2CheckedSills = 0;
    for (let sz = 16; sz <= 64; sz += 1) {
      const scale = sz / 48;
      const tabA0 = sz * 0.2;
      const tabA1 = sz * 0.8;
      const tabOutlineHalf = Math.max(0.7, 0.95 * scale) * 0.5;
      for (const axis of ['horizontal', 'vertical'] as readonly CorridorAxis[]) {
        for (let gy = 0; gy < 4; gy += 1) {
          for (let gx = 0; gx < 6; gx += 1) {
            const recV2 = createVectorRecorder();
            drawThemedFloorSurface(recV2.ctx, theme2, gx, gy, 0, 0, sz, axis);
            if (!recV2.styles.includes(v2CartoucheStyle)) {
              continue;
            }
            v2CheckedTiles += 1;
            for (const r of recV2.rects) {
              if (r.style === theme2.palette.floorWash) {
                const axialStart = axis === 'horizontal' ? r.x : r.y;
                const axialSpan = axis === 'horizontal' ? r.w : r.h;
                if (axialSpan < sz * 0.5) {
                  v2CheckedSills += 1;
                  const axialEnd = axialStart + axialSpan;
                  const clearsLeft = axialEnd <= tabA0 - tabOutlineHalf + 1e-6;
                  const clearsRight = axialStart >= tabA1 + tabOutlineHalf - 1e-6;
                  expect(
                    clearsLeft || clearsRight,
                    `sz=${sz} axis=${axis} (${gx},${gy}) V2 sleeper [${axialStart.toFixed(3)}, ${axialEnd.toFixed(3)}] collides with cartouche [${(tabA0 - tabOutlineHalf).toFixed(3)}, ${(tabA1 + tabOutlineHalf).toFixed(3)}]`,
                  ).toBe(true);
                }
              }
            }
          }
        }
      }
    }
    expect(v2CheckedTiles, 'V2 clearance loop must exercise V2 corridor tiles').toBeGreaterThan(0);
    expect(v2CheckedSills, 'V2 clearance loop must verify V2 threshold sleepers').toBeGreaterThan(0);

    // Strict [x, x+size]x[y, y+size] stroke bounds on 2F rooms even at degenerate micro sizes 1..2
    for (const microSz of [1, 2] as const) {
      for (let gy = 0; gy < 8; gy += 1) {
        for (let gx = 0; gx < 8; gx += 1) {
          const mRec = createVectorRecorder();
          drawThemedFloorSurface(mRec.ctx, theme2, gx, gy, 0, 0, microSz, 'none');
          for (const seg of mRec.segs) {
            const halfLW = seg.lineWidth * 0.5;
            const padX = seg.y0 === seg.y1 && seg.lineCap === 'butt' ? 0 : halfLW;
            const padY = seg.x0 === seg.x1 && seg.lineCap === 'butt' ? 0 : halfLW;
            expect(
              Math.min(seg.x0, seg.x1) - padX,
              `microSz=${microSz} (${gx},${gy}) stroke minX`,
            ).toBeGreaterThanOrEqual(-1e-6);
            expect(
              Math.max(seg.x0, seg.x1) + padX,
              `microSz=${microSz} (${gx},${gy}) stroke maxX`,
            ).toBeLessThanOrEqual(microSz + 1e-6);
            expect(
              Math.min(seg.y0, seg.y1) - padY,
              `microSz=${microSz} (${gx},${gy}) stroke minY`,
            ).toBeGreaterThanOrEqual(-1e-6);
            expect(
              Math.max(seg.y0, seg.y1) + padY,
              `microSz=${microSz} (${gx},${gy}) stroke maxY`,
            ).toBeLessThanOrEqual(microSz + 1e-6);
          }
        }
      }
    }
  });
});
