import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  CHAMBER_FRAMING_PIGMENTS,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_INLAY_PIGMENTS,
  SEAL_COURT_VERDIGRIS_PATINA,
  STELE_JADE_VEIL_COLD,
  STELE_JADE_VEIL_WARM_OASIS,
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  drawSteleCloisterJadeVeilOverlay,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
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
  readonly points: readonly Point2D[];
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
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

function createRecorder(opts: { readonly omitDrawImage?: boolean } = {}): RecorderHandle {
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
      pendingPoints.push(
        { x: x + tx - r, y: y + ty - r },
        { x: x + tx + r, y: y + ty + r },
      );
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
        points: [],
        clipRects: activeClipRects.slice(),
      });
    },
    fill(): void {
      ops.push({
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: computePointsBounds(pendingPoints),
        points: pendingPoints.slice(),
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
        points: pendingPoints.slice(),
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
        points: [
          { x: rx, y: ry },
          { x: rx + w, y: ry + h },
        ],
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
        points: [
          { x: rx, y: ry },
          { x: rx + w, y: ry + h },
        ],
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
  };

  if (opts.omitDrawImage !== true) {
    raw.drawImage = (_img: unknown, dx: number, dy: number): void => {
      checkFinite('drawImage', [dx, dy]);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: { minX: dx, maxX: dx, minY: dy, maxY: dy, cx: dx, cy: dy },
        points: [],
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
    createElement(tag: string): unknown {
      if (tag !== 'canvas') {
        return {};
      }
      const ctxHandle = createRecorder();
      const entry = {
        width: 0,
        height: 0,
        ctxHandle,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? ctxHandle.ctx : null;
        },
      };
      canvases.push(entry);
      return entry;
    },
  };

  return {
    canvases,
    restore: (): void => {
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
  overrides: {
    walkable?: boolean;
    fog?: FogState;
    marker?: RoomMarker;
    hasLantern?: boolean;
    isCorridor?: boolean;
    framingMarker?: DungeonRenderCell['framingMarker'];
  } = {},
): DungeonRenderCell {
  const cell: {
    x: number;
    y: number;
    walkable: boolean;
    fog: FogState;
    marker: RoomMarker;
    hasLantern: boolean;
    isCorridor?: boolean;
    framingMarker?: DungeonRenderCell['framingMarker'];
  } = {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
  if (overrides.isCorridor !== undefined) {
    cell.isCorridor = overrides.isCorridor;
  }
  if (overrides.framingMarker !== undefined) {
    cell.framingMarker = overrides.framingMarker;
  }
  return cell;
}

function makeThrowingCell(
  x: number,
  y: number,
  throwingProp: 'walkable' | 'fog' | 'marker',
  base: {
    walkable?: boolean;
    fog?: FogState;
    marker?: RoomMarker;
    hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  const obj: Record<string, unknown> = {
    x,
    y,
    walkable: base.walkable ?? true,
    fog: base.fog ?? 'hidden',
    marker: base.marker ?? 'none',
    hasLantern: base.hasLantern ?? false,
  };
  Object.defineProperty(obj, throwingProp, {
    enumerable: true,
    configurable: true,
    get(): unknown {
      throw new Error(`boom-${throwingProp}`);
    },
  });
  return obj as unknown as DungeonRenderCell;
}

interface SpyCellHandle {
  readonly cell: DungeonRenderCell;
  readonly counts: {
    x: number;
    y: number;
    fog: number;
    walkable: number;
    marker: number;
    hasLantern: number;
    isCorridor: number;
  };
  readonly reset: () => void;
}

function makeSpyCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
    readonly isCorridor?: boolean;
    readonly flipFogOnRead2?: FogState;
    readonly flipWalkableOnRead2?: boolean;
    readonly flipXOnRead?: { readonly fromRead: number; readonly toX: number };
  } = {},
): SpyCellHandle {
  const counts = { x: 0, y: 0, fog: 0, walkable: 0, marker: 0, hasLantern: 0, isCorridor: 0 };
  const baseFog: FogState = opts.fog ?? 'visible';
  const baseWalkable = opts.walkable ?? true;
  const baseMarker: RoomMarker = opts.marker ?? 'none';
  const baseLantern = opts.hasLantern ?? false;
  const baseIsCorridor = opts.isCorridor;

  const obj: Record<string, unknown> = {};
  Object.defineProperty(obj, 'x', {
    enumerable: true,
    configurable: true,
    get(): number {
      counts.x += 1;
      if (opts.flipXOnRead !== undefined && counts.x >= opts.flipXOnRead.fromRead) {
        return opts.flipXOnRead.toX;
      }
      return x;
    },
  });
  Object.defineProperty(obj, 'y', {
    enumerable: true,
    configurable: true,
    get(): number {
      counts.y += 1;
      return y;
    },
  });
  Object.defineProperty(obj, 'fog', {
    enumerable: true,
    configurable: true,
    get(): FogState {
      counts.fog += 1;
      if (opts.flipFogOnRead2 !== undefined && counts.fog >= 2) {
        return opts.flipFogOnRead2;
      }
      return baseFog;
    },
  });
  Object.defineProperty(obj, 'walkable', {
    enumerable: true,
    configurable: true,
    get(): boolean {
      counts.walkable += 1;
      if (opts.flipWalkableOnRead2 !== undefined && counts.walkable >= 2) {
        return opts.flipWalkableOnRead2;
      }
      return baseWalkable;
    },
  });
  Object.defineProperty(obj, 'marker', {
    enumerable: true,
    configurable: true,
    get(): RoomMarker {
      counts.marker += 1;
      return baseMarker;
    },
  });
  Object.defineProperty(obj, 'hasLantern', {
    enumerable: true,
    configurable: true,
    get(): boolean {
      counts.hasLantern += 1;
      return baseLantern;
    },
  });
  if (baseIsCorridor !== undefined) {
    Object.defineProperty(obj, 'isCorridor', {
      enumerable: true,
      configurable: true,
      get(): boolean {
        counts.isCorridor += 1;
        return baseIsCorridor;
      },
    });
  }

  return {
    cell: obj as unknown as DungeonRenderCell,
    counts,
    reset: () => {
      counts.x = 0;
      counts.y = 0;
      counts.fog = 0;
      counts.walkable = 0;
      counts.marker = 0;
      counts.hasLantern = 0;
      counts.isCorridor = 0;
    },
  };
}

function countCadenceBezels(ops: readonly RecordedOp[]): number {
  return ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET).length;
}

function extractRuneCoords(
  ops: readonly RecordedOp[],
  originX: number,
  originY: number,
  tileSize: number,
): string[] {
  const coords: string[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op === undefined || op.op !== 'stroke' || op.style !== SEAL_COURT_VERDIGRIS_PATINA) {
      continue;
    }
    if (op.bounds === null) {
      continue;
    }
    const gx = Math.floor((op.bounds.cx - originX) / tileSize);
    const gy = Math.floor((op.bounds.cy - originY) / tileSize);
    coords.push(`${gx},${gy}`);
  }
  return coords;
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. [WORLD-AUD-52.1][P1] Fractional-to-Integer Coordinate Aliasing in
//    useAllCellsMap & useStandaloneDedupMap (3F Cadence + 2F/4F/5F Chamber Framing)
// =============================================================================

describe('[WORLD-AUD-52.1][P1] Fractional-to-integer key isolation in useAllCellsMap & useStandaloneDedupMap', () => {
  const allFramingFloors: readonly FloorNumber[] = [2, 3, 4, 5];

  const getPigment = (floor: FloorNumber, kind: 'vault' | 'boss'): { apron: string; rail: string } => {
    if (floor === 3) {
      return SEAL_COURT_INLAY_PIGMENTS[kind];
    }
    return CHAMBER_FRAMING_PIGMENTS[floor as 2 | 4 | 5][kind];
  };

  const runFramingOverlay = (
    floor: FloorNumber,
    rec: RecorderHandle,
    visibleWalkableCells: readonly DungeonRenderCell[],
    allCells: readonly DungeonRenderCell[] | null,
    patrolLanterns?: readonly PatrolLanternRenderItem[],
  ): void => {
    const theme = FLOOR_THEMES[floor];
    if (floor === 3) {
      drawSealCourtCadenceOverlay(
        rec.ctx,
        visibleWalkableCells,
        0,
        0,
        TILE_SIZE,
        theme,
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        undefined,
        patrolLanterns,
        null,
        0,
        0,
        null,
        allCells,
      );
    } else {
      drawSpecialRoomChamberFramingOverlay(
        rec.ctx,
        visibleWalkableCells,
        0,
        0,
        TILE_SIZE,
        theme,
        0.5,
        VIEWPORT.width,
        VIEWPORT.height,
        null,
        0,
        0,
        null,
        allCells,
        null,
      );
    }
  };

  it('1a. useAllCellsMap blocks fractional eviction of exact-integer allCells anchors, blocks fractional allCells/visible boss aliasing, and preserves exact-integer tombstones & last-wins', () => {
    for (const floor of allFramingFloors) {
      const vaultPig = getPigment(floor, 'vault');
      const bossPig = getPigment(floor, 'boss');
      const plain01 = makeCell(0, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const fracPlain12 = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const fracBoss12 = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });
      const intVault11 = makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
      const intHidden11 = makeCell(1, 1, { walkable: true, fog: 'hidden', marker: 'none', isCorridor: false });

      // (i) Fractional plain (1.2,1) in visibleWalkableCells MUST NOT evict exact-integer vault (1,1) in allCells
      const recEvict = createRecorder();
      runFramingOverlay(floor, recEvict, [plain01, fracPlain12], [intVault11]);
      expect(recEvict.getSaveDepth()).toBe(0);
      expect(recEvict.nonFiniteCalls).toEqual([]);
      const evictVaultOps = recEvict.ops.filter(
        (o) => o.style === vaultPig.apron || o.style === vaultPig.rail,
      );
      expect(
        evictVaultOps.length,
        `F${floor} useAllCellsMap: fractional (1.2,1) must not evict exact-integer vault (1,1) in allCells`,
      ).toBe(2);

      // (ii) Fractional boss (1.2,1) in allCells MUST NOT round/alias into integer (1,1) for (0,1)
      const recFracAll = createRecorder();
      runFramingOverlay(floor, recFracAll, [plain01], [fracBoss12]);
      expect(recFracAll.getSaveDepth()).toBe(0);
      const fracAllBossOps = recFracAll.ops.filter(
        (o) => o.style === bossPig.apron || o.style === bossPig.rail,
      );
      expect(
        fracAllBossOps,
        `F${floor} useAllCellsMap: fractional allCells boss (1.2,1) must not alias integer (1,1)`,
      ).toHaveLength(0);

      // (iii) Fractional visible boss (1.2,1) in visibleWalkableCells MUST NOT alias hidden integer (1,1) in allCells (FoW leak)
      const recFracVis = createRecorder();
      runFramingOverlay(floor, recFracVis, [plain01, fracBoss12], [intHidden11]);
      expect(recFracVis.getSaveDepth()).toBe(0);
      const fracVisBossOps = recFracVis.ops.filter(
        (o) => o.style === bossPig.apron || o.style === bossPig.rail,
      );
      expect(
        fracVisBossOps,
        `F${floor} useAllCellsMap: fractional visibleWalkableCells boss (1.2,1) must not alias hidden integer (1,1)`,
      ).toHaveLength(0);

      // (iv) Locked invariant: exact-integer hidden tombstone (1,1) in visibleWalkableCells STILL beats stale allCells vault (1,1) with 0 stale fog reads
      const staleVaultSpy = makeSpyCell(1, 1, {
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        isCorridor: false,
      });
      const recTomb = createRecorder();
      runFramingOverlay(floor, recTomb, [plain01, intHidden11], [staleVaultSpy.cell]);
      expect(recTomb.getSaveDepth()).toBe(0);
      expect(
        recTomb.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail),
        `F${floor} useAllCellsMap: exact-integer hidden tombstone (1,1) still beats stale allCells vault (1,1)`,
      ).toHaveLength(0);
      expect(
        staleVaultSpy.counts.fog,
        `F${floor} useAllCellsMap: tombstoned allCells vault incurs 0 redundant fog reads`,
      ).toBe(0);

      // (v) Last-wins within allCells itself: [vault(1,1), hidden(1,1)] in allCells emits 0 vault ops
      const recAllLastWins = createRecorder();
      runFramingOverlay(floor, recAllLastWins, [plain01], [intVault11, intHidden11]);
      expect(recAllLastWins.getSaveDepth()).toBe(0);
      expect(
        recAllLastWins.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail),
        `F${floor} useAllCellsMap: last-wins [vault(1,1), hidden(1,1)] inside allCells emits 0 vault ops`,
      ).toHaveLength(0);

      // (vi) Fractional candidate (3.4,3) still falls back to exact-integer allCells vault (2,3),
      //      unless an exact-fractional hidden tombstone (2.4,3) exists in visibleWalkableCells
      const fracCand34 = makeCell(3.4, 3, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const vault23 = makeCell(2, 3, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
      const hidden24 = makeCell(2.4, 3, { walkable: true, fog: 'hidden', marker: 'none', isCorridor: false });

      const recFracFallback = createRecorder();
      runFramingOverlay(floor, recFracFallback, [fracCand34], [vault23]);
      expect(
        recFracFallback.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail).length,
        `F${floor} useAllCellsMap: fractional candidate (3.4,3) falls back to exact-integer vault (2,3)`,
      ).toBe(2);

      const recFracExactTomb = createRecorder();
      runFramingOverlay(floor, recFracExactTomb, [fracCand34, hidden24], [vault23]);
      expect(
        recFracExactTomb.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail),
        `F${floor} useAllCellsMap: exact-fractional hidden (2.4,3) blocks fallback to integer vault (2,3)`,
      ).toHaveLength(0);
    }
  });

  it('1b. useStandaloneDedupMap prevents fractional plain (1.2,1) from suppressing integer vault (1,1) and prevents fractional boss (1.2,1) from aliasing integer (1,1)', () => {
    for (const floor of allFramingFloors) {
      const vaultPig = getPigment(floor, 'vault');
      const bossPig = getPigment(floor, 'boss');
      const plain01 = makeCell(0, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const fracCand02 = makeCell(0.2, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const intVault11 = makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
      const intHidden11 = makeCell(1, 1, { walkable: true, fog: 'hidden', marker: 'none', isCorridor: false });
      const fracPlain12 = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const fracBoss12 = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });

      // (i) Trailing fractional plain (1.2,1) MUST NOT suppress visible integer vault (1,1) for (0,1)
      const recVault = createRecorder();
      runFramingOverlay(floor, recVault, [plain01, intVault11, fracPlain12], null);
      expect(recVault.getSaveDepth()).toBe(0);
      expect(
        recVault.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail).length,
        `F${floor} useStandaloneDedupMap: fractional plain (1.2,1) must not suppress visible integer vault (1,1)`,
      ).toBe(2);

      // (ii) Trailing fractional visible boss (1.2,1) MUST NOT alias hidden integer (1,1) for (0,1) (FoW leak)
      const recBossLeak = createRecorder();
      runFramingOverlay(floor, recBossLeak, [plain01, intHidden11, fracBoss12], null);
      expect(recBossLeak.getSaveDepth()).toBe(0);
      expect(
        recBossLeak.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
        `F${floor} useStandaloneDedupMap: fractional boss (1.2,1) must not alias hidden integer (1,1)`,
      ).toHaveLength(0);

      // (iii) Fractional boss (1.2,1) alone MUST NOT alias absent integer (1,1) for (0,1),
      //       while fractional candidate (0.2,1) DOES frame from exact fractional boss (1.2,1)
      const recIsolate = createRecorder();
      runFramingOverlay(floor, recIsolate, [plain01, fracCand02, intHidden11, fracBoss12], null);
      expect(recIsolate.getSaveDepth()).toBe(0);
      const bossOps = recIsolate.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail);
      const opsOnInt01 = bossOps.filter(
        (o) =>
          o.bounds !== null &&
          o.bounds.cx >= 0 &&
          o.bounds.cx < TILE_SIZE * 0.6 &&
          o.bounds.cy >= TILE_SIZE &&
          o.bounds.cy <= TILE_SIZE * 2,
      );
      expect(
        opsOnInt01,
        `F${floor} useStandaloneDedupMap: integer candidate (0,1) receives 0 boss ops from fractional boss (1.2,1)`,
      ).toHaveLength(0);
      expect(
        bossOps.length,
        `F${floor} useStandaloneDedupMap: fractional candidate (0.2,1) receives exact 2 boss ops from fractional boss (1.2,1)`,
      ).toBe(2);
    }

    // (iv) 3F Step 0c patrol under useStandaloneDedupMap & useAllCellsMap:
    //      exact fractional hidden (5.2,5) rejects patrol (5.2,5) so altar (5,5) still draws its 1 focal bezel
    const altar55 = makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'altar', isCorridor: false });
    const hidden52 = makeCell(5.2, 5, { walkable: true, fog: 'hidden', marker: 'none', isCorridor: false });
    const patrol52: readonly PatrolLanternRenderItem[] = [{ x: 5.2, y: 5, lightRadius: 3 }];

    const recStandalonePatrol = createRecorder();
    runFramingOverlay(3, recStandalonePatrol, [hidden52, altar55], null, patrol52);
    expect(countCadenceBezels(recStandalonePatrol.ops)).toBe(1);

    const recAllCellsPatrol = createRecorder();
    runFramingOverlay(3, recAllCellsPatrol, [altar55], [altar55, hidden52], patrol52);
    expect(countCadenceBezels(recAllCellsPatrol.ops)).toBe(1);
  });
});

// =============================================================================
// 2. [WORLD-AUD-52.3][P1] 3F Patrol Lantern Collectors: Exact Fractional Lookup,
//    Integer Aliasing Fix, and Reverse Last-Wins Deduplication / Tombstoning
// =============================================================================

describe('[WORLD-AUD-52.3][P1] 3F patrol lantern exact fractional lookup, integer aliasing fix, and coordinate dedup/tombstoning', () => {
  it('2a. 3F drawDungeonViewport & standalone drawSealCourtAmbientOverlay reject fractional patrol (5.2,5) over hidden/throwing (5.2,5) in parity with cadence Step 0c (F1 <= 1x, F2 = 0x reads)', () => {
    // (i) Full 3F drawDungeonViewport non-grid (direct + cached F1 & F2 cache hit)
    for (const useDom of [false, true]) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      if (useDom) {
        activeDom = installSpyDom();
      }

      const altar55Spy = makeSpyCell(5, 5, {
        walkable: true,
        fog: 'visible',
        marker: 'altar',
        isCorridor: false,
      });
      const hidden52Spy = makeSpyCell(5.2, 5, {
        walkable: true,
        fog: 'hidden',
        marker: 'none',
        isCorridor: false,
      });
      const flank45 = makeCell(4, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const flank65 = makeCell(6, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
      const nonGridMarker = makeCell(-1, -1, { walkable: false, fog: 'hidden' });

      const viewWithHiddenFracPatrol: DungeonRenderView = {
        floor: 3,
        width: 9,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [nonGridMarker, altar55Spy.cell, flank45, flank65, hidden52Spy.cell],
        patrolLanterns: [{ x: 5.2, y: 5, lightRadius: 3 }],
      };

      const recF1 = createRecorder({ omitDrawImage: !useDom });
      drawDungeonViewport(recF1.ctx, viewWithHiddenFracPatrol, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(recF1.getSaveDepth()).toBe(0);
      expect(recF1.nonFiniteCalls).toEqual([]);
      expect(
        recF1.ops.filter((o) => o.compositeOp === 'lighter'),
        `useDom=${String(useDom)} F1: hidden fractional (5.2,5) must reject patrol -> 0 Pass 3 lighter light pools`,
      ).toHaveLength(0);
      expect(
        countCadenceBezels(recF1.ops),
        `useDom=${String(useDom)} F1: cadence Step 0c parity -> altar (5,5) still draws 1 bezel`,
      ).toBe(1);
      // Ambient verdigris runes: only altar (5,5) should emit (NOT odd-parity flanks (4,5) / (6,5)!)
      expect(
        recF1.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
        `useDom=${String(useDom)} F1: ambient overlay must NOT emit patrol-flank verdigris runes for rejected (5.2,5)`,
      ).toBe(1);
      expect(altar55Spy.counts.fog, `useDom=${String(useDom)} F1 altar.fog read <= 1x`).toBeLessThanOrEqual(1);
      expect(hidden52Spy.counts.fog, `useDom=${String(useDom)} F1 hidden(5.2,5).fog read <= 1x`).toBeLessThanOrEqual(1);

      if (useDom) {
        altar55Spy.reset();
        hidden52Spy.reset();
        recF1.reset();
        drawDungeonViewport(recF1.ctx, viewWithHiddenFracPatrol, VIEWPORT.width, VIEWPORT.height, 0.7, {
          skipPlayerToken: true,
        });
        expect(recF1.getSaveDepth()).toBe(0);
        expect(
          recF1.ops.filter((o) => o.compositeOp === 'lighter'),
          'F2 cache hit: hidden fractional (5.2,5) still emits 0 Pass 3 lighter pools',
        ).toHaveLength(0);
        expect(
          recF1.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA).length,
          'F2 cache hit: ambient overlay still emits only altar (5,5) rune (no flank leaks)',
        ).toBe(1);
        expect(altar55Spy.counts.fog, 'F2 cache hit altar.fog 0 live re-reads').toBe(0);
        expect(hidden52Spy.counts.fog, 'F2 cache hit hidden(5.2,5).fog 0 live re-reads').toBe(0);
      }
    }

    // (ii) Standalone drawSealCourtAmbientOverlay: fractional patrol (5.2,5) over hidden OR throwing (5.2,5)
    //      via cellLookup, visibleWalkableCells, AND allCells emits 0 verdigris runes on odd-parity flank (4,5).
    const theme3 = FLOOR_THEMES[3];
    const vis55 = makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'none' });
    const flank45 = makeCell(4, 5, { walkable: true, fog: 'visible', marker: 'none' }); // odd parity (4+5=9) -> only emits if patrol leaks!
    const hidden52 = makeCell(5.2, 5, { walkable: true, fog: 'hidden', marker: 'none' });
    const throwingFog52 = makeThrowingCell(5.2, 5, 'fog', { walkable: true });
    const throwingWalk52 = makeThrowingCell(5.2, 5, 'walkable', { fog: 'visible' });
    const patrol52: readonly PatrolLanternRenderItem[] = [{ x: 5.2, y: 5, lightRadius: 3 }];

    // Positive control: without (5.2,5), gliding patrol (5.2,5) over visible (5,5) DOES emit rune on flank (4,5)
    const ctrlRec = createRecorder();
    drawSealCourtAmbientOverlay(
      ctrlRec.ctx,
      [vis55, flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      patrol52,
    );
    expect(extractRuneCoords(ctrlRec.ops, 0, 0, TILE_SIZE)).toContain('4,5');

    // cellLookup cases (hidden + throwing .fog + throwing .walkable)
    for (const [label, cell52] of [
      ['cellLookup hidden (5.2,5)', hidden52],
      ['cellLookup throwing.fog (5.2,5)', throwingFog52],
      ['cellLookup throwing.walkable (5.2,5)', throwingWalk52],
    ] as const) {
      const lookup = new Map<string, DungeonRenderCell>([
        ['5,5', vis55],
        ['4,5', flank45],
        ['5.2,5', cell52],
      ]);
      const rec = createRecorder();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        [flank45],
        0,
        0,
        TILE_SIZE,
        theme3,
        0.8,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        patrol52,
        null,
        0,
        0,
        lookup,
        null,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(extractRuneCoords(rec.ops, 0, 0, TILE_SIZE), `${label} must emit 0 runes on flank (4,5)`).toEqual([]);
    }

    // visibleWalkableCells standalone cases (hidden/throwing (5.2,5) BEFORE visible (5,5) AND AFTER visible (5,5))
    for (const [label, visList] of [
      ['visibleWalkableCells [hidden(5.2,5), visible(5,5), flank(4,5)]', [hidden52, vis55, flank45]],
      ['visibleWalkableCells [throwing(5.2,5), visible(5,5), flank(4,5)]', [throwingFog52, vis55, flank45]],
      ['visibleWalkableCells [visible(5,5), hidden(5.2,5), flank(4,5)]', [vis55, hidden52, flank45]],
    ] as const) {
      const rec = createRecorder();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        visList,
        0,
        0,
        TILE_SIZE,
        theme3,
        0.8,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        patrol52,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(extractRuneCoords(rec.ops, 0, 0, TILE_SIZE), `${label} must emit 0 runes on flank (4,5)`).toEqual([]);
    }

    // allCells standalone case
    const allRec = createRecorder();
    drawSealCourtAmbientOverlay(
      allRec.ctx,
      [flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      patrol52,
      null,
      0,
      0,
      null,
      [hidden52, vis55, flank45],
    );
    expect(extractRuneCoords(allRec.ops, 0, 0, TILE_SIZE)).toEqual([]);

    // Same-tile shortcut guard: [(5,5), (4.6,5)] where (5,5) is visible and (4.6,5) is hidden:
    // dark-hall plinth (2,6) is ONLY lit by (4.6,5, r=3 -> effR=2.16, d2=2.1^2+0.5^2=4.66 <= 4.6656)
    // and OUTSIDE (5,5, r=3 -> d2=2.5^2+0.5^2=6.50 > 4.6656). Rejected (4.6,5) MUST NOT suppress (2,6)!
    const darkPlinth26 = makeCell(2, 6, { walkable: true, fog: 'visible', marker: 'none' });
    const hidden46 = makeCell(4.6, 5, { walkable: true, fog: 'hidden', marker: 'none' });
    const lookupSameTile = new Map<string, DungeonRenderCell>([
      ['5,5', vis55],
      ['4.6,5', hidden46],
      ['4,5', flank45],
      ['2,6', darkPlinth26],
    ]);
    const recSameTile = createRecorder();
    drawSealCourtAmbientOverlay(
      recSameTile.ctx,
      [vis55, flank45, darkPlinth26],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        { x: 5, y: 5, lightRadius: 3 },
        { x: 4.6, y: 5, lightRadius: 3 },
      ],
      null,
      0,
      0,
      lookupSameTile,
      null,
    );
    expect(recSameTile.getSaveDepth()).toBe(0);
    expect(
      extractRuneCoords(recSameTile.ops, 0, 0, TILE_SIZE),
      'sameTileIndex shortcut must not admit hidden fractional (4.6,5) to suppress dark plinth (2,6)',
    ).toContain('2,6');
  });

  it('2b. drawSealCourtAmbientOverlay blocks integer patrol (5,5) from aliasing trailing fractional visible cell (5.2,5) over hidden/absent (5,5)', () => {
    const theme3 = FLOOR_THEMES[3];
    const hidden55 = makeCell(5, 5, { walkable: true, fog: 'hidden', marker: 'none' });
    const vis55 = makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'none' });
    const visFrac52 = makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'none' });
    const flank45 = makeCell(4, 5, { walkable: true, fog: 'visible', marker: 'none' }); // odd parity (4+5=9)
    const intPatrol55: readonly PatrolLanternRenderItem[] = [{ x: 5, y: 5, lightRadius: 3 }];

    // Repro 1: visibleWalkableCells = [hidden(5,5), visible(5.2,5), flank(4,5)] -> 0 runes!
    const recVis = createRecorder();
    drawSealCourtAmbientOverlay(
      recVis.ctx,
      [hidden55, visFrac52, flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      intPatrol55,
    );
    expect(recVis.getSaveDepth()).toBe(0);
    expect(
      extractRuneCoords(recVis.ops, 0, 0, TILE_SIZE),
      'integer patrol (5,5) over hidden (5,5) must NOT be confirmed visible by trailing fractional (5.2,5)',
    ).toEqual([]);

    // Repro 2: visibleWalkableCells = [visible(5.2,5), flank(4,5)] (absent integer (5,5)) -> 0 runes!
    const recAbsent = createRecorder();
    drawSealCourtAmbientOverlay(
      recAbsent.ctx,
      [visFrac52, flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      intPatrol55,
    );
    expect(
      extractRuneCoords(recAbsent.ops, 0, 0, TILE_SIZE),
      'integer patrol (5,5) with absent (5,5) must NOT match fractional (5.2,5)',
    ).toEqual([]);

    // Repro 3: allCells = [hidden(5,5), visible(5.2,5)] -> 0 runes!
    const recAll = createRecorder();
    drawSealCourtAmbientOverlay(
      recAll.ctx,
      [flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      intPatrol55,
      null,
      0,
      0,
      null,
      [hidden55, visFrac52],
    );
    expect(
      extractRuneCoords(recAll.ops, 0, 0, TILE_SIZE),
      'allCells scan: integer patrol (5,5) must NOT match fractional (5.2,5)',
    ).toEqual([]);

    // Positive control: [hidden(5,5), visible(5,5), flank(4,5)] -> last-wins exact integer (5,5) DOES light flank (4,5)
    const recCtrl = createRecorder();
    drawSealCourtAmbientOverlay(
      recCtrl.ctx,
      [hidden55, vis55, flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      intPatrol55,
    );
    expect(extractRuneCoords(recCtrl.ops, 0, 0, TILE_SIZE)).toContain('4,5');
  });

  it('2c. [C208D-R1-1][P1] Full 3-pass patrol lantern parity (beacons + Pass 3 pools + Pass 2a-seal runes + Pass 2a-cadence bezels) on exact-coord throwing tombstones, max-wins duplicates, gliding siblings, and trailing hidden fractional cells', () => {
    const buildGridCells = (
      nonGrid: boolean,
      altarAt55 = false,
      width = 9,
      height = 9,
    ): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = nonGrid
        ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
        : [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          cells.push(
            makeCell(x, y, {
              walkable: !border,
              fog: 'visible',
              marker: altarAt55 && x === 5 && y === 5 ? 'altar' : 'none',
              isCorridor: false,
            }),
          );
        }
      }
      return cells;
    };

    for (const nonGrid of [false, true]) {
      disposeTileCaches();
      const cells = buildGridCells(nonGrid, true);
      const noPatrolView: DungeonRenderView = {
        floor: 3,
        width: 9,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        patrolLanterns: [],
      };
      const baseView: DungeonRenderView = {
        ...noPatrolView,
        patrolLanterns: [{ x: 5, y: 5, lightRadius: 3 }],
      };
      const dupView: DungeonRenderView = {
        ...noPatrolView,
        patrolLanterns: [
          { x: 5, y: 5, lightRadius: 3 },
          { x: 5, y: 5, lightRadius: 3 },
        ],
      };

      const noPatrolRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(noPatrolRec.ctx, noPatrolView, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      });
      const singleRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(singleRec.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      });
      const dupRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(dupRec.ctx, dupView, VIEWPORT.width, VIEWPORT.height, 0.4, {
        skipPlayerToken: true,
      });
      expect(dupRec.getSaveDepth()).toBe(0);
      expect(dupRec.nonFiniteCalls).toEqual([]);

      const singleLighters = singleRec.ops.filter((o) => o.compositeOp === 'lighter').length;
      const dupLighters = dupRec.ops.filter((o) => o.compositeOp === 'lighter').length;
      expect(singleLighters, `nonGrid=${String(nonGrid)} single patrol emits Pass 3 lighter pools`).toBeGreaterThan(0);
      expect(
        dupLighters,
        `nonGrid=${String(nonGrid)} duplicate [{5,5},{5,5}] must emit strictly 1x Pass 3 lighter pools (not 2x)`,
      ).toBe(singleLighters);

      const singleDrawOps = singleRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length;
      const dupDrawOps = dupRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length;
      expect(
        dupDrawOps,
        `nonGrid=${String(nonGrid)} duplicate [{5,5},{5,5}] must emit strictly 1x beacon + 1x light pool`,
      ).toBe(singleDrawOps);

      // (i) Trailing throwing lightRadius getter at exact (5,5) tombstones earlier valid (5,5)
      //     across ALL 3 passes: 0 Pass 3 lighter pools, 0 beacons, 0 patrol verdigris flanks
      //     (matches patrol-free baseline), and altar (5,5) bezel is NOT suppressed!
      const throwingPatrol: PatrolLanternRenderItem = {
        x: 5,
        y: 5,
        get lightRadius(): number {
          throw new Error('boom-patrol-radius');
        },
      };
      const tombRec = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        tombRec.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [{ x: 5, y: 5, lightRadius: 3 }, throwingPatrol],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      expect(tombRec.getSaveDepth()).toBe(0);
      expect(
        tombRec.ops.filter((o) => o.compositeOp === 'lighter'),
        `nonGrid=${String(nonGrid)} trailing throwing patrol at (5,5) -> 0 Pass 3 lighter ops`,
      ).toHaveLength(0);
      expect(
        tombRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA),
        `nonGrid=${String(nonGrid)} trailing throwing patrol at (5,5) -> Pass 2a-seal matches patrol-free baseline`,
      ).toEqual(
        noPatrolRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA),
      );
      expect(
        countCadenceBezels(tombRec.ops),
        `nonGrid=${String(nonGrid)} trailing throwing patrol at (5,5) -> Pass 2a-cadence does NOT suppress altar bezel`,
      ).toBe(countCadenceBezels(noPatrolRec.ops));

      // (ii) Duplicate exact (5,5) with different radii [r=5, r=2] vs [r=2, r=5] merges
      //      order-independently to strictly 1x max-wins r=5 across ALL 3 passes!
      const recR52 = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        recR52.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [
            { x: 5, y: 5, lightRadius: 5 },
            { x: 5, y: 5, lightRadius: 2 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      const recR25 = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        recR25.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [
            { x: 5, y: 5, lightRadius: 2 },
            { x: 5, y: 5, lightRadius: 5 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      const recR5Only = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        recR5Only.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [{ x: 5, y: 5, lightRadius: 5 }],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      expect(recR52.getSaveDepth()).toBe(0);
      expect(recR25.getSaveDepth()).toBe(0);
      expect(
        recR52.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style),
        `nonGrid=${String(nonGrid)} [r=5, r=2] Pass 3 lighter pools must match max-wins r=5`,
      ).toEqual(recR5Only.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style));
      expect(
        recR25.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style),
        `nonGrid=${String(nonGrid)} [r=2, r=5] Pass 3 lighter pools must match max-wins r=5`,
      ).toEqual(recR5Only.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style));
      expect(
        recR52.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA),
        `nonGrid=${String(nonGrid)} [r=5, r=2] Pass 2a-seal matches [r=2, r=5]`,
      ).toEqual(
        recR25.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA),
      );
      expect(countCadenceBezels(recR52.ops)).toBe(countCadenceBezels(recR5Only.ops));

      // (iii) Hover-deadzone pair [(4.95,5,r=2), (5.0,5,r=3)] vs reverse merges to 1x max-wins r=3
      //       across Pass 2c/3, Pass 2a-seal, and Pass 2a-cadence!
      const recDz23 = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        recDz23.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [
            { x: 4.95, y: 5, lightRadius: 2 },
            { x: 5.0, y: 5, lightRadius: 3 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      const recDz32 = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        recDz32.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [
            { x: 5.0, y: 5, lightRadius: 3 },
            { x: 4.95, y: 5, lightRadius: 2 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      expect(
        recDz23.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style),
        `nonGrid=${String(nonGrid)} deadzone [(4.95,r=2),(5.0,r=3)] Pass 3 matches single r=3`,
      ).toEqual(singleRec.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style));
      expect(
        recDz32.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style),
        `nonGrid=${String(nonGrid)} deadzone [(5.0,r=3),(4.95,r=2)] Pass 3 matches single r=3`,
      ).toEqual(singleRec.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style));

      // (iv) Distinct continuous gliding siblings [(4.6,5,r=3), (5.4,5,r=3)] BOTH survive in
      //      Pass 2c/3 (2x lighter pools) AND Pass 2a-seal AND Pass 2a-cadence (100% 3-pass parity)!
      const recGlide12 = createRecorder({ omitDrawImage: true });
      drawDungeonViewport(
        recGlide12.ctx,
        {
          ...noPatrolView,
          patrolLanterns: [
            { x: 4.6, y: 5, lightRadius: 3 },
            { x: 5.4, y: 5, lightRadius: 3 },
          ],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      );
      expect(recGlide12.getSaveDepth()).toBe(0);
      expect(
        recGlide12.ops.filter((o) => o.compositeOp === 'lighter').length,
        `nonGrid=${String(nonGrid)} distinct gliding siblings [(4.6,5),(5.4,5)] keep BOTH Pass 3 lighter pools`,
      ).toBe(singleLighters * 2);
      expect(countCadenceBezels(recGlide12.ops)).toBe(countCadenceBezels(singleRec.ops));
    }

    // (v) Trailing hidden exact-fractional (5.2,5) after visible integer (5,5):
    //     ALL 3 passes reject (5.2,5) and keep distinct exact-coord (5,5) live in full 3-pass parity!
    disposeTileCaches();
    const fracSiblingCells = buildGridCells(true, true);
    fracSiblingCells.push(makeCell(5.2, 5, { walkable: true, fog: 'hidden', isCorridor: false }));
    const onlyIntRec = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      onlyIntRec.ctx,
      {
        floor: 3,
        width: 9,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: fracSiblingCells,
        patrolLanterns: [{ x: 5, y: 5, lightRadius: 3 }],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      { skipPlayerToken: true },
    );
    const withHiddenFracRec = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      withHiddenFracRec.ctx,
      {
        floor: 3,
        width: 9,
        height: 9,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: fracSiblingCells,
        patrolLanterns: [
          { x: 5, y: 5, lightRadius: 3 },
          { x: 5.2, y: 5, lightRadius: 3 },
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      { skipPlayerToken: true },
    );
    expect(withHiddenFracRec.getSaveDepth()).toBe(0);
    expect(
      withHiddenFracRec.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style),
      'trailing hidden (5.2,5) rejected while distinct visible (5,5) stays live in Pass 3',
    ).toEqual(onlyIntRec.ops.filter((o) => o.compositeOp === 'lighter').map((o) => o.style));
    expect(
      withHiddenFracRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA),
      'Pass 2a-seal matches single (5,5) parity when trailing (5.2,5) is hidden',
    ).toEqual(
      onlyIntRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_VERDIGRIS_PATINA),
    );
    expect(countCadenceBezels(withHiddenFracRec.ops)).toBe(countCadenceBezels(onlyIntRec.ops));

    // (vi) Standalone drawSealCourtAmbientOverlay + drawSealCourtCadenceOverlay also honor exact-coord
    //      trailing throwing lightRadius tombstones!
    const theme3 = FLOOR_THEMES[3];
    const altar55 = makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'altar', isCorridor: false });
    const flank45 = makeCell(4, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const throwing55: PatrolLanternRenderItem = {
      x: 5,
      y: 5,
      get lightRadius(): number {
        throw new Error('boom-standalone-radius');
      },
    };
    const ambTombRec = createRecorder();
    drawSealCourtAmbientOverlay(
      ambTombRec.ctx,
      [altar55, flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 5, y: 5, lightRadius: 3 }, throwing55],
    );
    expect(ambTombRec.getSaveDepth()).toBe(0);
    expect(
      extractRuneCoords(ambTombRec.ops, 0, 0, TILE_SIZE),
      'standalone ambient overlay: trailing throwing lightRadius at (5,5) tombstones (5,5) -> altar rune only, 0 flank (4,5)',
    ).toEqual(['5,5']);

    const cadTombRec = createRecorder();
    drawSealCourtCadenceOverlay(
      cadTombRec.ctx,
      [altar55, flank45],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      undefined,
      [{ x: 5, y: 5, lightRadius: 3 }, throwing55],
    );
    expect(cadTombRec.getSaveDepth()).toBe(0);
    expect(
      countCadenceBezels(cadTombRec.ops),
      'standalone cadence overlay: trailing throwing lightRadius at (5,5) tombstones (5,5) -> altar bezel preserved',
    ).toBe(1);
  });
});

// =============================================================================
// 3. [WORLD-AUD-52.4][P1] Standalone 4F drawCorrodeTideOverlay Tombstone
//    Precedence & Single-Read .fog Hygiene
// =============================================================================

describe('[WORLD-AUD-52.4][P1] Standalone 4F drawCorrodeTideOverlay tombstone precedence & single-read .fog hygiene', () => {
  const theme4 = FLOOR_THEMES[4];
  const gridW = 4;
  const gridH = 4;

  const makeFloodedMask10And11 = (): readonly boolean[] => {
    const mask = new Array<boolean>(gridW * gridH).fill(false);
    mask[0 * gridW + 1] = true; // (1, 0)
    mask[1 * gridW + 1] = true; // (1, 1)
    return mask;
  };

  const makeSurgeTide = (): CorrodeTideRenderState => ({
    phase: 'surge',
    floodedMask: makeFloodedMask10And11(),
  });

  const stripClips = (ops: readonly RecordedOp[]): readonly RecordedOp[] =>
    ops.filter((o) => o.op !== 'clip');

  it('3a. hidden/throwing tombstones at (1,0) in visibleWalkableCells override stale visible (1,0) in allCells, cellLookup, and gridCells (North shoreline rim preserved, 0 redundant reads)', () => {
    const tide = makeSurgeTide();
    const cell11 = makeCell(1, 1, { walkable: true, fog: 'visible', isCorridor: false });
    const hidden10 = makeCell(1, 0, { walkable: true, fog: 'hidden', isCorridor: false });
    const visible10 = makeCell(1, 0, { walkable: true, fog: 'visible', isCorridor: false });

    // Clean baseline: (1,0) is hidden -> (1,1) keeps its full North shoreline rim!
    const baselineRec = createRecorder();
    drawCorrodeTideOverlay(
      baselineRec.ctx,
      tide,
      gridW,
      gridH,
      [cell11, hidden10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
    );
    expect(baselineRec.getSaveDepth()).toBe(0);
    expect(baselineRec.nonFiniteCalls).toEqual([]);
    const baselineOps = stripClips(baselineRec.ops);
    expect(baselineOps.length, 'clean baseline paints surge fill + shoreline strokes').toBeGreaterThan(0);

    // Merged control: when (1,0) IS genuinely visible in external allCells (and absent from visibleWalkableCells),
    // (1,1) merges its North edge so ops DIFFER strictly from the hidden baseline!
    const mergedRec = createRecorder();
    drawCorrodeTideOverlay(
      mergedRec.ctx,
      tide,
      gridW,
      gridH,
      [cell11],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      null,
      [cell11, visible10],
    );
    expect(stripClips(mergedRec.ops)).not.toEqual(baselineOps);

    // Repro 1: stale visible (1,0) in allCells overridden by hidden tombstone (1,0) in visibleWalkableCells
    const staleAllSpy = makeSpyCell(1, 0, { walkable: true, fog: 'visible', isCorridor: false });
    const recAll = createRecorder();
    drawCorrodeTideOverlay(
      recAll.ctx,
      tide,
      gridW,
      gridH,
      [cell11, hidden10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      null,
      [cell11, staleAllSpy.cell],
    );
    expect(recAll.getSaveDepth()).toBe(0);
    expect(
      stripClips(recAll.ops),
      'allCells: hidden tombstone (1,0) in visibleWalkableCells preserves North shoreline rim bit-for-bit',
    ).toEqual(baselineOps);
    expect(
      staleAllSpy.counts.fog,
      'allCells: tombstoned (1,0) incurs 0 fallback fog reads',
    ).toBe(0);

    // Repro 2: stale visible (1,0) in cellLookup overridden by hidden tombstone (1,0) in visibleWalkableCells
    let lookup10Gets = 0;
    const rawLookup = new Map<string, DungeonRenderCell>([
      ['1,1', cell11],
      ['1,0', visible10],
    ]);
    const spyLookup = {
      get(key: string): DungeonRenderCell | undefined {
        if (key === '1,0') {
          lookup10Gets += 1;
        }
        return rawLookup.get(key);
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;

    const recLookup = createRecorder();
    drawCorrodeTideOverlay(
      recLookup.ctx,
      tide,
      gridW,
      gridH,
      [cell11, hidden10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      spyLookup,
      null,
    );
    expect(recLookup.getSaveDepth()).toBe(0);
    expect(
      stripClips(recLookup.ops),
      'cellLookup: hidden tombstone (1,0) in visibleWalkableCells preserves North shoreline rim bit-for-bit',
    ).toEqual(baselineOps);
    expect(lookup10Gets, 'cellLookup: tombstoned (1,0) incurs 0 fallback lookup.get calls').toBe(0);

    // Repro 3: stale visible (1,0) in gridCells overridden by hidden tombstone (1,0) in visibleWalkableCells
    const staleGridSpy = makeSpyCell(1, 0, { walkable: true, fog: 'visible', isCorridor: false });
    const gridCells = new Array<DungeonRenderCell | undefined>(gridW * gridH).fill(undefined);
    gridCells[1 * gridW + 1] = cell11;
    gridCells[0 * gridW + 1] = staleGridSpy.cell;
    const recGrid = createRecorder();
    drawCorrodeTideOverlay(
      recGrid.ctx,
      tide,
      gridW,
      gridH,
      [cell11, hidden10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      gridCells,
      null,
      null,
    );
    expect(recGrid.getSaveDepth()).toBe(0);
    expect(
      stripClips(recGrid.ops),
      'gridCells: hidden tombstone (1,0) in visibleWalkableCells preserves North shoreline rim bit-for-bit',
    ).toEqual(baselineOps);
    expect(staleGridSpy.counts.fog, 'gridCells: tombstoned (1,0) incurs 0 fallback fog reads').toBe(0);

    // Repro 4: throwing tombstone (1,0) in visibleWalkableCells overrides stale visible (1,0) in allCells & cellLookup
    const throwing10 = makeThrowingCell(1, 0, 'fog', { walkable: true });
    const recThrow = createRecorder();
    drawCorrodeTideOverlay(
      recThrow.ctx,
      tide,
      gridW,
      gridH,
      [cell11, throwing10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      rawLookup,
      null,
    );
    expect(recThrow.getSaveDepth()).toBe(0);
    expect(
      stripClips(recThrow.ops),
      'throwing tombstone (1,0) overrides stale visible cellLookup["1,0"] fail-closed',
    ).toEqual(baselineOps);

    // Repro 5: duplicate last-wins [visible(1,0), hidden(1,0)] in visibleWalkableCells overrides stale allCells
    const recLastWins = createRecorder();
    drawCorrodeTideOverlay(
      recLastWins.ctx,
      tide,
      gridW,
      gridH,
      [cell11, visible10, hidden10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      null,
      [cell11, visible10],
    );
    expect(recLastWins.getSaveDepth()).toBe(0);
    expect(stripClips(recLastWins.ops)).toEqual(baselineOps);
  });

  it('3b. reads cell.fog and cell.walkable <= 1x per visibleWalkableCells entry across calm/warning/surge and blocks Read-#2 hidden->visible TOCTOU shoreline leak', () => {
    const mask = makeFloodedMask10And11();
    const cleanCell11 = makeCell(1, 1, { walkable: true, fog: 'visible', isCorridor: false });
    const cleanHidden10 = makeCell(1, 0, { walkable: true, fog: 'hidden', isCorridor: false });

    const baselineSurgeRec = createRecorder();
    drawCorrodeTideOverlay(
      baselineSurgeRec.ctx,
      { phase: 'surge', floodedMask: mask },
      gridW,
      gridH,
      [cleanCell11, cleanHidden10],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
    );
    const baselineSurgeOps = stripClips(baselineSurgeRec.ops);

    for (const phase of ['calm', 'warning', 'surge'] as const) {
      const spy11 = makeSpyCell(1, 1, {
        walkable: true,
        fog: 'visible',
        isCorridor: false,
      });
      const spyToctou10 = makeSpyCell(1, 0, {
        walkable: true,
        fog: 'hidden',
        isCorridor: false,
        flipFogOnRead2: 'visible',
      });

      const rec = createRecorder();
      drawCorrodeTideOverlay(
        rec.ctx,
        { phase, floodedMask: mask },
        gridW,
        gridH,
        [spy11.cell, spyToctou10.cell],
        0,
        0,
        TILE_SIZE,
        theme4,
        0.5,
        null,
        null,
        null,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toEqual([]);
      expect(
        spyToctou10.counts.fog,
        `phase=${phase}: (1,0) cell.fog must be read strictly <= 1x (was 4x)`,
      ).toBeLessThanOrEqual(1);
      expect(
        spy11.counts.fog,
        `phase=${phase}: (1,1) cell.fog must be read strictly <= 1x`,
      ).toBeLessThanOrEqual(1);
      expect(
        spy11.counts.walkable,
        `phase=${phase}: (1,1) cell.walkable must be read strictly <= 1x`,
      ).toBeLessThanOrEqual(1);
      if (phase === 'surge') {
        expect(
          stripClips(rec.ops),
          'surge: Read-#2 hidden->visible TOCTOU on (1,0) leaks 0 shoreline erasures',
        ).toEqual(baselineSurgeOps);
      }
    }

    // External wall/room neighbors in cellLookup are also cached single-read while preserving doorway threshold detection
    const corridorSpy = makeSpyCell(1, 1, { walkable: true, fog: 'visible' });
    const westWallSpy = makeSpyCell(0, 1, { walkable: false, fog: 'visible' });
    const eastWallSpy = makeSpyCell(2, 1, { walkable: false, fog: 'visible' });
    const northRoomSpy = makeSpyCell(1, 0, { walkable: true, fog: 'visible', isCorridor: false });
    const lookupDoor = new Map<string, DungeonRenderCell>([
      ['1,1', corridorSpy.cell],
      ['0,1', westWallSpy.cell],
      ['2,1', eastWallSpy.cell],
      ['1,0', northRoomSpy.cell],
    ]);
    const recDoor = createRecorder();
    drawCorrodeTideOverlay(
      recDoor.ctx,
      { phase: 'surge', floodedMask: mask },
      gridW,
      gridH,
      [corridorSpy.cell],
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      lookupDoor,
      null,
    );
    expect(recDoor.getSaveDepth()).toBe(0);
    expect(corridorSpy.counts.fog).toBe(1);
    expect(westWallSpy.counts.fog).toBeLessThanOrEqual(1);
    expect(eastWallSpy.counts.fog).toBeLessThanOrEqual(1);
    expect(northRoomSpy.counts.fog).toBeLessThanOrEqual(1);
  });

  it('3c. [C208D-R1-2][P2] standalone drawCorrodeTideOverlay reads cell.x and cell.y strictly <= 1x when allCells === visibleWalkableCells', () => {
    const mask = makeFloodedMask10And11();
    const spy11 = makeSpyCell(1, 1, { walkable: true, fog: 'visible', isCorridor: false });
    const spy10 = makeSpyCell(1, 0, { walkable: true, fog: 'visible', isCorridor: false });
    const sharedList: readonly DungeonRenderCell[] = [spy11.cell, spy10.cell];

    const rec = createRecorder();
    drawCorrodeTideOverlay(
      rec.ctx,
      { phase: 'surge', floodedMask: mask },
      gridW,
      gridH,
      sharedList,
      0,
      0,
      TILE_SIZE,
      theme4,
      0.5,
      null,
      null,
      sharedList,
    );
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.nonFiniteCalls).toEqual([]);
    expect(spy11.counts.x, 'allCells === visibleWalkableCells: cell11.x read <= 1x').toBeLessThanOrEqual(1);
    expect(spy11.counts.y, 'allCells === visibleWalkableCells: cell11.y read <= 1x').toBeLessThanOrEqual(1);
    expect(spy10.counts.x, 'allCells === visibleWalkableCells: cell10.x read <= 1x').toBeLessThanOrEqual(1);
    expect(spy10.counts.y, 'allCells === visibleWalkableCells: cell10.y read <= 1x').toBeLessThanOrEqual(1);
    expect(spy11.counts.fog).toBeLessThanOrEqual(1);
    expect(spy10.counts.fog).toBeLessThanOrEqual(1);
  });
});

// =============================================================================
// 3.5. [WORLD-AUD-53.1][P2] & [WORLD-AUD-53.2][P2] 2F Pass 2a-stele-jade
//      Pre-Snapped State Verification & Standalone Exact-Coordinate Dedup
// =============================================================================

describe('[WORLD-AUD-53.1 & 53.2][P2] 2F Pass 2a-stele-jade pre-snapped TOCTOU guard & standalone exact-coord dedup', () => {
  it('5a. [WORLD-AUD-53.1][P2] 2F drawDungeonViewport Pass 2a-stele-jade blocks cell.x TOCTOU (1 -> 3 onto hidden wall (3,1)) on BOTH F1 cold and F2 cache hit with <= 1x F1 and 0x F2 live fog/walkable reads', () => {
    const gridW = 5;
    const gridH = 5;
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / gridW, (VIEWPORT.height * 0.76) / gridH),
    );
    const tileSize = Math.max(48, Math.min(64, rawTileSize));
    const focusX = (gridW - 1) * 0.5;
    const focusY = (gridH - 1) * 0.5;
    const originX = Math.round(VIEWPORT.width * 0.5 - (focusX + 0.5) * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - (focusY + 0.5) * tileSize);
    const wall31X0 = originX + 3 * tileSize;
    const wall31Y0 = originY + 1 * tileSize;
    const overlapsHiddenWall31 = (op: RecordedOp): boolean => {
      if (op.op !== 'fillRect' || op.bounds === null) {
        return false;
      }
      if (op.style !== STELE_JADE_VEIL_COLD && op.style !== STELE_JADE_VEIL_WARM_OASIS) {
        return false;
      }
      return (
        op.bounds.maxX > wall31X0 + 0.5 &&
        op.bounds.minX < wall31X0 + tileSize - 0.5 &&
        op.bounds.maxY > wall31Y0 + 0.5 &&
        op.bounds.minY < wall31Y0 + tileSize - 0.5
      );
    };

    for (const nonGrid of [false, true]) {
      for (const useDom of [false, true]) {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
        if (useDom) {
          activeDom = installSpyDom();
        }

        // Flip cell.x from 1 -> 3 as soon as Pass 1 finishes (read >= 2 on F1 cold;
        // and on F2 cache hit, mutate x -> 3 right before frame 2!).
        let flipToWall31 = false;
        let xReads = 0;
        let fogReads = 0;
        let walkableReads = 0;
        const toctouCell11: DungeonRenderCell = {
          get x(): number {
            xReads += 1;
            if (flipToWall31 || xReads >= 2) {
              return 3;
            }
            return 1;
          },
          y: 1,
          get walkable(): boolean {
            walkableReads += 1;
            return true;
          },
          get fog(): FogState {
            fogReads += 1;
            return 'visible';
          },
          marker: 'none',
          hasLantern: false,
        };

        const cells: DungeonRenderCell[] = nonGrid
          ? [makeCell(-1, -1, { walkable: false, fog: 'hidden' })]
          : [];
        for (let y = 0; y < gridH; y += 1) {
          for (let x = 0; x < gridW; x += 1) {
            if (x === 1 && y === 1) {
              cells.push(toctouCell11);
            } else if (x === 3 && y === 1) {
              cells.push(makeCell(3, 1, { walkable: false, fog: 'hidden', isCorridor: false }));
            } else if (x === 2 && y === 1) {
              cells.push(makeCell(2, 1, { walkable: true, fog: 'visible', isCorridor: false }));
            } else {
              const border = x === 0 || y === 0 || x === gridW - 1 || y === gridH - 1;
              cells.push(
                makeCell(x, y, {
                  walkable: !border,
                  fog: border ? 'hidden' : 'visible',
                  isCorridor: false,
                }),
              );
            }
          }
        }

        const view: DungeonRenderView = {
          floor: 2,
          width: gridW,
          height: gridH,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
          steleBraziers: [{ x: 2, y: 1, state: 'lit', lightRadius: 4 }],
        };

        const recF1 = createRecorder({ omitDrawImage: !useDom });
        drawDungeonViewport(recF1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        });
        expect(recF1.getSaveDepth()).toBe(0);
        expect(recF1.nonFiniteCalls).toEqual([]);
        expect(
          recF1.ops.filter(overlapsHiddenWall31),
          `nonGrid=${String(nonGrid)} useDom=${String(useDom)} F1 cold: cell.x TOCTOU (1->3) must emit 0 jade/warm rects on hidden wall (3,1)`,
        ).toHaveLength(0);
        expect(
          fogReads,
          `nonGrid=${String(nonGrid)} useDom=${String(useDom)} F1 cold: cell.fog read <= 1x`,
        ).toBeLessThanOrEqual(1);
        expect(
          walkableReads,
          `nonGrid=${String(nonGrid)} useDom=${String(useDom)} F1 cold: cell.walkable read <= 1x`,
        ).toBeLessThanOrEqual(1);

        if (useDom) {
          flipToWall31 = true;
          fogReads = 0;
          walkableReads = 0;
          recF1.reset();
          drawDungeonViewport(recF1.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.75, {
            skipPlayerToken: true,
          });
          expect(recF1.getSaveDepth()).toBe(0);
          expect(recF1.nonFiniteCalls).toEqual([]);
          expect(
            recF1.ops.filter(overlapsHiddenWall31),
            `nonGrid=${String(nonGrid)} F2 cache hit: cell.x TOCTOU (1->3) must emit 0 jade/warm rects on hidden wall (3,1)`,
          ).toHaveLength(0);
          expect(fogReads, `nonGrid=${String(nonGrid)} F2 cache hit: 0 live fog reads`).toBe(0);
          expect(walkableReads, `nonGrid=${String(nonGrid)} F2 cache hit: 0 live walkable reads`).toBe(0);
        }
      }
    }
  });

  it('5b. [WORLD-AUD-53.2][P2] standalone drawSteleCloisterJadeVeilOverlay deduplicates by exact coordinate so fractional (3.4,4) never erases integer (3,4) lit brazier warm oasis nor spoofs hidden (3,4)', () => {
    const theme2 = FLOOR_THEMES[2];
    const litBrazier34: readonly SteleBrazierRenderItem[] = [
      { x: 3, y: 4, state: 'lit', lightRadius: 4 },
    ];
    const vis34 = makeCell(3, 4, { walkable: true, fog: 'visible' });
    const hidden34 = makeCell(3, 4, { walkable: true, fog: 'hidden' });
    const vis44 = makeCell(4, 4, { walkable: true, fog: 'visible' });
    const visFrac34 = makeCell(3.4, 4, { walkable: true, fog: 'visible' });
    const hiddenFrac34 = makeCell(3.4, 4, { walkable: true, fog: 'hidden' });

    const countWarmRects = (ops: readonly RecordedOp[]): number =>
      ops.filter((o) => o.op === 'fillRect' && o.style === STELE_JADE_VEIL_WARM_OASIS).length;

    // Case (i): [(3,4) vis, (4,4) vis, (3.4,4) vis] -> integer (3,4) survives -> warm oasis emitted!
    const recVisFrac = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      recVisFrac.ctx,
      [vis34, vis44, visFrac34],
      0,
      0,
      TILE_SIZE,
      theme2,
      VIEWPORT.width,
      VIEWPORT.height,
      litBrazier34,
    );
    expect(recVisFrac.getSaveDepth()).toBe(0);
    expect(recVisFrac.nonFiniteCalls).toEqual([]);
    expect(
      countWarmRects(recVisFrac.ops),
      '[(3,4) vis, (3.4,4) vis] must preserve integer (3,4) lit brazier warm oasis across room',
    ).toBeGreaterThanOrEqual(2);

    // Case (ii): [(3,4) vis, (4,4) vis, (3.4,4) hidden] -> hidden (3.4,4) does NOT erase integer (3,4)!
    const recHiddenFrac = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      recHiddenFrac.ctx,
      [vis34, vis44, hiddenFrac34],
      0,
      0,
      TILE_SIZE,
      theme2,
      VIEWPORT.width,
      VIEWPORT.height,
      litBrazier34,
    );
    expect(recHiddenFrac.getSaveDepth()).toBe(0);
    expect(
      countWarmRects(recHiddenFrac.ops),
      '[(3,4) vis, (3.4,4) hidden] must preserve integer (3,4) warm oasis (0 fractional erasure)',
    ).toBeGreaterThanOrEqual(2);

    // Case (iii): [(3,4) hidden, (4,4) vis, (3.4,4) vis] -> fractional (3.4,4) STILL must NOT spoof hidden integer (3,4)!
    const recSpoof = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      recSpoof.ctx,
      [hidden34, vis44, visFrac34],
      0,
      0,
      TILE_SIZE,
      theme2,
      VIEWPORT.width,
      VIEWPORT.height,
      litBrazier34,
    );
    expect(recSpoof.getSaveDepth()).toBe(0);
    expect(
      countWarmRects(recSpoof.ops),
      '[(3,4) hidden, (3.4,4) vis] must emit 0 warm oasis rects (0 fractional brazier spoofing)',
    ).toBe(0);

    // Case (iv): Exact-coord last-wins duplicate [(3,4) vis, (3,4) hidden, (4,4) vis] tombstones (3,4) -> 0 warm oasis!
    const recExactTomb = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      recExactTomb.ctx,
      [vis34, hidden34, vis44],
      0,
      0,
      TILE_SIZE,
      theme2,
      VIEWPORT.width,
      VIEWPORT.height,
      litBrazier34,
    );
    expect(recExactTomb.getSaveDepth()).toBe(0);
    expect(
      countWarmRects(recExactTomb.ops),
      'exact duplicate [(3,4) vis, (3,4) hidden] tombstones (3,4) -> 0 warm oasis',
    ).toBe(0);

    // Case (v): Single-read getter hygiene (x, y, walkable, fog each read <= 1x per cell)
    const spy34 = makeSpyCell(3, 4, { walkable: true, fog: 'visible' });
    const spyFrac34 = makeSpyCell(3.4, 4, { walkable: true, fog: 'visible' });
    const recSpy = createRecorder();
    drawSteleCloisterJadeVeilOverlay(
      recSpy.ctx,
      [spy34.cell, spyFrac34.cell],
      0,
      0,
      TILE_SIZE,
      theme2,
      VIEWPORT.width,
      VIEWPORT.height,
      litBrazier34,
    );
    expect(recSpy.getSaveDepth()).toBe(0);
    expect(spy34.counts.x).toBe(1);
    expect(spy34.counts.y).toBe(1);
    expect(spy34.counts.walkable).toBe(1);
    expect(spy34.counts.fog).toBe(1);
    expect(spyFrac34.counts.x).toBe(1);
    expect(spyFrac34.counts.y).toBe(1);
    expect(spyFrac34.counts.walkable).toBe(1);
    expect(spyFrac34.counts.fog).toBe(1);
  });
});

// =============================================================================
// 4. Static Source-Guard, Zero-Allocation & Redline Compliance (Commit 208D)
// =============================================================================

describe('[Commit 208D] Static source-guard, zero-allocation & hardening compliance', () => {
  it('4. enforces zero forbidden tokens, zero hot-path allocations, and cache-release cleanup in tiles.ts & this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-52-render-hardening.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleToken = 'con' + 'sole.';

    // Hygiene on this test file
    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);
    expect(testCode).not.toContain(consoleToken);

    // Zero forbidden tokens in tiles.ts
    expect(tilesSrc).not.toContain(SHADOW_PROP);
    expect(tilesSrc.split(bareAlpha).length - 1).toBe(2);
    expect(tilesSrc).not.toMatch(tsSuppressRe);
    expect(tilesSrc).not.toMatch(anyTypeRe);

    // Zero hot-path allocations in tryIncrementalStaticPatch..drawDungeonViewport
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array|Uint16Array|Uint32Array)\b/);

    // Zero {} / [] inside ambient/chamber framing..pushCellToRenderBuckets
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

    // Verify new module-level scratch buffers are cleared in releaseTileFloorCache()
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport function disposeTileCaches(', releaseStart);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBody).toContain('SCRATCH_STANDALONE_TIDE_NB_STATE.clear()');
    expect(releaseBody).toContain('SCRATCH_PATROL_LANTERN_SEEN_COORDS.length = 0');
  });
});
