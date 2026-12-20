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
  resolveBellVertexTier,
  type FloorNumber,
  type FloorThemeSpec,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  BELL_RESONANCE_CHIME_WAVE,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawDungeonViewport,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Colorimetry, WCAG 2.1 AA, CIE76 dE76, & Machado (2009) Severity-1.0 CVD Helpers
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

function addLightRgb(bg: Rgb, light: Rgb, alpha: number): Rgb {
  return {
    r: Math.min(255, bg.r + light.r * alpha),
    g: Math.min(255, bg.g + light.g * alpha),
    b: Math.min(255, bg.b + light.b * alpha),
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

function refIsBellNodalAmbientAnchor(gx: number, gy: number): boolean {
  if (
    !Number.isSafeInteger(gx) ||
    !Number.isSafeInteger(gy) ||
    !Number.isSafeInteger(gx + 1) ||
    !Number.isSafeInteger(gy + 1) ||
    !Number.isSafeInteger(gx + gy)
  ) {
    return false;
  }
  const parity = (gx + gy) & 1;
  const vxA = parity === 0 ? gx : gx + 1;
  const vyA = gy;
  const vxB = parity === 0 ? gx + 1 : gx;
  const vyB = gy + 1;
  return resolveBellVertexTier(vxA, vyA) === 'major' || resolveBellVertexTier(vxB, vyB) === 'major';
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
  readonly getSetterThrowsAfterDrawError: () => number;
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
    sx: number;
    sy: number;
    activeClipRects: RecordedRect[];
  }

  let seq = 0;
  let saveDepth = 0;
  let alphaVal = initialAlpha;
  let fillStyle: unknown = '#0B0812';
  let strokeStyle: unknown = '#0B0812';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lineDash: number[] =
    options.initialLineDash !== undefined ? [...options.initialLineDash] : [];
  let compositeOp: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let activeClipRects: RecordedRect[] = [];
  let pendingSubPaths: SubPath[] = [];
  let pendingArcs: RecordedArc[] = [];
  let pendingRects: RecordedRect[] = [];
  let fillCounter = 0;
  let strokeCounter = 0;
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;
  const stack: Snap[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.map((n) => String(n)).join(',')})`);
        return;
      }
    }
  };

  const fmtStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { readonly __gradKey: unknown }).__gradKey);
    }
    return 'obj';
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
      fillStyleWrites.push(fmtStyle(v));
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      strokeStyleWrites.push(fmtStyle(v));
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return compositeOp;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      compositeOp = v;
    },
    save(): void {
      saveDepth += 1;
      counts.save += 1;
      if (!nonSnapshotting) {
        stack.push({
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          lineDash: [...lineDash],
          alphaVal,
          compositeOp,
          tx,
          ty,
          sx,
          sy,
          activeClipRects: [...activeClipRects],
        });
      }
    },
    restore(): void {
      saveDepth -= 1;
      counts.restore += 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
          lineDash = snap.lineDash;
          alphaVal = snap.alphaVal;
          compositeOp = snap.compositeOp;
          tx = snap.tx;
          ty = snap.ty;
          sx = snap.sx;
          sy = snap.sy;
          activeClipRects = snap.activeClipRects;
        }
      }
    },
    beginPath(): void {
      pendingSubPaths = [];
      pendingArcs = [];
      pendingRects = [];
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingSubPaths.push({
        points: [{ x: tx + x * sx, y: ty + y * sy }],
        closed: false,
      });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const pt = { x: tx + x * sx, y: ty + y * sy };
      const cur = pendingSubPaths[pendingSubPaths.length - 1];
      if (cur === undefined) {
        pendingSubPaths.push({ points: [pt], closed: false });
      } else {
        cur.points.push(pt);
      }
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const cur = pendingSubPaths[pendingSubPaths.length - 1];
      const p1 = { x: tx + cpx * sx, y: ty + cpy * sy };
      const p2 = { x: tx + x * sx, y: ty + y * sy };
      if (cur !== undefined) {
        cur.points.push(p1, p2);
      }
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      counts.arc += 1;
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * Math.max(Math.abs(sx), Math.abs(sy))),
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      counts.rect += 1;
      checkFinite('rect', [x, y, w, h]);
      pendingRects.push({ x: tx + x * sx, y: ty + y * sy, w: w * sx, h: h * sy });
    },
    clip(): void {
      counts.clip += 1;
      const snapshot = pendingRects.slice();
      activeClipRects = snapshot;
      clips.push({ seq: (seq += 1), rects: snapshot });
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      checkFinite('scale', [kx, ky]);
      sx *= kx;
      sy *= ky;
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
    },
    setLineDash(segments: readonly number[]): void {
      checkFinite('setLineDash', segments);
      lineDash = [...segments];
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
      if (compositeOp === 'lighter') counts.lighterOps += 1;
      const style = fmtStyle(fillStyle);
      styles.push(style);
      const r: RecordedRect = { x: tx + x * sx, y: ty + y * sy, w: w * sx, h: h * sy };
      ops.push({
        seq: (seq += 1),
        op: 'fillRect',
        style,
        alpha: alphaVal,
        compositeOp,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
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
        clipRects: activeClipRects.slice(),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    fill(): void {
      const idx = fillCounter;
      fillCounter += 1;
      if (throwOnFillIndex !== undefined && idx === throwOnFillIndex) {
        drawErrorThrown = true;
        throw new Error(`simulated nodal fill failure at #${idx}`);
      }
      counts.fill += 1;
      if (compositeOp === 'lighter') counts.lighterOps += 1;
      const style = fmtStyle(fillStyle);
      styles.push(style);
      const spCopy = pendingSubPaths.map((sp) => ({
        points: sp.points.slice(),
        closed: sp.closed,
      }));
      ops.push({
        seq: (seq += 1),
        op: 'fill',
        style,
        alpha: alphaVal,
        compositeOp,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        subPaths: spCopy,
        arcs: pendingArcs.slice(),
        rect: null,
        bounds: computeSubPathsBounds(spCopy),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      const idx = strokeCounter;
      strokeCounter += 1;
      if (throwOnStrokeIndex !== undefined && idx === throwOnStrokeIndex) {
        drawErrorThrown = true;
        throw new Error(`simulated nodal stroke failure at #${idx}`);
      }
      counts.stroke += 1;
      if (compositeOp === 'lighter') counts.lighterOps += 1;
      const style = fmtStyle(strokeStyle);
      styles.push(style);
      const spCopy = pendingSubPaths.map((sp) => ({
        points: sp.points.slice(),
        closed: sp.closed,
      }));
      ops.push({
        seq: (seq += 1),
        op: 'stroke',
        style,
        alpha: alphaVal,
        compositeOp,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        subPaths: spCopy,
        arcs: pendingArcs.slice(),
        rect: null,
        bounds: computeSubPathsBounds(spCopy),
        clipRects: activeClipRects.slice(),
      });
    },
    drawImage(...args: readonly unknown[]): void {
      const nums: number[] = [];
      for (let i = 1; i < args.length; i += 1) {
        const a = args[i];
        if (typeof a === 'number') nums.push(a);
      }
      checkFinite('drawImage', nums);
      counts.drawImage += 1;
      if (compositeOp === 'lighter') counts.lighterOps += 1;
      ops.push({
        seq: (seq += 1),
        op: 'drawImage',
        style: 'image',
        alpha: alphaVal,
        compositeOp,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        subPaths: [],
        arcs: [],
        rect: null,
        bounds: null,
        clipRects: activeClipRects.slice(),
      });
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      const stops: string[] = [];
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  if (!omitClosePath) {
    raw.closePath = (): void => {
      const cur = pendingSubPaths[pendingSubPaths.length - 1];
      if (cur !== undefined) {
        cur.closed = true;
      }
    };
  }

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'nan-getter') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => Number.NaN,
      set: (v: number) => {
        alphaVal = v;
      },
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated alpha getter failure');
      },
      set: () => {
        if (drawErrorThrown) setterThrowsAfterDrawError += 1;
        throw new Error('simulated alpha setter failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: () => {
        if (drawErrorThrown) setterThrowsAfterDrawError += 1;
        throw new Error('simulated alpha setter failure');
      },
    });
  } else {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => alphaVal,
      set: (v: number) => {
        checkFinite('alpha', [v]);
        alphaVal = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    clips,
    styles,
    fillStyleWrites,
    strokeStyleWrites,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset(): void {
      ops.length = 0;
      clips.length = 0;
      styles.length = 0;
      fillStyleWrites.length = 0;
      strokeStyleWrites.length = 0;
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
      fillCounter = 0;
      strokeCounter = 0;
      drawErrorThrown = false;
      setterThrowsAfterDrawError = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const g = globalThis as unknown as { document?: unknown };
  const hadOwnDoc = Object.prototype.hasOwnProperty.call(g, 'document');
  const prevDoc = g.document;
  const canvases: MockOffscreenCanvas[] = [];

  g.document = {
    createElement(tag: string): unknown {
      if (tag !== 'canvas') return {};
      const rec = createRecorder();
      const mockCanvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        rec,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
      canvases.push(mockCanvas);
      return mockCanvas;
    },
  };

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width || c.height > VIEWPORT.height),
    findVignetteCanvas: () =>
      canvases.find((c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height),
    restore(): void {
      if (hadOwnDoc) {
        g.document = prevDoc;
      } else {
        delete g.document;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  patch: Partial<DungeonRenderCell> = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    ...patch,
  };
}

function opTileKey(op: RecordedOp, originX: number, originY: number, ts: number): string {
  const b = op.bounds;
  if (b === null) return 'none';
  const gx = Math.floor((b.cx - originX) / ts);
  const gy = Math.floor((b.cy - originY) / ts);
  return `${gx},${gy}`;
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const set = new Set<string>();
  for (let i = 0; i < styles.length; i += 1) {
    const s = styles[i];
    if (s !== undefined && s.includes('rgba(')) {
      set.add(s);
    }
  }
  return Array.from(set).sort();
}

function expandRectsToTileKeys(
  rects: readonly RecordedRect[],
  originX: number,
  originY: number,
  ts: number,
): Set<string> {
  const keys = new Set<string>();
  for (const r of rects) {
    const x0 = Math.round((r.x - originX) / ts);
    const y0 = Math.round((r.y - originY) / ts);
    const cols = Math.round(r.w / ts);
    const rows = Math.round(r.h / ts);
    for (let dy = 0; dy < rows; dy += 1) {
      for (let dx = 0; dx < cols; dx += 1) {
        keys.add(`${x0 + dx},${y0 + dy}`);
      }
    }
  }
  return keys;
}

function buildFloorRoomView(
  floor: FloorNumber,
  opts: {
    readonly width?: number;
    readonly height?: number;
    readonly playerX?: number;
    readonly playerY?: number;
  } = {},
): DungeonRenderView {
  const width = opts.width ?? 9;
  const height = opts.height ?? 7;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const borderWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      let marker: RoomMarker = 'none';
      let framingMarker: FramedSpecialRoomMarker | undefined;
      if (x === 2 && y === 2) {
        marker = 'vault';
      } else if (x === 6 && y === 2) {
        marker = 'none';
        framingMarker = 'relic';
      } else if (x === 2 && y === 4) {
        marker = 'exit';
      } else if (x === 6 && y === 4) {
        marker = 'boss';
      }
      cells.push(
        makeCell(x, y, {
          walkable: !borderWall,
          fog: 'visible',
          marker,
          framingMarker,
          hasLantern: (x === 4 && y === 0) || (x === 4 && y === 2),
          isCorridor: false,
        }),
      );
    }
  }
  return {
    floor,
    width,
    height,
    playerX: opts.playerX ?? 4,
    playerY: opts.playerY ?? 3,
    cells,
  };
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('[WORLD-VIS-5F-ACOUSTIC-NODAL-PULSE] 5F「幽鸣钟廊」Pass 2a-bell Acoustic Nodal Pulse Overlay', () => {
  it('1. enforces Floor-5 isolation, hostile-input hardening (readSafeCellListLength, throwing getters, saveDepth === 0), all 4 hostile alpha modes & mid-draw unwind', () => {
    const theme5 = FLOOR_THEMES[5];
    const ts = 48;
    const sampleCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { hasLantern: true }),
      makeCell(3, 2, { marker: 'none', framingMarker: 'vault' }),
      makeCell(4, 2, { marker: 'sanctuary' }),
    ];

    // 1a. Direct helper emits on Floor 5 and is strictly 0-op / 0-save / 0-clip on Floors 1..4
    const rec5 = createRecorder();
    drawBellGalleryNodalResonanceOverlay(rec5.ctx, sampleCells, 0, 0, ts, theme5, 0.85, 2, 2, 640, 480);
    expect(rec5.getSaveDepth()).toBe(0);
    expect(rec5.counts.save).toBe(1);
    expect(rec5.counts.restore).toBe(1);
    expect(rec5.counts.fill).toBe(2); // (2,2) lantern + (3,2) scrubbed framingMarker='vault'; (4,2) baked static sanctuary skips Pass A
    expect(rec5.counts.stroke).toBe(3);

    for (const floor of [1, 2, 3, 4] as const) {
      const rec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        rec.ctx,
        sampleCells,
        0,
        0,
        ts,
        FLOOR_THEMES[floor],
        0.85,
        2,
        2,
        640,
        480,
      );
      expect(rec.ops, `Floor ${floor} must emit 0 ops`).toHaveLength(0);
      expect(rec.counts.save, `Floor ${floor} must skip ctx.save`).toBe(0);
      expect(rec.counts.clip, `Floor ${floor} must skip ctx.clip`).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 1b. Full drawDungeonViewport Floor 1..4 vs Floor 5 isolation
    activeDom = installSpyDom();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const vpRec = createRecorder();
      drawDungeonViewport(vpRec.ctx, buildFloorRoomView(floor), VIEWPORT.width, VIEWPORT.height, 0.8, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      const nodalOps = vpRec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
          (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
      );
      if (floor === 5) {
        expect(nodalOps.length, 'Floor 5 viewport emits Pass 2a-bell ops').toBeGreaterThan(0);
      } else {
        expect(nodalOps, `Floor ${floor} viewport emits 0 Pass 2a-bell ops`).toHaveLength(0);
      }
    }
    activeDom.restore();
    activeDom = null;

    // 1c. Guard clauses: invalid ctx, missing closePath, throwing theme, bad tileSize/origin/viewport, throwing length, baseAlpha <= 0
    const throwingLengthList = Object.defineProperty({}, 'length', {
      get(): number {
        throw new Error('hostile length getter');
      },
    }) as unknown as readonly DungeonRenderCell[];

    const throwingTheme = Object.defineProperty({}, 'floor', {
      get(): number {
        throw new Error('hostile theme.floor getter');
      },
    }) as unknown as FloorThemeSpec;

    const guardCases: readonly {
      readonly label: string;
      readonly run: (rec: RecorderHandle) => void;
      readonly recOpts?: RecorderOptions;
    }[] = [
      {
        label: 'null ctx',
        run: () =>
          drawBellGalleryNodalResonanceOverlay(
            null as unknown as CanvasRenderingContext2D,
            sampleCells,
            0,
            0,
            ts,
            theme5,
            0.5,
          ),
      },
      {
        label: 'missing closePath',
        recOpts: { omitClosePath: true },
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, sampleCells, 0, 0, ts, theme5, 0.5),
      },
      {
        label: 'null theme',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(
            rec.ctx,
            sampleCells,
            0,
            0,
            ts,
            null as unknown as FloorThemeSpec,
            0.5,
          ),
      },
      {
        label: 'throwing theme.floor',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, sampleCells, 0, 0, ts, throwingTheme, 0.5),
      },
      {
        label: 'tileSize < 12',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, sampleCells, 0, 0, 11.5, theme5, 0.5),
      },
      {
        label: 'tileSize NaN',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, sampleCells, 0, 0, Number.NaN, theme5, 0.5),
      },
      {
        label: 'tileSize overflow 1.2e308',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, sampleCells, 0, 0, 1.2e308, theme5, 0.5),
      },
      {
        label: 'non-finite originX',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(
            rec.ctx,
            sampleCells,
            Number.POSITIVE_INFINITY,
            0,
            ts,
            theme5,
            0.5,
          ),
      },
      {
        label: 'empty cells',
        run: (rec) => drawBellGalleryNodalResonanceOverlay(rec.ctx, [], 0, 0, ts, theme5, 0.5),
      },
      {
        label: 'throwing visibleWalkableCells.length (readSafeCellListLength)',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, throwingLengthList, 0, 0, ts, theme5, 0.5),
      },
      {
        label: 'invalid viewportWidth <= 0',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(
            rec.ctx,
            sampleCells,
            0,
            0,
            ts,
            theme5,
            0.5,
            undefined,
            undefined,
            0,
            480,
          ),
      },
      {
        label: 'invalid viewportHeight NaN',
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(
            rec.ctx,
            sampleCells,
            0,
            0,
            ts,
            theme5,
            0.5,
            undefined,
            undefined,
            640,
            Number.NaN,
          ),
      },
      {
        label: 'baseAlpha === 0 early-out',
        recOpts: { initialAlpha: 0 },
        run: (rec) =>
          drawBellGalleryNodalResonanceOverlay(rec.ctx, sampleCells, 0, 0, ts, theme5, 0.5),
      },
    ];

    for (const c of guardCases) {
      const rec = createRecorder(c.recOpts);
      expect(() => c.run(rec), c.label).not.toThrow();
      expect(rec.ops, `${c.label}: 0 ops`).toHaveLength(0);
      expect(rec.counts.save, `${c.label}: 0 save`).toBe(0);
      expect(rec.counts.clip, `${c.label}: 0 clip`).toBe(0);
      expect(rec.getSaveDepth(), `${c.label}: saveDepth === 0`).toBe(0);
    }

    // 1d. Hostile cell getters (throwing index, x, fog, marker, sconce getter) tolerate failure while healthy cell renders
    const hostileCellA = Object.defineProperty({}, 'x', {
      get(): number {
        throw new Error('hostile x');
      },
    }) as unknown as DungeonRenderCell;
    const hostileCellB = {
      x: 5,
      y: 5,
      get walkable(): boolean {
        throw new Error('hostile walkable');
      },
    } as unknown as DungeonRenderCell;
    const hostileSconce = {
      x: 2,
      y: 1,
      get hasLantern(): boolean {
        throw new Error('hostile sconce hasLantern');
      },
    } as unknown as DungeonRenderCell;
    const mixedHostileCells = [hostileCellA, hostileCellB, makeCell(2, 2, { hasLantern: true })];
    const hostileRec = createRecorder();
    expect(() =>
      drawBellGalleryNodalResonanceOverlay(
        hostileRec.ctx,
        mixedHostileCells,
        0,
        0,
        ts,
        theme5,
        0.5,
        undefined,
        undefined,
        640,
        480,
        [hostileSconce, throwingLengthList as unknown as DungeonRenderCell],
      ),
    ).not.toThrow();
    expect(hostileRec.getSaveDepth()).toBe(0);
    expect(hostileRec.counts.fill).toBe(1);
    expect(hostileRec.counts.stroke).toBe(1);

    // 1e. Non-snapshotting save/restore + all 4 hostile alpha modes
    for (const callerAlpha of [1, 0.82, 0.55] as const) {
      const nsRec = createRecorder({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawBellGalleryNodalResonanceOverlay(nsRec.ctx, sampleCells, 0, 0, ts, theme5, 0.6, 2, 2, 640, 480);
      expect(nsRec.getAlpha(), `callerAlpha=${callerAlpha}: restored`).toBeCloseTo(callerAlpha, 6);
      expect(nsRec.counts.save).toBe(nsRec.counts.restore);
      expect(nsRec.getSaveDepth()).toBe(0);
    }

    const hostileModes: readonly HostileAlphaMode[] = [
      'readonly-getter',
      'nan-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      const mRec = createRecorder({
        initialAlpha: 0.78,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(
        () =>
          drawBellGalleryNodalResonanceOverlay(
            mRec.ctx,
            sampleCells,
            0,
            0,
            ts,
            theme5,
            0.6,
            2,
            2,
            640,
            480,
          ),
        `hostile alpha mode: ${mode}`,
      ).not.toThrow();
      expect(mRec.counts.save).toBe(mRec.counts.restore);
      expect(mRec.getSaveDepth()).toBe(0);
      expect(mRec.counts.stroke).toBe(3);
    }

    // 1f. Mid-draw Pass A fill throw & Pass B stroke throw unwind saveDepth, alpha & scratch cleanly
    const fillThrowRec = createRecorder({
      initialAlpha: 0.75,
      nonSnapshottingSaveRestore: true,
      throwOnFillIndex: 0,
    });
    expect(() =>
      drawBellGalleryNodalResonanceOverlay(fillThrowRec.ctx, sampleCells, 0, 0, ts, theme5, 0.6),
    ).toThrow('simulated nodal fill failure at #0');
    expect(fillThrowRec.getSaveDepth()).toBe(0);
    expect(fillThrowRec.getAlpha()).toBeCloseTo(0.75, 6);

    const strokeHostileThrowRec = createRecorder({
      initialAlpha: 0.75,
      nonSnapshottingSaveRestore: true,
      hostileMode: 'throwing-setter-only',
      throwOnStrokeIndex: 0,
    });
    expect(() =>
      drawBellGalleryNodalResonanceOverlay(
        strokeHostileThrowRec.ctx,
        sampleCells,
        0,
        0,
        ts,
        theme5,
        0.6,
      ),
    ).toThrow('simulated nodal stroke failure at #0');
    expect(strokeHostileThrowRec.getSaveDepth()).toBe(0);
    expect(strokeHostileThrowRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);

    // Follow-up call proves scratch buffers were completely cleared in finally
    const afterThrowRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      afterThrowRec.ctx,
      [makeCell(6, 6, { hasLantern: true })],
      0,
      0,
      ts,
      theme5,
      0.6,
    );
    expect(afterThrowRec.counts.fill).toBe(1);
    expect(afterThrowRec.counts.stroke).toBe(1);
  });

  it('2. enforces arc-free style batching (<=1 fillStyle #29004D, <=1 strokeStyle #330060, 0 rgba/arc/lighter), exact 4.2s harmonic period & spatial phase diversity', () => {
    const theme5 = FLOOR_THEMES[5];
    const ts = 48;

    // 2a. Batching across multiple unmarked emitters
    const cells: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { hasLantern: true }),
      makeCell(2, 1, { hasLantern: true }),
      makeCell(3, 1, { hasLantern: true }),
      makeCell(1, 2, { marker: 'none', framingMarker: 'vault' }),
      makeCell(2, 2, { marker: 'none', framingMarker: 'sanctuary' }),
    ];
    const rec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, 1.05, 4, 2, 800, 600);
    expect(rec.counts.arc, 'ZERO arc() calls').toBe(0);
    expect(rec.counts.lighterOps, 'ZERO lighter composite ops').toBe(0);
    expect(extractUniqueRgba(rec.styles), 'ZERO rgba() strings').toEqual([]);
    expect(rec.fillStyleWrites, '<= 1 fillStyle write (#29004D)').toEqual([BELL_NODAL_AMETHYST_POOL]);
    expect(rec.strokeStyleWrites, '<= 1 strokeStyle write (#330060)').toEqual([BELL_NODAL_CHIME_FILIGREE]);
    expect(rec.counts.fill).toBe(5);
    expect(rec.counts.stroke).toBe(5);

    // 2b. Zero fillStyle writes when ALL emitters have baked static seals (alphaA === 0)
    const bakedOnlyRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      bakedOnlyRec.ctx,
      [makeCell(2, 2, { marker: 'vault' }), makeCell(3, 2, { marker: 'relic' })],
      0,
      0,
      ts,
      theme5,
      1.05,
      undefined,
      undefined,
      800,
      600,
    );
    expect(bakedOnlyRec.fillStyleWrites, '0 fillStyle writes when all emitters skip Pass A').toEqual([]);
    expect(bakedOnlyRec.counts.fill).toBe(0);
    expect(bakedOnlyRec.strokeStyleWrites).toEqual([BELL_NODAL_CHIME_FILIGREE]);
    expect(bakedOnlyRec.counts.stroke).toBe(2);

    // 2c. Exact 4.2s harmonic period & half-period breath symmetry (breath = 0.48 + 0.52 * (0.5 + 0.5*sin))
    const single = [makeCell(3, 4, { hasLantern: true })];
    const sampleAlphaAt = (t: number): { readonly a: number; readonly b: number } => {
      const r = createRecorder();
      drawBellGalleryNodalResonanceOverlay(r.ctx, single, 0, 0, ts, theme5, t);
      const fillOp = r.ops.find((o) => o.op === 'fill');
      const strokeOp = r.ops.find((o) => o.op === 'stroke');
      return { a: fillOp?.alpha ?? -1, b: strokeOp?.alpha ?? -1 };
    };

    const t0 = sampleAlphaAt(0.37);
    const tPeriod = sampleAlphaAt(0.37 + 4.2);
    const tTwoPeriod = sampleAlphaAt(0.37 + 8.4);
    const tHalf = sampleAlphaAt(0.37 + 2.1);

    expect(tPeriod.a, 'exact 4.2s periodicity Pass A').toBeCloseTo(t0.a, 6);
    expect(tPeriod.b, 'exact 4.2s periodicity Pass B').toBeCloseTo(t0.b, 6);
    expect(tTwoPeriod.a, 'exact 8.4s periodicity Pass A').toBeCloseTo(t0.a, 6);
    // Half-period breath sum: (0.48 + 0.52*0.5) * 2 = 1.48 -> alphaA(t) + alphaA(t + 2.1) === 0.76 * 1.48
    expect(t0.a + tHalf.a, 'exact half-period symmetry Pass A').toBeCloseTo(0.76 * 1.48, 5);
    expect(t0.b + tHalf.b, 'exact half-period symmetry Pass B').toBeCloseTo(0.84 * 1.48, 5);

    // 2d. Peak/trough bounds across 84-step sweep & tier alpha hierarchy (Tier 0 > Tier 1 > Tier 2)
    let ambientTile: [number, number] | null = null;
    for (let y = 1; y <= 10 && ambientTile === null; y += 1) {
      for (let x = 1; x <= 10 && ambientTile === null; x += 1) {
        if (refIsBellNodalAmbientAnchor(x, y)) {
          ambientTile = [x, y];
        }
      }
    }
    expect(ambientTile).not.toBeNull();
    const [ax, ay] = ambientTile as [number, number];

    const measureTierRange = (
      cell: DungeonRenderCell,
      px?: number,
      py?: number,
    ): { minA: number; maxA: number; minB: number; maxB: number } => {
      let minA = Number.POSITIVE_INFINITY;
      let maxA = 0;
      let minB = Number.POSITIVE_INFINITY;
      let maxB = 0;
      for (let step = 0; step < 84; step += 1) {
        const r = createRecorder();
        drawBellGalleryNodalResonanceOverlay(r.ctx, [cell], 0, 0, ts, theme5, step * 0.05, px, py);
        const fa = r.ops.find((o) => o.op === 'fill')?.alpha ?? 0;
        const sb = r.ops.find((o) => o.op === 'stroke')?.alpha ?? 0;
        if (fa < minA) minA = fa;
        if (fa > maxA) maxA = fa;
        if (sb < minB) minB = sb;
        if (sb > maxB) maxB = sb;
      }
      return { minA, maxA, minB, maxB };
    };

    const tier0 = measureTierRange(makeCell(ax, ay, { hasLantern: true }));
    const tier1 = measureTierRange(makeCell(ax, ay), ax, ay);
    const tier2 = measureTierRange(makeCell(ax, ay));

    expect(tier0.maxA).toBeCloseTo(0.76, 2);
    expect(tier0.minA).toBeCloseTo(0.76 * 0.48, 2);
    expect(tier0.maxB).toBeCloseTo(0.84, 2);
    expect(tier1.maxA).toBeCloseTo(0.68, 2);
    expect(tier1.maxB).toBeCloseTo(0.76, 2);
    expect(tier2.maxA).toBeCloseTo(0.62, 2);
    expect(tier2.maxB).toBeCloseTo(0.7, 2);
    expect(tier0.maxA).toBeGreaterThan(tier1.maxA);
    expect(tier1.maxA).toBeGreaterThan(tier2.maxA);

    // 2e. Spatial phase diversity across adjacent tiles (not synchronized blinking)
    const phaseFills = rec.ops.filter((o) => o.op === 'fill').map((o) => o.alpha.toFixed(4));
    expect(new Set(phaseFills).size, 'spatial phase diversity across adjacent emitters').toBeGreaterThanOrEqual(4);

    // 2f. Degenerate times (NaN, +/-Infinity, -0) degrade deterministically to t = 0; negative finite time is clean
    const refZero = createRecorder();
    drawBellGalleryNodalResonanceOverlay(refZero.ctx, single, 0, 0, ts, theme5, 0);
    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      const br = createRecorder();
      drawBellGalleryNodalResonanceOverlay(br.ctx, single, 0, 0, ts, theme5, badT);
      expect(br.ops.map((o) => o.alpha)).toEqual(refZero.ops.map((o) => o.alpha));
    }
    const negRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(negRec.ctx, single, 0, 0, ts, theme5, -2.75);
    expect(negRec.nonFiniteCalls).toEqual([]);
    expect(negRec.counts.fill).toBe(1);
    expect(negRec.counts.stroke).toBe(1);
  });

  it('3. enforces unconditional standalone last-wins dedup, framingMarker promotion, boss exclusion, baked static seal protection, room+corridor ambient cadence, cap=28 (>=18 ambient + backfill), and run-merged clip rects', () => {
    const theme5 = FLOOR_THEMES[5];
    const ts = 48;

    // 3a. Unconditional last-wins dedup on visibleWalkableCells (zero FoW leak, zero zombie resurrection)
    const throwingFogAt22 = {
      x: 2,
      y: 2,
      walkable: true,
      get fog(): FogState {
        throw new Error('hostile fog on later duplicate');
      },
    } as unknown as DungeonRenderCell;

    const overwriteCases: readonly { readonly label: string; readonly second: DungeonRenderCell }[] = [
      { label: 'hidden overwrites visible vault', second: makeCell(2, 2, { fog: 'hidden' }) },
      { label: 'explored overwrites visible vault', second: makeCell(2, 2, { fog: 'explored' }) },
      { label: 'wall overwrites visible vault', second: makeCell(2, 2, { walkable: false }) },
      { label: 'boss overwrites visible vault', second: makeCell(2, 2, { marker: 'boss' }) },
      {
        label: 'framingMarker boss overwrites visible vault',
        second: makeCell(2, 2, { marker: 'none', framingMarker: 'boss' }),
      },
      { label: 'throwing getter overwrites visible vault', second: throwingFogAt22 },
    ];
    for (const c of overwriteCases) {
      const r = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        r.ctx,
        [makeCell(2, 2, { marker: 'vault', hasLantern: true }), c.second],
        0,
        0,
        ts,
        theme5,
        0.5,
        2,
        2,
        640,
        480,
      );
      expect(r.ops, `${c.label}: 0 ops`).toHaveLength(0);
      expect(r.counts.save, `${c.label}: 0 save`).toBe(0);
      expect(r.counts.clip, `${c.label}: 0 clip`).toBe(0);
    }

    // Reverse order: [hidden, visible] -> last-wins emits cleanly!
    const lastVisibleRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      lastVisibleRec.ctx,
      [makeCell(2, 2, { fog: 'hidden' }), makeCell(2, 2, { hasLantern: true })],
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      640,
      480,
    );
    expect(lastVisibleRec.counts.fill).toBe(1);
    expect(lastVisibleRec.counts.stroke).toBe(1);

    // Single-read TOCTOU consistency: fog flips to 'hidden' on 2nd read -> still snaps & clips consistently
    let toctouReads = 0;
    const toctouCell = {
      x: 2,
      y: 2,
      walkable: true,
      hasLantern: true,
      marker: 'none' as RoomMarker,
      get fog(): FogState {
        toctouReads += 1;
        return toctouReads === 1 ? 'visible' : 'hidden';
      },
    } as DungeonRenderCell;
    const toctouRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(toctouRec.ctx, [toctouCell], 0, 0, ts, theme5, 0.5, undefined, undefined, 640, 480);
    expect(toctouReads, 'every cell property read strictly once').toBe(1);
    expect(toctouRec.counts.fill).toBe(1);
    expect(toctouRec.counts.stroke).toBe(1);

    // 3b. Unconditional last-wins dedup on activeLanternCells (wall sconces),
    //     positive sconce projection baseline, boss-sconce exclusion, and full S > E > W > N priority
    let nonAmbientCoord: [number, number] | null = null;
    for (let y = 2; y <= 14 && nonAmbientCoord === null; y += 1) {
      for (let x = 2; x <= 14 && nonAmbientCoord === null; x += 1) {
        if (!refIsBellNodalAmbientAnchor(x, y)) {
          nonAmbientCoord = [x, y];
        }
      }
    }
    expect(nonAmbientCoord).not.toBeNull();
    const [nax, nay] = nonAmbientCoord as [number, number];
    const quietFloor = makeCell(nax, nay);
    const sconceWallX = nax;
    const sconceWallY = nay - 1;
    const visibleWallSconce = makeCell(sconceWallX, sconceWallY, {
      walkable: false,
      fog: 'visible',
      hasLantern: true,
    });

    // Positive baseline: without sconce, non-ambient quietFloor emits 0 ops;
    // with [visibleWallSconce] alone (or reverse-order [hidden, visible]), it emits Tier-0 focal 1 fill + 1 stroke!
    const noSconceRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(noSconceRec.ctx, [quietFloor], 0, 0, ts, theme5, 0.5, undefined, undefined, 1280, 720);
    expect(noSconceRec.ops, 'non-ambient quietFloor without sconce emits 0 ops').toHaveLength(0);

    const directFocalRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      directFocalRec.ctx,
      [makeCell(nax, nay, { hasLantern: true })],
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      1280,
      720,
    );
    const expectedFocalFillAlpha = directFocalRec.ops.find((o) => o.op === 'fill')?.alpha ?? 0;
    const expectedFocalStrokeAlpha = directFocalRec.ops.find((o) => o.op === 'stroke')?.alpha ?? 0;
    expect(expectedFocalFillAlpha).toBeGreaterThan(0);
    expect(expectedFocalStrokeAlpha).toBeGreaterThan(0);

    const positiveSconceRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      positiveSconceRec.ctx,
      [quietFloor],
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      1280,
      720,
      [visibleWallSconce],
    );
    expect(positiveSconceRec.counts.fill, 'single visible wall sconce projects 1 Pass A fill onto quietFloor').toBe(1);
    expect(positiveSconceRec.counts.stroke, 'single visible wall sconce projects 1 Pass B stroke onto quietFloor').toBe(1);
    expect(opTileKey(positiveSconceRec.ops.find((o) => o.op === 'fill') as RecordedOp, 0, 0, ts)).toBe(`${nax},${nay}`);
    expect(positiveSconceRec.ops.find((o) => o.op === 'fill')?.alpha).toBeCloseTo(expectedFocalFillAlpha, 6);
    expect(positiveSconceRec.ops.find((o) => o.op === 'stroke')?.alpha).toBeCloseTo(expectedFocalStrokeAlpha, 6);

    const reverseOrderSconceRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      reverseOrderSconceRec.ctx,
      [quietFloor],
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      1280,
      720,
      [
        makeCell(sconceWallX, sconceWallY, { walkable: false, fog: 'hidden', hasLantern: true }),
        visibleWallSconce,
      ],
    );
    expect(reverseOrderSconceRec.counts.fill, '[hidden sconce, visible sconce] revives Tier-0 focal fill').toBe(1);
    expect(reverseOrderSconceRec.counts.stroke, '[hidden sconce, visible sconce] revives Tier-0 focal stroke').toBe(1);
    expect(reverseOrderSconceRec.ops.find((o) => o.op === 'fill')?.alpha).toBeCloseTo(expectedFocalFillAlpha, 6);

    // Boss-marked wall sconces (marker='boss' OR framingMarker='boss') MUST NEVER project onto quietFloor
    for (const bossSconceCase of [
      { label: 'wall sconce marker=boss', sconce: makeCell(sconceWallX, sconceWallY, { walkable: false, fog: 'visible', hasLantern: true, marker: 'boss' }) },
      { label: 'wall sconce framingMarker=boss', sconce: makeCell(sconceWallX, sconceWallY, { walkable: false, fog: 'visible', hasLantern: true, framingMarker: 'boss' }) },
    ] as const) {
      const bossSconceRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        bossSconceRec.ctx,
        [quietFloor],
        0,
        0,
        ts,
        theme5,
        0.5,
        undefined,
        undefined,
        1280,
        720,
        [bossSconceCase.sconce],
      );
      expect(bossSconceRec.ops, `${bossSconceCase.label}: 0 ops`).toHaveLength(0);
    }

    // Hostile/last-wins tombstone overwrites suppress visibleWallSconce completely (0 ops)
    const sconceOverwriteCases: readonly { readonly label: string; readonly second: DungeonRenderCell }[] = [
      {
        label: '[visible sconce, hidden sconce]',
        second: makeCell(sconceWallX, sconceWallY, { walkable: false, fog: 'hidden', hasLantern: true }),
      },
      {
        label: '[visible sconce, explored sconce]',
        second: makeCell(sconceWallX, sconceWallY, { walkable: false, fog: 'explored', hasLantern: true }),
      },
      {
        label: '[visible sconce, walkable non-wall]',
        second: makeCell(sconceWallX, sconceWallY, { walkable: true, fog: 'visible', hasLantern: true }),
      },
      {
        label: '[visible sconce, lanternless wall]',
        second: makeCell(sconceWallX, sconceWallY, { walkable: false, fog: 'visible', hasLantern: false }),
      },
      {
        label: '[visible sconce, throwing fog sconce]',
        second: {
          x: sconceWallX,
          y: sconceWallY,
          walkable: false,
          hasLantern: true,
          get fog(): FogState {
            throw new Error('hostile sconce fog');
          },
        } as unknown as DungeonRenderCell,
      },
    ];

    for (const c of sconceOverwriteCases) {
      const r = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        r.ctx,
        [quietFloor],
        0,
        0,
        ts,
        theme5,
        0.5,
        undefined,
        undefined,
        1280,
        720,
        [visibleWallSconce, c.second],
      );
      expect(r.ops, `${c.label}: 0 ops`).toHaveLength(0);
    }

    // Strict S > E > W > N projection priority + boss target exclusion verified via exact Tier-0 focal alpha delta
    const sx = sconceWallX;
    const sy = sconceWallY;
    const priorityScenarios: readonly {
      readonly label: string;
      readonly cells: readonly DungeonRenderCell[];
      readonly expectedTargetKey: string;
      readonly excludedBossKeys: readonly string[];
    }[] = [
      {
        label: 'S beats E/W/N when all 4 cardinal neighbors are valid',
        cells: [
          makeCell(sx, sy + 1, { marker: 'none' }), // South
          makeCell(sx + 1, sy, { marker: 'none' }), // East
          makeCell(sx - 1, sy, { marker: 'none' }), // West
          makeCell(sx, sy - 1, { marker: 'none' }), // North
        ],
        expectedTargetKey: `${sx},${sy + 1}`,
        excludedBossKeys: [],
      },
      {
        label: 'E beats W/N when South is boss',
        cells: [
          makeCell(sx, sy + 1, { marker: 'boss' }), // South is boss -> skipped!
          makeCell(sx + 1, sy, { marker: 'none' }), // East -> chosen!
          makeCell(sx - 1, sy, { marker: 'none' }), // West
          makeCell(sx, sy - 1, { marker: 'none' }), // North
        ],
        expectedTargetKey: `${sx + 1},${sy}`,
        excludedBossKeys: [`${sx},${sy + 1}`],
      },
      {
        label: 'W beats N when South & East are boss/absent',
        cells: [
          makeCell(sx, sy + 1, { marker: 'boss' }), // South is boss -> skipped!
          makeCell(sx + 1, sy, { marker: 'none', framingMarker: 'boss' }), // East framingMarker=boss -> skipped!
          makeCell(sx - 1, sy, { marker: 'none' }), // West -> chosen!
          makeCell(sx, sy - 1, { marker: 'none' }), // North
        ],
        expectedTargetKey: `${sx - 1},${sy}`,
        excludedBossKeys: [`${sx},${sy + 1}`, `${sx + 1},${sy}`],
      },
      {
        label: 'N is chosen when only North is non-boss',
        cells: [
          makeCell(sx, sy + 1, { marker: 'boss' }),
          makeCell(sx - 1, sy, { marker: 'boss' }),
          makeCell(sx, sy - 1, { marker: 'none' }), // North -> chosen!
        ],
        expectedTargetKey: `${sx},${sy - 1}`,
        excludedBossKeys: [`${sx},${sy + 1}`, `${sx - 1},${sy}`],
      },
    ];

    for (const sc of priorityScenarios) {
      const baseRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(baseRec.ctx, sc.cells, 0, 0, ts, theme5, 0.5, undefined, undefined, 1280, 720);
      const withRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        withRec.ctx,
        sc.cells,
        0,
        0,
        ts,
        theme5,
        0.5,
        undefined,
        undefined,
        1280,
        720,
        [visibleWallSconce],
      );
      const baseStrokeAlphaByKey = new Map<string, number>();
      for (const o of baseRec.ops) {
        if (o.op === 'stroke') baseStrokeAlphaByKey.set(opTileKey(o, 0, 0, ts), o.alpha);
      }
      const withStrokeAlphaByKey = new Map<string, number>();
      for (const o of withRec.ops) {
        if (o.op === 'stroke') withStrokeAlphaByKey.set(opTileKey(o, 0, 0, ts), o.alpha);
      }
      for (const bk of sc.excludedBossKeys) {
        expect(withStrokeAlphaByKey.has(bk), `${sc.label}: boss ${bk} excluded`).toBe(false);
      }
      const [txStr, tyStr] = sc.expectedTargetKey.split(',');
      const targetFocalRef = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        targetFocalRef.ctx,
        [makeCell(Number(txStr), Number(tyStr), { hasLantern: true })],
        0,
        0,
        ts,
        theme5,
        0.5,
        undefined,
        undefined,
        1280,
        720,
      );
      const expectedTargetStroke = targetFocalRef.ops.find((o) => o.op === 'stroke')?.alpha ?? 0;
      const actualTargetStroke = withStrokeAlphaByKey.get(sc.expectedTargetKey) ?? 0;
      expect(actualTargetStroke, `${sc.label}: target ${sc.expectedTargetKey} gets Tier-0 focal stroke alpha`).toBeCloseTo(
        expectedTargetStroke,
        6,
      );
      // Every non-target cell must keep its exact no-sconce baseline alpha (0 if non-ambient, Tier-2 ambient if ambient)
      for (const cell of sc.cells) {
        const key = `${cell.x},${cell.y}`;
        if (key === sc.expectedTargetKey) continue;
        expect(withStrokeAlphaByKey.get(key) ?? 0, `${sc.label}: non-target ${key} unchanged`).toBeCloseTo(
          baseStrokeAlphaByKey.get(key) ?? 0,
          6,
        );
      }
    }

    // 3c. framingMarker promotion (vault/sanctuary/relic) vs baked static seal Pass A skip vs boss & prototype-key hardening
    const promoCells: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { marker: 'none', framingMarker: 'vault' }), // scrubbed -> Pass A + full Pass B
      makeCell(2, 1, { marker: 'none', framingMarker: 'sanctuary' }), // scrubbed -> Pass A + full Pass B
      makeCell(3, 1, { marker: 'none', framingMarker: 'relic' }), // scrubbed -> Pass A + full Pass B
      makeCell(4, 1, { marker: 'vault' }), // baked static seal -> Pass B bezel ONLY (0 Pass A)
      makeCell(5, 1, { marker: 'entrance' }), // baked static seal -> Pass B bezel ONLY (0 Pass A)
      makeCell(6, 1, { marker: 'boss', hasLantern: true }), // boss -> strictly excluded
      makeCell(7, 1, { marker: 'none', framingMarker: 'boss', hasLantern: true }), // framingMarker boss -> strictly excluded
      makeCell(8, 1, { marker: 'exit' }), // player standing on exit -> Pass A + full Pass B (not baked static)
      makeCell(9, 1, { marker: 'boss', framingMarker: 'vault', hasLantern: true }), // boss + framingMarker vault -> boss wins, strictly excluded!
      makeCell(10, 1, { marker: 'toString' as unknown as RoomMarker, framingMarker: 'vault' }), // prototype key + framingMarker vault -> promoted to vault!
    ];
    const promoRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      promoRec.ctx,
      promoCells,
      0,
      0,
      ts,
      theme5,
      0.5,
      8,
      1,
      1280,
      720,
    );
    const promoFillKeys = new Set(
      promoRec.ops.filter((o) => o.op === 'fill').map((o) => opTileKey(o, 0, 0, ts)),
    );
    const promoStrokeByKey = new Map<string, RecordedOp>();
    for (const o of promoRec.ops) {
      if (o.op === 'stroke') {
        promoStrokeByKey.set(opTileKey(o, 0, 0, ts), o);
      }
    }
    expect(promoFillKeys).toEqual(new Set(['1,1', '2,1', '3,1', '8,1', '10,1']));
    expect(new Set(promoStrokeByKey.keys())).toEqual(new Set(['1,1', '2,1', '3,1', '4,1', '5,1', '8,1', '10,1']));
    expect(promoStrokeByKey.has('9,1'), 'marker=boss overrides framingMarker=vault').toBe(false);
    // Prototype-key marker ('constructor' / 'toString') without valid framingMarker on non-ambient tile MUST NOT promote to focal
    for (const protoKey of ['toString', 'constructor'] as const) {
      const protoRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        protoRec.ctx,
        [makeCell(nax, nay, { marker: protoKey as unknown as RoomMarker })],
        0,
        0,
        ts,
        theme5,
        0.5,
        undefined,
        undefined,
        1280,
        720,
      );
      expect(protoRec.ops, `prototype marker "${protoKey}" on non-ambient tile emits 0 ops`).toHaveLength(0);
    }
    // Baked static seals (4,1) and (5,1) draw strictly 1 outer octagonal bezel subpath; scrubbed/exit draw 10 subpaths!
    expect(promoStrokeByKey.get('4,1')?.subPaths).toHaveLength(1);
    expect(promoStrokeByKey.get('5,1')?.subPaths).toHaveLength(1);
    expect(promoStrokeByKey.get('1,1')?.subPaths).toHaveLength(10);
    expect(promoStrokeByKey.get('8,1')?.subPaths).toHaveLength(10);
    expect(promoStrokeByKey.get('10,1')?.subPaths).toHaveLength(10);

    // 3d. Room + corridor ambient coverage via resolveBellVertexTier major parity (~69.75%)
    const majorCoords: [number, number][] = [];
    const nonMajorCoords: [number, number][] = [];
    for (let y = 1; y <= 20; y += 1) {
      for (let x = 1; x <= 20; x += 1) {
        if (refIsBellNodalAmbientAnchor(x, y)) {
          majorCoords.push([x, y]);
        } else {
          nonMajorCoords.push([x, y]);
        }
      }
    }
    const coverageRatio = majorCoords.length / (majorCoords.length + nonMajorCoords.length);
    expect(coverageRatio, 'resolveBellVertexTier major-parity coverage ~69.75%').toBeGreaterThan(0.6);
    expect(coverageRatio).toBeLessThan(0.8);

    const m0 = majorCoords[0] as [number, number];
    const m1 = majorCoords[1] as [number, number];
    const nm0 = nonMajorCoords[0] as [number, number];
    const ambMixRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      ambMixRec.ctx,
      [
        makeCell(m0[0], m0[1], { isCorridor: false }), // room major -> INCLUDED
        makeCell(m1[0], m1[1], { isCorridor: true }), // corridor major -> INCLUDED!
        makeCell(nm0[0], nm0[1], { isCorridor: false }), // non-major -> excluded
      ],
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      1600,
      1200,
    );
    expect(new Set(ambMixRec.ops.filter((o) => o.op === 'fill').map((o) => opTileKey(o, 0, 0, ts)))).toEqual(
      new Set([`${m0[0]},${m0[1]}`, `${m1[0]},${m1[1]}`]),
    );

    // 3e. Budget cap = 28, >= 18 ambient reservation, and overflow backfill
    const focalCoords: [number, number][] = [];
    for (let i = 0; i < 24; i += 1) {
      focalCoords.push([1 + i, 22]); // y=22 separated from majorCoords (y<=20)
    }
    const reserveCells: DungeonRenderCell[] = [
      // 12 off-screen focal tiles ahead of on-screen tiles -> MUST be pre-cap culled!
      ...Array.from({ length: 12 }, (_, i) => makeCell(-3 - i, 2, { hasLantern: true })),
      ...focalCoords.slice(0, 14).map(([x, y]) => makeCell(x, y, { hasLantern: true })),
      ...majorCoords.slice(0, 22).map(([x, y], idx) => makeCell(x, y, { isCorridor: idx % 3 === 0 })),
    ];
    const resRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      resRec.ctx,
      reserveCells,
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      2000,
      1500,
    );
    const resFills = resRec.ops.filter((o) => o.op === 'fill');
    expect(resFills, 'strictly capped at MAX_BELL_NODAL_EMITTERS = 28').toHaveLength(28);
    const resKeys = new Set(resFills.map((o) => opTileKey(o, 0, 0, ts)));
    const focalHit = focalCoords.slice(0, 14).filter(([x, y]) => resKeys.has(`${x},${y}`)).length;
    const ambientHit = majorCoords.slice(0, 22).filter(([x, y]) => resKeys.has(`${x},${y}`)).length;
    expect(focalHit, 'pre-ambient cap holds at 10 when >= 18 ambient anchors exist').toBe(10);
    expect(ambientHit, '>= 18 slots strictly reserved for room & corridor ambient anchors').toBe(18);

    // Overflow backfill: 24 focal + only 6 ambient -> 22 focal + 6 ambient = 28!
    const bfCells: DungeonRenderCell[] = [
      ...focalCoords.map(([x, y]) => makeCell(x, y, { hasLantern: true })),
      ...majorCoords.slice(0, 6).map(([x, y]) => makeCell(x, y)),
    ];
    const bfRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      bfRec.ctx,
      bfCells,
      0,
      0,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      2000,
      1500,
    );
    const bfFills = bfRec.ops.filter((o) => o.op === 'fill');
    expect(bfFills, 'overflow backfill reaches full 28 budget').toHaveLength(28);
    const bfKeys = new Set(bfFills.map((o) => opTileKey(o, 0, 0, ts)));
    expect(focalCoords.filter(([x, y]) => bfKeys.has(`${x},${y}`)).length).toBe(22);
    expect(majorCoords.slice(0, 6).filter(([x, y]) => bfKeys.has(`${x},${y}`)).length).toBe(6);

    // 3f. Strict FoW horizontal run-merged clip rects (never bridges walls/explored/hidden)
    const clipCells: readonly DungeonRenderCell[] = [
      makeCell(1, 2, { hasLantern: true }),
      makeCell(2, 2, { hasLantern: true }), // contiguous -> merges with (1,2) into 2*ts!
      makeCell(3, 2, { walkable: false, fog: 'visible' }), // wall gap
      makeCell(4, 2, { hasLantern: true }),
      makeCell(5, 2, { walkable: true, fog: 'explored', hasLantern: true }), // explored excluded
      makeCell(6, 2, { walkable: true, fog: 'hidden', hasLantern: true }), // hidden excluded
    ];
    const clipRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      clipRec.ctx,
      clipCells,
      10,
      20,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      800,
      600,
    );
    expect(clipRec.counts.clip).toBe(1);
    const clipRects = clipRec.clips[0]?.rects ?? [];
    expect(clipRects).toEqual([
      { x: 10 + 1 * ts, y: 20 + 2 * ts, w: 2 * ts, h: ts },
      { x: 10 + 4 * ts, y: 20 + 2 * ts, w: 1 * ts, h: ts },
    ]);
    expect(expandRectsToTileKeys(clipRects, 10, 20, ts)).toEqual(new Set(['1,2', '2,2', '4,2']));

    // Fractional cells preserve exact screen placement & aligned clip rects without rounding shift ([WORLD-AUD-36.1])
    const fracRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      fracRec.ctx,
      [makeCell(1.04, 2.02, { hasLantern: true }), makeCell(4, 2, { hasLantern: true })],
      10,
      20,
      ts,
      theme5,
      0.5,
      undefined,
      undefined,
      800,
      600,
    );
    expect(fracRec.counts.clip).toBe(1);
    const fracRects = fracRec.clips[0]?.rects ?? [];
    expect(fracRects).toHaveLength(2);
    expect(fracRects.some((r) => Math.abs(r.x - (10 + 1.04 * ts)) < 0.01 && Math.abs(r.y - (20 + 2.02 * ts)) < 0.01)).toBe(true);
    expect(fracRects.some((r) => Math.abs(r.x - (10 + 4 * ts)) < 0.01 && Math.abs(r.y - (20 + 2 * ts)) < 0.01)).toBe(true);
  });

  it('4. guarantees exact geometry clearance & LOD across ts = 12, 16, 24, 32, 48, 64 (outer octagon inner > 0.401*ts pedestal, NE sconce clearance, strict tile bounds, <24px LOD gating)', () => {
    const theme5 = FLOOR_THEMES[5];
    const gx = 3;
    const gy = 2;
    const originX = 17;
    const originY = 29;
    const unmarkedLantern = makeCell(gx, gy, { hasLantern: true });
    const bakedVault = makeCell(gx, gy, { marker: 'vault' });

    for (const ts of [12, 16, 24, 32, 48, 64] as const) {
      const tx = originX + gx * ts;
      const ty = originY + gy * ts;
      const cx = tx + ts * 0.5;
      const cy = ty + ts * 0.5;

      // 4a. Unmarked / scrubbed tile: Pass A + Pass B (with LOD gating < 24px)
      const rec = createRecorder({ initialLineDash: [5, 3] });
      drawBellGalleryNodalResonanceOverlay(
        rec.ctx,
        [unmarkedLantern],
        originX,
        originY,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        1280,
        720,
      );
      expect(rec.getSaveDepth(), `ts=${ts}: saveDepth`).toBe(0);
      expect(rec.counts.arc, `ts=${ts}: 0 arcs`).toBe(0);
      expect(rec.nonFiniteCalls, `ts=${ts}: finite`).toEqual([]);

      const passA = rec.ops.find((o) => o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL);
      const passB = rec.ops.find((o) => o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE);
      expect(passA, `ts=${ts}: Pass A emitted`).toBeDefined();
      expect(passB, `ts=${ts}: Pass B emitted`).toBeDefined();
      if (passA === undefined || passB === undefined) continue;

      // Pass A: closed 8-vertex chamfered octagon (halfExtentA = 0.38*ts, chamferA = 0.32*halfExtentA)
      expect(passA.subPaths).toHaveLength(1);
      expect(passA.subPaths[0]?.closed).toBe(true);
      expect(passA.subPaths[0]?.points).toHaveLength(8);
      const halfA = 0.38 * ts;
      expect(passA.bounds?.minX ?? 0).toBeCloseTo(cx - halfA, 5);
      expect(passA.bounds?.maxX ?? 0).toBeCloseTo(cx + halfA, 5);
      expect(passA.bounds?.minY ?? 0).toBeCloseTo(cy - halfA, 5);
      expect(passA.bounds?.maxY ?? 0).toBeCloseTo(cy + halfA, 5);

      // Pass B: line attributes & outer octagonal bezel
      const expectedLw = Math.max(0.7, (1.35 * ts) / TILE_METRICS.size);
      const halfLw = expectedLw * 0.5;
      expect(passB.lineWidth, `ts=${ts}: lineWidth`).toBeCloseTo(expectedLw, 5);
      expect(passB.lineCap).toBe('butt');
      expect(passB.lineJoin).toBe('miter');
      expect(passB.lineDash).toEqual([]);

      const halfB = 0.43 * ts;
      const innerFlatR = halfB - halfLw;
      const innerDiagR = (1.7 * halfB) / Math.SQRT2 - halfLw;
      // Pass A vs Pass B strictly disjoint
      expect(innerFlatR - halfA, `ts=${ts}: Pass A-B flat gap > 0`).toBeGreaterThan(0.2);
      const diagPerpA = (1.68 * halfA) / Math.SQRT2;
      expect(innerDiagR - diagPerpA, `ts=${ts}: Pass A-B diagonal gap > 0`).toBeGreaterThan(0.2);

      // Pedestal clearance at all pedestal tile sizes (ts >= 24): inner radius >= 0.415*ts > 0.401*ts
      if (ts >= 24) {
        expect(innerFlatR / ts, `ts=${ts}: outer bezel inner flat >= 0.415*ts`).toBeGreaterThanOrEqual(0.415);
        expect(innerFlatR, `ts=${ts}: outer bezel inner > 0.401*ts pedestal outer radius`).toBeGreaterThan(
          0.401 * ts,
        );
        expect(innerDiagR, `ts=${ts}: outer bezel inner diag > 0.401*ts`).toBeGreaterThan(0.401 * ts);
      }

      // NE floor sconce clearance:
      // - Unmarked NE sconce center at (cx + 0.34*ts, cy - 0.33*ts) clears Pass A NE chamfer
      const unmarkedSconceDiag = ((0.34 + 0.33) / Math.SQRT2) * ts;
      expect(unmarkedSconceDiag, `ts=${ts}: unmarked NE sconce clears Pass A chamfer`).toBeGreaterThan(
        diagPerpA,
      );
      // - Marked NE sconce center at (cx + 0.405*ts, cy - 0.405*ts) clears Pass B NE chamfer outer stroke edge
      const markedSconceDiag = 0.405 * Math.SQRT2 * ts;
      const outerDiagB = (1.7 * halfB) / Math.SQRT2 + halfLw;
      expect(markedSconceDiag, `ts=${ts}: marked NE sconce clears Pass B NE chamfer`).toBeGreaterThan(
        outerDiagB,
      );

      // LOD gating: < 24px emits ONLY 1 outer octagon subpath; >= 24px emits 10 subpaths
      // (1 outer octagon + 4 outer cardinal notches + 1 inner chime-lozenge + 4 inner cardinal ticks)
      if (ts < 24) {
        expect(passB.subPaths, `ts=${ts}: <24px gates notches/lozenge/ticks`).toHaveLength(1);
      } else {
        expect(passB.subPaths, `ts=${ts}: >=24px emits 10 batched subpaths`).toHaveLength(10);
        // Subpath 0: outer octagon (8 vertices, closed)
        expect(passB.subPaths[0]?.closed).toBe(true);
        expect(passB.subPaths[0]?.points).toHaveLength(8);
        // Subpaths 1..4: 4 outer cardinal bridge notches (0.43..0.455 * ts)
        for (let k = 1; k <= 4; k += 1) {
          const sp = passB.subPaths[k];
          expect(sp?.closed).toBe(false);
          expect(sp?.points).toHaveLength(2);
          const p0 = sp?.points[0] as Point2D;
          const p1 = sp?.points[1] as Point2D;
          expect(Math.hypot(p0.x - cx, p0.y - cy)).toBeCloseTo(0.43 * ts, 5);
          expect(Math.hypot(p1.x - cx, p1.y - cy)).toBeCloseTo(0.455 * ts, 5);
          // Strictly cardinal (either dx === 0 or dy === 0) -> far from NE sconce corner
          expect(Math.abs(p1.x - cx) < 1e-6 || Math.abs(p1.y - cy) < 1e-6).toBe(true);
        }
        // Subpath 5: inner 4-vertex chime-lozenge diamond (0.21 * ts, closed)
        const lozenge = passB.subPaths[5];
        expect(lozenge?.closed).toBe(true);
        expect(lozenge?.points).toHaveLength(4);
        for (const pt of lozenge?.points ?? []) {
          expect(Math.hypot(pt.x - cx, pt.y - cy)).toBeCloseTo(0.21 * ts, 5);
        }
        // Subpaths 6..9: 4 inner cardinal tuning ticks (0.27..0.35 * ts)
        for (let k = 6; k <= 9; k += 1) {
          const sp = passB.subPaths[k];
          expect(sp?.closed).toBe(false);
          expect(sp?.points).toHaveLength(2);
          const p0 = sp?.points[0] as Point2D;
          const p1 = sp?.points[1] as Point2D;
          expect(Math.hypot(p0.x - cx, p0.y - cy)).toBeCloseTo(0.27 * ts, 5);
          expect(Math.hypot(p1.x - cx, p1.y - cy)).toBeCloseTo(0.35 * ts, 5);
        }
      }

      // Strict tile-interior bounds [tx, tx+ts] x [ty, ty+ts] with margin
      const bnd = passB.bounds;
      expect(bnd).not.toBeNull();
      if (bnd !== null) {
        expect(bnd.minX - halfLw, `ts=${ts}: minX inside tile`).toBeGreaterThanOrEqual(tx + 0.45);
        expect(bnd.maxX + halfLw, `ts=${ts}: maxX inside tile`).toBeLessThanOrEqual(tx + ts - 0.45);
        expect(bnd.minY - halfLw, `ts=${ts}: minY inside tile`).toBeGreaterThanOrEqual(ty + 0.45);
        expect(bnd.maxY + halfLw, `ts=${ts}: maxY inside tile`).toBeLessThanOrEqual(ty + ts - 0.45);
      }

      // 4b. Baked static seal tile: ALWAYS skips Pass A & emits strictly 1 outer octagonal bezel subpath
      const bakedRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        bakedRec.ctx,
        [bakedVault],
        originX,
        originY,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        1280,
        720,
      );
      expect(bakedRec.counts.fill, `ts=${ts}: baked static seal skips Pass A`).toBe(0);
      expect(bakedRec.counts.stroke).toBe(1);
      expect(bakedRec.ops[0]?.subPaths, `ts=${ts}: baked static seal emits outer bezel only`).toHaveLength(1);
    }
  });

  it('5. passes full 5F photometry & Machado 2009 CVD gate across all 9 5F substrates, 19 FGs x N/P/D/T, Pass 2c 0.15/0.11 stacks, Pass 3 0.209 anti-inversion, and dE76 >= 10', () => {
    expect(BELL_NODAL_AMETHYST_POOL).toBe('#29004D');
    expect(BELL_NODAL_CHIME_FILIGREE).toBe('#330060');

    const p5 = FLOOR_THEMES[5].palette;
    const poolRgb = hexToRgb(BELL_NODAL_AMETHYST_POOL);
    const filigreeRgb = hexToRgb(BELL_NODAL_CHIME_FILIGREE);
    const floorBaseRgb = hexToRgb(p5.floorBase);
    const floorWashRgb = hexToRgb(p5.floorWash);
    const crackInkRgb = hexToRgb(p5.crackInk);
    const wallCapRgb = hexToRgb(p5.wallCap);
    const wallTrimStrongRgb = hexToRgb(p5.wallTrimStrong);
    const accentBrightRgb = hexToRgb(p5.accentBright);
    const amberRgb = hexToRgb(p5.lanternCorePrimary);

    // Pure green-zero subtractive amethyst chemistry
    expect(poolRgb.g).toBe(0);
    expect(filigreeRgb.g).toBe(0);
    expect(rgbLuminance(poolRgb)).toBeLessThan(rgbLuminance(floorWashRgb));
    expect(rgbLuminance(filigreeRgb)).toBeLessThanOrEqual(0.022);

    // All 9 5F floor & special-room inlay substrates
    const substrates: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['corridorRecess', blendRgb(crackInkRgb, floorBaseRgb, 0.54)],
      ['vaultPrimaryOverWash', blendRgb(hexToRgb(PALETTE.amberPrimary), floorWashRgb, 0.09)],
      ['altarPrimaryOverWash', blendRgb(hexToRgb(PALETTE.weaknessViolet), floorWashRgb, 0.09)],
      ['sanctuaryPrimaryOverWash', blendRgb(hexToRgb(PALETTE.jadeBright), floorWashRgb, 0.08)],
      ['relicPrimaryOverWash', blendRgb(wallTrimStrongRgb, floorWashRgb, 0.11)],
      ['elitePrimaryOverWash', blendRgb(hexToRgb(PALETTE.foeOchre), floorWashRgb, 0.1)],
      ['bossPrimaryOverWash', blendRgb(hexToRgb(PALETTE.dangerCoral), floorWashRgb, 0.1)],
    ];
    expect(substrates).toHaveLength(9);

    // All 19 foreground HUD / creature / semantic / element / clan tokens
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

    // 5a. Solo Pass 2a-bell peak alphas over all 9 5F substrates: maxL <= 0.022 & minCR >= 4.5:1 (19 FGs x N/P/D/T)
    let maxSoloL = 0;
    let minSoloCr = Number.POSITIVE_INFINITY;
    for (const [sName, sRgb] of substrates) {
      for (const [pLabel, pRgb, alpha] of [
        ['PassA#29004D@0.76', poolRgb, 0.76],
        ['PassB#330060@0.84', filigreeRgb, 0.84],
      ] as const) {
        const comp = blendRgb(pRgb, sRgb, alpha);
        const lum = rgbLuminance(comp);
        if (lum > maxSoloL) maxSoloL = lum;
        expect(lum, `${sName}+${pLabel} L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);

        for (const [fgName, fgHex] of fgTokens) {
          const fgRgb = hexToRgb(fgHex);
          const normalCr = lumContrast(rgbLuminance(fgRgb), lum);
          if (normalCr < minSoloCr) minSoloCr = normalCr;
          expect(normalCr, `${fgName} vs ${sName}+${pLabel} [Normal] >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
          for (const [cvdName, mat] of CVD_MATRICES) {
            const cvdCr = lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(comp, mat));
            if (cvdCr < minSoloCr) minSoloCr = cvdCr;
            expect(cvdCr, `${fgName} vs ${sName}+${pLabel} [${cvdName}] >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
    expect(maxSoloL).toBeLessThanOrEqual(0.016);
    expect(minSoloCr).toBeGreaterThanOrEqual(4.7);

    // 5b. Stacked with Pass 2c resonance arcs (accentBright @ 0.15 focal & @ 0.11 player)
    const baselinePass2c15L = rgbLuminance(blendRgb(accentBrightRgb, floorWashRgb, 0.15));
    const stackPassA2c15L = rgbLuminance(
      blendRgb(accentBrightRgb, blendRgb(poolRgb, floorWashRgb, 0.76), 0.15),
    );
    const stackPassB2c15L = rgbLuminance(
      blendRgb(accentBrightRgb, blendRgb(filigreeRgb, floorWashRgb, 0.84), 0.15),
    );
    expect(stackPassA2c15L).toBeLessThanOrEqual(baselinePass2c15L);
    expect(stackPassB2c15L).toBeLessThanOrEqual(baselinePass2c15L);
    expect(stackPassB2c15L).toBeLessThanOrEqual(0.0312);

    // Pass 2c @ 0.11 over Pass A @ 0.76 clears L <= 0.022 and minCR >= 4.55:1 across all 19 FGs x N/P/D/T
    const stackPassA2c11 = blendRgb(accentBrightRgb, blendRgb(poolRgb, floorWashRgb, 0.76), 0.11);
    expect(rgbLuminance(stackPassA2c11)).toBeLessThanOrEqual(0.022);
    let minPassA2c11Cr = Number.POSITIVE_INFINITY;
    for (const [, fgHex] of fgTokens) {
      const fgRgb = hexToRgb(fgHex);
      minPassA2c11Cr = Math.min(minPassA2c11Cr, lumContrast(rgbLuminance(fgRgb), rgbLuminance(stackPassA2c11)));
      for (const [, mat] of CVD_MATRICES) {
        minPassA2c11Cr = Math.min(
          minPassA2c11Cr,
          lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(stackPassA2c11, mat)),
        );
      }
    }
    expect(minPassA2c11Cr, 'Pass A + Pass 2c@0.11 clears >= 4.55:1 across all 19 FGs x N/P/D/T').toBeGreaterThanOrEqual(
      4.55,
    );

    // Pass 2c @ 0.11 over Pass B @ 0.84 stays <= 0.032 and clears Normal WCAG AA >= 4.5:1
    const stackPassB2c11 = blendRgb(accentBrightRgb, blendRgb(filigreeRgb, floorWashRgb, 0.84), 0.11);
    expect(rgbLuminance(stackPassB2c11)).toBeLessThanOrEqual(0.032);
    for (const [fgName, fgHex] of fgTokens) {
      expect(
        lumContrast(rgbLuminance(hexToRgb(fgHex)), rgbLuminance(stackPassB2c11)),
        `${fgName} vs PassB+2c@0.11 [Normal] >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 5c. Pass 3 additive peak 0.209 anti-inversion: strictly < L(5F litWallCap) = 0.06160
    const litWallCapLum = rgbLuminance(addLightRgb(wallCapRgb, amberRgb, 0.209 * 0.34));
    expect(litWallCapLum).toBeCloseTo(0.0616, 4);
    for (const [pLabel, pRgb, alpha] of [
      ['PassA@0.76', poolRgb, 0.76],
      ['PassB@0.84', filigreeRgb, 0.84],
    ] as const) {
      const litFloorLum = rgbLuminance(addLightRgb(blendRgb(pRgb, floorWashRgb, alpha), amberRgb, 0.209));
      expect(
        litFloorLum,
        `Pass3@0.209 over floorWash+${pLabel} L=${litFloorLum.toFixed(5)} < L(litWallCap)=${litWallCapLum.toFixed(5)}`,
      ).toBeLessThan(litWallCapLum);
    }

    // 5d. CIE76 dE76 >= 10 perceptual legibility over 5F floorBase & floorWash
    expect(deltaE76(blendRgb(poolRgb, floorBaseRgb, 0.76), floorBaseRgb)).toBeGreaterThanOrEqual(10);
    expect(deltaE76(blendRgb(poolRgb, floorWashRgb, 0.62), floorWashRgb)).toBeGreaterThanOrEqual(10);
    expect(deltaE76(blendRgb(filigreeRgb, floorBaseRgb, 0.84), floorBaseRgb)).toBeGreaterThanOrEqual(10);
    expect(deltaE76(blendRgb(filigreeRgb, floorWashRgb, 0.7), floorWashRgb)).toBeGreaterThanOrEqual(10);
  });

  it('6. verifies 5F viewport Z-order, 0 static/vignette rebakes, 0 WITH_ALPHA_CACHE churn, 0 Map.prototype.set calls on steady frames, Tier-1 zero-churn, & static redlines', () => {
    activeDom = installSpyDom();
    const vpRec = createRecorder();
    const view5 = buildFloorRoomView(5, { playerX: 4, playerY: 3 });

    // Frame 1: Cold build warms StaticDungeonCache + VignetteCache
    drawDungeonViewport(vpRec.ctx, view5, VIEWPORT.width, VIEWPORT.height, 0.35, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas, 'StaticDungeonCache canvas created').toBeDefined();
    expect(vignetteCanvas, 'VignetteCache canvas created').toBeDefined();

    const assert5fViewportZOrder = (rec: RecorderHandle, label: string): void => {
      const staticBlits = rec.ops.filter((o) => o.op === 'drawImage');
      expect(staticBlits.length, `${label}: static cache blit`).toBeGreaterThanOrEqual(1);
      const firstBlitSeq = staticBlits[0]?.seq ?? -1;

      const nodalOps = rec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
          (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
      );
      expect(nodalOps.length, `${label}: Pass 2a-bell ops emitted`).toBeGreaterThan(0);
      const firstNodalSeq = Math.min(...nodalOps.map((o) => o.seq));
      const lastNodalSeq = Math.max(...nodalOps.map((o) => o.seq));
      expect(firstNodalSeq, `${label}: Pass 2a-bell paints strictly AFTER static blit`).toBeGreaterThan(
        firstBlitSeq,
      );

      // Pass 2b animated exit/boss floor seal paints strictly AFTER Pass 2a-bell
      const p5 = FLOOR_THEMES[5].palette;
      const sealGrooveStyle = withAlpha(p5.abyssBg, 0.72);
      const pass2bSealGrooves = rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === sealGrooveStyle && o.arcs.length > 0,
      );
      expect(pass2bSealGrooves.length, `${label}: Pass 2b animated exit/boss seals emitted`).toBeGreaterThanOrEqual(
        2,
      );
      const firstSealSeq = Math.min(...pass2bSealGrooves.map((o) => o.seq));
      const lastSealSeq = Math.max(...pass2bSealGrooves.map((o) => o.seq));
      expect(firstSealSeq, `${label}: Pass 2b animated seals paint strictly AFTER Pass 2a-bell`).toBeGreaterThan(
        lastNodalSeq,
      );

      // Pass 2c BELL_RESONANCE_CHIME_WAVE resonance arcs paint strictly AFTER Pass 2b animated seals
      const pass2cArcs = rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === BELL_RESONANCE_CHIME_WAVE && o.arcs.length > 0,
      );
      expect(pass2cArcs.length, `${label}: Pass 2c resonance arcs emitted`).toBeGreaterThanOrEqual(2);
      expect(
        Math.min(...pass2cArcs.map((o) => o.seq)),
        `${label}: Pass 2c resonance arcs paint strictly AFTER Pass 2b seals`,
      ).toBeGreaterThan(lastSealSeq);
    };

    assert5fViewportZOrder(vpRec, 'Frame 1 cold build');

    // Frames 2..5: 0 static/vignette rebakes, 0 WITH_ALPHA_CACHE churn, AND 0 Map.prototype.set calls!
    staticCanvas?.rec.reset();
    vignetteCanvas?.rec.reset();
    let baselineRgba: string[] | null = null;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let f = 2; f <= 5; f += 1) {
        vpRec.reset();
        mapSetSpy.mockClear();
        drawDungeonViewport(vpRec.ctx, view5, VIEWPORT.width, VIEWPORT.height, f * 0.43, {
          skipPlayerToken: true,
        });
        expect(vpRec.getSaveDepth()).toBe(0);
        expect(mapSetSpy, `Steady Frame ${f}: 0 Map.prototype.set calls on viewport hot path`).not.toHaveBeenCalled();
        assert5fViewportZOrder(vpRec, `Steady Frame ${f}`);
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
    expect(staticCanvas?.rec.ops ?? [], '0 static rebake ops on steady frames').toHaveLength(0);
    expect(vignetteCanvas?.rec.ops ?? [], '0 vignette rebake ops on steady frames').toHaveLength(0);

    // Tier-1 zero-churn verification on BELL_NODAL_AMETHYST_POOL & BELL_NODAL_CHIME_FILIGREE
    const tier1SetSpy = vi.spyOn(Map.prototype, 'set');
    const tier1DeleteSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (let i = 0; i <= 500; i += 1) {
        const a = i / 500;
        const s1 = withAlpha(BELL_NODAL_AMETHYST_POOL, a);
        const s2 = withAlpha(BELL_NODAL_AMETHYST_POOL.toLowerCase(), a);
        const s3 = withAlpha(BELL_NODAL_CHIME_FILIGREE, a);
        const s4 = withAlpha(BELL_NODAL_CHIME_FILIGREE.toLowerCase(), a);
        expect(s1).toBe(s2);
        expect(s3).toBe(s4);
      }
      expect(tier1SetSpy, 'Tier-1 registered 5F nodal hexes incur 0 Map.set churn').not.toHaveBeenCalled();
      expect(tier1DeleteSpy, 'Tier-1 registered 5F nodal hexes incur 0 Map.delete churn').not.toHaveBeenCalled();
    } finally {
      tier1SetSpy.mockRestore();
      tier1DeleteSpy.mockRestore();
    }

    // releaseTileFloorCache / disposeTileCaches clears scratch cleanly and follow-up still renders
    releaseTileFloorCache();
    disposeTileCaches();
    const postDisposeRec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      postDisposeRec.ctx,
      [makeCell(2, 2, { hasLantern: true })],
      0,
      0,
      48,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      640,
      480,
    );
    expect(postDisposeRec.counts.fill).toBe(1);
    expect(postDisposeRec.counts.stroke).toBe(1);

    // Static redlines & zero-alloc scan on tiles.ts and this test file
    const tilesSrc = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(resolve('tests/world-5f-acoustic-nodal-pulse.test.ts'), 'utf8');

    const lightPoolsStart = tilesSrc.indexOf('function drawLightPoolsForClip(');
    const nodalHelperStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(lightPoolsStart).toBeGreaterThan(-1);
    expect(nodalHelperStart, 'nodal helpers placed strictly AFTER drawLightPoolsForClip').toBeGreaterThan(
      lightPoolsStart,
    );
    expect(pushBucketsStart, 'nodal helpers placed strictly BEFORE pushCellToRenderBuckets').toBeGreaterThan(
      nodalHelperStart,
    );

    const fnBlock = tilesSrc.slice(nodalHelperStart, pushBucketsStart);
    expect(fnBlock).toContain('function resolveBellNodalOverlayMarker(');
    expect(fnBlock).toContain('function hasBellNodalCoord(');
    expect(fnBlock).toContain('export function drawBellGalleryNodalResonanceOverlay(');
    expect(fnBlock).toContain('function drawBellGalleryNodalResonanceOverlayInternal(');

    const fnCode = fnBlock.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;

    expect(fnBlock).not.toContain(SHADOW_PROP);
    expect(fnCode).not.toMatch(dotAlphaRe);
    expect(fnCode).not.toContain('withAlpha(');
    expect(fnCode).not.toContain('.arc(');
    expect(fnBlock).not.toContain('@ts-' + 'ignore');
    expect(fnBlock).not.toContain('@ts-' + 'expect-error');
    expect(fnBlock).not.toContain('eslint-' + 'disable');
    expect(fnCode).not.toMatch(anyTypeRe);
    expect(fnCode).not.toMatch(postfixBangRe);
    expect(fnCode).not.toContain('Math.random');
    expect(fnCode).not.toContain('Date.now');
    expect(fnCode).not.toMatch(/\bnew\s+(Array|Set|Map|Float32Array|Float64Array|Int32Array)\b/);
    // Zero per-frame heap allocations inside every function body (skipping parameter type annotations like readonly number[])
    const internalStart = fnCode.indexOf('function drawBellGalleryNodalResonanceOverlayInternal(');
    expect(internalStart).toBeGreaterThan(-1);
    const internalBodyStart = fnCode.indexOf('{', internalStart);
    expect(internalBodyStart).toBeGreaterThan(internalStart);
    const internalBody = fnCode.slice(internalBodyStart);
    expect(internalBody).not.toContain('[]');
    expect(internalBody).not.toContain('{}');
    expect(fnCode).not.toContain('{}');

    // All 6 SCRATCH_BELL_NODAL_* buffers cleared in releaseTileFloorCache()
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const disposeStart = tilesSrc.indexOf('export function disposeTileCaches(');
    expect(releaseStart).toBeGreaterThan(-1);
    expect(disposeStart).toBeGreaterThan(releaseStart);
    const releaseBlock = tilesSrc.slice(releaseStart, disposeStart);
    expect(releaseBlock).toContain('SCRATCH_BELL_NODAL_CELLS.length = 0');
    expect(releaseBlock).toContain('SCRATCH_BELL_NODAL_DEDUP_INDEX.clear()');
    expect(releaseBlock).toContain('SCRATCH_BELL_NODAL_EMITTERS.length = 0');
    expect(releaseBlock).toContain('SCRATCH_BELL_NODAL_OVERFLOW.length = 0');
    expect(releaseBlock).toContain('SCRATCH_BELL_NODAL_DRAWS.length = 0');
    expect(releaseBlock).toContain('SCRATCH_BELL_NODAL_CLIP_CELLS.length = 0');

    // shouldDeferFloorAmbientStaticSeals(floor) strictly untouched (floor 1, 2, 3 only!)
    const deferStart = tilesSrc.indexOf('function shouldDeferFloorAmbientStaticSeals(');
    expect(deferStart).toBeGreaterThan(-1);
    const deferEnd = tilesSrc.indexOf('\n}', deferStart);
    const deferBlock = tilesSrc.slice(deferStart, deferEnd + 2);
    expect(deferBlock).toContain('return floor === 1 || floor === 2 || floor === 3;');

    // Redlines on this test file itself (ZERO literal forbidden tokens)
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
