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

let activeSpyDomRestore: (() => void) | null = null;

function installSpyDom(): void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const mockDocument = {
    createElement: (
      tag: string,
    ): { width: number; height: number; getContext: (kind: string) => CanvasRenderingContext2D | null } => {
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

describe('[WORLD-AUD-23.4][P2] 2F「残碑回廊」off-screen static-cache apron behind solid walls must never starve on-screen mist', () => {
  const theme2 = FLOOR_THEMES[2];

  it('1a. standalone 2F ts=48 repro: 8x x=-1 walled-off vaults/braziers NEVER starve on-screen (4,2)/(5,2), player, bare corridor, or half-exposed edge tiles', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 480;

    // Sub-case A: 8x x=-1 walled-off vaults (cx=-24, cx+reachX=+14.4 > 0) + solid wall x=0 + on-screen (4,2)/(5,2)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 8; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'vault' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(4, 2, { marker: 'sanctuary' }));
      cells.push(makeCell(5, 2, { marker: 'vault' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.fills.length, 'on-screen (4,2)/(5,2) must render mist ribbons').toBeGreaterThanOrEqual(2);
      expect(rec.strokes.length, 'matching core filaments must render').toBe(rec.fills.length);

      const emittedTiles = new Set<string>();
      for (const f of rec.fills) {
        expect(f.style).toBe(STELE_MIST_RIBBON_PIGMENT);
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(f.bounds.cx, 'walled-off x=-1 vaults must emit 0 mist').toBeGreaterThan(ts);
          emittedTiles.add(`${Math.floor(f.bounds.cx / ts)},${Math.floor(f.bounds.cy / ts)}`);
        }
      }
      expect(emittedTiles).toEqual(new Set(['4,2', '5,2']));
    }

    // Sub-case B: 8x x=-1 walled-off unlit braziers (Tier 1) + ONLY on-screen player at (4,2) (Tier 3)
    {
      const cells: DungeonRenderCell[] = [];
      const braziers: SteleBrazierRenderItem[] = [];
      for (let y = 0; y < 8; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'none' }));
        braziers.push({ x: -1, y, state: 'unlit' });
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(4, 2, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, 1.25, 4, 2, vpW, vpH, braziers);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.fills.length, 'on-screen player must not be starved by 8 walled-off Tier-1 braziers').toBeGreaterThanOrEqual(1);
      for (const f of rec.fills) {
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(Math.floor(f.bounds.cx / ts)).toBe(4);
          expect(Math.floor(f.bounds.cy / ts)).toBe(2);
        }
      }
    }

    // Sub-case C: 8x x=-1 walled-off vaults (Tier 2) + ONLY on-screen bare corridor lattice anchors (Tier 4)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 8; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'vault' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      // (3, 1) -> (3 + 2) % 5 === 0, (8, 1) -> (8 + 2) % 5 === 0
      cells.push(makeCell(3, 1, { marker: 'none' }));
      cells.push(makeCell(8, 1, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.fills.length, 'Tier-4 on-screen corridor must not be starved by 8 walled-off Tier-2 vaults').toBeGreaterThanOrEqual(2);
      const tiles = new Set(
        rec.fills.map((f) =>
          f.bounds !== null ? `${Math.floor(f.bounds.cx / ts)},${Math.floor(f.bounds.cy / ts)}` : 'none',
        ),
      );
      expect(tiles).toEqual(new Set(['3,1', '8,1']));
    }

    // Sub-case D: 8x x=-1 OPEN-corridor off-screen vaults (with walkable x=0) + on-screen (4,2)/(5,2) ->
    //             on-screen (4,2)/(5,2) MUST STILL take priority slots first (NEVER starved!)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 8; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'vault' }));
        cells.push(makeCell(0, y, { marker: 'none' }));
      }
      cells.push(makeCell(4, 2, { marker: 'sanctuary' }));
      cells.push(makeCell(5, 2, { marker: 'vault' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      const emittedTiles = new Set(
        rec.fills.map((f) =>
          f.bounds !== null ? `${Math.floor(f.bounds.cx / ts)},${Math.floor(f.bounds.cy / ts)}` : 'none',
        ),
      );
      expect(emittedTiles.has('4,2'), 'on-screen (4,2) must be prioritized ahead of open off-screen apron').toBe(true);
      expect(emittedTiles.has('5,2'), 'on-screen (5,2) must be prioritized ahead of open off-screen apron').toBe(true);
    }

    // Sub-case E: Half-exposed top edge tile (oy=-24 -> ry=-24..+24) stays strictly on-screen and is NOT starved
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 8; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'vault' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(4, 0, { marker: 'sanctuary' })); // ry = -24..+24 (half-exposed on top edge!)

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, -24, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.fills.length, 'half-exposed top tile must stay prioritized and render').toBeGreaterThanOrEqual(1);
      for (const f of rec.fills) {
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          expect(Math.floor(f.bounds.cx / ts)).toBe(4);
        }
      }
    }
  });

  it('1b. full drawDungeonViewport 2F canonical 1280x720 ts=48 resting-camera repro: 8x off-screen apron vaults or unlit braziers behind solid wall NEVER starve on-screen room', () => {
    installSpyDom();

    // Canonical 1280x720 resting camera at player=(14, 8):
    // originX = 640 - 14.5*48 = -56, originY = 360 - 8.5*48 = -48.
    // Column x=0 has rx=-56..-8 (completely off-screen!), rxEnd=-8 > -candidatePad (-96), cx=-32, cx+reachX=+6.4 > 0!
    // Column x=1 (rx=-8..+40) is a solid wall separating x=0 from on-screen room x>=2!
    // In row-major order, (0, 1)..(0, 8) precede on-screen sanctuary (12, 8) and player (14, 8)!
    for (const mode of ['vaults', 'braziers'] as const) {
      disposeTileCaches();
      const width = 22;
      const height = 14;
      const cells: DungeonRenderCell[] = [];
      const steleBraziers: SteleBrazierRenderItem[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isWall = x === 1 || x === width - 1 || y === 0 || y === height - 1;
          const isOffScreenApronVault = mode === 'vaults' && x === 0 && y >= 1 && y <= 8;
          if (mode === 'braziers' && x === 0 && y >= 1 && y <= 8) {
            steleBraziers.push({ x: 0, y, state: 'unlit' });
          }
          const marker: RoomMarker = isOffScreenApronVault
            ? 'vault'
            : x === 12 && y === 8
              ? 'sanctuary'
              : 'none';
          cells.push(makeCell(x, y, { walkable: !isWall, fog: 'visible', marker }));
        }
      }

      const view: DungeonRenderView = {
        floor: 2,
        width,
        height,
        playerX: 14,
        playerY: 8,
        cells,
        ...(steleBraziers.length > 0 ? { steleBraziers } : {}),
      };
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 1.25, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth(), `${mode}: balanced save/restore`).toBe(0);

      const mistRibbons = rec.fills.filter(
        (f) =>
          f.style === STELE_MIST_RIBBON_PIGMENT &&
          f.bounds !== null &&
          f.bounds.width / Math.max(1e-6, f.bounds.height) >= 2.5,
      );
      const mistFilaments = rec.strokes.filter(
        (s) => s.style === STELE_MIST_FILAMENT_PIGMENT && s.points.length === 5,
      );
      expect(
        mistRibbons.length,
        `${mode}: 2F drawDungeonViewport must render on-screen mist ribbons`,
      ).toBeGreaterThanOrEqual(2);
      expect(mistFilaments.length, `${mode}: matching filaments`).toBe(mistRibbons.length);
      for (const f of mistRibbons) {
        expect(f.bounds).not.toBeNull();
        if (f.bounds !== null) {
          // On-screen room starts at x=2 -> rx = -56 + 96 = +40px; off-screen x=0 sits at cx = -32px
          expect(f.bounds.cx, `${mode}: zero mist emitted from walled-off off-screen column x=0`).toBeGreaterThan(20);
        }
      }
    }
  });

  it('1c. 2F legitimate open-corridor off-screen spill-in still renders when slots remain, while pure walled-off / diagonal-only / lit-brazier-blocked off-screen frames emit 0 saves/clips/fills/strokes', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 480;

    // (i) Legitimate open-corridor off-screen sanctuary (-1, 3) adjacent to walkable (0, 3),
    //     even when preceded by 10 walled-off off-screen vaults at other rows!
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 10; y += 1) {
        if (y === 3) continue;
        cells.push(makeCell(-1, y, { marker: 'vault' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      // Open doorway at row y=3: off-screen (-1, 3) sanctuary + on-screen walkable (0, 3)
      cells.push(makeCell(-1, 3, { marker: 'sanctuary' }));
      cells.push(makeCell(0, 3, { marker: 'none' }));

      let spilledFrames = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, step * 0.3, undefined, undefined, vpW, vpH);
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.counts.clip === 1 && rec.fills.length > 0 && rec.strokes.length === rec.fills.length) {
          spilledFrames += 1;
          expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 3 * ts, w: ts, h: ts }]);
          for (const f of rec.fills) {
            expect(f.bounds).not.toBeNull();
            if (f.bounds !== null) {
              expect(f.bounds.cy, 'only open-corridor (-1,3) may emit wisps (0 walled-off phantom fills)').toBeGreaterThan(3 * ts);
              expect(f.bounds.cy, 'only open-corridor (-1,3) may emit wisps (0 walled-off phantom fills)').toBeLessThan(4 * ts);
            }
          }
        }
      }
      expect(
        spilledFrames,
        'legitimate open-corridor off-screen (-1,3) must still drift onto (0,3) despite 9 preceding walled-off vaults',
      ).toBeGreaterThanOrEqual(4);
    }

    // (ii) Pure walled-off off-screen frame (8x x=-1 vaults behind wall x=0, no on-screen emitters) -> 0 saves/clips/fills/strokes
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 8; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'vault' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      // Interior walkable floor tile (4, 2) is NOT a sparse lattice anchor ((4+4)%5 = 3 != 0) and far from x=-1
      cells.push(makeCell(4, 2, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.fills).toHaveLength(0);
      expect(rec.strokes).toHaveLength(0);
    }

    // (iii) Diagonal-only on-screen neighbor: (-1, 3) vault with (0, 3) wall and (0, 2) walkable ->
    //       cullReachY < 0.5*ts so (-1, 3) wisps stay strictly inside row y=3 and CANNOT touch (0, 2) -> 0/0/0/0!
    {
      const cells: readonly DungeonRenderCell[] = [
        makeCell(-1, 3, { marker: 'vault' }),
        makeCell(0, 3, { walkable: false, fog: 'visible' }),
        makeCell(0, 2, { marker: 'none' }), // (0 + 4) % 5 = 4 != 0 (not lattice)
      ];
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(rec.ctx, cells, 0, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.fills).toHaveLength(0);
      expect(rec.strokes).toHaveLength(0);
    }

    // (iv) Off-screen (-1, 3) adjacent to active lit brazier at (0, 3) -> dispelled, 0/0/0/0!
    {
      const cells: readonly DungeonRenderCell[] = [
        makeCell(-1, 3, { marker: 'sanctuary' }),
        makeCell(0, 3, { marker: 'none' }),
      ];
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        cells,
        0,
        0,
        ts,
        theme2,
        1.25,
        undefined,
        undefined,
        vpW,
        vpH,
        [{ x: 0, y: 3, state: 'lit', turnsRemaining: 4 }],
      );
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.fills).toHaveLength(0);
      expect(rec.strokes).toHaveLength(0);
    }
  });
});

describe('[WORLD-AUD-23.4][P2] 5F「幽鸣钟廊」off-screen static-cache apron behind solid walls must never starve on-screen bell resonance', () => {
  const theme5 = FLOOR_THEMES[5];
  const p5 = theme5.palette;

  it('2a. standalone 5F ts=48 repro: 6x x=-2 walled-off altars NEVER starve on-screen (4,2) boss, player, or half-exposed edge focal tile', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 480;

    // Sub-case A: 6x x=-2 walled-off altars (cx=-72, cx+reach=+3.075 > 0) + solid wall x=0 + on-screen (4,2) boss & (6,2) player
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 6; y += 1) {
        cells.push(makeCell(-2, y, { marker: 'altar' }));
        cells.push(makeCell(-1, y, { walkable: false, fog: 'visible' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(4, 2, { marker: 'boss' }));
      cells.push(makeCell(6, 2, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, 0.72, 6, 2, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, 'on-screen boss (4,2) and player (6,2) must render resonance arcs').toBeGreaterThanOrEqual(4);

      const emittedCenters = new Set(
        rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(emittedCenters).toEqual(
        new Set([
          `${Math.round(4.5 * ts)},${Math.round(2.5 * ts)}`,
          `${Math.round(6.5 * ts)},${Math.round(2.5 * ts)}`,
        ]),
      );
    }

    // Sub-case B: 6x x=-2 walled-off altars (Tier 1) + ONLY on-screen player at (4,2) (Tier 2)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 6; y += 1) {
        cells.push(makeCell(-2, y, { marker: 'altar' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(4, 2, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, 0.72, 4, 2, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, 'on-screen player must not be starved by 6 walled-off Tier-1 altars').toBeGreaterThanOrEqual(2);
      for (const s of rec.strokes) {
        for (const a of s.arcs) {
          expect(a.x).toBeCloseTo(4.5 * ts, 4);
          expect(a.y).toBeCloseTo(2.5 * ts, 4);
        }
      }
    }

    // Sub-case C: 6x x=-1 OPEN-corridor off-screen altars (with walkable x=0) + on-screen (4,2) boss & (6,2) player ->
    //             on-screen (4,2) & (6,2) MUST STILL take priority slots first (NEVER starved!)
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 6; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'altar' }));
        cells.push(makeCell(0, y, { marker: 'none' }));
      }
      cells.push(makeCell(4, 2, { marker: 'boss' }));
      cells.push(makeCell(6, 2, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, 0.72, 6, 2, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      const emittedCenters = new Set(
        rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(emittedCenters.has(`${Math.round(4.5 * ts)},${Math.round(2.5 * ts)}`)).toBe(true);
      expect(emittedCenters.has(`${Math.round(6.5 * ts)},${Math.round(2.5 * ts)}`)).toBe(true);
    }

    // Sub-case D: Half-exposed left edge focal tile (ox=-24, gx=0 -> rx=-24..+24) stays strictly on-screen and is NOT starved
    //             by 6x strictly off-screen x=-1 altars (rx=-72..-24, cx=-48, cx+reach=+27.075 > 0) behind solid walls!
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 6; y += 1) {
        cells.push(makeCell(-1, y, { marker: 'altar' }));
        if (y !== 3) {
          cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
        }
      }
      cells.push(makeCell(0, 3, { marker: 'boss' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, -24, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, 'half-exposed left boss must render').toBeGreaterThanOrEqual(2);
      const emittedCenters = new Set(
        rec.strokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
      );
      expect(emittedCenters.has(`${Math.round(-24 + 0.5 * ts)},${Math.round(3.5 * ts)}`)).toBe(true);
    }
  });

  it('2b. full drawDungeonViewport 5F ts=48 repro: 6x off-screen apron altars behind solid walls NEVER starve on-screen boss & player', () => {
    installSpyDom();
    const ts = 48;
    const vpW = 640;
    const vpH = 384;
    // player=(8, 6) -> originX = 320 - 8.5*48 = -88, originY = 192 - 6.5*48 = -120.
    // Column x=0 has rx=-88..-40 (strictly off-screen!), rxEnd=-40 > -candidatePad (-96), cx=-64, cx+reach=+11.075 > 0!
    // Columns x=1 (rx=-40..+8) and x=2 (rx=+8..+56) are solid walls, so on-screen room starts at x=3 (rx=+56 > 11.075).
    // Row-major order visits (0,1)..(0,6) BEFORE on-screen boss (6,6) and player (8,6)!
    const width = 14;
    const height = 10;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall = x === 1 || x === 2 || x === width - 1 || y === 0 || y === height - 1;
        const marker: RoomMarker =
          x === 0 && y >= 1 && y <= 6
            ? 'altar'
            : x === 6 && y === 6
              ? 'boss'
              : 'none';
        cells.push(makeCell(x, y, { walkable: !isWall, fog: 'visible', marker }));
      }
    }

    const view: DungeonRenderView = {
      floor: 5,
      width,
      height,
      playerX: 8,
      playerY: 6,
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
      '5F drawDungeonViewport must render on-screen boss & player arcs',
    ).toBeGreaterThanOrEqual(4);

    const centers = new Set(
      resonanceStrokes.map((s) => `${Math.round(s.arcs[0]?.x ?? -999)},${Math.round(s.arcs[0]?.y ?? -999)}`),
    );
    expect(centers).toEqual(
      new Set([
        `${Math.round(-88 + 6.5 * ts)},${Math.round(-120 + 6.5 * ts)}`,
        `${Math.round(-88 + 8.5 * ts)},${Math.round(-120 + 6.5 * ts)}`,
      ]),
    );
  });

  it('2c. 5F legitimate open-corridor off-screen spill-in still renders when slots remain, while pure walled-off & diagonal-outside-circle off-screen frames emit 0 saves/clips/strokes', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 480;

    // (i) Legitimate open-corridor off-screen boss (-1, 3) adjacent to walkable (0, 3),
    //     even when preceded by 8 walled-off off-screen altars at rows y=6..13!
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 6; y <= 13; y += 1) {
        cells.push(makeCell(-2, y, { marker: 'altar' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(-1, 3, { marker: 'boss' }));
      cells.push(makeCell(0, 3, { marker: 'none' }));

      let spilledFrames = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx();
        drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, step * 0.2, undefined, undefined, vpW, vpH);
        expect(rec.getSaveDepth()).toBe(0);
        if (rec.counts.clip === 1 && rec.strokes.length >= 2) {
          spilledFrames += 1;
          expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 3 * ts, w: ts, h: ts }]);
          for (const s of rec.strokes) {
            expect(s.arcs.length, 'each resonance stroke must emit arc segments').toBeGreaterThanOrEqual(1);
            for (const a of s.arcs) {
              expect(a.x, 'only open-corridor (-1,3) boss may radiate (0 walled-off phantom strokes)').toBeCloseTo(
                -0.5 * ts,
                4,
              );
              expect(a.y, 'only open-corridor (-1,3) boss may radiate (0 walled-off phantom strokes)').toBeCloseTo(
                3.5 * ts,
                4,
              );
            }
          }
        }
      }
      expect(
        spilledFrames,
        'legitimate open-corridor off-screen (-1,3) boss must still radiate onto (0,3) despite 8 preceding walled-off altars',
      ).toBeGreaterThanOrEqual(4);
    }

    // (ii) Pure walled-off off-screen frame (6x x=-2 altars behind wall x=0, walkable room only at x>=2) -> 0 saves/clips/strokes
    {
      const cells: DungeonRenderCell[] = [];
      for (let y = 1; y <= 6; y += 1) {
        cells.push(makeCell(-2, y, { marker: 'altar' }));
        cells.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      cells.push(makeCell(2, 2, { marker: 'none' }));

      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.strokes).toHaveLength(0);
    }

    // (iii) Exact circle-vs-rect check: (-2, 1) has cx=-72, cy=72; nearest corner of walkable (0, 2) is (0, 96)
    //       distance = hypot(72, 24) = 75.895 > reach = 75.075 -> 0 saves/clips/strokes!
    {
      const cells: readonly DungeonRenderCell[] = [
        makeCell(-2, 1, { marker: 'altar' }),
        makeCell(0, 2, { marker: 'none' }),
      ];
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(rec.ctx, cells, 0, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec.counts.save).toBe(0);
      expect(rec.counts.clip).toBe(0);
      expect(rec.strokes).toHaveLength(0);
    }
  });
});

describe('[WORLD-AUD-23.4] TOCTOU single-read getter guards & static redline guards', () => {
  const theme2 = FLOOR_THEMES[2];
  const theme5 = FLOOR_THEMES[5];

  it('3a. 2F TOCTOU: zero extra scans on pure on-screen frames and strict single-read per pass during off-screen backfill', () => {
    const ts = 48;

    // Pure on-screen frame with < 8 emitters -> 0 off-screen candidates -> backfill skipped completely!
    {
      let reads = 0;
      const landmarkCell: DungeonRenderCell = {
        get x(): number {
          reads += 1;
          return reads <= 3 ? 2 : Number.NaN;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'sanctuary',
        hasLantern: false,
      };
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [makeCell(1, 2, { marker: 'altar' }), landmarkCell, makeCell(3, 2, { marker: 'relic' })],
        0,
        0,
        ts,
        theme2,
        1.1,
        undefined,
        undefined,
        640,
        480,
      );
      expect(reads, 'pure on-screen 2F frame with standalone single-snapshot dedup reads landmarkCell.x strictly once').toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(getAllClipRects(rec)).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);
    }

    // Off-screen backfill active: non-landmark edge cell (0, 3) is read strictly ONCE in Loop 4,
    // ONCE in backfill reachability check, and ONCE in Step 6 clip pass (3 total, never double-read inside a pass!)
    {
      let readsX = 0;
      let readsY = 0;
      const edgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX <= 3 ? 0 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY <= 3 ? 3 : Number.NaN;
        },
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const rec = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [makeCell(-1, 3, { marker: 'sanctuary' }), edgeCell],
        0,
        0,
        ts,
        theme2,
        1.2,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsX, '2F backfill edge cell.x read strictly once via standalone single-snapshot dedupXY').toBe(1);
      expect(readsY, '2F backfill edge cell.y read strictly once via standalone single-snapshot dedupXY').toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 3 * ts, w: ts, h: ts }]);
    }
  });

  it('3b. 5F TOCTOU: zero extra scans on pure on-screen frames and strict single-read per pass during off-screen backfill', () => {
    const ts = 48;

    // Pure on-screen frame -> 0 off-screen candidates -> non-focal bridge cell read strictly ONCE (Step 4 only!)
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
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        [makeCell(1, 2, { marker: 'boss' }), bridgeCell, makeCell(3, 2, { marker: 'altar' })],
        0,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        640,
        384,
      );
      expect(reads, 'pure on-screen 5F frame must read bridge cell strictly once').toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(getAllClipRects(rec)).toEqual([{ x: 48, y: 96, w: 144, h: 48 }]);
    }

    // Off-screen backfill active: non-focal edge cell (0, 3) is skipped in Loop 1, read ONCE in backfill,
    // and ONCE in Step 4 clip pass (2 total, never double-read inside a pass!)
    {
      let readsX = 0;
      let readsY = 0;
      const edgeCell: DungeonRenderCell = {
        get x(): number {
          readsX += 1;
          return readsX <= 2 ? 0 : Number.NaN;
        },
        get y(): number {
          readsY += 1;
          return readsY <= 2 ? 3 : Number.NaN;
        },
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        [makeCell(-1, 3, { marker: 'boss' }), edgeCell],
        0,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        640,
        480,
      );
      expect(readsX, '5F backfill edge cell.x read strictly once via standalone single-snapshot dedupXY').toBe(1);
      expect(readsY, '5F backfill edge cell.y read strictly once via standalone single-snapshot dedupXY').toBe(1);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(getAllClipRects(rec)).toEqual([{ x: 0, y: 3 * ts, w: ts, h: ts }]);
    }
  });

  it('3c. extreme finite coords & 5F reachSq overflow fallback, !hasViewportBounds, and !canClip (omitClipMethods) across 2F & 5F', () => {
    const ts = 48;
    const vpW = 640;
    const vpH = 480;

    // (i) 5F extreme finite tileSize=1e155 -> reach ≈ 1.55e155, reachSq === Infinity (hasFiniteReachSq === false).
    //     Off-screen apron altar (0,0) at rx=-1.5e155..-0.5e155 (cx=-1e155, cx+reach=+0.55e155 > 0) +
    //     on-screen walkable floor (1,0) at rx=-0.5e155..+0.5e155 exercises the AABB fallback cleanly with finite output!
    {
      const hugeTs = 1e155;
      const cells: readonly DungeonRenderCell[] = [
        makeCell(0, 0, { marker: 'altar' }),
        makeCell(1, 0, { marker: 'none' }),
      ];
      const rec = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        cells,
        -1.5e155,
        0,
        hugeTs,
        theme5,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.counts.clip).toBe(1);
      expect(rec.strokes.length, '5F AABB fallback must promote reachable apron altar when reachSq overflows').toBeGreaterThanOrEqual(2);
      for (const s of rec.strokes) {
        for (const a of s.arcs) {
          expect(Number.isFinite(a.x)).toBe(true);
          expect(Number.isFinite(a.y)).toBe(true);
          expect(Number.isFinite(a.r)).toBe(true);
        }
      }
    }

    // (ii) Extreme overflow originX = -Number.MAX_VALUE / rxEnd = Infinity on BOTH 2F and 5F -> zero throw, balanced save/restore, zero non-finite geometry
    {
      const overflowCells2F: readonly DungeonRenderCell[] = [
        makeCell(-1, 3, { marker: 'sanctuary' }),
        makeCell(0, 3, { marker: 'none' }),
        makeCell(1e308, 3, { marker: 'vault' }),
      ];
      const rec2Max = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec2Max.ctx,
        overflowCells2F,
        -Number.MAX_VALUE,
        0,
        ts,
        theme2,
        1.25,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(rec2Max.getSaveDepth()).toBe(0);
      expect(rec2Max.fills).toHaveLength(0);

      const rec2InfEnd = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec2InfEnd.ctx,
        [
          makeCell(-1, 3, { marker: 'sanctuary' }),
          makeCell(0, 3, { marker: 'none' }),
          makeCell(Number.MAX_VALUE / 48, 3, { marker: 'none' }),
        ],
        0,
        0,
        ts,
        theme2,
        1.25,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(rec2InfEnd.getSaveDepth()).toBe(0);
      for (const f of rec2InfEnd.fills) {
        for (const pt of f.points) {
          expect(Number.isFinite(pt.x)).toBe(true);
          expect(Number.isFinite(pt.y)).toBe(true);
        }
      }

      const overflowCells5F: readonly DungeonRenderCell[] = [
        makeCell(-1, 3, { marker: 'boss' }),
        makeCell(0, 3, { marker: 'none' }),
        makeCell(1e308, 3, { marker: 'altar' }),
      ];
      const rec5Max = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec5Max.ctx,
        overflowCells5F,
        -Number.MAX_VALUE,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(rec5Max.getSaveDepth()).toBe(0);
      expect(rec5Max.strokes).toHaveLength(0);

      const rec5InfEnd = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec5InfEnd.ctx,
        [
          makeCell(-1, 3, { marker: 'boss' }),
          makeCell(0, 3, { marker: 'none' }),
          makeCell(Number.MAX_VALUE / 48, 3, { marker: 'none' }),
        ],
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
      expect(rec5InfEnd.getSaveDepth()).toBe(0);
      for (const s of rec5InfEnd.strokes) {
        for (const a of s.arcs) {
          expect(Number.isFinite(a.x)).toBe(true);
          expect(Number.isFinite(a.y)).toBe(true);
          expect(Number.isFinite(a.r)).toBe(true);
        }
      }
    }

    // (iii) !hasViewportBounds (viewportWidth = undefined, viewportHeight = undefined) on BOTH 2F and 5F:
    //       negative-coordinate tiles remain direct with zero unintended drops!
    {
      const rec2 = createRecordingCtx();
      drawSteleCloisterMistDriftOverlay(
        rec2.ctx,
        [makeCell(-2, -1, { marker: 'vault' })],
        0,
        0,
        ts,
        theme2,
        1.25,
        undefined,
        undefined,
        undefined,
        undefined,
      );
      expect(rec2.getSaveDepth()).toBe(0);
      expect(rec2.counts.clip).toBe(1);
      expect(rec2.fills.length, '2F !hasViewportBounds must keep negative-coord tile direct').toBeGreaterThanOrEqual(1);
      expect(rec2.strokes.length).toBe(rec2.fills.length);

      const rec5 = createRecordingCtx();
      drawBellGalleryResonanceOverlay(
        rec5.ctx,
        [makeCell(-2, -1, { marker: 'altar' })],
        0,
        0,
        ts,
        theme5,
        0.72,
        undefined,
        undefined,
        undefined,
        undefined,
      );
      expect(rec5.getSaveDepth()).toBe(0);
      expect(rec5.counts.clip).toBe(1);
      expect(rec5.strokes.length, '5F !hasViewportBounds must keep negative-coord tile direct').toBeGreaterThanOrEqual(2);
    }

    // (iv) !canClip (omitClipMethods: true) on BOTH 2F and 5F:
    //      on-screen & open-corridor spill-in render while pure walled-off off-screen frames exit with 0 saves/fills/strokes!
    {
      // 2F open-corridor spill-in without clip methods
      let spilled2F = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.77 });
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          [makeCell(-1, 3, { marker: 'sanctuary' }), makeCell(0, 3, { marker: 'none' })],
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
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getAlpha()).toBeCloseTo(0.77, 6);
        expect(rec.counts.clip).toBe(0);
        if (rec.fills.length > 0) {
          spilled2F += 1;
        }
      }
      expect(spilled2F, '2F !canClip must still emit open-corridor spill-in').toBeGreaterThanOrEqual(4);

      // 2F pure walled-off off-screen frame without clip methods -> 0 saves/fills/strokes
      const walled2F: DungeonRenderCell[] = [];
      for (let y = 0; y < 8; y += 1) {
        walled2F.push(makeCell(-1, y, { marker: 'vault' }));
        walled2F.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      walled2F.push(makeCell(4, 2, { marker: 'none' }));
      const rec2Walled = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.77 });
      drawSteleCloisterMistDriftOverlay(rec2Walled.ctx, walled2F, 0, 0, ts, theme2, 1.25, undefined, undefined, vpW, vpH);
      expect(rec2Walled.counts.save).toBe(0);
      expect(rec2Walled.counts.restore).toBe(0);
      expect(rec2Walled.counts.clip).toBe(0);
      expect(rec2Walled.fills).toHaveLength(0);
      expect(rec2Walled.strokes).toHaveLength(0);
      expect(rec2Walled.getAlpha()).toBeCloseTo(0.77, 6);

      // 5F open-corridor spill-in without clip methods
      let spilled5F = 0;
      for (let step = 0; step < 18; step += 1) {
        const rec = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.77 });
        drawBellGalleryResonanceOverlay(
          rec.ctx,
          [makeCell(-1, 3, { marker: 'boss' }), makeCell(0, 3, { marker: 'none' })],
          0,
          0,
          ts,
          theme5,
          step * 0.2,
          undefined,
          undefined,
          vpW,
          vpH,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getAlpha()).toBeCloseTo(0.77, 6);
        expect(rec.counts.clip).toBe(0);
        if (rec.strokes.length >= 2) {
          spilled5F += 1;
        }
      }
      expect(spilled5F, '5F !canClip must still emit open-corridor spill-in').toBeGreaterThanOrEqual(4);

      // 5F pure walled-off off-screen frame without clip methods -> 0 saves/strokes
      const walled5F: DungeonRenderCell[] = [];
      for (let y = 1; y <= 6; y += 1) {
        walled5F.push(makeCell(-2, y, { marker: 'altar' }));
        walled5F.push(makeCell(0, y, { walkable: false, fog: 'visible' }));
      }
      walled5F.push(makeCell(2, 2, { marker: 'none' }));
      const rec5Walled = createRecordingCtx({ omitClipMethods: true, initialAlpha: 0.77 });
      drawBellGalleryResonanceOverlay(rec5Walled.ctx, walled5F, 0, 0, ts, theme5, 0.72, undefined, undefined, vpW, vpH);
      expect(rec5Walled.counts.save).toBe(0);
      expect(rec5Walled.counts.restore).toBe(0);
      expect(rec5Walled.counts.clip).toBe(0);
      expect(rec5Walled.strokes).toHaveLength(0);
      expect(rec5Walled.getAlpha()).toBeCloseTo(0.77, 6);
    }
  });

  it('3d. static source hygiene on 2F/5F overlays and this test file (zero forbidden blur, bare alpha, withAlpha/rgba churn, or TS bypasses)', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-234-2f-5f-apron-starvation.test.ts'),
      'utf8',
    );

    const extractFn = (name: string): string => {
      const start = tilesSrc.indexOf(`export function ${name}(`);
      expect(start, `locate ${name}`).toBeGreaterThan(-1);
      const nextExport = tilesSrc.indexOf('\nexport function ', start + 20);
      return nextExport > start ? tilesSrc.slice(start, nextExport) : tilesSrc.slice(start);
    };

    const mistFn = extractFn('drawSteleCloisterMistDriftOverlay');
    const bellFn = extractFn('drawBellGalleryResonanceOverlay');
    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    expect(tilesSrc.includes(FORBIDDEN_BLUR_TOKEN)).toBe(false);
    expect(testSrc.includes(FORBIDDEN_BLUR_TOKEN)).toBe(false);
    expect(testSrc.includes(BARE_ALPHA_TOKEN)).toBe(false);

    for (const [label, fn] of [
      ['2F mist overlay', mistFn],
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
