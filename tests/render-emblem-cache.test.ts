import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RoomMarker } from '../src/render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import {
  MAX_EMBLEM_CACHE_BYTES,
  MAX_EMBLEM_CACHE_ENTRIES,
  disposeEmblemCaches,
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  getEmblemCacheStats,
  type StatusGlyphKind,
} from '../src/render/emblems';
import { PALETTE, type ClanId, type ElementId } from '../src/render/palette';
import type { RelicCategory } from '../src/sim/index';

interface MockTransformMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface RecordedDrawImage {
  readonly image: MockCanvasElement;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

interface MockCanvas2DOptions {
  omitDrawImage?: boolean;
  throwOnDrawImage?: boolean;
  onDrawImage?: (image: MockCanvasElement) => void;
  omitBeginPath?: boolean;
  throwOnBeginPath?: boolean;
  onBeginPath?: () => void;
  initialTransform?: MockTransformMatrix | null;
  omitGetTransform?: boolean;
  throwOnGetTransform?: boolean;
  onGetTransform?: () => void;
  throwOnSetLineDash?: boolean;
  omitCurves?: boolean;
  initialGlobalAlpha?: number;
  initialCompositeOp?: GlobalCompositeOperation;
  initialImageSmoothingEnabled?: boolean;
  initialFillStyle?: string;
  initialStrokeStyle?: string;
  initialLineWidth?: number;
  initialLineDash?: readonly number[];
}

interface MockCanvas2DRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly pathOps: string[];
  readonly paintOps: string[];
  readonly fillStylesPainted: string[];
  readonly strokeStylesPainted: string[];
  readonly drawImages: RecordedDrawImage[];
  readonly emptyDashRefs: Array<readonly number[]>;
  readonly getSaveDepth: () => number;
  readonly getInitialGlobalAlphaAtFirstPaint: () => number | null;
  readonly getMinPaintedCoord: () => number;
  readonly getMaxPaintedCoord: () => number;
  readonly getCurrentLineDash: () => readonly number[];
  readonly setTransformMatrix: (m: MockTransformMatrix | null) => void;
  readonly reset: () => void;
}

interface MockCanvasElement {
  width: number;
  height: number;
  readonly maxWidthSet: () => number;
  readonly maxHeightSet: () => number;
  readonly widthHistory: number[];
  readonly heightHistory: number[];
  readonly ctxRecord: MockCanvas2DRecord;
  setThrowOnZeroDimensions(opts: { width?: boolean; height?: boolean }): void;
  setOnZeroWidth(cb?: () => void): void;
  getContext(type: string): CanvasRenderingContext2D | null;
}

function createMockCanvas2D(options?: MockCanvas2DOptions): MockCanvas2DRecord {
  const pathOps: string[] = [];
  const paintOps: string[] = [];
  const fillStylesPainted: string[] = [];
  const strokeStylesPainted: string[] = [];
  const drawImages: RecordedDrawImage[] = [];
  const emptyDashRefs: Array<readonly number[]> = [];

  let saveDepth = 0;
  let globalAlpha = options?.initialGlobalAlpha ?? 1;
  let globalCompositeOperation: GlobalCompositeOperation =
    options?.initialCompositeOp ?? 'source-over';
  let imageSmoothingEnabled = options?.initialImageSmoothingEnabled ?? true;
  let firstPaintGlobalAlpha: number | null = null;
  let lineWidth = options?.initialLineWidth ?? 1;
  let miterLimit = 10;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let fillStyle = options?.initialFillStyle ?? '';
  let strokeStyle = options?.initialStrokeStyle ?? '';
  let currentLineDash: readonly number[] = options?.initialLineDash
    ? [...options.initialLineDash]
    : [];

  let scaleX = 1;
  let scaleY = 1;
  let tx = 0;
  let ty = 0;
  const stateStack: Array<{
    scaleX: number;
    scaleY: number;
    tx: number;
    ty: number;
    globalAlpha: number;
    globalCompositeOperation: GlobalCompositeOperation;
    imageSmoothingEnabled: boolean;
    lineWidth: number;
    miterLimit: number;
    lineCap: string;
    lineJoin: string;
    fillStyle: string;
    strokeStyle: string;
    currentLineDash: readonly number[];
  }> = [];

  let minPainted = Number.POSITIVE_INFINITY;
  let maxPainted = Number.NEGATIVE_INFINITY;
  let transformMatrix: MockTransformMatrix | null =
    options?.initialTransform !== undefined
      ? options.initialTransform
      : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  const recordPoint = (lx: number, ly: number, extraRadius = 0): void => {
    const wx = tx + lx * scaleX;
    const wy = ty + ly * scaleY;
    const padX = extraRadius * Math.abs(scaleX);
    const padY = extraRadius * Math.abs(scaleY);
    if (wx - padX < minPainted) minPainted = wx - padX;
    if (wy - padY < minPainted) minPainted = wy - padY;
    if (wx + padX > maxPainted) maxPainted = wx + padX;
    if (wy + padY > maxPainted) maxPainted = wy + padY;
  };

  const recordPaint = (op: string): void => {
    paintOps.push(op);
    if (op === 'fill' || op === 'fillRect') {
      fillStylesPainted.push(fillStyle);
    } else if (op === 'stroke' || op === 'strokeRect') {
      strokeStylesPainted.push(strokeStyle);
    }
    if (firstPaintGlobalAlpha === null) {
      firstPaintGlobalAlpha = globalAlpha;
    }
  };

  const rawCtx: Record<string, unknown> = {
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    get imageSmoothingEnabled() {
      return imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(v: boolean) {
      imageSmoothingEnabled = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    save() {
      saveDepth += 1;
      stateStack.push({
        scaleX,
        scaleY,
        tx,
        ty,
        globalAlpha,
        globalCompositeOperation,
        imageSmoothingEnabled,
        lineWidth,
        miterLimit,
        lineCap,
        lineJoin,
        fillStyle,
        strokeStyle,
        currentLineDash: [...currentLineDash],
      });
    },
    restore() {
      saveDepth -= 1;
      const prev = stateStack.pop();
      if (prev !== undefined) {
        scaleX = prev.scaleX;
        scaleY = prev.scaleY;
        tx = prev.tx;
        ty = prev.ty;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        imageSmoothingEnabled = prev.imageSmoothingEnabled;
        lineWidth = prev.lineWidth;
        miterLimit = prev.miterLimit;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        currentLineDash = [...prev.currentLineDash];
      }
    },
    translate(x: number, y: number) {
      tx += x * scaleX;
      ty += y * scaleY;
    },
    scale(sx: number, sy: number) {
      scaleX *= sx;
      scaleY *= sy;
    },
    setLineDash(segments: readonly number[]) {
      if (options?.throwOnSetLineDash) {
        throw new Error('setLineDash unsupported in mock');
      }
      currentLineDash = [...segments];
      if (segments.length === 0) {
        emptyDashRefs.push(segments);
      }
    },
    getLineDash() {
      return [...currentLineDash];
    },
    closePath() {
      pathOps.push('closePath');
    },
    moveTo(x: number, y: number) {
      pathOps.push('moveTo');
      recordPoint(x, y, lineWidth * 0.5);
    },
    lineTo(x: number, y: number) {
      pathOps.push('lineTo');
      recordPoint(x, y, lineWidth * 0.5);
    },
    arc(x: number, y: number, r: number) {
      pathOps.push('arc');
      recordPoint(x, y, r + lineWidth * 0.5);
    },
    fill() {
      recordPaint('fill');
    },
    stroke() {
      recordPaint('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number) {
      pathOps.push('fillRect');
      recordPoint(x, y);
      recordPoint(x + w, y + h);
      recordPaint('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      pathOps.push('strokeRect');
      recordPoint(x, y, lineWidth * 0.5);
      recordPoint(x + w, y + h, lineWidth * 0.5);
      recordPaint('strokeRect');
    },
  };

  if (!options?.omitBeginPath) {
    rawCtx.beginPath = () => {
      if (options?.onBeginPath !== undefined) {
        options.onBeginPath();
      }
      if (options?.throwOnBeginPath) {
        throw new Error('beginPath failed in mock');
      }
      pathOps.push('beginPath');
    };
  }

  if (!options?.omitCurves) {
    rawCtx.quadraticCurveTo = (cpx: number, cpy: number, x: number, y: number) => {
      pathOps.push('quadraticCurveTo');
      recordPoint(cpx, cpy, lineWidth * 0.5);
      recordPoint(x, y, lineWidth * 0.5);
    };
    rawCtx.bezierCurveTo = (
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ) => {
      pathOps.push('bezierCurveTo');
      recordPoint(cp1x, cp1y, lineWidth * 0.5);
      recordPoint(cp2x, cp2y, lineWidth * 0.5);
      recordPoint(x, y, lineWidth * 0.5);
    };
  }

  if (!options?.omitDrawImage) {
    rawCtx.drawImage = (
      image: MockCanvasElement,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ) => {
      if (options?.onDrawImage !== undefined) {
        options.onDrawImage(image);
      }
      if (options?.throwOnDrawImage) {
        throw new Error('drawImage failed in mock');
      }
      drawImages.push({ image, dx, dy, dw, dh });
    };
  }

  if (!options?.omitGetTransform) {
    rawCtx.getTransform = () => {
      if (options?.onGetTransform !== undefined) {
        options.onGetTransform();
      }
      if (options?.throwOnGetTransform) {
        throw new Error('getTransform unavailable in mock');
      }
      return transformMatrix;
    };
  }

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    pathOps,
    paintOps,
    fillStylesPainted,
    strokeStylesPainted,
    drawImages,
    emptyDashRefs,
    getSaveDepth: () => saveDepth,
    getInitialGlobalAlphaAtFirstPaint: () => firstPaintGlobalAlpha,
    getMinPaintedCoord: () => minPainted,
    getMaxPaintedCoord: () => maxPainted,
    getCurrentLineDash: () => [...currentLineDash],
    setTransformMatrix: (m) => {
      transformMatrix = m;
    },
    reset: () => {
      pathOps.length = 0;
      paintOps.length = 0;
      fillStylesPainted.length = 0;
      strokeStylesPainted.length = 0;
      drawImages.length = 0;
      emptyDashRefs.length = 0;
      firstPaintGlobalAlpha = null;
      minPainted = Number.POSITIVE_INFINITY;
      maxPainted = Number.NEGATIVE_INFINITY;
    },
  };
}

interface StubbedOffscreenCanvasHandle {
  readonly canvases: MockCanvasElement[];
  setReturnNullContext(flag: boolean): void;
  setThrowOnConstruct(flag: boolean): void;
  setThrowOnGetContext(flag: boolean): void;
  setThrowOnZeroDimensionsForNew(opts?: { width?: boolean; height?: boolean }): void;
  setOnConstruct(cb?: (canvas: MockCanvasElement) => void): void;
  setOnGetContext(cb?: (canvas: MockCanvasElement) => void): void;
  setOffscreenCtxOptions(opts?: MockCanvas2DOptions): void;
  restore(): void;
}

function installOffscreenCanvasStub(): StubbedOffscreenCanvasHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  const canvases: MockCanvasElement[] = [];
  let returnNullContext = false;
  let throwOnConstruct = false;
  let throwOnGetContext = false;
  let throwOnZeroForNew: { width?: boolean; height?: boolean } | undefined;
  let onConstruct: ((canvas: MockCanvasElement) => void) | undefined;
  let onGetContext: ((canvas: MockCanvasElement) => void) | undefined;
  let offscreenCtxOptions: MockCanvas2DOptions | undefined;

  class MockOffscreenCanvas implements MockCanvasElement {
    private _width: number;
    private _height: number;
    private _maxW: number;
    private _maxH: number;
    private throwOnZeroWidth: boolean;
    private throwOnZeroHeight: boolean;
    private onZeroWidth?: () => void;
    public readonly widthHistory: number[];
    public readonly heightHistory: number[];
    public readonly ctxRecord: MockCanvas2DRecord;

    constructor(initialWidth: number, initialHeight: number) {
      if (throwOnConstruct) {
        throw new Error('OffscreenCanvas constructor blocked in test');
      }
      this._width = initialWidth;
      this._height = initialHeight;
      this._maxW = initialWidth;
      this._maxH = initialHeight;
      this.throwOnZeroWidth = throwOnZeroForNew?.width === true;
      this.throwOnZeroHeight = throwOnZeroForNew?.height === true;
      this.widthHistory = [initialWidth];
      this.heightHistory = [initialHeight];
      this.ctxRecord = createMockCanvas2D(offscreenCtxOptions);
      canvases.push(this);
      if (onConstruct !== undefined) {
        onConstruct(this);
      }
    }

    get width(): number {
      return this._width;
    }

    set width(v: number) {
      if (v === 0 && this.throwOnZeroWidth) {
        throw new Error('width=0 blocked on hostile OffscreenCanvas stub');
      }
      this._width = v;
      this.widthHistory.push(v);
      if (v > this._maxW) this._maxW = v;
      if (v === 0 && this.onZeroWidth !== undefined) {
        this.onZeroWidth();
      }
    }

    get height(): number {
      return this._height;
    }

    set height(v: number) {
      if (v === 0 && this.throwOnZeroHeight) {
        throw new Error('height=0 blocked on hostile OffscreenCanvas stub');
      }
      this._height = v;
      this.heightHistory.push(v);
      if (v > this._maxH) this._maxH = v;
    }

    maxWidthSet = (): number => this._maxW;
    maxHeightSet = (): number => this._maxH;

    setThrowOnZeroDimensions(opts: { width?: boolean; height?: boolean }): void {
      this.throwOnZeroWidth = opts.width === true;
      this.throwOnZeroHeight = opts.height === true;
    }

    setOnZeroWidth(cb?: () => void): void {
      this.onZeroWidth = cb;
    }

    getContext(type: string): CanvasRenderingContext2D | null {
      if (onGetContext !== undefined) {
        onGetContext(this);
      }
      if (throwOnGetContext) {
        throw new Error('getContext threw in test');
      }
      if (type !== '2d' || returnNullContext) {
        return null;
      }
      return this.ctxRecord.ctx;
    }
  }

  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    configurable: true,
    writable: true,
    value: MockOffscreenCanvas,
  });

  return {
    canvases,
    setReturnNullContext(flag: boolean) {
      returnNullContext = flag;
    },
    setThrowOnConstruct(flag: boolean) {
      throwOnConstruct = flag;
    },
    setThrowOnGetContext(flag: boolean) {
      throwOnGetContext = flag;
    },
    setThrowOnZeroDimensionsForNew(opts?: { width?: boolean; height?: boolean }) {
      throwOnZeroForNew = opts;
    },
    setOnConstruct(cb?: (canvas: MockCanvasElement) => void) {
      onConstruct = cb;
    },
    setOnGetContext(cb?: (canvas: MockCanvasElement) => void) {
      onGetContext = cb;
    },
    setOffscreenCtxOptions(opts?: MockCanvas2DOptions) {
      offscreenCtxOptions = opts;
    },
    restore() {
      if (prevDescriptor === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevDescriptor);
      }
    },
  };
}

const ALL_CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const ALL_ROOM_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
];
const ALL_STATUS_GLYPHS: readonly StatusGlyphKind[] = [
  'shield',
  'weakness',
  'hostility',
  'charge',
  'ally',
  'foe',
];
const ALL_RELIC_CATEGORIES: readonly RelicCategory[] = ['combat', 'dungeon', 'pact'];

let activeOffscreenStub: StubbedOffscreenCanvasHandle | null = null;

afterEach(() => {
  disposeEmblemCaches();
  disposeCreatureCaches();
  if (activeOffscreenStub !== null) {
    activeOffscreenStub.restore();
    activeOffscreenStub = null;
  }
});

describe('Emblem offscreen bitmap LRU cache pipeline', () => {
  it('caches all 5 emblem categories (all 29 icons) across sizes [11, 12, 16, 24, 32] and monochrome false/true with 0 clipping and 0 destination vector ops on hit', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const totalIcons =
      ALL_CLANS.length +
      ALL_ELEMENTS.length +
      ALL_ROOM_MARKERS.length +
      ALL_STATUS_GLYPHS.length +
      ALL_RELIC_CATEGORIES.length;
    expect(totalIcons).toBe(29);

    const sizes = [11, 12, 16, 24, 32] as const;
    const modes = [false, true] as const;

    const verifyMissThenHit = (
      drawFn: (ctx: CanvasRenderingContext2D, cx: number, cy: number) => void,
      label: string,
    ): void => {
      const dest = createMockCanvas2D({ initialGlobalAlpha: 0.45 });
      const canvasesBefore = activeOffscreenStub!.canvases.length;
      const statsBefore = getEmblemCacheStats();

      // 1st call -> cache miss: builds 1 offscreen canvas & blits once
      drawFn(dest.ctx, 40, 52);

      expect(activeOffscreenStub!.canvases.length, `${label}: 1 offscreen canvas created`).toBe(
        canvasesBefore + 1,
      );
      const offCanvas = activeOffscreenStub!.canvases[canvasesBefore]!;
      expect(offCanvas.width, `${label}: positive offscreen width`).toBeGreaterThan(0);
      expect(offCanvas.height, `${label}: positive offscreen height`).toBe(offCanvas.width);
      expect(offCanvas.ctxRecord.getSaveDepth(), `${label}: balanced offscreen saveDepth`).toBe(0);
      expect(
        offCanvas.ctxRecord.getInitialGlobalAlphaAtFirstPaint(),
        `${label}: offscreen rendered at globalAlpha=1`,
      ).toBe(1);
      expect(offCanvas.ctxRecord.paintOps.length, `${label}: offscreen vector painted`).toBeGreaterThan(0);
      // Verify zero clipping outside [0, offCanvas.width]
      expect(
        offCanvas.ctxRecord.getMinPaintedCoord(),
        `${label}: min painted coord >= 0`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        offCanvas.ctxRecord.getMaxPaintedCoord(),
        `${label}: max painted coord <= width`,
      ).toBeLessThanOrEqual(offCanvas.width);

      // Destination ctx receives 0 vector ops and exactly 1 centered drawImage blit
      expect(dest.pathOps.length, `${label}: 0 dest path ops on miss`).toBe(0);
      expect(dest.paintOps.length, `${label}: 0 dest paint ops on miss`).toBe(0);
      expect(dest.drawImages.length, `${label}: 1 drawImage on miss`).toBe(1);
      expect(dest.getSaveDepth(), `${label}: dest saveDepth=0 on miss`).toBe(0);
      const firstBlit = dest.drawImages[0]!;
      expect(firstBlit.image).toBe(offCanvas);
      expect(firstBlit.dx + firstBlit.dw * 0.5).toBeCloseTo(40, 6);
      expect(firstBlit.dy + firstBlit.dh * 0.5).toBeCloseTo(52, 6);

      const statsAfterMiss = getEmblemCacheStats();
      expect(statsAfterMiss.misses).toBe(statsBefore.misses + 1);
      expect(statsAfterMiss.hits).toBe(statsBefore.hits);

      // 2nd call -> cache hit: 0 new canvases, 0 vector ops on dest, 1 drawImage
      dest.reset();
      drawFn(dest.ctx, 88, 96);

      expect(activeOffscreenStub!.canvases.length, `${label}: no new canvas on hit`).toBe(
        canvasesBefore + 1,
      );
      expect(dest.pathOps.length, `${label}: 0 dest path ops on hit`).toBe(0);
      expect(dest.paintOps.length, `${label}: 0 dest paint ops on hit`).toBe(0);
      expect(dest.drawImages.length, `${label}: 1 drawImage on hit`).toBe(1);
      expect(dest.getSaveDepth(), `${label}: dest saveDepth=0 on hit`).toBe(0);
      const secondBlit = dest.drawImages[0]!;
      expect(secondBlit.image).toBe(offCanvas);
      expect(secondBlit.dx + secondBlit.dw * 0.5).toBeCloseTo(88, 6);
      expect(secondBlit.dy + secondBlit.dh * 0.5).toBeCloseTo(96, 6);

      const statsAfterHit = getEmblemCacheStats();
      expect(statsAfterHit.hits).toBe(statsAfterMiss.hits + 1);
      expect(statsAfterHit.misses).toBe(statsAfterMiss.misses);
    };

    for (const size of sizes) {
      disposeEmblemCaches();
      for (const monochrome of modes) {
        const opts = monochrome ? { monochrome: true } : undefined;
        for (const clan of ALL_CLANS) {
          verifyMissThenHit(
            (ctx, cx, cy) => drawClanEmblem(ctx, clan, cx, cy, size, opts),
            `clan:${clan}@${size}:${monochrome}`,
          );
        }
        for (const el of ALL_ELEMENTS) {
          verifyMissThenHit(
            (ctx, cx, cy) => drawElementEmblem(ctx, el, cx, cy, size, opts),
            `elem:${el}@${size}:${monochrome}`,
          );
        }
        for (const marker of ALL_ROOM_MARKERS) {
          verifyMissThenHit(
            (ctx, cx, cy) => drawRoomMarker(ctx, marker, cx, cy, size, opts),
            `room:${marker}@${size}:${monochrome}`,
          );
        }
        for (const glyph of ALL_STATUS_GLYPHS) {
          verifyMissThenHit(
            (ctx, cx, cy) => drawStatusGlyph(ctx, glyph, cx, cy, size, opts),
            `status:${glyph}@${size}:${monochrome}`,
          );
        }
        for (const category of ALL_RELIC_CATEGORIES) {
          verifyMissThenHit(
            (ctx, cx, cy) => drawRelicCategoryEmblem(ctx, category, cx, cy, size, opts),
            `relic:${category}@${size}:${monochrome}`,
          );
        }
      }
      expect(getEmblemCacheStats().size).toBe(totalIcons * 2);
    }
  });

  it('isolates LOD buckets (11 vs 12, 16 vs 24, boundary thresholds), monochrome vs color, custom-color accents, scaleFactor 1 vs 2, and custom primary/lineWidth', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    // 1. 11 vs 12 compact LOD isolation
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 11);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 12);
    expect(dest.drawImages[0]!.image).not.toBe(dest.drawImages[1]!.image);

    // Boundary 11.8 vs 12.0 (same round(size*2)=24 but different <12 LOD tier)
    drawRoomMarker(dest.ctx, 'vault', 32, 32, 11.8);
    drawRoomMarker(dest.ctx, 'vault', 32, 32, 12.0);
    expect(dest.drawImages[2]!.image).not.toBe(dest.drawImages[3]!.image);

    // 2. 16 vs 24 small-r LOD isolation (seal / water)
    drawClanEmblem(dest.ctx, 'seal', 32, 32, 16);
    drawClanEmblem(dest.ctx, 'seal', 32, 32, 24);
    expect(dest.drawImages[4]!.image).not.toBe(dest.drawImages[5]!.image);
    const seal16Lines = dest.drawImages[4]!.image.ctxRecord.pathOps.filter((o) => o === 'lineTo').length;
    const seal24Lines = dest.drawImages[5]!.image.ctxRecord.pathOps.filter((o) => o === 'lineTo').length;
    expect(seal16Lines).toBeLessThan(seal24Lines);

    drawElementEmblem(dest.ctx, 'water', 32, 32, 16);
    drawElementEmblem(dest.ctx, 'water', 32, 32, 24);
    expect(dest.drawImages[6]!.image).not.toBe(dest.drawImages[7]!.image);
    const water16Strokes = dest.drawImages[6]!.image.ctxRecord.paintOps.filter((o) => o === 'stroke').length;
    const water24Strokes = dest.drawImages[7]!.image.ctxRecord.paintOps.filter((o) => o === 'stroke').length;
    expect(water16Strokes).toBe(1);
    expect(water24Strokes).toBe(2);

    // 3. Monochrome vs color isolation (including entrance whose default primary == textPrimary, and boss/elite custom color == default hex)
    drawRoomMarker(dest.ctx, 'entrance', 32, 32, 24);
    drawRoomMarker(dest.ctx, 'entrance', 32, 32, 24, { monochrome: true });
    expect(dest.drawImages[8]!.image).not.toBe(dest.drawImages[9]!.image);

    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, { color: PALETTE.dangerCoral });
    expect(dest.drawImages[10]!.image).not.toBe(dest.drawImages[11]!.image);

    drawRoomMarker(dest.ctx, 'relic', 32, 32, 24, { color: PALETTE.textPrimary });
    drawRoomMarker(dest.ctx, 'relic', 32, 32, 24, { monochrome: true });
    expect(dest.drawImages[12]!.image).not.toBe(dest.drawImages[13]!.image);

    // 4. Primary color & lineWidth isolation
    drawStatusGlyph(dest.ctx, 'shield', 32, 32, 24, { color: PALETTE.allyTeal });
    drawStatusGlyph(dest.ctx, 'shield', 32, 32, 24, { color: PALETTE.amberBright });
    drawStatusGlyph(dest.ctx, 'shield', 32, 32, 24, { color: PALETTE.allyTeal, lineWidth: 3.5 });
    expect(dest.drawImages[14]!.image).not.toBe(dest.drawImages[15]!.image);
    expect(dest.drawImages[14]!.image).not.toBe(dest.drawImages[16]!.image);

    // 5. scaleFactor 1 vs 2 isolation (HiDPI supersampling)
    const dpr1 = createMockCanvas2D({
      initialTransform: { a: 1, b: 0, c: 0, d: 1, e: 12, f: 24 },
    });
    const dpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 12, f: 24 },
    });
    drawElementEmblem(dpr1.ctx, 'fire', 30, 40, 24);
    drawElementEmblem(dpr2.ctx, 'fire', 30, 40, 24);

    const blit1 = dpr1.drawImages[0]!;
    const blit2 = dpr2.drawImages[0]!;
    expect(blit1.image).not.toBe(blit2.image);
    expect(blit2.image.width).toBe(blit1.image.width * 2);
    expect(blit2.image.height).toBe(blit1.image.height * 2);
    // Logical destination box stays identical regardless of HiDPI supersampling
    expect(blit2.dw).toBe(blit1.dw);
    expect(blit2.dh).toBe(blit1.dh);
    expect(blit2.dx).toBe(blit1.dx);
    expect(blit2.dy).toBe(blit1.dy);

    // Fractional scale 1.5 -> ceil to scaleFactor 2 (reuses scaleFactor=2 entry); scale 6 clamps to scaleFactor 4; omitted getTransform defaults to scaleFactor 1
    const dpr15 = createMockCanvas2D({
      initialTransform: { a: 1.5, b: 0, c: 0, d: 1.5, e: 0, f: 0 },
    });
    const dpr6 = createMockCanvas2D({
      initialTransform: { a: 6, b: 0, c: 0, d: 6, e: 0, f: 0 },
    });
    const noGetTransform = createMockCanvas2D({ omitGetTransform: true });

    drawElementEmblem(dpr15.ctx, 'fire', 30, 40, 24);
    drawElementEmblem(dpr6.ctx, 'fire', 30, 40, 24);
    drawElementEmblem(noGetTransform.ctx, 'fire', 30, 40, 24);

    expect(dpr15.drawImages[0]!.image).toBe(blit2.image);
    expect(dpr6.drawImages[0]!.image.width).toBe(blit1.image.width * 4);
    expect(noGetTransform.drawImages[0]!.image).toBe(blit1.image);
  });

  it('enforces bounded LRU eviction at MAX_EMBLEM_CACHE_ENTRIES (160), zeroes evicted canvases, preserves recently touched entries, and stays under 1.2 MB', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    expect(MAX_EMBLEM_CACHE_ENTRIES).toBe(160);

    // Populate exactly 160 distinct keys (using unique hex colors so every key is distinct)
    const insertedCanvases: MockCanvasElement[] = [];
    for (let i = 0; i < MAX_EMBLEM_CACHE_ENTRIES; i += 1) {
      const hex = `#${(0x202020 + i * 0x001011).toString(16).padStart(6, '0').slice(0, 6)}`;
      const before = activeOffscreenStub.canvases.length;
      drawClanEmblem(dest.ctx, 'corrode', 32, 32, 24, { color: hex });
      expect(activeOffscreenStub.canvases.length).toBe(before + 1);
      insertedCanvases.push(activeOffscreenStub.canvases[before]!);
    }

    expect(getEmblemCacheStats().size).toBe(MAX_EMBLEM_CACHE_ENTRIES);

    // Touch entry #0 (oldest) so entry #1 becomes the true LRU eviction candidate
    const firstHex = `#${(0x202020).toString(16).padStart(6, '0').slice(0, 6)}`;
    const hitsBeforeTouch = getEmblemCacheStats().hits;
    drawClanEmblem(dest.ctx, 'corrode', 32, 32, 24, { color: firstHex });
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeTouch + 1);

    // Insert 20 additional distinct entries -> entries #1..#20 must be evicted, while touched #0 survives
    for (let j = 0; j < 20; j += 1) {
      const extraHex = `#${(0x884422 + j * 0x001011).toString(16).padStart(6, '0').slice(0, 6)}`;
      drawElementEmblem(dest.ctx, 'metal', 32, 32, 20, { color: extraHex });
      expect(getEmblemCacheStats().size).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_ENTRIES);
    }

    expect(getEmblemCacheStats().size).toBe(MAX_EMBLEM_CACHE_ENTRIES);

    // Entry #0 survived because it was touched recently
    expect(insertedCanvases[0]!.width).toBeGreaterThan(0);
    expect(insertedCanvases[0]!.height).toBeGreaterThan(0);
    const hitsBeforeRetest = getEmblemCacheStats().hits;
    drawClanEmblem(dest.ctx, 'corrode', 32, 32, 24, { color: firstHex });
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeRetest + 1);

    // Entries #1..#20 were evicted and their backing canvases were explicitly zeroed
    for (let evictedIdx = 1; evictedIdx <= 20; evictedIdx += 1) {
      expect(insertedCanvases[evictedIdx]!.width).toBe(0);
      expect(insertedCanvases[evictedIdx]!.height).toBe(0);
    }

    // Surviving entries (#21..#159) still have live positive dimensions
    for (let liveIdx = 21; liveIdx < MAX_EMBLEM_CACHE_ENTRIES; liveIdx += 1) {
      expect(insertedCanvases[liveIdx]!.width).toBeGreaterThan(0);
      expect(insertedCanvases[liveIdx]!.height).toBeGreaterThan(0);
    }

    // Bounded RGBA memory footprint across all live cached entries is well under 1.2 MB
    let liveBytes = 0;
    for (const c of activeOffscreenStub.canvases) {
      liveBytes += c.width * c.height * 4;
    }
    expect(liveBytes).toBeLessThan(1.2 * 1024 * 1024);
  });

  it('disposeEmblemCaches() zeroes all cached canvas dimensions and resets stats to zero', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    for (const clan of ALL_CLANS) {
      drawClanEmblem(dest.ctx, clan, 32, 32, 24);
      drawClanEmblem(dest.ctx, clan, 32, 32, 24);
    }
    for (const el of ALL_ELEMENTS) {
      drawElementEmblem(dest.ctx, el, 32, 32, 16);
    }

    const beforeDispose = getEmblemCacheStats();
    let expectedBytes = 0;
    for (const c of activeOffscreenStub.canvases) {
      expectedBytes += c.width * c.height * 4;
    }
    expect(beforeDispose.size).toBe(9);
    expect(beforeDispose.bytes).toBe(expectedBytes);
    expect(beforeDispose.bytes).toBeGreaterThan(0);
    expect(beforeDispose.bytes).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_BYTES);
    expect(beforeDispose.maxBytes).toBe(MAX_EMBLEM_CACHE_BYTES);
    expect(beforeDispose.misses).toBe(9);
    expect(beforeDispose.hits).toBe(4);
    expect(activeOffscreenStub.canvases.length).toBe(9);
    for (const c of activeOffscreenStub.canvases) {
      expect(c.width).toBeGreaterThan(0);
      expect(c.height).toBeGreaterThan(0);
    }

    disposeEmblemCaches();

    const afterDispose = getEmblemCacheStats();
    expect(afterDispose).toEqual({
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    });
    for (const c of activeOffscreenStub.canvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Subsequent draw rebuilds cleanly and reports exact byte footprint
    drawClanEmblem(dest.ctx, 'seal', 32, 32, 24);
    const rebuiltCanvas = activeOffscreenStub.canvases[activeOffscreenStub.canvases.length - 1]!;
    expect(getEmblemCacheStats()).toEqual({
      size: 1,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: rebuiltCanvas.width * rebuiltCanvas.height * 4,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 1,
    });
  });

  it('strictly enforces MAX_EMBLEM_CACHE_BYTES under HiDPI (dpr=2, size=32 and size=128), zeroes evicted canvases, and bypasses oversized entries via vector fallback', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    expect(MAX_EMBLEM_CACHE_BYTES).toBe(Math.floor(1.2 * 1024 * 1024));
    expect(MAX_EMBLEM_CACHE_BYTES).toBeLessThan(1.2 * 1024 * 1024);

    const dpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
    });

    const sumLiveBytes = (): number => {
      let total = 0;
      for (const c of activeOffscreenStub!.canvases) {
        total += c.width * c.height * 4;
      }
      return total;
    };

    // 1. dpr=2, size=32: each entry is ~104x104x4 (~43 KB), so byte budget (~29 entries) triggers well before 160
    const created32: MockCanvasElement[] = [];
    for (let i = 0; i < 60; i += 1) {
      const hex = `#${(0x112233 + i * 0x001317).toString(16).padStart(6, '0').slice(0, 6)}`;
      const before = activeOffscreenStub.canvases.length;
      drawClanEmblem(dpr2.ctx, 'corrode', 48, 48, 32, { color: hex });
      expect(activeOffscreenStub.canvases.length).toBe(before + 1);
      created32.push(activeOffscreenStub.canvases[before]!);

      const stats = getEmblemCacheStats();
      expect(stats.bytes).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_BYTES);
      expect(stats.size).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_ENTRIES);
      expect(stats.bytes).toBe(sumLiveBytes());
    }

    const stats32 = getEmblemCacheStats();
    expect(stats32.size).toBeLessThan(60);
    expect(stats32.size).toBeGreaterThan(0);

    // Every evicted canvas from the start of the stream must be zeroed; surviving tail entries stay live
    const evictedCount32 = 60 - stats32.size;
    expect(evictedCount32).toBeGreaterThan(20);
    for (let i = 0; i < evictedCount32; i += 1) {
      expect(created32[i]!.width).toBe(0);
      expect(created32[i]!.height).toBe(0);
    }
    for (let i = evictedCount32; i < 60; i += 1) {
      expect(created32[i]!.width).toBeGreaterThan(0);
      expect(created32[i]!.height).toBeGreaterThan(0);
    }

    // Touch the oldest surviving entry, insert 1 more -> touched entry survives while next-oldest is evicted & zeroed
    const touchedIdx = evictedCount32;
    const nextOldestIdx = evictedCount32 + 1;
    const touchedHex = `#${(0x112233 + touchedIdx * 0x001317).toString(16).padStart(6, '0').slice(0, 6)}`;
    const hitsBeforeTouch = getEmblemCacheStats().hits;
    drawClanEmblem(dpr2.ctx, 'corrode', 48, 48, 32, { color: touchedHex });
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeTouch + 1);
    drawClanEmblem(dpr2.ctx, 'corrode', 48, 48, 32, { color: '#778899' });
    expect(created32[touchedIdx]!.width).toBeGreaterThan(0);
    expect(created32[touchedIdx]!.height).toBeGreaterThan(0);
    expect(created32[nextOldestIdx]!.width).toBe(0);
    expect(created32[nextOldestIdx]!.height).toBe(0);
    expect(getEmblemCacheStats().bytes).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_BYTES);
    expect(getEmblemCacheStats().bytes).toBe(sumLiveBytes());

    // 2. dpr=2, size=128: each entry is 404x404x4 = 652,864 B (> 50% of 1.2 MB), so max 1 entry fits at once
    disposeEmblemCaches();
    const created128: MockCanvasElement[] = [];
    for (let i = 0; i < 4; i += 1) {
      const hex = `#${(0x443322 + i * 0x011111).toString(16).padStart(6, '0').slice(0, 6)}`;
      const before = activeOffscreenStub.canvases.length;
      drawElementEmblem(dpr2.ctx, 'fire', 120, 120, 128, { color: hex });
      expect(activeOffscreenStub.canvases.length).toBe(before + 1);
      created128.push(activeOffscreenStub.canvases[before]!);

      const stats = getEmblemCacheStats();
      expect(stats.size).toBe(1);
      expect(stats.bytes).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_BYTES);
      expect(stats.bytes).toBe(created128[i]!.width * created128[i]!.height * 4);
      expect(stats.bytes).toBe(sumLiveBytes());

      for (let prev = 0; prev < i; prev += 1) {
        expect(created128[prev]!.width).toBe(0);
        expect(created128[prev]!.height).toBe(0);
      }
    }

    // 3. Oversized entries (entryBytes > MAX_EMBLEM_CACHE_BYTES) bypass cache via direct vector fallback
    const statsBeforeOversized = getEmblemCacheStats();
    const canvasesBeforeOversized = activeOffscreenStub.canvases.length;

    const dpr3 = createMockCanvas2D({
      initialTransform: { a: 3, b: 0, c: 0, d: 3, e: 0, f: 0 },
    });
    drawElementEmblem(dpr3.ctx, 'earth', 180, 180, 128);
    expect(dpr3.paintOps.length).toBeGreaterThan(0);
    expect(dpr3.drawImages.length).toBe(0);
    expect(dpr3.getSaveDepth()).toBe(0);

    const dpr4 = createMockCanvas2D({
      initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
    });
    drawClanEmblem(dpr4.ctx, 'ember', 180, 180, 96);
    expect(dpr4.paintOps.length).toBeGreaterThan(0);
    expect(dpr4.drawImages.length).toBe(0);
    expect(dpr4.getSaveDepth()).toBe(0);

    const hugeLogical = createMockCanvas2D();
    drawRoomMarker(hugeLogical.ctx, 'boss', 240, 240, 400);
    expect(hugeLogical.paintOps.length).toBeGreaterThan(0);
    expect(hugeLogical.drawImages.length).toBe(0);
    expect(hugeLogical.getSaveDepth()).toBe(0);

    expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforeOversized);
    expect(getEmblemCacheStats()).toEqual(statsBeforeOversized);
  });

  it('blocks prototype-pollution keys, object-coercion cache poisoning, and empty/null color overrides on boss/elite markers', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    const nullProtoObj = Object.create(null) as unknown;
    const hostileInputs: readonly unknown[] = [
      '__proto__',
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
      nullProtoObj,
      123,
      null,
      undefined,
    ];

    for (const bad of hostileInputs) {
      expect(() => drawClanEmblem(dest.ctx, bad as ClanId, 32, 32, 24)).not.toThrow();
      expect(() => drawElementEmblem(dest.ctx, bad as ElementId, 32, 32, 24)).not.toThrow();
      expect(() => drawRoomMarker(dest.ctx, bad as RoomMarker, 32, 32, 24)).not.toThrow();
      expect(() => drawStatusGlyph(dest.ctx, bad as StatusGlyphKind, 32, 32, 24)).not.toThrow();
      expect(() =>
        drawRelicCategoryEmblem(dest.ctx, bad as RelicCategory, 32, 32, 24),
      ).not.toThrow();
    }

    expect(dest.pathOps.length).toBe(0);
    expect(dest.paintOps.length).toBe(0);
    expect(dest.drawImages.length).toBe(0);
    expect(dest.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().bytes).toBe(0);

    // Object-coercion poisoning attempt: { toString: () => 'corrode' } MUST NOT poison valid 'corrode' cache key
    const poisonClan = { toString: () => 'corrode' } as unknown as ClanId;
    const poisonElem = { toString: () => 'fire' } as unknown as ElementId;
    const poisonRoom = { toString: () => 'boss' } as unknown as RoomMarker;
    const poisonStatus = { toString: () => 'shield' } as unknown as StatusGlyphKind;
    const poisonRelic = { toString: () => 'combat' } as unknown as RelicCategory;

    drawClanEmblem(dest.ctx, poisonClan, 32, 32, 24);
    drawElementEmblem(dest.ctx, poisonElem, 32, 32, 24);
    drawRoomMarker(dest.ctx, poisonRoom, 32, 32, 24);
    drawStatusGlyph(dest.ctx, poisonStatus, 32, 32, 24);
    drawRelicCategoryEmblem(dest.ctx, poisonRelic, 32, 32, 24);

    expect(activeOffscreenStub.canvases.length).toBe(0);
    expect(dest.drawImages.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().misses).toBe(0);

    // Immediate valid draws across ALL 5 entry points must miss & render full geometry (never hit a blank poisoned canvas)
    drawClanEmblem(dest.ctx, 'corrode', 32, 32, 24);
    drawElementEmblem(dest.ctx, 'fire', 32, 32, 24);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24);
    drawStatusGlyph(dest.ctx, 'shield', 32, 32, 24);
    drawRelicCategoryEmblem(dest.ctx, 'combat', 32, 32, 24);
    expect(activeOffscreenStub.canvases.length).toBe(5);
    expect(dest.drawImages.length).toBe(5);
    for (const blit of dest.drawImages) {
      expect(blit.image.ctxRecord.paintOps.length).toBeGreaterThan(0);
    }
    expect(dest.drawImages[0]!.image.ctxRecord.strokeStylesPainted).toContain(PALETTE.clanCorrode);
    expect(dest.drawImages[0]!.image.ctxRecord.emptyDashRefs.length).toBeGreaterThan(0);
    expect(dest.drawImages[0]!.image.ctxRecord.emptyDashRefs[0]).toBe(
      dest.drawImages[1]!.image.ctxRecord.emptyDashRefs[0],
    );
    expect(getEmblemCacheStats().misses).toBe(5);
    expect(getEmblemCacheStats().hits).toBe(0);

    // Empty, whitespace-only, & null color overrides on boss and elite must fall back to valid defaults & keep accents
    disposeEmblemCaches();
    dest.reset();

    const emptyColorOpts = { color: '' };
    const spacesColorOpts = { color: '   ' };
    const tabColorOpts = { color: '\t' };
    const nullColorOpts = { color: null as unknown as string };

    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, emptyColorOpts);
    const bossEmptyCanvas = dest.drawImages[0]!.image;
    expect(bossEmptyCanvas.ctxRecord.strokeStylesPainted).toContain(PALETTE.dangerCoral);
    expect(bossEmptyCanvas.ctxRecord.strokeStylesPainted).not.toContain('');
    expect(bossEmptyCanvas.ctxRecord.fillStylesPainted).toContain(PALETTE.amberPrimary);

    // whitespace-only ('   ', '\t'), null color, and omitted options share the exact same default boss cache entry (cache hit)
    const hitsBeforeBossReuse = getEmblemCacheStats().hits;
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, spacesColorOpts);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, tabColorOpts);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, nullColorOpts);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24);
    expect(dest.drawImages[1]!.image).toBe(bossEmptyCanvas);
    expect(dest.drawImages[2]!.image).toBe(bossEmptyCanvas);
    expect(dest.drawImages[3]!.image).toBe(bossEmptyCanvas);
    expect(dest.drawImages[4]!.image).toBe(bossEmptyCanvas);
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeBossReuse + 4);

    drawRoomMarker(dest.ctx, 'elite', 32, 32, 24, spacesColorOpts);
    const eliteWhitespaceCanvas = dest.drawImages[5]!.image;
    expect(eliteWhitespaceCanvas.ctxRecord.fillStylesPainted).toContain(PALETTE.foeOchre);
    expect(eliteWhitespaceCanvas.ctxRecord.fillStylesPainted).toContain(PALETTE.amberBright);
    expect(eliteWhitespaceCanvas.ctxRecord.fillStylesPainted).not.toContain('');
    expect(eliteWhitespaceCanvas.ctxRecord.fillStylesPainted).not.toContain('   ');

    const hitsBeforeEliteReuse = getEmblemCacheStats().hits;
    drawRoomMarker(dest.ctx, 'elite', 32, 32, 24, tabColorOpts);
    drawRoomMarker(dest.ctx, 'elite', 32, 32, 24, emptyColorOpts);
    drawRoomMarker(dest.ctx, 'elite', 32, 32, 24, nullColorOpts);
    drawRoomMarker(dest.ctx, 'elite', 32, 32, 24);
    expect(dest.drawImages[6]!.image).toBe(eliteWhitespaceCanvas);
    expect(dest.drawImages[7]!.image).toBe(eliteWhitespaceCanvas);
    expect(dest.drawImages[8]!.image).toBe(eliteWhitespaceCanvas);
    expect(dest.drawImages[9]!.image).toBe(eliteWhitespaceCanvas);
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeEliteReuse + 4);

    // Monochrome with empty/whitespace color falls back to PALETTE.textPrimary (never empty or whitespace string)
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, { monochrome: true, color: '' });
    const bossMonoCanvas = dest.drawImages[10]!.image;
    expect(bossMonoCanvas.ctxRecord.strokeStylesPainted).toContain(PALETTE.textPrimary);
    expect(bossMonoCanvas.ctxRecord.fillStylesPainted).toContain(PALETTE.textPrimary);
    expect(bossMonoCanvas.ctxRecord.fillStylesPainted).not.toContain(PALETTE.amberPrimary);
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, { monochrome: true, color: '   ' });
    drawRoomMarker(dest.ctx, 'boss', 32, 32, 24, { monochrome: true, color: '\t' });
    expect(dest.drawImages[11]!.image).toBe(bossMonoCanvas);
    expect(dest.drawImages[12]!.image).toBe(bossMonoCanvas);

    // Leading/trailing whitespace around a valid custom color is trimmed cleanly and shares the canonical key
    drawClanEmblem(dest.ctx, 'seal', 32, 32, 24, { color: `  ${PALETTE.allyTeal}\t` });
    const trimmedCustomCanvas = dest.drawImages[13]!.image;
    expect(trimmedCustomCanvas.ctxRecord.strokeStylesPainted).toContain(PALETTE.allyTeal);
    drawClanEmblem(dest.ctx, 'seal', 32, 32, 24, { color: PALETTE.allyTeal });
    expect(dest.drawImages[14]!.image).toBe(trimmedCustomCanvas);
  });

  it('safely handles throwing canvas width/height setters during !offCtx fallback, LRU eviction, and disposeEmblemCaches() without leaking state', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1. !offCtx fallback when width=0 throws (height=0 must still execute independently) and when both throw
    activeOffscreenStub.setReturnNullContext(true);
    activeOffscreenStub.setThrowOnZeroDimensionsForNew({ width: true, height: false });
    const nullCtxRec1 = createMockCanvas2D();
    expect(() => drawClanEmblem(nullCtxRec1.ctx, 'corrode', 32, 32, 24)).not.toThrow();
    expect(nullCtxRec1.paintOps.length).toBeGreaterThan(0);
    expect(nullCtxRec1.drawImages.length).toBe(0);
    expect(nullCtxRec1.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases[0]!.height).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().bytes).toBe(0);

    activeOffscreenStub.setThrowOnZeroDimensionsForNew({ width: true, height: true });
    const nullCtxRec2 = createMockCanvas2D();
    expect(() => drawElementEmblem(nullCtxRec2.ctx, 'fire', 32, 32, 24)).not.toThrow();
    expect(nullCtxRec2.paintOps.length).toBeGreaterThan(0);
    expect(nullCtxRec2.drawImages.length).toBe(0);
    expect(nullCtxRec2.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().bytes).toBe(0);
    activeOffscreenStub.setReturnNullContext(false);
    activeOffscreenStub.setThrowOnZeroDimensionsForNew(undefined);

    // 2. LRU eviction when evicted canvas throws on width=0 / height=0: delete & byte decrement MUST happen before release
    const dpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
    });
    drawElementEmblem(dpr2.ctx, 'metal', 120, 120, 128, { color: '#aa4422' });
    const firstEvictCanvas = activeOffscreenStub.canvases[activeOffscreenStub.canvases.length - 1]!;
    firstEvictCanvas.setThrowOnZeroDimensions({ width: true, height: true });

    // Second dpr=2 size=128 entry exceeds 1.2 MB combined -> must evict first cleanly without throwing or leaking bytes
    expect(() =>
      drawElementEmblem(dpr2.ctx, 'metal', 120, 120, 128, { color: '#22aa44' }),
    ).not.toThrow();
    const secondCanvas = activeOffscreenStub.canvases[activeOffscreenStub.canvases.length - 1]!;
    const expectedEntryBytes = secondCanvas.width * secondCanvas.height * 4;
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().bytes).toBe(expectedEntryBytes);
    expect(getEmblemCacheStats().bytes).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_BYTES);

    // If only width=0 throws on eviction, height=0 still executes independently
    secondCanvas.setThrowOnZeroDimensions({ width: true, height: false });
    expect(() =>
      drawElementEmblem(dpr2.ctx, 'metal', 120, 120, 128, { color: '#2244aa' }),
    ).not.toThrow();
    expect(secondCanvas.height).toBe(0);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().bytes).toBe(expectedEntryBytes);

    // Re-drawing first color is a cache MISS (confirming first entry was truly deleted from cache Map)
    const missesBeforeRedraw = getEmblemCacheStats().misses;
    drawElementEmblem(dpr2.ctx, 'metal', 120, 120, 128, { color: '#aa4422' });
    expect(getEmblemCacheStats().misses).toBe(missesBeforeRedraw + 1);
    expect(getEmblemCacheStats().size).toBe(1);

    // 3. disposeEmblemCaches() releases all remaining entries and resets Map + counters even when early entries throw
    disposeEmblemCaches();
    const dest = createMockCanvas2D();
    const startIdx = activeOffscreenStub.canvases.length;
    drawClanEmblem(dest.ctx, 'corrode', 32, 32, 24);
    drawClanEmblem(dest.ctx, 'seal', 32, 32, 24);
    drawClanEmblem(dest.ctx, 'echo', 32, 32, 24);

    const c0 = activeOffscreenStub.canvases[startIdx]!;
    const c1 = activeOffscreenStub.canvases[startIdx + 1]!;
    const c2 = activeOffscreenStub.canvases[startIdx + 2]!;
    c0.setThrowOnZeroDimensions({ width: true, height: true });
    c1.setThrowOnZeroDimensions({ width: true, height: false });

    expect(() => disposeEmblemCaches()).not.toThrow();
    expect(c1.height).toBe(0);
    expect(c2.width).toBe(0);
    expect(c2.height).toBe(0);
    expect(getEmblemCacheStats()).toEqual({
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    });
  });

  it('prevents double-counted bytes and releases superseded canvas on re-entrant same-key cache miss', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    let triggeredReentrant = false;
    activeOffscreenStub.setOnGetContext(() => {
      if (!triggeredReentrant) {
        triggeredReentrant = true;
        // Re-entrant draw for the exact same key while outer draw is mid-construction
        drawClanEmblem(dest.ctx, 'corrode', 40, 40, 24);
      }
    });

    expect(() => drawClanEmblem(dest.ctx, 'corrode', 40, 40, 24)).not.toThrow();
    activeOffscreenStub.setOnGetContext(undefined);

    expect(triggeredReentrant).toBe(true);
    expect(activeOffscreenStub.canvases.length).toBe(2);
    expect(dest.drawImages.length).toBe(2);
    expect(dest.getSaveDepth()).toBe(0);

    const outerCanvas = activeOffscreenStub.canvases[0]!;
    const innerSupersededCanvas = activeOffscreenStub.canvases[1]!;

    // Inner canvas was superseded by outer insertion and explicitly released
    expect(innerSupersededCanvas.width).toBe(0);
    expect(innerSupersededCanvas.height).toBe(0);
    // Outer canvas remains live in cache and stats.bytes equals its exact single-entry RGBA footprint
    expect(outerCanvas.width).toBeGreaterThan(0);
    expect(outerCanvas.height).toBeGreaterThan(0);
    const exactBytes = outerCanvas.width * outerCanvas.height * 4;
    const stats = getEmblemCacheStats();
    expect(stats.size).toBe(1);
    expect(stats.bytes).toBe(exactBytes);

    let liveBytes = 0;
    for (const c of activeOffscreenStub.canvases) {
      liveBytes += c.width * c.height * 4;
    }
    expect(liveBytes).toBe(exactBytes);

    // Subsequent draw hits outerCanvas cleanly
    const hitsBefore = stats.hits;
    dest.reset();
    drawClanEmblem(dest.ctx, 'corrode', 80, 80, 24);
    expect(getEmblemCacheStats().hits).toBe(hitsBefore + 1);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().bytes).toBe(exactBytes);
    expect(dest.drawImages[0]!.image).toBe(outerCanvas);

    disposeEmblemCaches();
    expect(outerCanvas.width).toBe(0);
    expect(outerCanvas.height).toBe(0);
    expect(getEmblemCacheStats().bytes).toBe(0);
  });

  it('degrades cleanly on throwing getTransform, OffscreenCanvas=null, throwing OffscreenCanvas constructor/getContext, throwing setLineDash, and minimal mocks lacking curve methods', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1. Throwing ctx.getTransform() -> direct vector fallback, saveDepth === 0
    const throwingTransformRec = createMockCanvas2D({ throwOnGetTransform: true });
    expect(() => {
      drawClanEmblem(throwingTransformRec.ctx, 'corrode', 32, 32, 24);
      drawElementEmblem(throwingTransformRec.ctx, 'water', 32, 32, 24);
      drawRoomMarker(throwingTransformRec.ctx, 'boss', 32, 32, 24);
      drawStatusGlyph(throwingTransformRec.ctx, 'shield', 32, 32, 24);
      drawRelicCategoryEmblem(throwingTransformRec.ctx, 'combat', 32, 32, 24);
    }).not.toThrow();
    expect(throwingTransformRec.paintOps.length).toBeGreaterThan(0);
    expect(throwingTransformRec.drawImages.length).toBe(0);
    expect(throwingTransformRec.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);

    // 2. Throwing new OffscreenCanvas(...) -> direct vector fallback
    activeOffscreenStub.setThrowOnConstruct(true);
    const throwingCreateRec = createMockCanvas2D();
    expect(() => drawClanEmblem(throwingCreateRec.ctx, 'seal', 32, 32, 24)).not.toThrow();
    expect(throwingCreateRec.paintOps.length).toBeGreaterThan(0);
    expect(throwingCreateRec.drawImages.length).toBe(0);
    expect(throwingCreateRec.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    activeOffscreenStub.setThrowOnConstruct(false);

    // 3. Throwing offCanvas.getContext('2d') -> zeroes offCanvas dimensions & falls back cleanly
    const canvasesBeforeThrowCtx = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setThrowOnGetContext(true);
    const throwingOffCtxRec = createMockCanvas2D();
    expect(() => drawElementEmblem(throwingOffCtxRec.ctx, 'fire', 32, 32, 24)).not.toThrow();
    expect(throwingOffCtxRec.paintOps.length).toBeGreaterThan(0);
    expect(throwingOffCtxRec.drawImages.length).toBe(0);
    expect(throwingOffCtxRec.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforeThrowCtx + 1);
    const failedThrowCanvas = activeOffscreenStub.canvases[canvasesBeforeThrowCtx]!;
    expect(failedThrowCanvas.maxWidthSet()).toBeGreaterThan(0);
    expect(failedThrowCanvas.width).toBe(0);
    expect(failedThrowCanvas.height).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    activeOffscreenStub.setThrowOnGetContext(false);

    // 4. Throwing ctx.setLineDash on BOTH offscreen cached ctx and direct fallback ctx
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnSetLineDash: true });
    const cachedDashHost = createMockCanvas2D({ throwOnSetLineDash: true });
    expect(() => drawRoomMarker(cachedDashHost.ctx, 'secret', 32, 32, 24)).not.toThrow();
    expect(cachedDashHost.drawImages.length).toBe(1);
    expect(cachedDashHost.getSaveDepth()).toBe(0);
    expect(cachedDashHost.drawImages[0]!.image.ctxRecord.getSaveDepth()).toBe(0);
    expect(cachedDashHost.drawImages[0]!.image.ctxRecord.paintOps.length).toBeGreaterThan(0);

    const directDashHost = createMockCanvas2D({
      omitDrawImage: true,
      throwOnSetLineDash: true,
    });
    expect(() => drawStatusGlyph(directDashHost.ctx, 'weakness', 32, 32, 24)).not.toThrow();
    expect(directDashHost.paintOps.length).toBeGreaterThan(0);
    expect(directDashHost.getSaveDepth()).toBe(0);

    // 5. Minimal mock missing bezierCurveTo & quadraticCurveTo on 'water' (small & large) and 'fire'
    disposeEmblemCaches();
    activeOffscreenStub.setOffscreenCtxOptions({ omitCurves: true });
    const minimalCachedDest = createMockCanvas2D();
    expect(() => {
      drawElementEmblem(minimalCachedDest.ctx, 'water', 32, 32, 16);
      drawElementEmblem(minimalCachedDest.ctx, 'water', 32, 32, 24);
      drawElementEmblem(minimalCachedDest.ctx, 'fire', 32, 32, 16);
      drawElementEmblem(minimalCachedDest.ctx, 'fire', 32, 32, 24);
    }).not.toThrow();
    expect(minimalCachedDest.drawImages.length).toBe(4);
    expect(minimalCachedDest.getSaveDepth()).toBe(0);
    for (const blit of minimalCachedDest.drawImages) {
      expect(blit.image.ctxRecord.getSaveDepth()).toBe(0);
      expect(blit.image.ctxRecord.paintOps.length).toBeGreaterThan(0);
      expect(blit.image.ctxRecord.pathOps).toContain('lineTo');
      expect(blit.image.ctxRecord.pathOps).not.toContain('bezierCurveTo');
      expect(blit.image.ctxRecord.pathOps).not.toContain('quadraticCurveTo');
      expect(blit.image.ctxRecord.getMinPaintedCoord()).toBeGreaterThanOrEqual(0);
      expect(blit.image.ctxRecord.getMaxPaintedCoord()).toBeLessThanOrEqual(blit.image.width);
    }

    // Also verify missing curves on direct vector fallback (OffscreenCanvas = null)
    disposeEmblemCaches();
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    activeOffscreenStub.restore();
    activeOffscreenStub = null;

    const prevOffscreenDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: null,
    });
    try {
      const minimalNullOffscreenRec = createMockCanvas2D({ omitCurves: true });
      expect(() => {
        drawElementEmblem(minimalNullOffscreenRec.ctx, 'water', 32, 32, 16);
        drawElementEmblem(minimalNullOffscreenRec.ctx, 'water', 32, 32, 24);
        drawElementEmblem(minimalNullOffscreenRec.ctx, 'fire', 32, 32, 24);
      }).not.toThrow();
      expect(minimalNullOffscreenRec.paintOps.length).toBeGreaterThan(0);
      expect(minimalNullOffscreenRec.pathOps).toContain('lineTo');
      expect(minimalNullOffscreenRec.pathOps).not.toContain('bezierCurveTo');
      expect(minimalNullOffscreenRec.pathOps).not.toContain('quadraticCurveTo');
      expect(minimalNullOffscreenRec.drawImages.length).toBe(0);
      expect(minimalNullOffscreenRec.getSaveDepth()).toBe(0);
      expect(getEmblemCacheStats().size).toBe(0);
    } finally {
      if (prevOffscreenDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreenDesc);
      }
    }
  });

  it('preserves caller ctx state (globalAlpha, composite op, imageSmoothingEnabled, fill/strokeStyle, lineWidth, lineDash) unchanged across miss, hit, and direct fallback', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    const makeStatefulCaller = (initialTransform?: MockTransformMatrix) =>
      createMockCanvas2D({
        initialTransform,
        initialGlobalAlpha: 0.37,
        initialCompositeOp: 'lighter',
        initialImageSmoothingEnabled: false,
        initialFillStyle: '#123456',
        initialStrokeStyle: '#654321',
        initialLineWidth: 4.25,
        initialLineDash: [7, 3],
      });

    const assertStateIntact = (rec: MockCanvas2DRecord, phase: string): void => {
      expect(rec.ctx.globalAlpha, `${phase}: globalAlpha`).toBeCloseTo(0.37, 6);
      expect(rec.ctx.globalCompositeOperation, `${phase}: globalCompositeOperation`).toBe('lighter');
      expect(rec.ctx.imageSmoothingEnabled, `${phase}: imageSmoothingEnabled`).toBe(false);
      expect(rec.ctx.fillStyle, `${phase}: fillStyle`).toBe('#123456');
      expect(rec.ctx.strokeStyle, `${phase}: strokeStyle`).toBe('#654321');
      expect(rec.ctx.lineWidth, `${phase}: lineWidth`).toBe(4.25);
      expect(rec.getCurrentLineDash(), `${phase}: lineDash`).toEqual([7, 3]);
      expect(rec.getSaveDepth(), `${phase}: saveDepth`).toBe(0);
    };

    const drawAllCategories = (ctx: CanvasRenderingContext2D): void => {
      drawClanEmblem(ctx, 'corrode', 24, 24, 24);
      drawElementEmblem(ctx, 'water', 56, 24, 24);
      drawRoomMarker(ctx, 'boss', 88, 24, 24);
      drawRoomMarker(ctx, 'relic', 120, 24, 24);
      drawStatusGlyph(ctx, 'shield', 152, 24, 24);
      drawRelicCategoryEmblem(ctx, 'combat', 184, 24, 24);
    };

    const caller = makeStatefulCaller();

    // Pass 1: Cache MISS for all 6 emblems
    drawAllCategories(caller.ctx);
    expect(caller.drawImages.length).toBe(6);
    expect(caller.pathOps.length).toBe(0);
    expect(caller.paintOps.length).toBe(0);
    expect(getEmblemCacheStats().misses).toBe(6);
    expect(getEmblemCacheStats().hits).toBe(0);
    assertStateIntact(caller, 'cache miss');

    // Pass 2: Cache HIT for all 6 emblems
    caller.reset();
    drawAllCategories(caller.ctx);
    expect(caller.drawImages.length).toBe(6);
    expect(caller.pathOps.length).toBe(0);
    expect(caller.paintOps.length).toBe(0);
    expect(getEmblemCacheStats().misses).toBe(6);
    expect(getEmblemCacheStats().hits).toBe(6);
    assertStateIntact(caller, 'cache hit');

    // Pass 3: Direct vector fallback (rotated transform -> scaleFactor === 0)
    const fallbackCaller = makeStatefulCaller({
      a: Math.SQRT1_2,
      b: Math.SQRT1_2,
      c: -Math.SQRT1_2,
      d: Math.SQRT1_2,
      e: 0,
      f: 0,
    });
    drawAllCategories(fallbackCaller.ctx);
    expect(fallbackCaller.drawImages.length).toBe(0);
    expect(fallbackCaller.paintOps.length).toBeGreaterThan(0);
    assertStateIntact(fallbackCaller, 'direct vector fallback');
  });

  it('falls back cleanly to direct vector rendering on rotated, skewed, non-uniform, negative, oversized, missing-drawImage, null-2d-context, and missing-OffscreenCanvas environments', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    const fallbackMatrices: ReadonlyArray<{ label: string; m: MockTransformMatrix }> = [
      {
        label: 'rotation 45deg',
        m: { a: Math.SQRT1_2, b: Math.SQRT1_2, c: -Math.SQRT1_2, d: Math.SQRT1_2, e: 0, f: 0 },
      },
      { label: 'skew', m: { a: 1, b: 0.2, c: 0, d: 1, e: 0, f: 0 } },
      { label: 'non-uniform scale', m: { a: 1.5, b: 0, c: 0, d: 1.0, e: 0, f: 0 } },
      { label: 'negative X flip', m: { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 } },
      { label: 'negative Y flip', m: { a: 1, b: 0, c: 0, d: -1, e: 0, f: 0 } },
      { label: 'zero scale', m: { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 } },
      { label: 'non-finite matrix', m: { a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 } },
    ];

    for (const { label, m } of fallbackMatrices) {
      const rec = createMockCanvas2D({ initialTransform: m });
      drawClanEmblem(rec.ctx, 'corrode', 32, 32, 24);
      drawElementEmblem(rec.ctx, 'fire', 32, 32, 24);
      drawRoomMarker(rec.ctx, 'boss', 32, 32, 24);
      drawStatusGlyph(rec.ctx, 'shield', 32, 32, 24);
      drawRelicCategoryEmblem(rec.ctx, 'combat', 32, 32, 24);

      expect(rec.paintOps.length, `${label}: direct vector painted`).toBeGreaterThan(0);
      expect(rec.drawImages.length, `${label}: zero drawImage`).toBe(0);
      expect(rec.getSaveDepth(), `${label}: balanced saveDepth`).toBe(0);
    }

    // Huge size (> 256 logical box) falls back to direct vector
    const hugeRec = createMockCanvas2D();
    drawClanEmblem(hugeRec.ctx, 'echo', 200, 200, 300);
    expect(hugeRec.paintOps.length).toBeGreaterThan(0);
    expect(hugeRec.drawImages.length).toBe(0);
    expect(hugeRec.getSaveDepth()).toBe(0);

    // Oversized pixel box (size=128 -> logicalBox=202, scaleFactor=3 -> pxSize=606 > 512) falls back
    const hugePxRec = createMockCanvas2D({
      initialTransform: { a: 3, b: 0, c: 0, d: 3, e: 0, f: 0 },
    });
    drawElementEmblem(hugePxRec.ctx, 'earth', 150, 150, 128);
    expect(hugePxRec.paintOps.length).toBeGreaterThan(0);
    expect(hugePxRec.drawImages.length).toBe(0);
    expect(hugePxRec.getSaveDepth()).toBe(0);

    // Missing ctx.drawImage falls back to direct vector
    const noDrawImageRec = createMockCanvas2D({ omitDrawImage: true });
    drawRoomMarker(noDrawImageRec.ctx, 'sanctuary', 32, 32, 24);
    expect(noDrawImageRec.paintOps.length).toBeGreaterThan(0);
    expect(noDrawImageRec.getSaveDepth()).toBe(0);

    // getContext('2d') === null zeroes abandoned offscreen canvas and falls back without caching null
    const canvasesBeforeNull = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setReturnNullContext(true);
    const nullCtxRec = createMockCanvas2D();
    drawStatusGlyph(nullCtxRec.ctx, 'weakness', 32, 32, 24);
    expect(nullCtxRec.paintOps.length).toBeGreaterThan(0);
    expect(nullCtxRec.drawImages.length).toBe(0);
    expect(nullCtxRec.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforeNull + 1);
    const failedCanvas = activeOffscreenStub.canvases[canvasesBeforeNull]!;
    expect(failedCanvas.width).toBe(0);
    expect(failedCanvas.height).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);

    // Missing OffscreenCanvas (undefined) falls back cleanly to direct vector
    activeOffscreenStub.restore();
    activeOffscreenStub = null;
    expect(typeof OffscreenCanvas).toBe('undefined');

    const noOffscreenRec = createMockCanvas2D();
    drawRelicCategoryEmblem(noOffscreenRec.ctx, 'pact', 32, 32, 24);
    expect(noOffscreenRec.paintOps.length).toBeGreaterThan(0);
    expect(noOffscreenRec.drawImages.length).toBe(0);
    expect(noOffscreenRec.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
  });

  it('safely ignores invalid inputs (NaN, 0, negative, Infinity, marker="none", unknown IDs) without throwing or polluting cache', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    const badSizes = [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const bad of badSizes) {
      drawClanEmblem(dest.ctx, 'corrode', 32, 32, bad);
      drawElementEmblem(dest.ctx, 'metal', 32, 32, bad);
      drawRoomMarker(dest.ctx, 'boss', 32, 32, bad);
      drawStatusGlyph(dest.ctx, 'shield', 32, 32, bad);
      drawRelicCategoryEmblem(dest.ctx, 'combat', 32, 32, bad);
    }

    drawClanEmblem(dest.ctx, 'seal', Number.NaN, 32, 24);
    drawElementEmblem(dest.ctx, 'water', 32, Number.POSITIVE_INFINITY, 24);
    drawRoomMarker(dest.ctx, 'none', 32, 32, 24);
    drawRoomMarker(dest.ctx, 'unknown_marker' as unknown as RoomMarker, 32, 32, 24);
    drawStatusGlyph(dest.ctx, 'unknown_status' as unknown as StatusGlyphKind, 32, 32, 24);

    expect(dest.pathOps.length).toBe(0);
    expect(dest.paintOps.length).toBe(0);
    expect(dest.drawImages.length).toBe(0);
    expect(dest.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().hits).toBe(0);
    expect(getEmblemCacheStats().misses).toBe(0);
  });

  it('delivers >= 88% steady-state draw/path op reduction across repeated battle/explore/codex frames', () => {
    // Baseline: direct vector op count without DOM cache
    const directRec = createMockCanvas2D();
    const drawSampleFrame = (ctx: CanvasRenderingContext2D): void => {
      for (let i = 0; i < ALL_CLANS.length; i += 1) {
        drawClanEmblem(ctx, ALL_CLANS[i]!, 40 + i * 32, 40, 24);
      }
      for (let i = 0; i < ALL_ELEMENTS.length; i += 1) {
        drawElementEmblem(ctx, ALL_ELEMENTS[i]!, 40 + i * 32, 80, 24);
      }
      for (let i = 0; i < ALL_ROOM_MARKERS.length; i += 1) {
        drawRoomMarker(ctx, ALL_ROOM_MARKERS[i]!, 40 + i * 32, 120, 22);
      }
      for (let i = 0; i < ALL_STATUS_GLYPHS.length; i += 1) {
        drawStatusGlyph(ctx, ALL_STATUS_GLYPHS[i]!, 40 + i * 32, 160, 16);
      }
      for (let i = 0; i < ALL_RELIC_CATEGORIES.length; i += 1) {
        drawRelicCategoryEmblem(ctx, ALL_RELIC_CATEGORIES[i]!, 40 + i * 32, 200, 18);
      }
    };

    drawSampleFrame(directRec.ctx);
    const directOpsPerFrame = directRec.pathOps.length + directRec.paintOps.length;
    expect(directOpsPerFrame).toBeGreaterThan(250);

    // Cached steady-state frame (Frame 2 after Frame 1 warmup)
    activeOffscreenStub = installOffscreenCanvasStub();
    const cachedRec = createMockCanvas2D();
    drawSampleFrame(cachedRec.ctx); // Frame 1 warmup
    cachedRec.reset();
    drawSampleFrame(cachedRec.ctx); // Frame 2 steady-state

    const cachedOpsPerFrame =
      cachedRec.pathOps.length + cachedRec.paintOps.length + cachedRec.drawImages.length;
    const reductionRatio = 1 - cachedOpsPerFrame / directOpsPerFrame;
    expect(cachedRec.pathOps.length).toBe(0);
    expect(cachedRec.paintOps.length).toBe(0);
    expect(cachedRec.drawImages.length).toBe(29);
    expect(reductionRatio).toBeGreaterThanOrEqual(0.88);
  });

  it('enforces hard visual/perf redlines in src/render/emblems.ts', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/emblems.ts'), 'utf8');
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toContain('Date.' + 'now');
    expect(src).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
    expect(src).not.toContain('withEmblemContext');
    expect(src).not.toContain('document.createElement');
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
  });

  it('guards null, undefined, non-object, and partial ctx lacking save/restore on all 5 entry points in both OffscreenCanvas and OffscreenCanvas=null modes without mutating cache stats', () => {
    const invalidContexts: readonly unknown[] = [
      null,
      undefined,
      {},
      { save: () => undefined },
      { restore: () => undefined },
      { drawImage: () => undefined },
      42,
      'not-a-ctx',
    ];

    const callAllFive = (ctxCandidate: unknown): void => {
      const ctx = ctxCandidate as CanvasRenderingContext2D;
      drawClanEmblem(ctx, 'corrode', 32, 32, 24);
      drawElementEmblem(ctx, 'fire', 32, 32, 24);
      drawRoomMarker(ctx, 'boss', 32, 32, 24);
      drawStatusGlyph(ctx, 'shield', 32, 32, 24);
      drawRelicCategoryEmblem(ctx, 'combat', 32, 32, 24);
    };

    // 1. DOM mode: cold cache stays empty, zero offscreen canvases created
    activeOffscreenStub = installOffscreenCanvasStub();
    for (const badCtx of invalidContexts) {
      expect(() => callAllFive(badCtx)).not.toThrow();
    }
    expect(activeOffscreenStub.canvases.length).toBe(0);
    expect(getEmblemCacheStats()).toEqual({
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    });

    // 2. DOM mode: warm cache stats & canvases remain untouched even for already-cached keys
    const validDest = createMockCanvas2D();
    callAllFive(validDest.ctx);
    const statsBeforeBadCalls = getEmblemCacheStats();
    const canvasesBeforeBadCalls = activeOffscreenStub.canvases.length;
    expect(statsBeforeBadCalls.size).toBe(5);
    expect(statsBeforeBadCalls.misses).toBe(5);

    for (const badCtx of invalidContexts) {
      expect(() => callAllFive(badCtx)).not.toThrow();
    }
    expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforeBadCalls);
    expect(getEmblemCacheStats()).toEqual(statsBeforeBadCalls);

    // 3. No-OffscreenCanvas mode (OffscreenCanvas === null): returns cleanly without throwing or mutating cache stats
    disposeEmblemCaches();
    activeOffscreenStub.restore();
    activeOffscreenStub = null;

    const prevOffscreenDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: null,
    });
    try {
      for (const badCtx of invalidContexts) {
        expect(() => callAllFive(badCtx)).not.toThrow();
      }
      expect(getEmblemCacheStats()).toEqual({
        size: 0,
        maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
        bytes: 0,
        maxBytes: MAX_EMBLEM_CACHE_BYTES,
        hits: 0,
        misses: 0,
      });
    } finally {
      if (prevOffscreenDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffscreenDesc);
      }
    }
  });

  it('falls back to direct vector rendering when offscreen renderVector(offCtx) throws or offCtx is partial without leaking canvas or cache stats', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1a. Throwing offscreen renderVector(offCtx) -> releases offCanvas, balances offCtx saveDepth, falls back to direct ctx draw
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnBeginPath: true });
    const throwingOffDest = createMockCanvas2D();
    expect(() => {
      drawClanEmblem(throwingOffDest.ctx, 'corrode', 32, 32, 24);
      drawElementEmblem(throwingOffDest.ctx, 'fire', 32, 32, 24);
      drawRoomMarker(throwingOffDest.ctx, 'boss', 32, 32, 24);
      drawStatusGlyph(throwingOffDest.ctx, 'shield', 32, 32, 24);
      drawRelicCategoryEmblem(throwingOffDest.ctx, 'combat', 32, 32, 24);
    }).not.toThrow();
    expect(throwingOffDest.paintOps.length).toBeGreaterThan(0);
    expect(throwingOffDest.drawImages.length).toBe(0);
    expect(throwingOffDest.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(5);
    for (const failedOff of activeOffscreenStub.canvases) {
      expect(failedOff.maxWidthSet()).toBeGreaterThan(0);
      expect(failedOff.width).toBe(0);
      expect(failedOff.height).toBe(0);
      expect(failedOff.ctxRecord.getSaveDepth()).toBe(0);
    }
    expect(getEmblemCacheStats()).toEqual({
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    });

    // 1b. Partial offCtx (has save/restore/translate/scale, omits beginPath) -> releases offCanvas & falls back to direct ctx draw
    // Reset after 1a's 5 consecutive throws so this separate partial-offCtx probe runs against a fresh unlatched constructor.
    disposeEmblemCaches();
    const canvasesBeforePartial = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setOffscreenCtxOptions({ omitBeginPath: true });
    const partialOffDest = createMockCanvas2D();
    expect(() => drawClanEmblem(partialOffDest.ctx, 'echo', 32, 32, 24)).not.toThrow();
    expect(partialOffDest.paintOps.length).toBeGreaterThan(0);
    expect(partialOffDest.drawImages.length).toBe(0);
    expect(partialOffDest.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforePartial + 1);
    const failedPartialOff = activeOffscreenStub.canvases[canvasesBeforePartial]!;
    expect(failedPartialOff.maxWidthSet()).toBeGreaterThan(0);
    expect(failedPartialOff.width).toBe(0);
    expect(failedPartialOff.height).toBe(0);
    expect(failedPartialOff.ctxRecord.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().misses).toBe(0);
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
  });

  it('falls back to direct vector rendering when ctx.drawImage throws on cache miss or hit without evicting entries, mutating stats, or bumping LRU order', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1. Throwing ctx.drawImage on cache MISS -> releases offCanvas, does NOT evict existing entries or corrupt stats, falls back to direct vector
    const healthyDpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
    });
    const idxBeforeExisting = activeOffscreenStub.canvases.length;
    drawElementEmblem(healthyDpr2.ctx, 'metal', 120, 120, 128, { color: '#aa4422' });
    const existingCanvas = activeOffscreenStub.canvases[idxBeforeExisting]!;
    const statsBeforeMissThrow = getEmblemCacheStats();
    expect(statsBeforeMissThrow.size).toBe(1);
    expect(existingCanvas.width).toBeGreaterThan(0);

    const throwingMissDpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
      throwOnDrawImage: true,
    });
    const idxBeforeFailedMiss = activeOffscreenStub.canvases.length;
    expect(() =>
      drawElementEmblem(throwingMissDpr2.ctx, 'fire', 120, 120, 128, { color: '#22aa44' }),
    ).not.toThrow();
    expect(throwingMissDpr2.paintOps.length).toBeGreaterThan(0);
    expect(throwingMissDpr2.drawImages.length).toBe(0);
    expect(throwingMissDpr2.getSaveDepth()).toBe(0);

    // Failed miss offscreen canvas was zeroed; existing 128px entry was NOT evicted; stats unchanged
    const failedMissCanvas = activeOffscreenStub.canvases[idxBeforeFailedMiss]!;
    expect(failedMissCanvas.maxWidthSet()).toBeGreaterThan(0);
    expect(failedMissCanvas.width).toBe(0);
    expect(failedMissCanvas.height).toBe(0);
    expect(existingCanvas.width).toBeGreaterThan(0);
    expect(existingCanvas.height).toBeGreaterThan(0);
    expect(getEmblemCacheStats()).toEqual(statsBeforeMissThrow);

    // Pre-existing entry still serves a normal cache hit on healthy ctx
    healthyDpr2.reset();
    drawElementEmblem(healthyDpr2.ctx, 'metal', 120, 120, 128, { color: '#aa4422' });
    expect(healthyDpr2.drawImages.length).toBe(1);
    expect(healthyDpr2.drawImages[0]!.image).toBe(existingCanvas);
    expect(getEmblemCacheStats().hits).toBe(statsBeforeMissThrow.hits + 1);

    // 2. Throwing ctx.drawImage on cache HIT -> falls back to direct vector, does NOT increment hits, does NOT bump LRU order
    disposeEmblemCaches();
    const startIdx3 = activeOffscreenStub.canvases.length;
    // At dpr=2, size=96 each entry is 304x304x4 = 369,664 B -> 3 entries fit (~1.11 MB), 4th evicts oldest
    drawClanEmblem(healthyDpr2.ctx, 'corrode', 80, 80, 96, { color: '#aa1111' }); // A (oldest)
    drawClanEmblem(healthyDpr2.ctx, 'corrode', 80, 80, 96, { color: '#11aa11' }); // B
    drawClanEmblem(healthyDpr2.ctx, 'corrode', 80, 80, 96, { color: '#1111aa' }); // C
    const canvasA = activeOffscreenStub.canvases[startIdx3]!;
    const canvasB = activeOffscreenStub.canvases[startIdx3 + 1]!;
    const canvasC = activeOffscreenStub.canvases[startIdx3 + 2]!;
    const statsBeforeHitThrow = getEmblemCacheStats();
    const canvasesBeforeHitThrow = activeOffscreenStub.canvases.length;
    expect(statsBeforeHitThrow.size).toBe(3);

    const throwingHitDpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
      throwOnDrawImage: true,
    });
    expect(() =>
      drawClanEmblem(throwingHitDpr2.ctx, 'corrode', 80, 80, 96, { color: '#aa1111' }),
    ).not.toThrow();
    expect(throwingHitDpr2.paintOps.length).toBeGreaterThan(0);
    expect(throwingHitDpr2.drawImages.length).toBe(0);
    expect(throwingHitDpr2.getSaveDepth()).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforeHitThrow);
    expect(getEmblemCacheStats()).toEqual(statsBeforeHitThrow);
    expect(canvasA.width).toBeGreaterThan(0);
    expect(canvasA.height).toBeGreaterThan(0);

    // Insert D on healthy ctx -> A MUST still be evicted (failed hit did not refresh A's LRU recency)
    drawClanEmblem(healthyDpr2.ctx, 'corrode', 80, 80, 96, { color: '#aaaa11' }); // D
    expect(canvasA.width).toBe(0);
    expect(canvasA.height).toBe(0);
    expect(canvasB.width).toBeGreaterThan(0);
    expect(canvasB.height).toBeGreaterThan(0);
    expect(canvasC.width).toBeGreaterThan(0);
    expect(canvasC.height).toBeGreaterThan(0);

    // Failed hit on B still leaves B healthy for subsequent normal hit
    throwingHitDpr2.reset();
    expect(() =>
      drawClanEmblem(throwingHitDpr2.ctx, 'corrode', 80, 80, 96, { color: '#11aa11' }),
    ).not.toThrow();
    expect(throwingHitDpr2.paintOps.length).toBeGreaterThan(0);
    const hitsBeforeHealthyB = getEmblemCacheStats().hits;
    healthyDpr2.reset();
    drawClanEmblem(healthyDpr2.ctx, 'corrode', 80, 80, 96, { color: '#11aa11' });
    expect(healthyDpr2.drawImages.length).toBe(1);
    expect(healthyDpr2.drawImages[0]!.image).toBe(canvasB);
    expect(getEmblemCacheStats().hits).toBe(hitsBeforeHealthyB + 1);
  });

  it('performs zero Map.prototype.set / Map.prototype.delete churn on steady-state cache hits while preserving true LRU recency on eviction', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
    });

    // At dpr=2, size=96 each entry is 304x304x4 = 369,664 B -> 3 entries fit (~1.11 MB), 4th evicts LRU
    drawClanEmblem(dpr2.ctx, 'corrode', 80, 80, 96, { color: '#aa1111' }); // A (oldest)
    drawClanEmblem(dpr2.ctx, 'corrode', 80, 80, 96, { color: '#11aa11' }); // B
    drawClanEmblem(dpr2.ctx, 'corrode', 80, 80, 96, { color: '#1111aa' }); // C
    const canvasA = activeOffscreenStub.canvases[0]!;
    const canvasB = activeOffscreenStub.canvases[1]!;
    const canvasC = activeOffscreenStub.canvases[2]!;
    expect(getEmblemCacheStats().size).toBe(3);
    expect(getEmblemCacheStats().hits).toBe(0);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      dpr2.reset();
      mapSetSpy.mockClear();
      mapDeleteSpy.mockClear();

      // 20 repeated steady-state cache hits on oldest entry A -> ZERO Map set/delete churn!
      for (let i = 0; i < 20; i += 1) {
        drawClanEmblem(dpr2.ctx, 'corrode', 80 + i, 80, 96, { color: '#aa1111' });
      }

      expect(mapSetSpy).toHaveBeenCalledTimes(0);
      expect(mapDeleteSpy).toHaveBeenCalledTimes(0);
      expect(getEmblemCacheStats().hits).toBe(20);
      expect(getEmblemCacheStats().misses).toBe(3);
      expect(dpr2.drawImages.length).toBe(20);
      expect(dpr2.pathOps.length).toBe(0);
      expect(dpr2.paintOps.length).toBe(0);

      // Insert D -> touched A MUST survive via monotonic lastUsed tick, while untouched B is evicted!
      drawClanEmblem(dpr2.ctx, 'corrode', 80, 80, 96, { color: '#aaaa11' }); // D
      expect(canvasA.width).toBeGreaterThan(0);
      expect(canvasA.height).toBeGreaterThan(0);
      expect(canvasB.width).toBe(0);
      expect(canvasB.height).toBe(0);
      expect(canvasC.width).toBeGreaterThan(0);
      expect(canvasC.height).toBeGreaterThan(0);

      // Touch C (again with zero Map churn), then insert E -> A (now older than C and D) is evicted while C survives
      mapSetSpy.mockClear();
      mapDeleteSpy.mockClear();
      drawClanEmblem(dpr2.ctx, 'corrode', 80, 80, 96, { color: '#1111aa' }); // hit C
      expect(mapSetSpy).toHaveBeenCalledTimes(0);
      expect(mapDeleteSpy).toHaveBeenCalledTimes(0);
      expect(getEmblemCacheStats().hits).toBe(21);

      drawClanEmblem(dpr2.ctx, 'corrode', 80, 80, 96, { color: '#aa11aa' }); // E
      expect(canvasA.width).toBe(0);
      expect(canvasA.height).toBe(0);
      expect(canvasC.width).toBeGreaterThan(0);
      expect(canvasC.height).toBeGreaterThan(0);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
    }
  });

  it('supports bypassCache: true with zero OffscreenCanvas allocations, never calls document.createElement, and keeps prewarmCreatureRenderer allocation-free', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const createElementSpy = vi.fn(() => {
      throw new Error('document.createElement must never be called by emblem cache');
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: { createElement: createElementSpy },
    });

    try {
      // 1. bypassCache: true across all 5 entry points -> direct vector, 0 OffscreenCanvas, 0 document.createElement
      const bypassRec = createMockCanvas2D();
      drawClanEmblem(bypassRec.ctx, 'corrode', 32, 32, 24, { bypassCache: true });
      drawElementEmblem(bypassRec.ctx, 'fire', 32, 32, 24, { bypassCache: true });
      drawRoomMarker(bypassRec.ctx, 'boss', 32, 32, 24, { bypassCache: true });
      drawStatusGlyph(bypassRec.ctx, 'shield', 32, 32, 24, { bypassCache: true });
      drawRelicCategoryEmblem(bypassRec.ctx, 'combat', 32, 32, 24, { bypassCache: true });

      expect(bypassRec.paintOps.length).toBeGreaterThan(0);
      expect(bypassRec.drawImages.length).toBe(0);
      expect(bypassRec.getSaveDepth()).toBe(0);
      expect(activeOffscreenStub.canvases.length).toBe(0);
      expect(createElementSpy).toHaveBeenCalledTimes(0);
      expect(getEmblemCacheStats()).toEqual({
        size: 0,
        maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
        bytes: 0,
        maxBytes: MAX_EMBLEM_CACHE_BYTES,
        hits: 0,
        misses: 0,
      });

      // 2. Normal cached rendering uses OffscreenCanvas and NEVER calls document.createElement
      const cachedRec = createMockCanvas2D();
      const drawFive = (ctx: CanvasRenderingContext2D): void => {
        drawClanEmblem(ctx, 'corrode', 32, 32, 24);
        drawElementEmblem(ctx, 'fire', 32, 32, 24);
        drawRoomMarker(ctx, 'boss', 32, 32, 24);
        drawStatusGlyph(ctx, 'shield', 32, 32, 24);
        drawRelicCategoryEmblem(ctx, 'combat', 32, 32, 24);
      };
      drawFive(cachedRec.ctx); // 5 misses
      drawFive(cachedRec.ctx); // 5 hits
      expect(activeOffscreenStub.canvases.length).toBe(5);
      expect(cachedRec.drawImages.length).toBe(10);
      expect(cachedRec.paintOps.length).toBe(0);
      expect(getEmblemCacheStats().size).toBe(5);
      expect(getEmblemCacheStats().misses).toBe(5);
      expect(getEmblemCacheStats().hits).toBe(5);
      expect(createElementSpy).toHaveBeenCalledTimes(0);

      // 3. bypassCache: true even on already-cached keys skips cache lookup/hit counting and renders directly
      const bypassWarmRec = createMockCanvas2D();
      drawClanEmblem(bypassWarmRec.ctx, 'corrode', 32, 32, 24, { bypassCache: true });
      drawElementEmblem(bypassWarmRec.ctx, 'fire', 32, 32, 24, { bypassCache: true });
      expect(bypassWarmRec.paintOps.length).toBeGreaterThan(0);
      expect(bypassWarmRec.drawImages.length).toBe(0);
      expect(activeOffscreenStub.canvases.length).toBe(5);
      expect(getEmblemCacheStats().hits).toBe(5);
      expect(getEmblemCacheStats().misses).toBe(5);
      expect(createElementSpy).toHaveBeenCalledTimes(0);

      // 4. prewarmCreatureRenderer allocates 0 OffscreenCanvas emblem surfaces and restores bypassCache=false afterwards
      disposeEmblemCaches();
      const canvasesBeforePrewarm = activeOffscreenStub.canvases.length;
      const noop = (): void => {};
      const creatureRec = createMockCanvas2D();
      const creatureCtx = Object.assign(creatureRec.ctx as unknown as Record<string, unknown>, {
        rect: noop,
        clip: noop,
        clearRect: noop,
        rotate: noop,
        ellipse: noop,
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
      }) as unknown as CanvasRenderingContext2D;
      const specs: readonly CreatureRenderSpec[] = [
        { speciesId: 'ash_sentinel', clan: 'ember', element: 'fire' },
        { speciesId: 'jade_warden', clan: 'seal', element: 'water' },
      ];

      const warmed = prewarmCreatureRenderer(specs, [128], creatureCtx);
      expect(warmed).toBe(2);
      expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforePrewarm);
      expect(getEmblemCacheStats().size).toBe(0);
      expect(createElementSpy).toHaveBeenCalledTimes(0);

      // After prewarmCreatureRenderer completes, normal drawCreature caches element emblems via OffscreenCanvas
      drawCreature(creatureCtx, specs[0]!, 64, 64, 128, 0);
      expect(activeOffscreenStub.canvases.length).toBeGreaterThan(canvasesBeforePrewarm);
      expect(getEmblemCacheStats().size).toBeGreaterThan(0);
      expect(createElementSpy).toHaveBeenCalledTimes(0);
    } finally {
      if (prevDocDesc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    }
  });

  it('[R84-3] guards minimal save/restore-only and incomplete vector ctx stubs across all 5 emblem entry points without throwing, calling save/restore, or mutating cache stats', () => {
    const requiredVectorMethods = [
      'save',
      'restore',
      'translate',
      'beginPath',
      'moveTo',
      'lineTo',
      'closePath',
      'stroke',
      'fill',
      'arc',
    ] as const;

    const makeStub = (
      included: readonly string[],
      extra?: Record<string, unknown>,
    ): {
      readonly ctx: CanvasRenderingContext2D;
      readonly getSaveCalls: () => number;
      readonly getRestoreCalls: () => number;
    } => {
      let saveCalls = 0;
      let restoreCalls = 0;
      const noop = (): void => {};
      const obj: Record<string, unknown> = { ...(extra ?? {}) };
      for (const method of included) {
        if (method === 'save') {
          obj.save = () => {
            saveCalls += 1;
          };
        } else if (method === 'restore') {
          obj.restore = () => {
            restoreCalls += 1;
          };
        } else {
          obj[method] = noop;
        }
      }
      return {
        ctx: obj as unknown as CanvasRenderingContext2D,
        getSaveCalls: () => saveCalls,
        getRestoreCalls: () => restoreCalls,
      };
    };

    const callAllFive = (ctx: CanvasRenderingContext2D, bypassCache = false): void => {
      const opts = bypassCache ? { bypassCache: true } : undefined;
      drawClanEmblem(ctx, 'corrode', 32, 32, 24, opts);
      drawClanEmblem(ctx, 'seal', 32, 32, 24, opts);
      drawElementEmblem(ctx, 'fire', 32, 32, 24, opts);
      drawRoomMarker(ctx, 'boss', 32, 32, 24, opts);
      drawRoomMarker(ctx, 'vault', 32, 32, 24, opts);
      drawStatusGlyph(ctx, 'shield', 32, 32, 24, opts);
      drawRelicCategoryEmblem(ctx, 'dungeon', 32, 32, 24, opts);
      drawRelicCategoryEmblem(ctx, 'pact', 32, 32, 24, opts);
    };

    const buildInvalidStubs = () => [
      { label: 'save/restore only', stub: makeStub(['save', 'restore']) },
      {
        label: 'save/restore + drawImage only',
        stub: makeStub(['save', 'restore'], { drawImage: () => {} }),
      },
      { label: 'save/restore/translate only', stub: makeStub(['save', 'restore', 'translate']) },
      ...requiredVectorMethods.map((missing) => ({
        label: `missing ${missing}`,
        stub: makeStub(requiredVectorMethods.filter((m) => m !== missing)),
      })),
    ];

    // 1. OffscreenCanvas mode (cold & bypassCache)
    activeOffscreenStub = installOffscreenCanvasStub();
    for (const { label, stub } of buildInvalidStubs()) {
      expect(() => callAllFive(stub.ctx, false), `OffscreenCanvas mode (${label})`).not.toThrow();
      expect(() => callAllFive(stub.ctx, true), `bypassCache mode (${label})`).not.toThrow();
      expect(stub.getSaveCalls(), `saveCalls (${label})`).toBe(0);
      expect(stub.getRestoreCalls(), `restoreCalls (${label})`).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length).toBe(0);
    expect(getEmblemCacheStats()).toEqual({
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    });

    // 2. Partial offCtx lacking a required core vector method (e.g. arc) is rejected cleanly before offCtx.save()
    const partialOffDest = createMockCanvas2D();
    const prevOffDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    let partialOffSaveCalls = 0;
    let partialOffZeroed = false;
    class PartialOffCtxCanvas {
      private _w: number;
      private _h: number;
      constructor(w: number, h: number) {
        this._w = w;
        this._h = h;
      }
      get width() {
        return this._w;
      }
      set width(v: number) {
        this._w = v;
        if (v === 0 && this._h === 0) partialOffZeroed = true;
      }
      get height() {
        return this._h;
      }
      set height(v: number) {
        this._h = v;
        if (this._w === 0 && v === 0) partialOffZeroed = true;
      }
      getContext(type: string) {
        if (type !== '2d') return null;
        return {
          save: () => {
            partialOffSaveCalls += 1;
          },
          restore: () => {},
          translate: () => {},
          scale: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          stroke: () => {},
          fill: () => {},
          // Intentionally omits required core method `arc`
          fillRect: () => {},
          strokeRect: () => {},
        };
      }
    }
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: PartialOffCtxCanvas,
    });
    try {
      expect(() => drawClanEmblem(partialOffDest.ctx, 'seal', 32, 32, 24)).not.toThrow();
      expect(partialOffSaveCalls).toBe(0);
      expect(partialOffZeroed).toBe(true);
      expect(partialOffDest.paintOps.length).toBeGreaterThan(0);
      expect(partialOffDest.drawImages.length).toBe(0);
      expect(partialOffDest.getSaveDepth()).toBe(0);
      expect(getEmblemCacheStats().size).toBe(0);
    } finally {
      if (prevOffDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevOffDesc);
      }
    }

    // 3. Direct vector mode (OffscreenCanvas === null)
    activeOffscreenStub.restore();
    activeOffscreenStub = null;
    const prevNullDesc = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: null,
    });
    try {
      for (const { label, stub } of buildInvalidStubs()) {
        expect(() => callAllFive(stub.ctx), `OffscreenCanvas=null (${label})`).not.toThrow();
        expect(stub.getSaveCalls(), `saveCalls null-offscreen (${label})`).toBe(0);
        expect(stub.getRestoreCalls(), `restoreCalls null-offscreen (${label})`).toBe(0);
      }
    } finally {
      if (prevNullDesc === undefined) {
        delete (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas;
      } else {
        Object.defineProperty(globalThis, 'OffscreenCanvas', prevNullDesc);
      }
    }
  });

  it('[R85-7] latches degraded OffscreenCanvas constructors after consecutive init failures while allowing single transient recovery & dispose reset', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1) Single transient null-context failure recovers on the same constructor WITHOUT disposeEmblemCaches()
    activeOffscreenStub.setReturnNullContext(true);
    const transientRec = createMockCanvas2D();
    drawClanEmblem(transientRec.ctx, 'corrode', 32, 32, 24);
    expect(transientRec.paintOps.length).toBeGreaterThan(0);
    expect(transientRec.drawImages.length).toBe(0);

    activeOffscreenStub.setReturnNullContext(false);
    const recoveredRec = createMockCanvas2D();
    drawClanEmblem(recoveredRec.ctx, 'corrode', 32, 32, 24);
    expect(recoveredRec.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // 2) Permanently degraded OffscreenCanvas (null getContext) latches and stops allocating canvases
    disposeEmblemCaches();
    activeOffscreenStub.setReturnNullContext(true);
    const startCanvases = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 20; i += 1) {
      const rec = createMockCanvas2D();
      drawElementEmblem(rec.ctx, 'fire', 32, 32, 20 + (i % 4), { color: `#${(0x304050 + i * 0x010203).toString(16).slice(0, 6)}` });
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    const allocatedDuringBurst = activeOffscreenStub.canvases.length - startCanvases;
    expect(allocatedDuringBurst).toBeGreaterThanOrEqual(3);
    expect(allocatedDuringBurst).toBeLessThanOrEqual(5);

    // Subsequent calls while latched allocate strictly 0 new OffscreenCanvas instances
    const latchedCount = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 10; i += 1) {
      const rec = createMockCanvas2D();
      drawRoomMarker(rec.ctx, 'boss', 32, 32, 24);
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length).toBe(latchedCount);
    expect(getEmblemCacheStats().size).toBe(0);

    // 3) disposeEmblemCaches() clears the latch so a recovered constructor caches again
    activeOffscreenStub.setReturnNullContext(false);
    disposeEmblemCaches();
    const afterDisposeRec = createMockCanvas2D();
    drawStatusGlyph(afterDisposeRec.ctx, 'shield', 32, 32, 24);
    expect(afterDisposeRec.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // 4) Permanently throwing constructor also latches after bounded probes
    disposeEmblemCaches();
    let ctorCalls = 0;
    const savedCtor = globalThis.OffscreenCanvas;
    class AlwaysThrowEmblemOffscreen {
      constructor() {
        ctorCalls += 1;
        throw new Error('permanently broken emblem OffscreenCanvas');
      }
    }
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: AlwaysThrowEmblemOffscreen,
    });
    try {
      for (let i = 0; i < 15; i += 1) {
        const rec = createMockCanvas2D();
        expect(() => drawRelicCategoryEmblem(rec.ctx, 'combat', 32, 32, 24)).not.toThrow();
        expect(rec.paintOps.length).toBeGreaterThan(0);
      }
      expect(ctorCalls).toBeGreaterThanOrEqual(3);
      expect(ctorCalls).toBeLessThanOrEqual(5);
    } finally {
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        writable: true,
        value: savedCtor,
      });
    }
  });

  it('[83b670dd P1-5a] quantizes cached emblem box sizing & offscreen renderVector to canonical sizeBucket/lwBucket for call-order independence while preserving LOD boundaries and direct fallback exactness', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    const runOrder = (
      firstSize: number,
      firstLw: number,
      secondSize: number,
      secondLw: number,
    ) => {
      disposeEmblemCaches();
      const dest = createMockCanvas2D();
      drawClanEmblem(dest.ctx, 'seal', 48, 56, firstSize, { lineWidth: firstLw });
      drawClanEmblem(dest.ctx, 'seal', 48, 56, secondSize, { lineWidth: secondLw });
      expect(dest.drawImages.length).toBe(2);
      const first = dest.drawImages[0]!;
      const second = dest.drawImages[1]!;
      return {
        sharedBitmap: first.image === second.image,
        width: first.image.width,
        height: first.image.height,
        dx: first.dx,
        dy: first.dy,
        dw: first.dw,
        dh: first.dh,
        minCoord: first.image.ctxRecord.getMinPaintedCoord(),
        maxCoord: first.image.ctxRecord.getMaxPaintedCoord(),
        paintOps: [...first.image.ctxRecord.paintOps],
      };
    };

    // 24.0 (lw=2.01) vs 24.2 (lw=2.04) share sizeBucket=48, lodTier=3, lwBucket=20 ->
    // box dimensions & offscreen vector coords MUST be identical regardless of call order.
    const orderA = runOrder(24.0, 2.01, 24.2, 2.04);
    const orderB = runOrder(24.2, 2.04, 24.0, 2.01);
    expect(orderA.sharedBitmap).toBe(true);
    expect(orderB.sharedBitmap).toBe(true);
    expect(orderB.width).toBe(orderA.width);
    expect(orderB.height).toBe(orderA.height);
    expect(orderB.dw).toBe(orderA.dw);
    expect(orderB.dh).toBe(orderA.dh);
    expect(orderB.dx).toBe(orderA.dx);
    expect(orderB.dy).toBe(orderA.dy);
    expect(orderB.minCoord).toBeCloseTo(orderA.minCoord, 6);
    expect(orderB.maxCoord).toBeCloseTo(orderA.maxCoord, 6);
    expect(orderB.paintOps).toEqual(orderA.paintOps);

    // Sub-bucket quantization around lodTier boundaries preserves distinct LOD semantics:
    // 1) 11.8 (lodTier=1, isCompact=true) vs 11.9 (lodTier=1) share key & stay identical across order,
    //    and remain strictly distinct from 12.0 (lodTier=2, isCompact=false).
    const runRoomOrder = (a: number, b: number) => {
      disposeEmblemCaches();
      const dest = createMockCanvas2D();
      drawRoomMarker(dest.ctx, 'vault', 32, 32, a);
      drawRoomMarker(dest.ctx, 'vault', 32, 32, b);
      const first = dest.drawImages[0]!;
      const second = dest.drawImages[1]!;
      return {
        sharedBitmap: first.image === second.image,
        width: first.image.width,
        dw: first.dw,
        minCoord: first.image.ctxRecord.getMinPaintedCoord(),
        maxCoord: first.image.ctxRecord.getMaxPaintedCoord(),
      };
    };
    const compactA = runRoomOrder(11.8, 11.9);
    const compactB = runRoomOrder(11.9, 11.8);
    expect(compactA.sharedBitmap).toBe(true);
    expect(compactB.sharedBitmap).toBe(true);
    expect(compactB.width).toBe(compactA.width);
    expect(compactB.dw).toBe(compactA.dw);
    expect(compactB.minCoord).toBeCloseTo(compactA.minCoord, 6);
    expect(compactB.maxCoord).toBeCloseTo(compactA.maxCoord, 6);

    // 2) 18.55 (lodTier=2, r<7.8 -> 1 stroke on water) vs 18.6 (lodTier=3, r>=7.8 -> 2 strokes on water)
    //    both round to sizeBucket=37; canonical renderSize clamp keeps lodTier=2 at 18.5 and lodTier=3 at 19.
    disposeEmblemCaches();
    const waterDest = createMockCanvas2D();
    drawElementEmblem(waterDest.ctx, 'water', 32, 32, 18.55);
    drawElementEmblem(waterDest.ctx, 'water', 32, 32, 18.6);
    expect(waterDest.drawImages[0]!.image).not.toBe(waterDest.drawImages[1]!.image);
    const waterLowStrokes = waterDest.drawImages[0]!.image.ctxRecord.paintOps.filter(
      (op) => op === 'stroke',
    ).length;
    const waterHighStrokes = waterDest.drawImages[1]!.image.ctxRecord.paintOps.filter(
      (op) => op === 'stroke',
    ).length;
    expect(waterLowStrokes).toBe(1);
    expect(waterHighStrokes).toBe(2);

    // 3) 7.8 (lodTier=0) vs 8.0 (lodTier=1) remain distinct and stay within [0, width]
    disposeEmblemCaches();
    const tinyDest = createMockCanvas2D();
    drawRoomMarker(tinyDest.ctx, 'entrance', 32, 32, 7.8);
    drawRoomMarker(tinyDest.ctx, 'entrance', 32, 32, 8.0);
    expect(tinyDest.drawImages[0]!.image).not.toBe(tinyDest.drawImages[1]!.image);
    expect(tinyDest.drawImages[0]!.image.ctxRecord.getMinPaintedCoord()).toBeGreaterThanOrEqual(0);
    expect(tinyDest.drawImages[0]!.image.ctxRecord.getMaxPaintedCoord()).toBeLessThanOrEqual(
      tinyDest.drawImages[0]!.image.width,
    );

    // 4) Direct fallback (bypassCache: true) still uses caller's exact unquantized size and lineWidth
    const directA = createMockCanvas2D();
    const directB = createMockCanvas2D();
    drawClanEmblem(directA.ctx, 'corrode', 40, 40, 24.0, { lineWidth: 2.01, bypassCache: true });
    drawClanEmblem(directB.ctx, 'corrode', 40, 40, 24.2, { lineWidth: 2.04, bypassCache: true });
    expect(directA.drawImages.length).toBe(0);
    expect(directB.drawImages.length).toBe(0);
    expect(directB.getMaxPaintedCoord()).toBeGreaterThan(directA.getMaxPaintedCoord());
  });

  it('[e72b-P1-3] latches OffscreenCanvas circuit breaker after 5 consecutive renderVector or drawImage failures while preserving 1-4 transient failure recovery and dispose reset', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1) 4 consecutive renderVector(offCtx) throws still recover on call 5 WITHOUT disposeEmblemCaches(), resetting failure count
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnBeginPath: true });
    for (let i = 0; i < 4; i += 1) {
      const rec = createMockCanvas2D();
      expect(() => drawClanEmblem(rec.ctx, 'corrode', 32, 32, 24)).not.toThrow();
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length).toBe(4);
    for (const c of activeOffscreenStub.canvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    expect(getEmblemCacheStats().size).toBe(0);

    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    const recoveredAfterRender = createMockCanvas2D();
    drawClanEmblem(recoveredAfterRender.ctx, 'corrode', 32, 32, 24);
    expect(recoveredAfterRender.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // Confirm failure counter reset on success: another 4 transient throws + recovery still succeeds without disposeEmblemCaches()
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnBeginPath: true });
    for (let i = 0; i < 4; i += 1) {
      const rec = createMockCanvas2D();
      drawElementEmblem(rec.ctx, 'fire', 32, 32, 24);
      expect(rec.drawImages.length).toBe(0);
    }
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    const recoveredSecondWave = createMockCanvas2D();
    drawElementEmblem(recoveredSecondWave.ctx, 'fire', 32, 32, 24);
    expect(recoveredSecondWave.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(2);

    // 2) 5 consecutive renderVector(offCtx) throws latch circuit breaker -> frames 6..20 allocate strictly 0 OffscreenCanvas instances
    disposeEmblemCaches();
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnBeginPath: true });
    const startRenderBurst = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 20; i += 1) {
      const rec = createMockCanvas2D();
      expect(() =>
        drawElementEmblem(rec.ctx, 'metal', 32, 32, 20 + (i % 4), {
          color: `#${(0x314159 + i * 0x010101).toString(16).slice(0, 6)}`,
        }),
      ).not.toThrow();
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    const renderBurstAllocations = activeOffscreenStub.canvases.length - startRenderBurst;
    expect(renderBurstAllocations).toBe(5);
    for (let i = startRenderBurst; i < activeOffscreenStub.canvases.length; i += 1) {
      expect(activeOffscreenStub.canvases[i]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[i]!.height).toBe(0);
    }
    expect(getEmblemCacheStats().size).toBe(0);

    // Even if offCtx recovers, latched constructor allocates 0 canvases until disposeEmblemCaches()
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    const latchedRenderCount = activeOffscreenStub.canvases.length;
    const stillLatchedRec = createMockCanvas2D();
    drawRoomMarker(stillLatchedRec.ctx, 'boss', 32, 32, 24);
    expect(stillLatchedRec.drawImages.length).toBe(0);
    expect(stillLatchedRec.paintOps.length).toBeGreaterThan(0);
    expect(activeOffscreenStub.canvases.length).toBe(latchedRenderCount);

    disposeEmblemCaches();
    const unlatchedAfterRender = createMockCanvas2D();
    drawRoomMarker(unlatchedAfterRender.ctx, 'boss', 32, 32, 24);
    expect(unlatchedAfterRender.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // 3) 4 consecutive ctx.drawImage throws on cache miss recover on call 5 WITHOUT disposeEmblemCaches()
    disposeEmblemCaches();
    const startDrawImageTransient = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 4; i += 1) {
      const badBlit = createMockCanvas2D({ throwOnDrawImage: true });
      expect(() => drawStatusGlyph(badBlit.ctx, 'shield', 32, 32, 24)).not.toThrow();
      expect(badBlit.paintOps.length).toBeGreaterThan(0);
      expect(badBlit.drawImages.length).toBe(0);
      expect(badBlit.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length - startDrawImageTransient).toBe(4);

    const healthyAfterBlitFault = createMockCanvas2D();
    drawStatusGlyph(healthyAfterBlitFault.ctx, 'shield', 32, 32, 24);
    expect(healthyAfterBlitFault.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // 4) 5 consecutive ctx.drawImage throws on cache miss latch circuit breaker -> frames 6..20 allocate strictly 0 OffscreenCanvas instances
    disposeEmblemCaches();
    const startDrawImageBurst = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 20; i += 1) {
      const badBlit = createMockCanvas2D({ throwOnDrawImage: true });
      expect(() =>
        drawRelicCategoryEmblem(badBlit.ctx, 'combat', 32, 32, 20 + (i % 4), {
          color: `#${(0x415161 + i * 0x010101).toString(16).slice(0, 6)}`,
        }),
      ).not.toThrow();
      expect(badBlit.paintOps.length).toBeGreaterThan(0);
      expect(badBlit.drawImages.length).toBe(0);
      expect(badBlit.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length - startDrawImageBurst).toBe(5);
    for (let i = startDrawImageBurst; i < activeOffscreenStub.canvases.length; i += 1) {
      expect(activeOffscreenStub.canvases[i]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[i]!.height).toBe(0);
    }
    expect(getEmblemCacheStats().size).toBe(0);

    // While latched, even a healthy ctx performs 0 OffscreenCanvas allocations until disposeEmblemCaches()
    const latchedBlitCount = activeOffscreenStub.canvases.length;
    const healthyWhileLatched = createMockCanvas2D();
    drawClanEmblem(healthyWhileLatched.ctx, 'seal', 32, 32, 24);
    expect(healthyWhileLatched.drawImages.length).toBe(0);
    expect(healthyWhileLatched.paintOps.length).toBeGreaterThan(0);
    expect(activeOffscreenStub.canvases.length).toBe(latchedBlitCount);

    disposeEmblemCaches();
    const unlatchedAfterBlit = createMockCanvas2D();
    drawClanEmblem(unlatchedAfterBlit.ctx, 'seal', 32, 32, 24);
    expect(unlatchedAfterBlit.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);

    // 5) Mixed consecutive failures (2 null getContext + 2 renderVector throws + 1 drawImage throw = 5) latch without premature reset before renderVector/drawImage
    disposeEmblemCaches();
    const startMixed = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setReturnNullContext(true);
    for (let i = 0; i < 2; i += 1) {
      drawClanEmblem(createMockCanvas2D().ctx, 'echo', 32, 32, 24);
    }
    activeOffscreenStub.setReturnNullContext(false);
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnBeginPath: true });
    for (let i = 0; i < 2; i += 1) {
      drawClanEmblem(createMockCanvas2D().ctx, 'echo', 32, 32, 24);
    }
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    drawClanEmblem(createMockCanvas2D({ throwOnDrawImage: true }).ctx, 'echo', 32, 32, 24);
    expect(activeOffscreenStub.canvases.length - startMixed).toBe(5);

    // Frame 6 on healthy ctx must see the latched breaker (0 allocations) until disposeEmblemCaches()
    const afterMixedCount = activeOffscreenStub.canvases.length;
    const healthyAfterMixed = createMockCanvas2D();
    drawClanEmblem(healthyAfterMixed.ctx, 'echo', 32, 32, 24);
    expect(healthyAfterMixed.drawImages.length).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(afterMixedCount);

    disposeEmblemCaches();
    const recoveredAfterMixed = createMockCanvas2D();
    drawClanEmblem(recoveredAfterMixed.ctx, 'echo', 32, 32, 24);
    expect(recoveredAfterMixed.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
  });

  it('[c721e482 P1-7] guards cache miss OffscreenCanvas construction and offscreen vector rendering against reentrant disposeEmblemCaches()', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const zeroStats = {
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    };

    // 1) Reentrant disposeEmblemCaches() inside new OffscreenCanvas() -> orphan canvas released, stats strictly zero
    const warmRec = createMockCanvas2D();
    drawClanEmblem(warmRec.ctx, 'corrode', 32, 32, 24);
    const prevCanvas = activeOffscreenStub.canvases[0]!;
    expect(getEmblemCacheStats().size).toBe(1);

    let disposeTriggered = false;
    activeOffscreenStub.setOnConstruct(() => {
      if (!disposeTriggered) {
        disposeTriggered = true;
        disposeEmblemCaches();
      }
    });
    const ctorIdx = activeOffscreenStub.canvases.length;
    const ctorRec = createMockCanvas2D();
    drawClanEmblem(ctorRec.ctx, 'seal', 32, 32, 24);
    activeOffscreenStub.setOnConstruct(undefined);

    const orphanFromCtor = activeOffscreenStub.canvases[ctorIdx]!;
    expect(disposeTriggered).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(prevCanvas.width).toBe(0);
    expect(prevCanvas.height).toBe(0);
    expect(orphanFromCtor.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanFromCtor.width).toBe(0);
    expect(orphanFromCtor.height).toBe(0);
    expect(ctorRec.getSaveDepth()).toBe(0);
    expect(ctorRec.paintOps.length + ctorRec.drawImages.length).toBeGreaterThan(0);

    // 1b) Reentrant disposeEmblemCaches() inside offCanvas.getContext('2d') (normal & null return)
    const warmGetCtx = createMockCanvas2D();
    drawClanEmblem(warmGetCtx.ctx, 'corrode', 32, 32, 24);
    expect(getEmblemCacheStats().size).toBe(1);

    let getCtxDisposed = false;
    activeOffscreenStub.setOnGetContext(() => {
      if (!getCtxDisposed) {
        getCtxDisposed = true;
        disposeEmblemCaches();
      }
    });
    const getCtxIdx = activeOffscreenStub.canvases.length;
    const getCtxRec = createMockCanvas2D();
    drawClanEmblem(getCtxRec.ctx, 'echo', 32, 32, 24);
    activeOffscreenStub.setOnGetContext(undefined);

    const orphanFromGetCtx = activeOffscreenStub.canvases[getCtxIdx]!;
    expect(getCtxDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(orphanFromGetCtx.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanFromGetCtx.width).toBe(0);
    expect(orphanFromGetCtx.height).toBe(0);
    expect(getCtxRec.getSaveDepth()).toBe(0);
    expect(getCtxRec.paintOps.length + getCtxRec.drawImages.length).toBeGreaterThan(0);

    // getContext('2d') calls disposeEmblemCaches() and returns null -> orphan released, new-epoch init breaker NOT polluted
    let getCtxNullDisposed = false;
    activeOffscreenStub.setReturnNullContext(true);
    activeOffscreenStub.setOnGetContext(() => {
      if (!getCtxNullDisposed) {
        getCtxNullDisposed = true;
        disposeEmblemCaches();
      }
    });
    const getCtxNullIdx = activeOffscreenStub.canvases.length;
    const getCtxNullRec = createMockCanvas2D();
    drawClanEmblem(getCtxNullRec.ctx, 'ember', 32, 32, 24);
    activeOffscreenStub.setOnGetContext(undefined);

    const orphanFromGetCtxNull = activeOffscreenStub.canvases[getCtxNullIdx]!;
    expect(getCtxNullDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(orphanFromGetCtxNull.width).toBe(0);
    expect(orphanFromGetCtxNull.height).toBe(0);
    expect(getCtxNullRec.paintOps.length).toBeGreaterThan(0);
    expect(getCtxNullRec.getSaveDepth()).toBe(0);

    // 4 new-epoch null-context failures (< 5 threshold) must still recover on call 5
    for (let i = 0; i < 4; i += 1) {
      drawClanEmblem(createMockCanvas2D().ctx, 'ember', 32, 32, 24);
    }
    activeOffscreenStub.setReturnNullContext(false);
    const healthyAfterGetCtxNull = createMockCanvas2D();
    drawClanEmblem(healthyAfterGetCtxNull.ctx, 'ember', 32, 32, 24);
    expect(healthyAfterGetCtxNull.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
    disposeEmblemCaches();

    // 2) Reentrant disposeEmblemCaches() inside offscreen vector drawing (normal return) -> orphan released, stats zero
    const warmRec2 = createMockCanvas2D();
    drawElementEmblem(warmRec2.ctx, 'metal', 32, 32, 24);
    expect(getEmblemCacheStats().size).toBe(1);

    let vectorDisposed = false;
    activeOffscreenStub.setOffscreenCtxOptions({
      onBeginPath: () => {
        if (!vectorDisposed) {
          vectorDisposed = true;
          disposeEmblemCaches();
        }
      },
    });
    const vecIdx = activeOffscreenStub.canvases.length;
    const vecRec = createMockCanvas2D();
    drawElementEmblem(vecRec.ctx, 'fire', 32, 32, 24);
    activeOffscreenStub.setOffscreenCtxOptions(undefined);

    const orphanFromVec = activeOffscreenStub.canvases[vecIdx]!;
    expect(vectorDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(orphanFromVec.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanFromVec.width).toBe(0);
    expect(orphanFromVec.height).toBe(0);
    expect(orphanFromVec.ctxRecord.getSaveDepth()).toBe(0);
    expect(vecRec.getSaveDepth()).toBe(0);
    expect(vecRec.paintOps.length + vecRec.drawImages.length).toBeGreaterThan(0);

    // 3) Reentrant disposeEmblemCaches() + throw inside offscreen vector drawing -> orphan released, stats zero,
    //    AND stale init failure MUST NOT pollute the new epoch's OffscreenCanvas failure counter
    let vectorThrowDisposed = false;
    activeOffscreenStub.setOffscreenCtxOptions({
      onBeginPath: () => {
        if (!vectorThrowDisposed) {
          vectorThrowDisposed = true;
          disposeEmblemCaches();
        }
      },
      throwOnBeginPath: true,
    });
    const vecThrowIdx = activeOffscreenStub.canvases.length;
    const vecThrowRec = createMockCanvas2D();
    expect(() => drawRoomMarker(vecThrowRec.ctx, 'boss', 32, 32, 24)).not.toThrow();
    activeOffscreenStub.setOffscreenCtxOptions(undefined);

    const orphanFromVecThrow = activeOffscreenStub.canvases[vecThrowIdx]!;
    expect(vectorThrowDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(orphanFromVecThrow.width).toBe(0);
    expect(orphanFromVecThrow.height).toBe(0);
    expect(orphanFromVecThrow.ctxRecord.getSaveDepth()).toBe(0);
    expect(vecThrowRec.paintOps.length).toBeGreaterThan(0);
    expect(vecThrowRec.drawImages.length).toBe(0);
    expect(vecThrowRec.getSaveDepth()).toBe(0);

    // 4 new-epoch init failures (< 5 threshold) must NOT latch the breaker if the stale pre-dispose failure was ignored
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnBeginPath: true });
    for (let i = 0; i < 4; i += 1) {
      drawRoomMarker(createMockCanvas2D().ctx, 'vault', 32, 32, 24);
    }
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    const healthyAfterVecThrow = createMockCanvas2D();
    drawRoomMarker(healthyAfterVecThrow.ctx, 'vault', 32, 32, 24);
    expect(healthyAfterVecThrow.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
  });

  it('[c721e482 P1-7] guards cache miss ctx.drawImage reentrant disposeEmblemCaches() (normal return & throw) without leaking canvases, stats, or circuit-breaker strikes', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const zeroStats = {
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    };

    // 1) Cache miss ctx.drawImage calls disposeEmblemCaches() and returns normally
    const warmRec = createMockCanvas2D();
    drawClanEmblem(warmRec.ctx, 'corrode', 32, 32, 24);
    const warmCanvas = activeOffscreenStub.canvases[0]!;
    expect(getEmblemCacheStats().size).toBe(1);

    let missNormalDisposed = false;
    const missNormalRec = createMockCanvas2D({
      onDrawImage: () => {
        if (!missNormalDisposed) {
          missNormalDisposed = true;
          disposeEmblemCaches();
        }
      },
    });
    const missNormalIdx = activeOffscreenStub.canvases.length;
    drawClanEmblem(missNormalRec.ctx, 'ember', 32, 32, 24);

    const orphanMissNormal = activeOffscreenStub.canvases[missNormalIdx]!;
    expect(missNormalDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(warmCanvas.width).toBe(0);
    expect(warmCanvas.height).toBe(0);
    expect(orphanMissNormal.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanMissNormal.width).toBe(0);
    expect(orphanMissNormal.height).toBe(0);
    expect(missNormalRec.drawImages.length).toBe(1);
    expect(missNormalRec.paintOps.length).toBe(0);
    expect(missNormalRec.getSaveDepth()).toBe(0);

    // Subsequent normal draw caches cleanly in the new epoch
    const nextAfterNormal = createMockCanvas2D();
    drawClanEmblem(nextAfterNormal.ctx, 'ember', 32, 32, 24);
    expect(nextAfterNormal.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().misses).toBe(1);
    expect(getEmblemCacheStats().hits).toBe(0);

    // 2) Cache miss ctx.drawImage calls disposeEmblemCaches() and throws ->
    //    stats zeroed, orphan released, direct vector fallback runs cleanly, AND neither per-ctx nor global breaker is polluted
    let shouldDisposeAndThrow = true;
    let shouldThrowOnly = false;
    const missThrowRec = createMockCanvas2D({
      onDrawImage: () => {
        if (shouldDisposeAndThrow) {
          shouldDisposeAndThrow = false;
          disposeEmblemCaches();
          throw new Error('miss drawImage failed after reentrant dispose');
        }
        if (shouldThrowOnly) {
          throw new Error('new-epoch transient drawImage failure');
        }
      },
    });
    const missThrowIdx = activeOffscreenStub.canvases.length;
    expect(() => drawStatusGlyph(missThrowRec.ctx, 'shield', 32, 32, 24)).not.toThrow();

    const orphanMissThrow = activeOffscreenStub.canvases[missThrowIdx]!;
    expect(shouldDisposeAndThrow).toBe(false);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(orphanMissThrow.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanMissThrow.width).toBe(0);
    expect(orphanMissThrow.height).toBe(0);
    expect(missThrowRec.drawImages.length).toBe(0);
    expect(missThrowRec.paintOps.length).toBeGreaterThan(0);
    expect(missThrowRec.getSaveDepth()).toBe(0);

    // Verify per-ctx breaker was NOT polluted in new epoch: 4 subsequent failures on missThrowRec (< 5) still allow call 5 to cache
    shouldThrowOnly = true;
    for (let i = 0; i < 4; i += 1) {
      drawStatusGlyph(missThrowRec.ctx, 'shield', 32, 32, 24);
    }
    shouldThrowOnly = false;
    missThrowRec.reset();
    drawStatusGlyph(missThrowRec.ctx, 'shield', 32, 32, 24);
    expect(missThrowRec.drawImages.length).toBe(1);
    expect(missThrowRec.paintOps.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(1);

    // Verify global drawImage breaker was NOT polluted in new epoch:
    // reentrant dispose + throw on ctx0, then 4 distinct throwing contexts fail miss drawImage, then healthy ctx MUST still cache
    let globalDisposeThrowDone = false;
    const globalTriggerRec = createMockCanvas2D({
      onDrawImage: () => {
        if (!globalDisposeThrowDone) {
          globalDisposeThrowDone = true;
          disposeEmblemCaches();
          throw new Error('global miss drawImage throw after dispose');
        }
      },
    });
    expect(() => drawRelicCategoryEmblem(globalTriggerRec.ctx, 'combat', 32, 32, 24)).not.toThrow();
    expect(getEmblemCacheStats()).toEqual(zeroStats);

    for (let i = 0; i < 4; i += 1) {
      const badCtx = createMockCanvas2D({ throwOnDrawImage: true });
      drawRelicCategoryEmblem(badCtx.ctx, 'combat', 32, 32, 24);
    }
    const healthyGlobalRec = createMockCanvas2D();
    drawRelicCategoryEmblem(healthyGlobalRec.ctx, 'combat', 32, 32, 24);
    expect(healthyGlobalRec.drawImages.length).toBe(1);
    expect(healthyGlobalRec.paintOps.length).toBe(0);
    expect(getEmblemCacheStats().size).toBe(1);
  });

  it('[c721e482 P1-7] guards cache hit ctx.drawImage reentrant disposeEmblemCaches() (normal return & throw) without corrupting hits, stats, or circuit breakers', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const zeroStats = {
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    };

    // 1) Cache hit ctx.drawImage calls disposeEmblemCaches() and returns normally -> hits MUST stay 0 (not 1)
    const warmRec = createMockCanvas2D();
    drawElementEmblem(warmRec.ctx, 'water', 32, 32, 24);
    const cachedCanvas = activeOffscreenStub.canvases[0]!;
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().misses).toBe(1);
    expect(getEmblemCacheStats().hits).toBe(0);

    let hitNormalDisposed = false;
    const hitNormalRec = createMockCanvas2D({
      onDrawImage: () => {
        if (!hitNormalDisposed) {
          hitNormalDisposed = true;
          disposeEmblemCaches();
        }
      },
    });
    drawElementEmblem(hitNormalRec.ctx, 'water', 32, 32, 24);

    expect(hitNormalDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(cachedCanvas.width).toBe(0);
    expect(cachedCanvas.height).toBe(0);
    expect(hitNormalRec.drawImages.length).toBe(1);
    expect(hitNormalRec.paintOps.length).toBe(0);
    expect(hitNormalRec.getSaveDepth()).toBe(0);

    // 2) Cache hit ctx.drawImage calls disposeEmblemCaches() and throws ->
    //    stats zeroed, safe direct vector fallback with saveDepth === 0, AND per-ctx failure counter NOT polluted
    const warmRec2 = createMockCanvas2D();
    drawClanEmblem(warmRec2.ctx, 'echo', 32, 32, 24);
    const cachedCanvas2 = activeOffscreenStub.canvases[activeOffscreenStub.canvases.length - 1]!;
    expect(getEmblemCacheStats().size).toBe(1);

    let hitShouldDisposeAndThrow = true;
    let hitShouldThrowOnly = false;
    const hitThrowRec = createMockCanvas2D({
      onDrawImage: () => {
        if (hitShouldDisposeAndThrow) {
          hitShouldDisposeAndThrow = false;
          disposeEmblemCaches();
          throw new Error('hit drawImage failed after reentrant dispose');
        }
        if (hitShouldThrowOnly) {
          throw new Error('new-epoch transient hit drawImage failure');
        }
      },
    });
    expect(() => drawClanEmblem(hitThrowRec.ctx, 'echo', 32, 32, 24)).not.toThrow();

    expect(hitShouldDisposeAndThrow).toBe(false);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(cachedCanvas2.width).toBe(0);
    expect(cachedCanvas2.height).toBe(0);
    expect(hitThrowRec.drawImages.length).toBe(0);
    expect(hitThrowRec.paintOps.length).toBeGreaterThan(0);
    expect(hitThrowRec.getSaveDepth()).toBe(0);

    // Re-warm cache in new epoch, then run 4 transient hit failures on hitThrowRec (< 5 threshold);
    // 5th healthy call on hitThrowRec MUST still hit the cache (proving stale pre-dispose failure did not pollute new epoch)
    const warmRec3 = createMockCanvas2D();
    drawClanEmblem(warmRec3.ctx, 'echo', 32, 32, 24);
    expect(getEmblemCacheStats().size).toBe(1);

    hitShouldThrowOnly = true;
    for (let i = 0; i < 4; i += 1) {
      drawClanEmblem(hitThrowRec.ctx, 'echo', 32, 32, 24);
    }
    hitShouldThrowOnly = false;
    hitThrowRec.reset();
    drawClanEmblem(hitThrowRec.ctx, 'echo', 32, 32, 24);
    expect(hitThrowRec.drawImages.length).toBe(1);
    expect(hitThrowRec.paintOps.length).toBe(0);
    expect(hitThrowRec.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().hits).toBe(1);

    // 3) Stale pre-dispose hit returning normally MUST NOT reset new-epoch per-ctx failure strikes
    disposeEmblemCaches();
    const warmRec4 = createMockCanvas2D();
    drawStatusGlyph(warmRec4.ctx, 'charge', 32, 32, 24);
    expect(getEmblemCacheStats().size).toBe(1);

    let reentrantEpoch1Disposed = false;
    let reentrantEpoch1Throw = false;
    const staleResetRec = createMockCanvas2D({
      onDrawImage: () => {
        if (!reentrantEpoch1Disposed) {
          reentrantEpoch1Disposed = true;
          disposeEmblemCaches();
          // Inside the new epoch, accumulate 4 consecutive drawImage failures on staleResetRec
          reentrantEpoch1Throw = true;
          for (let i = 0; i < 4; i += 1) {
            drawStatusGlyph(staleResetRec.ctx, 'charge', 32, 32, 24);
          }
          reentrantEpoch1Throw = false;
          // Outer stale hit now returns normally — MUST NOT clear the 4 new-epoch strikes!
          return;
        }
        if (reentrantEpoch1Throw) {
          throw new Error('new-epoch drawImage failure inside callback');
        }
      },
    });
    drawStatusGlyph(staleResetRec.ctx, 'charge', 32, 32, 24);
    expect(getEmblemCacheStats()).toEqual(zeroStats);

    // 1 more failure in the new epoch reaches 5 and latches staleResetRec (proving outer stale hit did not reset it)
    reentrantEpoch1Throw = true;
    drawStatusGlyph(staleResetRec.ctx, 'charge', 32, 32, 24);
    reentrantEpoch1Throw = false;
    staleResetRec.reset();
    drawStatusGlyph(staleResetRec.ctx, 'charge', 32, 32, 24);
    expect(staleResetRec.drawImages.length).toBe(0);
    expect(staleResetRec.paintOps.length).toBeGreaterThan(0);
    expect(staleResetRec.getSaveDepth()).toBe(0);
  });

  it('[77422d47 P2-1] prevents same-epoch reentrant same-key draws inside releaseOffscreenCanvas width=0 setter (LRU eviction & same-key overwrite) from double-counting bytes or leaking canvases', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // 1) LRU eviction path: fill cache to MAX_EMBLEM_CACHE_ENTRIES (160), then trigger eviction
    //    whose width=0 setter reentrantly draws the SAME key in the SAME epoch (NO disposeEmblemCaches()).
    const fillRec = createMockCanvas2D();
    for (let i = 0; i < MAX_EMBLEM_CACHE_ENTRIES; i += 1) {
      const hex = `#${(0x200000 + i * 0x000305).toString(16).padStart(6, '0')}`;
      drawClanEmblem(fillRec.ctx, 'corrode', 32, 32, 24, { color: hex });
    }
    expect(getEmblemCacheStats().size).toBe(MAX_EMBLEM_CACHE_ENTRIES);
    const oldestCanvas = activeOffscreenStub.canvases[0]!;
    const secondOldestCanvas = activeOffscreenStub.canvases[1]!;
    const entryBytes = oldestCanvas.width * oldestCanvas.height * 4;
    expect(entryBytes).toBeGreaterThan(0);

    const targetColor = '#fe7733';
    let lruReentered = false;
    const innerLruRec = createMockCanvas2D();
    oldestCanvas.setOnZeroWidth(() => {
      if (!lruReentered) {
        lruReentered = true;
        drawClanEmblem(innerLruRec.ctx, 'corrode', 32, 32, 24, { color: targetColor });
      }
    });

    const outerCanvasIdx = activeOffscreenStub.canvases.length;
    const outerLruRec = createMockCanvas2D();
    drawClanEmblem(outerLruRec.ctx, 'corrode', 32, 32, 24, { color: targetColor });

    expect(lruReentered).toBe(true);
    const outerCanvas = activeOffscreenStub.canvases[outerCanvasIdx]!;
    const innerCanvas = activeOffscreenStub.canvases[outerCanvasIdx + 1]!;
    expect(outerCanvas).toBeDefined();
    expect(innerCanvas).toBeDefined();

    // Evicted oldest canvas and superseded inner reentrant canvas MUST both be zeroed 0x0
    expect(oldestCanvas.width).toBe(0);
    expect(oldestCanvas.height).toBe(0);
    expect(innerCanvas.maxWidthSet()).toBeGreaterThan(0);
    expect(innerCanvas.width).toBe(0);
    expect(innerCanvas.height).toBe(0);
    // Outer winning canvas and un-evicted second-oldest entry remain live
    expect(outerCanvas.width).toBeGreaterThan(0);
    expect(outerCanvas.height).toBeGreaterThan(0);
    expect(secondOldestCanvas.width).toBeGreaterThan(0);
    expect(secondOldestCanvas.height).toBeGreaterThan(0);

    // Cache occupancy and byte accounting MUST exactly equal the sum of live canvases (zero double-counting)
    const liveCanvasesAfterLru = activeOffscreenStub.canvases.filter(
      (c) => c.width > 0 || c.height > 0,
    );
    const expectedLiveBytesAfterLru = liveCanvasesAfterLru.reduce(
      (sum, c) => sum + c.width * c.height * 4,
      0,
    );
    const statsAfterLru = getEmblemCacheStats();
    expect(statsAfterLru.size).toBeLessThanOrEqual(MAX_EMBLEM_CACHE_ENTRIES);
    expect(statsAfterLru.size).toBe(liveCanvasesAfterLru.length);
    expect(statsAfterLru.bytes).toBe(expectedLiveBytesAfterLru);
    expect(statsAfterLru.bytes).toBe(statsAfterLru.size * entryBytes);
    expect(outerLruRec.drawImages.length).toBe(1);
    expect(innerLruRec.drawImages.length).toBe(1);
    expect(outerLruRec.getSaveDepth()).toBe(0);
    expect(innerLruRec.getSaveDepth()).toBe(0);

    // Cache hit for targetColor serves outerCanvas cleanly
    const hitCheckRec = createMockCanvas2D();
    drawClanEmblem(hitCheckRec.ctx, 'corrode', 32, 32, 24, { color: targetColor });
    expect(hitCheckRec.drawImages.length).toBe(1);
    expect(hitCheckRec.drawImages[0]!.image).toBe(outerCanvas);

    // 2) Same-key overwrite path: outer drawImage reentrantly inserts inner1 for same key,
    //    then inner1.width=0 setter reentrantly inserts inner2 for same key (still same epoch).
    disposeEmblemCaches();
    const overwriteStartIdx = activeOffscreenStub.canvases.length;
    let firstReentered = false;
    let secondReentered = false;
    const innerRec1 = createMockCanvas2D();
    const innerRec2 = createMockCanvas2D();
    const outerOverwriteRec = createMockCanvas2D({
      onDrawImage: () => {
        if (!firstReentered) {
          firstReentered = true;
          const inner1Idx = activeOffscreenStub!.canvases.length;
          drawClanEmblem(innerRec1.ctx, 'seal', 32, 32, 24);
          const inner1Canvas = activeOffscreenStub!.canvases[inner1Idx]!;
          inner1Canvas.setOnZeroWidth(() => {
            if (!secondReentered) {
              secondReentered = true;
              drawClanEmblem(innerRec2.ctx, 'seal', 32, 32, 24);
            }
          });
        }
      },
    });
    drawClanEmblem(outerOverwriteRec.ctx, 'seal', 32, 32, 24);

    expect(firstReentered).toBe(true);
    expect(secondReentered).toBe(true);
    const outerOverwriteCanvas = activeOffscreenStub.canvases[overwriteStartIdx]!;
    const inner1Canvas = activeOffscreenStub.canvases[overwriteStartIdx + 1]!;
    const inner2Canvas = activeOffscreenStub.canvases[overwriteStartIdx + 2]!;
    expect(inner1Canvas.maxWidthSet()).toBeGreaterThan(0);
    expect(inner1Canvas.width).toBe(0);
    expect(inner1Canvas.height).toBe(0);
    expect(inner2Canvas.maxWidthSet()).toBeGreaterThan(0);
    expect(inner2Canvas.width).toBe(0);
    expect(inner2Canvas.height).toBe(0);
    expect(outerOverwriteCanvas.width).toBeGreaterThan(0);
    expect(outerOverwriteCanvas.height).toBeGreaterThan(0);

    const liveCanvasesAfterOverwrite = activeOffscreenStub.canvases.filter(
      (c) => c.width > 0 || c.height > 0,
    );
    const expectedOverwriteBytes = liveCanvasesAfterOverwrite.reduce(
      (sum, c) => sum + c.width * c.height * 4,
      0,
    );
    const statsAfterOverwrite = getEmblemCacheStats();
    expect(liveCanvasesAfterOverwrite.length).toBe(1);
    expect(statsAfterOverwrite.size).toBe(1);
    expect(statsAfterOverwrite.bytes).toBe(expectedOverwriteBytes);
    expect(outerOverwriteRec.getSaveDepth()).toBe(0);

    // Final dispose zeroes every allocated canvas with zero leaks
    disposeEmblemCaches();
    for (const c of activeOffscreenStub.canvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it('[77422d47 P2-2] guards resolveCacheScaleFactor ctx.getTransform() reentrant disposeEmblemCaches() without populating stale cache or leaking saveDepth', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const zeroStats = {
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    };

    const warmRec = createMockCanvas2D();
    drawClanEmblem(warmRec.ctx, 'corrode', 32, 32, 24);
    const warmCanvas = activeOffscreenStub.canvases[0]!;
    expect(getEmblemCacheStats().size).toBe(1);

    let getTransformDisposed = false;
    const canvasesBefore = activeOffscreenStub.canvases.length;
    const getTransformRec = createMockCanvas2D({
      onGetTransform: () => {
        if (!getTransformDisposed) {
          getTransformDisposed = true;
          disposeEmblemCaches();
        }
      },
    });
    drawClanEmblem(getTransformRec.ctx, 'seal', 32, 32, 24);

    expect(getTransformDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(warmCanvas.width).toBe(0);
    expect(warmCanvas.height).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(canvasesBefore);
    expect(getTransformRec.drawImages.length).toBe(0);
    expect(getTransformRec.paintOps.length).toBeGreaterThan(0);
    expect(getTransformRec.getSaveDepth()).toBe(0);

    // Subsequent normal draw caches cleanly in the new epoch
    const nextRec = createMockCanvas2D();
    drawClanEmblem(nextRec.ctx, 'seal', 32, 32, 24);
    expect(nextRec.drawImages.length).toBe(1);
    expect(nextRec.getSaveDepth()).toBe(0);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().misses).toBe(1);
    expect(getEmblemCacheStats().hits).toBe(0);
  });

  it('[77422d47 P2-2] guards same-key overwrite releaseOffscreenCanvas(existing.canvas) width=0 setter reentrant disposeEmblemCaches() without leaking orphan offCanvas or stats', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const zeroStats = {
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    };

    // Warm a bystander entry so we confirm full disposal on reentrant disposeEmblemCaches()
    const bystanderRec = createMockCanvas2D();
    drawElementEmblem(bystanderRec.ctx, 'fire', 32, 32, 24);
    const bystanderCanvas = activeOffscreenStub.canvases[0]!;
    expect(getEmblemCacheStats().size).toBe(1);

    let innerInserted = false;
    let overwriteDisposed = false;
    const innerRec = createMockCanvas2D();
    const outerIdx = activeOffscreenStub.canvases.length;
    let existingCanvas: MockCanvasElement | null = null;
    const outerRec = createMockCanvas2D({
      onDrawImage: () => {
        if (!innerInserted) {
          innerInserted = true;
          const innerIdx = activeOffscreenStub!.canvases.length;
          drawElementEmblem(innerRec.ctx, 'metal', 32, 32, 24);
          existingCanvas = activeOffscreenStub!.canvases[innerIdx]!;
          existingCanvas.setOnZeroWidth(() => {
            if (!overwriteDisposed) {
              overwriteDisposed = true;
              disposeEmblemCaches();
            }
          });
        }
      },
    });
    drawElementEmblem(outerRec.ctx, 'metal', 32, 32, 24);

    const orphanOuterCanvas = activeOffscreenStub.canvases[outerIdx]!;
    expect(innerInserted).toBe(true);
    expect(overwriteDisposed).toBe(true);
    expect(existingCanvas).not.toBeNull();
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(bystanderCanvas.width).toBe(0);
    expect(bystanderCanvas.height).toBe(0);
    expect(existingCanvas!.width).toBe(0);
    expect(existingCanvas!.height).toBe(0);
    expect(orphanOuterCanvas.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanOuterCanvas.width).toBe(0);
    expect(orphanOuterCanvas.height).toBe(0);
    expect(outerRec.drawImages.length).toBe(1);
    expect(outerRec.paintOps.length).toBe(0);
    expect(outerRec.getSaveDepth()).toBe(0);

    // Subsequent normal draw caches cleanly in the new epoch
    const nextRec = createMockCanvas2D();
    drawElementEmblem(nextRec.ctx, 'metal', 32, 32, 24);
    expect(nextRec.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().misses).toBe(1);
    expect(getEmblemCacheStats().hits).toBe(0);
  });

  it('[77422d47 P2-2] guards LRU eviction releaseOffscreenCanvas(oldestEntry.canvas) width=0 setter reentrant disposeEmblemCaches() without leaking orphan offCanvas or stats', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const zeroStats = {
      size: 0,
      maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_EMBLEM_CACHE_BYTES,
      hits: 0,
      misses: 0,
    };

    const fillRec = createMockCanvas2D();
    for (let i = 0; i < MAX_EMBLEM_CACHE_ENTRIES; i += 1) {
      const hex = `#${(0x300000 + i * 0x000307).toString(16).padStart(6, '0')}`;
      drawClanEmblem(fillRec.ctx, 'ember', 32, 32, 24, { color: hex });
    }
    expect(getEmblemCacheStats().size).toBe(MAX_EMBLEM_CACHE_ENTRIES);
    const oldestCanvas = activeOffscreenStub.canvases[0]!;
    const secondCanvas = activeOffscreenStub.canvases[1]!;

    let lruDisposed = false;
    oldestCanvas.setOnZeroWidth(() => {
      if (!lruDisposed) {
        lruDisposed = true;
        disposeEmblemCaches();
      }
    });

    const outerIdx = activeOffscreenStub.canvases.length;
    const evictRec = createMockCanvas2D();
    drawClanEmblem(evictRec.ctx, 'ember', 32, 32, 24, { color: '#fe1234' });

    const orphanOuterCanvas = activeOffscreenStub.canvases[outerIdx]!;
    expect(lruDisposed).toBe(true);
    expect(getEmblemCacheStats()).toEqual(zeroStats);
    expect(oldestCanvas.width).toBe(0);
    expect(oldestCanvas.height).toBe(0);
    expect(secondCanvas.width).toBe(0);
    expect(secondCanvas.height).toBe(0);
    expect(orphanOuterCanvas.maxWidthSet()).toBeGreaterThan(0);
    expect(orphanOuterCanvas.width).toBe(0);
    expect(orphanOuterCanvas.height).toBe(0);
    for (const c of activeOffscreenStub.canvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    expect(evictRec.drawImages.length).toBe(1);
    expect(evictRec.paintOps.length).toBe(0);
    expect(evictRec.getSaveDepth()).toBe(0);

    // Subsequent normal draw caches cleanly in the new epoch
    const nextRec = createMockCanvas2D();
    drawClanEmblem(nextRec.ctx, 'ember', 32, 32, 24, { color: '#fe1234' });
    expect(nextRec.drawImages.length).toBe(1);
    expect(getEmblemCacheStats().size).toBe(1);
    expect(getEmblemCacheStats().misses).toBe(1);
    expect(getEmblemCacheStats().hits).toBe(0);
  });
});
