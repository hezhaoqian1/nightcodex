import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserMockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  gameRunning: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvasRectCalls: 0,
  canvas: null as { getBoundingClientRect: () => DOMRect } | null,
}));

const r3Spies = vi.hoisted(() => ({
  releaseCreatureContextCache: vi.fn<(ctx: CanvasRenderingContext2D | null | undefined) => void>(),
  releaseCreatureTransientCaches: vi.fn<() => void>(),
  releaseTileFloorCache: vi.fn<
    (options?: { readonly preserveCanvasBacking?: boolean; readonly keepVignetteFloor?: number }) => void
  >(),
}));

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => phaserMockState.nextStageCtx,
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
          return phaserMockState.gameBooted;
        },
        get isRunning(): boolean {
          return phaserMockState.gameRunning;
        },
        get loop(): { readonly running: boolean } {
          return { running: phaserMockState.loopRunning };
        },
        get canvas(): { getBoundingClientRect: () => DOMRect } | null {
          return phaserMockState.canvas;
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
    releaseCreatureContextCache: (ctx: CanvasRenderingContext2D | null | undefined) => {
      r3Spies.releaseCreatureContextCache(ctx);
      actual.releaseCreatureContextCache(ctx);
    },
    releaseCreatureTransientCaches: () => {
      r3Spies.releaseCreatureTransientCaches();
      actual.releaseCreatureTransientCaches();
    },
  };
});

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    releaseTileFloorCache: (options?: {
      readonly preserveCanvasBacking?: boolean;
      readonly keepVignetteFloor?: number;
    }) => {
      if (options === undefined) {
        r3Spies.releaseTileFloorCache();
        actual.releaseTileFloorCache();
      } else {
        r3Spies.releaseTileFloorCache(options);
        actual.releaseTileFloorCache(options);
      }
    },
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { saveRunState } from '../src/save/storage';
import { createRun, step, type Direction, type Input, type RunState } from '../src/sim/index';
import { resolveVisualClanForSpecies } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, TurnOrderSlotView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM & Canvas2D Harness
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
  zeroClipCalls: number;
  gradCalls: number;
  fillRectCalls: number;
  strokeCalls: number;
  saveDepth: number;
  readonly drawImageSources: unknown[];
  resetCounters(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let pendingZeroRect = false;
  const spy: SpyCanvas2D = {
    zeroClipCalls: 0,
    gradCalls: 0,
    fillRectCalls: 0,
    strokeCalls: 0,
    saveDepth: 0,
    drawImageSources: [],
    resetCounters() {
      spy.zeroClipCalls = 0;
      spy.gradCalls = 0;
      spy.fillRectCalls = 0;
      spy.strokeCalls = 0;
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
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {
        spy.saveDepth += 1;
      },
      restore() {
        spy.saveDepth -= 1;
      },
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      clearRect() {},
      fillRect() {
        spy.fillRectCalls += 1;
      },
      strokeRect() {},
      drawImage(src: unknown) {
        spy.drawImageSources.push(src);
      },
      beginPath() {
        pendingZeroRect = false;
      },
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect(_x: number, _y: number, w: number, h: number) {
        pendingZeroRect = w === 0 && h === 0;
      },
      clip() {
        if (pendingZeroRect) {
          spy.zeroClipCalls += 1;
        }
      },
      fill() {},
      stroke() {
        spy.strokeCalls += 1;
      },
      fillText() {},
      strokeText() {},
      measureText: (text: string) => ({ width: text.length * 7 }),
      createLinearGradient() {
        spy.gradCalls += 1;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        spy.gradCalls += 1;
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D,
  };
  return spy;
}

class FakeClassList {
  private readonly items = new Set<string>();

  public add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.items.add(t);
    }
  }

  public remove(...tokens: string[]): void {
    for (const t of tokens) {
      this.items.delete(t);
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.items.add(token);
      return true;
    }
    if (force === false) {
      this.items.delete(token);
      return false;
    }
    if (this.items.has(token)) {
      this.items.delete(token);
      return false;
    }
    this.items.add(token);
    return true;
  }

  public contains(token: string): boolean {
    return this.items.has(token);
  }

  public syncFromString(raw: string): void {
    this.items.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) this.items.add(part);
    }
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
  public rect: DOMRect = makeDomRect(1080, 12, 92, 28);
  public getRectCalls = 0;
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

  public get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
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
    if (child.parentElement !== null) {
      child.parentElement.removeChild(child);
    }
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
    for (const c of this.children) {
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    this.isConnected = false;
    this.parentElement?.removeChild(this);
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  public querySelector(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested !== null) {
        return nested;
      }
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
    this.getRectCalls += 1;
    return this.rect;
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
  restore(): void;
}

const GLOBAL_KEYS = ['window', 'document', 'HTMLElement', 'localStorage'] as const;

function installTestDom(search = ''): InstalledTestDom {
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

  return {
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
    },
  };
}

const DEFAULT_STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function enterFirstBattle(seed = 2025): RunState {
  const state = createRun(seed, {
    starterParty: DEFAULT_STARTER_PARTY,
    content: CONTENT_PACK,
  });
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
          return entered;
        }
      }
    }
  }
  throw new Error(`Failed to reach first battle for seed ${seed}`);
}

interface ExploreSceneR5bAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  stageDirty: boolean;
  frameAccumSec: number;
  reducedMotion: boolean;
  fontAtlasPrewarmed: boolean;
  pendingGpuWarmupStage: number;
  pendingCodexButtonPosResolve: boolean;
  deferredWarmupStarveTicks: number;
  usingDirectGameCanvas: boolean;
  vfx: { prewarm(w: number, h: number): void };
  backFoeMiniLayoutCtx: CanvasRenderingContext2D | null;
  mono12WidthCtx: CanvasRenderingContext2D | null;
  stageTextWidthCtx: CanvasRenderingContext2D | null;
  cachedCodexButtonPos: { x: number; y: number } | null;
  gpuWarmupCanvas: FakeElement | null;
  gpuWarmupReleaseFrames: number;
  battleSpotlightCanvas: FakeElement | null;
  battleBackdropCanvas: FakeElement | null;
  pendingFloorPrewarmSpecs: CreatureRenderSpec[];
  pendingFloorPrewarmIndex: number;
  prewarmedStageCreatureKeys: Set<string>;
  railSpriteCache: Map<string, FakeElement>;
  backFoeMiniLayoutCache: Map<string, unknown>;
  stageTextWidthCache: Map<string, Map<string, number>>;
  stageTextWidthCount: number;
  codexModal: { releaseClosedCache?: () => void; isOpen: () => boolean } | null;
  playerWallBump: { dx: number; dy: number; elapsedSec: number; durationSec: number } | null;
  shouldSliceBootPrewarm(): boolean;
  prewarmFloorAssets(incremental?: boolean): void;
  prewarmSingleRailSprite(spec: CreatureRenderSpec): void;
  drainPendingFloorPrewarm(maxSpecs: number): number;
  advanceDeferredGpuWarmup(): boolean;
  flushPendingGpuWarmup(): void;
  flushPendingPrewarmForBattle(state: RunState): void;
  releaseFloorTransitionCaches(nextFloor?: number): void;
  refreshViewModel(): void;
  releaseGpuWarmupCanvas(): void;
  handleDirectCanvasContextRestored(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  redrawStage(): void;
  update(time: number, delta: number): void;
}

let activeDom: InstalledTestDom | null = null;

afterEach(() => {
  phaserMockState.loopRunning = false;
  phaserMockState.gameBooted = false;
  phaserMockState.gameRunning = false;
  phaserMockState.nextStageCtx = null;
  phaserMockState.canvasRectCalls = 0;
  phaserMockState.canvas = null;
  r3Spies.releaseCreatureContextCache.mockClear();
  r3Spies.releaseCreatureTransientCaches.mockClear();
  r3Spies.releaseTileFloorCache.mockClear();
  disposeTileCaches();
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. R5-B Cold-Boot Slicing (Live Loop + Real Phaser game.isBooted Boot)
// =============================================================================

describe('R5-B: Cold-boot prewarm slicing preserves r18 sync stageCtx prewarm while deferring rail sprites & 640x360 GPU/CJK/VFX warmup', () => {
  it.each([
    { label: 'live Phaser rAF loop (game.loop.running === true)', loopRunning: true, gameBooted: false },
    { label: 'real Chrome Phaser boot (game.isBooted === true before loop.start)', loopRunning: false, gameBooted: true },
  ])(
    'allocates 0 rail badges, 0 640x360 GPU warmup canvas, 0 1280x720 battle canvases, and 0 forced layout rects in create() under $label, then finishes cleanly across idle ticks',
    ({ loopRunning, gameBooted }) => {
      activeDom = installTestDom('?seed=5501');
      const stageSpy = createSpyCanvas2D();
      phaserMockState.nextStageCtx = stageSpy.ctx;
      phaserMockState.loopRunning = loopRunning;
      phaserMockState.gameBooted = gameBooted;
      phaserMockState.canvas = {
        getBoundingClientRect: () => {
          phaserMockState.canvasRectCalls += 1;
          return makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height);
        },
      };

      const uiContainer = new FakeElement('div');
      const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
      const access = scene as unknown as ExploreSceneR5bAccess;
      scene.create();

      try {
        // (1) r18 contract strictly preserved: prewarmCreatureRenderer ran synchronously onto stageCtx!
        expect(stageSpy.zeroClipCalls).toBeGreaterThanOrEqual(1);
        expect(stageSpy.gradCalls).toBeGreaterThan(0);
        expect(stageSpy.saveDepth).toBe(0);

        // Starter party draws across [42, 64, 84, 128] on stageCtx allocate ZERO new gradients!
        stageSpy.resetCounters();
        for (const speciesId of ['echo_eave', 'corrode_moss', 'ember_candle'] as const) {
          const visual = resolveVisualClanForSpecies(speciesId, CONTENT_PACK);
          const spec: CreatureRenderSpec = {
            speciesId,
            clan: visual.clan,
            element: visual.element,
            facing: 'right',
            isBoss: false,
          };
          for (const size of [42, 64, 84, 128] as const) {
            drawCreature(stageSpy.ctx, spec, 200, 200, size, 0.25);
          }
        }
        expect(stageSpy.gradCalls).toBe(0);

        // (2) ZERO synchronous 28x28 rail badges, ZERO 640x360 GPU warmup canvas, ZERO 1280x720 battle canvases,
        //     and ZERO forced synchronous layout getBoundingClientRect() during create()!
        const rail28AtCreate = activeDom.createdCanvases.filter(
          (c) => c.maxWidth === 28 && c.maxHeight === 28,
        );
        const gpu640AtCreate = activeDom.createdCanvases.filter(
          (c) => c.maxWidth === 640 && c.maxHeight === 360,
        );
        expect(rail28AtCreate).toHaveLength(0);
        expect(gpu640AtCreate).toHaveLength(0);
        expect(access.railSpriteCache.size).toBe(0);
        expect(access.gpuWarmupCanvas).toBeNull();
        expect(access.battleSpotlightCanvas).toBeNull();
        expect(access.battleBackdropCanvas).toBeNull();
        expect(access.fontAtlasPrewarmed).toBe(false);
        expect(access.pendingGpuWarmupStage).toBe(1);
        expect(access.pendingCodexButtonPosResolve).toBe(true);
        expect(phaserMockState.canvasRectCalls).toBe(0);
        expect(access.pendingFloorPrewarmSpecs.length).toBeGreaterThan(0);
        expect(access.pendingFloorPrewarmIndex).toBe(0);
        expect(access.stageDirty).toBe(false);

        // Switch to live rAF loop once Phaser Game.start() begins ticking
        phaserMockState.loopRunning = true;

        // (3) Dirty / active-VFX frame (didRedraw === true) skips deferred boot warmup completely!
        access.stageDirty = true;
        access.update(100, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(1);
        expect(access.gpuWarmupCanvas).toBeNull();

        access.stageDirty = false;
        access.playerWallBump = { dx: 1, dy: 0, elapsedSec: 0.01, durationSec: 0.14 };
        access.update(120, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(1);
        expect(access.gpuWarmupCanvas).toBeNull();
        access.playerWallBump = null;
        access.frameAccumSec = 0;

        // (4) Idle frames advance GPU warmup 1 micro-stage per idle tick: 1 -> 2 -> 3 -> 4 -> ... -> 26 -> done
        access.reducedMotion = true;

        // Idle tick 1 -> Stage 1 (battle spotlight 1280x720 ONLY; backdrop, codex rect & 640x360 still deferred!)
        access.update(200, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(2);
        expect(access.battleSpotlightCanvas).not.toBeNull();
        expect(access.battleBackdropCanvas).toBeNull();
        expect(access.pendingCodexButtonPosResolve).toBe(true);
        expect(access.gpuWarmupCanvas).toBeNull();
        expect(access.fontAtlasPrewarmed).toBe(false);

        // Idle tick 2 -> Stage 2 (battle backdrop 1280x720 + vfx.prewarm ONLY; codex rect & 640x360 still deferred!)
        access.update(220, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(3);
        expect(access.battleBackdropCanvas).not.toBeNull();
        expect(access.pendingCodexButtonPosResolve).toBe(true);
        expect(access.gpuWarmupCanvas).toBeNull();
        expect(access.fontAtlasPrewarmed).toBe(false);

        // Idle tick 3 -> Stage 3 (deferred codex rect probe ONLY; still 0 640x360 warmup canvas!)
        access.update(240, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(4);
        expect(access.pendingCodexButtonPosResolve).toBe(false);
        expect(access.gpuWarmupCanvas).toBeNull();
        expect(access.fontAtlasPrewarmed).toBe(false);

        // Idle tick 4 -> Stage 4 (allocates single 640x360 gpuWarmupCanvas + 4a renderBattleStage)
        access.update(260, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(5);
        expect(access.gpuWarmupCanvas).not.toBeNull();
        expect(access.gpuWarmupCanvas!.width).toBe(640);
        expect(access.gpuWarmupCanvas!.height).toBe(360);
        expect(access.gpuWarmupCanvas!.canvasSpy!.saveDepth).toBe(0);
        expect(access.gpuWarmupReleaseFrames).toBe(0);
        const warmCanvasRef = access.gpuWarmupCanvas!;

        // Idle ticks 5..25 -> Stages 5..25 reuse the exact same 640x360 canvas with saveDepth === 0
        for (let stage = 5; stage <= 25; stage += 1) {
          access.update(260 + (stage - 4) * 20, 16.67);
          expect(access.pendingGpuWarmupStage).toBe(stage + 1);
          expect(access.gpuWarmupCanvas).toBe(warmCanvasRef);
          expect(warmCanvasRef.canvasSpy!.saveDepth).toBe(0);
          expect(access.fontAtlasPrewarmed).toBe(false);
        }

        // Idle tick 26 -> Stage 26 completes GPU warmup, arms 2-frame release & marks stageDirty for 1x1 upload blit
        access.update(700, 16.67);
        expect(access.pendingGpuWarmupStage).toBe(0);
        expect(access.fontAtlasPrewarmed).toBe(true);
        expect(access.gpuWarmupReleaseFrames).toBe(2);
        expect(access.stageDirty).toBe(true);
        expect(warmCanvasRef.canvasSpy!.saveDepth).toBe(0);

        // Total 640x360 canvases created across ALL 26 micro-stages is strictly 1!
        const allGpu640 = activeDom.createdCanvases.filter(
          (c) => c.maxWidth === 640 && c.maxHeight === 360,
        );
        expect(allGpu640).toHaveLength(1);

        // (5) Next tick executes the 1x1 GPU upload blit onto stageCtx (gpuWarmupReleaseFrames 2 -> 1)
        stageSpy.resetCounters();
        access.update(720, 16.67);
        expect(access.gpuWarmupReleaseFrames).toBe(1);
        expect(access.stageDirty).toBe(false);
        expect(stageSpy.drawImageSources.includes(warmCanvasRef)).toBe(true);
        expect(stageSpy.drawImageSources.includes(access.battleBackdropCanvas)).toBe(true);
        expect(stageSpy.drawImageSources.includes(access.battleSpotlightCanvas)).toBe(true);

        // (6) Following idle tick releases gpuWarmupCanvas (calls releaseCreatureContextCache on warmCtx + zeroes size)
        //     AND starts draining pendingFloorPrewarmSpecs (<= 2 rail badges/frame, zero redundant stageCtx gradients!)
        stageSpy.resetCounters();
        r3Spies.releaseCreatureContextCache.mockClear();
        access.update(740, 16.67);
        expect(access.gpuWarmupReleaseFrames).toBe(0);
        expect(access.gpuWarmupCanvas).toBeNull();
        expect(warmCanvasRef.width).toBe(0);
        expect(warmCanvasRef.height).toBe(0);
        expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(warmCanvasRef.canvasSpy!.ctx);
        expect(access.pendingFloorPrewarmIndex).toBe(2);
        expect(access.railSpriteCache.size).toBe(2);
        expect(stageSpy.gradCalls).toBe(0);

        // Drain all remaining rail badges cleanly
        for (let i = 0; i < 40 && access.pendingFloorPrewarmSpecs.length > 0; i += 1) {
          access.update(400 + i * 20, 16.67);
        }
        expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
        expect(access.pendingFloorPrewarmIndex).toBe(0);
        expect(access.railSpriteCache.size).toBeGreaterThan(2);
      } finally {
        scene.dispose();
      }
    },
  );

  it('prepares battle surfaces & active combatants immediately on early battle entry without blocking on GPU Stages 2..6 or triggering Stage 1 FSL (even when pendingFloorPrewarmSpecs is empty)', () => {
    activeDom = installTestDom('?seed=2025');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;
    phaserMockState.canvas = {
      getBoundingClientRect: () => {
        phaserMockState.canvasRectCalls += 1;
        return makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height);
      },
    };

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    const vfxPrewarmSpy = vi.spyOn(access.vfx, 'prewarm');
    scene.create();

    try {
      // Immediately after create(): Stage 1..6 pending, battle canvases null, 0 FSL calls
      access.reducedMotion = true;
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.fontAtlasPrewarmed).toBe(false);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleSpotlightCanvas).toBeNull();
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.railSpriteCache.size).toBe(0);
      expect(phaserMockState.canvasRectCalls).toBe(0);

      // Early battle entry synchronously readies battle surfaces + active combatants ONLY:
      // ZERO getBoundingClientRect() FSL and ZERO blocking Stages 2..6!
      const battleRun = enterFirstBattle(2025);
      access.flushPendingPrewarmForBattle(battleRun);

      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.battleSpotlightCanvas).not.toBeNull();
      expect(vfxPrewarmSpy).toHaveBeenCalledTimes(1);
      expect(phaserMockState.canvasRectCalls).toBe(0);
      expect(access.pendingCodexButtonPosResolve).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.fontAtlasPrewarmed).toBe(false);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      for (const enemy of battleRun.battle!.enemies) {
        const hasEnemyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${enemy.speciesId}|`),
        );
        expect(hasEnemyRail, `Expected flushed rail sprite for ${enemy.speciesId}`).toBe(true);
      }
      for (const member of battleRun.party.members) {
        const hasAllyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${member.speciesId}|`),
        );
        expect(hasAllyRail, `Expected flushed rail sprite for ${member.speciesId}`).toBe(true);
      }

      // Edge case (e.g. after contextrestored): even when pendingFloorPrewarmSpecs is ALREADY empty,
      // flushPendingPrewarmForBattle() MUST still warm active battle stageCtx gradients + rail sprites!
      access.pendingFloorPrewarmSpecs = [];
      access.pendingFloorPrewarmIndex = 0;
      access.railSpriteCache.clear();
      access.usingDirectGameCanvas = true;
      access.handleDirectCanvasContextRestored();
      expect(access.prewarmedStageCreatureKeys.size).toBe(0);

      access.flushPendingPrewarmForBattle(battleRun);
      expect(phaserMockState.canvasRectCalls).toBe(0);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.fontAtlasPrewarmed).toBe(false);
      for (const enemy of battleRun.battle!.enemies) {
        const hasEnemyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${enemy.speciesId}|`),
        );
        expect(hasEnemyRail, `Expected post-restore rail sprite for ${enemy.speciesId}`).toBe(true);
      }
      for (const member of battleRun.party.members) {
        const hasAllyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${member.speciesId}|`),
        );
        expect(hasAllyRail, `Expected post-restore rail sprite for ${member.speciesId}`).toBe(true);
      }
      // Verify active combatants' stageCtx gradients were synchronously re-warmed (0 cold grad builds)
      stageSpy.resetCounters();
      for (const member of battleRun.party.members) {
        const visual = resolveVisualClanForSpecies(member.speciesId, CONTENT_PACK);
        drawCreature(
          stageSpy.ctx,
          { speciesId: member.speciesId, clan: visual.clan, element: visual.element, facing: 'right', isBoss: false },
          200,
          200,
          64,
          0,
        );
      }
      for (const enemy of battleRun.battle!.enemies) {
        const visual = resolveVisualClanForSpecies(enemy.speciesId, CONTENT_PACK);
        drawCreature(
          stageSpy.ctx,
          {
            speciesId: enemy.speciesId,
            clan: visual.clan,
            element: enemy.element ?? visual.element,
            facing: 'left',
            isBoss: battleRun.battle!.isBoss,
          },
          400,
          200,
          64,
          0,
        );
      }
      expect(stageSpy.gradCalls).toBe(0);

      // Subsequent idle ticks cleanly finish deferred Stages 1..26 (without duplicating vfx.prewarm!),
      // execute 1x1 GPU upload blit, and release gpuWarmupCanvas.
      access.stageDirty = false;
      for (let i = 0; i < 32; i += 1) {
        access.update(200 + i * 20, 16.67);
      }
      expect(vfxPrewarmSpy).toHaveBeenCalledTimes(1);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('guarantees explicit flushPendingGpuWarmup() executes 1x1 GPU upload blit BEFORE releasing gpuWarmupCanvas under reducedMotion = true (zero skipped blit, zero leak)', () => {
    activeDom = installTestDom('?seed=5508');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      access.reducedMotion = true;
      access.stageDirty = false;
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.gpuWarmupCanvas).toBeNull();

      // Explicit flushPendingGpuWarmup() completes Stages 1..6 and MUST arm stageDirty = true
      access.flushPendingGpuWarmup();
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupCanvas).not.toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(2);
      expect(access.stageDirty).toBe(true);
      const flushedWarmCanvas = access.gpuWarmupCanvas!;

      // Even if a caller cleared stageDirty externally, gpuWarmupCanvas MUST NOT release before a real 1x1 blit!
      access.stageDirty = false;
      stageSpy.resetCounters();
      access.update(100, 16.67);
      expect(access.gpuWarmupCanvas).toBe(flushedWarmCanvas);
      expect(access.gpuWarmupReleaseFrames).toBe(2);
      expect(access.stageDirty).toBe(true);
      expect(stageSpy.drawImageSources.includes(flushedWarmCanvas)).toBe(false);

      // Next tick executes the real 1x1 drawImage upload blit onto stageCtx and decrements 2 -> 1
      stageSpy.resetCounters();
      access.update(120, 16.67);
      expect(stageSpy.drawImageSources.includes(flushedWarmCanvas)).toBe(true);
      expect(stageSpy.drawImageSources.includes(access.battleBackdropCanvas)).toBe(true);
      expect(stageSpy.drawImageSources.includes(access.battleSpotlightCanvas)).toBe(true);
      expect(access.gpuWarmupReleaseFrames).toBe(1);
      expect(access.gpuWarmupCanvas).toBe(flushedWarmCanvas);
      expect(access.stageDirty).toBe(false);

      // Following idle tick under reducedMotion = true finishes releasing gpuWarmupCanvas cleanly (zero leak!)
      r3Spies.releaseCreatureContextCache.mockClear();
      access.update(140, 16.67);
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(flushedWarmCanvas.width).toBe(0);
      expect(flushedWarmCanvas.height).toBe(0);
      expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(flushedWarmCanvas.canvasSpy!.ctx);

      // Stub stageCtx lacking drawImage must still decrement and release without leaking forever
      const stubWarmCanvas = new FakeElement('canvas');
      stubWarmCanvas.width = 640;
      stubWarmCanvas.height = 360;
      access.gpuWarmupCanvas = stubWarmCanvas;
      access.gpuWarmupReleaseFrames = 2;
      access.stageDirty = true;
      const noDrawImageCtx = { ...createSpyCanvas2D().ctx, drawImage: undefined } as unknown as CanvasRenderingContext2D;
      access.stageCtx = noDrawImageCtx;
      access.update(160, 16.67);
      expect(access.gpuWarmupReleaseFrames).toBe(1);
      access.update(180, 16.67);
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(stubWarmCanvas.width).toBe(0);
      expect(stubWarmCanvas.height).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('keeps synchronous prewarm fallback in stopped-loop headless mode without duplicating Stage 1 surface prewarm', () => {
    activeDom = installTestDom('?seed=5502');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = false;
    phaserMockState.gameBooted = false;
    phaserMockState.gameRunning = false;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    const vfxPrewarmSpy = vi.spyOn(access.vfx, 'prewarm');
    scene.create();

    try {
      expect(access.shouldSliceBootPrewarm()).toBe(false);
      expect(vfxPrewarmSpy).toHaveBeenCalledTimes(1);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupCanvas).not.toBeNull();
      expect(access.gpuWarmupCanvas!.width).toBe(640);
      expect(access.gpuWarmupCanvas!.height).toBe(360);
      // Frame 0 redrawStage() in create() already performed the real 1x1 GPU upload blit;
      // gpuWarmupReleaseFrames counts down across 2 subsequent update() ticks before releasing.
      expect(stageSpy.drawImageSources.includes(access.gpuWarmupCanvas)).toBe(true);
      expect(access.gpuWarmupReleaseFrames).toBe(2);
      expect(access.battleSpotlightCanvas).not.toBeNull();
      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.railSpriteCache.size).toBeGreaterThan(0);
      expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
    } finally {
      scene.dispose();
    }
  });

  it('releases 640x360 gpuWarmupCanvas cleanly if getContext(2d) returns null on Stage 3..6 (zero offscreen leak)', () => {
    activeDom = installTestDom('?seed=5506');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      access.reducedMotion = true;
      // Stages 1..4 allocate the 640x360 gpuWarmupCanvas
      access.update(100, 16.67);
      access.update(120, 16.67);
      access.update(140, 16.67);
      access.update(160, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(5);
      const leakedCandidate = access.gpuWarmupCanvas!;
      expect(leakedCandidate).not.toBeNull();
      expect(leakedCandidate.width).toBe(640);
      expect(leakedCandidate.height).toBe(360);

      // Simulate context loss on gpuWarmupCanvas right before Stage 5
      leakedCandidate.forceNullContext = true;
      access.update(180, 16.67);

      expect(access.gpuWarmupCanvas).toBeNull();
      expect(leakedCandidate.width).toBe(0);
      expect(leakedCandidate.height).toBe(0);
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('self-heals cleanly when a restricted/stub Canvas2D API throws in GPU warmup Stage 1, Stage 2, or Stage 3 (zero infinite re-throw, zero 640x360 canvas leak)', () => {
    for (const failStage of [1, 2, 3] as const) {
      activeDom = installTestDom(`?seed=551${failStage}`);
      const stageSpy = createSpyCanvas2D();
      phaserMockState.nextStageCtx = stageSpy.ctx;
      phaserMockState.loopRunning = true;

      const uiContainer = new FakeElement('div');
      const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
      const access = scene as unknown as ExploreSceneR5bAccess;
      scene.create();

      try {
        access.reducedMotion = true;
        let warmCanvasRef: FakeElement | null = null;
        if (failStage === 1) {
          // Make Stage 1 battle spotlight canvas throw on createRadialGradient
          const origCreateEl = (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement;
          (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement = (tag: string) => {
            const el = origCreateEl(tag);
            if (tag.toLowerCase() === 'canvas') {
              const origGetCtx = el.getContext.bind(el);
              el.getContext = (kind: string) => {
                const ctx = origGetCtx(kind);
                if (ctx !== null && el.width === VIEWPORT.width && el.height === VIEWPORT.height) {
                  warmCanvasRef = el;
                  (ctx as unknown as { createRadialGradient: () => never }).createRadialGradient = () => {
                    throw new Error('simulated restricted stage1 createRadialGradient');
                  };
                }
                return ctx;
              };
            }
            return el;
          };
          expect(() => access.update(100, 16.67)).not.toThrow();
        } else if (failStage === 2) {
          // Stages 1..3 complete normally (battle spotlight, backdrop+vfx, codex rect)
          access.update(100, 16.67);
          access.update(120, 16.67);
          access.update(140, 16.67);
          expect(access.pendingGpuWarmupStage).toBe(4);
          // Make the next 640x360 warmup canvas throw on createRadialGradient during Stage 4
          const origCreateEl = (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement;
          (globalThis.document as unknown as { createElement: (tag: string) => FakeElement }).createElement = (tag: string) => {
            const el = origCreateEl(tag);
            if (tag.toLowerCase() === 'canvas') {
              const origGetCtx = el.getContext.bind(el);
              el.getContext = (kind: string) => {
                const ctx = origGetCtx(kind);
                if (ctx !== null && el.width === 640 && el.height === 360) {
                  warmCanvasRef = el;
                  (ctx as unknown as { createRadialGradient: () => never }).createRadialGradient = () => {
                    throw new Error('simulated restricted createRadialGradient');
                  };
                }
                return ctx;
              };
            }
            return el;
          };
          expect(() => access.update(160, 16.67)).not.toThrow();
        } else {
          // Stages 1..4 complete normally to allocate 640x360 gpuWarmupCanvas,
          // then break setLineDash + strokeText before Stage 5
          access.update(100, 16.67);
          access.update(120, 16.67);
          access.update(140, 16.67);
          expect(access.pendingGpuWarmupStage).toBe(4);
          access.update(160, 16.67);
          expect(access.pendingGpuWarmupStage).toBe(5);
          warmCanvasRef = access.gpuWarmupCanvas!;
          expect(warmCanvasRef).not.toBeNull();
          expect(warmCanvasRef.width).toBe(640);
          expect(warmCanvasRef.height).toBe(360);
          const warmCtx = warmCanvasRef.canvasSpy!.ctx as unknown as {
            setLineDash: () => never;
            strokeText: () => never;
            stroke: () => never;
          };
          warmCtx.setLineDash = () => {
            throw new Error('simulated restricted setLineDash');
          };
          warmCtx.strokeText = () => {
            throw new Error('simulated restricted strokeText');
          };
          warmCtx.stroke = () => {
            throw new Error('simulated restricted stroke');
          };
          expect(() => access.update(180, 16.67)).not.toThrow();
        }

        // Self-healed state: warmup permanently aborted, failing canvas zeroed & released
        expect(access.pendingGpuWarmupStage).toBe(0);
        expect(access.fontAtlasPrewarmed).toBe(true);
        expect(access.gpuWarmupCanvas).toBeNull();
        expect(access.gpuWarmupReleaseFrames).toBe(0);
        expect(warmCanvasRef).not.toBeNull();
        expect(warmCanvasRef!.width).toBe(0);
        expect(warmCanvasRef!.height).toBe(0);
        expect(stageSpy.saveDepth).toBe(0);

        // Subsequent idle update() ticks MUST NOT throw or re-allocate 640x360 warmup canvas!
        expect(() => access.update(160, 16.67)).not.toThrow();
        expect(() => access.update(180, 16.67)).not.toThrow();
        expect(access.pendingGpuWarmupStage).toBe(0);
        expect(access.gpuWarmupCanvas).toBeNull();
      } finally {
        scene.dispose();
        if (activeDom !== null) {
          activeDom.restore();
          activeDom = null;
        }
      }
    }

    // Explicit flushPendingGpuWarmup() also self-heals cleanly if Stage 4 strokeText throws
    activeDom = installTestDom('?seed=5514');
    const stageSpy4 = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy4.ctx;
    phaserMockState.loopRunning = true;
    const uiContainer4 = new FakeElement('div');
    const scene4 = new ExploreScene({ uiContainer: uiContainer4 as unknown as HTMLElement });
    const access4 = scene4 as unknown as ExploreSceneR5bAccess;
    scene4.create();
    try {
      access4.reducedMotion = true;
      access4.update(100, 16.67);
      access4.update(120, 16.67);
      access4.update(140, 16.67);
      access4.update(160, 16.67);
      expect(access4.pendingGpuWarmupStage).toBe(5);
      const warmRef4 = access4.gpuWarmupCanvas!;
      (warmRef4.canvasSpy!.ctx as unknown as { strokeText: () => never }).strokeText = () => {
        throw new Error('simulated restricted strokeText in flush');
      };
      expect(() => access4.flushPendingGpuWarmup()).not.toThrow();
      expect(access4.pendingGpuWarmupStage).toBe(0);
      expect(access4.fontAtlasPrewarmed).toBe(true);
      expect(access4.gpuWarmupCanvas).toBeNull();
      expect(access4.gpuWarmupReleaseFrames).toBe(0);
      expect(warmRef4.width).toBe(0);
      expect(warmRef4.height).toBe(0);
    } finally {
      scene4.dispose();
    }
  });

  it('readies battle surfaces & active combatants without blocking Stages 2..6 or FSL on first turn when resuming a mid-battle save under live boot', () => {
    activeDom = installTestDom('');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = false;
    phaserMockState.canvas = {
      getBoundingClientRect: () => {
        phaserMockState.canvasRectCalls += 1;
        return makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height);
      },
    };

    const savedBattle = enterFirstBattle(2025);
    const saved = saveRunState(savedBattle);
    expect(saved.ok).toBe(true);

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      // Mid-battle resume starts directly in battle with sliced warmup pending and 0 FSL
      expect(access.runState?.phase).toBe('battle');
      expect(access.fontAtlasPrewarmed).toBe(false);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(phaserMockState.canvasRectCalls).toBe(0);

      // Clear battle surfaces & rail sprites to prove first turn readies them lightly
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.railSpriteCache.clear();

      // First battle turn (prevState.phase === 'battle' -> nextState.phase === 'battle')
      // readies surfaces & combatants WITHOUT blocking GPU Stages 2..6 or triggering FSL!
      phaserMockState.loopRunning = true;
      const curBattle = access.runState!;
      const nextBattle = step(curBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const flushBattleState: RunState =
        nextBattle.phase === 'battle' && nextBattle.battle !== null
          ? nextBattle
          : { ...curBattle, tick: curBattle.tick + 1 };
      access.updatePresentationState({ type: 'use_skill', skillIndex: 0 }, curBattle, flushBattleState, null);

      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.battleSpotlightCanvas).not.toBeNull();
      expect(phaserMockState.canvasRectCalls).toBe(0);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.fontAtlasPrewarmed).toBe(false);
      expect(access.gpuWarmupCanvas).toBeNull();
      for (const enemy of flushBattleState.battle!.enemies) {
        const hasEnemyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${enemy.speciesId}|`),
        );
        expect(hasEnemyRail, `Expected flushed rail sprite on resumed battle for ${enemy.speciesId}`).toBe(true);
      }
      for (const member of flushBattleState.party.members) {
        const hasAllyRail = [...access.railSpriteCache.keys()].some((k) =>
          k.startsWith(`${member.speciesId}|`),
        );
        expect(hasAllyRail, `Expected flushed rail sprite on resumed battle for ${member.speciesId}`).toBe(true);
      }

      // Subsequent idle frames safely finish all remaining GPU warmup stages & release gpuWarmupCanvas
      access.reducedMotion = true;
      access.stageDirty = false;
      for (let i = 0; i < 32; i += 1) {
        access.update(200 + i * 20, 16.67);
      }
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('never starves deferred GPU warmup or gpuWarmupCanvas release at <=24 FPS (delta=45ms, reducedMotion=false)', () => {
    activeDom = installTestDom('?seed=5507');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      access.reducedMotion = false;
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.deferredWarmupStarveTicks).toBe(0);

      // Tick 1 at 45ms (>= 41.67ms 24fps interval): pure idle redraw sets starve counter to 1
      access.update(45, 45);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.deferredWarmupStarveTicks).toBe(1);

      // Tick 2 at 45ms: bounded starvation guard advances Stage 1 -> 2 and resets starve counter
      access.update(90, 45);
      expect(access.pendingGpuWarmupStage).toBe(2);
      expect(access.deferredWarmupStarveTicks).toBe(0);

      // Continue ticking at 45ms: ALL 6 GPU warmup stages complete, 640x360 canvas is uploaded & released,
      // and all pending rail badges drain to 0 with zero permanent starvation!
      let capturedWarmCanvas: FakeElement | null = null;
      for (let i = 3; i <= 80; i += 1) {
        access.update(i * 45, 45);
        if (capturedWarmCanvas === null && access.gpuWarmupCanvas !== null) {
          capturedWarmCanvas = access.gpuWarmupCanvas;
        }
      }
      expect(capturedWarmCanvas).not.toBeNull();
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(capturedWarmCanvas!.width).toBe(0);
      expect(capturedWarmCanvas!.height).toBe(0);
      expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
      expect(access.railSpriteCache.size).toBeGreaterThan(0);
      expect(access.deferredWarmupStarveTicks).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. R3-B Memory & Cache Release Hooks in ExploreScene.ts
// =============================================================================

describe('R3-B: ExploreScene releases transient badgeCtx gradients and floor/restart caches cleanly', () => {
  it('calls releaseCreatureContextCache(badgeCtx) immediately after drawing 28x28 rail badges in prewarmSingleRailSprite and drawFixedTurnOrderRail', () => {
    activeDom = installTestDom('?seed=5503');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      // (a) prewarmSingleRailSprite() draws 28x28 badgeCtx and immediately releases its creature gradient cache
      access.railSpriteCache.clear();
      r3Spies.releaseCreatureContextCache.mockClear();

      const spec: CreatureRenderSpec = {
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'metal',
        facing: 'right',
        isBoss: false,
      };
      access.prewarmSingleRailSprite(spec);

      const badgeCanvas = access.railSpriteCache.get('echo_eave|echo|metal|right');
      expect(badgeCanvas).toBeDefined();
      const badgeSpy = badgeCanvas!.canvasSpy!;
      expect(badgeSpy.saveDepth).toBe(0);
      expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(badgeSpy.ctx);

      // Non-vacuous proof: badgeCtx has ZERO cached gradients after release (drawing at size=64 builds fresh gradients!)
      badgeSpy.resetCounters();
      drawCreature(badgeSpy.ctx, spec, 14, 14, 64, 0);
      expect(badgeSpy.gradCalls).toBeGreaterThan(0);

      // (b) drawFixedTurnOrderRail() cache-miss path also releases badgeCtx immediately after drawing
      access.railSpriteCache.clear();
      r3Spies.releaseCreatureContextCache.mockClear();

      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const railSlots: readonly TurnOrderSlotView[] = [
        {
          instanceId: 'a0',
          speciesId: 'corrode_moss',
          name: '苔蚀兽',
          side: 'ally',
          clan: 'corrode',
          element: 'wood',
          isCurrent: true,
          spd: 14,
        },
        {
          instanceId: 'f0',
          speciesId: 'seal_stele',
          name: '碑印兽',
          side: 'foe',
          clan: 'seal',
          element: 'earth',
          isCurrent: false,
          spd: 11,
        },
      ];
      const railBattle: BattleView = { ...previewBattle, turnOrder: railSlots };
      const drawCtxSpy = createSpyCanvas2D();
      access.drawFixedTurnOrderRail(drawCtxSpy.ctx, railBattle, railBattle.foes[0] ?? null, false);

      expect(access.railSpriteCache.size).toBe(2);
      expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledTimes(2);
      for (const cachedBadge of access.railSpriteCache.values()) {
        expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(cachedBadge.canvasSpy!.ctx);
      }
    } finally {
      scene.dispose();
    }
  });

  it('clears floor/transient caches on launchHubRun(), floor_descended, and restart while preserving LRU-governed stageCtx creature gradients (0 cold rebuilds), and still evicts stageCtx on contextrestored & dispose()', () => {
    activeDom = installTestDom('?seed=5504');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      const codexReleaseSpy = vi.spyOn(access.codexModal!, 'releaseClosedCache');
      const assertZeroColdPartyGradientRebuilds = (contextLabel: string) => {
        stageSpy.resetCounters();
        for (const speciesId of ['echo_eave', 'corrode_moss', 'ember_candle'] as const) {
          const visual = resolveVisualClanForSpecies(speciesId, CONTENT_PACK);
          drawCreature(
            stageSpy.ctx,
            { speciesId, clan: visual.clan, element: visual.element, facing: 'right', isBoss: false },
            200,
            200,
            64,
            0,
          );
        }
        expect(stageSpy.gradCalls, `Expected 0 cold stageCtx gradient builds after ${contextLabel}`).toBe(0);
      };

      const seedAndResetSpies = () => {
        access.backFoeMiniLayoutCache.set('stale-mini-layout', { width: 100 });
        access.stageTextWidthCache.set('12px mono', new Map([['气血', 24]]));
        access.stageTextWidthCount = 1;
        codexReleaseSpy.mockClear();
        r3Spies.releaseTileFloorCache.mockClear();
        r3Spies.releaseCreatureTransientCaches.mockClear();
        r3Spies.releaseCreatureContextCache.mockClear();
      };

      const warmKeyCountBefore = access.prewarmedStageCreatureKeys.size;
      expect(warmKeyCountBefore).toBeGreaterThan(0);

      // (a) launchHubRun() in live-loop mode clears floor/transient caches while preserving stageCtx LRU gradients
      phaserMockState.loopRunning = true;
      seedAndResetSpies();
      access.launchHubRun({ seedOverride: 9001 });

      expect(codexReleaseSpy).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
        preserveCanvasBacking: true,
        keepVignetteFloor: 1,
      });
      expect(r3Spies.releaseCreatureTransientCaches).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseCreatureContextCache).not.toHaveBeenCalledWith(stageSpy.ctx);
      expect(access.backFoeMiniLayoutCache.size).toBe(0);
      expect(access.stageTextWidthCache.size).toBe(0);
      expect(access.stageTextWidthCount).toBe(0);
      expect(access.prewarmedStageCreatureKeys.size).toBeGreaterThanOrEqual(warmKeyCountBefore);
      assertZeroColdPartyGradientRebuilds('launchHubRun');

      // (b) updatePresentationState() on floor_descended clears transient caches & preserves stageCtx gradients
      const baseState = access.runState!;
      const descendedState: RunState = {
        ...baseState,
        floor: baseState.floor + 1,
        lastEvents: [{ type: 'floor_descended', floor: baseState.floor + 1, isBossFloor: false }],
      };
      seedAndResetSpies();
      access.updatePresentationState({ type: 'descend' }, baseState, descendedState, null);

      expect(codexReleaseSpy).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
        preserveCanvasBacking: true,
        keepVignetteFloor: descendedState.floor,
      });
      expect(r3Spies.releaseCreatureTransientCaches).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseCreatureContextCache).not.toHaveBeenCalledWith(stageSpy.ctx);
      expect(access.backFoeMiniLayoutCache.size).toBe(0);
      expect(access.stageTextWidthCache.size).toBe(0);
      expect(access.stageTextWidthCount).toBe(0);
      expect(access.prewarmedStageCreatureKeys.size).toBeGreaterThanOrEqual(warmKeyCountBefore);
      assertZeroColdPartyGradientRebuilds('floor_descended');

      // (c) updatePresentationState() on restart clears transient caches & preserves stageCtx gradients
      const restartedState = createRun(9002, { starterParty: DEFAULT_STARTER_PARTY, maxFloors: 5 });
      seedAndResetSpies();
      access.updatePresentationState({ type: 'restart' }, descendedState, restartedState, null);

      expect(codexReleaseSpy).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
        preserveCanvasBacking: true,
        keepVignetteFloor: restartedState.floor,
      });
      expect(r3Spies.releaseCreatureTransientCaches).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseCreatureContextCache).not.toHaveBeenCalledWith(stageSpy.ctx);
      expect(access.backFoeMiniLayoutCache.size).toBe(0);
      expect(access.stageTextWidthCache.size).toBe(0);
      expect(access.stageTextWidthCount).toBe(0);
      expect(access.prewarmedStageCreatureKeys.size).toBeGreaterThanOrEqual(warmKeyCountBefore);
      assertZeroColdPartyGradientRebuilds('restart');

      // (c2) Direct releaseFloorTransitionCaches() without valid positive integer floor preserves backing without keepVignetteFloor
      for (const invalidFloor of [undefined, 0, -2, 1.5, Number.NaN] as const) {
        r3Spies.releaseTileFloorCache.mockClear();
        access.releaseFloorTransitionCaches(invalidFloor);
        expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledTimes(1);
        expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
          preserveCanvasBacking: true,
        });
      }

      // (d) handleDirectCanvasContextRestored() STILL strictly drops stale stageCtx creature gradient cache
      //     AND performs full zero-arg releaseTileFloorCache() so corrupted backing is never preserved across context loss
      const restoreVisual = resolveVisualClanForSpecies('corrode_moss', CONTENT_PACK);
      drawCreature(
        stageSpy.ctx,
        {
          speciesId: 'corrode_moss',
          clan: restoreVisual.clan,
          element: restoreVisual.element,
          facing: 'right',
          isBoss: false,
        },
        200,
        200,
        64,
        0,
      );
      r3Spies.releaseCreatureContextCache.mockClear();
      r3Spies.releaseTileFloorCache.mockClear();
      access.usingDirectGameCanvas = true;
      access.handleDirectCanvasContextRestored();
      expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(stageSpy.ctx);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith();
      expect(access.prewarmedStageCreatureKeys.size).toBe(0);
      stageSpy.resetCounters();
      drawCreature(
        stageSpy.ctx,
        {
          speciesId: 'corrode_moss',
          clan: restoreVisual.clan,
          element: restoreVisual.element,
          facing: 'right',
          isBoss: false,
        },
        200,
        200,
        64,
        0,
      );
      expect(stageSpy.gradCalls).toBeGreaterThan(0);

      // (e) dispose() STILL strictly calls releaseCreatureContextCache(stageCtx)
      r3Spies.releaseCreatureContextCache.mockClear();
      scene.dispose();
      expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(stageSpy.ctx);
      expect(access.prewarmedStageCreatureKeys.size).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('reuses 1472x912 static dungeon & 1280x720 vignette backing canvases across launchHubRun (1F->1F zero vignette redraw), floor_descended (1F->2F), and restart (2F->1F), while zeroing on contextrestored and dispose()', () => {
    activeDom = installTestDom('?seed=7701');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    try {
      // Cold 1F render: captures static dungeon canvas and viewport vignette canvas drawn onto stageSpy
      stageSpy.resetCounters();
      access.redrawStage();

      const drawnCanvases = stageSpy.drawImageSources.filter(
        (src): src is FakeElement => src instanceof FakeElement && src.tagName === 'CANVAS',
      );
      const staticCanvas = drawnCanvases.find(
        (c) => c.width > VIEWPORT.width || c.height > VIEWPORT.height,
      );
      const vignetteCanvas = drawnCanvases.find(
        (c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height,
      );
      expect(staticCanvas, 'Expected Floor 1 static dungeon backing canvas').toBeDefined();
      expect(vignetteCanvas, 'Expected Floor 1 vignette backing canvas').toBeDefined();

      const origStaticW = staticCanvas!.width;
      const origStaticH = staticCanvas!.height;
      const countLargeCanvases = (): number =>
        activeDom!.createdCanvases.filter(
          (c) => c.maxWidth >= VIEWPORT.width && c.maxHeight >= VIEWPORT.height,
        ).length;
      const initialLargeCanvasCount = countLargeCanvases();

      // (1) 1F -> 1F via launchHubRun(): backing retained, 0 new large canvases, full static terrain redraw, 0 vignette redraws
      r3Spies.releaseTileFloorCache.mockClear();
      access.launchHubRun({ seedOverride: 7702 });
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
        preserveCanvasBacking: true,
        keepVignetteFloor: 1,
      });
      expect(staticCanvas!.width).toBe(origStaticW);
      expect(staticCanvas!.height).toBe(origStaticH);
      expect(vignetteCanvas!.width).toBe(VIEWPORT.width);
      expect(vignetteCanvas!.height).toBe(VIEWPORT.height);

      staticCanvas!.canvasSpy!.resetCounters();
      vignetteCanvas!.canvasSpy!.resetCounters();
      stageSpy.resetCounters();
      access.redrawStage();

      expect(countLargeCanvases()).toBe(initialLargeCanvasCount);
      expect(stageSpy.drawImageSources).toContain(staticCanvas);
      expect(stageSpy.drawImageSources).toContain(vignetteCanvas);
      expect(staticCanvas!.canvasSpy!.strokeCalls).toBeGreaterThan(0);
      expect(vignetteCanvas!.canvasSpy!.gradCalls).toBe(0);
      expect(vignetteCanvas!.canvasSpy!.fillRectCalls).toBe(0);

      // (2) 1F -> 2F via updatePresentationState('descend'): backing retained, 0 new large canvases, Floor 2 terrain + vignette repainted onto reused canvases
      const floor1State = access.runState!;
      const floor2State: RunState = {
        ...floor1State,
        floor: 2,
        dungeon: { ...floor1State.dungeon, floorIndex: 2 },
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      };
      access.runState = floor2State;
      r3Spies.releaseTileFloorCache.mockClear();
      access.updatePresentationState({ type: 'descend' }, floor1State, floor2State, null);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
        preserveCanvasBacking: true,
        keepVignetteFloor: 2,
      });
      expect(staticCanvas!.width).toBe(origStaticW);
      expect(vignetteCanvas!.width).toBe(VIEWPORT.width);

      access.refreshViewModel();
      staticCanvas!.canvasSpy!.resetCounters();
      vignetteCanvas!.canvasSpy!.resetCounters();
      stageSpy.resetCounters();
      access.redrawStage();

      expect(countLargeCanvases()).toBe(initialLargeCanvasCount);
      expect(stageSpy.drawImageSources).toContain(staticCanvas);
      expect(stageSpy.drawImageSources).toContain(vignetteCanvas);
      expect(staticCanvas!.canvasSpy!.strokeCalls).toBeGreaterThan(0);
      expect(vignetteCanvas!.canvasSpy!.gradCalls).toBe(1);
      expect(vignetteCanvas!.canvasSpy!.fillRectCalls).toBe(1);

      // (3) 2F -> 1F via updatePresentationState('restart'): backing retained & reused on next Floor 1 render
      const restartedState = createRun(7703, {
        starterParty: DEFAULT_STARTER_PARTY,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      access.runState = restartedState;
      r3Spies.releaseTileFloorCache.mockClear();
      access.updatePresentationState({ type: 'restart' }, floor2State, restartedState, null);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith({
        preserveCanvasBacking: true,
        keepVignetteFloor: 1,
      });
      expect(staticCanvas!.width).toBe(origStaticW);
      expect(vignetteCanvas!.width).toBe(VIEWPORT.width);

      access.refreshViewModel();
      staticCanvas!.canvasSpy!.resetCounters();
      vignetteCanvas!.canvasSpy!.resetCounters();
      stageSpy.resetCounters();
      access.redrawStage();

      expect(countLargeCanvases()).toBe(initialLargeCanvasCount);
      expect(stageSpy.drawImageSources).toContain(staticCanvas);
      expect(stageSpy.drawImageSources).toContain(vignetteCanvas);
      expect(staticCanvas!.canvasSpy!.strokeCalls).toBeGreaterThan(0);
      expect(vignetteCanvas!.canvasSpy!.gradCalls).toBe(1);

      // (4) handleDirectCanvasContextRestored() MUST zero and drop active/pooled tile canvases (zero-arg releaseTileFloorCache)
      r3Spies.releaseTileFloorCache.mockClear();
      access.usingDirectGameCanvas = true;
      access.handleDirectCanvasContextRestored();
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledTimes(1);
      expect(r3Spies.releaseTileFloorCache).toHaveBeenCalledWith();
      expect(staticCanvas!.width).toBe(0);
      expect(staticCanvas!.height).toBe(0);
      expect(vignetteCanvas!.width).toBe(0);
      expect(vignetteCanvas!.height).toBe(0);

      // Re-render after context restoration creates fresh backing canvases and dispose() zeroes them cleanly
      stageSpy.resetCounters();
      access.redrawStage();
      const restoredCanvases = stageSpy.drawImageSources.filter(
        (src): src is FakeElement => src instanceof FakeElement && src.tagName === 'CANVAS',
      );
      const restoredStatic = restoredCanvases.find(
        (c) => c.width > VIEWPORT.width || c.height > VIEWPORT.height,
      );
      const restoredVignette = restoredCanvases.find(
        (c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height,
      );
      expect(restoredStatic).toBeDefined();
      expect(restoredVignette).toBeDefined();
      expect(restoredStatic).not.toBe(staticCanvas);
      expect(restoredVignette).not.toBe(vignetteCanvas);

      // (5) dispose() -> teardownResources() -> disposeTileCaches() MUST zero and drop all pooled & active canvases
      scene.dispose();
      expect(restoredStatic!.width).toBe(0);
      expect(restoredStatic!.height).toBe(0);
      expect(restoredVignette!.width).toBe(0);
      expect(restoredVignette!.height).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Teardown Mid-Warmup & Object.create(ExploreScene.prototype) Partial-Mock Safety
// =============================================================================

describe('R5-B + R3-B: Teardown mid-warmup and Object.create(ExploreScene.prototype) safety', () => {
  it('cleans up mid-flight GPU warmup canvas and state on dispose(), and never throws on bare prototype mocks', () => {
    activeDom = installTestDom('?seed=5505');
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneR5bAccess;
    scene.create();

    // Advance to Stage 5 (gpuWarmupCanvas allocated on Stage 4, gpuWarmupReleaseFrames === 0), then dispose mid-flight!
    access.reducedMotion = true;
    access.update(100, 16.67);
    access.update(120, 16.67);
    access.update(140, 16.67);
    access.update(160, 16.67);
    expect(access.pendingGpuWarmupStage).toBe(5);
    const midWarmCanvas = access.gpuWarmupCanvas!;
    expect(midWarmCanvas).not.toBeNull();
    expect(midWarmCanvas.width).toBe(640);

    r3Spies.releaseCreatureContextCache.mockClear();
    scene.dispose();

    expect(access.pendingGpuWarmupStage).toBe(0);
    expect(access.pendingCodexButtonPosResolve).toBe(false);
    expect(access.deferredWarmupStarveTicks).toBe(0);
    expect(access.fontAtlasPrewarmed).toBe(false);
    expect(access.gpuWarmupCanvas).toBeNull();
    expect(access.gpuWarmupReleaseFrames).toBe(0);
    expect(midWarmCanvas.width).toBe(0);
    expect(midWarmCanvas.height).toBe(0);
    expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
    expect(access.pendingFloorPrewarmIndex).toBe(0);
    expect(r3Spies.releaseCreatureContextCache).toHaveBeenCalledWith(midWarmCanvas.canvasSpy!.ctx);

    // Partial mock via Object.create(ExploreScene.prototype): 0 crashes across all R5-B & R3-B helpers
    const bare = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR5bAccess;
    expect(() => bare.shouldSliceBootPrewarm()).not.toThrow();
    expect(bare.shouldSliceBootPrewarm()).toBe(false);
    expect(() => bare.advanceDeferredGpuWarmup()).not.toThrow();
    expect(bare.advanceDeferredGpuWarmup()).toBe(false);
    expect(() => bare.flushPendingGpuWarmup()).not.toThrow();
    expect(() => bare.flushPendingPrewarmForBattle(enterFirstBattle(2025))).not.toThrow();
    expect(() => bare.releaseFloorTransitionCaches()).not.toThrow();
    expect(() => bare.releaseGpuWarmupCanvas()).not.toThrow();
    expect(() => bare.drainPendingFloorPrewarm(2)).not.toThrow();
    expect(bare.drainPendingFloorPrewarm(2)).toBe(0);

    // Partial mock with gpuWarmupCanvas.getContext('2d') => undefined MUST NOT throw in releaseGpuWarmupCanvas()
    const undefCtxCanvas = {
      width: 640,
      height: 360,
      getContext: () => undefined,
    } as unknown as FakeElement;
    bare.gpuWarmupCanvas = undefCtxCanvas;
    bare.gpuWarmupReleaseFrames = 2;
    expect(() => bare.releaseGpuWarmupCanvas()).not.toThrow();
    expect(bare.gpuWarmupCanvas).toBeNull();
    expect(bare.gpuWarmupReleaseFrames).toBe(0);
    expect(undefCtxCanvas.width).toBe(0);
    expect(undefCtxCanvas.height).toBe(0);

    // Partial mock with real ctx matching uninitialized Map fields in releaseCachedTextMetricsForCtx() MUST NOT throw
    const matchingCtxSpy = createSpyCanvas2D();
    bare.backFoeMiniLayoutCtx = matchingCtxSpy.ctx;
    bare.mono12WidthCtx = matchingCtxSpy.ctx;
    bare.stageTextWidthCtx = matchingCtxSpy.ctx;
    bare.gpuWarmupCanvas = {
      width: 640,
      height: 360,
      getContext: () => matchingCtxSpy.ctx,
    } as unknown as FakeElement;
    expect(() => bare.releaseGpuWarmupCanvas()).not.toThrow();
    expect(bare.gpuWarmupCanvas).toBeNull();
    expect(bare.backFoeMiniLayoutCtx).toBeNull();
    expect(bare.mono12WidthCtx).toBeNull();
    expect(bare.stageTextWidthCtx).toBeNull();
  });
});

// =============================================================================
// 4. Hard Redlines & r18 Contract Static Audit
// =============================================================================

describe('R5-B + R3-B: Hard redlines and r18 prewarm contract static check', () => {
  it('enforces zero Math.random, zero shadowBlur, zero pure white/black hex, zero TS suppression directives, and preserves r18 + R3-B wiring', () => {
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
      ['perf-r5b-boot-and-r3b-hooks.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not call Math.random`).not.toMatch(mathRandomRe);
      expect(src, `${name} must not assign shadowBlur`).not.toMatch(shadowBlurRe);
      expect(src, `${name} must not contain pure white/black hex`).not.toMatch(pureHexRe);
      expect(src, `${name} must not contain TS/ESLint suppressions`).not.toMatch(suppressRe);
    }

    // r18 sync contract
    expect(sceneSrc).toContain('this.prewarmFloorAssets();');
    expect(sceneSrc).toContain(
      'prewarmCreatureRenderer(specs, [42, 64, 84, 128], this.stageCtx ?? undefined);',
    );

    // R5-B boot slicing & R3-B memory release wiring
    expect(sceneSrc).toContain('private shouldSliceBootPrewarm(');
    expect(sceneSrc).toContain('private advanceDeferredGpuWarmup(');
    expect(sceneSrc).toContain('private flushPendingGpuWarmup(');
    expect(sceneSrc).toContain('private releaseFloorTransitionCaches(');
    expect(sceneSrc).toContain('releaseCreatureContextCache(');
    expect(sceneSrc).toContain('releaseCreatureTransientCaches(');
    expect(sceneSrc).toContain('releaseTileFloorCache(');
    expect(sceneSrc).toContain('this.codexModal?.releaseClosedCache?.()');
  });
});
