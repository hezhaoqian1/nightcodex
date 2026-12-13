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

import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeEmblemCaches } from '../src/render/emblems';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Recording Canvas2D & Headless DOM Harness
// =============================================================================

interface RecordedCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  readonly saveDepth: () => number;
  readonly drawImageCalls: () => number;
  readonly vectorDrawCalls: () => number;
  readonly resetCounts: () => void;
}

interface MockCanvas2DOptions {
  readonly omitKeys?: ReadonlyArray<string>;
  readonly throwOnKey?: string;
}

function createRecordedCanvas2D(options?: MockCanvas2DOptions): RecordedCanvas2D {
  let depth = 0;
  let drawImages = 0;
  let vectorDraws = 0;
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  const omitted = new Set(options?.omitKeys ?? []);
  const throwOnKey = options?.throwOnKey;

  const maybeThrow = (key: string): void => {
    if (throwOnKey === key) {
      throw new Error(`Synthetic mid-draw failure in ${key}`);
    }
  };

  const base: Record<string, unknown> = {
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
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      maybeThrow('save');
      depth += 1;
      fontStack.push(currentFont);
    },
    restore() {
      maybeThrow('restore');
      depth -= 1;
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
    },
    setTransform() {
      maybeThrow('setTransform');
    },
    resetTransform() {
      maybeThrow('resetTransform');
    },
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate() {
      maybeThrow('translate');
    },
    scale() {
      maybeThrow('scale');
    },
    rotate() {
      maybeThrow('rotate');
    },
    clearRect() {
      maybeThrow('clearRect');
    },
    fillRect() {
      maybeThrow('fillRect');
    },
    strokeRect() {
      maybeThrow('strokeRect');
    },
    beginPath() {
      maybeThrow('beginPath');
    },
    closePath() {
      maybeThrow('closePath');
    },
    moveTo() {
      maybeThrow('moveTo');
    },
    lineTo() {
      maybeThrow('lineTo');
    },
    quadraticCurveTo() {
      maybeThrow('quadraticCurveTo');
    },
    bezierCurveTo() {
      maybeThrow('bezierCurveTo');
    },
    arc() {
      maybeThrow('arc');
      vectorDraws += 1;
    },
    ellipse() {
      maybeThrow('ellipse');
      vectorDraws += 1;
    },
    rect() {
      maybeThrow('rect');
    },
    roundRect() {
      maybeThrow('roundRect');
    },
    fill() {
      maybeThrow('fill');
      vectorDraws += 1;
    },
    stroke() {
      maybeThrow('stroke');
      vectorDraws += 1;
    },
    clip() {
      maybeThrow('clip');
    },
    drawImage() {
      maybeThrow('drawImage');
      drawImages += 1;
    },
    setLineDash() {
      maybeThrow('setLineDash');
    },
    getLineDash: () => [],
    fillText() {
      maybeThrow('fillText');
    },
    strokeText() {
      maybeThrow('strokeText');
    },
    measureText: (text: string) => ({ width: String(text).length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };

  for (const key of omitted) {
    delete base[key];
  }

  return {
    ctx: base as unknown as CanvasRenderingContext2D,
    saveDepth: () => depth,
    drawImageCalls: () => drawImages,
    vectorDrawCalls: () => vectorDraws,
    resetCounts: () => {
      drawImages = 0;
      vectorDraws = 0;
    },
  };
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly childNodes: FakeNode[] = [];

  public get children(): FakeNode[] {
    return this.childNodes;
  }

  public get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  public get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  public appendChild<T extends FakeNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  public removeChild<T extends FakeNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: FakeNode[]): void {
    for (const c of [...this.childNodes]) c.parentNode = null;
    this.childNodes.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  public contains(other: FakeNode | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    for (const c of this.childNodes) {
      if (c.contains(other)) return true;
    }
    return false;
  }
}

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
  public scrollTop = 0;
  public throwOnZeroWidth = false;
  public throwOnZeroHeight = false;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private cachedCtx: CanvasRenderingContext2D | null = null;
  public customGetContext: ((kind: string) => unknown) | null = null;

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get width(): number {
    return this._width;
  }

  public set width(v: number) {
    if (v === 0 && this.throwOnZeroWidth) {
      throw new Error('read-only canvas width=0 setter');
    }
    this._width = v;
  }

  public get height(): number {
    return this._height;
  }

  public set height(v: number) {
    if (v === 0 && this.throwOnZeroHeight) {
      throw new Error('read-only canvas height=0 setter');
    }
    this._height = v;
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
  public getContext(kind: string): unknown {
    if (this.customGetContext !== null) {
      return this.customGetContext(kind);
    }
    if (kind !== '2d') return null;
    if (this.cachedCtx === null) {
      this.cachedCtx = createRecordedCanvas2D().ctx;
    }
    return this.cachedCtx;
  }
}

interface InstalledTestEnv {
  readonly host: FakeElement;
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

let activeEnv: InstalledTestEnv | null = null;

function installTestEnv(search = '?new=1&seed=92001'): InstalledTestEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const storage = new Map<string, string>();
  const localStorageStub = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);

  const docObj = {
    body,
    hidden: false,
    visibilityState: 'visible',
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const winObj = {
    location: { search },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: localStorageStub,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  const setGlobal = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('window', winObj);
  setGlobal('document', docObj);
  setGlobal('localStorage', localStorageStub);
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('requestAnimationFrame', winObj.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', winObj.cancelAnimationFrame);

  return {
    host,
    restore: () => {
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

interface RailSceneInternals {
  railSpriteCache: Map<string, HTMLCanvasElement>;
  prewarmedFloorTag: string;
  fontAtlasPrewarmed: boolean;
  prewarmFloorAssets(): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
}

function makeSampleBattle(): BattleView {
  const battle = createPreviewViewModelSource('battle').getSnapshot().battle;
  if (battle === null) {
    throw new Error('Expected preview battle snapshot');
  }
  return battle;
}

afterEach(() => {
  vi.restoreAllMocks();
  phaserMockState.nextStageCtx = null;
  disposeCreatureCaches();
  disposeEmblemCaches();
  disposeTileCaches();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. [R91-3b][P1] Canvas2D primitive guard for railSpriteCache baking
// =============================================================================

describe('R92 [R91-3b][P1]: railSpriteCache Canvas2D primitive guard', () => {
  it('drawFixedTurnOrderRail rejects incomplete/stub badgeCtx without caching blank 28x28 canvases, zeroes rejected canvases, falls back cleanly, and recovers on a healthy context', () => {
    activeEnv = installTestEnv('?new=1&seed=92011');
    phaserMockState.nextStageCtx = createRecordedCanvas2D().ctx;
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as RailSceneInternals;
    const battle = makeSampleBattle();
    const primaryFoe = battle.foes[0] ?? null;

    const origCreate = document.createElement.bind(document);
    const incompleteStubs: ReadonlyArray<{ readonly label: string; readonly makeCtx: () => unknown }> = [
      { label: 'empty stub {}', makeCtx: () => ({}) },
      { label: 'save/restore only', makeCtx: () => ({ save() {}, restore() {} }) },
      {
        label: 'rect-only context (fillRect/setTransform without vector paths)',
        makeCtx: () => ({ save() {}, restore() {}, fillRect() {}, setTransform() {} }),
      },
      {
        label: 'drawImage-only stub without vector primitives',
        makeCtx: () => ({ save() {}, restore() {}, drawImage() {} }),
      },
      {
        label: 'missing arc primitive',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['arc'] }).ctx,
      },
      {
        label: 'missing beginPath primitive',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['beginPath'] }).ctx,
      },
      {
        label: 'missing translate primitive',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['translate'] }).ctx,
      },
      {
        label: 'missing scale primitive',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['scale'] }).ctx,
      },
      {
        label: 'missing fill primitive',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['fill'] }).ctx,
      },
      {
        label: 'missing stroke primitive',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['stroke'] }).ctx,
      },
    ];

    try {
      for (const stubCase of incompleteStubs) {
        const allocated: FakeElement[] = [];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          const el = new FakeElement('canvas');
          el.customGetContext = (kind: string) => (kind === '2d' ? stubCase.makeCtx() : null);
          allocated.push(el);
          return el as unknown as HTMLElement;
        });

        try {
          internals.railSpriteCache.clear();
          const stageRec = createRecordedCanvas2D();
          expect(
            () => internals.drawFixedTurnOrderRail(stageRec.ctx, battle, primaryFoe, false),
            stubCase.label,
          ).not.toThrow();

          // Must NEVER permanently cache a blank 28x28 canvas
          expect(internals.railSpriteCache.size, stubCase.label).toBe(0);
          expect(allocated.length, stubCase.label).toBeGreaterThan(0);
          for (const badge of allocated) {
            expect(badge.width, `${stubCase.label}: badge.width zeroed`).toBe(0);
            expect(badge.height, `${stubCase.label}: badge.height zeroed`).toBe(0);
          }

          // Must fall back directly onto stage ctx without blitting any blank cached image
          expect(stageRec.drawImageCalls(), `${stubCase.label}: zero drawImage blits`).toBe(0);
          expect(stageRec.vectorDrawCalls(), `${stubCase.label}: direct vector fallback`).toBeGreaterThan(0);
          expect(stageRec.saveDepth(), `${stubCase.label}: balanced save/restore`).toBe(0);
        } finally {
          spy.mockRestore();
        }
      }

      // Recovery: healthy complete Canvas2D badgeCtx caches 28x28 badges and subsequent call blits them
      internals.railSpriteCache.clear();
      const firstStageRec = createRecordedCanvas2D();
      expect(() =>
        internals.drawFixedTurnOrderRail(firstStageRec.ctx, battle, primaryFoe, false),
      ).not.toThrow();
      expect(internals.railSpriteCache.size).toBeGreaterThan(0);
      expect(firstStageRec.drawImageCalls()).toBeGreaterThan(0);
      expect(firstStageRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('prewarmFloorAssets rejects incomplete/stub badgeCtx without poisoning railSpriteCache and zeroes rejected badge canvases', () => {
    activeEnv = installTestEnv('?new=1&seed=92012');
    phaserMockState.nextStageCtx = createRecordedCanvas2D().ctx;
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as RailSceneInternals;
    const origCreate = document.createElement.bind(document);

    const stubFactories: ReadonlyArray<{ readonly label: string; readonly makeCtx: () => unknown }> = [
      { label: 'empty {}', makeCtx: () => ({}) },
      { label: 'save/restore/fillRect only', makeCtx: () => ({ save() {}, restore() {}, fillRect() {} }) },
      {
        label: 'missing arc',
        makeCtx: () => createRecordedCanvas2D({ omitKeys: ['arc'] }).ctx,
      },
    ];

    try {
      for (const cfg of stubFactories) {
        const allocatedBadges: FakeElement[] = [];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          const el = new FakeElement('canvas');
          el.customGetContext = (kind: string) => (kind === '2d' ? cfg.makeCtx() : null);
          allocatedBadges.push(el);
          return el as unknown as HTMLElement;
        });

        try {
          internals.railSpriteCache.clear();
          internals.prewarmedFloorTag = '';
          internals.fontAtlasPrewarmed = true;
          expect(() => internals.prewarmFloorAssets(), cfg.label).not.toThrow();
          expect(internals.railSpriteCache.size, cfg.label).toBe(0);
          expect(allocatedBadges.length, cfg.label).toBeGreaterThan(0);
          for (const canvas of allocatedBadges) {
            expect(canvas.width, `${cfg.label}: width zeroed`).toBe(0);
            expect(canvas.height, `${cfg.label}: height zeroed`).toBe(0);
          }
        } finally {
          spy.mockRestore();
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [FX-R26-6][P2] Guaranteed finally zeroing + read-only tolerance & 32-entry eviction
// =============================================================================

describe('R92 [FX-R26-6][P2]: badgeCanvas finally zeroing and resilient 32-entry railSpriteCache eviction', () => {
  it('zeroes badgeCanvas width & height in finally on null getContext(2d), mid-draw throw, and read-only width=0 stubs across drawFixedTurnOrderRail and prewarmFloorAssets', () => {
    activeEnv = installTestEnv('?new=1&seed=92021');
    phaserMockState.nextStageCtx = createRecordedCanvas2D().ctx;
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as RailSceneInternals;
    const battle = makeSampleBattle();
    const primaryFoe = battle.foes[0] ?? null;
    const origCreate = document.createElement.bind(document);

    const failureModes: ReadonlyArray<{
      readonly label: string;
      readonly getCtx: () => unknown;
      readonly throwOnZeroWidth: boolean;
    }> = [
      { label: 'null getContext(2d)', getCtx: () => null, throwOnZeroWidth: false },
      {
        label: 'mid-draw throw inside translate()',
        getCtx: () => createRecordedCanvas2D({ throwOnKey: 'translate' }).ctx,
        throwOnZeroWidth: false,
      },
      {
        label: 'mid-draw throw inside fill() + read-only width=0 setter',
        getCtx: () => createRecordedCanvas2D({ throwOnKey: 'fill' }).ctx,
        throwOnZeroWidth: true,
      },
      {
        label: 'incomplete stub {} + read-only width=0 setter',
        getCtx: () => ({}),
        throwOnZeroWidth: true,
      },
    ];

    try {
      // (a) drawFixedTurnOrderRail
      for (const mode of failureModes) {
        const madeBadges: FakeElement[] = [];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          const el = new FakeElement('canvas');
          el.throwOnZeroWidth = mode.throwOnZeroWidth;
          el.customGetContext = (kind: string) => (kind === '2d' ? mode.getCtx() : null);
          madeBadges.push(el);
          return el as unknown as HTMLElement;
        });

        try {
          internals.railSpriteCache.clear();
          const stageRec = createRecordedCanvas2D();
          expect(
            () => internals.drawFixedTurnOrderRail(stageRec.ctx, battle, primaryFoe, false),
            `rail: ${mode.label}`,
          ).not.toThrow();
          expect(internals.railSpriteCache.size, `rail: ${mode.label}`).toBe(0);
          expect(madeBadges.length, `rail: ${mode.label}`).toBeGreaterThan(0);
          for (const badge of madeBadges) {
            if (!mode.throwOnZeroWidth) {
              expect(badge.width, `rail: ${mode.label} width`).toBe(0);
            }
            expect(badge.height, `rail: ${mode.label} height`).toBe(0);
          }
          expect(stageRec.saveDepth(), `rail: ${mode.label} saveDepth`).toBe(0);
        } finally {
          spy.mockRestore();
        }
      }

      // (b) prewarmFloorAssets
      for (const mode of failureModes) {
        const madeBadges: FakeElement[] = [];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          const el = new FakeElement('canvas');
          el.throwOnZeroWidth = mode.throwOnZeroWidth;
          el.customGetContext = (kind: string) => (kind === '2d' ? mode.getCtx() : null);
          madeBadges.push(el);
          return el as unknown as HTMLElement;
        });

        try {
          internals.railSpriteCache.clear();
          internals.prewarmedFloorTag = '';
          internals.fontAtlasPrewarmed = true;
          expect(() => internals.prewarmFloorAssets(), `prewarm: ${mode.label}`).not.toThrow();
          expect(internals.railSpriteCache.size, `prewarm: ${mode.label}`).toBe(0);
          expect(madeBadges.length, `prewarm: ${mode.label}`).toBeGreaterThan(0);
          for (const badge of madeBadges) {
            if (!mode.throwOnZeroWidth) {
              expect(badge.width, `prewarm: ${mode.label} width`).toBe(0);
            }
            expect(badge.height, `prewarm: ${mode.label} height`).toBe(0);
          }
        } finally {
          spy.mockRestore();
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('32-entry railSpriteCache eviction loop with frozen/read-only/throwing/null stub canvases and hostile iterator still clears railSpriteCache and zeroes all remaining writable canvases', () => {
    activeEnv = installTestEnv('?new=1&seed=92022');
    phaserMockState.nextStageCtx = createRecordedCanvas2D().ctx;
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    });
    scene.create();
    const internals = scene as unknown as RailSceneInternals;
    const battle = makeSampleBattle();
    const primaryFoe = battle.foes[0] ?? null;

    const createThrowingCanvas = (throwBoth: boolean): {
      readonly canvas: HTMLCanvasElement;
      readonly getHeight: () => number;
    } => {
      let h = 28;
      const obj: Record<string, unknown> = {};
      Object.defineProperty(obj, 'width', {
        configurable: true,
        get: () => 28,
        set: () => {
          throw new Error('Read-only width setter during eviction');
        },
      });
      Object.defineProperty(obj, 'height', {
        configurable: true,
        get: () => h,
        set: (v: number) => {
          if (throwBoth) {
            throw new Error('Read-only height setter during eviction');
          }
          h = v;
        },
      });
      return {
        canvas: obj as unknown as HTMLCanvasElement,
        getHeight: () => h,
      };
    };

    try {
      // Subcase A: 32 entries with frozen stub, throwing-both stub, throwing-width-only stub, null entry, and writable canvases before & after
      internals.railSpriteCache.clear();
      const writableCanvases: FakeElement[] = [];
      const frozenCanvas = Object.freeze({ width: 28, height: 28 }) as unknown as HTMLCanvasElement;
      const throwingBoth = createThrowingCanvas(true);
      const throwingWidthOnly = createThrowingCanvas(false);

      for (let i = 0; i < 32; i += 1) {
        const key = `evict_${i}|seal|earth|left`;
        if (i === 2) {
          internals.railSpriteCache.set(key, frozenCanvas);
        } else if (i === 5) {
          internals.railSpriteCache.set(key, throwingBoth.canvas);
        } else if (i === 8) {
          internals.railSpriteCache.set(key, throwingWidthOnly.canvas);
        } else if (i === 12) {
          internals.railSpriteCache.set(key, null as unknown as HTMLCanvasElement);
        } else {
          const el = new FakeElement('canvas');
          el.width = 28;
          el.height = 28;
          writableCanvases.push(el);
          internals.railSpriteCache.set(key, el as unknown as HTMLCanvasElement);
        }
      }
      expect(internals.railSpriteCache.size).toBe(32);

      const stageRec = createRecordedCanvas2D();
      expect(() =>
        internals.drawFixedTurnOrderRail(stageRec.ctx, battle, primaryFoe, false),
      ).not.toThrow();

      // Every old key must have been cleared, every writable canvas zeroed, and throwing-width-only still zeroed height
      for (let i = 0; i < 32; i += 1) {
        expect(internals.railSpriteCache.has(`evict_${i}|seal|earth|left`)).toBe(false);
      }
      for (const el of writableCanvases) {
        expect(el.width).toBe(0);
        expect(el.height).toBe(0);
      }
      expect(throwingWidthOnly.getHeight()).toBe(0);
      expect(internals.railSpriteCache.size).toBeGreaterThan(0);
      expect(internals.railSpriteCache.size).toBeLessThan(32);
      expect(stageRec.saveDepth()).toBe(0);

      // Subcase B: Hostile railSpriteCache.values() throwing mid-iteration MUST still clear railSpriteCache in finally without throwing
      internals.railSpriteCache.clear();
      const firstWritable = new FakeElement('canvas');
      firstWritable.width = 28;
      firstWritable.height = 28;
      internals.railSpriteCache.set('hostile_iter_0|echo|metal|right', firstWritable as unknown as HTMLCanvasElement);
      for (let i = 1; i < 32; i += 1) {
        const el = new FakeElement('canvas');
        el.width = 28;
        el.height = 28;
        internals.railSpriteCache.set(`hostile_iter_${i}|echo|metal|right`, el as unknown as HTMLCanvasElement);
      }
      const valuesSpy = vi.spyOn(internals.railSpriteCache, 'values').mockImplementation(function* () {
        yield firstWritable as unknown as HTMLCanvasElement;
        throw new Error('Hostile Map.values() iterator throw');
      });
      try {
        const recB = createRecordedCanvas2D();
        expect(() =>
          internals.drawFixedTurnOrderRail(recB.ctx, battle, primaryFoe, false),
        ).not.toThrow();
        expect(firstWritable.width).toBe(0);
        expect(firstWritable.height).toBe(0);
        expect(internals.railSpriteCache.has('hostile_iter_0|echo|metal|right')).toBe(false);
        expect(internals.railSpriteCache.has('hostile_iter_31|echo|metal|right')).toBe(false);
        expect(recB.saveDepth()).toBe(0);
      } finally {
        valuesSpy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Object.create(ExploreScene.prototype) minimal stub safety
// =============================================================================

describe('R92: Object.create(ExploreScene.prototype) minimal stub safety', () => {
  it('drawFixedTurnOrderRail and prewarmFloorAssets do not throw on bare or partial Object.create(ExploreScene.prototype) stubs', () => {
    activeEnv = installTestEnv('?new=1&seed=92031');
    const battle = makeSampleBattle();
    const primaryFoe = battle.foes[0] ?? null;

    // (a) Completely bare prototype stub: railSpriteCache, railSpriteBreaker, stageTextWidthCache, runState, currentVm, vfx are all undefined
    const bareStub = Object.create(ExploreScene.prototype) as unknown as RailSceneInternals;
    expect(bareStub.railSpriteCache).toBeUndefined();

    const bareRec = createRecordedCanvas2D();
    expect(() =>
      bareStub.drawFixedTurnOrderRail(bareRec.ctx, battle, primaryFoe, false),
    ).not.toThrow();
    expect(bareRec.vectorDrawCalls()).toBeGreaterThan(0);
    expect(bareRec.saveDepth()).toBe(0);

    expect(() => bareStub.prewarmFloorAssets()).not.toThrow();

    // (b) Partial prototype stub with railSpriteCache = new Map() but undefined railSpriteBreaker & stageTextWidthCache
    const partialStub = Object.create(ExploreScene.prototype) as unknown as RailSceneInternals;
    partialStub.railSpriteCache = new Map<string, HTMLCanvasElement>();

    // First verify incomplete badgeCtx stub is rejected cleanly even without railSpriteBreaker
    const origCreate = document.createElement.bind(document);
    const rejectedBadges: FakeElement[] = [];
    const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
      const el = new FakeElement('canvas');
      el.customGetContext = () => ({});
      rejectedBadges.push(el);
      return el as unknown as HTMLElement;
    });
    try {
      const partialStubRec = createRecordedCanvas2D();
      expect(() =>
        partialStub.drawFixedTurnOrderRail(partialStubRec.ctx, battle, primaryFoe, false),
      ).not.toThrow();
      expect(partialStub.railSpriteCache.size).toBe(0);
      expect(rejectedBadges.length).toBeGreaterThan(0);
      for (const b of rejectedBadges) {
        expect(b.width).toBe(0);
        expect(b.height).toBe(0);
      }
      expect(partialStubRec.saveDepth()).toBe(0);
    } finally {
      spy.mockRestore();
    }

    // Then verify healthy badgeCtx populates partialStub.railSpriteCache without railSpriteBreaker throwing
    const healthyRec = createRecordedCanvas2D();
    expect(() =>
      partialStub.drawFixedTurnOrderRail(healthyRec.ctx, battle, primaryFoe, false),
    ).not.toThrow();
    expect(partialStub.railSpriteCache.size).toBeGreaterThan(0);
    expect(healthyRec.saveDepth()).toBe(0);
  });
});
