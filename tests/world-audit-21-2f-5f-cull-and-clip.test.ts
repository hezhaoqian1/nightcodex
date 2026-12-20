import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import {
  BELL_RESONANCE_CHIME_WAVE,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawDungeonViewport,
  drawSteleCloisterMistDriftOverlay,
  type DungeonRenderCell,
  type DungeonRenderView,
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
  readonly nonSnapshottingSaveRestore?: boolean;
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

function rectOverlapArea(a: RecordedRect, b: RecordedRect): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

function createRecordingCtx(opts: RecordingCtxOptions = {}): RecordingCtx {
  const initialAlpha = opts.initialAlpha ?? 1;
  const omitClipMethods = opts.omitClipMethods ?? false;
  const nonSnapshotting = opts.nonSnapshottingSaveRestore ?? false;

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
      if (!nonSnapshotting) {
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
      }
    },
    restore(): void {
      saveDepth -= 1;
      counts.restore += 1;
      if (!nonSnapshotting) {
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

function compute2FReach(ts: number): { readonly reachX: number; readonly cullReachY: number } {
  const maxDriftX = ts * 0.42;
  const maxDriftY = ts * 0.08;
  const maxRibbonRx = ts * 0.38;
  const maxRibbonRy = ts * 0.085;
  const filamentLineWidth = Math.max(0.85, (1.15 * ts) / TILE_METRICS.size);
  return {
    reachX: maxDriftX + maxRibbonRx,
    cullReachY: ts * 0.26 + maxDriftY + maxRibbonRy * 1.33 + filamentLineWidth * 0.5,
  };
}

function compute5FReach(ts: number): number {
  const maxR = ts * 1.55;
  const primaryLineWidth = Math.max(1.0, (1.35 * ts) / TILE_METRICS.size);
  const echoLineWidth = Math.max(0.85, (1.0 * ts) / TILE_METRICS.size);
  return maxR + Math.max(primaryLineWidth, echoLineWidth) * 0.5;
}

let activeSpyDomRestore: (() => void) | null = null;

function installSpyDom(): void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDocument = {
    createElement: (tag: string): { width: number; height: number; getContext: (kind: string) => CanvasRenderingContext2D | null } => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected element tag: ${tag}`);
      }
      const handle = createRecordingCtx();
      return {
        width: 0,
        height: 0,
        getContext: (kind: string) => (kind === '2d' ? handle.ctx : null),
      };
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDocument,
  });
  activeSpyDomRestore = () => {
    if (prevDescriptor !== undefined) {
      Object.defineProperty(globalThis, 'document', prevDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).document;
    }
  };
}

afterEach(() => {
  disposeTileCaches();
  if (activeSpyDomRestore !== null) {
    activeSpyDomRestore();
    activeSpyDomRestore = null;
  }
});

describe('[WORLD-AUD-21.1][P1] 2F「残碑回廊」exact reach pre-cull against off-screen row slot starvation', () => {
  const theme2 = FLOOR_THEMES[2];

  it('1a. standalone Tier 1-4 repro: off-screen row y=0 (both candidatePad band cy=-48 and resting 1280x720 flush row cy=-24) steals 0 slots', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 384;

    // Tier 1 (unlit braziers) & Tier 2 (landmarks) at originY = -72 (y=0 -> ry=-72..-24, cy=-48; old 1.6*ts=76.8 accepted it!)
    for (const mode of ['tier1-braziers', 'tier2-landmarks'] as const) {
      const cells: DungeonRenderCell[] = [];
      const braziers: SteleBrazierRenderItem[] = [];
      for (let x = 1; x <= 8; x += 1) {
        cells.push(makeCell(x, 0, { marker: mode === 'tier2-landmarks' ? 'altar' : 'none' }));
        if (mode === 'tier1-braziers') {
          braziers.push({ x, y: 0, state: 'unlit' });
        }
      }
      // On-screen sanctuary at (3, 4) and player at (6, 4) (ry = -72 + 192 = 120..168)
      cells.push(makeCell(3, 4, { marker: 'sanctuary' }));
      cells.push(makeCell(6, 4, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        cells,
        0,
        -72,
        ts,
        theme2,
        1.25,
        6,
        4,
        vpW,
        vpH,
        braziers.length > 0 ? braziers : undefined,
      );
      expect(rec.getSaveDepth(), `${mode}: balanced save/restore`).toBe(0);
      expect(rec.counts.clip, `${mode}: on-screen mist establishes clip`).toBe(1);
      expect(rec.fills.length, `${mode}: on-screen mist fills NOT starved`).toBeGreaterThanOrEqual(2);
      expect(rec.strokes.length, `${mode}: matching filament strokes NOT starved`).toBe(rec.fills.length);
      for (const f of rec.fills) {
        expect(f.style).toBe(STELE_MIST_RIBBON_PIGMENT);
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(f.bounds.cy, `${mode}: zero fills emitted from off-screen y=0`).toBeGreaterThan(0);
        }
      }
    }

    // Tier 3 (off-screen player at (2, 0), cy=-48) must NOT steal slot #8 from on-screen sparse lattice anchors
    {
      const cells: DungeonRenderCell[] = [
        makeCell(2, 0, { marker: 'none' }), // off-screen player cell
        makeCell(1, 3, { marker: 'sanctuary' }),
        makeCell(2, 3, { marker: 'relic' }),
        makeCell(3, 3, { marker: 'vault' }),
        makeCell(4, 3, { marker: 'altar' }),
        makeCell(5, 3, { marker: 'exit' }),
        makeCell(6, 3, { marker: 'entrance' }),
        makeCell(7, 3, { marker: 'sanctuary' }),
        // 8th slot candidate: on-screen sparse lattice anchor (5, 5) since (5 + 2*5) % 5 === 0
        makeCell(5, 5, { marker: 'none' }),
      ];
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, -72, ts, theme2, 1.25, 2, 0, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      const emittedRows = new Set(
        rec.fills.map((f) => (f.bounds !== null ? Math.floor((f.bounds.cy - -72) / ts) : -99)),
      );
      expect(emittedRows.has(0), 'off-screen player row y=0 must not steal slot #8').toBe(false);
      expect(emittedRows.has(5), 'on-screen lattice anchor (5,5) must claim slot #8').toBe(true);
    }

    // Tier 4 (sparse lattice anchors on off-screen row y=0, cy=-48) must NOT starve on-screen bare corridor y=4
    {
      const cells: DungeonRenderCell[] = [];
      // 8 off-screen lattice anchors on y=0: x = 0, 5, 10, 15, 20, 25, 30, 35 (all within wide vpW=2000)
      for (let k = 0; k < 8; k += 1) {
        cells.push(makeCell(k * 5, 0, { marker: 'none' }));
      }
      // On-screen lattice anchors on y=4: (2, 4) -> (2 + 8) % 5 === 0, (7, 4) -> (7 + 8) % 5 === 0
      cells.push(makeCell(2, 4, { marker: 'none' }));
      cells.push(makeCell(7, 4, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, -72, ts, theme2, 1.25, undefined, undefined, 2000, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.fills.length, 'Tier 4 on-screen lattice anchors must not be starved').toBeGreaterThanOrEqual(2);
      for (const f of rec.fills) {
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(f.bounds.cy).toBeGreaterThan(0);
        }
      }
    }

    // Canonical 1280x720 resting-camera flush-outside row: originY = -48, y=0 has ry=-48..0, cy=-24
    // Max drawn mist vertical extent is < 0.5*ts, so y=0 can draw 0px inside [0,720] and MUST steal 0 slots!
    {
      const cells: DungeonRenderCell[] = [];
      for (let x = 2; x <= 9; x += 1) {
        cells.push(makeCell(x, 0, { marker: 'altar' }));
      }
      cells.push(makeCell(5, 5, { marker: 'sanctuary' }));
      cells.push(makeCell(7, 5, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        cells,
        0,
        -48,
        ts,
        theme2,
        1.25,
        7,
        5,
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.fills.length, 'flush-outside resting-camera y=0 must not starve on-screen tiles').toBeGreaterThanOrEqual(2);
      for (const f of rec.fills) {
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(f.bounds.cy).toBeGreaterThan(0);
        }
      }
    }
  });

  it('1b. full drawDungeonViewport 2F repro: off-screen candidatePad row y=0 with 8 landmarks or 8 unlit braziers does NOT starve on-screen mist', () => {
    installSpyDom();

    // Sub-case A: 640x384 viewport, playerY = 5 -> originY = 192 - 5.5*48 = -72; row y=0 (ry=-72..-24, cy=-48) is inside candidatePad=96!
    {
      const width = 16;
      const height = 12;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          // Make y=1 a wall separator so row y=0 (cy=-48) is unambiguously separated from on-screen room y>=2
          const isWall = x === 0 || x === width - 1 || y === height - 1 || y === 1;
          const marker: RoomMarker =
            y === 0 && x >= 2 && x <= 9
              ? 'altar'
              : x === 4 && y === 5
                ? 'sanctuary'
                : 'none';
          cells.push(makeCell(x, y, { walkable: !isWall, fog: 'visible', marker }));
        }
      }
      const view: DungeonRenderView = {
        floor: 2,
        width,
        height,
        playerX: 6,
        playerY: 5,
        cells,
      };
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, view, 640, 384, 1.35, { skipPlayerToken: true });
      expect(rec.getSaveDepth()).toBe(0);

      const mistRibbons = rec.fills.filter(
        (f) =>
          f.style === STELE_MIST_RIBBON_PIGMENT &&
          f.bounds !== null &&
          f.bounds.width / Math.max(1e-6, f.bounds.height) >= 2.5,
      );
      const mistFilaments = rec.strokes.filter((s) => s.style === STELE_MIST_FILAMENT_PIGMENT && s.points.length === 5);
      expect(mistRibbons.length, 'drawDungeonViewport 2F must render on-screen mist ribbons').toBeGreaterThanOrEqual(2);
      expect(mistFilaments.length, 'drawDungeonViewport 2F must render matching core filaments').toBe(mistRibbons.length);
      for (const f of mistRibbons) {
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(f.bounds.cy, 'no off-screen y=0 ribbons emitted').toBeGreaterThan(0);
        }
      }
    }

    // Sub-case B: Canonical 1280x720 resting camera, playerY = 8 -> originY = 360 - 8.5*48 = -48; row y=0 has 8 unlit braziers!
    {
      disposeTileCaches();
      const width = 20;
      const height = 16;
      const cells: DungeonRenderCell[] = [];
      const steleBraziers: SteleBrazierRenderItem[] = [];
      for (let x = 2; x <= 9; x += 1) {
        steleBraziers.push({ x, y: 0, state: 'unlit' });
      }
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isOuterWall = x === 0 || x === width - 1 || y === height - 1;
          cells.push(
            makeCell(x, y, {
              walkable: !isOuterWall,
              fog: 'visible',
              marker: x === 8 && y === 8 ? 'sanctuary' : 'none',
            }),
          );
        }
      }
      const view: DungeonRenderView = {
        floor: 2,
        width,
        height,
        playerX: 10,
        playerY: 8,
        cells,
        steleBraziers,
      };
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.35, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);

      const mistRibbons = rec.fills.filter(
        (f) =>
          f.style === STELE_MIST_RIBBON_PIGMENT &&
          f.bounds !== null &&
          f.bounds.width / Math.max(1e-6, f.bounds.height) >= 2.5,
      );
      expect(
        mistRibbons.length,
        'canonical 1280x720 resting camera (originY=-48) must NOT starve when y=0 holds 8 unlit braziers',
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it('1c. 2F boundary fidelity & extreme finite coords across ts=12/32/48: half-exposed & horizontal-drift tiles render while cy + cullReachY <= 0 exits with 0 saves/clips', () => {
    for (const ts of [12, 32, 48] as const) {
      const vpW = ts * 10;
      const vpH = ts * 8;
      const half = ts * 0.5;
      const { reachX, cullReachY } = compute2FReach(ts);

      // Half-exposed tiles straddling all 4 viewport edges render cleanly (NOT clipped away)
      const halfExposed = [
        { label: `ts=${ts} top half-exposed`, ox: 0, oy: -half, gx: 3, gy: 0 },
        { label: `ts=${ts} bottom half-exposed`, ox: 0, oy: half, gx: 3, gy: 7 },
        { label: `ts=${ts} left half-exposed`, ox: -half, oy: 0, gx: 0, gy: 3 },
        { label: `ts=${ts} right half-exposed`, ox: half, oy: 0, gx: 9, gy: 3 },
      ] as const;
      for (const hc of halfExposed) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          [makeCell(hc.gx, hc.gy, { marker: 'sanctuary' })],
          hc.ox,
          hc.oy,
          ts,
          theme2,
          1.2,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth(), hc.label).toBe(0);
        expect(rec.counts.clip, `${hc.label}: clip established`).toBe(1);
        expect(rec.fills.length, `${hc.label}: renders ribbon fills`).toBeGreaterThanOrEqual(1);
        expect(rec.strokes.length, `${hc.label}: renders filament strokes`).toBe(rec.fills.length);
      }

      // Left-adjacent off-screen tile (cx = -half, cx + reachX = +0.30*ts > 0) drifts horizontally onto on-screen tile (0, 3)
      {
        const driftCells = [
          makeCell(-1, 3, { marker: 'sanctuary' }),
          makeCell(0, 3, { marker: 'none' }),
        ];
        let driftedFrames = 0;
        for (let step = 0; step < 18; step += 1) {
          const rec = createRecordingCtx();
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            driftCells,
            0,
            0,
            ts,
            theme2,
            step * 0.3,
            undefined,
            undefined,
            vpW,
            vpH,
          );
          if (rec.fills.length > 0 && rec.counts.clip === 1) {
            driftedFrames += 1;
          }
        }
        expect(driftedFrames, `ts=${ts}: left-edge emitter within reachX must drift onto visible edge tile`).toBeGreaterThanOrEqual(4);
      }

      // Strictly outside reach (cy + cullReachY <= 0, cy - cullReachY >= vpH, cx + reachX <= 0, cx - reachX >= vpW) -> 0 saves/clips/fills/strokes
      // Use tiny 1e-6 eps so IEEE-754 (oy + 0.5*ts) + reach doesn't bounce to +1e-15 above 0, plus exact flush-outside ryEnd=0!
      const eps = 1e-6;
      const outsideCases = [
        { label: `ts=${ts} top flush-outside (ryEnd=0)`, ox: 0, oy: -ts, gx: 3, gy: 0 },
        { label: `ts=${ts} bottom flush-outside (ry=vpH)`, ox: 0, oy: vpH, gx: 3, gy: 0 },
        { label: `ts=${ts} top cy=-cullReachY-eps`, ox: 0, oy: -cullReachY - half - eps, gx: 3, gy: 0 },
        { label: `ts=${ts} bottom cy=vpH+cullReachY+eps`, ox: 0, oy: vpH + cullReachY - half + eps, gx: 3, gy: 0 },
        { label: `ts=${ts} left cx=-reachX-eps`, ox: -reachX - half - eps, oy: 0, gx: 0, gy: 3 },
        { label: `ts=${ts} right cx=vpW+reachX+eps`, ox: vpW + reachX - half + eps, oy: 0, gx: 0, gy: 3 },
      ] as const;
      for (const oc of outsideCases) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          [makeCell(oc.gx, oc.gy, { marker: 'sanctuary' })],
          oc.ox,
          oc.oy,
          ts,
          theme2,
          1.2,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.counts.save, `${oc.label}: 0 saves`).toBe(0);
        expect(rec.counts.clip, `${oc.label}: 0 clips`).toBe(0);
        expect(rec.fills, `${oc.label}: 0 fills`).toHaveLength(0);
        expect(rec.strokes, `${oc.label}: 0 strokes`).toHaveLength(0);
      }
    }

    // Extreme finite coordinates fail closed BEFORE ctx.save()
    for (const [ox, tsVal] of [
      [0, 1.2e308],
      [-Number.MAX_VALUE, 1e307],
    ] as const) {
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [makeCell(0, 0, { marker: 'sanctuary' })],
        ox,
        0,
        tsVal,
        theme2,
        1.1,
        0,
        0,
        640,
        480,
      );
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.fills).toHaveLength(0);
      expect(rec.strokes).toHaveLength(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
  });
});

describe('[WORLD-AUD-21.2][P2] 5F「幽鸣钟廊」exact reach pre-cull, active-wave clip pre-filter/merge & empty-frame early exit', () => {
  const theme5 = FLOOR_THEMES[5];
  const p5 = theme5.palette;

  it('2a. standalone 5F repro: 6 off-screen y=0 foci in (reach, 2*ts) band steal 0 slots; exact reach boundary across ts=12/32/48', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 384;
    // originY = -108 -> row y=0 has ry=-108..-60, cy=-84.
    // Old cullMargin = 2.0*48 = 96 accepted (-84 + 96 = +12 > 0) and stole all 6/6 slots!
    // Exact reach = 74.4 + 0.675 = 75.075 rejects (-84 + 75.075 = -8.925 <= 0).
    const cells: DungeonRenderCell[] = [];
    for (let x = 1; x <= 6; x += 1) {
      cells.push(makeCell(x, 0, { marker: x % 2 === 0 ? 'boss' : 'altar' }));
    }
    // On-screen focal tile (3, 5) and player tile (6, 5) (ry = -108 + 240 = 132..180, cy = 156)
    cells.push(makeCell(3, 5, { marker: 'exit' }));
    cells.push(makeCell(6, 5, { marker: 'none' }));

    const rec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, -108, ts, theme5, 0.72, 6, 5, vpW, vpH);
    expect(rec.getSaveDepth()).toBe(0);
    expect(rec.counts.clip).toBe(1);

    const emittedCenters = new Set(
      rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
    );
    expect(emittedCenters).toEqual(
      new Set([
        `${Math.round(3.5 * ts)},${Math.round(-108 + 5.5 * ts)}`,
        `${Math.round(6.5 * ts)},${Math.round(-108 + 5.5 * ts)}`,
      ]),
    );

    // Tier 2 off-screen player at cy=-84 must NOT steal slot #6 from a 6th on-screen focal tile
    {
      const pCells: DungeonRenderCell[] = [
        makeCell(2, 0, { marker: 'none' }), // off-screen player
        makeCell(1, 5, { marker: 'boss' }),
        makeCell(2, 5, { marker: 'exit' }),
        makeCell(3, 5, { marker: 'altar' }),
        makeCell(4, 5, { marker: 'boss' }),
        makeCell(5, 5, { marker: 'exit' }),
        makeCell(6, 5, { marker: 'altar' }),
      ];
      const pRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(pRec.ctx, pCells, 0, -108, ts, theme5, 0.72, 2, 0, vpW, vpH);
      expect(pRec.getSaveDepth()).toBe(0);
      const pCenters = new Set(
        pRec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(pCenters.size).toBe(6);
      for (const s of pRec.strokes) {
        for (const a of s.arcs) {
          expect(a.y, 'off-screen player y=0 must not emit arcs').toBeGreaterThan(0);
        }
      }
    }

    // Boundary fidelity across ts = 12, 32, 48
    for (const curTs of [12, 32, 48] as const) {
      const w = curTs * 10;
      const h = curTs * 8;
      const half = curTs * 0.5;
      const reach = compute5FReach(curTs);

      // Half-exposed focal tiles straddling all 4 edges render cleanly
      const halfExposed = [
        { label: `ts=${curTs} top half-exposed`, ox: 0, oy: -half, gx: 3, gy: 0 },
        { label: `ts=${curTs} bottom half-exposed`, ox: 0, oy: half, gx: 3, gy: 7 },
        { label: `ts=${curTs} left half-exposed`, ox: -half, oy: 0, gx: 0, gy: 3 },
        { label: `ts=${curTs} right half-exposed`, ox: half, oy: 0, gx: 9, gy: 3 },
      ] as const;
      for (const hc of halfExposed) {
        const hRec = createRecordingCtx();
        drawBellGalleryResonanceOverlay(
          hRec.ctx,
          [makeCell(hc.gx, hc.gy, { marker: 'boss' })],
          hc.ox,
          hc.oy,
          curTs,
          theme5,
          0.75,
          undefined,
          undefined,
          w,
          h,
        );
        expect(hRec.getSaveDepth(), hc.label).toBe(0);
        expect(hRec.counts.clip, `${hc.label}: clip established`).toBe(1);
        expect(hRec.strokes.length, `${hc.label}: renders resonance strokes`).toBeGreaterThanOrEqual(2);
      }

      // Slightly off-screen top focal tile INSIDE reach (cy = -(reach - curTs*0.25)) still reaches on-screen floor row
      {
        const oyNear = -(reach - curTs * 0.25) - half;
        // Put visible walkable floor tiles spanning y=0..2 so the top viewport strip y>=0 has walkable clip floor!
        const nearCells = [
          makeCell(3, 0, { marker: 'boss' }),
          makeCell(2, 1, { marker: 'none' }),
          makeCell(3, 1, { marker: 'none' }),
          makeCell(4, 1, { marker: 'none' }),
          makeCell(2, 2, { marker: 'none' }),
          makeCell(3, 2, { marker: 'none' }),
          makeCell(4, 2, { marker: 'none' }),
        ];
        let renderedNearFrames = 0;
        for (let step = 0; step < 18; step += 1) {
          const nRec = createRecordingCtx();
          drawBellGalleryResonanceOverlay(
            nRec.ctx,
            nearCells,
            0,
            oyNear,
            curTs,
            theme5,
            step * 0.2,
            undefined,
            undefined,
            w,
            h,
          );
          if (nRec.strokes.length > 0 && nRec.counts.clip === 1) {
            renderedNearFrames += 1;
          }
        }
        expect(
          renderedNearFrames,
          `ts=${curTs}: off-screen focal inside reach must radiate outer crest onto visible edge floor`,
        ).toBeGreaterThanOrEqual(4);
      }

      // Strictly outside reach (cy + reach <= 0, cy - reach >= h, cx + reach <= 0, cx - reach >= w) -> 0 saves/clips/strokes
      const eps = 1e-6;
      const outside = [
        { label: `ts=${curTs} top cy=-reach-eps`, ox: 0, oy: -reach - half - eps, gx: 3, gy: 0 },
        { label: `ts=${curTs} bottom cy=h+reach+eps`, ox: 0, oy: h + reach - half + eps, gx: 3, gy: 0 },
        { label: `ts=${curTs} left cx=-reach-eps`, ox: -reach - half - eps, oy: 0, gx: 0, gy: 3 },
        { label: `ts=${curTs} right cx=w+reach+eps`, ox: w + reach - half + eps, oy: 0, gx: 0, gy: 3 },
      ] as const;
      for (const oc of outside) {
        const oRec = createRecordingCtx();
        drawBellGalleryResonanceOverlay(
          oRec.ctx,
          [makeCell(oc.gx, oc.gy, { marker: 'boss' })],
          oc.ox,
          oc.oy,
          curTs,
          theme5,
          0.75,
          undefined,
          undefined,
          w,
          h,
        );
        expect(oRec.counts.save, `${oc.label}: 0 saves`).toBe(0);
        expect(oRec.counts.clip, `${oc.label}: 0 clips`).toBe(0);
        expect(oRec.strokes, `${oc.label}: 0 strokes`).toHaveLength(0);
      }
    }
  });

  it('2b. full drawDungeonViewport 5F smooth-scroll repro: 6 off-screen y=0 foci inside candidatePad=2*ts do NOT starve player or on-screen altar', () => {
    installSpyDom();
    const ts = 48;
    const vpW = 640;
    const vpH = 384;
    // Smooth scroll: playerY = 5.75 -> rawOriginY = 192 - 6.25 * 48 = -108.
    // Row y=0 has ry=-108..-60, ryEnd=-60 > -candidatePad (-96) -> IN visWalk!
    // cy = -84 -> old cullMargin=96 accepted y=0 and starved the entire screen; exact reach=75.075 rejects y=0!
    const width = 14;
    const height = 12;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall = x === 0 || x === width - 1 || y === height - 1;
        const marker: RoomMarker =
          y === 0 && x >= 2 && x <= 7
            ? 'altar'
            : x === 4 && y === 6
              ? 'altar'
              : 'none';
        cells.push(makeCell(x, y, { walkable: !isWall, fog: 'visible', marker }));
      }
    }
    const view: DungeonRenderView = {
      floor: 5,
      width,
      height,
      playerX: 6,
      playerY: 5.75,
      cells,
    };

    const rec = createRecordingCtx();
    drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.72, { skipPlayerToken: true });
    expect(rec.getSaveDepth()).toBe(0);

    const resonanceStrokes = rec.strokes.filter(
      (s) => s.style === BELL_RESONANCE_CHIME_WAVE && s.arcs.length >= 4,
    );
    expect(
      resonanceStrokes.length,
      '5F drawDungeonViewport smooth scroll must render on-screen altar & player arcs',
    ).toBeGreaterThanOrEqual(4);

    const centersY = new Set(resonanceStrokes.map((s) => Math.round(s.arcs[0]?.y ?? -999)));
    for (const cy of centersY) {
      expect(cy, 'zero arcs emitted from off-screen y=0 row').toBeGreaterThan(0);
    }
    // Both on-screen altar (4,6) and player tile (6,6) sit at y=6 -> cy = -108 + 6.5*48 = 204
    const expectedOnScreenCy = Math.round(-108 + 6.5 * ts);
    expect(centersY.has(expectedOnScreenCy)).toBe(true);
  });

  it('2c. 5F horizontal run-length clip merging, viewport & active-wave pre-filtering, empty-frame early exit (saves=0/clips=0/strokes=0), TOCTOU & extreme finite coords', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 384;
    const vpRect: RecordedRect = { x: 0, y: 0, w: vpW, h: vpH };

    // (i) Room with contiguous rows, wall/explored/hidden gaps, off-screen candidatePad cells, and far on-screen cells outside wave envelope
    const allowedVisibleWalkable = new Set<string>();
    const roomCells: DungeonRenderCell[] = [];
    for (let y = -1; y <= 9; y += 1) {
      for (let x = -1; x <= 14; x += 1) {
        const isWallGap = x === 4 && y === 3;
        const isExploredGap = x === 4 && y === 4;
        const isHiddenGap = x === 5 && y === 4;
        const walkable = !isWallGap;
        const fog: FogState = isExploredGap ? 'explored' : isHiddenGap ? 'hidden' : 'visible';
        const marker: RoomMarker = x === 3 && y === 3 ? 'boss' : 'none';
        roomCells.push(makeCell(x, y, { walkable, fog, marker }));
        if (walkable && fog === 'visible') {
          allowedVisibleWalkable.add(`${x},${y}`);
        }
      }
    }

    const sortedRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(sortedRec.ctx, roomCells, 0, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
    expect(sortedRec.getSaveDepth()).toBe(0);
    expect(sortedRec.counts.clip).toBe(1);
    const sortedRects = getAllClipRects(sortedRec);
    expect(sortedRects.length).toBeGreaterThanOrEqual(1);
    // Must merge horizontally AND filter out off-screen + far on-screen cells (raw visible walkable count > 150!)
    expect(sortedRects.length).toBeLessThan(12);
    expect(sortedRects.some((r) => r.w >= ts * 2 - 1e-6), 'must emit merged multi-tile horizontal clip runs').toBe(true);

    // Every emitted clip rect must stay inside viewport, cover only visible walkable tiles, and exclude far tile (12, 3) & off-screen (-1, 3)
    const coveredTiles = new Set<string>();
    for (const r of sortedRects) {
      expect(rectOverlapArea(r, vpRect), 'clip rect must intersect viewport').toBeGreaterThan(0);
      expect(r.h).toBeCloseTo(ts, 6);
      const gx0 = Math.round(r.x / ts);
      const gy = Math.round(r.y / ts);
      const cols = Math.round(r.w / ts);
      expect(cols).toBeGreaterThanOrEqual(1);
      for (let dx = 0; dx < cols; dx += 1) {
        const key = `${gx0 + dx},${gy}`;
        expect(allowedVisibleWalkable.has(key), `no wall/explored/hidden clip leak at (${key})`).toBe(true);
        expect(gx0 + dx, 'off-screen left column must not be clipped').toBeGreaterThanOrEqual(0);
        expect(gy, 'off-screen top row must not be clipped').toBeGreaterThanOrEqual(0);
        coveredTiles.add(key);
      }
    }
    expect(coveredTiles.has('3,3')).toBe(true);
    expect(coveredTiles.has('4,3'), 'wall tile (4,3) excluded').toBe(false);
    expect(coveredTiles.has('4,4'), 'explored tile (4,4) excluded').toBe(false);
    expect(coveredTiles.has('5,4'), 'hidden tile (5,4) excluded').toBe(false);
    expect(coveredTiles.has('12,3'), 'far out-of-envelope tile (12,3) excluded').toBe(false);

    // Reversed + duplicate cell input produces byte-for-byte identical merged clip rects
    const reversedWithDups = [...roomCells.slice().reverse(), ...roomCells.slice(0, 40)];
    const revRec = createRecordingCtx();
    drawBellGalleryResonanceOverlay(revRec.ctx, reversedWithDups, 0, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
    expect(revRec.getSaveDepth()).toBe(0);
    expect(getAllClipRects(revRec)).toEqual(sortedRects);

    // (ii) Empty off-screen frame early exit: focal tile inside reach (cy = -60) but ZERO on-screen visible walkable cells -> 0 saves, 0 clips, 0 strokes!
    {
      const offScreenOnlyCells = [
        makeCell(3, 0, { marker: 'boss' }), // originY=-84 -> ry=-84..-36, cy=-60 (inside reach=75.075, but tile itself is off-screen!)
        makeCell(3, 1, { walkable: false, fog: 'visible' }), // wall on screen
        makeCell(4, 1, { walkable: true, fog: 'explored' }), // explored on screen
      ];
      const emptyRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(emptyRec.ctx, offScreenOnlyCells, 0, -84, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(emptyRec.counts.save, 'empty clip frame must skip ctx.save').toBe(0);
      expect(emptyRec.counts.clip, 'empty clip frame must skip ctx.clip').toBe(0);
      expect(emptyRec.strokes, 'empty clip frame must emit 0 strokes').toHaveLength(0);
      expect(emptyRec.getSaveDepth()).toBe(0);
    }

    // (iii) Minimal Canvas2D stub omitting rect/clip still draws cleanly and restores caller alpha
    {
      const minRec = createRecordingCtx({
        initialAlpha: 0.75,
        omitClipMethods: true,
        nonSnapshottingSaveRestore: true,
      });
      drawBellGalleryResonanceOverlay(
        minRec.ctx,
        [makeCell(2, 2, { marker: 'boss' })],
        0,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(minRec.getSaveDepth()).toBe(0);
      expect(minRec.counts.clip).toBe(0);
      expect(minRec.strokes.length).toBeGreaterThanOrEqual(2);
      expect(minRec.getAlpha()).toBeCloseTo(0.75, 6);
    }

    // (iv) TOCTOU guard: stateful cell.x getter on non-focal bridge cell read strictly once during clip pass
    {
      let reads = 0;
      const bridgeCell: DungeonRenderCell = {
        get x(): number {
          reads += 1;
          return reads === 1 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const toctouCells: readonly DungeonRenderCell[] = [
        makeCell(1, 2, { marker: 'boss' }),
        bridgeCell,
        makeCell(3, 2, { marker: 'altar' }),
      ];
      const tRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(tRec.ctx, toctouCells, 0, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(reads, 'Step 4 clip filter must read cell.x strictly once').toBe(1);
      expect(tRec.getSaveDepth()).toBe(0);
      expect(getAllClipRects(tRec)).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);
    }

    // (v) Extreme finite coordinates: overflow ts=1.2e308 / ts=1e308 / -Number.MAX_VALUE exit with 0 saves,
    //     and finite-but-3x-overflow ts=8.5e307 refuses 3-tile Infinity width merge & emits finite clip rects!
    {
      for (const [ox, tsVal] of [
        [0, 1.2e308],
        [0, 1e308],
        [-Number.MAX_VALUE, 1e300],
      ] as const) {
        const oRec = createRecordingCtx();
        drawBellGalleryResonanceOverlay(
          oRec.ctx,
          [makeCell(-0.25, 0, { marker: 'boss' })],
          ox,
          0,
          tsVal,
          theme5,
          0.72,
        );
        expect(oRec.counts.save).toBe(0);
        expect(oRec.counts.clip).toBe(0);
        expect(oRec.strokes).toHaveLength(0);
      }

      // ts = 8.5e307 -> emitter (0,0) has finite cx +/- reach (~1.75e308), 2*ts=1.7e308 is finite, 3*ts=Infinity ->
      // emitMergedFlatClipRects4 merges (-1,0)+(0,0) and refuses 3-tile overflow merge with (1,0)!
      const tsBig = 8.5e307;
      const bigRec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        bigRec.ctx,
        [
          makeCell(-1, 0, { marker: 'none' }),
          makeCell(0, 0, { marker: 'boss' }),
          makeCell(1, 0, { marker: 'none' }),
        ],
        0,
        0,
        tsBig,
        theme5,
        0.72,
      );
      expect(bigRec.getSaveDepth()).toBe(0);
      expect(bigRec.counts.clip).toBe(1);
      const bigRects = getAllClipRects(bigRec);
      expect(bigRects).toEqual([
        { x: -tsBig, y: 0, w: tsBig * 2, h: tsBig },
        { x: tsBig, y: 0, w: tsBig, h: tsBig },
      ]);
      for (const r of bigRects) {
        expect(Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w) && Number.isFinite(r.h)).toBe(true);
        expect(Number.isFinite(r.x + r.w) && Number.isFinite(r.y + r.h)).toBe(true);
      }
    }
  });
});

describe('[WORLD-AUD-21] Hard source-code guards on src/render/tiles.ts & audit test', () => {
  it('3. enforces zero forbidden blur token, zero bare alpha access in 2F/5F overlays, and zero oversized cullMargin in 2F/5F overlays', () => {
    const tilesPath = resolve(process.cwd(), 'src/render/tiles.ts');
    const testPath = resolve(process.cwd(), 'tests/world-audit-21-2f-5f-cull-and-clip.test.ts');
    const tilesSrc = readFileSync(tilesPath, 'utf8');
    const testSrc = readFileSync(testPath, 'utf8');

    expect(tilesSrc.includes(FORBIDDEN_BLUR_TOKEN), 'tiles.ts must contain 0 forbidden blur tokens').toBe(false);
    expect(testSrc.includes(FORBIDDEN_BLUR_TOKEN), 'new test file must contain 0 forbidden blur tokens').toBe(false);
    expect(testSrc.includes(BARE_ALPHA_TOKEN), 'new test file must contain 0 bare alpha accesses').toBe(false);

    const extractFn = (name: string): string => {
      const start = tilesSrc.indexOf(`export function ${name}(`);
      expect(start, `locate ${name}`).toBeGreaterThan(-1);
      const nextExport = tilesSrc.indexOf('\nexport function ', start + 20);
      return nextExport > start ? tilesSrc.slice(start, nextExport) : tilesSrc.slice(start);
    };

    const mistFn = extractFn('drawSteleCloisterMistDriftOverlay');
    const bellFn = extractFn('drawBellGalleryResonanceOverlay');

    expect(mistFn.includes(BARE_ALPHA_TOKEN), '2F mist overlay must use readSafeGlobalAlpha/writeSafeGlobalAlpha').toBe(false);
    expect(bellFn.includes(BARE_ALPHA_TOKEN), '5F bell overlay must use readSafeGlobalAlpha/writeSafeGlobalAlpha').toBe(false);
    expect(mistFn.includes('cullMargin'), '2F mist overlay must remove oversized cullMargin').toBe(false);
    expect(bellFn.includes('cullMargin'), '5F bell overlay must remove oversized cullMargin').toBe(false);
  });
});
