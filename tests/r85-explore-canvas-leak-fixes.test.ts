import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with real event emitter & spyable CanvasTexture
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const phaserMockState: {
  nextStageCtx: CanvasRenderingContext2D | null;
} = {
  nextStageCtx: null,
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
            refresh: () => {},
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
      public readonly game = { canvas: null };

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
import { disposeCreatureCaches } from '../src/render/creatures';
import {
  MAX_EMBLEM_CACHE_BYTES,
  MAX_EMBLEM_CACHE_ENTRIES,
  disposeEmblemCaches,
  drawClanEmblem,
  drawElementEmblem,
  getEmblemCacheStats,
} from '../src/render/emblems';
import type { ClanId, ElementId } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';

// =============================================================================
// Minimal Headless DOM, Canvas2D & OffscreenCanvas Harness
// =============================================================================

function createMockCanvas2D(): CanvasRenderingContext2D {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const noop = (): void => {};

  const ctx = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    shadowBlur: 0,
    shadowColor: 'transparent',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      fontStack.push(currentFont);
    },
    restore() {
      const prev = fontStack.pop();
      if (prev !== undefined) {
        currentFont = prev;
      }
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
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
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
    measureText: (text: string): TextMetrics => ({ width: text.length * 7.2 }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  };

  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeOffscreenCanvas {
  public width: number;
  public height: number;
  private cachedCtx: CanvasRenderingContext2D | null = null;

  public constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.cachedCtx === null) {
      this.cachedCtx = createMockCanvas2D();
    }
    return this.cachedCtx;
  }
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

type ContextBehavior = 'normal' | 'null' | 'undefined' | 'throw';

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public textContent = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  private _width = 0;
  private _height = 0;
  public maxWidth = 0;
  public maxHeight = 0;
  public scrollTop = 0;
  public contextBehavior: ContextBehavior = 'normal';
  public throwOnZeroWidth = false;
  public throwOnZeroHeight = false;
  public throwOnPositiveHeight = false;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private cachedCtx: CanvasRenderingContext2D | null = null;

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get width(): number {
    return this._width;
  }

  public set width(v: number) {
    if (v === 0 && this.throwOnZeroWidth) {
      throw new Error('hostile width=0 setter');
    }
    this._width = v;
    if (v > this.maxWidth) this.maxWidth = v;
  }

  public get height(): number {
    return this._height;
  }

  public set height(v: number) {
    if (v === 0 && this.throwOnZeroHeight) {
      throw new Error('hostile height=0 setter');
    }
    if (v > 0 && this.throwOnPositiveHeight) {
      throw new Error('hostile positive height setter');
    }
    this._height = v;
    if (v > this.maxHeight) this.maxHeight = v;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
    },
    toggle: (token: string, force?: boolean) => {
      if (force === true) {
        this.classes.add(token);
        return true;
      }
      if (force === false) {
        this.classes.delete(token);
        return false;
      }
      if (this.classes.has(token)) {
        this.classes.delete(token);
        return false;
      }
      this.classes.add(token);
      return true;
    },
    contains: (token: string) => this.classes.has(token),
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
  public getAttributeNames(): string[] {
    return [...this.attrs.keys()];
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
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }
  public querySelectorAll(): FakeElement[] {
    return [];
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    };
  }
  public getContext(kind: string): CanvasRenderingContext2D | null | undefined {
    if (kind !== '2d') return null;
    if (this.contextBehavior === 'null') return null;
    if (this.contextBehavior === 'undefined') return undefined;
    if (this.contextBehavior === 'throw') {
      throw new Error('2D context pool exhausted');
    }
    if (this.cachedCtx === null) {
      this.cachedCtx = createMockCanvas2D();
    }
    return this.cachedCtx;
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'OffscreenCanvas',
] as const;

interface InstalledTestEnv {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly createdOffscreenCanvases: FakeOffscreenCanvas[];
  readonly restore: () => void;
}

function installTestEnv(): InstalledTestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
  const createdOffscreenCanvases: FakeOffscreenCanvas[] = [];
  const host = new FakeElement('div');

  const fakeDocument = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWindow: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  class TrackedOffscreenCanvas extends FakeOffscreenCanvas {
    public constructor(width: number, height: number) {
      super(width, height);
      createdOffscreenCanvases.push(this);
    }
  }

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'OffscreenCanvas', {
    value: TrackedOffscreenCanvas,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host,
    createdCanvases,
    createdOffscreenCanvases,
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

interface SceneInternals {
  battleSpotlightCanvas: FakeElement | null;
  audioDisposed: boolean;
  readonly events: { emit: (ev: string) => void };
  ensureBattleSpotlightCanvas(width: number, height: number): FakeElement | null;
}

const ALL_CLANS: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
const ALL_ELEMENTS: readonly ElementId[] = ['wood', 'fire', 'earth', 'metal', 'water'];

let activeEnv: InstalledTestEnv | null = null;

afterEach(() => {
  disposeTileCaches();
  disposeCreatureCaches();
  disposeEmblemCaches();
  phaserMockState.nextStageCtx = null;
  vi.restoreAllMocks();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// [R84-1][P1]: ExploreScene.teardownResources() wires disposeEmblemCaches()
// =============================================================================

describe('R85 [R84-1][P1]: ExploreScene teardown disposes OffscreenCanvas emblem caches', () => {
  it('clears emblem bitmap cache and zeroes OffscreenCanvas dimensions on Phaser SHUTDOWN and post-SHUTDOWN DESTROY', () => {
    activeEnv = installTestEnv();
    disposeEmblemCaches();
    phaserMockState.nextStageCtx = createMockCanvas2D();

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as SceneInternals;

    try {
      // 1. Populate emblem cache via drawClanEmblem & drawElementEmblem (sizes 48/40 so all 9 allocate fresh OffscreenCanvases)
      const drawCtx = createMockCanvas2D();
      const startOffscreenIdx = activeEnv.createdOffscreenCanvases.length;
      for (const clan of ALL_CLANS) {
        drawClanEmblem(drawCtx, clan, 32, 32, 48);
      }
      for (const element of ALL_ELEMENTS) {
        drawElementEmblem(drawCtx, element, 32, 32, 40);
      }

      const emblemCanvasesWave1 = activeEnv.createdOffscreenCanvases.slice(startOffscreenIdx);
      expect(emblemCanvasesWave1.length).toBe(ALL_CLANS.length + ALL_ELEMENTS.length);
      for (const c of emblemCanvasesWave1) {
        expect(c.width).toBeGreaterThan(0);
        expect(c.height).toBeGreaterThan(0);
      }
      const beforeShutdown = getEmblemCacheStats();
      expect(beforeShutdown.size).toBeGreaterThanOrEqual(ALL_CLANS.length + ALL_ELEMENTS.length);
      expect(beforeShutdown.bytes).toBeGreaterThan(0);

      // 2. Emit Phaser SHUTDOWN -> teardownResources(false) (main branch)
      internals.events.emit('shutdown');

      expect(internals.audioDisposed).toBe(false);
      expect(getEmblemCacheStats()).toEqual({
        size: 0,
        maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
        bytes: 0,
        maxBytes: MAX_EMBLEM_CACHE_BYTES,
        hits: 0,
        misses: 0,
      });
      for (const c of emblemCanvasesWave1) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }

      // 3. Re-populate emblem cache while cleanedUp === true, then emit Phaser DESTROY
      //    -> teardownResources(true) hits the `if (this.cleanedUp) { if (disposeAudio) { ... } }` branch!
      const wave2StartIdx = activeEnv.createdOffscreenCanvases.length;
      drawClanEmblem(drawCtx, 'echo', 32, 32, 24);
      drawElementEmblem(drawCtx, 'fire', 32, 32, 20);

      const emblemCanvasesWave2 = activeEnv.createdOffscreenCanvases.slice(wave2StartIdx);
      expect(emblemCanvasesWave2.length).toBe(2);
      expect(getEmblemCacheStats().size).toBe(2);
      expect(getEmblemCacheStats().bytes).toBeGreaterThan(0);

      internals.events.emit('destroy');

      expect(internals.audioDisposed).toBe(true);
      expect(getEmblemCacheStats()).toEqual({
        size: 0,
        maxEntries: MAX_EMBLEM_CACHE_ENTRIES,
        bytes: 0,
        maxBytes: MAX_EMBLEM_CACHE_BYTES,
        hits: 0,
        misses: 0,
      });
      for (const c of emblemCanvasesWave2) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
    } finally {
      scene.dispose();
    }
  });

  it('clears emblem bitmap cache and zeroes OffscreenCanvas dimensions on direct scene.dispose()', () => {
    activeEnv = installTestEnv();
    disposeEmblemCaches();
    phaserMockState.nextStageCtx = createMockCanvas2D();

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();

    const drawCtx = createMockCanvas2D();
    const startIdx = activeEnv.createdOffscreenCanvases.length;
    drawClanEmblem(drawCtx, 'corrode', 24, 24, 48);
    drawElementEmblem(drawCtx, 'water', 24, 24, 40);

    const emblemCanvases = activeEnv.createdOffscreenCanvases.slice(startIdx);
    expect(emblemCanvases.length).toBe(2);
    expect(getEmblemCacheStats().size).toBeGreaterThanOrEqual(2);

    scene.dispose();

    expect(getEmblemCacheStats().size).toBe(0);
    expect(getEmblemCacheStats().bytes).toBe(0);
    for (const c of emblemCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });
});

// =============================================================================
// [R84-2b][P1]: ExploreScene.ensureBattleSpotlightCanvas() null/throwing getContext cleanup
// =============================================================================

describe('R85 [R84-2b][P1]: ExploreScene.ensureBattleSpotlightCanvas zeroes unattached canvas on null/throwing getContext(2d)', () => {
  it('zeroes newly created 1280x720 spotlight canvas when getContext(2d) returns null without throwing', () => {
    activeEnv = installTestEnv();
    phaserMockState.nextStageCtx = createMockCanvas2D();

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as SceneInternals;

    try {
      internals.battleSpotlightCanvas = null;
      const createdWithNullCtx: FakeElement[] = [];
      const origCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
        if (tag.toLowerCase() === 'canvas') {
          const canvas = new FakeElement('canvas');
          canvas.contextBehavior = 'null';
          createdWithNullCtx.push(canvas);
          return canvas as unknown as HTMLElement;
        }
        return origCreateElement(tag);
      });

      const first = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      const second = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);

      expect(first).toBeNull();
      expect(second).toBeNull();
      expect(internals.battleSpotlightCanvas).toBeNull();
      expect(createdWithNullCtx.length).toBeGreaterThanOrEqual(1);
      for (const canvas of createdWithNullCtx) {
        expect(canvas.maxWidth).toBe(VIEWPORT.width);
        expect(canvas.maxHeight).toBe(VIEWPORT.height);
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
      }
    } finally {
      scene.dispose();
    }
  });

  it('handles undefined/throwing getContext(2d) and hostile width=0 setter without uncaught throws while zeroing remaining dimensions', () => {
    activeEnv = installTestEnv();
    phaserMockState.nextStageCtx = createMockCanvas2D();

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as SceneInternals;

    try {
      const origCreateElement = document.createElement.bind(document);

      // Case 1: getContext('2d') returns undefined
      internals.battleSpotlightCanvas = null;
      const undefCanvas = new FakeElement('canvas');
      undefCanvas.contextBehavior = 'undefined';
      const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas'
          ? (undefCanvas as unknown as HTMLElement)
          : origCreateElement(tag),
      );
      expect(() =>
        internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(internals.battleSpotlightCanvas).toBeNull();
      expect(undefCanvas.width).toBe(0);
      expect(undefCanvas.height).toBe(0);

      // Case 2: getContext('2d') throws
      const throwingCtxCanvas = new FakeElement('canvas');
      throwingCtxCanvas.contextBehavior = 'throw';
      createSpy.mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas'
          ? (throwingCtxCanvas as unknown as HTMLElement)
          : origCreateElement(tag),
      );
      expect(internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
      expect(internals.battleSpotlightCanvas).toBeNull();
      expect(throwingCtxCanvas.width).toBe(0);
      expect(throwingCtxCanvas.height).toBe(0);

      // Case 3: hostile stub throws on width = 0 -> height = 0 still runs cleanly without uncaught throw
      const hostileCanvas = new FakeElement('canvas');
      hostileCanvas.contextBehavior = 'null';
      hostileCanvas.throwOnZeroWidth = true;
      createSpy.mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas'
          ? (hostileCanvas as unknown as HTMLElement)
          : origCreateElement(tag),
      );
      expect(internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
      expect(internals.battleSpotlightCanvas).toBeNull();
      expect(hostileCanvas.height).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('zeroes & clears a reused battleSpotlightCanvas on resize when getContext(2d) returns null, and recovers cleanly afterward', () => {
    activeEnv = installTestEnv();
    phaserMockState.nextStageCtx = createMockCanvas2D();

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as SceneInternals;

    try {
      // Establish a live 1024x640 spotlight canvas first
      internals.battleSpotlightCanvas = null;
      const initial = internals.ensureBattleSpotlightCanvas(1024, 640);
      expect(initial).not.toBeNull();
      expect(initial!.width).toBe(1024);
      expect(initial!.height).toBe(640);
      expect(internals.battleSpotlightCanvas).toBe(initial);

      // Simulate context loss on the reused canvas during resize to 1280x720
      initial!.contextBehavior = 'null';
      const resized = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(resized).toBeNull();
      expect(internals.battleSpotlightCanvas).toBeNull();
      expect(initial!.width).toBe(0);
      expect(initial!.height).toBe(0);

      // Subsequent call when 2D contexts are available again recovers cleanly with a fresh 1280x720 canvas
      const recovered = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(recovered).not.toBeNull();
      expect(recovered).not.toBe(initial);
      expect(recovered!.width).toBe(VIEWPORT.width);
      expect(recovered!.height).toBe(VIEWPORT.height);
      expect(internals.battleSpotlightCanvas).toBe(recovered);
    } finally {
      scene.dispose();
    }
  });

  it('zeroes & clears spotlight canvas when canvas.height setter throws after canvas.width succeeds (fresh and reused cases)', () => {
    activeEnv = installTestEnv();
    phaserMockState.nextStageCtx = createMockCanvas2D();

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as SceneInternals;

    try {
      const origCreateElement = document.createElement.bind(document);

      // Case 1: Fresh canvas where width = 1280 succeeds and height = 720 throws
      internals.battleSpotlightCanvas = null;
      const freshHostile = new FakeElement('canvas');
      freshHostile.throwOnPositiveHeight = true;
      const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas'
          ? (freshHostile as unknown as HTMLElement)
          : origCreateElement(tag),
      );

      let freshResult: FakeElement | null = freshHostile;
      expect(() => {
        freshResult = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      }).not.toThrow();
      expect(freshResult).toBeNull();
      expect(freshHostile.maxWidth).toBe(VIEWPORT.width);
      expect(freshHostile.width).toBe(0);
      expect(freshHostile.height).toBe(0);
      expect(internals.battleSpotlightCanvas).toBeNull();

      // Case 2: Reused live 1024x640 spotlight canvas where resize width = 1280 succeeds and height = 720 throws
      createSpy.mockRestore();
      const reused = internals.ensureBattleSpotlightCanvas(1024, 640);
      expect(reused).not.toBeNull();
      expect(reused!.width).toBe(1024);
      expect(reused!.height).toBe(640);
      expect(internals.battleSpotlightCanvas).toBe(reused);

      reused!.throwOnPositiveHeight = true;
      let reusedResult: FakeElement | null = reused;
      expect(() => {
        reusedResult = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      }).not.toThrow();
      expect(reusedResult).toBeNull();
      expect(reused!.maxWidth).toBe(VIEWPORT.width);
      expect(reused!.width).toBe(0);
      expect(reused!.height).toBe(0);
      expect(internals.battleSpotlightCanvas).toBeNull();

      // Subsequent call recovers cleanly with a fresh healthy 1280x720 canvas
      const recovered = internals.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(recovered).not.toBeNull();
      expect(recovered).not.toBe(reused);
      expect(recovered!.width).toBe(VIEWPORT.width);
      expect(recovered!.height).toBe(VIEWPORT.height);
      expect(internals.battleSpotlightCanvas).toBe(recovered);
    } finally {
      scene.dispose();
    }
  });
});
