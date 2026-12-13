import { afterEach, describe, expect, it } from 'vitest';

import {
  TILE_METRICS,
  VIEWPORT,
  hashVisualSeed,
  type FogState,
  type RoomMarker,
} from '../src/render/coords';
import { FLOOR_THEMES, hashGridSeed, type FloorNumber } from '../src/render/floorThemes';
import {
  SEAL_COURT_VERDIGRIS_PATINA,
  disposeTileCaches,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
} from '../src/render/tiles';

// =============================================================================
// Independent Plinth Hash Predicates (floorThemes.ts parity)
// =============================================================================

const F1_PLINTH_STR = 'floor:f1:plinth:';
const F1_PLINTH_SEED = hashVisualSeed(F1_PLINTH_STR);
const F3_PLINTH_STR = 'floor:f3:plinth:';
const F3_PLINTH_SEED = hashVisualSeed(F3_PLINTH_STR);

function refIs1fPlinthAnchor(gx: number, gy: number): boolean {
  if (!Number.isSafeInteger(gx) || !Number.isSafeInteger(gy) || !Number.isSafeInteger(gx + gy)) {
    return false;
  }
  if (((gx + gy) & 1) !== 0) {
    return false;
  }
  let h = (hashGridSeed(F1_PLINTH_SEED, F1_PLINTH_STR, gx, gy) + 0x6d2b79f5) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1 | h);
  h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
  h = (h ^ (h >>> 14)) >>> 0;
  return (h & 0xff) < 136;
}

function refIs3fPlinthAnchor(gx: number, gy: number): boolean {
  if (((gx + gy) & 1) !== 0) {
    return false;
  }
  let h = (hashGridSeed(F3_PLINTH_SEED, F3_PLINTH_STR, gx, gy) + 0x6d2b79f5) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 1 | h);
  h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
  h = (h ^ (h >>> 14)) >>> 0;
  return (h & 0xff) < 136;
}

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

interface RecordedStroke {
  readonly style: string;
  readonly alpha: number;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly bounds: RecordedBounds | null;
}

interface RecordedFill {
  readonly style: string;
  readonly alpha: number;
  readonly compositeOp: string;
  readonly points: readonly RecordedPoint[];
  readonly arcs: readonly RecordedArc[];
  readonly bounds: RecordedBounds | null;
}

interface RecordedLightPool {
  readonly kind: 'radial' | 'sprite';
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  readonly alpha: number;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly fills: RecordedFill[];
  readonly lightPools: RecordedLightPool[];
  readonly nonFiniteCalls: string[];
  readonly counts: {
    save: number;
    restore: number;
    fillRect: number;
    drawImage: number;
    fillStyleWrites: number;
    strokeStyleWrites: number;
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
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function computePointsBounds(points: readonly RecordedPoint[]): RecordedBounds | null {
  if (points.length === 0) return null;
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
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) {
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

function createRecordingCtx(): RecordingCtxHandle {
  const strokes: RecordedStroke[] = [];
  const fills: RecordedFill[] = [];
  const lightPools: RecordedLightPool[] = [];
  const nonFiniteCalls: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    fillRect: 0,
    drawImage: 0,
    fillStyleWrites: 0,
    strokeStyleWrites: 0,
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
  let pendingPoints: RecordedPoint[] = [];
  let pendingArcs: RecordedArc[] = [];

  interface Snap {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    alphaVal: number;
    globalCompositeOperation: GlobalCompositeOperation;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }
  const stack: Snap[] = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}(${vals.map((n) => String(n)).join(',')})`);
        return;
      }
    }
  };

  const toStyle = (v: unknown): string => (typeof v === 'string' ? v : 'gradient');

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
      counts.fillStyleWrites += 1;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
      counts.strokeStyleWrites += 1;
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
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [x, y, r, startAngle, endAngle]);
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * Math.max(Math.abs(sx), Math.abs(sy))),
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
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
      const style = toStyle(fillStyle);
      const pts = pendingPoints.slice();
      const arcs = pendingArcs.slice();
      fills.push({
        style,
        alpha: alphaVal,
        compositeOp: globalCompositeOperation,
        points: pts,
        arcs,
        bounds: computePointsBounds(pts),
      });
      if (globalCompositeOperation === 'lighter') {
        for (let i = 0; i < arcs.length; i += 1) {
          const a = arcs[i];
          if (a !== undefined) {
            lightPools.push({
              kind: 'radial',
              cx: a.x,
              cy: a.y,
              radius: a.r,
              alpha: alphaVal,
            });
          }
        }
      }
    },
    stroke(): void {
      const style = toStyle(strokeStyle);
      const pts = pendingPoints.slice();
      const arcs = pendingArcs.slice();
      strokes.push({
        style,
        alpha: alphaVal,
        points: pts,
        arcs,
        bounds: computePointsBounds(pts),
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
      if (globalCompositeOperation === 'lighter' && nums.length === 4) {
        const dx = nums[0] ?? 0;
        const dy = nums[1] ?? 0;
        const dw = nums[2] ?? 0;
        const dh = nums[3] ?? 0;
        lightPools.push({
          kind: 'sprite',
          cx: dx + dw * 0.5,
          cy: dy + dh * 0.5,
          radius: dw * 0.5,
          alpha: alphaVal,
        });
      }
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
    lightPools,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getAlpha: () => alphaVal,
    reset(): void {
      strokes.length = 0;
      fills.length = 0;
      lightPools.length = 0;
      nonFiniteCalls.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.fillRect = 0;
      counts.drawImage = 0;
      counts.fillStyleWrites = 0;
      counts.strokeStyleWrites = 0;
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
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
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

function is3fRuneStroke(s: RecordedStroke): boolean {
  return (
    s.style === SEAL_COURT_VERDIGRIS_PATINA &&
    s.points.length === 16 &&
    s.arcs.length === 0 &&
    s.bounds !== null &&
    Math.abs(s.bounds.width - s.bounds.height) <= 1e-4
  );
}

function runeTileKey(s: RecordedStroke, originX: number, originY: number, tileSize: number): string {
  if (s.bounds === null) return 'none';
  return `${Math.floor((s.bounds.cx - originX) / tileSize)},${Math.floor((s.bounds.cy - originY) / tileSize)}`;
}

function moteCoreTileKey(f: RecordedFill, originX: number, originY: number, tileSize: number): string {
  const a = f.arcs[0];
  if (a === undefined) return 'none';
  return `${Math.floor((a.x - originX) / tileSize)},${Math.floor((a.y - originY) / tileSize)}`;
}

function is1fMoteCoreFill(f: RecordedFill): boolean {
  const a = f.arcs[0];
  return (
    f.style === FLOOR_THEMES[1].palette.lanternCoreBright &&
    f.compositeOp === 'source-over' &&
    f.arcs.length === 1 &&
    a !== undefined &&
    a.r > 0 &&
    a.r <= 2.5 &&
    f.alpha > 0 &&
    f.alpha <= 0.4
  );
}

function tileAabbDist(gx: number, gy: number, lx: number, ly: number): number {
  const adx = Math.max(0, Math.abs(gx - lx) - 0.5);
  const ady = Math.max(0, Math.abs(gy - ly) - 0.5);
  return Math.hypot(adx, ady);
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('WORLD-AUD-25: 1F & 3F Ambient Overlay Lighting/Visibility Parity', () => {
  describe('[WORLD-AUD-25.1][P1] 3F Pass 2a-seal full-grid patrol lantern visibility parity during static-cache pan & irregular lookups', () => {
    it('1. recognizes off-buffer visible patrol lantern (26,6) on static-cache pan: upgrades on-screen flank (25,6) to FOCAL and excludes warm-lit tiles from dark-hall slots', () => {
      activeDom = installSpyDom();
      const vpW = VIEWPORT.width; // 1280
      const vpH = VIEWPORT.height; // 720
      const width = 30;
      const height = 13;
      // rawTileSize = floor(min(1280*0.72/30, 720*0.76/13)) = floor(min(30.72, 42.09)) -> clamped to tileSize = 48.
      const tileSize = 48;
      // Frame 1 camera=(10,6): originX = round(640 - 10.5*48) = 136, pad = 96, bufW = 1472, drawOriginX = 232.
      // x=25 -> tx = 232 + 25*48 = 1432 < 1472 (IN buffer); x=26 -> tx = 232 + 26*48 = 1480 >= 1472 (OFF buffer!).
      // Frame 2 camera=(12,6): originX = round(640 - 12.5*48) = 40, |40 - 136| = 96 <= pad -> STATIC CACHE HIT!
      // On Frame 2: x=25 spans [1240, 1288] (ON-SCREEN right edge!), x=26 spans [1288, 1336] (OFF-BUFFER visible!).
      const lanternX = 26;
      const lanternY = 6;
      const lanternRadius = 5; // Pass 3 effectiveR = 5 * 0.72 = 3.60 tiles -> lights x=22..25, y=3..9!

      const litEastPlinthKeys = new Set<string>();
      const farDarkPlinthKeys = new Set<string>();
      const cells: DungeonRenderCell[] = [];

      // 5 landmarks in upper band y=2 (with flank (25,6) that gives 6 pre-plinth slots -> reserves 2 slots for Pass 4a!)
      const landmarkCoords = new Set<string>(['10,2', '12,2', '14,2', '16,2', '18,2']);

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const key = `${x},${y}`;
          const isLanternCell = x === lanternX && y === lanternY;
          const isWestFlank = x === lanternX - 1 && y === lanternY; // (25, 6), odd parity (25+6=31) -> NOT a plinth!
          const isLandmark = landmarkCoords.has(key);
          // Warm-lit east plinth candidates on upper rows y=3..5, x=23..25 (scanned BEFORE far dark rows y=9..11!)
          const isEastLitRegion = x >= 23 && x <= 25 && y >= 3 && y <= 5;
          // Genuinely dark plinth candidates far west on lower rows y=9..11, x=4..12
          const isFarDarkRegion = x >= 4 && x <= 12 && y >= 9 && y <= 11;

          const walkable =
            isLanternCell || isWestFlank || isLandmark || isEastLitRegion || isFarDarkRegion;
          const marker: RoomMarker = isLandmark ? 'altar' : 'none';
          cells.push(makeCell(x, y, { walkable, fog: 'visible', marker }));

          if (isEastLitRegion && refIs3fPlinthAnchor(x, y)) {
            expect(tileAabbDist(x, y, lanternX, lanternY)).toBeLessThanOrEqual(lanternRadius * 0.72);
            litEastPlinthKeys.add(key);
          }
          if (isFarDarkRegion && refIs3fPlinthAnchor(x, y)) {
            expect(tileAabbDist(x, y, lanternX, lanternY)).toBeGreaterThan(lanternRadius * 0.72);
            farDarkPlinthKeys.add(key);
          }
        }
      }
      expect(litEastPlinthKeys.size, 'must have >= 2 warm-lit east plinths ahead of far dark hall').toBeGreaterThanOrEqual(2);
      expect(farDarkPlinthKeys.size, 'must have >= 2 genuinely dark far plinths').toBeGreaterThanOrEqual(2);

      const view: DungeonRenderView = {
        floor: 3,
        width,
        height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        patrolLanterns: [{ x: lanternX, y: lanternY, lightRadius: lanternRadius }],
      };

      // Frame 1: build static cache at cameraX=10, cameraY=6
      const rec1 = createRecordingCtx();
      drawDungeonViewport(rec1.ctx, view, vpW, vpH, 0.5, {
        skipPlayerToken: true,
        cameraX: 10,
        cameraY: 6,
      });
      const staticCanvas = activeDom.findStaticCanvas();
      expect(staticCanvas).toBeDefined();

      // Frame 2: pan east +2 tiles inside static-cache pad (0 static rebuilds!)
      staticCanvas?.handle.reset();
      const rec2 = createRecordingCtx();
      drawDungeonViewport(rec2.ctx, view, vpW, vpH, 1.15, {
        skipPlayerToken: true,
        cameraX: 12,
        cameraY: 6,
      });
      expect(rec2.getSaveDepth()).toBe(0);
      expect(rec2.nonFiniteCalls).toEqual([]);
      expect(staticCanvas?.handle.counts.fillRect, 'Frame 2 pan must hit static cache with 0 rebakes').toBe(0);

      // Confirm Pass 3 actually cast warm patrol light from off-buffer (26,6)
      const originX2 = Math.round(vpW * 0.5 - (12 + 0.5) * tileSize); // 40
      const originY2 = Math.round(vpH * 0.5 - (6 + 0.5) * tileSize); // 48
      const expectedLanternPxX = originX2 + (lanternX + 0.5) * tileSize;
      const expectedLanternPxY = originY2 + (lanternY + 0.5) * tileSize;
      const patrolPool = rec2.lightPools.find(
        (p) => Math.abs(p.cx - expectedLanternPxX) < 1 && Math.abs(p.cy - expectedLanternPxY) < 1,
      );
      expect(patrolPool, 'Pass 3 must render warm light pool for off-buffer visible patrol lantern (26,6)').toBeDefined();

      // Reference FOCAL alpha at (25, 6) for exact tier verification
      const refFocalRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        refFocalRec.ctx,
        [makeCell(25, 6, { marker: 'altar' })],
        originX2,
        originY2,
        tileSize,
        FLOOR_THEMES[3],
        1.15,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      const expectedFocalAlpha = refFocalRec.strokes.filter(is3fRuneStroke)[0]?.alpha ?? -1;
      expect(expectedFocalAlpha).toBeGreaterThan(0.05);

      const runes = rec2.strokes.filter(is3fRuneStroke);
      const emittedMap = new Map<string, RecordedStroke>();
      for (const r of runes) {
        emittedMap.set(runeTileKey(r, originX2, originY2, tileSize), r);
      }

      // 1) On-screen west cardinal flank (25, 6) MUST be upgraded to FOCAL rune!
      const flank256 = emittedMap.get('25,6');
      expect(flank256, 'off-buffer visible lantern (26,6) must upgrade on-screen flank (25,6) to FOCAL').toBeDefined();
      expect(flank256?.alpha ?? 0).toBeCloseTo(expectedFocalAlpha, 6);

      // 2) Warm-lit east plinths bathed by (26, 6) MUST NOT steal reserved dark-hall slots!
      for (const litKey of litEastPlinthKeys) {
        expect(
          emittedMap.has(litKey),
          `warm-lit east plinth (${litKey}) inside off-buffer lantern (26,6) pool must NOT steal Pass 4a dark-hall slots`,
        ).toBe(false);
      }

      // 3) >= 2 genuinely dark far plinths MUST claim the reserved Pass 4a slots!
      const emittedDark = Array.from(emittedMap.keys()).filter((k) => farDarkPlinthKeys.has(k));
      expect(
        emittedDark.length,
        'genuinely dark far plinths must receive >= 2 reserved Pass 4a slots',
      ).toBeGreaterThanOrEqual(2);
    });

    it('2. preserves off-buffer parity on non-grid (PackedCellLookup) dungeons, enforces strict FoW/out-of-grid exclusion, duplicate max-radius merge, and single-read TOCTOU hygiene', () => {
      const vpW = VIEWPORT.width;
      const vpH = VIEWPORT.height;
      const width = 30;
      const height = 13;
      const tileSize = 48;

      // 2a. Irregular (!validGrid) dungeon (contains an out-of-bounds cell (-1, 0) to force PackedCellLookup!)
      //     with NO spy DOM so pad = 0 (bufW = 1280): camera=(12, 6) -> originX=40, x=26 is off-screen!
      const lanternX = 26;
      const lanternY = 6;
      const irregularCells: DungeonRenderCell[] = [
        makeCell(-1, 0, { walkable: false, fog: 'hidden' }), // Forces !validGrid -> PackedCellLookup!
        makeCell(lanternX, lanternY, { walkable: true, fog: 'visible' }),
        makeCell(lanternX - 1, lanternY, { walkable: true, fog: 'visible' }), // on-screen west flank (25, 6)
        makeCell(10, 2, { marker: 'altar' }),
      ];
      const irregularView: DungeonRenderView = {
        floor: 3,
        width,
        height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: irregularCells,
        patrolLanterns: [{ x: lanternX, y: lanternY, lightRadius: 5 }],
      };
      const irrRec = createRecordingCtx();
      drawDungeonViewport(irrRec.ctx, irregularView, vpW, vpH, 1.15, {
        skipPlayerToken: true,
        cameraX: 12,
        cameraY: 6,
      });
      const originX = Math.round(vpW * 0.5 - (12 + 0.5) * tileSize);
      const originY = Math.round(vpH * 0.5 - (6 + 0.5) * tileSize);
      const irrKeys = new Set(
        irrRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, originX, originY, tileSize)),
      );
      expect(
        irrKeys.has('25,6'),
        'irregular PackedCellLookup dungeon must still upgrade on-screen flank (25,6) of off-screen visible lantern (26,6)',
      ).toBe(true);

      // 2b. Strict FoW & out-of-grid exclusion: off-buffer hidden, explored, non-walkable wall, and out-of-grid
      //     patrol lanterns MUST produce 0 flank upgrade & 0 light exclusion (zero FoW leakage)!
      for (const [label, lanternCell, lanternPos] of [
        ['off-buffer hidden', makeCell(26, 6, { walkable: true, fog: 'hidden' }), { x: 26, y: 6 }],
        ['off-buffer explored', makeCell(26, 6, { walkable: true, fog: 'explored' }), { x: 26, y: 6 }],
        ['off-buffer wall', makeCell(26, 6, { walkable: false, fog: 'visible' }), { x: 26, y: 6 }],
        ['out-of-grid', makeCell(26, 6, { walkable: true, fog: 'hidden' }), { x: 30, y: 6 }],
      ] as const) {
        const fowCells: DungeonRenderCell[] = [
          lanternCell,
          makeCell(25, 6, { walkable: true, fog: 'visible' }), // odd parity (31), emits ONLY if upgraded as patrol flank!
          makeCell(10, 2, { marker: 'altar' }),
        ];
        const fowView: DungeonRenderView = {
          floor: 3,
          width,
          height,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: fowCells,
          patrolLanterns: [{ x: lanternPos.x, y: lanternPos.y, lightRadius: 5 }],
        };
        disposeTileCaches();
        const fowRec = createRecordingCtx();
        drawDungeonViewport(fowRec.ctx, fowView, vpW, vpH, 1.15, {
          skipPlayerToken: true,
          cameraX: 12,
          cameraY: 6,
        });
        const fowKeys = new Set(
          fowRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, originX, originY, tileSize)),
        );
        expect(
          fowKeys.has('25,6'),
          `${label} patrol lantern must NEVER leak FoW by upgrading on-screen tile (25,6)`,
        ).toBe(false);
      }

      // 2c. Single-read TOCTOU hygiene + duplicate max-radius merge on off-buffer visible lantern
      let radiusReads = 0;
      let fogReads = 0;
      const toctouGrid = new Array<DungeonRenderCell | undefined>(width * height);
      const offBufCell: DungeonRenderCell = {
        x: 26,
        y: 6,
        walkable: true,
        marker: 'none',
        hasLantern: false,
        get fog(): FogState {
          fogReads += 1;
          return fogReads === 1 ? 'visible' : 'hidden';
        },
      };
      toctouGrid[6 * width + 26] = offBufCell;
      const toctouLantern1: PatrolLanternRenderItem = {
        x: 26,
        y: 6,
        get lightRadius(): number {
          radiusReads += 1;
          return radiusReads === 1 ? 1 : 6;
        },
      };
      const toctouLantern2: PatrolLanternRenderItem = {
        x: 26,
        y: 6,
        lightRadius: 5,
      };
      const visibleSubset: DungeonRenderCell[] = [
        makeCell(25, 6),
        makeCell(10, 2, { marker: 'altar' }),
      ];
      const toctouRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        toctouRec.ctx,
        visibleSubset,
        originX,
        originY,
        tileSize,
        FLOOR_THEMES[3],
        1.15,
        undefined,
        undefined,
        vpW,
        vpH,
        [toctouLantern1, toctouLantern2],
        toctouGrid,
        width,
        height,
      );
      expect(radiusReads, 'lantern.lightRadius must be read exactly once per entry').toBe(1);
      expect(fogReads, 'duplicate-coord lantern must not re-read cell.fog').toBe(1);
      const toctouKeys = new Set(
        toctouRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, originX, originY, tileSize)),
      );
      expect(toctouKeys.has('25,6')).toBe(true);
    });
  });

  describe('[WORLD-AUD-25.2][P2] 3F patrol-lantern tile-AABB overlap & 1F getLanternAnchor light offset parity', () => {
    it('3. 3F isOutsidePatrolLanternLight uses tile-AABB overlap (excludes corner/edge-lit plinths with centerDist > r >= aabbDist)', () => {
      const theme3 = FLOOR_THEMES[3];
      const tileSize = 48;
      const lx = 5;
      const ly = 5;

      // Case A: lightRadius=3 -> effectiveR = 2.16.
      // Diagonal offset (±2, ±2) has centerDist = sqrt(8) = 2.828 > 2.16,
      // BUT tile-AABB corner distance = hypot(1.5, 1.5) = 2.1213 <= 2.16 (touched by Pass 3 disk!).
      // Meanwhile (±3, ±1)/(±1, ±3) has aabbDist = hypot(2.5, 0.5) = 2.5495 > 2.16 (genuinely outside 0.72x disk!).
      let cornerLitR3: { readonly gx: number; readonly gy: number } | null = null;
      let outerRingR3: { readonly gx: number; readonly gy: number } | null = null;
      const farDark: { readonly gx: number; readonly gy: number }[] = [];

      for (let gy = 1; gy <= 11; gy += 1) {
        for (let gx = 1; gx <= 18; gx += 1) {
          if (Math.abs(gx - lx) + Math.abs(gy - ly) <= 1) continue;
          if (!refIs3fPlinthAnchor(gx, gy)) continue;
          const centerD = Math.hypot(gx - lx, gy - ly);
          const aabbD = tileAabbDist(gx, gy, lx, ly);
          if (centerD > 2.16 && aabbD <= 2.16 && cornerLitR3 === null) {
            cornerLitR3 = { gx, gy };
          } else if (aabbD > 2.16 && aabbD <= 2.88 && outerRingR3 === null) {
            outerRingR3 = { gx, gy };
          } else if (aabbD > 6 && farDark.length < 2) {
            farDark.push({ gx, gy });
          }
        }
      }
      expect(cornerLitR3, 'must find a 3F plinth with centerDist > 2.16 >= aabbDist').not.toBeNull();
      expect(outerRingR3, 'must find a 3F plinth with 2.16 < aabbDist <= 2.88').not.toBeNull();
      expect(farDark).toHaveLength(2);

      if (cornerLitR3 !== null && outerRingR3 !== null && farDark[0] !== undefined && farDark[1] !== undefined) {
        const baseCells: DungeonRenderCell[] = [
          // Lantern (5,5) + 4 flanks (4 slots) + 2 landmarks (hits pre-plinth cap = 6 slots)
          makeCell(lx, ly),
          makeCell(lx - 1, ly),
          makeCell(lx + 1, ly),
          makeCell(lx, ly - 1),
          makeCell(lx, ly + 1),
          makeCell(1, 10, { marker: 'altar' }),
          makeCell(2, 10, { marker: 'vault' }),
          // Candidate order for Pass 4a (2 reserved slots):
          // 1) cornerLitR3 (centerDist=2.828 > 2.16, aabbDist=2.121 <= 2.16 -> MUST be excluded for r=3!)
          // 2) outerRingR3 (centerDist=3.162 > 2.88, aabbDist=2.550 -> ADMITTED for r=3, EXCLUDED for r=4!)
          // 3..4) farDark[0], farDark[1]
          makeCell(cornerLitR3.gx, cornerLitR3.gy),
          makeCell(outerRingR3.gx, outerRingR3.gy),
          makeCell(farDark[0].gx, farDark[0].gy),
          makeCell(farDark[1].gx, farDark[1].gy),
        ];

        // With lightRadius = 3 (effectiveR = 2.16):
        const recR3 = createRecordingCtx();
        drawSealCourtAmbientOverlay(
          recR3.ctx,
          baseCells,
          0,
          0,
          tileSize,
          theme3,
          1.15,
          undefined,
          undefined,
          1280,
          720,
          [{ x: lx, y: ly, lightRadius: 3 }],
        );
        const keysR3 = new Set(recR3.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, 0, 0, tileSize)));
        expect(keysR3.size).toBe(8);
        expect(
          keysR3.has(`${cornerLitR3.gx},${cornerLitR3.gy}`),
          `r=3: corner-lit plinth (${cornerLitR3.gx},${cornerLitR3.gy}) with aabbDist=2.121 <= 2.16 must be EXCLUDED`,
        ).toBe(false);
        expect(
          keysR3.has(`${outerRingR3.gx},${outerRingR3.gy}`),
          `r=3: plinth (${outerRingR3.gx},${outerRingR3.gy}) with aabbDist=2.550 > 2.16 must be ADMITTED`,
        ).toBe(true);
        expect(keysR3.has(`${farDark[0].gx},${farDark[0].gy}`)).toBe(true);

        // With lightRadius = 4 (effectiveR = 2.88): outerRingR3 has centerDist=3.162 > 2.88,
        // BUT aabbDist = 2.550 <= 2.88 -> MUST ALSO be excluded so BOTH farDark[0] & farDark[1] emit!
        const recR4 = createRecordingCtx();
        drawSealCourtAmbientOverlay(
          recR4.ctx,
          baseCells,
          0,
          0,
          tileSize,
          theme3,
          1.15,
          undefined,
          undefined,
          1280,
          720,
          [{ x: lx, y: ly, lightRadius: 4 }],
        );
        const keysR4 = new Set(recR4.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, 0, 0, tileSize)));
        expect(keysR4.size).toBe(8);
        expect(
          keysR4.has(`${outerRingR3.gx},${outerRingR3.gy}`),
          `r=4: edge-lit plinth (${outerRingR3.gx},${outerRingR3.gy}) with centerDist=3.162 > 2.88 >= aabbDist=2.550 must be EXCLUDED`,
        ).toBe(false);
        expect(keysR4.has(`${farDark[0].gx},${farDark[0].gy}`)).toBe(true);
        expect(keysR4.has(`${farDark[1].gx},${farDark[1].gy}`)).toBe(true);
      }
    });

    it('4. 1F SCRATCH_COURTYARD_LIGHT_SOURCES matches Pass 3 getLanternAnchor offsets for unmarked (+0.34,-0.33) & marked (+0.405,-0.405) ground lanterns in BOTH visibleWalkableCells and activeLanternCells', () => {
      const theme1 = FLOOR_THEMES[1];
      const tileSize = 48;
      const r = TILE_METRICS.lanternRadiusTiles; // 3.4

      // 4a. Find a ground-lantern coord (lx, ly) and a verified 1F plinth anchor (px, py) to its east/north
      //     where raw tile-center AABB dist > 3.4 (old buggy code thought DARK!)
      //     yet unmarked getLanternAnchor (+0.34, -0.33) AABB dist <= 3.4 (ACTUALLY LIT IN PASS 3!).
      let groundAnchorPair: {
        readonly lx: number;
        readonly ly: number;
        readonly px: number;
        readonly py: number;
      } | null = null;
      for (let ly = 4; ly <= 10 && groundAnchorPair === null; ly += 1) {
        for (let lx = 2; lx <= 8 && groundAnchorPair === null; lx += 1) {
          // Candidate east tile (+4, 0) or (+4, -1) or (0, -4):
          for (const [dx, dy] of [
            [4, 0],
            [0, -4],
            [4, -1],
            [1, -4],
          ] as const) {
            const px = lx + dx;
            const py = ly + dy;
            if (!refIs1fPlinthAnchor(px, py)) continue;
            const rawDist = tileAabbDist(px, py, lx, ly);
            const offsetDist = tileAabbDist(px, py, lx + 0.34, ly - 0.33);
            if (rawDist > r && offsetDist <= r) {
              groundAnchorPair = { lx, ly, px, py };
              break;
            }
          }
        }
      }
      expect(groundAnchorPair, 'must find unmarked ground-lantern + NE-offset lit 1F plinth pair').not.toBeNull();

      // Collect 2 genuinely far dark 1F plinths far away (x = 18..24, y = 10..12)
      const farDark1f: { readonly gx: number; readonly gy: number }[] = [];
      for (let gy = 10; gy <= 12 && farDark1f.length < 2; gy += 1) {
        for (let gx = 18; gx <= 24 && farDark1f.length < 2; gx += 1) {
          if (refIs1fPlinthAnchor(gx, gy)) {
            farDark1f.push({ gx, gy });
          }
        }
      }
      expect(farDark1f).toHaveLength(2);

      if (groundAnchorPair !== null && farDark1f[0] !== undefined && farDark1f[1] !== undefined) {
        const { lx, ly, px, py } = groundAnchorPair;
        // Test BOTH Loop 1 (ground lantern inside visibleWalkableCells) AND Loop 1b (off-buffer ground lantern in activeLanternCells only)!
        for (const mode of ['in-visible-walkable', 'off-buffer-activeLanternCells'] as const) {
          const cells: DungeonRenderCell[] = [
            // 5 landmarks (+ 1 ground lantern in-visible-walkable = 6 pre-ambient slots, or 6 landmarks when off-buffer!)
            makeCell(1, 1, { marker: 'entrance' }),
            makeCell(3, 1, { marker: 'sanctuary' }),
            makeCell(5, 1, { marker: 'relic' }),
            makeCell(7, 1, { marker: 'vault' }),
            makeCell(9, 1, { marker: 'sanctuary' }),
            ...(mode === 'in-visible-walkable'
              ? [makeCell(lx, ly, { hasLantern: true, marker: 'none' })]
              : [makeCell(11, 1, { marker: 'relic' })]),
            // Offset-lit plinth placed AHEAD of farDark1f!
            makeCell(px, py),
            makeCell(farDark1f[0].gx, farDark1f[0].gy),
            makeCell(farDark1f[1].gx, farDark1f[1].gy),
          ];
          const activeLanterns =
            mode === 'off-buffer-activeLanternCells'
              ? [makeCell(lx, ly, { walkable: true, fog: 'visible', hasLantern: true, marker: 'none' })]
              : undefined;

          const rec = createRecordingCtx();
          drawCourtyardLanternMotesOverlay(
            rec.ctx,
            cells,
            0,
            0,
            tileSize,
            theme1,
            0.72,
            undefined,
            undefined,
            1280,
            720,
            activeLanterns,
          );
          expect(rec.getSaveDepth(), mode).toBe(0);
          const coreKeys = new Set(
            rec.fills.filter(is1fMoteCoreFill).map((f) => moteCoreTileKey(f, 0, 0, tileSize)),
          );
          expect(coreKeys.size, mode).toBe(8);
          expect(
            coreKeys.has(`${px},${py}`),
            `${mode}: plinth (${px},${py}) lit by Pass 3 offset ground lantern (${lx}+0.34,${ly}-0.33) must NOT steal dark-hall slot`,
          ).toBe(false);
          expect(coreKeys.has(`${farDark1f[0].gx},${farDark1f[0].gy}`), mode).toBe(true);
          expect(coreKeys.has(`${farDark1f[1].gx},${farDark1f[1].gy}`), mode).toBe(true);
        }
      }

      // 4b. Distinguish marked (+0.405, -0.405) vs unmarked (+0.34, -0.33) ground lantern anchor:
      //     For odd-parity lantern (lx, ly) and SW plinth at (-3, +2):
      //     - Unmarked (+0.34, -0.33): aabbDist = hypot(2.84, 1.83) = 3.379 <= 3.4 -> EXCLUDED!
      //     - Marked (+0.405, -0.405): aabbDist = hypot(2.905, 1.905) = 3.474 > 3.4 -> ADMITTED!
      let markedDiffPair: {
        readonly lx: number;
        readonly ly: number;
        readonly px: number;
        readonly py: number;
      } | null = null;
      for (let ly = 2; ly <= 8 && markedDiffPair === null; ly += 1) {
        for (let lx = 4; lx <= 12 && markedDiffPair === null; lx += 1) {
          const px = lx - 3;
          const py = ly + 2;
          if (!refIs1fPlinthAnchor(px, py)) continue;
          const unmarkedDist = tileAabbDist(px, py, lx + 0.34, ly - 0.33);
          const markedDist = tileAabbDist(px, py, lx + 0.405, ly - 0.405);
          if (unmarkedDist <= r && markedDist > r) {
            markedDiffPair = { lx, ly, px, py };
          }
        }
      }
      expect(markedDiffPair, 'must find SW plinth distinguishing marked vs unmarked ground lantern anchor').not.toBeNull();

      if (markedDiffPair !== null && farDark1f[0] !== undefined && farDark1f[1] !== undefined) {
        const { lx, ly, px, py } = markedDiffPair;
        const dark0 = farDark1f[0];
        const dark1 = farDark1f[1];
        const runWithMarker = (marker: RoomMarker): Set<string> => {
          const cells: DungeonRenderCell[] = [
            makeCell(1, 1, { marker: 'entrance' }),
            makeCell(3, 1, { marker: 'sanctuary' }),
            makeCell(5, 1, { marker: 'relic' }),
            makeCell(7, 1, { marker: 'vault' }),
            makeCell(9, 1, { marker: 'sanctuary' }),
            makeCell(lx, ly, { hasLantern: true, marker }),
            makeCell(px, py),
            makeCell(dark0.gx, dark0.gy),
            makeCell(dark1.gx, dark1.gy),
          ];
          const rec = createRecordingCtx();
          drawCourtyardLanternMotesOverlay(
            rec.ctx,
            cells,
            0,
            0,
            tileSize,
            theme1,
            0.72,
            undefined,
            undefined,
            1280,
            720,
          );
          return new Set(
            rec.fills.filter(is1fMoteCoreFill).map((f) => moteCoreTileKey(f, 0, 0, tileSize)),
          );
        };
        const unmarkedKeys = runWithMarker('none');
        const markedKeys = runWithMarker('relic');
        expect(
          unmarkedKeys.has(`${px},${py}`),
          `unmarked lantern (${lx},${ly}) reaches SW plinth (${px},${py}) at d=3.379 <= 3.4 -> excluded`,
        ).toBe(false);
        expect(
          markedKeys.has(`${px},${py}`),
          `marked lantern (${lx},${ly}) shifts NE to (+0.405,-0.405), leaving SW plinth (${px},${py}) dark at d=3.474 > 3.4 -> admitted`,
        ).toBe(true);
      }
    });
  });

  describe('[WORLD-AUD-25.3][P2] Hidden player (!showPlayerLight), interpolated playerRenderX/Y parity, and 3F dark-hall reservation when !hasActivePatrolRing', () => {
    it('5. when player tile is hidden (showPlayerLight === false), 1F and 3F overlays create ZERO phantom player light exclusion and match playerless dark baseline', () => {
      const vpW = VIEWPORT.width;
      const vpH = VIEWPORT.height;
      const width = 20;
      const height = 11;
      const tileSize = 48;
      const originX = Math.round(vpW * 0.5 - (9 + 0.5) * tileSize);
      const originY = Math.round(vpH * 0.5 - (5 + 0.5) * tileSize);

      // Player at hidden (5, 5). Visible dark plinths right around (5, 5) on upper rows y=2..4, x=3..7
      // (strictly inside 3.536 tiles of (5, 5)!) placed AHEAD of far dark plinths on y=9, x=12..18.
      // Plus a distant warm light source at (17, 2) so hasWarmLightSource is true even without player!
      for (const floor of [1, 3] as const) {
        const isPlinth = floor === 1 ? refIs1fPlinthAnchor : refIs3fPlinthAnchor;
        const nearHiddenPlayerPlinths = new Set<string>();
        const farDarkPlinths = new Set<string>();
        const landmarkCoords = new Set<string>(['1,1', '2,1', '3,1', '4,1', '5,1', '6,1']);
        const cells: DungeonRenderCell[] = [];

        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const key = `${x},${y}`;
            if (x === 5 && y === 5) {
              cells.push(makeCell(x, y, { walkable: true, fog: 'hidden' }));
              continue;
            }
            if (floor === 1 && x === 17 && y === 1) {
              // Distant wall sconce far east (does NOT light x=3..7!)
              cells.push(makeCell(x, y, { walkable: false, fog: 'visible', hasLantern: true }));
              continue;
            }
            if (floor === 3 && x === 17 && y === 2) {
              // Distant visible patrol lantern far east (no walkable cardinal flanks -> pure warm light)
              cells.push(makeCell(x, y, { walkable: true, fog: 'visible' }));
              continue;
            }
            const isLandmark = landmarkCoords.has(key);
            const isNearHiddenRegion = x >= 3 && x <= 7 && y >= 2 && y <= 4;
            const isFarRegion = x >= 11 && x <= 16 && y === 9;
            const walkable = isLandmark || isNearHiddenRegion || isFarRegion;
            const marker: RoomMarker = isLandmark ? 'vault' : 'none';
            cells.push(makeCell(x, y, { walkable, fog: 'visible', marker }));
            if (isNearHiddenRegion && isPlinth(x, y)) {
              expect(tileAabbDist(x, y, 5, 5)).toBeLessThanOrEqual(TILE_METRICS.lanternRadiusTiles * 1.04);
              nearHiddenPlayerPlinths.add(key);
            }
            if (isFarRegion && isPlinth(x, y)) {
              farDarkPlinths.add(key);
            }
          }
        }
        expect(nearHiddenPlayerPlinths.size, `floor=${floor}: >= 2 visible dark plinths near hidden player`).toBeGreaterThanOrEqual(2);
        expect(farDarkPlinths.size, `floor=${floor}: >= 2 far backup plinths`).toBeGreaterThanOrEqual(2);

        const sharedProps = {
          floor: floor as FloorNumber,
          width,
          height,
          cells,
          ...(floor === 3 ? { patrolLanterns: [{ x: 17, y: 2, lightRadius: 3 }] } : {}),
        };
        const hiddenPlayerView: DungeonRenderView = { ...sharedProps, playerX: 5, playerY: 5 };
        const noPlayerView: DungeonRenderView = { ...sharedProps, playerX: Number.NaN, playerY: Number.NaN };

        disposeTileCaches();
        const hiddenRec = createRecordingCtx();
        drawDungeonViewport(hiddenRec.ctx, hiddenPlayerView, vpW, vpH, 1.15, {
          skipPlayerToken: true,
          cameraX: 9,
          cameraY: 5,
        });
        disposeTileCaches();
        const noPlayerRec = createRecordingCtx();
        drawDungeonViewport(noPlayerRec.ctx, noPlayerView, vpW, vpH, 1.15, {
          skipPlayerToken: true,
          cameraX: 9,
          cameraY: 5,
        });

        // Confirm Pass 3 drew ZERO player light pool at (5, 5)
        const hiddenPlayerPxX = originX + 5.5 * tileSize;
        const hiddenPlayerPxY = originY + 5.5 * tileSize;
        const phantomPool = hiddenRec.lightPools.find(
          (p) => Math.abs(p.cx - hiddenPlayerPxX) < 1 && Math.abs(p.cy - hiddenPlayerPxY) < 1,
        );
        expect(phantomPool, `floor=${floor}: Pass 3 must draw 0 player light when player cell is hidden`).toBeUndefined();

        const emittedHidden =
          floor === 1
            ? new Set(hiddenRec.fills.filter(is1fMoteCoreFill).map((f) => moteCoreTileKey(f, originX, originY, tileSize)))
            : new Set(hiddenRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, originX, originY, tileSize)));
        const emittedNoPlayer =
          floor === 1
            ? new Set(noPlayerRec.fills.filter(is1fMoteCoreFill).map((f) => moteCoreTileKey(f, originX, originY, tileSize)))
            : new Set(noPlayerRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, originX, originY, tileSize)));

        // Non-vacuous check: noPlayer baseline actually emits the near-hidden-player dark plinths!
        const nearInBaseline = Array.from(emittedNoPlayer).filter((k) => nearHiddenPlayerPlinths.has(k));
        expect(nearInBaseline.length, `floor=${floor}: baseline must emit >= 2 dark plinths near (5,5)`).toBeGreaterThanOrEqual(2);
        expect(
          emittedHidden,
          `floor=${floor}: hidden player (!showPlayerLight) must produce identical overlay tiles to playerless baseline (no phantom light zone)`,
        ).toEqual(emittedNoPlayer);
      }
    });

    it('6. 1F and 3F overlays align player warm-light exclusion with continuous options.playerRenderX/Y (and guard extreme finite overflow)', () => {
      const vpW = VIEWPORT.width;
      const vpH = VIEWPORT.height;
      const width = 20;
      const height = 11;
      const tileSize = 48;
      const originX = Math.round(vpW * 0.5 - (9 + 0.5) * tileSize);
      const originY = Math.round(vpH * 0.5 - (5 + 0.5) * tileSize);
      const playerR = TILE_METRICS.lanternRadiusTiles * 1.04; // 3.536

      // Player logically at (5, 5), gliding east to playerRenderX = 5.45, playerRenderY = 5.0 (still rounds to (5,5)!).
      // Find a verified plinth anchor (px, py) on BOTH 1F & 3F where:
      // - Rounded (5, 5) AABB dist > 3.536 (e.g. (9, 7): hypot(3.5, 1.5) = 3.808 > 3.536 -> old code thought DARK!)
      // - Continuous (5.45, 5.0) AABB dist <= 3.536 (e.g. (9, 7): hypot(3.05, 1.5) = 3.399 <= 3.536 -> LIT BY PASS 3!)
      for (const floor of [1, 3] as const) {
        const isPlinth = floor === 1 ? refIs1fPlinthAnchor : refIs3fPlinthAnchor;
        let glideLitPlinth: { readonly gx: number; readonly gy: number } | null = null;
        const farDark: { readonly gx: number; readonly gy: number }[] = [];

        for (let gy = 1; gy <= 9; gy += 1) {
          for (let gx = 1; gx <= 18; gx += 1) {
            if (gx === 5 && gy === 5) continue;
            if (!isPlinth(gx, gy)) continue;
            const roundedD = tileAabbDist(gx, gy, 5, 5);
            const glideD = tileAabbDist(gx, gy, 5.45, 5.0);
            if (roundedD > playerR && glideD <= playerR && glideLitPlinth === null) {
              glideLitPlinth = { gx, gy };
            } else if (roundedD > 7 && glideD > 7 && gy >= 8 && farDark.length < 2) {
              farDark.push({ gx, gy });
            }
          }
        }
        expect(glideLitPlinth, `floor=${floor}: must find plinth lit by playerRenderX=5.45 but missed by rounded x=5`).not.toBeNull();
        expect(farDark, `floor=${floor}: >= 2 far dark plinths`).toHaveLength(2);

        if (glideLitPlinth !== null && farDark[0] !== undefined && farDark[1] !== undefined) {
          const cells: DungeonRenderCell[] = [
            // 6 landmarks (hits pre-plinth cap = 6 slots, reserving 2 slots for far dark plinths)
            makeCell(1, 1, { marker: 'vault' }),
            makeCell(2, 1, { marker: 'vault' }),
            makeCell(3, 1, { marker: 'vault' }),
            makeCell(4, 1, { marker: 'vault' }),
            makeCell(5, 1, { marker: 'vault' }),
            makeCell(6, 1, { marker: 'vault' }),
            makeCell(5, 5), // player logical cell (visible)
            // Glide-lit plinth placed AHEAD of farDark!
            makeCell(glideLitPlinth.gx, glideLitPlinth.gy),
            makeCell(farDark[0].gx, farDark[0].gy),
            makeCell(farDark[1].gx, farDark[1].gy),
          ];
          const view: DungeonRenderView = {
            floor: floor as FloorNumber,
            width,
            height,
            playerX: 5,
            playerY: 5,
            cells,
          };

          disposeTileCaches();
          const rec = createRecordingCtx();
          drawDungeonViewport(rec.ctx, view, vpW, vpH, 1.15, {
            skipPlayerToken: true,
            cameraX: 9,
            cameraY: 5,
            playerRenderX: 5.45,
            playerRenderY: 5.0,
          });
          expect(rec.getSaveDepth(), `floor=${floor}`).toBe(0);
          expect(rec.nonFiniteCalls, `floor=${floor}`).toEqual([]);

          const emittedKeys =
            floor === 1
              ? new Set(rec.fills.filter(is1fMoteCoreFill).map((f) => moteCoreTileKey(f, originX, originY, tileSize)))
              : new Set(rec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, originX, originY, tileSize)));
          expect(emittedKeys.size, `floor=${floor}`).toBe(8);
          expect(
            emittedKeys.has(`${glideLitPlinth.gx},${glideLitPlinth.gy}`),
            `floor=${floor}: plinth (${glideLitPlinth.gx},${glideLitPlinth.gy}) inside Pass 3 playerRenderX=5.45 light pool must be EXCLUDED`,
          ).toBe(false);
          expect(emittedKeys.has(`${farDark[0].gx},${farDark[0].gy}`), `floor=${floor}`).toBe(true);
          expect(emittedKeys.has(`${farDark[1].gx},${farDark[1].gy}`), `floor=${floor}`).toBe(true);

          // Extreme finite playerRenderX = Number.MAX_VALUE -> Pass 3 skips player light -> 0 non-finite ops & no phantom light
          disposeTileCaches();
          const extremeRec = createRecordingCtx();
          expect(() =>
            drawDungeonViewport(extremeRec.ctx, view, vpW, vpH, 1.15, {
              skipPlayerToken: true,
              cameraX: 9,
              cameraY: 5,
              playerRenderX: Number.MAX_VALUE,
              playerRenderY: 5.0,
            }),
          ).not.toThrow();
          expect(extremeRec.getSaveDepth()).toBe(0);
          expect(extremeRec.nonFiniteCalls).toEqual([]);
          expect(extremeRec.lightPools).toHaveLength(0);
        }
      }
    });

    it('7. 3F reserves >= 2 far dark-hall plinth slots even when hasActivePatrolRing === false (player light only OR boxed patrol lantern), while preserving compact-room 8-landmark backfill & lightless parity', () => {
      const theme3 = FLOOR_THEMES[3];
      const tileSize = 48;

      // 8 non-glowing landmarks inside player (3, 3)'s warm light pool
      const eightLandmarks: DungeonRenderCell[] = [
        makeCell(1, 1, { marker: 'altar' }),
        makeCell(2, 1, { marker: 'elite' }),
        makeCell(3, 1, { marker: 'vault' }),
        makeCell(4, 1, { marker: 'sanctuary' }),
        makeCell(5, 1, { marker: 'relic' }),
        makeCell(1, 2, { marker: 'entrance' }),
        makeCell(2, 2, { marker: 'altar' }),
        makeCell(4, 2, { marker: 'vault' }),
      ];

      // 2 genuinely far dark plinths strictly outside both player (3,3) and boxed patrol lantern (3,3)
      const farDark: { readonly gx: number; readonly gy: number }[] = [];
      for (let gy = 8; gy <= 11 && farDark.length < 2; gy += 1) {
        for (let gx = 12; gx <= 20 && farDark.length < 2; gx += 1) {
          if (refIs3fPlinthAnchor(gx, gy)) {
            farDark.push({ gx, gy });
          }
        }
      }
      expect(farDark).toHaveLength(2);
      const farDarkKeys = new Set(farDark.map((p) => `${p.gx},${p.gy}`));
      const farDarkCells = farDark.map((p) => makeCell(p.gx, p.gy));

      // 7a. Player light ONLY (0 patrol lanterns, hasActivePatrolRing === false) + 8 landmarks + 2 far dark plinths:
      //     MUST reserve 2 dark-hall slots -> 6 landmarks + 2 far dark plinths!
      const playerOnlyRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        playerOnlyRec.ctx,
        [...eightLandmarks, makeCell(3, 3), ...farDarkCells],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        3,
        3,
        1280,
        720,
      );
      expect(playerOnlyRec.getSaveDepth()).toBe(0);
      expect(playerOnlyRec.counts.strokeStyleWrites).toBeLessThanOrEqual(1);
      expect(playerOnlyRec.counts.fillStyleWrites).toBeLessThanOrEqual(1);
      const playerOnlyKeys = new Set(
        playerOnlyRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, 0, 0, tileSize)),
      );
      expect(playerOnlyKeys.size).toBe(8);
      expect(
        Array.from(playerOnlyKeys).filter((k) => farDarkKeys.has(k)).length,
        '3F with warm player light & 0 patrol lanterns must still reserve >= 2 dark-hall plinth slots behind 8 landmarks',
      ).toBe(2);

      // 7b. Boxed visible patrol lantern at (3, 3) with 0 walkable cardinal flanks (hasActivePatrolRing === false,
      //     SCRATCH_SEAL_COURT_VISIBLE_LANTERNS.length === 1), NO player, 8 landmarks + 2 far dark plinths:
      const boxedLanternRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        boxedLanternRec.ctx,
        [...eightLandmarks, makeCell(3, 3), ...farDarkCells],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
        [{ x: 3, y: 3, lightRadius: 4 }],
      );
      expect(boxedLanternRec.getSaveDepth()).toBe(0);
      const boxedKeys = new Set(
        boxedLanternRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, 0, 0, tileSize)),
      );
      expect(boxedKeys.size).toBe(8);
      expect(
        Array.from(boxedKeys).filter((k) => farDarkKeys.has(k)).length,
        '3F with boxed visible patrol lantern (0 walkable flanks) must still reserve >= 2 dark-hall plinth slots',
      ).toBe(2);

      // 7c. Compact-room backfill parity when !hasActivePatrolRing:
      //     Player light + 8 landmarks + 0 far dark plinths -> Pass 4b MUST backfill ALL 8/8 landmarks!
      const compactRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        compactRec.ctx,
        [...eightLandmarks, makeCell(3, 3)],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        3,
        3,
        1280,
        720,
      );
      expect(compactRec.getSaveDepth()).toBe(0);
      const compactKeys = new Set(
        compactRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, 0, 0, tileSize)),
      );
      expect(compactKeys, 'compact 3F room with 0 far dark plinths must backfill all 8/8 landmarks via Pass 4b').toEqual(
        new Set(eightLandmarks.map((c) => `${c.x},${c.y}`)),
      );

      // 7d. Lightless 3F room (no player, no patrol lanterns) with 8 landmarks + far plain plinths:
      //     hasWarmLightSource === false -> all 8/8 landmarks win cleanly!
      const lightlessRec = createRecordingCtx();
      drawSealCourtAmbientOverlay(
        lightlessRec.ctx,
        [...eightLandmarks, ...farDarkCells],
        0,
        0,
        tileSize,
        theme3,
        1.15,
        undefined,
        undefined,
        1280,
        720,
      );
      const lightlessKeys = new Set(
        lightlessRec.strokes.filter(is3fRuneStroke).map((s) => runeTileKey(s, 0, 0, tileSize)),
      );
      expect(lightlessKeys, 'lightless 3F room with 0 warm light sources emits all 8/8 landmarks').toEqual(
        new Set(eightLandmarks.map((c) => `${c.x},${c.y}`)),
      );

      releaseTileFloorCache();
    });
  });
});
