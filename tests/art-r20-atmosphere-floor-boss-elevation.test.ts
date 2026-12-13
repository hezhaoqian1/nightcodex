import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  drawFloorBattleDaisAtmosphere,
  getFloorBattleAtmospherePalette,
  type BattleStageAtmosphereParams,
} from '../src/render/battleStageAtmosphere';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';

// =============================================================================
// 1. Minimal Recording Canvas2D Harness & Exact sRGB/CVD Rasterizer Utilities
// =============================================================================

interface RgbFloat {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor extends RgbFloat {
  readonly a: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

type VisionMode = 'normal' | 'protanopia' | 'deuteranopia' | 'tritanopia';

const VISION_MATRICES: Readonly<Record<VisionMode, Matrix3x3>> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const ALL_VISION_MODES: readonly VisionMode[] = [
  'normal',
  'protanopia',
  'deuteranopia',
  'tritanopia',
];
const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

function srgbToLinear(channel255: number): number {
  const c = Math.max(0, Math.min(255, channel255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function parseCanvasColor(style: string): RgbaColor {
  const s = style.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return { r, g, b, a: 1 };
  }
  const m =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (m) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }
  throw new Error(`Unsupported color: ${style}`);
}

function rgbFromHex(hex: string): RgbFloat {
  const { r, g, b } = hexToRgb(hex);
  return { r, g, b };
}

function compositeOver(fg: RgbFloat, bg: RgbFloat, alpha: number): RgbFloat {
  const a = Math.max(0, Math.min(1, alpha));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  };
}

function relativeLuminanceRgb(rgb: RgbFloat, mode: VisionMode): number {
  const m = VISION_MATRICES[mode];
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

interface RecordedGradient {
  readonly kind: 'radial';
  readonly args: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

interface RecordedLineSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedEllipse {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly start: number;
  readonly end: number;
}

type RecordedSubpath =
  | {
      readonly kind: 'poly';
      readonly pts: ReadonlyArray<{ readonly x: number; readonly y: number }>;
      readonly closed: boolean;
    }
  | {
      readonly kind: 'ellipse';
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
      readonly start: number;
      readonly end: number;
    };

interface RecordedPaintOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string | RecordedGradient;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly dash: readonly number[];
  readonly pathClosed: boolean;
  readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly pathSegments: ReadonlyArray<RecordedLineSegment>;
  readonly ellipses: ReadonlyArray<RecordedEllipse>;
  readonly subpaths: ReadonlyArray<RecordedSubpath>;
}

interface MockCanvasOptions {
  readonly omitEllipse?: boolean;
  readonly throwOnEllipse?: boolean;
  readonly omitRadialGradient?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwOnLineCap?: boolean;
  readonly throwOnLineJoin?: boolean;
  readonly throwOnGlobalAlphaGet?: boolean;
  readonly throwOnGlobalAlphaSet?: boolean;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly paints: RecordedPaintOp[];
  readonly opCounts: Record<string, number>;
  readonly getSaveDepth: () => number;
  readonly getShadowBlurWrites: () => number;
  readonly getNonFiniteArgs: () => readonly string[];
}

function isRecordedGradient(v: unknown): v is RecordedGradient {
  return typeof v === 'object' && v !== null && (v as Partial<RecordedGradient>).kind === 'radial';
}

function createRecordingCtx(options: MockCanvasOptions = {}): MockCanvasRecorder {
  const ops: string[] = [];
  const paints: RecordedPaintOp[] = [];
  const opCounts: Record<string, number> = {};
  const nonFiniteArgs: string[] = [];

  let saveDepth = 0;
  let shadowBlur = 0;
  let shadowBlurWrites = 0;
  let globalAlpha = 1;
  let fillStyle: unknown = PALETTE.bgAbyss;
  let strokeStyle: unknown = PALETTE.borderSubtle;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentDash: number[] = [];

  let pathClosed = false;
  let pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  let currentPoint: { readonly x: number; readonly y: number } | null = null;
  let pathSegments: RecordedLineSegment[] = [];
  let pathEllipses: RecordedEllipse[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let subpaths: Array<
    | { kind: 'poly'; pts: Array<{ readonly x: number; readonly y: number }>; closed: boolean }
    | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; start: number; end: number }
  > = [];
  let currentPoly: {
    kind: 'poly';
    pts: Array<{ readonly x: number; readonly y: number }>;
    closed: boolean;
  } | null = null;

  const stack: Array<{
    globalAlpha: number;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    dash: number[];
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  const bump = (name: string): number => {
    const next = (opCounts[name] ?? 0) + 1;
    opCounts[name] = next;
    return next;
  };

  const checkNums = (opName: string, nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      const n = nums[i]!;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        nonFiniteArgs.push(`${opName}[${i}]=${String(n)}`);
      }
    }
  };

  const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : String(n));

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      if (options.throwOnGlobalAlphaGet) throw new Error('Hostile globalAlpha get');
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      if (options.throwOnGlobalAlphaSet) throw new Error('Hostile globalAlpha set');
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        nonFiniteArgs.push(`globalAlpha=${String(v)}`);
      }
      globalAlpha = v;
      ops.push(`globalAlpha=${fmt(v)}`);
    },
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
      checkNums('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap() {
      if (options.throwOnLineCap) throw new Error('Hostile lineCap get');
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      if (options.throwOnLineCap) throw new Error('Hostile lineCap set');
      lineCap = v;
    },
    get lineJoin() {
      if (options.throwOnLineJoin) throw new Error('Hostile lineJoin get');
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      if (options.throwOnLineJoin) throw new Error('Hostile lineJoin set');
      lineJoin = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurWrites += 1;
    },
    save: () => {
      bump('save');
      saveDepth += 1;
      stack.push({
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        dash: [...currentDash],
        tx,
        ty,
        sx,
        sy,
      });
      ops.push('save');
    },
    restore: () => {
      bump('restore');
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        globalAlpha = top.globalAlpha;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        currentDash = top.dash;
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
      }
      ops.push('restore');
    },
    translate: (x: number, y: number) => {
      bump('translate');
      checkNums('translate', [x, y]);
      tx += x * sx;
      ty += y * sy;
      ops.push(`translate(${fmt(x)},${fmt(y)})`);
    },
    scale: (x: number, y: number) => {
      bump('scale');
      checkNums('scale', [x, y]);
      sx *= x;
      sy *= y;
      ops.push(`scale(${fmt(x)},${fmt(y)})`);
    },
    beginPath: () => {
      bump('beginPath');
      pathClosed = false;
      pathPoints = [];
      currentPoint = null;
      pathSegments = [];
      pathEllipses = [];
      subpaths = [];
      currentPoly = null;
      ops.push('beginPath');
    },
    moveTo: (x: number, y: number) => {
      bump('moveTo');
      checkNums('moveTo', [x, y]);
      pathPoints.push({ x, y });
      currentPoint = { x, y };
      const px = tx + x * sx;
      const py = ty + y * sy;
      currentPoly = { kind: 'poly', pts: [{ x: px, y: py }], closed: false };
      subpaths.push(currentPoly);
      ops.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo: (x: number, y: number) => {
      bump('lineTo');
      checkNums('lineTo', [x, y]);
      pathPoints.push({ x, y });
      if (currentPoint !== null) {
        pathSegments.push({ x0: currentPoint.x, y0: currentPoint.y, x1: x, y1: y });
      }
      currentPoint = { x, y };
      const px = tx + x * sx;
      const py = ty + y * sy;
      if (currentPoly === null) {
        currentPoly = { kind: 'poly', pts: [{ x: px, y: py }], closed: false };
        subpaths.push(currentPoly);
      } else {
        currentPoly.pts.push({ x: px, y: py });
      }
      ops.push(`lineTo(${fmt(x)},${fmt(y)})`);
    },
    closePath: () => {
      bump('closePath');
      pathClosed = true;
      if (currentPoly !== null) currentPoly.closed = true;
      ops.push('closePath');
    },
    arc: (x: number, y: number, r: number, start: number, end: number) => {
      bump('arc');
      checkNums('arc', [x, y, r, start, end]);
      subpaths.push({
        kind: 'ellipse',
        cx: tx + x * sx,
        cy: ty + y * sy,
        rx: Math.abs(r * sx),
        ry: Math.abs(r * sy),
        start,
        end,
      });
      currentPoly = null;
      ops.push(`arc(${fmt(x)},${fmt(y)},${fmt(r)},${fmt(start)},${fmt(end)})`);
    },
    stroke: () => {
      bump('stroke');
      const s = typeof strokeStyle === 'string' ? strokeStyle : String(strokeStyle);
      paints.push({
        kind: 'stroke',
        style: s,
        globalAlpha,
        lineWidth,
        dash: [...currentDash],
        pathClosed,
        pathPoints: [...pathPoints],
        pathSegments: [...pathSegments],
        ellipses: [...pathEllipses],
        subpaths: subpaths.map((sp) =>
          sp.kind === 'poly' ? { kind: 'poly', pts: [...sp.pts], closed: sp.closed } : { ...sp },
        ),
      });
      ops.push(`stroke(lw=${fmt(lineWidth)},a=${fmt(globalAlpha)})`);
    },
    fill: () => {
      bump('fill');
      const styleSnapshot: string | RecordedGradient = isRecordedGradient(fillStyle)
        ? fillStyle
        : typeof fillStyle === 'string'
          ? fillStyle
          : String(fillStyle);
      paints.push({
        kind: 'fill',
        style: styleSnapshot,
        globalAlpha,
        lineWidth,
        dash: [...currentDash],
        pathClosed,
        pathPoints: [...pathPoints],
        pathSegments: [...pathSegments],
        ellipses: [...pathEllipses],
        subpaths: subpaths.map((sp) =>
          sp.kind === 'poly' ? { kind: 'poly', pts: [...sp.pts], closed: sp.closed } : { ...sp },
        ),
      });
      ops.push(`fill(a=${fmt(globalAlpha)})`);
    },
    setLineDash: (segments: number[]) => {
      bump('setLineDash');
      if (options.throwOnSetLineDash) throw new Error('Hostile setLineDash');
      currentDash = [...segments];
    },
  };

  if (!options.omitEllipse) {
    raw.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) => {
      bump('ellipse');
      if (options.throwOnEllipse) throw new Error('Hostile ellipse()');
      checkNums('ellipse', [x, y, rx, ry, rot, start, end]);
      pathEllipses.push({ cx: x, cy: y, rx, ry, start, end });
      subpaths.push({
        kind: 'ellipse',
        cx: tx + x * sx,
        cy: ty + y * sy,
        rx: Math.abs(rx * sx),
        ry: Math.abs(ry * sy),
        start,
        end,
      });
      currentPoly = null;
      ops.push(`ellipse(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)},${fmt(rot)},${fmt(start)},${fmt(end)})`);
    };
  }

  if (!options.omitRadialGradient) {
    raw.createRadialGradient = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      bump('createRadialGradient');
      checkNums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      const grad: RecordedGradient = {
        kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          stops.push({ offset, color });
        },
      };
      return grad;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    paints,
    opCounts,
    getSaveDepth: () => saveDepth,
    getShadowBlurWrites: () => shadowBlurWrites,
    getNonFiniteArgs: () => nonFiniteArgs,
  };
}

interface LayoutSpec {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly daisCx: number;
  readonly daisCy: number;
  readonly outerRx: number;
  readonly outerRy: number;
  readonly innerRx: number;
  readonly innerRy: number;
}

const LAYOUT_1280: LayoutSpec = {
  label: '1280x720',
  width: 1280,
  height: 720,
  daisCx: 605,
  daisCy: 356,
  outerRx: 330,
  outerRy: 62,
  innerRx: 278,
  innerRy: 49,
};

const LAYOUT_1024: LayoutSpec = {
  label: '1024x640',
  width: 1024,
  height: 640,
  daisCx: 492,
  daisCy: 318,
  outerRx: 264,
  outerRy: 54,
  innerRx: 222,
  innerRy: 42,
};

const LAYOUT_800: LayoutSpec = {
  label: '800x600',
  width: 800,
  height: 600,
  daisCx: 400,
  daisCy: 300,
  outerRx: 220,
  outerRy: 50,
  innerRx: 180,
  innerRy: 38,
};

const LAYOUT_360: LayoutSpec = {
  label: '360x640',
  width: 360,
  height: 640,
  daisCx: 180,
  daisCy: 335,
  outerRx: 140,
  outerRy: 50,
  innerRx: 110,
  innerRy: 38,
};

const LAYOUT_100: LayoutSpec = {
  label: '100x100',
  width: 100,
  height: 100,
  daisCx: 50,
  daisCy: 50,
  outerRx: 40,
  outerRy: 30,
  innerRx: 30,
  innerRy: 22,
};

const ALL_VIEWPORT_LAYOUTS: readonly LayoutSpec[] = [
  LAYOUT_1280,
  LAYOUT_1024,
  LAYOUT_800,
  LAYOUT_360,
  LAYOUT_100,
];

function makeParams(
  layout: LayoutSpec,
  overrides: Partial<BattleStageAtmosphereParams> = {},
): BattleStageAtmosphereParams {
  return {
    floor: 1,
    width: layout.width,
    height: layout.height,
    daisCx: layout.daisCx,
    daisCy: layout.daisCy,
    outerRx: layout.outerRx,
    outerRy: layout.outerRy,
    innerRx: layout.innerRx,
    innerRy: layout.innerRy,
    elapsedSec: 0,
    reducedMotion: true,
    reducedStimulus: false,
    isBoss: true,
    ...overrides,
  };
}

/**
 * Captures ONLY the Boss-only delta paint ops (`isBoss: true` minus `isBoss: false`).
 */
function captureBossDelta(
  floor: FloorNumber,
  layout: LayoutSpec,
  options: MockCanvasOptions = {},
): {
  readonly normalRec: MockCanvasRecorder;
  readonly bossRec: MockCanvasRecorder;
  readonly deltaPaints: readonly RecordedPaintOp[];
  readonly cornerStroke: RecordedPaintOp;
} {
  const normalRec = createRecordingCtx(options);
  const bossRec = createRecordingCtx(options);
  const okNormal = drawFloorBattleDaisAtmosphere(
    normalRec.ctx,
    makeParams(layout, { floor, isBoss: false }),
  );
  const okBoss = drawFloorBattleDaisAtmosphere(
    bossRec.ctx,
    makeParams(layout, { floor, isBoss: true }),
  );
  expect(okNormal, `${layout.label} F${floor} normal`).toBe(true);
  expect(okBoss, `${layout.label} F${floor} boss`).toBe(true);
  expect(normalRec.getSaveDepth()).toBe(0);
  expect(bossRec.getSaveDepth()).toBe(0);

  const deltaPaints = bossRec.paints.slice(normalRec.paints.length);
  const cornerStroke = deltaPaints.find(
    (p) => p.kind === 'stroke' && p.ellipses.length === 0 && p.pathSegments.length > 0,
  );
  expect(cornerStroke, `${layout.label} F${floor} must emit Boss corner stroke`).toBeDefined();
  return { normalRec, bossRec, deltaPaints, cornerStroke: cornerStroke! };
}

/**
 * Produces a 100% color-stripped, monochrome pure-geometry fingerprint of a list of PaintOps.
 */
function serializeMonochromeGeometry(paints: readonly RecordedPaintOp[]): string {
  return paints
    .map((p) => {
      const spDesc = p.subpaths
        .map((sp) => {
          if (sp.kind === 'poly') {
            const pts = sp.pts.map((pt) => `${pt.x.toFixed(3)},${pt.y.toFixed(3)}`).join(';');
            return `P(${sp.closed ? 'C' : 'O'}):${pts}`;
          }
          return `E:${sp.cx.toFixed(3)},${sp.cy.toFixed(3)},${sp.rx.toFixed(3)},${sp.ry.toFixed(3)},${sp.start.toFixed(4)},${sp.end.toFixed(4)}`;
        })
        .join('|');
      return `${p.kind}:lw=${p.lineWidth.toFixed(3)}:d=[${p.dash.join(',')}]:${spDesc}`;
    })
    .join('\n');
}

// =============================================================================
// 2. Exact 1px Multi-Layer Rasterizer (for L <= 0.045 verification across 4 layouts)
// =============================================================================

function pointInPolygon(
  px: number,
  py: number,
  pts: ReadonlyArray<{ readonly x: number; readonly y: number }>,
): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const xi = pts[i]!.x;
    const yi = pts[i]!.y;
    const xj = pts[j]!.x;
    const yj = pts[j]!.y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function distanceToSegmentSq(
  px: number,
  py: number,
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) {
    const ox = px - a.x;
    const oy = py - a.y;
    return ox * ox + oy * oy;
  }
  let t = ((px - a.x) * dx + (py - a.y) * dy) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ox = px - (a.x + t * dx);
  const oy = py - (a.y + t * dy);
  return ox * ox + oy * oy;
}

function distanceToEllipticalArc(
  px: number,
  py: number,
  e: {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  },
  maxDist: number,
): number {
  const ux = (px - e.cx) / e.rx;
  const uy = (py - e.cy) / e.ry;
  const rMin = e.rx < e.ry ? e.rx : e.ry;
  const margin = maxDist / rMin;
  const minQ = margin < 1 ? 1 - margin : 0;
  const maxQ = 1 + margin;
  const q2 = ux * ux + uy * uy;
  if (q2 < minQ * minQ || q2 > maxQ * maxQ) return Number.POSITIVE_INFINITY;

  const full = e.end - e.start >= Math.PI * 2 - 1e-6;
  let t = Math.atan2(uy, ux);
  if (!full) {
    const mid = 0.5 * (e.start + e.end);
    t = mid + Math.atan2(Math.sin(t - mid), Math.cos(t - mid));
    if (t < e.start) t = e.start;
    else if (t > e.end) t = e.end;
  }
  for (let k = 0; k < 4; k += 1) {
    const c = Math.cos(t);
    const s = Math.sin(t);
    const ex = e.cx + e.rx * c;
    const ey = e.cy + e.ry * s;
    const txv = -e.rx * s;
    const tyv = e.ry * c;
    const ddx = ex - px;
    const ddy = ey - py;
    const f = ddx * txv + ddy * tyv;
    const fp = txv * txv + tyv * tyv + ddx * (-e.rx * c) + ddy * (-e.ry * s);
    if (fp > 1e-6) {
      t -= Math.max(-0.5, Math.min(0.5, f / fp));
      if (!full) {
        if (t < e.start) t = e.start;
        else if (t > e.end) t = e.end;
      }
    }
  }
  let best = Math.hypot(px - (e.cx + e.rx * Math.cos(t)), py - (e.cy + e.ry * Math.sin(t)));
  if (!full) {
    const d0 = Math.hypot(px - (e.cx + e.rx * Math.cos(e.start)), py - (e.cy + e.ry * Math.sin(e.start)));
    const d1 = Math.hypot(px - (e.cx + e.rx * Math.cos(e.end)), py - (e.cy + e.ry * Math.sin(e.end)));
    if (d0 < best) best = d0;
    if (d1 < best) best = d1;
  }
  return best;
}

interface CompiledLayer {
  readonly idx: number;
  readonly paint: RecordedPaintOp;
  readonly isWash: boolean;
  readonly rgba: RgbaColor | null;
  readonly effAlpha: number;
  readonly washStops: ReadonlyArray<{ readonly offset: number; readonly rgba: RgbaColor }> | null;
  readonly washR0: number;
  readonly washR1: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly strokeHalf: number;
  readonly strokeHalfSq: number;
}

function compileLayers(paints: readonly RecordedPaintOp[]): CompiledLayer[] {
  return paints.map((paint, idx) => {
    const isWash = isRecordedGradient(paint.style);
    const rgba = isWash ? null : parseCanvasColor(paint.style as string);
    const effAlpha = rgba !== null ? rgba.a * paint.globalAlpha : 0;
    const grad = isWash ? (paint.style as RecordedGradient) : null;
    const washStops = grad
      ? grad.stops.map((st) => ({ offset: st.offset, rgba: parseCanvasColor(st.color) }))
      : null;
    const strokeHalf = paint.kind === 'stroke' ? paint.lineWidth * 0.5 + 0.35 : 0;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const sp of paint.subpaths) {
      if (sp.kind === 'poly') {
        for (const pt of sp.pts) {
          if (pt.x - strokeHalf < minX) minX = pt.x - strokeHalf;
          if (pt.x + strokeHalf > maxX) maxX = pt.x + strokeHalf;
          if (pt.y - strokeHalf < minY) minY = pt.y - strokeHalf;
          if (pt.y + strokeHalf > maxY) maxY = pt.y + strokeHalf;
        }
      } else {
        if (sp.cx - sp.rx - strokeHalf < minX) minX = sp.cx - sp.rx - strokeHalf;
        if (sp.cx + sp.rx + strokeHalf > maxX) maxX = sp.cx + sp.rx + strokeHalf;
        if (sp.cy - sp.ry - strokeHalf < minY) minY = sp.cy - sp.ry - strokeHalf;
        if (sp.cy + sp.ry + strokeHalf > maxY) maxY = sp.cy + sp.ry + strokeHalf;
      }
    }
    return {
      idx,
      paint,
      isWash,
      rgba,
      effAlpha,
      washStops,
      washR0: grad?.args[2] ?? 0.08,
      washR1: grad?.args[5] ?? 1,
      minX,
      maxX,
      minY,
      maxY,
      strokeHalf,
      strokeHalfSq: strokeHalf * strokeHalf,
    };
  });
}

function hitLayer(layer: CompiledLayer, px: number, py: number): boolean {
  if (px < layer.minX || px > layer.maxX || py < layer.minY || py > layer.maxY) return false;
  if (layer.rgba === null || layer.effAlpha <= 1e-5) return false;
  if (layer.paint.kind === 'fill') {
    for (const sp of layer.paint.subpaths) {
      if (sp.kind === 'poly') {
        if (pointInPolygon(px, py, sp.pts)) return true;
      } else {
        const dx = (px - sp.cx) / sp.rx;
        const dy = (py - sp.cy) / sp.ry;
        if (dx * dx + dy * dy <= 1) return true;
      }
    }
    return false;
  }
  const sh = layer.strokeHalf;
  const shSq = layer.strokeHalfSq;
  for (const sp of layer.paint.subpaths) {
    if (sp.kind === 'poly') {
      const pts = sp.pts;
      const limit = sp.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < limit; i += 1) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        if (px < Math.min(a.x, b.x) - sh || px > Math.max(a.x, b.x) + sh) continue;
        if (py < Math.min(a.y, b.y) - sh || py > Math.max(a.y, b.y) + sh) continue;
        if (distanceToSegmentSq(px, py, a, b) <= shSq) return true;
      }
    } else if (distanceToEllipticalArc(px, py, sp, sh) <= sh) {
      return true;
    }
  }
  return false;
}

function evalWash(layer: CompiledLayer, px: number, py: number): RgbaColor | null {
  if (!layer.isWash || layer.washStops === null) return null;
  const sp = layer.paint.subpaths[0];
  if (!sp || sp.kind !== 'ellipse') return null;
  const r = Math.hypot((px - sp.cx) / sp.rx, (py - sp.cy) / sp.ry);
  if (r >= 1) return null;
  const u = r <= layer.washR0 ? 0 : Math.min(1, (r - layer.washR0) / (layer.washR1 - layer.washR0));
  const [s0, s1, s2] = layer.washStops;
  let base: RgbaColor;
  if (u <= s0!.offset) base = s0!.rgba;
  else if (u <= s1!.offset) {
    const t = (u - s0!.offset) / (s1!.offset - s0!.offset);
    base = {
      r: s0!.rgba.r + (s1!.rgba.r - s0!.rgba.r) * t,
      g: s0!.rgba.g + (s1!.rgba.g - s0!.rgba.g) * t,
      b: s0!.rgba.b + (s1!.rgba.b - s0!.rgba.b) * t,
      a: s0!.rgba.a + (s1!.rgba.a - s0!.rgba.a) * t,
    };
  } else {
    const t = (u - s1!.offset) / (s2!.offset - s1!.offset);
    base = {
      r: s1!.rgba.r + (s2!.rgba.r - s1!.rgba.r) * t,
      g: s1!.rgba.g + (s2!.rgba.g - s1!.rgba.g) * t,
      b: s1!.rgba.b + (s2!.rgba.b - s1!.rgba.b) * t,
      a: s1!.rgba.a + (s2!.rgba.a - s1!.rgba.a) * t,
    };
  }
  return { r: base.r, g: base.g, b: base.b, a: base.a * layer.paint.globalAlpha };
}

function findCornerZoneLuminanceViolations(
  paints: readonly RecordedPaintOp[],
  cornerLayerIdx: number,
  substrates: ReadonlyArray<{ readonly name: string; readonly rgb: RgbFloat }>,
  ceiling = 0.045,
): { readonly luminanceViolations: string[]; readonly overlapPixels: string[] } {
  const layers = compileLayers(paints);
  const cornerLayer = layers[cornerLayerIdx]!;
  const nonWash = layers.filter((l) => !l.isWash);
  const washLayer = layers.find((l) => l.isWash) ?? null;

  const x0 = Math.floor(cornerLayer.minX);
  const x1 = Math.ceil(cornerLayer.maxX);
  const y0 = Math.floor(cornerLayer.minY);
  const y1 = Math.ceil(cornerLayer.maxY);

  const luminanceViolations: string[] = [];
  const overlapPixels: string[] = [];
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      if (!hitLayer(cornerLayer, x, y)) continue;
      const wash = washLayer ? evalWash(washLayer, x, y) : null;
      const hits: CompiledLayer[] = [];
      for (const l of nonWash) {
        if (hitLayer(l, x, y)) hits.push(l);
      }
      if (hits.length > 1 && overlapPixels.length < 5) {
        overlapPixels.push(`@(${x},${y}) layers=[${hits.map((h) => h.idx).join('+')}]`);
      }
      for (const sub of substrates) {
        for (const mode of ALL_VISION_MODES) {
          let comp = sub.rgb;
          if (wash !== null) comp = compositeOver(wash, comp, wash.a);
          for (const h of hits) {
            comp = compositeOver(h.rgba!, comp, h.effAlpha);
          }
          const lum = relativeLuminanceRgb(comp, mode);
          if (lum > ceiling) {
            luminanceViolations.push(
              `L=${lum.toFixed(4)} @(${x},${y}) [${sub.name}/${mode}] layers=[${hits.map((h) => h.idx).join('+')}]`,
            );
            return { luminanceViolations, overlapPixels };
          }
        }
      }
    }
  }
  return { luminanceViolations, overlapPixels };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// 3. Stage 7 R20A — 1F–5F Floor-Distinct Boss Corner Altar Geometry Tests
// =============================================================================

describe('Stage 7 R20A #1: 1F–5F Monochrome Pairwise Distinct Boss Corner Altar Geometry', () => {
  it('produces 10/10 pairwise distinct pure monochrome Boss-only delta geometry across floors 1..5 on 1280x720, 1024x640, 800x600, 360x640, and 100x100', () => {
    for (const layout of ALL_VIEWPORT_LAYOUTS) {
      const signaturesByFloor = new Map<FloorNumber, string>();
      const cornerSigByFloor = new Map<FloorNumber, string>();
      let baselineRingsAndFinialsSig: string | null = null;

      for (const floor of ALL_FLOORS) {
        const pal = getFloorBattleAtmospherePalette(floor);
        const { normalRec, bossRec, deltaPaints, cornerStroke } = captureBossDelta(floor, layout);

        // Preserve exact Art R10 Boss delta stroke/fill counts (3 strokes; 4 fills on desktop, 2 fills on 100x100 where compact E/W finials skip)
        expect((bossRec.opCounts.stroke ?? 0) - (normalRec.opCounts.stroke ?? 0)).toBe(3);
        const expectedFinials = layout === LAYOUT_100 ? 2 : 4;
        expect((bossRec.opCounts.fill ?? 0) - (normalRec.opCounts.fill ?? 0)).toBe(expectedFinials);
        expect(deltaPaints.length).toBe(3 + expectedFinials);

        // Corner stroke uses ONLY palette.bossInnerAccent with lineWidth <= 1.25
        expect(cornerStroke.style).toBe(pal.bossInnerAccent);
        expect(cornerStroke.lineWidth).toBeLessThanOrEqual(1.25);
        expect(cornerStroke.lineWidth).toBeGreaterThan(0);

        // Sections 1 & 3 (Boss outer/companion rings and cardinal finials) stay bit-identical across all 5 floors
        const nonCornerDelta = deltaPaints.filter((p) => p !== cornerStroke);
        expect(nonCornerDelta.length).toBe(2 + expectedFinials);
        const ringsAndFinialsSig = serializeMonochromeGeometry(nonCornerDelta);
        if (baselineRingsAndFinialsSig === null) {
          baselineRingsAndFinialsSig = ringsAndFinialsSig;
        } else {
          expect(
            ringsAndFinialsSig,
            `${layout.label} F${floor} Sections 1 & 3 (Boss rings & finials) must remain bit-identical across floors`,
          ).toBe(baselineRingsAndFinialsSig);
        }

        // Exact 4-quadrant mirror symmetry around (daisCx, daisCy)
        const pointKeys = new Set(
          cornerStroke.pathPoints.map(
            (pt) => `${(pt.x - layout.daisCx).toFixed(3)},${(pt.y - layout.daisCy).toFixed(3)}`,
          ),
        );
        for (const pt of cornerStroke.pathPoints) {
          const dx = pt.x - layout.daisCx;
          const dy = pt.y - layout.daisCy;
          expect(pointKeys.has(`${(-dx).toFixed(3)},${dy.toFixed(3)}`), `${layout.label} F${floor} X-mirror`).toBe(true);
          expect(pointKeys.has(`${dx.toFixed(3)},${(-dy).toFixed(3)}`), `${layout.label} F${floor} Y-mirror`).toBe(true);
          expect(pointKeys.has(`${(-dx).toFixed(3)},${(-dy).toFixed(3)}`), `${layout.label} F${floor} XY-mirror`).toBe(true);
        }

        signaturesByFloor.set(floor, serializeMonochromeGeometry(deltaPaints));
        cornerSigByFloor.set(floor, serializeMonochromeGeometry([cornerStroke]));
      }

      // Assert all 10/10 pairs (i < j) are strictly distinct in monochrome geometry
      let pairCount = 0;
      for (let i = 0; i < ALL_FLOORS.length; i += 1) {
        for (let j = i + 1; j < ALL_FLOORS.length; j += 1) {
          const fA = ALL_FLOORS[i]!;
          const fB = ALL_FLOORS[j]!;
          pairCount += 1;
          expect(
            signaturesByFloor.get(fA),
            `${layout.label} Boss delta geometry F${fA} vs F${fB} must differ without color`,
          ).not.toBe(signaturesByFloor.get(fB));
          expect(
            cornerSigByFloor.get(fA),
            `${layout.label} Boss corner geometry F${fA} vs F${fB} must differ without color`,
          ).not.toBe(cornerSigByFloor.get(fB));
        }
      }
      expect(pairCount).toBe(10);
    }
  });

  it('implements the canonical 1F–5F Eastern architectural corner bracket motifs (eave, broken stele, hui-wen, sluice grate, bell arc)', () => {
    const layout = LAYOUT_1280;
    const cornerX = layout.outerRx * 1.03;
    const cornerY = layout.outerRy * 1.08;

    const isAxisAligned = (seg: RecordedLineSegment): boolean =>
      Math.abs(seg.x1 - seg.x0) < 1e-6 || Math.abs(seg.y1 - seg.y0) < 1e-6;

    // 1F 残灯外庭: upturned outer eave tips extending cleanly outward + diagonal eave sweep + recessed vertical lantern ticks
    const f1 = captureBossDelta(1, layout).cornerStroke;
    const f1DiagCount = f1.pathSegments.filter((s) => !isAxisAligned(s)).length;
    const f1MaxDy = Math.max(...f1.pathPoints.map((pt) => Math.abs(pt.y - layout.daisCy)));
    const f1MaxDx = Math.max(...f1.pathPoints.map((pt) => Math.abs(pt.x - layout.daisCx)));
    expect(f1.subpaths.length, '1F: outer eave + inner bracket + lantern tick x 4 corners').toBe(12);
    expect(f1DiagCount, '1F: upturned outer eave tips must produce diagonal eave segments').toBeGreaterThanOrEqual(8);
    expect(f1MaxDy, '1F: upturned horizontal eave tips flare slightly beyond cornerY').toBeGreaterThan(cornerY + 1.0);
    expect(f1MaxDx, '1F: upturned vertical eave tips flare slightly beyond cornerX').toBeGreaterThan(cornerX + 1.0);

    // 2F 残碑回廊: broken-stele notched L-plinth with chamfered corner (no sharp (cornerX, cornerY) apex) & stepped asymmetric fissure
    const f2 = captureBossDelta(2, layout).cornerStroke;
    const f2HasExactCornerApex = f2.pathPoints.some(
      (pt) =>
        Math.abs(Math.abs(pt.x - layout.daisCx) - cornerX) < 1e-3 &&
        Math.abs(Math.abs(pt.y - layout.daisCy) - cornerY) < 1e-3,
    );
    const f2DiagCount = f2.pathSegments.filter((s) => !isAxisAligned(s)).length;
    expect(f2.subpaths.length, '2F: detached shard + chamfered corner plinth + inner bar x 4').toBe(12);
    expect(f2HasExactCornerApex, '2F: stele corner must be chiseled/chamfered rather than a raw square corner').toBe(false);
    expect(f2DiagCount, '2F: chiseled bevels & jagged fissure break must include angled facets').toBeGreaterThanOrEqual(8);

    // 3F 镇碑古庭: 100% rectilinear bronze hui-wen key-fret inward meander return
    const f3 = captureBossDelta(3, layout).cornerStroke;
    const f3DiagCount = f3.pathSegments.filter((s) => !isAxisAligned(s)).length;
    expect(f3DiagCount, '3F: bronze hui-wen key-fret must be strictly rectilinear (0 diagonal segments)').toBe(0);
    expect(f3.subpaths.length, '3F: outer hui-wen meander + inner bronze core x 4 corners').toBe(8);
    expect(f3.pathSegments.length, '3F: meander returns add extra orthogonal segments beyond plain double L').toBeGreaterThanOrEqual(32);

    // 4F 蚀渊暗渠: recessed aqueduct sluice-grate corner frame with paired parallel drainage bar ticks
    const f4 = captureBossDelta(4, layout).cornerStroke;
    const f4DiagCount = f4.pathSegments.filter((s) => !isAxisAligned(s)).length;
    expect(f4DiagCount, '4F: aqueduct sluice-grate corner frame must be strictly rectilinear').toBe(0);
    expect(f4.subpaths.length, '4F: outer rail + inner rail + 4 parallel drainage bar ticks x 4 corners').toBe(24);
    expect(f4.pathSegments.length).toBeGreaterThanOrEqual(32);

    // 5F 幽鸣钟廊: curved harmonic bell-gallery corner arc cradling a paired inner resonance bar
    const f5 = captureBossDelta(5, layout).cornerStroke;
    const f5SubpathAngles = new Set<string>();
    for (const seg of f5.pathSegments) {
      const ang = Math.atan2(Math.abs(seg.y1 - seg.y0), Math.abs(seg.x1 - seg.x0));
      f5SubpathAngles.add(ang.toFixed(2));
    }
    expect(f5.subpaths.length, '5F: curved outer bell arc + paired inner resonance bars x 4 corners').toBe(12);
    expect(
      f5SubpathAngles.size,
      '5F: curved harmonic bell-gallery chord arc must sweep through >= 5 distinct tangent angles',
    ).toBeGreaterThanOrEqual(5);
  });
});

describe('Stage 7 R20A #2: Viewport Bounds, Aura Clearance & Banner Safety (1280x720..100x100)', () => {
  const resolveBannerBottomY = (h: number): number =>
    h <= 680 ? h - 252 : h <= 780 ? h - 280 : h - 356;

  it('keeps every Boss corner vertex finite and strictly inside [0, width] x [0, height] across 1280x720, 1024x640, 800x600, 360x640, and 100x100', () => {
    for (const layout of ALL_VIEWPORT_LAYOUTS) {
      const auraRx = layout.outerRx * 1.12;
      const auraRy = layout.outerRy * 1.185;
      const bannerBottomY = resolveBannerBottomY(layout.height);

      for (const floor of ALL_FLOORS) {
        const { bossRec, cornerStroke } = captureBossDelta(floor, layout);
        expect(bossRec.getNonFiniteArgs(), `${layout.label} F${floor}`).toEqual([]);
        expect(cornerStroke.pathPoints.length, `${layout.label} F${floor}`).toBeGreaterThan(0);

        for (const pt of cornerStroke.pathPoints) {
          expect(Number.isFinite(pt.x), `${layout.label} F${floor} finite x`).toBe(true);
          expect(Number.isFinite(pt.y), `${layout.label} F${floor} finite y`).toBe(true);
          expect(pt.x, `${layout.label} F${floor} x >= 1`).toBeGreaterThanOrEqual(1);
          expect(pt.x, `${layout.label} F${floor} x <= width - 1`).toBeLessThanOrEqual(layout.width - 1);
          expect(pt.y, `${layout.label} F${floor} y >= 1`).toBeGreaterThanOrEqual(1);
          expect(pt.y, `${layout.label} F${floor} y <= height - 1`).toBeLessThanOrEqual(layout.height - 1);

          // Must remain strictly outside Boss outer aura ellipse (zero overlap with aura ring)
          const rAura = Math.hypot((pt.x - layout.daisCx) / auraRx, (pt.y - layout.daisCy) / auraRy);
          expect(
            rAura,
            `${layout.label} F${floor} corner vertex (${pt.x.toFixed(2)},${pt.y.toFixed(2)}) must stay outside aura ellipse`,
          ).toBeGreaterThan(1.0);

          // On desktop layouts, must stay strictly inside resolveBattleBannerBottomY(h)
          if (layout === LAYOUT_1280 || layout === LAYOUT_1024) {
            expect(
              pt.y,
              `${layout.label} F${floor} corner y=${pt.y.toFixed(2)} <= bannerBottomY(${bannerBottomY})`,
            ).toBeLessThanOrEqual(bannerBottomY);
          }
        }
      }
    }
  });

  it('clamps extreme edge-hugging and near-MAX_VALUE Boss corner vertices cleanly inside [0, width] x [0, height] with 0 non-finite args', () => {
    const edgeCases: ReadonlyArray<{ readonly label: string; readonly params: BattleStageAtmosphereParams }> = [
      {
        label: 'edge-hugging-100x100',
        params: {
          floor: 1,
          width: 100,
          height: 100,
          daisCx: 50,
          daisCy: 50,
          outerRx: 49,
          outerRy: 49,
          innerRx: 35,
          innerRy: 35,
          elapsedSec: 0,
          reducedMotion: true,
          reducedStimulus: false,
          isBoss: true,
        },
      },
      {
        label: 'tiny-2x2',
        params: {
          floor: 1,
          width: 2,
          height: 2,
          daisCx: 1,
          daisCy: 1,
          outerRx: 1,
          outerRy: 1,
          innerRx: 0.5,
          innerRy: 0.5,
          elapsedSec: 0,
          reducedMotion: true,
          reducedStimulus: false,
          isBoss: true,
        },
      },
      {
        label: 'ieee754-near-max',
        params: {
          floor: 1,
          width: 1280,
          height: 720,
          daisCx: 0,
          daisCy: 0,
          outerRx: 1e308,
          outerRy: 1e308,
          innerRx: 9e307,
          innerRy: 9e307,
          elapsedSec: 0,
          reducedMotion: true,
          reducedStimulus: false,
          isBoss: true,
        },
      },
      {
        label: 'ieee754-cross-axis-near-max',
        params: {
          floor: 1,
          width: 1280,
          height: 720,
          daisCx: 1.79e308,
          daisCy: 0,
          outerRx: 10,
          outerRy: 1e308,
          innerRx: 8,
          innerRy: 9e307,
          elapsedSec: 0,
          reducedMotion: true,
          reducedStimulus: false,
          isBoss: true,
        },
      },
    ];

    for (const ec of edgeCases) {
      for (const floor of ALL_FLOORS) {
        const normalRec = createRecordingCtx();
        const bossRec = createRecordingCtx();
        expect(drawFloorBattleDaisAtmosphere(normalRec.ctx, { ...ec.params, floor, isBoss: false })).toBe(true);
        expect(drawFloorBattleDaisAtmosphere(bossRec.ctx, { ...ec.params, floor, isBoss: true })).toBe(true);
        expect(bossRec.getSaveDepth()).toBe(0);
        expect(bossRec.getNonFiniteArgs(), `${ec.label} F${floor}`).toEqual([]);

        const cornerStroke = bossRec.paints
          .slice(normalRec.paints.length)
          .find((p) => p.kind === 'stroke' && p.ellipses.length === 0 && p.pathSegments.length > 0);
        expect(cornerStroke, `${ec.label} F${floor} corner stroke`).toBeDefined();
        for (const pt of cornerStroke!.pathPoints) {
          expect(Number.isFinite(pt.x)).toBe(true);
          expect(Number.isFinite(pt.y)).toBe(true);
          expect(pt.x).toBeGreaterThanOrEqual(0);
          expect(pt.x).toBeLessThanOrEqual(ec.params.width);
          expect(pt.y).toBeGreaterThanOrEqual(0);
          expect(pt.y).toBeLessThanOrEqual(ec.params.height);
        }
      }
    }
  });
});

describe('Stage 7 R20A #3: 1px Multi-Layer Corner Luminance Restraint (L <= 0.045) Across 4 Viewports & CVD', () => {
  it('keeps every rasterized pixel touched by 1F–5F Boss corners strictly <= 0.045 across 1280x720, 1024x640, 800x600, 360x640 x calm/peak x radial/fallback x Normal+P/D/T CVD', () => {
    const rasterLayouts = [LAYOUT_1280, LAYOUT_1024, LAYOUT_800, LAYOUT_360] as const;
    const animStates = [
      { label: 'calm', reducedMotion: true, elapsedSec: 0 },
      { label: 'peak', reducedMotion: false, elapsedSec: 1.366 },
    ] as const;

    for (const floor of ALL_FLOORS) {
      const substrates = [
        { name: 'PALETTE.bgAbyss', rgb: rgbFromHex(PALETTE.bgAbyss) },
        { name: 'PALETTE.inkDeep', rgb: rgbFromHex(PALETTE.inkDeep) },
        { name: 'PALETTE.bgIndigo', rgb: rgbFromHex(PALETTE.bgIndigo) },
        { name: `floor${floor}.floorBase`, rgb: rgbFromHex(FLOOR_THEMES[floor].palette.floorBase) },
      ];

      for (const layout of rasterLayouts) {
        for (const anim of animStates) {
          for (const omitRadialGradient of [false, true]) {
            const normalRec = createRecordingCtx({ omitRadialGradient });
            const bossRec = createRecordingCtx({ omitRadialGradient });
            const base = makeParams(layout, {
              floor,
              reducedMotion: anim.reducedMotion,
              elapsedSec: anim.elapsedSec,
            });
            expect(drawFloorBattleDaisAtmosphere(normalRec.ctx, { ...base, isBoss: false })).toBe(true);
            expect(drawFloorBattleDaisAtmosphere(bossRec.ctx, { ...base, isBoss: true })).toBe(true);

            const cornerIdx = bossRec.paints.findIndex(
              (p, idx) =>
                idx >= normalRec.paints.length &&
                p.kind === 'stroke' &&
                p.ellipses.length === 0 &&
                p.pathSegments.length > 0,
            );
            expect(cornerIdx).toBeGreaterThanOrEqual(normalRec.paints.length);

            const { luminanceViolations, overlapPixels } = findCornerZoneLuminanceViolations(
              bossRec.paints,
              cornerIdx,
              substrates,
              0.045,
            );
            expect(
              luminanceViolations,
              `F${floor} ${layout.label} ${anim.label} fallback=${omitRadialGradient}`,
            ).toEqual([]);
            expect(
              overlapPixels,
              `F${floor} ${layout.label} ${anim.label} Boss corners must have 0px overlap with any floor stonework, Boss aura, or finial`,
            ).toEqual([]);
          }
        }
      }
    }
  });
});

describe('Stage 7 R20A #4: Hard Redlines, Zero Churn & Hostile Canvas2D Resilience', () => {
  it('incurs zero Map.prototype.set churn, zero Math.random(), and zero shadowBlur writes across all 5 floors in Boss mode', () => {
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const randSpy = vi.spyOn(Math, 'random');

    for (const layout of [LAYOUT_1280, LAYOUT_1024]) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams(layout, { floor, isBoss: true, reducedMotion: false, elapsedSec: 1.366 }),
          ),
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getShadowBlurWrites()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);
      }
    }

    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(randSpy).not.toHaveBeenCalled();
  });

  it('degrades cleanly with 0 throws and saveDepth === 0 under hostile ellipse(), lineCap, lineJoin, globalAlpha & setLineDash', () => {
    const hostileConfigs: ReadonlyArray<{ readonly label: string; readonly opts: MockCanvasOptions }> = [
      { label: 'omitEllipse', opts: { omitEllipse: true } },
      { label: 'throwOnEllipse', opts: { throwOnEllipse: true } },
      { label: 'throwOnLineCap', opts: { throwOnLineCap: true } },
      { label: 'throwOnLineJoin', opts: { throwOnLineJoin: true } },
      { label: 'throwOnGlobalAlphaGet', opts: { throwOnGlobalAlphaGet: true } },
      { label: 'throwOnGlobalAlphaSet', opts: { throwOnGlobalAlphaSet: true } },
      { label: 'throwOnSetLineDash', opts: { throwOnSetLineDash: true } },
      {
        label: 'all-hostile-combined',
        opts: {
          throwOnEllipse: true,
          throwOnLineCap: true,
          throwOnLineJoin: true,
          throwOnGlobalAlphaGet: true,
          throwOnGlobalAlphaSet: true,
          throwOnSetLineDash: true,
        },
      },
    ];

    for (const cfg of hostileConfigs) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx(cfg.opts);
        let ok = false;
        expect(() => {
          ok = drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams(LAYOUT_1280, { floor, isBoss: true, reducedMotion: false, elapsedSec: 1.366 }),
          );
        }, `${cfg.label} F${floor}`).not.toThrow();
        expect(ok, `${cfg.label} F${floor}`).toBe(true);
        expect(rec.getSaveDepth(), `${cfg.label} F${floor}`).toBe(0);
        expect(rec.getNonFiniteArgs(), `${cfg.label} F${floor}`).toEqual([]);
        expect(rec.paints.length, `${cfg.label} F${floor}`).toBeGreaterThan(0);
      }
    }
  });

  it('obeys static redlines in src/render/battleStageAtmosphere.ts (zero shadowBlur, Math.random, #000/#FFF, inline setLineDash, runtime withAlpha)', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleStageAtmosphere.ts'),
      'utf8',
    );
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    expect(src).not.toMatch(/\.setLineDash\s*\(\s*\[/);
    expect(src).not.toMatch(/setLineDashSafe\s*\([^,)]*,\s*\[/);
    const drawEntryIdx = src.indexOf('function drawAmbientDaisWash');
    expect(drawEntryIdx).toBeGreaterThan(0);
    expect(src.slice(drawEntryIdx)).not.toContain('withAlpha(');
  });
});

// =============================================================================
// 4. [M3-2][P1] Small-Dais Quadrant Non-Inversion, Edge Separation & N/S Bounds
// =============================================================================

describe('Stage 7 R20A #5: [M3-2][P1] Small-Dais Corner Non-Inversion, Edge-Hugging Separation & N/S Finial Vertical Bounds', () => {
  it('[M3-2] keeps 1F–5F Boss corner brackets (64x48, outerRx=8, outerRy=5) and 3F Normal seal frames (outerRx=10, outerRy=5) strictly inside their quadrant without crossing (daisCx, daisCy)', () => {
    const tinyBossLayout: LayoutSpec = {
      label: '64x48-tiny-boss',
      width: 64,
      height: 48,
      daisCx: 32,
      daisCy: 24,
      outerRx: 8,
      outerRy: 5,
      innerRx: 6,
      innerRy: 3.5,
    };

    for (const floor of ALL_FLOORS) {
      const { bossRec, cornerStroke } = captureBossDelta(floor, tinyBossLayout);
      expect(bossRec.getSaveDepth(), `64x48 F${floor} saveDepth`).toBe(0);
      expect(bossRec.getNonFiniteArgs(), `64x48 F${floor} finite`).toEqual([]);

      const polySubpaths = cornerStroke.subpaths.filter(
        (sp): sp is Extract<RecordedSubpath, { kind: 'poly' }> => sp.kind === 'poly',
      );
      expect(polySubpaths.length, `64x48 F${floor} must emit 4-quadrant poly subpaths`).toBeGreaterThanOrEqual(8);

      const seenQuadrants = new Set<string>();
      for (let spIdx = 0; spIdx < polySubpaths.length; spIdx += 1) {
        const sp = polySubpaths[spIdx]!;
        expect(sp.pts.length).toBeGreaterThanOrEqual(2);
        const sx0 = Math.sign(sp.pts[0]!.x - tinyBossLayout.daisCx);
        const sy0 = Math.sign(sp.pts[0]!.y - tinyBossLayout.daisCy);
        expect(sx0, `64x48 F${floor} sp#${spIdx} must not start on cx`).not.toBe(0);
        expect(sy0, `64x48 F${floor} sp#${spIdx} must not start on cy`).not.toBe(0);
        seenQuadrants.add(`${sx0},${sy0}`);

        for (const pt of sp.pts) {
          const dx = pt.x - tinyBossLayout.daisCx;
          const dy = pt.y - tinyBossLayout.daisCy;
          expect(
            Math.sign(dx),
            `64x48 F${floor} sp#${spIdx} vertex (${pt.x.toFixed(2)},${pt.y.toFixed(2)}) crossed daisCx=${tinyBossLayout.daisCx}`,
          ).toBe(sx0);
          expect(
            Math.sign(dy),
            `64x48 F${floor} sp#${spIdx} vertex (${pt.x.toFixed(2)},${pt.y.toFixed(2)}) crossed daisCy=${tinyBossLayout.daisCy}`,
          ).toBe(sy0);
          expect(Math.abs(dx), `64x48 F${floor} sp#${spIdx} |dx| > 0`).toBeGreaterThan(0.5);
          expect(Math.abs(dy), `64x48 F${floor} sp#${spIdx} |dy| > 0`).toBeGreaterThan(0.5);
        }
      }
      expect(seenQuadrants.size, `64x48 F${floor} must occupy all 4 quadrants`).toBe(4);

      // 1F inner bracket & lantern tick must stay strictly inside outer corner (no offsetX > legX inversion)
      if (floor === 1) {
        // Subpaths per corner: 0=outer eave, 1=inner bracket, 2=lantern tick (in quadrant 0: sx=-1, sy=-1)
        const outerSp = polySubpaths[0]!;
        const innerSp = polySubpaths[1]!;
        const tickSp = polySubpaths[2]!;
        const outerMaxDx = Math.max(...outerSp.pts.map((pt) => Math.abs(pt.x - tinyBossLayout.daisCx)));
        const innerDxs = innerSp.pts.map((pt) => Math.abs(pt.x - tinyBossLayout.daisCx));
        const innerMaxDx = Math.max(...innerDxs);
        const innerMinDx = Math.min(...innerDxs);
        expect(innerMaxDx, '64x48 F1 inner bracket must stay inside outer corner').toBeLessThan(outerMaxDx);
        expect(innerMinDx, '64x48 F1 inner bracket must not invert past outer arm').toBeLessThan(innerMaxDx);
        const tickDys = tickSp.pts.map((pt) => Math.abs(pt.y - tinyBossLayout.daisCy));
        expect(tickDys[0]!, '64x48 F1 lantern tick start must stay closer to corner than end').toBeGreaterThan(
          tickDys[1]!,
        );
      }
    }

    // 3F Normal (64x48, outerRx=10, outerRy=5): bronze corner seal frame & inner stepped notches must not flip across center
    const f3TinyLayout: LayoutSpec = {
      label: '64x48-3f-normal',
      width: 64,
      height: 48,
      daisCx: 32,
      daisCy: 24,
      outerRx: 10,
      outerRy: 5,
      innerRx: 7,
      innerRy: 3.5,
    };
    const f3Rec = createRecordingCtx();
    const pal3 = getFloorBattleAtmospherePalette(3);
    expect(drawFloorBattleDaisAtmosphere(f3Rec.ctx, makeParams(f3TinyLayout, { floor: 3, isBoss: false }))).toBe(true);
    expect(f3Rec.getSaveDepth()).toBe(0);
    expect(f3Rec.getNonFiniteArgs()).toEqual([]);

    const cornerFrameStroke = f3Rec.paints.find(
      (p) => p.kind === 'stroke' && p.style === pal3.secondaryStroke && p.subpaths.length === 8,
    );
    expect(cornerFrameStroke, '3F Normal must emit 8-subpath bronze corner seal frames').toBeDefined();
    for (let i = 0; i < 4; i += 1) {
      const outerSp = cornerFrameStroke!.subpaths[i * 2]!;
      const innerSp = cornerFrameStroke!.subpaths[i * 2 + 1]!;
      expect(outerSp.kind).toBe('poly');
      expect(innerSp.kind).toBe('poly');
      if (outerSp.kind !== 'poly' || innerSp.kind !== 'poly') continue;

      const sx0 = Math.sign(outerSp.pts[1]!.x - f3TinyLayout.daisCx);
      const sy0 = Math.sign(outerSp.pts[1]!.y - f3TinyLayout.daisCy);
      expect(sx0).not.toBe(0);
      expect(sy0).not.toBe(0);

      for (const pt of [...outerSp.pts, ...innerSp.pts]) {
        expect(
          Math.sign(pt.x - f3TinyLayout.daisCx),
          `3F corner#${i} vertex (${pt.x.toFixed(2)},${pt.y.toFixed(2)}) crossed daisCx`,
        ).toBe(sx0);
        expect(
          Math.sign(pt.y - f3TinyLayout.daisCy),
          `3F corner#${i} vertex (${pt.x.toFixed(2)},${pt.y.toFixed(2)}) crossed daisCy`,
        ).toBe(sy0);
      }

      // Monotonic non-inverted geometry: outer corner > inner step > inner arm end > outer arm end > 0
      const outerCornerDx = Math.abs(outerSp.pts[1]!.x - f3TinyLayout.daisCx);
      const outerArmEndDx = Math.abs(outerSp.pts[0]!.x - f3TinyLayout.daisCx);
      const innerCornerDx = Math.abs(innerSp.pts[1]!.x - f3TinyLayout.daisCx);
      const innerArmEndDx = Math.abs(innerSp.pts[0]!.x - f3TinyLayout.daisCx);
      expect(outerCornerDx).toBeGreaterThan(innerCornerDx);
      expect(innerCornerDx).toBeGreaterThan(innerArmEndDx);
      expect(innerArmEndDx).toBeGreaterThan(outerArmEndDx);
      expect(outerArmEndDx).toBeGreaterThan(0);

      const outerCornerDy = Math.abs(outerSp.pts[1]!.y - f3TinyLayout.daisCy);
      const outerArmEndDy = Math.abs(outerSp.pts[2]!.y - f3TinyLayout.daisCy);
      const innerCornerDy = Math.abs(innerSp.pts[1]!.y - f3TinyLayout.daisCy);
      const innerArmEndDy = Math.abs(innerSp.pts[2]!.y - f3TinyLayout.daisCy);
      expect(outerCornerDy).toBeGreaterThan(innerCornerDy);
      expect(innerCornerDy).toBeGreaterThan(innerArmEndDy);
      expect(innerArmEndDy).toBeGreaterThan(outerArmEndDy);
      expect(outerArmEndDy).toBeGreaterThan(0);
    }

    // Recessed square bronze seal pins must also stay strictly inside their quadrant
    const sealPins = f3Rec.paints.filter(
      (p) => p.kind === 'fill' && p.style === pal3.accentGlintFill && p.pathClosed && p.pathPoints.length === 4,
    );
    expect(sealPins.length).toBe(4);
    for (let i = 0; i < sealPins.length; i += 1) {
      const pin = sealPins[i]!;
      const sx0 = Math.sign(pin.pathPoints[0]!.x - f3TinyLayout.daisCx);
      const sy0 = Math.sign(pin.pathPoints[0]!.y - f3TinyLayout.daisCy);
      expect(sx0).not.toBe(0);
      expect(sy0).not.toBe(0);
      for (const pt of pin.pathPoints) {
        expect(Math.sign(pt.x - f3TinyLayout.daisCx)).toBe(sx0);
        expect(Math.sign(pt.y - f3TinyLayout.daisCy)).toBe(sy0);
      }
    }
  });

  it('[M3-2] keeps outer eave/bracket and inner bracket x-coordinates cleanly separated without collapsing onto width - 1 on edge-hugging 360x640 (outerRx=178, outerRy=50) across 1F–5F Boss', () => {
    const edgeHugLayout: LayoutSpec = {
      label: '360x640-edge-hugging',
      width: 360,
      height: 640,
      daisCx: 180,
      daisCy: 335,
      outerRx: 178,
      outerRy: 50,
      innerRx: 140,
      innerRy: 38,
    };
    const rightBound = edgeHugLayout.width - 1;
    const cornerSigByFloor = new Map<FloorNumber, string>();

    for (const floor of ALL_FLOORS) {
      const { bossRec, cornerStroke } = captureBossDelta(floor, edgeHugLayout);
      expect(bossRec.getSaveDepth()).toBe(0);
      expect(bossRec.getNonFiniteArgs()).toEqual([]);

      // All vertices strictly inside [1, width - 1] x [1, height - 1]
      for (const pt of cornerStroke.pathPoints) {
        expect(pt.x, `360x640-hug F${floor} x >= 1`).toBeGreaterThanOrEqual(1);
        expect(pt.x, `360x640-hug F${floor} x <= width-1`).toBeLessThanOrEqual(rightBound);
        expect(pt.y, `360x640-hug F${floor} y >= 1`).toBeGreaterThanOrEqual(1);
        expect(pt.y, `360x640-hug F${floor} y <= height-1`).toBeLessThanOrEqual(edgeHugLayout.height - 1);
      }

      // Inspect the top-right quadrant (QUAD index 1: sx=+1, sy=-1) subpaths
      const polySubpaths = cornerStroke.subpaths.filter(
        (sp): sp is Extract<RecordedSubpath, { kind: 'poly' }> => sp.kind === 'poly',
      );
      const perCorner = polySubpaths.length / 4;
      expect(Number.isInteger(perCorner)).toBe(true);
      const q1Subpaths = polySubpaths.slice(perCorner, perCorner * 2);

      switch (floor) {
        case 1: {
          // q1Subpaths: [0]=outer eave (pts[2]=corner vertex, pts[4]=eave flare tip), [1]=inner bracket, [2]=lantern tick
          const outerEave = q1Subpaths[0]!;
          const innerBracket = q1Subpaths[1]!;
          const eaveFlareX = outerEave.pts[4]!.x;
          const outerCornerX = outerEave.pts[2]!.x;
          const innerMaxX = Math.max(...innerBracket.pts.map((pt) => pt.x));
          expect(eaveFlareX, '1F eave flare tip stays <= width - 1').toBeLessThanOrEqual(rightBound);
          expect(outerCornerX, '1F outer corner stays strictly left of eave flare tip').toBeLessThan(eaveFlareX - 1.0);
          expect(innerMaxX, '1F inner bracket stays cleanly separated from outer corner').toBeLessThan(outerCornerX - 2.0);
          expect(innerMaxX, '1F inner bracket must not collapse onto width - 1').toBeLessThan(rightBound - 2.0);
          break;
        }
        case 2: {
          // q1Subpaths: [0]=detached shard, [1]=main corner plinth, [2]=inner stele bar
          const outerPlinth = q1Subpaths[1]!;
          const innerBar = q1Subpaths[2]!;
          const outerMaxX = Math.max(...outerPlinth.pts.map((pt) => pt.x));
          const innerMaxX = Math.max(...innerBar.pts.map((pt) => pt.x));
          expect(innerMaxX, '2F inner stele bar must stay cleanly separated from outer plinth').toBeLessThan(
            outerMaxX - 2.0,
          );
          expect(innerMaxX, '2F inner stele bar must not collapse onto width - 1').toBeLessThan(rightBound - 2.0);
          break;
        }
        case 3: {
          // q1Subpaths: [0]=outer hui-wen meander (pts[5],pts[6]=return hook), [1]=inner bronze core
          const outerHuiWen = q1Subpaths[0]!;
          const innerCore = q1Subpaths[1]!;
          const outerMaxX = Math.max(...outerHuiWen.pts.map((pt) => pt.x));
          const returnHookX = outerHuiWen.pts[5]!.x;
          const innerMaxX = Math.max(...innerCore.pts.map((pt) => pt.x));
          expect(returnHookX, '3F hui-wen return hook must not collapse onto outer vertical leg').toBeLessThan(
            outerMaxX - 1.5,
          );
          expect(innerMaxX, '3F inner bronze core must stay cleanly separated from outer hui-wen').toBeLessThan(
            outerMaxX - 2.0,
          );
          expect(innerMaxX, '3F inner bronze core must not collapse onto width - 1').toBeLessThan(rightBound - 2.0);
          break;
        }
        case 4: {
          // q1Subpaths: [0]=outer rail, [1]=inner channel, [2..5]=drainage ticks
          const outerRail = q1Subpaths[0]!;
          const innerChannel = q1Subpaths[1]!;
          const outerMaxX = Math.max(...outerRail.pts.map((pt) => pt.x));
          const innerMaxX = Math.max(...innerChannel.pts.map((pt) => pt.x));
          expect(innerMaxX, '4F inner sluice channel must stay cleanly separated from outer rail').toBeLessThan(
            outerMaxX - 2.0,
          );
          expect(innerMaxX, '4F inner sluice channel must not collapse onto width - 1').toBeLessThan(rightBound - 2.0);
          break;
        }
        case 5: {
          // q1Subpaths: [0]=7-point curved outer bell arc, [1]=outer resonance bar, [2]=inner resonance bar
          const outerArc = q1Subpaths[0]!;
          const outerResBar = q1Subpaths[1]!;
          const outerArcXs = outerArc.pts.map((pt) => pt.x);
          const collapsedAtEdge = outerArcXs.filter((x) => Math.abs(x - rightBound) < 1e-4).length;
          expect(collapsedAtEdge, '5F bell arc must not collapse multiple chords onto width - 1').toBeLessThanOrEqual(1);
          const outerMaxX = Math.max(...outerArcXs);
          const resMaxX = Math.max(...outerResBar.pts.map((pt) => pt.x));
          expect(resMaxX, '5F inner resonance bar must stay cleanly separated from outer bell arc').toBeLessThan(
            outerMaxX - 2.0,
          );
          expect(resMaxX, '5F inner resonance bar must not collapse onto width - 1').toBeLessThan(rightBound - 2.0);
          break;
        }
      }

      cornerSigByFloor.set(floor, serializeMonochromeGeometry([cornerStroke]));
    }

    // All 10/10 floor pairs remain distinct without color even on edge-hugging 360x640
    for (let i = 0; i < ALL_FLOORS.length; i += 1) {
      for (let j = i + 1; j < ALL_FLOORS.length; j += 1) {
        expect(cornerSigByFloor.get(ALL_FLOORS[i]!)).not.toBe(cornerSigByFloor.get(ALL_FLOORS[j]!));
      }
    }
  });

  it('[M3-2] guards Boss N/S finials against vertical [1, height - 1] overflow on short 360x160 viewports (daisCy=80, outerRy=66) across 1F–5F Boss', () => {
    const shortLayout: LayoutSpec = {
      label: '360x160-short-boss',
      width: 360,
      height: 160,
      daisCx: 180,
      daisCy: 80,
      outerRx: 140,
      outerRy: 66,
      innerRx: 110,
      innerRy: 50,
    };

    for (const floor of ALL_FLOORS) {
      const normalRec = createRecordingCtx();
      const bossRec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(normalRec.ctx, makeParams(shortLayout, { floor, isBoss: false }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(bossRec.ctx, makeParams(shortLayout, { floor, isBoss: true }))).toBe(true);
      expect(bossRec.getSaveDepth()).toBe(0);
      expect(bossRec.getNonFiniteArgs()).toEqual([]);

      // Every drawn vertex across ALL paint ops must strictly stay inside [0, width] x [0, height]
      for (const paint of bossRec.paints) {
        for (const pt of paint.pathPoints) {
          expect(pt.x, `360x160 F${floor} vertex x=${pt.x.toFixed(2)} >= 0`).toBeGreaterThanOrEqual(0);
          expect(pt.x, `360x160 F${floor} vertex x=${pt.x.toFixed(2)} <= width`).toBeLessThanOrEqual(shortLayout.width);
          expect(pt.y, `360x160 F${floor} vertex y=${pt.y.toFixed(2)} >= 0`).toBeGreaterThanOrEqual(0);
          expect(pt.y, `360x160 F${floor} vertex y=${pt.y.toFixed(2)} <= height`).toBeLessThanOrEqual(shortLayout.height);
        }
      }

      // Every Boss-delta vertex (corners & finials) must strictly obey [1, width - 1] x [1, height - 1]
      const deltaPaints = bossRec.paints.slice(normalRec.paints.length);
      for (const paint of deltaPaints) {
        for (const pt of paint.pathPoints) {
          expect(pt.x, `360x160 F${floor} boss vertex x=${pt.x.toFixed(2)} >= 1`).toBeGreaterThanOrEqual(1);
          expect(pt.x, `360x160 F${floor} boss vertex x=${pt.x.toFixed(2)} <= width-1`).toBeLessThanOrEqual(
            shortLayout.width - 1,
          );
          expect(pt.y, `360x160 F${floor} boss vertex y=${pt.y.toFixed(2)} >= 1`).toBeGreaterThanOrEqual(1);
          expect(pt.y, `360x160 F${floor} boss vertex y=${pt.y.toFixed(2)} <= height-1`).toBeLessThanOrEqual(
            shortLayout.height - 1,
          );
        }
      }
    }

    // Intermediate vertical headroom: compact/pulled-in N/S finials fit cleanly inside [1, height - 1] & clear auraRy + 1.5
    const compactNsCases: ReadonlyArray<{ readonly label: string; readonly layout: LayoutSpec }> = [
      {
        label: '360x160-compact-ns-outerRy63',
        layout: {
          label: '360x160-outerRy63',
          width: 360,
          height: 160,
          daisCx: 180,
          daisCy: 80,
          outerRx: 140,
          outerRy: 63,
          innerRx: 110,
          innerRy: 48,
        },
      },
      {
        label: '1280x720-top-edge-daisCy80',
        layout: {
          label: '1280x720-daisCy80',
          width: 1280,
          height: 720,
          daisCx: 605,
          daisCy: 80,
          outerRx: 330,
          outerRy: 62,
          innerRx: 278,
          innerRy: 49,
        },
      },
    ];
    for (const cc of compactNsCases) {
      const pal = getFloorBattleAtmospherePalette(3);
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams(cc.layout, { floor: 3, isBoss: true }))).toBe(true);
      const nsFinials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4 &&
          Math.abs(p.pathPoints[0]!.x - cc.layout.daisCx) < 1e-6,
      );
      expect(nsFinials.length, `${cc.label} must draw 2 clamped/compact N/S finials`).toBe(2);
      const auraRy = cc.layout.outerRy * 1.185;
      for (const finial of nsFinials) {
        const dys = finial.pathPoints.map((pt) => Math.abs(pt.y - cc.layout.daisCy));
        expect(Math.min(...dys), `${cc.label} inner tip clears auraRy + 1.5`).toBeGreaterThanOrEqual(
          auraRy + 1.5 - 1e-6,
        );
        for (const pt of finial.pathPoints) {
          expect(pt.y, `${cc.label} y >= 1`).toBeGreaterThanOrEqual(1 - 1e-6);
          expect(pt.y, `${cc.label} y <= height - 1`).toBeLessThanOrEqual(cc.layout.height - 1 + 1e-6);
        }
      }
    }
  });
});

// =============================================================================
// 5. [D4-1][P1] & [D4-5a] 1F–5F Normal Stonework Bounds, Non-Inversion & 4F Aqueduct Geometry
// =============================================================================

describe('Stage 7 R20A #6: [D4-1][D4-5a] 1F–5F Normal Stonework Bounds, Center Non-Crossing & 4F Aqueduct Regression', () => {
  const SMALL_DAIS_LAYOUTS: readonly LayoutSpec[] = [
    {
      label: '64x48',
      width: 64,
      height: 48,
      daisCx: 32,
      daisCy: 24,
      outerRx: 8,
      outerRy: 5,
      innerRx: 6,
      innerRy: 3.5,
    },
    {
      label: 'tiny-2x2',
      width: 2,
      height: 2,
      daisCx: 1,
      daisCy: 1,
      outerRx: 1,
      outerRy: 1,
      innerRx: 0.5,
      innerRy: 0.5,
    },
    {
      label: 'edge-hugging-100x100',
      width: 100,
      height: 100,
      daisCx: 50,
      daisCy: 50,
      outerRx: 49,
      outerRy: 49,
      innerRx: 35,
      innerRy: 35,
    },
  ];

  it('[D4-1][D4-5a] keeps ALL 1F–5F normal-floor stonework vertices & nodal dots inside [0, width] x [0, height] without crossing (daisCx, daisCy) on 64x48 and tiny-2x2', () => {
    for (const layout of SMALL_DAIS_LAYOUTS) {
      for (const floor of ALL_FLOORS) {
        const pal = getFloorBattleAtmospherePalette(floor);
        const normalRec = createRecordingCtx();
        const bossRec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(normalRec.ctx, makeParams(layout, { floor, isBoss: false })),
          `${layout.label} F${floor} normal`,
        ).toBe(true);
        expect(
          drawFloorBattleDaisAtmosphere(bossRec.ctx, makeParams(layout, { floor, isBoss: true })),
          `${layout.label} F${floor} boss`,
        ).toBe(true);
        expect(normalRec.getSaveDepth()).toBe(0);
        expect(bossRec.getSaveDepth()).toBe(0);
        expect(normalRec.getNonFiniteArgs(), `${layout.label} F${floor} normal finite`).toEqual([]);
        expect(bossRec.getNonFiniteArgs(), `${layout.label} F${floor} boss finite`).toEqual([]);

        // Check EVERY vertex across ALL normalRec.paints AND ALL bossRec.paints (no slicing!)
        for (const [modeLabel, rec] of [
          ['normal', normalRec],
          ['boss', bossRec],
        ] as const) {
          for (let pIdx = 0; pIdx < rec.paints.length; pIdx += 1) {
            const paint = rec.paints[pIdx]!;
            for (const pt of paint.pathPoints) {
              expect(
                pt.x,
                `${layout.label} F${floor} ${modeLabel} paint#${pIdx} x=${pt.x.toFixed(4)} >= 0`,
              ).toBeGreaterThanOrEqual(-1e-9);
              expect(
                pt.x,
                `${layout.label} F${floor} ${modeLabel} paint#${pIdx} x=${pt.x.toFixed(4)} <= ${layout.width}`,
              ).toBeLessThanOrEqual(layout.width + 1e-9);
              expect(
                pt.y,
                `${layout.label} F${floor} ${modeLabel} paint#${pIdx} y=${pt.y.toFixed(4)} >= 0`,
              ).toBeGreaterThanOrEqual(-1e-9);
              expect(
                pt.y,
                `${layout.label} F${floor} ${modeLabel} paint#${pIdx} y=${pt.y.toFixed(4)} <= ${layout.height}`,
              ).toBeLessThanOrEqual(layout.height + 1e-9);
            }
          }
        }

        const cx = layout.daisCx;
        const cy = layout.daisCy;

        switch (floor) {
          case 1: {
            // 1F: 8 radial seams, 4 corner brackets, 4 corner glints + 4 threshold glints stay strictly in their quadrant
            const seams = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && p.subpaths.length === 8,
            );
            expect(seams, `${layout.label} F1 seams`).toBeDefined();
            for (const sp of seams!.subpaths) {
              expect(sp.kind).toBe('poly');
              if (sp.kind !== 'poly') continue;
              const sx0 = Math.sign(sp.pts[0]!.x - cx);
              const sy0 = Math.sign(sp.pts[0]!.y - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              expect(Math.sign(sp.pts[1]!.x - cx)).toBe(sx0);
              expect(Math.sign(sp.pts[1]!.y - cy)).toBe(sy0);
              expect(Math.hypot(sp.pts[1]!.x - cx, sp.pts[1]!.y - cy)).toBeGreaterThan(
                Math.hypot(sp.pts[0]!.x - cx, sp.pts[0]!.y - cy),
              );
            }

            const brackets = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.accentStroke && p.subpaths.length === 4,
            );
            expect(brackets, `${layout.label} F1 brackets`).toBeDefined();
            for (const sp of brackets!.subpaths) {
              if (sp.kind !== 'poly') continue;
              const sx0 = Math.sign(sp.pts[1]!.x - cx);
              const sy0 = Math.sign(sp.pts[1]!.y - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              for (const pt of sp.pts) {
                expect(Math.sign(pt.x - cx), `${layout.label} F1 bracket crossed cx`).toBe(sx0);
                expect(Math.sign(pt.y - cy), `${layout.label} F1 bracket crossed cy`).toBe(sy0);
              }
            }

            const glints = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.accentGlintFill && p.pathClosed && p.pathPoints.length === 4,
            );
            expect(glints.length, `${layout.label} F1 8 glint diamonds`).toBe(8);
            for (let gIdx = 0; gIdx < glints.length; gIdx += 1) {
              const g = glints[gIdx]!;
              const sx0 = Math.sign(g.pathPoints[0]!.x - cx);
              const sy0 = Math.sign(g.pathPoints[0]!.y - cy);
              expect(sx0, `${layout.label} F1 glint#${gIdx} center x off-axis`).not.toBe(0);
              expect(sy0, `${layout.label} F1 glint#${gIdx} center y off-axis`).not.toBe(0);
              for (const pt of g.pathPoints) {
                expect(
                  Math.sign(pt.x - cx),
                  `${layout.label} F1 glint#${gIdx} vertex (${pt.x.toFixed(3)},${pt.y.toFixed(3)}) crossed daisCx`,
                ).toBe(sx0);
                expect(
                  Math.sign(pt.y - cy),
                  `${layout.label} F1 glint#${gIdx} vertex (${pt.x.toFixed(3)},${pt.y.toFixed(3)}) crossed daisCy`,
                ).toBe(sy0);
              }
            }
            break;
          }
          case 2: {
            // 2F: North & South stele bodies, inner hairline frames, epigraph strokes stay strictly on their half-plane
            const steleFills = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.inlayFill && p.pathClosed && p.pathPoints.length === 8,
            );
            expect(steleFills.length, `${layout.label} F2 2 stele fills`).toBe(2);
            const expectedDirs = [-1, 1] as const;
            for (let i = 0; i < 2; i += 1) {
              const dir = expectedDirs[i]!;
              for (const pt of steleFills[i]!.pathPoints) {
                expect(
                  Math.sign(pt.y - cy),
                  `${layout.label} F2 stele#${i} body vertex y=${pt.y.toFixed(3)} crossed daisCy=${cy}`,
                ).toBe(dir);
              }
            }

            const innerFrames = normalRec.paints.filter(
              (p) => p.kind === 'stroke' && p.style === pal.primaryStroke && p.pathClosed && p.pathPoints.length === 4,
            );
            expect(innerFrames.length, `${layout.label} F2 2 inner stele frames`).toBe(2);
            for (let i = 0; i < 2; i += 1) {
              const pts = innerFrames[i]!.pathPoints;
              expect(pts[0]!.x).toBeLessThan(pts[1]!.x);
              expect(pts[0]!.y).toBeLessThan(pts[2]!.y);
              for (const pt of pts) {
                expect(Math.sign(pt.y - cy), `${layout.label} F2 inner frame#${i} crossed daisCy`).toBe(expectedDirs[i]!);
              }
            }

            const epigraphStrokes = normalRec.paints.filter(
              (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && !p.pathClosed && p.subpaths.length === 4,
            );
            expect(epigraphStrokes.length, `${layout.label} F2 2 epigraph chisel passes`).toBe(2);
            for (let i = 0; i < 2; i += 1) {
              for (const pt of epigraphStrokes[i]!.pathPoints) {
                expect(
                  Math.sign(pt.y - cy),
                  `${layout.label} F2 epigraph#${i} vertex y=${pt.y.toFixed(3)} crossed daisCy=${cy}`,
                ).toBe(expectedDirs[i]!);
              }
            }

            // 4 corner jade-slate pins & 4 mount brackets + 2 mineral veins stay strictly inside their quadrant
            const cornerPins = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.accentGlintFill && p.pathClosed && p.pathPoints.length === 4,
            );
            expect(cornerPins.length, `${layout.label} F2 4 corner pins`).toBe(4);
            for (let i = 0; i < cornerPins.length; i += 1) {
              const pin = cornerPins[i]!;
              const sx0 = Math.sign(pin.pathPoints[0]!.x - cx);
              const sy0 = Math.sign(pin.pathPoints[1]!.y - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              for (const pt of pin.pathPoints) {
                expect(Math.sign(pt.x - cx), `${layout.label} F2 pin#${i} crossed daisCx`).toBe(sx0);
                expect(Math.sign(pt.y - cy), `${layout.label} F2 pin#${i} crossed daisCy`).toBe(sy0);
              }
            }

            const mountsAndVeins = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.accentStroke && p.subpaths.length === 6,
            );
            expect(mountsAndVeins, `${layout.label} F2 mounts & veins`).toBeDefined();
            for (let s = 0; s < mountsAndVeins!.subpaths.length; s += 1) {
              const sp = mountsAndVeins!.subpaths[s]!;
              if (sp.kind !== 'poly') continue;
              const sx0 = Math.sign(sp.pts[0]!.x - cx);
              const sy0 = Math.sign(sp.pts[0]!.y - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              for (const pt of sp.pts) {
                expect(Math.sign(pt.x - cx), `${layout.label} F2 mount/vein#${s} crossed daisCx`).toBe(sx0);
                expect(Math.sign(pt.y - cy), `${layout.label} F2 mount/vein#${s} crossed daisCy`).toBe(sy0);
              }
            }
            break;
          }
          case 3: {
            // 3F: 8 bronze corner subpaths & 4 seal pins stay strictly inside their quadrant; rails non-inverted
            const frames = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && p.subpaths.length === 8,
            );
            expect(frames, `${layout.label} F3 corner frames`).toBeDefined();
            for (let i = 0; i < 4; i += 1) {
              const outerSp = frames!.subpaths[i * 2]!;
              const innerSp = frames!.subpaths[i * 2 + 1]!;
              if (outerSp.kind !== 'poly' || innerSp.kind !== 'poly') continue;
              const sx0 = Math.sign(outerSp.pts[1]!.x - cx);
              const sy0 = Math.sign(outerSp.pts[1]!.y - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              for (const pt of [...outerSp.pts, ...innerSp.pts]) {
                expect(Math.sign(pt.x - cx), `${layout.label} F3 corner#${i} crossed daisCx`).toBe(sx0);
                expect(Math.sign(pt.y - cy), `${layout.label} F3 corner#${i} crossed daisCy`).toBe(sy0);
              }
            }

            const sealPins = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.accentGlintFill && p.pathClosed && p.pathPoints.length === 4,
            );
            expect(sealPins.length, `${layout.label} F3 4 seal pins`).toBe(4);
            for (const pin of sealPins) {
              const sx0 = Math.sign(pin.pathPoints[0]!.x - cx);
              const sy0 = Math.sign(pin.pathPoints[0]!.y - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              for (const pt of pin.pathPoints) {
                expect(Math.sign(pt.x - cx)).toBe(sx0);
                expect(Math.sign(pt.y - cy)).toBe(sy0);
              }
            }

            const axialStroke = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.accentStroke && p.subpaths.length === 14,
            );
            expect(axialStroke, `${layout.label} F3 axial rails + calibration ticks`).toBeDefined();
            // Subpaths 0..3: E/W rails (must stay strictly on their side of cx)
            for (let i = 0; i < 4; i += 1) {
              const sp = axialStroke!.subpaths[i]!;
              if (sp.kind !== 'poly') continue;
              const sx0 = Math.sign(sp.pts[0]!.x - cx);
              expect(sx0).not.toBe(0);
              expect(Math.sign(sp.pts[1]!.x - cx)).toBe(sx0);
            }
            // Subpaths 4..7: N/S rails (must stay strictly on their side of cy)
            for (let i = 4; i < 8; i += 1) {
              const sp = axialStroke!.subpaths[i]!;
              if (sp.kind !== 'poly') continue;
              const sy0 = Math.sign(sp.pts[0]!.y - cy);
              expect(sy0).not.toBe(0);
              expect(Math.sign(sp.pts[1]!.y - cy)).toBe(sy0);
            }
            break;
          }
          case 4: {
            // 4F: North & South culverts, ribs, keystones stay strictly on their side of cy; louvers strictly outward
            const culvertFills = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.inlayFill && p.pathClosed && p.pathPoints.length === 4,
            );
            expect(culvertFills.length, `${layout.label} F4 2 culvert fills`).toBe(2);
            const ribStrokes = normalRec.paints.filter(
              (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && p.subpaths.length === 8,
            );
            expect(ribStrokes.length, `${layout.label} F4 2 sluice rib passes`).toBe(2);
            const keystones = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.accentGlintFill && p.pathClosed && p.pathPoints.length === 4,
            );
            expect(keystones.length, `${layout.label} F4 2 keystones`).toBe(2);

            const expectedDirs = [-1, 1] as const;
            for (let i = 0; i < 2; i += 1) {
              const dir = expectedDirs[i]!;
              for (const pt of culvertFills[i]!.pathPoints) {
                expect(
                  Math.sign(pt.y - cy),
                  `${layout.label} F4 culvert#${i} vertex y=${pt.y.toFixed(3)} crossed daisCy=${cy}`,
                ).toBe(dir);
              }
              for (const sp of ribStrokes[i]!.subpaths) {
                if (sp.kind !== 'poly') continue;
                const sx0 = Math.sign(sp.pts[0]!.x - cx);
                expect(sx0).not.toBe(0);
                for (const pt of sp.pts) {
                  expect(Math.sign(pt.x - cx)).toBe(sx0);
                  expect(Math.sign(pt.y - cy), `${layout.label} F4 rib#${i} crossed daisCy`).toBe(dir);
                }
              }
              for (const pt of keystones[i]!.pathPoints) {
                expect(
                  Math.sign(pt.y - cy),
                  `${layout.label} F4 keystone#${i} vertex y=${pt.y.toFixed(3)} crossed daisCy=${cy}`,
                ).toBe(dir);
              }
            }

            const louvers = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.accentStroke && p.subpaths.length === 6,
            );
            expect(louvers, `${layout.label} F4 6 drainage louvers`).toBeDefined();
            for (const sp of louvers!.subpaths) {
              if (sp.kind !== 'poly') continue;
              expect(Math.hypot(sp.pts[1]!.x - cx, sp.pts[1]!.y - cy)).toBeGreaterThan(
                Math.hypot(sp.pts[0]!.x - cx, sp.pts[0]!.y - cy),
              );
            }
            break;
          }
          case 5: {
            // 5F: 4 cardinal tuning ticks strictly outward; 8 nodal dots strictly inside bounds & quadrant
            const ticks = normalRec.paints.find(
              (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && p.subpaths.length === 4,
            );
            expect(ticks, `${layout.label} F5 4 cardinal ticks`).toBeDefined();
            for (const sp of ticks!.subpaths) {
              if (sp.kind !== 'poly') continue;
              expect(Math.hypot(sp.pts[1]!.x - cx, sp.pts[1]!.y - cy)).toBeGreaterThan(
                Math.hypot(sp.pts[0]!.x - cx, sp.pts[0]!.y - cy),
              );
            }

            const dots = normalRec.paints.filter(
              (p) => p.kind === 'fill' && p.style === pal.accentGlintFill && p.subpaths.length === 1,
            );
            expect(dots.length, `${layout.label} F5 8 nodal dots`).toBe(8);
            for (let dIdx = 0; dIdx < dots.length; dIdx += 1) {
              const sp = dots[dIdx]!.subpaths[0]!;
              expect(sp.kind).toBe('ellipse');
              if (sp.kind !== 'ellipse') continue;
              const sx0 = Math.sign(sp.cx - cx);
              const sy0 = Math.sign(sp.cy - cy);
              expect(sx0).not.toBe(0);
              expect(sy0).not.toBe(0);
              // Full circle extent [cx - r, cx + r] x [cy - r, cy + r] stays inside [0, width] x [0, height]
              expect(
                sp.cx - sp.rx,
                `${layout.label} F5 dot#${dIdx} left edge >= 0`,
              ).toBeGreaterThanOrEqual(-1e-9);
              expect(
                sp.cx + sp.rx,
                `${layout.label} F5 dot#${dIdx} right edge <= width`,
              ).toBeLessThanOrEqual(layout.width + 1e-9);
              expect(
                sp.cy - sp.ry,
                `${layout.label} F5 dot#${dIdx} top edge >= 0`,
              ).toBeGreaterThanOrEqual(-1e-9);
              expect(
                sp.cy + sp.ry,
                `${layout.label} F5 dot#${dIdx} bottom edge <= height`,
              ).toBeLessThanOrEqual(layout.height + 1e-9);
              // Full circle does not cross daisCx or daisCy
              expect(Math.abs(sp.cx - cx), `${layout.label} F5 dot#${dIdx} clears daisCx`).toBeGreaterThan(sp.rx);
              expect(Math.abs(sp.cy - cy), `${layout.label} F5 dot#${dIdx} clears daisCy`).toBeGreaterThan(sp.ry);
            }
            break;
          }
        }
      }
    }
  });

  it('[D4-1] keeps 4F radial drainage louvers strictly outward (zero radial inversion) when innerRy = outerRy * 0.95 triggers the 0.92 clamp', () => {
    const pal4 = getFloorBattleAtmospherePalette(4);
    const highInnerRatioCases: ReadonlyArray<{ readonly label: string; readonly params: BattleStageAtmosphereParams }> = [
      {
        label: 'innerRy=0.95*outerRy (outerRy=60)',
        params: makeParams(LAYOUT_1280, {
          floor: 4,
          isBoss: false,
          outerRx: 200,
          outerRy: 60,
          innerRx: 160,
          innerRy: 60 * 0.95,
        }),
      },
      {
        label: 'innerRy=56/60=0.933*outerRy',
        params: makeParams(LAYOUT_1280, {
          floor: 4,
          isBoss: false,
          outerRx: 200,
          outerRy: 60,
          innerRx: 160,
          innerRy: 56,
        }),
      },
      {
        label: 'both innerRx & innerRy = 0.95*outer (clamped to 0.92)',
        params: makeParams(LAYOUT_1280, {
          floor: 4,
          isBoss: false,
          outerRx: 330,
          outerRy: 62,
          innerRx: 330 * 0.95,
          innerRy: 62 * 0.95,
        }),
      },
      {
        label: 'innerRx=1.2*outerRx, innerRy=1.2*outerRy (clamped to 0.92)',
        params: makeParams(LAYOUT_100, {
          floor: 4,
          isBoss: false,
          innerRx: LAYOUT_100.outerRx * 1.2,
          innerRy: LAYOUT_100.outerRy * 1.2,
        }),
      },
    ];

    for (const tc of highInnerRatioCases) {
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, tc.params), tc.label).toBe(true);
      expect(rec.getSaveDepth(), tc.label).toBe(0);
      expect(rec.getNonFiniteArgs(), tc.label).toEqual([]);

      const louvers = rec.paints.find(
        (p) => p.kind === 'stroke' && p.style === pal4.accentStroke && p.subpaths.length === 6,
      );
      expect(louvers, `${tc.label} must emit 6 drainage louver bars`).toBeDefined();

      const { daisCx: cx, daisCy: cy, outerRx, outerRy } = tc.params;
      for (let i = 0; i < louvers!.subpaths.length; i += 1) {
        const sp = louvers!.subpaths[i]!;
        expect(sp.kind).toBe('poly');
        if (sp.kind !== 'poly') continue;
        expect(sp.pts.length).toBe(2);
        const p0 = sp.pts[0]!;
        const p1 = sp.pts[1]!;

        const r0 = Math.hypot(p0.x - cx, p0.y - cy);
        const r1 = Math.hypot(p1.x - cx, p1.y - cy);
        expect(
          r1,
          `${tc.label} louver#${i} must extend strictly outward (r0=${r0.toFixed(4)} < r1=${r1.toFixed(4)})`,
        ).toBeGreaterThan(r0);

        const nr0 = Math.hypot((p0.x - cx) / outerRx, (p0.y - cy) / outerRy);
        const nr1 = Math.hypot((p1.x - cx) / outerRx, (p1.y - cy) / outerRy);
        expect(
          nr1,
          `${tc.label} louver#${i} normalized ellipse radius must increase outward`,
        ).toBeGreaterThan(nr0);

        if (Math.abs(p0.x - cx) > 1e-6) {
          expect(Math.sign(p1.x - cx)).toBe(Math.sign(p0.x - cx));
          expect(Math.abs(p1.x - cx), `${tc.label} louver#${i} |dx1| > |dx0|`).toBeGreaterThan(
            Math.abs(p0.x - cx),
          );
        }
        if (Math.abs(p0.y - cy) > 1e-6) {
          expect(Math.sign(p1.y - cy)).toBe(Math.sign(p0.y - cy));
          expect(Math.abs(p1.y - cy), `${tc.label} louver#${i} |dy1| > |dy0|`).toBeGreaterThan(
            Math.abs(p0.y - cy),
          );
        }
      }
    }
  });

  it('[D4-1] keeps 4F central keystone diamond strictly inside troughHalfW and innermost sluice grate ribs across LAYOUT_100, 64x48, tiny-2x2, and desktop viewports', () => {
    const pal4 = getFloorBattleAtmospherePalette(4);
    const keystoneLayouts: readonly LayoutSpec[] = [
      LAYOUT_1280,
      LAYOUT_1024,
      LAYOUT_800,
      LAYOUT_360,
      LAYOUT_100,
      ...SMALL_DAIS_LAYOUTS,
    ];

    for (const layout of keystoneLayouts) {
      const rec = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(rec.ctx, makeParams(layout, { floor: 4, isBoss: false })),
        `${layout.label} F4`,
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      const culvertFills = rec.paints.filter(
        (p) => p.kind === 'fill' && p.style === pal4.inlayFill && p.pathClosed && p.pathPoints.length === 4,
      );
      const ribStrokes = rec.paints.filter(
        (p) => p.kind === 'stroke' && p.style === pal4.secondaryStroke && p.subpaths.length === 8,
      );
      const keystones = rec.paints.filter(
        (p) => p.kind === 'fill' && p.style === pal4.accentGlintFill && p.pathClosed && p.pathPoints.length === 4,
      );

      expect(culvertFills.length, `${layout.label} 2 culverts`).toBe(2);
      expect(ribStrokes.length, `${layout.label} 2 rib sets`).toBe(2);
      expect(keystones.length, `${layout.label} 2 keystones`).toBe(2);

      const cx = layout.daisCx;
      const troughHalfW = layout.outerRx * 0.28;

      for (let i = 0; i < 2; i += 1) {
        const culvertYs = culvertFills[i]!.pathPoints.map((pt) => pt.y);
        const tyMin = Math.min(...culvertYs);
        const tyMax = Math.max(...culvertYs);

        const ribDxs = ribStrokes[i]!.pathPoints.map((pt) => Math.abs(pt.x - cx));
        const innerMostRibDx = Math.min(...ribDxs);

        const ksPts = keystones[i]!.pathPoints;
        const keyRx = Math.max(...ksPts.map((pt) => Math.abs(pt.x - cx)));
        const ksYMin = Math.min(...ksPts.map((pt) => pt.y));
        const ksYMax = Math.max(...ksPts.map((pt) => pt.y));

        expect(keyRx, `${layout.label} keystone#${i} keyRx > 0`).toBeGreaterThan(0);
        expect(
          keyRx,
          `${layout.label} keystone#${i} keyRx=${keyRx.toFixed(4)} must stay strictly inside troughHalfW=${troughHalfW.toFixed(4)}`,
        ).toBeLessThan(troughHalfW);
        expect(
          keyRx,
          `${layout.label} keystone#${i} keyRx=${keyRx.toFixed(4)} must respect troughHalfW*0.25=${(troughHalfW * 0.25).toFixed(4)}`,
        ).toBeLessThanOrEqual(troughHalfW * 0.25 + 1e-9);
        expect(
          keyRx,
          `${layout.label} keystone#${i} keyRx=${keyRx.toFixed(4)} must clear innermost sluice rib dx=${innerMostRibDx.toFixed(4)}`,
        ).toBeLessThan(innerMostRibDx);
        expect(ksYMin, `${layout.label} keystone#${i} top stays inside culvert`).toBeGreaterThan(tyMin);
        expect(ksYMax, `${layout.label} keystone#${i} bottom stays inside culvert`).toBeLessThan(tyMax);

        // Preserve bit-identical standard desktop keystone sizing (1280x720..360x640)
        if (layout === LAYOUT_1280) {
          expect(keyRx, '1280x720 keystone keyRx stays bit-identical').toBeCloseTo(62 * 0.12 * 0.42, 6);
        } else if (layout === LAYOUT_1024 || layout === LAYOUT_800 || layout === LAYOUT_360) {
          expect(keyRx, `${layout.label} keystone keyRx stays bit-identical`).toBeCloseTo(3.0, 6);
        }
      }
    }
  });
});
