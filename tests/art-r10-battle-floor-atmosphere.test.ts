import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  disposeBattleStageAtmosphereCaches,
  drawFloorBattleDaisAtmosphere,
  getFloorBattleAtmospherePalette,
  hasBattleAtmosphereDrawPrimitives,
  type BattleStageAtmosphereParams,
} from '../src/render/battleStageAtmosphere';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';

// =============================================================================
// 1. Exact sRGB Alpha-Over & Machado (2009) P/D/T CVD Luminance Utilities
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

const SRGB_LUT_STEPS = 1024;
const SRGB_LUT_SCALE = SRGB_LUT_STEPS / 255;
const SRGB_TO_LINEAR_LUT: Float64Array = (() => {
  const lut = new Float64Array(SRGB_LUT_STEPS + 1);
  for (let i = 0; i <= SRGB_LUT_STEPS; i += 1) {
    lut[i] = srgbToLinear((i * 255) / SRGB_LUT_STEPS);
  }
  return lut;
})();

function srgbToLinearFast(channel255: number): number {
  if (channel255 <= 0) return 0;
  if (channel255 >= 255) return 1;
  const pos = channel255 * SRGB_LUT_SCALE;
  const idx = pos | 0;
  const base = SRGB_TO_LINEAR_LUT[idx]!;
  return base + (SRGB_TO_LINEAR_LUT[idx + 1]! - base) * (pos - idx);
}

const VISION_MATRIX_LIST: readonly Matrix3x3[] = ALL_VISION_MODES.map((m) => VISION_MATRICES[m]);

function parseCanvasColor(style: string): RgbaColor {
  const s = style.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return { r, g, b, a: 1 };
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }
  throw new Error(`Unsupported Canvas2D color string: ${style}`);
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

function relativeLuminanceRgb(rgb: RgbFloat, mode: VisionMode = 'normal'): number {
  const m = VISION_MATRICES[mode];
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function wcagContrastRatio(a: RgbFloat, b: RgbFloat, mode: VisionMode = 'normal'): number {
  const la = relativeLuminanceRgb(a, mode);
  const lb = relativeLuminanceRgb(b, mode);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

// =============================================================================
// 2. Full-Fidelity Canvas2D Recording Mock
// =============================================================================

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
  readonly pathCmdCount: number;
  readonly pathClosed: boolean;
  readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly pathSegments: ReadonlyArray<RecordedLineSegment>;
  readonly ellipses: ReadonlyArray<RecordedEllipse>;
  readonly subpaths: ReadonlyArray<RecordedSubpath>;
}

interface MockCanvasOptions {
  readonly omitEllipse?: boolean;
  readonly omitRadialGradient?: boolean;
  readonly nullRadialGradient?: boolean;
  readonly shouldReturnNullRadialGradient?: (callCount: number) => boolean;
  readonly throwOnRadialGradient?: boolean;
  readonly shouldThrowOnRadialGradient?: (callCount: number) => boolean;
  readonly throwOnAddColorStop?: boolean;
  readonly shouldThrowOnAddColorStop?: (gradCallCount: number, stopIndex: number) => boolean;
  readonly omitSetLineDash?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwOnGlobalAlphaGet?: boolean;
  readonly throwOnGlobalAlphaSet?: boolean;
  readonly throwOnOp?: { readonly op: 'stroke' | 'fill' | 'arc' | 'lineTo'; readonly atCall: number };
  readonly initialAlpha?: number;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly paints: RecordedPaintOp[];
  readonly gradients: RecordedGradient[];
  readonly opCounts: Record<string, number>;
  readonly getSaveDepth: () => number;
  readonly getSaveCalls: () => number;
  readonly getShadowBlurWrites: () => number;
  readonly getNonFiniteArgs: () => readonly string[];
  readonly getCurrentDash: () => readonly number[];
}

function isRecordedGradient(v: unknown): v is RecordedGradient {
  return typeof v === 'object' && v !== null && (v as Partial<RecordedGradient>).kind === 'radial';
}

function createRecordingCtx(options: MockCanvasOptions = {}): MockCanvasRecorder {
  const ops: string[] = [];
  const paints: RecordedPaintOp[] = [];
  const gradients: RecordedGradient[] = [];
  const opCounts: Record<string, number> = {};
  const nonFiniteArgs: string[] = [];

  let saveDepth = 0;
  let saveCalls = 0;
  let shadowBlur = 0;
  let shadowBlurWrites = 0;
  let globalAlpha = options.initialAlpha ?? 1;
  let fillStyle: unknown = PALETTE.bgAbyss;
  let strokeStyle: unknown = PALETTE.borderSubtle;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentDash: number[] = [];

  let pathCmdCount = 0;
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

  const maybeThrow = (op: 'stroke' | 'fill' | 'arc' | 'lineTo', count: number): void => {
    if (options.throwOnOp && options.throwOnOp.op === op && options.throwOnOp.atCall === count) {
      throw new Error(`Injected mid-draw failure at ${op}#${count}`);
    }
  };

  const raw: Record<string, unknown> = {
    get globalAlpha() {
      if (options.throwOnGlobalAlphaGet) {
        throw new Error('Injected globalAlpha getter failure');
      }
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      if (options.throwOnGlobalAlphaSet) {
        throw new Error('Injected globalAlpha setter failure');
      }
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
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurWrites += 1;
    },
    save: () => {
      bump('save');
      saveCalls += 1;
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
      pathCmdCount = 0;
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
      pathCmdCount += 1;
      pathPoints.push({ x, y });
      currentPoint = { x, y };
      const px = tx + x * sx;
      const py = ty + y * sy;
      currentPoly = { kind: 'poly', pts: [{ x: px, y: py }], closed: false };
      subpaths.push(currentPoly);
      ops.push(`moveTo(${fmt(x)},${fmt(y)})`);
    },
    lineTo: (x: number, y: number) => {
      const n = bump('lineTo');
      checkNums('lineTo', [x, y]);
      maybeThrow('lineTo', n);
      pathCmdCount += 1;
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
      if (currentPoly !== null) {
        currentPoly.closed = true;
      }
      ops.push('closePath');
    },
    arc: (x: number, y: number, r: number, start: number, end: number) => {
      const n = bump('arc');
      checkNums('arc', [x, y, r, start, end]);
      maybeThrow('arc', n);
      pathCmdCount += 1;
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
      const n = bump('stroke');
      maybeThrow('stroke', n);
      const s = typeof strokeStyle === 'string' ? strokeStyle : String(strokeStyle);
      paints.push({
        kind: 'stroke',
        style: s,
        globalAlpha,
        lineWidth,
        dash: [...currentDash],
        pathCmdCount,
        pathClosed,
        pathPoints: [...pathPoints],
        pathSegments: [...pathSegments],
        ellipses: [...pathEllipses],
        subpaths: subpaths.map((sp) =>
          sp.kind === 'poly' ? { kind: 'poly', pts: [...sp.pts], closed: sp.closed } : { ...sp },
        ),
      });
      ops.push(
        `stroke(${s},lw=${fmt(lineWidth)},a=${fmt(globalAlpha)},d=[${currentDash.join(',')}])`,
      );
    },
    fill: () => {
      const n = bump('fill');
      maybeThrow('fill', n);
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
        pathCmdCount,
        pathClosed,
        pathPoints: [...pathPoints],
        pathSegments: [...pathSegments],
        ellipses: [...pathEllipses],
        subpaths: subpaths.map((sp) =>
          sp.kind === 'poly' ? { kind: 'poly', pts: [...sp.pts], closed: sp.closed } : { ...sp },
        ),
      });
      const label = isRecordedGradient(styleSnapshot)
        ? `grad(${styleSnapshot.stops.map((st) => `${st.offset}:${st.color}`).join('|')})`
        : styleSnapshot;
      ops.push(`fill(${label},a=${fmt(globalAlpha)})`);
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
      checkNums('ellipse', [x, y, rx, ry, rot, start, end]);
      pathCmdCount += 1;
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
      ops.push(
        `ellipse(${fmt(x)},${fmt(y)},${fmt(rx)},${fmt(ry)},${fmt(rot)},${fmt(start)},${fmt(end)})`,
      );
    };
  }

  if (!options.omitSetLineDash) {
    raw.setLineDash = (segments: number[]) => {
      bump('setLineDash');
      if (options.throwOnSetLineDash) {
        throw new Error('Injected setLineDash failure');
      }
      currentDash = [...segments];
      ops.push(`setLineDash([${segments.join(',')}])`);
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
      const gradCall = bump('createRadialGradient');
      checkNums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      if (options.throwOnRadialGradient || options.shouldThrowOnRadialGradient?.(gradCall)) {
        throw new Error('Injected createRadialGradient failure');
      }
      if (options.nullRadialGradient || options.shouldReturnNullRadialGradient?.(gradCall)) {
        return null;
      }
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      let stopIndex = 0;
      const grad: RecordedGradient = {
        kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset: number, color: string) {
          bump('addColorStop');
          const currentStopIndex = stopIndex;
          stopIndex += 1;
          checkNums('addColorStop', [offset]);
          if (
            options.throwOnAddColorStop ||
            options.shouldThrowOnAddColorStop?.(gradCall, currentStopIndex)
          ) {
            throw new Error('Injected addColorStop failure');
          }
          stops.push({ offset, color });
        },
      };
      gradients.push(grad);
      ops.push(`createRadialGradient(${fmt(x0)},${fmt(y0)},${fmt(r0)},${fmt(x1)},${fmt(y1)},${fmt(r1)})`);
      return grad;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    paints,
    gradients,
    opCounts,
    getSaveDepth: () => saveDepth,
    getSaveCalls: () => saveCalls,
    getShadowBlurWrites: () => shadowBlurWrites,
    getNonFiniteArgs: () => nonFiniteArgs,
    getCurrentDash: () => [...currentDash],
  };
}

function makeParams(
  overrides: Partial<BattleStageAtmosphereParams> = {},
): BattleStageAtmosphereParams {
  return {
    floor: 1,
    width: 1280,
    height: 720,
    daisCx: 605,
    daisCy: 356,
    outerRx: 330,
    outerRy: 62,
    innerRx: 278,
    innerRy: 49,
    elapsedSec: 0,
    reducedMotion: false,
    reducedStimulus: false,
    isBoss: false,
    ...overrides,
  };
}

function extractColorSamples(paints: readonly RecordedPaintOp[]): Array<{
  readonly kind: 'fill' | 'stroke' | 'gradientStop';
  readonly color: string;
  readonly effectiveAlpha: number;
  readonly rgba: RgbaColor;
}> {
  const out: Array<{
    readonly kind: 'fill' | 'stroke' | 'gradientStop';
    readonly color: string;
    readonly effectiveAlpha: number;
    readonly rgba: RgbaColor;
  }> = [];

  for (const paint of paints) {
    if (isRecordedGradient(paint.style)) {
      for (const stop of paint.style.stops) {
        const rgba = parseCanvasColor(stop.color);
        out.push({
          kind: 'gradientStop',
          color: stop.color,
          effectiveAlpha: rgba.a * paint.globalAlpha,
          rgba,
        });
      }
    } else {
      const rgba = parseCanvasColor(paint.style);
      out.push({
        kind: paint.kind,
        color: paint.style,
        effectiveAlpha: rgba.a * paint.globalAlpha,
        rgba,
      });
    }
  }

  return out;
}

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

function distanceToSegment(
  px: number,
  py: number,
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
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
  maxDist?: number,
): number {
  const ux = (px - e.cx) / e.rx;
  const uy = (py - e.cy) / e.ry;
  if (maxDist !== undefined) {
    // Exact lower bound: Euclidean dist(p, ellipse) >= min(rx, ry) * |hypot(ux, uy) - 1|.
    const rMin = e.rx < e.ry ? e.rx : e.ry;
    const margin = maxDist / rMin;
    const minQ = margin < 1 ? 1 - margin : 0;
    const maxQ = 1 + margin;
    const q2 = ux * ux + uy * uy;
    if (q2 < minQ * minQ || q2 > maxQ * maxQ) {
      return Number.POSITIVE_INFINITY;
    }
  }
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
      const step = Math.max(-0.5, Math.min(0.5, f / fp));
      t -= step;
      if (!full) {
        if (t < e.start) t = e.start;
        else if (t > e.end) t = e.end;
      }
    }
  }
  let best = Math.hypot(px - (e.cx + e.rx * Math.cos(t)), py - (e.cy + e.ry * Math.sin(t)));
  if (!full) {
    const d0 = Math.hypot(
      px - (e.cx + e.rx * Math.cos(e.start)),
      py - (e.cy + e.ry * Math.sin(e.start)),
    );
    const d1 = Math.hypot(
      px - (e.cx + e.rx * Math.cos(e.end)),
      py - (e.cy + e.ry * Math.sin(e.end)),
    );
    if (d0 < best) best = d0;
    if (d1 < best) best = d1;
  }
  return best;
}

interface RasterLayerCompiled {
  readonly idx: number;
  readonly keyNoWash: string;
  readonly keyWithWash: string;
  readonly paint: RecordedPaintOp;
  readonly isRadialWash: boolean;
  readonly solidRgba: RgbaColor | null;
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

function compileRasterLayers(paints: readonly RecordedPaintOp[]): RasterLayerCompiled[] {
  const out: RasterLayerCompiled[] = [];
  for (let idx = 0; idx < paints.length; idx += 1) {
    const paint = paints[idx]!;
    const isRadialWash = isRecordedGradient(paint.style);
    const solidRgba = isRadialWash ? null : parseCanvasColor(paint.style as string);
    const effAlpha = solidRgba !== null ? solidRgba.a * paint.globalAlpha : 0;
    const washGrad = isRadialWash ? (paint.style as RecordedGradient) : null;
    const washStops = washGrad
      ? washGrad.stops.map((st) => ({
          offset: st.offset,
          rgba: parseCanvasColor(st.color),
        }))
      : null;
    const washR0 = washGrad?.args[2] ?? 0.08;
    const washR1 = washGrad?.args[5] ?? 1;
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
    const keyNoWash = String(idx);
    out.push({
      idx,
      keyNoWash,
      keyWithWash: `W+${keyNoWash}`,
      paint,
      isRadialWash,
      solidRgba,
      effAlpha,
      washStops,
      washR0,
      washR1,
      minX,
      maxX,
      minY,
      maxY,
      strokeHalf,
      strokeHalfSq: strokeHalf * strokeHalf,
    });
  }
  return out;
}

function hitNonWashLayerAtPixel(layer: RasterLayerCompiled, px: number, py: number): boolean {
  if (px < layer.minX || px > layer.maxX || py < layer.minY || py > layer.maxY) {
    return false;
  }
  if (layer.solidRgba === null || layer.effAlpha <= 1e-5) {
    return false;
  }
  const subpaths = layer.paint.subpaths;
  if (layer.paint.kind === 'fill') {
    for (let s = 0; s < subpaths.length; s += 1) {
      const sp = subpaths[s]!;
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
  for (let s = 0; s < subpaths.length; s += 1) {
    const sp = subpaths[s]!;
    if (sp.kind === 'poly') {
      const pts = sp.pts;
      const n = pts.length;
      const limit = sp.closed ? n : n - 1;
      for (let i = 0; i < limit; i += 1) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        const segMinX = (a.x < b.x ? a.x : b.x) - sh;
        const segMaxX = (a.x > b.x ? a.x : b.x) + sh;
        if (px < segMinX || px > segMaxX) continue;
        const segMinY = (a.y < b.y ? a.y : b.y) - sh;
        const segMaxY = (a.y > b.y ? a.y : b.y) + sh;
        if (py < segMinY || py > segMaxY) continue;
        if (distanceToSegmentSq(px, py, a, b) <= shSq) {
          return true;
        }
      }
    } else if (distanceToEllipticalArc(px, py, sp, sh) <= sh) {
      return true;
    }
  }
  return false;
}

function evaluateLayerAtPixel(layer: RasterLayerCompiled, px: number, py: number): RgbaColor | null {
  if (px < layer.minX || px > layer.maxX || py < layer.minY || py > layer.maxY) {
    return null;
  }
  if (layer.isRadialWash && layer.washStops !== null) {
    const sp = layer.paint.subpaths[0];
    if (sp === undefined || sp.kind !== 'ellipse') return null;
    const r = Math.hypot((px - sp.cx) / sp.rx, (py - sp.cy) / sp.ry);
    if (r >= 1) return null;
    const s0 = layer.washStops[0]!;
    const s1 = layer.washStops[1]!;
    const s2 = layer.washStops[2]!;
    const r0 = layer.washR0;
    const r1 = layer.washR1;
    const u = r <= r0 ? 0 : Math.min(1, (r - r0) / (r1 - r0));
    let base: RgbaColor;
    if (u <= s0.offset) {
      base = s0.rgba;
    } else if (u <= s1.offset) {
      const t = (u - s0.offset) / (s1.offset - s0.offset);
      base = {
        r: s0.rgba.r + (s1.rgba.r - s0.rgba.r) * t,
        g: s0.rgba.g + (s1.rgba.g - s0.rgba.g) * t,
        b: s0.rgba.b + (s1.rgba.b - s0.rgba.b) * t,
        a: s0.rgba.a + (s1.rgba.a - s0.rgba.a) * t,
      };
    } else {
      const t = (u - s1.offset) / (s2.offset - s1.offset);
      base = {
        r: s1.rgba.r + (s2.rgba.r - s1.rgba.r) * t,
        g: s1.rgba.g + (s2.rgba.g - s1.rgba.g) * t,
        b: s1.rgba.b + (s2.rgba.b - s1.rgba.b) * t,
        a: s1.rgba.a + (s2.rgba.a - s1.rgba.a) * t,
      };
    }
    return { r: base.r, g: base.g, b: base.b, a: base.a * layer.paint.globalAlpha };
  }
  if (!hitNonWashLayerAtPixel(layer, px, py)) {
    return null;
  }
  const solid = layer.solidRgba!;
  return { r: solid.r, g: solid.g, b: solid.b, a: layer.effAlpha };
}

function findMultiLayerLuminanceViolations(
  paints: readonly RecordedPaintOp[],
  substrates: ReadonlyArray<{ readonly name: string; readonly rgb: RgbFloat }>,
  ceiling = 0.045,
): string[] {
  const compiled = compileRasterLayers(paints);
  const nonWash = compiled.filter((l) => !l.isRadialWash);
  const washLayer = compiled.find((l) => l.isRadialWash) ?? null;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const l of nonWash) {
    if (l.minX < minX) minX = l.minX;
    if (l.maxX > maxX) maxX = l.maxX;
    if (l.minY < minY) minY = l.minY;
    if (l.maxY > maxY) maxY = l.maxY;
  }
  const xStart = Math.floor(minX);
  const xEnd = Math.ceil(maxX);
  const yStart = Math.floor(minY);
  const yEnd = Math.ceil(maxY);

  // Track the highest worst-substrate/CVD wash luminance per (substrate, visionMode)
  // for every unique overlapping non-wash layer combination (so brighter mid-stops are never skipped).
  interface BestWashSlot {
    washLum: number;
    washColor: RgbaColor;
    x: number;
    y: number;
  }
  interface ComboEntry {
    readonly layers: RasterLayerCompiled[];
    readonly hasWash: boolean;
    readonly x: number;
    readonly y: number;
    readonly bestPerSubMode: Array<BestWashSlot | null> | null;
  }
  const modeCount = VISION_MATRIX_LIST.length;
  const slotCount = substrates.length * modeCount;
  const comboBestWash = new Map<string, ComboEntry>();
  const rowLayers: RasterLayerCompiled[] = [];
  const multiHitsScratch: RasterLayerCompiled[] = [];

  for (let y = yStart; y <= yEnd; y += 1) {
    rowLayers.length = 0;
    let rowMinX = xEnd + 1;
    let rowMaxX = xStart - 1;
    for (let i = 0; i < nonWash.length; i += 1) {
      const l = nonWash[i]!;
      if (y >= l.minY && y <= l.maxY) {
        rowLayers.push(l);
        if (l.minX < rowMinX) rowMinX = l.minX;
        if (l.maxX > rowMaxX) rowMaxX = l.maxX;
      }
    }
    const rowLen = rowLayers.length;
    if (rowLen === 0) continue;
    const rxStart = Math.max(xStart, Math.floor(rowMinX));
    const rxEnd = Math.min(xEnd, Math.ceil(rowMaxX));

    for (let x = rxStart; x <= rxEnd; x += 1) {
      let hitCount = 0;
      let firstHit: RasterLayerCompiled | null = null;
      for (let i = 0; i < rowLen; i += 1) {
        const l = rowLayers[i]!;
        if (hitNonWashLayerAtPixel(l, x, y)) {
          hitCount += 1;
          if (hitCount === 1) {
            firstHit = l;
          } else {
            if (hitCount === 2) {
              multiHitsScratch.length = 0;
              multiHitsScratch.push(firstHit!, l);
            } else {
              multiHitsScratch.push(l);
            }
          }
        }
      }
      if (hitCount === 0) continue;
      const washColor = washLayer !== null ? evaluateLayerAtPixel(washLayer, x, y) : null;
      let key: string;
      if (hitCount === 1) {
        key = washColor !== null ? firstHit!.keyWithWash : firstHit!.keyNoWash;
      } else {
        key = washColor !== null ? 'W+' : '';
        for (let k = 0; k < multiHitsScratch.length; k += 1) {
          if (k > 0) key += '+';
          key += multiHitsScratch[k]!.keyNoWash;
        }
      }
      let entry = comboBestWash.get(key);
      if (washColor === null) {
        if (entry === undefined) {
          comboBestWash.set(key, {
            layers: hitCount === 1 ? [firstHit!] : multiHitsScratch.slice(),
            hasWash: false,
            x,
            y,
            bestPerSubMode: null,
          });
        }
        continue;
      }
      if (entry === undefined) {
        entry = {
          layers: hitCount === 1 ? [firstHit!] : multiHitsScratch.slice(),
          hasWash: true,
          x,
          y,
          bestPerSubMode: new Array<BestWashSlot | null>(slotCount).fill(null),
        };
        comboBestWash.set(key, entry);
      }
      const slots = entry.bestPerSubMode!;
      const wa = washColor.a;
      const invWa = 1 - wa;
      const wr = washColor.r * wa;
      const wg = washColor.g * wa;
      const wb = washColor.b * wa;
      for (let si = 0; si < substrates.length; si += 1) {
        const subRgb = substrates[si]!.rgb;
        const lr = srgbToLinearFast(wr + subRgb.r * invWa);
        const lg = srgbToLinearFast(wg + subRgb.g * invWa);
        const lb = srgbToLinearFast(wb + subRgb.b * invWa);
        const baseIdx = si * modeCount;
        for (let mi = 0; mi < modeCount; mi += 1) {
          const m = VISION_MATRIX_LIST[mi]!;
          let nr = m[0][0] * lr + m[0][1] * lg + m[0][2] * lb;
          let ng = m[1][0] * lr + m[1][1] * lg + m[1][2] * lb;
          let nb = m[2][0] * lr + m[2][1] * lg + m[2][2] * lb;
          if (nr < 0) nr = 0;
          else if (nr > 1) nr = 1;
          if (ng < 0) ng = 0;
          else if (ng > 1) ng = 1;
          if (nb < 0) nb = 0;
          else if (nb > 1) nb = 1;
          const lum = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
          const slotIdx = baseIdx + mi;
          const prevSlot = slots[slotIdx];
          if (prevSlot === null || prevSlot === undefined || lum > prevSlot.washLum) {
            slots[slotIdx] = { washLum: lum, washColor, x, y };
          }
        }
      }
    }
  }

  const violations: string[] = [];
  for (const entry of comboBestWash.values()) {
    for (let si = 0; si < substrates.length; si += 1) {
      const sub = substrates[si]!;
      for (let mi = 0; mi < ALL_VISION_MODES.length; mi += 1) {
        const mode = ALL_VISION_MODES[mi]!;
        let compRgb = sub.rgb;
        let sampleX = entry.x;
        let sampleY = entry.y;
        if (entry.hasWash) {
          const slot = entry.bestPerSubMode![si * ALL_VISION_MODES.length + mi];
          if (slot === null || slot === undefined) continue;
          compRgb = compositeOver(slot.washColor, compRgb, slot.washColor.a);
          sampleX = slot.x;
          sampleY = slot.y;
        }
        for (const l of entry.layers) {
          const c = l.solidRgba!;
          compRgb = compositeOver(c, compRgb, c.a * l.paint.globalAlpha);
        }
        const lum = relativeLuminanceRgb(compRgb, mode);
        if (lum > ceiling) {
          const stackDesc = [
            ...(entry.hasWash ? ['wash'] : []),
            ...entry.layers.map(
              (l) => `#${l.idx}:${l.paint.kind}(${String(l.paint.style)})`,
            ),
          ].join(' + ');
          violations.push(
            `L=${lum.toFixed(4)} @(${sampleX},${sampleY}) [${sub.name}/${mode}] ${stackDesc}`,
          );
          break;
        }
      }
    }
  }
  return violations;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// 3. Floor Palette Contract & Normalization
// =============================================================================

describe('Art R10 #1: FloorBattleAtmospherePalette API & floor normalization', () => {
  it('returns frozen, distinct, floor-backed palettes for all 5 floors with zero pure black/white', () => {
    const signatures = new Set<string>();

    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      const spec = FLOOR_THEMES[floor];
      expect(Object.isFrozen(pal)).toBe(true);
      expect(pal.floor).toBe(floor);
      expect(pal.themeId).toBe(spec.id);
      expect(pal.motif).toBe(spec.motif);
      // Same precomputed reference on repeated queries (zero allocations)
      expect(getFloorBattleAtmospherePalette(floor)).toBe(pal);

      const colorFields = [
        pal.ambientInnerFill,
        pal.ambientMidFill,
        pal.ambientEdgeClear,
        pal.ambientFallbackFill,
        pal.primaryStroke,
        pal.secondaryStroke,
        pal.inlayFill,
        pal.accentStroke,
        pal.ambientRimStroke,
        pal.accentGlintFill,
        pal.bossOuterRim,
        pal.bossInnerAccent,
        pal.bossFinialFill,
      ];

      for (const c of colorFields) {
        const parsed = parseCanvasColor(c);
        const isPureBlack = parsed.r === 0 && parsed.g === 0 && parsed.b === 0;
        const isPureWhite = parsed.r === 255 && parsed.g === 255 && parsed.b === 255;
        expect(isPureBlack).toBe(false);
        expect(isPureWhite).toBe(false);
      }

      signatures.add(colorFields.join('|'));
    }

    expect(signatures.size).toBe(5);
  });

  it('safely clamps and normalizes invalid, non-finite, and out-of-range floor numbers into 1..5', () => {
    const f1 = getFloorBattleAtmospherePalette(1);
    const f2 = getFloorBattleAtmospherePalette(2);
    const f5 = getFloorBattleAtmospherePalette(5);

    expect(getFloorBattleAtmospherePalette(0)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(-7)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(Number.NaN)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(Number.POSITIVE_INFINITY)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(Number.NEGATIVE_INFINITY)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(undefined as unknown as number)).toBe(f1);
    expect(getFloorBattleAtmospherePalette(2.9)).toBe(f2);
    expect(getFloorBattleAtmospherePalette(6)).toBe(f5);
    expect(getFloorBattleAtmospherePalette(999)).toBe(f5);
  });
});

// =============================================================================
// 4. Five-Floor Architectural Identity, Grayscale Geometry & Boss Elevation
// =============================================================================

describe('Art R10 #2: Five-floor distinct geometry, colors, boss elevation & fallback', () => {
  it('renders 5 unmistakable floor signatures with distinct colors AND distinct grayscale geometry op profiles', () => {
    const colorSignatures = new Set<string>();
    const geometrySignatures = new Set<string>();

    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      const ok = drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor, elapsedSec: 1.2 }));

      expect(ok).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.getShadowBlurWrites()).toBe(0);
      expect(rec.paints.length).toBeGreaterThanOrEqual(4);

      const colors = extractColorSamples(rec.paints)
        .map((s) => s.color)
        .sort()
        .join(';');
      colorSignatures.add(colors);

      // Geometry-only profile (stripping color values to prove grayscale structural distinctness)
      const geomProfile = [
        `moveTo:${rec.opCounts.moveTo ?? 0}`,
        `lineTo:${rec.opCounts.lineTo ?? 0}`,
        `closePath:${rec.opCounts.closePath ?? 0}`,
        `arc:${rec.opCounts.arc ?? 0}`,
        `ellipse:${rec.opCounts.ellipse ?? 0}`,
        `fill:${rec.opCounts.fill ?? 0}`,
        `stroke:${rec.opCounts.stroke ?? 0}`,
        `dashed:${rec.paints.filter((p) => p.dash.length > 0).length}`,
      ].join('|');
      geometrySignatures.add(geomProfile);
    }

    expect(colorSignatures.size).toBe(5);
    expect(geometrySignatures.size).toBe(5);
  });

  it('adds distinct ceremonial boss elevation geometry on every floor when isBoss is true', () => {
    for (const floor of ALL_FLOORS) {
      const normalRec = createRecordingCtx();
      const bossRec = createRecordingCtx();

      expect(drawFloorBattleDaisAtmosphere(normalRec.ctx, makeParams({ floor, isBoss: false }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(bossRec.ctx, makeParams({ floor, isBoss: true }))).toBe(true);

      expect(bossRec.getSaveDepth()).toBe(0);
      expect(bossRec.getNonFiniteArgs()).toEqual([]);
      expect(bossRec.paints.length).toBeGreaterThan(normalRec.paints.length);
      expect(bossRec.ops.length).toBeGreaterThan(normalRec.ops.length);
      // Boss adds 2 ceremonial rings (ellipse), 4 double-chevron corner brackets (stroke), and 4 finial diamonds (fill)
      expect((bossRec.opCounts.fill ?? 0) - (normalRec.opCounts.fill ?? 0)).toBe(4);
      expect((bossRec.opCounts.stroke ?? 0) - (normalRec.opCounts.stroke ?? 0)).toBe(3);
    }
  });

  it('supports compact 1024x640 layouts and contexts lacking ctx.ellipse via scale+arc fallback', () => {
    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx({ omitEllipse: true });
      const ok = drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({
          floor,
          width: 1024,
          height: 640,
          daisCx: 492,
          daisCy: 318,
          outerRx: 264,
          outerRy: 54,
          innerRx: 222,
          innerRy: 42,
          isBoss: true,
        }),
      );
      expect(ok).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.opCounts.ellipse ?? 0).toBe(0);
      expect(rec.opCounts.arc ?? 0).toBeGreaterThan(0);
    }
  });

  it('preserves caller globalAlpha (< 1) and binds each floor to its authentic FLOOR_THEMES hue tokens', () => {
    const expectedFloorAccentHex: Readonly<Record<FloorNumber, string>> = {
      1: PALETTE.amberPrimary,
      2: FLOOR_THEMES[2].palette.accentMid,
      3: FLOOR_THEMES[3].palette.accentMid,
      4: FLOOR_THEMES[4].palette.accentMid,
      5: FLOOR_THEMES[5].palette.wallTrimStrong,
    };

    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx({ initialAlpha: 0.5 });
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, elapsedSec: 1.366, isBoss: true }),
        ),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);

      for (const paint of rec.paints) {
        expect(paint.globalAlpha).toBeLessThanOrEqual(0.5 + 1e-9);
      }

      const targetRgb = rgbFromHex(expectedFloorAccentHex[floor]);
      const samples = extractColorSamples(rec.paints);
      const matchedFloorHue = samples.some(
        (s) =>
          Math.round(s.rgba.r) === targetRgb.r &&
          Math.round(s.rgba.g) === targetRgb.g &&
          Math.round(s.rgba.b) === targetRgb.b,
      );
      expect(matchedFloorHue, `Floor ${floor} must emit its theme accent hue`).toBe(true);
    }
  });

  it('keeps Floor 2 inner stele tablet frame uninverted (top < bottom, left < right) at extreme aspect ratios', () => {
    const aspectCases = [
      { outerRx: 2000, outerRy: 20, innerRx: 1700, innerRy: 15 },
      { outerRx: 20, outerRy: 2000, innerRx: 15, innerRy: 1700 },
    ] as const;

    for (const dims of aspectCases) {
      const rec = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({
            floor: 2,
            ...dims,
            isBoss: false,
          }),
        ),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      // Floor 2 emits 2 closed 4-point inner stele hairline frames (north and south)
      const innerSteleFrames = rec.paints.filter(
        (p) => p.kind === 'stroke' && p.pathClosed && p.pathPoints.length === 4,
      );
      expect(innerSteleFrames.length).toBe(2);
      for (const frame of innerSteleFrames) {
        const p0 = frame.pathPoints[0]!;
        const p1 = frame.pathPoints[1]!;
        const p2 = frame.pathPoints[2]!;
        // Top-left (p0) to top-right (p1) to bottom-right (p2)
        expect(p0.x).toBeLessThan(p1.x);
        expect(p0.y).toBeLessThan(p2.y);
      }
    }
  });
});

// =============================================================================
// 5. Strict sRGB Alpha-Over Composited Luminance Restraint (Normal + Machado CVD)
// =============================================================================

describe('Art R10 #3: Strict composited background luminance ceiling (L <= 0.045)', () => {
  const BASE_SUBSTRATES: ReadonlyArray<{ readonly name: string; readonly hex: string }> = [
    { name: 'PALETTE.bgAbyss', hex: PALETTE.bgAbyss },
    { name: 'PALETTE.bgIndigo', hex: PALETTE.bgIndigo },
    { name: 'specAbyss(#0A0A14)', hex: '#0A0A14' },
    { name: 'specIndigo(#121226)', hex: '#121226' },
  ];

  it('keeps every single fill, gradient stop, stroke, and 2-layer stack strictly <= 0.045 across all 5 floors x normal/boss x animated/calm x Normal+P/D/T CVD', () => {
    const timestamps = [0, 1.366, 2.732, 4.098, 7.3];

    for (const floor of ALL_FLOORS) {
      const floorBaseHex = FLOOR_THEMES[floor].palette.floorBase;
      const substrates = [
        ...BASE_SUBSTRATES,
        { name: `floor${floor}.floorBase`, hex: floorBaseHex },
      ];

      for (const isBoss of [false, true]) {
        const modeConfigs = [
          { label: 'calm-rm', reducedMotion: true, reducedStimulus: false, times: [0] },
          { label: 'calm-rs', reducedMotion: false, reducedStimulus: true, times: [0] },
          { label: 'animated', reducedMotion: false, reducedStimulus: false, times: timestamps },
        ];

        for (const cfg of modeConfigs) {
          for (const elapsedSec of cfg.times) {
            const rec = createRecordingCtx();
            const ok = drawFloorBattleDaisAtmosphere(
              rec.ctx,
              makeParams({
                floor,
                isBoss,
                elapsedSec,
                reducedMotion: cfg.reducedMotion,
                reducedStimulus: cfg.reducedStimulus,
              }),
            );
            expect(ok).toBe(true);

            const samples = extractColorSamples(rec.paints);
            expect(samples.length).toBeGreaterThan(0);

            const washStops = samples.filter((s) => s.kind === 'gradientStop');

            for (const sub of substrates) {
              const bgRgb = rgbFromHex(sub.hex);

              for (const mode of ALL_VISION_MODES) {
                // Track worst ambient wash RGB over this substrate so we also verify 2-layer stacking
                let worstWashRgb = bgRgb;
                let worstWashLum = relativeLuminanceRgb(bgRgb, mode);

                for (const stop of washStops) {
                  const blended = compositeOver(stop.rgba, bgRgb, stop.effectiveAlpha);
                  const lum = relativeLuminanceRgb(blended, mode);
                  expect(
                    lum,
                    `F${floor} boss=${isBoss} ${cfg.label} t=${elapsedSec} ${sub.name} ${mode} stop=${stop.color}`,
                  ).toBeLessThanOrEqual(0.045);
                  if (lum > worstWashLum) {
                    worstWashLum = lum;
                    worstWashRgb = blended;
                  }
                }

                // Check every fill & stroke both directly over base AND stacked over worst ambient wash
                for (const s of samples) {
                  if (s.kind === 'gradientStop') continue;
                  const direct = compositeOver(s.rgba, bgRgb, s.effectiveAlpha);
                  const directLum = relativeLuminanceRgb(direct, mode);
                  expect(
                    directLum,
                    `Direct F${floor} boss=${isBoss} ${cfg.label} t=${elapsedSec} ${sub.name} ${mode} ${s.kind}=${s.color}`,
                  ).toBeLessThanOrEqual(0.045);

                  const stacked = compositeOver(s.rgba, worstWashRgb, s.effectiveAlpha);
                  const stackedLum = relativeLuminanceRgb(stacked, mode);
                  expect(
                    stackedLum,
                    `Stacked F${floor} boss=${isBoss} ${cfg.label} t=${elapsedSec} ${sub.name} ${mode} ${s.kind}=${s.color}`,
                  ).toBeLessThanOrEqual(0.045);
                }
              }
            }
          }
        }
      }
    }
  });

  it('preserves WCAG AA foreground readability (>= 4.5:1 text / >= 3.0:1 UI accents) over worst-case composited atmosphere', () => {
    const bgRgb = rgbFromHex(PALETTE.bgIndigo);
    const textPrimaryRgb = rgbFromHex(PALETTE.textPrimary);
    const allyTealRgb = rgbFromHex(PALETTE.allyTeal);
    const foeOchreRgb = rgbFromHex(PALETTE.foeOchre);
    const amberPrimaryRgb = rgbFromHex(PALETTE.amberPrimary);

    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor, isBoss: true, reducedMotion: true }),
      );
      const samples = extractColorSamples(rec.paints);

      for (const s of samples) {
        const comp = compositeOver(s.rgba, bgRgb, s.effectiveAlpha);
        for (const mode of ALL_VISION_MODES) {
          expect(wcagContrastRatio(textPrimaryRgb, comp, mode)).toBeGreaterThanOrEqual(7.0);
          expect(wcagContrastRatio(allyTealRgb, comp, mode)).toBeGreaterThanOrEqual(4.5);
          expect(wcagContrastRatio(amberPrimaryRgb, comp, mode)).toBeGreaterThanOrEqual(4.5);
          expect(wcagContrastRatio(foeOchreRgb, comp, mode)).toBeGreaterThanOrEqual(3.5);
        }
      }
    }
  });

  it('keeps ambientFallbackFill and bossOuterRim + bossFinialFill stacked strictly <= 0.045 across all 5 floors & vision modes', () => {
    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      const fallbackRgba = parseCanvasColor(pal.ambientFallbackFill);
      const bossRimRgba = parseCanvasColor(pal.bossOuterRim);
      const bossFinialRgba = parseCanvasColor(pal.bossFinialFill);

      // Verify runtime emission of ambientFallbackFill when radial gradient is absent
      const fallbackRec = createRecordingCtx({ omitRadialGradient: true });
      expect(
        drawFloorBattleDaisAtmosphere(
          fallbackRec.ctx,
          makeParams({ floor, isBoss: true, reducedMotion: true }),
        ),
      ).toBe(true);
      expect(fallbackRec.paints[0]?.style).toBe(pal.ambientFallbackFill);

      const substrates = [
        ...BASE_SUBSTRATES,
        { name: `floor${floor}.floorBase`, hex: FLOOR_THEMES[floor].palette.floorBase },
      ];

      for (const sub of substrates) {
        const bgRgb = rgbFromHex(sub.hex);
        const overFallback = compositeOver(fallbackRgba, bgRgb, fallbackRgba.a);
        const rimOverBase = compositeOver(bossRimRgba, bgRgb, bossRimRgba.a);
        const finialOverRim = compositeOver(bossFinialRgba, rimOverBase, bossFinialRgba.a);
        const rimOverFallback = compositeOver(bossRimRgba, overFallback, bossRimRgba.a);
        const finialOverRimFallback = compositeOver(
          bossFinialRgba,
          rimOverFallback,
          bossFinialRgba.a,
        );

        for (const mode of ALL_VISION_MODES) {
          expect(
            relativeLuminanceRgb(overFallback, mode),
            `F${floor} ${sub.name} ${mode} ambientFallbackFill`,
          ).toBeLessThanOrEqual(0.045);
          expect(
            relativeLuminanceRgb(finialOverRim, mode),
            `F${floor} ${sub.name} ${mode} bossOuterRim+bossFinialFill`,
          ).toBeLessThanOrEqual(0.045);
          expect(
            relativeLuminanceRgb(finialOverRimFallback, mode),
            `F${floor} ${sub.name} ${mode} fallback+bossOuterRim+bossFinialFill`,
          ).toBeLessThanOrEqual(0.045);
        }
      }
    }
  });

  it('[Audit-1aa2dcae][F1/F2] keeps every real multi-layer rasterized pixel composite strictly <= 0.045 across all 5 floors x Normal/Boss x 1280x720/1024x640 x calm/animated x Normal+Machado P/D/T CVD', () => {
    const layoutSpecs: ReadonlyArray<{
      readonly label: string;
      readonly overrides: Partial<BattleStageAtmosphereParams>;
    }> = [
      {
        label: '1280x720',
        overrides: {
          width: 1280,
          height: 720,
          daisCx: 605,
          daisCy: 356,
          outerRx: 330,
          outerRy: 62,
          innerRx: 278,
          innerRy: 49,
        },
      },
      {
        label: '1024x640',
        overrides: {
          width: 1024,
          height: 640,
          daisCx: 492,
          daisCy: 318,
          outerRx: 264,
          outerRy: 54,
          innerRx: 222,
          innerRy: 42,
        },
      },
    ];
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

      for (const isBoss of [false, true]) {
        for (const layout of layoutSpecs) {
          for (const anim of animStates) {
            for (const omitRadialGradient of [false, true]) {
              const rec = createRecordingCtx({ omitRadialGradient });
              expect(
                drawFloorBattleDaisAtmosphere(
                  rec.ctx,
                  makeParams({
                    ...layout.overrides,
                    floor,
                    isBoss,
                    reducedMotion: anim.reducedMotion,
                    elapsedSec: anim.elapsedSec,
                  }),
                ),
              ).toBe(true);
              const violations = findMultiLayerLuminanceViolations(rec.paints, substrates, 0.045);
              expect(
                violations,
                `F${floor} boss=${isBoss} ${layout.label} ${anim.label} fallback=${omitRadialGradient} multi-layer luminance > 0.045`,
              ).toEqual([]);
            }
          }
        }
      }
    }
  });
});

// =============================================================================
// 6. Accessibility Calm Modes & Deterministic Repeatability
// =============================================================================

describe('Art R10 #4: reducedMotion & reducedStimulus time-invariance and determinism', () => {
  it('produces byte-identical draw ops for elapsedSec=0 vs elapsedSec=7.3 under reducedMotion or reducedStimulus', () => {
    for (const floor of ALL_FLOORS) {
      for (const isBoss of [false, true]) {
        // reducedMotion: true
        const rm0 = createRecordingCtx();
        const rm7 = createRecordingCtx();
        drawFloorBattleDaisAtmosphere(
          rm0.ctx,
          makeParams({ floor, isBoss, elapsedSec: 0, reducedMotion: true, reducedStimulus: false }),
        );
        drawFloorBattleDaisAtmosphere(
          rm7.ctx,
          makeParams({ floor, isBoss, elapsedSec: 7.3, reducedMotion: true, reducedStimulus: false }),
        );
        expect(rm7.ops).toEqual(rm0.ops);

        // reducedStimulus: true
        const rs0 = createRecordingCtx();
        const rs7 = createRecordingCtx();
        drawFloorBattleDaisAtmosphere(
          rs0.ctx,
          makeParams({ floor, isBoss, elapsedSec: 0, reducedMotion: false, reducedStimulus: true }),
        );
        drawFloorBattleDaisAtmosphere(
          rs7.ctx,
          makeParams({ floor, isBoss, elapsedSec: 7.3, reducedMotion: false, reducedStimulus: true }),
        );
        expect(rs7.ops).toEqual(rs0.ops);
      }
    }
  });

  it('subtly breathes when both reducedMotion and reducedStimulus are false, and repeats deterministically', () => {
    for (const floor of ALL_FLOORS) {
      const peakA = createRecordingCtx();
      const peakB = createRecordingCtx();
      const trough = createRecordingCtx();

      drawFloorBattleDaisAtmosphere(peakA.ctx, makeParams({ floor, elapsedSec: 1.366 }));
      drawFloorBattleDaisAtmosphere(peakB.ctx, makeParams({ floor, elapsedSec: 1.366 }));
      drawFloorBattleDaisAtmosphere(trough.ctx, makeParams({ floor, elapsedSec: 4.098 }));

      // Deterministic repeatability
      expect(peakB.ops).toEqual(peakA.ops);
      // Animated breathing creates measurable difference between peak and trough
      expect(trough.ops).not.toEqual(peakA.ops);
    }
  });
});

// =============================================================================
// 7. Day-0 Hardening: Primitive Matrix, Parameter Validation & Fault Isolation
// =============================================================================

describe('Art R10 #5: Entry guards, parameter validation & mid-draw throw safety', () => {
  const REQUIRED_PRIMITIVES = [
    'save',
    'restore',
    'translate',
    'scale',
    'beginPath',
    'moveTo',
    'lineTo',
    'closePath',
    'arc',
    'stroke',
    'fill',
  ] as const;

  it('rejects null, undefined, {}, primitives, and every single missing primitive in the 11-op matrix with false and 0 save() calls', () => {
    const degenerateInputs: unknown[] = [null, undefined, {}, 42, 'ctx', []];
    for (const badCtx of degenerateInputs) {
      expect(hasBattleAtmosphereDrawPrimitives(badCtx)).toBe(false);
      expect(
        drawFloorBattleDaisAtmosphere(badCtx as CanvasRenderingContext2D, makeParams()),
      ).toBe(false);
    }

    for (const missingKey of REQUIRED_PRIMITIVES) {
      let saveCalls = 0;
      const stub: Record<string, unknown> = {
        save: () => {
          saveCalls += 1;
        },
        restore: () => {},
        translate: () => {},
        scale: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        arc: () => {},
        stroke: () => {},
        fill: () => {},
      };
      delete stub[missingKey];

      expect(hasBattleAtmosphereDrawPrimitives(stub)).toBe(false);
      expect(
        drawFloorBattleDaisAtmosphere(stub as unknown as CanvasRenderingContext2D, makeParams()),
      ).toBe(false);
      expect(saveCalls).toBe(0);
    }
  });

  it('rejects invalid/non-finite/zero/negative dimensions and radii with 0 save() calls', () => {
    const badParamCases: Array<Partial<BattleStageAtmosphereParams>> = [
      { width: 0 },
      { width: -1280 },
      { width: Number.NaN },
      { width: Number.POSITIVE_INFINITY },
      { height: 0 },
      { height: -720 },
      { height: Number.NaN },
      { daisCx: Number.NaN },
      { daisCx: Number.POSITIVE_INFINITY },
      { daisCy: Number.NEGATIVE_INFINITY },
      { outerRx: 0 },
      { outerRx: -100 },
      { outerRx: Number.NaN },
      { outerRx: Number.MAX_VALUE },
      { outerRy: 0 },
      { outerRy: -30 },
      { outerRy: Number.POSITIVE_INFINITY },
      { innerRx: 0 },
      { innerRx: -50 },
      { innerRx: Number.NaN },
      { innerRy: 0 },
      { innerRy: -10 },
      { innerRy: Number.NEGATIVE_INFINITY },
    ];

    for (const override of badParamCases) {
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams(override))).toBe(false);
      expect(rec.getSaveCalls()).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }

    const nullRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        nullRec.ctx,
        null as unknown as BattleStageAtmosphereParams,
      ),
    ).toBe(false);
    expect(nullRec.getSaveCalls()).toBe(0);
  });

  it('sanitizes non-finite and extreme elapsedSec safely and handles inverted inner radii', () => {
    const baseline = createRecordingCtx();
    expect(drawFloorBattleDaisAtmosphere(baseline.ctx, makeParams({ floor: 4, elapsedSec: 0 }))).toBe(true);

    for (const badElapsed of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const rec = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 4, elapsedSec: badElapsed })),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.ops).toEqual(baseline.ops);
    }

    // Extreme finite elapsedSec must not overflow sine phase into NaN
    const hugeTimeRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        hugeTimeRec.ctx,
        makeParams({ floor: 4, elapsedSec: Number.MAX_VALUE }),
      ),
    ).toBe(true);
    expect(hugeTimeRec.getSaveDepth()).toBe(0);
    expect(hugeTimeRec.getNonFiniteArgs()).toEqual([]);

    // Inverted innerRx/innerRy >= outerRx/outerRy safely clamps without NaN
    const invRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        invRec.ctx,
        makeParams({ floor: 1, outerRx: 200, outerRy: 50, innerRx: 260, innerRy: 80 }),
      ),
    ).toBe(true);
    expect(invRec.getSaveDepth()).toBe(0);
    expect(invRec.getNonFiniteArgs()).toEqual([]);
  });

  it('prevents IEEE-754 float64 overflow for near-max valid radii (1e308 / 9e307) across all 5 floors with and without ellipse', () => {
    for (const omitEllipse of [false, true]) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx({ omitEllipse });
        const ok = drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({
            floor,
            daisCx: 0,
            daisCy: 0,
            outerRx: 1e308,
            outerRy: 1e308,
            innerRx: 9e307,
            innerRy: 9e307,
            isBoss: true,
          }),
        );
        expect(ok, `F${floor} omitEllipse=${omitEllipse}`).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs(), `F${floor} omitEllipse=${omitEllipse}`).toEqual([]);
      }
    }

    // Extreme cross-axis aspect ratio near MAX_VALUE must not overflow keystone X on Floor 4
    const crossAxisRec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        crossAxisRec.ctx,
        makeParams({
          floor: 4,
          daisCx: 1.79e308,
          daisCy: 0,
          outerRx: 10,
          outerRy: 1e308,
          innerRx: 8,
          innerRy: 9e307,
          isBoss: true,
        }),
      ),
    ).toBe(true);
    expect(crossAxisRec.getSaveDepth()).toBe(0);
    expect(crossAxisRec.getNonFiniteArgs()).toEqual([]);
  });

  it('degrades gracefully when globalAlpha getter or setter throws', () => {
    for (const opts of [
      { throwOnGlobalAlphaGet: true },
      { throwOnGlobalAlphaSet: true },
      { throwOnGlobalAlphaGet: true, throwOnGlobalAlphaSet: true },
    ]) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx(opts);
        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams({ floor, isBoss: true, elapsedSec: 1.366 }),
          ),
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);
      }
    }
  });

  it('degrades gracefully when createRadialGradient or setLineDash is missing, returns null, or throws', () => {
    const fallbackCases: MockCanvasOptions[] = [
      { omitRadialGradient: true },
      { nullRadialGradient: true },
      { throwOnRadialGradient: true },
      { throwOnAddColorStop: true },
      { omitSetLineDash: true },
      { throwOnSetLineDash: true },
    ];

    for (const opts of fallbackCases) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx(opts);
        expect(
          drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor, isBoss: true })),
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);

        if (
          opts.omitRadialGradient ||
          opts.nullRadialGradient ||
          opts.throwOnRadialGradient ||
          opts.throwOnAddColorStop
        ) {
          const pal = getFloorBattleAtmospherePalette(floor);
          const firstFill = rec.paints.find((p) => p.kind === 'fill');
          expect(firstFill?.style).toBe(pal.ambientFallbackFill);
        }
      }
    }
  });

  it('always unwinds saveDepth === 0 (including depth-2 nested saves) and explicitly resets setLineDash([]) before outer restore on mid-draw exceptions', () => {
    const throwSpecs: Array<{
      readonly floor: FloorNumber;
      readonly op: 'stroke' | 'fill' | 'arc' | 'lineTo';
      readonly atCall: number;
      readonly omitEllipse?: boolean;
      readonly expectDashResetBeforeRestore?: boolean;
    }> = [
      { floor: 1, op: 'lineTo', atCall: 3 },
      // Depth-2 throw inside drawAmbientDaisWash (save -> save -> arc)
      { floor: 1, op: 'arc', atCall: 1 },
      // Depth-2/3 throw inside traceEllipticalArcSafe fallback when ellipse is omitted
      { floor: 4, op: 'arc', atCall: 2, omitEllipse: true },
      // Mid-dashed-stroke throws on Floors 2, 3, and 5 must reset setLineDash([]) BEFORE final restore
      { floor: 2, op: 'stroke', atCall: 7, expectDashResetBeforeRestore: true },
      { floor: 3, op: 'stroke', atCall: 3, expectDashResetBeforeRestore: true },
      { floor: 5, op: 'stroke', atCall: 3, expectDashResetBeforeRestore: true },
      { floor: 4, op: 'fill', atCall: 2 },
      { floor: 5, op: 'arc', atCall: 2 },
    ];

    for (const spec of throwSpecs) {
      const rec = createRecordingCtx({
        omitEllipse: spec.omitEllipse,
        throwOnOp: { op: spec.op, atCall: spec.atCall },
      });
      expect(() =>
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor: spec.floor, isBoss: true }),
        ),
      ).toThrow(/Injected mid-draw failure/);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getCurrentDash()).toEqual([]);

      if (spec.expectDashResetBeforeRestore) {
        const nonEmptyDashIdx = rec.ops.findIndex(
          (op) => op.startsWith('setLineDash([') && op !== 'setLineDash([])',
        );
        const resetAfterDashIdx = rec.ops.indexOf('setLineDash([])', nonEmptyDashIdx + 1);
        const finalRestoreIdx = rec.ops.lastIndexOf('restore');
        expect(nonEmptyDashIdx, `F${spec.floor} must enter dashed stroke`).toBeGreaterThan(-1);
        expect(
          resetAfterDashIdx,
          `F${spec.floor} must explicitly call setLineDash([]) in finally`,
        ).toBeGreaterThan(nonEmptyDashIdx);
        expect(
          resetAfterDashIdx,
          `F${spec.floor} must reset setLineDash([]) before final outer restore`,
        ).toBeLessThan(finalRestoreIdx);
      }
    }
  });
});

// =============================================================================
// 8. Zero Cache Churn & Static Redlines
// =============================================================================

describe('Art R10 #6: Zero WITH_ALPHA_CACHE churn, zero Math.random, zero shadowBlur & clean source', () => {
  it('incurs zero Map.prototype.set churn and zero Math.random calls across 50 draws covering all floors', () => {
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const randSpy = vi.spyOn(Math, 'random');

    for (let rep = 0; rep < 5; rep += 1) {
      for (const floor of ALL_FLOORS) {
        for (const isBoss of [false, true]) {
          const rec = createRecordingCtx();
          expect(
            drawFloorBattleDaisAtmosphere(
              rec.ctx,
              makeParams({
                floor,
                isBoss,
                elapsedSec: rep * 1.1 + floor * 0.3,
                reducedMotion: rep === 0,
                reducedStimulus: rep === 1,
              }),
            ),
          ).toBe(true);
          expect(rec.getShadowBlurWrites()).toBe(0);
        }
      }
    }

    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(randSpy).not.toHaveBeenCalled();
  });

  it('obeys all static source redlines in src/render/battleStageAtmosphere.ts', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleStageAtmosphere.ts'),
      'utf8',
    );

    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    // Zero inline array literals passed to setLineDash(...) or setLineDashSafe(ctx, [...])
    expect(src).not.toMatch(/\.setLineDash\s*\(\s*\[/);
    expect(src).not.toMatch(/setLineDashSafe\s*\([^,)]*,\s*\[/);
    // Zero runtime withAlpha() calls inside drawFloorBattleDaisAtmosphere or its draw helpers
    const drawEntryIdx = src.indexOf('function drawAmbientDaisWash');
    expect(drawEntryIdx).toBeGreaterThan(0);
    expect(src.slice(drawEntryIdx)).not.toContain('withAlpha(');
  });
});

// =============================================================================
// 9. Per-Context Ambient Dais Wash Gradient Caching & 5-Failure Breaker (R94-2)
// =============================================================================

describe('Art R94-2: Per-context ambient dais wash gradient caching & 5-failure breaker', () => {
  it('invokes createRadialGradient exactly 1 time across 60 consecutive frames on the same (ctx, floor)', () => {
    const rec = createRecordingCtx({ initialAlpha: 0.72 });
    const pal = getFloorBattleAtmospherePalette(3);
    const washStyles: Array<string | RecordedGradient> = [];

    for (let frame = 0; frame < 60; frame += 1) {
      const paintStart = rec.paints.length;
      const ok = drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({
          floor: 3,
          elapsedSec: frame / 60,
          outerRx: 320 + (frame % 5) * 4,
          outerRy: 60 + (frame % 3) * 2,
          isBoss: frame % 2 === 0,
        }),
      );
      expect(ok).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.72, 9);

      const frameWashFill = rec.paints.slice(paintStart).find((p) => p.kind === 'fill');
      expect(frameWashFill).toBeDefined();
      washStyles.push(frameWashFill!.style);
    }

    expect(rec.opCounts.createRadialGradient).toBe(1);
    expect(rec.opCounts.addColorStop).toBe(3);
    expect(rec.gradients.length).toBe(1);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    const cachedGrad = rec.gradients[0]!;
    expect(cachedGrad.args).toEqual([0, 0, 0.08, 0, 0, 1]);
    expect(cachedGrad.stops).toEqual([
      { offset: 0, color: pal.ambientInnerFill },
      { offset: 0.62, color: pal.ambientMidFill },
      { offset: 1, color: pal.ambientEdgeClear },
    ]);
    for (const style of washStyles) {
      expect(style).toBe(cachedGrad);
    }
  });

  it('creates exactly 5 distinct cached gradients (1 per floor) on the same ctx across 5 x 20 = 100 frames', () => {
    const rec = createRecordingCtx();
    const gradByFloor = new Map<FloorNumber, RecordedGradient>();

    for (let round = 0; round < 20; round += 1) {
      for (const floor of ALL_FLOORS) {
        const paintStart = rec.paints.length;
        const ok = drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, elapsedSec: round * 0.25 + floor * 0.1 }),
        );
        expect(ok).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);

        const washFill = rec.paints.slice(paintStart).find((p) => p.kind === 'fill');
        expect(washFill).toBeDefined();
        expect(isRecordedGradient(washFill!.style)).toBe(true);
        const grad = washFill!.style as RecordedGradient;

        const existing = gradByFloor.get(floor);
        if (existing === undefined) {
          gradByFloor.set(floor, grad);
        } else {
          expect(grad).toBe(existing);
        }
      }
    }

    expect(rec.opCounts.createRadialGradient).toBe(5);
    expect(rec.opCounts.addColorStop).toBe(15);
    expect(rec.gradients.length).toBe(5);
    expect(new Set(gradByFloor.values()).size).toBe(5);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      expect(gradByFloor.get(floor)?.stops).toEqual([
        { offset: 0, color: pal.ambientInnerFill },
        { offset: 0.62, color: pal.ambientMidFill },
        { offset: 1, color: pal.ambientEdgeClear },
      ]);
    }
  });

  it('isolates cached CanvasGradient instances and failure latches across distinct contexts', () => {
    const recA = createRecordingCtx();
    const recB = createRecordingCtx();

    for (let frame = 0; frame < 10; frame += 1) {
      expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 2, elapsedSec: frame }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 2, elapsedSec: frame }))).toBe(true);
    }

    expect(recA.opCounts.createRadialGradient).toBe(1);
    expect(recB.opCounts.createRadialGradient).toBe(1);
    expect(recA.gradients.length).toBe(1);
    expect(recB.gradients.length).toBe(1);
    expect(recA.gradients[0]).not.toBe(recB.gradients[0]);

    // Tripping the 5-failure latch on a broken ctx must never affect a healthy sibling ctx
    const broken = createRecordingCtx({ throwOnRadialGradient: true });
    for (let frame = 0; frame < 10; frame += 1) {
      expect(drawFloorBattleDaisAtmosphere(broken.ctx, makeParams({ floor: 1 }))).toBe(true);
    }
    expect(broken.opCounts.createRadialGradient).toBe(5);

    const healthy = createRecordingCtx();
    expect(drawFloorBattleDaisAtmosphere(healthy.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(healthy.opCounts.createRadialGradient).toBe(1);
    expect(healthy.gradients.length).toBe(1);
  });

  it('never poisons cache on transient createRadialGradient, partial addColorStop, or null failures and recovers cleanly', () => {
    // 1. Transient createRadialGradient throws for first 3 calls, recovers on 4th
    const transientCreateRec = createRecordingCtx({
      initialAlpha: 0.85,
      shouldThrowOnRadialGradient: (call) => call <= 3,
    });
    const pal1 = getFloorBattleAtmospherePalette(1);
    const createWashStyles: Array<string | RecordedGradient> = [];
    for (let frame = 0; frame < 12; frame += 1) {
      const paintStart = transientCreateRec.paints.length;
      expect(
        drawFloorBattleDaisAtmosphere(transientCreateRec.ctx, makeParams({ floor: 1, elapsedSec: frame })),
      ).toBe(true);
      expect(transientCreateRec.getSaveDepth()).toBe(0);
      expect(transientCreateRec.ctx.globalAlpha).toBeCloseTo(0.85, 9);
      createWashStyles.push(
        transientCreateRec.paints.slice(paintStart).find((p) => p.kind === 'fill')!.style,
      );
    }
    expect(transientCreateRec.opCounts.createRadialGradient).toBe(4);
    expect(transientCreateRec.opCounts.addColorStop).toBe(3);
    expect(transientCreateRec.gradients.length).toBe(1);
    for (let i = 0; i < 3; i += 1) {
      expect(createWashStyles[i]).toBe(pal1.ambientFallbackFill);
    }
    for (let i = 3; i < 12; i += 1) {
      expect(createWashStyles[i]).toBe(transientCreateRec.gradients[0]);
    }

    // 2. Transient partial addColorStop throw on stop #2 (index 1) for first 2 calls — never caches partial gradient
    const transientStopRec = createRecordingCtx({
      shouldThrowOnAddColorStop: (gradCall, stopIdx) => gradCall <= 2 && stopIdx === 1,
    });
    const pal4 = getFloorBattleAtmospherePalette(4);
    const stopWashStyles: Array<string | RecordedGradient> = [];
    for (let frame = 0; frame < 12; frame += 1) {
      const paintStart = transientStopRec.paints.length;
      expect(
        drawFloorBattleDaisAtmosphere(transientStopRec.ctx, makeParams({ floor: 4, elapsedSec: frame })),
      ).toBe(true);
      expect(transientStopRec.getSaveDepth()).toBe(0);
      stopWashStyles.push(
        transientStopRec.paints.slice(paintStart).find((p) => p.kind === 'fill')!.style,
      );
    }
    expect(transientStopRec.opCounts.createRadialGradient).toBe(3);
    expect(transientStopRec.opCounts.addColorStop).toBe(7); // 2 failed calls x 2 stops + 1 complete call x 3 stops
    const goodGrad = transientStopRec.gradients[2]!;
    expect(goodGrad.stops.length).toBe(3);
    for (let i = 0; i < 2; i += 1) {
      expect(stopWashStyles[i]).toBe(pal4.ambientFallbackFill);
    }
    for (let i = 2; i < 12; i += 1) {
      expect(stopWashStyles[i]).toBe(goodGrad);
    }

    // 3. Transient null return for first 2 calls, recovers on 3rd
    const transientNullRec = createRecordingCtx({
      shouldReturnNullRadialGradient: (call) => call <= 2,
    });
    const pal2 = getFloorBattleAtmospherePalette(2);
    const nullWashStyles: Array<string | RecordedGradient> = [];
    for (let frame = 0; frame < 10; frame += 1) {
      const paintStart = transientNullRec.paints.length;
      expect(
        drawFloorBattleDaisAtmosphere(transientNullRec.ctx, makeParams({ floor: 2, elapsedSec: frame })),
      ).toBe(true);
      expect(transientNullRec.getSaveDepth()).toBe(0);
      nullWashStyles.push(
        transientNullRec.paints.slice(paintStart).find((p) => p.kind === 'fill')!.style,
      );
    }
    expect(transientNullRec.opCounts.createRadialGradient).toBe(3);
    expect(transientNullRec.opCounts.addColorStop).toBe(3);
    for (let i = 0; i < 2; i += 1) {
      expect(nullWashStyles[i]).toBe(pal2.ambientFallbackFill);
    }
    for (let i = 2; i < 10; i += 1) {
      expect(nullWashStyles[i]).toBe(transientNullRec.gradients[0]);
    }
  });

  it('latches cleanly after 5 permanent gradient failures and falls back to ambientFallbackFill with balanced ctx state', () => {
    const permanentFailureModes: ReadonlyArray<{
      readonly label: string;
      readonly opts: MockCanvasOptions;
    }> = [
      { label: 'throwOnRadialGradient', opts: { throwOnRadialGradient: true, initialAlpha: 0.65 } },
      { label: 'throwOnAddColorStop', opts: { throwOnAddColorStop: true, initialAlpha: 0.65 } },
      { label: 'nullRadialGradient', opts: { nullRadialGradient: true, initialAlpha: 0.65 } },
    ];

    for (const mode of permanentFailureModes) {
      const rec = createRecordingCtx(mode.opts);

      for (let frame = 0; frame < 25; frame += 1) {
        const floor = ALL_FLOORS[frame % ALL_FLOORS.length]!;
        const pal = getFloorBattleAtmospherePalette(floor);
        const paintStart = rec.paints.length;

        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams({ floor, elapsedSec: frame * 0.1, isBoss: frame % 3 === 0 }),
          ),
          `${mode.label} frame=${frame}`,
        ).toBe(true);
        expect(rec.getSaveDepth(), `${mode.label} frame=${frame}`).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.65, 9);

        const washFill = rec.paints.slice(paintStart).find((p) => p.kind === 'fill');
        expect(washFill?.style, `${mode.label} frame=${frame}`).toBe(pal.ambientFallbackFill);
      }

      expect(rec.opCounts.createRadialGradient, `${mode.label} must latch after 5 attempts`).toBe(5);
      expect(rec.getNonFiniteArgs()).toEqual([]);
    }
  });
});

// =============================================================================
// 10. Stage 6 R8-C Pixel-Verified Battle-Stage Sightline Clearance (1F, 2F, Boss)
// =============================================================================

describe('Art R10 #7: Stage 6 R8-C battle-stage sightline clearance (1F, 2F, Boss)', () => {
  const DAIS_CX = 605;
  const DAIS_CY = 356;
  const ALLY_BACK_1 = { x: 256, y: 318 } as const;
  const FOE_BACK_0 = { x: 966, y: 334 } as const;

  function polygonCentroid(
    pts: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  ): { readonly x: number; readonly y: number } {
    let sx = 0;
    let sy = 0;
    for (const pt of pts) {
      sx += pt.x;
      sy += pt.y;
    }
    return { x: sx / pts.length, y: sy / pts.length };
  }

  function dist2D(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  it('places 1F warm amber corner brackets & glints outside front-row occlusion boxes and adds paired north/south threshold glints', () => {
    const rec = createRecordingCtx();
    const pal = getFloorBattleAtmospherePalette(1);
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 1, isBoss: false, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    // 1. 1F ambient wash leans visibly warm amber (r > b) vs cool slate 2F
    const innerRgba = parseCanvasColor(pal.ambientInnerFill);
    const midRgba = parseCanvasColor(pal.ambientMidFill);
    expect(innerRgba.r).toBeGreaterThan(innerRgba.b);
    expect(midRgba.r).toBeGreaterThan(midRgba.b);

    // 2. Four 1F amber corner brackets sit strictly outside front-row occlusion boxes
    const bracketStrokes = rec.paints.filter(
      (p) => p.kind === 'stroke' && p.style === pal.accentStroke && !p.pathClosed,
    );
    expect(bracketStrokes.length).toBeGreaterThanOrEqual(1);
    const bracketPts = bracketStrokes[0]!.pathPoints;
    expect(bracketPts.length).toBe(12); // 4 L-brackets x 3 vertices
    for (const pt of bracketPts) {
      expect(Math.abs(pt.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
    }
    const cornerVertices = [bracketPts[1]!, bracketPts[4]!, bracketPts[7]!, bracketPts[10]!];
    const bracketQuads = new Set<string>();
    for (const v of cornerVertices) {
      expect(Math.abs(v.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
      expect(Math.abs(v.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
      bracketQuads.add(`${v.x < DAIS_CX ? 'W' : 'E'}${v.y < DAIS_CY ? 'N' : 'S'}`);
    }
    expect(bracketQuads.size).toBe(4);

    // 3. Four corner amber diamond glints + four paired north/south central threshold glints
    const glintDiamonds = rec.paints.filter(
      (p) =>
        p.kind === 'fill' &&
        p.style === pal.accentGlintFill &&
        p.pathClosed &&
        p.pathPoints.length === 4,
    );
    expect(glintDiamonds.length).toBe(8);

    const cornerGlints: Array<{ readonly x: number; readonly y: number }> = [];
    const thresholdGlints: Array<{ readonly x: number; readonly y: number }> = [];
    for (const g of glintDiamonds) {
      const c = polygonCentroid(g.pathPoints);
      // Zero glints may fall inside front-row unit occlusion zones (x in [355, 505] or [705, 855])
      const inAllyFrontBox = c.x >= 355 && c.x <= 505;
      const inFoeFrontBox = c.x >= 705 && c.x <= 855;
      expect(inAllyFrontBox || inFoeFrontBox).toBe(false);

      if (Math.abs(c.x - DAIS_CX) >= 285) {
        cornerGlints.push(c);
      } else {
        thresholdGlints.push(c);
      }
    }

    expect(cornerGlints.length).toBe(4);
    for (const c of cornerGlints) {
      expect(Math.abs(c.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
      expect(Math.abs(c.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
    }

    expect(thresholdGlints.length).toBe(4);
    const northThresh = thresholdGlints.filter((c) => c.y < DAIS_CY);
    const southThresh = thresholdGlints.filter((c) => c.y > DAIS_CY);
    expect(northThresh.length).toBe(2);
    expect(southThresh.length).toBe(2);
    for (const c of thresholdGlints) {
      expect(Math.abs(c.x - DAIS_CX)).toBeLessThanOrEqual(115);
      expect(Math.abs(c.x - DAIS_CX)).toBeGreaterThanOrEqual(50);
      expect(Math.abs(c.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
    }
  });

  it('places 2F carved stele epigraph tablets in the unobstructed north/south central corridor and adds 4 clear outer-corner stele pins', () => {
    const rec = createRecordingCtx();
    const pal = getFloorBattleAtmospherePalette(2);
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 2, isBoss: false, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    // 1. Two chamfered horizontal carved stele tablet bodies (north & south)
    const steleBodies = rec.paints.filter(
      (p) => p.kind === 'fill' && p.style === pal.inlayFill && p.pathClosed && p.pathPoints.length === 8,
    );
    expect(steleBodies.length).toBe(2);

    // 2. Two closed 4-point inner stele hairline frames
    const innerFrames = rec.paints.filter(
      (p) =>
        p.kind === 'stroke' &&
        p.style === pal.primaryStroke &&
        p.pathClosed &&
        p.pathPoints.length === 4,
    );
    expect(innerFrames.length).toBe(2);

    // 3. Two epigraph chisel + flanking end-cap stroke passes
    const epigraphStrokes = rec.paints.filter(
      (p) => p.kind === 'stroke' && p.style === pal.secondaryStroke && !p.pathClosed,
    );
    expect(epigraphStrokes.length).toBe(2);

    const bodyCenters = steleBodies.map((b) => polygonCentroid(b.pathPoints));
    expect(bodyCenters.some((c) => c.y < DAIS_CY)).toBe(true);
    expect(bodyCenters.some((c) => c.y > DAIS_CY)).toBe(true);

    for (const paint of [...steleBodies, ...innerFrames, ...epigraphStrokes]) {
      for (const pt of paint.pathPoints) {
        expect(Math.abs(pt.x - DAIS_CX)).toBeLessThanOrEqual(115);
        expect(Math.abs(pt.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
        expect(dist2D(pt, ALLY_BACK_1)).toBeGreaterThanOrEqual(200);
        expect(dist2D(pt, FOE_BACK_0)).toBeGreaterThanOrEqual(200);
      }
    }

    // 4. Four outer-corner jade-slate stele corner pins in clear outer sightlines
    const cornerPins = rec.paints.filter(
      (p) =>
        p.kind === 'fill' &&
        p.style === pal.accentGlintFill &&
        p.pathClosed &&
        p.pathPoints.length === 4,
    );
    expect(cornerPins.length).toBe(4);
    const pinQuads = new Set<string>();
    for (const pin of cornerPins) {
      const c = polygonCentroid(pin.pathPoints);
      expect(Math.abs(c.x - DAIS_CX)).toBeGreaterThanOrEqual(285);
      expect(Math.abs(c.y - DAIS_CY)).toBeGreaterThanOrEqual(64);
      expect(dist2D(c, ALLY_BACK_1)).toBeGreaterThanOrEqual(45);
      expect(dist2D(c, FOE_BACK_0)).toBeGreaterThanOrEqual(45);
      pinQuads.add(`${c.x < DAIS_CX ? 'W' : 'E'}${c.y < DAIS_CY ? 'N' : 'S'}`);
    }
    expect(pinQuads.size).toBe(4);
  });

  it('positions Boss ceremonial north/south finials >= 5px clear of the cy +/- 76 altar apex (|finY - 356| >= 81) across all 5 floors', () => {
    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      const pal = getFloorBattleAtmospherePalette(floor);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, isBoss: true, reducedMotion: true }),
        ),
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      const finials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4,
      );
      expect(finials.length).toBe(4);

      const cardinalNS = finials.filter(
        (f) => Math.abs(polygonCentroid(f.pathPoints).x - DAIS_CX) < 1e-6,
      );
      expect(cardinalNS.length).toBe(2);

      const north = cardinalNS.find((f) => polygonCentroid(f.pathPoints).y < DAIS_CY);
      const south = cardinalNS.find((f) => polygonCentroid(f.pathPoints).y > DAIS_CY);
      expect(north).toBeDefined();
      expect(south).toBeDefined();

      for (const finial of [north!, south!]) {
        const center = polygonCentroid(finial.pathPoints);
        expect(
          Math.abs(center.y - DAIS_CY),
          `F${floor} boss finial center clearance`,
        ).toBeGreaterThanOrEqual(81);
        for (const pt of finial.pathPoints) {
          expect(
            Math.abs(pt.y - DAIS_CY),
            `F${floor} boss finial vertex must clear cy +/- 76 altar apex`,
          ).toBeGreaterThan(76);
        }
      }
    }
  });
});

// =============================================================================
// 11. Stage 7 R12 Live-16801 Crispness Lift (3F Bronze & 5F Amethyst / Boss)
// =============================================================================

describe('Art R10 #8: Stage 7 R12 3F bronze & 5F amethyst/boss-finial crispness lift', () => {
  it('lifts 3F ceremonial bronze wash, seal notches, axial inlays & boss finials while preserving strict <= 0.045 Normal + CVD luminance', () => {
    const pal3 = getFloorBattleAtmospherePalette(3);
    const inner = parseCanvasColor(pal3.ambientInnerFill);
    const primary = parseCanvasColor(pal3.primaryStroke);
    const secondary = parseCanvasColor(pal3.secondaryStroke);
    const accent = parseCanvasColor(pal3.accentStroke);
    const rim = parseCanvasColor(pal3.ambientRimStroke);
    const glint = parseCanvasColor(pal3.accentGlintFill);
    const bossRim = parseCanvasColor(pal3.bossOuterRim);
    const bossInner = parseCanvasColor(pal3.bossInnerAccent);
    const bossFinial = parseCanvasColor(pal3.bossFinialFill);

    // Warm tarnished bronze center wash lifts 3F center L cleanly above the live-16801 0.0098 trough
    expect(inner.r).toBeGreaterThan(inner.g);
    expect(inner.g).toBeGreaterThan(inner.b);
    expect(inner.a).toBeGreaterThanOrEqual(0.27);

    const daisBaseRgb = compositeOver(
      rgbFromHex(PALETTE.inkDeep),
      rgbFromHex(PALETTE.bgIndigo),
      0.24,
    );
    const centerBronzeLum = relativeLuminanceRgb(
      compositeOver(inner, daisBaseRgb, inner.a),
      'normal',
    );
    expect(centerBronzeLum).toBeGreaterThanOrEqual(0.014);
    expect(centerBronzeLum).toBeLessThanOrEqual(0.025);

    // Uplifted 3F bronze seal-notch, axial inlay & boss ceremonial visibility floors
    expect(primary.a).toBeGreaterThanOrEqual(0.36);
    expect(secondary.a).toBeGreaterThanOrEqual(0.22);
    expect(accent.a).toBeGreaterThanOrEqual(0.165);
    expect(rim.a).toBeGreaterThanOrEqual(0.125);
    expect(glint.a).toBeGreaterThanOrEqual(0.165);
    expect(bossRim.a).toBeGreaterThanOrEqual(0.11);
    expect(bossInner.a).toBeGreaterThanOrEqual(0.22);
    expect(bossFinial.a).toBeGreaterThanOrEqual(0.13);

    // Keep boss ceremonial tokens cleanly distinct from non-boss 3F tokens
    expect(pal3.bossOuterRim).not.toBe(pal3.accentStroke);
    expect(pal3.bossOuterRim).not.toBe(pal3.ambientRimStroke);
    expect(pal3.bossFinialFill).not.toBe(pal3.accentGlintFill);

    const rec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 3, isBoss: true, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal3.accentStroke)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal3.accentGlintFill)).toHaveLength(4);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal3.bossOuterRim)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal3.bossFinialFill)).toHaveLength(4);

    // Explicit <= 0.045 upper-bound luminance proof on lifted 3F Boss (Normal + Machado P/D/T CVD)
    const substrates3 = [
      { name: 'PALETTE.bgAbyss', rgb: rgbFromHex(PALETTE.bgAbyss) },
      { name: 'PALETTE.inkDeep', rgb: rgbFromHex(PALETTE.inkDeep) },
      { name: 'PALETTE.bgIndigo', rgb: rgbFromHex(PALETTE.bgIndigo) },
      { name: 'floor3.floorBase', rgb: rgbFromHex(FLOOR_THEMES[3].palette.floorBase) },
    ];
    for (const s of extractColorSamples(rec.paints)) {
      for (const sub of substrates3) {
        const comp = compositeOver(s.rgba, sub.rgb, s.effectiveAlpha);
        for (const mode of ALL_VISION_MODES) {
          expect(
            relativeLuminanceRgb(comp, mode),
            `3F lifted ${sub.name} ${mode} ${s.kind}=${s.color}`,
          ).toBeLessThanOrEqual(0.045);
        }
      }
    }
    expect(findMultiLayerLuminanceViolations(rec.paints, substrates3, 0.045)).toEqual([]);
  });

  it('lifts 5F amethyst bell-wave resonance, nodal dots & boss finials/aura while preserving strict <= 0.045 Normal + CVD luminance', () => {
    const pal5 = getFloorBattleAtmospherePalette(5);
    const primary = parseCanvasColor(pal5.primaryStroke);
    const secondary = parseCanvasColor(pal5.secondaryStroke);
    const accent = parseCanvasColor(pal5.accentStroke);
    const rim = parseCanvasColor(pal5.ambientRimStroke);
    const glint = parseCanvasColor(pal5.accentGlintFill);
    const bossRim = parseCanvasColor(pal5.bossOuterRim);
    const bossInner = parseCanvasColor(pal5.bossInnerAccent);
    const bossFinial = parseCanvasColor(pal5.bossFinialFill);

    // Uplifted 5F amethyst harmonic bell-wave & boss finial visibility floors
    expect(primary.a).toBeGreaterThanOrEqual(0.38);
    expect(secondary.a).toBeGreaterThanOrEqual(0.2);
    expect(accent.a).toBeGreaterThanOrEqual(0.165);
    expect(rim.a).toBeGreaterThanOrEqual(0.18);
    expect(glint.a).toBeGreaterThanOrEqual(0.155);
    expect(bossRim.a).toBeGreaterThanOrEqual(0.11);
    expect(bossInner.a).toBeGreaterThanOrEqual(0.2);
    expect(bossFinial.a).toBeGreaterThanOrEqual(0.135);

    // Keep boss ceremonial tokens cleanly distinct from non-boss 5F tokens
    expect(pal5.bossOuterRim).not.toBe(pal5.accentStroke);
    expect(pal5.bossFinialFill).not.toBe(pal5.accentGlintFill);
    expect(pal5.ambientRimStroke).not.toBe(pal5.secondaryStroke);

    // 5F boss finials lift cleanly above the live-16801 L=0.015 floor on dark battle grounds
    const finialOverAbyssLum = relativeLuminanceRgb(
      compositeOver(bossFinial, rgbFromHex(PALETTE.bgAbyss), bossFinial.a),
      'normal',
    );
    const finialOverIndigoLum = relativeLuminanceRgb(
      compositeOver(bossFinial, rgbFromHex(PALETTE.bgIndigo), bossFinial.a),
      'normal',
    );
    expect(finialOverAbyssLum).toBeGreaterThanOrEqual(0.017);
    expect(finialOverAbyssLum).toBeLessThanOrEqual(0.045);
    expect(finialOverIndigoLum).toBeGreaterThanOrEqual(0.025);
    expect(finialOverIndigoLum).toBeLessThanOrEqual(0.045);

    const rec = createRecordingCtx();
    expect(
      drawFloorBattleDaisAtmosphere(
        rec.ctx,
        makeParams({ floor: 5, isBoss: true, reducedMotion: true }),
      ),
    ).toBe(true);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal5.accentStroke)).toBe(true);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal5.ambientRimStroke)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal5.accentGlintFill)).toHaveLength(8);
    expect(rec.paints.some((p) => p.kind === 'stroke' && p.style === pal5.bossOuterRim)).toBe(true);
    expect(rec.paints.filter((p) => p.kind === 'fill' && p.style === pal5.bossFinialFill)).toHaveLength(4);

    // Explicit <= 0.045 upper-bound luminance proof on lifted 5F Boss (Normal + Machado P/D/T CVD)
    const substrates5 = [
      { name: 'PALETTE.bgAbyss', rgb: rgbFromHex(PALETTE.bgAbyss) },
      { name: 'PALETTE.inkDeep', rgb: rgbFromHex(PALETTE.inkDeep) },
      { name: 'PALETTE.bgIndigo', rgb: rgbFromHex(PALETTE.bgIndigo) },
      { name: 'floor5.floorBase', rgb: rgbFromHex(FLOOR_THEMES[5].palette.floorBase) },
    ];
    for (const s of extractColorSamples(rec.paints)) {
      for (const sub of substrates5) {
        const comp = compositeOver(s.rgba, sub.rgb, s.effectiveAlpha);
        for (const mode of ALL_VISION_MODES) {
          expect(
            relativeLuminanceRgb(comp, mode),
            `5F lifted ${sub.name} ${mode} ${s.kind}=${s.color}`,
          ).toBeLessThanOrEqual(0.045);
        }
      }
    }
    expect(findMultiLayerLuminanceViolations(rec.paints, substrates5, 0.045)).toEqual([]);
  });
});

// =============================================================================
// 12. [Audit-5e0d2c63][P2-1] Zero Multi-Layer Stroke Intersections (3F Boss & 5F)
// =============================================================================

describe('Art R10 #9: [Audit-5e0d2c63][P2-1] Zero multi-layer stroke intersections exceeding L <= 0.045 on 3F Boss & 5F', () => {
  const LAYOUT_CASES: ReadonlyArray<{
    readonly label: string;
    readonly params: Partial<BattleStageAtmosphereParams>;
  }> = [
    {
      label: '1280x720',
      params: {
        width: 1280,
        height: 720,
        daisCx: 605,
        daisCy: 356,
        outerRx: 330,
        outerRy: 62,
        innerRx: 278,
        innerRy: 49,
      },
    },
    {
      label: '1024x640',
      params: {
        width: 1024,
        height: 640,
        daisCx: 492,
        daisCy: 318,
        outerRx: 264,
        outerRy: 54,
        innerRx: 222,
        innerRy: 42,
      },
    },
  ];

  it('keeps 3F axial rails strictly inside the Boss 1.085*outerRx / 1.13*outerRy companion ring and 3F 1.06*outerRy rim arcs with zero radial overlap', () => {
    const pal3 = getFloorBattleAtmospherePalette(3);

    for (const layout of LAYOUT_CASES) {
      const params = makeParams({
        ...layout.params,
        floor: 3,
        isBoss: true,
        reducedMotion: true,
      });
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, params), layout.label).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      // Capture actual rendered Boss companion ring (1.085*outerRx / 1.13*outerRy)
      const bossCompanionStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.style === pal3.bossInnerAccent &&
          p.ellipses.length === 1,
      );
      expect(bossCompanionStroke, `${layout.label} must draw boss companion ring`).toBeDefined();
      const companion = bossCompanionStroke!.ellipses[0]!;
      expect(companion.rx).toBeCloseTo(params.outerRx * 1.085, 4);
      expect(companion.ry).toBeCloseTo(params.outerRy * 1.13, 4);
      const companionInnerEdgeX = companion.rx - bossCompanionStroke!.lineWidth * 0.5;
      const companionInnerEdgeY = companion.ry - bossCompanionStroke!.lineWidth * 0.5;

      // Capture actual rendered 3F dashed inner bronze seal ring
      const sealRingStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.style === pal3.primaryStroke &&
          p.ellipses.length === 1 &&
          p.dash.length > 0,
      );
      expect(sealRingStroke, `${layout.label} must draw 3F dashed seal ring`).toBeDefined();
      const sealRing = sealRingStroke!.ellipses[0]!;
      const sealHalfLw = sealRingStroke!.lineWidth * 0.5;

      // Capture actual rendered 3F North/South outer rim arcs (1.03*outerRx / 1.06*outerRy)
      const rimArcStrokes = rec.paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.style === pal3.ambientRimStroke &&
          p.ellipses.length === 1,
      );
      expect(rimArcStrokes.length, `${layout.label} must draw 2 outer rim arcs`).toBe(2);
      const minRimInnerEdgeY = Math.min(
        ...rimArcStrokes.map((p) => p.ellipses[0]!.ry - p.lineWidth * 0.5),
      );

      // Capture actual rendered 3F axial rail pass (accentStroke)
      const axialStroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.style === pal3.accentStroke &&
          p.pathSegments.length > 0,
      );
      expect(axialStroke, `${layout.label} must draw 3F axial rails`).toBeDefined();
      const railHalfLw = axialStroke!.lineWidth * 0.5;

      const ewRails = axialStroke!.pathSegments.filter(
        (s) =>
          Math.abs(s.y0 - params.daisCy) < 1e-6 &&
          Math.abs(s.y1 - params.daisCy) < 1e-6 &&
          Math.abs(s.x1 - s.x0) > 1,
      );
      const nsRails = axialStroke!.pathSegments.filter(
        (s) =>
          Math.abs(s.x0 - params.daisCx) < 1e-6 &&
          Math.abs(s.x1 - params.daisCx) < 1e-6 &&
          Math.abs(s.y1 - s.y0) > 1,
      );
      expect(ewRails.length, `${layout.label} must have 4 split E/W axial rail segments`).toBe(4);
      expect(nsRails.length, `${layout.label} must have 4 split N/S axial rail segments`).toBe(4);

      for (const rail of ewRails) {
        const r0 = Math.abs(rail.x0 - params.daisCx);
        const r1 = Math.abs(rail.x1 - params.daisCx);
        const minRadialX = Math.min(r0, r1);
        const maxRadialX = Math.max(r0, r1);
        expect(
          maxRadialX + railHalfLw,
          `${layout.label} 3F E/W axial rail (${maxRadialX.toFixed(2)}) must terminate cleanly inside Boss companion ring inner edge (${companionInnerEdgeX.toFixed(2)})`,
        ).toBeLessThan(companionInnerEdgeX);
        const disjointFromSealX =
          maxRadialX + railHalfLw < sealRing.rx - sealHalfLw ||
          minRadialX - railHalfLw > sealRing.rx + sealHalfLw;
        expect(
          disjointFromSealX,
          `${layout.label} 3F E/W axial rail [${minRadialX.toFixed(2)}, ${maxRadialX.toFixed(2)}] must not cross dashed seal ring (${sealRing.rx.toFixed(2)})`,
        ).toBe(true);
      }

      for (const rail of nsRails) {
        const r0 = Math.abs(rail.y0 - params.daisCy);
        const r1 = Math.abs(rail.y1 - params.daisCy);
        const minRadialY = Math.min(r0, r1);
        const maxRadialY = Math.max(r0, r1);
        expect(
          maxRadialY + railHalfLw,
          `${layout.label} 3F N/S axial rail (${maxRadialY.toFixed(2)}) must terminate cleanly inside Boss companion ring inner edge (${companionInnerEdgeY.toFixed(2)})`,
        ).toBeLessThan(companionInnerEdgeY);
        expect(
          maxRadialY + railHalfLw,
          `${layout.label} 3F N/S axial rail (${maxRadialY.toFixed(2)}) must terminate cleanly inside 3F ambientRimStroke arc inner edge (${minRimInnerEdgeY.toFixed(2)})`,
        ).toBeLessThan(minRimInnerEdgeY);
        const disjointFromSealY =
          maxRadialY + railHalfLw < sealRing.ry - sealHalfLw ||
          minRadialY - railHalfLw > sealRing.ry + sealHalfLw;
        expect(
          disjointFromSealY,
          `${layout.label} 3F N/S axial rail [${minRadialY.toFixed(2)}, ${maxRadialY.toFixed(2)}] must not cross dashed seal ring (${sealRing.ry.toFixed(2)})`,
        ).toBe(true);
      }
    }
  });

  it('keeps 5F East/West cardinal tuning ticks radially disjoint from every concentric bell-wave arc (tier1/tier2/tier3) and Boss companion/aura rings', () => {
    const pal5 = getFloorBattleAtmospherePalette(5);

    for (const layout of LAYOUT_CASES) {
      for (const isBoss of [false, true]) {
        const params = makeParams({
          ...layout.params,
          floor: 5,
          isBoss,
          reducedMotion: true,
        });
        const rec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(rec.ctx, params),
          `${layout.label} isBoss=${isBoss}`,
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);

        // Capture all rendered concentric bell-wave arcs & Boss ellipses spanning the E/W axis
        const concentricRings = rec.paints
          .filter((p) => p.kind === 'stroke' && p.ellipses.length === 1)
          .map((p) => {
            const e = p.ellipses[0]!;
            return {
              style: String(p.style),
              rx: e.rx,
              ry: e.ry,
              halfLw: p.lineWidth * 0.5,
              minX: e.rx - p.lineWidth * 0.5,
              maxX: e.rx + p.lineWidth * 0.5,
              minY: e.ry - p.lineWidth * 0.5,
              maxY: e.ry + p.lineWidth * 0.5,
            };
          });

        // Verify all 3 bell-wave tiers (1.03, 1.1025, 1.18) are present
        const bellWaveRings = concentricRings.filter(
          (r) => r.rx >= params.outerRx * 1.01,
        );
        expect(
          bellWaveRings.some((r) => Math.abs(r.rx - params.outerRx * 1.03) < 1e-3),
          `${layout.label} tier1 @ 1.03*outerRx`,
        ).toBe(true);
        expect(
          bellWaveRings.some((r) => Math.abs(r.rx - params.outerRx * 1.1025) < 1e-3),
          `${layout.label} tier2 @ 1.1025*outerRx`,
        ).toBe(true);
        expect(
          bellWaveRings.some((r) => Math.abs(r.rx - params.outerRx * 1.18) < 1e-3),
          `${layout.label} tier3 @ 1.18*outerRx`,
        ).toBe(true);
        if (isBoss) {
          expect(
            bellWaveRings.some((r) => Math.abs(r.rx - params.outerRx * 1.085) < 1e-3),
            `${layout.label} boss companion @ 1.085*outerRx`,
          ).toBe(true);
        }

        // Capture rendered 5F cardinal harmonic tuning ticks (secondaryStroke segment pass)
        const tickStroke = rec.paints.find(
          (p) =>
            p.kind === 'stroke' &&
            p.style === pal5.secondaryStroke &&
            p.pathSegments.length === 4,
        );
        expect(tickStroke, `${layout.label} isBoss=${isBoss} must draw 4 cardinal tuning ticks`).toBeDefined();

        const ewTicks = tickStroke!.pathSegments.filter(
          (s) =>
            Math.abs(s.y0 - params.daisCy) < 1e-4 &&
            Math.abs(s.y1 - params.daisCy) < 1e-4 &&
            Math.abs(s.x1 - s.x0) > 1,
        );
        const nsTicks = tickStroke!.pathSegments.filter(
          (s) =>
            Math.abs(s.x0 - params.daisCx) < 1e-4 &&
            Math.abs(s.x1 - params.daisCx) < 1e-4 &&
            Math.abs(s.y1 - s.y0) > 1,
        );
        expect(ewTicks.length, `${layout.label} must have 2 E/W tuning ticks`).toBe(2);
        expect(nsTicks.length, `${layout.label} must have 2 N/S tuning ticks`).toBe(2);

        for (const tick of ewTicks) {
          const r0 = Math.abs(tick.x0 - params.daisCx);
          const r1 = Math.abs(tick.x1 - params.daisCx);
          const tickInner = Math.min(r0, r1);
          const tickOuter = Math.max(r0, r1);
          expect(tickOuter).toBeGreaterThan(tickInner);

          for (const ring of bellWaveRings) {
            const disjoint = tickOuter < ring.minX || tickInner > ring.maxX;
            expect(
              disjoint,
              `${layout.label} isBoss=${isBoss} 5F E/W tick [${tickInner.toFixed(2)}, ${tickOuter.toFixed(2)}] overlaps ring rx=${ring.rx.toFixed(2)} [${ring.minX.toFixed(2)}, ${ring.maxX.toFixed(2)}] (${ring.style})`,
            ).toBe(true);
          }
        }

        if (isBoss) {
          const bossCompanion = concentricRings.find(
            (r) =>
              r.style === pal5.bossInnerAccent &&
              Math.abs(r.ry - params.outerRy * 1.13) < 1e-3,
          );
          expect(bossCompanion).toBeDefined();
          for (const tick of nsTicks) {
            const tickOuterY = Math.max(
              Math.abs(tick.y0 - params.daisCy),
              Math.abs(tick.y1 - params.daisCy),
            );
            expect(tickOuterY).toBeLessThan(bossCompanion!.minY);
          }
        }
      }
    }
  });
});

// =============================================================================
// 13. [Audit-d1c1deba][P1-1 / P2-1 / P2-3] Boss Dais Banner/Halo Clearance,
//     Rasterizer Exactness & Hostile Throwing-Getter ctx Safety
// =============================================================================

describe('Art R10 #10: [Audit-d1c1deba] P1-1 Boss dais bounds, P2-1 rasterizer exactness & P2-3 throwing-getter safety', () => {
  const resolveBannerBottomY = (h: number): number =>
    h <= 680 ? h - 252 : h <= 780 ? h - 280 : h - 356;

  it('[P1-1] keeps Boss vertical rings strictly inside Phase I altar (+/-76 @720p), finials clear of Charge Halo (+/-88, lw=3.6), and ALL Boss geometry inside resolveBattleBannerBottomY(h) on 1280x720 & 1024x640', () => {
    const layouts: ReadonlyArray<{
      readonly label: string;
      readonly params: Partial<BattleStageAtmosphereParams>;
      readonly checkAltarDiamonds: boolean;
    }> = [
      {
        label: '1280x720',
        params: {
          width: 1280,
          height: 720,
          daisCx: 605,
          daisCy: 356,
          outerRx: 330,
          outerRy: 62,
          innerRx: 278,
          innerRy: 49,
        },
        checkAltarDiamonds: true,
      },
      {
        label: '1024x640',
        params: {
          width: 1024,
          height: 640,
          daisCx: 492,
          daisCy: 318,
          outerRx: 264,
          outerRy: 54,
          innerRx: 222,
          innerRy: 42,
        },
        checkAltarDiamonds: false,
      },
    ];

    for (const layout of layouts) {
      const bannerBottomY = resolveBannerBottomY(layout.params.height!);

      for (const floor of ALL_FLOORS) {
        const params = makeParams({
          ...layout.params,
          floor,
          isBoss: true,
          reducedMotion: true,
        });
        const pal = getFloorBattleAtmospherePalette(floor);
        const rec = createRecordingCtx();
        expect(drawFloorBattleDaisAtmosphere(rec.ctx, params), `${layout.label} F${floor}`).toBe(
          true,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);

        const isFullEllipse = (e: RecordedEllipse): boolean => e.end - e.start >= Math.PI * 2 - 1e-6;
        const bossAura = rec.paints.find(
          (p) =>
            p.kind === 'stroke' &&
            p.style === pal.bossOuterRim &&
            p.ellipses.length === 1 &&
            isFullEllipse(p.ellipses[0]!),
        );
        const bossCompanion = rec.paints.find(
          (p) =>
            p.kind === 'stroke' &&
            p.style === pal.bossInnerAccent &&
            p.ellipses.length === 1 &&
            isFullEllipse(p.ellipses[0]!),
        );
        const bossFinials = rec.paints.filter(
          (p) =>
            p.kind === 'fill' &&
            p.style === pal.bossFinialFill &&
            p.pathClosed &&
            p.pathPoints.length === 4,
        );
        expect(bossAura, `${layout.label} F${floor} boss aura ring`).toBeDefined();
        expect(bossCompanion, `${layout.label} F${floor} boss companion ring`).toBeDefined();
        expect(bossFinials.length, `${layout.label} F${floor} 4 boss finials`).toBe(4);

        const auraE = bossAura!.ellipses[0]!;
        const compE = bossCompanion!.ellipses[0]!;
        const auraHalfLw = bossAura!.lineWidth * 0.5;
        const compHalfLw = bossCompanion!.lineWidth * 0.5;

        // Preserve Art R8-B horizontal ring radii
        expect(compE.rx).toBeCloseTo(params.outerRx * 1.085, 4);
        expect(auraE.rx).toBeCloseTo(params.outerRx * 1.12, 4);

        // Rings & all finials must stay strictly within resolveBattleBannerBottomY(h)
        expect(
          params.daisCy + compE.ry + compHalfLw,
          `${layout.label} F${floor} companion bottom <= bannerBottomY(${bannerBottomY})`,
        ).toBeLessThanOrEqual(bannerBottomY);
        expect(
          params.daisCy + auraE.ry + auraHalfLw,
          `${layout.label} F${floor} aura bottom <= bannerBottomY(${bannerBottomY})`,
        ).toBeLessThanOrEqual(bannerBottomY);

        for (const finial of bossFinials) {
          for (const pt of finial.pathPoints) {
            expect(
              pt.y,
              `${layout.label} F${floor} finial vertex y=${pt.y.toFixed(2)} <= bannerBottomY(${bannerBottomY})`,
            ).toBeLessThanOrEqual(bannerBottomY);
          }
        }

        if (layout.checkAltarDiamonds) {
          // On 1280x720: Phase I altar diamond apex = +/-76 (lw=1.35 -> [75.325, 76.675]),
          // Phase II altar diamond apex = +/-84 (lw=1.3 -> [83.35, 84.65]),
          // Boss Charge Halo diamond apex = +/-88 (lw=3.6 -> [86.2, 89.8]).
          expect(
            compE.ry + compHalfLw,
            `F${floor} companion vertical outer edge must stay strictly inside Phase I +/-76`,
          ).toBeLessThan(75.325);
          expect(
            auraE.ry + auraHalfLw,
            `F${floor} aura vertical outer edge must stay strictly inside Phase I +/-76`,
          ).toBeLessThan(75.325);

          for (const finial of bossFinials) {
            for (const pt of finial.pathPoints) {
              const dy = Math.abs(pt.y - params.daisCy);
              // Must NEVER collide with Boss Charge Halo diamond apex +/-[86.2, 89.8]
              expect(
                dy,
                `F${floor} finial vertex dy=${dy.toFixed(2)} must stay strictly inside Charge Halo inner edge 86.2`,
              ).toBeLessThan(86.2);
              // Also stay strictly inside Phase II altar stroke inner edge 83.35
              expect(
                dy,
                `F${floor} finial vertex dy=${dy.toFixed(2)} must stay strictly clear of Phase II altar stroke [83.35, 84.65]`,
              ).toBeLessThan(83.35);
            }
          }
        }
      }
    }
  });

  it('[P2-1] evaluates radial stop u=(r-0.08)/0.92 and projected Newton distanceToEllipticalArc accurately', () => {
    // 1. Radial stop s1.offset=0.62 maps to r = 0.08 + 0.62 * 0.92 = 0.6504 (NOT r = 0.62)
    const pal2 = getFloorBattleAtmospherePalette(2);
    const rec = createRecordingCtx();
    expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 2, reducedMotion: true }))).toBe(
      true,
    );
    const washLayer = compileRasterLayers(rec.paints).find((l) => l.isRadialWash)!;
    expect(washLayer).toBeDefined();
    const sp = washLayer.paint.subpaths[0]!;
    expect(sp.kind).toBe('ellipse');
    if (sp.kind === 'ellipse') {
      const s1Expected = parseCanvasColor(pal2.ambientMidFill);
      const sampleAtMidStop = evaluateLayerAtPixel(washLayer, sp.cx + sp.rx * 0.6504, sp.cy);
      expect(sampleAtMidStop).not.toBeNull();
      expect(sampleAtMidStop!.r).toBeCloseTo(s1Expected.r, 3);
      expect(sampleAtMidStop!.g).toBeCloseTo(s1Expected.g, 3);
      expect(sampleAtMidStop!.b).toBeCloseTo(s1Expected.b, 3);
      expect(sampleAtMidStop!.a).toBeCloseTo(s1Expected.a, 4);
    }

    // 2. Eccentric arc distance: point 1px perpendicularly inside t=0.241*pi has affine angle < 0.24*pi
    //    yet true perpendicular distance is ~1.0px (must not early-exit to larger endpoint distance).
    const arc = { cx: 605, cy: 356, rx: 330, ry: 62, start: Math.PI * 0.24, end: Math.PI * 0.76 };
    const tTrue = Math.PI * 0.241;
    const ex = arc.cx + arc.rx * Math.cos(tTrue);
    const ey = arc.cy + arc.ry * Math.sin(tTrue);
    const nx = arc.ry * Math.cos(tTrue);
    const ny = arc.rx * Math.sin(tTrue);
    const nLen = Math.hypot(nx, ny);
    const px = ex - (nx / nLen) * 1.0;
    const py = ey - (ny / nLen) * 1.0;
    const affineAngle = Math.atan2((py - arc.cy) / arc.ry, (px - arc.cx) / arc.rx);
    expect(affineAngle).toBeLessThan(arc.start);
    const endpointDist = Math.hypot(
      px - (arc.cx + arc.rx * Math.cos(arc.start)),
      py - (arc.cy + arc.ry * Math.sin(arc.start)),
    );
    const computedDist = distanceToEllipticalArc(px, py, arc);
    expect(computedDist).toBeCloseTo(1.0, 2);
    expect(computedDist).toBeLessThan(endpointDist - 0.1);

    // 3. comboBestWash tracks max worst-substrate/CVD luminance (NOT max wash alpha):
    //    a lower-alpha brighter mid-stop s1 MUST NOT be skipped in favor of a higher-alpha darker s0.
    const syntheticWashGrad: RecordedGradient = {
      kind: 'radial',
      args: [0, 0, 0.08, 0, 0, 1],
      stops: [
        { offset: 0, color: 'rgba(12, 12, 18, 0.40)' }, // higher alpha, dark
        { offset: 0.62, color: 'rgba(220, 220, 220, 0.20)' }, // lower alpha, bright!
        { offset: 1, color: 'rgba(12, 12, 18, 0)' },
      ],
      addColorStop() {},
    };
    const syntheticPaints: RecordedPaintOp[] = [
      {
        kind: 'fill',
        style: syntheticWashGrad,
        globalAlpha: 1,
        lineWidth: 1,
        dash: [],
        pathCmdCount: 1,
        pathClosed: true,
        pathPoints: [],
        pathSegments: [],
        ellipses: [{ cx: 100, cy: 100, rx: 80, ry: 80, start: 0, end: Math.PI * 2 }],
        subpaths: [{ kind: 'ellipse', cx: 100, cy: 100, rx: 80, ry: 80, start: 0, end: Math.PI * 2 }],
      },
      {
        kind: 'stroke',
        style: 'rgba(100, 100, 120, 0.25)',
        globalAlpha: 1,
        lineWidth: 2,
        dash: [],
        pathCmdCount: 2,
        pathClosed: false,
        pathPoints: [
          { x: 100, y: 100 },
          { x: 165, y: 100 },
        ],
        pathSegments: [{ x0: 100, y0: 100, x1: 165, y1: 100 }],
        ellipses: [],
        subpaths: [
          {
            kind: 'poly',
            pts: [
              { x: 100, y: 100 },
              { x: 165, y: 100 },
            ],
            closed: false,
          },
        ],
      },
    ];
    const syntheticViolations = findMultiLayerLuminanceViolations(
      syntheticPaints,
      [{ name: 'PALETTE.bgAbyss', rgb: rgbFromHex(PALETTE.bgAbyss) }],
      0.045,
    );
    expect(syntheticViolations.length).toBeGreaterThan(0);

    // 4. [Audit-f8541d75][P2-3] srgbToLinearFast interpolated LUT matches exact srgbToLinear within < 1e-6
    for (let i = 0; i <= 2550; i += 1) {
      const c = i * 0.1;
      expect(Math.abs(srgbToLinearFast(c) - srgbToLinear(c))).toBeLessThan(1e-6);
    }
    // Band reject never rejects a point inside maxDist and rejects points far outside
    expect(distanceToEllipticalArc(px, py, arc, 1.05)).toBeCloseTo(1.0, 2);
    expect(distanceToEllipticalArc(arc.cx, arc.cy, arc, 2.0)).toBe(Number.POSITIVE_INFINITY);
  });

  it('[P2-3] degrades cleanly with 0 throws and saveDepth===0 when ctx properties have hostile throwing getters (save, setLineDash, ellipse)', () => {
    // 1. Throwing `save` getter: entry guard and draw call return false with 0 throws
    const hostileSaveRec = createRecordingCtx();
    Object.defineProperty(hostileSaveRec.ctx, 'save', {
      configurable: true,
      get() {
        throw new Error('Hostile save getter');
      },
    });
    expect(() => hasBattleAtmosphereDrawPrimitives(hostileSaveRec.ctx)).not.toThrow();
    expect(hasBattleAtmosphereDrawPrimitives(hostileSaveRec.ctx)).toBe(false);
    expect(() =>
      drawFloorBattleDaisAtmosphere(hostileSaveRec.ctx, makeParams({ floor: 3, isBoss: true })),
    ).not.toThrow();
    expect(
      drawFloorBattleDaisAtmosphere(hostileSaveRec.ctx, makeParams({ floor: 3, isBoss: true })),
    ).toBe(false);
    expect(hostileSaveRec.getSaveCalls()).toBe(0);
    expect(hostileSaveRec.getSaveDepth()).toBe(0);

    // 2. Throwing `setLineDash` getter: degrades cleanly across all 5 floors + Boss and never masks mid-draw errors in finally
    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      Object.defineProperty(rec.ctx, 'setLineDash', {
        configurable: true,
        get() {
          throw new Error('Hostile setLineDash getter');
        },
      });
      expect(() =>
        drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor, isBoss: true })),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
    }

    // Throwing `setLineDash` getter + mid-dashed-stroke throw on 2F/3F/5F: original error propagates cleanly, saveDepth === 0
    for (const spec of [
      { floor: 2 as FloorNumber, atCall: 7 },
      { floor: 3 as FloorNumber, atCall: 3 },
      { floor: 5 as FloorNumber, atCall: 3 },
    ]) {
      const rec = createRecordingCtx({ throwOnOp: { op: 'stroke', atCall: spec.atCall } });
      Object.defineProperty(rec.ctx, 'setLineDash', {
        configurable: true,
        get() {
          throw new Error('Hostile setLineDash getter');
        },
      });
      expect(() =>
        drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: spec.floor, isBoss: true })),
      ).toThrow(/Injected mid-draw failure/);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 3. Throwing `ellipse` getter: falls back cleanly to save/translate/scale/arc/restore across all 5 floors + Boss
    for (const floor of ALL_FLOORS) {
      const rec = createRecordingCtx();
      Object.defineProperty(rec.ctx, 'ellipse', {
        configurable: true,
        get() {
          throw new Error('Hostile ellipse getter');
        },
      });
      let ok = false;
      expect(() => {
        ok = drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor, isBoss: true }));
      }).not.toThrow();
      expect(ok, `F${floor} throwing ellipse getter must degrade cleanly`).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);
      expect(rec.opCounts.arc ?? 0).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// 14. [R102-3][P2] Per-Context & Global Ambient Dais Wash Cache Disposal
// =============================================================================

describe('Art R10 #11: [R102-3][P2] Per-context & global ambient dais wash cache disposal (disposeBattleStageAtmosphereCaches)', () => {
  it('disposeBattleStageAtmosphereCaches(ctxA) clears ctxA slot array and resets ctxA 5-failure circuit breaker while leaving ctxB cached and latched siblings untouched', () => {
    const recA = createRecordingCtx();
    const recB = createRecordingCtx();

    // Warm both contexts across two floors and confirm caching
    for (let i = 0; i < 2; i += 1) {
      expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 1, elapsedSec: i }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 3, elapsedSec: i }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 1, elapsedSec: i }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 3, elapsedSec: i }))).toBe(true);
    }
    expect(recA.opCounts.createRadialGradient).toBe(2);
    expect(recB.opCounts.createRadialGradient).toBe(2);
    const prevGradA1 = recA.gradients[0]!;
    const prevGradB1 = recB.gradients[0]!;

    // Per-context disposal clears ctxA's inner 5-slot gradient array before deleting ctxA
    const arrayFillSpy = vi.spyOn(Array.prototype, 'fill');
    try {
      disposeBattleStageAtmosphereCaches(recA.ctx);
      expect(arrayFillSpy).toHaveBeenCalledTimes(1);
      expect(arrayFillSpy).toHaveBeenCalledWith(undefined);
    } finally {
      arrayFillSpy.mockRestore();
    }

    // ctxA must rebuild fresh gradients for both floors and re-cache them
    const paintStartA = recA.paints.length;
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 1 }))).toBe(true);
    const rebuiltWashA1 = recA.paints.slice(paintStartA).find((p) => p.kind === 'fill');
    expect(rebuiltWashA1).toBeDefined();
    expect(isRecordedGradient(rebuiltWashA1!.style)).toBe(true);
    expect(rebuiltWashA1!.style).not.toBe(prevGradA1);
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(recA.opCounts.createRadialGradient).toBe(4);
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(recA.opCounts.createRadialGradient).toBe(4);

    // ctxB must remain completely untouched with 0 new createRadialGradient calls
    const paintStartB = recB.paints.length;
    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(recB.opCounts.createRadialGradient).toBe(2);
    const keptWashB1 = recB.paints.slice(paintStartB).find((p) => p.kind === 'fill');
    expect(keptWashB1?.style).toBe(prevGradB1);

    // Per-context disposal also resets ctxA's 5-failure circuit breaker without touching ctxB's latch
    const pal2 = getFloorBattleAtmospherePalette(2);
    let failA = true;
    let failB = true;
    const latchRecA = createRecordingCtx({ shouldThrowOnRadialGradient: () => failA });
    const latchRecB = createRecordingCtx({ shouldThrowOnRadialGradient: () => failB });

    for (let i = 0; i < 6; i += 1) {
      expect(drawFloorBattleDaisAtmosphere(latchRecA.ctx, makeParams({ floor: 2 }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(latchRecB.ctx, makeParams({ floor: 2 }))).toBe(true);
    }
    expect(latchRecA.opCounts.createRadialGradient).toBe(5);
    expect(latchRecB.opCounts.createRadialGradient).toBe(5);

    // Simulate context restore on both; without disposal both stay latched at 5
    failA = false;
    failB = false;
    expect(drawFloorBattleDaisAtmosphere(latchRecA.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(latchRecB.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(latchRecA.opCounts.createRadialGradient).toBe(5);
    expect(latchRecB.opCounts.createRadialGradient).toBe(5);

    // Disposing only latchRecA clears its failure latch so next draw rebuilds cleanly
    disposeBattleStageAtmosphereCaches(latchRecA.ctx);
    const recoverStartA = latchRecA.paints.length;
    expect(drawFloorBattleDaisAtmosphere(latchRecA.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(latchRecA.opCounts.createRadialGradient).toBe(6);
    const recoveredWashA = latchRecA.paints.slice(recoverStartA).find((p) => p.kind === 'fill');
    expect(isRecordedGradient(recoveredWashA?.style)).toBe(true);
    expect(recoveredWashA?.style).toBe(latchRecA.gradients[0]);
    // Subsequent draw re-hits the newly cached gradient
    expect(drawFloorBattleDaisAtmosphere(latchRecA.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(latchRecA.opCounts.createRadialGradient).toBe(6);

    // Sibling latchRecB remains latched on fallback and recB remains cached
    const stillLatchedStartB = latchRecB.paints.length;
    expect(drawFloorBattleDaisAtmosphere(latchRecB.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(latchRecB.opCounts.createRadialGradient).toBe(5);
    const stillFallbackB = latchRecB.paints.slice(stillLatchedStartB).find((p) => p.kind === 'fill');
    expect(stillFallbackB?.style).toBe(pal2.ambientFallbackFill);

    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(recB.opCounts.createRadialGradient).toBe(2);

    expect(recA.getSaveDepth()).toBe(0);
    expect(recB.getSaveDepth()).toBe(0);
    expect(latchRecA.getSaveDepth()).toBe(0);
    expect(latchRecB.getSaveDepth()).toBe(0);
    expect(recA.getNonFiniteArgs()).toEqual([]);
    expect(recB.getNonFiniteArgs()).toEqual([]);
  });

  it('disposeBattleStageAtmosphereCaches() with no args and with null clears all contexts caches and failure latches globally', () => {
    const recA = createRecordingCtx();
    const recB = createRecordingCtx();
    let failA = true;
    let failB = true;
    const latchRecA = createRecordingCtx({ shouldThrowOnRadialGradient: () => failA });
    const latchRecB = createRecordingCtx({ shouldThrowOnRadialGradient: () => failB });

    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 5 }))).toBe(true);
    expect(recA.opCounts.createRadialGradient).toBe(1);
    expect(recB.opCounts.createRadialGradient).toBe(1);

    for (let i = 0; i < 6; i += 1) {
      expect(drawFloorBattleDaisAtmosphere(latchRecA.ctx, makeParams({ floor: 4 }))).toBe(true);
      expect(drawFloorBattleDaisAtmosphere(latchRecB.ctx, makeParams({ floor: 5 }))).toBe(true);
    }
    expect(latchRecA.opCounts.createRadialGradient).toBe(5);
    expect(latchRecB.opCounts.createRadialGradient).toBe(5);

    failA = false;
    failB = false;

    // Global reset (undefined / no args) releases both healthy caches and both failure latches
    disposeBattleStageAtmosphereCaches();

    const startLatchA = latchRecA.paints.length;
    const startLatchB = latchRecB.paints.length;
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 5 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(latchRecA.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(latchRecB.ctx, makeParams({ floor: 5 }))).toBe(true);

    expect(recA.opCounts.createRadialGradient).toBe(2);
    expect(recB.opCounts.createRadialGradient).toBe(2);
    expect(latchRecA.opCounts.createRadialGradient).toBe(6);
    expect(latchRecB.opCounts.createRadialGradient).toBe(6);
    expect(isRecordedGradient(latchRecA.paints.slice(startLatchA).find((p) => p.kind === 'fill')?.style)).toBe(true);
    expect(isRecordedGradient(latchRecB.paints.slice(startLatchB).find((p) => p.kind === 'fill')?.style)).toBe(true);

    // Subsequent draws hit newly populated caches (0 extra createRadialGradient calls)
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 5 }))).toBe(true);
    expect(recA.opCounts.createRadialGradient).toBe(2);
    expect(recB.opCounts.createRadialGradient).toBe(2);

    // Global reset with explicit null also releases all cached gradients and failure latches
    let failNull = true;
    const latchNullRec = createRecordingCtx({ shouldThrowOnRadialGradient: () => failNull });
    for (let i = 0; i < 6; i += 1) {
      expect(drawFloorBattleDaisAtmosphere(latchNullRec.ctx, makeParams({ floor: 1 }))).toBe(true);
    }
    expect(latchNullRec.opCounts.createRadialGradient).toBe(5);
    failNull = false;

    disposeBattleStageAtmosphereCaches(null);

    const startLatchNull = latchNullRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(recA.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(recB.ctx, makeParams({ floor: 5 }))).toBe(true);
    expect(drawFloorBattleDaisAtmosphere(latchNullRec.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(recA.opCounts.createRadialGradient).toBe(3);
    expect(recB.opCounts.createRadialGradient).toBe(3);
    expect(latchNullRec.opCounts.createRadialGradient).toBe(6);
    expect(isRecordedGradient(latchNullRec.paints.slice(startLatchNull).find((p) => p.kind === 'fill')?.style)).toBe(true);

    expect(recA.getSaveDepth()).toBe(0);
    expect(recB.getSaveDepth()).toBe(0);
    expect(latchRecA.getSaveDepth()).toBe(0);
    expect(latchRecB.getSaveDepth()).toBe(0);
    expect(latchNullRec.getSaveDepth()).toBe(0);
  });

  it('disposeBattleStageAtmosphereCaches never throws on primitives or hostile/revoked proxies and preserves healthy caches', () => {
    const healthyRec = createRecordingCtx();
    expect(drawFloorBattleDaisAtmosphere(healthyRec.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(healthyRec.opCounts.createRadialGradient).toBe(1);
    const healthyGrad = healthyRec.gradients[0]!;

    const throwingProxy = new Proxy(
      {},
      {
        get() {
          throw new Error('hostile proxy get');
        },
        has() {
          throw new Error('hostile proxy has');
        },
        getPrototypeOf() {
          throw new Error('hostile proxy proto');
        },
      },
    );
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();

    const invalidInputs: readonly unknown[] = [
      42,
      'bad',
      true,
      false,
      Symbol('hostile'),
      Symbol.for('x'),
      throwingProxy,
      revocable.proxy,
    ];

    for (const invalid of invalidInputs) {
      expect(() =>
        disposeBattleStageAtmosphereCaches(invalid as unknown as CanvasRenderingContext2D),
      ).not.toThrow();
    }

    // Healthy cache must remain completely intact after primitive & hostile proxy calls
    const paintStart = healthyRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(healthyRec.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(healthyRec.opCounts.createRadialGradient).toBe(1);
    expect(healthyRec.paints.slice(paintStart).find((p) => p.kind === 'fill')?.style).toBe(healthyGrad);

    // undefined and null never throw and cleanly perform global reset
    expect(() => disposeBattleStageAtmosphereCaches(undefined)).not.toThrow();
    expect(drawFloorBattleDaisAtmosphere(healthyRec.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(healthyRec.opCounts.createRadialGradient).toBe(2);

    expect(() => disposeBattleStageAtmosphereCaches(null)).not.toThrow();
    expect(drawFloorBattleDaisAtmosphere(healthyRec.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(healthyRec.opCounts.createRadialGradient).toBe(3);
    expect(healthyRec.getSaveDepth()).toBe(0);
  });

  it('[Audit-f8541d75][P2-2] guards against re-entrant disposal inside createRadialGradient & addColorStop via cache epoch so stale handles or failures are never written back', () => {
    // 1. Re-entrant per-ctx disposal during createRadialGradient on cold ctx AND on pre-warmed ctx (with existingSlots)
    for (const prewarmOtherFloor of [false, true]) {
      const rec = createRecordingCtx();
      const origCreate = rec.ctx.createRadialGradient.bind(rec.ctx);
      let triggerReentrantDispose = false;
      rec.ctx.createRadialGradient = (...args) => {
        if (triggerReentrantDispose) {
          triggerReentrantDispose = false;
          disposeBattleStageAtmosphereCaches(rec.ctx);
        }
        return origCreate(...args);
      };

      if (prewarmOtherFloor) {
        // Populate existingSlots with floor 1 first
        expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 1 }))).toBe(true);
        expect(rec.opCounts.createRadialGradient).toBe(1);
      }

      const callsBefore = rec.opCounts.createRadialGradient ?? 0;
      triggerReentrantDispose = true;
      const paintStartReentrant = rec.paints.length;
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 3 }))).toBe(true);
      expect(rec.opCounts.createRadialGradient).toBe(callsBefore + 1);
      const staleGrad = rec.paints.slice(paintStartReentrant).find((p) => p.kind === 'fill')?.style;
      expect(isRecordedGradient(staleGrad)).toBe(true);

      // Next draw on floor 3 MUST NOT hit the stale pre-disposal handle — must allocate & cache a fresh gradient
      const paintStartFresh = rec.paints.length;
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 3 }))).toBe(true);
      expect(
        rec.opCounts.createRadialGradient,
        `prewarm=${prewarmOtherFloor}: stale handle from re-entrant createRadialGradient must not be cached`,
      ).toBe(callsBefore + 2);
      const freshGrad = rec.paints.slice(paintStartFresh).find((p) => p.kind === 'fill')?.style;
      expect(isRecordedGradient(freshGrad)).toBe(true);
      expect(freshGrad).not.toBe(staleGrad);

      // Subsequent draw hits the newly cached fresh gradient (0 extra createRadialGradient calls)
      const paintStartCached = rec.paints.length;
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 3 }))).toBe(true);
      expect(rec.opCounts.createRadialGradient).toBe(callsBefore + 2);
      expect(rec.paints.slice(paintStartCached).find((p) => p.kind === 'fill')?.style).toBe(freshGrad);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 2. Re-entrant global disposal inside addColorStop never caches the stale handle
    const stopRec = createRecordingCtx();
    const origStopCreate = stopRec.ctx.createRadialGradient.bind(stopRec.ctx);
    let triggerStopDispose = true;
    stopRec.ctx.createRadialGradient = (...args) => {
      const grad = origStopCreate(...args);
      if (triggerStopDispose) {
        triggerStopDispose = false;
        const origAddStop = grad.addColorStop.bind(grad);
        let stopCount = 0;
        grad.addColorStop = (offset, color) => {
          stopCount += 1;
          if (stopCount === 2) {
            disposeBattleStageAtmosphereCaches();
          }
          origAddStop(offset, color);
        };
      }
      return grad;
    };

    const stopStart1 = stopRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(stopRec.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(stopRec.opCounts.createRadialGradient).toBe(1);
    const staleStopGrad = stopRec.paints.slice(stopStart1).find((p) => p.kind === 'fill')?.style;
    expect(isRecordedGradient(staleStopGrad)).toBe(true);

    const stopStart2 = stopRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(stopRec.ctx, makeParams({ floor: 2 }))).toBe(true);
    expect(stopRec.opCounts.createRadialGradient).toBe(2);
    const freshStopGrad = stopRec.paints.slice(stopStart2).find((p) => p.kind === 'fill')?.style;
    expect(freshStopGrad).not.toBe(staleStopGrad);

    // 3. Re-entrant disposal inside a throwing 5th createRadialGradient must not write back a stale failure latch
    const failRec = createRecordingCtx();
    const origFailCreate = failRec.ctx.createRadialGradient.bind(failRec.ctx);
    let failCount = 0;
    failRec.ctx.createRadialGradient = (...args) => {
      failCount += 1;
      if (failCount <= 4) {
        throw new Error(`Transient failure #${failCount}`);
      }
      if (failCount === 5) {
        // Dispose mid-call before throwing; stale failure must not poison the fresh post-dispose latch
        disposeBattleStageAtmosphereCaches(failRec.ctx);
        throw new Error('Failure during re-entrant dispose');
      }
      return origFailCreate(...args);
    };
    for (let i = 0; i < 5; i += 1) {
      expect(drawFloorBattleDaisAtmosphere(failRec.ctx, makeParams({ floor: 4 }))).toBe(true);
    }
    expect(failCount).toBe(5);
    // 6th call succeeds and must NOT be blocked by a stale 5-failure latch
    const recoverStart = failRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(failRec.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(failCount).toBe(6);
    expect(isRecordedGradient(failRec.paints.slice(recoverStart).find((p) => p.kind === 'fill')?.style)).toBe(
      true,
    );
    expect(failRec.getSaveDepth()).toBe(0);
  });

  it('[Audit-c721e482][P1-5] preserves inner cross-floor cached gradient slot on same-ctx re-entrant draw inside createRadialGradient without dispose', () => {
    const rec = createRecordingCtx();
    const pal1 = getFloorBattleAtmospherePalette(1);
    const pal2 = getFloorBattleAtmospherePalette(2);
    const origCreate = rec.ctx.createRadialGradient.bind(rec.ctx);
    let triggeredReentrant = false;

    rec.ctx.createRadialGradient = (...args) => {
      if (!triggeredReentrant) {
        triggeredReentrant = true;
        // Re-entrantly draw Floor 2 on the same cold ctx without disposing caches
        expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 2 }))).toBe(true);
      }
      return origCreate(...args);
    };

    expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 1 }))).toBe(true);
    expect(triggeredReentrant).toBe(true);
    expect(rec.opCounts.createRadialGradient).toBe(2);
    expect(rec.gradients).toHaveLength(2);
    expect(rec.getSaveDepth()).toBe(0);

    const innerFloor2Grad = rec.gradients[0]!;
    const outerFloor1Grad = rec.gradients[1]!;
    expect(innerFloor2Grad.stops[0]?.color).toBe(pal2.ambientInnerFill);
    expect(outerFloor1Grad.stops[0]?.color).toBe(pal1.ambientInnerFill);

    // Re-drawing BOTH Floor 1 and Floor 2 must hit cache with 0 additional createRadialGradient calls
    const paintStart1 = rec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 1 }))).toBe(true);
    const cachedWash1 = rec.paints.slice(paintStart1).find((p) => p.kind === 'fill')?.style;
    expect(cachedWash1).toBe(outerFloor1Grad);

    const paintStart2 = rec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(rec.ctx, makeParams({ floor: 2 }))).toBe(true);
    const cachedWash2 = rec.paints.slice(paintStart2).find((p) => p.kind === 'fill')?.style;
    expect(rec.opCounts.createRadialGradient).toBe(2);
    expect(cachedWash2).toBe(innerFloor2Grad);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.getNonFiniteArgs()).toEqual([]);

    // Same guarantee when re-entrancy occurs inside addColorStop on a cold ctx
    const stopRec = createRecordingCtx();
    const pal3 = getFloorBattleAtmospherePalette(3);
    const pal4 = getFloorBattleAtmospherePalette(4);
    const origStopCreate = stopRec.ctx.createRadialGradient.bind(stopRec.ctx);
    let triggeredStopReentrant = false;

    stopRec.ctx.createRadialGradient = (...args) => {
      const grad = origStopCreate(...args);
      if (!triggeredStopReentrant) {
        const origAddStop = grad.addColorStop.bind(grad);
        grad.addColorStop = (offset, color) => {
          if (!triggeredStopReentrant) {
            triggeredStopReentrant = true;
            expect(drawFloorBattleDaisAtmosphere(stopRec.ctx, makeParams({ floor: 4 }))).toBe(true);
          }
          origAddStop(offset, color);
        };
      }
      return grad;
    };

    expect(drawFloorBattleDaisAtmosphere(stopRec.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(triggeredStopReentrant).toBe(true);
    expect(stopRec.opCounts.createRadialGradient).toBe(2);
    const outerFloor3Grad = stopRec.gradients[0]!;
    const innerFloor4Grad = stopRec.gradients[1]!;
    expect(outerFloor3Grad.stops[0]?.color).toBe(pal3.ambientInnerFill);
    expect(innerFloor4Grad.stops[0]?.color).toBe(pal4.ambientInnerFill);

    const stopPaintStart3 = stopRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(stopRec.ctx, makeParams({ floor: 3 }))).toBe(true);
    expect(stopRec.paints.slice(stopPaintStart3).find((p) => p.kind === 'fill')?.style).toBe(
      outerFloor3Grad,
    );
    const stopPaintStart4 = stopRec.paints.length;
    expect(drawFloorBattleDaisAtmosphere(stopRec.ctx, makeParams({ floor: 4 }))).toBe(true);
    expect(stopRec.paints.slice(stopPaintStart4).find((p) => p.kind === 'fill')?.style).toBe(
      innerFloor4Grad,
    );
    expect(stopRec.opCounts.createRadialGradient).toBe(2);
    expect(stopRec.getSaveDepth()).toBe(0);
    expect(stopRec.getNonFiniteArgs()).toEqual([]);
  });
});

// =============================================================================
// 15. Stage 7 R16C Live-16801 Boss Finial AA & Phase I E/W Tick Clearance
// =============================================================================

describe('Art R10 #12: Stage 7 R16C live-16801 Boss finial AA & Phase I E/W tick clearance', () => {
  const resolveBannerBottomY = (h: number): number =>
    h <= 680 ? h - 252 : h <= 780 ? h - 280 : h - 356;

  function polygonCentroid(
    pts: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  ): { readonly x: number; readonly y: number } {
    let sx = 0;
    let sy = 0;
    for (const pt of pts) {
      sx += pt.x;
      sy += pt.y;
    }
    return { x: sx / pts.length, y: sy / pts.length };
  }

  function diamondVertices(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
  ): ReadonlyArray<{ readonly x: number; readonly y: number }> {
    return [
      { x: cx, y: cy - ry },
      { x: cx + rx, y: cy },
      { x: cx, y: cy + ry },
      { x: cx - rx, y: cy },
    ];
  }

  function minDistPointToClosedPoly(
    px: number,
    py: number,
    poly: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  ): number {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < poly.length; i += 1) {
      const d = distanceToSegment(px, py, poly[i]!, poly[(i + 1) % poly.length]!);
      if (d < best) best = d;
    }
    return best;
  }

  it('gives Boss N/S finials >= 0.5px AA clearance from Phase II diamond (83.35) & disjoint apex rows while honoring Art R10 #7 (|center.y - 356| >= 81) and clearing Phase I / Charge Halo / banner', () => {
    const cx = 605;
    const cy = 356;
    const bannerBottomY = resolveBannerBottomY(720);
    const phase1Diamond = diamondVertices(cx, cy, 368, 76);
    const phase2Diamond = diamondVertices(cx, cy, 396, 84);
    const chargeHaloDiamond = diamondVertices(cx, cy, 412, 88);
    // ExploreScene.ts Phase I N/S cardinal vertex brackets: cx +/- 8 at cy +/- 76, lw = 1.35
    const phase1NsBracketOuterDy = 76 + 1.35 * 0.5;
    // ExploreScene.ts Phase II diamond apex inner stroke edge: 84 - 1.3/2 = 83.35 (angled: ~83.336)
    const phase2ApexInnerDy = 84 - 1.3 * 0.5;
    const phase2HalfLw = 1.3 * 0.5;
    const phase1HalfLw = 1.35 * 0.5;
    const chargeHalfLw = 3.6 * 0.5;

    for (const floor of ALL_FLOORS) {
      const pal = getFloorBattleAtmospherePalette(floor);
      const rec = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams({ floor, isBoss: true, reducedMotion: true }),
        ),
        `F${floor} 1280x720`,
      ).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      const finials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4,
      );
      expect(finials.length).toBe(4);

      const nsFinials = finials.filter(
        (f) => Math.abs(polygonCentroid(f.pathPoints).x - cx) < 1e-6,
      );
      expect(nsFinials.length).toBe(2);

      for (const finial of nsFinials) {
        const center = polygonCentroid(finial.pathPoints);
        // Must continue to honor Art R10 #7 exact contract
        expect(
          Math.abs(center.y - cy),
          `F${floor} N/S finial center must remain >= 81`,
        ).toBeGreaterThanOrEqual(81);

        const dys = finial.pathPoints.map((pt) => Math.abs(pt.y - cy));
        const innerDy = Math.min(...dys);
        const outerDy = Math.max(...dys);

        // Clean inner gap from Phase I N/S vertex bracket (76.675)
        expect(
          innerDy - phase1NsBracketOuterDy,
          `F${floor} N/S finial inner tip (${innerDy.toFixed(3)}) must clear Phase I bracket (${phase1NsBracketOuterDy.toFixed(3)}) by >= 1.5px`,
        ).toBeGreaterThanOrEqual(1.5);

        // Clean outer AA gap from Phase II inner stroke (83.35) — prevents Chromium 5x AA tip kiss
        expect(
          phase2ApexInnerDy - outerDy,
          `F${floor} N/S finial outer tip (${outerDy.toFixed(3)}) must clear Phase II inner stroke (${phase2ApexInnerDy.toFixed(3)}) by >= 0.5px`,
        ).toBeGreaterThanOrEqual(0.5);

        // Disjoint integer pixel rows at apex: South tip < 439.0 (Phase II row 439), North tip > 273.0 (Phase II row 272)
        if (center.y > cy) {
          const southTipY = Math.max(...finial.pathPoints.map((pt) => pt.y));
          expect(southTipY, `F${floor} South finial tip must clear Phase II pixel row 439`).toBeLessThan(439);
          expect(southTipY, `F${floor} South finial tip must stay inside bannerBottomY=${bannerBottomY}`).toBeLessThanOrEqual(bannerBottomY);
        } else {
          const northTipY = Math.min(...finial.pathPoints.map((pt) => pt.y));
          expect(northTipY, `F${floor} North finial tip must clear Phase II pixel row 272`).toBeGreaterThan(273);
        }

        // Zero overlap across every vertex and edge sample vs Phase I, Phase II, and Charge Halo diamonds
        for (let i = 0; i < finial.pathPoints.length; i += 1) {
          const a = finial.pathPoints[i]!;
          const b = finial.pathPoints[(i + 1) % finial.pathPoints.length]!;
          for (let s = 0; s <= 4; s += 1) {
            const t = s / 4;
            const px = a.x + (b.x - a.x) * t;
            const py = a.y + (b.y - a.y) * t;
            expect(
              minDistPointToClosedPoly(px, py, phase1Diamond) - phase1HalfLw,
              `F${floor} N/S finial edge clears Phase I diamond`,
            ).toBeGreaterThanOrEqual(1.5);
            expect(
              minDistPointToClosedPoly(px, py, phase2Diamond) - phase2HalfLw,
              `F${floor} N/S finial edge clears Phase II diamond by >= 0.5px`,
            ).toBeGreaterThanOrEqual(0.5);
            expect(
              minDistPointToClosedPoly(px, py, chargeHaloDiamond) - chargeHalfLw,
              `F${floor} N/S finial edge clears Charge Halo diamond`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }
      }
    }
  });

  it('seats Boss E/W finials cleanly clear of ExploreScene Phase I horizontal ticks (dx <= 374), Boss aura ring, 5F tier3Rx inner edge, Phase II & Charge Halo across 1280x720 & 1024x640', () => {
    const layouts: ReadonlyArray<{
      readonly label: string;
      readonly params: Partial<BattleStageAtmosphereParams>;
      readonly checkExploreAltar: boolean;
    }> = [
      {
        label: '1280x720',
        params: {
          width: 1280,
          height: 720,
          daisCx: 605,
          daisCy: 356,
          outerRx: 330,
          outerRy: 62,
          innerRx: 278,
          innerRy: 49,
        },
        checkExploreAltar: true,
      },
      {
        label: '1024x640',
        params: {
          width: 1024,
          height: 640,
          daisCx: 492,
          daisCy: 318,
          outerRx: 264,
          outerRy: 54,
          innerRx: 222,
          innerRy: 42,
        },
        checkExploreAltar: false,
      },
    ];

    for (const layout of layouts) {
      const bannerBottomY = resolveBannerBottomY(layout.params.height!);

      for (const floor of ALL_FLOORS) {
        const params = makeParams({
          ...layout.params,
          floor,
          isBoss: true,
          reducedMotion: true,
        });
        const pal = getFloorBattleAtmospherePalette(floor);
        const rec = createRecordingCtx();
        expect(drawFloorBattleDaisAtmosphere(rec.ctx, params), `${layout.label} F${floor}`).toBe(
          true,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);

        const finials = rec.paints.filter(
          (p) =>
            p.kind === 'fill' &&
            p.style === pal.bossFinialFill &&
            p.pathClosed &&
            p.pathPoints.length === 4,
        );
        expect(finials.length).toBe(4);

        const ewFinials = finials.filter(
          (f) => Math.abs(polygonCentroid(f.pathPoints).y - params.daisCy) < 1e-6,
        );
        expect(ewFinials.length).toBe(2);
        expect(ewFinials.some((f) => polygonCentroid(f.pathPoints).x < params.daisCx)).toBe(true);
        expect(ewFinials.some((f) => polygonCentroid(f.pathPoints).x > params.daisCx)).toBe(true);

        const bossAura = rec.paints.find(
          (p) =>
            p.kind === 'stroke' &&
            p.style === pal.bossOuterRim &&
            p.ellipses.length === 1,
        );
        expect(bossAura).toBeDefined();
        const auraOuterRasterX =
          bossAura!.ellipses[0]!.rx + bossAura!.lineWidth * 0.5 + 0.35;

        // 5F tier3Rx resonant wave inner edge (both geometric & rasterizer AA inner edge)
        const expectedTier3Rx = params.outerRx * 1.18;
        let tier3RasterInnerX = expectedTier3Rx - (1.65 * 0.5 + 0.35);
        if (floor === 5) {
          const tier3Stroke = rec.paints.find(
            (p) =>
              p.kind === 'stroke' &&
              p.ellipses.length === 1 &&
              Math.abs(p.ellipses[0]!.rx - expectedTier3Rx) < 1e-3,
          );
          expect(tier3Stroke, `${layout.label} 5F tier3Rx stroke`).toBeDefined();
          tier3RasterInnerX =
            tier3Stroke!.ellipses[0]!.rx - (tier3Stroke!.lineWidth * 0.5 + 0.35);
        }

        for (const finial of ewFinials) {
          const dxs = finial.pathPoints.map((pt) => Math.abs(pt.x - params.daisCx));
          const innerDx = Math.min(...dxs);
          const outerDx = Math.max(...dxs);

          // Strictly clear of Boss aura ring rasterizer outer edge
          expect(
            innerDx,
            `${layout.label} F${floor} E/W finial inner tip (${innerDx.toFixed(3)}) must clear Boss aura outer (${auraOuterRasterX.toFixed(3)})`,
          ).toBeGreaterThan(auraOuterRasterX + 1.0);

          // Strictly clear of 5F tier3Rx rasterizer AA inner edge with >= 1.0px margin
          expect(
            tier3RasterInnerX - outerDx,
            `${layout.label} F${floor} E/W finial outer tip (${outerDx.toFixed(3)}) must clear 5F tier3Rx AA inner edge (${tier3RasterInnerX.toFixed(3)}) by >= 1.0px`,
          ).toBeGreaterThanOrEqual(1.0);

          // Within canvas horizontal bounds and resolveBattleBannerBottomY
          for (const pt of finial.pathPoints) {
            expect(pt.x).toBeGreaterThan(0);
            expect(pt.x).toBeLessThan(params.width);
            expect(pt.y).toBeLessThanOrEqual(bannerBottomY);
          }

          if (layout.checkExploreAltar) {
            // ExploreScene.ts Phase I E/W horizontal vertex brackets: dx in [362, 374], lw = 1.35
            const phase1TickOuterX = 374.0;
            const phase1TickRoundCapOuterX = 374.0 + 1.35 * 0.5;
            expect(
              innerDx - phase1TickOuterX,
              `F${floor} E/W finial inner tip (${innerDx.toFixed(3)}) must clear Phase I E/W tick (374.0) by >= 1.0px`,
            ).toBeGreaterThanOrEqual(1.0);
            expect(
              innerDx,
              `F${floor} E/W finial inner tip (${innerDx.toFixed(3)}) must even clear round-cap Phase I tick (${phase1TickRoundCapOuterX.toFixed(3)})`,
            ).toBeGreaterThan(phase1TickRoundCapOuterX + 0.5);

            // Zero pixel overlap with Phase I tick segments [cx-374..cx-362] & [cx+362..cx+374]
            const westTickA = { x: params.daisCx - 374, y: params.daisCy };
            const westTickB = { x: params.daisCx - 362, y: params.daisCy };
            const eastTickA = { x: params.daisCx + 362, y: params.daisCy };
            const eastTickB = { x: params.daisCx + 374, y: params.daisCy };
            for (const pt of finial.pathPoints) {
              expect(
                Math.min(
                  distanceToSegment(pt.x, pt.y, westTickA, westTickB),
                  distanceToSegment(pt.x, pt.y, eastTickA, eastTickB),
                ),
                `F${floor} E/W finial vertex clears Phase I horizontal tick segment`,
              ).toBeGreaterThan(1.35 * 0.5 + 0.5);
            }
            expect(pointInPolygon(westTickA.x, westTickA.y, finial.pathPoints)).toBe(false);
            expect(pointInPolygon(eastTickB.x, eastTickB.y, finial.pathPoints)).toBe(false);

            // Strictly clear of Phase II outer diamond (396, lw=1.3 -> 395.35) & Charge Halo (412, lw=3.6 -> 410.2)
            expect(outerDx).toBeLessThan(396 - 1.3 * 0.5 - 2.0);
            expect(outerDx).toBeLessThan(412 - 3.6 * 0.5 - 2.0);
          }
        }
      }
    }
  });

  it('[Audit-f8541d75][P1-2] clamps Boss N/S finial offset monotonically down to minFinOffsetY when bannerHeadroom shrinks (1024x640 daisCy=319, 360x640, 800x600, 100x100)', () => {
    const measureNsFinial = (overrides: Partial<BattleStageAtmosphereParams>) => {
      const params = makeParams({ floor: 3, isBoss: true, reducedMotion: true, ...overrides });
      const pal = getFloorBattleAtmospherePalette(params.floor);
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, params)).toBe(true);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getNonFiniteArgs()).toEqual([]);

      const bossAura = rec.paints.find(
        (p) => p.kind === 'stroke' && p.style === pal.bossOuterRim && p.ellipses.length === 1,
      )!;
      expect(bossAura).toBeDefined();
      const auraRy = bossAura.ellipses[0]!.ry;

      const nsFinials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4 &&
          Math.abs(polygonCentroid(p.pathPoints).x - params.daisCx) < 1e-6,
      );
      expect(nsFinials.length).toBe(2);
      const south = nsFinials.find((f) => polygonCentroid(f.pathPoints).y > params.daisCy)!;
      expect(south).toBeDefined();
      const centerDy = Math.abs(polygonCentroid(south.pathPoints).y - params.daisCy);
      const dys = south.pathPoints.map((pt) => Math.abs(pt.y - params.daisCy));
      const finRy = (Math.max(...dys) - Math.min(...dys)) * 0.5;
      const minFinOffsetY = auraRy + finRy + 1.5;
      return { centerDy, finRy, minFinOffsetY, southMaxY: params.daisCy + centerDy + finRy };
    };

    // 1. 1024x640 monotonic sweep across daisCy = 316..322 (must NEVER jump outward at daisCy=319)
    let prevCenterDy = Number.POSITIVE_INFINITY;
    for (const daisCy of [316, 317, 318, 319, 320, 322]) {
      const m = measureNsFinial({
        width: 1024,
        height: 640,
        daisCx: 492,
        daisCy,
        outerRx: 264,
        outerRy: 54,
        innerRx: 222,
        innerRy: 42,
      });
      expect(
        m.centerDy,
        `1024x640 daisCy=${daisCy}: finOffsetY (${m.centerDy.toFixed(3)}) must be monotonically non-increasing vs prev (${prevCenterDy.toFixed(3)})`,
      ).toBeLessThanOrEqual(prevCenterDy + 1e-9);
      expect(
        m.centerDy,
        `1024x640 daisCy=${daisCy}: finOffsetY must remain >= minFinOffsetY`,
      ).toBeGreaterThanOrEqual(m.minFinOffsetY - 1e-6);
      prevCenterDy = m.centerDy;
    }

    // At daisCy=319 on 1024x640 (bannerHeadroom=69 <= minFinOffsetY+finRy+0.4), must clamp right to minFinOffsetY
    const cy319 = measureNsFinial({
      width: 1024,
      height: 640,
      daisCx: 492,
      daisCy: 319,
      outerRx: 264,
      outerRy: 54,
      innerRx: 222,
      innerRy: 42,
    });
    expect(cy319.centerDy).toBeCloseTo(cy319.minFinOffsetY, 5);

    // 2. Tight/compact viewports where bannerHeadroom <= minFinOffsetY + finRy + 0.4 must clamp cleanly to minFinOffsetY
    const tightCases: ReadonlyArray<{
      readonly label: string;
      readonly overrides: Partial<BattleStageAtmosphereParams>;
    }> = [
      {
        label: '360x640',
        overrides: {
          width: 360,
          height: 640,
          daisCx: 180,
          daisCy: 335,
          outerRx: 140,
          outerRy: 50,
          innerRx: 110,
          innerRy: 38,
        },
      },
      {
        label: '800x600',
        overrides: {
          width: 800,
          height: 600,
          daisCx: 400,
          daisCy: 300,
          outerRx: 220,
          outerRy: 50,
          innerRx: 180,
          innerRy: 38,
        },
      },
      {
        label: '100x100',
        overrides: {
          width: 100,
          height: 100,
          daisCx: 50,
          daisCy: 50,
          outerRx: 40,
          outerRy: 30,
          innerRx: 30,
          innerRy: 22,
        },
      },
    ];

    for (const tc of tightCases) {
      const m = measureNsFinial(tc.overrides);
      expect(
        m.centerDy,
        `${tc.label}: finOffsetY (${m.centerDy.toFixed(3)}) must clamp to minFinOffsetY (${m.minFinOffsetY.toFixed(3)}), never jump outward`,
      ).toBeCloseTo(m.minFinOffsetY, 5);
    }
  });

  it('[Audit-c721e482][P1-2] keeps compact viewport (360x640, 800x600, 100x100, outerRx=227) 5F Boss E/W finials clear of auraRx, 5F tier3Rx inner raster edge, and canvas bounds [0, width] while keeping desktop 1280x720 & 1024x640 bit-identical', () => {
    const pal5 = getFloorBattleAtmospherePalette(5);

    // 1. Desktop 1280x720 & 1024x640 E/W finials must remain 100% bit-identical
    const desktopSpecs = [
      {
        label: '1280x720',
        overrides: {
          width: 1280,
          height: 720,
          daisCx: 605,
          daisCy: 356,
          outerRx: 330,
          outerRy: 62,
          innerRx: 278,
          innerRy: 49,
        },
        expectedOffsetX: 330 * 1.155,
        expectedRx: 330 * 0.0155,
      },
      {
        label: '1024x640',
        overrides: {
          width: 1024,
          height: 640,
          daisCx: 492,
          daisCy: 318,
          outerRx: 264,
          outerRy: 54,
          innerRx: 222,
          innerRy: 42,
        },
        expectedOffsetX: 264 * 1.155,
        expectedRx: 264 * 0.0155,
      },
    ] as const;

    for (const ds of desktopSpecs) {
      const params = makeParams({ ...ds.overrides, floor: 5, isBoss: true, reducedMotion: true });
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, params), ds.label).toBe(true);
      const ewFinials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal5.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4 &&
          Math.abs(polygonCentroid(p.pathPoints).y - params.daisCy) < 1e-6,
      );
      expect(ewFinials.length, `${ds.label} desktop must draw 2 E/W finials`).toBe(2);
      for (const finial of ewFinials) {
        const center = polygonCentroid(finial.pathPoints);
        const dxs = finial.pathPoints.map((pt) => Math.abs(pt.x - params.daisCx));
        const halfW = (Math.max(...dxs) - Math.min(...dxs)) * 0.5;
        expect(Math.abs(center.x - params.daisCx)).toBeCloseTo(ds.expectedOffsetX, 9);
        expect(halfW).toBeCloseTo(ds.expectedRx, 9);
      }
    }

    // 2. Compact viewports: 360x640, 800x600, outerRx=227 boundary, and 100x100
    const compactCases: ReadonlyArray<{
      readonly label: string;
      readonly overrides: Partial<BattleStageAtmosphereParams>;
      readonly expectEwFinials: boolean;
    }> = [
      {
        label: '360x640',
        overrides: {
          width: 360,
          height: 640,
          daisCx: 180,
          daisCy: 335,
          outerRx: 140,
          outerRy: 50,
          innerRx: 110,
          innerRy: 38,
        },
        expectEwFinials: true,
      },
      {
        label: '800x600',
        overrides: {
          width: 800,
          height: 600,
          daisCx: 400,
          daisCy: 300,
          outerRx: 220,
          outerRy: 50,
          innerRx: 180,
          innerRy: 38,
        },
        expectEwFinials: true,
      },
      {
        label: '800x600-outerRx227',
        overrides: {
          width: 800,
          height: 600,
          daisCx: 400,
          daisCy: 300,
          outerRx: 227,
          outerRy: 50,
          innerRx: 185,
          innerRy: 38,
        },
        expectEwFinials: true,
      },
      {
        label: '330x640-canvas-bound-shrink',
        overrides: {
          width: 330,
          height: 640,
          daisCx: 165,
          daisCy: 335,
          outerRx: 140,
          outerRy: 50,
          innerRx: 110,
          innerRy: 38,
        },
        expectEwFinials: true,
      },
      {
        label: '326x640-canvas-bound-skip',
        overrides: {
          width: 326,
          height: 640,
          daisCx: 163,
          daisCy: 335,
          outerRx: 140,
          outerRy: 50,
          innerRx: 110,
          innerRy: 38,
        },
        expectEwFinials: false,
      },
      {
        label: '322x640-canvas-bound-skip',
        overrides: {
          width: 322,
          height: 640,
          daisCx: 161,
          daisCy: 335,
          outerRx: 140,
          outerRy: 50,
          innerRx: 110,
          innerRy: 38,
        },
        expectEwFinials: false,
      },
      {
        label: '100x100',
        overrides: {
          width: 100,
          height: 100,
          daisCx: 50,
          daisCy: 50,
          outerRx: 40,
          outerRy: 30,
          innerRx: 30,
          innerRy: 22,
        },
        expectEwFinials: false,
      },
    ];

    for (const cc of compactCases) {
      const params = makeParams({ ...cc.overrides, floor: 5, isBoss: true, reducedMotion: true });
      const rec = createRecordingCtx();
      expect(drawFloorBattleDaisAtmosphere(rec.ctx, params), cc.label).toBe(true);
      expect(rec.getSaveDepth(), cc.label).toBe(0);
      expect(rec.getNonFiniteArgs(), cc.label).toEqual([]);

      const clampHalfX = Math.min(params.daisCx, params.width - params.daisCx);
      const clampHalfY = Math.min(params.daisCy, params.height - params.daisCy);

      const bossAura = rec.paints.find(
        (p) => p.kind === 'stroke' && p.style === pal5.bossOuterRim && p.ellipses.length === 1,
      );
      expect(bossAura, `${cc.label} boss aura ring`).toBeDefined();
      const auraEllipse = bossAura!.ellipses[0]!;
      expect(
        auraEllipse.rx + bossAura!.lineWidth * 0.5,
        `${cc.label} boss aura rx + halfLw <= clampHalfX`,
      ).toBeLessThanOrEqual(clampHalfX + 1e-6);
      expect(
        auraEllipse.ry + bossAura!.lineWidth * 0.5,
        `${cc.label} boss aura ry + halfLw <= clampHalfY`,
      ).toBeLessThanOrEqual(clampHalfY + 1e-6);
      const auraOuterRasterX = auraEllipse.rx + bossAura!.lineWidth * 0.5 + 0.35;

      const bossCompanion = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.style === pal5.bossInnerAccent &&
          p.ellipses.length === 1 &&
          p.ellipses[0]!.end - p.ellipses[0]!.start >= Math.PI * 2 - 1e-6,
      );
      expect(bossCompanion, `${cc.label} boss companion ring`).toBeDefined();
      const compEllipse = bossCompanion!.ellipses[0]!;
      expect(
        compEllipse.rx + bossCompanion!.lineWidth * 0.5,
        `${cc.label} boss companion rx + halfLw <= clampHalfX`,
      ).toBeLessThanOrEqual(clampHalfX + 1e-6);
      expect(
        compEllipse.ry + bossCompanion!.lineWidth * 0.5,
        `${cc.label} boss companion ry + halfLw <= clampHalfY`,
      ).toBeLessThanOrEqual(clampHalfY + 1e-6);

      const expectedTier3Rx = Math.min(params.outerRx * 1.18, clampHalfX - 1.65 * 0.5);
      const tier3Stroke = rec.paints.find(
        (p) =>
          p.kind === 'stroke' &&
          p.ellipses.length === 1 &&
          Math.abs(p.ellipses[0]!.rx - expectedTier3Rx) < 1e-3,
      );
      expect(tier3Stroke, `${cc.label} 5F tier3Rx stroke`).toBeDefined();
      expect(
        tier3Stroke!.ellipses[0]!.rx + tier3Stroke!.lineWidth * 0.5,
        `${cc.label} 5F tier3Rx + halfLw <= clampHalfX`,
      ).toBeLessThanOrEqual(clampHalfX + 1e-6);
      expect(
        tier3Stroke!.ellipses[0]!.ry + tier3Stroke!.lineWidth * 0.5,
        `${cc.label} 5F tier3Ry + halfLw <= clampHalfY`,
      ).toBeLessThanOrEqual(clampHalfY + 1e-6);
      const tier3RasterInnerX =
        tier3Stroke!.ellipses[0]!.rx - (tier3Stroke!.lineWidth * 0.5 + 0.35);

      const allFinials = rec.paints.filter(
        (p) =>
          p.kind === 'fill' &&
          p.style === pal5.bossFinialFill &&
          p.pathClosed &&
          p.pathPoints.length === 4,
      );
      const nsFinials = allFinials.filter(
        (f) => Math.abs(polygonCentroid(f.pathPoints).x - params.daisCx) < 1e-6,
      );
      const ewFinials = allFinials.filter(
        (f) => Math.abs(polygonCentroid(f.pathPoints).y - params.daisCy) < 1e-6,
      );
      expect(nsFinials.length, `${cc.label} must preserve 2 N/S finials`).toBe(2);

      // Every emitted finial vertex must remain strictly inside canvas [0, width]
      for (const finial of allFinials) {
        for (const pt of finial.pathPoints) {
          expect(
            pt.x,
            `${cc.label} finial vertex x=${pt.x.toFixed(3)} must stay >= 0`,
          ).toBeGreaterThanOrEqual(0);
          expect(
            pt.x,
            `${cc.label} finial vertex x=${pt.x.toFixed(3)} must stay <= width(${params.width})`,
          ).toBeLessThanOrEqual(params.width);
        }
      }

      if (cc.expectEwFinials) {
        expect(ewFinials.length, `${cc.label} must draw 2 compact E/W finials`).toBe(2);
        expect(ewFinials.some((f) => polygonCentroid(f.pathPoints).x < params.daisCx)).toBe(true);
        expect(ewFinials.some((f) => polygonCentroid(f.pathPoints).x > params.daisCx)).toBe(true);

        for (const finial of ewFinials) {
          const dxs = finial.pathPoints.map((pt) => Math.abs(pt.x - params.daisCx));
          const innerDx = Math.min(...dxs);
          const outerDx = Math.max(...dxs);
          const halfW = (outerDx - innerDx) * 0.5;

          expect(
            halfW,
            `${cc.label} compact E/W finial half-width (${halfW.toFixed(3)}) must be >= 1.2px`,
          ).toBeGreaterThanOrEqual(1.2 - 1e-6);
          expect(
            innerDx - auraOuterRasterX,
            `${cc.label} E/W finial inner tip (${innerDx.toFixed(3)}) must clear Boss aura outer raster edge (${auraOuterRasterX.toFixed(3)}) by >= 1.0px`,
          ).toBeGreaterThanOrEqual(1.0 - 1e-6);
          expect(
            tier3RasterInnerX - outerDx,
            `${cc.label} E/W finial outer tip (${outerDx.toFixed(3)}) must clear 5F tier3Rx inner raster edge (${tier3RasterInnerX.toFixed(3)}) by >= 1.0px`,
          ).toBeGreaterThanOrEqual(1.0 - 1e-6);
          for (const pt of finial.pathPoints) {
            expect(pt.x).toBeGreaterThanOrEqual(1 - 1e-6);
            expect(pt.x).toBeLessThanOrEqual(params.width - 1 + 1e-6);
          }
        }
      } else {
        expect(ewFinials.length, `${cc.label} must skip E/W finials when channel < 2.4px`).toBe(0);
      }
    }
  });

  it('[Audit-c721e482][P1-2] keeps 360x640 and 800x600 Floor 5 Boss 1px multi-layer rasterized pixel composite strictly <= 0.045 (radial + omitRadialGradient fallback)', () => {
    const substrates5 = [
      { name: 'PALETTE.bgAbyss', rgb: rgbFromHex(PALETTE.bgAbyss) },
      { name: 'PALETTE.inkDeep', rgb: rgbFromHex(PALETTE.inkDeep) },
      { name: 'PALETTE.bgIndigo', rgb: rgbFromHex(PALETTE.bgIndigo) },
      { name: 'floor5.floorBase', rgb: rgbFromHex(FLOOR_THEMES[5].palette.floorBase) },
    ];
    const compactRasterLayouts: ReadonlyArray<{
      readonly label: string;
      readonly overrides: Partial<BattleStageAtmosphereParams>;
    }> = [
      {
        label: '360x640',
        overrides: {
          width: 360,
          height: 640,
          daisCx: 180,
          daisCy: 335,
          outerRx: 140,
          outerRy: 50,
          innerRx: 110,
          innerRy: 38,
        },
      },
      {
        label: '800x600',
        overrides: {
          width: 800,
          height: 600,
          daisCx: 400,
          daisCy: 300,
          outerRx: 220,
          outerRy: 50,
          innerRx: 180,
          innerRy: 38,
        },
      },
    ];
    const animStates = [
      { label: 'calm', reducedMotion: true, elapsedSec: 0 },
      { label: 'peak', reducedMotion: false, elapsedSec: 1.366 },
    ] as const;

    for (const layout of compactRasterLayouts) {
      for (const anim of animStates) {
        for (const omitRadialGradient of [false, true]) {
          const lumRec = createRecordingCtx({ omitRadialGradient });
          expect(
            drawFloorBattleDaisAtmosphere(
              lumRec.ctx,
              makeParams({
                ...layout.overrides,
                floor: 5,
                isBoss: true,
                reducedMotion: anim.reducedMotion,
                elapsedSec: anim.elapsedSec,
              }),
            ),
            `${layout.label} ${anim.label} fallback=${omitRadialGradient}`,
          ).toBe(true);
          const violations = findMultiLayerLuminanceViolations(lumRec.paints, substrates5, 0.045);
          expect(
            violations,
            `${layout.label} F5 Boss ${anim.label} fallback=${omitRadialGradient} multi-layer luminance > 0.045`,
          ).toEqual([]);
        }
      }
    }
  });
});

// =============================================================================
// 16. [Audit-ce2d837b] C-1 Throwing ellipse() Fallback & C-2 Hostile Style Setters
// =============================================================================

describe('Art R10 #13: [Audit-ce2d837b] C-1 throwing ellipse() fallback & C-2 hostile style setters', () => {
  it('[C-1] falls back cleanly to save/translate/scale/arc/restore when ctx.ellipse() throws synchronously across all 5 floors + Boss', () => {
    for (const mutateBeforeThrow of [false, true]) {
      for (const floor of ALL_FLOORS) {
        const baselineRec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(
            baselineRec.ctx,
            makeParams({ floor, isBoss: true, elapsedSec: 1.366 }),
          ),
        ).toBe(true);
        const expectedEllipseCalls = baselineRec.opCounts.ellipse ?? 0;
        const baselineArcCalls = baselineRec.opCounts.arc ?? 0;
        expect(expectedEllipseCalls, `F${floor} Boss baseline must invoke ellipse()`).toBeGreaterThan(0);

        const rec = createRecordingCtx();
        let ellipseThrowHits = 0;
        (rec.ctx as unknown as Record<string, unknown>).ellipse = () => {
          ellipseThrowHits += 1;
          if (mutateBeforeThrow) {
            rec.ctx.moveTo(99999, 99999);
            rec.ctx.lineTo(99998, 99998);
          }
          throw new Error(`Hostile throwing ellipse() on F${floor}`);
        };

        let ok = false;
        expect(() => {
          ok = drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams({ floor, isBoss: true, elapsedSec: 1.366 }),
          );
        }, `F${floor} Boss (mutateBeforeThrow=${mutateBeforeThrow}) must not throw`).not.toThrow();

        expect(ok, `F${floor} Boss must return true`).toBe(true);
        expect(rec.getSaveDepth(), `F${floor} Boss saveDepth`).toBe(0);
        expect(rec.getNonFiniteArgs(), `F${floor} Boss nonFiniteArgs`).toEqual([]);
        expect(ellipseThrowHits, `F${floor} Boss ellipse() trap must fire`).toBe(expectedEllipseCalls);
        expect(
          rec.opCounts.arc ?? 0,
          `F${floor} Boss fallback must emit arc() for every throwing ellipse()`,
        ).toBe(baselineArcCalls + expectedEllipseCalls);

        const fallbackArcStrokes = rec.paints.filter(
          (p) => p.kind === 'stroke' && p.subpaths.some((sp) => sp.kind === 'ellipse'),
        );
        expect(
          fallbackArcStrokes.length,
          `F${floor} Boss must emit non-zero fallback arc stroke paint ops`,
        ).toBeGreaterThanOrEqual(expectedEllipseCalls);

        if (mutateBeforeThrow) {
          for (const paint of rec.paints) {
            for (const pt of paint.pathPoints) {
              expect(pt.x, `F${floor} ctx.beginPath() must clear partial pre-throw path`).not.toBe(99999);
              expect(pt.y, `F${floor} ctx.beginPath() must clear partial pre-throw path`).not.toBe(99999);
            }
          }
        }
      }
    }
  });

  it('[C-2] degrades cleanly with 0 throws, saveDepth === 0, and non-zero painted ops under throwing lineCap/lineJoin/miterLimit getters and setters across all 5 floors + Boss', () => {
    const guardedProps = ['lineCap', 'lineJoin', 'miterLimit'] as const;
    const modes = ['throwGet', 'throwSet', 'throwBoth'] as const;

    for (const prop of guardedProps) {
      for (const mode of modes) {
        let totalSetHits = 0;
        for (const floor of ALL_FLOORS) {
          const rec = createRecordingCtx();
          let backing: unknown = prop === 'miterLimit' ? 10 : prop === 'lineCap' ? 'butt' : 'miter';
          let setHits = 0;
          Object.defineProperty(rec.ctx as unknown as object, prop, {
            configurable: true,
            enumerable: true,
            get() {
              if (mode === 'throwGet' || mode === 'throwBoth') {
                throw new Error(`Hostile ${prop} getter (${mode})`);
              }
              return backing;
            },
            set(v: unknown) {
              setHits += 1;
              if (mode === 'throwSet' || mode === 'throwBoth') {
                throw new Error(`Hostile ${prop} setter (${mode})`);
              }
              backing = v;
            },
          });

          let ok = false;
          expect(() => {
            ok = drawFloorBattleDaisAtmosphere(
              rec.ctx,
              makeParams({ floor, isBoss: true, elapsedSec: 1.366 }),
            );
          }, `F${floor} Boss ${prop} (${mode})`).not.toThrow();

          expect(ok, `F${floor} Boss ${prop} (${mode}) returned true`).toBe(true);
          expect(rec.getSaveDepth(), `F${floor} Boss ${prop} (${mode}) saveDepth`).toBe(0);
          expect(rec.getNonFiniteArgs(), `F${floor} Boss ${prop} (${mode}) nonFinite`).toEqual([]);
          expect(rec.paints.length, `F${floor} Boss ${prop} (${mode}) painted ops`).toBeGreaterThan(0);
          totalSetHits += setHits;
        }

        if ((prop === 'lineCap' || prop === 'lineJoin') && (mode === 'throwSet' || mode === 'throwBoth')) {
          expect(
            totalSetHits,
            `${prop} (${mode}) hostile setter trap must actually fire across floors 1..5`,
          ).toBeGreaterThanOrEqual(ALL_FLOORS.length);
        }
      }
    }
  });
});
