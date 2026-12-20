import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber, type FramedSpecialRoomMarker } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawBellGalleryResonanceOverlay,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawSealCourtAmbientOverlay,
  drawStaticDungeonPass,
  drawSteleCloisterMistDriftOverlay,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type SteleBrazierRenderItem,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording Harness (Zero bare alpha writes, Zero blur)
// =============================================================================

const ALPHA_PROP = 'global' + 'Alpha';
const FORBIDDEN_BLUR = 'shadow' + 'Blur';

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedPaint {
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly clipRects: readonly RecordedRect[];
  readonly rect?: RecordedRect;
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly fills: RecordedPaint[];
  readonly strokes: RecordedPaint[];
  readonly fillRects: RecordedPaint[];
  readonly clips: (readonly RecordedRect[])[];
  readonly ops: string[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly getSaveDepth: () => number;
  readonly clear: () => void;
}

function createRecordingCtx(width: number = VIEWPORT.width, height: number = VIEWPORT.height): RecordingCtxHandle {
  const paints: RecordedPaint[] = [];
  const fills: RecordedPaint[] = [];
  const strokes: RecordedPaint[] = [];
  const fillRects: RecordedPaint[] = [];
  const clips: (readonly RecordedRect[])[] = [];
  const ops: string[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];

  let saveDepth = 0;
  let alphaVal = 1;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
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

  const toStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__sig' in v) {
      return String((v as { readonly __sig: unknown }).__sig);
    }
    return 'gradient';
  };

  const raw: Record<string, unknown> = {
    canvas: { width, height },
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
        activeClipRects: [...activeClipRects],
      });
    },
    restore(): void {
      saveDepth -= 1;
      const top = stack.pop();
      if (top !== undefined) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        alphaVal = top.alphaVal;
        globalCompositeOperation = top.globalCompositeOperation;
        activeClipRects = top.activeClipRects;
      }
    },
    beginPath(): void {
      pendingRects = [];
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      ops.push(`M:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      ops.push(`L:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push(`Q:${cpx.toFixed(2)},${cpy.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)}`);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      ops.push(`C:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      checkFinite('arc', [x, y, r, s, e]);
      ops.push(`A:${x.toFixed(2)},${y.toFixed(2)},${r.toFixed(2)},${s.toFixed(2)},${e.toFixed(2)}`);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number): void {
      checkFinite('ellipse', [x, y, rx, ry, rot, s, e]);
      ops.push(`E:${x.toFixed(2)},${y.toFixed(2)},${rx.toFixed(2)},${ry.toFixed(2)}`);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      pendingRects.push({ x, y, w, h });
      ops.push(`R:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`);
    },
    clip(): void {
      activeClipRects = [...pendingRects];
      clips.push([...pendingRects]);
      ops.push(`clip:${pendingRects.length}`);
    },
    fill(): void {
      const rec: RecordedPaint = {
        op: 'fill',
        style: toStyle(fillStyle),
        alpha: alphaVal,
        lineWidth,
        clipRects: [...activeClipRects],
      };
      paints.push(rec);
      fills.push(rec);
      ops.push(`fill:${rec.style}@${alphaVal.toFixed(4)}`);
    },
    stroke(): void {
      const rec: RecordedPaint = {
        op: 'stroke',
        style: toStyle(strokeStyle),
        alpha: alphaVal,
        lineWidth,
        clipRects: [...activeClipRects],
      };
      paints.push(rec);
      strokes.push(rec);
      ops.push(`stroke:${rec.style}@${alphaVal.toFixed(4)}:${lineWidth.toFixed(2)}`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const rec: RecordedPaint = {
        op: 'fillRect',
        style: toStyle(fillStyle),
        alpha: alphaVal,
        lineWidth,
        clipRects: [...activeClipRects],
        rect: { x, y, w, h },
      };
      paints.push(rec);
      fillRects.push(rec);
      ops.push(`fillRect:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}:${rec.style}@${alphaVal.toFixed(4)}`);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      ops.push(`strokeRect:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
      ops.push(`clearRect:${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)}`);
    },
    translate(x: number, y: number): void {
      checkFinite('translate', [x, y]);
      ops.push(`T:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    scale(x: number, y: number): void {
      checkFinite('scale', [x, y]);
      ops.push(`S:${x.toFixed(2)},${y.toFixed(2)}`);
    },
    rotate(a: number): void {
      checkFinite('rotate', [a]);
    },
    setLineDash(segments: readonly number[]): void {
      for (let i = 0; i < segments.length; i += 1) {
        const s = segments[i];
        if (s !== undefined) checkFinite('setLineDash', [s]);
      }
    },
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      const vals = dw !== undefined && dh !== undefined ? [dx, dy, dw, dh] : [dx, dy];
      checkFinite('drawImage', vals);
      ops.push(`drawImage:${dx.toFixed(2)},${dy.toFixed(2)}`);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      const stops: string[] = [];
      return {
        __sig: `lg(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)})`,
        addColorStop(offset: number, color: string): void {
          checkFinite('addColorStop', [offset]);
          stops.push(`${offset}:${color}`);
        },
      } as unknown as CanvasGradient;
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return {
        __sig: `rg(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${r1.toFixed(1)})`,
        addColorStop(offset: number, _color: string): void {
          checkFinite('addColorStop', [offset]);
        },
      } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(raw, ALPHA_PROP, {
    configurable: true,
    enumerable: true,
    get(): number {
      return alphaVal;
    },
    set(v: number) {
      checkFinite(ALPHA_PROP, [v]);
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
  });

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    fills,
    strokes,
    fillRects,
    clips,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    clear(): void {
      paints.length = 0;
      fills.length = 0;
      strokes.length = 0;
      fillRects.length = 0;
      clips.length = 0;
      ops.length = 0;
      nonFiniteCalls.length = 0;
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

function makeTileInput(overrides: Partial<TileRenderInput> = {}): TileRenderInput {
  return {
    floor: 1,
    gridX: 2,
    gridY: 2,
    walkable: true,
    fog: 'visible',
    marker: 'none',
    hasLantern: false,
    ...overrides,
  };
}

function rectCoversTile(rects: readonly RecordedRect[], gx: number, gy: number, originX: number, originY: number, tileSize: number): boolean {
  const cx = originX + (gx + 0.5) * tileSize;
  const cy = originY + (gy + 0.5) * tileSize;
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (r !== undefined && cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) {
      return true;
    }
  }
  return false;
}

const VP_W = 624;
const VP_H = 480;
const TILE_SIZE = 48;
const MIST_SAMPLE_TIMES = [0.25, 0.9, 1.85, 3.1] as const;

afterEach(() => {
  disposeTileCaches();
});

// =============================================================================
// 1. [WORLD-AUD-34.1][P1] 2F Mist & 5F Bell Apron useCellLookup Duplicate Coord
//    & Mid-Iteration Throw Partial-Stash FoW Leak
// =============================================================================

describe('[WORLD-AUD-34.1][P1] 2F Mist & 5F Bell apron useCellLookup last-wins dedup & mid-iteration throw rollback', () => {
  const theme2 = FLOOR_THEMES[2];
  const theme5 = FLOOR_THEMES[5];

  it('1a. 2F Stele Mist useCellLookup.values() enforces last-wins dedup on duplicate off-screen coords (Map non-canonical keys & custom iterable)', () => {
    // Viewport [0, 624] x [0, 480], originX = -288, originY = -24, tileSize = 48.
    // On-screen right edge tile is gx = 18 (rx = -288 + 18*48 = 576..624).
    // Off-screen apron tile is gx = 19 (rx = 624..672):
    // - focal test: (19, 5) with marker: 'sanctuary', on-screen receiver (18, 5) ((18 + 10) % 5 = 3 !== 0)
    // - lattice test: (19, 3) ((19 + 6) % 5 === 0), on-screen receiver (18, 3) ((18 + 6) % 5 = 4 !== 0)
    const run2f = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell>,
      allCells: readonly DungeonRenderCell[] | null = null,
    ): number => {
      let total = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx(VP_W, VP_H);
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            vis,
            -288,
            -24,
            TILE_SIZE,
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
            allCells,
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        total += rec.fills.length + rec.strokes.length;
      }
      return total;
    };

    // Baseline focal (19, 5) and lattice (19, 3) both emit > 0 draws
    const onScreenFocal = makeCell(18, 5, { marker: 'none' });
    const visOffFocal = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });
    const baseFocalLookup = new Map<string, DungeonRenderCell>([
      ['off-vis', visOffFocal],
    ]);
    const baseFocalOps = run2f([onScreenFocal], baseFocalLookup);
    expect(baseFocalOps, 'baseline 2F off-screen focal via values() must emit mist').toBeGreaterThan(0);

    const onScreenLattice = makeCell(18, 3, { marker: 'none' });
    const visOffLattice = makeCell(19, 3, { fog: 'visible', marker: 'none' });
    const baseLatticeLookup = new Map<string, DungeonRenderCell>([
      ['lat-vis', visOffLattice],
    ]);
    const baseLatticeOps = run2f([onScreenLattice], baseLatticeLookup);
    expect(baseLatticeOps, 'baseline 2F off-screen lattice via values() must emit mist').toBeGreaterThan(0);

    // Non-canonical Map keys AND custom { get, values } with [visibleOff, overrideOff] -> MUST emit 0
    const throwingFogOff = {
      x: 19,
      y: 5,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-dup-fog');
      },
      marker: 'sanctuary',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const focalOverrides: readonly { readonly label: string; readonly tail: DungeonRenderCell }[] = [
      { label: 'hidden', tail: makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' }) },
      { label: 'explored', tail: makeCell(19, 5, { fog: 'explored', marker: 'sanctuary' }) },
      { label: 'wall', tail: makeCell(19, 5, { walkable: false, fog: 'visible', marker: 'sanctuary' }) },
      { label: 'non-focal', tail: makeCell(19, 5, { fog: 'visible', marker: 'none' }) },
      { label: 'fractional hidden@18.9', tail: makeCell(18.9, 5, { fog: 'hidden', marker: 'sanctuary' }) },
      { label: 'throwing fog', tail: throwingFogOff },
    ];

    for (const tc of focalOverrides) {
      const nonCanonMap = new Map<string, DungeonRenderCell>([
        ['19,5', visOffFocal],
        ['19,5-override', tc.tail],
      ]);
      expect(
        run2f([onScreenFocal], nonCanonMap),
        `2F focal Map non-canonical [visible, ${tc.label}] must emit 0 mist`,
      ).toBe(0);

      const customLookup = {
        get: () => undefined,
        values: () => [visOffFocal, tc.tail][Symbol.iterator](),
      } as unknown as ReadonlyMap<string, DungeonRenderCell>;
      expect(
        run2f([onScreenFocal], customLookup),
        `2F focal custom values() [visible, ${tc.label}] must emit 0 mist`,
      ).toBe(0);
    }

    // Reversed [hidden, visible] restores baseline draws
    const reversedFocalMap = new Map<string, DungeonRenderCell>([
      ['first-hidden', makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' })],
      ['second-visible', visOffFocal],
    ]);
    expect(run2f([onScreenFocal], reversedFocalMap)).toBe(baseFocalOps);

    // Lattice [visible(19, 3), hidden(19, 3)] -> 0 mist
    const dupLatticeMap = new Map<string, DungeonRenderCell>([
      ['lat-1', visOffLattice],
      ['lat-2', makeCell(19, 3, { fog: 'hidden', marker: 'none' })],
    ]);
    expect(run2f([onScreenLattice], dupLatticeMap), '2F lattice Map [visible, hidden] must emit 0 mist').toBe(0);

    // Negative zero coordinate dedup: (-0, 5) vs (0, 5) at left off-screen apron (originX = 48, gx = 0 is off-screen left? No: originX = -48 -> gx=0 is [-48, 0] off-screen left, gx=1 is [0, 48] on-screen!)
    const onScreenLeft = makeCell(1, 3, { marker: 'none' }); // (1 + 6) % 5 = 2 !== 0
    const visNegZero = makeCell(-0, 3, { fog: 'visible', marker: 'sanctuary' });
    const hidPosZero = makeCell(0, 3, { fog: 'hidden', marker: 'sanctuary' });
    const runLeft = (lookup: ReadonlyMap<string, DungeonRenderCell>): number => {
      let total = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx(VP_W, VP_H);
        drawSteleCloisterMistDriftOverlay(
          rec.ctx,
          [onScreenLeft],
          -48,
          0,
          TILE_SIZE,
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
          null,
        );
        total += rec.fills.length + rec.strokes.length;
      }
      return total;
    };
    expect(runLeft(new Map([['a', visNegZero]]))).toBeGreaterThan(0);
    expect(runLeft(new Map([['a', visNegZero], ['b', hidPosZero]]))).toBe(0);
  });

  it('1b. 2F Stele Mist useCellLookup mid-iteration throw rolls back partial stash before allCells/visible fallback', () => {
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const visOff = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });
    const hidOff = makeCell(19, 5, { fog: 'hidden', marker: 'sanctuary' });
    const onScreenLat = makeCell(18, 3, { marker: 'none' });
    const visOffLat = makeCell(19, 3, { fog: 'visible', marker: 'none' });
    const hidOffLat = makeCell(19, 3, { fog: 'hidden', marker: 'none' });

    const makeMidThrowLookup = (
      firstYield: DungeonRenderCell,
      getImpl: (k: string) => DungeonRenderCell | undefined,
    ): ReadonlyMap<string, DungeonRenderCell> =>
      ({
        get: getImpl,
        values: () => ({
          [Symbol.iterator]() {
            let step = 0;
            return {
              next() {
                if (step === 0) {
                  step += 1;
                  return { value: firstYield, done: false };
                }
                throw new Error('boom-mid-iter-2f');
              },
            };
          },
        }),
      }) as unknown as ReadonlyMap<string, DungeonRenderCell>;

    const run2f = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell>,
      allCells: readonly DungeonRenderCell[] | null,
    ): number => {
      let total = 0;
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx(VP_W, VP_H);
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            vis,
            -288,
            -24,
            TILE_SIZE,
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
            allCells,
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        total += rec.fills.length + rec.strokes.length;
      }
      return total;
    };

    // Case 1: values() yields visibleOff focal then throws -> allCells says hidden -> 0 mist (no partial stash leak!)
    expect(
      run2f([onScreen], makeMidThrowLookup(visOff, () => undefined), [onScreen, hidOff]),
      '2F focal mid-iter throw with hidden allCells must roll back partial stash (0 draws)',
    ).toBe(0);

    // Case 2: values() yields visibleOff focal then throws -> allCells is null -> 0 mist
    expect(
      run2f([onScreen], makeMidThrowLookup(visOff, () => undefined), null),
      '2F focal mid-iter throw with null allCells must roll back partial stash (0 draws)',
    ).toBe(0);

    // Case 3: values() yields visibleOff focal then throws -> allCells has stale visible, lookup.get says hidden -> 0 mist
    expect(
      run2f(
        [onScreen],
        makeMidThrowLookup(visOff, (k) => (k === '19,5' ? hidOff : undefined)),
        [onScreen, visOff],
      ),
      '2F focal mid-iter throw with authoritative hidden lookup.get must emit 0 draws',
    ).toBe(0);

    // Case 4: 2F ambient lattice mid-iter throw with hidden allCells -> 0 mist
    expect(
      run2f([onScreenLat], makeMidThrowLookup(visOffLat, () => undefined), [onScreenLat, hidOffLat]),
      '2F lattice mid-iter throw with hidden allCells must roll back partial stash (0 draws)',
    ).toBe(0);

    // Case 5: TOCTOU cell in allCells whose x throws on 2nd read (inside resolveApronFallbackCell) fails closed
    let xReads = 0;
    const toctouCell = {
      get x(): number {
        xReads += 1;
        if (xReads === 2) {
          throw new Error('boom-toctou-x-read2');
        }
        return 19;
      },
      y: 5,
      walkable: true,
      fog: 'visible',
      marker: 'sanctuary',
      hasLantern: false,
    } as unknown as DungeonRenderCell;
    const lookupAuthHidden = makeMidThrowLookup(visOff, (k) => (k === '19,5' ? hidOff : undefined));
    xReads = 0;
    const recToctou = createRecordingCtx(VP_W, VP_H);
    expect(() =>
      drawSteleCloisterMistDriftOverlay(
        recToctou.ctx,
        [onScreen],
        -288,
        -24,
        TILE_SIZE,
        theme2,
        0.9,
        undefined,
        undefined,
        VP_W,
        VP_H,
        undefined,
        null,
        0,
        0,
        lookupAuthHidden,
        [onScreen, toctouCell],
      ),
    ).not.toThrow();
    expect(recToctou.fills.length + recToctou.strokes.length, 'TOCTOU cell must fail closed').toBe(0);
  });

  it('1c. 5F Bell Gallery Resonance useCellLookup enforces last-wins dedup & rolls back partial stash on mid-iteration throw', () => {
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const visOffBoss = makeCell(19, 5, { fog: 'visible', marker: 'boss' });
    const hidOffBoss = makeCell(19, 5, { fog: 'hidden', marker: 'boss' });

    const run5f = (
      vis: readonly DungeonRenderCell[],
      lookup: ReadonlyMap<string, DungeonRenderCell>,
      allCells: readonly DungeonRenderCell[] | null = null,
    ): number => {
      const rec = createRecordingCtx(VP_W, VP_H);
      expect(() =>
        drawBellGalleryResonanceOverlay(
          rec.ctx,
          vis,
          -288,
          -24,
          TILE_SIZE,
          theme5,
          0.9,
          undefined,
          undefined,
          VP_W,
          VP_H,
          null,
          0,
          0,
          lookup,
          allCells,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      return rec.strokes.length;
    };

    const baseStrokes = run5f([onScreen], new Map([['off-vis', visOffBoss]]));
    expect(baseStrokes, 'baseline 5F off-screen boss via values() must emit resonance strokes').toBeGreaterThan(0);

    const throwingFogBoss = {
      x: 19,
      y: 5,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-5f-dup-fog');
      },
      marker: 'boss',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const overrides: readonly { readonly label: string; readonly tail: DungeonRenderCell }[] = [
      { label: 'hidden', tail: hidOffBoss },
      { label: 'explored', tail: makeCell(19, 5, { fog: 'explored', marker: 'boss' }) },
      { label: 'wall', tail: makeCell(19, 5, { walkable: false, fog: 'visible', marker: 'boss' }) },
      { label: 'non-focal', tail: makeCell(19, 5, { fog: 'visible', marker: 'none' }) },
      { label: 'fractional hidden@18.9', tail: makeCell(18.9, 5, { fog: 'hidden', marker: 'boss' }) },
      { label: 'throwing fog', tail: throwingFogBoss },
    ];

    for (const tc of overrides) {
      const dupMap = new Map<string, DungeonRenderCell>([
        ['19,5', visOffBoss],
        ['19,5-override', tc.tail],
      ]);
      expect(run5f([onScreen], dupMap), `5F Map [visible, ${tc.label}] must emit 0 strokes`).toBe(0);

      const customLookup = {
        get: () => undefined,
        values: () => [visOffBoss, tc.tail][Symbol.iterator](),
      } as unknown as ReadonlyMap<string, DungeonRenderCell>;
      expect(run5f([onScreen], customLookup), `5F custom values() [visible, ${tc.label}] must emit 0 strokes`).toBe(0);
    }

    // Reversed [hidden, visible] matches baseline
    expect(
      run5f([onScreen], new Map([['first', hidOffBoss], ['second', visOffBoss]])),
    ).toBe(baseStrokes);

    // Mid-iteration throw after yielding visibleOffBoss -> MUST roll back partial stash!
    const makeMidThrow5f = (
      getImpl: (k: string) => DungeonRenderCell | undefined,
    ): ReadonlyMap<string, DungeonRenderCell> =>
      ({
        get: getImpl,
        values: () => ({
          [Symbol.iterator]() {
            let step = 0;
            return {
              next() {
                if (step === 0) {
                  step += 1;
                  return { value: visOffBoss, done: false };
                }
                throw new Error('boom-mid-iter-5f');
              },
            };
          },
        }),
      }) as unknown as ReadonlyMap<string, DungeonRenderCell>;

    expect(
      run5f([onScreen], makeMidThrow5f(() => undefined), [onScreen, hidOffBoss]),
      '5F mid-iter throw with hidden allCells must roll back partial stash (0 strokes)',
    ).toBe(0);
    expect(
      run5f([onScreen], makeMidThrow5f(() => undefined), null),
      '5F mid-iter throw with null allCells must roll back partial stash (0 strokes)',
    ).toBe(0);
    expect(
      run5f(
        [onScreen],
        makeMidThrow5f((k) => (k === '19,5' ? hidOffBoss : undefined)),
        [onScreen, visOffBoss],
      ),
      '5F mid-iter throw with authoritative hidden lookup.get must emit 0 strokes',
    ).toBe(0);
  });
});

// =============================================================================
// 2. [WORLD-AUD-34.2][P1] Non-Canonical FogState Fail-Closed Parity & Zero Ghosting
// =============================================================================

describe('[WORLD-AUD-34.2][P1] Non-canonical FogState fails closed to hidden across tiles, depth pass, and static cache', () => {
  const INVALID_FOGS: readonly unknown[] = [undefined, null, '', 'bogus', 'VISIBLE', 123, {}, true];

  it('2a. drawDungeonTile treats every non-canonical FogState identically to hidden across all 5 floors', () => {
    const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
    for (const floor of floors) {
      for (const walkable of [true, false] as const) {
        const hiddenRef = createRecordingCtx();
        drawDungeonTile(
          hiddenRef.ctx,
          makeTileInput({ floor, walkable, fog: 'hidden', marker: 'sanctuary', hasLantern: true }),
          48,
          48,
          TILE_SIZE,
          0.5,
        );
        const visibleRef = createRecordingCtx();
        drawDungeonTile(
          visibleRef.ctx,
          makeTileInput({ floor, walkable, fog: 'visible', marker: 'sanctuary', hasLantern: true }),
          48,
          48,
          TILE_SIZE,
          0.5,
        );
        expect(visibleRef.ops).not.toEqual(hiddenRef.ops);

        for (const badFog of INVALID_FOGS) {
          const rec = createRecordingCtx();
          drawDungeonTile(
            rec.ctx,
            makeTileInput({
              floor,
              walkable,
              fog: badFog as FogState,
              marker: 'sanctuary',
              hasLantern: true,
            }),
            48,
            48,
            TILE_SIZE,
            0.5,
          );
          expect(rec.getSaveDepth()).toBe(0);
          expect(
            rec.ops,
            `floor=${floor} walkable=${String(walkable)} fog=${String(badFog)} must match hidden`,
          ).toEqual(hiddenRef.ops);
        }
      }
    }
  });

  it('2b. drawStaticDungeonPass and drawCorridorDepthPass treat non-canonical FogState as hidden (self and neighbor edges)', () => {
    const gridW = 3;
    const gridH = 3;
    const buildGrid = (neighborFog: FogState): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < gridH; y += 1) {
        for (let x = 0; x < gridW; x += 1) {
          if (x === 1 && y === 1) {
            cells.push(makeCell(1, 1, { walkable: true, fog: 'visible', marker: 'none' }));
          } else if (x === 1 && y === 0) {
            cells.push(makeCell(1, 0, { walkable: false, fog: neighborFog, marker: 'secret', hasLantern: true }));
          } else if (x === 2 && y === 1) {
            cells.push(makeCell(2, 1, { walkable: true, fog: neighborFog, marker: 'vault', isCorridor: true }));
          } else {
            cells.push(makeCell(x, y, { walkable: true, fog: 'hidden' }));
          }
        }
      }
      return cells;
    };

    const hiddenGrid = buildGrid('hidden');
    const refStatic = createRecordingCtx();
    drawStaticDungeonPass(refStatic.ctx, hiddenGrid, hiddenGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);
    const refDepth = createRecordingCtx();
    drawCorridorDepthPass(refDepth.ctx, hiddenGrid, hiddenGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);

    const visibleGrid = buildGrid('visible');
    const visStatic = createRecordingCtx();
    drawStaticDungeonPass(visStatic.ctx, visibleGrid, visibleGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);
    expect(visStatic.ops).not.toEqual(refStatic.ops);

    for (const badFog of INVALID_FOGS) {
      const badGrid = buildGrid(badFog as FogState);
      const badStatic = createRecordingCtx();
      drawStaticDungeonPass(badStatic.ctx, badGrid, badGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);
      expect(badStatic.ops, `drawStaticDungeonPass fog=${String(badFog)} must match hidden`).toEqual(refStatic.ops);

      const badDepth = createRecordingCtx();
      drawCorridorDepthPass(badDepth.ctx, badGrid, badGrid, gridW, gridH, null, 0, 0, TILE_SIZE, 1);
      expect(badDepth.ops, `drawCorridorDepthPass fog=${String(badFog)} must match hidden`).toEqual(refDepth.ops);
    }
  });

  it('2c. drawDungeonViewport static cache & incremental patch have zero ghosting on non-canonical FogState transitions and suppress player light on corrupted player fog', () => {
    const createdStaticHandles: RecordingCtxHandle[] = [];
    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement(tag: string) {
        if (tag !== 'canvas') {
          throw new Error(`unexpected tag ${tag}`);
        }
        const handle = createRecordingCtx(1024, 1024);
        createdStaticHandles.push(handle);
        let w = 0;
        let h = 0;
        return {
          get width() {
            return w;
          },
          set width(v: number) {
            w = v;
            (handle.ctx.canvas as { width: number }).width = v;
          },
          get height() {
            return h;
          },
          set height(v: number) {
            h = v;
            (handle.ctx.canvas as { height: number }).height = v;
          },
          getContext(type: string) {
            return type === '2d' ? handle.ctx : null;
          },
        };
      },
    };

    try {
      const makeView = (targetFog: FogState, playerFog: FogState = 'visible', playerX = 1, playerY = 1): DungeonRenderView => {
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < 5; y += 1) {
          for (let x = 0; x < 5; x += 1) {
            if (x === 2 && y === 2) {
              cells.push(makeCell(2, 2, { walkable: true, fog: targetFog, marker: 'vault', hasLantern: false }));
            } else if (x === playerX && y === playerY) {
              cells.push(makeCell(x, y, { walkable: true, fog: playerFog, marker: 'none' }));
            } else {
              cells.push(makeCell(x, y, { walkable: true, fog: 'hidden', marker: 'none' }));
            }
          }
        }
        return {
          floor: 1,
          width: 5,
          height: 5,
          cells,
          playerX,
          playerY,
        };
      };

      // Reference: fresh render with targetFog = 'hidden'
      disposeTileCaches();
      createdStaticHandles.length = 0;
      const refMain = createRecordingCtx(320, 240);
      drawDungeonViewport(refMain.ctx, makeView('hidden'), 320, 240, 0.5);
      // Find static cache handle (the one with fillRects/paints on the large padded dungeon canvas)
      const refStaticOps = createdStaticHandles
        .filter((h) => h.ops.length > 0 && h.fillRects.some((r) => (r.rect?.w ?? 0) >= 320))
        .map((h) => [...h.ops]);
      expect(refStaticOps.length).toBeGreaterThan(0);

      // Reference Frame 3 -> Frame 4 ('visible' -> 'hidden') incremental erase slice for exact parity
      disposeTileCaches();
      createdStaticHandles.length = 0;
      const refEraseMain = createRecordingCtx(320, 240);
      drawDungeonViewport(refEraseMain.ctx, makeView('visible'), 320, 240, 0.5);
      const refEraseStaticHandle = createdStaticHandles.find(
        (h) => h.ops.length > 0 && h.fillRects.some((r) => (r.rect?.w ?? 0) >= 320),
      );
      expect(refEraseStaticHandle).toBeDefined();
      if (refEraseStaticHandle === undefined) return;
      const refEraseStart = refEraseStaticHandle.ops.length;
      drawDungeonViewport(refEraseMain.ctx, makeView('hidden'), 320, 240, 0.6);
      const refEraseSlice = refEraseStaticHandle.ops.slice(refEraseStart);
      expect(refEraseSlice.some((op) => op.startsWith('clearRect:') || op.startsWith('fillRect:'))).toBe(true);

      // Test bogus -> hidden (must NEVER bake visible tile ops into static cache on Frame 1!)
      for (const badFog of [undefined, null, 'bogus', 123] as const) {
        disposeTileCaches();
        createdStaticHandles.length = 0;
        const main1 = createRecordingCtx(320, 240);
        drawDungeonViewport(main1.ctx, makeView(badFog as unknown as FogState), 320, 240, 0.5);
        const badStaticOps = createdStaticHandles
          .filter((h) => h.ops.length > 0 && h.fillRects.some((r) => (r.rect?.w ?? 0) >= 320))
          .map((h) => [...h.ops]);
        expect(
          badStaticOps,
          `Frame 1 static cache for fog=${String(badFog)} must match hidden (0 ghosted tile ops)`,
        ).toEqual(refStaticOps);

        // Frame 2: transition bogus -> real 'hidden': 0 extra static redraw needed because already hidden
        const staticHandle = createdStaticHandles.find(
          (h) => h.ops.length > 0 && h.fillRects.some((r) => (r.rect?.w ?? 0) >= 320),
        );
        expect(staticHandle).toBeDefined();
        if (staticHandle === undefined) return;
        const opsBeforeHidden = staticHandle.ops.length;
        drawDungeonViewport(main1.ctx, makeView('hidden'), 320, 240, 0.6);
        expect(staticHandle.ops.length).toBe(opsBeforeHidden);

        // Frame 3: transition 'hidden' -> 'visible' -> incremental patch paints (2, 2)
        drawDungeonViewport(main1.ctx, makeView('visible'), 320, 240, 0.7);
        expect(staticHandle.ops.length).toBeGreaterThan(opsBeforeHidden);

        // Frame 4: transition 'visible' -> bogus -> incremental patch MUST emit the exact same erase slice as 'visible' -> 'hidden'
        const opsBeforeErase = staticHandle.ops.length;
        drawDungeonViewport(main1.ctx, makeView(badFog as unknown as FogState), 320, 240, 0.8);
        const eraseSlice = staticHandle.ops.slice(opsBeforeErase);
        expect(
          eraseSlice,
          `Frame 4 visible -> ${String(badFog)} must match visible -> hidden incremental erase bit-for-bit`,
        ).toEqual(refEraseSlice);
      }

      // Player light check: player standing on non-canonical fog cell suppresses player light pool
      disposeTileCaches();
      const hiddenPlayerView = makeView('hidden', 'hidden', 1, 1);
      const badPlayerView = makeView('hidden', 'bogus' as FogState, 1, 1);
      // Include one visible neighbor so Pass 3 clip pass would draw player light if showPlayerLight were true
      const withVisNeighbor = (v: DungeonRenderView): DungeonRenderView => ({
        ...v,
        cells: v.cells.map((c) => (c.x === 2 && c.y === 1 ? { ...c, fog: 'visible' } : c)),
      });
      const recHiddenPlayer = createRecordingCtx(320, 240);
      drawDungeonViewport(recHiddenPlayer.ctx, withVisNeighbor(hiddenPlayerView), 320, 240, 0.5);
      disposeTileCaches();
      const recBadPlayer = createRecordingCtx(320, 240);
      drawDungeonViewport(recBadPlayer.ctx, withVisNeighbor(badPlayerView), 320, 240, 0.5);
      expect(
        recBadPlayer.ops,
        'player on non-canonical fog cell must match hidden player (showPlayerLight = false)',
      ).toEqual(recHiddenPlayer.ops);
    } finally {
      disposeTileCaches();
      (globalThis as { document?: unknown }).document = origDocument;
    }
  });
});

// =============================================================================
// 3. [WORLD-AUD-34.4][P1] Standalone 2F Mist, 3F Seal Court & 5F Bell Resonance
//    Last-Wins Dedup on Duplicate Coordinates
// =============================================================================

describe('[WORLD-AUD-34.4][P1] Standalone 2F Mist, 3F Seal Court, and 5F Bell Resonance enforce last-wins dedup on visibleWalkableCells', () => {
  it('3a. Standalone 2F drawSteleCloisterMistDriftOverlay suppresses [visible, hidden/explored/wall/throwing/non-focal/-0/fractional] duplicate coords', () => {
    const theme2 = FLOOR_THEMES[2];
    const run2f = (
      cells: readonly DungeonRenderCell[],
      playerX?: number,
      playerY?: number,
      braziers?: readonly SteleBrazierRenderItem[],
    ): { readonly totalDraws: number; readonly allClipRects: RecordedRect[] } => {
      let totalDraws = 0;
      const allClipRects: RecordedRect[] = [];
      for (const sampleT of MIST_SAMPLE_TIMES) {
        const rec = createRecordingCtx(480, 360);
        expect(() =>
          drawSteleCloisterMistDriftOverlay(
            rec.ctx,
            cells,
            0,
            0,
            TILE_SIZE,
            theme2,
            sampleT,
            playerX,
            playerY,
            480,
            360,
            braziers,
          ),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toHaveLength(0);
        totalDraws += rec.fills.length + rec.strokes.length;
        for (const group of rec.clips) {
          allClipRects.push(...group);
        }
      }
      return { totalDraws, allClipRects };
    };

    const focalCell = makeCell(2, 2, { fog: 'visible', marker: 'sanctuary' });
    const baseFocal = run2f([focalCell]);
    expect(baseFocal.totalDraws, 'baseline 2F standalone focal must emit mist').toBeGreaterThan(0);

    const throwingFog = {
      x: 2,
      y: 2,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-2f-standalone-fog');
      },
      marker: 'sanctuary',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const suppressCases: readonly { readonly label: string; readonly cells: readonly DungeonRenderCell[]; readonly px?: number; readonly py?: number; readonly braziers?: readonly SteleBrazierRenderItem[] }[] = [
      { label: 'focal [visible, hidden]', cells: [focalCell, makeCell(2, 2, { fog: 'hidden', marker: 'sanctuary' })] },
      { label: 'focal [visible, explored]', cells: [focalCell, makeCell(2, 2, { fog: 'explored', marker: 'sanctuary' })] },
      { label: 'focal [visible, wall]', cells: [focalCell, makeCell(2, 2, { walkable: false, fog: 'visible', marker: 'sanctuary' })] },
      { label: 'focal [visible, throwing fog]', cells: [focalCell, throwingFog] },
      { label: 'focal [visible sanctuary, visible plain non-lattice]', cells: [focalCell, makeCell(2, 2, { fog: 'visible', marker: 'none' })] },
      { label: 'exact fractional [visible@2.2, hidden@2.2]', cells: [makeCell(2.2, 2, { marker: 'sanctuary' }), makeCell(2.2, 2, { fog: 'hidden' })] },
      { label: 'exact fractional zombie [2.2 sanctuary -> 2.2 hidden -> 2.2 plain]', cells: [makeCell(2.2, 2, { marker: 'sanctuary' }), makeCell(2.2, 2, { fog: 'hidden' }), makeCell(2.2, 2, { marker: 'none' })] },
      { label: '-0/+0 lattice [visible(-0,0), hidden(0,-0)]', cells: [makeCell(-0, 0, { fog: 'visible' }), makeCell(0, -0, { fog: 'hidden' })] },
      { label: 'player [visible, hidden]', cells: [makeCell(2, 2), makeCell(2, 2, { fog: 'hidden' })], px: 2, py: 2 },
      { label: 'unlit brazier [visible, hidden]', cells: [makeCell(2, 2), makeCell(2, 2, { fog: 'hidden' })], braziers: [{ x: 2, y: 2, state: 'unlit', turnsRemaining: 0 }] },
    ];

    for (const tc of suppressCases) {
      expect(
        run2f(tc.cells, tc.px, tc.py, tc.braziers).totalDraws,
        `2F standalone ${tc.label} must emit 0 mist draws`,
      ).toBe(0);
    }

    // [R62.1] Distinct fractional sibling [visible@2.2, hidden@1.9] must preserve (2.2, 2)
    expect(
      run2f([makeCell(2.2, 2, { marker: 'sanctuary' }), makeCell(1.9, 2, { fog: 'hidden' })]).totalDraws,
      '2F standalone distinct fractional sibling [visible@2.2, hidden@1.9] must preserve (2.2, 2)',
    ).toBeGreaterThan(0);

    // Reversed [hidden, visible] matches baseline
    expect(run2f([makeCell(2, 2, { fog: 'hidden', marker: 'sanctuary' }), focalCell]).totalDraws).toBe(
      baseFocal.totalDraws,
    );

    // Sibling visible non-lattice (1, 1) + [visible(2, 2, sanctuary), hidden(2, 2)] -> 0 draws and (2, 2) never clipped
    const withSib = run2f([makeCell(1, 1), focalCell, makeCell(2, 2, { fog: 'hidden' })]);
    expect(withSib.totalDraws).toBe(0);
    expect(rectCoversTile(withSib.allClipRects, 2, 2, 0, 0, TILE_SIZE)).toBe(false);

    // Sparse array hole + hidden override survives without throwing and emits 0
    const sparseCells: DungeonRenderCell[] = [focalCell];
    sparseCells.length = 3;
    sparseCells[2] = makeCell(2, 2, { fog: 'hidden' });
    expect(run2f(sparseCells).totalDraws).toBe(0);
  });

  it('3b. Standalone 3F drawSealCourtAmbientOverlay suppresses [visible, hidden/explored/wall/throwing/boss/-0/fractional] duplicate coords across landmarks, player, plinths, and patrol lanterns', () => {
    const theme3 = FLOOR_THEMES[3];
    const run3f = (
      cells: readonly DungeonRenderCell[],
      playerX?: number,
      playerY?: number,
      patrolLanterns?: readonly PatrolLanternRenderItem[],
    ): { readonly totalDraws: number; readonly allClipRects: RecordedRect[] } => {
      const rec = createRecordingCtx(480, 360);
      expect(() =>
        drawSealCourtAmbientOverlay(
          rec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          theme3,
          0.9,
          playerX,
          playerY,
          480,
          360,
          patrolLanterns,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      const allClipRects: RecordedRect[] = [];
      for (const group of rec.clips) {
        allClipRects.push(...group);
      }
      return { totalDraws: rec.fills.length + rec.strokes.length, allClipRects };
    };

    const altarCell = makeCell(2, 1, { fog: 'visible', marker: 'altar' }); // odd parity (not a plinth)
    const baseAltar = run3f([altarCell]);
    expect(baseAltar.totalDraws, 'baseline 3F standalone altar must emit rune + embers').toBeGreaterThan(0);

    const throwingFog3f = {
      x: 2,
      y: 1,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-3f-standalone-fog');
      },
      marker: 'altar',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const suppressCases: readonly {
      readonly label: string;
      readonly cells: readonly DungeonRenderCell[];
      readonly px?: number;
      readonly py?: number;
      readonly lanterns?: readonly PatrolLanternRenderItem[];
    }[] = [
      { label: 'altar [visible, hidden]', cells: [altarCell, makeCell(2, 1, { fog: 'hidden', marker: 'altar' })] },
      { label: 'altar [visible, explored]', cells: [altarCell, makeCell(2, 1, { fog: 'explored', marker: 'altar' })] },
      { label: 'altar [visible, wall]', cells: [altarCell, makeCell(2, 1, { walkable: false, fog: 'visible', marker: 'altar' })] },
      { label: 'altar [visible, throwing fog]', cells: [altarCell, throwingFog3f] },
      { label: 'altar [visible altar, visible boss]', cells: [altarCell, makeCell(2, 1, { fog: 'visible', marker: 'boss' })] },
      { label: 'altar [visible altar, visible plain odd-parity]', cells: [altarCell, makeCell(2, 1, { fog: 'visible', marker: 'none' })] },
      { label: 'exact fractional [visible@2.2, hidden@2.2]', cells: [makeCell(2.2, 1, { marker: 'altar' }), makeCell(2.2, 1, { fog: 'hidden' })] },
      { label: 'exact fractional zombie [2.2 altar -> 2.2 hidden -> 2.2 boss]', cells: [makeCell(2.2, 1, { marker: 'altar' }), makeCell(2.2, 1, { fog: 'hidden' }), makeCell(2.2, 1, { marker: 'boss' })] },
      { label: '-0/+0 [visible(-0,0) altar, hidden(0,-0)]', cells: [makeCell(-0, 0, { marker: 'altar' }), makeCell(0, -0, { fog: 'hidden' })] },
      { label: 'player [visible, hidden]', cells: [makeCell(2, 1), makeCell(2, 1, { fog: 'hidden' })], px: 2, py: 1 },
      {
        label: 'patrol lantern on hidden dup host [visible(2,2), hidden(2,2)] must not leak onto visible flank (3,2)',
        cells: [
          makeCell(2, 2, { fog: 'visible' }),
          makeCell(2, 2, { fog: 'hidden' }),
          makeCell(3, 2, { fog: 'visible', marker: 'none' }), // odd parity (3+2=5), only emits if patrol lantern at (2,2) leaked!
        ],
        lanterns: [{ x: 2, y: 2, lightRadius: 3 }],
      },
      {
        label: 'patrol lantern on visible (3,2) must not emit on hidden dup flank [visible(2,1), hidden(2,1)]',
        cells: [
          makeCell(3, 1, { fog: 'visible', marker: 'none' }),
          makeCell(2, 1, { fog: 'visible', marker: 'none' }),
          makeCell(2, 1, { fog: 'hidden', marker: 'none' }),
        ],
        lanterns: [{ x: 3, y: 1, lightRadius: 3 }],
      },
    ];

    for (const tc of suppressCases) {
      expect(
        run3f(tc.cells, tc.px, tc.py, tc.lanterns).totalDraws,
        `3F standalone ${tc.label} must emit 0 draws`,
      ).toBe(0);
    }

    // [R62.1] Distinct fractional sibling [visible@2.2, hidden@1.9] must preserve (2.2, 1)
    expect(
      run3f([makeCell(2.2, 1, { marker: 'altar' }), makeCell(1.9, 1, { fog: 'hidden' })]).totalDraws,
      '3F standalone distinct fractional sibling [visible@2.2, hidden@1.9] must preserve (2.2, 1)',
    ).toBeGreaterThan(0);

    // Verify control for patrol lantern host: when (2, 2) IS visible, flank (3, 2) DOES emit!
    expect(
      run3f(
        [makeCell(2, 2, { fog: 'visible' }), makeCell(3, 2, { fog: 'visible', marker: 'none' })],
        undefined,
        undefined,
        [{ x: 2, y: 2, lightRadius: 3 }],
      ).totalDraws,
      '3F control: visible patrol lantern at (2,2) lights visible flank (3,2)',
    ).toBeGreaterThan(0);

    // Reversed [hidden, visible] matches baseline
    expect(run3f([makeCell(2, 1, { fog: 'hidden', marker: 'altar' }), altarCell]).totalDraws).toBe(
      baseAltar.totalDraws,
    );

    // Throwing getter in allCells during collectSealCourtVisiblePatrolLanterns survives without throwing
    const throwingAllCell = {
      x: 2,
      y: 2,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-3f-allcells-fog');
      },
      marker: 'none',
      hasLantern: false,
    } as unknown as DungeonRenderCell;
    const recHostileAll = createRecordingCtx(480, 360);
    expect(() =>
      drawSealCourtAmbientOverlay(
        recHostileAll.ctx,
        [makeCell(3, 2, { fog: 'visible', marker: 'none' })],
        0,
        0,
        TILE_SIZE,
        theme3,
        0.9,
        undefined,
        undefined,
        480,
        360,
        [{ x: 2, y: 2, lightRadius: 3 }],
        null,
        0,
        0,
        null,
        [makeCell(2, 2, { fog: 'visible' }), throwingAllCell],
      ),
    ).not.toThrow();
    expect(recHostileAll.fills.length + recHostileAll.strokes.length).toBe(0);
  });

  it('3c. Standalone 5F drawBellGalleryResonanceOverlay suppresses [visible, hidden/explored/wall/throwing/non-focal/-0/fractional] duplicate coords', () => {
    const theme5 = FLOOR_THEMES[5];
    const run5f = (
      cells: readonly DungeonRenderCell[],
      playerX?: number,
      playerY?: number,
    ): { readonly strokes: number; readonly allClipRects: RecordedRect[] } => {
      const rec = createRecordingCtx(480, 360);
      expect(() =>
        drawBellGalleryResonanceOverlay(
          rec.ctx,
          cells,
          0,
          0,
          TILE_SIZE,
          theme5,
          0.9,
          playerX,
          playerY,
          480,
          360,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      const allClipRects: RecordedRect[] = [];
      for (const group of rec.clips) {
        allClipRects.push(...group);
      }
      return { strokes: rec.strokes.length, allClipRects };
    };

    const bossCell = makeCell(2, 2, { fog: 'visible', marker: 'boss' });
    const baseBoss = run5f([bossCell]);
    expect(baseBoss.strokes, 'baseline 5F standalone boss must emit resonance strokes').toBeGreaterThan(0);

    const throwingFog5f = {
      x: 2,
      y: 2,
      walkable: true,
      get fog(): FogState {
        throw new Error('boom-5f-standalone-fog');
      },
      marker: 'boss',
      hasLantern: false,
    } as unknown as DungeonRenderCell;

    const suppressCases: readonly {
      readonly label: string;
      readonly cells: readonly DungeonRenderCell[];
      readonly px?: number;
      readonly py?: number;
    }[] = [
      { label: 'boss [visible, hidden]', cells: [bossCell, makeCell(2, 2, { fog: 'hidden', marker: 'boss' })] },
      { label: 'boss [visible, explored]', cells: [bossCell, makeCell(2, 2, { fog: 'explored', marker: 'boss' })] },
      { label: 'boss [visible, wall]', cells: [bossCell, makeCell(2, 2, { walkable: false, fog: 'visible', marker: 'boss' })] },
      { label: 'boss [visible, throwing fog]', cells: [bossCell, throwingFog5f] },
      { label: 'boss [visible boss, visible plain]', cells: [bossCell, makeCell(2, 2, { fog: 'visible', marker: 'none' })] },
      { label: 'exact fractional [visible@2.2, hidden@2.2]', cells: [makeCell(2.2, 2, { marker: 'boss' }), makeCell(2.2, 2, { fog: 'hidden' })] },
      { label: 'exact fractional zombie [2.2 boss -> 2.2 hidden -> 2.2 plain]', cells: [makeCell(2.2, 2, { marker: 'boss' }), makeCell(2.2, 2, { fog: 'hidden' }), makeCell(2.2, 2, { marker: 'none' })] },
      { label: '-0/+0 [visible(-0,0) boss, hidden(0,-0)]', cells: [makeCell(-0, 0, { marker: 'boss' }), makeCell(0, -0, { fog: 'hidden' })] },
      { label: 'player [visible, hidden]', cells: [makeCell(2, 2), makeCell(2, 2, { fog: 'hidden' })], px: 2, py: 2 },
    ];

    for (const tc of suppressCases) {
      expect(
        run5f(tc.cells, tc.px, tc.py).strokes,
        `5F standalone ${tc.label} must emit 0 strokes`,
      ).toBe(0);
    }

    // [R62.1] Distinct fractional sibling [visible@2.2, hidden@1.9] must preserve (2.2, 2)
    expect(
      run5f([makeCell(2.2, 2, { marker: 'boss' }), makeCell(1.9, 2, { fog: 'hidden' })]).strokes,
      '5F standalone distinct fractional sibling [visible@2.2, hidden@1.9] must preserve (2.2, 2)',
    ).toBeGreaterThan(0);

    // Reversed [hidden, visible] matches baseline
    expect(run5f([makeCell(2, 2, { fog: 'hidden', marker: 'boss' }), bossCell]).strokes).toBe(
      baseBoss.strokes,
    );

    // Valid sibling (1, 2) + [visible(2, 2, boss), hidden(2, 2)] -> 0 strokes and (2, 2) never clipped
    const withSib = run5f([makeCell(1, 2), bossCell, makeCell(2, 2, { fog: 'hidden' })]);
    expect(withSib.strokes).toBe(0);
    expect(rectCoversTile(withSib.allClipRects, 2, 2, 0, 0, TILE_SIZE)).toBe(false);
  });

  it('3d. [R2 P1 #2] standalone 2F Mist & 5F Bell Resonance propagate dedupXY into coord/compaction helpers (0 TOCTOU double-read & 0 hidden-tile FoW leak)', () => {
    // 1. 2F Mist player & unlit-brazier lookup: toctouCell snapshots at (2, 2) while (1, 2) is suppressed hidden
    {
      let xReads = 0;
      const toctouCell: DungeonRenderCell = {
        get x(): number {
          xReads += 1;
          return xReads === 1 ? 2 : 1;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const rec = createRecordingCtx(400, 400);
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [toctouCell, makeCell(1, 2, { fog: 'visible' }), makeCell(1, 2, { fog: 'hidden' })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[2],
        0.8,
        1,
        2,
        400,
        400,
        [{ x: 1, y: 2, state: 'unlit', turnsRemaining: 0, lightRadius: 5 }],
      );
      expect(xReads, '2F standalone player/brazier coord helper must never re-read cell.x').toBe(1);
      expect(rec.strokes.length, '2F suppressed hidden tile (1, 2) must emit 0 mist draws').toBe(0);
    }

    // 2. 5F Bell Resonance player lookup: toctouCell snapshots at (2, 2) while (1, 2) is suppressed hidden
    {
      let xReads = 0;
      const toctouCell: DungeonRenderCell = {
        get x(): number {
          xReads += 1;
          return xReads === 1 ? 2 : 1;
        },
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const rec = createRecordingCtx(400, 400);
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        [toctouCell, makeCell(1, 2, { fog: 'visible' }), makeCell(1, 2, { fog: 'hidden' })],
        0,
        0,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.72,
        1,
        2,
        400,
        400,
      );
      expect(xReads, '5F standalone player coord helper must never re-read cell.x').toBe(1);
      expect(rec.strokes.length, '5F suppressed hidden tile (1, 2) must emit 0 resonance strokes').toBe(0);
    }

    // 3. 5F off-screen backfill compaction: toctouFar snapshots at far (10, 5) and flips to 18 on read #2 ->
    //    must NEVER falsely confirm unreachable off-screen bosses at (19, 4)/(19, 5)/(19, 6)!
    {
      const ts = 24;
      const vpW = 19 * ts; // x=19 is strictly off-screen right!
      const vpH = 12 * ts;
      let farReads = 0;
      const toctouFar: DungeonRenderCell = {
        get x(): number {
          farReads += 1;
          return farReads === 1 ? 10 : 18;
        },
        y: 5,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      const rec = createRecordingCtx(400, 400);
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        [
          toctouFar,
          makeCell(19, 4, { marker: 'boss' }),
          makeCell(19, 5, { marker: 'boss' }),
          makeCell(19, 6, { marker: 'boss' }),
        ],
        0,
        0,
        ts,
        FLOOR_THEMES[5],
        0.72,
        undefined,
        undefined,
        vpW,
        vpH,
      );
      expect(farReads, '5F compaction helper must read toctouFar.x strictly once via dedupXY').toBe(1);
      expect(rec.strokes.length, 'unreachable off-screen bosses at x=19 must emit 0 strokes').toBe(0);
    }
  });
});

// =============================================================================
// 4. @mon-core [R133-6][P2] Cross-Realm Own-Property Map.prototype.get/values &
//    Symbol.toStringTag Spoof Fail-Closed
// =============================================================================

describe('@mon-core [R133-6][P2] Cross-realm own-property Map.prototype.get/values and toStringTag spoofs fail closed', () => {
  it('4a. isValidLookupMap rejects cross-realm own-property get & toStringTag-overridden Map.prototype spoofs, restoring drawCorrodeTideOverlay allCells fallback while preserving valid lookups', () => {
    // 4F doorway shoreline fixture: flooded walkable tile (1, 1) with walls at (0, 1) & (2, 1)
    // and room floor at (1, 2) + (0, 2) + (2, 2) so doorway threshold / connected shoreline edges
    // ONLY emit full ops when cellLookup OR allCells supplies neighbor topology!
    const gridW = 3;
    const gridH = 3;
    const allCells: DungeonRenderCell[] = [
      makeCell(0, 0, { walkable: false, fog: 'visible' }),
      makeCell(1, 0, { walkable: true, fog: 'visible', isCorridor: true }),
      makeCell(2, 0, { walkable: false, fog: 'visible' }),
      makeCell(0, 1, { walkable: false, fog: 'visible' }),
      makeCell(1, 1, { walkable: true, fog: 'visible', isCorridor: true }),
      makeCell(2, 1, { walkable: false, fog: 'visible' }),
      makeCell(0, 2, { walkable: true, fog: 'visible', isCorridor: false }),
      makeCell(1, 2, { walkable: true, fog: 'visible', isCorridor: false }),
      makeCell(2, 2, { walkable: true, fog: 'visible', isCorridor: false }),
    ];
    const entries: Array<readonly [string, DungeonRenderCell]> = allCells.map((c) => [`${c.x},${c.y}`, c]);
    const floodedMask = [
      false, true, false,
      false, true, false,
      true, true, true,
    ];
    const tide: CorrodeTideRenderState = {
      phase: 'surge',
      floodedMask,
    };
    const visSlice = [allCells[4] as DungeonRenderCell]; // single tile (1, 1) needs neighbor lookup!

    const runTide = (
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      fallbackAll: readonly DungeonRenderCell[] | null,
    ): RecordingCtxHandle => {
      const rec = createRecordingCtx(320, 240);
      expect(() =>
        drawCorrodeTideOverlay(
          rec.ctx,
          tide,
          gridW,
          gridH,
          visSlice,
          0,
          0,
          TILE_SIZE,
          FLOOR_THEMES[4],
          0.6,
          null,
          lookup,
          fallbackAll,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toHaveLength(0);
      return rec;
    };

    const refAllCells = runTide(null, allCells);
    const controlNoTopology = runTide(null, null);
    expect(refAllCells.ops.length).toBeGreaterThan(0);
    expect(
      refAllCells.ops,
      '4F tide fixture must differ when neighbor topology is missing vs present',
    ).not.toEqual(controlNoTopology.ops);

    const crossRealm = vm.runInNewContext(`
      ({
        mapProto: Map.prototype,
        makeMap: (list) => new Map(list),
      })
    `) as {
      readonly mapProto: ReadonlyMap<string, DungeonRenderCell>;
      readonly makeMap: (list: readonly (readonly [string, DungeonRenderCell])[]) => ReadonlyMap<string, DungeonRenderCell>;
    };
    const crossMap = crossRealm.makeMap(entries);
    const sameRealmMap = new Map<string, DungeonRenderCell>(entries);

    // Valid lookups MUST PASS even when allCells = null
    const customLookup = {
      get: (k: string) => sameRealmMap.get(k),
      values: () => sameRealmMap.values(),
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;
    const boundLookup = {
      get: sameRealmMap.get.bind(sameRealmMap),
      values: sameRealmMap.values.bind(sameRealmMap),
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;

    for (const [label, validLookup] of [
      ['genuine cross-realm Map', crossMap],
      ['custom JS { get, values }', customLookup],
      ['bound realMap.get.bind(realMap)', boundLookup],
    ] as const) {
      const rec = runTide(validLookup, null);
      expect(rec.ops, `${label} must pass isValidLookupMap`).toEqual(refAllCells.ops);
    }

    // Spoofed lookups without [[MapData]] MUST FAIL CLOSED so allCells fallback fires!
    const ownPropCrossGet = {
      get: crossRealm.mapProto.get,
    } as unknown as ReadonlyMap<string, DungeonRenderCell>;
    const tagOverrideCrossProto = Object.create(crossRealm.mapProto, {
      [Symbol.toStringTag]: { value: 'NotAMap', configurable: true },
    }) as ReadonlyMap<string, DungeonRenderCell>;

    for (const [label, spoof] of [
      ['{ get: crossRealmMapProto.get }', ownPropCrossGet],
      ['Object.create(crossRealmMapProto, { [Symbol.toStringTag]: NotAMap })', tagOverrideCrossProto],
    ] as const) {
      const rec = runTide(spoof, allCells);
      expect(
        rec.ops,
        `${label} must fail closed in isValidLookupMap and fall back to allCells`,
      ).toEqual(refAllCells.ops);
    }
  });

  it('4b. resolveSafeIterableLookupMap rejects cross-realm own-property values & toStringTag-overridden Map.prototype spoofs, preserving 2F/5F apron fallback while accepting valid lookups', () => {
    const onScreen = makeCell(18, 5, { marker: 'none' });
    const visOff2f = makeCell(19, 5, { fog: 'visible', marker: 'sanctuary' });
    const visOff5f = makeCell(19, 5, { fog: 'visible', marker: 'boss' });
    const allCells2f = [onScreen, visOff2f];
    const allCells5f = [onScreen, visOff5f];

    const entries2f: Array<readonly [string, DungeonRenderCell]> = [
      ['18,5', onScreen],
      ['19,5', visOff2f],
    ];
    const entries5f: Array<readonly [string, DungeonRenderCell]> = [
      ['18,5', onScreen],
      ['19,5', visOff5f],
    ];

    const crossRealm = vm.runInNewContext(`
      ({
        mapProto: Map.prototype,
        makeMap: (list) => new Map(list),
      })
    `) as {
      readonly mapProto: ReadonlyMap<string, DungeonRenderCell>;
      readonly makeMap: (list: readonly (readonly [string, DungeonRenderCell])[]) => ReadonlyMap<string, DungeonRenderCell>;
    };

    const crossMap2f = crossRealm.makeMap(entries2f);
    const crossMap5f = crossRealm.makeMap(entries5f);
    const localMap2f = new Map(entries2f);
    const localMap5f = new Map(entries5f);

    const run2f = (
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      fallbackAll: readonly DungeonRenderCell[] | null,
    ): readonly string[] => {
      const rec = createRecordingCtx(VP_W, VP_H);
      drawSteleCloisterMistDriftOverlay(
        rec.ctx,
        [onScreen],
        -288,
        -24,
        TILE_SIZE,
        FLOOR_THEMES[2],
        0.9,
        undefined,
        undefined,
        VP_W,
        VP_H,
        undefined,
        null,
        0,
        0,
        lookup,
        fallbackAll,
      );
      expect(rec.getSaveDepth()).toBe(0);
      return rec.ops;
    };

    const run5f = (
      lookup: ReadonlyMap<string, DungeonRenderCell> | null,
      fallbackAll: readonly DungeonRenderCell[] | null,
    ): readonly string[] => {
      const rec = createRecordingCtx(VP_W, VP_H);
      drawBellGalleryResonanceOverlay(
        rec.ctx,
        [onScreen],
        -288,
        -24,
        TILE_SIZE,
        FLOOR_THEMES[5],
        0.9,
        undefined,
        undefined,
        VP_W,
        VP_H,
        null,
        0,
        0,
        lookup,
        fallbackAll,
      );
      expect(rec.getSaveDepth()).toBe(0);
      return rec.ops;
    };

    const ref2f = run2f(null, allCells2f);
    const ref5f = run5f(null, allCells5f);
    expect(ref2f.length).toBeGreaterThan(0);
    expect(ref5f.length).toBeGreaterThan(0);

    // Valid iterable lookups PASS with allCells = null
    for (const [label, l2, l5] of [
      ['genuine cross-realm Map', crossMap2f, crossMap5f],
      [
        'bound realMap.get/values',
        { get: localMap2f.get.bind(localMap2f), values: localMap2f.values.bind(localMap2f) } as unknown as ReadonlyMap<string, DungeonRenderCell>,
        { get: localMap5f.get.bind(localMap5f), values: localMap5f.values.bind(localMap5f) } as unknown as ReadonlyMap<string, DungeonRenderCell>,
      ],
      [
        'custom JS { get, values }',
        { get: (k: string) => localMap2f.get(k), values: () => localMap2f.values() } as unknown as ReadonlyMap<string, DungeonRenderCell>,
        { get: (k: string) => localMap5f.get(k), values: () => localMap5f.values() } as unknown as ReadonlyMap<string, DungeonRenderCell>,
      ],
    ] as const) {
      expect(run2f(l2, null), `2F ${label} must pass resolveSafeIterableLookupMap`).toEqual(ref2f);
      expect(run5f(l5, null), `5F ${label} must pass resolveSafeIterableLookupMap`).toEqual(ref5f);
    }

    // Spoofed iterable lookups: valid custom get() (so isValidLookupMap passes) + spoofed cross-realm values!
    // Put a spy counter on get() — if resolveSafeIterableLookupMap rejects the spoof upfront,
    // useCellLookup becomes false, useAllCells becomes true, and get() is NEVER called during apron fallback!
    const makeSpoofs = (): readonly { readonly label: string; readonly make: () => { readonly lookup: ReadonlyMap<string, DungeonRenderCell>; readonly getCalls: () => number } }[] => [
      {
        label: '{ get, values: crossRealmMapProto.values }',
        make: () => {
          let calls = 0;
          const lookup = {
            get: () => {
              calls += 1;
              return undefined;
            },
            values: crossRealm.mapProto.values,
          } as unknown as ReadonlyMap<string, DungeonRenderCell>;
          return { lookup, getCalls: () => calls };
        },
      },
      {
        label: 'Object.create(crossRealmMapProto, { get, [Symbol.toStringTag]: NotAMap })',
        make: () => {
          let calls = 0;
          const lookup = Object.create(crossRealm.mapProto, {
            get: {
              value: () => {
                calls += 1;
                return undefined;
              },
              configurable: true,
            },
            [Symbol.toStringTag]: { value: 'NotAMap', configurable: true },
          }) as ReadonlyMap<string, DungeonRenderCell>;
          return { lookup, getCalls: () => calls };
        },
      },
    ];

    for (const factory of makeSpoofs()) {
      const s2 = factory.make();
      expect(run2f(s2.lookup, allCells2f), `2F ${factory.label} falls back cleanly to allCells`).toEqual(ref2f);
      expect(s2.getCalls(), `2F ${factory.label} must be rejected upfront by resolveSafeIterableLookupMap (0 get calls)`).toBe(0);

      const s5 = factory.make();
      expect(run5f(s5.lookup, allCells5f), `5F ${factory.label} falls back cleanly to allCells`).toEqual(ref5f);
      expect(s5.getCalls(), `5F ${factory.label} must be rejected upfront by resolveSafeIterableLookupMap (0 get calls)`).toBe(0);
    }
  });
});

// =============================================================================
// 5. Static Redlines, Scratch Cleanup & Zero-Per-Frame Allocation Hygiene
// =============================================================================

describe('[WORLD-AUD-34 / R133-6] Static redlines and zero per-frame allocation hygiene', () => {
  it('5a. enforces zero forbidden tokens, zero new Map/Uint8Array in incremental..viewport, and clean releaseTileFloorCache', () => {
    const tilesSrc = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(
        process.cwd(),
        'tests/world-audit-34-and-r133-fog-apron-dedup-crossrealm.test.ts',
      ),
      'utf8',
    );
    const bareAlpha = '.' + ALPHA_PROP;
    const anyTypeRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b');
    const postfixBangRe = /[\w)\]]!\s*[.[,;)]/;
    const tsSuppressRe = new RegExp('@ts-' + '(ignore|expect-error)|eslint-' + 'disable');
    const consoleRe = new RegExp('\\bcons' + 'ole\\.');

    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    for (const [name, src] of [
      ['src/render/tiles.ts', tilesSrc],
      ['tests/world-audit-34-and-r133-fog-apron-dedup-crossrealm.test.ts', testSrc],
    ] as const) {
      expect(src.includes(FORBIDDEN_BLUR), `${name}: zero forbidden blur token`).toBe(false);
      expect(anyTypeRe.test(src), `${name}: zero explicit any`).toBe(false);
      expect(tsSuppressRe.test(src), `${name}: zero ts/eslint suppressions`).toBe(false);
      expect(consoleRe.test(stripComments(src)), `${name}: zero logger calls`).toBe(false);
    }

    expect(testSrc.includes(bareAlpha), 'test file: zero bare alpha property').toBe(false);
    expect(postfixBangRe.test(stripComments(testSrc)), 'test file: zero postfix non-null assertions').toBe(false);

    // Zero new Map / new Uint8Array in tryIncrementalStaticPatch..drawDungeonViewport
    const patchStart = tilesSrc.indexOf('function tryIncrementalStaticPatch(');
    const vpStart = tilesSrc.indexOf('\nexport function drawDungeonViewport(', patchStart);
    expect(patchStart).toBeGreaterThan(-1);
    expect(vpStart).toBeGreaterThan(patchStart);
    const patchSlice = tilesSrc.slice(patchStart, vpStart);
    expect(patchSlice.includes('new Map')).toBe(false);
    expect(patchSlice.includes('new Uint8Array')).toBe(false);

    // releaseTileFloorCache must run cleanly after standalone calls
    releaseTileFloorCache();
  });
});
