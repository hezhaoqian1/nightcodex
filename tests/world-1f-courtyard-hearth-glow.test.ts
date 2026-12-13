import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
  hashVisualSeed,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import {
  FLOOR_THEMES,
  hashGridSeed,
  type FloorNumber,
  type FloorThemeSpec,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  disposeTileCaches,
  drawCourtyardHearthGlowOverlay,
  drawDungeonViewport,
  drawStaticDungeonPass,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Colorimetry, WCAG 2.1 AA, & Machado (2009) Severity-1.0 Linear-RGB CVD Helpers
// =============================================================================

interface Rgb {
  readonly r: number;
  readonly g: number;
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

// Reference 1F floorThemes.ts courtyard plinth anchor predicate (independent parity).
const PLINTH_PREFIX_STR = 'floor:f1:plinth:';
const PLINTH_PREFIX_SEED = hashVisualSeed(PLINTH_PREFIX_STR);

function refIsCourtyardPlinthAnchor(gx: number, gy: number): boolean {
  if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy) || !Number.isSafeInteger(gx + gy)) {
    return false;
  }
  if (((gx + gy) & 1) !== 0) {
    return false;
  }
  let h = (hashGridSeed(PLINTH_PREFIX_SEED, PLINTH_PREFIX_STR, gx, gy) + 0x6d2b79f5) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1 | h);
  h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
  h = (h ^ (h >>> 14)) >>> 0;
  return (h & 0xff) < 136;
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
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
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
    closePath(): void {
      const cur = pendingSubPaths[pendingSubPaths.length - 1];
      if (cur !== undefined) {
        cur.closed = true;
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
        throw new Error(`simulated hearth fill failure at #${idx}`);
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
        throw new Error(`simulated hearth stroke failure at #${idx}`);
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
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const mockDoc = {
    createElement(tag: string): MockOffscreenCanvas {
      if (tag.toLowerCase() !== 'canvas') {
        throw new Error(`Unexpected tag: ${tag}`);
      }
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
    configurable: true,
    writable: true,
    value: mockDoc,
  });
  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: () =>
      canvases.find((c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height),
    restore(): void {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
    ...(opts.isCorridor !== undefined ? { isCorridor: opts.isCorridor } : {}),
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const s of styles) {
    if (s.startsWith('rgba(')) {
      seen.add(s);
    }
  }
  return Array.from(seen).sort();
}

function opTileKey(
  op: RecordedOp,
  originX: number,
  originY: number,
  tileSize: number,
): string {
  if (op.bounds === null) return 'none';
  return `${Math.floor((op.bounds.cx - originX) / tileSize)},${Math.floor((op.bounds.cy - originY) / tileSize)}`;
}

function expandRectsToTileKeys(
  rects: readonly RecordedRect[],
  originX: number,
  originY: number,
  tileSize: number,
): Set<string> {
  const keys = new Set<string>();
  for (const r of rects) {
    const cols = Math.round(r.w / tileSize);
    expect(cols).toBeGreaterThanOrEqual(1);
    expect(r.w).toBeCloseTo(cols * tileSize, 4);
    expect(r.h).toBeCloseTo(tileSize, 4);
    const gx0 = Math.round((r.x - originX) / tileSize);
    const gy = Math.round((r.y - originY) / tileSize);
    for (let dx = 0; dx < cols; dx += 1) {
      const key = `${gx0 + dx},${gy}`;
      expect(keys.has(key), `duplicate tile ${key} in merged clip rects`).toBe(false);
      keys.add(key);
    }
  }
  return keys;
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
// Test Suite: 1F Pass 2a-courtyard (`drawCourtyardHearthGlowOverlay`)
// =============================================================================

describe('[WORLD-VIS-1F-COURTYARD-ELEVATION][Part B] 1F Pass 2a-courtyard drawCourtyardHearthGlowOverlay', () => {
  it('1. exports exact #301600/#381900 constants, isolates strictly to Floor 1, enforces all entry/hostile/throw-unwind guards', () => {
    expect(COURTYARD_HEARTH_AMBER_WASH).toBe('#301600');
    expect(COURTYARD_HEARTH_BRONZE_FILLET).toBe('#381900');

    const washRgb = hexToRgb(COURTYARD_HEARTH_AMBER_WASH);
    const filletRgb = hexToRgb(COURTYARD_HEARTH_BRONZE_FILLET);
    const floorWashRgb = hexToRgb(FLOOR_THEMES[1].palette.floorWash);
    expect(washRgb.b).toBe(0);
    expect(filletRgb.b).toBe(0);
    expect(rgbLuminance(washRgb)).toBeCloseTo(0.01202, 4);
    expect(rgbLuminance(filletRgb)).toBeCloseTo(0.01536, 4);
    expect(rgbLuminance(washRgb)).toBeLessThan(rgbLuminance(floorWashRgb));

    const theme1 = FLOOR_THEMES[1];
    const sampleCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { hasLantern: true }),
      makeCell(4, 2, { marker: 'sanctuary' }),
      makeCell(3, 3, { marker: 'none' }),
    ];

    // Floor 1 emits Pass A + Pass B; Floors 2..5 emit 0 ops & 0 ctx.save()
    for (const floor of [1, 2, 3, 4, 5] as readonly FloorNumber[]) {
      const rec = createRecorder();
      drawCourtyardHearthGlowOverlay(
        rec.ctx,
        sampleCells,
        16,
        24,
        48,
        FLOOR_THEMES[floor],
        0.85,
        3,
        3,
        640,
        480,
      );
      expect(rec.getSaveDepth(), `F${floor}: saveDepth === 0`).toBe(0);
      expect(rec.nonFiniteCalls, `F${floor}: 0 non-finite calls`).toEqual([]);
      if (floor === 1) {
        expect(rec.ops.filter((o) => o.op === 'fill' && o.style === '#301600').length).toBe(3);
        expect(rec.ops.filter((o) => o.op === 'stroke' && o.style === '#381900').length).toBe(3);
      } else {
        expect(rec.ops, `F${floor}: 0 draw ops`).toHaveLength(0);
        expect(rec.counts.save, `F${floor}: 0 ctx.save calls`).toBe(0);
      }
    }

    // Full drawDungeonViewport isolation: Floors 2..5 emit 0 #301600 / #381900 ops
    for (const floor of [1, 2, 3, 4, 5] as readonly FloorNumber[]) {
      disposeTileCaches();
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 6; x += 1) {
          const wall = x === 0 || y === 0 || x === 5 || y === 4;
          cells.push(
            makeCell(x, y, {
              walkable: !wall,
              fog: 'visible',
              marker: x === 2 && y === 2 ? 'sanctuary' : 'none',
              hasLantern: x === 2 && y === 0,
              isCorridor: false,
            }),
          );
        }
      }
      const view: DungeonRenderView = {
        width: 6,
        height: 5,
        floor,
        playerX: 3,
        playerY: 2,
        cells,
      };
      const vpRec = createRecorder();
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      const hearthOps = vpRec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH) ||
          (o.op === 'stroke' && o.style === COURTYARD_HEARTH_BRONZE_FILLET),
      );
      if (floor === 1) {
        expect(hearthOps.length).toBeGreaterThanOrEqual(4);
      } else {
        expect(hearthOps, `F${floor} drawDungeonViewport emits 0 hearth ops`).toHaveLength(0);
      }
    }

    // Entry guards: tileSize < 12, non-finite inputs, empty cells, invalid viewport dims, baseAlpha <= 0, huge overflow
    const guardCases: readonly (readonly [string, (ctx: CanvasRenderingContext2D) => void])[] = [
      ['tileSize=11', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 11, theme1, 0.5, 3, 3, 640, 480)],
      ['tileSize=0', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 0, theme1, 0.5, 3, 3, 640, 480)],
      ['tileSize=-4', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, -4, theme1, 0.5, 3, 3, 640, 480)],
      ['tileSize=NaN', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, Number.NaN, theme1, 0.5, 3, 3, 640, 480)],
      ['tileSize=1.2e308', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 1.2e308, theme1, 0.5, 3, 3, 640, 480)],
      ['originX=Inf', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, Number.POSITIVE_INFINITY, 0, 48, theme1, 0.5, 3, 3, 640, 480)],
      ['originY=NaN', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, Number.NaN, 48, theme1, 0.5, 3, 3, 640, 480)],
      ['originX=-MAX_VALUE', (ctx) => drawCourtyardHearthGlowOverlay(ctx, [makeCell(0, 0, { hasLantern: true })], -Number.MAX_VALUE, 0, 1e307, theme1, 0.5)],
      ['empty cells', (ctx) => drawCourtyardHearthGlowOverlay(ctx, [], 0, 0, 48, theme1, 0.5, 3, 3, 640, 480)],
      ['viewportWidth=0', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 48, theme1, 0.5, 3, 3, 0, 480)],
      ['viewportHeight=-10', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 48, theme1, 0.5, 3, 3, 640, -10)],
      ['viewportWidth=NaN', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 48, theme1, 0.5, 3, 3, Number.NaN, 480)],
      ['viewportHeight=Inf', (ctx) => drawCourtyardHearthGlowOverlay(ctx, sampleCells, 0, 0, 48, theme1, 0.5, 3, 3, 640, Number.POSITIVE_INFINITY)],
    ];
    for (const [label, invoke] of guardCases) {
      const rec = createRecorder();
      expect(() => invoke(rec.ctx), label).not.toThrow();
      expect(rec.ops, `${label}: 0 ops`).toHaveLength(0);
      expect(rec.counts.save, `${label}: 0 saves`).toBe(0);
      expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
    }

    // baseAlpha <= 0 early-out
    const zeroAlphaRec = createRecorder({ initialAlpha: 0 });
    drawCourtyardHearthGlowOverlay(zeroAlphaRec.ctx, sampleCells, 0, 0, 48, theme1, 0.5, 3, 3, 640, 480);
    expect(zeroAlphaRec.ops).toHaveLength(0);
    expect(zeroAlphaRec.counts.save).toBe(0);

    // Null/minimal ctx guard
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        null as unknown as CanvasRenderingContext2D,
        sampleCells,
        0,
        0,
        48,
        theme1,
        0.5,
      ),
    ).not.toThrow();

    // Non-finite timeSec degrades deterministically to t = 0
    const refT0 = createRecorder();
    drawCourtyardHearthGlowOverlay(refT0.ctx, sampleCells, 0, 0, 48, theme1, 0, 3, 3, 640, 480);
    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0] as const) {
      const badRec = createRecorder();
      drawCourtyardHearthGlowOverlay(badRec.ctx, sampleCells, 0, 0, 48, theme1, badT, 3, 3, 640, 480);
      expect(badRec.ops.map((o) => ({ op: o.op, style: o.style, alpha: o.alpha }))).toEqual(
        refT0.ops.map((o) => ({ op: o.op, style: o.style, alpha: o.alpha })),
      );
    }

    // All hostile alpha modes (readonly, NaN, throwing getter/setter, throwing setter) survive cleanly
    for (const mode of [
      'readonly-getter',
      'nan-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ] as readonly HostileAlphaMode[]) {
      const hRec = createRecorder({
        initialAlpha: 0.85,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            hRec.ctx,
            sampleCells,
            0,
            0,
            48,
            theme1,
            0.85,
            3,
            3,
            640,
            480,
          ),
        mode,
      ).not.toThrow();
      expect(hRec.getSaveDepth(), `${mode}: saveDepth === 0`).toBe(0);
      expect(hRec.counts.save, `${mode}: balanced save/restore`).toBe(hRec.counts.restore);
      expect(hRec.counts.fill, `${mode}: Pass A emitted`).toBe(3);
      expect(hRec.counts.stroke, `${mode}: Pass B emitted`).toBe(3);
    }

    // Mid-draw throw on Pass A (fill) and Pass B (stroke) unwinds saveDepth === 0, restores callerAlpha, and clears scratch
    const fillThrowRec = createRecorder({
      initialAlpha: 0.82,
      nonSnapshottingSaveRestore: true,
      throwOnFillIndex: 1,
    });
    expect(() =>
      drawCourtyardHearthGlowOverlay(fillThrowRec.ctx, sampleCells, 0, 0, 48, theme1, 0.85, 3, 3, 640, 480),
    ).toThrow('simulated hearth fill failure at #1');
    expect(fillThrowRec.getSaveDepth()).toBe(0);
    expect(fillThrowRec.counts.save).toBe(fillThrowRec.counts.restore);
    expect(fillThrowRec.getAlpha()).toBeCloseTo(0.82, 6);

    const strokeThrowHostileRec = createRecorder({
      initialAlpha: 0.82,
      nonSnapshottingSaveRestore: true,
      hostileMode: 'throwing-setter-only',
      throwOnStrokeIndex: 0,
    });
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        strokeThrowHostileRec.ctx,
        sampleCells,
        0,
        0,
        48,
        theme1,
        0.85,
        3,
        3,
        640,
        480,
      ),
    ).toThrow('simulated hearth stroke failure at #0');
    expect(strokeThrowHostileRec.getSaveDepth()).toBe(0);
    expect(strokeThrowHostileRec.counts.save).toBe(strokeThrowHostileRec.counts.restore);
    expect(strokeThrowHostileRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);

    // Follow-up clean call proves scratch buffers were cleared cleanly in finally
    const followRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      followRec.ctx,
      [makeCell(6, 5, { marker: 'vault' })],
      0,
      0,
      48,
      theme1,
      0.85,
      undefined,
      undefined,
      640,
      480,
    );
    const followTiles = new Set(followRec.ops.map((o) => opTileKey(o, 0, 0, 48)));
    expect(followTiles).toEqual(new Set(['6,5']));

    // [P2-1 / Block 2] Throwing theme.floor getter + single-read TOCTOU guarantee
    const throwingTheme = {} as FloorThemeSpec;
    Object.defineProperty(throwingTheme, 'floor', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('simulated theme.floor getter failure');
      },
    });
    const throwThemeRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        throwThemeRec.ctx,
        sampleCells,
        0,
        0,
        48,
        throwingTheme,
        0.5,
        3,
        3,
        640,
        480,
      ),
    ).not.toThrow();
    expect(throwThemeRec.ops).toHaveLength(0);
    expect(throwThemeRec.counts.save).toBe(0);
    expect(throwThemeRec.getSaveDepth()).toBe(0);

    let themeFloorReads = 0;
    const toctouTheme = { palette: theme1.palette } as unknown as FloorThemeSpec;
    Object.defineProperty(toctouTheme, 'floor', {
      configurable: true,
      enumerable: true,
      get() {
        themeFloorReads += 1;
        return themeFloorReads === 1 ? 1 : 2;
      },
    });
    const toctouThemeRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        toctouThemeRec.ctx,
        sampleCells,
        0,
        0,
        48,
        toctouTheme,
        0.5,
        3,
        3,
        640,
        480,
      ),
    ).not.toThrow();
    expect(themeFloorReads, 'theme.floor read strictly once').toBe(1);
    expect(toctouThemeRec.counts.fill).toBe(3);

    // [P2-1 / Block 1a] Throwing .length getters & single-read TOCTOU on visibleWalkableCells and activeLanternCells
    const throwingLengthList = {} as unknown as readonly DungeonRenderCell[];
    Object.defineProperty(throwingLengthList, 'length', {
      configurable: true,
      get() {
        throw new Error('simulated .length getter failure');
      },
    });
    const throwVisLenRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        throwVisLenRec.ctx,
        throwingLengthList,
        0,
        0,
        48,
        theme1,
        0.5,
        3,
        3,
        640,
        480,
      ),
    ).not.toThrow();
    expect(throwVisLenRec.ops).toHaveLength(0);
    expect(throwVisLenRec.counts.save).toBe(0);
    expect(throwVisLenRec.getSaveDepth()).toBe(0);

    const throwLanternLenRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        throwLanternLenRec.ctx,
        sampleCells,
        0,
        0,
        48,
        theme1,
        0.5,
        3,
        3,
        640,
        480,
        throwingLengthList,
      ),
    ).not.toThrow();
    expect(throwLanternLenRec.getSaveDepth()).toBe(0);
    expect(throwLanternLenRec.counts.fill, 'throwing activeLanternCells.length still renders valid visibleWalkableCells').toBe(3);
    expect(throwLanternLenRec.counts.stroke).toBe(3);

    // Single-read snapshot verification on .length for both lists (no per-iteration TOCTOU)
    let visLenReads = 0;
    const toctouVisList = { 0: makeCell(2, 2, { hasLantern: true }) } as unknown as readonly DungeonRenderCell[];
    Object.defineProperty(toctouVisList, 'length', {
      configurable: true,
      get() {
        visLenReads += 1;
        return visLenReads === 1 ? 1 : Number.POSITIVE_INFINITY;
      },
    });
    let lanternLenReads = 0;
    const toctouLanternList = {
      0: makeCell(2, 1, { walkable: false, fog: 'visible', hasLantern: true }),
    } as unknown as readonly DungeonRenderCell[];
    Object.defineProperty(toctouLanternList, 'length', {
      configurable: true,
      get() {
        lanternLenReads += 1;
        return lanternLenReads === 1 ? 1 : Number.POSITIVE_INFINITY;
      },
    });
    const toctouLenRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        toctouLenRec.ctx,
        toctouVisList,
        0,
        0,
        48,
        theme1,
        0.5,
        undefined,
        undefined,
        640,
        480,
        toctouLanternList,
      ),
    ).not.toThrow();
    expect(visLenReads, 'visibleWalkableCells.length snapshotted once').toBe(1);
    expect(lanternLenReads, 'activeLanternCells.length snapshotted once').toBe(1);
    expect(toctouLenRec.counts.fill).toBe(1);
    expect(toctouLenRec.getSaveDepth()).toBe(0);

    // [P2-1 / Block 2b] Throwing per-cell getters (x, y, fog, marker, walkable, hasLantern, isCorridor),
    // throwing array element index, and sparse/null holes alongside valid sibling cells
    let validPlinthXY: readonly [number, number] | null = null;
    for (let y = 1; y <= 6 && validPlinthXY === null; y += 1) {
      for (let x = 5; x <= 10 && validPlinthXY === null; x += 1) {
        if (refIsCourtyardPlinthAnchor(x, y)) {
          validPlinthXY = [x, y];
        }
      }
    }
    expect(validPlinthXY).not.toBeNull();
    const [validPlinthX, validPlinthY] = validPlinthXY ?? [6, 2];

    const hostileCellProps = [
      'x',
      'y',
      'fog',
      'marker',
      'walkable',
      'hasLantern',
      'isCorridor',
    ] as const;
    for (const prop of hostileCellProps) {
      const badCell: Record<string, unknown> = {
        x: 1,
        y: 1,
        walkable: true,
        fog: 'visible',
        marker: prop === 'isCorridor' ? 'none' : 'vault',
        hasLantern: prop !== 'marker' && prop !== 'isCorridor',
        isCorridor: false,
      };
      Object.defineProperty(badCell, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`simulated throwing cell.${prop} getter`);
        },
      });
      const validFocalSibling = makeCell(2, 2, { hasLantern: true });
      const validPlayerSibling = makeCell(3, 2, { isCorridor: true }); // odd parity -> player tier
      const validPlinthSibling = makeCell(validPlinthX, validPlinthY, { isCorridor: false });
      const siblingRec = createRecorder();
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            siblingRec.ctx,
            [
              badCell as unknown as DungeonRenderCell,
              validFocalSibling,
              validPlayerSibling,
              validPlinthSibling,
            ],
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            2,
            1280,
            720,
            [makeCell(2, 1, { walkable: false, fog: 'visible', hasLantern: true })],
          ),
        `throwing cell.${prop} skips bad cell without aborting siblings`,
      ).not.toThrow();
      expect(siblingRec.getSaveDepth(), `throwing cell.${prop}: saveDepth === 0`).toBe(0);
      const renderedKeys = new Set(
        siblingRec.ops.filter((o) => o.op === 'fill').map((o) => opTileKey(o, 0, 0, 48)),
      );
      expect(renderedKeys, `throwing cell.${prop}: all 3 valid siblings still draw`).toEqual(
        new Set(['2,2', '3,2', `${validPlinthX},${validPlinthY}`]),
      );
    }

    // Sparse array holes, null/undefined/primitive entries, throwing index [0], and throwing activeLanternCells element
    const sparseVisible: (DungeonRenderCell | null | undefined)[] = [];
    sparseVisible.length = 6; // genuine sparse holes at 0..5
    Object.defineProperty(sparseVisible, 0, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('simulated throwing visibleWalkableCells[0]');
      },
    });
    sparseVisible[1] = null;
    // index 2 remains an actual JS sparse hole!
    sparseVisible[3] = makeCell(4, 3, { isCorridor: true }); // target of valid sconce at (4,2)
    sparseVisible[4] = 99 as unknown as DungeonRenderCell;
    sparseVisible[5] = makeCell(2, 2, { marker: 'sanctuary' });

    const hostileSconce: Record<string, unknown> = {
      x: 1,
      y: 1,
      walkable: false,
      fog: 'visible',
      hasLantern: true,
      marker: 'none',
    };
    Object.defineProperty(hostileSconce, 'x', {
      configurable: true,
      get() {
        throw new Error('simulated throwing sconce.x');
      },
    });
    const sparseLanterns: (DungeonRenderCell | null | undefined)[] = [];
    sparseLanterns.length = 4;
    Object.defineProperty(sparseLanterns, 0, {
      configurable: true,
      get() {
        throw new Error('simulated throwing activeLanternCells[0]');
      },
    });
    sparseLanterns[1] = hostileSconce as unknown as DungeonRenderCell;
    // index 2 remains a sparse hole!
    sparseLanterns[3] = makeCell(4, 2, { walkable: false, fog: 'visible', hasLantern: true });

    const sparseRec = createRecorder();
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        sparseRec.ctx,
        sparseVisible as unknown as readonly DungeonRenderCell[],
        0,
        0,
        48,
        theme1,
        0.5,
        undefined,
        undefined,
        800,
        600,
        sparseLanterns as unknown as readonly DungeonRenderCell[],
      ),
    ).not.toThrow();
    expect(sparseRec.getSaveDepth()).toBe(0);
    expect(
      new Set(sparseRec.ops.filter((o) => o.op === 'fill').map((o) => opTileKey(o, 0, 0, 48))),
      'sparse/null/throwing elements skipped while valid focal & projected sconce siblings draw',
    ).toEqual(new Set(['2,2', '4,3']));

    // [P2-1 / Block 2c] Throwing optional ctx.rect / ctx.clip getters degrade cleanly to unclipped draw
    for (const clipProp of ['rect', 'clip'] as const) {
      const baseRec = createRecorder();
      const hostileClipCtx = Object.create(baseRec.ctx) as Record<string, unknown>;
      Object.defineProperty(hostileClipCtx, clipProp, {
        configurable: true,
        get() {
          throw new Error(`simulated throwing ctx.${clipProp} getter`);
        },
      });
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            hostileClipCtx as unknown as CanvasRenderingContext2D,
            sampleCells,
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            3,
            640,
            480,
          ),
        `throwing ctx.${clipProp} degrades cleanly to unclipped draw`,
      ).not.toThrow();
      expect(baseRec.getSaveDepth(), `throwing ctx.${clipProp}: saveDepth === 0`).toBe(0);
      expect(baseRec.counts.clip, `throwing ctx.${clipProp}: 0 clip calls`).toBe(0);
      expect(baseRec.counts.fill, `throwing ctx.${clipProp}: Pass A still draws`).toBe(3);
      expect(baseRec.counts.stroke, `throwing ctx.${clipProp}: Pass B still draws`).toBe(3);
    }

    // Throwing required ctx method getters (closePath, save) return cleanly without throwing
    for (const reqProp of ['closePath', 'save'] as const) {
      const baseRec = createRecorder();
      const hostileReqCtx = Object.create(baseRec.ctx) as Record<string, unknown>;
      Object.defineProperty(hostileReqCtx, reqProp, {
        configurable: true,
        get() {
          throw new Error(`simulated throwing ctx.${reqProp} getter`);
        },
      });
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            hostileReqCtx as unknown as CanvasRenderingContext2D,
            sampleCells,
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            3,
            640,
            480,
          ),
        `throwing ctx.${reqProp} getter returns cleanly`,
      ).not.toThrow();
      expect(baseRec.ops).toHaveLength(0);
      expect(baseRec.counts.save).toBe(0);
    }

    // [P2-1 / Block 1b] Infinite / MAX_VALUE / primitive string lengths on visibleWalkableCells & activeLanternCells
    const badLengthCases: readonly (readonly [string, unknown])[] = [
      ['length=Infinity', { length: Number.POSITIVE_INFINITY }],
      ['length=MAX_VALUE', { length: Number.MAX_VALUE }],
      ['primitive string', 'abc'],
    ];
    for (const [label, badList] of badLengthCases) {
      const visRec = createRecorder();
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            visRec.ctx,
            badList as unknown as readonly DungeonRenderCell[],
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            3,
            640,
            480,
          ),
        `visibleWalkableCells=${label}`,
      ).not.toThrow();
      expect(visRec.ops, `visibleWalkableCells=${label}: 0 ops`).toHaveLength(0);
      expect(visRec.counts.save, `visibleWalkableCells=${label}: 0 saves`).toBe(0);
      expect(visRec.getSaveDepth(), `visibleWalkableCells=${label}: saveDepth === 0`).toBe(0);

      const lanRec = createRecorder();
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            lanRec.ctx,
            sampleCells,
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            3,
            640,
            480,
            badList as unknown as readonly DungeonRenderCell[],
          ),
        `activeLanternCells=${label}`,
      ).not.toThrow();
      expect(lanRec.getSaveDepth(), `activeLanternCells=${label}: saveDepth === 0`).toBe(0);
      expect(lanRec.counts.fill, `activeLanternCells=${label}: valid visibleWalkableCells still draw`).toBe(3);
      expect(lanRec.counts.stroke, `activeLanternCells=${label}: Pass B still draws`).toBe(3);
    }

    // [P2-1 / Block 3] Missing individual required ctx methods, primitive ctx, and non-finite playerTileX/playerTileY
    for (const missingMethod of [
      'closePath',
      'fill',
      'stroke',
      'beginPath',
      'save',
      'restore',
    ] as const) {
      const baseRec = createRecorder();
      const partialCtx = Object.create(baseRec.ctx) as Record<string, unknown>;
      Object.defineProperty(partialCtx, missingMethod, {
        configurable: true,
        value: undefined,
      });
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            partialCtx as unknown as CanvasRenderingContext2D,
            sampleCells,
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            3,
            640,
            480,
          ),
        `missing ctx.${missingMethod}`,
      ).not.toThrow();
      expect(baseRec.ops, `missing ctx.${missingMethod}: 0 ops`).toHaveLength(0);
      expect(baseRec.getSaveDepth(), `missing ctx.${missingMethod}: saveDepth === 0`).toBe(0);
    }

    for (const primCtx of [42, 'bad'] as const) {
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            primCtx as unknown as CanvasRenderingContext2D,
            sampleCells,
            0,
            0,
            48,
            theme1,
            0.5,
            3,
            3,
            640,
            480,
          ),
        `primitive ctx=${String(primCtx)}`,
      ).not.toThrow();
    }

    const nonFinitePlayerCases: readonly (readonly [string, number, number])[] = [
      ['playerX=NaN', Number.NaN, 3],
      ['playerY=NaN', 3, Number.NaN],
      ['playerX=Inf', Number.POSITIVE_INFINITY, 3],
      ['playerY=-Inf', 3, Number.NEGATIVE_INFINITY],
    ];
    for (const [label, px, py] of nonFinitePlayerCases) {
      const nfPlayerRec = createRecorder();
      expect(
        () =>
          drawCourtyardHearthGlowOverlay(
            nfPlayerRec.ctx,
            [
              makeCell(2, 2, { hasLantern: true }),
              makeCell(3, 2, { isCorridor: true }), // only eligible via player tier
            ],
            0,
            0,
            48,
            theme1,
            0.5,
            px,
            py,
            640,
            480,
          ),
        label,
      ).not.toThrow();
      expect(nfPlayerRec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
      expect(nfPlayerRec.nonFiniteCalls, `${label}: 0 non-finite calls`).toEqual([]);
      expect(
        new Set(nfPlayerRec.ops.filter((o) => o.op === 'fill').map((o) => opTileKey(o, 0, 0, 48))),
        `${label}: skips invalid player tier while valid focal emitter still draws`,
      ).toEqual(new Set(['2,2']));
    }
  });

  it('2. enforces <= 1 fillStyle (#301600), <= 1 strokeStyle (#381900), 0 rgba, 0 arc(), 0 lighter, and exact 4.6s candle-breath tier alphas', () => {
    const theme1 = FLOOR_THEMES[1];
    const roomCells: DungeonRenderCell[] = [];
    for (let y = 1; y <= 6; y += 1) {
      for (let x = 1; x <= 8; x += 1) {
        roomCells.push(
          makeCell(x, y, {
            hasLantern: x === 2 && y === 2,
            marker: x === 4 && y === 2 ? 'relic' : 'none',
            isCorridor: false,
          }),
        );
      }
    }

    const batchRec = createRecorder();
    drawCourtyardHearthGlowOverlay(batchRec.ctx, roomCells, 0, 0, 48, theme1, 1.15, 3, 2, 1280, 720);
    expect(batchRec.getSaveDepth()).toBe(0);
    expect(batchRec.fillStyleWrites).toEqual([COURTYARD_HEARTH_AMBER_WASH]);
    expect(batchRec.strokeStyleWrites).toEqual([COURTYARD_HEARTH_BRONZE_FILLET]);
    expect(extractUniqueRgba(batchRec.styles)).toEqual([]);
    expect(batchRec.counts.arc, '0 arc() calls (strict zero collision with Pass 2c motes)').toBe(0);
    expect(batchRec.counts.lighterOps, '0 lighter composite ops').toBe(0);
    expect(batchRec.counts.fill).toBeGreaterThanOrEqual(8);
    expect(batchRec.counts.stroke).toBe(batchRec.counts.fill);

    // Exact 4.6s period candle-breath sweep: breath in [0.76, 1.00], exact peak & trough per tier
    let plinthCoord: readonly [number, number] | null = null;
    for (let y = 1; y <= 8 && plinthCoord === null; y += 1) {
      for (let x = 1; x <= 8 && plinthCoord === null; x += 1) {
        if (refIsCourtyardPlinthAnchor(x, y)) {
          plinthCoord = [x, y];
        }
      }
    }
    expect(plinthCoord).not.toBeNull();
    if (plinthCoord === null) return;

    const [ax, ay] = plinthCoord;
    const tierCases = [
      {
        label: 'focal',
        cells: [makeCell(ax, ay, { hasLantern: true })],
        px: undefined,
        py: undefined,
        peakA: 0.8,
        peakB: 0.86,
      },
      {
        label: 'player',
        cells: [makeCell(2, 3, { marker: 'none', isCorridor: false })], // odd parity -> player only
        px: 2,
        py: 3,
        peakA: 0.7,
        peakB: 0.76,
      },
      {
        label: 'ambient',
        cells: [makeCell(ax, ay, { marker: 'none', isCorridor: false })],
        px: undefined,
        py: undefined,
        peakA: 0.62,
        peakB: 0.68,
      },
    ] as const;

    for (const tc of tierCases) {
      let minA = Number.POSITIVE_INFINITY;
      let maxA = 0;
      let minB = Number.POSITIVE_INFINITY;
      let maxB = 0;
      for (let step = 0; step < 92; step += 1) {
        const t = (step / 92) * 4.6;
        const r = createRecorder();
        drawCourtyardHearthGlowOverlay(r.ctx, tc.cells, 0, 0, 48, theme1, t, tc.px, tc.py, 640, 480);
        const fills = r.ops.filter((o) => o.op === 'fill');
        const strokes = r.ops.filter((o) => o.op === 'stroke');
        expect(fills, `${tc.label} t=${t}`).toHaveLength(1);
        expect(strokes, `${tc.label} t=${t}`).toHaveLength(1);
        const aA = fills[0]?.alpha ?? 0;
        const aB = strokes[0]?.alpha ?? 0;
        if (aA < minA) minA = aA;
        if (aA > maxA) maxA = aA;
        if (aB < minB) minB = aB;
        if (aB > maxB) maxB = aB;
      }
      expect(maxA, `${tc.label}: Pass A peak`).toBeCloseTo(tc.peakA, 2);
      expect(minA, `${tc.label}: Pass A trough = 0.76 * peakA`).toBeCloseTo(tc.peakA * 0.76, 2);
      expect(maxB, `${tc.label}: Pass B peak`).toBeCloseTo(tc.peakB, 2);
      expect(minB, `${tc.label}: Pass B trough = 0.76 * peakB`).toBeCloseTo(tc.peakB * 0.76, 2);

      // Verify exact 4.6s periodicity: t = 0.37 === t = 0.37 + 4.6
      const r0 = createRecorder();
      const rP = createRecorder();
      drawCourtyardHearthGlowOverlay(r0.ctx, tc.cells, 0, 0, 48, theme1, 0.37, tc.px, tc.py, 640, 480);
      drawCourtyardHearthGlowOverlay(rP.ctx, tc.cells, 0, 0, 48, theme1, 0.37 + 4.6, tc.px, tc.py, 640, 480);
      expect(rP.ops[0]?.alpha ?? 0).toBeCloseTo(r0.ops[0]?.alpha ?? 0, 6);
      expect(rP.ops[1]?.alpha ?? 0).toBeCloseTo(r0.ops[1]?.alpha ?? 0, 6);
    }
  });

  it('3. enforces wall-sconce S>E>W>N projection, focal/player/plinth priority, >=6 ambient reservation, overflow backfill, corridor exclusion & strict FoW clip', () => {
    const theme1 = FLOOR_THEMES[1];
    const ts = 48;

    // 3a. Wall-sconce projection priority: South > East > West > North
    const sconceCell = makeCell(4, 4, { walkable: false, fog: 'visible', hasLantern: true });
    const projCases: readonly (readonly [string, readonly DungeonRenderCell[], string | null])[] = [
      [
        'S+E+W+N -> South (4,5)',
        [makeCell(4, 3), makeCell(3, 4), makeCell(5, 4), makeCell(4, 5)],
        '4,5',
      ],
      ['E+W+N -> East (5,4)', [makeCell(4, 3), makeCell(3, 4), makeCell(5, 4)], '5,4'],
      ['W+N -> West (3,4)', [makeCell(4, 3), makeCell(3, 4)], '3,4'],
      ['N only -> North (4,3)', [makeCell(4, 3)], '4,3'],
      [
        'explored/hidden adjacent only -> 0',
        [makeCell(4, 5, { fog: 'explored' }), makeCell(5, 4, { fog: 'hidden' })],
        null,
      ],
    ];
    for (const [label, adjCells, expectedKey] of projCases) {
      // Mark adjacent cells as isCorridor: true so ONLY sconce projection can admit them (eliminating plinth interference)
      const corridorAdj = adjCells.map((c) => ({ ...c, isCorridor: true }));
      const rec = createRecorder();
      drawCourtyardHearthGlowOverlay(
        rec.ctx,
        corridorAdj,
        0,
        0,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        640,
        480,
        [sconceCell],
      );
      const fills = rec.ops.filter((o) => o.op === 'fill');
      if (expectedKey === null) {
        expect(fills, label).toHaveLength(0);
      } else {
        expect(fills, label).toHaveLength(1);
        expect(opTileKey(fills[0] as RecordedOp, 0, 0, ts), label).toBe(expectedKey);
        // Must be focal tier (alpha >= 0.80 * 0.76 = 0.608, > ambient peak 0.62 * 0.76)
        expect(fills[0]?.alpha ?? 0, `${label}: focal tier alpha`).toBeGreaterThanOrEqual(0.8 * 0.76 - 1e-6);
      }
    }

    // Non-visible wall sconce (explored/hidden) emits 0
    for (const badFog of ['explored', 'hidden'] as const) {
      const rec = createRecorder();
      drawCourtyardHearthGlowOverlay(
        rec.ctx,
        [makeCell(4, 5, { isCorridor: true })],
        0,
        0,
        ts,
        theme1,
        0.5,
        undefined,
        undefined,
        640,
        480,
        [makeCell(4, 4, { walkable: false, fog: badFog, hasLantern: true })],
      );
      expect(rec.ops, `sconce fog=${badFog} emits 0`).toHaveLength(0);
    }

    // 3b. Corridor exclusion & boss/exit exclusion for Tier 2 ambient plinths
    const plinthCoords: [number, number][] = [];
    for (let y = 1; y <= 10 && plinthCoords.length < 14; y += 1) {
      for (let x = 1; x <= 14 && plinthCoords.length < 14; x += 1) {
        if (refIsCourtyardPlinthAnchor(x, y)) {
          plinthCoords.push([x, y]);
        }
      }
    }
    expect(plinthCoords.length).toBeGreaterThanOrEqual(12);

    const p0 = plinthCoords[0] as [number, number];
    const p1 = plinthCoords[1] as [number, number];
    const p2 = plinthCoords[2] as [number, number];
    const p3 = plinthCoords[3] as [number, number];
    const exclCells: readonly DungeonRenderCell[] = [
      makeCell(p0[0], p0[1], { isCorridor: true }), // corridor -> excluded!
      makeCell(p1[0], p1[1], { isCorridor: false, marker: 'boss' }), // boss -> excluded!
      makeCell(p2[0], p2[1], { isCorridor: false, marker: 'exit' }), // exit -> excluded!
      makeCell(p3[0], p3[1], { isCorridor: false }), // room plinth -> included!
    ];
    const exclRec = createRecorder();
    drawCourtyardHearthGlowOverlay(exclRec.ctx, exclCells, 0, 0, ts, theme1, 0.5, undefined, undefined, 1280, 720);
    expect(new Set(exclRec.ops.filter((o) => o.op === 'fill').map((o) => opTileKey(o, 0, 0, ts)))).toEqual(
      new Set([`${p3[0]},${p3[1]}`]),
    );

    // 3c. Budget & >= 6 ambient reservation: 14 focal emitters + 10 room plinths -> 10 focal + 6 ambient = 16!
    const focalCoords: [number, number][] = [];
    for (let i = 0; i < 14; i += 1) {
      focalCoords.push([1 + i, 12]); // y=12 well separated from plinthCoords (y<=10)
    }
    const reservedRoomCells: DungeonRenderCell[] = [
      ...focalCoords.map(([x, y], idx) =>
        makeCell(x, y, {
          hasLantern: idx % 2 === 0,
          marker: idx % 2 === 1 ? 'vault' : 'none',
          isCorridor: false,
        }),
      ),
      ...plinthCoords.slice(0, 10).map(([x, y]) => makeCell(x, y, { isCorridor: false })),
    ];
    const resRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      resRec.ctx,
      reservedRoomCells,
      0,
      0,
      ts,
      theme1,
      0.5,
      undefined,
      undefined,
      1600,
      900,
    );
    const resFills = resRec.ops.filter((o) => o.op === 'fill');
    expect(resFills, 'strictly capped at MAX_COURTYARD_HEARTH_EMITTERS = 16').toHaveLength(16);
    const resKeys = new Set(resFills.map((o) => opTileKey(o, 0, 0, ts)));
    const focalHitCount = focalCoords.filter(([x, y]) => resKeys.has(`${x},${y}`)).length;
    const plinthHitCount = plinthCoords.slice(0, 10).filter(([x, y]) => resKeys.has(`${x},${y}`)).length;
    expect(focalHitCount, 'pre-ambient cap holds at 10 when >= 6 plinths exist').toBe(10);
    expect(plinthHitCount, '>= 6 slots strictly reserved for room-wide plinth anchors').toBe(6);

    // 3d. Overflow backfill: 14 focal emitters + only 2 room plinths -> 14 focal + 2 ambient = 16!
    const backfillCells: DungeonRenderCell[] = [
      ...focalCoords.map(([x, y], idx) =>
        makeCell(x, y, {
          hasLantern: idx % 2 === 0,
          marker: idx % 2 === 1 ? 'sanctuary' : 'none',
          isCorridor: false,
        }),
      ),
      ...plinthCoords.slice(0, 2).map(([x, y]) => makeCell(x, y, { isCorridor: false })),
    ];
    const bfRec = createRecorder();
    drawCourtyardHearthGlowOverlay(bfRec.ctx, backfillCells, 0, 0, ts, theme1, 0.5, undefined, undefined, 1600, 900);
    const bfFills = bfRec.ops.filter((o) => o.op === 'fill');
    expect(bfFills, 'backfills overflow focal emitters to full 16 budget').toHaveLength(16);
    const bfKeys = new Set(bfFills.map((o) => opTileKey(o, 0, 0, ts)));
    expect(focalCoords.filter(([x, y]) => bfKeys.has(`${x},${y}`)).length).toBe(14);
    expect(plinthCoords.slice(0, 2).filter(([x, y]) => bfKeys.has(`${x},${y}`)).length).toBe(2);

    // 3e. Deduplication across focal + projected sconce + player + plinth + pre-cap off-screen culling
    const dedupCells: readonly DungeonRenderCell[] = [
      // 12 off-screen focal tiles ahead of on-screen tiles -> MUST be culled before cap!
      ...Array.from({ length: 12 }, (_, i) => makeCell(-2 - i, 1, { hasLantern: true })),
      makeCell(p0[0], p0[1], { hasLantern: true, marker: 'entrance' }),
      makeCell(p0[0], p0[1], { marker: 'vault' }), // duplicate coord
    ];
    const dedupRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      dedupRec.ctx,
      dedupCells,
      0,
      0,
      ts,
      theme1,
      0.5,
      p0[0],
      p0[1],
      1280,
      720,
      [makeCell(p0[0], p0[1] - 1, { walkable: false, fog: 'visible', hasLantern: true })],
    );
    expect(dedupRec.ops.filter((o) => o.op === 'fill'), 'deduplicated to 1 emitter & not starved by off-screen tiles').toHaveLength(1);

    // 3f. Strict FoW clip isolation & horizontal run-length merging (never bridges across walls/explored/hidden)
    const clipCells: readonly DungeonRenderCell[] = [
      makeCell(1, 2, { hasLantern: true }),
      makeCell(2, 2, { hasLantern: true }), // contiguous with (1,2) -> merges into 2*ts run!
      makeCell(3, 2, { walkable: false, fog: 'visible' }), // wall gap!
      makeCell(4, 2, { hasLantern: true }),
      makeCell(5, 2, { walkable: true, fog: 'explored', hasLantern: true }), // explored -> excluded!
      makeCell(6, 2, { walkable: true, fog: 'hidden', hasLantern: true }), // hidden -> excluded!
    ];
    const clipRec = createRecorder();
    drawCourtyardHearthGlowOverlay(clipRec.ctx, clipCells, 10, 20, ts, theme1, 0.5, undefined, undefined, 800, 600);
    expect(clipRec.counts.clip).toBe(1);
    const clipRects = clipRec.clips[0]?.rects ?? [];
    // (1,2)+(2,2) merged into 1 rect of width 2*ts; (4,2) separate rect of width 1*ts -> 2 rects total!
    expect(clipRects).toEqual([
      { x: 10 + 1 * ts, y: 20 + 2 * ts, w: 2 * ts, h: ts },
      { x: 10 + 4 * ts, y: 20 + 2 * ts, w: 1 * ts, h: ts },
    ]);
    const coveredKeys = expandRectsToTileKeys(clipRects, 10, 20, ts);
    expect(coveredKeys).toEqual(new Set(['1,2', '2,2', '4,2']));
  });

  it('4. guarantees strictly disjoint Pass A/B geometry, corner-clasp LOD & clearance, and strict tile-interior bounds across ts = 12, 16, 24, 40, 48, 64', () => {
    const theme1 = FLOOR_THEMES[1];
    const gx = 3;
    const gy = 2;
    const originX = 17;
    const originY = 29;
    const cell = makeCell(gx, gy, { hasLantern: true });

    for (const ts of [12, 16, 24, 40, 48, 64] as const) {
      const tx = originX + gx * ts;
      const ty = originY + gy * ts;
      const cx = tx + ts * 0.5;
      const cy = ty + ts * 0.5;
      const rec = createRecorder({ initialLineDash: [5, 3] });
      drawCourtyardHearthGlowOverlay(rec.ctx, [cell], originX, originY, ts, theme1, 0.72, undefined, undefined, 1280, 720);

      expect(rec.getSaveDepth(), `ts=${ts}: saveDepth`).toBe(0);
      expect(rec.counts.arc, `ts=${ts}: 0 arcs`).toBe(0);
      expect(rec.nonFiniteCalls, `ts=${ts}: finite`).toEqual([]);

      const passA = rec.ops.find((o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH);
      const passB = rec.ops.find((o) => o.op === 'stroke' && o.style === COURTYARD_HEARTH_BRONZE_FILLET);
      expect(passA, `ts=${ts}: Pass A emitted`).toBeDefined();
      expect(passB, `ts=${ts}: Pass B emitted`).toBeDefined();
      if (passA === undefined || passB === undefined) continue;

      // Pass A: single closed 8-vertex chamfered octagon (halfExtentA = 0.30*ts, chamferA = 0.30*halfExtentA)
      expect(passA.subPaths, `ts=${ts}: Pass A has 1 subpath`).toHaveLength(1);
      expect(passA.subPaths[0]?.closed, `ts=${ts}: Pass A closed`).toBe(true);
      expect(passA.subPaths[0]?.points, `ts=${ts}: Pass A has 8 octagon vertices`).toHaveLength(8);
      const halfA = 0.3 * ts;
      expect(passA.bounds?.minX ?? 0).toBeCloseTo(cx - halfA, 5);
      expect(passA.bounds?.maxX ?? 0).toBeCloseTo(cx + halfA, 5);
      expect(passA.bounds?.minY ?? 0).toBeCloseTo(cy - halfA, 5);
      expect(passA.bounds?.maxY ?? 0).toBeCloseTo(cy + halfA, 5);

      // Pass B: outer chamfered octagonal ring + 4 diagonal corner clasps when ts >= 24
      const expectedLw = Math.max(1.0, (1.45 * ts) / 48);
      expect(passB.lineWidth, `ts=${ts}: Pass B lineWidth`).toBeCloseTo(expectedLw, 5);
      expect(passB.lineCap, `ts=${ts}: butt cap`).toBe('butt');
      expect(passB.lineJoin, `ts=${ts}: miter join`).toBe('miter');
      expect(passB.lineDash, `ts=${ts}: solid dash`).toEqual([]);

      const expectedSubPaths = ts >= 24 ? 5 : 1;
      expect(passB.subPaths, `ts=${ts}: Pass B subpaths (1 ring + ${ts >= 24 ? 4 : 0} clasps)`).toHaveLength(
        expectedSubPaths,
      );
      const ringSp = passB.subPaths[0];
      expect(ringSp?.closed, `ts=${ts}: outer ring closed`).toBe(true);
      expect(ringSp?.points, `ts=${ts}: outer ring 8 vertices`).toHaveLength(8);

      const halfB = 0.4 * ts;
      const halfLw = expectedLw * 0.5;
      // Disjoint check along flat faces & diagonal chamfers: >= 0.70px gap
      const flatGap = halfB - halfLw - halfA;
      expect(flatGap, `ts=${ts}: Pass A-B flat gap >= 0.70px`).toBeGreaterThanOrEqual(0.7 - 1e-6);
      const diagPerpA = (1.7 * halfA) / Math.SQRT2;
      const diagPerpB = (1.7 * halfB) / Math.SQRT2;
      const diagGap = diagPerpB - halfLw - diagPerpA;
      expect(diagGap, `ts=${ts}: Pass A-B diagonal gap >= 0.70px`).toBeGreaterThanOrEqual(0.7 - 1e-6);

      // Outer ring strictly inside tile bounds (>= 0.43px margin)
      const ringOuterMargin = ts * 0.5 - (halfB + halfLw);
      expect(ringOuterMargin, `ts=${ts}: outer ring margin >= 0.43px`).toBeGreaterThanOrEqual(0.43);

      // Corner clasps (ts >= 24): exact coordinates, clearance from outer ring, strict interior bounds
      if (ts >= 24) {
        const claspIn = 0.375 * ts;
        const claspOut = 0.435 * ts;
        const claspPerpInner = claspIn * Math.SQRT2;
        const exactClaspGap = claspPerpInner - (diagPerpB + halfLw);
        const conservativeClaspGap = claspPerpInner - (diagPerpB + expectedLw);
        expect(exactClaspGap, `ts=${ts}: exact clasp-to-ring gap > 0.65px`).toBeGreaterThan(0.65);
        expect(conservativeClaspGap, `ts=${ts}: conservative clasp-to-ring gap >= 0.18px`).toBeGreaterThanOrEqual(0.18);

        const claspSpList = passB.subPaths.slice(1);
        expect(claspSpList).toHaveLength(4);
        const seenQuadrants = new Set<string>();
        for (const sp of claspSpList) {
          expect(sp.closed).toBe(false);
          expect(sp.points).toHaveLength(2);
          const p0 = sp.points[0] as Point2D;
          const p1 = sp.points[1] as Point2D;
          expect(Math.abs(p0.x - cx)).toBeCloseTo(claspIn, 5);
          expect(Math.abs(p0.y - cy)).toBeCloseTo(claspIn, 5);
          expect(Math.abs(p1.x - cx)).toBeCloseTo(claspOut, 5);
          expect(Math.abs(p1.y - cy)).toBeCloseTo(claspOut, 5);
          seenQuadrants.add(`${Math.sign(p1.x - cx)},${Math.sign(p1.y - cy)}`);
        }
        expect(seenQuadrants).toEqual(new Set(['1,-1', '1,1', '-1,1', '-1,-1']));

        // Clasp stroked outer corner stays strictly inside tile bounds (>= 0.43px margin)
        const claspOuterExtent = claspOut + halfLw / Math.SQRT2;
        const claspMargin = ts * 0.5 - claspOuterExtent;
        expect(claspMargin, `ts=${ts}: clasp tile-edge margin >= 0.43px`).toBeGreaterThanOrEqual(0.43);
      }

      // Every recorded vertex + stroke half-width stays strictly inside [tx, tx+ts] x [ty, ty+ts]
      const bnd = passB.bounds;
      expect(bnd).not.toBeNull();
      if (bnd !== null) {
        expect(bnd.minX - halfLw, `ts=${ts}: minX inside tile`).toBeGreaterThanOrEqual(tx + 0.43);
        expect(bnd.maxX + halfLw, `ts=${ts}: maxX inside tile`).toBeLessThanOrEqual(tx + ts - 0.43);
        expect(bnd.minY - halfLw, `ts=${ts}: minY inside tile`).toBeGreaterThanOrEqual(ty + 0.43);
        expect(bnd.maxY + halfLw, `ts=${ts}: maxY inside tile`).toBeLessThanOrEqual(ty + ts - 0.43);
      }
    }
  });

  it('5. passes full 1F photometry: solo over 6 surfaces (maxL <= 0.022, minCR >= 4.5:1 across 19 FGs x Normal+Machado P/D/T), Pass 2c stacked, Pass 3 peak 0.209 anti-inversion, and warm R-B flip', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const washRgb = hexToRgb(COURTYARD_HEARTH_AMBER_WASH);
    const filletRgb = hexToRgb(COURTYARD_HEARTH_BRONZE_FILLET);
    const amberRgb = hexToRgb(p1.lanternCorePrimary);
    const floorBaseRgb = hexToRgb(p1.floorBase);
    const floorWashRgb = hexToRgb(p1.floorWash);
    const inkDeepRgb = hexToRgb(p1.wallShadowInk);
    const amberMutedRgb = hexToRgb(p1.lanternCoreMuted);
    const wallCapRgb = hexToRgb(p1.wallCap);

    // 6 1F courtyard floor substrates
    const surfaces: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['socketBed', blendRgb(inkDeepRgb, floorBaseRgb, 0.72)],
      ['plinthSeat', blendRgb(inkDeepRgb, floorBaseRgb, 0.52)],
      ['plinthPlaque', blendRgb(inkDeepRgb, floorBaseRgb, 0.42)],
      ['plinthInlayOverWash', blendRgb(amberMutedRgb, floorWashRgb, 0.07)],
    ];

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

    // 5a. Solo Pass 2a-courtyard peak alphas over all 6 1F surfaces: maxL <= 0.022 & minCR >= 4.5:1 (Normal + P/D/T)
    let maxSoloL = 0;
    let minSoloCr = Number.POSITIVE_INFINITY;
    for (const [sName, sRgb] of surfaces) {
      for (const [pLabel, pRgb, alpha] of [
        ['PassA#301600@0.80', washRgb, 0.8],
        ['PassB#381900@0.86', filletRgb, 0.86],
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
    expect(minSoloCr).toBeGreaterThanOrEqual(5.0);

    // 5b. Warm amber chromatic flip over cool-blue 1F floorWash (#192238, R-B = -31)
    expect(floorWashRgb.r - floorWashRgb.b).toBe(-31);
    const warmFocalWash = blendRgb(washRgb, floorWashRgb, 0.8);
    const warmAmbientWash = blendRgb(washRgb, floorWashRgb, 0.62);
    const warmFocalFillet = blendRgb(filletRgb, floorWashRgb, 0.86);
    expect(warmFocalWash.r - warmFocalWash.b, 'focal wash flips cool-blue to warm amber').toBeGreaterThan(30);
    expect(warmAmbientWash.r - warmAmbientWash.b, 'ambient wash flips cool-blue to warm amber').toBeGreaterThan(15);
    expect(warmFocalFillet.r - warmFocalFillet.b, 'focal fillet flips cool-blue to warm bronze').toBeGreaterThan(40);

    // 5c. Stacked with Pass 2c courtyard motes:
    //     - Ambient mote halo (#E2A44F @ 0.048): maxL <= 0.022 & minCR >= 4.5:1 across all 19 FGs x Normal+P/D/T
    //     - Focal mote halo (#E2A44F @ 0.115): maxL <= 0.032 and strictly <= baseline floorWash + focalMote on floorBase/floorWash
    const baselineFocalMoteLum = rgbLuminance(blendRgb(amberRgb, floorWashRgb, 0.115));
    for (const [sName, sRgb] of surfaces) {
      for (const [pLabel, pRgb, alpha] of [
        ['PassA@0.80', washRgb, 0.8],
        ['PassB@0.86', filletRgb, 0.86],
      ] as const) {
        const hearthBase = blendRgb(pRgb, sRgb, alpha);

        const stackedAmbient = blendRgb(amberRgb, hearthBase, 0.048);
        const stackedAmbientLum = rgbLuminance(stackedAmbient);
        expect(
          stackedAmbientLum,
          `${sName}+${pLabel}+moteAmbient@0.048 L <= 0.022`,
        ).toBeLessThanOrEqual(0.022);
        for (const [fgName, fgHex] of fgTokens) {
          const fgRgb = hexToRgb(fgHex);
          expect(
            lumContrast(rgbLuminance(fgRgb), stackedAmbientLum),
            `${fgName} vs ${sName}+${pLabel}+moteAmbient [Normal] >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const [cvdName, mat] of CVD_MATRICES) {
            expect(
              lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(stackedAmbient, mat)),
              `${fgName} vs ${sName}+${pLabel}+moteAmbient [${cvdName}] >= 4.5:1`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }

        const stackedFocal = blendRgb(amberRgb, hearthBase, 0.115);
        const stackedFocalLum = rgbLuminance(stackedFocal);
        expect(
          stackedFocalLum,
          `${sName}+${pLabel}+moteFocal@0.115 L <= 0.032`,
        ).toBeLessThanOrEqual(0.032);
        if (sName === 'floorBase' || sName === 'floorWash') {
          expect(stackedFocalLum).toBeLessThan(baselineFocalMoteLum);
        }
      }
    }

    // 5d. Pass 3 additive peak 0.209 anti-inversion: strictly < L(litWallCap) = 0.06143
    const litWallCapLum = rgbLuminance(addLightRgb(wallCapRgb, amberRgb, 0.209 * 0.34));
    expect(litWallCapLum).toBeCloseTo(0.06143, 4);
    for (const [pLabel, pRgb, alpha] of [
      ['PassA@0.80', washRgb, 0.8],
      ['PassB@0.86', filletRgb, 0.86],
    ] as const) {
      const litFloor = addLightRgb(blendRgb(pRgb, floorWashRgb, alpha), amberRgb, 0.209);
      const litFloorLum = rgbLuminance(litFloor);
      expect(
        litFloorLum,
        `Pass3@0.209 over floorWash+${pLabel} L=${litFloorLum.toFixed(5)} < L(litWallCap)=${litWallCapLum.toFixed(5)}`,
      ).toBeLessThan(litWallCapLum);
    }
  });

  it('6. enforces 1F static floor seal Z-order parity (visible 1x in Pass 2b AFTER Pass 2a-courtyard, explored in StaticDungeonCache), 0 steady-state rebakes & incremental-vs-cold parity', () => {
    const width = 7;
    const height = 5;
    const build1fCells = (eastFog: FogState, vaultFog: FogState): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const borderWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          if (x === 2 && y === 1) {
            marker = 'vault';
            fog = vaultFog;
          } else if (x === 3 && y === 1) {
            marker = 'none';
            fog = eastFog;
          } else if (x === 4 && y === 1) {
            marker = 'sanctuary';
            fog = 'explored';
          } else if (x === 5 && y === 1) {
            marker = 'boss';
            fog = 'visible';
          }
          cells.push(
            makeCell(x, y, {
              walkable: !borderWall,
              fog,
              marker,
              hasLantern: x === 2 && y === 0,
              isCorridor: false,
            }),
          );
        }
      }
      return cells;
    };

    const vpTileSize = Math.max(
      48,
      Math.min(
        64,
        Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height)),
      ),
    );
    const ringR = vpTileSize * 0.34;
    const p1 = FLOOR_THEMES[1].palette;
    const wellStyle = withAlpha(p1.abyssBg, 0.34);
    const grooveStyle = withAlpha(p1.abyssBg, 0.72);

    const expectVisibleVaultOnceAfterHearthAndBeforeMotes = (
      rec: RecorderHandle,
      camX: number,
      camY: number,
      label: string,
    ): void => {
      const originX = Math.round(VIEWPORT.width * 0.5 - (camX + 0.5) * vpTileSize);
      const originY = Math.round(VIEWPORT.height * 0.5 - (camY + 0.5) * vpTileSize);
      const cx = originX + 2.5 * vpTileSize;
      const cy = originY + 1.5 * vpTileSize;

      const staticBlits = rec.ops.filter((o) => o.op === 'drawImage');
      expect(staticBlits.length, `${label}: static cache blit`).toBeGreaterThanOrEqual(1);
      const firstBlitSeq = staticBlits[0]?.seq ?? -1;

      const hearthOps = rec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH) ||
          (o.op === 'stroke' && o.style === COURTYARD_HEARTH_BRONZE_FILLET),
      );
      expect(hearthOps.length, `${label}: Pass 2a-courtyard hearth ops emitted`).toBeGreaterThan(0);
      const firstHearthSeq = Math.min(...hearthOps.map((o) => o.seq));
      const lastHearthSeq = Math.max(...hearthOps.map((o) => o.seq));
      expect(firstHearthSeq, `${label}: Pass 2a-courtyard paints AFTER static blit`).toBeGreaterThan(
        firstBlitSeq,
      );

      const vaultWells = rec.ops.filter(
        (o) =>
          o.op === 'fill' &&
          o.style === wellStyle &&
          o.arcs.some(
            (a) =>
              Math.abs(a.x - cx) < 0.6 &&
              Math.abs(a.y - cy) < 0.6 &&
              Math.abs(a.r - ringR) < 0.6,
          ),
      );
      const vaultGrooves = rec.ops.filter(
        (o) =>
          o.op === 'stroke' &&
          o.style === grooveStyle &&
          o.arcs.some(
            (a) =>
              Math.abs(a.x - cx) < 0.6 &&
              Math.abs(a.y - cy) < 0.6 &&
              Math.abs(a.r - ringR) < 0.6,
          ),
      );
      expect(vaultWells, `${label}: visible 1F vault well paints strictly 1x in Pass 2b`).toHaveLength(1);
      expect(vaultGrooves, `${label}: visible 1F vault groove paints strictly 1x in Pass 2b`).toHaveLength(1);
      expect(
        vaultWells[0]?.seq ?? -1,
        `${label}: visible 1F vault well paints strictly AFTER Pass 2a-courtyard`,
      ).toBeGreaterThan(lastHearthSeq);
      expect(
        vaultGrooves[0]?.seq ?? -1,
        `${label}: visible 1F vault groove paints strictly AFTER Pass 2a-courtyard`,
      ).toBeGreaterThan(lastHearthSeq);

      // Pass 2c courtyard mote cores paint strictly AFTER Pass 2b static floor seals
      const moteCores = rec.ops.filter(
        (o) =>
          o.op === 'fill' &&
          o.style === p1.lanternCoreBright &&
          o.arcs.length === 1 &&
          (o.arcs[0]?.r ?? 99) <= 2.5,
      );
      expect(moteCores.length, `${label}: Pass 2c courtyard motes emitted`).toBeGreaterThan(0);
      expect(
        Math.min(...moteCores.map((o) => o.seq)),
        `${label}: Pass 2c motes paint strictly AFTER Pass 2b vault seal`,
      ).toBeGreaterThan(vaultGrooves[0]?.seq ?? -1);
    };

    activeDom = installSpyDom();
    const vpRec = createRecorder();
    const view1: DungeonRenderView = {
      width,
      height,
      floor: 1,
      playerX: 1,
      playerY: 1,
      cells: build1fCells('hidden', 'visible'),
    };

    // Frame 1: Cold StaticDungeonCache bakes ONLY explored 'sanctuary' (1 well; visible 'vault' & 'boss' deferred)
    drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.35, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticCanvas();
    expect(staticCanvas, 'StaticDungeonCache canvas created').toBeDefined();
    if (staticCanvas === undefined) return;

    const bakedWells = staticCanvas.rec.ops.filter(
      (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
    );
    expect(bakedWells, 'StaticDungeonCache bakes ONLY explored sanctuary (1 well)').toHaveLength(1);
    expect(bakedWells[0]?.alpha ?? 0, 'explored sanctuary baked at 0.78 alpha').toBeCloseTo(0.78, 5);
    expectVisibleVaultOnceAfterHearthAndBeforeMotes(vpRec, 1, 1, 'Frame 1 cold build');

    // Frames 2..5: Steady-state animation incurs 0 static rebakes & 0 WITH_ALPHA_CACHE churn
    staticCanvas.rec.reset();
    let baselineRgba: string[] | null = null;
    for (let f = 2; f <= 5; f += 1) {
      vpRec.reset();
      drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, f * 0.4, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      expectVisibleVaultOnceAfterHearthAndBeforeMotes(vpRec, 1, 1, `Steady Frame ${f}`);
      const rgba = extractUniqueRgba(vpRec.styles);
      if (baselineRgba === null) {
        baselineRgba = rgba;
      } else {
        expect(rgba, `Steady Frame ${f}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
      }
    }
    expect(staticCanvas.rec.ops, 'steady-state 1F frames incur 0 static rebake ops').toHaveLength(0);

    // Frame 6: Incremental dirty patch ('hidden' -> 'visible' on (3,1)) repaints ONLY explored sanctuary in static cache
    staticCanvas.rec.reset();
    vpRec.reset();
    const view2: DungeonRenderView = { ...view1, cells: build1fCells('visible', 'visible') };
    drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 1.8, {
      skipPlayerToken: true,
    });
    const patchedWells = staticCanvas.rec.ops.filter(
      (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
    );
    expect(patchedWells, 'incremental patch repaints ONLY explored sanctuary (1 well)').toHaveLength(1);
    expectVisibleVaultOnceAfterHearthAndBeforeMotes(vpRec, 1, 1, 'Frame 6 incremental dirty patch');

    // Frame 7: visible -> explored transition on (2,1) vault bakes into StaticDungeonCache at 0.78 alpha & 0 Pass 2b draws
    staticCanvas.rec.reset();
    vpRec.reset();
    const view3Explored: DungeonRenderView = { ...view2, cells: build1fCells('visible', 'explored') };
    drawDungeonViewport(vpRec.ctx, view3Explored, VIEWPORT.width, VIEWPORT.height, 2.1, {
      skipPlayerToken: true,
    });
    const expVaultStaticWells = staticCanvas.rec.ops.filter(
      (o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0,
    );
    expect(expVaultStaticWells, 'visible->explored vault baked into static cache').toHaveLength(1);
    expect(expVaultStaticWells[0]?.alpha ?? 0).toBeCloseTo(0.78, 5);
    const originX1 = Math.round(VIEWPORT.width * 0.5 - 1.5 * vpTileSize);
    const originY1 = Math.round(VIEWPORT.height * 0.5 - 1.5 * vpTileSize);
    const dynExpVaultWells = vpRec.ops.filter(
      (o) =>
        o.op === 'fill' &&
        o.style === wellStyle &&
        o.arcs.some(
          (a) =>
            Math.abs(a.x - (originX1 + 2.5 * vpTileSize)) < 0.6 &&
            Math.abs(a.y - (originY1 + 1.5 * vpTileSize)) < 0.6,
        ),
    );
    expect(dynExpVaultWells, 'explored vault emits 0 dynamic Pass 2b wells').toHaveLength(0);

    // Frame 8: explored -> visible transition restores 1x Pass 2b vault strictly AFTER Pass 2a-courtyard (matches cold build)
    staticCanvas.rec.reset();
    vpRec.reset();
    drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 2.4, {
      skipPlayerToken: true,
    });
    expect(
      staticCanvas.rec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle && o.arcs.length > 0),
      'explored->visible transition omits vault from static cache',
    ).toHaveLength(0);
    expectVisibleVaultOnceAfterHearthAndBeforeMotes(vpRec, 1, 1, 'Frame 8 explored->visible parity');

    // Cold build parity check at identical view2 & t=2.4
    const incHearthCount = vpRec.ops.filter(
      (o) => o.style === COURTYARD_HEARTH_AMBER_WASH || o.style === COURTYARD_HEARTH_BRONZE_FILLET,
    ).length;
    disposeTileCaches();
    const coldRec = createRecorder();
    drawDungeonViewport(coldRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 2.4, {
      skipPlayerToken: true,
    });
    const coldHearthCount = coldRec.ops.filter(
      (o) => o.style === COURTYARD_HEARTH_AMBER_WASH || o.style === COURTYARD_HEARTH_BRONZE_FILLET,
    ).length;
    expect(incHearthCount, 'incremental vs cold build hearth op count parity').toBe(coldHearthCount);

    // releaseTileFloorCache / disposeTileCaches clears scratch cleanly and follow-up still renders
    releaseTileFloorCache();
    disposeTileCaches();
    const postDisposeRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      postDisposeRec.ctx,
      [makeCell(2, 2, { hasLantern: true })],
      0,
      0,
      48,
      FLOOR_THEMES[1],
      0.5,
      undefined,
      undefined,
      640,
      480,
    );
    expect(postDisposeRec.counts.fill).toBe(1);
    expect(postDisposeRec.counts.stroke).toBe(1);

    // [P2-1 / Block 4] Direct drawStaticDungeonPass(..., 1) default unchanged (deferOverlayFloorSeals = false):
    // still bakes visible 1F static floor seals (vault) directly alongside explored static seals (sanctuary).
    const directCells = build1fCells('visible', 'visible');
    const directRec = createRecorder();
    drawStaticDungeonPass(
      directRec.ctx,
      directCells,
      directCells,
      width,
      height,
      null,
      0,
      0,
      vpTileSize,
      1,
    );
    expect(directRec.getSaveDepth()).toBe(0);
    expect(directRec.nonFiniteCalls).toEqual([]);
    const directVaultCx = 2.5 * vpTileSize;
    const directVaultCy = 1.5 * vpTileSize;
    const directVaultWells = directRec.ops.filter(
      (o) =>
        o.op === 'fill' &&
        o.style === wellStyle &&
        o.arcs.some(
          (a) =>
            Math.abs(a.x - directVaultCx) < 0.6 &&
            Math.abs(a.y - directVaultCy) < 0.6 &&
            Math.abs(a.r - ringR) < 0.6,
        ),
    );
    const directVaultGrooves = directRec.ops.filter(
      (o) =>
        o.op === 'stroke' &&
        o.style === grooveStyle &&
        o.arcs.some(
          (a) =>
            Math.abs(a.x - directVaultCx) < 0.6 &&
            Math.abs(a.y - directVaultCy) < 0.6 &&
            Math.abs(a.r - ringR) < 0.6,
        ),
    );
    expect(directVaultWells, 'direct drawStaticDungeonPass(..., 1) bakes visible 1F vault well directly').toHaveLength(1);
    expect(directVaultWells[0]?.alpha ?? 0, 'visible 1F vault baked at full alpha 1').toBeCloseTo(1, 5);
    expect(directVaultGrooves, 'direct drawStaticDungeonPass(..., 1) bakes visible 1F vault groove directly').toHaveLength(1);

    const directSanctuaryCx = 4.5 * vpTileSize;
    const directSanctuaryCy = 1.5 * vpTileSize;
    const directSanctuaryWells = directRec.ops.filter(
      (o) =>
        o.op === 'fill' &&
        o.style === wellStyle &&
        o.arcs.some(
          (a) =>
            Math.abs(a.x - directSanctuaryCx) < 0.6 &&
            Math.abs(a.y - directSanctuaryCy) < 0.6 &&
            Math.abs(a.r - ringR) < 0.6,
        ),
    );
    expect(directSanctuaryWells, 'direct drawStaticDungeonPass(..., 1) also bakes explored 1F sanctuary').toHaveLength(1);
    expect(directSanctuaryWells[0]?.alpha ?? 0).toBeCloseTo(0.78, 5);
  });

  it('7. passes static redlines & zero-alloc scan on drawCourtyardHearthGlowOverlay and this test file (BAD_COUNTS: 0)', () => {
    const tilesSrc = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(resolve('tests/world-1f-courtyard-hearth-glow.test.ts'), 'utf8');

    const fnStart = tilesSrc.indexOf('export function drawCourtyardHearthGlowOverlay(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = tilesSrc.indexOf('export function drawCourtyardLanternMotesOverlay(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBlock = tilesSrc.slice(fnStart, fnEnd);
    const fnCode = fnBlock.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;

    // Redlines on drawCourtyardHearthGlowOverlay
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

    // Zero per-frame heap allocations inside drawCourtyardHearthGlowOverlay body
    const fnBodyStart = fnCode.indexOf('{');
    expect(fnBodyStart).toBeGreaterThan(-1);
    const fnBody = fnCode.slice(fnBodyStart);
    expect(fnBody).not.toMatch(/\bnew\s+(Array|Set|Map|Float32Array|Float64Array|Int32Array)\b/);
    expect(fnBody).not.toContain('[]');
    expect(fnBody).not.toContain('{}');

    // Scratch arrays cleared in releaseTileFloorCache (invoked by disposeTileCaches)
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const disposeStart = tilesSrc.indexOf('export function disposeTileCaches(');
    expect(releaseStart).toBeGreaterThan(-1);
    expect(disposeStart).toBeGreaterThan(releaseStart);
    const releaseBlock = tilesSrc.slice(releaseStart, disposeStart);
    expect(releaseBlock).toContain('SCRATCH_COURTYARD_HEARTH_EMITTERS.length = 0');
    expect(releaseBlock).toContain('SCRATCH_COURTYARD_HEARTH_OVERFLOW.length = 0');
    expect(releaseBlock).toContain('SCRATCH_COURTYARD_HEARTH_DRAWS.length = 0');
    expect(releaseBlock).toContain('SCRATCH_COURTYARD_HEARTH_CLIP_CELLS.length = 0');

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
