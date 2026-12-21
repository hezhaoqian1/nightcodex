import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorMinimapPalette,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  PALETTE,
  hexToRgb,
  registerAlphaTableHexes,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';
import { drawDungeonTile } from '../src/render/tiles';

// =============================================================================
// Color, WCAG 2.1 AA, & Machado 2009 CVD Simulation Utilities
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

function parseRgbaStyle(style: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } {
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

interface ExactRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly arcs: RecordedArc[];
  readonly rects: RecordedRect[];
  readonly fillPts: RecordedPt[];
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
      subStart = null;
      curPt = null;
      ops.push('beginPath');
    },
    moveTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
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
      ops.push(`A(${wcx.toFixed(4)},${wcy.toFixed(4)},${wrx.toFixed(4)},${wry.toFixed(4)},${start.toFixed(4)},${end.toFixed(4)})`);
    },
    closePath(): void {
      if (curPt !== null && subStart !== null) {
        if (Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
          pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        }
        curPt = subStart;
      }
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
    // Upper semicircular vault [PI..0] or full circle/ellipse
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
  isPairStream: boolean,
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
    if (isPairStream) {
      const shift = i % 2 === 0 ? dx : dy;
      expect(
        Math.round(shifted * 100),
        `${label} coord[${i}] scroll shift parity (base=${base}, shift=${shift})`,
      ).toBe(Math.round(base * 100) + shift * 100);
    }
  }
}

// =============================================================================
// 1. 2F Wall-Cap Variant=1 Carved Celadon-Lichen Broken-Stele Pediment Relief
// =============================================================================

describe('Round 5.8-1: 2F wall-cap variant=1 carved celadon-lichen broken-stele pediment relief', () => {
  it('emits recessed dark pediment backing, celadon-lichen patina wash/bar/catchlight, and upper-right cleavage notch distinct from variant=0 and all 10 floor reliefs', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const plaqueBackingStyle = '#135243';
    const frameStyle = withAlpha(p2.wallShadowInk, 0.72);
    const patinaWashStyle = withAlpha('#1C2C21', 0.38);
    const patinaMidStyle = withAlpha('#314939', 0.34);
    const patinaBrightStyle = withAlpha('#506E5A', 0.28);
    const cleavageInkStyle = withAlpha(p2.crackInk, 0.52);

    const rec0 = createExactRecorder();
    const rec1 = createExactRecorder();
    const rec1Repeat = createExactRecorder();
    drawThemedWallCapRelief(rec0.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 0);
    drawThemedWallCapRelief(rec1.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);
    drawThemedWallCapRelief(rec1Repeat.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, 1);

    expect(rec0.getSaveDepth()).toBe(0);
    expect(rec1.getSaveDepth()).toBe(0);
    expect(rec1.ops).toEqual(rec1Repeat.ops);

    // 1. Variant=0 3-column epitaph stele tablet stays intact (0 fills, 2 strokes, no celadon fills).
    expect(rec0.fillCount()).toBe(0);
    expect(rec0.strokeCount()).toBe(2);
    expect(rec0.styles).toEqual([withAlpha(p2.wallTrimStrong, 0.3), frameStyle]);

    // 2. Variant=1 carved broken-stele pediment emits opaque celadon pediment plaque (R64 [64.2] dead wallShadowInk@0.42 removed) + celadon-lichen accents + cleavage notch.
    expect(rec1.ops.join('|')).not.toBe(rec0.ops.join('|'));
    expect(rec1.styles.includes(plaqueBackingStyle), '2F v1 must fill opaque celadon pediment plaque (#135243)').toBe(true);
    expect(rec1.styles.includes(withAlpha(p2.wallShadowInk, 0.42)), '2F v1 retires dead wallShadowInk@0.42 fill').toBe(false);
    expect(rec1.styles.includes(patinaWashStyle), '2F v1 must paint celadon-lichen patina wash (accentDark@0.38)').toBe(true);
    expect(rec1.styles.includes(patinaMidStyle), '2F v1 must draw celadon-lichen crown bar/arch (accentMid@0.34)').toBe(true);
    expect(rec1.styles.includes(patinaBrightStyle), '2F v1 must draw subtle celadon catchlight (accentBright@0.28)').toBe(true);
    expect(rec1.styles.includes(cleavageInkStyle), '2F v1 must carve upper-right cleavage notch (crackInk@0.52)').toBe(true);
    expect(rec1.styles.includes(frameStyle), '2F v1 must carve outer pediment relief frame (wallShadowInk@0.72)').toBe(true);
    const trimSubtleRgb = hexToRgb(p2.wallTrimSubtle);
    const trimSubtlePrefix = `rgba(${trimSubtleRgb.r}, ${trimSubtleRgb.g}, ${trimSubtleRgb.b},`;
    expect(
      rec1.styles.some((s) => s.startsWith(trimSubtlePrefix)),
      '2F v1 must pair cleavage notch with subtle wallTrimSubtle bevel',
    ).toBe(true);
    expect(rec1.arcs.some((a) => a.mode === 'fill' && a.style === plaqueBackingStyle), '2F v1 celadon pediment plaque must include arched stele crown').toBe(true);
    expect(rec1.arcs.some((a) => a.mode === 'stroke' && a.style === frameStyle), '2F v1 outer carved frame must include arched stele crown').toBe(true);

    // 3. Non-binary variants (-1, 2, NaN) resolve deterministically to variant=1.
    for (const nb of [-1, 2, Number.NaN] as const) {
      const nbRec = createExactRecorder();
      drawThemedWallCapRelief(nbRec.ctx, theme2, 0, 0, 48, 48 * 0.68, 1, nb);
      expect(nbRec.getSaveDepth()).toBe(0);
      expect(nbRec.ops).toEqual(rec1.ops);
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

    // 5. Live 2F drawDungeonTile wall grid exercises BOTH variant=0 and variant=1 celadon-lichen pediment!
    let sawV0 = 0;
    let sawV1Celadon = 0;
    for (let gx = 0; gx < 24; gx += 1) {
      const wRec = createExactRecorder();
      drawDungeonTile(
        wRec.ctx,
        { floor: 2, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(wRec.getSaveDepth()).toBe(0);
      if (wRec.styles.includes(patinaWashStyle) && wRec.styles.includes(patinaMidStyle)) {
        sawV1Celadon += 1;
      } else if (wRec.styles.includes(frameStyle)) {
        sawV0 += 1;
      }
    }
    expect(sawV0, '2F live wall tiles must retain variant=0 stele tablets').toBeGreaterThanOrEqual(2);
    expect(sawV1Celadon, '2F live wall tiles must emit variant=1 celadon-lichen pediments').toBeGreaterThanOrEqual(2);
  });

  it('strictly bounds 2F variant=1 inside [rx,rx+rw]x[ry,ry+rh] across 16..64px & extreme boxes, eliminates .xx5 drift across 48..64px, and restores all canvas state on throw', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // 1. Strict bounds across compact, full, and extreme aspect ratios + negative origins.
    const sizes = [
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
        rec.ctx.lineWidth = 3.5;
        rec.ctx.strokeStyle = '#123456';
        rec.ctx.fillStyle = '#654321';
        rec.ctx.globalAlpha = 0.77;

        drawThemedWallCapRelief(rec.ctx, theme2, ox, oy, tc.sz, tc.capH, tc.scale, 1);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('round');
        expect(rec.ctx.lineJoin).toBe('bevel');
        expect(rec.ctx.lineWidth).toBe(3.5);
        expect(rec.ctx.strokeStyle).toBe('#123456');
        expect(rec.ctx.fillStyle).toBe('#654321');
        expect(rec.ctx.globalAlpha).toBe(0.77);

        const rx = ox + padX;
        const ry = oy + padY;
        assertBoundedInBox(rec, rx, ry, rx + rw, ry + rh, `2F wallCap v1 ${tc.label} @(${ox},${oy})`);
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
      drawThemedWallCapRelief(refRec.ctx, theme2, 0, 0, sz, capH, scale, 1);
      expect(refRec.coords.length, `2F wallCap v1 @${sz}px must emit geometry`).toBeGreaterThan(10);

      for (const [dx, dy] of shifts) {
        const shiftRec = createExactRecorder();
        drawThemedWallCapRelief(shiftRec.ctx, theme2, dx, dy, sz, capH, scale, 1);
        expect(shiftRec.segs.length).toBe(refRec.segs.length);
        expect(shiftRec.arcs.length).toBe(refRec.arcs.length);
        for (let i = 0; i < refRec.segs.length; i += 1) {
          const rs = refRec.segs[i];
          const ss = shiftRec.segs[i];
          if (rs !== undefined && ss !== undefined) {
            assertNoCentipixelDrift(
              [rs.x0, rs.y0, rs.x1, rs.y1],
              [ss.x0, ss.y0, ss.x1, ss.y1],
              dx,
              dy,
              true,
              `2F wallCap v1 @${sz}px seg[${i}] shift(${dx},${dy})`,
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
              true,
              `2F wallCap v1 @${sz}px arc[${i}] shift(${dx},${dy})`,
            );
          }
        }
        expect(shiftRec.fillPts.length).toBe(refRec.fillPts.length);
        for (let i = 0; i < refRec.fillPts.length; i += 1) {
          const rp = refRec.fillPts[i];
          const sp = shiftRec.fillPts[i];
          if (rp !== undefined && sp !== undefined) {
            assertNoCentipixelDrift(
              [rp.x, rp.y],
              [sp.x, sp.y],
              dx,
              dy,
              true,
              `2F wallCap v1 @${sz}px fillPt[${i}] shift(${dx},${dy})`,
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

      expect(() => drawThemedWallCapRelief(errRec.ctx, theme2, 0, 0, 48, 32, 1, 1)).toThrow();
      expect(errRec.getSaveDepth()).toBe(0);
      expect(errRec.ctx.lineCap).toBe('round');
      expect(errRec.ctx.lineJoin).toBe('bevel');
      expect(errRec.ctx.lineWidth).toBe(2.75);
      expect(errRec.ctx.strokeStyle).toBe('#ABCDEF');
      expect(errRec.ctx.fillStyle).toBe('#FEDCBA');
      expect(errRec.ctx.globalAlpha).toBe(0.63);
    }

    // 4. Visual luminance hierarchy & wallRim separation on wall-cap pediment.
    const capRgb = hexToRgb(p2.wallCap);
    const backingRgb = blendOverRgb(p2.wallShadowInk, capRgb, 0.42);
    const washRgb = blendOverRgb('#1C2C21', backingRgb, 0.38);
    const midRgb = blendOverRgb('#314939', backingRgb, 0.34);
    const brightRgb = blendOverRgb('#506E5A', backingRgb, 0.28);
    const rimLum = relativeLuminance(p2.wallRimColor);
    expect(rgbLuminance(backingRgb)).toBeLessThan(rgbLuminance(capRgb));
    expect(rgbLuminance(washRgb)).toBeLessThan(rimLum);
    expect(rgbLuminance(midRgb)).toBeLessThan(rimLum);
    expect(rgbLuminance(brightRgb)).toBeLessThan(rimLum);
    expect(lumContrastRatio(rimLum, rgbLuminance(brightRgb))).toBeGreaterThanOrEqual(3.0);

    // 5. Static zero-allocation & red-line hygiene for drawSteleCloisterWallCapPedimentRelief.
    const src = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const fnSig = 'function drawSteleCloisterWallCapPedimentRelief(';
    const fnStart = src.indexOf(fnSig);
    expect(fnStart, 'src/render/floorThemes.ts must define drawSteleCloisterWallCapPedimentRelief').toBeGreaterThan(-1);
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
// 2. 2F Room Stele Plaque & Corridor Celadon-Lichen Mortar Patina
// =============================================================================

describe('Round 5.8-2: 2F room inlaid stele plaque & cloister corridor celadon-lichen mortar patina', () => {
  it('enriches 2F room inlaid stele plaques (Variants A & B) with stacked celadon-lichen bezel/crevice patina strictly <= 0.022 L, >= 4.5:1 Normal & Machado P/D/T, disjoint Variant B chasm, open-moat clearance & [1..64] bounds with zero .xx5 drift', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const plaquePrimaryFillStyle = withAlpha(p2.floorWash, 0.84);
    const plaqueShardFillStyle = withAlpha(p2.floorWash, 0.64);
    const accentDarkRgb = hexToRgb('#1C2C21');
    const accentMidRgb = hexToRgb('#314939');
    const celadonDarkPrefix = `rgba(${accentDarkRgb.r}, ${accentDarkRgb.g}, ${accentDarkRgb.b},`;
    const celadonMidPrefix = `rgba(${accentMidRgb.r}, ${accentMidRgb.g}, ${accentMidRgb.b},`;

    let sampleA: readonly [number, number] | null = null;
    let sampleB: readonly [number, number] | null = null;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        const hasPrimary = rec.styles.includes(plaquePrimaryFillStyle);
        const hasShard = rec.styles.includes(plaqueShardFillStyle);
        if (hasPrimary && !hasShard && sampleA === null) sampleA = [gx, gy];
        if (hasPrimary && hasShard && sampleB === null) sampleB = [gx, gy];
      }
    }
    expect(sampleA, 'must find a 2F Variant A upright stele plaque').not.toBeNull();
    expect(sampleB, 'must find a 2F Variant B cleaved stele plaque').not.toBeNull();

    const plaqueSamples: Array<readonly [string, number, number]> = [];
    if (sampleA !== null) plaqueSamples.push(['plaqueA', sampleA[0], sampleA[1]]);
    if (sampleB !== null) plaqueSamples.push(['plaqueB', sampleB[0], sampleB[1]]);

    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const plaqueFaceRgb = blendOverRgb(p2.floorWash, floorBaseRgb, 0.84);
    const mortisePitRgb = blendOverRgb(p2.abyssBg, floorBaseRgb, 0.74);
    const wallCapLum = relativeLuminance(p2.wallCap);

    const substrates = [
      ['mortisePit', mortisePitRgb],
      ['floorBase', floorBaseRgb],
      ['plaqueFace', plaqueFaceRgb],
      ['floorWash', floorWashRgb],
    ] as const;

    for (const [tag, gx, gy] of plaqueSamples) {
      const rec48 = createExactRecorder();
      drawThemedFloorSurface(rec48.ctx, theme2, gx, gy, 0, 0, 48, 'none');
      expect(rec48.getSaveDepth()).toBe(0);

      const darkStyles = Array.from(new Set(rec48.styles.filter((s) => s.startsWith(celadonDarkPrefix))));
      const midStyles = Array.from(new Set(rec48.styles.filter((s) => s.startsWith(celadonMidPrefix))));
      expect(darkStyles.length, `2F ${tag} must emit celadon-lichen accentDark patina`).toBeGreaterThanOrEqual(1);
      expect(midStyles.length, `2F ${tag} must emit celadon-lichen accentMid bezel patina`).toBeGreaterThanOrEqual(1);

      // Every single AND stacked (substrate -> accentDark -> accentMid) celadon patina layer must stay strictly
      // L <= 0.022 < L(wallCap) and clear >= 4.5:1 Normal + Machado P/D/T across all substrates & 9 foregrounds!
      for (const token of [...darkStyles, ...midStyles]) {
        const rgba = parseRgbaStyle(token);
        for (const [subName, subRgb] of substrates) {
          const comp = compositeRgbaOver(rgba, subRgb);
          const lum = rgbLuminance(comp);
          expect(lum, `2F ${tag} ${token} over ${subName} L=${lum.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(lum, `2F ${tag} ${token} over ${subName} L < wallCap`).toBeLessThan(wallCapLum);

          for (const [fgName, fgHex] of NINE_FOREGROUNDS) {
            const fgRgb = hexToRgb(fgHex);
            const normalCr = lumContrastRatio(rgbLuminance(fgRgb), lum);
            expect(normalCr, `2F ${tag} ${token} over ${subName} vs ${fgName} [Normal]=${normalCr.toFixed(3)}`).toBeGreaterThanOrEqual(4.5);
            for (const [modeName, matrix] of CVD_MODES) {
              const cvdCr = lumContrastRatio(
                simulatedLuminanceRgb(fgRgb, matrix),
                simulatedLuminanceRgb(comp, matrix),
              );
              expect(cvdCr, `2F ${tag} ${token} over ${subName} vs ${fgName} [${modeName}]=${cvdCr.toFixed(3)}`).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }

      for (const darkToken of darkStyles) {
        const darkRgba = parseRgbaStyle(darkToken);
        for (const midToken of midStyles) {
          const midRgba = parseRgbaStyle(midToken);
          for (const [subName, subRgb] of substrates) {
            const stacked = compositeRgbaOver(midRgba, compositeRgbaOver(darkRgba, subRgb));
            const stackedLum = rgbLuminance(stacked);
            expect(
              stackedLum,
              `2F ${tag} stacked ${subName} -> ${darkToken} -> ${midToken} L=${stackedLum.toFixed(6)} <= 0.022`,
            ).toBeLessThanOrEqual(0.022);
            expect(
              stackedLum,
              `2F ${tag} stacked ${subName} -> ${darkToken} -> ${midToken} L < wallCap`,
            ).toBeLessThan(wallCapLum);

            for (const [fgName, fgHex] of NINE_FOREGROUNDS) {
              const fgRgb = hexToRgb(fgHex);
              const normalCr = lumContrastRatio(rgbLuminance(fgRgb), stackedLum);
              expect(
                normalCr,
                `2F ${tag} stacked ${subName} -> ${darkToken} -> ${midToken} vs ${fgName} [Normal]=${normalCr.toFixed(3)}`,
              ).toBeGreaterThanOrEqual(4.5);
              for (const [modeName, matrix] of CVD_MODES) {
                const cvdCr = lumContrastRatio(
                  simulatedLuminanceRgb(fgRgb, matrix),
                  simulatedLuminanceRgb(stacked, matrix),
                );
                expect(
                  cvdCr,
                  `2F ${tag} stacked ${subName} -> ${darkToken} -> ${midToken} vs ${fgName} [${modeName}]=${cvdCr.toFixed(3)}`,
                ).toBeGreaterThanOrEqual(4.5);
              }
            }
          }
        }
      }

      // Strict bounds across [1, 4, 6, 8, 12, 16, 24, 32, 48, 64] & negative origins,
      // plus open-moat bezelMossLW clearance (incl. size=12) and Variant B chasm-vs-corner-moss disjointness!
      const isUpright = tag === 'plaqueA';
      for (const sz of [1, 4, 6, 8, 12, 16, 24, 32, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [-48, -96],
        ] as const) {
          const rec = createExactRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, gx, gy, ox, oy, sz, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          for (const c of rec.coords) {
            expect(Number.isFinite(c), `2F ${tag} @${sz}px (${ox},${oy}) coord finite`).toBe(true);
          }

          const darkMossRects = rec.rects.filter((r) => r.mode === 'fill' && r.style.startsWith(celadonDarkPrefix));
          const bezelMossSegs = rec.segs.filter((s) => s.style.startsWith(celadonMidPrefix));

          if (sz >= 4) {
            assertBoundedInBox(rec, ox, oy, ox + sz, oy + sz, `2F ${tag} @${sz}px (${ox},${oy})`);
          }

          if (sz < 12) {
            expect(darkMossRects.length, `2F ${tag} @${sz}px gates accentDark moss at >= 12px`).toBe(0);
            expect(bezelMossSegs.length, `2F ${tag} @${sz}px gates accentMid bezel moss at >= 12px`).toBe(0);
          } else if (ox === 0 && oy === 0) {
            // 1. Disjointness of corner moss & Variant B central chasm moss rects (zero double-stacking!).
            expect(
              darkMossRects.length,
              `2F ${tag} @${sz}px emits ${isUpright ? 2 : 3} accentDark moss rects`,
            ).toBe(isUpright ? 2 : 3);
            for (let i = 0; i < darkMossRects.length; i += 1) {
              const a = darkMossRects[i];
              if (a === undefined) continue;
              expect(a.w, `2F ${tag} @${sz}px mossRect[${i}] w > 0`).toBeGreaterThan(0);
              expect(a.h, `2F ${tag} @${sz}px mossRect[${i}] h > 0`).toBeGreaterThan(0);
              for (let j = i + 1; j < darkMossRects.length; j += 1) {
                const b = darkMossRects[j];
                if (b === undefined) continue;
                const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                expect(
                  overlapX <= 1e-6 || overlapY <= 1e-6,
                  `2F ${tag} @${sz}px mossRect[${i}] and mossRect[${j}] must be strictly disjoint (overlapX=${overlapX.toFixed(4)}, overlapY=${overlapY.toFixed(4)})`,
                ).toBe(true);
              }
            }

            // 2. bezelMossLW must stay strictly inside the open moat between mortise borderLW & stele outlineLW!
            const scale = sz / 48;
            const bedX = sz * (isUpright ? 0.235 : 0.215);
            const bedY = sz * (isUpright ? 0.175 : 0.22);
            const bedW = sz * (isUpright ? 0.53 : 0.57);
            const bedH = sz * (isUpright ? 0.65 : 0.56);
            const borderLW = Math.max(0.45, 1.0 * scale);
            const outlineLW = Math.max(0.45, 1.0 * scale);
            const gap = Math.min(bedW * 0.17, Math.max(sz * 0.05, (borderLW + outlineLW) * 0.5 + 0.2));
            const openMoat = gap - (borderLW + outlineLW) * 0.5;
            expect(bezelMossSegs.length, `2F ${tag} @${sz}px emits 4 bezel moss L-segments`).toBe(4);
            for (const s of bezelMossSegs) {
              expect(
                s.lineWidth,
                `2F ${tag} @${sz}px bezelMossLW=${s.lineWidth.toFixed(4)} < openMoat=${openMoat.toFixed(4)}`,
              ).toBeLessThan(openMoat);
              const hw = s.lineWidth * 0.5;
              const isVert = Math.abs(s.x0 - s.x1) < 1e-6;
              if (isVert) {
                const isLeft = s.x0 < bedX + bedW * 0.5;
                if (isLeft) {
                  expect(s.x0 - hw, `2F ${tag} @${sz}px left bezel clears mortise border`).toBeGreaterThan(bedX + borderLW * 0.5);
                  expect(s.x0 + hw, `2F ${tag} @${sz}px left bezel clears stele outline`).toBeLessThan(bedX + gap - outlineLW * 0.5);
                } else {
                  expect(s.x0 - hw, `2F ${tag} @${sz}px right bezel clears stele outline`).toBeGreaterThan(bedX + bedW - gap + outlineLW * 0.5);
                  expect(s.x0 + hw, `2F ${tag} @${sz}px right bezel clears mortise border`).toBeLessThan(bedX + bedW - borderLW * 0.5);
                }
              } else {
                const isTop = s.y0 < bedY + bedH * 0.5;
                if (isTop) {
                  expect(s.y0 - hw, `2F ${tag} @${sz}px top bezel clears mortise border`).toBeGreaterThan(bedY + borderLW * 0.5);
                  expect(s.y0 + hw, `2F ${tag} @${sz}px top bezel clears stele outline`).toBeLessThan(bedY + gap - outlineLW * 0.5);
                } else {
                  expect(s.y0 - hw, `2F ${tag} @${sz}px bottom bezel clears stele outline`).toBeGreaterThan(bedY + bedH - gap + outlineLW * 0.5);
                  expect(s.y0 + hw, `2F ${tag} @${sz}px bottom bezel clears mortise border`).toBeLessThan(bedY + bedH - borderLW * 0.5);
                }
              }
            }
          }
        }
      }

      // Zero .xx5 centipixel drift on celadon patina segments/rects across 48..64px and integer scroll shifts.
      for (let sz = 48; sz <= 64; sz += 1) {
        const ref = createExactRecorder();
        drawThemedFloorSurface(ref.ctx, theme2, gx, gy, 0, 0, sz, 'none');
        const refPatinaSegs = ref.segs.filter(
          (s) => s.style.startsWith(celadonDarkPrefix) || s.style.startsWith(celadonMidPrefix),
        );
        const refPatinaRects = ref.rects.filter(
          (r) => r.style.startsWith(celadonDarkPrefix) || r.style.startsWith(celadonMidPrefix),
        );
        expect(refPatinaSegs.length + refPatinaRects.length, `2F ${tag} @${sz}px emits celadon patina ops`).toBeGreaterThan(0);

        for (const [dx, dy] of [
          [17, 29],
          [137, 513],
        ] as const) {
          const sh = createExactRecorder();
          drawThemedFloorSurface(sh.ctx, theme2, gx, gy, dx, dy, sz, 'none');
          const shPatinaSegs = sh.segs.filter(
            (s) => s.style.startsWith(celadonDarkPrefix) || s.style.startsWith(celadonMidPrefix),
          );
          const shPatinaRects = sh.rects.filter(
            (r) => r.style.startsWith(celadonDarkPrefix) || r.style.startsWith(celadonMidPrefix),
          );
          expect(shPatinaSegs.length).toBe(refPatinaSegs.length);
          expect(shPatinaRects.length).toBe(refPatinaRects.length);
          for (let i = 0; i < refPatinaSegs.length; i += 1) {
            const rs = refPatinaSegs[i];
            const ss = shPatinaSegs[i];
            if (rs !== undefined && ss !== undefined) {
              assertNoCentipixelDrift(
                [rs.x0, rs.y0, rs.x1, rs.y1],
                [ss.x0, ss.y0, ss.x1, ss.y1],
                dx,
                dy,
                true,
                `2F ${tag} @${sz}px celadon seg[${i}]`,
              );
            }
          }
          for (let i = 0; i < refPatinaRects.length; i += 1) {
            const rr = refPatinaRects[i];
            const sr = shPatinaRects[i];
            if (rr !== undefined && sr !== undefined) {
              assertNoCentipixelDrift(
                [rr.x, rr.y, rr.x + rr.w, rr.y + rr.h],
                [sr.x, sr.y, sr.x + sr.w, sr.y + sr.h],
                dx,
                dy,
                true,
                `2F ${tag} @${sz}px celadon rect[${i}]`,
              );
            }
          }
        }
      }
    }
  });

  it('enriches 2F cloister corridors (H & V) with stacked celadon-lichen curb-seam mortar ticks strictly <= 0.022 L, >= 4.5:1 CVD, railStrong/fillet & doorway-sill safe across [1..64], and zero .xx5 drift across multi-tile 48..64px', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const accentDarkRgb = hexToRgb('#1C2C21');
    const accentMidRgb = hexToRgb('#314939');
    const celadonDarkPrefix = `rgba(${accentDarkRgb.r}, ${accentDarkRgb.g}, ${accentDarkRgb.b},`;
    const celadonMidPrefix = `rgba(${accentMidRgb.r}, ${accentMidRgb.g}, ${accentMidRgb.b},`;
    const railStrongStyle = withAlpha(p2.wallTrimStrong, 0.018);
    const filletStyle = withAlpha(p2.wallTrimSubtle, 0.037);
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const wash78Rgb = blendOverRgb(p2.floorWash, floorBaseRgb, 0.78);
    const wallCapLum = relativeLuminance(p2.wallCap);

    const substrates = [
      ['floorBase', floorBaseRgb],
      ['wash78', wash78Rgb],
      ['floorWash', floorWashRgb],
    ] as const;

    for (const axis of ['horizontal', 'vertical'] as readonly CorridorAxis[]) {
      const horiz = axis === 'horizontal';
      for (let i = 0; i < 6; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const rec48 = createExactRecorder();
        drawThemedFloorSurface(rec48.ctx, theme2, gx, gy, 0, 0, 48, axis);
        expect(rec48.getSaveDepth()).toBe(0);

        const darkCurbSegs = rec48.segs.filter((s) => s.style.startsWith(celadonDarkPrefix));
        const midCurbSegs = rec48.segs.filter((s) => s.style.startsWith(celadonMidPrefix));
        expect(darkCurbSegs.length, `2F ${axis} corridor (${gx},${gy}) must emit celadon accentDark curb mortar ticks`).toBeGreaterThanOrEqual(4);
        expect(midCurbSegs.length, `2F ${axis} corridor (${gx},${gy}) must emit celadon accentMid curb mortar ticks`).toBeGreaterThanOrEqual(4);

        // Verify single AND stacked (substrate -> accentDark -> accentMid) luminance <= 0.022 < wallCap
        // and Normal + Machado P/D/T >= 4.5:1 across all substrates & 9 foregrounds!
        const uniqueDarkStyles = Array.from(new Set(darkCurbSegs.map((s) => s.style)));
        const uniqueMidStyles = Array.from(new Set(midCurbSegs.map((s) => s.style)));
        for (const token of [...uniqueDarkStyles, ...uniqueMidStyles]) {
          const rgba = parseRgbaStyle(token);
          for (const [subName, subRgb] of substrates) {
            const comp = compositeRgbaOver(rgba, subRgb);
            const lum = rgbLuminance(comp);
            expect(lum, `2F corridor ${token} over ${subName} L=${lum.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);
            expect(lum, `2F corridor ${token} over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
            for (const [fgName, fgHex] of NINE_FOREGROUNDS) {
              const fgRgb = hexToRgb(fgHex);
              expect(
                lumContrastRatio(rgbLuminance(fgRgb), lum),
                `2F corridor ${token} over ${subName} vs ${fgName} [Normal] >= 4.5`,
              ).toBeGreaterThanOrEqual(4.5);
              for (const [modeName, matrix] of CVD_MODES) {
                expect(
                  lumContrastRatio(
                    simulatedLuminanceRgb(fgRgb, matrix),
                    simulatedLuminanceRgb(comp, matrix),
                  ),
                  `2F corridor ${token} over ${subName} vs ${fgName} [${modeName}] >= 4.5`,
                ).toBeGreaterThanOrEqual(4.5);
              }
            }
          }
        }

        for (const darkToken of uniqueDarkStyles) {
          const darkRgba = parseRgbaStyle(darkToken);
          for (const midToken of uniqueMidStyles) {
            const midRgba = parseRgbaStyle(midToken);
            for (const [subName, subRgb] of substrates) {
              const stacked = compositeRgbaOver(midRgba, compositeRgbaOver(darkRgba, subRgb));
              const stackedLum = rgbLuminance(stacked);
              expect(
                stackedLum,
                `2F corridor stacked ${subName} -> ${darkToken} -> ${midToken} L=${stackedLum.toFixed(6)} <= 0.022`,
              ).toBeLessThanOrEqual(0.022);
              expect(
                stackedLum,
                `2F corridor stacked ${subName} -> ${darkToken} -> ${midToken} L < wallCap`,
              ).toBeLessThan(wallCapLum);
              for (const [fgName, fgHex] of NINE_FOREGROUNDS) {
                const fgRgb = hexToRgb(fgHex);
                expect(
                  lumContrastRatio(rgbLuminance(fgRgb), stackedLum),
                  `2F corridor stacked ${subName} -> ${darkToken} -> ${midToken} vs ${fgName} [Normal] >= 4.5`,
                ).toBeGreaterThanOrEqual(4.5);
                for (const [modeName, matrix] of CVD_MODES) {
                  expect(
                    lumContrastRatio(
                      simulatedLuminanceRgb(fgRgb, matrix),
                      simulatedLuminanceRgb(stacked, matrix),
                    ),
                    `2F corridor stacked ${subName} -> ${darkToken} -> ${midToken} vs ${fgName} [${modeName}] >= 4.5`,
                  ).toBeGreaterThanOrEqual(4.5);
                }
              }
            }
          }
        }

        // Strict bounds, doorway sill clearance (0.14*sz, 0.86*sz), & railStrong/fillet clearance across [1..64].
        for (const sz of [1, 4, 6, 8, 12, 16, 24, 32, 40, 48, 64] as const) {
          const rec = createExactRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, sz, axis);
          expect(rec.getSaveDepth()).toBe(0);
          assertBoundedInBox(rec, 0, 0, sz, sz, `2F ${axis} corridor (${gx},${gy}) @${sz}px`);
          const patinaSegs = rec.segs.filter(
            (s) => s.style.startsWith(celadonDarkPrefix) || s.style.startsWith(celadonMidPrefix),
          );
          if (sz < 12) {
            expect(patinaSegs.length, `2F ${axis} @${sz}px gates celadon curb ticks at >= 12px`).toBe(0);
            continue;
          }
          expect(patinaSegs.length, `2F ${axis} @${sz}px emits celadon curb ticks`).toBeGreaterThanOrEqual(4);
          if (sz >= 40) {
            expect(patinaSegs.length, `2F ${axis} @${sz}px emits both outer & inner curb ticks`).toBe(8);
          }

          const railSegs = rec.segs.filter((s) => s.style === railStrongStyle);
          const filletSegs = rec.segs.filter((s) => s.style === filletStyle);
          expect(railSegs.length, `2F ${axis} @${sz}px has 2 railStrong rails`).toBe(2);
          expect(filletSegs.length, `2F ${axis} @${sz}px has 2 inner fillets`).toBe(2);

          for (const s of patinaSegs) {
            const aMin = (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1)) - s.lineWidth * 0.5;
            const aMax = (horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1)) + s.lineWidth * 0.5;
            expect(aMin, `2F ${axis} @${sz}px curb patina clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(aMax, `2F ${axis} @${sz}px curb patina clears 0.86 doorway`).toBeLessThan(sz * 0.86);

            const c = horiz ? s.y0 : s.x0;
            const cMin = c - s.lineWidth * 0.5;
            const cMax = c + s.lineWidth * 0.5;
            for (const f of filletSegs) {
              const fc = horiz ? f.y0 : f.x0;
              const fMin = fc - f.lineWidth * 0.5;
              const fMax = fc + f.lineWidth * 0.5;
              expect(
                cMax < fMin || cMin > fMax,
                `2F ${axis} @${sz}px curb tick [${cMin.toFixed(4)},${cMax.toFixed(4)}] must clear fillet [${fMin.toFixed(4)},${fMax.toFixed(4)}]`,
              ).toBe(true);
            }

            const isOuter = Math.abs(c - sz * 0.17) < 1e-4 || Math.abs(c - sz * 0.83) < 1e-4;
            if (!isOuter || sz >= 24) {
              for (const r of railSegs) {
                const rc = horiz ? r.y0 : r.x0;
                const rMin = rc - r.lineWidth * 0.5;
                const rMax = rc + r.lineWidth * 0.5;
                expect(
                  cMax < rMin || cMin > rMax,
                  `2F ${axis} @${sz}px ${isOuter ? 'outer' : 'inner'} curb tick [${cMin.toFixed(4)},${cMax.toFixed(4)}] must clear railStrong [${rMin.toFixed(4)},${rMax.toFixed(4)}]`,
                ).toBe(true);
              }
            }
          }
        }
      }

      // Multi-tile zero .xx5 centipixel drift on celadon curb patina ticks across 48..64px & integer scroll shifts,
      // explicitly including a patinaMinA/patinaMaxA-clamped corridor tile!
      let clampedCoord: readonly [number, number] | null = null;
      const driftCoords: Array<readonly [number, number]> = [];
      for (let step = 0; step < 80; step += 1) {
        const gx = horiz ? step : 3;
        const gy = horiz ? 3 : step;
        const probe = createExactRecorder();
        drawThemedFloorSurface(probe.ctx, theme2, gx, gy, 0, 0, 48, axis);
        const probeSegs = probe.segs.filter(
          (s) => s.style.startsWith(celadonDarkPrefix) || s.style.startsWith(celadonMidPrefix),
        );
        const isClamped = probeSegs.some((s) => {
          const a0 = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
          const a1 = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
          return Math.abs(a0 - 48 * 0.17) < 1e-5 || Math.abs(a1 - 48 * 0.83) < 1e-5;
        });
        if (isClamped && clampedCoord === null) {
          clampedCoord = [gx, gy];
          driftCoords.push([gx, gy]);
        } else if (!isClamped && driftCoords.length < 3) {
          driftCoords.push([gx, gy]);
        }
        if (clampedCoord !== null && driftCoords.length >= 4) break;
      }
      expect(clampedCoord, `2F ${axis} must find a patinaMinA/patinaMaxA-clamped corridor tile`).not.toBeNull();
      expect(driftCoords.length, `2F ${axis} must cover multiple corridor coords in drift loop`).toBeGreaterThanOrEqual(4);

      for (const [dgx, dgy] of driftCoords) {
        for (let sz = 48; sz <= 64; sz += 1) {
          const ref = createExactRecorder();
          drawThemedFloorSurface(ref.ctx, theme2, dgx, dgy, 0, 0, sz, axis);
          const refSegs = ref.segs.filter(
            (s) => s.style.startsWith(celadonDarkPrefix) || s.style.startsWith(celadonMidPrefix),
          );
          expect(refSegs.length).toBe(8);
          for (const [dx, dy] of [
            [17, 29],
            [137, 513],
          ] as const) {
            const sh = createExactRecorder();
            drawThemedFloorSurface(sh.ctx, theme2, dgx, dgy, dx, dy, sz, axis);
            const shSegs = sh.segs.filter(
              (s) => s.style.startsWith(celadonDarkPrefix) || s.style.startsWith(celadonMidPrefix),
            );
            expect(shSegs.length).toBe(refSegs.length);
            for (let i = 0; i < refSegs.length; i += 1) {
              const rs = refSegs[i];
              const ss = shSegs[i];
              if (rs !== undefined && ss !== undefined) {
                assertNoCentipixelDrift(
                  [rs.x0, rs.y0, rs.x1, rs.y1],
                  [ss.x0, ss.y0, ss.x1, ss.y1],
                  dx,
                  dy,
                  true,
                  `2F ${axis} (${dgx},${dgy}) @${sz}px curb patina seg[${i}]`,
                );
              }
            }
          }
        }
      }
    }
  });
});

// =============================================================================
// 3. @mon-core [R56-4] Part 2 — Module-Init registerAlphaTableHexes for 2F-5F
// =============================================================================

describe('Round 5.8-3: @mon-core [R56-4] Part 2 module-init Tier-1 registerAlphaTableHexes for Floors 2-5', () => {
  it('pre-registers every FLOOR_THEMES[2..5] & FLOOR_MINIMAP_PALETTES[2..5] hex into Tier-1 at module load with zero Tier-2 WITH_ALPHA_CACHE LRU churn', () => {
    const hexRe = /^#[0-9A-Fa-f]{6}$/;
    const all2F5FHexes = new Set<string>();
    for (const floor of [2, 3, 4, 5] as readonly FloorNumber[]) {
      for (const val of Object.values(FLOOR_THEMES[floor].palette)) {
        if (hexRe.test(val)) all2F5FHexes.add(val);
      }
      for (const val of Object.values(getFloorMinimapPalette(floor))) {
        if (hexRe.test(val)) all2F5FHexes.add(val);
      }
    }
    const hexList = Array.from(all2F5FHexes);
    expect(hexList.length, 'Floors 2-5 must have substantial unique palette & minimap hexes').toBeGreaterThanOrEqual(40);

    // 1. Re-registering all 2F-5F hexes must be a 100% idempotent no-op (0 Map.set) — proving module load ALREADY registered them!
    const regSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      registerAlphaTableHexes(hexList);
      expect(regSetSpy, 'All 2F-5F palette & minimap hexes must already be pre-registered into Tier-1 at floorThemes.ts module load').not.toHaveBeenCalled();
    } finally {
      regSetSpy.mockRestore();
    }

    // 2. Flood Tier-2 WITH_ALPHA_CACHE with 1,500 non-registered transient hexes.
    for (let i = 0; i < 1500; i += 1) {
      const transient = `#${(0x550000 + (i % 11)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transient, ((i % 250) + 1) / 251);
    }

    // 3. Repeated withAlpha() across EVERY 2F-5F palette & minimap hex (upper & lower case) across varied alphas
    //    must hit Tier-1 PALETTE_ALPHA_TABLES directly with ZERO Map.set / Map.delete Tier-2 LRU churn!
    const sampleAlphas = [0, 0.12, 0.22, 0.28, 0.38, 0.52, 0.72, 0.96, 1] as const;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of hexList) {
        const { r, g, b } = hexToRgb(hex);
        for (const variant of [hex, hex.toUpperCase(), hex.toLowerCase()] as const) {
          for (const alpha of sampleAlphas) {
            expect(withAlpha(variant, alpha)).toBe(`rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`);
          }
        }
      }
      expect(mapSetSpy, 'Tier-1 2F-5F withAlpha lookups must cause 0 Tier-2 Map.set writes').not.toHaveBeenCalled();
      expect(mapDeleteSpy, 'Tier-1 2F-5F withAlpha lookups must cause 0 Tier-2 Map.delete evictions').not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
    }

    // 4. Static proof that src/render/floorThemes.ts imports and invokes registerAlphaTableHexes at module load.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    expect(themesSrc).toMatch(/import\s*\{[^}]*\bregisterAlphaTableHexes\b[^}]*\}\s*from\s*'\.\/palette'/);
    expect(themesSrc).toContain('registerAlphaTableHexes(');
  });
});

// =============================================================================
// 4. Audit 58015cfb #6 [P2] — 2F-5F Minimap Explored Floor Readability vs bg
// =============================================================================

describe('Audit 58015cfb #6 [P2]: 2F-5F minimap floorExplored vs bg readability across Normal + Machado P/D/T', () => {
  it('lifts 2F-5F minimap floorExplored contrast vs bg to >= 1.18:1 across Normal + Machado P/D/T while preserving monotonic hierarchy, wall/rim/marker contrast, and Floor 1 PALETTE lock', () => {
    const f1Mini = getFloorMinimapPalette(1);
    expect(f1Mini.bg).toBe(PALETTE.bgAbyss);
    expect(f1Mini.floorExplored).toBe(PALETTE.bgIndigo);
    expect(f1Mini.floorVisible).toBe(PALETTE.bgPanel);
    expect(f1Mini.wallExplored).toBe(PALETTE.inkMid);
    expect(f1Mini.wallVisible).toBe(PALETTE.inkWash);

    const amberRgb = hexToRgb(PALETTE.amberBright);
    const jadeRgb = hexToRgb(PALETTE.jadeBright);

    for (const floor of [2, 3, 4, 5] as const) {
      const m = getFloorMinimapPalette(floor);
      const bgRgb = hexToRgb(m.bg);
      const feRgb = hexToRgb(m.floorExplored);
      const fvRgb = hexToRgb(m.floorVisible);
      const weRgb = hexToRgb(m.wallExplored);
      const wvRgb = hexToRgb(m.wallVisible);
      const rimRgb = hexToRgb(m.wallRim);

      // 1. Audit 58015cfb #6 core fix: explored floor rooms/corridors separate cleanly from abyss bg in Normal + Machado P/D/T!
      const feBgNormal = lumContrastRatio(rgbLuminance(feRgb), rgbLuminance(bgRgb));
      expect(
        feBgNormal,
        `${floor}F minimap CR(floorExplored=${m.floorExplored}, bg=${m.bg}) [Normal]=${feBgNormal.toFixed(3)} >= 1.18`,
      ).toBeGreaterThanOrEqual(1.18);
      for (const [modeName, matrix] of CVD_MODES) {
        const feBgCvd = lumContrastRatio(
          simulatedLuminanceRgb(feRgb, matrix),
          simulatedLuminanceRgb(bgRgb, matrix),
        );
        expect(
          feBgCvd,
          `${floor}F minimap CR(floorExplored=${m.floorExplored}, bg=${m.bg}) [${modeName}]=${feBgCvd.toFixed(3)} >= 1.18`,
        ).toBeGreaterThanOrEqual(1.18);
      }

      // 2. Full monotonic 5-tier luminance ramp + inter-tier contrast invariants.
      const lBg = rgbLuminance(bgRgb);
      const lFe = rgbLuminance(feRgb);
      const lFv = rgbLuminance(fvRgb);
      const lWe = rgbLuminance(weRgb);
      const lWv = rgbLuminance(wvRgb);
      const lRim = rgbLuminance(rimRgb);
      expect(lBg).toBeLessThan(lFe);
      expect(lFe).toBeLessThan(lFv);
      expect(lFv).toBeLessThan(lWe);
      expect(lWe).toBeLessThan(lWv);
      expect(lumContrastRatio(lFv, lFe), `${floor}F floorVisible vs floorExplored >= 1.10`).toBeGreaterThanOrEqual(1.10);
      expect(lumContrastRatio(lWe, lFv), `${floor}F wallExplored vs floorVisible >= 1.25`).toBeGreaterThanOrEqual(1.25);
      expect(lumContrastRatio(lWe, lFe), `${floor}F wallExplored vs floorExplored >= 1.45`).toBeGreaterThanOrEqual(1.45);
      expect(lumContrastRatio(lWv, lFv), `${floor}F wallVisible vs floorVisible >= 1.65`).toBeGreaterThanOrEqual(1.65);
      expect(lumContrastRatio(lWv, lWe), `${floor}F wallVisible vs wallExplored >= 1.25`).toBeGreaterThanOrEqual(1.25);
      expect(lumContrastRatio(lRim, lWv), `${floor}F wallRim vs wallVisible >= 4.0`).toBeGreaterThanOrEqual(4.0);
      expect(lumContrastRatio(lRim, lFv), `${floor}F wallRim vs floorVisible >= 5.5`).toBeGreaterThanOrEqual(5.5);

      // 3. Explored perimeter rim (>= 3.0:1) & Vault/Secret markers (>= 4.5:1) remain WCAG-safe across Normal + P/D/T.
      const rimOnWall = blendOverRgb(m.wallRim, weRgb, 0.72);
      const rimOnFloor = blendOverRgb(m.wallRim, feRgb, 0.72);
      expect(lumContrastRatio(rgbLuminance(rimOnWall), lWe), `${floor}F rimOnWall [Normal] >= 3.0`).toBeGreaterThanOrEqual(3.0);
      expect(lumContrastRatio(rgbLuminance(rimOnFloor), lWe), `${floor}F rimOnFloor [Normal] >= 3.0`).toBeGreaterThanOrEqual(3.0);
      expect(lumContrastRatio(rgbLuminance(amberRgb), lFv), `${floor}F amberBright vs floorVisible [Normal] >= 4.5`).toBeGreaterThanOrEqual(4.5);
      expect(lumContrastRatio(rgbLuminance(jadeRgb), lFv), `${floor}F jadeBright vs floorVisible [Normal] >= 4.5`).toBeGreaterThanOrEqual(4.5);
      for (const [modeName, matrix] of CVD_MODES) {
        const weSim = simulatedLuminanceRgb(weRgb, matrix);
        const fvSim = simulatedLuminanceRgb(fvRgb, matrix);
        const feSim = simulatedLuminanceRgb(feRgb, matrix);
        expect(lumContrastRatio(simulatedLuminanceRgb(rimOnWall, matrix), weSim), `${floor}F rimOnWall [${modeName}]`).toBeGreaterThanOrEqual(3.0);
        expect(lumContrastRatio(simulatedLuminanceRgb(rimOnFloor, matrix), weSim), `${floor}F rimOnFloor [${modeName}]`).toBeGreaterThanOrEqual(3.0);
        expect(lumContrastRatio(simulatedLuminanceRgb(amberRgb, matrix), fvSim), `${floor}F amber vs fv [${modeName}]`).toBeGreaterThanOrEqual(4.5);
        expect(lumContrastRatio(simulatedLuminanceRgb(amberRgb, matrix), feSim), `${floor}F amber vs fe [${modeName}]`).toBeGreaterThanOrEqual(4.5);
        expect(lumContrastRatio(simulatedLuminanceRgb(jadeRgb, matrix), fvSim), `${floor}F jade vs fv [${modeName}]`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('Audit a5978c61 #4 [P1]: 2F-5F composited wallTrimStrong coping (0.96) & overhang lip (0.94) over wallCap clear WCAG 1.4.11 >= 3.0:1 across Normal + Machado P/D/T', () => {
    for (const floor of [2, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const capRgb = hexToRgb(p.wallCap);
      const capLum = rgbLuminance(capRgb);
      for (const alpha of [0.96, 0.94] as const) {
        const comp = blendOverRgb(p.wallTrimStrong, capRgb, alpha);
        const normalCr = lumContrastRatio(rgbLuminance(comp), capLum);
        expect(
          normalCr,
          `${floor}F wallTrimStrong(${p.wallTrimStrong})@${alpha} over wallCap(${p.wallCap}) [Normal]=${normalCr.toFixed(3)} >= 3.0`,
        ).toBeGreaterThanOrEqual(3.0);
        for (const [modeName, matrix] of CVD_MODES) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(comp, matrix),
            simulatedLuminanceRgb(capRgb, matrix),
          );
          expect(
            cvdCr,
            `${floor}F wallTrimStrong(${p.wallTrimStrong})@${alpha} over wallCap(${p.wallCap}) [${modeName}]=${cvdCr.toFixed(3)} >= 3.0`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }
    }
  });
});
