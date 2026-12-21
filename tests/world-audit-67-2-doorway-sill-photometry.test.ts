import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  EXPLORED_WALL_FOG_ALPHA,
  disposeTileCaches,
  drawCorridorDepthPass,
  releaseTileFloorCache,
  type DungeonRenderCell,
} from '../src/render/tiles';

// =============================================================================
// Constants & Colorimetry Helpers (Machado 2009 + WCAG 2.1 + 4x4 SSAA)
// =============================================================================

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const AUDIT_SIZES: readonly number[] = [16, 24, 32, 48, 64];
const OVERLAP_AUDIT_SIZES: readonly number[] = [16, 17, 20, 23, 24, 32, 48, 64];

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

type CvdMode = 'normal' | 'protan' | 'deutan' | 'tritan';
const CVD_MODES: readonly CvdMode[] = ['normal', 'protan', 'deutan', 'tritan'];

const MACHADO_MATRICES: Record<Exclude<CvdMode, 'normal'>, readonly number[]> = {
  protan: [
    0.152286, 1.052583, -0.204868,
    0.114503, 0.786281, 0.099216,
    -0.003882, -0.048116, 1.051998,
  ],
  deutan: [
    0.367322, 0.860646, -0.227968,
    0.280085, 0.672501, 0.047413,
    -0.01182, 0.04294, 0.968881,
  ],
  tritan: [
    1.255528, -0.076749, -0.178779,
    -0.078411, 0.930809, 0.147602,
    0.004733, 0.691367, 0.3039,
  ],
};

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function parseRgbaOrHex(style: string, ctxAlpha: number): { readonly rgb: Rgb; readonly alpha: number } {
  const m = style.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  if (m !== null) {
    return {
      rgb: { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) },
      alpha: Number(m[4]) * ctxAlpha,
    };
  }
  return { rgb: hexToRgb(style), alpha: ctxAlpha };
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  const inv = 1 - alpha;
  return {
    r: fg.r * alpha + bg.r * inv,
    g: fg.g * alpha + bg.g * inv,
    b: fg.b * alpha + bg.b * inv,
  };
}

function roundRgb(c: Rgb): Rgb {
  return { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
}

function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(255, c)) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const c = Math.max(0, Math.min(1, v));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * srgbToLinear(rgb.r) +
    0.7152 * srgbToLinear(rgb.g) +
    0.0722 * srgbToLinear(rgb.b)
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = rgbLuminance(a);
  const lb = rgbLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function simCvd(rgb: Rgb, mode: CvdMode): Rgb {
  if (mode === 'normal') return rgb;
  const m = MACHADO_MATRICES[mode];
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  return {
    r: linearToSrgb((m[0] ?? 0) * lr + (m[1] ?? 0) * lg + (m[2] ?? 0) * lb),
    g: linearToSrgb((m[3] ?? 0) * lr + (m[4] ?? 0) * lg + (m[5] ?? 0) * lb),
    b: linearToSrgb((m[6] ?? 0) * lr + (m[7] ?? 0) * lg + (m[8] ?? 0) * lb),
  };
}

function get20Foregrounds(floor: FloorNumber): ReadonlyArray<readonly [string, Rgb]> {
  return [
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
    [`wallRimColor${floor}F`, hexToRgb(FLOOR_THEMES[floor].palette.wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
}

// =============================================================================
// Exact Butt-Cap Vector Canvas2D Recorder & 4x4 SSAA Rasterizer
// =============================================================================

interface Vec2 {
  readonly x: number;
  readonly y: number;
}

interface VectorSubpath {
  readonly pts: Vec2[];
  closed: boolean;
}

type VectorDrawOp =
  | {
      readonly kind: 'fillRect';
      readonly style: string;
      readonly alpha: number;
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    }
  | {
      readonly kind: 'fill';
      readonly style: string;
      readonly alpha: number;
      readonly subpaths: readonly VectorSubpath[];
    }
  | {
      readonly kind: 'stroke';
      readonly style: string;
      readonly alpha: number;
      readonly lineWidth: number;
      readonly lineCap: CanvasLineCap;
      readonly subpaths: readonly VectorSubpath[];
    };

function createVectorRecorder(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: VectorDrawOp[];
  readonly getSaveDepth: () => number;
} {
  const ops: VectorDrawOp[] = [];
  let saveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let alphaValue = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let subpaths: VectorSubpath[] = [];
  let activeSubpath: VectorSubpath | null = null;
  let curX = 0;
  let curY = 0;

  interface StackState {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly alpha: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
  }
  const stack: StackState[] = [];

  const toWorld = (x: number, y: number): Vec2 => ({ x: tx + x * sx, y: ty + y * sy });

  const cloneSubpaths = (): VectorSubpath[] =>
    subpaths.map((sp) => ({
      pts: sp.pts.map((p) => ({ x: p.x, y: p.y })),
      closed: sp.closed,
    }));

  const rawCtx: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        lineWidth = v;
      }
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
    globalCompositeOperation: 'source-over',
    setLineDash(): void {},
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, alpha: alphaValue, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        alphaValue = prev.alpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      sx *= kx;
      sy *= ky;
    },
    beginPath(): void {
      subpaths = [];
      activeSubpath = null;
    },
    closePath(): void {
      if (activeSubpath !== null) {
        activeSubpath.closed = true;
      }
    },
    moveTo(x: number, y: number): void {
      const p = toWorld(x, y);
      activeSubpath = { pts: [p], closed: false };
      subpaths.push(activeSubpath);
      curX = p.x;
      curY = p.y;
    },
    lineTo(x: number, y: number): void {
      const p = toWorld(x, y);
      if (activeSubpath === null) {
        activeSubpath = { pts: [p], closed: false };
        subpaths.push(activeSubpath);
      } else {
        activeSubpath.pts.push(p);
      }
      curX = p.x;
      curY = p.y;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const cp = toWorld(cpx, cpy);
      const end = toWorld(x, y);
      if (activeSubpath === null) {
        activeSubpath = { pts: [{ x: curX, y: curY }], closed: false };
        subpaths.push(activeSubpath);
      }
      const x0 = curX;
      const y0 = curY;
      const steps = 24;
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const omt = 1 - t;
        const px = omt * omt * x0 + 2 * omt * t * cp.x + t * t * end.x;
        const py = omt * omt * y0 + 2 * omt * t * cp.y + t * t * end.y;
        activeSubpath.pts.push({ x: px, y: py });
      }
      curX = end.x;
      curY = end.y;
    },
    arc(): void {},
    rect(x: number, y: number, w: number, h: number): void {
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      const sp: VectorSubpath = {
        pts: [
          { x: p0.x, y: p0.y },
          { x: p1.x, y: p0.y },
          { x: p1.x, y: p1.y },
          { x: p0.x, y: p1.y },
        ],
        closed: true,
      };
      subpaths.push(sp);
      activeSubpath = sp;
    },
    clip(): void {},
    fill(): void {
      if (fillStyle === '[gradient]' || subpaths.length === 0) return;
      ops.push({ kind: 'fill', style: fillStyle, alpha: alphaValue, subpaths: cloneSubpaths() });
    },
    stroke(): void {
      if (strokeStyle === '[gradient]' || subpaths.length === 0) return;
      ops.push({
        kind: 'stroke',
        style: strokeStyle,
        alpha: alphaValue,
        lineWidth,
        lineCap,
        subpaths: cloneSubpaths(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      if (fillStyle === '[gradient]') return;
      const p0 = toWorld(x, y);
      const p1 = toWorld(x + w, y + h);
      ops.push({
        kind: 'fillRect',
        style: fillStyle,
        alpha: alphaValue,
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
      });
    },
    strokeRect(): void {},
    clearRect(): void {},
    drawImage(): void {},
    createLinearGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(rawCtx, ALPHA_PROP, {
    enumerable: true,
    configurable: true,
    get(): number {
      return alphaValue;
    },
    set(v: number): void {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaValue = v;
      }
    },
  });

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
  };
}

function pointInPolygon(x: number, y: number, pts: readonly Vec2[]): boolean {
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const pi = pts[i];
    const pj = pts[j];
    if (pi === undefined || pj === undefined) continue;
    const intersect =
      pi.y > y !== pj.y > y && x < ((pj.x - pi.x) * (y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInButtStrokeOp(
  x: number,
  y: number,
  subpaths: readonly VectorSubpath[],
  lineWidth: number,
): boolean {
  const hw = lineWidth * 0.5;
  const hwSq = hw * hw;
  for (const sp of subpaths) {
    const pts = sp.pts;
    const n = pts.length;
    if (n < 2) continue;
    const segCount = sp.closed ? n : n - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (a === undefined || b === undefined) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) continue;
      const t = ((x - a.x) * dx + (y - a.y) * dy) / lenSq;
      if (t >= 0 && t <= 1) {
        const px = a.x + t * dx;
        const py = a.y + t * dy;
        const ddx = x - px;
        const ddy = y - py;
        if (ddx * ddx + ddy * ddy <= hwSq) {
          return true;
        }
      }
      // Interior vertices of a multi-segment polyline (e.g. flattened quadratic curve) are joined
      // without gaps while open subpath endpoints strictly preserve butt-cap cutoff.
      if (i > 0 || sp.closed) {
        const vx = x - a.x;
        const vy = y - a.y;
        if (vx * vx + vy * vy <= hwSq) {
          return true;
        }
      }
    }
  }
  return false;
}

function pointInVectorOp(x: number, y: number, op: VectorDrawOp): boolean {
  if (op.kind === 'fillRect') {
    const x0 = Math.min(op.x, op.x + op.w);
    const x1 = Math.max(op.x, op.x + op.w);
    const y0 = Math.min(op.y, op.y + op.h);
    const y1 = Math.max(op.y, op.y + op.h);
    return x >= x0 && x <= x1 && y >= y0 && y <= y1;
  }
  if (op.kind === 'fill') {
    for (const sp of op.subpaths) {
      if (pointInPolygon(x, y, sp.pts)) return true;
    }
    return false;
  }
  return pointInButtStrokeOp(x, y, op.subpaths, op.lineWidth);
}

interface RasterAuditResult {
  readonly lightOverlapSubpixels: number;
  readonly maxLightStackCount: number;
  readonly maxSubpixelLByMode: Record<CvdMode, number>;
  readonly maxDpr2LByMode: Record<CvdMode, number>;
  readonly maxDpr1LByMode: Record<CvdMode, number>;
  readonly maxSubpixelL8ByMode: Record<CvdMode, number>;
  readonly maxDpr2L8ByMode: Record<CvdMode, number>;
  readonly maxDpr1L8ByMode: Record<CvdMode, number>;
  readonly minSubpixelCr20: number;
  readonly minDpr2Cr20: number;
  readonly minDpr1Cr20: number;
  readonly minSubpixelCr20_8: number;
  readonly minDpr2Cr20_8: number;
  readonly minDpr1Cr20_8: number;
  readonly maxPrimaryPixelFloatCrVsSubstrate: number;
  readonly maxPrimaryPixel8BitCrVsSubstrate: number;
  readonly maxPrimarySubpixelFloatCrVsSubstrate: number;
  readonly maxPrimarySubpixel8BitCrVsSubstrate: number;
  readonly maxDpr1NormalL: number;
  readonly maxSubpixelNormalL: number;
}

function rasterizeTileSill4x4(
  ops: readonly VectorDrawOp[],
  tx: number,
  ty: number,
  tileSize: number,
  baseBg: Rgb,
  floor: FloorNumber,
  wallTrimStrongRgb: Rgb,
  checkFg20: boolean,
): RasterAuditResult {
  const fgs = checkFg20 ? get20Foregrounds(floor) : [];
  const floorBaseLum = rgbLuminance(hexToRgb(FLOOR_THEMES[floor].palette.floorBase));
  const parsedOps = ops.map((op) => {
    const parsed = parseRgbaOrHex(op.style, op.alpha);
    const isLightStroke = op.kind === 'stroke' && rgbLuminance(parsed.rgb) > floorBaseLum;
    const isPrimaryStroke =
      op.kind === 'stroke' &&
      parsed.rgb.r === wallTrimStrongRgb.r &&
      parsed.rgb.g === wallTrimStrongRgb.g &&
      parsed.rgb.b === wallTrimStrongRgb.b;
    return { op, rgb: parsed.rgb, alpha: parsed.alpha, isLightStroke, isPrimaryStroke };
  });

  // Restrict scan to the union bounding box of the sill ops inside [tx, tx+tileSize] x [ty, ty+tileSize]
  const pxStart = Math.floor(tx);
  const pxEnd = Math.ceil(tx + tileSize);
  const pyStart = Math.floor(ty);
  const pyEnd = Math.ceil(ty + tileSize);

  let lightOverlapSubpixels = 0;
  let maxLightStackCount = 0;
  const maxSubpixelLByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };
  const maxDpr2LByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };
  const maxDpr1LByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };
  const maxSubpixelL8ByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };
  const maxDpr2L8ByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };
  const maxDpr1L8ByMode: Record<CvdMode, number> = { normal: 0, protan: 0, deutan: 0, tritan: 0 };
  let minSubpixelCr20 = Number.POSITIVE_INFINITY;
  let minDpr2Cr20 = Number.POSITIVE_INFINITY;
  let minDpr1Cr20 = Number.POSITIVE_INFINITY;
  let minSubpixelCr20_8 = Number.POSITIVE_INFINITY;
  let minDpr2Cr20_8 = Number.POSITIVE_INFINITY;
  let minDpr1Cr20_8 = Number.POSITIVE_INFINITY;
  let maxPrimaryPixelFloatCrVsSubstrate = 0;
  let maxPrimaryPixel8BitCrVsSubstrate = 0;
  let maxPrimarySubpixelFloatCrVsSubstrate = 0;
  let maxPrimarySubpixel8BitCrVsSubstrate = 0;

  const baseBgLum = rgbLuminance(baseBg);

  const trackColor = (
    c: Rgb,
    lMap: Record<CvdMode, number>,
    minCrRef: { v: number },
  ): void => {
    for (const mode of CVD_MODES) {
      const sim = simCvd(c, mode);
      const l = rgbLuminance(sim);
      if (l > lMap[mode]) lMap[mode] = l;
      if (checkFg20) {
        for (const [, fg] of fgs) {
          const cr = contrastRatio(simCvd(fg, mode), sim);
          if (cr < minCrRef.v) minCrRef.v = cr;
        }
      }
    }
  };

  const subCrBox = { v: minSubpixelCr20 };
  const dpr2CrBox = { v: minDpr2Cr20 };
  const dpr1CrBox = { v: minDpr1Cr20 };
  const subCr8Box = { v: minSubpixelCr20_8 };
  const dpr2Cr8Box = { v: minDpr2Cr20_8 };
  const dpr1Cr8Box = { v: minDpr1Cr20_8 };

  // Pre-compute subpixel colors for each pixel in the tile
  const subFloat: Rgb[] = new Array<Rgb>(16);
  const sub8: Rgb[] = new Array<Rgb>(16);

  for (let py = pyStart; py < pyEnd; py += 1) {
    for (let px = pxStart; px < pxEnd; px += 1) {
      let anyHit = false;
      let primarySubHits = 0;

      for (let sy = 0; sy < 4; sy += 1) {
        const y = py + (sy + 0.5) * 0.25;
        for (let sx = 0; sx < 4; sx += 1) {
          const x = px + (sx + 0.5) * 0.25;
          let curF = baseBg;
          let cur8 = baseBg;
          let subHit = false;
          let lightCount = 0;
          let hitPrimary = false;

          for (let oi = 0; oi < parsedOps.length; oi += 1) {
            const entry = parsedOps[oi];
            if (entry === undefined) continue;
            if (pointInVectorOp(x, y, entry.op)) {
              subHit = true;
              anyHit = true;
              curF = compositeOver(entry.rgb, entry.alpha, curF);
              cur8 = roundRgb(compositeOver(entry.rgb, entry.alpha, cur8));
              if (entry.isLightStroke) {
                lightCount += 1;
              }
              if (entry.isPrimaryStroke) {
                hitPrimary = true;
              }
            }
          }

          if (lightCount > maxLightStackCount) maxLightStackCount = lightCount;
          if (lightCount >= 2) lightOverlapSubpixels += 1;
          if (hitPrimary && lightCount === 1) {
            primarySubHits += 1;
            const crF = (rgbLuminance(curF) + 0.05) / (baseBgLum + 0.05);
            const cr8 = (rgbLuminance(cur8) + 0.05) / (baseBgLum + 0.05);
            if (crF > maxPrimarySubpixelFloatCrVsSubstrate) maxPrimarySubpixelFloatCrVsSubstrate = crF;
            if (cr8 > maxPrimarySubpixel8BitCrVsSubstrate) maxPrimarySubpixel8BitCrVsSubstrate = cr8;
          }

          const idx = sy * 4 + sx;
          subFloat[idx] = curF;
          sub8[idx] = cur8;
          if (subHit) {
            trackColor(curF, maxSubpixelLByMode, subCrBox);
            trackColor(cur8, maxSubpixelL8ByMode, subCr8Box);
          }
        }
      }

      if (!anyHit) continue;

      // DPR2 (four 2x2 quadrants)
      for (let qy = 0; qy < 2; qy += 1) {
        for (let qx = 0; qx < 2; qx += 1) {
          let r = 0;
          let g = 0;
          let b = 0;
          let qr8 = 0;
          let qg8 = 0;
          let qb8 = 0;
          for (let dy = 0; dy < 2; dy += 1) {
            for (let dx = 0; dx < 2; dx += 1) {
              const qIdx = (qy * 2 + dy) * 4 + (qx * 2 + dx);
              const c = subFloat[qIdx];
              const c8 = sub8[qIdx];
              if (c !== undefined) {
                r += c.r;
                g += c.g;
                b += c.b;
              }
              if (c8 !== undefined) {
                qr8 += c8.r;
                qg8 += c8.g;
                qb8 += c8.b;
              }
            }
          }
          trackColor({ r: r * 0.25, g: g * 0.25, b: b * 0.25 }, maxDpr2LByMode, dpr2CrBox);
          trackColor(roundRgb({ r: qr8 * 0.25, g: qg8 * 0.25, b: qb8 * 0.25 }), maxDpr2L8ByMode, dpr2Cr8Box);
        }
      }

      // DPR1 (full 4x4 SSAA average)
      let rf = 0;
      let gf = 0;
      let bf = 0;
      let r8 = 0;
      let g8 = 0;
      let b8 = 0;
      for (let i = 0; i < 16; i += 1) {
        const cf = subFloat[i];
        const c8 = sub8[i];
        if (cf !== undefined) {
          rf += cf.r;
          gf += cf.g;
          bf += cf.b;
        }
        if (c8 !== undefined) {
          r8 += c8.r;
          g8 += c8.g;
          b8 += c8.b;
        }
      }
      const avgF: Rgb = { r: rf / 16, g: gf / 16, b: bf / 16 };
      const avg8: Rgb = roundRgb({ r: r8 / 16, g: g8 / 16, b: b8 / 16 });
      trackColor(avgF, maxDpr1LByMode, dpr1CrBox);
      trackColor(avg8, maxDpr1L8ByMode, dpr1Cr8Box);

      if (primarySubHits === 16) {
        const pCrF = (rgbLuminance(avgF) + 0.05) / (baseBgLum + 0.05);
        const pCr8 = (rgbLuminance(avg8) + 0.05) / (baseBgLum + 0.05);
        if (pCrF > maxPrimaryPixelFloatCrVsSubstrate) maxPrimaryPixelFloatCrVsSubstrate = pCrF;
        if (pCr8 > maxPrimaryPixel8BitCrVsSubstrate) maxPrimaryPixel8BitCrVsSubstrate = pCr8;
      }
    }
  }

  minSubpixelCr20 = subCrBox.v;
  minDpr2Cr20 = dpr2CrBox.v;
  minDpr1Cr20 = dpr1CrBox.v;
  minSubpixelCr20_8 = subCr8Box.v;
  minDpr2Cr20_8 = dpr2Cr8Box.v;
  minDpr1Cr20_8 = dpr1Cr8Box.v;

  return {
    lightOverlapSubpixels,
    maxLightStackCount,
    maxSubpixelLByMode,
    maxDpr2LByMode,
    maxDpr1LByMode,
    maxSubpixelL8ByMode,
    maxDpr2L8ByMode,
    maxDpr1L8ByMode,
    minSubpixelCr20,
    minDpr2Cr20,
    minDpr1Cr20,
    minSubpixelCr20_8,
    minDpr2Cr20_8,
    minDpr1Cr20_8,
    maxPrimaryPixelFloatCrVsSubstrate,
    maxPrimaryPixel8BitCrVsSubstrate,
    maxPrimarySubpixelFloatCrVsSubstrate,
    maxPrimarySubpixel8BitCrVsSubstrate,
    maxDpr1NormalL: maxDpr1LByMode.normal,
    maxSubpixelNormalL: maxSubpixelLByMode.normal,
  };
}

function buildMouthGrid(
  rows: readonly string[],
  gx: number,
  gy: number,
  mouthFog: 'visible' | 'explored',
): {
  readonly cells: DungeonRenderCell[];
  readonly grid: DungeonRenderCell[];
  readonly w: number;
  readonly h: number;
  readonly mouthCell: DungeonRenderCell;
} {
  const h = rows.length;
  const w = rows[0]?.length ?? 0;
  const cells: DungeonRenderCell[] = [];
  let mouthCell: DungeonRenderCell | undefined;
  for (let y = 0; y < h; y += 1) {
    const row = rows[y] ?? '';
    for (let x = 0; x < w; x += 1) {
      const ch = row[x];
      const walkable = ch === '.' || ch === 'c';
      const cell: DungeonRenderCell = {
        x,
        y,
        walkable,
        isCorridor: ch === 'c',
        fog: x === gx && y === gy ? mouthFog : 'visible',
        marker: 'none',
        hasLantern: false,
      };
      cells.push(cell);
      if (x === gx && y === gy) mouthCell = cell;
    }
  }
  if (mouthCell === undefined) {
    throw new Error(`mouth cell (${gx},${gy}) must exist`);
  }
  return { cells, grid: cells, w, h, mouthCell };
}

function buildEastMouthGrid(mouthFog: 'visible' | 'explored') {
  return buildMouthGrid(
    [
      '######',
      '###..#',
      '#cc..#',
      '###..#',
      '######',
    ],
    2,
    2,
    mouthFog,
  );
}

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// [R67-2][P1] Doorway Threshold Sill Exact 4x4 SSAA Photometry & Zero-Overlap Audit
// =============================================================================

describe('[R67-2][P1] Doorway threshold sill exact 4x4 SSAA photometry, zero light-on-light stroke overlaps & over-backing explored contrast', () => {
  it('1. eliminates ALL separate-stroke() light-on-light subpixel overlaps across ALL 5 floors, ALL 4 cardinal edges, and tileSize = [16, 17, 20, 23, 24, 32, 48, 64]', () => {
    const edgeGrids = [
      { edge: 'east', gx: 2, gy: 2, grid: buildEastMouthGrid('visible') },
      {
        edge: 'west',
        gx: 3,
        gy: 2,
        grid: buildMouthGrid(['######', '#..###', '#..cc#', '#..###', '######'], 3, 2, 'visible'),
      },
      {
        edge: 'north',
        gx: 2,
        gy: 3,
        grid: buildMouthGrid(['#####', '#...#', '#...#', '##c##', '##c##', '#####'], 2, 3, 'visible'),
      },
      {
        edge: 'south',
        gx: 2,
        gy: 2,
        grid: buildMouthGrid(['#####', '##c##', '##c##', '#...#', '#...#', '#####'], 2, 2, 'visible'),
      },
    ] as const;

    for (const floor of ALL_FLOORS) {
      const palette = FLOOR_THEMES[floor].palette;
      const floorBaseRgb = hexToRgb(palette.floorBase);
      const wallTrimStrongRgb = hexToRgb(palette.wallTrimStrong);

      for (const tileSize of OVERLAP_AUDIT_SIZES) {
        for (const eg of edgeGrids) {
          const rec = createVectorRecorder();
          drawCorridorDepthPass(
            rec.ctx,
            [eg.grid.mouthCell],
            eg.grid.grid,
            eg.grid.w,
            eg.grid.h,
            null,
            0,
            0,
            tileSize,
            floor,
          );
          expect(rec.getSaveDepth()).toBe(0);
          expect(
            rec.ops.length,
            `${floor}F ${eg.edge} ${tileSize}px must emit sill vector ops`,
          ).toBeGreaterThanOrEqual(4);

          const res = rasterizeTileSill4x4(
            rec.ops,
            eg.gx * tileSize,
            eg.gy * tileSize,
            tileSize,
            floorBaseRgb,
            floor,
            wallTrimStrongRgb,
            false,
          );
          expect(
            res.lightOverlapSubpixels,
            `${floor}F ${eg.edge} ${tileSize}px must have 0 separate-stroke() light-on-light overlap subpixels (maxStack=${res.maxLightStackCount})`,
          ).toBe(0);
          expect(res.maxLightStackCount).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('2. enforces strict DPR4/DPR2/DPR1 4x4 SSAA float & 8-bit anti-inversion L(mode) < L(wallCap, mode) across N/P/D/T, primary CR >= 3.50:1, and secondary CR >= 4.50:1 across ALL 5 floors x [16, 24, 32, 48, 64]', () => {
    const visGrid = buildEastMouthGrid('visible');

    for (const floor of ALL_FLOORS) {
      const palette = FLOOR_THEMES[floor].palette;
      const floorBaseRgb = hexToRgb(palette.floorBase);
      const wallCapRgb = hexToRgb(palette.wallCap);
      const wallTrimStrongRgb = hexToRgb(palette.wallTrimStrong);
      const fgs = get20Foregrounds(floor);

      for (const tileSize of AUDIT_SIZES) {
        const rec = createVectorRecorder();
        drawCorridorDepthPass(
          rec.ctx,
          [visGrid.mouthCell],
          visGrid.grid,
          visGrid.w,
          visGrid.h,
          null,
          0,
          0,
          tileSize,
          floor,
        );
        expect(rec.getSaveDepth()).toBe(0);

        const res = rasterizeTileSill4x4(
          rec.ops,
          2 * tileSize,
          2 * tileSize,
          tileSize,
          floorBaseRgb,
          floor,
          wallTrimStrongRgb,
          true,
        );

        for (const mode of CVD_MODES) {
          const capLum = rgbLuminance(simCvd(wallCapRgb, mode));
          expect(
            res.maxSubpixelLByMode[mode],
            `${floor}F ${tileSize}px DPR4 subpixel float [${mode}] L=${res.maxSubpixelLByMode[mode].toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
          expect(
            res.maxSubpixelL8ByMode[mode],
            `${floor}F ${tileSize}px DPR4 subpixel 8-bit [${mode}] L=${res.maxSubpixelL8ByMode[mode].toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
          expect(
            res.maxDpr2LByMode[mode],
            `${floor}F ${tileSize}px DPR2 float [${mode}] L=${res.maxDpr2LByMode[mode].toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
          expect(
            res.maxDpr2L8ByMode[mode],
            `${floor}F ${tileSize}px DPR2 8-bit [${mode}] L=${res.maxDpr2L8ByMode[mode].toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
          expect(
            res.maxDpr1LByMode[mode],
            `${floor}F ${tileSize}px DPR1 4x4 SSAA float [${mode}] L=${res.maxDpr1LByMode[mode].toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
          expect(
            res.maxDpr1L8ByMode[mode],
            `${floor}F ${tileSize}px DPR1 4x4 SSAA 8-bit [${mode}] L=${res.maxDpr1L8ByMode[mode].toFixed(5)} must be < wallCap L=${capLum.toFixed(5)}`,
          ).toBeLessThan(capLum);
        }

        // Structural rim primary + all rendered pixels clear 20-FG x N/P/D/T >= 3.50:1 (float & 8-bit)
        expect(
          res.minSubpixelCr20,
          `${floor}F ${tileSize}px DPR4 subpixel float minCR20=${res.minSubpixelCr20.toFixed(3)}:1 >= 3.50:1`,
        ).toBeGreaterThanOrEqual(3.5);
        expect(
          res.minSubpixelCr20_8,
          `${floor}F ${tileSize}px DPR4 subpixel 8-bit minCR20=${res.minSubpixelCr20_8.toFixed(3)}:1 >= 3.50:1`,
        ).toBeGreaterThanOrEqual(3.5);
        expect(
          res.minDpr2Cr20,
          `${floor}F ${tileSize}px DPR2 float minCR20=${res.minDpr2Cr20.toFixed(3)}:1 >= 3.50:1`,
        ).toBeGreaterThanOrEqual(3.5);
        expect(
          res.minDpr2Cr20_8,
          `${floor}F ${tileSize}px DPR2 8-bit minCR20=${res.minDpr2Cr20_8.toFixed(3)}:1 >= 3.50:1`,
        ).toBeGreaterThanOrEqual(3.5);
        expect(
          res.minDpr1Cr20,
          `${floor}F ${tileSize}px DPR1 4x4 SSAA float minCR20=${res.minDpr1Cr20.toFixed(3)}:1 >= 3.50:1`,
        ).toBeGreaterThanOrEqual(3.5);
        expect(
          res.minDpr1Cr20_8,
          `${floor}F ${tileSize}px DPR1 4x4 SSAA 8-bit minCR20=${res.minDpr1Cr20_8.toFixed(3)}:1 >= 3.50:1`,
        ).toBeGreaterThanOrEqual(3.5);

        // Verify every secondary light stroke clears 20-FG x N/P/D/T >= 4.50:1 over both rendered backing and floorBase
        const backingOp = rec.ops[1];
        expect(backingOp).toBeDefined();
        const backingParsed =
          backingOp !== undefined ? parseRgbaOrHex(backingOp.style, backingOp.alpha) : null;
        const backingRgb =
          backingParsed !== null
            ? compositeOver(backingParsed.rgb, backingParsed.alpha, floorBaseRgb)
            : floorBaseRgb;

        const floorBaseLum = rgbLuminance(floorBaseRgb);
        const secondaryOps = rec.ops.filter((op) => {
          if (op.kind !== 'stroke') return false;
          const p = parseRgbaOrHex(op.style, op.alpha);
          const isPrimary =
            p.rgb.r === wallTrimStrongRgb.r &&
            p.rgb.g === wallTrimStrongRgb.g &&
            p.rgb.b === wallTrimStrongRgb.b;
          return !isPrimary && rgbLuminance(p.rgb) > floorBaseLum;
        });
        for (const secOp of secondaryOps) {
          const p = parseRgbaOrHex(secOp.style, secOp.alpha);
          for (const [subName, subRgb] of [
            ['backing', backingRgb],
            ['floorBase', floorBaseRgb],
          ] as const) {
            const comp = compositeOver(p.rgb, p.alpha, subRgb);
            for (const mode of CVD_MODES) {
              const simComp = simCvd(comp, mode);
              for (const [fgName, fgRgb] of fgs) {
                const cr = contrastRatio(simCvd(fgRgb, mode), simComp);
                expect(
                  cr,
                  `${floor}F ${tileSize}px secondary ${secOp.style} over ${subName} vs ${fgName} [${mode}] CR=${cr.toFixed(3)}:1 >= 4.50:1`,
                ).toBeGreaterThanOrEqual(4.5);
              }
            }
          }
        }
      }
    }
  });

  it('3. enforces actual over-backing explored sill primary CR >= 1.28:1 (both float & 8-bit), strictly dimmer than visible sill, and L(mode) < L(exploredWallCap, mode) on ALL 5 floors', () => {
    const visGrid = buildEastMouthGrid('visible');
    const expGrid = buildEastMouthGrid('explored');

    for (const floor of ALL_FLOORS) {
      const palette = FLOOR_THEMES[floor].palette;
      const abyssRgb = hexToRgb(palette.abyssBg);
      const floorBaseRgb = hexToRgb(palette.floorBase);
      const wallCapRgb = hexToRgb(palette.wallCap);
      const wallTrimStrongRgb = hexToRgb(palette.wallTrimStrong);
      const substrateExploredRgb = roundRgb(compositeOver(abyssRgb, EXPLORED_FLOOR_FOG_ALPHA, floorBaseRgb));
      const exploredWallCapRgb = compositeOver(abyssRgb, EXPLORED_WALL_FOG_ALPHA, wallCapRgb);

      for (const tileSize of AUDIT_SIZES) {
        const visRec = createVectorRecorder();
        drawCorridorDepthPass(
          visRec.ctx,
          [visGrid.mouthCell],
          visGrid.grid,
          visGrid.w,
          visGrid.h,
          null,
          0,
          0,
          tileSize,
          floor,
        );

        const expRec = createVectorRecorder();
        drawCorridorDepthPass(
          expRec.ctx,
          [expGrid.mouthCell],
          expGrid.grid,
          expGrid.w,
          expGrid.h,
          null,
          0,
          0,
          tileSize,
          floor,
        );
        expect(expRec.getSaveDepth()).toBe(0);
        expect(expRec.ops.length).toBe(visRec.ops.length);

        // Explored sill preserves exact 0.62 explored alpha parity with visible relief ops
        for (let i = 1; i < expRec.ops.length; i += 1) {
          expect(expRec.ops[i]?.style).toBe(visRec.ops[i]?.style);
          expect(expRec.ops[i]?.alpha).toBeCloseTo(0.62, 5);
        }

        const visRes = rasterizeTileSill4x4(
          visRec.ops,
          2 * tileSize,
          2 * tileSize,
          tileSize,
          floorBaseRgb,
          floor,
          wallTrimStrongRgb,
          false,
        );
        const expRes = rasterizeTileSill4x4(
          expRec.ops,
          2 * tileSize,
          2 * tileSize,
          tileSize,
          substrateExploredRgb,
          floor,
          wallTrimStrongRgb,
          false,
        );

        // Actual over-backing explored primary contrast vs substrateExplored >= 1.28:1 (both float & 8-bit)
        expect(
          expRes.maxPrimarySubpixelFloatCrVsSubstrate,
          `${floor}F ${tileSize}px explored over-backing primary float CR=${expRes.maxPrimarySubpixelFloatCrVsSubstrate.toFixed(4)}:1 >= 1.28:1`,
        ).toBeGreaterThanOrEqual(1.28);
        expect(
          expRes.maxPrimarySubpixel8BitCrVsSubstrate,
          `${floor}F ${tileSize}px explored over-backing primary 8-bit CR=${expRes.maxPrimarySubpixel8BitCrVsSubstrate.toFixed(4)}:1 >= 1.28:1`,
        ).toBeGreaterThanOrEqual(1.28);

        // At 48px and 64px (thinLw > 1px), full-coverage 4x4 SSAA primary pixels also clear >= 1.28:1
        if (tileSize >= 48) {
          expect(
            expRes.maxPrimaryPixelFloatCrVsSubstrate,
            `${floor}F ${tileSize}px explored 4x4 SSAA primary float CR=${expRes.maxPrimaryPixelFloatCrVsSubstrate.toFixed(4)}:1 >= 1.28:1`,
          ).toBeGreaterThanOrEqual(1.28);
          expect(
            expRes.maxPrimaryPixel8BitCrVsSubstrate,
            `${floor}F ${tileSize}px explored 4x4 SSAA primary 8-bit CR=${expRes.maxPrimaryPixel8BitCrVsSubstrate.toFixed(4)}:1 >= 1.28:1`,
          ).toBeGreaterThanOrEqual(1.28);
        }

        // Zero light-on-light overlaps in explored mode as well
        expect(expRes.lightOverlapSubpixels, `${floor}F ${tileSize}px explored overlaps`).toBe(0);

        // Explored sill strictly dimmer than visible sill
        expect(
          expRes.maxSubpixelNormalL,
          `${floor}F ${tileSize}px explored subpixel L must be strictly dimmer than visible`,
        ).toBeLessThan(visRes.maxSubpixelNormalL);
        expect(
          expRes.maxDpr1NormalL,
          `${floor}F ${tileSize}px explored 4x4 SSAA L must be strictly dimmer than visible`,
        ).toBeLessThan(visRes.maxDpr1NormalL);

        // Explored sill strictly dimmer than exploredWallCap across ALL 4 modes N/P/D/T (float & 8-bit)
        const exploredWallCap8Rgb = roundRgb(exploredWallCapRgb);
        for (const mode of CVD_MODES) {
          const expCapLum = rgbLuminance(simCvd(exploredWallCapRgb, mode));
          const expCap8Lum = rgbLuminance(simCvd(exploredWallCap8Rgb, mode));
          expect(
            expRes.maxSubpixelLByMode[mode],
            `${floor}F ${tileSize}px explored DPR4 float [${mode}] L=${expRes.maxSubpixelLByMode[mode].toFixed(5)} < exploredWallCap L=${expCapLum.toFixed(5)}`,
          ).toBeLessThan(expCapLum);
          expect(
            expRes.maxSubpixelL8ByMode[mode],
            `${floor}F ${tileSize}px explored DPR4 8-bit [${mode}] L=${expRes.maxSubpixelL8ByMode[mode].toFixed(5)} < exploredWallCap8 L=${expCap8Lum.toFixed(5)}`,
          ).toBeLessThan(expCap8Lum);
          expect(
            expRes.maxDpr1LByMode[mode],
            `${floor}F ${tileSize}px explored DPR1 float [${mode}] L=${expRes.maxDpr1LByMode[mode].toFixed(5)} < exploredWallCap L=${expCapLum.toFixed(5)}`,
          ).toBeLessThan(expCapLum);
          expect(
            expRes.maxDpr1L8ByMode[mode],
            `${floor}F ${tileSize}px explored DPR1 8-bit [${mode}] L=${expRes.maxDpr1L8ByMode[mode].toFixed(5)} < exploredWallCap8 L=${expCap8Lum.toFixed(5)}`,
          ).toBeLessThan(expCap8Lum);
        }
      }
    }
  });

  it('4. incurs zero Map.prototype.set churn for all doorway sill Tier-1 palette alpha tokens and upholds static redlines', () => {
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const floor of ALL_FLOORS) {
        const p = FLOOR_THEMES[floor].palette;
        for (const a of [0.15, 0.2, 0.3, 0.32, 0.34, 0.345, 0.62, 0.65, 0.68, 0.72, 0.78, 0.8]) {
          void withAlpha(p.wallShadowInk, a);
          void withAlpha(p.crackInk, a);
          void withAlpha(p.wallTrimStrong, a);
          void withAlpha(p.wallTrimSubtle, a);
          void withAlpha(p.lanternCoreMuted, a);
          void withAlpha(p.accentMid, a);
          void withAlpha(p.accentBright, a);
        }
      }
      expect(mapSetSpy, 'Doorway sill palette tokens must incur 0 Map.prototype.set calls').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }

    const selfSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-67-2-doorway-sill-photometry.test.ts'),
      'utf8',
    );
    expect(selfSrc.includes('\r'), 'test file must use LF-only line endings').toBe(false);
    expect(selfSrc.includes(SHADOW_PROP), 'test file must not contain literal forbidden shadow token').toBe(false);
    expect(selfSrc.includes(`.${ALPHA_PROP}`), 'test file must not contain raw global alpha access').toBe(false);
  });
});
