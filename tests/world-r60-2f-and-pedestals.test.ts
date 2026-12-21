import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  FLOOR_SEAL_PEDESTAL_MIN_TILE_SIZE,
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawCorridorDepthPass,
  drawDungeonTile,
  drawDungeonViewport,
  drawFloorCoupledSealPedestal,
  drawPatrolLanternBeacon,
  traceCorrodeTideCornerFallbackWedges,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Color, WCAG 2.1 AA, & Machado 2009 Severity-1.0 CVD Utilities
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

const ALL_FOREGROUNDS_AND_MARKERS: ReadonlyArray<readonly [string, string]> = [
  ['textPrimary', PALETTE.textPrimary],
  ['textSecondary', PALETTE.textSecondary],
  ['textMuted', PALETTE.textMuted],
  ['amberPrimary', PALETTE.amberPrimary],
  ['amberBright', PALETTE.amberBright],
  ['allyTeal', PALETTE.allyTeal],
  ['foeOchre', PALETTE.foeOchre],
  ['dangerCoral', PALETTE.dangerCoral],
  ['jadeBright', PALETTE.jadeBright],
  ['weaknessViolet', PALETTE.weaknessViolet],
];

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

function floorGrooveOuterRadius(ts: number): number {
  const scale = ts / TILE_METRICS.size;
  return ts * 0.34 + Math.max(1.4, 2.0 * scale) * 0.5;
}

// =============================================================================
// Exact Headless Canvas2D Geometry Recorder (Polygons, Arcs, Strokes, Rects)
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
  readonly alpha: number;
  readonly mode: 'fill' | 'stroke';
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
  readonly lineCap: CanvasLineCap;
  readonly style: string;
  readonly alpha: number;
  readonly mode: 'fill' | 'stroke';
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly lineWidth: number;
  readonly style: string;
  readonly alpha: number;
  readonly mode: 'fill' | 'stroke';
}

interface ExactRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly arcs: RecordedArc[];
  readonly rects: RecordedRect[];
  readonly styles: string[];
  readonly ops: string[];
  readonly getSaveDepth: () => number;
  readonly paintCount: () => number;
  readonly reset: () => void;
}

function createExactRecorder(opts?: {
  readonly throwOnFill?: boolean;
  readonly throwOnStroke?: boolean;
}): ExactRecorder {
  const segs: RecordedSeg[] = [];
  const arcs: RecordedArc[] = [];
  const rects: RecordedRect[] = [];
  const styles: string[] = [];
  const ops: string[] = [];

  let saveDepth = 0;
  let paints = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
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
    readonly miterLimit: number;
    readonly globalAlpha: number;
    readonly globalCompositeOperation: string;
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
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const toWorldX = (lx: number): number => tx + lx * sx;
  const toWorldY = (ly: number): number => ty + ly * sy;
  const fmtStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = fmtStyle(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = fmtStyle(v);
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
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        tx,
        ty,
        sx,
        sy,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalAlpha,
        globalCompositeOperation,
      });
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
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
      }
      ops.push('restore');
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
      ops.push(`T(${dx.toFixed(3)},${dy.toFixed(3)})`);
    },
    scale(nsx: number, nsy: number): void {
      sx *= nsx;
      sy *= nsy;
      ops.push(`S(${nsx.toFixed(3)},${nsy.toFixed(3)})`);
    },
    rotate(a: number): void {
      ops.push(`Rot(${a.toFixed(3)})`);
    },
    beginPath(): void {
      pendingSegs = [];
      pendingArcs = [];
      subStart = null;
      curPt = null;
      ops.push('beginPath');
    },
    moveTo(x: number, y: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
      ops.push(`M(${wx.toFixed(3)},${wy.toFixed(3)})`);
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
      ops.push(`L(${wx.toFixed(3)},${wy.toFixed(3)})`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      const wcpx = toWorldX(cpx);
      const wcpy = toWorldY(cpy);
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wcpx, wcpy], [wcpx, wcpy, wx, wy]);
      }
      curPt = [wx, wy];
      ops.push(`Q(${wcpx.toFixed(3)},${wcpy.toFixed(3)},${wx.toFixed(3)},${wy.toFixed(3)})`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = toWorldX(x);
      const wy = toWorldY(y);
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
      const wcx = toWorldX(cx);
      const wcy = toWorldY(cy);
      const wrx = r * Math.abs(sx);
      const wry = r * Math.abs(sy);
      const sxPt = wcx + wrx * Math.cos(start);
      const syPt = wcy + wry * Math.sin(start);
      const exPt = wcx + wrx * Math.cos(end);
      const eyPt = wcy + wry * Math.sin(end);
      if (curPt !== null) {
        if (Math.hypot(curPt[0] - sxPt, curPt[1] - syPt) > 1e-6) {
          pendingSegs.push([curPt[0], curPt[1], sxPt, syPt]);
        }
      } else {
        subStart = [sxPt, syPt];
      }
      pendingArcs.push({ cx: wcx, cy: wcy, rx: wrx, ry: wry, start, end, ccw });
      curPt = [exPt, eyPt];
      ops.push(
        `A(${wcx.toFixed(3)},${wcy.toFixed(3)},${wrx.toFixed(3)},${wry.toFixed(3)},${start.toFixed(3)},${end.toFixed(3)},${ccw ? 1 : 0})`,
      );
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
      paints += 1;
      styles.push(fillStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({
          x0,
          y0,
          x1,
          y1,
          lineWidth: 0,
          lineCap: 'butt',
          lineJoin: 'miter',
          style: fillStyle,
          alpha: globalAlpha,
          mode: 'fill',
        });
      }
      for (const a of pendingArcs) {
        arcs.push({
          ...a,
          lineWidth: 0,
          lineCap: 'butt',
          style: fillStyle,
          alpha: globalAlpha,
          mode: 'fill',
        });
      }
      ops.push(`fill(${fillStyle}@${globalAlpha.toFixed(3)})`);
    },
    stroke(): void {
      if (opts?.throwOnStroke === true) {
        throw new Error('simulated ctx.stroke failure');
      }
      paints += 1;
      styles.push(strokeStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({
          x0,
          y0,
          x1,
          y1,
          lineWidth,
          lineCap,
          lineJoin,
          style: strokeStyle,
          alpha: globalAlpha,
          mode: 'stroke',
        });
      }
      for (const a of pendingArcs) {
        arcs.push({
          ...a,
          lineWidth,
          lineCap,
          style: strokeStyle,
          alpha: globalAlpha,
          mode: 'stroke',
        });
      }
      ops.push(`stroke(${strokeStyle}@${globalAlpha.toFixed(3)},lw=${lineWidth.toFixed(3)})`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      if (opts?.throwOnFill === true) {
        throw new Error('simulated ctx.fillRect failure');
      }
      paints += 1;
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(fillStyle);
      rects.push({ x: wx, y: wy, w: ww, h: wh, lineWidth: 0, style: fillStyle, alpha: globalAlpha, mode: 'fill' });
      ops.push(`FR(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)},${fillStyle})`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      if (opts?.throwOnStroke === true) {
        throw new Error('simulated ctx.strokeRect failure');
      }
      paints += 1;
      const wx = toWorldX(x);
      const wy = toWorldY(y);
      const ww = w * sx;
      const wh = h * sy;
      styles.push(strokeStyle);
      rects.push({
        x: wx,
        y: wy,
        w: ww,
        h: wh,
        lineWidth,
        style: strokeStyle,
        alpha: globalAlpha,
        mode: 'stroke',
      });
      ops.push(`SR(${wx.toFixed(3)},${wy.toFixed(3)},${ww.toFixed(3)},${wh.toFixed(3)},${strokeStyle})`);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      ops.push(`CR(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`);
    },
    clip(): void {
      ops.push('clip');
    },
    setLineDash(): void {
      ops.push('setLineDash');
    },
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      ops.push(`drawImage(${dx.toFixed(2)},${dy.toFixed(2)},${(dw ?? 0).toFixed(2)},${(dh ?? 0).toFixed(2)})`);
    },
    createLinearGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    segs,
    arcs,
    rects,
    styles,
    ops,
    getSaveDepth: () => saveDepth,
    paintCount: () => paints,
    reset: () => {
      segs.length = 0;
      arcs.length = 0;
      rects.length = 0;
      styles.length = 0;
      ops.length = 0;
      paints = 0;
    },
  };
}

function pointToSegMinDist(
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
  if (l2 <= 1e-12) {
    return Math.hypot(px - x0, py - y0);
  }
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function sampleArcAngles(start: number, end: number, ccw: boolean, steps = 64): number[] {
  let delta = end - start;
  if (!ccw) {
    while (delta < 0) delta += Math.PI * 2;
    if (Math.abs(end - start) >= Math.PI * 2 - 1e-6) delta = Math.PI * 2;
  } else {
    while (delta > 0) delta -= Math.PI * 2;
    if (Math.abs(end - start) >= Math.PI * 2 - 1e-6) delta = -Math.PI * 2;
  }
  const out: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    out.push(start + (delta * i) / steps);
  }
  return out;
}

interface PaintedEnvelope {
  readonly minR: number;
  readonly maxR: number;
  readonly maxAbsDx: number;
  readonly maxAbsDy: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function measurePaintedEnvelope(rec: ExactRecorder, cx: number, cy: number): PaintedEnvelope {
  let minR = Number.POSITIVE_INFINITY;
  let maxR = 0;
  let maxAbsDx = 0;
  let maxAbsDy = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const visitPt = (x: number, y: number): void => {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (Math.abs(dx) > maxAbsDx) maxAbsDx = Math.abs(dx);
    if (Math.abs(dy) > maxAbsDy) maxAbsDy = Math.abs(dy);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const s of rec.segs) {
    if (s.mode === 'fill') {
      visitPt(s.x0, s.y0);
      visitPt(s.x1, s.y1);
      const dSeg = pointToSegMinDist(cx, cy, s.x0, s.y0, s.x1, s.y1);
      if (dSeg < minR) minR = dSeg;
    } else {
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const len = Math.hypot(dx, dy);
      const hw = s.lineWidth * 0.5;
      if (len <= 1e-6) {
        visitPt(s.x0 - hw, s.y0 - hw);
        visitPt(s.x0 + hw, s.y0 + hw);
      } else {
        const nx = (-dy / len) * hw;
        const ny = (dx / len) * hw;
        const capX = s.lineCap === 'butt' ? 0 : (dx / len) * hw;
        const capY = s.lineCap === 'butt' ? 0 : (dy / len) * hw;
        const corners: ReadonlyArray<readonly [number, number]> = [
          [s.x0 + nx - capX, s.y0 + ny - capY],
          [s.x0 - nx - capX, s.y0 - ny - capY],
          [s.x1 + nx + capX, s.y1 + ny + capY],
          [s.x1 - nx + capX, s.y1 - ny + capY],
        ];
        for (const [px, py] of corners) {
          visitPt(px, py);
        }
        // Check closest point on all 4 edges of the painted stroke quad to (cx, cy).
        const quadPairs: ReadonlyArray<readonly [readonly [number, number], readonly [number, number]]> = [
          [corners[0] ?? [0, 0], corners[2] ?? [0, 0]],
          [corners[1] ?? [0, 0], corners[3] ?? [0, 0]],
          [corners[0] ?? [0, 0], corners[1] ?? [0, 0]],
          [corners[2] ?? [0, 0], corners[3] ?? [0, 0]],
        ];
        for (const [a, b] of quadPairs) {
          const dEdge = pointToSegMinDist(cx, cy, a[0], a[1], b[0], b[1]);
          if (dEdge < minR) minR = dEdge;
        }
      }
    }
  }

  for (const a of rec.arcs) {
    const hw = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
    const angles = sampleArcAngles(a.start, a.end, a.ccw, 72);
    for (const ang of angles) {
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      if (a.mode === 'stroke') {
        visitPt(a.cx + (a.rx + hw) * cos, a.cy + (a.ry + hw) * sin);
        visitPt(a.cx + Math.max(0, a.rx - hw) * cos, a.cy + Math.max(0, a.ry - hw) * sin);
      } else {
        visitPt(a.cx + a.rx * cos, a.cy + a.ry * sin);
      }
    }
  }

  for (const r of rec.rects) {
    const hw = r.mode === 'stroke' ? r.lineWidth * 0.5 : 0;
    const x0 = r.x - hw;
    const y0 = r.y - hw;
    const x1 = r.x + r.w + hw;
    const y1 = r.y + r.h + hw;
    visitPt(x0, y0);
    visitPt(x1, y0);
    visitPt(x1, y1);
    visitPt(x0, y1);
    const closestX = Math.max(x0, Math.min(cx, x1));
    const closestY = Math.max(y0, Math.min(cy, y1));
    const dRect = Math.hypot(closestX - cx, closestY - cy);
    if (dRect < minR) minR = dRect;
  }

  return { minR, maxR, maxAbsDx, maxAbsDy, minX, maxX, minY, maxY };
}

function assertBoxBounds(
  rec: ExactRecorder,
  ox: number,
  oy: number,
  sz: number,
  label: string,
): void {
  const env = measurePaintedEnvelope(rec, ox + sz * 0.5, oy + sz * 0.5);
  const eps = 1e-4;
  expect(env.minX, `${label} minX=${env.minX.toFixed(4)} >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
  expect(env.maxX, `${label} maxX=${env.maxX.toFixed(4)} <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
  expect(env.minY, `${label} minY=${env.minY.toFixed(4)} >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
  expect(env.maxY, `${label} maxY=${env.maxY.toFixed(4)} <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
}

interface CapturedOffscreenCanvas {
  readonly canvas: { width: number; height: number };
  readonly rec: ExactRecorder;
}

interface InstalledSpyDom {
  readonly offscreen: readonly CapturedOffscreenCanvas[];
  readonly restore: () => void;
}

function installSpyDom(): InstalledSpyDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const offscreen: CapturedOffscreenCanvas[] = [];
  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const rec = createExactRecorder();
        const canvas = {
          width: 0,
          height: 0,
          getContext(kind: string) {
            return kind === '2d' ? rec.ctx : null;
          },
        };
        offscreen.push({ canvas, rec });
        return canvas;
      }
      return {};
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  return {
    offscreen,
    restore: () => {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    },
  };
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. 2F「残碑回廊」Room Stonework Relief Contrast & Celadon-Lichen Hierarchy
// =============================================================================

describe('R6.0 Part 1: 2F「残碑回廊」ground carved stele & celadon-lichen readability lift', () => {
  it('lifts 2F room 3-tier limestone washes, sharpens slab bevels, and adds <16px-gated recessed stele-course bezels & celadon seam patina strictly <= 0.022 L, deltaL <= 0.022, and >= 4.5:1 Normal + Machado P/D/T CVD', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const upgradedMidWash = withAlpha(p2.floorWash, 0.56);
    const upgradedHighWash = withAlpha(p2.floorWash, 0.98);
    const sharpenedBevel = withAlpha(p2.wallTrimSubtle, 0.006);
    const steleBezelCatchlight = withAlpha(p2.wallTrimSubtle, 0.01);
    const seamMossDark = withAlpha('#1C2C21', 0.014);
    const seamMossMid = withAlpha('#314939', 0.006);
    const plaqueFill = withAlpha(p2.floorWash, 0.84);

    let seenMidWash = 0;
    let seenHighWash = 0;
    let seenSharpenedBevel = 0;
    let plainWithBezelAndMoss = 0;
    let plainTileCoord: readonly [number, number] | null = null;
    const allRoomRgba = new Set<string>();

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, gy, 0, 0, 48, 'none');
        expect(rec.getSaveDepth()).toBe(0);
        assertBoxBounds(rec, 0, 0, 48, `2F room (${gx},${gy}) @48px`);

        for (const s of rec.styles) {
          if (s.startsWith('rgba(')) allRoomRgba.add(s);
        }
        if (rec.styles.includes(upgradedMidWash)) seenMidWash += 1;
        if (rec.styles.includes(upgradedHighWash)) seenHighWash += 1;
        if (rec.styles.includes(sharpenedBevel)) seenSharpenedBevel += 1;

        const isPlaque = rec.styles.includes(plaqueFill);
        if (!isPlaque) {
          if (plainTileCoord === null) plainTileCoord = [gx, gy];
          if (
            rec.styles.includes(steleBezelCatchlight) &&
            rec.styles.includes(seamMossDark) &&
            rec.styles.includes(seamMossMid)
          ) {
            plainWithBezelAndMoss += 1;
          }
        }
      }
    }

    expect(seenMidWash, '2F rooms must emit lifted mid limestone wash@0.56').toBeGreaterThanOrEqual(24);
    expect(seenHighWash, '2F rooms must emit lifted high limestone wash@0.98').toBeGreaterThanOrEqual(24);
    expect(seenSharpenedBevel, '2F rooms must emit calibrated slab bevel wallTrimSubtle@0.006').toBe(64);
    expect(plainWithBezelAndMoss, '2F plain room tiles must emit recessed stele bezel & celadon seam patina').toBeGreaterThanOrEqual(36);
    expect(allRoomRgba.size, `2F room finite rgba budget <= 24 (got ${allRoomRgba.size})`).toBeLessThanOrEqual(24);
    expect(plainTileCoord).not.toBeNull();

    // Verify <16px LOD gating and strict bounds across [6, 8, 10, 12, 15, 16, 24, 32, 48, 64] & origins
    if (plainTileCoord !== null) {
      const [pgx, pgy] = plainTileCoord;
      for (const sz of [6, 8, 10, 12, 15, 16, 24, 32, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [48, 96],
          [-96, -144],
        ] as const) {
          const rec = createExactRecorder();
          drawThemedFloorSurface(rec.ctx, theme2, pgx, pgy, ox, oy, sz, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          assertBoxBounds(rec, ox, oy, sz, `2F plain (${pgx},${pgy}) @${sz}px (${ox},${oy})`);
          if (sz < 16) {
            expect(rec.styles.includes(steleBezelCatchlight), `2F plain @${sz}px gates stele bezel <16px`).toBe(false);
            expect(rec.styles.includes(seamMossDark), `2F plain @${sz}px gates seam moss dark <16px`).toBe(false);
            expect(rec.styles.includes(seamMossMid), `2F plain @${sz}px gates seam moss mid <16px`).toBe(false);
          } else {
            expect(rec.styles.includes(steleBezelCatchlight), `2F plain @${sz}px renders stele bezel >=16px`).toBe(true);
            expect(rec.styles.includes(seamMossDark), `2F plain @${sz}px renders seam moss dark >=16px`).toBe(true);
            expect(rec.styles.includes(seamMossMid), `2F plain @${sz}px renders seam moss mid >=16px`).toBe(true);
          }
        }
      }
    }

    // Strict L <= 0.022, deltaL <= 0.022, < L(wallCap), and Normal + Machado P/D/T >= 4.5:1 across all lifted/added tokens!
    const baseRgb = hexToRgb(p2.floorBase);
    const wash56Rgb = blendOverRgb(p2.floorWash, baseRgb, 0.56);
    const wash98Rgb = blendOverRgb(p2.floorWash, baseRgb, 0.98);
    const fullWashRgb = hexToRgb(p2.floorWash);
    const wallCapLum = relativeLuminance(p2.wallCap);

    // Proof that lifted high limestone slab rises visibly above old wash@0.68 (~0.00975) while staying strictly <= 0.022
    expect(rgbLuminance(wash98Rgb)).toBeGreaterThan(0.0115);
    expect(rgbLuminance(wash98Rgb)).toBeLessThanOrEqual(0.022);
    expect(rgbLuminance(blendOverRgb(p2.wallTrimSubtle, fullWashRgb, 0.05))).toBeLessThan(wallCapLum);

    const substrates = [
      ['floorBase', baseRgb],
      ['wash@0.56', wash56Rgb],
      ['wash@0.98', wash98Rgb],
      ['fullFloorWash', fullWashRgb],
    ] as const;

    const newSurfaceTokens = [
      ['steleBezelCatchlight', steleBezelCatchlight],
      ['seamMossDark', seamMossDark],
      ['seamMossMid', seamMossMid],
    ] as const;

    for (const [subName, subRgb] of substrates) {
      const subLum = rgbLuminance(subRgb);
      expect(subLum, `2F ${subName} L <= 0.022`).toBeLessThanOrEqual(0.022);
      for (const [tokName, tokStyle] of newSurfaceTokens) {
        const comp = compositeRgbaOver(parseRgbaStyle(tokStyle), subRgb);
        const lum = rgbLuminance(comp);
        expect(lum, `2F ${tokName} over ${subName} L=${lum.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(Math.abs(lum - subLum), `2F ${tokName} over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(lum, `2F ${tokName} over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
        for (const [fgName, fgHex] of ALL_FOREGROUNDS_AND_MARKERS) {
          const fgRgb = hexToRgb(fgHex);
          expect(
            lumContrastRatio(rgbLuminance(fgRgb), lum),
            `2F ${tokName} over ${subName} vs ${fgName} [Normal] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const [modeName, matrix] of CVD_MODES) {
            expect(
              lumContrastRatio(simulatedLuminanceRgb(fgRgb, matrix), simulatedLuminanceRgb(comp, matrix)),
              `2F ${tokName} over ${subName} vs ${fgName} [${modeName}] >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }

      // Stacked celadon seam patina: substrate -> accentDark@0.16 -> accentMid@0.08
      const stacked = compositeRgbaOver(
        parseRgbaStyle(seamMossMid),
        compositeRgbaOver(parseRgbaStyle(seamMossDark), subRgb),
      );
      const stackedLum = rgbLuminance(stacked);
      expect(stackedLum, `2F stacked seam moss over ${subName} L=${stackedLum.toFixed(6)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(Math.abs(stackedLum - subLum), `2F stacked seam moss over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(stackedLum, `2F stacked seam moss over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
      for (const [fgName, fgHex] of ALL_FOREGROUNDS_AND_MARKERS) {
        const fgRgb = hexToRgb(fgHex);
        expect(
          lumContrastRatio(rgbLuminance(fgRgb), stackedLum),
          `2F stacked seam moss over ${subName} vs ${fgName} [Normal] >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of CVD_MODES) {
          expect(
            lumContrastRatio(simulatedLuminanceRgb(fgRgb, matrix), simulatedLuminanceRgb(stacked, matrix)),
            `2F stacked seam moss over ${subName} vs ${fgName} [${modeName}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Zero Tier-2 WITH_ALPHA_CACHE Map.set churn on 2F room rendering (all hexes pre-registered in Tier-1)
    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let gx = 0; gx < 6; gx += 1) {
        const rec = createExactRecorder();
        drawThemedFloorSurface(rec.ctx, theme2, gx, 2, 0, 0, 48, 'none');
      }
      expect(setSpy, '2F room surface draw must cause 0 Tier-2 WITH_ALPHA_CACHE Map.set writes').not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
  });
});

// =============================================================================
// 2. Round 6.0 2F–5F Floor-Coupled Special-Room Seal Pedestals
// =============================================================================

describe('R6.0 Part 2: drawFloorCoupledSealPedestal (2F–5F special-room architectural pedestals)', () => {
  const PEDESTAL_FLOORS: readonly FloorNumber[] = [2, 3, 4, 5];
  const SPECIAL_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
    'relic',
    'sanctuary',
    'vault',
    'altar',
    'elite',
    'secret',
    'exit',
  ];
  const SKIPPED_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
    'boss',
    'entrance',
    'encounter',
    'trap',
  ];

  it('strictly 0-ops on Floor 1, undefined/degenerate floors, <24px tiles, skipped markers (incl. boss), zero alpha, and malformed ctx', () => {
    expect(FLOOR_SEAL_PEDESTAL_MIN_TILE_SIZE).toBe(24);

    // 1. Direct floor/size/coordinate/alpha guards
    for (const badFloor of [undefined, 1, 0, -3, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const rec = createExactRecorder();
      drawFloorCoupledSealPedestal(rec.ctx, badFloor, 24, 24, 48);
      expect(rec.paintCount(), `floor=${String(badFloor)} must be 0-op`).toBe(0);
      expect(rec.ops.length, `floor=${String(badFloor)} must emit 0 ctx calls`).toBe(0);
    }

    for (const badSize of [0, -16, 12, 16, 23, 23.99, Number.NaN, Number.POSITIVE_INFINITY]) {
      const rec = createExactRecorder();
      drawFloorCoupledSealPedestal(rec.ctx, 2, 24, 24, badSize);
      expect(rec.ops.length, `size=${String(badSize)} must emit 0 ctx calls`).toBe(0);
    }

    for (const [cx, cy] of [
      [Number.NaN, 24],
      [24, Number.NaN],
      [Number.POSITIVE_INFINITY, 24],
      [24, Number.NEGATIVE_INFINITY],
    ] as const) {
      const rec = createExactRecorder();
      drawFloorCoupledSealPedestal(rec.ctx, 3, cx, cy, 48);
      expect(rec.ops.length, `non-finite (${cx},${cy}) must emit 0 ctx calls`).toBe(0);
    }

    const zeroAlphaRec = createExactRecorder();
    zeroAlphaRec.ctx.globalAlpha = 0;
    drawFloorCoupledSealPedestal(zeroAlphaRec.ctx, 4, 24, 24, 48);
    expect(zeroAlphaRec.ops.length, 'globalAlpha=0 must be 0-op').toBe(0);

    // 2. Malformed ctx safety
    for (const badCtx of [null, undefined, 42, 'ctx', {}, { save: () => {}, restore: () => {} }] as const) {
      expect(() =>
        drawFloorCoupledSealPedestal(badCtx as unknown as CanvasRenderingContext2D, 2, 24, 24, 48),
      ).not.toThrow();
    }

    // 3. Floor 1 backward compatibility: floor: undefined === floor: 1 0-ULP across ALL 7 special markers
    for (const marker of SPECIAL_MARKERS) {
      for (const fog of ['visible', 'explored'] as readonly FogState[]) {
        const fUndef = createExactRecorder();
        const fOne = createExactRecorder();
        drawDungeonTile(fUndef.ctx, { gridX: 3, gridY: 3, walkable: true, fog, marker, hasLantern: false }, 0, 0, 48, 0.5);
        drawDungeonTile(fOne.ctx, { floor: 1, gridX: 3, gridY: 3, walkable: true, fog, marker, hasLantern: false }, 0, 0, 48, 0.5);
        expect(fUndef.ops, `1F ${marker} ${fog} floor:undefined === floor:1`).toEqual(fOne.ops);
      }
    }

    // 4. Skipped markers ('boss', 'entrance', 'encounter', 'trap') emit ZERO pedestal ops on 2F-5F
    //    AND < 24px (e.g., ts=23) skips pedestal on all 7 special markers on 2F-5F!
    for (const floor of PEDESTAL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;
      for (const marker of SKIPPED_MARKERS) {
        const recTile = createExactRecorder();
        drawDungeonTile(
          recTile.ctx,
          { floor, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          48,
          0,
        );
        // Check that solid pedestal styles (e.g., solid p.wallTrimStrong at alpha < 1) were not emitted by pedestal
        const pedRec = createExactRecorder();
        drawFloorCoupledSealPedestal(pedRec.ctx, floor, 24, 24, 48);
        const firstPedOp = pedRec.ops.find((o) => o.startsWith('fill(') || o.startsWith('stroke('));
        expect(firstPedOp).toBeDefined();
        if (firstPedOp !== undefined) {
          expect(
            recTile.ops.includes(firstPedOp),
            `${floor}F skipped marker '${marker}' must NOT emit pedestal op ${firstPedOp}`,
          ).toBe(false);
        }
        // Also ensure solid p.wallTrimStrong never appears as a stroke/fill in skipped floor seals
        const solidTrimOps = recTile.ops.filter(
          (o) => o.includes(`(${p.wallTrimStrong}@`) || o.includes(`(${p.wallTrimSubtle}@`),
        );
        expect(solidTrimOps.length, `${floor}F skipped marker '${marker}' emits 0 pedestal solid-hex ops`).toBe(0);
      }

      for (const marker of SPECIAL_MARKERS) {
        const rec23 = createExactRecorder();
        drawDungeonTile(
          rec23.ctx,
          { floor, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          23,
          0,
        );
        const solidTrimOps23 = rec23.ops.filter(
          (o) => o.includes(`(${p.wallTrimStrong}@`) || o.includes(`(${p.wallTrimSubtle}@`),
        );
        expect(solidTrimOps23.length, `${floor}F ${marker} @23px (<24px) emits 0 pedestal ops`).toBe(0);

        const rec48 = createExactRecorder();
        drawDungeonTile(
          rec48.ctx,
          { floor, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker, hasLantern: false },
          0,
          0,
          48,
          0,
        );
        const solidTrimOps48 = rec48.ops.filter(
          (o) => o.includes(`(${p.wallTrimStrong}@`),
        );
        expect(solidTrimOps48.length, `${floor}F ${marker} @48px emits pedestal ops`).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('enforces exact sweet-spot bounds (minR > floorGrooveOuterRadius, maxR <= 0.402*ts, |dx|,|dy| <= 0.369*ts) across EVERY integer ts=24..64 and 2F-5F with 4 distinct floor silhouettes', () => {
    const geomSigs = new Set<string>();
    const styleSigs = new Set<string>();

    for (const floor of PEDESTAL_FLOORS) {
      const p = FLOOR_THEMES[floor].palette;

      for (let ts = 24; ts <= 64; ts += 1) {
        const cx = 100 + ts * 0.5;
        const cy = 200 + ts * 0.5;
        const grooveOuter = floorGrooveOuterRadius(ts);
        const maxRadialAllowed = ts * 0.402;
        const maxAxisAllowed = ts * 0.369;

        const rec = createExactRecorder();
        drawFloorCoupledSealPedestal(rec.ctx, floor, cx, cy, ts);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.paintCount(), `${floor}F @${ts}px must emit pedestal paints`).toBeGreaterThanOrEqual(3);

        // Zero withAlpha() rgba(...) strings -> strictly solid theme hex + globalAlpha
        for (const st of rec.styles) {
          expect(st.startsWith('rgba('), `${floor}F @${ts}px must never emit rgba() (got ${st})`).toBe(false);
        }

        // 4F strict pure-stone rule: never use corrode-tide accentMid/accentBright
        if (floor === 4) {
          expect(rec.styles.includes(p.accentMid), `4F @${ts}px pedestal must not use accentMid`).toBe(false);
          expect(rec.styles.includes(p.accentBright), `4F @${ts}px pedestal must not use accentBright`).toBe(false);
        }

        const env = measurePaintedEnvelope(rec, cx, cy);
        expect(
          env.minR,
          `${floor}F @${ts}px minR=${env.minR.toFixed(4)} must clear floorGrooveOuterRadius=${grooveOuter.toFixed(4)} (0% burial)`,
        ).toBeGreaterThan(grooveOuter);
        expect(
          env.maxR,
          `${floor}F @${ts}px maxR=${env.maxR.toFixed(4)} <= 0.402*ts=${maxRadialAllowed.toFixed(4)}`,
        ).toBeLessThanOrEqual(maxRadialAllowed + 1e-6);
        expect(
          env.maxAbsDx,
          `${floor}F @${ts}px maxAbsDx=${env.maxAbsDx.toFixed(4)} <= 0.369*ts=${maxAxisAllowed.toFixed(4)}`,
        ).toBeLessThanOrEqual(maxAxisAllowed + 1e-6);
        expect(
          env.maxAbsDy,
          `${floor}F @${ts}px maxAbsDy=${env.maxAbsDy.toFixed(4)} <= 0.369*ts=${maxAxisAllowed.toFixed(4)}`,
        ).toBeLessThanOrEqual(maxAxisAllowed + 1e-6);

        if (ts === 48) {
          const pureGeom = rec.ops
            .filter((o) => !o.startsWith('fill(') && !o.startsWith('stroke('))
            .join('|');
          geomSigs.add(pureGeom);
          styleSigs.add(Array.from(new Set(rec.styles)).sort().join(','));
        }
      }

      // 2F asymmetry check: NE quadrant (dx > 0, dy < 0) has chipped notch distinct from SW (dx < 0, dy > 0)
      if (floor === 2) {
        const rec2 = createExactRecorder();
        drawFloorCoupledSealPedestal(rec2.ctx, 2, 0, 0, 48);
        const nePts = rec2.segs.filter((s) => s.x0 > 0 && s.y0 < 0 && s.x1 > 0 && s.y1 < 0);
        const swPts = rec2.segs.filter((s) => s.x0 < 0 && s.y0 > 0 && s.x1 < 0 && s.y1 > 0);
        const neRMax = Math.max(...nePts.map((s) => Math.max(Math.hypot(s.x0, s.y0), Math.hypot(s.x1, s.y1))));
        const swRMax = Math.max(...swPts.map((s) => Math.max(Math.hypot(s.x0, s.y0), Math.hypot(s.x1, s.y1))));
        const neSpan = nePts.map((s) => `${Math.abs(s.x0).toFixed(2)},${Math.abs(s.y0).toFixed(2)}`).sort().join('|');
        const swSpan = swPts.map((s) => `${Math.abs(s.x0).toFixed(2)},${Math.abs(s.y0).toFixed(2)}`).sort().join('|');
        expect(neRMax).toBeGreaterThan(floorGrooveOuterRadius(48));
        expect(swRMax).toBeGreaterThan(floorGrooveOuterRadius(48));
        expect(neSpan, '2F NE corner must feature asymmetric broken-stele chip distinct from SW').not.toBe(swSpan);
        expect(rec2.styles.includes('#314939'), '2F pedestal must include celadon moss (#314939) ticks').toBe(true);
        expect(rec2.styles.includes(p.accentMid), '2F pedestal must not leak frost-aqua accentMid (#277580)').toBe(false);
      }

      // 5F echo arc LOD check: companion accentMid echo arcs appear at ts >= 32 and gate off at ts < 32
      if (floor === 5) {
        const rec24 = createExactRecorder();
        const rec48 = createExactRecorder();
        drawFloorCoupledSealPedestal(rec24.ctx, 5, 0, 0, 24);
        drawFloorCoupledSealPedestal(rec48.ctx, 5, 0, 0, 48);
        expect(rec24.styles.includes(p.accentMid), '5F @24px gates companion echo arc off <32px').toBe(false);
        expect(rec48.styles.includes(p.accentMid), '5F @48px emits companion amethyst echo arc >=32px').toBe(true);
      }
    }

    expect(geomSigs.size, 'Floors 2-5 pedestals must have 4 mutually distinct pure-geometry silhouettes').toBe(4);
    expect(styleSigs.size, 'Floors 2-5 pedestals must have 4 mutually distinct palette signatures').toBe(4);
  });

  it('cross-verifies ZERO geometric collision against static floor sconces, 3F patrol lantern hover beacons (NE & NW), 4F corrode tide, and 4-way doorway threshold sills', () => {
    const ox = 40;
    const oy = 60;

    for (const ts of [24, 32, 48, 64] as const) {
      const cx = ox + ts * 0.5;
      const cy = oy + ts * 0.5;

      for (const floor of PEDESTAL_FLOORS) {
        const pedRec = createExactRecorder();
        drawFloorCoupledSealPedestal(pedRec.ctx, floor, cx, cy, ts);
        const pedEnv = measurePaintedEnvelope(pedRec, cx, cy);

        // 1. Static floor lantern sconce (NE corner on marked walkable tile)
        const baseRec = createExactRecorder();
        drawDungeonTile(
          baseRec.ctx,
          { floor, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false },
          ox,
          oy,
          ts,
          0.75,
        );
        const litRec = createExactRecorder();
        drawDungeonTile(
          litRec.ctx,
          { floor, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'vault', hasLantern: true },
          ox,
          oy,
          ts,
          0.75,
        );
        const sconceSegs = litRec.segs.slice(baseRec.segs.length);
        const sconceRects = litRec.rects.slice(baseRec.rects.length);
        const sconceArcs = litRec.arcs.slice(baseRec.arcs.length);
        const sconceRec = createExactRecorder();
        sconceRec.segs.push(...sconceSegs);
        sconceRec.rects.push(...sconceRects);
        sconceRec.arcs.push(...sconceArcs);
        const sconceEnv = measurePaintedEnvelope(sconceRec, cx, cy);
        expect(Number.isFinite(sconceEnv.minR), `${floor}F @${ts}px sconce must emit finite geometry`).toBe(true);
        expect(
          pedEnv.maxR,
          `${floor}F @${ts}px pedestal maxR=${pedEnv.maxR.toFixed(3)} < sconce minR=${sconceEnv.minR.toFixed(3)}`,
        ).toBeLessThan(sconceEnv.minR);

        // 2. Real 4-Way Doorway Threshold Sills: test BOTH dense 5x5 horizontal corridor (E/W sills)
        //    and vertical corridor (N/S sills) on center cell (2,2), then measure actual painted sill bounds!
        const buildDense5x5DoorwayGrid = (orientation: 'horizontal' | 'vertical'): DungeonRenderCell[] => {
          const grid: DungeonRenderCell[] = [];
          for (let gy = 0; gy < 5; gy += 1) {
            for (let gx = 0; gx < 5; gx += 1) {
              const isCenter = gx === 2 && gy === 2;
              const isRoom =
                orientation === 'horizontal'
                  ? gy === 2 && (gx === 1 || gx === 3)
                  : gx === 2 && (gy === 1 || gy === 3);
              grid.push({
                x: gx,
                y: gy,
                walkable: isCenter || isRoom,
                fog: 'visible',
                marker: isCenter ? 'relic' : 'none',
                hasLantern: false,
                isCorridor: isCenter ? true : isRoom ? false : undefined,
              });
            }
          }
          return grid;
        };

        const measurePaintedSillInwardLimit = (
          rec: ExactRecorder,
          axis: 'x' | 'y',
          label: string,
        ): number => {
          // Exclude cast wall-shadow gradient fills (`L(...)` / `R(...)`); isolate solid/rgba painted sill primitives.
          const sillRects = rec.rects.filter((r) => !r.style.startsWith('L(') && !r.style.startsWith('R('));
          const sillSegs = rec.segs.filter((s) => !s.style.startsWith('L(') && !s.style.startsWith('R('));
          expect(
            sillRects.length + sillSegs.length,
            `${label} must actually emit painted doorway sill primitives`,
          ).toBeGreaterThan(0);

          let minInwardDist = Number.POSITIVE_INFINITY;
          for (const r of sillRects) {
            const hw = r.mode === 'stroke' ? r.lineWidth * 0.5 : 0;
            if (axis === 'x') {
              const leftDist = Math.abs(r.x - hw - cx);
              const rightDist = Math.abs(r.x + r.w + hw - cx);
              minInwardDist = Math.min(minInwardDist, leftDist, rightDist);
            } else {
              const topDist = Math.abs(r.y - hw - cy);
              const botDist = Math.abs(r.y + r.h + hw - cy);
              minInwardDist = Math.min(minInwardDist, topDist, botDist);
            }
          }
          for (const s of sillSegs) {
            const hw = s.mode === 'stroke' ? s.lineWidth * 0.5 : 0;
            if (axis === 'x') {
              minInwardDist = Math.min(
                minInwardDist,
                Math.max(0, Math.abs(s.x0 - cx) - hw),
                Math.max(0, Math.abs(s.x1 - cx) - hw),
              );
            } else {
              minInwardDist = Math.min(
                minInwardDist,
                Math.max(0, Math.abs(s.y0 - cy) - hw),
                Math.max(0, Math.abs(s.y1 - cy) - hw),
              );
            }
          }
          expect(Number.isFinite(minInwardDist), `${label} sill inward distance must be finite`).toBe(true);
          return minInwardDist;
        };

        const hGrid = buildDense5x5DoorwayGrid('horizontal');
        const hCenter = hGrid[2 * 5 + 2] as DungeonRenderCell;
        const hDepthRec = createExactRecorder();
        drawCorridorDepthPass(
          hDepthRec.ctx,
          [hCenter],
          hGrid,
          5,
          5,
          null,
          ox - 2 * ts,
          oy - 2 * ts,
          ts,
          floor,
        );
        const minSillAbsDx = measurePaintedSillInwardLimit(hDepthRec, 'x', `${floor}F @${ts}px E/W doorway sills`);
        expect(
          pedEnv.maxAbsDx,
          `${floor}F @${ts}px pedestal maxAbsDx=${pedEnv.maxAbsDx.toFixed(3)} < measured E/W sill minAbsDx=${minSillAbsDx.toFixed(3)}`,
        ).toBeLessThan(minSillAbsDx);

        const vGrid = buildDense5x5DoorwayGrid('vertical');
        const vCenter = vGrid[2 * 5 + 2] as DungeonRenderCell;
        const vDepthRec = createExactRecorder();
        drawCorridorDepthPass(
          vDepthRec.ctx,
          [vCenter],
          vGrid,
          5,
          5,
          null,
          ox - 2 * ts,
          oy - 2 * ts,
          ts,
          floor,
        );
        const minSillAbsDy = measurePaintedSillInwardLimit(vDepthRec, 'y', `${floor}F @${ts}px N/S doorway sills`);
        expect(
          pedEnv.maxAbsDy,
          `${floor}F @${ts}px pedestal maxAbsDy=${pedEnv.maxAbsDy.toFixed(3)} < measured N/S sill minAbsDy=${minSillAbsDy.toFixed(3)}`,
        ).toBeLessThan(minSillAbsDy);
      }

      // 3. 3F Patrol Lantern Hover Beacon (both NE (0.885, 0.135) and sconce-mirrored NW (0.115, 0.135))
      const ped3Rec = createExactRecorder();
      drawFloorCoupledSealPedestal(ped3Rec.ctx, 3, cx, cy, ts);
      const ped3Env = measurePaintedEnvelope(ped3Rec, cx, cy);
      for (const hoverOffsetX of [0.885, 0.115] as const) {
        const bcx = ox + ts * hoverOffsetX;
        const bcy = oy + ts * 0.135;
        // Test peak downward bob & peak breath
        const patrolRec = createExactRecorder();
        drawPatrolLanternBeacon(patrolRec.ctx, bcx, bcy, ts, FLOOR_THEMES[3], Math.PI / (2 * 3.1), 0, 0.29);
        const patrolEnv = measurePaintedEnvelope(patrolRec, cx, cy);
        expect(Number.isFinite(patrolEnv.minR), `3F @${ts}px hoverX=${hoverOffsetX} patrol beacon must emit finite geometry`).toBe(true);
        expect(
          ped3Env.maxR,
          `3F @${ts}px hoverX=${hoverOffsetX} pedestal maxR=${ped3Env.maxR.toFixed(3)} < patrol minR=${patrolEnv.minR.toFixed(3)}`,
        ).toBeLessThan(patrolEnv.minR);
      }

      // 4. 4F Corrode Tide across calm / warning / surge on real dense 3x3 grids (open room edgeMask=0,
      //    H-doorway edgeMask=3, V-doorway edgeMask=12) + direct 4-way corner fallback wedges!
      const p4 = FLOOR_THEMES[4].palette;
      const surgeWedgeStyle = withAlpha(p4.accentBright, 0.82);
      const ped4Rec = createExactRecorder();
      drawFloorCoupledSealPedestal(ped4Rec.ctx, 4, cx, cy, ts);
      const ped4Env = measurePaintedEnvelope(ped4Rec, cx, cy);

      const buildDense3x3TideGrid = (mode: 'open' | 'hDoor' | 'vDoor'): DungeonRenderCell[] => {
        const grid: DungeonRenderCell[] = [];
        for (let gy = 0; gy < 3; gy += 1) {
          for (let gx = 0; gx < 3; gx += 1) {
            const isCenter = gx === 1 && gy === 1;
            const walkable =
              mode === 'open'
                ? true
                : mode === 'hDoor'
                  ? gy === 1
                  : gx === 1;
            const isCorridor =
              mode === 'open'
                ? false
                : isCenter
                  ? true
                  : walkable
                    ? false
                    : undefined;
            grid.push({
              x: gx,
              y: gy,
              walkable,
              fog: 'visible',
              marker: isCenter ? 'sanctuary' : 'none',
              hasLantern: false,
              isCorridor,
            });
          }
        }
        return grid;
      };

      for (const mode of ['open', 'hDoor', 'vDoor'] as const) {
        const tideGrid = buildDense3x3TideGrid(mode);
        const centerCell = tideGrid[4] as DungeonRenderCell;
        for (const phase of ['calm', 'warning', 'surge'] as const) {
          const tide: CorrodeTideRenderState = {
            phase,
            floodedMask: [false, false, false, false, true, false, false, false, false],
          };
          const tideRec = createExactRecorder();
          drawCorrodeTideOverlay(
            tideRec.ctx,
            tide,
            3,
            3,
            [centerCell],
            ox - ts,
            oy - ts,
            ts,
            FLOOR_THEMES[4],
            0.6,
            tideGrid,
            null,
            tideGrid,
          );
          const strokeAndWedgeRec = createExactRecorder();
          strokeAndWedgeRec.segs.push(
            ...tideRec.segs.filter(
              (s) => s.mode === 'stroke' || s.style === p4.accentBright || s.style === surgeWedgeStyle,
            ),
          );
          expect(
            strokeAndWedgeRec.segs.length,
            `4F ${mode}/${phase} @${ts}px must emit tide border strokes or wedges`,
          ).toBeGreaterThan(0);
          const tideEnv = measurePaintedEnvelope(strokeAndWedgeRec, cx, cy);
          expect(
            Number.isFinite(tideEnv.minR),
            `4F ${mode}/${phase} @${ts}px tide envelope must be finite`,
          ).toBe(true);
          expect(
            ped4Env.maxR,
            `4F ${mode}/${phase} @${ts}px pedestal maxR=${ped4Env.maxR.toFixed(3)} < tide strokes/wedges minR=${tideEnv.minR.toFixed(3)}`,
          ).toBeLessThan(tideEnv.minR);
        }
      }

      // Direct verification of 4-way corner fallback wedges (`edgeMask=15`) against 4F pedestal
      const fbRec = createExactRecorder();
      fbRec.ctx.fillStyle = surgeWedgeStyle;
      fbRec.ctx.beginPath();
      const traced = traceCorrodeTideCornerFallbackWedges(fbRec.ctx, ox, oy, ts);
      expect(traced, `4F @${ts}px corner fallback wedges must trace`).toBe(true);
      fbRec.ctx.fill();
      expect(fbRec.segs.length, `4F @${ts}px corner fallback wedges must emit 4 corner quads (16 edges)`).toBe(16);
      const fbEnv = measurePaintedEnvelope(fbRec, cx, cy);
      expect(Number.isFinite(fbEnv.minR)).toBe(true);
      expect(
        ped4Env.maxR,
        `4F @${ts}px pedestal maxR=${ped4Env.maxR.toFixed(3)} < 4-way fallback wedges minR=${fbEnv.minR.toFixed(3)}`,
      ).toBeLessThan(fbEnv.minR);
    }
  });

  it('preserves exception safety (saveDepth===0), zero WITH_ALPHA_CACHE churn, StaticDungeonCache parity, and zero-allocation static hygiene', () => {
    // 1. Exception safety on fill() / stroke() throws across Floors 2-5
    for (const floor of PEDESTAL_FLOORS) {
      for (const opts of [{ throwOnFill: true }, { throwOnStroke: true }] as const) {
        const rec = createExactRecorder(opts);
        rec.ctx.globalAlpha = 0.78;
        rec.ctx.lineCap = 'round';
        rec.ctx.lineJoin = 'miter';
        rec.ctx.lineWidth = 3.25;
        rec.ctx.fillStyle = '#112233';
        rec.ctx.strokeStyle = '#445566';

        expect(() => drawFloorCoupledSealPedestal(rec.ctx, floor, 24, 24, 48)).toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.78, 6);
        expect(rec.ctx.lineCap).toBe('round');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ctx.lineWidth).toBe(3.25);
        expect(rec.ctx.fillStyle).toBe('#112233');
        expect(rec.ctx.strokeStyle).toBe('#445566');
      }
    }

    // 2. Zero WITH_ALPHA_CACHE churn across 200 repeated calls on Floors 2-5
    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let i = 0; i < 50; i += 1) {
        for (const floor of PEDESTAL_FLOORS) {
          const rec = createExactRecorder();
          rec.ctx.globalAlpha = 0.78;
          drawFloorCoupledSealPedestal(rec.ctx, floor, 24 + i, 24 + i, 24 + (i % 41));
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.ctx.globalAlpha).toBeCloseTo(0.78, 6);
        }
      }
      expect(setSpy, 'drawFloorCoupledSealPedestal must perform 0 Map.set writes').not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }

    // 3. StaticDungeonCache (cached offscreen) vs direct fallback path parity on Floors 2-5
    for (const floor of PEDESTAL_FLOORS) {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 7; x += 1) {
          const isWall = x === 0 || y === 0 || x === 6 || y === 4;
          let marker: RoomMarker = 'none';
          if (x === 2 && y === 2) marker = 'relic';
          else if (x === 3 && y === 2) marker = 'exit';
          else if (x === 4 && y === 2) marker = 'boss';
          else if (x === 5 && y === 2) marker = 'vault';
          cells.push({
            x,
            y,
            walkable: !isWall,
            fog: x === 5 && y === 2 ? 'explored' : 'visible',
            marker,
            hasLantern: x === 2 && y === 1,
          });
        }
      }
      const view: DungeonRenderView = {
        floor,
        width: 7,
        height: 5,
        playerX: 1,
        playerY: 2,
        cells,
      };

      // Direct fallback (no DOM)
      disposeTileCaches();
      const directRec = createExactRecorder();
      drawDungeonViewport(directRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, { skipPlayerToken: true });
      expect(directRec.getSaveDepth()).toBe(0);

      // Cached offscreen path (DOM installed)
      disposeTileCaches();
      activeDom = installSpyDom();
      const cachedRec = createExactRecorder();
      drawDungeonViewport(cachedRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, { skipPlayerToken: true });
      expect(cachedRec.getSaveDepth()).toBe(0);

      // Inspect BOTH the offscreen StaticDungeonCache buffer and the main viewport dynamic pass
      // to prove exact parity with direct rendering:
      // - Floors 4/5: static 'relic' + explored 'vault' bake into StaticDungeonCache (2), pulsing 'exit' paints dynamically (1).
      // - Floors 2/3: visible 'relic' defers into Pass 2b strictly after Pass 2a-mist (#0066E0/#34CCF6) / Pass 2a-seal (#002730),
      //   so explored 'vault' bakes into StaticDungeonCache (1) and 'relic' + 'exit' paint dynamically (2).
      const p = FLOOR_THEMES[floor].palette;
      const isPedestalTrimOp = (op: string): boolean => op.includes(`(${p.wallTrimStrong}@`);
      const directPedestalOps = directRec.ops.filter(isPedestalTrimOp);
      const cachedDynamicPedestalOps = cachedRec.ops.filter(isPedestalTrimOp);
      const offscreenPedestalOps = activeDom.offscreen.flatMap((entry) =>
        entry.rec.ops.filter(isPedestalTrimOp),
      );

      // 5F emits 2 wallTrimStrong ops per pedestal (arc stroke + stud fill); 2F-4F emit 1 per pedestal.
      const opsPerPedestal = floor === 5 ? 2 : 1;
      const isDeferredOverlayFloor = floor === 2 || floor === 3;
      const expectedStaticPedestals = isDeferredOverlayFloor ? 1 : 2;
      const expectedDynamicPedestals = isDeferredOverlayFloor ? 2 : 1;
      // 3 special markers ('relic', 'exit', 'vault') emit pedestals; 'boss' emits 0!
      expect(directPedestalOps.length, `${floor}F direct path renders exactly 3 pedestals ('relic','exit','vault', 0 'boss')`).toBe(
        3 * opsPerPedestal,
      );
      expect(
        offscreenPedestalOps.length,
        isDeferredOverlayFloor
          ? `${floor}F offscreen StaticDungeonCache buffer renders explored 'vault' pedestal (visible 'relic' deferred to Pass 2b)`
          : `${floor}F offscreen StaticDungeonCache buffer renders static 'relic' + explored 'vault' pedestals`,
      ).toBe(expectedStaticPedestals * opsPerPedestal);
      expect(
        cachedDynamicPedestalOps.length,
        isDeferredOverlayFloor
          ? `${floor}F cached main canvas renders dynamic 'relic' + pulsing 'exit' pedestals`
          : `${floor}F cached main canvas renders dynamic pulsing 'exit' pedestal`,
      ).toBe(expectedDynamicPedestals * opsPerPedestal);
      expect(
        offscreenPedestalOps.length + cachedDynamicPedestalOps.length,
        `${floor}F offscreen + dynamic pedestal ops must equal direct path with zero drop or duplication`,
      ).toBe(directPedestalOps.length);
      for (const dynOp of cachedDynamicPedestalOps) {
        expect(
          directPedestalOps.includes(dynOp),
          `${floor}F cached dynamic pedestal op ${dynOp} must match direct path`,
        ).toBe(true);
      }

      activeDom.restore();
      activeDom = null;
    }

    // 4. Static zero-allocation & red-line hygiene check for drawFloorCoupledSealPedestal
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const fnSig = 'export function drawFloorCoupledSealPedestal(';
    const fnStart = tilesSrc.indexOf(fnSig);
    expect(fnStart, 'src/render/tiles.ts must export drawFloorCoupledSealPedestal').toBeGreaterThan(-1);
    const fnEnd = tilesSrc.indexOf('\n}\n', fnStart + 1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = tilesSrc.slice(fnStart, fnEnd + 2);
    expect(fnBody).not.toContain('withAlpha(');
    expect(fnBody).not.toContain('`');
    expect(fnBody).not.toContain('=>');
    expect(fnBody).not.toContain('new ');
    expect(fnBody).not.toContain('Array(');
    expect(fnBody).not.toContain('Math.random');
    expect(fnBody).not.toContain('@ts-ignore');
    expect(fnBody).not.toContain('eslint-disable');
    expect(fnBody).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(fnBody).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
  });
});
