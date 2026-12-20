import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  MAX_CREATURE_ANIM_CACHE_SIZE,
  MAX_CREATURE_CACHE_BYTES,
  MAX_CREATURE_CACHE_ENTRIES,
  MAX_CREATURE_CACHE_SIZE,
  disposeCreatureCaches,
  drawCreature,
  getCreatureCacheStats,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import {
  disposeEmblemCaches,
  getEmblemCacheStats,
} from '../src/render/emblems';
import {
  CLAN_COLORS,
  PALETTE,
  contrastRatio,
  withAlpha,
  type ClanId,
} from '../src/render/palette';

interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

interface RecordedDrawImage9 {
  readonly image: MockOffscreenCanvasSurface;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
  readonly argCount: number;
}

interface RecordedPaintEvent {
  readonly op: 'fill' | 'stroke';
  readonly style: unknown;
  readonly lineWidth: number;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly globalAlpha: number;
  readonly pathIndex: number;
}

interface MockCanvas2DOptions {
  readonly omitDrawImage?: boolean;
  readonly throwOnDrawImage?: boolean;
  readonly onDrawImage?: () => void;
  readonly omitBeginPath?: boolean;
  readonly throwOnBeginPath?: boolean;
  readonly throwOnStrokeAfter?: number;
  readonly initialTransform?: Matrix2D | null;
  readonly omitGetTransform?: boolean;
  readonly throwOnGetTransform?: boolean;
  readonly throwOnSetLineDash?: boolean;
  readonly initialGlobalAlpha?: number;
  readonly initialCompositeOp?: GlobalCompositeOperation;
  readonly initialImageSmoothingEnabled?: boolean;
  readonly initialFillStyle?: string;
  readonly initialStrokeStyle?: string;
  readonly initialLineWidth?: number;
  readonly initialLineDash?: readonly number[];
}

interface MockCanvas2DRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly pathOps: string[];
  readonly paintOps: string[];
  readonly paintEvents: RecordedPaintEvent[];
  readonly drawImages: RecordedDrawImage9[];
  readonly getSaveDepth: () => number;
  readonly getInitialGlobalAlphaAtFirstPaint: () => number | null;
  readonly getMinPaintedX: () => number;
  readonly getMaxPaintedX: () => number;
  readonly getMinPaintedY: () => number;
  readonly getMaxPaintedY: () => number;
  readonly getCurrentLineDash: () => readonly number[];
  readonly getGradientCount: () => number;
  readonly getStrokeAttemptCount: () => number;
  readonly setTransformMatrix: (m: Matrix2D | null) => void;
  readonly reset: () => void;
}

interface MockOffscreenCanvasSurface {
  width: number;
  height: number;
  readonly maxWidthSet: () => number;
  readonly maxHeightSet: () => number;
  readonly ctxRecord: MockCanvas2DRecord;
  setThrowOnZeroDimensions(opts: { width?: boolean; height?: boolean }): void;
  setOnZeroWidth(cb?: () => void): void;
  getContext(type: string): OffscreenCanvasRenderingContext2D | null;
}

function createMockCanvas2D(options?: MockCanvas2DOptions): MockCanvas2DRecord {
  const pathOps: string[] = [];
  const paintOps: string[] = [];
  const paintEvents: RecordedPaintEvent[] = [];
  const drawImages: RecordedDrawImage9[] = [];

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
  let fillStyle: unknown = options?.initialFillStyle ?? '';
  let strokeStyle: unknown = options?.initialStrokeStyle ?? '';
  let currentLineDash: readonly number[] = options?.initialLineDash
    ? [...options.initialLineDash]
    : [];
  let gradientCount = 0;
  let pathIndex = 0;
  let strokeCount = 0;

  let m: Matrix2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const stateStack: Array<{
    m: Matrix2D;
    globalAlpha: number;
    globalCompositeOperation: GlobalCompositeOperation;
    imageSmoothingEnabled: boolean;
    lineWidth: number;
    miterLimit: number;
    lineCap: string;
    lineJoin: string;
    fillStyle: unknown;
    strokeStyle: unknown;
    currentLineDash: readonly number[];
  }> = [];

  let curPathPoints: Array<readonly [number, number]> = [];
  let lastLocalX = 0;
  let lastLocalY = 0;
  let minPaintedX = Number.POSITIVE_INFINITY;
  let maxPaintedX = Number.NEGATIVE_INFINITY;
  let minPaintedY = Number.POSITIVE_INFINITY;
  let maxPaintedY = Number.NEGATIVE_INFINITY;

  let transformMatrix: Matrix2D | null =
    options?.initialTransform !== undefined
      ? options.initialTransform
      : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  const toWorld = (lx: number, ly: number): readonly [number, number] => [
    m.a * lx + m.c * ly + m.e,
    m.b * lx + m.d * ly + m.f,
  ];

  const pushPathPoint = (lx: number, ly: number): void => {
    curPathPoints.push(toWorld(lx, ly));
  };

  const commitBounds = (padWorld: number): void => {
    for (const [wx, wy] of curPathPoints) {
      if (wx - padWorld < minPaintedX) minPaintedX = wx - padWorld;
      if (wx + padWorld > maxPaintedX) maxPaintedX = wx + padWorld;
      if (wy - padWorld < minPaintedY) minPaintedY = wy - padWorld;
      if (wy + padWorld > maxPaintedY) maxPaintedY = wy + padWorld;
    }
  };

  const currentScale = (): number => {
    const sx = Math.hypot(m.a, m.b);
    const sy = Math.hypot(m.c, m.d);
    return Math.max(sx, sy);
  };

  const makeGrad = (kind: 'linear' | 'radial') => {
    gradientCount += 1;
    const stops: Array<{ offset: number; color: string }> = [];
    return {
      __kind: kind,
      stops,
      addColorStop(offset: number, color: string) {
        stops.push({ offset, color });
      },
    } as unknown as CanvasGradient;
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
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    save() {
      saveDepth += 1;
      stateStack.push({
        m: { ...m },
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
        m = prev.m;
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
    translate(tx: number, ty: number) {
      m = {
        a: m.a,
        b: m.b,
        c: m.c,
        d: m.d,
        e: m.a * tx + m.c * ty + m.e,
        f: m.b * tx + m.d * ty + m.f,
      };
    },
    scale(sx: number, sy: number) {
      m = {
        a: m.a * sx,
        b: m.b * sx,
        c: m.c * sy,
        d: m.d * sy,
        e: m.e,
        f: m.f,
      };
    },
    rotate(rad: number) {
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: -m.a * sin + m.c * cos,
        d: -m.b * sin + m.d * cos,
        e: m.e,
        f: m.f,
      };
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      m = { a, b, c, d, e, f };
    },
    setLineDash(segments: readonly number[]) {
      if (options?.throwOnSetLineDash) {
        throw new Error('setLineDash unsupported');
      }
      currentLineDash = [...segments];
    },
    getLineDash() {
      return [...currentLineDash];
    },
    closePath() {
      pathOps.push('closePath');
    },
    moveTo(x: number, y: number) {
      pathOps.push('moveTo');
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y);
    },
    lineTo(x: number, y: number) {
      pathOps.push('lineTo');
      lastLocalX = x;
      lastLocalY = y;
      pushPathPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      pathOps.push('quadraticCurveTo');
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPathPoint(
          mt * mt * x0 + 2 * mt * t * cpx + t * t * x,
          mt * mt * y0 + 2 * mt * t * cpy + t * t * y,
        );
      }
      lastLocalX = x;
      lastLocalY = y;
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ) {
      pathOps.push('bezierCurveTo');
      const x0 = lastLocalX;
      const y0 = lastLocalY;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const mt = 1 - t;
        pushPathPoint(
          mt * mt * mt * x0 + 3 * mt * mt * t * cp1x + 3 * mt * t * t * cp2x + t * t * t * x,
          mt * mt * mt * y0 + 3 * mt * mt * t * cp1y + 3 * mt * t * t * cp2y + t * t * t * y,
        );
      }
      lastLocalX = x;
      lastLocalY = y;
    },
    arc(x: number, y: number, r: number, sa: number, ea: number, ccw = false) {
      pathOps.push('arc');
      const sweep = ccw ? sa - ea : ea - sa;
      const effectiveSweep = Math.abs(sweep) < 1e-6 ? Math.PI * 2 : sweep;
      const steps = 16;
      for (let i = 0; i <= steps; i += 1) {
        const ang = ccw
          ? sa - (effectiveSweep * i) / steps
          : sa + (effectiveSweep * i) / steps;
        pushPathPoint(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      }
      lastLocalX = x + Math.cos(ea) * r;
      lastLocalY = y + Math.sin(ea) * r;
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ) {
      pathOps.push('ellipse');
      const steps = 12;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      for (let i = 0; i <= steps; i += 1) {
        const ang = sa + ((ea - sa) * i) / steps;
        const ex = Math.cos(ang) * rx;
        const ey = Math.sin(ang) * ry;
        pushPathPoint(x + ex * cosR - ey * sinR, y + ex * sinR + ey * cosR);
      }
    },
    rect(x: number, y: number, w: number, h: number) {
      pathOps.push('rect');
      pushPathPoint(x, y);
      pushPathPoint(x + w, y);
      pushPathPoint(x + w, y + h);
      pushPathPoint(x, y + h);
    },
    clip() {
      pathOps.push('clip');
    },
    clearRect() {
      // no-op
    },
    fill() {
      paintOps.push('fill');
      paintEvents.push({
        op: 'fill',
        style: fillStyle,
        lineWidth,
        lineJoin,
        miterLimit,
        globalAlpha,
        pathIndex,
      });
      if (firstPaintGlobalAlpha === null) {
        firstPaintGlobalAlpha = globalAlpha;
      }
      commitBounds(0);
    },
    stroke() {
      strokeCount += 1;
      if (options?.throwOnStrokeAfter !== undefined && strokeCount >= options.throwOnStrokeAfter) {
        throw new Error('injected stroke failure');
      }
      paintOps.push('stroke');
      paintEvents.push({
        op: 'stroke',
        style: strokeStyle,
        lineWidth,
        lineJoin,
        miterLimit,
        globalAlpha,
        pathIndex,
      });
      if (firstPaintGlobalAlpha === null) {
        firstPaintGlobalAlpha = globalAlpha;
      }
      commitBounds(lineWidth * 0.5 * currentScale());
    },
    fillRect(x: number, y: number, w: number, h: number) {
      paintOps.push('fillRect');
      curPathPoints = [toWorld(x, y), toWorld(x + w, y + h)];
      commitBounds(0);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      paintOps.push('strokeRect');
      curPathPoints = [toWorld(x, y), toWorld(x + w, y + h)];
      commitBounds(lineWidth * 0.5 * currentScale());
    },
    createLinearGradient() {
      return makeGrad('linear');
    },
    createRadialGradient() {
      return makeGrad('radial');
    },
  };

  if (!options?.omitBeginPath) {
    rawCtx.beginPath = () => {
      if (options?.throwOnBeginPath) {
        throw new Error('beginPath failed in mock');
      }
      pathIndex += 1;
      curPathPoints = [];
      pathOps.push('beginPath');
    };
  }

  if (!options?.omitDrawImage) {
    rawCtx.drawImage = function (
      image: MockOffscreenCanvasSurface,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dx: number,
      dy: number,
      dw: number,
      dh: number,
    ) {
      if (options?.onDrawImage !== undefined) {
        options.onDrawImage();
      }
      if (options?.throwOnDrawImage) {
        throw new Error('drawImage failed in mock');
      }
      drawImages.push({
        image,
        sx,
        sy,
        sw,
        sh,
        dx,
        dy,
        dw,
        dh,
        argCount: arguments.length,
      });
    };
  }

  if (!options?.omitGetTransform) {
    rawCtx.getTransform = () => {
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
    paintEvents,
    drawImages,
    getSaveDepth: () => saveDepth,
    getInitialGlobalAlphaAtFirstPaint: () => firstPaintGlobalAlpha,
    getMinPaintedX: () => minPaintedX,
    getMaxPaintedX: () => maxPaintedX,
    getMinPaintedY: () => minPaintedY,
    getMaxPaintedY: () => maxPaintedY,
    getCurrentLineDash: () => [...currentLineDash],
    getGradientCount: () => gradientCount,
    getStrokeAttemptCount: () => strokeCount,
    setTransformMatrix: (next) => {
      transformMatrix = next;
    },
    reset: () => {
      pathOps.length = 0;
      paintOps.length = 0;
      paintEvents.length = 0;
      drawImages.length = 0;
      firstPaintGlobalAlpha = null;
      minPaintedX = Number.POSITIVE_INFINITY;
      maxPaintedX = Number.NEGATIVE_INFINITY;
      minPaintedY = Number.POSITIVE_INFINITY;
      maxPaintedY = Number.NEGATIVE_INFINITY;
      strokeCount = 0;
    },
  };
}

interface StubbedOffscreenCanvasHandle {
  readonly canvases: MockOffscreenCanvasSurface[];
  setReturnNullContext(flag: boolean): void;
  setThrowOnConstruct(flag: boolean): void;
  setThrowOnGetContext(flag: boolean): void;
  setThrowOnZeroDimensionsForNew(opts?: { width?: boolean; height?: boolean }): void;
  setOnConstruct(cb?: (canvas: MockOffscreenCanvasSurface) => void): void;
  setOnGetContext(cb?: (canvas: MockOffscreenCanvasSurface) => void): void;
  setOnZeroDimensionsForNew(cb?: (canvas: MockOffscreenCanvasSurface) => void): void;
  setOffscreenCtxOptions(opts?: MockCanvas2DOptions): void;
  restore(): void;
}

function installOffscreenCanvasStub(): StubbedOffscreenCanvasHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  const canvases: MockOffscreenCanvasSurface[] = [];
  let returnNullContext = false;
  let throwOnConstruct = false;
  let throwOnGetContext = false;
  let throwOnZeroForNew: { width?: boolean; height?: boolean } | undefined;
  let onConstruct: ((canvas: MockOffscreenCanvasSurface) => void) | undefined;
  let onGetContext: ((canvas: MockOffscreenCanvasSurface) => void) | undefined;
  let onZeroForNew: ((canvas: MockOffscreenCanvasSurface) => void) | undefined;
  let offscreenCtxOptions: MockCanvas2DOptions | undefined;

  class MockOffscreenCanvas implements MockOffscreenCanvasSurface {
    private _width: number;
    private _height: number;
    private _maxW: number;
    private _maxH: number;
    private throwOnZeroWidth: boolean;
    private throwOnZeroHeight: boolean;
    private onZeroDimension: ((canvas: MockOffscreenCanvasSurface) => void) | undefined;
    private onZeroWidth: (() => void) | undefined;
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
      this.onZeroDimension = onZeroForNew;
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
      if (v === 0 && this.onZeroDimension !== undefined) {
        const cb = this.onZeroDimension;
        this.onZeroDimension = undefined;
        cb(this);
      }
      if (v === 0 && this.throwOnZeroWidth) {
        throw new Error('width=0 blocked on hostile OffscreenCanvas stub');
      }
      this._width = v;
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

    getContext(type: string): OffscreenCanvasRenderingContext2D | null {
      if (onGetContext !== undefined) {
        onGetContext(this);
      }
      if (throwOnGetContext) {
        throw new Error('getContext threw in test');
      }
      if (type !== '2d' || returnNullContext) {
        return null;
      }
      return this.ctxRecord.ctx as unknown as OffscreenCanvasRenderingContext2D;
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
    setOnConstruct(cb?: (canvas: MockOffscreenCanvasSurface) => void) {
      onConstruct = cb;
    },
    setOnGetContext(cb?: (canvas: MockOffscreenCanvasSurface) => void) {
      onGetContext = cb;
    },
    setOnZeroDimensionsForNew(cb?: (canvas: MockOffscreenCanvasSurface) => void) {
      onZeroForNew = cb;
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

let activeOffscreenStub: StubbedOffscreenCanvasHandle | null = null;

afterEach(() => {
  disposeCreatureCaches();
  disposeEmblemCaches();
  vi.restoreAllMocks();
  if (activeOffscreenStub !== null) {
    activeOffscreenStub.restore();
    activeOffscreenStub = null;
  }
});

describe('Creature OffscreenCanvas LRU sprite cache & 32-64px silhouette rim contrast', () => {
  it('1. caches all live CONTENT_PACK.species (miss -> hit) with 0px clipping at 32px & 64px across discovered, undiscovered, boss, left-facing, and affixes', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);

    const verifyMissAndHit = (spec: CreatureRenderSpec, size: number, label: string): void => {
      const dest = createMockCanvas2D({ initialGlobalAlpha: 0.65 });
      const canvasesBefore = activeOffscreenStub!.canvases.length;
      const statsBefore = getCreatureCacheStats();

      // 1st call -> cache miss: allocates 1 OffscreenCanvas and blits via 9-arg drawImage
      drawCreature(dest.ctx, spec, 100, 120, size, 0);

      expect(activeOffscreenStub!.canvases.length, `${label}: 1 offscreen canvas allocated`).toBe(
        canvasesBefore + 1,
      );
      const offCanvas = activeOffscreenStub!.canvases[canvasesBefore]!;
      expect(offCanvas.width, `${label}: positive width`).toBeGreaterThan(0);
      expect(offCanvas.height, `${label}: square canvas`).toBe(offCanvas.width);
      expect(offCanvas.ctxRecord.getSaveDepth(), `${label}: balanced offscreen saveDepth`).toBe(0);
      expect(
        offCanvas.ctxRecord.getInitialGlobalAlphaAtFirstPaint(),
        `${label}: rendered at globalAlpha=1`,
      ).toBe(1);
      expect(offCanvas.ctxRecord.paintOps.length, `${label}: painted onto offscreen`).toBeGreaterThan(
        0,
      );

      // Zero clipping across X & Y within [0, offCanvas.width] x [0, offCanvas.height]
      expect(offCanvas.ctxRecord.getMinPaintedX(), `${label}: left edge >= 0`).toBeGreaterThanOrEqual(
        0,
      );
      expect(
        offCanvas.ctxRecord.getMaxPaintedX(),
        `${label}: right edge <= width`,
      ).toBeLessThanOrEqual(offCanvas.width);
      expect(offCanvas.ctxRecord.getMinPaintedY(), `${label}: top edge >= 0`).toBeGreaterThanOrEqual(
        0,
      );
      expect(
        offCanvas.ctxRecord.getMaxPaintedY(),
        `${label}: bottom edge <= height`,
      ).toBeLessThanOrEqual(offCanvas.height);

      // Destination ctx receives 0 path/paint ops and 1 centered 9-arg drawImage blit
      expect(dest.pathOps.length, `${label}: 0 dest pathOps on miss`).toBe(0);
      expect(dest.paintOps.length, `${label}: 0 dest paintOps on miss`).toBe(0);
      expect(dest.drawImages.length, `${label}: 1 drawImage on miss`).toBe(1);
      expect(dest.getSaveDepth(), `${label}: balanced dest saveDepth`).toBe(0);
      const blit1 = dest.drawImages[0]!;
      expect(blit1.argCount, `${label}: 9-arg drawImage`).toBe(9);
      expect(blit1.image).toBe(offCanvas);
      expect(blit1.sx).toBe(0);
      expect(blit1.sy).toBe(0);
      expect(blit1.sw).toBe(offCanvas.width);
      expect(blit1.sh).toBe(offCanvas.height);
      expect(blit1.dx + blit1.dw * 0.5).toBeCloseTo(100, 6);
      expect(blit1.dy + blit1.dh * 0.5).toBeCloseTo(120, 6);

      const statsAfterMiss = getCreatureCacheStats();
      expect(statsAfterMiss.misses).toBe(statsBefore.misses + 1);
      expect(statsAfterMiss.hits).toBe(statsBefore.hits);

      // 2nd call -> cache hit: 0 new canvases, 0 dest path/paint ops, same cached image centered at new coords
      dest.reset();
      drawCreature(dest.ctx, spec, 210, 180, size, 0);

      expect(activeOffscreenStub!.canvases.length, `${label}: 0 new canvas on hit`).toBe(
        canvasesBefore + 1,
      );
      expect(dest.pathOps.length, `${label}: 0 dest pathOps on hit`).toBe(0);
      expect(dest.paintOps.length, `${label}: 0 dest paintOps on hit`).toBe(0);
      expect(dest.drawImages.length, `${label}: 1 drawImage on hit`).toBe(1);
      expect(dest.getSaveDepth()).toBe(0);
      const blit2 = dest.drawImages[0]!;
      expect(blit2.image).toBe(offCanvas);
      expect(blit2.dx + blit2.dw * 0.5).toBeCloseTo(210, 6);
      expect(blit2.dy + blit2.dh * 0.5).toBeCloseTo(180, 6);
      expect(getCreatureCacheStats().hits).toBe(statsAfterMiss.hits + 1);
    };

    // Sweep all 84 species at size = 32 and size = 64 (mixing discovered, undiscovered, boss, facing, affixes)
    for (const size of [32, 64] as const) {
      disposeCreatureCaches();
      for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
        const sp = CONTENT_PACK.species[i]!;
        const spec: CreatureRenderSpec = {
          speciesId: sp.id,
          clan: sp.clan,
          element: sp.element,
          isBoss: i % 7 === 0,
          undiscovered: i % 11 === 1,
          facing: i % 2 === 0 ? 'right' : 'left',
          affixes: i % 3 === 0 ? ['affix_alpha', 'affix_beta'] : undefined,
        };
        verifyMissAndHit(spec, size, `${sp.id}@${size}`);
      }
      const stats = getCreatureCacheStats();
      expect(stats.size).toBe(CONTENT_PACK.species.length);
      expect(stats.bytes).toBeLessThanOrEqual(MAX_CREATURE_CACHE_BYTES);
    }

    // Also verify ALL 84 species under worst-case boss + affixes + left-facing at 32px, 42px (animated), 64px, and 84px have 0px clipping
    for (const [size, t] of [
      [32, 0.75],
      [42, 0.75],
      [64, 0],
      [84, 0],
    ] as const) {
      disposeCreatureCaches();
      const dest = createMockCanvas2D();
      for (const sp of CONTENT_PACK.species) {
        const before = activeOffscreenStub.canvases.length;
        drawCreature(
          dest.ctx,
          {
            speciesId: sp.id,
            clan: sp.clan,
            element: sp.element,
            isBoss: true,
            facing: 'left',
            affixes: ['affix_alpha', 'affix_beta'],
          },
          100,
          100,
          size,
          t,
        );
        expect(activeOffscreenStub.canvases.length).toBe(before + 1);
        const off = activeOffscreenStub.canvases[before]!;
        expect(off.ctxRecord.getSaveDepth(), `${sp.id}@${size} boss saveDepth`).toBe(0);
        expect(off.ctxRecord.getMinPaintedX(), `${sp.id}@${size} boss left >= 0`).toBeGreaterThanOrEqual(0);
        expect(off.ctxRecord.getMaxPaintedX(), `${sp.id}@${size} boss right <= w`).toBeLessThanOrEqual(off.width);
        expect(off.ctxRecord.getMinPaintedY(), `${sp.id}@${size} boss top >= 0`).toBeGreaterThanOrEqual(0);
        expect(off.ctxRecord.getMaxPaintedY(), `${sp.id}@${size} boss bottom <= h`).toBeLessThanOrEqual(off.height);
      }
    }
  });

  it('2. isolates all 11 cache key dimensions (delimiter safety, order-sensitive affixes at 64px vs shared at 32px, LOD cutoffs, 7-frame ping-pong wrap, DPR scaleFactor)', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const dest = createMockCanvas2D();

    const base: CreatureRenderSpec = {
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'metal',
      isBoss: false,
      facing: 'right',
      undiscovered: false,
    };

    const drawAndGetImage = (
      spec: CreatureRenderSpec,
      size: number,
      timeSec = 0,
      rec = dest,
    ): MockOffscreenCanvasSurface => {
      const before = rec.drawImages.length;
      drawCreature(rec.ctx, spec, 64, 64, size, timeSec);
      expect(rec.drawImages.length).toBe(before + 1);
      return rec.drawImages[before]!.image;
    };

    // 1) speciesId, clan, element, isBoss, facing, undiscovered isolation
    const imgBase = drawAndGetImage(base, 64);
    const imgSpecies = drawAndGetImage({ ...base, speciesId: 'echo_knell' }, 64);
    const imgClan = drawAndGetImage({ ...base, clan: 'corrode' }, 64);
    const imgElement = drawAndGetImage({ ...base, element: 'fire' }, 64);
    const imgBoss = drawAndGetImage({ ...base, isBoss: true }, 64);
    const imgLeft = drawAndGetImage({ ...base, facing: 'left' }, 64);
    const imgUndisc = drawAndGetImage({ ...base, undiscovered: true }, 64);

    const distinctCore = new Set([
      imgBase,
      imgSpecies,
      imgClan,
      imgElement,
      imgBoss,
      imgLeft,
      imgUndisc,
    ]);
    expect(distinctCore.size).toBe(7);

    // 2) True delimiter collision safety: pairs that WOULD produce identical keys without length-prefixing
    const suffixPayload = 'y|corrode|metal|0|0|0|128|2|0|1|0';
    const speciesSpecA: CreatureRenderSpec = {
      speciesId: 'a',
      clan: 'corrode',
      element: 'metal',
      affixes: ['x', suffixPayload],
    };
    const speciesSpecB: CreatureRenderSpec = {
      speciesId: `a|corrode|metal|0|0|0|128|2|0|1|2:1:x|${suffixPayload.length}:y`,
      clan: 'corrode',
      element: 'metal',
    };
    // Prove the unprefixed serialization (without safeSpeciesId.length:) is strictly identical
    const unprefixedA = `${speciesSpecA.speciesId}|corrode|metal|0|0|0|128|2|0|1|2:1:x|${suffixPayload.length}:${suffixPayload}`;
    const unprefixedB = `${speciesSpecB.speciesId}|corrode|metal|0|0|0|128|2|0|1|0`;
    expect(unprefixedA).toBe(unprefixedB);
    const imgDelimA = drawAndGetImage(speciesSpecA, 64);
    const imgDelimB = drawAndGetImage(speciesSpecB, 64);
    expect(imgDelimA).not.toBe(imgDelimB);

    // Affix delimiter collision pairs: ['a|b', 'c'] vs ['a', 'b|c'] (identical naive join 'a|b|c')
    // and ['x|5:y', 'z'] vs ['x', 'y|1:z'] (identical even if only the 2nd affix were length-prefixed)
    expect(['a|b', 'c'].join('|')).toBe(['a', 'b|c'].join('|'));
    const imgAffixPipe1 = drawAndGetImage({ ...base, affixes: ['a|b', 'c'] }, 64);
    const imgAffixPipe2 = drawAndGetImage({ ...base, affixes: ['a', 'b|c'] }, 64);
    expect(imgAffixPipe1).not.toBe(imgAffixPipe2);

    const imgAffixDelim1 = drawAndGetImage({ ...base, affixes: ['x|5:y', 'z'] }, 64);
    const imgAffixDelim2 = drawAndGetImage({ ...base, affixes: ['x', 'y|1:z'] }, 64);
    expect(imgAffixDelim1).not.toBe(imgAffixDelim2);

    // 3) Order-sensitive affixes at 64px vs shared at 32px (and ignored when undiscovered)
    const imgAffixAB = drawAndGetImage({ ...base, affixes: ['affix_a', 'affix_b'] }, 64);
    const imgAffixBA = drawAndGetImage({ ...base, affixes: ['affix_b', 'affix_a'] }, 64);
    const imgAffixA = drawAndGetImage({ ...base, affixes: ['affix_a'] }, 64);
    const imgAffixABExtra = drawAndGetImage(
      { ...base, affixes: ['affix_a', 'affix_b', 'affix_c'] },
      64,
    );
    const imgAffixFiltered = drawAndGetImage(
      {
        ...base,
        affixes: [null, 'affix_a', 42, 'affix_b'] as unknown as readonly string[],
      },
      64,
    );
    expect(imgAffixAB).not.toBe(imgBase);
    expect(imgAffixAB).not.toBe(imgAffixBA);
    expect(imgAffixAB).not.toBe(imgAffixA);
    // Only first 2 string affixes affect rendering -> 3rd affix & skipped non-strings share the same key
    expect(imgAffixABExtra).toBe(imgAffixAB);
    expect(imgAffixFiltered).toBe(imgAffixAB);

    // At 32px (< 64px), affixes are not drawn so all affix variants hit the SAME cached bitmap
    const img32None = drawAndGetImage(base, 32);
    const img32AB = drawAndGetImage({ ...base, affixes: ['affix_a', 'affix_b'] }, 32);
    const img32BA = drawAndGetImage({ ...base, affixes: ['affix_b', 'affix_a'] }, 32);
    expect(img32AB).toBe(img32None);
    expect(img32BA).toBe(img32None);

    // Undiscovered at 64px also ignores affixes -> shares undiscovered entry
    const imgUndiscAB = drawAndGetImage(
      { ...base, undiscovered: true, affixes: ['affix_a', 'affix_b'] },
      64,
    );
    expect(imgUndiscAB).toBe(imgUndisc);

    // 4) LOD cutoffs: 40.0 vs 40.2 (both sizeBucket=80, different lodTier 0 vs 1)
    //    and 63.8 vs 64.0 (both sizeBucket=128, different lodTier 1 vs 2)
    const img40_0 = drawAndGetImage(base, 40.0);
    const img40_2 = drawAndGetImage(base, 40.2);
    expect(img40_0).not.toBe(img40_2);

    const img63_8 = drawAndGetImage({ ...base, affixes: ['affix_a'] }, 63.8);
    const img64_0 = drawAndGetImage({ ...base, affixes: ['affix_a'] }, 64.0);
    expect(img63_8).not.toBe(img64_0);

    // 5) 7-frame ping-pong animation buckets at size=42 (<= 48px)
    //    t = 0.00, 0.25, 0.50, 0.75, 1.00, 1.25, 1.50 -> 7 distinct frames (buckets 0..6)
    const animFrames: MockOffscreenCanvasSurface[] = [];
    for (let step = 0; step <= 6; step += 1) {
      const t = (step / 6) * 1.5;
      animFrames.push(drawAndGetImage(base, 42, t));
    }
    expect(new Set(animFrames).size).toBe(7);

    // Ping-pong symmetry & wrap: t=2.75 === t=0.25 (bucket 1), t=3.0 === t=0 (bucket 0), t=1.75 === t=1.25 (bucket 5)
    expect(drawAndGetImage(base, 42, 2.75)).toBe(animFrames[1]);
    expect(drawAndGetImage(base, 42, 3.0)).toBe(animFrames[0]);
    expect(drawAndGetImage(base, 42, 1.75)).toBe(animFrames[5]);
    expect(drawAndGetImage(base, 42, -0.25)).toBe(animFrames[1]);
    // Non-finite timeSec & non-positive/NaN hitFlash normalize cleanly to t=0 & flash=0 cache hits
    expect(drawAndGetImage(base, 42, Number.NaN)).toBe(animFrames[0]);
    expect(drawAndGetImage(base, 42, Number.POSITIVE_INFINITY)).toBe(animFrames[0]);
    expect(drawAndGetImage({ ...base, hitFlash: Number.NaN }, 42, 0)).toBe(animFrames[0]);
    expect(drawAndGetImage({ ...base, hitFlash: -0.5 }, 42, 0)).toBe(animFrames[0]);

    // 6) DPR scaleFactor 1 / 2 / 4 isolation & HiDPI pixel dimensions (logical box unchanged)
    const dpr1 = createMockCanvas2D({
      initialTransform: { a: 1, b: 0, c: 0, d: 1, e: 10, f: 20 },
    });
    const dpr15 = createMockCanvas2D({
      initialTransform: { a: 1.5, b: 0, c: 0, d: 1.5, e: 0, f: 0 },
    });
    const dpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 10, f: 20 },
    });
    const dpr4 = createMockCanvas2D({
      initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
    });
    const dpr6 = createMockCanvas2D({
      initialTransform: { a: 6, b: 0, c: 0, d: 6, e: 0, f: 0 },
    });
    const noTransform = createMockCanvas2D({ omitGetTransform: true });

    const imgDpr1 = drawAndGetImage(base, 42, 0, dpr1);
    const imgDpr2 = drawAndGetImage(base, 42, 0, dpr2);
    const imgDpr4 = drawAndGetImage(base, 42, 0, dpr4);
    const imgDpr15 = drawAndGetImage(base, 42, 0, dpr15);
    const imgDpr6 = drawAndGetImage(base, 42, 0, dpr6);
    const imgNoTransform = drawAndGetImage(base, 42, 0, noTransform);

    expect(new Set([imgDpr1, imgDpr2, imgDpr4]).size).toBe(3);
    expect(imgDpr2.width).toBe(imgDpr1.width * 2);
    expect(imgDpr4.width).toBe(imgDpr1.width * 4);
    // 1.5 ceils to 2; 6 clamps to 4; omitted getTransform defaults to 1
    expect(imgDpr15).toBe(imgDpr2);
    expect(imgDpr6).toBe(imgDpr4);
    expect(imgNoTransform).toBe(imgDpr1);

    // Logical destination box stays identical across DPR 1 / 2 / 4
    expect(dpr2.drawImages[0]!.dw).toBe(dpr1.drawImages[0]!.dw);
    expect(dpr4.drawImages[0]!.dw).toBe(dpr1.drawImages[0]!.dw);
    expect(dpr2.drawImages[0]!.dx).toBe(dpr1.drawImages[0]!.dx);
    expect(dpr4.drawImages[0]!.dx).toBe(dpr1.drawImages[0]!.dx);
  });

  it('3. cleanly bypasses cache on ineligible sizes/hitFlash/animated/transforms/errors, keeps prewarmCreatureRenderer OffscreenCanvas-free, and never calls document.createElement', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const createElementSpy = vi.fn(() => {
      throw new Error('document.createElement must never be called by creature sprite cache');
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: { createElement: createElementSpy },
    });

    const spec: CreatureRenderSpec = {
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
    };

    try {
      expect(MAX_CREATURE_CACHE_SIZE).toBe(84);
      expect(MAX_CREATURE_ANIM_CACHE_SIZE).toBe(48);

      // 1) Ineligible sizes (96, 128) bypass creature sprite cache directly (emblem cache may still blit 5-arg mineral mark at >= 96px)
      for (const largeSize of [96, 128]) {
        const rec = createMockCanvas2D();
        drawCreature(rec.ctx, spec, 80, 80, largeSize, 0);
        expect(rec.paintOps.length).toBeGreaterThan(0);
        expect(rec.drawImages.filter((d) => d.argCount === 9).length).toBe(0);
        expect(rec.getSaveDepth()).toBe(0);
      }
      expect(getCreatureCacheStats().size).toBe(0);
      expect(getCreatureCacheStats().misses).toBe(0);

      // 2) Animated sizes > 48px (64px, 84px with timeSec !== 0) bypass directly
      for (const animLargeSize of [64, 84]) {
        const rec = createMockCanvas2D();
        drawCreature(rec.ctx, spec, 80, 80, animLargeSize, 0.5);
        expect(rec.paintOps.length).toBeGreaterThan(0);
        expect(rec.drawImages.length).toBe(0);
        expect(rec.getSaveDepth()).toBe(0);
      }

      // 3) Pixel box > 384 (size=84, scaleFactor=4 -> logicalBox=100, pixelBox=400 > 384) bypasses directly
      const oversizedPxRec = createMockCanvas2D({
        initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
      });
      drawCreature(oversizedPxRec.ctx, spec, 80, 80, 84, 0);
      expect(oversizedPxRec.paintOps.length).toBeGreaterThan(0);
      expect(oversizedPxRec.drawImages.length).toBe(0);
      expect(oversizedPxRec.getSaveDepth()).toBe(0);

      // 4) Rotated, skewed, non-uniform, negative, zero, non-finite transforms bypass directly
      const badMatrices: ReadonlyArray<{ label: string; m: Matrix2D }> = [
        {
          label: 'rotation 45deg',
          m: { a: Math.SQRT1_2, b: Math.SQRT1_2, c: -Math.SQRT1_2, d: Math.SQRT1_2, e: 0, f: 0 },
        },
        { label: 'skew', m: { a: 1, b: 0.15, c: 0, d: 1, e: 0, f: 0 } },
        { label: 'non-uniform scale', m: { a: 1.5, b: 0, c: 0, d: 1.0, e: 0, f: 0 } },
        { label: 'negative X flip', m: { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 } },
        { label: 'negative Y flip', m: { a: 1, b: 0, c: 0, d: -1, e: 0, f: 0 } },
        { label: 'zero scale', m: { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 } },
        { label: 'NaN matrix', m: { a: Number.NaN, b: 0, c: 0, d: 1, e: 0, f: 0 } },
      ];
      for (const { label, m } of badMatrices) {
        const rec = createMockCanvas2D({ initialTransform: m });
        drawCreature(rec.ctx, spec, 64, 64, 42, 0);
        expect(rec.paintOps.length, `${label}: direct vector`).toBeGreaterThan(0);
        expect(rec.drawImages.length, `${label}: 0 drawImage`).toBe(0);
        expect(rec.getSaveDepth(), `${label}: saveDepth 0`).toBe(0);
      }

      // 5) Missing drawImage & throwing getTransform bypass directly
      const noDrawImage = createMockCanvas2D({ omitDrawImage: true });
      drawCreature(noDrawImage.ctx, spec, 64, 64, 42, 0);
      expect(noDrawImage.paintOps.length).toBeGreaterThan(0);
      expect(noDrawImage.getSaveDepth()).toBe(0);

      const throwingTransform = createMockCanvas2D({ throwOnGetTransform: true });
      drawCreature(throwingTransform.ctx, spec, 64, 64, 42, 0);
      expect(throwingTransform.paintOps.length).toBeGreaterThan(0);
      expect(throwingTransform.drawImages.length).toBe(0);
      expect(throwingTransform.getSaveDepth()).toBe(0);

      // 6) prewarmCreatureRenderer with targetCtx allocates 0 OffscreenCanvases & leaves creature cache empty
      const canvasesBeforePrewarm = activeOffscreenStub.canvases.length;
      const prewarmTarget = createMockCanvas2D();
      const warmed = prewarmCreatureRenderer(
        [
          spec,
          { speciesId: 'seal_stele', clan: 'seal', element: 'earth', isBoss: true },
          { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
        ],
        [32, 42, 64, 84, 128],
        prewarmTarget.ctx,
      );
      expect(warmed).toBe(15);
      expect(prewarmTarget.getSaveDepth()).toBe(0);
      expect(prewarmTarget.getGradientCount()).toBeGreaterThan(0);

      expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforePrewarm);
      expect(getCreatureCacheStats()).toEqual({
        size: 0,
        maxEntries: MAX_CREATURE_CACHE_ENTRIES,
        bytes: 0,
        maxBytes: MAX_CREATURE_CACHE_BYTES,
        hits: 0,
        misses: 0,
      });
      expect(createElementSpy).toHaveBeenCalledTimes(0);

      // 7) hitFlash > 0 bypasses creature bitmap cache completely (tested without document so source-atop falls back to vector flash)
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      const canvasesBeforeFlash = activeOffscreenStub.canvases.length;
      const flashRec = createMockCanvas2D();
      drawCreature(flashRec.ctx, { ...spec, hitFlash: 0.5 }, 64, 64, 42, 0);
      expect(flashRec.paintOps.length).toBeGreaterThan(0);
      expect(flashRec.drawImages.length).toBe(0);
      expect(flashRec.getSaveDepth()).toBe(0);
      expect(activeOffscreenStub.canvases.length).toBe(canvasesBeforeFlash);
      expect(getCreatureCacheStats().size).toBe(0);

      // Restore createElement spy for OffscreenCanvas error & normal cached tests
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: { createElement: createElementSpy },
      });

      // 8) Throwing OffscreenCanvas ctor -> direct vector fallback
      activeOffscreenStub.setThrowOnConstruct(true);
      const ctorThrowRec = createMockCanvas2D();
      expect(() => drawCreature(ctorThrowRec.ctx, spec, 64, 64, 42, 0)).not.toThrow();
      expect(ctorThrowRec.paintOps.length).toBeGreaterThan(0);
      expect(ctorThrowRec.drawImages.length).toBe(0);
      expect(ctorThrowRec.getSaveDepth()).toBe(0);
      activeOffscreenStub.setThrowOnConstruct(false);

      // 9) Throwing getContext / null getContext / partial offCtx / throwing offscreen stroke -> zeroes offCanvas & falls back
      const idxThrowGetCtx = activeOffscreenStub.canvases.length;
      activeOffscreenStub.setThrowOnGetContext(true);
      const getCtxThrowRec = createMockCanvas2D();
      expect(() => drawCreature(getCtxThrowRec.ctx, spec, 64, 64, 42, 0)).not.toThrow();
      expect(getCtxThrowRec.paintOps.length).toBeGreaterThan(0);
      expect(getCtxThrowRec.drawImages.length).toBe(0);
      expect(activeOffscreenStub.canvases[idxThrowGetCtx]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[idxThrowGetCtx]!.height).toBe(0);
      activeOffscreenStub.setThrowOnGetContext(false);

      const idxNullCtx = activeOffscreenStub.canvases.length;
      activeOffscreenStub.setReturnNullContext(true);
      const nullCtxRec = createMockCanvas2D();
      expect(() => drawCreature(nullCtxRec.ctx, spec, 64, 64, 42, 0)).not.toThrow();
      expect(nullCtxRec.paintOps.length).toBeGreaterThan(0);
      expect(activeOffscreenStub.canvases[idxNullCtx]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[idxNullCtx]!.height).toBe(0);
      activeOffscreenStub.setReturnNullContext(false);

      const idxPartialOff = activeOffscreenStub.canvases.length;
      activeOffscreenStub.setOffscreenCtxOptions({ omitBeginPath: true });
      const partialOffRec = createMockCanvas2D();
      expect(() => drawCreature(partialOffRec.ctx, spec, 64, 64, 42, 0)).not.toThrow();
      expect(partialOffRec.paintOps.length).toBeGreaterThan(0);
      expect(activeOffscreenStub.canvases[idxPartialOff]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[idxPartialOff]!.height).toBe(0);

      const idxThrowRender = activeOffscreenStub.canvases.length;
      activeOffscreenStub.setOffscreenCtxOptions({ throwOnStrokeAfter: 1 });
      const throwRenderRec = createMockCanvas2D();
      expect(() => drawCreature(throwRenderRec.ctx, spec, 64, 64, 42, 0)).not.toThrow();
      expect(throwRenderRec.paintOps.length).toBeGreaterThan(0);
      expect(activeOffscreenStub.canvases[idxThrowRender]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[idxThrowRender]!.height).toBe(0);
      expect(activeOffscreenStub.canvases[idxThrowRender]!.ctxRecord.getSaveDepth()).toBe(0);
      activeOffscreenStub.setOffscreenCtxOptions(undefined);

      // 9b) [P1 regression] OffscreenCanvas instance omitting getContext + throwing destination ctx:
      //     must execute single fallback drawCreatureDirect (outside try/catch), throw once, attempt stroke once, and zero offCanvas once!
      const savedOffscreenCtor = globalThis.OffscreenCanvas;
      let zeroWidthCalls = 0;
      let zeroHeightCalls = 0;
      let lastNoGetCtxWidth = -1;
      let lastNoGetCtxHeight = -1;
      class NoGetContextOffscreenCanvas {
        private _w: number;
        private _h: number;
        constructor(w: number, h: number) {
          this._w = w;
          this._h = h;
          lastNoGetCtxWidth = w;
          lastNoGetCtxHeight = h;
        }
        get width(): number {
          return this._w;
        }
        set width(v: number) {
          this._w = v;
          lastNoGetCtxWidth = v;
          if (v === 0) zeroWidthCalls += 1;
        }
        get height(): number {
          return this._h;
        }
        set height(v: number) {
          this._h = v;
          lastNoGetCtxHeight = v;
          if (v === 0) zeroHeightCalls += 1;
        }
      }
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        writable: true,
        value: NoGetContextOffscreenCanvas,
      });
      try {
        const throwingDest = createMockCanvas2D({ throwOnStrokeAfter: 1 });
        expect(() => drawCreature(throwingDest.ctx, spec, 64, 64, 42, 0)).toThrow(
          'injected stroke failure',
        );
        expect(throwingDest.getStrokeAttemptCount()).toBe(1);
        expect(throwingDest.getSaveDepth()).toBe(0);
        expect(lastNoGetCtxWidth).toBe(0);
        expect(lastNoGetCtxHeight).toBe(0);
        expect(zeroWidthCalls).toBe(1);
        expect(zeroHeightCalls).toBe(1);
      } finally {
        Object.defineProperty(globalThis, 'OffscreenCanvas', {
          configurable: true,
          writable: true,
          value: savedOffscreenCtor,
        });
      }

      expect(getCreatureCacheStats().size).toBe(0);

      // 10) Throwing ctx.drawImage on miss & hit -> direct fallback without corrupting cache stats or LRU order
      // Reset after sections 8-9's 5 consecutive offscreen failures (ctor/getContext/null/partial/throwOnStroke)
      // so section 10 probes ctx.drawImage error handling on an unlatched constructor.
      disposeCreatureCaches();
      const healthyDpr4 = createMockCanvas2D({
        initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
      });
      // Populate 10 entries at 64px dpr=4 (304x304x4 = 369,664 B each -> 10 entries = 3,696,640 B <= 3.8 MB)
      const startIdx = activeOffscreenStub.canvases.length;
      for (let i = 0; i < 10; i += 1) {
        drawCreature(
          healthyDpr4.ctx,
          { speciesId: `drawimg_seed_${i}`, clan: 'corrode', element: 'wood' },
          64,
          64,
          64,
          0,
        );
      }
      const oldestCanvas = activeOffscreenStub.canvases[startIdx]!;
      const statsBeforeThrow = getCreatureCacheStats();
      expect(statsBeforeThrow.size).toBe(10);

      // Miss with throwing drawImage must NOT evict oldestCanvas or mutate stats
      const throwingMissDpr4 = createMockCanvas2D({
        initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
        throwOnDrawImage: true,
      });
      const failedMissCanvasIdx = activeOffscreenStub.canvases.length;
      drawCreature(
        throwingMissDpr4.ctx,
        { speciesId: 'drawimg_failed_miss', clan: 'seal', element: 'earth' },
        64,
        64,
        64,
        0,
      );
      expect(throwingMissDpr4.paintOps.length).toBeGreaterThan(0);
      expect(activeOffscreenStub.canvases[failedMissCanvasIdx]!.width).toBe(0);
      expect(oldestCanvas.width).toBeGreaterThan(0);
      expect(getCreatureCacheStats()).toEqual(statsBeforeThrow);

      // Hit on oldest entry with throwing drawImage must NOT bump its LRU order or increment hits
      const throwingHitDpr4 = createMockCanvas2D({
        initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
        throwOnDrawImage: true,
      });
      drawCreature(
        throwingHitDpr4.ctx,
        { speciesId: 'drawimg_seed_0', clan: 'corrode', element: 'wood' },
        64,
        64,
        64,
        0,
      );
      expect(throwingHitDpr4.paintOps.length).toBeGreaterThan(0);
      expect(getCreatureCacheStats()).toEqual(statsBeforeThrow);

      // Next healthy insert evicts oldestCanvas (proving failed hit did not refresh LRU!)
      drawCreature(
        healthyDpr4.ctx,
        { speciesId: 'drawimg_seed_10', clan: 'corrode', element: 'wood' },
        64,
        64,
        64,
        0,
      );
      expect(oldestCanvas.width).toBe(0);
      expect(oldestCanvas.height).toBe(0);

      // Zero document.createElement calls across all cache misses, hits, evictions, and prewarm!
      expect(createElementSpy).toHaveBeenCalledTimes(0);

      // 11) OffscreenCanvas = undefined falls back cleanly to direct vector
      disposeCreatureCaches();
      activeOffscreenStub.restore();
      activeOffscreenStub = null;
      expect(typeof OffscreenCanvas).toBe('undefined');

      const noOffscreenRec = createMockCanvas2D();
      drawCreature(noOffscreenRec.ctx, spec, 64, 64, 42, 0);
      expect(noOffscreenRec.paintOps.length).toBeGreaterThan(0);
      expect(noOffscreenRec.drawImages.length).toBe(0);
      expect(noOffscreenRec.getSaveDepth()).toBe(0);
      expect(getCreatureCacheStats().size).toBe(0);
    } finally {
      if (prevDocDesc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    }
  });

  it('4. enforces hard 192-entry cap & < 4 MB HiDPI RGBA byte budget via true LRU with ZERO Map.prototype.set/delete churn on steady-state hits', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    expect(MAX_CREATURE_CACHE_ENTRIES).toBe(192);
    expect(MAX_CREATURE_CACHE_BYTES).toBe(Math.floor(3.8 * 1024 * 1024));
    expect(MAX_CREATURE_CACHE_BYTES).toBeLessThan(4 * 1024 * 1024);

    const sumLiveBytes = (): number => {
      let total = 0;
      for (const c of activeOffscreenStub!.canvases) {
        total += c.width * c.height * 4;
      }
      return total;
    };

    // Part A: 192-entry cap at size=22 (32x32x4 = 4,096 B each -> 192 entries = 768 KB << 3.8 MB)
    const dpr1 = createMockCanvas2D();
    const inserted22: MockOffscreenCanvasSurface[] = [];
    for (let i = 0; i < MAX_CREATURE_CACHE_ENTRIES; i += 1) {
      const before = activeOffscreenStub.canvases.length;
      drawCreature(
        dpr1.ctx,
        { speciesId: `lru_entry_${i}`, clan: 'corrode', element: 'wood' },
        32,
        32,
        22,
        0,
      );
      inserted22.push(activeOffscreenStub.canvases[before]!);
    }
    expect(getCreatureCacheStats().size).toBe(MAX_CREATURE_CACHE_ENTRIES);
    expect(getCreatureCacheStats().bytes).toBe(sumLiveBytes());

    // Steady-state hits on oldest entry #0 MUST perform ZERO Map.prototype.set / Map.prototype.delete calls!
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      dpr1.reset();
      mapSetSpy.mockClear();
      mapDeleteSpy.mockClear();

      for (let rep = 0; rep < 25; rep += 1) {
        drawCreature(
          dpr1.ctx,
          { speciesId: 'lru_entry_0', clan: 'corrode', element: 'wood' },
          32 + rep,
          32,
          22,
          0,
        );
      }

      expect(mapSetSpy).toHaveBeenCalledTimes(0);
      expect(mapDeleteSpy).toHaveBeenCalledTimes(0);
      expect(getCreatureCacheStats().hits).toBe(25);
      expect(dpr1.drawImages.length).toBe(25);
      expect(dpr1.pathOps.length).toBe(0);
      expect(dpr1.paintOps.length).toBe(0);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
    }

    // Insert 15 more distinct entries -> #0 survives (recently touched), #1..#15 evicted & zeroed!
    for (let j = 0; j < 15; j += 1) {
      drawCreature(
        dpr1.ctx,
        { speciesId: `lru_extra_${j}`, clan: 'seal', element: 'earth' },
        32,
        32,
        22,
        0,
      );
      expect(getCreatureCacheStats().size).toBeLessThanOrEqual(MAX_CREATURE_CACHE_ENTRIES);
      expect(getCreatureCacheStats().bytes).toBe(sumLiveBytes());
    }

    expect(getCreatureCacheStats().size).toBe(MAX_CREATURE_CACHE_ENTRIES);
    expect(inserted22[0]!.width).toBeGreaterThan(0);
    expect(inserted22[0]!.height).toBeGreaterThan(0);
    for (let evictedIdx = 1; evictedIdx <= 15; evictedIdx += 1) {
      expect(inserted22[evictedIdx]!.width).toBe(0);
      expect(inserted22[evictedIdx]!.height).toBe(0);
    }
    for (let liveIdx = 16; liveIdx < MAX_CREATURE_CACHE_ENTRIES; liveIdx += 1) {
      expect(inserted22[liveIdx]!.width).toBeGreaterThan(0);
    }

    // Part B: HiDPI byte budget (< 4 MB) triggers well before 192 entries at dpr=2, size=84 (200x200x4 = 160 KB -> max 24 entries = 3.66 MB)
    disposeCreatureCaches();
    const dpr2 = createMockCanvas2D({
      initialTransform: { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 },
    });
    const created84: MockOffscreenCanvasSurface[] = [];
    for (let i = 0; i < 40; i += 1) {
      const before = activeOffscreenStub.canvases.length;
      drawCreature(
        dpr2.ctx,
        { speciesId: `hidpi_84_${i}`, clan: 'ember', element: 'fire' },
        80,
        80,
        84,
        0,
      );
      created84.push(activeOffscreenStub.canvases[before]!);

      const stats = getCreatureCacheStats();
      expect(stats.bytes).toBeLessThanOrEqual(MAX_CREATURE_CACHE_BYTES);
      expect(stats.bytes).toBeLessThan(4 * 1024 * 1024);
      expect(stats.size).toBeLessThanOrEqual(MAX_CREATURE_CACHE_ENTRIES);
      expect(stats.bytes).toBe(sumLiveBytes());
    }

    const stats84 = getCreatureCacheStats();
    expect(stats84.size).toBe(24);
    const evictedCount = 40 - stats84.size;
    for (let i = 0; i < evictedCount; i += 1) {
      expect(created84[i]!.width).toBe(0);
      expect(created84[i]!.height).toBe(0);
    }
    for (let i = evictedCount; i < 40; i += 1) {
      expect(created84[i]!.width).toBeGreaterThan(0);
      expect(created84[i]!.height).toBeGreaterThan(0);
    }

    // Touch oldest surviving entry with zero Map churn, then insert 1 new entry -> touched survives while next-oldest is evicted
    const touchedIdx = evictedCount;
    const nextOldestIdx = evictedCount + 1;
    const setSpy2 = vi.spyOn(Map.prototype, 'set');
    const delSpy2 = vi.spyOn(Map.prototype, 'delete');
    try {
      drawCreature(
        dpr2.ctx,
        { speciesId: `hidpi_84_${touchedIdx}`, clan: 'ember', element: 'fire' },
        80,
        80,
        84,
        0,
      );
      expect(setSpy2).toHaveBeenCalledTimes(0);
      expect(delSpy2).toHaveBeenCalledTimes(0);
    } finally {
      setSpy2.mockRestore();
      delSpy2.mockRestore();
    }

    drawCreature(
      dpr2.ctx,
      { speciesId: 'hidpi_84_evictor', clan: 'ember', element: 'fire' },
      80,
      80,
      84,
      0,
    );
    expect(created84[touchedIdx]!.width).toBeGreaterThan(0);
    expect(created84[nextOldestIdx]!.width).toBe(0);
    expect(created84[nextOldestIdx]!.height).toBe(0);
    expect(getCreatureCacheStats().bytes).toBe(sumLiveBytes());
    expect(getCreatureCacheStats().bytes).toBeLessThanOrEqual(MAX_CREATURE_CACHE_BYTES);

    // disposeCreatureCaches() zeroes all remaining canvases and resets telemetry
    disposeCreatureCaches();
    expect(getCreatureCacheStats()).toEqual({
      size: 0,
      maxEntries: MAX_CREATURE_CACHE_ENTRIES,
      bytes: 0,
      maxBytes: MAX_CREATURE_CACHE_BYTES,
      hits: 0,
      misses: 0,
    });
    expect(sumLiveBytes()).toBe(0);
  });

  it('5. hardens hostile width/height setters, re-entrant same-key & cross-key misses, prototype-pollution keys, invalid ctx, and preserves caller ctx state', () => {
    activeOffscreenStub = installOffscreenCanvasStub();

    // A) Hostile width=0 / height=0 setters during !offCtx fallback, LRU eviction, and disposeCreatureCaches()
    activeOffscreenStub.setReturnNullContext(true);
    activeOffscreenStub.setThrowOnZeroDimensionsForNew({ width: true, height: false });
    const nullRec = createMockCanvas2D();
    expect(() =>
      drawCreature(
        nullRec.ctx,
        { speciesId: 'hostile_null', clan: 'corrode', element: 'wood' },
        64,
        64,
        42,
        0,
      ),
    ).not.toThrow();
    expect(nullRec.paintOps.length).toBeGreaterThan(0);
    expect(activeOffscreenStub.canvases[0]!.height).toBe(0);
    activeOffscreenStub.setReturnNullContext(false);
    activeOffscreenStub.setThrowOnZeroDimensionsForNew(undefined);

    // LRU eviction when evicted canvas throws on width=0 and height=0
    const dpr4 = createMockCanvas2D({
      initialTransform: { a: 4, b: 0, c: 0, d: 4, e: 0, f: 0 },
    });
    const evictStart = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 10; i += 1) {
      drawCreature(
        dpr4.ctx,
        { speciesId: `hostile_evict_${i}`, clan: 'seal', element: 'earth' },
        64,
        64,
        64,
        0,
      );
    }
    const c0 = activeOffscreenStub.canvases[evictStart]!;
    const c1 = activeOffscreenStub.canvases[evictStart + 1]!;
    c0.setThrowOnZeroDimensions({ width: true, height: true });
    c1.setThrowOnZeroDimensions({ width: true, height: false });

    expect(() =>
      drawCreature(
        dpr4.ctx,
        { speciesId: 'hostile_evict_10', clan: 'seal', element: 'earth' },
        64,
        64,
        64,
        0,
      ),
    ).not.toThrow();
    expect(() =>
      drawCreature(
        dpr4.ctx,
        { speciesId: 'hostile_evict_11', clan: 'seal', element: 'earth' },
        64,
        64,
        64,
        0,
      ),
    ).not.toThrow();
    // c1 threw only on width=0 -> height=0 still executed independently!
    expect(c1.height).toBe(0);
    expect(getCreatureCacheStats().size).toBe(10);
    expect(getCreatureCacheStats().bytes).toBeLessThanOrEqual(MAX_CREATURE_CACHE_BYTES);

    // disposeCreatureCaches() survives throwing entries & clears all remaining entries
    const lastLive = activeOffscreenStub.canvases[activeOffscreenStub.canvases.length - 1]!;
    activeOffscreenStub.canvases[evictStart + 2]!.setThrowOnZeroDimensions({
      width: true,
      height: true,
    });
    expect(() => disposeCreatureCaches()).not.toThrow();
    expect(lastLive.width).toBe(0);
    expect(lastLive.height).toBe(0);
    expect(getCreatureCacheStats().size).toBe(0);
    expect(getCreatureCacheStats().bytes).toBe(0);

    // B) Re-entrant SAME-KEY miss prevents double-counted bytes & releases superseded canvas
    const reentrantDest = createMockCanvas2D();
    const reSameStart = activeOffscreenStub.canvases.length;
    let firedSame = false;
    activeOffscreenStub.setOnGetContext(() => {
      if (!firedSame) {
        firedSame = true;
        drawCreature(
          reentrantDest.ctx,
          { speciesId: 'reentrant_same', clan: 'ember', element: 'fire' },
          64,
          64,
          42,
          0,
        );
      }
    });
    expect(() =>
      drawCreature(
        reentrantDest.ctx,
        { speciesId: 'reentrant_same', clan: 'ember', element: 'fire' },
        64,
        64,
        42,
        0,
      ),
    ).not.toThrow();
    activeOffscreenStub.setOnGetContext(undefined);

    expect(firedSame).toBe(true);
    const outerSameCanvas = activeOffscreenStub.canvases[reSameStart]!;
    const innerSameCanvas = activeOffscreenStub.canvases[reSameStart + 1]!;
    expect(innerSameCanvas.width).toBe(0);
    expect(innerSameCanvas.height).toBe(0);
    expect(outerSameCanvas.width).toBeGreaterThan(0);
    expect(getCreatureCacheStats().size).toBe(1);
    expect(getCreatureCacheStats().bytes).toBe(outerSameCanvas.width * outerSameCanvas.height * 4);

    // C) Re-entrant CROSS-KEY miss must NOT corrupt outer SCRATCH_METRICS (outer ember@64 vs inner corrode@32)
    disposeCreatureCaches();
    const crossDest = createMockCanvas2D();
    const crossStart = activeOffscreenStub.canvases.length;
    let firedCross = false;
    activeOffscreenStub.setOnGetContext(() => {
      if (!firedCross) {
        firedCross = true;
        drawCreature(
          crossDest.ctx,
          { speciesId: 'reentrant_inner_corrode', clan: 'corrode', element: 'wood', undiscovered: true },
          32,
          32,
          32,
          0,
        );
      }
    });
    drawCreature(
      crossDest.ctx,
      { speciesId: 'reentrant_outer_ember', clan: 'ember', element: 'fire', undiscovered: false },
      64,
      64,
      64,
      0,
    );
    activeOffscreenStub.setOnGetContext(undefined);

    expect(firedCross).toBe(true);
    const outerCrossCanvas = activeOffscreenStub.canvases[crossStart]!;
    const innerCrossCanvas = activeOffscreenStub.canvases[crossStart + 1]!;
    // Outer ember@64 MUST have rendered discovered ember colors (NOT inner's undiscovered/corrode SCRATCH_METRICS!)
    const outerStrokeStyles = outerCrossCanvas.ctxRecord.paintEvents
      .filter((e) => e.op === 'stroke')
      .map((e) => e.style);
    expect(outerStrokeStyles).toContain(withAlpha(CLAN_COLORS.ember, 0.32));
    expect(outerStrokeStyles).not.toContain(PALETTE.borderStrong);
    expect(getCreatureCacheStats().size).toBe(2);
    expect(getCreatureCacheStats().bytes).toBe(
      outerCrossCanvas.width * outerCrossCanvas.height * 4 +
        innerCrossCanvas.width * innerCrossCanvas.height * 4,
    );

    // D) Prototype-pollution keys & malformed specs/contexts never crash or poison valid keys
    disposeCreatureCaches();
    const protoDest = createMockCanvas2D();
    const protoSpecs: readonly unknown[] = [
      { speciesId: '__proto__', clan: '__proto__', element: 'constructor' },
      { speciesId: 'constructor', clan: 'toString', element: 'valueOf' },
      { speciesId: 'toString', clan: 'hasOwnProperty', element: '__proto__' },
      { speciesId: { toString: () => 'echo_eave' }, clan: 'echo', element: 'metal' },
      { speciesId: null, clan: null, element: undefined, affixes: 'bad' },
    ];
    for (const bad of protoSpecs) {
      expect(() => drawCreature(protoDest.ctx, bad as CreatureRenderSpec, 64, 64, 42, 0)).not.toThrow();
    }
    expect(protoDest.getSaveDepth()).toBe(0);

    // Invalid contexts lacking save/restore safely no-op without mutating stats
    const statsBeforeBadCtx = getCreatureCacheStats();
    const badContexts: readonly unknown[] = [
      null,
      undefined,
      {},
      { save: () => {} },
      { restore: () => {} },
      { drawImage: () => {} },
      42,
      'ctx',
    ];
    for (const badCtx of badContexts) {
      expect(() =>
        drawCreature(
          badCtx as CanvasRenderingContext2D,
          { speciesId: 'echo_eave', clan: 'echo', element: 'metal' },
          64,
          64,
          42,
          0,
        ),
      ).not.toThrow();
    }
    expect(getCreatureCacheStats()).toEqual(statsBeforeBadCtx);

    // E) Caller ctx state preserved unchanged across miss, hit, and direct fallback
    disposeCreatureCaches();
    const makeStatefulCaller = (initialTransform?: Matrix2D) =>
      createMockCanvas2D({
        initialTransform,
        initialGlobalAlpha: 0.42,
        initialCompositeOp: 'lighter',
        initialImageSmoothingEnabled: false,
        initialFillStyle: '#112233',
        initialStrokeStyle: '#445566',
        initialLineWidth: 3.75,
        initialLineDash: [5, 2],
      });

    const assertIntact = (rec: MockCanvas2DRecord, phase: string): void => {
      expect(rec.ctx.globalAlpha, `${phase}: globalAlpha`).toBeCloseTo(0.42, 6);
      expect(rec.ctx.globalCompositeOperation, `${phase}: composite`).toBe('lighter');
      expect(rec.ctx.imageSmoothingEnabled, `${phase}: smoothing`).toBe(false);
      expect(rec.ctx.fillStyle, `${phase}: fillStyle`).toBe('#112233');
      expect(rec.ctx.strokeStyle, `${phase}: strokeStyle`).toBe('#445566');
      expect(rec.ctx.lineWidth, `${phase}: lineWidth`).toBe(3.75);
      expect(rec.getCurrentLineDash(), `${phase}: lineDash`).toEqual([5, 2]);
      expect(rec.getSaveDepth(), `${phase}: saveDepth`).toBe(0);
    };

    const stateCaller = makeStatefulCaller();
    const stateSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
    };
    drawCreature(stateCaller.ctx, stateSpec, 64, 64, 64, 0); // miss
    assertIntact(stateCaller, 'miss');
    drawCreature(stateCaller.ctx, stateSpec, 96, 96, 64, 0); // hit
    assertIntact(stateCaller, 'hit');

    const directCaller = makeStatefulCaller({
      a: Math.SQRT1_2,
      b: Math.SQRT1_2,
      c: -Math.SQRT1_2,
      d: Math.SQRT1_2,
      e: 0,
      f: 0,
    });
    drawCreature(directCaller.ctx, stateSpec, 64, 64, 64, 0); // direct fallback
    expect(directCaller.drawImages.length).toBe(0);
    expect(directCaller.paintOps.length).toBeGreaterThan(0);
    assertIntact(directCaller, 'direct');
  });

  it('6. verifies dark-background silhouette rim fixes (64px rimWidth > 32px rimWidth, exterior clan-tinted rim backer before fill on all 4 clans at 32/42/64px, WCAG >= 3.0:1 undiscovered borderStrong)', () => {
    // Run in direct vector mode (no OffscreenCanvas) so paintEvents capture exact Canvas2D calls
    expect(typeof OffscreenCanvas).toBe('undefined');

    const clanReps: ReadonlyArray<{ readonly clan: ClanId; readonly spec: CreatureRenderSpec }> = [
      { clan: 'corrode', spec: { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood' } },
      { clan: 'seal', spec: { speciesId: 'seal_stele', clan: 'seal', element: 'earth' } },
      { clan: 'echo', spec: { speciesId: 'echo_eave', clan: 'echo', element: 'metal' } },
      { clan: 'ember', spec: { speciesId: 'ember_candle', clan: 'ember', element: 'fire' } },
    ];

    // 1) rimWidth inversion fixed: 42px (1.75) and 64px (1.92) outer hull rimWidth strictly > 32px (1.664)
    const measureOuterJadeRimWidth = (clan: 'corrode' | 'seal', size: number): number => {
      const rec = createMockCanvas2D();
      const spec = clanReps.find((r) => r.clan === clan)!.spec;
      drawCreature(rec.ctx, spec, size / 2, size / 2, size, 0);
      const expectedJadeColor = withAlpha(PALETTE.jadeBright, size <= 40 ? 0.94 : 0.9);
      const rimStroke = rec.paintEvents.find(
        (e) => e.op === 'stroke' && e.style === expectedJadeColor,
      );
      expect(rimStroke, `${clan}@${size}px must stroke lifted jade rim ${expectedJadeColor}`).toBeDefined();
      return rimStroke!.lineWidth;
    };

    for (const clan of ['corrode', 'seal'] as const) {
      const w32 = measureOuterJadeRimWidth(clan, 32);
      const w42 = measureOuterJadeRimWidth(clan, 42);
      const w64 = measureOuterJadeRimWidth(clan, 64);
      expect(w32).toBeCloseTo(32 * 0.052, 4);
      expect(w42).toBeCloseTo(1.75, 4);
      expect(w64).toBeCloseTo(64 * 0.03, 4);
      expect(w42).toBeGreaterThan(w32);
      expect(w64).toBeGreaterThan(w42);
      expect(w64).toBeGreaterThan(w32);
    }

    // 2) Exterior clan-tinted rim backer fires on all 4 clans at 32/42/64px immediately before hull fill (or echo halo), and NEVER at 96/128px
    for (const size of [32, 42, 64] as const) {
      const isTiny = size <= 40;
      const expectedRimW = isTiny ? Math.max(1.6, size * 0.052) : Math.max(1.75, size * 0.03);

      for (const { clan, spec } of clanReps) {
        const rec = createMockCanvas2D();
        drawCreature(rec.ctx, spec, size / 2, size / 2, size, 0);

        if (clan === 'echo') {
          const backerColor = withAlpha(CLAN_COLORS.echo, isTiny ? 0.32 : 0.24);
          const haloColor = withAlpha(CLAN_COLORS.echo, isTiny ? 0.92 : 0.86);
          const haloIdx = rec.paintEvents.findIndex(
            (e) => e.op === 'stroke' && e.style === haloColor,
          );
          expect(haloIdx, `echo@${size}px must emit outer halo ${haloColor}`).toBeGreaterThanOrEqual(1);
          const backerEv = rec.paintEvents[haloIdx - 1]!;
          const haloEv = rec.paintEvents[haloIdx]!;
          // Strokes the EXACT SAME already-traced outer frame path immediately before the outer halo stroke
          expect(backerEv.op).toBe('stroke');
          expect(backerEv.style).toBe(backerColor);
          expect(haloEv.pathIndex).toBe(backerEv.pathIndex);
          expect(backerEv.lineWidth - haloEv.lineWidth).toBeCloseTo(isTiny ? 2.0 : 1.8, 4);
        } else {
          const alpha = clan === 'ember' ? (isTiny ? 0.42 : 0.32) : isTiny ? 0.44 : 0.34;
          const backerColor = withAlpha(CLAN_COLORS[clan], alpha);
          const expectedBackerW = expectedRimW + (isTiny ? 2.4 : 2.2);
          const matchingIndices: number[] = [];
          for (let idx = 0; idx < rec.paintEvents.length; idx += 1) {
            const ev = rec.paintEvents[idx]!;
            if (ev.op === 'stroke' && ev.style === backerColor) {
              matchingIndices.push(idx);
            }
          }
          // Ember applies rim backer to both brazier vessel & tri-spire crown (2); corrode & seal to hull (1)
          expect(matchingIndices.length, `${clan}@${size}px rim backer count`).toBe(
            clan === 'ember' ? 2 : 1,
          );
          for (let k = 0; k < matchingIndices.length; k += 1) {
            const backerIdx = matchingIndices[k]!;
            const backerEv = rec.paintEvents[backerIdx]!;
            const nextEv = rec.paintEvents[backerIdx + 1]!;
            expect(backerEv.lineWidth).toBeCloseTo(expectedBackerW, 4);
            // Immediately followed by ctx.fill() on the EXACT SAME pathIndex so fill cleanly masks inner half
            expect(nextEv.op).toBe('fill');
            expect(nextEv.pathIndex).toBe(backerEv.pathIndex);
            if (clan === 'corrode') {
              expect(backerEv.lineJoin).toBe('round');
            } else if (clan === 'seal') {
              expect(backerEv.lineJoin).toBe('miter');
              expect(backerEv.miterLimit).toBe(3.5);
            } else if (clan === 'ember') {
              if (k === 0) {
                expect(backerEv.lineJoin).toBe('round');
              } else {
                expect(backerEv.lineJoin).toBe('miter');
                expect(backerEv.miterLimit).toBe(4);
              }
            }
          }
        }
      }
    }

    // Rim backer is disabled at large portrait sizes (96px, 128px)
    for (const largeSize of [96, 128] as const) {
      for (const { clan, spec } of clanReps) {
        const rec = createMockCanvas2D();
        drawCreature(rec.ctx, spec, largeSize / 2, largeSize / 2, largeSize, 0);
        const rimAlpha = clan === 'echo' ? 0.24 : clan === 'ember' ? 0.32 : 0.34;
        const backerColor = withAlpha(CLAN_COLORS[clan], rimAlpha);
        // Echo has a delayed ghost ring with alpha 0.24 on a separate path, so check same-path backer absence
        const hasSamePathBacker = rec.paintEvents.some((ev, idx) => {
          const next = rec.paintEvents[idx + 1];
          return (
            ev.op === 'stroke' &&
            ev.style === backerColor &&
            next !== undefined &&
            next.pathIndex === ev.pathIndex
          );
        });
        expect(hasSamePathBacker, `${clan}@${largeSize}px must not draw small/medium rim backer`).toBe(
          false,
        );
      }
    }

    // 3) Undiscovered hulls use full PALETTE.borderStrong reaching WCAG >= 3.0:1 on all dark surfaces
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.bgElevated)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.bgPanel)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.bgAbyss)).toBeGreaterThanOrEqual(3.0);

    for (const size of [32, 64, 96] as const) {
      for (const { clan, spec } of clanReps) {
        const rec = createMockCanvas2D();
        drawCreature(rec.ctx, { ...spec, undiscovered: true }, size / 2, size / 2, size, 0);
        const hullBorderStrokes = rec.paintEvents.filter(
          (e) => e.op === 'stroke' && e.style === PALETTE.borderStrong,
        );
        expect(
          hullBorderStrokes.length,
          `${clan}@${size}px undiscovered hull must stroke full PALETTE.borderStrong`,
        ).toBeGreaterThanOrEqual(1);
        // Ensure degraded 0.94/0.96 borderStrong rgba is no longer emitted
        const degraded = rec.paintEvents.filter(
          (e) =>
            e.op === 'stroke' &&
            (e.style === withAlpha(PALETTE.borderStrong, 0.94) ||
              e.style === withAlpha(PALETTE.borderStrong, 0.96)),
        );
        expect(degraded).toHaveLength(0);
      }
    }
  });

  it('7. achieves >= 95% steady-state draw/path op reduction on 84-species 64px Codex grid & 6 animated 42px roamers with 0 dest path/paint ops on hit, and enforces source redlines', () => {
    const codexSpecs: readonly CreatureRenderSpec[] = CONTENT_PACK.species.map((sp, i) => ({
      speciesId: sp.id,
      clan: sp.clan,
      element: sp.element,
      undiscovered: i % 5 === 0,
    }));

    const roamerSpecs: readonly CreatureRenderSpec[] = [
      { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', facing: 'right' },
      { speciesId: 'seal_stele', clan: 'seal', element: 'earth', facing: 'left' },
      { speciesId: 'echo_eave', clan: 'echo', element: 'metal', facing: 'right' },
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire', facing: 'left' },
      { speciesId: 'echo_knell', clan: 'echo', element: 'water', facing: 'right' },
      { speciesId: 'corrode_abyss', clan: 'corrode', element: 'water', facing: 'left', isBoss: true },
    ];

    // Baseline (direct vector, OffscreenCanvas unavailable)
    const directCodex = createMockCanvas2D();
    for (let i = 0; i < codexSpecs.length; i += 1) {
      drawCreature(directCodex.ctx, codexSpecs[i]!, 40 + (i % 12) * 72, 40 + Math.floor(i / 12) * 72, 64, 0);
    }
    const directCodexOps = directCodex.pathOps.length + directCodex.paintOps.length;
    expect(directCodexOps).toBeGreaterThan(4000);

    const directRoamers = createMockCanvas2D();
    for (let frame = 0; frame < 14; frame += 1) {
      const t = frame * 0.25;
      for (let i = 0; i < roamerSpecs.length; i += 1) {
        drawCreature(directRoamers.ctx, roamerSpecs[i]!, 80 + i * 70, 120, 42, t);
      }
    }
    const directRoamerOps = directRoamers.pathOps.length + directRoamers.paintOps.length;
    expect(directRoamerOps).toBeGreaterThan(4000);

    // Cached steady-state: 84-species Codex grid @ 64px
    activeOffscreenStub = installOffscreenCanvasStub();
    const cachedCodex = createMockCanvas2D();
    for (let i = 0; i < codexSpecs.length; i += 1) {
      drawCreature(cachedCodex.ctx, codexSpecs[i]!, 40 + (i % 12) * 72, 40 + Math.floor(i / 12) * 72, 64, 0);
    }
    expect(getCreatureCacheStats().size).toBe(codexSpecs.length);
    expect(getCreatureCacheStats().bytes).toBeLessThanOrEqual(MAX_CREATURE_CACHE_BYTES);

    cachedCodex.reset();
    for (let i = 0; i < codexSpecs.length; i += 1) {
      drawCreature(cachedCodex.ctx, codexSpecs[i]!, 40 + (i % 12) * 72, 40 + Math.floor(i / 12) * 72, 64, 0);
    }
    expect(cachedCodex.pathOps.length).toBe(0);
    expect(cachedCodex.paintOps.length).toBe(0);
    expect(cachedCodex.drawImages.length).toBe(codexSpecs.length);
    const codexReduction = 1 - cachedCodex.drawImages.length / directCodexOps;
    expect(codexReduction).toBeGreaterThanOrEqual(0.95);

    // Cached steady-state: 6 animated 42px roamers across full ping-pong loop (6 x 7 = 42 cached bitmaps)
    disposeCreatureCaches();
    const cachedRoamers = createMockCanvas2D();
    // Warm all 7 animation buckets across 1 full half-period (t = 0..1.5)
    for (let step = 0; step <= 6; step += 1) {
      const t = (step / 6) * 1.5;
      for (let i = 0; i < roamerSpecs.length; i += 1) {
        drawCreature(cachedRoamers.ctx, roamerSpecs[i]!, 80 + i * 70, 120, 42, t);
      }
    }
    expect(getCreatureCacheStats().size).toBe(42);

    // Steady-state 14-frame sweep across full 3.0s ping-pong cycle -> 100% cache hits!
    cachedRoamers.reset();
    const missesBeforeSweep = getCreatureCacheStats().misses;
    for (let frame = 0; frame < 14; frame += 1) {
      const t = frame * 0.25;
      for (let i = 0; i < roamerSpecs.length; i += 1) {
        drawCreature(cachedRoamers.ctx, roamerSpecs[i]!, 80 + i * 70, 120, 42, t);
      }
    }
    expect(getCreatureCacheStats().misses).toBe(missesBeforeSweep);
    expect(cachedRoamers.pathOps.length).toBe(0);
    expect(cachedRoamers.paintOps.length).toBe(0);
    expect(cachedRoamers.drawImages.length).toBe(14 * 6);
    const roamerReduction = 1 - cachedRoamers.drawImages.length / directRoamerOps;
    expect(roamerReduction).toBeGreaterThanOrEqual(0.95);

    // Hard visual/perf source redlines on src/render/creatures.ts
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(src).not.toContain('shadow' + 'Blur');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toContain('Date.' + 'now');
    expect(src).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(src).not.toMatch(/setLineDash\s*\(\s*\[/);
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
  });

  it('8. [R85-6] quantizes box dimensions & render size per lodTier so 32.0/32.2 and LOD-adjacent sizes are 100% call-order independent', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const spec: CreatureRenderSpec = {
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
      affixes: ['affix_a'],
    };

    const normalizePaintEvents = (events: readonly RecordedPaintEvent[]) =>
      events.map((ev) => {
        const grad = ev.style as { __kind?: string; stops?: ReadonlyArray<{ offset: number; color: string }> } | null;
        return {
          ...ev,
          style:
            typeof ev.style === 'object' && grad !== null && typeof grad.__kind === 'string'
              ? { __kind: grad.__kind, stops: grad.stops }
              : ev.style,
        };
      });

    const runOrder = (firstSize: number, secondSize: number) => {
      disposeCreatureCaches();
      const rec = createMockCanvas2D();
      drawCreature(rec.ctx, spec, 64, 64, firstSize, 0);
      drawCreature(rec.ctx, spec, 64, 64, secondSize, 0);
      expect(rec.drawImages.length).toBe(2);
      const first = rec.drawImages[0]!;
      const second = rec.drawImages[1]!;
      return {
        sharedBitmap: first.image === second.image,
        width: first.image.width,
        height: first.image.height,
        dw: first.dw,
        dh: first.dh,
        dx: first.dx,
        dy: first.dy,
        minX: first.image.ctxRecord.getMinPaintedX(),
        maxX: first.image.ctxRecord.getMaxPaintedX(),
        minY: first.image.ctxRecord.getMinPaintedY(),
        maxY: first.image.ctxRecord.getMaxPaintedY(),
        paintEvents: normalizePaintEvents(first.image.ctxRecord.paintEvents),
      };
    };

    // 32.0 vs 32.2 share sizeBucket=64, lodTier=0 -> must produce identical 42x42 bitmap & strokes regardless of call order
    const order32A = runOrder(32.0, 32.2);
    const order32B = runOrder(32.2, 32.0);
    expect(order32A.sharedBitmap).toBe(true);
    expect(order32B.sharedBitmap).toBe(true);
    expect(order32B.width).toBe(order32A.width);
    expect(order32B.height).toBe(order32A.height);
    expect(order32B.dw).toBe(order32A.dw);
    expect(order32B.dh).toBe(order32A.dh);
    expect(order32B.dx).toBe(order32A.dx);
    expect(order32B.dy).toBe(order32A.dy);
    expect(order32B.minX).toBe(order32A.minX);
    expect(order32B.maxX).toBe(order32A.maxX);
    expect(order32B.minY).toBe(order32A.minY);
    expect(order32B.maxY).toBe(order32A.maxY);
    expect(order32B.paintEvents).toEqual(order32A.paintEvents);

    // 40.1 vs 40.2 share sizeBucket=80, lodTier=1 -> quantized renderSize clamps to 40.5 (isTiny=false) in both orders
    const order40A = runOrder(40.1, 40.2);
    const order40B = runOrder(40.2, 40.1);
    expect(order40A.sharedBitmap).toBe(true);
    expect(order40B.sharedBitmap).toBe(true);
    expect(order40B.width).toBe(order40A.width);
    expect(order40B.paintEvents).toEqual(order40A.paintEvents);

    // 40.0 (lodTier=0, isTiny=true -> 40.0) vs 40.2 (lodTier=1, isTiny=false -> 40.5) remain distinct with exact LOD semantics
    disposeCreatureCaches();
    const lodRec = createMockCanvas2D();
    drawCreature(lodRec.ctx, spec, 64, 64, 40.0, 0);
    drawCreature(lodRec.ctx, spec, 64, 64, 40.2, 0);
    expect(lodRec.drawImages[0]!.image).not.toBe(lodRec.drawImages[1]!.image);
    const tinyRimColor = withAlpha(PALETTE.jadeBright, 0.94);
    const mediumRimColor = withAlpha(PALETTE.jadeBright, 0.9);
    expect(
      lodRec.drawImages[0]!.image.ctxRecord.paintEvents.some((e) => e.op === 'stroke' && e.style === tinyRimColor),
    ).toBe(true);
    expect(
      lodRec.drawImages[1]!.image.ctxRecord.paintEvents.some((e) => e.op === 'stroke' && e.style === mediumRimColor),
    ).toBe(true);

    // 63.8 (lodTier=1 -> 63.5, no affixes) vs 64.0 (lodTier=2 -> 64.0, affixes) remain distinct & order-independent
    const order63A = runOrder(63.8, 63.9);
    const order63B = runOrder(63.9, 63.8);
    expect(order63A.sharedBitmap).toBe(true);
    expect(order63B.sharedBitmap).toBe(true);
    expect(order63B.width).toBe(order63A.width);
    expect(order63B.paintEvents).toEqual(order63A.paintEvents);

    disposeCreatureCaches();
    const affixLodRec = createMockCanvas2D();
    drawCreature(affixLodRec.ctx, spec, 64, 64, 63.8, 0);
    drawCreature(affixLodRec.ctx, spec, 64, 64, 64.0, 0);
    expect(affixLodRec.drawImages[0]!.image).not.toBe(affixLodRec.drawImages[1]!.image);
    expect(affixLodRec.drawImages[1]!.image.ctxRecord.paintOps.length).toBeGreaterThan(
      affixLodRec.drawImages[0]!.image.ctxRecord.paintOps.length,
    );
  });

  it('9. [R85-7] latches degraded OffscreenCanvas constructors after consecutive init failures while allowing single transient recovery & dispose reset', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const spec: CreatureRenderSpec = {
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'metal',
    };

    // 1) Single transient failure recovers on the same constructor WITHOUT disposeCreatureCaches()
    activeOffscreenStub.setReturnNullContext(true);
    const transientRec = createMockCanvas2D();
    drawCreature(transientRec.ctx, spec, 64, 64, 42, 0);
    expect(transientRec.paintOps.length).toBeGreaterThan(0);
    expect(transientRec.drawImages.length).toBe(0);

    activeOffscreenStub.setReturnNullContext(false);
    const recoveredRec = createMockCanvas2D();
    drawCreature(recoveredRec.ctx, spec, 64, 64, 42, 0);
    expect(recoveredRec.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 2) Permanently degraded OffscreenCanvas (null getContext) trips circuit breaker and stops allocating
    disposeCreatureCaches();
    activeOffscreenStub.setReturnNullContext(true);
    const startCanvases = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 20; i += 1) {
      const rec = createMockCanvas2D();
      drawCreature(rec.ctx, { ...spec, speciesId: `degraded_${i}` }, 64, 64, 42, 0);
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    const allocatedDuringBurst = activeOffscreenStub.canvases.length - startCanvases;
    expect(allocatedDuringBurst).toBeGreaterThanOrEqual(3);
    expect(allocatedDuringBurst).toBeLessThanOrEqual(5);

    // Subsequent calls allocate strictly 0 OffscreenCanvas instances while latched
    const latchedCount = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 10; i += 1) {
      const rec = createMockCanvas2D();
      drawCreature(rec.ctx, { ...spec, speciesId: `latched_${i}` }, 64, 64, 42, 0);
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length).toBe(latchedCount);
    expect(getCreatureCacheStats().size).toBe(0);

    // 3) disposeCreatureCaches() clears the latch so a recovered constructor caches again
    activeOffscreenStub.setReturnNullContext(false);
    disposeCreatureCaches();
    const afterDisposeRec = createMockCanvas2D();
    drawCreature(afterDisposeRec.ctx, spec, 64, 64, 42, 0);
    expect(afterDisposeRec.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 4) Permanently throwing constructor also latches after bounded probes
    disposeCreatureCaches();
    let ctorCalls = 0;
    const savedCtor = globalThis.OffscreenCanvas;
    class AlwaysThrowOffscreenCanvas {
      constructor() {
        ctorCalls += 1;
        throw new Error('permanently broken OffscreenCanvas');
      }
    }
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      configurable: true,
      writable: true,
      value: AlwaysThrowOffscreenCanvas,
    });
    try {
      for (let i = 0; i < 15; i += 1) {
        const rec = createMockCanvas2D();
        expect(() => drawCreature(rec.ctx, { ...spec, speciesId: `throw_${i}` }, 64, 64, 42, 0)).not.toThrow();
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

  it('10. [83b670dd P1-3] guards all 6 gradient factories (ink, jade, flash, floating rune, boss crown, ember rim) against missing, throwing, or null-returning Canvas2D gradient methods with solid palette fallbacks and zero arrow functions in creatures.ts', () => {
    const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    const modes: ReadonlyArray<{
      readonly label: string;
      readonly patch: (raw: Record<string, unknown>) => void;
    }> = [
      {
        label: 'missing gradient methods',
        patch: (raw) => {
          delete raw.createLinearGradient;
          delete raw.createRadialGradient;
        },
      },
      {
        label: 'throwing gradient methods',
        patch: (raw) => {
          raw.createLinearGradient = () => {
            throw new Error('createLinearGradient unsupported');
          };
          raw.createRadialGradient = () => {
            throw new Error('createRadialGradient unsupported');
          };
        },
      },
      {
        label: 'null-returning gradient methods',
        patch: (raw) => {
          raw.createLinearGradient = () => null;
          raw.createRadialGradient = () => undefined;
        },
      },
    ];

    for (const mode of modes) {
      for (const clan of clans) {
        const rec = createMockCanvas2D({ omitDrawImage: true });
        mode.patch(rec.ctx as unknown as Record<string, unknown>);
        const normalBossSpec: CreatureRenderSpec = {
          speciesId: `p1_3_${clan}_boss`,
          clan,
          element: 'fire',
          isBoss: true,
          affixes: ['affix_a', 'affix_b'],
        };
        const flashSpec: CreatureRenderSpec = {
          speciesId: `p1_3_${clan}_flash`,
          clan,
          element: 'water',
          isBoss: true,
          hitFlash: 0.75,
        };

        // size=96 exercises !isTiny (drawFloatingRune glow, drawBossCrownSeal glow, makeInkGradient, makeJadeGradient, drawEmberClan rim)
        expect(
          () => drawCreature(rec.ctx, normalBossSpec, 80, 80, 96, 0.5),
          `${mode.label} (${clan} boss)`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${mode.label} (${clan} boss) saveDepth`).toBe(0);
        expect(rec.paintEvents.length, `${mode.label} (${clan} boss) paintEvents`).toBeGreaterThan(5);
        for (const ev of rec.paintEvents) {
          expect(typeof ev.style, `${mode.label} (${clan} boss) fallback style must be solid string`).toBe('string');
          expect((ev.style as string).length).toBeGreaterThan(0);
        }
        if (clan === 'ember') {
          expect(
            rec.paintEvents.some((ev) => ev.op === 'stroke' && ev.style === CLAN_COLORS.ember),
            `${mode.label}: ember rim falls back to CLAN_COLORS.ember`,
          ).toBe(true);
        }

        // hitFlash exercises makeFlashGradient (vector fallback since omitDrawImage=true)
        rec.reset();
        expect(
          () => drawCreature(rec.ctx, flashSpec, 80, 80, 96, 0.5),
          `${mode.label} (${clan} flash)`,
        ).not.toThrow();
        expect(rec.getSaveDepth(), `${mode.label} (${clan} flash) saveDepth`).toBe(0);
        expect(rec.paintEvents.length, `${mode.label} (${clan} flash) paintEvents`).toBeGreaterThan(5);
        for (const ev of rec.paintEvents) {
          expect(typeof ev.style, `${mode.label} (${clan} flash) fallback style must be solid string`).toBe('string');
          expect((ev.style as string).length).toBeGreaterThan(0);
        }
      }
    }

    // Static redline: zero arrow functions anywhere in src/render/creatures.ts
    const creaturesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(creaturesSrc).not.toContain('=>');
  });

  it('11. [R87-5] latches degraded tryDrawWithSourceAtopFlash scratch canvases after bounded consecutive failures while allowing transient recovery & disposeCreatureCaches reset', () => {
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const flashSpec: CreatureRenderSpec = {
      speciesId: 'r87_5_flash_latch',
      clan: 'corrode',
      element: 'water',
      facing: 'right',
      hitFlash: 0.8,
    };

    try {
      // 1) Transient 1-2 consecutive null getContext failures recover on the SAME document.createElement without disposeCreatureCaches()
      let transientFail = true;
      const transientCreateElement = () => {
        const scratchCtx = createMockCanvas2D();
        return {
          width: 0,
          height: 0,
          getContext: (kind: string) => {
            if (kind !== '2d') return null;
            return transientFail ? null : scratchCtx.ctx;
          },
        };
      };
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: { createElement: transientCreateElement },
      });

      const transientRec1 = createMockCanvas2D();
      drawCreature(transientRec1.ctx, flashSpec, 64, 64, 96, 0.1);
      expect(transientRec1.drawImages).toHaveLength(0);
      expect(transientRec1.paintOps.length).toBeGreaterThan(5);
      expect(transientRec1.getSaveDepth()).toBe(0);

      transientFail = false;
      const transientRec2 = createMockCanvas2D();
      drawCreature(transientRec2.ctx, flashSpec, 64, 64, 96, 0.2);
      expect(transientRec2.drawImages).toHaveLength(1);
      expect(transientRec2.getSaveDepth()).toBe(0);

      // 2) Permanently degraded modes (null getContext, throwing getContext, hostile width setter, throwing createElement)
      // latch after bounded probes (3..5), allocate 0 canvases afterwards, and reset on disposeCreatureCaches()
      for (const mode of ['null-ctx', 'throw-ctx', 'hostile-setter', 'throw-createElement'] as const) {
        disposeCreatureCaches();
        let createCalls = 0;
        let degraded = true;
        const created: Array<{ width: number; height: number }> = [];
        const sharedCreateElement = () => {
          createCalls += 1;
          if (degraded && mode === 'throw-createElement') {
            throw new Error('flash-createElement-broken');
          }
          const scratchCtx = createMockCanvas2D();
          let w = 0;
          let h = 0;
          const canvas = {
            get width() {
              return w;
            },
            set width(v: number) {
              if (degraded && mode === 'hostile-setter' && v > 0) {
                throw new Error('flash-hostile-width-setter');
              }
              w = v;
            },
            get height() {
              return h;
            },
            set height(v: number) {
              h = v;
            },
            getContext: (kind: string) => {
              if (kind !== '2d') return null;
              if (degraded) {
                if (mode === 'null-ctx') return null;
                if (mode === 'throw-ctx') throw new Error('flash-getContext-broken');
              }
              return scratchCtx.ctx;
            },
          };
          created.push(canvas);
          return canvas;
        };
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { createElement: sharedCreateElement },
        });

        for (let i = 0; i < 15; i += 1) {
          const rec = createMockCanvas2D();
          expect(() => drawCreature(rec.ctx, flashSpec, 64, 64, 96, i * 0.1)).not.toThrow();
          expect(rec.drawImages).toHaveLength(0);
          expect(rec.paintOps.length).toBeGreaterThan(5);
          expect(rec.getSaveDepth()).toBe(0);
        }
        expect(createCalls, `${mode}: flash scratch probes bounded 3..5`).toBeGreaterThanOrEqual(3);
        expect(createCalls, `${mode}: flash scratch probes bounded 3..5`).toBeLessThanOrEqual(5);

        const latchedCalls = createCalls;
        for (let i = 0; i < 10; i += 1) {
          const rec = createMockCanvas2D();
          drawCreature(rec.ctx, flashSpec, 64, 64, 96, i * 0.1);
          expect(rec.drawImages).toHaveLength(0);
          expect(rec.paintOps.length).toBeGreaterThan(5);
        }
        expect(createCalls, `${mode}: latched -> 0 new allocations`).toBe(latchedCalls);
        for (const c of created) {
          expect(c.width).toBe(0);
          expect(c.height).toBe(0);
        }

        // 3) disposeCreatureCaches() clears the latch so the same createElement resumes source-atop caching
        degraded = false;
        disposeCreatureCaches();
        const afterDisposeRec = createMockCanvas2D();
        expect(() => drawCreature(afterDisposeRec.ctx, flashSpec, 64, 64, 96, 0.3)).not.toThrow();
        expect(afterDisposeRec.drawImages, `${mode}: source-atop recovers after disposeCreatureCaches()`).toHaveLength(1);
        expect(afterDisposeRec.getSaveDepth()).toBe(0);
      }
    } finally {
      disposeCreatureCaches();
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    }
  });

  it('12. [e72b-P1-3] latches OffscreenCanvas circuit breaker after 5 consecutive render/drawImage failures, validates full offCtx primitives, and preserves 1-4 transient recovery + dispose reset', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const spec: CreatureRenderSpec = {
      speciesId: 'e72b_p1_3_corrode',
      clan: 'corrode',
      element: 'wood',
    };

    // 1) Shallow offCtx missing vector primitives beyond save/restore/translate/scale/beginPath
    //    must be rejected upfront, zero offCanvas, fall back directly, and latch after 5 consecutive probes.
    const savedCtor = globalThis.OffscreenCanvas;
    const missingPrimitiveNames = [
      'rotate',
      'moveTo',
      'lineTo',
      'closePath',
      'fill',
      'stroke',
      'arc',
    ] as const;
    try {
      for (const missingKey of missingPrimitiveNames) {
        disposeCreatureCaches();
        const createdShallow: Array<{ width: number; height: number; saveCalls: number }> = [];
        class ShallowOffscreenCanvas {
          width: number;
          height: number;
          saveCalls = 0;
          constructor(w: number, h: number) {
            this.width = w;
            this.height = h;
            createdShallow.push(this);
          }
          getContext(type: string) {
            if (type !== '2d') return null;
            const full = createMockCanvas2D();
            const raw = full.ctx as unknown as Record<string, unknown>;
            const origSave = raw.save as () => void;
            raw.save = () => {
              this.saveCalls += 1;
              origSave();
            };
            delete raw[missingKey];
            return raw as unknown as OffscreenCanvasRenderingContext2D;
          }
        }
        Object.defineProperty(globalThis, 'OffscreenCanvas', {
          configurable: true,
          writable: true,
          value: ShallowOffscreenCanvas,
        });

        for (let i = 0; i < 12; i += 1) {
          const rec = createMockCanvas2D();
          expect(
            () => drawCreature(rec.ctx, { ...spec, speciesId: `shallow_${missingKey}_${i}` }, 64, 64, 48, 0),
            `missing ${missingKey} frame ${i}`,
          ).not.toThrow();
          expect(rec.paintOps.length).toBeGreaterThan(0);
          expect(rec.drawImages.length).toBe(0);
          expect(rec.getSaveDepth()).toBe(0);
        }
        expect(createdShallow.length, `missing ${missingKey}: latched at 5 probes`).toBe(5);
        for (const c of createdShallow) {
          expect(c.width, `missing ${missingKey}: canvas width zeroed`).toBe(0);
          expect(c.height, `missing ${missingKey}: canvas height zeroed`).toBe(0);
          expect(c.saveCalls, `missing ${missingKey}: rejected before entering drawCreatureDirect`).toBe(0);
        }
        expect(getCreatureCacheStats().size).toBe(0);
      }
    } finally {
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        writable: true,
        value: savedCtor,
      });
    }

    // 2) 4 consecutive drawCreatureDirect(offCtx) throws recover on call 5 WITHOUT disposeCreatureCaches(), resetting failure count
    disposeCreatureCaches();
    const startRenderTransient = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnStrokeAfter: 1 });
    for (let i = 0; i < 4; i += 1) {
      const rec = createMockCanvas2D();
      expect(() => drawCreature(rec.ctx, spec, 64, 64, 48, 0)).not.toThrow();
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length - startRenderTransient).toBe(4);
    for (let i = startRenderTransient; i < activeOffscreenStub.canvases.length; i += 1) {
      expect(activeOffscreenStub.canvases[i]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[i]!.height).toBe(0);
    }
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    const recoveredAfterRender = createMockCanvas2D();
    drawCreature(recoveredAfterRender.ctx, spec, 64, 64, 48, 0);
    expect(recoveredAfterRender.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 3) 5 consecutive drawCreatureDirect(offCtx) throws latch circuit breaker -> frames 6..20 allocate strictly 0 OffscreenCanvases
    disposeCreatureCaches();
    const startRenderBurst = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnStrokeAfter: 1 });
    for (let i = 0; i < 20; i += 1) {
      const rec = createMockCanvas2D();
      expect(() =>
        drawCreature(rec.ctx, { ...spec, speciesId: `render_throw_${i}` }, 64, 64, 48, 0),
      ).not.toThrow();
      expect(rec.paintOps.length).toBeGreaterThan(0);
      expect(rec.drawImages.length).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length - startRenderBurst).toBe(5);
    for (let i = startRenderBurst; i < activeOffscreenStub.canvases.length; i += 1) {
      expect(activeOffscreenStub.canvases[i]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[i]!.height).toBe(0);
    }
    expect(getCreatureCacheStats().size).toBe(0);

    // Latched constructor allocates 0 canvases even after offCtx recovers until disposeCreatureCaches()
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    const latchedRenderCount = activeOffscreenStub.canvases.length;
    const stillLatchedRender = createMockCanvas2D();
    drawCreature(stillLatchedRender.ctx, { ...spec, speciesId: 'still_latched_render' }, 64, 64, 48, 0);
    expect(stillLatchedRender.drawImages.length).toBe(0);
    expect(stillLatchedRender.paintOps.length).toBeGreaterThan(0);
    expect(activeOffscreenStub.canvases.length).toBe(latchedRenderCount);

    disposeCreatureCaches();
    const unlatchedAfterRender = createMockCanvas2D();
    drawCreature(unlatchedAfterRender.ctx, { ...spec, speciesId: 'unlatched_render' }, 64, 64, 48, 0);
    expect(unlatchedAfterRender.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 4) 4 consecutive fresh-miss ctx.drawImage throws recover on call 5 WITHOUT disposeCreatureCaches()
    disposeCreatureCaches();
    const startBlitTransient = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 4; i += 1) {
      const badBlit = createMockCanvas2D({ throwOnDrawImage: true });
      expect(() => drawCreature(badBlit.ctx, spec, 64, 64, 48, 0)).not.toThrow();
      expect(badBlit.paintOps.length).toBeGreaterThan(0);
      expect(badBlit.drawImages.length).toBe(0);
      expect(badBlit.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length - startBlitTransient).toBe(4);
    const recoveredAfterBlit = createMockCanvas2D();
    drawCreature(recoveredAfterBlit.ctx, spec, 64, 64, 48, 0);
    expect(recoveredAfterBlit.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 5) 5 consecutive fresh-miss ctx.drawImage throws latch circuit breaker -> frames 6..20 allocate strictly 0 OffscreenCanvases
    disposeCreatureCaches();
    const startBlitBurst = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 20; i += 1) {
      const badBlit = createMockCanvas2D({ throwOnDrawImage: true });
      expect(() =>
        drawCreature(badBlit.ctx, { ...spec, speciesId: `blit_throw_${i}` }, 64, 64, 48, 0),
      ).not.toThrow();
      expect(badBlit.paintOps.length).toBeGreaterThan(0);
      expect(badBlit.drawImages.length).toBe(0);
      expect(badBlit.getSaveDepth()).toBe(0);
    }
    expect(activeOffscreenStub.canvases.length - startBlitBurst).toBe(5);
    for (let i = startBlitBurst; i < activeOffscreenStub.canvases.length; i += 1) {
      expect(activeOffscreenStub.canvases[i]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[i]!.height).toBe(0);
    }
    expect(getCreatureCacheStats().size).toBe(0);

    const latchedBlitCount = activeOffscreenStub.canvases.length;
    const stillLatchedBlit = createMockCanvas2D();
    drawCreature(stillLatchedBlit.ctx, { ...spec, speciesId: 'still_latched_blit' }, 64, 64, 48, 0);
    expect(stillLatchedBlit.drawImages.length).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(latchedBlitCount);

    disposeCreatureCaches();
    const unlatchedAfterBlit = createMockCanvas2D();
    drawCreature(unlatchedAfterBlit.ctx, { ...spec, speciesId: 'unlatched_blit' }, 64, 64, 48, 0);
    expect(unlatchedAfterBlit.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 6) Mixed consecutive failures (2 null getContext + 2 render throws + 1 drawImage throw = 5)
    //    must latch without premature reset before drawCreatureDirect/drawImage
    disposeCreatureCaches();
    const startMixed = activeOffscreenStub.canvases.length;
    activeOffscreenStub.setReturnNullContext(true);
    for (let i = 0; i < 2; i += 1) {
      drawCreature(createMockCanvas2D().ctx, { ...spec, speciesId: `mixed_null_${i}` }, 64, 64, 48, 0);
    }
    activeOffscreenStub.setReturnNullContext(false);
    activeOffscreenStub.setOffscreenCtxOptions({ throwOnStrokeAfter: 1 });
    for (let i = 0; i < 2; i += 1) {
      drawCreature(createMockCanvas2D().ctx, { ...spec, speciesId: `mixed_render_${i}` }, 64, 64, 48, 0);
    }
    activeOffscreenStub.setOffscreenCtxOptions(undefined);
    drawCreature(
      createMockCanvas2D({ throwOnDrawImage: true }).ctx,
      { ...spec, speciesId: 'mixed_blit' },
      64,
      64,
      48,
      0,
    );
    expect(activeOffscreenStub.canvases.length - startMixed).toBe(5);

    const afterMixedCount = activeOffscreenStub.canvases.length;
    const healthyAfterMixed = createMockCanvas2D();
    drawCreature(healthyAfterMixed.ctx, { ...spec, speciesId: 'mixed_probe_6' }, 64, 64, 48, 0);
    expect(healthyAfterMixed.drawImages.length).toBe(0);
    expect(activeOffscreenStub.canvases.length).toBe(afterMixedCount);

    disposeCreatureCaches();
    const recoveredAfterMixed = createMockCanvas2D();
    drawCreature(recoveredAfterMixed.ctx, { ...spec, speciesId: 'mixed_probe_recovered' }, 64, 64, 48, 0);
    expect(recoveredAfterMixed.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);
  });

  it('13. [e72b-P1-5] prewarmCreatureRenderer rejects shallow targetCtx and fallback scratch ctx mocks cleanly returning 0 without crashing inside drawCreatureDirect', () => {
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const specs: readonly CreatureRenderSpec[] = [
      { speciesId: 'e72b_p1_5_echo', clan: 'echo', element: 'metal' },
      { speciesId: 'e72b_p1_5_boss', clan: 'seal', element: 'earth', isBoss: true },
    ];
    const requiredPrimitives = [
      'translate',
      'scale',
      'rotate',
      'beginPath',
      'moveTo',
      'lineTo',
      'closePath',
      'fill',
      'stroke',
      'arc',
    ] as const;

    try {
      // 1) Non-DOM: minimal targetCtx { save, restore, beginPath, rect, clip } returns 0 without touching targetCtx
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      let minimalTargetTouches = 0;
      const minimalTargetCtx = {
        save: () => {
          minimalTargetTouches += 1;
        },
        restore: () => {
          minimalTargetTouches += 1;
        },
        beginPath: () => {
          minimalTargetTouches += 1;
        },
        rect: () => {
          minimalTargetTouches += 1;
        },
        clip: () => {
          minimalTargetTouches += 1;
        },
      } as unknown as CanvasRenderingContext2D;

      let warmed = -1;
      expect(() => {
        warmed = prewarmCreatureRenderer(specs, [64, 128], minimalTargetCtx);
      }).not.toThrow();
      expect(warmed).toBe(0);
      expect(minimalTargetTouches).toBe(0);

      // 2) Non-DOM: targetCtx omitting each individual required drawing primitive returns 0 cleanly
      for (const omitted of requiredPrimitives) {
        const rec = createMockCanvas2D();
        const raw = rec.ctx as unknown as Record<string, unknown>;
        delete raw[omitted];
        let count = -1;
        expect(
          () => {
            count = prewarmCreatureRenderer(specs, [64], raw as unknown as CanvasRenderingContext2D);
          },
          `targetCtx missing ${omitted}`,
        ).not.toThrow();
        expect(count, `targetCtx missing ${omitted}`).toBe(0);
        expect(rec.paintOps.length, `targetCtx missing ${omitted} must not paint`).toBe(0);
        expect(rec.getSaveDepth(), `targetCtx missing ${omitted} saveDepth`).toBe(0);
      }

      // 3) DOM fallback: scratch canvas returning minimal { save, restore } ctx returns 0 and zeroes scratch canvas
      const scratchCanvases: Array<{ width: number; height: number }> = [];
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement: () => {
            const c = {
              width: 0,
              height: 0,
              getContext: (kind: string) =>
                kind === '2d'
                  ? ({ save: () => {}, restore: () => {} } as unknown as CanvasRenderingContext2D)
                  : null,
            };
            scratchCanvases.push(c);
            return c;
          },
        },
      });

      let fallbackMinimalWarmed = -1;
      expect(() => {
        fallbackMinimalWarmed = prewarmCreatureRenderer(specs, [64]);
      }).not.toThrow();
      expect(fallbackMinimalWarmed).toBe(0);
      expect(scratchCanvases).toHaveLength(1);
      expect(scratchCanvases[0]!.width).toBe(0);
      expect(scratchCanvases[0]!.height).toBe(0);

      // Also when shallow targetCtx falls through to shallow DOM scratch ctx
      let chainedWarmed = -1;
      expect(() => {
        chainedWarmed = prewarmCreatureRenderer(specs, [64], minimalTargetCtx);
      }).not.toThrow();
      expect(chainedWarmed).toBe(0);
      expect(minimalTargetTouches).toBe(0);
      expect(scratchCanvases).toHaveLength(2);
      expect(scratchCanvases[1]!.width).toBe(0);
      expect(scratchCanvases[1]!.height).toBe(0);

      // 4) DOM fallback: scratch ctx omitting each individual required drawing primitive returns 0 cleanly
      for (const omitted of requiredPrimitives) {
        let lastScratch: { width: number; height: number } | null = null;
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: {
            createElement: () => {
              const rec = createMockCanvas2D();
              const raw = rec.ctx as unknown as Record<string, unknown>;
              delete raw[omitted];
              const c = {
                width: 0,
                height: 0,
                getContext: (kind: string) => (kind === '2d' ? raw : null),
              };
              lastScratch = c;
              return c;
            },
          },
        });
        let count = -1;
        expect(
          () => {
            count = prewarmCreatureRenderer(specs, [64]);
          },
          `fallback scratch ctx missing ${omitted}`,
        ).not.toThrow();
        expect(count, `fallback scratch ctx missing ${omitted}`).toBe(0);
        expect(lastScratch!.width, `fallback scratch missing ${omitted} width zeroed`).toBe(0);
        expect(lastScratch!.height, `fallback scratch missing ${omitted} height zeroed`).toBe(0);
      }
    } finally {
      disposeCreatureCaches();
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    }
  });

  it('14. [A9B-4] latches tryDrawWithSourceAtopFlash circuit breaker and releases 0x0 scratch on throwing ctx.drawImage (<= 5 offscreen bakes across 15 frames), preserving transient recovery and mixed-failure accumulation', () => {
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const flashSpec: CreatureRenderSpec = {
      speciesId: 'a9b_4_drawimage_flash',
      clan: 'corrode',
      element: 'water',
      facing: 'right',
      hitFlash: 0.8,
    };

    try {
      // 1) Permanently throwing ctx.drawImage across 15 hitFlash frames:
      //    must perform <= 5 offscreen bakes (no repeated double-rendering on frames 6..15),
      //    release every failed scratch canvas to 0x0, and recover after disposeCreatureCaches().
      disposeCreatureCaches();
      let createCalls = 0;
      let offscreenBakes = 0;
      const createdScratches: Array<{ width: number; height: number }> = [];
      const makeTrackedCreateElement = (returnNullCtx?: () => boolean) => () => {
        createCalls += 1;
        const scratchRec = createMockCanvas2D();
        const rawScratch = scratchRec.ctx as unknown as Record<string, unknown>;
        const origFillRect = rawScratch.fillRect as (x: number, y: number, w: number, h: number) => void;
        rawScratch.fillRect = (x: number, y: number, w: number, h: number) => {
          offscreenBakes += 1;
          origFillRect(x, y, w, h);
        };
        const canvas = {
          width: 0,
          height: 0,
          getContext: (kind: string) => {
            if (kind !== '2d') return null;
            if (returnNullCtx?.()) return null;
            return scratchRec.ctx;
          },
        };
        createdScratches.push(canvas);
        return canvas;
      };

      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: { createElement: makeTrackedCreateElement() },
      });

      for (let i = 0; i < 15; i += 1) {
        const badDest = createMockCanvas2D({ throwOnDrawImage: true });
        expect(() => drawCreature(badDest.ctx, flashSpec, 64, 64, 96, i * 0.1)).not.toThrow();
        expect(badDest.drawImages).toHaveLength(0);
        expect(badDest.paintOps.length).toBeGreaterThan(5);
        expect(badDest.getSaveDepth()).toBe(0);
      }

      expect(offscreenBakes, 'throwing drawImage must latch at <= 5 offscreen bakes across 15 frames').toBeLessThanOrEqual(5);
      expect(offscreenBakes, 'throwing drawImage should probe 5 times before latching').toBe(5);
      expect(createCalls, 'latched drawImage must not allocate beyond 5 probes').toBe(5);
      for (const c of createdScratches) {
        expect(c.width, 'failed flash scratch width released to 0').toBe(0);
        expect(c.height, 'failed flash scratch height released to 0').toBe(0);
      }

      // Healthy ctx while still latched: 0 extra allocations/bakes until disposeCreatureCaches()
      const stillLatchedDest = createMockCanvas2D();
      drawCreature(stillLatchedDest.ctx, flashSpec, 64, 64, 96, 1.6);
      expect(stillLatchedDest.drawImages).toHaveLength(0);
      expect(stillLatchedDest.paintOps.length).toBeGreaterThan(5);
      expect(offscreenBakes).toBe(5);
      expect(createCalls).toBe(5);

      // disposeCreatureCaches() clears the latch and restores source-atop flash
      disposeCreatureCaches();
      const recoveredAfterDispose = createMockCanvas2D();
      drawCreature(recoveredAfterDispose.ctx, flashSpec, 64, 64, 96, 1.7);
      expect(recoveredAfterDispose.drawImages).toHaveLength(1);
      expect(recoveredAfterDispose.getSaveDepth()).toBe(0);

      // 2) 4 transient ctx.drawImage throws followed by healthy frame 5 recover and reset failure counter
      disposeCreatureCaches();
      createCalls = 0;
      offscreenBakes = 0;
      createdScratches.length = 0;
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: { createElement: makeTrackedCreateElement() },
      });

      for (let i = 0; i < 4; i += 1) {
        const badDest = createMockCanvas2D({ throwOnDrawImage: true });
        drawCreature(badDest.ctx, flashSpec, 64, 64, 96, i * 0.1);
        expect(badDest.drawImages).toHaveLength(0);
        expect(badDest.paintOps.length).toBeGreaterThan(5);
      }
      expect(offscreenBakes).toBe(4);
      for (const c of createdScratches) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }

      const healthyFrame5 = createMockCanvas2D();
      drawCreature(healthyFrame5.ctx, flashSpec, 64, 64, 96, 0.5);
      expect(healthyFrame5.drawImages).toHaveLength(1);
      expect(healthyFrame5.getSaveDepth()).toBe(0);

      // Because frame 5 succeeded and reset the failure count, another 4 throwing frames + healthy frame 10 must also recover
      for (let i = 0; i < 4; i += 1) {
        const badDest = createMockCanvas2D({ throwOnDrawImage: true });
        drawCreature(badDest.ctx, flashSpec, 64, 64, 96, 0.6 + i * 0.1);
        expect(badDest.drawImages).toHaveLength(0);
      }
      const healthyFrame10 = createMockCanvas2D();
      drawCreature(healthyFrame10.ctx, flashSpec, 64, 64, 96, 1.0);
      expect(healthyFrame10.drawImages).toHaveLength(1);

      // 3) Mixed consecutive failures (4 null getContext + 1 drawImage throw = 5) must latch
      //    (proves resetFlashScratchInitFailures is NOT called before ctx.drawImage succeeds!)
      disposeCreatureCaches();
      createCalls = 0;
      offscreenBakes = 0;
      createdScratches.length = 0;
      let forceNullCtx = true;
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: { createElement: makeTrackedCreateElement(() => forceNullCtx) },
      });

      for (let i = 0; i < 4; i += 1) {
        drawCreature(createMockCanvas2D().ctx, flashSpec, 64, 64, 96, i * 0.1);
      }
      expect(createCalls).toBe(4);
      expect(offscreenBakes).toBe(0);

      // 5th consecutive failure: getContext succeeds and sCtx renders, then ctx.drawImage throws -> total 5 failures -> latched!
      forceNullCtx = false;
      const mixedThrowDest = createMockCanvas2D({ throwOnDrawImage: true });
      drawCreature(mixedThrowDest.ctx, flashSpec, 64, 64, 96, 0.5);
      expect(mixedThrowDest.drawImages).toHaveLength(0);
      expect(createCalls).toBe(5);
      expect(offscreenBakes).toBe(1);
      for (const c of createdScratches) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }

      // 6th call with healthy ctx must see latch active (0 new allocations or bakes)
      const afterMixedHealthy = createMockCanvas2D();
      drawCreature(afterMixedHealthy.ctx, flashSpec, 64, 64, 96, 0.6);
      expect(afterMixedHealthy.drawImages).toHaveLength(0);
      expect(createCalls).toBe(5);
      expect(offscreenBakes).toBe(1);
    } finally {
      disposeCreatureCaches();
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    }
  });

  it('15. [c721-P1-7] isolates single bad ctx drawImage failures (miss & hit) from healthy contexts', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    disposeCreatureCaches();

    // Part A: Single bad ctxA fails drawImage 6 times on misses -> latches ctxA after 5, healthy ctxB keeps caching & hitting
    let badMissDrawImageAttempts = 0;
    const badCtxA = createMockCanvas2D({
      throwOnDrawImage: true,
      onDrawImage: () => {
        badMissDrawImageAttempts += 1;
      },
    });
    const healthyCtxB = createMockCanvas2D();

    const startCanvasesA = activeOffscreenStub.canvases.length;
    for (let i = 0; i < 6; i += 1) {
      const spec: CreatureRenderSpec = {
        speciesId: `p1_7_single_bad_miss_${i}`,
        clan: 'seal',
        element: 'metal',
      };
      expect(() => drawCreature(badCtxA.ctx, spec, 64, 64, 48, 0)).not.toThrow();
      expect(badCtxA.paintOps.length).toBeGreaterThan(0);
      expect(badCtxA.drawImages.length).toBe(0);
      expect(badCtxA.getSaveDepth()).toBe(0);
    }
    // ctxA tried drawImage 5 times and latched on the 6th call (0 extra attempts or offscreen allocations)
    expect(badMissDrawImageAttempts).toBe(5);
    expect(activeOffscreenStub.canvases.length - startCanvasesA).toBe(5);
    for (let i = startCanvasesA; i < activeOffscreenStub.canvases.length; i += 1) {
      expect(activeOffscreenStub.canvases[i]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[i]!.height).toBe(0);
    }

    // Healthy ctxB must STILL use offscreen bitmap cache (miss -> hit) cleanly!
    const sharedSpec: CreatureRenderSpec = {
      speciesId: 'p1_7_healthy_ctxb',
      clan: 'echo',
      element: 'water',
    };
    drawCreature(healthyCtxB.ctx, sharedSpec, 64, 64, 48, 0);
    expect(healthyCtxB.drawImages.length).toBe(1);
    expect(healthyCtxB.paintOps.length).toBe(0);
    expect(getCreatureCacheStats().size).toBe(1);
    expect(getCreatureCacheStats().misses).toBe(1);

    healthyCtxB.reset();
    drawCreature(healthyCtxB.ctx, sharedSpec, 96, 96, 48, 0);
    expect(healthyCtxB.drawImages.length).toBe(1);
    expect(healthyCtxB.paintOps.length).toBe(0);
    expect(getCreatureCacheStats().hits).toBe(1);

    // Part B: Single bad ctxC fails drawImage 6 times on cache HITS -> latches ctxC after 5, healthy ctxB keeps hitting
    let badHitDrawImageAttempts = 0;
    const badCtxC = createMockCanvas2D({
      throwOnDrawImage: true,
      onDrawImage: () => {
        badHitDrawImageAttempts += 1;
      },
    });
    for (let i = 0; i < 6; i += 1) {
      badCtxC.reset();
      expect(() => drawCreature(badCtxC.ctx, sharedSpec, 64, 64, 48, 0)).not.toThrow();
      expect(badCtxC.paintOps.length).toBeGreaterThan(0);
      expect(badCtxC.drawImages.length).toBe(0);
      expect(badCtxC.getSaveDepth()).toBe(0);
    }
    expect(badHitDrawImageAttempts).toBe(5);

    // Healthy ctxB continues to hit cached bitmap
    healthyCtxB.reset();
    drawCreature(healthyCtxB.ctx, sharedSpec, 120, 120, 48, 0);
    expect(healthyCtxB.drawImages.length).toBe(1);
    expect(healthyCtxB.paintOps.length).toBe(0);
    expect(getCreatureCacheStats().hits).toBe(2);
  });

  it('16. [c721-P1-7] guards creature bitmap cache against re-entrant disposeCreatureCaches via creatureCacheEpoch across construct, offscreen render, miss/hit drawImage (ok & throw), and LRU eviction', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const spec: CreatureRenderSpec = {
      speciesId: 'p1_7_epoch_species',
      clan: 'ember',
      element: 'fire',
    };

    const expectEmptyStats = (label: string): void => {
      const stats = getCreatureCacheStats();
      expect(
        { size: stats.size, bytes: stats.bytes, hits: stats.hits, misses: stats.misses },
        label,
      ).toEqual({ size: 0, bytes: 0, hits: 0, misses: 0 });
    };

    // 1) Re-entrant disposeCreatureCaches() inside new OffscreenCanvas constructor
    disposeCreatureCaches();
    let disposedInCtor = false;
    activeOffscreenStub.setOnConstruct(() => {
      if (!disposedInCtor) {
        disposedInCtor = true;
        disposeCreatureCaches();
      }
    });
    const ctorStart = activeOffscreenStub.canvases.length;
    const recCtor = createMockCanvas2D();
    expect(() => drawCreature(recCtor.ctx, spec, 64, 64, 48, 0)).not.toThrow();
    activeOffscreenStub.setOnConstruct(undefined);
    expect(disposedInCtor).toBe(true);
    expectEmptyStats('after re-entrant dispose in new OffscreenCanvas');
    expect(activeOffscreenStub.canvases.length).toBe(ctorStart + 1);
    expect(activeOffscreenStub.canvases[ctorStart]!.width).toBe(0);
    expect(activeOffscreenStub.canvases[ctorStart]!.height).toBe(0);
    expect(recCtor.paintOps.length).toBeGreaterThan(0);
    expect(recCtor.getSaveDepth()).toBe(0);

    // 2) Re-entrant disposeCreatureCaches() during offscreen rendering (via getContext -> offCtx stroke)
    disposeCreatureCaches();
    let disposedInRender = false;
    activeOffscreenStub.setOnGetContext((canvas) => {
      const raw = canvas.ctxRecord.ctx as unknown as Record<string, unknown>;
      const origStroke = raw.stroke as () => void;
      raw.stroke = () => {
        if (!disposedInRender) {
          disposedInRender = true;
          disposeCreatureCaches();
        }
        origStroke();
      };
    });
    const renderStart = activeOffscreenStub.canvases.length;
    const recRender = createMockCanvas2D();
    expect(() => drawCreature(recRender.ctx, spec, 64, 64, 48, 0)).not.toThrow();
    activeOffscreenStub.setOnGetContext(undefined);
    expect(disposedInRender).toBe(true);
    expectEmptyStats('after re-entrant dispose during offscreen render');
    expect(activeOffscreenStub.canvases[renderStart]!.width).toBe(0);
    expect(activeOffscreenStub.canvases[renderStart]!.height).toBe(0);
    expect(recRender.paintOps.length).toBeGreaterThan(0);
    expect(recRender.getSaveDepth()).toBe(0);

    // 3) Re-entrant disposeCreatureCaches() inside miss ctx.drawImage (succeeds)
    disposeCreatureCaches();
    const missOkStart = activeOffscreenStub.canvases.length;
    const recMissOk = createMockCanvas2D({
      onDrawImage: () => {
        disposeCreatureCaches();
      },
    });
    expect(() => drawCreature(recMissOk.ctx, spec, 64, 64, 48, 0)).not.toThrow();
    expectEmptyStats('after re-entrant dispose in miss drawImage (ok)');
    expect(recMissOk.drawImages.length).toBe(1);
    expect(activeOffscreenStub.canvases[missOkStart]!.width).toBe(0);
    expect(activeOffscreenStub.canvases[missOkStart]!.height).toBe(0);

    // 4) Re-entrant disposeCreatureCaches() inside miss ctx.drawImage (throws) -> must NOT pollute new epoch breaker
    disposeCreatureCaches();
    for (let i = 0; i < 6; i += 1) {
      const throwStart = activeOffscreenStub.canvases.length;
      const recMissThrow = createMockCanvas2D({
        throwOnDrawImage: true,
        onDrawImage: () => {
          disposeCreatureCaches();
        },
      });
      expect(() =>
        drawCreature(recMissThrow.ctx, { ...spec, speciesId: `miss_throw_epoch_${i}` }, 64, 64, 48, 0),
      ).not.toThrow();
      expectEmptyStats(`after re-entrant dispose in miss drawImage throw #${i}`);
      expect(activeOffscreenStub.canvases[throwStart]!.width).toBe(0);
      expect(activeOffscreenStub.canvases[throwStart]!.height).toBe(0);
      expect(recMissThrow.paintOps.length).toBeGreaterThan(0);
    }
    // New epoch breaker must be completely clean (0 failures carried over)
    const freshAfterMissThrow = createMockCanvas2D();
    drawCreature(freshAfterMissThrow.ctx, spec, 64, 64, 48, 0);
    expect(freshAfterMissThrow.drawImages.length).toBe(1);
    expect(getCreatureCacheStats().size).toBe(1);

    // 5) Re-entrant disposeCreatureCaches() inside hit ctx.drawImage (succeeds)
    const recHitOk = createMockCanvas2D({
      onDrawImage: () => {
        disposeCreatureCaches();
      },
    });
    expect(() => drawCreature(recHitOk.ctx, spec, 64, 64, 48, 0)).not.toThrow();
    expect(recHitOk.drawImages.length).toBe(1);
    expectEmptyStats('after re-entrant dispose in hit drawImage (ok)');

    // 6) Re-entrant disposeCreatureCaches() inside hit ctx.drawImage (throws) -> must NOT poison ctx in new epoch
    const recHitThrowSameCtx = createMockCanvas2D({
      throwOnDrawImage: true,
      onDrawImage: () => {
        disposeCreatureCaches();
      },
    });
    for (let i = 0; i < 6; i += 1) {
      const seeder = createMockCanvas2D();
      drawCreature(seeder.ctx, spec, 64, 64, 48, 0);
      expect(getCreatureCacheStats().size).toBe(1);
      expect(() => drawCreature(recHitThrowSameCtx.ctx, spec, 64, 64, 48, 0)).not.toThrow();
      expectEmptyStats(`after re-entrant dispose in hit drawImage throw #${i}`);
    }
    // Because every throw happened in a disposed epoch, recHitThrowSameCtx was NOT latched in the new epoch;
    // verify by replacing drawImage with a working implementation on the same ctx object:
    const seeder2 = createMockCanvas2D();
    drawCreature(seeder2.ctx, spec, 64, 64, 48, 0);
    let recoveredBlits = 0;
    (recHitThrowSameCtx.ctx as unknown as Record<string, unknown>).drawImage = () => {
      recoveredBlits += 1;
    };
    drawCreature(recHitThrowSameCtx.ctx, spec, 64, 64, 48, 0);
    expect(recoveredBlits).toBe(1);
    expect(getCreatureCacheStats().hits).toBe(1);

    // 7) Re-entrant disposeCreatureCaches() inside LRU eviction releaseOffscreenCanvas
    disposeCreatureCaches();
    let evictedDisposed = false;
    activeOffscreenStub.setOnZeroDimensionsForNew(() => {
      if (!evictedDisposed) {
        evictedDisposed = true;
        disposeCreatureCaches();
      }
    });
    const lruCtx = createMockCanvas2D();
    // Seed 1st entry with the re-entrant onZeroDimension trap
    drawCreature(lruCtx.ctx, { ...spec, speciesId: 'lru_trap_0' }, 64, 64, 48, 0);
    activeOffscreenStub.setOnZeroDimensionsForNew(undefined);
    // Fill remaining MAX_CREATURE_CACHE_ENTRIES - 1 slots (size=32 keeps bytes well below MAX_CREATURE_CACHE_BYTES)
    for (let i = 1; i < MAX_CREATURE_CACHE_ENTRIES; i += 1) {
      drawCreature(lruCtx.ctx, { ...spec, speciesId: `lru_fill_${i}` }, 64, 64, 32, 0);
    }
    expect(getCreatureCacheStats().size).toBe(MAX_CREATURE_CACHE_ENTRIES);
    const evictTriggerIdx = activeOffscreenStub.canvases.length;
    // This draw evicts lru_trap_0 -> width=0 triggers disposeCreatureCaches() mid-eviction!
    drawCreature(lruCtx.ctx, { ...spec, speciesId: 'lru_overflow_trigger' }, 64, 64, 32, 0);
    expect(evictedDisposed).toBe(true);
    expectEmptyStats('after re-entrant dispose during LRU eviction');
    expect(activeOffscreenStub.canvases[evictTriggerIdx]!.width).toBe(0);
    expect(activeOffscreenStub.canvases[evictTriggerIdx]!.height).toBe(0);
  });

  it('17. [83ed20fe P1-1] prevents same-epoch reentrant same-key draws inside releaseOffscreenCanvas width=0 setter (LRU eviction & same-key overwrite) from double-counting bytes, leaking canvases, or evicting innocent entries', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    disposeCreatureCaches();

    // 1) Full-capacity (192) LRU eviction path: width=0 setter reentrantly draws the SAME key
    //    in the SAME epoch (NO disposeCreatureCaches()).
    const fillRec = createMockCanvas2D();
    for (let i = 0; i < MAX_CREATURE_CACHE_ENTRIES; i += 1) {
      drawCreature(
        fillRec.ctx,
        { speciesId: `p1_1_fill_${i}`, clan: 'corrode', element: 'water' },
        64,
        64,
        32,
        0,
      );
    }
    expect(getCreatureCacheStats().size).toBe(MAX_CREATURE_CACHE_ENTRIES);
    const oldestCanvas = activeOffscreenStub.canvases[0]!;
    const secondOldestCanvas = activeOffscreenStub.canvases[1]!;
    const entryBytes = oldestCanvas.width * oldestCanvas.height * 4;
    expect(entryBytes).toBeGreaterThan(0);

    const targetSpec: CreatureRenderSpec = {
      speciesId: 'p1_1_reentrant_target',
      clan: 'seal',
      element: 'metal',
    };
    let lruReentered = false;
    const innerLruRec = createMockCanvas2D();
    oldestCanvas.setOnZeroWidth(() => {
      if (!lruReentered) {
        lruReentered = true;
        drawCreature(innerLruRec.ctx, targetSpec, 64, 64, 32, 0);
      }
    });

    const outerCanvasIdx = activeOffscreenStub.canvases.length;
    const outerLruRec = createMockCanvas2D();
    drawCreature(outerLruRec.ctx, targetSpec, 64, 64, 32, 0);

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
    // Winning outer canvas and innocent second-oldest entry MUST remain live
    expect(outerCanvas.width).toBeGreaterThan(0);
    expect(outerCanvas.height).toBeGreaterThan(0);
    expect(secondOldestCanvas.width).toBeGreaterThan(0);
    expect(secondOldestCanvas.height).toBeGreaterThan(0);

    const liveCanvasesAfterLru = activeOffscreenStub.canvases.filter(
      (c) => c.width > 0 || c.height > 0,
    );
    const expectedLiveBytesAfterLru = liveCanvasesAfterLru.reduce(
      (sum, c) => sum + c.width * c.height * 4,
      0,
    );
    const statsAfterLru = getCreatureCacheStats();
    expect(statsAfterLru.size).toBeLessThanOrEqual(MAX_CREATURE_CACHE_ENTRIES);
    expect(statsAfterLru.size).toBe(liveCanvasesAfterLru.length);
    expect(statsAfterLru.bytes).toBe(expectedLiveBytesAfterLru);
    expect(statsAfterLru.bytes).toBe(statsAfterLru.size * entryBytes);
    expect(outerLruRec.drawImages.length).toBe(1);
    expect(innerLruRec.drawImages.length).toBe(1);
    expect(outerLruRec.getSaveDepth()).toBe(0);
    expect(innerLruRec.getSaveDepth()).toBe(0);

    // Cache hit serves winning outerCanvas
    const hitCheckRec = createMockCanvas2D();
    drawCreature(hitCheckRec.ctx, targetSpec, 64, 64, 32, 0);
    expect(hitCheckRec.drawImages.length).toBe(1);
    expect(hitCheckRec.drawImages[0]!.image).toBe(outerCanvas);

    // 2) Same-key overwrite path: outer drawImage reentrantly inserts inner1 for same key,
    //    then inner1.width=0 setter reentrantly inserts inner2 for same key (still same epoch).
    disposeCreatureCaches();
    const overwriteSpec: CreatureRenderSpec = {
      speciesId: 'p1_1_same_key_overwrite',
      clan: 'echo',
      element: 'wood',
    };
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
          drawCreature(innerRec1.ctx, overwriteSpec, 64, 64, 32, 0);
          const inner1Canvas = activeOffscreenStub!.canvases[inner1Idx]!;
          inner1Canvas.setOnZeroWidth(() => {
            if (!secondReentered) {
              secondReentered = true;
              drawCreature(innerRec2.ctx, overwriteSpec, 64, 64, 32, 0);
            }
          });
        }
      },
    });
    drawCreature(outerOverwriteRec.ctx, overwriteSpec, 64, 64, 32, 0);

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
    const statsAfterOverwrite = getCreatureCacheStats();
    expect(liveCanvasesAfterOverwrite.length).toBe(1);
    expect(statsAfterOverwrite.size).toBe(1);
    expect(statsAfterOverwrite.bytes).toBe(expectedOverwriteBytes);
    expect(outerOverwriteRec.getSaveDepth()).toBe(0);

    // Final dispose zeroes every allocated canvas with zero leaks
    disposeCreatureCaches();
    for (const c of activeOffscreenStub.canvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it('18. [83ed20fe P2-1] preserves animation cache bucket precision at timeSec=1e16/1e20 (mod 3 === 1) and avoids drawEmberSpark large-time phase collapse', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    disposeCreatureCaches();

    const spec: CreatureRenderSpec = {
      speciesId: 'p2_1_anim_mod_precision',
      clan: 'ember',
      element: 'fire',
    };

    // Seed bucket for timeSec = 0 (mod 3 === 0 -> bucket 0) and timeSec = 1 (mod 3 === 1 -> bucket 4)
    const rec0 = createMockCanvas2D();
    drawCreature(rec0.ctx, spec, 64, 64, 32, 0);
    const canvasT0 = rec0.drawImages[0]!.image;

    const rec1 = createMockCanvas2D();
    drawCreature(rec1.ctx, spec, 64, 64, 32, 1);
    const canvasT1 = rec1.drawImages[0]!.image;
    expect(canvasT1).not.toBe(canvasT0);
    expect(getCreatureCacheStats().size).toBe(2);
    const hitsBefore = getCreatureCacheStats().hits;
    const missesBefore = getCreatureCacheStats().misses;

    // Mathematically 1e16 % 3 === 1 and 1e20 % 3 === 1 -> MUST hit canvasT1 (NOT canvasT0 or a bogus bucket)
    for (const hugeTime of [1e16, 1e20] as const) {
      const recHuge = createMockCanvas2D();
      drawCreature(recHuge.ctx, spec, 64, 64, 32, hugeTime);
      expect(recHuge.drawImages.length, `timeSec=${hugeTime} cached blit`).toBe(1);
      expect(recHuge.drawImages[0]!.image, `timeSec=${hugeTime} must not collide with t=0`).not.toBe(
        canvasT0,
      );
      expect(recHuge.drawImages[0]!.image, `timeSec=${hugeTime} must hit t=1 bucket`).toBe(canvasT1);
    }
    expect(getCreatureCacheStats().size).toBe(2);
    expect(getCreatureCacheStats().misses).toBe(missesBefore);
    expect(getCreatureCacheStats().hits).toBe(hitsBefore + 2);

    // drawEmberSpark large-time phase preservation: at timeSec=1e16, (1e16 * 0.38) % 1 === 0,
    // so phaseOffsets 0.38 & 0.62 must yield alpha = 0.32 + 0.68 * sin(0.38 * PI) ≈ 0.9522 instead of collapsing to 1.0
    const emberRec = createMockCanvas2D();
    drawCreature(
      emberRec.ctx,
      { speciesId: 'ember_candle', clan: 'ember', element: 'fire' },
      64,
      64,
      128,
      1e16,
    );
    const expectedSparkAlpha = 0.32 + 0.68 * Math.sin(0.38 * Math.PI);
    const hasUncollapsedSparkAlpha = emberRec.paintEvents.some(
      (ev) => Math.abs(ev.globalAlpha - expectedSparkAlpha) < 1e-4,
    );
    expect(
      hasUncollapsedSparkAlpha,
      'ember sparks at timeSec=1e16 must preserve distinct phaseOffset alpha (~0.9522) instead of collapsing to 1.0',
    ).toBe(true);
  });

  it('19. [83ed20fe P2-3] preserves SCRATCH_ELEMENT_EMBLEM_OPTS.bypassCache across nested prewarmCreatureRenderer calls', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    disposeCreatureCaches();
    disposeEmblemCaches();

    const spec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
    };

    // 1) Nested targetCtx prewarm inside outer targetCtx.fill callback
    const outerRec = createMockCanvas2D();
    const innerRec = createMockCanvas2D();
    let nestedCalled = false;
    const origOuterFill = outerRec.ctx.fill;
    (outerRec.ctx as unknown as Record<string, unknown>).fill = () => {
      if (!nestedCalled) {
        nestedCalled = true;
        prewarmCreatureRenderer([spec], [96], innerRec.ctx);
      }
      Reflect.apply(origOuterFill, outerRec.ctx, []);
    };

    const warmed = prewarmCreatureRenderer([spec], [96, 128], outerRec.ctx);
    expect(nestedCalled).toBe(true);
    expect(warmed).toBe(2);
    expect(outerRec.getSaveDepth()).toBe(0);
    expect(innerRec.getSaveDepth()).toBe(0);
    expect(
      getEmblemCacheStats().size,
      'outer 128px prewarm after nested prewarm must keep bypassCache=true (0 emblem cache entries)',
    ).toBe(0);

    // 2) Nested fallback prewarm (no targetCtx) inside outer targetCtx.fill callback
    const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
      const fallbackRec = createMockCanvas2D();
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement: () => ({
            width: 0,
            height: 0,
            getContext: (k: string) => (k === '2d' ? fallbackRec.ctx : null),
          }),
        },
      });
      disposeEmblemCaches();
      const outerRec2 = createMockCanvas2D();
      let nestedFallbackCalled = false;
      const origFill2 = outerRec2.ctx.fill;
      (outerRec2.ctx as unknown as Record<string, unknown>).fill = () => {
        if (!nestedFallbackCalled) {
          nestedFallbackCalled = true;
          prewarmCreatureRenderer([spec], [96]);
        }
        Reflect.apply(origFill2, outerRec2.ctx, []);
      };

      prewarmCreatureRenderer([spec], [96, 128], outerRec2.ctx);
      expect(nestedFallbackCalled).toBe(true);
      expect(outerRec2.getSaveDepth()).toBe(0);
      expect(
        getEmblemCacheStats().size,
        'outer 128px prewarm after nested fallback prewarm must keep bypassCache=true',
      ).toBe(0);
    } finally {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    }

    // 3) After outer prewarm exits, bypassCache is cleanly restored to false so normal large draw caches emblems
    const normalRec = createMockCanvas2D();
    drawCreature(normalRec.ctx, spec, 64, 64, 128, 0);
    expect(getEmblemCacheStats().size).toBeGreaterThan(0);
  });

  it('20. [ce2d837b C-6] compacts buildCreatureAffixKey to visual (role, hash%17) metadata, deduplicating >128-char visually identical affixes', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    disposeCreatureCaches();

    const rec = createMockCanvas2D();
    const prefix = 'x'.repeat(20_000);
    const baseSpec: CreatureRenderSpec = {
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
    };

    drawCreature(rec.ctx, { ...baseSpec, affixes: [`${prefix}a`] }, 32, 32, 64, 0);
    drawCreature(rec.ctx, { ...baseSpec, affixes: [`${prefix}b`] }, 32, 32, 64, 0);

    const stats = getCreatureCacheStats();
    expect(stats.size).toBe(1);
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(rec.drawImages.length).toBe(2);
    expect(rec.drawImages[1]!.image).toBe(rec.drawImages[0]!.image);
  });

  it('21. [107fdd92 P2] keys bitmap cache by clamped renderSize so clamped boundary pairs (0.1/0.4, 40.1/40.4, 63.6/63.9) share one OffscreenCanvas without duplicate allocation', () => {
    activeOffscreenStub = installOffscreenCanvasStub();
    const spec: CreatureRenderSpec = {
      speciesId: 'p2_clamped_render_size_key',
      clan: 'corrode',
      element: 'water',
    };

    const clampedPairs: ReadonlyArray<{
      readonly label: string;
      readonly sizeA: number;
      readonly sizeB: number;
    }> = [
      { label: '0.1 vs 0.4 -> renderSize=0.5', sizeA: 0.1, sizeB: 0.4 },
      { label: '40.1 vs 40.4 -> renderSize=40.5', sizeA: 40.1, sizeB: 40.4 },
      { label: '63.6 vs 63.9 -> renderSize=63.5', sizeA: 63.6, sizeB: 63.9 },
    ];

    for (const { label, sizeA, sizeB } of clampedPairs) {
      disposeCreatureCaches();
      const rec = createMockCanvas2D();
      drawCreature(rec.ctx, spec, 64, 64, sizeA, 0);
      drawCreature(rec.ctx, spec, 64, 64, sizeB, 0);

      const stats = getCreatureCacheStats();
      expect(stats.misses, `${label}: misses must be 1`).toBe(1);
      expect(stats.hits, `${label}: hits must be 1`).toBe(1);
      expect(stats.size, `${label}: cache size must be 1`).toBe(1);
      expect(rec.drawImages.length, `${label}: both draws must blit cached bitmap`).toBe(2);
      expect(rec.drawImages[1]!.image, `${label}: both draws must share identical OffscreenCanvas`).toBe(
        rec.drawImages[0]!.image,
      );
    }

    // Distinct LOD boundary pairs (40.0 vs 40.1, 63.9 vs 64.0) MUST remain strictly distinct cache entries
    for (const [sLo, sHi] of [
      [40.0, 40.1],
      [63.9, 64.0],
    ] as const) {
      disposeCreatureCaches();
      const rec = createMockCanvas2D();
      drawCreature(rec.ctx, spec, 64, 64, sLo, 0);
      drawCreature(rec.ctx, spec, 64, 64, sHi, 0);
      const stats = getCreatureCacheStats();
      expect(stats.misses, `${sLo} vs ${sHi}: distinct LOD tiers must miss twice`).toBe(2);
      expect(stats.hits, `${sLo} vs ${sHi}: distinct LOD tiers must have 0 hits`).toBe(0);
      expect(stats.size, `${sLo} vs ${sHi}: cache size must be 2`).toBe(2);
      expect(rec.drawImages[1]!.image).not.toBe(rec.drawImages[0]!.image);
    }
  });
});
