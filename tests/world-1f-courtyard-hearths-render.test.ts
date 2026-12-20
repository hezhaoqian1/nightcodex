import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VIEWPORT, type FogState } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber, type FloorThemeSpec } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCourtyardHearthBeacon,
  drawDungeonViewport,
  releaseTileFloorCache,
  type CourtyardHearthRenderItem,
  type CourtyardHearthRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

interface ClipRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
  readonly halfLw: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly halfLw: number;
}

interface RecordedOp {
  readonly op: 'save' | 'restore' | 'clip' | 'fill' | 'stroke' | 'fillRect' | 'clearRect' | 'drawImage';
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly lineWidth?: number;
  readonly lineDash?: readonly number[];
  readonly clipRects?: readonly ClipRect[];
  readonly radius?: number;
  readonly pointCount?: number;
}

interface RecordingCtxOptions {
  readonly omitMethods?: readonly string[];
  readonly throwOnStrokeAfter?: number;
  readonly throwOnArcWhenLighter?: boolean;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly initialAlpha?: number;
  readonly initialLineDash?: readonly number[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: string[];
  readonly points: RecordedPoint[];
  readonly arcs: RecordedArc[];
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
  };
  readonly getAlpha: () => number;
  readonly getLineDash: () => readonly number[];
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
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
  readonly restore: () => void;
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  lineDash: number[];
  alphaVal: number;
  globalCompositeOperation: GlobalCompositeOperation;
  clipRects: ClipRect[];
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

function createRecordingCtx(opts: RecordingCtxOptions = {}): RecordingCtxHandle {
  const omitted = new Set(opts.omitMethods ?? []);
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
  const points: RecordedPoint[] = [];
  const arcs: RecordedArc[] = [];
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
  };

  let saveDepth = 0;
  let minSaveDepth = 0;
  let strokeCounter = 0;

  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lineDash: number[] = [...(opts.initialLineDash ?? [])];
  let alphaVal = opts.initialAlpha ?? 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let activeClipRects: ClipRect[] = [];
  let pendingRects: ClipRect[] = [];
  let pendingPoints: { x: number; y: number }[] = [];
  let pendingArcs: { x: number; y: number; rx: number; ry: number }[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: CtxSnapshot[] = [];

  const toStyleLabel = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
    }
    if (value !== null && typeof value === 'object' && '__kind' in value) {
      return String((value as { __kind: unknown }).__kind);
    }
    return String(value);
  };

  const commitGeometry = (includeStroke: boolean): void => {
    const halfLw = includeStroke ? lineWidth * 0.5 : 0;
    for (let i = 0; i < pendingPoints.length; i += 1) {
      const pt = pendingPoints[i];
      if (pt !== undefined) {
        points.push({ x: pt.x, y: pt.y, halfLw });
      }
    }
    for (let i = 0; i < pendingArcs.length; i += 1) {
      const a = pendingArcs[i];
      if (a !== undefined) {
        arcs.push({ x: a.x, y: a.y, rx: a.rx, ry: a.ry, halfLw });
      }
    }
  };

  const raw: Record<string, unknown> = {
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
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
    save: (): void => {
      saveDepth += 1;
      counts.save += 1;
      ops.push({ op: 'save' });
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        alphaVal,
        globalCompositeOperation,
        clipRects: [...activeClipRects],
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore: (): void => {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      counts.restore += 1;
      ops.push({ op: 'restore' });
      const snap = stack.pop();
      if (snap !== undefined && opts.nonSnapshottingSaveRestore !== true) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        lineDash = snap.lineDash;
        alphaVal = snap.alphaVal;
        globalCompositeOperation = snap.globalCompositeOperation;
        activeClipRects = snap.clipRects;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    beginPath: (): void => {
      pendingRects = [];
      pendingPoints = [];
      pendingArcs = [];
    },
    closePath: (): void => {},
    moveTo: (x: number, y: number): void => {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo: (x: number, y: number): void => {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    arc: (x: number, y: number, r: number): void => {
      if (opts.throwOnArcWhenLighter === true && globalCompositeOperation === 'lighter') {
        throw new Error('simulated lighter arc failure');
      }
      const rx = Math.abs(r * sx);
      const ry = Math.abs(r * sy);
      pendingArcs.push({ x: tx + x * sx, y: ty + y * sy, rx, ry });
    },
    fill: (): void => {
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      commitGeometry(false);
      const lastArc = pendingArcs[pendingArcs.length - 1];
      ops.push({
        op: 'fill',
        style: label,
        alpha: alphaVal,
        compositeOp: globalCompositeOperation,
        lineDash: [...lineDash],
        clipRects: [...activeClipRects],
        pointCount: pendingPoints.length,
        ...(lastArc !== undefined ? { radius: Math.max(lastArc.rx, lastArc.ry) } : {}),
      });
    },
    stroke: (): void => {
      strokeCounter += 1;
      if (opts.throwOnStrokeAfter !== undefined && strokeCounter > opts.throwOnStrokeAfter) {
        throw new Error('simulated stroke failure');
      }
      counts.stroke += 1;
      const label = toStyleLabel(strokeStyle);
      styles.push(label);
      commitGeometry(true);
      ops.push({
        op: 'stroke',
        style: label,
        alpha: alphaVal,
        compositeOp: globalCompositeOperation,
        lineWidth,
        lineDash: [...lineDash],
        clipRects: [...activeClipRects],
        pointCount: pendingPoints.length,
      });
    },
    fillRect: (x: number, y: number, w: number, h: number): void => {
      counts.fillRect += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      ops.push({
        op: 'fillRect',
        style: label,
        alpha: alphaVal,
        compositeOp: globalCompositeOperation,
        clipRects: [...activeClipRects],
      });
      void x;
      void y;
      void w;
      void h;
    },
    clearRect: (): void => {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect' });
    },
    getLineDash: (): number[] => [...lineDash],
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get: () => alphaVal,
    set: (v: number) => {
      alphaVal = v;
    },
  });

  if (!omitted.has('rect')) {
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      pendingRects.push({ x, y, w, h });
    };
  }
  if (!omitted.has('clip')) {
    raw.clip = (): void => {
      counts.clip += 1;
      activeClipRects = [...pendingRects];
      ops.push({ op: 'clip', clipRects: [...activeClipRects] });
    };
  }
  if (!omitted.has('translate')) {
    raw.translate = (dx: number, dy: number): void => {
      tx += dx * sx;
      ty += dy * sy;
    };
  }
  if (!omitted.has('scale')) {
    raw.scale = (kx: number, ky: number): void => {
      sx *= kx;
      sy *= ky;
    };
  }
  if (!omitted.has('setLineDash')) {
    raw.setLineDash = (segments: readonly number[]): void => {
      lineDash = [...segments];
    };
  }
  if (!omitted.has('strokeRect')) {
    raw.strokeRect = (): void => {
      forbiddenCalls.push('strokeRect');
    };
  }
  if (!omitted.has('ellipse')) {
    raw.ellipse = (): void => {
      forbiddenCalls.push('ellipse');
    };
  }
  if (!omitted.has('createRadialGradient')) {
    raw.createRadialGradient = (): { __kind: string; addColorStop: (o: number, c: string) => void } => ({
      __kind: 'radialGradient',
      addColorStop: (_offset: number, color: string): void => {
        styles.push(color);
      },
    });
  }
  if (!omitted.has('createLinearGradient')) {
    raw.createLinearGradient = (): { __kind: string; addColorStop: (o: number, c: string) => void } => ({
      __kind: 'linearGradient',
      addColorStop: (_offset: number, color: string): void => {
        styles.push(color);
      },
    });
  }
  if (!omitted.has('drawImage')) {
    raw.drawImage = (_img: unknown, _dx?: number, _dy?: number, dw?: number): void => {
      counts.drawImage += 1;
      ops.push({
        op: 'drawImage',
        alpha: alphaVal,
        compositeOp: globalCompositeOperation,
        clipRects: [...activeClipRects],
        ...(typeof dw === 'number' ? { radius: dw * 0.5 } : {}),
      });
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    points,
    arcs,
    forbiddenCalls,
    counts,
    getAlpha: () => alphaVal,
    getLineDash: () => [...lineDash],
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    reset: () => {
      ops.length = 0;
      styles.length = 0;
      points.length = 0;
      arcs.length = 0;
      forbiddenCalls.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
      strokeCounter = 0;
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const canvases: MockOffscreenCanvas[] = [];

  const mockDocument = {
    createElement: (tag: string): MockOffscreenCanvas => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected tag: ${tag}`);
      }
      const handle = createRecordingCtx();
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

  (globalThis as { document?: unknown }).document = mockDocument;

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore: () => {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    },
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const unique = new Set<string>();
  for (let i = 0; i < styles.length; i += 1) {
    const token = styles[i];
    if (token !== undefined && token.startsWith('rgba(')) {
      unique.add(token);
    }
  }
  return Array.from(unique).sort();
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

function compositedContrast(fgHex: string, bgHex: string, alpha: number): number {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  const a = Math.max(0, Math.min(1, alpha));
  const r = fg.r * a + bg.r * (1 - a);
  const g = fg.g * a + bg.g * (1 - a);
  const b = fg.b * a + bg.b * (1 - a);
  const lf = rgbLuminance(r, g, b);
  const lb = rgbLuminance(bg.r, bg.g, bg.b);
  return (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
}

function measureMaxRadiusFromCenter(
  handle: RecordingCtxHandle,
  cx: number,
  cy: number,
): number {
  let maxDist = 0;
  for (let i = 0; i < handle.points.length; i += 1) {
    const pt = handle.points[i];
    if (pt !== undefined) {
      const dist = Math.hypot(pt.x - cx, pt.y - cy) + pt.halfLw;
      if (dist > maxDist) {
        maxDist = dist;
      }
    }
  }
  for (let i = 0; i < handle.arcs.length; i += 1) {
    const arc = handle.arcs[i];
    if (arc !== undefined) {
      if (Math.abs(arc.rx - arc.ry) < 1e-9) {
        const dist = Math.hypot(arc.x - cx, arc.y - cy) + arc.rx + arc.halfLw;
        if (dist > maxDist) {
          maxDist = dist;
        }
      } else {
        for (let k = 0; k < 64; k += 1) {
          const theta = (k / 64) * Math.PI * 2;
          const px = arc.x + Math.cos(theta) * arc.rx;
          const py = arc.y + Math.sin(theta) * arc.ry;
          const dist = Math.hypot(px - cx, py - cy) + arc.halfLw;
          if (dist > maxDist) {
            maxDist = dist;
          }
        }
      }
    }
  }
  return maxDist;
}

function measureVerticalSpan(handle: RecordingCtxHandle): number {
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < handle.points.length; i += 1) {
    const pt = handle.points[i];
    if (pt !== undefined) {
      if (pt.y - pt.halfLw < minY) minY = pt.y - pt.halfLw;
      if (pt.y + pt.halfLw > maxY) maxY = pt.y + pt.halfLw;
    }
  }
  for (let i = 0; i < handle.arcs.length; i += 1) {
    const arc = handle.arcs[i];
    if (arc !== undefined) {
      if (arc.y - arc.ry - arc.halfLw < minY) minY = arc.y - arc.ry - arc.halfLw;
      if (arc.y + arc.ry + arc.halfLw > maxY) maxY = arc.y + arc.ry + arc.halfLw;
    }
  }
  return Number.isFinite(minY) && Number.isFinite(maxY) ? maxY - minY : 0;
}

function build1FDungeonView(opts: {
  readonly floor?: FloorNumber;
  readonly width?: number;
  readonly height?: number;
  readonly cellOverrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>;
  readonly defaultFog?: FogState;
  readonly courtyardHearths?: readonly CourtyardHearthRenderItem[];
} = {}): DungeonRenderView {
  const width = opts.width ?? 13;
  const height = opts.height ?? 9;
  const defaultFog = opts.defaultFog ?? 'visible';
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorderWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !isBorderWall,
        fog: defaultFog,
        marker: 'none',
        hasLantern: false,
      };
      const patch = opts.cellOverrides?.get(`${x},${y}`);
      cells.push(patch !== undefined ? { ...base, ...patch } : base);
    }
  }
  return {
    floor: opts.floor ?? 1,
    width,
    height,
    playerX: Number.NaN,
    playerY: Number.NaN,
    cells,
    ...(opts.courtyardHearths !== undefined ? { courtyardHearths: opts.courtyardHearths } : {}),
  };
}

function hasKindledHearthFlameOps(
  rec: RecordingCtxHandle,
  brightColor: string,
): boolean {
  return rec.ops.some(
    (o) =>
      o.style === brightColor &&
      (o.op === 'stroke' || (o.op === 'fill' && (o.pointCount ?? 0) >= 4)),
  );
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  releaseTileFloorCache();
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('Commit 210B — 1F「残灯石炉」Courtyard Stone Hearth Procedural Renderer', () => {
  it('1. renders 3 distinct octagonal hearth states (dim, kindled, embers) in visible & explored fog within <= 0.43*tileSize, enforces WCAG 1.4.11 >= 3.0:1, blocks hidden/wall leaks, and layers beneath 1F rising lantern motes', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const states: readonly CourtyardHearthRenderState[] = ['dim', 'kindled', 'embers'];
    const fogs: readonly FogState[] = ['visible', 'explored'];

    // Bounds & primitive hygiene across compact-to-large tile sizes (10..64px)
    for (const tileSize of [10, 16, 24, 48, 64] as const) {
      const cx = 120;
      const cy = 120;
      for (const state of states) {
        for (const fog of fogs) {
          const rec = createRecordingCtx();
          drawCourtyardHearthBeacon(rec.ctx, cx, cy, tileSize, theme1, state, 0.35, 1, fog);
          expect(rec.getSaveDepth(), `${state}/${fog} ts=${tileSize}: saveDepth === 0`).toBe(0);
          expect(rec.getMinSaveDepth()).toBeGreaterThanOrEqual(0);
          expect(rec.getAlpha()).toBe(1);
          expect(rec.forbiddenCalls, `${state}/${fog} ts=${tileSize}: no ellipse/strokeRect`).toEqual([]);
          expect(rec.counts.fill + rec.counts.stroke).toBeGreaterThan(0);

          const maxR = measureMaxRadiusFromCenter(rec, cx, cy);
          expect(
            maxR,
            `${state}/${fog} ts=${tileSize}: radius ${maxR.toFixed(2)} must be <= 0.43*ts (${(0.43 * tileSize).toFixed(2)})`,
          ).toBeLessThanOrEqual(0.43 * tileSize + 1e-6);

          expect(extractUniqueRgba(rec.styles), `${state}/${fog} ts=${tileSize}: 0 rgba() churn`).toEqual([]);
        }
      }
    }

    // Distinct octagonal plinth, 4 bronze lugs & palette signatures at 48px
    const dimT0 = createRecordingCtx();
    drawCourtyardHearthBeacon(dimT0.ctx, 100, 100, 48, theme1, 'dim', 0.0, 0, 'visible');
    const dimTQuarter = createRecordingCtx();
    drawCourtyardHearthBeacon(dimTQuarter.ctx, 100, 100, 48, theme1, 'dim', 0.8, 0, 'visible');
    const dimTFullPeriod = createRecordingCtx();
    drawCourtyardHearthBeacon(dimTFullPeriod.ctx, 100, 100, 48, theme1, 'dim', 3.2, 0, 'visible');

    const kindledT0 = createRecordingCtx();
    drawCourtyardHearthBeacon(kindledT0.ctx, 100, 100, 48, theme1, 'kindled', 0.0, 0, 'visible');
    const kindledT1 = createRecordingCtx();
    drawCourtyardHearthBeacon(kindledT1.ctx, 100, 100, 48, theme1, 'kindled', 0.48, 0, 'visible');

    const embersT0 = createRecordingCtx();
    drawCourtyardHearthBeacon(embersT0.ctx, 100, 100, 48, theme1, 'embers', 0.0, 0, 'visible');
    const embersT1 = createRecordingCtx();
    drawCourtyardHearthBeacon(embersT1.ctx, 100, 100, 48, theme1, 'embers', 1.1, 0, 'visible');

    // Octagonal 8-vertex stone plinth fill present across all 3 states
    for (const [label, rec] of [
      ['dim', dimT0],
      ['kindled', kindledT0],
      ['embers', embersT0],
    ] as const) {
      const octFill = rec.ops.find(
        (o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8,
      );
      expect(octFill, `${label}: must paint 8-vertex octagonal plinth in wallCap`).toBeDefined();
    }

    // 'dim': slate octagonal plinth + muted bronze lugs + sleeping amber coal diamond + 3.2s warm-amber twin invitation arcs; zero lanternCoreBright/accentBright
    expect(dimT0.styles).toContain(p1.wallCap);
    expect(dimT0.styles).toContain(p1.abyssBg);
    expect(dimT0.styles).toContain(p1.wallRimColor);
    expect(dimT0.styles).toContain(p1.wallTrimStrong);
    expect(dimT0.styles).toContain(p1.wallShadowInk);
    expect(dimT0.styles).toContain(p1.lanternCoreMuted);
    expect(dimT0.styles).toContain(p1.lanternCorePrimary);
    expect(dimT0.styles).toContain(PALETTE.textPrimary);
    expect(dimT0.styles).not.toContain(p1.lanternCoreBright);
    expect(dimT0.styles).not.toContain(p1.accentBright);
    const dimInviteStrokesT0 = dimT0.ops.filter(
      (o) => o.op === 'stroke' && o.style === p1.lanternCorePrimary,
    );
    const dimInviteStrokesTQuarter = dimTQuarter.ops.filter(
      (o) => o.op === 'stroke' && o.style === p1.lanternCorePrimary,
    );
    const dimInviteStrokesTFull = dimTFullPeriod.ops.filter(
      (o) => o.op === 'stroke' && o.style === p1.lanternCorePrimary,
    );
    expect(dimInviteStrokesT0).toHaveLength(2);
    expect(dimInviteStrokesT0[0]?.alpha).not.toBeCloseTo(dimInviteStrokesTQuarter[0]?.alpha ?? -1, 3);
    expect(dimInviteStrokesT0[0]?.alpha).toBeCloseTo(dimInviteStrokesTFull[0]?.alpha ?? -1, 5);

    // 'kindled' (visible): warm outer ember halo (0.13 + 0.07*flicker) + bright rim + illuminated bronze lugs + layered lotus flame + spark bead
    expect(kindledT0.styles).toContain(p1.wallCap);
    expect(kindledT0.styles).toContain(p1.lanternCorePrimary);
    expect(kindledT0.styles).toContain(p1.lanternCoreBright);
    expect(kindledT0.styles).toContain(PALETTE.textPrimary);
    expect(kindledT0.styles).not.toContain(p1.accentBright);
    const haloFillT0 = kindledT0.ops.find(
      (o) => o.op === 'fill' && o.style === p1.lanternCorePrimary && (o.alpha ?? 1) < 0.25,
    );
    const haloFillT1 = kindledT1.ops.find(
      (o) => o.op === 'fill' && o.style === p1.lanternCorePrimary && (o.alpha ?? 1) < 0.25,
    );
    expect(haloFillT0).toBeDefined();
    expect(haloFillT0?.alpha ?? 0).toBeGreaterThanOrEqual(0.13 - 1e-6);
    expect(haloFillT0?.alpha ?? 1).toBeLessThanOrEqual(0.20 + 1e-6);
    expect(haloFillT0?.alpha).not.toBeCloseTo(haloFillT1?.alpha ?? -1, 3);

    // 'embers' (visible): intact warm slate plinth + wallTrimStrong rim + muted bronze lugs + steady ember coal cluster, soft slow breath, zero lanternCoreBright / spark bead
    expect(embersT0.styles).toContain(p1.wallCap);
    expect(embersT0.styles).toContain(p1.wallTrimStrong);
    expect(embersT0.styles).toContain(p1.wallShadowInk);
    expect(embersT0.styles).toContain(p1.lanternCoreMuted);
    expect(embersT0.styles).toContain(p1.lanternCorePrimary);
    expect(embersT0.styles).not.toContain(p1.lanternCoreBright);
    expect(embersT0.styles).not.toContain(PALETTE.textPrimary);
    expect(embersT0.styles).not.toContain(p1.accentBright);
    const emberCoreAlphasT0 = embersT0.ops
      .filter((o) => o.op === 'fill' && o.style === p1.lanternCorePrimary)
      .map((o) => o.alpha ?? 1);
    const emberCoreAlphasT1 = embersT1.ops
      .filter((o) => o.op === 'fill' && o.style === p1.lanternCorePrimary)
      .map((o) => o.alpha ?? 1);
    expect(emberCoreAlphasT0.length).toBeGreaterThanOrEqual(3);
    expect(emberCoreAlphasT0).not.toEqual(emberCoreAlphasT1);

    // Profile hierarchy: resting 'embers' is compact vs rising 'kindled' flame & halo
    expect(measureVerticalSpan(embersT0)).toBeLessThan(measureVerticalSpan(kindledT0));

    // Explored fog: 100% static across t, dimmed via alpha (< 0.85, > 0.35), zero lanternCoreBright, WCAG 1.4.11 >= 3.0:1
    for (const state of states) {
      const expA = createRecordingCtx();
      drawCourtyardHearthBeacon(expA.ctx, 100, 100, 48, theme1, state, 0.0, 2, 'explored');
      const expB = createRecordingCtx();
      drawCourtyardHearthBeacon(expB.ctx, 100, 100, 48, theme1, state, 1.73, 2, 'explored');
      expect(expA.ops, `explored ${state} must be 100% static across t`).toEqual(expB.ops);
      const maxAlpha = Math.max(...expA.ops.map((o) => o.alpha ?? 0));
      expect(maxAlpha, `explored ${state}: maxAlpha < 0.85`).toBeLessThan(0.85);
      expect(maxAlpha, `explored ${state}: maxAlpha > 0.35`).toBeGreaterThan(0.35);
      expect(expA.styles, `explored ${state}: zero lanternCoreBright`).not.toContain(
        p1.lanternCoreBright,
      );

      // Verify primary amber focal element clears WCAG 1.4.11 >= 3.0:1 against recessed bowl & floor
      const primaryOps = expA.ops.filter(
        (o) => (o.op === 'fill' || o.op === 'stroke') && o.style === p1.lanternCorePrimary,
      );
      expect(primaryOps.length, `explored ${state}: emits legible lanternCorePrimary focal`).toBeGreaterThan(0);
      const peakPrimaryAlpha = Math.max(...primaryOps.map((o) => o.alpha ?? 0));
      expect(
        compositedContrast(p1.lanternCorePrimary, p1.wallShadowInk, peakPrimaryAlpha),
        `explored ${state}: WCAG 1.4.11 >= 3.0:1 vs wallShadowInk`,
      ).toBeGreaterThanOrEqual(3.0);
    }

    // Direct call with fog === 'hidden' emits 0 ops
    const hiddenRec = createRecordingCtx();
    drawCourtyardHearthBeacon(hiddenRec.ctx, 100, 100, 48, theme1, 'kindled', 0.5, 0, 'hidden');
    expect(hiddenRec.ops).toHaveLength(0);
    expect(hiddenRec.getSaveDepth()).toBe(0);

    // Viewport Pass 2c fog & wall isolation: hidden and wall hearths match baseline 100%
    const overrides = new Map<string, Partial<DungeonRenderCell>>([
      ['3,4', { walkable: true, fog: 'visible' }],
      ['5,4', { walkable: true, fog: 'explored' }],
      ['7,4', { walkable: true, fog: 'hidden' }],
      ['9,4', { walkable: false, fog: 'visible' }],
      ['10,4', { walkable: false, fog: 'explored' }],
    ]);

    const baselineView = build1FDungeonView({ cellOverrides: overrides });
    const baseRec = createRecordingCtx();
    drawDungeonViewport(baseRec.ctx, baselineView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    const leakOnlyView = build1FDungeonView({
      cellOverrides: overrides,
      courtyardHearths: [
        { x: 7, y: 4, state: 'kindled', turnsRemaining: 5 },
        { x: 9, y: 4, state: 'kindled', turnsRemaining: 5 },
        { x: 10, y: 4, state: 'dim' },
      ],
    });
    const leakRec = createRecordingCtx();
    drawDungeonViewport(leakRec.ctx, leakOnlyView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(leakRec.ops).toEqual(baseRec.ops);

    // Visible + explored dim hearths clip tightly to respective walkable buckets
    const validView = build1FDungeonView({
      cellOverrides: overrides,
      courtyardHearths: [
        { x: 3, y: 4, state: 'dim' },
        { x: 5, y: 4, state: 'dim' },
      ],
    });
    const validRec = createRecordingCtx();
    drawDungeonViewport(validRec.ctx, validView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(validRec.getSaveDepth()).toBe(0);
    const octPlinthFills = validRec.ops.filter(
      (o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8,
    );
    expect(octPlinthFills).toHaveLength(2);
    const sortedAlphas = octPlinthFills.map((o) => o.alpha ?? 1).sort((a, b) => a - b);
    expect(sortedAlphas[0]).toBeLessThan(0.75);
    expect(sortedAlphas[1]).toBeGreaterThanOrEqual(0.95);
    const expClipRects = octPlinthFills[0]?.clipRects ?? [];
    const visClipRects = octPlinthFills[1]?.clipRects ?? [];
    expect(expClipRects).toHaveLength(1);
    expect(visClipRects.length).toBeGreaterThanOrEqual(1);
    expect(visClipRects).not.toEqual(expClipRects);
    const expRect = expClipRects[0];
    if (expRect !== undefined) {
      for (const r of visClipRects) {
        expect(r.x + r.w).toBeLessThanOrEqual(expRect.x + 1e-6);
      }
    }

    // Layering: 1F Pass 2c courtyard hearth plinth MUST render BEFORE 1F rising lantern motes
    const moteOverrides = new Map<string, Partial<DungeonRenderCell>>([
      ['6,4', { walkable: true, fog: 'visible', hasLantern: true }],
    ]);
    const layeredRec = createRecordingCtx();
    drawDungeonViewport(
      layeredRec.ctx,
      build1FDungeonView({
        floor: 1,
        cellOverrides: moteOverrides,
        courtyardHearths: [{ x: 4, y: 4, state: 'dim' }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.35,
      { skipPlayerToken: true },
    );
    expect(layeredRec.getSaveDepth()).toBe(0);
    const lastHearthPlinthIdx = layeredRec.ops.findIndex(
      (o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8,
    );
    // Lantern motes emit low-alpha warm amber circular fills in Pass 2c after hearths
    let lastMoteFillIdx = -1;
    for (let i = 0; i < layeredRec.ops.length; i += 1) {
      const op = layeredRec.ops[i];
      if (
        op !== undefined &&
        op.op === 'fill' &&
        op.compositeOp === 'source-over' &&
        (op.style === p1.lanternCoreBright || op.style === p1.lanternCorePrimary) &&
        op.radius !== undefined &&
        op.radius > 0 &&
        op.radius < 6
      ) {
        lastMoteFillIdx = i;
      }
    }
    expect(lastHearthPlinthIdx).toBeGreaterThan(-1);
    expect(lastMoteFillIdx).toBeGreaterThan(lastHearthPlinthIdx);
  });

  it('2. emits Pass 3 warm ember light pools for kindled (clamped [1,8] def 5) & embers (clamped [1,4] def 2), normalizes expired kindled -> embers, handles off-screen pools, and emits 0 light for dim/explored/hidden/wall', () => {
    const p1 = FLOOR_THEMES[1].palette;

    const buildWide1F = (
      courtyardHearths?: readonly CourtyardHearthRenderItem[],
      overrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>,
    ): DungeonRenderView =>
      build1FDungeonView({
        floor: 1,
        width: 40,
        height: 20,
        cellOverrides: overrides,
        courtyardHearths,
      });

    const vpOpts = { skipPlayerToken: true, cameraX: 20, cameraY: 10 } as const;
    const wallOverrides = new Map<string, Partial<DungeonRenderCell>>([
      ['19,10', { walkable: false, fog: 'visible' }],
    ]);

    // Baseline: 0 lighter pools
    const baseRec = createRecordingCtx();
    drawDungeonViewport(baseRec.ctx, buildWide1F(), VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);
    expect(baseRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // On-screen kindled hearth -> emits walkable (1.0x) + wall (0.34x) lighter pools
    const kindledRec = createRecordingCtx();
    drawDungeonViewport(
      kindledRec.ctx,
      buildWide1F([{ x: 20, y: 10, state: 'kindled', turnsRemaining: 5 }], wallOverrides),
      VIEWPORT.width,
      VIEWPORT.height,
      0.0,
      vpOpts,
    );
    expect(kindledRec.getSaveDepth()).toBe(0);
    const kindledLights = kindledRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(kindledLights).toHaveLength(2);
    const kFloorAlpha = kindledLights[0]?.alpha ?? 0;
    const kWallAlpha = kindledLights[1]?.alpha ?? 0;
    expect(kFloorAlpha).toBeCloseTo(0.168, 3);
    expect(kWallAlpha / kFloorAlpha).toBeCloseTo(0.34, 2);

    // On-screen embers hearth -> emits gentler walkable (1.0x) + wall (0.34x) waypoint light pools
    const embersRec = createRecordingCtx();
    drawDungeonViewport(
      embersRec.ctx,
      buildWide1F([{ x: 20, y: 10, state: 'embers' }], wallOverrides),
      VIEWPORT.width,
      VIEWPORT.height,
      0.0,
      vpOpts,
    );
    expect(embersRec.getSaveDepth()).toBe(0);
    const embersLights = embersRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(embersLights).toHaveLength(2);
    const eFloorAlpha = embersLights[0]?.alpha ?? 0;
    const eWallAlpha = embersLights[1]?.alpha ?? 0;
    expect(eFloorAlpha).toBeCloseTo(0.115, 3);
    expect(eWallAlpha / eFloorAlpha).toBeCloseTo(0.34, 2);
    expect(eFloorAlpha).toBeLessThan(kFloorAlpha);
    expect(embersLights[0]?.radius ?? 0).toBeLessThan(kindledLights[0]?.radius ?? 0);

    // Off-screen visible walkable kindled hearth at x=5 (radius 5 -> 3.6 tiles > 2 tiles into viewport)
    // casts Pass 3 lighter pool WITHOUT drawing wasted Pass 2c beacon
    const offScreenRec = createRecordingCtx();
    drawDungeonViewport(
      offScreenRec.ctx,
      buildWide1F([{ x: 5, y: 10, state: 'kindled' }], wallOverrides),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(offScreenRec.getSaveDepth()).toBe(0);
    const offScreenLights = offScreenRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(offScreenLights).toHaveLength(2);
    expect(
      offScreenRec.ops.some((o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8),
      'off-screen kindled hearth must skip Pass 2c plinth draw',
    ).toBe(false);

    // Clamping: kindledRadius in [1, 8] (default 5) and emberRadius in [1, 4] (default 2)
    const getFirstLightRadius = (item: CourtyardHearthRenderItem): number => {
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, buildWide1F([item]), VIEWPORT.width, VIEWPORT.height, 0, vpOpts);
      const op = rec.ops.find(
        (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
      );
      return op?.radius ?? 0;
    };

    const kDef = getFirstLightRadius({ x: 20, y: 10, state: 'kindled', turnsRemaining: 3 });
    const kFive = getFirstLightRadius({ x: 20, y: 10, state: 'kindled', turnsRemaining: 3, kindledRadius: 5 });
    const kMin = getFirstLightRadius({ x: 20, y: 10, state: 'kindled', turnsRemaining: 3, kindledRadius: 0.1 });
    const kOne = getFirstLightRadius({ x: 20, y: 10, state: 'kindled', turnsRemaining: 3, kindledRadius: 1 });
    const kMax = getFirstLightRadius({ x: 20, y: 10, state: 'kindled', turnsRemaining: 3, kindledRadius: 99 });
    const kEight = getFirstLightRadius({ x: 20, y: 10, state: 'kindled', turnsRemaining: 3, kindledRadius: 8 });
    expect(kDef).toBeCloseTo(kFive, 5);
    expect(kMin).toBeCloseTo(kOne, 5);
    expect(kMax).toBeCloseTo(kEight, 5);
    expect(kOne).toBeLessThan(kFive);
    expect(kFive).toBeLessThan(kEight);

    const eDef = getFirstLightRadius({ x: 20, y: 10, state: 'embers' });
    const eTwo = getFirstLightRadius({ x: 20, y: 10, state: 'embers', emberRadius: 2 });
    const eMin = getFirstLightRadius({ x: 20, y: 10, state: 'embers', emberRadius: -3 });
    const eOne = getFirstLightRadius({ x: 20, y: 10, state: 'embers', emberRadius: 1 });
    const eMax = getFirstLightRadius({ x: 20, y: 10, state: 'embers', emberRadius: 20 });
    const eFour = getFirstLightRadius({ x: 20, y: 10, state: 'embers', emberRadius: 4 });
    expect(eDef).toBeCloseTo(eTwo, 5);
    expect(eMin).toBeCloseTo(eOne, 5);
    expect(eMax).toBeCloseTo(eFour, 5);
    expect(eOne).toBeLessThan(eTwo);
    expect(eTwo).toBeLessThan(eFour);

    // Expired/non-finite kindled turnsRemaining normalizes to 'embers' in BOTH Pass 2c & Pass 3!
    for (const badTurns of [0, -2, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25] as const) {
      const expRec = createRecordingCtx();
      drawDungeonViewport(
        expRec.ctx,
        buildWide1F([{ x: 20, y: 10, state: 'kindled', turnsRemaining: badTurns, kindledRadius: 7, emberRadius: 2 }]),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        vpOpts,
      );
      const lightOp = expRec.ops.find(
        (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
      );
      expect(lightOp, `turnsRemaining=${String(badTurns)} normalizes to embers light pool`).toBeDefined();
      expect(lightOp?.radius ?? 0).toBeCloseTo(eTwo, 5);
      expect(lightOp?.alpha ?? 0).toBeCloseTo(0.115, 3);
      expect(
        hasKindledHearthFlameOps(expRec, p1.lanternCoreBright),
        `turnsRemaining=${String(badTurns)} must emit 0 kindled hearth flame/rim ops in Pass 2c`,
      ).toBe(false);
    }

    // Zero Pass 3 light cases: dim, explored, hidden, wall
    const zeroLightCases: readonly {
      readonly label: string;
      readonly item: CourtyardHearthRenderItem;
      readonly patch?: Partial<DungeonRenderCell>;
    }[] = [
      { label: 'dim visible', item: { x: 20, y: 10, state: 'dim' } },
      { label: 'kindled explored', item: { x: 20, y: 10, state: 'kindled', turnsRemaining: 5 }, patch: { fog: 'explored' } },
      { label: 'embers explored', item: { x: 20, y: 10, state: 'embers' }, patch: { fog: 'explored' } },
      { label: 'kindled hidden', item: { x: 20, y: 10, state: 'kindled', turnsRemaining: 5 }, patch: { fog: 'hidden' } },
      { label: 'embers hidden', item: { x: 20, y: 10, state: 'embers' }, patch: { fog: 'hidden' } },
      { label: 'kindled wall', item: { x: 20, y: 10, state: 'kindled', turnsRemaining: 5 }, patch: { walkable: false } },
      { label: 'embers wall', item: { x: 20, y: 10, state: 'embers' }, patch: { walkable: false } },
    ];
    for (const tc of zeroLightCases) {
      const ov = tc.patch !== undefined ? new Map([['20,10', tc.patch]]) : undefined;
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, buildWide1F([tc.item], ov), VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);
      expect(
        rec.ops.some((o) => o.compositeOp === 'lighter'),
        `${tc.label} must emit 0 Pass 3 lighter pools`,
      ).toBe(false);
    }

    // Combined Pass 3: floor lantern + kindled hearth + embers hearth emit 3 * 2 = 6 lighter ops
    const combinedOverrides = new Map<string, Partial<DungeonRenderCell>>([
      ['19,10', { walkable: false, fog: 'visible' }],
      ['18,10', { walkable: true, fog: 'visible', hasLantern: true }],
    ]);
    const combinedRec = createRecordingCtx();
    drawDungeonViewport(
      combinedRec.ctx,
      buildWide1F(
        [
          { x: 20, y: 10, state: 'kindled', turnsRemaining: 6 },
          { x: 22, y: 10, state: 'embers' },
        ],
        combinedOverrides,
      ),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(combinedRec.getSaveDepth()).toBe(0);
    const combinedLightOps = combinedRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(combinedLightOps).toHaveLength(6);
  });

  it('3. incurs 0 static offscreen cache rebakes, 0 Map.prototype.set on valid-grid steady frames, and 0 WITH_ALPHA_CACHE churn across dim -> kindled -> embers transitions', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const sigStart = tilesSrc.indexOf('function computeDungeonStaticSignature(');
    const sigEnd = tilesSrc.indexOf('\ninterface StaticDungeonCache', sigStart);
    expect(sigStart).toBeGreaterThan(-1);
    expect(sigEnd).toBeGreaterThan(sigStart);
    expect(tilesSrc.slice(sigStart, sigEnd)).not.toContain('courtyardHearth');

    const packStart = tilesSrc.indexOf('function packCellState(');
    const packEnd = tilesSrc.indexOf('\ninterface DungeonStaticSignature', packStart);
    expect(packStart).toBeGreaterThan(-1);
    expect(packEnd).toBeGreaterThan(packStart);
    expect(tilesSrc.slice(packStart, packEnd)).not.toContain('courtyardHearth');

    activeDom = installSpyDom();
    const baseView = build1FDungeonView({
      floor: 1,
      courtyardHearths: [{ x: 6, y: 4, state: 'dim' }],
    });

    // Frame 1: builds static offscreen dungeon cache once
    const main = createRecordingCtx();
    drawDungeonViewport(main.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    const staticCanvas = activeDom.findStaticCanvas();
    expect(staticCanvas).toBeDefined();
    expect(staticCanvas?.handle.counts.fillRect).toBeGreaterThan(0);

    const frames: readonly { readonly t: number; readonly hearths: readonly CourtyardHearthRenderItem[] }[] = [
      { t: 0.12, hearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 8, kindledRadius: 5, emberRadius: 2 }] },
      { t: 0.49, hearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5, kindledRadius: 5, emberRadius: 2 }] },
      { t: 1.27, hearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 1, kindledRadius: 5, emberRadius: 2 }] },
      { t: 2.05, hearths: [{ x: 6, y: 4, state: 'embers', turnsRemaining: 0, emberRadius: 2 }] },
      { t: 2.81, hearths: [{ x: 6, y: 4, state: 'embers', turnsRemaining: 0, emberRadius: 2 }] },
      { t: 3.45, hearths: [{ x: 6, y: 4, state: 'dim' }] },
    ];

    const p1 = FLOOR_THEMES[1].palette;
    let refKindledRgba: string[] | null = null;
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const frame of frames) {
        staticCanvas?.handle.reset();
        main.reset();
        mapSetSpy.mockClear();
        drawDungeonViewport(
          main.ctx,
          {
            ...baseView,
            cells: baseView.cells.map((c) => ({ ...c })),
            courtyardHearths: frame.hearths,
          },
          VIEWPORT.width,
          VIEWPORT.height,
          frame.t,
          { skipPlayerToken: true },
        );

        expect(main.getSaveDepth()).toBe(0);
        expect(mapSetSpy, `t=${frame.t}: 0 Map.prototype.set on valid-grid steady frame`).not.toHaveBeenCalled();
        expect(staticCanvas?.handle.counts.stroke, `t=${frame.t}: 0 static strokes`).toBe(0);
        expect(staticCanvas?.handle.counts.fill, `t=${frame.t}: 0 static fills`).toBe(0);
        expect(staticCanvas?.handle.counts.fillRect, `t=${frame.t}: 0 static fillRects`).toBe(0);
        expect(staticCanvas?.handle.counts.clearRect, `t=${frame.t}: 0 static clearRects`).toBe(0);

        const st = frame.hearths[0]?.state;
        if (st === 'kindled') {
          expect(hasKindledHearthFlameOps(main, p1.lanternCoreBright)).toBe(true);
          expect(main.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);
          const rgbaSet = extractUniqueRgba(main.styles);
          if (refKindledRgba === null) {
            refKindledRgba = rgbaSet;
          } else {
            expect(rgbaSet, `t=${frame.t}: 0 WITH_ALPHA_CACHE churn`).toEqual(refKindledRgba);
          }
        } else if (st === 'embers') {
          expect(main.styles).toContain(p1.lanternCoreMuted);
          expect(hasKindledHearthFlameOps(main, p1.lanternCoreBright)).toBe(false);
          expect(main.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);
        } else if (st === 'dim') {
          expect(hasKindledHearthFlameOps(main, p1.lanternCoreBright)).toBe(false);
          expect(main.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
        }
      }
    } finally {
      mapSetSpy.mockRestore();
    }
  });

  it('4. enforces R35-R38 hardening: single-read TOCTOU, last-wins dedup & tombstones, hostile Proxies, minimal Canvas2D, hostile alpha, throw recovery, and bit-identical empty parity', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;

    // 4a. Single-read dungeon.courtyardHearths + single-read item getters
    let listReads = 0;
    const propCounts = { x: 0, y: 0, state: 0, turnsRemaining: 0, kindledRadius: 0, emberRadius: 0 };
    const singleReadItem: CourtyardHearthRenderItem = {
      get x() {
        propCounts.x += 1;
        return propCounts.x === 1 ? 6 : 99;
      },
      get y() {
        propCounts.y += 1;
        return propCounts.y === 1 ? 4 : 99;
      },
      get state(): CourtyardHearthRenderState {
        propCounts.state += 1;
        return propCounts.state === 1 ? 'kindled' : 'dim';
      },
      get turnsRemaining() {
        propCounts.turnsRemaining += 1;
        return propCounts.turnsRemaining === 1 ? 5 : 0;
      },
      get kindledRadius() {
        propCounts.kindledRadius += 1;
        return propCounts.kindledRadius === 1 ? 5 : 1;
      },
      get emberRadius() {
        propCounts.emberRadius += 1;
        return propCounts.emberRadius === 1 ? 2 : 1;
      },
    };
    const base = build1FDungeonView({ floor: 1 });
    const toctouView: DungeonRenderView = {
      ...base,
      get courtyardHearths(): readonly CourtyardHearthRenderItem[] | undefined {
        listReads += 1;
        return listReads === 1 ? [singleReadItem] : undefined;
      },
    };
    const toctouRec = createRecordingCtx();
    drawDungeonViewport(toctouRec.ctx, toctouView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(toctouRec.getSaveDepth()).toBe(0);
    expect(listReads, 'dungeon.courtyardHearths read strictly once').toBe(1);
    expect(propCounts.x).toBe(1);
    expect(propCounts.y).toBe(1);
    expect(propCounts.state).toBe(1);
    expect(propCounts.turnsRemaining).toBeLessThanOrEqual(1);
    expect(propCounts.kindledRadius).toBeLessThanOrEqual(1);
    expect(propCounts.emberRadius).toBeLessThanOrEqual(1);
    expect(toctouRec.styles).toContain(p1.lanternCoreBright);
    expect(toctouRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);

    // 4b. Last-wins coordinate dedup & tombstones (removes earlier entry from BOTH Pass 2c and Pass 3!)
    const runHearths = (hearths: readonly CourtyardHearthRenderItem[]) => {
      releaseTileFloorCache();
      disposeTileCaches();
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        build1FDungeonView({ floor: 1, courtyardHearths: hearths }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth()).toBe(0);
      return rec;
    };

    const cleanBaseline = runHearths([]);
    const dimBaseline = runHearths([{ x: 6, y: 4, state: 'dim' }]);
    const embersBaseline = runHearths([{ x: 6, y: 4, state: 'embers' }]);
    const kindledBaseline = runHearths([{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }]);

    const kindledThenDim = runHearths([
      { x: 6, y: 4, state: 'kindled', turnsRemaining: 5 },
      { x: 6, y: 4, state: 'dim' },
    ]);
    expect(kindledThenDim.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
    expect(hasKindledHearthFlameOps(kindledThenDim, p1.lanternCoreBright)).toBe(false);
    expect(
      kindledThenDim.ops.filter((o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8),
    ).toHaveLength(1);
    expect(kindledThenDim.counts.fill).toBe(dimBaseline.counts.fill);

    const kindledThenEmbers = runHearths([
      { x: 6, y: 4, state: 'kindled', turnsRemaining: 5, kindledRadius: 6 },
      { x: 6, y: 4, state: 'embers', emberRadius: 2 },
    ]);
    expect(hasKindledHearthFlameOps(kindledThenEmbers, p1.lanternCoreBright)).toBe(false);
    expect(kindledThenEmbers.counts.fill).toBe(embersBaseline.counts.fill);
    expect(
      kindledThenEmbers.ops.filter((o) => o.compositeOp === 'lighter').length,
    ).toBe(embersBaseline.ops.filter((o) => o.compositeOp === 'lighter').length);

    const dimThenKindled = runHearths([
      { x: 6, y: 4, state: 'dim' },
      { x: 6, y: 4, state: 'kindled', turnsRemaining: 5 },
    ]);
    expect(hasKindledHearthFlameOps(dimThenKindled, p1.lanternCoreBright)).toBe(true);
    expect(dimThenKindled.counts.fill).toBe(kindledBaseline.counts.fill);

    // Hostile throwing state & invalid state tombstones erase earlier kindled entry completely
    const throwingStateItem: CourtyardHearthRenderItem = {
      x: 6,
      y: 4,
      get state(): CourtyardHearthRenderState {
        throw new Error('hostile hearth.state');
      },
    };
    const tombThrowing = runHearths([
      { x: 6, y: 4, state: 'kindled', turnsRemaining: 5 },
      throwingStateItem,
    ]);
    expect(tombThrowing.ops).toEqual(cleanBaseline.ops);

    const tombInvalid = runHearths([
      { x: 6, y: 4, state: 'kindled', turnsRemaining: 5 },
      { x: 6, y: 4, state: 'blazing' as unknown as CourtyardHearthRenderState },
    ]);
    expect(tombInvalid.ops).toEqual(cleanBaseline.ops);

    // 4c. Hostile Proxies (throwing list getter, throwing .length, oversized length > 0xffffffff, throwing sibling)
    let oversizedIdxReads = 0;
    const oversizedProxy = new Proxy([] as CourtyardHearthRenderItem[], {
      get(_target, prop) {
        if (prop === 'length') {
          return 0xffffffff + 1;
        }
        oversizedIdxReads += 1;
        return undefined;
      },
    });
    const oversizedRec = createRecordingCtx();
    expect(() =>
      drawDungeonViewport(
        oversizedRec.ctx,
        build1FDungeonView({ floor: 1, courtyardHearths: oversizedProxy }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(oversizedIdxReads, 'oversized Proxy (> 0xffffffff) must incur 0 indexed reads').toBe(0);
    expect(oversizedRec.getSaveDepth()).toBe(0);

    const throwingLengthProxy = new Proxy([] as CourtyardHearthRenderItem[], {
      get(_target, prop) {
        if (prop === 'length') {
          throw new Error('hostile length');
        }
        return undefined;
      },
    });
    const throwingListView: DungeonRenderView = {
      ...base,
      get courtyardHearths(): readonly CourtyardHearthRenderItem[] | undefined {
        throw new Error('hostile dungeon.courtyardHearths');
      },
    };
    for (const v of [
      throwingListView,
      build1FDungeonView({ floor: 1, courtyardHearths: throwingLengthProxy }),
    ]) {
      const r = createRecordingCtx();
      expect(() =>
        drawDungeonViewport(r.ctx, v, VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true }),
      ).not.toThrow();
      expect(r.getSaveDepth()).toBe(0);
    }

    // Valid sibling survives alongside null/undefined/NaN/fractional/OOB/throwing entries
    const throwingXItem = {
      get x(): number {
        throw new Error('hostile x');
      },
      y: 4,
      state: 'kindled',
    } as unknown as CourtyardHearthRenderItem;
    const hostileMix = [
      null,
      undefined,
      throwingXItem,
      { x: 2.5, y: 4, state: 'kindled' },
      { x: Number.NaN, y: 4, state: 'kindled' },
      { x: -1, y: 4, state: 'kindled' },
      { x: 13, y: 4, state: 'kindled' },
      { x: 6, y: 4, state: 'dim' },
    ] as unknown as readonly CourtyardHearthRenderItem[];
    const mixRec = createRecordingCtx();
    drawDungeonViewport(
      mixRec.ctx,
      build1FDungeonView({ floor: 1, courtyardHearths: hostileMix }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(mixRec.getSaveDepth()).toBe(0);
    expect(
      mixRec.ops.filter((o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8),
    ).toHaveLength(1);
    expect(mixRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // 4d. Minimal Canvas2D stub + non-empty inherited lineDash reset
    const minimalOmit = [
      'ellipse',
      'translate',
      'scale',
      'strokeRect',
      'rect',
      'clip',
      'setLineDash',
      'createRadialGradient',
      'createLinearGradient',
      'drawImage',
    ] as const;

    for (const state of ['dim', 'kindled', 'embers'] as const) {
      for (const fog of ['visible', 'explored'] as const) {
        const minRec = createRecordingCtx({ omitMethods: minimalOmit, nonSnapshottingSaveRestore: true });
        expect(() =>
          drawCourtyardHearthBeacon(minRec.ctx, 80, 80, 48, theme1, state, 0.4, 0, fog),
        ).not.toThrow();
        expect(minRec.getSaveDepth()).toBe(0);
        expect(minRec.getAlpha()).toBe(1);
        expect(minRec.forbiddenCalls).toEqual([]);
      }
    }

    const minVpRec = createRecordingCtx({ omitMethods: minimalOmit, nonSnapshottingSaveRestore: true });
    expect(() =>
      drawDungeonViewport(
        minVpRec.ctx,
        build1FDungeonView({
          floor: 1,
          courtyardHearths: [
            { x: 4, y: 4, state: 'dim' },
            { x: 6, y: 4, state: 'kindled', turnsRemaining: 5 },
            { x: 8, y: 4, state: 'embers' },
          ],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(minVpRec.getSaveDepth()).toBe(0);
    expect(minVpRec.getAlpha()).toBe(1);
    expect(minVpRec.ctx.globalCompositeOperation).toBe('source-over');
    expect(minVpRec.forbiddenCalls).toEqual([]);

    const dashedRec = createRecordingCtx({ initialLineDash: [6, 4] });
    drawCourtyardHearthBeacon(dashedRec.ctx, 100, 100, 48, theme1, 'dim', 0.3, 0, 'visible');
    for (const op of dashedRec.ops) {
      if (op.op === 'stroke') {
        expect(op.lineDash).toEqual([]);
      }
    }
    expect(dashedRec.getLineDash()).toEqual([6, 4]);
    expect(dashedRec.getSaveDepth()).toBe(0);

    // 4e. Direct helper fail-closed on malformed inputs & { save, restore }-only stub (0 saves!)
    let stubSaves = 0;
    const saveOnlyCtx = {
      save() {
        stubSaves += 1;
      },
      restore() {},
    } as unknown as CanvasRenderingContext2D;
    expect(() =>
      drawCourtyardHearthBeacon(saveOnlyCtx, 50, 50, 48, theme1, 'kindled', 0, 0),
    ).not.toThrow();
    expect(stubSaves).toBe(0);

    const guardRec = createRecordingCtx();
    expect(() =>
      drawCourtyardHearthBeacon(null as unknown as CanvasRenderingContext2D, 50, 50, 48, theme1, 'kindled', 0, 0),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthBeacon(guardRec.ctx, Number.NaN, 50, 48, theme1, 'kindled', 0, 0),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthBeacon(guardRec.ctx, 50, 50, 0, theme1, 'kindled', 0, 0),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthBeacon(
        guardRec.ctx,
        50,
        50,
        48,
        theme1,
        'invalid' as unknown as CourtyardHearthRenderState,
        0,
        0,
      ),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthBeacon(guardRec.ctx, 50, 50, 48, theme1, 'kindled', Number.POSITIVE_INFINITY, 0),
    ).not.toThrow();
    expect(() =>
      drawCourtyardHearthBeacon(guardRec.ctx, 50, 50, 48, {} as unknown as FloorThemeSpec, 'kindled', 0, 0),
    ).not.toThrow();
    const throwingPaletteTheme = {
      ...theme1,
      get palette() {
        throw new Error('hostile palette');
      },
    } as unknown as FloorThemeSpec;
    expect(() =>
      drawCourtyardHearthBeacon(guardRec.ctx, 50, 50, 48, throwingPaletteTheme, 'kindled', 0, 0),
    ).not.toThrow();
    expect(guardRec.ops).toHaveLength(0);
    expect(guardRec.getSaveDepth()).toBe(0);

    // 4f. Hostile globalAlpha modes (readonly-getter, throwing-getter-and-setter, throwing-setter-only)
    for (const mode of ['readonly-getter', 'throwing-getter-and-setter', 'throwing-setter-only'] as const) {
      for (const state of ['dim', 'kindled', 'embers'] as const) {
        for (const fog of ['visible', 'explored'] as const) {
          const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true });
          const rawCtx = rec.ctx as unknown as Record<string, unknown>;
          if (mode === 'readonly-getter') {
            Object.defineProperty(rawCtx, ALPHA_PROP, {
              configurable: true,
              enumerable: true,
              get: () => 0.85,
            });
          } else if (mode === 'throwing-getter-and-setter') {
            Object.defineProperty(rawCtx, ALPHA_PROP, {
              configurable: true,
              enumerable: true,
              get: () => {
                throw new Error('hostile alpha get');
              },
              set: () => {
                throw new Error('hostile alpha set');
              },
            });
          } else {
            Object.defineProperty(rawCtx, ALPHA_PROP, {
              configurable: true,
              enumerable: true,
              get: () => 0.9,
              set: () => {
                throw new Error('hostile alpha set');
              },
            });
          }
          expect(() =>
            drawCourtyardHearthBeacon(rec.ctx, 100, 100, 48, theme1, state, 0.35, 1, fog),
          ).not.toThrow();
          expect(rec.counts.save).toBe(rec.counts.restore);
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.counts.fill + rec.counts.stroke).toBeGreaterThan(0);
        }
      }
    }

    // Mid-draw throw combined with throwing alpha setter in finally MUST still invoke ctx.restore()
    const midThrowRec = createRecordingCtx({
      throwOnStrokeAfter: 0,
      nonSnapshottingSaveRestore: true,
    });
    Object.defineProperty(midThrowRec.ctx as unknown as Record<string, unknown>, ALPHA_PROP, {
      configurable: true,
      enumerable: true,
      get: () => 1,
      set: () => {
        throw new Error('simulated finally alpha set failure');
      },
    });
    expect(() =>
      drawCourtyardHearthBeacon(midThrowRec.ctx, 100, 100, 48, theme1, 'dim', 0.2, 0, 'visible'),
    ).toThrow('simulated stroke failure');
    expect(midThrowRec.counts.save).toBe(midThrowRec.counts.restore);
    expect(midThrowRec.getSaveDepth()).toBe(0);

    // 4g. Mid-draw throw recovery in Pass 2c & Pass 3 clears scratch arrays in finally
    const clean1F = build1FDungeonView({ floor: 1 });
    const cleanRef = createRecordingCtx();
    drawDungeonViewport(cleanRef.ctx, clean1F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    const throwInLightRec = createRecordingCtx({
      omitMethods: ['drawImage'],
      throwOnArcWhenLighter: true,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        throwInLightRec.ctx,
        build1FDungeonView({
          floor: 1,
          courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).toThrow('simulated lighter arc failure');
    expect(throwInLightRec.getSaveDepth()).toBe(0);
    expect(throwInLightRec.ctx.globalCompositeOperation).toBe('source-over');
    expect(throwInLightRec.getAlpha()).toBe(1);

    const postLightThrowRec = createRecordingCtx();
    drawDungeonViewport(postLightThrowRec.ctx, clean1F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(postLightThrowRec.ops).toEqual(cleanRef.ops);

    const throwInPass2cRec = createRecordingCtx({
      throwOnStrokeAfter: cleanRef.counts.stroke,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        throwInPass2cRec.ctx,
        build1FDungeonView({
          floor: 1,
          courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).toThrow('simulated stroke failure');
    expect(throwInPass2cRec.getSaveDepth()).toBe(0);
    expect(throwInPass2cRec.ctx.globalCompositeOperation).toBe('source-over');
    expect(throwInPass2cRec.getAlpha()).toBe(1);

    const postPass2cThrowRec = createRecordingCtx();
    drawDungeonViewport(postPass2cThrowRec.ctx, clean1F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(postPass2cThrowRec.ops).toEqual(cleanRef.ops);

    // 4h. Bit-identical parity when courtyardHearths is undefined vs [] across Floors 1 & 2
    for (const floor of [1, 2] as const) {
      disposeTileCaches();
      const recUndef = createRecordingCtx();
      drawDungeonViewport(recUndef.ctx, build1FDungeonView({ floor }), VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });

      disposeTileCaches();
      const recEmpty = createRecordingCtx();
      drawDungeonViewport(
        recEmpty.ctx,
        build1FDungeonView({ floor, courtyardHearths: [] }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.35,
        { skipPlayerToken: true },
      );

      expect(recEmpty.ops, `floor=${floor}: courtyardHearths=[] bit-identical to undefined`).toEqual(
        recUndef.ops,
      );
      expect(recEmpty.counts).toEqual(recUndef.counts);
    }

    // 4i. R2 [P1-1] Strict Floor 1 isolation: non-empty dim/kindled/embers hearths on Floors 2..5
    //     are bit-identical to courtyardHearths: undefined AND read dungeon.courtyardHearths 0 times!
    const allThreeStates: readonly CourtyardHearthRenderItem[] = [
      { x: 5, y: 4, state: 'dim' },
      { x: 6, y: 4, state: 'kindled', turnsRemaining: 6, kindledRadius: 5, emberRadius: 2 },
      { x: 7, y: 4, state: 'embers', emberRadius: 2 },
    ];
    for (const nonF1 of [2, 3, 4, 5] as const) {
      disposeTileCaches();
      const baseRec = createRecordingCtx();
      drawDungeonViewport(
        baseRec.ctx,
        build1FDungeonView({ floor: nonF1 }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );

      disposeTileCaches();
      let hearthPropReads = 0;
      const baseNonF1 = build1FDungeonView({ floor: nonF1 });
      const trackedNonF1 = Object.defineProperty(
        { ...baseNonF1 },
        'courtyardHearths',
        {
          enumerable: true,
          configurable: true,
          get(): readonly CourtyardHearthRenderItem[] {
            hearthPropReads += 1;
            return allThreeStates;
          },
        },
      ) as DungeonRenderView;
      const withHearthsRec = createRecordingCtx();
      drawDungeonViewport(
        withHearthsRec.ctx,
        trackedNonF1,
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      expect(hearthPropReads, `floor=${nonF1}: courtyardHearths getter never read`).toBe(0);
      expect(withHearthsRec.ops, `floor=${nonF1}: 0 plinths & 0 Pass 3 lights`).toEqual(baseRec.ops);
      expect(withHearthsRec.counts).toEqual(baseRec.counts);
    }

    // 4j. [WORLD-AUD-44.2] Unused optional getter throws do NOT wipe valid hearths, while throwing
    //     active getters (turnsRemaining on 'kindled') fail closed and tombstone the hostile hearth!
    const makeThrowingPropHearth = (
      base: CourtyardHearthRenderItem,
      throwingProps: readonly string[],
    ): CourtyardHearthRenderItem => {
      const obj: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
      for (const prop of throwingProps) {
        Object.defineProperty(obj, prop, {
          enumerable: true,
          configurable: true,
          get(): never {
            throw new Error(`hostile optional hearth.${prop}`);
          },
        });
      }
      return obj as unknown as CourtyardHearthRenderItem;
    };

    const refDimRec = createRecordingCtx();
    drawDungeonViewport(
      refDimRec.ctx,
      build1FDungeonView({ floor: 1, courtyardHearths: [{ x: 6, y: 4, state: 'dim' }] }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const dimThrowingOptRec = createRecordingCtx();
    drawDungeonViewport(
      dimThrowingOptRec.ctx,
      build1FDungeonView({
        floor: 1,
        courtyardHearths: [
          makeThrowingPropHearth({ x: 6, y: 4, state: 'dim' }, [
            'turnsRemaining',
            'kindledRadius',
            'emberRadius',
          ]),
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(dimThrowingOptRec.ops, 'dim ignores throwing turnsRemaining/kindledRadius/emberRadius').toEqual(
      refDimRec.ops,
    );

    const refKindledRec = createRecordingCtx();
    drawDungeonViewport(
      refKindledRec.ctx,
      build1FDungeonView({
        floor: 1,
        courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 6, kindledRadius: 5 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const kindledThrowingEmberRec = createRecordingCtx();
    drawDungeonViewport(
      kindledThrowingEmberRec.ctx,
      build1FDungeonView({
        floor: 1,
        courtyardHearths: [
          makeThrowingPropHearth(
            { x: 6, y: 4, state: 'kindled', turnsRemaining: 6, kindledRadius: 5 },
            ['emberRadius'],
          ),
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(kindledThrowingEmberRec.ops, 'active kindled ignores throwing emberRadius').toEqual(
      refKindledRec.ops,
    );

    const refEmbersRec = createRecordingCtx();
    drawDungeonViewport(
      refEmbersRec.ctx,
      build1FDungeonView({
        floor: 1,
        courtyardHearths: [{ x: 6, y: 4, state: 'embers', emberRadius: 2 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const embersThrowingUnusedRec = createRecordingCtx();
    drawDungeonViewport(
      embersThrowingUnusedRec.ctx,
      build1FDungeonView({
        floor: 1,
        courtyardHearths: [
          makeThrowingPropHearth({ x: 6, y: 4, state: 'embers', emberRadius: 2 }, [
            'turnsRemaining',
            'kindledRadius',
          ]),
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(embersThrowingUnusedRec.ops, 'embers ignores throwing turnsRemaining/kindledRadius').toEqual(
      refEmbersRec.ops,
    );

    const refClean03Rec = createRecordingCtx();
    drawDungeonViewport(
      refClean03Rec.ctx,
      build1FDungeonView({ floor: 1, courtyardHearths: [] }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const kindledThrowingTurnsRec = createRecordingCtx();
    drawDungeonViewport(
      kindledThrowingTurnsRec.ctx,
      build1FDungeonView({
        floor: 1,
        courtyardHearths: [
          makeThrowingPropHearth({ x: 6, y: 4, state: 'kindled', emberRadius: 2 }, ['turnsRemaining']),
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(
      kindledThrowingTurnsRec.ops,
      'throwing turnsRemaining on kindled fails closed and tombstones the hostile hearth',
    ).toEqual(refClean03Rec.ops);

    // 4k. R2 [P1-3] Throwing sibling cell.x/cell.y inside drawCourtyardHearthFogPass clip loop
    //     survives cleanly with saveDepth === 0 and still renders valid hearths!
    const viewForThrowingClip = build1FDungeonView({
      floor: 1,
      courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
    });
    const patchedCells = viewForThrowingClip.cells.map((c) => {
      if (c.x === 5 && c.y === 4) {
        let xReads = 0;
        const hostileCell: Record<string, unknown> = { ...c };
        Object.defineProperty(hostileCell, 'x', {
          enumerable: true,
          configurable: true,
          get(): number {
            xReads += 1;
            if (xReads >= 3) {
              throw new Error('hostile clip cell.x re-read');
            }
            return 5;
          },
        });
        return hostileCell as unknown as DungeonRenderCell;
      }
      return c;
    });
    const throwingClipRec = createRecordingCtx();
    expect(() =>
      drawDungeonViewport(
        throwingClipRec.ctx,
        { ...viewForThrowingClip, cells: patchedCells },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(throwingClipRec.getSaveDepth()).toBe(0);
    expect(throwingClipRec.ops.length).toBeGreaterThan(cleanRef.ops.length);

    // 4l. R2 [P2-2] Extreme timeSec, -0 coord dedup, and non-array/primitive courtyardHearths
    const extremeTimes: readonly number[] = [
      1e308,
      -1e308,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      -0,
    ];
    for (const badT of extremeTimes) {
      const beaconRec = createRecordingCtx();
      expect(() =>
        drawCourtyardHearthBeacon(beaconRec.ctx, 48, 48, 48, FLOOR_THEMES[1], 'kindled', badT, 0, 'visible'),
      ).not.toThrow();
      expect(beaconRec.getSaveDepth()).toBe(0);

      const vpRec = createRecordingCtx();
      expect(() =>
        drawDungeonViewport(
          vpRec.ctx,
          build1FDungeonView({
            floor: 1,
            courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
          }),
          VIEWPORT.width,
          VIEWPORT.height,
          badT,
          { skipPlayerToken: true },
        ),
      ).not.toThrow();
      expect(vpRec.getSaveDepth()).toBe(0);
    }

    // -0 coordinate dedup: later { x: -0, y: 4, state: 'dim' } cleanly overwrites { x: 0, y: 4, state: 'kindled' }
    const makeZeroColView = (hearths: readonly CourtyardHearthRenderItem[]): DungeonRenderView => {
      const base = build1FDungeonView({ floor: 1, courtyardHearths: hearths });
      const cellsZero = base.cells.map((c) =>
        c.x === 0 && c.y === 4 ? { ...c, walkable: true, tile: 'floor' as const, fog: 'visible' as const } : c,
      );
      return { ...base, cells: cellsZero };
    };
    const negZeroDedupRec = createRecordingCtx();
    drawDungeonViewport(
      negZeroDedupRec.ctx,
      makeZeroColView([
        { x: 0, y: 4, state: 'kindled', turnsRemaining: 6 },
        { x: -0, y: 4, state: 'dim' },
      ]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    const refZeroDimRec = createRecordingCtx();
    drawDungeonViewport(
      refZeroDimRec.ctx,
      makeZeroColView([
        { x: -999, y: -999, state: 'dim' },
        { x: 0, y: 4, state: 'dim' },
      ]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(negZeroDedupRec.ops, '-0 coord dedup overwrites +0 kindled with dim').toEqual(refZeroDimRec.ops);

    // Non-array / primitive courtyardHearths (null, 42, 'bad', {}) fail closed identically to undefined
    for (const malformed of [null, 42, 'bad', {}] as const) {
      disposeTileCaches();
      const malRec = createRecordingCtx();
      drawDungeonViewport(
        malRec.ctx,
        build1FDungeonView({
          floor: 1,
          courtyardHearths: malformed as unknown as readonly CourtyardHearthRenderItem[],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(malRec.ops, `malformed courtyardHearths=${String(malformed)} matches cleanRef`).toEqual(
        cleanRef.ops,
      );
    }
  });

  it('5. enforces static source-guard hygiene & releaseTileFloorCache cleanup in tiles.ts and this test suite', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8').replace(/\r\n/g, '\n');
    const testSrc = fs
      .readFileSync(path.resolve('tests/world-1f-courtyard-hearths-render.test.ts'), 'utf8')
      .replace(/\r\n/g, '\n');

    const dotAlphaRe = new RegExp(`\\.${ALPHA_PROP}\\b`);
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const suppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleToken = 'con' + 'sole.';

    // releaseTileFloorCache clears all 3 courtyard hearth scratch arrays
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\n}\n', releaseStart + 1);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd + 2);
    expect(releaseBody).toContain('SCRATCH_RENDER_COURTYARD_HEARTHS.length = 0;');
    expect(releaseBody).toContain('SCRATCH_ACTIVE_HEARTH_LIGHTS.length = 0;');
    expect(releaseBody).toContain('SCRATCH_COURTYARD_HEARTH_POOL.length = 0;');

    // Zero redlines in all newly introduced courtyard hearth functions
    for (const fnSig of [
      'function removeCourtyardHearthByCoord(',
      'function findCourtyardHearthByCoord(',
      'function collectRenderCourtyardHearths(',
      'function traceCourtyardHearthOctagon(',
      'function drawCourtyardHearthBronzeLugs(',
      'export function drawCourtyardHearthBeacon(',
      'function drawCourtyardHearthFogPass(',
    ] as const) {
      const start = tilesSrc.indexOf(fnSig);
      expect(start, `tiles.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const end = tilesSrc.indexOf('\n}\n', start + 1);
      expect(end, `closing brace for ${fnSig}`).toBeGreaterThan(start);
      const body = tilesSrc.slice(start, end + 2);
      expect(body, `${fnSig}: zero shadow blur`).not.toContain(SHADOW_PROP);
      expect(body, `${fnSig}: zero raw alpha property`).not.toMatch(dotAlphaRe);
      expect(body, `${fnSig}: zero suppressions`).not.toMatch(suppressRe);
      const codeOnly = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(codeOnly, `${fnSig}: zero withAlpha(`).not.toContain('withAlpha(');
      expect(codeOnly, `${fnSig}: zero rgba(`).not.toContain('rgba(');
      expect(codeOnly, `${fnSig}: zero explicit any`).not.toMatch(anyTypeRe);
      expect(codeOnly, `${fnSig}: zero postfix !`).not.toMatch(postfixBangRe);
      expect(codeOnly, `${fnSig}: zero logging calls`).not.toContain(consoleToken);
      expect(codeOnly, `${fnSig}: zero Map/Set/Uint8Array allocs`).not.toMatch(
        /\bnew\s+(Map|Set|Uint8Array)\b/,
      );
    }

    // Self-hygiene on this test file
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toMatch(dotAlphaRe);
    expect(testSrc).not.toMatch(suppressRe);
    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testCode).not.toContain(consoleToken);
  });
});
