import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  BELL_GALLERY_ARCHITECTURE_PIGMENTS,
  COURTYARD_ARCHITECTURE_PIGMENTS,
  COURTYARD_SPECIAL_ROOM_PIGMENTS,
  FLOOR_THEMES,
  SEAL_COURT_ARCHITECTURE_PIGMENTS,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  drawSpecialRoomSurroundingInlay,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  STELE_JADE_VEIL_COLD,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
} from '../src/render/tiles';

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

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const ALL_MARKERS: readonly FramedSpecialRoomMarker[] = [
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'boss',
];

function channelToLinear(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function linearToChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}

function applyCvd(rgb: Rgb, m: Matrix3x3): Rgb {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  return {
    r: linearToChannel(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    g: linearToChannel(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    b: linearToChannel(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  };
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

function maxLum4(rgb: Rgb): { readonly maxL: number; readonly mode: string; readonly lN: number } {
  const lN = rgbLuminance(rgb);
  let maxL = lN;
  let mode = 'Normal';
  for (const [mName, mat] of CVD_MODES) {
    const v = cvdLuminance(rgb, mat);
    if (v > maxL) {
      maxL = v;
      mode = mName;
    }
  }
  return { maxL, mode, lN };
}

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function rgbToLab(rgb: Rgb): { readonly L: number; readonly a: number; readonly b: number } {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const X = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const Y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const Z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

function deltaE76(a: Rgb, b: Rgb): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

const PARSE_COLOR_CACHE = new Map<string, Rgba | null>();

function parseColor(style: string): Rgba | null {
  const cached = PARSE_COLOR_CACHE.get(style);
  if (cached !== undefined) {
    return cached;
  }
  const trimmed = style.trim();
  let parsed: Rgba | null = null;
  if (/^#[0-9A-Fa-f]{6}$/.test(trimmed)) {
    const c = hexToRgb(trimmed);
    parsed = { r: c.r, g: c.g, b: c.b, a: 1 };
  } else {
    const m = /^rgba\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)$/.exec(trimmed);
    if (m !== null) {
      parsed = {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: Number(m[4]),
      };
    }
  }
  PARSE_COLOR_CACHE.set(style, parsed);
  return parsed;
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
  const pR = Math.max(0, Math.min(1, MACHADO_PROTAN[0][0] * lr + MACHADO_PROTAN[0][1] * lg + MACHADO_PROTAN[0][2] * lb));
  const pG = Math.max(0, Math.min(1, MACHADO_PROTAN[1][0] * lr + MACHADO_PROTAN[1][1] * lg + MACHADO_PROTAN[1][2] * lb));
  const pB = Math.max(0, Math.min(1, MACHADO_PROTAN[2][0] * lr + MACHADO_PROTAN[2][1] * lg + MACHADO_PROTAN[2][2] * lb));
  const lP = 0.2126 * pR + 0.7152 * pG + 0.0722 * pB;
  const dR = Math.max(0, Math.min(1, MACHADO_DEUTAN[0][0] * lr + MACHADO_DEUTAN[0][1] * lg + MACHADO_DEUTAN[0][2] * lb));
  const dG = Math.max(0, Math.min(1, MACHADO_DEUTAN[1][0] * lr + MACHADO_DEUTAN[1][1] * lg + MACHADO_DEUTAN[1][2] * lb));
  const dB = Math.max(0, Math.min(1, MACHADO_DEUTAN[2][0] * lr + MACHADO_DEUTAN[2][1] * lg + MACHADO_DEUTAN[2][2] * lb));
  const lD = 0.2126 * dR + 0.7152 * dG + 0.0722 * dB;
  const tR = Math.max(0, Math.min(1, MACHADO_TRITAN[0][0] * lr + MACHADO_TRITAN[0][1] * lg + MACHADO_TRITAN[0][2] * lb));
  const tG = Math.max(0, Math.min(1, MACHADO_TRITAN[1][0] * lr + MACHADO_TRITAN[1][1] * lg + MACHADO_TRITAN[1][2] * lb));
  const tB = Math.max(0, Math.min(1, MACHADO_TRITAN[2][0] * lr + MACHADO_TRITAN[2][1] * lg + MACHADO_TRITAN[2][2] * lb));
  const lT = 0.2126 * tR + 0.7152 * tG + 0.0722 * tB;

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

  const crN = (minFg.n + 0.05) / (lN + 0.05);
  const crP = (minFg.p + 0.05) / (lP + 0.05);
  const crD = (minFg.d + 0.05) / (lD + 0.05);
  const crT = (minFg.t + 0.05) / (lT + 0.05);
  const minCr = Math.min(crN, crP, crD, crT);
  return { lN, maxL, minCr, mode };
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

function minContrast20(
  surf: Rgb,
  fgs: readonly (readonly [string, Rgb])[],
): { readonly minCr: number; readonly worstDetail: string } {
  const lumN = rgbLuminance(surf);
  let minCr = Number.POSITIVE_INFINITY;
  let worstDetail = '';
  for (const [fgName, fgRgb] of fgs) {
    const crN = lumContrast(rgbLuminance(fgRgb), lumN);
    if (crN < minCr) {
      minCr = crN;
      worstDetail = `${fgName}[Normal]`;
    }
  }
  for (const [modeName, mat] of CVD_MODES) {
    const bgC = cvdLuminance(surf, mat);
    for (const [fgName, fgRgb] of fgs) {
      const crC = lumContrast(cvdLuminance(fgRgb, mat), bgC);
      if (crC < minCr) {
        minCr = crC;
        worstDetail = `${fgName}[${modeName}]`;
      }
    }
  }
  return { minCr, worstDetail };
}

function pointToSegDist(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-9) {
    return Math.hypot(px - x0, py - y0);
  }
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function createExactRasterCtx(
  width: number,
  height: number,
  dpr = 1,
): {
  readonly ctx: CanvasRenderingContext2D;
  readonly buf: Float64Array;
  readonly subW: number;
  readonly subH: number;
  readonly getPixelRgb: (px: number, py: number) => Rgb;
  readonly getBoxRgb: (bx: number, by: number, box: number) => Rgb;
  readonly getPixelHistory: (px: number, py: number) => readonly string[];
} {
  const subW = width * dpr;
  const subH = height * dpr;
  const buf = new Float64Array(subW * subH * 3);
  const hitMask = dpr > 1 ? new Uint32Array(subW * subH) : null;
  let strokeStamp = 0;
  const hist: string[][] = dpr === 1 ? Array.from({ length: subW * subH }, () => []) : [];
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

  interface JoinRoundCap {
    readonly cx: number;
    readonly cy: number;
  }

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

  const clipPolyToHalfPlane = (
    poly: readonly (readonly [number, number])[],
    insideFn: (p: readonly [number, number]) => boolean,
    intersectFn: (a: readonly [number, number], b: readonly [number, number]) => readonly [number, number],
  ): Array<readonly [number, number]> => {
    const out: Array<readonly [number, number]> = [];
    const n = poly.length;
    if (n === 0) return out;
    let prev = poly[n - 1];
    if (prev === undefined) return out;
    let prevIn = insideFn(prev);
    for (let i = 0; i < n; i += 1) {
      const curr = poly[i];
      if (curr === undefined) continue;
      const currIn = insideFn(curr);
      if (currIn) {
        if (!prevIn) out.push(intersectFn(prev, curr));
        out.push(curr);
      } else if (prevIn) {
        out.push(intersectFn(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    return out;
  };

  const polyUnitSquareArea = (
    poly: readonly (readonly [number, number])[],
    px: number,
    py: number,
  ): number => {
    const x0 = px;
    const x1 = px + 1;
    const y0 = py;
    const y1 = py + 1;
    let p = clipPolyToHalfPlane(
      poly,
      (v) => v[0] >= x0,
      (a, b) => [x0, a[1] + ((x0 - a[0]) * (b[1] - a[1])) / (b[0] - a[0])],
    );
    if (p.length < 3) return 0;
    p = clipPolyToHalfPlane(
      p,
      (v) => v[0] <= x1,
      (a, b) => [x1, a[1] + ((x1 - a[0]) * (b[1] - a[1])) / (b[0] - a[0])],
    );
    if (p.length < 3) return 0;
    p = clipPolyToHalfPlane(
      p,
      (v) => v[1] >= y0,
      (a, b) => [a[0] + ((y0 - a[1]) * (b[0] - a[0])) / (b[1] - a[1]), y0],
    );
    if (p.length < 3) return 0;
    p = clipPolyToHalfPlane(
      p,
      (v) => v[1] <= y1,
      (a, b) => [a[0] + ((y1 - a[1]) * (b[0] - a[0])) / (b[1] - a[1]), y1],
    );
    if (p.length < 3) return 0;
    let area2 = 0;
    for (let i = 0; i < p.length; i += 1) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      if (a !== undefined && b !== undefined) {
        area2 += a[0] * b[1] - b[0] * a[1];
      }
    }
    return Math.min(1, Math.abs(area2) * 0.5);
  };

  const buildJoinShapes = (
    subpaths: readonly PendingSubpath[],
    hw: number,
  ): { readonly polys: JoinConvexPoly[]; readonly rounds: JoinRoundCap[] } => {
    const polys: JoinConvexPoly[] = [];
    const rounds: JoinRoundCap[] = [];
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
      // Canvas2D default miterLimit = 10 -> outer corner quad (P1, Q1, M, Q2)
      if (lineJoin === 'miter' && miterLenSq <= 100 * hw * hw) {
        const mx = q1x + t * u1x;
        const my = q1y + t * u1y;
        const pts: readonly (readonly [number, number])[] = [
          [px1, py1],
          [q1x, q1y],
          [mx, my],
          [q2x, q2y],
        ];
        polys.push({
          pts,
          sgn,
          minX: Math.min(px1, q1x, mx, q2x),
          maxX: Math.max(px1, q1x, mx, q2x),
          minY: Math.min(py1, q1y, my, q2y),
          maxY: Math.max(py1, q1y, my, q2y),
        });
      } else if (lineJoin === 'round') {
        rounds.push({ cx: px1, cy: py1 });
      } else {
        const pts: readonly (readonly [number, number])[] = [
          [px1, py1],
          [q1x, q1y],
          [q2x, q2y],
        ];
        polys.push({
          pts,
          sgn,
          minX: Math.min(px1, q1x, q2x),
          maxX: Math.max(px1, q1x, q2x),
          minY: Math.min(py1, q1y, q2y),
          maxY: Math.max(py1, q1y, q2y),
        });
      }
    };

    for (let sp = 0; sp < subpaths.length; sp += 1) {
      const sub = subpaths[sp];
      if (sub === undefined) continue;
      const segs = sub.segs;
      for (let i = 1; i < segs.length; i += 1) {
        const prev = segs[i - 1];
        const curr = segs[i];
        if (prev !== undefined && curr !== undefined) addJoin(prev, curr);
      }
      if (sub.closed && segs.length >= 2) {
        const last = segs[segs.length - 1];
        const first = segs[0];
        if (last !== undefined && first !== undefined) addJoin(last, first);
      }
    }
    return { polys, rounds };
  };

  const blendPx = (px: number, py: number, src: Rgba, cov: number, tag: string): void => {
    if (px < 0 || px >= subW || py < 0 || py >= subH) return;
    const a = Math.max(0, Math.min(1, src.a * cov));
    if (a <= 1e-9) return;
    const p = py * subW + px;
    const idx = p * 3;
    const inv = 1 - a;
    buf[idx] = src.r * a + (buf[idx] ?? 0) * inv;
    buf[idx + 1] = src.g * a + (buf[idx + 1] ?? 0) * inv;
    buf[idx + 2] = src.b * a + (buf[idx + 2] ?? 0) * inv;
    if (dpr === 1) hist[p]?.push(tag);
  };

  const arcStrokeCov = (
    cx: number,
    cy: number,
    a: {
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
      readonly start: number;
      readonly end: number;
      readonly ccw: boolean;
    },
    hw: number,
    isButt: boolean,
  ): number => {
    const r = a.rx;
    if (r <= 1e-9) return 0;
    const dx = cx - a.cx;
    const dy = cy - a.cy;
    const dist = Math.hypot(dx, dy);
    const twoPi = Math.PI * 2;
    let sweep = a.ccw ? a.start - a.end : a.end - a.start;
    if (sweep < 0) sweep = ((sweep % twoPi) + twoPi) % twoPi;
    const fullCircle = sweep >= twoPi - 1e-9;

    const ang = Math.atan2(dy, dx);
    const rel = fullCircle
      ? 0
      : a.ccw
        ? (((a.start - ang) % twoPi) + twoPi) % twoPi
        : (((ang - a.start) % twoPi) + twoPi) % twoPi;
    const inSpan = fullCircle || rel <= sweep + 1e-9;

    if (dpr > 1) {
      if (inSpan && Math.abs(dist - r) <= hw + 1e-9) return 1;
      if (!isButt && !fullCircle) {
        const hw2 = hw * hw;
        const sx0 = a.cx + Math.cos(a.start) * r;
        const sy0 = a.cy + Math.sin(a.start) * r;
        if ((cx - sx0) * (cx - sx0) + (cy - sy0) * (cy - sy0) <= hw2) return 1;
        const ex0 = a.cx + Math.cos(a.end) * r;
        const ey0 = a.cy + Math.sin(a.end) * r;
        if ((cx - ex0) * (cx - ex0) + (cy - ey0) * (cy - ey0) <= hw2) return 1;
      }
      return 0;
    }

    if (inSpan) {
      return Math.max(0, Math.min(1, hw + 0.5 - Math.abs(dist - r)));
    }
    if (!isButt && !fullCircle) {
      const sx0 = a.cx + Math.cos(a.start) * r;
      const sy0 = a.cy + Math.sin(a.start) * r;
      const ex0 = a.cx + Math.cos(a.end) * r;
      const ey0 = a.cy + Math.sin(a.end) * r;
      const dEnd = Math.min(Math.hypot(cx - sx0, cy - sy0), Math.hypot(cx - ex0, cy - ey0));
      return Math.max(0, Math.min(1, hw + 0.5 - dEnd));
    }
    return 0;
  };

  const strokeSegments = (
    subpathsToDraw: readonly PendingSubpath[],
    arcsToDraw: ReadonlyArray<{
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
      readonly start: number;
      readonly end: number;
      readonly ccw: boolean;
    }>,
    tag: string,
  ): void => {
    const solid = parseColor(strokeStyle);
    const segsToDraw: Array<readonly [number, number, number, number]> = [];
    for (let sp = 0; sp < subpathsToDraw.length; sp += 1) {
      const sub = subpathsToDraw[sp];
      if (sub === undefined) continue;
      for (let i = 0; i < sub.segs.length; i += 1) {
        const seg = sub.segs[i];
        if (seg !== undefined) segsToDraw.push(seg);
      }
    }
    if (solid === null || (segsToDraw.length === 0 && arcsToDraw.length === 0)) return;
    const hw = dpr === 1 ? Math.max(0.25, lineWidth * 0.5) : lineWidth * sx * 0.5;
    const hw2 = hw * hw;
    const isButt = lineCap === 'butt';
    const joins = buildJoinShapes(subpathsToDraw, hw);

    // Fast exact per-primitive tight-bbox hit-stamp path for dpr > 1 (bit-identical to union bbox).
    if (hitMask !== null) {
      strokeStamp += 1;
      const stamp = strokeStamp;
      const a = solid.a;
      if (a <= 1e-9) return;
      const inv = 1 - a;
      const sr = solid.r * a;
      const sg = solid.g * a;
      const sb = solid.b * a;
      const stampPx = (px: number, py: number): void => {
        const p = py * subW + px;
        if (hitMask[p] === stamp) return;
        hitMask[p] = stamp;
        const idx = p * 3;
        buf[idx] = sr + (buf[idx] ?? 0) * inv;
        buf[idx + 1] = sg + (buf[idx + 1] ?? 0) * inv;
        buf[idx + 2] = sb + (buf[idx + 2] ?? 0) * inv;
      };

      for (let i = 0; i < segsToDraw.length; i += 1) {
        const seg = segsToDraw[i];
        if (seg === undefined) continue;
        const [x0, y0, x1, y1] = seg;
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len2 = dx * dx + dy * dy;
        if (len2 <= 1e-12) continue;

        if (isButt && Math.abs(dy) < 1e-6) {
          const loX = x0 < x1 ? x0 : x1;
          const hiX = x0 < x1 ? x1 : x0;
          const px0 = Math.max(0, Math.ceil(loX - 0.5));
          const px1 = Math.min(subW - 1, Math.floor(hiX - 0.5));
          const py0 = Math.max(0, Math.ceil(y0 - hw - 0.5));
          const py1 = Math.min(subH - 1, Math.floor(y0 + hw - 0.5));
          for (let py = py0; py <= py1; py += 1) {
            for (let px = px0; px <= px1; px += 1) {
              stampPx(px, py);
            }
          }
          continue;
        }
        if (isButt && Math.abs(dx) < 1e-6) {
          const loY = y0 < y1 ? y0 : y1;
          const hiY = y0 < y1 ? y1 : y0;
          const px0 = Math.max(0, Math.ceil(x0 - hw - 0.5));
          const px1 = Math.min(subW - 1, Math.floor(x0 + hw - 0.5));
          const py0 = Math.max(0, Math.ceil(loY - 0.5));
          const py1 = Math.min(subH - 1, Math.floor(hiY - 0.5));
          for (let py = py0; py <= py1; py += 1) {
            for (let px = px0; px <= px1; px += 1) {
              stampPx(px, py);
            }
          }
          continue;
        }

        const len = Math.sqrt(len2);
        const ux = dx / len;
        const uy = dy / len;
        const xs = Math.max(0, Math.floor(Math.min(x0, x1) - hw - 1));
        const xe = Math.min(subW - 1, Math.ceil(Math.max(x0, x1) + hw + 1));
        const ys = Math.max(0, Math.floor(Math.min(y0, y1) - hw - 1));
        const ye = Math.min(subH - 1, Math.ceil(Math.max(y0, y1) + hw + 1));
        for (let py = ys; py <= ye; py += 1) {
          const cy = py + 0.5;
          const ry = cy - y0;
          for (let px = xs; px <= xe; px += 1) {
            const rx = px + 0.5 - x0;
            const proj = rx * ux + ry * uy;
            if (isButt) {
              if (proj >= 0 && proj <= len && Math.abs(rx * -uy + ry * ux) <= hw) {
                stampPx(px, py);
              }
            } else {
              const t = proj < 0 ? 0 : proj > len ? len : proj;
              const ex = rx - ux * t;
              const ey = ry - uy * t;
              if (ex * ex + ey * ey <= hw2) {
                stampPx(px, py);
              }
            }
          }
        }
      }

      // Exact Canvas2D lineJoin = 'miter' outer corner quads (and bevel/round fallback)
      for (let i = 0; i < joins.polys.length; i += 1) {
        const jp = joins.polys[i];
        if (jp === undefined) continue;
        const xs = Math.max(0, Math.floor(jp.minX));
        const xe = Math.min(subW - 1, Math.ceil(jp.maxX));
        const ys = Math.max(0, Math.floor(jp.minY));
        const ye = Math.min(subH - 1, Math.ceil(jp.maxY));
        const pts = jp.pts;
        const n = pts.length;
        for (let py = ys; py <= ye; py += 1) {
          const cy = py + 0.5;
          for (let px = xs; px <= xe; px += 1) {
            if (hitMask[py * subW + px] === stamp) continue;
            const cx = px + 0.5;
            let inside = true;
            for (let k = 0; k < n; k += 1) {
              const va = pts[k];
              const vb = pts[(k + 1) % n];
              if (va === undefined || vb === undefined) continue;
              const edgeCross = (vb[0] - va[0]) * (cy - va[1]) - (vb[1] - va[1]) * (cx - va[0]);
              if (jp.sgn * edgeCross < -1e-9) {
                inside = false;
                break;
              }
            }
            if (inside) stampPx(px, py);
          }
        }
      }
      for (let i = 0; i < joins.rounds.length; i += 1) {
        const rc = joins.rounds[i];
        if (rc === undefined) continue;
        const xs = Math.max(0, Math.floor(rc.cx - hw - 1));
        const xe = Math.min(subW - 1, Math.ceil(rc.cx + hw + 1));
        const ys = Math.max(0, Math.floor(rc.cy - hw - 1));
        const ye = Math.min(subH - 1, Math.ceil(rc.cy + hw + 1));
        for (let py = ys; py <= ye; py += 1) {
          const dy = py + 0.5 - rc.cy;
          for (let px = xs; px <= xe; px += 1) {
            if (hitMask[py * subW + px] === stamp) continue;
            const dx = px + 0.5 - rc.cx;
            if (dx * dx + dy * dy <= hw2) stampPx(px, py);
          }
        }
      }

      for (let i = 0; i < arcsToDraw.length; i += 1) {
        const arc = arcsToDraw[i];
        if (arc === undefined || arc.rx <= 1e-9) continue;
        const xs = Math.max(0, Math.floor(arc.cx - arc.rx - hw - 1));
        const xe = Math.min(subW - 1, Math.ceil(arc.cx + arc.rx + hw + 1));
        const ys = Math.max(0, Math.floor(arc.cy - arc.ry - hw - 1));
        const ye = Math.min(subH - 1, Math.ceil(arc.cy + arc.ry + hw + 1));
        for (let py = ys; py <= ye; py += 1) {
          const cy = py + 0.5;
          for (let px = xs; px <= xe; px += 1) {
            if (hitMask[py * subW + px] === stamp) continue;
            if (arcStrokeCov(px + 0.5, cy, arc, hw, isButt) > 0) {
              stampPx(px, py);
            }
          }
        }
      }
      return;
    }

    let minX = subW;
    let maxX = -1;
    let minY = subH;
    let maxY = -1;
    for (const [x0, y0, x1, y1] of segsToDraw) {
      if (x0 < minX) minX = x0;
      if (x1 < minX) minX = x1;
      if (x0 > maxX) maxX = x0;
      if (x1 > maxX) maxX = x1;
      if (y0 < minY) minY = y0;
      if (y1 < minY) minY = y1;
      if (y0 > maxY) maxY = y0;
      if (y1 > maxY) maxY = y1;
    }
    for (const jp of joins.polys) {
      if (jp.minX < minX) minX = jp.minX;
      if (jp.maxX > maxX) maxX = jp.maxX;
      if (jp.minY < minY) minY = jp.minY;
      if (jp.maxY > maxY) maxY = jp.maxY;
    }
    for (const a of arcsToDraw) {
      if (a.cx - a.rx < minX) minX = a.cx - a.rx;
      if (a.cx + a.rx > maxX) maxX = a.cx + a.rx;
      if (a.cy - a.ry < minY) minY = a.cy - a.ry;
      if (a.cy + a.ry > maxY) maxY = a.cy + a.ry;
    }
    const xs = Math.max(0, Math.floor(minX - hw - 1));
    const xe = Math.min(subW - 1, Math.ceil(maxX + hw + 1));
    const ys = Math.max(0, Math.floor(minY - hw - 1));
    const ye = Math.min(subH - 1, Math.ceil(maxY + hw + 1));

    const preSegs = segsToDraw.map(([x0, y0, x1, y1]) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      return {
        x0,
        y0,
        x1,
        y1,
        len,
        ux: len > 1e-12 ? dx / len : 0,
        uy: len > 1e-12 ? dy / len : 0,
      };
    });

    for (let py = ys; py <= ye; py += 1) {
      const cy = py + 0.5;
      for (let px = xs; px <= xe; px += 1) {
        const cx = px + 0.5;
        let maxCov = 0;
        for (let i = 0; i < preSegs.length; i += 1) {
          const s = preSegs[i];
          if (s === undefined || s.len <= 1e-12) continue;
          let cov = 0;
          if (isButt && Math.abs(s.y0 - s.y1) < 1e-6) {
            const covX = Math.max(0, Math.min(px + 1, Math.max(s.x0, s.x1)) - Math.max(px, Math.min(s.x0, s.x1)));
            const covY = Math.max(0, Math.min(py + 1, s.y0 + hw) - Math.max(py, s.y0 - hw));
            cov = covX * covY;
          } else if (isButt && Math.abs(s.x0 - s.x1) < 1e-6) {
            const covX = Math.max(0, Math.min(px + 1, s.x0 + hw) - Math.max(px, s.x0 - hw));
            const covY = Math.max(0, Math.min(py + 1, Math.max(s.y0, s.y1)) - Math.max(py, Math.min(s.y0, s.y1)));
            cov = covX * covY;
          } else {
            cov = Math.max(0, Math.min(1, hw + 0.5 - pointToSegDist(cx, cy, s.x0, s.y0, s.x1, s.y1)));
          }
          if (cov > maxCov) maxCov = cov;
          if (maxCov >= 1) break;
        }
        if (maxCov < 1 && joins.polys.length > 0) {
          for (let i = 0; i < joins.polys.length; i += 1) {
            const jp = joins.polys[i];
            if (jp === undefined) continue;
            if (px + 1 < jp.minX || px > jp.maxX || py + 1 < jp.minY || py > jp.maxY) continue;
            const cov = polyUnitSquareArea(jp.pts, px, py);
            if (cov > maxCov) maxCov = cov;
            if (maxCov >= 1) break;
          }
        }
        if (maxCov < 1 && joins.rounds.length > 0) {
          for (let i = 0; i < joins.rounds.length; i += 1) {
            const rc = joins.rounds[i];
            if (rc === undefined) continue;
            const cov = Math.max(0, Math.min(1, hw + 0.5 - Math.hypot(cx - rc.cx, cy - rc.cy)));
            if (cov > maxCov) maxCov = cov;
            if (maxCov >= 1) break;
          }
        }
        if (maxCov < 1 && arcsToDraw.length > 0) {
          for (let i = 0; i < arcsToDraw.length; i += 1) {
            const a = arcsToDraw[i];
            if (a === undefined) continue;
            const cov = arcStrokeCov(cx, cy, a, hw, isButt);
            if (cov > maxCov) maxCov = cov;
            if (maxCov >= 1) break;
          }
        }
        if (maxCov > 0) blendPx(px, py, solid, maxCov, tag);
      }
    }
  };

  const mock = {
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
      pendingSubpaths = [];
      curSubpath = null;
      pendingArcs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      curSubpath = { segs: [], closed: false };
      pendingSubpaths.push(curSubpath);
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    lineTo(x: number, y: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      if (curSubpath === null) {
        curSubpath = { segs: [], closed: false };
        pendingSubpaths.push(curSubpath);
      }
      if (curPt !== null) curSubpath.segs.push([curPt[0], curPt[1], wx, wy]);
      else subStart = [wx, wy];
      curPt = [wx, wy];
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const ww = w * sx;
      const wh = h * sy;
      curSubpath = {
        segs: [
          [wx, wy, wx + ww, wy],
          [wx + ww, wy, wx + ww, wy + wh],
          [wx + ww, wy + wh, wx, wy + wh],
          [wx, wy + wh, wx, wy],
        ],
        closed: true,
      };
      pendingSubpaths.push(curSubpath);
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    arc(cx: number, cy: number, r: number, start: number, end: number, ccw = false): void {
      const wcx = tx + cx * sx;
      const wcy = ty + cy * sy;
      const wrx = Math.abs(r * sx);
      const wry = Math.abs(r * sy);
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end, ccw });
      curSubpath = null;
      if (subStart === null) {
        subStart = [wcx + Math.cos(start) * wrx, wcy + Math.sin(start) * wry];
      }
      curPt = [wcx + Math.cos(end) * wrx, wcy + Math.sin(end) * wry];
    },
    closePath(): void {
      if (curSubpath !== null) {
        if (
          curPt !== null &&
          subStart !== null &&
          Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6
        ) {
          curSubpath.segs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        }
        curSubpath.closed = true;
      }
      curPt = subStart;
    },
    setLineDash(): void {
      // no-op
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const solid = parseColor(fillStyle);
      if (solid === null) return;
      const wx0 = tx + x * sx;
      const wy0 = ty + y * sy;
      const wx1 = wx0 + w * sx;
      const wy1 = wy0 + h * sy;
      const loX = Math.min(wx0, wx1);
      const hiX = Math.max(wx0, wx1);
      const loY = Math.min(wy0, wy1);
      const hiY = Math.max(wy0, wy1);
      if (dpr > 1) {
        const a = solid.a;
        if (a <= 1e-9) return;
        const inv = 1 - a;
        const sr = solid.r * a;
        const sg = solid.g * a;
        const sb = solid.b * a;
        const y0 = Math.max(0, Math.ceil(loY - 0.5));
        const y1 = Math.min(subH - 1, Math.floor(hiY - 0.5));
        const x0 = Math.max(0, Math.ceil(loX - 0.5));
        const x1 = Math.min(subW - 1, Math.floor(hiX - 0.5));
        for (let py = y0; py <= y1; py += 1) {
          let idx = (py * subW + x0) * 3;
          for (let px = x0; px <= x1; px += 1) {
            buf[idx] = sr + (buf[idx] ?? 0) * inv;
            buf[idx + 1] = sg + (buf[idx + 1] ?? 0) * inv;
            buf[idx + 2] = sb + (buf[idx + 2] ?? 0) * inv;
            idx += 3;
          }
        }
        return;
      }
      for (let py = Math.max(0, Math.floor(loY)); py <= Math.min(subH - 1, Math.floor(hiY)); py += 1) {
        const covY = Math.max(0, Math.min(py + 1, hiY) - Math.max(py, loY));
        if (covY <= 0) continue;
        for (let px = Math.max(0, Math.floor(loX)); px <= Math.min(subW - 1, Math.floor(hiX)); px += 1) {
          const covX = Math.max(0, Math.min(px + 1, hiX) - Math.max(px, loX));
          if (covX <= 0) continue;
          blendPx(px, py, solid, covX * covY, `FR:${fillStyle}`);
        }
      }
    },
    fill(): void {
      const solid = parseColor(fillStyle);
      if (solid === null) return;
      let hadFullArc = false;
      for (const a of pendingArcs) {
        if (Math.abs(a.end - a.start) >= Math.PI * 1.9 && a.rx > 0 && a.ry > 0) {
          hadFullArc = true;
          for (let py = Math.max(0, Math.floor(a.cy - a.ry - 1)); py <= Math.min(subH - 1, Math.ceil(a.cy + a.ry + 1)); py += 1) {
            for (let px = Math.max(0, Math.floor(a.cx - a.rx - 1)); px <= Math.min(subW - 1, Math.ceil(a.cx + a.rx + 1)); px += 1) {
              const dx = (px + 0.5 - a.cx) / a.rx;
              const dy = (py + 0.5 - a.cy) / a.ry;
              if (dx * dx + dy * dy <= 1) blendPx(px, py, solid, 1, `FA:${fillStyle}`);
            }
          }
        }
      }
      if (!hadFullArc) {
        const allFillSegs: Array<readonly [number, number, number, number]> = [];
        for (const sub of pendingSubpaths) {
          for (const seg of sub.segs) allFillSegs.push(seg);
        }
        if (allFillSegs.length >= 3) {
          let minX = subW;
          let maxX = -1;
          let minY = subH;
          let maxY = -1;
          for (const [x0, y0, x1, y1] of allFillSegs) {
            minX = Math.min(minX, x0, x1);
            maxX = Math.max(maxX, x0, x1);
            minY = Math.min(minY, y0, y1);
            maxY = Math.max(maxY, y0, y1);
          }
          for (let py = Math.max(0, Math.floor(minY)); py <= Math.min(subH - 1, Math.ceil(maxY)); py += 1) {
            const cy = py + 0.5;
            for (let px = Math.max(0, Math.floor(minX)); px <= Math.min(subW - 1, Math.ceil(maxX)); px += 1) {
              const cx = px + 0.5;
              let inside = false;
              for (const [x0, y0, x1, y1] of allFillSegs) {
                if ((y0 > cy) !== (y1 > cy)) {
                  const ix = x0 + ((cy - y0) * (x1 - x0)) / (y1 - y0);
                  if (cx < ix) inside = !inside;
                }
              }
              if (inside) blendPx(px, py, solid, 1, `FP:${fillStyle}`);
            }
          }
        }
      }
    },
    stroke(): void {
      strokeSegments(pendingSubpaths, pendingArcs, `S:${strokeStyle}`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const ww = w * sx;
      const wh = h * sy;
      strokeSegments(
        [
          {
            segs: [
              [wx, wy, wx + ww, wy],
              [wx + ww, wy, wx + ww, wy + wh],
              [wx + ww, wy + wh, wx, wy + wh],
              [wx, wy + wh, wx, wy],
            ],
            closed: true,
          },
        ],
        [],
        `SR:${strokeStyle}`,
      );
    },
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    buf,
    subW,
    subH,
    getPixelRgb: (px: number, py: number): Rgb => {
      const idx = (py * subW + px) * 3;
      return { r: buf[idx] ?? 0, g: buf[idx + 1] ?? 0, b: buf[idx + 2] ?? 0 };
    },
    getBoxRgb: (bx: number, by: number, box: number): Rgb => {
      let r = 0;
      let g = 0;
      let b = 0;
      const x0 = bx * box;
      const y0 = by * box;
      for (let dy = 0; dy < box; dy += 1) {
        for (let dx = 0; dx < box; dx += 1) {
          const idx = ((y0 + dy) * subW + (x0 + dx)) * 3;
          r += buf[idx] ?? 0;
          g += buf[idx + 1] ?? 0;
          b += buf[idx + 2] ?? 0;
        }
      }
      const inv = 1 / (box * box);
      return { r: r * inv, g: g * inv, b: b * inv };
    },
    getPixelHistory: (px: number, py: number): readonly string[] => hist[py * subW + px] ?? [],
  };
}

function createStyleRecorder(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly styles: string[];
  readonly getSaveDepth: () => number;
} {
  const styles: string[] = [];
  let saveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  const mock = {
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
    },
    restore() {
      saveDepth -= 1;
    },
    translate() {},
    scale() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    rect() {},
    arc() {},
    setLineDash() {},
    getLineDash() {
      return [];
    },
    fillRect() {
      styles.push(fillStyle);
    },
    strokeRect() {
      styles.push(strokeStyle);
    },
    fill() {
      styles.push(fillStyle);
    },
    stroke() {
      styles.push(strokeStyle);
    },
  };
  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    styles,
    getSaveDepth: () => saveDepth,
  };
}

describe('Commit 208P-Themes Closure — R63 [63.3] + R64 [64.2 / 64.3 / 64.5]', () => {
  it('1. [R63.3] closes 1F courtyard outer chamfer bevel double-stack to strict disjoint wallTrimSubtle@0.015 + wallTrimStrong@0.008 clearing maxL4(N/P/D/T) <= 0.022 & 20-FG N/P/D/T CR >= 4.5:1 on bare floorWash and 24% slate-tinted slabs', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const oldSubtle = withAlpha(p1.wallTrimSubtle, 0.54);
    const oldStrong = withAlpha(p1.wallTrimStrong, 0.34);
    const newSubtle = withAlpha(p1.wallTrimSubtle, 0.015);
    const newStrong = withAlpha(p1.wallTrimStrong, 0.008);

    // Must not collide with any existing 1F lozenge / corridor / plinth tokens
    const existing1fTokens = new Set<string>([
      withAlpha(p1.wallTrimSubtle, 0.09), // lozenge slate
      withAlpha(p1.wallTrimStrong, 0.03), // lozenge bevel
      withAlpha(p1.wallTrimStrong, 0.05), // corridor rail
      withAlpha(p1.wallTrimStrong, 0.04), // corridor V1 bevel
      withAlpha(p1.wallTrimSubtle, 0.14), // corridor rail subtle
      withAlpha(p1.wallTrimSubtle, 0.32), // plinth terrace bevel
      withAlpha(p1.wallTrimStrong, 0.16), // plinth plaque bevel
      withAlpha(p1.wallTrimSubtle, 0.36), // plinth pin head
    ]);
    expect(existing1fTokens.has(newSubtle)).toBe(false);
    expect(existing1fTokens.has(newStrong)).toBe(false);

    let sawNewSubtle = false;
    let sawNewStrong = false;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createStyleRecorder();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.styles.includes(oldSubtle), `1F room (${gx},${gy}) retires old 0.54 bevel`).toBe(false);
        expect(rec.styles.includes(oldStrong), `1F room (${gx},${gy}) retires old 0.34 bevel`).toBe(false);
        if (rec.styles.includes(newSubtle)) sawNewSubtle = true;
        if (rec.styles.includes(newStrong)) sawNewStrong = true;
      }
    }
    expect(sawNewSubtle && sawNewStrong).toBe(true);

    // Analytical photometry over BOTH bare floorWash AND 24% slate-tinted floorWash + wallCap@0.14
    const fgs1 = getAll20Foregrounds(p1.wallRimColor);
    const wallCap1L = relativeLuminance(p1.wallCap);
    const fw1 = hexToRgb(p1.floorWash);
    const fw1Tint = blendRgb(hexToRgb(p1.wallCap), fw1, 0.14);
    const sub1 = hexToRgb(p1.wallTrimSubtle);
    const str1 = hexToRgb(p1.wallTrimStrong);

    for (const [subName, subRgb] of [
      ['floorWash', fw1],
      ['floorWash+wallCap@0.14', fw1Tint],
    ] as const) {
      const stacked = blendRgb(str1, blendRgb(sub1, subRgb, 0.015), 0.008);
      const ml = maxLum4(stacked);
      const cr20 = minContrast20(stacked, fgs1);
      expect(ml.maxL, `1F outer bevel over ${subName} maxL4=${ml.maxL.toFixed(5)}[${ml.mode}] <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(ml.maxL, `1F outer bevel over ${subName} maxL4 < wallCap`).toBeLessThan(wallCap1L);
      expect(
        cr20.minCr,
        `1F outer bevel over ${subName} minCR20=${cr20.minCr.toFixed(3)} (${cr20.worstDetail}) >= 4.50`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('2. [R64.2 + Commit 222 R1] trims 2F overlapping room/plaque/corridor strokes (3-way disjoint, clearing bare <= 0.016, Veil@0.74+ATMO3 & Veil@0.28+ATMO3 L <= 0.022 & CR >= 4.50 across N/P/D/T & size >= 16) and cleans 2F wall-cap v1 dead backing + cornice highlight', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const fgs2 = getAll20Foregrounds(p2.wallRimColor);
    const wallCap2L = relativeLuminance(p2.wallCap);
    const veilCold = hexToRgb(STELE_JADE_VEIL_COLD);
    const mistRib = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFil = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const accMid2 = hexToRgb(p2.accentMid);

    const applyAtmo3NoVig = (bg: Rgb): Rgb =>
      blendRgb(accMid2, blendRgb(mistFil, blendRgb(mistRib, bg, 0.065), 0.016), 0.024);
    const applyAtmo3Vig = (bg: Rgb): Rgb => blendRgb(accMid2, applyAtmo3NoVig(bg), 0.035);

    // 2a. Pixel-level sweep across 8x8 2F rooms + 16H + 16V 2F corridors at sizes [16, 23, 24, 32, 48, 64]
    const trimStrRgb = hexToRgb(p2.wallTrimStrong);
    const trimSubRgb = hexToRgb(p2.wallTrimSubtle);
    const trimStrPref = `rgba(${trimStrRgb.r}, ${trimStrRgb.g}, ${trimStrRgb.b},`;
    const trimSubPref = `rgba(${trimSubRgb.r}, ${trimSubRgb.g}, ${trimSubRgb.b},`;
    const isTrimRgba = (s: string): boolean => s.startsWith(trimStrPref) || s.startsWith(trimSubPref);
    const plaqueFill = withAlpha(p2.floorWash, 0.84);

    const plainRoomTrim = new Set<string>();
    const plaqueOnlyTrim = new Set<string>();
    const corrTrim = new Set<string>();

    const roomCoords: Array<readonly [number, number]> = [];
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        roomCoords.push([gx, gy]);
      }
    }
    // R3 P1-3 worst-case 20x20 + negative 2F room tiles (miter corner + crack lip + lichen tuft)
    for (const extra of [
      [7, 11],
      [9, 13],
      [12, 13],
      [15, 19],
      [17, 1],
      [19, 3],
      [-5, -5],
    ] as const) {
      roomCoords.push(extra);
    }
    const hCorrCoords: Array<readonly [number, number]> = Array.from({ length: 16 }, (_, i) => [4 + i, 3] as const);
    const vCorrCoords: Array<readonly [number, number]> = Array.from({ length: 16 }, (_, i) => [3, 4 + i] as const);

    // Collect 3-way token sets across [16, 23, 24, 32, 48, 64] (zero collisions at any LOD size)
    for (const tokSz of [16, 23, 24, 32, 48, 64] as const) {
      for (const [gx, gy] of roomCoords) {
        const rec = createStyleRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, tokSz, 'none');
        expect(rec.styles.includes(withAlpha(p2.wallTrimSubtle, 0.012)), '2F room retires old 0.012 bevel').toBe(false);
        expect(rec.styles.includes(withAlpha('#506E5A', 0.003)), '2F room retires old 0.003 bright04').toBe(false);
        if (!rec.styles.includes(plaqueFill)) {
          for (const s of rec.styles) if (isTrimRgba(s)) plainRoomTrim.add(s);
        }
      }
      for (const [gx, gy] of roomCoords) {
        const rec = createStyleRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, tokSz, 'none');
        if (!rec.styles.includes(plaqueFill)) continue;
        for (const s of rec.styles) {
          if (isTrimRgba(s) && !plainRoomTrim.has(s)) plaqueOnlyTrim.add(s);
        }
      }
      for (const [axis, coords] of [
        ['horizontal', hCorrCoords],
        ['vertical', vCorrCoords],
      ] as const) {
        for (const [gx, gy] of coords) {
          const rec = createStyleRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, tokSz, axis);
          for (const s of rec.styles) if (isTrimRgba(s)) corrTrim.add(s);
        }
      }
    }

    // 3-way mutual disjointness across Rooms / Plaques (size=3) / Corridors
    expect(plainRoomTrim.size).toBeGreaterThanOrEqual(2);
    expect(plaqueOnlyTrim.size).toBe(3);
    expect(corrTrim.size).toBeGreaterThanOrEqual(6);
    for (const tok of plainRoomTrim) {
      expect(plaqueOnlyTrim.has(tok), `2F Room trim ${tok} disjoint from Plaque`).toBe(false);
      expect(corrTrim.has(tok), `2F Room trim ${tok} disjoint from Corridor`).toBe(false);
    }
    for (const tok of plaqueOnlyTrim) {
      expect(corrTrim.has(tok), `2F Plaque trim ${tok} disjoint from Corridor`).toBe(false);
    }

    // Exact pixel rasterizer audit across [16, 23, 24, 32, 48, 64] (unconditional O(1) minFgLum4 check on every pixel)
    const minFg2 = precomputeMinFgLum4(fgs2);
    const applyV74VigRgb = (r: number, g: number, b: number): readonly [number, number, number] => {
      const r1 = veilCold.r * 0.74 + r * 0.26;
      const g1 = veilCold.g * 0.74 + g * 0.26;
      const b1 = veilCold.b * 0.74 + b * 0.26;
      const r2 = mistRib.r * 0.065 + r1 * 0.935;
      const g2 = mistRib.g * 0.065 + g1 * 0.935;
      const b2 = mistRib.b * 0.065 + b1 * 0.935;
      const r3 = mistFil.r * 0.016 + r2 * 0.984;
      const g3 = mistFil.g * 0.016 + g2 * 0.984;
      const b3 = mistFil.b * 0.016 + b2 * 0.984;
      const r4 = accMid2.r * 0.024 + r3 * 0.976;
      const g4 = accMid2.g * 0.024 + g3 * 0.976;
      const b4 = accMid2.b * 0.024 + b3 * 0.976;
      return [
        accMid2.r * 0.035 + r4 * 0.965,
        accMid2.g * 0.035 + g4 * 0.965,
        accMid2.b * 0.035 + b4 * 0.965,
      ];
    };
    const applyV28NoVigRgb = (r: number, g: number, b: number): readonly [number, number, number] => {
      const r1 = veilCold.r * 0.28 + r * 0.72;
      const g1 = veilCold.g * 0.28 + g * 0.72;
      const b1 = veilCold.b * 0.28 + b * 0.72;
      const r2 = mistRib.r * 0.065 + r1 * 0.935;
      const g2 = mistRib.g * 0.065 + g1 * 0.935;
      const b2 = mistRib.b * 0.065 + b1 * 0.935;
      const r3 = mistFil.r * 0.016 + r2 * 0.984;
      const g3 = mistFil.g * 0.016 + g2 * 0.984;
      const b3 = mistFil.b * 0.016 + b2 * 0.984;
      return [
        accMid2.r * 0.024 + r3 * 0.976,
        accMid2.g * 0.024 + g3 * 0.976,
        accMid2.b * 0.024 + b3 * 0.976,
      ];
    };
    const applyV28VigRgb = (r: number, g: number, b: number): readonly [number, number, number] => {
      const [r4, g4, b4] = applyV28NoVigRgb(r, g, b);
      return [
        accMid2.r * 0.035 + r4 * 0.965,
        accMid2.g * 0.035 + g4 * 0.965,
        accMid2.b * 0.035 + b4 * 0.965,
      ];
    };

    for (const [axis, coords] of [
      ['none', roomCoords],
      ['horizontal', hCorrCoords],
      ['vertical', vCorrCoords],
    ] as readonly (readonly [CorridorAxis, readonly (readonly [number, number])[]])[]) {
      let maxBareL = 0;
      let maxV74LN = 0;
      let minV74Cr = Number.POSITIVE_INFINITY;
      let maxV28NoVigL = 0;
      let minV28NoVigCr = Number.POSITIVE_INFINITY;
      let maxV28VigLN = 0;
      let minV28VigCr = Number.POSITIVE_INFINITY;
      let worstDesc = '';

      for (const sz of [16, 23, 24, 32, 48, 64] as const) {
        for (const [gx, gy] of coords) {
          const rast = createExactRasterCtx(sz, sz);
          drawThemedFloorSurface(rast.ctx, theme2, gx, gy, 0, 0, sz, axis);
          const buf = rast.buf;
          for (let py = 0; py < sz; py += 1) {
            for (let px = 0; px < sz; px += 1) {
              const idx = (py * sz + px) * 3;
              const r = buf[idx] ?? 0;
              const g = buf[idx + 1] ?? 0;
              const b = buf[idx + 2] ?? 0;
              const bare = evalSurf4Fast(r, g, b, minFg2);
              if (bare.maxL > maxBareL) {
                maxBareL = bare.maxL;
                worstDesc = `F2 ${axis} @sz=${sz} (${gx},${gy})px(${px},${py}) hist=${rast.getPixelHistory(px, py).join(' -> ')}`;
              }
              const [r74, g74, b74] = applyV74VigRgb(r, g, b);
              const e74 = evalSurf4Fast(r74, g74, b74, minFg2);
              if (e74.lN > maxV74LN) maxV74LN = e74.lN;
              if (e74.minCr < minV74Cr) minV74Cr = e74.minCr;

              const [r28, g28, b28] = applyV28NoVigRgb(r, g, b);
              const e28 = evalSurf4Fast(r28, g28, b28, minFg2);
              if (e28.maxL > maxV28NoVigL) maxV28NoVigL = e28.maxL;
              if (e28.minCr < minV28NoVigCr) minV28NoVigCr = e28.minCr;

              const [r28v, g28v, b28v] = applyV28VigRgb(r, g, b);
              const e28v = evalSurf4Fast(r28v, g28v, b28v, minFg2);
              if (e28v.lN > maxV28VigLN) maxV28VigLN = e28v.lN;
              if (e28v.minCr < minV28VigCr) minV28VigCr = e28v.minCr;
            }
          }
        }
      }

      expect(maxBareL, `2F ${axis} bare maxL=${maxBareL.toFixed(5)} <= 0.016 (${worstDesc})`).toBeLessThanOrEqual(0.016);
      expect(maxBareL).toBeLessThan(wallCap2L);
      expect(maxV74LN, `2F ${axis} Veil@0.74+ATMO3+vig L_N=${maxV74LN.toFixed(5)} <= 0.022 (${worstDesc})`).toBeLessThanOrEqual(0.022);
      expect(minV74Cr, `2F ${axis} Veil@0.74+ATMO3+vig minCR20=${minV74Cr.toFixed(3)} >= 4.50 (${worstDesc})`).toBeGreaterThanOrEqual(4.5);
      expect(maxV28NoVigL, `2F ${axis} Veil@0.28+3L maxL(N/P/D/T)=${maxV28NoVigL.toFixed(5)} <= 0.022 (${worstDesc})`).toBeLessThanOrEqual(0.022);
      expect(minV28NoVigCr, `2F ${axis} Veil@0.28+3L minCR20=${minV28NoVigCr.toFixed(3)} >= 4.50 (${worstDesc})`).toBeGreaterThanOrEqual(4.5);
      expect(maxV28VigLN, `2F ${axis} Veil@0.28+3L+vig L_N=${maxV28VigLN.toFixed(5)} <= 0.022 (${worstDesc})`).toBeLessThanOrEqual(0.022);
      expect(minV28VigCr, `2F ${axis} Veil@0.28+3L+vig minCR20=${minV28VigCr.toFixed(3)} >= 4.50 (${worstDesc})`).toBeGreaterThanOrEqual(4.5);
    }

    // 2a-i. FULL-GRID 4x4 SSAA (DPR4, DPR2, DPR1) + exact lineJoin='miter' unconditional check
    //       across [16, 23, 24, 32, 48, 54, 64] covering ALL 8x8 + worst-case 20x20/neg 2F rooms + 16H/16V corridors
    for (const [axis, coords] of [
      ['none', roomCoords],
      ['horizontal', hCorrCoords],
      ['vertical', vCorrCoords],
    ] as readonly (readonly [CorridorAxis, readonly (readonly [number, number])[]])[]) {
      let maxN4 = 0;
      let minCr4 = Number.POSITIVE_INFINITY;
      let maxN2 = 0;
      let minCr2 = Number.POSITIVE_INFINITY;
      let maxN1 = 0;
      let minCr1 = Number.POSITIVE_INFINITY;
      let ssWorst = '';

      for (const sz of [16, 23, 24, 32, 48, 54, 64] as const) {
        for (const [gx, gy] of coords) {
          const ssRast = createExactRasterCtx(sz, sz, 4);
          drawThemedFloorSurface(ssRast.ctx, theme2, gx, gy, 0, 0, sz, axis);
          const buf = ssRast.buf;
          const subW = ssRast.subW;
          const subH = ssRast.subH;
          for (let py = 0; py < subH; py += 1) {
            const rowOff = py * subW;
            for (let px = 0; px < subW; px += 1) {
              const idx = (rowOff + px) * 3;
              const [vr, vg, vb] = applyV28VigRgb(buf[idx] ?? 0, buf[idx + 1] ?? 0, buf[idx + 2] ?? 0);
              const ev = evalSurf4Fast(vr, vg, vb, minFg2);
              if (ev.lN > maxN4) maxN4 = ev.lN;
              if (ev.minCr < minCr4) {
                minCr4 = ev.minCr;
                ssWorst = `F2 ${axis} @sz=${sz} (${gx},${gy}) sub(${px},${py}) lN=${ev.lN.toFixed(5)} CR=${ev.minCr.toFixed(3)}`;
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
              const [vr, vg, vb] = applyV28VigRgb(r, g, b);
              const ev = evalSurf4Fast(vr, vg, vb, minFg2);
              if (ev.lN > maxN2) maxN2 = ev.lN;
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
              const [vr, vg, vb] = applyV28VigRgb(r * 0.0625, g * 0.0625, b * 0.0625);
              const ev = evalSurf4Fast(vr, vg, vb, minFg2);
              if (ev.lN > maxN1) maxN1 = ev.lN;
              if (ev.minCr < minCr1) minCr1 = ev.minCr;
            }
          }
        }
      }

      expect(maxN4, `2F 4x4 SSAA ${axis} DPR4 L_N=${maxN4.toFixed(5)} <= 0.022 (${ssWorst})`).toBeLessThanOrEqual(0.022);
      expect(minCr4, `2F 4x4 SSAA ${axis} DPR4 minCR20=${minCr4.toFixed(3)} >= 4.50 (${ssWorst})`).toBeGreaterThanOrEqual(4.5);
      expect(maxN2, `2F 4x4 SSAA ${axis} DPR2 L_N=${maxN2.toFixed(5)} <= 0.022 (${ssWorst})`).toBeLessThanOrEqual(0.022);
      expect(minCr2, `2F 4x4 SSAA ${axis} DPR2 minCR20=${minCr2.toFixed(3)} >= 4.50 (${ssWorst})`).toBeGreaterThanOrEqual(4.5);
      expect(maxN1, `2F 4x4 SSAA ${axis} DPR1 L_N=${maxN1.toFixed(5)} <= 0.022 (${ssWorst})`).toBeLessThanOrEqual(0.022);
      expect(minCr1, `2F 4x4 SSAA ${axis} DPR1 minCR20=${minCr1.toFixed(3)} >= 4.50 (${ssWorst})`).toBeGreaterThanOrEqual(4.5);
    }

    // 2a-i-b. Targeted [R3 P1-3] + [R4 P2-1] miter-corner regression lock at intermediate sizes [18, 22] on worst 2F room tiles
    for (const sz of [18, 22] as const) {
      for (const [gx, gy] of [
        [5, 5],
        [7, 11],
        [15, 19],
        [17, 1],
        [19, 3],
        [-16, -12],
      ] as const) {
        const ssRast = createExactRasterCtx(sz, sz, 4);
        drawThemedFloorSurface(ssRast.ctx, theme2, gx, gy, 0, 0, sz, 'none');
        const buf = ssRast.buf;
        for (let p = 0; p < ssRast.subW * ssRast.subH; p += 1) {
          const idx = p * 3;
          const [vr, vg, vb] = applyV28VigRgb(buf[idx] ?? 0, buf[idx + 1] ?? 0, buf[idx + 2] ?? 0);
          const ev = evalSurf4Fast(vr, vg, vb, minFg2);
          expect(ev.lN, `2F R3 P1-3 (${gx},${gy})@${sz} DPR4 L_N <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(ev.minCr, `2F R3 P1-3 (${gx},${gy})@${sz} DPR4 minCR20=${ev.minCr.toFixed(4)} >= 4.50`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 2a-ii. Explicit analytical [61.1] + Commit 222 R1 + [R3 P1-3] crossing closure under bare, Veil@0.74+3L+vig,
    //        Veil@0.28+3L, and Veil@0.28+3L+vig (true 3-stroke plaqueTripleCross, v0CrossCel, v0CrossFw, stack8Cel, plainBezel, miterCrackLichen)
    const cel2Rgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon);
    const fb2Rgb = hexToRgb(p2.floorBase);
    const wash2Rgb = hexToRgb(p2.floorWash);
    const wash98Rgb = blendRgb(wash2Rgb, fb2Rgb, 0.98);
    const mossDark = hexToRgb('#1C2C21');
    const mossMid = hexToRgb('#314939');
    const mossBright = hexToRgb('#506E5A');
    const plaqueTripleCel = blendRgb(
      trimStrRgb,
      blendRgb(trimStrRgb, blendRgb(trimSubRgb, blendRgb(wash2Rgb, cel2Rgb, 0.84), 0.006), 0.006),
      0.005,
    );
    const plaqueTripleWash = blendRgb(
      trimStrRgb,
      blendRgb(trimStrRgb, blendRgb(trimSubRgb, wash2Rgb, 0.006), 0.006),
      0.005,
    );
    const v0CrossCel = blendRgb(trimStrRgb, blendRgb(trimSubRgb, cel2Rgb, 0.037), 0.001);
    const v0CrossFw = blendRgb(trimStrRgb, blendRgb(trimSubRgb, wash2Rgb, 0.037), 0.001);
    const plainBezelCel = blendRgb(trimSubRgb, cel2Rgb, 0.01);
    let stack8Cel = blendRgb(mossDark, cel2Rgb, 0.018);
    stack8Cel = blendRgb(mossMid, stack8Cel, 0.005);
    stack8Cel = blendRgb(mossDark, stack8Cel, 0.014);
    stack8Cel = blendRgb(mossMid, stack8Cel, 0.006);
    stack8Cel = blendRgb(mossBright, stack8Cel, 0.002);
    stack8Cel = blendRgb(mossDark, stack8Cel, 0.01);
    stack8Cel = blendRgb(mossMid, stack8Cel, 0.004);
    stack8Cel = blendRgb(mossBright, stack8Cel, 0.001);
    // [R3 P1-3] Miter corner (bevel@0.006 + innerLip@0.006 + crackLip@0.006 + dark12@0.010 + mid04@0.004 + bright04@0.002)
    let miterCrackLichenWash98 = blendRgb(trimSubRgb, wash98Rgb, 0.006);
    miterCrackLichenWash98 = blendRgb(trimStrRgb, miterCrackLichenWash98, 0.006);
    miterCrackLichenWash98 = blendRgb(trimStrRgb, miterCrackLichenWash98, 0.006);
    miterCrackLichenWash98 = blendRgb(mossDark, miterCrackLichenWash98, 0.01);
    miterCrackLichenWash98 = blendRgb(mossMid, miterCrackLichenWash98, 0.004);
    miterCrackLichenWash98 = blendRgb(mossBright, miterCrackLichenWash98, 0.002);
    let miterCrackLichenCel = blendRgb(trimSubRgb, cel2Rgb, 0.006);
    miterCrackLichenCel = blendRgb(trimStrRgb, miterCrackLichenCel, 0.006);
    miterCrackLichenCel = blendRgb(mossDark, miterCrackLichenCel, 0.014);
    miterCrackLichenCel = blendRgb(trimStrRgb, miterCrackLichenCel, 0.006);
    miterCrackLichenCel = blendRgb(mossBright, miterCrackLichenCel, 0.002);
    // [R4 P2-1] qx=0,qy=0 small-tile nwChamfer@0.007 + cornerGroove@0.008 + lichen stacks over wash98
    let nwCornerDoubleMid = blendRgb(trimStrRgb, wash98Rgb, 0.007);
    nwCornerDoubleMid = blendRgb(trimStrRgb, nwCornerDoubleMid, 0.008);
    nwCornerDoubleMid = blendRgb(mossMid, nwCornerDoubleMid, 0.004);
    nwCornerDoubleMid = blendRgb(mossMid, nwCornerDoubleMid, 0.004);
    let nwCorner5Layer = blendRgb(trimStrRgb, wash98Rgb, 0.007);
    nwCorner5Layer = blendRgb(trimStrRgb, nwCorner5Layer, 0.008);
    nwCorner5Layer = blendRgb(mossDark, nwCorner5Layer, 0.01);
    nwCorner5Layer = blendRgb(mossMid, nwCorner5Layer, 0.004);
    nwCorner5Layer = blendRgb(mossBright, nwCorner5Layer, 0.002);

    for (const [label, surf] of [
      ['plaqueTriple(cel)', plaqueTripleCel],
      ['plaqueTriple(wash)', plaqueTripleWash],
      ['v0CrossCel', v0CrossCel],
      ['v0CrossFw', v0CrossFw],
      ['stack8Cel', stack8Cel],
      ['plainBezel(cel)', plainBezelCel],
      ['miterCrackLichen(wash98)', miterCrackLichenWash98],
      ['miterCrackLichen(cel)', miterCrackLichenCel],
      ['nwCornerDoubleMid(wash98)', nwCornerDoubleMid],
      ['nwCorner5Layer(wash98)', nwCorner5Layer],
    ] as const) {
      expect(maxLum4(surf).maxL, `2F ${label} bare maxL <= 0.016`).toBeLessThanOrEqual(0.016);
      const v74 = applyAtmo3Vig(blendRgb(veilCold, surf, 0.74));
      expect(rgbLuminance(v74), `2F ${label} Veil@0.74+3L+vig L_N <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(minContrast20(v74, fgs2).minCr, `2F ${label} Veil@0.74+3L+vig minCR20 >= 4.50`).toBeGreaterThanOrEqual(4.5);
      const v28 = applyAtmo3NoVig(blendRgb(veilCold, surf, 0.28));
      expect(maxLum4(v28).maxL, `2F ${label} Veil@0.28+3L maxL(N/P/D/T) <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(minContrast20(v28, fgs2).minCr, `2F ${label} Veil@0.28+3L minCR20 >= 4.50`).toBeGreaterThanOrEqual(4.5);
      const v28v = applyAtmo3Vig(blendRgb(veilCold, surf, 0.28));
      expect(rgbLuminance(v28v), `2F ${label} Veil@0.28+3L+vig L_N <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(minContrast20(v28v, fgs2).minCr, `2F ${label} Veil@0.28+3L+vig minCR20 >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }

    // 2b. 2F Wall-cap v1: remove dead wallShadowInk@0.42 fill under opaque wallCeladonPlaque (#135243)
    //     and cap wallTrimStrong cornice highlight <= 0.48 keeping wallRimColor CR >= 3.2:1 across N/P/D/T
    const v1Rec = createStyleRecorder();
    drawThemedWallCapRelief(v1Rec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);
    expect(v1Rec.getSaveDepth()).toBe(0);
    const deadBacking = withAlpha(p2.wallShadowInk, 0.42);
    const oldCornice = withAlpha(p2.wallTrimStrong, 0.68);
    expect(v1Rec.styles.includes(deadBacking), '2F wall-cap v1 must remove dead wallShadowInk@0.42 fill').toBe(false);
    expect(v1Rec.styles[0], '2F wall-cap v1 starts directly with opaque wallCeladonPlaque').toBe(
      STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque,
    );
    expect(v1Rec.styles.includes(oldCornice), '2F wall-cap v1 must retire wallTrimStrong@0.68 cornice').toBe(false);

    const corniceStyle = v1Rec.styles.find((s) => s.startsWith(trimStrPref));
    expect(corniceStyle, '2F wall-cap v1 must emit capped wallTrimStrong cornice highlight').toBeDefined();
    if (corniceStyle !== undefined) {
      const parsedCornice = parseColor(corniceStyle);
      expect(parsedCornice).not.toBeNull();
      if (parsedCornice !== null) {
        expect(parsedCornice.a, `2F wall-cap v1 cornice alpha=${parsedCornice.a} <= 0.48`).toBeLessThanOrEqual(0.48);
        const plaqueRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque);
        const rimRgb = hexToRgb(p2.wallRimColor);
        const overPlaque = blendRgb(parsedCornice, plaqueRgb, parsedCornice.a);
        const crN = lumContrast(rgbLuminance(rimRgb), rgbLuminance(overPlaque));
        expect(crN, `2F wall-cap v1 cornice vs wallRim [Normal] CR=${crN.toFixed(3)} >= 3.2`).toBeGreaterThanOrEqual(3.2);
        for (const [mName, mat] of CVD_MODES) {
          const crC = lumContrast(cvdLuminance(rimRgb, mat), cvdLuminance(overPlaque, mat));
          expect(crC, `2F wall-cap v1 cornice vs wallRim [${mName}] CR=${crC.toFixed(3)} >= 3.2`).toBeGreaterThanOrEqual(3.2);
        }
      }
    }
  });

  it('3. [R64.3 + R3 P1-1/P1-2] closes ALL bare Machado CVD WCAG 2.1 AA (< 4.5:1) & L > 0.022 breaches across 4F & 5F rooms (including worst-case 20x20 + negative coords) and corridors across sizes [16, 23, 24, 32, 48, 64] (unconditional DPR1 + full-grid 4x4 SSAA DPR4/DPR2/DPR1 + exact miter)', () => {
    const baseRoomCoords: Array<readonly [number, number]> = [];
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        baseRoomCoords.push([gx, gy]);
      }
    }
    const extraRoomCoordsByFloor: Readonly<Record<4 | 5, readonly (readonly [number, number])[]>> = {
      4: [
        [8, 4],
        [11, 5],
        [13, 5],
        [19, 3],
        [43, 6],
        [6, 21],
        [43, 22],
        [6, -7],
        [-8, -6],
      ],
      5: [
        [14, 9],
        [5, 15],
        [7, 14],
        [19, 5],
        [11, 19],
        [17, 0],
        [16, 6],
        [37, 23],
        [20, 33],
        [39, 35],
        [-6, 27],
        [-4, -3],
        [-7, -5],
      ],
    };
    const hCorrCoords: Array<readonly [number, number]> = Array.from({ length: 20 }, (_, i) => [4 + i, 3] as const);
    const vCorrCoords: Array<readonly [number, number]> = Array.from({ length: 20 }, (_, i) => [3, 4 + i] as const);

    for (const floor of [4, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const fgs = getAll20Foregrounds(theme.palette.wallRimColor);
      const minFg = precomputeMinFgLum4(fgs);
      const wallCapL = relativeLuminance(theme.palette.wallCap);
      const roomCoords: Array<readonly [number, number]> = [...baseRoomCoords, ...extraRoomCoordsByFloor[floor]];

      for (const [axis, coords] of [
        ['none', roomCoords],
        ['horizontal', hCorrCoords],
        ['vertical', vCorrCoords],
      ] as readonly (readonly [CorridorAxis, readonly (readonly [number, number])[]])[]) {
        let worstL = 0;
        let worstCr = Number.POSITIVE_INFINITY;
        let breachCount = 0;
        let worstInfo = '';

        for (const sz of [16, 23, 24, 32, 48, 64] as const) {
          for (const [gx, gy] of coords) {
            const rast = createExactRasterCtx(sz, sz);
            drawThemedFloorSurface(rast.ctx, theme, gx, gy, 0, 0, sz, axis);
            const buf = rast.buf;
            for (let py = 0; py < sz; py += 1) {
              const rowOff = py * sz;
              for (let px = 0; px < sz; px += 1) {
                const idx = (rowOff + px) * 3;
                const ev = evalSurf4Fast(buf[idx] ?? 0, buf[idx + 1] ?? 0, buf[idx + 2] ?? 0, minFg);
                if (ev.maxL > 0.022 || ev.minCr < 4.5) {
                  breachCount += 1;
                }
                if (ev.minCr < worstCr) {
                  worstCr = ev.minCr;
                }
                if (ev.maxL > worstL) {
                  worstL = ev.maxL;
                  worstInfo = `F${floor} ${axis} @sz=${sz} (${gx},${gy})px(${px},${py}) maxL=${ev.maxL.toFixed(5)}[${ev.mode}] CR=${ev.minCr.toFixed(3)} hist=${rast.getPixelHistory(px, py).join(' -> ')}`;
                }
              }
            }
          }
        }

        // FULL-GRID Exact 4x4 SSAA (DPR4, DPR2, DPR1) + exact miter unconditional sweep on BOTH rooms
        // (8x8 + worst-case 20x20/negative tiles) AND H/V corridors (20H/20V) across [16, 23, 24, 32, 48, 64]!
        let ssMax4 = 0;
        let ssMinCr4 = Number.POSITIVE_INFINITY;
        let ssMax2 = 0;
        let ssMinCr2 = Number.POSITIVE_INFINITY;
        let ssMax1 = 0;
        let ssMinCr1 = Number.POSITIVE_INFINITY;
        let ssBreach4 = 0;
        let ssBreach2 = 0;
        let ssBreach1 = 0;
        let ssWorst = '';

        for (const ssSz of [16, 23, 24, 32, 48, 64] as const) {
          for (const [sgx, sgy] of coords) {
            const ssRast = createExactRasterCtx(ssSz, ssSz, 4);
            drawThemedFloorSurface(ssRast.ctx, theme, sgx, sgy, 0, 0, ssSz, axis);
            const buf = ssRast.buf;
            const subW = ssRast.subW;
            const subH = ssRast.subH;
            for (let py = 0; py < subH; py += 1) {
              const rowOff = py * subW;
              for (let px = 0; px < subW; px += 1) {
                const idx = (rowOff + px) * 3;
                const ev = evalSurf4Fast(buf[idx] ?? 0, buf[idx + 1] ?? 0, buf[idx + 2] ?? 0, minFg);
                if (ev.maxL > 0.022 || ev.minCr < 4.5) ssBreach4 += 1;
                if (ev.minCr < ssMinCr4) ssMinCr4 = ev.minCr;
                if (ev.maxL > ssMax4) {
                  ssMax4 = ev.maxL;
                  ssWorst = `F${floor} ${axis} @sz=${ssSz} (${sgx},${sgy}) sub(${px},${py}) maxL=${ev.maxL.toFixed(5)}[${ev.mode}] CR=${ev.minCr.toFixed(3)}`;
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
                if (ev.maxL > 0.022 || ev.minCr < 4.5) ssBreach2 += 1;
                if (ev.maxL > ssMax2) ssMax2 = ev.maxL;
                if (ev.minCr < ssMinCr2) ssMinCr2 = ev.minCr;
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
                if (ev.maxL > 0.022 || ev.minCr < 4.5) ssBreach1 += 1;
                if (ev.maxL > ssMax1) ssMax1 = ev.maxL;
                if (ev.minCr < ssMinCr1) ssMinCr1 = ev.minCr;
              }
            }
          }
        }

        expect(breachCount, `F${floor} ${axis} must have 0 bare DPR1 pixel breaches (worst: ${worstInfo})`).toBe(0);
        expect(worstL, `F${floor} ${axis} bare maxL <= 0.022 (${worstInfo})`).toBeLessThanOrEqual(0.022);
        expect(worstL, `F${floor} ${axis} bare maxL < wallCap (${worstInfo})`).toBeLessThan(wallCapL);
        expect(worstCr, `F${floor} ${axis} bare minCR20 >= 4.50 (${worstInfo})`).toBeGreaterThanOrEqual(4.5);

        expect(ssBreach4, `F${floor} ${axis} 4x4 SSAA DPR4 0 breaches (${ssWorst})`).toBe(0);
        expect(ssMax4, `F${floor} ${axis} 4x4 SSAA DPR4 maxL <= 0.022 (${ssWorst})`).toBeLessThanOrEqual(0.022);
        expect(ssMax4, `F${floor} ${axis} 4x4 SSAA DPR4 maxL < wallCap (${ssWorst})`).toBeLessThan(wallCapL);
        expect(ssMinCr4, `F${floor} ${axis} 4x4 SSAA DPR4 minCR20 >= 4.50 (${ssWorst})`).toBeGreaterThanOrEqual(4.5);

        expect(ssBreach2, `F${floor} ${axis} 4x4 SSAA DPR2 0 breaches (${ssWorst})`).toBe(0);
        expect(ssMax2, `F${floor} ${axis} 4x4 SSAA DPR2 maxL <= 0.022 (${ssWorst})`).toBeLessThanOrEqual(0.022);
        expect(ssMinCr2, `F${floor} ${axis} 4x4 SSAA DPR2 minCR20 >= 4.50 (${ssWorst})`).toBeGreaterThanOrEqual(4.5);

        expect(ssBreach1, `F${floor} ${axis} 4x4 SSAA DPR1 0 breaches (${ssWorst})`).toBe(0);
        expect(ssMax1, `F${floor} ${axis} 4x4 SSAA DPR1 maxL <= 0.022 (${ssWorst})`).toBeLessThanOrEqual(0.022);
        expect(ssMinCr1, `F${floor} ${axis} 4x4 SSAA DPR1 minCR20 >= 4.50 (${ssWorst})`).toBeGreaterThanOrEqual(4.5);
      }
    }

    // 3b. [R3 P1-1 & P1-2] Analytical stack locks & token retirement/budget checks for 4F and 5F
    const p4 = FLOOR_THEMES[4].palette;
    const fgs4 = getAll20Foregrounds(p4.wallRimColor);
    const fb4 = hexToRgb(p4.floorBase);
    const fw4 = hexToRgb(p4.floorWash);
    const ci4 = hexToRgb(p4.crackInk);
    const sub4 = hexToRgb(p4.wallTrimSubtle);
    const ad4 = hexToRgb(p4.accentDark);
    const am4 = hexToRgb(p4.accentMid);
    const ab4 = hexToRgb(p4.accentBright);
    const wash4_56 = blendRgb(fw4, fb4, 0.56);
    const wash4_56_392 = blendRgb(fw4, wash4_56, 0.392);
    const basin4 = blendRgb(ci4, wash4_56, 0.62);
    const f4Stacks: readonly (readonly [string, Rgb])[] = [
      ['4F grateBar@0.36+seep(0.04,0.01)', blendRgb(ab4, blendRgb(ad4, blendRgb(sub4, basin4, 0.36), 0.04), 0.01)],
      ['4F splitWash+bevel@0.14+valveCatch@0.11', blendRgb(sub4, blendRgb(sub4, wash4_56_392, 0.14), 0.11)],
      ['4F splitWash+bevel@0.14+seamDamp(0.04,0.03)', blendRgb(am4, blendRgb(ad4, blendRgb(sub4, wash4_56_392, 0.14), 0.04), 0.03)],
      ['4F causeway+bevel@0.14+valveCatch@0.11', blendRgb(sub4, blendRgb(sub4, hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone), 0.14), 0.11)],
      ['4F sluiceBrass+bevel@0.14+valveCatch@0.11', blendRgb(sub4, blendRgb(sub4, hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass), 0.14), 0.11)],
    ];
    for (const [label, rgb] of f4Stacks) {
      const ml = maxLum4(rgb);
      const cr = minContrast20(rgb, fgs4);
      expect(ml.maxL, `[R3 P1-2] ${label} maxL4=${ml.maxL.toFixed(5)}[${ml.mode}] <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(cr.minCr, `[R3 P1-2] ${label} minCR20=${cr.minCr.toFixed(3)} >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }

    const p5 = FLOOR_THEMES[5].palette;
    const fgs5 = getAll20Foregrounds(p5.wallRimColor);
    const sub5 = hexToRgb(p5.wallTrimSubtle);
    const ab5 = hexToRgb(p5.accentBright);
    const ce5 = hexToRgb(PALETTE.clanEmber);
    const sSlate5 = hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate);
    const bGold5 = hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay);
    const f5Stacks: readonly (readonly [string, Rgb])[] = [
      ['5F sanctumSlate+ring@0.13+patina@0.06', blendRgb(sub5, blendRgb(sub5, sSlate5, 0.13), 0.06)],
      ['5F sanctumSlate+ring@0.13+crackLip@0.04', blendRgb(sub5, blendRgb(sub5, sSlate5, 0.13), 0.04)],
      ['5F sanctumSlate+ring@0.13+crackLip@0.04+patina@0.06', blendRgb(sub5, blendRgb(sub5, blendRgb(sub5, sSlate5, 0.13), 0.04), 0.06)],
      ['5F sanctumSlate+accentBright@0.03+crackLip@0.04+patina@0.06', blendRgb(sub5, blendRgb(sub5, blendRgb(ab5, sSlate5, 0.03), 0.04), 0.06)],
      ['5F sanctumSlate+clanEmber@0.03+crackLip@0.04+patina@0.06', blendRgb(sub5, blendRgb(sub5, blendRgb(ce5, sSlate5, 0.03), 0.04), 0.06)],
      ['5F bellGoldInlay+ring@0.13+patina@0.06', blendRgb(sub5, blendRgb(sub5, bGold5, 0.13), 0.06)],
      ['5F bellGoldInlay+ring@0.13+crackLip@0.04+patina@0.06', blendRgb(sub5, blendRgb(sub5, blendRgb(sub5, bGold5, 0.13), 0.04), 0.06)],
      ['5F bellGoldInlay+accentBright@0.03+crackLip@0.04+patina@0.06', blendRgb(sub5, blendRgb(sub5, blendRgb(ab5, bGold5, 0.03), 0.04), 0.06)],
    ];
    for (const [label, rgb] of f5Stacks) {
      const ml = maxLum4(rgb);
      const cr = minContrast20(rgb, fgs5);
      expect(ml.maxL, `[R3 P1-1] ${label} maxL4=${ml.maxL.toFixed(5)}[${ml.mode}] <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(cr.minCr, `[R3 P1-1] ${label} minCR20=${cr.minCr.toFixed(3)} >= 4.50`).toBeGreaterThanOrEqual(4.5);
    }

    // Verify 5F rgba budgets & retirement of old 0.22/0.12 tokens
    const f5CorrRgba = new Set<string>();
    const f5CombinedRgba = new Set<string>();
    for (const [gx, gy] of [...baseRoomCoords, ...extraRoomCoordsByFloor[5]]) {
      const rec = createStyleRecorder();
      drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, 48, 'none');
      expect(rec.styles.includes(withAlpha(p5.wallTrimSubtle, 0.22))).toBe(false);
      expect(rec.styles.includes(withAlpha(p5.wallTrimSubtle, 0.12))).toBe(false);
      expect(rec.styles.includes(withAlpha(p5.accentBright, 0.05))).toBe(false);
      expect(rec.styles.includes(withAlpha(PALETTE.clanEmber, 0.05))).toBe(false);
      for (const s of rec.styles) if (s.startsWith('rgba(')) f5CombinedRgba.add(s);
    }
    for (const [axis, coords] of [
      ['horizontal', hCorrCoords],
      ['vertical', vCorrCoords],
    ] as const) {
      for (const [gx, gy] of coords) {
        const rec = createStyleRecorder();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, 48, axis);
        expect(rec.styles.includes(withAlpha(p5.wallTrimSubtle, 0.22))).toBe(false);
        expect(rec.styles.includes(withAlpha(p5.wallTrimSubtle, 0.12))).toBe(false);
        for (const s of rec.styles) {
          if (s.startsWith('rgba(')) {
            f5CorrRgba.add(s);
            f5CombinedRgba.add(s);
          }
        }
      }
    }
    expect(f5CorrRgba.size, `5F corrRgba=${f5CorrRgba.size} <= 18`).toBeLessThanOrEqual(18);
    expect(f5CombinedRgba.size, `5F combinedRgba=${f5CombinedRgba.size} <= 22`).toBeLessThanOrEqual(22);
  });

  it('4. [R64.5] closes special-room bossPrimary Machado Deuteranopia L > 0.022 across ALL 5 floors (1F-5F) while preserving CR >= 4.7:1, 1F DeltaE/lift pop, and 15-pair CVD distinctness locks', () => {
    const subsByFloor: Readonly<Record<FloorNumber, readonly (readonly [string, string])[]>> = {
      1: [
        ['floorBase', FLOOR_THEMES[1].palette.floorBase],
        ['floorWash', FLOOR_THEMES[1].palette.floorWash],
        ['lanternStone', COURTYARD_ARCHITECTURE_PIGMENTS.lanternStone],
        ['brazierBorder', COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder],
        ['courtyardBasin', COURTYARD_ARCHITECTURE_PIGMENTS.courtyardBasin],
        ['mossBorder', COURTYARD_ARCHITECTURE_PIGMENTS.mossBorder],
      ],
      2: [
        ['floorBase', FLOOR_THEMES[2].palette.floorBase],
        ['floorWash', FLOOR_THEMES[2].palette.floorWash],
        ['steleBayCeladon', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon],
        ['steleJadeFillet', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet],
        ['sunkenInkSlate', STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate],
      ],
      3: [
        ['floorBase', FLOOR_THEMES[3].palette.floorBase],
        ['floorWash', FLOOR_THEMES[3].palette.floorWash],
        ['sandstoneSlab', SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab],
        ['verdigrisInlay', SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay],
        ['corridorSlate', SEAL_COURT_ARCHITECTURE_PIGMENTS.corridorSlate],
      ],
      4: [
        ['floorBase', FLOOR_THEMES[4].palette.floorBase],
        ['floorWash', FLOOR_THEMES[4].palette.floorWash],
        ['causewayStone', AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone],
        ['sluiceBrass', AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass],
        ['sumpSlate', AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate],
      ],
      5: [
        ['floorBase', FLOOR_THEMES[5].palette.floorBase],
        ['floorWash', FLOOR_THEMES[5].palette.floorWash],
        ['sanctumSlate', BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate],
        ['bellGoldInlay', BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay],
      ],
    };

    for (const floor of ALL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      const fgs = getAll20Foregrounds(p.wallRimColor);
      const wallCapL = relativeLuminance(p.wallCap);
      const bossHex =
        floor === 1
          ? COURTYARD_SPECIAL_ROOM_PIGMENTS.bossPrimary
          : SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor].bossPrimary;

      // Capture actual rendered primary style from drawSpecialRoomSurroundingInlay
      const rec = createStyleRecorder();
      drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[floor], 'boss', 0, -1, 0, 0, 48);
      const bossRgb = hexToRgb(bossHex);
      const expectedPrefix = `rgba(${bossRgb.r}, ${bossRgb.g}, ${bossRgb.b},`;
      const renderedPrimary = rec.styles.find((s) => s.startsWith(expectedPrefix));
      expect(renderedPrimary, `F${floor} bossPrimary style emitted`).toBeDefined();
      const parsed = renderedPrimary !== undefined ? parseColor(renderedPrimary) : null;
      expect(parsed).not.toBeNull();
      if (parsed === null) continue;

      for (const [subName, subHex] of subsByFloor[floor]) {
        const comp = blendRgb(parsed, hexToRgb(subHex), parsed.a);
        const ml = maxLum4(comp);
        const cr20 = minContrast20(comp, fgs);
        expect(
          ml.maxL,
          `F${floor} bossPrimary (${bossHex}@${parsed.a}) over ${subName} maxL=${ml.maxL.toFixed(5)}[${ml.mode}] <= 0.022`,
        ).toBeLessThanOrEqual(0.022);
        if (floor === 1 || subName === 'floorBase') {
          expect(
            ml.maxL,
            `F${floor} bossPrimary (${bossHex}@${parsed.a}) over ${subName} maxL=${ml.maxL.toFixed(5)}[${ml.mode}] <= 0.021`,
          ).toBeLessThanOrEqual(0.021);
        }
        expect(ml.maxL).toBeLessThan(wallCapL);
        expect(
          cr20.minCr,
          `F${floor} bossPrimary over ${subName} minCR20=${cr20.minCr.toFixed(3)} (${cr20.worstDetail}) >= 4.7`,
        ).toBeGreaterThanOrEqual(4.7);
      }
    }

    // 1F bossPrimary keeps >= 14.5x CIELAB DeltaE lift & L(overBase) > L(floorBase)
    const fw1 = hexToRgb(FLOOR_THEMES[1].palette.floorWash);
    const fb1 = hexToRgb(FLOOR_THEMES[1].palette.floorBase);
    const boss1Rgb = hexToRgb(COURTYARD_SPECIAL_ROOM_PIGMENTS.bossPrimary);
    const boss1Wash = blendRgb(boss1Rgb, fw1, 0.86);
    const boss1Base = blendRgb(boss1Rgb, fb1, 0.86);
    const legacyBossWash = blendRgb(hexToRgb(PALETTE.dangerCoral), fw1, 0.04);
    const de1 = deltaE76(boss1Wash, fw1);
    const lift1 = de1 / deltaE76(legacyBossWash, fw1);
    expect(de1, `1F bossPrimary DeltaE=${de1.toFixed(2)} >= 22.0`).toBeGreaterThanOrEqual(22.0);
    expect(lift1, `1F bossPrimary lift=${lift1.toFixed(2)}x >= 14.5x`).toBeGreaterThanOrEqual(14.5);
    expect(rgbLuminance(boss1Base)).toBeGreaterThan(rgbLuminance(fb1));

    // 2F-5F 15-pair room distinctness preserved
    const primaryAlphas: Readonly<Record<Exclude<FloorNumber, 1>, Readonly<Record<FramedSpecialRoomMarker, number>>>> = {
      2: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.8, elite: 0.86, boss: 0.86 },
      3: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.82, elite: 0.86, boss: 0.86 },
      4: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.8, elite: 0.86, boss: 0.86 },
      5: { vault: 0.84, altar: 0.84, sanctuary: 0.84, relic: 0.82, elite: 0.86, boss: 0.86 },
    };
    for (const floor of [2, 3, 4, 5] as const) {
      const sp = SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor];
      const washRgb = hexToRgb(FLOOR_THEMES[floor].palette.floorWash);
      const roomHexes: Readonly<Record<FramedSpecialRoomMarker, string>> = {
        vault: sp.vaultPrimary,
        altar: sp.altarPrimary,
        sanctuary: sp.sanctuaryPrimary,
        relic: sp.relicPrimary,
        elite: sp.elitePrimary,
        boss: sp.bossPrimary,
      };
      let minN = Number.POSITIVE_INFINITY;
      let minP = Number.POSITIVE_INFINITY;
      let minD = Number.POSITIVE_INFINITY;
      let minT = Number.POSITIVE_INFINITY;
      for (let i = 0; i < ALL_MARKERS.length; i += 1) {
        const mi = ALL_MARKERS[i];
        if (mi === undefined) continue;
        const ci = blendRgb(hexToRgb(roomHexes[mi]), washRgb, primaryAlphas[floor][mi]);
        for (let j = i + 1; j < ALL_MARKERS.length; j += 1) {
          const mj = ALL_MARKERS[j];
          if (mj === undefined) continue;
          const cj = blendRgb(hexToRgb(roomHexes[mj]), washRgb, primaryAlphas[floor][mj]);
          minN = Math.min(minN, deltaE76(ci, cj));
          minP = Math.min(minP, deltaE76(applyCvd(ci, MACHADO_PROTAN), applyCvd(cj, MACHADO_PROTAN)));
          minD = Math.min(minD, deltaE76(applyCvd(ci, MACHADO_DEUTAN), applyCvd(cj, MACHADO_DEUTAN)));
          minT = Math.min(minT, deltaE76(applyCvd(ci, MACHADO_TRITAN), applyCvd(cj, MACHADO_TRITAN)));
        }
      }
      expect(minN, `F${floor} 15-pair Normal min dE76 >= 11.5`).toBeGreaterThanOrEqual(11.5);
      expect(minP, `F${floor} 15-pair Protan min dE76 >= 6.0`).toBeGreaterThanOrEqual(6.0);
      expect(minD, `F${floor} 15-pair Deutan min dE76 >= 3.5`).toBeGreaterThanOrEqual(3.5);
      expect(minT, `F${floor} 15-pair Tritan min dE76 >= 3.5`).toBeGreaterThanOrEqual(3.5);
    }
  });

  it('5. preserves Tier-1 zero Map.set churn across all 5 floors and passes LF + static redline hygiene', () => {
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const floor of ALL_FLOORS) {
        const theme = FLOOR_THEMES[floor];
        for (const axis of ['none', 'horizontal', 'vertical'] as const) {
          for (let i = 0; i < 6; i += 1) {
            const rec = createStyleRecorder();
            drawThemedFloorSurface(rec.ctx, theme, i, (i * 2) % 5, 0, 0, 48, axis);
            expect(rec.getSaveDepth()).toBe(0);
          }
        }
        for (const v of [0, 1] as const) {
          const wRec = createStyleRecorder();
          drawThemedWallCapRelief(wRec.ctx, theme, 0, 0, 48, 32, 1, v);
          expect(wRec.getSaveDepth()).toBe(0);
        }
        for (const marker of ALL_MARKERS) {
          const sRec = createStyleRecorder();
          drawSpecialRoomSurroundingInlay(sRec.ctx, theme, marker, 0, -1, 0, 0, 48);
          expect(sRec.getSaveDepth()).toBe(0);
        }
      }
      expect(setSpy, 'All 5-floor renders trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, 'All 5-floor renders trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    const shadowToken = ['shadow', 'Blur'].join('');
    const alphaToken = ['.', 'global', 'Alpha'].join('');
    const tsIgnore = ['@ts', '-ignore'].join('');
    const tsExpect = ['@ts', '-expect-error'].join('');
    const eslintDis = ['eslint', '-disable'].join('');
    const postfixBangRe = /\b[A-Za-z_$][A-Za-z0-9_$]*!(?!=)/;

    for (const rel of [
      'src/render/floorThemes.ts',
      'tests/world-audit-63-64-themes-closure.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(src.includes('\r'), `${rel}: LF-only (0 CRLF)`).toBe(false);
      expect(src.includes(shadowToken), `${rel}: 0 shadow token`).toBe(false);
      expect(src.includes(alphaToken), `${rel}: 0 raw alpha token`).toBe(false);
      expect(src.includes(tsIgnore), `${rel}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExpect), `${rel}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDis), `${rel}: 0 lint-dis`).toBe(false);
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${rel}: 0 any`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${rel}: 0 postfix bang`).toBe(false);
    }
  });
});
