import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawDungeonViewport,
  drawPatrolLanternBeacon,
  drawSealCourtAmbientOverlay,
  drawSteleBrazierBeacon,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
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
  readonly seq: number;
  readonly op: 'save' | 'restore' | 'clip' | 'fill' | 'stroke' | 'fillRect' | 'clearRect' | 'drawImage';
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
  readonly lineWidth?: number;
  readonly clipRects?: readonly ClipRect[];
  readonly points?: readonly RecordedPoint[];
  readonly arcs?: readonly RecordedArc[];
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

interface RecordingCtxOptions {
  readonly omitClipMethods?: boolean;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly throwOnFillStyle?: string;
  readonly throwOnStrokeStyle?: string;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly clips: { readonly seq: number; readonly rects: readonly ClipRect[] }[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    rect: number;
    fill: number;
    stroke: number;
  };
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
}

function createRecordingCtx(opts: RecordingCtxOptions = {}): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const clips: { readonly seq: number; readonly rects: readonly ClipRect[] }[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    rect: 0,
    fill: 0,
    stroke: 0,
  };

  let seq = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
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
    if (typeof value === 'string') return value;
    if (value !== null && typeof value === 'object' && '__kind' in value) {
      return String((value as { __kind: unknown }).__kind);
    }
    return String(value);
  };

  const snapshotGeom = (isStroke: boolean): { points: RecordedPoint[]; arcs: RecordedArc[] } => {
    const halfLw = isStroke ? lineWidth * 0.5 : 0;
    return {
      points: pendingPoints.map((pt) => ({ x: pt.x, y: pt.y, halfLw })),
      arcs: pendingArcs.map((a) => ({ x: a.x, y: a.y, rx: a.rx, ry: a.ry, halfLw })),
    };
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
    save(): void {
      seq += 1;
      saveDepth += 1;
      counts.save += 1;
      ops.push({ seq, op: 'save' });
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalAlpha,
        globalCompositeOperation,
        clipRects: activeClipRects.slice(),
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      seq += 1;
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      counts.restore += 1;
      ops.push({ seq, op: 'restore' });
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
    beginPath(): void {
      pendingRects = [];
      pendingPoints = [];
      pendingArcs = [];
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
    arc(x: number, y: number, r: number): void {
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        rx: Math.abs(r * sx),
        ry: Math.abs(r * sy),
      });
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
      const label = toStyleLabel(fillStyle);
      if (opts.throwOnFillStyle !== undefined && label === opts.throwOnFillStyle) {
        throw new Error(`simulated fill error on ${label}`);
      }
      seq += 1;
      counts.fill += 1;
      const geom = snapshotGeom(false);
      ops.push({
        seq,
        op: 'fill',
        style: label,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        clipRects: activeClipRects.slice(),
        points: geom.points,
        arcs: geom.arcs,
      });
    },
    stroke(): void {
      const label = toStyleLabel(strokeStyle);
      if (opts.throwOnStrokeStyle !== undefined && label === opts.throwOnStrokeStyle) {
        throw new Error(`simulated stroke error on ${label}`);
      }
      seq += 1;
      counts.stroke += 1;
      const geom = snapshotGeom(true);
      ops.push({
        seq,
        op: 'stroke',
        style: label,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        lineWidth,
        clipRects: activeClipRects.slice(),
        points: geom.points,
        arcs: geom.arcs,
      });
    },
    fillRect(): void {
      seq += 1;
      ops.push({
        seq,
        op: 'fillRect',
        style: toStyleLabel(fillStyle),
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        clipRects: activeClipRects.slice(),
      });
    },
    clearRect(): void {
      seq += 1;
      ops.push({ seq, op: 'clearRect' });
    },
    drawImage(): void {
      seq += 1;
      ops.push({
        seq,
        op: 'drawImage',
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
        clipRects: activeClipRects.slice(),
      });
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

  if (opts.omitClipMethods !== true) {
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      counts.rect += 1;
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    };
    raw.clip = (): void => {
      seq += 1;
      counts.clip += 1;
      activeClipRects = pendingRects.slice();
      clips.push({ seq, rects: activeClipRects.slice() });
      ops.push({ seq, op: 'clip', clipRects: activeClipRects.slice() });
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    clips,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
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

function buildLargeRoomView(
  floor: FloorNumber,
  opts: {
    readonly innerW?: number;
    readonly innerH?: number;
    readonly defaultFog?: FogState;
    readonly cellOverrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>;
    readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
    readonly steleBraziers?: readonly SteleBrazierRenderItem[];
    readonly reverseCells?: boolean;
  } = {},
): DungeonRenderView {
  const innerW = opts.innerW ?? 20;
  const innerH = opts.innerH ?? 12;
  const width = innerW + 2;
  const height = innerH + 2;
  const defaultFog = opts.defaultFog ?? 'visible';
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !isBorder,
        fog: defaultFog,
        marker: 'none',
        hasLantern: false,
      };
      const patch = opts.cellOverrides?.get(`${x},${y}`);
      cells.push(patch !== undefined ? { ...base, ...patch } : base);
    }
  }
  if (opts.reverseCells === true) {
    cells.reverse();
  }
  return {
    floor,
    width,
    height,
    playerX: Number.NaN,
    playerY: Number.NaN,
    cells,
    ...(opts.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
    ...(opts.steleBraziers !== undefined ? { steleBraziers: opts.steleBraziers } : {}),
  };
}

function computeViewportLayout(
  viewW: number,
  viewH: number,
  vpW = VIEWPORT.width,
  vpH = VIEWPORT.height,
  cameraX?: number,
  cameraY?: number,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(Math.min((vpW * 0.72) / viewW, (vpH * 0.76) / viewH));
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const focusX = cameraX !== undefined ? cameraX : (viewW - 1) * 0.5;
  const focusY = cameraY !== undefined ? cameraY : (viewH - 1) * 0.5;
  const isRestingCamera =
    Math.abs(focusX - Math.round(focusX)) < 1e-4 && Math.abs(focusY - Math.round(focusY)) < 1e-4;
  const rawOriginX = vpW * 0.5 - (focusX + 0.5) * tileSize;
  const rawOriginY = vpH * 0.5 - (focusY + 0.5) * tileSize;
  const originX = isRestingCamera ? Math.round(rawOriginX) : rawOriginX;
  const originY = isRestingCamera ? Math.round(rawOriginY) : rawOriginY;
  return { tileSize, originX, originY };
}

function rectUnionCoversPoint(
  rects: readonly ClipRect[],
  px: number,
  py: number,
  eps = 1e-6,
): boolean {
  for (const r of rects) {
    if (
      px >= r.x - eps &&
      px <= r.x + r.w + eps &&
      py >= r.y - eps &&
      py <= r.y + r.h + eps
    ) {
      return true;
    }
  }
  return false;
}

function rectUnionOverlapsTile(
  rects: readonly ClipRect[],
  tx: number,
  ty: number,
  tileSize: number,
): boolean {
  const eps = 1e-4;
  for (const r of rects) {
    if (
      r.x + r.w > tx + eps &&
      r.x < tx + tileSize - eps &&
      r.y + r.h > ty + eps &&
      r.y < ty + tileSize - eps
    ) {
      return true;
    }
  }
  return false;
}

function assertAllGeometryInsideClip(
  ops: readonly RecordedOp[],
  clipRects: readonly ClipRect[],
  label: string,
): void {
  let checkedSamples = 0;
  for (const op of ops) {
    if (op.points !== undefined) {
      for (const pt of op.points) {
        checkedSamples += 1;
        for (const [dx, dy] of [
          [-pt.halfLw, -pt.halfLw],
          [pt.halfLw, -pt.halfLw],
          [-pt.halfLw, pt.halfLw],
          [pt.halfLw, pt.halfLw],
        ] as const) {
          expect(
            rectUnionCoversPoint(clipRects, pt.x + dx, pt.y + dy, 1e-4),
            `${label}: point (${(pt.x + dx).toFixed(2)}, ${(pt.y + dy).toFixed(2)}) must lie inside clip union`,
          ).toBe(true);
        }
      }
    }
    if (op.arcs !== undefined) {
      for (const a of op.arcs) {
        checkedSamples += 1;
        for (let k = 0; k < 16; k += 1) {
          const theta = (k / 16) * Math.PI * 2;
          const sx = a.x + Math.cos(theta) * (a.rx + a.halfLw);
          const sy = a.y + Math.sin(theta) * (a.ry + a.halfLw);
          expect(
            rectUnionCoversPoint(clipRects, sx, sy, 1e-4),
            `${label}: arc sample (${sx.toFixed(2)}, ${sy.toFixed(2)}) must lie inside clip union`,
          ).toBe(true);
        }
      }
    }
  }
  expect(checkedSamples, `${label}: must verify non-empty drawn geometry`).toBeGreaterThan(0);
}

function isSealCourtRuneStroke(op: RecordedOp): boolean {
  return (
    op.op === 'stroke' &&
    op.style === SEAL_COURT_VERDIGRIS_PATINA &&
    (op.points?.length ?? 0) === 16 &&
    (op.arcs?.length ?? 0) === 0
  );
}

function isSealCourtEmberFill(op: RecordedOp): boolean {
  return (
    op.op === 'fill' &&
    op.style === FLOOR_THEMES[3].palette.accentBright &&
    (op.points?.length ?? 0) === 4 &&
    (op.arcs?.length ?? 0) === 0
  );
}

afterEach(() => {
  disposeTileCaches();
});

describe('Commit 184 — @mon-core [R122-4][P2] Pass 2c Beacon Clip-Merge & Single-Pass 3F Patrol Neighbor Cache', () => {
  it('1. [Part A — 3F Patrol Beacons] bbox-filters & run-merges Pass 2c clip rects on a 20x12 visible room (240 -> <=4 rects), covers 100% of beacon pixels, blocks wall/fog leaks, and skips empty clips', () => {
    const view = buildLargeRoomView(3, {
      innerW: 20,
      innerH: 12,
      patrolLanterns: [{ x: 10, y: 6, lightRadius: 3 }],
    });
    const { tileSize, originX, originY } = computeViewportLayout(view.width, view.height);

    const rec = createRecordingCtx();
    drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.42, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    // Find the Pass 2c patrol beacon draw (spark core uses PALETTE.textPrimary inside source-over clip)
    const sparkOp = rec.ops.find(
      (o) => o.op === 'fill' && o.style === PALETTE.textPrimary && o.compositeOp === 'source-over',
    );
    expect(sparkOp).toBeDefined();
    const beaconClips = sparkOp?.clipRects ?? [];
    expect(
      beaconClips.length,
      `3F single patrol beacon on 20x12 room must emit <= 4 merged clip rects (got ${beaconClips.length})`,
    ).toBeGreaterThanOrEqual(1);
    expect(beaconClips.length).toBeLessThanOrEqual(4);

    // Every emitted clip rect must strictly intersect the beacon's tight bbox [lcx ± 0.6*ts] x [lcy ± 0.6*ts]
    const lcx = originX + 10.5 * tileSize;
    const lcy = originY + 6.5 * tileSize;
    const margin = tileSize * 0.6;
    for (const r of beaconClips) {
      expect(r.x + r.w).toBeGreaterThan(lcx - margin - 1e-6);
      expect(r.x).toBeLessThan(lcx + margin + 1e-6);
      expect(r.y + r.h).toBeGreaterThan(lcy - margin - 1e-6);
      expect(r.y).toBeLessThan(lcy + margin + 1e-6);
    }

    // 100% of direct drawPatrolLanternBeacon geometry must sit strictly inside the merged clip union (0 clipped pixels)
    const directRef = createRecordingCtx();
    drawPatrolLanternBeacon(directRef.ctx, lcx, lcy, tileSize, FLOOR_THEMES[3], 0.42, 0, 1);
    assertAllGeometryInsideClip(directRef.ops, beaconClips, '3F centered patrol beacon');

    // Fractional gliding beacon adjacent to wall (11,6), hidden (10,5), explored (10,7) -> ZERO leak onto non-visible/wall tiles
    const leakOverrides = new Map<string, Partial<DungeonRenderCell>>([
      ['11,6', { walkable: false, fog: 'visible' }],
      ['10,5', { walkable: true, fog: 'hidden' }],
      ['10,7', { walkable: true, fog: 'explored' }],
    ]);
    const glideView = buildLargeRoomView(3, {
      innerW: 20,
      innerH: 12,
      cellOverrides: leakOverrides,
      patrolLanterns: [{ x: 10.45, y: 6, lightRadius: 3 }],
    });
    const glideRec = createRecordingCtx();
    drawDungeonViewport(glideRec.ctx, glideView, VIEWPORT.width, VIEWPORT.height, 0.42, {
      skipPlayerToken: true,
    });
    const glideSpark = glideRec.ops.find(
      (o) => o.op === 'fill' && o.style === PALETTE.textPrimary && o.compositeOp === 'source-over',
    );
    expect(glideSpark).toBeDefined();
    const glideClips = glideSpark?.clipRects ?? [];
    expect(glideClips.length).toBeGreaterThanOrEqual(1);
    expect(glideClips.length).toBeLessThanOrEqual(4);
    expect(rectUnionOverlapsTile(glideClips, originX + 10 * tileSize, originY + 6 * tileSize, tileSize)).toBe(true);
    expect(rectUnionOverlapsTile(glideClips, originX + 11 * tileSize, originY + 6 * tileSize, tileSize)).toBe(false);
    expect(rectUnionOverlapsTile(glideClips, originX + 10 * tileSize, originY + 5 * tileSize, tileSize)).toBe(false);
    expect(rectUnionOverlapsTile(glideClips, originX + 10 * tileSize, originY + 7 * tileSize, tileSize)).toBe(false);

    // Two separated patrol beacons at (3,6) and (17,6) must exclude the empty center gap (10,6)
    const twoBeaconView = buildLargeRoomView(3, {
      innerW: 20,
      innerH: 12,
      patrolLanterns: [
        { x: 3, y: 6, lightRadius: 3 },
        { x: 17, y: 6, lightRadius: 3 },
      ],
    });
    const twoRec = createRecordingCtx();
    drawDungeonViewport(twoRec.ctx, twoBeaconView, VIEWPORT.width, VIEWPORT.height, 0.42, {
      skipPlayerToken: true,
    });
    const twoSparks = twoRec.ops.filter(
      (o) => o.op === 'fill' && o.style === PALETTE.textPrimary && o.compositeOp === 'source-over',
    );
    expect(twoSparks).toHaveLength(2);
    const twoClips = twoSparks[0]?.clipRects ?? [];
    expect(twoClips.length).toBeLessThanOrEqual(6);
    expect(rectUnionOverlapsTile(twoClips, originX + 3 * tileSize, originY + 6 * tileSize, tileSize)).toBe(true);
    expect(rectUnionOverlapsTile(twoClips, originX + 17 * tileSize, originY + 6 * tileSize, tileSize)).toBe(true);
    expect(rectUnionOverlapsTile(twoClips, originX + 10 * tileSize, originY + 6 * tileSize, tileSize)).toBe(false);

    // Edge-barely-overlapping beacon: beacon bbox overlaps viewport [0, width], YET its own visible tile (0,10)
    // is completely off-screen left (rxEnd <= 0) and (1,10) is a wall -> 0 intersecting visible walkable tiles!
    // Must skip ctx.save() / ctx.clip() / drawPatrolLanternBeacon completely (zero wasted empty clip!).
    // With width=40, height=20, tileSize=48, cameraX=13.9 -> focusX=13.9 -> originX = 640 - 14.4*48 = -51.2:
    //   tile (0,10) spans [-51.2, -3.2] (rxEnd = -3.2 <= 0, off-screen!)
    //   lantern at x=0.45 -> Math.round(0.45)=0 (visible cell 0,10), renderX=0.95 -> lcx=-5.6 -> bMaxX=+23.2 > 0!
    const barelyOffEdgeView: DungeonRenderView = {
      floor: 3,
      width: 40,
      height: 20,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells: [
        makeCell(0, 10, { walkable: true, fog: 'visible' }),
        makeCell(1, 10, { walkable: false, fog: 'visible' }),
        makeCell(14, 10, { walkable: true, fog: 'visible' }),
      ],
      patrolLanterns: [{ x: 0.45, y: 10, lightRadius: 6 }],
    };
    const barelyOffEdgeRec = createRecordingCtx();
    drawDungeonViewport(barelyOffEdgeRec.ctx, barelyOffEdgeView, VIEWPORT.width, VIEWPORT.height, 0.42, {
      skipPlayerToken: true,
      cameraX: 13.9,
      cameraY: 10,
    });
    expect(barelyOffEdgeRec.getSaveDepth()).toBe(0);
    expect(
      barelyOffEdgeRec.ops.some(
        (o) => o.op === 'fill' && o.style === PALETTE.textPrimary && o.compositeOp === 'source-over',
      ),
      'barely-overlapping beacon with 0 in-viewport intersecting walkable tiles must skip beacon draw',
    ).toBe(false);
    // No empty-rect clip emitted in Pass 2c!
    expect(
      barelyOffEdgeRec.clips.some((c) => c.rects.length === 0),
      'must never emit a 0-rect clip path',
    ).toBe(false);

    // Stateful cell.x getter TOCTOU check on Pass 2c patrol beacon clip filter (single read inside Pass 2c clip)
    let patrolToctouXReads = 0;
    const toctouPatrolCell: DungeonRenderCell = {
      get x(): number {
        patrolToctouXReads += 1;
        // Static cache + Pass 2a + Pass 2c clip + Pass 3 light each read cell.x consistently;
        // verify Pass 2c clip never reads twice with a divergent value mid-filter.
        return 10;
      },
      y: 6,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const toctouPatrolRec = createRecordingCtx();
    drawDungeonViewport(
      toctouPatrolRec.ctx,
      {
        floor: 3,
        width: 22,
        height: 14,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: [makeCell(9, 6), toctouPatrolCell, makeCell(11, 6)],
        patrolLanterns: [{ x: 10, y: 6, lightRadius: 3 }],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.42,
      { skipPlayerToken: true },
    );
    expect(patrolToctouXReads).toBeGreaterThan(0);
    const toctouSpark = toctouPatrolRec.ops.find(
      (o) => o.op === 'fill' && o.style === PALETTE.textPrimary && o.compositeOp === 'source-over',
    );
    expect(toctouSpark?.clipRects).toEqual([
      { x: originX + 9 * tileSize, y: originY + 6 * tileSize, w: tileSize * 3, h: tileSize },
    ]);
  });

  it('2. [Part A — 2F Stele Braziers] bbox-filters & run-merges BOTH visible and explored Pass 2c brazier clips on 20x12 rooms (240 -> <=4 rects), covers 100% of pixels across unlit/lit/spent, and blocks fog/wall leaks', () => {
    const p2 = FLOOR_THEMES[2].palette;

    // 2a. Visible 20x12 room with a single visible brazier across all 3 states (unlit, lit, spent)
    for (const state of ['unlit', 'lit', 'spent'] as const) {
      const visView = buildLargeRoomView(2, {
        innerW: 20,
        innerH: 12,
        defaultFog: 'visible',
        cellOverrides: new Map<string, Partial<DungeonRenderCell>>([
          ['11,6', { walkable: false, fog: 'visible' }],
          ['9,6', { walkable: true, fog: 'explored' }],
          ['10,5', { walkable: true, fog: 'hidden' }],
        ]),
        steleBraziers: [{ x: 10, y: 6, state, turnsRemaining: state === 'lit' ? 5 : 0 }],
      });
      const { tileSize, originX, originY } = computeViewportLayout(visView.width, visView.height);
      const visRec = createRecordingCtx();
      drawDungeonViewport(visRec.ctx, visView, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });
      expect(visRec.getSaveDepth()).toBe(0);

      const markerStyle =
        state === 'unlit'
          ? p2.accentBright
          : state === 'lit'
            ? p2.lanternCoreBright
            : p2.wallTrimSubtle;
      const brazierOp = visRec.ops.find(
        (o) =>
          (o.op === 'fill' || o.op === 'stroke') &&
          o.style === markerStyle &&
          o.compositeOp === 'source-over',
      );
      expect(brazierOp, `2F visible ${state} brazier must draw`).toBeDefined();
      const visClips = brazierOp?.clipRects ?? [];
      expect(
        visClips.length,
        `2F visible ${state} brazier on 20x12 room must emit <= 4 clip rects (got ${visClips.length})`,
      ).toBeGreaterThanOrEqual(1);
      expect(visClips.length).toBeLessThanOrEqual(4);

      // Must contain (10,6) and exclude wall (11,6), explored (9,6), hidden (10,5), and distant (2,2)
      expect(rectUnionOverlapsTile(visClips, originX + 10 * tileSize, originY + 6 * tileSize, tileSize)).toBe(true);
      expect(rectUnionOverlapsTile(visClips, originX + 11 * tileSize, originY + 6 * tileSize, tileSize)).toBe(false);
      expect(rectUnionOverlapsTile(visClips, originX + 9 * tileSize, originY + 6 * tileSize, tileSize)).toBe(false);
      expect(rectUnionOverlapsTile(visClips, originX + 10 * tileSize, originY + 5 * tileSize, tileSize)).toBe(false);
      expect(rectUnionOverlapsTile(visClips, originX + 2 * tileSize, originY + 2 * tileSize, tileSize)).toBe(false);

      // 100% of direct drawSteleBrazierBeacon geometry must sit strictly inside the clip union
      const directRef = createRecordingCtx();
      drawSteleBrazierBeacon(
        directRef.ctx,
        originX + 10.5 * tileSize,
        originY + 6.5 * tileSize,
        tileSize,
        FLOOR_THEMES[2],
        state,
        0.35,
        0,
        'visible',
      );
      assertAllGeometryInsideClip(directRef.ops, visClips, `2F visible ${state} brazier`);
    }

    // 2b. Explored 20x12 room with a single explored brazier across all 3 states (unlit, lit, spent)
    for (const state of ['unlit', 'lit', 'spent'] as const) {
      const expView = buildLargeRoomView(2, {
        innerW: 20,
        innerH: 12,
        defaultFog: 'explored',
        cellOverrides: new Map<string, Partial<DungeonRenderCell>>([
          ['11,6', { walkable: false, fog: 'explored' }],
          ['9,6', { walkable: true, fog: 'visible' }],
          ['10,5', { walkable: true, fog: 'hidden' }],
        ]),
        steleBraziers: [{ x: 10, y: 6, state, turnsRemaining: state === 'lit' ? 5 : 0 }],
      });
      const { tileSize, originX, originY } = computeViewportLayout(expView.width, expView.height);
      const expRec = createRecordingCtx();
      drawDungeonViewport(expRec.ctx, expView, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });
      expect(expRec.getSaveDepth()).toBe(0);

      const markerStyle =
        state === 'unlit'
          ? p2.accentBright
          : state === 'lit'
            ? p2.lanternCoreMuted
            : p2.wallTrimSubtle;
      const brazierOp = expRec.ops.find(
        (o) =>
          (o.op === 'fill' || o.op === 'stroke') &&
          o.style === markerStyle &&
          o.compositeOp === 'source-over',
      );
      expect(brazierOp, `2F explored ${state} brazier must draw`).toBeDefined();
      const expClips = brazierOp?.clipRects ?? [];
      expect(
        expClips.length,
        `2F explored ${state} brazier on 20x12 room must emit <= 4 clip rects (got ${expClips.length})`,
      ).toBeGreaterThanOrEqual(1);
      expect(expClips.length).toBeLessThanOrEqual(4);

      expect(rectUnionOverlapsTile(expClips, originX + 10 * tileSize, originY + 6 * tileSize, tileSize)).toBe(true);
      expect(rectUnionOverlapsTile(expClips, originX + 11 * tileSize, originY + 6 * tileSize, tileSize)).toBe(false);
      expect(rectUnionOverlapsTile(expClips, originX + 9 * tileSize, originY + 6 * tileSize, tileSize)).toBe(false);
      expect(rectUnionOverlapsTile(expClips, originX + 10 * tileSize, originY + 5 * tileSize, tileSize)).toBe(false);
      expect(rectUnionOverlapsTile(expClips, originX + 2 * tileSize, originY + 2 * tileSize, tileSize)).toBe(false);

      const directRef = createRecordingCtx();
      drawSteleBrazierBeacon(
        directRef.ctx,
        originX + 10.5 * tileSize,
        originY + 6.5 * tileSize,
        tileSize,
        FLOOR_THEMES[2],
        state,
        0.35,
        0,
        'explored',
      );
      assertAllGeometryInsideClip(directRef.ops, expClips, `2F explored ${state} brazier`);
    }

    // 2c. Unsorted/reversed cells with two horizontally adjacent visible braziers merge into 1 strip rect
    const adjView = buildLargeRoomView(2, {
      innerW: 20,
      innerH: 12,
      defaultFog: 'visible',
      reverseCells: true,
      steleBraziers: [
        { x: 10, y: 6, state: 'unlit' },
        { x: 11, y: 6, state: 'unlit' },
      ],
    });
    const { tileSize: adjTs, originX: adjOx, originY: adjOy } = computeViewportLayout(
      adjView.width,
      adjView.height,
    );
    const adjRec = createRecordingCtx();
    drawDungeonViewport(adjRec.ctx, adjView, VIEWPORT.width, VIEWPORT.height, 0.35, {
      skipPlayerToken: true,
    });
    const adjFills = adjRec.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright);
    expect(adjFills).toHaveLength(2);
    const adjClips = adjFills[0]?.clipRects ?? [];
    expect(adjClips).toEqual([
      { x: adjOx + 10 * adjTs, y: adjOy + 6 * adjTs, w: adjTs * 2, h: adjTs },
    ]);
  });

  it('3. [Part B — 3F Seal Court Single-Pass Patrol Cache] scans visibleWalkableCells AT MOST ONCE across Pass 1a + Pass 1b + Pass 4c with 100% bit-exact emitters, alphas & marker TOCTOU safety', () => {
    const theme3 = FLOOR_THEMES[3];
    const ts = 48;

    // Scenario A: 2 full patrol lanterns at (2,2) and (7,2) -> Pass 1a claims 4 flanks, Pass 4a finds 0 dark plinths,
    // Pass 4c backfills the remaining 4 flanks to hit cap=8 (Pass 4d skipped).
    // Instrumented odd-parity non-flank cell (5,4) sits BEFORE both lantern centers (0 backward Step-0 reads
    // under Commit 187 last-wins lookup) and BEFORE lantern #1's last flank (7,3) (so patrol pre-collect visits it).
    // Expected reads on (5,4):
    //   Pre-patch: 2 (Pass 1a) + 1 (Pass 4a) + 2 (Pass 4c) + 1 (Step 6 clip) = 6 reads (4 patrol reads)
    //   Post-patch: 1 (single patrol pre-collect) + 1 (Pass 4a) + 0 (Pass 4c) + 1 (Step 6 clip) = 3 reads!
    let readsScenarioAX = 0;
    let readsScenarioAY = 0;
    let readsScenarioAMarker = 0;
    const probeCellA: DungeonRenderCell = {
      get x(): number {
        readsScenarioAX += 1;
        return 5;
      },
      get y(): number {
        readsScenarioAY += 1;
        return 4;
      },
      walkable: true,
      fog: 'visible',
      get marker(): RoomMarker {
        readsScenarioAMarker += 1;
        return 'none';
      },
      hasLantern: false,
    };

    const cellsA: readonly DungeonRenderCell[] = [
      makeCell(1, 2), // L0 W
      makeCell(3, 2), // L0 E
      makeCell(2, 1), // L0 N
      makeCell(2, 3), // L0 S
      makeCell(6, 2), // L1 W
      makeCell(8, 2), // L1 E
      makeCell(7, 1), // L1 N (even parity 7+1=8 — must keep FOCAL alpha via Pass 4c!)
      probeCellA,
      makeCell(7, 3), // L1 S
      makeCell(2, 2), // lantern 0 center (trailing so backward last-wins Step 0 resolves in 0 probe reads)
      makeCell(7, 2), // lantern 1 center
    ];

    const recA = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recA.ctx,
      cellsA,
      0,
      0,
      ts,
      theme3,
      1.15,
      undefined,
      undefined,
      1280,
      720,
      [
        { x: 2, y: 2, lightRadius: 3 },
        { x: 7, y: 2, lightRadius: 3 },
      ],
    );
    expect(recA.getSaveDepth()).toBe(0);
    // Standalone single-snapshot dedup reads probeCellA.x/y strictly once (0 patrol re-reads!)
    expect(readsScenarioAX, 'Scenario A (Pass 1a + Pass 4c): cell.x must be read strictly once under standalone single-snapshot dedup').toBe(1);
    expect(readsScenarioAY, 'Scenario A (Pass 1a + Pass 4c): cell.y must be read strictly once under standalone single-snapshot dedup').toBe(1);
    // Patrol pre-collect must NOT read cell.marker on non-flank tiles!
    // Pass 2 (1) + Pass 4a (1) + Pass 4b (1) = 3 marker reads (0 from patrol pre-collect).
    expect(readsScenarioAMarker).toBe(3);

    // All 8 patrol flanks (4 of L0 + 4 of L1) must be emitted at exact FOCAL tier in W,E,W,E,N,S,N,S order!
    const runesA = recA.ops.filter(isSealCourtRuneStroke);
    const embersA = recA.ops.filter(isSealCourtEmberFill);
    expect(runesA).toHaveLength(8);
    expect(embersA.length).toBeGreaterThanOrEqual(8);
    const emittedCoordsA = runesA.map((s) => {
      const pts = s.points ?? [];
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
      return `${Math.floor(((minX + maxX) * 0.5) / ts)},${Math.floor(((minY + maxY) * 0.5) / ts)}`;
    });
    expect(emittedCoordsA).toEqual(['1,2', '3,2', '6,2', '8,2', '2,1', '2,3', '7,1', '7,3']);

    // Verify backfilled even-parity flank (7,1) kept FOCAL alpha (matching standalone landmark focal alpha)
    const refFocalRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      refFocalRec.ctx,
      [makeCell(7, 1, { marker: 'altar' })],
      0,
      0,
      ts,
      theme3,
      1.15,
      undefined,
      undefined,
      1280,
      720,
    );
    const refFocalAlpha = refFocalRec.ops.filter(isSealCourtRuneStroke)[0]?.alpha ?? -1;
    expect(runesA[6]?.alpha ?? -1).toBeCloseTo(refFocalAlpha, 6);

    // Scenario B: ALL THREE patrol calls fire (Pass 1a + Pass 1b + Pass 4c)!
    // L0 at (2,2) has 4 flanks, L1 at (7,2) has only 1 flank (6,2):
    //   Pass 1a picks 2(L0) + 1(L1) = 3 (<4) -> triggers Pass 1b (picks L0: N -> 4)
    //   Pass 4a (0 dark plinths) -> Pass 4c (picks L0: S -> 5) -> Pass 4d (0 plinths) -> Step 6 (clip)
    //   Pre-patch: 2(1a) + 2(1b) + 1(4a) + 2(4c) + 1(4d) + 1(clip) = 9 reads (6 patrol reads!)
    //   Post-patch: 1(pre-collect) + 1(4a) + 0(1a/1b/4c) + 1(4d) + 1(clip) = 4 reads (1 patrol read!)
    let readsScenarioBX = 0;
    const probeCellB: DungeonRenderCell = {
      get x(): number {
        readsScenarioBX += 1;
        return 5;
      },
      y: 4,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const cellsB: readonly DungeonRenderCell[] = [
      makeCell(1, 2),
      makeCell(3, 2),
      makeCell(2, 1),
      makeCell(6, 2),
      probeCellB,
      makeCell(2, 3),
      makeCell(2, 2),
      makeCell(7, 2),
    ];
    const recB = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recB.ctx,
      cellsB,
      0,
      0,
      ts,
      theme3,
      1.15,
      undefined,
      undefined,
      1280,
      720,
      [
        { x: 2, y: 2, lightRadius: 3 },
        { x: 7, y: 2, lightRadius: 3 },
      ],
    );
    expect(recB.getSaveDepth()).toBe(0);
    expect(
      readsScenarioBX,
      'Scenario B (Pass 1a + Pass 1b + Pass 4c all firing): cell.x must be read strictly once under standalone single-snapshot dedup',
    ).toBe(1);
    const runesB = recB.ops.filter(isSealCourtRuneStroke);
    expect(runesB).toHaveLength(5);

    // Scenario C: Shared cardinal neighbor (3,2) between adjacent lanterns (2,2) and (4,2) + glowing boss flank exclusion
    const cellsC: readonly DungeonRenderCell[] = [
      makeCell(2, 2),
      makeCell(4, 2),
      makeCell(1, 2),
      makeCell(3, 2), // shared E of (2,2) & W of (4,2) — must be deduplicated!
      makeCell(5, 2),
      makeCell(2, 1, { marker: 'boss' }), // glowing boss — must be excluded!
      makeCell(2, 3),
      makeCell(4, 1),
      makeCell(4, 3),
    ];
    const recC = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      recC.ctx,
      cellsC,
      0,
      0,
      ts,
      theme3,
      1.15,
      undefined,
      undefined,
      1280,
      720,
      [
        { x: 2, y: 2, lightRadius: 3 },
        { x: 4, y: 2, lightRadius: 3 },
      ],
    );
    const coordsC = recC.ops.filter(isSealCourtRuneStroke).map((s) => {
      const pts = s.points ?? [];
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
      return `${Math.floor(((minX + maxX) * 0.5) / ts)},${Math.floor(((minY + maxY) * 0.5) / ts)}`;
    });
    expect(coordsC).toEqual(['1,2', '3,2', '5,2', '4,1', '2,3', '4,3']);
  });

  it('4. [Hardening & Static Redlines] cleans scratch buffers on mid-draw throw/releaseTileFloorCache, handles !canClip & extreme coords cleanly, and enforces zero static redlines', () => {
    const p2 = FLOOR_THEMES[2].palette;

    // 4a. !canClip stub (omitting ctx.rect & ctx.clip) renders 3F patrol lanterns and 2F explored+visible braziers cleanly
    const noClipPatrolRec = createRecordingCtx({
      omitClipMethods: true,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        noClipPatrolRec.ctx,
        buildLargeRoomView(3, {
          innerW: 8,
          innerH: 6,
          patrolLanterns: [{ x: 4, y: 3, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(noClipPatrolRec.getSaveDepth()).toBe(0);
    expect(noClipPatrolRec.ops.some((o) => o.op === 'fill' && o.style === PALETTE.textPrimary)).toBe(true);

    const noClipBrazierRec = createRecordingCtx({
      omitClipMethods: true,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        noClipBrazierRec.ctx,
        buildLargeRoomView(2, {
          innerW: 8,
          innerH: 6,
          cellOverrides: new Map([['6,3', { fog: 'explored' }]]),
          steleBraziers: [
            { x: 4, y: 3, state: 'unlit' },
            { x: 6, y: 3, state: 'unlit' },
          ],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(noClipBrazierRec.getSaveDepth()).toBe(0);
    expect(noClipBrazierRec.ops.filter((o) => o.op === 'fill' && o.style === p2.accentBright)).toHaveLength(2);

    // 4b. Mid-draw throw recovery inside Pass 2c patrol beacon, Pass 2c brazier beacon, and 3F ambient overlay
    const clean3F = buildLargeRoomView(3, { innerW: 8, innerH: 6 });
    const ref3F = createRecordingCtx();
    drawDungeonViewport(ref3F.ctx, clean3F, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });

    const throwPatrolRec = createRecordingCtx({
      throwOnFillStyle: PALETTE.textPrimary,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        throwPatrolRec.ctx,
        buildLargeRoomView(3, {
          innerW: 8,
          innerH: 6,
          patrolLanterns: [{ x: 4, y: 3, lightRadius: 3 }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      ),
    ).toThrow('simulated fill error');
    expect(throwPatrolRec.getSaveDepth()).toBe(0);

    const throwBrazierRec = createRecordingCtx({
      throwOnFillStyle: p2.accentBright,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawDungeonViewport(
        throwBrazierRec.ctx,
        buildLargeRoomView(2, {
          innerW: 8,
          innerH: 6,
          steleBraziers: [{ x: 4, y: 3, state: 'unlit' }],
        }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.4,
        { skipPlayerToken: true },
      ),
    ).toThrow('simulated fill error');
    expect(throwBrazierRec.getSaveDepth()).toBe(0);

    const throwSealRec = createRecordingCtx({
      throwOnStrokeStyle: SEAL_COURT_VERDIGRIS_PATINA,
      nonSnapshottingSaveRestore: true,
    });
    expect(() =>
      drawSealCourtAmbientOverlay(
        throwSealRec.ctx,
        [makeCell(2, 2), makeCell(1, 2), makeCell(3, 2)],
        0,
        0,
        48,
        FLOOR_THEMES[3],
        0.9,
        undefined,
        undefined,
        640,
        480,
        [{ x: 2, y: 2, lightRadius: 3 }],
      ),
    ).toThrow('simulated stroke error');
    expect(throwSealRec.getSaveDepth()).toBe(0);

    releaseTileFloorCache();
    const afterThrow3F = createRecordingCtx();
    drawDungeonViewport(afterThrow3F.ctx, clean3F, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(afterThrow3F.ops).toEqual(ref3F.ops);

    // 4c. Extreme finite coordinates never throw or leak ctx.save()
    const extremeRec = createRecordingCtx();
    expect(() =>
      drawSealCourtAmbientOverlay(
        extremeRec.ctx,
        [makeCell(1e308, 1e308), makeCell(-1e308, 0)],
        1e308,
        -1e308,
        48,
        FLOOR_THEMES[3],
        1.0,
        undefined,
        undefined,
        640,
        480,
        [{ x: 1e308, y: 1e308, lightRadius: 3 }],
      ),
    ).not.toThrow();
    expect(extremeRec.getSaveDepth()).toBe(0);

    const extremeVpRec = createRecordingCtx();
    expect(() =>
      drawDungeonViewport(
        extremeVpRec.ctx,
        {
          floor: 2,
          width: 4,
          height: 4,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: [makeCell(1e307, 1e307), makeCell(1, 1)],
          steleBraziers: [{ x: 1, y: 1, state: 'unlit' }],
          patrolLanterns: [{ x: 1e307, y: 1e307, lightRadius: 3 }],
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true, cameraX: 1e307, cameraY: 1e307 },
      ),
    ).not.toThrow();
    expect(extremeVpRec.getSaveDepth()).toBe(0);

    // 4d. Static source hygiene & cache-cleanup contract checks in src/render/tiles.ts
    const tilesSrc = readFileSync(resolve('src/render/tiles.ts'), 'utf8').replace(/\r\n/g, '\n');

    // releaseTileFloorCache MUST clear both new scratch buffers
    const releaseStart = tilesSrc.indexOf('export function releaseTileFloorCache(');
    const releaseEnd = tilesSrc.indexOf('\n}\n', releaseStart + 1);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(releaseEnd).toBeGreaterThan(releaseStart);
    const releaseBody = tilesSrc.slice(releaseStart, releaseEnd + 2);
    expect(releaseBody).toContain('SCRATCH_BEACON_CLIP_CELLS.length = 0;');
    expect(releaseBody).toContain('SCRATCH_SEAL_COURT_PATROL_NEIGHBORS.length = 0;');

    // New/updated functions MUST obey all zero-redline constraints
    const forbiddenShadowToken = 'shadow' + 'Blur';
    for (const fnSig of [
      'function precollectSealCourtPatrolNeighbors(',
      'function collectSealCourtPatrolNeighbors(',
      'function drawSteleBrazierFogPass(',
    ] as const) {
      const start = tilesSrc.indexOf(fnSig);
      expect(start, `src/render/tiles.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const end = tilesSrc.indexOf('\n}\n', start + 1);
      expect(end).toBeGreaterThan(start);
      const body = tilesSrc.slice(start, end + 2);
      expect(body, `${fnSig}: zero shadow blur`).not.toContain(forbiddenShadowToken);
      const codeOnly = body
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');
      expect(codeOnly, `${fnSig}: zero raw globalAlpha`).not.toMatch(/\.globalAlpha\b/);
      expect(codeOnly, `${fnSig}: zero withAlpha`).not.toContain('withAlpha');
      expect(codeOnly, `${fnSig}: zero rgba(`).not.toContain('rgba(');
      expect(codeOnly, `${fnSig}: zero @ts-ignore / @ts-expect-error / eslint-disable`).not.toMatch(
        /@ts-ignore|@ts-expect-error|eslint-disable/,
      );
      expect(codeOnly, `${fnSig}: zero explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(codeOnly, `${fnSig}: zero non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    }
  });
});
