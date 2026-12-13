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
const EXPECTED_MOTE_COUNT = 6;
const EXPECTED_MOTE_PERIOD_SEC = 12;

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

// =============================================================================
// 2. Full-Fidelity Canvas2D Recording Mock & 1px Multi-Layer Rasterizer
// =============================================================================

interface RecordedGradient {
  readonly kind: 'radial';
  readonly args: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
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
  readonly subpaths: ReadonlyArray<RecordedSubpath>;
}

interface MockCanvasOptions {
  readonly initialAlpha?: number;
  readonly omitEllipse?: boolean;
  readonly throwOnEllipse?: boolean;
  readonly omitRadialGradient?: boolean;
  readonly throwOnRadialGradient?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly throwOnLineCap?: boolean;
  readonly throwOnLineJoin?: boolean;
  readonly throwOnGlobalAlphaGet?: boolean;
  readonly throwOnGlobalAlphaSet?: boolean;
  readonly throwOnOp?: { readonly op: 'fill' | 'lineTo'; readonly atCall: number };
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
  let globalAlpha = options.initialAlpha ?? 1;
  let fillStyle: unknown = PALETTE.bgAbyss;
  let strokeStyle: unknown = PALETTE.borderSubtle;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentDash: number[] = [];

  let pathClosed = false;
  let pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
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

  const maybeThrow = (op: 'fill' | 'lineTo', count: number): void => {
    if (options.throwOnOp && options.throwOnOp.op === op && options.throwOnOp.atCall === count) {
      throw new Error(`Injected mid-mote failure at ${op}#${count}`);
    }
  };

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
      subpaths = [];
      currentPoly = null;
      ops.push('beginPath');
    },
    moveTo: (x: number, y: number) => {
      bump('moveTo');
      checkNums('moveTo', [x, y]);
      pathPoints.push({ x, y });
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
      pathPoints.push({ x, y });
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
        subpaths: subpaths.map((sp) =>
          sp.kind === 'poly' ? { kind: 'poly', pts: [...sp.pts], closed: sp.closed } : { ...sp },
        ),
      });
      ops.push(`stroke(lw=${fmt(lineWidth)},a=${fmt(globalAlpha)})`);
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
        pathClosed,
        pathPoints: [...pathPoints],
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
      if (options.throwOnRadialGradient) throw new Error('Hostile createRadialGradient');
      checkNums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      return {
        kind: 'radial',
        args: [x0, y0, r0, x1, y1, r1],
        stops,
        addColorStop(offset: number, color: string) {
          checkNums('addColorStop', [offset]);
          stops.push({ offset, color });
        },
      } satisfies RecordedGradient;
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

const LAYOUT_TINY_64: LayoutSpec = {
  label: '64x48',
  width: 64,
  height: 48,
  daisCx: 32,
  daisCy: 24,
  outerRx: 8,
  outerRy: 5,
  innerRx: 6,
  innerRy: 3.5,
};

const LAYOUT_TINY_2: LayoutSpec = {
  label: 'tiny-2x2',
  width: 2,
  height: 2,
  daisCx: 1,
  daisCy: 1,
  outerRx: 1,
  outerRy: 1,
  innerRx: 0.5,
  innerRy: 0.5,
};

const ACTIVE_VIEWPORT_LAYOUTS: readonly LayoutSpec[] = [
  LAYOUT_1280,
  LAYOUT_1024,
  LAYOUT_800,
  LAYOUT_360,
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
    reducedMotion: false,
    reducedStimulus: false,
    isBoss: false,
    ...overrides,
  };
}

/**
 * Extracts ONLY the animated ambient mote paint ops by comparing animated (`!reducedMotion && !reducedStimulus`)
 * against calm (`reducedMotion: true`) on non-boss draws (where motes append directly after floor stonework).
 */
function captureAnimatedMoteDelta(
  floor: FloorNumber,
  layout: LayoutSpec,
  elapsedSec = 1.25,
  isBoss = false,
  options: MockCanvasOptions = {},
): {
  readonly calmRec: MockCanvasRecorder;
  readonly animRec: MockCanvasRecorder;
  readonly motePaints: readonly RecordedPaintOp[];
} {
  const calmRec = createRecordingCtx(options);
  const animRec = createRecordingCtx(options);
  const base = makeParams(layout, { floor, elapsedSec, isBoss });
  expect(
    drawFloorBattleDaisAtmosphere(calmRec.ctx, { ...base, reducedMotion: true, reducedStimulus: false }),
  ).toBe(true);
  expect(
    drawFloorBattleDaisAtmosphere(animRec.ctx, { ...base, reducedMotion: false, reducedStimulus: false }),
  ).toBe(true);
  expect(calmRec.getSaveDepth()).toBe(0);
  expect(animRec.getSaveDepth()).toBe(0);
  expect(animRec.getNonFiniteArgs()).toEqual([]);

  const deltaCount = animRec.paints.length - calmRec.paints.length;
  // For non-boss, motes are the trailing delta paints; for boss, motes precede the trailing boss ops.
  let motePaints: readonly RecordedPaintOp[];
  if (!isBoss) {
    motePaints = animRec.paints.slice(calmRec.paints.length);
  } else {
    const calmNormal = createRecordingCtx(options);
    expect(
      drawFloorBattleDaisAtmosphere(calmNormal.ctx, {
        ...base,
        isBoss: false,
        reducedMotion: true,
        reducedStimulus: false,
      }),
    ).toBe(true);
    const bossOpCount = calmRec.paints.length - calmNormal.paints.length;
    motePaints = animRec.paints.slice(
      calmNormal.paints.length,
      animRec.paints.length - bossOpCount,
    );
  }
  expect(motePaints.length).toBe(deltaCount);
  return { calmRec, animRec, motePaints };
}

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

/**
 * Produces a 100% color-stripped, translation- & scale-normalized monochrome silhouette signature
 * for a list of mote polygons, proving topological distinctness independent of color or drift position.
 */
function serializeMonochromeMoteTopology(motes: readonly RecordedPaintOp[]): string {
  return motes
    .map((m) => {
      const pts = m.pathPoints;
      const c = polygonCentroid(pts);
      const maxR = Math.max(...pts.map((pt) => Math.hypot(pt.x - c.x, pt.y - c.y)), 1e-6);
      const normPts = pts
        .map((pt) => `${((pt.x - c.x) / maxR).toFixed(3)},${((pt.y - c.y) / maxR).toFixed(3)}`)
        .join(';');
      return `N=${pts.length}:${m.pathClosed ? 'C' : 'O'}:${normPts}`;
    })
    .join('\n');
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
  readonly washR0: number;
  readonly washR1: number;
  readonly washStops: ReadonlyArray<{ readonly offset: number; readonly rgba: RgbaColor }> | null;
  readonly halfWidth: number;
  readonly halfWidthSq: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

function compileLayers(paints: readonly RecordedPaintOp[]): CompiledLayer[] {
  return paints.map((paint, idx) => {
    const isWash = paint.kind === 'fill' && isRecordedGradient(paint.style);
    const halfWidth = paint.kind === 'stroke' ? paint.lineWidth * 0.5 + 0.35 : 0;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const sp of paint.subpaths) {
      if (sp.kind === 'poly') {
        for (const pt of sp.pts) {
          if (pt.x - halfWidth < minX) minX = pt.x - halfWidth;
          if (pt.x + halfWidth > maxX) maxX = pt.x + halfWidth;
          if (pt.y - halfWidth < minY) minY = pt.y - halfWidth;
          if (pt.y + halfWidth > maxY) maxY = pt.y + halfWidth;
        }
      } else {
        if (sp.cx - sp.rx - halfWidth < minX) minX = sp.cx - sp.rx - halfWidth;
        if (sp.cx + sp.rx + halfWidth > maxX) maxX = sp.cx + sp.rx + halfWidth;
        if (sp.cy - sp.ry - halfWidth < minY) minY = sp.cy - sp.ry - halfWidth;
        if (sp.cy + sp.ry + halfWidth > maxY) maxY = sp.cy + sp.ry + halfWidth;
      }
    }
    const rgba = isWash ? null : parseCanvasColor(paint.style as string);
    return {
      idx,
      paint,
      isWash,
      rgba,
      effAlpha: rgba ? rgba.a * paint.globalAlpha : 0,
      washR0: isWash ? ((paint.style as RecordedGradient).args[2] ?? 0.08) : 0,
      washR1: isWash ? ((paint.style as RecordedGradient).args[5] ?? 1) : 1,
      washStops: isWash
        ? (paint.style as RecordedGradient).stops.map((st) => ({
            offset: st.offset,
            rgba: parseCanvasColor(st.color),
          }))
        : null,
      halfWidth,
      halfWidthSq: halfWidth * halfWidth,
      minX,
      maxX,
      minY,
      maxY,
    };
  });
}

function hitLayer(layer: CompiledLayer, px: number, py: number): boolean {
  if (px < layer.minX || px > layer.maxX || py < layer.minY || py > layer.maxY) return false;
  if (layer.paint.kind === 'fill') {
    for (const sp of layer.paint.subpaths) {
      if (sp.kind === 'ellipse') {
        const ux = (px - sp.cx) / sp.rx;
        const uy = (py - sp.cy) / sp.ry;
        if (ux * ux + uy * uy <= 1) return true;
      } else if (sp.closed && sp.pts.length >= 3 && pointInPolygon(px, py, sp.pts)) {
        return true;
      }
    }
    return false;
  }
  for (const sp of layer.paint.subpaths) {
    if (sp.kind === 'ellipse') {
      if (distanceToEllipticalArc(px, py, sp, layer.halfWidth) <= layer.halfWidth) return true;
    } else {
      for (let i = 0; i < sp.pts.length - 1; i += 1) {
        if (distanceToSegmentSq(px, py, sp.pts[i]!, sp.pts[i + 1]!) <= layer.halfWidthSq) return true;
      }
      if (sp.closed && sp.pts.length >= 3) {
        if (distanceToSegmentSq(px, py, sp.pts[sp.pts.length - 1]!, sp.pts[0]!) <= layer.halfWidthSq) {
          return true;
        }
      }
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

function findMoteZoneLuminanceViolations(
  allPaints: readonly RecordedPaintOp[],
  moteIndices: readonly number[],
  substrates: ReadonlyArray<{ readonly name: string; readonly rgb: RgbFloat }>,
  ceiling = 0.045,
): { readonly violations: string[]; readonly testedPixels: number } {
  const layers = compileLayers(allPaints);
  const nonWash = layers.filter((l) => !l.isWash);
  const washLayer = layers.find((l) => l.isWash) ?? null;
  const violations: string[] = [];
  let testedPixels = 0;

  for (const mIdx of moteIndices) {
    const mLayer = layers[mIdx]!;
    const x0 = Math.floor(mLayer.minX) - 1;
    const x1 = Math.ceil(mLayer.maxX) + 1;
    const y0 = Math.floor(mLayer.minY) - 1;
    const y1 = Math.ceil(mLayer.maxY) + 1;

    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (!hitLayer(mLayer, x, y)) continue;
        testedPixels += 1;
        const wash = washLayer ? evalWash(washLayer, x, y) : null;
        const hits: CompiledLayer[] = [];
        for (const l of nonWash) {
          if (hitLayer(l, x, y)) hits.push(l);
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
              violations.push(
                `L=${lum.toFixed(4)} @(${x},${y}) [${sub.name}/${mode}] layers=[${hits.map((h) => h.idx).join('+')}]`,
              );
              return { violations, testedPixels };
            }
          }
        }
      }
    }
  }
  return { violations, testedPixels };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// 3. Stage 7 R23B — 1F–5F Monochrome Distinct Ambient Motes & Exact Topologies
// =============================================================================

describe('Stage 7 R23B #1: 1F–5F Monochrome-Distinct Living Ambient Dais Motes (10/10 Pairs + Exact Topologies)', () => {
  it('emits 6 living ambient motes per floor with 10/10 monochrome pairwise-distinct topologies on 1280x720 and 360x640', () => {
    for (const layout of [LAYOUT_1280, LAYOUT_360]) {
      const topologyByFloor = new Map<FloorNumber, string>();

      for (const floor of ALL_FLOORS) {
        const pal = getFloorBattleAtmospherePalette(floor);
        const { motePaints } = captureAnimatedMoteDelta(floor, layout, 1.35, false);
        expect(motePaints.length, `${layout.label} F${floor} must emit 6 motes`).toBe(
          EXPECTED_MOTE_COUNT,
        );
        for (const mote of motePaints) {
          expect(mote.kind, `${layout.label} F${floor} mote must be a fill`).toBe('fill');
          expect(mote.pathClosed, `${layout.label} F${floor} mote polygon must be closed`).toBe(true);
          expect(mote.globalAlpha, `${layout.label} F${floor} mote alpha > 0`).toBeGreaterThan(0);
          expect(mote.globalAlpha, `${layout.label} F${floor} mote alpha <= 1`).toBeLessThanOrEqual(1);
          expect(mote.style, `${layout.label} F${floor} mote fill distinct from bossFinialFill`).not.toBe(
            pal.bossFinialFill,
          );
          expect(mote.style, `${layout.label} F${floor} mote fill distinct from accentGlintFill`).not.toBe(
            pal.accentGlintFill,
          );
        }

        topologyByFloor.set(floor, serializeMonochromeMoteTopology(motePaints));
      }

      let pairCount = 0;
      for (let i = 0; i < ALL_FLOORS.length; i += 1) {
        for (let j = i + 1; j < ALL_FLOORS.length; j += 1) {
          pairCount += 1;
          const fA = ALL_FLOORS[i]!;
          const fB = ALL_FLOORS[j]!;
          expect(
            topologyByFloor.get(fA),
            `${layout.label} monochrome mote topology F${fA} vs F${fB} must differ`,
          ).not.toBe(topologyByFloor.get(fB));
        }
      }
      expect(pairCount).toBe(10);
    }
  });

  it('enforces exact canonical 1F–5F mote vertex counts & shapes (4-sym / 5-asym / 8-chamfer / 4-asym-kite / 6-concave-crescent)', () => {
    for (const layout of [LAYOUT_1280, LAYOUT_360]) {
      // 1F courtyard: 4-vertex symmetric vertical lantern ember diamond
      const f1 = captureAnimatedMoteDelta(1, layout, 1.35).motePaints;
      expect(f1.length).toBe(EXPECTED_MOTE_COUNT);
      for (const m of f1) {
        expect(m.pathPoints.length, `${layout.label} 1F diamond vertex count`).toBe(4);
        const xs = m.pathPoints.map((p) => p.x);
        const ys = m.pathPoints.map((p) => p.y);
        const w = Math.max(...xs) - Math.min(...xs);
        const h = Math.max(...ys) - Math.min(...ys);
        const cx = (Math.max(...xs) + Math.min(...xs)) * 0.5;
        const cy = (Math.max(...ys) + Math.min(...ys)) * 0.5;
        const centroid = polygonCentroid(m.pathPoints);
        expect(h, `${layout.label} 1F diamond taller than wide`).toBeGreaterThan(w);
        expect(Math.abs(centroid.x - cx), `${layout.label} 1F diamond X-symmetric`).toBeLessThan(1e-6);
        expect(Math.abs(centroid.y - cy), `${layout.label} 1F diamond Y-symmetric`).toBeLessThan(1e-6);
      }

      // 2F cloister: 5-vertex asymmetric beveled vertical stele shard
      const f2 = captureAnimatedMoteDelta(2, layout, 1.35).motePaints;
      expect(f2.length).toBe(EXPECTED_MOTE_COUNT);
      for (const m of f2) {
        expect(m.pathPoints.length, `${layout.label} 2F shard vertex count`).toBe(5);
        const xs = m.pathPoints.map((p) => p.x);
        const ys = m.pathPoints.map((p) => p.y);
        const w = Math.max(...xs) - Math.min(...xs);
        const h = Math.max(...ys) - Math.min(...ys);
        expect(h, `${layout.label} 2F shard taller than wide`).toBeGreaterThan(w);
        // Must NOT be mirror-symmetric across bbox center X
        const cx = (Math.max(...xs) + Math.min(...xs)) * 0.5;
        const mirroredDist = m.pathPoints.reduce((acc, pt) => {
          const mirrorX = 2 * cx - pt.x;
          const nearest = Math.min(
            ...m.pathPoints.map((o) => Math.hypot(o.x - mirrorX, o.y - pt.y)),
          );
          return acc + nearest;
        }, 0);
        expect(mirroredDist, `${layout.label} 2F stele shard must be asymmetric`).toBeGreaterThan(0.2);
      }

      // 3F seal_court: 8-vertex chamfered square bronze seal ash stamp
      const f3 = captureAnimatedMoteDelta(3, layout, 1.35).motePaints;
      expect(f3.length).toBe(EXPECTED_MOTE_COUNT);
      for (const m of f3) {
        expect(m.pathPoints.length, `${layout.label} 3F chamfered square vertex count`).toBe(8);
        let cardinalEdges = 0;
        let bevelEdges = 0;
        for (let i = 0; i < 8; i += 1) {
          const a = m.pathPoints[i]!;
          const b = m.pathPoints[(i + 1) % 8]!;
          const dx = Math.abs(b.x - a.x);
          const dy = Math.abs(b.y - a.y);
          if (dx < 1e-6 || dy < 1e-6) cardinalEdges += 1;
          else bevelEdges += 1;
        }
        expect(cardinalEdges, `${layout.label} 3F 4 cardinal seal edges`).toBe(4);
        expect(bevelEdges, `${layout.label} 3F 4 chamfered corners`).toBe(4);
      }

      // 4F aqueduct: 4-vertex asymmetric horizontal water-drop kite (distinct from 1F symmetric diamond)
      const f4 = captureAnimatedMoteDelta(4, layout, 1.35).motePaints;
      expect(f4.length).toBe(EXPECTED_MOTE_COUNT);
      for (const m of f4) {
        expect(m.pathPoints.length, `${layout.label} 4F drop-kite vertex count`).toBe(4);
        const xs = m.pathPoints.map((p) => p.x);
        const ys = m.pathPoints.map((p) => p.y);
        const w = Math.max(...xs) - Math.min(...xs);
        const h = Math.max(...ys) - Math.min(...ys);
        const cx = (Math.max(...xs) + Math.min(...xs)) * 0.5;
        const centroid = polygonCentroid(m.pathPoints);
        expect(w, `${layout.label} 4F drop-kite wider than tall`).toBeGreaterThan(h);
        expect(
          Math.abs(centroid.x - cx),
          `${layout.label} 4F drop-kite must be X-asymmetric (streamlined leading nose vs tail)`,
        ).toBeGreaterThan(0.15);
      }

      // 5F bell_gallery: 6-vertex concave crescent moon chime shard
      const f5 = captureAnimatedMoteDelta(5, layout, 1.35).motePaints;
      expect(f5.length).toBe(EXPECTED_MOTE_COUNT);
      for (const m of f5) {
        expect(m.pathPoints.length, `${layout.label} 5F crescent vertex count`).toBe(6);
        let posTurns = 0;
        let negTurns = 0;
        for (let i = 0; i < 6; i += 1) {
          const prev = m.pathPoints[(i + 5) % 6]!;
          const curr = m.pathPoints[i]!;
          const next = m.pathPoints[(i + 1) % 6]!;
          const cross =
            (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
          if (cross > 1e-6) posTurns += 1;
          else if (cross < -1e-6) negTurns += 1;
        }
        expect(
          Math.min(posTurns, negTurns),
          `${layout.label} 5F crescent must be genuinely concave (>= 2 reflex vertices)`,
        ).toBeGreaterThanOrEqual(2);
      }
    }
  });
});

// =============================================================================
// 4. Deterministic Motion, Periodic Wrapping & Huge-Timestamp Safety
// =============================================================================

describe('Stage 7 R23B #2: Smooth Deterministic Motion, Periodicity & Huge Timestamp Safety', () => {
  it('moves motes smoothly and deterministically over elapsedSec and repeats identically after one full period (12s)', () => {
    for (const floor of ALL_FLOORS) {
      const t0A = captureAnimatedMoteDelta(floor, LAYOUT_1280, 0.5).motePaints;
      const t0B = captureAnimatedMoteDelta(floor, LAYOUT_1280, 0.5).motePaints;
      const tMid = captureAnimatedMoteDelta(floor, LAYOUT_1280, 2.75).motePaints;
      const tWrap = captureAnimatedMoteDelta(
        floor,
        LAYOUT_1280,
        0.5 + EXPECTED_MOTE_PERIOD_SEC,
      ).motePaints;

      expect(t0A.length).toBe(EXPECTED_MOTE_COUNT);
      expect(tMid.length).toBe(EXPECTED_MOTE_COUNT);
      expect(tWrap.length).toBe(EXPECTED_MOTE_COUNT);

      let movedCount = 0;
      for (let i = 0; i < EXPECTED_MOTE_COUNT; i += 1) {
        const c0A = polygonCentroid(t0A[i]!.pathPoints);
        const c0B = polygonCentroid(t0B[i]!.pathPoints);
        const cMid = polygonCentroid(tMid[i]!.pathPoints);
        const cWrap = polygonCentroid(tWrap[i]!.pathPoints);

        // Exact determinism
        expect(c0B.x).toBeCloseTo(c0A.x, 9);
        expect(c0B.y).toBeCloseTo(c0A.y, 9);
        expect(t0B[i]!.globalAlpha).toBeCloseTo(t0A[i]!.globalAlpha, 9);

        // Exact periodic repetition after MOTE_PERIOD_SEC
        expect(cWrap.x, `F${floor} mote#${i} periodic X`).toBeCloseTo(c0A.x, 6);
        expect(cWrap.y, `F${floor} mote#${i} periodic Y`).toBeCloseTo(c0A.y, 6);
        expect(tWrap[i]!.globalAlpha, `F${floor} mote#${i} periodic alpha`).toBeCloseTo(
          t0A[i]!.globalAlpha,
          6,
        );

        if (Math.hypot(cMid.x - c0A.x, cMid.y - c0A.y) > 0.25) {
          movedCount += 1;
        }
      }
      expect(movedCount, `F${floor} all motes must visibly drift over 2.25s`).toBe(
        EXPECTED_MOTE_COUNT,
      );
    }

    // Verify canonical per-floor directional drift on non-wrapping slot #0 (phaseOffset=0.08: p=0.163 -> 0.247)
    const f1a = polygonCentroid(captureAnimatedMoteDelta(1, LAYOUT_1280, 1.0).motePaints[0]!.pathPoints);
    const f1b = polygonCentroid(captureAnimatedMoteDelta(1, LAYOUT_1280, 2.0).motePaints[0]!.pathPoints);
    expect(f1b.y, '1F courtyard embers drift upward').toBeLessThan(f1a.y);

    const f2a = polygonCentroid(captureAnimatedMoteDelta(2, LAYOUT_1280, 1.0).motePaints[0]!.pathPoints);
    const f2b = polygonCentroid(captureAnimatedMoteDelta(2, LAYOUT_1280, 2.0).motePaints[0]!.pathPoints);
    expect(f2b.y, '2F cloister stele shards settle downward').toBeGreaterThan(f2a.y);

    const f4a = polygonCentroid(captureAnimatedMoteDelta(4, LAYOUT_1280, 1.0).motePaints[0]!.pathPoints);
    const f4b = polygonCentroid(captureAnimatedMoteDelta(4, LAYOUT_1280, 2.0).motePaints[0]!.pathPoints);
    expect(f4b.x, '4F aqueduct drop-kites glide horizontally').toBeGreaterThan(f4a.x);

    const f5a = polygonCentroid(captureAnimatedMoteDelta(5, LAYOUT_1280, 1.0).motePaints[0]!.pathPoints);
    const f5b = polygonCentroid(captureAnimatedMoteDelta(5, LAYOUT_1280, 2.0).motePaints[0]!.pathPoints);
    expect(f5b.y, '5F bell gallery crescents ascend upward').toBeLessThan(f5a.y);
  });

  it('produces zero non-finite arguments at extreme elapsedSec (1e12, -1e12, -1e-17, Number.MAX_VALUE, NaN, Infinity)', () => {
    const extremeTimes = [
      1e12,
      -1e12,
      -1e-17,
      Number.MAX_VALUE,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const floor of ALL_FLOORS) {
      for (const t of extremeTimes) {
        const rec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams(LAYOUT_1280, { floor, elapsedSec: t, isBoss: true }),
          ),
          `F${floor} t=${String(t)}`,
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs(), `F${floor} t=${String(t)} finite`).toEqual([]);
      }
    }
  });
});

// =============================================================================
// 5. Accessibility Calm Modes & Tiny-Dais / Viewport Bounds Safety
// =============================================================================

describe('Stage 7 R23B #3: Calm Mode Zero-Delta, Tiny-Dais Skip & Sightline/Bounds Safety', () => {
  it('emits 0 ambient mote delta under reducedMotion: true or reducedStimulus: true with bit-identical static frames', () => {
    for (const floor of ALL_FLOORS) {
      for (const isBoss of [false, true]) {
        const rm0 = createRecordingCtx();
        const rm5 = createRecordingCtx();
        const rs0 = createRecordingCtx();
        const rs5 = createRecordingCtx();

        expect(
          drawFloorBattleDaisAtmosphere(
            rm0.ctx,
            makeParams(LAYOUT_1280, { floor, isBoss, elapsedSec: 0, reducedMotion: true, reducedStimulus: false }),
          ),
        ).toBe(true);
        expect(
          drawFloorBattleDaisAtmosphere(
            rm5.ctx,
            makeParams(LAYOUT_1280, { floor, isBoss, elapsedSec: 5.4, reducedMotion: true, reducedStimulus: false }),
          ),
        ).toBe(true);
        expect(
          drawFloorBattleDaisAtmosphere(
            rs0.ctx,
            makeParams(LAYOUT_1280, { floor, isBoss, elapsedSec: 0, reducedMotion: false, reducedStimulus: true }),
          ),
        ).toBe(true);
        expect(
          drawFloorBattleDaisAtmosphere(
            rs5.ctx,
            makeParams(LAYOUT_1280, { floor, isBoss, elapsedSec: 5.4, reducedMotion: false, reducedStimulus: true }),
          ),
        ).toBe(true);

        expect(rm5.ops).toEqual(rm0.ops);
        expect(rs5.ops).toEqual(rs0.ops);
        expect(rs0.ops).toEqual(rm0.ops);

        // Animated mode has strictly +6 fill ops over calm mode on 1280x720
        const animRec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(
            animRec.ctx,
            makeParams(LAYOUT_1280, { floor, isBoss, elapsedSec: 1.5, reducedMotion: false, reducedStimulus: false }),
          ),
        ).toBe(true);
        expect(animRec.paints.length - rm0.paints.length).toBe(EXPECTED_MOTE_COUNT);
      }
    }
  });

  it('automatically skips ambient motes on tiny daises (64x48 & tiny-2x2) with 0 delta and keeps all poly/ellipse bounds inside [0, w] x [0, h] across tiny & edge-hugging layouts', () => {
    const collectContainmentViolations = (
      layout: LayoutSpec,
      floor: FloorNumber,
      isBoss: boolean,
      paints: readonly RecordedPaintOp[],
      violations: string[],
    ): void => {
      for (let pIdx = 0; pIdx < paints.length; pIdx += 1) {
        const paint = paints[pIdx]!;
        const halfLw = paint.kind === 'stroke' ? paint.lineWidth * 0.5 : 0;

        for (const sp of paint.subpaths) {
          if (sp.kind === 'poly') {
            let minX = Number.POSITIVE_INFINITY;
            let maxX = Number.NEGATIVE_INFINITY;
            let minY = Number.POSITIVE_INFINITY;
            let maxY = Number.NEGATIVE_INFINITY;
            for (const pt of sp.pts) {
              if (pt.x - halfLw < minX) minX = pt.x - halfLw;
              if (pt.x + halfLw > maxX) maxX = pt.x + halfLw;
              if (pt.y - halfLw < minY) minY = pt.y - halfLw;
              if (pt.y + halfLw > maxY) maxY = pt.y + halfLw;
            }
            if (minX < -1e-9 || maxX > layout.width + 1e-9 || minY < -1e-9 || maxY > layout.height + 1e-9) {
              violations.push(
                `${layout.label} F${floor} boss=${isBoss} paint#${pIdx} poly lw=${paint.lineWidth} bounds=[${minX.toFixed(4)}..${maxX.toFixed(4)}]x[${minY.toFixed(4)}..${maxY.toFixed(4)}] vs [0..${layout.width}]x[0..${layout.height}]`,
              );
              break;
            }
          } else {
            const minX = sp.cx - sp.rx - halfLw;
            const maxX = sp.cx + sp.rx + halfLw;
            const minY = sp.cy - sp.ry - halfLw;
            const maxY = sp.cy + sp.ry + halfLw;
            if (minX < -1e-9 || maxX > layout.width + 1e-9 || minY < -1e-9 || maxY > layout.height + 1e-9) {
              violations.push(
                `${layout.label} F${floor} boss=${isBoss} paint#${pIdx} ellipse lw=${paint.lineWidth} bounds=[${minX.toFixed(4)}..${maxX.toFixed(4)}]x[${minY.toFixed(4)}..${maxY.toFixed(4)}] vs [0..${layout.width}]x[0..${layout.height}]`,
              );
              break;
            }
          }
        }
      }
    };

    // Edge-hugging 360x140 (outerRx=170/175, outerRy=65/67) and wide-mobile (360x640@outerRx=155) stroke-inclusive containment checks
    const edgeHuggingLayouts: readonly LayoutSpec[] = [
      {
        label: '360x140-edge-hugging-boss',
        width: 360,
        height: 140,
        daisCx: 180,
        daisCy: 70,
        outerRx: 170,
        outerRy: 65,
        innerRx: 140,
        innerRy: 50,
      },
      {
        label: '360x140-tight-edge-hugging',
        width: 360,
        height: 140,
        daisCx: 180,
        daisCy: 70,
        outerRx: 175,
        outerRy: 67,
        innerRx: 140,
        innerRy: 50,
      },
      {
        label: '360x640-mobile-outerRx155',
        width: 360,
        height: 640,
        daisCx: 180,
        daisCy: 335,
        outerRx: 155,
        outerRy: 50,
        innerRx: 120,
        innerRy: 38,
      },
    ];
    const edgeViolations: string[] = [];
    for (const edgeLayout of edgeHuggingLayouts) {
      for (const floor of ALL_FLOORS) {
        for (const isBoss of [false, true]) {
          const rec = createRecordingCtx();
          expect(
            drawFloorBattleDaisAtmosphere(
              rec.ctx,
              makeParams(edgeLayout, { floor, elapsedSec: 1.5, isBoss }),
            ),
            `${edgeLayout.label} F${floor} boss=${isBoss}`,
          ).toBe(true);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getNonFiniteArgs()).toEqual([]);
          collectContainmentViolations(edgeLayout, floor, isBoss, rec.paints, edgeViolations);
        }
      }
    }
    expect(edgeViolations, 'edge-hugging layouts stroke-inclusive containment').toEqual([]);

    const tinyLayouts: readonly LayoutSpec[] = [
      LAYOUT_TINY_64,
      LAYOUT_TINY_2,
      {
        label: 'tiny-1x1',
        width: 1,
        height: 1,
        daisCx: 0.5,
        daisCy: 0.5,
        outerRx: 0.5,
        outerRy: 0.5,
        innerRx: 0.25,
        innerRy: 0.25,
      },
    ];
    const tinyViolations: string[] = [];
    for (const tinyLayout of tinyLayouts) {
      for (const floor of ALL_FLOORS) {
        for (const isBoss of [false, true]) {
          const { motePaints, animRec } = captureAnimatedMoteDelta(floor, tinyLayout, 1.5, isBoss);
          expect(motePaints.length, `${tinyLayout.label} F${floor} boss=${isBoss} must skip motes`).toBe(0);
          expect(animRec.getSaveDepth()).toBe(0);
          expect(animRec.getNonFiniteArgs()).toEqual([]);
          collectContainmentViolations(tinyLayout, floor, isBoss, animRec.paints, tinyViolations);
        }
      }
    }
    expect(tinyViolations, 'tiny layouts (64x48, tiny-2x2 & tiny-1x1) stroke-inclusive containment').toEqual([]);

    // Standard viewports (1280x720, 1024x640, 800x600, 360x640@outerRx=140) must remain 100% bit-identical across 1F–5F
    for (const stdLayout of [LAYOUT_1280, LAYOUT_1024, LAYOUT_800, LAYOUT_360]) {
      // 1F corner brackets: exact outerRx*0.93 / outerRy*1.13
      const rec1 = createRecordingCtx();
      const pal1 = getFloorBattleAtmospherePalette(1);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec1.ctx,
          makeParams(stdLayout, { floor: 1, elapsedSec: 1.5, isBoss: false, reducedMotion: true }),
        ),
      ).toBe(true);
      const f1Brackets = rec1.paints.find((p) => p.kind === 'stroke' && p.style === pal1.accentStroke && p.subpaths.length === 4);
      expect(f1Brackets?.subpaths[0]?.kind === 'poly' && f1Brackets.subpaths[0].pts[1]?.x).toBe(
        stdLayout.daisCx - stdLayout.outerRx * 0.93,
      );
      expect(f1Brackets?.subpaths[0]?.kind === 'poly' && f1Brackets.subpaths[0].pts[1]?.y).toBe(
        stdLayout.daisCy - stdLayout.outerRy * 1.13,
      );

      // 2F stele tablets: exact outerRy*1.105 center offset
      const rec2 = createRecordingCtx();
      const pal2 = getFloorBattleAtmospherePalette(2);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec2.ctx,
          makeParams(stdLayout, { floor: 2, elapsedSec: 1.5, isBoss: false, reducedMotion: true }),
        ),
      ).toBe(true);
      const f2NorthStele = rec2.paints.find((p) => p.kind === 'stroke' && p.style === pal2.secondaryStroke && p.pathClosed);
      const f2NorthYs = f2NorthStele!.pathPoints.map((pt) => pt.y);
      expect((Math.min(...f2NorthYs) + Math.max(...f2NorthYs)) * 0.5).toBeCloseTo(
        stdLayout.daisCy - stdLayout.outerRy * 1.105,
        12,
      );

      // 3F corner brackets, E/W rails, and outer rim arcs: exact unclamped geometry
      const rec3 = createRecordingCtx();
      const pal3 = getFloorBattleAtmospherePalette(3);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec3.ctx,
          makeParams(stdLayout, { floor: 3, elapsedSec: 1.5, isBoss: false, reducedMotion: true }),
        ),
      ).toBe(true);
      const f3Brackets = rec3.paints.find((p) => p.kind === 'stroke' && p.style === pal3.secondaryStroke && p.subpaths.length === 8);
      expect(f3Brackets?.subpaths[0]?.kind === 'poly' && f3Brackets.subpaths[0].pts[1]?.x).toBe(
        stdLayout.daisCx - stdLayout.outerRx * 0.92,
      );
      expect(f3Brackets?.subpaths[0]?.kind === 'poly' && f3Brackets.subpaths[0].pts[1]?.y).toBe(
        stdLayout.daisCy - stdLayout.outerRy * 1.15,
      );
      const f3Rails = rec3.paints.find((p) => p.kind === 'stroke' && p.style === pal3.accentStroke && p.subpaths.length === 14);
      expect(f3Rails?.subpaths[0]?.kind === 'poly' && f3Rails.subpaths[0].pts[0]?.x).toBe(
        stdLayout.daisCx - stdLayout.outerRx * 1.04,
      );
      const f3RimArc = rec3.paints.find(
        (p) => p.kind === 'stroke' && p.style === pal3.ambientRimStroke && p.subpaths[0]?.kind === 'ellipse',
      );
      expect(f3RimArc?.subpaths[0]?.kind === 'ellipse' && f3RimArc.subpaths[0].rx).toBe(stdLayout.outerRx * 1.03);
      expect(f3RimArc?.subpaths[0]?.kind === 'ellipse' && f3RimArc.subpaths[0].ry).toBe(stdLayout.outerRy * 1.06);

      // 4F aqueduct troughs: exact outerRy*0.985 center offset
      const rec4 = createRecordingCtx();
      const pal4 = getFloorBattleAtmospherePalette(4);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec4.ctx,
          makeParams(stdLayout, { floor: 4, elapsedSec: 1.5, isBoss: false, reducedMotion: true }),
        ),
      ).toBe(true);
      const f4NorthTrough = rec4.paints.find((p) => p.kind === 'stroke' && p.style === pal4.primaryStroke && p.pathClosed);
      const f4NorthYs = f4NorthTrough!.pathPoints.map((pt) => pt.y);
      expect((Math.min(...f4NorthYs) + Math.max(...f4NorthYs)) * 0.5).toBeCloseTo(
        stdLayout.daisCy - stdLayout.outerRy * 0.985,
        12,
      );

      // 5F wash, tiers, E/W cardinal tuning ticks, and Boss rings: exact unclamped geometry
      const rec = createRecordingCtx();
      const pal5 = getFloorBattleAtmospherePalette(5);
      expect(
        drawFloorBattleDaisAtmosphere(
          rec.ctx,
          makeParams(stdLayout, { floor: 5, elapsedSec: 1.5, isBoss: true, reducedMotion: true }),
        ),
      ).toBe(true);
      const wash = rec.paints[0]!;
      expect(wash.subpaths[0]?.kind).toBe('ellipse');
      if (wash.subpaths[0]?.kind === 'ellipse') {
        expect(wash.subpaths[0].rx).toBe(stdLayout.outerRx * 1.18);
        expect(wash.subpaths[0].ry).toBe(stdLayout.outerRy * 1.24);
      }
      const f5Ticks = rec.paints.find((p) => p.kind === 'stroke' && p.style === pal5.secondaryStroke && p.subpaths.length === 4);
      expect(f5Ticks?.subpaths[0]?.kind === 'poly' && f5Ticks.subpaths[0].pts[1]?.x).toBe(
        stdLayout.daisCx + stdLayout.outerRx * 1.07,
      );
      const ellipseStrokes = rec.paints.filter(
        (p) => p.kind === 'stroke' && p.subpaths.length === 1 && p.subpaths[0]?.kind === 'ellipse',
      );
      const hasEllipse = (rx: number, ry: number): boolean =>
        ellipseStrokes.some((p) => {
          const sp = p.subpaths[0]!;
          return sp.kind === 'ellipse' && sp.rx === rx && sp.ry === ry;
        });
      expect(hasEllipse(stdLayout.outerRx * 1.03, stdLayout.outerRy * 1.0), `${stdLayout.label} 5F tier1`).toBe(true);
      expect(hasEllipse(stdLayout.outerRx * 1.1025, stdLayout.outerRy * 1.1575), `${stdLayout.label} 5F tier2`).toBe(true);
      expect(hasEllipse(stdLayout.outerRx * 1.18, stdLayout.outerRy * 1.24), `${stdLayout.label} 5F tier3`).toBe(true);
      const isFullEllipse = (p: RecordedPaintOp): boolean => {
        const sp = p.subpaths[0];
        return sp !== undefined && sp.kind === 'ellipse' && sp.end - sp.start >= Math.PI * 2 - 1e-6;
      };
      const bossAura = ellipseStrokes.find((p) => p.style === pal5.bossOuterRim && isFullEllipse(p));
      const bossComp = ellipseStrokes.find((p) => p.style === pal5.bossInnerAccent && isFullEllipse(p));
      expect(bossAura?.subpaths[0]?.kind === 'ellipse' && bossAura.subpaths[0].rx).toBe(stdLayout.outerRx * 1.12);
      expect(bossAura?.subpaths[0]?.kind === 'ellipse' && bossAura.subpaths[0].ry).toBe(stdLayout.outerRy * 1.185);
      expect(bossComp?.subpaths[0]?.kind === 'ellipse' && bossComp.subpaths[0].rx).toBe(stdLayout.outerRx * 1.085);
      expect(bossComp?.subpaths[0]?.kind === 'ellipse' && bossComp.subpaths[0].ry).toBe(stdLayout.outerRy * 1.13);
    }
  });

  it('keeps every mote vertex inside [1, w-1] x [1, h-1], clear of top banner safe zone, clear of central unit arena, and inside desktop bottom banner across 1280x720..360x640', () => {
    const resolveBannerBottomY = (h: number): number =>
      h <= 680 ? h - 252 : h <= 780 ? h - 280 : h - 356;
    const sampleTimes = [0, 1.366, 3.5, 6.2, 9.8];

    for (const layout of ACTIVE_VIEWPORT_LAYOUTS) {
      const bannerBottomY = resolveBannerBottomY(layout.height);
      for (const floor of ALL_FLOORS) {
        for (const t of sampleTimes) {
          const { motePaints } = captureAnimatedMoteDelta(floor, layout, t, false);
          expect(motePaints.length, `${layout.label} F${floor} t=${t}`).toBe(EXPECTED_MOTE_COUNT);

          for (let mIdx = 0; mIdx < motePaints.length; mIdx += 1) {
            const m = motePaints[mIdx]!;
            const c = polygonCentroid(m.pathPoints);
            // Outer shadow ring band: never intrude into central unit standing interior (r_outer < 0.95)
            const rOuter = Math.hypot(
              (c.x - layout.daisCx) / layout.outerRx,
              (c.y - layout.daisCy) / layout.outerRy,
            );
            expect(
              rOuter,
              `${layout.label} F${floor} t=${t} mote#${mIdx} must orbit outer shadow ring band`,
            ).toBeGreaterThanOrEqual(1.0);

            // Every vertex strictly inside [1, width - 1] x [64, height - 1]
            for (const pt of m.pathPoints) {
              expect(pt.x, `${layout.label} F${floor} x >= 1`).toBeGreaterThanOrEqual(1);
              expect(pt.x, `${layout.label} F${floor} x <= w-1`).toBeLessThanOrEqual(layout.width - 1);
              expect(pt.y, `${layout.label} F${floor} y >= 64 top banner safe zone`).toBeGreaterThanOrEqual(64);
              expect(pt.y, `${layout.label} F${floor} y <= h-1`).toBeLessThanOrEqual(layout.height - 1);
              if (layout === LAYOUT_1280 || layout === LAYOUT_1024) {
                expect(
                  pt.y,
                  `${layout.label} F${floor} desktop mote y <= bannerBottomY(${bannerBottomY})`,
                ).toBeLessThanOrEqual(bannerBottomY);
              }
            }
          }
        }
      }
    }

    // Compact-landscape (< 480px tall), top-shifted, and wide-dais layouts:
    // Every emitted mote must clear top banner (>= 48) AND never be shoved into central standing interior (rOuter >= 1.0)
    const constrainedMoteLayouts: readonly LayoutSpec[] = [
      {
        label: '800x450-compact-landscape',
        width: 800,
        height: 450,
        daisCx: 400,
        daisCy: 90,
        outerRx: 200,
        outerRy: 50,
        innerRx: 160,
        innerRy: 38,
      },
      {
        label: '800x480-top-shifted',
        width: 800,
        height: 480,
        daisCx: 400,
        daisCy: 90,
        outerRx: 220,
        outerRy: 50,
        innerRx: 180,
        innerRy: 38,
      },
      {
        label: '200x200-wide-dais',
        width: 200,
        height: 200,
        daisCx: 100,
        daisCy: 100,
        outerRx: 160,
        outerRy: 45,
        innerRx: 120,
        innerRy: 34,
      },
    ];
    for (const layout of constrainedMoteLayouts) {
      for (const floor of ALL_FLOORS) {
        for (const t of sampleTimes) {
          const { motePaints } = captureAnimatedMoteDelta(floor, layout, t, false);
          expect(
            motePaints.length,
            `${layout.label} F${floor} t=${t} should emit surviving non-intruding motes`,
          ).toBeGreaterThan(0);

          for (let mIdx = 0; mIdx < motePaints.length; mIdx += 1) {
            const m = motePaints[mIdx]!;
            const c = polygonCentroid(m.pathPoints);
            const rOuter = Math.hypot(
              (c.x - layout.daisCx) / layout.outerRx,
              (c.y - layout.daisCy) / layout.outerRy,
            );
            expect(
              rOuter,
              `${layout.label} F${floor} t=${t} mote#${mIdx} must not intrude into central standing zone`,
            ).toBeGreaterThanOrEqual(1.0);
            for (const pt of m.pathPoints) {
              expect(pt.x, `${layout.label} F${floor} x >= 1`).toBeGreaterThanOrEqual(1);
              expect(pt.x, `${layout.label} F${floor} x <= w-1`).toBeLessThanOrEqual(layout.width - 1);
              expect(pt.y, `${layout.label} F${floor} y >= 48 top banner reserve`).toBeGreaterThanOrEqual(48);
              expect(pt.y, `${layout.label} F${floor} y <= h-1`).toBeLessThanOrEqual(layout.height - 1);
            }
          }

          expect(
            motePaints.length,
            `${layout.label} F${floor} t=${t} should omit intruding slots instead of shoving onto arena`,
          ).toBeLessThan(EXPECTED_MOTE_COUNT);
        }
      }
    }
  });
});

// =============================================================================
// 6. 1px Multi-Layer Raster Luminance Restraint (L <= 0.045, Normal + Machado CVD)
// =============================================================================

describe('Stage 7 R23B #4: 1px Multi-Layer Raster Composited Luminance (L <= 0.045, Normal + Machado P/D/T CVD)', () => {
  it('keeps every rasterized pixel touched by 1F–5F ambient motes strictly <= 0.045 across Normal/Boss x 1280x720, 1024x640 & 360x640 x radial/fallback x Normal+P/D/T CVD', () => {
    // Covers exact p=0.50 peak alpha phase for all 6 slots (slots 0..5 -> t=5.04, 3.12, 1.08, 11.04, 9.12, 7.2) + breath peak 1.366
    const sampleTimes = [1.08, 1.366, 3.12, 5.04, 7.2, 9.12, 11.04];

    for (const floor of ALL_FLOORS) {
      const substrates = [
        { name: 'PALETTE.bgAbyss', rgb: rgbFromHex(PALETTE.bgAbyss) },
        { name: 'PALETTE.inkDeep', rgb: rgbFromHex(PALETTE.inkDeep) },
        { name: 'PALETTE.bgIndigo', rgb: rgbFromHex(PALETTE.bgIndigo) },
        { name: `floor${floor}.floorBase`, rgb: rgbFromHex(FLOOR_THEMES[floor].palette.floorBase) },
      ];

      for (const layout of [LAYOUT_1280, LAYOUT_1024, LAYOUT_360]) {
        for (const isBoss of [false, true]) {
          for (const omitRadialGradient of [false, true]) {
            for (const t of sampleTimes) {
              const calmNormal = createRecordingCtx({ omitRadialGradient });
              const animRec = createRecordingCtx({ omitRadialGradient });
              const base = makeParams(layout, { floor, elapsedSec: t });

              expect(
                drawFloorBattleDaisAtmosphere(calmNormal.ctx, {
                  ...base,
                  isBoss: false,
                  reducedMotion: true,
                }),
              ).toBe(true);
              expect(
                drawFloorBattleDaisAtmosphere(animRec.ctx, {
                  ...base,
                  isBoss,
                  reducedMotion: false,
                }),
              ).toBe(true);

              const moteStart = calmNormal.paints.length;
              const moteIndices = Array.from({ length: EXPECTED_MOTE_COUNT }, (_, i) => moteStart + i);
              expect(animRec.paints.length).toBeGreaterThanOrEqual(moteStart + EXPECTED_MOTE_COUNT);

              const { violations, testedPixels } = findMoteZoneLuminanceViolations(
                animRec.paints,
                moteIndices,
                substrates,
                0.045,
              );
              expect(
                testedPixels,
                `F${floor} ${layout.label} boss=${isBoss} t=${t} must rasterize real mote pixels`,
              ).toBeGreaterThan(0);
              expect(
                violations,
                `F${floor} ${layout.label} boss=${isBoss} fallback=${omitRadialGradient} t=${t} L <= 0.045`,
              ).toEqual([]);
            }
          }
        }
      }
    }
  });

  it('respects caller globalAlpha < 1 on all ambient mote fills', () => {
    for (const floor of ALL_FLOORS) {
      const { motePaints } = captureAnimatedMoteDelta(floor, LAYOUT_1280, 1.5, false, {
        initialAlpha: 0.4,
      });
      expect(motePaints.length).toBe(EXPECTED_MOTE_COUNT);
      for (const m of motePaints) {
        expect(m.globalAlpha).toBeLessThanOrEqual(0.4 + 1e-9);
      }
    }
  });
});

// =============================================================================
// 7. Hostile Throwing Context Resilience, Zero Churn & Static Redlines
// =============================================================================

describe('Stage 7 R23B #5: Hostile Canvas Resilience, Zero Map.set Churn & Static Redlines', () => {
  it('degrades cleanly with 0 uncaught throws and saveDepth === 0 under hostile canvas setters/getters and unwinds cleanly on mid-mote fill/lineTo throws', () => {
    const hostileConfigs: ReadonlyArray<{ readonly label: string; readonly opts: MockCanvasOptions }> = [
      { label: 'throwOnGlobalAlphaGet', opts: { throwOnGlobalAlphaGet: true } },
      { label: 'throwOnGlobalAlphaSet', opts: { throwOnGlobalAlphaSet: true } },
      { label: 'throwOnEllipse+SetLineDash+Caps', opts: { throwOnEllipse: true, throwOnSetLineDash: true, throwOnLineCap: true, throwOnLineJoin: true } },
      { label: 'throwOnRadialGradient', opts: { throwOnRadialGradient: true } },
    ];

    for (const cfg of hostileConfigs) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx(cfg.opts);
        let ok = false;
        expect(() => {
          ok = drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams(LAYOUT_1280, { floor, elapsedSec: 1.5, isBoss: true }),
          );
        }, `${cfg.label} F${floor}`).not.toThrow();
        expect(ok).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getNonFiniteArgs()).toEqual([]);
      }
    }

    // Mid-mote fill() throw unwinds saveDepth === 0 cleanly on every floor
    for (const floor of ALL_FLOORS) {
      const calm = createRecordingCtx();
      expect(
        drawFloorBattleDaisAtmosphere(
          calm.ctx,
          makeParams(LAYOUT_1280, { floor, elapsedSec: 1.5, isBoss: false, reducedMotion: true }),
        ),
      ).toBe(true);
      const calmFills = calm.opCounts.fill ?? 0;

      const midThrowRec = createRecordingCtx({
        throwOnOp: { op: 'fill', atCall: calmFills + 3 },
      });
      expect(() =>
        drawFloorBattleDaisAtmosphere(
          midThrowRec.ctx,
          makeParams(LAYOUT_1280, { floor, elapsedSec: 1.5, isBoss: false, reducedMotion: false }),
        ),
      ).toThrow(/Injected mid-mote failure/);
      expect(midThrowRec.getSaveDepth(), `F${floor} mid-mote throw must restore saveDepth === 0`).toBe(0);
    }
  });

  it('incurs zero Map.prototype.set churn, zero Math.random(), and zero shadowBlur writes across animated 1F–5F draws', () => {
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const randSpy = vi.spyOn(Math, 'random');

    for (let step = 0; step < 6; step += 1) {
      for (const floor of ALL_FLOORS) {
        const rec = createRecordingCtx();
        expect(
          drawFloorBattleDaisAtmosphere(
            rec.ctx,
            makeParams(LAYOUT_1280, { floor, elapsedSec: step * 1.9, isBoss: step % 2 === 0 }),
          ),
        ).toBe(true);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getShadowBlurWrites()).toBe(0);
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
    expect(src).not.toMatch(/\.setLineDash\s*\(\s*\[/);
    expect(src).not.toMatch(/setLineDashSafe\s*\([^,)]*,\s*\[/);
    const drawEntryIdx = src.indexOf('function drawAmbientDaisWash');
    expect(drawEntryIdx).toBeGreaterThan(0);
    expect(src.slice(drawEntryIdx)).not.toContain('withAlpha(');
    expect(src).toContain('drawFloorAmbientDaisMotes');
  });
});
