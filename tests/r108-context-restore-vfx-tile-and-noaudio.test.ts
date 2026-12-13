import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser + Render Cache Spies for R108 ([R106-2][P1] & [R107-Play-2])
// =============================================================================

const mockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvas: null as { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null,
  lastGameConfig: null as Record<string, unknown> | null,
  gameDestroyCalls: [] as boolean[],
  releaseVfxCtxCalls: [] as unknown[][],
  disposeTileCachesCalls: 0,
  releaseTileFloorCacheCalls: [] as unknown[][],
  releaseCreatureCtxCalls: [] as unknown[],
  releaseTileCtxCalls: [] as unknown[],
  disposeAtmosphereCalls: [] as unknown[][],
  disposeEntranceCalls: [] as unknown[][],
  throwOnReleaseVfxCtx: false,
  throwOnDisposeTileCaches: false,
  throwOnReleaseTileFloorCache: false,
  throwOnReleaseCreatureCtx: false,
  throwOnDisposeAtmosphere: false,
  reset() {
    this.loopRunning = false;
    this.gameBooted = false;
    this.nextStageCtx = null;
    this.canvas = null;
    this.lastGameConfig = null;
    this.gameDestroyCalls = [];
    this.releaseVfxCtxCalls = [];
    this.disposeTileCachesCalls = 0;
    this.releaseTileFloorCacheCalls = [];
    this.releaseCreatureCtxCalls = [];
    this.releaseTileCtxCalls = [];
    this.disposeAtmosphereCalls = [];
    this.disposeEntranceCalls = [];
    this.throwOnReleaseVfxCtx = false;
    this.throwOnDisposeTileCaches = false;
    this.throwOnReleaseTileFloorCache = false;
    this.throwOnReleaseCreatureCtx = false;
    this.throwOnDisposeAtmosphere = false;
  },
}));

vi.mock('phaser', () => ({
  default: {
    CANVAS: 1,
    Scale: {
      FIT: 3,
      CENTER_BOTH: 1,
      Events: {
        RESIZE: 'resize',
      },
    },
    Game: class MockPhaserGame {
      public readonly config: Record<string, unknown>;
      constructor(config: Record<string, unknown>) {
        this.config = config;
        mockState.lastGameConfig = config;
      }
      public destroy(removeCanvas: boolean): void {
        mockState.gameDestroyCalls.push(removeCanvas);
      }
    },
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => mockState.nextStageCtx,
          refresh: () => {},
        }),
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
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
  },
}));

vi.mock('../src/render/vfx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/vfx')>();
  return {
    ...actual,
    releaseVfxContextCaches: (
      ...args: Parameters<typeof actual.releaseVfxContextCaches>
    ) => {
      mockState.releaseVfxCtxCalls.push(args);
      if (mockState.throwOnReleaseVfxCtx) {
        throw new Error('simulated releaseVfxContextCaches failure');
      }
      return actual.releaseVfxContextCaches(...args);
    },
  };
});

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    disposeTileCaches: () => {
      mockState.disposeTileCachesCalls += 1;
      if (mockState.throwOnDisposeTileCaches) {
        throw new Error('simulated disposeTileCaches failure');
      }
      return actual.disposeTileCaches();
    },
    releaseTileFloorCache: (
      ...args: Parameters<typeof actual.releaseTileFloorCache>
    ) => {
      mockState.releaseTileFloorCacheCalls.push(args);
      if (mockState.throwOnReleaseTileFloorCache) {
        throw new Error('simulated releaseTileFloorCache failure');
      }
      return actual.releaseTileFloorCache(...args);
    },
    releaseTileContextCaches: (ctx: CanvasRenderingContext2D | null | undefined) => {
      mockState.releaseTileCtxCalls.push(ctx);
      return actual.releaseTileContextCaches(ctx);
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
      return actual.disposeBattleEntranceCaches(...args);
    },
  };
});

import { VIEWPORT } from '../src/render/coords';
import { disposeBattleEntranceCaches } from '../src/render/battleEntrance';
import { disposeBattleStageAtmosphereCaches } from '../src/render/battleStageAtmosphere';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeEmblemCaches } from '../src/render/emblems';
import { PALETTE } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import { BattleVfxDirector, releaseVfxContextCaches } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountNightcodexApp } from '../src/scenes/index';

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
  measureTextCalls: number;
  readonly drawImageSources: unknown[];
  resetCounters(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const spy: SpyCanvas2D = {
    radialGradCalls: 0,
    linearGradCalls: 0,
    measureTextCalls: 0,
    drawImageSources: [],
    resetCounters() {
      spy.radialGradCalls = 0;
      spy.linearGradCalls = 0;
      spy.measureTextCalls = 0;
      spy.drawImageSources.length = 0;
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
      drawImage(src: unknown) {
        spy.drawImageSources.push(src);
      },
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
      measureText: (text: string) => {
        spy.measureTextCalls += 1;
        return { width: text.length * 7 };
      },
      createLinearGradient() {
        spy.linearGradCalls += 1;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        spy.radialGradCalls += 1;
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
  private _width = 0;
  private _height = 0;
  public maxWidth = 0;
  public maxHeight = 0;
  public textContent = '';
  public title = '';
  public value = '';
  public type = '';
  public placeholder = '';
  public canvasSpy: SpyCanvas2D | null = null;
  public forceNullContext = false;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public get width(): number {
    return this._width;
  }
  public set width(val: number) {
    this._width = val;
    if (val > this.maxWidth) this.maxWidth = val;
  }
  public get height(): number {
    return this._height;
  }
  public set height(val: number) {
    this._height = val;
    if (val > this.maxHeight) this.maxHeight = val;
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
    if (kind !== '2d' || this.forceNullContext) return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createSpyCanvas2D();
    }
    return this.canvasSpy.ctx;
  }
  public focus(): void {}
  public blur(): void {}
}

interface InstalledTestDom {
  readonly createdCanvases: FakeElement[];
  failCanvasContext: boolean;
  restore(): void;
}

const GLOBAL_KEYS = ['window', 'document', 'HTMLElement', 'localStorage'] as const;
let activeDom: InstalledTestDom | null = null;

function installTestDom(search = '?new=1&seed=10801'): InstalledTestDom {
  activeDom?.restore();
  activeDom = null;

  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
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

  const env: InstalledTestDom = {
    createdCanvases,
    failCanvasContext: false,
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

  const fakeDocument = {
    body,
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        el.forceNullContext = env.failCanvasContext;
        createdCanvases.push(el);
      }
      return el;
    },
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

  activeDom = env;
  return env;
}

/**
 * Triggers a fresh deterministic hit impact flash + damage callout and draws both
 * world & overlay passes onto `ctx`, exercising BOTH `impactFlashGradientCacheByCtx`
 * and `TEXT_WIDTH_CACHE` in `src/render/vfx.ts`.
 * Using a fresh `BattleVfxDirector` per probe guarantees any cache hit comes strictly
 * from the module-level WeakMap caches rather than per-callout instance fields.
 */
function drawImpactFlashAndCalloutProbe(ctx: CanvasRenderingContext2D): void {
  const vfx = new BattleVfxDirector();
  vfx.setReducedMotion(false);
  vfx.setReducedStimulus(false);
  vfx.trigger(
    {
      id: 'r108-probe-hit',
      kind: 'hit',
      sourceId: 'a0',
      targetId: 'f0',
      value: 32,
      effectiveness: 'advantage',
      label: '32',
    },
    {
      sourcePos: { x: 340, y: 380 },
      targetPos: { x: 860, y: 360 },
      element: 'fire',
    },
  );
  vfx.update(0.06);
  vfx.draw(ctx, VIEWPORT.width, VIEWPORT.height, 'world');
  vfx.draw(ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
  vfx.clear(true);
}

interface ExploreSceneR108Access {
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
  backFoeMiniLayoutCtx: CanvasRenderingContext2D | null;
  backFoeMiniLayoutCache: Map<string, unknown>;
  mono12WidthCtx: CanvasRenderingContext2D | null;
  mono12WidthCache: Map<string, number>;
  stageTextWidthCtx: CanvasRenderingContext2D | null;
  stageTextWidthCache: Map<string, Map<string, number>>;
  stageTextWidthCount: number;
  canonicalFontCtx: CanvasRenderingContext2D | null;
  canonicalFontByRaw: Map<string, string>;
  vfx: { clear(releaseCaches?: boolean): void };
  handleDirectCanvasContextRestored(): void;
  releaseCachedTextMetricsForCtx(ctx: CanvasRenderingContext2D): void;
  releaseGpuWarmupCanvas(): void;
  redrawStage(): void;
  teardownResources(disposeAudio: boolean): void;
  update(time: number, delta: number): void;
}

afterEach(() => {
  vi.restoreAllMocks();
  mockState.throwOnReleaseVfxCtx = false;
  mockState.throwOnDisposeTileCaches = false;
  mockState.throwOnReleaseTileFloorCache = false;
  mockState.throwOnReleaseCreatureCtx = false;
  mockState.throwOnDisposeAtmosphere = false;
  if (typeof releaseVfxContextCaches === 'function') {
    try {
      releaseVfxContextCaches();
    } catch {
      // Ignore during BEFORE-RED verification when export does not yet exist.
    }
  }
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
// 1. [R106-2][P1]: releaseVfxContextCaches unit & defensive behavior
// =============================================================================

describe('[R106-2][P1] releaseVfxContextCaches per-context & global eviction + defensive guards', () => {
  it('evicts impactFlashGradientCacheByCtx and TEXT_WIDTH_CACHE for target ctx only, clears all on null/undefined, and survives hostile inputs', () => {
    const spyA = createSpyCanvas2D();
    const spyB = createSpyCanvas2D();

    // Cold draw populates both impactFlashGradientCacheByCtx and TEXT_WIDTH_CACHE on ctxA and ctxB
    drawImpactFlashAndCalloutProbe(spyA.ctx);
    drawImpactFlashAndCalloutProbe(spyB.ctx);
    const aGradsWarm = spyA.radialGradCalls;
    const aMeasuresWarm = spyA.measureTextCalls;
    const bGradsWarm = spyB.radialGradCalls;
    const bMeasuresWarm = spyB.measureTextCalls;
    expect(aGradsWarm).toBeGreaterThanOrEqual(1);
    expect(aMeasuresWarm).toBeGreaterThanOrEqual(1);
    expect(bGradsWarm).toBeGreaterThanOrEqual(1);
    expect(bMeasuresWarm).toBeGreaterThanOrEqual(1);

    // Confirm warm cache hits on a fresh BattleVfxDirector instance before release
    drawImpactFlashAndCalloutProbe(spyA.ctx);
    drawImpactFlashAndCalloutProbe(spyB.ctx);
    expect(spyA.radialGradCalls).toBe(aGradsWarm);
    expect(spyA.measureTextCalls).toBe(aMeasuresWarm);
    expect(spyB.radialGradCalls).toBe(bGradsWarm);
    expect(spyB.measureTextCalls).toBe(bMeasuresWarm);

    // Per-context release evicts ONLY ctxA; ctxB remains cached
    releaseVfxContextCaches(spyA.ctx);
    drawImpactFlashAndCalloutProbe(spyA.ctx);
    drawImpactFlashAndCalloutProbe(spyB.ctx);
    expect(spyA.radialGradCalls).toBeGreaterThan(aGradsWarm);
    expect(spyA.measureTextCalls).toBeGreaterThan(aMeasuresWarm);
    expect(spyB.radialGradCalls).toBe(bGradsWarm);
    expect(spyB.measureTextCalls).toBe(bMeasuresWarm);

    // Global release (undefined / null) evicts ctxB as well
    releaseVfxContextCaches();
    drawImpactFlashAndCalloutProbe(spyB.ctx);
    expect(spyB.radialGradCalls).toBeGreaterThan(bGradsWarm);
    expect(spyB.measureTextCalls).toBeGreaterThan(bMeasuresWarm);

    const bGradsAfterGlobal = spyB.radialGradCalls;
    const bMeasuresAfterGlobal = spyB.measureTextCalls;
    releaseVfxContextCaches(null);
    drawImpactFlashAndCalloutProbe(spyB.ctx);
    expect(spyB.radialGradCalls).toBeGreaterThan(bGradsAfterGlobal);
    expect(spyB.measureTextCalls).toBeGreaterThan(bMeasuresAfterGlobal);

    // Hostile / primitive / revoked proxy arguments must never throw
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    expect(() => releaseVfxContextCaches(undefined)).not.toThrow();
    expect(() => releaseVfxContextCaches(null)).not.toThrow();
    expect(() => releaseVfxContextCaches(42 as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(() => releaseVfxContextCaches('bad-ctx' as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(() => releaseVfxContextCaches(Symbol('bad') as unknown as CanvasRenderingContext2D)).not.toThrow();
    expect(() => releaseVfxContextCaches(revocable.proxy as unknown as CanvasRenderingContext2D)).not.toThrow();
  });
});

// =============================================================================
// 2. [R106-2][P1]: ExploreScene.handleDirectCanvasContextRestored complete eviction
// =============================================================================

describe('[R106-2][P1] ExploreScene.handleDirectCanvasContextRestored full tile, VFX & text-metric eviction', () => {
  it('evicts ExploreScene text metrics, per-ctx VFX caches (preserving sibling ctx), and tile lantern glow sprite via disposeTileCaches while preserving releaseTileFloorCache contract', () => {
    const dom = installTestDom('?new=1&seed=10801');
    const stageSpy = createSpyCanvas2D();
    const siblingSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR108Access;
    scene.create();

    try {
      // 1. Render dungeon viewport so 128x128 cachedLanternGlowSprite is allocated & cached
      stageSpy.resetCounters();
      access.redrawStage();
      const lanternCanvasesBefore = dom.createdCanvases.filter(
        (c) => c.maxWidth === 128 && c.maxHeight === 128,
      );
      expect(lanternCanvasesBefore.length).toBeGreaterThanOrEqual(1);
      const oldLanternCanvas = lanternCanvasesBefore[lanternCanvasesBefore.length - 1]!;
      expect(oldLanternCanvas.width).toBe(128);
      expect(oldLanternCanvas.height).toBe(128);

      // 2. Populate ExploreScene text metric caches bound to stageCtx
      access.backFoeMiniLayoutCtx = stageSpy.ctx;
      access.backFoeMiniLayoutCache.set('foe-key', { badgeW: 48 });
      access.mono12WidthCtx = stageSpy.ctx;
      access.mono12WidthCache.set('120/120', 49);
      access.stageTextWidthCtx = stageSpy.ctx;
      access.stageTextWidthCache.set('600 12px monospace', new Map([['蚀印', 24]]));
      access.stageTextWidthCount = 1;
      access.canonicalFontCtx = stageSpy.ctx;
      access.canonicalFontByRaw.set('600 12px monospace', '600 12px monospace');

      // 3. Populate module-level VFX caches on both stageCtx and siblingCtx
      stageSpy.resetCounters();
      siblingSpy.resetCounters();
      drawImpactFlashAndCalloutProbe(stageSpy.ctx);
      drawImpactFlashAndCalloutProbe(siblingSpy.ctx);
      const stageGradsWarm = stageSpy.radialGradCalls;
      const stageMeasuresWarm = stageSpy.measureTextCalls;
      const siblingGradsWarm = siblingSpy.radialGradCalls;
      const siblingMeasuresWarm = siblingSpy.measureTextCalls;
      expect(stageGradsWarm).toBeGreaterThanOrEqual(1);
      expect(stageMeasuresWarm).toBeGreaterThanOrEqual(1);

      // Confirm warm cache hits before context restore
      drawImpactFlashAndCalloutProbe(stageSpy.ctx);
      drawImpactFlashAndCalloutProbe(siblingSpy.ctx);
      expect(stageSpy.radialGradCalls).toBe(stageGradsWarm);
      expect(stageSpy.measureTextCalls).toBe(stageMeasuresWarm);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsWarm);
      expect(siblingSpy.measureTextCalls).toBe(siblingMeasuresWarm);

      // 4. Trigger GPU context restore on direct game canvas
      mockState.releaseVfxCtxCalls = [];
      mockState.disposeTileCachesCalls = 0;
      mockState.releaseTileFloorCacheCalls = [];
      access.usingDirectGameCanvas = true;
      access.stageDirty = false;

      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();

      // (a) ExploreScene text metric caches bound to stageCtx were evicted
      //     (canonicalFontByRaw dropped the stale entry before handleDirectCanvasContextRestored re-seeded FONT_MONO_12)
      expect(access.backFoeMiniLayoutCtx).toBeNull();
      expect(access.backFoeMiniLayoutCache.size).toBe(0);
      expect(access.mono12WidthCtx).toBeNull();
      expect(access.mono12WidthCache.size).toBe(0);
      expect(access.stageTextWidthCtx).toBeNull();
      expect(access.stageTextWidthCache.size).toBe(0);
      expect(access.stageTextWidthCount).toBe(0);
      expect(access.canonicalFontByRaw.has('600 12px monospace')).toBe(false);

      // (b) Per-context releaseVfxContextCaches(stageCtx) ran and evicted ONLY stageCtx
      expect(mockState.releaseVfxCtxCalls).toContainEqual([stageSpy.ctx]);
      expect(mockState.releaseVfxCtxCalls).not.toContainEqual([]);
      drawImpactFlashAndCalloutProbe(stageSpy.ctx);
      drawImpactFlashAndCalloutProbe(siblingSpy.ctx);
      expect(stageSpy.radialGradCalls).toBeGreaterThan(stageGradsWarm);
      expect(stageSpy.measureTextCalls).toBeGreaterThan(stageMeasuresWarm);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsWarm);
      expect(siblingSpy.measureTextCalls).toBe(siblingMeasuresWarm);

      // (c) Tile caches disposed (evicting 128x128 lantern glow sprite) AND R104/R5-B releaseTileFloorCache contract preserved
      expect(mockState.releaseTileFloorCacheCalls).toEqual([[]]);
      expect(mockState.disposeTileCachesCalls).toBe(1);
      expect(oldLanternCanvas.width).toBe(0);
      expect(oldLanternCanvas.height).toBe(0);

      // Next redraw allocates a fresh 128x128 lantern glow sprite canvas
      access.redrawStage();
      const lanternCanvasesAfter = dom.createdCanvases.filter(
        (c) => c.maxWidth === 128 && c.maxHeight === 128,
      );
      expect(lanternCanvasesAfter.length).toBeGreaterThan(lanternCanvasesBefore.length);
      const freshLanternCanvas = lanternCanvasesAfter[lanternCanvasesAfter.length - 1]!;
      expect(freshLanternCanvas).not.toBe(oldLanternCanvas);
      expect(freshLanternCanvas.width).toBe(128);
      expect(freshLanternCanvas.height).toBe(128);

      // (d) Null stageCtx must NOT call releaseVfxContextCaches (preserving siblingCtx)
      mockState.releaseVfxCtxCalls = [];
      access.stageCtx = null;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(mockState.releaseVfxCtxCalls).toEqual([]);
      expect(access.stageDirty).toBe(true);
      drawImpactFlashAndCalloutProbe(siblingSpy.ctx);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsWarm);
      expect(siblingSpy.measureTextCalls).toBe(siblingMeasuresWarm);
    } finally {
      scene.dispose();
    }
  });

  it('resets tripped tile offscreen failure latches (lanternGlow, vignette, staticDungeon) on handleDirectCanvasContextRestored so healthy offscreen caching recovers', () => {
    const dom = installTestDom('?new=1&seed=10802');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR108Access;

    // Force offscreen canvas getContext('2d') => null BEFORE first viewport draw so all 3 latches trip
    dom.failCanvasContext = true;
    scene.create();

    try {
      for (let i = 0; i < 6; i += 1) {
        access.redrawStage();
      }

      // Restore healthy offscreen contexts on the SAME document.createElement function
      dom.failCanvasContext = false;
      const canvasesWhileLatched = dom.createdCanvases.length;
      stageSpy.resetCounters();
      access.redrawStage();
      // While tripped, zero new tile offscreen canvases are created & zero offscreen drawImage blits occur
      expect(dom.createdCanvases.length).toBe(canvasesWhileLatched);
      const drawnCanvasesWhileLatched = stageSpy.drawImageSources.filter(
        (src): src is FakeElement => src instanceof FakeElement && src.tagName === 'CANVAS',
      );
      expect(drawnCanvasesWhileLatched).toHaveLength(0);

      // GPU context restore clears all 3 tile failure latches via disposeTileCaches()
      access.usingDirectGameCanvas = true;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();

      stageSpy.resetCounters();
      access.redrawStage();
      const drawnCanvasesAfterRestore = stageSpy.drawImageSources.filter(
        (src): src is FakeElement => src instanceof FakeElement && src.tagName === 'CANVAS',
      );
      // Static dungeon + viewport vignette + lantern glow sprites all recovered!
      expect(drawnCanvasesAfterRestore.length).toBeGreaterThanOrEqual(3);
      expect(
        dom.createdCanvases.slice(canvasesWhileLatched).some((c) => c.width === 128 && c.height === 128),
      ).toBe(true);
    } finally {
      dom.failCanvasContext = false;
      scene.dispose();
    }
  });

  it('isolates throwing releaseCachedTextMetricsForCtx, releaseVfxContextCaches, releaseTileFloorCache, and disposeTileCaches during handleDirectCanvasContextRestored', () => {
    installTestDom('?new=1&seed=10803');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR108Access;
    scene.create();

    try {
      const settleCanvas = new FakeElement('canvas');
      settleCanvas.width = VIEWPORT.width;
      settleCanvas.height = VIEWPORT.height;
      access.settlementBackdropCanvas = settleCanvas;
      access.settlementBackdropKey = 'r108-settle';

      const warmCanvas = new FakeElement('canvas');
      warmCanvas.width = 640;
      warmCanvas.height = 360;
      access.gpuWarmupCanvas = warmCanvas;
      access.gpuWarmupReleaseFrames = 2;

      access.usingDirectGameCanvas = true;
      access.battleVfxPrewarmed = true;
      access.stageDirty = false;

      const metricsSpy = vi
        .spyOn(access, 'releaseCachedTextMetricsForCtx')
        .mockImplementation(() => {
          throw new Error('simulated releaseCachedTextMetricsForCtx failure');
        });
      const vfxClearSpy = vi.spyOn(access.vfx, 'clear');

      mockState.releaseVfxCtxCalls = [];
      mockState.disposeTileCachesCalls = 0;
      mockState.releaseTileFloorCacheCalls = [];
      mockState.throwOnReleaseVfxCtx = true;
      mockState.throwOnReleaseTileFloorCache = true;
      mockState.throwOnDisposeTileCaches = true;

      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();

      // Every throwing disposer was attempted & isolated
      expect(metricsSpy).toHaveBeenCalledWith(stageSpy.ctx);
      expect(mockState.releaseVfxCtxCalls).toContainEqual([stageSpy.ctx]);
      expect(mockState.releaseTileFloorCacheCalls).toEqual([[]]);
      expect(mockState.disposeTileCachesCalls).toBe(1);

      // Downstream resets all ran cleanly
      expect(vfxClearSpy).toHaveBeenCalledWith(true);
      expect(access.battleVfxPrewarmed).toBe(false);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(settleCanvas.width).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(warmCanvas.width).toBe(0);
      expect(access.stageDirty).toBe(true);
    } finally {
      mockState.throwOnReleaseVfxCtx = false;
      mockState.throwOnReleaseTileFloorCache = false;
      mockState.throwOnDisposeTileCaches = false;
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R106-2][P1]: releaseGpuWarmupCanvas & teardownResources VFX cache eviction
// =============================================================================

describe('[R106-2][P1] ExploreScene.releaseGpuWarmupCanvas and teardownResources VFX cache release', () => {
  it('invokes releaseVfxContextCaches(warmCtx) during post-Stage-27 warmup release, evicting only warmCtx while preserving siblingCtx', () => {
    installTestDom('?new=1&seed=10804');
    const stageSpy = createSpyCanvas2D();
    const siblingSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR108Access;
    scene.create();

    try {
      drawImpactFlashAndCalloutProbe(siblingSpy.ctx);
      const siblingGradsBefore = siblingSpy.radialGradCalls;
      const siblingMeasuresBefore = siblingSpy.measureTextCalls;

      // Run all 27 deferred GPU warmup stages (Stage 18 runs BattleVfxDirector onto warmCtx)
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
      const warmSpy = warmCanvas!.canvasSpy!;
      const warmCtx = warmSpy.ctx;

      // Ensure warmCtx holds live cached entries in both VFX WeakMaps before release
      drawImpactFlashAndCalloutProbe(warmCtx);
      const warmGradsBeforeRelease = warmSpy.radialGradCalls;
      const warmMeasuresBeforeRelease = warmSpy.measureTextCalls;
      drawImpactFlashAndCalloutProbe(warmCtx);
      expect(warmSpy.radialGradCalls).toBe(warmGradsBeforeRelease);
      expect(warmSpy.measureTextCalls).toBe(warmMeasuresBeforeRelease);

      mockState.releaseVfxCtxCalls = [];
      access.update(900, 16.67);
      access.update(920, 16.67);

      expect(access.gpuWarmupCanvas).toBeNull();
      expect(warmCanvas!.width).toBe(0);
      expect(warmCanvas!.height).toBe(0);
      expect(mockState.releaseVfxCtxCalls).toContainEqual([warmCtx]);
      expect(mockState.releaseVfxCtxCalls).not.toContainEqual([]);

      // warmCtx VFX caches were evicted; siblingCtx stayed warm
      drawImpactFlashAndCalloutProbe(warmCtx);
      drawImpactFlashAndCalloutProbe(siblingSpy.ctx);
      expect(warmSpy.radialGradCalls).toBeGreaterThan(warmGradsBeforeRelease);
      expect(warmSpy.measureTextCalls).toBeGreaterThan(warmMeasuresBeforeRelease);
      expect(siblingSpy.radialGradCalls).toBe(siblingGradsBefore);
      expect(siblingSpy.measureTextCalls).toBe(siblingMeasuresBefore);
    } finally {
      scene.dispose();
    }
  });

  it('isolates throwing releaseVfxContextCaches & sibling disposers inside releaseGpuWarmupCanvas and still zeroes the canvas', () => {
    installTestDom('?new=1&seed=10805');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR108Access;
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
      mockState.releaseVfxCtxCalls = [];
      mockState.throwOnReleaseCreatureCtx = true;
      mockState.throwOnDisposeAtmosphere = true;
      mockState.throwOnReleaseVfxCtx = true;

      expect(() => access.releaseGpuWarmupCanvas()).not.toThrow();

      expect(mockState.releaseCreatureCtxCalls).toEqual([warmCtx]);
      expect(mockState.releaseTileCtxCalls).toEqual([warmCtx]);
      expect(mockState.disposeEntranceCalls).toEqual([[warmCtx]]);
      expect(mockState.disposeAtmosphereCalls).toEqual([[warmCtx]]);
      expect(mockState.releaseVfxCtxCalls).toEqual([[warmCtx]]);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(warmCanvas.width).toBe(0);
      expect(warmCanvas.height).toBe(0);
    } finally {
      mockState.throwOnReleaseCreatureCtx = false;
      mockState.throwOnDisposeAtmosphere = false;
      mockState.throwOnReleaseVfxCtx = false;
      scene.dispose();
    }
  });

  it('calls global releaseVfxContextCaches() on both main teardownResources(false) and post-SHUTDOWN teardownResources(true) with fault isolation', () => {
    installTestDom('?new=1&seed=10806');
    const stageSpy = createSpyCanvas2D();
    const otherSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR108Access;
    scene.create();

    drawImpactFlashAndCalloutProbe(otherSpy.ctx);
    const otherGradsWarm = otherSpy.radialGradCalls;
    const otherMeasuresWarm = otherSpy.measureTextCalls;

    mockState.releaseVfxCtxCalls = [];
    access.teardownResources(false);
    expect(mockState.releaseVfxCtxCalls).toContainEqual([]);

    drawImpactFlashAndCalloutProbe(otherSpy.ctx);
    expect(otherSpy.radialGradCalls).toBeGreaterThan(otherGradsWarm);
    expect(otherSpy.measureTextCalls).toBeGreaterThan(otherMeasuresWarm);

    mockState.releaseVfxCtxCalls = [];
    mockState.throwOnReleaseVfxCtx = true;
    expect(() => access.teardownResources(true)).not.toThrow();
    expect(mockState.releaseVfxCtxCalls).toEqual([[]]);
    mockState.throwOnReleaseVfxCtx = false;
  });
});

// =============================================================================
// 4. [R107-Play-2]: Phaser audio: { noAudio: true } eliminates unused 2nd AudioContext
// =============================================================================

describe('[R107-Play-2] Phaser GameConfig disables Phaser SoundManager AudioContext via audio: { noAudio: true }', () => {
  it('mountNightcodexApp passes audio: { noAudio: true } to Phaser.Game while preserving canvas renderer config', () => {
    installTestDom('?new=1&seed=10807');
    const root = new FakeElement('div');
    const handle = mountNightcodexApp(root as unknown as HTMLElement);

    expect(handle).not.toBeNull();
    expect(mockState.lastGameConfig).not.toBeNull();
    expect(mockState.lastGameConfig?.type).toBe(1);
    expect(mockState.lastGameConfig?.backgroundColor).toBe(PALETTE.bgAbyss);
    expect(mockState.lastGameConfig?.render).toEqual({ clearBeforeRender: false });
    expect(mockState.lastGameConfig?.audio).toEqual({ noAudio: true });

    handle?.destroy();
    expect(mockState.gameDestroyCalls).toEqual([true]);
  });

  it('verifies zero Phaser sound manager usage across src/ so NightcodexAudio remains the sole WebAudio context', () => {
    const srcRoot = path.resolve(__dirname, '../src');
    const tsFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && entry.name.endsWith('.ts')) {
          tsFiles.push(full);
        }
      }
    };
    walk(srcRoot);
    expect(tsFiles.length).toBeGreaterThan(0);

    const phaserSoundUsageRe = /\b(?:this|scene|game)\.sound\b|\bPhaser\.Sound\b|\bSoundManager\b/;
    for (const filePath of tsFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content, `${path.relative(srcRoot, filePath)} must not use Phaser sound`).not.toMatch(
        phaserSoundUsageRe,
      );
    }
  });
});

// =============================================================================
// 5. Static Redline & Protected Anchor Guard
// =============================================================================

describe('R108 static redline & protected anchor guard', () => {
  it('enforces zero shadowBlur literal in src/render/vfx.ts, preserves ExploreScene anchors, and enforces zero redline violations', () => {
    const vfxSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/vfx.ts'), 'utf8');
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const indexSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/index.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(__filename, 'utf8');

    const suppressRe = new RegExp(`@ts-${'ignore'}|@ts-${'expect-error'}|eslint-${'disable'}`);
    const pureHexRe = new RegExp(`#(?:f{3}|f{6}|0{3}|0{6})\\b`, 'i');
    const mathRandomRe = new RegExp(`\\bMath\\.${'random'}\\s*\\(`);
    const shadowBlurAssignRe = new RegExp(`\\bshadow${'Blur'}\\s*=`);
    const shadowBlurToken = `shadow${'Blur'}`;

    // CRITICAL INVARIANT: ZERO occurrences of literal substring shadowBlur anywhere in src/render/vfx.ts
    expect(vfxSrc, 'src/render/vfx.ts must have zero occurrences of shadowBlur').not.toContain(
      shadowBlurToken,
    );

    const vfxCodeWithoutComments = vfxSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(vfxCodeWithoutComments, 'src/render/vfx.ts code must not contain pure white/black hex').not.toMatch(
      pureHexRe,
    );

    for (const [name, src] of [
      ['src/render/vfx.ts', vfxSrc],
      ['src/scenes/ExploreScene.ts', sceneSrc],
      ['src/scenes/index.ts', indexSrc],
      ['tests/r108-context-restore-vfx-tile-and-noaudio.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not call Math.random`).not.toMatch(mathRandomRe);
      expect(src, `${name} must not assign shadowBlur`).not.toMatch(shadowBlurAssignRe);
      if (name !== 'src/render/vfx.ts') {
        expect(src, `${name} must not contain pure white/black hex`).not.toMatch(pureHexRe);
      }
      expect(src, `${name} must not contain TS/ESLint suppressions`).not.toMatch(suppressRe);
    }

    // Protected ExploreScene anchors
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
