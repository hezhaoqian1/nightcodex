import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawStaticDungeonPass,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedOp {
  readonly op: 'save' | 'restore' | 'clip' | 'fill' | 'stroke' | 'fillRect' | 'clearRect' | 'drawImage';
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly points?: readonly RecordedPoint[];
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  alpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  let saveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let currentAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let pendingPoints: { x: number; y: number }[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  const stack: CtxSnapshot[] = [];

  const toStyleLabel = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value !== null && typeof value === 'object' && '__kind' in value) {
      return String((value as { __kind: unknown }).__kind);
    }
    return String(value);
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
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
    save(): void {
      saveDepth += 1;
      ops.push({ op: 'save' });
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha: currentAlpha,
        globalCompositeOperation,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      saveDepth -= 1;
      ops.push({ op: 'restore' });
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        currentAlpha = snap.alpha;
        globalCompositeOperation = snap.globalCompositeOperation;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    beginPath(): void {
      pendingPoints = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      pendingPoints.push({ x: tx + cpx * sx, y: ty + cpy * sy });
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    bezierCurveTo(): void {},
    arc(): void {},
    rect(): void {},
    clip(): void {
      ops.push({ op: 'clip' });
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
    fill(): void {
      ops.push({
        op: 'fill',
        style: toStyleLabel(fillStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
        points: pendingPoints.map((pt) => ({ x: pt.x, y: pt.y })),
      });
    },
    stroke(): void {
      ops.push({
        op: 'stroke',
        style: toStyleLabel(strokeStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
        points: pendingPoints.map((pt) => ({ x: pt.x, y: pt.y })),
      });
    },
    fillRect(): void {
      ops.push({
        op: 'fillRect',
        style: toStyleLabel(fillStyle),
        alpha: currentAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    clearRect(): void {
      ops.push({ op: 'clearRect' });
    },
    drawImage(): void {
      ops.push({ op: 'drawImage', alpha: currentAlpha, compositeOp: globalCompositeOperation });
    },
    createRadialGradient(): CanvasGradient {
      const grad = {
        __kind: 'radialGradient',
        addColorStop(): void {},
      };
      return grad as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      const grad = {
        __kind: 'linearGradient',
        addColorStop(): void {},
      };
      return grad as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: (): number => currentAlpha,
    set: (v: number): void => {
      currentAlpha = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
  };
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

interface EmittedRune {
  readonly coord: string;
  readonly gx: number;
  readonly gy: number;
  readonly alpha: number;
}

function extractSealCourtRunes(
  ops: readonly RecordedOp[],
  originX: number,
  originY: number,
  tileSize: number,
): EmittedRune[] {
  const result: EmittedRune[] = [];
  for (const op of ops) {
    if (op.op !== 'stroke' || op.style !== SEAL_COURT_VERDIGRIS_PATINA) {
      continue;
    }
    const pts = op.points ?? [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const gx = Math.floor((cx - originX) / tileSize);
    const gy = Math.floor((cy - originY) / tileSize);
    result.push({
      coord: `${gx},${gy}`,
      gx,
      gy,
      alpha: op.alpha ?? -1,
    });
  }
  return result;
}

function computeViewportLayout(
  gridWidth: number,
  gridHeight: number,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const tileSize = Math.max(
    18,
    Math.min(
      48,
      Math.floor((VIEWPORT.width - 72) / Math.max(1, gridWidth)),
      Math.floor((VIEWPORT.height - 84) / Math.max(1, gridHeight)),
    ),
  );
  const mapW = gridWidth * tileSize;
  const mapH = gridHeight * tileSize;
  const originX = Math.floor((VIEWPORT.width - mapW) * 0.5);
  const originY = Math.floor((VIEWPORT.height - mapH) * 0.5);
  return { tileSize, originX, originY };
}

function build3FOpenHallView(
  width: number,
  height: number,
  patrolLanterns: readonly PatrolLanternRenderItem[],
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      cells.push(makeCell(x, y, { walkable: !border, fog: 'visible' }));
    }
  }
  return {
    floor: 3,
    width,
    height,
    playerX: Number.NaN,
    playerY: Number.NaN,
    cells,
    patrolLanterns,
  };
}

describe('[R127-3 & R127-4] 3F gliding patrol lantern order-independence and public cellLookup guard', () => {
  afterEach(() => {
    disposeTileCaches();
  });

  it('1. [R127-3] gliding patrol lanterns rounding to same integer tile keep BOTH continuous light disks order-independently and merge exact continuous duplicates to max effectiveR', () => {
    const theme3 = FLOOR_THEMES[3];
    const ts = 48;
    const t = 1.15;

    // 1a. Exact R127-3 repro: L1 = (4.6, 5, r=3) and L2 = (5.4, 5, r=3), both rounding to (5, 5).
    //     Plinth anchors (2, 6) [d2_L1=4.66 <= 4.6656, d2_L2=8.66] and (3, 7) [d2_L1=3.46, d2_L2=5.86]
    //     sit strictly inside L1's Pass 3 warm light disk and outside L2's disk; distant dark-hall
    //     plinths (16, 2), (14, 4), (16, 4), (18, 4) saturate the remaining 4 slots after the 4 flanks.
    const l1: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 3 };
    const l2: PatrolLanternRenderItem = { x: 5.4, y: 5, lightRadius: 3 };
    const cells55: readonly DungeonRenderCell[] = [
      makeCell(5, 5), // shared rounded lantern center
      makeCell(4, 5), // W flank
      makeCell(6, 5), // E flank
      makeCell(5, 4), // N flank
      makeCell(5, 6), // S flank
      makeCell(2, 6), // plinth anchor inside L1 light disk only (must be excluded)
      makeCell(3, 7), // plinth anchor inside L1 light disk only (must be excluded)
      makeCell(16, 2), // distant dark-hall plinth 1
      makeCell(14, 4), // distant dark-hall plinth 2
      makeCell(16, 4), // distant dark-hall plinth 3
      makeCell(18, 4), // distant dark-hall plinth 4
    ];

    const rec12 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      rec12.ctx,
      cells55,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l1, l2],
    );
    const rec21 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      rec21.ctx,
      cells55,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l2, l1],
    );
    expect(rec12.getSaveDepth()).toBe(0);
    expect(rec21.getSaveDepth()).toBe(0);

    const runes12 = extractSealCourtRunes(rec12.ops, 0, 0, ts);
    const runes21 = extractSealCourtRunes(rec21.ops, 0, 0, ts);
    expect(runes12).toEqual(runes21);
    const coords12 = runes12.map((r) => r.coord);
    const coords21 = runes21.map((r) => r.coord);
    expect(coords12, '[L1, L2] must exclude L1-lit plinth (2,6)').not.toContain('2,6');
    expect(coords21, '[L2, L1] must exclude L1-lit plinth (2,6)').not.toContain('2,6');
    expect(coords12, '[L1, L2] must exclude L1-lit plinth (3,7)').not.toContain('3,7');
    expect(coords21, '[L2, L1] must exclude L1-lit plinth (3,7)').not.toContain('3,7');
    expect(coords12).toEqual(['4,5', '6,5', '5,4', '5,6', '16,2', '14,4', '16,4', '18,4']);

    // 1b. Symmetric mirror pair: BOTH left (L1-only) and right (L2-only) plinths exist so
    //     either order drops one disk before the fix!
    //     - Center (6, 5), r=3 (effectiveR=2.16, r^2=4.6656):
    //       L1m = (5.6, 5) lights (3, 5) [d2=4.41] only; L2m = (6.4, 5) lights (9, 5) [d2=4.41] only.
    //     - Center (5, 5), r=3.5 (effectiveR=2.52, r^2=6.3504):
    //       L1r = (4.6, 5) lights (4, 2) [d2=6.26] only; L2r = (5.4, 5) lights (6, 2) [d2=6.26] only.
    const l1Mirror: PatrolLanternRenderItem = { x: 5.6, y: 5, lightRadius: 3 };
    const l2Mirror: PatrolLanternRenderItem = { x: 6.4, y: 5, lightRadius: 3 };
    const cellsMirror: readonly DungeonRenderCell[] = [
      makeCell(6, 5),
      makeCell(5, 5),
      makeCell(7, 5),
      makeCell(6, 4),
      makeCell(6, 6),
      makeCell(3, 5), // inside L1m only
      makeCell(9, 5), // inside L2m only
      makeCell(16, 2),
      makeCell(14, 4),
      makeCell(16, 4),
      makeCell(18, 4),
    ];

    const recM12 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recM12.ctx,
      cellsMirror,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l1Mirror, l2Mirror],
    );
    const recM21 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recM21.ctx,
      cellsMirror,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l2Mirror, l1Mirror],
    );
    const runesM12 = extractSealCourtRunes(recM12.ops, 0, 0, ts);
    const runesM21 = extractSealCourtRunes(recM21.ops, 0, 0, ts);
    expect(runesM12).toEqual(runesM21);
    expect(runesM12.map((r) => r.coord)).not.toContain('3,5');
    expect(runesM12.map((r) => r.coord)).not.toContain('9,5');
    expect(runesM21.map((r) => r.coord)).not.toContain('3,5');
    expect(runesM21.map((r) => r.coord)).not.toContain('9,5');
    expect(runesM12.map((r) => r.coord)).toEqual([
      '5,5',
      '7,5',
      '6,4',
      '6,6',
      '16,2',
      '14,4',
      '16,4',
      '18,4',
    ]);

    const l1Rad35: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 3.5 };
    const l2Rad35: PatrolLanternRenderItem = { x: 5.4, y: 5, lightRadius: 3.5 };
    const cellsRad35: readonly DungeonRenderCell[] = [
      makeCell(5, 5),
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
      makeCell(4, 2), // inside L1r only (d2=6.26 <= 6.3504)
      makeCell(6, 2), // inside L2r only (d2=6.26 <= 6.3504)
      makeCell(16, 2),
      makeCell(14, 4),
      makeCell(16, 4),
      makeCell(18, 4),
    ];
    const recR12 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recR12.ctx,
      cellsRad35,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l1Rad35, l2Rad35],
    );
    const recR21 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recR21.ctx,
      cellsRad35,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l2Rad35, l1Rad35],
    );
    const runesR12 = extractSealCourtRunes(recR12.ops, 0, 0, ts);
    const runesR21 = extractSealCourtRunes(recR21.ops, 0, 0, ts);
    expect(runesR12).toEqual(runesR21);
    expect(runesR12.map((r) => r.coord)).not.toContain('4,2');
    expect(runesR12.map((r) => r.coord)).not.toContain('6,2');

    // 1b-asym. Asymmetric-radius same-tile gliding pair rounding to (5, 5):
    //     L1 = (4.6, 5, r=3 -> effectiveR=2.16, r^2=4.6656) lights (2, 6) [d2_L1=4.66, d2_L2=8.66] only;
    //     L2 = (5.4, 5, r=3.5 -> effectiveR=2.52, r^2=6.3504) lights (6, 2) [d2_L1=7.06, d2_L2=6.26] only.
    //     Before the fix, L2's larger radius overwrote/dropped L1 in BOTH orders, leaking (2, 6)!
    const l1Asym: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 3 };
    const l2Asym: PatrolLanternRenderItem = { x: 5.4, y: 5, lightRadius: 3.5 };
    const cellsAsym: readonly DungeonRenderCell[] = [
      makeCell(5, 5),
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
      makeCell(2, 6), // inside smaller-radius L1 only
      makeCell(6, 2), // inside larger-radius L2 only
      makeCell(16, 2),
      makeCell(14, 4),
      makeCell(16, 4),
      makeCell(18, 4),
    ];
    const recAsym12 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recAsym12.ctx,
      cellsAsym,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l1Asym, l2Asym],
    );
    const recAsym21 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recAsym21.ctx,
      cellsAsym,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l2Asym, l1Asym],
    );
    expect(recAsym12.getSaveDepth()).toBe(0);
    expect(recAsym21.getSaveDepth()).toBe(0);
    const runesAsym12 = extractSealCourtRunes(recAsym12.ops, 0, 0, ts);
    const runesAsym21 = extractSealCourtRunes(recAsym21.ops, 0, 0, ts);
    expect(runesAsym12).toEqual(runesAsym21);
    expect(runesAsym12.map((r) => r.coord), 'asymmetric [L1, L2] must exclude L1-lit (2,6)').not.toContain('2,6');
    expect(runesAsym21.map((r) => r.coord), 'asymmetric [L2, L1] must exclude L1-lit (2,6)').not.toContain('2,6');
    expect(runesAsym12.map((r) => r.coord), 'asymmetric [L1, L2] must exclude L2-lit (6,2)').not.toContain('6,2');
    expect(runesAsym21.map((r) => r.coord), 'asymmetric [L2, L1] must exclude L2-lit (6,2)').not.toContain('6,2');
    expect(runesAsym12.map((r) => r.coord)).toEqual([
      '4,5',
      '6,5',
      '5,4',
      '5,6',
      '16,2',
      '14,4',
      '16,4',
      '18,4',
    ]);

    // 1c. End-to-end drawDungeonViewport 3F parity for [L1m, L2m] vs [L2m, L1m]:
    const vpWidth = 20;
    const vpHeight = 11;
    const layout = computeViewportLayout(vpWidth, vpHeight);
    const vpRec12 = createRecordingCtx();
    drawDungeonViewport(
      vpRec12.ctx,
      build3FOpenHallView(vpWidth, vpHeight, [l1Mirror, l2Mirror]),
      VIEWPORT.width,
      VIEWPORT.height,
      t,
      { skipPlayerToken: true },
    );
    const vpRec21 = createRecordingCtx();
    drawDungeonViewport(
      vpRec21.ctx,
      build3FOpenHallView(vpWidth, vpHeight, [l2Mirror, l1Mirror]),
      VIEWPORT.width,
      VIEWPORT.height,
      t,
      { skipPlayerToken: true },
    );
    expect(vpRec12.getSaveDepth()).toBe(0);
    expect(vpRec21.getSaveDepth()).toBe(0);
    const vpRunes12 = extractSealCourtRunes(vpRec12.ops, layout.originX, layout.originY, layout.tileSize);
    const vpRunes21 = extractSealCourtRunes(vpRec21.ops, layout.originX, layout.originY, layout.tileSize);
    expect(vpRunes12).toEqual(vpRunes21);
    expect(vpRunes12.map((r) => r.coord)).not.toContain('3,5');
    expect(vpRunes12.map((r) => r.coord)).not.toContain('9,5');

    // 1d. Exact continuous duplicates [{ x: 4.6, y: 5, lightRadius: 2 }, { x: 4.6, y: 5, lightRadius: 5 }]
    //     merge to max effectiveR = 5 * 0.72 = 3.6 (r^2=12.96) in BOTH orders, excluding (2, 6) [d2=4.66]
    //     (whereas lightRadius=2 alone has r^2=2.0736 and would NOT exclude (2, 6)).
    const dupSmall: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 2 };
    const dupLarge: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 5 };
    const recDupSL = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recDupSL.ctx,
      cells55,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [dupSmall, dupLarge],
    );
    const recDupLS = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recDupLS.ctx,
      cells55,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [dupLarge, dupSmall],
    );
    const runesDupSL = extractSealCourtRunes(recDupSL.ops, 0, 0, ts);
    const runesDupLS = extractSealCourtRunes(recDupLS.ops, 0, 0, ts);
    expect(runesDupSL).toEqual(runesDupLS);
    expect(runesDupSL.map((r) => r.coord)).not.toContain('2,6');
    expect(runesDupSL.map((r) => r.coord)).toEqual([
      '4,5',
      '6,5',
      '5,4',
      '5,6',
      '16,2',
      '14,4',
      '16,4',
      '18,4',
    ]);
  });

  it('2. [R127-3] same-tile gliding patrol lanterns do NOT distort Pass 1a maxPerLantern=2 balance, suppress center stacking, and preserve single-pass marker laziness', () => {
    const theme3 = FLOOR_THEMES[3];
    const ts = 48;
    const t = 1.15;

    // 2a. Two gliding lanterns L1=(4.6, 5) & L2=(5.4, 5) sharing integer tile (5, 5),
    //     alongside a second distinct lantern L3=(10, 5), plus 2 landmarks & 2 far dark plinths
    //     so cap=8 is reached before Pass 4c backfill.
    //     Pass 1a MUST give 2 flanks to (5, 5) and 2 flanks to (10, 5) — NEVER 4 flanks to (5, 5)!
    const l1: PatrolLanternRenderItem = { x: 4.6, y: 5, lightRadius: 3 };
    const l2: PatrolLanternRenderItem = { x: 5.4, y: 5, lightRadius: 3 };
    const l3: PatrolLanternRenderItem = { x: 10, y: 5, lightRadius: 3 };

    const balancedCells: readonly DungeonRenderCell[] = [
      makeCell(5, 5, { marker: 'altar' }), // occupied by L1 & L2 -> center must NEVER stack!
      makeCell(10, 5),
      makeCell(4, 5), // (5,5) W
      makeCell(6, 5), // (5,5) E
      makeCell(5, 4), // (5,5) N
      makeCell(5, 6), // (5,5) S
      makeCell(9, 5), // (10,5) W
      makeCell(11, 5), // (10,5) E
      makeCell(10, 4), // (10,5) N
      makeCell(10, 6), // (10,5) S
      makeCell(1, 1, { marker: 'altar' }), // landmark 1 (slot 5)
      makeCell(1, 3, { marker: 'vault' }), // landmark 2 (slot 6)
      makeCell(16, 2), // dark plinth 1 (slot 7)
      makeCell(14, 4), // dark plinth 2 (slot 8)
    ];

    const permutations: readonly (readonly PatrolLanternRenderItem[])[] = [
      [l1, l2, l3],
      [l2, l1, l3],
      [l1, l3, l2],
      [l2, l3, l1],
    ];
    let baselineRunes: EmittedRune[] | null = null;
    for (const order of permutations) {
      const rec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        rec.ctx,
        balancedCells,
        0,
        0,
        ts,
        theme3,
        t,
        5, // player also standing on (5, 5) -> must remain suppressed by patrol lantern occupation!
        5,
        1280,
        720,
        order,
      );
      expect(rec.getSaveDepth()).toBe(0);
      const runes = extractSealCourtRunes(rec.ops, 0, 0, ts);
      if (baselineRunes === null) {
        baselineRunes = runes;
      } else {
        expect(runes).toEqual(baselineRunes);
      }
      const coords = runes.map((r) => r.coord);
      // Pass 1a balanced 2+2 flanks: (4,5),(6,5) from (5,5) and (9,5),(11,5) from (10,5)
      expect(coords.slice(0, 4)).toEqual(['4,5', '6,5', '9,5', '11,5']);
      // Center (5,5) must NEVER emit even though it has an 'altar' marker and the player stands on it
      expect(coords).not.toContain('5,5');
      expect(coords).not.toContain('10,5');
      expect(coords).toEqual(['4,5', '6,5', '9,5', '11,5', '1,1', '1,3', '16,2', '14,4']);
    }

    // 2b. Pass 4c backfill + single-pass precollect marker laziness when [L1, L2] share (5, 5)
    //     alongside L3=(10, 5) with NO landmarks/dark plinths (all 8 flanks emitted, zero dupes).
    let probeXReads = 0;
    let probeMarkerReads = 0;
    const nonFlankProbe: DungeonRenderCell = {
      get x(): number {
        probeXReads += 1;
        return 7;
      },
      y: 7,
      walkable: true,
      fog: 'visible',
      get marker(): RoomMarker {
        probeMarkerReads += 1;
        return 'none';
      },
      hasLantern: false,
    };
    const backfillCells: readonly DungeonRenderCell[] = [
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
      makeCell(9, 5),
      makeCell(11, 5),
      makeCell(10, 4),
      nonFlankProbe, // odd-parity non-flank cell before last flank (10, 6)
      makeCell(10, 6),
      makeCell(5, 5), // trailing lantern centers so backward Step-0 scan skips nonFlankProbe
      makeCell(10, 5),
    ];

    const recBf12 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recBf12.ctx,
      backfillCells,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l1, l2, l3],
    );
    expect(recBf12.getSaveDepth()).toBe(0);
    // Standalone single-snapshot dedup ([WORLD-AUD-34.4]) snapshots nonFlankProbe.x strictly ONCE across all passes
    expect(probeXReads).toBe(1);
    // 0 from patrol precollect; Pass 2 (1) + Pass 4a (1) + Pass 4b (1) = 3 marker reads
    expect(probeMarkerReads).toBe(3);

    const recBf21 = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recBf21.ctx,
      backfillCells,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      [l2, l1, l3],
    );
    const runesBf12 = extractSealCourtRunes(recBf12.ops, 0, 0, ts);
    const runesBf21 = extractSealCourtRunes(recBf21.ops, 0, 0, ts);
    expect(runesBf12).toEqual(runesBf21);
    expect(runesBf12.map((r) => r.coord)).toEqual([
      '4,5',
      '6,5',
      '9,5',
      '11,5',
      '5,4',
      '5,6',
      '10,4',
      '10,6',
    ]);
  });

  it('3. [R127-4] public cellLookup wrappers guard malformed & incompatible-receiver Map shapes without throwing and fall back cleanly to allCells / visibleWalkableCells', () => {
    const theme3 = FLOOR_THEMES[3];
    const theme4 = FLOOR_THEMES[4];
    const ts = 48;
    const t = 1.15;
    const lanterns: readonly PatrolLanternRenderItem[] = [{ x: 5, y: 5, lightRadius: 3 }];

    // Lantern center (5, 5) sits ONLY in allCells (NOT in flankOnlyVisible), so resolving flanks
    // proves clean fallback to allCells when cellLookup is malformed!
    const flankOnlyVisible: readonly DungeonRenderCell[] = [
      makeCell(4, 5),
      makeCell(6, 5),
      makeCell(5, 4),
      makeCell(5, 6),
    ];
    const allCellsWithCenter: readonly DungeonRenderCell[] = [
      ...flankOnlyVisible,
      makeCell(5, 5),
    ];

    // Baseline clean fallback to allCells (cellLookup = null)
    const refAllCellsRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refAllCellsRec.ctx,
      flankOnlyVisible,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      lanterns,
      null,
      0,
      0,
      null,
      allCellsWithCenter,
    );
    const refAllCellsRunes = extractSealCourtRunes(refAllCellsRec.ops, 0, 0, ts);
    expect(refAllCellsRunes.map((r) => r.coord)).toEqual(['4,5', '6,5', '5,4', '5,6']);

    // Baseline clean fallback to visibleWalkableCells (cellLookup = null, allCells = null)
    const refVisibleRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refVisibleRec.ctx,
      allCellsWithCenter,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      lanterns,
      null,
      0,
      0,
      null,
      null,
    );
    const refVisibleRunes = extractSealCourtRunes(refVisibleRec.ops, 0, 0, ts);
    expect(refVisibleRunes.map((r) => r.coord)).toEqual(['4,5', '6,5', '5,4', '5,6']);

    const throwingGetLookup = {};
    Object.defineProperty(throwingGetLookup, 'get', {
      get(): unknown {
        throw new Error('hostile get getter');
      },
      enumerable: true,
    });

    const throwingPackedLookup = {};
    Object.defineProperty(throwingPackedLookup, 'packed', {
      get(): unknown {
        throw new Error('hostile packed getter');
      },
      enumerable: true,
    });

    const hostileProxyLookup = new Proxy(
      {},
      {
        get(): never {
          throw new Error('hostile proxy get');
        },
        has(): never {
          throw new Error('hostile proxy has');
        },
      },
    );

    const malformedLookups: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: 'Object.create(null)', value: Object.create(null) },
      { label: 'Object.create(Map.prototype)', value: Object.create(Map.prototype) },
      { label: 'Object.create(new Map())', value: Object.create(new Map()) },
      { label: '{ get: Map.prototype.get }', value: { get: Map.prototype.get } },
      { label: 'unbound Proxy(new Map())', value: new Proxy(new Map(), {}) },
      { label: '{ packed: null }', value: { packed: null } },
      { label: '{ packed: {} }', value: { packed: {} } },
      { label: '{ packed: { get: 123 } }', value: { packed: { get: 123 } } },
      { label: '{ packed: new Map() } (spoofed internal packed without .get)', value: { packed: new Map() } },
      { label: '{ get: 123 }', value: { get: 123 } },
      { label: 'primitive 123', value: 123 },
      { label: "primitive 'bad'", value: 'bad' },
      { label: 'primitive true', value: true },
      { label: 'throwing get getter', value: throwingGetLookup },
      { label: 'throwing packed getter', value: throwingPackedLookup },
      { label: 'throwing Proxy', value: hostileProxyLookup },
    ];

    for (const { label, value } of malformedLookups) {
      // 3a. Fallback to allCells
      const recAll = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            recAll.ctx,
            flankOnlyVisible,
            0,
            0,
            ts,
            theme3,
            t,
            undefined,
            undefined,
            1280,
            720,
            lanterns,
            null,
            0,
            0,
            value as ReadonlyMap<string, DungeonRenderCell>,
            allCellsWithCenter,
          ),
        `allCells fallback must not throw for malformed cellLookup: ${label}`,
      ).not.toThrow();
      expect(recAll.getSaveDepth(), `${label} (allCells): saveDepth === 0`).toBe(0);
      expect(
        extractSealCourtRunes(recAll.ops, 0, 0, ts),
        `${label}: must fall back cleanly to allCells`,
      ).toEqual(refAllCellsRunes);

      // 3b. Fallback to visibleWalkableCells when allCells is null
      const recVis = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            recVis.ctx,
            allCellsWithCenter,
            0,
            0,
            ts,
            theme3,
            t,
            undefined,
            undefined,
            1280,
            720,
            lanterns,
            null,
            0,
            0,
            value as ReadonlyMap<string, DungeonRenderCell>,
            null,
          ),
        `visibleWalkableCells fallback must not throw for malformed cellLookup: ${label}`,
      ).not.toThrow();
      expect(recVis.getSaveDepth(), `${label} (visibleWalkableCells): saveDepth === 0`).toBe(0);
      expect(
        extractSealCourtRunes(recVis.ops, 0, 0, ts),
        `${label}: must fall back cleanly to visibleWalkableCells`,
      ).toEqual(refVisibleRunes);
    }

    // 3c. Valid public Map / Map subclass / bound Proxy(Map) / duck-typed { get } (including
    //     those carrying hostile `packed` properties) must NEVER throw or touch `.packed`,
    //     resolving (5, 5) directly via `.get()`!
    const validCenterCell = makeCell(5, 5);
    let packedAccessCount = 0;
    const mapWithThrowingPacked = new Map<string, DungeonRenderCell>([['5,5', validCenterCell]]);
    Object.defineProperty(mapWithThrowingPacked, 'packed', {
      get(): unknown {
        packedAccessCount += 1;
        throw new Error('hostile packed getter on valid Map');
      },
      enumerable: true,
    });
    class CustomCellMap extends Map<string, DungeonRenderCell> {}
    const customMapSubclass = new CustomCellMap([['5,5', validCenterCell]]);
    const boundTargetMap = new Map<string, DungeonRenderCell>([['5,5', validCenterCell]]);
    const boundProxyMap = new Proxy(boundTargetMap, {
      get(target, prop): unknown {
        const val: unknown = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    const validGetWithNullPacked = {
      packed: null,
      get(key: string): DungeonRenderCell | undefined {
        return key === '5,5' ? validCenterCell : undefined;
      },
    };
    const validGetWithEmptyPacked = {
      packed: {},
      get(key: string): DungeonRenderCell | undefined {
        return key === '5,5' ? validCenterCell : undefined;
      },
    };

    for (const [label, validLookup] of [
      ['Map with throwing packed getter', mapWithThrowingPacked],
      ['Map subclass', customMapSubclass],
      ['bound Proxy(Map)', boundProxyMap],
      ['{ packed: null, get() }', validGetWithNullPacked],
      ['{ packed: {}, get() }', validGetWithEmptyPacked],
    ] as const) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            rec.ctx,
            flankOnlyVisible,
            0,
            0,
            ts,
            theme3,
            t,
            undefined,
            undefined,
            1280,
            720,
            lanterns,
            null,
            0,
            0,
            validLookup as unknown as ReadonlyMap<string, DungeonRenderCell>,
            null, // allCells = null so ONLY cellLookup.get can resolve (5, 5)
          ),
        `${label} must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
      expect(extractSealCourtRunes(rec.ops, 0, 0, ts)).toEqual(refAllCellsRunes);
    }
    expect(packedAccessCount, 'branded isPackedCellLookup must NEVER read .packed on a public Map').toBe(0);

    // 3d. Hostile throwing `.get()` method and TOCTOU `.get` getters must NEVER throw,
    //     keep saveDepth === 0, and enforce strict FoW isolation (0 runes when `.get()` throws!).
    const hostileGetMethodLookup = {
      get(): never {
        throw new Error('hostile get method');
      },
    };
    const recHostileGet = createRecordingCtx();
    expect(
      () =>
        drawSealCourtAmbientOverlay(
          recHostileGet.ctx,
          flankOnlyVisible,
          0,
          0,
          ts,
          theme3,
          t,
          undefined,
          undefined,
          1280,
          720,
          lanterns,
          null,
          0,
          0,
          hostileGetMethodLookup as unknown as ReadonlyMap<string, DungeonRenderCell>,
          allCellsWithCenter,
        ),
      'hostile throwing get() method must not throw',
    ).not.toThrow();
    expect(recHostileGet.getSaveDepth(), 'hostile get() method: saveDepth === 0').toBe(0);
    expect(
      extractSealCourtRunes(recHostileGet.ops, 0, 0, ts),
      'hostile get() method must isolate FoW (0 runes)',
    ).toHaveLength(0);

    let toctouReads2 = 0;
    const toctouLookupRead2 = {};
    Object.defineProperty(toctouLookupRead2, 'get', {
      get(): unknown {
        toctouReads2 += 1;
        if (toctouReads2 === 1) {
          return () => validCenterCell;
        }
        throw new Error('TOCTOU get getter exploded on read 2');
      },
      enumerable: true,
    });
    let toctouReads3 = 0;
    const toctouLookupRead3 = {};
    Object.defineProperty(toctouLookupRead3, 'get', {
      get(): unknown {
        toctouReads3 += 1;
        if (toctouReads3 <= 2) {
          return () => validCenterCell;
        }
        throw new Error('TOCTOU get getter exploded on read 3 (inside getCellFromLookup)');
      },
      enumerable: true,
    });
    for (const [label, edgeLookup] of [
      ['TOCTOU throwing get getter (read 2)', toctouLookupRead2],
      ['TOCTOU throwing get getter (read 3)', toctouLookupRead3],
    ] as const) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawSealCourtAmbientOverlay(
            rec.ctx,
            flankOnlyVisible,
            0,
            0,
            ts,
            theme3,
            t,
            undefined,
            undefined,
            1280,
            720,
            lanterns,
            null,
            0,
            0,
            edgeLookup as ReadonlyMap<string, DungeonRenderCell>,
            allCellsWithCenter,
          ),
        `${label} must not throw`,
      ).not.toThrow();
      expect(rec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
    }

    // 3e. Valid Map cellLookup still enforces strict FoW (hidden center in Map suppresses lantern flanks)
    const hiddenMap = new Map<string, DungeonRenderCell>([
      ['5,5', makeCell(5, 5, { fog: 'hidden' })],
    ]);
    const recHidden = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recHidden.ctx,
      flankOnlyVisible,
      0,
      0,
      ts,
      theme3,
      t,
      undefined,
      undefined,
      1280,
      720,
      lanterns,
      null,
      0,
      0,
      hiddenMap,
      allCellsWithCenter,
    );
    expect(recHidden.getSaveDepth()).toBe(0);
    expect(extractSealCourtRunes(recHidden.ops, 0, 0, ts)).toHaveLength(0);

    // 3f. Other 3 public cellLookup wrappers (drawStaticDungeonPass, drawCorridorDepthPass,
    //     drawCorrodeTideOverlay) safely reject malformed lookups and accept duck-typed { get() }.
    const smallCells: readonly DungeonRenderCell[] = [
      makeCell(0, 0, { walkable: false }),
      makeCell(1, 0, { walkable: true }),
      makeCell(0, 1, { walkable: true }),
      makeCell(1, 1, { walkable: true }),
    ];
    const smallTide: CorrodeTideRenderState = {
      phase: 'surge',
      floodedMask: [false, true, true, true],
    };
    for (const [label, sampleLookup] of [
      ['Object.create(Map.prototype)', Object.create(Map.prototype)],
      ['throwing get getter', throwingGetLookup],
      ['{ packed: new Map() }', { packed: new Map() }],
      ['duck-typed { get() }', validGetWithNullPacked],
    ] as const) {
      const recStatic = createRecordingCtx();
      expect(
        () =>
          drawStaticDungeonPass(
            recStatic.ctx,
            smallCells,
            null,
            2,
            2,
            sampleLookup as unknown as ReadonlyMap<string, DungeonRenderCell>,
            0,
            0,
            ts,
            3,
          ),
        `drawStaticDungeonPass (${label}) must not throw`,
      ).not.toThrow();
      expect(recStatic.getSaveDepth()).toBe(0);

      const recDepth = createRecordingCtx();
      expect(
        () =>
          drawCorridorDepthPass(
            recDepth.ctx,
            smallCells,
            null,
            2,
            2,
            sampleLookup as unknown as ReadonlyMap<string, DungeonRenderCell>,
            0,
            0,
            ts,
            3,
          ),
        `drawCorridorDepthPass (${label}) must not throw`,
      ).not.toThrow();
      expect(recDepth.getSaveDepth()).toBe(0);

      const recTide = createRecordingCtx();
      expect(
        () =>
          drawCorrodeTideOverlay(
            recTide.ctx,
            smallTide,
            2,
            2,
            smallCells,
            0,
            0,
            ts,
            theme4,
            t,
            null,
            sampleLookup as unknown as ReadonlyMap<string, DungeonRenderCell>,
            smallCells,
          ),
        `drawCorrodeTideOverlay (${label}) must not throw`,
      ).not.toThrow();
      expect(recTide.getSaveDepth()).toBe(0);
    }
  });

  it('4. [Static Redlines & Zero-Alloc Hygiene] enforces zero redlines and zero heap allocations across 3F seal-court & lookup helpers', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8').replace(
      /\r\n/g,
      '\n',
    );
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-r127-patrol-dedup-and-lookup.test.ts'),
      'utf8',
    ).replace(/\r\n/g, '\n');

    const forbiddenShadowToken = 'shadow' + 'Blur';
    const forbiddenBareAlphaToken = '.' + 'global' + 'Alpha';
    const forbiddenGlobalAlphaRe = new RegExp('\\.' + 'global' + 'Alpha\\b');
    const forbiddenSuppressRe = new RegExp(
      '@ts-' + 'ignore|@ts-' + 'expect-error|eslint-' + 'disable',
    );
    const forbiddenNonNullRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');

    // Test file self-hygiene: zero shadow blur, zero bare global-alpha, zero suppressions
    expect(testSrc.includes(forbiddenShadowToken), 'test file: zero shadow blur').toBe(false);
    expect(testSrc.includes(forbiddenBareAlphaToken), 'test file: zero bare globalAlpha').toBe(
      false,
    );
    expect(testSrc, 'test file: zero ts/lint suppressions').not.toMatch(forbiddenSuppressRe);

    for (const fnSig of [
      'function isValidLookupMap(',
      'function isPackedCellLookup(',
      'function sanitizePublicCellLookup(',
      'function resolveSafeCellLookup(',
      'function resolveSafeIterableLookupMap(',
      'function getCellFromLookup(',
      'function collectSealCourtVisiblePatrolLanterns(',
      'function isDuplicatePatrolLanternTile(',
      'function isTileOccupiedByPatrolLantern(',
      'function isOutsidePatrolLanternLight(',
      'function precollectSealCourtPatrolNeighbors(',
      'function collectSealCourtPatrolNeighbors(',
      'export function drawSealCourtAmbientOverlay(',
      'function drawSealCourtAmbientOverlayInternal(',
    ] as const) {
      const start = tilesSrc.indexOf(fnSig);
      expect(start, `src/render/tiles.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const end = tilesSrc.indexOf('\n}\n', start + 1);
      expect(end, `failed to locate closing brace for ${fnSig}`).toBeGreaterThan(start);
      const body = tilesSrc.slice(start, end + 2);

      // Zero shadow blur even in comments
      expect(body, `${fnSig}: zero shadow blur (including comments)`).not.toContain(
        forbiddenShadowToken,
      );

      const codeOnly = body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');

      expect(codeOnly, `${fnSig}: zero bare globalAlpha`).not.toMatch(forbiddenGlobalAlphaRe);
      expect(codeOnly, `${fnSig}: zero withAlpha`).not.toContain('withAlpha');
      expect(codeOnly, `${fnSig}: zero rgba(`).not.toContain('rgba(');
      expect(codeOnly, `${fnSig}: zero ts/lint suppression directives`).not.toMatch(
        forbiddenSuppressRe,
      );
      expect(codeOnly, `${fnSig}: zero explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(codeOnly, `${fnSig}: zero postfix non-null assertions`).not.toMatch(
        forbiddenNonNullRe,
      );
      // Zero per-frame heap container allocations
      expect(codeOnly, `${fnSig}: zero per-frame Map/Set/Array allocations`).not.toMatch(
        /\bnew\s+(Map|Set|Array|Object)\b|\.(slice|map|filter|concat|sort)\s*\(/,
      );
    }
  });
});
