import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  BELL_RESONANCE_CHIME_WAVE,
  COURTYARD_HEARTH_AMBER_WASH,
  COURTYARD_HEARTH_BRONZE_FILLET,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawCourtyardHearthGlowOverlay,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording Harness (Zero bare alpha writes, Zero blur)
// =============================================================================

const ALPHA_PROP = 'global' + 'Alpha';
const FORBIDDEN_BLUR = 'shadow' + 'Blur';

interface RecordedPoint {
  readonly x: number;
  readonly y: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedStroke {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly clipRects: readonly RecordedRect[];
}

interface RecordedFill {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly clipRects: readonly RecordedRect[];
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly fills: RecordedFill[];
  readonly clips: (readonly RecordedRect[])[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly getSaveDepth: () => number;
}

function createRecordingCtx(): RecordingCtxHandle {
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const clips: (readonly RecordedRect[])[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];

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
  let pendingPoints: RecordedPoint[] = [];
  let pendingArcs: RecordedArc[] = [];
  let pendingRects: RecordedRect[] = [];
  let activeClipRects: RecordedRect[] = [];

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
    readonly activeClipRects: RecordedRect[];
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
        activeClipRects: activeClipRects.slice(),
      });
    },
    restore(): void {
      saveDepth -= 1;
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
        activeClipRects = snap.activeClipRects;
      }
    },
    beginPath(): void {
      pendingPoints = [];
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      pendingPoints.push({ x: tx + x * sx, y: ty + y * sy });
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
      const rect: RecordedRect = {
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      };
      pendingRects.push(rect);
      pendingPoints.push({ x: rect.x, y: rect.y });
    },
    clip(): void {
      activeClipRects = pendingRects.slice();
      clips.push(activeClipRects.slice());
    },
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
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    fill(): void {
      fills.push({
        style: toStyle(fillStyle),
        alpha: alphaVal,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
        clipRects: activeClipRects.slice(),
      });
    },
    stroke(): void {
      strokes.push({
        style: toStyle(strokeStyle),
        alpha: alphaVal,
        lineWidth,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
        clipRects: activeClipRects.slice(),
      });
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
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
    clips,
    nonFiniteCalls,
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
    readonly isCorridor?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: overrides.walkable ?? true,
    fog: overrides.fog ?? 'visible',
    marker: overrides.marker ?? 'none',
    hasLantern: overrides.hasLantern ?? false,
    ...(overrides.isCorridor !== undefined ? { isCorridor: overrides.isCorridor } : {}),
  };
}

function buildGrid(
  width: number,
  height: number,
  cells: readonly DungeonRenderCell[],
): (DungeonRenderCell | undefined)[] {
  const grid = new Array<DungeonRenderCell | undefined>(width * height);
  for (const c of cells) {
    const gx = Math.round(c.x);
    const gy = Math.round(c.y);
    if (gx >= 0 && gx < width && gy >= 0 && gy < height) {
      grid[gy * width + gx] = c;
    }
  }
  return grid;
}

function buildLookup(cells: readonly DungeonRenderCell[]): Map<string, DungeonRenderCell> {
  const map = new Map<string, DungeonRenderCell>();
  for (const c of cells) {
    map.set(`${Math.round(c.x)},${Math.round(c.y)}`, c);
  }
  return map;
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

function createThrowingValuesLookup(
  getImpl: (key: string) => DungeonRenderCell | undefined = () => undefined,
): ReadonlyMap<string, DungeonRenderCell> {
  return {
    get: getImpl,
    values: () => {
      throw new Error('boom-values');
    },
  } as unknown as ReadonlyMap<string, DungeonRenderCell>;
}

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// [WORLD-AUD-32.1][P1] / @mon-core [R131-4][P1]
// 2F & 5F off-screen apron defer guards use coordinate presence + rounded (gx, gy)
// =============================================================================

describe('[WORLD-AUD-32.1][P1] / [R131-4][P1] 2F & 5F off-screen apron defer guards enforce coordinate presence with rounded (gx, gy)', () => {
  const MIST_SAMPLE_TIMES: readonly number[] = [0.3, 1.2, 2.1, 3.0, 3.9];
  const TIME_SEC = 1.25;
  const VP_W = 624;
  const VP_H = 480;
  const GRID_W = 24;
  const GRID_H = 12;

  it('1a. 2F focal landmark defer guard blocks stale/cloned/fractional FoW leaks via gridCells and cellLookup (Core R131 Repro 3C)', () => {
    const theme2 = FLOOR_THEMES[2];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const staleInt = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });
    const staleFrac = makeCell(19.1, 5.0, { fog: 'visible', marker: 'sanctuary' });

    const run2f = (
      vis: readonly DungeonRenderCell[],
      grid: readonly (DungeonRenderCell | undefined)[] | null,
      gridW: number,
      gridH: number,
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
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
          grid,
          gridW,
          gridH,
          lookup,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        for (const entry of summarizeMist(rec)) {
          out.push(`${sampleT}:${entry}`);
        }
      }
      return out;
    };

    // Baseline: authoritative visible focal at (19, 5) DOES emit mist
    const baseGrid = buildGrid(GRID_W, GRID_H, [onScreen, staleInt]);
    const baseLookup = buildLookup([onScreen, staleInt]);
    expect(run2f([onScreen, staleInt], baseGrid, GRID_W, GRID_H, null).length).toBeGreaterThan(0);
    expect(run2f([onScreen, staleInt], null, 0, 0, baseLookup).length).toBeGreaterThan(0);

    const overrides: readonly { readonly label: string; readonly authCell: DungeonRenderCell }[] = [
      { label: 'hidden FoW', authCell: makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' }) },
      { label: 'explored FoW', authCell: makeCell(19, 5, { fog: 'explored', marker: 'sanctuary' }) },
      { label: 'wall override', authCell: makeCell(19, 5, { walkable: false, fog: 'visible', marker: 'none' }) },
      { label: 'non-focal marker', authCell: makeCell(19, 5, { fog: 'visible', marker: 'none' }) },
    ];

    for (const tc of overrides) {
      const authGrid = buildGrid(GRID_W, GRID_H, [onScreen, tc.authCell]);
      const authLookup = buildLookup([onScreen, tc.authCell]);

      for (const [staleLabel, staleCell] of [
        ['integer (19,5)', staleInt],
        ['fractional (19.1,5.0)', staleFrac],
      ] as const) {
        expect(
          run2f([onScreen, staleCell], authGrid, GRID_W, GRID_H, null),
          `2F focal gridCells ${staleLabel} overridden by ${tc.label} must emit 0 mist`,
        ).toHaveLength(0);
        expect(
          run2f([onScreen, staleCell], null, 0, 0, authLookup),
          `2F focal cellLookup ${staleLabel} overridden by ${tc.label} must emit 0 mist`,
        ).toHaveLength(0);
      }
    }

    // Distinct cloned visible trailing off-screen focal in visibleWalkableCells must defer to canonical apron order
    const onScreenRim: DungeonRenderCell[] = [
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
    const leadingFocals: DungeonRenderCell[] = [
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
    const trailingAuth = makeCell(14, 9, { marker: 'vault' });
    const trailingClone = makeCell(14, 9, { marker: 'vault' });
    const allRim = [...leadingFocals, ...onScreenRim, trailingAuth];
    const rimGrid = buildGrid(16, 12, allRim);
    const rimLookup = buildLookup(allRim);

    const runRim = (
      vis: readonly DungeonRenderCell[],
      grid: readonly (DungeonRenderCell | undefined)[] | null,
      gw: number,
      gh: number,
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
    ): readonly string[] => {
      const out: string[] = [];
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          vis,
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
          grid,
          gw,
          gh,
          lookup,
          null,
        );
        for (const s of summarizeMist(rec)) {
          out.push(`${sampleT}:${s}`);
        }
      }
      return out;
    };

    const coldGridSum = runRim(onScreenRim, rimGrid, 16, 12, null);
    expect(coldGridSum.length).toBeGreaterThan(0);
    expect(
      runRim([trailingClone, ...onScreenRim], rimGrid, 16, 12, null),
      '2F focal gridCells cloned trailing off-screen cell must match cold canonical order',
    ).toEqual(coldGridSum);

    const coldLookupSum = runRim(onScreenRim, null, 0, 0, rimLookup);
    expect(coldLookupSum.length).toBeGreaterThan(0);
    expect(
      runRim([trailingClone, ...onScreenRim], null, 0, 0, rimLookup),
      '2F focal cellLookup cloned trailing off-screen cell must match cold canonical order',
    ).toEqual(coldLookupSum);

    // Controls: on-screen focal AND extra off-screen focal absent from grid/lookup MUST NOT be dropped
    const onScreenFocal = makeCell(18, 5, { marker: 'sanctuary' });
    const onScreenGrid = buildGrid(GRID_W, GRID_H, [onScreenFocal]);
    expect(run2f([onScreenFocal], onScreenGrid, GRID_W, GRID_H, null).length).toBeGreaterThan(0);

    const gridMissingOffscreen = buildGrid(GRID_W, GRID_H, [onScreen]);
    const lookupMissingOffscreen = buildLookup([onScreen]);
    expect(
      run2f([onScreen, staleInt], gridMissingOffscreen, GRID_W, GRID_H, null).length,
      '2F off-screen focal absent from gridCells must still emit',
    ).toBeGreaterThan(0);
    expect(
      run2f([onScreen, staleInt], null, 0, 0, lookupMissingOffscreen).length,
      '2F off-screen focal absent from cellLookup must still emit',
    ).toBeGreaterThan(0);
  });

  it('1b. 2F ambient cloister lattice defer guard blocks stale/cloned/fractional FoW leaks via gridCells and cellLookup', () => {
    const theme2 = FLOOR_THEMES[2];
    // On-screen (18, 3): (18 + 6) % 5 = 4 !== 0; off-screen lattice (19, 3): (19 + 6) % 5 === 0.
    const onScreen = makeCell(18, 3, { marker: 'none' });
    const staleInt = makeCell(19, 3, { fog: 'visible', marker: 'none' });
    const staleFrac = makeCell(19.1, 3.0, { fog: 'visible', marker: 'none' });

    const run2f = (
      vis: readonly DungeonRenderCell[],
      grid: readonly (DungeonRenderCell | undefined)[] | null,
      gridW: number,
      gridH: number,
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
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
          grid,
          gridW,
          gridH,
          lookup,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        for (const entry of summarizeMist(rec)) {
          out.push(`${sampleT}:${entry}`);
        }
      }
      return out;
    };

    const baseGrid = buildGrid(GRID_W, GRID_H, [onScreen, staleInt]);
    const baseLookup = buildLookup([onScreen, staleInt]);
    expect(run2f([onScreen, staleInt], baseGrid, GRID_W, GRID_H, null).length).toBeGreaterThan(0);
    expect(run2f([onScreen, staleInt], null, 0, 0, baseLookup).length).toBeGreaterThan(0);

    const overrides: readonly { readonly label: string; readonly authCell: DungeonRenderCell }[] = [
      { label: 'hidden FoW', authCell: makeCell(19, 3, { fog: 'hidden', marker: 'none' }) },
      { label: 'explored FoW', authCell: makeCell(19, 3, { fog: 'explored', marker: 'none' }) },
      { label: 'wall override', authCell: makeCell(19, 3, { walkable: false, fog: 'visible', marker: 'none' }) },
    ];

    for (const tc of overrides) {
      const authGrid = buildGrid(GRID_W, GRID_H, [onScreen, tc.authCell]);
      const authLookup = buildLookup([onScreen, tc.authCell]);

      for (const [staleLabel, staleCell] of [
        ['integer (19,3)', staleInt],
        ['fractional (19.1,3.0)', staleFrac],
      ] as const) {
        expect(
          run2f([onScreen, staleCell], authGrid, GRID_W, GRID_H, null),
          `2F lattice gridCells ${staleLabel} overridden by ${tc.label} must emit 0 mist`,
        ).toHaveLength(0);
        expect(
          run2f([onScreen, staleCell], null, 0, 0, authLookup),
          `2F lattice cellLookup ${staleLabel} overridden by ${tc.label} must emit 0 mist`,
        ).toHaveLength(0);
      }
    }

    // Cloned trailing off-screen lattice tile defers to canonical apron order
    const onScreenLat: DungeonRenderCell[] = [];
    const leadingLat: DungeonRenderCell[] = [];
    for (const y of [3, 8, 13, 18, 23]) {
      leadingLat.push(makeCell(14, y));
      onScreenLat.push(makeCell(13, y));
    }
    for (const y of [5, 10, 15, 20]) {
      leadingLat.push(makeCell(0, y));
      onScreenLat.push(makeCell(1, y));
    }
    onScreenLat.push(makeCell(1, 25));
    const trailingAuth = makeCell(0, 25);
    const trailingClone = makeCell(0, 25);
    const allLat = [...leadingLat, ...onScreenLat, trailingAuth];
    const latGrid = buildGrid(16, 27, allLat);
    const latLookup = buildLookup(allLat);

    const runLat = (
      vis: readonly DungeonRenderCell[],
      grid: readonly (DungeonRenderCell | undefined)[] | null,
      gw: number,
      gh: number,
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
    ): readonly string[] => {
      const out: string[] = [];
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          vis,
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
          grid,
          gw,
          gh,
          lookup,
          null,
        );
        for (const s of summarizeMist(rec)) {
          out.push(`${sampleT}:${s}`);
        }
      }
      return out;
    };

    const coldLatGrid = runLat(onScreenLat, latGrid, 16, 27, null);
    expect(coldLatGrid.length).toBeGreaterThan(0);
    expect(runLat([trailingClone, ...onScreenLat], latGrid, 16, 27, null)).toEqual(coldLatGrid);

    const coldLatLookup = runLat(onScreenLat, null, 0, 0, latLookup);
    expect(coldLatLookup.length).toBeGreaterThan(0);
    expect(runLat([trailingClone, ...onScreenLat], null, 0, 0, latLookup)).toEqual(coldLatLookup);
  });

  it('1c. 5F Bell Gallery focal defer guard blocks stale/cloned/fractional FoW leaks via gridCells and cellLookup (Core R131 Repro 3C)', () => {
    const theme5 = FLOOR_THEMES[5];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const staleInt = makeCell(19, 5, { fog: 'visible', marker: 'boss' });
    const staleFrac = makeCell(19.1, 5.0, { fog: 'visible', marker: 'boss' });

    const run5f = (
      vis: readonly DungeonRenderCell[],
      grid: readonly (DungeonRenderCell | undefined)[] | null,
      gridW: number,
      gridH: number,
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
    ): readonly string[] => {
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        vis,
        -288,
        -24,
        48,
        theme5,
        TIME_SEC,
        undefined,
        undefined,
        VP_W,
        VP_H,
        grid,
        gridW,
        gridH,
        lookup,
        null,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      return summarizeBell(rec);
    };

    const baseGrid = buildGrid(GRID_W, GRID_H, [onScreen, staleInt]);
    const baseLookup = buildLookup([onScreen, staleInt]);
    expect(run5f([onScreen, staleInt], baseGrid, GRID_W, GRID_H, null).length).toBeGreaterThan(0);
    expect(run5f([onScreen, staleInt], null, 0, 0, baseLookup).length).toBeGreaterThan(0);

    const overrides: readonly { readonly label: string; readonly authCell: DungeonRenderCell }[] = [
      { label: 'hidden FoW', authCell: makeCell(19, 5, { fog: 'hidden', marker: 'boss' }) },
      { label: 'explored FoW', authCell: makeCell(19, 5, { fog: 'explored', marker: 'boss' }) },
      { label: 'wall override', authCell: makeCell(19, 5, { walkable: false, fog: 'visible', marker: 'none' }) },
      { label: 'non-focal marker', authCell: makeCell(19, 5, { fog: 'visible', marker: 'none' }) },
    ];

    for (const tc of overrides) {
      const authGrid = buildGrid(GRID_W, GRID_H, [onScreen, tc.authCell]);
      const authLookup = buildLookup([onScreen, tc.authCell]);

      for (const [staleLabel, staleCell] of [
        ['integer (19,5)', staleInt],
        ['fractional (19.1,5.0)', staleFrac],
      ] as const) {
        expect(
          run5f([onScreen, staleCell], authGrid, GRID_W, GRID_H, null),
          `5F focal gridCells ${staleLabel} overridden by ${tc.label} must emit 0 resonance`,
        ).toHaveLength(0);
        expect(
          run5f([onScreen, staleCell], null, 0, 0, authLookup),
          `5F focal cellLookup ${staleLabel} overridden by ${tc.label} must emit 0 resonance`,
        ).toHaveLength(0);
      }
    }

    // Distinct cloned trailing S-apron focal must defer to canonical N-apron order
    const onScreen5f: DungeonRenderCell[] = [
      makeCell(2, 1),
      makeCell(4, 1),
      makeCell(6, 1),
      makeCell(8, 1),
      makeCell(6, 9),
    ];
    const northFocals: DungeonRenderCell[] = [];
    for (let x = 2; x <= 8; x += 1) {
      northFocals.push(makeCell(x, 0, { marker: 'boss' }));
    }
    const southAuth = makeCell(6, 10, { marker: 'altar' });
    const southClone = makeCell(6, 10, { marker: 'altar' });
    const all5f = [...northFocals, ...onScreen5f, southAuth];
    const grid5f = buildGrid(12, 12, all5f);
    const lookup5f = buildLookup(all5f);

    const run5fRim = (
      vis: readonly DungeonRenderCell[],
      grid: readonly (DungeonRenderCell | undefined)[] | null,
      gw: number,
      gh: number,
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
    ): readonly string[] => {
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        vis,
        -48,
        -48,
        48,
        theme5,
        TIME_SEC,
        undefined,
        undefined,
        720,
        432,
        grid,
        gw,
        gh,
        lookup,
        null,
      );
      return summarizeBell(rec);
    };

    const coldGrid5f = run5fRim(onScreen5f, grid5f, 12, 12, null);
    expect(coldGrid5f.length).toBeGreaterThan(0);
    expect(run5fRim([southClone, ...onScreen5f], grid5f, 12, 12, null)).toEqual(coldGrid5f);

    const coldLookup5f = run5fRim(onScreen5f, null, 0, 0, lookup5f);
    expect(coldLookup5f.length).toBeGreaterThan(0);
    expect(run5fRim([southClone, ...onScreen5f], null, 0, 0, lookup5f)).toEqual(coldLookup5f);

    // Controls: on-screen focal AND extra off-screen focal absent from grid/lookup MUST still emit
    const onScreenBoss = makeCell(18, 5, { marker: 'boss' });
    expect(
      run5f([onScreenBoss], buildGrid(GRID_W, GRID_H, [onScreenBoss]), GRID_W, GRID_H, null).length,
    ).toBeGreaterThan(0);
    expect(
      run5f([onScreen, staleInt], buildGrid(GRID_W, GRID_H, [onScreen]), GRID_W, GRID_H, null).length,
    ).toBeGreaterThan(0);
    expect(
      run5f([onScreen, staleInt], null, 0, 0, buildLookup([onScreen])).length,
    ).toBeGreaterThan(0);
  });
});

// =============================================================================
// [WORLD-AUD-32.2][P2] / @mon-core [R131-5][P2]
// 2F & 5F tryCollect*CoordCell throwing-values() fallback reverse last-wins
// =============================================================================

describe('[WORLD-AUD-32.2][P2] / [R131-5][P2] 2F & 5F tryCollect*CoordCell throwing-values() fallback enforces reverse last-wins & fail-closed FoW', () => {
  const MIST_SAMPLE_TIMES: readonly number[] = [0.3, 1.2, 2.1, 3.0, 3.9];
  const TIME_SEC = 1.25;
  const VP_W = 624;
  const VP_H = 480;

  it('2a. Core R131 Repro 3A: 5F tryCollectBellResonanceCoordCell throwing-values() fallback (allCells === null) uses reverse last-wins', () => {
    const theme5 = FLOOR_THEMES[5];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const visPlayer = makeCell(19, 5, { fog: 'visible', marker: 'none' });
    const throwingLookup = createThrowingValuesLookup();

    const run5fPlayer = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      px: number,
      py: number,
    ): readonly string[] => {
      const rec = createRecordingCtx();
      expect(() =>
        drawBellGalleryResonanceOverlay(
          rec.ctx,
          vis,
          -288,
          -24,
          48,
          theme5,
          TIME_SEC,
          px,
          py,
          VP_W,
          VP_H,
          null,
          0,
          0,
          lookup,
          null,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      return summarizeBell(rec);
    };

    const baseline = run5fPlayer([onScreen, visPlayer], throwingLookup, 19, 5);
    expect(baseline.length, 'baseline 5F off-screen visible player must emit resonance').toBeGreaterThan(0);

    // [visible, hidden/explored/wall] must fail-closed with 0 strokes
    const overrides: readonly { readonly label: string; readonly tail: DungeonRenderCell }[] = [
      { label: 'hidden', tail: makeCell(19, 5, { fog: 'hidden' }) },
      { label: 'explored', tail: makeCell(19, 5, { fog: 'explored' }) },
      { label: 'wall', tail: makeCell(19, 5, { walkable: false, fog: 'visible' }) },
    ];
    for (const tc of overrides) {
      expect(
        run5fPlayer([onScreen, visPlayer, tc.tail], throwingLookup, 19, 5),
        `5F player fallback [visible, ${tc.label}] must emit 0 resonance strokes`,
      ).toHaveLength(0);
    }

    // [R62.1] Exact-coord fractional duplicate [visible@19.1, hidden@19.1] -> 0 strokes,
    // while distinct fractional sibling [visible@19.1, hidden@18.9] preserves (19.1, 5.0)!
    expect(
      run5fPlayer(
        [
          onScreen,
          makeCell(19.1, 5.0, { fog: 'visible' }),
          makeCell(19.1, 5.0, { fog: 'hidden' }),
        ],
        throwingLookup,
        19,
        5,
      ),
      '5F player fallback exact fractional [visible@19.1, hidden@19.1] must emit 0 strokes',
    ).toHaveLength(0);
    expect(
      run5fPlayer(
        [
          onScreen,
          makeCell(19.1, 5.0, { fog: 'visible' }),
          makeCell(18.9, 5.0, { fog: 'hidden' }),
        ],
        throwingLookup,
        19,
        5,
      ).length,
      '5F player fallback distinct fractional sibling [visible@19.1, hidden@18.9] must preserve (19.1, 5.0)',
    ).toBeGreaterThan(0);

    // Reverse [hidden, visible] -> matches baseline bit-for-bit
    expect(
      run5fPlayer([onScreen, makeCell(19, 5, { fog: 'hidden' }), visPlayer], throwingLookup, 19, 5),
    ).toEqual(baseline);

    // No-apron (!useFullGridApron) path also enforces last-wins on duplicate coords
    expect(
      run5fPlayer(
        [makeCell(18, 5, { fog: 'visible' }), makeCell(18, 5, { fog: 'hidden' })],
        null,
        18,
        5,
      ),
      '5F no-apron player [visible, hidden] must emit 0 strokes',
    ).toHaveLength(0);

    // Hostile throwing element in visibleWalkableCells does not crash fallback
    const hostileVis: DungeonRenderCell[] = [onScreen, visPlayer];
    Object.defineProperty(hostileVis, 2, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('boom-vis-elem');
      },
    });
    hostileVis.length = 3;
    expect(run5fPlayer(hostileVis, throwingLookup, 19, 5)).toEqual(baseline);
  });

  it('2b. Core R131 Repro 3B: 2F tryCollectSteleMistCoordCell throwing-values() fallback (allCells === null) uses reverse last-wins for braziers and player', () => {
    const theme2 = FLOOR_THEMES[2];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const visCell = makeCell(19, 5, { fog: 'visible', marker: 'none' });
    const throwingLookup = createThrowingValuesLookup();

    const run2fCoord = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      mode: 'brazier' | 'player',
      targetX: number,
      targetY: number,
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
            mode === 'player' ? targetX : undefined,
            mode === 'player' ? targetY : undefined,
            VP_W,
            VP_H,
            mode === 'brazier' ? [{ x: targetX, y: targetY, state: 'unlit' }] : undefined,
            null,
            0,
            0,
            lookup,
            null,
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

    for (const mode of ['brazier', 'player'] as const) {
      const baseline = run2fCoord([onScreen, visCell], throwingLookup, mode, 19, 5);
      expect(baseline.length, `baseline 2F ${mode} must emit mist`).toBeGreaterThan(0);

      for (const [label, tail] of [
        ['hidden', makeCell(19, 5, { fog: 'hidden' })],
        ['explored', makeCell(19, 5, { fog: 'explored' })],
        ['wall', makeCell(19, 5, { walkable: false, fog: 'visible' })],
      ] as const) {
        expect(
          run2fCoord([onScreen, visCell, tail], throwingLookup, mode, 19, 5),
          `2F ${mode} fallback [visible, ${label}] must emit 0 mist`,
        ).toHaveLength(0);
      }

      // [R62.1] Exact-coord fractional duplicate [visible@19.1, hidden@19.1] -> 0 mist,
      // while distinct fractional sibling [visible@19.1, hidden@18.9] preserves (19.1, 5.0)!
      expect(
        run2fCoord(
          [
            onScreen,
            makeCell(19.1, 5.0, { fog: 'visible' }),
            makeCell(19.1, 5.0, { fog: 'hidden' }),
          ],
          throwingLookup,
          mode,
          19,
          5,
        ),
        `2F ${mode} fallback exact fractional [visible@19.1, hidden@19.1] must emit 0 mist`,
      ).toHaveLength(0);
      const fracSiblingMist = run2fCoord(
        [
          onScreen,
          makeCell(19.1, 5.0, { fog: 'visible' }),
          makeCell(18.9, 5.0, { fog: 'hidden' }),
        ],
        throwingLookup,
        mode,
        19,
        5,
      );
      if (mode === 'player') {
        expect(
          fracSiblingMist.length,
          '2F player fallback distinct fractional sibling [visible@19.1, hidden@18.9] must preserve (19.1, 5.0)',
        ).toBeGreaterThan(0);
      } else {
        expect(
          fracSiblingMist,
          '2F brazier fallback requires exact integer coord (fractional sibling emits 0 mist)',
        ).toHaveLength(0);
      }

      // Reverse [hidden, visible] -> matches baseline bit-for-bit
      expect(
        run2fCoord([onScreen, makeCell(19, 5, { fog: 'hidden' }), visCell], throwingLookup, mode, 19, 5),
      ).toEqual(baseline);

      // No-apron (!useFullGridApron) path also enforces last-wins
      expect(
        run2fCoord(
          [makeCell(18, 5, { fog: 'visible' }), makeCell(18, 5, { fog: 'hidden' })],
          null,
          mode,
          18,
          5,
        ),
        `2F no-apron ${mode} [visible, hidden] must emit 0 mist`,
      ).toHaveLength(0);
    }
  });
});

// =============================================================================
// [WORLD-AUD-32.3][P2]
// populateApronAllCellsLookup guards cells[i] / candidate.x / candidate.y reads
// =============================================================================

describe('[WORLD-AUD-32.3][P2] populateApronAllCellsLookup survives hostile element and coordinate property getters', () => {
  const MIST_SAMPLE_TIMES: readonly number[] = [0.3, 1.2, 2.1, 3.0, 3.9];
  const TIME_SEC = 1.25;
  const VP_W = 624;
  const VP_H = 480;

  function makeHostileAllCellsVariants(
    validCells: readonly DungeonRenderCell[],
  ): readonly { readonly label: string; readonly list: readonly DungeonRenderCell[] }[] {
    // 1. Throwing array index getter before valid off-screen emitter
    const throwingIndexArr: DungeonRenderCell[] = [];
    throwingIndexArr[0] = validCells[0] as DungeonRenderCell;
    Object.defineProperty(throwingIndexArr, 1, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('boom-cells-index');
      },
    });
    for (let i = 1; i < validCells.length; i += 1) {
      throwingIndexArr[i + 1] = validCells[i] as DungeonRenderCell;
    }

    // 2. Hostile cell with throwing x getter
    const throwingXCell = {
      get x(): number {
        throw new Error('boom-cand-x');
      },
      y: 5,
      walkable: true,
      fog: 'visible',
      marker: 'sanctuary',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    // 3. Hostile cell with throwing y getter
    const throwingYCell = {
      x: 19,
      get y(): number {
        throw new Error('boom-cand-y');
      },
      walkable: true,
      fog: 'visible',
      marker: 'sanctuary',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    // 4. Hostile cell with valid coords and throwing fog getter
    const throwingFogCell = {
      x: 19,
      y: 4,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-cand-fog');
      },
      marker: 'sanctuary',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    return [
      { label: 'throwing cells[i] getter', list: throwingIndexArr },
      { label: 'throwing candidate.x getter', list: [validCells[0] as DungeonRenderCell, throwingXCell, ...validCells.slice(1)] },
      { label: 'throwing candidate.y getter', list: [validCells[0] as DungeonRenderCell, throwingYCell, ...validCells.slice(1)] },
      { label: 'throwing candidate.fog getter', list: [validCells[0] as DungeonRenderCell, throwingFogCell, ...validCells.slice(1)] },
    ];
  }

  it('3a. 2F Stele Mist and 5F Bell Resonance survive hostile allCells getters in both useAllCells and throwing-values fallback', () => {
    const theme2 = FLOOR_THEMES[2];
    const theme5 = FLOOR_THEMES[5];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const focal2f = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });
    const focal5f = makeCell(19, 5, { fog: 'visible', marker: 'boss' });
    const throwingLookup = createThrowingValuesLookup();

    // 2F clean baseline
    const run2fAll = (
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      all: readonly DungeonRenderCell[],
    ): readonly string[] => {
      const out: string[] = [];
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx();
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            [onScreen],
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

    const base2f = run2fAll(null, [onScreen, focal2f]);
    expect(base2f.length).toBeGreaterThan(0);

    for (const variant of makeHostileAllCellsVariants([onScreen, focal2f])) {
      expect(
        run2fAll(null, variant.list),
        `2F useAllCells (${variant.label}) must skip hostile entry and emit remaining valid focal`,
      ).toEqual(base2f);
      expect(
        run2fAll(throwingLookup, variant.list),
        `2F throwing-values fallback (${variant.label}) must skip hostile entry and emit remaining valid focal`,
      ).toEqual(base2f);
    }

    // 5F clean baseline
    const run5fAll = (
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      all: readonly DungeonRenderCell[],
    ): readonly string[] => {
      const rec = createRecordingCtx();
      expect(() =>
        drawBellGalleryResonanceOverlay(
          rec.ctx,
          [onScreen],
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
          lookup,
          all,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      return summarizeBell(rec);
    };

    const base5f = run5fAll(null, [onScreen, focal5f]);
    expect(base5f.length).toBeGreaterThan(0);

    for (const variant of makeHostileAllCellsVariants([onScreen, focal5f])) {
      expect(
        run5fAll(null, variant.list),
        `5F useAllCells (${variant.label}) must skip hostile entry and emit remaining valid focal`,
      ).toEqual(base5f);
      expect(
        run5fAll(throwingLookup, variant.list),
        `5F throwing-values fallback (${variant.label}) must skip hostile entry and emit remaining valid focal`,
      ).toEqual(base5f);
    }
  });

  it('3b. (R2 P2-1) 2F and 5F safeLookupMap.values() coord lookup fails closed on throwing matchedCandidate.fog and ignores hostile sibling x without leaking stale visible FoW', () => {
    const theme2 = FLOOR_THEMES[2];
    const theme5 = FLOOR_THEMES[5];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const staleVisibleOff = makeCell(19, 5, { fog: 'visible', marker: 'none' });

    const throwingFogAtFrac = {
      x: 19.1,
      y: 5,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-matched-fog');
      },
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const hostileSibling = {
      get x(): number {
        throw new Error('boom-sibling-x');
      },
      y: 5,
      walkable: true,
      fog: 'visible',
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const hiddenAtFrac = makeCell(19.1, 5, { fog: 'hidden', marker: 'none' });

    const lookupThrowingMatched = new Map<string, DungeonRenderCell>([
      ['18,5', onScreen],
      ['19.1,5', throwingFogAtFrac],
    ]);
    const lookupHostileSibling = new Map<string, DungeonRenderCell>([
      ['18,5', onScreen],
      ['19.1,5', hiddenAtFrac],
      ['5,5', hostileSibling],
    ]);

    for (const [label, lookup] of [
      ['throwing matchedCandidate.fog', lookupThrowingMatched],
      ['hostile sibling x after hidden match', lookupHostileSibling],
    ] as const) {
      // 2F player at off-screen (19, 5)
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec2f = createRecordingCtx();
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec2f.ctx,
            [onScreen, staleVisibleOff],
            -288,
            -24,
            48,
            theme2,
            sampleT,
            19,
            5,
            VP_W,
            VP_H,
            undefined,
            null,
            0,
            0,
            lookup,
            null,
          ),
        ).not.toThrow();
        expect(rec2f.getSaveDepth()).toBe(0);
        expect(rec2f.fills.length + rec2f.strokes.length, `2F ${label} t=${sampleT}: 0 FoW leak`).toBe(0);
      }

      // 5F player at off-screen (19, 5)
      const rec5f = createRecordingCtx();
      expect(() =>
        drawBellGalleryResonanceOverlay(
          rec5f.ctx,
          [onScreen, staleVisibleOff],
          -288,
          -24,
          48,
          theme5,
          TIME_SEC,
          19,
          5,
          VP_W,
          VP_H,
          null,
          0,
          0,
          lookup,
          null,
        ),
      ).not.toThrow();
      expect(rec5f.getSaveDepth()).toBe(0);
      expect(rec5f.strokes.length, `5F ${label}: 0 FoW leak`).toBe(0);
    }
  });

  it('3c. (R2 P2-2) 2F and 5F directCell reads in tryCollect*CoordCell survive throwing getters on gridCells and cellLookup.get without aborting valid siblings', () => {
    const theme2 = FLOOR_THEMES[2];
    const theme5 = FLOOR_THEMES[5];
    const onScreen2f = makeCell(18, 5, { fog: 'visible', marker: 'sanctuary' });
    const onScreen5f = makeCell(18, 5, { fog: 'visible', marker: 'boss' });
    const throwingDirectCell = {
      x: 19,
      y: 5,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-direct-fog');
      },
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const gridW = 24;
    const gridH = 12;
    const grid2f = new Array<DungeonRenderCell | undefined>(gridW * gridH);
    grid2f[5 * gridW + 18] = onScreen2f;
    grid2f[5 * gridW + 19] = throwingDirectCell;

    const lookup2f = new Map<string, DungeonRenderCell>([
      ['18,5', onScreen2f],
      ['19,5', throwingDirectCell],
    ]);

    for (const [label, gCells, gW, gH, lkp] of [
      ['gridCells', grid2f, gridW, gridH, null],
      ['cellLookup.get', null, 0, 0, lookup2f],
    ] as const) {
      let total2fOps = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec2f = createRecordingCtx();
        expect(
          () =>
            drawSteleCloisterMistDriftOverlay(
              rec2f.ctx,
              [onScreen2f],
              -288,
              -24,
              48,
              theme2,
              sampleT,
              19,
              5,
              VP_W,
              VP_H,
              undefined,
              gCells,
              gW,
              gH,
              lkp,
              null,
            ),
          `2F ${label} must not throw on hostile directCell`,
        ).not.toThrow();
        expect(rec2f.getSaveDepth()).toBe(0);
        total2fOps += rec2f.fills.length + rec2f.strokes.length;
      }
      expect(total2fOps, `2F ${label} must still render valid on-screen focal`).toBeGreaterThan(0);
    }

    const grid5f = new Array<DungeonRenderCell | undefined>(gridW * gridH);
    grid5f[5 * gridW + 18] = onScreen5f;
    grid5f[5 * gridW + 19] = throwingDirectCell;
    const lookup5f = new Map<string, DungeonRenderCell>([
      ['18,5', onScreen5f],
      ['19,5', throwingDirectCell],
    ]);

    for (const [label, gCells, gW, gH, lkp] of [
      ['gridCells', grid5f, gridW, gridH, null],
      ['cellLookup.get', null, 0, 0, lookup5f],
    ] as const) {
      const rec5f = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            rec5f.ctx,
            [onScreen5f],
            -288,
            -24,
            48,
            theme5,
            TIME_SEC,
            19,
            5,
            VP_W,
            VP_H,
            gCells,
            gW,
            gH,
            lkp,
            null,
          ),
        `5F ${label} must not throw on hostile directCell`,
      ).not.toThrow();
      expect(rec5f.getSaveDepth()).toBe(0);
      expect(rec5f.strokes.length, `5F ${label} must still render valid on-screen focal`).toBeGreaterThan(0);
    }
  });

  it('3d. (R2 P2-3) 2F and 5F apron scans consult authoritative safeCellLookup.get() when cellLookup.values() throws and allCells is non-null', () => {
    const theme2 = FLOOR_THEMES[2];
    const theme5 = FLOOR_THEMES[5];
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const staleFocal2f = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });
    const hiddenFocal2f = makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' });
    const staleFocal5f = makeCell(19, 5, { fog: 'visible', marker: 'boss' });
    const hiddenFocal5f = makeCell(19, 5, { fog: 'hidden', marker: 'boss' });

    const makeThrowingValuesMapWithOverride = (
      hiddenCell: DungeonRenderCell,
    ): ReadonlyMap<string, DungeonRenderCell> => {
      const m = new Map<string, DungeonRenderCell>([
        ['18,5', onScreen],
        ['19,5', hiddenCell],
      ]);
      Object.defineProperty(m, 'values', {
        value: () => {
          throw new Error('boom-values-with-allCells');
        },
        configurable: true,
      });
      return m;
    };

    const lookup2f = makeThrowingValuesMapWithOverride(hiddenFocal2f);
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const rec2f = createRecordingCtx();
      expect(() =>
        drawSteleCloisterMistDriftOverlay(
          rec2f.ctx,
          [onScreen, staleFocal2f],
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
          lookup2f,
          [onScreen, staleFocal2f],
        ),
      ).not.toThrow();
      expect(rec2f.getSaveDepth()).toBe(0);
      expect(rec2f.fills.length + rec2f.strokes.length, `2F t=${sampleT}: authoritative hidden cellLookup.get must suppress stale allCells focal`).toBe(0);
    }

    const lookup5f = makeThrowingValuesMapWithOverride(hiddenFocal5f);
    const rec5f = createRecordingCtx();
    expect(() =>
      drawBellGalleryResonanceOverlay(
        rec5f.ctx,
        [onScreen, staleFocal5f],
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
        lookup5f,
        [onScreen, staleFocal5f],
      ),
    ).not.toThrow();
    expect(rec5f.getSaveDepth()).toBe(0);
    expect(rec5f.strokes.length, '5F: authoritative hidden cellLookup.get must suppress stale allCells focal').toBe(0);
  });
});

// =============================================================================
// [WORLD-AUD-32.4][P2] (aligned in [WORLD-AUD-59.3] to exact normCellX/normCellY)
// drawCourtyardHearthGlowOverlay Step 7 exact-coord clip rects align with emitters
// =============================================================================

describe('[WORLD-AUD-32.4][P2] drawCourtyardHearthGlowOverlay Step 7 clip rects align with exact-coordinate emitter centers without FoW bleed', () => {
  const theme1 = FLOOR_THEMES[1];
  const TILE_SIZE = 48;

  it('4a. aligns fractional-coord hearth clip rect with exact emitter center without slicing, FoW bleed, or breaking horizontal run-merging', () => {
    // Case A: Single fractional lantern floor cell at (3.4, 2.4) -> exact tile [163.2, 115.2, 48, 48]
    const fracRec = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      fracRec.ctx,
      [makeCell(3.4, 2.4, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      theme1,
      1.1,
      undefined,
      undefined,
      480,
      360,
    );
    expect(fracRec.getSaveDepth()).toBe(0);
    expect(fracRec.nonFiniteCalls).toHaveLength(0);
    expect(fracRec.clips).toHaveLength(1);
    const clipRectsA = fracRec.clips[0];
    expect(clipRectsA).toHaveLength(1);
    expect(clipRectsA?.[0]?.x).toBeCloseTo(3.4 * TILE_SIZE, 6);
    expect(clipRectsA?.[0]?.y).toBeCloseTo(2.4 * TILE_SIZE, 6);
    expect(clipRectsA?.[0]?.w).toBe(TILE_SIZE);
    expect(clipRectsA?.[0]?.h).toBe(TILE_SIZE);

    const amberFills = fracRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH);
    const bronzeStrokes = fracRec.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET);
    expect(amberFills).toHaveLength(1);
    expect(bronzeStrokes).toHaveLength(1);

    // Every emitted vertex of Pass A and Pass B must lie strictly inside the exact clip rect [163.2..211.2] x [115.2..163.2]
    const rectA = clipRectsA?.[0];
    expect(rectA).toBeDefined();
    if (rectA !== undefined) {
      for (const op of [...amberFills, ...bronzeStrokes]) {
        expect(op.points.length).toBeGreaterThan(0);
        for (const pt of op.points) {
          expect(pt.x).toBeGreaterThanOrEqual(rectA.x);
          expect(pt.x).toBeLessThanOrEqual(rectA.x + rectA.w);
          expect(pt.y).toBeGreaterThanOrEqual(rectA.y);
          expect(pt.y).toBeLessThanOrEqual(rectA.y + rectA.h);
        }
      }
    }

    // Case B: Viewport right-edge fractional tile (0.49, 0): exact rx = 0.49 * 48 = 23.52.
    // Strictly off-screen at vpW = 22 (0 ops), and visible with exact aligned clip at vpW = 28 (cx - reach ~= 25.915 < 28).
    const edgeOffRec = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      edgeOffRec.ctx,
      [makeCell(0.49, 0, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      theme1,
      1.1,
      undefined,
      undefined,
      22,
      48,
    );
    expect(edgeOffRec.getSaveDepth()).toBe(0);
    expect(edgeOffRec.nonFiniteCalls).toHaveLength(0);
    expect(edgeOffRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(0);
    expect(edgeOffRec.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET)).toHaveLength(0);

    const edgeRec = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      edgeRec.ctx,
      [makeCell(0.49, 0, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      theme1,
      1.1,
      undefined,
      undefined,
      28,
      48,
    );
    expect(edgeRec.getSaveDepth()).toBe(0);
    expect(edgeRec.nonFiniteCalls).toHaveLength(0);
    expect(edgeRec.fills.filter((f) => f.style === COURTYARD_HEARTH_AMBER_WASH)).toHaveLength(1);
    expect(edgeRec.strokes.filter((s) => s.style === COURTYARD_HEARTH_BRONZE_FILLET)).toHaveLength(1);
    expect(edgeRec.clips[0]).toHaveLength(1);
    expect(edgeRec.clips[0]?.[0]?.x).toBeCloseTo(0.49 * TILE_SIZE, 6);
    expect(edgeRec.clips[0]?.[0]?.y).toBe(0);
    expect(edgeRec.clips[0]?.[0]?.w).toBe(TILE_SIZE);
    expect(edgeRec.clips[0]?.[0]?.h).toBe(TILE_SIZE);

    // Case C: Adjacent exact-integer tiles (2, 2), (3, 2), (4, 2) with duplicate exact (3, 2)
    // deduplicate and run-merge horizontally into a single 3-tile rect [96, 96, 144, 48]
    const mergeRec = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      mergeRec.ctx,
      [
        makeCell(2, 2, { hasLantern: true }),
        makeCell(3, 2, { hasLantern: false }),
        makeCell(3, 2, { hasLantern: true }),
        makeCell(4, 2, { hasLantern: true }),
      ],
      0,
      0,
      TILE_SIZE,
      theme1,
      1.1,
      undefined,
      undefined,
      480,
      360,
    );
    expect(mergeRec.getSaveDepth()).toBe(0);
    expect(mergeRec.nonFiniteCalls).toHaveLength(0);
    expect(mergeRec.clips).toHaveLength(1);
    expect(mergeRec.clips[0]).toEqual([{ x: 96, y: 96, w: 144, h: 48 }]);

    // Case D: Exact fractional (-0.2, -0.2) + negative-zero (-0, -0) + hostile element does not throw or emit non-finite/negative-zero
    const negZeroRec = createRecordingCtx();
    const throwingCell = {
      walkable: true,
      fog: 'visible',
      get x(): number {
        throw new Error('boom-hearth-x');
      },
      y: 0,
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;
    expect(() =>
      drawCourtyardHearthGlowOverlay(
        negZeroRec.ctx,
        [throwingCell, makeCell(-0.2, -0.2, { hasLantern: true })],
        48,
        48,
        TILE_SIZE,
        theme1,
        1.1,
        undefined,
        undefined,
        480,
        360,
      ),
    ).not.toThrow();
    expect(negZeroRec.getSaveDepth()).toBe(0);
    expect(negZeroRec.nonFiniteCalls).toHaveLength(0);
    expect(negZeroRec.clips[0]).toHaveLength(1);
    expect(negZeroRec.clips[0]?.[0]?.x).toBeCloseTo(48 - 0.2 * TILE_SIZE, 6);
    expect(negZeroRec.clips[0]?.[0]?.y).toBeCloseTo(48 - 0.2 * TILE_SIZE, 6);

    const pureNegZeroRec = createRecordingCtx();
    drawCourtyardHearthGlowOverlay(
      pureNegZeroRec.ctx,
      [makeCell(-0, -0, { hasLantern: true })],
      0,
      0,
      TILE_SIZE,
      theme1,
      1.1,
      undefined,
      undefined,
      480,
      360,
    );
    expect(pureNegZeroRec.clips[0]).toEqual([{ x: 0, y: 0, w: 48, h: 48 }]);
    expect(Object.is(pureNegZeroRec.clips[0]?.[0]?.x, 0)).toBe(true);
  });
});

// =============================================================================
// Static Redlines & Zero-Per-Frame Allocation Hygiene
// =============================================================================

describe('[WORLD-AUD-32] Static redline and zero per-frame allocation hygiene', () => {
  it('5. enforces zero forbidden tokens and zero per-frame heap allocations in touched tiles.ts regions and this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(
        process.cwd(),
        'tests/world-audit-32-and-r131-apron-defer-fallback-and-hearth-clip.test.ts',
      ),
      'utf8',
    );
    const BARE_ALPHA = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;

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
    const testCode = stripComments(testSrc);
    expect(testCode).not.toMatch(anyTypeRe);
    expect(testCode).not.toMatch(postfixBangRe);

    const apronHelperBlock = extractRange(
      'function populateApronAllCellsLookup(',
      'function compactReachableSteleMistOffscreenStash(',
    );
    const steleMistBlock = extractRange(
      'function tryCollectSteleMistApronCell(',
      'function isSealCourtPlinthAnchor(',
    );
    const bellResBlock = extractRange(
      'function tryCollectBellResonanceApronFocalCell(',
      'function isCourtyardPlinthAnchor(',
    );
    const hearthBlock = extractRange(
      'export function drawCourtyardHearthGlowOverlay(',
      'export function drawCourtyardLanternMotesOverlay(',
    );
    const incrementalBlock = extractRange(
      'function tryIncrementalStaticPatch(',
      'export function drawDungeonViewport(',
    );

    expect(incrementalBlock).not.toContain('new Map');
    expect(incrementalBlock).not.toContain('new Uint8Array');

    for (const [label, block] of [
      ['populateApronAllCellsLookup + apron helpers', apronHelperBlock],
      ['2F stele mist apron/coord block', steleMistBlock],
      ['5F bell resonance apron/coord block', bellResBlock],
      ['1F drawCourtyardHearthGlowOverlay', hearthBlock],
    ] as const) {
      const codeOnly = stripComments(block);
      expect(block.includes(FORBIDDEN_BLUR), `${label}: 0 blur`).toBe(false);
      expect(codeOnly.includes(BARE_ALPHA), `${label}: 0 bare alpha`).toBe(false);
      expect(block, `${label}: 0 ts-ignore`).not.toContain('@ts-' + 'ignore');
      expect(block, `${label}: 0 ts-expect-error`).not.toContain('@ts-' + 'expect-error');
      expect(block, `${label}: 0 lint-disable`).not.toContain('eslint-' + 'disable');
      expect(codeOnly, `${label}: 0 any`).not.toMatch(anyTypeRe);
      expect(codeOnly, `${label}: 0 postfix non-null`).not.toMatch(postfixBangRe);
      expect(codeOnly, `${label}: 0 per-frame new Map/Set/Array`).not.toMatch(
        /\bnew\s+(?:Map|Set|Array|Uint8Array|Float32Array|Float64Array|Int32Array)\b/,
      );
    }
  });
});
