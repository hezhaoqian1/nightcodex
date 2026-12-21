import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  FLOOR_THEMES,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  drawThemedFloorSurface,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  STELE_JADE_VEIL_COLD,
  STELE_JADE_VEIL_WARM_OASIS,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawSteleCloisterJadeVeilOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
} from '../src/render/tiles';

const ALPHA_KEY = 'global' + 'Alpha';
const SHADOW_KEY = 'shadow' + 'Blur';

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

function maxLum4(rgb: Rgb): number {
  let hi = rgbLuminance(rgb);
  for (const [, m] of MACHADO_MODES) {
    const v = cvdLuminance(rgb, m);
    if (v > hi) hi = v;
  }
  return hi;
}

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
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

function parseColorStyle(style: string): Rgba | null {
  if (style.startsWith('#') && style.length === 7) {
    const rgb = hexToRgb(style);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
  if (m === null) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
}

function fnv1aHex(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// =============================================================================
// Headless Canvas Recorders & Software Pixel Rasterizer
// =============================================================================

interface RecordedVeilRect {
  readonly style: string;
  readonly alpha: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function createVeilProbe(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly rects: RecordedVeilRect[];
  readonly getSaveDepth: () => number;
} {
  const rects: RecordedVeilRect[] = [];
  let fillStyle: unknown = '#000000';
  let alphaVal = 1;
  let saveDepth = 0;
  const stack: Array<{ fillStyle: unknown; alphaVal: number }> = [];

  const raw: Record<string, unknown> = {
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, alphaVal });
    },
    restore(): void {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        alphaVal = top.alphaVal;
      }
    },
    beginPath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    fill(): void {},
    stroke(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      rects.push({
        style: typeof fillStyle === 'string' ? fillStyle : '<grad>',
        alpha: alphaVal,
        x,
        y,
        w,
        h,
      });
    },
  };

  Object.defineProperty(raw, ALPHA_KEY, {
    configurable: true,
    enumerable: true,
    get: () => alphaVal,
    set: (v: number) => {
      alphaVal = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    rects,
    getSaveDepth: () => saveDepth,
  };
}

interface TaggedGrad {
  readonly tag: string;
  addColorStop: (o: number, c: string) => void;
}

function recordTileOpStream(floor: FloorNumber, gx: number, gy: number, size = 48): {
  readonly ops: readonly string[];
  readonly styles: readonly string[];
  readonly getSaveDepth: () => number;
} {
  const ops: string[] = [];
  const styles: string[] = [];
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let saveDepth = 0;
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

  const styleLabel = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && 'tag' in v) {
      return (v as TaggedGrad).tag;
    }
    return '<grad>';
  };

  const raw: Record<string, unknown> = {
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
      ops.push('S');
    },
    restore(): void {
      saveDepth -= 1;
      const s = stack.pop();
      if (s !== undefined) {
        fillStyle = s.fillStyle;
        strokeStyle = s.strokeStyle;
        lineWidth = s.lineWidth;
        lineCap = s.lineCap;
        lineJoin = s.lineJoin;
        tx = s.tx;
        ty = s.ty;
        sx = s.sx;
        sy = s.sy;
      }
      ops.push('R');
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
      ops.push(`T:${dx.toFixed(4)},${dy.toFixed(4)}`);
    },
    scale(a: number, b: number): void {
      sx *= a;
      sy *= b;
      ops.push(`K:${a.toFixed(4)},${b.toFixed(4)}`);
    },
    beginPath(): void {
      ops.push('B');
    },
    moveTo(x: number, y: number): void {
      ops.push(`M:${(tx + x * sx).toFixed(4)},${(ty + y * sy).toFixed(4)}`);
    },
    lineTo(x: number, y: number): void {
      ops.push(`L:${(tx + x * sx).toFixed(4)},${(ty + y * sy).toFixed(4)}`);
    },
    closePath(): void {
      ops.push('Z');
    },
    rect(x: number, y: number, w: number, h: number): void {
      ops.push(`RC:${x.toFixed(4)},${y.toFixed(4)},${w.toFixed(4)},${h.toFixed(4)}`);
    },
    arc(x: number, y: number, r: number, a: number, b: number): void {
      ops.push(
        `A:${(tx + x * sx).toFixed(4)},${(ty + y * sy).toFixed(4)},${(r * sx).toFixed(4)},${(r * sy).toFixed(4)},${a.toFixed(4)},${b.toFixed(4)}`,
      );
    },
    setLineDash(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      const s = styleLabel(fillStyle);
      styles.push(s);
      ops.push(
        `FR:${s}:${(tx + x * sx).toFixed(4)},${(ty + y * sy).toFixed(4)},${(w * sx).toFixed(4)},${(h * sy).toFixed(4)}`,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const s = styleLabel(strokeStyle);
      styles.push(s);
      ops.push(
        `SR:${s}:${lineWidth.toFixed(4)}:${x.toFixed(4)},${y.toFixed(4)},${w.toFixed(4)},${h.toFixed(4)}`,
      );
    },
    fill(): void {
      const s = styleLabel(fillStyle);
      styles.push(s);
      ops.push(`F:${s}`);
    },
    stroke(): void {
      const s = styleLabel(strokeStyle);
      styles.push(s);
      ops.push(`ST:${s}:${lineWidth.toFixed(4)}:${lineCap}:${lineJoin}`);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): TaggedGrad {
      const stops: string[] = [];
      return {
        get tag(): string {
          return `LG(${x0},${y0},${x1},${y1}:${stops.join(';')})`;
        },
        addColorStop(o: number, c: string): void {
          stops.push(`${o}=${c}`);
        },
      };
    },
    createRadialGradient(): TaggedGrad {
      const stops: string[] = [];
      return {
        get tag(): string {
          return `RG(${stops.join(';')})`;
        },
        addColorStop(o: number, c: string): void {
          stops.push(`${o}=${c}`);
        },
      };
    },
  };

  disposeTileCaches();
  drawDungeonTile(
    raw as unknown as CanvasRenderingContext2D,
    { floor, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    0,
    0,
    size,
    0,
  );
  return { ops, styles, getSaveDepth: () => saveDepth };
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
  readonly buf: Float64Array;
  readonly regionMeanRgb: (x0: number, y0: number, x1: number, y1: number) => Rgb;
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
    const hw = Math.max(0.25, lineWidth * Math.max(Math.abs(sx), Math.abs(sy)) * 0.5);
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
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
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

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    buf,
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
  };
}

function makeVisibleCell(x: number, y: number): DungeonRenderCell {
  return { x, y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false };
}

function probeLiveVeilPeakAlphas(): { readonly coldPeakAlpha: number; readonly warmPeakAlpha: number } {
  const theme2 = FLOOR_THEMES[2];
  const coldProbe = createVeilProbe();
  drawSteleCloisterJadeVeilOverlay(coldProbe.ctx, [makeVisibleCell(3, 3)], 0, 0, 48, theme2, 640, 480);
  expect(coldProbe.getSaveDepth()).toBe(0);
  const coldRect = coldProbe.rects.find((r) => r.style === STELE_JADE_VEIL_COLD);
  expect(coldRect, 'live 2F unlit cell emits cold jade veil fillRect').toBeDefined();

  const warmProbe = createVeilProbe();
  drawSteleCloisterJadeVeilOverlay(
    warmProbe.ctx,
    [makeVisibleCell(3, 3)],
    0,
    0,
    48,
    theme2,
    640,
    480,
    [{ x: 3, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: 5 }],
  );
  expect(warmProbe.getSaveDepth()).toBe(0);
  const warmRect = warmProbe.rects.find((r) => r.style === STELE_JADE_VEIL_WARM_OASIS);
  expect(warmRect, 'live 2F lit brazier center emits warm amber oasis fillRect').toBeDefined();

  return {
    coldPeakAlpha: coldRect?.alpha ?? 0,
    warmPeakAlpha: warmRect?.alpha ?? 0,
  };
}

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// Commit 222: 2F Cold Jade Veil De-Flattening & Warm Oasis Flip
// =============================================================================

describe('[Commit 222] 2F Cold Moonlit-Jade Veil De-Flattening & Asymmetric Warm Oasis', () => {
  it('1. locks live asymmetric veil peak alphas (cold = 0.28 in [0.24, 0.32], warm = 0.50 in [0.46, 0.56])', () => {
    const { coldPeakAlpha, warmPeakAlpha } = probeLiveVeilPeakAlphas();
    expect(coldPeakAlpha, 'cold veil peak alpha').toBeCloseTo(0.28, 6);
    expect(coldPeakAlpha).toBeGreaterThanOrEqual(0.24);
    expect(coldPeakAlpha).toBeLessThanOrEqual(0.32);

    expect(warmPeakAlpha, 'warm oasis peak alpha').toBeCloseTo(0.5, 6);
    expect(warmPeakAlpha).toBeGreaterThanOrEqual(0.46);
    expect(warmPeakAlpha).toBeLessThanOrEqual(0.56);
  });

  it('2. preserves >= 70% bay contrast under live cold veil on substrates, rendered 8x8 2F room, and 16H/16V corridors, while slashing visible-vs-explored seam dE76', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const { coldPeakAlpha } = probeLiveVeilPeakAlphas();

    const celadonRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon);
    const sunkenInkRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate);
    const abyssRgb = hexToRgb(p2.abyssBg);
    const coldRgb = hexToRgb(STELE_JADE_VEIL_COLD);

    // 2a. Bare substrate bay preservation under live cold veil
    const bareBayDeltaY = rgbRec709Y(celadonRgb) - rgbRec709Y(sunkenInkRgb);
    const coldCeladon = blendRgb(coldRgb, celadonRgb, coldPeakAlpha);
    const coldInk = blendRgb(coldRgb, sunkenInkRgb, coldPeakAlpha);
    const veiledBayDeltaY = rgbRec709Y(coldCeladon) - rgbRec709Y(coldInk);
    const veiledBayKeep = veiledBayDeltaY / bareBayDeltaY;
    const veiledBayRatio = rgbRec709Y(coldCeladon) / rgbRec709Y(coldInk);

    expect(veiledBayKeep, `veiled bay contrast keep=${(veiledBayKeep * 100).toFixed(1)}% >= 70%`).toBeGreaterThanOrEqual(0.7);
    expect(veiledBayDeltaY, `veiled celadon-vs-ink deltaY=${veiledBayDeltaY.toFixed(2)} >= 12.0 Y`).toBeGreaterThanOrEqual(12.0);
    expect(veiledBayRatio, `veiled celadon/ink ratio=${veiledBayRatio.toFixed(2)}x >= 2.0x`).toBeGreaterThanOrEqual(2.0);

    // 2b. Real rendered 8x8 2F room under live cold veil & visible-vs-explored boundary seam
    let raisedR = 0;
    let raisedG = 0;
    let raisedB = 0;
    let raisedN = 0;
    let sunkenR = 0;
    let sunkenG = 0;
    let sunkenB = 0;
    let sunkenN = 0;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        const mean = soft.regionMeanRgb(0, 0, 48, 48);
        const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        if (blockBias === 0) {
          raisedR += mean.r;
          raisedG += mean.g;
          raisedB += mean.b;
          raisedN += 1;
        } else {
          sunkenR += mean.r;
          sunkenG += mean.g;
          sunkenB += mean.b;
          sunkenN += 1;
        }
      }
    }

    const raisedBare: Rgb = { r: raisedR / raisedN, g: raisedG / raisedN, b: raisedB / raisedN };
    const sunkenBare: Rgb = { r: sunkenR / sunkenN, g: sunkenG / sunkenN, b: sunkenB / sunkenN };
    const roomBare: Rgb = {
      r: (raisedR + sunkenR) / 64,
      g: (raisedG + sunkenG) / 64,
      b: (raisedB + sunkenB) / 64,
    };

    const raisedVeiled = blendRgb(coldRgb, raisedBare, coldPeakAlpha);
    const sunkenVeiled = blendRgb(coldRgb, sunkenBare, coldPeakAlpha);
    const roomVeiled = blendRgb(coldRgb, roomBare, coldPeakAlpha);
    const roomBayDeltaY = rgbRec709Y(raisedVeiled) - rgbRec709Y(sunkenVeiled);
    const roomBayRatio = rgbRec709Y(raisedVeiled) / rgbRec709Y(sunkenVeiled);

    expect(roomBayDeltaY, `8x8 rendered room veiled bayDeltaY=${roomBayDeltaY.toFixed(2)} >= 8.0 Y`).toBeGreaterThanOrEqual(8.0);
    expect(roomBayRatio, `8x8 rendered room veiled ratio=${roomBayRatio.toFixed(2)}x >= 1.50x`).toBeGreaterThanOrEqual(1.5);

    // 2c. Visible vs Explored (0.50) boundary seam dE76
    const roomExplored = blendRgb(abyssRgb, roomBare, EXPLORED_FLOOR_FOG_ALPHA);
    const roomSeamDE = deltaERgb(roomVeiled, roomExplored);
    const celadonExplored = blendRgb(abyssRgb, celadonRgb, EXPLORED_FLOOR_FOG_ALPHA);
    const celadonSeamDE = deltaERgb(coldCeladon, celadonExplored);

    expect(roomSeamDE, `rendered 8x8 room vis-vs-exp seam dE76=${roomSeamDE.toFixed(2)} < 6.0`).toBeLessThan(6.0);
    expect(celadonSeamDE, `steleBayCeladon vis-vs-exp seam dE76=${celadonSeamDE.toFixed(2)} < 7.5`).toBeLessThan(7.5);

    // 2d. Real rendered 16H + 16V corridors under live cold veil
    let hR = 0;
    let hG = 0;
    let hB = 0;
    let vR = 0;
    let vG = 0;
    let vB = 0;
    for (let i = 0; i < 16; i += 1) {
      const hSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(hSoft.ctx, theme2, 4 + i, 3, 0, 0, 48, 'horizontal');
      const hm = hSoft.regionMeanRgb(0, 0, 48, 48);
      hR += hm.r;
      hG += hm.g;
      hB += hm.b;

      const vSoft = createSoftRasterCtx(48, 48);
      drawThemedFloorSurface(vSoft.ctx, theme2, 3, 4 + i, 0, 0, 48, 'vertical');
      const vm = vSoft.regionMeanRgb(0, 0, 48, 48);
      vR += vm.r;
      vG += vm.g;
      vB += vm.b;
    }
    const hVeiled = blendRgb(coldRgb, { r: hR / 16, g: hG / 16, b: hB / 16 }, coldPeakAlpha);
    const vVeiled = blendRgb(coldRgb, { r: vR / 16, g: vG / 16, b: vB / 16 }, coldPeakAlpha);
    const roomOverH = rgbRec709Y(roomVeiled) / rgbRec709Y(hVeiled);
    const roomOverV = rgbRec709Y(roomVeiled) / rgbRec709Y(vVeiled);

    expect(roomOverH, `veiled 2F Floor/H-Corr=${roomOverH.toFixed(3)}x >= 1.25x`).toBeGreaterThanOrEqual(1.25);
    expect(roomOverV, `veiled 2F Floor/V-Corr=${roomOverV.toFixed(3)}x >= 1.25x`).toBeGreaterThanOrEqual(1.25);
  });

  it('3. delivers crisp asymmetric cold-vs-warm brazier oasis flip while retaining bay relief, full 20-FG x N/P/D/T +3L atmo safety, and Pass 3 anti-inversion', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const { coldPeakAlpha, warmPeakAlpha } = probeLiveVeilPeakAlphas();

    const fb = hexToRgb(p2.floorBase);
    const fw = hexToRgb(p2.floorWash);
    const accM = hexToRgb(p2.accentMid);
    const accD = hexToRgb(p2.accentDark);
    const sideLichen = blendRgb(accM, fb, 0.12);
    const celadonRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon);
    const jadeFilletRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet);
    const sunkenInkRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate);

    const coldRgb = hexToRgb(STELE_JADE_VEIL_COLD);
    const warmRgb = hexToRgb(STELE_JADE_VEIL_WARM_OASIS);
    const mistRibbonRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const litWallCapL = rgbLuminance(addLightRgb(hexToRgb(p2.wallCap), amberRgb, 0.209));

    // 3a. Cold-vs-warm oasis flip & warm-oasis bay retention
    const coldFw = blendRgb(coldRgb, fw, coldPeakAlpha);
    const warmFw = blendRgb(warmRgb, fw, warmPeakAlpha);
    const coldCel = blendRgb(coldRgb, celadonRgb, coldPeakAlpha);
    const warmCel = blendRgb(warmRgb, celadonRgb, warmPeakAlpha);
    const warmCelPass3 = addLightRgb(warmCel, amberRgb, 0.209);
    const warmInk = blendRgb(warmRgb, sunkenInkRgb, warmPeakAlpha);

    const fwFlipDE = deltaERgb(coldFw, warmFw);
    const celFlipDE = deltaERgb(coldCel, warmCel);
    const celFlipPass3DE = deltaERgb(coldCel, warmCelPass3);
    const celDeltaB = rgbToLab(warmCel).b - rgbToLab(coldCel).b;
    const warmBayDeltaY = rgbRec709Y(warmCel) - rgbRec709Y(warmInk);
    const warmBayRatio = rgbRec709Y(warmCel) / rgbRec709Y(warmInk);

    expect(fwFlipDE, `floorWash cold-vs-warm dE76=${fwFlipDE.toFixed(2)} >= 14.0`).toBeGreaterThanOrEqual(14.0);
    expect(celFlipDE, `steleBayCeladon cold-vs-warm dE76=${celFlipDE.toFixed(2)} >= 14.5`).toBeGreaterThanOrEqual(14.5);
    expect(celFlipPass3DE, `steleBayCeladon cold-vs-warm+Pass3 dE76=${celFlipPass3DE.toFixed(2)} >= 24.0`).toBeGreaterThanOrEqual(24.0);
    expect(celDeltaB, `steleBayCeladon Lab delta b*=${celDeltaB.toFixed(2)} >= 11.0`).toBeGreaterThanOrEqual(11.0);
    expect(warmBayDeltaY, `warm oasis bay deltaY=${warmBayDeltaY.toFixed(2)} >= 8.8 Y`).toBeGreaterThanOrEqual(8.8);
    expect(warmBayRatio, `warm oasis bay ratio=${warmBayRatio.toFixed(2)}x >= 1.50x`).toBeGreaterThanOrEqual(1.5);

    // 3b. Probe LIVE 2F vignette stops (0.46 vigMid & 0.66 vigDark) directly from drawDungeonViewport
    const liveVigStops: Array<readonly [number, string]> = [];
    const vigProbeCtx: Record<string, unknown> = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      rect() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      clearRect() {},
      clip() {},
      translate() {},
      scale() {},
      rotate() {},
      drawImage() {},
      setLineDash() {},
      getLineDash() {
        return [];
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient(x0: number, y0: number, r0: number) {
        const isViewportVig = r0 > 0 && x0 === 320 && y0 === 240;
        return {
          addColorStop(offset: number, color: string) {
            if (isViewportVig) liveVigStops.push([offset, color]);
          },
        };
      },
    };
    Object.defineProperty(vigProbeCtx, ALPHA_KEY, {
      enumerable: true,
      configurable: true,
      get() {
        return 1;
      },
      set() {},
    });
    disposeTileCaches();
    drawDungeonViewport(
      vigProbeCtx as unknown as CanvasRenderingContext2D,
      { floor: 2, width: 3, height: 3, playerX: 1, playerY: 1, cells: [makeVisibleCell(1, 1)] },
      640,
      480,
      0,
      { skipPlayerToken: true },
    );
    const liveMidStop = liveVigStops.find(([off]) => Math.abs(off - 0.46) < 1e-6);
    const liveDarkStop = liveVigStops.find(([off]) => Math.abs(off - 0.66) < 1e-6);
    expect(liveMidStop, 'live 2F vignette must emit stop 0.46').toBeDefined();
    expect(liveDarkStop, 'live 2F vignette must emit stop 0.66').toBeDefined();
    const parsedLiveMid = liveMidStop !== undefined ? parseColorStyle(liveMidStop[1]) : null;
    const parsedLiveDark = liveDarkStop !== undefined ? parseColorStyle(liveDarkStop[1]) : null;
    expect(parsedLiveMid?.a).toBeCloseTo(0.035, 5);
    expect(parsedLiveDark?.a).toBeCloseTo(0.1, 5);
    const liveVigMidAlpha = parsedLiveMid?.a ?? 0.035;
    const liveVigDarkAlpha = parsedLiveDark?.a ?? 0.1;

    // 3c. Exhaustive 6 substrates x 11 transition steps x 20-FG x N/P/D/T + live vigMid/vigDark & Pass 3 anti-inversion
    const substrates: readonly (readonly [string, Rgb])[] = [
      ['floorBase', fb],
      ['floorWash', fw],
      ['sideLichen', sideLichen],
      ['steleBayCeladon', celadonRgb],
      ['steleJadeFillet', jadeFilletRgb],
      ['sunkenInkSlate', sunkenInkRgb],
    ];

    let worstL4 = 0;
    let worstCr20 = Number.POSITIVE_INFINITY;
    let maxPass3L = 0;

    for (let step = 0; step <= 10; step += 1) {
      const w = step / 10;
      const cA = coldPeakAlpha * (1 - w);
      const wA = warmPeakAlpha * w;
      for (const [subName, base] of substrates) {
        const tinted = blendRgb(warmRgb, blendRgb(coldRgb, base, cA), wA);
        const stMist = blendRgb(mistFilRgb, blendRgb(mistRibbonRgb, tinted, 0.065), 0.016);
        const stUnlit = blendRgb(accM, stMist, 0.024);
        const stVigMid = blendRgb(accM, stUnlit, liveVigMidAlpha);
        const stVigDark = blendRgb(accD, stUnlit, liveVigDarkAlpha);

        for (const [label, bg] of [
          [`${subName}@w=${w}`, tinted],
          [`${subName}@w=${w}+3L+vigMid`, stVigMid],
          [`${subName}@w=${w}+3L+vigDark`, stVigDark],
        ] as const) {
          const l4 = maxLum4(bg);
          if (l4 > worstL4) worstL4 = l4;
          expect(l4, `${label} maxL4=${l4.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);

          const cr = minContrast20(bg);
          if (cr.minCr < worstCr20) worstCr20 = cr.minCr;
          expect(cr.minCr, `${label} minCR20=${cr.minCr.toFixed(3)} (${cr.worstLabel}) >= 4.50`).toBeGreaterThanOrEqual(4.5);
        }

        const pass3L = rgbLuminance(addLightRgb(tinted, amberRgb, 0.209));
        if (pass3L > maxPass3L) maxPass3L = pass3L;
        expect(pass3L, `${subName}@w=${w}+Pass3 L=${pass3L.toFixed(5)} < litWallCapL=${litWallCapL.toFixed(5)}`).toBeLessThan(litWallCapL);
      }
    }

    // 3d. [Commit 222 R2 P1-1] DPR4 rendered-pixel regression lock on worst-case 2F rooms & H/V corridors
    //     under Cold Veil@0.28 + Mist + Unlit Halo + BOTH live vigMid (0.035) AND live vigDark (0.10)
    const r2Hotspots: readonly (readonly [string, CorridorAxis, number, number, number])[] = [
      ['H-CORR 23 (7,3)', 'horizontal', 7, 3, 23],
      ['V-CORR 23 (3,11)', 'vertical', 3, 11, 23],
      ['ROOM 23 (15,19)', 'none', 15, 19, 23],
    ];
    for (const [label, axis, gx, gy, sz] of r2Hotspots) {
      const rast = createSoftRasterCtx(sz * 4, sz * 4);
      rast.ctx.scale(4, 4);
      drawThemedFloorSurface(rast.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);
      const totalPx = sz * 4 * sz * 4;
      let hotspotMinCrMid = Number.POSITIVE_INFINITY;
      let hotspotMinCrDark = Number.POSITIVE_INFINITY;
      let hotspotMaxLN = 0;
      for (let i = 0; i < totalPx; i += 1) {
        const o = i * 3;
        const basePx: Rgb = { r: rast.buf[o] ?? 0, g: rast.buf[o + 1] ?? 0, b: rast.buf[o + 2] ?? 0 };
        const veiled = blendRgb(coldRgb, basePx, coldPeakAlpha);
        const stUnlit = blendRgb(accM, blendRgb(mistFilRgb, blendRgb(mistRibbonRgb, veiled, 0.065), 0.016), 0.024);
        const midBg = blendRgb(accM, stUnlit, liveVigMidAlpha);
        const darkBg = blendRgb(accD, stUnlit, liveVigDarkAlpha);
        const ln = Math.max(rgbLuminance(midBg), rgbLuminance(darkBg));
        if (ln > hotspotMaxLN) hotspotMaxLN = ln;
        const crMid = minContrast20(midBg).minCr;
        const crDark = minContrast20(darkBg).minCr;
        if (crMid < hotspotMinCrMid) hotspotMinCrMid = crMid;
        if (crDark < hotspotMinCrDark) hotspotMinCrDark = crDark;
      }
      expect(hotspotMaxLN, `${label} DPR4 max L_N=${hotspotMaxLN.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(hotspotMinCrMid, `${label} DPR4 vigMid@${liveVigMidAlpha} minCR20=${hotspotMinCrMid.toFixed(4)} >= 4.50`).toBeGreaterThanOrEqual(4.5);
      expect(hotspotMinCrDark, `${label} DPR4 vigDark@${liveVigDarkAlpha} minCR20=${hotspotMinCrDark.toFixed(4)} >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }

    expect(worstL4).toBeLessThanOrEqual(0.022);
    expect(worstCr20).toBeGreaterThanOrEqual(4.5);
    expect(maxPass3L).toBeLessThan(litWallCapL);
  });
});

// =============================================================================
// Commit 222: 2F Wall-Cap Sculpted Celadon Pediment Cadence & Parity
// =============================================================================

describe('[Commit 222] 2F Wall-Cap Sculpted Celadon Pediment Cadence & Zero Drift', () => {
  it('4. elevates 2F wall-cap relief cadence across 40x40 walls (arched [0.50..0.62], v1 celadon [0.26..0.36], notch [0.17..0.28], plain [0.17..0.28]) while preserving population/4x4 photometry', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const steleFrameStyle = withAlpha(p2.wallShadowInk, 0.72);
    const steleBackingStyle = withAlpha(p2.wallShadowInk, 0.42);
    const celadonPlaqueStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque;
    const lintelWellStyle = withAlpha(p2.wallRimColor, 0.16);
    const lintelGrooveStyle = withAlpha(p2.wallShadowInk, 0.62);

    let v0Count = 0;
    let v1Count = 0;
    let notchCount = 0;
    let plainCount = 0;

    // Collect up to 16 representative tiles per class from the 40x40 scan for accurate population popLWall
    const classSamples: Record<'v0' | 'v1' | 'notch' | 'plain', Array<readonly [number, number]>> = {
      v0: [],
      v1: [],
      notch: [],
      plain: [],
    };

    for (let gy = 0; gy < 40; gy += 1) {
      for (let gx = 0; gx < 40; gx += 1) {
        const rec = recordTileOpStream(2, gx, gy, 48);
        expect(rec.getSaveDepth()).toBe(0);
        const hasV1 = rec.styles.includes(celadonPlaqueStyle);
        const hasArched = rec.styles.includes(steleFrameStyle) || rec.styles.includes(steleBackingStyle);
        const hasNotch = rec.styles.includes(lintelWellStyle) && rec.styles.includes(lintelGrooveStyle);
        expect(hasArched && hasNotch, `(${gx},${gy}) mutually exclusive arched/notch`).toBe(false);

        if (hasV1) {
          v1Count += 1;
          if (classSamples.v1.length < 16) classSamples.v1.push([gx, gy]);
        } else if (hasArched) {
          v0Count += 1;
          if (classSamples.v0.length < 16) classSamples.v0.push([gx, gy]);
        } else if (hasNotch) {
          notchCount += 1;
          if (classSamples.notch.length < 16) classSamples.notch.push([gx, gy]);
        } else {
          plainCount += 1;
          if (classSamples.plain.length < 16) classSamples.plain.push([gx, gy]);
        }
      }
    }

    const total = 1600;
    const archedShare = (v0Count + v1Count) / total;
    const v1Share = v1Count / total;
    const notchShare = notchCount / total;
    const plainShare = plainCount / total;

    expect(archedShare, `arched=${(archedShare * 100).toFixed(1)}% in [50%, 62%]`).toBeGreaterThanOrEqual(0.5);
    expect(archedShare).toBeLessThanOrEqual(0.62);
    expect(v1Share, `v1 celadon=${(v1Share * 100).toFixed(1)}% in [26%, 36%]`).toBeGreaterThanOrEqual(0.26);
    expect(v1Share).toBeLessThanOrEqual(0.36);
    expect(notchShare, `notch=${(notchShare * 100).toFixed(1)}% in [17%, 28%]`).toBeGreaterThanOrEqual(0.17);
    expect(notchShare).toBeLessThanOrEqual(0.28);
    expect(plainShare, `plain=${(plainShare * 100).toFixed(1)}% in [17%, 28%]`).toBeGreaterThanOrEqual(0.17);
    expect(plainShare).toBeLessThanOrEqual(0.28);

    // 1600-tile population popLWall via exact class-weighted cap mean RGB
    const measureCapMean = (coords: readonly (readonly [number, number])[]): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      for (const [gx, gy] of coords) {
        disposeTileCaches();
        const soft = createSoftRasterCtx(48, 48);
        drawDungeonTile(
          soft.ctx,
          { floor: 2, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const wm = soft.regionMeanRgb(0, 2, 48, 30);
        r += wm.r;
        g += wm.g;
        b += wm.b;
      }
      const n = Math.max(1, coords.length);
      return { r: r / n, g: g / n, b: b / n };
    };

    const mV0 = measureCapMean(classSamples.v0);
    const mV1 = measureCapMean(classSamples.v1);
    const mNotch = measureCapMean(classSamples.notch);
    const mPlain = measureCapMean(classSamples.plain);
    const popWallRgb: Rgb = {
      r: (mV0.r * v0Count + mV1.r * v1Count + mNotch.r * notchCount + mPlain.r * plainCount) / total,
      g: (mV0.g * v0Count + mV1.g * v1Count + mNotch.g * notchCount + mPlain.g * plainCount) / total,
      b: (mV0.b * v0Count + mV1.b * v1Count + mNotch.b * notchCount + mPlain.b * plainCount) / total,
    };
    const popLWall = rgbLuminance(popWallRgb);
    expect(popLWall, `1600-tile population popLWall=${popLWall.toFixed(5)} >= 0.079`).toBeGreaterThanOrEqual(0.079);

    // 4x4 grid wall cap photometry + unlitCR + brazierCapCR + wallRim/cap N/P/D/T
    const grid4x4Coords: Array<readonly [number, number]> = [];
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        grid4x4Coords.push([gx, gy]);
      }
    }
    const wallMean4x4 = measureCapMean(grid4x4Coords);
    const lWall4x4 = rgbLuminance(wallMean4x4);

    let roomR = 0;
    let roomG = 0;
    let roomB = 0;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const soft = createSoftRasterCtx(48, 48);
        drawThemedFloorSurface(soft.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        const rm = soft.regionMeanRgb(0, 0, 48, 48);
        roomR += rm.r;
        roomG += rm.g;
        roomB += rm.b;
      }
    }
    const lRoom = rgbLuminance({ r: roomR / 64, g: roomG / 64, b: roomB / 64 });
    const unlitCr = lumContrast(lWall4x4, lRoom);
    const brazierCapCr = lumContrast(relativeLuminance(p2.accentBright), lWall4x4);
    const wallRimRgb = hexToRgb(p2.wallRimColor);

    expect(lWall4x4, `4x4 lWall=${lWall4x4.toFixed(5)} >= 0.079`).toBeGreaterThanOrEqual(0.079);
    expect(unlitCr, `2F 4x4 unlit wall/room CR=${unlitCr.toFixed(3)} >= 2.22`).toBeGreaterThanOrEqual(2.22);
    expect(brazierCapCr, `2F #5CD6E4 brazier vs wall cap CR=${brazierCapCr.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
    expect(
      lumContrast(rgbLuminance(wallRimRgb), lWall4x4),
      '2F wallRim vs 4x4 wallCap [Normal] >= 3.5',
    ).toBeGreaterThanOrEqual(3.5);
    for (const [modeName, matrix] of MACHADO_MODES) {
      expect(
        lumContrast(cvdLuminance(wallRimRgb, matrix), cvdLuminance(wallMean4x4, matrix)),
        `2F wallRim vs 4x4 wallCap [${modeName}] >= 3.5`,
      ).toBeGreaterThanOrEqual(3.5);
    }
  });

  it('5. locks zero 2F wall mortar-lichen RNG drift across 16x16 tiles and 100% bit-identical wall rendering on Floors 1/3/4/5 across 4x4 grids', () => {
    const darkLic = withAlpha('#1C2C21', 0.38);
    const midLic = withAlpha('#314939', 0.24);
    const lichenRecords: string[] = [];

    for (let gy = 0; gy < 16; gy += 1) {
      for (let gx = 0; gx < 16; gx += 1) {
        const rec = recordTileOpStream(2, gx, gy, 48);
        const matches: string[] = [];
        for (let i = 1; i < rec.ops.length; i += 1) {
          const op = rec.ops[i];
          const prev = rec.ops[i - 1] ?? '';
          if ((op === `F:${darkLic}` || op === `F:${midLic}`) && prev.startsWith('A:')) {
            matches.push(`${op}@${prev}`);
          }
        }
        if (matches.length > 0) {
          lichenRecords.push(`${gx},${gy}:${matches.join('+')}`);
        }
      }
    }

    expect(lichenRecords.length, '2F 16x16 mortar lichen tile count unchanged').toBe(53);
    expect(fnv1aHex(lichenRecords.join('\n')), '2F 16x16 mortar lichen RNG stream bit-identical').toBe('e859611d');

    const expectedOtherFloorHashes: readonly (readonly [FloorNumber, string])[] = [
      [1, '06493863'],
      [3, 'e793eef0'],
      [4, '0e1850b8'], // Commit 223B upgraded 4F wallBrass (#58411D -> #693B00)
      [5, '4d2eb70e'],
    ];
    for (const [fl, expectedHash] of expectedOtherFloorHashes) {
      const parts: string[] = [];
      for (let gy = 0; gy < 4; gy += 1) {
        for (let gx = 0; gx < 4; gx += 1) {
          const rec = recordTileOpStream(fl, gx, gy, 48);
          expect(rec.getSaveDepth()).toBe(0);
          parts.push(`${gx},${gy}=${fnv1aHex(rec.ops.join('\n'))}`);
        }
      }
      expect(fnv1aHex(parts.join('|')), `Floor ${fl} 4x4 walls 100% bit-identical`).toBe(expectedHash);
    }
  });

  it('6. enforces strict source hygiene redlines in this test file (zero forbidden tokens, zero CRLF)', () => {
    const selfSrc = fs.readFileSync(path.resolve('tests/world-2f-veil-and-wall-cadence.test.ts'), 'utf8');
    const dotAlphaRe = new RegExp(`\\.${ALPHA_KEY}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const suppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');

    expect(selfSrc).not.toContain('\r');
    expect(selfSrc).not.toContain(SHADOW_KEY);
    expect(selfSrc).not.toMatch(dotAlphaRe);
    expect(selfSrc).not.toMatch(suppressRe);
    const codeOnly = selfSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(codeOnly).not.toMatch(anyTypeRe);
    expect(codeOnly).not.toMatch(postfixBangRe);
  });
});
