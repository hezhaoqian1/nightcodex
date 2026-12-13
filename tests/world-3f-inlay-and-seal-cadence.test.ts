import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  TILE_METRICS,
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
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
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

const FRAMED_ROOMS: readonly FramedSpecialRoomMarker[] = [
  'sanctuary',
  'vault',
  'altar',
  'relic',
  'elite',
  'boss',
];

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
    setLineDash(segments: number[]): void {
      lineDashVal = [...segments];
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
    reset: () => {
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
  const canvases: MockOffscreenCanvas[] = [];
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDoc = {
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
    value: mockDoc,
    configurable: true,
    writable: true,
  });
  return {
    canvases,
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: () => canvases.find((c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height),
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    },
  };
}

// =============================================================================
// Cell & Room View Builders
// =============================================================================

interface CellOverrides {
  readonly walkable?: boolean;
  readonly fog?: FogState;
  readonly marker?: RoomMarker;
  readonly framingMarker?: FramedSpecialRoomMarker;
  readonly hasLantern?: boolean;
  readonly isCorridor?: boolean;
  readonly corridorAxis?: 'none' | 'horizontal' | 'vertical';
}

function makeCell(x: number, y: number, overrides: CellOverrides = {}): DungeonRenderCell {
  const base: {
    x: number;
    y: number;
    walkable: boolean;
    fog: FogState;
    marker: RoomMarker;
    hasLantern: boolean;
    framingMarker?: FramedSpecialRoomMarker;
    isCorridor?: boolean;
    corridorAxis?: 'none' | 'horizontal' | 'vertical';
  } = {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
  if (overrides.framingMarker !== undefined) base.framingMarker = overrides.framingMarker;
  if (overrides.isCorridor !== undefined) base.isCorridor = overrides.isCorridor;
  if (overrides.corridorAxis !== undefined) base.corridorAxis = overrides.corridorAxis;
  return base as DungeonRenderCell;
}

function build3x3RoomCells(
  cx: number,
  cy: number,
  centerOverrides: CellOverrides,
  surroundOverrides: CellOverrides = {},
): DungeonRenderCell[] {
  const cells: DungeonRenderCell[] = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      cells.push(
        makeCell(
          cx + dx,
          cy + dy,
          dx === 0 && dy === 0 ? centerOverrides : surroundOverrides,
        ),
      );
    }
  }
  return cells;
}

function buildFloorRoomView(
  floor: FloorNumber,
  opts: {
    readonly playerX?: number;
    readonly playerY?: number;
    readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  } = {},
): DungeonRenderView {
  const w = 13;
  const h = 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (border) {
        const isNorthSconce = y === 0 && x === 6;
        cells.push(makeCell(x, y, { walkable: false, fog: 'visible', hasLantern: isNorthSconce }));
      } else {
        let marker: RoomMarker = 'none';
        let framingMarker: FramedSpecialRoomMarker | undefined;
        let hasLantern = false;
        if (x === 3 && y === 4) marker = 'sanctuary';
        else if (x === 9 && y === 4) {
          marker = 'none';
          framingMarker = 'vault';
        } else if (x === 6 && y === 6) marker = 'boss';
        else if (x === 10 && y === 2) marker = 'exit';
        else if (x === 6 && y === 2) hasLantern = true;
        cells.push(makeCell(x, y, { walkable: true, fog: 'visible', marker, framingMarker, hasLantern }));
      }
    }
  }
  return {
    floor,
    width: w,
    height: h,
    playerX: opts.playerX ?? 6,
    playerY: opts.playerY ?? 4,
    cells,
    patrolLanterns: opts.patrolLanterns ?? [{ x: 8, y: 2, lightRadius: 3 }],
  };
}

function allInlayHexSet(): Set<string> {
  const s = new Set<string>();
  for (const r of FRAMED_ROOMS) {
    s.add(SEAL_COURT_INLAY_PIGMENTS[r].apron);
    s.add(SEAL_COURT_INLAY_PIGMENTS[r].rail);
  }
  return s;
}

function isCadenceOrInlayOp(op: RecordedOp): boolean {
  if (op.op === 'fill' && op.style === SEAL_COURT_CADENCE_WELL) return true;
  if (op.op === 'stroke' && op.style === SEAL_COURT_CADENCE_FILLET) return true;
  const inlayHexes = allInlayHexSet();
  return (op.op === 'fill' || op.op === 'stroke') && inlayHexes.has(op.style);
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  return [...new Set(styles.filter((s) => s.startsWith('rgba(')))].sort();
}

function tileKeyFromBounds(bounds: PathBounds | null, ox: number, oy: number, ts: number): string {
  if (bounds === null) return 'none';
  const gx = Math.floor((bounds.cx - ox) / ts);
  const gy = Math.floor((bounds.cy - oy) / ts);
  return `${gx},${gy}`;
}

function findContinuousExtremum(
  sampleFn: (t: number) => number,
  periodSec: number,
  mode: 'max' | 'min',
): number {
  const steps = 96;
  const dt = periodSec / steps;
  let bestT = 0;
  let bestV = mode === 'max' ? -Infinity : Infinity;
  for (let i = 0; i < steps; i += 1) {
    const t = i * dt;
    const v = sampleFn(t);
    if ((mode === 'max' && v > bestV) || (mode === 'min' && v < bestV)) {
      bestV = v;
      bestT = t;
    }
  }
  const phi = (Math.sqrt(5) - 1) * 0.5;
  let lo = bestT - dt * 1.2;
  let hi = bestT + dt * 1.2;
  let x1 = hi - phi * (hi - lo);
  let x2 = lo + phi * (hi - lo);
  let f1 = sampleFn(x1);
  let f2 = sampleFn(x2);
  for (let iter = 0; iter < 28; iter += 1) {
    const chooseRight = mode === 'max' ? f1 < f2 : f1 > f2;
    if (chooseRight) {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + phi * (hi - lo);
      f2 = sampleFn(x2);
    } else {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - phi * (hi - lo);
      f1 = sampleFn(x1);
    }
  }
  const mid = sampleFn((lo + hi) * 0.5);
  return mode === 'max' ? Math.max(bestV, f1, f2, mid) : Math.min(bestV, f1, f2, mid);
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
// 5-Pillar TDD Suite — [WORLD-VIS-3F-INLAY-AND-SEAL-CADENCE]
// =============================================================================

describe('[WORLD-VIS-3F-INLAY-AND-SEAL-CADENCE] 3F「镇碑古庭」3x3 Special-Room Inlays & Bronze Seal-Grid Cadence', () => {
  it('Pillar 1: enforces exported pigment contracts, Floor-3 isolation, 6-room distinctness/batching, priority & connector gating, geometry bounds/LOD, and strict viewport Z-order', () => {
    // 1a. Exact exported pigments & deep freeze
    expect(SEAL_COURT_CADENCE_WELL).toBe('#2B1603');
    expect(SEAL_COURT_CADENCE_FILLET).toBe('#351B03');
    expect(Object.isFrozen(SEAL_COURT_INLAY_PIGMENTS)).toBe(true);
    const expectedPigments: Record<FramedSpecialRoomMarker, { readonly apron: string; readonly rail: string }> = {
      sanctuary: { apron: '#04223C', rail: '#032346' },
      vault: { apron: '#401802', rail: '#431901' },
      altar: { apron: '#390B4E', rail: '#400E56' },
      relic: { apron: '#181A45', rail: '#1B1E4E' },
      elite: { apron: '#461304', rail: '#4A1403' },
      boss: { apron: '#4B0B08', rail: '#500C08' },
    };
    const apronSet = new Set<string>();
    const railSet = new Set<string>();
    for (const room of FRAMED_ROOMS) {
      expect(Object.isFrozen(SEAL_COURT_INLAY_PIGMENTS[room])).toBe(true);
      expect(SEAL_COURT_INLAY_PIGMENTS[room].apron).toBe(expectedPigments[room].apron);
      expect(SEAL_COURT_INLAY_PIGMENTS[room].rail).toBe(expectedPigments[room].rail);
      apronSet.add(SEAL_COURT_INLAY_PIGMENTS[room].apron);
      railSet.add(SEAL_COURT_INLAY_PIGMENTS[room].rail);
    }
    expect(apronSet.size).toBe(6);
    expect(railSet.size).toBe(6);
    expect(new Set([...apronSet, ...railSet, SEAL_COURT_CADENCE_WELL, SEAL_COURT_CADENCE_FILLET]).size).toBe(14);

    // 1b. Floor-3 strict isolation (standalone + viewport)
    const sampleCells = build3x3RoomCells(3, 3, { marker: 'sanctuary' });
    for (const fl of [1, 2, 4, 5] as const) {
      const rec = createRecorder();
      drawSealCourtCadenceOverlay(rec.ctx, sampleCells, 0, 0, 48, FLOOR_THEMES[fl], 0.6, 3, 3, 640, 480);
      expect(rec.ops, `Standalone Floor ${fl} must emit 0 ops`).toHaveLength(0);
      expect(rec.counts.save).toBe(0);

      disposeTileCaches();
      const vpRec = createRecorder();
      drawDungeonViewport(vpRec.ctx, buildFloorRoomView(fl), VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
      });
      expect(vpRec.ops.filter(isCadenceOrInlayOp), `Viewport Floor ${fl} emits 0 3F cadence/inlay ops`).toHaveLength(0);
    }

    // 1c. All 6 special rooms simultaneous batching (<=1 fillStyle + <=1 strokeStyle per active room type), 0 arc, 0 lighter, 0 rgba
    const sixRoomCells: DungeonRenderCell[] = [];
    FRAMED_ROOMS.forEach((room, idx) => {
      const cx = 2 + idx * 4;
      const cy = 2;
      sixRoomCells.push(...build3x3RoomCells(cx, cy, { marker: room }));
    });
    const batchRec = createRecorder();
    drawSealCourtCadenceOverlay(batchRec.ctx, sixRoomCells, 0, 0, 48, FLOOR_THEMES[3], 1.1, undefined, undefined, 1600, 600);
    expect(batchRec.counts.arc, '0 arc() calls').toBe(0);
    expect(batchRec.counts.lighterOps, '0 lighter composite ops').toBe(0);
    expect(extractUniqueRgba(batchRec.styles), '0 rgba() string churn').toHaveLength(0);
    expect(batchRec.getSaveDepth()).toBe(0);
    for (const room of FRAMED_ROOMS) {
      const { apron, rail } = SEAL_COURT_INLAY_PIGMENTS[room];
      expect(batchRec.fillStyleWrites.filter((s) => s === apron), `${room}: <=1 apron fillStyle write`).toHaveLength(1);
      expect(batchRec.strokeStyleWrites.filter((s) => s === rail), `${room}: <=1 rail strokeStyle write`).toHaveLength(1);
      expect(batchRec.ops.filter((o) => o.op === 'fill' && o.style === apron), `${room}: all 8 surrounding tiles framed`).toHaveLength(8);
      expect(batchRec.ops.filter((o) => o.op === 'stroke' && o.style === rail), `${room}: all 8 surrounding rails stroked`).toHaveLength(8);
    }
    // Cadence well & fillet style batching <= 1 each
    expect(batchRec.fillStyleWrites.filter((s) => s === SEAL_COURT_CADENCE_WELL).length).toBeLessThanOrEqual(1);
    expect(batchRec.strokeStyleWrites.filter((s) => s === SEAL_COURT_CADENCE_FILLET).length).toBeLessThanOrEqual(1);

    // 1d. Scrubbed framingMarker promotion (vault & boss) emits full 8-tile 3x3 frame
    for (const scrubbedRoom of ['vault', 'boss'] as const) {
      const scrubbedCells = build3x3RoomCells(4, 4, { marker: 'none', framingMarker: scrubbedRoom });
      const sRec = createRecorder();
      drawSealCourtCadenceOverlay(sRec.ctx, scrubbedCells, 0, 0, 48, FLOOR_THEMES[3], 0.7, undefined, undefined, 640, 480);
      expect(sRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS[scrubbedRoom].apron)).toHaveLength(8);
      expect(sRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_INLAY_PIGMENTS[scrubbedRoom].rail)).toHaveLength(8);
      // Scrubbed vault (marker='none', framingMarker='vault') has hasSeal=0 -> emits Pass A1 well + Pass A2 bezel + 4 L-brackets!
      // Scrubbed boss (marker='none', framingMarker='boss') is excluded -> emits 0 bronze cadence ops on center!
      const cadenceFills = sRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL);
      const cadenceStrokes = sRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET);
      if (scrubbedRoom === 'vault') {
        expect(cadenceFills).toHaveLength(1);
        expect(cadenceStrokes).toHaveLength(1);
        expect(cadenceStrokes[0]?.subPaths).toHaveLength(5);
      } else {
        expect(cadenceFills).toHaveLength(0);
        expect(cadenceStrokes).toHaveLength(0);
      }
    }

    // 1e. Exact Sub-Pass 2 priority order matching Pass 1 getFramedSpecialRoomPriority:
    //     boss(6) > elite(5) > vault(4) > altar(3) > sanctuary(2) > relic(1), and cardinal beats diagonal!
    const orderedPairs: readonly (readonly [FramedSpecialRoomMarker, FramedSpecialRoomMarker])[] = [
      ['boss', 'elite'],
      ['elite', 'vault'],
      ['vault', 'altar'],
      ['altar', 'sanctuary'],
      ['sanctuary', 'relic'],
    ];
    for (const [higher, lower] of orderedPairs) {
      // Target tile (3,3) sits between higher (east 4,3) and lower (west 2,3) -> higher must win!
      const cells = [
        makeCell(2, 3, { marker: lower }),
        makeCell(3, 3, { marker: 'none' }),
        makeCell(4, 3, { marker: higher }),
      ];
      const pRec = createRecorder();
      drawSealCourtCadenceOverlay(pRec.ctx, cells, 0, 0, 48, FLOOR_THEMES[3], 0.5, undefined, undefined, 640, 480);
      expect(
        pRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS[higher].apron),
        `${higher} beats ${lower}`,
      ).toHaveLength(1);
      expect(
        pRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS[lower].apron),
        `${lower} loses to ${higher}`,
      ).toHaveLength(0);
    }
    // Cardinal altar beats diagonal boss!
    const cardVsDiagCells = [
      makeCell(2, 2, { marker: 'boss' }),
      makeCell(3, 2, { marker: 'altar' }),
      makeCell(2, 3, { marker: 'none' }),
      makeCell(3, 3, { marker: 'none' }),
    ];
    const cdRec = createRecorder();
    drawSealCourtCadenceOverlay(cdRec.ctx, cardVsDiagCells, 0, 0, 48, FLOOR_THEMES[3], 0.5, undefined, undefined, 640, 480);
    const tile33Inlays = cdRec.ops.filter(
      (o) => o.op === 'fill' && allInlayHexSet().has(o.style) && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
    );
    expect(tile33Inlays).toHaveLength(1);
    expect(tile33Inlays[0]?.style, 'cardinal altar beats diagonal boss').toBe(SEAL_COURT_INLAY_PIGMENTS.altar.apron);

    // 1f. Diagonal connector gate + corridor/own-marked/explored/hidden/wall exclusion for Sub-Pass 2
    // Diagonal boss at (2,2), target at (3,3), BOTH shared orthogonal (3,2) and (2,3) are walls -> 0 inlay on (3,3)
    const blockedDiag = [
      makeCell(2, 2, { marker: 'boss' }),
      makeCell(3, 2, { walkable: false }),
      makeCell(2, 3, { walkable: false }),
      makeCell(3, 3, { marker: 'none' }),
    ];
    const bdRec = createRecorder();
    drawSealCourtCadenceOverlay(bdRec.ctx, blockedDiag, 0, 0, 48, FLOOR_THEMES[3], 0.5, undefined, undefined, 640, 480);
    expect(bdRec.ops.filter((o) => o.op === 'fill' && allInlayHexSet().has(o.style))).toHaveLength(0);

    // Corridor exclusions (isCorridor: true, corridorAxis: 'horizontal'/'vertical', inferred wall-bounded corridor)
    const corridorCells = [
      makeCell(3, 3, { marker: 'sanctuary' }),
      makeCell(4, 3, { marker: 'none', isCorridor: true }),
      makeCell(2, 3, { marker: 'none', corridorAxis: 'horizontal' }),
      makeCell(3, 4, { marker: 'none', corridorAxis: 'vertical' }),
      // Inferred vertical corridor at (3,2) bounded by walls at (2,2) & (4,2)
      makeCell(2, 2, { walkable: false }),
      makeCell(3, 2, { marker: 'none' }),
      makeCell(4, 2, { walkable: false }),
    ];
    const corRec = createRecorder();
    drawSealCourtCadenceOverlay(corRec.ctx, corridorCells, 0, 0, 48, FLOOR_THEMES[3], 0.5, undefined, undefined, 640, 480);
    expect(corRec.ops.filter((o) => o.op === 'fill' && allInlayHexSet().has(o.style)), 'All corridor variants excluded from Sub-Pass 2').toHaveLength(0);

    // Own-marked, explored, hidden, wall target tiles excluded from Sub-Pass 2
    const targetExclCells = [
      makeCell(3, 3, { marker: 'sanctuary' }),
      makeCell(4, 3, { marker: 'entrance' }),
      makeCell(2, 3, { marker: 'none', framingMarker: 'altar' }),
      makeCell(3, 2, { marker: 'none', fog: 'explored' }),
      makeCell(3, 4, { marker: 'none', fog: 'hidden' }),
    ];
    const teRec = createRecorder();
    drawSealCourtCadenceOverlay(teRec.ctx, targetExclCells, 0, 0, 48, FLOOR_THEMES[3], 0.5, undefined, undefined, 640, 480);
    expect(teRec.ops.filter((o) => o.op === 'fill' && allInlayHexSet().has(o.style))).toHaveLength(0);

    // 1g. Geometry bounds & LOD across ts = 12, 16, 24, 32, 48, 64
    for (const ts of [12, 16, 24, 32, 48, 64] as const) {
      const cells = [
        ...build3x3RoomCells(2, 2, { marker: 'sanctuary' }),
        makeCell(6, 2, { marker: 'none', hasLantern: true }), // hasSeal = 0
        makeCell(8, 2, { marker: 'relic' }), // hasSeal = 1
      ];
      const rec = createRecorder();
      drawSealCourtCadenceOverlay(rec.ctx, cells, 0, 0, ts, FLOOR_THEMES[3], 1.1, undefined, undefined, 1600, 600);
      expect(rec.counts.arc).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);

      const inlayFills = rec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron);
      const inlayStrokes = rec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_INLAY_PIGMENTS.sanctuary.rail);
      if (ts < 16) {
        expect(inlayFills, `ts=${ts} < 16 gates Sub-Pass 2 off`).toHaveLength(0);
        expect(inlayStrokes, `ts=${ts} < 16 gates Sub-Pass 2 rails off`).toHaveLength(0);
      } else {
        expect(inlayFills.length, `ts=${ts}: Sub-Pass 2 inlays emitted`).toBeGreaterThanOrEqual(8);
        const expectedRailLw = Math.min(Math.max(0.95, 1.45 * (ts / 48)), ts * 0.05);
        for (const op of inlayFills) {
          const b = op.bounds;
          expect(b).not.toBeNull();
          if (b !== null) {
            const gx = Math.floor(b.cx / ts);
            const gy = Math.floor(b.cy / ts);
            expect(b.minX, `ts=${ts}: inlay minX >= 0.06*ts`).toBeGreaterThanOrEqual(gx * ts + 0.06 * ts - 1e-4);
            expect(b.maxX, `ts=${ts}: inlay maxX <= 0.94*ts`).toBeLessThanOrEqual(gx * ts + 0.94 * ts + 1e-4);
            expect(b.minY, `ts=${ts}: inlay minY >= 0.06*ts`).toBeGreaterThanOrEqual(gy * ts + 0.06 * ts - 1e-4);
            expect(b.maxY, `ts=${ts}: inlay maxY <= 0.94*ts`).toBeLessThanOrEqual(gy * ts + 0.94 * ts + 1e-4);
          }
        }
        expect(inlayStrokes.length, `ts=${ts}: emits >= 8 inlay rail strokes`).toBeGreaterThanOrEqual(8);
        for (const op of inlayStrokes) {
          expect(op.lineWidth).toBeCloseTo(expectedRailLw, 5);
          const b = op.bounds;
          expect(b).not.toBeNull();
          if (b !== null) {
            const gx = Math.floor(b.cx / ts);
            const gy = Math.floor(b.cy / ts);
            expect(b.minX).toBeGreaterThanOrEqual(gx * ts + 0.06 * ts - 1e-4);
            expect(b.maxX).toBeLessThanOrEqual(gx * ts + 0.94 * ts + 1e-4);
            expect(b.minY).toBeGreaterThanOrEqual(gy * ts + 0.06 * ts - 1e-4);
            expect(b.maxY).toBeLessThanOrEqual(gy * ts + 0.94 * ts + 1e-4);
          }
        }
      }

      // Sub-Pass 1 geometry at (6,2) [hasSeal=0] vs (8,2) [hasSeal=1]
      const well62 = rec.ops.filter(
        (o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL && tileKeyFromBounds(o.bounds, 0, 0, ts) === '6,2',
      );
      const bezel62 = rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET && tileKeyFromBounds(o.bounds, 0, 0, ts) === '6,2',
      );
      const well82 = rec.ops.filter(
        (o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL && tileKeyFromBounds(o.bounds, 0, 0, ts) === '8,2',
      );
      const bezel82 = rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET && tileKeyFromBounds(o.bounds, 0, 0, ts) === '8,2',
      );
      expect(well62, `ts=${ts}: hasSeal=0 emits Pass A1 well`).toHaveLength(1);
      expect(bezel62, `ts=${ts}: hasSeal=0 emits Pass A2 bezel`).toHaveLength(1);
      expect(well82, `ts=${ts}: hasSeal=1 skips Pass A1 well`).toHaveLength(0);
      expect(bezel82, `ts=${ts}: hasSeal=1 emits Pass A2 outer bezel only`).toHaveLength(1);
      expect(bezel82[0]?.subPaths).toHaveLength(1);
      expect(bezel62[0]?.subPaths).toHaveLength(ts >= 24 ? 5 : 1);
      expect(bezel62[0]?.lineWidth).toBeCloseTo(Math.max(0.75, (1.35 * ts) / 48), 5);
      expect(well62[0]?.bounds, `ts=${ts}: hasSeal=0 well bounds non-null`).not.toBeNull();
      expect(well62[0]?.bounds, `ts=${ts}: hasSeal=0 well bounds defined`).toBeDefined();
      if (well62[0]?.bounds !== null && well62[0]?.bounds !== undefined) {
        expect(well62[0].bounds.maxX - well62[0].bounds.minX).toBeCloseTo(0.8 * ts, 3);
      }
      expect(bezel62[0]?.bounds, `ts=${ts}: hasSeal=0 bezel bounds non-null`).not.toBeNull();
      expect(bezel62[0]?.bounds, `ts=${ts}: hasSeal=0 bezel bounds defined`).toBeDefined();
      if (bezel62[0]?.bounds !== null && bezel62[0]?.bounds !== undefined) {
        expect(bezel62[0].bounds.maxX - bezel62[0].bounds.minX).toBeCloseTo(0.88 * ts, 3);
      }
    }

    // 1h. Full 3F viewport Z-order: Static blit < Pass 2a-seal-cadence < Pass 2a-seal < Pass 2b < Pass 2c
    activeDom = installSpyDom();
    const zRec = createRecorder();
    drawDungeonViewport(zRec.ctx, buildFloorRoomView(3), VIEWPORT.width, VIEWPORT.height, 0.95, {
      skipPlayerToken: true,
    });
    expect(zRec.getSaveDepth()).toBe(0);
    const staticBlits = zRec.ops.filter((o) => o.op === 'drawImage');
    const cadenceInlayOps = zRec.ops.filter(isCadenceOrInlayOp);
    const sealAmbientRunes = zRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA);
    const pass2bBossArcs = zRec.ops.filter((o) => o.op === 'stroke' && o.style === PALETTE.amberBright && o.arcs.length > 0);
    const pass2cPatrolSparks = zRec.ops.filter((o) => o.op === 'fill' && o.style === PALETTE.textPrimary && o.arcs.length > 0);

    expect(staticBlits.length).toBeGreaterThanOrEqual(1);
    expect(cadenceInlayOps.length).toBeGreaterThan(0);
    expect(sealAmbientRunes.length).toBeGreaterThan(0);
    expect(pass2bBossArcs.length).toBeGreaterThan(0);
    expect(pass2cPatrolSparks.length).toBeGreaterThan(0);

    const firstBlitSeq = staticBlits[0]?.seq ?? -1;
    const minCadenceSeq = Math.min(...cadenceInlayOps.map((o) => o.seq));
    const maxCadenceSeq = Math.max(...cadenceInlayOps.map((o) => o.seq));
    const minAmbientSeq = Math.min(...sealAmbientRunes.map((o) => o.seq));
    const minPass2bSeq = Math.min(...pass2bBossArcs.map((o) => o.seq));
    const minPass2cSeq = Math.min(...pass2cPatrolSparks.map((o) => o.seq));

    expect(minCadenceSeq, 'Pass 2a-seal-cadence paints AFTER static blit').toBeGreaterThan(firstBlitSeq);
    expect(maxCadenceSeq, 'Pass 2a-seal-cadence paints BEFORE Pass 2a-seal ambient').toBeLessThan(minAmbientSeq);
    expect(maxCadenceSeq, 'Pass 2a-seal-cadence paints BEFORE Pass 2b seals').toBeLessThan(minPass2bSeq);
    expect(maxCadenceSeq, 'Pass 2a-seal-cadence paints BEFORE Pass 2c patrol beacons').toBeLessThan(minPass2cSeq);
  });

  it('Pillar 2: passes continuous photometry, 4.4s/5.2s period fidelity, WCAG 2.1 AA CR >= 4.5:1 across 19 FGs x N/P/D/T, 0% verdigris, and dE76 >= 5.5 (sanctuary >= 9.5)', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const floorBaseRgb = hexToRgb(p3.floorBase);
    const floorWashRgb = hexToRgb(p3.floorWash);
    const crackInkRgb = hexToRgb(p3.crackInk);
    const wallShadowInkRgb = hexToRgb(p3.wallShadowInk);
    const wallCapLum = rgbLuminance(hexToRgb(p3.wallCap));
    const wellRgb = hexToRgb(SEAL_COURT_CADENCE_WELL);
    const filletRgb = hexToRgb(SEAL_COURT_CADENCE_FILLET);

    // 2a. Continuous live analytic extrema for Sub-Pass 1 (T = 4.4s) across Focal, Player, Ambient
    const sampleCadence = (
      cells: readonly DungeonRenderCell[],
      t: number,
      opType: 'fill' | 'stroke',
      px?: number,
      py?: number,
    ): number => {
      const r = createRecorder();
      drawSealCourtCadenceOverlay(r.ctx, cells, 0, 0, 48, FLOOR_THEMES[3], t, px, py, 640, 480);
      const found = r.ops.find(
        (o) => o.op === opType && (opType === 'fill' ? o.style === SEAL_COURT_CADENCE_WELL : o.style === SEAL_COURT_CADENCE_FILLET),
      );
      return found?.alpha ?? 0;
    };

    const focalCells = [makeCell(4, 2, { hasLantern: true })];
    const playerCells = [makeCell(4, 2)];
    const ambientCells = [makeCell(4, 2)];

    const focalMinA = findContinuousExtremum((t) => sampleCadence(focalCells, t, 'fill'), 4.4, 'min');
    const focalMaxA = findContinuousExtremum((t) => sampleCadence(focalCells, t, 'fill'), 4.4, 'max');
    const focalMinB = findContinuousExtremum((t) => sampleCadence(focalCells, t, 'stroke'), 4.4, 'min');
    const focalMaxB = findContinuousExtremum((t) => sampleCadence(focalCells, t, 'stroke'), 4.4, 'max');

    const playerMinA = findContinuousExtremum((t) => sampleCadence(playerCells, t, 'fill', 4, 2), 4.4, 'min');
    const playerMaxA = findContinuousExtremum((t) => sampleCadence(playerCells, t, 'fill', 4, 2), 4.4, 'max');
    const playerMinB = findContinuousExtremum((t) => sampleCadence(playerCells, t, 'stroke', 4, 2), 4.4, 'min');
    const playerMaxB = findContinuousExtremum((t) => sampleCadence(playerCells, t, 'stroke', 4, 2), 4.4, 'max');

    const ambMinA = findContinuousExtremum((t) => sampleCadence(ambientCells, t, 'fill'), 4.4, 'min');
    const ambMaxA = findContinuousExtremum((t) => sampleCadence(ambientCells, t, 'fill'), 4.4, 'max');
    const ambMinB = findContinuousExtremum((t) => sampleCadence(ambientCells, t, 'stroke'), 4.4, 'min');
    const ambMaxB = findContinuousExtremum((t) => sampleCadence(ambientCells, t, 'stroke'), 4.4, 'max');

    expect(focalMinA).toBeCloseTo(0.72 * 0.34, 3);
    expect(focalMaxA).toBeCloseTo(0.72, 3);
    expect(focalMinB).toBeCloseTo(0.78 * 0.38, 3);
    expect(focalMaxB).toBeCloseTo(0.78, 3);

    expect(playerMinA).toBeCloseTo(0.66 * 0.34, 3);
    expect(playerMaxA).toBeCloseTo(0.66, 3);
    expect(playerMinB).toBeCloseTo(0.72 * 0.38, 3);
    expect(playerMaxB).toBeCloseTo(0.72, 3);

    expect(ambMinA).toBeCloseTo(0.62 * 0.34, 3);
    expect(ambMaxA).toBeCloseTo(0.62, 3);
    expect(ambMinB).toBeCloseTo(0.68 * 0.38, 3);
    expect(ambMaxB).toBeCloseTo(0.68, 3);

    // Exact 4.4s periodicity + spatial phase diversity
    expect(sampleCadence(focalCells, 0.73 + 4.4, 'fill')).toBeCloseTo(sampleCadence(focalCells, 0.73, 'fill'), 6);
    const aCell1 = sampleCadence([makeCell(2, 2, { hasLantern: true })], 0.73, 'fill');
    const aCell2 = sampleCadence([makeCell(5, 3, { hasLantern: true })], 0.73, 'fill');
    expect(Math.abs(aCell1 - aCell2)).toBeGreaterThan(1e-3);

    // 2b. Continuous live analytic extrema for Sub-Pass 2 (T = 5.2s) for sanctuary & boss
    const sampleInlay = (room: FramedSpecialRoomMarker, t: number, opType: 'fill' | 'stroke'): number => {
      const cells = [makeCell(3, 3, { marker: room }), makeCell(4, 3)];
      const r = createRecorder();
      drawSealCourtCadenceOverlay(r.ctx, cells, 0, 0, 48, FLOOR_THEMES[3], t, undefined, undefined, 640, 480);
      const targetStyle = opType === 'fill' ? SEAL_COURT_INLAY_PIGMENTS[room].apron : SEAL_COURT_INLAY_PIGMENTS[room].rail;
      return r.ops.find((o) => o.op === opType && o.style === targetStyle)?.alpha ?? 0;
    };
    expect(findContinuousExtremum((t) => sampleInlay('sanctuary', t, 'fill'), 5.2, 'min')).toBeCloseTo(0.84 * 0.88, 3);
    expect(findContinuousExtremum((t) => sampleInlay('sanctuary', t, 'fill'), 5.2, 'max')).toBeCloseTo(0.84, 3);
    expect(findContinuousExtremum((t) => sampleInlay('sanctuary', t, 'stroke'), 5.2, 'min')).toBeCloseTo(0.86 * 0.86, 3);
    expect(findContinuousExtremum((t) => sampleInlay('sanctuary', t, 'stroke'), 5.2, 'max')).toBeCloseTo(0.86, 3);
    expect(findContinuousExtremum((t) => sampleInlay('boss', t, 'fill'), 5.2, 'min')).toBeCloseTo(0.86 * 0.88, 3);
    expect(findContinuousExtremum((t) => sampleInlay('boss', t, 'fill'), 5.2, 'max')).toBeCloseTo(0.86, 3);
    expect(findContinuousExtremum((t) => sampleInlay('boss', t, 'stroke'), 5.2, 'min')).toBeCloseTo(0.88 * 0.86, 3);
    expect(findContinuousExtremum((t) => sampleInlay('boss', t, 'stroke'), 5.2, 'max')).toBeCloseTo(0.88, 3);
    expect(sampleInlay('sanctuary', 1.2 + 5.2, 'fill')).toBeCloseTo(sampleInlay('sanctuary', 1.2, 'fill'), 6);

    // 2c. Capture REAL 3F viewport vignette stops from drawDungeonViewport (zero hardcoding!)
    const vigRec = createRecorder();
    drawDungeonViewport(vigRec.ctx, buildFloorRoomView(3), VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    const vigGrad = vigRec.radialGradients.find((g) => g.r1 >= VIEWPORT.width * 0.4 && g.stops.length >= 2);
    expect(vigGrad, '3F viewport vignette radial gradient captured').toBeDefined();

    // 2d. 0% verdigris across ALL 14 hexes, raw luminance constraints, & subtractive well check
    expect(rgbLuminance(wellRgb), 'well rawL < L(floorWash)').toBeLessThan(rgbLuminance(floorWashRgb));
    expect(rgbLuminance(filletRgb)).toBeLessThanOrEqual(0.022);

    const allEntries: readonly (readonly [string, string, number])[] = [
      ['cadenceWell', SEAL_COURT_CADENCE_WELL, focalMaxA],
      ['cadenceFillet', SEAL_COURT_CADENCE_FILLET, focalMaxB],
      ...FRAMED_ROOMS.flatMap((room): readonly (readonly [string, string, number])[] => {
        const isBoss = room === 'boss';
        return [
          [`${room}.apron`, SEAL_COURT_INLAY_PIGMENTS[room].apron, isBoss ? 0.86 : 0.84],
          [`${room}.rail`, SEAL_COURT_INLAY_PIGMENTS[room].rail, isBoss ? 0.88 : 0.86],
        ];
      }),
    ];
    expect(allEntries).toHaveLength(14);

    for (const [label, hex] of allEntries) {
      const rgb = hexToRgb(hex);
      const h = rgbHueDeg(rgb);
      expect(rgbLuminance(rgb), `${label} rawL <= 0.022`).toBeLessThanOrEqual(0.022);
      // Strictly 0% verdigris (outside 120°..195° teal-verdigris band)
      expect(h < 120 || h > 195, `${label} (${hex}) H=${h.toFixed(1)}° must be 0% verdigris`).toBe(true);
    }
    // Sanctuary specifically deep marine sapphire (B > G, H > 200°)
    const sancApron = hexToRgb(SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron);
    expect(sancApron.b).toBeGreaterThan(sancApron.g);
    expect(rgbHueDeg(sancApron)).toBeGreaterThan(200);

    // 2e. Full WCAG 2.1 AA (CR >= 4.5:1) across ALL 19 foreground tokens x (Normal + Machado P/D/T)
    //     over 3F substrates + captured vignette stops, AND L <= 0.022 < L(3F wallCap)
    const substrates: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['corridorRecess', blendRgb(crackInkRgb, floorBaseRgb, 0.54)],
      ['plinthWell', blendRgb(wallShadowInkRgb, floorBaseRgb, 0.62)],
    ];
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

    let minCr = Number.POSITIVE_INFINITY;
    for (const [subName, subRgb] of substrates) {
      for (const [pLabel, hex, peakAlpha] of allEntries) {
        const comp = blendRgb(hexToRgb(hex), subRgb, peakAlpha);
        const lum = rgbLuminance(comp);
        expect(lum, `${subName}+${pLabel} L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(lum, `${subName}+${pLabel} L < L(3F wallCap)`).toBeLessThan(wallCapLum);

        for (const [fgName, fgHex] of fgTokens) {
          const fgRgb = hexToRgb(fgHex);
          const nCr = lumContrast(rgbLuminance(fgRgb), lum);
          if (nCr < minCr) minCr = nCr;
          expect(nCr, `${fgName} vs ${subName}+${pLabel} [Normal] >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
          for (const [cvdName, mat] of CVD_MATRICES) {
            const cCr = lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(comp, mat));
            if (cCr < minCr) minCr = cCr;
            expect(cCr, `${fgName} vs ${subName}+${pLabel} [${cvdName}] >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
          }
        }

        // Also check over captured 3F vignette stops
        if (vigGrad !== undefined) {
          let parsedStops = 0;
          for (const stop of vigGrad.stops) {
            const parsed = parseRgbaOrHex(stop.color);
            if (parsed === null) continue;
            parsedStops += 1;
            const vigComp = blendRgb(parsed.rgb, comp, parsed.a);
            expect(rgbLuminance(vigComp)).toBeLessThanOrEqual(0.022);
          }
          expect(parsedStops, 'Captured 3F vignette stops must parse non-trivially').toBeGreaterThan(0);
        }
      }
    }
    expect(minCr).toBeGreaterThanOrEqual(4.5);

    // 2f. Perceptual CIE76 dE76 >= 5.5 across all 6 room inlays & >= 9.5 for sanctuary over BOTH floorBase & floorWash
    //     (tested even at minimum shimmer 0.88 * peak / 0.86 * peak!)
    for (const room of FRAMED_ROOMS) {
      const isBoss = room === 'boss';
      const minApronAlpha = (isBoss ? 0.86 : 0.84) * 0.88;
      const minRailAlpha = (isBoss ? 0.88 : 0.86) * 0.86;
      const aRgb = hexToRgb(SEAL_COURT_INLAY_PIGMENTS[room].apron);
      const rRgb = hexToRgb(SEAL_COURT_INLAY_PIGMENTS[room].rail);
      const threshold = room === 'sanctuary' ? 9.5 : 5.5;
      for (const [sName, sRgb] of [
        ['floorBase', floorBaseRgb],
        ['floorWash', floorWashRgb],
      ] as const) {
        const dA = deltaE76(blendRgb(aRgb, sRgb, minApronAlpha), sRgb);
        const dR = deltaE76(blendRgb(rRgb, sRgb, minRailAlpha), sRgb);
        expect(dA, `${room}.apron vs ${sName} dE76=${dA.toFixed(2)} >= ${threshold}`).toBeGreaterThanOrEqual(threshold);
        expect(dR, `${room}.rail vs ${sName} dE76=${dR.toFixed(2)} >= ${threshold}`).toBeGreaterThanOrEqual(threshold);
      }
    }
    // Bronze fillet peak over floorBase & floorWash clears dE76 >= 5.5
    expect(deltaE76(blendRgb(filletRgb, floorBaseRgb, 0.78), floorBaseRgb)).toBeGreaterThanOrEqual(5.5);
    expect(deltaE76(blendRgb(filletRgb, floorWashRgb, 0.78), floorWashRgb)).toBeGreaterThanOrEqual(5.5);
  });

  it('Pillar 3: enforces even-parity checkerboard, 32-emitter budget (>=24 reserved ambient + backfill), 48-inlay cap with pre-cap culling, 0 stacking, non-vacuous S>E>W>N wall sconces, and 0 FoW leaks', () => {
    // 3a. Bare 8x6 room + bare 10x1 horizontal corridor + bare 1x10 vertical corridor:
    //     ONLY even-parity ((gx+gy)&1)===0 anchors, zero cardinal adjacency!
    const bareCells: DungeonRenderCell[] = [];
    for (let y = 1; y <= 4; y += 1) {
      for (let x = 1; x <= 6; x += 1) {
        bareCells.push(makeCell(x, y));
      }
    }
    for (let x = 8; x <= 15; x += 1) {
      bareCells.push(makeCell(x, 2, { isCorridor: true }));
    }
    for (let y = 6; y <= 11; y += 1) {
      bareCells.push(makeCell(3, y, { isCorridor: true }));
    }
    const bareRec = createRecorder();
    drawSealCourtCadenceOverlay(bareRec.ctx, bareCells, 0, 0, 48, FLOOR_THEMES[3], 1.1, undefined, undefined, 1600, 900);
    const bareStrokes = bareRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET);
    expect(bareStrokes.length).toBeGreaterThanOrEqual(16);
    const coords = bareStrokes.map((op) => tileKeyFromBounds(op.bounds, 0, 0, 48));
    const coordSet = new Set(coords);
    expect(coordSet.size).toBe(coords.length);
    let hasCorridorAnchor = false;
    for (const k of coords) {
      const [xs, ys] = k.split(',');
      const gx = Number(xs);
      const gy = Number(ys);
      expect((gx + gy) & 1, `(${gx},${gy}) must be even parity`).toBe(0);
      expect(coordSet.has(`${gx + 1},${gy}`), `zero cardinal E adjacency at (${gx},${gy})`).toBe(false);
      expect(coordSet.has(`${gx},${gy + 1}`), `zero cardinal S adjacency at (${gx},${gy})`).toBe(false);
      if (gx >= 8 || gy >= 6) hasCorridorAnchor = true;
    }
    expect(hasCorridorAnchor, 'corridors also receive Tier-2 bronze cadence').toBe(true);

    // 3b. Hard cap MAX=32 & PRE_AMBIENT=8 reserving >= 24 ambient slots
    const bigHall: DungeonRenderCell[] = [];
    // 14 focal floor lanterns on ODD parity tiles so we can distinguish focal vs even-parity ambient!
    for (let i = 0; i < 14; i += 1) {
      bigHall.push(makeCell(i * 2 + 1, 0, { hasLantern: true }));
    }
    // 40 even-parity bare floor tiles on y=2..5
    for (let y = 2; y <= 5; y += 1) {
      for (let x = 0; x < 20; x += 1) {
        if (((x + y) & 1) === 0) {
          bigHall.push(makeCell(x, y));
        }
      }
    }
    const capRec = createRecorder();
    drawSealCourtCadenceOverlay(capRec.ctx, bigHall, 0, 0, 48, FLOOR_THEMES[3], 1.1, undefined, undefined, 2400, 900);
    const capStrokes = capRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET);
    expect(capStrokes, 'Hard cap MAX_SEAL_COURT_CADENCE_EMITTERS = 32').toHaveLength(32);
    const oddFocalEmitted = capStrokes.filter((op) => {
      const [xs, ys] = tileKeyFromBounds(op.bounds, 0, 0, 48).split(',');
      return ((Number(xs) + Number(ys)) & 1) === 1;
    });
    const evenAmbientEmitted = capStrokes.filter((op) => {
      const [xs, ys] = tileKeyFromBounds(op.bounds, 0, 0, 48).split(',');
      return ((Number(xs) + Number(ys)) & 1) === 0;
    });
    expect(oddFocalEmitted, 'PRE_AMBIENT capped at 8 when >=24 ambient tiles exist').toHaveLength(8);
    expect(evenAmbientEmitted, '>=24 reserved slots claimed by Tier 2 ambient').toHaveLength(24);

    // Overflow backfill when fewer than 24 ambient tiles exist (14 focal + 4 ambient -> all 18 emitted!)
    const backfillCells: DungeonRenderCell[] = [];
    for (let i = 0; i < 14; i += 1) {
      backfillCells.push(makeCell(i * 2 + 1, 0, { hasLantern: true }));
    }
    for (let i = 0; i < 4; i += 1) {
      backfillCells.push(makeCell(i * 2, 2));
    }
    const bfRec = createRecorder();
    drawSealCourtCadenceOverlay(bfRec.ctx, backfillCells, 0, 0, 48, FLOOR_THEMES[3], 1.1, undefined, undefined, 2400, 900);
    expect(bfRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET)).toHaveLength(18);

    // 3c. Sub-Pass 2 cap = 48 + pre-cap off-screen culling (off-screen inlays NEVER starve on-screen inlays!)
    const manyInlays: DungeonRenderCell[] = [];
    // 10 off-screen sanctuary rooms at negative x (-30..-6) -> 80 off-screen candidate inlays
    for (let r = 0; r < 10; r += 1) {
      manyInlays.push(...build3x3RoomCells(-30 + r * 3, 2, { marker: 'sanctuary' }));
    }
    // 7 on-screen vault rooms -> 56 on-screen candidate inlays -> capped at exactly 48!
    for (let r = 0; r < 7; r += 1) {
      manyInlays.push(...build3x3RoomCells(2 + r * 3, 2, { marker: 'vault' }));
    }
    const inlayCapRec = createRecorder();
    drawSealCourtCadenceOverlay(inlayCapRec.ctx, manyInlays, 0, 0, 32, FLOOR_THEMES[3], 1.0, undefined, undefined, 900, 400);
    const emittedVaultInlays = inlayCapRec.ops.filter(
      (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron,
    );
    const emittedOffscreenSanc = inlayCapRec.ops.filter(
      (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron,
    );
    expect(emittedOffscreenSanc, 'Off-screen inlays pre-cap culled').toHaveLength(0);
    expect(emittedVaultInlays, 'On-screen inlays capped at MAX_SEAL_COURT_INLAY_TILES = 48').toHaveLength(48);

    // 3d. Zero stacking: boss, exit, confirmed-visible walkable patrol lantern center, & Sub-Pass 2 claimed tiles
    const noStackCells: DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'boss', hasLantern: true }),
      makeCell(4, 2, { marker: 'exit', hasLantern: true }),
      makeCell(6, 2, { marker: 'none', hasLantern: true }), // occupied by visible patrol lantern!
      makeCell(8, 2, { marker: 'none', fog: 'hidden' }), // hidden tile with patrol lantern
      makeCell(10, 2, { marker: 'none' }), // even-parity tile whose neighbor is sanctuary -> claimed by Sub-Pass 2!
      makeCell(11, 2, { marker: 'sanctuary' }),
    ];
    const patrols: readonly PatrolLanternRenderItem[] = [
      { x: 6, y: 2, lightRadius: 3 },
      { x: 8, y: 2, lightRadius: 3 }, // hidden -> must NOT leak!
    ];
    const nsRec = createRecorder();
    drawSealCourtCadenceOverlay(
      nsRec.ctx,
      noStackCells,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.1,
      6,
      2,
      1280,
      720,
      undefined,
      patrols,
    );
    const cadenceTiles = new Set(
      nsRec.ops
        .filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET)
        .map((o) => tileKeyFromBounds(o.bounds, 0, 0, 48)),
    );
    expect(cadenceTiles.has('2,2'), 'boss excluded').toBe(false);
    expect(cadenceTiles.has('4,2'), 'exit excluded').toBe(false);
    expect(cadenceTiles.has('6,2'), 'confirmed-visible patrol lantern center excluded').toBe(false);
    expect(cadenceTiles.has('10,2'), 'Sub-Pass 2 claimed tile excluded from Sub-Pass 1').toBe(false);
    expect(cadenceTiles.has('11,2'), 'sanctuary focal still emits outer bezel').toBe(true);

    // Non-vacuous FoW guard: patrol lantern on hidden tile does NOT suppress visible cadence on another tile
    // and hidden special room next to visible floor emits 0 Sub-Pass 2 inlays!
    const fowLeakCells = [
      makeCell(3, 3, { marker: 'boss', fog: 'hidden' }),
      makeCell(4, 3, { marker: 'none', fog: 'visible' }), // odd parity -> would only emit if FoW leaked inlay!
    ];
    const fowRec = createRecorder();
    drawSealCourtCadenceOverlay(fowRec.ctx, fowLeakCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, undefined, undefined, 640, 480);
    expect(fowRec.ops, 'Hidden boss room leaks 0 inlays and 0 ops onto adjacent visible tile').toHaveLength(0);

    // Explored special room frames adjacent visible tile while explored tile itself gets 0 clip/ops
    const exploredAdjCells = [
      makeCell(3, 3, { marker: 'relic', fog: 'explored' }),
      makeCell(4, 3, { marker: 'none', fog: 'visible' }),
    ];
    const expAdjRec = createRecorder();
    drawSealCourtCadenceOverlay(expAdjRec.ctx, exploredAdjCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, undefined, undefined, 640, 480);
    expect(expAdjRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.relic.apron)).toHaveLength(1);
    expect(expAdjRec.clips[0]?.rects.length, 'explored-adjacent clip emits >= 1 rect').toBeGreaterThan(0);
    for (const r of expAdjRec.clips[0]?.rects ?? []) {
      expect(r.x, 'clip strictly excludes explored tile x=3').toBeGreaterThanOrEqual(4 * 48);
    }

    // 3e. Non-vacuous wall-sconce projection S > E > W > N & boss/exit wall-sconce exclusion!
    // Wall sconce at (5,5) surrounded by odd-parity floor tiles so ONLY sconce projection can light them!
    // Note: (5,6)=11 odd, (6,5)=11 odd, (4,5)=9 odd, (5,4)=9 odd! Every cardinal neighbor is ODD parity!
    const sconceWall = makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' });
    const sTile = makeCell(5, 6);
    const eTile = makeCell(6, 5);
    const wTile = makeCell(4, 5);
    const nTile = makeCell(5, 4);

    const runSconce = (
      floors: readonly DungeonRenderCell[],
      sconces: readonly DungeonRenderCell[],
      patrolsArg?: readonly PatrolLanternRenderItem[],
    ): string[] => {
      const r = createRecorder();
      drawSealCourtCadenceOverlay(
        r.ctx,
        floors,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        1.1,
        undefined,
        undefined,
        640,
        480,
        sconces,
        patrolsArg,
      );
      return r.ops
        .filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET)
        .map((o) => tileKeyFromBounds(o.bounds, 0, 0, 48));
    };

    expect(runSconce([nTile, wTile, eTile, sTile], [sconceWall]), 'S > E > W > N picks South').toEqual(['5,6']);
    // South occupied by patrol lantern -> falls through to East!
    expect(
      runSconce([nTile, wTile, eTile, sTile], [sconceWall], [{ x: 5, y: 6, lightRadius: 3 }]),
      'South excluded by patrol -> picks East',
    ).toEqual(['6,5']);
    // South is boss, East missing -> falls through to West!
    expect(
      runSconce([nTile, wTile, makeCell(5, 6, { marker: 'boss' })], [sconceWall]),
      'South boss & East absent -> picks West',
    ).toEqual(['4,5']);
    // Only North open -> picks North!
    expect(runSconce([nTile], [sconceWall]), 'Only North open -> picks North').toEqual(['5,4']);
    // Boss & Exit wall sconces (marker AND framingMarker) emit 0!
    expect(
      runSconce([sTile], [makeCell(5, 5, { walkable: false, hasLantern: true, marker: 'boss' })]),
      'boss marker wall sconce excluded',
    ).toEqual([]);
    expect(
      runSconce([sTile], [makeCell(5, 5, { walkable: false, hasLantern: true, framingMarker: 'boss' })]),
      'boss framingMarker wall sconce excluded',
    ).toEqual([]);
    expect(
      runSconce([sTile], [makeCell(5, 5, { walkable: false, hasLantern: true, marker: 'exit' })]),
      'exit marker wall sconce excluded',
    ).toEqual([]);
    expect(
      runSconce([sTile], [makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'hidden' })]),
      'hidden wall sconce excluded',
    ).toEqual([]);

    // 3f. Single run-merged FoW clip (contiguous 6-tile active row merges into 1 exact clip rect, excludes walls/hidden/explored)
    const rowCells = [
      makeCell(0, 2, { walkable: false }),
      makeCell(1, 2, { hasLantern: true }),
      makeCell(2, 2, { hasLantern: true }),
      makeCell(3, 2, { hasLantern: true }),
      makeCell(4, 2, { hasLantern: true }),
      makeCell(5, 2, { hasLantern: true }),
      makeCell(6, 2, { hasLantern: true }),
      makeCell(7, 2, { fog: 'explored' }),
      makeCell(8, 2, { fog: 'hidden' }),
    ];
    const clipRec = createRecorder();
    drawSealCourtCadenceOverlay(clipRec.ctx, rowCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, undefined, undefined, 640, 480);
    expect(clipRec.counts.clip, 'Single unified FoW clip').toBe(1);
    const clipRects = clipRec.clips[0]?.rects ?? [];
    expect(clipRects, '6 contiguous active tiles run-merge into 1 exact clip rect').toHaveLength(1);
    expect(clipRects[0]).toEqual({ x: 48, y: 96, w: 6 * 48, h: 48 });
  });

  it('Pillar 4: enforces standalone & non-grid last-wins dedup, marker precedence & prototype-key rejection, fractional fidelity, single-read TOCTOU, t=1e308 parity, and hostile ctx/alpha unwind', () => {
    // 4a. Unconditional last-wins dedup on visibleWalkableCells (all 6 tombstone flavors!)
    const tombstones: readonly (readonly [string, DungeonRenderCell])[] = [
      ['hidden', makeCell(2, 2, { fog: 'hidden' })],
      ['explored', makeCell(2, 2, { fog: 'explored' })],
      ['wall', makeCell(2, 2, { walkable: false })],
      ['boss', makeCell(2, 2, { marker: 'boss' })],
      ['exit', makeCell(2, 2, { marker: 'exit' })],
      [
        'throwing-getter',
        (() => {
          const obj: Record<string, unknown> = { x: 2, y: 2 };
          Object.defineProperty(obj, 'walkable', {
            get() {
              throw new Error('toctou-tombstone');
            },
          });
          return obj as unknown as DungeonRenderCell;
        })(),
      ],
    ];
    for (const [label, tomb] of tombstones) {
      const r = createRecorder();
      drawSealCourtCadenceOverlay(
        r.ctx,
        [makeCell(2, 2, { hasLantern: true }), tomb],
        0,
        0,
        48,
        FLOOR_THEMES[3],
        1.0,
        2,
        2,
        640,
        480,
      );
      expect(r.ops, `visibleWalkableCells last-wins tombstone (${label}) emits 0 ops`).toHaveLength(0);
    }

    // 4b. Unconditional last-wins dedup on activeLanternCells (wall sconces)
    const sconceRec = createRecorder();
    drawSealCourtCadenceOverlay(
      sconceRec.ctx,
      [makeCell(5, 6)], // odd parity -> only sconce can emit!
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
      [
        makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'visible' }),
        makeCell(5, 5, { walkable: false, hasLantern: true, fog: 'hidden' }),
      ],
    );
    expect(sconceRec.ops, 'activeLanternCells last-wins hidden tombstone emits 0 ops').toHaveLength(0);

    // 4c. Critical marker precedence & prototype-key hardening
    // marker='boss', framingMarker='vault' -> boss (excluded!)
    const bossOverVault = createRecorder();
    drawSealCourtCadenceOverlay(
      bossOverVault.ctx,
      [makeCell(2, 2, { marker: 'boss', framingMarker: 'vault', hasLantern: true })],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
    );
    expect(bossOverVault.ops).toHaveLength(0);

    // marker='exit', framingMarker='sanctuary' -> exit (excluded!)
    const exitOverSanc = createRecorder();
    drawSealCourtCadenceOverlay(
      exitOverSanc.ctx,
      [makeCell(2, 2, { marker: 'exit', framingMarker: 'sanctuary', hasLantern: true })],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
    );
    expect(exitOverSanc.ops).toHaveLength(0);

    // Hostile { marker: 'none', framingMarker: 'exit' } adjacent to sanctuary MUST be excluded from Sub-Pass 2 AND Sub-Pass 1!
    const hostileExitFramingRec = createRecorder();
    drawSealCourtCadenceOverlay(
      hostileExitFramingRec.ctx,
      [
        makeCell(3, 3, {
          marker: 'none',
          framingMarker: 'exit' as unknown as FramedSpecialRoomMarker,
          hasLantern: true,
        }),
        makeCell(4, 3, { marker: 'sanctuary', fog: 'explored' }),
      ],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      hostileExitFramingRec.ops.filter(isCadenceOrInlayOp),
      'hostile framingMarker=exit must emit 0 inlays and 0 cadence ops even adjacent to sanctuary',
    ).toHaveLength(0);

    // marker='secret', framingMarker='vault' -> hasKnownRoomMarkerStyle('secret') wins BEFORE framingMarker!
    // On odd-parity (3,2) without lantern: 'secret' is NOT a focal landmark (only vault/sanctuary/relic/altar/elite/entrance are),
    // so if marker precedence is correct, (3,2) emits 0 cadence ops (whereas mistakenly checking framingMarker first would emit vault focal!).
    const secretOverVault = createRecorder();
    drawSealCourtCadenceOverlay(
      secretOverVault.ctx,
      [makeCell(3, 2, { marker: 'secret', framingMarker: 'vault', hasLantern: false })],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
    );
    expect(secretOverVault.ops, 'known marker=secret takes precedence over framingMarker=vault').toHaveLength(0);

    // Prototype keys ('toString', 'constructor', '__proto__', '') safely rejected
    const protoCells: DungeonRenderCell[] = [
      makeCell(3, 2, {
        marker: 'toString' as unknown as RoomMarker,
        framingMarker: 'constructor' as unknown as FramedSpecialRoomMarker,
      }),
      makeCell(4, 2, {
        marker: '__proto__' as unknown as RoomMarker,
        framingMarker: '' as unknown as FramedSpecialRoomMarker,
      }),
      makeCell(5, 2, { marker: 'none' }), // adjacent to proto cells -> must NOT receive bogus inlay!
    ];
    const protoRec = createRecorder();
    drawSealCourtCadenceOverlay(protoRec.ctx, protoCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, undefined, undefined, 640, 480);
    expect(protoRec.ops.filter((o) => allInlayHexSet().has(o.style)), 'prototype keys emit 0 inlays').toHaveLength(0);

    // 4d. Fractional coordinate fidelity (never snaps to integer grid!) + non-grid viewport dedup
    const fracCell = makeCell(2.35, 3.25, { hasLantern: true });
    const fracRec = createRecorder();
    drawSealCourtCadenceOverlay(fracRec.ctx, [fracCell], 10, 20, 48, FLOOR_THEMES[3], 1.0, undefined, undefined, 640, 480);
    const fracStroke = fracRec.ops.find((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET);
    expect(fracStroke, 'fractional cell must emit bronze cadence bezel').toBeDefined();
    expect(fracStroke?.bounds).not.toBeNull();
    if (fracStroke?.bounds !== null && fracStroke?.bounds !== undefined) {
      expect(fracStroke.bounds.cx).toBeCloseTo(10 + (2.35 + 0.5) * 48, 3);
      expect(fracStroke.bounds.cy).toBeCloseTo(20 + (3.25 + 0.5) * 48, 3);
    }

    // Fractional patrol lantern standing on a HIDDEN fractional cell (6.35, 2.25) must NOT leak suppression
    // onto a co-rounded visible cell (6.1, 2.25) via validCellLookup integer-key miss!
    const fracPatrolView: DungeonRenderView = {
      floor: 3,
      width: 10,
      height: 6,
      playerX: 1,
      playerY: 1,
      cells: [
        makeCell(6.35, 2.25, { fog: 'hidden', walkable: true }),
        makeCell(6.1, 2.25, { fog: 'visible', walkable: true, hasLantern: true }),
      ],
      patrolLanterns: [{ x: 6.35, y: 2.25, lightRadius: 3 }],
    };
    const fracPatrolRec = createRecorder();
    drawDungeonViewport(fracPatrolRec.ctx, fracPatrolView, VIEWPORT.width, VIEWPORT.height, 1.0, {
      skipPlayerToken: true,
    });
    expect(
      fracPatrolRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
      'hidden fractional patrol lantern at (6.35, 2.25) must NOT suppress visible cadence at (6.1, 2.25)',
    ).toHaveLength(1);

    // Non-grid drawDungeonViewport with duplicate fractional coords deduplicates cleanly (only 1 bronze bezel on (2.35, 3.25)!)
    const nonGridView: DungeonRenderView = {
      floor: 3,
      width: 6,
      height: 6,
      playerX: 2,
      playerY: 3,
      cells: [
        makeCell(2.35, 3.25, { hasLantern: true }),
        makeCell(2.35, 3.25, { hasLantern: true }),
        makeCell(2.2, 3.25, { hasLantern: true }), // rounds to same (2,3) -> last-wins overwrites!
      ],
    };
    const ngRec = createRecorder();
    drawDungeonViewport(ngRec.ctx, nonGridView, VIEWPORT.width, VIEWPORT.height, 1.0, {
      skipPlayerToken: true,
    });
    expect(ngRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET)).toHaveLength(1);

    // 4e. Single-read TOCTOU-safe snapshot: every cell property read <= 1 time!
    const readCounts: Record<string, number> = {
      x: 0,
      y: 0,
      walkable: 0,
      fog: 0,
      marker: 0,
      framingMarker: 0,
      hasLantern: 0,
      isCorridor: 0,
      corridorAxis: 0,
    };
    const toctouCell = {} as Record<string, unknown>;
    const defs: Record<string, unknown> = {
      x: 2,
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      framingMarker: undefined,
      hasLantern: true,
      isCorridor: false,
      corridorAxis: 'none',
    };
    for (const key of Object.keys(defs)) {
      Object.defineProperty(toctouCell, key, {
        enumerable: true,
        get() {
          readCounts[key] = (readCounts[key] ?? 0) + 1;
          if ((readCounts[key] ?? 0) > 1) {
            throw new Error(`TOCTOU second read on ${key}`);
          }
          return defs[key];
        },
      });
    }
    const toctouRec = createRecorder();
    drawSealCourtCadenceOverlay(
      toctouRec.ctx,
      [toctouCell as unknown as DungeonRenderCell],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      2,
      2,
      640,
      480,
    );
    expect(toctouRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET)).toHaveLength(1);
    for (const [k, c] of Object.entries(readCounts)) {
      expect(c, `TOCTOU single-read invariant on cell.${k}`).toBeLessThanOrEqual(1);
    }

    // 4f. Degenerate timestamps & t = 1e308 parity with t = 0
    const parityCells = build3x3RoomCells(3, 3, { marker: 'vault' });
    const sigAt = (t: number): string => {
      const r = createRecorder();
      drawSealCourtCadenceOverlay(r.ctx, parityCells, 0, 0, 48, FLOOR_THEMES[3], t, 3, 3, 640, 480);
      expect(r.nonFiniteCalls).toHaveLength(0);
      return r.ops.map((o) => `${o.op}:${o.style}:${o.alpha.toFixed(6)}`).join('|');
    };
    const baseSig = sigAt(0);
    expect(baseSig.length).toBeGreaterThan(0);
    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e308, -1e308]) {
      expect(sigAt(badT), `t=${String(badT)} matches t=0`).toBe(baseSig);
    }

    // 4g. Hostile inputs, all 4 hostile alpha modes, non-snapshotting save/restore, & mid-draw throw unwind
    const nullishRec = createRecorder({ omitClosePath: true });
    drawSealCourtCadenceOverlay(nullishRec.ctx, parityCells, 0, 0, 48, FLOOR_THEMES[3], 1.0);
    expect(nullishRec.ops).toHaveLength(0);

    // Hostile visibleWalkableCells.length getter & hostile theme.floor getter
    const throwingList = {} as Record<string, unknown>;
    Object.defineProperty(throwingList, 'length', {
      get() {
        throw new Error('bad-length');
      },
    });
    const throwingTheme = {} as Record<string, unknown>;
    Object.defineProperty(throwingTheme, 'floor', {
      get() {
        throw new Error('bad-floor');
      },
    });
    const hRec = createRecorder();
    expect(() =>
      drawSealCourtCadenceOverlay(
        hRec.ctx,
        throwingList as unknown as readonly DungeonRenderCell[],
        0,
        0,
        48,
        FLOOR_THEMES[3],
        1.0,
      ),
    ).not.toThrow();
    expect(() =>
      drawSealCourtCadenceOverlay(
        hRec.ctx,
        parityCells,
        0,
        0,
        48,
        throwingTheme as unknown as FloorThemeSpec,
        1.0,
      ),
    ).not.toThrow();
    expect(hRec.getSaveDepth()).toBe(0);

    for (const mode of [
      'readonly-getter',
      'nan-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ] as const) {
      const mRec = createRecorder({ hostileMode: mode, initialAlpha: 0.75 });
      expect(() =>
        drawSealCourtCadenceOverlay(mRec.ctx, parityCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, 3, 3, 640, 480),
      ).not.toThrow();
      expect(mRec.getSaveDepth(), `${mode}: saveDepth === 0`).toBe(0);
    }

    // Non-snapshotting save/restore restores baseAlpha cleanly
    const nsAlphaRec = createRecorder({ initialAlpha: 0.65, nonSnapshottingSaveRestore: true });
    drawSealCourtCadenceOverlay(nsAlphaRec.ctx, parityCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, 3, 3, 640, 480);
    expect(nsAlphaRec.getAlpha()).toBeCloseTo(0.65, 6);
    expect(nsAlphaRec.getSaveDepth()).toBe(0);

    // Mid-draw throw unwinds save/restore, restores alpha, and leaves scratch clean for next call
    const throwFillRec = createRecorder({ initialAlpha: 0.8, nonSnapshottingSaveRestore: true, throwOnFillIndex: 0 });
    expect(() =>
      drawSealCourtCadenceOverlay(throwFillRec.ctx, parityCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, 3, 3, 640, 480),
    ).toThrow('synthetic-fill-error');
    expect(throwFillRec.getSaveDepth()).toBe(0);
    expect(throwFillRec.getAlpha()).toBeCloseTo(0.8, 6);

    const recoveryRec = createRecorder();
    drawSealCourtCadenceOverlay(recoveryRec.ctx, parityCells, 0, 0, 48, FLOOR_THEMES[3], 1.0, 3, 3, 640, 480);
    expect(recoveryRec.ops.length).toBeGreaterThan(0);
    expect(recoveryRec.getSaveDepth()).toBe(0);
  });

  it('Pillar 5: guarantees 0 static/vignette rebakes, 0 Map.prototype.set calls on steady valid-grid 3F viewport frames, Tier-1 zero-churn across all 14 hexes, cache cleanup, and static redlines', () => {
    activeDom = installSpyDom();
    const vpRec = createRecorder();
    const view3 = buildFloorRoomView(3);

    // Frame 1 warms StaticDungeonCache + VignetteCache
    drawDungeonViewport(vpRec.ctx, view3, VIEWPORT.width, VIEWPORT.height, 0.35, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas, 'StaticDungeonCache created').toBeDefined();
    expect(vignetteCanvas, 'VignetteCache created').toBeDefined();

    // Frames 2..5: 0 static rebakes, 0 vignette rebakes, 0 WITH_ALPHA_CACHE churn, AND 0 Map.prototype.set calls!
    staticCanvas?.rec.reset();
    vignetteCanvas?.rec.reset();
    let baselineRgba: string[] | null = null;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let f = 2; f <= 5; f += 1) {
        vpRec.reset();
        mapSetSpy.mockClear();
        drawDungeonViewport(vpRec.ctx, view3, VIEWPORT.width, VIEWPORT.height, f * 0.43, {
          skipPlayerToken: true,
        });
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(mapSetSpy, `Steady Frame ${f}: 0 Map.prototype.set calls on valid-grid 3F viewport`).not.toHaveBeenCalled();
        expect(vpRec.ops.filter(isCadenceOrInlayOp).length, `Steady Frame ${f}: cadence+inlay ops active`).toBeGreaterThan(0);
        const rgba = extractUniqueRgba(vpRec.styles);
        if (baselineRgba === null) {
          baselineRgba = rgba;
        } else {
          expect(rgba, `Steady Frame ${f}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
        }
      }
    } finally {
      mapSetSpy.mockRestore();
    }
    expect(staticCanvas?.rec.ops ?? [], '0 static cache rebakes on steady frames').toHaveLength(0);
    expect(vignetteCanvas?.rec.ops ?? [], '0 vignette cache rebakes on steady frames').toHaveLength(0);

    // Tier-1 zero-churn verification across ALL 14 registered hexes
    const all14Hexes = [
      SEAL_COURT_CADENCE_WELL,
      SEAL_COURT_CADENCE_FILLET,
      ...FRAMED_ROOMS.flatMap((r) => [SEAL_COURT_INLAY_PIGMENTS[r].apron, SEAL_COURT_INLAY_PIGMENTS[r].rail]),
    ];
    expect(all14Hexes).toHaveLength(14);
    const t1SetSpy = vi.spyOn(Map.prototype, 'set');
    const t1DelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 0; i <= 200; i += 1) {
        const a = i / 200;
        for (const h of all14Hexes) {
          expect(withAlpha(h, a)).toBe(withAlpha(h.toLowerCase(), a));
        }
      }
      expect(t1SetSpy, 'All 14 hexes incur 0 Map.set churn in withAlpha').not.toHaveBeenCalled();
      expect(t1DelSpy, 'All 14 hexes incur 0 Map.delete churn in withAlpha').not.toHaveBeenCalled();
    } finally {
      t1SetSpy.mockRestore();
      t1DelSpy.mockRestore();
    }

    // releaseTileFloorCache / disposeTileCaches clears scratch cleanly & follow-up renders
    releaseTileFloorCache();
    disposeTileCaches();
    const postDisposeRec = createRecorder();
    drawSealCourtCadenceOverlay(
      postDisposeRec.ctx,
      build3x3RoomCells(3, 3, { marker: 'sanctuary' }),
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(postDisposeRec.ops.filter(isCadenceOrInlayOp).length).toBeGreaterThan(0);

    // Static redlines on src/render/tiles.ts & this test file
    const tilesSrc = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(resolve('tests/world-3f-inlay-and-seal-cadence.test.ts'), 'utf8');

    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;

    // Hunk 3 boundaries: strictly after drawBellGalleryNodalResonanceOverlayInternal & before pushCellToRenderBuckets
    const bellEndAnchor = tilesSrc.indexOf('function drawBellGalleryNodalResonanceOverlayInternal(');
    const sealCadenceStart = tilesSrc.indexOf('function resolveSealCadenceOverlayMarker(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(bellEndAnchor).toBeGreaterThan(-1);
    expect(sealCadenceStart).toBeGreaterThan(bellEndAnchor);
    expect(pushBucketsStart).toBeGreaterThan(sealCadenceStart);

    const hunk3Block = tilesSrc.slice(sealCadenceStart, pushBucketsStart);
    expect(hunk3Block).toContain('export function drawSealCourtCadenceOverlay(');
    expect(hunk3Block).toContain('function drawSealCourtCadenceOverlayInternal(');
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

    // No new Map / new Uint8Array between tryIncrementalStaticPatch and drawDungeonViewport
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('\nexport function drawDungeonViewport(', patchStart);
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const patchToVp = tilesSrc.slice(patchStart, vpStart);
    expect(patchToVp).not.toContain('new Map');
    expect(patchToVp).not.toContain('new Uint8Array');

    // Hunk 2: releaseTileFloorCache clears all SCRATCH_SEAL_CADENCE_* buffers after SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const disposeStart = tilesSrc.indexOf('export function disposeTileCaches(');
    const releaseBlock = tilesSrc.slice(releaseStart, disposeStart);
    const bellClipClearIdx = releaseBlock.indexOf('SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0;');
    const cadenceClearIdx = releaseBlock.indexOf('SCRATCH_SEAL_CADENCE_CELLS.length = 0;');
    expect(bellClipClearIdx).toBeGreaterThan(-1);
    expect(cadenceClearIdx).toBeGreaterThan(bellClipClearIdx);
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear();');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_GRID_NB_CACHE.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_GRID_NB_TOUCHED.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_INLAYS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_EMITTERS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_OVERFLOW.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_DRAWS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_SEAL_CADENCE_CLIP_CELLS.length = 0;');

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

  it('R37 [37.7]: aligns Sub-Pass 2 framing priority with Pass 1 (boss > elite > vault > altar > sanctuary > relic; vault beats sanctuary)', () => {
    // [WORLD-AUD-37.7] Pass 1 priority parity: North vault + South sanctuary -> vault MUST win (both standalone & viewport)
    const vaultVsSanctuaryCells: DungeonRenderCell[] = [
      makeCell(3, 2, { marker: 'vault' }),
      makeCell(3, 3, { marker: 'none' }),
      makeCell(3, 4, { marker: 'sanctuary' }),
    ];
    const prioStandaloneRec = createRecorder();
    drawSealCourtCadenceOverlay(
      prioStandaloneRec.ctx,
      vaultVsSanctuaryCells,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    const tile33Standalone = prioStandaloneRec.ops.filter(
      (o) => o.op === 'fill' && allInlayHexSet().has(o.style) && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
    );
    expect(tile33Standalone, '[37.7] standalone (3,3) gets exactly 1 framing apron').toHaveLength(1);
    expect(tile33Standalone[0]?.style, '[37.7] North vault beats South sanctuary matching Pass 1').toBe(
      SEAL_COURT_INLAY_PIGMENTS.vault.apron,
    );
    expect(
      prioStandaloneRec.ops.filter(
        (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
      ),
      '[37.7] sanctuary must not overwrite vault on (3,3)',
    ).toHaveLength(0);

    // Full 3F drawDungeonViewport parity check on North vault + South sanctuary
    const vpPrioCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const isWall = x === 0 || y === 0 || x === 6 || y === 6;
        if (isWall) {
          vpPrioCells.push(makeCell(x, y, { walkable: false }));
        } else if (x === 3 && y === 2) {
          vpPrioCells.push(makeCell(x, y, { marker: 'vault' }));
        } else if (x === 3 && y === 4) {
          vpPrioCells.push(makeCell(x, y, { marker: 'sanctuary' }));
        } else {
          vpPrioCells.push(makeCell(x, y));
        }
      }
    }
    const vpPrioRec = createRecorder();
    drawDungeonViewport(
      vpPrioRec.ctx,
      { floor: 3, width: 7, height: 7, playerX: 1, playerY: 1, cells: vpPrioCells },
      VIEWPORT.width,
      VIEWPORT.height,
      0.7,
      { skipPlayerToken: true },
    );
    const vpVaultAprons = vpPrioRec.ops.filter(
      (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron,
    );
    const vpSancAprons = vpPrioRec.ops.filter(
      (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.sanctuary.apron,
    );
    // Row y=3 tiles (2,3), (3,3), (4,3) border BOTH vault (3,2) and sanctuary (3,4).
    // Vault (priority 4) MUST beat Sanctuary (priority 2) on all 3 shared tiles, matching Pass 1:
    // vault claims all 8 neighbors, leaving sanctuary with its 5 non-shared neighbors!
    expect(vpVaultAprons, '[37.7] viewport vault claims all 8 neighbors including shared (2,3),(3,3),(4,3)').toHaveLength(8);
    expect(vpSancAprons, '[37.7] viewport sanctuary claims only its 5 non-shared neighbors').toHaveLength(5);
    // Verify the shared cardinal tile (3,3) specifically has 1 vault apron and 0 sanctuary aprons!
    const allVpInlays = vpVaultAprons.concat(vpSancAprons);
    const gridMinX = Math.min(...allVpInlays.map((op) => op.bounds?.minX ?? Infinity));
    const gridMaxX = Math.max(...allVpInlays.map((op) => op.bounds?.maxX ?? -Infinity));
    const gridMidX = (gridMinX + gridMaxX) * 0.5;
    const gridMinY = Math.min(...vpVaultAprons.map((op) => op.bounds?.minY ?? Infinity));
    const gridMaxY = Math.max(...vpSancAprons.map((op) => op.bounds?.maxY ?? -Infinity));
    const gridMidY = (gridMinY + gridMaxY) * 0.5;
    const isCenterTile33 = (o: RecordedOp): boolean => {
      const b = o.bounds;
      return b !== null && Math.abs(b.cx - gridMidX) < 4 && Math.abs(b.cy - gridMidY) < 20;
    };
    expect(vpVaultAprons.filter(isCenterTile33), '[37.7] viewport center tile (3,3) receives vault apron (matching Pass 1)').toHaveLength(1);
    expect(vpSancAprons.filter(isCenterTile33), '[37.7] viewport center tile (3,3) receives 0 sanctuary aprons').toHaveLength(0);
  });

  it('R37 [37.8]: caches neighbor states single-read across gridCells & cellLookup (0 hidden vault FoW leak) and enforces last-wins tombstones', () => {
    // [WORLD-AUD-37.8] Single-read neighbor caching eliminates 9-read hidden vault FoW leak on BOTH gridCells and cellLookup!
    const makeFlippingHiddenVault = (x: number, y: number): { readonly cell: DungeonRenderCell; readonly getReads: () => number } => {
      let fogReads = 0;
      const obj: Record<string, unknown> = {
        x,
        y,
        walkable: true,
        marker: 'vault',
        hasLantern: false,
      };
      Object.defineProperty(obj, 'fog', {
        enumerable: true,
        get() {
          fogReads += 1;
          return fogReads === 1 ? 'hidden' : 'visible';
        },
      });
      return {
        cell: obj as unknown as DungeonRenderCell,
        getReads: () => fogReads,
      };
    };

    // 37.8a: gridCells path (5x5 grid with hidden flipping vault at (2,2) surrounded by 8 visible walkable tiles)
    const flippingGridVault = makeFlippingHiddenVault(2, 2);
    const gridW = 5;
    const gridH = 5;
    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(gridW * gridH);
    const visibleRing: DungeonRenderCell[] = [];
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        if (x === 2 && y === 2) {
          gridCells[y * gridW + x] = flippingGridVault.cell;
        } else if (x >= 1 && x <= 3 && y >= 1 && y <= 3) {
          const c = makeCell(x, y);
          gridCells[y * gridW + x] = c;
          visibleRing.push(c);
        } else {
          gridCells[y * gridW + x] = makeCell(x, y, { walkable: false });
        }
      }
    }
    const gridLeakRec = createRecorder();
    drawSealCourtCadenceOverlay(
      gridLeakRec.ctx,
      visibleRing,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      gridCells,
      gridW,
      gridH,
    );
    expect(flippingGridVault.getReads(), '[37.8] gridCells hidden vault read <= 1 time across all 8 neighbors').toBeLessThanOrEqual(1);
    expect(
      gridLeakRec.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron || o.style === SEAL_COURT_INLAY_PIGMENTS.vault.rail),
      '[37.8] gridCells hidden vault leaks 0 framing aprons/rails',
    ).toHaveLength(0);

    // 37.8b: cellLookup path (same hidden flipping vault at (2,2) surrounded by 8 visible tiles + walls triggering corridor inference)
    const flippingLookupVault = makeFlippingHiddenVault(2, 2);
    const lookupMap = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        if (x === 2 && y === 2) {
          lookupMap.set(`${x},${y}`, flippingLookupVault.cell);
        } else if (x >= 1 && x <= 3 && y >= 1 && y <= 3) {
          lookupMap.set(`${x},${y}`, makeCell(x, y));
        } else {
          lookupMap.set(`${x},${y}`, makeCell(x, y, { walkable: false }));
        }
      }
    }
    const lookupLeakRec = createRecorder();
    drawSealCourtCadenceOverlay(
      lookupLeakRec.ctx,
      visibleRing,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      null,
      0,
      0,
      lookupMap,
    );
    expect(flippingLookupVault.getReads(), '[37.8] cellLookup hidden vault read <= 1 time across all 8 neighbors').toBeLessThanOrEqual(1);
    expect(
      lookupLeakRec.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron || o.style === SEAL_COURT_INLAY_PIGMENTS.vault.rail),
      '[37.8] cellLookup hidden vault leaks 0 framing aprons/rails',
    ).toHaveLength(0);

    // 37.8c: visible vault passed in BOTH visibleWalkableCells and gridCells is read STRICTLY ONCE total (Step 0 pre-seed!)
    let visVaultFogReads = 0;
    const singleReadVisVault = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'vault',
      hasLantern: false,
    } as Record<string, unknown>;
    Object.defineProperty(singleReadVisVault, 'fog', {
      enumerable: true,
      get() {
        visVaultFogReads += 1;
        if (visVaultFogReads > 1) {
          throw new Error('visible-vault-read-twice');
        }
        return 'visible';
      },
    });
    const visGridCells = [...gridCells];
    visGridCells[2 * gridW + 2] = singleReadVisVault as unknown as DungeonRenderCell;
    const visRingWithCenter = [...visibleRing, singleReadVisVault as unknown as DungeonRenderCell];
    const visPreseedRec = createRecorder();
    drawSealCourtCadenceOverlay(
      visPreseedRec.ctx,
      visRingWithCenter,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      visGridCells,
      gridW,
      gridH,
    );
    expect(visVaultFogReads, '[37.8] visible vault in Step 0 + gridCells read strictly once').toBe(1);
    expect(
      visPreseedRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron),
      '[37.8] single-read pre-seeded visible vault frames all 8 neighbors cleanly',
    ).toHaveLength(8);

    // 37.8d: Last-wins tombstones in visibleWalkableCells take precedence over stale entries in validCellLookup & gridCells!
    const staleVaultCell = makeCell(2, 2, { marker: 'vault', fog: 'visible' });
    const tombLookup = new Map<string, DungeonRenderCell>([
      ['2,2', staleVaultCell],
      ['3,2', makeCell(3, 2)],
    ]);
    const tombLookupRec = createRecorder();
    drawSealCourtCadenceOverlay(
      tombLookupRec.ctx,
      [staleVaultCell, makeCell(2, 2, { fog: 'hidden' }), makeCell(3, 2)],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      null,
      0,
      0,
      tombLookup,
    );
    expect(
      tombLookupRec.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron),
      '[37.8] last-wins hidden tombstone in visibleWalkableCells beats stale vault in validCellLookup',
    ).toHaveLength(0);

    const tombGridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(25);
    tombGridCells[2 * 5 + 2] = staleVaultCell;
    tombGridCells[2 * 5 + 3] = makeCell(3, 2);
    const tombGridRec = createRecorder();
    drawSealCourtCadenceOverlay(
      tombGridRec.ctx,
      [staleVaultCell, makeCell(2, 2, { fog: 'hidden' }), makeCell(3, 2)],
      0,
      0,
      48,
      FLOOR_THEMES[3],
      1.0,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      tombGridCells,
      5,
      5,
    );
    expect(
      tombGridRec.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron),
      '[37.8] last-wins hidden tombstone in visibleWalkableCells beats stale vault in gridCells',
    ).toHaveLength(0);
  });

  it('R37 [37.9]: matches Pass 1 resolveEffectiveFramingMarker precedence (explicit framingMarker wins over marker for Sub-Pass 2 framing)', () => {
    // [WORLD-AUD-37.9] Match Pass 1 resolveEffectiveFramingMarker precedence: explicit framingMarker wins over marker!
    const markerFramingPairs: readonly (readonly [RoomMarker, FramedSpecialRoomMarker])[] = [
      ['encounter', 'vault'],
      ['trap', 'sanctuary'],
      ['entrance', 'altar'],
      ['secret', 'vault'],
    ];
    for (const [m, fm] of markerFramingPairs) {
      const cells = build3x3RoomCells(3, 3, { marker: m, framingMarker: fm });
      const standaloneRec = createRecorder();
      drawSealCourtCadenceOverlay(standaloneRec.ctx, cells, 0, 0, 48, FLOOR_THEMES[3], 0.9, undefined, undefined, 640, 480);
      expect(
        standaloneRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS[fm].apron),
        `[37.9] standalone {marker:${m}, framingMarker:${fm}} emits 8 ${fm} aprons`,
      ).toHaveLength(8);

      const lookup = new Map<string, DungeonRenderCell>(cells.map((c) => [`${c.x},${c.y}`, c]));
      const lookupRec = createRecorder();
      drawSealCourtCadenceOverlay(
        lookupRec.ctx,
        cells,
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.9,
        undefined,
        undefined,
        640,
        480,
        undefined,
        undefined,
        null,
        0,
        0,
        lookup,
      );
      expect(
        lookupRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS[fm].apron),
        `[37.9] cellLookup {marker:${m}, framingMarker:${fm}} emits 8 ${fm} aprons`,
      ).toHaveLength(8);
    }
  });

  it('R37 [37.10]: aligns standalone fog===hidden PRESENT_NON_WALL parity for 1x1 interior room pillars', () => {
    // [WORLD-AUD-37.10] Standalone fog==='hidden' PRESENT_NON_WALL parity for 1x1 interior room pillar!
    // Target tile (3,3) sits between 1x1 interior pillar (3,2) and south wall (3,4), bordering vault (4,3).
    // Pillar's side connectors (2,2) & (4,2) are visible walkable; pillar's far side (3,1) is fog==='hidden'.
    const pillarRoomCells: DungeonRenderCell[] = [
      makeCell(3, 1, { walkable: true, fog: 'hidden' }), // far side of 1x1 pillar (n2)
      makeCell(2, 2, { walkable: true, fog: 'visible' }), // NW revealed walkable
      makeCell(3, 2, { walkable: false, fog: 'visible' }), // 1x1 interior pillar (N)
      makeCell(4, 2, { walkable: true, fog: 'visible' }), // NE revealed walkable
      makeCell(2, 3, { walkable: true, fog: 'visible' }), // W floor
      makeCell(3, 3, { walkable: true, fog: 'visible' }), // target room floor (isCorridor: undefined!)
      makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'vault' }), // E vault
      makeCell(3, 4, { walkable: false, fog: 'visible' }), // S room wall
    ];
    const standalonePillarRec = createRecorder();
    drawSealCourtCadenceOverlay(
      standalonePillarRec.ctx,
      pillarRoomCells,
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.8,
      undefined,
      undefined,
      640,
      480,
    );
    const allCellsPillarRec = createRecorder();
    drawSealCourtCadenceOverlay(
      allCellsPillarRec.ctx,
      pillarRoomCells.filter((c) => c.walkable && c.fog === 'visible'),
      0,
      0,
      48,
      FLOOR_THEMES[3],
      0.8,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      pillarRoomCells,
    );
    const standalone33Aprons = standalonePillarRec.ops.filter(
      (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
    );
    const allCells33Aprons = allCellsPillarRec.ops.filter(
      (o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron && tileKeyFromBounds(o.bounds, 0, 0, 48) === '3,3',
    );
    expect(allCells33Aprons, '[37.10] allCells path frames room tile (3,3) next to 1x1 pillar with hidden far side').toHaveLength(1);
    expect(standalone33Aprons, '[37.10] standalone path matches allCells and frames room tile (3,3)').toHaveLength(1);
    expect(
      standalonePillarRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron).length,
      '[37.10] standalone total vault apron count matches allCells count identically',
    ).toBe(
      allCellsPillarRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron).length,
    );
  });
});
