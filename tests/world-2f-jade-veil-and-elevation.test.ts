import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  CHAMBER_FRAMING_PIGMENTS,
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  EXPLORED_FLOOR_FOG_ALPHA,
  STELE_JADE_VEIL_COLD,
  STELE_JADE_VEIL_WARM_OASIS,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  drawSteleCloisterJadeVeilOverlay,
  releaseTileFloorCache,
  type CourtyardHearthRenderItem,
  type CourtyardHearthRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
  type SteleBrazierRenderState,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

// =============================================================================
// Photometry, CIELAB & Machado 2009 Severity-1.0 CVD Simulation Utilities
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

const MACHADO_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

const ALL_19_FOREGROUNDS_2F: readonly (readonly [string, Rgb])[] = [
  ['textPrimary', hexToRgb(PALETTE.textPrimary)],
  ['textSecondary', hexToRgb(PALETTE.textSecondary)],
  ['textMuted', hexToRgb(PALETTE.textMuted)],
  ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
  ['amberBright', hexToRgb(PALETTE.amberBright)],
  ['allyTeal', hexToRgb(PALETTE.allyTeal)],
  ['foeOchre', hexToRgb(PALETTE.foeOchre)],
  ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
  ['jadeBright', hexToRgb(PALETTE.jadeBright)],
  ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
  ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
  ['clanEcho', hexToRgb(PALETTE.clanEcho)],
  ['clanEmber', hexToRgb(PALETTE.clanEmber)],
  ['wallRimColor', hexToRgb(FLOOR_THEMES[2].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
];

const ALL_19_FOREGROUNDS_1F: readonly (readonly [string, Rgb])[] = [
  ['textPrimary', hexToRgb(PALETTE.textPrimary)],
  ['textSecondary', hexToRgb(PALETTE.textSecondary)],
  ['textMuted', hexToRgb(PALETTE.textMuted)],
  ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
  ['amberBright', hexToRgb(PALETTE.amberBright)],
  ['allyTeal', hexToRgb(PALETTE.allyTeal)],
  ['foeOchre', hexToRgb(PALETTE.foeOchre)],
  ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
  ['jadeBright', hexToRgb(PALETTE.jadeBright)],
  ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
  ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
  ['clanEcho', hexToRgb(PALETTE.clanEcho)],
  ['clanEmber', hexToRgb(PALETTE.clanEmber)],
  ['wallRimColor', hexToRgb(FLOOR_THEMES[1].palette.wallRimColor)],
  ['elMetal', hexToRgb(PALETTE.elMetal)],
  ['elWood', hexToRgb(PALETTE.elWood)],
  ['elWater', hexToRgb(PALETTE.elWater)],
  ['elFire', hexToRgb(PALETTE.elFire)],
  ['elEarth', hexToRgb(PALETTE.elEarth)],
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

function rgbToLab(rgb: Rgb): { readonly L: number; readonly a: number; readonly b: number } {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

function deltaERgb(a: Rgb, b: Rgb): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la.L - lb.L, la.a - lb.a, la.b - lb.b);
}

// =============================================================================
// Headless Canvas2D Recorder & Spy DOM
// =============================================================================

type HostileAlphaMode = 'readonly-getter' | 'throwing-getter-and-setter' | 'throwing-setter-only';

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lineWidth: number;
  readonly style: string;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly halfLw: number;
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly alpha: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
  readonly alpha: number;
  readonly seq: number;
}

interface RecordedOp {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'drawImage' | 'clip';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly lineWidth: number;
  readonly pointCount: number;
  readonly arcRadius?: number;
  readonly arcX?: number;
  readonly arcY?: number;
  readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly minX?: number;
  readonly maxX?: number;
  readonly minY?: number;
  readonly maxY?: number;
}

interface RecorderOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileAlphaMode;
  readonly throwOnFillRectIndex?: number;
  readonly omitDrawImage?: boolean;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly segs: RecordedSeg[];
  readonly arcs: RecordedArc[];
  readonly rects: RecordedRect[];
  readonly styles: string[];
  readonly fillStyleWrites: string[];
  readonly strokeStyleWrites: string[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly getAlpha: () => number;
  readonly arcCallCount: () => number;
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
  readonly restore: () => void;
}

function createRecorder(opts: RecorderOptions = {}): RecorderHandle {
  const initialAlpha = opts.initialAlpha ?? 1;
  const nonSnapshotting = opts.nonSnapshottingSaveRestore ?? false;
  const hostileMode = opts.hostileMode;
  const throwOnFillRectIndex = opts.throwOnFillRectIndex;

  const ops: RecordedOp[] = [];
  const segs: RecordedSeg[] = [];
  const arcs: RecordedArc[] = [];
  const rects: RecordedRect[] = [];
  const styles: string[] = [];
  const fillStyleWrites: string[] = [];
  const strokeStyleWrites: string[] = [];
  const nonFiniteCalls: string[] = [];

  interface Snap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alphaVal: number;
    compositeOp: GlobalCompositeOperation;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }

  let seq = 0;
  let saveDepth = 0;
  let fillRectCounter = 0;
  let arcCalls = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let alphaVal = initialAlpha;
  let compositeOp: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: Snap[] = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingArcs: Array<{
    x: number;
    y: number;
    rx: number;
    ry: number;
    startAngle: number;
    endAngle: number;
  }> = [];
  let pendingPts: Array<readonly [number, number]> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.join(',')})`);
        return;
      }
    }
  };

  const fmtStyle = (v: unknown): string => (typeof v === 'string' ? v : '<grad>');

  const computePendingBounds = (): {
    minX?: number;
    maxX?: number;
    minY?: number;
    maxY?: number;
  } => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const [px, py] of pendingPts) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    for (const a of pendingArcs) {
      if (a.x - a.rx < minX) minX = a.x - a.rx;
      if (a.x + a.rx > maxX) maxX = a.x + a.rx;
      if (a.y - a.ry < minY) minY = a.y - a.ry;
      if (a.y + a.ry > maxY) maxY = a.y + a.ry;
    }
    if (!Number.isFinite(minX)) return {};
    return { minX, maxX, minY, maxY };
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
      if (!nonSnapshotting) {
        stack.push({
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          alphaVal,
          compositeOp,
          tx,
          ty,
          sx,
          sy,
        });
      }
    },
    restore(): void {
      saveDepth -= 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
          alphaVal = snap.alphaVal;
          compositeOp = snap.compositeOp;
          tx = snap.tx;
          ty = snap.ty;
          sx = snap.sx;
          sy = snap.sy;
        }
      }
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
    setLineDash(): void {},
    beginPath(): void {
      pendingSegs = [];
      pendingArcs = [];
      pendingPts = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      subStart = [wx, wy];
      curPt = [wx, wy];
      pendingPts.push([wx, wy]);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      } else {
        subStart = [wx, wy];
      }
      curPt = [wx, wy];
      pendingPts.push([wx, wy]);
    },
    closePath(): void {
      if (curPt !== null && subStart !== null) {
        if (Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6) {
          pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
        }
        curPt = subStart;
      }
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      pendingPts.push([tx + cpx * sx, ty + cpy * sy], [wx, wy]);
      curPt = [wx, wy];
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      arcCalls += 1;
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        rx: Math.abs(r * sx),
        ry: Math.abs(r * sy),
        startAngle,
        endAngle,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
    },
    clip(): void {
      seq += 1;
      ops.push({
        seq,
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        compositeOp,
        lineWidth,
        pointCount: 0,
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      const idx = fillRectCounter;
      fillRectCounter += 1;
      if (throwOnFillRectIndex !== undefined && idx === throwOnFillRectIndex) {
        throw new Error(`simulated fillRect failure at #${idx}`);
      }
      checkFinite('fillRect', [x, y, w, h]);
      const style = fmtStyle(fillStyle);
      styles.push(style);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      const ww = w * sx;
      const wh = h * sy;
      seq += 1;
      rects.push({ x: wx, y: wy, w: ww, h: wh, style, alpha: alphaVal, seq });
      ops.push({
        seq,
        op: 'fillRect',
        style,
        alpha: alphaVal,
        compositeOp,
        lineWidth: 0,
        pointCount: 0,
        rect: { x: wx, y: wy, w: ww, h: wh },
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    fill(): void {
      const style = fmtStyle(fillStyle);
      styles.push(style);
      seq += 1;
      const lastArc = pendingArcs[pendingArcs.length - 1];
      for (const a of pendingArcs) {
        arcs.push({ ...a, halfLw: 0, op: 'fill', style, alpha: alphaVal });
      }
      ops.push({
        seq,
        op: 'fill',
        style,
        alpha: alphaVal,
        compositeOp,
        lineWidth: 0,
        pointCount: pendingPts.length,
        ...(lastArc !== undefined
          ? { arcRadius: Math.max(lastArc.rx, lastArc.ry), arcX: lastArc.x, arcY: lastArc.y }
          : {}),
        ...computePendingBounds(),
      });
    },
    stroke(): void {
      const style = fmtStyle(strokeStyle);
      styles.push(style);
      seq += 1;
      const halfLw = lineWidth * 0.5;
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth, style });
      }
      const lastArc = pendingArcs[pendingArcs.length - 1];
      for (const a of pendingArcs) {
        arcs.push({ ...a, halfLw, op: 'stroke', style, alpha: alphaVal });
      }
      ops.push({
        seq,
        op: 'stroke',
        style,
        alpha: alphaVal,
        compositeOp,
        lineWidth,
        pointCount: pendingPts.length,
        ...(lastArc !== undefined
          ? { arcRadius: Math.max(lastArc.rx, lastArc.ry), arcX: lastArc.x, arcY: lastArc.y }
          : {}),
        ...computePendingBounds(),
      });
    },
    createRadialGradient(): CanvasGradient {
      return {
        addColorStop(_o: number, color: string): void {
          styles.push(color);
        },
      } as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      return {
        addColorStop(_o: number, color: string): void {
          styles.push(color);
        },
      } as unknown as CanvasGradient;
    },
  };

  if (opts.omitDrawImage !== true) {
    raw.drawImage = (): void => {
      seq += 1;
      ops.push({
        seq,
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp,
        lineWidth: 0,
        pointCount: 0,
      });
    };
  }

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated alpha get error');
      },
      set: () => {
        throw new Error('simulated alpha set error');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: () => {
        throw new Error('simulated alpha set error');
      },
    });
  } else {
    Object.defineProperty(raw, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => alphaVal,
      set: (v: number) => {
        checkFinite(ALPHA_PROP, [v]);
        alphaVal = v;
      },
    });
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    segs,
    arcs,
    rects,
    styles,
    fillStyleWrites,
    strokeStyleWrites,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    arcCallCount: () => arcCalls,
    reset: () => {
      ops.length = 0;
      segs.length = 0;
      arcs.length = 0;
      rects.length = 0;
      styles.length = 0;
      fillStyleWrites.length = 0;
      strokeStyleWrites.length = 0;
      nonFiniteCalls.length = 0;
      seq = 0;
      arcCalls = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string): MockOffscreenCanvas | Record<string, never> {
        if (tag !== 'canvas') return {};
        const rec = createRecorder();
        const c: MockOffscreenCanvas = {
          width: 0,
          height: 0,
          rec,
          getContext(kind: string): CanvasRenderingContext2D | null {
            return kind === '2d' ? rec.ctx : null;
          },
        };
        canvases.push(c);
        return c;
      },
    },
  });
  return {
    canvases,
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore: () => {
      if (prevDesc !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDesc);
      } else {
        delete (globalThis as { document?: unknown }).document;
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

interface SpyCellCounts {
  walkable: number;
  fog: number;
  marker: number;
  hasLantern: number;
}

function makeSpyCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): { readonly cell: DungeonRenderCell; readonly counts: SpyCellCounts; readonly reset: () => void } {
  const counts: SpyCellCounts = { walkable: 0, fog: 0, marker: 0, hasLantern: 0 };
  const rawWalk = opts.walkable ?? true;
  const rawFog = opts.fog ?? 'visible';
  const rawMarker = opts.marker ?? 'none';
  const rawLantern = opts.hasLantern ?? false;
  const obj: Record<string, unknown> = { x, y };
  Object.defineProperty(obj, 'walkable', {
    enumerable: true,
    configurable: true,
    get(): boolean {
      counts.walkable += 1;
      return rawWalk;
    },
  });
  Object.defineProperty(obj, 'fog', {
    enumerable: true,
    configurable: true,
    get(): FogState {
      counts.fog += 1;
      return rawFog;
    },
  });
  Object.defineProperty(obj, 'marker', {
    enumerable: true,
    configurable: true,
    get(): RoomMarker {
      counts.marker += 1;
      return rawMarker;
    },
  });
  Object.defineProperty(obj, 'hasLantern', {
    enumerable: true,
    configurable: true,
    get(): boolean {
      counts.hasLantern += 1;
      return rawLantern;
    },
  });
  return {
    cell: obj as unknown as DungeonRenderCell,
    counts,
    reset: () => {
      counts.walkable = 0;
      counts.fog = 0;
      counts.marker = 0;
      counts.hasLantern = 0;
    },
  };
}

function measureMaxRadiusFromCenter(rec: RecorderHandle, cx: number, cy: number): number {
  let maxDist = 0;
  for (const s of rec.segs) {
    const hw = s.lineWidth * 0.5;
    const d0 = Math.hypot(s.x0 - cx, s.y0 - cy) + hw;
    const d1 = Math.hypot(s.x1 - cx, s.y1 - cy) + hw;
    if (d0 > maxDist) maxDist = d0;
    if (d1 > maxDist) maxDist = d1;
  }
  for (const a of rec.arcs) {
    if (Math.abs(a.rx - a.ry) < 1e-9) {
      const d = Math.hypot(a.x - cx, a.y - cy) + a.rx + a.halfLw;
      if (d > maxDist) maxDist = d;
    } else {
      for (let k = 0; k < 64; k += 1) {
        const theta = (k / 64) * Math.PI * 2;
        const px = a.x + Math.cos(theta) * a.rx;
        const py = a.y + Math.sin(theta) * a.ry;
        const d = Math.hypot(px - cx, py - cy) + a.halfLw;
        if (d > maxDist) maxDist = d;
      }
    }
  }
  return maxDist;
}

function measureVerticalSpan(rec: RecorderHandle): number {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const s of rec.segs) {
    const hw = s.lineWidth * 0.5;
    if (s.y0 - hw < minY) minY = s.y0 - hw;
    if (s.y0 + hw > maxY) maxY = s.y0 + hw;
    if (s.y1 - hw < minY) minY = s.y1 - hw;
    if (s.y1 + hw > maxY) maxY = s.y1 + hw;
  }
  for (const a of rec.arcs) {
    if (a.y - a.ry - a.halfLw < minY) minY = a.y - a.ry - a.halfLw;
    if (a.y + a.ry + a.halfLw > maxY) maxY = a.y + a.ry + a.halfLw;
  }
  return Number.isFinite(minY) && Number.isFinite(maxY) ? maxY - minY : 0;
}

function buildFloorView(
  floor: FloorNumber,
  opts: {
    readonly width?: number;
    readonly height?: number;
    readonly overrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>;
    readonly steleBraziers?: readonly SteleBrazierRenderItem[];
    readonly courtyardHearths?: readonly CourtyardHearthRenderItem[];
    readonly playerX?: number;
    readonly playerY?: number;
  } = {},
): DungeonRenderView {
  const width = opts.width ?? 13;
  const height = opts.height ?? 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !isBorder,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const patch = opts.overrides?.get(`${x},${y}`);
      cells.push(patch !== undefined ? { ...base, ...patch } : base);
    }
  }
  return {
    floor,
    width,
    height,
    playerX: opts.playerX ?? Number.NaN,
    playerY: opts.playerY ?? Number.NaN,
    cells,
    ...(opts.steleBraziers !== undefined ? { steleBraziers: opts.steleBraziers } : {}),
    ...(opts.courtyardHearths !== undefined ? { courtyardHearths: opts.courtyardHearths } : {}),
  };
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  releaseTileFloorCache();
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Pillar 1: 2F Subtractive Cold Moonlit-Jade Veil + Warm Amber Oasis
// =============================================================================

describe('[Commit 214][Pillar 1] 2F Subtractive Cold Moonlit-Jade Veil & Active Lit-Brazier Warm Amber Oasis', () => {
  it('1a. exports Tier-1 pre-registered cold jade & warm oasis pigments meeting strict photometry (L <= 0.022, WCAG/Machado >= 4.5:1, de-flattened bay contrast >= 12 Y / 2.0x, seam ΔE < 7.5, ΔE >= 14.0 cold-vs-warm flip)', () => {
    expect(STELE_JADE_VEIL_COLD).toMatch(/^#[0-9A-F]{6}$/);
    expect(STELE_JADE_VEIL_WARM_OASIS).toBe('#321600');

    // Tier-1 pre-registration: 0 Map.set / Map.delete churn
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const [hex, alpha, formatted] of [
        [STELE_JADE_VEIL_COLD, 0.28, '0.280'],
        [STELE_JADE_VEIL_WARM_OASIS, 0.5, '0.500'],
      ] as const) {
        const rgb = hexToRgb(hex);
        expect(withAlpha(hex, alpha)).toBe(`rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${formatted})`);
      }
      expect(setSpy, 'jade veil & warm oasis hexes hit Tier-1 table with 0 Map.set').toHaveBeenCalledTimes(0);
      expect(delSpy, 'jade veil & warm oasis hexes trigger 0 Map.delete').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // Measure actual live cold veil & warm oasis peak alphas emitted by drawSteleCloisterJadeVeilOverlay
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const coldProbe = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      coldProbe.ctx,
      [makeCell(3, 3)],
      0,
      0,
      48,
      theme2,
      640,
      480,
    );
    const coldRect = coldProbe.rects.find((r) => r.style === STELE_JADE_VEIL_COLD);
    expect(coldRect, 'standalone unlit 2F emits cold jade veil fillRect').toBeDefined();
    const coldPeakAlpha = coldRect?.alpha ?? 0;
    expect(coldPeakAlpha).toBeGreaterThanOrEqual(0.24);
    expect(coldPeakAlpha).toBeLessThanOrEqual(0.32);

    const warmProbe = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      warmProbe.ctx,
      [makeCell(3, 3)],
      0,
      0,
      48,
      theme2,
      640,
      480,
      [{ x: 3, y: 3, state: 'lit', lightRadius: 6, turnsRemaining: 5 }],
    );
    const warmRect = warmProbe.rects.find((r) => r.style === STELE_JADE_VEIL_WARM_OASIS);
    expect(warmRect, 'standalone lit 2F brazier center emits warm amber oasis fillRect').toBeDefined();
    const warmPeakAlpha = warmRect?.alpha ?? 0;
    expect(warmPeakAlpha).toBeGreaterThanOrEqual(0.46);
    expect(warmPeakAlpha).toBeLessThanOrEqual(0.56);

    // Photometric verification across floorBase, floorWash, sideLichen & full 3-layer mist + unlit + vignette stacks
    const fb = hexToRgb(p2.floorBase);
    const fw = hexToRgb(p2.floorWash);
    const accM = hexToRgb(p2.accentMid);
    const accD = hexToRgb(p2.accentDark);
    const mistR = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistF = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const coldRgb = hexToRgb(STELE_JADE_VEIL_COLD);
    const warmRgb = hexToRgb(STELE_JADE_VEIL_WARM_OASIS);
    const celRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon);
    const inkRgb = hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate);
    const abyssRgb = hexToRgb(p2.abyssBg);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const sideLichen = blendRgb(accM, fb, 0.12);

    const rec709Y = (c: Rgb): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const coldOverFw = blendRgb(coldRgb, fw, coldPeakAlpha);
    const coldOverFb = blendRgb(coldRgb, fb, coldPeakAlpha);
    const warmOverFw = blendRgb(warmRgb, fw, warmPeakAlpha);
    const coldOverCel = blendRgb(coldRgb, celRgb, coldPeakAlpha);
    const coldOverInk = blendRgb(coldRgb, inkRgb, coldPeakAlpha);
    const expOverCel = blendRgb(abyssRgb, celRgb, EXPLORED_FLOOR_FOG_ALPHA);
    const warmOverCel = blendRgb(warmRgb, celRgb, warmPeakAlpha);
    const warmOverCelPass3: Rgb = {
      r: Math.min(255, warmOverCel.r + amberRgb.r * 0.209),
      g: Math.min(255, warmOverCel.g + amberRgb.g * 0.209),
      b: Math.min(255, warmOverCel.b + amberRgb.b * 0.209),
    };
    const veiledBayDeltaY = rec709Y(coldOverCel) - rec709Y(coldOverInk);
    const veiledBayRatio = rec709Y(coldOverCel) / rec709Y(coldOverInk);

    expect(deltaERgb(coldOverFw, fw), 'cold jade veil over floorWash ΔE >= 5.5 vs olive').toBeGreaterThanOrEqual(5.5);
    expect(deltaERgb(coldOverFb, fb), 'cold jade veil over floorBase ΔE >= 4.0 vs olive').toBeGreaterThanOrEqual(4.0);
    expect(deltaERgb(coldOverFw, warmOverFw), 'cold-jade vs warm-amber oasis flip ΔE >= 14.0').toBeGreaterThanOrEqual(14.0);
    expect(deltaERgb(coldOverCel, warmOverCelPass3), 'cold-jade vs warm-amber+Pass3 oasis flip ΔE >= 23.0').toBeGreaterThanOrEqual(23.0);
    expect(veiledBayDeltaY, 'veiled steleBayCeladon vs sunkenInkSlate deltaY >= 12.0 Y').toBeGreaterThanOrEqual(12.0);
    expect(veiledBayRatio, 'veiled steleBayCeladon / sunkenInkSlate ratio >= 2.0x').toBeGreaterThanOrEqual(2.0);
    expect(deltaERgb(coldOverCel, expOverCel), 'visible vs explored(0.50) celadon seam ΔE < 7.5').toBeLessThan(7.5);

    for (let step = 0; step <= 10; step += 1) {
      const w = step / 10;
      const cA = coldPeakAlpha * (1 - w);
      const wA = warmPeakAlpha * w;
      for (const [bLabel, base] of [
        ['floorBase', fb],
        ['floorWash', fw],
        ['sideLichen', sideLichen],
      ] as const) {
        const tinted = blendRgb(warmRgb, blendRgb(coldRgb, base, cA), wA);
        const stMist = blendRgb(mistF, blendRgb(mistR, tinted, 0.065), 0.016);
        const stUnlit = blendRgb(accM, stMist, 0.024);
        const stMid = blendRgb(accM, stUnlit, 0.035);
        const stDark = blendRgb(accD, stUnlit, 0.12);
        for (const [sLabel, bg] of [
          [bLabel, tinted],
          [`${bLabel}+3layer+vigMid`, stMid],
          [`${bLabel}+3layer+vigDark`, stDark],
        ] as const) {
          const bgLum = rgbLuminance(bg);
          expect(bgLum, `w=${w} ${sLabel} L=${bgLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
          for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS_2F) {
            expect(
              lumContrast(rgbLuminance(fgRgb), bgLum),
              `w=${w} ${sLabel} vs ${fgName} [Normal] >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
            for (const [modeName, mat] of MACHADO_MODES) {
              expect(
                lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(bg, mat)),
                `w=${w} ${sLabel} vs ${fgName} [${modeName}] >= 4.5`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }
  });

  it('1b. isolates 2F Pass 2a-stele-jade strictly to Floor 2 before chamber framing & mist, flips lit-brazier radius to warm oasis, blocks FoW/tombstone leaks, and keeps 2F live getter reads <= 1x F1 / 0x F2', () => {
    activeDom = installSpyDom();

    // Floor isolation: Floors 1, 3, 4, 5 emit 0 jade veil rects
    for (const fl of [1, 3, 4, 5] as const) {
      disposeTileCaches();
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, buildFloorView(fl), VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        rec.rects.filter((r) => r.style === STELE_JADE_VEIL_COLD || r.style === STELE_JADE_VEIL_WARM_OASIS),
        `Floor ${fl} must emit 0 2F jade veil rects`,
      ).toHaveLength(0);
    }

    // 2F Z-order: staticBlit < Pass 2a-stele-jade < Pass 2a-chamber-framing < Pass 2a-mist < Pass 2c braziers
    disposeTileCaches();
    const overrides = new Map<string, Partial<DungeonRenderCell>>([
      ['5,4', { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false }],
      ['6,4', { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }],
      ['9,4', { walkable: true, fog: 'explored' }],
      ['10,4', { walkable: true, fog: 'hidden' }],
    ]);
    const litView2F = buildFloorView(2, {
      overrides,
      steleBraziers: [{ x: 3, y: 4, state: 'lit', lightRadius: 5, turnsRemaining: 4 }],
    });
    const vpRec = createRecorder();
    drawDungeonViewport(vpRec.ctx, litView2F, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    expect(vpRec.nonFiniteCalls).toEqual([]);

    const blitSeq = vpRec.ops.find((o) => o.op === 'drawImage')?.seq ?? -1;
    const coldOps = vpRec.rects.filter((r) => r.style === STELE_JADE_VEIL_COLD);
    const warmOps = vpRec.rects.filter((r) => r.style === STELE_JADE_VEIL_WARM_OASIS);
    const framingOps = vpRec.ops.filter(
      (o) => o.op === 'fill' && o.style === CHAMBER_FRAMING_PIGMENTS[2].vault.apron,
    );
    const mistOps = vpRec.ops.filter((o) => o.op === 'fill' && o.style === STELE_MIST_RIBBON_PIGMENT);
    expect(blitSeq).toBeGreaterThan(0);
    expect(coldOps.length, 'distant 2F tiles receive cold moonlit-jade veil').toBeGreaterThan(0);
    expect(warmOps.length, 'lit-brazier radius tiles flip to warm amber oasis').toBeGreaterThan(0);
    expect(framingOps.length, '2F chamber framing renders on top of jade veil').toBeGreaterThan(0);
    expect(mistOps.length, '2F mist renders on top of jade veil').toBeGreaterThan(0);

    const firstVeilSeq = Math.min(...coldOps.map((r) => r.seq), ...warmOps.map((r) => r.seq));
    const lastVeilSeq = Math.max(...coldOps.map((r) => r.seq), ...warmOps.map((r) => r.seq));
    const firstFramingSeq = Math.min(...framingOps.map((o) => o.seq));
    const firstMistSeq = Math.min(...mistOps.map((o) => o.seq));
    expect(firstVeilSeq).toBeGreaterThan(blitSeq);
    expect(lastVeilSeq).toBeLessThan(firstFramingSeq);
    expect(lastVeilSeq).toBeLessThan(firstMistSeq);

    // Zero FoW leak: explored (9,4), hidden (10,4), and border walls NEVER covered by veil fillRects
    const vpTileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / 13, (VIEWPORT.height * 0.76) / 9))),
    );
    const originX = Math.round(VIEWPORT.width * 0.5 - 6.5 * vpTileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - 4.5 * vpTileSize);
    const rectCoversCenter = (gx: number, gy: number): boolean => {
      const cx = originX + (gx + 0.5) * vpTileSize;
      const cy = originY + (gy + 0.5) * vpTileSize;
      for (const r of [...coldOps, ...warmOps]) {
        if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) {
          return true;
        }
      }
      return false;
    };
    expect(rectCoversCenter(9, 4), 'explored tile (9,4) must NOT receive jade veil').toBe(false);
    expect(rectCoversCenter(10, 4), 'hidden tile (10,4) must NOT receive jade veil').toBe(false);
    expect(rectCoversCenter(0, 4), 'wall tile (0,4) must NOT receive jade veil').toBe(false);
    expect(rectCoversCenter(3, 4), 'visible lit brazier tile (3,4) receives veil/oasis').toBe(true);

    // Tombstone & non-lit safety: unlit, spent, expired (0 / 1e20), hidden, wall, throwing lightRadius -> 0 warm oasis rects!
    const throwingRadiusLit: Record<string, unknown> = { x: 3, y: 4, state: 'lit', turnsRemaining: 5 };
    Object.defineProperty(throwingRadiusLit, 'lightRadius', {
      enumerable: true,
      get(): number {
        throw new Error('boom-radius');
      },
    });
    const noWarmCases: readonly (readonly [string, readonly SteleBrazierRenderItem[]])[] = [
      ['unlit', [{ x: 3, y: 4, state: 'unlit' }]],
      ['spent', [{ x: 3, y: 4, state: 'spent' }]],
      ['expired-0', [{ x: 3, y: 4, state: 'lit', turnsRemaining: 0 }]],
      ['expired-1e20', [{ x: 3, y: 4, state: 'lit', turnsRemaining: 1e20 }]],
      ['hidden-lit', [{ x: 10, y: 4, state: 'lit', turnsRemaining: 5 }]],
      ['explored-lit', [{ x: 9, y: 4, state: 'lit', turnsRemaining: 5 }]],
      ['wall-lit', [{ x: 0, y: 4, state: 'lit', turnsRemaining: 5 }]],
      [
        'tombstoned-throwing-radius',
        [
          { x: 3, y: 4, state: 'lit', turnsRemaining: 5, lightRadius: 6 },
          throwingRadiusLit as unknown as SteleBrazierRenderItem,
        ],
      ],
    ];
    for (const [label, braziers] of noWarmCases) {
      const rec = createRecorder();
      drawDungeonViewport(
        rec.ctx,
        buildFloorView(2, { overrides, steleBraziers: braziers }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth(), label).toBe(0);
      expect(
        rec.rects.filter((r) => r.style === STELE_JADE_VEIL_WARM_OASIS),
        `${label}: 0 warm oasis rects`,
      ).toHaveLength(0);
      expect(
        rec.rects.filter((r) => r.style === STELE_JADE_VEIL_COLD).length,
        `${label}: cold jade veil still rendered`,
      ).toBeGreaterThan(0);
    }

    // Live getter budget on 2F: F1 <= 1x walkable/fog/marker, F2 cache-hit === 0x, brazier getters <= 1x!
    for (const nonGrid of [false, true]) {
      disposeTileCaches();
      const spies: Array<ReturnType<typeof makeSpyCell>> = [];
      const cells: DungeonRenderCell[] = nonGrid
        ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
        : [];
      for (let y = 0; y < 7; y += 1) {
        for (let x = 0; x < 9; x += 1) {
          const isWall = x === 0 || y === 0 || x === 8 || y === 6;
          const sp = makeSpyCell(x, y, { walkable: !isWall, fog: 'visible' });
          spies.push(sp);
          cells.push(sp.cell);
        }
      }
      let radiusReads = 0;
      const spyBrazier: SteleBrazierRenderItem = {
        x: 3,
        y: 3,
        state: 'lit',
        turnsRemaining: 5,
        get lightRadius(): number {
          radiusReads += 1;
          return 5;
        },
      };
      const spyView: DungeonRenderView = {
        floor: 2,
        width: 9,
        height: 7,
        playerX: 4,
        playerY: 3,
        cells,
        steleBraziers: [spyBrazier],
      };

      const r1 = createRecorder();
      drawDungeonViewport(r1.ctx, spyView, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      expect(r1.getSaveDepth()).toBe(0);
      expect(r1.rects.some((r) => r.style === STELE_JADE_VEIL_WARM_OASIS)).toBe(true);
      for (const s of spies) {
        expect(s.counts.walkable, `nonGrid=${String(nonGrid)} F1 walkable <= 1`).toBeLessThanOrEqual(1);
        expect(s.counts.fog, `nonGrid=${String(nonGrid)} F1 fog <= 1`).toBeLessThanOrEqual(1);
        expect(s.counts.marker, `nonGrid=${String(nonGrid)} F1 marker <= 1`).toBeLessThanOrEqual(1);
      }
      // Note: collectRenderSteleBraziers reads lightRadius 1x; mist overlay may also read safeSteleBraziers,
      // but jade veil overlay MUST read lightRadius 0 extra times! Verify F2 steady frame cache hit has 0 cell re-reads.
      for (const s of spies) s.reset();
      const staticCanvas = activeDom.findStaticCanvas();
      staticCanvas?.rec.reset();
      const r2 = createRecorder();
      drawDungeonViewport(r2.ctx, spyView, VIEWPORT.width, VIEWPORT.height, 0.55, {
        skipPlayerToken: true,
      });
      expect(r2.getSaveDepth()).toBe(0);
      expect(staticCanvas?.rec.rects, `nonGrid=${String(nonGrid)} F2 0 static rebakes`).toHaveLength(0);
      for (const s of spies) {
        expect(s.counts, `nonGrid=${String(nonGrid)} F2 cache-hit 0 live cell re-reads`).toEqual({
          walkable: 0,
          fog: 0,
          marker: 0,
          hasLantern: 0,
        });
      }
      expect(radiusReads).toBeGreaterThan(0);
    }

    // Hostile canvas alpha modes & throw-in-fillRect scratch cleanup
    for (const mode of ['readonly-getter', 'throwing-getter-and-setter', 'throwing-setter-only'] as const) {
      const hRec = createRecorder({ initialAlpha: 0.85, nonSnapshottingSaveRestore: true, hostileMode: mode });
      expect(() =>
        drawSteleCloisterJadeVeilOverlay(hRec.ctx, [makeCell(2, 2)], 0, 0, 48, FLOOR_THEMES[2], 640, 480),
      ).not.toThrow();
      expect(hRec.getSaveDepth()).toBe(0);
    }
    const throwRec = createRecorder({ initialAlpha: 0.7, nonSnapshottingSaveRestore: true, throwOnFillRectIndex: 0 });
    expect(() =>
      drawSteleCloisterJadeVeilOverlay(throwRec.ctx, [makeCell(2, 2)], 0, 0, 48, FLOOR_THEMES[2], 640, 480),
    ).toThrow('simulated fillRect failure at #0');
    expect(throwRec.getSaveDepth()).toBe(0);
    expect(throwRec.getAlpha()).toBeCloseTo(0.7, 6);

    // [R1-P2] Standalone fractional cell (3.4, 4) must NOT spoof integer lit brazier (3, 4)
    // when integer (3, 4) is hidden or absent (strict viewport parity).
    const hiddenThenFracCells = [
      makeCell(3, 4, { walkable: false, fog: 'hidden' }),
      makeCell(3.4, 4, { walkable: true, fog: 'visible' }),
    ];
    const fracOnlyCells = [makeCell(3.4, 4, { walkable: true, fog: 'visible' })];
    const intBrazier = [{ x: 3, y: 4, state: 'lit' as const, lightRadius: 5, turnsRemaining: 5 }];
    for (const [label, cells] of [
      ['hidden integer + trailing fractional', hiddenThenFracCells],
      ['fractional-only without integer host', fracOnlyCells],
    ] as const) {
      const sRec = createRecorder();
      drawSteleCloisterJadeVeilOverlay(sRec.ctx, cells, 0, 0, 48, FLOOR_THEMES[2], 640, 480, intBrazier);
      const warmOps = sRec.rects.filter((r) => r.style.toUpperCase() === STELE_JADE_VEIL_WARM_OASIS);
      expect(warmOps, `${label} must emit 0 warm amber oasis rects`).toHaveLength(0);
    }

    releaseTileFloorCache();
    const afterRelease = createRecorder();
    drawSteleCloisterJadeVeilOverlay(afterRelease.ctx, [makeCell(4, 4)], 0, 0, 48, FLOOR_THEMES[2], 640, 480);
    expect(afterRelease.rects).toHaveLength(1);
    expect(afterRelease.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// Pillar 2: 2F Wall-Cap 3-Beat Variety (Arched Stele / Flat Ashlar Notch / Plain)
// =============================================================================

describe('[Commit 214][Pillar 2] 2F Wall-Cap 3-Beat Variety in drawThemedRuinWall', () => {
  it('2a. distributes unmarked 2F walls across ~56% arched stele (~31% sculpted celadon v1), ~22% non-arched flat ashlar lintel notch (0 arc calls), and ~22% plain coping stone with strict bounds, 0 .xx5 drift, and 0 impact on Floors 1/3/4/5', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const steleFrameStyle = withAlpha(p2.wallShadowInk, 0.72);
    const steleBackingStyle = withAlpha(p2.wallShadowInk, 0.42);
    const celadonPlaqueStyle = STELE_CLOISTER_ARCHITECTURE_PIGMENTS.wallCeladonPlaque;
    const lintelWellStyle = withAlpha(p2.wallRimColor, 0.16);
    const lintelGrooveStyle = withAlpha(p2.wallShadowInk, 0.62);
    const lintelCatchlightStyle = withAlpha(p2.wallTrimStrong, 0.34);
    const lintelMortarTickStyle = withAlpha(p2.wallTrimSubtle, 0.46);

    // 40x40 = 1600 unmarked 2F wall tiles
    let archedCount = 0;
    let v1CeladonCount = 0;
    let notchCount = 0;
    let plainCount = 0;
    let sampleNotchCoord: readonly [number, number] | null = null;

    for (let gy = 0; gy < 40; gy += 1) {
      for (let gx = 0; gx < 40; gx += 1) {
        const rec = createRecorder();
        drawDungeonTile(
          rec.ctx,
          { floor: 2, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        expect(rec.getSaveDepth()).toBe(0);
        const hasArched = rec.styles.includes(steleFrameStyle) || rec.styles.includes(steleBackingStyle);
        const hasV1Celadon = rec.styles.includes(celadonPlaqueStyle);
        const hasNotch = rec.styles.includes(lintelWellStyle) && rec.styles.includes(lintelGrooveStyle);
        expect(hasArched && hasNotch, `(${gx},${gy}) must not draw both arched stele and flat notch`).toBe(false);
        if (hasArched) {
          archedCount += 1;
          if (hasV1Celadon) v1CeladonCount += 1;
        } else if (hasNotch) {
          notchCount += 1;
          if (sampleNotchCoord === null && rec.arcCallCount() === 0) {
            sampleNotchCoord = [gx, gy];
          }
        } else {
          plainCount += 1;
        }
      }
    }

    const total = 1600;
    expect(archedCount / total, `arched pct=${((archedCount / total) * 100).toFixed(1)}% in [50%, 62%]`).toBeGreaterThanOrEqual(0.5);
    expect(archedCount / total).toBeLessThanOrEqual(0.62);
    expect(v1CeladonCount / total, `v1 celadon pct=${((v1CeladonCount / total) * 100).toFixed(1)}% in [26%, 36%]`).toBeGreaterThanOrEqual(0.26);
    expect(v1CeladonCount / total).toBeLessThanOrEqual(0.36);
    expect(notchCount / total, `notch pct=${((notchCount / total) * 100).toFixed(1)}% in [17%, 28%]`).toBeGreaterThanOrEqual(0.17);
    expect(notchCount / total).toBeLessThanOrEqual(0.28);
    expect(plainCount / total, `plain pct=${((plainCount / total) * 100).toFixed(1)}% in [17%, 28%]`).toBeGreaterThanOrEqual(0.17);
    expect(plainCount / total).toBeLessThanOrEqual(0.28);
    expect(sampleNotchCoord, 'must find zero-lichen flat ashlar lintel notch tile with 0 arc() calls').not.toBeNull();

    // Verify strict box bounds inside [padX..size-padX] x [padY..capH-padY], 0 arc() calls,
    // 0 .xx5 centipixel drift across [48..64], and 0 frost-aqua leakage on the sample notch tile!
    if (sampleNotchCoord !== null) {
      const [ngx, ngy] = sampleNotchCoord;
      const notchStyles = new Set([lintelWellStyle, lintelGrooveStyle, lintelCatchlightStyle, lintelMortarTickStyle]);
      for (const sz of [1, 8, 12, 16, 24, 32, 48, 64] as const) {
        const rec = createRecorder();
        drawDungeonTile(
          rec.ctx,
          { floor: 2, gridX: ngx, gridY: ngy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          sz,
          0,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.arcCallCount(), `flat ashlar notch @${sz}px must invoke 0 arc() calls`).toBe(0);
        const capH = sz * 0.68;
        const padX = sz * 0.16;
        const padY = capH * 0.22;
        const rx = padX;
        const ry = padY;
        const rw = sz - padX * 2;
        const rh = capH - padY * 2;
        for (const r of rec.rects) {
          if (!notchStyles.has(r.style)) continue;
          expect(r.x).toBeGreaterThanOrEqual(rx - 1e-4);
          expect(r.x + r.w).toBeLessThanOrEqual(rx + rw + 1e-4);
          expect(r.y).toBeGreaterThanOrEqual(ry - 1e-4);
          expect(r.y + r.h).toBeLessThanOrEqual(ry + rh + 1e-4);
        }
        for (const s of rec.segs) {
          if (!notchStyles.has(s.style)) continue;
          const hw = s.lineWidth * 0.5;
          const isHoriz = Math.abs(s.y0 - s.y1) < 1e-6;
          expect(Math.min(s.x0, s.x1) - (isHoriz ? 0 : hw)).toBeGreaterThanOrEqual(rx - 1e-4);
          expect(Math.max(s.x0, s.x1) + (isHoriz ? 0 : hw)).toBeLessThanOrEqual(rx + rw + 1e-4);
          expect(Math.min(s.y0, s.y1) - (isHoriz ? hw : 0)).toBeGreaterThanOrEqual(ry - 1e-4);
          expect(Math.max(s.y0, s.y1) + (isHoriz ? hw : 0)).toBeLessThanOrEqual(ry + rh + 1e-4);
        }
      }

      // Zero .xx5 drift across [48..64]
      for (let sz = 48; sz <= 64; sz += 1) {
        const rec = createRecorder();
        drawDungeonTile(
          rec.ctx,
          { floor: 2, gridX: ngx, gridY: ngy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          sz,
          0,
        );
        const notchSegs = rec.segs.filter((s) => notchStyles.has(s.style));
        expect(notchSegs.length, `@${sz}px notch emits carved segments`).toBeGreaterThanOrEqual(5);
        for (const s of notchSegs) {
          const hw = s.lineWidth * 0.5;
          const isHoriz = Math.abs(s.y0 - s.y1) < 1e-6;
          const vals = isHoriz
            ? [s.x0, s.x1, s.y0, s.y0 - hw, s.y0 + hw]
            : [s.y0, s.y1, s.x0, s.x0 - hw, s.x0 + hw];
          for (const v of vals) {
            const frac = (((v * 100) % 1) + 1) % 1;
            expect(Math.abs(frac - 0.5), `@${sz}px notch val=${v.toFixed(6)} avoids .xx5 tie`).toBeGreaterThan(1e-4);
          }
        }
      }
    }

    // Floors 1, 3, 4, 5 NEVER emit 2F lintel notch styles
    for (const fl of [1, 3, 4, 5] as const) {
      const pf = FLOOR_THEMES[fl].palette;
      const forbiddenWell = withAlpha(pf.wallRimColor, 0.16);
      const forbiddenGroove = withAlpha(pf.wallShadowInk, 0.62);
      for (let gx = 0; gx < 12; gx += 1) {
        const rec = createRecorder();
        drawDungeonTile(
          rec.ctx,
          { floor: fl, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        expect(rec.styles.includes(forbiddenWell), `${fl}F must not emit 2F lintel well`).toBe(false);
        expect(rec.styles.includes(forbiddenGroove), `${fl}F must not emit 2F lintel groove`).toBe(false);
      }
    }
  });
});

// =============================================================================
// Pillar 3: 2F Brazier Centerpiece Polish (Unlit & Lit)
// =============================================================================

describe('[Commit 214][Pillar 3] 2F Brazier Centerpiece Polish in drawSteleBrazierBeacon', () => {
  it('3a. polishes unlit brazier (0.92 peak cold-jade crescent arcs, strictly 2 outerArcs, 4 straight cardinal stone ticks, 0 amber hexes) and lit brazier (concentric hearth halo + twin animated micro-sparks) within <= 0.42*tileSize and spent < unlit < lit ordering', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const r = 48 * 0.25;

    // Unlit peak (t = 0.72) & trough (t = 2.14)
    const unlitTrough = createRecorder();
    drawSteleBrazierBeacon(unlitTrough.ctx, 120, 120, 48, theme2, 'unlit', 2.14, 0, 'visible');
    const unlitPeak = createRecorder();
    drawSteleBrazierBeacon(unlitPeak.ctx, 120, 120, 48, theme2, 'unlit', 0.72, 0, 'visible');

    const outerArcsPeak = unlitPeak.arcs.filter(
      (a) => a.op === 'stroke' && a.style === p2.accentBright && Math.max(a.rx, a.ry) > r * 1.05,
    );
    expect(outerArcsPeak, 'unlit strictly keeps outerArcs.length === 2').toHaveLength(2);
    expect(outerArcsPeak[0]?.alpha ?? 0, 'unlit crescent arcs peak near 0.92').toBeGreaterThanOrEqual(0.9);
    expect(outerArcsPeak[0]?.alpha ?? 1).toBeLessThanOrEqual(0.93);

    // 4 crisp straight cardinal stone ticks radiating outside pedestal shoulders in wallRimColor
    const cardinalTicks = unlitPeak.segs.filter(
      (s) =>
        s.style === p2.wallRimColor &&
        (Math.abs(s.x0 - 120) < 1e-4 && Math.abs(s.x1 - 120) < 1e-4 ||
          Math.abs(s.y0 - (120 - r * 0.02)) < 1e-4 && Math.abs(s.y1 - (120 - r * 0.02)) < 1e-4),
    );
    expect(cardinalTicks, 'unlit emits 4 straight cardinal stone ticks (N/S/E/W)').toHaveLength(4);
    expect(unlitPeak.styles).not.toContain(p2.lanternCorePrimary);
    expect(unlitPeak.styles).not.toContain(p2.lanternCoreBright);
    expect(unlitPeak.styles).not.toContain(p2.lanternCoreMuted);
    expect(unlitPeak.styles.some((s) => s.startsWith('rgba('))).toBe(false);

    // Lit visible brazier: concentric warm hearth-fire halo (>= 2 concentric lanternCorePrimary halo fills) + twin animated micro-sparks
    const litT0 = createRecorder();
    drawSteleBrazierBeacon(litT0.ctx, 120, 120, 48, theme2, 'lit', 0.0, 0, 'visible');
    const litT1 = createRecorder();
    drawSteleBrazierBeacon(litT1.ctx, 120, 120, 48, theme2, 'lit', 0.45, 0, 'visible');

    const concentricHalos = litT0.arcs.filter(
      (a) => a.op === 'fill' && a.style === p2.lanternCorePrimary && Math.max(a.rx, a.ry) > r * 0.95,
    );
    expect(concentricHalos.length, 'lit emits concentric warm hearth-fire halo (>= 2 rings)').toBeGreaterThanOrEqual(2);
    const sparkFillsT0 = litT0.arcs.filter(
      (a) =>
        a.op === 'fill' &&
        (a.style === p2.lanternCoreBright || a.style === PALETTE.textPrimary) &&
        a.y < 120 - r * 0.75,
    );
    const sparkFillsT1 = litT1.arcs.filter(
      (a) =>
        a.op === 'fill' &&
        (a.style === p2.lanternCoreBright || a.style === PALETTE.textPrimary) &&
        a.y < 120 - r * 0.75,
    );
    expect(sparkFillsT0, 'lit emits twin subtle rising micro-sparks above flame spire').toHaveLength(2);
    expect(sparkFillsT1).toHaveLength(2);
    expect(sparkFillsT0[0]?.y).not.toBeCloseTo(sparkFillsT1[0]?.y ?? -1, 3);
    expect(litT0.styles).not.toContain(p2.accentBright);
    expect(litT0.styles.some((s) => s.startsWith('rgba('))).toBe(false);

    // Spent baseline & strict silhouette/luminance ordering: spent < unlit < lit
    const spentVis = createRecorder();
    drawSteleBrazierBeacon(spentVis.ctx, 120, 120, 48, theme2, 'spent', 0.25, 0, 'visible');
    expect(measureVerticalSpan(spentVis)).toBeLessThan(measureVerticalSpan(unlitPeak));
    expect(measureVerticalSpan(unlitPeak)).toBeLessThan(measureVerticalSpan(litT0));

    // Peak focal pigment luminance ordering: spent (wallTrimStrong) < unlit (accentBright) < lit (lanternCoreBright)
    const spentPeakLum = rgbLuminance(hexToRgb(p2.wallTrimStrong));
    const unlitPeakLum = rgbLuminance(hexToRgb(p2.accentBright));
    const litPeakLum = rgbLuminance(hexToRgb(p2.lanternCoreBright));
    expect(spentPeakLum).toBeLessThan(unlitPeakLum);
    expect(unlitPeakLum).toBeLessThan(litPeakLum);

    // Strict <= 0.42 * tileSize radial bounds across all tile sizes & states
    const states: readonly SteleBrazierRenderState[] = ['unlit', 'lit', 'spent'];
    for (const ts of [10, 16, 24, 48, 64] as const) {
      for (const st of states) {
        for (const t of [0, 0.45, 0.72, 2.14] as const) {
          const rec = createRecorder();
          drawSteleBrazierBeacon(rec.ctx, 120, 120, ts, theme2, st, t, 0, 'visible');
          expect(rec.getSaveDepth()).toBe(0);
          expect(measureMaxRadiusFromCenter(rec, 120, 120)).toBeLessThanOrEqual(0.42 * ts + 1e-6);
        }
      }
    }
  });
});

// =============================================================================
// Pillar 4: 1F「残灯石炉」Live Canvas Payoff (Glow Pool + Rising Ember Motes)
// =============================================================================

describe('[Commit 214][Pillar 4] 1F Courtyard Stone Hearth Live Canvas Payoff', () => {
  it('4a. emits distinct Tier-0 Pass 2a warm focal glow pool on visible kindled hearths (L <= 0.022) and rising warm ember motes above visible kindled & embers hearths with 0 FoW leaks, 0 static rebakes, and 0 extra getter reads', () => {
    activeDom = installSpyDom();
    const p1 = FLOOR_THEMES[1].palette;

    // Photometric check for Tier-0 kindled hearth wash & fillet over 1F floorWash & floorBase
    const fb1 = hexToRgb(p1.floorBase);
    const fw1 = hexToRgb(p1.floorWash);
    const washRgb = hexToRgb(COURTYARD_HEARTH_AMBER_WASH);
    const filletRgb = hexToRgb(COURTYARD_HEARTH_BRONZE_FILLET);
    for (const [label, fg, alpha] of [
      ['kindledWash@0.92', washRgb, 0.92],
      ['kindledFillet@0.96', filletRgb, 0.96],
    ] as const) {
      for (const bg of [fb1, fw1]) {
        const comp = blendRgb(fg, bg, alpha);
        const bgLum = rgbLuminance(comp);
        expect(bgLum, `${label} L=${bgLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
        for (const [fgName, fgRgb] of ALL_19_FOREGROUNDS_1F) {
          expect(lumContrast(rgbLuminance(fgRgb), bgLum), `${label} vs ${fgName} [N] >= 4.5`).toBeGreaterThanOrEqual(4.5);
          for (const [modeName, mat] of MACHADO_MODES) {
            expect(
              lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(comp, mat)),
              `${label} vs ${fgName} [${modeName}] >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }

    // Odd-parity non-plinth room tile (5, 4) with ZERO passive lanterns/landmarks/player so ONLY the hearth can emit!
    // Build a 1F view where all tiles are corridor=true EXCEPT (5,4) so ambient plinth loop emits 0 glow on (5,4)
    // and only odd-parity tiles exist so sparse ambient mote loop emits 0 motes!
    const buildIsolated1F = (hearths?: readonly CourtyardHearthRenderItem[]): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 9; y += 1) {
        for (let x = 0; x < 13; x += 1) {
          const isBorder = x === 0 || y === 0 || x === 12 || y === 8;
          // Only odd-parity cells walkable inside so isCourtyardPlinthAnchor === false everywhere!
          const isTarget = x === 5 && y === 4;
          const isExplored = x === 7 && y === 4;
          const isHidden = x === 9 && y === 4;
          const walkable = !isBorder && (isTarget || isExplored || isHidden);
          const fog: FogState = isExplored ? 'explored' : isHidden ? 'hidden' : 'visible';
          cells.push(makeCell(x, y, { walkable, fog, marker: 'none', hasLantern: false, isCorridor: !isTarget }));
        }
      }
      return {
        floor: 1,
        width: 13,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        ...(hearths !== undefined ? { courtyardHearths: hearths } : {}),
      };
    };

    // Baseline: 0 hearths -> 0 Pass 2a hearth glows, 0 Pass 2c rising motes
    const baseRec = createRecorder();
    drawDungeonViewport(baseRec.ctx, buildIsolated1F([]), VIEWPORT.width, VIEWPORT.height, 0.65, {
      skipPlayerToken: true,
    });
    expect(baseRec.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(0);
    expect(
      baseRec.ops.filter(
        (o) => o.op === 'fill' && o.style === p1.lanternCoreBright && o.arcRadius !== undefined && o.arcRadius < 4,
      ),
    ).toHaveLength(0);

    // Visible 'kindled' hearth at (5,4): emits Tier-0 Pass 2a warm glow pool (stronger than passive lantern <= 0.80)
    // AND rising Pass 2c warm amber ember motes strictly AFTER the octagonal stone hearth plinth!
    const kindledRec = createRecorder();
    drawDungeonViewport(
      kindledRec.ctx,
      buildIsolated1F([{ x: 5, y: 4, state: 'kindled', turnsRemaining: 6, kindledRadius: 5 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.65,
      { skipPlayerToken: true },
    );
    expect(kindledRec.getSaveDepth()).toBe(0);
    expect(kindledRec.nonFiniteCalls).toEqual([]);

    const kindledWashOps = kindledRec.ops.filter(
      (o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
    );
    const kindledFilletOps = kindledRec.ops.filter(
      (o) => o.op === 'stroke' && o.style === COURTYARD_HEARTH_BRONZE_FILLET,
    );
    expect(kindledWashOps, 'visible kindled hearth emits Tier-0 warm focal glow wash').toHaveLength(1);
    expect(kindledFilletOps, 'visible kindled hearth emits Tier-0 bronze collar fillet').toHaveLength(1);
    // Distinct wider octagonal extent (> passive 0.60 * tileSize = 28.8px)
    const washW = (kindledWashOps[0]?.maxX ?? 0) - (kindledWashOps[0]?.minX ?? 0);
    expect(washW, 'kindled Tier-0 glow wash wider than passive 0.60*tileSize lantern wash').toBeGreaterThan(31);

    const hearthPlinthOp = kindledRec.ops.find(
      (o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8,
    );
    const kindledMotes = kindledRec.ops.filter(
      (o) =>
        o.op === 'fill' &&
        o.compositeOp === 'source-over' &&
        o.style === p1.lanternCoreBright &&
        o.pointCount === 0 &&
        o.arcRadius !== undefined &&
        o.arcRadius > 0 &&
        o.arcRadius < 4,
    );
    expect(hearthPlinthOp).toBeDefined();
    expect(kindledMotes.length, 'visible kindled hearth emits rising warm amber ember motes').toBeGreaterThanOrEqual(2);
    expect(
      Math.min(...kindledMotes.map((o) => o.seq)),
      'rising ember motes paint strictly AFTER octagonal hearth plinth',
    ).toBeGreaterThan(hearthPlinthOp?.seq ?? -1);
    expect(
      kindledWashOps[0]?.seq ?? 999999,
      'Pass 2a kindled glow pool paints strictly BEFORE octagonal hearth plinth',
    ).toBeLessThan(hearthPlinthOp?.seq ?? -1);

    // Visible 'embers' hearth at (5,4): emits gentler rising warm ember motes (0 Pass 2a kindled glow pool)
    const embersRec = createRecorder();
    drawDungeonViewport(
      embersRec.ctx,
      buildIsolated1F([{ x: 5, y: 4, state: 'embers', emberRadius: 2 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.65,
      { skipPlayerToken: true },
    );
    expect(embersRec.getSaveDepth()).toBe(0);
    expect(
      embersRec.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH),
      'embers hearth omits kindled-only Tier-0 glow wash',
    ).toHaveLength(0);
    const embersMotes = embersRec.ops.filter(
      (o) =>
        o.op === 'fill' &&
        o.compositeOp === 'source-over' &&
        o.style === p1.lanternCoreBright &&
        o.pointCount === 0 &&
        o.arcRadius !== undefined &&
        o.arcRadius > 0 &&
        o.arcRadius < 4,
    );
    expect(embersMotes.length, 'visible embers hearth emits gentle rising ember motes').toBeGreaterThanOrEqual(2);
    const maxEmbersMoteAlpha = Math.max(...embersMotes.map((o) => o.alpha));
    const maxKindledMoteAlpha = Math.max(...kindledMotes.map((o) => o.alpha));
    expect(maxEmbersMoteAlpha, 'embers rising motes are gentler than kindled rising motes').toBeLessThan(
      maxKindledMoteAlpha,
    );

    // Zero FoW leaks: dim, explored, hidden, wall hearths emit 0 live glow pools & 0 rising motes
    for (const [label, hearths] of [
      ['dim-visible', [{ x: 5, y: 4, state: 'dim' as const }]],
      ['kindled-explored', [{ x: 7, y: 4, state: 'kindled' as const, turnsRemaining: 5 }]],
      ['kindled-hidden', [{ x: 9, y: 4, state: 'kindled' as const, turnsRemaining: 5 }]],
      ['kindled-wall', [{ x: 0, y: 4, state: 'kindled' as const, turnsRemaining: 5 }]],
    ] as const) {
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, buildIsolated1F(hearths), VIEWPORT.width, VIEWPORT.height, 0.65, {
        skipPlayerToken: true,
      });
      expect(rec.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH), `${label}: 0 glow wash`).toHaveLength(0);
      expect(
        rec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.compositeOp === 'source-over' &&
            o.style === p1.lanternCoreBright &&
            o.pointCount === 0 &&
            o.arcRadius !== undefined &&
            o.arcRadius < 4,
        ),
        `${label}: 0 rising ember motes`,
      ).toHaveLength(0);
    }

    // Zero extra cell/hearth getter reads + zero Map.set churn + zero static rebakes on cache-hit frame
    disposeTileCaches();
    const cellSpies: Array<ReturnType<typeof makeSpyCell>> = [];
    const spyCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const isWall = x === 0 || y === 0 || x === 8 || y === 6;
        const sp = makeSpyCell(x, y, { walkable: !isWall, fog: 'visible' });
        cellSpies.push(sp);
        spyCells.push(sp.cell);
      }
    }
    let stateReads = 0;
    let turnsReads = 0;
    const spyHearth: CourtyardHearthRenderItem = {
      x: 4,
      y: 3,
      get state(): CourtyardHearthRenderState {
        stateReads += 1;
        return 'kindled';
      },
      get turnsRemaining(): number {
        turnsReads += 1;
        return 5;
      },
      kindledRadius: 5,
    };
    const spy1FView: DungeonRenderView = {
      floor: 1,
      width: 9,
      height: 7,
      playerX: 3,
      playerY: 3,
      cells: spyCells,
      courtyardHearths: [spyHearth],
    };

    const f1Rec = createRecorder();
    drawDungeonViewport(f1Rec.ctx, spy1FView, VIEWPORT.width, VIEWPORT.height, 0.35, {
      skipPlayerToken: true,
    });
    expect(f1Rec.getSaveDepth()).toBe(0);
    expect(stateReads, 'F1 hearth.state read strictly once').toBe(1);
    expect(turnsReads, 'F1 hearth.turnsRemaining read strictly once').toBe(1);

    // Frame 2 cache hit: 0 cell re-reads, 0 static rebakes, 0 Map.set churn, hearth getters read strictly once again
    for (const s of cellSpies) s.reset();
    stateReads = 0;
    turnsReads = 0;
    const staticCanvas = activeDom.findStaticCanvas();
    staticCanvas?.rec.reset();
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const f2Rec = createRecorder();
      drawDungeonViewport(f2Rec.ctx, spy1FView, VIEWPORT.width, VIEWPORT.height, 0.65, {
        skipPlayerToken: true,
      });
      expect(f2Rec.getSaveDepth()).toBe(0);
      expect(mapSetSpy, '1F steady frame with kindled hearth triggers 0 Map.set').toHaveBeenCalledTimes(0);
      expect(staticCanvas?.rec.rects, '1F steady frame triggers 0 static rebakes').toHaveLength(0);
      expect(stateReads, 'F2 hearth.state read strictly once').toBe(1);
      expect(turnsReads, 'F2 hearth.turnsRemaining read strictly once').toBe(1);
      for (const s of cellSpies) {
        expect(s.counts, '1F cache-hit triggers 0 live cell re-reads').toEqual({
          walkable: 0,
          fog: 0,
          marker: 0,
          hasLantern: 0,
        });
      }
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});

// =============================================================================
// Static Redlines & Scratch Cleanup Audit
// =============================================================================

describe('[Commit 214] Static redlines, zero-alloc discipline & scratch cleanup', () => {
  it('5. enforces 0 forbidden tokens, 0 hot-path allocations, and full scratch cleanup in releaseTileFloorCache & finally', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const testSrc = fs.readFileSync(path.resolve('tests/world-2f-jade-veil-and-elevation.test.ts'), 'utf8');

    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const suppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleToken = 'con' + 'sole.';

    // Zero shadow-blur or suppressions anywhere in tiles.ts or this test file
    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc).not.toMatch(suppressRe);
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toMatch(dotAlphaRe);
    expect(testSrc).not.toMatch(suppressRe);
    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testCode).not.toContain(consoleToken);

    // New jade veil functions are 100% redline-clean & zero-alloc
    const veilStart = tilesSrc.indexOf('export function drawSteleCloisterJadeVeilOverlay(');
    const mistStart = tilesSrc.indexOf('export function drawSteleCloisterMistDriftOverlay(');
    expect(veilStart).toBeGreaterThan(-1);
    expect(mistStart).toBeGreaterThan(veilStart);
    const veilBlock = tilesSrc.slice(veilStart, mistStart);
    const veilCode = veilBlock.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(veilBlock).not.toContain(SHADOW_PROP);
    expect(veilCode).not.toMatch(dotAlphaRe);
    expect(veilCode).not.toContain('withAlpha(');
    expect(veilCode).not.toContain('.arc(');
    expect(veilCode).not.toMatch(anyTypeRe);
    expect(veilCode).not.toMatch(postfixBangRe);
    expect(veilCode).not.toMatch(/\bnew\s+(Map|Set|Array|Uint8Array|Uint16Array|Uint32Array)\b/);
    expect(veilCode).not.toContain('[]');
    expect(veilCode).not.toContain('{}');

    // Scratch buffers cleared in releaseTileFloorCache
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const disposeStart = tilesSrc.indexOf('export function disposeTileCaches(');
    const releaseBlock = tilesSrc.slice(releaseStart, disposeStart);
    expect(releaseBlock).toContain('SCRATCH_STELE_JADE_COLD_CLIP.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_STELE_JADE_WARM_TILES.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_STELE_JADE_STANDALONE_BRAZIERS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_ACTIVE_HEARTH_LIGHTS.length = 0;');
  });
});
