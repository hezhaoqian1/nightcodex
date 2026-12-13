import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

// =============================================================================
// Colorimetry & Machado 2009 Severity-1.0 CVD Contrast Helpers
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

function lumContrast(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseRgba(color: string): { readonly rgb: Rgb; readonly alpha: number } {
  const m = /^rgba\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/.exec(
    color.trim(),
  );
  if (m === null) {
    throw new Error(`Expected rgba(...) color stop, got: ${color}`);
  }
  return {
    rgb: {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
    },
    alpha: Number(m[4]),
  };
}

// =============================================================================
// Headless Canvas2D Recording Harness, Z-Order Sequence & Hostile Alpha Stubs
// =============================================================================

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedArcGeom {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedRectGeom {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedPathBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
}

interface RecordedFillOp {
  readonly seq: number;
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArcGeom[];
  readonly bounds: RecordedPathBounds | null;
}

interface RecordedStrokeOp {
  readonly seq: number;
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArcGeom[];
  readonly bounds: RecordedPathBounds | null;
}

interface RecordedClipOp {
  readonly seq: number;
  readonly rects: readonly RecordedRectGeom[];
}

interface RecordedGradientStop {
  readonly offset: number;
  readonly color: string;
}

interface RecordedRadialGradient {
  readonly x0: number;
  readonly y0: number;
  readonly r0: number;
  readonly x1: number;
  readonly y1: number;
  readonly r1: number;
  readonly stops: RecordedGradientStop[];
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwOnMutatedFill?: boolean;
  readonly throwOnMutatedStroke?: boolean;
  readonly includeDrawImage?: boolean;
  readonly omitClipMethods?: boolean;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFillOp[];
  readonly strokes: RecordedStrokeOp[];
  readonly clips: RecordedClipOp[];
  readonly radialGradients: RecordedRadialGradient[];
  readonly styles: string[];
  readonly forbiddenCalls: string[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
    fillStyleWrites: number;
    strokeStyleWrites: number;
  };
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getAlphaAtThrow: () => number | null;
  readonly getSetterThrowsAfterDrawError: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

function computePointsBounds(points: readonly RecordedPoint[]): RecordedPathBounds | null {
  if (points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (pt === undefined) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return null;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function createRecordingCtx(options: StubCtxOptions = {}): RecordingCtxHandle {
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwOnMutatedFill = options.throwOnMutatedFill ?? false;
  const throwOnMutatedStroke = options.throwOnMutatedStroke ?? false;
  const includeDrawImage = options.includeDrawImage ?? true;
  const omitClipMethods = options.omitClipMethods ?? false;

  const fills: RecordedFillOp[] = [];
  const strokes: RecordedStrokeOp[] = [];
  const clips: RecordedClipOp[] = [];
  const radialGradients: RecordedRadialGradient[] = [];
  const styles: string[] = [];
  const forbiddenCalls: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
    fillStyleWrites: 0,
    strokeStyleWrites: 0,
  };

  let seq = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let globalAlpha = initialAlpha;
  let attemptedAlpha = initialAlpha;
  let alphaAtThrow: number | null = null;
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let pendingPoints: RecordedPoint[] = [];
  let pendingArcs: RecordedArcGeom[] = [];
  let pendingRects: RecordedRectGeom[] = [];
  const stack: CtxSnapshot[] = [];

  const toStyleLabel = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { __gradKey: unknown }).__gradKey);
    }
    return String(v);
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
      counts.fillStyleWrites += 1;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      counts.strokeStyleWrites += 1;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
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
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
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
          globalAlpha,
          globalCompositeOperation,
          tx,
          ty,
          sx,
          sy,
        });
      }
    },
    restore(): void {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      counts.restore += 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
          globalAlpha = snap.globalAlpha;
          attemptedAlpha = snap.globalAlpha;
          globalCompositeOperation = snap.globalCompositeOperation;
          tx = snap.tx;
          ty = snap.ty;
          sx = snap.sx;
          sy = snap.sy;
        }
      }
    },
    beginPath(): void {
      pendingPoints = [];
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      pendingPoints.push({ x: tx + cpx * sx, y: ty + cpy * sy });
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number): void {
      pendingArcs.push({ x: tx + x * sx, y: ty + y * sy, r: r * Math.max(Math.abs(sx), Math.abs(sy)) });
    },
    ellipse(): void {
      forbiddenCalls.push('ellipse');
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      sx *= kx;
      sy *= ky;
    },
    rotate(): void {},
    setLineDash(): void {},
    clearRect(): void {
      counts.clearRect += 1;
    },
    fill(): void {
      if (throwOnMutatedFill) {
        const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
        if (Math.abs(activeAlpha - initialAlpha) > 1e-4) {
          alphaAtThrow = activeAlpha;
          drawErrorThrown = true;
          throw new Error('simulated seal court fill failure');
        }
      }
      seq += 1;
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      const pts = pendingPoints.slice();
      const arcs = pendingArcs.slice();
      fills.push({
        seq,
        style: label,
        alpha: globalAlpha,
        points: pts,
        arcs,
        bounds: computePointsBounds(pts),
      });
    },
    stroke(): void {
      if (throwOnMutatedStroke) {
        const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
        if (Math.abs(activeAlpha - initialAlpha) > 1e-4) {
          alphaAtThrow = activeAlpha;
          drawErrorThrown = true;
          throw new Error('simulated seal court stroke failure');
        }
      }
      seq += 1;
      counts.stroke += 1;
      const label = toStyleLabel(strokeStyle);
      styles.push(label);
      const pts = pendingPoints.slice();
      const arcs = pendingArcs.slice();
      strokes.push({
        seq,
        style: label,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        points: pts,
        arcs,
        bounds: computePointsBounds(pts),
      });
    },
    fillRect(): void {
      seq += 1;
      counts.fillRect += 1;
      styles.push(toStyleLabel(fillStyle));
    },
    strokeRect(): void {
      forbiddenCalls.push('strokeRect');
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      const stops: string[] = [];
      const record: RecordedRadialGradient = { x0, y0, r0, x1, y1, r1, stops: [] };
      radialGradients.push(record);
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          record.stops.push({ offset, color });
          styles.push(color);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  if (!omitClipMethods) {
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    };
    raw.clip = (): void => {
      seq += 1;
      counts.clip += 1;
      clips.push({ seq, rects: pendingRects.slice() });
    };
  }

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated globalAlpha get failure');
      },
      set: (v: number) => {
        attemptedAlpha = v;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: (v: number) => {
        attemptedAlpha = v;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: (v: number) => {
        globalAlpha = v;
        attemptedAlpha = v;
      },
    });
  }

  if (includeDrawImage) {
    raw.drawImage = (): void => {
      counts.drawImage += 1;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    clips,
    radialGradients,
    styles,
    forbiddenCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset: () => {
      seq = 0;
      fills.length = 0;
      strokes.length = 0;
      clips.length = 0;
      radialGradients.length = 0;
      styles.length = 0;
      forbiddenCalls.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
      counts.fillStyleWrites = 0;
      counts.strokeStyleWrites = 0;
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const mockDocument = {
    createElement: (tag: string): MockOffscreenCanvas => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected element tag: ${tag}`);
      }
      const handle = createRecordingCtx({ includeDrawImage: true });
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        handle,
        getContext: (kind: string) => (kind === '2d' ? handle.ctx : null),
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDocument,
  });

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      canvases.find((c) => c.width === vpW && c.height === vpH),
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const unique = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (let i = 0; i < styles.length; i += 1) {
    const token = styles[i];
    if (token === undefined) continue;
    const matches = token.match(re);
    if (matches !== null) {
      for (let j = 0; j < matches.length; j += 1) {
        const m = matches[j];
        if (m !== undefined) {
          unique.add(m);
        }
      }
    }
  }
  return Array.from(unique).sort();
}

function isSealCourtRuneStroke(s: RecordedStrokeOp): boolean {
  return (
    s.style === SEAL_COURT_VERDIGRIS_PATINA &&
    s.points.length === 16 &&
    s.arcs.length === 0 &&
    s.bounds !== null &&
    Math.abs(s.bounds.width - s.bounds.height) <= 1e-4
  );
}

function isSealCourtEmberFill(f: RecordedFillOp): boolean {
  return (
    f.style === FLOOR_THEMES[3].palette.accentBright &&
    f.points.length === 4 &&
    f.arcs.length === 0 &&
    f.bounds !== null &&
    f.bounds.height > f.bounds.width * 1.25
  );
}

function makeCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
  };
}

function buildFloorRoomView(
  floor: FloorNumber,
  opts: {
    readonly playerX?: number;
    readonly playerY?: number;
    readonly withSealLandmarks?: boolean;
    readonly withBossSeal?: boolean;
    readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  } = {},
): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  const withLandmarks = opts.withSealLandmarks ?? false;
  const withBossSeal = opts.withBossSeal ?? false;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      let fog: FogState = 'visible';
      if (x === width - 2 && y === height - 2) {
        fog = 'explored';
      } else if (x === 1 && y === height - 2) {
        fog = 'hidden';
      }
      let marker: RoomMarker = 'none';
      if (!isBorder && fog === 'visible') {
        if (withBossSeal && x === 5 && y === 3) {
          marker = 'boss';
        } else if (withLandmarks) {
          if (x === 2 && y === 2) marker = 'entrance';
          else if (x === 6 && y === 2) marker = 'altar';
          else if (x === 4 && y === 4) marker = 'vault';
        }
      }
      cells.push({
        x,
        y,
        walkable: !isBorder,
        fog,
        marker,
        hasLantern: false,
      });
    }
  }

  return {
    floor,
    width,
    height,
    playerX: opts.playerX ?? 4,
    playerY: opts.playerY ?? 3,
    cells,
    ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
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

describe('[WORLD-VIS-3F-AMBIENT] 3F「镇碑古庭」Zero-Allocation Verdigris Seal-Rune & Ceremonial Gold Incense-Ember Overlay', () => {
  it('1. 3F-only isolation & strict floor Z-order: renders chamfered verdigris octagon runes & vertical gold diamond embers strictly on Floor 3 and strictly BEFORE Pass 2b floor seals & Pass 2c patrol lantern beacons', () => {
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const sealCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'altar' }),
      makeCell(4, 2, { marker: 'vault' }),
    ];

    // 1a. Direct helper emits 16-vertex batched chamfered SEAL_COURT_VERDIGRIS_PATINA rune strokes
    //     (8 outer octagon vertices + 4 inlaid 45-degree inner bronze corner tenons, Pass A)
    //     + 4-vertex vertical accentBright diamond ember fills (Pass B) on Floor 3
    const rec3 = createRecordingCtx();
    drawSealCourtAmbientOverlay(rec3.ctx, sealCells, 40, 40, 48, theme3, 0.85, 2, 2, 640, 480);
    expect(rec3.getSaveDepth()).toBe(0);
    expect(rec3.counts.save).toBe(rec3.counts.restore);
    expect(rec3.forbiddenCalls).toEqual([]);
    expect(rec3.counts.strokeStyleWrites).toBeLessThanOrEqual(1);
    expect(rec3.counts.fillStyleWrites).toBeLessThanOrEqual(1);
    expect(rec3.counts.strokeStyleWrites + rec3.counts.fillStyleWrites).toBeLessThanOrEqual(2);
    expect(extractUniqueRgba(rec3.styles)).toEqual([]);

    const runeStrokes = rec3.strokes.filter(isSealCourtRuneStroke);
    const emberFills = rec3.fills.filter(isSealCourtEmberFill);
    expect(runeStrokes).toHaveLength(2);
    expect(emberFills.length).toBeGreaterThanOrEqual(3);
    expect(emberFills.length).toBeLessThanOrEqual(4);

    // Every chamfered octagon rune stroke is square-proportioned inside single tile bounds (0.72..0.82 * tileSize)
    for (const s of runeStrokes) {
      expect(s.style).toBe(SEAL_COURT_VERDIGRIS_PATINA);
      expect(s.lineCap).toBe('butt');
      expect(s.lineJoin).toBe('miter');
      expect(s.lineWidth).toBeCloseTo(1.75, 4);
      expect(s.bounds).not.toBeNull();
      if (s.bounds !== null) {
        expect(s.bounds.width).toBeGreaterThanOrEqual(48 * 0.719);
        expect(s.bounds.width).toBeLessThanOrEqual(48 * 0.821);
        expect(Math.abs(s.bounds.width - s.bounds.height)).toBeLessThan(1e-4);
      }
    }
    // Every incense ember is a crisp 4-vertex vertical diamond (distinct from 1F circular arcs & 2F horizontal ribbons)
    for (const f of emberFills) {
      expect(f.style).toBe(p3.accentBright);
      expect(f.points).toHaveLength(4);
      expect(f.arcs).toHaveLength(0);
      expect(f.bounds).not.toBeNull();
      if (f.bounds !== null) {
        expect(f.bounds.width).toBeGreaterThanOrEqual(2.5);
        expect(f.bounds.height / Math.max(1e-6, f.bounds.width)).toBeCloseTo(1.38, 2);
      }
    }

    // 1b. Direct helper emits ZERO ops, ZERO save/clip on Floors 1, 2, 4, 5
    for (const floor of [1, 2, 4, 5] as const) {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        sealCells,
        40,
        40,
        48,
        FLOOR_THEMES[floor],
        0.85,
        2,
        2,
        640,
        480,
      );
      expect(rec.strokes, `Floor ${floor} must emit 0 3F rune strokes`).toHaveLength(0);
      expect(rec.fills, `Floor ${floor} must emit 0 3F ember fills`).toHaveLength(0);
      expect(rec.counts.save, `Floor ${floor} must skip ctx.save`).toBe(0);
      expect(rec.counts.clip, `Floor ${floor} must skip ctx.clip`).toBe(0);
    }

    // 1c. Fail-closed guard clauses: tileSize < 12, NaN tileSize, empty cells, non-finite origin, missing accentBright, null ctx
    const guardCases: readonly {
      readonly label: string;
      readonly invoke: (ctx: CanvasRenderingContext2D) => void;
    }[] = [
      {
        label: 'tileSize < 12',
        invoke: (ctx) => drawSealCourtAmbientOverlay(ctx, sealCells, 0, 0, 11.5, theme3, 0.5, 2, 2),
      },
      {
        label: 'tileSize NaN',
        invoke: (ctx) => drawSealCourtAmbientOverlay(ctx, sealCells, 0, 0, Number.NaN, theme3, 0.5, 2, 2),
      },
      {
        label: 'empty visibleWalkableCells',
        invoke: (ctx) => drawSealCourtAmbientOverlay(ctx, [], 0, 0, 48, theme3, 0.5, 2, 2),
      },
      {
        label: 'non-finite originX',
        invoke: (ctx) =>
          drawSealCourtAmbientOverlay(ctx, sealCells, Number.POSITIVE_INFINITY, 0, 48, theme3, 0.5, 2, 2),
      },
      {
        label: 'non-finite originY',
        invoke: (ctx) =>
          drawSealCourtAmbientOverlay(ctx, sealCells, 0, Number.NEGATIVE_INFINITY, 48, theme3, 0.5, 2, 2),
      },
      {
        label: 'empty accentBright',
        invoke: (ctx) =>
          drawSealCourtAmbientOverlay(
            ctx,
            sealCells,
            0,
            0,
            48,
            { ...theme3, palette: { ...theme3.palette, accentBright: '' } },
            0.5,
            2,
            2,
          ),
      },
    ];
    for (const c of guardCases) {
      const rec = createRecordingCtx();
      expect(() => c.invoke(rec.ctx), c.label).not.toThrow();
      expect(rec.strokes, `${c.label}: 0 strokes`).toHaveLength(0);
      expect(rec.fills, `${c.label}: 0 fills`).toHaveLength(0);
      expect(rec.counts.save, `${c.label}: 0 save`).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(() =>
      drawSealCourtAmbientOverlay(
        null as unknown as CanvasRenderingContext2D,
        sealCells,
        0,
        0,
        48,
        theme3,
        0.5,
      ),
    ).not.toThrow();

    // Minimal / missing-method Canvas2D stubs and primitive inputs fail closed with 0-save / 0-op / no throw
    const makeMethodCountingStub = (
      omitMethod?: 'closePath' | 'stroke' | 'fill' | 'minimal',
    ) => {
      let saveCalls = 0;
      let restoreCalls = 0;
      let opCalls = 0;
      if (omitMethod === 'minimal') {
        const stub = {
          save(): void {
            saveCalls += 1;
          },
          restore(): void {
            restoreCalls += 1;
          },
        };
        return {
          ctx: stub as unknown as CanvasRenderingContext2D,
          getCounts: () => ({ saveCalls, restoreCalls, opCalls }),
        };
      }
      const stub: Record<string, unknown> = {
        globalAlpha: 1,
        save(): void {
          saveCalls += 1;
        },
        restore(): void {
          restoreCalls += 1;
        },
        fillRect(): void {
          opCalls += 1;
        },
        beginPath(): void {
          opCalls += 1;
        },
        moveTo(): void {
          opCalls += 1;
        },
        lineTo(): void {
          opCalls += 1;
        },
        closePath(): void {
          opCalls += 1;
        },
        stroke(): void {
          opCalls += 1;
        },
        fill(): void {
          opCalls += 1;
        },
        rect(): void {
          opCalls += 1;
        },
        clip(): void {
          opCalls += 1;
        },
      };
      if (omitMethod !== undefined) {
        delete stub[omitMethod];
      }
      return {
        ctx: stub as unknown as CanvasRenderingContext2D,
        getCounts: () => ({ saveCalls, restoreCalls, opCalls }),
      };
    };

    for (const [label, omit] of [
      ['minimal {save, restore} stub', 'minimal'],
      ['missing closePath stub', 'closePath'],
      ['missing stroke stub', 'stroke'],
      ['missing fill stub', 'fill'],
    ] as const) {
      const handle = makeMethodCountingStub(omit);
      expect(
        () => drawSealCourtAmbientOverlay(handle.ctx, sealCells, 0, 0, 48, theme3, 0.5, 2, 2),
        label,
      ).not.toThrow();
      expect(handle.getCounts(), `${label}: 0-save / 0-op`).toEqual({
        saveCalls: 0,
        restoreCalls: 0,
        opCalls: 0,
      });
    }

    for (const badCtx of [undefined, 42, 'ctx'] as const) {
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            badCtx as unknown as CanvasRenderingContext2D,
            sealCells,
            0,
            0,
            48,
            theme3,
            0.5,
          ),
        `primitive/undefined ctx=${String(badCtx)}`,
      ).not.toThrow();
    }

    // 1d. Full drawDungeonViewport with Spy DOM: Floor 3 emits live verdigris runes & diamond embers; Floors 1/2/4/5 emit 0 3F ambient ops
    activeDom = installSpyDom();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const vpRec = createRecordingCtx();
      const view = buildFloorRoomView(floor, {
        playerX: 4,
        playerY: 3,
        withSealLandmarks: false,
      });
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.95, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(vpRec.forbiddenCalls).toEqual([]);
      const f3Runes = vpRec.strokes.filter(isSealCourtRuneStroke);
      const f3Embers = vpRec.fills.filter(isSealCourtEmberFill);
      if (floor === 3) {
        expect(
          f3Runes.length,
          'Floor 3 drawDungeonViewport must emit live verdigris chamfered seal runes',
        ).toBeGreaterThanOrEqual(4);
        expect(
          f3Embers.length,
          'Floor 3 drawDungeonViewport must emit live antique-gold diamond incense embers',
        ).toBeGreaterThanOrEqual(6);
      } else {
        expect(f3Runes, `Floor ${floor} drawDungeonViewport must emit 0 3F verdigris runes`).toHaveLength(0);
        expect(f3Embers, `Floor ${floor} drawDungeonViewport must emit 0 3F diamond embers`).toHaveLength(0);
      }
    }

    // 1e. Strict Z-order guarantee (R16): 3F ambient overlay MUST render BEFORE Pass 2b drawFloorRoomSeal
    //     AND BEFORE Pass 2c drawPatrolLanternBeacon so room seals & floating beacons stay crisp on top!
    disposeTileCaches();
    const zRec = createRecordingCtx();
    const zView = buildFloorRoomView(3, {
      playerX: 3,
      playerY: 3,
      withBossSeal: true,
      patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
    });
    drawDungeonViewport(zRec.ctx, zView, VIEWPORT.width, VIEWPORT.height, 0.95, {
      skipPlayerToken: true,
    });
    expect(zRec.getSaveDepth()).toBe(0);

    const ambientRunes = zRec.strokes.filter(isSealCourtRuneStroke);
    const ambientEmbers = zRec.fills.filter(isSealCourtEmberFill);
    expect(ambientRunes.length).toBeGreaterThanOrEqual(2);
    expect(ambientEmbers.length).toBeGreaterThanOrEqual(4);

    const maxAmbientSeq = Math.max(
      ...ambientRunes.map((s) => s.seq),
      ...ambientEmbers.map((f) => f.seq),
    );

    // Pass 2b animated 'boss' floor seal emits pulsing PALETTE.amberBright outer crest arc strokes
    const bossFloorSealStrokes = zRec.strokes.filter(
      (s) => s.arcs.length > 0 && s.style === PALETTE.amberBright,
    );
    expect(bossFloorSealStrokes.length, 'Pass 2b boss floor seal arc strokes present').toBeGreaterThanOrEqual(1);
    const minBossSealSeq = Math.min(...bossFloorSealStrokes.map((s) => s.seq));

    // Pass 2c patrol lantern beacon emits PALETTE.textPrimary spark arc fill
    const patrolSparkFills = zRec.fills.filter(
      (f) => f.style === PALETTE.textPrimary && f.arcs.length > 0,
    );
    expect(patrolSparkFills.length, 'Pass 2c patrol lantern spark fill present').toBeGreaterThanOrEqual(1);
    const minPatrolBeaconSeq = Math.min(...patrolSparkFills.map((f) => f.seq));

    expect(
      maxAmbientSeq,
      `3F ambient overlay (maxSeq=${maxAmbientSeq}) MUST render strictly BEFORE Pass 2b drawFloorRoomSeal (minSeq=${minBossSealSeq})`,
    ).toBeLessThan(minBossSealSeq);
    expect(
      maxAmbientSeq,
      `3F ambient overlay (maxSeq=${maxAmbientSeq}) MUST render strictly BEFORE Pass 2c drawPatrolLanternBeacon (minSeq=${minPatrolBeaconSeq})`,
    ).toBeLessThan(minPatrolBeaconSeq);
  });

  it('2. animates far-from-lantern bare 3F corridors & rooms via even-parity antique-bronze plinth anchors, covers 6 non-glowing landmarks while dispelling boss/exit & framing patrol-lantern cardinal rings, and breathes smoothly across 4.8s, degenerate times & ts ∈ [12..48]', () => {
    const theme3 = FLOOR_THEMES[3];
    const originX = 100;
    const originY = 80;
    const tileSize = 48;

    // 2a. Bare 10x1 horizontal corridor (y=2), bare 1x10 vertical corridor (x=3), and bare 7x5 room
    //     with ZERO patrol lanterns, ZERO landmarks, and NO player MUST emit live runes & embers strictly on even-parity ((gx+gy)&1)===0 bronze plinth anchors!
    const hCorridor: DungeonRenderCell[] = [];
    for (let x = 1; x <= 10; x += 1) {
      hCorridor.push(makeCell(x, 2, { marker: 'none' }));
    }
    const vCorridor: DungeonRenderCell[] = [];
    for (let y = 1; y <= 10; y += 1) {
      vCorridor.push(makeCell(3, y, { marker: 'none' }));
    }
    const bareRoom: DungeonRenderCell[] = [];
    for (let y = 1; y <= 5; y += 1) {
      for (let x = 1; x <= 7; x += 1) {
        bareRoom.push(makeCell(x, y, { marker: 'none' }));
      }
    }

    for (const [label, cells] of [
      ['10x1 horizontal bronze corridor', hCorridor],
      ['1x10 vertical bronze corridor', vCorridor],
      ['7x5 bare seal court room', bareRoom],
    ] as const) {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(rec.ctx, cells, originX, originY, tileSize, theme3, 1.2);
      expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
      const runes = rec.strokes.filter(isSealCourtRuneStroke);
      const embers = rec.fills.filter(isSealCourtEmberFill);
      expect(runes.length, `${label}: sparse bronze plinth anchors emit verdigris runes`).toBeGreaterThanOrEqual(2);
      expect(runes.length, `${label}: respects 8-emitter cap`).toBeLessThanOrEqual(8);
      expect(embers.length, `${label}: sparse bronze plinth anchors emit gold diamond embers`).toBeGreaterThanOrEqual(
        runes.length,
      );
      expect(rec.counts.strokeStyleWrites).toBeLessThanOrEqual(1);
      expect(rec.counts.fillStyleWrites).toBeLessThanOrEqual(1);

      // Every Tier-4 ambient anchor MUST satisfy even checkerboard parity ((gx + gy) & 1) === 0 (zero cardinal adjacency!)
      const coordSet = new Set<string>();
      for (const r of runes) {
        expect(r.bounds).not.toBeNull();
        if (r.bounds !== null) {
          const gx = Math.round((r.bounds.cx - originX) / tileSize - 0.5);
          const gy = Math.round((r.bounds.cy - originY) / tileSize - 0.5);
          expect(((gx + gy) & 1), `${label}: anchor (${gx},${gy}) must be even parity`).toBe(0);
          coordSet.add(`${gx},${gy}`);
        }
      }
      for (const key of coordSet) {
        const [gxStr, gyStr] = key.split(',');
        const gx = Number(gxStr);
        const gy = Number(gyStr);
        expect(coordSet.has(`${gx + 1},${gy}`), `${label}: no cardinal east neighbor`).toBe(false);
        expect(coordSet.has(`${gx},${gy + 1}`), `${label}: no cardinal south neighbor`).toBe(false);
      }
    }

    // 2b. Non-glowing 3F landmarks (altar, elite, vault, sanctuary, relic, entrance) emit focal runes & embers;
    //     pulsing-aura 'boss' & 'exit' tiles emit ZERO Pass A/B ops (even with player overlap or plinth parity)
    const nonGlowingLandmarks: readonly RoomMarker[] = [
      'altar',
      'elite',
      'vault',
      'sanctuary',
      'relic',
      'entrance',
    ];
    const glowingLandmarks: readonly RoomMarker[] = ['boss', 'exit'];
    const landmarkCells: DungeonRenderCell[] = [
      ...nonGlowingLandmarks.map((marker, idx) => makeCell(idx + 1, 2, { marker })),
      // Place 'boss' at even-parity plinth anchor (3, 1) and 'exit' at (4, 2)
      makeCell(3, 1, { marker: 'boss' }),
      makeCell(4, 4, { marker: 'exit' }),
    ];
    const lmRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(lmRec.ctx, landmarkCells, 0, 0, tileSize, theme3, 1.2, 3, 1);
    const lmRunes = lmRec.strokes.filter(isSealCourtRuneStroke);
    const lmEmbers = lmRec.fills.filter(isSealCourtEmberFill);
    expect(lmRunes).toHaveLength(nonGlowingLandmarks.length);
    expect(lmEmbers.length).toBeGreaterThanOrEqual(nonGlowingLandmarks.length);
    for (const s of lmRunes) {
      const gx = s.bounds !== null ? Math.floor(s.bounds.cx / tileSize) : -1;
      const gy = s.bounds !== null ? Math.floor(s.bounds.cy / tileSize) : -1;
      expect(`${gx},${gy}`).not.toBe('3,1');
      expect(`${gx},${gy}`).not.toBe('4,4');
    }
    for (const f of lmEmbers) {
      const gx = f.bounds !== null ? Math.floor(f.bounds.cx / tileSize) : -1;
      const gy = f.bounds !== null ? Math.floor(f.bounds.cy / tileSize) : -1;
      expect(`${gx},${gy}`).not.toBe('3,1');
      expect(`${gx},${gy}`).not.toBe('4,4');
    }
    // Isolated boss & exit tiles with player standing directly on them still emit 0 ops
    for (const marker of glowingLandmarks) {
      const gRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(gRec.ctx, [makeCell(3, 1, { marker })], 0, 0, tileSize, theme3, 1.2, 3, 1);
      expect(gRec.strokes, `${marker} tile must emit 0 Pass A runes`).toHaveLength(0);
      expect(gRec.fills, `${marker} tile must emit 0 Pass B embers`).toHaveLength(0);
    }

    // 2c. Patrol lantern center tile emits ZERO Pass A/B ops (+0% lift even with player overlap or plinth anchor),
    //     while Loop 1 frames visible walkable non-boss/non-exit/non-lantern cardinal neighbors at focal tier!
    const lanternRingCells: readonly DungeonRenderCell[] = [
      makeCell(4, 1, { marker: 'none' }), // patrol lantern #1 + player center tile (MUST be 0 ops!)
      makeCell(3, 1, { marker: 'none' }), // West visible walkable neighbor (focal!)
      makeCell(4, 2, { marker: 'none' }), // South visible walkable neighbor (focal!)
      makeCell(5, 1, { marker: 'boss' }), // East boss neighbor (dispelled -> 0 ops!)
      makeCell(4, 0, { walkable: false, marker: 'none' }), // North wall neighbor (0 ops!)
    ];
    const ringRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      ringRec.ctx,
      lanternRingCells,
      originX,
      originY,
      tileSize,
      theme3,
      1.2,
      4,
      1,
      640,
      480,
      [{ x: 4, y: 1, lightRadius: 3 }],
    );
    const ringRunes = ringRec.strokes.filter(isSealCourtRuneStroke);
    const ringEmbers = ringRec.fills.filter(isSealCourtEmberFill);
    const ringTileKeys = new Set(
      ringRunes.map((s) =>
        s.bounds !== null
          ? `${Math.floor((s.bounds.cx - originX) / tileSize)},${Math.floor((s.bounds.cy - originY) / tileSize)}`
          : 'none',
      ),
    );
    expect(ringTileKeys).toEqual(new Set(['3,1', '4,2']));
    expect(ringTileKeys.has('4,1')).toBe(false);
    expect(ringTileKeys.has('5,1')).toBe(false);
    expect(ringTileKeys.has('4,0')).toBe(false);
    for (const f of ringEmbers) {
      expect(f.bounds).not.toBeNull();
      if (f.bounds !== null) {
        const key = `${Math.floor((f.bounds.cx - originX) / tileSize)},${Math.floor((f.bounds.cy - originY) / tileSize)}`;
        expect(key === '3,1' || key === '4,2', `ember fell on unexpected tile ${key}`).toBe(true);
      }
    }

    // Two adjacent patrol lanterns at (3, 1) and (4, 1) mutually exclude each other's center tile
    const adjLanternCells: readonly DungeonRenderCell[] = [
      makeCell(2, 1, { marker: 'none' }),
      makeCell(3, 1, { marker: 'none' }),
      makeCell(4, 1, { marker: 'none' }),
      makeCell(5, 1, { marker: 'none' }),
    ];
    const adjRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      adjRec.ctx,
      adjLanternCells,
      0,
      0,
      tileSize,
      theme3,
      1.2,
      undefined,
      undefined,
      640,
      480,
      [
        { x: 3, y: 1, lightRadius: 3 },
        { x: 4, y: 1, lightRadius: 3 },
      ],
    );
    const adjTileKeys = new Set(
      adjRec.strokes.map((s) =>
        s.bounds !== null
          ? `${Math.floor(s.bounds.cx / tileSize)},${Math.floor(s.bounds.cy / tileSize)}`
          : 'none',
      ),
    );
    expect(adjTileKeys).toEqual(new Set(['2,1', '5,1']));

    // 2d. Smooth 4.8s breathing radius/alpha & upward diamond ember drift across t = 0, 1.2, 2.4, 3.6
    const singleCell: readonly DungeonRenderCell[] = [makeCell(3, 2, { marker: 'altar' })];
    const expectedCx = originX + (3 + 0.5) * tileSize;
    const expectedCy = originY + (2 + 0.5) * tileSize;

    const sampleSnapshot = (t: number) => {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(rec.ctx, singleCell, originX, originY, tileSize, theme3, t);
      expect(rec.getSaveDepth()).toBe(0);
      const rune = rec.strokes[0];
      const embers = rec.fills.map((f) => ({
        cx: f.bounds?.cx ?? Number.NaN,
        cy: f.bounds?.cy ?? Number.NaN,
      }));
      return {
        runeWidth: rune?.bounds?.width ?? Number.NaN,
        runeAlpha: rune?.alpha ?? Number.NaN,
        embers,
      };
    };

    const s0 = sampleSnapshot(0);
    const s12 = sampleSnapshot(1.2);
    const s24 = sampleSnapshot(2.4);
    const s36 = sampleSnapshot(3.6);

    for (const snap of [s0, s12, s24, s36]) {
      expect(Number.isFinite(snap.runeWidth) && Number.isFinite(snap.runeAlpha)).toBe(true);
      expect(snap.embers.length).toBeGreaterThanOrEqual(1);
      expect(snap.embers.length).toBeLessThanOrEqual(2);
      for (const pt of snap.embers) {
        expect(Number.isFinite(pt.cx) && Number.isFinite(pt.cy)).toBe(true);
        expect(Math.abs(pt.cx - expectedCx)).toBeLessThanOrEqual(tileSize * 0.4);
        expect(Math.abs(pt.cy - expectedCy)).toBeLessThanOrEqual(tileSize * 0.42);
      }
    }

    const serialize = (snap: ReturnType<typeof sampleSnapshot>): string =>
      `${snap.runeWidth.toFixed(2)}:${snap.runeAlpha.toFixed(4)}|${snap.embers
        .map((e) => `${e.cx.toFixed(2)},${e.cy.toFixed(2)}`)
        .join(';')}`;
    expect(new Set([serialize(s0), serialize(s12), serialize(s24), serialize(s36)]).size).toBe(4);

    // Deterministic repeatability at identical timestamp
    expect(sampleSnapshot(1.2)).toEqual(s12);

    // 2e. Degenerate times (NaN, +Infinity, -Infinity, -0) match t = 0 deterministically without throwing
    const refZero = createRecordingCtx();
    drawSealCourtAmbientOverlay(refZero.ctx, singleCell, originX, originY, tileSize, theme3, 0);

    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      const badRec = createRecordingCtx();
      expect(() =>
        drawSealCourtAmbientOverlay(badRec.ctx, singleCell, originX, originY, tileSize, theme3, badT),
      ).not.toThrow();
      expect(badRec.getSaveDepth()).toBe(0);
      expect(badRec.strokes).toEqual(refZero.strokes);
      expect(badRec.fills).toEqual(refZero.fills);
    }

    // Negative finite time renders cleanly with finite coords & positive alphas
    const negRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(negRec.ctx, singleCell, originX, originY, tileSize, theme3, -2.15),
    ).not.toThrow();
    expect(negRec.strokes).toHaveLength(1);
    expect(negRec.fills.length).toBeGreaterThanOrEqual(1);
    for (const s of negRec.strokes) {
      expect(Number.isFinite(s.alpha) && s.alpha > 0).toBe(true);
    }
    for (const f of negRec.fills) {
      expect(Number.isFinite(f.alpha) && f.alpha > 0).toBe(true);
    }

    // 2f. Full tileSize sweep ts ∈ [12, 16, 20, 24, 32, 48]: every rune & diamond ember vertex stays
    //     finite, positive-radius, 100% inside single tile [tx, tx+ts] × [ty, ty+ts], clears plinth
    //     Variant A inner bronze core (|ex - cx| - drx > 0.068*ts), and preserves sinEnv radius breathing!
    const testSizes = [12, 16, 20, 24, 32, 48] as const;
    const sweepTimes = [0.2, 0.85, 1.5, 2.15, 2.9, 3.65, 4.3] as const;
    const txCell = 3;
    const tyCell = 2;
    const singleSweepCell: readonly DungeonRenderCell[] = [makeCell(txCell, tyCell, { marker: 'altar' })];

    for (const ts of testSizes) {
      const tx0 = originX + txCell * ts;
      const ty0 = originY + tyCell * ts;
      const tx1 = tx0 + ts;
      const ty1 = ty0 + ts;
      const tileCx = tx0 + ts * 0.5;
      const observedEmberWidths = new Set<string>();

      for (const sampleT of sweepTimes) {
        const rec = createRecordingCtx();
        drawSealCourtAmbientOverlay(rec.ctx, singleSweepCell, originX, originY, ts, theme3, sampleT);
        expect(rec.getSaveDepth(), `ts=${ts}, t=${sampleT}: saveDepth === 0`).toBe(0);
        const runes = rec.strokes.filter(isSealCourtRuneStroke);
        const embers = rec.fills.filter(isSealCourtEmberFill);
        expect(runes, `ts=${ts}, t=${sampleT}: 1 rune`).toHaveLength(1);
        expect(embers.length, `ts=${ts}, t=${sampleT}: 1..2 embers`).toBeGreaterThanOrEqual(1);

        for (const s of runes) {
          expect(s.points).toHaveLength(16);
          expect(s.bounds).not.toBeNull();
          const halfLw = s.lineWidth * 0.5;
          if (s.bounds !== null) {
            expect(s.bounds.width).toBeGreaterThan(0);
            expect(s.bounds.height).toBeGreaterThan(0);
            expect(s.bounds.width).toBeGreaterThanOrEqual(ts * 0.719);
            expect(s.bounds.width).toBeLessThanOrEqual(ts * 0.821);
          }
          for (const pt of s.points) {
            expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
            expect(pt.x - halfLw, `ts=${ts}: rune left in tile`).toBeGreaterThanOrEqual(tx0);
            expect(pt.x + halfLw, `ts=${ts}: rune right in tile`).toBeLessThanOrEqual(tx1);
            expect(pt.y - halfLw, `ts=${ts}: rune top in tile`).toBeGreaterThanOrEqual(ty0);
            expect(pt.y + halfLw, `ts=${ts}: rune bottom in tile`).toBeLessThanOrEqual(ty1);
          }
        }

        for (const f of embers) {
          expect(f.points).toHaveLength(4);
          expect(f.bounds).not.toBeNull();
          if (f.bounds !== null) {
            const drx = f.bounds.width * 0.5;
            const dry = f.bounds.height * 0.5;
            expect(drx, `ts=${ts}: drx > 0`).toBeGreaterThan(0);
            expect(dry, `ts=${ts}: dry > 0`).toBeGreaterThan(0);
            expect(drx, `ts=${ts}: drx >= 0.95`).toBeGreaterThanOrEqual(0.95 - 1e-6);
            expect(dry / drx, `ts=${ts}: 1.38 aspect ratio`).toBeCloseTo(1.38, 2);
            // Strictly clears plinth Variant A inner bronze core (±0.062*ts)
            expect(
              Math.abs(f.bounds.cx - tileCx) - drx,
              `ts=${ts}, t=${sampleT}: ember clears inner core > 0.068*ts`,
            ).toBeGreaterThan(0.068 * ts);
            observedEmberWidths.add(drx.toFixed(3));
          }
          for (const pt of f.points) {
            expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
            expect(pt.x, `ts=${ts}: ember x >= tx0`).toBeGreaterThanOrEqual(tx0);
            expect(pt.x, `ts=${ts}: ember x <= tx1`).toBeLessThanOrEqual(tx1);
            expect(pt.y, `ts=${ts}: ember y >= ty0`).toBeGreaterThanOrEqual(ty0);
            expect(pt.y, `ts=${ts}: ember y <= ty1`).toBeLessThanOrEqual(ty1);
          }
        }
      }

      // Remove 1.35px floor bloat: ts >= 20 retains dynamic sinEnv breathing, ts = 12/16 stays crisp at 0.95px
      if (ts >= 20) {
        expect(
          observedEmberWidths.size,
          `ts=${ts}: ember radius must breathe dynamically across sinEnv (not flat-clamped)`,
        ).toBeGreaterThanOrEqual(2);
      } else {
        expect(
          Array.from(observedEmberWidths).every((w) => Number(w) <= 0.96),
          `ts=${ts}: small-tile ember drx stays slim at 0.95px (not 1.35px)`,
        ).toBe(true);
      }
    }
  });

  it('3. strictly clips to visibleWalkableCells via horizontal run-length merging (0 wall/fog leak), enforces 8-emitter cap, integer dedup, exact single-tile reachX/reachY pre-cap off-screen cull, and <= 2 style writes/frame', () => {
    const theme3 = FLOOR_THEMES[3];
    const tileSize = 48;
    const originX = 96;
    const originY = 48;

    // 3a. Mixed room with contiguous horizontal walkable runs separated by walls/explored/hidden tiles,
    //     plus far-away visible walkable non-anchor cell at (17, 2) (odd parity -> never sparse anchor).
    const allowedVisibleWalkable = new Set<string>();
    const mixedCells: DungeonRenderCell[] = [];
    const rawGridSpecs: readonly (readonly [number, number, boolean, FogState, RoomMarker])[] = [
      [1, 2, true, 'visible', 'altar'],
      [2, 2, true, 'visible', 'vault'],
      [3, 2, true, 'visible', 'relic'],
      [4, 2, false, 'visible', 'boss'],
      [5, 2, true, 'visible', 'none'],
      [6, 2, true, 'visible', 'none'],
      [1, 3, true, 'visible', 'none'],
      [2, 3, true, 'visible', 'none'],
      [3, 3, true, 'visible', 'none'],
      [4, 3, true, 'explored', 'relic'],
      [5, 3, true, 'hidden', 'altar'],
      [6, 3, true, 'visible', 'none'],
      [0, 2, false, 'hidden', 'none'],
      [17, 2, true, 'visible', 'none'],
    ];
    for (const [x, y, walkable, fog, marker] of rawGridSpecs) {
      mixedCells.push(makeCell(x, y, { walkable, fog, marker }));
      if (walkable && fog === 'visible') {
        allowedVisibleWalkable.add(`${x},${y}`);
      }
    }

    // Hostile wall/explored/hidden patrol lanterns — none may become emitters
    const hostilePatrols: readonly PatrolLanternRenderItem[] = [
      { x: 4, y: 2, lightRadius: 3 },
      { x: 4, y: 3, lightRadius: 3 },
      { x: 5, y: 3, lightRadius: 3 },
    ];

    // Shuffled cell order proves zero-alloc in-place sort merges runs cleanly
    const shuffledMixed = [
      mixedCells[5],
      mixedCells[2],
      mixedCells[0],
      mixedCells[8],
      mixedCells[1],
      mixedCells[6],
      mixedCells[4],
      mixedCells[7],
      mixedCells[3],
      mixedCells[9],
      mixedCells[10],
      mixedCells[11],
      mixedCells[12],
      mixedCells[13],
    ].filter((c): c is DungeonRenderCell => c !== undefined);

    const clipRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      clipRec.ctx,
      shuffledMixed,
      originX,
      originY,
      tileSize,
      theme3,
      1.2,
      undefined,
      undefined,
      1280,
      720,
      hostilePatrols,
    );
    expect(clipRec.counts.clip).toBe(1);
    expect(clipRec.getSaveDepth()).toBe(0);

    const clipRects = clipRec.clips[0]?.rects ?? [];
    expect(clipRects.length).toBeGreaterThanOrEqual(1);
    expect(clipRects.length).toBeLessThan(allowedVisibleWalkable.size);

    const coveredTiles = new Set<string>();
    for (const r of clipRects) {
      expect(r.h).toBeCloseTo(tileSize, 6);
      const startGx = Math.round((r.x - originX) / tileSize);
      const gy = Math.round((r.y - originY) / tileSize);
      const spanTiles = Math.round(r.w / tileSize);
      expect(spanTiles).toBeGreaterThanOrEqual(1);
      expect(r.x).toBeCloseTo(originX + startGx * tileSize, 6);
      expect(r.y).toBeCloseTo(originY + gy * tileSize, 6);
      expect(r.w).toBeCloseTo(spanTiles * tileSize, 6);
      for (let dx = 0; dx < spanTiles; dx += 1) {
        const key = `${startGx + dx},${gy}`;
        expect(
          allowedVisibleWalkable.has(key),
          `Merged clip rect leaked onto non-visible-walkable tile (${key})`,
        ).toBe(true);
        coveredTiles.add(key);
      }
    }
    expect(coveredTiles.has('1,2')).toBe(true);
    expect(coveredTiles.has('2,2')).toBe(true);
    expect(coveredTiles.has('3,2')).toBe(true);
    expect(coveredTiles.has('17,2')).toBe(false);
    // Horizontal run-length merging coalesced (1,2)-(2,2)-(3,2) into a single 3-tile run (w >= 3 * tileSize)
    expect(clipRects.some((r) => r.w >= tileSize * 3 - 1e-6)).toBe(true);

    // 3b. 8-emitter cap, integer (gx, gy) dedup, patrol-lantern ring & landmark priority over player,
    //     zero stacking on patrol-lantern center / boss / exit tiles, and <= 2 total style writes/frame
    const tileKeyOfRune = (s: RecordedStrokeOp): string => {
      if (s.bounds === null) return 'none';
      return `${Math.floor(s.bounds.cx / tileSize)},${Math.floor(s.bounds.cy / tileSize)}`;
    };

    const manyCells: DungeonRenderCell[] = [
      // Patrol lantern sits at (2, 1): center tile (2, 1) MUST be skipped while cardinal neighbors (1, 1) & (3, 1) activate!
      makeCell(1, 1, { marker: 'none' }),
      makeCell(2, 1, { marker: 'altar' }),
      makeCell(3, 1, { marker: 'none' }),
      // Duplicate integer landmark at (5, 1) & (5.04, 1.02) deduplicates to 1 emitter
      makeCell(5, 1, { marker: 'altar' }),
      makeCell(5.04, 1.02, { marker: 'relic' }),
      // Pulsing boss & exit MUST be skipped
      makeCell(6, 1, { marker: 'boss' }),
      makeCell(7, 1, { marker: 'exit' }),
    ];
    const nonGlowingMarkers: readonly RoomMarker[] = [
      'altar',
      'elite',
      'vault',
      'sanctuary',
      'relic',
      'entrance',
    ];
    for (let i = 0; i < 8; i += 1) {
      manyCells.push(makeCell(i + 8, 1, { marker: nonGlowingMarkers[i % nonGlowingMarkers.length] ?? 'altar' }));
    }
    // Non-overlapping player tile far below
    manyCells.push(makeCell(1, 5, { marker: 'none' }));

    const patrolsForCap: readonly PatrolLanternRenderItem[] = [
      { x: 2, y: 1, lightRadius: 3 },
      { x: 2.04, y: 0.96, lightRadius: 3 },
    ];

    const capRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      capRec.ctx,
      manyCells,
      0,
      0,
      tileSize,
      theme3,
      1.1,
      1,
      5,
      1600,
      600,
      patrolsForCap,
    );
    expect(capRec.getSaveDepth()).toBe(0);
    expect(capRec.counts.strokeStyleWrites).toBeLessThanOrEqual(1);
    expect(capRec.counts.fillStyleWrites).toBeLessThanOrEqual(1);
    expect(capRec.counts.strokeStyleWrites + capRec.counts.fillStyleWrites).toBeLessThanOrEqual(2);

    const runesByTile = new Map<string, number>();
    for (const s of capRec.strokes) {
      const key = tileKeyOfRune(s);
      runesByTile.set(key, (runesByTile.get(key) ?? 0) + 1);
    }
    expect(runesByTile.size).toBe(8);
    // Patrol lantern center (2, 1) & pulsing boss/exit (6, 1)/(7, 1) have 0 ops; cardinal neighbors (1, 1) & (3, 1) have 1 each
    expect(runesByTile.has('2,1')).toBe(false);
    expect(runesByTile.has('6,1')).toBe(false);
    expect(runesByTile.has('7,1')).toBe(false);
    expect(runesByTile.get('1,1')).toBe(1);
    expect(runesByTile.get('3,1')).toBe(1);
    expect(runesByTile.get('5,1')).toBe(1);
    // Saturated 8 focal emitters take priority over non-overlapping player at (1, 5)
    expect(runesByTile.has('1,5')).toBe(false);

    // 3c. Pre-cap off-screen culling with exact single-tile reachX/reachY bounds (<= 0.5 * tileSize):
    //     both far off-screen AND 1-tile flush-outside buffer focal tiles placed AHEAD of 2 on-screen focal tiles
    //     MUST be culled before cap (zero off-screen slot starvation)!
    const vpW = 320;
    const vpH = 240;
    const offAndOnCells: readonly DungeonRenderCell[] = [
      // 4 flush-outside buffer tiles (just 1 tile outside viewport on all 4 edges)
      makeCell(-1, 1, { marker: 'altar' }),
      makeCell(1, -1, { marker: 'elite' }),
      makeCell(7, 2, { marker: 'vault' }),
      makeCell(2, 5, { marker: 'sanctuary' }),
      // 9 far off-screen focal tiles
      makeCell(-5, 1, { marker: 'altar' }),
      makeCell(-6, 2, { marker: 'elite' }),
      makeCell(-7, 3, { marker: 'vault' }),
      makeCell(-8, 1, { marker: 'sanctuary' }),
      makeCell(12, 1, { marker: 'relic' }),
      makeCell(13, 2, { marker: 'entrance' }),
      makeCell(14, 3, { marker: 'sanctuary' }),
      makeCell(2, 10, { marker: 'vault' }),
      makeCell(3, 11, { marker: 'relic' }),
      // 2 on-screen visible non-glowing focal tiles + on-screen boss/exit AFTER the 13 off-screen tiles
      makeCell(2, 2, { marker: 'altar' }),
      makeCell(4, 2, { marker: 'vault' }),
      makeCell(3, 2, { marker: 'boss' }),
      makeCell(5, 2, { marker: 'exit' }),
      // Far off-screen player cell
      makeCell(20, 20, { marker: 'none' }),
    ];
    const cullRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(cullRec.ctx, offAndOnCells, 0, 0, tileSize, theme3, 1.1, 20, 20, vpW, vpH);
    const culledTiles = new Set(cullRec.strokes.map(tileKeyOfRune));
    expect(culledTiles).toEqual(new Set(['2,2', '4,2']));
  });

  it('4. enforces real 3-layer L <= 0.024 & >= 4.5:1 WCAG AA + Machado P/D/T over captured 3F vignette stops, floorBase/floorWash, recessed plinth well/clasps/Variant A inner core (geometry + photometry), 0 stacking on boss/exit/patrol-lantern center tiles, and 0 cache/alpha churn', () => {
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const floorBaseRgb = hexToRgb(p3.floorBase);
    const floorWashRgb = hexToRgb(p3.floorWash);
    const wallShadowInkRgb = hexToRgb(p3.wallShadowInk);
    const wallCapLum = rgbLuminance(hexToRgb(p3.wallCap));
    const accentMidRgb = hexToRgb(p3.accentMid);
    const runeRgb = hexToRgb(SEAL_COURT_VERDIGRIS_PATINA);
    const emberRgb = hexToRgb(p3.accentBright);

    // 4a. Find TRUE continuous analytic peaks (96-step coarse scan + 28-step golden-section refinement)
    //     directly from live drawSealCourtAmbientOverlay calls across focal (landmark & patrol neighbor),
    //     player, and Tier-4 plinth ambient tiers — never relying on coarse step * 0.1 sampling alone!
    const findContinuousPeak = (
      sampleFn: (t: number) => number,
      periodSec = 4.8,
    ): number => {
      const coarseSteps = 96;
      const dt = periodSec / coarseSteps;
      let bestT = 0;
      let bestVal = -1;
      for (let i = 0; i < coarseSteps; i += 1) {
        const t = i * dt;
        const v = sampleFn(t);
        if (v > bestVal) {
          bestVal = v;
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
        if (f1 < f2) {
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
      return Math.max(bestVal, f1, f2, sampleFn((lo + hi) * 0.5));
    };

    const focalOnly: readonly DungeonRenderCell[] = [makeCell(4, 1, { marker: 'altar' })];
    const lanternRingOnly: readonly DungeonRenderCell[] = [
      makeCell(4, 1, { marker: 'none' }),
      makeCell(5, 1, { marker: 'none' }),
    ];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(4, 1, { marker: 'none' })];
    // (3, 1) satisfies ((3 + 1) & 1) === 0 and deterministic floor:f3:plinth: anchor hash
    const ambientOnly: readonly DungeonRenderCell[] = [makeCell(3, 1, { marker: 'none' })];

    const measureAlphasAt = (
      cellsArg: readonly DungeonRenderCell[],
      t: number,
      px?: number,
      py?: number,
      lanterns?: readonly PatrolLanternRenderItem[],
    ) => {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(rec.ctx, cellsArg, 0, 0, 48, theme3, t, px, py, 640, 480, lanterns);
      expect(extractUniqueRgba(rec.styles)).toEqual([]);
      let runeA = 0;
      let emberA = 0;
      for (const s of rec.strokes) {
        expect(s.style).toBe(SEAL_COURT_VERDIGRIS_PATINA);
        if (s.alpha > runeA) runeA = s.alpha;
      }
      for (const f of rec.fills) {
        expect(f.style).toBe(p3.accentBright);
        if (f.alpha > emberA) emberA = f.alpha;
      }
      return { runeA, emberA };
    };

    const maxFocalRune = findContinuousPeak((t) => measureAlphasAt(focalOnly, t).runeA);
    const maxFocalEmber = findContinuousPeak((t) => measureAlphasAt(focalOnly, t).emberA);
    const maxLanternNeighborRune = findContinuousPeak(
      (t) => measureAlphasAt(lanternRingOnly, t, undefined, undefined, [{ x: 4, y: 1, lightRadius: 3 }]).runeA,
    );
    const maxLanternNeighborEmber = findContinuousPeak(
      (t) => measureAlphasAt(lanternRingOnly, t, undefined, undefined, [{ x: 4, y: 1, lightRadius: 3 }]).emberA,
    );
    const maxPlayerRune = findContinuousPeak((t) => measureAlphasAt(playerOnly, t, 4, 1).runeA);
    const maxPlayerEmber = findContinuousPeak((t) => measureAlphasAt(playerOnly, t, 4, 1).emberA);
    const maxAmbientRune = findContinuousPeak((t) => measureAlphasAt(ambientOnly, t).runeA);
    const maxAmbientEmber = findContinuousPeak((t) => measureAlphasAt(ambientOnly, t).emberA);

    // Calibrated decoupled visual hierarchy: focal (landmark & patrol-lantern neighbor) > player > ambient
    expect(maxFocalRune).toBeCloseTo(0.9, 5);
    expect(maxLanternNeighborRune).toBeCloseTo(maxFocalRune, 5);
    expect(maxFocalEmber).toBeCloseTo(0.0365, 5);
    expect(maxLanternNeighborEmber).toBeCloseTo(maxFocalEmber, 5);
    expect(maxPlayerRune).toBeCloseTo(0.8, 5);
    expect(maxPlayerRune).toBeLessThan(maxFocalRune);
    expect(maxPlayerEmber).toBeCloseTo(0.0295, 5);
    expect(maxPlayerEmber).toBeLessThan(maxFocalEmber);
    expect(maxAmbientRune).toBeCloseTo(0.7, 5);
    expect(maxAmbientRune).toBeLessThan(maxPlayerRune);
    expect(maxAmbientEmber).toBeCloseTo(0.022, 5);
    expect(maxAmbientEmber).toBeLessThan(maxPlayerEmber);

    // 4b. Capture REAL 3F vignette radial gradient addColorStop parameters from drawDungeonViewport (zero hardcoding!)
    disposeTileCaches();
    const vigVpRec = createRecordingCtx();
    drawDungeonViewport(
      vigVpRec.ctx,
      {
        floor: 3,
        width: 5,
        height: 5,
        playerX: 2,
        playerY: 2,
        cells: [makeCell(2, 2)],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const capturedVig = vigVpRec.radialGradients.find((g) => g.r0 > 0);
    expect(capturedVig, 'drawDungeonViewport(floor=3) must emit radial vignette gradient').toBeDefined();
    expect(capturedVig?.stops).toHaveLength(4);
    const capturedVigStops = (capturedVig?.stops ?? []).map((s) => ({
      offset: s.offset,
      ...parseRgba(s.color),
    }));
    expect(capturedVigStops.map((s) => s.offset)).toEqual([0, 0.62, 0.86, 1]);
    expect(capturedVigStops[0]?.alpha).toBe(0);
    expect(capturedVigStops[1]?.alpha).toBeGreaterThan(0.05);
    expect(capturedVigStops[3]?.alpha).toBeGreaterThan(0.5);

    // 4c. Geometric separation audit on Tier-4 plinth tiles across ts ∈ [16, 24, 32, 48] and full 4.8s cycle:
    //     Pass A stays strictly in outer band 0.36..0.41*ts (clearing recessed plinth well ±0.28*ts & inner core ±0.062*ts),
    //     Pass B stays strictly on outer lanes |ex - cx| - drx > 0.068*ts (clearing Variant A inner bronze core ±0.062*ts).
    for (const ts of [16, 24, 32, 48] as const) {
      const cx = (3 + 0.5) * ts;
      for (let step = 0; step < 24; step += 1) {
        const rec = createRecordingCtx();
        drawSealCourtAmbientOverlay(rec.ctx, ambientOnly, 0, 0, ts, theme3, step * 0.2);
        for (const s of rec.strokes.filter(isSealCourtRuneStroke)) {
          expect(s.bounds).not.toBeNull();
          if (s.bounds !== null) {
            const halfExt = s.bounds.width * 0.5;
            expect(halfExt, `plinth ts=${ts}: Pass A halfExtent >= 0.36*ts`).toBeGreaterThanOrEqual(
              0.36 * ts - 1e-6,
            );
            expect(halfExt, `plinth ts=${ts}: Pass A halfExtent <= 0.41*ts`).toBeLessThanOrEqual(
              0.41 * ts + 1e-6,
            );
            expect(halfExt - s.lineWidth * 0.5, `plinth ts=${ts}: Pass A inner edge clears plinth well`).toBeGreaterThan(
              0.29 * ts,
            );
          }
        }
        for (const f of rec.fills.filter(isSealCourtEmberFill)) {
          expect(f.bounds).not.toBeNull();
          if (f.bounds !== null) {
            const drx = f.bounds.width * 0.5;
            expect(
              Math.abs(f.bounds.cx - cx) - drx,
              `plinth ts=${ts}, step=${step}: Pass B clears Variant A ±0.062*ts inner bronze core`,
            ).toBeGreaterThan(0.068 * ts);
          }
        }
      }
    }

    // 4d. Real 3-layer sRGB + Machado 2009 P/D/T contrast across floorBase, floorWash, recessed plinth well,
    //     plinth bronze clasps (L=0.01917), and plinth Variant A inner bronze core (L=0.02100) + ALL captured 3F vignette stops
    const plinthCoreFaceRgb = blendRgb(floorWashRgb, wallShadowInkRgb, 0.18);
    const plinthVariantAInnerCoreRgb = blendRgb(accentMidRgb, plinthCoreFaceRgb, 0.22);
    const plinthBronzeClaspRgb = blendRgb(accentMidRgb, wallShadowInkRgb, 0.22);
    expect(rgbLuminance(wallShadowInkRgb)).toBeCloseTo(0.00409, 4);
    expect(rgbLuminance(plinthBronzeClaspRgb)).toBeCloseTo(0.01917, 4);
    expect(rgbLuminance(plinthVariantAInnerCoreRgb)).toBeCloseTo(0.021, 4);

    const fgTokens: readonly (readonly [string, string])[] = [
      // Core 7 foreground tokens verified explicitly alongside all 12 semantic/element/clan tokens
      ['textPrimary', PALETTE.textPrimary],
      ['textMuted', PALETTE.textMuted],
      ['foeOchre', PALETTE.foeOchre],
      ['allyTeal', PALETTE.allyTeal],
      ['amberPrimary', PALETTE.amberPrimary],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['textSecondary', PALETTE.textSecondary],
      ['amberBright', PALETTE.amberBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ['clanCorrode', PALETTE.clanCorrode],
      ['clanEcho', PALETTE.clanEcho],
      ['clanEmber', PALETTE.clanEmber],
      ['wallRimColor', p3.wallRimColor],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];

    const verifySurfaceAgainstAllTokens = (surfaceLabel: string, baseRgb: Rgb): void => {
      for (const stop of capturedVigStops) {
        const composed = blendRgb(stop.rgb, baseRgb, stop.alpha);
        const composedLum = rgbLuminance(composed);
        expect(
          composedLum,
          `${surfaceLabel} + vig@${stop.offset}(a=${stop.alpha}) L=${composedLum.toFixed(5)} <= 0.024`,
        ).toBeLessThanOrEqual(0.024);
        expect(
          composedLum,
          `${surfaceLabel} + vig@${stop.offset} L < L(wallCap)=${wallCapLum.toFixed(5)}`,
        ).toBeLessThan(wallCapLum);

        for (const [label, hex] of fgTokens) {
          const fgRgb = hexToRgb(hex);
          expect(
            lumContrast(rgbLuminance(fgRgb), composedLum),
            `${label} (${hex}) vs ${surfaceLabel} + vig@${stop.offset} [Normal] >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
          for (const [cvdName, matrix] of CVD_MATRICES) {
            expect(
              lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(composed, matrix)),
              `${label} (${hex}) vs ${surfaceLabel} + vig@${stop.offset} [${cvdName}] >= 4.5:1`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    };

    for (const [groundName, groundRgb] of [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['plinthRecessedWell(L=0.00409)', wallShadowInkRgb],
    ] as const) {
      const singleRune = blendRgb(runeRgb, groundRgb, maxFocalRune);
      const singleEmber = blendRgb(emberRgb, groundRgb, maxFocalEmber);
      const stackedAB = blendRgb(emberRgb, singleRune, maxFocalEmber);
      const stackedBA = blendRgb(runeRgb, singleEmber, maxFocalRune);
      verifySurfaceAgainstAllTokens(`${groundName}+singleRune(focal)`, singleRune);
      verifySurfaceAgainstAllTokens(`${groundName}+singleEmber(focal)`, singleEmber);
      verifySurfaceAgainstAllTokens(`${groundName}+stacked(A->B,focal)`, stackedAB);
      verifySurfaceAgainstAllTokens(`${groundName}+stacked(B->A,focal)`, stackedBA);
    }

    // Plinth bronze clasps (L=0.01917) with focal & ambient embers AND Variant A inner bronze core (L=0.02100) with ambient ember
    verifySurfaceAgainstAllTokens(
      'plinthBronzeClasp(L=0.01917)+focalEmber',
      blendRgb(emberRgb, plinthBronzeClaspRgb, maxFocalEmber),
    );
    verifySurfaceAgainstAllTokens(
      'plinthBronzeClasp(L=0.01917)+ambientEmber',
      blendRgb(emberRgb, plinthBronzeClaspRgb, maxAmbientEmber),
    );
    verifySurfaceAgainstAllTokens(
      'plinthVariantAInnerCore(L=0.02100)+ambientEmber',
      blendRgb(emberRgb, plinthVariantAInnerCoreRgb, maxAmbientEmber),
    );

    // 4e. Zero-stacking guarantee on boss, exit, and patrol-lantern center tiles in real drawDungeonViewport,
    //     while patrol-lantern visible walkable cardinal neighbors activate at focal tier!
    disposeTileCaches();
    const zeroStackRec = createRecordingCtx();
    const zeroStackView = buildFloorRoomView(3, {
      playerX: 4,
      playerY: 3,
      withBossSeal: true, // boss at (5, 3)
      patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
    });
    // Also mark (6, 3) as 'exit' so BOTH pulsing radial-glow room seals are tested in one live viewport call
    const exitCell = zeroStackView.cells.find((c) => c.x === 6 && c.y === 3);
    if (exitCell !== undefined) {
      (exitCell as { marker: RoomMarker }).marker = 'exit';
    }
    drawDungeonViewport(zeroStackRec.ctx, zeroStackView, VIEWPORT.width, VIEWPORT.height, 1.15, {
      skipPlayerToken: true,
    });
    expect(zeroStackRec.getSaveDepth()).toBe(0);

    // Compute exact screen rects for tiles (3,3) patrol lantern, (5,3) boss, (6,3) exit, and patrol cardinal neighbors
    const vpRawTileSize = Math.floor(
      Math.min(
        (VIEWPORT.width * 0.72) / zeroStackView.width,
        (VIEWPORT.height * 0.76) / zeroStackView.height,
      ),
    );
    const vpTileSize = Math.max(48, Math.min(64, vpRawTileSize));
    const vpOriginX = Math.round(VIEWPORT.width * 0.5 - (zeroStackView.playerX + 0.5) * vpTileSize);
    const vpOriginY = Math.round(VIEWPORT.height * 0.5 - (zeroStackView.playerY + 0.5) * vpTileSize);
    const pointInTile = (px: number, py: number, gx: number, gy: number): boolean => {
      const tx0 = vpOriginX + gx * vpTileSize;
      const ty0 = vpOriginY + gy * vpTileSize;
      return px >= tx0 && px <= tx0 + vpTileSize && py >= ty0 && py <= ty0 + vpTileSize;
    };

    const vpAmbientRunes = zeroStackRec.strokes.filter(isSealCourtRuneStroke);
    const vpAmbientEmbers = zeroStackRec.fills.filter(isSealCourtEmberFill);
    expect(vpAmbientRunes.length).toBeGreaterThanOrEqual(4);
    expect(vpAmbientEmbers.length).toBeGreaterThanOrEqual(6);

    for (const [label, gx, gy] of [
      ['patrolLantern(3,3)', 3, 3],
      ['boss(5,3)', 5, 3],
      ['exit(6,3)', 6, 3],
    ] as const) {
      const runesInTile = vpAmbientRunes.filter(
        (s) =>
          (s.bounds !== null && pointInTile(s.bounds.cx, s.bounds.cy, gx, gy)) ||
          s.points.some((pt) => pointInTile(pt.x, pt.y, gx, gy)),
      );
      const embersInTile = vpAmbientEmbers.filter(
        (f) =>
          (f.bounds !== null && pointInTile(f.bounds.cx, f.bounds.cy, gx, gy)) ||
          f.points.some((pt) => pointInTile(pt.x, pt.y, gx, gy)),
      );
      expect(runesInTile, `${label} must have 0 Pass A runes or vertices`).toHaveLength(0);
      expect(embersInTile, `${label} must have 0 Pass B embers or vertices`).toHaveLength(0);
    }
    // Cardinal neighbors (2,3), (4,3), (3,2), (3,4) of patrol lantern (3,3) MUST all emit focal runes & embers!
    for (const [ngx, ngy] of [
      [2, 3],
      [4, 3],
      [3, 2],
      [3, 4],
    ] as const) {
      const neighborRunes = vpAmbientRunes.filter(
        (s) => s.bounds !== null && pointInTile(s.bounds.cx, s.bounds.cy, ngx, ngy),
      );
      const neighborEmbers = vpAmbientEmbers.filter(
        (f) => f.bounds !== null && pointInTile(f.bounds.cx, f.bounds.cy, ngx, ngy),
      );
      expect(neighborRunes, `patrol lantern neighbor (${ngx},${ngy}) must emit focal rune`).toHaveLength(1);
      expect(
        neighborEmbers.length,
        `patrol lantern neighbor (${ngx},${ngy}) must emit >=1 focal ember`,
      ).toBeGreaterThanOrEqual(1);
    }

    // 4f. Full drawDungeonViewport with Spy DOM: 0 static rebakes, 0 vignette rebakes, 0 WITH_ALPHA_CACHE churn across 5 timestamps
    activeDom = installSpyDom();
    const main = createRecordingCtx();
    const view3F = buildFloorRoomView(3, {
      playerX: 4,
      playerY: 3,
      withSealLandmarks: true,
      patrolLanterns: [{ x: 3, y: 2, lightRadius: 3 }],
    });

    drawDungeonViewport(main.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(main.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    const timestamps = [0.25, 1.25, 2.35, 3.45, 4.55] as const;
    let baselineRgba: string[] | null = null;
    const animSnapshots: string[] = [];

    for (const t of timestamps) {
      staticCanvas?.handle.reset();
      vignetteCanvas?.handle.reset();
      main.reset();

      drawDungeonViewport(main.ctx, view3F, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
      });

      expect(main.getSaveDepth(), `t=${t}: saveDepth === 0`).toBe(0);
      expect(main.ctx.globalAlpha, `t=${t}: globalAlpha === 1`).toBe(1);
      expect(staticCanvas?.handle.counts.fillRect, `t=${t}: 0 static fillRects`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${t}: 0 static fills`).toBe(0);
      expect(staticCanvas?.handle.counts.stroke, `t=${t}: 0 static strokes`).toBe(0);
      expect(vignetteCanvas?.handle.counts.fillRect, `t=${t}: 0 vignette fillRects`).toBe(0);

      const runes = main.strokes.filter(isSealCourtRuneStroke);
      const embers = main.fills.filter(isSealCourtEmberFill);
      expect(runes.length, `t=${t}: live 3F verdigris runes emitted`).toBeGreaterThanOrEqual(4);
      expect(embers.length, `t=${t}: live 3F diamond embers emitted`).toBeGreaterThanOrEqual(6);
      animSnapshots.push(
        embers
          .map((f) => `${(f.bounds?.cx ?? 0).toFixed(1)},${(f.bounds?.cy ?? 0).toFixed(1)}`)
          .join(';'),
      );

      const rgbaTokens = extractUniqueRgba(main.styles);
      if (baselineRgba === null) {
        baselineRgba = rgbaTokens;
      } else {
        expect(rgbaTokens, `t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
      }
    }

    expect(new Set(animSnapshots).size).toBeGreaterThanOrEqual(4);
  });

  it('5. guards extreme finite overflow, clipRectCount === 0 early-out before save/clip, hostile globalAlpha modes, Pass A/B mid-draw throw unwind, scratch cleanup, releaseTileFloorCache, and static source hygiene', () => {
    const theme3 = FLOOR_THEMES[3];
    const tileSize = 48;
    const cells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'altar' }),
      makeCell(3, 2, { marker: 'none' }),
    ];

    // 5a. Extreme finite overflow rejected BEFORE ctx.save/clip
    const overflowTileRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      overflowTileRec.ctx,
      [makeCell(1, 1, { marker: 'altar' })],
      0,
      0,
      1.2e308,
      theme3,
      1.1,
      1,
      1,
    );
    expect(overflowTileRec.strokes).toHaveLength(0);
    expect(overflowTileRec.fills).toHaveLength(0);
    expect(overflowTileRec.counts.save).toBe(0);
    expect(overflowTileRec.getSaveDepth()).toBe(0);

    const overflowOriginRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      overflowOriginRec.ctx,
      [makeCell(0, 0, { marker: 'altar' })],
      -Number.MAX_VALUE,
      0,
      1e307,
      theme3,
      1.1,
    );
    expect(overflowOriginRec.strokes).toHaveLength(0);
    expect(overflowOriginRec.fills).toHaveLength(0);
    expect(overflowOriginRec.counts.save).toBe(0);
    expect(overflowOriginRec.getSaveDepth()).toBe(0);

    // 5b. clipRectCount === 0 early-out BEFORE ctx.save/clip (never draws unclipped!)
    let walkableReads = 0;
    const disappearingCell: DungeonRenderCell = {
      x: 2,
      y: 2,
      get walkable(): boolean {
        walkableReads += 1;
        return walkableReads <= 1;
      },
      fog: 'visible',
      marker: 'altar',
      hasLantern: false,
    };
    const zeroClipRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(zeroClipRec.ctx, [disappearingCell], 0, 0, tileSize, theme3, 1.1);
    expect(zeroClipRec.counts.save).toBe(0);
    expect(zeroClipRec.counts.clip).toBe(0);
    expect(zeroClipRec.strokes).toHaveLength(0);
    expect(zeroClipRec.fills).toHaveLength(0);
    expect(zeroClipRec.getSaveDepth()).toBe(0);

    // 5c. baseAlpha <= 0 early-out before save/clip
    const zeroAlphaRec = createRecordingCtx({ initialAlpha: 0 });
    drawSealCourtAmbientOverlay(zeroAlphaRec.ctx, cells, 0, 0, tileSize, theme3, 1.1);
    expect(zeroAlphaRec.counts.save).toBe(0);
    expect(zeroAlphaRec.counts.clip).toBe(0);
    expect(zeroAlphaRec.strokes).toHaveLength(0);
    expect(zeroAlphaRec.fills).toHaveLength(0);

    // 5d. Minimal Canvas2D stub without rect/clip still renders cleanly and balances save/restore
    const noClipRec = createRecordingCtx({ omitClipMethods: true, nonSnapshottingSaveRestore: true });
    expect(() =>
      drawSealCourtAmbientOverlay(noClipRec.ctx, cells, 0, 0, tileSize, theme3, 1.1, 3, 2),
    ).not.toThrow();
    expect(noClipRec.getSaveDepth()).toBe(0);
    expect(noClipRec.ctx.globalAlpha).toBe(1);
    expect(noClipRec.strokes).toHaveLength(2);
    expect(noClipRec.fills.length).toBeGreaterThanOrEqual(2);

    // 5e. Dirty player targets (wall/explored/hidden/NaN) and hostile patrolLantern entries fail closed
    //     Note: (4, 1) has odd parity ((4+1)&1 === 1), so it is NOT a sparse bronze plinth anchor!
    const dirtyCells: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: false, fog: 'visible', marker: 'none' }),
      makeCell(2, 1, { walkable: true, fog: 'explored', marker: 'none' }),
      makeCell(3, 1, { walkable: true, fog: 'hidden', marker: 'none' }),
      makeCell(4, 1, { walkable: true, fog: 'visible', marker: 'none' }),
    ];
    const hostilePatrols = [
      null,
      undefined,
      { x: Number.NaN, y: 1 },
      { x: Number.POSITIVE_INFINITY, y: 1 },
      { x: '4', y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ] as unknown as readonly PatrolLanternRenderItem[];

    for (const [px, py, expectedTiles] of [
      [1, 1, 0],
      [2, 1, 0],
      [3, 1, 0],
      [Number.NaN, 1, 0],
      [4.2, 0.9, 1],
    ] as const) {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        dirtyCells,
        0,
        0,
        tileSize,
        theme3,
        1.1,
        px,
        py,
        640,
        480,
        hostilePatrols,
      );
      expect(rec.strokes, `player=(${px},${py})`).toHaveLength(expectedTiles);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 5f. Non-snapshotting stub restores callerAlpha cleanly across multiple initial alphas
    for (const callerAlpha of [1, 0.78, 0.55] as const) {
      const rec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawSealCourtAmbientOverlay(rec.ctx, cells, 24, 24, tileSize, theme3, 1.15, 3, 2, 640, 480);
      expect(rec.ctx.globalAlpha, `callerAlpha=${callerAlpha}`).toBeCloseTo(callerAlpha, 6);
      expect(rec.counts.save).toBe(rec.counts.restore);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.strokes).toHaveLength(2);
      for (const s of rec.strokes) {
        expect(s.alpha).toBeLessThan(callerAlpha);
      }
      for (const f of rec.fills) {
        expect(f.alpha).toBeLessThan(callerAlpha);
      }
    }

    // 5g. All 3 hostile globalAlpha modes tolerate direct helper & 3F viewport without throwing
    const hostileModes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    activeDom = installSpyDom();
    for (const mode of hostileModes) {
      const directRec = createRecordingCtx({
        initialAlpha: 0.82,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(
        () => drawSealCourtAmbientOverlay(directRec.ctx, cells, 24, 24, tileSize, theme3, 1.15, 3, 2, 640, 480),
        `${mode}: direct drawSealCourtAmbientOverlay`,
      ).not.toThrow();
      expect(directRec.counts.save).toBe(directRec.counts.restore);
      expect(directRec.getSaveDepth()).toBe(0);
      expect(directRec.strokes).toHaveLength(2);
      expect(directRec.fills.length).toBeGreaterThanOrEqual(2);

      disposeTileCaches();
      const vpRec = createRecordingCtx({
        initialAlpha: 0.82,
        nonSnapshottingSaveRestore: true,
        includeDrawImage: true,
        hostileMode: mode,
      });
      expect(
        () =>
          drawDungeonViewport(
            vpRec.ctx,
            buildFloorRoomView(3, {
              playerX: 4,
              playerY: 3,
              withSealLandmarks: true,
              patrolLanterns: [{ x: 3, y: 2, lightRadius: 3 }],
            }),
            VIEWPORT.width,
            VIEWPORT.height,
            1.15,
          ),
        `${mode}: 3F drawDungeonViewport`,
      ).not.toThrow();
      expect(vpRec.counts.save).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(
        vpRec.strokes.filter(isSealCourtRuneStroke).length,
        `${mode}: 3F viewport must still emit live verdigris runes`,
      ).toBeGreaterThanOrEqual(4);
    }

    // 5h. Mid-draw throw unwind on BOTH Pass A (stroke) and Pass B (fill), writable AND hostile setter!
    const callerAlpha = 0.8;
    for (const kind of ['stroke', 'fill'] as const) {
      const expectedErr = `simulated seal court ${kind} failure`;
      const throwOpt =
        kind === 'stroke' ? { throwOnMutatedStroke: true } : { throwOnMutatedFill: true };

      const writableThrowRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        ...throwOpt,
      });
      expect(() =>
        drawSealCourtAmbientOverlay(writableThrowRec.ctx, cells, 24, 24, tileSize, theme3, 1.15, 3, 2),
      ).toThrow(expectedErr);
      const alphaAtThrowW = writableThrowRec.getAlphaAtThrow();
      expect(alphaAtThrowW).not.toBeNull();
      expect(Math.abs((alphaAtThrowW ?? callerAlpha) - callerAlpha)).toBeGreaterThan(1e-4);
      expect(writableThrowRec.counts.save).toBe(writableThrowRec.counts.restore);
      expect(writableThrowRec.getSaveDepth()).toBe(0);
      expect(writableThrowRec.ctx.globalAlpha).toBeCloseTo(callerAlpha, 6);

      const hostileThrowRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        hostileMode: 'throwing-setter-only',
        ...throwOpt,
      });
      expect(() =>
        drawSealCourtAmbientOverlay(hostileThrowRec.ctx, cells, 24, 24, tileSize, theme3, 1.15, 3, 2),
      ).toThrow(expectedErr);
      const alphaAtThrowH = hostileThrowRec.getAlphaAtThrow();
      expect(alphaAtThrowH).not.toBeNull();
      expect(Math.abs((alphaAtThrowH ?? callerAlpha) - callerAlpha)).toBeGreaterThan(1e-4);
      expect(hostileThrowRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);
      expect(hostileThrowRec.counts.save).toBe(hostileThrowRec.counts.restore);
      expect(hostileThrowRec.getSaveDepth()).toBe(0);
    }

    // Follow-up clean call proves scratch buffers were completely cleared in finally (only tile (5, 5), 0 stale entries)
    const afterThrowRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      afterThrowRec.ctx,
      [makeCell(5, 5, { marker: 'vault' })],
      0,
      0,
      tileSize,
      theme3,
      1.15,
    );
    const tilesAfterThrow = new Set(
      afterThrowRec.strokes.map((s) =>
        s.bounds !== null
          ? `${Math.floor(s.bounds.cx / tileSize)},${Math.floor(s.bounds.cy / tileSize)}`
          : 'none',
      ),
    );
    expect(tilesAfterThrow).toEqual(new Set(['5,5']));

    // 5i. releaseTileFloorCache cleans scratch safely and subsequent overlay call still works
    releaseTileFloorCache();
    const postReleaseRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      postReleaseRec.ctx,
      [makeCell(2, 2, { marker: 'relic' })],
      0,
      0,
      tileSize,
      theme3,
      1.15,
    );
    expect(postReleaseRec.strokes).toHaveLength(1);
    expect(postReleaseRec.fills.length).toBeGreaterThanOrEqual(1);
    expect(postReleaseRec.getSaveDepth()).toBe(0);
    expect(TILE_METRICS.size).toBe(48);

    // 5j. Static source hygiene on drawSealCourtAmbientOverlay, 3F helpers & shared clip helpers
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8').replace(
      /\r\n/g,
      '\n',
    );
    for (const fnSig of [
      'function steleMistClipCellLess(',
      'function swapFlatClipCells(',
      'function siftDownFlatClipCells(',
      'function sortFlatClipCells4(',
      'function emitMergedFlatClipRects4(',
      'function isSealCourtPlinthAnchor(',
      'function isSealCourtGlowingMarker(',
      'function collectSealCourtVisiblePatrolLanterns(',
      'function isOutsidePlayerLanternLight(',
      'function isTileOccupiedByPatrolLantern(',
      'function isOutsidePatrolLanternLight(',
      'function hasSealCourtEmitterCoord(',
      'function collectSealCourtPatrolNeighbors(',
      'function collectSealCourtLandmarkEmitters(',
      'function collectSealCourtPlayerEmitter(',
      'function collectSealCourtPlinthEmitters(',
      'export function drawSealCourtAmbientOverlay(',
    ] as const) {
      const start = tilesSrc.indexOf(fnSig);
      expect(start, `src/render/tiles.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const end = tilesSrc.indexOf('\n}\n', start + 1);
      expect(end).toBeGreaterThan(start);
      const body = tilesSrc.slice(start, end + 2);
      // Assert zero shadowBlur on raw body (including comments!)
      expect(body, `${fnSig}: zero shadowBlur (including comments)`).not.toContain('shadowBlur');
      const codeOnly = body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      expect(codeOnly, `${fnSig}: zero raw .globalAlpha`).not.toMatch(/\.globalAlpha\b/);
      expect(codeOnly, `${fnSig}: zero withAlpha`).not.toContain('withAlpha');
      expect(codeOnly, `${fnSig}: zero @ts-ignore / eslint-disable`).not.toMatch(/@ts-ignore|eslint-disable/);
      expect(codeOnly, `${fnSig}: zero explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(codeOnly, `${fnSig}: zero non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    }
  });

  it('6. [Red Team R2 hardening] blocks IEEE-754 ULP cross-wall merges (2^53+2/4 & MAX_SAFE_INTEGER/2^53), snapshots stateful cell.x getters once, preserves ts=9e307 overflow non-merge, and validates rawGx0/rawGy grid-alignment residuals + >64-tile heapsort dedup', () => {
    const theme3 = FLOOR_THEMES[3];

    const rectUnionCoversPoint = (
      rects: readonly RecordedRectGeom[],
      px: number,
      py: number,
    ): boolean => {
      for (const r of rects) {
        if (
          px >= r.x - 1e-6 &&
          px <= r.x + r.w + 1e-6 &&
          py >= r.y - 1e-6 &&
          py <= r.y + r.h + 1e-6
        ) {
          return true;
        }
      }
      return false;
    };

    const expandAndVerifyGridAlignment = (
      rects: readonly RecordedRectGeom[],
      originX: number,
      originY: number,
      tileSize: number,
    ): Set<string> => {
      const keys = new Set<string>();
      for (const r of rects) {
        const cols = Math.round(r.w / tileSize);
        expect(cols).toBeGreaterThanOrEqual(1);
        expect(r.w).toBeCloseTo(cols * tileSize, 4);
        expect(r.h).toBeCloseTo(tileSize, 4);
        const rawGx0 = (r.x - originX) / tileSize;
        const rawGy = (r.y - originY) / tileSize;
        const gx0 = Math.round(rawGx0);
        const gy = Math.round(rawGy);
        expect(rawGx0).toBeCloseTo(gx0, 4);
        expect(rawGy).toBeCloseTo(gy, 4);
        for (let dx = 0; dx < cols; dx += 1) {
          const key = `${gx0 + dx},${gy}`;
          expect(keys.has(key), `duplicate clip coverage at (${key})`).toBe(false);
          keys.add(key);
        }
      }
      return keys;
    };

    // 6a. IEEE-754 ULP Counterexample A: 2^53+2 vs 2^53+4 @ ts=64 (64px wall gap between them MUST NOT merge)
    {
      const ts = 64;
      const xA = 9007199254740994; // 2^53 + 2
      const xB = 9007199254740996; // 2^53 + 4
      const originX = -(xA * ts);
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        [makeCell(xA, 0, { marker: 'altar' }), makeCell(xB, 0, { marker: 'altar' })],
        originX,
        0,
        ts,
        theme3,
        0.9,
        undefined,
        undefined,
        320,
        240,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.clips).toHaveLength(1);
      const rects = rec.clips[0]?.rects ?? [];
      expect(rects).toEqual([
        { x: 0, y: 0, w: 64, h: 64 },
        { x: 128, y: 0, w: 64, h: 64 },
      ]);
      expect(rectUnionCoversPoint(rects, 96, 32)).toBe(false);
    }

    // 6b. IEEE-754 ULP Counterexample B: MAX_SAFE_INTEGER vs 2^53 @ ts=48 (ULP gap 64px != 48px MUST NOT merge)
    {
      const ts = 48;
      const x0 = Number.MAX_SAFE_INTEGER; // 2^53 - 1
      const x1 = x0 + 1; // 2^53
      const originX = -(x0 * ts);
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        [makeCell(x0, 0, { marker: 'altar' }), makeCell(x1, 0, { marker: 'altar' })],
        originX,
        0,
        ts,
        theme3,
        0.9,
        undefined,
        undefined,
        320,
        240,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.clips).toHaveLength(1);
      const rects = rec.clips[0]?.rects ?? [];
      expect(rects).toEqual([
        { x: 0, y: 0, w: 48, h: 48 },
        { x: 64, y: 0, w: 48, h: 48 },
      ]);
      expect(rectUnionCoversPoint(rects, 56, 24)).toBe(false);
    }

    // 6c. Stateful cell.x getter TOCTOU: exact single read per loop pass so sort/merge never sees shifted x or NaN
    {
      const ts = 48;

      // (i) Non-landmark cell at player tile (2, 2) positioned AFTER an earlier (2, 2) entry with 7 non-glowing
      //     landmarks: Loop 2 caps at 6 pre-plinth slots ([WORLD-AUD-25.3]), Pass 4a (farDarkOnly) reads
      //     clipToctouCell.x once and skips it (inside player light), Pass 4b fills landmark #7 + player
      //     (breaking on the first (2, 2) entry before clipToctouCell), and Step 6 reads clipToctouCell.x
      //     once where it genuinely hits emitter (2, 2) -> push -> sortFlatClipCells4 -> emitMergedFlatClipRects4
      //     = 2 total reads (strictly 1 per visiting pass). Any rogue extra read flips 2 -> 99 and breaks row-2 merge!
      let readsClipOnly = 0;
      const clipToctouCell: DungeonRenderCell = {
        get x() {
          readsClipOnly += 1;
          return readsClipOnly <= 2 ? 2 : 99;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const saturatedCells: readonly DungeonRenderCell[] = [
        makeCell(3, 2, { marker: 'altar' }),
        makeCell(1, 2, { marker: 'relic' }),
        makeCell(1, 4, { marker: 'vault' }),
        makeCell(2, 4, { marker: 'entrance' }),
        makeCell(3, 4, { marker: 'sanctuary' }),
        makeCell(4, 4, { marker: 'elite' }),
        makeCell(5, 4, { marker: 'altar' }),
        makeCell(2, 2, { marker: 'none' }),
        clipToctouCell,
      ];
      const recClipToctou = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        recClipToctou.ctx,
        saturatedCells,
        0,
        0,
        ts,
        theme3,
        0.9,
        2,
        2,
        640,
        480,
      );
      expect(readsClipOnly).toBe(2);
      expect(recClipToctou.getSaveDepth()).toBe(0);
      expect(recClipToctou.clips).toHaveLength(1);
      const row2Rects = (recClipToctou.clips[0]?.rects ?? []).filter((r) => r.y === 96);
      expect(row2Rects).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);

      // (ii) Sole non-landmark player tile at (2, 2) with 7 other landmarks -> read strictly once in Pass 4a
      //      (farDarkOnly), once in Pass 4b Loop 3 (emitter #8), and once in Step 6 (clip) = 3 total reads;
      //      bridges (1, 2)-(2, 2)-(3, 2) into w=144.
      let readsSolePlayer = 0;
      const solePlayerToctouCell: DungeonRenderCell = {
        get x() {
          readsSolePlayer += 1;
          return readsSolePlayer <= 3 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const recSolePlayer = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        recSolePlayer.ctx,
        [
          makeCell(3, 2, { marker: 'altar' }),
          solePlayerToctouCell,
          makeCell(1, 2, { marker: 'relic' }),
          makeCell(1, 4, { marker: 'vault' }),
          makeCell(2, 4, { marker: 'entrance' }),
          makeCell(3, 4, { marker: 'sanctuary' }),
          makeCell(4, 4, { marker: 'elite' }),
          makeCell(5, 4, { marker: 'altar' }),
        ],
        0,
        0,
        ts,
        theme3,
        0.9,
        2,
        2,
        640,
        480,
      );
      expect(readsSolePlayer).toBe(3);
      expect(recSolePlayer.getSaveDepth()).toBe(0);
      expect(recSolePlayer.clips).toHaveLength(1);
      expect((recSolePlayer.clips[0]?.rects ?? []).filter((r) => r.y === 96)).toEqual([
        { x: 48, y: 96, w: 144, h: 48 },
      ]);

      // (iii) Landmark cell with < 8 emitters -> read strictly once in Loop 2 (landmark), once in Loop 4 (sparse),
      //       and once in Step 6 (clip) = 3 total reads; any extra read returns NaN and would poison sort!
      let readsMultiPass = 0;
      const landmarkToctouCell: DungeonRenderCell = {
        get x() {
          readsMultiPass += 1;
          return readsMultiPass <= 3 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'altar',
        hasLantern: false,
      };
      const recMultiPass = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        recMultiPass.ctx,
        [makeCell(3, 2, { marker: 'relic' }), landmarkToctouCell, makeCell(1, 2, { marker: 'vault' })],
        0,
        0,
        ts,
        theme3,
        0.9,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsMultiPass).toBe(3);
      expect(recMultiPass.getSaveDepth()).toBe(0);
      expect(recMultiPass.clips).toHaveLength(1);
      expect(recMultiPass.clips[0]?.rects ?? []).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);
    }

    // 6d. ts = 9e307 overflow non-merge branch: 2 * 9e307 === Infinity MUST NOT merge OR drop finite rects
    {
      const tsOverflow = 9e307;
      const recOverflow = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        recOverflow.ctx,
        [makeCell(-1, 0, { marker: 'altar' }), makeCell(0, 0, { marker: 'altar' })],
        0,
        0,
        tsOverflow,
        theme3,
        0.9,
      );
      expect(recOverflow.getSaveDepth()).toBe(0);
      expect(recOverflow.clips).toHaveLength(1);
      const overflowRects = recOverflow.clips[0]?.rects ?? [];
      expect(overflowRects).toEqual([
        { x: -tsOverflow, y: 0, w: tsOverflow, h: tsOverflow },
        { x: 0, y: 0, w: tsOverflow, h: tsOverflow },
      ]);
      for (const r of overflowRects) {
        expect(Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w) && Number.isFinite(r.h)).toBe(true);
        expect(Number.isFinite(r.x + r.w) && Number.isFinite(r.y + r.h)).toBe(true);
      }
      expect(recOverflow.strokes).toHaveLength(2);
      expect(recOverflow.fills.length).toBeGreaterThanOrEqual(2);
    }

    // 6e. rawGx0/rawGy grid-alignment residual check with negative subpixel originX/originY + reversed >64-tile heapsort check
    {
      const ts = 48;
      const originX = -240.35;
      const originY = -112.75;
      const roomCells: DungeonRenderCell[] = [];
      for (let y = 3; y <= 7; y += 1) {
        for (let x = 5; x <= 11; x += 1) {
          roomCells.push(makeCell(x, y, { marker: x === 8 && y === 5 ? 'altar' : 'none' }));
        }
      }
      const subpixelRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        subpixelRec.ctx,
        roomCells,
        originX,
        originY,
        ts,
        theme3,
        1.05,
        undefined,
        undefined,
        640,
        480,
      );
      expect(subpixelRec.getSaveDepth()).toBe(0);
      expect(subpixelRec.clips).toHaveLength(1);
      const subpixelRects = subpixelRec.clips[0]?.rects ?? [];
      expect(subpixelRects.length).toBeGreaterThanOrEqual(1);
      const coveredKeys = expandAndVerifyGridAlignment(subpixelRects, originX, originY, ts);
      expect(coveredKeys.has('8,5')).toBe(true);

      // Reversed 80-entry oversized clip batch (10 copies of 8 distinct visible emitters, > 64 entries)
      // exercises the O(n log n) heapsort fallback in sortFlatClipCells4 + horizontal dedup in emitMergedFlatClipRects4.
      const eightCoords = [
        [17, 1],
        [2, 3],
        [7, 3],
        [12, 3],
        [2, 6],
        [7, 6],
        [12, 6],
        [17, 8],
      ] as const;
      const bigRoom: DungeonRenderCell[] = [];
      for (let rep = 0; rep < 10; rep += 1) {
        for (const [x, y] of eightCoords) {
          bigRoom.push(makeCell(x, y, { marker: 'altar' }));
        }
      }
      // 80 clip entries (> 64 -> triggers O(n log n) heapsort path + horizontal dedup!)
      const reversedBig = bigRoom.slice().reverse();
      const sortedBigRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        sortedBigRec.ctx,
        bigRoom,
        16.25,
        24.75,
        ts,
        theme3,
        1.05,
        undefined,
        undefined,
        1280,
        720,
      );
      const reversedBigRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        reversedBigRec.ctx,
        reversedBig,
        16.25,
        24.75,
        ts,
        theme3,
        1.05,
        undefined,
        undefined,
        1280,
        720,
      );
      const sortedBigRects = sortedBigRec.clips[0]?.rects ?? [];
      const reversedBigRects = reversedBigRec.clips[0]?.rects ?? [];
      expect(reversedBigRects).toEqual(sortedBigRects);
      const bigCoveredKeys = expandAndVerifyGridAlignment(reversedBigRects, 16.25, 24.75, ts);
      expect(bigCoveredKeys.size).toBe(8);
      for (const [x, y] of eightCoords) {
        expect(bigCoveredKeys.has(`${x},${y}`)).toBe(true);
      }
    }
  });

  it('7. [WORLD-VIS-3F-PATINA-POP] reserves >= 2 unlit far-hall bronze plinth emitters under 2+ patrol lanterns & multiple landmarks (fixes noLight=0/0), verifies 1x cool-verdigris chromatic pop, and validates batched inner 45-degree corner tenons & single-tile pre-cull bounds across ts ∈ [12..64]', () => {
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const tileSize = 48;

    // 7a. Main-frame multi-lantern + multi-landmark hall with distant unlit bronze plinth chamber:
    //     2 visible patrol lanterns at (2,3) and (6,3) (8 total cardinal neighbors!) + 3 visible
    //     non-glowing landmarks at (4,1), (4,5), (8,2) + player at (4,3) + far unlit chamber x=10..15.
    const hallCells: DungeonRenderCell[] = [];
    for (let y = 1; y <= 5; y += 1) {
      for (let x = 1; x <= 15; x += 1) {
        let marker: RoomMarker = 'none';
        if (x === 4 && y === 1) marker = 'altar';
        else if (x === 4 && y === 5) marker = 'vault';
        else if (x === 8 && y === 2) marker = 'relic';
        hallCells.push(makeCell(x, y, { marker }));
      }
    }
    const twoLanterns: readonly PatrolLanternRenderItem[] = [
      { x: 2, y: 3, lightRadius: 3 },
      { x: 6, y: 3, lightRadius: 3 },
    ];

    const hallRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      hallRec.ctx,
      hallCells,
      0,
      0,
      tileSize,
      theme3,
      1.15,
      4,
      3,
      1280,
      720,
      twoLanterns,
    );
    expect(hallRec.getSaveDepth()).toBe(0);
    expect(hallRec.counts.strokeStyleWrites).toBeLessThanOrEqual(1);
    expect(hallRec.counts.fillStyleWrites).toBeLessThanOrEqual(1);
    expect(extractUniqueRgba(hallRec.styles)).toEqual([]);

    const hallRunes = hallRec.strokes.filter(isSealCourtRuneStroke);
    const hallEmbers = hallRec.fills.filter(isSealCourtEmberFill);
    expect(hallRunes, 'respects MAX_SEAL_COURT_EMITTERS = 8').toHaveLength(8);
    expect(hallEmbers.length).toBeGreaterThanOrEqual(8);

    const emittedCoords = hallRunes.map((s) => ({
      gx: s.bounds !== null ? Math.floor(s.bounds.cx / tileSize) : -1,
      gy: s.bounds !== null ? Math.floor(s.bounds.cy / tileSize) : -1,
    }));
    const coordKeys = new Set(emittedCoords.map((c) => `${c.gx},${c.gy}`));
    expect(coordKeys.size).toBe(8);
    // Patrol lantern center tiles stay strictly unstacked (+0% lift)
    expect(coordKeys.has('2,3')).toBe(false);
    expect(coordKeys.has('6,3')).toBe(false);

    // Both patrol lanterns receive balanced flanking verdigris frames (2 each = 4 patrol-ring emitters)
    const lantern1Neighbors = emittedCoords.filter(
      (c) => Math.abs(c.gx - 2) + Math.abs(c.gy - 3) === 1,
    );
    const lantern2Neighbors = emittedCoords.filter(
      (c) => Math.abs(c.gx - 6) + Math.abs(c.gy - 3) === 1,
    );
    expect(lantern1Neighbors, 'Lantern #1 gets balanced 2-flank framing').toHaveLength(2);
    expect(lantern2Neighbors, 'Lantern #2 gets balanced 2-flank framing').toHaveLength(2);

    // Distant unlit far-hall chamber (strictly outside both lanterns' lightRadius = 3) receives >= 2 reserved
    // even-parity bronze plinth emitters (permanently eliminating noLight = 0/0!)
    const unlitFarPlinths = emittedCoords.filter((c) => {
      const d1 = Math.hypot(c.gx - 2, c.gy - 3);
      const d2 = Math.hypot(c.gx - 6, c.gy - 3);
      return d1 > 3 && d2 > 3;
    });
    expect(
      unlitFarPlinths.length,
      'distant unlit far-hall bronze plinths must reserve >= 2 emitter slots even with 2 lanterns + 3 landmarks',
    ).toBeGreaterThanOrEqual(2);
    for (const p of unlitFarPlinths) {
      expect(((p.gx + p.gy) & 1), `unlit far plinth (${p.gx},${p.gy}) is even parity`).toBe(0);
    }

    // Compact 2-lantern chamber with 0 landmarks, 0 player, and 0 extra plinths backfills all 8 patrol neighbors
    const compactTwoLanternCells: DungeonRenderCell[] = [
      makeCell(2, 2),
      makeCell(1, 2),
      makeCell(3, 2),
      makeCell(2, 1),
      makeCell(2, 3),
      makeCell(7, 2),
      makeCell(6, 2),
      makeCell(8, 2),
      makeCell(7, 1),
      makeCell(7, 3),
    ];
    const compactRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      compactRec.ctx,
      compactTwoLanternCells,
      0,
      0,
      tileSize,
      theme3,
      1.15,
      undefined,
      undefined,
      1280,
      720,
      [
        { x: 2, y: 2, lightRadius: 3 },
        { x: 7, y: 2, lightRadius: 3 },
      ],
    );
    expect(compactRec.getSaveDepth()).toBe(0);
    expect(compactRec.strokes.filter(isSealCourtRuneStroke)).toHaveLength(8);

    // 7b. 1x crispness, batched inner 45-degree bronze corner tenons, recessed plinth well clearance,
    //     and exact single-tile pre-cull reach (< 0.5*ts) across ts ∈ [12, 16, 20, 24, 32, 48, 64]
    for (const ts of [12, 16, 20, 24, 32, 48, 64] as const) {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        [makeCell(3, 1, { marker: 'none' })],
        0,
        0,
        ts,
        theme3,
        1.2,
      );
      expect(rec.getSaveDepth()).toBe(0);
      const runes = rec.strokes.filter(isSealCourtRuneStroke);
      expect(runes, `ts=${ts}: emits 1 batched rune stroke`).toHaveLength(1);
      const rune = runes[0];
      expect(rune).toBeDefined();
      if (rune !== undefined && rune.bounds !== null) {
        const expectedLw = Math.min(ts * 0.085, Math.max(1.0, (1.75 * ts) / TILE_METRICS.size));
        expect(rune.lineWidth, `ts=${ts}: crisp scaled lineWidth`).toBeCloseTo(expectedLw, 5);
        expect(
          ts * 0.41 + rune.lineWidth,
          `ts=${ts}: maxRuneHalf + runeLineWidth stays strictly < 0.5*ts for R19 19.2 pre-cull`,
        ).toBeLessThan(0.5 * ts);
        expect(rune.points, `ts=${ts}: 8 octagon + 8 inner corner tenon points`).toHaveLength(16);

        const cx = (3 + 0.5) * ts;
        const cy = (1 + 0.5) * ts;
        const halfExt = rune.bounds.width * 0.5;
        // Verify all 4 inner 45-degree corner tenon segments (points[8..15]) stay inside the outer
        // octagon and strictly clear the recessed plinth well (±0.28*ts)
        for (let seg = 0; seg < 4; seg += 1) {
          const a = rune.points[8 + seg * 2];
          const b = rune.points[9 + seg * 2];
          expect(a !== undefined && b !== undefined).toBe(true);
          if (a !== undefined && b !== undefined) {
            expect(Math.abs(a.x - cx)).toBeLessThan(halfExt);
            expect(Math.abs(a.y - cy)).toBeLessThan(halfExt);
            expect(Math.abs(b.x - cx)).toBeLessThan(halfExt);
            expect(Math.abs(b.y - cy)).toBeLessThan(halfExt);
            const midDx = Math.abs((a.x + b.x) * 0.5 - cx);
            const midDy = Math.abs((a.y + b.y) * 0.5 - cy);
            expect(
              Math.max(midDx, midDy),
              `ts=${ts}, tenon=${seg}: clears ±0.28*ts recessed plinth well`,
            ).toBeGreaterThan(0.28 * ts);
          }
        }
      }
    }

    // 7c. Quantitative 1x cool-verdigris chromatic pop verification over 3F floorWash (#251911)
    //     and warm patrol-lantern glow rgb(70, 50, 28)
    const washRgb = hexToRgb(p3.floorWash);
    const warmLanternRgb: Rgb = { r: 70, g: 50, b: 28 };
    const patinaRgb = hexToRgb(SEAL_COURT_VERDIGRIS_PATINA);
    const washBlended = blendRgb(patinaRgb, washRgb, 0.9);
    const warmBlended = blendRgb(patinaRgb, warmLanternRgb, 0.9);
    const washTealDelta =
      ((washBlended.g - washRgb.g) + (washBlended.b - washRgb.b)) * 0.5 -
      (washBlended.r - washRgb.r);
    const warmTealDelta =
      ((warmBlended.g - warmLanternRgb.g) + (warmBlended.b - warmLanternRgb.b)) * 0.5 -
      (warmBlended.r - warmLanternRgb.r);
    expect(washBlended.g, 'floorWash flips to true cool verdigris (G > R)').toBeGreaterThan(
      washBlended.r,
    );
    expect(washBlended.b, 'floorWash flips to true cool verdigris (B > R)').toBeGreaterThan(
      washBlended.r,
    );
    expect(washBlended.g - washRgb.g).toBeGreaterThan(12);
    expect(washBlended.b - washRgb.b).toBeGreaterThan(17);
    expect(washTealDelta, 'floorWash cool-teal delta > +19 (vs old +7.6)').toBeGreaterThan(19);
    expect(warmTealDelta, 'lanternWarm cool-teal delta > +21 (vs old +9.0)').toBeGreaterThan(21);

    // 7d. [Red Team R2 hardening] (1) Even-parity patrol-lantern cardinal flank (7,1) in compactTwoLanternCells
    //     must receive FOCAL peak alpha (0.90) via Pass 4c patrol backfill rather than AMBIENT (0.70);
    //     (2) Pass 4a (farDarkOnly) snapshots cell.marker once per cell so a stateful 'altar'->'none' getter
    //     cannot leak into AMBIENT tier under active patrolLanterns.
    const compactRunes = compactRec.strokes.filter(isSealCourtRuneStroke);
    const northFlank71 = compactRunes.find((s) => {
      if (s.bounds === null) return false;
      const gx = Math.floor((s.bounds.minX + s.bounds.maxX) * 0.5 / tileSize);
      const gy = Math.floor((s.bounds.minY + s.bounds.maxY) * 0.5 / tileSize);
      return gx === 7 && gy === 1;
    });
    expect(northFlank71, 'even-parity patrol flank (7,1) must be emitted').toBeDefined();
    if (northFlank71 !== undefined) {
      // At timeSec = 1.15, check that (7,1) alpha matches FOCAL (0.90) vs AMBIENT (0.70):
      // compare against exact breath envelope using ratio > 1.25x (0.90 / 0.70 = 1.286x).
      // Run identical single-cell FOCAL altar vs AMBIENT plinth at (7,1) for exact alpha equality!
      const refFocalRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        refFocalRec.ctx,
        [makeCell(7, 1, { marker: 'altar' })],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
      );
      const refAmbientRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        refAmbientRec.ctx,
        [makeCell(7, 1, { marker: 'none' })],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
      );
      const refFocalAlpha = refFocalRec.strokes.filter(isSealCourtRuneStroke)[0]?.alpha ?? -1;
      const refAmbientAlpha = refAmbientRec.strokes.filter(isSealCourtRuneStroke)[0]?.alpha ?? -1;
      expect(refFocalAlpha).toBeGreaterThan(refAmbientAlpha * 1.25);
      expect(
        northFlank71.alpha,
        'even-parity patrol flank (7,1) must match FOCAL alpha (0.90), never downgraded to AMBIENT (0.70)',
      ).toBeCloseTo(refFocalAlpha, 6);
    }

    // TOCTOU single-read check in Pass 4a (farDarkOnly = true) under active patrolLanterns:
    // Probe 3 genuine far unlit plinth anchors (strictly outside lantern (2,2) lightRadius=3).
    // Loop 1a/1b claims 4 patrol flanks; Loop 2a claims relic(4,5) & sanctuary(5,5) -> hits pre-plinth cap=6
    // before reaching toctouFarCell (farA0). Pass 4a then inspects farA0 first:
    // - Single-read snapshot reads 'altar' once (farMarkerReads === 1), skips farA0, and fills slots 7 & 8 with farA1 & farA2.
    // - Double-read bug reads 'altar' then 'none' (farMarkerReads === 2) and wrongly claims farA0 at AMBIENT tier!
    const farPlinthAnchors: { readonly gx: number; readonly gy: number }[] = [];
    for (let gx = 8; gx <= 24 && farPlinthAnchors.length < 3; gx += 1) {
      for (let gy = 0; gy <= 12 && farPlinthAnchors.length < 3; gy += 1) {
        if (((gx + gy) & 1) !== 0) continue;
        const probeRec = createRecordingCtx();
        drawSealCourtAmbientOverlay(
          probeRec.ctx,
          [makeCell(gx, gy)],
          0,
          0,
          tileSize,
          theme3,
          1.15,
          undefined,
          undefined,
          1280,
          720,
        );
        if (probeRec.strokes.filter(isSealCourtRuneStroke).length === 1) {
          farPlinthAnchors.push({ gx, gy });
        }
      }
    }
    expect(farPlinthAnchors).toHaveLength(3);
    const farA0 = farPlinthAnchors[0];
    const farA1 = farPlinthAnchors[1];
    const farA2 = farPlinthAnchors[2];
    expect(farA0 !== undefined && farA1 !== undefined && farA2 !== undefined).toBe(true);
    if (farA0 !== undefined && farA1 !== undefined && farA2 !== undefined) {
      let farMarkerReads = 0;
      const toctouFarCell: DungeonRenderCell = {
        ...makeCell(farA0.gx, farA0.gy),
        get marker() {
          farMarkerReads += 1;
          return farMarkerReads === 1 ? 'altar' : 'none';
        },
      };
      const toctouCells: DungeonRenderCell[] = [
        makeCell(2, 2),
        makeCell(1, 2),
        makeCell(3, 2),
        makeCell(2, 1),
        makeCell(2, 3),
        makeCell(4, 5, { marker: 'relic' }),
        makeCell(5, 5, { marker: 'sanctuary' }),
        toctouFarCell,
        makeCell(farA1.gx, farA1.gy),
        makeCell(farA2.gx, farA2.gy),
      ];
      const toctouRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        toctouRec.ctx,
        toctouCells,
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
        [{ x: 2, y: 2, lightRadius: 3 }],
      );
      const farRune = toctouRec.strokes.filter(isSealCourtRuneStroke).find((s) => {
        if (s.bounds === null) return false;
        const gx = Math.floor((s.bounds.minX + s.bounds.maxX) * 0.5 / tileSize);
        const gy = Math.floor((s.bounds.minY + s.bounds.maxY) * 0.5 / tileSize);
        return gx === farA0.gx && gy === farA0.gy;
      });
      expect(farMarkerReads, 'Pass 4a must snapshot cell.marker exactly once').toBe(1);
      expect(
        farRune,
        'Pass 4a single-read snapshot must skip altar cell instead of admitting it at AMBIENT',
      ).toBeUndefined();
    }
  });

  it('8. [WORLD-VIS-1F3F-DARK-HALL-ANCHORS / WORLD-AUD-23.1] excludes player warm light pool in Pass 4a so dark (17,13) emits, prevents hidden patrol-lantern FoW leaks, and matches Pass 3 0.72x patrol light radius', () => {
    const theme3 = FLOOR_THEMES[3];
    const tileSize = 48;

    const probeIs3fPlinthAnchor = (gx: number, gy: number): boolean => {
      if (((gx + gy) & 1) !== 0) return false;
      const probeRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        probeRec.ctx,
        [makeCell(gx, gy)],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1600,
        1000,
      );
      return probeRec.strokes.filter(isSealCourtRuneStroke).length === 1;
    };

    const runeTileKey = (s: RecordedStrokeOp, originX = 0, originY = 0, ts = tileSize): string => {
      if (s.bounds === null) return 'none';
      const gx = Math.floor((s.bounds.cx - originX) / ts);
      const gy = Math.floor((s.bounds.cy - originY) / ts);
      return `${gx},${gy}`;
    };

    // 8a. Exact R19 seed=41 f3.png reproduction:
    //     Player at (14, 9), verified dark plinth anchor (17, 13) (d = 5.0 from player),
    //     with upper-row plinth anchors inside player's warm light pool (R = 3.4 * 1.04 = 3.536 tiles,
    //     tile-AABB overlap) placed AHEAD of (17, 13) + active visible patrol lantern + landmarks.
    expect(probeIs3fPlinthAnchor(17, 13), 'R19 seed=41 anchor (17,13) must be a valid 3F plinth anchor').toBe(true);

    const playerX = 14;
    const playerY = 9;
    const playerLightR = TILE_METRICS.lanternRadiusTiles * 1.04;
    const isInsidePlayerPool = (gx: number, gy: number): boolean => {
      const adx = Math.max(0, Math.abs(gx - playerX) - 0.5);
      const ady = Math.max(0, Math.abs(gy - playerY) - 0.5);
      return adx * adx + ady * ady <= playerLightR * playerLightR;
    };

    // Collect >= 4 verified even-parity plinth anchors strictly inside player's warm light pool
    // on upper rows (y < 13) AND outside the patrol lantern at (6, 9).
    const upperPlayerLitPlinths: { readonly gx: number; readonly gy: number }[] = [];
    for (let gy = 5; gy <= 11; gy += 1) {
      for (let gx = 10; gx <= 18; gx += 1) {
        if (gx === playerX && gy === playerY) continue;
        if (!isInsidePlayerPool(gx, gy)) continue;
        if (Math.hypot(gx - 6, gy - 9) <= 3) continue;
        if (probeIs3fPlinthAnchor(gx, gy)) {
          upperPlayerLitPlinths.push({ gx, gy });
        }
      }
    }
    expect(
      upperPlayerLitPlinths.length,
      'must place >= 4 player-lit upper-row plinth anchors ahead of (17,13)',
    ).toBeGreaterThanOrEqual(4);

    // Also find a second genuinely dark plinth strictly outside both player light pool and patrol lantern (6, 9)
    let secondDarkPlinth: { readonly gx: number; readonly gy: number } | null = null;
    for (let gy = 13; gy <= 15 && secondDarkPlinth === null; gy += 1) {
      for (let gx = 15; gx <= 21 && secondDarkPlinth === null; gx += 1) {
        if (gx === 17 && gy === 13) continue;
        if (isInsidePlayerPool(gx, gy)) continue;
        if (Math.hypot(gx - 6, gy - 9) <= 3) continue;
        if (probeIs3fPlinthAnchor(gx, gy)) {
          secondDarkPlinth = { gx, gy };
        }
      }
    }
    expect(secondDarkPlinth).not.toBeNull();

    const r19Cells: DungeonRenderCell[] = [
      // Visible patrol lantern at (6, 9) + 4 cardinal flanks (takes 4 slots in Loop 1)
      makeCell(6, 9),
      makeCell(5, 9),
      makeCell(7, 9),
      makeCell(6, 8),
      makeCell(6, 10),
      // 2 landmarks (fills pre-plinth cap = 6 slots)
      makeCell(10, 9, { marker: 'altar' }),
      makeCell(11, 9, { marker: 'vault' }),
      // Player tile (14, 9)
      makeCell(playerX, playerY),
      // Upper-row player-lit plinth anchors placed AHEAD of genuinely dark (17, 13)!
      ...upperPlayerLitPlinths.map((p) => makeCell(p.gx, p.gy)),
      // Genuinely dark plinth (17, 13) + second dark plinth AFTER all player-lit plinths
      makeCell(17, 13),
      ...(secondDarkPlinth !== null ? [makeCell(secondDarkPlinth.gx, secondDarkPlinth.gy)] : []),
    ];

    const r19Rec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      r19Rec.ctx,
      r19Cells,
      0,
      0,
      tileSize,
      theme3,
      1.15,
      playerX,
      playerY,
      1280,
      960,
      [{ x: 6, y: 9, lightRadius: 3 }],
    );
    expect(r19Rec.getSaveDepth()).toBe(0);
    const r19RuneKeys = new Set(r19Rec.strokes.filter(isSealCourtRuneStroke).map((s) => runeTileKey(s)));
    expect(r19RuneKeys.size).toBe(8);
    expect(
      r19RuneKeys.has('17,13'),
      'R19 seed=41 genuinely dark plinth (17,13) MUST be emitted ahead of player-lit upper-row plinths',
    ).toBe(true);
    if (secondDarkPlinth !== null) {
      expect(
        r19RuneKeys.has(`${secondDarkPlinth.gx},${secondDarkPlinth.gy}`),
        'second genuinely dark plinth MUST fill the 2nd reserved Pass 4a slot',
      ).toBe(true);
    }

    // Compact single-room backfill invariant: when 0 far dark plinths exist, Pass 4d STILL fills all 8 slots
    // using near-player plinths (no dark-hall starvation of compact rooms!)
    const compactNearCells: DungeonRenderCell[] = [
      makeCell(6, 9),
      makeCell(5, 9),
      makeCell(7, 9),
      makeCell(6, 8),
      makeCell(6, 10),
      makeCell(playerX, playerY),
      ...upperPlayerLitPlinths.slice(0, 4).map((p) => makeCell(p.gx, p.gy)),
    ];
    const compactNearRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      compactNearRec.ctx,
      compactNearCells,
      0,
      0,
      tileSize,
      theme3,
      1.15,
      playerX,
      playerY,
      1280,
      960,
      [{ x: 6, y: 9, lightRadius: 3 }],
    );
    expect(compactNearRec.getSaveDepth()).toBe(0);
    expect(
      compactNearRec.strokes.filter(isSealCourtRuneStroke),
      'compact room with 0 far dark plinths still backfills all 8 emitter slots via Pass 4d',
    ).toHaveLength(8);

    // 8b. [WORLD-AUD-23.1][P1] Non-vacuous Fog-of-War leak regression end-to-end via drawDungeonViewport
    //     + direct drawSealCourtAmbientOverlay checks for hidden, explored, and non-walkable lanterns:
    //     Western corridor x=2..12, y=4..6 is 100% lit by visible patrol lantern (3,5) [r=4 -> 2.88] +
    //     player (9,5) [r=3.536]; ONLY eastern dark hall x=13..14, y=1..9 contains unlit dark-hall plinths,
    //     ALL of which sit strictly inside hidden lanterns at x=16 behind solid divider wall x=15 (r=5 -> 3.60)!
    activeDom = installSpyDom();
    const fowWidth = 21;
    const fowHeight = 11;
    const fowCells: DungeonRenderCell[] = [];
    for (let y = 0; y < fowHeight; y += 1) {
      for (let x = 0; x < fowWidth; x += 1) {
        const isOuterWall = x === 0 || y === 0 || x === fowWidth - 1 || y === fowHeight - 1;
        const isDividerWall = x === 15;
        const isHiddenRoom = x > 15;
        const isWestLitCorridor = x >= 2 && x <= 12 && y >= 4 && y <= 6;
        const isEastDarkHall = x >= 13 && x <= 14 && y >= 1 && y <= 9;
        const isWalkable = !isOuterWall && !isDividerWall && (isHiddenRoom || isWestLitCorridor || isEastDarkHall);
        let marker: RoomMarker = 'none';
        if (x === 7 && y === 4) marker = 'altar';
        else if (x === 7 && y === 6) marker = 'vault';
        fowCells.push(
          makeCell(x, y, {
            walkable: isWalkable,
            fog: isHiddenRoom ? 'hidden' : 'visible',
            marker,
          }),
        );
      }
    }
    const hiddenLanternSpecs = [
      { x: 16, y: 2, lightRadius: 5 },
      { x: 16, y: 5, lightRadius: 5 },
      { x: 16, y: 8, lightRadius: 5 },
    ] as const;
    const baseFowView: DungeonRenderView = {
      floor: 3,
      width: fowWidth,
      height: fowHeight,
      playerX: 9,
      playerY: 5,
      cells: fowCells,
      patrolLanterns: [{ x: 3, y: 5, lightRadius: 4 }],
    };
    const hiddenLanternFowView: DungeonRenderView = {
      ...baseFowView,
      patrolLanterns: [
        { x: 3, y: 5, lightRadius: 4 },
        // Hidden patrol lanterns behind solid divider wall x=15 whose 0.72*5 = 3.60 radius covers ALL x=13..14!
        ...hiddenLanternSpecs,
      ],
    };

    disposeTileCaches();
    const baseFowRec = createRecordingCtx();
    drawDungeonViewport(baseFowRec.ctx, baseFowView, VIEWPORT.width, VIEWPORT.height, 1.15, {
      skipPlayerToken: true,
      cameraX: 10,
      cameraY: 5,
    });
    disposeTileCaches();
    const hiddenLanternRec = createRecordingCtx();
    drawDungeonViewport(hiddenLanternRec.ctx, hiddenLanternFowView, VIEWPORT.width, VIEWPORT.height, 1.15, {
      skipPlayerToken: true,
      cameraX: 10,
      cameraY: 5,
    });

    // Non-vacuous precondition: prove baseFowRec ACTUALLY emitted >= 1 Pass 4a dark-hall rune strictly
    // within hiddenR * 0.72 of a hidden lantern so removing the FoW filter is guaranteed to break this test!
    // Viewport cameraX=10, cameraY=5 at 1280x720 ts=48 -> originX = 640 - 10.5*48 = 136, originY = 360 - 5.5*48 = 96.
    const fowOriginX = VIEWPORT.width * 0.5 - (10 + 0.5) * tileSize;
    const fowOriginY = VIEWPORT.height * 0.5 - (5 + 0.5) * tileSize;
    const baseRuneTiles = baseFowRec.strokes
      .filter(isSealCourtRuneStroke)
      .map((s) => {
        const gx = s.bounds !== null ? Math.floor((s.bounds.cx - fowOriginX) / tileSize) : -999;
        const gy = s.bounds !== null ? Math.floor((s.bounds.cy - fowOriginY) / tileSize) : -999;
        return { gx, gy };
      });
    const baseRunesNearHidden = baseRuneTiles.filter(({ gx, gy }) =>
      hiddenLanternSpecs.some((h) => Math.hypot(gx - h.x, gy - h.y) <= h.lightRadius * 0.72),
    );
    expect(
      baseRunesNearHidden.length,
      'non-vacuous precondition: baseFowRec must emit >= 2 dark-hall runes inside hidden lantern 0.72x radius',
    ).toBeGreaterThanOrEqual(2);

    const serializeRunes = (rec: RecordingCtxHandle): string[] =>
      rec.strokes
        .filter(isSealCourtRuneStroke)
        .map((s) => `${s.bounds?.cx.toFixed(1)},${s.bounds?.cy.toFixed(1)}:${s.alpha.toFixed(5)}`)
        .sort();
    const baseRunesSig = serializeRunes(baseFowRec);
    const hiddenRunesSig = serializeRunes(hiddenLanternRec);
    expect(baseRunesSig.length).toBe(8);
    expect(
      hiddenRunesSig,
      'hidden patrol lanterns behind solid divider wall must produce 0 diff in visible 3F runes (leakedDiff === false)',
    ).toEqual(baseRunesSig);

    // Direct drawSealCourtAmbientOverlay FoW filter checks: 'hidden', 'explored', and walkable:false lanterns
    // placed at d = 2.0 <= 2.16 (0.72 * 3) from visible dark plinth (17, 13) MUST NEVER suppress (17, 13)!
    for (const [label, maskedCell] of [
      ['hidden lantern', makeCell(17, 11, { walkable: true, fog: 'hidden' })],
      ['explored lantern', makeCell(17, 11, { walkable: true, fog: 'explored' })],
      ['non-walkable wall lantern', makeCell(17, 11, { walkable: false, fog: 'visible' })],
    ] as const) {
      const directFowCells: DungeonRenderCell[] = [
        // Visible lantern at (6, 9) + 4 flanks + 2 landmarks -> 6 pre-plinth slots
        makeCell(6, 9),
        makeCell(5, 9),
        makeCell(7, 9),
        makeCell(6, 8),
        makeCell(6, 10),
        makeCell(10, 9, { marker: 'altar' }),
        makeCell(11, 9, { marker: 'vault' }),
        // Player at (14, 9) + player-lit upper plinths ahead of (17, 13)
        makeCell(playerX, playerY),
        ...upperPlayerLitPlinths.slice(0, 2).map((p) => makeCell(p.gx, p.gy)),
        // Masked lantern tile at (17, 11) (d = 2.0 from (17, 13)) + visible dark plinth (17, 13)
        maskedCell,
        makeCell(17, 13),
        ...(secondDarkPlinth !== null ? [makeCell(secondDarkPlinth.gx, secondDarkPlinth.gy)] : []),
      ];
      const directRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        directRec.ctx,
        directFowCells,
        0,
        0,
        tileSize,
        theme3,
        1.15,
        playerX,
        playerY,
        1280,
        960,
        [
          { x: 6, y: 9, lightRadius: 3 },
          { x: 17, y: 11, lightRadius: 3 },
        ],
      );
      const directKeys = new Set(directRec.strokes.filter(isSealCourtRuneStroke).map((s) => runeTileKey(s)));
      expect(
        directKeys.has('17,13'),
        `direct FoW check (${label}): non-visible/non-walkable lantern at d=2.0 must NEVER suppress dark plinth (17,13)`,
      ).toBe(true);
    }

    // 8c. [WORLD-AUD-23.1 / WORLD-AUD-25.2] Exact Pass 3 0.72x patrol light radius + tile-AABB parity:
    //     With lightRadius=3, effective light reach is 3 * 0.72 = 2.16 tiles (measured to nearest tile-AABB point):
    //     - Tile with aabbDist <= 2.16 (e.g. (±2, 0) at 1.50 or (±2, ±2) corner at 2.121) is excluded by Pass 4a.
    //     - Tile with 2.16 < aabbDist <= 3.0 (e.g. (±3, ±1) at hypot(2.5, 0.5) = 2.550) IS eligible in Pass 4a!
    let innerLitPlinth: { readonly gx: number; readonly gy: number } | null = null;
    let ringBandPlinth: { readonly gx: number; readonly gy: number } | null = null;
    let farBackupPlinthA: { readonly gx: number; readonly gy: number } | null = null;
    let farBackupPlinthB: { readonly gx: number; readonly gy: number } | null = null;
    const lx = 5;
    const ly = 5;
    for (let gy = 1; gy <= 11; gy += 1) {
      for (let gx = 1; gx <= 15; gx += 1) {
        if (Math.abs(gx - lx) + Math.abs(gy - ly) <= 1) continue; // skip lantern center & cardinal flanks
        if (!probeIs3fPlinthAnchor(gx, gy)) continue;
        const adx = Math.max(0, Math.abs(gx - lx) - 0.5);
        const ady = Math.max(0, Math.abs(gy - ly) - 0.5);
        const d = Math.hypot(adx, ady);
        if (d <= 2.16 && innerLitPlinth === null) {
          innerLitPlinth = { gx, gy };
        } else if (d > 2.16 && d <= 3.0 && ringBandPlinth === null) {
          ringBandPlinth = { gx, gy };
        } else if (d > 5.0) {
          if (farBackupPlinthA === null) farBackupPlinthA = { gx, gy };
          else if (farBackupPlinthB === null) farBackupPlinthB = { gx, gy };
        }
      }
    }
    expect(innerLitPlinth).not.toBeNull();
    expect(ringBandPlinth).not.toBeNull();
    expect(farBackupPlinthA).not.toBeNull();
    expect(farBackupPlinthB).not.toBeNull();

    if (
      innerLitPlinth !== null &&
      ringBandPlinth !== null &&
      farBackupPlinthA !== null &&
      farBackupPlinthB !== null
    ) {
      const radiusCheckCells: DungeonRenderCell[] = [
        // Visible patrol lantern at (5,5) + 4 cardinal flanks (4 slots)
        makeCell(lx, ly),
        makeCell(lx - 1, ly),
        makeCell(lx + 1, ly),
        makeCell(lx, ly - 1),
        makeCell(lx, ly + 1),
        // 2 landmarks -> hits pre-plinth cap = 6 slots
        makeCell(1, 10, { marker: 'altar' }),
        makeCell(2, 10, { marker: 'vault' }),
        // Candidate order for Pass 4a (2 reserved slots):
        // 1) innerLitPlinth (d <= 2.16 -> MUST be skipped!)
        // 2) ringBandPlinth (2.16 < d <= 3.0 -> MUST be admitted under 0.72x!)
        // 3) farBackupPlinthA (d > 5.0 -> takes 2nd reserved slot)
        // 4) farBackupPlinthB (d > 5.0 -> unused because 8 slots full)
        makeCell(innerLitPlinth.gx, innerLitPlinth.gy),
        makeCell(ringBandPlinth.gx, ringBandPlinth.gy),
        makeCell(farBackupPlinthA.gx, farBackupPlinthA.gy),
        makeCell(farBackupPlinthB.gx, farBackupPlinthB.gy),
      ];
      const radiusRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        radiusRec.ctx,
        radiusCheckCells,
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
        [{ x: lx, y: ly, lightRadius: 3 }],
      );
      const radiusKeys = new Set(radiusRec.strokes.filter(isSealCourtRuneStroke).map((s) => runeTileKey(s)));
      expect(radiusKeys.size).toBe(8);
      expect(
        radiusKeys.has(`${innerLitPlinth.gx},${innerLitPlinth.gy}`),
        `plinth (${innerLitPlinth.gx},${innerLitPlinth.gy}) at d <= 2.16 (0.72 * 3) MUST be excluded by Pass 4a`,
      ).toBe(false);
      expect(
        radiusKeys.has(`${ringBandPlinth.gx},${ringBandPlinth.gy}`),
        `plinth (${ringBandPlinth.gx},${ringBandPlinth.gy}) at 2.16 < d <= 3.0 MUST be admitted under Pass 3 0.72x radius`,
      ).toBe(true);
      expect(radiusKeys.has(`${farBackupPlinthA.gx},${farBackupPlinthA.gy}`)).toBe(true);

      // 8d. Overlapping visible patrol lanterns on the SAME tile (5,5) with [lightRadius=1, lightRadius=6]:
      //     collectSealCourtVisiblePatrolLanterns must retain max(1, 6) * 0.72 = 4.32 tiles so
      //     ringBandPlinth (d <= 3.0 <= 4.32) is treated as lit and excluded in Pass 4a in favor of farBackupPlinthB!
      const dupLanternRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        dupLanternRec.ctx,
        radiusCheckCells,
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
        [
          { x: lx, y: ly, lightRadius: 1 },
          { x: lx, y: ly, lightRadius: 6 },
        ],
      );
      const dupKeys = new Set(dupLanternRec.strokes.filter(isSealCourtRuneStroke).map((s) => runeTileKey(s)));
      expect(dupKeys.size).toBe(8);
      expect(
        dupKeys.has(`${ringBandPlinth.gx},${ringBandPlinth.gy}`),
        'same-tile duplicate lantern with larger lightRadius=6 (4.32 effective) must exclude ringBandPlinth in Pass 4a',
      ).toBe(false);
      expect(dupKeys.has(`${farBackupPlinthA.gx},${farBackupPlinthA.gy}`)).toBe(true);
      expect(dupKeys.has(`${farBackupPlinthB.gx},${farBackupPlinthB.gy}`)).toBe(true);
    }

    // Ensure releaseTileFloorCache cleanly resets the visible-lantern scratch buffer without side effects
    releaseTileFloorCache();
    const postCleanRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(postCleanRec.ctx, [makeCell(3, 1)], 0, 0, tileSize, theme3, 1.15);
    expect(postCleanRec.strokes.filter(isSealCourtRuneStroke)).toHaveLength(1);
  });

  it('9. [WORLD-VIS-3F-DEEP-VERDIGRIS / QA-Vis-3FSealAmbientTooDim] upgrades 3F Pass A to high-alpha deep oxidized verdigris that survives Pass 3 warm player light across all tiers, strengthens dark corridors (G-R >= +24, maxD >= 20), and strictly lowers 6-surface 3-layer luminance while raising 19-token WCAG AA + Machado P/D/T contrast', () => {
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const floorBaseRgb = hexToRgb(p3.floorBase);
    const floorWashRgb = hexToRgb(p3.floorWash);
    const wallShadowInkRgb = hexToRgb(p3.wallShadowInk);
    const wallTrimSubtleRgb = hexToRgb(p3.wallTrimSubtle);
    const wallCapLum = rgbLuminance(hexToRgb(p3.wallCap));
    const accentMidRgb = hexToRgb(p3.accentMid);
    const emberRgb = hexToRgb(p3.accentBright);
    const patinaRgb = hexToRgb(SEAL_COURT_VERDIGRIS_PATINA);
    const legacyPatinaRgb = hexToRgb('#0086A8');

    const addLightRgb = (bg: Rgb, light: Rgb, alpha: number): Rgb => ({
      r: Math.min(255, bg.r + light.r * alpha),
      g: Math.min(255, bg.g + light.g * alpha),
      b: Math.min(255, bg.b + light.b * alpha),
    });

    const rgbHueDeg = (rgb: Rgb): number => {
      const mx = Math.max(rgb.r, rgb.g, rgb.b);
      const mn = Math.min(rgb.r, rgb.g, rgb.b);
      const d = mx - mn;
      if (d <= 1e-9) return 0;
      let h = 0;
      if (mx === rgb.r) {
        h = ((rgb.g - rgb.b) / d) % 6;
      } else if (mx === rgb.g) {
        h = (rgb.b - rgb.r) / d + 2;
      } else {
        h = (rgb.r - rgb.g) / d + 4;
      }
      h *= 60;
      return h < 0 ? h + 360 : h;
    };

    const maxChannelDelta = (a: Rgb, b: Rgb): number =>
      Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));

    const findContinuousExtremum = (
      sampleFn: (t: number) => number,
      mode: 'max' | 'min',
      periodSec = 4.8,
    ): number => {
      const coarseSteps = 96;
      const dt = periodSec / coarseSteps;
      let bestT = 0;
      let bestVal = mode === 'max' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
      const better = (a: number, b: number): boolean => (mode === 'max' ? a > b : a < b);
      for (let i = 0; i < coarseSteps; i += 1) {
        const t = i * dt;
        const v = sampleFn(t);
        if (better(v, bestVal)) {
          bestVal = v;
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
        if (better(f2, f1)) {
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
      const midVal = sampleFn((lo + hi) * 0.5);
      let out = bestVal;
      if (better(f1, out)) out = f1;
      if (better(f2, out)) out = f2;
      if (better(midVal, out)) out = midVal;
      return out;
    };

    const focalOnly: readonly DungeonRenderCell[] = [makeCell(4, 1, { marker: 'altar' })];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(4, 1, { marker: 'none' })];
    const ambientOnly: readonly DungeonRenderCell[] = [makeCell(3, 1, { marker: 'none' })];

    const measureAlphasAt = (
      cellsArg: readonly DungeonRenderCell[],
      t: number,
      px?: number,
      py?: number,
    ) => {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(rec.ctx, cellsArg, 0, 0, 48, theme3, t, px, py, 640, 480);
      let runeA = 0;
      let emberA = 0;
      for (const s of rec.strokes) {
        if (s.alpha > runeA) runeA = s.alpha;
      }
      for (const f of rec.fills) {
        if (f.alpha > emberA) emberA = f.alpha;
      }
      return { runeA, emberA };
    };

    const maxFocalRune = findContinuousExtremum((t) => measureAlphasAt(focalOnly, t).runeA, 'max');
    const minFocalRune = findContinuousExtremum((t) => measureAlphasAt(focalOnly, t).runeA, 'min');
    const maxPlayerRune = findContinuousExtremum(
      (t) => measureAlphasAt(playerOnly, t, 4, 1).runeA,
      'max',
    );
    const minPlayerRune = findContinuousExtremum(
      (t) => measureAlphasAt(playerOnly, t, 4, 1).runeA,
      'min',
    );
    const maxAmbientRune = findContinuousExtremum(
      (t) => measureAlphasAt(ambientOnly, t).runeA,
      'max',
    );
    const minAmbientRune = findContinuousExtremum(
      (t) => measureAlphasAt(ambientOnly, t).runeA,
      'min',
    );

    const maxFocalEmber = findContinuousExtremum((t) => measureAlphasAt(focalOnly, t).emberA, 'max');
    const maxPlayerEmber = findContinuousExtremum(
      (t) => measureAlphasAt(playerOnly, t, 4, 1).emberA,
      'max',
    );
    const maxAmbientEmber = findContinuousExtremum(
      (t) => measureAlphasAt(ambientOnly, t).emberA,
      'max',
    );

    // 9a. Prove legacy #0086A8 @ 0.118/0.100/0.088 washes back to warm brown (G - R < 0) under Pass 3
    //     warm player light (0.14 & 0.18), whereas live deep oxidized verdigris survives cleanly across
    //     focal, player, AND ambient tiers AND boosts dark-corridor floorBase presence to G - R >= +24!
    const pass3CoreRgb = hexToRgb(PALETTE.amberBright);
    const pass3MidRgb = hexToRgb(PALETTE.amberPrimary);
    const warmWashRgb = hexToRgb('#F0B45A');

    for (const [tierLabel, legacyAlpha] of [
      ['focal', 0.118],
      ['player', 0.1],
      ['ambient', 0.088],
    ] as const) {
      const legacyWash = blendRgb(legacyPatinaRgb, floorWashRgb, legacyAlpha);
      for (const lightAlpha of [0.14, 0.18] as const) {
        const legacyAddCore = addLightRgb(legacyWash, pass3CoreRgb, lightAlpha);
        const legacyAddMid = addLightRgb(legacyWash, pass3MidRgb, lightAlpha);
        const legacyOverWash = blendRgb(warmWashRgb, legacyWash, lightAlpha);
        expect(
          legacyAddCore.g - legacyAddCore.r,
          `legacy #0086A8 ${tierLabel} lit@${lightAlpha} (Pass 3 core) washes warm (G-R < 0)`,
        ).toBeLessThan(0);
        expect(
          legacyAddMid.g - legacyAddMid.r,
          `legacy #0086A8 ${tierLabel} lit@${lightAlpha} (Pass 3 mid) washes warm (G-R < 0)`,
        ).toBeLessThan(0);
        expect(
          legacyOverWash.g - legacyOverWash.r,
          `legacy #0086A8 ${tierLabel} lit@${lightAlpha} (#F0B45A wash) washes warm (G-R < 0)`,
        ).toBeLessThan(0);
      }
    }

    const tiers = [
      ['focal', maxFocalRune, minFocalRune, 0.118],
      ['player', maxPlayerRune, minPlayerRune, 0.1],
      ['ambient', maxAmbientRune, minAmbientRune, 0.088],
    ] as const;

    for (const [tierLabel, peakA, troughA, legacyAlpha] of tiers) {
      const washBlended = blendRgb(patinaRgb, floorWashRgb, peakA);
      const darkBlended = blendRgb(patinaRgb, floorBaseRgb, peakA);
      const darkTrough = blendRgb(patinaRgb, floorBaseRgb, troughA);
      const legacyDark = blendRgb(legacyPatinaRgb, floorBaseRgb, legacyAlpha);
      const legacyDarkTrough = blendRgb(legacyPatinaRgb, floorBaseRgb, legacyAlpha * 0.56);

      // Lit spawn room survival under real Pass 3 additive warm player light (both core & mid gradient stops)
      for (const [lightLabel, lightRgb] of [
        ['Pass3 amberBright(lighter)', pass3CoreRgb],
        ['Pass3 amberPrimary(lighter)', pass3MidRgb],
      ] as const) {
        const lit14 = addLightRgb(washBlended, lightRgb, 0.14);
        const lit18 = addLightRgb(washBlended, lightRgb, 0.18);
        const h14 = rgbHueDeg(lit14);
        const h18 = rgbHueDeg(lit18);
        expect(
          lit14.g - lit14.r,
          `${tierLabel} ${lightLabel} lit14: G-R >= +11`,
        ).toBeGreaterThanOrEqual(11);
        expect(
          lit18.g - lit18.r,
          `${tierLabel} ${lightLabel} lit18: G-R >= +8`,
        ).toBeGreaterThanOrEqual(8);
        expect(h14, `${tierLabel} ${lightLabel} lit14 hue >= 120`).toBeGreaterThanOrEqual(120);
        expect(h14, `${tierLabel} ${lightLabel} lit14 hue <= 195`).toBeLessThanOrEqual(195);
        expect(h18, `${tierLabel} ${lightLabel} lit18 hue >= 120`).toBeGreaterThanOrEqual(120);
        expect(h18, `${tierLabel} ${lightLabel} lit18 hue <= 195`).toBeLessThanOrEqual(195);
      }

      // Lit spawn room survival under source-over warm amber lantern wash (#F0B45A @ 0.14 & 0.18)
      const over14 = blendRgb(warmWashRgb, washBlended, 0.14);
      const over18 = blendRgb(warmWashRgb, washBlended, 0.18);
      expect(over14.g - over14.r, `${tierLabel} #F0B45A lit14: G-R >= +11`).toBeGreaterThanOrEqual(
        11,
      );
      expect(over18.g - over18.r, `${tierLabel} #F0B45A lit18: G-R >= +8`).toBeGreaterThanOrEqual(
        8,
      );
      const overH14 = rgbHueDeg(over14);
      expect(overH14, `${tierLabel} #F0B45A lit14 hue >= 120`).toBeGreaterThanOrEqual(120);
      expect(overH14, `${tierLabel} #F0B45A lit14 hue <= 195`).toBeLessThanOrEqual(195);

      // Dark corridor (floorBase #180F08): G - R >= +24, hue in [120, 195], temporal maxD >= 20
      const darkHue = rgbHueDeg(darkBlended);
      expect(
        darkBlended.g - darkBlended.r,
        `${tierLabel} dark floorBase: G-R >= +24`,
      ).toBeGreaterThanOrEqual(24);
      expect(darkHue, `${tierLabel} dark floorBase hue >= 120`).toBeGreaterThanOrEqual(120);
      expect(darkHue, `${tierLabel} dark floorBase hue <= 195`).toBeLessThanOrEqual(195);

      const peakVsBaseMaxD = maxChannelDelta(darkBlended, floorBaseRgb);
      const peakVsTroughMaxD = maxChannelDelta(darkBlended, darkTrough);
      const legacyPeakVsTroughMaxD = maxChannelDelta(legacyDark, legacyDarkTrough);
      expect(
        peakVsBaseMaxD,
        `${tierLabel} floorBase expanding-contour temporal maxD >= 20`,
      ).toBeGreaterThanOrEqual(20);
      expect(
        peakVsTroughMaxD,
        `${tierLabel} floorBase stationary peak-vs-trough maxD beats legacy`,
      ).toBeGreaterThan(legacyPeakVsTroughMaxD * 1.5);

      // Breath curve (0.56 + 0.44 * breath) stays intact across all 3 tiers
      expect(troughA / peakA, `${tierLabel} breath trough/peak ratio === 0.56`).toBeCloseTo(
        0.56,
        3,
      );
    }

    // 9b. Strict 3-layer photometry over ALL 6 3F surfaces (floorBase, floorWash, plinthWell,
    //     plinthClasp, plinthBevel, plinthCoreInner) x ALL captured 3F vignette stops x ALL 19
    //     foreground tokens x Normal + Machado P/D/T: L <= 0.024 (strictly safer than legacy
    //     #0086A8 @ 0.118!) and CR >= 4.5:1 (strictly higher than legacy 4.516:1!).
    disposeTileCaches();
    const vigVpRec = createRecordingCtx();
    drawDungeonViewport(
      vigVpRec.ctx,
      {
        floor: 3,
        width: 5,
        height: 5,
        playerX: 2,
        playerY: 2,
        cells: [makeCell(2, 2)],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const capturedVig = vigVpRec.radialGradients.find((g) => g.r0 > 0);
    expect(capturedVig).toBeDefined();
    const capturedVigStops = (capturedVig?.stops ?? []).map((s) => ({
      offset: s.offset,
      ...parseRgba(s.color),
    }));
    expect(capturedVigStops).toHaveLength(4);

    const plinthBevelRgb = blendRgb(wallTrimSubtleRgb, wallShadowInkRgb, 0.28);
    const plinthClaspRgb = blendRgb(accentMidRgb, wallShadowInkRgb, 0.22);
    const plinthCoreFaceRgb = blendRgb(floorWashRgb, wallShadowInkRgb, 0.18);
    const plinthCoreInnerRgb = blendRgb(accentMidRgb, plinthCoreFaceRgb, 0.22);

    const fgTokens: readonly (readonly [string, Rgb])[] = (
      [
        ['textPrimary', PALETTE.textPrimary],
        ['textMuted', PALETTE.textMuted],
        ['foeOchre', PALETTE.foeOchre],
        ['allyTeal', PALETTE.allyTeal],
        ['amberPrimary', PALETTE.amberPrimary],
        ['dangerCoral', PALETTE.dangerCoral],
        ['jadeBright', PALETTE.jadeBright],
        ['textSecondary', PALETTE.textSecondary],
        ['amberBright', PALETTE.amberBright],
        ['weaknessViolet', PALETTE.weaknessViolet],
        ['clanCorrode', PALETTE.clanCorrode],
        ['clanEcho', PALETTE.clanEcho],
        ['clanEmber', PALETTE.clanEmber],
        ['wallRimColor', p3.wallRimColor],
        ['elMetal', PALETTE.elMetal],
        ['elWood', PALETTE.elWood],
        ['elWater', PALETTE.elWater],
        ['elFire', PALETTE.elFire],
        ['elEarth', PALETTE.elEarth],
      ] as const
    ).map(([k, hex]) => [k, hexToRgb(hex)] as const);

    const measureWorstSurface = (baseRgb: Rgb) => {
      let worstL = 0;
      let worstCR = Number.POSITIVE_INFINITY;
      for (const stop of capturedVigStops) {
        const composed = blendRgb(stop.rgb, baseRgb, stop.alpha);
        const composedLum = rgbLuminance(composed);
        if (composedLum > worstL) worstL = composedLum;
        for (const [, fgRgb] of fgTokens) {
          const crNormal = lumContrast(rgbLuminance(fgRgb), composedLum);
          if (crNormal < worstCR) worstCR = crNormal;
          for (const [, matrix] of CVD_MATRICES) {
            const crCvd = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(composed, matrix));
            if (crCvd < worstCR) worstCR = crCvd;
          }
        }
      }
      return { worstL, worstCR };
    };

    const allSixSurfaces: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['plinthWell', wallShadowInkRgb],
      ['plinthClasp', plinthClaspRgb],
      ['plinthBevel', plinthBevelRgb],
      ['plinthCoreInner', plinthCoreInnerRgb],
    ];

    let newPassAOnlyMaxL = 0;
    let newPassAMaxL = 0;
    let newPassAMinCR = Number.POSITIVE_INFINITY;
    let legacyPassAMaxL = 0;
    let legacyPassAMinCR = Number.POSITIVE_INFINITY;

    for (const [surfaceName, bgRgb] of allSixSurfaces) {
      const newStacks: readonly (readonly [string, Rgb, boolean])[] = [
        ['singleRune(focal,peak)', blendRgb(patinaRgb, bgRgb, maxFocalRune), true],
        ['singleRune(focal,trough)', blendRgb(patinaRgb, bgRgb, minFocalRune), true],
        ['singleRune(player,peak)', blendRgb(patinaRgb, bgRgb, maxPlayerRune), true],
        ['singleRune(player,trough)', blendRgb(patinaRgb, bgRgb, minPlayerRune), true],
        ['singleRune(ambient,peak)', blendRgb(patinaRgb, bgRgb, maxAmbientRune), true],
        ['singleRune(ambient,trough)', blendRgb(patinaRgb, bgRgb, minAmbientRune), true],
        [
          'stacked(A->B,focal,peak)',
          blendRgb(emberRgb, blendRgb(patinaRgb, bgRgb, maxFocalRune), maxFocalEmber),
          false,
        ],
        [
          'stacked(A->B,focal,trough)',
          blendRgb(emberRgb, blendRgb(patinaRgb, bgRgb, minFocalRune), maxFocalEmber),
          false,
        ],
        [
          'stacked(B->A,focal,peak)',
          blendRgb(patinaRgb, blendRgb(emberRgb, bgRgb, maxFocalEmber), maxFocalRune),
          false,
        ],
        [
          'stacked(B->A,focal,trough)',
          blendRgb(patinaRgb, blendRgb(emberRgb, bgRgb, maxFocalEmber), minFocalRune),
          false,
        ],
        [
          'stacked(A->B,player,peak)',
          blendRgb(emberRgb, blendRgb(patinaRgb, bgRgb, maxPlayerRune), maxPlayerEmber),
          false,
        ],
        [
          'stacked(A->B,player,trough)',
          blendRgb(emberRgb, blendRgb(patinaRgb, bgRgb, minPlayerRune), maxPlayerEmber),
          false,
        ],
        [
          'stacked(B->A,player,peak)',
          blendRgb(patinaRgb, blendRgb(emberRgb, bgRgb, maxPlayerEmber), maxPlayerRune),
          false,
        ],
        [
          'stacked(B->A,player,trough)',
          blendRgb(patinaRgb, blendRgb(emberRgb, bgRgb, maxPlayerEmber), minPlayerRune),
          false,
        ],
        [
          'stacked(A->B,ambient,peak)',
          blendRgb(emberRgb, blendRgb(patinaRgb, bgRgb, maxAmbientRune), maxAmbientEmber),
          false,
        ],
        [
          'stacked(A->B,ambient,trough)',
          blendRgb(emberRgb, blendRgb(patinaRgb, bgRgb, minAmbientRune), maxAmbientEmber),
          false,
        ],
        [
          'stacked(B->A,ambient,peak)',
          blendRgb(patinaRgb, blendRgb(emberRgb, bgRgb, maxAmbientEmber), maxAmbientRune),
          false,
        ],
        [
          'stacked(B->A,ambient,trough)',
          blendRgb(patinaRgb, blendRgb(emberRgb, bgRgb, maxAmbientEmber), minAmbientRune),
          false,
        ],
      ];
      for (const [stackLabel, composedBase, isSingleRune] of newStacks) {
        const stats = measureWorstSurface(composedBase);
        if (isSingleRune && stats.worstL > newPassAOnlyMaxL) newPassAOnlyMaxL = stats.worstL;
        if (stats.worstL > newPassAMaxL) newPassAMaxL = stats.worstL;
        if (stats.worstCR < newPassAMinCR) newPassAMinCR = stats.worstCR;
        expect(
          stats.worstL,
          `${surfaceName}+${stackLabel}: L=${stats.worstL.toFixed(5)} <= 0.024`,
        ).toBeLessThanOrEqual(0.024);
        expect(
          stats.worstL,
          `${surfaceName}+${stackLabel}: L < wallCapLum`,
        ).toBeLessThan(wallCapLum);
        expect(
          stats.worstCR,
          `${surfaceName}+${stackLabel}: CR=${stats.worstCR.toFixed(3)} >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      const legacyStats = measureWorstSurface(
        blendRgb(emberRgb, blendRgb(legacyPatinaRgb, bgRgb, 0.118), maxFocalEmber),
      );
      if (legacyStats.worstL > legacyPassAMaxL) legacyPassAMaxL = legacyStats.worstL;
      if (legacyStats.worstCR < legacyPassAMinCR) legacyPassAMinCR = legacyStats.worstCR;
    }

    // Strictly safer worst-case luminance & contrast than legacy #0086A8 @ 0.118 on BOTH floorWash+A->B and all-6 surfaces
    // (including non-monotonic trough luminance where lower Pass A alpha exposes brighter plinthCoreInner L=0.02100).
    const newWashAB = measureWorstSurface(
      blendRgb(emberRgb, blendRgb(patinaRgb, floorWashRgb, maxFocalRune), maxFocalEmber),
    );
    const legacyWashAB = measureWorstSurface(
      blendRgb(emberRgb, blendRgb(legacyPatinaRgb, floorWashRgb, 0.118), maxFocalEmber),
    );
    expect(newWashAB.worstL, 'floorWash+A->B L strictly lower than legacy #0086A8').toBeLessThan(
      legacyWashAB.worstL,
    );
    expect(
      newWashAB.worstCR,
      'floorWash+A->B CR strictly higher than legacy #0086A8',
    ).toBeGreaterThan(legacyWashAB.worstCR);
    expect(newPassAOnlyMaxL, 'all-6-surface Pass A alone maxL <= 0.0185').toBeLessThanOrEqual(
      0.0185,
    );
    expect(newPassAMaxL, 'all-6-surface Pass A/B peak+trough maxL strictly lower than legacy').toBeLessThan(
      legacyPassAMaxL,
    );
    expect(newPassAMinCR, 'all-6-surface Pass A/B peak+trough minCR strictly higher than legacy').toBeGreaterThan(
      legacyPassAMinCR,
    );
    expect(newPassAMaxL, 'all-6-surface Pass A/B peak+trough maxL <= 0.0228').toBeLessThanOrEqual(
      0.0228,
    );
    expect(newPassAMinCR, 'all-6-surface Pass A/B peak+trough minCR >= 4.52:1').toBeGreaterThanOrEqual(
      4.52,
    );

    // 9c. Pass B ember peak alphas (0.0365 / 0.0295 / 0.0220) remain completely intact and strictly tiered
    expect(maxFocalEmber).toBeCloseTo(0.0365, 5);
    expect(maxPlayerEmber).toBeCloseTo(0.0295, 5);
    expect(maxAmbientEmber).toBeCloseTo(0.022, 5);
    expect(maxFocalEmber).toBeGreaterThan(maxPlayerEmber);
    expect(maxPlayerEmber).toBeGreaterThan(maxAmbientEmber);

    // 9d. [Red Team 4e45d66d P1] ALL 6 static 3F floor markers ('altar', 'elite', 'vault', 'sanctuary',
    //     'relic', 'entrance') defer out of StaticDungeonCache Pass 1 into Pass 2b strictly AFTER Pass
    //     2a-seal #002730 strokes across BOTH ts = 48 and ts = 64 AND under synthetic floor: 3 + corrodeTide
    //     (0 double-compositing, 1x well + outer groove + 3F bronze pedestal strictly after Pass 2a-seal).
    const static3FMarkers: readonly (readonly [RoomMarker, number, number, boolean])[] = [
      ['altar', 1, 1, true],
      ['elite', 2, 1, true],
      ['vault', 3, 1, true],
      ['sanctuary', 5, 1, true],
      ['relic', 6, 1, true],
      ['entrance', 7, 1, false],
    ];
    const wellStyle3 = withAlpha(p3.abyssBg, 0.34);
    const grooveStyle3 = withAlpha(p3.abyssBg, 0.72);

    const tileSizeCases: readonly (readonly [number, number, number])[] = [
      [48, 20, 12],
      [64, 9, 5],
    ];

    for (const [expectedTs, gridW, gridH] of tileSizeCases) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      activeDom = installSpyDom();

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < gridH; y += 1) {
        for (let x = 0; x < gridW; x += 1) {
          const isWall = x === 0 || y === 0 || x === gridW - 1 || y === gridH - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          for (const [m, mx, my] of static3FMarkers) {
            if (x === mx && y === my) {
              marker = m;
              break;
            }
          }
          if (x === 1 && y === 3) {
            marker = 'altar';
            fog = 'explored';
          }
          cells.push(makeCell(x, y, { walkable: !isWall, fog, marker }));
        }
      }

      const playerX = 4;
      const playerY = 2;
      const view: DungeonRenderView = {
        floor: 3,
        width: gridW,
        height: gridH,
        playerX,
        playerY,
        cells,
      };
      const vpRec = createRecordingCtx();
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.15, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth(), `ts=${expectedTs}: saveDepth === 0`).toBe(0);

      const actualTs = Math.max(
        48,
        Math.min(
          64,
          Math.floor(Math.min((VIEWPORT.width * 0.72) / gridW, (VIEWPORT.height * 0.76) / gridH)),
        ),
      );
      expect(actualTs, `expected viewport tileSize=${expectedTs}`).toBe(expectedTs);
      const originX = Math.round(VIEWPORT.width * 0.5 - (playerX + 0.5) * actualTs);
      const originY = Math.round(VIEWPORT.height * 0.5 - (playerY + 0.5) * actualTs);
      const ringR = actualTs * 0.34;

      // StaticDungeonCache must bake ONLY the explored altar (1 well), NEVER the 6 visible markers!
      const staticCanvas = activeDom.findStaticCanvas();
      expect(staticCanvas, `ts=${expectedTs}: StaticDungeonCache must exist`).toBeDefined();
      if (staticCanvas !== undefined) {
        const bakedWells = staticCanvas.handle.fills.filter(
          (f) => f.style === wellStyle3 && f.arcs.length > 0,
        );
        expect(
          bakedWells,
          `ts=${expectedTs}: StaticDungeonCache must bake only 1 explored altar well (0 visible 3F static seals)`,
        ).toHaveLength(1);
      }

      // Pass 2a-seal must emit #002730 verdigris strokes strictly BEFORE Pass 2b static seals
      const verdigrisStrokes = vpRec.strokes.filter(isSealCourtRuneStroke);
      expect(
        verdigrisStrokes.length,
        `ts=${expectedTs}: Pass 2a-seal must emit #002730 rune strokes`,
      ).toBeGreaterThanOrEqual(5);
      const lastVerdigrisSeq = Math.max(...verdigrisStrokes.map((s) => s.seq));

      for (const [marker, gx, gy, hasPedestal] of static3FMarkers) {
        const cx = originX + (gx + 0.5) * actualTs;
        const cy = originY + (gy + 0.5) * actualTs;
        const tileLeft = originX + gx * actualTs;
        const tileTop = originY + gy * actualTs;
        const inTile = (b: RecordedPathBounds | null): boolean =>
          b !== null &&
          b.minX >= tileLeft - 0.5 &&
          b.maxX <= tileLeft + actualTs + 0.5 &&
          b.minY >= tileTop - 0.5 &&
          b.maxY <= tileTop + actualTs + 0.5;

        const markerWells = vpRec.fills.filter(
          (f) =>
            f.style === wellStyle3 &&
            f.arcs.some(
              (a) =>
                Math.abs(a.x - cx) < 0.6 &&
                Math.abs(a.y - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        const markerGrooves = vpRec.strokes.filter(
          (s) =>
            s.style === grooveStyle3 &&
            s.arcs.some(
              (a) =>
                Math.abs(a.x - cx) < 0.6 &&
                Math.abs(a.y - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        const pedestalMounts = vpRec.fills.filter(
          (f) =>
            f.style === p3.wallShadowInk &&
            Math.abs(f.alpha - 0.72) < 1e-4 &&
            inTile(f.bounds),
        );
        const pedestalBrackets = vpRec.strokes.filter(
          (s) =>
            s.style === p3.wallTrimStrong &&
            Math.abs(s.alpha - 0.68) < 1e-4 &&
            inTile(s.bounds),
        );
        const pedestalRivets = vpRec.fills.filter(
          (f) =>
            f.style === p3.accentMid &&
            Math.abs(f.alpha - 0.74) < 1e-4 &&
            inTile(f.bounds),
        );

        expect(markerWells, `ts=${expectedTs} ${marker}: well paints strictly 1x`).toHaveLength(1);
        expect(markerGrooves, `ts=${expectedTs} ${marker}: groove paints strictly 1x`).toHaveLength(
          1,
        );
        expect(
          markerWells[0]?.seq ?? -1,
          `ts=${expectedTs} ${marker}: well paints strictly AFTER last Pass 2a-seal #002730 stroke`,
        ).toBeGreaterThan(lastVerdigrisSeq);
        expect(
          markerGrooves[0]?.seq ?? -1,
          `ts=${expectedTs} ${marker}: groove paints strictly AFTER last Pass 2a-seal #002730 stroke`,
        ).toBeGreaterThan(lastVerdigrisSeq);

        if (hasPedestal) {
          expect(
            pedestalMounts,
            `ts=${expectedTs} ${marker}: 3F bronze pedestal mount paints strictly 1x`,
          ).toHaveLength(1);
          expect(
            pedestalBrackets,
            `ts=${expectedTs} ${marker}: 3F bronze pedestal bracket paints strictly 1x`,
          ).toHaveLength(1);
          expect(
            pedestalRivets,
            `ts=${expectedTs} ${marker}: 3F bronze pedestal rivets paint strictly 1x`,
          ).toHaveLength(1);
          expect(
            pedestalMounts[0]?.seq ?? -1,
            `ts=${expectedTs} ${marker}: 3F pedestal mount paints strictly AFTER Pass 2a-seal`,
          ).toBeGreaterThan(lastVerdigrisSeq);
          expect(
            pedestalBrackets[0]?.seq ?? -1,
            `ts=${expectedTs} ${marker}: 3F pedestal bracket paints strictly AFTER Pass 2a-seal`,
          ).toBeGreaterThan(lastVerdigrisSeq);
          expect(
            pedestalRivets[0]?.seq ?? -1,
            `ts=${expectedTs} ${marker}: 3F pedestal rivets paint strictly AFTER Pass 2a-seal`,
          ).toBeGreaterThan(lastVerdigrisSeq);
        } else {
          expect(
            pedestalMounts,
            `ts=${expectedTs} ${marker}: non-pedestal marker emits 0 bronze pedestals`,
          ).toHaveLength(0);
        }
      }

      // Synthetic floor: 3 + corrodeTide across all 3 phases: 0 double-compositing (every flooded
      // visible static marker still paints strictly 1x in Pass 2b AFTER Pass 2a-seal!).
      const floodedMask = new Array<boolean>(gridW * gridH).fill(false);
      for (const [, gx, gy] of static3FMarkers) {
        floodedMask[gy * gridW + gx] = true;
      }
      floodedMask[3 * gridW + 1] = true;

      for (const phase of ['calm', 'warning', 'surge'] as const) {
        const tideVpRec = createRecordingCtx();
        drawDungeonViewport(
          tideVpRec.ctx,
          {
            ...view,
            corrodeTide: { phase, floodedMask },
          },
          VIEWPORT.width,
          VIEWPORT.height,
          1.15,
          { skipPlayerToken: true },
        );
        expect(tideVpRec.getSaveDepth(), `ts=${expectedTs} tide=${phase}: saveDepth === 0`).toBe(0);
        const tideVerdigris = tideVpRec.strokes.filter(isSealCourtRuneStroke);
        expect(tideVerdigris.length).toBeGreaterThanOrEqual(5);
        const lastTideVerdigrisSeq = Math.max(...tideVerdigris.map((s) => s.seq));

        for (const [marker, gx, gy, hasPedestal] of static3FMarkers) {
          const cx = originX + (gx + 0.5) * actualTs;
          const cy = originY + (gy + 0.5) * actualTs;
          const tileLeft = originX + gx * actualTs;
          const tileTop = originY + gy * actualTs;
          const inTile = (b: RecordedPathBounds | null): boolean =>
            b !== null &&
            b.minX >= tileLeft - 0.5 &&
            b.maxX <= tileLeft + actualTs + 0.5 &&
            b.minY >= tileTop - 0.5 &&
            b.maxY <= tileTop + actualTs + 0.5;

          const wells = tideVpRec.fills.filter(
            (f) =>
              f.style === wellStyle3 &&
              f.arcs.some(
                (a) =>
                  Math.abs(a.x - cx) < 0.6 &&
                  Math.abs(a.y - cy) < 0.6 &&
                  Math.abs(a.r - ringR) < 0.6,
              ),
          );
          const grooves = tideVpRec.strokes.filter(
            (s) =>
              s.style === grooveStyle3 &&
              s.arcs.some(
                (a) =>
                  Math.abs(a.x - cx) < 0.6 &&
                  Math.abs(a.y - cy) < 0.6 &&
                  Math.abs(a.r - ringR) < 0.6,
              ),
          );
          expect(
            wells,
            `ts=${expectedTs} tide=${phase} ${marker}: 0 double-compositing (well === 1x)`,
          ).toHaveLength(1);
          expect(
            grooves,
            `ts=${expectedTs} tide=${phase} ${marker}: 0 double-compositing (groove === 1x)`,
          ).toHaveLength(1);
          expect(
            wells[0]?.seq ?? -1,
            `ts=${expectedTs} tide=${phase} ${marker}: well strictly AFTER Pass 2a-seal`,
          ).toBeGreaterThan(lastTideVerdigrisSeq);
          if (hasPedestal) {
            const mounts = tideVpRec.fills.filter(
              (f) =>
                f.style === p3.wallShadowInk &&
                Math.abs(f.alpha - 0.72) < 1e-4 &&
                inTile(f.bounds),
            );
            expect(
              mounts,
              `ts=${expectedTs} tide=${phase} ${marker}: 0 double-compositing (pedestal === 1x)`,
            ).toHaveLength(1);
            expect(mounts[0]?.seq ?? -1).toBeGreaterThan(lastTideVerdigrisSeq);
          }
        }
      }
    }
  });
});
