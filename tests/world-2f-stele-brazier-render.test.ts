import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonViewport,
  drawSteleBrazierBeacon,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
  type SteleBrazierRenderState,
} from '../src/render/tiles';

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
  readonly clipRects?: readonly ClipRect[];
  readonly radius?: number;
}

interface RecordingCtxOptions {
  readonly omitMethods?: readonly string[];
  readonly throwOnStrokeAfter?: number;
  readonly throwOnArcWhenLighter?: boolean;
  readonly nonSnapshottingSaveRestore?: boolean;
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
  globalAlpha: number;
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
  let globalAlpha = 1;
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
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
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
        globalAlpha,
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
        globalAlpha = snap.globalAlpha;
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
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        clipRects: [...activeClipRects],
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
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        lineWidth,
        clipRects: [...activeClipRects],
      });
    },
    fillRect: (x: number, y: number, w: number, h: number): void => {
      counts.fillRect += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      ops.push({
        op: 'fillRect',
        style: label,
        alpha: globalAlpha,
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
  };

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
    raw.setLineDash = (): void => {};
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
        alpha: globalAlpha,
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

function build2FDungeonView(opts: {
  readonly floor?: FloorNumber;
  readonly width?: number;
  readonly height?: number;
  readonly cellOverrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>;
  readonly defaultFog?: FogState;
  readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
  readonly steleBraziers?: readonly SteleBrazierRenderItem[];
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
    floor: opts.floor ?? 2,
    width,
    height,
    playerX: Number.NaN,
    playerY: Number.NaN,
    cells,
    ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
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

describe('Commit 130 — 2F「残碑回廊」Stele Mist-Brazier (残碑引雾灯) Procedural Renderer', () => {
  it('1. renders 3 distinct silhouette/palette states (unlit, lit, spent) in visible & explored fog within <= 0.42*tileSize and blocks hidden/wall leaks', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;
    const states: readonly SteleBrazierRenderState[] = ['unlit', 'lit', 'spent'];
    const fogs: readonly FogState[] = ['visible', 'explored'];

    // Bounds & minimal primitive hygiene across compact-to-large tile sizes (incl. compact 10px)
    for (const tileSize of [10, 16, 24, 48, 64] as const) {
      const cx = 120;
      const cy = 120;
      for (const state of states) {
        for (const fog of fogs) {
          const rec = createRecordingCtx();
          drawSteleBrazierBeacon(rec.ctx, cx, cy, tileSize, theme2, state, 0.35, 1, fog);
          expect(rec.getSaveDepth(), `${state}/${fog} ts=${tileSize}: saveDepth === 0`).toBe(0);
          expect(rec.getMinSaveDepth()).toBeGreaterThanOrEqual(0);
          expect(rec.ctx.globalAlpha).toBe(1);
          expect(rec.forbiddenCalls, `${state}/${fog} ts=${tileSize}: no ellipse/strokeRect`).toEqual([]);
          expect(rec.counts.fill + rec.counts.stroke).toBeGreaterThan(0);

          const maxR = measureMaxRadiusFromCenter(rec, cx, cy);
          expect(
            maxR,
            `${state}/${fog} ts=${tileSize}: radius ${maxR.toFixed(2)} must be <= 0.42*ts (${(0.42 * tileSize).toFixed(2)})`,
          ).toBeLessThanOrEqual(0.42 * tileSize + 1e-6);

          // Direct helper must never churn WITH_ALPHA_CACHE via rgba() strings
          expect(extractUniqueRgba(rec.styles)).toEqual([]);
        }
      }
    }

    // Distinct geometry & palette signatures at standard 48px tileSize
    const unlitVis = createRecordingCtx();
    drawSteleBrazierBeacon(unlitVis.ctx, 100, 100, 48, theme2, 'unlit', 0.2, 0, 'visible');
    const litVisT0 = createRecordingCtx();
    drawSteleBrazierBeacon(litVisT0.ctx, 100, 100, 48, theme2, 'lit', 0.0, 0, 'visible');
    const litVisT1 = createRecordingCtx();
    drawSteleBrazierBeacon(litVisT1.ctx, 100, 100, 48, theme2, 'lit', 0.46, 0, 'visible');
    const spentVis = createRecordingCtx();
    drawSteleBrazierBeacon(spentVis.ctx, 100, 100, 48, theme2, 'spent', 0.2, 0, 'visible');

    // 'unlit': carved stele pedestal (wallCap + high-contrast wallRimColor + wallTrimStrong + wallShadowInk) + dormant frost-jade glint (accentBright), zero flame tokens
    expect(unlitVis.styles).toContain(p2.wallCap);
    expect(unlitVis.styles).toContain(p2.wallRimColor);
    expect(unlitVis.styles).toContain(p2.wallTrimStrong);
    expect(unlitVis.styles).toContain(p2.wallShadowInk);
    expect(unlitVis.styles).toContain(p2.accentBright);
    expect(unlitVis.styles).not.toContain(p2.lanternCorePrimary);
    expect(unlitVis.styles).not.toContain(p2.lanternCoreBright);

    // 'lit' (visible): stele prongs + active warm-amber flame core (lanternCorePrimary + lanternCoreBright), zero jade glint, flickers via globalAlpha
    expect(litVisT0.styles).toContain(p2.wallCap);
    expect(litVisT0.styles).toContain(p2.wallTrimStrong);
    expect(litVisT0.styles).toContain(p2.lanternCorePrimary);
    expect(litVisT0.styles).toContain(p2.lanternCoreBright);
    expect(litVisT0.styles).not.toContain(p2.accentBright);
    const litAlphasT0 = litVisT0.ops
      .filter((o) => o.op === 'fill' && o.style === p2.lanternCorePrimary)
      .map((o) => o.alpha ?? 1);
    const litAlphasT1 = litVisT1.ops
      .filter((o) => o.op === 'fill' && o.style === p2.lanternCorePrimary)
      .map((o) => o.alpha ?? 1);
    expect(litAlphasT0.length).toBeGreaterThanOrEqual(2);
    expect(litAlphasT0).not.toEqual(litAlphasT1);

    // 'spent': darkened cooled stone basin (wallShadowInk + WCAG 1.4.11 wallTrimStrong broken rim + wallTrimSubtle cinder crack), visibly flatter profile, zero wallRimColor/jade/flame tokens
    expect(spentVis.styles).toContain(p2.wallShadowInk);
    expect(spentVis.styles).toContain(p2.wallTrimStrong);
    expect(spentVis.styles).toContain(p2.wallTrimSubtle);
    expect(spentVis.styles).not.toContain(p2.wallRimColor);
    expect(spentVis.styles).not.toContain(p2.accentBright);
    expect(spentVis.styles).not.toContain(p2.lanternCorePrimary);
    expect(spentVis.styles).not.toContain(p2.lanternCoreBright);
    expect(spentVis.styles).not.toContain(p2.lanternCoreMuted);

    const spentSpan = measureVerticalSpan(spentVis);
    const unlitSpan = measureVerticalSpan(unlitVis);
    const litSpan = measureVerticalSpan(litVisT0);
    expect(spentSpan).toBeLessThan(unlitSpan);
    expect(unlitSpan).toBeLessThan(litSpan);

    // Explored fog: dimmed cleanly via globalAlpha AND zero time animation across all 3 states
    for (const state of states) {
      const expA = createRecordingCtx();
      drawSteleBrazierBeacon(expA.ctx, 100, 100, 48, theme2, state, 0.0, 2, 'explored');
      const expB = createRecordingCtx();
      drawSteleBrazierBeacon(expB.ctx, 100, 100, 48, theme2, state, 1.37, 2, 'explored');
      expect(expA.ops, `explored ${state} must have zero animation across t`).toEqual(expB.ops);
      const maxAlpha = Math.max(...expA.ops.map((o) => o.alpha ?? 0));
      expect(maxAlpha, `explored ${state} must be dimmed via globalAlpha < 0.85`).toBeLessThan(0.85);
      expect(maxAlpha, `explored ${state} must remain clearly legible`).toBeGreaterThan(0.35);
    }
    const litExp = createRecordingCtx();
    drawSteleBrazierBeacon(litExp.ctx, 100, 100, 48, theme2, 'lit', 0.5, 0, 'explored');
    expect(litExp.styles).toContain(p2.lanternCoreMuted);
    expect(litExp.styles).not.toContain(p2.lanternCoreBright);

    // Direct call with fog === 'hidden' emits zero draws
    const hiddenRec = createRecordingCtx();
    drawSteleBrazierBeacon(hiddenRec.ctx, 100, 100, 48, theme2, 'lit', 0.5, 0, 'hidden');
    expect(hiddenRec.ops).toHaveLength(0);

    // Viewport Pass 2c fog & wall isolation: hidden and wall braziers emit 0 draws; visible & explored clip to respective buckets
    const overrides = new Map<string, Partial<DungeonRenderCell>>([
      ['3,4', { walkable: true, fog: 'visible' }],
      ['5,4', { walkable: true, fog: 'explored' }],
      ['7,4', { walkable: true, fog: 'hidden' }],
      ['9,4', { walkable: false, fog: 'visible' }],
      ['10,4', { walkable: false, fog: 'explored' }],
    ]);

    const baselineView = build2FDungeonView({ cellOverrides: overrides });
    const baseRec = createRecordingCtx();
    drawDungeonViewport(baseRec.ctx, baselineView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    // Adding ONLY hidden + wall braziers MUST match baseline 100% (zero fog leak, zero wall draw, zero extra clip)
    const leakOnlyView = build2FDungeonView({
      cellOverrides: overrides,
      steleBraziers: [
        { x: 7, y: 4, state: 'lit', turnsRemaining: 5 },
        { x: 9, y: 4, state: 'lit', turnsRemaining: 5 },
        { x: 10, y: 4, state: 'unlit' },
      ],
    });
    const leakRec = createRecordingCtx();
    drawDungeonViewport(leakRec.ctx, leakOnlyView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(leakRec.ops).toEqual(baseRec.ops);

    // Adding visible unlit + explored unlit renders both, clipped strictly to visibleWalkableCells & exploredWalkableCells
    const validView = build2FDungeonView({
      cellOverrides: overrides,
      steleBraziers: [
        { x: 3, y: 4, state: 'unlit' },
        { x: 5, y: 4, state: 'unlit' },
      ],
    });
    const validRec = createRecordingCtx();
    drawDungeonViewport(validRec.ctx, validView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(validRec.getSaveDepth()).toBe(0);
    const jadeFills = validRec.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright);
    expect(jadeFills).toHaveLength(2);
    // One draw inside explored clip (dimmed alpha < 0.8), one inside visible clip (alpha >= 0.85)
    const alphas = jadeFills.map((o) => o.alpha ?? 1).sort((a, b) => a - b);
    expect(alphas[0]).toBeLessThan(0.75);
    expect(alphas[1]).toBeGreaterThanOrEqual(0.85);
    // Explored clip contains only the explored brazier tile (5,4), while visible clip is tightly
    // bbox-filtered & run-merged to the visible brazier tile (3,4) and never overlaps explored/hidden/wall cells.
    const exploredClipRects = jadeFills[0]?.clipRects ?? [];
    const visibleClipRects = jadeFills[1]?.clipRects ?? [];
    expect(exploredClipRects).toHaveLength(1);
    expect(visibleClipRects.length).toBeGreaterThanOrEqual(1);
    expect(visibleClipRects.length).toBeLessThanOrEqual(4);
    expect(visibleClipRects).not.toEqual(exploredClipRects);
    const exploredRect = exploredClipRects[0];
    expect(exploredRect).toBeDefined();
    if (exploredRect !== undefined) {
      // Every visible clip rect at (3,4) must stay strictly left of explored (5,4), hidden (7,4), and walls (9,4)/(10,4)
      for (const r of visibleClipRects) {
        expect(r.x + r.w, 'no visible clip rect may overlap explored (5,4), hidden (7,4), or wall (9,4)/(10,4)').toBeLessThanOrEqual(
          exploredRect.x + 1e-6,
        );
      }
    }
  });

  it('2. emits Pass 3 warm-amber light pool ONLY for lit visible walkable braziers (including off-screen lit, clamped radius, 0.34x wall graze, and 0 light when unlit/spent/expired)', () => {
    const p2 = FLOOR_THEMES[2].palette;

    // Wide 40x20 2F dungeon centered at (20, 10): tileSize = 48, originX = -344 -> gx = 5 sits at tx = -104 (2 tiles off-screen left)
    const buildWide2F = (
      steleBraziers?: readonly SteleBrazierRenderItem[],
      overrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>,
    ): DungeonRenderView =>
      build2FDungeonView({
        floor: 2,
        width: 40,
        height: 20,
        cellOverrides: overrides,
        steleBraziers,
      });

    const vpOpts = { skipPlayerToken: true, cameraX: 20, cameraY: 10 } as const;

    // Baseline: 0 lighter pools
    const baseRec = createRecordingCtx();
    drawDungeonViewport(baseRec.ctx, buildWide2F(), VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);
    expect(baseRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // On-screen lit visible walkable brazier -> emits BOTH walkable (1.0x) and wall (0.34x) Pass 3 lighter pools
    const wallAndFloorOverrides = new Map<string, Partial<DungeonRenderCell>>([
      ['19,10', { walkable: false, fog: 'visible' }],
    ]);
    const litOnScreenRec = createRecordingCtx();
    drawDungeonViewport(
      litOnScreenRec.ctx,
      buildWide2F([{ x: 20, y: 10, state: 'lit', turnsRemaining: 4 }], wallAndFloorOverrides),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(litOnScreenRec.getSaveDepth()).toBe(0);
    const onScreenLightOps = litOnScreenRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(onScreenLightOps).toHaveLength(2);
    const floorAlpha = onScreenLightOps[0]?.alpha ?? 0;
    const wallAlpha = onScreenLightOps[1]?.alpha ?? 0;
    expect(floorAlpha).toBeGreaterThan(0.12);
    expect(wallAlpha / floorAlpha).toBeCloseTo(0.34, 2);

    // Off-screen visible walkable lit brazier at x=5 (default lightRadius=6 -> reaches 4.32 tiles > 2 tiles into viewport!)
    // MUST cast Pass 3 lighter pool onto in-viewport tiles WITHOUT drawing wasted Pass 2c beacon flame
    const offScreenRec = createRecordingCtx();
    drawDungeonViewport(
      offScreenRec.ctx,
      buildWide2F([{ x: 5, y: 10, state: 'lit' }], wallAndFloorOverrides),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(offScreenRec.getSaveDepth()).toBe(0);
    const offScreenLightOps = offScreenRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(offScreenLightOps).toHaveLength(2);
    expect(
      offScreenRec.ops.some((o) => o.op === 'fill' && o.style === p2.lanternCoreBright),
      'off-screen lit brazier must skip Pass 2c beacon draw',
    ).toBe(false);

    // lightRadius clamping to [1, 8] with default 6
    const getFirstLightRadius = (radiusInput?: number): number => {
      const rec = createRecordingCtx();
      const item: SteleBrazierRenderItem =
        radiusInput === undefined
          ? { x: 20, y: 10, state: 'lit', turnsRemaining: 3 }
          : { x: 20, y: 10, state: 'lit', turnsRemaining: 3, lightRadius: radiusInput };
      drawDungeonViewport(rec.ctx, buildWide2F([item]), VIEWPORT.width, VIEWPORT.height, 0, vpOpts);
      const op = rec.ops.find(
        (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
      );
      return op?.radius ?? 0;
    };
    const rDefault = getFirstLightRadius(undefined);
    const rSix = getFirstLightRadius(6);
    const rMinClamped = getFirstLightRadius(0.05);
    const rOne = getFirstLightRadius(1);
    const rMaxClamped = getFirstLightRadius(99);
    const rEight = getFirstLightRadius(8);
    expect(rDefault).toBeCloseTo(rSix, 5);
    expect(rMinClamped).toBeCloseTo(rOne, 5);
    expect(rMaxClamped).toBeCloseTo(rEight, 5);
    expect(rOne).toBeLessThan(rSix);
    expect(rSix).toBeLessThan(rEight);

    // 0 Pass 3 light when unlit, spent, explored, hidden, wall, or turnsRemaining <= 0 / non-finite;
    // furthermore, expired/invalid `lit` entries MUST normalize to `spent` in Pass 2c (0 flame/halo tokens).
    const noLightCases: readonly {
      readonly label: string;
      readonly item: SteleBrazierRenderItem;
      readonly patch?: Partial<DungeonRenderCell>;
      readonly expectNoPass2cFlame?: boolean;
    }[] = [
      { label: 'unlit', item: { x: 20, y: 10, state: 'unlit' }, expectNoPass2cFlame: true },
      { label: 'spent', item: { x: 20, y: 10, state: 'spent' }, expectNoPass2cFlame: true },
      { label: 'lit turnsRemaining=0', item: { x: 20, y: 10, state: 'lit', turnsRemaining: 0 }, expectNoPass2cFlame: true },
      { label: 'lit turnsRemaining=-2', item: { x: 20, y: 10, state: 'lit', turnsRemaining: -2 }, expectNoPass2cFlame: true },
      { label: 'lit turnsRemaining=0.5 (floor===0)', item: { x: 20, y: 10, state: 'lit', turnsRemaining: 0.5 }, expectNoPass2cFlame: true },
      { label: 'lit turnsRemaining=NaN', item: { x: 20, y: 10, state: 'lit', turnsRemaining: Number.NaN }, expectNoPass2cFlame: true },
      { label: 'lit turnsRemaining=Infinity', item: { x: 20, y: 10, state: 'lit', turnsRemaining: Number.POSITIVE_INFINITY }, expectNoPass2cFlame: true },
      { label: 'lit turnsRemaining=0 on explored tile', item: { x: 20, y: 10, state: 'lit', turnsRemaining: 0 }, patch: { fog: 'explored' }, expectNoPass2cFlame: true },
      { label: 'lit on explored tile', item: { x: 20, y: 10, state: 'lit', turnsRemaining: 5 }, patch: { fog: 'explored' } },
      { label: 'lit on hidden tile', item: { x: 20, y: 10, state: 'lit', turnsRemaining: 5 }, patch: { fog: 'hidden' }, expectNoPass2cFlame: true },
      { label: 'lit on wall tile', item: { x: 20, y: 10, state: 'lit', turnsRemaining: 5 }, patch: { walkable: false }, expectNoPass2cFlame: true },
    ];
    for (const tc of noLightCases) {
      const ov = tc.patch !== undefined ? new Map([['20,10', tc.patch]]) : undefined;
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildWide2F([tc.item], ov),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        vpOpts,
      );
      expect(
        rec.ops.some((o) => o.compositeOp === 'lighter'),
        `${tc.label} must emit 0 Pass 3 lighter pools`,
      ).toBe(false);
      if (tc.expectNoPass2cFlame === true) {
        expect(
          rec.styles,
          `${tc.label} must emit 0 Pass 2c flame primary tokens`,
        ).not.toContain(p2.lanternCorePrimary);
        expect(
          rec.styles,
          `${tc.label} must emit 0 Pass 2c flame bright tokens`,
        ).not.toContain(p2.lanternCoreBright);
        expect(
          rec.styles,
          `${tc.label} must emit 0 Pass 2c flame muted tokens`,
        ).not.toContain(p2.lanternCoreMuted);
      }
    }

    // Positive turnsRemaining=1 MUST emit light
    const oneTurnRec = createRecordingCtx();
    drawDungeonViewport(
      oneTurnRec.ctx,
      buildWide2F([{ x: 20, y: 10, state: 'lit', turnsRemaining: 1 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(oneTurnRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);

    // Combined Pass 3: patrolLanterns + lit steleBraziers emit additive light pools together (2 sources * 2 clips = 4 ops)
    const combinedRec = createRecordingCtx();
    drawDungeonViewport(
      combinedRec.ctx,
      build2FDungeonView({
        floor: 2,
        width: 40,
        height: 20,
        cellOverrides: wallAndFloorOverrides,
        patrolLanterns: [{ x: 18, y: 10, lightRadius: 3 }],
        steleBraziers: [{ x: 22, y: 10, state: 'lit', turnsRemaining: 5, lightRadius: 6 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(combinedRec.getSaveDepth()).toBe(0);
    const combinedLightOps = combinedRec.ops.filter(
      (o) => o.compositeOp === 'lighter' && (o.op === 'fill' || o.op === 'drawImage'),
    );
    expect(combinedLightOps).toHaveLength(4);
  });

  it('3. incurs 0 static offscreen cache rebakes across unlit -> lit -> spent transitions and 0 WITH_ALPHA_CACHE churn across animated frames', () => {
    // Source-level static signature isolation guard
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const sigStart = tilesSrc.indexOf('function computeDungeonStaticSignature(');
    const sigEnd = tilesSrc.indexOf('\ninterface StaticDungeonCache', sigStart);
    expect(sigStart).toBeGreaterThan(-1);
    expect(sigEnd).toBeGreaterThan(sigStart);
    expect(tilesSrc.slice(sigStart, sigEnd)).not.toContain('steleBrazier');

    const packStart = tilesSrc.indexOf('function packCellState(');
    const packEnd = tilesSrc.indexOf('\ninterface DungeonStaticSignature', packStart);
    expect(packStart).toBeGreaterThan(-1);
    expect(packEnd).toBeGreaterThan(packStart);
    expect(tilesSrc.slice(packStart, packEnd)).not.toContain('steleBrazier');

    activeDom = installSpyDom();
    const baseView = build2FDungeonView({
      floor: 2,
      steleBraziers: [{ x: 6, y: 4, state: 'unlit' }],
    });

    // Frame 1: builds static offscreen dungeon cache once
    const main = createRecordingCtx();
    drawDungeonViewport(main.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    const staticCanvas = activeDom.findStaticCanvas();
    expect(staticCanvas).toBeDefined();
    expect(staticCanvas?.handle.counts.fillRect).toBeGreaterThan(0);

    // Transitions across brand-new wrapper DungeonRenderView objects MUST incur 0 static redraws!
    const frames: readonly { readonly t: number; readonly braziers: readonly SteleBrazierRenderItem[] }[] = [
      { t: 0.11, braziers: [{ x: 6, y: 4, state: 'lit', turnsRemaining: 8, lightRadius: 6 }] },
      { t: 0.47, braziers: [{ x: 6, y: 4, state: 'lit', turnsRemaining: 6, lightRadius: 6 }] },
      { t: 1.23, braziers: [{ x: 6, y: 4, state: 'lit', turnsRemaining: 3, lightRadius: 6 }] },
      { t: 2.69, braziers: [{ x: 6, y: 4, state: 'lit', turnsRemaining: 1, lightRadius: 6 }] },
      { t: 3.15, braziers: [{ x: 6, y: 4, state: 'spent', turnsRemaining: 0 }] },
      { t: 3.55, braziers: [{ x: 6, y: 4, state: 'unlit' }] },
    ];

    let refLitRgba: string[] | null = null;
    const p2 = FLOOR_THEMES[2].palette;
    for (const frame of frames) {
      staticCanvas?.handle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        {
          ...baseView,
          cells: baseView.cells.map((c) => ({ ...c })),
          steleBraziers: frame.braziers,
        },
        VIEWPORT.width,
        VIEWPORT.height,
        frame.t,
        { skipPlayerToken: true },
      );

      expect(main.getSaveDepth()).toBe(0);
      expect(staticCanvas?.handle.counts.stroke, `t=${frame.t}: 0 static strokes`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${frame.t}: 0 static fills`).toBe(0);
      expect(staticCanvas?.handle.counts.fillRect, `t=${frame.t}: 0 static fillRects`).toBe(0);
      expect(staticCanvas?.handle.counts.clearRect, `t=${frame.t}: 0 static clearRects`).toBe(0);

      const state = frame.braziers[0]?.state;
      if (state === 'lit') {
        expect(main.styles, `t=${frame.t}: lit brazier must paint warm flame core`).toContain(p2.lanternCoreBright);
        expect(main.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);
        const rgbaSet = extractUniqueRgba(main.styles);
        if (refLitRgba === null) {
          refLitRgba = rgbaSet;
        } else {
          expect(rgbaSet, `t=${frame.t}: 0 WITH_ALPHA_CACHE churn`).toEqual(refLitRgba);
        }
      } else if (state === 'unlit') {
        expect(main.styles, `t=${frame.t}: unlit brazier must paint frost-jade glint`).toContain(p2.accentBright);
        expect(main.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
      } else if (state === 'spent') {
        expect(main.styles, `t=${frame.t}: spent brazier must paint muted ash ring`).toContain(p2.wallTrimSubtle);
        expect(main.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
      }
    }
  });

  it('4. stays safe on minimal Canvas2D stubs, rejects malformed/NaN/OOB items fail-closed, recovers on mid-draw throw, and keeps floor=1 / undefined parity bit-identical', () => {
    const theme2 = FLOOR_THEMES[2];
    const p2 = theme2.palette;

    // 4a. Minimal Canvas2D stub omitting ellipse/translate/scale/strokeRect/rect/clip/setLineDash/gradients/drawImage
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

    for (const state of ['unlit', 'lit', 'spent'] as const) {
      for (const fog of ['visible', 'explored'] as const) {
        const minRec = createRecordingCtx({ omitMethods: minimalOmit, nonSnapshottingSaveRestore: true });
        expect(() =>
          drawSteleBrazierBeacon(minRec.ctx, 80, 80, 48, theme2, state, 0.4, 0, fog),
        ).not.toThrow();
        expect(minRec.getSaveDepth()).toBe(0);
        expect(minRec.ctx.globalAlpha).toBe(1);
        expect(minRec.forbiddenCalls).toEqual([]);
      }
    }

    const minVpRec = createRecordingCtx({ omitMethods: minimalOmit, nonSnapshottingSaveRestore: true });
    expect(() =>
      drawDungeonViewport(
        minVpRec.ctx,
        build2FDungeonView({
          floor: 2,
          steleBraziers: [
            { x: 4, y: 4, state: 'unlit' },
            { x: 6, y: 4, state: 'lit', turnsRemaining: 5 },
            { x: 8, y: 4, state: 'spent' },
          ],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(minVpRec.getSaveDepth()).toBe(0);
    expect(minVpRec.ctx.globalAlpha).toBe(1);
    expect(minVpRec.ctx.globalCompositeOperation).toBe('source-over');
    expect(minVpRec.forbiddenCalls).toEqual([]);

    // 4b. Direct helper fail-closed on malformed inputs
    const guardRec = createRecordingCtx();
    expect(() =>
      drawSteleBrazierBeacon(null as unknown as CanvasRenderingContext2D, 50, 50, 48, theme2, 'lit', 0, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleBrazierBeacon(guardRec.ctx, Number.NaN, 50, 48, theme2, 'lit', 0, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleBrazierBeacon(guardRec.ctx, 50, 50, 0, theme2, 'lit', 0, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleBrazierBeacon(guardRec.ctx, 50, 50, 48, theme2, 'burning' as unknown as SteleBrazierRenderState, 0, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleBrazierBeacon(guardRec.ctx, 50, 50, 48, theme2, 'lit', Number.POSITIVE_INFINITY, 0),
    ).not.toThrow();
    expect(() =>
      drawSteleBrazierBeacon(guardRec.ctx, 50, 50, 48, {} as unknown as typeof theme2, 'lit', 0, 0),
    ).not.toThrow();
    expect(guardRec.ops).toHaveLength(0);
    expect(guardRec.getSaveDepth()).toBe(0);

    // 4c. Viewport malformed/NaN/non-integer/OOB items fail-closed while valid sibling renders cleanly
    const hostileBraziers = [
      null,
      undefined,
      { x: 2.5, y: 4, state: 'lit' },
      { x: Number.NaN, y: 4, state: 'lit' },
      { x: -1, y: 4, state: 'lit' },
      { x: 13, y: 4, state: 'lit' },
      { x: 6, y: 9, state: 'lit' },
      { x: 5, y: 4, state: 'unknown_state' },
      { x: 6, y: 4, state: 'unlit' },
    ] as unknown as readonly SteleBrazierRenderItem[];

    const hostileRec = createRecordingCtx();
    drawDungeonViewport(
      hostileRec.ctx,
      build2FDungeonView({ floor: 2, steleBraziers: hostileBraziers }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(hostileRec.getSaveDepth()).toBe(0);
    expect(hostileRec.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright)).toHaveLength(1);
    expect(hostileRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // 4d. Mid-draw throw recovery clears scratch lists in finally (next clean frame matches fresh reference 1:1)
    const clean2F = build2FDungeonView({ floor: 2 });
    const cleanRef = createRecordingCtx();
    drawDungeonViewport(cleanRef.ctx, clean2F, VIEWPORT.width, VIEWPORT.height, 0.25, {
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
        build2FDungeonView({
          floor: 2,
          steleBraziers: [{ x: 6, y: 4, state: 'lit', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).toThrow('simulated lighter arc failure');
    expect(throwInLightRec.getSaveDepth()).toBe(0);
    expect(throwInLightRec.ctx.globalCompositeOperation).toBe('source-over');
    expect(throwInLightRec.ctx.globalAlpha).toBe(1);

    const postThrowRec = createRecordingCtx();
    drawDungeonViewport(postThrowRec.ctx, clean2F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(postThrowRec.ops).toEqual(cleanRef.ops);

    // Mid-draw throw specifically inside Pass 2c stele brazier beacon stroke MUST unwind cleanly and clear scratch lists
    const baseStrokeCount = cleanRef.counts.stroke;
    const throwInPass2cRec = createRecordingCtx({
      throwOnStrokeAfter: baseStrokeCount,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        throwInPass2cRec.ctx,
        build2FDungeonView({
          floor: 2,
          steleBraziers: [{ x: 6, y: 4, state: 'lit', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).toThrow('simulated stroke failure');
    expect(throwInPass2cRec.getSaveDepth()).toBe(0);
    expect(throwInPass2cRec.ctx.globalCompositeOperation).toBe('source-over');
    expect(throwInPass2cRec.ctx.globalAlpha).toBe(1);

    const postPass2cThrowRec = createRecordingCtx();
    drawDungeonViewport(postPass2cThrowRec.ctx, clean2F, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(postPass2cThrowRec.ops).toEqual(cleanRef.ops);

    // 4e. 100% bit-identical parity when floor === 1 (and floor === 2) with steleBraziers undefined vs []
    for (const floor of [1, 2] as const) {
      disposeTileCaches();
      const viewUndef = build2FDungeonView({ floor });
      const viewEmpty = build2FDungeonView({ floor, steleBraziers: [] });

      const recUndef = createRecordingCtx();
      drawDungeonViewport(recUndef.ctx, viewUndef, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });

      disposeTileCaches();
      const recEmpty = createRecordingCtx();
      drawDungeonViewport(recEmpty.ctx, viewEmpty, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });

      expect(recEmpty.ops, `floor=${floor}: steleBraziers=[] must be 100% bit-identical to undefined`).toEqual(
        recUndef.ops,
      );
      expect(recEmpty.counts).toEqual(recUndef.counts);
      expect(PALETTE.amberPrimary).toBe('#E2A44F');
    }
  });

  it('5. [R96-2][P1] tolerates read-only or throwing ctx.globalAlpha getters/setters in drawSteleBrazierBeacon without throwing or leaking ctx.save() stack', () => {
    const theme2 = FLOOR_THEMES[2];
    const states: readonly SteleBrazierRenderState[] = ['unlit', 'lit', 'spent'];
    const fogs: readonly FogState[] = ['visible', 'explored'];

    for (const mode of ['readonly-getter', 'throwing-getter-and-setter', 'throwing-setter-only'] as const) {
      for (const state of states) {
        for (const fog of fogs) {
          const rec = createRecordingCtx({ nonSnapshottingSaveRestore: true });
          const rawCtx = rec.ctx as unknown as Record<string, unknown>;
          if (mode === 'readonly-getter') {
            Object.defineProperty(rawCtx, 'globalAlpha', {
              configurable: true,
              enumerable: true,
              get: () => 0.85,
            });
          } else if (mode === 'throwing-getter-and-setter') {
            Object.defineProperty(rawCtx, 'globalAlpha', {
              configurable: true,
              enumerable: true,
              get: () => {
                throw new Error('simulated globalAlpha get failure');
              },
              set: () => {
                throw new Error('simulated globalAlpha set failure');
              },
            });
          } else {
            Object.defineProperty(rawCtx, 'globalAlpha', {
              configurable: true,
              enumerable: true,
              get: () => 0.9,
              set: () => {
                throw new Error('simulated globalAlpha set failure');
              },
            });
          }

          expect(
            () => drawSteleBrazierBeacon(rec.ctx, 100, 100, 48, theme2, state, 0.35, 1, fog),
            `${mode}/${state}/${fog}: must not throw on hostile globalAlpha`,
          ).not.toThrow();
          expect(
            rec.counts.save,
            `${mode}/${state}/${fog}: saveCount must equal restoreCount`,
          ).toBe(rec.counts.restore);
          expect(
            rec.getSaveDepth(),
            `${mode}/${state}/${fog}: saveDepth must return to 0`,
          ).toBe(0);
          expect(
            rec.counts.fill + rec.counts.stroke,
            `${mode}/${state}/${fog}: must still paint geometry`,
          ).toBeGreaterThan(0);
        }
      }
    }

    // Mid-draw throw combined with throwing globalAlpha setter in finally MUST still invoke ctx.restore()
    const midThrowRec = createRecordingCtx({
      throwOnStrokeAfter: 0,
      nonSnapshottingSaveRestore: true,
    });
    Object.defineProperty(midThrowRec.ctx as unknown as Record<string, unknown>, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => 1,
      set: () => {
        throw new Error('simulated finally globalAlpha set failure');
      },
    });
    expect(() =>
      drawSteleBrazierBeacon(midThrowRec.ctx, 100, 100, 48, theme2, 'unlit', 0.2, 0, 'visible'),
    ).toThrow('simulated stroke failure');
    expect(midThrowRec.counts.save).toBe(midThrowRec.counts.restore);
    expect(midThrowRec.getSaveDepth()).toBe(0);
  });
});
