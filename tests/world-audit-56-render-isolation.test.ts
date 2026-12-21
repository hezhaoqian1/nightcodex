import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  BELL_NODAL_CHIME_FILIGREE,
  CHAMBER_FRAMING_PIGMENTS,
  COURTYARD_HEARTH_AMBER_WASH,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_INLAY_PIGMENTS,
  SEAL_COURT_VERDIGRIS_PATINA,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type CourtyardHearthRenderItem,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

// =============================================================================
// Headless Canvas2D Recorder & Spy DOM
// =============================================================================

interface Point2D {
  readonly x: number;
  readonly y: number;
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
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage' | 'clip';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly bounds: PathBounds | null;
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderOptions {
  readonly throwOnStyle?: string;
  readonly throwOnAnyFillOrStroke?: boolean;
  readonly initialAlpha?: number;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly getAlpha: () => number;
  readonly reset: () => void;
}

interface SpyDomHandle {
  readonly canvases: Array<{
    width: number;
    height: number;
    readonly ctxHandle: RecorderHandle;
  }>;
  readonly restore: () => void;
}

function computePointsBounds(points: readonly Point2D[]): PathBounds | null {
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

function createRecorder(opts: RecorderOptions = {}): RecorderHandle {
  const ops: RecordedOp[] = [];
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
    activeClipRects: RecordedRect[];
  }

  let saveDepth = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let alphaVal = opts.initialAlpha ?? 1;
  let compositeOpVal: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let activeClipRects: RecordedRect[] = [];
  let pendingPoints: Point2D[] = [];
  let pendingRects: RecordedRect[] = [];
  const stack: Snap[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.join(',')})`);
        return;
      }
    }
  };

  const styleStr = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && v !== null && '__tag' in v) {
      const tag = (v as { readonly __tag?: unknown }).__tag;
      if (typeof tag === 'string') return tag;
    }
    return '<grad>';
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyleVal;
    },
    set fillStyle(v: unknown) {
      fillStyleVal = v;
    },
    get strokeStyle(): unknown {
      return strokeStyleVal;
    },
    set strokeStyle(v: unknown) {
      strokeStyleVal = v;
    },
    get lineWidth(): number {
      return lineWidthVal;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      lineWidthVal = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCapVal;
    },
    set lineCap(v: CanvasLineCap) {
      lineCapVal = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoinVal;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoinVal = v;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return compositeOpVal;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      compositeOpVal = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle: fillStyleVal,
        strokeStyle: strokeStyleVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        alphaVal,
        compositeOp: compositeOpVal,
        tx,
        ty,
        activeClipRects: activeClipRects.slice(),
      });
    },
    restore(): void {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyleVal = top.fillStyle;
        strokeStyleVal = top.strokeStyle;
        lineWidthVal = top.lineWidth;
        lineCapVal = top.lineCap;
        lineJoinVal = top.lineJoin;
        alphaVal = top.alphaVal;
        compositeOpVal = top.compositeOp;
        tx = top.tx;
        ty = top.ty;
        activeClipRects = top.activeClipRects;
      }
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx;
      ty += dy;
    },
    scale(sx: number, sy: number): void {
      checkFinite('scale', [sx, sy]);
    },
    rotate(rad: number): void {
      checkFinite('rotate', [rad]);
    },
    setLineDash(): void {
      // no-op
    },
    beginPath(): void {
      pendingPoints = [];
      pendingRects = [];
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPoints.push({ x: cpx + tx, y: cpy + ty }, { x: x + tx, y: y + ty });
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
      pendingPoints.push({ x: x + tx, y: y + ty });
    },
    arc(x: number, y: number, r: number): void {
      checkFinite('arc', [x, y, r]);
      pendingPoints.push({ x: x + tx - r, y: y + ty - r }, { x: x + tx + r, y: y + ty + r });
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      checkFinite('ellipse', [x, y, rx, ry]);
      pendingPoints.push(
        { x: x + tx - rx, y: y + ty - ry },
        { x: x + tx + rx, y: y + ty + ry },
      );
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      pendingRects.push(r);
      pendingPoints.push({ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h });
    },
    clip(): void {
      activeClipRects = pendingRects.slice();
      ops.push({
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: null,
        clipRects: activeClipRects.slice(),
      });
    },
    fill(): void {
      const st = styleStr(fillStyleVal);
      if (
        opts.throwOnAnyFillOrStroke === true ||
        (opts.throwOnStyle !== undefined && st === opts.throwOnStyle)
      ) {
        throw new Error(`simulated fill throw on ${st}`);
      }
      ops.push({
        op: 'fill',
        style: st,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      const st = styleStr(strokeStyleVal);
      if (
        opts.throwOnAnyFillOrStroke === true ||
        (opts.throwOnStyle !== undefined && st === opts.throwOnStyle)
      ) {
        throw new Error(`simulated stroke throw on ${st}`);
      }
      ops.push({
        op: 'stroke',
        style: st,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const st = styleStr(fillStyleVal);
      if (opts.throwOnStyle !== undefined && st === opts.throwOnStyle) {
        throw new Error(`simulated fillRect throw on ${st}`);
      }
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'fillRect',
        style: st,
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        clipRects: activeClipRects.slice(),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'strokeRect',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        clipRects: activeClipRects.slice(),
      });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return { addColorStop(): void {} } as unknown as CanvasGradient;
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
      return {
        __tag: `<rad:${Math.round(x0 * 100)},${Math.round(y0 * 100)},${Math.round(r1 * 100)}>`,
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
    drawImage(_img: unknown, dx: number, dy: number): void {
      checkFinite('drawImage', [dx, dy]);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: { minX: dx, maxX: dx, minY: dy, maxY: dy, cx: dx, cy: dy },
        clipRects: activeClipRects.slice(),
      });
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    get(): number {
      return alphaVal;
    },
    set(v: number) {
      checkFinite(ALPHA_PROP, [v]);
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
    enumerable: true,
    configurable: true,
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const canvases: Array<{
    width: number;
    height: number;
    readonly ctxHandle: RecorderHandle;
  }> = [];
  (globalThis as Record<string, unknown>).document = {
    createElement(tag: string) {
      if (tag !== 'canvas') return {};
      const ctxHandle = createRecorder();
      const entry = {
        width: 0,
        height: 0,
        ctxHandle,
        getContext(kind: string) {
          return kind === '2d' ? ctxHandle.ctx : null;
        },
      };
      canvases.push(entry);
      return entry;
    },
  };
  return {
    canvases,
    restore() {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: Partial<DungeonRenderCell> = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    isCorridor: false,
    ...overrides,
  };
}

interface SpyCellHandle {
  readonly cell: DungeonRenderCell;
  readonly counts: { x: number; y: number; fog: number; walkable: number };
  setX: (nextX: number) => void;
  resetCounts: () => void;
}

function makeSpyCell(
  initialX: number,
  y: number,
  overrides: Partial<DungeonRenderCell> = {},
): SpyCellHandle {
  const counts = { x: 0, y: 0, fog: 0, walkable: 0 };
  let curX = initialX;
  const fogVal: FogState = overrides.fog ?? 'visible';
  const walkVal = overrides.walkable ?? true;
  const markerVal: RoomMarker = overrides.marker ?? 'none';
  const lanternVal = overrides.hasLantern ?? false;
  const corridorVal = overrides.isCorridor ?? false;
  const cell: Record<string, unknown> = {
    marker: markerVal,
    hasLantern: lanternVal,
    isCorridor: corridorVal,
    framingMarker: overrides.framingMarker,
  };
  Object.defineProperties(cell, {
    x: {
      enumerable: true,
      get(): number {
        counts.x += 1;
        return curX;
      },
    },
    y: {
      enumerable: true,
      get(): number {
        counts.y += 1;
        return y;
      },
    },
    fog: {
      enumerable: true,
      get(): FogState {
        counts.fog += 1;
        return fogVal;
      },
    },
    walkable: {
      enumerable: true,
      get(): boolean {
        counts.walkable += 1;
        return walkVal;
      },
    },
  });
  return {
    cell: cell as unknown as DungeonRenderCell,
    counts,
    setX(nextX: number): void {
      curX = nextX;
    },
    resetCounts(): void {
      counts.x = 0;
      counts.y = 0;
      counts.fog = 0;
      counts.walkable = 0;
    },
  };
}

interface MutatingXCellHandle {
  readonly cell: DungeonRenderCell;
  readonly counts: { x: number; fog: number; walkable: number };
  armMutateAfterFirstRead: (mutatedX: number) => void;
  armAlwaysMutated: (mutatedX: number) => void;
  resetCounts: () => void;
}

function makeMutatingXCell(
  baseX: number,
  y: number,
  overrides: Partial<DungeonRenderCell> = {},
): MutatingXCellHandle {
  const counts = { x: 0, fog: 0, walkable: 0 };
  let mode: 'after-first' | 'always-mutated' = 'after-first';
  let mutatedX = baseX;
  const fogVal: FogState = overrides.fog ?? 'visible';
  const walkVal = overrides.walkable ?? true;
  const markerVal: RoomMarker = overrides.marker ?? 'none';
  const lanternVal = overrides.hasLantern ?? false;
  const corridorVal = overrides.isCorridor ?? false;
  const cell: Record<string, unknown> = {
    y,
    marker: markerVal,
    hasLantern: lanternVal,
    isCorridor: corridorVal,
    framingMarker: overrides.framingMarker,
  };
  Object.defineProperties(cell, {
    x: {
      enumerable: true,
      get(): number {
        counts.x += 1;
        if (mode === 'always-mutated') {
          return mutatedX;
        }
        return counts.x === 1 ? baseX : mutatedX;
      },
    },
    fog: {
      enumerable: true,
      get(): FogState {
        counts.fog += 1;
        return fogVal;
      },
    },
    walkable: {
      enumerable: true,
      get(): boolean {
        counts.walkable += 1;
        return walkVal;
      },
    },
  });
  return {
    cell: cell as unknown as DungeonRenderCell,
    counts,
    armMutateAfterFirstRead(nextMutatedX: number): void {
      mode = 'after-first';
      mutatedX = nextMutatedX;
      counts.x = 0;
    },
    armAlwaysMutated(nextMutatedX: number): void {
      mode = 'always-mutated';
      mutatedX = nextMutatedX;
    },
    resetCounts(): void {
      counts.x = 0;
      counts.fog = 0;
      counts.walkable = 0;
    },
  };
}

function computeViewportGeometry(
  gridW: number,
  gridH: number,
  playerX: number,
  playerY: number,
  vpW: number = VIEWPORT.width,
  vpH: number = VIEWPORT.height,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(Math.min((vpW * 0.72) / gridW, (vpH * 0.76) / gridH));
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(vpW * 0.5 - (playerX + 0.5) * tileSize);
  const originY = Math.round(vpH * 0.5 - (playerY + 0.5) * tileSize);
  return { tileSize, originX, originY };
}

function rectOverlapsTile(
  rect: RecordedRect,
  tileX: number,
  tileY: number,
  originX: number,
  originY: number,
  tileSize: number,
): boolean {
  const left = originX + tileX * tileSize;
  const top = originY + tileY * tileSize;
  const right = left + tileSize;
  const bottom = top + tileSize;
  return (
    rect.x < right - 0.5 &&
    rect.x + rect.w > left + 0.5 &&
    rect.y < bottom - 0.5 &&
    rect.y + rect.h > top + 0.5
  );
}

function isOuterViewportClip(
  rects: readonly RecordedRect[],
  vpW: number,
  vpH: number,
): boolean {
  return (
    rects.length === 1 &&
    rects[0] !== undefined &&
    rects[0].x === 0 &&
    rects[0].y === 0 &&
    rects[0].w === vpW &&
    rects[0].h === vpH
  );
}

function getInnerClipRectsCoveringTile(
  ops: readonly RecordedOp[],
  tileX: number,
  tileY: number,
  originX: number,
  originY: number,
  tileSize: number,
  vpW: number = VIEWPORT.width,
  vpH: number = VIEWPORT.height,
): RecordedRect[] {
  const hits: RecordedRect[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op === undefined || op.op !== 'clip') continue;
    if (isOuterViewportClip(op.clipRects, vpW, vpH)) continue;
    for (let j = 0; j < op.clipRects.length; j += 1) {
      const r = op.clipRects[j];
      if (r !== undefined && rectOverlapsTile(r, tileX, tileY, originX, originY, tileSize)) {
        hits.push(r);
      }
    }
  }
  return hits;
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-56.1][P1] Pass 3 drawLightPoolsForClip + 5 Pass 2a/2c Viewport
//    Clip Loops Pre-Snapped TOCTOU Verification
// =============================================================================

describe('[WORLD-AUD-56.1][P1] Pass 3 drawLightPoolsForClip + 5 Pass 2a/2c viewport clip loops pre-snapped TOCTOU verification', () => {
  it('1a. Pass 3 drawLightPoolsForClip rejects mutated cell.x onto hidden wall (2,2), fractional (1.3,2), or cross-bucket tile on BOTH walkable & wall passes (validGrid & !validGrid, F1/F2/patch)', () => {
    const dom = installSpyDom();
    try {
      const gridW = 8;
      const gridH = 6;
      const geom = computeViewportGeometry(gridW, gridH, 4, 2);

      for (const nonGrid of [false, true] as const) {
        for (const mutatedX of [2, 1.3] as const) {
          disposeTileCaches();
          const mutWalk = makeMutatingXCell(3, 2, {
            walkable: true,
            fog: 'visible',
            hasLantern: true,
          });
          mutWalk.armMutateAfterFirstRead(mutatedX);

          const mutWall = makeMutatingXCell(3, 1, {
            walkable: false,
            fog: 'visible',
            hasLantern: false,
          });
          mutWall.armMutateAfterFirstRead(mutatedX);

          const baseCells: DungeonRenderCell[] = [
            makeCell(2, 1, { walkable: false, fog: 'hidden' }),
            makeCell(2, 2, { walkable: false, fog: 'hidden' }),
            mutWalk.cell,
            mutWall.cell,
            makeCell(4, 2, { walkable: true, fog: 'visible', hasLantern: true }),
            makeCell(4, 1, { walkable: false, fog: 'visible' }),
            makeCell(5, 2, { walkable: true, fog: 'visible' }),
          ];
          if (nonGrid) {
            baseCells.push(makeCell(6.5, 4, { walkable: true, fog: 'visible' }));
          }

          const view: DungeonRenderView = {
            floor: 4,
            width: gridW,
            height: gridH,
            playerX: 4,
            playerY: 2,
            cells: baseCells,
          };

          // Cold F1
          const recF1 = createRecorder();
          drawDungeonViewport(recF1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
          expect(recF1.getSaveDepth()).toBe(0);
          expect(recF1.nonFiniteCalls).toEqual([]);
          expect(mutWalk.counts.fog, `nonGrid=${String(nonGrid)} F1 walk.fog <= 1`).toBeLessThanOrEqual(1);
          expect(mutWalk.counts.walkable, `nonGrid=${String(nonGrid)} F1 walk.walkable <= 1`).toBeLessThanOrEqual(1);
          expect(mutWall.counts.fog, `nonGrid=${String(nonGrid)} F1 wall.fog <= 1`).toBeLessThanOrEqual(1);
          expect(mutWall.counts.walkable, `nonGrid=${String(nonGrid)} F1 wall.walkable <= 1`).toBeLessThanOrEqual(1);

          const lighterF1 = recF1.ops.filter((o) => o.compositeOp === 'lighter');
          expect(lighterF1.length, 'Pass 3 emits lighter light pools on healthy tiles').toBeGreaterThan(0);
          for (const op of lighterF1) {
            for (const r of op.clipRects) {
              expect(
                rectOverlapsTile(r, mutatedX, 2, geom.originX, geom.originY, geom.tileSize),
                `F1 nonGrid=${String(nonGrid)} Pass 3 walkable clip must NOT leak onto (${mutatedX},2)`,
              ).toBe(false);
              expect(
                rectOverlapsTile(r, mutatedX, 1, geom.originX, geom.originY, geom.tileSize),
                `F1 nonGrid=${String(nonGrid)} Pass 3 wall clip must NOT leak onto (${mutatedX},1)`,
              ).toBe(false);
            }
          }

          // Cache-hit F2 (cell.x permanently mutated to hidden/fractional; 0 live fog/walkable reads!)
          mutWalk.resetCounts();
          mutWall.resetCounts();
          mutWalk.armAlwaysMutated(mutatedX);
          mutWall.armAlwaysMutated(mutatedX);

          const recF2 = createRecorder();
          drawDungeonViewport(recF2.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.9, {
            skipPlayerToken: true,
          });
          expect(recF2.getSaveDepth()).toBe(0);
          expect(mutWalk.counts.fog, `nonGrid=${String(nonGrid)} F2 walk.fog === 0`).toBe(0);
          expect(mutWalk.counts.walkable, `nonGrid=${String(nonGrid)} F2 walk.walkable === 0`).toBe(0);
          expect(mutWall.counts.fog, `nonGrid=${String(nonGrid)} F2 wall.fog === 0`).toBe(0);
          expect(mutWall.counts.walkable, `nonGrid=${String(nonGrid)} F2 wall.walkable === 0`).toBe(0);

          const lighterF2 = recF2.ops.filter((o) => o.compositeOp === 'lighter');
          expect(lighterF2.length).toBeGreaterThan(0);
          for (const op of lighterF2) {
            for (const r of op.clipRects) {
              expect(
                rectOverlapsTile(r, mutatedX, 2, geom.originX, geom.originY, geom.tileSize),
                `F2 nonGrid=${String(nonGrid)} Pass 3 walkable clip must NOT leak onto (${mutatedX},2)`,
              ).toBe(false);
              expect(
                rectOverlapsTile(r, mutatedX, 1, geom.originX, geom.originY, geom.tileSize),
                `F2 nonGrid=${String(nonGrid)} Pass 3 wall clip must NOT leak onto (${mutatedX},1)`,
              ).toBe(false);
            }
          }

          // Incremental static patch (validGrid only): mutate another tile (5,2) to trigger patch
          if (!nonGrid) {
            mutWalk.resetCounts();
            mutWall.resetCounts();
            mutWalk.armMutateAfterFirstRead(mutatedX);
            mutWall.armMutateAfterFirstRead(mutatedX);
            const patchCells = baseCells.map((c) =>
              c.x === 5 && c.y === 2 ? makeCell(5, 2, { walkable: true, fog: 'explored' }) : c,
            );
            // Reset counts after map check (mutWalk/mutWall weren't read when mutated after map)
            mutWalk.resetCounts();
            mutWall.resetCounts();
            mutWalk.armMutateAfterFirstRead(mutatedX);
            mutWall.armMutateAfterFirstRead(mutatedX);
            const patchView: DungeonRenderView = {
              ...view,
              cells: patchCells,
            };
            const recPatch = createRecorder();
            drawDungeonViewport(recPatch.ctx, patchView, VIEWPORT.width, VIEWPORT.height, 1.3, {
              skipPlayerToken: true,
            });
            expect(recPatch.getSaveDepth()).toBe(0);
            expect(mutWalk.counts.fog, 'patch walk.fog <= 1').toBeLessThanOrEqual(1);
            expect(mutWalk.counts.walkable, 'patch walk.walkable <= 1').toBeLessThanOrEqual(1);
            const lighterPatch = recPatch.ops.filter((o) => o.compositeOp === 'lighter');
            expect(lighterPatch.length).toBeGreaterThan(0);
            for (const op of lighterPatch) {
              for (const r of op.clipRects) {
                expect(
                  rectOverlapsTile(r, mutatedX, 2, geom.originX, geom.originY, geom.tileSize),
                  `patch Pass 3 walkable clip must NOT leak onto (${mutatedX},2)`,
                ).toBe(false);
                expect(
                  rectOverlapsTile(r, mutatedX, 1, geom.originX, geom.originY, geom.tileSize),
                  `patch Pass 3 wall clip must NOT leak onto (${mutatedX},1)`,
                ).toBe(false);
              }
            }
          }
        }
      }
    } finally {
      dom.restore();
    }
  });

  it('1b. Pass 2c 3F patrol-lantern beacon clip loop rejects mutated cell.x onto hidden wall (2,2) or fractional (1.3,2) across validGrid & !validGrid (F1/F2/patch)', () => {
    const dom = installSpyDom();
    try {
      const gridW = 8;
      const gridH = 6;
      const geom = computeViewportGeometry(gridW, gridH, 3, 2);

      for (const nonGrid of [false, true] as const) {
        for (const mutatedX of [2, 1.3] as const) {
          disposeTileCaches();
          const mutWalk = makeMutatingXCell(3, 2, {
            walkable: true,
            fog: 'visible',
          });
          mutWalk.armMutateAfterFirstRead(mutatedX);
          const cells: DungeonRenderCell[] = [
            makeCell(2, 2, { walkable: false, fog: 'hidden' }),
            mutWalk.cell,
            makeCell(4, 2, { walkable: true, fog: 'visible' }),
            makeCell(5, 2, { walkable: true, fog: 'visible' }),
          ];
          if (nonGrid) {
            cells.push(makeCell(6.5, 4, { walkable: true, fog: 'visible' }));
          }
          const patrolLanterns: readonly PatrolLanternRenderItem[] = [
            { x: 3, y: 2, lightRadius: 3 },
            { x: 4, y: 2, lightRadius: 3 },
          ];
          const view: DungeonRenderView = {
            floor: 3,
            width: gridW,
            height: gridH,
            playerX: 3,
            playerY: 2,
            cells,
            patrolLanterns,
          };

          const recF1 = createRecorder();
          drawDungeonViewport(recF1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
            skipPlayerToken: true,
          });
          expect(recF1.getSaveDepth()).toBe(0);
          expect(mutWalk.counts.fog).toBeLessThanOrEqual(1);
          expect(mutWalk.counts.walkable).toBeLessThanOrEqual(1);
          expect(
            getInnerClipRectsCoveringTile(
              recF1.ops,
              mutatedX,
              2,
              geom.originX,
              geom.originY,
              geom.tileSize,
            ),
            `3F F1 nonGrid=${String(nonGrid)}: no Pass 2a/2c/3 clip rect may cover (${mutatedX},2)`,
          ).toHaveLength(0);

          // F2 cache hit
          mutWalk.resetCounts();
          mutWalk.armAlwaysMutated(mutatedX);
          const recF2 = createRecorder();
          drawDungeonViewport(recF2.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.1, {
            skipPlayerToken: true,
          });
          expect(recF2.getSaveDepth()).toBe(0);
          expect(mutWalk.counts.fog).toBe(0);
          expect(mutWalk.counts.walkable).toBe(0);
          expect(
            getInnerClipRectsCoveringTile(
              recF2.ops,
              mutatedX,
              2,
              geom.originX,
              geom.originY,
              geom.tileSize,
            ),
            `3F F2 nonGrid=${String(nonGrid)}: no Pass 2a/2c/3 clip rect may cover (${mutatedX},2)`,
          ).toHaveLength(0);

          if (!nonGrid) {
            mutWalk.resetCounts();
            mutWalk.armMutateAfterFirstRead(mutatedX);
            const patchView: DungeonRenderView = {
              ...view,
              cells: [
                makeCell(2, 2, { walkable: false, fog: 'hidden' }),
                mutWalk.cell,
                makeCell(4, 2, { walkable: true, fog: 'visible' }),
                makeCell(5, 2, { walkable: true, fog: 'explored' }),
              ],
            };
            const recPatch = createRecorder();
            drawDungeonViewport(recPatch.ctx, patchView, VIEWPORT.width, VIEWPORT.height, 1.5, {
              skipPlayerToken: true,
            });
            expect(recPatch.getSaveDepth()).toBe(0);
            expect(mutWalk.counts.fog).toBeLessThanOrEqual(1);
            expect(
              getInnerClipRectsCoveringTile(
                recPatch.ops,
                mutatedX,
                2,
                geom.originX,
                geom.originY,
                geom.tileSize,
              ),
              `3F patch: no clip rect may cover (${mutatedX},2)`,
            ).toHaveLength(0);
          }
        }
      }
    } finally {
      dom.restore();
    }
  });

  it('1c. 1F Pass 2a Hearth Glow Step 7, Pass 2c Courtyard Hearth Fog Pass (visible & explored), and Pass 2c Lantern Motes Step 4 reject mutated cell.x onto hidden wall (2,2), wrong fog bucket, or fractional (1.3,2)', () => {
    const dom = installSpyDom();
    try {
      const gridW = 8;
      const gridH = 6;
      const geom = computeViewportGeometry(gridW, gridH, 3, 2);

      for (const nonGrid of [false, true] as const) {
        for (const mutatedX of [2, 1.3] as const) {
          disposeTileCaches();
          const mutVis = makeMutatingXCell(3, 2, {
            walkable: true,
            fog: 'visible',
            hasLantern: true,
          });
          mutVis.armMutateAfterFirstRead(mutatedX);

          // Explored hearth cell at (4,2) mutating onto hidden (2,2) or visible (3,2) or fractional (1.3,2)
          const mutExp = makeMutatingXCell(4, 2, {
            walkable: true,
            fog: 'explored',
          });
          mutExp.armMutateAfterFirstRead(mutatedX);

          const cells: DungeonRenderCell[] = [
            makeCell(2, 2, { walkable: false, fog: 'hidden' }),
            mutVis.cell,
            mutExp.cell,
            makeCell(5, 2, { walkable: true, fog: 'visible', hasLantern: true }),
            makeCell(6, 2, { walkable: true, fog: 'explored' }),
            makeCell(5, 3, { walkable: true, fog: 'visible' }),
          ];
          if (nonGrid) {
            cells.push(makeCell(6.5, 4, { walkable: true, fog: 'visible' }));
          }
          const hearths: readonly CourtyardHearthRenderItem[] = [
            { x: 3, y: 2, state: 'kindled', kindledRadius: 5, turnsRemaining: 4 },
            { x: 4, y: 2, state: 'embers', emberRadius: 3 },
            { x: 5, y: 2, state: 'kindled', kindledRadius: 5, turnsRemaining: 4 },
            { x: 6, y: 2, state: 'dim' },
          ];
          const view: DungeonRenderView = {
            floor: 1,
            width: gridW,
            height: gridH,
            playerX: 3,
            playerY: 2,
            cells,
            courtyardHearths: hearths,
          };

          const recF1 = createRecorder();
          drawDungeonViewport(recF1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.6, {
            skipPlayerToken: true,
          });
          expect(recF1.getSaveDepth()).toBe(0);
          expect(recF1.nonFiniteCalls).toEqual([]);
          expect(mutVis.counts.fog).toBeLessThanOrEqual(1);
          expect(mutVis.counts.walkable).toBeLessThanOrEqual(1);
          expect(mutExp.counts.fog).toBeLessThanOrEqual(1);
          expect(mutExp.counts.walkable).toBeLessThanOrEqual(1);

          // Confirm 1F Pass 2a hearth glow and Pass 2c motes actually rendered on healthy (5,2)
          expect(
            recF1.ops.some((o) => o.style === COURTYARD_HEARTH_AMBER_WASH),
            '1F Pass 2a hearth glow active on healthy tile',
          ).toBe(true);
          expect(
            getInnerClipRectsCoveringTile(
              recF1.ops,
              mutatedX,
              2,
              geom.originX,
              geom.originY,
              geom.tileSize,
            ),
            `1F F1 nonGrid=${String(nonGrid)}: ZERO Pass 2a/2c/3 clip rects may cover (${mutatedX},2)`,
          ).toHaveLength(0);

          // Cache-hit F2
          mutVis.resetCounts();
          mutExp.resetCounts();
          mutVis.armAlwaysMutated(mutatedX);
          mutExp.armAlwaysMutated(mutatedX);
          const recF2 = createRecorder();
          drawDungeonViewport(recF2.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.2, {
            skipPlayerToken: true,
          });
          expect(recF2.getSaveDepth()).toBe(0);
          expect(mutVis.counts.fog).toBe(0);
          expect(mutVis.counts.walkable).toBe(0);
          expect(mutExp.counts.fog).toBe(0);
          expect(mutExp.counts.walkable).toBe(0);
          expect(
            getInnerClipRectsCoveringTile(
              recF2.ops,
              mutatedX,
              2,
              geom.originX,
              geom.originY,
              geom.tileSize,
            ),
            `1F F2 nonGrid=${String(nonGrid)}: ZERO Pass 2a/2c/3 clip rects may cover (${mutatedX},2)`,
          ).toHaveLength(0);

          // Incremental patch (validGrid)
          if (!nonGrid) {
            mutVis.resetCounts();
            mutExp.resetCounts();
            mutVis.armMutateAfterFirstRead(mutatedX);
            mutExp.armMutateAfterFirstRead(mutatedX);
            const patchView: DungeonRenderView = {
              ...view,
              cells: [
                makeCell(2, 2, { walkable: false, fog: 'hidden' }),
                mutVis.cell,
                mutExp.cell,
                makeCell(5, 2, { walkable: true, fog: 'visible', hasLantern: true }),
                makeCell(6, 2, { walkable: true, fog: 'explored' }),
                makeCell(5, 3, { walkable: true, fog: 'explored' }),
              ],
            };
            const recPatch = createRecorder();
            drawDungeonViewport(recPatch.ctx, patchView, VIEWPORT.width, VIEWPORT.height, 1.7, {
              skipPlayerToken: true,
            });
            expect(recPatch.getSaveDepth()).toBe(0);
            expect(mutVis.counts.fog).toBeLessThanOrEqual(1);
            expect(mutExp.counts.fog).toBeLessThanOrEqual(1);
            expect(
              getInnerClipRectsCoveringTile(
                recPatch.ops,
                mutatedX,
                2,
                geom.originX,
                geom.originY,
                geom.tileSize,
              ),
              `1F patch: ZERO clip rects may cover (${mutatedX},2)`,
            ).toHaveLength(0);
          }
        }
      }
    } finally {
      dom.restore();
    }
  });

  it('1d. 2F Pass 2c drawSteleBrazierFogPass (visible & explored) rejects mutated cell.x onto hidden wall (2,2), wrong fog bucket, or fractional (1.3,2) across validGrid & !validGrid', () => {
    const dom = installSpyDom();
    try {
      const gridW = 8;
      const gridH = 6;
      const geom = computeViewportGeometry(gridW, gridH, 3, 2);

      for (const nonGrid of [false, true] as const) {
        for (const mutatedX of [2, 1.3] as const) {
          disposeTileCaches();
          const mutVis = makeMutatingXCell(3, 2, { walkable: true, fog: 'visible' });
          mutVis.armMutateAfterFirstRead(mutatedX);

          const mutExp = makeMutatingXCell(4, 2, { walkable: true, fog: 'explored' });
          mutExp.armMutateAfterFirstRead(mutatedX);

          const cells: DungeonRenderCell[] = [
            makeCell(2, 2, { walkable: false, fog: 'hidden' }),
            mutVis.cell,
            mutExp.cell,
            makeCell(5, 2, { walkable: true, fog: 'visible' }),
            makeCell(6, 2, { walkable: true, fog: 'explored' }),
            makeCell(5, 3, { walkable: true, fog: 'visible' }),
          ];
          if (nonGrid) {
            cells.push(makeCell(6.5, 4, { walkable: true, fog: 'visible' }));
          }
          const braziers: readonly SteleBrazierRenderItem[] = [
            { x: 3, y: 2, state: 'lit', lightRadius: 5, turnsRemaining: 4 },
            { x: 4, y: 2, state: 'unlit', lightRadius: 5 },
            { x: 5, y: 2, state: 'lit', lightRadius: 5, turnsRemaining: 4 },
            { x: 6, y: 2, state: 'spent', lightRadius: 5 },
          ];
          const view: DungeonRenderView = {
            floor: 2,
            width: gridW,
            height: gridH,
            playerX: 3,
            playerY: 2,
            cells,
            steleBraziers: braziers,
          };

          const recF1 = createRecorder();
          drawDungeonViewport(recF1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.6, {
            skipPlayerToken: true,
          });
          expect(recF1.getSaveDepth()).toBe(0);
          expect(mutVis.counts.fog).toBeLessThanOrEqual(1);
          expect(mutExp.counts.fog).toBeLessThanOrEqual(1);
          expect(
            getInnerClipRectsCoveringTile(
              recF1.ops,
              mutatedX,
              2,
              geom.originX,
              geom.originY,
              geom.tileSize,
            ),
            `2F F1 nonGrid=${String(nonGrid)}: ZERO Pass 2a/2c/3 clip rects may cover (${mutatedX},2)`,
          ).toHaveLength(0);

          // F2 cache hit
          mutVis.resetCounts();
          mutExp.resetCounts();
          mutVis.armAlwaysMutated(mutatedX);
          mutExp.armAlwaysMutated(mutatedX);
          const recF2 = createRecorder();
          drawDungeonViewport(recF2.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.3, {
            skipPlayerToken: true,
          });
          expect(recF2.getSaveDepth()).toBe(0);
          expect(mutVis.counts.fog).toBe(0);
          expect(mutExp.counts.fog).toBe(0);
          expect(
            getInnerClipRectsCoveringTile(
              recF2.ops,
              mutatedX,
              2,
              geom.originX,
              geom.originY,
              geom.tileSize,
            ),
            `2F F2 nonGrid=${String(nonGrid)}: ZERO Pass 2a/2c/3 clip rects may cover (${mutatedX},2)`,
          ).toHaveLength(0);

          // Cross-fog-bucket mutation: explored cell (4,2) mutating to visible tile (5,2) must NOT emit into explored brazier clip!
          if (!nonGrid && mutatedX === 2) {
            disposeTileCaches();
            const crossGeom = computeViewportGeometry(gridW, gridH, 5, 2);
            const mutExpToVis = makeMutatingXCell(4, 2, { walkable: true, fog: 'explored' });
            mutExpToVis.armMutateAfterFirstRead(5);
            const crossView: DungeonRenderView = {
              floor: 2,
              width: gridW,
              height: gridH,
              playerX: 5,
              playerY: 2,
              cells: [
                mutExpToVis.cell,
                makeCell(5, 2, { walkable: true, fog: 'visible' }),
              ],
              steleBraziers: [{ x: 4, y: 2, state: 'unlit', lightRadius: 5 }],
            };
            const recCross = createRecorder();
            drawDungeonViewport(recCross.ctx, crossView, VIEWPORT.width, VIEWPORT.height, 0.7, {
              skipPlayerToken: true,
            });
            expect(recCross.getSaveDepth()).toBe(0);
            expect(mutExpToVis.counts.fog).toBeLessThanOrEqual(1);
            // Explored brazier at (4,2) has NO valid explored clip cell after (4,2)->(5,2) mutation,
            // so ZERO explored-brazier clip rects may appear covering (4,2)!
            expect(
              getInnerClipRectsCoveringTile(
                recCross.ops,
                4,
                2,
                crossGeom.originX,
                crossGeom.originY,
                crossGeom.tileSize,
              ),
              '2F cross-fog mutation (explored 4,2 -> visible 5,2) emits 0 clip rects on (4,2)',
            ).toHaveLength(0);
          }
        }
      }
    } finally {
      dom.restore();
    }
  });
});

// =============================================================================
// 2. [WORLD-AUD-56.2][P1] 3F drawSealCourtCadenceOverlay Standalone
//    `allCells === visibleWalkableCells` Single-Read Guard
// =============================================================================

describe('[WORLD-AUD-56.2][P1] 3F drawSealCourtCadenceOverlay standalone allCells === visibleWalkableCells guard', () => {
  it('2. skips Step 0b re-read when allCells === visibleWalkableCells so Read #1 NaN/throwing entries never resurrect phantom boss/sanctuary anchors', () => {
    const theme3 = FLOOR_THEMES[3];
    const bossPig = SEAL_COURT_INLAY_PIGMENTS.boss;
    const sanctPig = SEAL_COURT_INLAY_PIGMENTS.sanctuary;

    // Case A: Read #1 returns NaN on x, Read #2 returns 2 (boss anchor!)
    let nanXReads = 0;
    const nanThenBoss: Record<string, unknown> = {
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'boss',
      hasLantern: false,
      isCorridor: false,
    };
    Object.defineProperty(nanThenBoss, 'x', {
      enumerable: true,
      get(): number {
        nanXReads += 1;
        return nanXReads === 1 ? Number.NaN : 2;
      },
    });
    const plainTarget = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const sharedNanCells: readonly DungeonRenderCell[] = [
      nanThenBoss as unknown as DungeonRenderCell,
      plainTarget,
    ];

    const recNan = createRecorder();
    drawSealCourtCadenceOverlay(
      recNan.ctx,
      sharedNanCells,
      0,
      0,
      TILE_SIZE,
      theme3,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      sharedNanCells,
    );
    expect(recNan.getSaveDepth()).toBe(0);
    expect(nanXReads, 'allCells === visibleWalkableCells must read x strictly 1x (0 Step 0b re-read)').toBe(1);
    expect(
      recNan.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
      'Read #1 NaN entry must NOT resurrect phantom boss framing in Step 0b',
    ).toHaveLength(0);

    // Case B: Read #1 throws on x, Read #2 returns 2 (sanctuary anchor!)
    let throwXReads = 0;
    const throwThenSanct: Record<string, unknown> = {
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'sanctuary',
      hasLantern: false,
      isCorridor: false,
    };
    Object.defineProperty(throwThenSanct, 'x', {
      enumerable: true,
      get(): number {
        throwXReads += 1;
        if (throwXReads === 1) {
          throw new Error('read-1-boom');
        }
        return 2;
      },
    });
    const sharedThrowCells: readonly DungeonRenderCell[] = [
      throwThenSanct as unknown as DungeonRenderCell,
      plainTarget,
    ];

    const recThrow = createRecorder();
    drawSealCourtCadenceOverlay(
      recThrow.ctx,
      sharedThrowCells,
      0,
      0,
      TILE_SIZE,
      theme3,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      sharedThrowCells,
    );
    expect(recThrow.getSaveDepth()).toBe(0);
    expect(throwXReads, 'allCells === visibleWalkableCells must read throwing x strictly 1x').toBe(1);
    expect(
      recThrow.ops.filter((o) => o.style === sanctPig.apron || o.style === sanctPig.rail),
      'Read #1 throwing entry must NOT resurrect phantom sanctuary framing in Step 0b',
    ).toHaveLength(0);

    // Positive control: healthy shared array [boss(2,2), plain(3,2)] passed as both args STILL frames (3,2) with 1x reads!
    const healthyBossSpy = makeSpyCell(2, 2, { walkable: true, fog: 'visible', marker: 'boss' });
    const sharedHealthy: readonly DungeonRenderCell[] = [healthyBossSpy.cell, plainTarget];
    const recCtrl = createRecorder();
    drawSealCourtCadenceOverlay(
      recCtrl.ctx,
      sharedHealthy,
      0,
      0,
      TILE_SIZE,
      theme3,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      sharedHealthy,
    );
    expect(healthyBossSpy.counts.x).toBe(1);
    expect(healthyBossSpy.counts.fog).toBe(1);
    expect(
      recCtrl.ops.filter((o) => o.style === bossPig.apron).length,
      'healthy shared array still frames (3,2) via standalone dedup map',
    ).toBeGreaterThanOrEqual(1);
  });
});

// =============================================================================
// 3. [WORLD-AUD-56.3][P1] Standalone Stale `gridCells` Overridden by
//    `visibleWalkableCells` Hidden/Unwalkable/Throwing Tombstones
// =============================================================================

describe('[WORLD-AUD-56.3][P1] Standalone stale gridCells overridden by visibleWalkableCells hidden tombstones', () => {
  it('3a. 3F Ambient (collectSealCourtVisiblePatrolLanterns) honors visibleWalkableCells hidden/unwalkable/throwing tombstones over stale gridCells[2,2]', () => {
    const theme3 = FLOOR_THEMES[3];
    const gridW = 6;
    const gridH = 6;

    const throwingTomb = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        throw new Error('tombstone-fog-boom');
      },
    } as unknown as DungeonRenderCell;

    const tombstones: readonly { readonly label: string; readonly cell: DungeonRenderCell }[] = [
      { label: 'hidden wall tombstone', cell: makeCell(2, 2, { fog: 'hidden', walkable: false }) },
      { label: 'hidden floor tombstone', cell: makeCell(2, 2, { fog: 'hidden', walkable: true }) },
      { label: 'visible wall tombstone', cell: makeCell(2, 2, { fog: 'visible', walkable: false }) },
      { label: 'throwing fog tombstone', cell: throwingTomb },
    ];

    // Odd-parity flank (3,2): 3+2=5 -> never an even-parity bare plinth! Only emits verdigris rune if patrol at (2,2) leaks!
    const flank32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });

    for (const tc of tombstones) {
      const staleGridSpy = makeSpyCell(2, 2, { walkable: true, fog: 'visible', marker: 'none' });
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(gridW * gridH).fill(undefined);
      gridCells[2 * gridW + 2] = staleGridSpy.cell;
      gridCells[2 * gridW + 3] = flank32;

      for (const patrolX of [2, 2.2] as const) {
        staleGridSpy.resetCounts();
        const rec = createRecorder();
        drawSealCourtAmbientOverlay(
          rec.ctx,
          [tc.cell, flank32],
          0,
          0,
          TILE_SIZE,
          theme3,
          0.8,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          [{ x: patrolX, y: 2, lightRadius: 3 }],
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA),
          `3F Ambient (${tc.label}, patrolX=${patrolX}): must emit 0 runes on odd-parity flank (3,2)`,
        ).toHaveLength(0);
        expect(
          staleGridSpy.counts.fog,
          `3F Ambient (${tc.label}, patrolX=${patrolX}): tombstoned stale gridCells[2,2] incurs 0 fog reads`,
        ).toBe(0);
      }
    }
  });

  it('3b. 3F Cadence (drawSealCourtCadenceOverlay) honors non-identical hidden/unwalkable/throwing tombstones in visibleWalkableCells over stale gridCells (both direct cache & >65536 large-grid map)', () => {
    const theme3 = FLOOR_THEMES[3];
    const bossPig = SEAL_COURT_INLAY_PIGMENTS.boss;
    const plain32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });

    const throwingTomb = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'boss' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        throw new Error('cadence-tomb-boom');
      },
    } as unknown as DungeonRenderCell;

    const tombstones: readonly { readonly label: string; readonly cell: DungeonRenderCell }[] = [
      { label: 'hidden wall', cell: makeCell(2, 2, { fog: 'hidden', walkable: false }) },
      { label: 'hidden floor', cell: makeCell(2, 2, { fog: 'hidden', walkable: true }) },
      { label: 'visible wall', cell: makeCell(2, 2, { fog: 'visible', walkable: false }) },
      { label: 'explored plain', cell: makeCell(2, 2, { fog: 'explored', walkable: true, marker: 'none' }) },
      { label: 'throwing fog', cell: throwingTomb },
    ];

    for (const [gridLabel, gridW, gridH] of [
      ['small direct grid', 6, 6],
      ['large map-fallback grid (>65536)', 257, 257],
    ] as const) {
      for (const tc of tombstones) {
        const staleBossSpy = makeSpyCell(2, 2, {
          walkable: true,
          fog: 'visible',
          marker: 'boss',
          isCorridor: false,
        });
        const gridCells: Array<DungeonRenderCell | undefined> = new Array<
          DungeonRenderCell | undefined
        >(gridW * gridH);
        gridCells[2 * gridW + 2] = staleBossSpy.cell;
        gridCells[2 * gridW + 3] = plain32;

        const rec = createRecorder();
        drawSealCourtCadenceOverlay(
          rec.ctx,
          [plain32, tc.cell],
          0,
          0,
          TILE_SIZE,
          theme3,
          0.5,
          undefined,
          undefined,
          VIEWPORT.width,
          VIEWPORT.height,
          undefined,
          [{ x: 2, y: 2, lightRadius: 3 }],
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
          `3F Cadence ${gridLabel} (${tc.label}): must leak 0 boss framing inlays onto (3,2)`,
        ).toHaveLength(0);
        expect(
          staleBossSpy.counts.fog,
          `3F Cadence ${gridLabel} (${tc.label}): stale gridCells[2,2] incurs 0 fog reads`,
        ).toBe(0);
      }
    }
  });

  it('3c. 2F/4F/5F Chamber Framing (drawSpecialRoomChamberFramingOverlay) honors non-identical hidden/unwalkable/throwing tombstones in visibleWalkableCells over stale gridCells (small & large grid)', () => {
    const plain32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });

    const throwingTomb = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'boss' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        throw new Error('framing-tomb-boom');
      },
    } as unknown as DungeonRenderCell;

    const tombstones: readonly { readonly label: string; readonly cell: DungeonRenderCell }[] = [
      { label: 'hidden wall', cell: makeCell(2, 2, { fog: 'hidden', walkable: false }) },
      { label: 'hidden floor', cell: makeCell(2, 2, { fog: 'hidden', walkable: true }) },
      { label: 'visible wall', cell: makeCell(2, 2, { fog: 'visible', walkable: false }) },
      { label: 'explored plain', cell: makeCell(2, 2, { fog: 'explored', walkable: true, marker: 'none' }) },
      { label: 'throwing fog', cell: throwingTomb },
    ];

    for (const floor of [2, 4, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
      for (const [gridLabel, gridW, gridH] of [
        ['small direct grid', 6, 6],
        ['large map-fallback grid (>65536)', 257, 257],
      ] as const) {
        for (const tc of tombstones) {
          const staleBossSpy = makeSpyCell(2, 2, {
            walkable: true,
            fog: 'visible',
            marker: 'boss',
            isCorridor: false,
          });
          const gridCells: Array<DungeonRenderCell | undefined> = new Array<
            DungeonRenderCell | undefined
          >(gridW * gridH);
          gridCells[2 * gridW + 2] = staleBossSpy.cell;
          gridCells[2 * gridW + 3] = plain32;

          const rec = createRecorder();
          drawSpecialRoomChamberFramingOverlay(
            rec.ctx,
            [plain32, tc.cell],
            0,
            0,
            TILE_SIZE,
            theme,
            0.5,
            VIEWPORT.width,
            VIEWPORT.height,
            gridCells,
            gridW,
            gridH,
          );
          expect(rec.getSaveDepth()).toBe(0);
          expect(
            rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
            `F${floor} Chamber Framing ${gridLabel} (${tc.label}): must leak 0 boss framing onto (3,2)`,
          ).toHaveLength(0);
          expect(
            staleBossSpy.counts.fog,
            `F${floor} Chamber Framing ${gridLabel} (${tc.label}): stale gridCells[2,2] incurs 0 fog reads`,
          ).toBe(0);
        }
      }
    }
  });
});

// =============================================================================
// 4. [WORLD-AUD-56.4][P1] Exact-Coord Target-Cell Dedup Key Across All 4 Tables
// =============================================================================

describe('[WORLD-AUD-56.4][P1] Exact-coord target-cell dedup blocks trailing fractional hidden/plain entries from erasing valid integer visible cells', () => {
  it('4a. buildOverlayLastWinsVisibleCells (3F Ambient / 2F Mist / 5F Bell Resonance / 1F Hearth Glow / 1F Lantern Motes) preserves integer (2,2) despite trailing fractional hidden (2.2,2) and keeps visibleExactMap in sync', () => {
    const trailingHiddenFrac = makeCell(2.2, 2, { fog: 'hidden', walkable: false });
    const trailingPlainFrac = makeCell(2.2, 2, { fog: 'visible', walkable: true, marker: 'none' });

    // 3F Ambient:
    // (i) Integer altar (2,2) + trailing fractional hidden/plain (2.2,2) STILL emits rune on (2,2)
    // (ii) Patrol lantern at (2,2) + odd-parity flank (3,2) + trailing hidden (2.2,2) & (3.2,2)
    //      keeps visibleExactMap & effectiveCells 100% synchronized (0 split-brain!)
    for (const [label, trailing] of [
      ['trailing hidden (2.2,2)', trailingHiddenFrac],
      ['trailing plain (2.2,2)', trailingPlainFrac],
    ] as const) {
      const rec3Altar = createRecorder();
      drawSealCourtAmbientOverlay(
        rec3Altar.ctx,
        [makeCell(2, 2, { marker: 'altar' }), trailing],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.8,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(
        rec3Altar.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
        `3F Ambient altar (${label}): integer altar (2,2) must NOT be erased`,
      ).toBe(1);

      const rec3Patrol = createRecorder();
      drawSealCourtAmbientOverlay(
        rec3Patrol.ctx,
        [
          makeCell(2, 2, { marker: 'none' }),
          trailing,
          makeCell(3, 2, { marker: 'none' }),
          makeCell(3.2, 2, { fog: 'hidden', walkable: false }),
        ],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.8,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [{ x: 2, y: 2, lightRadius: 3 }],
      );
      expect(
        rec3Patrol.ops.filter((o) => o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
        `3F Ambient patrol (${label}): visibleExactMap & effectiveCells stay synchronized on flank (3,2)`,
      ).toBe(1);
    }

    // 2F Mist: integer sanctuary (2,2) + trailing hidden (2.2,2) STILL emits mist ribbon
    const rec2 = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      rec2.ctx,
      [makeCell(2, 2, { marker: 'sanctuary' }), trailingHiddenFrac],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(
      rec2.ops.filter((o) => o.style === STELE_MIST_RIBBON_PIGMENT).length,
      '2F Mist: trailing hidden (2.2,2) must NOT erase integer sanctuary (2,2)',
    ).toBeGreaterThan(0);

    // 5F Bell Resonance: integer altar (2,2) + trailing hidden (2.2,2) STILL emits resonance strokes
    const rec5 = createRecorder();
    drawBellGalleryResonanceOverlay(
      rec5.ctx,
      [makeCell(2, 2, { marker: 'altar' }), trailingHiddenFrac],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(
      rec5.ops.filter((o) => o.op === 'stroke').length,
      '5F Bell Resonance: trailing hidden (2.2,2) must NOT erase integer altar (2,2)',
    ).toBeGreaterThan(0);

    // 1F Hearth Glow: integer lantern (2,2) + trailing hidden/plain (2.2,2) STILL emits hearth glow
    for (const trailing of [trailingHiddenFrac, trailingPlainFrac]) {
      const rec1H = createRecorder();
      drawCourtyardHearthGlowOverlay(
        rec1H.ctx,
        [makeCell(2, 2, { hasLantern: true }), trailing],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.9,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(
        rec1H.ops.filter((o) => o.style === COURTYARD_HEARTH_AMBER_WASH).length,
        '1F Hearth Glow: trailing fractional (2.2,2) must NOT erase integer lantern (2,2)',
      ).toBe(1);
    }

    // 1F Lantern Motes: integer lantern (2,2) + trailing hidden/plain (2.2,2) STILL emits motes
    for (const trailing of [trailingHiddenFrac, trailingPlainFrac]) {
      const rec1M = createRecorder();
      drawCourtyardLanternMotesOverlay(
        rec1M.ctx,
        [makeCell(2, 2, { hasLantern: true }), trailing],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[1],
        0.9,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(
        rec1M.ops.filter((o) => o.op === 'fill').length,
        '1F Lantern Motes: trailing fractional (2.2,2) must NOT erase integer lantern (2,2)',
      ).toBeGreaterThan(0);
    }
  });

  it('4b. 3F Cadence, 2F/4F/5F Chamber Framing, and 5F Bell Nodal Resonance preserve integer (2,2)/(3,2) despite trailing fractional hidden/plain entries, while still tombstoning exact (-0 vs 0) duplicates', () => {
    const trailingHidden22 = makeCell(2.2, 2, { fog: 'hidden', walkable: false });
    const trailingHidden32 = makeCell(3.2, 2, { fog: 'hidden', walkable: false });

    // 3F Cadence bezel on (2,2) + vault framing on (3,2)
    const recCad = createRecorder();
    drawSealCourtCadenceOverlay(
      recCad.ctx,
      [
        makeCell(2, 2, { marker: 'vault', hasLantern: true }),
        trailingHidden22,
        makeCell(3, 2, { marker: 'none' }),
        trailingHidden32,
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(
      recCad.ops.filter((o) => o.style === SEAL_COURT_CADENCE_FILLET).length,
      '3F Cadence: trailing hidden (2.2,2) must NOT erase integer (2,2) cadence bezel',
    ).toBe(1);
    expect(
      recCad.ops.filter((o) => o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron).length,
      '3F Cadence: trailing hidden (3.2,2) must NOT erase integer (3,2) vault framing target',
    ).toBe(1);

    // 2F/4F/5F Chamber Framing on target (3,2) next to vault (2,2)
    for (const floor of [2, 4, 5] as const) {
      const recFrm = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        recFrm.ctx,
        [
          makeCell(2, 2, { marker: 'vault' }),
          trailingHidden22,
          makeCell(3, 2, { marker: 'none' }),
          trailingHidden32,
        ],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[floor],
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(
        recFrm.ops.filter((o) => o.style === CHAMBER_FRAMING_PIGMENTS[floor].vault.apron).length,
        `F${floor} Chamber Framing: trailing hidden (2.2,2)/(3.2,2) must NOT erase integer vault/target`,
      ).toBe(1);
    }

    // 5F Bell Nodal Resonance on integer lantern (2,2) + trailing hidden (2.2,2)
    const recNodal = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      recNodal.ctx,
      [makeCell(2, 2, { hasLantern: true }), trailingHidden22],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(
      recNodal.ops.filter((o) => o.style === BELL_NODAL_CHIME_FILIGREE).length,
      '5F Bell Nodal: trailing hidden (2.2,2) must NOT erase integer lantern (2,2)',
    ).toBe(1);

    // Exact -0 vs +0 normalization: [(-0,2) visible, (0,2) hidden] tombstones (0,2) across all 4 tables!
    const negZeroVisLantern = makeCell(-0, 2, { hasLantern: true, marker: 'altar' });
    const posZeroHidden = makeCell(0, 2, { fog: 'hidden', walkable: false });

    const r3a = createRecorder();
    drawSealCourtAmbientOverlay(r3a.ctx, [negZeroVisLantern, posZeroHidden], 0, 0, TILE_SIZE, FLOOR_THEMES[3], 0.8, undefined, undefined, VIEWPORT.width, VIEWPORT.height);
    expect(r3a.ops).toHaveLength(0);

    const r3c = createRecorder();
    drawSealCourtCadenceOverlay(r3c.ctx, [negZeroVisLantern, posZeroHidden], 0, 0, TILE_SIZE, FLOOR_THEMES[3], 0.5, undefined, undefined, VIEWPORT.width, VIEWPORT.height);
    expect(r3c.ops).toHaveLength(0);

    const r5n = createRecorder();
    drawBellGalleryNodalResonanceOverlay(r5n.ctx, [negZeroVisLantern, posZeroHidden], 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.5, undefined, undefined, VIEWPORT.width, VIEWPORT.height);
    expect(r5n.ops).toHaveLength(0);

    const r2f = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      r2f.ctx,
      [makeCell(1, 2, { marker: 'vault' }), makeCell(-0, 2, { marker: 'none' }), posZeroHidden],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
    );
    expect(r2f.ops).toHaveLength(0);
  });
});

// =============================================================================
// 5. [WORLD-AUD-56.5][P2] Fail-Closed Viewport Bounds & Single-Axis Culling in
//    2F Mist, 5F Bell Resonance, and 1F Lantern Motes (+ Mid-Draw Throw Cleanup)
// =============================================================================

describe('[WORLD-AUD-56.5][P2] Fail-closed viewport bounds (<= 0 | NaN | Infinity) & single-axis culling in 2F Mist, 5F Bell Resonance, and 1F Lantern Motes', () => {
  it('5a. emits 0 ops on invalid viewportWidth or viewportHeight (0, -0, -1, NaN, +/-Infinity, non-number) across all 3 overlays', () => {
    const invalidDims: readonly unknown[] = [
      0,
      -0,
      -1,
      -240,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '640',
      null,
    ];

    const mistCells = [makeCell(1, 1, { marker: 'sanctuary' })];
    const bellCells = [makeCell(1, 1, { marker: 'altar' })];
    const moteCells = [makeCell(1, 1, { hasLantern: true })];

    for (const bad of invalidDims) {
      const badNum = bad as number;

      // Bad width, valid height OR undefined height
      for (const okH of [480, undefined] as const) {
        const rMist = createRecorder();
        drawSteleCloisterMistDriftOverlay(rMist.ctx, mistCells, 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, 1, 1, badNum, okH);
        expect(rMist.ops, `2F Mist bad vpW=${String(bad)} vpH=${String(okH)}`).toHaveLength(0);
        expect(rMist.getSaveDepth()).toBe(0);

        const rBell = createRecorder();
        drawBellGalleryResonanceOverlay(rBell.ctx, bellCells, 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, 1, 1, badNum, okH);
        expect(rBell.ops, `5F Bell bad vpW=${String(bad)} vpH=${String(okH)}`).toHaveLength(0);
        expect(rBell.getSaveDepth()).toBe(0);

        const rMotes = createRecorder();
        drawCourtyardLanternMotesOverlay(rMotes.ctx, moteCells, 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, 1, 1, badNum, okH);
        expect(rMotes.ops, `1F Motes bad vpW=${String(bad)} vpH=${String(okH)}`).toHaveLength(0);
        expect(rMotes.getSaveDepth()).toBe(0);
      }

      // Valid width OR undefined width, bad height
      for (const okW of [640, undefined] as const) {
        const rMist = createRecorder();
        drawSteleCloisterMistDriftOverlay(rMist.ctx, mistCells, 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, 1, 1, okW, badNum);
        expect(rMist.ops, `2F Mist vpW=${String(okW)} bad vpH=${String(bad)}`).toHaveLength(0);
        expect(rMist.getSaveDepth()).toBe(0);

        const rBell = createRecorder();
        drawBellGalleryResonanceOverlay(rBell.ctx, bellCells, 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, 1, 1, okW, badNum);
        expect(rBell.ops, `5F Bell vpW=${String(okW)} bad vpH=${String(bad)}`).toHaveLength(0);
        expect(rBell.getSaveDepth()).toBe(0);

        const rMotes = createRecorder();
        drawCourtyardLanternMotesOverlay(rMotes.ctx, moteCells, 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, 1, 1, okW, badNum);
        expect(rMotes.ops, `1F Motes vpW=${String(okW)} bad vpH=${String(bad)}`).toHaveLength(0);
        expect(rMotes.getSaveDepth()).toBe(0);
      }
    }
  });

  it('5b. supports independent single-axis culling (vpW only / vpH only) and recovers cleanly after mid-draw throws across all 3 overlays', () => {
    const drawOpsCount = (ops: readonly RecordedOp[]): number =>
      ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length;

    // 2F Mist single-axis X (vpW=96, vpH=undefined): (0,10) draws; (5,0) culled!
    const mistXIn = createRecorder();
    drawSteleCloisterMistDriftOverlay(mistXIn.ctx, [makeCell(0, 10, { marker: 'sanctuary' })], 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, undefined, undefined, 96, undefined);
    expect(drawOpsCount(mistXIn.ops), '2F Mist vpW=96 only: (0,10) must draw').toBeGreaterThan(0);

    const mistXOut = createRecorder();
    drawSteleCloisterMistDriftOverlay(mistXOut.ctx, [makeCell(5, 0, { marker: 'sanctuary' })], 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, undefined, undefined, 96, undefined);
    expect(drawOpsCount(mistXOut.ops), '2F Mist vpW=96 only: (5,0) must be culled').toBe(0);

    // 2F Mist single-axis Y (vpW=undefined, vpH=96): (10,0) draws; (0,5) culled!
    const mistYIn = createRecorder();
    drawSteleCloisterMistDriftOverlay(mistYIn.ctx, [makeCell(10, 0, { marker: 'sanctuary' })], 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, undefined, undefined, undefined, 96);
    expect(drawOpsCount(mistYIn.ops), '2F Mist vpH=96 only: (10,0) must draw').toBeGreaterThan(0);

    const mistYOut = createRecorder();
    drawSteleCloisterMistDriftOverlay(mistYOut.ctx, [makeCell(0, 5, { marker: 'sanctuary' })], 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, undefined, undefined, undefined, 96);
    expect(drawOpsCount(mistYOut.ops), '2F Mist vpH=96 only: (0,5) must be culled').toBe(0);

    // 5F Bell Resonance single-axis X & Y
    const bellXIn = createRecorder();
    drawBellGalleryResonanceOverlay(bellXIn.ctx, [makeCell(0, 10, { marker: 'altar' })], 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, undefined, undefined, 96, undefined);
    expect(drawOpsCount(bellXIn.ops), '5F Bell vpW=96 only: (0,10) must draw').toBeGreaterThan(0);

    const bellXOut = createRecorder();
    drawBellGalleryResonanceOverlay(bellXOut.ctx, [makeCell(5, 0, { marker: 'altar' })], 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, undefined, undefined, 96, undefined);
    expect(drawOpsCount(bellXOut.ops), '5F Bell vpW=96 only: (5,0) must be culled').toBe(0);

    const bellYIn = createRecorder();
    drawBellGalleryResonanceOverlay(bellYIn.ctx, [makeCell(10, 0, { marker: 'altar' })], 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, undefined, undefined, undefined, 96);
    expect(drawOpsCount(bellYIn.ops), '5F Bell vpH=96 only: (10,0) must draw').toBeGreaterThan(0);

    const bellYOut = createRecorder();
    drawBellGalleryResonanceOverlay(bellYOut.ctx, [makeCell(0, 5, { marker: 'altar' })], 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, undefined, undefined, undefined, 96);
    expect(drawOpsCount(bellYOut.ops), '5F Bell vpH=96 only: (0,5) must be culled').toBe(0);

    // 1F Lantern Motes single-axis X & Y
    const moteXIn = createRecorder();
    drawCourtyardLanternMotesOverlay(moteXIn.ctx, [makeCell(0, 10, { hasLantern: true })], 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, undefined, undefined, 96, undefined);
    expect(drawOpsCount(moteXIn.ops), '1F Motes vpW=96 only: (0,10) must draw').toBeGreaterThan(0);

    const moteXOut = createRecorder();
    drawCourtyardLanternMotesOverlay(moteXOut.ctx, [makeCell(5, 0, { hasLantern: true })], 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, undefined, undefined, 96, undefined);
    expect(drawOpsCount(moteXOut.ops), '1F Motes vpW=96 only: (5,0) must be culled').toBe(0);

    const moteYIn = createRecorder();
    drawCourtyardLanternMotesOverlay(moteYIn.ctx, [makeCell(10, 0, { hasLantern: true })], 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, undefined, undefined, undefined, 96);
    expect(drawOpsCount(moteYIn.ops), '1F Motes vpH=96 only: (10,0) must draw').toBeGreaterThan(0);

    const moteYOut = createRecorder();
    drawCourtyardLanternMotesOverlay(moteYOut.ctx, [makeCell(0, 5, { hasLantern: true })], 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, undefined, undefined, undefined, 96);
    expect(drawOpsCount(moteYOut.ops), '1F Motes vpH=96 only: (0,5) must be culled').toBe(0);

    // Mid-draw throw cleanup: saveDepth === 0, alpha restored, scratch buffers clean for next draw
    for (const [label, fn] of [
      [
        '2F Mist',
        (ctx: CanvasRenderingContext2D) =>
          drawSteleCloisterMistDriftOverlay(ctx, [makeCell(1, 1, { marker: 'sanctuary' })], 0, 0, TILE_SIZE, FLOOR_THEMES[2], 0.8, 1, 1, 480, 360),
      ],
      [
        '5F Bell',
        (ctx: CanvasRenderingContext2D) =>
          drawBellGalleryResonanceOverlay(ctx, [makeCell(1, 1, { marker: 'altar' })], 0, 0, TILE_SIZE, FLOOR_THEMES[5], 0.8, 1, 1, 480, 360),
      ],
      [
        '1F Motes',
        (ctx: CanvasRenderingContext2D) =>
          drawCourtyardLanternMotesOverlay(ctx, [makeCell(1, 1, { hasLantern: true })], 0, 0, TILE_SIZE, FLOOR_THEMES[1], 0.9, 1, 1, 480, 360),
      ],
    ] as const) {
      const throwRec = createRecorder({ throwOnAnyFillOrStroke: true, initialAlpha: 0.75 });
      expect(() => fn(throwRec.ctx), `${label} throw propagates`).toThrow();
      expect(throwRec.getSaveDepth(), `${label} saveDepth restored on throw`).toBe(0);
      expect(throwRec.getAlpha(), `${label} alpha restored on throw`).toBeCloseTo(0.75, 6);

      const cleanRec = createRecorder();
      expect(() => fn(cleanRec.ctx), `${label} clean draw succeeds after throw`).not.toThrow();
      expect(drawOpsCount(cleanRec.ops), `${label} emits draws after throw`).toBeGreaterThan(0);
      expect(cleanRec.getSaveDepth()).toBe(0);
    }

    releaseTileFloorCache();
  });
});

// =============================================================================
// 5B. [C208H-R1-1..3][P1] Red Team R1 Regression Locks
// =============================================================================

describe('[C208H-R1-1..3][P1] Red Team R1 regression locks (non-grid tombstones, patrol grid identity, fractional exactMap sync)', () => {
  it('R1-1a. [C208H-R1-1] Repro A: stray non-grid explored boss over real wall leaks 0 boss framing on BOTH 6x6 & 257x257 across 3F Cadence and 2F/4F/5F Chamber Framing', () => {
    const cand33 = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const trueWall43 = makeCell(4, 3, { walkable: false, fog: 'visible', marker: 'none' });
    const strayExploredBoss43 = makeCell(4, 3, {
      walkable: true,
      fog: 'explored',
      marker: 'boss',
      isCorridor: false,
    });

    for (const [gridLabel, gridW, gridH] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(gridW * gridH);
      gridCells[3 * gridW + 3] = cand33;
      gridCells[3 * gridW + 4] = trueWall43;

      // 3F Cadence
      const bossPig3 = SEAL_COURT_INLAY_PIGMENTS.boss;
      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        [cand33, strayExploredBoss43],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        undefined,
        undefined,
        gridCells,
        gridW,
        gridH,
      );
      expect(rec3.getSaveDepth()).toBe(0);
      expect(
        rec3.ops.filter((o) => o.style === bossPig3.apron || o.style === bossPig3.rail),
        `3F Cadence ${gridLabel} Repro A: stray non-grid explored boss(4,3) over real wall must leak 0 boss framing`,
      ).toHaveLength(0);

      // 2F/4F/5F Chamber Framing
      for (const floor of [2, 4, 5] as const) {
        const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [cand33, strayExploredBoss43],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
          `F${floor} Chamber Framing ${gridLabel} Repro A: stray non-grid explored boss(4,3) over real wall must leak 0 boss framing`,
        ).toHaveLength(0);
      }
    }
  });

  it('R1-1b. [C208H-R1-1] Repro B: stray non-grid explored plain over solid walls never punches through to diagonal boss on BOTH 6x6 & 257x257 across 3F Cadence and 2F/4F/5F Chamber Framing', () => {
    const cand33 = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const wall43 = makeCell(4, 3, { walkable: false, fog: 'visible', marker: 'none' });
    const wall32 = makeCell(3, 2, { walkable: false, fog: 'visible', marker: 'none' });
    const diagBoss42 = makeCell(4, 2, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });
    const strayExploredPlain43 = makeCell(4, 3, {
      walkable: true,
      fog: 'explored',
      marker: 'none',
      isCorridor: false,
    });

    for (const [gridLabel, gridW, gridH] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(gridW * gridH);
      gridCells[3 * gridW + 3] = cand33;
      gridCells[3 * gridW + 4] = wall43;
      gridCells[2 * gridW + 3] = wall32;
      gridCells[2 * gridW + 4] = diagBoss42;

      // 3F Cadence
      const bossPig3 = SEAL_COURT_INLAY_PIGMENTS.boss;
      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        [cand33, strayExploredPlain43],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        undefined,
        undefined,
        gridCells,
        gridW,
        gridH,
      );
      expect(rec3.getSaveDepth()).toBe(0);
      expect(
        rec3.ops.filter((o) => o.style === bossPig3.apron || o.style === bossPig3.rail),
        `3F Cadence ${gridLabel} Repro B: stray non-grid explored plain(4,3) must NOT punch through walls to diagonal boss(4,2)`,
      ).toHaveLength(0);

      // 2F/4F/5F Chamber Framing
      for (const floor of [2, 4, 5] as const) {
        const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [cand33, strayExploredPlain43],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
          `F${floor} Chamber Framing ${gridLabel} Repro B: stray non-grid explored plain(4,3) must NOT punch through walls to diagonal boss(4,2)`,
        ).toHaveLength(0);
      }
    }
  });

  it('R1-1c. [C208H-R1-1] Repro C: [hiddenTomb(4,3), strayVisibleBoss(4,3)] over real wall keeps slot tombstoned (0 boss framing) on BOTH 6x6 & 257x257 across 3F Cadence and 2F/4F/5F Chamber Framing', () => {
    const cand33 = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const trueWall43 = makeCell(4, 3, { walkable: false, fog: 'visible', marker: 'none' });
    const hiddenTomb43 = makeCell(4, 3, { walkable: false, fog: 'hidden', marker: 'none' });
    const strayVisibleBoss43 = makeCell(4, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'boss',
      isCorridor: false,
    });

    for (const [gridLabel, gridW, gridH] of [
      ['6x6 direct grid', 6, 6],
      ['257x257 map-fallback grid', 257, 257],
    ] as const) {
      const gridCells: Array<DungeonRenderCell | undefined> = new Array<
        DungeonRenderCell | undefined
      >(gridW * gridH);
      gridCells[3 * gridW + 3] = cand33;
      gridCells[3 * gridW + 4] = trueWall43;

      // 3F Cadence
      const bossPig3 = SEAL_COURT_INLAY_PIGMENTS.boss;
      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        [cand33, hiddenTomb43, strayVisibleBoss43],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[3],
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        undefined,
        undefined,
        gridCells,
        gridW,
        gridH,
      );
      expect(rec3.getSaveDepth()).toBe(0);
      expect(
        rec3.ops.filter((o) => o.style === bossPig3.apron || o.style === bossPig3.rail),
        `3F Cadence ${gridLabel} Repro C: trailing stray visible boss(4,3) after hiddenTomb(4,3) must NOT overwrite tombstone over real wall`,
      ).toHaveLength(0);

      // 2F/4F/5F Chamber Framing
      for (const floor of [2, 4, 5] as const) {
        const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          [cand33, hiddenTomb43, strayVisibleBoss43],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          gridCells,
          gridW,
          gridH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(
          rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
          `F${floor} Chamber Framing ${gridLabel} Repro C: trailing stray visible boss(4,3) after hiddenTomb(4,3) must NOT overwrite tombstone over real wall`,
        ).toHaveLength(0);
      }
    }
  });

  it('R1-2. [C208H-R1-2] 3F Ambient collectSealCourtVisiblePatrolLanterns rejects integer & fractional stray visible floor over real hidden wall in gridCells while preserving single-read grid identity fast-path', () => {
    const theme3 = FLOOR_THEMES[3];
    const gridW = 6;
    const gridH = 6;
    const flank32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const hiddenWall22 = makeCell(2, 2, { walkable: false, fog: 'hidden', marker: 'none' });
    const flank32VerdigrisOps = (ops: readonly RecordedOp[]): RecordedOp[] =>
      ops.filter(
        (o) =>
          o.style === SEAL_COURT_VERDIGRIS_PATINA &&
          o.bounds !== null &&
          o.bounds.cx >= 3 * TILE_SIZE &&
          o.bounds.cx <= 4 * TILE_SIZE &&
          o.bounds.cy >= 2 * TILE_SIZE &&
          o.bounds.cy <= 3 * TILE_SIZE,
      );

    const wallGrid: Array<DungeonRenderCell | undefined> = new Array<
      DungeonRenderCell | undefined
    >(gridW * gridH).fill(undefined);
    wallGrid[2 * gridW + 2] = hiddenWall22;
    wallGrid[2 * gridW + 3] = flank32;

    // Case A: integer stray visible floor (2,2) over real hidden wall in gridCells[2,2]
    const recInt = createRecorder();
    drawSealCourtAmbientOverlay(
      recInt.ctx,
      [makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'none' }), flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2, y: 2, lightRadius: 3 }],
      wallGrid,
      gridW,
      gridH,
    );
    expect(recInt.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(recInt.ops),
      'R1-2 integer stray visible(2,2) must NOT override real hidden wall in gridCells[2,2]',
    ).toHaveLength(0);

    // Case B: fractional stray visible floor (2.2,2) over real hidden wall in gridCells[2,2]
    const recFrac = createRecorder();
    drawSealCourtAmbientOverlay(
      recFrac.ctx,
      [makeCell(2.2, 2, { walkable: true, fog: 'visible', marker: 'none' }), flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2.2, y: 2, lightRadius: 3 }],
      wallGrid,
      gridW,
      gridH,
    );
    expect(recFrac.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(recFrac.ops),
      'R1-2 fractional stray visible(2.2,2) must NOT override real hidden wall in gridCells[2,2]',
    ).toHaveLength(0);

    // Case C: [hiddenTomb(2,2), strayVisible(2,2)] over real hidden wall in gridCells[2,2]
    const recSeq = createRecorder();
    drawSealCourtAmbientOverlay(
      recSeq.ctx,
      [
        makeCell(2, 2, { walkable: false, fog: 'hidden', marker: 'none' }),
        makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'none' }),
        flank32,
      ],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2, y: 2, lightRadius: 3 }],
      wallGrid,
      gridW,
      gridH,
    );
    expect(recSeq.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(recSeq.ops),
      'R1-2 [hiddenTomb, strayVisible] must NOT override real hidden wall in gridCells[2,2]',
    ).toHaveLength(0);

    // Positive control: identical grid cell still accepted (0 extra fog reads inside patrol collector)
    // and non-identical visible grid cell falls through to authoritative gridCells[2,2]
    const realFloorSpy = makeSpyCell(2, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const healthyGrid: Array<DungeonRenderCell | undefined> = new Array<
      DungeonRenderCell | undefined
    >(gridW * gridH).fill(undefined);
    healthyGrid[2 * gridW + 2] = realFloorSpy.cell;
    healthyGrid[2 * gridW + 3] = flank32;

    const recCtrl = createRecorder();
    drawSealCourtAmbientOverlay(
      recCtrl.ctx,
      [realFloorSpy.cell, flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2, y: 2, lightRadius: 3 }],
      healthyGrid,
      gridW,
      gridH,
    );
    expect(recCtrl.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(recCtrl.ops).length,
      'R1-2 positive control: authoritative gridCells[2,2] === visCell accepts patrol and frames flank (3,2)',
    ).toBe(1);
    const identicalGridFogReads = realFloorSpy.counts.fog;

    // Compare against same visibleWalkableCells with a distinct visible gridCell in healthyGrid[2,2]:
    // identical gridCell fast-path must NOT incur any extra fog read in collectSealCourtVisiblePatrolLanterns!
    const distinctGridSpy = makeSpyCell(2, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const distinctGrid: Array<DungeonRenderCell | undefined> = new Array<
      DungeonRenderCell | undefined
    >(gridW * gridH).fill(undefined);
    distinctGrid[2 * gridW + 2] = distinctGridSpy.cell;
    distinctGrid[2 * gridW + 3] = flank32;
    realFloorSpy.resetCounts();

    const recDistinct = createRecorder();
    drawSealCourtAmbientOverlay(
      recDistinct.ctx,
      [realFloorSpy.cell, flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2, y: 2, lightRadius: 3 }],
      distinctGrid,
      gridW,
      gridH,
    );
    expect(recDistinct.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(recDistinct.ops).length,
      'R1-2 fallback control: authoritative visible gridCells[2,2] still accepts patrol on flank (3,2)',
    ).toBe(1);
    expect(
      distinctGridSpy.counts.fog,
      'R1-2 fallback control: distinct gridCells[2,2] is read strictly 1x by patrol collector',
    ).toBe(1);
    expect(
      identicalGridFogReads,
      'R1-2 fast-path control: identical gridCells[2,2] === intVis incurs 0 extra fog reads inside patrol collector',
    ).toBe(realFloorSpy.counts.fog);
  });

  it('R1-3. [R62.1] buildOverlayLastWinsVisibleCells keys strictly by exact packCellCoord so distinct fractional siblings survive while exact duplicates tombstone/revive last-wins', () => {
    const theme3 = FLOOR_THEMES[3];
    const flank32 = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const vis22 = makeCell(2.2, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const vis24 = makeCell(2.4, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const hidden21 = makeCell(2.1, 2, { walkable: false, fog: 'hidden', marker: 'none' });
    const hidden22 = makeCell(2.2, 2, { walkable: false, fog: 'hidden', marker: 'none' });
    const vis22Revived = makeCell(2.2, 2, { walkable: true, fog: 'visible', marker: 'none' });
    const flank32VerdigrisOps = (ops: readonly RecordedOp[]): RecordedOp[] =>
      ops.filter(
        (o) =>
          o.style === SEAL_COURT_VERDIGRIS_PATINA &&
          o.bounds !== null &&
          o.bounds.cx >= 3 * TILE_SIZE &&
          o.bounds.cx <= 4 * TILE_SIZE &&
          o.bounds.cy >= 2 * TILE_SIZE &&
          o.bounds.cy <= 3 * TILE_SIZE,
      );

    // Case 1: [vis(2.2,2), vis(2.4,2), hidden(2.1,2), vis(3,2)] -> distinct fractional siblings (2.2,2) & (2.4,2) BOTH survive hidden(2.1,2); only (2.1,2) is hidden!
    for (const patrolX of [2.2, 2.4] as const) {
      const rec = createRecorder();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        [vis22, vis24, hidden21, flank32],
        0,
        0,
        TILE_SIZE,
        theme3,
        0.8,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [{ x: patrolX, y: 2, lightRadius: 3 }],
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(
        flank32VerdigrisOps(rec.ops).length,
        `R1-3 Case 1 [vis(2.2), vis(2.4), hidden(2.1)] patrolX=${patrolX}: distinct fractional sibling survives`,
      ).toBe(1);
    }
    const rec1Hidden21 = createRecorder();
    drawSealCourtAmbientOverlay(
      rec1Hidden21.ctx,
      [vis22, vis24, hidden21, flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2.1, y: 2, lightRadius: 3 }],
    );
    expect(rec1Hidden21.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(rec1Hidden21.ops),
      'R1-3 Case 1 patrolX=2.1: hidden(2.1,2) emits 0 flank runes',
    ).toHaveLength(0);

    // Case 2: exact-coord tombstone [vis(2.2,2), vis(2.4,2), hidden(2.2,2), vis(3,2)] -> (2.2,2) tombstoned (0), (2.4,2) survives (1)!
    const rec2Tomb = createRecorder();
    drawSealCourtAmbientOverlay(
      rec2Tomb.ctx,
      [vis22, vis24, hidden22, flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2.2, y: 2, lightRadius: 3 }],
    );
    expect(rec2Tomb.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(rec2Tomb.ops),
      'R1-3 Case 2 [vis(2.2), vis(2.4), hidden(2.2)] patrolX=2.2: exact-coord hidden tombstones (2.2,2)',
    ).toHaveLength(0);

    const rec2Sibling = createRecorder();
    drawSealCourtAmbientOverlay(
      rec2Sibling.ctx,
      [vis22, vis24, hidden22, flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2.4, y: 2, lightRadius: 3 }],
    );
    expect(rec2Sibling.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(rec2Sibling.ops).length,
      'R1-3 Case 2 [vis(2.2), vis(2.4), hidden(2.2)] patrolX=2.4: distinct sibling (2.4,2) still emits 1 flank rune',
    ).toBe(1);

    // Case 3: exact-coord revival [vis(2.2,2), hidden(2.2,2), vis(2.2,2), vis(3,2)] -> (2.2,2) revived (1 flank rune)!
    const rec3Revived = createRecorder();
    drawSealCourtAmbientOverlay(
      rec3Revived.ctx,
      [vis22, hidden22, vis22Revived, flank32],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 2.2, y: 2, lightRadius: 3 }],
    );
    expect(rec3Revived.getSaveDepth()).toBe(0);
    expect(
      flank32VerdigrisOps(rec3Revived.ops).length,
      'R1-3 Case 3 [vis(2.2), hidden(2.2), vis(2.2)] patrolX=2.2: revived exact-coord (2.2,2) emits 1 flank rune',
    ).toBe(1);
  });
});

// =============================================================================
// 6. Static Redlines, Zero-Alloc Hygiene & Scratch Cleanup (Commit 208H)
// =============================================================================

describe('[Commit 208H] Static redlines, zero-alloc hygiene & scratch cleanup', () => {
  it('6. enforces zero forbidden tokens, zero hot-path allocations, and full scratch cleanup in releaseTileFloorCache', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-56-render-isolation.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleToken = 'con' + 'sole.';

    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);
    expect(testCode).not.toContain(consoleToken);

    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc.split(bareAlpha).length - 1).toBe(2);
    expect(tilesSrc).not.toMatch(tsSuppressRe);
    expect(tilesSrc).not.toMatch(anyTypeRe);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    expect(tilesSrc.slice(patchStart, vpStart)).not.toMatch(
      /\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/,
    );

    const nodalStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const chamberStart = tilesSrc.indexOf('function isChamberFramingAnchorMarker(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(nodalStart).toBeGreaterThan(-1);
    expect(chamberStart).toBeGreaterThan(nodalStart);
    expect(pushBucketsStart).toBeGreaterThan(chamberStart);
    const nodalCode = tilesSrc
      .slice(nodalStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(nodalCode).not.toContain('{}');
    expect(nodalCode).not.toMatch(/(?<![\w)])\[\]/);
    const chamberCode = tilesSrc
      .slice(chamberStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('SCRATCH_BEACON_CLIP_CELLS.length = 0');
    expect(releaseBody).toContain('SCRATCH_COURTYARD_LANTERN_DEDUP_MAP.clear()');
    expect(releaseBody).toContain('SCRATCH_SEAL_CADENCE_DEDUP_INDEX.clear()');
    expect(releaseBody).toContain('SCRATCH_CHAMBER_FRAMING_DEDUP_INDEX.clear()');
    expect(releaseBody).toContain('SCRATCH_BELL_NODAL_DEDUP_INDEX.clear()');
  });
});
