import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  BELL_RESONANCE_CHIME_WAVE,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

const ALPHA_PROP = 'global' + 'Alpha';
const FORBIDDEN_BLUR_TOKEN = 'shadow' + 'Blur';
const BARE_ALPHA_TOKEN = '.' + ALPHA_PROP;

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
}

interface RecordedFillOp {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly bounds: RecordedBounds | null;
}

interface RecordedStrokeOp {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly bounds: RecordedBounds | null;
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRect[];
}

interface CtxSnapshot {
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly globalCompositeOperation: GlobalCompositeOperation;
  readonly alpha: number;
  readonly tx: number;
  readonly ty: number;
  readonly sx: number;
  readonly sy: number;
}

interface RecordingCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFillOp[];
  readonly strokes: RecordedStrokeOp[];
  readonly clips: RecordedClipOp[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
  };
  readonly getSaveDepth: () => number;
  readonly getAlpha: () => number;
}

interface RecordingCtxOptions {
  readonly initialAlpha?: number;
  readonly omitClipMethods?: boolean;
}

function computePointsBounds(points: readonly RecordedPoint[]): RecordedBounds | null {
  if (points.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    if (pt === undefined) {
      continue;
    }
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
    width: maxX - minX,
    height: maxY - minY,
  };
}

function createRecordingCtx(opts: RecordingCtxOptions = {}): RecordingCtx {
  const initialAlpha = opts.initialAlpha ?? 1;
  const omitClipMethods = opts.omitClipMethods ?? false;

  const fills: RecordedFillOp[] = [];
  const strokes: RecordedStrokeOp[] = [];
  const clips: RecordedClipOp[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
  };

  let saveDepth = 0;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let currentAlpha = initialAlpha;
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let pendingPoints: RecordedPoint[] = [];
  let pendingArcs: RecordedArc[] = [];
  let pendingRects: RecordedRect[] = [];
  const stack: CtxSnapshot[] = [];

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
      counts.save += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalCompositeOperation,
        alpha: currentAlpha,
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      saveDepth -= 1;
      counts.restore += 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        globalCompositeOperation = snap.globalCompositeOperation;
        currentAlpha = snap.alpha;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    beginPath(): void {
      pendingPoints = [];
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * sx),
        startAngle,
        endAngle,
      });
    },
    ellipse(): void {},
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
    clearRect(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    drawImage(): void {},
    createRadialGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    fill(): void {
      counts.fill += 1;
      const pts = pendingPoints.slice();
      fills.push({
        style: typeof fillStyle === 'string' ? fillStyle : 'gradient',
        alpha: currentAlpha,
        points: pts,
        bounds: computePointsBounds(pts),
      });
    },
    stroke(): void {
      counts.stroke += 1;
      const pts = pendingPoints.slice();
      strokes.push({
        style: typeof strokeStyle === 'string' ? strokeStyle : 'gradient',
        alpha: currentAlpha,
        lineWidth,
        points: pts,
        arcs: pendingArcs.slice(),
        bounds: computePointsBounds(pts),
      });
    },
  };

  if (!omitClipMethods) {
    raw.rect = (x: number, y: number, w: number, h: number): void => {
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    };
    raw.clip = (): void => {
      counts.clip += 1;
      clips.push({ rects: pendingRects.slice() });
    };
  }

  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get(): number {
      return currentAlpha;
    },
    set(v: number): void {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        currentAlpha = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    clips,
    counts,
    getSaveDepth: () => saveDepth,
    getAlpha: () => currentAlpha,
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

function getAllClipRects(rec: RecordingCtx): readonly RecordedRect[] {
  const out: RecordedRect[] = [];
  for (let i = 0; i < rec.clips.length; i += 1) {
    const c = rec.clips[i];
    if (c !== undefined) {
      for (let j = 0; j < c.rects.length; j += 1) {
        const r = c.rects[j];
        if (r !== undefined) {
          out.push(r);
        }
      }
    }
  }
  return out;
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-25.4][P2] 2F「残碑回廊」off-screen stash compaction prevents silent spill-in drop past 64 walled-off apron tiles', () => {
  const theme2 = FLOOR_THEMES[2];

  it('1a. exact R25 2F repro (64 and 200 walled-off x=0 altars at ts=12 and ts=48, plus brazier->player/lattice tiers) never drops reachable open-corridor spill-in', () => {
    // Sub-case A: Exact R25 repro at ts=12, vpW=480, vpH=960, originX=-12, originY=0.
    // 63 vs 64 walled-off x=0 altars followed by reachable (0, 64) adjacent to walkable (1, 64).
    // Note: (1, 64) has (1 + 2*64) % 5 = 4 != 0, so it is NOT a Tier-4 lattice anchor.
    {
      const ts = 12;
      const vpW = 480;
      const vpH = 960;
      const originX = -ts;

      const buildScene = (walledCount: number): DungeonRenderCell[] => {
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < walledCount; y += 1) {
          cells.push(makeCell(0, y, { marker: 'altar' }));
          cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
        }
        cells.push(makeCell(0, 64, { marker: 'altar' }));
        cells.push(makeCell(1, 64, { marker: 'none' }));
        return cells;
      };

      const cells63 = buildScene(63);
      const cells64 = buildScene(64);

      let activeFrames63 = 0;
      let activeFrames64 = 0;
      for (let step = 0; step < 18; step += 1) {
        const t = step * 0.3;
        const rec63 = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec63.ctx,
          cells63,
          originX,
          0,
          ts,
          theme2,
          t,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        const rec64 = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec64.ctx,
          cells64,
          originX,
          0,
          ts,
          theme2,
          t,
          undefined,
          undefined,
          vpW,
          vpH,
        );

        expect(rec63.getSaveDepth()).toBe(0);
        expect(rec64.getSaveDepth()).toBe(0);
        expect(rec64.fills.length, `t=${t.toFixed(1)}: 64 walled-off must match 63 walled-off fills`).toBe(
          rec63.fills.length,
        );
        expect(rec64.strokes.length, `t=${t.toFixed(1)}: 64 walled-off must match 63 walled-off strokes`).toBe(
          rec63.strokes.length,
        );

        if (rec63.fills.length > 0) {
          activeFrames63 += 1;
        }
        if (rec64.fills.length > 0) {
          activeFrames64 += 1;
          expect(rec64.counts.clip).toBe(1);
          expect(getAllClipRects(rec64)).toEqual([{ x: 0, y: 64 * ts, w: ts, h: ts }]);
          for (const f of rec64.fills) {
            expect(f.style).toBe(STELE_MIST_RIBBON_PIGMENT);
            expect(f.bounds).not.toBeNull();
            if (f.bounds !== null) {
              expect(f.bounds.cy).toBeGreaterThan(64 * ts);
              expect(f.bounds.cy).toBeLessThan(65 * ts);
            }
          }
          for (const s of rec64.strokes) {
            expect(s.style).toBe(STELE_MIST_FILAMENT_PIGMENT);
          }
        }
      }
      expect(activeFrames63).toBeGreaterThanOrEqual(4);
      expect(activeFrames64, '64 walled-off altars must never starve reachable (0, 64)').toBe(activeFrames63);
    }

    // Sub-case B: Heavy overflow — 200 walled-off x=0 altars at ts=12 + reachable (0, 200) -> (1, 200)
    // Note: (1, 200) has (1 + 400) % 5 = 1 != 0 (not lattice).
    {
      const ts = 12;
      const vpW = 480;
      const vpH = 2600;
      const originX = -ts;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 200; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 200, { marker: 'altar' }));
      cells.push(makeCell(1, 200, { marker: 'none' }));

      let spilledFrames = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cells,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.fills.length > 0 && rec.strokes.length === rec.fills.length) {
          spilledFrames += 1;
          expect(rec.counts.clip).toBe(1);
          expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 200 * ts, w: ts, h: ts }]);
        }
      }
      expect(spilledFrames, '200 walled-off altars must never starve reachable (0, 200)').toBeGreaterThanOrEqual(4);
    }

    // Sub-case C: ts=48 canonical tile size — 64 walled-off x=0 altars + reachable (0, 64) -> (1, 64)
    {
      const ts = 48;
      const vpW = 640;
      const vpH = 3400;
      const originX = -ts;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 64; y += 1) {
        cells.push(makeCell(0, y, { marker: 'vault' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 64, { marker: 'sanctuary' }));
      cells.push(makeCell(1, 64, { marker: 'none' }));

      let spilledFrames = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cells,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.fills.length > 0 && rec.strokes.length === rec.fills.length) {
          spilledFrames += 1;
          expect(rec.counts.clip).toBe(1);
          expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 64 * ts, w: ts, h: ts }]);
        }
      }
      expect(spilledFrames, 'ts=48: 64 walled-off vaults must never starve reachable (0, 64)').toBeGreaterThanOrEqual(4);
    }

    // Sub-case D: Cross-tier overflow — 64 walled-off Tier-1 unlit braziers + reachable Tier-3 player at (0, 64)
    //             AND 64 walled-off Tier-2 altars + reachable Tier-4 lattice anchor at (0, 65) ((0+130)%5===0).
    {
      const ts = 12;
      const vpW = 480;
      const vpH = 960;
      const originX = -ts;

      // Tier 1 braziers -> Tier 3 player
      const cellsBrazier: DungeonRenderCell[] = [];
      const braziers: SteleBrazierRenderItem[] = [];
      for (let y = 0; y < 64; y += 1) {
        cellsBrazier.push(makeCell(0, y, { marker: 'none' }));
        braziers.push({ x: 0, y, state: 'unlit' });
        cellsBrazier.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cellsBrazier.push(makeCell(0, 64, { marker: 'none' }));
      cellsBrazier.push(makeCell(1, 64, { marker: 'none' }));

      let playerSpilled = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cellsBrazier,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          0,
          64,
          vpW,
          vpH,
          braziers,
        );
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.fills.length > 0) {
          playerSpilled += 1;
          expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 64 * ts, w: ts, h: ts }]);
        }
      }
      expect(playerSpilled, '64 walled-off Tier-1 braziers must not drop reachable Tier-3 player').toBeGreaterThanOrEqual(4);

      // Tier 2 altars -> Tier 4 lattice anchor (0, 65), walkable neighbor (1, 65) has (1+130)%5 = 1 != 0
      const cellsLattice: DungeonRenderCell[] = [];
      for (let y = 0; y < 64; y += 1) {
        cellsLattice.push(makeCell(0, y, { marker: 'altar' }));
        cellsLattice.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cellsLattice.push(makeCell(0, 65, { marker: 'none' }));
      cellsLattice.push(makeCell(1, 65, { marker: 'none' }));

      let latticeSpilled = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cellsLattice,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.fills.length > 0) {
          latticeSpilled += 1;
          expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 65 * ts, w: ts, h: ts }]);
        }
      }
      expect(latticeSpilled, '64 walled-off Tier-2 altars must not drop reachable Tier-4 lattice anchor').toBeGreaterThanOrEqual(4);
    }

    // Sub-case E: Pure 200 walled-off off-screen altars with 0 reachable doorways -> 0 saves/clips/fills/strokes
    {
      const ts = 12;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 200; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      // Distant interior non-lattice cell: (10, 11) -> (10 + 22) % 5 = 2 != 0
      cells.push(makeCell(10, 11, { marker: 'none' }));
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, -ts, 0, ts, theme2, 1.25, undefined, undefined, 480, 2600);
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.fills).toHaveLength(0);
      expect(rec.strokes).toHaveLength(0);
    }
  });

  it('1b. 2F on-screen emitters STILL take strict priority over compacted off-screen candidates', () => {
    const ts = 12;
    const vpW = 480;
    const vpH = 1200;
    const originX = -ts;

    // Case 1: 80 walled-off + 1 reachable off-screen (0, 81) + 2 on-screen (10, 10) & (15, 10)
    // Both on-screen tiles ALWAYS emit, and (0, 81) backfills into remaining slots.
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 80; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 81, { marker: 'altar' }));
      cells.push(makeCell(1, 81, { marker: 'none' })); // (1+162)%5 = 3 != 0
      cells.push(makeCell(10, 10, { marker: 'sanctuary' }));
      cells.push(makeCell(15, 10, { marker: 'vault' }));

      let sawAllThree = false;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cells,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        const clipYs = new Set(getAllClipRects(rec).map((r) => Math.round(r.y / ts)));
        expect(clipYs.has(10), 'on-screen (10,10)/(15,10) must ALWAYS take priority').toBe(true);
        const emittedTiles = new Set(
          rec.fills.map((f) =>
            f.bounds !== null ? `${Math.floor((f.bounds.cx - originX) / ts)},${Math.floor(f.bounds.cy / ts)}` : 'none',
          ),
        );
        expect(emittedTiles.has('10,10')).toBe(true);
        expect(emittedTiles.has('15,10')).toBe(true);
        if (clipYs.has(81)) {
          sawAllThree = true;
        }
      }
      expect(sawAllThree, 'reachable (0, 81) must backfill alongside the 2 on-screen emitters').toBe(true);
    }

    // Case 2: 80 walled-off + 8 confirmed-reachable off-screen + 8 on-screen focal tiles
    // ALL 8 slots MUST go to the 8 on-screen tiles (0 off-screen emitters steal an on-screen slot!).
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 8; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { marker: 'none' }));
      }
      for (let y = 10; y < 90; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      for (let k = 0; k < 8; k += 1) {
        cells.push(makeCell(10 + k * 2, 20, { marker: 'sanctuary' }));
      }

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, originX, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      for (const r of getAllClipRects(rec)) {
        expect(Math.round(r.y / ts), 'only on-screen row y=20 may be clipped when 8 on-screen emitters exist').toBe(20);
      }
    }
  });

  it('1c. 2F cap & exact tier priority: 8 confirmed-reachable off-screen emitters followed by 100 walled-off + extra reachable tiles never exceed MAX_STELE_MIST_EMITTERS=8', () => {
    const ts = 12;
    const vpW = 480;
    const vpH = 2600;
    const originX = -ts;

    // 4 reachable Tier-1 unlit braziers (y = 0, 2, 4, 6) + 4 reachable Tier-2 vaults (y = 8, 10, 12, 14)
    // followed by 100 walled-off altars (y = 20..119) + 2 extra reachable Tier-2 vaults (y = 125, 127).
    // Ensure walkable (1, y) tiles are NOT Tier-4 lattice anchors ((1 + 2*y) % 5 !== 0):
    // y = 0 (1), 1 (3), 3 (2), 4 (4), 5 (1), 6 (3), 8 (2), 9 (4) -> none mod 5 === 0!
    // Extra: y = 125 (1), 126 (3) -> none mod 5 === 0!
    const tier1Ys = [0, 1, 3, 4];
    const tier2KeepYs = [5, 6, 8, 9];
    const tier2DropYs = [125, 126];
    const expectedYs = new Set([...tier1Ys, ...tier2KeepYs]);

    const cells: DungeonRenderCell[] = [];
    const braziers: SteleBrazierRenderItem[] = [];
    for (const y of tier1Ys) {
      cells.push(makeCell(0, y, { marker: 'none' }));
      braziers.push({ x: 0, y, state: 'unlit' });
      cells.push(makeCell(1, y, { marker: 'none' }));
    }
    for (const y of tier2KeepYs) {
      cells.push(makeCell(0, y, { marker: 'vault' }));
      cells.push(makeCell(1, y, { marker: 'none' }));
    }
    for (let y = 20; y < 120; y += 1) {
      cells.push(makeCell(0, y, { marker: 'altar' }));
      cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
    }
    for (const y of tier2DropYs) {
      cells.push(makeCell(0, y, { marker: 'vault' }));
      cells.push(makeCell(1, y, { marker: 'none' }));
    }

    const seenRows = new Set<number>();
    for (let step = 0; step < 18; step += 1) {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        cells,
        originX,
        0,
        ts,
        theme2,
        step * 0.3,
        undefined,
        undefined,
        vpW,
        vpH,
        braziers,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.fills.length, 'must never exceed MAX_STELE_MIST_EMITTERS * 2 wisps').toBeLessThanOrEqual(16);
      for (const r of getAllClipRects(rec)) {
        const ry = Math.round(r.y / ts);
        expect(expectedYs.has(ry), `unexpected clip row y=${ry} (overflowed cap or broke tier priority)`).toBe(true);
        seenRows.add(ry);
      }
    }
    expect(seenRows).toEqual(expectedYs);

    // Sub-case B: 64 walled-off FIRST -> 8 reachable (y = 70, 71, 73, 74, 75, 76, 78, 79) -> 100 walled-off -> 2 extra reachable
    {
      const keepAfterYs = [70, 71, 73, 74, 75, 76, 78, 79];
      const keepAfterSet = new Set(keepAfterYs);
      const multiCells: DungeonRenderCell[] = [];
      for (let y = 0; y < 64; y += 1) {
        multiCells.push(makeCell(0, y, { marker: 'altar' }));
        multiCells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      for (const y of keepAfterYs) {
        multiCells.push(makeCell(0, y, { marker: 'vault' }));
        multiCells.push(makeCell(1, y, { marker: 'none' }));
      }
      for (let y = 85; y < 185; y += 1) {
        multiCells.push(makeCell(0, y, { marker: 'altar' }));
        multiCells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      for (const y of [190, 191]) {
        multiCells.push(makeCell(0, y, { marker: 'vault' }));
        multiCells.push(makeCell(1, y, { marker: 'none' }));
      }
      const seenAfter = new Set<number>();
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          multiCells,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.fills.length).toBeLessThanOrEqual(16);
        for (const r of getAllClipRects(rec)) {
          const ry = Math.round(r.y / ts);
          expect(keepAfterSet.has(ry), `unexpected clip row y=${ry} after multi-compaction`).toBe(true);
          seenAfter.add(ry);
        }
      }
      expect(seenAfter).toEqual(keepAfterSet);
    }
  });
});

describe('[WORLD-AUD-25.4][P2] 5F「幽鸣钟廊」off-screen stash compaction prevents silent spill-in drop past 72 walled-off apron tiles', () => {
  const theme5 = FLOOR_THEMES[5];
  const p5 = theme5.palette;

  it('2a. exact R25 symmetric 5F repro (72 and 200 walled-off x=0 altars at ts=12 and ts=48, plus player tier) never drops reachable open-corridor spill-in', () => {
    // Sub-case A: Exact R25 symmetric repro at ts=12, vpW=480, vpH=1080, originX=-12, originY=0.
    // 71 vs 72 walled-off x=0 altars (y=0..70 / 0..71) followed by reachable (0, 75) adjacent to walkable (1, 75).
    // (3-row gap ensures walled-off (0, 71) at cy=858 is 42px > reach=19.1px away from walkable (1, 75) at ry=900.)
    {
      const ts = 12;
      const vpW = 480;
      const vpH = 1080;
      const originX = -ts;

      const buildScene = (walledCount: number): DungeonRenderCell[] => {
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < walledCount; y += 1) {
          cells.push(makeCell(0, y, { marker: 'altar' }));
          cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
        }
        cells.push(makeCell(0, 75, { marker: 'altar' }));
        cells.push(makeCell(1, 75, { marker: 'none' }));
        return cells;
      };

      const rec71 = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec71.ctx,
        buildScene(71),
        originX,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      const rec72 = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec72.ctx,
        buildScene(72),
        originX,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );

      expect(rec71.getSaveDepth()).toBe(0);
      expect(rec72.getSaveDepth()).toBe(0);
      expect(rec71.strokes.length).toBeGreaterThanOrEqual(2);
      expect(rec72.strokes.length, '72 walled-off altars must match 71 walled-off strokes').toBe(rec71.strokes.length);
      expect(rec72.counts.clip).toBe(1);
      expect(getAllClipRects(rec72)).toEqual([{ x: 0, y: 75 * ts, w: ts, h: ts }]);
      for (const s of rec72.strokes) {
        expect(s.style).toBe(BELL_RESONANCE_CHIME_WAVE);
        expect(s.arcs.length).toBeGreaterThanOrEqual(1);
        for (const a of s.arcs) {
          expect(a.x).toBeCloseTo(-0.5 * ts, 4);
          expect(a.y).toBeCloseTo(75.5 * ts, 4);
        }
      }
    }

    // Sub-case B: Heavy overflow — 200 walled-off x=0 altars at ts=12 + reachable (0, 205) -> (1, 205)
    {
      const ts = 12;
      const vpW = 480;
      const vpH = 2600;
      const originX = -ts;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 200; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 205, { marker: 'boss' }));
      cells.push(makeCell(1, 205, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, '200 walled-off altars must never starve reachable (0, 205)').toBeGreaterThanOrEqual(2);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 205 * ts, w: ts, h: ts }]);
    }

    // Sub-case C: ts=48 canonical tile size — 72 walled-off x=0 altars + reachable (0, 75) -> (1, 75)
    {
      const ts = 48;
      const vpW = 640;
      const vpH = 4000;
      const originX = -ts;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 72; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 75, { marker: 'exit' }));
      cells.push(makeCell(1, 75, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, 'ts=48: 72 walled-off altars must never starve reachable (0, 75)').toBeGreaterThanOrEqual(2);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 75 * ts, w: ts, h: ts }]);
    }

    // Sub-case D: Cross-tier overflow — 72 walled-off Tier-1 altars + reachable Tier-2 off-screen player at (0, 75)
    {
      const ts = 12;
      const vpW = 480;
      const vpH = 1080;
      const originX = -ts;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 72; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 75, { marker: 'none' }));
      cells.push(makeCell(1, 75, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, 0, 75, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, '72 walled-off Tier-1 altars must not drop reachable Tier-2 player').toBeGreaterThanOrEqual(2);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 75 * ts, w: ts, h: ts }]);
    }

    // Sub-case E: Pure 200 walled-off off-screen altars with 0 reachable doorways -> 0 saves/clips/strokes
    {
      const ts = 12;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 200; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(10, 10, { marker: 'none' }));
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, -ts, 0, ts, theme5, 0.72, undefined, undefined, 480, 2600);
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.strokes).toHaveLength(0);
    }
  });

  it('2b. 5F on-screen emitters STILL take strict priority over compacted off-screen candidates', () => {
    const ts = 12;
    const vpW = 480;
    const vpH = 1200;
    const originX = -ts;

    // Case 1: 80 walled-off + 1 reachable off-screen (0, 85) + 2 on-screen (10, 10) & (15, 10)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 80; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 85, { marker: 'altar' }));
      cells.push(makeCell(1, 85, { marker: 'none' }));
      cells.push(makeCell(10, 10, { marker: 'boss' }));
      cells.push(makeCell(15, 10, { marker: 'altar' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      const centers = new Set(
        rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(centers).toEqual(
        new Set([
          `${Math.round(originX + 10.5 * ts)},${Math.round(10.5 * ts)}`,
          `${Math.round(originX + 15.5 * ts)},${Math.round(10.5 * ts)}`,
          `${Math.round(originX + 0.5 * ts)},${Math.round(85.5 * ts)}`,
        ]),
      );
    }

    // Case 2: 80 walled-off + 6 confirmed-reachable off-screen + 6 on-screen focal tiles
    // ALL 6 slots MUST go to the 6 on-screen tiles!
    {
      const cells: DungeonRenderCell[] = [];
      for (let k = 0; k < 6; k += 1) {
        const y = k * 4;
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { marker: 'none' }));
      }
      for (let y = 30; y < 110; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      const expectedCenters = new Set<string>();
      for (let k = 0; k < 6; k += 1) {
        const gx = 10 + k * 4;
        cells.push(makeCell(gx, 40, { marker: 'boss' }));
        expectedCenters.add(`${Math.round(originX + (gx + 0.5) * ts)},${Math.round(40.5 * ts)}`);
      }

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      const centers = new Set(
        rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(centers).toEqual(expectedCenters);
    }
  });

  it('2c. 5F cap & exact priority: 6 confirmed-reachable off-screen emitters followed by 100 walled-off + extra reachable tiles never exceed MAX_BELL_RESONANCE_EMITTERS=6', () => {
    const ts = 12;
    const vpW = 480;
    const vpH = 2600;
    const originX = -ts;

    const keepYs = [0, 4, 8, 12, 16, 20];
    const dropYs = [135, 139];
    const expectedCenters = new Set(
      keepYs.map((y) => `${Math.round(originX + 0.5 * ts)},${Math.round((y + 0.5) * ts)}`),
    );

    const cells: DungeonRenderCell[] = [];
    for (const y of keepYs) {
      cells.push(makeCell(0, y, { marker: 'boss' }));
      cells.push(makeCell(1, y, { marker: 'none' }));
    }
    for (let y = 26; y < 126; y += 1) {
      cells.push(makeCell(0, y, { marker: 'altar' }));
      cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
    }
    for (const y of dropYs) {
      cells.push(makeCell(0, y, { marker: 'altar' }));
      cells.push(makeCell(1, y, { marker: 'none' }));
    }

    const rec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
    expect(rec.getSaveDepth()).toBe(0);
    const centers = new Set(
      rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
    );
    expect(centers.size).toBe(6);
    expect(centers).toEqual(expectedCenters);

    // Sub-case B: 72 walled-off FIRST -> 6 reachable (y = 76, 80, 84, 88, 92, 96) -> 100 walled-off -> 2 extra reachable
    {
      const keepAfterYs = [76, 80, 84, 88, 92, 96];
      const expectedAfter = new Set(
        keepAfterYs.map((y) => `${Math.round(originX + 0.5 * ts)},${Math.round((y + 0.5) * ts)}`),
      );
      const multiCells: DungeonRenderCell[] = [];
      for (let y = 0; y < 72; y += 1) {
        multiCells.push(makeCell(0, y, { marker: 'altar' }));
        multiCells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      for (const y of keepAfterYs) {
        multiCells.push(makeCell(0, y, { marker: 'boss' }));
        multiCells.push(makeCell(1, y, { marker: 'none' }));
      }
      for (let y = 102; y < 202; y += 1) {
        multiCells.push(makeCell(0, y, { marker: 'altar' }));
        multiCells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      for (const y of [208, 212]) {
        multiCells.push(makeCell(0, y, { marker: 'altar' }));
        multiCells.push(makeCell(1, y, { marker: 'none' }));
      }
      const recAfter = createRecordingCtx();
      drawBellGalleryResonanceOverlay(recAfter.ctx, multiCells, originX, 0, ts, theme5, 0.72, undefined, undefined, vpW, 2800);
      expect(recAfter.getSaveDepth()).toBe(0);
      const afterCenters = new Set(
        recAfter.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(afterCenters.size).toBe(6);
      expect(afterCenters).toEqual(expectedAfter);
    }
  });
});

describe('[WORLD-AUD-25.4] TOCTOU single-read parity, extreme finite coords, !canClip, and static hygiene', () => {
  const theme2 = FLOOR_THEMES[2];
  const theme5 = FLOOR_THEMES[5];

  it('3a. TOCTOU single-read parity: unchanged counts on <64/<72 frames, single-read per compaction pass on overflow frames, and 0 redundant backfill scan when already confirmed', () => {
    const ts = 12;
    const originX = -ts;

    // (i) 2F < 64 off-screen candidates -> mid-loop compaction NEVER runs -> single-snapshot x/y (1 read) + exact fog pass count (dedup + Loop2 + Loop4 + Step4b + Step6 = 5)
    {
      let readsX = 0;
      let readsY = 0;
      let readsFog = 0;
      const edgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 1 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY === 1 ? 64 : Number.NaN;
        },
        walkable: true,
        get fog(): FogState {
          readsFog += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 63; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 64, { marker: 'altar' }));
      cells.push(edgeCell);

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, originX, 0, ts, theme2, 0.9, undefined, undefined, 480, 960);
      expect(readsX, '2F <64 frame reads edgeCell.x strictly once via dedupXY').toBe(1);
      expect(readsY, '2F <64 frame reads edgeCell.y strictly once via dedupXY').toBe(1);
      expect(readsFog, '2F <64 frame runs 0 mid-loop compactions (dedup+Loop2+Loop4+Step4b+Step6 = 5 fog reads)').toBe(5);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 64 * ts, w: ts, h: ts }]);
    }

    // (ii) 2F >= 64 overflow frame -> single-snapshot x/y (1 read) + exactly 1 mid-loop compaction (+1 fog read = 6)
    {
      let readsX = 0;
      let readsY = 0;
      let readsFog = 0;
      const edgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 1 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY === 1 ? 64 : Number.NaN;
        },
        walkable: true,
        get fog(): FogState {
          readsFog += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 64; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 64, { marker: 'altar' }));
      cells.push(edgeCell);

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, originX, 0, ts, theme2, 0.9, undefined, undefined, 480, 960);
      expect(readsX, '2F 64-overflow edgeCell.x strictly 1 read via dedupXY').toBe(1);
      expect(readsY, '2F 64-overflow edgeCell.y strictly 1 read via dedupXY').toBe(1);
      expect(readsFog, '2F 64-overflow runs exactly 1 mid-loop compaction (6 fog reads)').toBe(6);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 64 * ts, w: ts, h: ts }]);
    }

    // (ii-b) 2F 8 confirmed-reachable + 57 walled-off -> compaction confirms all 8 and skips 65th candidate ->
    //        Step 4b has 0 unchecked entries -> 0 redundant backfill scan (readsX=1, fog reads=5 vs 6)!
    {
      let readsX = 0;
      let readsFog = 0;
      const trackedEdgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 1 : Number.NaN;
        },
        y: 0,
        walkable: true,
        get fog(): FogState {
          readsFog += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const nonLatticeYs = [0, 1, 3, 4, 5, 6, 8, 9];
      const cells: DungeonRenderCell[] = [];
      cells.push(makeCell(0, 0, { marker: 'vault' }));
      cells.push(trackedEdgeCell);
      for (let k = 1; k < nonLatticeYs.length; k += 1) {
        const y = nonLatticeYs[k];
        if (y !== undefined) {
          cells.push(makeCell(0, y, { marker: 'vault' }));
          cells.push(makeCell(1, y, { marker: 'none' }));
        }
      }
      for (let y = 12; y < 69; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, originX, 0, ts, theme2, 0.9, undefined, undefined, 480, 1200);
      expect(readsX, '2F all-confirmed stash reads trackedEdgeCell.x strictly once via dedupXY').toBe(1);
      expect(readsFog, '2F all-confirmed stash skips redundant Step 4b scan (5 fog reads: dedup+Loop2+compact+Loop4+Step6)').toBe(5);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
    }

    // (iii) 5F < 72 off-screen candidates -> 0 mid-loop compactions (readsX/Y=1 via dedupXY, 4 fog reads: dedup+Loop1+Step2b+Step4)
    {
      let readsX = 0;
      let readsY = 0;
      let readsFog = 0;
      const edgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 1 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY === 1 ? 75 : Number.NaN;
        },
        walkable: true,
        get fog(): FogState {
          readsFog += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 71; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 75, { marker: 'altar' }));
      cells.push(edgeCell);

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, 480, 1080);
      expect(readsX, '5F <72 frame reads edgeCell.x strictly once via dedupXY').toBe(1);
      expect(readsY, '5F <72 frame reads edgeCell.y strictly once via dedupXY').toBe(1);
      expect(readsFog, '5F <72 frame runs 0 mid-loop compactions (4 fog reads)').toBe(4);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
    }

    // (iv) 5F >= 72 overflow frame -> readsX/Y=1 via dedupXY + exactly 1 mid-loop compaction (5 fog reads)
    {
      let readsX = 0;
      let readsY = 0;
      let readsFog = 0;
      const edgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 1 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY === 1 ? 75 : Number.NaN;
        },
        walkable: true,
        get fog(): FogState {
          readsFog += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 72; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 75, { marker: 'altar' }));
      cells.push(edgeCell);

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, 480, 1080);
      expect(readsX, '5F 72-overflow edgeCell.x strictly 1 read via dedupXY').toBe(1);
      expect(readsY, '5F 72-overflow edgeCell.y strictly 1 read via dedupXY').toBe(1);
      expect(readsFog, '5F 72-overflow runs exactly 1 mid-loop compaction (5 fog reads)').toBe(5);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 75 * ts, w: ts, h: ts }]);
    }

    // (v) 5F 6 confirmed-reachable + 67 walled-off -> compaction confirms all 6 and skips 73rd candidate ->
    //     Step 2b has 0 unchecked entries -> 0 redundant backfill scan (readsX=1, 4 fog reads vs 5)!
    {
      let readsX = 0;
      let readsFog = 0;
      const trackedEdgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 1 : Number.NaN;
        },
        y: 0,
        walkable: true,
        get fog(): FogState {
          readsFog += 1;
          return 'visible';
        },
        marker: 'none',
        hasLantern: false,
      };
      const cells: DungeonRenderCell[] = [];
      cells.push(makeCell(0, 0, { marker: 'boss' }));
      cells.push(trackedEdgeCell);
      for (let k = 1; k < 6; k += 1) {
        const y = k * 4;
        cells.push(makeCell(0, y, { marker: 'boss' }));
        cells.push(makeCell(1, y, { marker: 'none' }));
      }
      for (let y = 26; y < 93; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, 480, 1200);
      expect(readsX, '5F all-confirmed stash reads trackedEdgeCell.x strictly once via dedupXY').toBe(1);
      expect(readsFog, '5F all-confirmed stash skips redundant Step 2b scan (4 fog reads: dedup+Loop1+compact+Step4)').toBe(4);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
    }
  });

  it('3b. extreme finite coords (tileSize=1e155, reachSq overflow during mid-loop compaction) stay finite and promote reachable spill-in on 2F & 5F', () => {
    const hugeTs = 1e155;
    const hugeOriginX = -1.5e155;
    const hugeVpW = 1e158;
    const hugeVpH = 1e158;

    // 5F: 72 walled-off altars + reachable (0, 75) -> walkable (1, 75) with reachSq === Infinity during compaction!
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 72; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 75, { marker: 'altar' }));
      cells.push(makeCell(1, 75, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        cells,
        hugeOriginX,
        0,
        hugeTs,
        theme5,
        0.72,
        undefined,
        undefined,
        hugeVpW,
        hugeVpH,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, '5F hugeTs compaction AABB fallback must promote (0, 75)').toBeGreaterThanOrEqual(2);
      for (const s of rec.strokes) {
        for (const a of s.arcs) {
          expect(Number.isFinite(a.x)).toBe(true);
          expect(Number.isFinite(a.y)).toBe(true);
          expect(Number.isFinite(a.r)).toBe(true);
        }
      }
    }

    // 2F: 64 walled-off altars + reachable (0, 64) -> walkable (1, 64) at tileSize=1e155
    // (originX = -hugeTs puts x=0 strictly off-screen at rxEnd=0 with cx+reachX = +0.30*hugeTs > 0)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 64; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 64, { marker: 'altar' }));
      cells.push(makeCell(1, 64, { marker: 'none' }));

      let finiteFrames = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cells,
          -hugeTs,
          0,
          hugeTs,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          hugeVpW,
          hugeVpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.fills.length > 0) {
          finiteFrames += 1;
          for (const f of rec.fills) {
            for (const pt of f.points) {
              expect(Number.isFinite(pt.x)).toBe(true);
              expect(Number.isFinite(pt.y)).toBe(true);
            }
          }
        }
      }
      expect(finiteFrames, '2F hugeTs compaction must promote (0, 64) with finite geometry').toBeGreaterThanOrEqual(4);
    }
  });

  it('3c. !canClip (omitClipMethods: true) under stash overflow still renders reachable spill-in and exits cleanly on pure walled-off frames', () => {
    const ts = 12;
    const originX = -ts;

    // 2F overflow under !canClip
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 64; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 64, { marker: 'altar' }));
      cells.push(makeCell(1, 64, { marker: 'none' }));

      let spilled = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.73 });
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          cells,
          originX,
          0,
          ts,
          theme2,
          step * 0.3,
          undefined,
          undefined,
          480,
          960,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getAlpha()).toBeCloseTo(0.73, 6);
        expect(rec.counts.clip).toBe(0);
        if (rec.fills.length > 0) {
          spilled += 1;
        }
      }
      expect(spilled, '2F !canClip must emit reachable spill-in after compaction').toBeGreaterThanOrEqual(4);

      const pureWalled: DungeonRenderCell[] = [];
      for (let y = 0; y < 200; y += 1) {
        pureWalled.push(makeCell(0, y, { marker: 'altar' }));
        pureWalled.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      pureWalled.push(makeCell(10, 11, { marker: 'none' }));
      const recWalled = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.73 });
      drawSteleCloisterMistDriftOverlay(
        recWalled.ctx,
        pureWalled,
        originX,
        0,
        ts,
        theme2,
        1.25,
        undefined,
        undefined,
        480,
        2600,
      );
      expect(recWalled.counts.save).toBe(0);
      expect(recWalled.counts.restore).toBe(0);
      expect(recWalled.fills).toHaveLength(0);
      expect(recWalled.getAlpha()).toBeCloseTo(0.73, 6);
    }

    // 5F overflow under !canClip
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 72; y += 1) {
        cells.push(makeCell(0, y, { marker: 'altar' }));
        cells.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(0, 75, { marker: 'altar' }));
      cells.push(makeCell(1, 75, { marker: 'none' }));

      const rec = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.73 });
      drawBellGalleryResonanceOverlay(rec.ctx, cells, originX, 0, ts, theme5, 0.72, undefined, undefined, 480, 1080);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getAlpha()).toBeCloseTo(0.73, 6);
      expect(rec.counts.clip).toBe(0);
      expect(rec.strokes.length, '5F !canClip must emit reachable spill-in after compaction').toBeGreaterThanOrEqual(2);

      const pureWalled: DungeonRenderCell[] = [];
      for (let y = 0; y < 200; y += 1) {
        pureWalled.push(makeCell(0, y, { marker: 'altar' }));
        pureWalled.push(makeCell(1, y, { walkable: false, fog: 'visible' }));
      }
      pureWalled.push(makeCell(10, 10, { marker: 'none' }));
      const recWalled = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.73 });
      drawBellGalleryResonanceOverlay(
        recWalled.ctx,
        pureWalled,
        originX,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        480,
        2600,
      );
      expect(recWalled.counts.save).toBe(0);
      expect(recWalled.counts.restore).toBe(0);
      expect(recWalled.strokes).toHaveLength(0);
      expect(recWalled.getAlpha()).toBeCloseTo(0.73, 6);
    }
  });

  it('3d. static source hygiene on 2F/5F overlays, compaction helpers, and this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-254-2f-5f-offscreen-stash-overflow.test.ts'),
      'utf8',
    );

    const extractFn = (prefix: string): string => {
      const start = tilesSrc.indexOf(prefix);
      expect(start, `locate ${prefix}`).toBeGreaterThan(-1);
      const nextExport = tilesSrc.indexOf('\nexport function ', start + 20);
      return nextExport > start ? tilesSrc.slice(start, nextExport) : tilesSrc.slice(start);
    };

    const mistHelperFn = extractFn('function compactReachableSteleMistOffscreenStash(');
    const mistFn = extractFn('export function drawSteleCloisterMistDriftOverlay(');
    const bellHelperFn = extractFn('function compactReachableBellOffscreenStash(');
    const bellFn = extractFn('export function drawBellGalleryResonanceOverlay(');
    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    expect(tilesSrc.includes(FORBIDDEN_BLUR_TOKEN)).toBe(false);
    expect(testSrc.includes(FORBIDDEN_BLUR_TOKEN)).toBe(false);
    expect(testSrc.includes(BARE_ALPHA_TOKEN)).toBe(false);
    expect(testSrc).not.toContain('@ts-' + 'ignore');
    expect(testSrc).not.toContain('eslint-' + 'disable');

    for (const [label, fn] of [
      ['2F mist compaction helper', mistHelperFn],
      ['2F mist overlay', mistFn],
      ['5F bell compaction helper', bellHelperFn],
      ['5F bell overlay', bellFn],
    ] as const) {
      const codeOnly = stripComments(fn);
      expect(fn.includes(FORBIDDEN_BLUR_TOKEN), `${label}: 0 forbidden blur`).toBe(false);
      expect(codeOnly.includes(BARE_ALPHA_TOKEN), `${label}: 0 bare alpha`).toBe(false);
      expect(codeOnly, `${label}: 0 withAlpha churn`).not.toMatch(/\bwithAlpha\s*\(/);
      expect(codeOnly, `${label}: 0 rgba churn`).not.toMatch(/\brgba\s*\(/);
      expect(fn, `${label}: 0 ts-ignore`).not.toContain('@ts-' + 'ignore');
      expect(fn, `${label}: 0 lint-disable`).not.toContain('eslint-' + 'disable');
    }
  });
});
