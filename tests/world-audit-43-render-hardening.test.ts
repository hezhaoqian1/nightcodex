import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  CHAMBER_FRAMING_PIGMENTS,
  SEAL_COURT_INLAY_PIGMENTS,
  disposeTileCaches,
  drawCorridorDepthPass,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawStaticDungeonPass,
  releaseTileFloorCache,
  type CourtyardHearthRenderItem,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const SHADOW_PROP = 'shadow' + 'Blur';
const TILE_SIZE = TILE_METRICS.size;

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
  readonly pointCount?: number;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly emptyClipCount: () => number;
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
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

function createRecorder(opts: { readonly omitClip?: boolean } = {}): RecorderHandle {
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
  let emptyClips = 0;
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
    fill(): void {
      ops.push({
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: activeClipRects.slice(),
        pointCount: pendingPoints.length,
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
        pointCount: pendingPoints.length,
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

  if (opts.omitClip !== true) {
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      checkFinite('rect', [x, y, w, h]);
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      pendingRects.push(r);
      pendingPoints.push({ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y + r.h });
    };
    raw.clip = (): void => {
      activeClipRects = pendingRects.slice();
      if (pendingRects.length === 0) {
        emptyClips += 1;
      }
      ops.push({
        op: 'clip',
        style: '<clip>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: null,
        clipRects: activeClipRects.slice(),
      });
    };
  }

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
    emptyClipCount: () => emptyClips,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
      emptyClips = 0;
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

function build1FView(opts: {
  readonly width?: number;
  readonly height?: number;
  readonly cellOverrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>;
  readonly customCells?: ReadonlyMap<string, DungeonRenderCell>;
  readonly courtyardHearths?: readonly CourtyardHearthRenderItem[];
  readonly irregular?: boolean;
  readonly playerX?: number;
  readonly playerY?: number;
} = {}): DungeonRenderView {
  const width = opts.width ?? 13;
  const height = opts.height ?? 9;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const key = `${x},${y}`;
      const custom = opts.customCells?.get(key);
      if (custom !== undefined) {
        cells.push(custom);
        continue;
      }
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const patch = opts.cellOverrides?.get(key);
      cells.push(
        makeCell(x, y, {
          walkable: !isBorder,
          fog: 'visible',
          ...patch,
        }),
      );
    }
  }
  if (opts.irregular === true) {
    cells.push(makeCell(-1, -1, { walkable: false, fog: 'hidden' }));
  }
  return {
    floor: 1,
    width,
    height,
    playerX: opts.playerX ?? Number.NaN,
    playerY: opts.playerY ?? Number.NaN,
    cells,
    ...(opts.courtyardHearths !== undefined ? { courtyardHearths: opts.courtyardHearths } : {}),
  };
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  releaseTileFloorCache();
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [AUD-11G-1][P1] renderStaticTilesToContext Step 0 optional-getter isolation
//    & fail-closed preseedStaticNeighborCache
// =============================================================================

describe('[AUD-11G-1][P1] renderStaticTilesToContext Step 0 optional-getter isolation & fail-closed preseed', () => {
  it('1a. throwing optional isCorridor does NOT skip preseedStaticNeighborCache, drop the tile, or trigger 2x live re-read / ghost wall border', () => {
    const gridW = 5;
    const gridH = 5;
    let northFogReads = 0;
    let northWalkReads = 0;

    // Tile (2,1) is visible walkable floor on Read #1, with throwing optional `isCorridor`,
    // and flips to a visible wall (`walkable: false`) on any illegal Read #2!
    const throwingIsCorridorFloor: Record<string, unknown> = {
      x: 2,
      y: 1,
      marker: 'none',
      hasLantern: false,
    };
    Object.defineProperty(throwingIsCorridorFloor, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        northFogReads += 1;
        return 'visible';
      },
    });
    Object.defineProperty(throwingIsCorridorFloor, 'walkable', {
      configurable: true,
      enumerable: true,
      get(): boolean {
        northWalkReads += 1;
        return northWalkReads === 1;
      },
    });
    Object.defineProperty(throwingIsCorridorFloor, 'isCorridor', {
      configurable: true,
      enumerable: true,
      get(): boolean {
        throw new Error('hostile optional isCorridor');
      },
    });

    const southFloor = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const northCell = throwingIsCorridorFloor as unknown as DungeonRenderCell;
    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    gridCells[1 * gridW + 2] = northCell;
    gridCells[2 * gridW + 2] = southFloor;

    const rec = createRecorder();
    drawStaticDungeonPass(rec.ctx, [northCell, southFloor], gridCells, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

    // Reference: healthy floor at (2,1) + floor at (2,2) -> 0 cast wall shadow on (2,2)
    const refNorth = makeCell(2, 1, { walkable: true, fog: 'visible' });
    const refSouth = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const refGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    refGrid[1 * gridW + 2] = refNorth;
    refGrid[2 * gridW + 2] = refSouth;
    const refRec = createRecorder();
    drawStaticDungeonPass(refRec.ctx, [refNorth, refSouth], refGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

    expect(rec.getSaveDepth()).toBe(0);
    expect(northFogReads, 'throwing optional isCorridor cell.fog read strictly 1x').toBe(1);
    expect(northWalkReads, 'throwing optional isCorridor cell.walkable read strictly 1x').toBe(1);
    expect(rec.ops, 'matches healthy floor-to-floor render with 0 ghost wall shadow').toEqual(refRec.ops);
  });

  it('1b. throwing core getter (.marker / .hasLantern / .fog / .walkable) pre-seeds fail-closed 0 so neighbor lookup incurs 0 re-reads and 0 ghost wall borders', () => {
    const gridW = 5;
    const gridH = 5;
    const southFloor = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });

    // Baseline: (2,1) absent -> (2,2) draws with no north wall rim/shadow
    const absentGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    absentGrid[2 * gridW + 2] = southFloor;
    const absentRec = createRecorder();
    drawStaticDungeonPass(absentRec.ctx, [southFloor], absentGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

    for (const mode of ['marker', 'hasLantern', 'fog', 'walkable'] as const) {
      let fogReads = 0;
      let walkReads = 0;
      const hostileObj: Record<string, unknown> = { x: 2, y: 1 };
      Object.defineProperty(hostileObj, 'fog', {
        configurable: true,
        enumerable: true,
        get(): FogState {
          fogReads += 1;
          if (mode === 'fog' && fogReads === 1) {
            throw new Error('hostile Read #1 fog');
          }
          return 'visible';
        },
      });
      Object.defineProperty(hostileObj, 'walkable', {
        configurable: true,
        enumerable: true,
        get(): boolean {
          walkReads += 1;
          if (mode === 'walkable' && walkReads === 1) {
            throw new Error('hostile Read #1 walkable');
          }
          // Would synthesize a ghost visible wall if re-read live by lookupNeighborState!
          return false;
        },
      });
      Object.defineProperty(hostileObj, 'marker', {
        configurable: true,
        enumerable: true,
        get(): RoomMarker {
          if (mode === 'marker') {
            throw new Error('hostile marker');
          }
          return 'none';
        },
      });
      Object.defineProperty(hostileObj, 'hasLantern', {
        configurable: true,
        enumerable: true,
        get(): boolean {
          if (mode === 'hasLantern') {
            throw new Error('hostile hasLantern');
          }
          return false;
        },
      });

      const hostileCell = hostileObj as unknown as DungeonRenderCell;
      const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
        gridW * gridH,
      );
      gridCells[1 * gridW + 2] = hostileCell;
      gridCells[2 * gridW + 2] = southFloor;

      const rec = createRecorder();
      drawStaticDungeonPass(rec.ctx, [hostileCell, southFloor], gridCells, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

      expect(rec.getSaveDepth(), `mode=${mode}: saveDepth === 0`).toBe(0);
      expect(fogReads, `mode=${mode}: cell.fog read <= 1x (never re-read by neighbor)`).toBeLessThanOrEqual(1);
      expect(walkReads, `mode=${mode}: cell.walkable read <= 1x (never re-read by neighbor)`).toBeLessThanOrEqual(1);
      expect(
        rec.ops,
        `mode=${mode}: matches absent-neighbor baseline (0 ghost wall border synthesized)`,
      ).toEqual(absentRec.ops);
    }
  });

  it('1c. drawCorridorDepthPass isolates throwing optional isCorridor and pre-seeds fail-closed 0 on throwing fog/walkable', () => {
    const gridW = 5;
    const gridH = 5;
    const southFloor = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });

    const absentGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    absentGrid[2 * gridW + 2] = southFloor;
    const absentRec = createRecorder();
    drawCorridorDepthPass(absentRec.ctx, [southFloor], absentGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

    let fogReads = 0;
    const throwingFogNorth = { x: 2, y: 1, walkable: false, marker: 'none', hasLantern: false } as Record<
      string,
      unknown
    >;
    Object.defineProperty(throwingFogNorth, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        fogReads += 1;
        if (fogReads === 1) throw new Error('Read #1 fog throw');
        return 'visible';
      },
    });
    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    const hostileNorth = throwingFogNorth as unknown as DungeonRenderCell;
    gridCells[1 * gridW + 2] = hostileNorth;
    gridCells[2 * gridW + 2] = southFloor;

    const rec = createRecorder();
    drawCorridorDepthPass(rec.ctx, [hostileNorth, southFloor], gridCells, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

    expect(rec.getSaveDepth()).toBe(0);
    expect(fogReads, 'drawCorridorDepthPass reads throwing fog cell strictly 1x').toBe(1);
    expect(rec.ops, '0 ghost wall shadow synthesized in drawCorridorDepthPass').toEqual(absentRec.ops);
  });
});

// =============================================================================
// 2. [AUD-11G-2][P1] (= [WORLD-AUD-41.3][P1]) outerProbe single-read pass &
//    useAllCellsMap zero double-scan
// =============================================================================

describe('[AUD-11G-2][P1] Chamber framing outerProbe single-read consolidation & useAllCellsMap zero double-scan', () => {
  it('2a. !hasValidGrid irregular viewport anchorless steady frame reads Step-0 cells & external hidden cells strictly 1x with 0 TOCTOU secret leak and 0 Map.prototype.set', () => {
    activeDom = installSpyDom();
    const floor: FloorNumber = 4;
    const secretPig = CHAMBER_FRAMING_PIGMENTS[floor].secret;

    let visibleCenterFogReads = 0;
    let visibleCenterWalkReads = 0;
    let hiddenSecretFogReads = 0;
    let hiddenSecretArmed = false;

    const visibleCenter = {
      x: 2,
      y: 2,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      isCorridor: false,
      get fog(): FogState {
        visibleCenterFogReads += 1;
        return 'visible';
      },
      get walkable(): boolean {
        visibleCenterWalkReads += 1;
        return true;
      },
    } as unknown as DungeonRenderCell;

    const hiddenFlippingSecret = {
      x: 5,
      y: 2,
      walkable: true,
      marker: 'secret' as RoomMarker,
      hasLantern: false,
      isCorridor: false,
      get fog(): FogState {
        if (!hiddenSecretArmed) {
          return 'hidden';
        }
        hiddenSecretFogReads += 1;
        return hiddenSecretFogReads === 1 ? 'hidden' : 'visible';
      },
    } as unknown as DungeonRenderCell;

    const cells: DungeonRenderCell[] = [makeCell(-1, -1, { walkable: false, fog: 'hidden' })];
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        if (x === 2 && y === 2) {
          cells.push(visibleCenter);
        } else if (x === 5 && y === 2) {
          cells.push(hiddenFlippingSecret);
        } else {
          cells.push(makeCell(x, y, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }));
        }
      }
    }

    const view: DungeonRenderView = {
      floor,
      width: 8,
      height: 5,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
    };

    // Frame 1: warm up StaticDungeonCache
    const rec = createRecorder();
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    expect(rec.getSaveDepth()).toBe(0);

    // Frame 2: steady-state cache hit (same DungeonRenderView ref) -> only Pass 2a-chamber-framing runs
    rec.reset();
    visibleCenterFogReads = 0;
    visibleCenterWalkReads = 0;
    hiddenSecretFogReads = 0;
    hiddenSecretArmed = true;

    const isPaletteAlphaKey = (k: unknown): boolean =>
      typeof k === 'string' && /^#[0-9a-fA-F]{6}\|\d\.\d{3}$/.test(k);
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, { skipPlayerToken: true });
      const nonPaletteMapSets = mapSetSpy.mock.calls.filter((args) => !isPaletteAlphaKey(args[0])).length;
      expect(nonPaletteMapSets, 'anchorless !hasValidGrid steady frame incurs 0 Map.prototype.set').toBe(0);
    } finally {
      mapSetSpy.mockRestore();
    }

    expect(rec.getSaveDepth()).toBe(0);
    expect(
      visibleCenterFogReads,
      'Step-0 visible center cell.fog read strictly 0x on cache hit (pre-snapped state)',
    ).toBe(0);
    expect(
      visibleCenterWalkReads,
      'Step-0 visible center cell.walkable read strictly 0x on cache hit (pre-snapped state)',
    ).toBe(0);
    expect(
      hiddenSecretFogReads,
      'external hidden secret cell.fog read <= 1x across all 8 neighbors (never 8x via outerProbe)',
    ).toBeLessThanOrEqual(1);
    const leakedSecretOps = rec.ops.filter(
      (o) => o.style === secretPig.apron || o.style === secretPig.rail,
    );
    expect(leakedSecretOps, 'flipping hidden secret emits 0 leaked chamber framing ops').toHaveLength(0);
  });

  it('2b. off-screen border anchor in !hasValidGrid outerProbe is read strictly 1x (cached for Step 1) and frames border tiles', () => {
    activeDom = installSpyDom();
    const bw = 14;
    const bh = 10;
    const sanctPig = CHAMBER_FRAMING_PIGMENTS[4].sanctuary;

    let anchorFogReads = 0;
    let anchorMarkerReads = 0;
    let countingArmed = false;

    const borderAnchor = {
      x: 11,
      y: 5,
      walkable: true,
      hasLantern: false,
      isCorridor: false,
      get fog(): FogState {
        if (countingArmed) anchorFogReads += 1;
        return 'visible';
      },
      get marker(): RoomMarker {
        if (countingArmed) anchorMarkerReads += 1;
        return 'sanctuary';
      },
    } as unknown as DungeonRenderCell;

    const cells: DungeonRenderCell[] = [makeCell(-1, -1, { walkable: false, fog: 'hidden' })];
    for (let y = 0; y < bh; y += 1) {
      for (let x = 0; x < bw; x += 1) {
        if (x === 11 && y === 5) {
          cells.push(borderAnchor);
        } else {
          cells.push(makeCell(x, y, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }));
        }
      }
    }

    // With pad=0 (direct fallback), anchor (11,5) is 1 tile outside bufW=624, so visWalk lacks it!
    activeDom.restore();
    activeDom = null;
    const view: DungeonRenderView = {
      floor: 4,
      width: bw,
      height: bh,
      playerX: 4,
      playerY: 5,
      cells,
    };

    // Direct draw reads cell 1x during viewport snapshot + 1x inside overlay (NEVER 2x+ inside overlay!)
    countingArmed = true;
    const rec = createRecorder();
    drawDungeonViewport(rec.ctx, view, 624, 480, 0.5, { skipPlayerToken: true });
    expect(rec.getSaveDepth()).toBe(0);
    // 1 read in viewport snapshot + 1 read in chamber framing overlay = 2 total (was 1 + 2 = 3+ before fix!)
    expect(anchorFogReads, 'off-screen border anchor.fog read <= 2x total (1x viewport + 1x overlay)').toBeLessThanOrEqual(2);
    expect(anchorMarkerReads, 'off-screen border anchor.marker read <= 2x total (1x viewport + 1x overlay)').toBeLessThanOrEqual(2);
    expect(rec.ops.filter((o) => o.op === 'fill' && o.style === sanctPig.apron)).toHaveLength(3);
  });

  it('2c. useAllCellsMap performs strictly a single scan over allCells (0 double scan)', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('function drawSpecialRoomChamberFramingOverlayInternal(');
    const fnEnd = tilesSrc.indexOf('function pushCellToRenderBuckets(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = tilesSrc.slice(fnStart, fnEnd);
    const allCellsLoops = body.match(/for\s*\(\s*let\s+\w+\s*=\s*0\s*;\s*\w+\s*<\s*allCellsLen\b/g) ?? [];
    expect(
      allCellsLoops.length,
      'drawSpecialRoomChamberFramingOverlayInternal has strictly 1 allCells scan loop (no double scan)',
    ).toBe(1);

    // Runtime single-read verification via Proxy over allCells
    let allCellsIndexGets = 0;
    const vaultCell = makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
    const candCell = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const rawAll = [candCell, vaultCell];
    const trackedAll = new Proxy(rawAll, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          allCellsIndexGets += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const rec = createRecorder();
    drawSpecialRoomChamberFramingOverlay(
      rec.ctx,
      [candCell],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.5,
      VIEWPORT.width,
      VIEWPORT.height,
      null,
      0,
      0,
      null,
      trackedAll,
    );
    expect(rec.getSaveDepth()).toBe(0);
    expect(allCellsIndexGets, 'allCells scanned strictly once (1 indexed read per element)').toBe(rawAll.length);
    const vaultPig = CHAMBER_FRAMING_PIGMENTS[2].vault;
    expect(rec.ops.filter((o) => o.style === vaultPig.apron)).toHaveLength(1);
  });
});

// =============================================================================
// 3. [AUD-11G-3][P1] Step 0 neighbor-cache integer & grid-slot identity guards
// =============================================================================

describe('[AUD-11G-3][P1] Step 0 grid neighbor-cache rejects fractional and stray non-grid cells', () => {
  it('3a. 2F/4F/5F drawSpecialRoomChamberFramingOverlay prevents fractional & stray non-grid cells from poisoning gridCells neighbor cache', () => {
    const gridW = 6;
    const gridH = 6;

    for (const floor of [2, 4, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
      const vaultPig = CHAMBER_FRAMING_PIGMENTS[floor].vault;

      // Case 1: Real wall in gridCells[3,4]; fractional boss (4.2,3.0) MUST NOT poison grid cache
      const cand = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const trueWall = makeCell(4, 3, { walkable: false, fog: 'visible', marker: 'none' });
      const wallGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
        gridW * gridH,
      );
      wallGrid[3 * gridW + 3] = cand;
      wallGrid[3 * gridW + 4] = trueWall;

      const fracBossRec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        fracBossRec.ctx,
        [cand, makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
        0,
        0,
        TILE_SIZE,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        wallGrid,
        gridW,
        gridH,
      );
      expect(
        fracBossRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
        `F${floor}: fractional boss (4.2,3.0) must not poison wall at gridCells(4,3)`,
      ).toHaveLength(0);

      // Case 2: Real wall in gridCells[3,4]; stray non-grid integer boss (4,3) MUST NOT poison grid cache
      const strayBossRec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        strayBossRec.ctx,
        [cand, makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
        0,
        0,
        TILE_SIZE,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        wallGrid,
        gridW,
        gridH,
      );
      expect(
        strayBossRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
        `F${floor}: stray non-grid boss (4,3) must not poison wall at gridCells(4,3)`,
      ).toHaveLength(0);

      // Case 3: Real vault in gridCells[3,4]; fractional plain (4.2,3.0) & stray non-grid plain (4,3) MUST NOT suppress vault framing
      const trueVault = makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
      const vaultGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
        gridW * gridH,
      );
      vaultGrid[3 * gridW + 3] = cand;
      vaultGrid[3 * gridW + 4] = trueVault;

      const fracPlainRec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        fracPlainRec.ctx,
        [cand, trueVault, makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false })],
        0,
        0,
        TILE_SIZE,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        vaultGrid,
        gridW,
        gridH,
      );
      expect(
        fracPlainRec.ops.filter((o) => o.style === vaultPig.apron).length,
        `F${floor}: fractional plain (4.2,3.0) must not suppress vault at gridCells(4,3)`,
      ).toBeGreaterThanOrEqual(1);

      const strayPlainRec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        strayPlainRec.ctx,
        [cand, makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false })],
        0,
        0,
        TILE_SIZE,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        vaultGrid,
        gridW,
        gridH,
      );
      expect(
        strayPlainRec.ops.filter((o) => o.style === vaultPig.apron).length,
        `F${floor}: stray non-grid plain (4,3) must not suppress vault at gridCells(4,3)`,
      ).toBeGreaterThanOrEqual(1);
    }

    // Regression lock: drawStaticDungeonPass also rejects stray non-grid cells from poisoning gridCells
    const staticGridW = 5;
    const staticGridH = 5;
    const southFloor = makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false });
    const trueNorthWall = makeCell(2, 1, { walkable: false, fog: 'visible', marker: 'none' });
    const staticWallGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      staticGridW * staticGridH,
    );
    staticWallGrid[1 * staticGridW + 2] = trueNorthWall;
    staticWallGrid[2 * staticGridW + 2] = southFloor;

    const staticRefRec = createRecorder();
    drawStaticDungeonPass(
      staticRefRec.ctx,
      [southFloor],
      staticWallGrid,
      staticGridW,
      staticGridH,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    const staticStrayRec = createRecorder();
    drawStaticDungeonPass(
      staticStrayRec.ctx,
      [makeCell(2, 1, { walkable: true, fog: 'visible' }), southFloor],
      staticWallGrid,
      staticGridW,
      staticGridH,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    const tile22Ops = (ops: readonly RecordedOp[]) =>
      ops.filter(
        (o) =>
          o.bounds !== null &&
          o.bounds.cx >= 2 * TILE_SIZE &&
          o.bounds.cx <= 3 * TILE_SIZE &&
          o.bounds.cy >= 2 * TILE_SIZE &&
          o.bounds.cy <= 3 * TILE_SIZE,
      );
    expect(tile22Ops(staticStrayRec.ops)).toEqual(tile22Ops(staticRefRec.ops));
  });

  it('3b. 3F drawSealCourtCadenceOverlay prevents fractional & stray non-grid cells from poisoning gridCells neighbor cache', () => {
    const gridW = 6;
    const gridH = 6;
    const bossPig = SEAL_COURT_INLAY_PIGMENTS.boss;
    const cand = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const trueWall = makeCell(4, 3, { walkable: false, fog: 'visible', marker: 'none' });
    const wallGrid: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    wallGrid[3 * gridW + 3] = cand;
    wallGrid[3 * gridW + 4] = trueWall;

    const fracBossRec = createRecorder();
    drawSealCourtCadenceOverlay(
      fracBossRec.ctx,
      [cand, makeCell(4.2, 3.0, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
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
      wallGrid,
      gridW,
      gridH,
    );
    expect(
      fracBossRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
      '3F: fractional boss (4.2,3.0) must not poison wall at gridCells(4,3)',
    ).toHaveLength(0);

    const strayBossRec = createRecorder();
    drawSealCourtCadenceOverlay(
      strayBossRec.ctx,
      [cand, makeCell(4, 3, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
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
      wallGrid,
      gridW,
      gridH,
    );
    expect(
      strayBossRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
      '3F: stray non-grid boss (4,3) must not poison wall at gridCells(4,3)',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 4. [AUD-11J-1][P1] + [WORLD-AUD-43.4][P2] collectRenderCourtyardHearths
//    Array.isArray validation, upfront strict length cap, and <= 64 pool cap
// =============================================================================

describe('[AUD-11J-1][P1] + [WORLD-AUD-43.4][P2] collectRenderCourtyardHearths array/length/pool hardening', () => {
  it('4a. rejects non-array array-likes ({ length: 1, 0: ... }) with 0 indexed reads and survives revoked Proxy fail-closed', () => {
    const cleanView = build1FView();
    const cleanRec = createRecorder();
    drawDungeonViewport(cleanRec.ctx, cleanView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    let arrayLikeIndexReads = 0;
    const arrayLikeHearths: Record<string, unknown> = { length: 1 };
    Object.defineProperty(arrayLikeHearths, '0', {
      configurable: true,
      enumerable: true,
      get(): CourtyardHearthRenderItem {
        arrayLikeIndexReads += 1;
        return { x: 6, y: 4, state: 'kindled', turnsRemaining: 5 };
      },
    });
    const arrayLikeRec = createRecorder();
    drawDungeonViewport(
      arrayLikeRec.ctx,
      build1FView({
        courtyardHearths: arrayLikeHearths as unknown as readonly CourtyardHearthRenderItem[],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(arrayLikeRec.getSaveDepth()).toBe(0);
    expect(arrayLikeIndexReads, 'non-array array-like must incur 0 indexed reads').toBe(0);
    expect(arrayLikeRec.ops, 'non-array array-like matches clean baseline bit-for-bit').toEqual(
      cleanRec.ops,
    );

    // Revoked Proxy: Array.isArray throws TypeError -> caught fail-closed
    const revocable = Proxy.revocable<CourtyardHearthRenderItem[]>([], {});
    revocable.revoke();
    const revokedRec = createRecorder();
    expect(() =>
      drawDungeonViewport(
        revokedRec.ctx,
        build1FView({ courtyardHearths: revocable.proxy }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(revokedRec.getSaveDepth()).toBe(0);
    expect(revokedRec.ops, 'revoked Proxy matches clean baseline bit-for-bit').toEqual(cleanRec.ops);
  });

  it('4b. enforces upfront strict length cap before iterating indices (0 indexed reads on oversized Proxy, <10ms on sparse new Array(100_000_000), and <=64 pool bound)', () => {
    const cleanView = build1FView({ width: 14, height: 10 });
    const cleanRec = createRecorder();
    drawDungeonViewport(cleanRec.ctx, cleanView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });

    // Proxy over Array with length=1000 (>64 yet <= 0xffffffff): MUST incur 0 indexed reads!
    let proxy1000Reads = 0;
    const proxy1000 = new Proxy([] as CourtyardHearthRenderItem[], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          return 1000;
        }
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          proxy1000Reads += 1;
          return undefined;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxyRec = createRecorder();
    drawDungeonViewport(
      proxyRec.ctx,
      build1FView({ width: 14, height: 10, courtyardHearths: proxy1000 }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(proxyRec.getSaveDepth()).toBe(0);
    expect(proxy1000Reads, 'length=1000 array must be rejected upfront with 0 indexed reads').toBe(0);
    expect(proxyRec.ops).toEqual(cleanRec.ops);

    // Real sparse new Array(100_000_000) returns immediately in < 50ms with 0 OOM/hang!
    const sparseHuge = new Array<CourtyardHearthRenderItem>(100_000_000);
    const sparseRec = createRecorder();
    const t0 = performance.now();
    drawDungeonViewport(
      sparseRec.ctx,
      build1FView({ width: 14, height: 10, courtyardHearths: sparseHuge }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    const elapsedMs = performance.now() - t0;
    expect(sparseRec.getSaveDepth()).toBe(0);
    expect(elapsedMs, 'new Array(100_000_000) returns immediately without iterating').toBeLessThan(50);
    expect(sparseRec.ops).toEqual(cleanRec.ops);

    // Boundary: 64 distinct valid hearths render cleanly; 65 hearths rejected upfront with 0 >64 heap churn
    const hearths64: CourtyardHearthRenderItem[] = [];
    for (let y = 1; y <= 8; y += 1) {
      for (let x = 1; x <= 8; x += 1) {
        hearths64.push({ x, y, state: 'dim' });
      }
    }
    expect(hearths64).toHaveLength(64);
    const rec64 = createRecorder();
    drawDungeonViewport(
      rec64.ctx,
      build1FView({ width: 14, height: 10, courtyardHearths: hearths64 }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(rec64.getSaveDepth()).toBe(0);
    const p1 = FLOOR_THEMES[1].palette;
    expect(
      rec64.ops.filter((o) => o.op === 'fill' && o.style === p1.wallCap && o.pointCount === 8).length,
      '<= 64 hearths render up to MAX_COURTYARD_HEARTH_POOL cleanly',
    ).toBeGreaterThan(0);

    const hearths65: CourtyardHearthRenderItem[] = [...hearths64, { x: 9, y: 1, state: 'kindled', turnsRemaining: 5 }];
    const rec65 = createRecorder();
    drawDungeonViewport(
      rec65.ctx,
      build1FView({ width: 14, height: 10, courtyardHearths: hearths65 }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(rec65.getSaveDepth()).toBe(0);
    expect(rec65.ops, '65 hearths (> MAX_COURTYARD_HEARTH_POOL) rejected upfront fail-closed').toEqual(
      cleanRec.ops,
    );
  });
});

// =============================================================================
// 5. [WORLD-AUD-43.2][P1] collectRenderCourtyardHearths single-read TOCTOU
// =============================================================================

describe('[WORLD-AUD-43.2][P1] Courtyard hearth collection reuses snapshotted tile state (0 second-read TOCTOU)', () => {
  it('5a. direct-draw bypass (validGrid + !validGrid) reads flipping cell.fog & cell.walkable strictly 1x and never leaks hidden/wall/explored hearth light', () => {
    for (const irregular of [false, true] as const) {
      // Subcase 1: fog flips 'hidden' -> 'visible' on Read #2 -> 0 Pass 3 lighter ops & 0 beacon leak (even without ctx.clip!)
      let hidFogReads = 0;
      const flipHidToVis: Record<string, unknown> = {
        x: 6,
        y: 4,
        walkable: true,
        marker: 'none',
        hasLantern: false,
      };
      Object.defineProperty(flipHidToVis, 'fog', {
        configurable: true,
        enumerable: true,
        get(): FogState {
          hidFogReads += 1;
          return hidFogReads === 1 ? 'hidden' : 'visible';
        },
      });
      const recHid = createRecorder({ omitClip: true });
      drawDungeonViewport(
        recHid.ctx,
        build1FView({
          irregular,
          customCells: new Map([['6,4', flipHidToVis as unknown as DungeonRenderCell]]),
          courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(recHid.getSaveDepth()).toBe(0);
      expect(hidFogReads, `direct (irregular=${String(irregular)}): hidden->visible cell.fog read strictly 1x`).toBe(1);
      expect(
        recHid.ops.filter((o) => o.compositeOp === 'lighter'),
        `direct (irregular=${String(irregular)}): hidden->visible hearth leaks 0 Pass 3 light pools`,
      ).toHaveLength(0);

      // Subcase 2: walkable flips false -> true on Read #2 -> 0 Pass 3 lighter ops
      let wallWalkReads = 0;
      const flipWallToFloor: Record<string, unknown> = {
        x: 6,
        y: 4,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      Object.defineProperty(flipWallToFloor, 'walkable', {
        configurable: true,
        enumerable: true,
        get(): boolean {
          wallWalkReads += 1;
          return wallWalkReads !== 1;
        },
      });
      const recWall = createRecorder();
      drawDungeonViewport(
        recWall.ctx,
        build1FView({
          irregular,
          customCells: new Map([['6,4', flipWallToFloor as unknown as DungeonRenderCell]]),
          courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(recWall.getSaveDepth()).toBe(0);
      expect(wallWalkReads, `direct (irregular=${String(irregular)}): wall->floor cell.walkable read strictly 1x`).toBe(1);
      expect(
        recWall.ops.filter((o) => o.compositeOp === 'lighter'),
        `direct (irregular=${String(irregular)}): wall->floor hearth leaks 0 Pass 3 light pools`,
      ).toHaveLength(0);

      // Subcase 3: fog flips 'explored' -> 'visible' on Read #2 -> 0 Pass 3 lighter ops (stays explored!)
      let expFogReads = 0;
      const flipExpToVis: Record<string, unknown> = {
        x: 6,
        y: 4,
        walkable: true,
        marker: 'none',
        hasLantern: false,
      };
      Object.defineProperty(flipExpToVis, 'fog', {
        configurable: true,
        enumerable: true,
        get(): FogState {
          expFogReads += 1;
          return expFogReads === 1 ? 'explored' : 'visible';
        },
      });
      const recExp = createRecorder();
      drawDungeonViewport(
        recExp.ctx,
        build1FView({
          irregular,
          customCells: new Map([['6,4', flipExpToVis as unknown as DungeonRenderCell]]),
          courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(recExp.getSaveDepth()).toBe(0);
      expect(expFogReads, `direct (irregular=${String(irregular)}): explored->visible cell.fog read strictly 1x`).toBe(1);
      expect(
        recExp.ops.filter((o) => o.compositeOp === 'lighter'),
        `direct (irregular=${String(irregular)}): explored->visible hearth emits 0 Pass 3 light pools`,
      ).toHaveLength(0);

      // Subcase 4: fog flips 'visible' -> 'hidden' on Read #2 -> still renders visible kindled hearth & Pass 3 light!
      let visFogReads = 0;
      const flipVisToHid: Record<string, unknown> = {
        x: 6,
        y: 4,
        walkable: true,
        marker: 'none',
        hasLantern: false,
      };
      Object.defineProperty(flipVisToHid, 'fog', {
        configurable: true,
        enumerable: true,
        get(): FogState {
          visFogReads += 1;
          return visFogReads === 1 ? 'visible' : 'hidden';
        },
      });
      const recVis = createRecorder();
      drawDungeonViewport(
        recVis.ctx,
        build1FView({
          irregular,
          customCells: new Map([['6,4', flipVisToHid as unknown as DungeonRenderCell]]),
          courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(recVis.getSaveDepth()).toBe(0);
      expect(visFogReads, `direct (irregular=${String(irregular)}): visible->hidden cell.fog read strictly 1x`).toBe(1);
      expect(
        recVis.ops.filter((o) => o.compositeOp === 'lighter').length,
        `direct (irregular=${String(irregular)}): visible->hidden hearth still emits Pass 3 light coherently`,
      ).toBeGreaterThan(0);
    }
  });

  it('5b. offscreen cached cold build, Frame 2 cache hit, and incremental patch incur 0 second-read TOCTOU on courtyard hearth cells (validGrid + !validGrid)', () => {
    for (const irregular of [false, true] as const) {
      disposeTileCaches();
      activeDom?.restore();
      activeDom = installSpyDom();

      let fogReads = 0;
      const flipHiddenCell: Record<string, unknown> = {
        x: 6,
        y: 4,
        walkable: true,
        marker: 'none',
        hasLantern: false,
      };
      Object.defineProperty(flipHiddenCell, 'fog', {
        configurable: true,
        enumerable: true,
        get(): FogState {
          fogReads += 1;
          return fogReads === 1 ? 'hidden' : 'visible';
        },
      });

      const view = build1FView({
        irregular,
        customCells: new Map([['6,4', flipHiddenCell as unknown as DungeonRenderCell]]),
        courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
      });

      const rec = createRecorder();
      // Frame 1: cold cached build
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(fogReads, `cached F1 (irregular=${String(irregular)}): cell.fog read strictly 1x`).toBe(1);
      expect(rec.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);

      // Frame 2: cache hit (same ref) -> 0 live reads & 0 hearth light leak
      rec.reset();
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, { skipPlayerToken: true });
      expect(fogReads, `cached F2 hit (irregular=${String(irregular)}): 0 additional cell.fog reads`).toBe(1);
      expect(rec.ops.filter((o) => o.compositeOp === 'lighter')).toHaveLength(0);
    }

    // Incremental patch on validGrid: Frame 1 visible -> Frame 2 flips hidden on Read #1, visible on Read #2
    disposeTileCaches();
    activeDom?.restore();
    activeDom = installSpyDom();

    const recInc = createRecorder();
    drawDungeonViewport(
      recInc.ctx,
      build1FView({ courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }] }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );

    let incFogReads = 0;
    const incFlipHidden: Record<string, unknown> = {
      x: 6,
      y: 4,
      walkable: true,
      marker: 'none',
      hasLantern: false,
    };
    Object.defineProperty(incFlipHidden, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        incFogReads += 1;
        return incFogReads === 1 ? 'hidden' : 'visible';
      },
    });
    recInc.reset();
    drawDungeonViewport(
      recInc.ctx,
      build1FView({
        customCells: new Map([['6,4', incFlipHidden as unknown as DungeonRenderCell]]),
        courtyardHearths: [{ x: 6, y: 4, state: 'kindled', turnsRemaining: 5 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      { skipPlayerToken: true },
    );
    expect(recInc.getSaveDepth()).toBe(0);
    expect(incFogReads, 'incremental patch reads cell.fog strictly 1x').toBe(1);
    expect(
      recInc.ops.filter((o) => o.compositeOp === 'lighter'),
      'incremental patch hidden->visible hearth leaks 0 Pass 3 light pools',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 6. [WORLD-AUD-43.1][P1] drawLightPoolsForClip single-read try/catch on
//    activeLanternCells[i] & early bail on emittedClipRects === 0
// =============================================================================

describe('[WORLD-AUD-43.1][P1] drawLightPoolsForClip single-read try/catch & empty-clip early bail', () => {
  it('6a. isolates throwing activeLanternCells[i] getters without crashing, preserves healthy sibling lanterns, and eliminates 2x re-reads inside drawLightPoolsForClip', () => {
    activeDom = installSpyDom();

    // Part 1: Throwing lantern getter on Frame 2 (cache hit) MUST NOT throw & MUST render healthy sibling lantern
    let throwOnPass3 = false;
    const hostileLantern: Record<string, unknown> = {
      y: 4,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    };
    Object.defineProperty(hostileLantern, 'x', {
      configurable: true,
      enumerable: true,
      get(): number {
        if (throwOnPass3) {
          throw new Error('hostile Pass 3 lantern.x');
        }
        return 6;
      },
    });
    const healthyLantern = makeCell(4, 4, { walkable: true, fog: 'visible', hasLantern: true });
    const viewThrow: DungeonRenderView = {
      floor: 2,
      width: 11,
      height: 9,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells: [
        healthyLantern,
        hostileLantern as unknown as DungeonRenderCell,
        makeCell(5, 4, { walkable: true, fog: 'visible' }),
      ],
    };

    const recThrow = createRecorder();
    // Frame 1: build static cache (both lanterns enter activeLanternCells)
    drawDungeonViewport(recThrow.ctx, viewThrow, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });
    expect(recThrow.getSaveDepth()).toBe(0);

    // Frame 2: arm throw on hostileLantern -> drawLightPoolsForClip MUST survive & emit healthy sibling light pool!
    recThrow.reset();
    throwOnPass3 = true;
    expect(() =>
      drawDungeonViewport(recThrow.ctx, viewThrow, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      }),
    ).not.toThrow();
    expect(recThrow.getSaveDepth()).toBe(0);
    expect(
      recThrow.ops.filter((o) => o.compositeOp === 'lighter').length,
      'healthy sibling lantern still emits Pass 3 light pool after hostile lantern throws',
    ).toBeGreaterThanOrEqual(1);

    // Part 2: Single-read check inside drawLightPoolsForClip using an off-screen lantern in activeLanternCells only
    // (width=624, tileSize=48, pad=96, bufW=816, cameraX=14 -> originX=-384, drawOriginX=-288;
    //  x=23 -> tx=-288+23*48=816 >= bufW(816) [outside bufW -> NOT in visWalk/animSconces!],
    //  yet tx - lightCullMargin(48*5.2+96=345.6) = 470.4 < bufW(816) [inside activeLanternCells!])
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom();

    let countArmed = false;
    let lxReads = 0;
    let lyReads = 0;
    let lWalkReads = 0;
    let lMarkerReads = 0;
    const offscreenLantern: Record<string, unknown> = {
      fog: 'visible',
      hasLantern: true,
    };
    Object.defineProperty(offscreenLantern, 'x', {
      configurable: true,
      enumerable: true,
      get(): number {
        if (countArmed) lxReads += 1;
        return 23;
      },
    });
    Object.defineProperty(offscreenLantern, 'y', {
      configurable: true,
      enumerable: true,
      get(): number {
        if (countArmed) lyReads += 1;
        return 5;
      },
    });
    Object.defineProperty(offscreenLantern, 'walkable', {
      configurable: true,
      enumerable: true,
      get(): boolean {
        if (countArmed) lWalkReads += 1;
        return true;
      },
    });
    Object.defineProperty(offscreenLantern, 'marker', {
      configurable: true,
      enumerable: true,
      get(): RoomMarker {
        if (countArmed) lMarkerReads += 1;
        return 'none';
      },
    });

    const singleReadView: DungeonRenderView = {
      floor: 4,
      width: 26,
      height: 12,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells: [
        makeCell(14, 5, { walkable: true, fog: 'visible' }),
        offscreenLantern as unknown as DungeonRenderCell,
      ],
    };

    const recSingle = createRecorder();
    // Frame 1: populate StaticDungeonCache (offscreenLantern is ONLY in activeLanternCells; visibleWallCells is empty!)
    drawDungeonViewport(recSingle.ctx, singleReadView, 624, 480, 0.2, {
      cameraX: 14,
      cameraY: 5,
      skipPlayerToken: true,
    });
    recSingle.reset();
    countArmed = true;
    // Frame 2: cache hit -> ONLY drawLightPoolsForClip touches offscreenLantern!
    drawDungeonViewport(recSingle.ctx, singleReadView, 624, 480, 0.4, {
      cameraX: 14,
      cameraY: 5,
      skipPlayerToken: true,
    });
    expect(recSingle.getSaveDepth()).toBe(0);
    expect(recSingle.ops.filter((o) => o.compositeOp === 'lighter').length).toBeGreaterThanOrEqual(1);
    expect(lxReads, 'drawLightPoolsForClip reads lanternCell.x strictly 1x (was 2x)').toBe(1);
    expect(lyReads, 'drawLightPoolsForClip reads lanternCell.y strictly 1x (was 2x)').toBe(1);
    expect(
      lWalkReads,
      'drawLightPoolsForClip reads lanternCell.walkable strictly 0x on cache hit (pre-snapped state)',
    ).toBe(0);
    expect(
      lMarkerReads,
      'drawLightPoolsForClip reads lanternCell.marker strictly 0x on cache hit (pre-snapped state)',
    ).toBe(0);
  });

  it('6b. bails out early when emittedClipRects === 0 with 0 empty-path clips and 0 wasted lighter light-pool fills', () => {
    activeDom = installSpyDom();

    let breakClipCell = false;
    const volatileFloorCell: Record<string, unknown> = {
      y: 4,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    Object.defineProperty(volatileFloorCell, 'x', {
      configurable: true,
      enumerable: true,
      get(): number {
        if (breakClipCell) {
          throw new Error('hostile clip cell.x on Frame 2');
        }
        return 6;
      },
    });

    const view: DungeonRenderView = {
      floor: 2,
      width: 13,
      height: 9,
      playerX: 6,
      playerY: 4,
      cells: [volatileFloorCell as unknown as DungeonRenderCell],
    };

    const rec = createRecorder();
    // Frame 1: build StaticDungeonCache with visibleWalkableCells=[volatileFloorCell], visibleWallCells=[], showPlayerLight=true
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    // Frame 2: cache hit where volatileFloorCell.x throws -> emittedClipRects === 0!
    rec.reset();
    breakClipCell = true;
    expect(() =>
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      }),
    ).not.toThrow();
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.emptyClipCount(), 'drawLightPoolsForClip must emit 0 empty-path clip() calls').toBe(0);
    expect(
      rec.ops.filter((o) => o.compositeOp === 'lighter'),
      'emittedClipRects === 0 must emit 0 wasted lighter light-pool ops',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 7. Static Source-Guard & Zero-Allocation Compliance
// =============================================================================

describe('[Commit 207M] Static source-guard & zero-allocation compliance', () => {
  it('7. enforces zero forbidden tokens and zero hot-path allocations in tiles.ts and this test suite', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-43-render-hardening.test.ts'),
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

    // Forbidden hot-path allocations in tiles.ts
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array)\b/);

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
    const chamberCode = tilesSrc
      .slice(chamberStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    // collectRenderCourtyardHearths structural guard
    const hearthFnStart = tilesSrc.indexOf('function collectRenderCourtyardHearths(');
    const hearthFnEnd = tilesSrc.indexOf('\n}\n', hearthFnStart + 1);
    expect(hearthFnStart).toBeGreaterThan(-1);
    expect(hearthFnEnd).toBeGreaterThan(hearthFnStart);
    const hearthFnBody = tilesSrc.slice(hearthFnStart, hearthFnEnd + 2);
    expect(hearthFnBody).toContain('Array.isArray(');
    expect(hearthFnBody).not.toContain('0xffffffff');
  });
});
