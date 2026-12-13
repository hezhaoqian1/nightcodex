import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser + Render Cache Spies for R106 [R104-2][P2] Regression Suite
// =============================================================================

const mockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvas: null as { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null,
  textureRemovedKeys: [] as string[],
  stageImageDestroyCalls: 0,
  disposeAtmosphereCalls: [] as unknown[][],
  disposeEntranceCalls: [] as unknown[][],
  releaseCreatureCtxCalls: [] as unknown[],
  releaseTileCtxCalls: [] as unknown[],
  throwOnDisposeAtmosphere: false,
  throwOnReleaseCreatureCtx: false,
  throwOnReleaseTileCtx: false,
  throwOnDisposeEntrance: false,
  reset() {
    this.loopRunning = false;
    this.gameBooted = false;
    this.nextStageCtx = null;
    this.canvas = null;
    this.textureRemovedKeys = [];
    this.stageImageDestroyCalls = 0;
    this.disposeAtmosphereCalls = [];
    this.disposeEntranceCalls = [];
    this.releaseCreatureCtxCalls = [];
    this.releaseTileCtxCalls = [];
    this.throwOnDisposeAtmosphere = false;
    this.throwOnReleaseCreatureCtx = false;
    this.throwOnReleaseTileCtx = false;
    this.throwOnDisposeEntrance = false;
  },
}));

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureKeys = new Set<string>();
      public readonly textures = {
        exists: (key: string) => this.textureKeys.has(key),
        remove: (key: string) => {
          this.textureKeys.delete(key);
          mockState.textureRemovedKeys.push(key);
        },
        createCanvas: (key: string) => {
          this.textureKeys.add(key);
          return {
            getContext: () => mockState.nextStageCtx,
            refresh: () => {},
          };
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {
            mockState.stageImageDestroyCalls += 1;
          },
        }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly scale = {
        on: () => {},
        off: () => {},
      };
      public readonly game = {
        get isBooted(): boolean {
          return mockState.gameBooted;
        },
        get isRunning(): boolean {
          return mockState.loopRunning;
        },
        get loop(): { readonly running: boolean } {
          return { running: mockState.loopRunning };
        },
        get canvas(): { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null {
          return mockState.canvas;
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
    Scale: {
      Events: {
        RESIZE: 'resize',
      },
    },
  },
}));

vi.mock('../src/render/battleStageAtmosphere', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/battleStageAtmosphere')>();
  return {
    ...actual,
    disposeBattleStageAtmosphereCaches: (
      ...args: Parameters<typeof actual.disposeBattleStageAtmosphereCaches>
    ) => {
      mockState.disposeAtmosphereCalls.push(args);
      if (mockState.throwOnDisposeAtmosphere) {
        throw new Error('simulated disposeBattleStageAtmosphereCaches failure');
      }
      return actual.disposeBattleStageAtmosphereCaches(...args);
    },
  };
});

vi.mock('../src/render/battleEntrance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/battleEntrance')>();
  return {
    ...actual,
    disposeBattleEntranceCaches: (
      ...args: Parameters<typeof actual.disposeBattleEntranceCaches>
    ) => {
      mockState.disposeEntranceCalls.push(args);
      if (mockState.throwOnDisposeEntrance) {
        throw new Error('simulated disposeBattleEntranceCaches failure');
      }
      return actual.disposeBattleEntranceCaches(...args);
    },
  };
});

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    releaseCreatureContextCache: (ctx: CanvasRenderingContext2D | null | undefined) => {
      mockState.releaseCreatureCtxCalls.push(ctx);
      if (mockState.throwOnReleaseCreatureCtx) {
        throw new Error('simulated releaseCreatureContextCache failure');
      }
      return actual.releaseCreatureContextCache(ctx);
    },
  };
});

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    releaseTileContextCaches: (ctx: CanvasRenderingContext2D | null | undefined) => {
      mockState.releaseTileCtxCalls.push(ctx);
      if (mockState.throwOnReleaseTileCtx) {
        throw new Error('simulated releaseTileContextCaches failure');
      }
      return actual.releaseTileContextCaches(ctx);
    },
  };
});

import { VIEWPORT } from '../src/render/coords';
import {
  disposeBattleStageAtmosphereCaches,
  drawFloorBattleDaisAtmosphere,
  type BattleStageAtmosphereParams,
} from '../src/render/battleStageAtmosphere';
import { disposeBattleEntranceCaches, BattleEntranceDirector } from '../src/render/battleEntrance';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeEmblemCaches } from '../src/render/emblems';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';

// =============================================================================
// Headless DOM & Canvas2D Instrumentation Harness (strict TS, zero `any`)
// =============================================================================

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  radialGradCalls: number;
  linearGradCalls: number;
  failRadialGrad: boolean;
  resetCounters(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const spy: SpyCanvas2D = {
    radialGradCalls: 0,
    linearGradCalls: 0,
    failRadialGrad: false,
    resetCounters() {
      spy.radialGradCalls = 0;
      spy.linearGradCalls = 0;
    },
    ctx: {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      get font() {
        return currentFont;
      },
      set font(v: string) {
        currentFont = v;
      },
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {
        fontStack.push(currentFont);
      },
      restore() {
        const prev = fontStack.pop();
        if (prev !== undefined) currentFont = prev;
      },
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      getLineDash: () => [],
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      roundRect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText() {},
      strokeText() {},
      measureText: (text: string) => ({ width: text.length * 7 }),
      createLinearGradient() {
        spy.linearGradCalls += 1;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        spy.radialGradCalls += 1;
        if (spy.failRadialGrad) {
          throw new Error('simulated radial gradient failure');
        }
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D,
  };
  return spy;
}

class FakeClassList {
  private readonly items = new Set<string>();
  public add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.items.add(t);
  }
  public remove(...tokens: string[]): void {
    for (const t of tokens) this.items.delete(t);
  }
  public toggle(token: string, force?: boolean): boolean {
    const want = force === undefined ? !this.items.has(token) : force;
    if (want) this.items.add(token);
    else this.items.delete(token);
    return want;
  }
  public contains(token: string): boolean {
    return this.items.has(token);
  }
  public syncFromString(raw: string): void {
    this.items.clear();
    for (const part of raw.split(/\s+/)) if (part) this.items.add(part);
  }
  public toString(): string {
    return [...this.items].join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public isConnected = true;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public title = '';
  public value = '';
  public type = '';
  public placeholder = '';
  public canvasSpy: SpyCanvas2D | null = null;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public get className(): string {
    return this.classList.toString();
  }
  public set className(val: string) {
    this.classList.syncFromString(val);
  }
  public get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }
  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement !== null) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    this.isConnected = false;
    this.parentElement?.removeChild(this);
  }
  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public querySelector(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) return child;
      const nested = child.querySelector(selector);
      if (nested !== null) return nested;
    }
    return null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const walk = (el: FakeElement): void => {
      for (const child of el.children) {
        if (cls !== null ? child.classList.contains(cls) : child.tagName.toLowerCase() === selector) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(1080, 12, 92, 28);
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createSpyCanvas2D();
    }
    return this.canvasSpy.ctx;
  }
  public focus(): void {}
  public blur(): void {}
}

interface InstalledTestDom {
  restore(): void;
}

const GLOBAL_KEYS = ['window', 'document', 'HTMLElement', 'localStorage'] as const;
let activeDom: InstalledTestDom | null = null;

function installTestDom(search = '?new=1&seed=10601'): InstalledTestDom {
  activeDom?.restore();
  activeDom = null;

  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const body = new FakeElement('body');
  const storage = new Map<string, string>();
  const fakeLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => storage.clear(),
  };

  const fakeDocument = {
    body,
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWindow = {
    location: { search },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    localStorage: fakeLocalStorage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: fakeLocalStorage, configurable: true, writable: true });

  const env: InstalledTestDom = {
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
      if (activeDom === env) {
        activeDom = null;
      }
    },
  };
  activeDom = env;
  return env;
}

const SAMPLE_ATMOSPHERE_PARAMS: BattleStageAtmosphereParams = {
  floor: 2,
  width: VIEWPORT.width,
  height: VIEWPORT.height,
  daisCx: 605,
  daisCy: 356,
  outerRx: 330,
  outerRy: 62,
  innerRx: 278,
  innerRy: 49,
  elapsedSec: 1.25,
  reducedMotion: true,
  reducedStimulus: false,
  isBoss: false,
};

interface ExploreSceneR106Access {
  stageCtx: CanvasRenderingContext2D | null;
  stageDirty: boolean;
  reducedMotion: boolean;
  usingDirectGameCanvas: boolean;
  pendingGpuWarmupStage: number;
  gpuWarmupCanvas: FakeElement | null;
  gpuWarmupReleaseFrames: number;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  battleVfxPrewarmed: boolean;
  battleEntrance: BattleEntranceDirector;
  haloTextAtlas: { dispose(): void } | null;
  vfx: { clear(releaseCaches?: boolean): void };
  handleDirectCanvasContextRestored(): void;
  releaseGpuWarmupCanvas(): void;
  teardownResources(disposeAudio: boolean): void;
  update(time: number, delta: number): void;
}

afterEach(() => {
  vi.restoreAllMocks();
  mockState.throwOnDisposeAtmosphere = false;
  mockState.throwOnReleaseCreatureCtx = false;
  mockState.throwOnReleaseTileCtx = false;
  mockState.throwOnDisposeEntrance = false;
  disposeBattleStageAtmosphereCaches();
  disposeBattleEntranceCaches();
  disposeTileCaches();
  disposeCreatureCaches();
  disposeEmblemCaches();
  activeDom?.restore();
  activeDom = null;
  mockState.reset();
});

// =============================================================================
// 1. [R104-2][P2]: handleDirectCanvasContextRestored atmosphere cache disposal
// =============================================================================

describe('[R104-2][P2] ExploreScene.handleDirectCanvasContextRestored battleStageAtmosphere disposal & fault isolation', () => {
  it('invokes disposeBattleStageAtmosphereCaches(stageCtx) to evict stale radial gradients & failure latches while preserving sibling contexts, and skips null stageCtx', () => {
    installTestDom('?new=1&seed=10601');
    const stageSpy = createSpyCanvas2D();
    const siblingSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR106Access;
    scene.create();

    try {
      // Warm ambient dais wash radial gradient caches on both stageCtx and an unrelated sibling context
      stageSpy.resetCounters();
      drawFloorBattleDaisAtmosphere(stageSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      drawFloorBattleDaisAtmosphere(siblingSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      const stageGradsAfterWarm = stageSpy.radialGradCalls;
      const siblingGradsAfterWarm = siblingSpy.radialGradCalls;
      expect(stageGradsAfterWarm).toBe(1);
      expect(siblingGradsAfterWarm).toBe(1);

      // Verify warm cache hits before context restore
      drawFloorBattleDaisAtmosphere(stageSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      drawFloorBattleDaisAtmosphere(siblingSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      expect(stageSpy.radialGradCalls).toBe(stageGradsAfterWarm);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsAfterWarm);

      // Trigger context restore on direct game canvas
      mockState.disposeAtmosphereCalls = [];
      access.usingDirectGameCanvas = true;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();

      // Must have called per-context disposeBattleStageAtmosphereCaches(stageCtx), never zero-arg global
      expect(mockState.disposeAtmosphereCalls).toContainEqual([stageSpy.ctx]);
      expect(mockState.disposeAtmosphereCalls).not.toContainEqual([]);

      // stageCtx radial gradient cache was evicted (next draw rebuilds), while siblingCtx stayed cached!
      drawFloorBattleDaisAtmosphere(stageSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      drawFloorBattleDaisAtmosphere(siblingSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      expect(stageSpy.radialGradCalls).toBe(stageGradsAfterWarm + 1);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsAfterWarm);

      // Also verify 5-failure circuit-breaker latch on stageCtx is reset by context restore
      stageSpy.failRadialGrad = true;
      for (let i = 0; i < 6; i += 1) {
        drawFloorBattleDaisAtmosphere(stageSpy.ctx, { ...SAMPLE_ATMOSPHERE_PARAMS, floor: 3 });
      }
      const gradsWhileLatched = stageSpy.radialGradCalls;
      stageSpy.failRadialGrad = false;
      // Latched context skips createRadialGradient before restore
      drawFloorBattleDaisAtmosphere(stageSpy.ctx, { ...SAMPLE_ATMOSPHERE_PARAMS, floor: 3 });
      expect(stageSpy.radialGradCalls).toBe(gradsWhileLatched);

      access.handleDirectCanvasContextRestored();
      drawFloorBattleDaisAtmosphere(stageSpy.ctx, { ...SAMPLE_ATMOSPHERE_PARAMS, floor: 3 });
      expect(stageSpy.radialGradCalls).toBe(gradsWhileLatched + 1);

      // When stageCtx is null, handleDirectCanvasContextRestored must NOT globally wipe siblingCtx
      mockState.disposeAtmosphereCalls = [];
      access.stageCtx = null;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(mockState.disposeAtmosphereCalls).toEqual([]);
      expect(access.stageDirty).toBe(true);
      drawFloorBattleDaisAtmosphere(siblingSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsAfterWarm);
    } finally {
      scene.dispose();
    }
  });

  it('isolates a throwing disposeBattleStageAtmosphereCaches stub during handleDirectCanvasContextRestored without aborting downstream resets', () => {
    installTestDom('?new=1&seed=10602');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR106Access;
    scene.create();

    try {
      const settleCanvas = new FakeElement('canvas');
      settleCanvas.width = VIEWPORT.width;
      settleCanvas.height = VIEWPORT.height;
      access.settlementBackdropCanvas = settleCanvas;
      access.settlementBackdropKey = 'r106-settle';

      const warmCanvas = new FakeElement('canvas');
      warmCanvas.width = 640;
      warmCanvas.height = 360;
      access.gpuWarmupCanvas = warmCanvas;
      access.gpuWarmupReleaseFrames = 2;

      access.usingDirectGameCanvas = true;
      access.battleVfxPrewarmed = true;
      access.stageDirty = false;

      const vfxClearSpy = vi.spyOn(access.vfx, 'clear');
      const invalidateSpy = vi.spyOn(access.battleEntrance, 'invalidateRenderCaches');

      mockState.disposeAtmosphereCalls = [];
      mockState.disposeEntranceCalls = [];
      mockState.throwOnDisposeAtmosphere = true;

      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();

      // Atmosphere disposer was invoked with stageCtx and its throw was isolated
      expect(mockState.disposeAtmosphereCalls).toContainEqual([stageSpy.ctx]);
      // Downstream resets all ran cleanly
      expect(mockState.disposeEntranceCalls).toContainEqual([stageSpy.ctx]);
      expect(invalidateSpy).toHaveBeenCalledWith(stageSpy.ctx);
      expect(vfxClearSpy).toHaveBeenCalledWith(true);
      expect(access.battleVfxPrewarmed).toBe(false);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(settleCanvas.width).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(warmCanvas.width).toBe(0);
      expect(access.stageDirty).toBe(true);
    } finally {
      mockState.throwOnDisposeAtmosphere = false;
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R104-2][P2] + dc72fb8e Note #2: releaseGpuWarmupCanvas warmCtx disposal
// =============================================================================

describe('[R104-2][P2] + dc72fb8e Note #2 ExploreScene.releaseGpuWarmupCanvas warmCtx atmosphere & tile cleanup', () => {
  it('invokes disposeBattleStageAtmosphereCaches(warmCtx) and releaseTileContextCaches(warmCtx) alongside creature/entrance disposers during natural post-Stage-27 release and evicts only warmCtx', () => {
    installTestDom('?new=1&seed=10603');
    const stageSpy = createSpyCanvas2D();
    const siblingSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR106Access;
    scene.create();

    try {
      // Warm sibling context so we confirm per-ctx isolation during warmup canvas release
      drawFloorBattleDaisAtmosphere(siblingSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      const siblingGradsBefore = siblingSpy.radialGradCalls;
      expect(siblingGradsBefore).toBe(1);

      // Run all 27 deferred GPU warmup stages (Stage 27 warms dungeon viewport + dais atmosphere on warmCtx)
      access.reducedMotion = true;
      let guard = 0;
      while (access.pendingGpuWarmupStage > 0 && guard < 40) {
        guard += 1;
        access.update(100 + guard * 20, 16.67);
      }
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupReleaseFrames).toBe(2);
      const warmCanvas = access.gpuWarmupCanvas;
      expect(warmCanvas).not.toBeNull();
      const warmSpy = warmCanvas!.canvasSpy;
      expect(warmSpy).not.toBeNull();
      const warmCtx = warmSpy!.ctx;

      // Ensure warmCtx actually has a cached atmosphere gradient before release
      drawFloorBattleDaisAtmosphere(warmCtx, SAMPLE_ATMOSPHERE_PARAMS);
      const warmGradsBeforeRelease = warmSpy!.radialGradCalls;
      drawFloorBattleDaisAtmosphere(warmCtx, SAMPLE_ATMOSPHERE_PARAMS);
      expect(warmSpy!.radialGradCalls).toBe(warmGradsBeforeRelease);

      mockState.disposeAtmosphereCalls = [];
      mockState.disposeEntranceCalls = [];
      mockState.releaseCreatureCtxCalls = [];
      mockState.releaseTileCtxCalls = [];

      // Advance the 2 deferred release frames so releaseGpuWarmupCanvas() fires naturally
      access.update(900, 16.67);
      access.update(920, 16.67);

      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(warmCanvas!.width).toBe(0);
      expect(warmCanvas!.height).toBe(0);

      // All four per-context render disposers ran with warmCtx
      expect(mockState.releaseCreatureCtxCalls).toContain(warmCtx);
      expect(mockState.releaseTileCtxCalls).toContain(warmCtx);
      expect(mockState.disposeEntranceCalls).toContainEqual([warmCtx]);
      expect(mockState.disposeAtmosphereCalls).toContainEqual([warmCtx]);

      // warmCtx atmosphere cache was evicted, while siblingCtx remained warm
      drawFloorBattleDaisAtmosphere(warmCtx, SAMPLE_ATMOSPHERE_PARAMS);
      drawFloorBattleDaisAtmosphere(siblingSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
      expect(warmSpy!.radialGradCalls).toBe(warmGradsBeforeRelease + 1);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsBefore);
    } finally {
      scene.dispose();
    }
  });

  it('isolates throwing per-ctx disposers in releaseGpuWarmupCanvas so every remaining disposer and canvas zeroing still complete', () => {
    installTestDom('?new=1&seed=10604');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR106Access;
    scene.create();

    try {
      const warmCanvas = new FakeElement('canvas');
      warmCanvas.width = 640;
      warmCanvas.height = 360;
      const warmCtx = warmCanvas.getContext('2d')!;
      access.gpuWarmupCanvas = warmCanvas;
      access.gpuWarmupReleaseFrames = 2;

      mockState.releaseCreatureCtxCalls = [];
      mockState.releaseTileCtxCalls = [];
      mockState.disposeEntranceCalls = [];
      mockState.disposeAtmosphereCalls = [];
      mockState.throwOnReleaseCreatureCtx = true;
      mockState.throwOnReleaseTileCtx = true;
      mockState.throwOnDisposeEntrance = true;
      mockState.throwOnDisposeAtmosphere = true;

      expect(() => access.releaseGpuWarmupCanvas()).not.toThrow();

      // Every single disposer was still attempted despite prior throws, AND canvas was zeroed & cleared
      expect(mockState.releaseCreatureCtxCalls).toEqual([warmCtx]);
      expect(mockState.releaseTileCtxCalls).toEqual([warmCtx]);
      expect(mockState.disposeEntranceCalls).toEqual([[warmCtx]]);
      expect(mockState.disposeAtmosphereCalls).toEqual([[warmCtx]]);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(warmCanvas.width).toBe(0);
      expect(warmCanvas.height).toBe(0);
    } finally {
      mockState.throwOnReleaseCreatureCtx = false;
      mockState.throwOnReleaseTileCtx = false;
      mockState.throwOnDisposeEntrance = false;
      mockState.throwOnDisposeAtmosphere = false;
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R104-2][P2]: teardownResources global atmosphere cache disposal (both paths)
// =============================================================================

describe('[R104-2][P2] ExploreScene.teardownResources global disposeBattleStageAtmosphereCaches() on main and post-SHUTDOWN paths', () => {
  it('invokes global disposeBattleStageAtmosphereCaches() on main teardown and post-SHUTDOWN (cleanedUp && disposeAudio) path, clearing all cached contexts', () => {
    installTestDom('?new=1&seed=10605');
    const stageSpy = createSpyCanvas2D();
    const otherSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR106Access;
    scene.create();

    // Warm atmosphere cache on stageCtx and an unrelated context
    stageSpy.resetCounters();
    drawFloorBattleDaisAtmosphere(stageSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
    drawFloorBattleDaisAtmosphere(otherSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
    expect(stageSpy.radialGradCalls).toBe(1);
    expect(otherSpy.radialGradCalls).toBe(1);

    // (a) Main teardown via SHUTDOWN: teardownResources(false)
    mockState.disposeAtmosphereCalls = [];
    access.teardownResources(false);
    expect(mockState.disposeAtmosphereCalls).toContainEqual([]);

    // Global disposal cleared BOTH stageCtx and otherCtx caches
    drawFloorBattleDaisAtmosphere(stageSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
    drawFloorBattleDaisAtmosphere(otherSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
    expect(stageSpy.radialGradCalls).toBe(2);
    expect(otherSpy.radialGradCalls).toBe(2);

    // (b) Redundant teardownResources(false) after already cleanedUp skips disposeAudio-gated block
    mockState.disposeAtmosphereCalls = [];
    access.teardownResources(false);
    expect(mockState.disposeAtmosphereCalls).toEqual([]);

    // (c) Post-SHUTDOWN DESTROY: teardownResources(true) hits cleanedUp && disposeAudio branch
    mockState.disposeAtmosphereCalls = [];
    access.teardownResources(true);
    expect(mockState.disposeAtmosphereCalls).toEqual([[]]);

    // Global disposal again cleared otherCtx cache
    drawFloorBattleDaisAtmosphere(otherSpy.ctx, SAMPLE_ATMOSPHERE_PARAMS);
    expect(otherSpy.radialGradCalls).toBe(3);
  });

  it('isolates throwing disposeBattleStageAtmosphereCaches() on both main teardown and post-SHUTDOWN DESTROY without blocking downstream cleanup', () => {
    installTestDom('?new=1&seed=10606');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR106Access;
    scene.create();

    const vfxClearSpy = vi.spyOn(access.vfx, 'clear');
    const haloDisposeSpy = access.haloTextAtlas ? vi.spyOn(access.haloTextAtlas, 'dispose') : null;

    // (a) Main teardown with throwing disposeBattleStageAtmosphereCaches()
    mockState.disposeAtmosphereCalls = [];
    mockState.textureRemovedKeys = [];
    mockState.stageImageDestroyCalls = 0;
    mockState.throwOnDisposeAtmosphere = true;

    expect(() => access.teardownResources(false)).not.toThrow();
    expect(mockState.disposeAtmosphereCalls).toContainEqual([]);
    expect(vfxClearSpy).toHaveBeenCalledWith(true);
    if (haloDisposeSpy !== null) {
      expect(haloDisposeSpy).toHaveBeenCalledTimes(1);
    }
    expect(mockState.stageImageDestroyCalls).toBe(1);
    expect(mockState.textureRemovedKeys).toContain('nightcodex-stage');

    // (b) Post-SHUTDOWN cleanedUp && disposeAudio path with throwing disposeBattleStageAtmosphereCaches()
    vfxClearSpy.mockClear();
    haloDisposeSpy?.mockClear();
    mockState.disposeAtmosphereCalls = [];

    expect(() => access.teardownResources(true)).not.toThrow();
    expect(mockState.disposeAtmosphereCalls).toEqual([[]]);
    expect(vfxClearSpy).toHaveBeenCalledWith(true);
    if (haloDisposeSpy !== null) {
      expect(haloDisposeSpy).toHaveBeenCalledTimes(1);
    }
  });
});

// =============================================================================
// 4. Static Redline & ExploreScene Protected Anchor Guard
// =============================================================================

describe('R106 static redline & protected ExploreScene anchor guard', () => {
  it('preserves all protected ExploreScene anchors and enforces zero redline violations', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(__filename, 'utf8');

    const suppressRe = new RegExp(`@ts-${'ignore'}|@ts-${'expect-error'}|eslint-${'disable'}`);
    const pureHexRe = new RegExp(`#(?:f{3}|f{6}|0{3}|0{6})\\b`, 'i');
    const mathRandomRe = new RegExp(`\\bMath\\.${'random'}\\s*\\(`);
    const shadowBlurRe = new RegExp(`\\bshadow${'Blur'}\\s*=`);

    for (const [name, src] of [
      ['ExploreScene.ts', sceneSrc],
      ['r106-atmosphere-context-restore.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not call Math.random`).not.toMatch(mathRandomRe);
      expect(src, `${name} must not assign shadowBlur`).not.toMatch(shadowBlurRe);
      expect(src, `${name} must not contain pure white/black hex`).not.toMatch(pureHexRe);
      expect(src, `${name} must not contain TS/ESLint suppressions`).not.toMatch(suppressRe);
    }

    expect(sceneSrc.match(/(?<!\bslot)\.width\s*=\s*0\b/g) ?? []).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height\s*=\s*0\b/g) ?? []).toHaveLength(1);
    expect(sceneSrc).not.toContain('secretRoomMode === false');
    expect(sceneSrc).toContain('mono12WidthCache.clear()');
    expect(sceneSrc).toContain('stageTextWidthCache.clear()');
    expect(sceneSrc).toContain('foeTrailHpByUid.clear()');
    expect(sceneSrc).toContain('foeTrailToneByUid.clear()');
    expect(sceneSrc).toContain('boundOutroUnitIds.clear()');
    expect(sceneSrc).toContain('railSpriteCache.clear()');
    expect(sceneSrc).toContain('altarBurst');
    expect(sceneSrc).toContain('lastResolvedBattleRef = null');
    expect(sceneSrc).toContain('this.vfx.clear(true);');
    expect(sceneSrc).toContain('chronicleModal?.destroy()');
  });
});
