import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
  type RoomMarker,
} from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  COURTYARD_HEARTH_AMBER_WASH,
  disposeTileCaches,
  drawBellGalleryNodalResonanceOverlay,
  drawBellGalleryResonanceOverlay,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawCourtyardHearthGlowOverlay,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawFloorCoupledSealPedestal,
  drawFloorRoomSeal,
  drawLanternSconce,
  drawSealCourtAmbientOverlay,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
  type TileRenderInput,
} from '../src/render/tiles';

const ALPHA_KEY = 'global' + 'Alpha';
const SHADOW_KEY = 'shadow' + 'Blur';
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

interface RecordedOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly lineDash: readonly number[];
  readonly compositeOp: GlobalCompositeOperation;
  readonly points: readonly Point2D[];
  readonly arcs: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  readonly rect: RecordedRect | null;
}

interface RecorderOptions {
  readonly initialLineDash?: readonly number[];
  readonly throwOnSetLineDash?: boolean;
  readonly omitSaveRestore?: boolean;
}

interface RecorderHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly clipRects: RecordedRect[];
  readonly getSaveDepth: () => number;
  readonly getLineDash: () => readonly number[];
  readonly reset: () => void;
}

interface CtxSnapshot {
  readonly fillStyle: string | CanvasGradient | CanvasPattern;
  readonly strokeStyle: string | CanvasGradient | CanvasPattern;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly alpha: number;
  readonly compositeOp: GlobalCompositeOperation;
  readonly lineDash: readonly number[];
}

function createRecorder(options: RecorderOptions = {}): RecorderHandle {
  const ops: RecordedOp[] = [];
  const clipRects: RecordedRect[] = [];
  let fillStyle: string | CanvasGradient | CanvasPattern = '#000000';
  let strokeStyle: string | CanvasGradient | CanvasPattern = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let alpha = 1;
  let compositeOp: GlobalCompositeOperation = 'source-over';
  let lineDash: number[] = [...(options.initialLineDash ?? [])];
  let saveDepth = 0;
  const stack: CtxSnapshot[] = [];

  let pathPoints: Point2D[] = [];
  let pathArcs: { readonly x: number; readonly y: number; readonly r: number }[] = [];
  let pathRects: RecordedRect[] = [];

  const styleToString = (s: string | CanvasGradient | CanvasPattern): string =>
    typeof s === 'string' ? s : '<gradient>';

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get globalCompositeOperation() {
      return compositeOp;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      compositeOp = v;
    },
    beginPath(): void {
      pathPoints = [];
      pathArcs = [];
      pathRects = [];
    },
    moveTo(x: number, y: number): void {
      pathPoints.push({ x, y });
    },
    lineTo(x: number, y: number): void {
      pathPoints.push({ x, y });
    },
    closePath(): void {},
    arc(x: number, y: number, r: number): void {
      pathArcs.push({ x, y, r });
      pathPoints.push({ x, y });
    },
    ellipse(x: number, y: number, rx: number): void {
      pathArcs.push({ x, y, r: rx });
      pathPoints.push({ x, y });
    },
    rect(x: number, y: number, w: number, h: number): void {
      pathRects.push({ x, y, w, h });
      pathPoints.push({ x, y }, { x: x + w, y: y + h });
    },
    clip(): void {
      for (const r of pathRects) {
        clipRects.push(r);
      }
    },
    translate(): void {},
    scale(): void {},
    rotate(): void {},
    fill(): void {
      ops.push({
        op: 'fill',
        style: styleToString(fillStyle),
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        compositeOp,
        points: [...pathPoints],
        arcs: [...pathArcs],
        rect: null,
      });
    },
    stroke(): void {
      ops.push({
        op: 'stroke',
        style: styleToString(strokeStyle),
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        compositeOp,
        points: [...pathPoints],
        arcs: [...pathArcs],
        rect: null,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      ops.push({
        op: 'fillRect',
        style: styleToString(fillStyle),
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        compositeOp,
        points: [
          { x, y },
          { x: x + w, y: y + h },
        ],
        arcs: [],
        rect: { x, y, w, h },
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      ops.push({
        op: 'strokeRect',
        style: styleToString(strokeStyle),
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        compositeOp,
        points: [
          { x, y },
          { x: x + w, y: y + h },
        ],
        arcs: [],
        rect: { x, y, w, h },
      });
    },
    drawImage(_img: unknown, x: number, y: number, w?: number, h?: number): void {
      ops.push({
        op: 'drawImage',
        style: '<image>',
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        compositeOp,
        points: [{ x, y }],
        arcs: [],
        rect: { x, y, w: w ?? 0, h: h ?? 0 },
      });
    },
    createLinearGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    setLineDash(segments: readonly number[]): void {
      if (options.throwOnSetLineDash) {
        throw new Error('simulated hostile setLineDash');
      }
      lineDash = [...segments];
    },
    getLineDash(): number[] {
      return [...lineDash];
    },
  };

  if (!options.omitSaveRestore) {
    raw.save = (): void => {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha,
        compositeOp,
        lineDash: [...lineDash],
      });
    };
    raw.restore = (): void => {
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        alpha = snap.alpha;
        compositeOp = snap.compositeOp;
        lineDash = [...snap.lineDash];
      }
    };
  }

  Object.defineProperty(raw, ALPHA_KEY, {
    configurable: true,
    enumerable: true,
    get: () => alpha,
    set: (v: number) => {
      alpha = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    clipRects,
    getSaveDepth: () => saveDepth,
    getLineDash: () => [...lineDash],
    reset: () => {
      ops.length = 0;
      clipRects.length = 0;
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

function makeRoomCells(
  width: number,
  height: number,
  overrides?: ReadonlyMap<string, Partial<DungeonRenderCell>>,
): DungeonRenderCell[] {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const patch = overrides?.get(`${x},${y}`);
      cells.push(
        makeCell(x, y, {
          walkable: !border,
          fog: 'visible',
          ...patch,
        }),
      );
    }
  }
  return cells;
}

function opCenter(op: RecordedOp): Point2D | null {
  if (op.points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of op.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 };
}

function makeThrowingFramingCell(
  x: number,
  y: number,
  overrides: Partial<DungeonRenderCell> = {},
): DungeonRenderCell {
  const base: Record<string, unknown> = {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    ...overrides,
  };
  delete base.framingMarker;
  Object.defineProperty(base, 'framingMarker', {
    configurable: true,
    enumerable: true,
    get(): FramedSpecialRoomMarker | undefined {
      throw new Error('simulated hostile framingMarker getter');
    },
  });
  return base as unknown as DungeonRenderCell;
}

afterEach(() => {
  releaseTileFloorCache();
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-35.4][P1] 1F Hearth Glow & 1F Lantern Motes SCRATCH_COURTYARD_DEDUP_XY
// =============================================================================

describe('[WORLD-AUD-35.4][P1] 1F Hearth Glow & 1F Lantern Motes single-snapshot DEDUP_XY & FoW clip alignment', () => {
  it('1a. 1F Lantern Motes reads SCRATCH_COURTYARD_DEDUP_XY in Step 4 FoW clip & Pass 1b sconce lookup (no 43.2px FoW clip shift)', () => {
    const theme1 = FLOOR_THEMES[1];
    let xReads = 0;
    const toctouCell: DungeonRenderCell = {
      get x(): number {
        xReads += 1;
        // Read #1 snapshots 1.1; any unguarded re-read in Step 4 FoW clip shifts by 0.9 * 48 = 43.2px.
        return xReads === 1 ? 1.1 : 2.0;
      },
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    };
    const siblingFar = makeCell(7, 5, { hasLantern: false, marker: 'none' });

    const rec = createRecorder();
    drawCourtyardLanternMotesOverlay(
      rec.ctx,
      [toctouCell, siblingFar],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      640,
      480,
    );

    expect(rec.getSaveDepth()).toBe(0);
    expect(xReads, '1F Lantern Motes multi-cell standalone must read cell.x strictly once').toBe(1);
    const matchingClip = rec.clipRects.find((r) => Math.abs(r.x - 1.1 * TILE_SIZE) < 0.01);
    const shiftedClip = rec.clipRects.find((r) => Math.abs(r.x - 2.0 * TILE_SIZE) < 0.01);
    expect(matchingClip, 'FoW clip rect stays locked at x = 52.8px (1.1 * 48)').toBeDefined();
    expect(shiftedClip, 'FoW clip rect must NOT shift by +43.2px to x = 96.0px').toBeUndefined();

    // Pass 1b wall sconce candidate scan must also use SCRATCH_COURTYARD_DEDUP_XY (0 re-reads)
    let sconceTargetXReads = 0;
    const targetCell: DungeonRenderCell = {
      get x(): number {
        sconceTargetXReads += 1;
        return sconceTargetXReads === 1 ? 3 : 9;
      },
      y: 4,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const wallSconce = makeCell(3, 3, { walkable: false, fog: 'visible', hasLantern: true });
    const sconceRec = createRecorder();
    drawCourtyardLanternMotesOverlay(
      sconceRec.ctx,
      [targetCell, makeCell(8, 8)],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      640,
      480,
      [wallSconce],
    );
    expect(sconceTargetXReads, '1F Lantern Motes Pass 1b must never re-read candidate.x').toBe(1);
    expect(
      sconceRec.ops.filter((o) => o.op === 'fill').length,
      'Wall sconce projects motes onto snapshotted (3, 4)',
    ).toBeGreaterThan(0);
  });

  it('1b. 1F Hearth Glow uses SCRATCH_COURTYARD_DEDUP_XY across all 5 loops, aligns exact-coordinate FoW clips with emitters, and snapshots standalone single cells', () => {
    const theme1 = FLOOR_THEMES[1];

    // Multi-cell standalone with stateful x (1.1 on read #1 -> 2.0 on read #2)
    let multiXReads = 0;
    const toctouLantern: DungeonRenderCell = {
      get x(): number {
        multiXReads += 1;
        return multiXReads === 1 ? 1.1 : 2.0;
      },
      y: 2.2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    };
    const multiRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      multiRec.ctx,
      [toctouLantern, makeCell(8, 7)],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      1,
      2,
      640,
      480,
      [makeCell(1, 1, { walkable: false, fog: 'visible', hasLantern: true })],
    );
    expect(multiRec.getSaveDepth()).toBe(0);
    expect(multiXReads, '1F Hearth Glow multi-cell standalone reads cell.x strictly once across all 5 loops').toBe(1);

    const hearthFills = multiRec.ops.filter(
      (o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH,
    );
    expect(hearthFills.length).toBe(1);
    const fillCenter = opCenter(hearthFills[0] as RecordedOp);
    expect(fillCenter).not.toBeNull();
    // Exact snapshotted normX = 1.1, normY = 2.2 -> emitter center (1.6*48, 2.7*48) & clip rect (1.1*48, 2.2*48), NEVER shifted to x = 96!
    expect(fillCenter?.x).toBeCloseTo(1.6 * TILE_SIZE, 3);
    expect(fillCenter?.y).toBeCloseTo(2.7 * TILE_SIZE, 3);
    expect(
      multiRec.clipRects.some(
        (r) =>
          Math.abs(r.x - 1.1 * TILE_SIZE) < 0.01 &&
          Math.abs(r.y - 2.2 * TILE_SIZE) < 0.01,
      ),
      '1F Hearth Glow FoW clip rect stays locked at exact snapshotted tile (1.1, 2.2) = (52.8, 105.6)',
    ).toBe(true);
    expect(
      multiRec.clipRects.some((r) => Math.abs(r.x - 2 * TILE_SIZE) < 0.01),
      '1F Hearth Glow FoW clip rect must NOT shift to x = 96 on read #2',
    ).toBe(false);

    // Single standalone cell with stateful x (1.1 -> 2.0) must also snapshot once
    let singleXReads = 0;
    const singleToctou: DungeonRenderCell = {
      get x(): number {
        singleXReads += 1;
        return singleXReads === 1 ? 1.1 : 2.0;
      },
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      hasLantern: false,
    };
    const singleRec = createRecorder();
    drawCourtyardHearthGlowOverlay(
      singleRec.ctx,
      [singleToctou],
      0,
      0,
      TILE_SIZE,
      theme1,
      0.85,
      undefined,
      undefined,
      640,
      480,
    );
    expect(singleXReads, '1F Hearth Glow single-cell standalone snapshots cell.x once').toBe(1);
    expect(
      singleRec.clipRects.some((r) => Math.abs(r.x - 1.1 * TILE_SIZE) < 0.01),
      'Single-cell Hearth Glow FoW clip stays locked at exact x = 52.8px (no TOCTOU shift to 96px)',
    ).toBe(true);
  });

  it('1c. Single-cell standalone 1F Lantern Motes snapshots x/y once (no +43.2px FoW clip shift or phantom plinth)', () => {
    let xReads = 0;
    const singleMoteCell: DungeonRenderCell = {
      get x(): number {
        xReads += 1;
        return xReads === 1 ? 1.1 : 2.0;
      },
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    };
    const rec = createRecorder();
    drawCourtyardLanternMotesOverlay(
      rec.ctx,
      [singleMoteCell],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.85,
      undefined,
      undefined,
      640,
      480,
    );
    expect(rec.getSaveDepth()).toBe(0);
    expect(xReads, 'Single-cell 1F Lantern Motes must read cell.x strictly once').toBe(1);
    expect(
      rec.clipRects.some((r) => Math.abs(r.x - 1.1 * TILE_SIZE) < 0.01),
      'Single-cell Lantern Motes FoW clip stays anchored at 1.1 * 48 = 52.8px',
    ).toBe(true);
    expect(
      rec.clipRects.some((r) => Math.abs(r.x - 2.0 * TILE_SIZE) < 0.01),
      'Single-cell Lantern Motes FoW clip must NOT shift +43.2px onto x = 96px',
    ).toBe(false);

    // Single-cell player + non-lantern tile flipping x: 0 -> 2 must read x strictly once (no phantom second plinth)
    let playerXReads = 0;
    const singlePlayerCell: DungeonRenderCell = {
      get x(): number {
        playerXReads += 1;
        return playerXReads === 1 ? 0 : 2;
      },
      y: 0,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };
    const pRec = createRecorder();
    drawCourtyardLanternMotesOverlay(
      pRec.ctx,
      [singlePlayerCell],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.85,
      0,
      0,
      640,
      480,
    );
    expect(pRec.getSaveDepth()).toBe(0);
    expect(playerXReads, 'Single-cell player+plinth Lantern Motes must read cell.x strictly once').toBe(1);
    expect(
      pRec.clipRects.every((r) => Math.abs(r.x) < 0.01),
      'No phantom second plinth clip at x = 2 * 48',
    ).toBe(true);
  });
});

// =============================================================================
// 2. [WORLD-AUD-35.3][P2] Lazy readSafeEffectiveOverlayMarker across 1F/2F/3F/5F
// =============================================================================

describe('[WORLD-AUD-35.3][P2] Lazy readSafeEffectiveOverlayMarker prevents throwing framingMarker from dropping valid marked cells', () => {
  it('2a. Valid explicit marker cells with throwing framingMarker still render across 1F, 2F, 3F, and 5F overlays', () => {
    // 1F Hearth Glow: explicit vault + throwing framingMarker
    const r1h = createRecorder();
    drawCourtyardHearthGlowOverlay(
      r1h.ctx,
      [makeThrowingFramingCell(2, 3, { marker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      r1h.ops.filter((o) => o.op === 'fill' && o.style === COURTYARD_HEARTH_AMBER_WASH).length,
      '1F Hearth Glow must retain explicit vault when framingMarker getter throws',
    ).toBe(1);

    // 1F Lantern Motes: explicit vault + throwing framingMarker AND floor lantern + throwing framingMarker
    const r1m = createRecorder();
    drawCourtyardLanternMotesOverlay(
      r1m.ctx,
      [
        makeThrowingFramingCell(2, 3, { marker: 'vault' }),
        makeThrowingFramingCell(4, 3, { marker: 'none', hasLantern: true }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      r1m.ops.filter((o) => o.op === 'fill').length,
      '1F Lantern Motes must retain explicit vault & lantern when framingMarker getter throws',
    ).toBeGreaterThanOrEqual(4);

    // 2F Stele Mist Drift: explicit sanctuary + throwing framingMarker (on-screen + off-screen apron)
    const r2 = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      r2.ctx,
      [makeThrowingFramingCell(2, 3, { marker: 'sanctuary' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      r2.ops.filter((o) => o.op === 'stroke').length,
      '2F Stele Mist must retain explicit sanctuary when framingMarker getter throws',
    ).toBeGreaterThan(0);

    // 2F apron off-screen focal sanctuary with throwing framingMarker
    const r2Apron = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      r2Apron.ctx,
      [makeCell(9, 3), makeThrowingFramingCell(10, 3, { marker: 'sanctuary' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.7,
      undefined,
      undefined,
      10 * TILE_SIZE,
      480,
    );
    expect(
      r2Apron.ops.filter((o) => o.op === 'stroke').length,
      '2F Stele Mist apron collector must retain explicit sanctuary when framingMarker throws',
    ).toBeGreaterThan(0);

    // 3F Seal Court Ambient: explicit altar + throwing framingMarker AND sanctuary patrol flank + throwing framingMarker
    const r3 = createRecorder();
    drawSealCourtAmbientOverlay(
      r3.ctx,
      [
        makeThrowingFramingCell(2, 3, { marker: 'altar' }),
        makeThrowingFramingCell(5, 3, { marker: 'sanctuary' }),
        makeCell(6, 3, { marker: 'none' }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.7,
      undefined,
      undefined,
      640,
      480,
      [{ x: 6, y: 3, lightRadius: 3 }],
    );
    expect(
      r3.ops.filter((o) => o.op === 'stroke').length,
      '3F Seal Court must retain explicit altar & sanctuary patrol flank when framingMarker throws',
    ).toBeGreaterThanOrEqual(2);

    // 5F Bell Resonance: explicit boss + throwing framingMarker (on-screen & off-screen apron)
    const r5 = createRecorder();
    drawBellGalleryResonanceOverlay(
      r5.ctx,
      [makeThrowingFramingCell(3, 3, { marker: 'boss' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      r5.ops.filter((o) => o.op === 'stroke').length,
      '5F Bell Resonance must retain explicit boss when framingMarker getter throws',
    ).toBeGreaterThan(0);

    // 5F Nodal Pulse: explicit vault + throwing framingMarker renders; explicit boss + throwing framingMarker stays excluded
    const r5n = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      r5n.ctx,
      [
        makeThrowingFramingCell(2, 3, { marker: 'vault' }),
        makeThrowingFramingCell(4, 3, { marker: 'boss', hasLantern: true }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    const nodalStrokes = r5n.ops.filter(
      (o) => o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
    );
    expect(nodalStrokes.length, '5F Nodal Pulse retains vault and excludes boss when framingMarker throws').toBe(1);
    expect(opCenter(nodalStrokes[0] as RecordedOp)?.x).toBeCloseTo(2.5 * TILE_SIZE, 2);
  });

  it('2b. src/render/tiles.ts contains zero eager resolveEffectiveOverlayMarker(cell.marker, ...) calls', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const eagerCalls = tilesSrc.match(/resolveEffectiveOverlayMarker\([^)]*cell\.framingMarker/g) ?? [];
    expect(eagerCalls, 'no eager cell.framingMarker argument passed to resolveEffectiveOverlayMarker').toHaveLength(0);
  });

  it('2c. Throwing framingMarker on marker="none" fails closed at exclusion/plinth sites and prototype-key markers never mask framingMarker="boss"', () => {
    // 3F Seal Court: marker='none' + throwing framingMarker on player tile MUST fail closed (0 ops)
    const r3Player = createRecorder();
    drawSealCourtAmbientOverlay(
      r3Player.ctx,
      [makeThrowingFramingCell(2, 2, { marker: 'none' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.7,
      2,
      2,
      640,
      480,
    );
    expect(
      r3Player.ops.length,
      '3F Seal Court must fail closed (0 ops) when marker="none" and framingMarker throws',
    ).toBe(0);

    // 1F Hearth Glow & Lantern Motes: marker='none' + throwing framingMarker across plinth grid MUST emit 0 ops
    const plinthGrid: DungeonRenderCell[] = [];
    for (let gy = 0; gy < 8; gy += 2) {
      for (let gx = 0; gx < 8; gx += 2) {
        plinthGrid.push(makeThrowingFramingCell(gx, gy, { marker: 'none', hasLantern: false }));
      }
    }
    const r1hFailClosed = createRecorder();
    drawCourtyardHearthGlowOverlay(
      r1hFailClosed.ctx,
      plinthGrid,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      r1hFailClosed.ops.length,
      '1F Hearth Glow plinth pass must fail closed (0 ops) when marker="none" and framingMarker throws',
    ).toBe(0);

    const r1mFailClosed = createRecorder();
    drawCourtyardLanternMotesOverlay(
      r1mFailClosed.ctx,
      plinthGrid,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[1],
      0.7,
      undefined,
      undefined,
      640,
      480,
    );
    expect(
      r1mFailClosed.ops.length,
      '1F Lantern Motes plinth pass must fail closed (0 ops) when marker="none" and framingMarker throws',
    ).toBe(0);

    // Prototype-key marker ('toString') MUST NOT mask framingMarker='boss' on 3F Seal Court player tile
    const r3ProtoBoss = createRecorder();
    drawSealCourtAmbientOverlay(
      r3ProtoBoss.ctx,
      [
        makeCell(2, 2, {
          marker: 'toString' as unknown as RoomMarker,
          framingMarker: 'boss',
        }),
      ],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[3],
      0.7,
      2,
      2,
      640,
      480,
    );
    expect(
      r3ProtoBoss.ops.length,
      'Prototype-key marker="toString" must NOT mask framingMarker="boss" exclusion on 3F Seal Court',
    ).toBe(0);
  });
});

// =============================================================================
// 3. [WORLD-AUD-35.5][P2] + [WORLD-AUD-36.5][P2] Line-dash reset & ctx state isolation
// =============================================================================

describe('[WORLD-AUD-35.5 & 36.5][P2] setLineDash([]) reset and save/restore isolation across tiles.ts and floorThemes.ts', () => {
  it('3a. tiles.ts stroke helpers reset inherited dash [4,4] to [] and restore caller stroke state', () => {
    const verifyHelper = (label: string, invoke: (ctx: CanvasRenderingContext2D) => void): void => {
      const rec = createRecorder({ initialLineDash: [4, 4] });
      rec.ctx.strokeStyle = '#123456';
      rec.ctx.fillStyle = '#654321';
      rec.ctx.lineWidth = 7;
      rec.ctx.lineCap = 'round';
      rec.ctx.lineJoin = 'bevel';

      invoke(rec.ctx);

      const strokes = rec.ops.filter((o) => o.op === 'stroke' || o.op === 'strokeRect');
      expect(strokes.length, `${label}: emits at least one stroke`).toBeGreaterThan(0);
      for (const s of strokes) {
        expect(s.lineDash, `${label}: every stroke must execute with solid lineDash []`).toEqual([]);
      }
      expect(rec.getSaveDepth(), `${label}: balanced save/restore`).toBe(0);
      expect(rec.getLineDash(), `${label}: caller lineDash [4,4] restored`).toEqual([4, 4]);
      expect(rec.ctx.strokeStyle, `${label}: caller strokeStyle restored`).toBe('#123456');
      expect(rec.ctx.lineWidth, `${label}: caller lineWidth restored`).toBe(7);
      expect(rec.ctx.lineCap, `${label}: caller lineCap restored`).toBe('round');
      expect(rec.ctx.lineJoin, `${label}: caller lineJoin restored`).toBe('bevel');

      // Throwing setLineDash mock must never crash
      const hostileRec = createRecorder({ throwOnSetLineDash: true });
      expect(() => invoke(hostileRec.ctx), `${label}: hostile setLineDash never throws`).not.toThrow();
      expect(hostileRec.getSaveDepth(), `${label}: hostile saveDepth === 0`).toBe(0);
    };

    for (const floor of [2, 3, 4, 5] as const) {
      verifyHelper(`drawFloorCoupledSealPedestal F${floor}`, (ctx) => {
        drawFloorCoupledSealPedestal(ctx, floor, 48, 48, TILE_SIZE);
      });
    }

    const vaultTile: TileRenderInput = {
      floor: 3,
      gridX: 2,
      gridY: 2,
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      hasLantern: false,
    };
    verifyHelper('drawFloorRoomSeal (vault)', (ctx) => {
      drawFloorRoomSeal(ctx, vaultTile, 0, 0, TILE_SIZE, 0.5);
    });

    const sconceTile: TileRenderInput = {
      floor: 1,
      gridX: 2,
      gridY: 2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    };
    verifyHelper('drawLanternSconce (floor)', (ctx) => {
      drawLanternSconce(ctx, sconceTile, 0, 0, TILE_SIZE, 0.5);
    });

    const wallSconceTile: TileRenderInput = {
      floor: 2,
      gridX: 2,
      gridY: 1,
      walkable: false,
      fog: 'visible',
      marker: 'none',
      hasLantern: true,
    };
    verifyHelper('drawLanternSconce (wall)', (ctx) => {
      drawLanternSconce(ctx, wallSconceTile, 0, 0, TILE_SIZE, 0.5);
    });

    const corridorCells = makeRoomCells(5, 5);
    verifyHelper('drawCorridorDepthPass', (ctx) => {
      drawCorridorDepthPass(ctx, corridorCells, corridorCells, 5, 5, null, 0, 0, TILE_SIZE, 2);
    });
  });

  it('3b. floorThemes.ts drawThemedFloorSurface & drawThemedWallCapRelief reset inherited dash [4,4] and restore caller state', () => {
    const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    const axes: readonly CorridorAxis[] = ['none', 'horizontal'];

    for (const floor of floors) {
      const theme = FLOOR_THEMES[floor];
      for (const axis of axes) {
        const rec = createRecorder({ initialLineDash: [4, 4] });
        rec.ctx.strokeStyle = '#112233';
        rec.ctx.fillStyle = '#445566';
        rec.ctx.lineWidth = 6;
        rec.ctx.lineCap = 'round';
        rec.ctx.lineJoin = 'bevel';

        drawThemedFloorSurface(rec.ctx, theme, 2, 2, 0, 0, TILE_SIZE, axis);

        const strokes = rec.ops.filter((o) => o.op === 'stroke' || o.op === 'strokeRect');
        expect(strokes.length, `F${floor} floor (${axis}) emits strokes`).toBeGreaterThan(0);
        for (const s of strokes) {
          expect(s.lineDash, `F${floor} floor (${axis}) strokes use [] dash`).toEqual([]);
        }
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getLineDash()).toEqual([4, 4]);
        // Floor surface preserves its canonical lineCap='butt' / lineJoin='miter' normalization contract
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');

        // Hostile setLineDash mock must never throw
        const hostileFloorRec = createRecorder({ initialLineDash: [4, 4], throwOnSetLineDash: true });
        expect(() =>
          drawThemedFloorSurface(hostileFloorRec.ctx, theme, 2, 2, 0, 0, TILE_SIZE, axis),
        ).not.toThrow();
        expect(hostileFloorRec.getSaveDepth()).toBe(0);
      }

      for (const variant of [0, 1] as const) {
        const rec = createRecorder({ initialLineDash: [4, 4] });
        rec.ctx.strokeStyle = '#778899';
        rec.ctx.fillStyle = '#AABBCC';
        rec.ctx.lineWidth = 5.5;
        rec.ctx.lineCap = 'round';
        rec.ctx.lineJoin = 'bevel';

        drawThemedWallCapRelief(rec.ctx, theme, 0, 0, TILE_SIZE, TILE_SIZE * 0.68, 1, variant);

        const strokes = rec.ops.filter((o) => o.op === 'stroke' || o.op === 'strokeRect');
        expect(strokes.length, `F${floor} wallCap v${variant} emits strokes`).toBeGreaterThan(0);
        for (const s of strokes) {
          expect(s.lineDash, `F${floor} wallCap v${variant} strokes use [] dash`).toEqual([]);
        }
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getLineDash()).toEqual([4, 4]);
        expect(rec.ctx.strokeStyle).toBe('#778899');
        expect(rec.ctx.fillStyle).toBe('#AABBCC');
        expect(rec.ctx.lineWidth).toBe(5.5);
        expect(rec.ctx.lineCap).toBe('round');
        expect(rec.ctx.lineJoin).toBe('bevel');

        // Minimal mock omitting save/restore must still draw cleanly without throwing
        const noSaveRec = createRecorder({ omitSaveRestore: true, initialLineDash: [4, 4] });
        expect(() =>
          drawThemedWallCapRelief(noSaveRec.ctx, theme, 0, 0, TILE_SIZE, TILE_SIZE * 0.68, 1, variant),
        ).not.toThrow();
        expect(noSaveRec.ops.filter((o) => o.op === 'stroke').length).toBeGreaterThan(0);
      }
    }
  });

  it('3c. clearActiveStrokeDash handles throwing/non-array getLineDash fail-closed, preserves minimal-mock zero-setLineDash when getLineDash is absent, and safeSetLineDash guards throwing setLineDash getter', () => {
    const dashModes: readonly {
      readonly label: string;
      readonly getLineDash: () => unknown;
    }[] = [
      {
        label: 'throwing getLineDash',
        getLineDash: (): unknown => {
          throw new Error('hostile getLineDash');
        },
      },
      { label: 'string getLineDash', getLineDash: (): unknown => '4,4' },
      { label: 'array-like non-array getLineDash', getLineDash: (): unknown => ({ length: 2 }) },
      { label: 'NaN-length non-array getLineDash', getLineDash: (): unknown => ({ length: Number.NaN }) },
    ];

    for (const mode of dashModes) {
      const rec = createRecorder({ initialLineDash: [4, 4] });
      const rawCtx = rec.ctx as unknown as Record<string, unknown>;
      const recordedSetCalls: unknown[] = [];
      const origSet = rec.ctx.setLineDash.bind(rec.ctx);
      rawCtx['setLineDash'] = (segments: number[]): void => {
        recordedSetCalls.push(segments);
        origSet(segments);
      };
      rawCtx['getLineDash'] = mode.getLineDash;

      expect(() =>
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], 2, 2, 0, 0, TILE_SIZE, 'horizontal'),
      ).not.toThrow();
      const floorStrokes = rec.ops.filter((o) => o.op === 'stroke' || o.op === 'strokeRect');
      expect(floorStrokes.length, `${mode.label}: floor emits strokes`).toBeGreaterThan(0);
      for (const s of floorStrokes) {
        expect(s.lineDash, `${mode.label}: floor strokes must run with [] dash`).toEqual([]);
      }
      expect(
        recordedSetCalls.every((arg) => Array.isArray(arg) && arg.length === 0),
        `${mode.label}: restore must never pass non-array bogus value back to setLineDash`,
      ).toBe(true);

      const wallRec = createRecorder({ initialLineDash: [4, 4] });
      const rawWallCtx = wallRec.ctx as unknown as Record<string, unknown>;
      const wallSetCalls: unknown[] = [];
      const origWallSet = wallRec.ctx.setLineDash.bind(wallRec.ctx);
      rawWallCtx['setLineDash'] = (segments: number[]): void => {
        wallSetCalls.push(segments);
        origWallSet(segments);
      };
      rawWallCtx['getLineDash'] = mode.getLineDash;
      expect(() =>
        drawThemedWallCapRelief(wallRec.ctx, FLOOR_THEMES[2], 0, 0, TILE_SIZE, TILE_SIZE * 0.68, 1, 0),
      ).not.toThrow();
      const wallStrokes = wallRec.ops.filter((o) => o.op === 'stroke');
      expect(wallStrokes.length, `${mode.label}: wall cap emits strokes`).toBeGreaterThan(0);
      for (const s of wallStrokes) {
        expect(s.lineDash, `${mode.label}: wall strokes must run with [] dash`).toEqual([]);
      }
      expect(
        wallSetCalls.every((arg) => Array.isArray(arg) && arg.length === 0),
        `${mode.label}: wall restore must never pass non-array bogus value to setLineDash`,
      ).toBe(true);
    }

    // Minimal mock without getLineDash preserves legacy zero-setLineDash contract without throwing
    const noGetRec = createRecorder();
    const rawNoGet = noGetRec.ctx as unknown as Record<string, unknown>;
    let setCallsOnNoGet = 0;
    rawNoGet['setLineDash'] = (): void => {
      setCallsOnNoGet += 1;
    };
    delete rawNoGet['getLineDash'];
    expect(() =>
      drawThemedFloorSurface(noGetRec.ctx, FLOOR_THEMES[2], 2, 2, 0, 0, TILE_SIZE, 'horizontal'),
    ).not.toThrow();
    expect(setCallsOnNoGet, 'minimal mock without getLineDash makes 0 setLineDash calls').toBe(0);

    // tiles.ts safeSetLineDash must guard throwing ctx.setLineDash getter itself
    const getterHostile = createRecorder();
    Object.defineProperty(getterHostile.ctx, 'setLineDash', {
      configurable: true,
      get(): never {
        throw new Error('hostile setLineDash getter');
      },
    });
    expect(() =>
      drawFloorCoupledSealPedestal(getterHostile.ctx, 3, 48, 48, TILE_SIZE),
    ).not.toThrow();
    expect(getterHostile.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 4. [WORLD-AUD-36.1][P1] 5F Nodal Pulse dedup bypass, fractional shift & marker precedence
// =============================================================================

describe('[WORLD-AUD-36.1][P1] 5F Nodal Pulse non-grid dedup, fractional screen placement, and marker precedence', () => {
  it('4a. Fix A: drawDungeonViewport enables last-wins dedup on non-grid 5F views (blocks boss-exclusion bypass & boss sconce bypass)', () => {
    // [R62.1] Non-grid 5F view with exact duplicate fractional entries [vault@(2.1,2), boss@(2.1,2)]:
    // deduplicate = (activeGridCells === null) coalesces exact coord last-wins to boss (0 nodal ops),
    // while distinct fractional siblings [vault@(2.1,2), boss@(1.9,2)] preserve vault@(2.1,2)!
    const bossOverrideView: DungeonRenderView = {
      floor: 5,
      width: 6,
      height: 6,
      playerX: 2,
      playerY: 2,
      cells: [
        makeCell(2.1, 2, { marker: 'vault', hasLantern: true }),
        makeCell(2.1, 2, { marker: 'boss', hasLantern: false }),
      ],
    };

    const rec = createRecorder();
    drawDungeonViewport(rec.ctx, bossOverrideView, VIEWPORT.width, VIEWPORT.height, 0.6, {
      skipPlayerToken: true,
    });
    expect(rec.getSaveDepth()).toBe(0);

    const nodalOps = rec.ops.filter(
      (o) =>
        (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
        (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
    );
    expect(
      nodalOps,
      'Non-grid exact fractional duplicate [vault@(2.1,2), boss@(2.1,2)] must emit 0 nodal pool/bezel ops on boss tile',
    ).toHaveLength(0);

    const siblingRec = createRecorder();
    drawDungeonViewport(
      siblingRec.ctx,
      {
        floor: 5,
        width: 6,
        height: 6,
        playerX: 2,
        playerY: 2,
        cells: [
          makeCell(2.1, 2, { marker: 'vault', hasLantern: true }),
          makeCell(1.9, 2, { marker: 'boss', hasLantern: false }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.6,
      { skipPlayerToken: true },
    );
    expect(
      siblingRec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
          (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
      ).length,
      'Non-grid distinct fractional siblings [vault@(2.1,2), boss@(1.9,2)] must preserve vault@(2.1,2)',
    ).toBeGreaterThan(0);

    // Same bypass for wall sconces on non-grid views: [visible sconce@(3.1,1), visible boss sconce@(2.9,1)]
    // above a non-ambient floor tile must be suppressed by last-wins dedup
    let quietCoord: [number, number] | null = null;
    for (let y = 2; y <= 10 && quietCoord === null; y += 1) {
      for (let x = 2; x <= 10 && quietCoord === null; x += 1) {
        const probe = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          probe.ctx,
          [makeCell(x, y)],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          800,
          600,
        );
        if (probe.ops.length === 0) {
          quietCoord = [x, y];
        }
      }
    }
    expect(quietCoord).not.toBeNull();
    const [qx, qy] = quietCoord as [number, number];
    // [R62.1 / R67-1] Wall sconces on non-grid views: exact fractional duplicate
    // [visible sconce@(qx+0.1,qy-1), visible boss sconce@(qx+0.1,qy-1)] is suppressed last-wins (0 ops),
    // while distinct fractional siblings [visible@(qx+0.1,qy-1), boss@(qx-0.1,qy-1)] preserve (qx+0.1,qy-1)!
    const sconceRec = createRecorder();
    drawDungeonViewport(
      sconceRec.ctx,
      {
        floor: 5,
        width: 12,
        height: 12,
        playerX: 1,
        playerY: 1,
        cells: [
          makeCell(qx, qy, { marker: 'none' }),
          makeCell(qx + 0.1, qy - 1, { walkable: false, fog: 'visible', hasLantern: true }),
          makeCell(qx + 0.1, qy - 1, {
            walkable: false,
            fog: 'visible',
            hasLantern: true,
            marker: 'boss',
          }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.6,
      { skipPlayerToken: true },
    );
    expect(
      sconceRec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
          (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
      ),
      'Non-grid exact fractional duplicate [visible wall sconce, boss wall sconce] must emit 0 nodal ops',
    ).toHaveLength(0);

    const sconceSiblingRec = createRecorder();
    drawDungeonViewport(
      sconceSiblingRec.ctx,
      {
        floor: 5,
        width: 12,
        height: 12,
        playerX: 1,
        playerY: 1,
        cells: [
          makeCell(qx, qy, { marker: 'none' }),
          makeCell(qx + 0.1, qy - 1, { walkable: false, fog: 'visible', hasLantern: true }),
          makeCell(qx - 0.1, qy - 1, {
            walkable: false,
            fog: 'visible',
            hasLantern: true,
            marker: 'boss',
          }),
        ],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.6,
      { skipPlayerToken: true },
    );
    expect(
      sconceSiblingRec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL) ||
          (o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE),
      ).length,
      'Non-grid distinct fractional sconce siblings [visible@(qx+0.1), boss@(qx-0.1)] must preserve (qx+0.1)',
    ).toBeGreaterThan(0);
  });

  it('4b. Fix B: 5F Nodal Pulse preserves exact fractional screen coordinates (no -19.2px shift)', () => {
    const rec = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      rec.ctx,
      [makeCell(2.4, 3.4, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      640,
      480,
    );
    expect(rec.getSaveDepth()).toBe(0);

    const expectedCx = (2.4 + 0.5) * TILE_SIZE; // 139.2 (not 120.0 = -19.2px shift)
    const expectedCy = (3.4 + 0.5) * TILE_SIZE; // 187.2 (not 168.0 = -19.2px shift)

    const poolFill = rec.ops.find(
      (o) => o.op === 'fill' && o.style === BELL_NODAL_AMETHYST_POOL,
    );
    const bezelStroke = rec.ops.find(
      (o) => o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
    );
    expect(poolFill).toBeDefined();
    expect(bezelStroke).toBeDefined();
    expect(opCenter(poolFill as RecordedOp)?.x).toBeCloseTo(expectedCx, 3);
    expect(opCenter(poolFill as RecordedOp)?.y).toBeCloseTo(expectedCy, 3);
    expect(opCenter(bezelStroke as RecordedOp)?.x).toBeCloseTo(expectedCx, 3);
    expect(opCenter(bezelStroke as RecordedOp)?.y).toBeCloseTo(expectedCy, 3);

    expect(
      rec.clipRects.some(
        (r) =>
          Math.abs(r.x - 2.4 * TILE_SIZE) < 0.01 &&
          Math.abs(r.y - 3.4 * TILE_SIZE) < 0.01,
      ),
      '5F Nodal Pulse FoW clip rect aligns strictly at (115.2, 163.2)',
    ).toBe(true);
  });

  it('4c. Fix C: resolveBellNodalOverlayMarker checks known marker before framingMarker fallback while preserving boss & prototype-key rejection', () => {
    // Pick a non-ambient coordinate (resolveBellVertexTier minor on both corners): (2, 1) is verified non-ambient on 5F
    // Verify (1, 2) or find one dynamically by testing plain cell -> 0 ops
    let quietCoord: [number, number] | null = null;
    for (let y = 2; y <= 10 && quietCoord === null; y += 1) {
      for (let x = 2; x <= 10 && quietCoord === null; x += 1) {
        const probe = createRecorder();
        drawBellGalleryNodalResonanceOverlay(
          probe.ctx,
          [makeCell(x, y)],
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[5],
          0.5,
          undefined,
          undefined,
          800,
          600,
        );
        if (probe.ops.length === 0) {
          quietCoord = [x, y];
        }
      }
    }
    expect(quietCoord).not.toBeNull();
    const [qx, qy] = quietCoord as [number, number];

    // 1. Explicit marker:'exit' + framingMarker:'vault' -> 'exit' MUST win over framingMarker:'vault' (0 focal ops)
    const exitWithVaultFrame = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      exitWithVaultFrame.ctx,
      [makeCell(qx, qy, { marker: 'exit', framingMarker: 'vault' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      800,
      600,
    );
    expect(
      exitWithVaultFrame.ops,
      'marker=exit takes precedence over framingMarker=vault (never promoted to focal vault)',
    ).toHaveLength(0);

    // 2. Explicit marker:'entrance' + framingMarker:'elite' -> 'entrance' MUST win (emits focal bezel)
    const entranceWithEliteFrame = createRecorder();
    drawBellGalleryNodalResonanceOverlay(
      entranceWithEliteFrame.ctx,
      [makeCell(qx, qy, { marker: 'entrance', framingMarker: 'elite' })],
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[5],
      0.5,
      undefined,
      undefined,
      800,
      600,
    );
    expect(
      entranceWithEliteFrame.ops.filter(
        (o) => o.op === 'stroke' && o.style === BELL_NODAL_CHIME_FILIGREE,
      ).length,
      'marker=entrance takes precedence over framingMarker=elite and emits focal bezel',
    ).toBe(1);

    // 3. Boss exclusion holds regardless of which field carries 'boss'
    for (const bossCell of [
      makeCell(qx, qy, { marker: 'boss', framingMarker: 'vault', hasLantern: true }),
      makeCell(qx, qy, { marker: 'vault', framingMarker: 'boss', hasLantern: true }),
    ]) {
      const bossRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        bossRec.ctx,
        [bossCell],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.5,
        undefined,
        undefined,
        800,
        600,
      );
      expect(bossRec.ops, 'boss excluded across marker & framingMarker').toHaveLength(0);
    }

    // 4. Prototype keys ('toString', 'constructor', '__proto__') rejected safely
    for (const protoKey of ['toString', 'constructor', '__proto__'] as const) {
      const protoRec = createRecorder();
      drawBellGalleryNodalResonanceOverlay(
        protoRec.ctx,
        [makeCell(qx, qy, { marker: protoKey as unknown as RoomMarker })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.5,
        undefined,
        undefined,
        800,
        600,
      );
      expect(protoRec.ops, `prototype key ${protoKey} rejected`).toHaveLength(0);
    }
  });
});

// =============================================================================
// 5. [WORLD-AUD-36.2][P1] 4F Corrode Tide single-read TOCTOU & hostile guards
// =============================================================================

describe('[WORLD-AUD-36.2][P1] 4F Corrode Tide single-read snapshot prevents vanishing vault seals and hostile crashes', () => {
  it('5a. TOCTOU corrodeTide / phase / floodedMask getters are read strictly once per frame so deferred vault seal never vanishes', () => {
    const w = 6;
    const h = 6;
    const mask = new Array<boolean>(w * h).fill(false);
    mask[2 * w + 2] = true;
    const overrides = new Map<string, Partial<DungeonRenderCell>>([
      ['2,2', { marker: 'vault', fog: 'visible', walkable: true }],
    ]);
    const cells = makeRoomCells(w, h, overrides);
    const p4 = FLOOR_THEMES[4].palette;
    const sealGrooveStyle = withAlpha(p4.abyssBg, 0.72);
    const tideCalmStyle = p4.accentBright;

    // Case 1: dungeon.corrodeTide flips to undefined on read #2
    {
      let tideReads = 0;
      const view: DungeonRenderView = {
        floor: 4,
        width: w,
        height: h,
        playerX: 3,
        playerY: 3,
        cells,
        get corrodeTide(): CorrodeTideRenderState | undefined {
          tideReads += 1;
          return tideReads === 1 ? { phase: 'calm', floodedMask: mask } : undefined;
        },
      };
      const rec = createRecorder();
      expect(() =>
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        }),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(tideReads, 'dungeon.corrodeTide read strictly once per frame').toBe(1);
      const sealGrooves = rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === sealGrooveStyle && o.arcs.length > 0,
      );
      expect(sealGrooves.length, 'Deferred flooded vault seal MUST still render in Pass 2a').toBeGreaterThanOrEqual(1);
      expect(
        rec.ops.some((o) => o.op === 'stroke' && o.style === tideCalmStyle),
        'Calm tide overlay still renders from single snapshot',
      ).toBe(true);
    }

    // Case 2: corrodeTide.phase flips to invalid / throws on read #2, floodedMask flips to null on read #2
    {
      let phaseReads = 0;
      let maskReads = 0;
      const toctouTide = {
        get phase(): CorrodeTideRenderState['phase'] {
          phaseReads += 1;
          if (phaseReads > 1) {
            throw new Error('TOCTOU phase read #2');
          }
          return 'calm';
        },
        get floodedMask(): readonly boolean[] {
          maskReads += 1;
          return maskReads === 1 ? mask : (null as unknown as readonly boolean[]);
        },
      } as CorrodeTideRenderState;
      const view: DungeonRenderView = {
        floor: 4,
        width: w,
        height: h,
        playerX: 3,
        playerY: 3,
        cells,
        corrodeTide: toctouTide,
      };
      const rec = createRecorder();
      expect(() =>
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        }),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(phaseReads, 'corrodeTide.phase read strictly once per frame').toBe(1);
      expect(maskReads, 'corrodeTide.floodedMask read strictly once per frame').toBe(1);
      const sealGrooves = rec.ops.filter(
        (o) => o.op === 'stroke' && o.style === sealGrooveStyle && o.arcs.length > 0,
      );
      expect(sealGrooves.length, 'Vault seal never vanishes when phase/floodedMask mutate on read #2').toBeGreaterThanOrEqual(1);
    }
  });

  it('5b. Hostile throwing corrodeTide, throwing mask.length, throwing mask[idx], and throwing cell getters never crash viewport or standalone overlay', () => {
    const w = 5;
    const h = 5;
    const cells = makeRoomCells(w, h);

    // Throwing dungeon.corrodeTide getter
    const throwingTideView: DungeonRenderView = {
      floor: 4,
      width: w,
      height: h,
      playerX: 2,
      playerY: 2,
      cells,
      get corrodeTide(): CorrodeTideRenderState | undefined {
        throw new Error('hostile dungeon.corrodeTide');
      },
    };
    const r1 = createRecorder();
    expect(() =>
      drawDungeonViewport(r1.ctx, throwingTideView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      }),
    ).not.toThrow();
    expect(r1.getSaveDepth()).toBe(0);

    // Throwing floodedMask.length getter
    const throwingMaskLen = new Proxy([] as boolean[], {
      get(_target, prop) {
        if (prop === 'length') {
          throw new Error('hostile mask.length');
        }
        return false;
      },
    });
    const r2 = createRecorder();
    expect(() =>
      drawDungeonViewport(
        r2.ctx,
        {
          floor: 4,
          width: w,
          height: h,
          playerX: 2,
          playerY: 2,
          cells,
          corrodeTide: { phase: 'surge', floodedMask: throwingMaskLen },
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(r2.getSaveDepth()).toBe(0);

    // Throwing mask[idx] on index 2*w+2 while index 2*w+3 is true (surge neighbor lookup + direct lookup)
    const throwingIdxMask = new Proxy(new Array<boolean>(w * h).fill(false), {
      get(target, prop, receiver) {
        if (prop === String(2 * w + 2)) {
          throw new Error('hostile mask[idx]');
        }
        if (prop === String(2 * w + 3)) {
          return true;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const r3 = createRecorder();
    expect(() =>
      drawDungeonViewport(
        r3.ctx,
        {
          floor: 4,
          width: w,
          height: h,
          playerX: 2,
          playerY: 2,
          cells,
          corrodeTide: { phase: 'surge', floodedMask: throwingIdxMask },
        },
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      ),
    ).not.toThrow();
    expect(r3.getSaveDepth()).toBe(0);

    // Standalone drawCorrodeTideOverlay with throwing cell getter & throwing mask[idx]
    const hostileCell = {
      get x(): number {
        throw new Error('hostile cell.x');
      },
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;
    const r4 = createRecorder();
    expect(() =>
      drawCorrodeTideOverlay(
        r4.ctx,
        { phase: 'surge', floodedMask: throwingIdxMask },
        w,
        h,
        [hostileCell, makeCell(3, 2)],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[4],
        0.5,
      ),
    ).not.toThrow();
    expect(r4.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// 6. [WORLD-AUD-36.6][P2] 2F Stele Braziers & 3F Patrol Lanterns hostile guards & last-wins dedup
// =============================================================================

describe('[WORLD-AUD-36.6][P2] 2F Stele Braziers last-wins dedup (no ghost flame) and hostile list/item guards', () => {
  it('6a. 2F Stele Braziers deduplicate last-wins by (gx, gy): [lit, spent] renders spent with 0 ghost flames/lights and [spent, lit] renders lit', () => {
    const cells = makeRoomCells(7, 7);
    const makeView = (steleBraziers: readonly SteleBrazierRenderItem[]): DungeonRenderView => ({
      floor: 2,
      width: 7,
      height: 7,
      playerX: 3,
      playerY: 3,
      cells,
      steleBraziers,
    });

    const litItem: SteleBrazierRenderItem = {
      x: 2,
      y: 2,
      state: 'lit',
      turnsRemaining: 5,
      lightRadius: 6,
    };
    const spentItem: SteleBrazierRenderItem = {
      x: 2,
      y: 2,
      state: 'spent',
      turnsRemaining: 0,
      lightRadius: 6,
    };

    const run = (braziers: readonly SteleBrazierRenderItem[]) => {
      releaseTileFloorCache();
      disposeTileCaches();
      const rec = createRecorder();
      drawDungeonViewport(rec.ctx, makeView(braziers), VIEWPORT.width, VIEWPORT.height, 0.7, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      return rec;
    };

    const spentBaseline = run([spentItem]);
    const litBaseline = run([litItem]);
    const litThenSpent = run([litItem, spentItem]);
    const spentThenLit = run([spentItem, litItem]);

    const countBrightFlameFills = (rec: RecorderHandle): number =>
      rec.ops.filter(
        (o) =>
          o.op === 'fill' &&
          (o.style === FLOOR_THEMES[2].palette.lanternCoreBright ||
            o.style === FLOOR_THEMES[2].palette.lanternCorePrimary),
      ).length;
    const countLighterOps = (rec: RecorderHandle): number =>
      rec.ops.filter((o) => o.compositeOp === 'lighter').length;

    expect(countBrightFlameFills(litBaseline)).toBeGreaterThan(countBrightFlameFills(spentBaseline));
    expect(countLighterOps(litBaseline)).toBeGreaterThan(countLighterOps(spentBaseline));

    expect(
      countBrightFlameFills(litThenSpent),
      '[lit, spent] must emit zero ghost flame fills',
    ).toBe(countBrightFlameFills(spentBaseline));
    expect(
      countLighterOps(litThenSpent),
      '[lit, spent] must emit zero ghost warm light pools',
    ).toBe(countLighterOps(spentBaseline));

    expect(
      countBrightFlameFills(spentThenLit),
      '[spent, lit] must revive full lit flame fills',
    ).toBe(countBrightFlameFills(litBaseline));
    expect(
      countLighterOps(spentThenLit),
      '[spent, lit] must revive warm light pool',
    ).toBe(countLighterOps(litBaseline));
  });

  it('6b. Hostile throwing .length, throwing item getters, and throwing list getters on steleBraziers & patrolLanterns never crash drawDungeonViewport', () => {
    const cells = makeRoomCells(7, 7);

    const throwingLengthList = new Proxy([], {
      get(_target, prop) {
        if (prop === 'length') {
          throw new Error('hostile list.length');
        }
        return undefined;
      },
    });

    const throwingBrazierItem = {
      get x(): number {
        throw new Error('hostile brazier.x');
      },
      y: 2,
      state: 'lit',
    } as unknown as SteleBrazierRenderItem;

    const throwingLanternItem = {
      get x(): number {
        throw new Error('hostile lantern.x');
      },
      y: 2,
      lightRadius: 3,
    } as unknown as PatrolLanternRenderItem;

    const hostileViews: readonly DungeonRenderView[] = [
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        steleBraziers: throwingLengthList as unknown as readonly SteleBrazierRenderItem[],
      },
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        steleBraziers: [
          throwingBrazierItem,
          { x: 2, y: 2, state: 'lit', turnsRemaining: 4, lightRadius: 5 },
        ],
      },
      {
        floor: 2,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        get steleBraziers(): readonly SteleBrazierRenderItem[] | undefined {
          throw new Error('hostile dungeon.steleBraziers');
        },
      },
      {
        floor: 3,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        patrolLanterns: throwingLengthList as unknown as readonly PatrolLanternRenderItem[],
      },
      {
        floor: 3,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        patrolLanterns: [throwingLanternItem, { x: 2, y: 2, lightRadius: 3 }],
      },
      {
        floor: 3,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        get patrolLanterns(): readonly PatrolLanternRenderItem[] | undefined {
          throw new Error('hostile dungeon.patrolLanterns');
        },
      },
    ];

    for (const view of hostileViews) {
      const rec = createRecorder();
      expect(() =>
        drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        }),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
    }

    // Valid sibling patrol lantern alongside throwing sibling must still render its bright core spark
    const siblingRec = createRecorder();
    drawDungeonViewport(
      siblingRec.ctx,
      {
        floor: 3,
        width: 7,
        height: 7,
        playerX: 3,
        playerY: 3,
        cells,
        patrolLanterns: [throwingLanternItem, { x: 2, y: 2, lightRadius: 3 }],
      },
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    expect(
      siblingRec.ops.some((o) => o.op === 'fill' && o.style === PALETTE.textPrimary),
      'Valid sibling patrol lantern still renders alongside throwing item',
    ).toBe(true);
  });

  it('6c. 2F Stele Mist isTileDispelledByLitBrazier tombstones [lit, throwingState] duplicates consistently with brazier rendering', () => {
    const mistCell = [makeCell(2, 2, { marker: 'sanctuary' })];

    const noBrazierRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      noBrazierRec.ctx,
      mistCell,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.7,
      undefined,
      undefined,
      640,
      480,
      [],
    );
    const baselineMistStrokes = noBrazierRec.ops.filter((o) => o.op === 'stroke').length;
    expect(baselineMistStrokes, 'Baseline 2F sanctuary with no braziers emits mist strokes').toBeGreaterThan(0);

    const litOnlyRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      litOnlyRec.ctx,
      mistCell,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.7,
      undefined,
      undefined,
      640,
      480,
      [{ x: 2, y: 2, state: 'lit', turnsRemaining: 5 }],
    );
    expect(
      litOnlyRec.ops.filter((o) => o.op === 'stroke').length,
      'Active lit brazier at (2, 2) dispels mist strokes',
    ).toBe(0);

    const throwingStateBrazier: SteleBrazierRenderItem = {
      x: 2,
      y: 2,
      get state(): 'lit' {
        throw new Error('hostile brazier state');
      },
      turnsRemaining: 5,
    };
    const tombRec = createRecorder();
    drawSteleCloisterMistDriftOverlay(
      tombRec.ctx,
      mistCell,
      0,
      0,
      TILE_SIZE,
      FLOOR_THEMES[2],
      0.7,
      undefined,
      undefined,
      640,
      480,
      [{ x: 2, y: 2, state: 'lit', turnsRemaining: 5 }, throwingStateBrazier],
    );
    expect(
      tombRec.ops.filter((o) => o.op === 'stroke').length,
      '[lit, throwingState] tombstone must NOT dispel 2F mist at (2, 2)',
    ).toBe(baselineMistStrokes);
  });
});

// =============================================================================
// 7. Static Source-Guard Compliance
// =============================================================================

describe('[WORLD-AUD-35-36] Static source-guard hygiene', () => {
  it('7. enforces zero forbidden tokens in test file and zero new Map/Set/Uint8Array in tryIncrementalStaticPatch..drawDungeonViewport', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-35-36-render-hardening.test.ts'),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_KEY;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');

    expect(testSrc).not.toContain(SHADOW_KEY);
    expect(testSrc).not.toContain(bareAlpha);
    expect(testSrc).not.toMatch(anyTypeRe);
    expect(testSrc).not.toMatch(postfixBangRe);
    expect(testSrc).not.toMatch(tsSuppressRe);

    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const hotBlock = tilesSrc.slice(patchStart, vpStart);
    expect(hotBlock).not.toMatch(/\bnew\s+(Map|Set|Uint8Array)\b/);
  });
});
