import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import {
  FLOOR_THEMES,
  resolveBellVertexTier,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawCorridorDepthPass,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  drawStaticDungeonPass,
  releaseTileFloorCache,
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
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly bounds: PathBounds | null;
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly clipRects: RecordedRect[];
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

function createRecorder(): RecorderHandle {
  const ops: RecordedOp[] = [];
  const clipRects: RecordedRect[] = [];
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
        activeClipRects: [...activeClipRects],
      });
    },
    restore(): void {
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyleVal = snap.fillStyle;
        strokeStyleVal = snap.strokeStyle;
        lineWidthVal = snap.lineWidth;
        lineCapVal = snap.lineCap;
        lineJoinVal = snap.lineJoin;
        alphaVal = snap.alphaVal;
        compositeOpVal = snap.compositeOp;
        tx = snap.tx;
        ty = snap.ty;
        activeClipRects = snap.activeClipRects;
      }
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx;
      ty += dy;
    },
    scale(kx: number, ky: number): void {
      checkFinite('scale', [kx, ky]);
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
    },
    beginPath(): void {
      pendingPoints = [];
      pendingRects = [];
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
    closePath(): void {},
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      checkFinite('arc', [x, y, r, sa, ea]);
      pendingPoints.push({ x: x + tx - r, y: y + ty - r }, { x: x + tx + r, y: y + ty + r });
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      checkFinite('ellipse', [x, y, rx, ry]);
      pendingPoints.push({ x: x + tx - rx, y: y + ty - ry }, { x: x + tx + rx, y: y + ty + ry });
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const r: RecordedRect = { x: x + tx, y: y + ty, w, h };
      pendingRects.push(r);
      pendingPoints.push({ x: r.x, y: r.y }, { x: r.x + w, y: r.y + h });
    },
    clip(): void {
      activeClipRects = [...pendingRects];
      for (let i = 0; i < pendingRects.length; i += 1) {
        const r = pendingRects[i];
        if (r !== undefined) {
          clipRects.push(r);
        }
      }
    },
    setLineDash(segments: readonly number[]): void {
      checkFinite('setLineDash', segments);
    },
    getLineDash(): number[] {
      return [];
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const rx = x + tx;
      const ry = y + ty;
      ops.push({
        op: 'fillRect',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        clipRects: [...activeClipRects],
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
        bounds: {
          minX: rx,
          maxX: rx + w,
          minY: ry,
          maxY: ry + h,
          cx: rx + w * 0.5,
          cy: ry + h * 0.5,
        },
        clipRects: [...activeClipRects],
      });
    },
    fill(): void {
      ops.push({
        op: 'fill',
        style: styleStr(fillStyleVal),
        alpha: alphaVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: [...activeClipRects],
      });
    },
    stroke(): void {
      ops.push({
        op: 'stroke',
        style: styleStr(strokeStyleVal),
        alpha: alphaVal,
        bounds: computePointsBounds(pendingPoints),
        clipRects: [...activeClipRects],
      });
    },
    drawImage(...args: readonly unknown[]): void {
      const nums: number[] = [];
      for (let i = 1; i < args.length; i += 1) {
        const a = args[i];
        if (typeof a === 'number') nums.push(a);
      }
      checkFinite('drawImage', nums);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        bounds: null,
        clipRects: [...activeClipRects],
      });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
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
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get: () => alphaVal,
    set: (v: number) => {
      checkFinite('alpha', [v]);
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    clipRects,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    reset(): void {
      ops.length = 0;
      clipRects.length = 0;
      nonFiniteCalls.length = 0;
    },
  };
}

function installSpyDom(): SpyDomHandle {
  const g = globalThis as unknown as { document?: unknown };
  const hadOwnDoc = Object.prototype.hasOwnProperty.call(g, 'document');
  const prevDoc = g.document;
  const canvases: MockOffscreenCanvas[] = [];

  g.document = {
    createElement(tag: string): unknown {
      if (tag !== 'canvas') return {};
      const rec = createRecorder();
      const mockCanvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        rec,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
      canvases.push(mockCanvas);
      return mockCanvas;
    },
  };

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width || c.height > VIEWPORT.height),
    restore(): void {
      if (hadOwnDoc) {
        g.document = prevDoc;
      } else {
        delete g.document;
      }
    },
  };
}

function makeCell(
  x: number,
  y: number,
  patch: Partial<DungeonRenderCell> = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    ...patch,
  };
}

function isBellNodalAmbient(gx: number, gy: number): boolean {
  const parity = (gx + gy) & 1;
  const vxA = parity === 0 ? gx : gx + 1;
  const vyA = gy;
  const vxB = parity === 0 ? gx + 1 : gx;
  const vyB = gy + 1;
  return resolveBellVertexTier(vxA, vyA) === 'major' || resolveBellVertexTier(vxB, vyB) === 'major';
}

function tileKeyOf(bounds: PathBounds | null, originX: number, originY: number, ts: number): string {
  if (bounds === null) return 'none';
  return `${Math.floor((bounds.cx - originX) / ts)},${Math.floor((bounds.cy - originY) / ts)}`;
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
// 1. R38 [WORLD-AUD-38.2][P1]: 3F Pass 2a-seal-cadence useAllCellsMap Tombstone
//    Bypass for Fractional Tiles & Gliding Patrol Lanterns
// =============================================================================

describe('[WORLD-AUD-38.2][P1] 3F Pass 2a-seal-cadence useAllCellsMap tombstone precedence', () => {
  it('1a. Repro A: hidden vault tombstone suppresses #401802 vault apron on fractional tile (3.4, 3.0) under allCells', () => {
    const theme3 = FLOOR_THEMES[3];
    const staleVisibleVault = makeCell(2, 3, { marker: 'vault', fog: 'visible', isCorridor: false });
    const hiddenTombstone = makeCell(2, 3, { marker: 'none', fog: 'hidden', isCorridor: false });
    const fractionalFloor = makeCell(3.4, 3.0, { marker: 'none', fog: 'visible', isCorridor: false });

    // Positive control: without tombstone, fractional tile (3.4, 3.0) DOES receive vault apron from allCells
    const controlRec = createRecorder();
    drawSealCourtCadenceOverlay(
      controlRec.ctx,
      [fractionalFloor],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      [staleVisibleVault, makeCell(3, 3, { isCorridor: false })],
    );
    expect(
      controlRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron),
      'Positive control: revealed vault in allCells frames fractional tile (3.4, 3.0)',
    ).toHaveLength(1);

    // Repro A: hidden tombstone at (2, 3) in visibleWalkableCells MUST override stale visible vault in allCells
    const reproARec = createRecorder();
    drawSealCourtCadenceOverlay(
      reproARec.ctx,
      [staleVisibleVault, hiddenTombstone, fractionalFloor],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      [staleVisibleVault, makeCell(3, 3, { isCorridor: false })],
    );
    expect(reproARec.getSaveDepth()).toBe(0);
    expect(
      reproARec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.apron),
      '[38.2 Repro A] hidden vault tombstone leaks 0 #401802 vault aprons onto fractional (3.4, 3.0)',
    ).toHaveLength(0);
    expect(
      reproARec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_INLAY_PIGMENTS.vault.rail),
      '[38.2 Repro A] hidden vault tombstone leaks 0 vault rails onto fractional (3.4, 3.0)',
    ).toHaveLength(0);
  });

  it('1b. Repro B: gliding patrol lantern (2.4, 3.0) suppresses bronze cadence on (2, 3) under allCells', () => {
    const theme3 = FLOOR_THEMES[3];
    const visibleFocalAt23 = makeCell(2, 3, {
      walkable: true,
      fog: 'visible',
      hasLantern: true,
      isCorridor: false,
    });
    const staleHiddenInAllCells = makeCell(2, 3, {
      walkable: true,
      fog: 'hidden',
      isCorridor: false,
    });

    // Baseline without patrol lantern: (2, 3) emits 1 bronze well fill + 1 bronze fillet stroke
    const baseRec = createRecorder();
    drawSealCourtCadenceOverlay(
      baseRec.ctx,
      [visibleFocalAt23],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      640,
      480,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      [staleHiddenInAllCells],
    );
    expect(
      baseRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
      'Baseline without patrol lantern emits 1 bronze cadence plinth on (2, 3)',
    ).toHaveLength(1);

    // Repro B: gliding patrol lantern at (2.4, 3.0) MUST recognize visible (2, 3) from dedupSlot
    // (NOT fall through to stale hidden allCells) and suppress bronze cadence on (2, 3)
    const patrolRec = createRecorder();
    drawSealCourtCadenceOverlay(
      patrolRec.ctx,
      [visibleFocalAt23],
      0,
      0,
      TILE_SIZE,
      theme3,
      0.8,
      undefined,
      undefined,
      640,
      480,
      undefined,
      [{ x: 2.4, y: 3.0, lightRadius: 3 }],
      null,
      0,
      0,
      null,
      [staleHiddenInAllCells],
    );
    expect(patrolRec.getSaveDepth()).toBe(0);
    expect(
      patrolRec.ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL),
      '[38.2 Repro B] gliding patrol lantern (2.4, 3.0) suppresses bronze well fill on (2, 3)',
    ).toHaveLength(0);
    expect(
      patrolRec.ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET),
      '[38.2 Repro B] gliding patrol lantern (2.4, 3.0) suppresses bronze fillet stroke on (2, 3)',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 2. R38 [WORLD-AUD-38.4][P1] + [AUD-10S-1][P2]: Single-Read .fog Snapshots &
//    Hostile try/catch Guards across Corridor Depth, Static Sig, Static Pass & Viewport
// =============================================================================

describe('[WORLD-AUD-38.4][AUD-10S-1] single-read fog snapshots & hostile getter resilience', () => {
  it('2a. drawCorridorDepthPass reads each cell & cardinal neighbor .fog strictly ONCE (was 3+) across gridCells & cellLookup', () => {
    const makeCountingCell = (
      x: number,
      y: number,
      fogVal: FogState,
      walkable: boolean,
    ): { readonly cell: DungeonRenderCell; readonly getFogReads: () => number } => {
      let reads = 0;
      const obj: Record<string, unknown> = {
        x,
        y,
        walkable,
        marker: 'none',
        hasLantern: false,
        isCorridor: false,
      };
      Object.defineProperty(obj, 'fog', {
        configurable: true,
        enumerable: true,
        get(): FogState {
          reads += 1;
          return fogVal;
        },
      });
      return {
        cell: obj as unknown as DungeonRenderCell,
        getFogReads: () => reads,
      };
    };

    // Grid path: visible walkable (2,2) bordered by explored wall (2,1) and hidden floor (2,3)
    const centerGrid = makeCountingCell(2, 2, 'visible', true);
    const northGrid = makeCountingCell(2, 1, 'explored', false);
    const southGrid = makeCountingCell(2, 3, 'hidden', true);
    const gridW = 5;
    const gridH = 5;
    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    gridCells[2 * gridW + 2] = centerGrid.cell;
    gridCells[1 * gridW + 2] = northGrid.cell;
    gridCells[3 * gridW + 2] = southGrid.cell;

    const gridRec = createRecorder();
    drawCorridorDepthPass(gridRec.ctx, [centerGrid.cell], gridCells, gridW, gridH, null, 0, 0, TILE_SIZE, 1);
    expect(gridRec.getSaveDepth()).toBe(0);
    expect(centerGrid.getFogReads(), 'grid center cell.fog read strictly once').toBe(1);
    expect(northGrid.getFogReads(), 'grid explored neighbor.fog read strictly once (was 3+)').toBe(1);
    expect(southGrid.getFogReads(), 'grid hidden neighbor.fog read strictly once (was 3+)').toBe(1);

    // cellLookup path: same single-read guarantee
    const centerMap = makeCountingCell(2, 2, 'visible', true);
    const northMap = makeCountingCell(2, 1, 'explored', false);
    const southMap = makeCountingCell(2, 3, 'hidden', true);
    const lookup = new Map<string, DungeonRenderCell>([
      ['2,2', centerMap.cell],
      ['2,1', northMap.cell],
      ['2,3', southMap.cell],
    ]);
    const mapRec = createRecorder();
    drawCorridorDepthPass(mapRec.ctx, [centerMap.cell], null, 0, 0, lookup, 0, 0, TILE_SIZE, 1);
    expect(mapRec.getSaveDepth()).toBe(0);
    expect(centerMap.getFogReads(), 'lookup center cell.fog read strictly once').toBe(1);
    expect(northMap.getFogReads(), 'lookup explored neighbor.fog read strictly once (was 3+)').toBe(1);
    expect(southMap.getFogReads(), 'lookup hidden neighbor.fog read strictly once (was 3+)').toBe(1);
  });

  it('2b. computeDungeonStaticSignature reads cell.fog strictly ONCE (was 3) even with corrodeTide & player tile', () => {
    activeDom = installSpyDom();
    const width = 5;
    const height = 5;
    const floodedMask = new Array<boolean>(width * height).fill(false);
    floodedMask[2 * width + 2] = true;

    const buildCells = (centerCell: DungeonRenderCell): DungeonRenderCell[] => {
      const list: DungeonRenderCell[] = [
        // Out-of-bounds sentinel forces hasValidGrid=false so Frame 2 takes computeDungeonStaticSignature path
        makeCell(-1, -1, { walkable: false, fog: 'hidden' }),
      ];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (x === 2 && y === 2) {
            list.push(centerCell);
          } else {
            const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
            list.push(makeCell(x, y, { walkable: !isBorder, fog: 'visible' }));
          }
        }
      }
      return list;
    };

    const view1: DungeonRenderView = {
      floor: 4,
      width,
      height,
      playerX: 2,
      playerY: 2,
      corrodeTide: { phase: 'calm', floodedMask },
      cells: buildCells(makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault' })),
    };

    // Frame 1: warm static cache
    const rec = createRecorder();
    drawDungeonViewport(rec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticCanvas();
    expect(staticCanvas).toBeDefined();
    staticCanvas?.rec.reset();

    // Frame 2: fresh wrapper & fresh cells array with counting .fog getter -> cache HIT exercises computeDungeonStaticSignature ONLY
    let sigFogReads = 0;
    const countedCenter: Record<string, unknown> = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'vault',
      hasLantern: false,
    };
    Object.defineProperty(countedCenter, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        sigFogReads += 1;
        return 'visible';
      },
    });
    const view2: DungeonRenderView = {
      floor: 4,
      width,
      height,
      playerX: 2,
      playerY: 2,
      corrodeTide: { phase: 'calm', floodedMask },
      cells: buildCells(countedCenter as unknown as DungeonRenderCell),
    };

    drawDungeonViewport(rec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);
    expect(staticCanvas?.rec.ops ?? [], 'Frame 2 hits StaticDungeonCache with 0 static rebakes').toHaveLength(0);
    expect(sigFogReads, 'computeDungeonStaticSignature reads cell.fog strictly once (was 3)').toBe(1);
  });

  it('2c. drawStaticDungeonPass reads cell.fog & neighbor.fog strictly ONCE (was 9 & 7) and eliminates flipping ghost seals', () => {
    const gridW = 5;
    const gridH = 5;

    // Part 1: exact single-read counts for both drawn static-seal tile and cardinal neighbor
    let centerFogReads = 0;
    const centerObj: Record<string, unknown> = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'vault',
      hasLantern: false,
      isCorridor: false,
    };
    Object.defineProperty(centerObj, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        centerFogReads += 1;
        return 'visible';
      },
    });
    const centerCell = centerObj as unknown as DungeonRenderCell;

    let neighborFogReads = 0;
    const neighborObj: Record<string, unknown> = {
      x: 2,
      y: 1,
      walkable: false,
      marker: 'none',
      hasLantern: false,
    };
    Object.defineProperty(neighborObj, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        neighborFogReads += 1;
        return 'explored';
      },
    });
    const neighborCell = neighborObj as unknown as DungeonRenderCell;

    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    gridCells[2 * gridW + 2] = centerCell;
    gridCells[1 * gridW + 2] = neighborCell;

    const singleRec = createRecorder();
    drawStaticDungeonPass(singleRec.ctx, [centerCell], gridCells, gridW, gridH, null, 0, 0, TILE_SIZE, 1);
    expect(singleRec.getSaveDepth()).toBe(0);
    expect(singleRec.ops.length).toBeGreaterThan(0);
    expect(centerFogReads, 'drawStaticDungeonPass reads center cell.fog strictly once (was 9)').toBe(1);
    expect(neighborFogReads, 'drawStaticDungeonPass reads neighbor.fog strictly once (was 7)').toBe(1);

    // Part 2: flipping hidden -> visible mid-pass MUST emit 0 ghost Pass 2a seals over hidden void
    let flipHiddenToVisReads = 0;
    const flipFloor: Record<string, unknown> = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'vault',
      hasLantern: false,
      isCorridor: false,
    };
    Object.defineProperty(flipFloor, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        flipHiddenToVisReads += 1;
        return flipHiddenToVisReads === 1 ? 'hidden' : 'visible';
      },
    });
    const flipWall: Record<string, unknown> = {
      x: 3,
      y: 2,
      walkable: false,
      marker: 'secret',
      hasLantern: false,
    };
    let flipWallReads = 0;
    Object.defineProperty(flipWall, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        flipWallReads += 1;
        return flipWallReads === 1 ? 'hidden' : 'visible';
      },
    });
    const ghostRec = createRecorder();
    drawStaticDungeonPass(
      ghostRec.ctx,
      [flipFloor as unknown as DungeonRenderCell, flipWall as unknown as DungeonRenderCell],
      null,
      0,
      0,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    expect(ghostRec.getSaveDepth()).toBe(0);
    expect(flipHiddenToVisReads, 'flipping hidden->visible floor read strictly once').toBe(1);
    expect(flipWallReads, 'flipping hidden->visible wall read strictly once').toBe(1);
    expect(ghostRec.ops, 'flipping hidden->visible emits 0 ghost terrain/seal ops').toHaveLength(0);

    // Part 3: flipping visible -> hidden mid-pass snapshots visible consistently (1 read, full coherent tile+seal)
    let flipVisToHiddenReads = 0;
    const flipVisFloor: Record<string, unknown> = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'vault',
      hasLantern: false,
      isCorridor: false,
    };
    Object.defineProperty(flipVisFloor, 'fog', {
      configurable: true,
      enumerable: true,
      get(): FogState {
        flipVisToHiddenReads += 1;
        return flipVisToHiddenReads === 1 ? 'visible' : 'hidden';
      },
    });
    const coherentRec = createRecorder();
    drawStaticDungeonPass(
      coherentRec.ctx,
      [flipVisFloor as unknown as DungeonRenderCell],
      null,
      0,
      0,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    const refRec = createRecorder();
    drawStaticDungeonPass(
      refRec.ctx,
      [makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false })],
      null,
      0,
      0,
      null,
      0,
      0,
      TILE_SIZE,
      1,
    );
    expect(coherentRec.getSaveDepth()).toBe(0);
    expect(flipVisToHiddenReads, 'flipping visible->hidden floor read strictly once').toBe(1);
    expect(coherentRec.ops.length, 'coherent tile+seal op count matches stable visible baseline').toBe(
      refRec.ops.length,
    );
  });

  it('2d. drawStaticDungeonPass & drawDungeonViewport survive throwing .fog / .marker / .walkable getters with saveDepth === 0', () => {
    const throwingFogCell = Object.defineProperty(
      { x: 1, y: 1, walkable: true, marker: 'vault', hasLantern: false },
      'fog',
      {
        configurable: true,
        enumerable: true,
        get(): FogState {
          throw new Error('hostile cell.fog');
        },
      },
    ) as unknown as DungeonRenderCell;

    const throwingMarkerCell = Object.defineProperty(
      { x: 2, y: 1, walkable: true, fog: 'visible', hasLantern: false },
      'marker',
      {
        configurable: true,
        enumerable: true,
        get(): RoomMarker {
          throw new Error('hostile cell.marker');
        },
      },
    ) as unknown as DungeonRenderCell;

    const throwingWalkableCell = Object.defineProperty(
      { x: 3, y: 1, fog: 'visible', marker: 'none', hasLantern: false },
      'walkable',
      {
        configurable: true,
        enumerable: true,
        get(): boolean {
          throw new Error('hostile cell.walkable');
        },
      },
    ) as unknown as DungeonRenderCell;

    const healthyVault = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'vault' });
    const healthyFloor = makeCell(3, 2, { walkable: true, fog: 'visible', marker: 'none' });

    // Static pass direct resilience
    const staticRec = createRecorder();
    const gridW = 5;
    const gridH = 5;
    const gridCells: (DungeonRenderCell | undefined)[] = new Array<DungeonRenderCell | undefined>(
      gridW * gridH,
    );
    gridCells[1 * gridW + 1] = throwingFogCell;
    gridCells[1 * gridW + 2] = throwingMarkerCell;
    gridCells[1 * gridW + 3] = throwingWalkableCell;
    gridCells[2 * gridW + 2] = healthyVault;
    gridCells[2 * gridW + 3] = healthyFloor;

    expect(() =>
      drawStaticDungeonPass(
        staticRec.ctx,
        [throwingFogCell, throwingMarkerCell, throwingWalkableCell, healthyVault, healthyFloor],
        gridCells,
        gridW,
        gridH,
        null,
        0,
        0,
        TILE_SIZE,
        1,
      ),
    ).not.toThrow();
    expect(staticRec.getSaveDepth()).toBe(0);
    expect(staticRec.ops.length, 'healthy sibling tiles still render in drawStaticDungeonPass').toBeGreaterThan(0);

    // Full drawDungeonViewport resilience (both validGrid and non-grid cellLookup modes, with offscreen DOM)
    activeDom = installSpyDom();
    for (const forceNonGrid of [false, true] as const) {
      disposeTileCaches();
      const cells: DungeonRenderCell[] = [
        throwingFogCell,
        throwingMarkerCell,
        throwingWalkableCell,
        healthyVault,
        healthyFloor,
      ];
      if (forceNonGrid) {
        cells.push(makeCell(-1, -1, { walkable: false, fog: 'hidden' }));
      }
      const vpRec = createRecorder();
      expect(
        () =>
          drawDungeonViewport(
            vpRec.ctx,
            {
              floor: 1,
              width: 5,
              height: 5,
              playerX: 3,
              playerY: 2,
              cells,
            },
            VIEWPORT.width,
            VIEWPORT.height,
            0.5,
            { skipPlayerToken: true },
          ),
        `drawDungeonViewport (nonGrid=${String(forceNonGrid)}) survives throwing cell getters`,
      ).not.toThrow();
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(vpRec.ops.length, 'drawDungeonViewport renders healthy siblings instead of black-screening').toBeGreaterThan(
        0,
      );
    }

    // R2 [P1-1]: Frame-2 incremental static patch uses nextStates[idx] at dirty-tile scan (0 bare cell.fog read at L9743,
    // survives throw on read #2, and patches dirty tiles without static-cache desync)
    disposeTileCaches();
    activeDom?.restore();
    activeDom = installSpyDom();
    let frame2FogReads = 0;
    const frame2FlippingCell = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'none' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        frame2FogReads += 1;
        if (frame2FogReads === 1) return 'visible';
        throw new Error('hostile read #2 during incremental patch');
      },
    };
    const frame1Cells: DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: true, fog: 'visible' }),
      makeCell(2, 2, { walkable: true, fog: 'hidden' }),
      makeCell(3, 2, { walkable: true, fog: 'visible' }),
    ];
    const incRec = createRecorder();
    drawDungeonViewport(
      incRec.ctx,
      { floor: 1, width: 5, height: 5, playerX: 3, playerY: 2, cells: frame1Cells },
      VIEWPORT.width,
      VIEWPORT.height,
      0.2,
      { skipPlayerToken: true },
    );
    const incStaticCanvas = activeDom.findStaticCanvas();
    expect(incStaticCanvas, 'Frame-1 creates offscreen StaticDungeonCache').toBeDefined();
    const incCanvasCountBefore = activeDom.canvases.length;
    incStaticCanvas?.rec.reset();
    const frame2Cells: DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: true, fog: 'visible' }),
      frame2FlippingCell as unknown as DungeonRenderCell,
      makeCell(3, 2, { walkable: true, fog: 'visible' }),
    ];
    expect(
      () =>
        drawDungeonViewport(
          incRec.ctx,
          { floor: 1, width: 5, height: 5, playerX: 3, playerY: 2, cells: frame2Cells },
          VIEWPORT.width,
          VIEWPORT.height,
          0.3,
          { skipPlayerToken: true },
        ),
      'Frame-2 incremental patch survives cell whose .fog throws after first snapshot read',
    ).not.toThrow();
    expect(frame2FogReads, 'Frame-2 incremental patch reads cell.fog strictly 1x (zero re-reads)').toBe(1);
    expect(activeDom.canvases.length, 'Frame-2 reused StaticDungeonCache without cold rebuild').toBe(incCanvasCountBefore);
    const f1AbyssBg = FLOOR_THEMES[1].palette.abyssBg;
    const incTileSize = 64;
    const incPad = incTileSize * 2;
    const incDrawOx = Math.round(VIEWPORT.width * 0.5 - (3 + 0.5) * incTileSize) + incPad;
    const incDrawOy = Math.round(VIEWPORT.height * 0.5 - (2 + 0.5) * incTileSize) + incPad;
    const tile22Tx = incDrawOx + 2 * incTileSize;
    const tile22Ty = incDrawOy + 2 * incTileSize;
    const tile22FloorStoneOps = (incStaticCanvas?.rec.ops ?? []).filter(
      (o) =>
        o.op !== 'drawImage' &&
        !(o.op === 'fillRect' && o.style === f1AbyssBg) &&
        o.bounds !== null &&
        o.bounds.cx >= tile22Tx &&
        o.bounds.cx <= tile22Tx + incTileSize &&
        o.bounds.cy >= tile22Ty &&
        o.bounds.cy <= tile22Ty + incTileSize,
    );
    expect(
      tile22FloorStoneOps.length,
      'Frame-2 incremental dirty-tile patch paints actual floor stone ops for (2,2) (not a blank abyss hole)',
    ).toBeGreaterThan(0);

    // Frame-3 cache coherence: clean view with (2,2)='visible' hits zero-diff fast path without rebuilding or stale hole
    incStaticCanvas?.rec.reset();
    const frame3Cells: DungeonRenderCell[] = [
      makeCell(1, 1, { walkable: true, fog: 'visible' }),
      makeCell(2, 2, { walkable: true, fog: 'visible' }),
      makeCell(3, 2, { walkable: true, fog: 'visible' }),
    ];
    drawDungeonViewport(
      incRec.ctx,
      { floor: 1, width: 5, height: 5, playerX: 3, playerY: 2, cells: frame3Cells },
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      { skipPlayerToken: true },
    );
    expect(activeDom.canvases.length, 'Frame-3 reused coherent StaticDungeonCache').toBe(incCanvasCountBefore);
    expect(
      incStaticCanvas?.rec.ops.length ?? -1,
      'Frame-3 clean view hits zero-diff static cache cleanly because (2,2) was baked on Frame 2',
    ).toBe(0);
    expect(incRec.getSaveDepth()).toBe(0);

    // R2 [P1-2]: 2-frame sameDungeonRef cache-hit test proving ALL 3 Pass 2b loops (walkable boss floor seal,
    // animated lantern sconce, and dynamic wall secret seal) execute on Frame 2 and emit 0 ops on hidden-flipped tiles!
    disposeTileCaches();
    activeDom?.restore();
    activeDom = installSpyDom();
    let hidePass2bTiles = false;
    let floorBossFogReads = 0;
    let wallSecretFogReads = 0;
    const cachedBossFloor = {
      x: 2,
      y: 2,
      walkable: true,
      marker: 'boss' as RoomMarker,
      hasLantern: true,
      get fog(): FogState {
        if (hidePass2bTiles) floorBossFogReads += 1;
        return hidePass2bTiles ? 'hidden' : 'visible';
      },
    };
    const cachedSecretWall = {
      x: 1,
      y: 2,
      walkable: false,
      marker: 'secret' as RoomMarker,
      hasLantern: true,
      get fog(): FogState {
        if (hidePass2bTiles) wallSecretFogReads += 1;
        return hidePass2bTiles ? 'hidden' : 'visible';
      },
    };
    const sameDungeonView: DungeonRenderView = {
      floor: 1,
      width: 5,
      height: 5,
      playerX: 3,
      playerY: 2,
      cells: [
        cachedSecretWall as unknown as DungeonRenderCell,
        cachedBossFloor as unknown as DungeonRenderCell,
        makeCell(3, 2, { walkable: true, fog: 'visible' }),
      ],
    };
    // Compute exact screen rects for tile (1,2) (wall secret) and tile (2,2) (floor boss) under VIEWPORT 640x480
    const p2bTs = 64;
    const p2bOx = Math.round(VIEWPORT.width * 0.5 - (3 + 0.5) * p2bTs);
    const p2bOy = Math.round(VIEWPORT.height * 0.5 - (2 + 0.5) * p2bTs);
    const isClippedToTile = (op: RecordedOp, gx: number, gy: number): boolean => {
      const tx = p2bOx + gx * p2bTs;
      const ty = p2bOy + gy * p2bTs;
      return op.clipRects.some(
        (r) =>
          Math.abs(r.x - tx) < 1e-3 &&
          Math.abs(r.y - ty) < 1e-3 &&
          Math.abs(r.w - p2bTs) < 1e-3 &&
          Math.abs(r.h - p2bTs) < 1e-3,
      );
    };

    // Frame 1 (visible): warm StaticDungeonCache so animatedSealCells & animatedLanternSconceCells contain both tiles
    const f1Pass2bRec = createRecorder();
    drawDungeonViewport(f1Pass2bRec.ctx, sameDungeonView, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(
      f1Pass2bRec.ops.filter((o) => o.op !== 'drawImage' && isClippedToTile(o, 2, 2)).length,
      'Frame 1 positive control: Pass 2b emits non-drawImage ops clipped to walkable boss+sconce tile (2,2)',
    ).toBeGreaterThan(0);
    expect(
      f1Pass2bRec.ops.filter((o) => o.op !== 'drawImage' && isClippedToTile(o, 1, 2)).length,
      'Frame 1 positive control: Pass 2b emits non-drawImage ops clipped to wall secret+sconce tile (1,2)',
    ).toBeGreaterThan(0);

    // Frame 2 (sameDungeonRef + same cells ref cache hit with hidePass2bTiles = true):
    // Under [WORLD-AUD-45.2] + [AUD-12A-2] single-read snapshot contract, Pass 2b decodes from
    // pre-snapped state with 0 live .fog re-reads on a coherent immutable-view cache hit!
    hidePass2bTiles = true;
    const f2Pass2bRec = createRecorder();
    drawDungeonViewport(f2Pass2bRec.ctx, sameDungeonView, VIEWPORT.width, VIEWPORT.height, 0.5, {
      skipPlayerToken: true,
    });
    expect(f2Pass2bRec.getSaveDepth()).toBe(0);
    expect(
      floorBossFogReads,
      'Frame 2 coherent cache hit incurs 0 live .fog re-reads on walkable boss+sconce tile (2,2)',
    ).toBe(0);
    expect(
      wallSecretFogReads,
      'Frame 2 coherent cache hit incurs 0 live .fog re-reads on wall secret+sconce tile (1,2)',
    ).toBe(0);

    // Frame 3 (swapped cells array / new view with hidePass2bTiles = true):
    // Incremental dirty-tile patch reads each cell's .fog strictly 1x and removes both tiles from Pass 2b!
    const f3Pass2bRec = createRecorder();
    drawDungeonViewport(
      f3Pass2bRec.ctx,
      { ...sameDungeonView, cells: [...sameDungeonView.cells] },
      VIEWPORT.width,
      VIEWPORT.height,
      0.6,
      { skipPlayerToken: true },
    );
    expect(f3Pass2bRec.getSaveDepth()).toBe(0);
    expect(
      floorBossFogReads,
      'Frame 3 incremental patch reads walkable boss+sconce .fog strictly 1x',
    ).toBe(1);
    expect(
      wallSecretFogReads,
      'Frame 3 incremental patch reads wall secret+sconce .fog strictly 1x',
    ).toBe(1);
    expect(
      f3Pass2bRec.ops.filter((o) => o.op !== 'drawImage' && isClippedToTile(o, 2, 2)),
      'Frame 3 Pass 2b emits 0 floor-seal or sconce ops clipped to hidden-flipped (2,2)',
    ).toHaveLength(0);
    expect(
      f3Pass2bRec.ops.filter((o) => o.op !== 'drawImage' && isClippedToTile(o, 1, 2)),
      'Frame 3 Pass 2b emits 0 wall-seal or sconce ops clipped to hidden-flipped (1,2)',
    ).toHaveLength(0);

    // R2 [P2-1]: 3F Pass 2a-seal-cadence Step 0b skips cells already snapshotted in Step 0 (`allCells` shared cell read <= 1x)
    let shared3fFogReads = 0;
    const shared3fCell = {
      x: 2,
      y: 3,
      walkable: true,
      marker: 'vault' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        shared3fFogReads += 1;
        return shared3fFogReads === 1 ? 'hidden' : 'visible';
      },
    };
    const step0bRec = createRecorder();
    drawSealCourtCadenceOverlay(
      step0bRec.ctx,
      [shared3fCell as unknown as DungeonRenderCell, makeCell(3, 3)],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.8,
      undefined,
      undefined,
      1280,
      720,
      undefined,
      undefined,
      null,
      0,
      0,
      null,
      [shared3fCell as unknown as DungeonRenderCell, makeCell(3, 3), makeCell(1, 3, { walkable: false })],
    );
    expect(shared3fFogReads, '3F Step 0b skips Step-0 snapshotted cell (fog read strictly once)').toBe(1);
    expect(step0bRec.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 3. @mon-qa [R77-F5-P2-1][P2]: 5F Pass 2a-bell FOV-Edge Distance Attenuation
// =============================================================================

describe('[R77-F5-P2-1][P2] 5F Pass 2a-bell FOV-edge distance attenuation', () => {
  it('3a. retains exact 1.0x alpha for dist <= 5, attenuates monotonically across dist = 5, 6, 7 to <= 0.35x at corridor tip dx=+7, dy=0', () => {
    const theme5 = FLOOR_THEMES[5];
    const targetX = 10;
    const targetY = 5;
    const focalCell = makeCell(targetX, targetY, { hasLantern: true, isCorridor: true });

    const measureAlpha = (
      cell: DungeonRenderCell,
      px?: number,
      py?: number,
    ): { readonly a: number; readonly b: number; readonly saveDepth: number; readonly nonFinite: readonly string[] } => {
      const rec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        rec.ctx,
        [cell],
        0,
        0,
        TILE_SIZE,
        theme5,
        0.75,
        px,
        py,
        1280,
        720,
      );
      const fillOp = rec.ops.find((o) => o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL);
      const strokeOp = rec.ops.find((o) => o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE);
      return {
        a: fillOp?.alpha ?? 0,
        b: strokeOp?.alpha ?? 0,
        saveDepth: rec.getSaveDepth(),
        nonFinite: rec.nonFiniteCalls,
      };
    };

    const standalone = measureAlpha(focalCell, undefined, undefined);
    const dist0 = measureAlpha(focalCell, targetX, targetY);
    const dist4 = measureAlpha(focalCell, targetX - 4, targetY);
    const dist5 = measureAlpha(focalCell, targetX - 5, targetY);
    const dist6 = measureAlpha(focalCell, targetX - 6, targetY);
    const dist7 = measureAlpha(focalCell, targetX - 7, targetY);

    expect(standalone.a).toBeGreaterThan(0);
    expect(standalone.b).toBeGreaterThan(0);

    // dist <= 5 retains bit-exact 1.0x alpha (zero regression for all inner-FOV tiles)
    expect(dist0.a, 'dist=0 matches standalone 1.0x Pass A').toBeCloseTo(standalone.a, 6);
    expect(dist0.b, 'dist=0 matches standalone 1.0x Pass B').toBeCloseTo(standalone.b, 6);
    expect(dist4.a, 'dist=4 matches standalone 1.0x Pass A').toBeCloseTo(standalone.a, 6);
    expect(dist4.b, 'dist=4 matches standalone 1.0x Pass B').toBeCloseTo(standalone.b, 6);
    expect(dist5.a, 'dist=5 matches standalone 1.0x Pass A').toBeCloseTo(standalone.a, 6);
    expect(dist5.b, 'dist=5 matches standalone 1.0x Pass B').toBeCloseTo(standalone.b, 6);

    // Monotonic decay across dist = 5 -> 6 -> 7, reaching <= 0.35x at corridor tip dx=+7, dy=0
    expect(dist6.a, 'dist=6 Pass A strictly below dist=5').toBeLessThan(dist5.a);
    expect(dist6.b, 'dist=6 Pass B strictly below dist=5').toBeLessThan(dist5.b);
    expect(dist7.a, 'dist=7 Pass A strictly below dist=6').toBeLessThan(dist6.a);
    expect(dist7.b, 'dist=7 Pass B strictly below dist=6').toBeLessThan(dist6.b);
    expect(dist7.a / standalone.a, 'dist=7 Pass A attenuates to <= 0.35x').toBeLessThanOrEqual(0.35);
    expect(dist7.b / standalone.b, 'dist=7 Pass B attenuates to <= 0.35x').toBeLessThanOrEqual(0.35);
    expect(dist7.a, 'dist=7 Pass A stays positive & finite').toBeGreaterThan(0);
    expect(dist7.b, 'dist=7 Pass B stays positive & finite').toBeGreaterThan(0);
    expect(dist7.saveDepth).toBe(0);
    expect(dist7.nonFinite).toEqual([]);

    // Full Floor-5 viewport integration: corridor stretching from player (2,3) to tip (9,3) (dx=+7, dy=0)
    // flanked by hidden walls at (9,2) and (9,4)
    let tipX = 9;
    let tipY = 3;
    while (!isBellNodalAmbient(tipX, tipY) && tipY < 10) {
      tipY += 1;
    }
    expect(isBellNodalAmbient(tipX, tipY), 'selected corridor tip is a 5F ambient nodal anchor').toBe(true);
    const playerX = tipX - 7;
    const playerY = tipY;

    const cells: DungeonRenderCell[] = [];
    const w = tipX + 3;
    const h = tipY + 3;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (y === tipY && x >= playerX && x <= tipX) {
          cells.push(makeCell(x, y, { walkable: true, fog: 'visible', isCorridor: true }));
        } else if ((y === tipY - 1 || y === tipY + 1) && x >= playerX && x <= tipX - 1) {
          cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
        } else {
          // Flanking walls at tip (tipX, tipY +/- 1) and beyond are strictly hidden fog
          cells.push(makeCell(x, y, { walkable: false, fog: 'hidden' }));
        }
      }
    }

    const vpRec = createRecorder();
    drawDungeonViewport(
      vpRec.ctx,
      {
        floor: 5 as FloorNumber,
        width: w,
        height: h,
        playerX,
        playerY,
        cells,
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.75,
      { skipPlayerToken: true, cameraX: playerX + 3.5, cameraY: playerY },
    );
    expect(vpRec.getSaveDepth()).toBe(0);
    expect(vpRec.nonFiniteCalls).toEqual([]);

    // Compute exact viewport tileSize & origin used by drawDungeonViewport
    const rawTileSize = Math.floor(
      Math.min((VIEWPORT.width * 0.72) / w, (VIEWPORT.height * 0.76) / h),
    );
    const vpTileSize = Math.max(48, Math.min(64, rawTileSize));
    const vpOriginX = VIEWPORT.width * 0.5 - (playerX + 3.5 + 0.5) * vpTileSize;
    const vpOriginY = Math.round(VIEWPORT.height * 0.5 - (playerY + 0.5) * vpTileSize);

    const standaloneTip = measureAlpha(makeCell(tipX, tipY, { isCorridor: true }), undefined, undefined);
    const tipFillOp = vpRec.ops.find(
      (o) =>
        o.op === 'fill' &&
        o.style === BELL_NODAL_AMETHYST_POOL &&
        tileKeyOf(o.bounds, vpOriginX, vpOriginY, vpTileSize) === `${tipX},${tipY}`,
    );
    expect(tipFillOp, 'corridor tip tile emits attenuated Pass 2a-bell amethyst pool').toBeDefined();
    if (tipFillOp !== undefined) {
      expect(
        tipFillOp.alpha / standaloneTip.a,
        'viewport corridor tip (dx=+7, dy=0) attenuates Pass 2a-bell alpha to <= 0.35x',
      ).toBeLessThanOrEqual(0.35);
      // Strict FoW clip check: hidden flanking walls (tipX, tipY +/- 1) MUST NOT appear inside clip rects
      const hiddenNorthY = vpOriginY + (tipY - 1) * vpTileSize + vpTileSize * 0.5;
      const hiddenSouthY = vpOriginY + (tipY + 1) * vpTileSize + vpTileSize * 0.5;
      const tipMidX = vpOriginX + (tipX + 0.5) * vpTileSize;
      const hitsHiddenFlank = tipFillOp.clipRects.some(
        (r) =>
          tipMidX > r.x &&
          tipMidX < r.x + r.w &&
          ((hiddenNorthY > r.y && hiddenNorthY < r.y + r.h) ||
            (hiddenSouthY > r.y && hiddenSouthY < r.y + r.h)),
      );
      expect(hitsHiddenFlank, '0 FoW clip leaks onto hidden flanking walls at corridor tip').toBe(false);
    }
  });
});

// =============================================================================
// 4. Static Source-Guard Compliance
// =============================================================================

describe('[WORLD-AUD-38-10S1-F5EDGE] Static source-guard compliance', () => {
  it('4. enforces zero forbidden tokens in new test and zero hot-path allocations in tiles.ts', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-38-10s1-f5edge-render-hardening.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');

    const testCode = testSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(testSrc).not.toContain(SHADOW_PROP);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array)\b/);
  });
});
