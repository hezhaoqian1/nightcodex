import { describe, expect, it } from 'vitest';

import type { FogState, RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import {
  drawSealCourtAmbientOverlay,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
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
}

interface RecordedPaintOp {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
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
  readonly alpha: number;
}

interface RecordingCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedPaintOp[];
  readonly strokes: RecordedPaintOp[];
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

const ALPHA_PROP = 'global' + 'Alpha';

function computeBounds(points: readonly RecordedPoint[]): RecordedBounds | null {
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
  };
}

function rectOverlapArea(a: RecordedRect, b: RecordedRect): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

function createRecordingCtx(initialAlpha = 1): RecordingCtx {
  const fills: RecordedPaintOp[] = [];
  const strokes: RecordedPaintOp[] = [];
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
  let currentAlpha = initialAlpha;
  let pendingPoints: RecordedPoint[] = [];
  let pendingRects: RecordedRect[] = [];
  const stack: CtxSnapshot[] = [];

  const raw: Record<string, unknown> = {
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
    save(): void {
      saveDepth += 1;
      counts.save += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        alpha: currentAlpha,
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
        currentAlpha = snap.alpha;
      }
    },
    beginPath(): void {
      pendingPoints = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      pendingPoints.push({ x, y });
    },
    lineTo(x: number, y: number): void {
      pendingPoints.push({ x, y });
    },
    rect(x: number, y: number, w: number, h: number): void {
      pendingRects.push({ x, y, w, h });
    },
    clip(): void {
      counts.clip += 1;
      clips.push({ rects: pendingRects.slice() });
    },
    setLineDash(): void {},
    fillRect(): void {},
    fill(): void {
      counts.fill += 1;
      const pts = pendingPoints.slice();
      fills.push({
        style: typeof fillStyle === 'string' ? fillStyle : String(fillStyle),
        alpha: currentAlpha,
        points: pts,
        bounds: computeBounds(pts),
      });
    },
    stroke(): void {
      counts.stroke += 1;
      const pts = pendingPoints.slice();
      strokes.push({
        style: typeof strokeStyle === 'string' ? strokeStyle : String(strokeStyle),
        alpha: currentAlpha,
        points: pts,
        bounds: computeBounds(pts),
      });
    },
  };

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

describe('[WORLD-AUD-19.1][P2] 2F「残碑回廊」活跃点燃引雾灯裁剪隔离与 TOCTOU 防护', () => {
  const theme2 = FLOOR_THEMES[2];

  it('1a. excludes active lit Stele Mist-Brazier tile (5,3) from ctx.clip() across all 54 frames (t = 0..5.3s) with 0px^2 overlap on [160,192]x[96,128]', () => {
    const ts = 32;
    const cells: readonly DungeonRenderCell[] = [
      makeCell(4, 3),
      makeCell(5, 3),
      makeCell(6, 3),
    ];
    const litBox: RecordedRect = { x: 5 * ts, y: 3 * ts, w: ts, h: ts }; // [160, 192] x [96, 128]
    const activeLitBraziers: readonly SteleBrazierRenderItem[] = [
      { x: 5, y: 3, state: 'lit', turnsRemaining: 5 },
    ];

    let framesWithClipOverlap = 0;
    let framesWithClippedMistOverlap = 0;
    let framesWithRenderedMist = 0;

    for (let s = 0; s < 54; s += 1) {
      const t = s * 0.1;
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        cells,
        0,
        0,
        ts,
        theme2,
        t,
        4,
        3,
        640,
        360,
        activeLitBraziers,
      );
      expect(rec.getSaveDepth(), `frame s=${s} balanced save/restore`).toBe(0);

      const clipRects = getAllClipRects(rec);
      if (rec.fills.length > 0 || rec.strokes.length > 0) {
        framesWithRenderedMist += 1;
        expect(rec.counts.clip, `frame s=${s} must establish clip`).toBe(1);
      }

      let frameClipOverlap = 0;
      for (const r of clipRects) {
        frameClipOverlap += rectOverlapArea(r, litBox);
      }
      if (frameClipOverlap > 0) {
        framesWithClipOverlap += 1;
      }

      // Intersect every emitted mist ribbon bbox with the active clip union AND litBox [160,192]x[96,128]
      let frameClippedMistOverlap = 0;
      for (const op of [...rec.fills, ...rec.strokes]) {
        if (op.bounds === null) {
          continue;
        }
        const opRect: RecordedRect = {
          x: op.bounds.minX,
          y: op.bounds.minY,
          w: Math.max(0, op.bounds.maxX - op.bounds.minX),
          h: Math.max(0, op.bounds.maxY - op.bounds.minY),
        };
        for (const clipR of clipRects) {
          const ix0 = Math.max(opRect.x, clipR.x);
          const iy0 = Math.max(opRect.y, clipR.y);
          const ix1 = Math.min(opRect.x + opRect.w, clipR.x + clipR.w);
          const iy1 = Math.min(opRect.y + opRect.h, clipR.y + clipR.h);
          if (ix1 > ix0 && iy1 > iy0) {
            frameClippedMistOverlap += rectOverlapArea(
              { x: ix0, y: iy0, w: ix1 - ix0, h: iy1 - iy0 },
              litBox,
            );
          }
        }
      }
      if (frameClippedMistOverlap > 0) {
        framesWithClippedMistOverlap += 1;
      }
      expect(frameClipOverlap, `frame s=${s} (t=${t.toFixed(1)}): 0 clip area on lit brazier (5,3)`).toBe(0);
      expect(
        frameClippedMistOverlap,
        `frame s=${s} (t=${t.toFixed(1)}): 0 clipped mist intrusion on lit brazier (5,3)`,
      ).toBe(0);
    }

    expect(framesWithRenderedMist).toBeGreaterThanOrEqual(40);
    expect(framesWithClipOverlap).toBe(0);
    expect(framesWithClippedMistOverlap).toBe(0);

    // Active 'lit' with turnsRemaining omitted (undefined) is also dispelled and excluded from clip;
    // when emitters flank both sides ((4,3) player & (6,3) altar), clip splits cleanly into two 32px rects.
    const flankedCells: readonly DungeonRenderCell[] = [
      makeCell(4, 3),
      makeCell(5, 3),
      makeCell(6, 3, { marker: 'altar' }),
    ];
    const undefLitRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      undefLitRec.ctx,
      flankedCells,
      0,
      0,
      ts,
      theme2,
      1.3,
      4,
      3,
      640,
      360,
      [{ x: 5, y: 3, state: 'lit' }],
    );
    expect(undefLitRec.getSaveDepth()).toBe(0);
    expect(undefLitRec.counts.clip).toBe(1);
    const flankedClipRects = getAllClipRects(undefLitRec);
    expect(flankedClipRects).toEqual([
      { x: 128, y: 96, w: 32, h: 32 },
      { x: 192, y: 96, w: 32, h: 32 },
    ]);
    for (const r of flankedClipRects) {
      expect(rectOverlapArea(r, litBox)).toBe(0);
    }

    // If the only on-screen cell hit by an off-screen adjacent emitter is an active lit brazier,
    // Step 6 produces 0 clip cells and exits BEFORE ctx.save()/ctx.clip().
    const onlyLitOnScreenRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      onlyLitOnScreenRec.ctx,
      [makeCell(4, 3), makeCell(5, 3)],
      -5 * ts,
      0,
      ts,
      theme2,
      1.3,
      4,
      3,
      640,
      360,
      activeLitBraziers,
    );
    expect(onlyLitOnScreenRec.counts.save).toBe(0);
    expect(onlyLitOnScreenRec.counts.clip).toBe(0);
    expect(onlyLitOnScreenRec.fills).toHaveLength(0);
    expect(onlyLitOnScreenRec.strokes).toHaveLength(0);
  });

  it('1b. preserves clip inclusion and smooth neighbor mist transition for unlit, spent, and expired lit braziers (turnsRemaining = 0 / 0.5 / -1 / NaN / Infinity)', () => {
    const ts = 32;
    const litBox: RecordedRect = { x: 5 * ts, y: 3 * ts, w: ts, h: ts };

    const inactiveCases: readonly {
      readonly label: string;
      readonly brazier: SteleBrazierRenderItem;
    }[] = [
      { label: 'unlit', brazier: { x: 5, y: 3, state: 'unlit' } },
      { label: 'spent', brazier: { x: 5, y: 3, state: 'spent' } },
      { label: 'expired lit (turnsRemaining=0)', brazier: { x: 5, y: 3, state: 'lit', turnsRemaining: 0 } },
      { label: 'expired lit (turnsRemaining=0.5)', brazier: { x: 5, y: 3, state: 'lit', turnsRemaining: 0.5 } },
      { label: 'expired lit (turnsRemaining=-1)', brazier: { x: 5, y: 3, state: 'lit', turnsRemaining: -1 } },
      { label: 'expired lit (turnsRemaining=NaN)', brazier: { x: 5, y: 3, state: 'lit', turnsRemaining: Number.NaN } },
      {
        label: 'expired lit (turnsRemaining=Infinity)',
        brazier: { x: 5, y: 3, state: 'lit', turnsRemaining: Number.POSITIVE_INFINITY },
      },
      {
        label: 'expired lit (turnsRemaining=-Infinity)',
        brazier: { x: 5, y: 3, state: 'lit', turnsRemaining: Number.NEGATIVE_INFINITY },
      },
    ];

    // Part (i): direct row (4,3)/(5,3)/(6,3) with player at (4,3)
    const directCells: readonly DungeonRenderCell[] = [
      makeCell(4, 3),
      makeCell(5, 3),
      makeCell(6, 3),
    ];
    for (const c of inactiveCases) {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        directCells,
        0,
        0,
        ts,
        theme2,
        1.3,
        4,
        3,
        640,
        360,
        [c.brazier],
      );
      expect(rec.getSaveDepth(), `${c.label}: balanced save/restore`).toBe(0);
      expect(rec.counts.clip, `${c.label}: clip emitted`).toBe(1);
      const rects = getAllClipRects(rec);
      const overlap = rects.reduce((acc, r) => acc + rectOverlapArea(r, litBox), 0);
      expect(overlap, `${c.label}: (5,3) must remain in clip region`).toBeCloseTo(ts * ts, 4);
      // Merged run includes both (4,3) and (5,3) -> w >= 64px
      expect(rects.some((r) => r.y === 3 * ts && r.w >= ts * 2), `${c.label}: merges across (4,3)-(5,3)`).toBe(true);
    }

    // Part (ii): saturate 8 emitters with (4,3) + 7 distant unlit braziers BEFORE (5,3),
    // so (5,3) is NOT itself an emitter — verifying purely neighbor mist transition from (4,3) into (5,3)!
    const neighborCells: readonly DungeonRenderCell[] = [
      makeCell(4, 3),
      makeCell(5, 3),
      makeCell(6, 3),
      makeCell(1, 6),
      makeCell(2, 6),
      makeCell(3, 6),
      makeCell(4, 6),
      makeCell(5, 6),
      makeCell(6, 6),
      makeCell(7, 6),
    ];
    const capFillerBraziers: readonly SteleBrazierRenderItem[] = [
      { x: 4, y: 3, state: 'unlit' },
      { x: 1, y: 6, state: 'unlit' },
      { x: 2, y: 6, state: 'unlit' },
      { x: 3, y: 6, state: 'unlit' },
      { x: 4, y: 6, state: 'unlit' },
      { x: 5, y: 6, state: 'unlit' },
      { x: 6, y: 6, state: 'unlit' },
      { x: 7, y: 6, state: 'unlit' },
    ];

    for (const c of inactiveCases) {
      let mergedNeighborFrames = 0;
      for (let s = 0; s < 54; s += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          neighborCells,
          0,
          0,
          ts,
          theme2,
          s * 0.1,
          undefined,
          undefined,
          640,
          360,
          [...capFillerBraziers, c.brazier],
        );
        const rects = getAllClipRects(rec);
        const overlap = rects.reduce((acc, r) => acc + rectOverlapArea(r, litBox), 0);
        if (overlap > 0 && rects.some((r) => r.y === 3 * ts && r.x <= 4 * ts && r.x + r.w >= 6 * ts)) {
          mergedNeighborFrames += 1;
        }
      }
      expect(
        mergedNeighborFrames,
        `${c.label}: neighbor mist from (4,3) must transition smoothly into (5,3)`,
      ).toBeGreaterThanOrEqual(20);
    }
  });

  it('1c. snapshots cell.x/cell.y strictly once in Step 6 (TOCTOU-safe) without breaking horizontal run-length merging on mixed lit/inactive rows', () => {
    const ts = 32;

    // 8 focal landmarks fill the emitter budget BEFORE indices 8 & 9, and steleBraziers has only active 'lit'
    // (skipped in Loop 1 without scanning cells), so Step 6 is the ONLY pass that reads indices 8 & 9!
    let litReadsX = 0;
    let litReadsY = 0;
    const litToctouCell: DungeonRenderCell = {
      get x(): number {
        litReadsX += 1;
        return litReadsX === 1 ? 4 : 99;
      },
      get y(): number {
        litReadsY += 1;
        return litReadsY === 1 ? 3 : 99;
      },
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };

    let bridgeReadsX = 0;
    let bridgeReadsY = 0;
    const bridgeToctouCell: DungeonRenderCell = {
      get x(): number {
        bridgeReadsX += 1;
        return bridgeReadsX === 1 ? 6 : 99;
      },
      get y(): number {
        bridgeReadsY += 1;
        return bridgeReadsY === 1 ? 3 : 99;
      },
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    };

    const mixedRowCells: readonly DungeonRenderCell[] = [
      // 8 landmark emitters filling cap before the two stateful TOCTOU cells
      makeCell(1, 3, { marker: 'altar' }),
      makeCell(2, 3, { marker: 'vault' }),
      makeCell(3, 3, { marker: 'relic' }),
      makeCell(5, 3, { marker: 'sanctuary' }),
      makeCell(7, 3, { marker: 'entrance' }),
      makeCell(1, 6, { marker: 'altar' }),
      makeCell(2, 6, { marker: 'vault' }),
      makeCell(3, 6, { marker: 'relic' }),
      // Index 8: active 'lit' brazier cell (4,3) -> must be read ONCE and excluded from clip
      litToctouCell,
      // Index 9: normal bridging cell (6,3) between emitters (5,3) & (7,3) -> read ONCE and merged into w=96!
      bridgeToctouCell,
    ];

    const rec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      rec.ctx,
      mixedRowCells,
      0,
      0,
      ts,
      theme2,
      1.3,
      undefined,
      undefined,
      640,
      360,
      [{ x: 4, y: 3, state: 'lit', turnsRemaining: 4 }],
    );

    expect(rec.getSaveDepth()).toBe(0);
    expect(litReadsX, 'Step 6 must read active-lit cell.x strictly once').toBe(1);
    expect(litReadsY, 'Step 6 must read active-lit cell.y strictly once').toBe(1);
    expect(bridgeReadsX, 'Step 6 must read bridging cell.x strictly once').toBe(1);
    expect(bridgeReadsY, 'Step 6 must read bridging cell.y strictly once').toBe(1);

    const row3Rects = getAllClipRects(rec).filter((r) => r.y === 3 * ts);
    expect(row3Rects).toEqual([
      { x: 1 * ts, y: 3 * ts, w: 3 * ts, h: ts },
      { x: 5 * ts, y: 3 * ts, w: 3 * ts, h: ts },
    ]);

    // Also verify a mixed row containing BOTH active 'lit' (4,3) AND inactive ('unlit' at (6,3), 'spent' at (2,3))
    // preserves clean split around (4,3) and full horizontal merge on both sides.
    const mixedBrazierRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      mixedBrazierRec.ctx,
      [
        makeCell(1, 3, { marker: 'altar' }),
        makeCell(2, 3),
        makeCell(3, 3, { marker: 'relic' }),
        makeCell(4, 3),
        makeCell(5, 3, { marker: 'sanctuary' }),
        makeCell(6, 3),
        makeCell(7, 3, { marker: 'entrance' }),
      ],
      0,
      0,
      ts,
      theme2,
      1.3,
      undefined,
      undefined,
      640,
      360,
      [
        { x: 2, y: 3, state: 'spent' },
        { x: 4, y: 3, state: 'lit', turnsRemaining: 3 },
        { x: 6, y: 3, state: 'unlit' },
      ],
    );
    const mixedRow3Rects = getAllClipRects(mixedBrazierRec).filter((r) => r.y === 3 * ts);
    expect(mixedRow3Rects).toEqual([
      { x: 1 * ts, y: 3 * ts, w: 3 * ts, h: ts },
      { x: 5 * ts, y: 3 * ts, w: 3 * ts, h: ts },
    ]);
  });
});

describe('[WORLD-AUD-19.2][P2] 3F「镇碑古庭」精确单格离屏预裁剪防饿死与半露格保真', () => {
  const theme3 = FLOOR_THEMES[3];

  it('2a. Scenario A: 8 off-screen altars at y=0 (ry=-48..-16) steal 0 emitter slots, allowing on-screen vault and player (5,4) to render runes and incense embers', () => {
    const ts = 32;
    const originX = 0;
    const originY = -48; // y=0 -> ry=-48, ryEnd=-16, cy=-32 (completely off-screen, yet inside old 1.4*ts=44.8 margin)
    const vpW = 640;
    const vpH = 240;

    const cells: DungeonRenderCell[] = [];
    for (let x = 1; x <= 8; x += 1) {
      cells.push(makeCell(x, 0, { marker: 'altar' }));
    }
    // On-screen vault at (3,4) (ry=80..112) and player at (5,4) (odd parity -> strictly Loop 3 player tier)
    cells.push(makeCell(3, 4, { marker: 'vault' }));
    cells.push(makeCell(5, 4, { marker: 'none' }));

    const rec = createRecordingCtx();
    drawSealCourtAmbientOverlay(rec.ctx, cells, originX, originY, ts, theme3, 1.15, 5, 4, vpW, vpH);

    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.counts.clip).toBe(1);
    expect(rec.strokes, 'on-screen vault (3,4) and player (5,4) both render octagonal runes').toHaveLength(2);
    expect(rec.fills.length, 'on-screen vault and player render rising incense embers').toBeGreaterThanOrEqual(2);

    const strokedTiles = new Set<string>();
    for (const s of rec.strokes) {
      expect(s.style).toBe(PALETTE.jadeMid);
      expect(s.bounds).not.toBeNull();
      if (s.bounds !== null) {
        const gx = Math.floor((s.bounds.cx - originX) / ts);
        const gy = Math.floor((s.bounds.cy - originY) / ts);
        expect(gy, 'zero off-screen y=0 slot theft').toBeGreaterThan(0);
        strokedTiles.add(`${gx},${gy}`);
      }
    }
    expect(strokedTiles).toEqual(new Set(['3,4', '5,4']));

    for (const f of rec.fills) {
      expect(f.style).toBe(theme3.palette.accentBright);
      expect(f.bounds).not.toBeNull();
      if (f.bounds !== null) {
        const gx = Math.floor((f.bounds.cx - originX) / ts);
        const gy = Math.floor((f.bounds.cy - originY) / ts);
        expect(`${gx},${gy}` === '3,4' || `${gx},${gy}` === '5,4').toBe(true);
      }
    }

    // Also verify Loop 1 (off-screen patrol lantern cardinal neighbors at y=0) cannot starve on-screen vault & player
    const patrolCells: DungeonRenderCell[] = [];
    for (let x = 0; x <= 11; x += 1) {
      patrolCells.push(makeCell(x, 0, { marker: 'none' }));
    }
    patrolCells.push(makeCell(3, 4, { marker: 'vault' }));
    patrolCells.push(makeCell(5, 4, { marker: 'none' }));
    const offscreenPatrols: readonly PatrolLanternRenderItem[] = [
      { x: 1, y: 0, lightRadius: 3 },
      { x: 4, y: 0, lightRadius: 3 },
      { x: 7, y: 0, lightRadius: 3 },
      { x: 10, y: 0, lightRadius: 3 },
    ];
    const patrolRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      patrolRec.ctx,
      patrolCells,
      originX,
      originY,
      ts,
      theme3,
      1.15,
      5,
      4,
      vpW,
      vpH,
      offscreenPatrols,
    );
    expect(patrolRec.getSaveDepth()).toBe(0);
    const patrolTiles = new Set(
      patrolRec.strokes.map((s) =>
        s.bounds !== null
          ? `${Math.floor((s.bounds.cx - originX) / ts)},${Math.floor((s.bounds.cy - originY) / ts)}`
          : 'none',
      ),
    );
    expect(patrolTiles).toEqual(new Set(['3,4', '5,4']));

    // Also verify Loop 3 (off-screen player at y=0, ry=-48..-16) steals 0 slots from an 8th on-screen bronze plinth anchor
    const loop3Cells: DungeonRenderCell[] = [
      makeCell(2, 0, { marker: 'none' }), // off-screen player cell
      makeCell(1, 3, { marker: 'altar' }),
      makeCell(2, 3, { marker: 'vault' }),
      makeCell(3, 3, { marker: 'relic' }),
      makeCell(4, 3, { marker: 'sanctuary' }),
      makeCell(5, 3, { marker: 'elite' }),
      makeCell(6, 3, { marker: 'entrance' }),
      makeCell(7, 3, { marker: 'altar' }),
      makeCell(3, 1, { marker: 'none' }), // deterministic even-parity on-screen plinth anchor (ry=-16..+16)
      makeCell(4, 4, { marker: 'none' }),
      makeCell(6, 4, { marker: 'none' }),
      makeCell(8, 4, { marker: 'none' }),
      makeCell(10, 4, { marker: 'none' }),
    ];
    const loop3Rec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      loop3Rec.ctx,
      loop3Cells,
      originX,
      originY,
      ts,
      theme3,
      1.15,
      2,
      0,
      vpW,
      vpH,
    );
    expect(loop3Rec.getSaveDepth()).toBe(0);
    expect(loop3Rec.strokes, 'off-screen player must not steal slot #8 from on-screen plinth anchors').toHaveLength(8);
    for (const s of loop3Rec.strokes) {
      expect(s.bounds).not.toBeNull();
      if (s.bounds !== null) {
        const gy = Math.floor((s.bounds.cy - originY) / ts);
        expect(gy, 'zero strokes from off-screen player row y=0').toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('2b. Scenario B: 24x10 room at originY=-40, ts=32, vp=640x240 rejects off-screen top/right/bottom fringes and fills all 8 slots with visible bronze plinth anchors', () => {
    const ts = 32;
    const originX = 0;
    const originY = -40; // y=0 -> ry=-40..-8 (off-screen top), y=9 -> ry=248..280 (off-screen bottom), x>=20 -> rx>=640 (off-screen right)
    const vpW = 640;
    const vpH = 240;

    const roomCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 24; x += 1) {
        roomCells.push(makeCell(x, y, { marker: 'none' }));
      }
    }

    const rec = createRecordingCtx();
    drawSealCourtAmbientOverlay(rec.ctx, roomCells, originX, originY, ts, theme3, 1.2, undefined, undefined, vpW, vpH);

    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.counts.clip).toBe(1);
    expect(rec.strokes, 'full 8-emitter plinth budget rendered on-screen').toHaveLength(8);
    expect(rec.fills.length).toBeGreaterThanOrEqual(8);

    const vpRect: RecordedRect = { x: 0, y: 0, w: vpW, h: vpH };
    let onScreenVisibleCount = 0;
    for (const s of rec.strokes) {
      expect(s.bounds).not.toBeNull();
      if (s.bounds !== null) {
        const gx = Math.floor((s.bounds.cx - originX) / ts);
        const gy = Math.floor((s.bounds.cy - originY) / ts);
        // Zero off-screen top row (y=0), zero off-screen bottom row (y=9), zero off-screen right columns (x>=20)
        expect(gy, `emitted plinth (${gx},${gy}) must not be on off-screen top row y=0`).toBeGreaterThanOrEqual(1);
        expect(gy, `emitted plinth (${gx},${gy}) must not be on off-screen bottom row y=9`).toBeLessThanOrEqual(8);
        expect(gx, `emitted plinth (${gx},${gy}) must not be on off-screen right col x>=20`).toBeLessThanOrEqual(19);
        const tileRect: RecordedRect = {
          x: originX + gx * ts,
          y: originY + gy * ts,
          w: ts,
          h: ts,
        };
        expect(rectOverlapArea(tileRect, vpRect), `emitted plinth (${gx},${gy}) overlaps viewport`).toBeGreaterThan(0);
        onScreenVisibleCount += 1;
      }
    }
    expect(onScreenVisibleCount, 'all 8 emitted plinth anchors are strictly on-screen').toBe(8);

    // Every emitted clip rect must intersect the viewport
    const clipRects = getAllClipRects(rec);
    expect(clipRects.length).toBeGreaterThanOrEqual(1);
    for (const r of clipRects) {
      expect(rectOverlapArea(r, vpRect)).toBeGreaterThan(0);
    }

    // Sub-case B2: full 2*tileSize off-screen candidate band above viewport (originY=-64 -> y=0 & y=1 completely off-screen,
    // ry=-64..-32 and -32..0) must steal 0 slots so mid/lower on-screen rows (y>=2) receive all 8 bronze plinth slots!
    const deepScrollRec = createRecordingCtx();
    drawSealCourtAmbientOverlay(
      deepScrollRec.ctx,
      roomCells,
      originX,
      -2 * ts,
      ts,
      theme3,
      1.2,
      undefined,
      undefined,
      vpW,
      vpH,
    );
    expect(deepScrollRec.getSaveDepth()).toBe(0);
    expect(deepScrollRec.counts.clip).toBe(1);
    expect(deepScrollRec.strokes).toHaveLength(8);
    expect(deepScrollRec.fills.length).toBeGreaterThanOrEqual(8);
    let midLowerEmitted = 0;
    for (const s of deepScrollRec.strokes) {
      expect(s.bounds).not.toBeNull();
      if (s.bounds !== null) {
        const gx = Math.floor((s.bounds.cx - originX) / ts);
        const gy = Math.floor((s.bounds.cy - -2 * ts) / ts);
        expect(gy, `deep-scroll plinth (${gx},${gy}) must skip off-screen y=0..1`).toBeGreaterThanOrEqual(2);
        expect(gy, `deep-scroll plinth (${gx},${gy}) must stay inside viewport rows`).toBeLessThanOrEqual(9);
        expect(gx, `deep-scroll plinth (${gx},${gy}) must stay inside viewport cols`).toBeLessThanOrEqual(19);
        midLowerEmitted += 1;
      }
    }
    expect(midLowerEmitted).toBe(8);
  });

  it('2c. boundary fidelity: half-exposed tiles straddling all 4 viewport edges pass pre-cull and draw while flush-outside tiles steal 0 slots across ts=12/32/48', () => {
    for (const ts of [12, 32, 48] as const) {
      const vpW = ts * 10;
      const vpH = ts * 8;
      const half = ts * 0.5;

      // 4 half-exposed tiles straddling top (cy=0), bottom (cy=vpH), left (cx=0), right (cx=vpW)
      const halfExposedCases: readonly {
        readonly label: string;
        readonly originX: number;
        readonly originY: number;
        readonly gx: number;
        readonly gy: number;
      }[] = [
        { label: `ts=${ts} top half-exposed (ry=-${half}, ryEnd=+${half}, cy=0)`, originX: 0, originY: -half, gx: 3, gy: 0 },
        { label: `ts=${ts} bottom half-exposed (cy=${vpH})`, originX: 0, originY: half, gx: 3, gy: 7 },
        { label: `ts=${ts} left half-exposed (rx=-${half}, rxEnd=+${half}, cx=0)`, originX: -half, originY: 0, gx: 0, gy: 3 },
        { label: `ts=${ts} right half-exposed (cx=${vpW})`, originX: half, originY: 0, gx: 9, gy: 3 },
      ];

      for (const hc of halfExposedCases) {
        const rec = createRecordingCtx();
        drawSealCourtAmbientOverlay(
          rec.ctx,
          [makeCell(hc.gx, hc.gy, { marker: 'altar' })],
          hc.originX,
          hc.originY,
          ts,
          theme3,
          1.15,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth(), `${hc.label}: balanced save/restore`).toBe(0);
        expect(rec.counts.clip, `${hc.label}: clip established`).toBe(1);
        expect(rec.strokes, `${hc.label}: half-exposed tile renders rune`).toHaveLength(1);
        expect(rec.fills.length, `${hc.label}: half-exposed tile renders embers`).toBeGreaterThanOrEqual(1);
      }

      // 4 flush-outside tiles touching viewport edge from outside (0px inside): MUST be culled with 0 saves/strokes/fills
      const flushOutsideCases: readonly {
        readonly label: string;
        readonly gx: number;
        readonly gy: number;
      }[] = [
        { label: `ts=${ts} top flush-outside (ry=-${ts}, ryEnd=0)`, gx: 3, gy: -1 },
        { label: `ts=${ts} bottom flush-outside (ry=${vpH}, ryEnd=${vpH + ts})`, gx: 3, gy: 8 },
        { label: `ts=${ts} left flush-outside (rx=-${ts}, rxEnd=0)`, gx: -1, gy: 3 },
        { label: `ts=${ts} right flush-outside (rx=${vpW}, rxEnd=${vpW + ts})`, gx: 10, gy: 3 },
      ];

      for (const fc of flushOutsideCases) {
        const rec = createRecordingCtx();
        drawSealCourtAmbientOverlay(
          rec.ctx,
          [makeCell(fc.gx, fc.gy, { marker: 'altar' })],
          0,
          0,
          ts,
          theme3,
          1.15,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.counts.save, `${fc.label}: 0 saves`).toBe(0);
        expect(rec.counts.clip, `${fc.label}: 0 clips`).toBe(0);
        expect(rec.strokes, `${fc.label}: 0 strokes`).toHaveLength(0);
        expect(rec.fills, `${fc.label}: 0 fills`).toHaveLength(0);
      }

      // Pre-cap slot proof: 8 flush-outside tiles (ry=-ts..0) placed AHEAD of an on-screen vault MUST NOT steal slots
      const flushPlusOnScreen: DungeonRenderCell[] = [];
      for (let x = 1; x <= 8; x += 1) {
        flushPlusOnScreen.push(makeCell(x, -1, { marker: 'altar' }));
      }
      flushPlusOnScreen.push(makeCell(4, 3, { marker: 'vault' }));
      const flushStarveRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        flushStarveRec.ctx,
        flushPlusOnScreen,
        0,
        0,
        ts,
        theme3,
        1.15,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(flushStarveRec.counts.clip, `ts=${ts}: flush-outside tiles must not starve on-screen vault`).toBe(1);
      expect(flushStarveRec.strokes, `ts=${ts}: on-screen vault draws rune`).toHaveLength(1);
      expect(flushStarveRec.fills.length, `ts=${ts}: on-screen vault draws embers`).toBeGreaterThanOrEqual(1);
    }
  });
});
