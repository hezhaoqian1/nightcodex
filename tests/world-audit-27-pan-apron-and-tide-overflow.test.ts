import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  BELL_RESONANCE_CHIME_WAVE,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawDungeonViewport,
  drawSteleCloisterMistDriftOverlay,
  traceCorrodeTideCornerFallbackWedges,
  traceCorrodeTideSurgeRim,
  type DungeonRenderCell,
  type DungeonRenderView,
  type SteleBrazierRenderItem,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording Harness & Spy Offscreen DOM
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

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedClip {
  readonly rects: readonly RecordedRect[];
}

interface RecordedStroke {
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly activeClip: readonly RecordedRect[];
}

interface RecordedFill {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly activeClip: readonly RecordedRect[];
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly fills: RecordedFill[];
  readonly clips: RecordedClip[];
  readonly pathRects: RecordedRect[];
  readonly pathPoints: RecordedPoint[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly counts: {
    save: number;
    restore: number;
    fillRect: number;
    drawImage: number;
    rect: number;
    moveTo: number;
    lineTo: number;
    closePath: number;
    totalCalls: number;
  };
  readonly getSaveDepth: () => number;
  readonly getAlpha: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: (vpW: number, vpH: number) => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function createRecordingCtx(
  opts: {
    readonly omitRect?: boolean;
    readonly omitClipMethods?: boolean;
    readonly initialAlpha?: number;
  } = {},
): RecordingCtxHandle {
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const clips: RecordedClip[] = [];
  const pathRects: RecordedRect[] = [];
  const pathPoints: RecordedPoint[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];
  const counts = {
    save: 0,
    restore: 0,
    fillRect: 0,
    drawImage: 0,
    rect: 0,
    moveTo: 0,
    lineTo: 0,
    closePath: 0,
    totalCalls: 0,
  };

  let saveDepth = 0;
  let alphaVal = opts.initialAlpha ?? 1;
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
  let activeClip: readonly RecordedRect[] = [];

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
    readonly activeClip: readonly RecordedRect[];
  }
  const stack: Snap[] = [];

  const checkFinite = (method: string, vals: readonly number[]): void => {
    counts.totalCalls += 1;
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
    canvas: { width: 624, height: 480 },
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
      counts.totalCalls += 1;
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
        activeClip,
      });
    },
    restore(): void {
      counts.totalCalls += 1;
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
        activeClip = snap.activeClip;
      }
    },
    beginPath(): void {
      counts.totalCalls += 1;
      pendingPoints = [];
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {
      counts.totalCalls += 1;
      counts.closePath += 1;
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      counts.moveTo += 1;
      const pt = { x: tx + x * sx, y: ty + y * sy };
      pendingPoints.push(pt);
      pathPoints.push(pt);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      counts.lineTo += 1;
      const pt = { x: tx + x * sx, y: ty + y * sy };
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
    setLineDash(segments: readonly number[]): void {
      checkFinite('setLineDash', segments);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    fill(): void {
      counts.totalCalls += 1;
      fills.push({
        style: toStyle(fillStyle),
        alpha: alphaVal,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
        activeClip: activeClip.slice(),
      });
    },
    stroke(): void {
      counts.totalCalls += 1;
      strokes.push({
        style: toStyle(strokeStyle),
        alpha: alphaVal,
        lineWidth,
        lineCap,
        points: pendingPoints.slice(),
        arcs: pendingArcs.slice(),
        activeClip: activeClip.slice(),
      });
    },
    drawImage(...args: readonly unknown[]): void {
      const nums: number[] = [];
      for (let i = 1; i < args.length; i += 1) {
        const arg = args[i];
        if (typeof arg === 'number') {
          nums.push(arg);
        }
      }
      checkFinite('drawImage', nums);
      counts.drawImage += 1;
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

  if (!opts.omitRect && !opts.omitClipMethods) {
    raw.rect = function rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      counts.rect += 1;
      const r: RecordedRect = { x: tx + x * sx, y: ty + y * sy, w: w * sx, h: h * sy };
      pendingRects.push(r);
      pathRects.push(r);
    };
  }
  if (!opts.omitClipMethods) {
    raw.clip = function clip(): void {
      counts.totalCalls += 1;
      const snap = pendingRects.slice();
      clips.push({ rects: snap });
      activeClip = snap;
    };
  }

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
    clips,
    pathRects,
    pathPoints,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    reset(): void {
      strokes.length = 0;
      fills.length = 0;
      clips.length = 0;
      pathRects.length = 0;
      pathPoints.length = 0;
      nonFiniteCalls.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.fillRect = 0;
      counts.drawImage = 0;
      counts.rect = 0;
      counts.moveTo = 0;
      counts.lineTo = 0;
      counts.closePath = 0;
      counts.totalCalls = 0;
      activeClip = [];
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const mockDocument = {
    createElement(tag: string): MockOffscreenCanvas {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected tag: ${tag}`);
      }
      const handle = createRecordingCtx();
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        handle,
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? handle.ctx : null;
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDocument,
  });
  return {
    canvases,
    findStaticCanvas: (vpW: number, vpH: number) =>
      canvases.find((c) => c.width > vpW && c.height > vpH),
    restore(): void {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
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

function buildGridDungeon(
  floor: FloorNumber,
  width: number,
  height: number,
  overrides: ReadonlyMap<
    string,
    {
      readonly walkable?: boolean;
      readonly fog?: FogState;
      readonly marker?: RoomMarker;
      readonly hasLantern?: boolean;
    }
  >,
  opts: {
    readonly playerX?: number;
    readonly playerY?: number;
    readonly steleBraziers?: readonly SteleBrazierRenderItem[];
    readonly extraCells?: readonly DungeonRenderCell[];
  } = {},
): DungeonRenderView {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ov = overrides.get(`${x},${y}`);
      cells.push(
        makeCell(x, y, {
          walkable: ov?.walkable ?? false,
          fog: ov?.fog ?? 'hidden',
          marker: ov?.marker ?? 'none',
          hasLantern: ov?.hasLantern ?? false,
        }),
      );
    }
  }
  if (opts.extraCells !== undefined) {
    for (let i = 0; i < opts.extraCells.length; i += 1) {
      const c = opts.extraCells[i];
      if (c !== undefined) {
        cells.push(c);
      }
    }
  }
  return {
    floor,
    width,
    height,
    playerX: opts.playerX ?? Number.NaN,
    playerY: opts.playerY ?? Number.NaN,
    cells,
    steleBraziers: opts.steleBraziers,
  };
}

function extractBellResonanceStrokes(rec: RecordingCtxHandle): readonly RecordedStroke[] {
  const accent5 = BELL_RESONANCE_CHIME_WAVE;
  return rec.strokes.filter(
    (s) => s.style === accent5 && s.lineCap === 'round' && s.arcs.length === 4,
  );
}

function extractSteleMistFills(rec: RecordingCtxHandle): readonly RecordedFill[] {
  return rec.fills.filter((f) => f.style === STELE_MIST_RIBBON_PIGMENT);
}

function extractSteleMistFilaments(rec: RecordingCtxHandle): readonly RecordedStroke[] {
  return rec.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT);
}

function summarizeBellStrokes(strokes: readonly RecordedStroke[]) {
  return strokes.map((s) => ({
    alpha: Number(s.alpha.toFixed(6)),
    lineWidth: Number(s.lineWidth.toFixed(4)),
    cx: Number((s.arcs[0]?.x ?? Number.NaN).toFixed(4)),
    cy: Number((s.arcs[0]?.y ?? Number.NaN).toFixed(4)),
    r: Number((s.arcs[0]?.r ?? Number.NaN).toFixed(4)),
    clip: s.activeClip.map((c) => [c.x, c.y, c.w, c.h]),
  }));
}

function summarizeMistOutput(rec: RecordingCtxHandle) {
  const fills = extractSteleMistFills(rec).map((f) => ({
    alpha: Number(f.alpha.toFixed(6)),
    pts: f.points.map((p) => [Number(p.x.toFixed(3)), Number(p.y.toFixed(3))]),
    clip: f.activeClip.map((c) => [c.x, c.y, c.w, c.h]),
  }));
  const filaments = extractSteleMistFilaments(rec).map((s) => ({
    alpha: Number(s.alpha.toFixed(6)),
    pts: s.points.map((p) => [Number(p.x.toFixed(3)), Number(p.y.toFixed(3))]),
    clip: s.activeClip.map((c) => [c.x, c.y, c.w, c.h]),
  }));
  return { fills, filaments };
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// [WORLD-AUD-27.1] 5F Bell Gallery Resonance Leading-Edge Static-Cache Pan Parity
// =============================================================================

describe('[WORLD-AUD-27.1] 5F Bell Gallery Resonance leading-edge StaticDungeonCache pan apron parity', () => {
  const VP_W = 624;
  const VP_H = 480;
  const TIME_SEC = 0.72;

  it('1a. 5F focal markers (altar/boss/exit) at 1-tile (x=19) and 2-tile (x=20) leading-edge apron match cold render bit-for-bit on -pad/+pad/vertical pan cache hits', () => {
    activeDom = installSpyDom();

    // (i) Rightward -pad leading-edge cache HIT (cameraX: 10 -> 12) for both 1-tile (x=19) and 2-tile (x=20) focal markers
    for (const [apronX, marker] of [
      [19, 'altar'],
      [19, 'boss'],
      [19, 'exit'],
      [20, 'altar'],
    ] as const) {
      disposeTileCaches();
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
        [`${apronX},5`, { walkable: true, fog: 'visible', marker }],
      ]);
      const dungeon = buildGridDungeon(5, 30, 12, overrides);

      // Frame 1 (warm StaticDungeonCache at cameraX=10 -> buffer covers x in [2..18])
      const warmRec = createRecordingCtx();
      drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 5,
      });
      const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
      expect(staticCanvas, 'StaticDungeonCache offscreen canvas must be created').toBeDefined();
      const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

      // Frame 2 (pan right by 2 tiles -> cameraX=12, |dx| = 96 === pad -> CACHE HIT)
      const panRec = createRecordingCtx();
      drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 12,
        cameraY: 5,
      });
      expect(
        staticCanvas?.handle.counts.fillRect,
        `apronX=${apronX} (${marker}): Frame 2 must be a StaticDungeonCache HIT (0 static rebakes)`,
      ).toBe(fillRectsAfterWarm);
      expect(panRec.nonFiniteCalls).toHaveLength(0);
      expect(panRec.getSaveDepth()).toBe(0);

      // Reference COLD render at cameraX=12
      disposeTileCaches();
      const coldRec = createRecordingCtx();
      drawDungeonViewport(coldRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 12,
        cameraY: 5,
      });
      expect(coldRec.nonFiniteCalls).toHaveLength(0);

      const panBell = summarizeBellStrokes(extractBellResonanceStrokes(panRec));
      const coldBell = summarizeBellStrokes(extractBellResonanceStrokes(coldRec));
      expect(
        coldBell.length,
        `apronX=${apronX} (${marker}): cold reference must emit bell resonance spill-in`,
      ).toBeGreaterThan(0);
      expect(
        panBell,
        `apronX=${apronX} (${marker}): leading-edge -pad pan cache hit MUST match cold render bit-for-bit`,
      ).toEqual(coldBell);
    }

    // (ii) Leftward +pad leading-edge cache HIT (cameraX: 12 -> 10, left apron x=3 spilling onto x=4)
    {
      disposeTileCaches();
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        ['4,5', { walkable: true, fog: 'visible', marker: 'none' }],
        ['3,5', { walkable: true, fog: 'visible', marker: 'boss' }],
      ]);
      const dungeon = buildGridDungeon(5, 30, 12, overrides);

      const warmRec = createRecordingCtx();
      drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 12,
        cameraY: 5,
      });
      const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
      const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

      const panRec = createRecordingCtx();
      drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 5,
      });
      expect(staticCanvas?.handle.counts.fillRect).toBe(fillRectsAfterWarm);

      disposeTileCaches();
      const coldRec = createRecordingCtx();
      drawDungeonViewport(coldRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 5,
      });

      const panBell = summarizeBellStrokes(extractBellResonanceStrokes(panRec));
      const coldBell = summarizeBellStrokes(extractBellResonanceStrokes(coldRec));
      expect(coldBell.length).toBeGreaterThan(0);
      expect(panBell, 'leftward +pad pan cache hit must match cold render bit-for-bit').toEqual(
        coldBell,
      );
    }

    // (iii) Vertical -pad leading-edge cache HIT (30x24 dungeon, cameraY: 10 -> 12, south apron y=17 spilling onto y=16)
    {
      disposeTileCaches();
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        ['10,16', { walkable: true, fog: 'visible', marker: 'none' }],
        ['10,17', { walkable: true, fog: 'visible', marker: 'exit' }],
      ]);
      const dungeon = buildGridDungeon(5, 30, 24, overrides);

      const warmRec = createRecordingCtx();
      drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 10,
      });
      const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
      const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

      const panRec = createRecordingCtx();
      drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 12,
      });
      expect(staticCanvas?.handle.counts.fillRect).toBe(fillRectsAfterWarm);

      disposeTileCaches();
      const coldRec = createRecordingCtx();
      drawDungeonViewport(coldRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 12,
      });

      const panBell = summarizeBellStrokes(extractBellResonanceStrokes(panRec));
      const coldBell = summarizeBellStrokes(extractBellResonanceStrokes(coldRec));
      expect(coldBell.length).toBeGreaterThan(0);
      expect(panBell, 'vertical -pad pan cache hit must match cold render bit-for-bit').toEqual(
        coldBell,
      );
    }
  });

  it('1b. 5F player tile at leading-edge off-screen apron (x=19) matches cold render bit-for-bit on pan cache hit', () => {
    activeDom = installSpyDom();
    const overrides = new Map<
      string,
      { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
    >([
      ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
      ['19,5', { walkable: true, fog: 'visible', marker: 'none' }],
    ]);
    const dungeon = buildGridDungeon(5, 30, 12, overrides, { playerX: 19, playerY: 5 });

    const warmRec = createRecordingCtx();
    drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
      cameraX: 10,
      cameraY: 5,
    });
    const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
    const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

    const panRec = createRecordingCtx();
    drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
      cameraX: 12,
      cameraY: 5,
    });
    expect(staticCanvas?.handle.counts.fillRect).toBe(fillRectsAfterWarm);
    expect(panRec.nonFiniteCalls).toHaveLength(0);

    disposeTileCaches();
    const coldRec = createRecordingCtx();
    drawDungeonViewport(coldRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
      cameraX: 12,
      cameraY: 5,
    });

    const panBell = summarizeBellStrokes(extractBellResonanceStrokes(panRec));
    const coldBell = summarizeBellStrokes(extractBellResonanceStrokes(coldRec));
    expect(coldBell.length).toBeGreaterThan(0);
    expect(panBell, '5F off-screen player tile spill-in must match cold render').toEqual(coldBell);
  });

  it('1c. 5F Fog-of-War, wall, and non-focal marker exclusion at leading-edge apron (0 FoW leaks)', () => {
    activeDom = installSpyDom();

    const leakCases: readonly {
      readonly label: string;
      readonly walkable: boolean;
      readonly fog: FogState;
      readonly marker: RoomMarker;
      readonly putPlayerAtApron?: boolean;
    }[] = [
      { label: 'explored altar', walkable: true, fog: 'explored', marker: 'altar' },
      { label: 'hidden boss', walkable: true, fog: 'hidden', marker: 'boss' },
      { label: 'visible wall exit', walkable: false, fog: 'visible', marker: 'exit' },
      {
        label: 'explored player tile',
        walkable: true,
        fog: 'explored',
        marker: 'none',
        putPlayerAtApron: true,
      },
      {
        label: 'hidden player tile',
        walkable: true,
        fog: 'hidden',
        marker: 'none',
        putPlayerAtApron: true,
      },
      {
        label: 'visible non-5F marker vault',
        walkable: true,
        fog: 'visible',
        marker: 'vault',
      },
      {
        label: 'visible non-5F marker sanctuary',
        walkable: true,
        fog: 'visible',
        marker: 'sanctuary',
      },
    ];

    for (const tc of leakCases) {
      disposeTileCaches();
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
        ['19,5', { walkable: tc.walkable, fog: tc.fog, marker: tc.marker }],
      ]);
      const dungeon = buildGridDungeon(5, 30, 12, overrides, {
        playerX: tc.putPlayerAtApron ? 19 : Number.NaN,
        playerY: tc.putPlayerAtApron ? 5 : Number.NaN,
      });

      const warmRec = createRecordingCtx();
      drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 10,
        cameraY: 5,
      });
      const panRec = createRecordingCtx();
      drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, TIME_SEC, {
        cameraX: 12,
        cameraY: 5,
      });

      expect(
        extractBellResonanceStrokes(panRec),
        `5F ${tc.label}: MUST emit 0 bell resonance waves`,
      ).toHaveLength(0);
    }
  });

  it('1d. 5F !validGrid (activeCellLookup fallback), direct ReadonlyMap/allCells API, and extreme finite coords (tileSize=1e155, originX=±1e308)', () => {
    activeDom = installSpyDom();

    // (i) !validGrid via negative extra cell (-1, 0) -> forces activeCellLookup (PackedCellLookup)
    const overrides = new Map<
      string,
      { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
    >([
      ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
      ['19,5', { walkable: true, fog: 'visible', marker: 'altar' }],
    ]);
    const nonGridDungeon = buildGridDungeon(5, 30, 12, overrides, {
      extraCells: [makeCell(-1, 0, { walkable: false, fog: 'hidden' })],
    });

    const warmRec = createRecordingCtx();
    drawDungeonViewport(warmRec.ctx, nonGridDungeon, VP_W, VP_H, TIME_SEC, {
      cameraX: 10,
      cameraY: 5,
    });
    const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
    const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

    const panRec = createRecordingCtx();
    drawDungeonViewport(panRec.ctx, nonGridDungeon, VP_W, VP_H, TIME_SEC, {
      cameraX: 12,
      cameraY: 5,
    });
    expect(staticCanvas?.handle.counts.fillRect).toBe(fillRectsAfterWarm);

    disposeTileCaches();
    const coldRec = createRecordingCtx();
    drawDungeonViewport(coldRec.ctx, nonGridDungeon, VP_W, VP_H, TIME_SEC, {
      cameraX: 12,
      cameraY: 5,
    });

    const panBell = summarizeBellStrokes(extractBellResonanceStrokes(panRec));
    const coldBell = summarizeBellStrokes(extractBellResonanceStrokes(coldRec));
    expect(coldBell.length).toBeGreaterThan(0);
    expect(panBell, '5F !validGrid pan cache hit must match cold render').toEqual(coldBell);

    // (ii) Direct public API with ReadonlyMap cellLookup and allCells fallback
    const theme5 = FLOOR_THEMES[5];
    const onScreenOnly = [makeCell(18, 5, { marker: 'none' })];
    const apronCell = makeCell(19, 5, { marker: 'boss' });
    const mapLookup = new Map<string, DungeonRenderCell>([
      ['18,5', onScreenOnly[0] as DungeonRenderCell],
      ['19,5', apronCell],
    ]);
    const recMap = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      recMap.ctx,
      onScreenOnly,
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
      mapLookup,
      null,
    );
    expect(extractBellResonanceStrokes(recMap).length).toBeGreaterThan(0);

    const recAll = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      recAll.ctx,
      onScreenOnly,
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
      [onScreenOnly[0] as DungeonRenderCell, apronCell],
    );
    expect(summarizeBellStrokes(extractBellResonanceStrokes(recAll))).toEqual(
      summarizeBellStrokes(extractBellResonanceStrokes(recMap)),
    );

    // (iii) Single-read TOCTOU guard on off-screen apron gridCells focal tile
    {
      let readsX = 0;
      let readsY = 0;
      const toctouApronCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 19 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY === 1 ? 5 : Number.NaN;
        },
        walkable: true,
        fog: 'visible',
        marker: 'altar',
        hasLantern: false,
      };
      const gridW = 30;
      const gridH = 12;
      const grid: Array<DungeonRenderCell | undefined> = new Array(gridW * gridH).fill(undefined);
      const receptor = makeCell(18, 5, { marker: 'none' });
      grid[5 * gridW + 18] = receptor;
      grid[5 * gridW + 19] = toctouApronCell;
      const tRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        tRec.ctx,
        [receptor],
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
      );
      expect(tRec.nonFiniteCalls).toHaveLength(0);
      expect(readsX, '5F apron focal cell.x read strictly once').toBe(1);
      expect(readsY, '5F apron focal cell.y read strictly once').toBe(1);
      expect(extractBellResonanceStrokes(tRec).length).toBeGreaterThan(0);
    }

    // (iv) Extreme finite coords: tileSize = 1e155 and originX = ±1e308 with gridCells
    const gridW = 10;
    const gridH = 10;
    const grid: Array<DungeonRenderCell | undefined> = new Array(gridW * gridH).fill(undefined);
    const hugeOn = makeCell(1, 2, { marker: 'none' });
    const hugeOff = makeCell(0, 2, { marker: 'altar' });
    grid[2 * gridW + 1] = hugeOn;
    grid[2 * gridW + 0] = hugeOff;

    const hugeRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      hugeRec.ctx,
      [hugeOn],
      -1.5e155,
      0,
      1e155,
      theme5,
      TIME_SEC,
      undefined,
      undefined,
      1e158,
      1e158,
      grid,
      gridW,
      gridH,
    );
    expect(hugeRec.nonFiniteCalls).toHaveLength(0);
    expect(extractBellResonanceStrokes(hugeRec).length).toBeGreaterThan(0);

    for (const extremeOrigin of [-1e308, 1e308] as const) {
      const extRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        extRec.ctx,
        [hugeOn],
        extremeOrigin,
        0,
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
      );
      expect(extRec.nonFiniteCalls).toHaveLength(0);
      expect(extRec.counts.save).toBe(0);
    }
  });

  it('1e. 5F rejects malformed/hostile/spoofed cellLookup and unsafe-integer gridCells/allCells without throwing or hanging, cleanly falling back to allCells/visibleWalkableCells', () => {
    const theme5 = FLOOR_THEMES[5];
    const onScreenOnly = [makeCell(18, 5, { marker: 'none' })];
    const apronFocal = makeCell(19, 5, { marker: 'boss' });
    const apronPlayer = makeCell(19, 5, { marker: 'none' });
    const validAllCells = [onScreenOnly[0] as DungeonRenderCell, apronFocal];
    const validPlayerAllCells = [onScreenOnly[0] as DungeonRenderCell, apronPlayer];
    const validMap = new Map<string, DungeonRenderCell>([
      ['18,5', onScreenOnly[0] as DungeonRenderCell],
      ['19,5', apronFocal],
    ]);

    // Reference valid allCells outputs (apron focal & apron player)
    const refRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      refRec.ctx,
      onScreenOnly,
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
      validAllCells,
    );
    const refSummary = summarizeBellStrokes(extractBellResonanceStrokes(refRec));
    expect(refSummary.length).toBeGreaterThan(0);

    const refPlayerRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(
      refPlayerRec.ctx,
      onScreenOnly,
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
      null,
      validPlayerAllCells,
    );
    const refPlayerSummary = summarizeBellStrokes(extractBellResonanceStrokes(refPlayerRec));
    expect(refPlayerSummary.length).toBeGreaterThan(0);

    // (i) All malformed/hostile cellLookup payloads: 0 throws, saveDepth === 0, valid allCells fallback emits apron!
    const throwingPacked = Object.defineProperty({}, 'packed', {
      get() {
        throw new Error('boom');
      },
    });
    const throwingGet = Object.defineProperty({}, 'get', {
      get() {
        throw new Error('boom');
      },
    });
    const throwingValues = Object.defineProperty({}, 'values', {
      get() {
        throw new Error('boom');
      },
    });
    const malformedLookups: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: 'Object.create(null)', value: Object.create(null) },
      { label: '{}', value: {} },
      { label: '123', value: 123 },
      { label: '"bad"', value: 'bad' },
      { label: '{ packed: null }', value: { packed: null } },
      { label: '{ packed: {} }', value: { packed: {} } },
      { label: '{ packed: 123 }', value: { packed: 123 } },
      { label: '{ packed: new Map() }', value: { packed: new Map() } },
      { label: '{ get: () => undefined }', value: { get: () => undefined } },
      {
        label: '{ get: () => undefined, values: () => null }',
        value: { get: () => undefined, values: () => null },
      },
      {
        label: '{ get: () => undefined, values: () => "bad" }',
        value: { get: () => undefined, values: () => 'bad' },
      },
      {
        label: 'throwing values iterator',
        value: {
          get: () => undefined,
          values: () => ({
            [Symbol.iterator]() {
              throw new Error('boom');
            },
          }),
        },
      },
      { label: 'throwing packed getter', value: throwingPacked },
      { label: 'throwing get getter', value: throwingGet },
      { label: 'throwing values getter', value: throwingValues },
    ];

    for (const tc of malformedLookups) {
      // (a) Focal apron scan fallback to allCells
      const recWithFallback = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            recWithFallback.ctx,
            onScreenOnly,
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
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            validAllCells,
          ),
        `5F malformed cellLookup (${tc.label}) with allCells fallback must not throw`,
      ).not.toThrow();
      expect(recWithFallback.getSaveDepth(), `5F (${tc.label}) saveDepth === 0`).toBe(0);
      expect(recWithFallback.nonFiniteCalls, `5F (${tc.label}) 0 non-finite`).toHaveLength(0);
      expect(
        summarizeBellStrokes(extractBellResonanceStrokes(recWithFallback)),
        `5F (${tc.label}) must fall back to allCells and emit off-screen focal apron`,
      ).toEqual(refSummary);

      // (b) Off-screen player coord lookup fallback to allCells
      const recPlayerFallback = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            recPlayerFallback.ctx,
            onScreenOnly,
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
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            validPlayerAllCells,
          ),
        `5F malformed cellLookup (${tc.label}) player coord fallback must not throw`,
      ).not.toThrow();
      expect(recPlayerFallback.getSaveDepth()).toBe(0);
      expect(recPlayerFallback.nonFiniteCalls).toHaveLength(0);
      expect(
        summarizeBellStrokes(extractBellResonanceStrokes(recPlayerFallback)),
        `5F (${tc.label}) player coord lookup must fall back to allCells`,
      ).toEqual(refPlayerSummary);

      // (c) Without allCells, degrades cleanly to visibleWalkableCells (0 throws, saveDepth === 0)
      const recNoFallback = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            recNoFallback.ctx,
            onScreenOnly,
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
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            null,
          ),
        `5F malformed cellLookup (${tc.label}) with null allCells must not throw`,
      ).not.toThrow();
      expect(recNoFallback.getSaveDepth()).toBe(0);
      expect(recNoFallback.nonFiniteCalls).toHaveLength(0);
    }

    // (ii) Spoofed public lookup carrying `packed` alongside valid `.get`/`.values` MUST NOT hijack isPackedCellLookup
    const spoofedWithValidMap: readonly { readonly label: string; readonly value: unknown }[] = [
      {
        label: 'spoofed { packed: null, get, values }',
        value: {
          packed: null,
          get: (k: string) => validMap.get(k),
          values: () => validMap.values(),
        },
      },
      {
        label: 'spoofed { packed: {}, get, values }',
        value: {
          packed: {},
          get: (k: string) => validMap.get(k),
          values: () => validMap.values(),
        },
      },
      {
        label: 'spoofed { packed: emptyMap, get, values }',
        value: {
          packed: new Map<number | string, DungeonRenderCell>(),
          get: (k: string) => validMap.get(k),
          values: () => validMap.values(),
        },
      },
      {
        label: 'spoofed throwing packed + valid get/values',
        value: Object.defineProperty(
          {
            get: (k: string) => validMap.get(k),
            values: () => validMap.values(),
          },
          'packed',
          {
            get() {
              throw new Error('boom');
            },
          },
        ),
      },
    ];
    for (const tc of spoofedWithValidMap) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            rec.ctx,
            onScreenOnly,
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
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            null,
          ),
        `5F ${tc.label} must not throw or hijack PackedCellLookup`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(summarizeBellStrokes(extractBellResonanceStrokes(rec))).toEqual(refSummary);
    }

    // (iii) Unsafe-integer gridWidth/gridHeight/length & Infinity length at originX = -48e19, tileSize = 48 (0 hang!)
    const throwingLenObj = Object.defineProperty({}, 'length', {
      get() {
        throw new Error('boom');
      },
    });
    const unsafeGrids: readonly {
      readonly label: string;
      readonly gridCells: unknown;
      readonly gridW: number;
      readonly gridH: number;
    }[] = [
      {
        label: 'gridWidth=1e20, gridHeight=1, length=1e20',
        gridCells: { length: 1e20 },
        gridW: 1e20,
        gridH: 1,
      },
      {
        label: 'gridWidth=1e9, gridHeight=1e9, length=1e18',
        gridCells: { length: 1e18 },
        gridW: 1e9,
        gridH: 1e9,
      },
      {
        label: 'gridCells.length=Infinity',
        gridCells: { length: Number.POSITIVE_INFINITY },
        gridW: 10,
        gridH: 10,
      },
      {
        label: 'gridCells throwing length getter',
        gridCells: throwingLenObj,
        gridW: 10,
        gridH: 10,
      },
    ];
    for (const tc of unsafeGrids) {
      const extremeRec = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            extremeRec.ctx,
            onScreenOnly,
            -48e19,
            0,
            48,
            theme5,
            TIME_SEC,
            undefined,
            undefined,
            VP_W,
            VP_H,
            tc.gridCells as unknown as readonly (DungeonRenderCell | undefined)[],
            tc.gridW,
            tc.gridH,
          ),
        `5F unsafe grid (${tc.label}) at originX=-48e19 must exit immediately without throwing`,
      ).not.toThrow();
      expect(extremeRec.getSaveDepth()).toBe(0);
      expect(extremeRec.nonFiniteCalls).toHaveLength(0);
      expect(extremeRec.counts.save).toBe(0);

      // Clean fallback to allCells at normal viewport origin
      const fallbackRec = createRecordingCtx();
      expect(
        () =>
          drawBellGalleryResonanceOverlay(
            fallbackRec.ctx,
            onScreenOnly,
            -288,
            -24,
            48,
            theme5,
            TIME_SEC,
            undefined,
            undefined,
            VP_W,
            VP_H,
            tc.gridCells as unknown as readonly (DungeonRenderCell | undefined)[],
            tc.gridW,
            tc.gridH,
            null,
            validAllCells,
          ),
        `5F unsafe grid (${tc.label}) must fall back cleanly to allCells`,
      ).not.toThrow();
      expect(fallbackRec.getSaveDepth()).toBe(0);
      expect(fallbackRec.nonFiniteCalls).toHaveLength(0);
      expect(summarizeBellStrokes(extractBellResonanceStrokes(fallbackRec))).toEqual(refSummary);
    }

    // (iv) Unsafe-integer / throwing allCells length degrades safely to visibleWalkableCells
    const onScreenFocal = [makeCell(18, 5, { marker: 'altar' })];
    for (const badAll of [
      { length: 1e20 },
      { length: Number.POSITIVE_INFINITY },
      throwingLenObj,
    ] as const) {
      const rec = createRecordingCtx();
      expect(() =>
        drawBellGalleryResonanceOverlay(
          rec.ctx,
          onScreenFocal,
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
          badAll as unknown as readonly DungeonRenderCell[],
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(extractBellResonanceStrokes(rec).length).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// [WORLD-AUD-27.1] 2F Stele Cloister Mist Drift Leading-Edge Static-Cache Pan Parity
// =============================================================================

describe('[WORLD-AUD-27.1] 2F Stele Cloister Mist Drift leading-edge StaticDungeonCache pan apron parity', () => {
  const VP_W = 624;
  const VP_H = 480;
  // 5 samples spaced 0.9s apart across STELE_MIST_PERIOD_SEC (5.4s) guarantee hitting active
  // left-drifting & right-drifting spill-in phases regardless of tile hash seedFrac.
  const MIST_SAMPLE_TIMES: readonly number[] = [0.3, 1.2, 2.1, 3.0, 3.9];

  it('2a. 2F unlit/spent stele brazier at leading-edge apron (x=19) matches cold render bit-for-bit on pan cache hit, while lit brazier dispels mist', () => {
    activeDom = installSpyDom();

    for (const brazierState of ['unlit', 'spent'] as const) {
      // (18, 5): (18 + 2*5) % 5 = 3 !== 0 -> non-lattice on-screen receptor tile!
      // (19, 5): (19 + 2*5) % 5 = 4 !== 0 -> non-lattice off-screen brazier tile!
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
        ['19,5', { walkable: true, fog: 'visible', marker: 'none' }],
      ]);
      const dungeon = buildGridDungeon(2, 30, 12, overrides, {
        steleBraziers: [{ x: 19, y: 5, state: brazierState }],
      });

      let totalColdFills = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        disposeTileCaches();
        const warmRec = createRecordingCtx();
        drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 10,
          cameraY: 5,
        });
        const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
        const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

        const panRec = createRecordingCtx();
        drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 12,
          cameraY: 5,
        });
        expect(staticCanvas?.handle.counts.fillRect).toBe(fillRectsAfterWarm);
        expect(panRec.nonFiniteCalls).toHaveLength(0);

        disposeTileCaches();
        const coldRec = createRecordingCtx();
        drawDungeonViewport(coldRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 12,
          cameraY: 5,
        });

        const panMist = summarizeMistOutput(panRec);
        const coldMist = summarizeMistOutput(coldRec);
        totalColdFills += coldMist.fills.length;
        expect(
          panMist,
          `2F ${brazierState} brazier (t=${sampleT}): pan cache hit MUST match cold render bit-for-bit`,
        ).toEqual(coldMist);
      }
      expect(
        totalColdFills,
        `2F ${brazierState} brazier must emit mist ribbons across sample phases`,
      ).toBeGreaterThan(0);
    }

    // Lit brazier at (19, 5) dispels mist -> 0 mist emitted across all sample times on pan cache hit!
    {
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
        ['19,5', { walkable: true, fog: 'visible', marker: 'none' }],
      ]);
      const dungeon = buildGridDungeon(2, 30, 12, overrides, {
        steleBraziers: [{ x: 19, y: 5, state: 'lit', turnsRemaining: 3 }],
      });
      for (const sampleT of MIST_SAMPLE_TIMES) {
        disposeTileCaches();
        const warmRec = createRecordingCtx();
        drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 10,
          cameraY: 5,
        });
        const panRec = createRecordingCtx();
        drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 12,
          cameraY: 5,
        });
        expect(extractSteleMistFills(panRec)).toHaveLength(0);
        expect(extractSteleMistFilaments(panRec)).toHaveLength(0);
      }
    }
  });

  it('2b. 2F landmark, player tile, and lattice anchor at leading-edge apron (x=19 / x=3) plus dual-edge canonical order match cold render bit-for-bit on -pad & +pad pan cache hits', () => {
    activeDom = installSpyDom();

    const assertPanMatchesColdAcrossPhases = (
      label: string,
      dungeon: DungeonRenderView,
      warmCamX: number,
      panCamX: number,
    ): void => {
      let totalColdFills = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        disposeTileCaches();
        const warmRec = createRecordingCtx();
        drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: warmCamX,
          cameraY: 5,
        });
        const staticCanvas = activeDom?.findStaticCanvas(VP_W, VP_H);
        const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

        const panRec = createRecordingCtx();
        drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: panCamX,
          cameraY: 5,
        });
        expect(
          staticCanvas?.handle.counts.fillRect,
          `${label} (t=${sampleT}): must be StaticDungeonCache HIT`,
        ).toBe(fillRectsAfterWarm);
        expect(panRec.nonFiniteCalls).toHaveLength(0);

        disposeTileCaches();
        const coldRec = createRecordingCtx();
        drawDungeonViewport(coldRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: panCamX,
          cameraY: 5,
        });

        const panMist = summarizeMistOutput(panRec);
        const coldMist = summarizeMistOutput(coldRec);
        totalColdFills += coldMist.fills.length;
        expect(panMist, `${label} (t=${sampleT}): pan cache hit must match cold render`).toEqual(
          coldMist,
        );
      }
      expect(totalColdFills, `${label}: must emit mist spill-in across phases`).toBeGreaterThan(0);
    };

    // (i) Step 2 landmark ('altar' at non-lattice (19, 5), rightward -pad pan)
    assertPanMatchesColdAcrossPhases(
      '2F landmark -pad',
      buildGridDungeon(
        2,
        30,
        12,
        new Map([
          ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
          ['19,5', { walkable: true, fog: 'visible', marker: 'altar' }],
        ]),
      ),
      10,
      12,
    );

    // (ii) Step 2 landmark ('sanctuary' at non-lattice (3, 5), leftward +pad pan cameraX: 12 -> 10)
    assertPanMatchesColdAcrossPhases(
      '2F landmark +pad',
      buildGridDungeon(
        2,
        30,
        12,
        new Map([
          ['4,5', { walkable: true, fog: 'visible', marker: 'none' }],
          ['3,5', { walkable: true, fog: 'visible', marker: 'sanctuary' }],
        ]),
      ),
      12,
      10,
    );

    // (iii) Step 3 player tile at non-lattice (19, 5)
    assertPanMatchesColdAcrossPhases(
      '2F player -pad',
      buildGridDungeon(
        2,
        30,
        12,
        new Map([
          ['18,5', { walkable: true, fog: 'visible', marker: 'none' }],
          ['19,5', { walkable: true, fog: 'visible', marker: 'none' }],
        ]),
        { playerX: 19, playerY: 5 },
      ),
      10,
      12,
    );

    // (iv) Step 4 lattice anchor at (19, 3) ((19 + 2*3) % 5 === 0) spilling onto non-lattice (18, 3)
    assertPanMatchesColdAcrossPhases(
      '2F lattice -pad',
      buildGridDungeon(
        2,
        30,
        12,
        new Map([
          ['18,3', { walkable: true, fog: 'visible', marker: 'none' }],
          ['19,3', { walkable: true, fog: 'visible', marker: 'none' }],
        ]),
      ),
      10,
      12,
    );

    // (v) Dual-edge canonical order: leading-edge (19, 2) + trailing-edge (5, 4) landmarks simultaneously
    assertPanMatchesColdAcrossPhases(
      '2F dual-edge landmarks',
      buildGridDungeon(
        2,
        30,
        12,
        new Map([
          ['18,2', { walkable: true, fog: 'visible', marker: 'none' }],
          ['19,2', { walkable: true, fog: 'visible', marker: 'relic' }],
          ['6,4', { walkable: true, fog: 'visible', marker: 'none' }],
          ['5,4', { walkable: true, fog: 'visible', marker: 'sanctuary' }],
        ]),
      ),
      10,
      12,
    );
  });

  it('2c. 2F Fog-of-War & wall isolation at leading-edge apron (0 FoW leaks across brazier/landmark/player/lattice)', () => {
    activeDom = installSpyDom();

    const leakCases: readonly {
      readonly label: string;
      readonly apronX: number;
      readonly apronY: number;
      readonly receptorX: number;
      readonly walkable: boolean;
      readonly fog: FogState;
      readonly marker: RoomMarker;
      readonly brazier?: boolean;
      readonly player?: boolean;
    }[] = [
      {
        label: 'explored brazier',
        apronX: 19,
        apronY: 5,
        receptorX: 18,
        walkable: true,
        fog: 'explored',
        marker: 'none',
        brazier: true,
      },
      {
        label: 'hidden landmark',
        apronX: 19,
        apronY: 5,
        receptorX: 18,
        walkable: true,
        fog: 'hidden',
        marker: 'sanctuary',
      },
      {
        label: 'visible wall landmark',
        apronX: 19,
        apronY: 5,
        receptorX: 18,
        walkable: false,
        fog: 'visible',
        marker: 'altar',
      },
      {
        label: 'explored player',
        apronX: 19,
        apronY: 5,
        receptorX: 18,
        walkable: true,
        fog: 'explored',
        marker: 'none',
        player: true,
      },
      {
        label: 'explored lattice (19,3)',
        apronX: 19,
        apronY: 3,
        receptorX: 18,
        walkable: true,
        fog: 'explored',
        marker: 'none',
      },
      {
        label: 'hidden lattice (19,3)',
        apronX: 19,
        apronY: 3,
        receptorX: 18,
        walkable: true,
        fog: 'hidden',
        marker: 'none',
      },
      {
        label: 'visible wall lattice (19,3)',
        apronX: 19,
        apronY: 3,
        receptorX: 18,
        walkable: false,
        fog: 'visible',
        marker: 'none',
      },
    ];

    for (const tc of leakCases) {
      const overrides = new Map<
        string,
        { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
      >([
        [`${tc.receptorX},${tc.apronY}`, { walkable: true, fog: 'visible', marker: 'none' }],
        [`${tc.apronX},${tc.apronY}`, { walkable: tc.walkable, fog: tc.fog, marker: tc.marker }],
      ]);
      const dungeon = buildGridDungeon(2, 30, 12, overrides, {
        playerX: tc.player ? tc.apronX : Number.NaN,
        playerY: tc.player ? tc.apronY : Number.NaN,
        steleBraziers: tc.brazier ? [{ x: tc.apronX, y: tc.apronY, state: 'unlit' }] : undefined,
      });

      for (const sampleT of MIST_SAMPLE_TIMES) {
        disposeTileCaches();
        const warmRec = createRecordingCtx();
        drawDungeonViewport(warmRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 10,
          cameraY: 5,
        });
        const panRec = createRecordingCtx();
        drawDungeonViewport(panRec.ctx, dungeon, VP_W, VP_H, sampleT, {
          cameraX: 12,
          cameraY: 5,
        });

        expect(extractSteleMistFills(panRec), `2F ${tc.label} (t=${sampleT}): 0 mist fills`).toHaveLength(0);
        expect(
          extractSteleMistFilaments(panRec),
          `2F ${tc.label} (t=${sampleT}): 0 mist filaments`,
        ).toHaveLength(0);
      }
    }
  });

  it('2d. 2F !validGrid (activeCellLookup fallback), direct ReadonlyMap/allCells API, TOCTOU single-read apron guard, and extreme finite coords (tileSize=1e155, originX=±1e308)', () => {
    activeDom = installSpyDom();

    // (i) !validGrid pan cache hit parity
    const overrides = new Map<
      string,
      { readonly walkable?: boolean; readonly fog?: FogState; readonly marker?: RoomMarker }
    >([
      ['18,3', { walkable: true, fog: 'visible', marker: 'none' }],
      ['19,3', { walkable: true, fog: 'visible', marker: 'none' }],
    ]);
    const nonGridDungeon = buildGridDungeon(2, 30, 12, overrides, {
      extraCells: [makeCell(-1, 0, { walkable: false, fog: 'hidden' })],
    });

    let nonGridColdFills = 0;
    for (const sampleT of MIST_SAMPLE_TIMES) {
      disposeTileCaches();
      const warmRec = createRecordingCtx();
      drawDungeonViewport(warmRec.ctx, nonGridDungeon, VP_W, VP_H, sampleT, {
        cameraX: 10,
        cameraY: 5,
      });
      const staticCanvas = activeDom.findStaticCanvas(VP_W, VP_H);
      const fillRectsAfterWarm = staticCanvas?.handle.counts.fillRect ?? -1;

      const panRec = createRecordingCtx();
      drawDungeonViewport(panRec.ctx, nonGridDungeon, VP_W, VP_H, sampleT, {
        cameraX: 12,
        cameraY: 5,
      });
      expect(staticCanvas?.handle.counts.fillRect).toBe(fillRectsAfterWarm);

      disposeTileCaches();
      const coldRec = createRecordingCtx();
      drawDungeonViewport(coldRec.ctx, nonGridDungeon, VP_W, VP_H, sampleT, {
        cameraX: 12,
        cameraY: 5,
      });

      const panMist = summarizeMistOutput(panRec);
      const coldMist = summarizeMistOutput(coldRec);
      nonGridColdFills += coldMist.fills.length;
      expect(panMist, `2F !validGrid (t=${sampleT}) pan cache hit must match cold render`).toEqual(
        coldMist,
      );
    }
    expect(nonGridColdFills).toBeGreaterThan(0);

    // (ii) Direct public API with ReadonlyMap & allCells
    const theme2 = FLOOR_THEMES[2];
    const onScreenOnly = [makeCell(18, 5, { marker: 'none' })];
    const apronCell = makeCell(19, 5, { marker: 'vault' });
    const mapLookup = new Map<string, DungeonRenderCell>([
      ['18,5', onScreenOnly[0] as DungeonRenderCell],
      ['19,5', apronCell],
    ]);
    let mapTotalFills = 0;
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const recMap = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        recMap.ctx,
        onScreenOnly,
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
        mapLookup,
        null,
      );
      mapTotalFills += extractSteleMistFills(recMap).length;

      const recAll = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        recAll.ctx,
        onScreenOnly,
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
        null,
        [onScreenOnly[0] as DungeonRenderCell, apronCell],
      );
      expect(summarizeMistOutput(recAll)).toEqual(summarizeMistOutput(recMap));
    }
    expect(mapTotalFills).toBeGreaterThan(0);

    // (iii) Single-read TOCTOU guard on off-screen apron gridCells landmark (read once in Step 2, once in Step 4 -> 0 NaN/crash)
    {
      let readsX = 0;
      let readsY = 0;
      const toctouApronCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX === 1 ? 19 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY === 1 ? 5 : Number.NaN;
        },
        walkable: true,
        fog: 'visible',
        marker: 'altar',
        hasLantern: false,
      };
      const gridW = 30;
      const gridH = 12;
      const grid: Array<DungeonRenderCell | undefined> = new Array(gridW * gridH).fill(undefined);
      const receptor = makeCell(18, 5, { marker: 'none' });
      grid[5 * gridW + 18] = receptor;
      grid[5 * gridW + 19] = toctouApronCell;
      const tRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        tRec.ctx,
        [receptor],
        -288,
        -24,
        48,
        theme2,
        MIST_SAMPLE_TIMES[0] ?? 0.3,
        undefined,
        undefined,
        VP_W,
        VP_H,
        undefined,
        grid,
        gridW,
        gridH,
      );
      expect(tRec.nonFiniteCalls).toHaveLength(0);
      expect(readsX, '2F apron landmark cell.x read strictly once per apron pass (Step 2 + Step 4)').toBe(2);
      expect(readsY, '2F apron landmark cell.y read strictly once per apron pass (Step 2 + Step 4)').toBe(2);
    }

    // (iv) Extreme finite coords (tileSize=1e155 and originX=±1e308) with gridCells
    const gridW = 10;
    const gridH = 10;
    const grid: Array<DungeonRenderCell | undefined> = new Array(gridW * gridH).fill(undefined);
    const hugeOn = makeCell(1, 2, { marker: 'none' });
    const hugeOff = makeCell(0, 2, { marker: 'altar' });
    grid[2 * gridW + 1] = hugeOn;
    grid[2 * gridW + 0] = hugeOff;

    let hugeFills = 0;
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const hugeRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        hugeRec.ctx,
        [hugeOn],
        -1e155,
        0,
        1e155,
        theme2,
        sampleT,
        undefined,
        undefined,
        1e158,
        1e158,
        undefined,
        grid,
        gridW,
        gridH,
      );
      expect(hugeRec.nonFiniteCalls).toHaveLength(0);
      hugeFills += extractSteleMistFills(hugeRec).length;
    }
    expect(hugeFills).toBeGreaterThan(0);

    for (const extremeOrigin of [-1e308, 1e308] as const) {
      const extRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        extRec.ctx,
        [hugeOn],
        extremeOrigin,
        0,
        48,
        theme2,
        1.25,
        undefined,
        undefined,
        VP_W,
        VP_H,
        undefined,
        grid,
        gridW,
        gridH,
      );
      expect(extRec.nonFiniteCalls).toHaveLength(0);
      expect(extRec.counts.save).toBe(0);
    }
  });

  it('2e. 2F rejects malformed/hostile/spoofed cellLookup and unsafe-integer gridCells/allCells without throwing or hanging, cleanly falling back to allCells/visibleWalkableCells', () => {
    const theme2 = FLOOR_THEMES[2];
    const onScreenOnly = [makeCell(18, 5, { marker: 'none' })];
    const apronFocal = makeCell(19, 5, { marker: 'vault' });
    const apronPlayer = makeCell(19, 5, { marker: 'none' });
    const validAllCells = [onScreenOnly[0] as DungeonRenderCell, apronFocal];
    const validPlayerAllCells = [onScreenOnly[0] as DungeonRenderCell, apronPlayer];
    const validMap = new Map<string, DungeonRenderCell>([
      ['18,5', onScreenOnly[0] as DungeonRenderCell],
      ['19,5', apronFocal],
    ]);

    // Find a phase sample where the off-screen apron focal emits mist ribbons
    let activeSampleT = MIST_SAMPLE_TIMES[0] ?? 0.3;
    let refSummary = {
      fills: [] as ReturnType<typeof summarizeMistOutput>['fills'],
      filaments: [] as ReturnType<typeof summarizeMistOutput>['filaments'],
    };
    for (const sampleT of MIST_SAMPLE_TIMES) {
      const probeRec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        probeRec.ctx,
        onScreenOnly,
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
        null,
        validAllCells,
      );
      const summary = summarizeMistOutput(probeRec);
      if (summary.fills.length > 0) {
        activeSampleT = sampleT;
        refSummary = summary;
        break;
      }
    }
    expect(refSummary.fills.length).toBeGreaterThan(0);

    const refBrazierRec = createRecordingCtx();
    drawSteleCloisterMistDriftOverlay(
      refBrazierRec.ctx,
      onScreenOnly,
      -288,
      -24,
      48,
      theme2,
      activeSampleT,
      19,
      5,
      VP_W,
      VP_H,
      [{ x: 19, y: 5, state: 'unlit' }],
      null,
      0,
      0,
      null,
      validPlayerAllCells,
    );
    const refBrazierSummary = summarizeMistOutput(refBrazierRec);
    expect(refBrazierSummary.fills.length).toBeGreaterThan(0);

    // (i) All malformed/hostile cellLookup payloads: 0 throws, saveDepth === 0, valid allCells fallback emits apron!
    const throwingPacked = Object.defineProperty({}, 'packed', {
      get() {
        throw new Error('boom');
      },
    });
    const throwingGet = Object.defineProperty({}, 'get', {
      get() {
        throw new Error('boom');
      },
    });
    const throwingValues = Object.defineProperty({}, 'values', {
      get() {
        throw new Error('boom');
      },
    });
    const malformedLookups: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: 'Object.create(null)', value: Object.create(null) },
      { label: '{}', value: {} },
      { label: '123', value: 123 },
      { label: '"bad"', value: 'bad' },
      { label: '{ packed: null }', value: { packed: null } },
      { label: '{ packed: {} }', value: { packed: {} } },
      { label: '{ packed: 123 }', value: { packed: 123 } },
      { label: '{ packed: new Map() }', value: { packed: new Map() } },
      { label: '{ get: () => undefined }', value: { get: () => undefined } },
      {
        label: '{ get: () => undefined, values: () => null }',
        value: { get: () => undefined, values: () => null },
      },
      {
        label: '{ get: () => undefined, values: () => "bad" }',
        value: { get: () => undefined, values: () => 'bad' },
      },
      {
        label: 'throwing values iterator',
        value: {
          get: () => undefined,
          values: () => ({
            [Symbol.iterator]() {
              throw new Error('boom');
            },
          }),
        },
      },
      { label: 'throwing packed getter', value: throwingPacked },
      { label: 'throwing get getter', value: throwingGet },
      { label: 'throwing values getter', value: throwingValues },
    ];

    for (const tc of malformedLookups) {
      // (a) Focal landmark apron scan fallback to allCells
      const recWithFallback = createRecordingCtx();
      expect(
        () =>
          drawSteleCloisterMistDriftOverlay(
            recWithFallback.ctx,
            onScreenOnly,
            -288,
            -24,
            48,
            theme2,
            activeSampleT,
            undefined,
            undefined,
            VP_W,
            VP_H,
            undefined,
            null,
            0,
            0,
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            validAllCells,
          ),
        `2F malformed cellLookup (${tc.label}) with allCells fallback must not throw`,
      ).not.toThrow();
      expect(recWithFallback.getSaveDepth(), `2F (${tc.label}) saveDepth === 0`).toBe(0);
      expect(recWithFallback.nonFiniteCalls, `2F (${tc.label}) 0 non-finite`).toHaveLength(0);
      expect(
        summarizeMistOutput(recWithFallback),
        `2F (${tc.label}) must fall back to allCells and emit off-screen landmark apron`,
      ).toEqual(refSummary);

      // (b) Off-screen brazier/player coord lookup fallback to allCells
      const recBrazierFallback = createRecordingCtx();
      expect(
        () =>
          drawSteleCloisterMistDriftOverlay(
            recBrazierFallback.ctx,
            onScreenOnly,
            -288,
            -24,
            48,
            theme2,
            activeSampleT,
            19,
            5,
            VP_W,
            VP_H,
            [{ x: 19, y: 5, state: 'unlit' }],
            null,
            0,
            0,
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            validPlayerAllCells,
          ),
        `2F malformed cellLookup (${tc.label}) brazier/player coord fallback must not throw`,
      ).not.toThrow();
      expect(recBrazierFallback.getSaveDepth()).toBe(0);
      expect(recBrazierFallback.nonFiniteCalls).toHaveLength(0);
      expect(
        summarizeMistOutput(recBrazierFallback),
        `2F (${tc.label}) brazier/player coord lookup must fall back to allCells`,
      ).toEqual(refBrazierSummary);

      // (c) Without allCells, degrades cleanly to visibleWalkableCells (0 throws, saveDepth === 0)
      const recNoFallback = createRecordingCtx();
      expect(
        () =>
          drawSteleCloisterMistDriftOverlay(
            recNoFallback.ctx,
            onScreenOnly,
            -288,
            -24,
            48,
            theme2,
            activeSampleT,
            19,
            5,
            VP_W,
            VP_H,
            [{ x: 19, y: 5, state: 'unlit' }],
            null,
            0,
            0,
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            null,
          ),
        `2F malformed cellLookup (${tc.label}) with null allCells must not throw`,
      ).not.toThrow();
      expect(recNoFallback.getSaveDepth()).toBe(0);
      expect(recNoFallback.nonFiniteCalls).toHaveLength(0);
    }

    // (ii) Spoofed public lookup carrying `packed` alongside valid `.get`/`.values` MUST NOT hijack isPackedCellLookup
    const spoofedWithValidMap: readonly { readonly label: string; readonly value: unknown }[] = [
      {
        label: 'spoofed { packed: null, get, values }',
        value: {
          packed: null,
          get: (k: string) => validMap.get(k),
          values: () => validMap.values(),
        },
      },
      {
        label: 'spoofed { packed: {}, get, values }',
        value: {
          packed: {},
          get: (k: string) => validMap.get(k),
          values: () => validMap.values(),
        },
      },
      {
        label: 'spoofed { packed: emptyMap, get, values }',
        value: {
          packed: new Map<number | string, DungeonRenderCell>(),
          get: (k: string) => validMap.get(k),
          values: () => validMap.values(),
        },
      },
      {
        label: 'spoofed throwing packed + valid get/values',
        value: Object.defineProperty(
          {
            get: (k: string) => validMap.get(k),
            values: () => validMap.values(),
          },
          'packed',
          {
            get() {
              throw new Error('boom');
            },
          },
        ),
      },
    ];
    for (const tc of spoofedWithValidMap) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            onScreenOnly,
            -288,
            -24,
            48,
            theme2,
            activeSampleT,
            undefined,
            undefined,
            VP_W,
            VP_H,
            undefined,
            null,
            0,
            0,
            tc.value as unknown as ReadonlyMap<string, DungeonRenderCell>,
            null,
          ),
        `2F ${tc.label} must not throw or hijack PackedCellLookup`,
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(summarizeMistOutput(rec)).toEqual(refSummary);
    }

    // (iii) Unsafe-integer gridWidth/gridHeight/length & Infinity length at originX = -48e19, tileSize = 48 (0 hang!)
    const throwingLenObj = Object.defineProperty({}, 'length', {
      get() {
        throw new Error('boom');
      },
    });
    const unsafeGrids: readonly {
      readonly label: string;
      readonly gridCells: unknown;
      readonly gridW: number;
      readonly gridH: number;
    }[] = [
      {
        label: 'gridWidth=1e20, gridHeight=1, length=1e20',
        gridCells: { length: 1e20 },
        gridW: 1e20,
        gridH: 1,
      },
      {
        label: 'gridWidth=1e9, gridHeight=1e9, length=1e18',
        gridCells: { length: 1e18 },
        gridW: 1e9,
        gridH: 1e9,
      },
      {
        label: 'gridCells.length=Infinity',
        gridCells: { length: Number.POSITIVE_INFINITY },
        gridW: 10,
        gridH: 10,
      },
      {
        label: 'gridCells throwing length getter',
        gridCells: throwingLenObj,
        gridW: 10,
        gridH: 10,
      },
    ];
    for (const tc of unsafeGrids) {
      const extremeRec = createRecordingCtx();
      expect(
        () =>
          drawSteleCloisterMistDriftOverlay(
            extremeRec.ctx,
            onScreenOnly,
            -48e19,
            0,
            48,
            theme2,
            activeSampleT,
            undefined,
            undefined,
            VP_W,
            VP_H,
            undefined,
            tc.gridCells as unknown as readonly (DungeonRenderCell | undefined)[],
            tc.gridW,
            tc.gridH,
          ),
        `2F unsafe grid (${tc.label}) at originX=-48e19 must exit immediately without throwing`,
      ).not.toThrow();
      expect(extremeRec.getSaveDepth()).toBe(0);
      expect(extremeRec.nonFiniteCalls).toHaveLength(0);
      expect(extremeRec.counts.save).toBe(0);

      const fallbackRec = createRecordingCtx();
      expect(
        () =>
          drawSteleCloisterMistDriftOverlay(
            fallbackRec.ctx,
            onScreenOnly,
            -288,
            -24,
            48,
            theme2,
            activeSampleT,
            undefined,
            undefined,
            VP_W,
            VP_H,
            undefined,
            tc.gridCells as unknown as readonly (DungeonRenderCell | undefined)[],
            tc.gridW,
            tc.gridH,
            null,
            validAllCells,
          ),
        `2F unsafe grid (${tc.label}) must fall back cleanly to allCells`,
      ).not.toThrow();
      expect(fallbackRec.getSaveDepth()).toBe(0);
      expect(fallbackRec.nonFiniteCalls).toHaveLength(0);
      expect(summarizeMistOutput(fallbackRec)).toEqual(refSummary);
    }

    // (iv) Unsafe-integer / throwing allCells length degrades safely to visibleWalkableCells
    const onScreenFocal = [makeCell(18, 5, { marker: 'altar' })];
    for (const badAll of [
      { length: 1e20 },
      { length: Number.POSITIVE_INFINITY },
      throwingLenObj,
    ] as const) {
      let emittedFills = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx();
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            onScreenFocal,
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
            null,
            badAll as unknown as readonly DungeonRenderCell[],
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        emittedFills += extractSteleMistFills(rec).length;
      }
      expect(emittedFills).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// [WORLD-AUD-27.3] Corrode-Tide Corner Fallback Wedges & Surge Rim Overflow Guard
// =============================================================================

describe('[WORLD-AUD-27.3] Corrode-tide corner fallback wedges & surge rim finite overflow hardening', () => {
  it('3a. traceCorrodeTideCornerFallbackWedges rejects overflowing coords (tx=1.7e308, tileSize=1e307) with false, 0 canvas calls, and 0 non-finite args while tracing valid coords cleanly', () => {
    const overflowInputs: readonly (readonly [number, number, number])[] = [
      [1.7e308, 1.7e308, 1e307],
      [1.7e308, 0, 1e307],
      [0, 1.7e308, 1e307],
      [Number.MAX_VALUE, 0, 1e300],
      [0, Number.MAX_VALUE, 1e300],
      [Number.NaN, 0, 48],
      [0, Number.POSITIVE_INFINITY, 48],
      [0, 0, Number.POSITIVE_INFINITY],
      [0, 0, 0],
      [0, 0, -48],
      [0, 0, Number.MIN_VALUE],
    ];

    for (const omitRect of [false, true] as const) {
      for (const [tx, ty, ts] of overflowInputs) {
        const rec = createRecordingCtx({ omitRect });
        const result = traceCorrodeTideCornerFallbackWedges(rec.ctx, tx, ty, ts);
        expect(
          result,
          `omitRect=${String(omitRect)} (${tx},${ty},${ts}) must return false`,
        ).toBe(false);
        expect(
          rec.counts.totalCalls,
          `omitRect=${String(omitRect)} (${tx},${ty},${ts}) must make 0 canvas calls`,
        ).toBe(0);
        expect(
          rec.nonFiniteCalls,
          `omitRect=${String(omitRect)} (${tx},${ty},${ts}) must emit 0 non-finite args`,
        ).toHaveLength(0);
      }

      // Valid normal and negative coords still trace cleanly
      for (const [tx, ty, ts] of [
        [48, 96, 48],
        [-48, -96, 48],
        [0, 0, 16],
      ] as const) {
        const rec = createRecordingCtx({ omitRect });
        const result = traceCorrodeTideCornerFallbackWedges(rec.ctx, tx, ty, ts);
        expect(result, `valid omitRect=${String(omitRect)} (${tx},${ty},${ts})`).toBe(true);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        if (!omitRect) {
          expect(rec.counts.rect).toBe(4);
        } else {
          expect(rec.counts.moveTo).toBe(4);
          expect(rec.counts.lineTo).toBe(12);
        }
      }
    }
  });

  it('3b. traceCorrodeTideSurgeRim rejects overflowing coords (tx=1.7e308, tileSize=1e307) across all masks/branches with false, 0 canvas calls, and 0 non-finite args while tracing valid coords cleanly', () => {
    const overflowCases: readonly {
      readonly label: string;
      readonly tx: number;
      readonly ty: number;
      readonly ts: number;
      readonly rimInset: number;
      readonly rimSillInset: number;
      readonly halfLw: number;
      readonly edgeMask: number;
      readonly clearOv?: number;
      readonly connMask?: number;
      readonly concaveMask?: number;
    }[] = [
      {
        label: 'exact R27 repro (edgeMask=0, rimInset < halfLw)',
        tx: 1.7e308,
        ty: 1.7e308,
        ts: 1e307,
        rimInset: 0,
        rimSillInset: 0,
        halfLw: 1e305,
        edgeMask: 0,
      },
      {
        label: 'edgeMask=0, rimInset >= halfLw rect path',
        tx: 1.7e308,
        ty: 1.7e308,
        ts: 1e307,
        rimInset: 2e305,
        rimSillInset: 2e305,
        halfLw: 1e305,
        edgeMask: 0,
      },
      {
        label: 'edgeMask=15 doorway split path',
        tx: 1.7e308,
        ty: 1.7e308,
        ts: 1e307,
        rimInset: 2e305,
        rimSillInset: 5e305,
        halfLw: 1e305,
        edgeMask: 15,
      },
      {
        label: 'connectedFloodMask + concaveCornerMask path',
        tx: 1.7e308,
        ty: 1.7e308,
        ts: 1e307,
        rimInset: 2e305,
        rimSillInset: 5e305,
        halfLw: 1e305,
        edgeMask: 0,
        connMask: 5,
        concaveMask: 1,
      },
      {
        label: 'x-only overflow',
        tx: 1.7e308,
        ty: 0,
        ts: 1e307,
        rimInset: 0,
        rimSillInset: 0,
        halfLw: 1e305,
        edgeMask: 1,
      },
      {
        label: 'y-only overflow',
        tx: 0,
        ty: 1.7e308,
        ts: 1e307,
        rimInset: 0,
        rimSillInset: 0,
        halfLw: 1e305,
        edgeMask: 2,
      },
      {
        label: 'negative subtraction overflow on rx1',
        tx: -1.79e308,
        ty: 0,
        ts: 1e305,
        rimInset: 1e307,
        rimSillInset: 1e307,
        halfLw: 1e306,
        edgeMask: 1,
      },
    ];

    for (const omitRect of [false, true] as const) {
      for (const tc of overflowCases) {
        const rec = createRecordingCtx({ omitRect });
        const result = traceCorrodeTideSurgeRim(
          rec.ctx,
          tc.tx,
          tc.ty,
          tc.ts,
          tc.rimInset,
          tc.rimSillInset,
          tc.halfLw,
          tc.edgeMask,
          tc.clearOv,
          tc.connMask ?? 0,
          tc.concaveMask ?? 0,
        );
        expect(result, `omitRect=${String(omitRect)} ${tc.label} must return false`).toBe(false);
        expect(
          rec.counts.totalCalls,
          `omitRect=${String(omitRect)} ${tc.label} must make 0 canvas calls`,
        ).toBe(0);
        expect(
          rec.nonFiniteCalls,
          `omitRect=${String(omitRect)} ${tc.label} must emit 0 non-finite args`,
        ).toHaveLength(0);
      }
    }

    // Large finite tileSize = 1e155 where clearRadius * clearRadius overflows to Infinity must emit valid scaled-ratio segments with 0 non-finite args
    {
      const rec = createRecordingCtx();
      const traced = traceCorrodeTideSurgeRim(
        rec.ctx,
        0,
        0,
        1e155,
        0.15e155,
        0.15e155,
        0.01e155,
        1,
      );
      expect(traced).toBe(true);
      expect(rec.counts.moveTo).toBeGreaterThan(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
    }

    // Valid normal coordinates still trace cleanly across edgeMask=0, edgeMask=15, and connected masks
    for (const [edgeMask, connMask, concaveMask] of [
      [0, 0, 0],
      [1, 0, 0],
      [15, 0, 0],
      [0, 5, 1],
    ] as const) {
      const rec = createRecordingCtx();
      const traced = traceCorrodeTideSurgeRim(
        rec.ctx,
        48,
        96,
        48,
        2.88,
        7.645,
        0.925,
        edgeMask,
        undefined,
        connMask,
        concaveMask,
      );
      expect(
        traced,
        `valid edgeMask=${edgeMask} conn=${connMask} concave=${concaveMask}`,
      ).toBe(true);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      expect(rec.counts.totalCalls).toBeGreaterThan(0);
    }
  });

  it('3c. static source hygiene on 2F/5F internal overlays, corrode tracers, public signatures, and this test file', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-27-pan-apron-and-tide-overflow.test.ts'),
      'utf8',
    );
    const FORBIDDEN_BLUR = 'shadow' + 'Blur';
    const BARE_ALPHA = '.global' + 'Alpha';

    const extractRange = (startAnchor: string, endAnchor: string): string => {
      const start = tilesSrc.indexOf(startAnchor);
      expect(start, `locate start anchor ${startAnchor}`).toBeGreaterThan(-1);
      const end = tilesSrc.indexOf(endAnchor, start + startAnchor.length);
      expect(end, `locate end anchor ${endAnchor}`).toBeGreaterThan(start);
      return tilesSrc.slice(start, end);
    };
    const extractSignature = (name: string): string => {
      const start = tilesSrc.indexOf(`export function ${name}(`);
      expect(start, `locate signature ${name}`).toBeGreaterThan(-1);
      const closeParen = tilesSrc.indexOf('):', start);
      expect(closeParen, `locate signature end ${name}`).toBeGreaterThan(start);
      return tilesSrc.slice(start, closeParen + 2);
    };
    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    expect(tilesSrc.includes(FORBIDDEN_BLUR)).toBe(false);
    expect(testSrc.includes(FORBIDDEN_BLUR)).toBe(false);
    expect(testSrc.includes(BARE_ALPHA)).toBe(false);
    expect(testSrc).not.toContain('@ts-' + 'ignore');
    expect(testSrc).not.toContain('@ts-' + 'expect-error');
    expect(testSrc).not.toContain('eslint-' + 'disable');

    // Public exported signatures must NOT leak private AnyCellLookup type
    for (const pubName of [
      'drawSteleCloisterMistDriftOverlay',
      'drawBellGalleryResonanceOverlay',
    ] as const) {
      const sig = extractSignature(pubName);
      expect(sig, `${pubName} public signature must not leak AnyCellLookup`).not.toContain(
        'AnyCellLookup',
      );
    }

    const steleMistFullBlock = extractRange(
      'function compactReachableSteleMistOffscreenStash(',
      'function isSealCourtPlinthAnchor(',
    );
    const bellResonanceFullBlock = extractRange(
      'function compactReachableBellOffscreenStash(',
      'function isCourtyardPlinthAnchor(',
    );
    const corrodeTracersFullBlock = extractRange(
      'function traceCorrodeSurgeHorizEdge(',
      'export function drawCorrodeTideOverlay(',
    );
    const lookupSanitizersBlock = extractRange(
      'function isValidLookupMap(',
      'interface CorridorDepthStops',
    );

    expect(steleMistFullBlock).toContain('export function drawSteleCloisterMistDriftOverlay(');
    expect(bellResonanceFullBlock).toContain('export function drawBellGalleryResonanceOverlay(');
    expect(corrodeTracersFullBlock).toContain(
      'export function traceCorrodeTideCornerFallbackWedges(',
    );
    expect(corrodeTracersFullBlock).toContain('export function traceCorrodeTideSurgeRim(');

    for (const [label, fn] of [
      ['2F mist helpers + overlay block', steleMistFullBlock],
      ['5F bell helpers + overlay block', bellResonanceFullBlock],
      ['corrode surge & fallback helpers + tracers block', corrodeTracersFullBlock],
      ['lookup & grid runtime sanitizers block', lookupSanitizersBlock],
    ] as const) {
      const codeOnly = stripComments(fn);
      expect(fn.includes(FORBIDDEN_BLUR), `${label}: 0 forbidden blur`).toBe(false);
      expect(codeOnly.includes(BARE_ALPHA), `${label}: 0 bare alpha`).toBe(false);
      expect(fn, `${label}: 0 ts-ignore`).not.toContain('@ts-' + 'ignore');
      expect(fn, `${label}: 0 ts-expect-error`).not.toContain('@ts-' + 'expect-error');
      expect(fn, `${label}: 0 lint-disable`).not.toContain('eslint-' + 'disable');
    }

    for (const [label, fn] of [
      ['2F mist helpers + overlay block', steleMistFullBlock],
      ['5F bell helpers + overlay block', bellResonanceFullBlock],
      ['lookup & grid runtime sanitizers block', lookupSanitizersBlock],
    ] as const) {
      const codeOnly = stripComments(fn);
      expect(codeOnly, `${label}: 0 withAlpha churn`).not.toMatch(/\bwithAlpha\s*\(/);
      expect(codeOnly, `${label}: 0 rgba churn`).not.toMatch(/\brgba\s*\(/);
    }
  });
});
