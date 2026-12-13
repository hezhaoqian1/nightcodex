import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as coordsMod from '../src/render/coords';
import { VIEWPORT } from '../src/render/coords';
import { getFloorTheme, type FloorNumber } from '../src/render/floorThemes';
import * as paletteMod from '../src/render/palette';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  releaseTileContextCaches,
  releaseTileFloorCache,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
type RoomMarker = DungeonRenderCell['marker'];

interface RecordedDrawImage {
  readonly img: unknown;
  readonly argCount: number;
  readonly args: readonly number[];
  readonly alpha: number;
  readonly compositeOp: string;
}

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: unknown;
  readonly alpha: number;
}

interface RecordedOp {
  readonly op: string;
  readonly style?: unknown;
  readonly alpha: number;
  readonly compositeOp: string;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly drawImages: RecordedDrawImage[];
  readonly fillRects: RecordedFillRect[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    drawImage: number;
    fillRect: number;
    fill: number;
    stroke: number;
    linearGrad: number;
    radialGrad: number;
    globalAlphaReads: number;
    nonFinite: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

interface SpyCtxOptions {
  readonly omitDrawImage?: boolean;
  readonly omitOptionalMethods?: boolean;
  readonly throwOnLighterDrawImageAt?: number;
}

function createSpyCtx(opts?: SpyCtxOptions): SpyCtxHandle {
  const ops: RecordedOp[] = [];
  const drawImages: RecordedDrawImage[] = [];
  const fillRects: RecordedFillRect[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    drawImage: 0,
    fillRect: 0,
    fill: 0,
    stroke: 0,
    linearGrad: 0,
    radialGrad: 0,
    globalAlphaReads: 0,
    nonFinite: 0,
  };
  let saveDepth = 0;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let fillStyle: unknown = PALETTE.inkDeep;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lighterDrawImageCalls = 0;

  interface StateFrame {
    globalAlpha: number;
    globalCompositeOperation: string;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
  }
  const stack: StateFrame[] = [];

  const checkFinite = (...nums: readonly number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      const v = nums[i];
      if (v === undefined || !Number.isFinite(v)) {
        counts.nonFinite += 1;
      }
    }
  };

  const ctxRecord: Record<string, unknown> = {
    get globalAlpha() {
      counts.globalAlphaReads += 1;
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite(v);
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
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
      checkFinite(v);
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
    save() {
      counts.save += 1;
      saveDepth += 1;
      stack.push({
        globalAlpha,
        globalCompositeOperation,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
      });
      ops.push({ op: 'save', alpha: globalAlpha, compositeOp: globalCompositeOperation });
    },
    restore() {
      counts.restore += 1;
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
      }
      ops.push({ op: 'restore', alpha: globalAlpha, compositeOp: globalCompositeOperation });
    },
    beginPath() {
      ops.push({ op: 'beginPath', alpha: globalAlpha, compositeOp: globalCompositeOperation });
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(rad: number) {
      checkFinite(rad);
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
    },
    resetTransform() {},
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      counts.fillRect += 1;
      fillRects.push({ x, y, w, h, style: fillStyle, alpha: globalAlpha });
      ops.push({
        op: 'fillRect',
        style: fillStyle,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fill() {
      counts.fill += 1;
      ops.push({
        op: 'fill',
        style: fillStyle,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    stroke() {
      counts.stroke += 1;
      ops.push({
        op: 'stroke',
        style: strokeStyle,
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
    },
    clip() {
      counts.clip += 1;
      ops.push({ op: 'clip', alpha: globalAlpha, compositeOp: globalCompositeOperation });
    },
    fillText() {},
    strokeText() {},
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.2 } as TextMetrics;
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite(x0, y0, x1, y1);
      counts.linearGrad += 1;
      return {
        addColorStop(offset: number) {
          checkFinite(offset);
        },
      } as unknown as CanvasGradient;
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      checkFinite(x0, y0, r0, x1, y1, r1);
      counts.radialGrad += 1;
      ops.push({ op: 'radialGrad', alpha: globalAlpha, compositeOp: globalCompositeOperation });
      return {
        addColorStop(offset: number) {
          checkFinite(offset);
        },
      } as unknown as CanvasGradient;
    },
  };

  if (!opts?.omitOptionalMethods) {
    ctxRecord.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      s: number,
      e: number,
    ) => {
      checkFinite(x, y, rx, ry, rot, s, e);
    };
    ctxRecord.roundRect = (x: number, y: number, w: number, h: number) => {
      checkFinite(x, y, w, h);
    };
    ctxRecord.setLineDash = (segments: readonly number[]) => {
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        if (seg !== undefined) checkFinite(seg);
      }
    };
  }

  if (!opts?.omitDrawImage && !opts?.omitOptionalMethods) {
    ctxRecord.drawImage = (img: unknown, ...numArgs: number[]) => {
      counts.drawImage += 1;
      checkFinite(...numArgs);
      if (globalCompositeOperation === 'lighter') {
        lighterDrawImageCalls += 1;
        if (
          opts?.throwOnLighterDrawImageAt !== undefined &&
          lighterDrawImageCalls === opts.throwOnLighterDrawImageAt
        ) {
          throw new Error(`injected Pass-3 drawImage failure #${lighterDrawImageCalls}`);
        }
      }
      drawImages.push({
        img,
        argCount: 1 + numArgs.length,
        args: numArgs.slice(),
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
      ops.push({ op: 'drawImage', alpha: globalAlpha, compositeOp: globalCompositeOperation });
    };
  }

  return {
    ctx: ctxRecord as unknown as CanvasRenderingContext2D,
    ops,
    drawImages,
    fillRects,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      ops.length = 0;
      drawImages.length = 0;
      fillRects.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.drawImage = 0;
      counts.fillRect = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.linearGrad = 0;
      counts.radialGrad = 0;
      counts.globalAlphaReads = 0;
      counts.nonFinite = 0;
      lighterDrawImageCalls = 0;
    },
  };
}

interface FakeCanvas {
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  readonly ctxHandle: SpyCtxHandle;
  contextMode: 'normal' | 'null' | 'throw';
  getContext(type: string, options?: unknown): CanvasRenderingContext2D | null;
}

interface SpyDomHandle {
  readonly canvases: FakeCanvas[];
  readonly findStaticCanvas: (vpW?: number, vpH?: number) => FakeCanvas | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => FakeCanvas | undefined;
  readonly findGlowSpriteCanvas: () => FakeCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(defaultMode: FakeCanvas['contextMode'] = 'normal'): SpyDomHandle {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: FakeCanvas[] = [];

  const createFakeCanvas = (): FakeCanvas => {
    let w = 0;
    let h = 0;
    const ctxHandle = createSpyCtx();
    const canvas: FakeCanvas = {
      get width() {
        return w;
      },
      set width(v: number) {
        w = v;
        if (v > canvas.maxWidth) canvas.maxWidth = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        h = v;
        if (v > canvas.maxHeight) canvas.maxHeight = v;
      },
      maxWidth: 0,
      maxHeight: 0,
      ctxHandle,
      contextMode: defaultMode,
      getContext(type: string) {
        if (type !== '2d') return null;
        if (canvas.contextMode === 'null') return null;
        if (canvas.contextMode === 'throw') {
          throw new Error('simulated 2d context loss');
        }
        return ctxHandle.ctx;
      },
    };
    canvases.push(canvas);
    return canvas;
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string) {
        if (tag === 'canvas') return createFakeCanvas();
        return null;
      },
    },
  });

  return {
    canvases,
    findStaticCanvas(vpW = VIEWPORT.width, vpH = VIEWPORT.height) {
      return canvases.find((c) => c.width > vpW && c.height > vpH);
    },
    findVignetteCanvas(vpW = VIEWPORT.width, vpH = VIEWPORT.height) {
      return canvases.find((c) => c.width === Math.ceil(vpW) && c.height === Math.ceil(vpH));
    },
    findGlowSpriteCanvas() {
      return canvases.find((c) => c.width === 128 && c.height === 128);
    },
    restore() {
      if (savedDoc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    },
  };
}

function buildRichFloorView(
  floor: FloorNumber,
  opts?: {
    readonly tidePhase?: CorrodeTideRenderState['phase'];
    readonly includePatrols?: boolean;
  },
): DungeonRenderView {
  const width = 18;
  const height = 12;
  const cells: DungeonRenderCell[] = [];
  const floodedMask = new Array<boolean>(width * height).fill(false);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isOuter = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const isDividerWall = x === 11 && y !== 5 && y !== 6;
      const isCorridorBand = y === 5 && x >= 10 && x <= 13;
      const walkable = !isOuter && !isDividerWall;
      const fog = x >= 15 ? 'hidden' : x >= 13 ? 'explored' : 'visible';

      let marker: RoomMarker = 'none';
      if (walkable && fog !== 'hidden') {
        const markerSlots: readonly (readonly [number, number, Exclude<RoomMarker, 'none'>])[] = [
          [2, 2, 'entrance'],
          [4, 2, 'relic'],
          [6, 2, 'trap'],
          [8, 2, 'vault'],
          [2, 4, 'sanctuary'],
          [4, 4, 'altar'],
          [6, 4, 'encounter'],
          [8, 4, 'elite'],
          [2, 8, 'exit'],
          [5, 8, 'boss'],
          [8, 8, 'secret'],
        ];
        for (let m = 0; m < markerSlots.length; m += 1) {
          const slot = markerSlots[m];
          if (slot !== undefined && slot[0] === x && slot[1] === y) {
            marker = slot[2];
            break;
          }
        }
      }

      const hasLantern =
        (isOuter && y === 0 && (x === 3 || x === 7)) ||
        (isCorridorBand && x === 11) ||
        (walkable && x === 9 && y === 5);

      if (walkable && y >= 6 && y <= 8 && x >= 3 && x <= 14) {
        floodedMask[y * width + x] = true;
      }

      cells.push({
        x,
        y,
        walkable,
        fog,
        marker,
        hasLantern,
        isCorridor: isCorridorBand,
      });
    }
  }

  return {
    floor,
    width,
    height,
    playerX: 6,
    playerY: 5,
    cells,
    ...(opts?.includePatrols
      ? {
          patrolLanterns: [
            { x: 4, y: 5, lightRadius: 3 },
            { x: 7.5, y: 6.25, lightRadius: 3 },
          ],
        }
      : {}),
    ...(opts?.tidePhase !== undefined
      ? {
          corrodeTide: {
            phase: opts.tidePhase,
            floodedMask,
          },
        }
      : {}),
  };
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
  vi.restoreAllMocks();
});

describe('Tiles dynamic-layer hot-path optimizations (RED-BEFORE -> GREEN-AFTER)', () => {
  it('blits cached viewport vignette via 4 disjoint border strips skipping the transparent center hole across Floors 1-5 while keeping 3-arg staticCanvas drawImage', () => {
    activeDom = installSpyDom('normal');
    const stage = createSpyCtx();

    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      const view = buildRichFloorView(floor);
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25);

      const staticCanvas = activeDom.findStaticCanvas();
      const vigCanvas = activeDom.findVignetteCanvas();
      expect(staticCanvas, `floor ${floor} static canvas`).toBeDefined();
      expect(vigCanvas, `floor ${floor} vignette canvas`).toBeDefined();

      stage.reset();
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.5);
      expect(stage.getSaveDepth()).toBe(0);
      expect(stage.counts.nonFinite).toBe(0);

      // Locked contract: staticTileCanvas remains a 3-arg drawImage(canvas, dx, dy)
      const staticBlits = stage.drawImages.filter((d) => d.img === staticCanvas);
      expect(staticBlits).toHaveLength(1);
      expect(staticBlits[0]?.argCount).toBe(3);

      // Hot-path optimization: vignette blits as 4 pairwise-disjoint 9-arg border strips
      const vigBlits = stage.drawImages.filter((d) => d.img === vigCanvas);
      expect(vigBlits, `floor ${floor} vignette border-strip count`).toHaveLength(4);

      const rects: { x: number; y: number; w: number; h: number }[] = [];
      let totalBlittedArea = 0;
      for (const blit of vigBlits) {
        expect(blit.argCount).toBe(9);
        const [sx, sy, sw, sh, dx, dy, dw, dh] = blit.args;
        expect(sx).toBe(dx);
        expect(sy).toBe(dy);
        expect(sw).toBe(dw);
        expect(sh).toBe(dh);
        expect(Number.isInteger(sx)).toBe(true);
        expect(Number.isInteger(sy)).toBe(true);
        expect(Number.isInteger(sw)).toBe(true);
        expect(Number.isInteger(sh)).toBe(true);
        expect(sw!).toBeGreaterThan(0);
        expect(sh!).toBeGreaterThan(0);
        expect(sx!).toBeGreaterThanOrEqual(0);
        expect(sy!).toBeGreaterThanOrEqual(0);
        expect(sx! + sw!).toBeLessThanOrEqual(VIEWPORT.width);
        expect(sy! + sh!).toBeLessThanOrEqual(VIEWPORT.height);
        rects.push({ x: sx!, y: sy!, w: sw!, h: sh! });
        totalBlittedArea += sw! * sh!;
      }

      // Pairwise interior-disjoint check
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i]!;
          const b = rects[j]!;
          const overlaps =
            a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
          expect(overlaps, `floor ${floor} vignette strips ${i} & ${j} must not overlap`).toBe(
            false,
          );
        }
      }

      // Skipped center hole must be >= 9.5% of viewport (>= 14% on 1F/3F/4F) and strictly inside innerR
      const fullArea = VIEWPORT.width * VIEWPORT.height;
      const skippedRatio = (fullArea - totalBlittedArea) / fullArea;
      const expectedMinSkip = floor === 2 ? 0.095 : floor === 5 ? 0.125 : 0.14;
      expect(skippedRatio).toBeGreaterThanOrEqual(expectedMinSkip);

      const topStrip = rects.find((r) => r.x === 0 && r.y === 0 && r.w === VIEWPORT.width)!;
      const botStrip = rects.find((r) => r.x === 0 && r.y > 0 && r.w === VIEWPORT.width)!;
      const leftStrip = rects.find((r) => r.x === 0 && r.y === topStrip.h)!;
      const rightStrip = rects.find((r) => r.x > 0 && r.y === topStrip.h)!;
      const holeLeft = leftStrip.w;
      const holeRight = rightStrip.x;
      const holeTop = topStrip.h;
      const holeBottom = botStrip.y;
      expect(totalBlittedArea + (holeRight - holeLeft) * (holeBottom - holeTop)).toBe(fullArea);

      const innerRatio = floor === 2 ? 0.3 : floor === 5 ? 0.34 : 0.36;
      const innerR = Math.min(VIEWPORT.width, VIEWPORT.height) * innerRatio;
      const cx = VIEWPORT.width * 0.5;
      const cy = VIEWPORT.height * 0.5;
      for (const [hx, hy] of [
        [holeLeft, holeTop],
        [holeRight, holeTop],
        [holeLeft, holeBottom],
        [holeRight, holeBottom],
      ] as const) {
        expect(Math.hypot(hx - cx, hy - cy)).toBeLessThan(innerR - 1);
      }
    }
  });

  it('precomputes Pass-3 candidate lights once per frame (50% fewer Math.sin calls), hoists globalAlpha reads per clip pass, and culls lights disjoint from tight emitted clip bounds', () => {
    activeDom = installSpyDom('normal');
    const stage = createSpyCtx();

    // Part A: 6 off-screen edge-grazing visible sconces (zero Pass 2b sconce Math.sin) + player light = 7 Pass-3 lights
    const wideW = 40;
    const wideH = 20;
    const wideCells: DungeonRenderCell[] = [];
    for (let y = 0; y < wideH; y += 1) {
      for (let x = 0; x < wideW; x += 1) {
        const isWall = x === 0 || y === 0 || x === wideW - 1 || y === wideH - 1 || (x === 8 && y === 10);
        const isEdgeLantern = x === 6 && y >= 7 && y <= 12;
        wideCells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: isEdgeLantern,
        });
      }
    }
    const viewA: DungeonRenderView = {
      floor: 1,
      width: wideW,
      height: wideH,
      playerX: 20,
      playerY: 10,
      cells: wideCells,
    };

    const vpOpts = { skipPlayerToken: true, cameraX: 20, cameraY: 10 } as const;
    // Warm caches
    drawDungeonViewport(stage.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.1, vpOpts);
    stage.reset();

    const sinSpy = vi.spyOn(Math, 'sin');
    drawDungeonViewport(stage.ctx, viewA, VIEWPORT.width, VIEWPORT.height, 0.35, vpOpts);
    // 6 lanterns + 1 player light = 7 candidate lights -> computed ONCE per frame (vs 14 on HEAD)
    expect(sinSpy.mock.calls.length).toBe(7);
    // Hoisted globalAlpha read: 1 guarded read per clip pass (2 passes * 3 property accesses = 6, vs 14 * 3 = 42 on HEAD)
    expect(stage.counts.globalAlphaReads).toBeLessThanOrEqual(8);
    sinSpy.mockRestore();

    // Part B: Tight emitted clip bounds culling when emittedCount > 0:
    // West wall column at x=1, y=2..5 + distant single wall at (12, 2).
    // Light A at (2, 3) overlaps west wall x=1 (so emitted wall bounds are x=[1..2]).
    // Light B (player light) at (7, 4) sits inside outer wall AABB [1..13]x[2..6] but strictly outside emitted walls [1..2]x[2..6].
    disposeTileCaches();
    const roomW = 14;
    const roomH = 8;
    const roomCells: DungeonRenderCell[] = [];
    for (let y = 0; y < roomH; y += 1) {
      for (let x = 0; x < roomW; x += 1) {
        const isWestWall = x === 1 && y >= 2 && y <= 5;
        const isFarEastCorner = x === 12 && y === 2;
        const isWall = isWestWall || isFarEastCorner;
        roomCells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: x === 2 && y === 3,
        });
      }
    }
    const viewB: DungeonRenderView = {
      floor: 1,
      width: roomW,
      height: roomH,
      playerX: 7,
      playerY: 4,
      cells: roomCells,
    };

    drawDungeonViewport(stage.ctx, viewB, VIEWPORT.width, VIEWPORT.height, 0.1, {
      skipPlayerToken: true,
    });
    stage.reset();
    drawDungeonViewport(stage.ctx, viewB, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });

    const lighterBlits = stage.drawImages.filter((d) => d.compositeOp === 'lighter');
    // Walkable pass emits 2 blits (Light A + Light B); wall pass emits ONLY 1 blit (Light A; Light B culled!)
    // On HEAD (42326b23), wall pass emitted 2 blits -> 4 total.
    expect(lighterBlits).toHaveLength(3);
  });

  it('culls off-screen padded Pass-2b animated floor seals and lantern sconces in cached static buffer pad', () => {
    activeDom = installSpyDom('normal');
    const stage = createSpyCtx();

    const makePadView = (withOffscreenAnimated: boolean): DungeonRenderView => {
      const w = 40;
      const h = 20;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const isOuter = x === 0 || y === 0 || x === w - 1 || y === h - 1;
          // At cameraX=20, cameraY=10, tileSize=48, originX=-344: gx=6 sits at tx=-56 (tx+48=-8 <= 0, inside 96px pad!)
          const isOffscreenSeal = withOffscreenAnimated && x === 6 && y === 8;
          const isOffscreenSconce = withOffscreenAnimated && x === 6 && y === 12;
          cells.push({
            x,
            y,
            walkable: !isOuter,
            fog: 'visible',
            marker: isOffscreenSeal ? 'exit' : 'none',
            hasLantern: isOffscreenSconce,
          });
        }
      }
      return {
        floor: 1,
        width: w,
        height: h,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    const vpOpts = { skipPlayerToken: true, cameraX: 20, cameraY: 10 } as const;

    // Baseline without off-screen animated tiles
    const baseView = makePadView(false);
    drawDungeonViewport(stage.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.1, vpOpts);
    stage.reset();
    drawDungeonViewport(stage.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);
    const basePass2bClips = stage.counts.clip;
    const basePass2bStrokes = stage.counts.stroke;

    // With off-screen padded animated exit seal + lantern sconce: Pass 2b must emit ZERO extra strokes/clips for them!
    disposeTileCaches();
    const padView = makePadView(true);
    drawDungeonViewport(stage.ctx, padView, VIEWPORT.width, VIEWPORT.height, 0.1, vpOpts);
    stage.reset();
    drawDungeonViewport(stage.ctx, padView, VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);

    // Note: offscreen sconce at gx=6 still emits Pass-3 walkable+wall light clips (2 clips),
    // whereas Pass 2b sconce clip + floor seal strokes must be 0!
    expect(stage.counts.stroke).toBe(basePass2bStrokes);
    // On HEAD, Pass 2b added +1 clip (offscreen sconce) + seal strokes (>= 3 strokes) + sconce strokes!
    expect(stage.counts.clip).toBeLessThanOrEqual(basePass2bClips + 2);
  });

  it('reduces 4F corrodeTide save/restore pairs to 1 per call and eliminates withAlpha/hashVisualSeed churn on hot paths', () => {
    const f4Theme = getFloorTheme(4);
    const cells: DungeonRenderCell[] = [
      { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 3, y: 2, walkable: true, fog: 'visible', marker: 'relic', hasLantern: false },
      { x: 4, y: 2, walkable: true, fog: 'explored', marker: 'none', hasLantern: false },
    ];
    const gridW = 8;
    const gridH = 6;
    const mask = new Array<boolean>(gridW * gridH).fill(false);
    mask[2 * gridW + 2] = true;
    mask[2 * gridW + 3] = true;
    mask[2 * gridW + 4] = true;

    const withAlphaSpy = vi.spyOn(paletteMod, 'withAlpha');

    for (const phase of ['calm', 'warning', 'surge'] as const) {
      const spy = createSpyCtx();
      withAlphaSpy.mockClear();
      drawCorrodeTideOverlay(
        spy.ctx,
        { phase, floodedMask: mask },
        gridW,
        gridH,
        cells.slice(0, 2),
        0,
        0,
        48,
        f4Theme,
        0.5,
        null,
        null,
        cells,
      );
      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.counts.nonFinite).toBe(0);
      // Patched uses 1 outer save/restore across calm/warning/surge (HEAD used 2/3/2)
      expect(spy.counts.save, `corrodeTide phase=${phase} save count`).toBe(1);
      expect(spy.counts.restore, `corrodeTide phase=${phase} restore count`).toBe(1);
      // Zero withAlpha calls for standard 4F theme
      expect(withAlphaSpy.mock.calls.length, `corrodeTide phase=${phase} withAlpha calls`).toBe(0);
    }

    // Walls with static room seals (suppressing floorThemes.ts cap relief) & hidden fog across ALL 5 floors emit 0 withAlpha calls
    // (on HEAD: >= 12 withAlpha calls per wall + 1 per hidden glint + 2 per seal = > 150 calls!)
    const tileSpy = createSpyCtx();
    withAlphaSpy.mockClear();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      drawDungeonTile(
        tileSpy.ctx,
        {
          floor,
          gridX: 2,
          gridY: 2,
          walkable: false,
          fog: 'visible',
          marker: 'vault',
          hasLantern: false,
        },
        0,
        0,
        48,
        0.25,
      );
      drawDungeonTile(
        tileSpy.ctx,
        {
          floor,
          gridX: 3,
          gridY: 3,
          walkable: false,
          fog: 'explored',
          marker: 'entrance',
          hasLantern: false,
        },
        48,
        0,
        48,
        0.25,
      );
      drawDungeonTile(
        tileSpy.ctx,
        {
          floor,
          gridX: 0,
          gridY: 0,
          walkable: true,
          fog: 'hidden',
          marker: 'none',
          hasLantern: false,
        },
        0,
        96,
        48,
        0,
      );
    }
    expect(withAlphaSpy.mock.calls.length).toBe(0);

    // Custom non-preset palette still falls back cleanly to withAlpha without crashing
    const customTheme = {
      ...f4Theme,
      palette: {
        ...f4Theme.palette,
        accentBright: '#55CC99',
        accentMid: '#339977',
      },
    };
    withAlphaSpy.mockClear();
    const customSpy = createSpyCtx();
    drawCorrodeTideOverlay(
      customSpy.ctx,
      { phase: 'surge', floodedMask: mask },
      gridW,
      gridH,
      cells.slice(0, 2),
      0,
      0,
      48,
      customTheme,
      0.5,
      null,
      null,
      cells,
    );
    expect(withAlphaSpy.mock.calls.length).toBeGreaterThan(0);
    expect(customSpy.getSaveDepth()).toBe(0);
    withAlphaSpy.mockRestore();

    // Hidden fog tile hashing uses zero-alloc hashGridSeed (0 hashVisualSeed calls) with bit-identical glint positions
    const hashSpy = vi.spyOn(coordsMod, 'hashVisualSeed');
    const hiddenSpy = createSpyCtx();
    for (let gy = 0; gy < 12; gy += 1) {
      for (let gx = 0; gx < 12; gx += 1) {
        const expectedHash = coordsMod.hashVisualSeed(`fog:${gx}:${gy}`);
        hashSpy.mockClear();
        hiddenSpy.reset();
        drawDungeonTile(
          hiddenSpy.ctx,
          {
            floor: 2,
            gridX: gx,
            gridY: gy,
            walkable: true,
            fog: 'hidden',
            marker: 'none',
            hasLantern: false,
          },
          gx * 48,
          gy * 48,
          48,
          0,
        );
        expect(hashSpy.mock.calls.length).toBe(0);
        if ((expectedHash & 3) === 0) {
          expect(hiddenSpy.fillRects).toHaveLength(2);
          const glint = hiddenSpy.fillRects[1]!;
          expect(glint.x).toBe(gx * 48 + Math.round((((expectedHash >>> 2) % 60) + 20) * 48 * 0.01));
          expect(glint.y).toBe(gy * 48 + Math.round((((expectedHash >>> 9) % 60) + 20) * 48 * 0.01));
        } else {
          expect(hiddenSpy.fillRects).toHaveLength(1);
        }
      }
    }
    hashSpy.mockRestore();
  });

  it('caches player cloak gradient across frames and evicts cleanly on releaseTileContextCaches and disposeTileCaches', () => {
    const spy = createSpyCtx();
    for (let i = 0; i < 5; i += 1) {
      drawPlayerToken(spy.ctx, 200 + i * 2, 180, 48, i * 0.2);
    }
    expect(spy.getSaveDepth()).toBe(0);
    expect(spy.counts.linearGrad).toBe(1);

    releaseTileContextCaches(spy.ctx);
    drawPlayerToken(spy.ctx, 200, 180, 48, 1.0);
    expect(spy.counts.linearGrad).toBe(2);

    disposeTileCaches();
    drawPlayerToken(spy.ctx, 200, 180, 48, 1.2);
    expect(spy.counts.linearGrad).toBe(3);
  });

  it('maintains semantic Canvas2D parity across Floors 1-5, corridor lanterns, 3F patrolLanterns, 4F corrodeTide, all 11 markers, and reducedMotion (t=0)', () => {
    const scenarios: readonly {
      readonly label: string;
      readonly view: DungeonRenderView;
      readonly timeSec: number;
    }[] = [
      { label: '1F animated', view: buildRichFloorView(1), timeSec: 0.73 },
      { label: '1F reducedMotion', view: buildRichFloorView(1), timeSec: 0 },
      { label: '2F animated', view: buildRichFloorView(2), timeSec: 0.73 },
      {
        label: '3F patrolLanterns animated',
        view: buildRichFloorView(3, { includePatrols: true }),
        timeSec: 0.73,
      },
      {
        label: '3F patrolLanterns reducedMotion',
        view: buildRichFloorView(3, { includePatrols: true }),
        timeSec: 0,
      },
      {
        label: '4F corrodeTide calm',
        view: buildRichFloorView(4, { tidePhase: 'calm' }),
        timeSec: 0.73,
      },
      {
        label: '4F corrodeTide warning',
        view: buildRichFloorView(4, { tidePhase: 'warning' }),
        timeSec: 0.73,
      },
      {
        label: '4F corrodeTide surge',
        view: buildRichFloorView(4, { tidePhase: 'surge' }),
        timeSec: 0.73,
      },
      {
        label: '4F corrodeTide reducedMotion',
        view: buildRichFloorView(4, { tidePhase: 'surge' }),
        timeSec: 0,
      },
      { label: '5F bell gallery animated', view: buildRichFloorView(5), timeSec: 0.73 },
    ];

    for (const sc of scenarios) {
      disposeTileCaches();
      // Direct fallback mode (no document)
      const directCtx = createSpyCtx({ omitDrawImage: true });
      drawDungeonViewport(directCtx.ctx, sc.view, VIEWPORT.width, VIEWPORT.height, sc.timeSec);
      expect(directCtx.getSaveDepth(), `${sc.label} direct saveDepth`).toBe(0);
      expect(directCtx.ctx.globalAlpha, `${sc.label} direct alpha`).toBe(1);
      expect(directCtx.ctx.globalCompositeOperation, `${sc.label} direct comp`).toBe('source-over');
      expect(directCtx.counts.nonFinite, `${sc.label} direct nonFinite`).toBe(0);

      // Cached DOM mode (warm hit on 2nd frame)
      activeDom = installSpyDom('normal');
      const cachedCtx = createSpyCtx();
      drawDungeonViewport(cachedCtx.ctx, sc.view, VIEWPORT.width, VIEWPORT.height, sc.timeSec);
      const staticCanvas = activeDom.findStaticCanvas();
      expect(staticCanvas, `${sc.label} static canvas`).toBeDefined();

      staticCanvas!.ctxHandle.reset();
      cachedCtx.reset();
      const withAlphaSpy = vi.spyOn(paletteMod, 'withAlpha');
      drawDungeonViewport(cachedCtx.ctx, sc.view, VIEWPORT.width, VIEWPORT.height, sc.timeSec);

      expect(cachedCtx.getSaveDepth(), `${sc.label} cached saveDepth`).toBe(0);
      expect(cachedCtx.ctx.globalAlpha, `${sc.label} cached alpha`).toBe(1);
      expect(cachedCtx.ctx.globalCompositeOperation, `${sc.label} cached comp`).toBe('source-over');
      expect(cachedCtx.counts.nonFinite, `${sc.label} cached nonFinite`).toBe(0);
      expect(staticCanvas!.ctxHandle.counts.fillRect, `${sc.label} static hit fillRect`).toBe(0);
      expect(staticCanvas!.ctxHandle.counts.stroke, `${sc.label} static hit stroke`).toBe(0);
      expect(withAlphaSpy.mock.calls.length, `${sc.label} steady-state withAlpha`).toBe(0);
      withAlphaSpy.mockRestore();

      // Lighter Pass-3 pool emitted in both direct & cached modes
      expect(directCtx.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);
      expect(cachedCtx.ops.some((o) => o.compositeOp === 'lighter')).toBe(true);

      // Clean up DOM between scenarios
      disposeTileCaches();
      activeDom.restore();
      activeDom = null;
    }
  });

  it('guards boundary inputs (NaN/Infinity/0/tiny/non-integer viewports), missing optional ctx methods, mid-Pass-3 throws, and context loss cleanup', () => {
    activeDom = installSpyDom('normal');
    const baseView = buildRichFloorView(4, { tidePhase: 'warning', includePatrols: true });

    // 1. Invalid viewport dimensions & non-finite time/camera/player -> no throw, saveDepth=0, nonFinite=0
    const spy = createSpyCtx();
    for (const [w, h] of [
      [0, 720],
      [1280, 0],
      [-100, 720],
      [Number.NaN, 720],
      [1280, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.NaN],
    ] as const) {
      expect(() => drawDungeonViewport(spy.ctx, baseView, w, h, Number.NaN)).not.toThrow();
      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.counts.nonFinite).toBe(0);
    }

    const badGridView: DungeonRenderView = {
      ...baseView,
      width: 0,
      height: 0,
      playerX: Number.NaN,
      playerY: Number.POSITIVE_INFINITY,
    };
    expect(() =>
      drawDungeonViewport(spy.ctx, badGridView, VIEWPORT.width, VIEWPORT.height, Number.NaN, {
        cameraX: Number.NaN,
        cameraY: Number.POSITIVE_INFINITY,
      }),
    ).not.toThrow();
    expect(spy.getSaveDepth()).toBe(0);
    expect(spy.counts.nonFinite).toBe(0);

    // 2. Tiny viewport where vignette useBorderStrips === false falls back cleanly to 3-arg drawImage
    disposeTileCaches();
    spy.reset();
    drawDungeonViewport(spy.ctx, baseView, 6, 4, 0.2);
    const tinyVig = activeDom.findVignetteCanvas(6, 4);
    expect(tinyVig).toBeDefined();
    const tinyVigBlits = spy.drawImages.filter((d) => d.img === tinyVig);
    expect(tinyVigBlits).toHaveLength(1);
    expect(tinyVigBlits[0]?.argCount).toBe(3);
    expect(spy.getSaveDepth()).toBe(0);
    expect(spy.counts.nonFinite).toBe(0);

    // 3. Fractional non-integer viewport -> integer-aligned strips & finite coords
    disposeTileCaches();
    spy.reset();
    drawDungeonViewport(spy.ctx, baseView, 640.5, 360.5, 0.2);
    expect(spy.getSaveDepth()).toBe(0);
    expect(spy.counts.nonFinite).toBe(0);

    // 4. Missing optional ctx methods (no setLineDash / drawImage / ellipse / roundRect)
    disposeTileCaches();
    const minimalSpy = createSpyCtx({ omitOptionalMethods: true });
    expect(() =>
      drawDungeonViewport(minimalSpy.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.4),
    ).not.toThrow();
    expect(minimalSpy.getSaveDepth()).toBe(0);
    expect(minimalSpy.counts.nonFinite).toBe(0);

    // 5. Mid-Pass-3 drawImage throw unwinds globalAlpha, saveDepth & scratch arrays cleanly
    disposeTileCaches();
    const throwingSpy = createSpyCtx({ throwOnLighterDrawImageAt: 2 });
    expect(() =>
      drawDungeonViewport(throwingSpy.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.4),
    ).toThrow('injected Pass-3 drawImage failure #2');
    expect(throwingSpy.getSaveDepth()).toBe(0);
    expect(throwingSpy.ctx.globalAlpha).toBe(1);
    expect(throwingSpy.ctx.globalCompositeOperation).toBe('source-over');

    // Subsequent clean frame renders identically with no leaked scratch lights
    const cleanSpyA = createSpyCtx();
    drawDungeonViewport(cleanSpyA.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.4);
    const cleanLightCountAfterThrow = cleanSpyA.drawImages.filter(
      (d) => d.compositeOp === 'lighter',
    ).length;

    disposeTileCaches();
    const cleanSpyB = createSpyCtx();
    drawDungeonViewport(cleanSpyB.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.4);
    const freshLightCount = cleanSpyB.drawImages.filter((d) => d.compositeOp === 'lighter').length;
    expect(cleanLightCountAfterThrow).toBe(freshLightCount);

    // 6. Context loss (getContext('2d') returns null) & cache disposal zero all backing canvases
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom('null');
    const fallbackSpy = createSpyCtx();
    expect(() =>
      drawDungeonViewport(fallbackSpy.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.5),
    ).not.toThrow();
    expect(fallbackSpy.getSaveDepth()).toBe(0);
    expect(activeDom.canvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // 7. releaseTileFloorCache + disposeTileCaches zero every allocated offscreen canvas
    activeDom.restore();
    activeDom = installSpyDom('normal');
    const liveSpy = createSpyCtx();
    drawDungeonViewport(liveSpy.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0.5);
    expect(activeDom.canvases.some((c) => c.width > 0 && c.height > 0)).toBe(true);
    releaseTileFloorCache({ preserveCanvasBacking: true });
    disposeTileCaches();
    expect(activeDom.canvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('O1: keeps player cloak gradient cache strictly inside WeakMap without strong module-level ctx/grad retention', () => {
    const tilesSource = readFileSync(resolve(process.cwd(), 'src/render/tiles.ts'), 'utf8');
    expect(tilesSource).not.toMatch(/\blastPlayerCloakCtx\b/);
    expect(tilesSource).not.toMatch(/\blastPlayerCloakGrad\b/);

    const ctxA = createSpyCtx();
    const ctxB = createSpyCtx();
    drawPlayerToken(ctxA.ctx, 100, 100, 48, 0.2);
    const gradsAfterFirstA = ctxA.counts.linearGrad;
    expect(gradsAfterFirstA).toBeGreaterThanOrEqual(1);

    // Same ctx + size hits WeakMap cache with zero new linear gradients
    drawPlayerToken(ctxA.ctx, 140, 120, 48, 0.4);
    expect(ctxA.counts.linearGrad).toBe(gradsAfterFirstA);

    // Separate short-lived ctxB builds its own gradient without interfering with ctxA
    drawPlayerToken(ctxB.ctx, 80, 80, 48, 0.2);
    expect(ctxB.counts.linearGrad).toBe(gradsAfterFirstA);

    // Releasing ctxA drops its WeakMap entry cleanly
    releaseTileContextCaches(ctxA.ctx);
    drawPlayerToken(ctxA.ctx, 100, 100, 48, 0.6);
    expect(ctxA.counts.linearGrad).toBe(gradsAfterFirstA * 2);
  });

  it('O2: falls back to single 3-arg vignette drawImage under fractional/scaled/rotated transforms, throwing getTransform, clamped backing canvas, or >16384 dims', () => {
    activeDom = installSpyDom('normal');
    const view = buildRichFloorView(1);

    // 1. Non-identity / fractional DPR / sub-pixel / rotated / throwing getTransform -> 1x 3-arg drawImage (zero seam)
    const unsafeTransforms: readonly {
      readonly label: string;
      readonly getTransform: () => unknown;
    }[] = [
      { label: '1.25x fractional DPR', getTransform: () => ({ a: 1.25, b: 0, c: 0, d: 1.25, e: 0, f: 0 }) },
      { label: '1.5x fractional DPR', getTransform: () => ({ a: 1.5, b: 0, c: 0, d: 1.5, e: 0, f: 0 }) },
      { label: '2x HiDPI scale', getTransform: () => ({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }) },
      { label: 'sub-pixel translate', getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0.5, f: 0.5 }) },
      { label: 'rotated transform', getTransform: () => ({ a: 1, b: 0.1, c: -0.1, d: 1, e: 0, f: 0 }) },
      {
        label: 'throwing getTransform',
        getTransform: () => {
          throw new Error('getTransform unavailable');
        },
      },
    ];

    for (const tc of unsafeTransforms) {
      disposeTileCaches();
      const stage = createSpyCtx();
      (stage.ctx as unknown as Record<string, unknown>).getTransform = tc.getTransform;
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25);
      const vigCanvas = activeDom.findVignetteCanvas();
      expect(vigCanvas, tc.label).toBeDefined();
      const vigBlits = stage.drawImages.filter((d) => d.img === vigCanvas);
      expect(vigBlits, `${tc.label} must use single 3-arg vignette blit`).toHaveLength(1);
      expect(vigBlits[0]?.argCount, tc.label).toBe(3);
    }

    // 2. Identity & integer-translate transforms preserve 4-strip border blit fast path
    for (const safeM of [
      { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
      { a: 1, b: 0, c: 0, d: 1, e: 12, f: -8 },
    ] as const) {
      disposeTileCaches();
      const stage = createSpyCtx();
      (stage.ctx as unknown as Record<string, unknown>).getTransform = () => safeM;
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25);
      const vigCanvas = activeDom.findVignetteCanvas();
      expect(vigCanvas).toBeDefined();
      const vigBlits = stage.drawImages.filter((d) => d.img === vigCanvas);
      expect(vigBlits).toHaveLength(4);
      expect(vigBlits.every((b) => b.argCount === 9)).toBe(true);
    }

    // 3. Clamped backing canvas (browser clamps width to 256 when assigned 1280) -> single 3-arg fallback
    disposeTileCaches();
    activeDom.restore();
    activeDom = null;
    const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let clampedVigCanvas: unknown = null;
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement(tag: string) {
            if (tag !== 'canvas') return null;
            let cw = 0;
            let ch = 0;
            const handle = createSpyCtx();
            const fake = {
              get width() {
                return cw;
              },
              set width(v: number) {
                cw = Math.min(256, Math.max(0, Math.floor(v)));
              },
              get height() {
                return ch;
              },
              set height(v: number) {
                ch = Math.min(256, Math.max(0, Math.floor(v)));
              },
              getContext(kind: string) {
                return kind === '2d' ? handle.ctx : null;
              },
            };
            clampedVigCanvas = fake;
            return fake;
          },
        },
      });
      const stage = createSpyCtx();
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25);
      expect(clampedVigCanvas).not.toBeNull();
      const vigBlits = stage.drawImages.filter((d) => d.img === clampedVigCanvas);
      expect(vigBlits).toHaveLength(1);
      expect(vigBlits[0]?.argCount).toBe(3);
    } finally {
      disposeTileCaches();
      if (savedDoc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    }

    // 4. Huge >16384 viewport -> single 3-arg fallback (never out-of-bounds 9-arg rects)
    activeDom = installSpyDom('normal');
    const hugeStage = createSpyCtx();
    drawDungeonViewport(hugeStage.ctx, view, 20000, 12000, 0.25);
    const hugeVig = activeDom.findVignetteCanvas(20000, 12000);
    expect(hugeVig).toBeDefined();
    const hugeVigBlits = hugeStage.drawImages.filter((d) => d.img === hugeVig);
    expect(hugeVigBlits).toHaveLength(1);
    expect(hugeVigBlits[0]?.argCount).toBe(3);
  });
});
