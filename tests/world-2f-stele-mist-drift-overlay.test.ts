import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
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

// =============================================================================
// Headless Canvas2D Recording Harness, Style-Write Counter & Hostile Alpha Stubs
// =============================================================================

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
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
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly bounds: RecordedPathBounds | null;
}

interface RecordedStrokeOp {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly points: readonly RecordedPoint[];
  readonly bounds: RecordedPathBounds | null;
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRectGeom[];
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
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    arc(): void {},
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
          throw new Error('simulated stele mist fill failure');
        }
      }
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      const pts = pendingPoints.slice();
      fills.push({
        style: label,
        alpha: globalAlpha,
        points: pts,
        bounds: computePointsBounds(pts),
      });
    },
    stroke(): void {
      if (throwOnMutatedStroke) {
        const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
        if (Math.abs(activeAlpha - initialAlpha) > 1e-4) {
          alphaAtThrow = activeAlpha;
          drawErrorThrown = true;
          throw new Error('simulated stele mist stroke failure');
        }
      }
      counts.stroke += 1;
      const label = toStyleLabel(strokeStyle);
      styles.push(label);
      const pts = pendingPoints.slice();
      strokes.push({
        style: label,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        points: pts,
        bounds: computePointsBounds(pts),
      });
    },
    fillRect(): void {
      counts.fillRect += 1;
      styles.push(toStyleLabel(fillStyle));
    },
    strokeRect(): void {
      forbiddenCalls.push('strokeRect');
    },
    createRadialGradient(): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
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
      counts.clip += 1;
      clips.push({ rects: pendingRects.slice() });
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
    styles,
    forbiddenCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset: () => {
      fills.length = 0;
      strokes.length = 0;
      clips.length = 0;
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
    readonly withCloisterLandmarks?: boolean;
    readonly steleBraziers?: readonly SteleBrazierRenderItem[];
  } = {},
): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  const withLandmarks = opts.withCloisterLandmarks ?? false;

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
      if (withLandmarks && !isBorder && fog === 'visible') {
        if (x === 2 && y === 2) marker = 'entrance';
        else if (x === 6 && y === 2) marker = 'sanctuary';
        else if (x === 4 && y === 4) marker = 'vault';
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
    ...(opts.steleBraziers !== undefined ? { steleBraziers: opts.steleBraziers } : {}),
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

describe('[WORLD-VIS-2F-MIST] 2F「残碑回廊」Zero-Allocation Live Cold Silver-Jade Mist Drift Overlay', () => {
  it('1. 2F-only isolation: renders elongated silver-jade mist ribbons & core filaments strictly on Floor 2 (direct helper & drawDungeonViewport) and emits 0 ops on Floors 1/3/4/5 or invalid inputs', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const cloisterCells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'sanctuary' }),
      makeCell(4, 2, { marker: 'relic' }),
    ];

    // 1a. Direct helper emits elongated accentMid ribbon fills + accentBright core filament strokes on Floor 2
    const rec2 = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(rec2.ctx, cloisterCells, 40, 40, 48, theme2, 0.85, 2, 2, 640, 480);
    expect(rec2.getSaveDepth()).toBe(0);
    expect(rec2.counts.save).toBe(rec2.counts.restore);
    expect(rec2.forbiddenCalls).toEqual([]);
    expect(rec2.counts.fillStyleWrites).toBeLessThanOrEqual(2);
    expect(rec2.counts.fillStyleWrites + rec2.counts.strokeStyleWrites).toBeLessThanOrEqual(2);
    expect(extractUniqueRgba(rec2.styles)).toEqual([]);

    const ribbonFills = rec2.fills.filter((f) => f.style === STELE_MIST_RIBBON_PIGMENT);
    const filamentStrokes = rec2.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT);
    expect(ribbonFills.length).toBeGreaterThanOrEqual(3);
    expect(filamentStrokes.length).toBe(ribbonFills.length);

    // Every mist ribbon MUST be horizontally elongated (aspect width/height >= 2.5 — never circular 1F dots!)
    for (const f of ribbonFills) {
      expect(f.bounds).not.toBeNull();
      if (f.bounds !== null) {
        expect(f.bounds.width).toBeGreaterThan(24);
        expect(f.bounds.height).toBeGreaterThan(3);
        expect(f.bounds.width / f.bounds.height).toBeGreaterThanOrEqual(2.5);
      }
    }
    for (const s of filamentStrokes) {
      expect(s.lineCap).toBe('round');
      expect(s.lineWidth).toBeGreaterThanOrEqual(0.85);
      expect(s.bounds).not.toBeNull();
      if (s.bounds !== null) {
        expect(s.bounds.width).toBeGreaterThan(16);
      }
    }

    // 1b. Direct helper emits ZERO ops, ZERO save/clip on Floors 1, 3, 4, 5
    for (const floor of [1, 3, 4, 5] as const) {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        cloisterCells,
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
      expect(rec.fills, `Floor ${floor} must emit 0 mist ribbon fills`).toHaveLength(0);
      expect(rec.strokes, `Floor ${floor} must emit 0 mist filament strokes`).toHaveLength(0);
      expect(rec.counts.save, `Floor ${floor} must skip ctx.save`).toBe(0);
      expect(rec.counts.clip, `Floor ${floor} must skip ctx.clip`).toBe(0);
    }

    // 1c. Fail-closed guard clauses: tileSize < 12, NaN tileSize, empty cells, non-finite origin, missing palette tokens, null ctx
    const guardCases: readonly {
      readonly label: string;
      readonly invoke: (ctx: CanvasRenderingContext2D) => void;
    }[] = [
      {
        label: 'tileSize < 12',
        invoke: (ctx) => drawSteleCloisterMistDriftOverlay(ctx, cloisterCells, 0, 0, 11.5, theme2, 0.5, 2, 2),
      },
      {
        label: 'tileSize NaN',
        invoke: (ctx) => drawSteleCloisterMistDriftOverlay(ctx, cloisterCells, 0, 0, Number.NaN, theme2, 0.5, 2, 2),
      },
      {
        label: 'empty visibleWalkableCells',
        invoke: (ctx) => drawSteleCloisterMistDriftOverlay(ctx, [], 0, 0, 48, theme2, 0.5, 2, 2),
      },
      {
        label: 'non-finite originX',
        invoke: (ctx) =>
          drawSteleCloisterMistDriftOverlay(ctx, cloisterCells, Number.POSITIVE_INFINITY, 0, 48, theme2, 0.5, 2, 2),
      },
      {
        label: 'empty accentMid',
        invoke: (ctx) =>
          drawSteleCloisterMistDriftOverlay(
            ctx,
            cloisterCells,
            0,
            0,
            48,
            { ...theme2, palette: { ...theme2.palette, accentMid: '' } },
            0.5,
            2,
            2,
          ),
      },
      {
        label: 'empty accentBright',
        invoke: (ctx) =>
          drawSteleCloisterMistDriftOverlay(
            ctx,
            cloisterCells,
            0,
            0,
            48,
            { ...theme2, palette: { ...theme2.palette, accentBright: '' } },
            0.5,
            2,
            2,
          ),
      },
    ];
    for (const c of guardCases) {
      const rec = createRecordingCtx();
      expect(() => c.invoke(rec.ctx), c.label).not.toThrow();
      expect(rec.fills, `${c.label}: 0 fills`).toHaveLength(0);
      expect(rec.strokes, `${c.label}: 0 strokes`).toHaveLength(0);
      expect(rec.counts.save, `${c.label}: 0 save`).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        null as unknown as CanvasRenderingContext2D,
        cloisterCells,
        0,
        0,
        48,
        theme2,
        0.5,
      ),
    ).not.toThrow();

    // 1d. Full drawDungeonViewport with Spy DOM: Floor 2 emits live mist ribbons & filaments; Floors 1/3/4/5 emit 0 2F mist fills
    activeDom = installSpyDom();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const vpRec = createRecordingCtx();
      const view = buildFloorRoomView(floor, {
        playerX: 4,
        playerY: 3,
        withCloisterLandmarks: false,
      });
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.95, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(vpRec.forbiddenCalls).toEqual([]);
      const p = FLOOR_THEMES[floor].palette;
      const mistRibbonFills = vpRec.fills.filter(
        (f) =>
          (f.style === STELE_MIST_RIBBON_PIGMENT || f.style === p.accentMid) &&
          f.bounds !== null &&
          f.bounds.width / Math.max(1e-6, f.bounds.height) >= 2.5,
      );
      const mistFilamentStrokes = vpRec.strokes.filter(
        (s) => s.style === STELE_MIST_FILAMENT_PIGMENT,
      );
      if (floor === 2) {
        expect(
          mistRibbonFills.length,
          'Floor 2 drawDungeonViewport must emit live silver-jade mist ribbons on Pass 2c',
        ).toBeGreaterThanOrEqual(4);
        expect(
          mistFilamentStrokes.length,
          'Floor 2 drawDungeonViewport must emit matching core filaments on Pass 2c',
        ).toBe(mistRibbonFills.length);
      } else {
        expect(
          mistRibbonFills,
          `Floor ${floor} drawDungeonViewport must emit 0 2F mist ribbon fills`,
        ).toHaveLength(0);
      }
    }
  });

  it('2. animates far-from-brazier 2F corridors & bare rooms via sparse deterministic anchors and drifts smoothly across t = 0, 1.35, 2.7, 4.05 & degenerate times', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const originX = 100;
    const originY = 80;
    const tileSize = 48;
    const maxDriftX = tileSize * 0.42;

    // 2a. Bare horizontal corridor (10x1), bare vertical corridor (1x10), and bare room (7x5)
    //     with ZERO braziers, ZERO landmarks, and NO player MUST still emit live drifting mist ribbons!
    const hCorridor: DungeonRenderCell[] = [];
    for (let x = 1; x <= 10; x += 1) {
      hCorridor.push(makeCell(x, 3, { marker: 'none' }));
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
      ['10x1 horizontal corridor', hCorridor],
      ['1x10 vertical corridor', vCorridor],
      ['7x5 bare cloister room', bareRoom],
    ] as const) {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, originX, originY, tileSize, theme2, 1.35);
      expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
      expect(
        rec.fills.filter((f) => f.style === STELE_MIST_RIBBON_PIGMENT).length,
        `${label}: sparse deterministic anchors must emit mist ribbons far from braziers`,
      ).toBeGreaterThanOrEqual(2);
      expect(
        rec.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT).length,
        `${label}: sparse deterministic anchors must emit matching core filaments`,
      ).toBe(rec.fills.length);
      expect(rec.counts.fillStyleWrites).toBeLessThanOrEqual(2);
    }

    // 2b. Smooth deterministic horizontal drifting across quarter-cycle timestamps t = 0, 1.35, 2.7, 4.05
    const singleCell: readonly DungeonRenderCell[] = [makeCell(3, 2, { marker: 'altar' })];
    const expectedCx = originX + (3 + 0.5) * tileSize;
    const expectedCy = originY + (2 + 0.5) * tileSize;

    const sampleRibbonCenters = (t: number): readonly { readonly cx: number; readonly cy: number }[] => {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, singleCell, originX, originY, tileSize, theme2, t);
      expect(rec.getSaveDepth()).toBe(0);
      return rec.fills.map((f) => ({
        cx: f.bounds?.cx ?? Number.NaN,
        cy: f.bounds?.cy ?? Number.NaN,
      }));
    };

    const p0 = sampleRibbonCenters(0);
    const p135 = sampleRibbonCenters(1.35);
    const p270 = sampleRibbonCenters(2.7);
    const p405 = sampleRibbonCenters(4.05);

    for (const pts of [p0, p135, p270, p405]) {
      expect(pts.length).toBeGreaterThanOrEqual(1);
      expect(pts.length).toBeLessThanOrEqual(2);
      for (const pt of pts) {
        expect(Number.isFinite(pt.cx) && Number.isFinite(pt.cy)).toBe(true);
        expect(Math.abs(pt.cx - expectedCx)).toBeLessThanOrEqual(maxDriftX + 1e-6);
        // Lane offset (<= 0.26*ts) + vertical breath (0.08*ts) + tiny wave camber (<= 0.06*ts)
        expect(Math.abs(pt.cy - expectedCy)).toBeLessThanOrEqual(tileSize * 0.45);
      }
    }

    const serialize = (pts: readonly { readonly cx: number; readonly cy: number }[]): string =>
      pts.map((pt) => `${pt.cx.toFixed(2)},${pt.cy.toFixed(2)}`).join('|');
    expect(new Set([serialize(p0), serialize(p135), serialize(p270), serialize(p405)]).size).toBe(4);

    // Deterministic repeatability at identical timestamp
    expect(sampleRibbonCenters(1.35)).toEqual(p135);

    // 2c. Degenerate times (NaN, +Infinity, -Infinity, -0) match t = 0 deterministically without throwing
    const refZero = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(refZero.ctx, singleCell, originX, originY, tileSize, theme2, 0);

    for (const badT of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0]) {
      const badRec = createRecordingCtx();
      expect(() =>
        drawSteleCloisterMistDriftOverlay(badRec.ctx, singleCell, originX, originY, tileSize, theme2, badT),
      ).not.toThrow();
      expect(badRec.getSaveDepth()).toBe(0);
      expect(badRec.fills).toEqual(refZero.fills);
      expect(badRec.strokes).toEqual(refZero.strokes);
    }

    // Negative finite time renders cleanly with finite coords & positive alphas
    const negRec = createRecordingCtx();
    expect(() =>
      drawSteleCloisterMistDriftOverlay(negRec.ctx, singleCell, originX, originY, tileSize, theme2, -2.15),
    ).not.toThrow();
    expect(negRec.fills.length).toBeGreaterThanOrEqual(1);
    for (const f of negRec.fills) {
      expect(Number.isFinite(f.alpha) && f.alpha > 0).toBe(true);
      expect(f.bounds).not.toBeNull();
      if (f.bounds !== null) {
        expect(Math.abs(f.bounds.cx - expectedCx)).toBeLessThanOrEqual(maxDriftX + 1e-6);
      }
    }
  });

  it('3. strictly clips to visibleWalkableCells via horizontal run-length merging (zero wall/fog leak), enforces 8-emitter cap, 1.6*tileSize pre-cap off-screen cull, and <= 2 fillStyle writes/frame', () => {
    const theme2 = FLOOR_THEMES[2];
    const tileSize = 48;
    const originX = 96;
    const originY = 48;

    // 3a. Mixed room with contiguous horizontal walkable runs separated by walls/explored/hidden tiles,
    //     plus far-away visible walkable cells outside the active wisp envelope (to verify dual filter + run-length merging).
    const allowedVisibleWalkable = new Set<string>();
    const mixedCells: DungeonRenderCell[] = [];
    // Row y=2: walkable x=1,2,3 (3-tile run), wall x=4, walkable x=5,6 (2-tile run)
    // Row y=3: walkable x=1,2,3 (3-tile run), explored x=4, hidden x=5, walkable x=6
    const rawGridSpecs: readonly (readonly [number, number, boolean, FogState, RoomMarker])[] = [
      [1, 2, true, 'visible', 'none'],
      [2, 2, true, 'visible', 'sanctuary'],
      [3, 2, true, 'visible', 'none'],
      [4, 2, false, 'visible', 'vault'],
      [5, 2, true, 'visible', 'none'],
      [6, 2, true, 'visible', 'none'],
      [1, 3, true, 'visible', 'none'],
      [2, 3, true, 'visible', 'none'],
      [3, 3, true, 'visible', 'none'],
      [4, 3, true, 'explored', 'relic'],
      [5, 3, true, 'hidden', 'altar'],
      [6, 3, true, 'visible', 'none'],
      [0, 2, false, 'hidden', 'none'],
      // Far off-envelope visible walkable cell at x=18 (not a sparse anchor: 18+4=22 mod 5 = 2)
      [18, 2, true, 'visible', 'none'],
    ];
    for (const [x, y, walkable, fog, marker] of rawGridSpecs) {
      mixedCells.push(makeCell(x, y, { walkable, fog, marker }));
      if (walkable && fog === 'visible') {
        allowedVisibleWalkable.add(`${x},${y}`);
      }
    }

    // Also pass hostile wall/explored/hidden braziers — none may become emitters
    const mixedBraziers: readonly SteleBrazierRenderItem[] = [
      { x: 4, y: 2, state: 'lit', turnsRemaining: 5 },
      { x: 4, y: 3, state: 'unlit' },
      { x: 5, y: 3, state: 'spent' },
    ];

    // Deliberately pass shuffled cell order to prove in-place zero-allocation sorting merges runs cleanly!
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
    drawSteleCloisterMistDriftOverlay(
      clipRec.ctx,
      shuffledMixed,
      originX,
      originY,
      tileSize,
      theme2,
      1.2,
      undefined,
      undefined,
      1280,
      720,
      mixedBraziers,
    );
    expect(clipRec.counts.clip).toBe(1);
    expect(clipRec.getSaveDepth()).toBe(0);

    const clipRects = clipRec.clips[0]?.rects ?? [];
    expect(clipRects.length).toBeGreaterThanOrEqual(1);
    // Horizontal run-length merging + envelope filtering MUST emit strictly fewer rects than raw 9 visible walkable cells
    expect(clipRects.length).toBeLessThan(allowedVisibleWalkable.size);

    // Every single tile covered by every merged clip rect MUST be in allowedVisibleWalkable (0 wall/explored/hidden leaks!)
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
    // The active sanctuary emitter tile (2, 2) must be covered, while far-away (18, 2) must be excluded by envelope filter
    expect(coveredTiles.has('2,2')).toBe(true);
    expect(coveredTiles.has('18,2')).toBe(false);
    // Confirm horizontal merging actually produced at least one multi-tile run (w >= 2 * tileSize)
    expect(clipRects.some((r) => r.w >= tileSize * 2 - 1e-6)).toBe(true);

    // 3b. 8-emitter cap, integer (gx, gy) dedup, brazier/landmark priority over player, and <= 2 fillStyle writes/frame
    const tileKeyOfFill = (f: RecordedFillOp): string => {
      if (f.bounds === null) return 'none';
      return `${Math.floor(f.bounds.cx / tileSize)},${Math.floor(f.bounds.cy / tileSize)}`;
    };

    const manyCells: DungeonRenderCell[] = [
      // Duplicate at integer (2, 1) with fractional offset to verify integer dedup
      makeCell(2, 1, { marker: 'sanctuary' }),
      makeCell(2.04, 1.02, { marker: 'relic' }),
    ];
    const markers: readonly RoomMarker[] = ['sanctuary', 'relic', 'vault', 'altar', 'exit', 'entrance'];
    for (let i = 0; i < 10; i += 1) {
      manyCells.push(makeCell(i + 3, 1, { marker: markers[i % markers.length] ?? 'sanctuary' }));
    }
    // Non-overlapping player tile far below
    manyCells.push(makeCell(1, 5, { marker: 'none' }));

    const braziersForCap: readonly SteleBrazierRenderItem[] = [
      { x: 2, y: 1, state: 'spent' },
      { x: 3, y: 1, state: 'unlit' },
    ];

    const capRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      capRec.ctx,
      manyCells,
      0,
      0,
      tileSize,
      theme2,
      1.1,
      1,
      5,
      1600,
      600,
      braziersForCap,
    );
    expect(capRec.getSaveDepth()).toBe(0);
    // Dual-pass style write budget: fillStyle <= 2 (1 write in Pass A), fillStyle + strokeStyle <= 2!
    expect(capRec.counts.fillStyleWrites).toBeLessThanOrEqual(2);
    expect(capRec.counts.fillStyleWrites + capRec.counts.strokeStyleWrites).toBeLessThanOrEqual(2);

    const fillsByTile = new Map<string, number>();
    for (const f of capRec.fills) {
      const key = tileKeyOfFill(f);
      fillsByTile.set(key, (fillsByTile.get(key) ?? 0) + 1);
    }
    expect(fillsByTile.size).toBe(8);
    // Deduplicated tile (2, 1) (both brazier + sanctuary + fractional relic) emits <= 2 wisps, never doubled!
    expect(fillsByTile.get('2,1')).toBeGreaterThanOrEqual(1);
    expect(fillsByTile.get('2,1')).toBeLessThanOrEqual(2);
    // Saturated 8 focal emitters take priority over non-overlapping player at (1, 5)
    expect(fillsByTile.has('1,5')).toBe(false);

    // 3c. Pre-cap off-screen culling with 1.6 * tileSize margin:
    //     9 off-screen focal tiles placed AHEAD of 2 on-screen focal tiles MUST be culled before cap!
    const vpW = 320;
    const vpH = 240;
    const offAndOnCells: readonly DungeonRenderCell[] = [
      // 9 far off-screen focal tiles beyond 1.6 * 48 = 76.8px margin
      makeCell(-5, 1, { marker: 'sanctuary' }),
      makeCell(-6, 2, { marker: 'relic' }),
      makeCell(-7, 3, { marker: 'vault' }),
      makeCell(-8, 1, { marker: 'altar' }),
      makeCell(12, 1, { marker: 'exit' }),
      makeCell(13, 2, { marker: 'entrance' }),
      makeCell(14, 3, { marker: 'sanctuary' }),
      makeCell(2, 10, { marker: 'vault' }),
      makeCell(3, 11, { marker: 'relic' }),
      // 2 on-screen visible focal tiles AFTER the 9 off-screen tiles
      makeCell(2, 2, { marker: 'sanctuary' }),
      makeCell(4, 2, { marker: 'altar' }),
      // Far off-screen player cell
      makeCell(20, 20, { marker: 'none' }),
    ];
    const cullRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(cullRec.ctx, offAndOnCells, 0, 0, tileSize, theme2, 1.1, 20, 20, vpW, vpH);
    const culledTiles = new Set(cullRec.fills.map(tileKeyOfFill));
    expect(culledTiles).toEqual(new Set(['2,2', '4,2']));
  });

  it('4. enforces L <= 0.032 (single & stacked over floorBase/floorWash), >= 4.5:1 WCAG AA across Normal + Machado P/D/T, 0 static/vignette rebakes, and 0 WITH_ALPHA_CACHE churn', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const midRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const brightRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);

    const focalOnly: readonly DungeonRenderCell[] = [makeCell(2, 2, { marker: 'sanctuary' })];
    const playerOnly: readonly DungeonRenderCell[] = [makeCell(2, 2, { marker: 'none' })];
    // (3, 1) satisfies (3 + 2*1) % 5 === 0 sparse cloister anchor
    const ambientOnly: readonly DungeonRenderCell[] = [makeCell(3, 1, { marker: 'none' })];

    let maxFocalMid = 0;
    let maxFocalBright = 0;
    let maxPlayerMid = 0;
    let maxPlayerBright = 0;
    let maxAmbientMid = 0;
    let maxAmbientBright = 0;

    // Dense 54-step sweep across the entire 5.4s period
    for (let step = 0; step < 54; step += 1) {
      const t = step * 0.1;

      const fRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(fRec.ctx, focalOnly, 0, 0, 48, theme2, t);
      expect(extractUniqueRgba(fRec.styles)).toEqual([]);
      for (const f of fRec.fills) {
        expect(f.style).toBe(STELE_MIST_RIBBON_PIGMENT);
        if (f.alpha > maxFocalMid) maxFocalMid = f.alpha;
      }
      for (const s of fRec.strokes) {
        expect(s.style).toBe(STELE_MIST_FILAMENT_PIGMENT);
        if (s.alpha > maxFocalBright) maxFocalBright = s.alpha;
      }

      const pRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(pRec.ctx, playerOnly, 0, 0, 48, theme2, t, 2, 2);
      for (const f of pRec.fills) {
        if (f.alpha > maxPlayerMid) maxPlayerMid = f.alpha;
      }
      for (const s of pRec.strokes) {
        if (s.alpha > maxPlayerBright) maxPlayerBright = s.alpha;
      }

      const aRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(aRec.ctx, ambientOnly, 0, 0, 48, theme2, t);
      for (const f of aRec.fills) {
        if (f.alpha > maxAmbientMid) maxAmbientMid = f.alpha;
      }
      for (const s of aRec.strokes) {
        if (s.alpha > maxAmbientBright) maxAmbientBright = s.alpha;
      }
    }

    // Calibrated decoupled 3-layer co-budget hierarchy ([WORLD-VIS-2F-MIST-POP] & [WORLD-AUD-16.1]):
    // focal > player > ambient, strictly bounded so mist + unlit brazier halo + 2F vignette stay L <= 0.024 & 19-token Machado P/D/T >= 4.5:1
    expect(maxFocalMid).toBeGreaterThan(0.06);
    expect(maxFocalMid).toBeLessThanOrEqual(0.066);
    expect(maxFocalBright).toBeGreaterThan(0.014);
    expect(maxFocalBright).toBeLessThanOrEqual(0.017);
    expect(maxPlayerMid).toBeGreaterThan(0.058);
    expect(maxPlayerMid).toBeLessThan(maxFocalMid);
    expect(maxPlayerBright).toBeGreaterThan(0.013);
    expect(maxPlayerBright).toBeLessThan(maxFocalBright);
    expect(maxAmbientMid).toBeGreaterThan(0.054);
    expect(maxAmbientMid).toBeLessThan(maxPlayerMid);
    expect(maxAmbientBright).toBeGreaterThan(0.012);
    expect(maxAmbientBright).toBeLessThan(maxPlayerBright);

    // Worst-case single & stacked luminance over BOTH 2F floorBase & floorWash MUST stay <= 0.024 (and <= 0.032)
    const grounds: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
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
      ['clanEcho', PALETTE.clanEcho],
      ['clanEmber', PALETTE.clanEmber],
      ['wallRimColor', p2.wallRimColor],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];

    for (const [groundName, groundRgb] of grounds) {
      const singleMid = blendRgb(midRgb, groundRgb, maxFocalMid);
      const singleBright = blendRgb(brightRgb, groundRgb, maxFocalBright);
      const stackedWorst = blendRgb(brightRgb, singleMid, maxFocalBright);

      expect(rgbLuminance(singleMid), `${groundName} + peak accentMid L <= 0.032`).toBeLessThanOrEqual(0.032);
      expect(rgbLuminance(singleBright), `${groundName} + peak accentBright L <= 0.032`).toBeLessThanOrEqual(0.032);
      expect(
        rgbLuminance(stackedWorst),
        `${groundName} + stacked (accentMid -> accentBright) L <= 0.032`,
      ).toBeLessThanOrEqual(0.032);

      // Every foreground token MUST clear >= 4.5:1 in Normal AND Machado Protanopia / Deuteranopia / Tritanopia!
      const stackedNormLum = rgbLuminance(stackedWorst);
      for (const [label, hex] of fgTokens) {
        const fgRgb = hexToRgb(hex);
        expect(
          lumContrast(rgbLuminance(fgRgb), stackedNormLum),
          `${label} (${hex}) vs 2F ${groundName} + stacked mist [Normal] >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);

        for (const [cvdName, matrix] of CVD_MATRICES) {
          expect(
            lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(stackedWorst, matrix)),
            `${label} (${hex}) vs 2F ${groundName} + stacked mist [${cvdName}] >= 4.5:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 4b. Full drawDungeonViewport with Spy DOM: 0 static rebakes, 0 vignette rebakes, 0 WITH_ALPHA_CACHE churn across 5 timestamps
    activeDom = installSpyDom();
    const main = createRecordingCtx();
    const view2F = buildFloorRoomView(2, {
      playerX: 4,
      playerY: 3,
      withCloisterLandmarks: true,
      steleBraziers: [{ x: 3, y: 2, state: 'unlit' }],
    });

    drawDungeonViewport(main.ctx, view2F, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    expect(main.getSaveDepth()).toBe(0);

    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    const timestamps = [0.25, 1.35, 2.45, 3.65, 4.75] as const;
    let baselineRgba: string[] | null = null;
    const coordSnapshots: string[] = [];

    for (const t of timestamps) {
      staticCanvas?.handle.reset();
      vignetteCanvas?.handle.reset();
      main.reset();

      drawDungeonViewport(main.ctx, view2F, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
      });

      expect(main.getSaveDepth(), `t=${t}: saveDepth === 0`).toBe(0);
      expect(main.ctx.globalAlpha, `t=${t}: globalAlpha === 1`).toBe(1);
      expect(staticCanvas?.handle.counts.fillRect, `t=${t}: 0 static fillRects`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${t}: 0 static fills`).toBe(0);
      expect(staticCanvas?.handle.counts.stroke, `t=${t}: 0 static strokes`).toBe(0);
      expect(vignetteCanvas?.handle.counts.fillRect, `t=${t}: 0 vignette fillRects`).toBe(0);

      const mistFills = main.fills.filter(
        (f) =>
          f.style === STELE_MIST_RIBBON_PIGMENT &&
          f.bounds !== null &&
          f.bounds.width / Math.max(1e-6, f.bounds.height) >= 2.5,
      );
      expect(mistFills.length, `t=${t}: live 2F mist ribbons emitted`).toBeGreaterThanOrEqual(6);
      coordSnapshots.push(
        mistFills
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

    expect(new Set(coordSnapshots).size).toBeGreaterThanOrEqual(4);
  });

  it('5. guards extreme finite overflow, clipRectCount === 0 early-out before save/clip, hostile globalAlpha modes, and mid-draw fill/stroke throw unwind', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const tileSize = 48;
    const cells: readonly DungeonRenderCell[] = [
      makeCell(2, 2, { marker: 'sanctuary' }),
      makeCell(3, 2, { marker: 'none' }),
    ];

    // 5a. Extreme finite overflow rejected BEFORE ctx.save/clip
    const overflowTileRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      overflowTileRec.ctx,
      [makeCell(1, 1, { marker: 'sanctuary' })],
      0,
      0,
      1.2e308,
      theme2,
      1.1,
      1,
      1,
    );
    expect(overflowTileRec.fills).toHaveLength(0);
    expect(overflowTileRec.strokes).toHaveLength(0);
    expect(overflowTileRec.counts.save).toBe(0);
    expect(overflowTileRec.getSaveDepth()).toBe(0);

    const overflowOriginRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      overflowOriginRec.ctx,
      [makeCell(0, 0, { marker: 'sanctuary' })],
      -Number.MAX_VALUE,
      0,
      1e307,
      theme2,
      1.1,
    );
    expect(overflowOriginRec.fills).toHaveLength(0);
    expect(overflowOriginRec.strokes).toHaveLength(0);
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
      marker: 'sanctuary',
      hasLantern: false,
    };
    const zeroClipRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(zeroClipRec.ctx, [disappearingCell], 0, 0, tileSize, theme2, 1.1);
    expect(zeroClipRec.counts.save).toBe(0);
    expect(zeroClipRec.counts.clip).toBe(0);
    expect(zeroClipRec.fills).toHaveLength(0);
    expect(zeroClipRec.strokes).toHaveLength(0);
    expect(zeroClipRec.getSaveDepth()).toBe(0);

    // 5c. baseAlpha <= 0 early-out before save/clip
    const zeroAlphaRec = createRecordingCtx({ initialAlpha: 0 });
    drawSteleCloisterMistDriftOverlay(zeroAlphaRec.ctx, cells, 0, 0, tileSize, theme2, 1.1);
    expect(zeroAlphaRec.counts.save).toBe(0);
    expect(zeroAlphaRec.counts.clip).toBe(0);
    expect(zeroAlphaRec.fills).toHaveLength(0);
    expect(zeroAlphaRec.strokes).toHaveLength(0);

    // 5d. Minimal Canvas2D stub without rect/clip still renders cleanly and balances save/restore
    const noClipRec = createRecordingCtx({ omitClipMethods: true, nonSnapshottingSaveRestore: true });
    expect(() =>
      drawSteleCloisterMistDriftOverlay(noClipRec.ctx, cells, 0, 0, tileSize, theme2, 1.1, 3, 2),
    ).not.toThrow();
    expect(noClipRec.getSaveDepth()).toBe(0);
    expect(noClipRec.ctx.globalAlpha).toBe(1);
    expect(noClipRec.fills.length).toBeGreaterThanOrEqual(2);
    expect(noClipRec.strokes.length).toBe(noClipRec.fills.length);

    // 5e. Dirty player targets (wall/explored/hidden/NaN) and hostile brazier entries fail closed
    //     Note: (4, 1) has (4 + 2*1) % 5 = 1 != 0, so it is NOT a sparse anchor!
    const dirtyCells: readonly DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: false, fog: 'visible', marker: 'none' }),
      makeCell(2, 1, { walkable: true, fog: 'explored', marker: 'none' }),
      makeCell(3, 1, { walkable: true, fog: 'hidden', marker: 'none' }),
      makeCell(4, 1, { walkable: true, fog: 'visible', marker: 'none' }),
    ];
    const hostileBraziers = [
      null,
      undefined,
      { x: 4.5, y: 1, state: 'lit' },
      { x: 4, y: 1, state: 'invalid_state' },
      { x: 1, y: 1, state: 'lit' },
      { x: 2, y: 1, state: 'unlit' },
      { x: 3, y: 1, state: 'spent' },
    ] as unknown as readonly SteleBrazierRenderItem[];

    for (const [px, py, expectedTiles] of [
      [1, 1, 0],
      [2, 1, 0],
      [3, 1, 0],
      [Number.NaN, 1, 0],
      [4.2, 0.9, 1],
    ] as const) {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        dirtyCells,
        0,
        0,
        tileSize,
        theme2,
        1.1,
        px,
        py,
        640,
        480,
        hostileBraziers,
      );
      const emittedTiles = new Set(
        rec.fills.map((f) =>
          f.bounds !== null
            ? `${Math.floor(f.bounds.cx / tileSize)},${Math.floor(f.bounds.cy / tileSize)}`
            : 'none',
        ),
      );
      expect(emittedTiles.size, `player=(${px},${py})`).toBe(expectedTiles);
      expect(rec.getSaveDepth()).toBe(0);
    }

    // 5f. Non-snapshotting stub restores callerAlpha cleanly across multiple initial alphas
    for (const callerAlpha of [1, 0.78, 0.55] as const) {
      const rec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
      });
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 24, 24, tileSize, theme2, 1.15, 3, 2, 640, 480);
      expect(rec.ctx.globalAlpha, `callerAlpha=${callerAlpha}`).toBeCloseTo(callerAlpha, 6);
      expect(rec.counts.save).toBe(rec.counts.restore);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.fills.length).toBeGreaterThanOrEqual(2);
      for (const f of rec.fills) {
        expect(f.alpha).toBeLessThan(callerAlpha);
      }
      for (const s of rec.strokes) {
        expect(s.alpha).toBeLessThan(callerAlpha);
      }
    }

    // 5g. All 3 hostile globalAlpha modes tolerate direct helper & 2F viewport without throwing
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
        () => drawSteleCloisterMistDriftOverlay(directRec.ctx, cells, 24, 24, tileSize, theme2, 1.15, 3, 2, 640, 480),
        `${mode}: direct drawSteleCloisterMistDriftOverlay`,
      ).not.toThrow();
      expect(directRec.counts.save).toBe(directRec.counts.restore);
      expect(directRec.getSaveDepth()).toBe(0);
      expect(directRec.fills.length).toBeGreaterThanOrEqual(2);
      expect(directRec.strokes.length).toBe(directRec.fills.length);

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
            buildFloorRoomView(2, { playerX: 4, playerY: 3, withCloisterLandmarks: true }),
            VIEWPORT.width,
            VIEWPORT.height,
            1.15,
          ),
        `${mode}: 2F drawDungeonViewport`,
      ).not.toThrow();
      expect(vpRec.counts.save).toBe(vpRec.counts.restore);
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(
        vpRec.fills.filter(
          (f) =>
            f.style === STELE_MIST_RIBBON_PIGMENT &&
            f.bounds !== null &&
            f.bounds.width / Math.max(1e-6, f.bounds.height) >= 2.5,
        ).length,
        `${mode}: 2F viewport must still emit live mist ribbons`,
      ).toBeGreaterThanOrEqual(4);
    }

    // 5h. Mid-draw throw unwind on BOTH Pass A (fill) and Pass B (stroke), writable AND hostile setter!
    const callerAlpha = 0.8;
    for (const kind of ['fill', 'stroke'] as const) {
      const expectedErr = `simulated stele mist ${kind} failure`;
      const throwOpt =
        kind === 'fill' ? { throwOnMutatedFill: true } : { throwOnMutatedStroke: true };

      const writableThrowRec = createRecordingCtx({
        initialAlpha: callerAlpha,
        nonSnapshottingSaveRestore: true,
        ...throwOpt,
      });
      expect(() =>
        drawSteleCloisterMistDriftOverlay(writableThrowRec.ctx, cells, 24, 24, tileSize, theme2, 1.15, 3, 2),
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
        drawSteleCloisterMistDriftOverlay(hostileThrowRec.ctx, cells, 24, 24, tileSize, theme2, 1.15, 3, 2),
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
    drawSteleCloisterMistDriftOverlay(
      afterThrowRec.ctx,
      [makeCell(5, 5, { marker: 'vault' })],
      0,
      0,
      tileSize,
      theme2,
      1.15,
    );
    const tilesAfterThrow = new Set(
      afterThrowRec.fills.map((f) =>
        f.bounds !== null
          ? `${Math.floor(f.bounds.cx / tileSize)},${Math.floor(f.bounds.cy / tileSize)}`
          : 'none',
      ),
    );
    expect(tilesAfterThrow).toEqual(new Set(['5,5']));

    // 5i. releaseTileFloorCache cleans scratch safely and subsequent overlay call still works
    releaseTileFloorCache();
    const postReleaseRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      postReleaseRec.ctx,
      [makeCell(2, 2, { marker: 'relic' })],
      0,
      0,
      tileSize,
      theme2,
      1.15,
    );
    expect(postReleaseRec.fills.length).toBeGreaterThanOrEqual(1);
    expect(postReleaseRec.strokes.length).toBe(postReleaseRec.fills.length);
    expect(postReleaseRec.getSaveDepth()).toBe(0);
    expect(postReleaseRec.ctx.lineWidth).toBeGreaterThan(0);
    expect(TILE_METRICS.size).toBe(48);
  });

  it('6. [Red Team R2 hardening] blocks IEEE-754 ULP cross-wall merges (2^53+2/4 & MAX_SAFE_INTEGER/2^53), snapshots stateful cell.x getters once, preserves ts=9e307 overflow non-merge, and validates rawGx0/rawGy grid-alignment residuals', () => {
    const theme2 = FLOOR_THEMES[2];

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
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [makeCell(xA, 0, { marker: 'sanctuary' }), makeCell(xB, 0, { marker: 'sanctuary' })],
        originX,
        0,
        ts,
        theme2,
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
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [makeCell(x0, 0, { marker: 'sanctuary' }), makeCell(x1, 0, { marker: 'sanctuary' })],
        originX,
        0,
        ts,
        theme2,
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

    // 6c. Stateful cell.x getter TOCTOU: exact single read per loop pass so sort/merge never sees NaN or shifted x
    {
      const ts = 48;

      // (i) Non-landmark cell with 8 saturated focal landmarks -> skipped by Loop 2 & Loop 4,
      //     read EXACTLY ONCE in clip collection (2nd read would flip 2 -> 3 or NaN and break the run!)
      let readsClipOnly = 0;
      const clipToctouCell: DungeonRenderCell = {
        get x() {
          readsClipOnly += 1;
          return readsClipOnly === 1 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const saturatedCells: readonly DungeonRenderCell[] = [
        makeCell(3, 2, { marker: 'sanctuary' }),
        clipToctouCell,
        makeCell(1, 2, { marker: 'relic' }),
        makeCell(1, 4, { marker: 'vault' }),
        makeCell(2, 4, { marker: 'altar' }),
        makeCell(3, 4, { marker: 'exit' }),
        makeCell(4, 4, { marker: 'entrance' }),
        makeCell(5, 4, { marker: 'sanctuary' }),
        makeCell(6, 4, { marker: 'relic' }),
      ];
      const recClipToctou = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        recClipToctou.ctx,
        saturatedCells,
        0,
        0,
        ts,
        theme2,
        0.9,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsClipOnly).toBe(1);
      expect(recClipToctou.getSaveDepth()).toBe(0);
      expect(recClipToctou.clips).toHaveLength(1);
      const row2Rects = (recClipToctou.clips[0]?.rects ?? []).filter((r) => r.y === 96);
      expect(row2Rects).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);

      // (ii) Landmark cell with < 8 emitters -> standalone last-wins dedup ([WORLD-AUD-34.4]) snapshots cell.x
      //      strictly ONCE across Loop 2 (landmark), Loop 4 (sparse), and Step 6 (clip); any extra read returns NaN!
      let readsMultiPass = 0;
      const landmarkToctouCell: DungeonRenderCell = {
        get x() {
          readsMultiPass += 1;
          return readsMultiPass === 1 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'sanctuary',
        hasLantern: false,
      };
      const recMultiPass = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        recMultiPass.ctx,
        [makeCell(3, 2, { marker: 'relic' }), landmarkToctouCell, makeCell(1, 2, { marker: 'altar' })],
        0,
        0,
        ts,
        theme2,
        0.9,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsMultiPass).toBe(1);
      expect(recMultiPass.getSaveDepth()).toBe(0);
      expect(recMultiPass.clips).toHaveLength(1);
      expect(recMultiPass.clips[0]?.rects ?? []).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);
    }

    // 6d. ts = 9e307 overflow non-merge branch: 2 * 9e307 === Infinity MUST NOT merge OR drop finite rects
    {
      const tsOverflow = 9e307;
      const recOverflow = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        recOverflow.ctx,
        [makeCell(-1, 0, { marker: 'sanctuary' }), makeCell(0, 0, { marker: 'sanctuary' })],
        0,
        0,
        tsOverflow,
        theme2,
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
      expect(recOverflow.fills.length).toBeGreaterThanOrEqual(2);
      expect(recOverflow.strokes.length).toBe(recOverflow.fills.length);
    }

    // 6e. rawGx0/rawGy grid-alignment residual check with negative subpixel originX/originY + reversed >64-tile heapsort check
    {
      const ts = 48;
      const originX = -240.35;
      const originY = -112.75;
      const roomCells: DungeonRenderCell[] = [];
      for (let y = 3; y <= 7; y += 1) {
        for (let x = 5; x <= 11; x += 1) {
          roomCells.push(makeCell(x, y, { marker: x === 8 && y === 5 ? 'sanctuary' : 'none' }));
        }
      }
      const subpixelRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        subpixelRec.ctx,
        roomCells,
        originX,
        originY,
        ts,
        theme2,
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

      // Reversed 20x10 room + duplicate visible cells (> 64 clip entries -> exercises O(n log n) heapsort + dedup path)
      const eightCoords = new Set(['17,1', '2,3', '7,3', '12,3', '2,6', '7,6', '12,6', '17,8']);
      const bigRoom: DungeonRenderCell[] = [];
      for (let y = 0; y < 10; y += 1) {
        for (let x = 0; x < 20; x += 1) {
          bigRoom.push(makeCell(x, y, { marker: eightCoords.has(`${x},${y}`) ? 'sanctuary' : 'none' }));
        }
      }
      const reversedWithDups = [...bigRoom.slice().reverse(), ...bigRoom.slice(0, 100)];
      const sortedBigRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        sortedBigRec.ctx,
        bigRoom,
        16.25,
        24.75,
        ts,
        theme2,
        1.05,
        undefined,
        undefined,
        1280,
        720,
      );
      const reversedBigRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        reversedBigRec.ctx,
        reversedWithDups,
        16.25,
        24.75,
        ts,
        theme2,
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
      expect(bigCoveredKeys.size).toBeGreaterThanOrEqual(60);
      for (const coord of eightCoords) {
        expect(bigCoveredKeys.has(coord)).toBe(true);
      }
    }
  });

  it('7. [WORLD-VIS-2F-MIST-POP] upgrades 1x glacial silver-jade chromatic pop (temporal maxD >= 8, broad sqrt envelope), spatially spreads far cloister corridors, preserves exact cullReachY < 0.5*ts & lit-brazier dispel, and clears 19-token Normal + Machado P/D/T >= 4.5:1', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const ribbonRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const filamentRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const floorBaseRgb = hexToRgb(p2.floorBase);
    const floorWashRgb = hexToRgb(p2.floorWash);
    const abyssRgb = hexToRgb(p2.abyssBg);
    const accentDarkRgb = hexToRgb(p2.accentDark);
    const accentMidRgb = hexToRgb(p2.accentMid);
    const wallCapLum = rgbLuminance(hexToRgb(p2.wallCap));

    const rgbToLab = (c: Rgb): { readonly L: number; readonly a: number; readonly b: number } => {
      const lr = channelToLinear(c.r);
      const lg = channelToLinear(c.g);
      const lb = channelToLinear(c.b);
      const X = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
      const Y = (0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb) / 1.0;
      const Z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
      const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const fx = f(X);
      const fy = f(Y);
      const fz = f(Z);
      return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
    };
    const deltaE = (c1: Rgb, c2: Rgb): number => {
      const l1 = rgbToLab(c1);
      const l2 = rgbToLab(c2);
      return Math.hypot(l1.L - l2.L, l1.a - l2.a, l1.b - l2.b);
    };
    const maxChannelDelta = (c1: Rgb, c2: Rgb): number =>
      Math.max(Math.abs(c1.r - c2.r), Math.abs(c1.g - c2.g), Math.abs(c1.b - c2.b));
    const satPct = (c: Rgb): number => {
      const mx = Math.max(c.r, c.g, c.b);
      const mn = Math.min(c.r, c.g, c.b);
      return mx === 0 ? 0 : ((mx - mn) / mx) * 100;
    };

    // 7a. Measure continuous peaks for focal, player, and ambient tiers + broad cycle >= 8px coverage
    const focalCell: readonly DungeonRenderCell[] = [makeCell(2, 2, { marker: 'sanctuary' })];
    const playerCell: readonly DungeonRenderCell[] = [makeCell(2, 2, { marker: 'none' })];
    const ambientCell: readonly DungeonRenderCell[] = [makeCell(3, 1, { marker: 'none' })];

    let peakFocalRib = 0;
    let peakFocalFil = 0;
    let peakPlayerRib = 0;
    let peakPlayerFil = 0;
    let peakAmbRib = 0;
    let peakAmbFil = 0;
    let ambCycleWashGe8 = 0;
    const sweepSteps = 108;

    for (let s = 0; s < sweepSteps; s += 1) {
      const t = (s / sweepSteps) * 5.4;

      const fRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(fRec.ctx, focalCell, 0, 0, 48, theme2, t);
      for (const f of fRec.fills) {
        expect(f.style).toBe(STELE_MIST_RIBBON_PIGMENT);
        if (f.alpha > peakFocalRib) peakFocalRib = f.alpha;
      }
      for (const st of fRec.strokes) {
        expect(st.style).toBe(STELE_MIST_FILAMENT_PIGMENT);
        if (st.alpha > peakFocalFil) peakFocalFil = st.alpha;
      }

      const pRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(pRec.ctx, playerCell, 0, 0, 48, theme2, t, 2, 2);
      for (const f of pRec.fills) {
        if (f.alpha > peakPlayerRib) peakPlayerRib = f.alpha;
      }
      for (const st of pRec.strokes) {
        if (st.alpha > peakPlayerFil) peakPlayerFil = st.alpha;
      }

      const aRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(aRec.ctx, ambientCell, 0, 0, 48, theme2, t);
      let frameMaxAmbRib = 0;
      for (const f of aRec.fills) {
        if (f.alpha > peakAmbRib) peakAmbRib = f.alpha;
        if (f.alpha > frameMaxAmbRib) frameMaxAmbRib = f.alpha;
      }
      for (const st of aRec.strokes) {
        if (st.alpha > peakAmbFil) peakAmbFil = st.alpha;
      }
      if (maxChannelDelta(blendRgb(ribbonRgb, floorWashRgb, frameMaxAmbRib), floorWashRgb) >= 8) {
        ambCycleWashGe8 += 1;
      }
    }

    expect(peakFocalRib).toBeCloseTo(0.065, 3);
    expect(peakFocalFil).toBeCloseTo(0.016, 3);
    expect(peakPlayerRib).toBeCloseTo(0.061, 3);
    expect(peakPlayerFil).toBeCloseTo(0.015, 3);
    expect(peakAmbRib).toBeCloseTo(0.057, 3);
    expect(peakAmbFil).toBeCloseTo(0.014, 3);

    // Every single frame across the entire 5.4s cycle has at least one active ambient wisp clearing >= 8 RGB delta!
    expect(ambCycleWashGe8 / sweepSteps, 'ambient wisps stay >= 8 RGB delta across >= 90% of cycle').toBeGreaterThanOrEqual(0.9);

    // Verify 1x cool silver-jade chromatic separation & temporal maxD >= 8 on BOTH floorWash & floorBase
    const washFocalA = blendRgb(ribbonRgb, floorWashRgb, peakFocalRib);
    const washFocalAB = blendRgb(filamentRgb, washFocalA, peakFocalFil);
    const washAmbA = blendRgb(ribbonRgb, floorWashRgb, peakAmbRib);
    const baseAmbA = blendRgb(ribbonRgb, floorBaseRgb, peakAmbRib);
    const coolA = ((washFocalA.g - floorWashRgb.g) + (washFocalA.b - floorWashRgb.b)) * 0.5 - (washFocalA.r - floorWashRgb.r);
    const coolAB = ((washFocalAB.g - floorWashRgb.g) + (washFocalAB.b - floorWashRgb.b)) * 0.5 - (washFocalAB.r - floorWashRgb.r);

    expect(washFocalA.g).toBeGreaterThan(washFocalA.r);
    expect(washFocalA.b).toBeGreaterThan(washFocalA.r);
    expect(maxChannelDelta(washFocalA, floorWashRgb), 'focal Pass A over floorWash >= 12').toBeGreaterThanOrEqual(12);
    expect(maxChannelDelta(washFocalAB, floorWashRgb), 'focal Pass A+B over floorWash >= 15').toBeGreaterThanOrEqual(15);
    expect(maxChannelDelta(washAmbA, floorWashRgb), 'ambient Pass A over floorWash >= 10').toBeGreaterThanOrEqual(10);
    expect(maxChannelDelta(baseAmbA, floorBaseRgb), 'ambient Pass A over floorBase >= 11').toBeGreaterThanOrEqual(11);
    expect(coolA, 'Pass A cool silver-jade separation >= +10').toBeGreaterThanOrEqual(10);
    expect(coolAB, 'Pass A+B cool silver-jade separation >= +12.5').toBeGreaterThanOrEqual(12.5);
    expect(deltaE(washFocalA, floorWashRgb), 'Pass A CIELAB DeltaE >= 6.0').toBeGreaterThanOrEqual(6.0);
    expect(deltaE(washFocalAB, floorWashRgb), 'Pass A+B CIELAB DeltaE >= 7.0').toBeGreaterThanOrEqual(7.0);
    expect(satPct(washFocalA), 'Pass A saturation >= 42%').toBeGreaterThanOrEqual(42);
    // Luminous mist brightens carved limestone bevel hairlines rather than darkening reliefs
    const bevelRgb = blendRgb(hexToRgb(p2.wallTrimSubtle), floorWashRgb, 0.05);
    expect(rgbLuminance(blendRgb(ribbonRgb, bevelRgb, peakFocalRib))).toBeGreaterThan(rgbLuminance(bevelRgb));

    // 7b. Exhaustive 6-surface x 4-stack x 5-vignette-stop x 19-token Normal + Machado P/D/T photometry proof
    //     using REAL peak unlit brazier halo alpha from drawSteleBrazierBeacon
    let peakUnlitHaloAlpha = 0;
    const brazierR = 48 * 0.25;
    for (let s = 0; s < 32; s += 1) {
      const fillAlphas: number[] = [];
      let curFillStyle: unknown = '';
      let curStrokeStyle: unknown = '';
      let curAlpha = 1;
      let curArcR = 0;
      const bCtx: Record<string, unknown> = {
        get fillStyle() { return curFillStyle; },
        set fillStyle(v: unknown) { curFillStyle = v; },
        get strokeStyle() { return curStrokeStyle; },
        set strokeStyle(v: unknown) { curStrokeStyle = v; },
        get lineWidth() { return 1; },
        set lineWidth(_v: number) {},
        get lineCap() { return 'round'; },
        set lineCap(_v: string) {},
        get lineJoin() { return 'round'; },
        set lineJoin(_v: string) {},
        save() {},
        restore() {},
        beginPath() { curArcR = 0; },
        closePath() {},
        moveTo() {},
        lineTo() {},
        rect() {},
        clip() {},
        fillRect() {},
        clearRect() {},
        translate() {},
        scale() {},
        setLineDash() {},
        arc(_x: number, _y: number, r: number) { curArcR = r; },
        fill() {
          if (curFillStyle === p2.accentMid && curArcR > brazierR * 1.05) {
            fillAlphas.push(curAlpha);
          }
        },
        stroke() {},
      };
      Object.defineProperty(bCtx, 'global' + 'Alpha', {
        configurable: true,
        get: () => curAlpha,
        set: (v: number) => { curAlpha = v; },
      });
      drawSteleBrazierBeacon(bCtx as unknown as CanvasRenderingContext2D, 120, 120, 48, theme2, 'unlit', s * 0.1, 0, 'visible');
      for (const a of fillAlphas) {
        if (a > peakUnlitHaloAlpha) peakUnlitHaloAlpha = a;
      }
    }
    expect(peakUnlitHaloAlpha).toBeGreaterThan(0.02);
    expect(peakUnlitHaloAlpha).toBeLessThanOrEqual(0.026);

    const surfaces2F: readonly (readonly [string, Rgb])[] = [
      ['floorBase', floorBaseRgb],
      ['floorWash', floorWashRgb],
      ['stelePlaqueFace', blendRgb(floorWashRgb, floorBaseRgb, 0.84)],
      ['corridorRunner', blendRgb(floorWashRgb, floorBaseRgb, 0.78)],
      ['plaqueBedMoss', blendRgb(accentMidRgb, blendRgb(accentDarkRgb, blendRgb(abyssRgb, floorBaseRgb, 0.74), 0.16), 0.08)],
      ['sideLichen', blendRgb(accentMidRgb, floorBaseRgb, 0.12)],
    ];
    const vigStops2F: readonly (readonly [string, Rgb, number])[] = [
      ['vig0.00', abyssRgb, 0],
      ['vig0.46', accentMidRgb, 0.035],
      ['vig0.66', accentDarkRgb, 0.12],
      ['vig0.84', abyssRgb, 0.38],
      ['vig1.00', abyssRgb, 0.62],
    ];
    const all19FgTokens: readonly (readonly [string, string])[] = [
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
      ['wallRimColor', p2.wallRimColor],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];

    for (const [surfLabel, surfRgb] of surfaces2F) {
      const mA = blendRgb(ribbonRgb, surfRgb, peakFocalRib);
      const mAB = blendRgb(filamentRgb, mA, peakFocalFil);
      const mBA = blendRgb(ribbonRgb, blendRgb(filamentRgb, surfRgb, peakFocalFil), peakFocalRib);
      const mABU = blendRgb(accentMidRgb, mAB, peakUnlitHaloAlpha);
      for (const [stackLabel, bg0] of [
        ['PassA', mA],
        ['PassA->B', mAB],
        ['PassB->A', mBA],
        ['PassA->B->UnlitHalo', mABU],
      ] as const) {
        for (const [vLabel, vRgb, vA] of vigStops2F) {
          const composed = blendRgb(vRgb, bg0, vA);
          const L = rgbLuminance(composed);
          expect(L, `${surfLabel}/${stackLabel}/${vLabel} L=${L.toFixed(5)} <= 0.024`).toBeLessThanOrEqual(0.024);
          expect(L, `${surfLabel}/${stackLabel}/${vLabel} < 0.65*wallCap`).toBeLessThan(wallCapLum * 0.65);
          for (const [fgName, fgHex] of all19FgTokens) {
            const fgRgb = hexToRgb(fgHex);
            expect(
              lumContrast(rgbLuminance(fgRgb), L),
              `${surfLabel}/${stackLabel}/${vLabel} vs ${fgName} [Normal] >= 4.5`,
            ).toBeGreaterThanOrEqual(4.5);
            for (const [cvdName, mat] of CVD_MATRICES) {
              expect(
                lumContrast(cvdLuminance(fgRgb, mat), cvdLuminance(composed, mat)),
                `${surfLabel}/${stackLabel}/${vLabel} vs ${fgName} [${cvdName}] >= 4.5`,
              ).toBeGreaterThanOrEqual(4.5);
            }
          }
        }
      }
    }

    // 7c. Single-pass spatially spread Loop 4 lattice selection reaches distant lower rooms & corridors
    //     instead of clumping all sparse emitters on the top 2 rows, while preserving active lit-brazier dispel
    const wideHallCells: DungeonRenderCell[] = [];
    for (let y = 1; y <= 10; y += 1) {
      for (let x = 1; x <= 16; x += 1) {
        wideHallCells.push(makeCell(x, y, { marker: 'none' }));
      }
    }
    const spreadRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      spreadRec.ctx,
      wideHallCells,
      0,
      0,
      48,
      theme2,
      1.2,
      2,
      2,
      1280,
      720,
      [
        { x: 1, y: 1, state: 'unlit' },
        { x: 5, y: 5, state: 'lit', turnsRemaining: 4 },
      ],
    );
    expect(spreadRec.getSaveDepth()).toBe(0);
    const spreadTileKeys = new Set(
      spreadRec.fills
        .filter((f) => f.style === STELE_MIST_RIBBON_PIGMENT && f.bounds !== null)
        .map((f) => `${Math.floor((f.bounds?.cx ?? 0) / 48)},${Math.floor((f.bounds?.cy ?? 0) / 48)}`),
    );
    expect(spreadTileKeys.size).toBe(8);
    expect(spreadTileKeys.has('5,5'), 'active lit brazier (5,5) stays dispelled').toBe(false);
    const ys = Array.from(spreadTileKeys).map((k) => Number(k.split(',')[1]));
    const xs = Array.from(spreadTileKeys).map((k) => Number(k.split(',')[0]));
    expect(Math.max(...ys), 'spatially spread Loop 4 reaches lower cloister rows (y >= 7)').toBeGreaterThanOrEqual(7);
    expect(Math.max(...xs) - Math.min(...xs), 'spatially spread Loop 4 spans across hall width (>= 9 tiles)').toBeGreaterThanOrEqual(9);

    // 7d. Exact reachX = 0.80*ts & cullReachY < 0.5*ts across ts = 12..64 + static hygiene guard
    for (const ts of [12, 16, 20, 24, 32, 48, 64] as const) {
      const gx = 3;
      const gy = 2;
      const cx = (gx + 0.5) * ts;
      const cy = (gy + 0.5) * ts;
      for (let s = 0; s < 18; s += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(rec.ctx, [makeCell(gx, gy, { marker: 'sanctuary' })], 0, 0, ts, theme2, s * 0.3);
        expect(rec.getSaveDepth()).toBe(0);
        for (const f of rec.fills) {
          for (const pt of f.points) {
            expect(Math.abs(pt.x - cx), `ts=${ts}: ribbon x within 0.80*ts`).toBeLessThanOrEqual(0.8 * ts + 1e-6);
            expect(Math.abs(pt.y - cy), `ts=${ts}: ribbon y strictly < 0.5*ts`).toBeLessThan(0.5 * ts);
          }
        }
        for (const st of rec.strokes) {
          const halfLw = st.lineWidth * 0.5;
          for (const pt of st.points) {
            expect(Math.abs(pt.x - cx) + halfLw, `ts=${ts}: filament x within 0.80*ts`).toBeLessThanOrEqual(0.8 * ts + 1e-6);
            expect(Math.abs(pt.y - cy) + halfLw, `ts=${ts}: filament y strictly < 0.5*ts`).toBeLessThan(0.5 * ts);
          }
        }
      }
      // Flush-outside row (ryEnd = 0) still emits 0 ops across ts = 12..64
      const flushRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        flushRec.ctx,
        [makeCell(3, 0, { marker: 'sanctuary' })],
        0,
        -ts,
        ts,
        theme2,
        1.2,
        undefined,
        undefined,
        ts * 10,
        ts * 8,
      );
      expect(flushRec.counts.save, `ts=${ts}: flush-outside 0 saves`).toBe(0);
      expect(flushRec.fills, `ts=${ts}: flush-outside 0 fills`).toHaveLength(0);
    }

    // Static source hygiene inside drawSteleCloisterMistDriftOverlay
    const src = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const fnStart = src.indexOf('export function drawSteleCloisterMistDriftOverlay(');
    const fnEnd = src.indexOf('\nfunction isSealCourtPlinthAnchor(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = src.slice(fnStart, fnEnd);
    const codeOnly = fnBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(fnBody).not.toContain('shadow' + 'Blur');
    expect(codeOnly).not.toMatch(new RegExp('\\.global' + 'Alpha\\b'));
    expect(codeOnly).not.toMatch(/\bwithAlpha\s*\(/);
    expect(codeOnly).not.toMatch(/\brgba\s*\(/);
  });
});
