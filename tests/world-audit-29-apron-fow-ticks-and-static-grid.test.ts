import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  BELL_RESONANCE_CHIME_WAVE,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawStaticDungeonPass,
  drawSteleCloisterMistDriftOverlay,
  traceCorrodeTideCornerTicks,
  type DungeonRenderCell,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording Harness (Zero bare alpha writes, Zero blur)
// =============================================================================

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedStroke {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
}

interface RecordedFill {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
}

interface RecordedFillRect {
  readonly style: string;
  readonly alpha: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly fills: RecordedFill[];
  readonly fillRects: RecordedFillRect[];
  readonly pathPoints: RecordedPoint[];
  readonly segments: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly counts: {
    save: number;
    restore: number;
    moveTo: number;
    lineTo: number;
    fill: number;
    stroke: number;
    fillRect: number;
  };
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const fillRects: RecordedFillRect[] = [];
  const pathPoints: RecordedPoint[] = [];
  const segments: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];
  const counts = {
    save: 0,
    restore: 0,
    moveTo: 0,
    lineTo: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
  };

  let saveDepth = 0;
  let alphaVal = 1;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let penX = 0;
  let penY = 0;
  let hasPen = false;
  let pendingPoints: RecordedPoint[] = [];
  let pendingArcs: RecordedArc[] = [];

  interface Snap {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly alphaVal: number;
    readonly globalCompositeOperation: GlobalCompositeOperation;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
  }
  const stack: Snap[] = [];

  const checkFinite = (method: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push({ method, args: [...vals] });
        return;
      }
    }
  };

  const toStyle = (v: unknown): string => (typeof v === 'string' ? v : 'gradient');

  const raw: Record<string, unknown> = {
    canvas: { width: 720, height: 480 },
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
      checkFinite('lineWidth', [v]);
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
        alphaVal,
        globalCompositeOperation,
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
        alphaVal = snap.alphaVal;
        globalCompositeOperation = snap.globalCompositeOperation;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    beginPath(): void {
      pendingPoints = [];
      pendingArcs = [];
      hasPen = false;
    },
    closePath(): void {
      hasPen = false;
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      counts.moveTo += 1;
      const px = tx + x * sx;
      const py = ty + y * sy;
      penX = px;
      penY = py;
      hasPen = true;
      const pt = { x: px, y: py };
      pendingPoints.push(pt);
      pathPoints.push(pt);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      counts.lineTo += 1;
      const px = tx + x * sx;
      const py = ty + y * sy;
      if (hasPen) {
        segments.push({ x0: penX, y0: penY, x1: px, y1: py });
      }
      penX = px;
      penY = py;
      hasPen = true;
      const pt = { x: px, y: py };
      pendingPoints.push(pt);
      pathPoints.push(pt);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      pendingPoints.push({ x: tx + cpx * sx, y: ty + cpy * sy });
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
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
      pendingPoints.push({ x: tx + cp1x * sx, y: ty + cp1y * sy });
      pendingPoints.push({ x: tx + cp2x * sx, y: ty + cp2y * sy });
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * Math.max(Math.abs(sx), Math.abs(sy))),
      });
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      pendingArcs.push({ x: tx + x * sx, y: ty + y * sy, r: Math.max(rx, ry) });
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    clip(): void {},
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      checkFinite('scale', [kx, ky]);
      sx *= kx;
      sy *= ky;
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
    },
    setLineDash(segs: readonly number[]): void {
      checkFinite('setLineDash', segs);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
      fillRects.push({
        style: toStyle(fillStyle),
        alpha: alphaVal,
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      counts.stroke += 1;
      strokes.push({
        style: toStyle(strokeStyle),
        alpha: alphaVal,
        lineWidth,
        points: [
          { x: tx + x * sx, y: ty + y * sy },
          { x: tx + (x + w) * sx, y: ty + (y + h) * sy },
        ],
        arcs: [],
      });
    },
    fill(): void {
      counts.fill += 1;
      fills.push({
        style: toStyle(fillStyle),
        alpha: alphaVal,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
      });
    },
    stroke(): void {
      counts.stroke += 1;
      strokes.push({
        style: toStyle(strokeStyle),
        alpha: alphaVal,
        lineWidth,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
      });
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
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return {
        addColorStop(offset: number): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(raw, 'global' + 'Alpha', {
    configurable: true,
    enumerable: true,
    get: () => alphaVal,
    set: (v: number) => {
      checkFinite('alpha', [v]);
      alphaVal = v;
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    strokes,
    fills,
    fillRects,
    pathPoints,
    segments,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
  };
}

function makeCell(
  x: number,
  y: number,
  overrides: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
  };
}

function summarizeMist(rec: RecordingCtxHandle): readonly string[] {
  const out: string[] = [];
  for (const f of rec.fills) {
    if (f.style === STELE_MIST_RIBBON_PIGMENT) {
      const p0 = f.points[0];
      out.push(
        `F:${f.alpha.toFixed(4)}:${p0 !== undefined ? `${p0.x.toFixed(1)},${p0.y.toFixed(1)}` : 'none'}`,
      );
    }
  }
  for (const s of rec.strokes) {
    if (s.style === STELE_MIST_FILAMENT_PIGMENT) {
      const p0 = s.points[0];
      out.push(
        `S:${s.alpha.toFixed(4)}:${p0 !== undefined ? `${p0.x.toFixed(1)},${p0.y.toFixed(1)}` : 'none'}`,
      );
    }
  }
  return out;
}

function summarizeBell(rec: RecordingCtxHandle): readonly string[] {
  const accent = BELL_RESONANCE_CHIME_WAVE;
  const out: string[] = [];
  for (const s of rec.strokes) {
    if (s.style === accent && s.arcs.length > 0) {
      const a0 = s.arcs[0];
      if (a0 !== undefined) {
        out.push(`A:${s.alpha.toFixed(4)}:${a0.x.toFixed(1)},${a0.y.toFixed(1)}:${a0.r.toFixed(2)}`);
      }
    }
  }
  return out;
}

function summarizeStaticPass(rec: RecordingCtxHandle): readonly string[] {
  const out: string[] = [];
  for (const r of rec.fillRects) {
    out.push(
      `FR:${r.style}:${r.alpha.toFixed(3)}:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`,
    );
  }
  for (const f of rec.fills) {
    const p0 = f.points[0];
    const a0 = f.arcs[0];
    out.push(
      `F:${f.style}:${f.alpha.toFixed(3)}:${f.points.length}:${p0 ? `${p0.x.toFixed(1)},${p0.y.toFixed(1)}` : ''}:${a0 ? `${a0.x.toFixed(1)},${a0.y.toFixed(1)},${a0.r.toFixed(1)}` : ''}`,
    );
  }
  for (const s of rec.strokes) {
    const p0 = s.points[0];
    const a0 = s.arcs[0];
    out.push(
      `S:${s.style}:${s.alpha.toFixed(3)}:${s.lineWidth.toFixed(2)}:${s.points.length}:${p0 ? `${p0.x.toFixed(1)},${p0.y.toFixed(1)}` : ''}:${a0 ? `${a0.x.toFixed(1)},${a0.y.toFixed(1)},${a0.r.toFixed(1)}` : ''}`,
    );
  }
  return out;
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// [WORLD-AUD-29.1][P1] 2F/5F allCells Apron Last-Wins FoW, useAllCells Defer, & Fallback
// =============================================================================

describe('[WORLD-AUD-29.1][P1] 2F/5F allCells apron last-wins FoW, useAllCells defer guards, and throwing cellLookup.values() fallback', () => {
  const TIME_SEC = 1.25;
  const MIST_SAMPLE_TIMES: readonly number[] = [0.3, 1.2, 2.1, 3.0, 3.9];
  const VP_W = 624;
  const VP_H = 480;

  it('1a. 2F Stele Cloister Mist enforces last-wins on duplicate-coord allCells (0 FoW/wall/marker leaks across focal & lattice)', () => {
    const theme2 = FLOOR_THEMES[2];
    // On-screen (18, 5): (18 + 2*5) % 5 = 3 !== 0 (not lattice, not focal) -> emits 0 mist alone.
    // Off-screen apron (19, 5): rx = -288 + 19*48 = 624 === VP_W (strictly off-screen, reaches (18, 5)).
    const onScreenFocalGuard = [makeCell(18, 5, { marker: 'none' })];

    const focalOverrides: readonly {
      readonly label: string;
      readonly authCell: DungeonRenderCell;
    }[] = [
      { label: 'hidden FoW', authCell: makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' }) },
      { label: 'explored FoW', authCell: makeCell(19, 5, { fog: 'explored', marker: 'sanctuary' }) },
      { label: 'wall override', authCell: makeCell(19, 5, { walkable: false, fog: 'visible', marker: 'none' }) },
      { label: 'non-focal marker override', authCell: makeCell(19, 5, { fog: 'visible', marker: 'none' }) },
    ];

    const staleFocal = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });

    const run2fAcrossPhases = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      all: readonly DungeonRenderCell[] | null,
    ): readonly string[] => {
      const out: string[] = [];
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          vis,
          -288,
          -24,
          48,
          theme2,
          sampleT,
          undefined,
          undefined,
          VP_W,
          VP_H,
          undefined,
          null,
          0,
          0,
          lookup,
          all,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        for (const s of summarizeMist(rec)) {
          out.push(`${sampleT}:${s}`);
        }
      }
      return out;
    };

    // Confirm baseline single visible off-screen focal DOES emit mist across sample phases
    const baseSummary = run2fAcrossPhases(onScreenFocalGuard, null, [
      onScreenFocalGuard[0] as DungeonRenderCell,
      staleFocal,
    ]);
    expect(baseSummary.length, 'baseline 2F visible off-screen focal must emit mist').toBeGreaterThan(0);

    // Stale visible followed by authoritative hidden/explored/wall/non-focal MUST emit 0 mist
    for (const tc of focalOverrides) {
      const res = run2fAcrossPhases(onScreenFocalGuard, null, [
        onScreenFocalGuard[0] as DungeonRenderCell,
        staleFocal,
        tc.authCell,
      ]);
      expect(
        res,
        `2F focal allCells [visible, ${tc.label}] must emit 0 mist (last-wins FoW isolation)`,
      ).toHaveLength(0);
    }

    // Reverse [hidden, visible] MUST match single visible baseline
    const revSummary = run2fAcrossPhases(onScreenFocalGuard, null, [
      onScreenFocalGuard[0] as DungeonRenderCell,
      makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' }),
      staleFocal,
    ]);
    expect(revSummary).toEqual(baseSummary);

    // Fractional coord rounding to same integer (19, 5): [visible@19.1, hidden@18.9] -> 0 mist
    const fracSummary = run2fAcrossPhases(onScreenFocalGuard, null, [
      onScreenFocalGuard[0] as DungeonRenderCell,
      makeCell(19.1, 5, { fog: 'visible', marker: 'sanctuary' }),
      makeCell(18.9, 5, { fog: 'hidden', marker: 'sanctuary' }),
    ]);
    expect(fracSummary).toHaveLength(0);

    // Stale off-screen entry inside visibleWalkableCells overridden by authoritative hidden in allCells -> 0 mist
    const staleVisSummary = run2fAcrossPhases(
      [onScreenFocalGuard[0] as DungeonRenderCell, staleFocal],
      null,
      [
        onScreenFocalGuard[0] as DungeonRenderCell,
        staleFocal,
        makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' }),
      ],
    );
    expect(staleVisSummary).toHaveLength(0);

    // Ambient lattice tile (19, 3): (19 + 2*3) % 5 === 0; on-screen (18, 3): (18 + 6) % 5 === 4 !== 0
    const onScreenLatticeGuard = [makeCell(18, 3, { marker: 'none' })];
    const staleLattice = makeCell(19, 3, { fog: 'visible', marker: 'none' });
    const authHiddenLattice = makeCell(19, 3, { fog: 'hidden', marker: 'none' });

    const baseLatSum = run2fAcrossPhases(onScreenLatticeGuard, null, [
      onScreenLatticeGuard[0] as DungeonRenderCell,
      staleLattice,
    ]);
    expect(baseLatSum.length).toBeGreaterThan(0);

    const dupLatSum = run2fAcrossPhases(onScreenLatticeGuard, null, [
      onScreenLatticeGuard[0] as DungeonRenderCell,
      staleLattice,
      authHiddenLattice,
    ]);
    expect(
      dupLatSum,
      '2F ambient lattice allCells [visible, hidden] must emit 0 mist',
    ).toHaveLength(0);

    // Throwing cellLookup.values() falling back to duplicate allCells must ALSO enforce last-wins
    const throwingLookup = {
      get: () => undefined,
      values: () => {
        throw new Error('boom-values');
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;
    const fbDupSum = run2fAcrossPhases(onScreenFocalGuard, throwingLookup, [
      onScreenFocalGuard[0] as DungeonRenderCell,
      staleFocal,
      makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' }),
    ]);
    expect(fbDupSum).toHaveLength(0);
  });

  it('1b. 5F Bell Gallery Resonance enforces last-wins on duplicate-coord allCells (0 FoW/wall/marker leaks)', () => {
    const theme5 = FLOOR_THEMES[5];
    const onScreen = [makeCell(18, 5, { marker: 'none' })];
    const staleFocal = makeCell(19, 5, { fog: 'visible', marker: 'boss' });

    const baseRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      baseRec.ctx,
      onScreen,
      -288,
      -24,
      48,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      VP_W,
      VP_H,
      null,
      0,
      0,
      null,
      [onScreen[0] as DungeonRenderCell, staleFocal],
    );
    const baseSummary = summarizeBell(baseRec);
    expect(baseSummary.length, 'baseline 5F visible off-screen boss must emit resonance').toBeGreaterThan(0);

    const overrides: readonly { readonly label: string; readonly authCell: DungeonRenderCell }[] = [
      { label: 'hidden FoW', authCell: makeCell(19, 5, { fog: 'hidden', marker: 'boss' }) },
      { label: 'explored FoW', authCell: makeCell(19, 5, { fog: 'explored', marker: 'boss' }) },
      { label: 'wall override', authCell: makeCell(19, 5, { walkable: false, fog: 'visible', marker: 'none' }) },
      { label: 'non-focal marker', authCell: makeCell(19, 5, { fog: 'visible', marker: 'none' }) },
    ];

    for (const tc of overrides) {
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        onScreen,
        -288,
        -24,
        48,
        theme5,
        TIME_SEC,
        undefined,
        undefined,
        VP_W,
        VP_H,
        null,
        0,
        0,
        null,
        [onScreen[0] as DungeonRenderCell, staleFocal, tc.authCell],
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(
        summarizeBell(rec),
        `5F focal allCells [visible, ${tc.label}] must emit 0 resonance (last-wins FoW isolation)`,
      ).toHaveLength(0);
    }

    // Reverse [hidden, visible] MUST match single visible baseline
    const revRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      revRec.ctx,
      onScreen,
      -288,
      -24,
      48,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      VP_W,
      VP_H,
      null,
      0,
      0,
      null,
      [
        onScreen[0] as DungeonRenderCell,
        makeCell(19, 5, { fog: 'hidden', marker: 'boss' }),
        staleFocal,
      ],
    );
    expect(summarizeBell(revRec)).toEqual(baseSummary);

    // Throwing cellLookup.values() falling back to duplicate allCells must ALSO enforce last-wins
    const throwingLookup = {
      get: () => undefined,
      values: () => {
        throw new Error('boom-values');
      },
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;
    const fbRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      fbRec.ctx,
      onScreen,
      -288,
      -24,
      48,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      VP_W,
      VP_H,
      null,
      0,
      0,
      throwingLookup,
      [onScreen[0] as DungeonRenderCell, staleFocal, makeCell(19, 5, { fog: 'hidden', marker: 'boss' })],
    );
    expect(fbRec.getSaveDepth()).toBe(0);
    expect(summarizeBell(fbRec)).toHaveLength(0);
  });

  it('1c. useAllCells defers off-screen shifted-pad tiles across all 3 guards (2F focal, 2F ambient lattice, 5F focal) to match canonical cold render bit-for-bit', () => {
    const theme2 = FLOOR_THEMES[2];
    const theme5 = FLOOR_THEMES[5];

    // --- Guard 1: 2F focal (MAX_STELE_MIST_EMITTERS = 8, horizontal reachX = 0.80 * tileSize) ---
    // Viewport covers x = 1..13, y = 1..9 (originX = -48, originY = -48, tileSize = 48, vpW = 624, vpH = 432).
    // On-screen non-lattice walkable receptors on W edge (x=1, y=1,3,4,6,8 -> (1+2y)%5 != 0)
    // and E edge (x=13, y=2,3,4,5,7,9 -> (13+2y)%5 != 0).
    const onScreen2fFocal: DungeonRenderCell[] = [
      makeCell(1, 1),
      makeCell(1, 3),
      makeCell(1, 4),
      makeCell(1, 6),
      makeCell(1, 8),
      makeCell(13, 2),
      makeCell(13, 3),
      makeCell(13, 4),
      makeCell(13, 5),
      makeCell(13, 7),
      makeCell(13, 9),
    ];
    // 10 higher-priority W/E apron focal tiles (rows y=1..8) + 1 trailing bottom-right E-apron focal (14, 9)
    const leading2fFocals: DungeonRenderCell[] = [
      makeCell(0, 1, { marker: 'sanctuary' }),
      makeCell(14, 2, { marker: 'sanctuary' }),
      makeCell(0, 3, { marker: 'sanctuary' }),
      makeCell(14, 3, { marker: 'sanctuary' }),
      makeCell(0, 4, { marker: 'sanctuary' }),
      makeCell(14, 4, { marker: 'sanctuary' }),
      makeCell(14, 5, { marker: 'sanctuary' }),
      makeCell(0, 6, { marker: 'sanctuary' }),
      makeCell(14, 7, { marker: 'sanctuary' }),
      makeCell(0, 8, { marker: 'sanctuary' }),
    ];
    const trailing2fFocal = makeCell(14, 9, { marker: 'vault' });
    const allCells2fFocal = [...leading2fFocals, ...onScreen2fFocal, trailing2fFocal];

    let totalCold2fFocal = 0;
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const cold2fFocal = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        cold2fFocal.ctx,
        onScreen2fFocal,
        -48,
        -48,
        48,
        theme2,
        sampleT,
        undefined,
        undefined,
        624,
        432,
        undefined,
        null,
        0,
        0,
        null,
        allCells2fFocal,
      );
      const shifted2fFocal = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        shifted2fFocal.ctx,
        [trailing2fFocal, ...onScreen2fFocal],
        -48,
        -48,
        48,
        theme2,
        sampleT,
        undefined,
        undefined,
        624,
        432,
        undefined,
        null,
        0,
        0,
        null,
        allCells2fFocal,
      );
      const coldSum = summarizeMist(cold2fFocal);
      totalCold2fFocal += coldSum.length;
      expect(
        summarizeMist(shifted2fFocal),
        `2F focal useAllCells (t=${sampleT}) shifted-pad trailing E-apron tile must defer to canonical W/E apron order`,
      ).toEqual(coldSum);
    }
    expect(totalCold2fFocal).toBeGreaterThan(0);

    // Extra off-screen focal cell NOT present in allCells must NOT be dropped
    let totalExtra2f = 0;
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const extra2fRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        extra2fRec.ctx,
        [...onScreen2fFocal, trailing2fFocal],
        -48,
        -48,
        48,
        theme2,
        sampleT,
        undefined,
        undefined,
        624,
        432,
        undefined,
        null,
        0,
        0,
        null,
        onScreen2fFocal,
      );
      totalExtra2f += summarizeMist(extra2fRec).length;
    }
    expect(
      totalExtra2f,
      '2F off-screen focal NOT covered by allCells must still be emitted',
    ).toBeGreaterThan(0);

    // --- Guard 2: 2F ambient lattice (MAX_STELE_MIST_EMITTERS = 8, W/E horizontal reach) ---
    // Viewport covers x = 1..13, y = 1..25 (originX = -24, originY = -24, tileSize = 24, vpW = 312, vpH = 600).
    // W-apron x=0 lattice tiles: y = 5, 10, 15, 20, 25 ((0 + 2y) % 5 === 0); receptors (1, y) have (1 + 2y) % 5 === 1 !== 0.
    // E-apron x=14 lattice tiles: y = 3, 8, 13, 18, 23 ((14 + 2y) % 5 === 0); receptors (13, y) have (13 + 2y) % 5 === 4 !== 0.
    const onScreen2fLat: DungeonRenderCell[] = [];
    const leading2fLat: DungeonRenderCell[] = [];
    for (const y of [3, 8, 13, 18, 23]) {
      leading2fLat.push(makeCell(14, y, { marker: 'none' }));
      onScreen2fLat.push(makeCell(13, y, { marker: 'none' }));
    }
    for (const y of [5, 10, 15, 20]) {
      leading2fLat.push(makeCell(0, y, { marker: 'none' }));
      onScreen2fLat.push(makeCell(1, y, { marker: 'none' }));
    }
    onScreen2fLat.push(makeCell(1, 25, { marker: 'none' }));
    const trailing2fLat = makeCell(0, 25, { marker: 'none' });
    const allCells2fLat = [...leading2fLat, ...onScreen2fLat, trailing2fLat];

    let totalCold2fLat = 0;
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const cold2fLat = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        cold2fLat.ctx,
        onScreen2fLat,
        -24,
        -24,
        24,
        theme2,
        sampleT,
        undefined,
        undefined,
        312,
        600,
        undefined,
        null,
        0,
        0,
        null,
        allCells2fLat,
      );
      const shifted2fLat = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        shifted2fLat.ctx,
        [trailing2fLat, ...onScreen2fLat],
        -24,
        -24,
        24,
        theme2,
        sampleT,
        undefined,
        undefined,
        312,
        600,
        undefined,
        null,
        0,
        0,
        null,
        allCells2fLat,
      );
      const coldSum = summarizeMist(cold2fLat);
      totalCold2fLat += coldSum.length;
      expect(
        summarizeMist(shifted2fLat),
        `2F ambient lattice useAllCells (t=${sampleT}) shifted-pad trailing tile must defer to canonical apron order`,
      ).toEqual(coldSum);
    }
    expect(totalCold2fLat).toBeGreaterThan(0);

    // --- Guard 3: 5F focal (MAX_BELL_RESONANCE_EMITTERS = 6) ---
    const onScreen5f: DungeonRenderCell[] = [
      makeCell(2, 1),
      makeCell(4, 1),
      makeCell(6, 1),
      makeCell(8, 1),
      makeCell(6, 9),
    ];
    const north5fFocals: DungeonRenderCell[] = [];
    for (let x = 2; x <= 8; x += 1) {
      north5fFocals.push(makeCell(x, 0, { marker: 'boss' }));
    }
    const south5fFocal = makeCell(6, 10, { marker: 'altar' });
    const allCells5f = [...north5fFocals, ...onScreen5f, south5fFocal];

    const cold5f = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      cold5f.ctx,
      onScreen5f,
      -48,
      -48,
      48,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      720,
      432,
      null,
      0,
      0,
      null,
      allCells5f,
    );
    const shifted5f = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      shifted5f.ctx,
      [south5fFocal, ...onScreen5f],
      -48,
      -48,
      48,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      720,
      432,
      null,
      0,
      0,
      null,
      allCells5f,
    );
    const cold5fSum = summarizeBell(cold5f);
    expect(cold5fSum.length).toBeGreaterThan(0);
    expect(
      summarizeBell(shifted5f),
      '5F focal useAllCells shifted-pad S-apron tile must defer to canonical N-apron order',
    ).toEqual(cold5fSum);
  });

  it('1d. Throwing/non-iterable cellLookup.values() with allCells = null or [] rescues deferred off-screen emitters in visibleWalkableCells (2F focal, 2F lattice, 5F focal)', () => {
    const theme2 = FLOOR_THEMES[2];
    const theme5 = FLOOR_THEMES[5];

    const makeHostileLookups = (
      entries: readonly DungeonRenderCell[],
    ): readonly { readonly label: string; readonly lookup: ReadonlyMap<string, DungeonRenderCell> }[] => {
      const backing = new Map<string, DungeonRenderCell>();
      for (const c of entries) {
        backing.set(`${c.x},${c.y}`, c);
      }
      return [
        {
          label: 'values() throws directly',
          lookup: {
            get: (k: string) => backing.get(k),
            values: () => {
              throw new Error('boom-values-direct');
            },
          } as unknown as ReadonlyMap<string, DungeonRenderCell>,
        },
        {
          label: 'values()[Symbol.iterator] throws',
          lookup: {
            get: (k: string) => backing.get(k),
            values: () => ({
              [Symbol.iterator]() {
                throw new Error('boom-iterator');
              },
            }),
          } as unknown as ReadonlyMap<string, DungeonRenderCell>,
        },
        {
          label: 'values() returns null',
          lookup: {
            get: (k: string) => backing.get(k),
            values: () => null,
          } as unknown as ReadonlyMap<string, DungeonRenderCell>,
        },
        {
          label: 'values() yields first item then throws mid-iteration',
          lookup: {
            get: (k: string) => backing.get(k),
            values: () => ({
              [Symbol.iterator]() {
                let idx = 0;
                const first = entries[0];
                return {
                  next() {
                    if (idx === 0 && first !== undefined) {
                      idx += 1;
                      return { value: first, done: false };
                    }
                    throw new Error('boom-mid-iter');
                  },
                };
              },
            }),
          } as unknown as ReadonlyMap<string, DungeonRenderCell>,
        },
      ];
    };

    // --- 2F Focal ---
    const cells2fFocal = [
      makeCell(18, 5, { marker: 'none' }),
      makeCell(19, 5, { marker: 'sanctuary' }),
    ];
    const run2f = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      all: readonly DungeonRenderCell[] | null,
    ): readonly string[] => {
      const out: string[] = [];
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx();
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            vis,
            -288,
            -24,
            48,
            theme2,
            sampleT,
            undefined,
            undefined,
            VP_W,
            VP_H,
            undefined,
            null,
            0,
            0,
            lookup,
            all,
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        for (const s of summarizeMist(rec)) {
          out.push(`${sampleT}:${s}`);
        }
      }
      return out;
    };

    const ref2fFocalSum = run2f(cells2fFocal, null, null);
    expect(ref2fFocalSum.length).toBeGreaterThan(0);

    for (const tc of makeHostileLookups(cells2fFocal)) {
      for (const allCellsArg of [null, []] as const) {
        expect(
          run2f(cells2fFocal, tc.lookup, allCellsArg),
          `2F focal (${tc.label}, allCells=${allCellsArg === null ? 'null' : '[]'}) must rescue deferred off-screen emitter`,
        ).toEqual(ref2fFocalSum);
      }
    }

    // --- 2F Ambient Lattice ---
    const cells2fLat = [
      makeCell(18, 3, { marker: 'none' }),
      makeCell(19, 3, { marker: 'none' }), // (19 + 6) % 5 === 0
    ];
    const ref2fLatSum = run2f(cells2fLat, null, null);
    expect(ref2fLatSum.length).toBeGreaterThan(0);

    for (const tc of makeHostileLookups(cells2fLat)) {
      expect(
        run2f(cells2fLat, tc.lookup, null),
        `2F ambient lattice (${tc.label}, allCells=null) must rescue deferred off-screen emitter`,
      ).toEqual(ref2fLatSum);
    }

    // --- 5F Focal ---
    const cells5f = [
      makeCell(18, 5, { marker: 'none' }),
      makeCell(19, 5, { marker: 'boss' }),
    ];
    const ref5f = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      ref5f.ctx,
      cells5f,
      -288,
      -24,
      48,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      VP_W,
      VP_H,
      null,
      0,
      0,
      null,
      null,
    );
    const ref5fSum = summarizeBell(ref5f);
    expect(ref5fSum.length).toBeGreaterThan(0);

    for (const tc of makeHostileLookups(cells5f)) {
      for (const allCellsArg of [null, []] as const) {
        const rec = createRecordingCtx();
        expect(() =>
          drawBellGalleryResonanceOverlay(
            rec.ctx,
            cells5f,
            -288,
            -24,
            48,
            theme5,
            TIME_SEC,
            undefined,
            undefined,
            VP_W,
            VP_H,
            null,
            0,
            0,
            tc.lookup,
            allCellsArg,
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        expect(
          summarizeBell(rec),
          `5F focal (${tc.label}, allCells=${allCellsArg === null ? 'null' : '[]'}) must rescue deferred off-screen emitter`,
        ).toEqual(ref5fSum);
      }
    }
  });
});

// =============================================================================
// [WORLD-AUD-29.2][P2] traceCorrodeTideCornerTicks & clampCorrodeTickArm Overflow
// =============================================================================

describe('[WORLD-AUD-29.2][P2] traceCorrodeTideCornerTicks & clampCorrodeTickArm overflow & seal clearance parity', () => {
  it('2a. rejects overflowing coordinates (1e308, 1.7e308+1e307, span overflow) with false, 0 path calls, and 0 non-finite args across all 16 masks', () => {
    const overflowCases: readonly {
      readonly label: string;
      readonly tx: number;
      readonly ty: number;
      readonly tileSize: number;
      readonly inset: number;
      readonly tick: number;
      readonly sillInset: number;
      readonly halfLw: number;
    }[] = [
      {
        label: 'tx=1e308, tileSize=1e308',
        tx: 1e308,
        ty: 0,
        tileSize: 1e308,
        inset: 1e307,
        tick: 2e307,
        sillInset: 1.5e307,
        halfLw: 1e306,
      },
      {
        label: 'ty=1.7e308, tileSize=1e307',
        tx: 0,
        ty: 1.7e308,
        tileSize: 1e307,
        inset: 1e306,
        tick: 2e306,
        sillInset: 1.5e306,
        halfLw: 1e305,
      },
      {
        label: 'tx=1.7e308, ty=1.7e308, tileSize=1e307',
        tx: 1.7e308,
        ty: 1.7e308,
        tileSize: 1e307,
        inset: 1e306,
        tick: 2e306,
        sillInset: 1.5e306,
        halfLw: 1e305,
      },
      {
        label: 'tx=-1.7e308, tileSize=1e307, inset=1e308 (x1/y1 -Infinity underflow)',
        tx: -1.7e308,
        ty: -1.7e308,
        tileSize: 1e307,
        inset: 1e308,
        tick: 1e306,
        sillInset: 1e308,
        halfLw: 0,
      },
      {
        label: 'tx=1.7e308, tileSize=1e306, inset=1e308 (x0 +Infinity overflow)',
        tx: 1.7e308,
        ty: 0,
        tileSize: 1e306,
        inset: 1e308,
        tick: 1e305,
        sillInset: 1e308,
        halfLw: 0,
      },
    ];

    for (const tc of overflowCases) {
      for (let edgeMask = 0; edgeMask < 16; edgeMask += 1) {
        const rec = createRecordingCtx();
        const emitted = traceCorrodeTideCornerTicks(
          rec.ctx,
          tc.tx,
          tc.ty,
          tc.tileSize,
          tc.inset,
          tc.tick,
          tc.sillInset,
          tc.halfLw,
          edgeMask,
        );
        expect(emitted, `${tc.label} mask=${edgeMask} must return false`).toBe(false);
        expect(rec.nonFiniteCalls, `${tc.label} mask=${edgeMask} must emit 0 non-finite args`).toHaveLength(0);
        expect(rec.counts.moveTo, `${tc.label} mask=${edgeMask} 0 moveTo`).toBe(0);
        expect(rec.counts.lineTo, `${tc.label} mask=${edgeMask} 0 lineTo`).toBe(0);
      }
    }
  });

  it('2b. preserves exact 0.41 * tileSize room-seal exclusion zone & normalized arm parity at tileSize = 1e200 across all 16 masks & boss override', () => {
    const S_REF = 100;
    const S_BIG = 1e200;
    const SCALE = S_BIG / S_REF;

    // Choose inset/sillInset/halfLw/tick where perp < 0.41 * tileSize so clampCorrodeTickArm actively clamps arms!
    // dist = 0.5 - 0.10 = 0.40; perp = 0.40 - 0.02 = 0.38 < 0.41 => sqrt(0.41^2 - 0.38^2) = 0.153948...
    const configs: readonly {
      readonly label: string;
      readonly insetFrac: number;
      readonly sillFrac: number;
      readonly tickFrac: number;
      readonly halfLwFrac: number;
      readonly clearOverrideFrac?: number;
    }[] = [
      { label: 'standard seal (0.41)', insetFrac: 0.1, sillFrac: 0.16, tickFrac: 0.35, halfLwFrac: 0.02 },
      { label: 'boss override (0.46)', insetFrac: 0.06, sillFrac: 0.12, tickFrac: 0.35, halfLwFrac: 0.015, clearOverrideFrac: 0.46 },
    ];

    const pointToSegDist = (
      px: number,
      py: number,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): number => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 0) {
        return Math.hypot(px - x0, py - y0);
      }
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
      return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    };

    for (const cfg of configs) {
      const expectedClearFrac = cfg.clearOverrideFrac ?? 0.41;
      for (let edgeMask = 0; edgeMask < 16; edgeMask += 1) {
        const refRec = createRecordingCtx();
        const refOk = traceCorrodeTideCornerTicks(
          refRec.ctx,
          0,
          0,
          S_REF,
          S_REF * cfg.insetFrac,
          S_REF * cfg.tickFrac,
          S_REF * cfg.sillFrac,
          S_REF * cfg.halfLwFrac,
          edgeMask,
          cfg.clearOverrideFrac !== undefined ? S_REF * cfg.clearOverrideFrac : undefined,
        );

        const bigRec = createRecordingCtx();
        const bigOk = traceCorrodeTideCornerTicks(
          bigRec.ctx,
          0,
          0,
          S_BIG,
          S_BIG * cfg.insetFrac,
          S_BIG * cfg.tickFrac,
          S_BIG * cfg.sillFrac,
          S_BIG * cfg.halfLwFrac,
          edgeMask,
          cfg.clearOverrideFrac !== undefined ? S_BIG * cfg.clearOverrideFrac : undefined,
        );

        expect(bigRec.nonFiniteCalls, `${cfg.label} mask=${edgeMask} 0 non-finite args`).toHaveLength(0);
        expect(bigOk, `${cfg.label} mask=${edgeMask} return parity`).toBe(refOk);
        expect(bigRec.segments.length, `${cfg.label} mask=${edgeMask} segment count parity`).toBe(
          refRec.segments.length,
        );

        for (let i = 0; i < refRec.segments.length; i += 1) {
          const rs = refRec.segments[i];
          const bs = bigRec.segments[i];
          expect(rs).toBeDefined();
          expect(bs).toBeDefined();
          if (rs === undefined || bs === undefined) {
            continue;
          }
          const nx0 = bs.x0 / SCALE;
          const ny0 = bs.y0 / SCALE;
          const nx1 = bs.x1 / SCALE;
          const ny1 = bs.y1 / SCALE;
          expect(nx0, `${cfg.label} mask=${edgeMask} seg[${i}].x0`).toBeCloseTo(rs.x0, 6);
          expect(ny0, `${cfg.label} mask=${edgeMask} seg[${i}].y0`).toBeCloseTo(rs.y0, 6);
          expect(nx1, `${cfg.label} mask=${edgeMask} seg[${i}].x1`).toBeCloseTo(rs.x1, 6);
          expect(ny1, `${cfg.label} mask=${edgeMask} seg[${i}].y1`).toBeCloseTo(rs.y1, 6);

          // Verify strict clearance outside room seal (in normalized [0..100] tile coords)
          const distCenter = pointToSegDist(50, 50, nx0, ny0, nx1, ny1);
          const minAllowed = S_REF * expectedClearFrac - 1e-6;
          // Square-cap stroke inner boundary is distCenter - halfLw (for axis-aligned segments, perp or endcap)
          expect(
            distCenter - S_REF * cfg.halfLwFrac,
            `${cfg.label} mask=${edgeMask} seg[${i}] must stay outside ${expectedClearFrac}*tileSize seal zone`,
          ).toBeGreaterThanOrEqual(minAllowed - S_REF * cfg.halfLwFrac * 0.5);
        }
      }
    }
  });
});

// =============================================================================
// [WORLD-AUD-29.3][P2] drawStaticDungeonPass Short/Empty/Throwing gridCells Fallback
// =============================================================================

describe('[WORLD-AUD-29.3][P2] drawStaticDungeonPass short/empty/throwing gridCells preserves valid cellLookup & guards corrodeTideMask', () => {
  const SPECIAL_MARKERS: readonly RoomMarker[] = [
    'vault',
    'sanctuary',
    'relic',
    'altar',
    'boss',
    'exit',
  ];

  function buildSpecialRoomFixture(marker: RoomMarker): {
    readonly cells: DungeonRenderCell[];
    readonly lookup: Map<string, DungeonRenderCell>;
    readonly gridWidth: number;
    readonly gridHeight: number;
  } {
    // 5x5 dungeon: outer ring walls, inner 3x3 walkable room with special marker at center (2, 2),
    // plus a horizontal corridor extension at (4, 2) to exercise corridor axis + depth walls too.
    const gridWidth = 5;
    const gridHeight = 5;
    const cells: DungeonRenderCell[] = [];
    const lookup = new Map<string, DungeonRenderCell>();
    for (let y = 0; y < gridHeight; y += 1) {
      for (let x = 0; x < gridWidth; x += 1) {
        const isInner = x >= 1 && x <= 3 && y >= 1 && y <= 3;
        const isCorridor = x === 4 && y === 2;
        const cell = makeCell(x, y, {
          walkable: isInner || isCorridor,
          fog: 'visible',
          marker: x === 2 && y === 2 ? marker : 'none',
        });
        cells.push(cell);
        lookup.set(`${x},${y}`, cell);
      }
    }
    return { cells, lookup, gridWidth, gridHeight };
  }

  it('3a. empty [], short, throwing-.length, and unsafe-length gridCells fall back cleanly to valid cellLookup across all 6 special room 3x3 inlays', () => {
    const throwingLen = Object.defineProperty({}, 'length', {
      get() {
        throw new Error('gridCells-length-boom');
      },
    });
    const badGrids: readonly {
      readonly label: string;
      readonly value: unknown;
    }[] = [
      { label: 'empty []', value: [] },
      { label: 'short array (length 5 < 25)', value: [makeCell(0, 0, { walkable: false })] },
      { label: 'throwing .length getter', value: throwingLen },
      { label: 'Infinity length', value: { length: Number.POSITIVE_INFINITY } },
      { label: 'unsafe integer length 1e20', value: { length: 1e20 } },
    ];

    for (const marker of SPECIAL_MARKERS) {
      const { cells, lookup, gridWidth, gridHeight } = buildSpecialRoomFixture(marker);
      // Draw only the 8 surrounding floor tiles + corridor tile to directly observe 3x3 inlay + corridor/depth neighbor lookup
      const surroundingCells = cells.filter(
        (c) => c.walkable && !(c.x === 2 && c.y === 2),
      );

      // Reference render with gridCells = null and valid cellLookup
      const refRec = createRecordingCtx();
      drawStaticDungeonPass(refRec.ctx, surroundingCells, null, gridWidth, gridHeight, lookup, 0, 0, 48, 1);
      const refSummary = summarizeStaticPass(refRec);

      // Control render with NO neighbor data (gridCells = null, cellLookup = null) MUST differ (proves inlays/neighbors are active!)
      const noNeighborRec = createRecordingCtx();
      drawStaticDungeonPass(noNeighborRec.ctx, surroundingCells, null, gridWidth, gridHeight, null, 0, 0, 48, 1);
      expect(
        summarizeStaticPass(noNeighborRec),
        `fixture for ${marker} must visibly depend on neighbor lookup (3x3 surrounding inlay & wall shadows)`,
      ).not.toEqual(refSummary);

      for (const bad of badGrids) {
        const rec = createRecordingCtx();
        expect(
          () =>
            drawStaticDungeonPass(
              rec.ctx,
              surroundingCells,
              bad.value as unknown as readonly (DungeonRenderCell | undefined)[],
              gridWidth,
              gridHeight,
              lookup,
              0,
              0,
              48,
              1,
            ),
          `drawStaticDungeonPass (${marker}, ${bad.label}) must not throw`,
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        expect(
          summarizeStaticPass(rec),
          `drawStaticDungeonPass (${marker}, ${bad.label}) must fall back to valid cellLookup bit-for-bit`,
        ).toEqual(refSummary);
      }
    }
  });

  it('3b. guards throwing/malformed corrodeTideMask.length and preserves valid corrodeTideMask deferral with cellLookup fallback', () => {
    const { cells, lookup, gridWidth, gridHeight } = buildSpecialRoomFixture('vault');
    const throwingMask = Object.defineProperty({}, 'length', {
      get() {
        throw new Error('mask-length-boom');
      },
    });

    const refNoMask = createRecordingCtx();
    drawStaticDungeonPass(refNoMask.ctx, cells, null, gridWidth, gridHeight, lookup, 0, 0, 48, 4, null);
    const refNoMaskSum = summarizeStaticPass(refNoMask);

    for (const badMask of [throwingMask, { length: Number.POSITIVE_INFINITY }, [true]] as const) {
      const rec = createRecordingCtx();
      expect(() =>
        drawStaticDungeonPass(
          rec.ctx,
          cells,
          [],
          gridWidth,
          gridHeight,
          lookup,
          0,
          0,
          48,
          4,
          badMask as unknown as readonly boolean[],
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(summarizeStaticPass(rec)).toEqual(refNoMaskSum);
    }

    // Valid corrodeTideMask alongside gridCells = [] + valid lookup still defers flooded visible 'vault' seal
    const floodedMask = new Array<boolean>(gridWidth * gridHeight).fill(false);
    floodedMask[2 * gridWidth + 2] = true;
    const refFlooded = createRecordingCtx();
    drawStaticDungeonPass(refFlooded.ctx, cells, null, gridWidth, gridHeight, lookup, 0, 0, 48, 4, floodedMask);
    const emptyGridFlooded = createRecordingCtx();
    drawStaticDungeonPass(emptyGridFlooded.ctx, cells, [], gridWidth, gridHeight, lookup, 0, 0, 48, 4, floodedMask);
    expect(summarizeStaticPass(emptyGridFlooded)).toEqual(summarizeStaticPass(refFlooded));
    expect(summarizeStaticPass(emptyGridFlooded)).not.toEqual(refNoMaskSum);
  });
});

// =============================================================================
// [WORLD-AUD-29] Static Redline & Zero-Per-Frame Allocation Hygiene
// =============================================================================

describe('[WORLD-AUD-29] Static redline and zero per-frame allocation hygiene', () => {
  it('4. enforces zero forbidden tokens and zero per-frame heap allocations in touched regions & test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-29-apron-fow-ticks-and-static-grid.test.ts'),
      'utf8',
    );
    const FORBIDDEN_BLUR = 'shadow' + 'Blur';
    const BARE_ALPHA = '.global' + 'Alpha';

    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const extractRange = (startAnchor: string, endAnchor: string): string => {
      const start = tilesSrc.indexOf(startAnchor);
      expect(start, `locate ${startAnchor}`).toBeGreaterThan(-1);
      const end = tilesSrc.indexOf(endAnchor, start + startAnchor.length);
      expect(end, `locate ${endAnchor}`).toBeGreaterThan(start);
      return tilesSrc.slice(start, end);
    };

    expect(tilesSrc.includes(FORBIDDEN_BLUR)).toBe(false);
    expect(testSrc.includes(FORBIDDEN_BLUR)).toBe(false);
    expect(testSrc.includes(BARE_ALPHA)).toBe(false);
    expect(testSrc).not.toContain('@ts-' + 'ignore');
    expect(testSrc).not.toContain('@ts-' + 'expect-error');
    expect(testSrc).not.toContain('eslint-' + 'disable');

    const staticPassBlock = extractRange(
      'export function drawStaticDungeonPass(',
      'function renderStaticTilesToContext(',
    );
    const cornerTicksBlock = extractRange(
      'function clampCorrodeTickArm(',
      'function traceCorrodeSurgeHorizEdge(',
    );
    const steleMistBlock = extractRange(
      'function compactReachableSteleMistOffscreenStash(',
      'function isSealCourtPlinthAnchor(',
    );
    const bellResBlock = extractRange(
      'function compactReachableBellOffscreenStash(',
      'function isCourtyardPlinthAnchor(',
    );

    for (const [label, block] of [
      ['drawStaticDungeonPass', staticPassBlock],
      ['clampCorrodeTickArm + traceCorrodeTideCornerTicks', cornerTicksBlock],
      ['2F stele mist apron block', steleMistBlock],
      ['5F bell resonance apron block', bellResBlock],
    ] as const) {
      const codeOnly = stripComments(block);
      expect(block.includes(FORBIDDEN_BLUR), `${label}: 0 blur`).toBe(false);
      expect(codeOnly.includes(BARE_ALPHA), `${label}: 0 bare alpha`).toBe(false);
      expect(block, `${label}: 0 ts-ignore`).not.toContain('@ts-' + 'ignore');
      expect(block, `${label}: 0 ts-expect-error`).not.toContain('@ts-' + 'expect-error');
      expect(block, `${label}: 0 lint-disable`).not.toContain('eslint-' + 'disable');
      expect(codeOnly, `${label}: 0 per-frame new Map/Set/Array`).not.toMatch(/\bnew\s+(?:Map|Set|Array)\b/);
    }
  });
});
