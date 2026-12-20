import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  CHAMBER_FRAMING_PIGMENTS,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  disposeTileCaches,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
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

  if (opts.omitDrawImage !== true) {
    raw.drawImage = (_img: unknown, dx: number, dy: number): void => {
      checkFinite('drawImage', [dx, dy]);
      ops.push({
        op: 'drawImage',
        style: '<image>',
        alpha: alphaVal,
        compositeOp: compositeOpVal,
        bounds: { minX: dx, maxX: dx, minY: dy, maxY: dy, cx: dx, cy: dy },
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
  throwingProp: 'walkable' | 'fog' | 'marker' | 'framingMarker',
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

function countDrawOps(ops: readonly RecordedOp[]): number {
  return ops.filter(
    (o) => o.op === 'fill' || o.op === 'stroke' || o.op === 'fillRect' || o.op === 'strokeRect',
  ).length;
}

function countCadenceBezels(ops: readonly RecordedOp[]): number {
  return ops.filter((o) => o.op === 'stroke' && o.style === SEAL_COURT_CADENCE_FILLET).length;
}

function countCadenceWells(ops: readonly RecordedOp[]): number {
  return ops.filter((o) => o.op === 'fill' && o.style === SEAL_COURT_CADENCE_WELL).length;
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
// 1. [WORLD-AUD-50.1][P1] 3F Step 0c fractional patrol-lantern fail-closed guard
// =============================================================================

describe('[WORLD-AUD-50.1][P1] 3F drawSealCourtCadenceOverlay Step 0c fractional patrol-lantern fail-closed guard', () => {
  it('1a. throwing exact-fractional cellLookup["5.2,5"] (.walkable / .fog / .marker) fails closed and matches non-throwing hidden cellLookup["5.2,5"] (renders focal cadence on (5,5))', () => {
    const theme3 = FLOOR_THEMES[3];
    const altar55 = makeCell(5, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'altar',
      isCorridor: false,
    });
    const patrol: readonly PatrolLanternRenderItem[] = [{ x: 5.2, y: 5 }];

    // Baseline: non-throwing hidden cellLookup['5.2,5'] rejects patrol so focal cadence renders on (5,5)
    const refLookup = new Map<string, DungeonRenderCell>([
      ['5,5', altar55],
      ['5.2,5', makeCell(5.2, 5, { walkable: true, fog: 'hidden', marker: 'none' })],
    ]);
    const refRec = createRecorder();
    drawSealCourtCadenceOverlay(
      refRec.ctx,
      [altar55],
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
      patrol,
      null,
      0,
      0,
      refLookup,
      null,
    );
    expect(refRec.getSaveDepth()).toBe(0);
    expect(refRec.nonFiniteCalls).toEqual([]);
    const refDrawOps = countDrawOps(refRec.ops);
    expect(refDrawOps, 'baseline hidden exact-fractional patrol renders focal cadence').toBeGreaterThan(0);
    expect(countCadenceBezels(refRec.ops), 'baseline emits 1 focal cadence bezel on (5,5)').toBe(1);

    // Exact reproduction for throwing .walkable, .fog, and .marker (when visible walkable)
    const throwingCases: ReadonlyArray<readonly [string, DungeonRenderCell]> = [
      ['throwing-.walkable-hidden', makeThrowingCell(5.2, 5, 'walkable', { fog: 'hidden' })],
      ['throwing-.walkable-visible', makeThrowingCell(5.2, 5, 'walkable', { fog: 'visible' })],
      ['throwing-.fog-walkable', makeThrowingCell(5.2, 5, 'fog', { walkable: true })],
      [
        'throwing-.marker-visible-walkable',
        makeThrowingCell(5.2, 5, 'marker', { walkable: true, fog: 'visible' }),
      ],
    ];

    for (const [label, hostileCell] of throwingCases) {
      const lookup = new Map<string, DungeonRenderCell>([
        ['5,5', altar55],
        ['5.2,5', hostileCell],
      ]);
      const rec = createRecorder();
      drawSealCourtCadenceOverlay(
        rec.ctx,
        [altar55],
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
        patrol,
        null,
        0,
        0,
        lookup,
        null,
      );
      expect(rec.getSaveDepth(), `${label} balanced save/restore`).toBe(0);
      expect(rec.nonFiniteCalls, `${label} 0 non-finite calls`).toEqual([]);
      expect(
        countDrawOps(rec.ops),
        `${label} must reject fractional patrol fail-closed and match hidden baseline drawOps`,
      ).toBe(refDrawOps);
      expect(
        countCadenceBezels(rec.ops),
        `${label} must render 1 focal cadence bezel on (5,5)`,
      ).toBe(1);
    }
  });

  it('1b. throwing or hidden fractional (5.2,5) in visibleWalkableCells followed by visible (5,5) still rejects patrol (5.2,5) fail-closed', () => {
    const theme3 = FLOOR_THEMES[3];
    const altar55 = makeCell(5, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'altar',
      isCorridor: false,
    });
    const patrol: readonly PatrolLanternRenderItem[] = [{ x: 5.2, y: 5 }];

    // Case 1: Throwing (5.2,5) in visibleWalkableCells followed by visible altar (5,5)
    const throwingRec = createRecorder();
    drawSealCourtCadenceOverlay(
      throwingRec.ctx,
      [makeThrowingCell(5.2, 5, 'walkable', { fog: 'hidden' }), altar55],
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
      patrol,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['5,5', altar55],
        ['5.2,5', makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'none' })],
      ]),
      null,
    );
    expect(throwingRec.getSaveDepth()).toBe(0);
    expect(
      countCadenceBezels(throwingRec.ops),
      'throwing (5.2,5) in visibleWalkableCells tombstones stale visible cellLookup["5.2,5"] and blocks (5,5) promotion',
    ).toBe(1);

    // Case 2: Hidden (5.2,5) tombstone in visibleWalkableCells followed by visible altar (5,5)
    const hiddenTombRec = createRecorder();
    drawSealCourtCadenceOverlay(
      hiddenTombRec.ctx,
      [makeCell(5.2, 5, { walkable: false, fog: 'hidden', marker: 'none' }), altar55],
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
      patrol,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['5,5', altar55],
        ['5.2,5', makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'none' })],
      ]),
      null,
    );
    expect(hiddenTombRec.getSaveDepth()).toBe(0);
    expect(
      countCadenceBezels(hiddenTombRec.ops),
      'hidden (5.2,5) in visibleWalkableCells beats stale visible cellLookup["5.2,5"] and blocks (5,5) promotion',
    ).toBe(1);
  });

  it('1c. preserves valid patrol suppression across absent-fractional fallback, cellLookup=null, allCells, exact-fractional visible, and 3F drawDungeonViewport pre-snapped path', () => {
    const theme3 = FLOOR_THEMES[3];
    const altar55 = makeCell(5, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'altar',
      isCorridor: false,
    });
    const fracPatrol: readonly PatrolLanternRenderItem[] = [{ x: 5.2, y: 5 }];
    const intPatrol: readonly PatrolLanternRenderItem[] = [{ x: 5, y: 5 }];

    // (i) Fractional patrol (5.2,5) with cellLookup lacking '5.2,5' legitimately falls back to visible (5,5)
    const fallbackRec = createRecorder();
    drawSealCourtCadenceOverlay(
      fallbackRec.ctx,
      [altar55],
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
      fracPatrol,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([['5,5', altar55]]),
      null,
    );
    expect(countCadenceBezels(fallbackRec.ops), 'absent "5.2,5" falls back to visible (5,5) and suppresses cadence').toBe(0);
    expect(countCadenceWells(fallbackRec.ops)).toBe(0);

    // (ii) Standalone cellLookup === null with fractional patrol (5.2,5) over visible (5,5)
    const standaloneRec = createRecorder();
    drawSealCourtCadenceOverlay(
      standaloneRec.ctx,
      [altar55],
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
      fracPatrol,
      null,
      0,
      0,
      null,
      null,
    );
    expect(countCadenceBezels(standaloneRec.ops), 'cellLookup=null suppresses cadence on visible (5,5)').toBe(0);

    // (iii) Standalone allCells without cellLookup with fractional patrol (5.2,5)
    const allCellsRec = createRecorder();
    drawSealCourtCadenceOverlay(
      allCellsRec.ctx,
      [altar55],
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
      fracPatrol,
      null,
      0,
      0,
      null,
      [altar55],
    );
    expect(countCadenceBezels(allCellsRec.ops), 'allCells suppresses cadence on visible (5,5)').toBe(0);

    // (iv) Exact-fractional visible cellLookup['5.2,5'] suppresses cadence
    const exactVisRec = createRecorder();
    drawSealCourtCadenceOverlay(
      exactVisRec.ctx,
      [altar55],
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
      fracPatrol,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([
        ['5,5', altar55],
        ['5.2,5', makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'none' })],
      ]),
      null,
    );
    expect(countCadenceBezels(exactVisRec.ops), 'visible exact-fractional cellLookup["5.2,5"] suppresses cadence').toBe(0);

    // (v) Integer patrol (5,5) with visible (5,5) suppresses cadence
    const intRec = createRecorder();
    drawSealCourtCadenceOverlay(
      intRec.ctx,
      [altar55],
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
      intPatrol,
      null,
      0,
      0,
      new Map<string, DungeonRenderCell>([['5,5', altar55]]),
      null,
    );
    expect(countCadenceBezels(intRec.ops), 'integer patrol (5,5) suppresses cadence').toBe(0);

    // (vi) 3F drawDungeonViewport non-grid pre-snapped path (F1 + F2 cache hit)
    for (const useDom of [false, true]) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      if (useDom) {
        activeDom = installSpyDom();
      }
      const hiddenFracCells: DungeonRenderCell[] = [
        makeCell(-1, -1, { walkable: false, fog: 'hidden' }),
        altar55,
        makeCell(5.2, 5, { walkable: true, fog: 'hidden', marker: 'none' }),
      ];
      const viewHidden: DungeonRenderView = {
        floor: 3,
        width: 9,
        height: 9,
        playerX: 5,
        playerY: 5,
        cells: hiddenFracCells,
        patrolLanterns: fracPatrol,
      };
      const vpRec = createRecorder({ omitDrawImage: !useDom });
      drawDungeonViewport(vpRec.ctx, viewHidden, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(
        countCadenceBezels(vpRec.ops),
        `viewport non-grid F1 useDom=${String(useDom)} hidden (5.2,5) rejects patrol -> 1 bezel on (5,5)`,
      ).toBe(1);

      vpRec.reset();
      drawDungeonViewport(vpRec.ctx, viewHidden, VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
      });
      expect(
        countCadenceBezels(vpRec.ops),
        `viewport non-grid F2 cache-hit useDom=${String(useDom)} hidden (5.2,5) rejects patrol -> 1 bezel on (5,5)`,
      ).toBe(1);
    }
  });
});

// =============================================================================
// 2. [WORLD-AUD-50.2][P1] Fractional hidden tombstones & anchors survive bucket eviction
// =============================================================================

describe('[WORLD-AUD-50.2][P1] Fractional hidden tombstones & anchors survive rounded-bucket eviction (3F cadence + 2F/4F/5F chamber framing)', () => {
  const chamberFloors: readonly (2 | 4 | 5)[] = [2, 4, 5];

  it('2a. exact reproduction (3F): fractional hidden tombstone (5.2,5) followed by (5,5) blocks stale cellLookup["5.2,5"] boss with 0 redundant lookup gets', () => {
    const c42 = makeCell(4.2, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const tomb52 = makeCell(5.2, 5, {
      walkable: false,
      fog: 'hidden',
      marker: 'none',
    });
    const c50 = makeCell(5, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const staleBoss52 = makeCell(5.2, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'boss',
      isCorridor: false,
    });

    const theme3 = FLOOR_THEMES[3];
    const bossPig3 = SEAL_COURT_INLAY_PIGMENTS.boss;

    let fracBossGets3 = 0;
    const rawMap3 = new Map<string, DungeonRenderCell>([
      ['4.2,5', c42],
      ['5.2,5', staleBoss52],
      ['5,5', c50],
    ]);
    const spyLookup3 = {
      get(key: string): DungeonRenderCell | undefined {
        if (key === '5.2,5') {
          fracBossGets3 += 1;
        }
        return rawMap3.get(key);
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;

    // Clean baseline (cellLookup['5.2,5'] is also hidden)
    const cleanRec3 = createRecorder();
    drawSealCourtCadenceOverlay(
      cleanRec3.ctx,
      [c42, tomb52, c50],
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
      new Map<string, DungeonRenderCell>([
        ['4.2,5', c42],
        ['5.2,5', tomb52],
        ['5,5', c50],
      ]),
      null,
    );
    const cleanOps3 = countDrawOps(cleanRec3.ops);

    const rec3 = createRecorder();
    drawSealCourtCadenceOverlay(
      rec3.ctx,
      [c42, tomb52, c50],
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
      spyLookup3,
      null,
    );
    expect(rec3.getSaveDepth()).toBe(0);
    expect(rec3.nonFiniteCalls).toEqual([]);
    expect(
      rec3.ops.filter((o) => o.style === bossPig3.apron || o.style === bossPig3.rail),
      '3F fractional hidden tombstone (5.2,5) blocks stale cellLookup["5.2,5"] boss despite later (5,5)',
    ).toHaveLength(0);
    expect(countDrawOps(rec3.ops), '3F draw ops match clean hidden baseline (0 leaked boss inlays)').toBe(
      cleanOps3,
    );
    expect(fracBossGets3, '3F seeded fractional tombstone incurs 0 redundant cellLookup.get("5.2,5") calls').toBe(
      0,
    );
  });

  it('2b. exact reproduction (2F/4F/5F): fractional hidden tombstone (5.2,5) followed by (5,5) blocks stale cellLookup["5.2,5"] boss with 0 redundant lookup gets', () => {
    const c42 = makeCell(4.2, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const tomb52 = makeCell(5.2, 5, {
      walkable: false,
      fog: 'hidden',
      marker: 'none',
    });
    const c50 = makeCell(5, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'none',
      isCorridor: false,
    });
    const staleBoss52 = makeCell(5.2, 5, {
      walkable: true,
      fog: 'visible',
      marker: 'boss',
      isCorridor: false,
    });

    for (const floor of chamberFloors) {
      const theme = FLOOR_THEMES[floor];
      const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
      let fracBossGets = 0;
      const rawMap = new Map<string, DungeonRenderCell>([
        ['4.2,5', c42],
        ['5.2,5', staleBoss52],
        ['5,5', c50],
      ]);
      const spyLookup = {
        get(key: string): DungeonRenderCell | undefined {
          if (key === '5.2,5') {
            fracBossGets += 1;
          }
          return rawMap.get(key);
        },
      } as unknown as ReadonlyMap<string, DungeonRenderCell>;

      const rec = createRecorder();
      drawSpecialRoomChamberFramingOverlay(
        rec.ctx,
        [c42, tomb52, c50],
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
        spyLookup,
        null,
        null,
      );
      expect(rec.getSaveDepth(), `F${floor} balanced save/restore`).toBe(0);
      expect(rec.nonFiniteCalls, `F${floor} 0 non-finite calls`).toEqual([]);
      expect(
        rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
        `F${floor} fractional hidden tombstone (5.2,5) blocks stale cellLookup["5.2,5"] boss despite later (5,5)`,
      ).toHaveLength(0);
      expect(countDrawOps(rec.ops), `F${floor} leaks 0 framing draw ops`).toBe(0);
      expect(fracBossGets, `F${floor} seeded fractional tombstone incurs 0 redundant cellLookup.get("5.2,5") calls`).toBe(
        0,
      );
    }
  });

  it('2c. fractional hidden tombstone (5.2,5) evicted by sibling fractional (5.1,5) or throwing (5.2,5) evicted by (5,5) still leaks 0 boss inlays on 3F and 2F/4F/5F', () => {
    const c42 = makeCell(4.2, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const tomb52 = makeCell(5.2, 5, { walkable: false, fog: 'hidden', marker: 'none' });
    const c51 = makeCell(5.1, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const c50 = makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const staleBoss52 = makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });

    const cases: ReadonlyArray<readonly [string, readonly DungeonRenderCell[], ReadonlyMap<string, DungeonRenderCell>]> = [
      [
        'evicted-by-sibling-fractional-(5.1,5)',
        [c42, tomb52, c51],
        new Map<string, DungeonRenderCell>([
          ['4.2,5', c42],
          ['5.2,5', staleBoss52],
          ['5.1,5', c51],
        ]),
      ],
      [
        'throwing-(5.2,5)-evicted-by-(5,5)',
        [c42, makeThrowingCell(5.2, 5, 'walkable', { fog: 'hidden' }), c50],
        new Map<string, DungeonRenderCell>([
          ['4.2,5', c42],
          ['5.2,5', staleBoss52],
          ['5,5', c50],
        ]),
      ],
    ];

    for (const [label, vis, lookup] of cases) {
      const rec3 = createRecorder();
      drawSealCourtCadenceOverlay(
        rec3.ctx,
        vis,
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
        null,
        0,
        0,
        lookup,
        null,
      );
      const bossPig3 = SEAL_COURT_INLAY_PIGMENTS.boss;
      expect(
        rec3.ops.filter((o) => o.style === bossPig3.apron || o.style === bossPig3.rail),
        `3F ${label}: 0 leaked boss inlay ops`,
      ).toHaveLength(0);

      for (const floor of chamberFloors) {
        const rec = createRecorder();
        drawSpecialRoomChamberFramingOverlay(
          rec.ctx,
          vis,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[floor],
          0.5,
          VIEWPORT.width,
          VIEWPORT.height,
          null,
          0,
          0,
          lookup,
          null,
          null,
        );
        const bossPig = CHAMBER_FRAMING_PIGMENTS[floor].boss;
        expect(
          rec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
          `F${floor} ${label}: 0 leaked boss inlay ops`,
        ).toHaveLength(0);
      }
    }
  });

  it('2d. fractional visible anchor survives later integer (5,5), and duplicate exact-fractional (5.2,5) preserves strict last-wins order on 3F and 2F/4F/5F', () => {
    const c42 = makeCell(4.2, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const visVault52 = makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
    const visBoss52 = makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });
    const tomb52 = makeCell(5.2, 5, { walkable: false, fog: 'hidden', marker: 'none' });
    const c50 = makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const staleHidden52 = makeCell(5.2, 5, { walkable: true, fog: 'hidden', marker: 'none' });

    const lookupStaleHidden = new Map<string, DungeonRenderCell>([
      ['4.2,5', c42],
      ['5.2,5', staleHidden52],
      ['5,5', c50],
    ]);
    const lookupStaleBoss = new Map<string, DungeonRenderCell>([
      ['4.2,5', c42],
      ['5.2,5', visBoss52],
      ['5,5', c50],
    ]);

    const runFloorCheck = (floor: FloorNumber): void => {
      const theme = FLOOR_THEMES[floor];
      const vaultPig =
        floor === 3 ? SEAL_COURT_INLAY_PIGMENTS.vault : CHAMBER_FRAMING_PIGMENTS[floor as 2 | 4 | 5].vault;
      const bossPig =
        floor === 3 ? SEAL_COURT_INLAY_PIGMENTS.boss : CHAMBER_FRAMING_PIGMENTS[floor as 2 | 4 | 5].boss;

      const draw = (
        rec: RecorderHandle,
        vis: readonly DungeonRenderCell[],
        lookup: ReadonlyMap<string, DungeonRenderCell>,
      ): void => {
        if (floor === 3) {
          drawSealCourtCadenceOverlay(
            rec.ctx,
            vis,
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
            undefined,
            null,
            0,
            0,
            lookup,
            null,
          );
        } else {
          drawSpecialRoomChamberFramingOverlay(
            rec.ctx,
            vis,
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
            lookup,
            null,
            null,
          );
        }
      };

      // (i) Reverse: fractional visible vault (5.2,5) followed by integer plain (5,5) beats stale hidden cellLookup['5.2,5']
      const revRec = createRecorder();
      draw(revRec, [c42, visVault52, c50], lookupStaleHidden);
      expect(
        revRec.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail).length,
        `F${floor} fractional visible vault (5.2,5) survives later integer (5,5)`,
      ).toBe(2);

      // (ii) Last-wins duplicate (5.2,5): [boss(5.2,5), hidden(5.2,5), plain(5,5)] -> hidden wins (0 boss ops)
      const lwHiddenRec = createRecorder();
      draw(lwHiddenRec, [c42, visBoss52, tomb52, c50], lookupStaleBoss);
      expect(
        lwHiddenRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
        `F${floor} last-wins duplicate [boss(5.2,5), hidden(5.2,5), plain(5,5)] emits 0 boss ops`,
      ).toHaveLength(0);

      // (iii) Last-wins duplicate (5.2,5): [hidden(5.2,5), vault(5.2,5), plain(5,5)] -> vault wins (2 vault ops)
      const lwVaultRec = createRecorder();
      draw(lwVaultRec, [c42, tomb52, visVault52, c50], lookupStaleHidden);
      expect(
        lwVaultRec.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail).length,
        `F${floor} last-wins duplicate [hidden(5.2,5), vault(5.2,5), plain(5,5)] emits 2 vault ops`,
      ).toBe(2);
    };

    runFloorCheck(3);
    for (const floor of chamberFloors) {
      runFloorCheck(floor);
    }
  });

  it('2e. preserves [WORLD-AUD-48.2] & [WORLD-AUD-42.2] fractional-to-integer key isolation (seeded fractional boss (5.2,5) NEVER aliases integer (5,5) for candidate (5,4))', () => {
    const intCand54 = makeCell(5, 4, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const fracCand42 = makeCell(4.2, 5, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const intTomb55 = makeCell(5, 5, { walkable: false, fog: 'hidden', marker: 'none' });
    const fracBoss52 = makeCell(5.2, 5, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });

    // Case 1: Both intTomb55 (5,5) and fracBoss52 (5.2,5) seeded into NEIGHBOR_INDEX in the same bucket (5,5):
    // intCand54 (5,4) looks South -> (5,5) MUST resolve intTomb55 (0 boss ops on (5,4));
    // fracCand42 (4.2,5) looks East -> (5.2,5) MUST resolve fracBoss52 (2 boss ops on (4.2,5)).
    const lookupBoth = new Map<string, DungeonRenderCell>([
      ['5,4', intCand54],
      ['4.2,5', fracCand42],
      ['5,5', makeCell(5, 5, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
      ['5.2,5', makeCell(5.2, 5, { walkable: true, fog: 'hidden', marker: 'none' })],
    ]);

    // Case 2: Only fracBoss52 (5.2,5) in visibleWalkableCells, cellLookup['5,5'] is hidden wall:
    // intCand54 (5,4) looks South -> (5,5) MUST NOT hit NEIGHBOR_INDEX['5.2,5'] (0 boss ops on (5,4)).
    const lookupWall55 = new Map<string, DungeonRenderCell>([
      ['5,4', intCand54],
      ['5,5', makeCell(5, 5, { walkable: false, fog: 'hidden', marker: 'none' })],
    ]);

    const checkIsolation = (floor: FloorNumber): void => {
      const theme = FLOOR_THEMES[floor];
      const bossPig =
        floor === 3 ? SEAL_COURT_INLAY_PIGMENTS.boss : CHAMBER_FRAMING_PIGMENTS[floor as 2 | 4 | 5].boss;
      const runDraw = (
        rec: RecorderHandle,
        vis: readonly DungeonRenderCell[],
        lookup: ReadonlyMap<string, DungeonRenderCell>,
      ): void => {
        if (floor === 3) {
          drawSealCourtCadenceOverlay(
            rec.ctx,
            vis,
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
            undefined,
            null,
            0,
            0,
            lookup,
            null,
          );
        } else {
          drawSpecialRoomChamberFramingOverlay(
            rec.ctx,
            vis,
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
            lookup,
            null,
            null,
          );
        }
      };

      const recBoth = createRecorder();
      runDraw(recBoth, [intCand54, fracCand42, intTomb55, fracBoss52], lookupBoth);
      expect(recBoth.getSaveDepth()).toBe(0);
      const bossOps = recBoth.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail);
      const opsOnInt54 = bossOps.filter(
        (o) =>
          o.bounds !== null &&
          o.bounds.cx >= 5 * TILE_SIZE &&
          o.bounds.cx <= 6 * TILE_SIZE &&
          o.bounds.cy >= 4 * TILE_SIZE &&
          o.bounds.cy <= 5 * TILE_SIZE,
      );
      expect(
        opsOnInt54,
        `F${floor}: seeded fractional boss (5.2,5) must NOT alias integer tombstone (5,5) for (5,4)`,
      ).toHaveLength(0);
      expect(
        bossOps.length,
        `F${floor}: fractional candidate (4.2,5) receives exact 2 boss ops from fractional boss (5.2,5)`,
      ).toBe(2);

      const recWall = createRecorder();
      runDraw(recWall, [intCand54, fracBoss52], lookupWall55);
      expect(recWall.getSaveDepth()).toBe(0);
      expect(
        recWall.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
        `F${floor}: seeded fractional boss (5.2,5) alone never aliases hidden wall cellLookup["5,5"] for (5,4)`,
      ).toHaveLength(0);
    };

    checkIsolation(3);
    for (const floor of chamberFloors) {
      checkIsolation(floor);
    }
  });
});

// =============================================================================
// 3. Static Source-Guard, Zero-Allocation & Redline Compliance (Commit 208B)
// =============================================================================

describe('[Commit 208B] Static source-guard, zero-allocation & hardening compliance', () => {
  it('3. enforces zero forbidden tokens, zero hot-path allocations, and Commit 208B structural invariants in tiles.ts & this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-50-render-hardening.test.ts'),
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

    // Structural invariant for [WORLD-AUD-50.1]: Step 0c in drawSealCourtCadenceOverlayInternal
    // no longer overrides fail-closed st === 0 via SCRATCH_SEAL_CADENCE_DEDUP_INDEX fallbackSlot
    const step0cStart = tilesSrc.indexOf('// 0c. Collect confirmed-visible walkable patrol lantern centers');
    const subPass2Start = tilesSrc.indexOf('// 1. Sub-Pass 2 (ts >= 16, cap 48):', step0cStart);
    expect(step0cStart).toBeGreaterThan(-1);
    expect(subPass2Start).toBeGreaterThan(step0cStart);
    const step0cBody = tilesSrc.slice(step0cStart, subPass2Start);
    expect(step0cBody).not.toContain('fallbackSlot');
    expect(step0cBody).not.toContain('SCRATCH_SEAL_CADENCE_DEDUP_INDEX');
  });
});
