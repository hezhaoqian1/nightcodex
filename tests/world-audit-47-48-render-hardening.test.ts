import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  disposeTileCaches,
  drawDungeonViewport,
  drawSealCourtCadenceOverlay,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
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
  readonly clipRects: readonly RecordedRect[];
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: string[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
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

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-48.2][P1] 3F drawSealCourtCadenceOverlay exact-coord guard
//    (blocking fractional Boss/Vault framing spoofs & preserving exact-int tombstones)
// =============================================================================

describe('[WORLD-AUD-48.2][P1] 3F drawSealCourtCadenceOverlay fractional-coord & tombstone hardening', () => {
  it('1a. blocks fractional boss (1.2,1) from spoofing Boss framing inlay over hidden wall at cellLookup(1,1), and blocks fractional plain from suppressing vault', () => {
    const theme3 = FLOOR_THEMES[3];
    const bossPig = SEAL_COURT_INLAY_PIGMENTS.boss;
    const vaultPig = SEAL_COURT_INLAY_PIGMENTS.vault;

    const cand = makeCell(0, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const fracBoss = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false });
    const hiddenWall = makeCell(1, 1, { walkable: false, fog: 'hidden', marker: 'none' });
    const wallLookup = new Map<string, DungeonRenderCell>([
      ['0,1', cand],
      ['1,1', hiddenWall],
    ]);

    const spoofRec = createRecorder();
    drawSealCourtCadenceOverlay(
      spoofRec.ctx,
      [cand, fracBoss],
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
      wallLookup,
      null,
    );
    expect(spoofRec.getSaveDepth()).toBe(0);
    expect(spoofRec.nonFiniteCalls).toEqual([]);
    expect(
      spoofRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
      'fractional boss (1.2,1) must NOT spoof Boss framing inlay over hidden wall at cellLookup(1,1)',
    ).toHaveLength(0);

    // Reverse: fractional plain (1.2,1) must NOT suppress authoritative vault in cellLookup(1,1)
    const fracPlain = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const trueVault = makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
    const vaultLookup = new Map<string, DungeonRenderCell>([
      ['0,1', cand],
      ['1,1', trueVault],
    ]);

    const suppressRec = createRecorder();
    drawSealCourtCadenceOverlay(
      suppressRec.ctx,
      [cand, fracPlain],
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
      vaultLookup,
      null,
    );
    expect(suppressRec.getSaveDepth()).toBe(0);
    expect(
      suppressRec.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail).length,
      'fractional plain (1.2,1) must NOT suppress authoritative vault at cellLookup(1,1)',
    ).toBeGreaterThanOrEqual(2);
  });

  it('1b. preserves exact-integer hidden-tombstone precedence over later fractional cells & 0 redundant cellLookup.get calls, and blocks fractional patrol aliasing', () => {
    const theme3 = FLOOR_THEMES[3];
    const bossPig = SEAL_COURT_INLAY_PIGMENTS.boss;
    const vaultPig = SEAL_COURT_INLAY_PIGMENTS.vault;
    const cand = makeCell(0, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });

    // Case 1: Exact-integer hidden tombstone at (1,1) beats later fractional (1.2,1) boss AND stale cellLookup(1,1) boss
    const tombRec = createRecorder();
    drawSealCourtCadenceOverlay(
      tombRec.ctx,
      [
        cand,
        makeCell(1, 1, { walkable: true, fog: 'hidden', marker: 'boss', isCorridor: false }),
        makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false }),
      ],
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
        ['0,1', cand],
        ['1,1', makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'boss', isCorridor: false })],
      ]),
      null,
    );
    expect(tombRec.getSaveDepth()).toBe(0);
    expect(
      tombRec.ops.filter((o) => o.style === bossPig.apron || o.style === bossPig.rail),
      'exact-int hidden tombstone (1,1) blocks later fractional (1.2,1) boss & stale cellLookup boss',
    ).toHaveLength(0);

    // Case 2: Exact-integer vault at (1,1) resolves with 0 redundant cellLookup.get('1,1') calls and survives later fractional (1.2,1) plain
    let intLookupGets = 0;
    const exactVault = makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'vault', isCorridor: false });
    const rawMap = new Map<string, DungeonRenderCell>([
      ['0,1', cand],
      ['1,1', exactVault],
    ]);
    const spyLookup = {
      get(key: string): DungeonRenderCell | undefined {
        if (key === '1,1') {
          intLookupGets += 1;
        }
        return rawMap.get(key);
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;

    const seededRec = createRecorder();
    drawSealCourtCadenceOverlay(
      seededRec.ctx,
      [
        cand,
        exactVault,
        makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }),
      ],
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
      spyLookup,
      null,
    );
    expect(intLookupGets, 'exact-int vault (1,1) incurs 0 redundant cellLookup.get("1,1") calls').toBe(0);
    expect(
      seededRec.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail).length,
      'exact-int vault (1,1) survives later fractional (1.2,1) plain via NEIGHBOR_INDEX',
    ).toBe(2);

    // Case 3: Fractional visible cell (1.2,1) must NOT spoof patrol-lantern visibility for integer patrol (1,1) when cellLookup lacks (1,1)
    const patrolCand = makeCell(0, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const fracVisible12 = makeCell(1.2, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const patrolOnlyLookup = new Map<string, DungeonRenderCell>([['0,1', patrolCand]]);
    const patrolItems: readonly PatrolLanternRenderItem[] = [{ x: 1, y: 1 }];

    const basePatrolRec = createRecorder();
    drawSealCourtCadenceOverlay(
      basePatrolRec.ctx,
      [patrolCand],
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
      patrolOnlyLookup,
      null,
    );
    const spoofPatrolRec = createRecorder();
    drawSealCourtCadenceOverlay(
      spoofPatrolRec.ctx,
      [patrolCand, fracVisible12],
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
      patrolItems,
      null,
      0,
      0,
      patrolOnlyLookup,
      null,
    );
    const countCadenceAt01 = (ops: readonly RecordedOp[]): number =>
      ops.filter(
        (o) =>
          (o.style === SEAL_COURT_CADENCE_WELL || o.style === SEAL_COURT_CADENCE_FILLET) &&
          o.bounds !== null &&
          o.bounds.cx >= 0 &&
          o.bounds.cx < TILE_SIZE &&
          o.bounds.cy >= TILE_SIZE &&
          o.bounds.cy < 2 * TILE_SIZE,
      ).length;
    expect(
      countCadenceAt01(spoofPatrolRec.ops),
      'fractional visible (1.2,1) must NOT alias integer patrol lantern (1,1) in cellLookup fallback',
    ).toBe(countCadenceAt01(basePatrolRec.ops));
  });

  it('1c. useAllCellsMap preserves single-read TOCTOU safety (shared3fFogReads === 1) and hidden-tombstone FoW safety', () => {
    const theme3 = FLOOR_THEMES[3];
    const vaultPig = SEAL_COURT_INLAY_PIGMENTS.vault;
    const cand = makeCell(0, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });

    let shared3fFogReads = 0;
    const shared3fCell = {
      x: 1,
      y: 1,
      walkable: true,
      marker: 'vault' as RoomMarker,
      hasLantern: false,
      get fog(): FogState {
        shared3fFogReads += 1;
        return shared3fFogReads === 1 ? 'hidden' : 'visible';
      },
    } as unknown as DungeonRenderCell;

    const sharedRec = createRecorder();
    drawSealCourtCadenceOverlay(
      sharedRec.ctx,
      [shared3fCell, cand],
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
      [shared3fCell, cand],
    );
    expect(shared3fFogReads, 'shared Step-0 cell in allCells read strictly 1x (no double-read TOCTOU)').toBe(1);
    expect(
      sharedRec.ops.filter((o) => o.style === vaultPig.apron || o.style === vaultPig.rail),
      'shared flipping hidden->visible vault leaks 0 ops',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-47.4][P2] 2F Stele Brazier throwing lightRadius tombstone parity
// =============================================================================

describe('[WORLD-AUD-47.4][P2] 2F stele brazier throwing lightRadius tombstone parity', () => {
  it('2a. throwing lightRadius on last-wins lit duplicate fails closed (does NOT dispel focal mist and matches collectRenderSteleBraziers 1:1)', () => {
    const theme2 = FLOOR_THEMES[2];
    const focalCell = makeCell(3, 3, { walkable: true, fog: 'visible', marker: 'sanctuary', isCorridor: false });

    const validLit: SteleBrazierRenderItem = {
      x: 3,
      y: 3,
      state: 'lit',
      lightRadius: 6,
      turnsRemaining: 5,
    };
    const throwingRadiusLit: Record<string, unknown> = {
      x: 3,
      y: 3,
      state: 'lit',
      turnsRemaining: 5,
    };
    Object.defineProperty(throwingRadiusLit, 'lightRadius', {
      enumerable: true,
      get(): number {
        throw new Error('throwing-lightRadius-lit');
      },
    });

    // Baseline: valid lit brazier dispels focal mist on (3,3) -> 0 mist ops
    const dispelledRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      dispelledRec.ctx,
      [focalCell],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [validLit],
    );
    expect(
      dispelledRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke'),
      'baseline valid lit brazier dispels focal mist on (3,3)',
    ).toHaveLength(0);

    // Tombstoned lit duplicate with throwing lightRadius MUST fail closed -> mist is NOT dispelled!
    const tombRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      tombRec.ctx,
      [focalCell],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [validLit, throwingRadiusLit as unknown as SteleBrazierRenderItem],
    );
    expect(tombRec.getSaveDepth()).toBe(0);
    expect(tombRec.nonFiniteCalls).toEqual([]);
    expect(
      tombRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length,
      'throwing lightRadius lit duplicate tombstones earlier lit brazier so mist is NOT dispelled',
    ).toBeGreaterThan(0);

    // Full 2F drawDungeonViewport parity: 0 lit brazier lighter pools AND focal mist is NOT dispelled
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const isWall = x === 0 || y === 0 || x === 6 || y === 6;
        if (isWall) {
          cells.push(makeCell(x, y, { walkable: false, fog: 'visible' }));
        } else if (x === 3 && y === 3) {
          cells.push(focalCell);
        } else {
          cells.push(makeCell(x, y, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false }));
        }
      }
    }
    const vpRec = createRecorder({ omitDrawImage: true });
    drawDungeonViewport(
      vpRec.ctx,
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        steleBraziers: [validLit, throwingRadiusLit as unknown as SteleBrazierRenderItem],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    expect(vpRec.getSaveDepth()).toBe(0);
    expect(
      vpRec.ops.filter((o) => o.compositeOp === 'lighter'),
      'viewport collectRenderSteleBraziers tombstones throwing-lightRadius lit brazier (0 lighter pools)',
    ).toHaveLength(0);
  });

  it('2b. throwing lightRadius on unlit/spent brazier (standalone & duplicate) tombstones cleanly and emits 0 focal mist ops', () => {
    const theme2 = FLOOR_THEMES[2];
    // (1,1) satisfies (1 + 1*2) % 5 === 3 !== 0 so Loop 4 sparse ambient mist never fires here;
    // ONLY Step 1 brazier emitter can produce mist on this tile.
    const plainCell = makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });

    const validUnlit: SteleBrazierRenderItem = { x: 1, y: 1, state: 'unlit', lightRadius: 6 };
    const throwingRadiusUnlit: Record<string, unknown> = { x: 1, y: 1, state: 'unlit' };
    Object.defineProperty(throwingRadiusUnlit, 'lightRadius', {
      enumerable: true,
      get(): number {
        throw new Error('throwing-lightRadius-unlit');
      },
    });

    // Baseline: valid unlit brazier emits focal mist on (1,1)
    const baseRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      baseRec.ctx,
      [plainCell],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [validUnlit],
    );
    expect(
      baseRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length,
      'baseline valid unlit brazier at (1,1) emits focal mist',
    ).toBeGreaterThan(0);

    // Standalone throwing-lightRadius unlit brazier -> 0 mist ops
    const singleThrowRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      singleThrowRec.ctx,
      [plainCell],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [throwingRadiusUnlit as unknown as SteleBrazierRenderItem],
    );
    expect(singleThrowRec.getSaveDepth()).toBe(0);
    expect(
      singleThrowRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke'),
      'standalone unlit brazier with throwing lightRadius emits 0 focal mist ops',
    ).toHaveLength(0);

    // Duplicate throwing-lightRadius unlit brazier after validUnlit -> 0 mist ops
    const dupThrowRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      dupThrowRec.ctx,
      [plainCell],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [validUnlit, throwingRadiusUnlit as unknown as SteleBrazierRenderItem],
    );
    expect(dupThrowRec.getSaveDepth()).toBe(0);
    expect(
      dupThrowRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke'),
      'duplicate throwing lightRadius tombstones earlier valid unlit brazier (0 focal mist ops)',
    ).toHaveLength(0);
  });
});

// =============================================================================
// 3. [WORLD-AUD-48.3][P2] 2F drawSteleCloisterMistDriftOverlay Step 1
//    last-wins tombstone enforcement for invalid/throwing duplicates
// =============================================================================

describe('[WORLD-AUD-48.3][P2] 2F drawSteleCloisterMistDriftOverlay Step 1 last-wins tombstones', () => {
  it('3a. [validUnlit, invalidState / throwingState / throwingTurnsRemaining / throwingLightRadius / lit] emits 0 focal mist ops while preserving healthy siblings and emission order', () => {
    const theme2 = FLOOR_THEMES[2];
    const plainCell11 = makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const plainCell22 = makeCell(2, 2, { walkable: true, fog: 'visible', marker: 'none', isCorridor: false });
    const validUnlit11: SteleBrazierRenderItem = { x: 1, y: 1, state: 'unlit', lightRadius: 6 };
    const validUnlit22: SteleBrazierRenderItem = { x: 2, y: 2, state: 'unlit', lightRadius: 6 };

    const makeThrowingProp = (
      prop: 'state' | 'turnsRemaining' | 'lightRadius',
      base: Record<string, unknown>,
    ): SteleBrazierRenderItem => {
      const obj: Record<string, unknown> = { ...base };
      Object.defineProperty(obj, prop, {
        enumerable: true,
        get(): unknown {
          throw new Error(`boom-${prop}`);
        },
      });
      return obj as unknown as SteleBrazierRenderItem;
    };

    const tombstones: readonly (readonly [string, SteleBrazierRenderItem])[] = [
      ['invalid-state', { x: 1, y: 1, state: 'invalid' as unknown as 'unlit' }],
      ['throwing-state', makeThrowingProp('state', { x: 1, y: 1, lightRadius: 6 })],
      [
        'throwing-turnsRemaining-unlit',
        makeThrowingProp('turnsRemaining', { x: 1, y: 1, state: 'unlit', lightRadius: 6 }),
      ],
      [
        'throwing-turnsRemaining-lit',
        makeThrowingProp('turnsRemaining', { x: 1, y: 1, state: 'lit', lightRadius: 6 }),
      ],
      [
        'throwing-lightRadius',
        makeThrowingProp('lightRadius', { x: 1, y: 1, state: 'unlit' }),
      ],
      ['lit-override', { x: 1, y: 1, state: 'lit', lightRadius: 6, turnsRemaining: 5 }],
    ];

    for (const [label, tomb] of tombstones) {
      const rec = createRecorder();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [plainCell11],
        0,
        0,
        TILE_SIZE,
        theme2,
        0.5,
        undefined,
        undefined,
        VIEWPORT.width,
        VIEWPORT.height,
        [validUnlit11, tomb],
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toEqual([]);
      expect(
        rec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke'),
        `[validUnlit, ${label}] at (1,1) must emit 0 focal mist ops`,
      ).toHaveLength(0);
    }

    // Later valid unlit overrides earlier lit -> emits focal mist
    const relitRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      relitRec.ctx,
      [plainCell11],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [{ x: 1, y: 1, state: 'lit', lightRadius: 6, turnsRemaining: 5 }, validUnlit11],
    );
    expect(
      relitRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length,
      '[validLit, validUnlit] emits focal mist on last-wins unlit',
    ).toBeGreaterThan(0);

    // Expired lit (turnsRemaining: 0) overrides earlier lit as spent -> emits focal mist
    const expiredRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      expiredRec.ctx,
      [plainCell11],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        { x: 1, y: 1, state: 'lit', lightRadius: 6, turnsRemaining: 5 },
        { x: 1, y: 1, state: 'lit', lightRadius: 6, turnsRemaining: 0 },
      ],
    );
    expect(
      expiredRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length,
      '[validLit, expiredLit(turnsRemaining:0)] resolves to spent and emits focal mist',
    ).toBeGreaterThan(0);

    // Healthy sibling at (2,2) still emits identical focal mist when (1,1) is tombstoned
    const ref22Rec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      ref22Rec.ctx,
      [plainCell11, plainCell22],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [validUnlit22],
    );
    const sibRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      sibRec.ctx,
      [plainCell11, plainCell22],
      0,
      0,
      TILE_SIZE,
      theme2,
      0.5,
      undefined,
      undefined,
      VIEWPORT.width,
      VIEWPORT.height,
      [
        validUnlit11,
        validUnlit22,
        { x: 1, y: 1, state: 'invalid' as unknown as 'unlit' },
      ],
    );
    expect(
      sibRec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length,
      'healthy sibling at (2,2) emits identical focal mist ops when (1,1) is tombstoned',
    ).toBe(ref22Rec.ops.filter((o) => o.op === 'fill' || o.op === 'stroke').length);
  });
});

// =============================================================================
// 4. Static Source-Guard & Zero-Allocation Compliance (Commit 207Y)
// =============================================================================

describe('[Commit 207Y] Static source-guard, zero-allocation & hardening compliance', () => {
  it('4. enforces zero forbidden tokens, zero hot-path allocations, and Commit 207Y structural invariants in tiles.ts & this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-47-48-render-hardening.test.ts'),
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
    expect(tilesSrc).not.toMatch(tsSuppressRe);

    // Zero hot-path allocations in tiles.ts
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
    expect(nodalCode).not.toMatch(/(?<![\w)])\[\]/);
    const chamberCode = tilesSrc
      .slice(chamberStart, pushBucketsStart)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(chamberCode).not.toContain('{}');
    expect(chamberCode).not.toContain('[]');

    // Structural checks for Commit 207Y fixes
    const sealLookupStart = tilesSrc.indexOf('function lookupSealCadenceNeighborState(');
    const sealLookupEnd = tilesSrc.indexOf('function isSealCadenceInferredCorridor(', sealLookupStart);
    expect(sealLookupStart).toBeGreaterThan(-1);
    expect(sealLookupEnd).toBeGreaterThan(sealLookupStart);
    const sealLookupBody = tilesSrc.slice(sealLookupStart, sealLookupEnd);
    expect(sealLookupBody).not.toContain('(fx === nx && fy === ny)');
    expect(sealLookupBody).not.toContain(bareAlpha);

    const dispelledStart = tilesSrc.indexOf('function isTileDispelledByLitBrazier(');
    const dispelledEnd = tilesSrc.indexOf('\nfunction ', dispelledStart + 1);
    expect(dispelledStart).toBeGreaterThan(-1);
    expect(dispelledEnd).toBeGreaterThan(dispelledStart);
    const dispelledBody = tilesSrc.slice(dispelledStart, dispelledEnd);
    expect(dispelledBody).toContain('lightRadius');
    expect(dispelledBody).not.toContain(bareAlpha);

    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\nexport ', releaseStart + 1);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBlock = tilesSrc.slice(releaseStart, releaseEnd);
    expect(releaseBlock).toContain('SCRATCH_STELE_MIST_SEEN_BRAZIER_COORDS.length = 0;');
    expect(releaseBlock).toContain('SCRATCH_STELE_MIST_VALID_BRAZIER_COORDS.length = 0;');
  });
});
