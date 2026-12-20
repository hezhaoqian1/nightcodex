import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VIEWPORT, hashVisualSeed } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type FloorNumber,
  type FloorThemePalette,
  type FloorThemeSpec,
} from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawCorridorDepthPass,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Minimal Headless Canvas2D & Offscreen DOM Harness
// =============================================================================

interface RecordedPaintOp {
  readonly op: string;
  readonly style: string;
  readonly geometry: string;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedPaintOp[];
  readonly getOpCount: () => number;
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
  readonly setThrowOnStroke: (enabled: boolean) => void;
}

function createRecordingCtx(opts?: {
  readonly throwOnStroke?: boolean;
  readonly throwOnStrokeAfter?: number;
  readonly throwOnFill?: boolean;
  readonly throwOnFillRect?: boolean;
  readonly throwOnDrawImageAfter?: number;
  readonly throwOnCreateRadialGradient?: boolean;
  readonly throwOnArcWhenLighter?: boolean;
}): RecordingCtxHandle {
  const ops: RecordedPaintOp[] = [];
  let opCount = 0;
  let saveDepth = 0;
  let strokeCalls = 0;
  let drawImageCalls = 0;
  let throwOnStrokeEnabled = opts?.throwOnStroke === true;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;

  interface Frame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalAlpha: number;
    globalCompositeOperation: string;
    tx: number;
    ty: number;
  }
  const stack: Frame[] = [];
  let pathBuf = '';

  const formatStyle = (s: unknown): string => (typeof s === 'string' ? s : 'grad');
  const noop = (): void => {};

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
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
    miterLimit: 10,
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      opCount += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalAlpha,
        globalCompositeOperation,
        tx,
        ty,
      });
    },
    restore(): void {
      saveDepth -= 1;
      opCount += 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    translate(x: number, y: number): void {
      tx += x;
      ty += y;
      opCount += 1;
    },
    scale(): void {
      opCount += 1;
    },
    rotate(): void {
      opCount += 1;
    },
    setTransform: noop,
    resetTransform: noop,
    beginPath(): void {
      pathBuf = '';
      opCount += 1;
    },
    closePath(): void {
      pathBuf += 'Z';
      opCount += 1;
    },
    moveTo(x: number, y: number): void {
      pathBuf += `M${(x + tx).toFixed(1)},${(y + ty).toFixed(1)};`;
      opCount += 1;
    },
    lineTo(x: number, y: number): void {
      pathBuf += `L${(x + tx).toFixed(1)},${(y + ty).toFixed(1)};`;
      opCount += 1;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      pathBuf += `Q${(cpx + tx).toFixed(1)},${(cpy + ty).toFixed(1)},${(x + tx).toFixed(1)},${(y + ty).toFixed(1)};`;
      opCount += 1;
    },
    bezierCurveTo(): void {
      opCount += 1;
    },
    arc(x: number, y: number, r: number): void {
      if (opts?.throwOnArcWhenLighter === true && globalCompositeOperation === 'lighter') {
        throw new Error('simulated ctx.arc failure while lighter');
      }
      pathBuf += `A${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${r.toFixed(1)};`;
      opCount += 1;
    },
    ellipse(): void {
      opCount += 1;
    },
    rect(x: number, y: number, w: number, h: number): void {
      pathBuf += `R${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)};`;
      opCount += 1;
    },
    roundRect(): void {
      opCount += 1;
    },
    clip(): void {
      opCount += 1;
    },
    clearRect(): void {
      opCount += 1;
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      opCount += 1;
      if (opts?.throwOnFillRect === true) {
        throw new Error('simulated ctx.fillRect failure');
      }
      ops.push({
        op: 'fillRect',
        style: formatStyle(fillStyle),
        geometry: `${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      opCount += 1;
      ops.push({
        op: 'strokeRect',
        style: formatStyle(strokeStyle),
        geometry: `${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`,
      });
    },
    fill(): void {
      opCount += 1;
      if (opts?.throwOnFill === true) {
        throw new Error('simulated ctx.fill failure');
      }
      ops.push({ op: 'fill', style: formatStyle(fillStyle), geometry: pathBuf });
    },
    stroke(): void {
      opCount += 1;
      strokeCalls += 1;
      if (
        throwOnStrokeEnabled ||
        (opts?.throwOnStrokeAfter !== undefined && strokeCalls > opts.throwOnStrokeAfter)
      ) {
        throw new Error('simulated ctx.stroke failure');
      }
      ops.push({ op: 'stroke', style: formatStyle(strokeStyle), geometry: pathBuf });
    },
    drawImage(): void {
      opCount += 1;
      drawImageCalls += 1;
      if (opts?.throwOnDrawImageAfter !== undefined && drawImageCalls > opts.throwOnDrawImageAfter) {
        throw new Error('simulated ctx.drawImage failure');
      }
      ops.push({ op: 'drawImage', style: 'canvas', geometry: 'blit' });
    },
    setLineDash: noop,
    fillText: noop,
    strokeText: noop,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => {
      if (opts?.throwOnCreateRadialGradient === true) {
        throw new Error('simulated ctx.createRadialGradient failure');
      }
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    getOpCount: () => opCount,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      opCount = 0;
      strokeCalls = 0;
      drawImageCalls = 0;
    },
    setThrowOnStroke: (enabled: boolean) => {
      throwOnStrokeEnabled = enabled;
    },
  };
}

interface TrackedOffscreenCanvas {
  width: number;
  height: number;
  readonly getRec: () => RecordingCtxHandle | null;
}

interface SpyCanvasDom {
  readonly restore: () => void;
  readonly canvases: TrackedOffscreenCanvas[];
}

function installFakeCanvasDom(): SpyCanvasDom {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: TrackedOffscreenCanvas[] = [];
  const fakeDocument = {
    createElement(tag: string) {
      if (tag !== 'canvas') {
        return {};
      }
      let canvasRec: RecordingCtxHandle | null = null;
      const canvas = {
        width: 0,
        height: 0,
        getContext(kind: string) {
          if (kind !== '2d') return null;
          if (canvasRec === null) {
            canvasRec = createRecordingCtx();
          }
          return canvasRec.ctx;
        },
        getRec: () => canvasRec,
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: fakeDocument,
  });

  return {
    canvases,
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    },
  };
}

/**
 * Builds a compact 9x7 corridor-to-room dungeon view where (3,3) is a horizontal
 * corridor mouth opening eastward into a 4x3 room (x=4..7, y=2..4).
 */
function buildCorridorRoomView(opts: {
  readonly floor: FloorNumber;
  readonly corridorMouthClosed?: boolean;
  readonly irregularGrid?: boolean;
  readonly sparseNulls?: boolean;
  readonly sanctuaryAt?: { readonly x: number; readonly y: number };
  readonly fogOverride?: { readonly x: number; readonly y: number; readonly fog: DungeonRenderCell['fog'] };
  readonly corrodePhase?: CorrodeTideRenderState['phase'];
  readonly patrolLantern?: boolean;
  readonly disableSconce?: boolean;
}): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  const floodedMask = new Array<boolean>(width * height).fill(false);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inCorridor = y === 3 && x >= 1 && x <= 3;
      const inRoom = x >= 4 && x <= 7 && y >= 2 && y <= 4 && !(opts.corridorMouthClosed === true && x === 4 && y === 3);
      const walkable = inCorridor || inRoom;
      const isSanctuary =
        opts.sanctuaryAt !== undefined && opts.sanctuaryAt.x === x && opts.sanctuaryAt.y === y;
      const isFogOverride =
        opts.fogOverride !== undefined && opts.fogOverride.x === x && opts.fogOverride.y === y;
      const fog: DungeonRenderCell['fog'] = isFogOverride
        ? opts.fogOverride!.fog
        : x === 0 || y === 0
          ? 'explored'
          : 'visible';
      cells.push({
        x,
        y,
        walkable,
        fog,
        marker: isSanctuary ? 'sanctuary' : 'none',
        hasLantern: opts.disableSconce === true ? false : x === 2 && y === 2,
        isCorridor: inCorridor ? true : inRoom ? false : undefined,
      });
      if (walkable && (x === 3 || x === 4 || x === 5) && y === 3) {
        floodedMask[y * width + x] = true;
      }
    }
  }

  // Hidden out-of-bounds cell disables validGrid without duplicating any visible walkable cell.
  const irregularSentinel: DungeonRenderCell = {
    x: -1,
    y: -1,
    walkable: false,
    fog: 'hidden',
    marker: 'none',
    hasLantern: false,
  };

  let finalCells: readonly DungeonRenderCell[] = cells;
  if (opts.sparseNulls === true) {
    const withNulls: Array<DungeonRenderCell | null | undefined> = [null, undefined];
    for (let i = 0; i < cells.length; i += 1) {
      withNulls.push(cells[i]!);
      if (i % 11 === 3) {
        withNulls.push(null);
      }
      if (i % 13 === 5) {
        withNulls.push(undefined);
      }
    }
    if (opts.irregularGrid === true) {
      // Trigger validGrid -> false backtrack over preceding sparse null/undefined slots.
      withNulls.push(irregularSentinel);
    }
    finalCells = withNulls as unknown as readonly DungeonRenderCell[];
  } else if (opts.irregularGrid === true) {
    finalCells = [...cells, irregularSentinel];
  }

  return {
    floor: opts.floor,
    width,
    height,
    playerX: 4,
    playerY: 3,
    cells: finalCells,
    ...(opts.corrodePhase !== undefined
      ? { corrodeTide: { phase: opts.corrodePhase, floodedMask } }
      : {}),
    ...(opts.patrolLantern === true ? { patrolLanterns: [{ x: 5, y: 3, lightRadius: 3 }] } : {}),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeTileCaches();
});

// =============================================================================
// [R47-4a] Sparse null / undefined entries in view.cells & direct pass inputs
// =============================================================================

describe('[R47-4a] Defensive null/sparse cell guards across viewport & direct passes', () => {
  it('renders Floors 1-5 drawDungeonViewport cleanly with sparse null/undefined cells across cold, cached, signature-hit, and incremental-patch frames', () => {
    const dom = installFakeCanvasDom();
    try {
      for (const floor of [1, 2, 3, 4, 5] as const) {
        disposeTileCaches();
        const sparseView = buildCorridorRoomView({
          floor,
          sparseNulls: true,
          corrodePhase: floor === 4 ? 'surge' : undefined,
          patrolLantern: floor === 3,
        });
        const cleanView = buildCorridorRoomView({
          floor,
          sparseNulls: false,
          corrodePhase: floor === 4 ? 'surge' : undefined,
          patrolLantern: floor === 3,
        });

        // Cold build on sparse view
        const sparseRec = createRecordingCtx();
        expect(() =>
          drawDungeonViewport(sparseRec.ctx, sparseView, VIEWPORT.width, VIEWPORT.height, 0.4),
        ).not.toThrow();
        expect(sparseRec.getSaveDepth()).toBe(0);

        // Cached steady-state same-ref hit
        expect(() =>
          drawDungeonViewport(sparseRec.ctx, sparseView, VIEWPORT.width, VIEWPORT.height, 0.5),
        ).not.toThrow();
        expect(sparseRec.getSaveDepth()).toBe(0);

        // Cached steady-state new-ref signature hit (runs computeDungeonStaticSignature)
        const sparseClone: DungeonRenderView = { ...sparseView };
        expect(() =>
          drawDungeonViewport(sparseRec.ctx, sparseClone, VIEWPORT.width, VIEWPORT.height, 0.6),
        ).not.toThrow();
        expect(sparseRec.getSaveDepth()).toBe(0);

        // Incremental static patch on single tile fog flip with sparse nulls
        const sparsePatched = buildCorridorRoomView({
          floor,
          sparseNulls: true,
          fogOverride: { x: 6, y: 3, fog: 'explored' },
          corrodePhase: floor === 4 ? 'warning' : undefined,
          patrolLantern: floor === 3,
        });
        expect(() =>
          drawDungeonViewport(sparseRec.ctx, sparsePatched, VIEWPORT.width, VIEWPORT.height, 0.7),
        ).not.toThrow();
        expect(sparseRec.getSaveDepth()).toBe(0);

        // Verify parity against clean non-sparse build
        disposeTileCaches();
        const refA = createRecordingCtx();
        drawDungeonViewport(refA.ctx, cleanView, VIEWPORT.width, VIEWPORT.height, 0.4);
        disposeTileCaches();
        const refB = createRecordingCtx();
        drawDungeonViewport(refB.ctx, sparseView, VIEWPORT.width, VIEWPORT.height, 0.4);
        expect(refB.ops).toEqual(refA.ops);
      }
    } finally {
      dom.restore();
    }
  });

  it('handles sparse null/undefined cells during irregular-grid (!hasValidGrid) backtrack on 3F patrol lanterns and 4F corrodeTide', () => {
    const dom = installFakeCanvasDom();
    try {
      for (const phase of ['calm', 'warning', 'surge'] as const) {
        disposeTileCaches();
        const view = buildCorridorRoomView({
          floor: 4,
          sparseNulls: true,
          irregularGrid: true,
          corrodePhase: phase,
          patrolLantern: true,
        });
        const rec = createRecordingCtx();
        expect(() =>
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.35),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        // Steady-state cached frame on irregular sparse view
        expect(() =>
          drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.45),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
      }
    } finally {
      dom.restore();
    }
  });

  it('handles sparse null/undefined entries in standalone drawCorrodeTideOverlay and drawCorridorDepthPass', () => {
    const view = buildCorridorRoomView({ floor: 4, corrodePhase: 'surge' });
    const walkable = view.cells.filter((c) => c.walkable && c.fog === 'visible');
    const sparseWalkable = [null, undefined, ...walkable, null] as unknown as readonly DungeonRenderCell[];
    const sparseAll = [null, ...view.cells, undefined] as unknown as readonly DungeonRenderCell[];
    const sparseGrid = view.cells.map((c, idx) => (idx % 7 === 0 ? null : c)) as unknown as readonly (
      | DungeonRenderCell
      | undefined
    )[];

    const tideRec = createRecordingCtx();
    expect(() =>
      drawCorrodeTideOverlay(
        tideRec.ctx,
        view.corrodeTide!,
        view.width,
        view.height,
        sparseWalkable,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
        null,
        null,
        sparseAll,
      ),
    ).not.toThrow();
    expect(tideRec.getSaveDepth()).toBe(0);
    expect(tideRec.ops.length).toBeGreaterThan(0);

    const depthRec = createRecordingCtx();
    expect(() =>
      drawCorridorDepthPass(
        depthRec.ctx,
        sparseAll,
        sparseGrid,
        view.width,
        view.height,
        null,
        0,
        0,
        48,
        4,
      ),
    ).not.toThrow();
    expect(depthRec.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// [R47-4b] Module-level scratch strong-reference leak fix in drawCorrodeTideOverlay
// =============================================================================

describe('[R47-4b] Standalone drawCorrodeTideOverlay clears all scratch buffers in finally', () => {
  it('clears SCRATCH_FLOODED_VISIBLE_CELLS, SCRATCH_FLOODED_DOORWAY_MASKS, and SCRATCH_CORRODE_CELL_LOOKUP in drawCorrodeTideOverlay finally block', () => {
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('export function drawCorrodeTideOverlay(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = tilesSrc.indexOf('\n}\n', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = tilesSrc.slice(fnStart, fnEnd + 3);
    const finallyIdx = fnBody.indexOf('finally');
    expect(finallyIdx, 'drawCorrodeTideOverlay must contain a finally cleanup block').toBeGreaterThan(-1);
    const finallyBody = fnBody.slice(finallyIdx);
    expect(finallyBody).toContain('SCRATCH_FLOODED_VISIBLE_CELLS.length = 0');
    expect(finallyBody).toContain('SCRATCH_FLOODED_DOORWAY_MASKS.length = 0');
    expect(finallyBody).toContain('SCRATCH_CORRODE_CELL_LOOKUP.clear()');
  });

  it('recovers cleanly with saveDepth === 0 and zero stale tiles when ctx throws mid-draw across calm/warning/surge', () => {
    const view = buildCorridorRoomView({ floor: 4, corrodePhase: 'calm' });
    const walkable = view.cells.filter((c) => c.walkable && c.fog === 'visible');

    for (const [phase, throwOpts] of [
      ['calm', { throwOnStroke: true }],
      ['warning', { throwOnFill: true }],
      ['warning', { throwOnStroke: true }],
      ['surge', { throwOnFill: true }],
      ['surge', { throwOnStroke: true }],
    ] as const) {
      const throwingRec = createRecordingCtx(throwOpts);
      const tide: CorrodeTideRenderState = {
        phase,
        floodedMask: view.corrodeTide!.floodedMask,
      };
      expect(() =>
        drawCorrodeTideOverlay(
          throwingRec.ctx,
          tide,
          view.width,
          view.height,
          walkable,
          0,
          0,
          48,
          FLOOR_THEMES[4],
          0.3,
          null,
          null,
          view.cells,
        ),
      ).toThrow();
      expect(throwingRec.getSaveDepth(), `saveDepth must unwind to 0 after throw in ${phase}`).toBe(0);

      // Subsequent call with no flooded cells must emit zero draw operations.
      const cleanRec = createRecordingCtx();
      const dryMask = new Array<boolean>(view.width * view.height).fill(false);
      drawCorrodeTideOverlay(
        cleanRec.ctx,
        { phase, floodedMask: dryMask },
        view.width,
        view.height,
        walkable,
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.4,
      );
      expect(cleanRec.getSaveDepth()).toBe(0);
      expect(cleanRec.ops.length).toBe(0);
    }
  });

  it('preserves drawDungeonViewport re-stamping of non-animated room seals strictly above 4F corrodeTide overlay', () => {
    const dom = installFakeCanvasDom();
    try {
      const dryView = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
      });
      const floodedView = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
        corrodePhase: 'surge',
      });
      const floodedNoShrine = buildCorridorRoomView({
        floor: 4,
        corrodePhase: 'surge',
      });

      const dryRec = createRecordingCtx();
      drawDungeonViewport(dryRec.ctx, dryView, VIEWPORT.width, VIEWPORT.height, 0.5);

      disposeTileCaches();
      const floodedShrineRec = createRecordingCtx();
      drawDungeonViewport(floodedShrineRec.ctx, floodedView, VIEWPORT.width, VIEWPORT.height, 0.5);

      disposeTileCaches();
      const floodedPlainRec = createRecordingCtx();
      drawDungeonViewport(floodedPlainRec.ctx, floodedNoShrine, VIEWPORT.width, VIEWPORT.height, 0.5);

      const surgeFillStyle = withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58);
      const surgeRimStyle = withAlpha(FLOOR_THEMES[4].palette.accentBright, 0.82);
      const surgeRippleStyle = FLOOR_THEMES[4].palette.accentBright;
      const sanctuaryRingStyle = withAlpha(PALETTE.jadeBright, 0.48);
      const sanctuaryTickStyle = withAlpha(PALETTE.jadeBright, 0.42);

      // Dry view: non-animated sanctuary seal lives in the static cache only -> zero Pass 2a tide or seal re-stamping on main canvas.
      expect(dryRec.getSaveDepth()).toBe(0);
      expect(dryRec.ops.some((o) => o.style === surgeRippleStyle)).toBe(false);
      expect(dryRec.ops.some((o) => o.op === 'stroke' && o.style === sanctuaryRingStyle)).toBe(false);

      // Flooded plain view: emits surge overlay ops, but zero sanctuary seal strokes.
      expect(floodedPlainRec.getSaveDepth()).toBe(0);
      expect(floodedPlainRec.ops.some((o) => o.op === 'stroke' && o.style === surgeRippleStyle)).toBe(true);
      expect(floodedPlainRec.ops.some((o) => o.op === 'stroke' && o.style === sanctuaryRingStyle)).toBe(false);

      // Flooded shrine view: re-stamped sanctuary seal paint ops appear strictly AFTER the final 4F surge overlay op.
      expect(floodedShrineRec.getSaveDepth()).toBe(0);
      expect(floodedShrineRec.ops.length).toBeGreaterThan(floodedPlainRec.ops.length);

      let lastSurgeFillIdx = -1;
      let lastSurgeRimIdx = -1;
      let lastSurgeRippleIdx = -1;
      let firstSanctuaryRingIdx = -1;
      let firstSanctuaryTickIdx = -1;
      for (let i = 0; i < floodedShrineRec.ops.length; i += 1) {
        const op = floodedShrineRec.ops[i]!;
        if (op.op === 'fill' && op.style === surgeFillStyle) {
          lastSurgeFillIdx = i;
        }
        if (op.op === 'stroke' && op.style === surgeRimStyle) {
          lastSurgeRimIdx = i;
        }
        if (op.op === 'stroke' && op.style === surgeRippleStyle) {
          lastSurgeRippleIdx = i;
        }
        if (firstSanctuaryRingIdx === -1 && op.op === 'stroke' && op.style === sanctuaryRingStyle) {
          firstSanctuaryRingIdx = i;
        }
        if (firstSanctuaryTickIdx === -1 && op.op === 'stroke' && op.style === sanctuaryTickStyle) {
          firstSanctuaryTickIdx = i;
        }
      }

      const finalSurgeOpIdx = Math.max(lastSurgeFillIdx, lastSurgeRimIdx, lastSurgeRippleIdx);
      expect(lastSurgeFillIdx).toBeGreaterThan(-1);
      expect(lastSurgeRimIdx).toBeGreaterThan(lastSurgeFillIdx);
      expect(lastSurgeRippleIdx).toBeGreaterThan(lastSurgeRimIdx);
      expect(firstSanctuaryRingIdx).toBeGreaterThan(finalSurgeOpIdx);
      expect(firstSanctuaryTickIdx).toBeGreaterThan(finalSurgeOpIdx);
    } finally {
      dom.restore();
    }
  });

  it('unwinds saveDepth === 0 after ctx throws inside drawCorridorDepthPass on doorway sill and wall shadow tiles', () => {
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const view = buildCorridorRoomView({ floor });
      const doorwayCell = view.cells.find((c) => c.x === 3 && c.y === 3)!;

      // Throws inside fillLocalLinearGradientRect (north wall cast shadow on doorway tile)
      const shadowThrowRec = createRecordingCtx({ throwOnFillRect: true });
      expect(() =>
        drawCorridorDepthPass(
          shadowThrowRec.ctx,
          [doorwayCell],
          view.cells,
          view.width,
          view.height,
          null,
          0,
          0,
          48,
          floor,
        ),
      ).toThrow();
      expect(shadowThrowRec.getSaveDepth(), `floor ${floor} fillRect throw must unwind to 0`).toBe(0);

      // Throws inside drawDoorwayThresholdSill (stroke across all 5 floors; fill on 1F chamfered sill)
      const strokeThrowRec = createRecordingCtx({ throwOnStroke: true });
      expect(() =>
        drawCorridorDepthPass(
          strokeThrowRec.ctx,
          [doorwayCell],
          view.cells,
          view.width,
          view.height,
          null,
          0,
          0,
          48,
          floor,
        ),
      ).toThrow();
      expect(strokeThrowRec.getSaveDepth(), `floor ${floor} sill stroke throw must unwind to 0`).toBe(0);

      if (floor === 1) {
        const fillThrowRec = createRecordingCtx({ throwOnFill: true });
        expect(() =>
          drawCorridorDepthPass(
            fillThrowRec.ctx,
            [doorwayCell],
            view.cells,
            view.width,
            view.height,
            null,
            0,
            0,
            48,
            floor,
          ),
        ).toThrow();
        expect(fillThrowRec.getSaveDepth(), '1F sill fill throw must unwind to 0').toBe(0);
      }
    }
  });

  it('unwinds saveDepth === 0 and cleans up patrol lantern scratch across drawDungeonViewport throws (Pass 2a tide/seal, Pass 2c patrol beacon, Pass 3 light pools)', () => {
    // Verify outer finally cleans SCRATCH_VISIBLE_PATROL_LANTERNS and restores ctx
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(vpStart).toBeGreaterThan(-1);
    const vpBody = tilesSrc.slice(vpStart);
    const lastFinallyIdx = vpBody.lastIndexOf('finally {');
    expect(lastFinallyIdx, 'drawDungeonViewport must have an outer finally block').toBeGreaterThan(-1);
    const finallyCloseIdx = vpBody.indexOf('}', lastFinallyIdx);
    expect(finallyCloseIdx).toBeGreaterThan(lastFinallyIdx);
    const outerFinallyBody = vpBody.slice(lastFinallyIdx, finallyCloseIdx + 1);
    expect(outerFinallyBody).toContain('SCRATCH_VISIBLE_PATROL_LANTERNS.length = 0');
    expect(outerFinallyBody).toContain('ctx.restore()');

    const dom = installFakeCanvasDom();
    try {
      const floodedShrinePatrolView = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
        corrodePhase: 'surge',
        patrolLantern: true,
      });
      const dryCleanView = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
      });

      // Reference clean dry output
      disposeTileCaches();
      const dryRefRec = createRecordingCtx();
      drawDungeonViewport(dryRefRec.ctx, dryCleanView, VIEWPORT.width, VIEWPORT.height, 0.5);
      expect(dryRefRec.getSaveDepth()).toBe(0);
      const expectedDryOps = [...dryRefRec.ops];

      // Case 1: Throw inside Pass 2a corrodeTide overlay stroke
      disposeTileCaches();
      const tideThrowRec = createRecordingCtx({ throwOnStroke: true });
      expect(() =>
        drawDungeonViewport(tideThrowRec.ctx, floodedShrinePatrolView, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).toThrow();
      expect(tideThrowRec.getSaveDepth()).toBe(0);

      // Case 2: Throw inside Pass 2a flooded sanctuary re-stamp (drawFloorRoomSeal stroke, after 2 surge strokes)
      disposeTileCaches();
      const sealThrowRec = createRecordingCtx({ throwOnStrokeAfter: 2 });
      expect(() =>
        drawDungeonViewport(sealThrowRec.ctx, floodedShrinePatrolView, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).toThrow();
      expect(sealThrowRec.getSaveDepth()).toBe(0);

      // Case 3a: Throw inside Pass 2a-seal (3F drawSealCourtAmbientOverlay Pass A stroke)
      disposeTileCaches();
      const patrolView = buildCorridorRoomView({
        floor: 3,
        patrolLantern: true,
        disableSconce: true,
      });
      const sealAmbientThrowRec = createRecordingCtx({ throwOnStroke: true });
      expect(() =>
        drawDungeonViewport(sealAmbientThrowRec.ctx, patrolView, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).toThrow();
      expect(sealAmbientThrowRec.getSaveDepth()).toBe(0);

      // Case 3b: Throw inside Pass 2c patrol lantern beacon (disable Pass 2b sconce and skip exact
      // Pass 2a-seal stroke count so Pass 2c executes collectVisiblePatrolLanterns ->
      // drawPatrolLanternBeacon circular aura fill before throwing on beacon stroke)
      disposeTileCaches();
      const patrolRefRec = createRecordingCtx();
      drawDungeonViewport(patrolRefRec.ctx, patrolView, VIEWPORT.width, VIEWPORT.height, 0.5);
      expect(patrolRefRec.getSaveDepth()).toBe(0);
      const beaconAuraIdx = patrolRefRec.ops.findIndex(
        (o) =>
          o.op === 'fill' &&
          o.style === PALETTE.amberPrimary &&
          o.geometry.startsWith('A'),
      );
      expect(beaconAuraIdx).toBeGreaterThanOrEqual(0);
      const prePass2cStrokeCount = patrolRefRec.ops
        .slice(0, beaconAuraIdx)
        .filter((o) => o.op === 'stroke').length;

      disposeTileCaches();
      const patrolThrowRec = createRecordingCtx({ throwOnStrokeAfter: prePass2cStrokeCount });
      expect(() =>
        drawDungeonViewport(patrolThrowRec.ctx, patrolView, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).toThrow();
      expect(patrolThrowRec.getSaveDepth()).toBe(0);
      expect(
        patrolThrowRec.ops.some(
          (o) =>
            o.op === 'fill' &&
            o.style === PALETTE.amberPrimary &&
            o.geometry.startsWith('A'),
        ),
        'Case 3 must enter Pass 2c drawPatrolLanternBeacon circular aura fill before throwing on stroke',
      ).toBe(true);

      // Case 4: Throw inside Pass 3 drawLightPoolsForClip (disable Pass 2b sconce so drawImage #1 is static blit,
      // Pass 2c drawPatrolLanternBeacon runs to completion populating SCRATCH_VISIBLE_PATROL_LANTERNS, and
      // drawImage #2 triggers P1-7c radial-gradient fallback whose ctx.arc throws while globalCompositeOperation === 'lighter'
      // inside Pass 3 drawLightPoolsForClip; meanwhile [R87-9] guards createRadialGradient throws cleanly)
      disposeTileCaches();
      const gradFallbackRec = createRecordingCtx({
        throwOnDrawImageAfter: 1,
        throwOnCreateRadialGradient: true,
      });
      expect(() =>
        drawDungeonViewport(gradFallbackRec.ctx, patrolView, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).not.toThrow();
      expect(gradFallbackRec.getSaveDepth()).toBe(0);

      disposeTileCaches();
      const lightThrowRec = createRecordingCtx({
        throwOnDrawImageAfter: 1,
        throwOnArcWhenLighter: true,
      });
      expect(() =>
        drawDungeonViewport(lightThrowRec.ctx, patrolView, VIEWPORT.width, VIEWPORT.height, 0.5),
      ).toThrow('simulated ctx.arc failure while lighter');
      expect(lightThrowRec.getSaveDepth()).toBe(0);
      expect(lightThrowRec.ctx.globalCompositeOperation).toBe('source-over');
      expect(
        lightThrowRec.ops.some(
          (o) =>
            o.op === 'fill' &&
            o.style === PALETTE.amberPrimary &&
            o.geometry.startsWith('A'),
        ),
        'Case 4 must complete Pass 2c drawPatrolLanternBeacon circular aura fill before Pass 3 throws',
      ).toBe(true);
      expect(
        lightThrowRec.ops.some((o) => o.op === 'stroke' && o.style === FLOOR_THEMES[3].palette.wallTrimStrong),
        'Case 4 must complete Pass 2c drawPatrolLanternBeacon strokes before Pass 3 drawLightPoolsForClip throws',
      ).toBe(true);

      // Subsequent dry call recovers cleanly and matches fresh reference render 1:1
      disposeTileCaches();
      const postRecoveryDryRec = createRecordingCtx();
      drawDungeonViewport(postRecoveryDryRec.ctx, dryCleanView, VIEWPORT.width, VIEWPORT.height, 0.5);
      expect(postRecoveryDryRec.getSaveDepth()).toBe(0);
      expect(postRecoveryDryRec.ops).toEqual(expectedDryOps);
    } finally {
      dom.restore();
    }
  });

  it('invalidates cachedStaticDungeon before mutating prevCache so a mid-rebuild throw never reuses a half-cleared cache', () => {
    const dom = installFakeCanvasDom();
    try {
      const viewA = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
        corrodePhase: 'surge',
      });
      // Same 9x7 grid dimensions but different floor (5F) + explored tiles so full-redraw reuses prevCache buffers in place.
      const viewB = buildCorridorRoomView({
        floor: 5,
        corridorMouthClosed: true,
      });

      // Establish reference steady-state ops for viewA
      disposeTileCaches();
      const refRec = createRecordingCtx();
      drawDungeonViewport(refRec.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.5);
      refRec.reset();
      drawDungeonViewport(refRec.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.5);
      const expectedViewAOps = [...refRec.ops];

      const findActiveStaticCanvas = (): TrackedOffscreenCanvas => {
        for (let i = dom.canvases.length - 1; i >= 0; i -= 1) {
          const c = dom.canvases[i]!;
          if (c.width > VIEWPORT.width) {
            return c;
          }
        }
        throw new Error('static dungeon offscreen canvas not found');
      };

      // Scenario A: Full-redraw cache-miss throws mid-draw after clearing prevCache buffers
      disposeTileCaches();
      dom.canvases.length = 0;
      const mainRec = createRecordingCtx();
      drawDungeonViewport(mainRec.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.5);
      const staticCanvasA = findActiveStaticCanvas();
      const staticRecA = staticCanvasA.getRec()!;
      expect(mainRec.getSaveDepth()).toBe(0);
      expect(staticRecA.getSaveDepth()).toBe(0);

      // Inject mid-rebuild throw on offscreen staticCtx during floor-change full redraw
      staticRecA.setThrowOnStroke(true);
      expect(() =>
        drawDungeonViewport(mainRec.ctx, viewB, VIEWPORT.width, VIEWPORT.height, 0.6),
      ).toThrow();
      expect(mainRec.getSaveDepth()).toBe(0);
      expect(staticRecA.getSaveDepth()).toBe(0);

      // Recovery call with previous viewA MUST NOT reuse corrupted prevCache (must perform a full static rebuild!)
      staticRecA.setThrowOnStroke(false);
      for (const c of dom.canvases) {
        c.getRec()?.reset();
      }
      mainRec.reset();
      drawDungeonViewport(mainRec.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.5);
      const recoveryStaticCanvas = findActiveStaticCanvas();
      const recoveryStaticOps = recoveryStaticCanvas.getRec()?.getOpCount() ?? 0;
      expect(recoveryStaticOps, 'recovery after full-redraw throw must rebuild static cache').toBeGreaterThan(0);
      expect(mainRec.getSaveDepth()).toBe(0);
      expect(mainRec.ops).toEqual(expectedViewAOps);

      // Scenario B: Incremental patch throws mid-draw on single-tile fog flip
      const viewAFlipped = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
        fogOverride: { x: 6, y: 3, fog: 'explored' },
        corrodePhase: 'surge',
      });
      const incStaticRec = recoveryStaticCanvas.getRec()!;
      incStaticRec.setThrowOnStroke(true);
      expect(() =>
        drawDungeonViewport(mainRec.ctx, viewAFlipped, VIEWPORT.width, VIEWPORT.height, 0.6),
      ).toThrow();
      expect(mainRec.getSaveDepth()).toBe(0);
      expect(incStaticRec.getSaveDepth()).toBe(0);

      // Recovery call with previous viewA MUST rebuild static cache instead of reusing mutated prevCache
      incStaticRec.setThrowOnStroke(false);
      for (const c of dom.canvases) {
        c.getRec()?.reset();
      }
      mainRec.reset();
      drawDungeonViewport(mainRec.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.5);
      const incRecoveryCanvas = findActiveStaticCanvas();
      const incRecoveryStaticOps = incRecoveryCanvas.getRec()?.getOpCount() ?? 0;
      expect(incRecoveryStaticOps, 'recovery after incremental-patch throw must rebuild static cache').toBeGreaterThan(0);
      expect(mainRec.getSaveDepth()).toBe(0);
      expect(mainRec.ops).toEqual(expectedViewAOps);
    } finally {
      dom.restore();
    }
  });
});

// =============================================================================
// [R47-4c] Non-finite tileSize, out-of-bounds/NaN floor, and malformed theme guards
// =============================================================================

describe('[R47-4c] Defensive guards for non-finite tileSize, invalid floor, and malformed theme', () => {
  it('safely no-ops drawCorridorDepthPass on non-finite/non-positive tileSize, invalid floor, and nullish cells while preserving floor=undefined === floor=1', () => {
    const view = buildCorridorRoomView({ floor: 1 });
    const badTileSizes = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1, -48];
    const badFloors = [
      0,
      -1,
      6,
      99,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      '1',
    ] as unknown as readonly FloorNumber[];

    for (const badSize of badTileSizes) {
      const rec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, view.cells, view.cells, view.width, view.height, null, 0, 0, badSize, 1),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getOpCount()).toBe(0);
    }

    for (const badFloor of badFloors) {
      const rec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, view.cells, view.cells, view.width, view.height, null, 0, 0, 48, badFloor),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getOpCount()).toBe(0);
    }

    for (const badOrigin of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const rec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, view.cells, view.cells, view.width, view.height, null, badOrigin, 0, 48, 1),
      ).not.toThrow();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, view.cells, view.cells, view.width, view.height, null, 0, badOrigin, 48, 1),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getOpCount()).toBe(0);
    }

    // Nullish onScreenCells
    for (const badCells of [null, undefined] as unknown as readonly (readonly DungeonRenderCell[])[]) {
      const rec = createRecordingCtx();
      expect(() =>
        drawCorridorDepthPass(rec.ctx, badCells, null, view.width, view.height, null, 0, 0, 48, 1),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getOpCount()).toBe(0);
    }

    // Parity: floor omitted / undefined === floor 1
    const recUndef = createRecordingCtx();
    const recF1 = createRecordingCtx();
    drawCorridorDepthPass(recUndef.ctx, view.cells, view.cells, view.width, view.height, null, 0, 0, 48, undefined);
    drawCorridorDepthPass(recF1.ctx, view.cells, view.cells, view.width, view.height, null, 0, 0, 48, 1);
    expect(recUndef.getSaveDepth()).toBe(0);
    expect(recUndef.ops.length).toBeGreaterThan(0);
    expect(recUndef.ops).toEqual(recF1.ops);
  });

  it('safely no-ops drawThemedFloorSurface, drawThemedWallCapRelief, and drawCorrodeTideOverlay on null/undefined/incomplete theme and bad metrics', () => {
    const malformedThemes = [
      null,
      undefined,
      {},
      { motif: 'flagstone' },
      { motif: 'stele_slab', palette: null },
      { motif: 'seal_grid', palette: {} },
      { motif: 'aqueduct_grate', palette: { floorBase: '#0C1B1A' } },
      { motif: 'bell_arc', palette: { wallTrimStrong: '#8E73AB' } },
    ] as unknown as readonly FloorThemeSpec[];

    const view = buildCorridorRoomView({ floor: 4, corrodePhase: 'surge' });
    const walkable = view.cells.filter((c) => c.walkable && c.fog === 'visible');

    for (const badTheme of malformedThemes) {
      const floorRec = createRecordingCtx();
      expect(() =>
        drawThemedFloorSurface(floorRec.ctx, badTheme, 2, 3, 0, 0, 48, 'none'),
      ).not.toThrow();
      expect(floorRec.getSaveDepth()).toBe(0);
      expect(floorRec.getOpCount()).toBe(0);

      for (const variant of [0, 1] as const) {
        const capRec = createRecordingCtx();
        expect(() =>
          drawThemedWallCapRelief(capRec.ctx, badTheme, 0, 0, 48, 32, 1, variant),
        ).not.toThrow();
        expect(capRec.getSaveDepth()).toBe(0);
        expect(capRec.getOpCount()).toBe(0);
      }

      const tideRec = createRecordingCtx();
      expect(() =>
        drawCorrodeTideOverlay(
          tideRec.ctx,
          view.corrodeTide!,
          view.width,
          view.height,
          walkable,
          0,
          0,
          48,
          badTheme,
          0.5,
          view.cells,
        ),
      ).not.toThrow();
      expect(tideRec.getSaveDepth()).toBe(0);
      expect(tideRec.getOpCount()).toBe(0);
    }

    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1]) {
      const rec = createRecordingCtx();
      expect(() => drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], 1, 1, 0, 0, badNum)).not.toThrow();
      expect(() => drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[4], 0, 0, badNum, 32, 1, 0)).not.toThrow();
      expect(() => drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[4], 0, 0, 48, badNum, 1, 1)).not.toThrow();
      expect(() => drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[4], 0, 0, 48, 32, badNum, 1)).not.toThrow();
      expect(() =>
        drawCorrodeTideOverlay(
          rec.ctx,
          view.corrodeTide!,
          view.width,
          view.height,
          walkable,
          0,
          0,
          badNum,
          FLOOR_THEMES[4],
          0.5,
          view.cells,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getOpCount()).toBe(0);
    }
  });

  it('rejects cloned FLOOR_THEMES[1] missing lanternCoreMuted (or any of the 4 remaining required palette keys) across even-parity tiles hitting plinthVariant === 0', () => {
    // First prove our even-parity coordinate sweep at size=48 actually hits plinthVariant === 0 (which reads p.lanternCoreMuted).
    const lanternSeatRingStyle = withAlpha(FLOOR_THEMES[1].palette.lanternCoreMuted, 0.24);
    let plinthVariant0Hits = 0;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        if (((gx + gy) & 1) !== 0) continue;
        const probeRec = createRecordingCtx();
        drawThemedFloorSurface(probeRec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, 48, 'none');
        if (probeRec.ops.some((o) => o.op === 'stroke' && o.style === lanternSeatRingStyle)) {
          plinthVariant0Hits += 1;
        }
      }
    }
    expect(plinthVariant0Hits, 'even-parity sweep must hit at least one plinthVariant === 0 tile').toBeGreaterThan(0);

    const requiredKeysToOmit: readonly (keyof FloorThemePalette)[] = [
      'lanternCoreMuted',
      'abyssGlint',
      'lanternCorePrimary',
      'lanternCoreBright',
    ];

    for (const omittedKey of requiredKeysToOmit) {
      const partialPalette: Partial<FloorThemePalette> = { ...FLOOR_THEMES[1].palette };
      delete partialPalette[omittedKey];
      const badClone = {
        ...FLOOR_THEMES[1],
        palette: partialPalette,
      } as unknown as FloorThemeSpec;

      for (let gy = 0; gy < 8; gy += 1) {
        for (let gx = 0; gx < 8; gx += 1) {
          if (((gx + gy) & 1) !== 0) continue;
          const rec = createRecordingCtx();
          expect(() =>
            drawThemedFloorSurface(rec.ctx, badClone, gx, gy, 0, 0, 48, 'none'),
          ).not.toThrow();
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getOpCount(), `missing ${omittedKey} must no-op with 0 ops`).toBe(0);
        }
      }
    }
  });
});

// =============================================================================
// [R47-6] Zero-alloc steady-state 4F irregular-grid (!hasValidGrid) cellLookup caching
// =============================================================================

describe('[R47-6] Zero-alloc steady-state 4F irregular-grid (!hasValidGrid) cellLookup caching', () => {
  it('reuses cached lookup on steady-state 4F !hasValidGrid frames with 0 Map.prototype.set rebuilds and 0 string coord lookups, and invalidates cleanly on cell/floor change', () => {
    const dom = installFakeCanvasDom();
    try {
      const irregularOpenView = buildCorridorRoomView({
        floor: 4,
        irregularGrid: true,
        corrodePhase: 'surge',
      });
      const regularOpenView = buildCorridorRoomView({
        floor: 4,
        irregularGrid: false,
        corrodePhase: 'surge',
      });

      // Reference output from valid-grid 4F view (for doorway-sill parity verification)
      disposeTileCaches();
      const refRec = createRecordingCtx();
      drawDungeonViewport(refRec.ctx, regularOpenView, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      refRec.reset();
      drawDungeonViewport(refRec.ctx, regularOpenView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const refSteadyOps = [...refRec.ops];

      // Frame 1 (cold build + one-time WITH_ALPHA_CACHE warmup across calm/warning/surge) on irregular-grid 4F view
      disposeTileCaches();
      const rec = createRecordingCtx();
      for (const warmPhase of ['calm', 'warning', 'surge'] as const) {
        drawDungeonViewport(
          rec.ctx,
          {
            ...irregularOpenView,
            corrodeTide: {
              phase: warmPhase,
              floodedMask: irregularOpenView.corrodeTide!.floodedMask,
            },
          },
          VIEWPORT.width,
          VIEWPORT.height,
          0.25,
          { skipPlayerToken: true },
        );
      }
      expect(rec.getSaveDepth()).toBe(0);

      // Spy on Map.prototype.set AND Map.prototype.get across steady-state Frames 2..5.
      // Exclude palette.ts Tier-2 WITH_ALPHA_CACHE LRU touches (`#RRGGBB|0.xxx`) on non-PALETTE theme hexes
      // so we strictly measure cellLookup & tile-cache Map rebuilds.
      const isPaletteAlphaCacheKey = (key: unknown): boolean =>
        typeof key === 'string' && /^#[0-9a-fA-F]{6}\|\d\.\d{3}$/.test(key);
      const countCellLookupMapSets = (calls: readonly unknown[][]): number =>
        calls.filter((args) => !isPaletteAlphaCacheKey(args[0])).length;
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      const stringCoordGets: string[] = [];
      const origMapGet = Map.prototype.get;
      const mapGetSpy = vi.spyOn(Map.prototype, 'get').mockImplementation(function (
        this: Map<unknown, unknown>,
        key: unknown,
      ) {
        if (typeof key === 'string' && /^-?\d+,-?\d+$/.test(key)) {
          stringCoordGets.push(key);
        }
        return origMapGet.call(this, key);
      });

      rec.reset();
      // Frame 2: same ref, identical timeSec as reference -> must match valid-grid steady-state 1:1
      drawDungeonViewport(rec.ctx, irregularOpenView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const frame2Depth = rec.getSaveDepth();
      const frame2Ops = [...rec.ops];

      // Frames 3..5: new view wrappers cycling corrodeTide phase with unchanged static cells
      const cycleDepths: number[] = [];
      for (const [idx, phase] of (['calm', 'warning', 'surge'] as const).entries()) {
        const nextFrameView: DungeonRenderView = {
          ...irregularOpenView,
          corrodeTide: {
            phase,
            floodedMask: irregularOpenView.corrodeTide!.floodedMask,
          },
        };
        drawDungeonViewport(rec.ctx, nextFrameView, VIEWPORT.width, VIEWPORT.height, 0.6 + idx * 0.1, {
          skipPlayerToken: true,
        });
        cycleDepths.push(rec.getSaveDepth());
      }

      // Zero map rebuilds & zero `${x},${y}` string coord allocations during steady-state Frames 2..5!
      const steadySetCalls = countCellLookupMapSets(mapSetSpy.mock.calls);
      const steadyStringCoordGets = [...stringCoordGets];
      expect(steadySetCalls).toBe(0);
      expect(steadyStringCoordGets).toEqual([]);
      expect(frame2Depth).toBe(0);
      expect(cycleDepths).toEqual([0, 0, 0]);
      expect(frame2Ops).toEqual(refSteadyOps);

      // Cache invalidation: close the corridor doorway mouth at (4,3) -> static cells changed!
      const irregularClosedView = buildCorridorRoomView({
        floor: 4,
        irregularGrid: true,
        corridorMouthClosed: true,
        corrodePhase: 'surge',
      });
      mapSetSpy.mockClear();
      rec.reset();
      drawDungeonViewport(rec.ctx, irregularClosedView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const invalidationSetCalls = countCellLookupMapSets(mapSetSpy.mock.calls);
      expect(rec.getSaveDepth()).toBe(0);
      // Rebuild populated the refreshed cached lookup
      expect(invalidationSetCalls).toBeGreaterThan(0);

      // Steady-state frame after invalidation must again do 0 Map.prototype.set calls and reflect closed doorway!
      mapSetSpy.mockClear();
      stringCoordGets.length = 0;
      rec.reset();
      drawDungeonViewport(rec.ctx, irregularClosedView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const postInvalidationSetCalls = countCellLookupMapSets(mapSetSpy.mock.calls);
      const postInvalidationStringGets = [...stringCoordGets];
      const closedSteadyOps = [...rec.ops];
      expect(rec.getSaveDepth()).toBe(0);
      expect(postInvalidationSetCalls).toBe(0);
      expect(postInvalidationStringGets).toEqual([]);
      expect(closedSteadyOps).not.toEqual(refSteadyOps);

      // Floor transition from 4F irregular -> 5F valid grid -> disposeTileCaches() cleans up cleanly
      const floor5View = buildCorridorRoomView({ floor: 5, irregularGrid: false });
      drawDungeonViewport(rec.ctx, floor5View, VIEWPORT.width, VIEWPORT.height, 0.8);
      expect(rec.getSaveDepth()).toBe(0);

      mapGetSpy.mockRestore();
      mapSetSpy.mockRestore();
      disposeTileCaches();
    } finally {
      dom.restore();
    }
  });

  it('unwinds saveDepth === 0 in floorThemes fillLocalEllipse and restores lineCap/lineJoin in drawThemedWallCapRelief on ctx throw', () => {
    // Find a deterministic 4F floor tile that calls fillLocalEllipse (seepage/fleck ellipse inside save/translate/scale/fill)
    let ellipseTile: { gx: number; gy: number } | undefined;
    for (let gy = 0; gy < 8 && ellipseTile === undefined; gy += 1) {
      for (let gx = 0; gx < 8 && ellipseTile === undefined; gx += 1) {
        let sawEllipseSaveFill = false;
        const probe = createRecordingCtx();
        const origFill = probe.ctx.fill.bind(probe.ctx);
        probe.ctx.fill = (() => {
          if (probe.getSaveDepth() > 0) {
            sawEllipseSaveFill = true;
          }
          origFill();
        }) as CanvasRenderingContext2D['fill'];
        drawThemedFloorSurface(probe.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, 48, 'none');
        expect(probe.getSaveDepth()).toBe(0);
        if (sawEllipseSaveFill) {
          ellipseTile = { gx, gy };
        }
      }
    }
    expect(ellipseTile, '4F room grid must exercise fillLocalEllipse').toBeDefined();

    // Throw on the exact ctx.fill() inside fillLocalEllipse (when saveDepth > 0) and assert saveDepth unwinds to 0
    const throwRec = createRecordingCtx();
    const origFill = throwRec.ctx.fill.bind(throwRec.ctx);
    let threwInsideEllipse = false;
    throwRec.ctx.fill = (() => {
      if (throwRec.getSaveDepth() > 0) {
        threwInsideEllipse = true;
        throw new Error('simulated fillLocalEllipse ctx.fill failure');
      }
      origFill();
    }) as CanvasRenderingContext2D['fill'];

    expect(() =>
      drawThemedFloorSurface(
        throwRec.ctx,
        FLOOR_THEMES[4],
        ellipseTile!.gx,
        ellipseTile!.gy,
        0,
        0,
        48,
        'none',
      ),
    ).toThrow('simulated fillLocalEllipse ctx.fill failure');
    expect(threwInsideEllipse).toBe(true);
    expect(throwRec.getSaveDepth()).toBe(0);

    // Also verify drawThemedWallCapRelief restores polluted lineCap/lineJoin even when stroke throws
    const capThrowRec = createRecordingCtx({ throwOnStroke: true });
    capThrowRec.ctx.lineCap = 'round';
    capThrowRec.ctx.lineJoin = 'bevel';
    expect(() =>
      drawThemedWallCapRelief(capThrowRec.ctx, FLOOR_THEMES[1], 0, 0, 48, 32, 1, 1),
    ).toThrow();
    expect(capThrowRec.ctx.lineCap).toBe('round');
    expect(capThrowRec.ctx.lineJoin).toBe('bevel');
    expect(capThrowRec.getSaveDepth()).toBe(0);

    const cap2ThrowRec = createRecordingCtx({ throwOnStroke: true });
    cap2ThrowRec.ctx.lineCap = 'round';
    cap2ThrowRec.ctx.lineJoin = 'bevel';
    expect(() =>
      drawThemedWallCapRelief(cap2ThrowRec.ctx, FLOOR_THEMES[2], 0, 0, 48, 32, 1, 0),
    ).toThrow();
    expect(cap2ThrowRec.ctx.lineCap).toBe('round');
    expect(cap2ThrowRec.ctx.lineJoin).toBe('bevel');
    expect(cap2ThrowRec.getSaveDepth()).toBe(0);
  });
});

// =============================================================================
// [Audit afc6628e #1 + #2 & Audit d42f9ad1 #5] Duplicate-coord deduplication,
// static signature fidelity, and zero non-null assertions in src/render/tiles.ts
// =============================================================================

describe('[Audit afc6628e #1/#2 & d42f9ad1 #5] !hasValidGrid deduplication, signature fidelity, and non-null hygiene', () => {
  it('[Audit afc6628e #1 P1] deduplicates [visible, hidden] and [visible, visible] duplicate coordinates across static Pass 1 and dynamic Pass 2a/2b/3 with zero fog leakage and zero double-alpha', () => {
    const dom = installFakeCanvasDom();
    try {
      // Build a 9x7 4F surge view where tile (2,2) is walkable & flooded in corrodeTide.
      // Case A: [visible (vault + sconce + flooded), hidden] at (2,2) MUST match a single canonical hidden cell at (2,2)
      // on BOTH offscreen static canvas and main viewport canvas (0 leaked ops at (2,2) across Pass 1 / 2a / 2b / 3).
      const buildBaseCells = (
        tile22Override: readonly DungeonRenderCell[],
        tile43Override?: readonly DungeonRenderCell[],
        tile42Override?: readonly DungeonRenderCell[],
      ): { readonly view: DungeonRenderView } => {
        const width = 9;
        const height = 7;
        const cells: DungeonRenderCell[] = [];
        const floodedMask = new Array<boolean>(width * height).fill(false);
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            if (x === 2 && y === 2) {
              for (const c of tile22Override) cells.push(c);
              floodedMask[y * width + x] = true;
              continue;
            }
            if (tile43Override !== undefined && x === 4 && y === 3) {
              for (const c of tile43Override) cells.push(c);
              floodedMask[y * width + x] = true;
              continue;
            }
            if (tile42Override !== undefined && x === 4 && y === 2) {
              for (const c of tile42Override) cells.push(c);
              continue;
            }
            const walkable = x >= 4 && x <= 6 && y >= 3 && y <= 4;
            cells.push({
              x,
              y,
              walkable,
              fog: walkable ? 'visible' : 'explored',
              marker: 'none',
              hasLantern: false,
              isCorridor: false,
            });
            if (walkable && x === 4 && y === 3) {
              floodedMask[y * width + x] = true;
            }
          }
        }
        return {
          view: {
            floor: 4,
            width,
            height,
            playerX: 5,
            playerY: 4,
            cells,
            corrodeTide: { phase: 'surge', floodedMask },
          },
        };
      };

      const hidden22: DungeonRenderCell = {
        x: 2,
        y: 2,
        walkable: true,
        fog: 'hidden',
        marker: 'none',
        hasLantern: false,
        isCorridor: false,
      };
      const leakedVisible22: DungeonRenderCell = {
        x: 2,
        y: 2,
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        hasLantern: true,
        isCorridor: false,
      };
      const leakedWallSeal42: DungeonRenderCell = {
        x: 4,
        y: 2,
        walkable: false,
        fog: 'visible',
        marker: 'boss',
        hasLantern: true,
      };
      const hiddenWall42: DungeonRenderCell = {
        x: 4,
        y: 2,
        walkable: false,
        fog: 'hidden',
        marker: 'none',
        hasLantern: false,
      };

      // Canonical single-cell hidden reference (validGrid === true)
      disposeTileCaches();
      dom.canvases.length = 0;
      const canonHiddenMain = createRecordingCtx();
      const canonHiddenView = buildBaseCells([hidden22], undefined, [hiddenWall42]).view;
      drawDungeonViewport(canonHiddenMain.ctx, canonHiddenView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const canonHiddenStatic = dom.canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
      expect(canonHiddenStatic).toBeDefined();
      const canonHiddenStaticOps = [...(canonHiddenStatic?.getRec()?.ops ?? [])];
      const canonHiddenMainOps = [...canonHiddenMain.ops];

      // Duplicate [visible, hidden] view (triggers !hasValidGrid): last-wins MUST hide (2,2) & (4,2) completely!
      disposeTileCaches();
      dom.canvases.length = 0;
      const dupHiddenMain = createRecordingCtx();
      const dupHiddenView = buildBaseCells(
        [leakedVisible22, hidden22],
        undefined,
        [leakedWallSeal42, hiddenWall42],
      ).view;
      drawDungeonViewport(dupHiddenMain.ctx, dupHiddenView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      const dupHiddenStatic = dom.canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
      expect(dupHiddenStatic).toBeDefined();
      const dupHiddenStaticOps = [...(dupHiddenStatic?.getRec()?.ops ?? [])];
      const dupHiddenMainOps = [...dupHiddenMain.ops];

      expect(dupHiddenMain.getSaveDepth()).toBe(0);
      expect(dupHiddenStaticOps, '[visible, hidden] static canvas must match single hidden cell (zero Pass 1 leakage)').toEqual(
        canonHiddenStaticOps,
      );
      expect(dupHiddenMainOps, '[visible, hidden] main canvas must match single hidden cell (zero Pass 2a/2b/3 leakage)').toEqual(
        canonHiddenMainOps,
      );

      // Case B: [visible, visible] duplicate coordinates (4F flooded + exit seal + wall sconce/vault)
      // MUST produce bit-identical static & dynamic ops to single canonical cell (zero double-alpha / double-glow!).
      const canonWalk43: DungeonRenderCell = {
        x: 4,
        y: 3,
        walkable: true,
        fog: 'visible',
        marker: 'exit',
        hasLantern: true,
        isCorridor: false,
      };
      const staleWalk43: DungeonRenderCell = {
        x: 4,
        y: 3,
        walkable: true,
        fog: 'visible',
        marker: 'vault',
        hasLantern: true,
        isCorridor: false,
      };
      const canonWall42: DungeonRenderCell = {
        x: 4,
        y: 2,
        walkable: false,
        fog: 'visible',
        marker: 'vault',
        hasLantern: true,
      };

      disposeTileCaches();
      dom.canvases.length = 0;
      const canonVisMain = createRecordingCtx();
      const canonVisView = buildBaseCells([hidden22], [canonWalk43], [canonWall42]).view;
      drawDungeonViewport(canonVisMain.ctx, canonVisView, VIEWPORT.width, VIEWPORT.height, 0.75, {
        skipPlayerToken: true,
      });
      const canonVisStatic = dom.canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
      const canonVisStaticOps = [...(canonVisStatic?.getRec()?.ops ?? [])];
      const canonVisMainOps = [...canonVisMain.ops];

      disposeTileCaches();
      dom.canvases.length = 0;
      const dupVisMain = createRecordingCtx();
      const dupVisView = buildBaseCells(
        [hidden22],
        [staleWalk43, canonWalk43],
        [canonWall42, canonWall42],
      ).view;
      drawDungeonViewport(dupVisMain.ctx, dupVisView, VIEWPORT.width, VIEWPORT.height, 0.75, {
        skipPlayerToken: true,
      });
      const dupVisStatic = dom.canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
      const dupVisStaticOps = [...(dupVisStatic?.getRec()?.ops ?? [])];
      const dupVisMainOps = [...dupVisMain.ops];

      expect(dupVisMain.getSaveDepth()).toBe(0);
      expect(dupVisStaticOps, '[visible, visible] static canvas must equal single canonical cell').toEqual(
        canonVisStaticOps,
      );
      expect(dupVisMainOps, '[visible, visible] main canvas must equal single canonical cell (no double-alpha tide/light)').toEqual(
        canonVisMainOps,
      );
    } finally {
      dom.restore();
    }
  });

  it('[Audit afc6628e #2 P2] matches last-wins playerFogHidden in computeDungeonStaticSignature (steady-state cache hit on [hidden, visible]) and avoids 9-bit coordinate truncation collisions (-1 vs 511, 0 vs 512, 0.2 vs 0.7)', () => {
    const dom = installFakeCanvasDom();
    try {
      // Part 1: Duplicate player cell [hidden, visible] -> Frame 2 wrapper clone MUST hit StaticDungeonCache (0 static redraws)
      const baseView = buildCorridorRoomView({ floor: 1, irregularGrid: false, disableSconce: true });
      const dupHiddenThenVisibleCells: DungeonRenderCell[] = [];
      for (const c of baseView.cells) {
        if (c.x === 4 && c.y === 3) {
          dupHiddenThenVisibleCells.push({ ...c, fog: 'hidden' });
          dupHiddenThenVisibleCells.push({ ...c, fog: 'visible' });
        } else {
          dupHiddenThenVisibleCells.push(c);
        }
      }
      const dupPlayerVisView: DungeonRenderView = {
        ...baseView,
        cells: dupHiddenThenVisibleCells,
      };

      disposeTileCaches();
      dom.canvases.length = 0;
      const mainRec = createRecordingCtx();
      drawDungeonViewport(mainRec.ctx, dupPlayerVisView, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      });
      const staticCanvas = dom.canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
      expect(staticCanvas).toBeDefined();
      const staticRec = staticCanvas?.getRec();
      expect(staticRec).not.toBeNull();
      expect(staticRec?.getOpCount() ?? 0).toBeGreaterThan(0);

      // Frame 2: new wrapper object with identical cells (forces computeDungeonStaticSignature comparison)
      staticRec?.reset();
      drawDungeonViewport(mainRec.ctx, { ...dupPlayerVisView }, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(mainRec.getSaveDepth()).toBe(0);
      expect(
        staticRec?.getOpCount() ?? -1,
        'duplicate player cell [hidden, visible] must hit StaticDungeonCache on Frame 2 (0 static redraw ops)',
      ).toBe(0);

      // Also verify reverse [visible, hidden] player cell hits cache on Frame 2
      const dupVisibleThenHiddenCells: DungeonRenderCell[] = [];
      for (const c of baseView.cells) {
        if (c.x === 4 && c.y === 3) {
          dupVisibleThenHiddenCells.push({ ...c, fog: 'visible' });
          dupVisibleThenHiddenCells.push({ ...c, fog: 'hidden' });
        } else {
          dupVisibleThenHiddenCells.push(c);
        }
      }
      const dupPlayerHiddenView: DungeonRenderView = {
        ...baseView,
        cells: dupVisibleThenHiddenCells,
      };
      staticRec?.reset();
      drawDungeonViewport(mainRec.ctx, dupPlayerHiddenView, VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
      });
      expect(staticRec?.getOpCount() ?? 0).toBeGreaterThan(0);
      staticRec?.reset();
      drawDungeonViewport(mainRec.ctx, { ...dupPlayerHiddenView }, VIEWPORT.width, VIEWPORT.height, 0.7, {
        skipPlayerToken: true,
      });
      expect(
        staticRec?.getOpCount() ?? -1,
        'duplicate player cell [visible, hidden] must hit StaticDungeonCache on Frame 2',
      ).toBe(0);

      // Part 2: 9-bit coordinate truncation non-collision pairs (-1 vs 511, 0 vs 512, 0.2 vs 0.7) on both X and Y
      const coordPairs: readonly {
        readonly label: string;
        readonly a: { readonly x: number; readonly y: number };
        readonly b: { readonly x: number; readonly y: number };
      }[] = [
        { label: 'x: -1 vs 511', a: { x: -1, y: 2 }, b: { x: 511, y: 2 } },
        { label: 'y: -1 vs 511', a: { x: 2, y: -1 }, b: { x: 2, y: 511 } },
        { label: 'x: 0 vs 512', a: { x: 0, y: 2 }, b: { x: 512, y: 2 } },
        { label: 'y: 0 vs 512', a: { x: 2, y: 0 }, b: { x: 2, y: 512 } },
        { label: 'x: 0.2 vs 0.7', a: { x: 0.2, y: 2 }, b: { x: 0.7, y: 2 } },
        { label: 'y: 0.2 vs 0.7', a: { x: 2, y: 0.2 }, b: { x: 2, y: 0.7 } },
      ];

      for (const pair of coordPairs) {
        const makeSingleMovedCellView = (pt: { readonly x: number; readonly y: number }): DungeonRenderView => ({
          floor: 1,
          width: 9,
          height: 7,
          playerX: 4,
          playerY: 3,
          cells: [
            { x: 4, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
            { x: pt.x, y: pt.y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
          ],
        });

        disposeTileCaches();
        dom.canvases.length = 0;
        const rec = createRecordingCtx();
        const viewA = makeSingleMovedCellView(pair.a);
        const viewB = makeSingleMovedCellView(pair.b);

        drawDungeonViewport(rec.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
        const sc = dom.canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
        const scRec = sc?.getRec();
        expect(scRec).not.toBeNull();
        expect(scRec?.getOpCount() ?? 0).toBeGreaterThan(0);

        // Changing coord from pair.a -> pair.b MUST invalidate StaticDungeonCache (no 9-bit signature collision!)
        scRec?.reset();
        drawDungeonViewport(rec.ctx, viewB, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
        expect(
          scRec?.getOpCount() ?? 0,
          `${pair.label}: signature MUST NOT collide (expected static cache miss + redraw)`,
        ).toBeGreaterThan(0);

        // Steady-state Frame 3 with cloned viewB MUST hit cache (deterministic non-9-bit hashing!)
        scRec?.reset();
        drawDungeonViewport(rec.ctx, { ...viewB }, VIEWPORT.width, VIEWPORT.height, 0.3, {
          skipPlayerToken: true,
        });
        expect(
          scRec?.getOpCount() ?? -1,
          `${pair.label}: identical non-9-bit coordinates must still hit cache on Frame 3`,
        ).toBe(0);
      }
    } finally {
      dom.restore();
    }
  });

  it('[Audit d42f9ad1 #5 P2] contains zero TypeScript postfix non-null assertions (!) in src/render/tiles.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    // Strip line comments, block comments, and string/template literals while preserving line numbers
    let stripped = '';
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      const next = src[i + 1];
      if (ch === '/' && next === '/') {
        while (i < src.length && src[i] !== '\n') i += 1;
      } else if (ch === '/' && next === '*') {
        i += 2;
        while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
          if (src[i] === '\n') stripped += '\n';
          i += 1;
        }
        i += 2;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch;
        stripped += q;
        i += 1;
        while (i < src.length && src[i] !== q) {
          if (src[i] === '\\') {
            i += 2;
            continue;
          }
          if (src[i] === '\n') stripped += '\n';
          i += 1;
        }
        stripped += q;
        i += 1;
      } else {
        stripped += ch;
        i += 1;
      }
    }

    const lines = stripped.split('\n');
    const hits: string[] = [];
    for (let ln = 0; ln < lines.length; ln += 1) {
      const line = lines[ln] ?? '';
      for (const m of line.matchAll(/!(?!=)/g)) {
        const idx = m.index ?? 0;
        const before = line.slice(0, idx).trimEnd();
        const prevCh = before[before.length - 1] ?? '';
        if (
          /[A-Za-z0-9_$)\]]/.test(prevCh) &&
          !/\b(?:return|case|throw|yield|await|typeof|void|delete|in|of|new)$/.test(before)
        ) {
          hits.push(`L${ln + 1}: ${line.trim()}`);
        }
      }
    }
    expect(hits, 'src/render/tiles.ts must have 0 TypeScript postfix non-null assertions').toEqual([]);
  });
});

// =============================================================================
// [Audit 393795a1 Finding #4 P1]: 4F explored corrodeTide hardening
// (try/finally scratch cleanup, duplicate-coord zero-fog-leakage & incremental parity)
// =============================================================================

describe('[Audit 393795a1 Finding #4 P1] 4F explored corrodeTide hardening', () => {
  it('clears SCRATCH_FLOODED_EXPLORED_CELLS in drawCorrodeTideOverlay & drawDungeonViewport finally blocks and unwinds saveDepth === 0 on mid-draw throws', () => {
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('export function drawCorrodeTideOverlay(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = tilesSrc.indexOf('\n}\n', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = tilesSrc.slice(fnStart, fnEnd + 3);
    const finallyIdx = fnBody.indexOf('finally');
    expect(finallyIdx).toBeGreaterThan(-1);
    expect(fnBody.slice(finallyIdx)).toContain('SCRATCH_FLOODED_EXPLORED_CELLS.length = 0');

    const vpStart = tilesSrc.indexOf('export function drawDungeonViewport(');
    expect(vpStart).toBeGreaterThan(-1);
    const vpBody = tilesSrc.slice(vpStart);
    expect(vpBody).toContain('SCRATCH_FLOODED_EXPLORED_CELLS.length = 0');

    // Runtime throw during explored-only tide rendering in BOTH standalone drawCorrodeTideOverlay and drawDungeonViewport
    const exploredCell: DungeonRenderCell = {
      x: 4,
      y: 3,
      walkable: true,
      fog: 'explored',
      marker: 'sanctuary',
      hasLantern: false,
      isCorridor: false,
    };
    const width = 9;
    const height = 7;
    const mask = new Array<boolean>(width * height).fill(false);
    mask[3 * width + 4] = true;
    const dryMask = new Array<boolean>(width * height).fill(false);

    const throwStandalone = createRecordingCtx({ throwOnStroke: true });
    expect(() =>
      drawCorrodeTideOverlay(
        throwStandalone.ctx,
        { phase: 'surge', floodedMask: mask },
        width,
        height,
        [exploredCell],
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.3,
        null,
        null,
        [exploredCell],
      ),
    ).toThrow();
    expect(throwStandalone.getSaveDepth()).toBe(0);

    // Subsequent dry standalone call must emit 0 ops (zero stale explored scratch tiles!).
    const postStandalone = createRecordingCtx();
    drawCorrodeTideOverlay(
      postStandalone.ctx,
      { phase: 'surge', floodedMask: dryMask },
      width,
      height,
      [exploredCell],
      0,
      0,
      48,
      FLOOR_THEMES[4],
      0.4,
    );
    expect(postStandalone.getSaveDepth()).toBe(0);
    expect(postStandalone.ops.length).toBe(0);

    const dom = installFakeCanvasDom();
    try {
      const exploredView = buildCorridorRoomView({
        floor: 4,
        sanctuaryAt: { x: 5, y: 3 },
        fogOverride: { x: 5, y: 3, fog: 'explored' },
        corrodePhase: 'surge',
      });
      const only53Mask = new Array<boolean>(width * height).fill(false);
      only53Mask[3 * width + 5] = true;
      const expOnlyFloodView: DungeonRenderView = {
        ...exploredView,
        corrodeTide: { phase: 'surge', floodedMask: only53Mask },
      };

      // Throw on explored tide stroke itself
      disposeTileCaches();
      const throwVpStroke = createRecordingCtx({ throwOnStroke: true });
      expect(() =>
        drawDungeonViewport(throwVpStroke.ctx, expOnlyFloodView, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        }),
      ).toThrow();
      expect(throwVpStroke.getSaveDepth()).toBe(0);

      // Throw on explored room seal re-stamp stroke (after 1 explored tide stroke)
      disposeTileCaches();
      const throwVpSeal = createRecordingCtx({ throwOnStrokeAfter: 1 });
      expect(() =>
        drawDungeonViewport(throwVpSeal.ctx, expOnlyFloodView, VIEWPORT.width, VIEWPORT.height, 0.5, {
          skipPlayerToken: true,
        }),
      ).toThrow();
      expect(throwVpSeal.getSaveDepth()).toBe(0);

      // Subsequent dry draw recovers cleanly with saveDepth === 0
      disposeTileCaches();
      const dryView: DungeonRenderView = {
        ...exploredView,
        corrodeTide: { phase: 'surge', floodedMask: dryMask },
      };
      const cleanVp = createRecordingCtx();
      drawDungeonViewport(cleanVp.ctx, dryView, VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      expect(cleanVp.getSaveDepth()).toBe(0);
    } finally {
      dom.restore();
    }
  });

  it('deduplicates [explored, hidden], [visible, hidden], and [explored, explored] in both drawDungeonViewport (!hasValidGrid) and standalone drawCorrodeTideOverlay, and keeps incremental fog-flip parity', () => {
    const width = 9;
    const height = 7;
    const floodedMask = new Array<boolean>(width * height).fill(false);
    floodedMask[2 * width + 2] = true;

    const explored22: DungeonRenderCell = {
      x: 2,
      y: 2,
      walkable: true,
      fog: 'explored',
      marker: 'none',
      hasLantern: false,
      isCorridor: false,
    };
    const visible22: DungeonRenderCell = {
      ...explored22,
      fog: 'visible',
    };
    const hidden22: DungeonRenderCell = {
      ...explored22,
      fog: 'hidden',
    };

    // 1. Standalone drawCorrodeTideOverlay: [explored, hidden] and [visible, hidden] MUST emit 0 ops!
    for (const phase of ['calm', 'warning', 'surge'] as const) {
      const expHiddenRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        expHiddenRec.ctx,
        { phase, floodedMask },
        width,
        height,
        [explored22, hidden22],
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
      );
      expect(expHiddenRec.getSaveDepth()).toBe(0);
      expect(expHiddenRec.ops.length, `standalone ${phase} [explored, hidden] must emit 0 ops`).toBe(0);

      const visHiddenRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        visHiddenRec.ctx,
        { phase, floodedMask },
        width,
        height,
        [visible22, hidden22],
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
      );
      expect(visHiddenRec.getSaveDepth()).toBe(0);
      expect(visHiddenRec.ops.length, `standalone ${phase} [visible, hidden] must emit 0 ops`).toBe(0);

      // [explored, explored] duplicate MUST be bit-identical to single explored cell (zero double-alpha!)
      const singleExpRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        singleExpRec.ctx,
        { phase, floodedMask },
        width,
        height,
        [explored22],
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
      );
      const dupExpRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        dupExpRec.ctx,
        { phase, floodedMask },
        width,
        height,
        [null as unknown as DungeonRenderCell, explored22, undefined as unknown as DungeonRenderCell, explored22],
        0,
        0,
        48,
        FLOOR_THEMES[4],
        0.5,
      );
      expect(singleExpRec.ops.length, `standalone ${phase} single explored cell must emit ops`).toBeGreaterThan(0);
      expect(dupExpRec.ops, `standalone ${phase} [explored, explored] must match single explored cell`).toEqual(
        singleExpRec.ops,
      );
    }

    // 2. drawDungeonViewport (!hasValidGrid): [explored, hidden] matches single hidden; [explored, explored] matches single explored.
    const dom = installFakeCanvasDom();
    try {
      const makeView = (tile22Entries: readonly DungeonRenderCell[]): DungeonRenderView => {
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            if (x === 2 && y === 2) {
              for (const c of tile22Entries) cells.push(c);
              continue;
            }
            const walkable = x >= 4 && x <= 6 && y >= 3 && y <= 4;
            cells.push({
              x,
              y,
              walkable,
              fog: walkable ? 'visible' : 'explored',
              marker: 'none',
              hasLantern: false,
              isCorridor: false,
            });
          }
        }
        return {
          floor: 4,
          width,
          height,
          playerX: 5,
          playerY: 4,
          cells,
          corrodeTide: { phase: 'surge', floodedMask },
        };
      };

      disposeTileCaches();
      const canonHiddenRec = createRecordingCtx();
      drawDungeonViewport(canonHiddenRec.ctx, makeView([hidden22]), VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      disposeTileCaches();
      const dupExpHiddenRec = createRecordingCtx();
      drawDungeonViewport(
        dupExpHiddenRec.ctx,
        makeView([explored22, hidden22]),
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      expect(dupExpHiddenRec.getSaveDepth()).toBe(0);
      expect(dupExpHiddenRec.ops, 'drawDungeonViewport [explored, hidden] must match canonical hidden').toEqual(
        canonHiddenRec.ops,
      );

      disposeTileCaches();
      const canonExpRec = createRecordingCtx();
      drawDungeonViewport(canonExpRec.ctx, makeView([explored22]), VIEWPORT.width, VIEWPORT.height, 0.5, {
        skipPlayerToken: true,
      });
      disposeTileCaches();
      const dupExpExpRec = createRecordingCtx();
      drawDungeonViewport(
        dupExpExpRec.ctx,
        makeView([explored22, explored22]),
        VIEWPORT.width,
        VIEWPORT.height,
        0.5,
        { skipPlayerToken: true },
      );
      expect(dupExpExpRec.getSaveDepth()).toBe(0);
      expect(canonExpRec.ops.length).toBeGreaterThan(canonHiddenRec.ops.length);
      expect(dupExpExpRec.ops, 'drawDungeonViewport [explored, explored] must match canonical explored').toEqual(
        canonExpRec.ops,
      );

      // 3. Incremental static patch parity when a flooded tile transitions visible -> explored -> visible!
      disposeTileCaches();
      const incMain = createRecordingCtx();
      const visView = makeView([visible22]);
      const expView = makeView([explored22]);
      drawDungeonViewport(incMain.ctx, visView, VIEWPORT.width, VIEWPORT.height, 0.5, { skipPlayerToken: true });
      incMain.reset();
      // Incremental patch: (2,2) flips visible -> explored
      drawDungeonViewport(incMain.ctx, expView, VIEWPORT.width, VIEWPORT.height, 0.5, { skipPlayerToken: true });
      const patchedExpOps = [...incMain.ops];

      disposeTileCaches();
      const coldExpMain = createRecordingCtx();
      drawDungeonViewport(coldExpMain.ctx, expView, VIEWPORT.width, VIEWPORT.height, 0.5, { skipPlayerToken: true });
      expect(patchedExpOps, 'incremental visible->explored flip must match cold explored render 1:1').toEqual(
        coldExpMain.ops,
      );
    } finally {
      dom.restore();
    }
  });

  it('[6b89 #4 P1 / R69-8] hashVisualSeed never throws on null/undefined/Symbol/null-proto/throwing objects, hashes non-string primitives distinctly, and keeps all strings bit-identical to FNV-1a 32-bit', () => {
    const fnv1a32 = (s: string): number => {
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    };
    const isUint32 = (v: number): boolean =>
      typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

    // 1. Adversarial non-string runtime inputs must NEVER throw and must return valid deterministic uint32.
    const throwingObj = {
      toString(): string {
        throw new Error('boom');
      },
      valueOf(): string {
        throw new Error('boom-value');
      },
    };
    const nullProtoObj: unknown = Object.create(null);
    const emptyHash = fnv1a32('');
    const unsafeInputs: readonly unknown[] = [
      null,
      undefined,
      Symbol('x'),
      nullProtoObj,
      throwingObj,
      {},
      [1, 2, 3],
    ];
    for (const bad of unsafeInputs) {
      let result = -1;
      expect(() => {
        result = hashVisualSeed(bad as unknown as string);
      }).not.toThrow();
      expect(isUint32(result)).toBe(true);
      expect(result).toBe(emptyHash);
      expect(hashVisualSeed(bad as unknown as string)).toBe(result);
    }

    // 2. Non-string primitives (number, boolean, bigint) must produce distinct deterministic uint32 hashes.
    const h123 = hashVisualSeed(123 as unknown as string);
    const h456 = hashVisualSeed(456 as unknown as string);
    expect(isUint32(h123)).toBe(true);
    expect(isUint32(h456)).toBe(true);
    expect(h123).not.toBe(h456);
    expect(h123).not.toBe(emptyHash);
    expect(h123).toBe(fnv1a32('123'));
    expect(h456).toBe(fnv1a32('456'));

    const hTrue = hashVisualSeed(true as unknown as string);
    const hFalse = hashVisualSeed(false as unknown as string);
    expect(isUint32(hTrue)).toBe(true);
    expect(isUint32(hFalse)).toBe(true);
    expect(hTrue).not.toBe(hFalse);
    expect(hTrue).toBe(fnv1a32('true'));
    expect(hFalse).toBe(fnv1a32('false'));

    const h1n = hashVisualSeed(1n as unknown as string);
    const h2n = hashVisualSeed(2n as unknown as string);
    expect(isUint32(h1n)).toBe(true);
    expect(isUint32(h2n)).toBe(true);
    expect(h1n).not.toBe(h2n);
    expect(h1n).toBe(fnv1a32('1'));
    expect(h2n).toBe(fnv1a32('2'));

    // Edge numbers (NaN, Infinity, -0) stay safe & deterministic
    expect(hashVisualSeed(Number.NaN as unknown as string)).toBe(fnv1a32('NaN'));
    expect(hashVisualSeed(Number.POSITIVE_INFINITY as unknown as string)).toBe(fnv1a32('Infinity'));
    expect(hashVisualSeed((-0) as unknown as string)).toBe(fnv1a32('0'));

    // 3. Normal string inputs stay 100% bit-identical to FNV-1a 32-bit (zero drift).
    const strings: readonly string[] = [
      '',
      'enc-1-0',
      'evt-42',
      'ink_corrode_01',
      'jade_seal_02',
      '夜灵志-4F-蚀潮-🌊',
      '\u0000\uffff',
    ];
    for (const s of strings) {
      expect(hashVisualSeed(s), `FNV-1a parity for ${JSON.stringify(s)}`).toBe(fnv1a32(s));
    }
  });
});
