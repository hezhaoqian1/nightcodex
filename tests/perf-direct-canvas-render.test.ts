import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Configurable Phaser Mock supporting both Phaser.Game & ExploreScene tests
// =============================================================================

interface MockCanvasSize {
  width: number;
  height: number;
  style: { cursor: string };
  parentElement: unknown;
  getBoundingClientRect(): DOMRect;
}

interface MockRendererConfig {
  clearBeforeRender?: boolean;
}

interface MockRendererState {
  type: number;
  config?: MockRendererConfig | null;
  gameCanvas?: MockCanvasSize | null;
  gameContext?: unknown;
}

interface MockCameraState {
  main?: { transparent?: boolean } | null;
}

interface MockPhaserSceneHostConfig {
  canvasConstant: number | undefined;
  renderer: MockRendererState | null | undefined;
  gameCanvas: MockCanvasSize | null;
  gameContext: unknown;
  cameras: MockCameraState | null | undefined;
  fallbackTextureCtx: CanvasRenderingContext2D | null;
  preseedStageTexture: boolean;
}

const phaserMockState: {
  lastGameConfig: Record<string, unknown> | null;
  gameDestroyCalls: boolean[];
  host: MockPhaserSceneHostConfig;
  createCanvasCalls: number;
  removeTextureCalls: number;
  addImageCalls: number;
  fallbackTextureRefreshCalls: number;
  imageDestroyCalls: number;
  shutdownListeners: Array<() => void>;
} = {
  lastGameConfig: null,
  gameDestroyCalls: [],
  host: {
    canvasConstant: 1,
    renderer: null,
    gameCanvas: null,
    gameContext: null,
    cameras: { main: { transparent: true } },
    fallbackTextureCtx: null,
    preseedStageTexture: false,
  },
  createCanvasCalls: 0,
  removeTextureCalls: 0,
  addImageCalls: 0,
  fallbackTextureRefreshCalls: 0,
  imageDestroyCalls: 0,
  shutdownListeners: [],
};

vi.mock('phaser', () => ({
  default: {
    get CANVAS() {
      return phaserMockState.host.canvasConstant;
    },
    WEBGL: 2,
    Scale: {
      FIT: 3,
      CENTER_BOTH: 1,
    },
    Game: class MockPhaserGame {
      public readonly config: Record<string, unknown>;
      constructor(config: Record<string, unknown>) {
        this.config = config;
        phaserMockState.lastGameConfig = config;
      }
      public destroy(removeCanvas: boolean): void {
        phaserMockState.gameDestroyCalls.push(removeCanvas);
      }
    },
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureKeys = new Set<string>(
        phaserMockState.host.preseedStageTexture ? ['nightcodex-stage'] : [],
      );
      public readonly textures = {
        exists: (key: string) => this.textureKeys.has(key),
        remove: (key: string) => {
          phaserMockState.removeTextureCalls += 1;
          this.textureKeys.delete(key);
        },
        createCanvas: (key: string, _w: number, _h: number) => {
          phaserMockState.createCanvasCalls += 1;
          this.textureKeys.add(key);
          return {
            getContext: () => phaserMockState.host.fallbackTextureCtx,
            refresh: () => {
              phaserMockState.fallbackTextureRefreshCalls += 1;
            },
          };
        },
      };
      public readonly add = {
        image: () => {
          phaserMockState.addImageCalls += 1;
          return {
            destroy: () => {
              phaserMockState.imageDestroyCalls += 1;
            },
          };
        },
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: (event: string, fn: () => void) => {
          if (event === 'shutdown') {
            phaserMockState.shutdownListeners = phaserMockState.shutdownListeners.filter(
              (listener) => listener !== fn,
            );
          }
        },
        once: (event: string, fn: () => void) => {
          if (event === 'shutdown') {
            phaserMockState.shutdownListeners.push(fn);
          }
        },
      };
      public readonly game = {
        get renderer() {
          return phaserMockState.host.renderer;
        },
        get canvas() {
          return phaserMockState.host.gameCanvas;
        },
        get context() {
          return phaserMockState.host.gameContext;
        },
      };
      public readonly cameras = {
        get main() {
          return phaserMockState.host.cameras?.main;
        },
      };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { ExploreScene, mountNightcodexApp } from '../src/scenes/index';

// =============================================================================
// Recording Canvas2D Context & Minimal DOM Helpers
// =============================================================================

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string | CanvasGradient | CanvasPattern;
  readonly globalAlpha: number;
  readonly globalCompositeOperation: GlobalCompositeOperation;
  readonly shadowBlur: number;
  readonly shadowOffsetX: number;
  readonly shadowOffsetY: number;
  readonly shadowColor: string;
  readonly lineDash: readonly number[];
  readonly filter: string;
  readonly transform: readonly [number, number, number, number, number, number];
}

interface RecordingCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedFillRect[];
  readonly clearRectCalls: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }>;
  setThrowOnDrawImage(shouldThrow: boolean): void;
  setThrowOnFillText(shouldThrow: boolean): void;
  getTransform(): readonly [number, number, number, number, number, number];
  getDrawOpCount(): number;
  getSaveDepth(): number;
  getSaveCount(): number;
  getRestoreCount(): number;
  resetCounts(): void;
}

function createRecordingCanvas2D(): RecordingCanvas2D {
  const fillRects: RecordedFillRect[] = [];
  const clearRectCalls: Array<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }> = [];
  let drawOps = 0;
  let saveDepth = 0;
  let saveCount = 0;
  let restoreCount = 0;
  let throwOnDrawImage = false;
  let throwOnFillText = false;
  let currentFillStyle: string | CanvasGradient | CanvasPattern = '#000000';
  let currentStrokeStyle: string | CanvasGradient | CanvasPattern = '#000000';
  let currentGlobalAlpha = 1;
  let currentGco: GlobalCompositeOperation = 'source-over';
  let currentFont = '600 12px monospace';
  let currentShadowColor = 'rgba(0, 0, 0, 0)';
  let currentShadowBlur = 0;
  let currentShadowOffsetX = 0;
  let currentShadowOffsetY = 0;
  let currentLineDash: number[] = [];
  let currentFilter = 'none';
  let currentTransform: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];

  const makeGradient = () => ({ addColorStop: () => {} });

  const stateStack: Array<{
    fillStyle: string | CanvasGradient | CanvasPattern;
    strokeStyle: string | CanvasGradient | CanvasPattern;
    globalAlpha: number;
    globalCompositeOperation: GlobalCompositeOperation;
    font: string;
    shadowColor: string;
    shadowBlur: number;
    shadowOffsetX: number;
    shadowOffsetY: number;
    lineDash: number[];
    filter: string;
    transform: [number, number, number, number, number, number];
  }> = [];

  const ctx = {
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(val: string | CanvasGradient | CanvasPattern) {
      currentFillStyle = val;
    },
    get strokeStyle() {
      return currentStrokeStyle;
    },
    set strokeStyle(val: string | CanvasGradient | CanvasPattern) {
      currentStrokeStyle = val;
    },
    get globalAlpha() {
      return currentGlobalAlpha;
    },
    set globalAlpha(val: number) {
      currentGlobalAlpha = val;
    },
    get globalCompositeOperation() {
      return currentGco;
    },
    set globalCompositeOperation(val: GlobalCompositeOperation) {
      currentGco = val;
    },
    get font() {
      return currentFont;
    },
    set font(val: string) {
      currentFont = val;
    },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get shadowColor() {
      return currentShadowColor;
    },
    set shadowColor(val: string) {
      currentShadowColor = val;
    },
    get shadowBlur() {
      return currentShadowBlur;
    },
    set shadowBlur(val: number) {
      currentShadowBlur = val;
    },
    get shadowOffsetX() {
      return currentShadowOffsetX;
    },
    set shadowOffsetX(val: number) {
      currentShadowOffsetX = val;
    },
    get shadowOffsetY() {
      return currentShadowOffsetY;
    },
    set shadowOffsetY(val: number) {
      currentShadowOffsetY = val;
    },
    get filter() {
      return currentFilter;
    },
    set filter(val: string) {
      currentFilter = val;
    },
    imageSmoothingEnabled: true,
    save: () => {
      saveDepth += 1;
      saveCount += 1;
      stateStack.push({
        fillStyle: currentFillStyle,
        strokeStyle: currentStrokeStyle,
        globalAlpha: currentGlobalAlpha,
        globalCompositeOperation: currentGco,
        font: currentFont,
        shadowColor: currentShadowColor,
        shadowBlur: currentShadowBlur,
        shadowOffsetX: currentShadowOffsetX,
        shadowOffsetY: currentShadowOffsetY,
        lineDash: [...currentLineDash],
        filter: currentFilter,
        transform: [...currentTransform] as [number, number, number, number, number, number],
      });
    },
    restore: () => {
      saveDepth -= 1;
      restoreCount += 1;
      const prev = stateStack.pop();
      if (prev !== undefined) {
        currentFillStyle = prev.fillStyle;
        currentStrokeStyle = prev.strokeStyle;
        currentGlobalAlpha = prev.globalAlpha;
        currentGco = prev.globalCompositeOperation;
        currentFont = prev.font;
        currentShadowColor = prev.shadowColor;
        currentShadowBlur = prev.shadowBlur;
        currentShadowOffsetX = prev.shadowOffsetX;
        currentShadowOffsetY = prev.shadowOffsetY;
        currentLineDash = [...prev.lineDash];
        currentFilter = prev.filter;
        currentTransform = [...prev.transform] as [number, number, number, number, number, number];
      }
    },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      currentTransform = [a, b, c, d, e, f];
    },
    resetTransform: () => {
      currentTransform = [1, 0, 0, 1, 0, 0];
    },
    translate: (x: number, y: number) => {
      currentTransform[4] += x;
      currentTransform[5] += y;
    },
    scale: (sx: number, sy: number) => {
      currentTransform[0] *= sx;
      currentTransform[3] *= sy;
    },
    rotate: () => {},
    transform: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    arc: () => {},
    arcTo: () => {},
    ellipse: () => {},
    rect: () => {},
    roundRect: () => {},
    clip: () => {},
    setLineDash: (segments: number[]) => {
      currentLineDash = [...segments];
    },
    getLineDash: () => [...currentLineDash],
    fillRect: (x: number, y: number, w: number, h: number) => {
      drawOps += 1;
      fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: currentFillStyle,
        globalAlpha: currentGlobalAlpha,
        globalCompositeOperation: currentGco,
        shadowBlur: currentShadowBlur,
        shadowOffsetX: currentShadowOffsetX,
        shadowOffsetY: currentShadowOffsetY,
        shadowColor: currentShadowColor,
        lineDash: [...currentLineDash],
        filter: currentFilter,
        transform: [...currentTransform] as [number, number, number, number, number, number],
      });
    },
    strokeRect: () => {
      drawOps += 1;
    },
    clearRect: (x: number, y: number, w: number, h: number) => {
      drawOps += 1;
      clearRectCalls.push({ x, y, w, h });
    },
    fill: () => {
      drawOps += 1;
    },
    stroke: () => {
      drawOps += 1;
    },
    fillText: () => {
      drawOps += 1;
      if (throwOnFillText) {
        throw new Error('simulated fillText failure');
      }
    },
    strokeText: () => {
      drawOps += 1;
    },
    drawImage: () => {
      drawOps += 1;
      if (throwOnDrawImage) {
        throw new Error('simulated drawImage failure');
      }
    },
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => makeGradient(),
    createRadialGradient: () => makeGradient(),
    createPattern: () => null,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    fillRects,
    clearRectCalls,
    setThrowOnDrawImage: (shouldThrow: boolean) => {
      throwOnDrawImage = shouldThrow;
    },
    setThrowOnFillText: (shouldThrow: boolean) => {
      throwOnFillText = shouldThrow;
    },
    getTransform: () => [...currentTransform] as [number, number, number, number, number, number],
    getDrawOpCount: () => drawOps,
    getSaveDepth: () => saveDepth,
    getSaveCount: () => saveCount,
    getRestoreCount: () => restoreCount,
    resetCounts: () => {
      drawOps = 0;
      fillRects.length = 0;
      clearRectCalls.length = 0;
    },
  };
}

function makeMockCanvasSize(width: number, height: number): MockCanvasSize {
  return {
    width,
    height,
    style: { cursor: '' },
    parentElement: null,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  };
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public style: Record<string, string> = {};
  public children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public removed = false;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    child.removed = false;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.children = [];
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    this.removed = true;
    if (this.parentElement !== null) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
  }
}

interface SceneInternalAccess {
  usingDirectGameCanvas: boolean;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh(): void } | null;
  stageImage: unknown;
  reducedMotion: boolean;
  stageDirty: boolean;
  gpuWarmupReleaseFrames: number;
  redrawStage(): void;
}

function resetPhaserMockState(): void {
  phaserMockState.lastGameConfig = null;
  phaserMockState.gameDestroyCalls = [];
  phaserMockState.createCanvasCalls = 0;
  phaserMockState.removeTextureCalls = 0;
  phaserMockState.addImageCalls = 0;
  phaserMockState.fallbackTextureRefreshCalls = 0;
  phaserMockState.imageDestroyCalls = 0;
  phaserMockState.shutdownListeners = [];
  phaserMockState.host = {
    canvasConstant: 1,
    renderer: null,
    gameCanvas: null,
    gameContext: null,
    cameras: { main: { transparent: true } },
    fallbackTextureCtx: null,
    preseedStageTexture: false,
  };
}

const origHtmlElementDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
const origDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');

function restoreGlobalDom(): void {
  if (origHtmlElementDescriptor !== undefined) {
    Object.defineProperty(globalThis, 'HTMLElement', origHtmlElementDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).HTMLElement;
  }
  if (origDocumentDescriptor !== undefined) {
    Object.defineProperty(globalThis, 'document', origDocumentDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).document;
  }
}

afterEach(() => {
  restoreGlobalDom();
  resetPhaserMockState();
});

// =============================================================================
// Tests
// =============================================================================

describe('R1: Direct Phaser game.canvas 2D rendering', () => {
  it('mountNightcodexApp passes type: Phaser.CANVAS and render: { clearBeforeRender: false } to Phaser.Game', () => {
    Object.defineProperty(globalThis, 'HTMLElement', {
      configurable: true,
      writable: true,
      value: FakeElement,
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        createElement: (tag: string) => new FakeElement(tag),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });

    const root = new FakeElement('div');
    const handle = mountNightcodexApp(root as unknown as HTMLElement);

    expect(handle).not.toBeNull();
    expect(phaserMockState.lastGameConfig).not.toBeNull();
    expect(phaserMockState.lastGameConfig?.type).toBe(1);
    expect(phaserMockState.lastGameConfig?.width).toBe(VIEWPORT.width);
    expect(phaserMockState.lastGameConfig?.height).toBe(VIEWPORT.height);
    expect(phaserMockState.lastGameConfig?.backgroundColor).toBe(PALETTE.bgAbyss);
    expect(phaserMockState.lastGameConfig?.render).toEqual({ clearBeforeRender: false });
    expect(phaserMockState.lastGameConfig?.scale).toEqual({
      mode: 3,
      autoCenter: 1,
    });
    expect(phaserMockState.lastGameConfig?.scene).toEqual([handle?.scene]);

    handle?.destroy();
    expect(phaserMockState.gameDestroyCalls).toEqual([true]);
    expect(root.children).toHaveLength(0);
  });

  it('binds directly to live CanvasRenderer gameContext with 0 CanvasTexture/Image allocations, paints bgAbyss, stays 0-op on idle frames, and survives dispose/re-create cleanly', () => {
    const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
    const recorder = createRecordingCanvas2D();

    phaserMockState.host = {
      canvasConstant: 1,
      renderer: {
        type: 1,
        config: { clearBeforeRender: false },
        gameCanvas,
        gameContext: recorder.ctx,
      },
      gameCanvas,
      gameContext: recorder.ctx,
      cameras: { main: { transparent: true } },
      fallbackTextureCtx: null,
      preseedStageTexture: true,
    };

    const scene = new ExploreScene();
    const access = scene as unknown as SceneInternalAccess;

    try {
      scene.create();

      // 1. Direct binding with 0 CanvasTexture / Image allocations, stale texture cleaned up
      expect(phaserMockState.removeTextureCalls).toBe(1);
      expect(phaserMockState.createCanvasCalls).toBe(0);
      expect(phaserMockState.addImageCalls).toBe(0);
      expect(access.usingDirectGameCanvas).toBe(true);
      expect(access.stageCtx).toBe(recorder.ctx);
      expect(access.stageTexture).toBeNull();
      expect(access.stageImage).toBeNull();

      // 2. Initial redrawStage() painted PALETTE.bgAbyss full-viewport fill with balanced save/restore
      expect(recorder.clearRectCalls).toHaveLength(0);
      expect(recorder.fillRects.length).toBeGreaterThan(0);
      const firstFill = recorder.fillRects[0];
      expect(firstFill).toEqual({
        x: 0,
        y: 0,
        w: VIEWPORT.width,
        h: VIEWPORT.height,
        fillStyle: PALETTE.bgAbyss,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        shadowColor: 'rgba(0, 0, 0, 0)',
        lineDash: [],
        filter: 'none',
        transform: [1, 0, 0, 1, 0, 0],
      });
      expect(recorder.getSaveCount()).toBeGreaterThan(0);
      expect(recorder.getSaveCount()).toBe(recorder.getRestoreCount());
      expect(recorder.getSaveDepth()).toBe(0);

      // 3. Subsequent idle update() frames (reducedMotion + clean stage) issue 0 canvas draw calls
      access.reducedMotion = true;
      access.stageDirty = false;
      access.gpuWarmupReleaseFrames = 0;
      recorder.resetCounts();

      for (let i = 1; i <= 10; i += 1) {
        scene.update(i * 16.667, 16.667);
      }
      expect(recorder.getDrawOpCount()).toBe(0);
      expect(recorder.getSaveDepth()).toBe(0);

      // Explicit dirty redraw draws cleanly directly to gameContext and resets frameAccumSec
      access.stageDirty = true;
      scene.update(200, 16.667);
      expect(recorder.getDrawOpCount()).toBeGreaterThan(0);
      expect(recorder.getSaveDepth()).toBe(0);

      // Even with reducedMotion off, sub-interval 60Hz frames issue 0 draw calls (no 60Hz redraw)
      recorder.resetCounts();
      access.reducedMotion = false;
      scene.update(216.667, 16.667);
      expect(recorder.getDrawOpCount()).toBe(0);
      expect(recorder.getSaveDepth()).toBe(0);

      // 4. Phaser SHUTDOWN event cleanly releases direct canvas without mutating game.canvas dimensions
      expect(phaserMockState.shutdownListeners.length).toBeGreaterThanOrEqual(1);
      const shutdownListenersSnapshot = [...phaserMockState.shutdownListeners];
      for (const listener of shutdownListenersSnapshot) {
        listener();
      }
      expect(access.usingDirectGameCanvas).toBe(false);
      expect(access.stageCtx).toBeNull();
      expect(access.stageTexture).toBeNull();
      expect(access.stageImage).toBeNull();
      expect(gameCanvas.width).toBe(VIEWPORT.width);
      expect(gameCanvas.height).toBe(VIEWPORT.height);

      // 5. Re-create() after SHUTDOWN cleanly rebinds to gameContext with 0 CanvasTexture/Image allocations
      recorder.resetCounts();
      scene.create();
      expect(phaserMockState.createCanvasCalls).toBe(0);
      expect(phaserMockState.addImageCalls).toBe(0);
      expect(access.usingDirectGameCanvas).toBe(true);
      expect(access.stageCtx).toBe(recorder.ctx);
      expect(recorder.fillRects[0]?.fillStyle).toBe(PALETTE.bgAbyss);
      expect(recorder.getSaveDepth()).toBe(0);

      // 6. dispose() releases references cleanly without mutating game.canvas width/height
      scene.dispose();
      expect(access.usingDirectGameCanvas).toBe(false);
      expect(access.stageCtx).toBeNull();
      expect(access.stageTexture).toBeNull();
      expect(access.stageImage).toBeNull();
      expect(gameCanvas.width).toBe(VIEWPORT.width);
      expect(gameCanvas.height).toBe(VIEWPORT.height);

      // 7. Re-create() after dispose() cleanly rebinds to gameContext
      recorder.resetCounts();
      scene.create();
      expect(phaserMockState.createCanvasCalls).toBe(0);
      expect(phaserMockState.addImageCalls).toBe(0);
      expect(access.usingDirectGameCanvas).toBe(true);
      expect(access.stageCtx).toBe(recorder.ctx);
      expect(recorder.fillRects[0]?.fillStyle).toBe(PALETTE.bgAbyss);
      expect(recorder.getSaveDepth()).toBe(0);

      // 8. Re-entrant create() without explicit dispose() triggers shutdown cleanly & preserves canvas dimensions
      recorder.resetCounts();
      scene.create();
      expect(phaserMockState.createCanvasCalls).toBe(0);
      expect(phaserMockState.addImageCalls).toBe(0);
      expect(access.usingDirectGameCanvas).toBe(true);
      expect(access.stageCtx).toBe(recorder.ctx);
      expect(gameCanvas.width).toBe(VIEWPORT.width);
      expect(gameCanvas.height).toBe(VIEWPORT.height);
      expect(recorder.getSaveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('falls back to game.canvas / game.context when renderer.gameCanvas / renderer.gameContext are omitted', () => {
    const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
    const recorder = createRecordingCanvas2D();

    phaserMockState.host = {
      canvasConstant: 1,
      renderer: {
        type: 1,
        config: { clearBeforeRender: false },
        gameCanvas: null,
        gameContext: null,
      },
      gameCanvas,
      gameContext: recorder.ctx,
      cameras: { main: { transparent: true } },
      fallbackTextureCtx: null,
      preseedStageTexture: false,
    };

    const scene = new ExploreScene();
    const access = scene as unknown as SceneInternalAccess;
    try {
      scene.create();
      expect(access.usingDirectGameCanvas).toBe(true);
      expect(access.stageCtx).toBe(recorder.ctx);
      expect(phaserMockState.createCanvasCalls).toBe(0);
      expect(phaserMockState.addImageCalls).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  describe('safety fallbacks to CanvasTexture + Image', () => {
    it('falls back when clearBeforeRender is true (never draws directly onto a canvas Phaser clears every frame)', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const directRecorder = createRecordingCanvas2D();
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 1,
          config: { clearBeforeRender: true },
          gameCanvas,
          gameContext: directRecorder.ctx,
        },
        gameCanvas,
        gameContext: directRecorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
        expect(access.stageCtx).toBe(fallbackRecorder.ctx);
        expect(access.stageTexture).not.toBeNull();
        expect(access.stageImage).not.toBeNull();
        expect(directRecorder.getDrawOpCount()).toBe(0);
        expect(fallbackRecorder.clearRectCalls).toEqual([
          { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height },
        ]);
        expect(phaserMockState.fallbackTextureRefreshCalls).toBe(1);
      } finally {
        scene.dispose();
      }
      expect(phaserMockState.imageDestroyCalls).toBe(1);
    });

    it('falls back when renderer.type is WebGL (!== Phaser.CANVAS)', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const directRecorder = createRecordingCanvas2D();
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 2, // Phaser.WEBGL
          config: { clearBeforeRender: false },
          gameCanvas,
          gameContext: directRecorder.ctx,
        },
        gameCanvas,
        gameContext: directRecorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
        expect(access.stageCtx).toBe(fallbackRecorder.ctx);
        expect(directRecorder.getDrawOpCount()).toBe(0);
        // R1 RedTeam [P1 #2]: clearBeforeRender: false fallback must paint opaque bgAbyss, not clearRect
        expect(fallbackRecorder.clearRectCalls).toHaveLength(0);
        expect(fallbackRecorder.fillRects[0]).toMatchObject({
          x: 0,
          y: 0,
          w: VIEWPORT.width,
          h: VIEWPORT.height,
          fillStyle: PALETTE.bgAbyss,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
        });
      } finally {
        scene.dispose();
      }
    });

    it('falls back when renderer is absent', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const directRecorder = createRecordingCanvas2D();
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: undefined,
        gameCanvas,
        gameContext: directRecorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
        expect(directRecorder.getDrawOpCount()).toBe(0);
        // When renderer is absent, rendererClearsBeforeRender defaults to true -> uses clearRect
        expect(fallbackRecorder.clearRectCalls).toEqual([
          { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height },
        ]);
      } finally {
        scene.dispose();
      }
    });

    it('falls back when cameras.main.transparent is false', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const directRecorder = createRecordingCanvas2D();
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 1,
          config: { clearBeforeRender: false },
          gameCanvas,
          gameContext: directRecorder.ctx,
        },
        gameCanvas,
        gameContext: directRecorder.ctx,
        cameras: { main: { transparent: false } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
        expect(directRecorder.getDrawOpCount()).toBe(0);
        // Fallback under clearBeforeRender: false paints opaque bgAbyss
        expect(fallbackRecorder.clearRectCalls).toHaveLength(0);
        expect(fallbackRecorder.fillRects[0]?.fillStyle).toBe(PALETTE.bgAbyss);
      } finally {
        scene.dispose();
      }
    });

    it('falls back when Phaser.CANVAS is undefined (minimal mocked Phaser unit tests)', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const directRecorder = createRecordingCanvas2D();
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: undefined,
        renderer: {
          type: undefined as unknown as number,
          config: { clearBeforeRender: false },
          gameCanvas,
          gameContext: directRecorder.ctx,
        },
        gameCanvas,
        gameContext: directRecorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
        expect(directRecorder.getDrawOpCount()).toBe(0);
        // Fallback under clearBeforeRender: false paints opaque bgAbyss
        expect(fallbackRecorder.clearRectCalls).toHaveLength(0);
        expect(fallbackRecorder.fillRects[0]?.fillStyle).toBe(PALETTE.bgAbyss);
      } finally {
        scene.dispose();
      }
    });

    it('falls back when backing canvas dimensions do not match VIEWPORT (1280x720)', () => {
      const wrongSizeCanvas = makeMockCanvasSize(640, 360);
      const directRecorder = createRecordingCanvas2D();
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 1,
          config: { clearBeforeRender: false },
          gameCanvas: wrongSizeCanvas,
          gameContext: directRecorder.ctx,
        },
        gameCanvas: wrongSizeCanvas,
        gameContext: directRecorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
        expect(directRecorder.getDrawOpCount()).toBe(0);
        // R1 RedTeam [P1 #2]: mismatched backing canvas under clearBeforeRender: false also paints opaque bgAbyss
        expect(fallbackRecorder.clearRectCalls).toHaveLength(0);
        expect(fallbackRecorder.fillRects[0]?.fillStyle).toBe(PALETTE.bgAbyss);
      } finally {
        scene.dispose();
      }
    });

    it('falls back when resolved context lacks required Canvas2D methods', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const invalidCtx = { save: () => {}, restore: () => {} }; // missing fillRect & setTransform
      const fallbackRecorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 1,
          config: { clearBeforeRender: false },
          gameCanvas,
          gameContext: invalidCtx,
        },
        gameCanvas,
        gameContext: invalidCtx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: fallbackRecorder.ctx,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;
      try {
        scene.create();
        expect(access.usingDirectGameCanvas).toBe(false);
        expect(phaserMockState.createCanvasCalls).toBe(1);
        expect(phaserMockState.addImageCalls).toBe(1);
      } finally {
        scene.dispose();
      }
    });
  });

  describe('R1 red-team hardening: exception safety, state hygiene & legacy/partial mocks', () => {
    it('restores shared gameContext save stack and state even when a stage draw or gpuWarmup drawImage throws', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const recorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 1,
          config: { clearBeforeRender: false },
          gameCanvas,
          gameContext: recorder.ctx,
        },
        gameCanvas,
        gameContext: recorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: null,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess & {
        gpuWarmupCanvas: { width: number; height: number } | null;
        renderExploreStage: () => void;
      };

      try {
        scene.create();
        expect(recorder.getSaveDepth()).toBe(0);

        // Case 1: gpuWarmupReleaseFrames drawImage throws inside inner save() block
        // Warmup blit failures are contained non-fatally (9df5f94e P2-3) while preserving saveDepth and caller globalAlpha.
        access.gpuWarmupReleaseFrames = 2;
        access.gpuWarmupCanvas = { width: 4, height: 4 };
        recorder.ctx.globalAlpha = 0.75;
        recorder.setThrowOnDrawImage(true);
        expect(() => access.redrawStage()).not.toThrow();
        expect(recorder.getSaveDepth()).toBe(0);
        expect(recorder.ctx.globalAlpha).toBe(0.75);

        // Case 2: stage render helper throws inside outer save() block
        recorder.setThrowOnDrawImage(false);
        access.gpuWarmupReleaseFrames = 0;
        access.renderExploreStage = () => {
          throw new Error('simulated stage failure');
        };
        recorder.ctx.globalAlpha = 0.6;
        expect(() => access.redrawStage()).toThrow('simulated stage failure');
        expect(recorder.getSaveDepth()).toBe(0);
        expect(recorder.ctx.globalAlpha).toBe(0.6);
      } finally {
        scene.dispose();
      }
    });

    it('neutralizes pre-dirtied Canvas2D state before bgAbyss fillRect and restores it after redrawStage', () => {
      const gameCanvas = makeMockCanvasSize(VIEWPORT.width, VIEWPORT.height);
      const recorder = createRecordingCanvas2D();

      phaserMockState.host = {
        canvasConstant: 1,
        renderer: {
          type: 1,
          config: { clearBeforeRender: false },
          gameCanvas,
          gameContext: recorder.ctx,
        },
        gameCanvas,
        gameContext: recorder.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: null,
        preseedStageTexture: false,
      };

      const scene = new ExploreScene();
      const access = scene as unknown as SceneInternalAccess;

      try {
        scene.create();
        recorder.resetCounts();

        // Pre-dirty mutable Canvas2D state on shared gameContext (respecting zero-shadowBlur redline)
        recorder.ctx.setTransform(2, 0, 0, 2, 33, 44);
        recorder.ctx.globalAlpha = 0.25;
        recorder.ctx.globalCompositeOperation = 'lighter';
        recorder.ctx.setLineDash([4, 4]);
        recorder.ctx.filter = 'blur(2px)';

        access.redrawStage();

        expect(recorder.fillRects.length).toBeGreaterThan(0);
        expect(recorder.fillRects[0]).toEqual({
          x: 0,
          y: 0,
          w: VIEWPORT.width,
          h: VIEWPORT.height,
          fillStyle: PALETTE.bgAbyss,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
          shadowColor: 'rgba(0, 0, 0, 0)',
          lineDash: [],
          filter: 'none',
          transform: [1, 0, 0, 1, 0, 0],
        });

        // Outer ctx.restore() brings back caller state cleanly
        expect(recorder.getSaveDepth()).toBe(0);
        expect(recorder.getTransform()).toEqual([2, 0, 0, 2, 33, 44]);
        expect(recorder.ctx.globalAlpha).toBe(0.25);
        expect(recorder.ctx.globalCompositeOperation).toBe('lighter');
        expect(recorder.ctx.getLineDash()).toEqual([4, 4]);
        expect(recorder.ctx.filter).toBe('blur(2px)');
      } finally {
        scene.dispose();
      }
    });

    it('supports legacy manual stageCtx+stageTexture injection without create(), safely no-ops without stageTexture, and survives partial Phaser mocks', () => {
      // 1. Manual legacy injection (stageCtx + stageTexture) without calling create()
      const legacyScene = new ExploreScene();
      const legacyAccess = legacyScene as unknown as SceneInternalAccess;
      const legacyRecorder = createRecordingCanvas2D();
      let refreshCount = 0;

      legacyAccess.stageCtx = legacyRecorder.ctx;
      legacyAccess.stageTexture = {
        refresh: () => {
          refreshCount += 1;
        },
      };
      legacyAccess.redrawStage();
      expect(legacyRecorder.clearRectCalls).toEqual([
        { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height },
      ]);
      expect(refreshCount).toBe(1);
      expect(legacyRecorder.getSaveDepth()).toBe(0);

      // 2. stageCtx without stageTexture in non-direct mode safely no-ops
      legacyRecorder.resetCounts();
      legacyAccess.stageTexture = null;
      legacyAccess.redrawStage();
      expect(legacyRecorder.getDrawOpCount()).toBe(0);
      expect(refreshCount).toBe(1);
      legacyScene.dispose();

      // 3. Partial Phaser mock: textures.createCanvas returns undefined, add/cameras/game omitted
      const partialScene = new ExploreScene();
      const partialAccess = partialScene as unknown as SceneInternalAccess & {
        textures: unknown;
        add: unknown;
        game: unknown;
        cameras: unknown;
      };
      partialAccess.game = undefined;
      partialAccess.cameras = undefined;
      partialAccess.add = undefined;
      partialAccess.textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => undefined,
      };
      try {
        expect(() => partialScene.create()).not.toThrow();
        expect(partialAccess.usingDirectGameCanvas).toBe(false);
        expect(partialAccess.stageTexture).toBeNull();
        expect(partialAccess.stageCtx).toBeNull();
        expect(partialAccess.stageImage).toBeNull();
      } finally {
        partialScene.dispose();
      }
    });

    it('[Audit P2-1/2/3] guards getContext()=>undefined, bare-prototype redrawStage & clearRect parity, read-only ctx.filter, and visibility/contextrestored self-healing', () => {
      // 1a. Partial mock where textures.createCanvas().getContext() returns undefined MUST NOT throw in create()/redrawStage()
      const undefCtxScene = new ExploreScene();
      const undefCtxAccess = undefCtxScene as unknown as SceneInternalAccess & {
        textures: unknown;
        add: unknown;
        game: unknown;
        cameras: unknown;
      };
      undefCtxAccess.game = undefined;
      undefCtxAccess.cameras = undefined;
      undefCtxAccess.add = undefined;
      undefCtxAccess.textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => undefined,
          refresh: () => {},
        }),
      };
      try {
        expect(() => undefCtxScene.create()).not.toThrow();
        expect(undefCtxAccess.stageCtx).toBeNull();
        expect(() => undefCtxAccess.redrawStage()).not.toThrow();
      } finally {
        undefCtxScene.dispose();
      }

      // 1b. Bare Object.create(ExploreScene.prototype): uninitialized redrawStage() safely no-ops without throwing
      const bareEmpty = Object.create(ExploreScene.prototype) as SceneInternalAccess;
      expect(() => bareEmpty.redrawStage()).not.toThrow();

      // 1c. Bare Object.create(ExploreScene.prototype) with injected legacy stageCtx+stageTexture preserves clearRect (not bgAbyss fillRect!)
      const bareLegacy = Object.create(ExploreScene.prototype) as SceneInternalAccess & {
        currentVm: unknown;
        gpuWarmupReleaseFrames: number;
      };
      const baseScene = new ExploreScene();
      bareLegacy.currentVm = (baseScene as unknown as { currentVm: unknown }).currentVm;
      bareLegacy.gpuWarmupReleaseFrames = 0;
      const bareRec = createRecordingCanvas2D();
      let bareRefresh = 0;
      bareLegacy.stageCtx = bareRec.ctx;
      bareLegacy.stageTexture = {
        refresh: () => {
          bareRefresh += 1;
        },
      };
      try {
        const stubbedBare = Object.assign(bareLegacy, {
          renderExploreStage: () => {},
          renderBattleStage: () => {},
          renderSettlementStage: () => {},
          battleEntrance: { getSnapshot: () => ({ active: false }) },
          bossStageDirector: { isActive: () => false },
        });
        stubbedBare.redrawStage();
        expect(bareRec.clearRectCalls).toEqual([
          { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height },
        ]);
        expect(bareRec.fillRects).toHaveLength(0);
        expect(bareRefresh).toBe(1);
      } finally {
        baseScene.dispose();
      }

      // 2. Read-only / throwing ctx.filter getter in direct mode MUST NOT throw during redrawStage()
      const roFilterRec = createRecordingCanvas2D();
      Object.defineProperty(roFilterRec.ctx, 'filter', {
        get: () => '',
        configurable: true,
      });
      const canvasListeners = new Map<string, Set<() => void>>();
      const docListeners = new Map<string, Set<() => void>>();
      const directCanvasWithEvents = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        style: { cursor: '' },
        parentElement: null,
        getBoundingClientRect: () => ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: VIEWPORT.width,
          bottom: VIEWPORT.height,
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          toJSON: () => ({}),
        }),
        addEventListener: (type: string, fn: () => void) => {
          let set = canvasListeners.get(type);
          if (!set) {
            set = new Set();
            canvasListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
          canvasListeners.get(type)?.delete(fn);
        },
      };
      phaserMockState.host = {
        canvasConstant: 1,
        preseedStageTexture: false,
        renderer: {
          type: 1,
          config: { clearBeforeRender: false },
          gameCanvas: directCanvasWithEvents,
          gameContext: roFilterRec.ctx,
        },
        gameCanvas: directCanvasWithEvents,
        gameContext: roFilterRec.ctx,
        cameras: { main: { transparent: true } },
        fallbackTextureCtx: createRecordingCanvas2D().ctx,
      };
      const directScene = new ExploreScene();
      const directAccess = directScene as unknown as SceneInternalAccess & {
        stageDirty: boolean;
      };
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      const savedHtmlEl = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
      let visState: 'visible' | 'hidden' = 'hidden';
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: class FakeHtmlElement {},
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'document', {
        value: {
          get visibilityState() {
            return visState;
          },
          addEventListener: (type: string, fn: () => void) => {
            let set = docListeners.get(type);
            if (!set) {
              set = new Set();
              docListeners.set(type, set);
            }
            set.add(fn);
          },
          removeEventListener: (type: string, fn: () => void) => {
            docListeners.get(type)?.delete(fn);
          },
          getElementById: () => null,
          body: null,
        },
        configurable: true,
        writable: true,
      });
      try {
        expect(() => directScene.create()).not.toThrow();
        expect(directAccess.usingDirectGameCanvas).toBe(true);
        expect(() => directAccess.redrawStage()).not.toThrow();
        expect(roFilterRec.getSaveDepth()).toBe(0);

        // 3a. Real document 'visibilitychange' -> 'visible' marks stageDirty = true and cleans up on dispose()
        const visSet = docListeners.get('visibilitychange');
        expect(visSet?.size ?? 0).toBe(1);
        directAccess.stageDirty = false;
        visState = 'visible';
        for (const fn of [...(visSet ?? [])]) fn();
        expect(directAccess.stageDirty).toBe(true);

        // 3b. contextrestored event on direct game.canvas marks stageDirty = true and cleans up on dispose()
        const restoredSet = canvasListeners.get('contextrestored');
        expect(restoredSet?.size ?? 0).toBe(1);
        directAccess.stageDirty = false;
        for (const fn of [...(restoredSet ?? [])]) fn();
        expect(directAccess.stageDirty).toBe(true);
      } finally {
        directScene.dispose();
        if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc);
        else delete (globalThis as Record<string, unknown>).document;
        if (savedHtmlEl) Object.defineProperty(globalThis, 'HTMLElement', savedHtmlEl);
        else delete (globalThis as Record<string, unknown>).HTMLElement;
      }
      expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
      expect(canvasListeners.get('contextrestored')?.size ?? 0).toBe(0);
    });

    it('[Audit 8b9893b8 Findings #4, #5, #7] guards throwing directCanvas listeners, resolveUiContainer with undefined game + defined document, and preview-mode visibilitychange self-healing', () => {
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      const savedHtmlEl = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
      const docListeners = new Map<string, Set<() => void>>();
      let visState: 'visible' | 'hidden' = 'hidden';
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: class FakeHtmlElement {},
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'document', {
        value: {
          get visibilityState() {
            return visState;
          },
          addEventListener: (type: string, fn: () => void) => {
            let set = docListeners.get(type);
            if (!set) {
              set = new Set();
              docListeners.set(type, set);
            }
            set.add(fn);
          },
          removeEventListener: (type: string, fn: () => void) => {
            docListeners.get(type)?.delete(fn);
          },
          getElementById: () => null,
          body: null,
        },
        configurable: true,
        writable: true,
      });
      try {
        // Finding #5: partial mock with game === undefined while document IS defined MUST NOT throw in resolveUiContainer()
        const partialDocScene = new ExploreScene();
        const partialDocAccess = partialDocScene as unknown as SceneInternalAccess & {
          textures: unknown;
          add: unknown;
          game: unknown;
          cameras: unknown;
        };
        partialDocAccess.game = undefined;
        partialDocAccess.cameras = undefined;
        partialDocAccess.add = undefined;
        partialDocAccess.textures = {
          exists: () => false,
          remove: () => {},
          createCanvas: () => undefined,
        };
        try {
          expect(() => partialDocScene.create()).not.toThrow();
        } finally {
          partialDocScene.dispose();
        }

        // Finding #4a: throwing directCanvas.addEventListener MUST NOT abort create() or retain unsubscribed ref
        const addThrowRec = createRecordingCanvas2D();
        const addThrowCanvas = {
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          style: { cursor: '' },
          parentElement: null,
          getBoundingClientRect: () => ({
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            right: VIEWPORT.width,
            bottom: VIEWPORT.height,
            width: VIEWPORT.width,
            height: VIEWPORT.height,
            toJSON: () => ({}),
          }),
          addEventListener: () => {
            throw new Error('restricted canvas proxy');
          },
          removeEventListener: () => {},
        };
        phaserMockState.host = {
          canvasConstant: 1,
          preseedStageTexture: false,
          renderer: {
            type: 1,
            config: { clearBeforeRender: false },
            gameCanvas: addThrowCanvas,
            gameContext: addThrowRec.ctx,
          },
          gameCanvas: addThrowCanvas,
          gameContext: addThrowRec.ctx,
          cameras: { main: { transparent: true } },
          fallbackTextureCtx: createRecordingCanvas2D().ctx,
        };
        const addThrowScene = new ExploreScene();
        const addThrowAccess = addThrowScene as unknown as SceneInternalAccess & {
          directCanvasTarget: unknown;
        };
        try {
          expect(() => addThrowScene.create()).not.toThrow();
          expect(addThrowAccess.usingDirectGameCanvas).toBe(true);
          expect(addThrowAccess.directCanvasTarget).toBeNull();
        } finally {
          addThrowScene.dispose();
        }

        // Finding #4b: throwing directCanvas.removeEventListener MUST NOT wedge teardownResources() or leak stageCtx/usingDirectGameCanvas
        const remThrowRec = createRecordingCanvas2D();
        const remThrowCanvas = {
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          style: { cursor: '' },
          parentElement: null,
          getBoundingClientRect: () => ({
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            right: VIEWPORT.width,
            bottom: VIEWPORT.height,
            width: VIEWPORT.width,
            height: VIEWPORT.height,
            toJSON: () => ({}),
          }),
          addEventListener: () => {},
          removeEventListener: () => {
            throw new Error('detached canvas proxy');
          },
        };
        phaserMockState.host = {
          canvasConstant: 1,
          preseedStageTexture: false,
          renderer: {
            type: 1,
            config: { clearBeforeRender: false },
            gameCanvas: remThrowCanvas,
            gameContext: remThrowRec.ctx,
          },
          gameCanvas: remThrowCanvas,
          gameContext: remThrowRec.ctx,
          cameras: { main: { transparent: true } },
          fallbackTextureCtx: createRecordingCanvas2D().ctx,
        };
        const remThrowScene = new ExploreScene();
        const remThrowAccess = remThrowScene as unknown as SceneInternalAccess & {
          directCanvasTarget: unknown;
          rendererClearsBeforeRender: boolean;
        };
        remThrowScene.create();
        expect(remThrowAccess.usingDirectGameCanvas).toBe(true);
        expect(() => remThrowScene.dispose()).not.toThrow();
        expect(remThrowAccess.directCanvasTarget).toBeNull();
        expect(remThrowAccess.stageCtx).toBeNull();
        expect(remThrowAccess.usingDirectGameCanvas).toBe(false);
        expect(remThrowAccess.rendererClearsBeforeRender).toBe(true);

        // Finding #6/#7: real preview mode (?preview=battle -> runState === null) MUST register document 'visibilitychange',
        // survive visibilityState='hidden' without throwing or writing storage, self-heal on 'visible', and ignore post-dispose events
        const previewRec = createRecordingCanvas2D();
        const previewCanvas = {
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          style: { cursor: '' },
          parentElement: null,
          getBoundingClientRect: () => ({
            x: 0,
            y: 0,
            left: 0,
            top: 0,
            right: VIEWPORT.width,
            bottom: VIEWPORT.height,
            width: VIEWPORT.width,
            height: VIEWPORT.height,
            toJSON: () => ({}),
          }),
          addEventListener: () => {},
          removeEventListener: () => {},
        };
        phaserMockState.host = {
          canvasConstant: 1,
          preseedStageTexture: false,
          renderer: {
            type: 1,
            config: { clearBeforeRender: false },
            gameCanvas: previewCanvas,
            gameContext: previewRec.ctx,
          },
          gameCanvas: previewCanvas,
          gameContext: previewRec.ctx,
          cameras: { main: { transparent: true } },
          fallbackTextureCtx: createRecordingCanvas2D().ctx,
        };
        const savedWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        let storageWrites = 0;
        const previewStorage = {
          getItem: () => null,
          setItem: () => {
            storageWrites += 1;
          },
          removeItem: () => {},
        };
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          writable: true,
          value: previewStorage,
        });
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          writable: true,
          value: {
            location: { search: '?preview=battle' },
            localStorage: previewStorage,
            addEventListener: () => {},
            removeEventListener: () => {},
          },
        });
        docListeners.clear();
        const previewScene = new ExploreScene();
        const previewAccess = previewScene as unknown as SceneInternalAccess & {
          isPreview: boolean;
          runState: unknown;
          stageDirty: boolean;
          handleVisibilityChange: () => void;
          handleDirectCanvasContextRestored: () => void;
        };
        try {
          expect(previewAccess.isPreview).toBe(true);
          expect(previewAccess.runState).toBeNull();
          previewScene.create();
          expect(previewAccess.usingDirectGameCanvas).toBe(true);
          const previewVisListeners = docListeners.get('visibilitychange');
          expect(previewVisListeners?.size ?? 0).toBe(1);

          // Hidden transition in real preview mode (runState === null): must not throw and must not write storage
          storageWrites = 0;
          visState = 'hidden';
          expect(() => {
            for (const fn of [...(previewVisListeners ?? [])]) fn();
          }).not.toThrow();
          expect(storageWrites).toBe(0);

          // Visible transition self-heals direct canvas
          previewAccess.stageDirty = false;
          visState = 'visible';
          for (const fn of [...(previewVisListeners ?? [])]) fn();
          expect(previewAccess.stageDirty).toBe(true);
        } finally {
          previewScene.dispose();
          if (savedWin) Object.defineProperty(globalThis, 'window', savedWin);
          else delete (globalThis as Record<string, unknown>).window;
          if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage);
          else delete (globalThis as Record<string, unknown>).localStorage;
        }
        expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
        // Post-dispose calls to handlers remain inert
        previewAccess.stageDirty = false;
        visState = 'visible';
        previewAccess.handleVisibilityChange();
        previewAccess.handleDirectCanvasContextRestored();
        expect(previewAccess.stageDirty).toBe(false);

        // Audit #7: partial Node document mock (no HTMLElement, no getElementById, no add/removeEventListener,
        // and throwing document.removeEventListener) must never throw in resolveUiContainer / create / dispose
        delete (globalThis as Record<string, unknown>).HTMLElement;
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: { body: null },
        });
        const partialScene = new ExploreScene();
        const partialAccess = partialScene as unknown as SceneInternalAccess & {
          resolveUiContainer: () => HTMLElement | null;
        };
        expect(() => partialAccess.resolveUiContainer()).not.toThrow();
        expect(partialAccess.resolveUiContainer()).toBeNull();
        expect(() => partialScene.create()).not.toThrow();
        expect(() => partialScene.dispose()).not.toThrow();

        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          writable: true,
          value: {
            body: null,
            visibilityState: 'visible',
            addEventListener: () => {},
            removeEventListener: () => {
              throw new Error('detached document proxy');
            },
          },
        });
        const throwDocScene = new ExploreScene();
        const throwDocAccess = throwDocScene as unknown as SceneInternalAccess & {
          directCanvasTarget: unknown;
        };
        expect(() => throwDocScene.create()).not.toThrow();
        expect(throwDocAccess.usingDirectGameCanvas).toBe(true);
        expect(() => throwDocScene.dispose()).not.toThrow();
        expect(throwDocAccess.directCanvasTarget).toBeNull();
        expect(throwDocAccess.stageCtx).toBeNull();
        expect(throwDocAccess.usingDirectGameCanvas).toBe(false);
      } finally {
        if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc);
        else delete (globalThis as Record<string, unknown>).document;
        if (savedHtmlEl) Object.defineProperty(globalThis, 'HTMLElement', savedHtmlEl);
        else delete (globalThis as Record<string, unknown>).HTMLElement;
      }
    });
  });
});
