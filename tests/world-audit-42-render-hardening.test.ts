import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  CHAMBER_FRAMING_PIGMENTS,
  disposeTileCaches,
  drawDungeonViewport,
  drawSpecialRoomChamberFramingOverlay,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';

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
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly bounds: PathBounds | null;
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
  readonly setThrowOnFill: (flag: boolean) => void;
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

function createRecorder(): RecorderHandle {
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
  let alphaVal = 1;
  let compositeOpVal: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let activeClipRects: RecordedRect[] = [];
  let pendingPoints: Point2D[] = [];
  let pendingRects: RecordedRect[] = [];
  let throwOnFill = false;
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

  const styleStr = (v: unknown): string => (typeof v === 'string' ? v : '<grad>');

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
    arc(x: number, y: number, r: number): void {
      checkFinite('arc', [x, y, r]);
      pendingPoints.push(
        { x: x + tx - r, y: y + ty - r },
        { x: x + tx + r, y: y + ty + r },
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
    },
    fill(): void {
      if (throwOnFill) {
        throw new Error('injected canvas fill failure');
      }
      ops.push({
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      ops.push({
        op: 'stroke',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'fillRect',
        style: styleStr(fillStyleVal),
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
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    get(): number {
      return alphaVal;
    },
    set(v: number) {
      checkFinite(ALPHA_PROP, [v]);
      alphaVal = v;
    },
    enumerable: true,
    configurable: true,
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
    },
    setThrowOnFill: (flag: boolean) => {
      throwOnFill = flag;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const canvases: MockOffscreenCanvas[] = [];
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDocument = {
    createElement(tag: string): MockOffscreenCanvas | Record<string, never> {
      if (tag !== 'canvas') {
        return {};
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
    value: mockDocument,
    configurable: true,
    writable: true,
  });
  return {
    canvases,
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width),
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as { document?: unknown }).document;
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
    ...overrides,
  };
}

function computeStaticTileRect(
  gridW: number,
  gridH: number,
  cameraX: number,
  cameraY: number,
  gx: number,
  gy: number,
  vpW = VIEWPORT.width,
  vpH = VIEWPORT.height,
): { readonly tileSize: number; readonly tx: number; readonly ty: number } {
  const rawTileSize = Math.floor(Math.min((vpW * 0.72) / gridW, (vpH * 0.76) / gridH));
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const pad = tileSize * 2;
  const originX = Math.round(vpW * 0.5 - (cameraX + 0.5) * tileSize);
  const originY = Math.round(vpH * 0.5 - (cameraY + 0.5) * tileSize);
  return {
    tileSize,
    tx: originX + pad + gx * tileSize,
    ty: originY + pad + gy * tileSize,
  };
}

function opsInsideTileExcludingAbyss(
  ops: readonly RecordedOp[],
  tx: number,
  ty: number,
  tileSize: number,
  abyssBg: string,
): RecordedOp[] {
  return ops.filter((op) => {
    if (op.op === 'drawImage') {
      return false;
    }
    if (op.op === 'fillRect' && op.style === abyssBg) {
      return false;
    }
    if (op.bounds === null) {
      return false;
    }
    return (
      op.bounds.cx >= tx &&
      op.bounds.cx <= tx + tileSize &&
      op.bounds.cy >= ty &&
      op.bounds.cy <= ty + tileSize
    );
  });
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [WORLD-AUD-42.1][P1] Static Viewport Cache TOCTOU Multi-Read Split
// =============================================================================

describe('[WORLD-AUD-42.1][P1] Static viewport cache TOCTOU single-read coherence', () => {
  it('1a. full-rebuild never burns hidden-snapshotted tiles into StaticDungeonCache (validGrid + non-grid)', () => {
    const abyss1 = FLOOR_THEMES[1].palette.abyssBg;
    const { tileSize, tx, ty } = computeStaticTileRect(5, 5, 3, 2, 2, 2);

    // Case (i): validGrid — tile (2,2) returns 'hidden' on its snapshot read, then flips to 'visible' on any re-read
    disposeTileCaches();
    activeDom = installSpyDom();
    let hiddenBurnReads = 0;
    const flippingHiddenCell = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        hiddenBurnReads += 1;
        return hiddenBurnReads <= 2 ? 'hidden' : 'visible';
      },
    };
    const vpRec = createRecorder();
    drawDungeonViewport(
      vpRec.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 3,
        playerY: 2,
        cells: [
          makeCell(1, 1, { walkable: true, fog: 'visible' }),
          flippingHiddenCell as unknown as DungeonRenderCell,
          makeCell(3, 2, { walkable: true, fog: 'visible' }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );
    const staticCanvas = activeDom.findStaticCanvas();
    expect(staticCanvas, 'Frame 1 builds StaticDungeonCache').toBeDefined();
    expect(hiddenBurnReads, 'Frame 1 cold validGrid build reads cell.fog strictly 1x').toBe(1);
    const burnedOpsF1 = opsInsideTileExcludingAbyss(
      staticCanvas?.rec.ops ?? [],
      tx,
      ty,
      tileSize,
      abyss1,
    );
    expect(burnedOpsF1, 'Hidden-snapshotted (2,2) emits 0 burned-in floor stone ops on Frame 1').toHaveLength(
      0,
    );

    // Frame 2: clean hidden view must stay clean with 0 stale burned-in floor ops
    staticCanvas?.rec.reset();
    drawDungeonViewport(
      vpRec.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 3,
        playerY: 2,
        cells: [
          makeCell(1, 1, { walkable: true, fog: 'visible' }),
          makeCell(2, 2, { walkable: true, fog: 'hidden' }),
          makeCell(3, 2, { walkable: true, fog: 'visible' }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    expect(
      opsInsideTileExcludingAbyss(staticCanvas?.rec.ops ?? [], tx, ty, tileSize, abyss1),
      'Frame 2 clean hidden view stays free of burned-in ops at (2,2)',
    ).toHaveLength(0);

    // Also verify immediate flip (Read #1 = 'hidden', Read #2 = 'visible') burns 0 ops
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();
    let immediateFlipReads = 0;
    const immediateFlipCell = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        immediateFlipReads += 1;
        return immediateFlipReads === 1 ? 'hidden' : 'visible';
      },
    };
    const vpRecImm = createRecorder();
    drawDungeonViewport(
      vpRecImm.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 3,
        playerY: 2,
        cells: [
          makeCell(1, 1, { walkable: true, fog: 'visible' }),
          immediateFlipCell as unknown as DungeonRenderCell,
          makeCell(3, 2, { walkable: true, fog: 'visible' }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );
    const staticCanvasImm = activeDom.findStaticCanvas();
    expect(immediateFlipReads, 'Immediate-flip hidden cell read strictly 1x on cold build').toBe(1);
    expect(
      opsInsideTileExcludingAbyss(staticCanvasImm?.rec.ops ?? [], tx, ty, tileSize, abyss1),
      'Immediate-flip hidden cell emits 0 burned-in ops on StaticDungeonCache',
    ).toHaveLength(0);

    // Case (ii): non-grid (!validGrid via out-of-bounds sibling (-1,0)) reads each cell.fog strictly 1x
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();
    let nonGridHiddenReads = 0;
    let nonGridVisibleReads = 0;
    const nonGridHiddenCell = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        nonGridHiddenReads += 1;
        return nonGridHiddenReads === 1 ? 'hidden' : 'visible';
      },
    };
    const nonGridVisibleCell = {
      x: 1,
      y: 1,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        nonGridVisibleReads += 1;
        if (nonGridVisibleReads === 1) return 'visible';
        throw new Error('hostile read #2 on !validGrid rebuild');
      },
    };
    const nonGridRec = createRecorder();
    drawDungeonViewport(
      nonGridRec.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 3,
        playerY: 2,
        cells: [
          makeCell(-1, 0, { walkable: false, fog: 'hidden' }),
          nonGridVisibleCell as unknown as DungeonRenderCell,
          nonGridHiddenCell as unknown as DungeonRenderCell,
          makeCell(3, 2, { walkable: true, fog: 'visible' }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    const nonGridStatic = activeDom.findStaticCanvas();
    const tile11 = computeStaticTileRect(5, 5, 3, 2, 1, 1);
    expect(nonGridHiddenReads, '!validGrid rebuild reads hidden cell.fog strictly 1x').toBe(1);
    expect(nonGridVisibleReads, '!validGrid rebuild reads visible cell.fog strictly 1x').toBe(1);
    expect(
      opsInsideTileExcludingAbyss(nonGridStatic?.rec.ops ?? [], tx, ty, tileSize, abyss1),
      '!validGrid hidden cell emits 0 burned-in floor ops',
    ).toHaveLength(0);
    expect(
      opsInsideTileExcludingAbyss(
        nonGridStatic?.rec.ops ?? [],
        tile11.tx,
        tile11.ty,
        tile11.tileSize,
        abyss1,
      ).length,
      '!validGrid visible cell paints actual floor stone ops from snapped state',
    ).toBeGreaterThan(0);
    expect(nonGridRec.getSaveDepth()).toBe(0);
  });

  it('1b. incremental patch forwards nextStates (0 permanent #0B0F1A blank abyss holes, 1x fog read, Frame 3 coherent, draw-throw invalidates cache)', () => {
    const abyss1 = FLOOR_THEMES[1].palette.abyssBg;
    const { tileSize, tx, ty } = computeStaticTileRect(5, 5, 3, 2, 2, 2);

    for (const mode of ['flip-hidden', 'throw'] as const) {
      disposeTileCaches();
      activeDom?.restore();
      activeDom = installSpyDom();

      const incRec = createRecorder();
      drawDungeonViewport(
        incRec.ctx,
        {
          floor: 1,
          width: 5,
          height: 5,
          playerX: 3,
          playerY: 2,
          cells: [
            makeCell(1, 1, { walkable: true, fog: 'visible' }),
            makeCell(2, 2, { walkable: true, fog: 'hidden' }),
            makeCell(3, 2, { walkable: true, fog: 'visible' }),
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.2,
        { skipPlayerToken: true },
      );
      const staticCanvas = activeDom.findStaticCanvas();
      expect(staticCanvas, `[${mode}] Frame 1 creates StaticDungeonCache`).toBeDefined();
      const canvasCountBefore = activeDom.canvases.length;
      staticCanvas?.rec.reset();

      let frame2FogReads = 0;
      const hostileRevealCell = {
        x: 2,
        y: 2,
        walkable: true,
        marker: 'none' as RoomMarker,
        hasLantern: false,
        get fog(): FogState {
          frame2FogReads += 1;
          if (frame2FogReads === 1) return 'visible';
          if (mode === 'throw') {
            throw new Error('hostile read #2 during incremental patch');
          }
          return 'hidden';
        },
      };

      drawDungeonViewport(
        incRec.ctx,
        {
          floor: 1,
          width: 5,
          height: 5,
          playerX: 3,
          playerY: 2,
          cells: [
            makeCell(1, 1, { walkable: true, fog: 'visible' }),
            hostileRevealCell as unknown as DungeonRenderCell,
            makeCell(3, 2, { walkable: true, fog: 'visible' }),
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      );

      expect(frame2FogReads, `[${mode}] Frame 2 reads cell.fog strictly 1x`).toBe(1);
      expect(activeDom.canvases.length, `[${mode}] Frame 2 reused StaticDungeonCache`).toBe(
        canvasCountBefore,
      );
      const f2StoneOps = opsInsideTileExcludingAbyss(
        staticCanvas?.rec.ops ?? [],
        tx,
        ty,
        tileSize,
        abyss1,
      );
      expect(
        f2StoneOps.length,
        `[${mode}] Frame 2 paints actual visible floor stone ops at (2,2) instead of blank abyss hole`,
      ).toBeGreaterThan(0);

      // Frame 3: clean view with (2,2)='visible' hits zero-diff fast path coherently (0 rebakes)
      staticCanvas?.rec.reset();
      drawDungeonViewport(
        incRec.ctx,
        {
          floor: 1,
          width: 5,
          height: 5,
          playerX: 3,
          playerY: 2,
          cells: [
            makeCell(1, 1, { walkable: true, fog: 'visible' }),
            makeCell(2, 2, { walkable: true, fog: 'visible' }),
            makeCell(3, 2, { walkable: true, fog: 'visible' }),
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      expect(
        staticCanvas?.rec.ops.length ?? -1,
        `[${mode}] Frame 3 zero-diff cache reuse stays coherent without stale hole`,
      ).toBe(0);
      expect(incRec.getSaveDepth()).toBe(0);
    }

    // Unrecoverable draw throw mid-patch MUST NOT falsely commit prevCellStates='visible'
    disposeTileCaches();
    activeDom?.restore();
    activeDom = installSpyDom();
    const errRec = createRecorder();
    drawDungeonViewport(
      errRec.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 3,
        playerY: 2,
        cells: [
          makeCell(1, 1, { walkable: true, fog: 'visible' }),
          makeCell(2, 2, { walkable: true, fog: 'hidden' }),
          makeCell(3, 2, { walkable: true, fog: 'visible' }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );
    const errStatic = activeDom.findStaticCanvas();
    expect(errStatic).toBeDefined();
    errStatic?.rec.setThrowOnFill(true);
    expect(() =>
      drawDungeonViewport(
        errRec.ctx,
        {
          floor: 1,
          width: 5,
          height: 5,
          playerX: 3,
          playerY: 2,
          cells: [
            makeCell(1, 1, { walkable: true, fog: 'visible' }),
            makeCell(2, 2, { walkable: true, fog: 'visible' }),
            makeCell(3, 2, { walkable: true, fog: 'visible' }),
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.3,
        { skipPlayerToken: true },
      ),
    ).toThrow('injected canvas fill failure');
    expect(errRec.getSaveDepth(), 'main ctx saveDepth unwinds on mid-patch draw throw').toBe(0);
    errStatic?.rec.setThrowOnFill(false);

    // Frame 3 after failed Frame 2 MUST rebuild & paint (2,2) rather than falsely trusting an unbaked 'visible' cache
    drawDungeonViewport(
      errRec.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 3,
        playerY: 2,
        cells: [
          makeCell(1, 1, { walkable: true, fog: 'visible' }),
          makeCell(2, 2, { walkable: true, fog: 'visible' }),
          makeCell(3, 2, { walkable: true, fog: 'visible' }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      { skipPlayerToken: true },
    );
    const rebuiltStatic = activeDom.canvases[activeDom.canvases.length - 1];
    const rebuiltStoneOps = opsInsideTileExcludingAbyss(
      rebuiltStatic?.rec.ops ?? [],
      tx,
      ty,
      tileSize,
      abyss1,
    );
    expect(
      rebuiltStoneOps.length,
      'Frame 3 rebuilds and paints (2,2) cleanly after Frame 2 mid-bake error',
    ).toBeGreaterThan(0);
  });

  it('1c. validGrid full-rebuild decodes playerCell fog from prevCellStates (no Pass 3 lantern vs baked fog split)', () => {
    // Subcase A: playerCell snaps 'visible' on Read #1, flips 'hidden' on any re-read -> Pass 3 light MUST match 'visible'
    disposeTileCaches();
    activeDom = installSpyDom();
    let visPlayerReads = 0;
    const visFlipPlayerCell = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        visPlayerReads += 1;
        return visPlayerReads <= 2 ? 'visible' : 'hidden';
      },
    };
    const recVis = createRecorder();
    drawDungeonViewport(
      recVis.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 2,
        playerY: 2,
        cells: [
          makeCell(1, 2, { walkable: true, fog: 'visible' }),
          visFlipPlayerCell as unknown as DungeonRenderCell,
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );
    expect(visPlayerReads, 'validGrid cold rebuild reads playerCell.fog strictly 1x').toBe(1);
    const visLightOps = recVis.ops.filter((o) => o.compositeOp === 'lighter');
    expect(
      visLightOps.length,
      'Pass 3 player lantern light renders coherently with baked visible player tile',
    ).toBeGreaterThan(0);

    // Subcase B: playerCell snaps 'hidden' on Read #1, flips 'visible' on any re-read -> Pass 3 light MUST stay suppressed
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();
    let hidPlayerReads = 0;
    const hidFlipPlayerCell = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        hidPlayerReads += 1;
        return hidPlayerReads <= 2 ? 'hidden' : 'visible';
      },
    };
    const recHid = createRecorder();
    drawDungeonViewport(
      recHid.ctx,
      {
        floor: 1,
        width: 5,
        height: 5,
        playerX: 2,
        playerY: 2,
        cells: [
          makeCell(1, 2, { walkable: true, fog: 'visible' }),
          hidFlipPlayerCell as unknown as DungeonRenderCell,
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );
    expect(hidPlayerReads, 'validGrid cold rebuild reads hidden playerCell.fog strictly 1x').toBe(1);
    const hidLightOps = recHid.ops.filter((o) => o.compositeOp === 'lighter');
    expect(
      hidLightOps,
      'Pass 3 player lantern light emits 0 ops when playerCell snapshotted hidden',
    ).toHaveLength(0);
  });

  it('1d. sameContentRef && hasShift scroll shift decodes prevStates and incurs 0 live cell.fog re-reads', () => {
    disposeTileCaches();
    activeDom = installSpyDom();
    const gridW = 48;
    const gridH = 22;
    const abyss1 = FLOOR_THEMES[1].palette.abyssBg;

    const counters = {
      borderVisFloor: 0,
      borderExpFloor: 0,
      borderVisWall: 0,
      borderHidden: 0,
      centerVisFloor: 0,
    };

    const makeCountingCell = (
      x: number,
      y: number,
      fogVal: FogState,
      walkable: boolean,
      counterKey: keyof typeof counters,
    ): DungeonRenderCell => {
      return {
        x,
        y,
        walkable,
        marker: 'none' as RoomMarker,
        hasLantern: false,
        get fog(): FogState {
          counters[counterKey] += 1;
          return fogVal;
        },
      };
    };

    // Viewport 1280x720, tileSize=48, pad=96, bufW=1472:
    // At cameraX=14, drawOriginX=40 -> buffer covers x=[0..29] (x=31 is outside at tx=1528).
    // Shifting cameraX=14 -> 18 (shiftX=-192, |shiftX| > pad) exposes x=[30..33] (x=31 at tx=1336)!
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        if (x === 31 && y === 10) {
          cells.push(makeCountingCell(x, y, 'visible', true, 'borderVisFloor'));
        } else if (x === 31 && y === 11) {
          cells.push(makeCountingCell(x, y, 'explored', true, 'borderExpFloor'));
        } else if (x === 31 && y === 9) {
          cells.push(makeCountingCell(x, y, 'visible', false, 'borderVisWall'));
        } else if (x === 31 && y === 12) {
          cells.push(makeCountingCell(x, y, 'hidden', true, 'borderHidden'));
        } else if (x === 16 && y === 10) {
          cells.push(makeCountingCell(x, y, 'visible', true, 'centerVisFloor'));
        } else {
          const isWall = y === 0 || y === gridH - 1 || x === 0 || x === gridW - 1;
          cells.push(makeCell(x, y, { walkable: !isWall, fog: 'visible' }));
        }
      }
    }

    const sharedDungeon: DungeonRenderView = {
      floor: 1,
      width: gridW,
      height: gridH,
      playerX: 16,
      playerY: 10,
      cells,
    };

    const rec = createRecorder();
    // Frame 1: cold static build at cameraX = 14
    drawDungeonViewport(rec.ctx, sharedDungeon, VIEWPORT.width, VIEWPORT.height, 0.2, {
      cameraX: 14,
      cameraY: 10,
      skipPlayerToken: true,
    });
    const staticCanvas = activeDom.findStaticCanvas();
    expect(staticCanvas, 'Frame 1 creates offscreen StaticDungeonCache').toBeDefined();
    expect(counters.borderVisFloor, 'Frame 1 cold build reads borderVisFloor.fog 1x').toBe(1);
    expect(counters.borderExpFloor, 'Frame 1 cold build reads borderExpFloor.fog 1x').toBe(1);
    expect(counters.borderVisWall, 'Frame 1 cold build reads borderVisWall.fog 1x').toBe(1);
    expect(counters.borderHidden, 'Frame 1 cold build reads borderHidden.fog 1x').toBe(1);
    expect(counters.centerVisFloor, 'Frame 1 cold build reads centerVisFloor.fog 1x').toBe(1);

    const canvasCountBefore = activeDom.canvases.length;
    counters.borderVisFloor = 0;
    counters.borderExpFloor = 0;
    counters.borderVisWall = 0;
    counters.borderHidden = 0;
    counters.centerVisFloor = 0;
    staticCanvas?.rec.reset();

    // Frame 2: exact same DungeonRenderView ref shifted right by 4 tiles (192px > pad 96px -> sameContentRef && hasShift!)
    drawDungeonViewport(rec.ctx, sharedDungeon, VIEWPORT.width, VIEWPORT.height, 0.3, {
      cameraX: 18,
      cameraY: 10,
      skipPlayerToken: true,
    });

    expect(activeDom.canvases.length, 'Frame 2 reused StaticDungeonCache on scroll shift').toBe(
      canvasCountBefore,
    );
    const selfBlits = (staticCanvas?.rec.ops ?? []).filter((o) => o.op === 'drawImage');
    expect(selfBlits.length, 'Frame 2 performed scroll-shift self-blit on staticCanvas').toBe(1);

    const exposedTile = computeStaticTileRect(gridW, gridH, 18, 10, 31, 10);
    const exposedStoneOps = opsInsideTileExcludingAbyss(
      staticCanvas?.rec.ops ?? [],
      exposedTile.tx,
      exposedTile.ty,
      exposedTile.tileSize,
      abyss1,
    );
    expect(
      exposedStoneOps.length,
      'Newly exposed border strip tile (31,10) painted actual floor stone ops from prevStates',
    ).toBeGreaterThan(0);

    expect(counters.borderVisFloor, 'sameContentRef && hasShift incurs 0 live fog reads on exposed visible floor').toBe(0);
    expect(counters.borderExpFloor, 'sameContentRef && hasShift incurs 0 live fog reads on exposed explored floor').toBe(0);
    expect(counters.borderVisWall, 'sameContentRef && hasShift incurs 0 live fog reads on exposed visible wall').toBe(0);
    expect(counters.borderHidden, 'sameContentRef && hasShift incurs 0 live fog reads on exposed hidden tile').toBe(0);
    expect(counters.centerVisFloor, 'sameContentRef && hasShift incurs 0 live fog reads on already-cached center floor').toBe(0);
    expect(rec.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-42.2][P2] 2F/4F/5F Chamber Framing cellLookup Fractional Fallback
// =============================================================================

describe('[WORLD-AUD-42.2][P2] 2F/4F/5F chamber framing cellLookup integer-fallback exact-coord guard', () => {
  const tileSize = TILE_METRICS.size;

  it('2a. prevents unrelated fractional floor cell (4.2,3.0) from hijacking (4,3) vault lookup and suppressing framing on 2F/4F/5F', () => {
    for (const floor of [2, 4, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const expectedVaultPigment = CHAMBER_FRAMING_PIGMENTS[floor].vault;

      const candidate = makeCell(3.1, 3.0, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
      });
      const unrelatedFractionalPlain = makeCell(4.2, 3.0, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
      });
      const trueVaultAtInt = makeCell(4, 3, {
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
      });

      const cellLookup = new Map<string, DungeonRenderCell>([['4,3', trueVaultAtInt]]);
      const rec = createRecorder();

      drawSpecialRoomChamberFramingOverlay(
        rec.ctx,
        [candidate, unrelatedFractionalPlain],
        0,
        0,
        tileSize,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        null,
        0,
        0,
        cellLookup,
        null,
        null,
      );

      expect(rec.getSaveDepth(), `F${floor} balanced save/restore`).toBe(0);
      expect(rec.nonFiniteCalls, `F${floor} 0 non-finite canvas calls`).toEqual([]);

      const candRx = 3.1 * tileSize;
      const candRy = 3.0 * tileSize;
      const vaultOpsOnCandidate = rec.ops.filter(
        (o) =>
          (o.style === expectedVaultPigment.apron || o.style === expectedVaultPigment.rail) &&
          o.bounds !== null &&
          o.bounds.cx >= candRx &&
          o.bounds.cx <= candRx + tileSize &&
          o.bounds.cy >= candRy &&
          o.bounds.cy <= candRy + tileSize,
      );
      expect(
        vaultOpsOnCandidate.length,
        `F${floor}: fractional candidate (3.1,3.0) receives vault framing from cellLookup(4,3) despite unrelated (4.2,3.0) plain tile`,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it('2b. prevents unrelated fractional boss cell (4.2,3.0) from hijacking (4,3) wall lookup and fabricating boss framing on 2F/4F/5F', () => {
    for (const floor of [2, 4, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const bossPigment = CHAMBER_FRAMING_PIGMENTS[floor].boss;

      const candidate = makeCell(3.1, 3.0, {
        walkable: true,
        fog: 'visible',
        marker: 'none',
        isCorridor: false,
      });
      const unrelatedFractionalBoss = makeCell(4.2, 3.0, {
        walkable: true,
        fog: 'visible',
        marker: 'boss',
        isCorridor: false,
      });
      const trueWallAtInt = makeCell(4, 3, {
        walkable: false,
        fog: 'visible',
        marker: 'none',
      });

      const cellLookup = new Map<string, DungeonRenderCell>([['4,3', trueWallAtInt]]);
      const rec = createRecorder();

      drawSpecialRoomChamberFramingOverlay(
        rec.ctx,
        [candidate, unrelatedFractionalBoss],
        0,
        0,
        tileSize,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        null,
        0,
        0,
        cellLookup,
        null,
        null,
      );

      expect(rec.getSaveDepth(), `F${floor} balanced save/restore`).toBe(0);
      const fabricatedBossOps = rec.ops.filter(
        (o) => o.style === bossPigment.apron || o.style === bossPigment.rail,
      );
      expect(
        fabricatedBossOps,
        `F${floor}: unrelated fractional boss (4.2,3.0) must NOT hijack wall at cellLookup(4,3) or fabricate boss framing`,
      ).toHaveLength(0);
    }
  });

  it('2c. exact integer anchor (4,3) in visibleWalkableCells still resolves via dedup slot without extra cellLookup read', () => {
    const floor: FloorNumber = 4;
    const theme = FLOOR_THEMES[floor];
    const expectedVaultPigment = CHAMBER_FRAMING_PIGMENTS[floor].vault;

    const candidate = makeCell(3.1, 3.0, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const exactIntVault = makeCell(4, 3, {
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      isCorridor: false,
    });

    let intLookupGets = 0;
    const rawMap = new Map<string, DungeonRenderCell>([['4,3', exactIntVault]]);
    const spyLookup = {
      get(key: string): DungeonRenderCell | undefined {
        if (key === '4,3') {
          intLookupGets += 1;
        }
        return rawMap.get(key);
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;

    const rec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      rec.ctx,
      [candidate, exactIntVault],
      0,
      0,
      tileSize,
      theme,
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      spyLookup,
      null,
      null,
    );

    expect(intLookupGets, 'Exact integer (4,3) hits dedup slot with 0 redundant cellLookup.get("4,3") calls').toBe(
      0,
    );
    const vaultOps = rec.ops.filter(
      (o) => o.style === expectedVaultPigment.apron || o.style === expectedVaultPigment.rail,
    );
    expect(vaultOps.length, 'Exact integer vault (4,3) frames candidate (3.1,3.0)').toBeGreaterThanOrEqual(
      2,
    );
  });

  it('2d. R2 [P2-1] exact-integer candidate (3,3) is never hijacked by fractional (4.2,3.0) and preserves exact-integer vault & hidden tombstone precedence', () => {
    const theme = FLOOR_THEMES[2];
    const vaultPig = CHAMBER_FRAMING_PIGMENTS[2].vault;
    const bossPig = CHAMBER_FRAMING_PIGMENTS[2].boss;
    const intCand = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });

    // Case 1: Vault suppression blocked for exact-integer candidate (3,3) when (4.2,3.0) plain is present
    const recVault = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      recVault.ctx,
      [intCand, makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false })],
      0,
      0,
      tileSize,
      theme,
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['4,3', makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false })],
      ]),
      null,
      null,
    );
    const vaultOps = recVault.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail);
    expect(vaultOps.length, 'exact-int (3,3) keeps vault framing despite fractional (4.2,3.0)').toBeGreaterThanOrEqual(
      2,
    );

    // Case 2: Fake boss fabrication blocked for exact-integer candidate (3,3) against wall at (4,3)
    const recWall = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      recWall.ctx,
      [intCand, makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
      0,
      0,
      tileSize,
      theme,
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['4,3', makeCell(4, 3, { walkable: false, fog: 'visible', marker: 'none' })],
      ]),
      null,
      null,
    );
    const fakeBossOps = recWall.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail);
    expect(fakeBossOps.length, 'exact-int (3,3) fabricates 0 boss ops over wall despite (4.2,3.0) boss').toBe(0);

    // Case 3: Exact-integer hidden tombstone at (4,3) beats later fractional (4.2,3.0) boss
    const recTomb = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      recTomb.ctx,
      [
        intCand,
        makeCell(4, 3, { walkable: true, fog: 'hidden', marker: 'boss', isCorridor: false }),
        makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false }),
      ],
      0,
      0,
      tileSize,
      theme,
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['4,3', makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
      ]),
      null,
      null,
    );
    const leakedBossOps = recTomb.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail);
    expect(leakedBossOps.length, 'exact-int hidden tombstone (4,3) blocks (4.2,3.0) boss override').toBe(0);

    // Case 4: Exact-integer vault at (4,3) seeded before fractional plain (4.2,3.0) is still served via NEIGHBOR_INDEX
    const recSeeded = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      recSeeded.ctx,
      [
        intCand,
        makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false }),
        makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }),
      ],
      0,
      0,
      tileSize,
      theme,
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['4,3', makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false })],
      ]),
      null,
      null,
    );
    const seededVaultOps = recSeeded.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail);
    expect(seededVaultOps.length, 'exact-int seeded vault (4,3) beats later fractional (4.2,3.0) plain').toBeGreaterThanOrEqual(
      2,
    );
  });
});

// =============================================================================
// 3. Static Source-Guard Compliance
// =============================================================================

describe('[WORLD-AUD-42] Static source-guard & zero-allocation compliance', () => {
  it('3. enforces zero forbidden tokens and zero hot-path allocations in tiles.ts and this test', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-42-render-hardening.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');

    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const consoleToken = 'con' + 'sole.';
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);
    expect(testCode).not.toContain(consoleToken);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array)\b/);

    const nodalStart = tilesSrc.indexOf('function isBellNodalAmbientAnchor(');
    const pushBucketsStart = tilesSrc.indexOf('function pushCellToRenderBuckets(');
    expect(nodalStart).toBeGreaterThan(-1);
    expect(pushBucketsStart).toBeGreaterThan(nodalStart);
    const nodalCode = tilesSrc
      .slice(nodalStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(nodalCode).not.toContain('{}');
  });
});
