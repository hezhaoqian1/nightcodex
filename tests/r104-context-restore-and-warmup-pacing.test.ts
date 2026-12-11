import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser + Render Cache Spies for R104 TDD Regression Suite
// =============================================================================

const mockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvas: null as { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null,
  drawCreatureCalls: 0,
  drawDungeonViewportCalls: 0,
  lastDungeonViewportSkipPlayer: undefined as boolean | undefined,
  drawAtmosphereCalls: 0,
  disposeCreatureCachesCalls: 0,
  releaseCreatureContextCacheCalls: [] as unknown[],
  disposeEmblemCachesCalls: 0,
  releaseTileContextCachesCalls: [] as unknown[],
  releaseTileFloorCacheCalls: [] as unknown[][],
  disposeBattleEntranceCachesCalls: [] as unknown[][],
  reset() {
    this.loopRunning = false;
    this.gameBooted = false;
    this.nextStageCtx = null;
    this.canvas = null;
    this.drawCreatureCalls = 0;
    this.drawDungeonViewportCalls = 0;
    this.lastDungeonViewportSkipPlayer = undefined;
    this.drawAtmosphereCalls = 0;
    this.disposeCreatureCachesCalls = 0;
    this.releaseCreatureContextCacheCalls = [];
    this.disposeEmblemCachesCalls = 0;
    this.releaseTileContextCachesCalls = [];
    this.releaseTileFloorCacheCalls = [];
    this.disposeBattleEntranceCachesCalls = [];
  },
}));

vi.mock('phaser', () => ({
  default: {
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
    Scale: {
      Events: {
        RESIZE: 'resize',
      },
    },
  },
}));

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    drawCreature: (...args: Parameters<typeof actual.drawCreature>) => {
      mockState.drawCreatureCalls += 1;
      return actual.drawCreature(...args);
    },
    disposeCreatureCaches: () => {
      mockState.disposeCreatureCachesCalls += 1;
      return actual.disposeCreatureCaches();
    },
    releaseCreatureContextCache: (ctx: CanvasRenderingContext2D | null | undefined) => {
      mockState.releaseCreatureContextCacheCalls.push(ctx);
      return actual.releaseCreatureContextCache(ctx);
    },
  };
});

vi.mock('../src/render/emblems', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/emblems')>();
  return {
    ...actual,
    disposeEmblemCaches: () => {
      mockState.disposeEmblemCachesCalls += 1;
      return actual.disposeEmblemCaches();
    },
  };
});

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    drawDungeonViewport: (...args: Parameters<typeof actual.drawDungeonViewport>) => {
      mockState.drawDungeonViewportCalls += 1;
      mockState.lastDungeonViewportSkipPlayer = args[5]?.skipPlayerToken;
      return actual.drawDungeonViewport(...args);
    },
    releaseTileContextCaches: (ctx: CanvasRenderingContext2D | null | undefined) => {
      mockState.releaseTileContextCachesCalls.push(ctx);
      return actual.releaseTileContextCaches(ctx);
    },
    releaseTileFloorCache: (...args: Parameters<typeof actual.releaseTileFloorCache>) => {
      mockState.releaseTileFloorCacheCalls.push(args);
      return actual.releaseTileFloorCache(...args);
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
      mockState.disposeBattleEntranceCachesCalls.push(args);
      return actual.disposeBattleEntranceCaches(...args);
    },
  };
});

vi.mock('../src/render/battleStageAtmosphere', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/battleStageAtmosphere')>();
  return {
    ...actual,
    drawFloorBattleDaisAtmosphere: (
      ...args: Parameters<typeof actual.drawFloorBattleDaisAtmosphere>
    ) => {
      mockState.drawAtmosphereCalls += 1;
      return actual.drawFloorBattleDaisAtmosphere(...args);
    },
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeEmblemCaches } from '../src/render/emblems';
import { disposeTileCaches } from '../src/render/tiles';
import { disposeBattleEntranceCaches, BattleEntranceDirector } from '../src/render/battleEntrance';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type Input, type RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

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
  saveDepth: number;
  linearGradCalls: number;
  radialGradCalls: number;
  measureTextCalls: number;
  failLinearGrad: boolean;
  readonly nonFinite: string[];
  resetCounters(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const checkFinite = (op: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        spy.nonFinite.push(`${op}:${String(n)}`);
      }
    }
  };
  const spy: SpyCanvas2D = {
    saveDepth: 0,
    linearGradCalls: 0,
    radialGradCalls: 0,
    measureTextCalls: 0,
    failLinearGrad: false,
    nonFinite: [],
    resetCounters() {
      spy.linearGradCalls = 0;
      spy.radialGradCalls = 0;
      spy.measureTextCalls = 0;
      spy.nonFinite.length = 0;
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
        spy.saveDepth += 1;
        fontStack.push(currentFont);
      },
      restore() {
        spy.saveDepth -= 1;
        const prev = fontStack.pop();
        if (prev !== undefined) currentFont = prev;
      },
      translate(x: number, y: number) {
        checkFinite('translate', [x, y]);
      },
      scale(x: number, y: number) {
        checkFinite('scale', [x, y]);
      },
      rotate(a: number) {
        checkFinite('rotate', [a]);
      },
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      getLineDash: () => [],
      clearRect() {},
      fillRect(x: number, y: number, w: number, h: number) {
        checkFinite('fillRect', [x, y, w, h]);
      },
      strokeRect(x: number, y: number, w: number, h: number) {
        checkFinite('strokeRect', [x, y, w, h]);
      },
      drawImage() {},
      beginPath() {},
      closePath() {},
      moveTo(x: number, y: number) {
        checkFinite('moveTo', [x, y]);
      },
      lineTo(x: number, y: number) {
        checkFinite('lineTo', [x, y]);
      },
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
        if (spy.failLinearGrad) {
          throw new Error('simulated lost linear gradient');
        }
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
  public throwOnZeroWidth = false;
  public throwOnZeroHeight = false;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public get width(): number {
    return this._width;
  }
  public set width(val: number) {
    if (val === 0 && this.throwOnZeroWidth) {
      throw new Error('simulated hostile canvas width=0 throw');
    }
    this._width = val;
    if (val > this.maxWidth) this.maxWidth = val;
  }
  public get height(): number {
    return this._height;
  }
  public set height(val: number) {
    if (val === 0 && this.throwOnZeroHeight) {
      throw new Error('simulated hostile canvas height=0 throw');
    }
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
  readonly createdCanvases: FakeElement[];
  restore(): void;
}

const GLOBAL_KEYS = ['window', 'document', 'HTMLElement', 'localStorage'] as const;
let activeDom: InstalledTestDom | null = null;

function installTestDom(search = '?new=1&seed=20270110'): InstalledTestDom {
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

  const fakeDocument = {
    body,
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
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

  const env: InstalledTestDom = {
    createdCanvases,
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

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function positionAdjacentToFirstEncounter(state: RunState): {
  readonly positioned: RunState;
  readonly dir: Direction;
} {
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  const w = state.dungeon.width;
  const h = state.dungeon.height;
  for (const enc of state.dungeon.encounters) {
    if (enc.resolved) continue;
    for (const dir of dirs) {
      const dx = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
      const dy = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
      const tx = enc.pos.x - dx;
      const ty = enc.pos.y - dy;
      if (tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
      const tile = state.dungeon.tiles[ty * w + tx];
      if (tile !== undefined && tile !== 'wall') {
        const positioned: RunState = {
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: { x: tx, y: ty },
          },
        };
        const entered = step(positioned, { type: 'move', dir }, CONTENT_PACK);
        if (entered.phase === 'battle' && entered.battle !== null) {
          return { positioned, dir };
        }
      }
    }
  }
  throw new Error('Failed to position adjacent to an encounter');
}

interface ExploreSceneR104Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  stageDirty: boolean;
  frameAccumSec: number;
  reducedMotion: boolean;
  usingDirectGameCanvas: boolean;
  fontAtlasPrewarmed: boolean;
  pendingGpuWarmupStage: number;
  gpuWarmupCanvas: FakeElement | null;
  gpuWarmupReleaseFrames: number;
  pendingFloorPrewarmSpecs: unknown[];
  pendingFloorPrewarmIndex: number;
  deferredWarmupStarveTicks: number;
  deferredWarmupPauseFrames: number;
  battleSpotlightCanvas: FakeElement | null;
  battleBackdropCanvas: FakeElement | null;
  battleBackdropKey: string;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  railSpriteCache: Map<string, FakeElement>;
  battleVfxPrewarmed: boolean;
  battleSurfacePrewarmAttempted: boolean;
  playerGlideFrom: { x: number; y: number } | null;
  playerGlideTo: { x: number; y: number } | null;
  playerGlideElapsedSec: number;
  playerGlideDurationSec: number;
  battleEntrance: BattleEntranceDirector;
  vfx: {
    clear(releaseCaches?: boolean): void;
    prewarm(w: number, h: number): void;
    bossVignetteCache?: { canvas: FakeElement; w: number; h: number } | null;
  };
  settlementOverlay: {
    isOpen(): boolean;
    update(settlement: unknown, codex: unknown, isPreview?: boolean, opts?: unknown): void;
  } | null;
  ensureBattleSurfacePrewarm(): boolean;
  handleDirectCanvasContextRestored(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  skipBattleEntrance(): void;
  refreshViewModel(): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  drawEnemyStatusPlate(...args: unknown[]): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: unknown,
    isWarmup?: boolean,
  ): void;
  teardownResources(disposeAudio: boolean): void;
  update(time: number, delta: number): void;
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeTileCaches();
  disposeCreatureCaches();
  disposeEmblemCaches();
  disposeBattleEntranceCaches();
  activeDom?.restore();
  activeDom = null;
  mockState.reset();
});

// =============================================================================
// 1. [R102-3][P2]: Complete handleDirectCanvasContextRestored cache eviction
// =============================================================================

describe('[R102-3][P2] ExploreScene handleDirectCanvasContextRestored full offscreen & per-ctx cache eviction', () => {
  it('evicts battleEntrance caches & measure ctx, resets VFX bossVignetteCache + battleVfxPrewarmed, releases settlementBackdropCanvas + gpuWarmupCanvas, zeroes/clears railSpriteCache (even with hostile throwing badge), and disposes creature/emblem caches', () => {
    installTestDom('?new=1&seed=10401');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = false;
    mockState.loopRunning = false;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR104Access;
    scene.create();

    try {
      // 1. Populate battleEntrance gradient & measure caches on stageCtx while entrance is active
      access.battleEntrance.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 8, y: 6 },
        playerWorldPos: { x: 5, y: 6 },
        enemyName: '镇碑兽尊',
        seed: 10401,
        floor: 3,
      });
      access.battleEntrance.update(1.1);
      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().phase).toBe('arrive');

      stageSpy.resetCounters();
      access.battleEntrance.drawOverlay(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height);
      const gradsAfterWarm = stageSpy.linearGradCalls;
      const measuresAfterWarm = stageSpy.measureTextCalls;
      expect(gradsAfterWarm).toBeGreaterThanOrEqual(1);
      expect(measuresAfterWarm).toBeGreaterThanOrEqual(2);
      // Confirm cache hit on second draw before context restore
      access.battleEntrance.drawOverlay(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(stageSpy.linearGradCalls).toBe(gradsAfterWarm);
      expect(stageSpy.measureTextCalls).toBe(measuresAfterWarm);

      // 2. Confirm VFX bossVignetteCache & battleVfxPrewarmed are populated
      expect(access.ensureBattleSurfacePrewarm()).toBe(true);
      expect(access.battleVfxPrewarmed).toBe(true);
      const oldVignetteCanvas = access.vfx.bossVignetteCache?.canvas ?? null;
      expect(oldVignetteCanvas).not.toBeNull();
      expect(oldVignetteCanvas!.width).toBe(VIEWPORT.width);

      // 3. Populate settlementBackdropCanvas, gpuWarmupCanvas, and railSpriteCache (valid + hostile throwing badge)
      const settleCanvas = new FakeElement('canvas');
      settleCanvas.width = VIEWPORT.width;
      settleCanvas.height = VIEWPORT.height;
      access.settlementBackdropCanvas = settleCanvas;
      access.settlementBackdropKey = 'settlement-key-r104';

      const warmCanvas = new FakeElement('canvas');
      warmCanvas.width = 640;
      warmCanvas.height = 360;
      access.gpuWarmupCanvas = warmCanvas;
      access.gpuWarmupReleaseFrames = 2;

      access.railSpriteCache.clear();
      const hostileBadge = new FakeElement('canvas');
      hostileBadge.width = 28;
      hostileBadge.height = 28;
      hostileBadge.throwOnZeroWidth = true;
      const validBadge = new FakeElement('canvas');
      validBadge.width = 28;
      validBadge.height = 28;
      access.railSpriteCache.set('hostile|echo|metal|left', hostileBadge);
      access.railSpriteCache.set('valid|corrode|wood|right', validBadge);

      const vfxClearSpy = vi.spyOn(access.vfx, 'clear');
      const invalidateSpy = vi.spyOn(access.battleEntrance, 'invalidateRenderCaches');

      mockState.disposeCreatureCachesCalls = 0;
      mockState.releaseCreatureContextCacheCalls = [];
      mockState.disposeEmblemCachesCalls = 0;
      mockState.releaseTileContextCachesCalls = [];
      mockState.releaseTileFloorCacheCalls = [];
      mockState.disposeBattleEntranceCachesCalls = [];

      // Trigger GPU context restore
      access.usingDirectGameCanvas = true;
      access.stageDirty = false;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();

      // (a) Existing stageCtx + tile floor release invariants preserved
      expect(mockState.releaseCreatureContextCacheCalls).toContain(stageSpy.ctx);
      expect(mockState.releaseTileContextCachesCalls).toContain(stageSpy.ctx);
      expect(mockState.releaseTileFloorCacheCalls).toHaveLength(1);
      expect(mockState.releaseTileFloorCacheCalls[0]).toEqual([]);

      // (b) Offscreen creature + emblem + battleEntrance caches evicted cleanly
      expect(mockState.disposeCreatureCachesCalls).toBe(1);
      expect(mockState.disposeEmblemCachesCalls).toBe(1);
      expect(mockState.disposeBattleEntranceCachesCalls).toContainEqual([stageSpy.ctx]);
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith(stageSpy.ctx);
      // Active battle entrance sequence MUST NOT be interrupted, while next draw re-creates gradient & re-measures text
      expect(access.battleEntrance.isActive()).toBe(true);
      access.battleEntrance.drawOverlay(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(stageSpy.linearGradCalls).toBeGreaterThan(gradsAfterWarm);
      expect(stageSpy.measureTextCalls).toBeGreaterThan(measuresAfterWarm);

      // (c) VFX bossVignetteCache evicted & battleVfxPrewarmed reset so next prewarm re-bakes cleanly
      expect(vfxClearSpy).toHaveBeenCalledWith(true);
      expect(access.battleVfxPrewarmed).toBe(false);
      expect(oldVignetteCanvas!.width).toBe(0);
      expect(oldVignetteCanvas!.height).toBe(0);
      expect(access.vfx.bossVignetteCache ?? null).toBeNull();

      // (d) settlementBackdropCanvas zeroed & cleared
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(settleCanvas.width).toBe(0);
      expect(settleCanvas.height).toBe(0);

      // (e) railSpriteCache zeroed & cleared via try/finally even when hostile badge throws on width=0
      expect(access.railSpriteCache.size).toBe(0);
      expect(hostileBadge.height).toBe(0);
      expect(validBadge.width).toBe(0);
      expect(validBadge.height).toBe(0);

      // (f) gpuWarmupCanvas zeroed & released, stageDirty re-armed
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(warmCanvas.width).toBe(0);
      expect(warmCanvas.height).toBe(0);
      expect(access.stageDirty).toBe(true);

      // (g) Subsequent ensureBattleSurfacePrewarm() re-bakes fresh bossVignetteCache
      expect(access.ensureBattleSurfacePrewarm()).toBe(true);
      expect(access.battleVfxPrewarmed).toBe(true);
      expect(access.vfx.bossVignetteCache?.canvas).not.toBeNull();
      expect(access.vfx.bossVignetteCache?.canvas).not.toBe(oldVignetteCanvas);

      // (h) teardownResources(true) also calls global disposeBattleEntranceCaches()
      mockState.disposeBattleEntranceCachesCalls = [];
      scene.dispose();
      expect(mockState.disposeBattleEntranceCachesCalls).toHaveLength(1);
      expect(mockState.disposeBattleEntranceCachesCalls[0]).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('isolates throwing hooks and minimal/partial stubs during handleDirectCanvasContextRestored without aborting downstream resets', () => {
    installTestDom('?new=1&seed=10402');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR104Access;
    scene.create();

    try {
      access.usingDirectGameCanvas = true;
      access.stageDirty = false;
      access.battleVfxPrewarmed = true;
      const settleCanvas = new FakeElement('canvas');
      settleCanvas.width = 1280;
      settleCanvas.height = 720;
      access.settlementBackdropCanvas = settleCanvas;
      access.settlementBackdropKey = 'hostile-settle';

      vi.spyOn(access.vfx, 'clear').mockImplementation(() => {
        throw new Error('simulated vfx.clear throw');
      });
      vi.spyOn(access.battleEntrance, 'invalidateRenderCaches').mockImplementation(() => {
        throw new Error('simulated invalidateRenderCaches throw');
      });

      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(access.battleVfxPrewarmed).toBe(false);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(settleCanvas.width).toBe(0);
      expect(access.stageDirty).toBe(true);
    } finally {
      scene.dispose();
    }

    // Minimal partial stub (missing vfx, battleEntrance, railSpriteCache, stageCtx)
    const partialScene = new ExploreScene();
    const rec = partialScene as unknown as Record<string, unknown>;
    rec.usingDirectGameCanvas = true;
    rec.stageCtx = null;
    rec.vfx = undefined;
    rec.battleEntrance = undefined;
    rec.railSpriteCache = undefined;
    rec.haloTextAtlas = undefined;
    rec.stageDirty = false;
    expect(() => (partialScene as unknown as ExploreSceneR104Access).handleDirectCanvasContextRestored()).not.toThrow();
    expect(rec.stageDirty).toBe(true);
    expect(rec.battleVfxPrewarmed).toBe(false);
    partialScene.dispose();
  });
});

// =============================================================================
// 2. [R103-Play-3][P2]: Deferred warmup pauses during battle entrance, fast-frame VFX,
//    floor transitions & settlement mount, and completes cleanly without starving
// =============================================================================

describe('[R103-Play-3][P2] Deferred warmup pauses during battle entrance, active VFX/glides, floor transitions & settlement mounts without starving', () => {
  it('pauses deferred GPU & floor warmup during active battle entrance (even on <13.3ms fast ticks & reducedMotion where didRedraw===false) and active walk glides, then resumes and completes cleanly once battle settles', () => {
    installTestDom('?new=1&seed=20270110');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR104Access;
    scene.create();

    try {
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.fontAtlasPrewarmed).toBe(false);

      // Advance 2 idle ticks so warmup is actively mid-flight (stage 3)
      access.reducedMotion = true;
      access.update(100, 16.67);
      access.update(120, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(3);

      // (a) Active exploration step glide on a fast 120Hz frame (8ms -> didRedraw === false!) MUST NOT advance warmup
      access.reducedMotion = false;
      access.stageDirty = false;
      access.frameAccumSec = 0;
      access.playerGlideFrom = { x: 2, y: 2 };
      access.playerGlideTo = { x: 3, y: 2 };
      access.playerGlideElapsedSec = 0.01;
      access.playerGlideDurationSec = 0.14;
      access.update(128, 8);
      expect(
        access.pendingGpuWarmupStage,
        'active step glide on fast <13.3ms tick (didRedraw===false) must not run deferred warmup',
      ).toBe(3);
      access.playerGlideFrom = null;
      access.playerGlideTo = null;

      // (b) Walk into Battle #1 early on seed=20270110 -> battleEntrance becomes active!
      const { positioned, dir } = positionAdjacentToFirstEncounter(access.runState!);
      access.runState = positioned;
      access.refreshViewModel();
      access.dispatch({ type: 'move', dir });
      expect(access.runState?.phase).toBe('battle');
      expect(access.battleEntrance.isActive()).toBe(true);

      const stageAtBattleEntry = access.pendingGpuWarmupStage;
      const railIdxAtBattleEntry = access.pendingFloorPrewarmIndex;

      // Tick through fast 8ms ticks (didRedraw === false), normal 16.67ms ticks, and reducedMotion ticks while entrance is active
      access.stageDirty = false;
      access.frameAccumSec = 0;
      for (let i = 0; i < 12; i += 1) {
        const dt = i % 2 === 0 ? 8 : 16.67;
        access.update(200 + i * 12, dt);
        expect(access.battleEntrance.isActive(), `entrance still active on tick ${i}`).toBe(true);
        expect(
          access.pendingGpuWarmupStage,
          `deferred GPU warmup must stay paused during active battle entrance (tick ${i}, dt=${dt})`,
        ).toBe(stageAtBattleEntry);
        expect(
          access.pendingFloorPrewarmIndex,
          `deferred floor rail prewarm must stay paused during active battle entrance (tick ${i}, dt=${dt})`,
        ).toBe(railIdxAtBattleEntry);
      }

      // Even with reducedMotion=true (didRedraw===false) while entrance is active -> STILL paused
      access.reducedMotion = true;
      access.stageDirty = false;
      access.update(400, 16.67);
      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(stageAtBattleEntry);

      // (c) Skip entrance -> battle settles into idle command turn; warmup resumes cleanly and finishes!
      access.skipBattleEntrance();
      expect(access.battleEntrance.isActive()).toBe(false);
      // Immediate post-skip redraw tick must not collide with warmup
      access.update(420, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(stageAtBattleEntry);

      // Subsequent idle battle ticks resume once battle-start VFX finishes and complete all warmup stages (no permanent starvation in battle!)
      for (let i = 0; i < 120 && (access.pendingGpuWarmupStage > 0 || access.pendingFloorPrewarmSpecs.length > 0); i += 1) {
        access.update(440 + i * 20, 16.67);
      }
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
    } finally {
      scene.dispose();
    }
  });

  it('pauses deferred warmup on floor transition and settlement overlay mount ticks (even when settlementOpen suppresses redraws), while completing deterministically in battle-only idle scenes', () => {
    installTestDom('?new=1&seed=20270110');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR104Access;
    scene.create();

    try {
      access.reducedMotion = true;
      expect(access.pendingGpuWarmupStage).toBe(1);

      // (a) Real floor transition via dispatch({ type: 'interact' }) on unlocked stairs
      const stairsPos = access.runState!.dungeon.stairsPos;
      access.runState = {
        ...access.runState!,
        phase: 'explore',
        battle: null,
        dungeon: {
          ...access.runState!.dungeon,
          stairsUnlocked: true,
          playerPos: { x: stairsPos.x, y: stairsPos.y },
          encounters: access.runState!.dungeon.encounters.map((enc) =>
            enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
          ),
        },
      };
      access.dispatch({ type: 'interact' });
      expect(access.runState?.floor).toBe(2);
      // Clear floor-descent callout VFX so we isolate deferredWarmupPauseFrames strictly
      access.vfx.clear();
      access.stageDirty = false;
      expect(access.deferredWarmupPauseFrames).toBeGreaterThanOrEqual(2);

      const stageBeforeDescentTick = access.pendingGpuWarmupStage;
      access.update(100, 16.67);
      expect(
        access.pendingGpuWarmupStage,
        'first tick immediately after floor transition must defer GPU warmup',
      ).toBe(stageBeforeDescentTick);
      access.update(120, 16.67);
      expect(
        access.pendingGpuWarmupStage,
        'second settle tick after floor transition must also defer GPU warmup',
      ).toBe(stageBeforeDescentTick);

      // After the 2 pause frames expire, warmup resumes cleanly on the very next idle tick
      access.update(140, 16.67);
      expect(access.pendingGpuWarmupStage).toBeGreaterThan(stageBeforeDescentTick);

      // (b) Settlement overlay mount pause (settlementOpen makes didRedraw === false!)
      const stageBeforeSettlement = access.pendingGpuWarmupStage;
      let settlementOpen = false;
      access.settlementOverlay = {
        isOpen: () => settlementOpen,
        update: (settlement: unknown) => {
          settlementOpen = settlement !== null;
        },
      };
      const gameoverRun: RunState = {
        ...access.runState!,
        phase: 'gameover',
        battle: null,
      };
      access.runState = gameoverRun;
      access.refreshViewModel();
      expect(settlementOpen).toBe(true);
      access.stageDirty = false;
      // On settlement mount tick (didRedraw === false), warmup MUST pause instead of piling onto mount!
      access.update(200, 16.67);
      expect(
        access.pendingGpuWarmupStage,
        'settlement overlay mount tick must pause deferred GPU warmup even when didRedraw===false',
      ).toBe(stageBeforeSettlement);

      // (c) Battle-only idle scene (no active entrance, no pause frames) MUST NOT starve warmup
      settlementOpen = false;
      const baseRun = createRun(20270110, { starterParty: STARTER_PARTY, content: CONTENT_PACK });
      const { positioned, dir } = positionAdjacentToFirstEncounter(baseRun);
      const battleRun = step(positioned, { type: 'move', dir }, CONTENT_PACK);
      expect(battleRun.phase).toBe('battle');
      access.runState = battleRun;
      access.battleEntrance.reset();
      access.deferredWarmupPauseFrames = 0;
      access.stageDirty = false;

      for (let i = 0; i < 60 && access.pendingGpuWarmupStage > 0; i += 1) {
        access.update(300 + i * 20, 16.67);
      }
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R101-Play-4][P2]: Split Stage 4 heavy renderBattleStage warmup into 2 lighter slices
// =============================================================================

describe('[R101-Play-4][P2] Deferred GPU warmup splits monolithic Stage 4 renderBattleStage into Stage 4 (units+rail) & Stage 27 (arena+plates)', () => {
  it('runs Stage 4 (combatants + plinths + turn-order rail, 0 dungeon viewport/dais/status-plate) and Stage 27 (arena backdrop + dais atmosphere + status plates, 0 creatures) across 27 balanced stages while keeping default renderBattleStage(..., true) intact', () => {
    const dom = installTestDom('?new=1&seed=10403');
    const stageSpy = createSpyCanvas2D();
    mockState.nextStageCtx = stageSpy.ctx;
    mockState.gameBooted = true;
    mockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR104Access;
    const renderBattleSpy = vi.spyOn(access, 'renderBattleStage');
    const enemyPlateSpy = vi.spyOn(access, 'drawEnemyStatusPlate');

    scene.create();

    try {
      access.reducedMotion = true;
      expect(access.pendingGpuWarmupStage).toBe(1);

      renderBattleSpy.mockClear();
      enemyPlateSpy.mockClear();
      mockState.drawCreatureCalls = 0;
      mockState.drawDungeonViewportCalls = 0;
      mockState.drawAtmosphereCalls = 0;

      interface StageTrace {
        readonly stage: number;
        readonly renderBattleCalls: number;
        readonly creatureCalls: number;
        readonly viewportCalls: number;
        readonly atmosphereCalls: number;
        readonly enemyPlateCalls: number;
        readonly new1280Canvases: number;
      }
      const traces: StageTrace[] = [];

      let guard = 0;
      while (access.pendingGpuWarmupStage > 0 && guard < 40) {
        guard += 1;
        const stage = access.pendingGpuWarmupStage;
        const prevBattle = renderBattleSpy.mock.calls.length;
        const prevPlate = enemyPlateSpy.mock.calls.length;
        const prevCreatures = mockState.drawCreatureCalls;
        const prevViewport = mockState.drawDungeonViewportCalls;
        const prevAtmo = mockState.drawAtmosphereCalls;
        const prev1280 = dom.createdCanvases.filter(
          (c) => c.maxWidth === VIEWPORT.width && c.maxHeight === VIEWPORT.height,
        ).length;

        access.update(100 + guard * 20, 16.67);

        const warmSpy = access.gpuWarmupCanvas?.canvasSpy ?? null;
        if (warmSpy !== null) {
          expect(warmSpy.saveDepth, `saveDepth balanced on stage ${stage}`).toBe(0);
          expect(warmSpy.nonFinite, `zero non-finite draw args on stage ${stage}`).toEqual([]);
        }

        const new1280 =
          dom.createdCanvases.filter(
            (c) => c.maxWidth === VIEWPORT.width && c.maxHeight === VIEWPORT.height,
          ).length - prev1280;

        traces.push({
          stage,
          renderBattleCalls: renderBattleSpy.mock.calls.length - prevBattle,
          creatureCalls: mockState.drawCreatureCalls - prevCreatures,
          viewportCalls: mockState.drawDungeonViewportCalls - prevViewport,
          atmosphereCalls: mockState.drawAtmosphereCalls - prevAtmo,
          enemyPlateCalls: enemyPlateSpy.mock.calls.length - prevPlate,
          new1280Canvases: new1280,
        });
      }

      // Total stages === 27 (Stage 4 split into Stage 4 units+rail & Stage 27 arena+plates)
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.gpuWarmupReleaseFrames).toBe(2);
      expect(traces).toHaveLength(27);

      // Stage 4: combatants + plinths + rail ONLY (0 dungeon viewport, 0 dais atmosphere, 0 enemy status plate!)
      const stage4 = traces.find((t) => t.stage === 4)!;
      expect(stage4).toBeDefined();
      expect(stage4.renderBattleCalls).toBe(1);
      expect(stage4.creatureCalls).toBeGreaterThan(0);
      expect(stage4.viewportCalls, 'Stage 4 must defer drawDungeonViewport to Stage 27').toBe(0);
      expect(stage4.atmosphereCalls, 'Stage 4 must defer dais atmosphere to Stage 27').toBe(0);
      expect(stage4.enemyPlateCalls, 'Stage 4 must defer enemy status plate to Stage 27').toBe(0);

      // Stage 27: arena backdrop + dais atmosphere + status plates ONLY (0 creatures, 0 renderBattleStage, 0 1280x720 canvases!)
      const stage27 = traces.find((t) => t.stage === 27)!;
      expect(stage27).toBeDefined();
      expect(stage27.renderBattleCalls).toBe(0);
      expect(stage27.creatureCalls, 'Stage 27 must draw 0 creatures').toBe(0);
      expect(stage27.viewportCalls, 'Stage 27 must warm drawDungeonViewport once').toBe(1);
      expect(mockState.lastDungeonViewportSkipPlayer).toBe(true);
      expect(stage27.atmosphereCalls, 'Stage 27 must warm dais atmosphere').toBeGreaterThanOrEqual(1);
      expect(stage27.enemyPlateCalls, 'Stage 27 must warm drawEnemyStatusPlate').toBe(1);
      expect(stage27.new1280Canvases, 'Stage 27 must allocate 0 1280x720 canvases').toBe(0);

      // Backwards-compatibility: direct renderBattleStage(..., isWarmup=true) still draws BOTH arena & combatants
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const directRec = createSpyCanvas2D();
      mockState.drawCreatureCalls = 0;
      mockState.drawDungeonViewportCalls = 0;
      mockState.drawAtmosphereCalls = 0;
      enemyPlateSpy.mockClear();
      access.renderBattleStage(directRec.ctx, previewBattle, VIEWPORT.width, VIEWPORT.height, false, null, true);
      expect(mockState.drawDungeonViewportCalls).toBe(1);
      expect(mockState.drawAtmosphereCalls).toBeGreaterThanOrEqual(1);
      expect(mockState.drawCreatureCalls).toBeGreaterThan(0);
      expect(enemyPlateSpy).toHaveBeenCalledTimes(1);
      expect(directRec.saveDepth).toBe(0);
      expect(directRec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Static Redline & Anchor Guard
// =============================================================================

describe('R104 static redline & protected ExploreScene anchor guard', () => {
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
      ['r104-context-restore-and-warmup-pacing.test.ts', testSrc],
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
