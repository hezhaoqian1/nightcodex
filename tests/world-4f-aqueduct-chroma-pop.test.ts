import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  drawSpecialRoomSurroundingInlay,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import { disposeTileCaches, drawDungeonTile } from '../src/render/tiles';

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

const CVD_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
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

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rec709Y(rgb: Rgb): number {
  return 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
}

function rgbToHsv(rgb: Rgb): { readonly h: number; readonly satPct: number; readonly v: number } {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const d = maxC - minC;
  let h = 0;
  if (d > 1e-9) {
    if (maxC === r) h = 60 * (((g - b) / d) % 6);
    else if (maxC === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  return { h, satPct: maxC <= 1e-9 ? 0 : (d / maxC) * 100, v: maxC };
}

function rgbToLabChroma(rgb: Rgb): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  const a = 500 * (fx - fy);
  const b = 200 * (fy - fz);
  return Math.hypot(a, b);
}

function hueArcDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function getAll20Foregrounds(wallRimColor: string): readonly (readonly [string, Rgb])[] {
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
    ['wallRimColor', hexToRgb(wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
}

interface MinFgLum4 {
  readonly n: number;
  readonly p: number;
  readonly d: number;
  readonly t: number;
}

function precomputeMinFgLum4(fgs: readonly (readonly [string, Rgb])[]): MinFgLum4 {
  let minN = Number.POSITIVE_INFINITY;
  let minP = Number.POSITIVE_INFINITY;
  let minD = Number.POSITIVE_INFINITY;
  let minT = Number.POSITIVE_INFINITY;
  for (const [, fgRgb] of fgs) {
    const lN = rgbLuminance(fgRgb);
    if (lN < minN) minN = lN;
    const lP = cvdLuminance(fgRgb, MACHADO_PROTAN);
    if (lP < minP) minP = lP;
    const lD = cvdLuminance(fgRgb, MACHADO_DEUTAN);
    if (lD < minD) minD = lD;
    const lT = cvdLuminance(fgRgb, MACHADO_TRITAN);
    if (lT < minT) minT = lT;
  }
  return { n: minN, p: minP, d: minD, t: minT };
}

function evalSurf4Fast(
  r: number,
  g: number,
  b: number,
  minFg: MinFgLum4,
): { readonly lN: number; readonly maxL: number; readonly minCr: number; readonly mode: string } {
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const lN = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  const lP =
    0.2126 * Math.max(0, Math.min(1, MACHADO_PROTAN[0][0] * lr + MACHADO_PROTAN[0][1] * lg + MACHADO_PROTAN[0][2] * lb)) +
    0.7152 * Math.max(0, Math.min(1, MACHADO_PROTAN[1][0] * lr + MACHADO_PROTAN[1][1] * lg + MACHADO_PROTAN[1][2] * lb)) +
    0.0722 * Math.max(0, Math.min(1, MACHADO_PROTAN[2][0] * lr + MACHADO_PROTAN[2][1] * lg + MACHADO_PROTAN[2][2] * lb));
  const lD =
    0.2126 * Math.max(0, Math.min(1, MACHADO_DEUTAN[0][0] * lr + MACHADO_DEUTAN[0][1] * lg + MACHADO_DEUTAN[0][2] * lb)) +
    0.7152 * Math.max(0, Math.min(1, MACHADO_DEUTAN[1][0] * lr + MACHADO_DEUTAN[1][1] * lg + MACHADO_DEUTAN[1][2] * lb)) +
    0.0722 * Math.max(0, Math.min(1, MACHADO_DEUTAN[2][0] * lr + MACHADO_DEUTAN[2][1] * lg + MACHADO_DEUTAN[2][2] * lb));
  const lT =
    0.2126 * Math.max(0, Math.min(1, MACHADO_TRITAN[0][0] * lr + MACHADO_TRITAN[0][1] * lg + MACHADO_TRITAN[0][2] * lb)) +
    0.7152 * Math.max(0, Math.min(1, MACHADO_TRITAN[1][0] * lr + MACHADO_TRITAN[1][1] * lg + MACHADO_TRITAN[1][2] * lb)) +
    0.0722 * Math.max(0, Math.min(1, MACHADO_TRITAN[2][0] * lr + MACHADO_TRITAN[2][1] * lg + MACHADO_TRITAN[2][2] * lb));

  let maxL = lN;
  let mode = 'Normal';
  if (lP > maxL) {
    maxL = lP;
    mode = 'Protanopia';
  }
  if (lD > maxL) {
    maxL = lD;
    mode = 'Deuteranopia';
  }
  if (lT > maxL) {
    maxL = lT;
    mode = 'Tritanopia';
  }

  const minCr = Math.min(
    (minFg.n + 0.05) / (lN + 0.05),
    (minFg.p + 0.05) / (lP + 0.05),
    (minFg.d + 0.05) / (lD + 0.05),
    (minFg.t + 0.05) / (lT + 0.05),
  );
  return { lN, maxL, minCr, mode };
}

const PARSE_COLOR_CACHE = new Map<string, Rgba | null>();

function parseColor(style: string): Rgba | null {
  const cached = PARSE_COLOR_CACHE.get(style);
  if (cached !== undefined) return cached;
  const trimmed = style.trim();
  let parsed: Rgba | null = null;
  if (/^#[0-9A-Fa-f]{6}$/.test(trimmed)) {
    const c = hexToRgb(trimmed);
    parsed = { r: c.r, g: c.g, b: c.b, a: 1 };
  } else {
    const m = /^rgba\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)$/.exec(trimmed);
    if (m !== null) {
      parsed = { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
    }
  }
  PARSE_COLOR_CACHE.set(style, parsed);
  return parsed;
}

interface RecordedSeg {
  readonly mode: 'stroke' | 'fill';
  readonly style: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedRect {
  readonly mode: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedArc {
  readonly mode: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

interface Box2D {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function segPaintedBox(seg: RecordedSeg): Box2D {
  const hw = seg.mode === 'stroke' ? seg.lineWidth * 0.5 : 0;
  const dx = seg.x1 - seg.x0;
  const dy = seg.y1 - seg.y0;
  const isHoriz = Math.abs(dy) < 1e-6;
  const isVert = Math.abs(dx) < 1e-6;
  if (seg.lineCap === 'butt' && isHoriz) {
    return {
      minX: Math.min(seg.x0, seg.x1),
      maxX: Math.max(seg.x0, seg.x1),
      minY: seg.y0 - hw,
      maxY: seg.y0 + hw,
    };
  }
  if (seg.lineCap === 'butt' && isVert) {
    return {
      minX: seg.x0 - hw,
      maxX: seg.x0 + hw,
      minY: Math.min(seg.y0, seg.y1),
      maxY: Math.max(seg.y0, seg.y1),
    };
  }
  return {
    minX: Math.min(seg.x0, seg.x1) - hw,
    maxX: Math.max(seg.x0, seg.x1) + hw,
    minY: Math.min(seg.y0, seg.y1) - hw,
    maxY: Math.max(seg.y0, seg.y1) + hw,
  };
}

function boxesOverlap(a: Box2D, b: Box2D, eps = 1e-4): boolean {
  return a.minX < b.maxX - eps && a.maxX > b.minX + eps && a.minY < b.maxY - eps && a.maxY > b.minY + eps;
}

function createVectorRecorder(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly rects: RecordedRect[];
  readonly arcs: RecordedArc[];
  readonly styles: string[];
  readonly ops: string[];
  readonly getSaveDepth: () => number;
} {
  const segs: RecordedSeg[] = [];
  const rects: RecordedRect[] = [];
  const arcs: RecordedArc[] = [];
  const styles: string[] = [];
  const ops: string[] = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let saveDepth = 0;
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
  let pendingArcs: Array<{ cx: number; cy: number; rx: number; ry: number }> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const mapPt = (x: number, y: number): readonly [number, number] => [x * sx + tx, y * sy + ty];

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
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
    save() {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
    },
    restore() {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        ({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy } = top);
      }
    },
    translate(x: number, y: number) {
      tx += x * sx;
      ty += y * sy;
    },
    scale(x: number, y: number) {
      sx *= x;
      sy *= y;
    },
    beginPath() {
      pendingSegs = [];
      pendingArcs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number) {
      const p = mapPt(x, y);
      subStart = p;
      curPt = p;
    },
    lineTo(x: number, y: number) {
      const p = mapPt(x, y);
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], p[0], p[1]]);
      } else {
        subStart = p;
      }
      curPt = p;
    },
    closePath() {
      if (curPt !== null && subStart !== null) {
        pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
    },
    arc(cx: number, cy: number, r: number) {
      const [mcx, mcy] = mapPt(cx, cy);
      pendingArcs.push({ cx: mcx, cy: mcy, rx: Math.abs(r * sx), ry: Math.abs(r * sy) });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const [x0, y0] = mapPt(x, y);
      const [x1, y1] = mapPt(x + w, y + h);
      styles.push(fillStyle);
      ops.push(`fillRect:${fillStyle}:${x0.toFixed(3)},${y0.toFixed(3)},${(x1 - x0).toFixed(3)},${(y1 - y0).toFixed(3)}`);
      rects.push({
        mode: 'fill',
        style: fillStyle,
        lineWidth: 0,
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        w: Math.abs(x1 - x0),
        h: Math.abs(y1 - y0),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      const [x0, y0] = mapPt(x, y);
      const [x1, y1] = mapPt(x + w, y + h);
      const lw = lineWidth * Math.min(Math.abs(sx), Math.abs(sy));
      styles.push(strokeStyle);
      ops.push(`strokeRect:${strokeStyle}:${x0.toFixed(3)},${y0.toFixed(3)},${(x1 - x0).toFixed(3)},${(y1 - y0).toFixed(3)}:${lw.toFixed(3)}`);
      rects.push({
        mode: 'stroke',
        style: strokeStyle,
        lineWidth: lw,
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        w: Math.abs(x1 - x0),
        h: Math.abs(y1 - y0),
      });
    },
    fill() {
      styles.push(fillStyle);
      const segDesc = pendingSegs.map((s) => `${s[0].toFixed(3)},${s[1].toFixed(3)}-${s[2].toFixed(3)},${s[3].toFixed(3)}`).join(';');
      const arcDesc = pendingArcs.map((a) => `${a.cx.toFixed(3)},${a.cy.toFixed(3)},${a.rx.toFixed(3)},${a.ry.toFixed(3)}`).join(';');
      ops.push(`fill:${fillStyle}:${segDesc}|${arcDesc}`);
      for (const s of pendingSegs) {
        segs.push({
          mode: 'fill',
          style: fillStyle,
          lineWidth: 0,
          lineCap,
          lineJoin,
          x0: s[0],
          y0: s[1],
          x1: s[2],
          y1: s[3],
        });
      }
      for (const a of pendingArcs) {
        arcs.push({ mode: 'fill', style: fillStyle, lineWidth: 0, cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry });
      }
    },
    stroke() {
      const lw = lineWidth * Math.min(Math.abs(sx), Math.abs(sy));
      styles.push(strokeStyle);
      const segDesc = pendingSegs.map((s) => `${s[0].toFixed(3)},${s[1].toFixed(3)}-${s[2].toFixed(3)},${s[3].toFixed(3)}`).join(';');
      const arcDesc = pendingArcs.map((a) => `${a.cx.toFixed(3)},${a.cy.toFixed(3)},${a.rx.toFixed(3)},${a.ry.toFixed(3)}`).join(';');
      ops.push(`stroke:${strokeStyle}:${lw.toFixed(3)}:${lineCap}:${lineJoin}:${segDesc}|${arcDesc}`);
      for (const s of pendingSegs) {
        segs.push({
          mode: 'stroke',
          style: strokeStyle,
          lineWidth: lw,
          lineCap,
          lineJoin,
          x0: s[0],
          y0: s[1],
          x1: s[2],
          y1: s[3],
        });
      }
      for (const a of pendingArcs) {
        arcs.push({ mode: 'stroke', style: strokeStyle, lineWidth: lw, cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry });
      }
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, segs, rects, arcs, styles, ops, getSaveDepth: () => saveDepth };
}

function assertRecorderInBox(
  rec: ReturnType<typeof createVectorRecorder>,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  label: string,
  eps = 0.05,
): void {
  for (const r of rec.rects) {
    const hw = r.mode === 'stroke' ? r.lineWidth * 0.5 : 0;
    expect(r.x - hw, `${label} rect minX (${r.style})`).toBeGreaterThanOrEqual(minX - eps);
    expect(r.y - hw, `${label} rect minY (${r.style})`).toBeGreaterThanOrEqual(minY - eps);
    expect(r.x + r.w + hw, `${label} rect maxX (${r.style})`).toBeLessThanOrEqual(maxX + eps);
    expect(r.y + r.h + hw, `${label} rect maxY (${r.style})`).toBeLessThanOrEqual(maxY + eps);
  }
  for (const s of rec.segs) {
    const b = segPaintedBox(s);
    expect(b.minX, `${label} seg minX (${s.style})`).toBeGreaterThanOrEqual(minX - eps);
    expect(b.minY, `${label} seg minY (${s.style})`).toBeGreaterThanOrEqual(minY - eps);
    expect(b.maxX, `${label} seg maxX (${s.style})`).toBeLessThanOrEqual(maxX + eps);
    expect(b.maxY, `${label} seg maxY (${s.style})`).toBeLessThanOrEqual(maxY + eps);
  }
  for (const a of rec.arcs) {
    const hw = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
    expect(a.cx - a.rx - hw, `${label} arc minX (${a.style})`).toBeGreaterThanOrEqual(minX - eps);
    expect(a.cy - a.ry - hw, `${label} arc minY (${a.style})`).toBeGreaterThanOrEqual(minY - eps);
    expect(a.cx + a.rx + hw, `${label} arc maxX (${a.style})`).toBeLessThanOrEqual(maxX + eps);
    expect(a.cy + a.ry + hw, `${label} arc maxY (${a.style})`).toBeLessThanOrEqual(maxY + eps);
  }
}

interface PendingSubpath {
  readonly segs: Array<readonly [number, number, number, number]>;
  closed: boolean;
}

interface JoinConvexPoly {
  readonly pts: readonly (readonly [number, number])[];
  readonly sgn: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function createExactSsaaRasterCtx(
  width: number,
  height: number,
  dpr = 4,
): {
  readonly ctx: CanvasRenderingContext2D;
  readonly buf: Float64Array;
  readonly subW: number;
  readonly subH: number;
} {
  const subW = width * dpr;
  const subH = height * dpr;
  const buf = new Float64Array(subW * subH * 3);
  const hitMask = new Uint32Array(subW * subH);
  let strokeStamp = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = dpr;
  let sy = dpr;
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
  let pendingSubpaths: PendingSubpath[] = [];
  let curSubpath: PendingSubpath | null = null;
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

  const mapPt = (x: number, y: number): readonly [number, number] => [x * sx + tx, y * sy + ty];

  const pointInConvexPoly = (poly: JoinConvexPoly, px: number, py: number): boolean => {
    const pts = poly.pts;
    const n = pts.length;
    for (let i = 0; i < n; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (a === undefined || b === undefined) continue;
      const cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
      if (poly.sgn * cross < -1e-7) return false;
    }
    return true;
  };

  const buildJoinShapes = (subpaths: readonly PendingSubpath[], hw: number): readonly JoinConvexPoly[] => {
    const polys: JoinConvexPoly[] = [];
    const addJoin = (
      s1: readonly [number, number, number, number],
      s2: readonly [number, number, number, number],
    ): void => {
      const dx1 = s1[2] - s1[0];
      const dy1 = s1[3] - s1[1];
      const l1 = Math.hypot(dx1, dy1);
      const dx2 = s2[2] - s2[0];
      const dy2 = s2[3] - s2[1];
      const l2 = Math.hypot(dx2, dy2);
      if (l1 <= 1e-9 || l2 <= 1e-9) return;
      if (Math.hypot(s1[2] - s2[0], s1[3] - s2[1]) > 1e-5) return;
      const u1x = dx1 / l1;
      const u1y = dy1 / l1;
      const u2x = dx2 / l2;
      const u2y = dy2 / l2;
      const cross = u1x * u2y - u1y * u2x;
      if (Math.abs(cross) < 1e-6) return;
      const dot = u1x * u2x + u1y * u2y;
      const sgn = cross > 0 ? 1 : -1;
      const absCross = Math.abs(cross);
      const o1x = sgn * u1y;
      const o1y = -sgn * u1x;
      const o2x = sgn * u2y;
      const o2y = -sgn * u2x;
      const px1 = s1[2];
      const py1 = s1[3];
      const q1x = px1 + hw * o1x;
      const q1y = py1 + hw * o1y;
      const q2x = px1 + hw * o2x;
      const q2y = py1 + hw * o2y;
      const t = (hw * (1 - dot)) / absCross;
      const miterLenSq = hw * hw + t * t;
      if (lineJoin === 'miter' && miterLenSq <= 100 * hw * hw) {
        const mx = q1x + t * u1x;
        const my = q1y + t * u1y;
        polys.push({
          pts: [
            [px1, py1],
            [q1x, q1y],
            [mx, my],
            [q2x, q2y],
          ],
          sgn,
          minX: Math.min(px1, q1x, mx, q2x),
          maxX: Math.max(px1, q1x, mx, q2x),
          minY: Math.min(py1, q1y, my, q2y),
          maxY: Math.max(py1, q1y, my, q2y),
        });
      } else {
        polys.push({
          pts: [
            [px1, py1],
            [q1x, q1y],
            [q2x, q2y],
          ],
          sgn,
          minX: Math.min(px1, q1x, q2x),
          maxX: Math.max(px1, q1x, q2x),
          minY: Math.min(py1, q1y, q2y),
          maxY: Math.max(py1, q1y, q2y),
        });
      }
    };
    for (const sub of subpaths) {
      for (let i = 1; i < sub.segs.length; i += 1) {
        const prev = sub.segs[i - 1];
        const curr = sub.segs[i];
        if (prev !== undefined && curr !== undefined) addJoin(prev, curr);
      }
      if (sub.closed && sub.segs.length >= 2) {
        const last = sub.segs[sub.segs.length - 1];
        const first = sub.segs[0];
        if (last !== undefined && first !== undefined) addJoin(last, first);
      }
    }
    return polys;
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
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
    save() {
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
    },
    restore() {
      const top = stack.pop();
      if (top !== undefined) {
        ({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy } = top);
      }
    },
    translate(x: number, y: number) {
      tx += x * sx;
      ty += y * sy;
    },
    scale(x: number, y: number) {
      sx *= x;
      sy *= y;
    },
    beginPath() {
      pendingSubpaths = [];
      curSubpath = null;
      pendingArcs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number) {
      const p = mapPt(x, y);
      subStart = p;
      curPt = p;
      curSubpath = { segs: [], closed: false };
      pendingSubpaths.push(curSubpath);
    },
    lineTo(x: number, y: number) {
      const p = mapPt(x, y);
      if (curPt !== null && curSubpath !== null) {
        curSubpath.segs.push([curPt[0], curPt[1], p[0], p[1]]);
      } else {
        subStart = p;
        curSubpath = { segs: [], closed: false };
        pendingSubpaths.push(curSubpath);
      }
      curPt = p;
    },
    closePath() {
      if (curPt !== null && subStart !== null && curSubpath !== null) {
        curSubpath.segs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        curSubpath.closed = true;
      }
      curPt = subStart;
    },
    arc(cx: number, cy: number, r: number, start: number, end: number, ccw = false) {
      const [mcx, mcy] = mapPt(cx, cy);
      pendingArcs.push({ cx: mcx, cy: mcy, rx: Math.abs(r * sx), ry: Math.abs(r * sy), start, end, ccw });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const solid = parseColor(fillStyle);
      if (solid === null || solid.a <= 1e-9) return;
      const [x0, y0] = mapPt(x, y);
      const [x1, y1] = mapPt(x + w, y + h);
      const lx0 = Math.min(x0, x1);
      const lx1 = Math.max(x0, x1);
      const ly0 = Math.min(y0, y1);
      const ly1 = Math.max(y0, y1);
      const minX = Math.max(0, Math.floor(lx0));
      const maxX = Math.min(subW - 1, Math.ceil(lx1));
      const minY = Math.max(0, Math.floor(ly0));
      const maxY = Math.min(subH - 1, Math.ceil(ly1));
      const a = solid.a;
      const inv = 1 - a;
      const sr = solid.r * a;
      const sg = solid.g * a;
      const sb = solid.b * a;
      for (let py = minY; py <= maxY; py += 1) {
        const cy = py + 0.5;
        if (cy < ly0 || cy > ly1) continue;
        const rowOff = py * subW;
        for (let px = minX; px <= maxX; px += 1) {
          const cx = px + 0.5;
          if (cx < lx0 || cx > lx1) continue;
          const idx = (rowOff + px) * 3;
          buf[idx] = sr + (buf[idx] ?? 0) * inv;
          buf[idx + 1] = sg + (buf[idx + 1] ?? 0) * inv;
          buf[idx + 2] = sb + (buf[idx + 2] ?? 0) * inv;
        }
      }
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      ctx.stroke();
    },
    fill() {
      const solid = parseColor(fillStyle);
      if (solid === null || solid.a <= 1e-9) return;
      strokeStamp += 1;
      const stamp = strokeStamp;
      const a = solid.a;
      const inv = 1 - a;
      const sr = solid.r * a;
      const sg = solid.g * a;
      const sb = solid.b * a;
      for (const arc of pendingArcs) {
        if (arc.rx <= 1e-9 || arc.ry <= 1e-9) continue;
        const minX = Math.max(0, Math.floor(arc.cx - arc.rx));
        const maxX = Math.min(subW - 1, Math.ceil(arc.cx + arc.rx));
        const minY = Math.max(0, Math.floor(arc.cy - arc.ry));
        const maxY = Math.min(subH - 1, Math.ceil(arc.cy + arc.ry));
        for (let py = minY; py <= maxY; py += 1) {
          const dy = (py + 0.5 - arc.cy) / arc.ry;
          const dy2 = dy * dy;
          if (dy2 > 1) continue;
          const rowOff = py * subW;
          for (let px = minX; px <= maxX; px += 1) {
            const dx = (px + 0.5 - arc.cx) / arc.rx;
            if (dx * dx + dy2 <= 1) {
              const p = rowOff + px;
              if (hitMask[p] === stamp) continue;
              hitMask[p] = stamp;
              const idx = p * 3;
              buf[idx] = sr + (buf[idx] ?? 0) * inv;
              buf[idx + 1] = sg + (buf[idx + 1] ?? 0) * inv;
              buf[idx + 2] = sb + (buf[idx + 2] ?? 0) * inv;
            }
          }
        }
      }
    },
    stroke() {
      const solid = parseColor(strokeStyle);
      if (solid === null || solid.a <= 1e-9) return;
      strokeStamp += 1;
      const stamp = strokeStamp;
      const a = solid.a;
      const inv = 1 - a;
      const sr = solid.r * a;
      const sg = solid.g * a;
      const sb = solid.b * a;
      const hw = lineWidth * Math.min(Math.abs(sx), Math.abs(sy)) * 0.5;
      const isButt = lineCap === 'butt';
      const stampPx = (px: number, py: number): void => {
        const p = py * subW + px;
        if (hitMask[p] === stamp) return;
        hitMask[p] = stamp;
        const idx = p * 3;
        buf[idx] = sr + (buf[idx] ?? 0) * inv;
        buf[idx + 1] = sg + (buf[idx + 1] ?? 0) * inv;
        buf[idx + 2] = sb + (buf[idx + 2] ?? 0) * inv;
      };

      for (const sub of pendingSubpaths) {
        for (const [x0, y0, x1, y1] of sub.segs) {
          const dx = x1 - x0;
          const dy = y1 - y0;
          const len = Math.hypot(dx, dy);
          if (len <= 1e-9) continue;
          const ux = dx / len;
          const uy = dy / len;
          const minX = Math.max(0, Math.floor(Math.min(x0, x1) - hw - 1));
          const maxX = Math.min(subW - 1, Math.ceil(Math.max(x0, x1) + hw + 1));
          const minY = Math.max(0, Math.floor(Math.min(y0, y1) - hw - 1));
          const maxY = Math.min(subH - 1, Math.ceil(Math.max(y0, y1) + hw + 1));
          for (let py = minY; py <= maxY; py += 1) {
            const cy = py + 0.5;
            for (let px = minX; px <= maxX; px += 1) {
              const vx = px + 0.5 - x0;
              const vy = cy - y0;
              const proj = vx * ux + vy * uy;
              const perp = Math.abs(-vx * uy + vy * ux);
              if (isButt) {
                if (proj >= -1e-9 && proj <= len + 1e-9 && perp <= hw + 1e-9) {
                  stampPx(px, py);
                }
              } else if (lineCap === 'square') {
                if (proj >= -hw - 1e-9 && proj <= len + hw + 1e-9 && perp <= hw + 1e-9) {
                  stampPx(px, py);
                }
              } else {
                const t = Math.max(0, Math.min(len, proj));
                if (Math.hypot(vx - t * ux, vy - t * uy) <= hw + 1e-9) {
                  stampPx(px, py);
                }
              }
            }
          }
        }
      }

      const joins = buildJoinShapes(pendingSubpaths, hw);
      for (const poly of joins) {
        const minX = Math.max(0, Math.floor(poly.minX));
        const maxX = Math.min(subW - 1, Math.ceil(poly.maxX));
        const minY = Math.max(0, Math.floor(poly.minY));
        const maxY = Math.min(subH - 1, Math.ceil(poly.maxY));
        for (let py = minY; py <= maxY; py += 1) {
          const cy = py + 0.5;
          for (let px = minX; px <= maxX; px += 1) {
            if (pointInConvexPoly(poly, px + 0.5, cy)) {
              stampPx(px, py);
            }
          }
        }
      }

      const twoPi = Math.PI * 2;
      for (const arc of pendingArcs) {
        const r = (arc.rx + arc.ry) * 0.5;
        if (r <= 1e-9) continue;
        let sweep = arc.ccw ? arc.start - arc.end : arc.end - arc.start;
        if (sweep < 0) sweep = ((sweep % twoPi) + twoPi) % twoPi;
        const fullCircle = sweep >= twoPi - 1e-9;
        const minX = Math.max(0, Math.floor(arc.cx - r - hw - 1));
        const maxX = Math.min(subW - 1, Math.ceil(arc.cx + r + hw + 1));
        const minY = Math.max(0, Math.floor(arc.cy - r - hw - 1));
        const maxY = Math.min(subH - 1, Math.ceil(arc.cy + r + hw + 1));
        for (let py = minY; py <= maxY; py += 1) {
          const dy = py + 0.5 - arc.cy;
          for (let px = minX; px <= maxX; px += 1) {
            const dx = px + 0.5 - arc.cx;
            const dist = Math.hypot(dx, dy);
            if (Math.abs(dist - r) <= hw + 1e-9) {
              if (fullCircle) {
                stampPx(px, py);
              } else {
                const ang = Math.atan2(dy, dx);
                const rel = arc.ccw
                  ? (((arc.start - ang) % twoPi) + twoPi) % twoPi
                  : (((ang - arc.start) % twoPi) + twoPi) % twoPi;
                if (rel <= sweep + 1e-9) {
                  stampPx(px, py);
                }
              }
            }
          }
        }
      }
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, buf, subW, subH };
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

describe('[Commit 223B] 4F Aqueduct Dry-Floor Chromatic & Architectural Breakout', () => {
  it('1. locks upgraded AQUEDUCT_ARCHITECTURE_PIGMENTS, 2F hue separation, bare 20-FG >= 5.0:1, and wallBrass vs wallRim CVD CR >= 4.0:1', () => {
    expect(Object.isFrozen(AQUEDUCT_ARCHITECTURE_PIGMENTS)).toBe(true);
    expect(AQUEDUCT_ARCHITECTURE_PIGMENTS).toEqual({
      causewayStone: '#00201F',
      sluiceBrass: '#321800',
      sumpSlate: '#040B1B',
      wallBrass: '#693B00',
    });

    const p4 = FLOOR_THEMES[4].palette;
    const fgs20 = getAll20Foregrounds(p4.wallRimColor);
    const minFg = precomputeMinFgLum4(fgs20);
    const wallCapL = relativeLuminance(p4.wallCap);

    // Chromatic signatures & 2F separation
    const causewayRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone);
    const brassRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass);
    const sumpRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate);
    const wallBrassRgb = hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.wallBrass);
    const steleJadeRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet);

    const causewayHsv = rgbToHsv(causewayRgb);
    const brassHsv = rgbToHsv(brassRgb);
    const sumpHsv = rgbToHsv(sumpRgb);
    const wallBrassHsv = rgbToHsv(wallBrassRgb);
    const steleJadeHsv = rgbToHsv(steleJadeRgb);

    expect(causewayHsv.h).toBeGreaterThanOrEqual(175);
    expect(causewayHsv.h).toBeLessThanOrEqual(182);
    expect(causewayHsv.satPct).toBeGreaterThanOrEqual(95);
    expect(Math.max(causewayRgb.r, causewayRgb.g, causewayRgb.b) - Math.min(causewayRgb.r, causewayRgb.g, causewayRgb.b)).toBeGreaterThanOrEqual(30);
    expect(rgbToLabChroma(causewayRgb)).toBeGreaterThanOrEqual(11.5);
    expect(hueArcDeg(causewayHsv.h, steleJadeHsv.h), '4F causewayStone stays >= 18 deg from 2F steleJadeFillet').toBeGreaterThanOrEqual(18);

    expect(brassHsv.h).toBeGreaterThanOrEqual(25);
    expect(brassHsv.h).toBeLessThanOrEqual(35);
    expect(brassHsv.satPct).toBeGreaterThanOrEqual(95);
    expect(Math.max(brassRgb.r, brassRgb.g, brassRgb.b) - Math.min(brassRgb.r, brassRgb.g, brassRgb.b)).toBeGreaterThanOrEqual(48);
    expect(rgbToLabChroma(brassRgb)).toBeGreaterThanOrEqual(20);

    expect(sumpHsv.h).toBeGreaterThanOrEqual(215);
    expect(sumpHsv.h).toBeLessThanOrEqual(230);
    expect(sumpHsv.satPct).toBeGreaterThanOrEqual(80);
    expect(Math.max(sumpRgb.r, sumpRgb.g, sumpRgb.b) - Math.min(sumpRgb.r, sumpRgb.g, sumpRgb.b)).toBeGreaterThanOrEqual(20);
    expect(rgbToLabChroma(sumpRgb)).toBeGreaterThanOrEqual(9.5);

    const abyssRgb = hexToRgb(p4.abyssBg);
    expect(sumpRgb.r).toBeGreaterThan(abyssRgb.r);
    expect(sumpRgb.g).toBeGreaterThan(abyssRgb.g);
    expect(sumpRgb.b).toBeGreaterThan(abyssRgb.b);

    for (const [name, rgb] of [
      ['causewayStone', causewayRgb],
      ['sluiceBrass', brassRgb],
      ['sumpSlate', sumpRgb],
    ] as const) {
      const ev = evalSurf4Fast(rgb.r, rgb.g, rgb.b, minFg);
      expect(ev.maxL, `4F ${name} bare maxL4=${ev.maxL.toFixed(5)} <= 0.0165`).toBeLessThanOrEqual(0.0165);
      expect(ev.maxL, `4F ${name} bare maxL4 < wallCap`).toBeLessThan(wallCapL);
      expect(ev.minCr, `4F ${name} bare 20-FG minCR=${ev.minCr.toFixed(3)} >= 5.0`).toBeGreaterThanOrEqual(5.0);
    }

    // wallBrass vs wallRimColor >= 4.0 AND wallBrass > wallCap across ALL 4 vision modes (Normal + Machado P/D/T)
    const wallCapRgb = hexToRgb(p4.wallCap);
    expect(wallBrassHsv.h).toBeGreaterThanOrEqual(28);
    expect(wallBrassHsv.h).toBeLessThanOrEqual(36);
    expect(wallBrassHsv.satPct).toBeGreaterThanOrEqual(95);
    expect(rgbLuminance(wallBrassRgb), '4F wallBrass L > wallCap L [Normal]').toBeGreaterThan(wallCapL);
    const wallRimRgb = hexToRgb(p4.wallRimColor);
    const crWallN = lumContrast(rgbLuminance(wallRimRgb), rgbLuminance(wallBrassRgb));
    expect(crWallN, `wallBrass vs wallRim [Normal] CR=${crWallN.toFixed(3)} >= 4.0`).toBeGreaterThanOrEqual(4.0);
    for (const [modeName, mat] of CVD_MODES) {
      const wbLumC = cvdLuminance(wallBrassRgb, mat);
      const wcLumC = cvdLuminance(wallCapRgb, mat);
      expect(wbLumC, `4F wallBrass L > wallCap L [${modeName}]`).toBeGreaterThan(wcLumC);
      const crWallC = lumContrast(cvdLuminance(wallRimRgb, mat), wbLumC);
      expect(crWallC, `wallBrass vs wallRim [${modeName}] CR=${crWallC.toFixed(3)} >= 4.0`).toBeGreaterThanOrEqual(4.0);
    }
  });

  it('2. upgrades drawAqueductRoomBayBase (0.112 curbs, 0.056 tie-rail + new 0.056 vertical cross-brace, causewayStone sunken ribs) and preserves valve basin patina', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const causeway = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
    const brass = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
    const sump = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
    const valvePatina = withAlpha(p4.accentDark, 0.22);

    let sawValvePatina = false;
    for (const [baseX, baseY] of [
      [0, 0],
      [-8, -8],
    ] as const) {
      for (let dy = 0; dy < 8; dy += 1) {
        for (let dx = 0; dx < 8; dx += 1) {
          const gx = baseX + dx;
          const gy = baseY + dy;
          const qx = ((gx % 2) + 2) % 2;
          const qy = ((gy % 2) + 2) % 2;
          const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
          const sz = 48;

          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme4, gx, gy, 0, 0, sz, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          assertRecorderInBox(rec, 0, 0, sz, sz, `4F bay (${gx},${gy})`);

          if (rec.styles.includes(valvePatina)) sawValvePatina = true;

          const causewaySegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === causeway);
          const brassSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === brass);
          const sumpSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === sump);
          const washRibSegs = rec.segs.filter((s) => s.mode === 'stroke' && s.style === p4.floorWash);

          if (blockBias === 0) {
            expect(causewaySegs.length).toBe(1);
            expect(brassSegs.length).toBe(4);
            const curbSegs = brassSegs.filter((s) => Math.abs(s.lineWidth - sz * 0.112) < 1e-4);
            const railBraceSegs = brassSegs.filter((s) => Math.abs(s.lineWidth - sz * 0.056) < 1e-4);
            expect(curbSegs.length).toBe(2);
            expect(railBraceSegs.length).toBe(2);

            const horizCurb = curbSegs.find((s) => Math.abs(s.y0 - s.y1) < 1e-4);
            const vertCurb = curbSegs.find((s) => Math.abs(s.x0 - s.x1) < 1e-4);
            const tieRail = railBraceSegs.find((s) => Math.abs(s.y0 - s.y1) < 1e-4);
            const crossBrace = railBraceSegs.find((s) => Math.abs(s.x0 - s.x1) < 1e-4);
            expect(horizCurb).toBeDefined();
            expect(vertCurb).toBeDefined();
            expect(tieRail).toBeDefined();
            expect(crossBrace).toBeDefined();

            if (horizCurb !== undefined && vertCurb !== undefined) {
              expect(horizCurb.y0).toBeCloseTo(sz * (qy === 0 ? 0.092 : 0.908), 5);
              expect(vertCurb.x0).toBeCloseTo(sz * (qx === 0 ? 0.092 : 0.908), 5);
              expect(boxesOverlap(segPaintedBox(horizCurb), segPaintedBox(vertCurb))).toBe(false);
            }
            if (tieRail !== undefined && crossBrace !== undefined && horizCurb !== undefined) {
              expect(tieRail.y0).toBeCloseTo(sz * (qy === 0 ? 0.936 : 0.064), 5);
              expect(crossBrace.x0).toBeCloseTo(sz * (qx === 0 ? 0.972 : 0.028), 5);
              expect(crossBrace.y0).toBeCloseTo(sz * (qy === 0 ? 0.148 : 0.092), 5);
              expect(crossBrace.y1).toBeCloseTo(sz * (qy === 0 ? 0.908 : 0.852), 5);
              expect(boxesOverlap(segPaintedBox(crossBrace), segPaintedBox(horizCurb))).toBe(false);
              expect(boxesOverlap(segPaintedBox(crossBrace), segPaintedBox(tieRail))).toBe(false);
            }
          } else {
            expect(sumpSegs.length).toBe(1);
            expect(causewaySegs.length, `sunken (${gx},${gy}) uses causewayStone divider ribs`).toBe(2);
            expect(washRibSegs.length, `sunken (${gx},${gy}) retires floorWash divider ribs`).toBe(0);
            expect(brassSegs.length).toBe(0);
          }
        }
      }
    }
    expect(sawValvePatina, 'valve catch-basin patina accentDark@0.22 preserved').toBe(true);
  });

  it('3. achieves dry-room chromatic breakout (chroma >= 24, sat >= 82%, baySplit >= 9.0 Y, warmPct >= 12%, Floor/Corr >= 1.35x) within rgba budgets', () => {
    const theme4 = FLOOR_THEMES[4];
    const sz = 48;
    const gridN = 8;
    const roomRast = createExactSsaaRasterCtx(sz * gridN, sz * gridN, 2);
    const roomRgba = new Set<string>();
    const corrRgba = new Set<string>();

    let raisedY = 0;
    let raisedN = 0;
    let sunkenY = 0;
    let sunkenN = 0;

    for (let gy = 0; gy < gridN; gy += 1) {
      for (let gx = 0; gx < gridN; gx += 1) {
        drawThemedFloorSurface(roomRast.ctx, theme4, gx, gy, gx * sz, gy * sz, sz, 'none');
        const vec = createVectorRecorder();
        drawThemedFloorSurface(vec.ctx, theme4, gx, gy, 0, 0, sz, 'none');
        for (const s of vec.styles) {
          if (s.startsWith('rgba(')) roomRgba.add(s);
        }

        const bb = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        const subX0 = gx * sz * 2;
        const subY0 = gy * sz * 2;
        const subSpan = sz * 2;
        let tileYSum = 0;
        for (let py = subY0; py < subY0 + subSpan; py += 1) {
          const rowOff = py * roomRast.subW;
          for (let px = subX0; px < subX0 + subSpan; px += 1) {
            const idx = (rowOff + px) * 3;
            tileYSum += rec709Y({
              r: roomRast.buf[idx] ?? 0,
              g: roomRast.buf[idx + 1] ?? 0,
              b: roomRast.buf[idx + 2] ?? 0,
            });
          }
        }
        const tileMeanY = tileYSum / (subSpan * subSpan);
        if (bb === 0) {
          raisedY += tileMeanY;
          raisedN += 1;
        } else {
          sunkenY += tileMeanY;
          sunkenN += 1;
        }
      }
    }

    const totalSubPx = roomRast.subW * roomRast.subH;
    let sumDRGB = 0;
    let sumLabC = 0;
    let sumSat = 0;
    let sumY = 0;
    let warmPx = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let p = 0; p < totalSubPx; p += 1) {
      const idx = p * 3;
      const rgb: Rgb = {
        r: roomRast.buf[idx] ?? 0,
        g: roomRast.buf[idx + 1] ?? 0,
        b: roomRast.buf[idx + 2] ?? 0,
      };
      sumR += rgb.r;
      sumG += rgb.g;
      sumB += rgb.b;
      sumY += rec709Y(rgb);
      sumDRGB += Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
      sumLabC += rgbToLabChroma(rgb);
      const hsv = rgbToHsv(rgb);
      sumSat += hsv.satPct;
      if (rgb.r > rgb.b && hsv.h >= 10 && hsv.h <= 68 && hsv.satPct >= 20) {
        warmPx += 1;
      }
    }

    const meanDRGB = sumDRGB / totalSubPx;
    const meanLabC = sumLabC / totalSubPx;
    const meanSatPct = sumSat / totalSubPx;
    const roomMeanY = sumY / totalSubPx;
    const baySplit = raisedY / raisedN - sunkenY / sunkenN;
    const warmPct = (warmPx / totalSubPx) * 100;
    const lRoom = rgbLuminance({ r: sumR / totalSubPx, g: sumG / totalSubPx, b: sumB / totalSubPx });

    let hCorrY = 0;
    let vCorrY = 0;
    let corrR = 0;
    let corrG = 0;
    let corrB = 0;
    for (let i = 0; i < 16; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const gx = axis === 'horizontal' ? 6 + i : 3;
        const gy = axis === 'horizontal' ? 3 : 6 + i;
        const cr = createExactSsaaRasterCtx(sz, sz, 2);
        drawThemedFloorSurface(cr.ctx, theme4, gx, gy, 0, 0, sz, axis);
        const nPx = cr.subW * cr.subH;
        let ys = 0;
        let rs = 0;
        let gs = 0;
        let bs = 0;
        for (let p = 0; p < nPx; p += 1) {
          const idx = p * 3;
          const r = cr.buf[idx] ?? 0;
          const g = cr.buf[idx + 1] ?? 0;
          const b = cr.buf[idx + 2] ?? 0;
          rs += r;
          gs += g;
          bs += b;
          ys += rec709Y({ r, g, b });
        }
        if (axis === 'horizontal') hCorrY += ys / nPx;
        else vCorrY += ys / nPx;
        corrR += rs / nPx;
        corrG += gs / nPx;
        corrB += bs / nPx;

        const vec = createVectorRecorder();
        drawThemedFloorSurface(vec.ctx, theme4, gx, gy, 0, 0, sz, axis);
        for (const s of vec.styles) {
          if (s.startsWith('rgba(')) corrRgba.add(s);
        }
      }
    }

    const hCorrMeanY = hCorrY / 16;
    const vCorrMeanY = vCorrY / 16;
    const floorOverH = roomMeanY / hCorrMeanY;
    const floorOverV = roomMeanY / vCorrMeanY;
    const lCorr = rgbLuminance({ r: corrR / 32, g: corrG / 32, b: corrB / 32 });

    let wallR = 0;
    let wallG = 0;
    let wallB = 0;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        disposeTileCaches();
        const wr = createExactSsaaRasterCtx(sz, sz, 1);
        drawDungeonTile(
          wr.ctx,
          { floor: 4, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          sz,
          0,
        );
        let rs = 0;
        let gs = 0;
        let bs = 0;
        let cnt = 0;
        for (let py = 2; py < 30; py += 1) {
          for (let px = 0; px < sz; px += 1) {
            const idx = (py * sz + px) * 3;
            rs += wr.buf[idx] ?? 0;
            gs += wr.buf[idx + 1] ?? 0;
            bs += wr.buf[idx + 2] ?? 0;
            cnt += 1;
          }
        }
        wallR += rs / cnt;
        wallG += gs / cnt;
        wallB += bs / cnt;
      }
    }
    const lWall = rgbLuminance({ r: wallR / 16, g: wallG / 16, b: wallB / 16 });

    expect(meanDRGB, `4F dry room chroma (meanDRGB)=${meanDRGB.toFixed(2)} >= 24.0`).toBeGreaterThanOrEqual(24.0);
    expect(meanLabC, `4F dry room Lab C*=${meanLabC.toFixed(2)} >= 10.0`).toBeGreaterThanOrEqual(10.0);
    expect(meanSatPct, `4F dry room saturation=${meanSatPct.toFixed(2)}% >= 82.0%`).toBeGreaterThanOrEqual(82.0);
    expect(baySplit, `4F dry room baySplit=${baySplit.toFixed(2)} Y >= 9.0 Y`).toBeGreaterThanOrEqual(9.0);
    expect(warmPct, `4F dry room warmPct=${warmPct.toFixed(2)}% >= 12.0%`).toBeGreaterThanOrEqual(12.0);
    expect(floorOverH, `4F Floor/H-Corr=${floorOverH.toFixed(2)}x >= 1.35x`).toBeGreaterThanOrEqual(1.35);
    expect(floorOverV, `4F Floor/V-Corr=${floorOverV.toFixed(2)}x >= 1.35x`).toBeGreaterThanOrEqual(1.35);
    expect(lWall / lRoom, `4F lWall/lRoom=${(lWall / lRoom).toFixed(2)}x >= 4.0x`).toBeGreaterThanOrEqual(4.0);
    expect(lWall / lCorr, `4F lWall/lCorr=${(lWall / lCorr).toFixed(2)}x >= 6.0x`).toBeGreaterThanOrEqual(6.0);
    expect(roomRgba.size, `4F room rgba=${roomRgba.size} <= 24`).toBeLessThanOrEqual(24);
    expect(corrRgba.size, `4F corr rgba=${corrRgba.size} <= 24`).toBeLessThanOrEqual(24);
  });

  it('4. clears full 4x4 SSAA + miter DPR4/DPR2/DPR1 photometry (maxL4 <= 0.022, 20-FG N/P/D/T minCR >= 4.50) across rooms, H/V corridors, sizes [16, 23, 24, 32, 48, 64] & negative coords', () => {
    const theme4 = FLOOR_THEMES[4];
    const fgs20 = getAll20Foregrounds(theme4.palette.wallRimColor);
    const minFg = precomputeMinFgLum4(fgs20);
    const wallCapL = relativeLuminance(theme4.palette.wallCap);

    const roomCoords: Array<readonly [number, number]> = [];
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        roomCoords.push([gx, gy]);
      }
    }
    roomCoords.push(
      [8, 4],
      [11, 5],
      [13, 5],
      [19, 3],
      [43, 6],
      [6, 21],
      [43, 22],
      [6, -7],
      [-8, -6],
      [-4, -3],
      [-1, -1],
    );
    const hCorrCoords: Array<readonly [number, number]> = [
      ...Array.from({ length: 16 }, (_, i) => [4 + i, 3] as const),
      ...Array.from({ length: 8 }, (_, i) => [-12 + i, -5] as const),
    ];
    const vCorrCoords: Array<readonly [number, number]> = [
      ...Array.from({ length: 16 }, (_, i) => [3, 4 + i] as const),
      ...Array.from({ length: 8 }, (_, i) => [-5, -12 + i] as const),
    ];

    for (const [axis, coords] of [
      ['none', roomCoords],
      ['horizontal', hCorrCoords],
      ['vertical', vCorrCoords],
    ] as readonly (readonly [CorridorAxis, readonly (readonly [number, number])[]])[]) {
      let maxL4 = 0;
      let minCr4 = Number.POSITIVE_INFINITY;
      let maxL2 = 0;
      let minCr2 = Number.POSITIVE_INFINITY;
      let maxL1 = 0;
      let minCr1 = Number.POSITIVE_INFINITY;
      let breaches4 = 0;
      let breaches2 = 0;
      let breaches1 = 0;
      let worstDetail = '';

      for (const sz of [16, 23, 24, 32, 48, 64] as const) {
        for (const [gx, gy] of coords) {
          const rast = createExactSsaaRasterCtx(sz, sz, 4);
          drawThemedFloorSurface(rast.ctx, theme4, gx, gy, 0, 0, sz, axis);
          const buf = rast.buf;
          const subW = rast.subW;
          const subH = rast.subH;

          for (let py = 0; py < subH; py += 1) {
            const rowOff = py * subW;
            for (let px = 0; px < subW; px += 1) {
              const idx = (rowOff + px) * 3;
              const ev = evalSurf4Fast(buf[idx] ?? 0, buf[idx + 1] ?? 0, buf[idx + 2] ?? 0, minFg);
              if (ev.maxL > 0.022 || ev.minCr < 4.5) breaches4 += 1;
              if (ev.minCr < minCr4) minCr4 = ev.minCr;
              if (ev.maxL > maxL4) {
                maxL4 = ev.maxL;
                worstDetail = `4F ${axis} @sz=${sz} (${gx},${gy}) sub(${px},${py}) maxL4=${ev.maxL.toFixed(5)}[${ev.mode}] CR=${ev.minCr.toFixed(3)}`;
              }
            }
          }

          const dim2 = subW >> 1;
          for (let by = 0; by < dim2; by += 1) {
            const y0 = by << 1;
            for (let bx = 0; bx < dim2; bx += 1) {
              const x0 = bx << 1;
              const i00 = (y0 * subW + x0) * 3;
              const i10 = i00 + 3;
              const i01 = ((y0 + 1) * subW + x0) * 3;
              const i11 = i01 + 3;
              const r = ((buf[i00] ?? 0) + (buf[i10] ?? 0) + (buf[i01] ?? 0) + (buf[i11] ?? 0)) * 0.25;
              const g = ((buf[i00 + 1] ?? 0) + (buf[i10 + 1] ?? 0) + (buf[i01 + 1] ?? 0) + (buf[i11 + 1] ?? 0)) * 0.25;
              const b = ((buf[i00 + 2] ?? 0) + (buf[i10 + 2] ?? 0) + (buf[i01 + 2] ?? 0) + (buf[i11 + 2] ?? 0)) * 0.25;
              const ev = evalSurf4Fast(r, g, b, minFg);
              if (ev.maxL > 0.022 || ev.minCr < 4.5) breaches2 += 1;
              if (ev.maxL > maxL2) maxL2 = ev.maxL;
              if (ev.minCr < minCr2) minCr2 = ev.minCr;
            }
          }

          const dim1 = subW >> 2;
          for (let by = 0; by < dim1; by += 1) {
            const y0 = by << 2;
            for (let bx = 0; bx < dim1; bx += 1) {
              const x0 = bx << 2;
              let r = 0;
              let g = 0;
              let b = 0;
              for (let dy = 0; dy < 4; dy += 1) {
                const rowIdx = ((y0 + dy) * subW + x0) * 3;
                for (let dx = 0; dx < 4; dx += 1) {
                  const o = rowIdx + dx * 3;
                  r += buf[o] ?? 0;
                  g += buf[o + 1] ?? 0;
                  b += buf[o + 2] ?? 0;
                }
              }
              const ev = evalSurf4Fast(r * 0.0625, g * 0.0625, b * 0.0625, minFg);
              if (ev.maxL > 0.022 || ev.minCr < 4.5) breaches1 += 1;
              if (ev.maxL > maxL1) maxL1 = ev.maxL;
              if (ev.minCr < minCr1) minCr1 = ev.minCr;
            }
          }
        }
      }

      expect(breaches4, `4F ${axis} DPR4 0 breaches (${worstDetail})`).toBe(0);
      expect(maxL4, `4F ${axis} DPR4 maxL4 <= 0.022 (${worstDetail})`).toBeLessThanOrEqual(0.022);
      expect(maxL4, `4F ${axis} DPR4 maxL4 < wallCap (${worstDetail})`).toBeLessThan(wallCapL);
      expect(minCr4, `4F ${axis} DPR4 minCR20 >= 4.50 (${worstDetail})`).toBeGreaterThanOrEqual(4.5);

      expect(breaches2, `4F ${axis} DPR2 0 breaches (${worstDetail})`).toBe(0);
      expect(maxL2, `4F ${axis} DPR2 maxL4 <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(minCr2, `4F ${axis} DPR2 minCR20 >= 4.50`).toBeGreaterThanOrEqual(4.5);

      expect(breaches1, `4F ${axis} DPR1 0 breaches (${worstDetail})`).toBe(0);
      expect(maxL1, `4F ${axis} DPR1 maxL4 <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(minCr1, `4F ${axis} DPR1 minCR20 >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }

    // [Commit 223B R1 P1-1] Live 4x4 SSAA composite sweep of 4F dry floor + ALL 6 special-room
    // surrounding inlays across raised & sunken tiles x 8 surrounding offsets x [24, 32, 48, 64]
    const inlayMarkers = ['vault', 'altar', 'sanctuary', 'relic', 'elite', 'boss'] as const;
    const relOffsets: readonly (readonly [number, number])[] = [
      [-1, -1], [0, -1], [1, -1],
      [-1, 0],           [1, 0],
      [-1, 1],  [0, 1],  [1, 1],
    ];
    let inlayBreaches4 = 0;
    let inlayMaxL4 = 0;
    let inlayMinCr4 = Number.POSITIVE_INFINITY;
    let inlayWorst = '';
    for (const marker of inlayMarkers) {
      for (const sz of [24, 32, 48, 64] as const) {
        for (const [gx, gy] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
          for (const [rx, ry] of relOffsets) {
            const rast = createExactSsaaRasterCtx(sz, sz, 4);
            drawThemedFloorSurface(rast.ctx, theme4, gx, gy, 0, 0, sz, 'none');
            drawSpecialRoomSurroundingInlay(rast.ctx, theme4, marker, rx, ry, 0, 0, sz);
            const buf = rast.buf;
            const total = rast.subW * rast.subH;
            for (let i = 0; i < total; i += 1) {
              const o = i * 3;
              const ev = evalSurf4Fast(buf[o] ?? 0, buf[o + 1] ?? 0, buf[o + 2] ?? 0, minFg);
              if (ev.maxL > 0.022 || ev.minCr < 4.5) inlayBreaches4 += 1;
              if (ev.minCr < inlayMinCr4) inlayMinCr4 = ev.minCr;
              if (ev.maxL > inlayMaxL4) {
                inlayMaxL4 = ev.maxL;
                inlayWorst = `4F inlay=${marker} @sz=${sz} tile(${gx},${gy}) rel(${rx},${ry}) maxL4=${ev.maxL.toFixed(5)}[${ev.mode}] CR=${ev.minCr.toFixed(3)}`;
              }
            }
          }
        }
      }
    }
    expect(inlayBreaches4, `4F dry+special-room inlay DPR4 0 breaches (${inlayWorst})`).toBe(0);
    expect(inlayMaxL4, `4F dry+special-room inlay DPR4 maxL4 <= 0.022 (${inlayWorst})`).toBeLessThanOrEqual(0.022);
    expect(inlayMinCr4, `4F dry+special-room inlay DPR4 minCR20 >= 4.50 (${inlayWorst})`).toBeGreaterThanOrEqual(4.5);
  });

  it('5. enforces strict bounds across [6..64px] & negative origins, <16px/<24px LOD gating, polluted lineCap/lineJoin parity, zero Map churn, and LF/redline source hygiene', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const causeway = AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone;
    const brass = AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass;
    const sump = AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate;
    const valveRibStyle = withAlpha(p4.wallTrimSubtle, 0.28);
    const grateBarStyle = withAlpha(p4.wallTrimSubtle, 0.36);

    // Bounds across [6, 8, 12, 15, 16, 23, 24, 32, 48, 64] and negative origin (-96, -144)
    for (const sz of [6, 8, 12, 15, 16, 23, 24, 32, 48, 64] as const) {
      for (const [ox, oy] of [
        [0, 0],
        [-96, -144],
      ] as const) {
        for (const axis of ['none', 'horizontal', 'vertical'] as const) {
          for (const [gx, gy] of [
            [0, 0],
            [2, 0],
            [-3, -2],
          ] as const) {
            const rec = createVectorRecorder();
            drawThemedFloorSurface(rec.ctx, theme4, gx, gy, ox, oy, sz, axis);
            expect(rec.getSaveDepth()).toBe(0);
            assertRecorderInBox(rec, ox, oy, ox + sz, oy + sz, `4F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);
          }
        }
      }
    }

    // <16px LOD gating: omits room valve catch-basin & corridor Layer A bars
    for (const sz of [8, 12, 15] as const) {
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rRoom = createVectorRecorder();
          drawThemedFloorSurface(rRoom.ctx, theme4, gx, gy, 0, 0, sz, 'none');
          expect(rRoom.styles.includes(valveRibStyle), `4F room @${sz}px < 16 omits valve`).toBe(false);
          expect(rRoom.styles.includes(causeway), `4F room @${sz}px < 24 omits causewayStone`).toBe(false);
          expect(rRoom.styles.includes(brass), `4F room @${sz}px < 24 omits sluiceBrass`).toBe(false);
          expect(rRoom.styles.includes(sump), `4F room @${sz}px < 24 omits sumpSlate`).toBe(false);
        }
      }
      for (let i = 0; i < 12; i += 1) {
        const rCorr = createVectorRecorder();
        drawThemedFloorSurface(rCorr.ctx, theme4, 6 + i, 3, 0, 0, sz, 'horizontal');
        expect(rCorr.styles.includes(grateBarStyle), `4F corr @${sz}px < 16 omits corridor grate bars`).toBe(false);
        expect(rCorr.styles.includes(sump), `4F corr @${sz}px < 24 omits sumpSlate`).toBe(false);
        expect(rCorr.styles.includes(brass), `4F corr @${sz}px < 24 omits sluiceBrass`).toBe(false);
      }
    }

    // <24px omits bay pigments, >=24px activates them
    for (const sz of [16, 23] as const) {
      const rRaised = createVectorRecorder();
      drawThemedFloorSurface(rRaised.ctx, theme4, 0, 0, 0, 0, sz, 'none');
      expect(rRaised.styles.includes(causeway)).toBe(false);
      expect(rRaised.styles.includes(brass)).toBe(false);
      const rSunken = createVectorRecorder();
      drawThemedFloorSurface(rSunken.ctx, theme4, 2, 0, 0, 0, sz, 'none');
      expect(rSunken.styles.includes(sump)).toBe(false);
      expect(rSunken.styles.includes(causeway)).toBe(false);
    }
    const r24Raised = createVectorRecorder();
    drawThemedFloorSurface(r24Raised.ctx, theme4, 0, 0, 0, 0, 24, 'none');
    expect(r24Raised.styles.includes(causeway)).toBe(true);
    expect(r24Raised.styles.includes(brass)).toBe(true);
    const r24Sunken = createVectorRecorder();
    drawThemedFloorSurface(r24Sunken.ctx, theme4, 2, 0, 0, 0, 24, 'none');
    expect(r24Sunken.styles.includes(sump)).toBe(true);
    expect(r24Sunken.styles.includes(causeway)).toBe(true);

    // Polluted lineCap/lineJoin parity across room raised, room sunken, H/V corridors
    for (const [axis, gx, gy] of [
      ['none', 0, 0],
      ['none', 2, 0],
      ['none', 1, 0],
      ['horizontal', 7, 3],
      ['vertical', 3, 7],
    ] as const) {
      const clean = createVectorRecorder();
      const polluted = createVectorRecorder();
      polluted.ctx.lineCap = 'round';
      polluted.ctx.lineJoin = 'bevel';
      polluted.ctx.lineWidth = 5;
      drawThemedFloorSurface(clean.ctx, theme4, gx, gy, 0, 0, 48, axis);
      drawThemedFloorSurface(polluted.ctx, theme4, gx, gy, 0, 0, 48, axis);
      expect(polluted.getSaveDepth()).toBe(0);
      expect(polluted.ops, `4F ${axis} (${gx},${gy}) polluted lineCap/lineJoin parity`).toEqual(clean.ops);
    }

    // Zero Tier-2 Map.set / Map.delete churn across 4F rooms, corridors & wall-caps
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const axis of ['none', 'horizontal', 'vertical'] as const) {
        for (let i = 0; i < 8; i += 1) {
          const rec = createVectorRecorder();
          drawThemedFloorSurface(rec.ctx, theme4, i - 3, (i * 2) - 4, 0, 0, 48, axis);
        }
      }
      for (const v of [0, 1] as const) {
        const wRec = createVectorRecorder();
        drawThemedWallCapRelief(wRec.ctx, theme4, 0, 0, 48, 32, 1, v);
      }
      expect(setSpy).toHaveBeenCalledTimes(0);
      expect(delSpy).toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // Strict source hygiene: LF-only, zero forbidden tokens/terms
    const shadowTok = ['shadow', 'Blur'].join('');
    const alphaTok = ['global', 'Alpha'].join('');
    const tsIgn = ['@', 'ts-ignore'].join('');
    const tsExp = ['@', 'ts-expect-error'].join('');
    const eslintDis = ['eslint-', 'disable'].join('');
    const postfixBangRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    const forbiddenTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];

    for (const rel of [
      'src/render/floorThemes.ts',
      'tests/world-4f-aqueduct-chroma-pop.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src.includes('\r'), `${rel}: LF-only (CR=0)`).toBe(false);
      expect(src.includes(shadowTok), `${rel}: 0 shadow token`).toBe(false);
      expect(src.includes(alphaTok), `${rel}: 0 alpha token`).toBe(false);
      expect(src.includes(tsIgn), `${rel}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExp), `${rel}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDis), `${rel}: 0 lint-disable`).toBe(false);
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${rel}: 0 any`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${rel}: 0 postfix bang`).toBe(false);
      const lower = src.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower.includes(term), `${rel}: 0 forbidden term`).toBe(false);
      }
    }
  });
});
