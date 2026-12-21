import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  STELE_LIMESTONE_COPING_LIGHT,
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
  STELE_JADE_VEIL_COLD,
  STELE_JADE_VEIL_WARM_OASIS,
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
  ['wallRimColor2F', hexToRgb(FLOOR_THEMES[2].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

const SPECIAL_ROOM_2F_STACKS: readonly (readonly [string, string, number])[] = [
  ['vaultPrimary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].vaultPrimary, 0.84],
  ['vaultSecondary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].vaultSecondary, 0.78],
  ['altarPrimary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].altarPrimary, 0.84],
  ['altarSecondary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].altarSecondary, 0.78],
  ['sanctuaryPrimary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].sanctuaryPrimary, 0.84],
  ['sanctuarySecondary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].sanctuarySecondary, 0.36],
  ['relicPrimary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].relicPrimary, 0.8],
  ['relicSecondary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].relicSecondary, 0.36],
  ['elitePrimary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].elitePrimary, 0.86],
  ['eliteSecondary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].eliteSecondary, 0.78],
  ['bossPrimary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].bossPrimary, 0.86],
  ['bossSecondary', SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2].bossSecondary, 0.82],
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

function minContrast20(bg: Rgb): { readonly minCr: number; readonly worstLabel: string } {
  let minCr = Number.POSITIVE_INFINITY;
  let worstLabel = '';
  const bgLum = rgbLuminance(bg);
  for (const [fgName, fgRgb] of ALL_20_FOREGROUNDS) {
    const crN = lumContrast(rgbLuminance(fgRgb), bgLum);
    if (crN < minCr) {
      minCr = crN;
      worstLabel = `${fgName}[Normal]`;
    }
    for (const [modeName, matrix] of MACHADO_MODES) {
      const crC = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bg, matrix));
      if (crC < minCr) {
        minCr = crC;
        worstLabel = `${fgName}[${modeName}]`;
      }
    }
  }
  return { minCr, worstLabel };
}

function isHalfCentipixel(val: number): boolean {
  return Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;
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
  readonly seq: number;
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

interface RecordedEvent {
  readonly seq: number;
  readonly kind: 'fillRect' | 'strokeRect' | 'fill' | 'stroke';
  readonly style: string;
}

interface VectorRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly polys: RecordedPoly[];
  readonly rects: RecordedRect[];
  readonly arcs: RecordedArc[];
  readonly events: RecordedEvent[];
  readonly styles: string[];
  readonly ops: string[];
  readonly moveTos: Array<readonly [number, number]>;
  readonly getSaveDepth: () => number;
  readonly fillCount: () => number;
  readonly strokeCount: () => number;
  readonly fillRectCount: () => number;
  readonly rectOpCount: () => number;
  readonly closePathOpCount: () => number;
  readonly arcOpCount: () => number;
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
  const events: RecordedEvent[] = [];
  const styles: string[] = [];
  const ops: string[] = [];
  const moveTos: Array<readonly [number, number]> = [];
  let seq = 0;
  let saveDepth = 0;
  let fills = 0;
  let strokes = 0;
  let fillRects = 0;
  let rectOps = 0;
  let closePathOps = 0;
  let arcOps = 0;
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
      seq += 1;
      events.push({ seq, kind: 'fill', style: fillStyle });
      styles.push(fillStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth: 0, lineCap, lineJoin, style: fillStyle, mode: 'fill' });
      }
      if (pendingArcs.length === 0) {
        for (const poly of pendingPolys) {
          if (poly.length >= 3) {
            const first = poly[0];
            const last = poly[poly.length - 1];
            const cleaned =
              first !== undefined &&
              last !== undefined &&
              poly.length >= 4 &&
              Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-6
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
      seq += 1;
      events.push({ seq, kind: 'stroke', style: strokeStyle });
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
      arcOps += 1;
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
      seq += 1;
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      events.push({ seq, kind: 'fillRect', style: fillStyle });
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle, mode: 'fill', lineWidth: 0, seq });
      ops.push(`FR(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)}):${fillStyle}`);
    };
    raw.strokeRect = (x: number, y: number, w: number, h: number): void => {
      strokes += 1;
      seq += 1;
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      events.push({ seq, kind: 'strokeRect', style: strokeStyle });
      styles.push(strokeStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: strokeStyle, mode: 'stroke', lineWidth, seq });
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
    events,
    styles,
    ops,
    moveTos,
    getSaveDepth: () => saveDepth,
    fillCount: () => fills,
    strokeCount: () => strokes,
    fillRectCount: () => fillRects,
    rectOpCount: () => rectOps,
    closePathOpCount: () => closePathOps,
    arcOpCount: () => arcOps,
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

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// Commit 221 — 2F「残碑回廊」Dual-Tone Elevation & [WORLD-AUD-61.1] Closure
// =============================================================================

describe('[Commit 221][WORLD-VIS-2F-CLOISTER-ELEVATION][WORLD-AUD-61.1] 2F Broken-Stele Cloister Dual-Tone Elevation & Photometric Closure', () => {
  it('1. exports frozen Tier-1 STELE_CLOISTER_ARCHITECTURE_PIGMENTS, locks 2F palette/minimap/coping/subtractive inlays, keeps H < 170° (zero frost-aqua), and clears 20-FG Normal + Machado P/D/T across bare, mist, jade veil, special-room, 8-stack, stroke-crossing & Pass-3 stacks', () => {
    expect(STELE_CLOISTER_ARCHITECTURE_PIGMENTS).toBeDefined();
    expect(Object.isFrozen(STELE_CLOISTER_ARCHITECTURE_PIGMENTS)).toBe(true);
    expect(STELE_CLOISTER_ARCHITECTURE_PIGMENTS).toEqual({
      steleBayCeladon: '#131E15',
      steleJadeFillet: '#0F1D18',
      sunkenInkSlate: '#050A06',
      wallCeladonPlaque: '#135243',
      wallObsidianCore: '#0D352B',
    });

    // Tier-1 pre-registration proof: 0 Map.set / Map.delete churn
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of Object.values(STELE_CLOISTER_ARCHITECTURE_PIGMENTS)) {
        const rgb = hexToRgb(hex);
        expect(withAlpha(hex, 0.5)).toBe(`rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.500)`);
      }
      expect(setSpy, 'STELE_CLOISTER_ARCHITECTURE_PIGMENTS hits Tier-1 with 0 Map.set').toHaveBeenCalledTimes(0);
      expect(delSpy, 'STELE_CLOISTER_ARCHITECTURE_PIGMENTS hits Tier-1 with 0 Map.delete').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // 2F palette, minimap, limestone coping, and subtractive inlays remain 100% locked
    const p2 = FLOOR_THEMES[2].palette;
    const mini2 = getFloorMinimapPalette(2);
    expect(p2.abyssBg).toBe('#040603');
    expect(p2.floorBase).toBe('#0C130A');
    expect(p2.floorWash).toBe('#151F12');
    expect(p2.wallCap).toBe('#343E24');
    expect(p2.wallRimColor).toBe('#B8C6B6');
    expect(p2.accentBright).toBe('#5CD6E4');
    expect(mini2.bg).toBe(p2.abyssBg);
    expect(mini2.wallRim).toBe(p2.wallRimColor);
    expect(STELE_LIMESTONE_COPING_LIGHT).toBe('#96A882');

    // Every new architectural pigment strictly avoids frost-aqua (H < 170°, >= 20° from #5CD6E4)
    const frostHue = rgbToHsv(hexToRgb(p2.accentBright)).hue;
    for (const [name, hex] of Object.entries(STELE_CLOISTER_ARCHITECTURE_PIGMENTS)) {
      const hsv = rgbToHsv(hexToRgb(hex));
      expect(hsv.hue, `2F ${name} (${hex}) H=${hsv.hue.toFixed(1)}° < 170°`).toBeLessThan(170);
      expect(hsv.hue, `2F ${name} (${hex}) H=${hsv.hue.toFixed(1)}° >= 120°`).toBeGreaterThanOrEqual(120);
      expect(
        circularHueGap(hsv.hue, frostHue),
        `2F ${name} (${hex}) hue gap vs frost-aqua >= 20°`,
      ).toBeGreaterThanOrEqual(20);
    }

    // sunkenInkSlate strictly lighter than abyssBg on ALL 3 RGB channels & under 50% explored fog
    const abyssRgb = hexToRgb(p2.abyssBg);
    const inkRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate);
    expect(inkRgb.r).toBeGreaterThan(abyssRgb.r);
    expect(inkRgb.g).toBeGreaterThan(abyssRgb.g);
    expect(inkRgb.b).toBeGreaterThan(abyssRgb.b);
    const expInk = blendRgb(abyssRgb, inkRgb, EXPLORED_FLOOR_FOG_ALPHA);
    expect(rgbLuminance(expInk)).toBeGreaterThan(rgbLuminance(abyssRgb));

    const wallCapLum = relativeLuminance(p2.wallCap);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const litWallCapLum = rgbLuminance(addLightRgb(hexToRgb(p2.wallCap), amberRgb, 0.209));
    const mistRibbonRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const accentMidRgb = hexToRgb(p2.accentMid);
    const coldVeilRgb = hexToRgb(STELE_JADE_VEIL_COLD);
    const warmVeilRgb = hexToRgb(STELE_JADE_VEIL_WARM_OASIS);
    const mossDarkRgb = hexToRgb('#1C2C21');
    const mossMidRgb = hexToRgb('#314939');
    const mossBrightRgb = hexToRgb('#506E5A');

    const apply3LayerAtmo = (bg: Rgb): Rgb => {
      const mA = blendRgb(mistRibbonRgb, bg, 0.065);
      const mAB = blendRgb(mistFilRgb, mA, 0.016);
      const unlit = blendRgb(accentMidRgb, mAB, 0.024);
      return blendRgb(accentMidRgb, unlit, 0.035);
    };

    const walkablePigments: readonly (readonly [string, string])[] = [
      ['steleBayCeladon', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon],
      ['steleJadeFillet', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet],
      ['sunkenInkSlate', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate],
    ];

    for (const [name, hex] of walkablePigments) {
      const bgRgb = hexToRgb(hex);
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `2F ${name} bare L <= 0.012`).toBeLessThanOrEqual(0.012);
      expect(bgLum, `2F ${name} bare L < L(wallCap)`).toBeLessThan(wallCapLum);

      const bareCheck = minContrast20(bgRgb);
      expect(bareCheck.minCr, `2F ${name} bare minCR20=${bareCheck.minCr.toFixed(2)} (${bareCheck.worstLabel}) >= 5.2`).toBeGreaterThanOrEqual(5.2);

      // 3-layer mist + unlit + vignette stack (Normal + Machado P/D/T L <= 0.022)
      const atmo3 = apply3LayerAtmo(bgRgb);
      const maxLum4 = (c: Rgb): number => {
        let hi = rgbLuminance(c);
        for (const [, m] of MACHADO_MODES) {
          const v = cvdLuminance(c, m);
          if (v > hi) hi = v;
        }
        return hi;
      };
      expect(maxLum4(atmo3), `2F ${name}+3L atmo maxL(N/P/D/T) <= 0.022`).toBeLessThanOrEqual(0.022);
      const atmo3Check = minContrast20(atmo3);
      expect(atmo3Check.minCr, `2F ${name}+3L atmo minCR20=${atmo3Check.minCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);

      // Jade veil (live asymmetric cold 0.28*(1-w) + warm oasis 0.50*w for w in [0..1]) + 3-layer stack (N/P/D/T L <= 0.022)
      for (const w of [0, 0.25, 0.5, 0.75, 1] as const) {
        const veiled = blendRgb(warmVeilRgb, blendRgb(coldVeilRgb, bgRgb, 0.28 * (1 - w)), 0.5 * w);
        const veiledAtmo = apply3LayerAtmo(veiled);
        expect(maxLum4(veiledAtmo), `2F ${name}+veil(w=${w})+3L maxL(N/P/D/T) <= 0.022`).toBeLessThanOrEqual(0.022);
        const vCheck = minContrast20(veiledAtmo);
        expect(vCheck.minCr, `2F ${name}+veil(w=${w})+3L minCR20=${vCheck.minCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
      }

      // Commit 219 SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[2] across all 6 rooms
      for (const [srName, srHex, srAlpha] of SPECIAL_ROOM_2F_STACKS) {
        const comp = blendRgb(hexToRgb(srHex), bgRgb, srAlpha);
        expect(rgbLuminance(comp), `2F ${name}+SR(${srName}) L <= 0.022`).toBeLessThanOrEqual(0.022);
        const srCheck = minContrast20(comp);
        expect(srCheck.minCr, `2F ${name}+SR(${srName}) minCR20=${srCheck.minCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
      }

      // 8-stack seam+lichen (dark16 -> mid08 -> dark12 x3 -> mid04 x2 -> bright04)
      let stack8 = blendRgb(mossDarkRgb, bgRgb, 0.014);
      stack8 = blendRgb(mossMidRgb, stack8, 0.006);
      stack8 = blendRgb(mossDarkRgb, stack8, 0.01);
      stack8 = blendRgb(mossDarkRgb, stack8, 0.01);
      stack8 = blendRgb(mossDarkRgb, stack8, 0.01);
      stack8 = blendRgb(mossMidRgb, stack8, 0.004);
      stack8 = blendRgb(mossMidRgb, stack8, 0.004);
      stack8 = blendRgb(mossBrightRgb, stack8, 0.002);
      expect(rgbLuminance(stack8), `2F ${name}+8-stack L <= 0.022`).toBeLessThanOrEqual(0.022);
      const s8Check = minContrast20(stack8);
      expect(s8Check.minCr, `2F ${name}+8-stack minCR20=${s8Check.minCr.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);

      // Pass 3 warm lantern @0.209 stays strictly below litWallCap@0.209
      const litFloorLum = rgbLuminance(addLightRgb(bgRgb, amberRgb, 0.209));
      expect(litFloorLum, `2F ${name}+Pass3@0.209 L=${litFloorLum.toFixed(5)} < litWallCap=${litWallCapLum.toFixed(5)}`).toBeLessThan(litWallCapLum);
    }

    // Commit 222 regression lock: live cold veil @0.28 preserves >= 12.0 Y & >= 2.0x celadon-vs-obsidian bay relief
    const coldVeiledCel = blendRgb(coldVeilRgb, hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon), 0.28);
    const coldVeiledInk = blendRgb(coldVeilRgb, inkRgb, 0.28);
    const coldVeiledBayDeltaY = rgbRec709Y(coldVeiledCel) - rgbRec709Y(coldVeiledInk);
    const coldVeiledBayRatio = rgbRec709Y(coldVeiledCel) / rgbRec709Y(coldVeiledInk);
    expect(coldVeiledBayDeltaY, `2F cold-veiled bay deltaY=${coldVeiledBayDeltaY.toFixed(2)} >= 12.0 Y`).toBeGreaterThanOrEqual(12.0);
    expect(coldVeiledBayRatio, `2F cold-veiled bay ratio=${coldVeiledBayRatio.toFixed(2)}x >= 2.0x`).toBeGreaterThanOrEqual(2.0);

    // Wall pigments clear 2F wallRimColor (#B8C6B6) >= 4.5:1 across Normal + Machado P/D/T
    const wallRimRgb = hexToRgb(p2.wallRimColor);
    for (const [wName, wHex] of [
      ['wallCeladonPlaque', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque],
      ['wallObsidianCore', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallObsidianCore],
    ] as const) {
      const wRgb = hexToRgb(wHex);
      const crN = lumContrast(rgbLuminance(wallRimRgb), rgbLuminance(wRgb));
      expect(crN, `2F ${wName} vs wallRim [Normal] CR=${crN.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
      for (const [modeName, matrix] of MACHADO_MODES) {
        const crC = lumContrast(cvdLuminance(wallRimRgb, matrix), cvdLuminance(wRgb, matrix));
        expect(crC, `2F ${wName} vs wallRim [${modeName}] CR=${crC.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('2. Pillar 1 & [WORLD-AUD-61.1] Room Closure: elevates 2F rooms with 2x2 raised celadon/jade bays & sunken obsidian rain-cloister bays (bayDeltaY >= 10 Y, ratio >= 1.85x, stdY >= 7.5, 0% warm/frost-aqua, maxRoomPixelL <= 0.022, minRoomPixelCR20 >= 4.50 N/P/D/T)', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const celadon = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon;
    const jadeFillet = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet;
    const sunkenInk = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
    const plaqueFill = withAlpha(p2.floorWash, 0.84);
    const plainBezelStyle = withAlpha(p2.wallTrimSubtle, 0.01);
    const wallCapLum = relativeLuminance(p2.wallCap);

    // 2a. Structural geometry & existing fillRect preservation across positive & negative 8x8 grids
    const roomRgba = new Set<string>();
    for (const [label, baseX, baseY] of [
      ['positive 8x8', 0, 0],
      ['negative 8x8', -8, -8],
    ] as const) {
      let raisedTiles = 0;
      let sunkenTiles = 0;
      let plainTiles = 0;

      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, 0, 0, 48, 48, `2F Pillar 1 ${label} (${gx},${gy})`);
          expect(
            rec.moveTos.some(([mx, my]) => Math.abs(mx) < 1e-6 && Math.abs(my) < 1e-6),
            `${label} (${gx},${gy}) must not emit moveTo(0,0)`,
          ).toBe(false);

          for (const st of rec.styles) {
            if (st.startsWith('rgba(')) roomRgba.add(st);
          }

          const isPlaque = rec.styles.includes(plaqueFill);
          const celSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === celadon);
          const celPolys = rec.polys.filter((pl) => pl.style === celadon);
          const filletSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === jadeFillet);
          const inkSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === sunkenInk);
          const inkPolys = rec.polys.filter((pl) => pl.style === sunkenInk);
          const ribSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === p2.floorBase);

          if (blockBias === 0) {
            raisedTiles += 1;
            expect(celSegs.length, `${label} raised (${gx},${gy}) 1 celadon bay stroke`).toBe(1);
            expect(celPolys.length, `${label} raised (${gx},${gy}) plain celadon inner dais polygon`).toBe(isPlaque ? 0 : 1);
            expect(filletSegs.length, `${label} raised (${gx},${gy}) 2 disjoint jade fillets`).toBe(2);
            expect(inkSegs.length).toBe(0);
            expect(inkPolys.length).toBe(0);
            expect(ribSegs.length).toBe(0);
            if (filletSegs[0] !== undefined && filletSegs[1] !== undefined) {
              expect(boxesOverlap(segPaintedBox(filletSegs[0]), segPaintedBox(filletSegs[1]))).toBe(false);
            }
          } else {
            sunkenTiles += 1;
            expect(inkSegs.length, `${label} sunken (${gx},${gy}) 1 obsidian bay stroke`).toBe(1);
            expect(inkPolys.length, `${label} sunken (${gx},${gy}) plain obsidian rain-well polygon`).toBe(isPlaque ? 0 : 1);
            expect(ribSegs.length, `${label} sunken (${gx},${gy}) 2 disjoint terrace ribs`).toBe(2);
            expect(celSegs.length).toBe(0);
            expect(celPolys.length).toBe(0);
            expect(filletSegs.length).toBe(0);
            if (ribSegs[0] !== undefined && ribSegs[1] !== undefined) {
              expect(boxesOverlap(segPaintedBox(ribSegs[0]), segPaintedBox(ribSegs[1]))).toBe(false);
            }
          }

          if (!isPlaque) {
            plainTiles += 1;
            const floorBaseRects = rec.rects.filter((r) => r.mode === 'fill' && r.style === p2.floorBase);
            expect(floorBaseRects.length, `${label} plain (${gx},${gy}) preserves 2 floorBase fillRects`).toBe(2);
            const well = floorBaseRects[1];
            const catchEvent = rec.events.find((ev) => ev.kind === 'stroke' && ev.style === plainBezelStyle);
            expect(well).toBeDefined();
            expect(catchEvent).toBeDefined();
            expect(well?.seq, `${label} plain (${gx},${gy}) well immediately precedes plain bezel catchlight`).toBe(
              (catchEvent?.seq ?? -1) - 1,
            );
          }
        }
      }
      expect(raisedTiles).toBe(32);
      expect(sunkenTiles).toBe(32);
      expect(plainTiles).toBeGreaterThanOrEqual(36);
    }
    expect(roomRgba.size, `2F room rgba budget=${roomRgba.size} <= 24`).toBeLessThanOrEqual(24);

    // 2b. < 24px size gating
    for (const sz of [1, 4, 8, 12, 16, 23] as const) {
      for (const [gx, gy] of [
        [0, 0],
        [2, 0],
      ] as const) {
        const rec = createVectorRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, sz, 'none');
        expect(rec.styles.includes(celadon), `2F room @${sz}px < 24 omits steleBayCeladon`).toBe(false);
        expect(rec.styles.includes(jadeFillet), `2F room @${sz}px < 24 omits steleJadeFillet`).toBe(false);
        expect(rec.styles.includes(sunkenInk), `2F room @${sz}px < 24 omits sunkenInkSlate`).toBe(false);
      }
    }
    for (const [gx, gy, expectedHex] of [
      [0, 0, celadon],
      [2, 0, sunkenInk],
    ] as const) {
      const rec24 = createVectorRecorder();
      drawThemedFloorSurface(rec24.ctx, theme2, gx, gy, 0, 0, 24, 'none');
      expect(rec24.styles.includes(expectedHex), `2F room @24px activates ${expectedHex}`).toBe(true);
    }

    // 2c. Soft-raster over contiguous 8x8 room grid (384x384 px) + exhaustive [WORLD-AUD-61.1] pixel closure
    const gridN = 8;
    const roomSoft = createSoftRasterCtx(48 * gridN, 48 * gridN);
    let raisedYSum = 0;
    let raisedCount = 0;
    let sunkenYSum = 0;
    let sunkenCount = 0;
    let roomR = 0;
    let roomG = 0;
    let roomB = 0;

    for (let gy = 0; gy < gridN; gy += 1) {
      for (let gx = 0; gx < gridN; gx += 1) {
        const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        drawThemedFloorSurface(roomSoft.ctx, theme2, gx, gy, gx * 48, gy * 48, 48, 'none');
        const m = roomSoft.regionMeanRgb(gx * 48, gy * 48, (gx + 1) * 48, (gy + 1) * 48);
        const yVal = rgbRec709Y(m);
        roomR += m.r;
        roomG += m.g;
        roomB += m.b;
        if (blockBias === 0) {
          raisedYSum += yVal;
          raisedCount += 1;
        } else {
          sunkenYSum += yVal;
          sunkenCount += 1;
        }
      }
    }

    const totalPx = 48 * gridN * 48 * gridN;
    let sumY = 0;
    let sumY2 = 0;
    let warmPx = 0;
    let frostAquaPx = 0;
    let maxPixelL = 0;
    let brightestPixelRgb: Rgb = { r: 0, g: 0, b: 0 };

    for (let py = 0; py < 48 * gridN; py += 1) {
      for (let px = 0; px < 48 * gridN; px += 1) {
        const rgb = roomSoft.getPixelRgb(px, py);
        const yv = rgbRec709Y(rgb);
        sumY += yv;
        sumY2 += yv * yv;
        const pxL = rgbLuminance(rgb);
        if (pxL > maxPixelL) {
          maxPixelL = pxL;
          brightestPixelRgb = rgb;
        }
        const hsv = rgbToHsv(rgb);
        if (rgb.r > rgb.b && hsv.hue >= 10 && hsv.hue <= 68 && hsv.satPct >= 20) warmPx += 1;
        if (hsv.hue >= 170 && hsv.hue <= 210 && hsv.satPct >= 20) frostAquaPx += 1;
      }
    }

    const meanY = sumY / totalPx;
    const stdY = Math.sqrt(Math.max(0, sumY2 / totalPx - meanY * meanY));
    const raisedY = raisedYSum / raisedCount;
    const sunkenY = sunkenYSum / sunkenCount;
    const bayDeltaY = raisedY - sunkenY;
    const bayRatio = raisedY / Math.max(1e-6, sunkenY);

    const roomMean: Rgb = { r: roomR / 64, g: roomG / 64, b: roomB / 64 };
    const lRoom = rgbLuminance(roomMean);
    const h2Room = rgbToHsv(roomMean).hue;
    const roomEnergy = roomSoft.directionalGradientEnergy();
    const roomAniso =
      Math.max(roomEnergy.horizEdge, roomEnergy.vertEdge) /
      Math.max(1e-6, Math.min(roomEnergy.horizEdge, roomEnergy.vertEdge));

    expect(bayDeltaY, `2F room bayDeltaY=${bayDeltaY.toFixed(2)} Y >= 10.0 Y`).toBeGreaterThanOrEqual(10.0);
    expect(bayRatio, `2F room raised/recessed=${bayRatio.toFixed(2)}x >= 1.85x`).toBeGreaterThanOrEqual(1.85);
    expect(stdY, `2F room stdY=${stdY.toFixed(2)} >= 7.5`).toBeGreaterThanOrEqual(7.5);
    expect(lRoom, `2F room mean lRoom=${lRoom.toFixed(5)} <= 0.012`).toBeLessThanOrEqual(0.012);
    expect(h2Room, `2F room mean hue=${h2Room.toFixed(1)}° in [110°, 132°]`).toBeGreaterThanOrEqual(110);
    expect(h2Room, `2F room mean hue=${h2Room.toFixed(1)}° <= 132°`).toBeLessThanOrEqual(132);
    expect(warmPx, '2F room must have 0% warm pixels').toBe(0);
    expect(frostAquaPx, '2F room must have 0 frost-aqua pixels').toBe(0);
    expect(roomAniso, `2F room anisotropy=${roomAniso.toFixed(2)} < 1.35`).toBeLessThan(1.35);

    // [WORLD-AUD-61.1] Room Pixel Closure: EVERY rendered pixel <= 0.022 < L(wallCap) & minCR20 >= 4.50 across N/P/D/T + [48,54,55,60,62,64]px + analytical crossings!
    expect(maxPixelL, `[61.1] 2F room maxPixelL=${maxPixelL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(maxPixelL, `[61.1] 2F room maxPixelL < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
    const roomBrightCheck = minContrast20(brightestPixelRgb);
    expect(
      roomBrightCheck.minCr,
      `[61.1] 2F room brightest pixel minCR20=${roomBrightCheck.minCr.toFixed(3)} (${roomBrightCheck.worstLabel}) >= 4.50`,
    ).toBeGreaterThanOrEqual(4.5);

    const maxLum4Room = (c: Rgb): number => {
      let hi = rgbLuminance(c);
      for (const [, m] of MACHADO_MODES) {
        const v = cvdLuminance(c, m);
        if (v > hi) hi = v;
      }
      return hi;
    };
    for (const szCheck of [48, 54, 55, 60, 62, 64] as const) {
      let szMaxL = 0;
      let szMinCr = Number.POSITIVE_INFINITY;
      for (const [gx, gy] of [
        [5, 1],
        [7, 7],
        [15, 3],
        [3, -1],
        [5, 5],
      ] as const) {
        const s = createSoftRasterCtx(szCheck, szCheck);
        drawThemedFloorSurface(s.ctx, theme2, gx, gy, 0, 0, szCheck, 'none');
        for (let py = 0; py < szCheck; py += 1) {
          for (let px = 0; px < szCheck; px += 1) {
            const c = s.getPixelRgb(px, py);
            const lm = maxLum4Room(c);
            if (lm > szMaxL) {
              szMaxL = lm;
              const cr = minContrast20(c).minCr;
              if (cr < szMinCr) szMinCr = cr;
            }
          }
        }
      }
      expect(szMaxL, `[61.1] 2F room @${szCheck}px maxL(N/P/D/T)=${szMaxL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(szMinCr, `[61.1] 2F room @${szCheck}px minCR20=${szMinCr.toFixed(3)} >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }
    // Analytical worst-case plaque triple-crossing (steleBayCeladon + roomBevel + innerLip + plaqueRim)
    const trimSubRgbR = hexToRgb(p2.wallTrimSubtle);
    const trimStrRgbR = hexToRgb(p2.wallTrimStrong);
    const celRgbR = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon);
    const sampleBevelRec = createVectorRecorder();
    drawThemedFloorSurface(sampleBevelRec.ctx, theme2, 5, 1, 0, 0, 48, 'none');
    expect(sampleBevelRec.styles.includes(withAlpha(p2.wallTrimSubtle, 0.006))).toBe(true);
    expect(sampleBevelRec.styles.includes(withAlpha(p2.wallTrimSubtle, 0.12))).toBe(false);
    const plaqueTripleCross = blendRgb(
      trimStrRgbR,
      blendRgb(trimStrRgbR, blendRgb(trimSubRgbR, celRgbR, 0.006), 0.006),
      0.005,
    );
    expect(maxLum4Room(plaqueTripleCross), '[61.1] 2F plaque triple-crossing maxL(N/P/D/T) <= 0.022').toBeLessThanOrEqual(0.022);
    expect(minContrast20(plaqueTripleCross).minCr, '[61.1] 2F plaque triple-crossing minCR20 >= 4.50').toBeGreaterThanOrEqual(4.5);

    // Wall-vs-room unlit / lit / explored CR & unlit #5CD6E4 brazier CR
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        disposeTileCaches();
        const wallSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wallSoft.ctx,
          { floor: 2, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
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
    const wallMean: Rgb = { r: wallR / 16, g: wallG / 16, b: wallB / 16 };
    const lWall = rgbLuminance(wallMean);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const abyssRgb = hexToRgb(p2.abyssBg);
    const brazierLum = relativeLuminance(p2.accentBright);

    expect(lumContrast(lWall, lRoom), '2F unlit wall/room CR >= 2.22').toBeGreaterThanOrEqual(2.22);
    expect(
      lumContrast(
        rgbLuminance(addLightRgb(wallMean, amberRgb, 0.165 * 0.34)),
        rgbLuminance(addLightRgb(roomMean, amberRgb, 0.165 * 0.68)),
      ),
      '2F lit wall/room CR >= 1.80',
    ).toBeGreaterThanOrEqual(1.8);
    expect(
      lumContrast(
        rgbLuminance(blendRgb(abyssRgb, wallMean, EXPLORED_WALL_FOG_ALPHA)),
        rgbLuminance(blendRgb(abyssRgb, roomMean, EXPLORED_FLOOR_FOG_ALPHA)),
      ),
      '2F explored wall/room CR >= 1.68',
    ).toBeGreaterThanOrEqual(1.68);
    expect(lumContrast(brazierLum, lRoom), '2F #5CD6E4 brazier vs floor CR >= 10.0').toBeGreaterThanOrEqual(10.0);
    expect(lumContrast(brazierLum, lWall), '2F #5CD6E4 brazier vs wall cap CR >= 4.5').toBeGreaterThanOrEqual(4.5);
  });

  it('3. Pillar 2, [WORLD-AUD-61.1] Corridor Closure & 3-Way Disjoint Tokens: deepens 2F corridors (Floor/H-Corr >= 1.35x, Floor/V-Corr >= 1.35x, curb/gutter >= 2.60x, aniso >= 2.0, maxCorrPixelL <= 0.022, minCorrPixelCR20 >= 4.50, 0 cross-bleed across Room/Plaque/Corridor)', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const celadon = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon;
    const sunkenInk = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
    const plaqueFill = withAlpha(p2.floorWash, 0.84);
    const wallCapLum = relativeLuminance(p2.wallCap);

    // Measure 8x8 room mean Y + collect Room & Plaque rgba sets for 3-way disjoint proof
    let roomYSum = 0;
    const trimStrRgb = hexToRgb(p2.wallTrimStrong);
    const trimSubRgb = hexToRgb(p2.wallTrimSubtle);
    const trimStrPrefix = `rgba(${trimStrRgb.r}, ${trimStrRgb.g}, ${trimStrRgb.b},`;
    const trimSubPrefix = `rgba(${trimSubRgb.r}, ${trimSubRgb.g}, ${trimSubRgb.b},`;
    const isTrimRgba = (s: string): boolean => s.startsWith(trimStrPrefix) || s.startsWith(trimSubPrefix);

    const plainRoomTrimTokens = new Set<string>();
    const plaqueOnlyTrimTokens = new Set<string>();
    const corrTrimTokens = new Set<string>();

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rSoft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(rSoft.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        roomYSum += rgbRec709Y(rSoft.regionMeanRgb(0, 0, 48, 48));

        const rVec = createVectorRecorder();
        drawThemedFloorSurface(rVec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        const isPlaque = rVec.styles.includes(plaqueFill);
        if (!isPlaque) {
          for (const s of rVec.styles) {
            if (isTrimRgba(s)) plainRoomTrimTokens.add(s);
          }
        }
      }
    }
    // Collect plaque-specific trim tokens (tokens appearing on plaque tiles that never appear on plain rooms)
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rVec = createVectorRecorder();
        drawThemedFloorSurface(rVec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        if (!rVec.styles.includes(plaqueFill)) continue;
        for (const s of rVec.styles) {
          if (isTrimRgba(s) && !plainRoomTrimTokens.has(s)) {
            plaqueOnlyTrimTokens.add(s);
          }
        }
      }
    }
    const roomMeanY = roomYSum / 64;

    // 16H + 16V corridors: soft-raster photometry + exhaustive pixel [61.1] closure + vector checks
    let hCorrYSum = 0;
    let vCorrYSum = 0;
    let hGutterLumSum = 0;
    let hCurbLumSum = 0;
    let vGutterLumSum = 0;
    let vCurbLumSum = 0;
    let hHorizEdge = 0;
    let hVertEdge = 0;
    let vHorizEdge = 0;
    let vVertEdge = 0;
    let maxCorrPixelL = 0;
    let brightestCorrRgb: Rgb = { r: 0, g: 0, b: 0 };
    const corrRgba = new Set<string>();

    for (let i = 0; i < 16; i += 1) {
      // Horizontal corridor
      const hSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(hSoft.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
      hCorrYSum += rgbRec709Y(hSoft.regionMeanRgb(0, 0, 48, 48));
      hGutterLumSum +=
        (rgbLuminance(hSoft.regionMeanRgb(0, 1, 48, 7)) + rgbLuminance(hSoft.regionMeanRgb(0, 41, 48, 47))) * 0.5;
      hCurbLumSum +=
        (rgbLuminance(hSoft.regionMeanRgb(0, 8, 48, 12)) + rgbLuminance(hSoft.regionMeanRgb(0, 36, 48, 40))) * 0.5;
      const he = hSoft.directionalGradientEnergy();
      hHorizEdge += he.horizEdge;
      hVertEdge += he.vertEdge;
      for (let py = 0; py < 48; py += 1) {
        for (let px = 0; px < 48; px += 1) {
          const rgb = hSoft.getPixelRgb(px, py);
          const l = rgbLuminance(rgb);
          if (l > maxCorrPixelL) {
            maxCorrPixelL = l;
            brightestCorrRgb = rgb;
          }
        }
      }

      const hVec = createVectorRecorder();
      drawThemedFloorSurface(hVec.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
      expect(hVec.getSaveDepth()).toBe(0);
      assertRecorderInBox(hVec, 0, 0, 48, 48, `2F H corr (${4 + i},3)`);
      expect(hVec.moveTos.some(([mx, my]) => Math.abs(mx) < 1e-6 && Math.abs(my) < 1e-6)).toBe(false);
      for (const s of hVec.styles) {
        if (s.startsWith('rgba(')) corrRgba.add(s);
        if (isTrimRgba(s)) corrTrimTokens.add(s);
      }
      const hInkSegs = hVec.segs.filter((s) => s.mode === 'stroke' && s.style === sunkenInk);
      const hCelSegs = hVec.segs.filter((s) => s.mode === 'stroke' && s.style === celadon);
      expect(hInkSegs.length, `2F H corr (${4 + i},3) emits sunkenInkSlate gutters + channel`).toBeGreaterThanOrEqual(3);
      expect(hCelSegs.length, `2F H corr (${4 + i},3) emits 2 raised steleBayCeladon curb caps`).toBe(2);

      // Vertical corridor
      const vSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(vSoft.ctx, theme2, 3, 4 + i, 0, 0, 48, 'vertical');
      vCorrYSum += rgbRec709Y(vSoft.regionMeanRgb(0, 0, 48, 48));
      vGutterLumSum +=
        (rgbLuminance(vSoft.regionMeanRgb(1, 0, 7, 48)) + rgbLuminance(vSoft.regionMeanRgb(41, 0, 47, 48))) * 0.5;
      vCurbLumSum +=
        (rgbLuminance(vSoft.regionMeanRgb(8, 0, 12, 48)) + rgbLuminance(vSoft.regionMeanRgb(36, 0, 40, 48))) * 0.5;
      const ve = vSoft.directionalGradientEnergy();
      vHorizEdge += ve.horizEdge;
      vVertEdge += ve.vertEdge;
      for (let py = 0; py < 48; py += 1) {
        for (let px = 0; px < 48; px += 1) {
          const rgb = vSoft.getPixelRgb(px, py);
          const l = rgbLuminance(rgb);
          if (l > maxCorrPixelL) {
            maxCorrPixelL = l;
            brightestCorrRgb = rgb;
          }
        }
      }

      const vVec = createVectorRecorder();
      drawThemedFloorSurface(vVec.ctx, theme2, 3, 4 + i, 0, 0, 48, 'vertical');
      expect(vVec.getSaveDepth()).toBe(0);
      assertRecorderInBox(vVec, 0, 0, 48, 48, `2F V corr (3,${4 + i})`);
      expect(vVec.moveTos.some(([mx, my]) => Math.abs(mx) < 1e-6 && Math.abs(my) < 1e-6)).toBe(false);
      for (const s of vVec.styles) {
        if (s.startsWith('rgba(')) corrRgba.add(s);
        if (isTrimRgba(s)) corrTrimTokens.add(s);
      }
      const vInkSegs = vVec.segs.filter((s) => s.mode === 'stroke' && s.style === sunkenInk);
      const vCelSegs = vVec.segs.filter((s) => s.mode === 'stroke' && s.style === celadon);
      expect(vInkSegs.length).toBeGreaterThanOrEqual(3);
      expect(vCelSegs.length).toBe(2);
    }

    // < 24px corridor size gating
    for (const sz of [8, 12, 16, 23] as const) {
      const rec = createVectorRecorder();
      drawThemedFloorSurface(rec.ctx, theme2, 7, 3, 0, 0, sz, 'horizontal');
      expect(rec.styles.includes(sunkenInk), `2F corr @${sz}px < 24 omits sunkenInkSlate`).toBe(false);
      expect(rec.styles.includes(celadon), `2F corr @${sz}px < 24 omits steleBayCeladon`).toBe(false);
    }

    const hCorrMeanY = hCorrYSum / 16;
    const vCorrMeanY = vCorrYSum / 16;
    const floorOverH = roomMeanY / Math.max(1e-6, hCorrMeanY);
    const floorOverV = roomMeanY / Math.max(1e-6, vCorrMeanY);
    const hCurbOverGutter = hCurbLumSum / Math.max(1e-6, hGutterLumSum);
    const vCurbOverGutter = vCurbLumSum / Math.max(1e-6, vGutterLumSum);
    const hAniso = hHorizEdge / Math.max(1e-6, hVertEdge);
    const vAniso = vVertEdge / Math.max(1e-6, vHorizEdge);

    expect(floorOverH, `2F Floor/H-Corr=${floorOverH.toFixed(3)}x >= 1.35x`).toBeGreaterThanOrEqual(1.35);
    expect(floorOverV, `2F Floor/V-Corr=${floorOverV.toFixed(3)}x >= 1.35x`).toBeGreaterThanOrEqual(1.35);
    expect(hCurbOverGutter, `2F H curb/gutter=${hCurbOverGutter.toFixed(2)}x >= 2.60x`).toBeGreaterThanOrEqual(2.6);
    expect(vCurbOverGutter, `2F V curb/gutter=${vCurbOverGutter.toFixed(2)}x >= 2.60x`).toBeGreaterThanOrEqual(2.6);
    expect(hAniso, `2F H corridor anisotropy=${hAniso.toFixed(2)} >= 2.0`).toBeGreaterThanOrEqual(2.0);
    expect(vAniso, `2F V corridor anisotropy=${vAniso.toFixed(2)} >= 2.0`).toBeGreaterThanOrEqual(2.0);
    expect(corrRgba.size, `2F corridor rgba budget=${corrRgba.size} <= 24`).toBeLessThanOrEqual(24);

    // [WORLD-AUD-61.1] Corridor Pixel Closure: EVERY rendered pixel <= 0.022 < L(wallCap) & minCR20 >= 4.50 N/P/D/T (incl. analytical V0 fillet + v0Frac crossing)!
    expect(maxCorrPixelL, `[61.1] 2F corr maxPixelL=${maxCorrPixelL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(maxCorrPixelL, `[61.1] 2F corr maxPixelL < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
    const corrBrightCheck = minContrast20(brightestCorrRgb);
    expect(
      corrBrightCheck.minCr,
      `[61.1] 2F corr brightest pixel minCR20=${corrBrightCheck.minCr.toFixed(3)} (${corrBrightCheck.worstLabel}) >= 4.50`,
    ).toBeGreaterThanOrEqual(4.5);

    const maxLum4Corr = (c: Rgb): number => {
      let hi = rgbLuminance(c);
      for (const [, m] of MACHADO_MODES) {
        const v = cvdLuminance(c, m);
        if (v > hi) hi = v;
      }
      return hi;
    };
    expect(corrTrimTokens.has(withAlpha(p2.wallTrimSubtle, 0.037)), '2F corr inner fillet uses wallTrimSubtle@0.037').toBe(true);
    expect(corrTrimTokens.has(withAlpha(p2.wallTrimSubtle, 0.11)), '2F corr retires wallTrimSubtle@0.11').toBe(false);
    const trimSubRgbC = hexToRgb(p2.wallTrimSubtle);
    const trimStrRgbC = hexToRgb(p2.wallTrimStrong);
    for (const [subName, subRgb] of [
      ['steleBayCeladon', hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon)],
      ['floorWash', hexToRgb(p2.floorWash)],
    ] as const) {
      const v0Cross = blendRgb(trimStrRgbC, blendRgb(trimSubRgbC, subRgb, 0.037), 0.001);
      expect(maxLum4Corr(v0Cross), `[61.1] 2F V0 fillet+v0Frac over ${subName} maxL(N/P/D/T) <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(minContrast20(v0Cross).minCr, `[61.1] 2F V0 fillet+v0Frac over ${subName} minCR20 >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }

    // 3-Way Mutually Disjoint Room / Plaque / Corridor trim rgba tokens (zero cross-bleed!)
    expect(plainRoomTrimTokens.size).toBeGreaterThanOrEqual(2);
    expect(plaqueOnlyTrimTokens.size).toBe(3);
    expect(corrTrimTokens.size).toBeGreaterThanOrEqual(6);
    for (const tok of plainRoomTrimTokens) {
      expect(plaqueOnlyTrimTokens.has(tok), `Room trim token ${tok} disjoint from Plaque`).toBe(false);
      expect(corrTrimTokens.has(tok), `Room trim token ${tok} disjoint from Corridor`).toBe(false);
    }
    for (const tok of plaqueOnlyTrimTokens) {
      expect(corrTrimTokens.has(tok), `Plaque trim token ${tok} disjoint from Corridor`).toBe(false);
    }
  });

  it('4. Pillar 3: sculpts 2F wall-cap v1 with celadon pediment slab & dark obsidian broken-stele core (v0 bit-identical, 5-method stub safe, origin-free, 0 OOB across 7 extreme boxes, patinaStyles === 3, lWall >= 0.079, 4x4 & balanced wallTileRBStd / pxRBStd)', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const celadonPlaque = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque;
    const obsidianCore = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallObsidianCore;
    const backingStyle = withAlpha(p2.wallShadowInk, 0.42);
    const corniceStyle = withAlpha(p2.wallTrimStrong, 0.4);
    const frameStyle = withAlpha(p2.wallShadowInk, 0.72);

    // 4a. v0 stays 100% bit-identical
    const v0Rec = createVectorRecorder();
    drawThemedWallCapRelief(v0Rec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 0);
    expect(v0Rec.getSaveDepth()).toBe(0);
    expect(v0Rec.styles).toEqual([withAlpha(p2.wallTrimStrong, 0.3), frameStyle]);
    expect(v0Rec.styles.includes(celadonPlaque)).toBe(false);
    expect(v0Rec.styles.includes(obsidianCore)).toBe(false);

    // 4b. v1 retires dead wallShadowInk@0.42 fill under opaque celadonPlaque (R64 [64.2]) & emits
    //     celadonPlaque -> obsidianCore -> moss patina -> capped cornice@0.40 -> frame
    const v1Rec = createVectorRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    expect(v1Rec.rectOpCount(), '2F wallCap v1 emits 0 ctx.rect()').toBe(0);
    const idxBack = v1Rec.styles.indexOf(backingStyle);
    const idxPlaque = v1Rec.styles.indexOf(celadonPlaque);
    const idxCore = v1Rec.styles.indexOf(obsidianCore);
    const idxCornice = v1Rec.styles.indexOf(corniceStyle);
    const idxFrame = v1Rec.styles.indexOf(frameStyle);
    expect(idxBack).toBe(-1);
    expect(idxPlaque).toBe(0);
    expect(idxCore).toBe(1);
    expect(idxCornice).toBeGreaterThan(idxCore);
    expect(idxFrame).toBeGreaterThan(idxCornice);

    // Patina rgba filter (matching world-audit-28-1 Test 3) remains exact count 3
    const nonPatinaPrefixes = new Set(
      [p2.wallShadowInk, p2.wallTrimStrong, p2.wallTrimSubtle, p2.crackInk].map((hex) => {
        const rgb = hexToRgb(hex);
        return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b},`;
      }),
    );
    const patinaStyles = v1Rec.styles.filter((s) => {
      if (!s.startsWith('rgba(')) return false;
      for (const pref of nonPatinaPrefixes) {
        if (s.startsWith(pref)) return false;
      }
      return true;
    });
    expect(patinaStyles.length, '2F wallCap v1 rgba patinaStyles count locked at 3').toBe(3);

    // All 10 wall-cap relief signatures across Floors 1-5 x v0/v1 stay mutually distinct
    const all10Sigs = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const variant of [0, 1] as const) {
        const rec = createVectorRecorder();
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant);
        all10Sigs.add(rec.ops.join('|'));
      }
    }
    expect(all10Sigs.size).toBe(10);

    // 4c. 5-method minimal stub safe (no closePath/rect/arc/save/restore)
    const minRec = createVectorRecorder({ omitOptional: true });
    expect(() => drawThemedWallCapRelief(minRec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1)).not.toThrow();
    expect(minRec.styles).toContain(celadonPlaque);
    expect(minRec.styles).toContain(obsidianCore);

    // 4d. Origin-free translation invariance
    const shifts: readonly (readonly [number, number])[] = [
      [-48.25, -31.75],
      [137, 513],
      [100000, -100000],
    ];
    for (const [dx, dy] of shifts) {
      const shifted = createVectorRecorder();
      drawThemedWallCapRelief(shifted.ctx, theme2, dx, dy, 48, 48 * 0.68, 1, 1);
      assertTranslationParity(v1Rec, shifted, dx, dy, `2F wallCap v1 shift(${dx},${dy})`);
    }

    // 4e. 0 OOB across 7 extreme aspect-ratio boxes + throwing fill/stroke restoration
    const extremeBoxes: readonly (readonly [number, number, number])[] = [
      [8.9, 7.2, 0.25],
      [12, 10, 0.4],
      [24, 10, 0.5],
      [64, 14, 1.5],
      [14, 48, 1.2],
      [48, 32.64, 1],
      [96, 64, 2.5],
    ];
    for (const [sz, capH, sc] of extremeBoxes) {
      const rec = createVectorRecorder();
      rec.ctx.lineCap = 'round';
      rec.ctx.lineJoin = 'bevel';
      rec.ctx.lineWidth = 2.5;
      rec.ctx.strokeStyle = '#112233';
      rec.ctx.fillStyle = '#332211';
      drawThemedWallCapRelief(rec.ctx, theme2, 10, 20, sz, capH, sc, 1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.lineCap).toBe('round');
      expect(rec.ctx.lineJoin).toBe('bevel');
      expect(rec.ctx.lineWidth).toBe(2.5);
      expect(rec.ctx.strokeStyle).toBe('#112233');
      expect(rec.ctx.fillStyle).toBe('#332211');
      assertRecorderInBox(rec, 10, 20, 10 + sz, 20 + capH, `2F wallCap v1 extreme(${sz}x${capH}@s=${sc})`);
    }

    for (const failOp of ['fill', 'stroke'] as const) {
      const throwRec = createVectorRecorder({ throwOn: failOp });
      throwRec.ctx.lineCap = 'round';
      throwRec.ctx.lineJoin = 'bevel';
      throwRec.ctx.lineWidth = 3.25;
      throwRec.ctx.strokeStyle = '#123456';
      throwRec.ctx.fillStyle = '#654321';
      expect(() => drawThemedWallCapRelief(throwRec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1)).toThrow(
        `injected ${failOp} failure`,
      );
      expect(throwRec.getSaveDepth()).toBe(0);
      expect(throwRec.ctx.lineCap).toBe('round');
      expect(throwRec.ctx.lineJoin).toBe('bevel');
      expect(throwRec.ctx.lineWidth).toBe(3.25);
      expect(throwRec.ctx.strokeStyle).toBe('#123456');
      expect(throwRec.ctx.fillStyle).toBe('#654321');
    }

    // 4f. 4x4 live wall soft-raster chromatic & luminance relief metrics (y in [2, 30))
    const tileRBs: number[] = [];
    const pxRBs: number[] = [];
    const pxYs: number[] = [];
    let wallR = 0;
    let wallG = 0;
    let wallB = 0;

    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        disposeTileCaches();
        const wallSoft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          wallSoft.ctx,
          { floor: 2, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const wm = wallSoft.regionMeanRgb(0, 2, 48, 30);
        wallR += wm.r;
        wallG += wm.g;
        wallB += wm.b;
        tileRBs.push(wm.r - wm.b);
        for (let py = 2; py < 30; py += 1) {
          for (let px = 0; px < 48; px += 1) {
            const rgb = wallSoft.getPixelRgb(px, py);
            pxRBs.push(rgb.r - rgb.b);
            pxYs.push(rgbRec709Y(rgb));
          }
        }
      }
    }

    const stddev = (arr: readonly number[]): number => {
      const m = arr.reduce((a, b) => a + b, 0) / arr.length;
      return Math.sqrt(arr.reduce((a, v) => a + (v - m) * (v - m), 0) / arr.length);
    };

    const lWall = rgbLuminance({ r: wallR / 16, g: wallG / 16, b: wallB / 16 });
    const wallTileRBStd = stddev(tileRBs);
    const pxRBStd = stddev(pxRBs);
    const pxStdY = stddev(pxYs);

    expect(lWall, `2F wall lWall=${lWall.toFixed(5)} >= 0.079`).toBeGreaterThanOrEqual(0.079);
    expect(wallTileRBStd, `2F 4x4 wallTileRBStd=${wallTileRBStd.toFixed(2)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
    expect(pxRBStd, `2F 4x4 pxRBStd=${pxRBStd.toFixed(2)} >= 10.5`).toBeGreaterThanOrEqual(10.5);
    expect(pxStdY, `2F 4x4 pxStdY=${pxStdY.toFixed(2)} >= 14.0`).toBeGreaterThanOrEqual(14.0);

    // Balanced v0 (0,0) vs v1 (3,0) relief contrast check: >= 5.5 wallTileRBStd and >= 14.0 pxRBStd
    const balTileRBs: number[] = [];
    const balPxRBs: number[] = [];
    for (const [gx, gy] of [
      [0, 0],
      [3, 0],
    ] as const) {
      disposeTileCaches();
      const ws = createSoftRasterCtx(48, 48);
      drawDungeonTile(
        ws.ctx,
        { floor: 2, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      const wm = ws.regionMeanRgb(0, 2, 48, 30);
      balTileRBs.push(wm.r - wm.b);
      for (let py = 2; py < 30; py += 1) {
        for (let px = 0; px < 48; px += 1) {
          const rgb = ws.getPixelRgb(px, py);
          balPxRBs.push(rgb.r - rgb.b);
        }
      }
    }
    const balWallTileRBStd = stddev(balTileRBs);
    const balPxRBStd = stddev(balPxRBs);
    expect(balWallTileRBStd, `2F v0-vs-v1 wallTileRBStd=${balWallTileRBStd.toFixed(2)} >= 5.5`).toBeGreaterThanOrEqual(5.5);
    expect(balPxRBStd, `2F v0-vs-v1 pxRBStd=${balPxRBStd.toFixed(2)} >= 14.0`).toBeGreaterThanOrEqual(14.0);
  });

  it('5. Pillar 4: enforces 0 .xx5 centipixel drift across 48..64px on all 3 pillars, Tier-1 zero-churn, zero cross-floor drift, hostile-theme safety, and static redline hygiene', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const celadon = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon;
    const jadeFillet = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet;
    const sunkenInk = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate;
    const celadonPlaque = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque;
    const obsidianCore = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallObsidianCore;

    const assertZeroDriftSeg = (sb: RecordedSeg, ss: RecordedSeg, ctxLabel: string): void => {
      for (const v of [sb.x0, sb.y0, sb.x1, sb.y1]) {
        expect(isHalfCentipixel(v), `${ctxLabel} (${sb.style}) val=${v.toFixed(5)} avoids .xx5 tie`).toBe(false);
      }
      expect(Math.round(ss.x0 * 100), `${ctxLabel} x0 shift`).toBe(Math.round(sb.x0 * 100) + 13700);
      expect(Math.round(ss.y0 * 100), `${ctxLabel} y0 shift`).toBe(Math.round(sb.y0 * 100) + 51300);
      expect(Math.round(ss.x1 * 100), `${ctxLabel} x1 shift`).toBe(Math.round(sb.x1 * 100) + 13700);
      expect(Math.round(ss.y1 * 100), `${ctxLabel} y1 shift`).toBe(Math.round(sb.y1 * 100) + 51300);
    };

    const isNewRoomSeg = (s: RecordedSeg): boolean =>
      s.style === celadon ||
      s.style === jadeFillet ||
      s.style === sunkenInk ||
      (s.mode === 'stroke' && s.style === p2.floorBase);
    const newCorrStyles = new Set<string>([sunkenInk, celadon, p2.floorBase]);

    for (let sz = 48; sz <= 64; sz += 1) {
      // Pillar 1: Rooms raised (0..1, 0..1) + sunken (2..3, 0..1)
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
        drawThemedFloorSurface(base.ctx, theme2, gx, gy, 0, 0, sz, 'none');
        drawThemedFloorSurface(shifted.ctx, theme2, gx, gy, 137, 513, sz, 'none');
        const newBase = base.segs.filter(isNewRoomSeg);
        const newShift = shifted.segs.filter(isNewRoomSeg);
        expect(newBase.length, `2F room @${sz}px (${gx},${gy}) non-vacuous Pillar 1 segs`).toBeGreaterThanOrEqual(3);
        expect(newShift.length).toBe(newBase.length);
        for (let i = 0; i < newBase.length; i += 1) {
          const sb = newBase[i];
          const ss = newShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `2F room Pillar 1 @${sz}px (${gx},${gy})`);
          }
        }
      }

      // Pillar 2: Corridors H & V
      for (const axis of ['horizontal', 'vertical'] as const) {
        const base = createVectorRecorder();
        const shifted = createVectorRecorder();
        drawThemedFloorSurface(base.ctx, theme2, 7, 3, 0, 0, sz, axis);
        drawThemedFloorSurface(shifted.ctx, theme2, 7, 3, 137, 513, sz, axis);
        const newBase = base.segs.filter((s) => s.mode === 'stroke' && newCorrStyles.has(s.style));
        const newShift = shifted.segs.filter((s) => s.mode === 'stroke' && newCorrStyles.has(s.style));
        expect(newBase.length, `2F ${axis} @${sz}px non-vacuous Pillar 2 segs`).toBeGreaterThanOrEqual(5);
        expect(newShift.length).toBe(newBase.length);
        for (let i = 0; i < newBase.length; i += 1) {
          const sb = newBase[i];
          const ss = newShift[i];
          if (sb !== undefined && ss !== undefined) {
            assertZeroDriftSeg(sb, ss, `2F ${axis} Pillar 2 @${sz}px`);
          }
        }
      }

      // Pillar 3: Wall-cap v1 celadonPlaque + obsidianCore polygons
      const capH = sz * 0.68;
      const scale = sz / 48;
      const wBase = createVectorRecorder();
      const wShift = createVectorRecorder();
      drawThemedWallCapRelief(wBase.ctx, theme2, 0, 0, sz, capH, scale, 1);
      drawThemedWallCapRelief(wShift.ctx, theme2, 137, 513, sz, capH, scale, 1);
      const newWallBase = wBase.segs.filter((s) => s.style === celadonPlaque || s.style === obsidianCore);
      const newWallShift = wShift.segs.filter((s) => s.style === celadonPlaque || s.style === obsidianCore);
      expect(newWallBase.length, `2F wallCap v1 @${sz}px emits plaque + core segs`).toBeGreaterThanOrEqual(14);
      expect(newWallShift.length).toBe(newWallBase.length);
      for (let i = 0; i < newWallBase.length; i += 1) {
        const sb = newWallBase[i];
        const ss = newWallShift[i];
        if (sb !== undefined && ss !== undefined) {
          assertZeroDriftSeg(sb, ss, `2F wallCap v1 @${sz}px`);
        }
      }
    }

    // Tier-1 zero-churn across 2F rooms, corridors, and wall caps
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
      expect(setSpy, '2F draws trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '2F draws trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // Zero cross-floor drift on 1F/3F/4F/5F
    const otherFloors: readonly FloorNumber[] = [1, 3, 4, 5];
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const f2PigmentValues = Object.values(STELE_CLOISTER_ARCHITECTURE_PIGMENTS);
    for (const floor of otherFloors) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of axes) {
        const a = createVectorRecorder();
        const b = createVectorRecorder();
        drawThemedFloorSurface(a.ctx, theme, 2, 3, 0, 0, 48, axis);
        drawThemedFloorSurface(b.ctx, theme, 2, 3, 0, 0, 48, axis);
        expect(a.getSaveDepth()).toBe(0);
        expect(a.ops).toEqual(b.ops);
        for (const hex of f2PigmentValues) {
          expect(a.styles.includes(hex), `${floor}F ${axis} must not emit 2F pigment ${hex}`).toBe(false);
        }
      }
      for (const variant of [0, 1] as const) {
        const wa = createVectorRecorder();
        const wb = createVectorRecorder();
        drawThemedWallCapRelief(wa.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        drawThemedWallCapRelief(wb.ctx, theme, 0, 0, 48, 48 * 0.68, 1, variant);
        expect(wa.getSaveDepth()).toBe(0);
        expect(wa.ops).toEqual(wb.ops);
        for (const hex of f2PigmentValues) {
          expect(wa.styles.includes(hex), `${floor}F wallCap v${variant} must not emit 2F pigment ${hex}`).toBe(false);
        }
      }
    }

    // Hostile theme guard
    const degRec = createVectorRecorder();
    const throwingTheme = {
      get palette() {
        throw new Error('hostile palette getter');
      },
      floor: 2,
      motif: 'stele_slab',
    } as unknown as FloorThemeSpec;
    expect(() => drawThemedFloorSurface(degRec.ctx, throwingTheme, 0, 0, 0, 0, 48, 'none')).not.toThrow();
    expect(() => drawThemedWallCapRelief(degRec.ctx, throwingTheme, 0, 0, 48, 32, 1, 1)).not.toThrow();
    expect(degRec.getSaveDepth()).toBe(0);

    // Static source-guard redlines on BOTH src/render/floorThemes.ts AND this test file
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
      'tests/world-2f-cloister-elevation.test.ts',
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

    // Zero raw hex literals & zero allocations inside 2F draw functions; zero direct rect()/closePath()/arc() in wall-cap relief
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnName of [
      'drawSteleCloisterRoomBayBase',
      'drawSteleCloisterCorridor',
      'drawSteleInlaidPlaque',
      'drawSteleCloisterFloor',
      'drawSteleCloisterWallCapPedimentRelief',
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
      if (fnName === 'drawSteleCloisterWallCapPedimentRelief') {
        expect(body.includes('.rect('), `${fnName} emits 0 direct ctx.rect()`).toBe(false);
        expect(body.includes('.closePath('), `${fnName} emits 0 direct ctx.closePath()`).toBe(false);
        expect(body.includes('.arc('), `${fnName} emits 0 direct ctx.arc()`).toBe(false);
      }
    }
  });
});
