import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserMockState = vi.hoisted(() => ({
  loopRunning: false,
  gameBooted: false,
  gameRunning: false,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  canvasRectCalls: 0,
  canvas: null as { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null,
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
        get canvas(): { getBoundingClientRect: () => DOMRect; width?: number; height?: number } | null {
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

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeTileCaches } from '../src/render/tiles';
import { saveRunState } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { saveStoredMotionMode } from '../src/scenes/sceneHelpers';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness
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
  gradCalls: number;
  fillRectCalls: number;
  readonly fillRectRecords: Array<{ readonly fillStyle: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }>;
  drawImageCalls: number;
  readonly drawImageSources: unknown[];
  resetCounters(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  const spy: SpyCanvas2D = {
    gradCalls: 0,
    fillRectCalls: 0,
    fillRectRecords: [],
    drawImageCalls: 0,
    drawImageSources: [],
    resetCounters() {
      spy.gradCalls = 0;
      spy.fillRectCalls = 0;
      spy.fillRectRecords.length = 0;
      spy.drawImageCalls = 0;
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
      save() {},
      restore() {},
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      getLineDash: () => [],
      clearRect() {},
      fillRect(x: number, y: number, w: number, h: number) {
        spy.fillRectCalls += 1;
        spy.fillRectRecords.push({
          fillStyle: String(spy.ctx.fillStyle),
          x,
          y,
          w,
          h,
        });
      },
      strokeRect() {},
      drawImage(src: unknown) {
        spy.drawImageCalls += 1;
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
      clip() {},
      fill() {},
      stroke() {},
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
  public textContent = '';
  public title = '';
  public value = '';
  public type = '';
  public placeholder = '';
  public rect: DOMRect = makeDomRect(1080, 12, 92, 28);
  public onGetBoundingClientRect: ((el: FakeElement) => void) | null = null;
  public canvasSpy: SpyCanvas2D | null = null;
  public forceNullContext = false;
  public rejectOpaqueContextMode: 'none' | 'null' | 'undefined' = 'none';
  public readonly contextRequests: Array<{
    readonly kind: string;
    readonly hasOptions: boolean;
    readonly options: unknown;
  }> = [];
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
      throw new Error('simulated restricted canvas width=0 failure');
    }
    this._width = val;
  }

  public get height(): number {
    return this._height;
  }

  public set height(val: number) {
    if (val === 0 && this.throwOnZeroHeight) {
      throw new Error('simulated restricted canvas height=0 failure');
    }
    this._height = val;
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
    this.onGetBoundingClientRect?.(this);
    return this.rect;
  }

  public getContext(kind: string, options?: unknown): CanvasRenderingContext2D | null {
    const hasOptions = arguments.length >= 2;
    this.contextRequests.push({ kind, hasOptions, options });
    if (kind !== '2d' || this.forceNullContext) return null;
    const wantsOpaque =
      hasOptions &&
      typeof options === 'object' &&
      options !== null &&
      (options as { readonly alpha?: unknown }).alpha === false;
    if (wantsOpaque) {
      if (this.rejectOpaqueContextMode === 'null') return null;
      if (this.rejectOpaqueContextMode === 'undefined') {
        return undefined as unknown as CanvasRenderingContext2D | null;
      }
    }
    if (this.canvasSpy === null) {
      this.canvasSpy = createSpyCanvas2D();
    }
    return this.canvasSpy.ctx;
  }

  public focus(): void {}
  public blur(): void {}
}

interface InstalledAuditDom {
  readonly createdCanvases: FakeElement[];
  readonly createdElements: FakeElement[];
  readonly storage: Map<string, string>;
  restore(): void;
}

const GLOBAL_KEYS = ['window', 'document', 'HTMLElement', 'localStorage'] as const;

function installAuditDom(options?: {
  readonly search?: string;
  readonly reducedMotion?: boolean;
  readonly onRectRead?: (el: FakeElement) => void;
}): InstalledAuditDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
  const createdElements: FakeElement[] = [];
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
      if (options?.onRectRead !== undefined) {
        el.onGetBoundingClientRect = options.onRectRead;
      }
      createdElements.push(el);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const reducedMotion = options?.reducedMotion === true;
  const fakeWindow = {
    location: { search: options?.search ?? '' },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    localStorage: fakeLocalStorage,
    matchMedia: (query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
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
    createdElements,
    storage,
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

const STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function enterFirstBattle(seed = 2025): RunState {
  const state = createRun(seed, {
    starterParty: STARTER_PARTY,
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

interface ExploreSceneAuditAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  stageDirty: boolean;
  reducedMotion: boolean;
  usingDirectGameCanvas: boolean;
  fontAtlasPrewarmed: boolean;
  pendingGpuWarmupStage: number;
  gpuWarmupCanvas: FakeElement | null;
  gpuWarmupReleaseFrames: number;
  battleSpotlightCanvas: FakeElement | null;
  battleBackdropCanvas: FakeElement | null;
  battleBackdropKey: string;
  battleBackdropDungeonRef: UiViewModel['dungeon'] | null;
  battleBackdropSecretRoomsRef: unknown;
  battleBackdropSeed: string;
  battleBackdropWidth: number;
  battleBackdropHeight: number;
  battleBackdropSecretBits: number;
  railSpriteCache: Map<string, FakeElement>;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  directCanvasTarget: FakeElement | null;
  battleVfxPrewarmed: boolean;
  battleSurfacePrewarmAttempted: boolean;
  pendingExploreSynergyHudMeasure: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  cachedRelicPanelEl: FakeElement | null;
  vfx: {
    prewarm(w: number, h: number): void;
    setRelicSynergyHudBounds(rect: { x: number; y: number; width: number; height: number } | null): void;
  };
  ensureBattleSpotlightCanvas(width: number, height: number): HTMLCanvasElement | null;
  ensureBattleSurfacePrewarm(): boolean;
  ensureGpuWarmupCanvasAndContext(): CanvasRenderingContext2D | null;
  prewarmSingleRailSprite(spec: {
    readonly speciesId: string;
    readonly clan: 'shadow' | 'bone' | 'lamp' | 'tide' | 'frost' | 'ember' | 'wood';
    readonly element: 'water' | 'fire' | 'wood' | 'metal' | 'earth';
    readonly facing?: 'left' | 'right';
    readonly isBoss?: boolean;
  }): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: NonNullable<UiViewModel['battle']>,
    primaryFoe: NonNullable<UiViewModel['battle']>['foes'][number] | null,
    isWarmup?: boolean,
  ): void;
  renderSettlementStage(ctx: CanvasRenderingContext2D, vm: UiViewModel, width: number, height: number): void;
  flushPendingPrewarmForBattle(state: RunState): void;
  bakeBattleBackdropCanvas(width: number, height: number): void;
  drawCachedBattleBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  handleDirectCanvasContextRestored(): void;
  update(time: number, delta: number): void;
}

let activeDom: InstalledAuditDom | null = null;

afterEach(() => {
  phaserMockState.loopRunning = false;
  phaserMockState.gameBooted = false;
  phaserMockState.gameRunning = false;
  phaserMockState.nextStageCtx = null;
  phaserMockState.canvasRectCalls = 0;
  phaserMockState.canvas = null;
  disposeTileCaches();
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// A1 [P1]: Restricted/throwing canvas width=0 cleanup & null getContext('2d') ok flag
// =============================================================================

describe('A1 [P1]: safeZeroCanvas guards throwing canvas cleanup & ensureBattleSurfacePrewarm reports false on null getContext', () => {
  it('survives throwing width=0/height=0 cleanup proxies across spotlight and backdrop failure paths while still invoking vfx.prewarm() and returning false', () => {
    activeDom = installAuditDom({ search: '?seed=6101' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      const battleRun = enterFirstBattle(6101);
      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;

      const modes = [
        'spotlight_getContext_throws',
        'spotlight_getContext_null',
        'spotlight_gradient_throws',
        'backdrop_fillRect_throws',
        'backdrop_getContext_null',
      ] as const;

      for (const mode of modes) {
        access.battleSpotlightCanvas = null;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        access.battleVfxPrewarmed = false;
        access.battleSurfacePrewarmAttempted = false;

        let largeSeq = 0;
        doc.createElement = (tag: string) => {
          const el = origCreateElement(tag);
          if (tag.toLowerCase() === 'canvas') {
            const origGetCtx = el.getContext.bind(el);
            el.getContext = (kind: string) => {
              if (kind !== '2d') return null;
              if (el.width === VIEWPORT.width && el.height === VIEWPORT.height) {
                largeSeq += 1;
                if (largeSeq === 1) {
                  if (mode === 'spotlight_getContext_throws') {
                    el.throwOnZeroWidth = true;
                    el.throwOnZeroHeight = true;
                    throw new Error('simulated spotlight getContext throw');
                  }
                  if (mode === 'spotlight_getContext_null') {
                    el.throwOnZeroWidth = true;
                    el.throwOnZeroHeight = true;
                    return null;
                  }
                  if (mode === 'spotlight_gradient_throws') {
                    el.throwOnZeroWidth = true;
                    el.throwOnZeroHeight = true;
                    const ctx = origGetCtx(kind);
                    if (ctx !== null) {
                      (ctx as unknown as { createRadialGradient: () => never }).createRadialGradient = () => {
                        throw new Error('simulated spotlight radial gradient throw');
                      };
                    }
                    return ctx;
                  }
                } else if (largeSeq === 2) {
                  if (mode === 'backdrop_fillRect_throws') {
                    el.throwOnZeroWidth = true;
                    el.throwOnZeroHeight = true;
                    const ctx = origGetCtx(kind);
                    if (ctx !== null) {
                      (ctx as unknown as { fillRect: () => never }).fillRect = () => {
                        throw new Error('simulated backdrop fillRect throw');
                      };
                    }
                    return ctx;
                  }
                  if (mode === 'backdrop_getContext_null') {
                    el.throwOnZeroWidth = true;
                    el.throwOnZeroHeight = true;
                    return null;
                  }
                }
              }
              return origGetCtx(kind);
            };
          }
          return el;
        };

        const vfxPrewarmSpy = vi.spyOn(access.vfx, 'prewarm');
        let prewarmOk = true;
        expect(() => {
          prewarmOk = access.ensureBattleSurfacePrewarm();
        }, `ensureBattleSurfacePrewarm() must not throw in mode=${mode}`).not.toThrow();
        expect(prewarmOk, `ensureBattleSurfacePrewarm() must return false in mode=${mode}`).toBe(false);
        expect(
          vfxPrewarmSpy,
          `vfx.prewarm() must still run even when cleanup proxy throws in mode=${mode}`,
        ).toHaveBeenCalledTimes(1);
        expect(access.battleVfxPrewarmed, `battleVfxPrewarmed must latch true in mode=${mode}`).toBe(true);

        if (mode.startsWith('spotlight_')) {
          expect(access.battleSpotlightCanvas, `battleSpotlightCanvas must be null in mode=${mode}`).toBeNull();
        } else {
          expect(access.battleBackdropCanvas, `battleBackdropCanvas must be null in mode=${mode}`).toBeNull();
        }

        // Verify flushPendingPrewarmForBattle() also survives without escaping exceptions
        vfxPrewarmSpy.mockClear();
        access.battleSpotlightCanvas = null;
        access.battleBackdropCanvas = null;
        access.battleVfxPrewarmed = false;
        access.battleSurfacePrewarmAttempted = false;
        largeSeq = 0;
        expect(() => access.flushPendingPrewarmForBattle(battleRun), `flushPendingPrewarmForBattle must survive mode=${mode}`).not.toThrow();
        expect(vfxPrewarmSpy, `flushPendingPrewarmForBattle must still run vfx.prewarm in mode=${mode}`).toHaveBeenCalledTimes(1);
        vfxPrewarmSpy.mockRestore();
      }

      // Direct ensureBattleSpotlightCanvas() test: pre-existing mismatched spotlight canvas whose width=0 throws
      // on getContext('2d') === null must return null, NOT throw, and clear this.battleSpotlightCanvas!
      const staleSpotlight = new FakeElement('canvas');
      staleSpotlight.width = 640;
      staleSpotlight.height = 360;
      staleSpotlight.forceNullContext = true;
      staleSpotlight.throwOnZeroWidth = true;
      staleSpotlight.throwOnZeroHeight = true;
      access.battleSpotlightCanvas = staleSpotlight;
      let spotlightRes: HTMLCanvasElement | null = staleSpotlight as unknown as HTMLCanvasElement;
      expect(() => {
        spotlightRes = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      }, 'ensureBattleSpotlightCanvas must survive throwing width=0 when getContext returns null').not.toThrow();
      expect(spotlightRes).toBeNull();
      expect(access.battleSpotlightCanvas).toBeNull();

      doc.createElement = origCreateElement;
    } finally {
      scene.dispose();
    }
  });

  it('returns false from ensureBattleSurfacePrewarm() when getContext(2d) returns null on spotlight, backdrop, or both, while still running vfx.prewarm() and letting Stage 1 abort cleanly', () => {
    activeDom = installAuditDom({ search: '?seed=6102' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;

      for (const nullTarget of ['both', 'spotlight', 'backdrop'] as const) {
        access.battleSpotlightCanvas = null;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        access.battleVfxPrewarmed = false;
        access.battleSurfacePrewarmAttempted = false;

        let largeSeq = 0;
        const createdLarge: FakeElement[] = [];
        doc.createElement = (tag: string) => {
          const el = origCreateElement(tag);
          if (tag.toLowerCase() === 'canvas') {
            const origGetCtx = el.getContext.bind(el);
            el.getContext = (kind: string) => {
              if (kind === '2d' && el.width === VIEWPORT.width && el.height === VIEWPORT.height) {
                largeSeq += 1;
                createdLarge.push(el);
                if (
                  nullTarget === 'both' ||
                  (nullTarget === 'spotlight' && largeSeq === 1) ||
                  (nullTarget === 'backdrop' && largeSeq === 2)
                ) {
                  return null;
                }
              }
              return origGetCtx(kind);
            };
          }
          return el;
        };

        const vfxPrewarmSpy = vi.spyOn(access.vfx, 'prewarm');
        const ok = access.ensureBattleSurfacePrewarm();
        expect(ok, `ensureBattleSurfacePrewarm() must return false when ${nullTarget} getContext(2d) is null`).toBe(false);
        expect(vfxPrewarmSpy, `vfx.prewarm() must still execute when ${nullTarget} getContext(2d) is null`).toHaveBeenCalledTimes(1);
        expect(access.battleVfxPrewarmed).toBe(true);

        if (nullTarget === 'both' || nullTarget === 'spotlight') {
          expect(access.battleSpotlightCanvas).toBeNull();
          expect(createdLarge[0]!.width).toBe(0);
          expect(createdLarge[0]!.height).toBe(0);
        }
        if (nullTarget === 'both' || nullTarget === 'backdrop') {
          expect(access.battleBackdropCanvas).toBeNull();
          const backdropEl = createdLarge[1]!;
          expect(backdropEl.width).toBe(0);
          expect(backdropEl.height).toBe(0);
        }
        vfxPrewarmSpy.mockRestore();
      }

      // Stage 1 idle tick with getContext('2d') === null must abort cleanly (pendingGpuWarmupStage === 0, fontAtlasPrewarmed === true)
      access.battleSpotlightCanvas = null;
      access.battleBackdropCanvas = null;
      access.battleVfxPrewarmed = false;
      access.battleSurfacePrewarmAttempted = false;
      access.pendingGpuWarmupStage = 1;
      access.fontAtlasPrewarmed = false;
      access.reducedMotion = true;
      access.stageDirty = false;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas') {
          el.forceNullContext = true;
        }
        return el;
      };

      access.update(200, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.battleVfxPrewarmed).toBe(true);

      doc.createElement = origCreateElement;
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// A2 [P1]: handleDirectCanvasContextRestored clears & zeroes battle canvases/keys
// =============================================================================

describe('A2 [P1]: handleDirectCanvasContextRestored clears & zeroes battleSpotlightCanvas, battleBackdropCanvas, and backdrop cache keys', () => {
  it('zeroes and nulls battle canvases, resets backdrop cache keys, and forces fresh repaint on subsequent bake/spotlight/prewarm', () => {
    activeDom = installAuditDom({ search: '?seed=6201' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = false;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      // Bake battle backdrop + spotlight so both canvases and all cache keys are populated
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const oldSpotlight = access.battleSpotlightCanvas;
      const oldBackdrop = access.battleBackdropCanvas;
      expect(oldSpotlight).not.toBeNull();
      expect(oldBackdrop).not.toBeNull();
      expect(oldSpotlight!.width).toBe(VIEWPORT.width);
      expect(oldSpotlight!.height).toBe(VIEWPORT.height);
      expect(oldBackdrop!.width).toBe(VIEWPORT.width);
      expect(oldBackdrop!.height).toBe(VIEWPORT.height);
      expect(access.battleBackdropKey.length).toBeGreaterThan(0);
      expect(access.battleBackdropDungeonRef).not.toBeNull();

      // Simulate GPU context loss + restore on direct game canvas
      access.usingDirectGameCanvas = true;
      access.handleDirectCanvasContextRestored();

      // (1) Old wiped backing stores MUST be zeroed and nulled, and cache keys reset
      expect(oldSpotlight!.width, 'old battleSpotlightCanvas width must be zeroed on context restore').toBe(0);
      expect(oldSpotlight!.height, 'old battleSpotlightCanvas height must be zeroed on context restore').toBe(0);
      expect(oldBackdrop!.width, 'old battleBackdropCanvas width must be zeroed on context restore').toBe(0);
      expect(oldBackdrop!.height, 'old battleBackdropCanvas height must be zeroed on context restore').toBe(0);
      expect(access.battleSpotlightCanvas).toBeNull();
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleBackdropDungeonRef).toBeNull();
      expect(access.battleBackdropSecretRoomsRef).toBeUndefined();
      expect(access.battleSurfacePrewarmAttempted).toBe(false);
      expect(access.stageDirty).toBe(true);

      // (2) Subsequent ensureBattleSpotlightCanvas() must allocate & paint a fresh canvas (not short-circuit)
      const freshSpotlight = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height) as unknown as FakeElement | null;
      expect(freshSpotlight).not.toBeNull();
      expect(freshSpotlight).not.toBe(oldSpotlight);
      expect(freshSpotlight!.width).toBe(VIEWPORT.width);
      expect(freshSpotlight!.height).toBe(VIEWPORT.height);
      expect(freshSpotlight!.canvasSpy!.gradCalls).toBeGreaterThan(0);
      expect(freshSpotlight!.canvasSpy!.fillRectCalls).toBeGreaterThan(0);

      // (3) Subsequent bakeBattleBackdropCanvas() must allocate & re-bake a fresh backdrop (not short-circuit)
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const freshBackdrop = access.battleBackdropCanvas;
      expect(freshBackdrop).not.toBeNull();
      expect(freshBackdrop).not.toBe(oldBackdrop);
      expect(freshBackdrop!.width).toBe(VIEWPORT.width);
      expect(freshBackdrop!.height).toBe(VIEWPORT.height);
      expect(freshBackdrop!.canvasSpy!.drawImageSources).toContain(freshSpotlight);
      expect(access.battleBackdropKey.length).toBeGreaterThan(0);

      // (4) Second context restore where backing canvas proxies throw on width=0 must STILL clear fields cleanly without throwing
      freshSpotlight!.throwOnZeroWidth = true;
      freshBackdrop!.throwOnZeroWidth = true;
      expect(() => access.handleDirectCanvasContextRestored()).not.toThrow();
      expect(access.battleSpotlightCanvas).toBeNull();
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleBackdropDungeonRef).toBeNull();
      expect(access.battleBackdropSecretRoomsRef).toBeUndefined();

      // (5) Subsequent ensureBattleSurfacePrewarm() after context restore allocates & paints fresh surfaces
      const prewarmOk = access.ensureBattleSurfacePrewarm();
      expect(prewarmOk).toBe(true);
      expect(access.battleSpotlightCanvas).not.toBeNull();
      expect(access.battleSpotlightCanvas).not.toBe(freshSpotlight);
      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.battleBackdropCanvas).not.toBe(freshBackdrop);
      // (6) Fresh uninitialized ExploreScene (null canvases & null stageCtx) degrades cleanly on context restore
      const uninitScene = new ExploreScene();
      const uninitAccess = uninitScene as unknown as ExploreSceneAuditAccess;
      uninitAccess.usingDirectGameCanvas = true;
      expect(() => uninitAccess.handleDirectCanvasContextRestored()).not.toThrow();
      expect(uninitAccess.battleSpotlightCanvas).toBeNull();
      expect(uninitAccess.battleBackdropCanvas).toBeNull();
      expect(uninitAccess.battleBackdropKey).toBe('');
      expect(uninitAccess.battleBackdropDungeonRef).toBeNull();
      expect(uninitAccess.battleBackdropSecretRoomsRef).toBeUndefined();
      uninitScene.dispose();
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-F3] clears & zeroes railSpriteCache and settlementBackdropCanvas on contextrestored and forces fresh rebuild', () => {
    activeDom = installAuditDom({ search: '?seed=6202' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = false;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    const readAccess = (): ExploreSceneAuditAccess => scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      const sampleSpec = {
        speciesId: 'echo_eave',
        clan: 'lamp' as const,
        element: 'water' as const,
        facing: 'right' as const,
      };
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'victory' };

      // Populate railSpriteCache & settlementBackdropCanvas
      access.prewarmSingleRailSprite(sampleSpec);
      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      const oldBadge = access.railSpriteCache.get('echo_eave|lamp|water|right');
      const oldSettlement = readAccess().settlementBackdropCanvas;
      expect(oldBadge).toBeDefined();
      expect(oldBadge!.width).toBe(28);
      expect(oldBadge!.height).toBe(28);
      expect(oldSettlement).not.toBeNull();
      expect(oldSettlement!.width).toBe(VIEWPORT.width);
      expect(oldSettlement!.height).toBe(VIEWPORT.height);

      // Fire contextrestored -> both caches MUST be zeroed and cleared
      access.usingDirectGameCanvas = true;
      access.handleDirectCanvasContextRestored();

      expect(access.railSpriteCache.size, 'railSpriteCache must be cleared on contextrestored').toBe(0);
      expect(oldBadge!.width, 'old rail badge canvas width must be zeroed').toBe(0);
      expect(oldBadge!.height, 'old rail badge canvas height must be zeroed').toBe(0);
      expect(readAccess().settlementBackdropCanvas, 'settlementBackdropCanvas must be nulled').toBeNull();
      expect(readAccess().settlementBackdropKey).toBe('');
      expect(oldSettlement!.width, 'old settlement backdrop width must be zeroed').toBe(0);
      expect(oldSettlement!.height, 'old settlement backdrop height must be zeroed').toBe(0);

      // Subsequent prewarm & settlement render MUST allocate fresh canvases
      access.prewarmSingleRailSprite(sampleSpec);
      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      const freshBadge = access.railSpriteCache.get('echo_eave|lamp|water|right');
      const freshSettlement = readAccess().settlementBackdropCanvas;
      expect(freshBadge).toBeDefined();
      expect(freshBadge).not.toBe(oldBadge);
      expect(freshBadge!.width).toBe(28);
      expect(freshSettlement).not.toBeNull();
      expect(freshSettlement).not.toBe(oldSettlement);
      expect(freshSettlement!.width).toBe(VIEWPORT.width);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// A6 [P2]: Sliced boot Explore relic-panel bounds measurement on GPU warmup abort under reducedMotion
// =============================================================================

describe('A6 [P2]: sliced boot Explore relic-panel bounds still measure after Stage 1 or Stage 3 abort under reducedMotion=true while keeping create() at 0 FSL', () => {
  function seedSavedExploreRunWithRelic(seed: number): void {
    const base = createRun(seed, {
      starterParty: STARTER_PARTY,
      content: CONTENT_PACK,
    });
    const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
    const w = base.dungeon.width;
    const h = base.dungeon.height;
    let withRelic: RunState | null = null;
    for (const shrine of base.dungeon.shrines) {
      if (shrine.claimed) continue;
      for (const dir of dirs) {
        const dx = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
        const dy = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
        const tx = shrine.pos.x - dx;
        const ty = shrine.pos.y - dy;
        if (tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
        const tile = base.dungeon.tiles[ty * w + tx];
        if (tile !== undefined && tile !== 'wall') {
          const positioned: RunState = {
            ...base,
            dungeon: {
              ...base.dungeon,
              playerPos: { x: tx, y: ty },
            },
          };
          const offered = step(positioned, { type: 'move', dir }, CONTENT_PACK);
          if (offered.phase === 'explore' && offered.relics.length >= 1) {
            withRelic = offered;
            break;
          }
        }
      }
      if (withRelic !== null) break;
    }
    expect(withRelic, `Expected to claim a shrine relic on seed ${seed}`).not.toBeNull();
    const saved = saveRunState(withRelic!);
    expect(saved.ok).toBe(true);
  }

  it.each([
    { label: 'Stage 1 aborts via createRadialGradient throw', abortKind: 'stage1_throw' as const },
    { label: 'Stage 1 aborts via null getContext(2d)', abortKind: 'stage1_null_ctx' as const },
    { label: 'Stage 3 aborts via null gpuWarmupCanvas getContext(2d)', abortKind: 'stage3_null_ctx' as const },
  ])(
    'maintains 0 FSL in create() and re-arms stageDirty to measure Explore relic panel on next tick when $label under reducedMotion=true',
    ({ abortKind }) => {
      const explorePanelRect = { x: 740, y: 530, width: 520, height: 178 };
      let panelRectCalls = 0;

      activeDom = installAuditDom({
        search: '',
        reducedMotion: true,
        onRectRead: (el) => {
          if (el.classList.contains('nc-relic-panel')) {
            panelRectCalls += 1;
            el.rect = makeDomRect(
              explorePanelRect.x,
              explorePanelRect.y,
              explorePanelRect.width,
              explorePanelRect.height,
            );
          }
        },
      });
      saveStoredMotionMode('reduced');
      seedSavedExploreRunWithRelic(6301);

      const stageSpy = createSpyCanvas2D();
      phaserMockState.nextStageCtx = stageSpy.ctx;
      phaserMockState.gameBooted = true;
      phaserMockState.loopRunning = true;
      phaserMockState.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => {
          phaserMockState.canvasRectCalls += 1;
          return makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height);
        },
      };

      const uiContainer = new FakeElement('div');
      const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
      const access = scene as unknown as ExploreSceneAuditAccess;
      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');
      scene.create();

      try {
        // Verify pre-conditions right after create(): Explore with >= 1 relic, reducedMotion=true, 0 FSL!
        expect(access.currentVm.phase).toBe('explore');
        expect(access.currentVm.relics.length).toBeGreaterThanOrEqual(1);
        expect(access.reducedMotion).toBe(true);
        expect(panelRectCalls, 'create() must perform 0 Explore relic-panel FSL reads').toBe(0);
        expect(phaserMockState.canvasRectCalls, 'create() must perform 0 canvas FSL reads').toBe(0);
        expect(access.pendingExploreSynergyHudMeasure).toBe(true);
        expect(access.pendingGpuWarmupStage).toBe(1);
        expect(access.stageDirty).toBe(false);

        const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
        const origCreateElement = doc.createElement;

        if (abortKind === 'stage1_throw') {
          doc.createElement = (tag: string) => {
            const el = origCreateElement(tag);
            if (tag.toLowerCase() === 'canvas') {
              const origGetCtx = el.getContext.bind(el);
              el.getContext = (kind: string) => {
                const ctx = origGetCtx(kind);
                if (ctx !== null && el.width === VIEWPORT.width && el.height === VIEWPORT.height) {
                  (ctx as unknown as { createRadialGradient: () => never }).createRadialGradient = () => {
                    throw new Error('simulated stage1 abort');
                  };
                }
                return ctx;
              };
            }
            return el;
          };
          // Tick 1: Stage 1 aborts -> MUST arm stageDirty = true because pendingExploreSynergyHudMeasure is true!
          access.update(100, 16.67);
          doc.createElement = origCreateElement;
        } else if (abortKind === 'stage1_null_ctx') {
          doc.createElement = (tag: string) => {
            const el = origCreateElement(tag);
            if (tag.toLowerCase() === 'canvas') {
              el.forceNullContext = true;
            }
            return el;
          };
          access.update(100, 16.67);
          doc.createElement = origCreateElement;
        } else {
          // Stage 1 and Stage 2 succeed, then Stage 3 aborts on null warmup context
          access.update(100, 16.67);
          expect(access.pendingGpuWarmupStage).toBe(2);
          access.update(120, 16.67);
          expect(access.pendingGpuWarmupStage).toBe(3);
          expect(access.gpuWarmupCanvas).not.toBeNull();
          access.gpuWarmupCanvas!.forceNullContext = true;
          access.update(140, 16.67);
        }

        expect(access.pendingGpuWarmupStage).toBe(0);
        expect(access.fontAtlasPrewarmed).toBe(true);
        expect(
          access.stageDirty,
          `aborting GPU warmup (${abortKind}) while pendingExploreSynergyHudMeasure is true must arm stageDirty = true`,
        ).toBe(true);

        // Next tick under reducedMotion=true MUST redraw and measure Explore relic-panel bounds!
        setBoundsSpy.mockClear();
        access.update(200, 16.67);
        expect(panelRectCalls, 'next tick after warmup abort must measure Explore relic panel once').toBe(1);
        expect(access.pendingExploreSynergyHudMeasure).toBe(false);
        expect(access.hasCachedBattleSynergyHudRect).toBe(true);
        expect(access.cachedRelicPanelEl).not.toBeNull();
        expect(setBoundsSpy).toHaveBeenLastCalledWith(explorePanelRect);
        expect(access.stageDirty).toBe(false);

        // Following idle tick stays calm with 0 extra layout reads
        access.update(220, 16.67);
        expect(panelRectCalls).toBe(1);
        expect(access.stageDirty).toBe(false);
      } finally {
        scene.dispose();
      }
    },
  );

  it('does not unnecessarily dirty the stage on Stage 1 abort when booting Explore with 0 relics under reducedMotion=true', () => {
    let panelRectCalls = 0;
    activeDom = installAuditDom({
      search: '?seed=6302',
      reducedMotion: true,
      onRectRead: (el) => {
        if (el.classList.contains('nc-relic-panel')) {
          panelRectCalls += 1;
        }
      },
    });
    saveStoredMotionMode('reduced');

    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      expect(access.currentVm.phase).toBe('explore');
      expect(access.currentVm.relics).toHaveLength(0);
      expect(access.reducedMotion).toBe(true);
      expect(access.pendingExploreSynergyHudMeasure).toBe(false);
      expect(access.pendingGpuWarmupStage).toBe(1);
      expect(access.stageDirty).toBe(false);

      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas') {
          el.forceNullContext = true;
        }
        return el;
      };
      access.update(100, 16.67);
      doc.createElement = origCreateElement;

      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
      expect(access.stageDirty).toBe(false);
      expect(panelRectCalls).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// A126 Follow-up P2 Closures: ensureGpuWarmupCanvasAndContext throw zeroing & teardownResources safeZeroCanvas
// =============================================================================

describe('A126 P2 Closures: newly-created warmCanvas throw zeroing & throwing-proxy teardownResources resilience', () => {
  it('zeroes newly created 640x360 warmCanvas to 0x0 when getContext(2d) throws in ensureGpuWarmupCanvasAndContext', () => {
    activeDom = installAuditDom();
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      // Advance Stage 1 cleanly so Stage 2 creates a fresh 640x360 warmCanvas
      access.update(100, 16.67);
      expect(access.pendingGpuWarmupStage).toBe(2);
      expect(access.gpuWarmupCanvas).toBeNull();

      let leakedWarmCanvas: FakeElement | null = null;
      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && leakedWarmCanvas === null) {
          leakedWarmCanvas = el;
          el.getContext = () => {
            throw new Error('simulated Stage-2 warmCanvas getContext failure');
          };
        }
        return el;
      };

      expect(() => access.update(120, 16.67)).not.toThrow();
      doc.createElement = origCreateElement;

      expect(leakedWarmCanvas).not.toBeNull();
      expect(leakedWarmCanvas!.width).toBe(0);
      expect(leakedWarmCanvas!.height).toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.pendingGpuWarmupStage).toBe(0);
      expect(access.fontAtlasPrewarmed).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('completes teardownResources() cleanly without throwing when battle canvases or railSpriteCache throw on width=0', () => {
    activeDom = installAuditDom();
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    // Populate battle surfaces, railSpriteCache, gpuWarmupCanvas, and settlementBackdropCanvas
    expect(access.ensureBattleSurfacePrewarm()).toBe(true);
    access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
    expect(access.battleBackdropCanvas).not.toBeNull();
    expect(access.battleSpotlightCanvas).not.toBeNull();

    const railBadge = new FakeElement('canvas');
    railBadge.width = 48;
    railBadge.height = 48;
    railBadge.throwOnZeroWidth = true;
    access.railSpriteCache.set('test-badge', railBadge);

    const warmCanvas = new FakeElement('canvas');
    warmCanvas.width = 640;
    warmCanvas.height = 360;
    access.gpuWarmupCanvas = warmCanvas;

    const settleCanvas = new FakeElement('canvas');
    settleCanvas.width = VIEWPORT.width;
    settleCanvas.height = VIEWPORT.height;
    settleCanvas.throwOnZeroWidth = true;
    access.settlementBackdropCanvas = settleCanvas;

    access.battleBackdropCanvas!.throwOnZeroWidth = true;
    access.battleSpotlightCanvas!.throwOnZeroWidth = true;

    expect(() => scene.dispose()).not.toThrow();
    expect(access.railSpriteCache.size).toBe(0);
    expect(railBadge.height).toBe(0);
    expect(access.battleBackdropCanvas).toBeNull();
    expect(access.battleBackdropKey).toBe('');
    expect(access.battleBackdropSeed).toBe('');
    expect(access.battleBackdropWidth).toBe(0);
    expect(access.battleBackdropHeight).toBe(0);
    expect(access.battleBackdropSecretBits).toBe(0);
    expect(access.battleSpotlightCanvas).toBeNull();
    // Downstream teardown past lines 21172-21208 must NOT be skipped
    expect(access.gpuWarmupCanvas).toBeNull();
    expect(warmCanvas.width).toBe(0);
    expect(warmCanvas.height).toBe(0);
    expect(access.settlementBackdropCanvas).toBeNull();
    expect(settleCanvas.height).toBe(0);
    expect(access.directCanvasTarget).toBeNull();
  });

  it('[P1] catches throwing ensureBattleSpotlightCanvas and throwing getContext inside bakeBattleBackdropCanvas without leaking 1280x720 canvas, poisoning cache key, or crashing drawCachedBattleBackdrop', () => {
    activeDom = installAuditDom();
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      // Case 1: Fresh bake where ensureBattleSpotlightCanvas throws during createRadialGradient
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.battleBackdropKey = '';

      const createdDuringFresh: FakeElement[] = [];
      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;
      let canvasSeq = 0;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas') {
          canvasSeq += 1;
          createdDuringFresh.push(el);
          if (canvasSeq === 2) {
            // 2nd canvas = spotlight canvas inside ensureBattleSpotlightCanvas
            const spy = createSpyCanvas2D();
            spy.ctx.createRadialGradient = () => {
              throw new Error('simulated spotlight radial gradient failure');
            };
            el.canvasSpy = spy;
          }
        }
        return el;
      };

      stageSpy.resetCounters();
      expect(() =>
        access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      doc.createElement = origCreateElement;

      expect(createdDuringFresh.length).toBeGreaterThanOrEqual(2);
      const freshBackdrop = createdDuringFresh[0]!;
      expect(freshBackdrop.width).toBe(0);
      expect(freshBackdrop.height).toBe(0);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      // Fallback direct draw must have painted onto stageSpy.ctx (dungeon + 0.72 dim veil)
      expect(stageSpy.fillRectCalls).toBeGreaterThan(0);

      // Case 2: Reused existing backdrop canvas whose cache key was populated previously;
      // when re-baking for a new key throws in ensureBattleSpotlightCanvas, the prior key must be cleared
      // (never leaving un-dimmed tiles cached under the old key!)
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const reusedBackdrop = access.battleBackdropCanvas!;
      expect(reusedBackdrop).not.toBeNull();
      expect(access.battleBackdropKey.length).toBeGreaterThan(0);
      access.battleSpotlightCanvas = null;
      access.battleBackdropDungeonRef = null;
      access.battleBackdropKey = 'stale-prior-floor-key';

      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas') {
          el.getContext = () => {
            throw new Error('simulated spotlight getContext throw on rebake');
          };
        }
        return el;
      };
      stageSpy.resetCounters();
      expect(() =>
        access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      doc.createElement = origCreateElement;

      expect(reusedBackdrop.width).toBe(0);
      expect(reusedBackdrop.height).toBe(0);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleBackdropSeed).toBe('');
      expect(access.battleBackdropWidth).toBe(0);
      expect(access.battleBackdropHeight).toBe(0);
      expect(access.battleBackdropSecretBits).toBe(0);
      expect(stageSpy.fillRectCalls).toBeGreaterThan(0);

      // Case 3: Throwing cache.getContext('2d') on fresh backdrop canvas
      let throwingCtxBackdrop: FakeElement | null = null;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && throwingCtxBackdrop === null) {
          throwingCtxBackdrop = el;
          el.getContext = () => {
            throw new Error('simulated backdrop getContext failure');
          };
        }
        return el;
      };
      stageSpy.resetCounters();
      expect(() =>
        access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      doc.createElement = origCreateElement;

      expect(throwingCtxBackdrop).not.toBeNull();
      expect(throwingCtxBackdrop!.width).toBe(0);
      expect(throwingCtxBackdrop!.height).toBe(0);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(stageSpy.fillRectCalls).toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-C2] guards document===null, throwing createElement, invalid 0/NaN dims, and fractional uint32-truncating dims in battle backdrop & spotlight', () => {
    activeDom = installAuditDom({ search: '?seed=7102' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene();
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      // 1. Throwing document.createElement('canvas') when battleBackdropCanvas is null must fall back cleanly
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.battleBackdropKey = '';
      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;
      doc.createElement = (tag: string) => {
        if (tag.toLowerCase() === 'canvas') {
          throw new Error('simulated createElement canvas failure');
        }
        return origCreateElement(tag);
      };
      stageSpy.resetCounters();
      expect(() =>
        access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      doc.createElement = origCreateElement;
      expect(access.battleBackdropCanvas).toBeNull();
      expect(stageSpy.fillRectCalls).toBeGreaterThan(0);

      // 2. Invalid non-positive / NaN dimensions must NEVER cache a 0x0 canvas or drawImage it
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.battleBackdropKey = '';
      stageSpy.resetCounters();
      expect(() => access.drawCachedBattleBackdrop(stageSpy.ctx, 0, 0)).not.toThrow();
      expect(() => access.drawCachedBattleBackdrop(stageSpy.ctx, Number.NaN, 720)).not.toThrow();
      expect(() => access.drawCachedBattleBackdrop(stageSpy.ctx, -16, 120)).not.toThrow();
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(stageSpy.drawImageCalls).toBe(0);
      expect(access.ensureBattleSpotlightCanvas(0, 0)).toBeNull();
      expect(access.ensureBattleSpotlightCanvas(Number.NaN, 720)).toBeNull();

      // 3. Fractional viewport dims (800.5 x 600.5) on uint32-truncating DOM canvas must Math.ceil & hit cache on frame 2
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.battleBackdropKey = '';
      let backdropResizeCount = 0;
      let spotlightResizeCount = 0;
      let canvasIndex = 0;
      const installUint32Canvas = (el: FakeElement, onResize: () => void): FakeElement => {
        let rw = 0;
        let rh = 0;
        Object.defineProperty(el, 'width', {
          configurable: true,
          get: () => rw,
          set: (v: number) => {
            rw = Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
            onResize();
          },
        });
        Object.defineProperty(el, 'height', {
          configurable: true,
          get: () => rh,
          set: (v: number) => {
            rh = Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
          },
        });
        return el;
      };
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas') {
          canvasIndex += 1;
          if (canvasIndex === 1) {
            return installUint32Canvas(el, () => {
              backdropResizeCount += 1;
            });
          }
          if (canvasIndex === 2) {
            return installUint32Canvas(el, () => {
              spotlightResizeCount += 1;
            });
          }
        }
        return el;
      };
      stageSpy.resetCounters();
      access.drawCachedBattleBackdrop(stageSpy.ctx, 800.5, 600.5);
      const resizesAfterFrame1 = backdropResizeCount;
      const spotResizesAfterFrame1 = spotlightResizeCount;
      access.drawCachedBattleBackdrop(stageSpy.ctx, 800.5, 600.5);
      doc.createElement = origCreateElement;
      const bakedBackdrop = (scene as unknown as ExploreSceneAuditAccess).battleBackdropCanvas;
      expect(bakedBackdrop?.width).toBe(801);
      expect(bakedBackdrop?.height).toBe(601);
      expect(backdropResizeCount).toBe(resizesAfterFrame1);
      expect(spotlightResizeCount).toBe(spotResizesAfterFrame1);

      // 4. document === null must not throw in drawCachedBattleBackdrop or ensureBattleSpotlightCanvas
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.battleBackdropKey = '';
      const prevDoc = globalThis.document;
      Object.defineProperty(globalThis, 'document', {
        value: null,
        configurable: true,
        writable: true,
      });
      try {
        stageSpy.resetCounters();
        expect(() =>
          access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height),
        ).not.toThrow();
        expect(stageSpy.fillRectCalls).toBeGreaterThan(0);
        expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
      } finally {
        Object.defineProperty(globalThis, 'document', {
          value: prevDoc,
          configurable: true,
          writable: true,
        });
      }
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-D2] guards document===null, throwing settlement getContext, 0/NaN dims, and fractional uint32-truncating dims in settlement & prewarm methods', () => {
    activeDom = installAuditDom({ search: '?seed=7202' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene();
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'victory' };
      const doc = globalThis.document as unknown as { createElement: (tag: string) => FakeElement };
      const origCreateElement = doc.createElement;

      // 1. Throwing getContext('2d') on settlement canvas must not throw, must zero canvas, and fall back directly
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      let failedSettlementCanvas: FakeElement | null = null;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && failedSettlementCanvas === null) {
          failedSettlementCanvas = el;
          el.getContext = () => {
            throw new Error('simulated settlement backdrop getContext failure');
          };
        }
        return el;
      };
      stageSpy.resetCounters();
      expect(() =>
        access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      doc.createElement = origCreateElement;
      expect(failedSettlementCanvas).not.toBeNull();
      expect(failedSettlementCanvas!.width).toBe(0);
      expect(failedSettlementCanvas!.height).toBe(0);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(stageSpy.fillRectCalls).toBeGreaterThan(0);

      // 2. Invalid non-positive / NaN dimensions must NOT cache 0x0 or drawImage it
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      stageSpy.resetCounters();
      expect(() => access.renderSettlementStage(stageSpy.ctx, settlementVm, 0, 0)).not.toThrow();
      expect(() =>
        access.renderSettlementStage(stageSpy.ctx, settlementVm, Number.NaN, 720),
      ).not.toThrow();
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(stageSpy.drawImageCalls).toBe(0);

      // 3. Fractional viewport dims (800.5 x 600.5) on uint32-truncating canvas must Math.ceil & hit cache on frame 2
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      let settlementResizes = 0;
      let wrappedFirst = false;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && !wrappedFirst) {
          wrappedFirst = true;
          let rw = 0;
          let rh = 0;
          Object.defineProperty(el, 'width', {
            configurable: true,
            get: () => rw,
            set: (v: number) => {
              rw = Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
              settlementResizes += 1;
            },
          });
          Object.defineProperty(el, 'height', {
            configurable: true,
            get: () => rh,
            set: (v: number) => {
              rh = Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
            },
          });
        }
        return el;
      };
      access.renderSettlementStage(stageSpy.ctx, settlementVm, 800.5, 600.5);
      const resizesAfterFrame1 = settlementResizes;
      access.renderSettlementStage(stageSpy.ctx, settlementVm, 800.5, 600.5);
      doc.createElement = origCreateElement;
      const settledCanvas = (scene as unknown as ExploreSceneAuditAccess).settlementBackdropCanvas;
      expect(settledCanvas?.width).toBe(801);
      expect(settledCanvas?.height).toBe(601);
      expect(settlementResizes).toBe(resizesAfterFrame1);

      // 4. document === null must not throw in ensureBattleSurfacePrewarm, ensureGpuWarmupCanvasAndContext, or renderSettlementStage
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      const prevDoc = globalThis.document;
      Object.defineProperty(globalThis, 'document', {
        value: null,
        configurable: true,
        writable: true,
      });
      try {
        expect(() => access.ensureBattleSurfacePrewarm()).not.toThrow();
        expect(() => access.ensureGpuWarmupCanvasAndContext()).not.toThrow();
        expect(access.ensureGpuWarmupCanvasAndContext()).toBeNull();
        stageSpy.resetCounters();
        expect(() =>
          access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
        ).not.toThrow();
        expect(stageSpy.fillRectCalls).toBeGreaterThan(0);
      } finally {
        Object.defineProperty(globalThis, 'document', {
          value: prevDoc,
          configurable: true,
          writable: true,
        });
      }
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-E2] guards prewarmSingleRailSprite & drawFixedTurnOrderRail against document===null, null/throwing badge canvas, and throwing cache eviction proxies', () => {
    activeDom = installAuditDom({ search: '?seed=7203' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene();
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      const sampleSpec = {
        speciesId: 'echo_eave',
        clan: 'lamp' as const,
        element: 'water' as const,
        facing: 'right' as const,
      };
      const sampleBattle: NonNullable<UiViewModel['battle']> = {
        turn: 1,
        isBoss: false,
        allies: [],
        foes: [],
        turnOrder: [
          {
            instanceId: 'ally-1',
            speciesId: 'echo_eave',
            name: '檐下影',
            side: 'ally',
            clan: 'lamp',
            element: 'water',
            isCurrent: true,
            spd: 14,
          },
          {
            instanceId: 'foe-1',
            speciesId: 'cinder_moth',
            name: '烬蛾',
            side: 'foe',
            clan: 'ember',
            element: 'fire',
            isCurrent: false,
            spd: 11,
          },
        ],
        captureHint: '',
        log: [],
        activeActorId: 'ally-1',
        selectedTargetId: 'foe-1',
        skills: [],
        canCapture: false,
        captureChance: 0,
        canSwitch: false,
        canFlee: true,
        fleeChance: 0.65,
        phaseLabel: '我方回合',
      } as unknown as NonNullable<UiViewModel['battle']>;

      // 1. document === null must not throw in prewarmSingleRailSprite or drawFixedTurnOrderRail
      access.railSpriteCache.clear();
      const prevDoc = globalThis.document;
      Object.defineProperty(globalThis, 'document', {
        value: null,
        configurable: true,
        writable: true,
      });
      try {
        expect(() => access.prewarmSingleRailSprite(sampleSpec)).not.toThrow();
        stageSpy.resetCounters();
        expect(() => access.drawFixedTurnOrderRail(stageSpy.ctx, sampleBattle, null)).not.toThrow();
        expect(access.railSpriteCache.size).toBe(0);
        expect(stageSpy.drawImageCalls).toBe(0);
      } finally {
        Object.defineProperty(globalThis, 'document', {
          value: prevDoc,
          configurable: true,
          writable: true,
        });
      }

      // 2. Throwing getContext('2d') on badge canvas -> zeroed, not cached, direct fallback in rail
      const doc = globalThis.document as unknown as {
        createElement: (tag: string) => FakeElement | null;
      };
      const origCreateElement = doc.createElement;
      const failedCanvases: FakeElement[] = [];
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && el !== null) {
          failedCanvases.push(el);
          el.getContext = () => {
            throw new Error('simulated rail badge getContext failure');
          };
        }
        return el;
      };
      expect(() => access.prewarmSingleRailSprite(sampleSpec)).not.toThrow();
      stageSpy.resetCounters();
      expect(() => access.drawFixedTurnOrderRail(stageSpy.ctx, sampleBattle, null)).not.toThrow();
      doc.createElement = origCreateElement;
      expect(failedCanvases.length).toBeGreaterThanOrEqual(2);
      for (const c of failedCanvases) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
      expect(access.railSpriteCache.size).toBe(0);
      expect(stageSpy.drawImageCalls).toBe(0);

      // 3. createElement returning null -> no TypeError in either prewarm or rail draw
      doc.createElement = () => null;
      expect(() => access.prewarmSingleRailSprite(sampleSpec)).not.toThrow();
      expect(() => access.drawFixedTurnOrderRail(stageSpy.ctx, sampleBattle, null)).not.toThrow();
      doc.createElement = origCreateElement;

      // 4. Null context + throwing width=0/height=0 proxy -> absorbed cleanly
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && el !== null) {
          el.forceNullContext = true;
          el.throwOnZeroWidth = true;
          el.throwOnZeroHeight = true;
        }
        return el;
      };
      expect(() => access.prewarmSingleRailSprite(sampleSpec)).not.toThrow();
      expect(() => access.drawFixedTurnOrderRail(stageSpy.ctx, sampleBattle, null)).not.toThrow();
      doc.createElement = origCreateElement;

      // 5. Eviction at railSpriteCache.size >= 32 when an existing canvas throws on width=0 ->
      //    still zeroes remaining entries, clears cache, and caches/draws the new slot
      access.railSpriteCache.clear();
      const healthyOld: FakeElement[] = [];
      for (let i = 0; i < 32; i += 1) {
        const c = new FakeElement('canvas');
        c.width = 28;
        c.height = 28;
        if (i === 0) {
          c.throwOnZeroWidth = true;
          c.throwOnZeroHeight = true;
        } else {
          healthyOld.push(c);
        }
        access.railSpriteCache.set(`stale-${i}|lamp|water|left`, c);
      }
      stageSpy.resetCounters();
      expect(() => access.drawFixedTurnOrderRail(stageSpy.ctx, sampleBattle, null)).not.toThrow();
      for (const c of healthyOld) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
      expect(access.railSpriteCache.has('stale-0|lamp|water|left')).toBe(false);
      expect(access.railSpriteCache.size).toBe(2);
      expect(stageSpy.drawImageCalls).toBe(2);
    } finally {
      scene.dispose();
    }
  });

  it('[Perf-OpaqueBackdrop] requests { alpha: false } on battleBackdropCanvas & settlementBackdropCanvas with clean null-context fallback while preserving alpha on spotlight & rail badges', () => {
    activeDom = installAuditDom({ search: '?seed=7204' });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.loopRunning = true;

    const scene = new ExploreScene();
    const access = scene as unknown as ExploreSceneAuditAccess;
    scene.create();

    try {
      // 1. Prewarm must lock battleBackdropCanvas as opaque { alpha: false } while keeping battleSpotlightCanvas alpha-bearing
      access.battleBackdropCanvas = null;
      access.battleSpotlightCanvas = null;
      access.battleBackdropKey = '';
      expect(access.ensureBattleSurfacePrewarm()).toBe(true);
      const readAccess = (): ExploreSceneAuditAccess => scene as unknown as ExploreSceneAuditAccess;
      const prewarmedBackdrop = readAccess().battleBackdropCanvas;
      const prewarmedSpotlight = readAccess().battleSpotlightCanvas;
      expect(prewarmedBackdrop).not.toBeNull();
      expect(prewarmedSpotlight).not.toBeNull();
      expect(prewarmedBackdrop!.contextRequests[0]).toEqual({
        kind: '2d',
        hasOptions: true,
        options: { alpha: false },
      });
      expect(
        prewarmedSpotlight!.contextRequests.some(
          (r) =>
            r.hasOptions &&
            typeof r.options === 'object' &&
            r.options !== null &&
            (r.options as { readonly alpha?: unknown }).alpha === false,
        ),
      ).toBe(false);

      // 2. Direct bake & drawCachedBattleBackdrop on a fresh canvas requests { alpha: false }
      access.battleBackdropCanvas = null;
      access.battleBackdropKey = '';
      stageSpy.resetCounters();
      access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height);
      const bakedBackdrop = readAccess().battleBackdropCanvas;
      expect(bakedBackdrop).not.toBeNull();
      expect(bakedBackdrop!.contextRequests[0]).toEqual({
        kind: '2d',
        hasOptions: true,
        options: { alpha: false },
      });
      expect(stageSpy.drawImageCalls).toBe(1);

      // 3. When { alpha: false } getContext returns null or undefined, zero canvas cleanly & fall back to direct stage draw without redundant retry
      const doc = globalThis.document as unknown as {
        createElement: (tag: string) => FakeElement;
      };
      const origCreateElement = doc.createElement;
      for (const mode of ['null', 'undefined'] as const) {
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        let createdBackdrop: FakeElement | null = null;
        doc.createElement = (tag: string) => {
          const el = origCreateElement(tag);
          if (tag.toLowerCase() === 'canvas' && createdBackdrop === null) {
            createdBackdrop = el;
            el.rejectOpaqueContextMode = mode;
          }
          return el;
        };
        stageSpy.resetCounters();
        access.drawCachedBattleBackdrop(stageSpy.ctx, VIEWPORT.width, VIEWPORT.height);
        doc.createElement = origCreateElement;
        expect(createdBackdrop).not.toBeNull();
        expect(createdBackdrop!.contextRequests).toEqual([
          { kind: '2d', hasOptions: true, options: { alpha: false } },
        ]);
        expect(createdBackdrop!.width).toBe(0);
        expect(createdBackdrop!.height).toBe(0);
        expect(readAccess().battleBackdropCanvas).toBeNull();
        expect(stageSpy.drawImageSources).not.toContain(createdBackdrop);
        expect(stageSpy.fillRectCalls).toBeGreaterThan(0);
      }

      // 4. Fractional viewport on opaque battleBackdropCanvas pre-fills bgAbyss over ceil backing to prevent uninitialized edge slivers
      access.battleBackdropCanvas = null;
      access.battleBackdropKey = '';
      access.drawCachedBattleBackdrop(stageSpy.ctx, 800.5, 600.5);
      const fracBackdrop = readAccess().battleBackdropCanvas;
      expect(fracBackdrop).not.toBeNull();
      expect(fracBackdrop!.width).toBe(801);
      expect(fracBackdrop!.height).toBe(601);
      expect(fracBackdrop!.canvasSpy!.fillRectRecords).toContainEqual({
        fillStyle: '#0B0F1A',
        x: 0,
        y: 0,
        w: 801,
        h: 601,
      });

      // 5. renderSettlementStage requests { alpha: false } and zeroes + falls back cleanly on null context
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'victory' };
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      stageSpy.resetCounters();
      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      const settledCanvas = readAccess().settlementBackdropCanvas;
      expect(settledCanvas).not.toBeNull();
      expect(settledCanvas!.contextRequests[0]).toEqual({
        kind: '2d',
        hasOptions: true,
        options: { alpha: false },
      });
      expect(stageSpy.drawImageCalls).toBe(1);

      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      let fallbackSettled: FakeElement | null = null;
      doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (tag.toLowerCase() === 'canvas' && fallbackSettled === null) {
          fallbackSettled = el;
          el.rejectOpaqueContextMode = 'null';
        }
        return el;
      };
      stageSpy.resetCounters();
      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      doc.createElement = origCreateElement;
      expect(fallbackSettled).not.toBeNull();
      expect(fallbackSettled!.contextRequests).toEqual([
        { kind: '2d', hasOptions: true, options: { alpha: false } },
      ]);
      expect(fallbackSettled!.width).toBe(0);
      expect(fallbackSettled!.height).toBe(0);
      expect(readAccess().settlementBackdropCanvas).toBeNull();
      expect(stageSpy.fillRectCalls).toBeGreaterThan(0);

      // 6. Rail creature badge sprites MUST remain alpha-bearing (transparent portraits)
      access.railSpriteCache.clear();
      access.prewarmSingleRailSprite({
        speciesId: 'echo_eave',
        clan: 'lamp',
        element: 'water',
        facing: 'right',
      });
      const railBadge = access.railSpriteCache.get('echo_eave|lamp|water|right');
      expect(railBadge).toBeDefined();
      expect(
        railBadge!.contextRequests.some(
          (r) =>
            r.hasOptions &&
            typeof r.options === 'object' &&
            r.options !== null &&
            (r.options as { readonly alpha?: unknown }).alpha === false,
        ),
      ).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// I3 [P1]: Battle & Settlement Backdrop Cache Invalidates on 4F Corrode Tide & 3F Patrol Lanterns
// =============================================================================

describe('I3 [P1]: battleBackdropCanvas and settlementBackdropCanvas invalidate when 4F corrodeTide or 3F patrolLanterns change at identical (playerX, playerY, exploredPct)', () => {
  it('rebakes battleBackdropCanvas and settlementBackdropCanvas when 4F corrodeTide phase or 3F patrolLanterns position changes without moving player', () => {
    activeDom = installAuditDom({ search: '', reducedMotion: false });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess & {
      stageDungeonView: ReturnType<typeof import('../src/scenes/ExploreScene').buildStageDungeonView>;
      bakeBattleBackdropCanvas(w: number, h: number): void;
      battleBackdropKey: string;
      settlementBackdropKey: string;
      battleBackdropCanvas: FakeElement | null;
      settlementBackdropCanvas: FakeElement | null;
    };
    scene.create();
    try {
      const baseView = access.stageDungeonView;
      const cellCount = Math.max(1, baseView.width * baseView.height);
      const maskA = Array.from({ length: cellCount }, (_, idx) => idx % 3 === 0);
      const maskB = Array.from({ length: cellCount }, (_, idx) => idx % 2 === 0);

      // 1) 4F Corrode Tide: calm -> surge at identical (playerX, playerY, exploredPct)
      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: { phase: 'calm', floodedMask: maskA },
        patrolLanterns: undefined,
      };
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const calmBattleKey = access.battleBackdropKey;
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'victory' };
      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      const calmSettlementKey = access.settlementBackdropKey;

      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: { phase: 'surge', floodedMask: maskA },
        patrolLanterns: undefined,
      };
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(
        access.battleBackdropKey,
        '[I3] 4F corrodeTide calm -> surge must invalidate battleBackdropKey',
      ).not.toBe(calmBattleKey);
      const surgeBattleKey = access.battleBackdropKey;

      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      expect(
        access.settlementBackdropKey,
        '[I3] 4F corrodeTide calm -> surge must invalidate settlementBackdropKey',
      ).not.toBe(calmSettlementKey);

      // Mask change within same surge phase must also invalidate
      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: { phase: 'surge', floodedMask: maskB },
        patrolLanterns: undefined,
      };
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(
        access.battleBackdropKey,
        '[I3] 4F corrodeTide floodedMask mutation must invalidate battleBackdropKey',
      ).not.toBe(surgeBattleKey);

      // 2) 3F Patrol Lanterns: lantern moves (2,2) -> (4,2) at identical (playerX, playerY, exploredPct)
      access.stageDungeonView = {
        ...baseView,
        floor: 3,
        corrodeTide: undefined,
        patrolLanterns: [{ x: 2, y: 2, lightRadius: 3 }],
      };
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const lanternPosAKey = access.battleBackdropKey;

      access.stageDungeonView = {
        ...baseView,
        floor: 3,
        corrodeTide: undefined,
        patrolLanterns: [{ x: 4, y: 2, lightRadius: 3 }],
      };
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(
        access.battleBackdropKey,
        '[I3] 3F patrolLantern movement must invalidate battleBackdropKey',
      ).not.toBe(lanternPosAKey);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-J1] clears battleBackdropStageViewRef & battleBackdropFloorThemeSig across ensureBattleSurfacePrewarm, openBaseCampFromSettlement, launchHubRun, and restart dispatch', () => {
    activeDom = installAuditDom({ search: '', reducedMotion: false });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess & {
      stageDungeonView: ReturnType<typeof import('../src/scenes/ExploreScene').buildStageDungeonView>;
      bakeBattleBackdropCanvas(w: number, h: number): void;
      openBaseCampFromSettlement(): void;
      dispatch(input: { type: 'restart' }): void;
      battleBackdropKey: string;
      battleBackdropCanvas: FakeElement | null;
      battleBackdropStageViewRef: unknown;
      battleBackdropFloorThemeSig: string;
    };
    scene.create();
    try {
      const baseView = access.stageDungeonView;
      const cellCount = Math.max(1, baseView.width * baseView.height);
      const floodMask = Array.from({ length: cellCount }, (_, idx) => idx % 4 === 0);
      const floodView = {
        ...baseView,
        floor: 4,
        corrodeTide: { phase: 'surge' as const, floodedMask: floodMask },
        patrolLanterns: undefined,
      };

      const bakeFloodView = (): void => {
        access.stageDungeonView = floodView;
        access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
        expect(access.battleBackdropStageViewRef).toBe(floodView);
        expect(access.battleBackdropFloorThemeSig).not.toBe('');
      };

      // 1) ensureBattleSurfacePrewarm (when battleBackdropCanvas is recreated)
      bakeFloodView();
      access.battleBackdropCanvas = null;
      access.ensureBattleSurfacePrewarm();
      expect(
        access.battleBackdropStageViewRef,
        '[J1] ensureBattleSurfacePrewarm must clear battleBackdropStageViewRef',
      ).toBeNull();
      expect(
        access.battleBackdropFloorThemeSig,
        '[J1] ensureBattleSurfacePrewarm must clear battleBackdropFloorThemeSig',
      ).toBe('');

      // 2) openBaseCampFromSettlement
      bakeFloodView();
      access.openBaseCampFromSettlement();
      expect(
        access.battleBackdropStageViewRef,
        '[J1] openBaseCampFromSettlement must clear battleBackdropStageViewRef',
      ).toBeNull();
      expect(
        access.battleBackdropFloorThemeSig,
        '[J1] openBaseCampFromSettlement must clear battleBackdropFloorThemeSig',
      ).toBe('');

      // 3) dispatch({ type: 'restart' })
      bakeFloodView();
      access.dispatch({ type: 'restart' });
      expect(
        access.battleBackdropStageViewRef,
        '[J1] restart dispatch must clear battleBackdropStageViewRef',
      ).toBeNull();
      expect(
        access.battleBackdropFloorThemeSig,
        '[J1] restart dispatch must clear battleBackdropFloorThemeSig',
      ).toBe('');
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-J2] does not crash in renderSettlementStage or bakeBattleBackdropCanvas when corrodeTide is null or floodedMask is non-array', () => {
    activeDom = installAuditDom({ search: '', reducedMotion: false });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess & {
      stageDungeonView: ReturnType<typeof import('../src/scenes/ExploreScene').buildStageDungeonView>;
      bakeBattleBackdropCanvas(w: number, h: number): void;
      battleBackdropKey: string;
      settlementBackdropKey: string;
    };
    scene.create();
    try {
      const baseView = access.stageDungeonView;
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'victory' };

      // 1) corrodeTide: null must NOT throw in unguarded renderSettlementStage
      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: null as unknown as NonNullable<typeof baseView.corrodeTide>,
        patrolLanterns: null as unknown as typeof baseView.patrolLanterns,
      };
      expect(() =>
        access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(() =>
        access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();

      // 2) corrodeTide with malformed non-array floodedMask must NOT throw and still track phase
      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: {
          phase: 'calm',
          floodedMask: null as unknown as readonly boolean[],
        },
      };
      expect(() =>
        access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      const malformedCalmKey = access.settlementBackdropKey;

      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: {
          phase: 'surge',
          floodedMask: null as unknown as readonly boolean[],
        },
      };
      expect(() =>
        access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(access.settlementBackdropKey).not.toBe(malformedCalmKey);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-J3] steady 4F battle frames perform 0 O(W*H) floodedMask element reads while still invalidating on phase or mask changes', () => {
    activeDom = installAuditDom({ search: '', reducedMotion: false });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess & {
      stageDungeonView: ReturnType<typeof import('../src/scenes/ExploreScene').buildStageDungeonView>;
      bakeBattleBackdropCanvas(w: number, h: number): void;
      battleBackdropKey: string;
    };
    scene.create();
    try {
      const baseView = access.stageDungeonView;
      const cellCount = Math.max(16, baseView.width * baseView.height);
      const rawMask = Array.from({ length: cellCount }, (_, idx) => idx % 3 === 0);
      let maskIndexReads = 0;
      const trackedMask = new Proxy(rawMask, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            maskIndexReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const tideObj: { phase: 'calm' | 'surge'; floodedMask: readonly boolean[] } = {
        phase: 'calm',
        floodedMask: trackedMask,
      };
      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: tideObj,
        patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
      };

      // Cold bake reads mask once
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const readsAfterCold = maskIndexReads;
      expect(readsAfterCold).toBeGreaterThan(0);
      const coldKey = access.battleBackdropKey;

      // 10 steady battle frames MUST hit O(1) fast path with ZERO floodedMask element scans
      for (let frame = 0; frame < 10; frame += 1) {
        access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      }
      expect(
        maskIndexReads - readsAfterCold,
        '[J3] steady 4F battle frames must perform 0 floodedMask element scans',
      ).toBe(0);

      // In-place phase mutation on same stageView MUST still invalidate!
      tideObj.phase = 'surge';
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(
        access.battleBackdropKey,
        '[J3] in-place corrodeTide.phase flip must still invalidate battleBackdropKey',
      ).not.toBe(coldKey);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-K5] steady 4F settlement frames perform 0 O(W*H) floodedMask element reads while still invalidating on phase or mask changes', () => {
    activeDom = installAuditDom({ search: '', reducedMotion: false });
    const stageSpy = createSpyCanvas2D();
    phaserMockState.nextStageCtx = stageSpy.ctx;
    phaserMockState.gameBooted = true;
    phaserMockState.loopRunning = true;

    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const access = scene as unknown as ExploreSceneAuditAccess & {
      stageDungeonView: ReturnType<typeof import('../src/scenes/ExploreScene').buildStageDungeonView>;
      settlementBackdropKey: string;
    };
    scene.create();
    try {
      const baseView = access.stageDungeonView;
      const cellCount = Math.max(16, baseView.width * baseView.height);
      const rawMask = Array.from({ length: cellCount }, (_, idx) => idx % 3 === 0);
      let maskIndexReads = 0;
      const trackedMask = new Proxy(rawMask, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            maskIndexReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const tideObj: { phase: 'calm' | 'surge'; floodedMask: readonly boolean[] } = {
        phase: 'calm',
        floodedMask: trackedMask,
      };
      access.stageDungeonView = {
        ...baseView,
        floor: 4,
        corrodeTide: tideObj,
        patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
      };
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'victory' };

      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      const readsAfterCold = maskIndexReads;
      expect(readsAfterCold).toBeGreaterThan(0);
      const coldKey = access.settlementBackdropKey;

      for (let frame = 0; frame < 10; frame += 1) {
        access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      }
      expect(
        maskIndexReads - readsAfterCold,
        '[K5] steady 4F settlement frames must perform 0 floodedMask element scans',
      ).toBe(0);

      tideObj.phase = 'surge';
      access.renderSettlementStage(stageSpy.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);
      expect(
        access.settlementBackdropKey,
        '[K5] in-place corrodeTide.phase flip must still invalidate settlementBackdropKey',
      ).not.toBe(coldKey);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Static Redline Guard for Audit Target Files
// =============================================================================

describe('Redline guard for ExploreScene.ts and audit-explore-prewarm-context-restore.test.ts', () => {
  it('enforces zero Math.random, zero shadowBlur, zero pure white/black hex, and zero TS/ESLint suppressions', () => {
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
      ['audit-explore-prewarm-context-restore.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not call Math.random`).not.toMatch(mathRandomRe);
      expect(src, `${name} must not assign shadowBlur`).not.toMatch(shadowBlurRe);
      expect(src, `${name} must not contain pure white/black hex`).not.toMatch(pureHexRe);
      expect(src, `${name} must not contain TS/ESLint suppressions`).not.toMatch(suppressRe);
    }
  });
});
