import { afterEach, describe, expect, it, vi } from 'vitest';

import { TILE_METRICS, VIEWPORT, hashVisualSeed } from '../src/render/coords';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

interface RecordedDrawImage {
  readonly img: unknown;
  readonly argCount: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw?: number;
  readonly dh?: number;
  readonly alpha: number;
  readonly compositeOp: string;
}

interface RecordedOp {
  readonly op: string;
  readonly compositeOp: string;
  readonly alpha: number;
}

interface ContextRequest {
  readonly type: string;
  readonly hasOptions: boolean;
  readonly options: unknown;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly drawImages: RecordedDrawImage[];
  readonly preRestoreAlphas: number[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    drawImage: number;
    fillRect: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createSpyCtx(opts?: {
  readonly throwOnDrawImageAt?: number;
}): SpyCtxHandle {
  const ops: RecordedOp[] = [];
  const drawImages: RecordedDrawImage[] = [];
  const preRestoreAlphas: number[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    drawImage: 0,
    fillRect: 0,
  };
  let saveDepth = 0;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;

  interface StateFrame {
    globalAlpha: number;
    globalCompositeOperation: string;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
  }
  const stack: StateFrame[] = [];

  const ctx = {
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
    lineCap: 'butt',
    lineJoin: 'miter',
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
      });
      ops.push({ op: 'save', compositeOp: globalCompositeOperation, alpha: globalAlpha });
    },
    restore() {
      preRestoreAlphas.push(globalAlpha);
      counts.restore += 1;
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
      }
      ops.push({ op: 'restore', compositeOp: globalCompositeOperation, alpha: globalAlpha });
    },
    beginPath() {
      ops.push({ op: 'beginPath', compositeOp: globalCompositeOperation, alpha: globalAlpha });
    },
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    roundRect() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    resetTransform() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {
      counts.fillRect += 1;
    },
    strokeRect() {},
    fill() {},
    stroke() {},
    clip() {
      counts.clip += 1;
      ops.push({ op: 'clip', compositeOp: globalCompositeOperation, alpha: globalAlpha });
    },
    fillText() {},
    strokeText() {},
    measureText(text: string): TextMetrics {
      return { width: text.length * 7.2 } as TextMetrics;
    },
    drawImage(img: unknown, dx: number, dy: number, dw?: number, dh?: number) {
      counts.drawImage += 1;
      if (opts?.throwOnDrawImageAt !== undefined && counts.drawImage === opts.throwOnDrawImageAt) {
        throw new Error(`injected drawImage failure #${counts.drawImage}`);
      }
      const argCount = arguments.length;
      drawImages.push({
        img,
        argCount,
        dx,
        dy,
        ...(dw !== undefined ? { dw } : {}),
        ...(dh !== undefined ? { dh } : {}),
        alpha: globalAlpha,
        compositeOp: globalCompositeOperation,
      });
      ops.push({ op: 'drawImage', compositeOp: globalCompositeOperation, alpha: globalAlpha });
    },
    createLinearGradient() {
      return { addColorStop() {} } as unknown as CanvasGradient;
    },
    createRadialGradient() {
      ops.push({ op: 'radialGrad', compositeOp: globalCompositeOperation, alpha: globalAlpha });
      return { addColorStop() {} } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    drawImages,
    preRestoreAlphas,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      ops.length = 0;
      drawImages.length = 0;
      preRestoreAlphas.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.drawImage = 0;
      counts.fillRect = 0;
    },
  };
}

interface FakeCanvas {
  width: number;
  height: number;
  maxWidth: number;
  maxHeight: number;
  readonly contextRequests: ContextRequest[];
  readonly ctxHandle: SpyCtxHandle;
  opaqueResultMode: 'normal' | 'null' | 'undefined' | 'throw' | 'always-null';
  getContext(type: string, options?: unknown): CanvasRenderingContext2D | null | undefined;
}

interface SpyDomHandle {
  readonly canvases: FakeCanvas[];
  readonly findStaticCanvas: () => FakeCanvas | undefined;
  readonly findVignetteCanvas: () => FakeCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(initialMode: FakeCanvas['opaqueResultMode'] = 'normal'): SpyDomHandle {
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: FakeCanvas[] = [];

  const createFakeCanvas = (): FakeCanvas => {
    let w = 0;
    let h = 0;
    const ctxHandle = createSpyCtx();
    const contextRequests: ContextRequest[] = [];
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
      contextRequests,
      ctxHandle,
      opaqueResultMode: initialMode,
      getContext(type: string, options?: unknown) {
        const hasOptions = arguments.length >= 2;
        contextRequests.push({ type, hasOptions, options });
        if (type !== '2d') return null;
        if (canvas.opaqueResultMode === 'throw') {
          throw new Error('simulated staticCanvas getContext failure');
        }
        if (canvas.opaqueResultMode === 'always-null') {
          return null;
        }
        const wantsOpaque =
          hasOptions &&
          typeof options === 'object' &&
          options !== null &&
          (options as { readonly alpha?: unknown }).alpha === false;
        if (wantsOpaque) {
          if (canvas.opaqueResultMode === 'null') return null;
          if (canvas.opaqueResultMode === 'undefined') return undefined;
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
        if (tag === 'canvas') {
          return createFakeCanvas();
        }
        return {};
      },
    },
  });

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.maxWidth > VIEWPORT.width && c.maxHeight > VIEWPORT.height),
    findVignetteCanvas: () =>
      canvases.find((c) => c.maxWidth === VIEWPORT.width && c.maxHeight === VIEWPORT.height),
    restore() {
      if (savedDoc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function buildCompactRoomView(opts?: {
  readonly floor?: 1 | 2 | 3 | 4 | 5;
  readonly lanternCoords?: readonly (readonly [number, number])[];
  readonly patrolLanterns?: readonly { readonly x: number; readonly y: number; readonly lightRadius: number }[];
  readonly playerX?: number;
  readonly playerY?: number;
}): DungeonRenderView {
  const width = 9;
  const height = 7;
  const lanternSet = new Set((opts?.lanternCoords ?? []).map(([x, y]) => `${x},${y}`));
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      cells.push({
        x,
        y,
        walkable: !isWall,
        fog: 'visible',
        marker: 'none',
        hasLantern: lanternSet.has(`${x},${y}`),
      });
    }
  }
  return {
    floor: opts?.floor ?? 1,
    width,
    height,
    playerX: opts?.playerX ?? 4,
    playerY: opts?.playerY ?? 3,
    cells,
    ...(opts?.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
  };
}

function lanternVisualPhase(x: number, y: number): number {
  const h = hashVisualSeed(`lantern:${x}:${y}`);
  return (h % 6283) / 1000;
}

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('Tiles staticCanvas opaque { alpha: false } backing & fallback safety', () => {
  it('requests getContext("2d", { alpha: false }) on staticCanvas while preserving vignette alpha/size and 3-arg drawImage', () => {
    activeDom = installSpyDom('normal');
    const stage = createSpyCtx();
    const view = buildCompactRoomView({ lanternCoords: [[2, 2]] });

    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25);

    expect(stage.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    // staticCanvas must request opaque { alpha: false }
    expect(staticCanvas?.contextRequests.length).toBeGreaterThanOrEqual(1);
    expect(staticCanvas?.contextRequests[0]).toEqual({
      type: '2d',
      hasOptions: true,
      options: { alpha: false },
    });

    // Vignette canvas keeps exact viewport dimensions and alpha-bearing context
    expect(vignetteCanvas?.width).toBe(VIEWPORT.width);
    expect(vignetteCanvas?.height).toBe(VIEWPORT.height);
    expect(
      vignetteCanvas?.contextRequests.some(
        (r) =>
          r.hasOptions &&
          typeof r.options === 'object' &&
          r.options !== null &&
          (r.options as { readonly alpha?: unknown }).alpha === false,
      ),
    ).toBe(false);

    // Static backing blit MUST remain 3-arg drawImage(staticCanvas, dx, dy)
    const staticBlits = stage.drawImages.filter((call) => call.img === staticCanvas);
    expect(staticBlits).toHaveLength(1);
    expect(staticBlits[0]?.argCount).toBe(3);
  });

  it('falls back cleanly to getContext("2d") when getContext("2d", { alpha: false }) returns null or undefined', () => {
    for (const mode of ['null', 'undefined'] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom(mode);
      const stage = createSpyCtx();
      const view = buildCompactRoomView({ lanternCoords: [[2, 2]] });

      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.25);

      expect(stage.getSaveDepth()).toBe(0);
      const staticCanvas = activeDom.findStaticCanvas();
      expect(staticCanvas, `mode=${mode}: staticCanvas allocated`).toBeDefined();
      expect(staticCanvas?.width).toBeGreaterThan(VIEWPORT.width);
      expect(staticCanvas?.height).toBeGreaterThan(VIEWPORT.height);
      expect(staticCanvas?.contextRequests).toEqual([
        { type: '2d', hasOptions: true, options: { alpha: false } },
        { type: '2d', hasOptions: false, options: undefined },
      ]);
      const staticBlits = stage.drawImages.filter((call) => call.img === staticCanvas);
      expect(staticBlits, `mode=${mode}: staticCanvas blitted cleanly`).toHaveLength(1);
      expect(staticBlits[0]?.argCount).toBe(3);
    }
  });

  it('stays fault-safe and zeroes staticCanvas when getContext throws or both opaque and fallback return null', () => {
    activeDom = installSpyDom('throw');
    const stage = createSpyCtx();
    const view = buildCompactRoomView();

    expect(() =>
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.1),
    ).toThrow('simulated staticCanvas getContext failure');
    expect(stage.getSaveDepth()).toBe(0);
    expect(activeDom.canvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // Null on both opaque and fallback -> zeroes staticCanvas and renders directly without throwing
    disposeTileCaches();
    activeDom.restore();
    activeDom = installSpyDom('always-null');
    stage.reset();
    expect(() =>
      drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.2),
    ).not.toThrow();
    expect(stage.getSaveDepth()).toBe(0);
    expect(activeDom.canvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });
});

describe('drawLightPoolsForClip AABB culling & lazy clip skipping', () => {
  it('skips save/clip/lighter/drawImage entirely when all lights are strictly outside a clip bucket AABB', () => {
    activeDom = installSpyDom('normal');
    const width = 32;
    const height = 16;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x === 16 && y === 8) {
          cells.push({ x, y, walkable: true, fog: 'visible', marker: 'none', hasLantern: true });
        } else if (x === 26 && y === 8) {
          // Single visible wall 10 tiles (480px) east of center — strictly outside ~140px light radius
          cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
        } else {
          cells.push({ x, y, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false });
        }
      }
    }
    const view: DungeonRenderView = {
      floor: 1,
      width,
      height,
      playerX: 16,
      playerY: 8,
      cells,
    };

    const stage = createSpyCtx();
    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
      cameraX: 16,
      cameraY: 8,
    });
    expect(stage.getSaveDepth()).toBe(0);

    // Only walkable Pass 3 should enter 'lighter' (wall at x=26 is 480px away -> 0 wall clip/drawImage!)
    const lighterDraws = stage.drawImages.filter((d) => d.compositeOp === 'lighter');
    expect(lighterDraws).toHaveLength(2); // lantern(16,8) + player(16,8) on walkable only; 0 on wall!
    // Verify none of the lighter draws used wall 0.34x intensity scale (min walkable alpha >= 0.12)
    for (const draw of lighterDraws) {
      expect(draw.alpha).toBeGreaterThan(0.1);
    }

    // Count how many clip() calls occurred after Pass 2b sconce clip:
    // viewport clip (1) + Pass 2b sconce clip (1) + Pass 3 walkable clip (1) = 3 total clips (wall clip skipped!)
    expect(stage.counts.clip).toBe(3);
  });

  it('culls out-of-AABB lanterns while rendering in-AABB lanterns with pixel-identical geometry & alpha', () => {
    activeDom = installSpyDom('normal');
    const width = 32;
    const height = 16;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x === 24 && y === 8) {
          // Visible walkable lantern on far east
          cells.push({ x, y, walkable: true, fog: 'visible', marker: 'none', hasLantern: true });
        } else if (x === 6 && y === 8) {
          // Visible wall lantern on far west (18 tiles = 864px away from (24,8))
          cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: true });
        } else {
          cells.push({ x, y, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false });
        }
      }
    }
    const view: DungeonRenderView = {
      floor: 1,
      width,
      height,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
    };

    const t = 0.75;
    const stage = createSpyCtx();
    stage.ctx.globalAlpha = 0.8;
    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, t, {
      skipPlayerToken: true,
      cameraX: 16,
      cameraY: 8,
    });
    expect(stage.getSaveDepth()).toBe(0);
    expect(stage.ctx.globalAlpha).toBeCloseTo(0.8, 6);

    const lighterDraws = stage.drawImages.filter((d) => d.compositeOp === 'lighter');
    // Walkable bucket draws ONLY east lantern (24,8); wall bucket draws ONLY west lantern (6,8) -> 2 total (not 4!)
    expect(lighterDraws).toHaveLength(2);

    const tileSize = 48;
    const originX = Math.round(VIEWPORT.width * 0.5 - 16.5 * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - 8.5 * tileSize);

    // Expected walkable pool from lantern at (24,8) (walkable anchor = (0.84, 0.17))
    const eastTx = originX + 24 * tileSize;
    const eastTy = originY + 8 * tileSize;
    const eastCx = eastTx + tileSize * 0.84;
    const eastCy = eastTy + tileSize * 0.17;
    const eastBreath = Math.sin(t * 2.4 + lanternVisualPhase(24, 8));
    const eastR = tileSize * TILE_METRICS.lanternRadiusTiles * (0.96 + 0.04 * eastBreath);
    const eastAlpha = 0.8 * (0.145 + 0.024 * eastBreath) * 1.0;

    expect(lighterDraws[0]?.dx).toBeCloseTo(eastCx - eastR, 6);
    expect(lighterDraws[0]?.dy).toBeCloseTo(eastCy - eastR, 6);
    expect(lighterDraws[0]?.dw).toBeCloseTo(eastR * 2, 6);
    expect(lighterDraws[0]?.dh).toBeCloseTo(eastR * 2, 6);
    expect(lighterDraws[0]?.alpha).toBeCloseTo(eastAlpha, 6);

    // Expected wall pool from lantern at (6,8) (wall anchor = (0.5, 0.66))
    const westTx = originX + 6 * tileSize;
    const westTy = originY + 8 * tileSize;
    const westCx = westTx + tileSize * 0.5;
    const westCy = westTy + tileSize * 0.66;
    const westBreath = Math.sin(t * 2.4 + lanternVisualPhase(6, 8));
    const westR = tileSize * TILE_METRICS.lanternRadiusTiles * (0.96 + 0.04 * westBreath);
    const westAlpha = 0.8 * (0.145 + 0.024 * westBreath) * 0.34;

    expect(lighterDraws[1]?.dx).toBeCloseTo(westCx - westR, 6);
    expect(lighterDraws[1]?.dy).toBeCloseTo(westCy - westR, 6);
    expect(lighterDraws[1]?.dw).toBeCloseTo(westR * 2, 6);
    expect(lighterDraws[1]?.dh).toBeCloseTo(westR * 2, 6);
    expect(lighterDraws[1]?.alpha).toBeCloseTo(westAlpha, 6);
  });
});

describe('drawLanternLightPool sprite fast path: zero inner save/restore & exception-safe alpha', () => {
  it('uses 0 inner ctx.save()/ctx.restore() calls on sprite path across many lanterns while preserving exact geometry & alpha', () => {
    activeDom = installSpyDom('normal');
    const view = buildCompactRoomView({
      floor: 3,
      lanternCoords: [
        [1, 1],
        [3, 1],
        [5, 1],
        [7, 1],
        [2, 5],
        [6, 5],
      ],
      patrolLanterns: [
        { x: 3, y: 3, lightRadius: 3 },
        { x: 5, y: 4, lightRadius: 3 },
      ],
      playerX: 4,
      playerY: 3,
    });

    const stage = createSpyCtx();
    // Warm up static cache first
    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });

    // Steady-state frame with custom caller globalAlpha
    stage.reset();
    stage.ctx.globalAlpha = 0.73;
    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.6, {
      skipPlayerToken: true,
    });

    expect(stage.getSaveDepth()).toBe(0);
    expect(stage.ctx.globalAlpha).toBeCloseTo(0.73, 6);

    // 6 sconces + 2 patrol lanterns + 1 player = 9 lights x 2 clips (walkable + wall) = 18 lighter sprite draws
    const lighterDraws = stage.drawImages.filter((d) => d.compositeOp === 'lighter');
    expect(lighterDraws).toHaveLength(18);
    for (const draw of lighterDraws) {
      expect(draw.argCount).toBe(5);
      expect(draw.dw).toBeGreaterThan(0);
      expect(draw.dh).toBeGreaterThan(0);
      expect(draw.alpha).toBeGreaterThan(0);
      expect(draw.alpha).toBeLessThan(0.73);
    }

    // ZERO save or restore ops while globalCompositeOperation === 'lighter'
    const innerLighterSaves = stage.ops.filter(
      (o) => o.op === 'save' && o.compositeOp === 'lighter',
    );
    const innerLighterRestores = stage.ops.filter(
      (o) => o.op === 'restore' && o.compositeOp === 'lighter',
    );
    expect(innerLighterSaves).toHaveLength(0);
    expect(innerLighterRestores).toHaveLength(0);
  });

  it('restores ctx.globalAlpha cleanly when ctx.drawImage throws inside drawLanternLightPool sprite path', () => {
    activeDom = installSpyDom('normal');

    // 1. Throw during Pass 3 drawLightPoolsForClip -> drawLanternLightPool sprite drawImage
    const viewNoSconce = buildCompactRoomView({ playerX: 4, playerY: 3 });
    const stageWarm = createSpyCtx();
    drawDungeonViewport(stageWarm.ctx, viewNoSconce, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });

    // On cache hit, drawImage #1 is static blit, drawImage #2 is Pass 3 player light pool sprite
    const stageThrow = createSpyCtx({ throwOnDrawImageAt: 2 });
    stageThrow.ctx.globalAlpha = 0.64;
    expect(() =>
      drawDungeonViewport(stageThrow.ctx, viewNoSconce, VIEWPORT.width, VIEWPORT.height, 0.25, {
        skipPlayerToken: true,
      }),
    ).toThrow('injected drawImage failure #2');
    expect(stageThrow.getSaveDepth()).toBe(0);
    expect(stageThrow.ctx.globalAlpha).toBeCloseTo(0.64, 6);
    // drawLanternLightPool's own finally block must have restored globalAlpha BEFORE drawLightPoolsForClip's restore() ran
    expect(stageThrow.preRestoreAlphas.length).toBeGreaterThanOrEqual(2);
    expect(stageThrow.preRestoreAlphas[0]).toBeCloseTo(0.64, 6);

    // 2. Throw during standalone drawDungeonTile -> drawLanternSconce -> drawLanternLightPool sprite drawImage
    const tileThrow = createSpyCtx({ throwOnDrawImageAt: 1 });
    tileThrow.ctx.globalAlpha = 0.64;
    expect(() =>
      drawDungeonTile(
        tileThrow.ctx,
        { floor: 2, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        0.5,
      ),
    ).toThrow('injected drawImage failure #1');
    expect(tileThrow.getSaveDepth()).toBe(0);
    expect(tileThrow.ctx.globalAlpha).toBeCloseTo(0.64, 6);
    expect(tileThrow.preRestoreAlphas).toHaveLength(1);
    expect(tileThrow.preRestoreAlphas[0]).toBeCloseTo(0.64, 6);
  });

  it('keeps zero Map.prototype.set alpha cache churn on steady-state dynamic sconces, seals, and player token', () => {
    activeDom = installSpyDom('normal');
    const stage = createSpyCtx();
    const view = buildCompactRoomView({ floor: 2, lanternCoords: [[2, 2], [6, 4]] });
    // Warm up caches
    drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, 0);
    drawPlayerToken(stage.ctx, 120, 120, 48, 0);

    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let i = 1; i <= 10; i += 1) {
        drawDungeonViewport(stage.ctx, view, VIEWPORT.width, VIEWPORT.height, i * 0.17);
        drawPlayerToken(stage.ctx, 120, 120, 48, i * 0.17);
      }
      expect(setSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
  });

  it('[Audit-E1] falls back to inline radial gradient with zero leaked 128x128 canvases when getLanternGlowSprite hits null/throwing DOM or restricted zeroing proxies', () => {
    activeDom = installSpyDom('normal');
    const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeCanvas | null };
    const origCreateElement = doc.createElement;

    // 1. Throwing getContext('2d') on glow sprite -> fallback inline radial gradient, failed 128x128 sprite zeroed
    let injectedSprite: FakeCanvas | null = null;
    doc.createElement = (tag: string) => {
      const c = origCreateElement(tag);
      if (tag === 'canvas' && c !== null && injectedSprite === null) {
        injectedSprite = c;
        c.opaqueResultMode = 'throw';
      }
      return c;
    };
    const tileCtx1 = createSpyCtx();
    expect(() =>
      drawDungeonTile(
        tileCtx1.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        0.25,
      ),
    ).not.toThrow();
    doc.createElement = origCreateElement;
    expect(injectedSprite).not.toBeNull();
    expect(injectedSprite!.width).toBe(0);
    expect(injectedSprite!.height).toBe(0);
    expect(tileCtx1.ops.some((o) => o.op === 'drawImage')).toBe(false);
    expect(tileCtx1.ops.some((o) => o.op === 'radialGrad')).toBe(true);
    expect(tileCtx1.getSaveDepth()).toBe(0);

    // 2. Throwing createRadialGradient during glow sprite bake -> zeroed, NOT cached, inline fallback used
    disposeTileCaches();
    let failedBakeSprite: FakeCanvas | null = null;
    doc.createElement = (tag: string) => {
      const c = origCreateElement(tag);
      if (tag === 'canvas' && c !== null && failedBakeSprite === null) {
        failedBakeSprite = c;
        c.ctxHandle.ctx.createRadialGradient = (() => {
          throw new Error('simulated glow sprite radialGradient failure');
        }) as CanvasRenderingContext2D['createRadialGradient'];
      }
      return c;
    };
    const tileCtx2 = createSpyCtx();
    expect(() =>
      drawDungeonTile(
        tileCtx2.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        0.5,
      ),
    ).not.toThrow();
    doc.createElement = origCreateElement;
    expect(failedBakeSprite).not.toBeNull();
    expect(failedBakeSprite!.width).toBe(0);
    expect(failedBakeSprite!.height).toBe(0);
    expect(tileCtx2.ops.some((o) => o.op === 'drawImage')).toBe(false);
    expect(tileCtx2.ops.some((o) => o.op === 'radialGrad')).toBe(true);

    // 3. document.createElement returning null -> clean inline fallback (no TypeError)
    disposeTileCaches();
    doc.createElement = () => null;
    const tileCtx3 = createSpyCtx();
    expect(() =>
      drawDungeonTile(
        tileCtx3.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        0.75,
      ),
    ).not.toThrow();
    doc.createElement = origCreateElement;
    expect(tileCtx3.ops.some((o) => o.op === 'radialGrad')).toBe(true);

    // 4. Null 2D context + throwing width=0 setter on restricted canvas proxy -> absorbed cleanly
    disposeTileCaches();
    doc.createElement = (tag: string) => {
      const c = origCreateElement(tag);
      if (tag === 'canvas' && c !== null) {
        c.opaqueResultMode = 'always-null';
        let w = 0;
        Object.defineProperty(c, 'width', {
          configurable: true,
          get: () => w,
          set: (v: number) => {
            if (v === 0) throw new Error('restricted proxy width=0 failure');
            w = v;
          },
        });
      }
      return c;
    };
    const tileCtx4 = createSpyCtx();
    expect(() =>
      drawDungeonTile(
        tileCtx4.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        1.0,
      ),
    ).not.toThrow();
    doc.createElement = origCreateElement;
    expect(tileCtx4.ops.some((o) => o.op === 'radialGrad')).toBe(true);
  });

  it('[Audit-F4] restores spec-compliant ctx.globalAlpha to baseAlpha (1) rather than leaving dimmed alpha when initial globalAlpha is NaN or undefined', () => {
    activeDom = installSpyDom('normal');

    for (const initialRaw of [Number.NaN, undefined as unknown as number]) {
      let currentAlpha: unknown = initialRaw;
      const base = createSpyCtx();
      const postLightPoolFillAlphas: number[] = [];
      let sawSpriteDrawImage = false;
      const origDrawImage = base.ctx.drawImage.bind(base.ctx);
      const origFillRect = base.ctx.fillRect.bind(base.ctx);

      Object.defineProperty(base.ctx, 'globalAlpha', {
        configurable: true,
        get: () => currentAlpha as number,
        set: (v: unknown) => {
          // HTML5 Canvas2D §4.12.5.1.14: ignore non-finite or out-of-range assignments
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
            currentAlpha = v;
          }
        },
      });
      base.ctx.drawImage = ((...args: unknown[]) => {
        sawSpriteDrawImage = true;
        return (origDrawImage as (...a: unknown[]) => void)(...args);
      }) as CanvasRenderingContext2D['drawImage'];
      base.ctx.fillRect = ((x: number, y: number, w: number, h: number) => {
        if (sawSpriteDrawImage) {
          postLightPoolFillAlphas.push(base.ctx.globalAlpha);
        }
        origFillRect(x, y, w, h);
      }) as CanvasRenderingContext2D['fillRect'];

      drawDungeonTile(
        base.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        0.25,
      );

      expect(sawSpriteDrawImage).toBe(true);
      expect(base.ctx.globalAlpha).toBe(1);
      expect(postLightPoolFillAlphas.length).toBeGreaterThan(0);
      for (const a of postLightPoolFillAlphas) {
        expect(a).toBe(1);
      }
    }
  });
});
