import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  COURTYARD_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorMinimapPalette,
  type CorridorAxis,
} from '../src/render/floorThemes';
import {
  PALETTE,
  hexToRgb,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';
import { drawDungeonTile } from '../src/render/tiles';

// =============================================================================
// Color, WCAG 2.1 AA, & Machado 2009 Linear-RGB CVD Simulation Utilities
// =============================================================================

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

const CVD_MODES = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
] as const;

const NINE_FOREGROUNDS = [
  ['textPrimary', PALETTE.textPrimary],
  ['textSecondary', PALETTE.textSecondary],
  ['textMuted', PALETTE.textMuted],
  ['amberPrimary', PALETTE.amberPrimary],
  ['amberBright', PALETTE.amberBright],
  ['allyTeal', PALETTE.allyTeal],
  ['foeOchre', PALETTE.foeOchre],
  ['dangerCoral', PALETTE.dangerCoral],
  ['jadeBright', PALETTE.jadeBright],
] as const;

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function simulatedLuminanceRgb(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blendOverRgb(fgHex: string, bg: Rgb, alpha: number): Rgb {
  const fg = hexToRgb(fgHex);
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function parseRgbaStyle(style: string): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
} {
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
  if (m === null) {
    throw new Error(`Expected rgba(...) style, got: ${style}`);
  }
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: Number(m[4]),
  };
}

function compositeRgbaOver(
  fg: { readonly r: number; readonly g: number; readonly b: number; readonly a: number },
  bg: Rgb,
): Rgb {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

// =============================================================================
// Exact Headless Canvas2D Instrumentation Recorder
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

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
  readonly mode: 'fill' | 'stroke';
}

interface RecordedPt {
  readonly x: number;
  readonly y: number;
  readonly style: string;
}

interface RecordedPoly {
  readonly pts: readonly (readonly [number, number])[];
  readonly style: string;
}

interface ExactRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly arcs: RecordedArc[];
  readonly rects: RecordedRect[];
  readonly fillPts: RecordedPt[];
  readonly fillPolys: RecordedPoly[];
  readonly styles: string[];
  readonly ops: string[];
  readonly coords: number[];
  readonly getSaveDepth: () => number;
  readonly fillCount: () => number;
  readonly strokeCount: () => number;
}

function createExactRecorder(opts?: {
  readonly throwOnFill?: boolean;
  readonly throwOnStroke?: boolean;
}): ExactRecorder {
  const segs: RecordedSeg[] = [];
  const arcs: RecordedArc[] = [];
  const rects: RecordedRect[] = [];
  const fillPts: RecordedPt[] = [];
  const fillPolys: RecordedPoly[] = [];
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
  let globalAlpha = 1;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  interface StackFrame {
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly globalAlpha: number;
  }
  const stack: StackFrame[] = [];

  interface PendingArc {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
    readonly ccw: boolean;
  }
  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingArcs: PendingArc[] = [];
  let pendingPts: Array<readonly [number, number]> = [];
  let pendingPolys: Array<Array<readonly [number, number]>> = [];
  let curPoly: Array<readonly [number, number]> | null = null;
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const toWorldX = (lx: number): number => tx + lx * sx;
  const toWorldY = (ly: number): number => ty + ly * sy;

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
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({ tx, ty, sx, sy, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, globalAlpha });
      ops.push('save');
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        globalAlpha = prev.globalAlpha;
      }
      ops.push('restore');
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
      ops.push(`T(${dx.toFixed(4)},${dy.toFixed(4)})`);
    },
    scale(nsx: number, nsy: number): void {
      sx *= nsx;
      sy *= nsy;
      ops.push(`S(${nsx.toFixed(4)},${nsy.toFixed(4)})`);
    },
    beginPath(): void {
      pendingSegs = [];
      pendingArcs = [];
      pendingPts = [];
      pendingPolys = [];
      curPoly = null;
      subStart = null;
      curPt = null;
      ops.push('beginPath');
    },
    moveTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
      curPoly = [[wx, wy]];
      pendingPolys.push(curPoly);
      pendingPts.push([wx, wy]);
      coords.push(wx, wy);
      ops.push(`M(${wx.toFixed(4)},${wy.toFixed(4)})`);
    },
    lineTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      } else {
        subStart = [wx, wy];
      }
      curPt = [wx, wy];
      if (curPoly !== null) {
        curPoly.push([wx, wy]);
      } else {
        curPoly = [[wx, wy]];
        pendingPolys.push(curPoly);
      }
      pendingPts.push([wx, wy]);
      coords.push(wx, wy);
      ops.push(`L(${wx.toFixed(4)},${wy.toFixed(4)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      pendingPts.push([wx, wy], [wx + ww, wy], [wx + ww, wy + wh], [wx, wy + wh]);
      pendingPolys.push([
        [wx, wy],
        [wx + ww, wy],
        [wx + ww, wy + wh],
        [wx, wy + wh],
      ]);
      curPoly = null;
      pendingSegs.push(
        [wx, wy, wx + ww, wy],
        [wx + ww, wy, wx + ww, wy + wh],
        [wx + ww, wy + wh, wx, wy + wh],
        [wx, wy + wh, wx, wy],
      );
      subStart = [wx, wy];
      curPt = [wx, wy];
      coords.push(wx, wy, wx + ww, wy + wh);
      ops.push(`R(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)})`);
    },
    arc(cx: number, cy: number, r: number, start: number, end: number, ccw = false): void {
      const wcx = toWorldX(cx);
      const wcy = toWorldY(cy);
      const wrx = r * Math.abs(sx);
      const wry = r * Math.abs(sy);
      const sxPt = wcx + wrx * Math.cos(start);
      const syPt = wcy + wry * Math.sin(start);
      const exPt = wcx + wrx * Math.cos(end);
      const eyPt = wcy + wry * Math.sin(end);
      if (subStart === null) {
        subStart = [sxPt, syPt];
      }
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end, ccw });
      pendingPts.push([sxPt, syPt], [exPt, eyPt]);
      curPt = [exPt, eyPt];
      coords.push(wcx, wcy, wrx, wry);
      ops.push(
        `A(${wcx.toFixed(4)},${wcy.toFixed(4)},${wrx.toFixed(4)},${wry.toFixed(4)},${start.toFixed(4)},${end.toFixed(4)})`,
      );
    },
    closePath(): void {
      if (curPt !== null && subStart !== null) {
        if (Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
          pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        }
        curPt = subStart;
      }
      curPoly = null;
      ops.push('Z');
    },
    fill(): void {
      if (opts?.throwOnFill === true) {
        throw new Error('simulated ctx.fill failure');
      }
      fills += 1;
      styles.push(fillStyle);
      for (const pt of pendingPts) {
        fillPts.push({ x: pt[0], y: pt[1], style: fillStyle });
      }
      for (const poly of pendingPolys) {
        if (poly.length >= 3) {
          fillPolys.push({ pts: poly.map((p) => [p[0], p[1]] as const), style: fillStyle });
        }
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth: 0, style: fillStyle, mode: 'fill' });
      }
      ops.push('fill');
    },
    stroke(): void {
      if (opts?.throwOnStroke === true) {
        throw new Error('simulated ctx.stroke failure');
      }
      strokes += 1;
      styles.push(strokeStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth, lineCap, lineJoin, style: strokeStyle });
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth, style: strokeStyle, mode: 'stroke' });
      }
      ops.push('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      if (opts?.throwOnFill === true) {
        throw new Error('simulated ctx.fillRect failure');
      }
      fills += 1;
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: fillStyle, mode: 'fill' });
      coords.push(wx, wy, wx + ww, wy + wh);
      ops.push(`FR(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)})`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      if (opts?.throwOnStroke === true) {
        throw new Error('simulated ctx.strokeRect failure');
      }
      strokes += 1;
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(strokeStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, style: strokeStyle, mode: 'stroke' });
      coords.push(wx, wy, wx + ww, wy + wh);
      ops.push(`SR(${wx.toFixed(4)},${wy.toFixed(4)},${ww.toFixed(4)},${wh.toFixed(4)})`);
    },
    clip(): void {
      ops.push('clip');
    },
    setLineDash(): void {
      ops.push('setLineDash');
    },
    createLinearGradient(): CanvasGradient {
      const g = { addColorStop(): void {} };
      return g as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      const g = { addColorStop(): void {} };
      return g as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    segs,
    arcs,
    rects,
    fillPts,
    fillPolys,
    styles,
    ops,
    coords,
    getSaveDepth: () => saveDepth,
    fillCount: () => fills,
    strokeCount: () => strokes,
  };
}

function assertBoundedInBox(
  rec: ExactRecorder,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  label: string,
): void {
  const eps = 1e-4;
  for (const pt of rec.fillPts) {
    expect(pt.x, `${label} fillPt x=${pt.x} >= ${minX}`).toBeGreaterThanOrEqual(minX - eps);
    expect(pt.x, `${label} fillPt x=${pt.x} <= ${maxX}`).toBeLessThanOrEqual(maxX + eps);
    expect(pt.y, `${label} fillPt y=${pt.y} >= ${minY}`).toBeGreaterThanOrEqual(minY - eps);
    expect(pt.y, `${label} fillPt y=${pt.y} <= ${maxY}`).toBeLessThanOrEqual(maxY + eps);
  }
  for (const r of rec.rects) {
    expect(r.w, `${label} rect w >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.h, `${label} rect h >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.x, `${label} rect x >= ${minX}`).toBeGreaterThanOrEqual(minX - eps);
    expect(r.x + r.w, `${label} rect x+w <= ${maxX}`).toBeLessThanOrEqual(maxX + eps);
    expect(r.y, `${label} rect y >= ${minY}`).toBeGreaterThanOrEqual(minY - eps);
    expect(r.y + r.h, `${label} rect y+h <= ${maxY}`).toBeLessThanOrEqual(maxY + eps);
  }
  for (const a of rec.arcs) {
    const hw = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
    expect(a.rx, `${label} arc rx >= 0`).toBeGreaterThanOrEqual(0);
    expect(a.ry, `${label} arc ry >= 0`).toBeGreaterThanOrEqual(0);
    expect(a.cx - a.rx - hw, `${label} arc left >= ${minX}`).toBeGreaterThanOrEqual(minX - eps);
    expect(a.cx + a.rx + hw, `${label} arc right <= ${maxX}`).toBeLessThanOrEqual(maxX + eps);
    expect(a.cy - a.ry - hw, `${label} arc top >= ${minY}`).toBeGreaterThanOrEqual(minY - eps);
    const botReach = a.start === Math.PI && a.end === 0 && !a.ccw ? a.cy + hw : a.cy + a.ry + hw;
    expect(botReach, `${label} arc bottom <= ${maxY}`).toBeLessThanOrEqual(maxY + eps);
  }
  for (const s of rec.segs) {
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) continue;
    const hw = s.lineWidth * 0.5;
    const nx = (-dy / len) * hw;
    const ny = (dx / len) * hw;
    const capX = s.lineCap === 'butt' ? 0 : (dx / len) * hw;
    const capY = s.lineCap === 'butt' ? 0 : (dy / len) * hw;
    const corners: readonly (readonly [number, number])[] = [
      [s.x0 + nx - capX, s.y0 + ny - capY],
      [s.x0 - nx - capX, s.y0 - ny - capY],
      [s.x1 + nx + capX, s.y1 + ny + capY],
      [s.x1 - nx + capX, s.y1 - ny + capY],
    ];
    for (const [px, py] of corners) {
      expect(px, `${label} seg(${s.style}) x=${px.toFixed(4)} >= ${minX.toFixed(4)}`).toBeGreaterThanOrEqual(minX - eps);
      expect(px, `${label} seg(${s.style}) x=${px.toFixed(4)} <= ${maxX.toFixed(4)}`).toBeLessThanOrEqual(maxX + eps);
      expect(py, `${label} seg(${s.style}) y=${py.toFixed(4)} >= ${minY.toFixed(4)}`).toBeGreaterThanOrEqual(minY - eps);
      expect(py, `${label} seg(${s.style}) y=${py.toFixed(4)} <= ${maxY.toFixed(4)}`).toBeLessThanOrEqual(maxY + eps);
    }
  }
}

function assertNoCentipixelDrift(
  refCoords: readonly number[],
  shiftedCoords: readonly number[],
  dx: number,
  dy: number,
  label: string,
): void {
  expect(shiftedCoords.length, `${label} coord length parity`).toBe(refCoords.length);
  for (let i = 0; i < refCoords.length; i += 1) {
    const base = refCoords[i];
    const shifted = shiftedCoords[i];
    expect(base).toBeDefined();
    expect(shifted).toBeDefined();
    if (base === undefined || shifted === undefined) continue;
    const fracCenti = (((base * 100) % 1) + 1) % 1;
    expect(
      Math.abs(fracCenti - 0.5),
      `${label} coord[${i}]=${base.toFixed(6)} must avoid exact .xx5 centipixel tie`,
    ).toBeGreaterThan(1e-4);
    const shift = i % 2 === 0 ? dx : dy;
    expect(
      Math.round(shifted * 100),
      `${label} coord[${i}] scroll shift parity (base=${base}, shift=${shift})`,
    ).toBe(Math.round(base * 100) + shift * 100);
  }
}

function assertDarkSurfaceContrast(
  rgb: Rgb,
  subRgb: Rgb,
  wallCapLum: number,
  label: string,
): void {
  const lum = rgbLuminance(rgb);
  const subLum = rgbLuminance(subRgb);
  const deltaL = Math.abs(lum - subLum);
  expect(lum, `${label} L=${lum.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);
  expect(lum, `${label} L=${lum.toFixed(6)} < L(wallCap)=${wallCapLum.toFixed(6)}`).toBeLessThan(wallCapLum);
  expect(deltaL, `${label} deltaL=${deltaL.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);

  for (const [fgName, fgHex] of NINE_FOREGROUNDS) {
    const fgRgb = hexToRgb(fgHex);
    const normalCr = lumContrastRatio(rgbLuminance(fgRgb), lum);
    expect(normalCr, `${label} vs ${fgName} [Normal]=${normalCr.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
    for (const [modeName, matrix] of CVD_MODES) {
      const cvdCr = lumContrastRatio(
        simulatedLuminanceRgb(fgRgb, matrix),
        simulatedLuminanceRgb(rgb, matrix),
      );
      expect(cvdCr, `${label} vs ${fgName} [${modeName}]=${cvdCr.toFixed(3)} >= 4.5`).toBeGreaterThanOrEqual(4.5);
    }
  }
}

function segToObbPoly(s: RecordedSeg): readonly (readonly [number, number])[] | null {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return null;
  const ux = dx / len;
  const uy = dy / len;
  const hw = s.lineWidth * 0.5;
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
  eps = 1e-6,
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

function extractUniqueRgbaTokens(styles: readonly string[]): string[] {
  const set = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (const s of styles) {
    const matches = s.match(re);
    if (matches !== null) {
      for (const m of matches) set.add(m);
    }
  }
  return Array.from(set).sort();
}

// =============================================================================
// 1. 1F Wall-Cap Variant=1 Warm Antique-Bronze Lantern Alcove Niche Relief
// =============================================================================

describe('Round 5.9-1: 1F wall-cap variant=1 arched courtyard lantern alcove (bronze lamp-bowl pedestal + sleeping-ember glow)', () => {
  it('locks Floor 1 palette & minimap tokens 100% to PALETTE, enriches variant=1 with bronze bowl + sleeping-ember glow strictly inside niche cavity, preserves 10 distinct wall-cap reliefs, and executes live via drawDungeonTile with floor:undefined===floor:1', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const mini1 = getFloorMinimapPalette(1);

    // 0. Floor 1 PALETTE & minimap lock check.
    expect(p1.abyssBg).toBe(PALETTE.bgAbyss);
    expect(p1.floorBase).toBe(PALETTE.bgIndigo);
    expect(p1.floorWash).toBe(PALETTE.bgPanel);
    expect(p1.wallCap).toBe(PALETTE.inkWash);
    expect(p1.wallShadowInk).toBe(PALETTE.inkDeep);
    expect(p1.wallTrimSubtle).toBe(PALETTE.borderSubtle);
    expect(p1.wallTrimStrong).toBe(PALETTE.borderStrong);
    expect(p1.wallRimColor).toBe(PALETTE.textMuted);
    expect(p1.lanternCorePrimary).toBe(PALETTE.amberPrimary);
    expect(p1.lanternCoreMuted).toBe(PALETTE.amberMuted);
    expect(mini1.bg).toBe(PALETTE.bgAbyss);
    expect(mini1.floorExplored).toBe(PALETTE.bgIndigo);
    expect(mini1.floorVisible).toBe(PALETTE.bgPanel);
    expect(mini1.wallExplored).toBe(PALETTE.inkMid);
    expect(mini1.wallVisible).toBe(PALETTE.inkWash);

    const backingStyle = withAlpha(p1.wallShadowInk, 0.42);
    const bowlStyle = withAlpha(p1.lanternCoreMuted, 0.34);
    const emberStyle = withAlpha(p1.lanternCorePrimary, 0.26);
    const catchlightStyle = withAlpha(p1.wallTrimStrong, 0.3);
    const frameStyle = withAlpha(p1.wallShadowInk, 0.72);

    const rec0 = createExactRecorder();
    const rec1 = createExactRecorder();
    const rec1Repeat = createExactRecorder();
    drawThemedWallCapRelief(rec0.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 0);
    drawThemedWallCapRelief(rec1.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1);
    drawThemedWallCapRelief(rec1Repeat.ctx, theme1, 0, 0, 48, 48 * 0.68, 1, 1);

    expect(rec0.getSaveDepth()).toBe(0);
    expect(rec1.getSaveDepth()).toBe(0);
    expect(rec1.ops).toEqual(rec1Repeat.ops);

    // 1. Variant=0 rectangular parapet frame untouched.
    expect(rec0.fillCount()).toBe(0);
    expect(rec0.strokeCount()).toBe(2);
    expect(rec0.styles).toEqual([catchlightStyle, frameStyle]);

    // 2. Variant=1 emits dark cavity backing + eave cornice + cedar timber fascia + deepened hearth + bronze lamp-bowl + sleeping-ember glow + inner catchlight + carved frame.
    const corniceStyle = withAlpha(p1.wallTrimStrong, 0.64);
    const eaveTimberStyle = COURTYARD_ARCHITECTURE_PIGMENTS.eaveTimber;
    expect(rec1.ops.join('|')).not.toBe(rec0.ops.join('|'));
    expect(rec1.styles.includes(backingStyle), '1F v1 must fill recessed dark niche cavity (wallShadowInk@0.42)').toBe(true);
    expect(rec1.styles.includes(corniceStyle), '1F v1 must stroke stepped parapet eave cornice (wallTrimStrong@0.64)').toBe(true);
    expect(rec1.styles.includes(eaveTimberStyle), '1F v1 must fill twin cedar timber fascia pads (eaveTimber)').toBe(true);
    expect(rec1.styles.includes(bowlStyle), '1F v1 must fill warm antique-bronze lamp-bowl pedestal (lanternCoreMuted@0.34)').toBe(true);
    expect(rec1.styles.includes(emberStyle), '1F v1 must fill subtle sleeping-ember glow diamond (lanternCorePrimary@0.26)').toBe(true);
    expect(rec1.styles.includes(catchlightStyle), '1F v1 must retain inner coping catchlight (wallTrimStrong@0.30)').toBe(true);
    expect(rec1.styles.includes(frameStyle), '1F v1 must retain outer carved frame & stepped jambs (wallShadowInk@0.72)').toBe(true);
    expect(rec1.fillCount(), '1F v1 fills: niche backing + timber fascia + inner hearth + bronze bowl + sleeping ember = 5').toBe(5);
    expect(rec1.strokeCount(), '1F v1 strokes: eave cornice + inner catchlight + outer carved frame = 3').toBe(3);
    expect(rec1.arcs.length, '1F v1 preserves exact 3 semicircular vault arcs (no extra arcs for bowl/ember)').toBe(3);

    // 3. Disjointness inside the niche cavity: sleeping-ember diamond sits strictly above bronze bowl,
    //    and bronze bowl sits strictly above the hearth-sill catchlight bar.
    const bowlPts = rec1.fillPts.filter((pt) => pt.style === bowlStyle);
    const emberPts = rec1.fillPts.filter((pt) => pt.style === emberStyle);
    const sillBar = rec1.segs.find((s) => s.style === catchlightStyle);
    expect(bowlPts.length, 'bronze lamp-bowl pedestal must emit chamfered polygon vertices (>= 4)').toBeGreaterThanOrEqual(4);
    expect(emberPts.length, 'sleeping-ember glow must emit lozenge vertices (>= 4)').toBeGreaterThanOrEqual(4);
    expect(sillBar).toBeDefined();
    if (sillBar !== undefined) {
      const bowlMinY = Math.min(...bowlPts.map((pt) => pt.y));
      const bowlMaxY = Math.max(...bowlPts.map((pt) => pt.y));
      const emberMaxY = Math.max(...emberPts.map((pt) => pt.y));
      expect(bowlMinY - emberMaxY, 'sleeping-ember glow sits strictly above bronze lamp-bowl rim').toBeGreaterThan(0.2);
      expect(sillBar.y0 - sillBar.lineWidth * 0.5 - bowlMaxY, 'bronze lamp-bowl base sits strictly above hearth-sill catchlight').toBeGreaterThan(0.15);
    }

    // 4. All 10 wall-cap reliefs (Floors 1-5 x {0,1}) remain mutually distinct in pure geometry.
    const allTen = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const variant of [0, 1] as const) {
        const rec = createExactRecorder();
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant);
        allTen.add(rec.ops.join('|'));
      }
    }
    expect(allTen.size).toBe(10);

    // 5. Live 1F drawDungeonTile wall grid exercises BOTH variant=0 and enriched variant=1
    //    and keeps floor: undefined === floor: 1 100% bit-identical!
    let sawV0 = 0;
    let sawV1LanternAlcove = 0;
    for (let gx = 0; gx < 24; gx += 1) {
      const wUndef = createExactRecorder();
      const wF1 = createExactRecorder();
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
      if (wF1.styles.includes(bowlStyle) && wF1.styles.includes(emberStyle)) {
        sawV1LanternAlcove += 1;
      } else if (wF1.styles.includes(withAlpha(PALETTE.bgElevated, 0.42))) {
        sawV0 += 1;
      }
    }
    expect(sawV0, '1F live wall tiles must retain variant=0 parapet alcoves').toBeGreaterThanOrEqual(2);
    expect(sawV1LanternAlcove, '1F live wall tiles must emit enriched variant=1 warm lantern alcoves').toBeGreaterThanOrEqual(2);
  });

  it('strictly bounds 1F variant=1 inside [rx,rx+rw]x[ry,ry+rh] across 12..64px & extreme boxes, eliminates .xx5 drift across 48..64px, enforces 6-prop exception safety, meets wallRim CR>=3.0:1 Normal+CVD, and upholds static zero-alloc hygiene', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;

    // 1. Strict bounds & 6-prop state preservation across compact, full, and extreme aspect ratios + negative origins.
    const sizes = [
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

    for (const tc of sizes) {
      const padX = tc.sz * 0.16;
      const padY = tc.capH * 0.22;
      const rw = tc.sz - padX * 2;
      const rh = tc.capH - padY * 2;
      for (const [ox, oy] of [
        [0, 0],
        [-48, -32],
      ] as const) {
        const rec = createExactRecorder();
        rec.ctx.lineCap = 'round';
        rec.ctx.lineJoin = 'bevel';
        rec.ctx.lineWidth = 3.25;
        rec.ctx.strokeStyle = '#123456';
        rec.ctx.fillStyle = '#654321';
        rec.ctx.globalAlpha = 0.79;

        drawThemedWallCapRelief(rec.ctx, theme1, ox, oy, tc.sz, tc.capH, tc.scale, 1);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('round');
        expect(rec.ctx.lineJoin).toBe('bevel');
        expect(rec.ctx.lineWidth).toBe(3.25);
        expect(rec.ctx.strokeStyle).toBe('#123456');
        expect(rec.ctx.fillStyle).toBe('#654321');
        expect(rec.ctx.globalAlpha).toBe(0.79);

        const rx = ox + padX;
        const ry = oy + padY;
        assertBoundedInBox(rec, rx, ry, rx + rw, ry + rh, `1F wallCap v1 ${tc.label} @(${ox},${oy})`);
      }
    }

    // 2. Zero .xx5 centipixel drift across EVERY integer size in [48..64] and integer scroll shifts.
    const shifts: readonly (readonly [number, number])[] = [
      [1, 1],
      [17, 29],
      [48, 96],
      [137, 513],
    ];
    for (let sz = 48; sz <= 64; sz += 1) {
      const capH = sz * 0.68;
      const scale = sz / 48;
      const refRec = createExactRecorder();
      drawThemedWallCapRelief(refRec.ctx, theme1, 0, 0, sz, capH, scale, 1);
      expect(refRec.coords.length, `1F wallCap v1 @${sz}px must emit geometry`).toBeGreaterThan(20);

      for (const [dx, dy] of shifts) {
        const shiftRec = createExactRecorder();
        drawThemedWallCapRelief(shiftRec.ctx, theme1, dx, dy, sz, capH, scale, 1);
        expect(shiftRec.segs.length).toBe(refRec.segs.length);
        expect(shiftRec.arcs.length).toBe(refRec.arcs.length);
        expect(shiftRec.fillPts.length).toBe(refRec.fillPts.length);
        for (let i = 0; i < refRec.segs.length; i += 1) {
          const rs = refRec.segs[i];
          const ss = shiftRec.segs[i];
          if (rs !== undefined && ss !== undefined) {
            assertNoCentipixelDrift(
              [rs.x0, rs.y0, rs.x1, rs.y1],
              [ss.x0, ss.y0, ss.x1, ss.y1],
              dx,
              dy,
              `1F wallCap v1 @${sz}px seg[${i}] shift(${dx},${dy})`,
            );
          }
        }
        for (let i = 0; i < refRec.arcs.length; i += 1) {
          const ra = refRec.arcs[i];
          const sa = shiftRec.arcs[i];
          if (ra !== undefined && sa !== undefined) {
            assertNoCentipixelDrift(
              [ra.cx, ra.cy],
              [sa.cx, sa.cy],
              dx,
              dy,
              `1F wallCap v1 @${sz}px arc[${i}] shift(${dx},${dy})`,
            );
          }
        }
        for (let i = 0; i < refRec.fillPts.length; i += 1) {
          const rp = refRec.fillPts[i];
          const sp = shiftRec.fillPts[i];
          if (rp !== undefined && sp !== undefined) {
            assertNoCentipixelDrift(
              [rp.x, rp.y],
              [sp.x, sp.y],
              dx,
              dy,
              `1F wallCap v1 @${sz}px fillPt[${i}] shift(${dx},${dy})`,
            );
          }
        }
      }
    }

    // 3. Exception safety: saveDepth === 0 and restores ALL 6 state properties on fill() or stroke() throw.
    for (const opts of [{ throwOnFill: true }, { throwOnStroke: true }] as const) {
      const errRec = createExactRecorder(opts);
      errRec.ctx.lineCap = 'round';
      errRec.ctx.lineJoin = 'bevel';
      errRec.ctx.lineWidth = 2.75;
      errRec.ctx.strokeStyle = '#ABCDEF';
      errRec.ctx.fillStyle = '#FEDCBA';
      errRec.ctx.globalAlpha = 0.63;

      expect(() => drawThemedWallCapRelief(errRec.ctx, theme1, 0, 0, 48, 32, 1, 1)).toThrow();
      expect(errRec.getSaveDepth()).toBe(0);
      expect(errRec.ctx.lineCap).toBe('round');
      expect(errRec.ctx.lineJoin).toBe('bevel');
      expect(errRec.ctx.lineWidth).toBe(2.75);
      expect(errRec.ctx.strokeStyle).toBe('#ABCDEF');
      expect(errRec.ctx.fillStyle).toBe('#FEDCBA');
      expect(errRec.ctx.globalAlpha).toBe(0.63);
    }

    // 4. Luminance & wallRim separation (Normal + Machado P/D/T CVD >= 3.0:1).
    const capRgb = hexToRgb(p1.wallCap);
    const rimRgb = hexToRgb(p1.wallRimColor);
    const rimLum = relativeLuminance(p1.wallRimColor);
    const nicheBackRgb = blendOverRgb(p1.wallShadowInk, capRgb, 0.42);
    const bowlRgb = blendOverRgb(p1.lanternCoreMuted, nicheBackRgb, 0.34);
    const emberRgb = blendOverRgb(p1.lanternCorePrimary, nicheBackRgb, 0.26);

    expect(rgbLuminance(nicheBackRgb)).toBeLessThan(rgbLuminance(capRgb));
    expect(rgbLuminance(bowlRgb)).toBeLessThan(rimLum);
    expect(rgbLuminance(emberRgb)).toBeLessThan(rimLum);
    expect(lumContrastRatio(rimLum, rgbLuminance(bowlRgb)), 'CR(wallRim, bronzeBowl) [Normal] >= 3.0').toBeGreaterThanOrEqual(3.0);
    expect(lumContrastRatio(rimLum, rgbLuminance(emberRgb)), 'CR(wallRim, emberGlow) [Normal] >= 3.0').toBeGreaterThanOrEqual(3.0);

    for (const [modeName, matrix] of CVD_MODES) {
      const rimSim = simulatedLuminanceRgb(rimRgb, matrix);
      expect(
        lumContrastRatio(rimSim, simulatedLuminanceRgb(bowlRgb, matrix)),
        `CR(wallRim, bronzeBowl) [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        lumContrastRatio(rimSim, simulatedLuminanceRgb(emberRgb, matrix)),
        `CR(wallRim, emberGlow) [${modeName}] >= 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
    }

    // 5. Static zero-allocation & red-line hygiene on drawCourtyardWallCapNicheRelief.
    const src = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const fnSig = 'function drawCourtyardWallCapNicheRelief(';
    const fnStart = src.indexOf(fnSig);
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\n}\n', fnStart + 1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = src.slice(fnStart, fnEnd + 2);
    expect(fnBody).not.toContain('`');
    expect(fnBody).not.toContain('=>');
    expect(fnBody).not.toContain('new ');
    expect(fnBody).not.toContain('Array(');
    expect(fnBody).not.toContain('createVisualRng');
    expect(fnBody).not.toContain('Math.random');
    expect(fnBody).not.toContain('Date.now');
    expect(fnBody).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    expect(fnBody).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(fnBody).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

// =============================================================================
// 2. 1F Room Octagonal Lantern-Plinth & Compass-Stone Tarnished-Amber Inlay
// =============================================================================

describe('Round 5.9-2: 1F room octagonal lantern-plinth & compass-stone tarnished-amber mortise/brazier inlay', () => {
  it('enriches both Variant A (lantern-plinth) and Variant B (compass-stone) with tarnished-amber inlay (size>=12) strictly <=0.022 L, deltaL<=0.022, >=4.5:1 Normal+Machado P/D/T, bounded [1..64], zero .xx5 drift, win1Rgba<=28, and zero Tier-2 cache churn', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const bronzeRingStyle = withAlpha(p1.lanternCoreMuted, 0.24);
    const compassPlaqueStyle = withAlpha(p1.wallShadowInk, 0.42);
    const inlayStyle = withAlpha(p1.lanternCoreMuted, 0.07);

    let sampleA: readonly [number, number] | null = null;
    let sampleB: readonly [number, number] | null = null;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, 48, 'none');
        if (rec.styles.includes(bronzeRingStyle) && sampleA === null) sampleA = [gx, gy];
        if (rec.styles.includes(compassPlaqueStyle) && sampleB === null) sampleB = [gx, gy];
      }
    }
    expect(sampleA, 'must find 1F Variant A octagonal lantern-plinth').not.toBeNull();
    expect(sampleB, 'must find 1F Variant B compass-stone plaque').not.toBeNull();

    const samples: Array<readonly [string, number, number]> = [];
    if (sampleA !== null) samples.push(['plinthA', sampleA[0], sampleA[1]]);
    if (sampleB !== null) samples.push(['compassB', sampleB[0], sampleB[1]]);

    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);
    const socketBedRgb = blendOverRgb(p1.wallShadowInk, floorBaseRgb, 0.72);
    const plinthSeatRgb = blendOverRgb(p1.wallShadowInk, floorBaseRgb, 0.52);
    const plinthPlaqueRgb = blendOverRgb(p1.wallShadowInk, floorBaseRgb, 0.42);
    const wallCapLum = relativeLuminance(p1.wallCap);

    // Single AND stacked substrates (including solid floorWash -> amberMuted@0.07 and floorWash -> wallShadowInk -> amberMuted@0.07).
    const singleSubstrates = [
      ['socketBed', socketBedRgb],
      ['plinthSeat', plinthSeatRgb],
      ['plinthPlaque', plinthPlaqueRgb],
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
    ] as const;

    const stackedSubstrates = [
      ['floorWash->inkDeep@0.72', blendOverRgb(p1.wallShadowInk, floorWashRgb, 0.72), floorWashRgb],
      ['floorWash->inkDeep@0.52', blendOverRgb(p1.wallShadowInk, floorWashRgb, 0.52), floorWashRgb],
      ['floorWash->inkDeep@0.42', blendOverRgb(p1.wallShadowInk, floorWashRgb, 0.42), floorWashRgb],
    ] as const;

    const inlayRgba = parseRgbaStyle(inlayStyle);

    for (const [subName, subRgb] of singleSubstrates) {
      const comp = compositeRgbaOver(inlayRgba, subRgb);
      assertDarkSurfaceContrast(comp, subRgb, wallCapLum, `1F plinth ${inlayStyle} over ${subName}`);
    }
    for (const [stackName, midRgb, baseRgb] of stackedSubstrates) {
      const stacked = compositeRgbaOver(inlayRgba, midRgb);
      assertDarkSurfaceContrast(stacked, baseRgb, wallCapLum, `1F plinth stacked ${stackName} -> ${inlayStyle}`);
    }

    for (const [tag, gx, gy] of samples) {
      const rec48 = createExactRecorder();
      drawThemedFloorSurface(rec48.ctx, theme1, gx, gy, 0, 0, 48, 'none');
      expect(rec48.getSaveDepth()).toBe(0);
      const inlaySegs48 = rec48.segs.filter((s) => s.style === inlayStyle);
      expect(inlaySegs48.length, `1F ${tag} @48px must emit tarnished-amber mortise/brazier inlay (7 segs)`).toBe(7);

      // Strict bounds & LOD gating across [1, 4, 6, 8, 12, 16, 24, 32, 48, 64] + negative origins.
      for (const sz of [1, 4, 6, 8, 12, 16, 24, 32, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [-48, -96],
        ] as const) {
          const rec = createExactRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, ox, oy, sz, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          for (const c of rec.coords) {
            expect(Number.isFinite(c), `1F ${tag} @${sz}px coord finite`).toBe(true);
          }
          if (sz >= 6) {
            assertBoundedInBox(rec, ox, oy, ox + sz, oy + sz, `1F ${tag} @${sz}px (${ox},${oy})`);
          }
          const inlaySegs = rec.segs.filter((s) => s.style === inlayStyle);
          if (sz < 12) {
            expect(inlaySegs.length, `1F ${tag} @${sz}px gates tarnished-amber inlay at >= 12px`).toBe(0);
          } else if (sz < 16) {
            expect(inlaySegs.length, `1F ${tag} @${sz}px emits 3 outer bezel inlay edges at 12..15px`).toBe(3);
          } else {
            expect(inlaySegs.length, `1F ${tag} @${sz}px emits 3 bezel edges + 4 fine lugs/moat ticks at >= 16px`).toBe(7);
          }
        }
      }

      // Live drawDungeonTile parity: floor: undefined === floor: 1 on enriched 1F room anchor tile.
      const tileUndef = createExactRecorder();
      const tileF1 = createExactRecorder();
      drawDungeonTile(
        tileUndef.ctx,
        { gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      drawDungeonTile(
        tileF1.ctx,
        { floor: 1, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(tileF1.getSaveDepth()).toBe(0);
      expect(tileF1.ops).toEqual(tileUndef.ops);
      expect(tileF1.styles.includes(inlayStyle), `live 1F ${tag} tile must emit tarnished-amber inlay`).toBe(true);

      // Zero .xx5 centipixel drift on tarnished-amber inlay segments across EVERY integer size in [48..64].
      for (let sz = 48; sz <= 64; sz += 1) {
        const ref = createExactRecorder();
        drawThemedFloorSurface(ref.ctx, theme1, gx, gy, 0, 0, sz, 'none');
        const refInlay = ref.segs.filter((s) => s.style === inlayStyle);
        expect(refInlay.length).toBe(7);

        for (const [dx, dy] of [
          [17, 29],
          [137, 513],
        ] as const) {
          const sh = createExactRecorder();
          drawThemedFloorSurface(sh.ctx, theme1, gx, gy, dx, dy, sz, 'none');
          const shInlay = sh.segs.filter((s) => s.style === inlayStyle);
          expect(shInlay.length).toBe(refInlay.length);
          for (let i = 0; i < refInlay.length; i += 1) {
            const rs = refInlay[i];
            const ss = shInlay[i];
            if (rs !== undefined && ss !== undefined) {
              assertNoCentipixelDrift(
                [rs.x0, rs.y0, rs.x1, rs.y1],
                [ss.x0, ss.y0, ss.x1, ss.y1],
                dx,
                dy,
                `1F ${tag} @${sz}px amber inlay seg[${i}]`,
              );
            }
          }
        }
      }
    }

    // Room finite rgba set stays <= 28 and causes ZERO Tier-2 WITH_ALPHA_CACHE LRU churn!
    const win1Rgba = new Set<string>();
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let gy = 0; gy < 10; gy += 1) {
        for (let gx = 0; gx < 10; gx += 1) {
          const r = createExactRecorder();
          drawThemedFloorSurface(r.ctx, theme1, gx, gy, 0, 0, 48, 'none');
          for (const tok of extractUniqueRgbaTokens(r.styles)) win1Rgba.add(tok);
        }
      }
      expect(win1Rgba.size, `1F room finite rgba set <= 28 (got ${win1Rgba.size})`).toBeLessThanOrEqual(28);
      expect(mapSetSpy, '1F room rendering must cause 0 Tier-2 Map.set writes').not.toHaveBeenCalled();
      expect(mapDelSpy, '1F room rendering must cause 0 Tier-2 Map.delete evictions').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
      mapDelSpy.mockRestore();
    }
  });
});

// =============================================================================
// 3. 1F Corridor Weathered Courtyard Lantern-Gutter Patina
// =============================================================================

describe('Round 5.9-3: 1F corridor weathered courtyard lantern-gutter patina ticks', () => {
  it('enriches 1F corridors (H & V, size>=12) with stroked tarnished-amber gutter/curb patina strictly <=0.022 L, deltaL<=0.022, >=4.5:1 Normal+CVD, clearing (0.14,0.86) sills & all curb/rail lines, zero .xx5 drift across 48..64px, win1Rgba<=24 & zero Tier-2 churn', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const patDarkStyle = withAlpha(p1.crackInk, 0.48);
    const patAmberStyle = withAlpha(p1.lanternCoreMuted, 0.07);
    const mortarStyle = withAlpha(p1.crackInk, 0.76);
    const railStrongStyle = withAlpha(p1.wallTrimStrong, 0.05);
    const railSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.14);

    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);
    const gutterRgb = blendOverRgb(p1.crackInk, floorBaseRgb, 0.46);
    const wash52Rgb = blendOverRgb(p1.floorWash, floorBaseRgb, 0.52);
    const wash56Rgb = blendOverRgb(p1.floorWash, floorBaseRgb, 0.56);
    const wallCapLum = relativeLuminance(p1.wallCap);

    const patDarkRgba = parseRgbaStyle(patDarkStyle);
    const patAmberRgba = parseRgbaStyle(patAmberStyle);

    // 1. Verify single (over gutter, floorBase, wash52, wash56, solid floorWash) AND stacked (substrate -> patDark -> patAmber).
    for (const [subName, subRgb] of [
      ['gutter', gutterRgb],
      ['floorBase', floorBaseRgb],
      ['wash52', wash52Rgb],
      ['wash56', wash56Rgb],
      ['floorWash', floorWashRgb],
    ] as const) {
      assertDarkSurfaceContrast(
        compositeRgbaOver(patAmberRgba, subRgb),
        subRgb,
        wallCapLum,
        `1F corridor single ${patAmberStyle} over ${subName}`,
      );
    }
    for (const [subName, subRgb] of [
      ['gutter', gutterRgb],
      ['floorBase', floorBaseRgb],
      ['wash52', wash52Rgb],
      ['floorWash', floorWashRgb],
    ] as const) {
      const darkStep = compositeRgbaOver(patDarkRgba, subRgb);
      assertDarkSurfaceContrast(darkStep, subRgb, wallCapLum, `1F corridor ${patDarkStyle} over ${subName}`);
      const stacked = compositeRgbaOver(patAmberRgba, darkStep);
      assertDarkSurfaceContrast(
        stacked,
        subRgb,
        wallCapLum,
        `1F corridor stacked ${subName} -> ${patDarkStyle} -> ${patAmberStyle}`,
      );
    }

    // 2. Geometric verification across BOTH horizontal & vertical corridors, [1..64]px, doorway sill clearance,
    //    ZERO stroke overlap with curb seams & rails, and multi-tile zero .xx5 centipixel drift!
    for (const axis of ['horizontal', 'vertical'] as readonly CorridorAxis[]) {
      const horiz = axis === 'horizontal';
      for (let i = 0; i < 6; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;

        for (const sz of [1, 4, 6, 8, 12, 16, 24, 32, 40, 48, 64] as const) {
          const rec = createExactRecorder();
          drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, axis);
          expect(rec.getSaveDepth()).toBe(0);
          assertBoundedInBox(rec, 0, 0, sz, sz, `1F ${axis} corridor (${gx},${gy}) @${sz}px`);

          const darkSegs = rec.segs.filter((s) => s.style === patDarkStyle);
          const amberSegs = rec.segs.filter((s) => s.style === patAmberStyle);
          if (sz < 12) {
            expect(darkSegs.length, `1F ${axis} @${sz}px gates dark gutter patina at >= 12px`).toBe(0);
            expect(amberSegs.length, `1F ${axis} @${sz}px gates amber gutter patina at >= 12px`).toBe(0);
            continue;
          }

          expect(darkSegs.length, `1F ${axis} @${sz}px emits dark patina ticks`).toBeGreaterThanOrEqual(2);
          expect(amberSegs.length, `1F ${axis} @${sz}px emits matching amber patina ticks`).toBe(darkSegs.length);
          if (sz >= 40) {
            expect(darkSegs.length, `1F ${axis} @${sz}px emits 4 outer+inner dark patina ticks`).toBe(4);
            expect(amberSegs.length, `1F ${axis} @${sz}px emits 4 outer+inner amber patina ticks`).toBe(4);
          }

          const curbSeams = rec.segs.filter(
            (s) =>
              s.style === mortarStyle &&
              (horiz ? Math.abs(s.x0) < 1e-6 && Math.abs(s.x1 - sz) < 1e-6 : Math.abs(s.y0) < 1e-6 && Math.abs(s.y1 - sz) < 1e-6),
          );
          const railStrong = rec.segs.find(
            (s) =>
              s.style === railStrongStyle &&
              (horiz ? Math.abs(s.x0) < 1e-6 && Math.abs(s.x1 - sz) < 1e-6 : Math.abs(s.y0) < 1e-6 && Math.abs(s.y1 - sz) < 1e-6),
          );
          const railSubtle = rec.segs.find(
            (s) =>
              s.style === railSubtleStyle &&
              (horiz ? Math.abs(s.x0) < 1e-6 && Math.abs(s.x1 - sz) < 1e-6 : Math.abs(s.y0) < 1e-6 && Math.abs(s.y1 - sz) < 1e-6),
          );
          expect(curbSeams.length).toBe(2);
          expect(railStrong).toBeDefined();
          expect(railSubtle).toBeDefined();
          const forbiddenCrossLines = [
            ...curbSeams,
            ...(railStrong !== undefined ? [railStrong] : []),
            ...(railSubtle !== undefined ? [railSubtle] : []),
          ];

          for (const s of [...darkSegs, ...amberSegs]) {
            const aMin = (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1)) - s.lineWidth * 0.5;
            const aMax = (horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1)) + s.lineWidth * 0.5;
            expect(aMin, `1F ${axis} @${sz}px patina clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(aMax, `1F ${axis} @${sz}px patina clears 0.86 doorway`).toBeLessThan(sz * 0.86);

            const c = horiz ? s.y0 : s.x0;
            const cMin = c - s.lineWidth * 0.5;
            const cMax = c + s.lineWidth * 0.5;
            for (const line of forbiddenCrossLines) {
              const lc = horiz ? line.y0 : line.x0;
              const lMin = lc - line.lineWidth * 0.5;
              const lMax = lc + line.lineWidth * 0.5;
              expect(
                cMax < lMin || cMin > lMax,
                `1F ${axis} @${sz}px patina [${cMin.toFixed(4)},${cMax.toFixed(4)}] must clear curb/rail [${lMin.toFixed(4)},${lMax.toFixed(4)}]`,
              ).toBe(true);
            }
          }
        }
      }

      // Multi-tile zero .xx5 centipixel drift across 48..64px (covering both clamped and unclamped outer gutter ticks).
      let foundClamped = false;
      const driftCoords: Array<readonly [number, number]> = [];
      for (let step = 0; step < 60; step += 1) {
        const gx = horiz ? 4 + step : 3;
        const gy = horiz ? 3 : 4 + step;
        const probe = createExactRecorder();
        drawThemedFloorSurface(probe.ctx, theme1, gx, gy, 0, 0, 48, axis);
        const probeDark = probe.segs.filter((s) => s.style === patDarkStyle);
        const isClamped = probeDark.some((s) => {
          const a0 = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
          const a1 = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
          return Math.abs(a0 - 48 * 0.156) < 1e-5 || Math.abs(a1 - 48 * 0.844) < 1e-5;
        });
        if (isClamped && !foundClamped) {
          foundClamped = true;
          driftCoords.push([gx, gy]);
        } else if (!isClamped && driftCoords.length < 3) {
          driftCoords.push([gx, gy]);
        }
        if (foundClamped && driftCoords.length >= 4) break;
      }
      expect(foundClamped, `1F ${axis} must cover a patMinA/patMaxA-clamped corridor tile`).toBe(true);

      for (const [dgx, dgy] of driftCoords) {
        for (let sz = 48; sz <= 64; sz += 1) {
          const ref = createExactRecorder();
          drawThemedFloorSurface(ref.ctx, theme1, dgx, dgy, 0, 0, sz, axis);
          const refPat = ref.segs.filter((s) => s.style === patDarkStyle || s.style === patAmberStyle);
          expect(refPat.length).toBe(8);
          for (const [dx, dy] of [
            [17, 29],
            [137, 513],
          ] as const) {
            const sh = createExactRecorder();
            drawThemedFloorSurface(sh.ctx, theme1, dgx, dgy, dx, dy, sz, axis);
            const shPat = sh.segs.filter((s) => s.style === patDarkStyle || s.style === patAmberStyle);
            expect(shPat.length).toBe(refPat.length);
            for (let i = 0; i < refPat.length; i += 1) {
              const rs = refPat[i];
              const ss = shPat[i];
              if (rs !== undefined && ss !== undefined) {
                assertNoCentipixelDrift(
                  [rs.x0, rs.y0, rs.x1, rs.y1],
                  [ss.x0, ss.y0, ss.x1, ss.y1],
                  dx,
                  dy,
                  `1F ${axis} (${dgx},${dgy}) @${sz}px patina seg[${i}]`,
                );
              }
            }
          }
        }
      }
    }

    // 3. Corridor finite rgba set <= 24 and zero Tier-2 WITH_ALPHA_CACHE LRU churn!
    const win1Rgba = new Set<string>();
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 0; i < 50; i += 1) {
        for (const axis of ['horizontal', 'vertical'] as const) {
          const r = createExactRecorder();
          drawThemedFloorSurface(r.ctx, theme1, i, 3, 0, 0, 48, axis);
          for (const tok of extractUniqueRgbaTokens(r.styles)) win1Rgba.add(tok);
        }
      }
      expect(win1Rgba.size, `1F corridor finite rgba set <= 24 (got ${win1Rgba.size})`).toBeLessThanOrEqual(24);
      expect(mapSetSpy, '1F corridor rendering must cause 0 Tier-2 Map.set writes').not.toHaveBeenCalled();
      expect(mapDelSpy, '1F corridor rendering must cause 0 Tier-2 Map.delete evictions').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
      mapDelSpy.mockRestore();
    }
  });

  it('[6a94dcee #1 P1] enforces 0 painted OBB overlaps between patina ticks and ALL non-patina corridor segments, drains, moss ellipses, and corner notches across [12..64]px', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const patDarkStyle = withAlpha(p1.crackInk, 0.48);
    const patAmberStyle = withAlpha(p1.lanternCoreMuted, 0.07);
    const drainStyle = withAlpha(p1.abyssBg, 0.78);
    const notchStyle = withAlpha(p1.crackInk, 0.54);
    const mossStyles = new Set([withAlpha(p1.accentDark, 0.18), withAlpha(p1.accentMid, 0.1)]);

    // Cover a wide deterministic sweep across both axes PLUS the exact audit repro coords:
    // H(46,3) and V(3,12), V(3,36), V(3,44).
    const testCases: Array<readonly [CorridorAxis, number, number]> = [
      ['horizontal', 46, 3],
      ['vertical', 3, 12],
      ['vertical', 3, 36],
      ['vertical', 3, 44],
    ];
    for (let i = 0; i < 60; i += 1) {
      testCases.push(['horizontal', i, 3]);
      testCases.push(['vertical', 3, i]);
    }

    const overlaps: string[] = [];
    for (const [axis, gx, gy] of testCases) {
      for (let sz = 12; sz <= 64; sz += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme1, gx, gy, 0, 0, sz, axis);

        const patinaSegs = rec.segs.filter((s) => s.style === patDarkStyle || s.style === patAmberStyle);
        const nonPatinaSegs = rec.segs.filter((s) => s.style !== patDarkStyle && s.style !== patAmberStyle);
        const drainRects = rec.rects.filter((r) => r.style === drainStyle);
        const mossArcs = rec.arcs.filter((a) => a.mode === 'fill' && mossStyles.has(a.style));
        const notchPolys = rec.fillPolys.filter((poly) => poly.style === notchStyle);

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
              overlaps.push(
                `${axis}(${gx},${gy})@${sz}px pat[${pi}](${pat.x0.toFixed(2)},${pat.y0.toFixed(2)}->${pat.x1.toFixed(2)},${pat.y1.toFixed(2)},lw=${pat.lineWidth.toFixed(2)}) vs seg[${oi}](${other.style} ${other.x0.toFixed(2)},${other.y0.toFixed(2)}->${other.x1.toFixed(2)},${other.y1.toFixed(2)},lw=${other.lineWidth.toFixed(2)})`,
              );
            }
          }

          for (let di = 0; di < drainRects.length; di += 1) {
            const dr = drainRects[di];
            if (dr === undefined) continue;
            const drainPoly: readonly (readonly [number, number])[] = [
              [dr.x, dr.y],
              [dr.x + dr.w, dr.y],
              [dr.x + dr.w, dr.y + dr.h],
              [dr.x, dr.y + dr.h],
            ];
            if (convexPolysOverlap(patPoly, drainPoly)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs drain[${di}]`);
            }
          }

          for (let mi = 0; mi < mossArcs.length; mi += 1) {
            const ma = mossArcs[mi];
            if (ma !== undefined && segObbOverlapsEllipse(pat, ma)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs moss[${mi}]`);
            }
          }

          for (let ni = 0; ni < notchPolys.length; ni += 1) {
            const np = notchPolys[ni];
            if (np !== undefined && convexPolysOverlap(patPoly, np.pts)) {
              overlaps.push(`${axis}(${gx},${gy})@${sz}px pat[${pi}] vs notch[${ni}]`);
            }
          }
        }
      }
    }
    expect(overlaps, `Expected 0 painted OBB overlaps, got ${overlaps.length}: ${overlaps.slice(0, 8).join('; ')}`).toEqual([]);
  });
});
