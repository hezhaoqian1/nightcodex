import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser + spy on prewarmCreatureRenderer so we can verify exact sync vs
// deferred post-paint rAF floor-descent prewarm behavior without Canvas/WebGL.
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const phaserMockState: {
  nextStageCtx: CanvasRenderingContext2D | null;
  refreshCount: number;
} = {
  nextStageCtx: null,
  refreshCount: 0,
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureMap = new Map<string, MockCanvasTexture>();
      private readonly eventMap = new Map<string, Set<() => void>>();

      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          if (phaserMockState.nextStageCtx === null) {
            return null;
          }
          const ctx = phaserMockState.nextStageCtx;
          const tex: MockCanvasTexture = {
            getContext: () => ctx,
            refresh: () => {
              phaserMockState.refreshCount += 1;
            },
          };
          this.textureMap.set(key, tex);
          return tex;
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {},
        }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: (event: string, fn: () => void) => {
          const set = this.eventMap.get(event);
          if (!set) return;
          set.delete(fn);
          for (const handler of [...set]) {
            if ((handler as unknown as { __orig?: () => void }).__orig === fn) {
              set.delete(handler);
            }
          }
        },
        once: (event: string, fn: () => void) => {
          let set = this.eventMap.get(event);
          if (!set) {
            set = new Set();
            this.eventMap.set(event, set);
          }
          const wrapped = () => {
            set?.delete(wrapped);
            fn();
          };
          (wrapped as unknown as { __orig?: () => void }).__orig = fn;
          set.add(wrapped);
        },
        emit: (event: string) => {
          const set = this.eventMap.get(event);
          if (!set) return;
          for (const handler of [...set]) {
            handler();
          }
        },
      };
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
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

interface RecordedPrewarmCall {
  readonly specs: readonly CreatureRenderSpec[];
  readonly sizes: readonly number[];
}

const recordedPrewarmCalls: RecordedPrewarmCall[] = [];

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    prewarmCreatureRenderer: (
      specs: readonly CreatureRenderSpec[],
      sizes?: readonly number[],
      targetCtx?: CanvasRenderingContext2D,
    ): number => {
      recordedPrewarmCalls.push({
        specs: specs.map((spec) => ({ ...spec })),
        sizes: sizes !== undefined ? [...sizes] : [],
      });
      return actual.prewarmCreatureRenderer(specs, sizes, targetCtx);
    },
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import type { CreatureRenderSpec } from '../src/render/creatures';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState } from '../src/sim/index';
import type { BattleView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Canvas2D Allocation Tracker & Controllable rAF Harness
// =============================================================================

function createMockCanvas2D(): CanvasRenderingContext2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const noop = (): void => {};
  return {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    fillStyle: '#111622',
    strokeStyle: '#111622',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      fontStack.push(currentFont);
    },
    restore() {
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
    },
    setTransform: noop,
    resetTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 7.5 }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;
}

function makeDomRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    toJSON: () => ({ x, y, width, height }),
  } as DOMRect;
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public clientWidth = 0;
  public scrollWidth = 0;
  public maxWidth = 0;
  public maxHeight = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  private _width = 0;
  private _height = 0;
  private _className = '';
  private _textContent = '';

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get width(): number {
    return this._width;
  }

  public set width(v: number) {
    this._width = v;
    if (v > this.maxWidth) this.maxWidth = v;
  }

  public get height(): number {
    return this._height;
  }

  public set height(v: number) {
    this._height = v;
    if (v > this.maxHeight) this.maxHeight = v;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
    },
    toggle: (token: string, force?: boolean) => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attrs.delete(k);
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

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }
  public querySelector(_sel: string): FakeElement | null {
    return null;
  }
  public querySelectorAll(): FakeElement[] {
    return [];
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 120, 36);
  }
  public getContext(): CanvasRenderingContext2D {
    return createMockCanvas2D();
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly cancelledRafIds: number[];
  readonly scheduledRafIds: number[];
  readonly capturedCallbacks: FrameRequestCallback[];
  readonly stepOneRafBatch: () => number;
  readonly flushAllRafs: () => number;
  readonly setGlobalRaf: (
    raf: ((cb: FrameRequestCallback) => number) | undefined,
    caf: ((id: number) => void) | undefined,
  ) => void;
  readonly restore: () => void;
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: InstalledEnv | null = null;

function installEnv(search = '?new=1&seed=256'): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };

  const createdCanvases: FakeElement[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];
  const scheduledRafIds: number[] = [];
  const capturedCallbacks: FrameRequestCallback[] = [];
  let nextRafId = 1;

  const rafImpl = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    scheduledRafIds.push(id);
    capturedCallbacks.push(cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    cancelledRafIds.push(id);
    pendingRafs.delete(id);
  };

  const host = new FakeElement('div');
  const fakeDoc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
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

  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const winObj: Record<string, unknown> = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: rafImpl,
    cancelAnimationFrame: cafImpl,
  };

  const setGlobal = (key: string, value: unknown): void => {
    if (value === undefined) {
      Reflect.deleteProperty(globalThis, key);
    } else {
      Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
      });
    }
  };

  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', fakeDoc);
  setGlobal('window', winObj);
  setGlobal('localStorage', storage);
  setGlobal('requestAnimationFrame', rafImpl);
  setGlobal('cancelAnimationFrame', cafImpl);

  const stepOneRafBatch = (): number => {
    const entries = [...pendingRafs.entries()];
    pendingRafs.clear();
    let ran = 0;
    for (const [, cb] of entries) {
      ran += 1;
      cb(16.7 * ran);
    }
    return ran;
  };

  const flushAllRafs = (): number => {
    let total = 0;
    let guard = 0;
    while (pendingRafs.size > 0 && guard < 20) {
      guard += 1;
      total += stepOneRafBatch();
    }
    return total;
  };

  const env: InstalledEnv = {
    host,
    createdCanvases,
    pendingRafs,
    cancelledRafIds,
    scheduledRafIds,
    capturedCallbacks,
    stepOneRafBatch,
    flushAllRafs,
    setGlobalRaf: (raf, caf) => {
      setGlobal('requestAnimationFrame', raf);
      setGlobal('cancelAnimationFrame', caf);
      winObj.requestAnimationFrame = raf;
      winObj.cancelAnimationFrame = caf;
    },
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreSceneDeferredPrewarmAccess {
  runState: RunState | null;
  sceneCreated: boolean;
  cleanedUp: boolean;
  baseCampOpen: boolean;
  prewarmedFloorTag: string;
  fontAtlasPrewarmed: boolean;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  deferredFloorPrewarmRafId: number | null;
  deferredFloorPrewarmRafGen: number;
  stageCtx: CanvasRenderingContext2D | null;
  prewarmFloorAssets(): void;
  scheduleDeferredFloorPrewarm(): boolean;
  cancelDeferredFloorPrewarm(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  openBaseCampFromSettlement(): void;
  handleRestartRequest(seedOverride?: number): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function createLiveSceneHarness(seed = 256): {
  readonly env: InstalledEnv;
  readonly scene: ExploreScene;
  readonly access: ExploreSceneDeferredPrewarmAccess;
} {
  const env = installEnv(`?new=1&seed=${seed}`);
  phaserMockState.nextStageCtx = createMockCanvas2D();
  phaserMockState.refreshCount = 0;

  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();
  const access = scene as unknown as ExploreSceneDeferredPrewarmAccess;
  return { env, scene, access };
}

function positionPlayerOnUnlockedStairs(state: RunState): RunState {
  const stairsPos = state.dungeon.stairsPos;
  return {
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      stairsUnlocked: true,
      playerPos: { x: stairsPos.x, y: stairsPos.y },
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
}

function countBadge28Canvases(canvases: readonly FakeElement[]): number {
  return canvases.filter((c) => c.maxWidth === 28 && c.maxHeight === 28).length;
}

afterEach(() => {
  recordedPrewarmCalls.length = 0;
  phaserMockState.nextStageCtx = null;
  phaserMockState.refreshCount = 0;
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// [QA-Perf-seed256-F3F4][P1] Deferred Post-Paint Floor Descent Prewarm
// =============================================================================

describe('R93 [QA-Perf-seed256-F3F4][P1]: Deferred post-paint floor-descent prewarm', () => {
  it('defers heavy creature & 28x28 rail-badge prewarm off the synchronous Enter descent frame (1F->2F->3F->4F on seed 256) and warms cleanly once deferred rAF fires', () => {
    const h = createLiveSceneHarness(256);
    try {
      // Boot create() MUST remain synchronous (no regression for Frame-0 startup prewarm)
      expect(recordedPrewarmCalls.length).toBeGreaterThanOrEqual(1);
      expect(h.access.railSpriteCache.size).toBeGreaterThan(0);

      // Advance floor 1 -> 2 -> 3 -> 4 via real dispatch({ type: 'interact' }) on stairs (Enter key path)
      for (const targetFloor of [2, 3, 4] as const) {
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.createdCanvases.length = 0;
        h.env.scheduledRafIds.length = 0;
        h.env.cancelledRafIds.length = 0;

        // Synchronous Enter/interact descent turn
        h.access.dispatch({ type: 'interact' });

        expect(h.access.runState?.floor).toBe(targetFloor);
        expect(h.access.runState?.phase).toBe('explore');

        // ZERO synchronous prewarmCreatureRenderer calls and ZERO 28x28 badge canvases on descent frame!
        expect(
          recordedPrewarmCalls.length,
          `Floor ${targetFloor} descent must make 0 sync prewarmCreatureRenderer calls`,
        ).toBe(0);
        expect(
          countBadge28Canvases(h.env.createdCanvases),
          `Floor ${targetFloor} descent must allocate 0 sync 28x28 rail badge canvases`,
        ).toBe(0);
        expect(h.access.railSpriteCache.size).toBe(0);
        expect(typeof h.access.deferredFloorPrewarmRafId).toBe('number');
        expect(h.env.pendingRafs.size).toBeGreaterThanOrEqual(1);

        // Post-paint double-rAF: Frame N outer rAF yields to let the descent frame paint first
        h.env.stepOneRafBatch();
        expect(
          recordedPrewarmCalls.length,
          `Floor ${targetFloor} outer rAF must yield before painting finishes`,
        ).toBe(0);
        expect(countBadge28Canvases(h.env.createdCanvases)).toBe(0);
        expect(typeof h.access.deferredFloorPrewarmRafId).toBe('number');

        // Frame N+1 inner rAF runs prewarmFloorAssets() cleanly on an idle post-paint frame
        h.env.flushAllRafs();
        expect(
          recordedPrewarmCalls.length,
          `Floor ${targetFloor} post-paint rAF must warm creature renderer once`,
        ).toBe(1);
        expect(
          countBadge28Canvases(h.env.createdCanvases),
          `Floor ${targetFloor} post-paint rAF must populate 28x28 rail badges`,
        ).toBeGreaterThan(0);
        expect(h.access.railSpriteCache.size).toBeGreaterThan(0);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
      }
      expect(h.access.deferredFloorPrewarmRafId).toBeNull();
    } finally {
      h.scene.dispose();
    }
  });

  it('coalesces repeated scheduleDeferredFloorPrewarm() calls into a single rAF handle across both outer and inner ticks', () => {
    const h = createLiveSceneHarness(256);
    try {
      h.env.flushAllRafs();
      recordedPrewarmCalls.length = 0;
      h.env.createdCanvases.length = 0;
      h.env.scheduledRafIds.length = 0;
      h.access.prewarmedFloorTag = '';
      h.access.railSpriteCache.clear();

      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      const outerHandle = h.access.deferredFloorPrewarmRafId;
      expect(typeof outerHandle).toBe('number');
      expect(h.env.scheduledRafIds.length).toBe(1);

      // Repeated calls while outer rAF is pending MUST coalesce onto the same handle
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.deferredFloorPrewarmRafId).toBe(outerHandle);
      expect(h.env.scheduledRafIds.length).toBe(1);

      // Step into inner rAF and verify repeated calls STILL coalesce onto the inner handle
      h.env.stepOneRafBatch();
      const innerHandle = h.access.deferredFloorPrewarmRafId;
      expect(typeof innerHandle).toBe('number');
      expect(innerHandle).not.toBe(outerHandle);
      expect(h.env.scheduledRafIds.length).toBe(2);

      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.deferredFloorPrewarmRafId).toBe(innerHandle);
      expect(h.env.scheduledRafIds.length).toBe(2);

      // Complete inner rAF -> runs exactly once
      h.env.flushAllRafs();
      expect(recordedPrewarmCalls.length).toBe(1);
      expect(h.access.deferredFloorPrewarmRafId).toBeNull();
    } finally {
      h.scene.dispose();
    }
  });

  it('cancels pending deferred prewarm cleanly on teardownResources(false), dispose(), openBaseCampFromSettlement(), restart/launchHubRun(), direct prewarmFloorAssets(), and battle entry with 0 late executions', () => {
    // Subcase A: teardownResources(false)
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.scheduledRafIds.length = 0;
        h.env.cancelledRafIds.length = 0;
        h.env.capturedCallbacks.length = 0;

        h.access.dispatch({ type: 'interact' });
        const pendingId = h.access.deferredFloorPrewarmRafId!;
        expect(typeof pendingId).toBe('number');
        const captured = [...h.env.capturedCallbacks];

        h.access.teardownResources(false);

        expect(h.env.cancelledRafIds).toContain(pendingId);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        expect(h.env.pendingRafs.has(pendingId)).toBe(false);

        // Late invocation of stale callback must be a complete no-op
        for (const cb of captured) {
          expect(() => cb(33.4)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      } finally {
        h.scene.dispose();
        h.env.restore();
        activeEnv = null;
      }
    }

    // Subcase B: dispose() while inner rAF is pending
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.scheduledRafIds.length = 0;
        h.env.cancelledRafIds.length = 0;
        h.env.capturedCallbacks.length = 0;

        h.access.dispatch({ type: 'interact' });
        h.env.stepOneRafBatch(); // Advance to inner rAF
        const innerId = h.access.deferredFloorPrewarmRafId!;
        expect(typeof innerId).toBe('number');
        const captured = [...h.env.capturedCallbacks];

        h.scene.dispose();

        expect(h.env.cancelledRafIds).toContain(innerId);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        for (const cb of captured) {
          expect(() => cb(50.1)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      } finally {
        h.scene.dispose();
        h.env.restore();
        activeEnv = null;
      }
    }

    // Subcase C: openBaseCampFromSettlement()
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.cancelledRafIds.length = 0;
        h.env.capturedCallbacks.length = 0;

        h.access.dispatch({ type: 'interact' });
        const pendingId = h.access.deferredFloorPrewarmRafId!;
        const captured = [...h.env.capturedCallbacks];

        h.access.openBaseCampFromSettlement();

        expect(h.env.cancelledRafIds).toContain(pendingId);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        for (const cb of captured) {
          expect(() => cb(33.4)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      } finally {
        h.scene.dispose();
        h.env.restore();
        activeEnv = null;
      }
    }

    // Subcase D: restartRun / handleRestartRequest / launchHubRun runs sync prewarm AND cancels pending deferred handle
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.cancelledRafIds.length = 0;
        h.env.capturedCallbacks.length = 0;

        h.access.dispatch({ type: 'interact' });
        const pendingId = h.access.deferredFloorPrewarmRafId!;
        const captured = [...h.env.capturedCallbacks];
        expect(recordedPrewarmCalls.length).toBe(0);

        h.access.handleRestartRequest(93001);

        expect(h.env.cancelledRafIds).toContain(pendingId);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        // Restart itself MUST still prewarm synchronously!
        expect(recordedPrewarmCalls.length).toBe(1);
        expect(h.access.railSpriteCache.size).toBeGreaterThan(0);

        // Stale deferred callback firing late must NOT re-trigger prewarm
        recordedPrewarmCalls.length = 0;
        for (const cb of captured) {
          expect(() => cb(66.8)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      } finally {
        h.scene.dispose();
        h.env.restore();
        activeEnv = null;
      }
    }

    // Subcase E: direct synchronous prewarmFloorAssets() cancels stale pending deferred handle
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.cancelledRafIds.length = 0;
        h.env.capturedCallbacks.length = 0;

        h.access.dispatch({ type: 'interact' });
        const pendingId = h.access.deferredFloorPrewarmRafId!;
        const captured = [...h.env.capturedCallbacks];

        h.access.prewarmFloorAssets();

        expect(h.env.cancelledRafIds).toContain(pendingId);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        expect(recordedPrewarmCalls.length).toBe(1);

        // Even if prewarmedFloorTag is cleared later, stale captured callback MUST NOT fire
        recordedPrewarmCalls.length = 0;
        h.access.prewarmedFloorTag = '';
        for (const cb of captured) {
          expect(() => cb(83.5)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      } finally {
        h.scene.dispose();
        h.env.restore();
        activeEnv = null;
      }
    }

    // Subcase F: battle start before deferred rAF fires cancels cleanly with 0 mid-battle deferred spike
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.cancelledRafIds.length = 0;
        h.env.capturedCallbacks.length = 0;

        h.access.dispatch({ type: 'interact' });
        const pendingId = h.access.deferredFloorPrewarmRafId!;
        const captured = [...h.env.capturedCallbacks];
        expect(typeof pendingId).toBe('number');

        const exploreRun = h.access.runState!;
        const battleRun: RunState = {
          ...exploreRun,
          phase: 'battle',
          lastEvents: [],
        };
        h.access.runState = battleRun;
        h.access.updatePresentationState({ type: 'move', dir: 'right' }, exploreRun, battleRun, null);

        expect(h.env.cancelledRafIds).toContain(pendingId);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        for (const cb of captured) {
          expect(() => cb(50.0)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      } finally {
        h.scene.dispose();
        h.env.restore();
        activeEnv = null;
      }
    }

    // Subcase G: rapid back-to-back floor descent (F1->F2 then F2->F3 before F2 rAF fires) cancels F2 handle and only warms F3
    {
      const h = createLiveSceneHarness(256);
      try {
        h.env.flushAllRafs();
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        recordedPrewarmCalls.length = 0;
        h.env.cancelledRafIds.length = 0;

        h.access.dispatch({ type: 'interact' });
        expect(h.access.runState?.floor).toBe(2);
        const f2Handle = h.access.deferredFloorPrewarmRafId!;
        expect(typeof f2Handle).toBe('number');
        expect(recordedPrewarmCalls.length).toBe(0);

        // Immediately descend to F3 before F2 rAF fires
        h.access.runState = positionPlayerOnUnlockedStairs(h.access.runState!);
        h.access.dispatch({ type: 'interact' });
        expect(h.access.runState?.floor).toBe(3);
        const f3Handle = h.access.deferredFloorPrewarmRafId!;
        expect(typeof f3Handle).toBe('number');
        expect(f3Handle).not.toBe(f2Handle);
        expect(h.env.cancelledRafIds).toContain(f2Handle);
        expect(recordedPrewarmCalls.length).toBe(0);

        h.env.flushAllRafs();
        expect(recordedPrewarmCalls.length).toBe(1);
        expect(h.access.prewarmedFloorTag).toContain(':3:');
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
      } finally {
        h.scene.dispose();
      }
    }
  });

  it('degrades cleanly on missing, throwing, non-numeric/non-finite, synchronous, and handle-0 requestAnimationFrame with zero orphaned callbacks', () => {
    const h = createLiveSceneHarness(256);
    try {
      h.env.flushAllRafs();

      // 1. Missing requestAnimationFrame -> synchronous fallback when active, safe no-op when cleanedUp
      h.env.setGlobalRaf(undefined, undefined);
      h.access.prewarmedFloorTag = '';
      h.access.railSpriteCache.clear();
      recordedPrewarmCalls.length = 0;
      expect(() => h.access.scheduleDeferredFloorPrewarm()).not.toThrow();
      expect(recordedPrewarmCalls.length).toBe(1);
      expect(h.access.railSpriteCache.size).toBeGreaterThan(0);

      // 2. Throwing requestAnimationFrame -> bumps gen, falls back synchronously, zero orphaned execution
      const orphanedFromThrow: FrameRequestCallback[] = [];
      h.env.setGlobalRaf(
        (cb: FrameRequestCallback) => {
          orphanedFromThrow.push(cb);
          throw new Error('stubbed rAF failure');
        },
        undefined,
      );
      h.access.prewarmedFloorTag = '';
      h.access.railSpriteCache.clear();
      recordedPrewarmCalls.length = 0;
      const genBeforeThrow = h.access.deferredFloorPrewarmRafGen;
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(false);
      expect(h.access.deferredFloorPrewarmRafGen).toBeGreaterThan(genBeforeThrow);
      expect(h.access.deferredFloorPrewarmRafId).toBeNull();
      expect(recordedPrewarmCalls.length).toBe(1);

      // If hostile shim fires the callback captured before throwing, it MUST be ignored
      recordedPrewarmCalls.length = 0;
      h.access.prewarmedFloorTag = '';
      for (const cb of orphanedFromThrow) {
        expect(() => cb(16.7)).not.toThrow();
      }
      expect(recordedPrewarmCalls.length).toBe(0);

      // 3. Non-numeric / non-finite rAF return handles (NaN, Infinity, undefined, string)
      for (const badHandle of [Number.NaN, Number.POSITIVE_INFINITY, undefined, 'bad'] as const) {
        const orphanedBad: FrameRequestCallback[] = [];
        h.env.setGlobalRaf(
          (cb: FrameRequestCallback) => {
            orphanedBad.push(cb);
            return badHandle as unknown as number;
          },
          undefined,
        );
        h.access.prewarmedFloorTag = '';
        h.access.railSpriteCache.clear();
        recordedPrewarmCalls.length = 0;
        const genBeforeBad = h.access.deferredFloorPrewarmRafGen;

        expect(h.access.scheduleDeferredFloorPrewarm()).toBe(false);
        expect(h.access.deferredFloorPrewarmRafGen).toBeGreaterThan(genBeforeBad);
        expect(h.access.deferredFloorPrewarmRafId).toBeNull();
        expect(recordedPrewarmCalls.length).toBe(1);

        // Orphaned callback MUST NOT execute
        recordedPrewarmCalls.length = 0;
        h.access.prewarmedFloorTag = '';
        for (const cb of orphanedBad) {
          expect(() => cb(33.4)).not.toThrow();
        }
        expect(recordedPrewarmCalls.length).toBe(0);
      }

      // 4. Inner rAF failing after outer rAF succeeded -> bumps gen & falls back cleanly with zero orphaned inner execution
      let callIdx = 0;
      let outerCaptured: FrameRequestCallback | null = null;
      let orphanedInner: FrameRequestCallback | null = null;
      h.env.setGlobalRaf(
        (cb: FrameRequestCallback) => {
          callIdx += 1;
          if (callIdx === 1) {
            outerCaptured = cb;
            return 42;
          }
          orphanedInner = cb;
          return Number.NaN;
        },
        () => {},
      );
      h.access.prewarmedFloorTag = '';
      h.access.railSpriteCache.clear();
      recordedPrewarmCalls.length = 0;
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.deferredFloorPrewarmRafId).toBe(42);
      expect(outerCaptured).not.toBeNull();
      expect(() => outerCaptured?.(16.7)).not.toThrow();
      expect(h.access.deferredFloorPrewarmRafId).toBeNull();
      expect(recordedPrewarmCalls.length).toBe(1);

      recordedPrewarmCalls.length = 0;
      h.access.prewarmedFloorTag = '';
      expect(() => orphanedInner?.(33.4)).not.toThrow();
      expect(recordedPrewarmCalls.length).toBe(0);

      // 5. Synchronous rAF -> executes cleanly without wedging deferredFloorPrewarmRafId
      let syncId = 100;
      h.env.setGlobalRaf(
        (cb: FrameRequestCallback) => {
          const id = ++syncId;
          cb(16.7);
          return id;
        },
        undefined,
      );
      h.access.prewarmedFloorTag = '';
      h.access.railSpriteCache.clear();
      recordedPrewarmCalls.length = 0;
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.deferredFloorPrewarmRafId).toBeNull();
      expect(recordedPrewarmCalls.length).toBe(1);

      // 6. Handle 0 + throwing cancelAnimationFrame -> preserves handle 0, cancels via cancelAnimationFrame(0), ignores late callback
      const cancelledHandles: number[] = [];
      let lateZeroCb: FrameRequestCallback | null = null;
      h.env.setGlobalRaf(
        (cb: FrameRequestCallback) => {
          lateZeroCb = cb;
          return 0;
        },
        (id: number) => {
          cancelledHandles.push(id);
          throw new Error('stubbed cancelAnimationFrame failure');
        },
      );
      h.access.prewarmedFloorTag = '';
      recordedPrewarmCalls.length = 0;
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(true);
      expect(h.access.deferredFloorPrewarmRafId).toBe(0);
      expect(() => h.access.cancelDeferredFloorPrewarm()).not.toThrow();
      expect(cancelledHandles).toEqual([0]);
      expect(h.access.deferredFloorPrewarmRafId).toBeNull();
      expect(() => lateZeroCb?.(16.7)).not.toThrow();
      expect(recordedPrewarmCalls.length).toBe(0);

      // 7. When cleanedUp === true, scheduleDeferredFloorPrewarm() is a safe no-op even if rAF is missing
      h.env.setGlobalRaf(undefined, undefined);
      h.access.cleanedUp = true;
      h.access.prewarmedFloorTag = '';
      recordedPrewarmCalls.length = 0;
      expect(h.access.scheduleDeferredFloorPrewarm()).toBe(false);
      expect(recordedPrewarmCalls.length).toBe(0);
    } finally {
      h.scene.dispose();
    }
  });

  it('handles bare Object.create(ExploreScene.prototype) stubs cleanly with 0 cancelAnimationFrame(undefined) and finite gen', () => {
    const env = installEnv('?new=1&seed=256');
    const cancelledRawArgs: unknown[] = [];
    const queued = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    env.setGlobalRaf(
      (cb: FrameRequestCallback) => {
        const id = nextId++;
        queued.set(id, cb);
        return id;
      },
      (id: number) => {
        cancelledRawArgs.push(id);
        queued.delete(id);
      },
    );

    const bareStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneDeferredPrewarmAccess;
    expect(bareStub.deferredFloorPrewarmRafId).toBeUndefined();
    expect(bareStub.deferredFloorPrewarmRafGen).toBeUndefined();

    // Bare stub: cancel & schedule & prewarmFloorAssets must never throw or call cancelAnimationFrame(undefined)
    expect(() => bareStub.cancelDeferredFloorPrewarm()).not.toThrow();
    expect(cancelledRawArgs).toEqual([]);
    expect(Number.isFinite(bareStub.deferredFloorPrewarmRafGen)).toBe(true);
    expect(bareStub.deferredFloorPrewarmRafGen).toBe(1);
    expect(bareStub.deferredFloorPrewarmRafId).toBeNull();

    // sceneCreated is falsy -> returns false cleanly
    expect(bareStub.scheduleDeferredFloorPrewarm()).toBe(false);
    expect(queued.size).toBe(0);

    expect(() => bareStub.prewarmFloorAssets()).not.toThrow();
    expect(cancelledRawArgs).toEqual([]);

    // Active prototype stub (no constructor field initializers) acquires handle 0, coalesces, and cancels handle 0 cleanly
    const activeStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneDeferredPrewarmAccess;
    activeStub.sceneCreated = true;
    activeStub.cleanedUp = false;
    activeStub.runState = createRun(256, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }],
    });

    expect(activeStub.scheduleDeferredFloorPrewarm()).toBe(true);
    expect(activeStub.deferredFloorPrewarmRafId).toBe(0);
    expect(Number.isFinite(activeStub.deferredFloorPrewarmRafGen)).toBe(true);
    expect(activeStub.scheduleDeferredFloorPrewarm()).toBe(true);
    expect(queued.size).toBe(1);

    activeStub.cancelDeferredFloorPrewarm();
    expect(cancelledRawArgs).toEqual([0]);
    expect(activeStub.deferredFloorPrewarmRafId).toBeNull();
    expect(queued.size).toBe(0);
  });

  it('preserves all critical static anchors in ExploreScene.ts (descend railSpriteCache, dispatch boundOutroUnitIds, r52 altarBurst)', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const dispatchStart = sceneSrc.indexOf('private dispatch(');
    expect(dispatchStart).toBeGreaterThan(-1);
    expect(sceneSrc.slice(dispatchStart, dispatchStart + 500)).toContain(
      'this.boundOutroUnitIds.clear();',
    );

    const descendStart = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    expect(descendStart).toBeGreaterThan(-1);
    expect(sceneSrc.slice(descendStart, descendStart + 1400)).toContain(
      'this.railSpriteCache.clear();',
    );

    expect(sceneSrc).toContain('if (!this.reducedMotion && this.altarBurst !== null)');
  });
});
