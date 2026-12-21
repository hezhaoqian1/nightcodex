import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  VIEWPORT,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import {
  FLOOR_THEMES,
  type FloorNumber,
  type FloorThemeSpec,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  BELL_RESONANCE_CHIME_WAVE,
  CHAMBER_FRAMING_PIGMENTS,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawSpecialRoomChamberFramingOverlay,
  releaseTileFloorCache,
  type ChamberFramingFloor,
  type ChamberFramingRoomMarker,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Colorimetry, WCAG 2.1 AA, CIE76 dE76, Hue & Machado (2009) Severity-1.0 CVD
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Lab {
  readonly L: number;
  readonly a: number;
  readonly b: number;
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

const CVD_MATRICES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

const CHAMBER_FLOORS: readonly ChamberFramingFloor[] = [2, 4, 5];

const CHAMBER_ROOMS: readonly ChamberFramingRoomMarker[] = [
  'sanctuary',
  'vault',
  'altar',
  'relic',
  'elite',
  'boss',
  'secret',
];

const EXPECTED_HEXES: Readonly<
  Record<ChamberFramingFloor, Readonly<Record<ChamberFramingRoomMarker, readonly [string, string]>>>
> = {
  2: {
    sanctuary: ['#06112E', '#071436'],
    vault: ['#301503', '#351803'],
    altar: ['#2C0840', '#320A49'],
    relic: ['#100D36', '#13103F'],
    elite: ['#421104', '#481304'],
    boss: ['#470002', '#4D0305'],
    secret: ['#410929', '#480B2E'],
  },
  4: {
    sanctuary: ['#071C40', '#08214A'],
    vault: ['#391C01', '#3E1D00'],
    altar: ['#36094E', '#3D0B58'],
    relic: ['#171248', '#1B1652'],
    elite: ['#430F00', '#481000'],
    boss: ['#480000', '#4E0202'],
    secret: ['#440128', '#4B042D'],
  },
  5: {
    sanctuary: ['#04271D', '#042D22'],
    vault: ['#381E03', '#3C1F00'],
    altar: ['#3F0142', '#460549'],
    relic: ['#061E41', '#07234B'],
    elite: ['#430F00', '#481101'],
    boss: ['#480002', '#4E0204'],
    secret: ['#44011D', '#4C0422'],
  },
};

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

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rgbToLab(rgb: Rgb): Lab {
  const rl = channelToLinear(rgb.r);
  const gl = channelToLinear(rgb.g);
  const bl = channelToLinear(rgb.b);
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = (0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl) / 1.0;
  const z = (0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return {
    L: 116 * f(y) - 16,
    a: 500 * (f(x) - f(y)),
    b: 200 * (f(y) - f(z)),
  };
}

function deltaE76(c1: Rgb, c2: Rgb): number {
  const lab1 = rgbToLab(c1);
  const lab2 = rgbToLab(c2);
  return Math.hypot(lab1.L - lab2.L, lab1.a - lab2.a, lab1.b - lab2.b);
}

function rgbHueDeg(rgb: Rgb): number {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d === 0) return 0;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function parseRgbaOrHex(color: string): { readonly rgb: Rgb; readonly a: number } | null {
  if (color.startsWith('#') && color.length === 7) {
    return { rgb: hexToRgb(color), a: 1 };
  }
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(color);
  if (m === null) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const a = Number(m[4]);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
    return null;
  }
  return { rgb: { r, g, b }, a };
}

function findContinuousExtremum(
  fn: (t: number) => number,
  periodSec: number,
  kind: 'min' | 'max',
): number {
  const steps = 64;
  let bestT = 0;
  let bestVal = fn(0);
  for (let i = 1; i <= steps; i += 1) {
    const t = (i / steps) * periodSec;
    const v = fn(t);
    if ((kind === 'max' && v > bestVal) || (kind === 'min' && v < bestVal)) {
      bestVal = v;
      bestT = t;
    }
  }
  let lo = bestT - periodSec / steps;
  let hi = bestT + periodSec / steps;
  const phi = (Math.sqrt(5) - 1) * 0.5;
  for (let iter = 0; iter < 32; iter += 1) {
    const m1 = hi - (hi - lo) * phi;
    const m2 = lo + (hi - lo) * phi;
    const v1 = fn(m1);
    const v2 = fn(m2);
    if ((kind === 'max' && v1 < v2) || (kind === 'min' && v1 > v2)) {
      lo = m1;
    } else {
      hi = m2;
    }
  }
  return fn((lo + hi) * 0.5);
}

// =============================================================================
// Headless Canvas2D Recording Harness, Hostile Alpha Stubs & Spy Offscreen DOM
// =============================================================================

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

type HostileAlphaMode =
  | 'readonly-getter'
  | 'nan-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface Point2D {
  readonly x: number;
  readonly y: number;
}

interface SubPath {
  readonly points: Point2D[];
  closed: boolean;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PathBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
}

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface RecordedRadialGradient {
  readonly r1: number;
  readonly stops: RecordedGradientStop[];
}

interface RecordedOp {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly lineDash: readonly number[];
  readonly subPaths: readonly SubPath[];
  readonly arcs: readonly RecordedArc[];
  readonly rect: RecordedRect | null;
  readonly bounds: PathBounds | null;
  readonly clipRects: readonly RecordedRect[];
}

interface RecordedClip {
  readonly seq: number;
  readonly rects: readonly RecordedRect[];
}

interface RecorderOptions {
  readonly initialAlpha?: number;
  readonly initialLineDash?: readonly number[];
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileAlphaMode;
  readonly throwOnFillIndex?: number;
  readonly throwOnStrokeIndex?: number;
  readonly omitClosePath?: boolean;
  readonly omitSetLineDash?: boolean;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly clips: RecordedClip[];
  readonly styles: string[];
  readonly fillStyleWrites: string[];
  readonly strokeStyleWrites: string[];
  readonly radialGradients: RecordedRadialGradient[];
  readonly nonFiniteCalls: string[];
  readonly counts: {
    save: number;
    restore: number;
    arc: number;
    rect: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    drawImage: number;
    lighterOps: number;
  };
  readonly getSaveDepth: () => number;
  readonly getAlpha: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly rec: RecorderHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface SpyDomHandle {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly findVignetteCanvas: () => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function computeSubPathsBounds(subPaths: readonly SubPath[]): PathBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < subPaths.length; i += 1) {
    const sp = subPaths[i];
    if (sp === undefined) continue;
    for (let j = 0; j < sp.points.length; j += 1) {
      const pt = sp.points[j];
      if (pt === undefined) continue;
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
  };
}

function createRecorder(options: RecorderOptions = {}): RecorderHandle {
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwOnFillIndex = options.throwOnFillIndex;
  const throwOnStrokeIndex = options.throwOnStrokeIndex;
  const omitClosePath = options.omitClosePath ?? false;
  const omitSetLineDash = options.omitSetLineDash ?? false;

  const ops: RecordedOp[] = [];
  const clips: RecordedClip[] = [];
  const styles: string[] = [];
  const fillStyleWrites: string[] = [];
  const strokeStyleWrites: string[] = [];
  const radialGradients: RecordedRadialGradient[] = [];
  const nonFiniteCalls: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    arc: 0,
    rect: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    drawImage: 0,
    lighterOps: 0,
  };

  interface Snap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    lineDash: number[];
    alphaVal: number;
    compositeOp: GlobalCompositeOperation;
    tx: number;
    ty: number;
    activeClipRects: RecordedRect[];
  }

  let seq = 0;
  let saveDepth = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let lineDashVal: number[] = [...(options.initialLineDash ?? [])];
  let alphaVal = initialAlpha;
  let compositeOpVal: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let activeClipRects: RecordedRect[] = [];
  const stack: Snap[] = [];

  let pathSubPaths: SubPath[] = [];
  let currentSubPath: SubPath | null = null;
  let pathArcs: RecordedArc[] = [];
  let pathRects: RecordedRect[] = [];
  let fillAttempt = 0;
  let strokeAttempt = 0;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.join(',')})`);
        break;
      }
    }
  };

  const styleStr = (v: unknown): string => (typeof v === 'string' ? v : '[object]');

  const rawCtx: Record<string, unknown> = {
    save(): void {
      counts.save += 1;
      saveDepth += 1;
      stack.push({
        fillStyle: fillStyleVal,
        strokeStyle: strokeStyleVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        alphaVal,
        compositeOp: compositeOpVal,
        tx,
        ty,
        activeClipRects: [...activeClipRects],
      });
    },
    restore(): void {
      counts.restore += 1;
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined && !nonSnapshotting) {
        fillStyleVal = snap.fillStyle;
        strokeStyleVal = snap.strokeStyle;
        lineWidthVal = snap.lineWidth;
        lineCapVal = snap.lineCap;
        lineJoinVal = snap.lineJoin;
        lineDashVal = snap.lineDash;
        alphaVal = snap.alphaVal;
        compositeOpVal = snap.compositeOp;
        tx = snap.tx;
        ty = snap.ty;
        activeClipRects = snap.activeClipRects;
      }
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx;
      ty += dy;
    },
    scale(): void {
      // no-op
    },
    rotate(): void {
      // no-op
    },
    beginPath(): void {
      pathSubPaths = [];
      currentSubPath = null;
      pathArcs = [];
      pathRects = [];
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const sp: SubPath = { points: [{ x: x + tx, y: y + ty }], closed: false };
      pathSubPaths.push(sp);
      currentSubPath = sp;
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      if (currentSubPath === null) {
        const sp: SubPath = { points: [{ x: x + tx, y: y + ty }], closed: false };
        pathSubPaths.push(sp);
        currentSubPath = sp;
      } else {
        currentSubPath.points.push({ x: x + tx, y: y + ty });
      }
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      if (currentSubPath !== null) {
        currentSubPath.points.push({ x: cpx + tx, y: cpy + ty }, { x: x + tx, y: y + ty });
      }
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      if (currentSubPath !== null) {
        currentSubPath.points.push({ x: x + tx, y: y + ty });
      }
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      counts.arc += 1;
      checkFinite('arc', [x, y, r, sa, ea]);
      pathArcs.push({ x: x + tx, y: y + ty, r });
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      checkFinite('ellipse', [x, y, rx, ry]);
      pathArcs.push({ x: x + tx, y: y + ty, r: Math.max(rx, ry) });
    },
    rect(x: number, y: number, w: number, h: number): void {
      counts.rect += 1;
      checkFinite('rect', [x, y, w, h]);
      pathRects.push({ x: x + tx, y: y + ty, w, h });
    },
    clip(): void {
      counts.clip += 1;
      seq += 1;
      const snapshot = [...pathRects];
      activeClipRects = snapshot;
      clips.push({ seq, rects: snapshot });
    },
    fill(): void {
      if (throwOnFillIndex !== undefined && fillAttempt === throwOnFillIndex) {
        fillAttempt += 1;
        throw new Error('synthetic-fill-error');
      }
      fillAttempt += 1;
      counts.fill += 1;
      if (compositeOpVal === 'lighter') counts.lighterOps += 1;
      seq += 1;
      const cloned = pathSubPaths.map((sp) => ({
        points: sp.points.map((pt) => ({ x: pt.x, y: pt.y })),
        closed: sp.closed,
      }));
      ops.push({
        seq,
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        subPaths: cloned,
        arcs: [...pathArcs],
        rect: null,
        bounds: computeSubPathsBounds(cloned),
        clipRects: [...activeClipRects],
      });
    },
    stroke(): void {
      if (throwOnStrokeIndex !== undefined && strokeAttempt === throwOnStrokeIndex) {
        strokeAttempt += 1;
        throw new Error('synthetic-stroke-error');
      }
      strokeAttempt += 1;
      counts.stroke += 1;
      if (compositeOpVal === 'lighter') counts.lighterOps += 1;
      seq += 1;
      const cloned = pathSubPaths.map((sp) => ({
        points: sp.points.map((pt) => ({ x: pt.x, y: pt.y })),
        closed: sp.closed,
      }));
      ops.push({
        seq,
        op: 'stroke',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        subPaths: cloned,
        arcs: [...pathArcs],
        rect: null,
        bounds: computeSubPathsBounds(cloned),
        clipRects: [...activeClipRects],
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      checkFinite('fillRect', [x, y, w, h]);
      if (compositeOpVal === 'lighter') counts.lighterOps += 1;
      seq += 1;
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      ops.push({
        seq,
        op: 'fillRect',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        subPaths: [],
        arcs: [],
        rect: r,
        bounds: {
          minX: r.x,
          maxX: r.x + r.w,
          minY: r.y,
          maxY: r.y + r.h,
          cx: r.x + r.w * 0.5,
          cy: r.y + r.h * 0.5,
        },
        clipRects: [...activeClipRects],
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      seq += 1;
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      ops.push({
        seq,
        op: 'strokeRect',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        subPaths: [],
        arcs: [],
        rect: r,
        bounds: {
          minX: r.x,
          maxX: r.x + r.w,
          minY: r.y,
          maxY: r.y + r.h,
          cx: r.x + r.w * 0.5,
          cy: r.y + r.h * 0.5,
        },
        clipRects: [...activeClipRects],
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    drawImage(): void {
      counts.drawImage += 1;
      seq += 1;
      ops.push({
        seq,
        op: 'drawImage',
        style: '[image]',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        subPaths: [],
        arcs: [],
        rect: null,
        bounds: null,
        clipRects: [...activeClipRects],
      });
    },
    getLineDash(): number[] {
      return [...lineDashVal];
    },
    createLinearGradient(): CanvasGradient {
      return {
        addColorStop(_o: number, color: string): void {
          styles.push(color);
        },
      };
    },
    createRadialGradient(
      _x0: number,
      _y0: number,
      _r0: number,
      _x1: number,
      _y1: number,
      r1: number,
    ): CanvasGradient {
      const stops: RecordedGradientStop[] = [];
      radialGradients.push({ r1, stops });
      return {
        addColorStop(offset: number, color: string): void {
          styles.push(color);
          stops.push({ offset, color });
        },
      };
    },
  };

  if (!omitClosePath) {
    rawCtx.closePath = (): void => {
      if (currentSubPath !== null) {
        currentSubPath.closed = true;
      }
    };
  }
  if (!omitSetLineDash) {
    rawCtx.setLineDash = (segments: number[]): void => {
      lineDashVal = [...segments];
    };
  }

  Object.defineProperty(rawCtx, 'fillStyle', {
    get: () => fillStyleVal,
    set: (v: unknown) => {
      fillStyleVal = v;
      if (typeof v === 'string') {
        styles.push(v);
        fillStyleWrites.push(v);
      }
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(rawCtx, 'strokeStyle', {
    get: () => strokeStyleVal,
    set: (v: unknown) => {
      strokeStyleVal = v;
      if (typeof v === 'string') {
        styles.push(v);
        strokeStyleWrites.push(v);
      }
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(rawCtx, 'lineWidth', {
    get: () => lineWidthVal,
    set: (v: number) => {
      checkFinite('lineWidth', [v]);
      lineWidthVal = v;
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(rawCtx, 'lineCap', {
    get: () => lineCapVal,
    set: (v: CanvasLineCap) => {
      lineCapVal = v;
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(rawCtx, 'lineJoin', {
    get: () => lineJoinVal,
    set: (v: CanvasLineJoin) => {
      lineJoinVal = v;
    },
    configurable: true,
    enumerable: true,
  });

  Object.defineProperty(rawCtx, 'globalCompositeOperation', {
    get: () => compositeOpVal,
    set: (v: GlobalCompositeOperation) => {
      compositeOpVal = v;
    },
    configurable: true,
    enumerable: true,
  });

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(rawCtx, ALPHA_PROP, {
      get: () => alphaVal,
      configurable: true,
      enumerable: true,
    });
  } else if (hostileMode === 'nan-getter') {
    Object.defineProperty(rawCtx, ALPHA_PROP, {
      get: () => Number.NaN,
      set: (v: number) => {
        if (Number.isFinite(v) && v >= 0 && v <= 1) alphaVal = v;
      },
      configurable: true,
      enumerable: true,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(rawCtx, ALPHA_PROP, {
      get: () => {
        throw new Error('hostile-alpha-get');
      },
      set: () => {
        throw new Error('hostile-alpha-set');
      },
      configurable: true,
      enumerable: true,
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(rawCtx, ALPHA_PROP, {
      get: () => alphaVal,
      set: () => {
        throw new Error('hostile-alpha-set');
      },
      configurable: true,
      enumerable: true,
    });
  } else {
    Object.defineProperty(rawCtx, ALPHA_PROP, {
      get: () => alphaVal,
      set: (v: number) => {
        checkFinite(ALPHA_PROP, [v]);
        if (Number.isFinite(v) && v >= 0 && v <= 1) {
          alphaVal = v;
        }
      },
      configurable: true,
      enumerable: true,
    });
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    ops,
    clips,
    styles,
    fillStyleWrites,
    strokeStyleWrites,
    radialGradients,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    reset(): void {
      ops.length = 0;
      clips.length = 0;
      styles.length = 0;
      fillStyleWrites.length = 0;
      strokeStyleWrites.length = 0;
      radialGradients.length = 0;
      nonFiniteCalls.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.arc = 0;
      counts.rect = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.drawImage = 0;
      counts.lighterOps = 0;
      seq = 0;
      fillAttempt = 0;
      strokeAttempt = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const canvases: MockOffscreenCanvas[] = [];
  const fakeDoc = {
    createElement(tag: string): unknown {
      if (tag !== 'canvas') return {};
      const rec = createRecorder();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        rec,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });
  return {
    canvases,
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: () => canvases.find((c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height),
    restore(): void {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        Object.defineProperty(globalThis, 'document', {
          value: prevDoc,
          configurable: true,
          writable: true,
        });
      }
    },
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const set = new Set<string>();
  for (const s of styles) {
    if (s.startsWith('rgba(')) set.add(s);
  }
  return [...set].sort();
}

function makeCell(
  x: number,
  y: number,
  overrides: Partial<DungeonRenderCell> & { readonly corridorAxis?: string } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
    ...(overrides.isCorridor !== undefined ? { isCorridor: overrides.isCorridor } : {}),
    ...(overrides.framingMarker !== undefined ? { framingMarker: overrides.framingMarker } : {}),
    ...(overrides.corridorAxis !== undefined ? { corridorAxis: overrides.corridorAxis } : {}),
  } as DungeonRenderCell;
}

function build3x3RoomCells(
  cx: number,
  cy: number,
  centerOverrides: Partial<DungeonRenderCell>,
): DungeonRenderCell[] {
  const out: DungeonRenderCell[] = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) {
        out.push(makeCell(cx, cy, centerOverrides));
      } else {
        out.push(makeCell(cx + dx, cy + dy));
      }
    }
  }
  return out;
}

function tileKeyFromBounds(bounds: PathBounds | null, ox: number, oy: number, ts: number): string {
  if (bounds === null) return 'none';
  return `${Math.floor((bounds.cx - ox) / ts)},${Math.floor((bounds.cy - oy) / ts)}`;
}

function buildFloorRoomView(
  floor: FloorNumber,
  opts: {
    readonly marker?: RoomMarker;
    readonly playerX?: number;
    readonly playerY?: number;
    readonly withTide?: boolean;
  } = {},
): DungeonRenderView {
  const w = 11;
  const h = 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const isWall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (isWall) {
        cells.push(makeCell(x, y, { walkable: false, hasLantern: x === 5 && y === 0 }));
      } else if (x === 3 && y === 3) {
        cells.push(makeCell(x, y, { marker: opts.marker ?? 'sanctuary' }));
      } else if (x === 7 && y === 3) {
        cells.push(makeCell(x, y, { marker: 'secret', walkable: true }));
      } else if (x === 5 && y === 6) {
        cells.push(makeCell(x, y, { marker: 'exit' }));
      } else if (x === 8 && y === 6) {
        cells.push(makeCell(x, y, { marker: 'boss' }));
      } else {
        cells.push(makeCell(x, y));
      }
    }
  }
  let corrodeTide: CorrodeTideRenderState | undefined;
  if (opts.withTide) {
    const floodedMask = new Array<boolean>(w * h).fill(false);
    // Flood the east-side neighbors of sanctuary (3,3) -> (4,2), (4,3), (4,4)
    floodedMask[2 * w + 4] = true;
    floodedMask[3 * w + 4] = true;
    floodedMask[4 * w + 4] = true;
    corrodeTide = {
      phase: 'surge',
      floodedMask,
    };
  }
  return {
    floor,
    width: w,
    height: h,
    playerX: opts.playerX ?? 2,
    playerY: opts.playerY ?? 5,
    cells,
    ...(corrodeTide !== undefined ? { corrodeTide } : {}),
  };
}

function floorHexSet(floor: ChamberFramingFloor): Set<string> {
  const s = new Set<string>();
  const tbl = CHAMBER_FRAMING_PIGMENTS[floor];
  for (const r of CHAMBER_ROOMS) {
    s.add(tbl[r].apron);
    s.add(tbl[r].rail);
  }
  return s;
}

function floorRailHexSet(floor: ChamberFramingFloor): Set<string> {
  const s = new Set<string>();
  const tbl = CHAMBER_FRAMING_PIGMENTS[floor];
  for (const r of CHAMBER_ROOMS) {
    s.add(tbl[r].rail);
  }
  return s;
}

function allRailHexSet(): Set<string> {
  const s = new Set<string>();
  for (const fl of CHAMBER_FLOORS) {
    for (const r of CHAMBER_ROOMS) {
      s.add(CHAMBER_FRAMING_PIGMENTS[fl][r].rail);
    }
  }
  return s;
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  disposeTileCaches();
});

// =============================================================================
// 5-Pillar Comprehensive Regression Suite
// =============================================================================

describe('[WORLD-VIS-SPECIAL-ROOM-2F-4F-5F-CHAMBER-FRAMING] 2F/4F/5F Floor-Authentic 3x3 Chamber Framing & Revealed-Secret Anchor', () => {
  it('Pillar 1: enforces 2F/4F/5F floor isolation, exact Z-order before mist/tide/bell/seals, 3 distinct silhouettes (12v/8v, 6v/5v, 8v/6v), strict bounds (ts=16..64), and per-room style batching', () => {
    // 1a. Direct helper emits 8 aprons + 8 rails for ALL 3 floors x ALL 7 room types
    for (const floor of CHAMBER_FLOORS) {
      const theme = FLOOR_THEMES[floor];
      for (const room of CHAMBER_ROOMS) {
        const rec = createRecorder();
        const cells = build3x3RoomCells(3, 3, { marker: room });
        drawSpecialRoomChamberFramingOverlay(rec.ctx, cells, 0, 0, 48, theme, 0.9, 640, 480);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.counts.arc, `F${floor}/${room}: 0 arc()`).toBe(0);
        expect(rec.counts.lighterOps, `F${floor}/${room}: 0 lighter`).toBe(0);
        expect(extractUniqueRgba(rec.styles), `F${floor}/${room}: 0 withAlpha() churn`).toEqual([]);
        expect(rec.counts.clip, `F${floor}/${room}: single unified FoW clip`).toBe(1);
        expect(rec.fillStyleWrites, `F${floor}/${room}: <= 1 fillStyle write`).toHaveLength(1);
        expect(rec.strokeStyleWrites, `F${floor}/${room}: <= 1 strokeStyle write`).toHaveLength(1);

        const pig = CHAMBER_FRAMING_PIGMENTS[floor][room];
        const fills = rec.ops.filter((o) => o.op === 'fill' && o.style === pig.apron);
        const strokes = rec.ops.filter((o) => o.op === 'stroke' && o.style === pig.rail);
        expect(fills, `F${floor}/${room}: 8 aprons`).toHaveLength(8);
        expect(strokes, `F${floor}/${room}: 8 rails`).toHaveLength(8);
      }
    }

    // 1b. Direct helper strictly emits 0 ops on Floors 1 & 3 and invalid params / ts < 16
    const roomCells = build3x3RoomCells(3, 3, { marker: 'sanctuary' });
    for (const otherFloor of [1, 3] as const) {
      const rec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(rec.ctx, roomCells, 0, 0, 48, FLOOR_THEMES[otherFloor], 0.9, 640, 480);
      expect(rec.ops, `Floor ${otherFloor}: 0 ops`).toHaveLength(0);
      expect(rec.counts.save, `Floor ${otherFloor}: 0 save`).toBe(0);
      expect(rec.counts.clip, `Floor ${otherFloor}: 0 clip`).toBe(0);
    }
    for (const badTs of [0, -16, 8, 12, 15.99, Number.NaN, Number.POSITIVE_INFINITY]) {
      const rec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(rec.ctx, roomCells, 0, 0, badTs, FLOOR_THEMES[2], 0.9, 640, 480);
      expect(rec.ops, `ts=${String(badTs)}: 0 ops`).toHaveLength(0);
    }

    // 1c. 3 Distinct Floor-Authentic Silhouettes & Strict Tile Bounds across ts = 16, 24, 32, 40, 48, 64 & negative origins
    const expectedSilhouettes: Readonly<
      Record<
        ChamberFramingFloor,
        { readonly cardinalVerts: number; readonly cornerVerts: number; readonly minCardRailSp: number; readonly minCornerRailSp: number }
      >
    > = {
      2: { cardinalVerts: 12, cornerVerts: 8, minCardRailSp: 4, minCornerRailSp: 2 },
      4: { cardinalVerts: 6, cornerVerts: 5, minCardRailSp: 5, minCornerRailSp: 2 },
      5: { cardinalVerts: 8, cornerVerts: 6, minCardRailSp: 4, minCornerRailSp: 4 },
    };

    for (const floor of CHAMBER_FLOORS) {
      const spec = expectedSilhouettes[floor];
      const theme = FLOOR_THEMES[floor];
      const pig = CHAMBER_FRAMING_PIGMENTS[floor].vault;

      for (const ts of [16, 24, 32, 40, 48, 64] as const) {
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          build3x3RoomCells(3, 3, { marker: 'vault' }),
          0,
          0,
          ts,
          theme,
          0.6,
          640,
          480,
        );
        expect(rec.nonFiniteCalls, `F${floor} ts=${ts}: 0 non-finite calls`).toEqual([]);
        const fills = rec.ops.filter((o) => o.op === 'fill' && o.style === pig.apron);
        const strokes = rec.ops.filter((o) => o.op === 'stroke' && o.style === pig.rail);
        expect(fills).toHaveLength(8);
        expect(strokes).toHaveLength(8);

        let cardFillCount = 0;
        let cornerFillCount = 0;
        for (const op of fills) {
          const sp = op.subPaths[0];
          expect(sp?.closed, `F${floor} ts=${ts}: closed apron`).toBe(true);
          const vCount = sp?.points.length ?? 0;
          const tk = tileKeyFromBounds(op.bounds, 0, 0, ts);
          const [txs, tys] = tk.split(',');
          const tx = Number(txs) * ts;
          const ty = Number(tys) * ts;
          const isCardinal = Number(txs) === 3 || Number(tys) === 3;
          if (isCardinal) {
            expect(vCount, `F${floor} ts=${ts} cardinal (${tk}) vertex count`).toBe(spec.cardinalVerts);
            cardFillCount += 1;
          } else {
            expect(vCount, `F${floor} ts=${ts} corner (${tk}) vertex count`).toBe(spec.cornerVerts);
            cornerFillCount += 1;
          }
          for (const pt of sp?.points ?? []) {
            expect(pt.x, `F${floor} ts=${ts} fill pt.x >= 0.06*ts`).toBeGreaterThanOrEqual(tx + 0.06 * ts - 1e-6);
            expect(pt.x, `F${floor} ts=${ts} fill pt.x <= 0.94*ts`).toBeLessThanOrEqual(tx + 0.94 * ts + 1e-6);
            expect(pt.y, `F${floor} ts=${ts} fill pt.y >= 0.06*ts`).toBeGreaterThanOrEqual(ty + 0.06 * ts - 1e-6);
            expect(pt.y, `F${floor} ts=${ts} fill pt.y <= 0.94*ts`).toBeLessThanOrEqual(ty + 0.94 * ts + 1e-6);
          }
        }
        expect(cardFillCount).toBe(4);
        expect(cornerFillCount).toBe(4);

        for (const op of strokes) {
          expect(op.lineCap).toBe('butt');
          expect(op.lineJoin).toBe('miter');
          expect(op.lineDash).toEqual([]);
          const tk = tileKeyFromBounds(op.bounds, 0, 0, ts);
          const [txs, tys] = tk.split(',');
          const tx = Number(txs) * ts;
          const ty = Number(tys) * ts;
          const isCardinal = Number(txs) === 3 || Number(tys) === 3;
          expect(op.subPaths.length, `F${floor} ts=${ts} rail subpaths (${tk})`).toBeGreaterThanOrEqual(
            isCardinal ? spec.minCardRailSp : spec.minCornerRailSp,
          );
          // Conservative 90deg miter half-ext = (lw / 2) * sqrt(2); must stay strictly inside tile (maxSpill <= -0.394px)
          const miterExt = op.lineWidth * 0.5 * Math.SQRT2;
          for (const sp of op.subPaths) {
            for (const pt of sp.points) {
              expect(pt.x, `F${floor} ts=${ts} stroke pt.x >= 0.06*ts`).toBeGreaterThanOrEqual(tx + 0.06 * ts - 1e-6);
              expect(pt.x, `F${floor} ts=${ts} stroke pt.x <= 0.94*ts`).toBeLessThanOrEqual(tx + 0.94 * ts + 1e-6);
              expect(pt.y, `F${floor} ts=${ts} stroke pt.y >= 0.06*ts`).toBeGreaterThanOrEqual(ty + 0.06 * ts - 1e-6);
              expect(pt.y, `F${floor} ts=${ts} stroke pt.y <= 0.94*ts`).toBeLessThanOrEqual(ty + 0.94 * ts + 1e-6);
              const spill = Math.max(
                tx - (pt.x - miterExt),
                pt.x + miterExt - (tx + ts),
                ty - (pt.y - miterExt),
                pt.y + miterExt - (ty + ts),
              );
              expect(spill, `F${floor} ts=${ts} conservative stroke spill <= -0.394px`).toBeLessThanOrEqual(-0.394);
            }
          }
        }
      }

      // Negative origin (-96, -144) strict bounds verification across all 3 floors
      const negRec = createRecorder();
      const negOx = -96;
      const negOy = -144;
      const negTs = 40;
      drawSpecialRoomChamberFramingOverlay(
        negRec.ctx,
        build3x3RoomCells(5, 5, { marker: 'vault' }),
        negOx,
        negOy,
        negTs,
        theme,
        0.6,
        640,
        480,
      );
      expect(negRec.nonFiniteCalls, `F${floor} negative origin: 0 non-finite calls`).toEqual([]);
      const negFills = negRec.ops.filter((o) => o.op === 'fill' && o.style === pig.apron);
      const negStrokes = negRec.ops.filter((o) => o.op === 'stroke' && o.style === pig.rail);
      expect(negFills, `F${floor} negative origin fills`).toHaveLength(8);
      expect(negStrokes, `F${floor} negative origin strokes`).toHaveLength(8);
      for (const op of [...negFills, ...negStrokes]) {
        const tk = tileKeyFromBounds(op.bounds, negOx, negOy, negTs);
        const [txs, tys] = tk.split(',');
        const tx = negOx + Number(txs) * negTs;
        const ty = negOy + Number(tys) * negTs;
        const miterExt = op.op === 'stroke' ? op.lineWidth * 0.5 * Math.SQRT2 : 0;
        for (const sp of op.subPaths) {
          for (const pt of sp.points) {
            expect(pt.x - miterExt, `F${floor} negOrigin minX`).toBeGreaterThanOrEqual(tx);
            expect(pt.x + miterExt, `F${floor} negOrigin maxX`).toBeLessThanOrEqual(tx + negTs);
            expect(pt.y - miterExt, `F${floor} negOrigin minY`).toBeGreaterThanOrEqual(ty);
            expect(pt.y + miterExt, `F${floor} negOrigin maxY`).toBeLessThanOrEqual(ty + negTs);
          }
        }
      }
    }

    // Multi-room batching: 3 distinct room types -> <= 3 fillStyle writes + <= 3 strokeStyle writes
    const multiRoomCells: DungeonRenderCell[] = [
      ...build3x3RoomCells(2, 2, { marker: 'sanctuary' }),
      ...build3x3RoomCells(6, 2, { marker: 'vault' }),
      ...build3x3RoomCells(10, 2, { marker: 'secret' }),
    ];
    const batchRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(batchRec.ctx, multiRoomCells, 0, 0, 32, FLOOR_THEMES[4], 0.8, 640, 480);
    expect(batchRec.fillStyleWrites.length).toBeLessThanOrEqual(3);
    expect(batchRec.strokeStyleWrites.length).toBeLessThanOrEqual(3);
    expect(batchRec.counts.fill).toBe(24);
    expect(batchRec.counts.stroke).toBe(24);

    // 1d. Full drawDungeonViewport isolation & exact Z-order on 1F..5F
    activeDom = installSpyDom();
    const allRails = allRailHexSet();

    for (const fl of [1, 3] as const) {
      disposeTileCaches();
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, buildFloorRoomView(fl), VIEWPORT.width, VIEWPORT.height, 0.75, {
        skipPlayerToken: true,
      });
      const leakedRails = rec.ops.filter((o) => o.op === 'stroke' && allRails.has(o.style));
      expect(leakedRails, `Floor ${fl} drawDungeonViewport emits 0 2F/4F/5F chamber framing rails`).toHaveLength(0);
    }

    // 2F Z-order: staticBlit < Pass 2a-chamber-framing < Pass 2a-mist < Pass 2b seals
    disposeTileCaches();
    const vp2 = createRecorder();
    drawDungeonViewport(vp2.ctx, buildFloorRoomView(2), VIEWPORT.width, VIEWPORT.height, 0.75, {
      skipPlayerToken: true,
    });
    const f2Hexes = floorHexSet(2);
    const f2BlitSeq = vp2.ops.find((o) => o.op === 'drawImage')?.seq ?? -1;
    const f2FrameOps = vp2.ops.filter((o) => (o.op === 'fill' || o.op === 'stroke') && f2Hexes.has(o.style));
    const f2MistOps = vp2.ops.filter((o) => o.op === 'fill' && o.style === STELE_MIST_RIBBON_PIGMENT);
    const f2SealOps = vp2.ops.filter(
      (o) => o.op === 'stroke' && o.style === withAlpha(FLOOR_THEMES[2].palette.abyssBg, 0.72) && o.arcs.length > 0,
    );
    expect(f2BlitSeq).toBeGreaterThan(0);
    expect(f2FrameOps.length, '2F viewport emits chamber framing ops (sanctuary + secret + boss)').toBeGreaterThanOrEqual(32);
    expect(f2MistOps.length, '2F viewport emits Pass 2a-mist ribbons').toBeGreaterThan(0);
    expect(f2SealOps.length, '2F viewport emits Pass 2b floor seals').toBeGreaterThan(0);
    expect(Math.min(...f2FrameOps.map((o) => o.seq)), '2F framing AFTER static blit').toBeGreaterThan(f2BlitSeq);
    expect(Math.max(...f2FrameOps.map((o) => o.seq)), '2F framing BEFORE Pass 2a-mist').toBeLessThan(
      Math.min(...f2MistOps.map((o) => o.seq)),
    );
    expect(Math.max(...f2MistOps.map((o) => o.seq)), '2F mist BEFORE Pass 2b seals').toBeLessThan(
      Math.min(...f2SealOps.map((o) => o.seq)),
    );
    // 0 cross-floor 4F/5F rails on 2F
    const f4f5Rails = new Set([...floorRailHexSet(4), ...floorRailHexSet(5)]);
    expect(vp2.ops.filter((o) => o.op === 'stroke' && f4f5Rails.has(o.style))).toHaveLength(0);

    // 4F Z-order: staticBlit < Pass 2a-chamber-framing < Pass 2a 4F corrode tide < Pass 2b seals
    disposeTileCaches();
    const vp4 = createRecorder();
    drawDungeonViewport(
      vp4.ctx,
      buildFloorRoomView(4, { withTide: true }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.75,
      { skipPlayerToken: true },
    );
    const f4Hexes = floorHexSet(4);
    const f4BlitSeq = vp4.ops.find((o) => o.op === 'drawImage')?.seq ?? -1;
    const f4FrameOps = vp4.ops.filter((o) => (o.op === 'fill' || o.op === 'stroke') && f4Hexes.has(o.style));
    const f4TideStyle = withAlpha(FLOOR_THEMES[4].palette.accentBright, 0.82);
    const f4TideOps = vp4.ops.filter((o) => o.op === 'stroke' && o.style === f4TideStyle);
    const f4SealOps = vp4.ops.filter(
      (o) => o.op === 'stroke' && o.style === withAlpha(FLOOR_THEMES[4].palette.abyssBg, 0.72) && o.arcs.length > 0,
    );
    expect(f4BlitSeq).toBeGreaterThan(0);
    expect(f4FrameOps.length, '4F viewport emits dry chamber framing ops').toBeGreaterThan(0);
    expect(f4TideOps.length, '4F viewport emits Pass 2a corrode tide ops').toBeGreaterThan(0);
    expect(f4SealOps.length, '4F viewport emits Pass 2b seals').toBeGreaterThan(0);
    expect(Math.min(...f4FrameOps.map((o) => o.seq)), '4F framing AFTER static blit').toBeGreaterThan(f4BlitSeq);
    expect(Math.max(...f4FrameOps.map((o) => o.seq)), '4F framing BEFORE 4F corrode tide').toBeLessThan(
      Math.min(...f4TideOps.map((o) => o.seq)),
    );
    expect(Math.max(...f4TideOps.map((o) => o.seq)), '4F tide BEFORE Pass 2b seals').toBeLessThan(
      Math.min(...f4SealOps.map((o) => o.seq)),
    );

    // 5F Z-order: staticBlit < Pass 2a-chamber-framing < Pass 2a-bell < Pass 2b seals < Pass 2c resonance arcs
    disposeTileCaches();
    const vp5 = createRecorder();
    drawDungeonViewport(vp5.ctx, buildFloorRoomView(5), VIEWPORT.width, VIEWPORT.height, 0.75, {
      skipPlayerToken: true,
    });
    const f5Hexes = floorHexSet(5);
    const f5BlitSeq = vp5.ops.find((o) => o.op === 'drawImage')?.seq ?? -1;
    const f5FrameOps = vp5.ops.filter((o) => (o.op === 'fill' || o.op === 'stroke') && f5Hexes.has(o.style));
    const f5BellOps = vp5.ops.filter(
      (o) =>
        (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
        (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
    );
    const f5SealOps = vp5.ops.filter(
      (o) => o.op === 'stroke' && o.style === withAlpha(FLOOR_THEMES[5].palette.abyssBg, 0.72) && o.arcs.length > 0,
    );
    const f5Arcs = vp5.ops.filter(
      (o) => o.op === 'stroke' && o.style === BELL_RESONANCE_CHIME_WAVE && o.arcs.length > 0,
    );
    expect(f5BlitSeq).toBeGreaterThan(0);
    expect(f5FrameOps.length, '5F viewport emits chamber framing ops').toBeGreaterThanOrEqual(32);
    expect(f5BellOps.length, '5F viewport emits Pass 2a-bell nodal pulse ops').toBeGreaterThan(0);
    expect(f5SealOps.length, '5F viewport emits Pass 2b seals').toBeGreaterThan(0);
    expect(f5Arcs.length, '5F viewport emits Pass 2c resonance arcs').toBeGreaterThan(0);
    expect(Math.min(...f5FrameOps.map((o) => o.seq)), '5F framing AFTER static blit').toBeGreaterThan(f5BlitSeq);
    expect(Math.max(...f5FrameOps.map((o) => o.seq)), '5F framing STRICTLY BEFORE Pass 2a-bell').toBeLessThan(
      Math.min(...f5BellOps.map((o) => o.seq)),
    );
    expect(Math.max(...f5BellOps.map((o) => o.seq)), '5F Pass 2a-bell BEFORE Pass 2b seals').toBeLessThan(
      Math.min(...f5SealOps.map((o) => o.seq)),
    );
    expect(Math.max(...f5SealOps.map((o) => o.seq)), '5F Pass 2b seals BEFORE Pass 2c arcs').toBeLessThan(
      Math.min(...f5Arcs.map((o) => o.seq)),
    );
  });

  it('Pillar 2: verifies frozen 42-slot pigment table, continuous 5.2s photometry, WCAG 2.1 AA CR>=4.5 across 19 FG tokens x N/P/D/T + vignettes + 2F/5F stacks, dE76>=6.0, and strict hue exclusion', () => {
    // 2a. Deeply frozen table & exact 42 slots / 41 unique hexes
    expect(Object.isFrozen(CHAMBER_FRAMING_PIGMENTS)).toBe(true);
    const allSlots: string[] = [];
    for (const fl of CHAMBER_FLOORS) {
      expect(Object.isFrozen(CHAMBER_FRAMING_PIGMENTS[fl])).toBe(true);
      for (const room of CHAMBER_ROOMS) {
        const entry = CHAMBER_FRAMING_PIGMENTS[fl][room];
        expect(Object.isFrozen(entry)).toBe(true);
        const [expApron, expRail] = EXPECTED_HEXES[fl][room];
        expect(entry.apron, `F${fl}.${room}.apron`).toBe(expApron);
        expect(entry.rail, `F${fl}.${room}.rail`).toBe(expRail);
        allSlots.push(entry.apron, entry.rail);
      }
    }
    expect(allSlots).toHaveLength(42);
    expect(new Set(allSlots).size).toBe(41);

    // 2b. Continuous live analytic extrema over T = 5.2s + cross-floor phase seed diversity
    const sampleAlpha = (
      floor: ChamberFramingFloor,
      room: ChamberFramingRoomMarker,
      t: number,
      opType: 'fill' | 'stroke',
    ): number => {
      const cells = [makeCell(3, 3, { marker: room }), makeCell(4, 3)];
      const r = createRecorder();
      drawSpecialRoomChamberFramingOverlay(r.ctx, cells, 0, 0, 48, FLOOR_THEMES[floor], t, 640, 480);
      const targetStyle =
        opType === 'fill' ? CHAMBER_FRAMING_PIGMENTS[floor][room].apron : CHAMBER_FRAMING_PIGMENTS[floor][room].rail;
      return r.ops.find((o) => o.op === opType && o.style === targetStyle)?.alpha ?? 0;
    };

    for (const fl of CHAMBER_FLOORS) {
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'secret', t, 'fill'), 5.2, 'min')).toBeCloseTo(
        0.84 * 0.88,
        3,
      );
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'secret', t, 'fill'), 5.2, 'max')).toBeCloseTo(0.84, 3);
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'secret', t, 'stroke'), 5.2, 'min')).toBeCloseTo(
        0.86 * 0.86,
        3,
      );
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'secret', t, 'stroke'), 5.2, 'max')).toBeCloseTo(0.86, 3);
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'boss', t, 'fill'), 5.2, 'min')).toBeCloseTo(
        0.86 * 0.88,
        3,
      );
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'boss', t, 'fill'), 5.2, 'max')).toBeCloseTo(0.86, 3);
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'boss', t, 'stroke'), 5.2, 'min')).toBeCloseTo(
        0.88 * 0.86,
        3,
      );
      expect(findContinuousExtremum((t) => sampleAlpha(fl, 'boss', t, 'stroke'), 5.2, 'max')).toBeCloseTo(0.88, 3);
      expect(sampleAlpha(fl, 'sanctuary', 1.15 + 5.2, 'fill')).toBeCloseTo(sampleAlpha(fl, 'sanctuary', 1.15, 'fill'), 6);
    }

    // Distinct phase seeds per floor ('chamber_frame:f2:' vs 'f4:' vs 'f5:') at identical (gx, gy) & t
    const a2 = sampleAlpha(2, 'sanctuary', 1.15, 'fill');
    const a4 = sampleAlpha(4, 'sanctuary', 1.15, 'fill');
    const a5 = sampleAlpha(5, 'sanctuary', 1.15, 'fill');
    expect(Math.abs(a2 - a4)).toBeGreaterThan(1e-4);
    expect(Math.abs(a4 - a5)).toBeGreaterThan(1e-4);
    expect(Math.abs(a2 - a5)).toBeGreaterThan(1e-4);

    // 2c. Full WCAG 2.1 AA CR >= 4.5 (19 FG tokens x Normal + Machado P/D/T), hue isolation, dE76 >= 6.0, & real vignette/overlay stacks
    const fgTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ['jadeBright', PALETTE.jadeBright],
      ['clanCorrode', PALETTE.clanCorrode],
      ['clanSeal', PALETTE.clanSeal],
      ['clanEcho', PALETTE.clanEcho],
      ['clanEmber', PALETTE.clanEmber],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];
    expect(fgTokens).toHaveLength(19);

    const floorHueExcl: Readonly<Record<ChamberFramingFloor, readonly [number, number]>> = {
      2: [175, 215],
      4: [135, 195],
      5: [255, 285],
    };
    const floorLumCap: Readonly<Record<ChamberFramingFloor, number>> = {
      2: 0.024,
      4: 0.022,
      5: 0.022,
    };

    for (const fl of CHAMBER_FLOORS) {
      const p = FLOOR_THEMES[fl].palette;
      const floorBaseRgb = hexToRgb(p.floorBase);
      const floorWashRgb = hexToRgb(p.floorWash);
      const wallCapLum = rgbLuminance(hexToRgb(p.wallCap));
      const [hLo, hHi] = floorHueExcl[fl];
      const lumCap = floorLumCap[fl];

      // Capture real viewport vignette gradient for this floor
      const vigRec = createRecorder();
      drawDungeonViewport(vigRec.ctx, buildFloorRoomView(fl), VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const vigGrad = vigRec.radialGradients.find((g) => g.r1 >= VIEWPORT.width * 0.4 && g.stops.length >= 2);
      expect(vigGrad, `F${fl} viewport vignette captured`).toBeDefined();

      const substrates: readonly (readonly [string, Rgb])[] = [
        ['floorBase', floorBaseRgb],
        ['floorWash', floorWashRgb],
        ['corridorRecess', blendRgb(hexToRgb(p.crackInk), floorBaseRgb, 0.54)],
        ['plinthWell', blendRgb(hexToRgb(p.wallShadowInk), floorBaseRgb, 0.62)],
      ];

      for (const room of CHAMBER_ROOMS) {
        const isBoss = room === 'boss';
        const pig = CHAMBER_FRAMING_PIGMENTS[fl][room];
        const parts: readonly (readonly [string, string, number, number])[] = [
          ['apron', pig.apron, isBoss ? 0.86 : 0.84, (isBoss ? 0.86 : 0.84) * 0.88],
          ['rail', pig.rail, isBoss ? 0.88 : 0.86, (isBoss ? 0.88 : 0.86) * 0.86],
        ];
        for (const [kind, hex, peakAlpha, minAlpha] of parts) {
          const rgb = hexToRgb(hex);
          const h = rgbHueDeg(rgb);
          expect(h < hLo || h > hHi, `F${fl}.${room}.${kind} (${hex}) H=${h.toFixed(1)}° outside [${hLo},${hHi}]`).toBe(
            true,
          );
          expect(rgbLuminance(rgb), `F${fl}.${room}.${kind} raw L <= ${lumCap}`).toBeLessThanOrEqual(lumCap);

          // dE76 >= 6.0 at minimum shimmer over BOTH floorBase & floorWash
          for (const [sName, sRgb] of [
            ['floorBase', floorBaseRgb],
            ['floorWash', floorWashRgb],
          ] as const) {
            const dE = deltaE76(blendRgb(rgb, sRgb, minAlpha), sRgb);
            expect(dE, `F${fl}.${room}.${kind} vs ${sName} dE76=${dE.toFixed(2)} >= 6.0`).toBeGreaterThanOrEqual(6.0);
          }

          for (const [subName, subRgb] of substrates) {
            const comp = blendRgb(rgb, subRgb, peakAlpha);
            const lum = rgbLuminance(comp);
            expect(lum, `F${fl} ${subName}+${room}.${kind} L <= ${lumCap}`).toBeLessThanOrEqual(lumCap);
            expect(lum, `F${fl} ${subName}+${room}.${kind} L < wallCapLum`).toBeLessThan(wallCapLum);

            // Check 2F worst-case mist-ribbon stack and 5F worst-case nodal-pulse stack
            const stacksToVerify: { readonly label: string; readonly rgb: Rgb }[] = [
              { label: `${subName}+${room}.${kind}`, rgb: comp },
            ];
            if (fl === 2) {
              const mistRib = blendRgb(hexToRgb(STELE_MIST_RIBBON_PIGMENT), comp, 0.065);
              const mistStacked = blendRgb(hexToRgb(STELE_MIST_FILAMENT_PIGMENT), mistRib, 0.016);
              expect(rgbLuminance(mistStacked), `2F mist PassA->B stack L <= 0.024`).toBeLessThanOrEqual(0.024);
              stacksToVerify.push(
                { label: `2F-mistRib+${subName}+${room}.${kind}`, rgb: mistRib },
                { label: `2F-mistAB+${subName}+${room}.${kind}`, rgb: mistStacked },
              );
            } else if (fl === 5) {
              const bellPoolStack = blendRgb(hexToRgb(BELL_NODAL_AMETHYST_POOL), comp, 0.76);
              const bellFilStack = blendRgb(hexToRgb(BELL_NODAL_CHIME_FILIGREE), comp, 0.84);
              expect(rgbLuminance(bellPoolStack), `5F bell-pool stack L <= 0.022`).toBeLessThanOrEqual(0.022);
              expect(rgbLuminance(bellFilStack), `5F bell-filigree stack L <= 0.022`).toBeLessThanOrEqual(0.022);
              stacksToVerify.push(
                { label: `5F-bellPool+${subName}+${room}.${kind}`, rgb: bellPoolStack },
                { label: `5F-bellFil+${subName}+${room}.${kind}`, rgb: bellFilStack },
              );
            }

            for (const st of stacksToVerify) {
              const stLum = rgbLuminance(st.rgb);
              for (const [fgName, fgHex] of fgTokens) {
                const fgRgb = hexToRgb(fgHex);
                expect(
                  lumContrast(rgbLuminance(fgRgb), stLum),
                  `${fgName} vs ${st.label} [Normal] >= 4.5:1`,
                ).toBeGreaterThanOrEqual(4.5);
                for (const [cvdName, mat] of CVD_MATRICES) {
                  expect(
                    lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(st.rgb, mat)),
                    `${fgName} vs ${st.label} [${cvdName}] >= 4.5:1`,
                  ).toBeGreaterThanOrEqual(4.5);
                }
              }
            }

            if (vigGrad !== undefined) {
              let parsedCount = 0;
              for (const stop of vigGrad.stops) {
                const parsed = parseRgbaOrHex(stop.color);
                if (parsed === null) continue;
                parsedCount += 1;
                expect(rgbLuminance(blendRgb(parsed.rgb, comp, parsed.a))).toBeLessThanOrEqual(lumCap);
              }
              expect(parsedCount).toBeGreaterThan(0);
            }
          }
        }
      }
    }
  });

  it('Pillar 3: enforces 7th anchor revealed-secret security (0 unrevealed wall/hidden leaks), Pass-1 priority boss>elite>vault>altar>sanctuary>relic>secret, framingMarker precedence, 1x1 pillar parity, 4F pre-cap tide skip, and 48-tile cap', () => {
    // 3a. 7th Anchor ('secret'): ONLY revealed walkable ('visible' or 'explored'); NEVER unrevealed wall or hidden!
    for (const fl of CHAMBER_FLOORS) {
      const theme = FLOOR_THEMES[fl];
      const secPig = CHAMBER_FRAMING_PIGMENTS[fl].secret;

      // Revealed walkable visible secret -> 8 surrounding aprons, center secret tile itself NOT painted
      const visSecRec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        visSecRec.ctx,
        build3x3RoomCells(3, 3, { marker: 'secret', walkable: true, fog: 'visible' }),
        0,
        0,
        48,
        theme,
        0.7,
        640,
        480,
      );
      const visSecFills = visSecRec.ops.filter((o) => o.op === 'fill' && o.style === secPig.apron);
      expect(visSecFills, `F${fl} visible walkable secret frames 8 neighbors`).toHaveLength(8);
      expect(
        visSecFills.some((o) => tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3'),
        `F${fl} secret anchor tile itself never painted`,
      ).toBe(false);

      // Revealed walkable explored secret -> frames adjacent visible tiles with quiet static alpha (0 timeSec drift!)
      const expSecRecA = createRecorder();
      const expSecRecB = createRecorder();
      const expSecCells = [makeCell(3, 3, { marker: 'secret', walkable: true, fog: 'explored' }), makeCell(4, 3)];
      drawSpecialRoomChamberFramingOverlay(expSecRecA.ctx, expSecCells, 0, 0, 48, theme, 0.0, 640, 480);
      drawSpecialRoomChamberFramingOverlay(expSecRecB.ctx, expSecCells, 0, 0, 48, theme, 1.9, 640, 480);
      const expSecFills = expSecRecA.ops.filter((o) => o.op === 'fill' && o.style === secPig.apron);
      expect(expSecFills, `F${fl} explored walkable secret frames adjacent visible floor`).toHaveLength(1);
      expect(expSecFills[0]?.alpha, `F${fl} explored secret static resting apron alpha`).toBeCloseTo(0.84 * 0.88, 6);
      expect(expSecRecB.ops.map((o) => o.alpha), `F${fl} explored secret holds static alpha across timeSec`).toEqual(
        expSecRecA.ops.map((o) => o.alpha),
      );
      for (const r of expSecRecA.clips[0]?.rects ?? []) {
        expect(r.x, 'clip strictly excludes explored secret tile x=3').toBeGreaterThanOrEqual(4 * 48);
      }

      // Unrevealed cracked secret walls (visible OR explored) + hidden walkable secret -> ZERO framing leaks!
      const forbiddenSecretCases: readonly { readonly label: string; readonly center: Partial<DungeonRenderCell> }[] = [
        { label: 'unrevealed visible secret wall', center: { marker: 'secret', walkable: false, fog: 'visible' } },
        { label: 'unrevealed explored secret wall', center: { marker: 'secret', walkable: false, fog: 'explored' } },
        { label: 'hidden walkable secret', center: { marker: 'secret', walkable: true, fog: 'hidden' } },
        { label: 'hidden secret wall', center: { marker: 'secret', walkable: false, fog: 'hidden' } },
      ];
      for (const fc of forbiddenSecretCases) {
        const leakRec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          leakRec.ctx,
          build3x3RoomCells(3, 3, fc.center),
          0,
          0,
          48,
          theme,
          0.7,
          640,
          480,
        );
        expect(leakRec.ops, `F${fl} ${fc.label}: 0 framing leaks`).toHaveLength(0);
      }
    }

    // 3b. Exact 7-tier Pass-1 priority parity: boss(7) > elite(6) > vault(5) > altar(4) > sanctuary(3) > relic(2) > secret(1)
    const priorityOrder: readonly ChamberFramingRoomMarker[] = [
      'boss',
      'elite',
      'vault',
      'altar',
      'sanctuary',
      'relic',
      'secret',
    ];
    for (let i = 0; i < priorityOrder.length - 1; i += 1) {
      const higher = priorityOrder[i];
      const lower = priorityOrder[i + 1];
      if (higher === undefined || lower === undefined) continue;
      // Place LOWER at North (3,2) and HIGHER at South (3,4) so higher MUST beat scan order!
      const showdownCells = [
        makeCell(3, 2, { marker: lower }),
        makeCell(3, 3, { marker: 'none' }),
        makeCell(3, 4, { marker: higher }),
      ];
      const rec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(rec.ctx, showdownCells, 0, 0, 48, FLOOR_THEMES[2], 0.7, 640, 480);
      const centerFills = rec.ops.filter(
        (o) => o.op === 'fill' && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
      );
      expect(centerFills, `${higher} vs ${lower}: exactly 1 apron on (3,3)`).toHaveLength(1);
      expect(centerFills[0]?.style, `${higher} MUST beat ${lower}`).toBe(CHAMBER_FRAMING_PIGMENTS[2][higher].apron);
    }

    // Cardinal beats diagonal even if diagonal is boss and cardinal is secret!
    const cardVsDiagRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      cardVsDiagRec.ctx,
      [
        makeCell(2, 2, { marker: 'boss' }), // NW diagonal
        makeCell(3, 2, { marker: 'none' }), // N connector
        makeCell(2, 3, { marker: 'none' }), // W connector
        makeCell(3, 3, { marker: 'none' }), // target
        makeCell(4, 3, { marker: 'secret' }), // E cardinal
      ],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.7,
      640,
      480,
    );
    const tile33CardDiag = cardVsDiagRec.ops.filter(
      (o) => o.op === 'fill' && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
    );
    expect(tile33CardDiag).toHaveLength(1);
    expect(tile33CardDiag[0]?.style, 'Cardinal secret beats diagonal boss').toBe(CHAMBER_FRAMING_PIGMENTS[5].secret.apron);

    // Diagonal blocked when BOTH orthogonal connectors are walls -> 0 framing!
    const blockedDiagRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      blockedDiagRec.ctx,
      [
        makeCell(2, 2, { marker: 'vault' }),
        makeCell(3, 2, { walkable: false }),
        makeCell(2, 3, { walkable: false }),
        makeCell(3, 3, { marker: 'none' }),
      ],
      0,
      0,
      48,
      FLOOR_THEMES[2],
      0.7,
      640,
      480,
    );
    expect(blockedDiagRec.ops, 'Diagonal without shared revealed walkable connector emits 0 ops').toHaveLength(0);

    // 3c. Explicit framingMarker precedence (R37 [37.9]) + fail-closed target exclusion + prototype key rejection
    const markerFramingPairs: readonly (readonly [RoomMarker, FramedSpecialRoomMarker])[] = [
      ['encounter', 'vault'],
      ['trap', 'sanctuary'],
      ['entrance', 'altar'],
      ['secret', 'vault'],
    ];
    for (const [m, fm] of markerFramingPairs) {
      const cells = build3x3RoomCells(3, 3, { marker: m, framingMarker: fm });
      const r = createRecorder();
      drawSpecialRoomChamberFramingOverlay(r.ctx, cells, 0, 0, 48, FLOOR_THEMES[5], 0.9, 640, 480);
      expect(
        r.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[5][fm].apron),
        `{marker:${m}, framingMarker:${fm}} -> explicit framingMarker wins`,
      ).toHaveLength(8);
    }

    // Target tile with boss/exit/vault/secret marker OR framingMarker is NEVER painted over!
    const excludedTargets: readonly Partial<DungeonRenderCell>[] = [
      { marker: 'boss' },
      { marker: 'exit' },
      { marker: 'secret' },
      { marker: 'entrance' },
      { marker: 'none', framingMarker: 'boss' },
      { marker: 'none', framingMarker: 'vault' },
      { marker: 'none', framingMarker: 'exit' as unknown as FramedSpecialRoomMarker },
      { marker: 'none', framingMarker: 'secret' as unknown as FramedSpecialRoomMarker },
    ];
    for (const excl of excludedTargets) {
      const r = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        r.ctx,
        [makeCell(3, 3, { marker: 'sanctuary' }), makeCell(4, 3, excl)],
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.7,
        640,
        480,
      );
      const paintedOn43 = r.ops.filter((o) => tileKeyFromBounds(o.bounds, 0, 0, 48) === '4,3');
      expect(paintedOn43, `excluded target ${JSON.stringify(excl)} never painted`).toHaveLength(0);
    }

    // Hostile `framingMarker: 'secret'` MUST NOT act as a framing anchor (Pass-1 parity with FramedSpecialRoomMarker)
    const spoofSecretAnchorRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      spoofSecretAnchorRec.ctx,
      build3x3RoomCells(3, 3, {
        marker: 'none',
        framingMarker: 'secret' as unknown as FramedSpecialRoomMarker,
      }),
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.9,
      640,
      480,
    );
    expect(
      spoofSecretAnchorRec.ops,
      'hostile {marker:"none", framingMarker:"secret"} emits 0 framing ops',
    ).toHaveLength(0);

    const vaultVsHostileSecretRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      vaultVsHostileSecretRec.ctx,
      build3x3RoomCells(3, 3, {
        marker: 'vault',
        framingMarker: 'secret' as unknown as FramedSpecialRoomMarker,
      }),
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.9,
      640,
      480,
    );
    expect(
      vaultVsHostileSecretRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[5].vault.apron),
      'hostile framingMarker:"secret" falls back to legitimate marker:"vault" (Pass-1 parity)',
    ).toHaveLength(8);
    expect(
      vaultVsHostileSecretRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[5].secret.apron),
      'hostile framingMarker:"secret" never overrides marker:"vault" with secret pigment',
    ).toHaveLength(0);

    // Prototype keys rejected cleanly
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      const r = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        r.ctx,
        build3x3RoomCells(3, 3, {
          marker: protoKey as unknown as RoomMarker,
          framingMarker: protoKey as unknown as FramedSpecialRoomMarker,
        }),
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.7,
        640,
        480,
      );
      expect(r.ops, `prototype key "${protoKey}" emits 0 ops`).toHaveLength(0);
    }

    // 3d. Corridor exclusion + standalone fog==='hidden' PRESENT_NON_WALL 1x1 pillar parity (R37 [37.10])
    const corridorRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      corridorRec.ctx,
      [
        makeCell(3, 3, { marker: 'vault' }),
        makeCell(4, 3, { isCorridor: true }),
        makeCell(2, 3, { corridorAxis: 'horizontal' }),
        makeCell(3, 2, { corridorAxis: 'vertical' }),
      ],
      0,
      0,
      48,
      FLOOR_THEMES[2],
      0.8,
      640,
      480,
    );
    expect(corridorRec.ops, 'Explicit corridors excluded').toHaveLength(0);

    const pillarRoomCells: DungeonRenderCell[] = [
      makeCell(3, 1, { walkable: true, fog: 'hidden' }),
      makeCell(2, 2, { walkable: true, fog: 'visible' }),
      makeCell(3, 2, { walkable: false, fog: 'visible' }),
      makeCell(4, 2, { walkable: true, fog: 'visible' }),
      makeCell(2, 3, { walkable: true, fog: 'visible' }),
      makeCell(3, 3, { walkable: true, fog: 'visible' }),
      makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'vault' }),
      makeCell(3, 4, { walkable: false, fog: 'visible' }),
    ];
    const standalonePillarRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(standalonePillarRec.ctx, pillarRoomCells, 0, 0, 48, FLOOR_THEMES[2], 0.8, 640, 480);
    const allCellsPillarRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      allCellsPillarRec.ctx,
      pillarRoomCells.filter((c) => c.walkable && c.fog === 'visible'),
      0,
      0,
      48,
      FLOOR_THEMES[2],
      0.8,
      640,
      480,
      null,
      0,
      0,
      null,
      pillarRoomCells,
    );
    expect(
      standalonePillarRec.ops.filter((o) => o.op === 'fill' && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3'),
      'Standalone 1x1 interior pillar with hidden far side frames (3,3)',
    ).toHaveLength(1);
    expect(
      standalonePillarRec.ops.filter((o) => o.op === 'fill').length,
      'Standalone matches allCells identically on 1x1 pillar',
    ).toBe(allCellsPillarRec.ops.filter((o) => o.op === 'fill').length);

    // 3e. 4F Corrode Tide skip (pre-cap + fail-closed on throwing mask + unaffected on 2F/5F)
    const gw = 7;
    const gh = 7;
    const f4Room = build3x3RoomCells(3, 3, { marker: 'vault' });
    const partialFlood = new Array<boolean>(gw * gh).fill(false);
    // Flood the 3 east neighbors (4,2), (4,3), (4,4) -> 5 dry neighbors remain!
    partialFlood[2 * gw + 4] = true;
    partialFlood[3 * gw + 4] = true;
    partialFlood[4 * gw + 4] = true;
    const f4FloodRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      f4FloodRec.ctx,
      f4Room,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.8,
      640,
      480,
      null,
      gw,
      gh,
      null,
      null,
      partialFlood,
    );
    const f4DryFills = f4FloodRec.ops.filter((o) => o.op === 'fill');
    expect(f4DryFills, '4F skips 3 flooded neighbors and frames 5 dry neighbors').toHaveLength(5);
    for (const op of f4DryFills) {
      const k = tileKeyFromBounds(op.bounds, 0, 0, 48);
      expect(['4,2', '4,3', '4,4'].includes(k), `4F flooded tile (${k}) skipped`).toBe(false);
    }

    // Passing same tide mask on 2F & 5F does NOT skip any of the 8 neighbors!
    for (const nonTideFloor of [2, 5] as const) {
      const r = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        r.ctx,
        f4Room,
        0,
        0,
        48,
        FLOOR_THEMES[nonTideFloor],
        0.8,
        640,
        480,
        null,
        gw,
        gh,
        null,
        null,
        partialFlood,
      );
      expect(r.ops.filter((o) => o.op === 'fill'), `F${nonTideFloor} ignores corrodeTideMask`).toHaveLength(8);
    }

    // 4F Pre-cap tide skip: 64 flooded candidates BEFORE 48 dry candidates -> all 48 dry candidates render!
    const preCapW = 60;
    const preCapH = 8;
    const preCapFlood = new Array<boolean>(preCapW * preCapH).fill(false);
    const preCapCells: DungeonRenderCell[] = [];
    // 8 flooded sanctuary rooms (64 flooded candidate tiles)
    for (let r = 0; r < 8; r += 1) {
      const cx = 2 + r * 3;
      const room = build3x3RoomCells(cx, 2, { marker: 'sanctuary' });
      for (const c of room) {
        preCapCells.push(c);
        if (c.x !== cx || c.y !== 2) {
          preCapFlood[c.y * preCapW + c.x] = true;
        }
      }
    }
    // 7 dry vault rooms (56 dry candidate tiles -> capped at exactly 48!)
    for (let r = 0; r < 7; r += 1) {
      const cx = 28 + r * 3;
      preCapCells.push(...build3x3RoomCells(cx, 2, { marker: 'vault' }));
    }
    const preCapTideRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      preCapTideRec.ctx,
      preCapCells,
      0,
      0,
      16,
      FLOOR_THEMES[4],
      0.8,
      1280,
      400,
      null,
      preCapW,
      preCapH,
      null,
      null,
      preCapFlood,
    );
    expect(
      preCapTideRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[4].sanctuary.apron),
      '4F flooded candidates emit 0 ops',
    ).toHaveLength(0);
    expect(
      preCapTideRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[4].vault.apron),
      '4F flooded skips do not starve 48 dry cap slots',
    ).toHaveLength(48);

    // 4F Fail-closed on throwing mask index getter AND throwing mask length getter
    const throwingIdxMask = new Array<boolean>(gw * gh).fill(false);
    Object.defineProperty(throwingIdxMask, String(3 * gw + 4), {
      get() {
        throw new Error('hostile-tide-idx');
      },
      configurable: true,
    });
    const throwIdxRec = createRecorder();
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(
        throwIdxRec.ctx,
        f4Room,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.8,
        640,
        480,
        null,
        gw,
        gh,
        null,
        null,
        throwingIdxMask,
      ),
    ).not.toThrow();
    const throwIdxFills = throwIdxRec.ops.filter((o) => o.op === 'fill');
    expect(throwIdxFills, 'throwing mask[idx] fails closed on (4,3), leaves 7 dry tiles').toHaveLength(7);
    expect(throwIdxFills.some((o) => tileKeyFromBounds(o.bounds, 0, 0, 48) === '4,3')).toBe(false);

    const throwingLenMask = {} as ReadonlyArray<boolean>;
    Object.defineProperty(throwingLenMask, 'length', {
      get() {
        throw new Error('hostile-tide-len');
      },
      configurable: true,
    });
    const throwLenRec = createRecorder();
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(
        throwLenRec.ctx,
        f4Room,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.8,
        640,
        480,
        null,
        gw,
        gh,
        null,
        null,
        throwingLenMask,
      ),
    ).not.toThrow();
    expect(throwLenRec.ops, 'throwing mask.length fails closed with 0 ops on 4F').toHaveLength(0);

    // 3f. MAX_CHAMBER_FRAMING_TILES = 48 with off-screen pre-cap viewport culling + single run-merged FoW clip
    const manyRooms: DungeonRenderCell[] = [];
    for (let r = 0; r < 10; r += 1) {
      manyRooms.push(...build3x3RoomCells(-32 + r * 3, 2, { marker: 'sanctuary' }));
    }
    for (let r = 0; r < 7; r += 1) {
      manyRooms.push(...build3x3RoomCells(2 + r * 3, 2, { marker: 'altar' }));
    }
    const capRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(capRec.ctx, manyRooms, 0, 0, 32, FLOOR_THEMES[5], 1.0, 900, 400);
    expect(
      capRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[5].sanctuary.apron),
      'Off-screen rooms pre-cap culled',
    ).toHaveLength(0);
    expect(
      capRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[5].altar.apron),
      'On-screen framing capped at MAX_CHAMBER_FRAMING_TILES = 48',
    ).toHaveLength(48);

    // Single run-merged FoW clip: 3 contiguous top-row tiles (2,2),(3,2),(4,2) merge into 1 horizontal run rect!
    const clipRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      clipRec.ctx,
      [
        makeCell(2, 2),
        makeCell(3, 2),
        makeCell(4, 2),
        makeCell(3, 3, { marker: 'relic' }),
      ],
      0,
      0,
      48,
      FLOOR_THEMES[2],
      1.0,
      640,
      480,
    );
    expect(clipRec.counts.clip).toBe(1);
    expect(clipRec.clips[0]?.rects).toEqual([{ x: 2 * 48, y: 2 * 48, w: 3 * 48, h: 48 }]);
  });

  it('Pillar 4: enforces standalone last-wins dedup & tombstones, single-read TOCTOU neighbor caching (<=1 read/cell), extreme t=1e308/degenerate times, and hostile Canvas2D/alpha unwind', () => {
    // 4a. Unconditional standalone last-wins dedup & tombstones
    const throwingFogAt33 = {
      x: 3,
      y: 3,
      walkable: true,
      marker: 'vault' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        throw new Error('hostile-fog');
      },
    } as unknown as DungeonRenderCell;

    const anchorTombstones: readonly { readonly label: string; readonly second: DungeonRenderCell }[] = [
      { label: 'hidden overwrites visible vault', second: makeCell(3, 3, { marker: 'vault', fog: 'hidden' }) },
      { label: 'wall overwrites visible secret', second: makeCell(3, 3, { marker: 'secret', walkable: false }) },
      { label: 'plain floor overwrites visible vault', second: makeCell(3, 3, { marker: 'none' }) },
      { label: 'throwing getter overwrites visible vault', second: throwingFogAt33 },
    ];
    for (const tc of anchorTombstones) {
      const r = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        r.ctx,
        [makeCell(3, 3, { marker: 'vault' }), tc.second, makeCell(4, 3)],
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.8,
        640,
        480,
      );
      expect(r.ops, `${tc.label}: 0 ops`).toHaveLength(0);
    }

    // Reverse order: [hidden, visible] -> last-wins revives cleanly!
    const reviveRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      reviveRec.ctx,
      [makeCell(3, 3, { marker: 'secret', fog: 'hidden' }), makeCell(3, 3, { marker: 'secret', fog: 'visible' }), makeCell(4, 3)],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.8,
      640,
      480,
    );
    expect(reviveRec.ops.filter((o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[5].secret.apron)).toHaveLength(1);

    // 4b. Single-read TOCTOU neighbor caching across gridCells & cellLookup + tombstone precedence (R37 [37.8])
    const makeFlippingHiddenSecret = (
      x: number,
      y: number,
    ): { readonly cell: DungeonRenderCell; readonly getReads: () => number } => {
      let reads = 0;
      const obj: Record<string, unknown> = {
        x,
        y,
        walkable: true,
        marker: 'secret',
        hasLantern: false,
      };
      Object.defineProperty(obj, 'fog', {
        enumerable: true,
        get() {
          reads += 1;
          return reads === 1 ? 'hidden' : 'visible';
        },
      });
      return { cell: obj as unknown as DungeonRenderCell, getReads: () => reads };
    };

    const gridW = 5;
    const gridH = 5;
    const flipGridSec = makeFlippingHiddenSecret(2, 2);
    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(gridW * gridH);
    const ring: DungeonRenderCell[] = [];
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        if (x === 2 && y === 2) {
          gridCells[y * gridW + x] = flipGridSec.cell;
        } else if (x >= 1 && x <= 3 && y >= 1 && y <= 3) {
          const c = makeCell(x, y);
          gridCells[y * gridW + x] = c;
          ring.push(c);
        } else {
          gridCells[y * gridW + x] = makeCell(x, y, { walkable: false });
        }
      }
    }
    const gridToctouRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      gridToctouRec.ctx,
      ring,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      1.0,
      640,
      480,
      gridCells,
      gridW,
      gridH,
    );
    expect(flipGridSec.getReads(), 'gridCells hidden secret read <= 1x across all 8 neighbors').toBeLessThanOrEqual(1);
    expect(gridToctouRec.ops, 'gridCells hidden secret leaks 0 ops').toHaveLength(0);

    // cellLookup single-read check
    const flipLookupSec = makeFlippingHiddenSecret(2, 2);
    const lookup = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        lookup.set(
          `${x},${y}`,
          x === 2 && y === 2
            ? flipLookupSec.cell
            : x >= 1 && x <= 3 && y >= 1 && y <= 3
              ? makeCell(x, y)
              : makeCell(x, y, { walkable: false }),
        );
      }
    }
    const lookupToctouRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      lookupToctouRec.ctx,
      ring,
      0,
      0,
      48,
      FLOOR_THEMES[4],
      1.0,
      640,
      480,
      null,
      0,
      0,
      lookup,
    );
    expect(flipLookupSec.getReads(), 'cellLookup hidden secret read <= 1x').toBeLessThanOrEqual(1);
    expect(lookupToctouRec.ops, 'cellLookup hidden secret leaks 0 ops').toHaveLength(0);

    // Visible anchor in BOTH visibleWalkableCells & gridCells read STRICTLY ONCE (Step 0 pre-seed!)
    let visReads = 0;
    const singleReadVis = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'vault',
      hasLantern: false,
    } as Record<string, unknown>;
    Object.defineProperty(singleReadVis, 'fog', {
      enumerable: true,
      get() {
        visReads += 1;
        if (visReads > 1) throw new Error('read-more-than-once');
        return 'visible';
      },
    });
    const visGrid = [...gridCells];
    visGrid[2 * gridW + 2] = singleReadVis as unknown as DungeonRenderCell;
    const preseedRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      preseedRec.ctx,
      [...ring, singleReadVis as unknown as DungeonRenderCell],
      0,
      0,
      48,
      FLOOR_THEMES[2],
      1.0,
      640,
      480,
      visGrid,
      gridW,
      gridH,
    );
    expect(visReads, 'visible vault in Step 0 + gridCells read strictly once').toBe(1);
    expect(preseedRec.ops.filter((o) => o.op === 'fill')).toHaveLength(8);

    // Tombstone in visibleWalkableCells beats stale vault in validCellLookup & gridCells!
    const staleVault = makeCell(2, 2, { marker: 'vault', fog: 'visible' });
    const tombLookup = new Map<string, DungeonRenderCell>([
      ['2,2', staleVault],
      ['3,2', makeCell(3, 2)],
    ]);
    const tombLookupRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      tombLookupRec.ctx,
      [staleVault, makeCell(2, 2, { fog: 'hidden' }), makeCell(3, 2)],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      1.0,
      640,
      480,
      null,
      0,
      0,
      tombLookup,
    );
    expect(tombLookupRec.ops, 'last-wins tombstone beats stale vault in cellLookup').toHaveLength(0);

    const tombGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(25);
    tombGrid[2 * 5 + 2] = staleVault;
    tombGrid[2 * 5 + 3] = makeCell(3, 2);
    const tombGridRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      tombGridRec.ctx,
      [staleVault, makeCell(2, 2, { fog: 'hidden' }), makeCell(3, 2)],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      1.0,
      640,
      480,
      tombGrid,
      5,
      5,
    );
    expect(tombGridRec.ops, 'last-wins tombstone beats stale vault in gridCells').toHaveLength(0);

    // R2 [P1-1]: `allCells` (`useAllCellsMap`) fractional-target tombstone MUST NOT leak hidden secret,
    // AND shared cells between `visibleWalkableCells` & `allCells` MUST be read <= 1x on fog/walkable/marker!
    const fracAllCellsTombRec = createRecorder();
    const staleSecretCell = makeCell(2, 3, { marker: 'secret', fog: 'visible' });
    const tombSecretCell = makeCell(2, 3, { marker: 'secret', fog: 'hidden' });
    const fracTargetCell = makeCell(3.2, 3, { marker: 'none', fog: 'visible' });
    drawSpecialRoomChamberFramingOverlay(
      fracAllCellsTombRec.ctx,
      [staleSecretCell, tombSecretCell, fracTargetCell],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      1.0,
      640,
      480,
      null,
      0,
      0,
      null,
      [staleSecretCell, fracTargetCell],
    );
    expect(
      fracAllCellsTombRec.ops,
      'useAllCellsMap: fractional target (3.2,3) honors Step-0 hidden tombstone at (2,3) with 0 secret leak',
    ).toHaveLength(0);

    let sharedAllCellsFogReads = 0;
    const flippingSharedSecret = {
      x: 2,
      y: 3,
      walkable: true,
      marker: 'secret' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        sharedAllCellsFogReads += 1;
        return sharedAllCellsFogReads === 1 ? 'hidden' : 'visible';
      },
    };
    const sharedAllCellsRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      sharedAllCellsRec.ctx,
      [flippingSharedSecret as unknown as DungeonRenderCell, fracTargetCell],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      1.0,
      640,
      480,
      null,
      0,
      0,
      null,
      [flippingSharedSecret as unknown as DungeonRenderCell, fracTargetCell, makeCell(1, 3, { walkable: false })],
    );
    expect(sharedAllCellsFogReads, 'useAllCellsMap: shared cell fog read strictly once (no Step-0b TOCTOU)').toBe(1);
    expect(sharedAllCellsRec.ops, 'useAllCellsMap: flipping hidden->visible secret leaks 0 ops').toHaveLength(0);

    // R2 [P2-1]: `validCellLookup` integer fallback honors integer-bucket DEDUP_INDEX even when a fractional cell overwrote the bucket
    const fracLookupTombRec = createRecorder();
    const staleVault23 = makeCell(2, 3, { marker: 'vault', fog: 'visible' });
    const fracLookupMap = new Map<string, DungeonRenderCell>([
      ['2,3', staleVault23],
      ['3.2,3', fracTargetCell],
    ]);
    drawSpecialRoomChamberFramingOverlay(
      fracLookupTombRec.ctx,
      [staleVault23, makeCell(2, 3, { fog: 'hidden' }), makeCell(2.4, 3, { marker: 'none' }), fracTargetCell],
      0,
      0,
      48,
      FLOOR_THEMES[2],
      1.0,
      640,
      480,
      null,
      0,
      0,
      fracLookupMap,
    );
    expect(
      fracLookupTombRec.ops,
      'validCellLookup: integer-bucket fallback honors fractional-overwritten DEDUP_INDEX tombstone',
    ).toHaveLength(0);

    // 4c. Extreme t = 1e308, negative finite t, and degenerate NaN / +/-Inf / -0
    const singlePair = [makeCell(3, 3, { marker: 'sanctuary' }), makeCell(4, 3)];
    const refZero = createRecorder();
    drawSpecialRoomChamberFramingOverlay(refZero.ctx, singlePair, 0, 0, 48, FLOOR_THEMES[2], 0, 640, 480);
    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      const br = createRecorder();
      drawSpecialRoomChamberFramingOverlay(br.ctx, singlePair, 0, 0, 48, FLOOR_THEMES[2], badT, 640, 480);
      expect(br.nonFiniteCalls).toEqual([]);
      expect(br.ops.map((o) => o.alpha)).toEqual(refZero.ops.map((o) => o.alpha));
    }
    for (const extT of [1e308, -2.75]) {
      const er = createRecorder();
      drawSpecialRoomChamberFramingOverlay(er.ctx, singlePair, 0, 0, 48, FLOOR_THEMES[4], extT, 640, 480);
      expect(er.nonFiniteCalls, `t=${extT}: 0 non-finite calls`).toEqual([]);
      expect(er.counts.fill).toBe(1);
      expect(er.counts.stroke).toBe(1);
    }

    // 4d. Hostile Canvas2D contexts, non-snapshotting alpha unwind, mid-draw throws, missing closePath
    const nonSnapRec = createRecorder({ initialAlpha: 0.63, nonSnapshottingSaveRestore: true });
    drawSpecialRoomChamberFramingOverlay(
      nonSnapRec.ctx,
      build3x3RoomCells(3, 3, { marker: 'altar' }),
      0,
      0,
      48,
      FLOOR_THEMES[2],
      0.8,
      640,
      480,
    );
    expect(nonSnapRec.getSaveDepth()).toBe(0);
    expect(nonSnapRec.getAlpha()).toBeCloseTo(0.63, 6);

    const hostileModes: readonly HostileAlphaMode[] = [
      'readonly-getter',
      'nan-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      const hr = createRecorder({ initialAlpha: 0.72, hostileMode: mode });
      expect(() =>
        drawSpecialRoomChamberFramingOverlay(
          hr.ctx,
          build3x3RoomCells(3, 3, { marker: 'elite' }),
          0,
          0,
          48,
          FLOOR_THEMES[5],
          0.9,
          640,
          480,
        ),
      ).not.toThrow();
      expect(hr.getSaveDepth(), `${mode}: balanced save/restore`).toBe(0);
    }

    // Mid-draw throw on fill & stroke unwinds save/restore, alpha, & scratch cleanly (even with throwing alpha setter!)
    const fillThrowRec = createRecorder({ initialAlpha: 0.75, nonSnapshottingSaveRestore: true, throwOnFillIndex: 0 });
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(
        fillThrowRec.ctx,
        build3x3RoomCells(3, 3, { marker: 'vault' }),
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.9,
        640,
        480,
      ),
    ).toThrow('synthetic-fill-error');
    expect(fillThrowRec.getSaveDepth()).toBe(0);
    expect(fillThrowRec.getAlpha()).toBeCloseTo(0.75, 6);

    const strokeHostileThrowRec = createRecorder({
      initialAlpha: 0.75,
      hostileMode: 'throwing-setter-only',
      throwOnStrokeIndex: 0,
    });
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(
        strokeHostileThrowRec.ctx,
        build3x3RoomCells(3, 3, { marker: 'vault' }),
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.9,
        640,
        480,
      ),
    ).toThrow('synthetic-stroke-error');
    expect(strokeHostileThrowRec.getSaveDepth()).toBe(0);

    // Missing closePath returns cleanly with 0 ops
    const noCloseRec = createRecorder({ omitClosePath: true });
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(
        noCloseRec.ctx,
        build3x3RoomCells(3, 3, { marker: 'sanctuary' }),
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.9,
        640,
        480,
      ),
    ).not.toThrow();
    expect(noCloseRec.ops).toHaveLength(0);

    // R2 [P2-2]: Inherited non-empty lineDash [6, 4] is cleared before rail strokes and restored cleanly,
    // AND minimal Canvas2D mocks omitting `setLineDash` never throw.
    const dashedRec = createRecorder({ initialLineDash: [6, 4] });
    drawSpecialRoomChamberFramingOverlay(
      dashedRec.ctx,
      build3x3RoomCells(3, 3, { marker: 'sanctuary' }),
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.9,
      640,
      480,
    );
    const dashedStrokes = dashedRec.ops.filter((o) => o.op === 'stroke');
    expect(dashedStrokes).toHaveLength(8);
    for (const op of dashedStrokes) {
      expect(op.lineDash, 'inherited [6,4] dash cleared to [] for chamber rail strokes').toEqual([]);
    }
    expect(dashedRec.ctx.getLineDash(), 'caller [6,4] lineDash restored on exit').toEqual([6, 4]);
    expect(dashedRec.getSaveDepth()).toBe(0);

    const noSetDashRec = createRecorder({ omitSetLineDash: true });
    expect(() =>
      drawSpecialRoomChamberFramingOverlay(
        noSetDashRec.ctx,
        build3x3RoomCells(3, 3, { marker: 'vault' }),
        0,
        0,
        48,
        FLOOR_THEMES[2],
        0.9,
        640,
        480,
      ),
    ).not.toThrow();
    expect(noSetDashRec.ops.filter((o) => o.op === 'stroke')).toHaveLength(8);
    expect(noSetDashRec.getSaveDepth()).toBe(0);
  });

  it('Pillar 5: enforces 0 static/vignette rebakes, 0 Map.prototype.set on valid-grid steady frames (2F/4F/5F), 0 WITH_ALPHA_CACHE churn, Tier-1 zero-churn across all 42 hexes, releaseTileFloorCache cleanup, and static source redlines', () => {
    activeDom = installSpyDom();

    // 5a. Steady-frame valid-grid zero-rebake & zero-Map.set verification on ALL 3 floors (2F, 4F, 5F)
    for (const fl of CHAMBER_FLOORS) {
      disposeTileCaches();
      const vpRec = createRecorder();
      const view = buildFloorRoomView(fl, { withTide: fl === 4 });
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      const staticCanvas = activeDom.findStaticCanvas();
      const vignetteCanvas = activeDom.findVignetteCanvas();
      expect(staticCanvas, `F${fl}: StaticDungeonCache created`).toBeDefined();
      expect(vignetteCanvas, `F${fl}: VignetteCache created`).toBeDefined();
      staticCanvas?.rec.reset();
      vignetteCanvas?.rec.reset();

      const flHexes = floorHexSet(fl);
      let baselineRgba: string[] | null = null;
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      try {
        for (let f = 2; f <= 5; f += 1) {
          vpRec.reset();
          mapSetSpy.mockClear();
          drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, f * 0.43, {
            skipPlayerToken: true,
          });
          expect(vpRec.getSaveDepth()).toBe(0);
          expect(mapSetSpy, `F${fl} Steady Frame ${f}: 0 Map.prototype.set calls`).not.toHaveBeenCalled();
          expect(
            vpRec.ops.filter((o) => (o.op === 'fill' || o.op === 'stroke') && flHexes.has(o.style)).length,
            `F${fl} Steady Frame ${f}: chamber framing ops active`,
          ).toBeGreaterThan(0);
          const rgba = extractUniqueRgba(vpRec.styles);
          if (baselineRgba === null) {
            baselineRgba = rgba;
          } else {
            expect(rgba, `F${fl} Steady Frame ${f}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
          }
        }
      } finally {
        mapSetSpy.mockRestore();
      }
      expect(staticCanvas?.rec.ops ?? [], `F${fl}: 0 static cache rebakes on steady frames`).toHaveLength(0);
      expect(vignetteCanvas?.rec.ops ?? [], `F${fl}: 0 vignette cache rebakes on steady frames`).toHaveLength(0);
    }

    // 5a-R4: Border-anchor soundness when a revealed walkable anchor sits 1 tile outside bufW/bufH
    // (both pad=0 direct fallback and irregular !hasValidGrid lookup, verifying 0 lost chamber framing).
    for (const irregular of [false, true] as const) {
      disposeTileCaches();
      activeDom?.restore();
      activeDom = null; // Force pad=0 direct fallback (no document offscreen canvas)
      const borderCells: DungeonRenderCell[] = [];
      const bw = 14;
      const bh = 10;
      for (let y = 0; y < bh; y += 1) {
        for (let x = 0; x < bw; x += 1) {
          const isAnchor = x === 11 && y === 5;
          borderCells.push(
            makeCell(x, y, {
              walkable: true,
              fog: 'visible',
              marker: isAnchor ? 'sanctuary' : 'none',
              isCorridor: false,
            }),
          );
        }
      }
      if (irregular) {
        borderCells.push(makeCell(-1, -1, { walkable: false, fog: 'hidden' }));
      }
      const borderRec = createRecorder();
      // Viewport 624x480 with player at (4,5) -> tileSize=48, originX=624/2 - 4.5*48 = 96;
      // Tile (10,5) sits at tx=576 < 624 (on-screen), while anchor (11,5) sits at tx=624 (outside bufW=624).
      drawDungeonViewport(
        borderRec.ctx,
        {
          floor: 5,
          width: bw,
          height: bh,
          playerX: 4,
          playerY: 5,
          cells: borderCells,
        },
        624,
        480,
        0.5,
        { skipPlayerToken: true },
      );
      expect(borderRec.getSaveDepth()).toBe(0);
      const sanctPig = CHAMBER_FRAMING_PIGMENTS[5].sanctuary;
      expect(
        borderRec.ops.filter((o) => o.op === 'fill' && o.style === sanctPig.apron).length,
        `pad=0 border anchor (irregular=${String(irregular)}): on-screen border tiles (10,4..6) keep Pass 2a framing`,
      ).toBe(3);
      expect(
        borderRec.ops.filter((o) => o.op === 'stroke' && o.style === sanctPig.rail).length,
        `pad=0 border anchor (irregular=${String(irregular)}): on-screen border tiles (10,4..6) keep Pass 2a rails`,
      ).toBe(3);
    }
    activeDom = installSpyDom();

    // 5b. Tier-1 zero-churn verification across ALL 42 registered hexes
    const all42Hexes: string[] = [];
    for (const fl of CHAMBER_FLOORS) {
      for (const room of CHAMBER_ROOMS) {
        all42Hexes.push(CHAMBER_FRAMING_PIGMENTS[fl][room].apron, CHAMBER_FRAMING_PIGMENTS[fl][room].rail);
      }
    }
    expect(all42Hexes).toHaveLength(42);
    const t1SetSpy = vi.spyOn(Map.prototype, 'set');
    const t1DelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 0; i <= 200; i += 1) {
        const a = i / 200;
        for (const h of all42Hexes) {
          expect(withAlpha(h, a)).toBe(withAlpha(h.toLowerCase(), a));
        }
      }
      expect(t1SetSpy, 'All 42 hexes incur 0 Map.set churn in withAlpha').not.toHaveBeenCalled();
      expect(t1DelSpy, 'All 42 hexes incur 0 Map.delete churn in withAlpha').not.toHaveBeenCalled();
    } finally {
      t1SetSpy.mockRestore();
      t1DelSpy.mockRestore();
    }

    // 5c. releaseTileFloorCache & disposeTileCaches clean up & follow-up renders cleanly
    releaseTileFloorCache();
    disposeTileCaches();
    const postDisposeRec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      postDisposeRec.ctx,
      build3x3RoomCells(3, 3, { marker: 'secret' }),
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.7,
      640,
      480,
    );
    expect(postDisposeRec.ops.filter((o) => o.op === 'fill')).toHaveLength(8);

    // 5d. Static source redlines on src/render/tiles.ts & this test file
    const tilesSrc = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(resolve('tests/world-2f-4f-5f-chamber-framing.test.ts'), 'utf8');

    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;

    // Hunk 1 placement: after PHASE_SEED_SEAL_COURT_CADENCE
    const c208SeedIdx = tilesSrc.indexOf('const PHASE_SEED_SEAL_COURT_CADENCE =');
    const c209PigmentIdx = tilesSrc.indexOf('export const CHAMBER_FRAMING_PIGMENTS');
    expect(c208SeedIdx).toBeGreaterThan(-1);
    expect(c209PigmentIdx).toBeGreaterThan(c208SeedIdx);

    // Hunk 2 placement: releaseTileFloorCache clears all SCRATCH_CHAMBER_FRAMING_* after SCRATCH_SEAL_CADENCE_CLIP_CELLS
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const disposeStart = tilesSrc.indexOf('export function disposeTileCaches(');
    const releaseBlock = tilesSrc.slice(releaseStart, disposeStart);
    const sealClipIdx = releaseBlock.indexOf('SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;');
    const chamberClearIdx = releaseBlock.indexOf('SCRATCH_CHAMBER_FRAMING_CELLS.length = 0;');
    expect(sealClipIdx).toBeGreaterThan(-1);
    expect(chamberClearIdx).toBeGreaterThan(sealClipIdx);
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.clear();');
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_GRID_NB_CACHE.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_GRID_NB_TOUCHED.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_NEIGHBOR_CELLS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_NEIGHBOR_INDEX.clear();');
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_DRAWS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_CHAMBER_FRAMING_CLIP_CELLS.length = 0;');

    // Hunk 3 placement & zero-alloc / zero-redline guard: strictly after drawSealCourtCadenceOverlayInternal & before pushCellToRenderBuckets
    const c208InternalIdx = tilesSrc.indexOf('function drawSealCourtCadenceOverlayInternal(');
    const c209StartIdx = tilesSrc.indexOf('function isChamberFramingAnchorMarker(');
    const pushBucketsIdx = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(c208InternalIdx).toBeGreaterThan(-1);
    expect(c209StartIdx).toBeGreaterThan(c208InternalIdx);
    expect(pushBucketsIdx).toBeGreaterThan(c209StartIdx);

    const hunk3Block = tilesSrc.slice(c209StartIdx, pushBucketsIdx);
    expect(hunk3Block).toContain('export function drawSpecialRoomChamberFramingOverlay(');
    expect(hunk3Block).toContain('function drawSpecialRoomChamberFramingOverlayInternal(');
    const hunk3Code = hunk3Block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    expect(hunk3Block).not.toContain(SHADOW_PROP);
    expect(hunk3Code).not.toMatch(dotAlphaRe);
    expect(hunk3Code).not.toContain('withAlpha(');
    expect(hunk3Code).not.toContain('.arc(');
    expect(hunk3Code).not.toContain("'lighter'");
    expect(hunk3Block).not.toContain('@ts-' + 'ignore');
    expect(hunk3Block).not.toContain('@ts-' + 'expect-error');
    expect(hunk3Block).not.toContain('eslint-' + 'disable');
    expect(hunk3Code).not.toMatch(anyTypeRe);
    expect(hunk3Code).not.toMatch(postfixBangRe);
    expect(hunk3Code).not.toContain('console.');
    expect(hunk3Code).not.toContain('Math.random');
    expect(hunk3Code).not.toContain('Date.now');
    expect(hunk3Code).not.toMatch(/\bnew\s+(Array|Set|Map|Float32Array|Float64Array|Int32Array|Uint8Array)\b/);
    expect(hunk3Code).not.toContain('[]');
    expect(hunk3Code).not.toContain('{}');

    // Hunk 4 placement: drawSpecialRoomChamberFramingOverlayInternal wired strictly BEFORE Pass 2a 4F corrosive tide
    const vpStart = tilesSrc.indexOf('\nexport function drawDungeonViewport(');
    const tideCommentIdx = tilesSrc.indexOf('// Dynamic Pass 2a: 4F corrosive tide overlays', vpStart);
    const chamberCallIdx = tilesSrc.indexOf('drawSpecialRoomChamberFramingOverlayInternal(', vpStart);
    expect(vpStart).toBeGreaterThan(-1);
    expect(tideCommentIdx).toBeGreaterThan(vpStart);
    expect(chamberCallIdx).toBeGreaterThan(vpStart);
    expect(chamberCallIdx).toBeLessThan(tideCommentIdx);

    // Redlines on this test file itself
    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testCode).not.toMatch(dotAlphaRe);
    expect(testSrc).not.toContain('@ts-' + 'ignore');
    expect(testSrc).not.toContain('@ts-' + 'expect-error');
    expect(testSrc).not.toContain('eslint-' + 'disable');
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
  });
});
