import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser Mock so ExploreScene can boot cleanly under headless Node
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

import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Recording Canvas2D Harness
// =============================================================================

interface MockCanvas2DRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawImageCalls: unknown[];
  readonly fillRectCount: () => number;
  readonly saveDepth: () => number;
}

function createRecordedCanvas2D(opts?: {
  throwOnDrawImage?: boolean | ((source: unknown) => boolean);
}): MockCanvas2DRecorder {
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];
  let depth = 0;
  let fills = 0;
  const drawImageCalls: unknown[] = [];
  const noop = (): void => {};

  const ctx = {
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
      depth += 1;
      fontStack.push(currentFont);
    },
    restore() {
      depth = Math.max(0, depth - 1);
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
    },
    setTransform: noop,
    resetTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: () => {
      fills += 1;
    },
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
    drawImage: (source: unknown) => {
      drawImageCalls.push(source);
      const shouldThrow =
        typeof opts?.throwOnDrawImage === 'function'
          ? opts.throwOnDrawImage(source)
          : opts?.throwOnDrawImage === true;
      if (shouldThrow) {
        throw new Error('simulated drawImage failure');
      }
    },
    setLineDash: noop,
    getLineDash: () => [],
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 7.5 }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    drawImageCalls,
    fillRectCount: () => fills,
    saveDepth: () => depth,
  };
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
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public clientWidth = 0;
  public scrollWidth = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  private _className = '';
  private _textContent = '';

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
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
  public select(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }

  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 0, 0);
  }

  public querySelector(selector: string): FakeElement | null {
    const classMatch = selector.startsWith('.') ? selector.slice(1) : null;
    for (const c of this.children) {
      if (classMatch !== null && c.classList.contains(classMatch)) {
        return c;
      }
      const nested = c.querySelector(selector);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const classMatch = selector.startsWith('.') ? selector.slice(1) : null;
    const walk = (node: FakeElement): void => {
      for (const c of node.children) {
        if (classMatch !== null && c.classList.contains(classMatch)) {
          out.push(c);
        }
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && type === '2d') {
      return createRecordedCanvas2D().ctx;
    }
    return null;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly docObj: { createElement: (tag: string) => unknown };
  restore: () => void;
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: InstalledEnv | null = null;

function installEnv(search = '?new=1&seed=94001'): InstalledEnv {
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(g, key));
  }

  const host = new FakeElement('div');
  const body = new FakeElement('body');
  const head = new FakeElement('head');
  body.appendChild(host);

  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
    get length() {
      return storageMap.size;
    },
    key: (i: number) => [...storageMap.keys()][i] ?? null,
  };

  const docObj = {
    body,
    head,
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    createElement: (tag: string): unknown => new FakeElement(tag),
    getElementById: () => null,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  let nextRafId = 1;
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const rafImpl = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    pendingRafs.delete(id);
  };

  const winObj = {
    location: { search, href: `http://localhost/${search}` },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: rafImpl,
    cancelAnimationFrame: cafImpl,
  };

  const setGlobal = (key: string, value: unknown): void => {
    if (value === undefined) {
      delete g[key];
      return;
    }
    Object.defineProperty(g, key, {
      configurable: true,
      writable: true,
      value,
    });
  };

  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', docObj);
  setGlobal('window', winObj);
  setGlobal('localStorage', storage);
  setGlobal('requestAnimationFrame', rafImpl);
  setGlobal('cancelAnimationFrame', cafImpl);

  const env: InstalledEnv = {
    host,
    docObj,
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          delete g[key];
        } else {
          Object.defineProperty(g, key, desc);
        }
      }
      phaserMockState.nextStageCtx = null;
      phaserMockState.refreshCount = 0;
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

interface OffscreenBreakerState {
  factory: unknown;
  failures: number;
}

interface ExploreSceneBackdropAccess {
  currentVm: UiViewModel;
  stageDungeonView: unknown;
  vfx: unknown;
  boundOutroUnitIds: Set<string>;
  battleSpotlightCanvas: FakeElement | null | undefined;
  battleBackdropCanvas: FakeElement | null | undefined;
  battleBackdropKey: string | undefined;
  battleBackdropDungeonRef: UiViewModel['dungeon'] | null | undefined;
  battleBackdropSeed: number | string | undefined;
  battleBackdropWidth: number | undefined;
  battleBackdropHeight: number | undefined;
  battleBackdropSecretRoomsRef: readonly unknown[] | undefined;
  battleBackdropSecretBits: number | undefined;
  battleBackdropBreaker: OffscreenBreakerState;
  clearBattleBackdropCache(): void;
  bakeBattleBackdropCanvas(width: number, height: number): boolean;
  drawCachedBattleBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): boolean;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: null,
    isWarmup?: boolean,
  ): void;
}

function bootLiveScene(search = '?new=1&seed=94001'): {
  scene: ExploreScene;
  access: ExploreSceneBackdropAccess;
  env: InstalledEnv;
} {
  const env = installEnv(search);
  phaserMockState.nextStageCtx = createRecordedCanvas2D().ctx;
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();
  return {
    scene,
    access: scene as unknown as ExploreSceneBackdropAccess,
    env,
  };
}

function makeEmptyBattleView(): BattleView {
  const base = createPreviewViewModelSource('battle').getSnapshot().battle!;
  return {
    ...base,
    allies: [],
    foes: [],
    turnOrder: [],
    bossStage: undefined,
  };
}

// =============================================================================
// [R94-3][P1] 1. Prototype-stub `undefined` crash guards
// =============================================================================

describe('[R94-3][P1] ExploreScene backdrop & warmup prototype-stub undefined guards', () => {
  it('bakeBattleBackdropCanvas does not throw TypeError on Object.create(ExploreScene.prototype) when battleBackdropCanvas is undefined', () => {
    const boot = bootLiveScene('?new=1&seed=94011');
    const validVm = boot.access.currentVm;
    const validDungeonView = boot.access.stageDungeonView;
    boot.scene.dispose();

    const bakeStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneBackdropAccess;
    bakeStub.currentVm = validVm;
    bakeStub.stageDungeonView = validDungeonView;
    expect(bakeStub.battleBackdropCanvas).toBeUndefined();
    expect(bakeStub.battleSpotlightCanvas).toBeUndefined();

    let baked = false;
    expect(() => {
      baked = bakeStub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
    }).not.toThrow();
    expect(baked).toBe(true);
    expect(bakeStub.battleBackdropCanvas).not.toBeNull();
    expect(bakeStub.battleBackdropCanvas?.width).toBe(VIEWPORT.width);
    expect(bakeStub.battleBackdropCanvas?.height).toBe(VIEWPORT.height);
    // Second call hits fast-path cache cleanly without throwing
    expect(bakeStub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
  });

  it('drawCachedBattleBackdrop does not throw TypeError on Object.create(ExploreScene.prototype) when battleBackdropCanvas is undefined', () => {
    const boot = bootLiveScene('?new=1&seed=94014');
    const validVm = boot.access.currentVm;
    const validDungeonView = boot.access.stageDungeonView;
    boot.scene.dispose();

    // (a) Full path starting with battleBackdropCanvas === undefined
    const drawStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneBackdropAccess;
    drawStub.currentVm = validVm;
    drawStub.stageDungeonView = validDungeonView;
    expect(drawStub.battleBackdropCanvas).toBeUndefined();

    const healthyRec = createRecordedCanvas2D();
    let blitted = false;
    expect(() => {
      blitted = drawStub.drawCachedBattleBackdrop(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height);
    }).not.toThrow();
    expect(blitted).toBe(true);
    expect(healthyRec.drawImageCalls.length).toBe(1);
    expect(healthyRec.saveDepth()).toBe(0);

    // (b) Direct guard inside drawCachedBattleBackdrop when bakeBattleBackdropCanvas returns true
    //     while battleBackdropCanvas remains undefined
    const undefinedCacheStub = Object.create(
      ExploreScene.prototype,
    ) as unknown as ExploreSceneBackdropAccess;
    undefinedCacheStub.stageDungeonView = validDungeonView;
    vi.spyOn(undefinedCacheStub, 'bakeBattleBackdropCanvas').mockReturnValue(true);
    const fallbackRec = createRecordedCanvas2D();
    let fallbackResult = true;
    expect(() => {
      fallbackResult = undefinedCacheStub.drawCachedBattleBackdrop(
        fallbackRec.ctx,
        VIEWPORT.width,
        VIEWPORT.height,
      );
    }).not.toThrow();
    expect(fallbackResult).toBe(false);
    expect(fallbackRec.drawImageCalls).not.toContain(undefined);
    expect(fallbackRec.fillRectCount()).toBeGreaterThan(0);
    expect(fallbackRec.saveDepth()).toBe(0);
  });

  it('renderBattleStage(..., true) warmup path does not throw TypeError on Object.create(ExploreScene.prototype) when battleSpotlightCanvas is undefined', () => {
    const boot = bootLiveScene('?new=1&seed=94015');
    const validVm = boot.access.currentVm;
    const validDungeonView = boot.access.stageDungeonView;
    const validVfx = boot.access.vfx;
    const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
    boot.scene.dispose();

    const warmupStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneBackdropAccess & {
      stageTextWidthCache: Map<string, number>;
      foeTrailHpByUid: Map<string, number>;
      foeTrailToneByUid: Map<string, string>;
    };
    warmupStub.currentVm = validVm;
    warmupStub.stageDungeonView = validDungeonView;
    warmupStub.vfx = validVfx;
    warmupStub.boundOutroUnitIds = new Set();
    warmupStub.stageTextWidthCache = new Map();
    warmupStub.foeTrailHpByUid = new Map();
    warmupStub.foeTrailToneByUid = new Map();
    expect(warmupStub.battleSpotlightCanvas).toBeUndefined();

    const warmupRec = createRecordedCanvas2D();
    expect(() => {
      warmupStub.renderBattleStage(
        warmupRec.ctx,
        previewBattle,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        null,
        true,
      );
    }).not.toThrow();
    expect(warmupRec.fillRectCount()).toBeGreaterThan(0);
    expect(warmupRec.saveDepth()).toBe(0);
  });

  it('completely bare Object.create(ExploreScene.prototype) (all fields undefined) does not throw in bakeBattleBackdropCanvas, drawCachedBattleBackdrop, or warmup renderBattleStage', () => {
    installEnv('?new=1&seed=94012');
    const bareStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneBackdropAccess;
    const emptyBattle = makeEmptyBattleView();

    expect(bareStub.battleBackdropCanvas).toBeUndefined();
    expect(bareStub.battleSpotlightCanvas).toBeUndefined();

    let bakeOk = true;
    expect(() => {
      bakeOk = bareStub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
    }).not.toThrow();
    expect(bakeOk).toBe(false);
    expect(bareStub.battleBackdropCanvas).toBeNull();

    const drawStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneBackdropAccess;
    const drawRec = createRecordedCanvas2D();
    let drawOk = true;
    expect(() => {
      drawOk = drawStub.drawCachedBattleBackdrop(drawRec.ctx, VIEWPORT.width, VIEWPORT.height);
    }).not.toThrow();
    expect(drawOk).toBe(false);
    expect(drawRec.fillRectCount()).toBeGreaterThan(0);
    expect(drawRec.saveDepth()).toBe(0);

    const warmupStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneBackdropAccess;
    const warmupRec = createRecordedCanvas2D();
    expect(() => {
      warmupStub.renderBattleStage(
        warmupRec.ctx,
        emptyBattle,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        null,
        true,
      );
    }).not.toThrow();
    expect(warmupRec.fillRectCount()).toBeGreaterThan(0);
    expect(warmupRec.saveDepth()).toBe(0);
  });

  it('rejects non-object primitive canvas returns in bakeBattleBackdropCanvas cleanly without throwing', () => {
    const { scene, access, env } = bootLiveScene('?new=1&seed=94013');
    try {
      access.clearBattleBackdropCache();
      const origCreate = env.docObj.createElement;
      const primitiveFactory = (tag: string): unknown =>
        tag.toLowerCase() === 'canvas' ? 42 : origCreate(tag);
      env.docObj.createElement = primitiveFactory;

      let result = true;
      expect(() => {
        result = access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      }).not.toThrow();
      expect(result).toBe(false);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropBreaker.failures).toBe(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R94-3][P1] 2. Throwing ctx.drawImage leak release & circuit-breaker trip
// =============================================================================

describe('[R94-3][P1] drawCachedBattleBackdrop releases dead canvas & trips breaker on throwing ctx.drawImage', () => {
  it('zeroes and detaches battleBackdropCanvas via clearBattleBackdropCache(), returns false, and trips battleBackdropBreaker after 5 failures so subsequent bakes allocate 0 canvases', () => {
    const { scene, access, env } = bootLiveScene('?new=1&seed=94021');
    try {
      // Warm tile & spotlight caches once with our tracking factory so subsequent allocations isolate battleBackdropCanvas
      const allocatedBackdropCanvases: FakeElement[] = [];
      let tracking = false;
      const origCreate = env.docObj.createElement;
      const trackedCreate = (tag: string): unknown => {
        const el = origCreate(tag);
        if (tracking && tag.toLowerCase() === 'canvas' && el instanceof FakeElement) {
          allocatedBackdropCanvases.push(el);
        }
        return el;
      };
      env.docObj.createElement = trackedCreate;
      const warmupRec = createRecordedCanvas2D();
      access.drawCachedBattleBackdrop(warmupRec.ctx, VIEWPORT.width, VIEWPORT.height);
      access.clearBattleBackdropCache();
      tracking = true;

      const clearSpy = vi.spyOn(access, 'clearBattleBackdropCache');
      let backdropDrawImageAttempts = 0;
      const throwingRec = createRecordedCanvas2D({
        throwOnDrawImage: (src) => {
          if (src === access.battleBackdropCanvas) {
            backdropDrawImageAttempts += 1;
            return true;
          }
          return false;
        },
      });

      // 5 consecutive throwing drawImage frames must each:
      // - clearBattleBackdropCache() -> zero (0x0) & detach dead canvas + clear all 8 fields
      // - return false (falling back to direct viewport + veil render)
      // - increment battleBackdropBreaker.failures from 1 -> 5
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const allocsBefore = allocatedBackdropCanvases.length;
        const clearsBefore = clearSpy.mock.calls.length;
        const fillsBefore = throwingRec.fillRectCount();

        const blitted = access.drawCachedBattleBackdrop(
          throwingRec.ctx,
          VIEWPORT.width,
          VIEWPORT.height,
        );

        expect(
          allocatedBackdropCanvases.length,
          `attempt ${attempt} allocates 1 backdrop canvas before tripping`,
        ).toBe(allocsBefore + 1);
        const deadCanvas = allocatedBackdropCanvases[allocatedBackdropCanvases.length - 1]!;
        expect(deadCanvas.width, `attempt ${attempt} dead canvas width zeroed`).toBe(0);
        expect(deadCanvas.height, `attempt ${attempt} dead canvas height zeroed`).toBe(0);
        expect(access.battleBackdropCanvas, `attempt ${attempt} detached`).toBeNull();
        expect(
          clearSpy.mock.calls.length,
          `attempt ${attempt} must invoke clearBattleBackdropCache()`,
        ).toBeGreaterThan(clearsBefore);
        expect(
          access.battleBackdropBreaker.failures,
          `attempt ${attempt} increments breaker failures`,
        ).toBe(attempt);
        expect(blitted, `attempt ${attempt} must return false on throwing drawImage`).toBe(false);

        expect(access.battleBackdropKey, `attempt ${attempt} key cleared`).toBe('');
        expect(access.battleBackdropDungeonRef, `attempt ${attempt} dungeonRef cleared`).toBeNull();
        expect(access.battleBackdropSeed, `attempt ${attempt} seed cleared`).toBe('');
        expect(access.battleBackdropWidth, `attempt ${attempt} width cleared`).toBe(0);
        expect(access.battleBackdropHeight, `attempt ${attempt} height cleared`).toBe(0);
        expect(
          access.battleBackdropSecretRoomsRef,
          `attempt ${attempt} secretRoomsRef cleared`,
        ).toBeUndefined();
        expect(access.battleBackdropSecretBits, `attempt ${attempt} secretBits cleared`).toBe(0);

        expect(
          throwingRec.fillRectCount(),
          `attempt ${attempt} draws direct fallback veil`,
        ).toBeGreaterThan(fillsBefore);
        expect(throwingRec.saveDepth()).toBe(0);
      }

      // Breaker is now TRIPPED (failures === 5): subsequent drawCachedBattleBackdrop &
      // bakeBattleBackdropCanvas calls MUST allocate 0 canvases and invoke 0 backdrop drawImage calls!
      const allocsAfterTrip = allocatedBackdropCanvases.length;
      expect(allocsAfterTrip).toBe(5);
      expect(backdropDrawImageAttempts).toBe(5);

      for (let frame = 0; frame < 6; frame += 1) {
        const blitted = access.drawCachedBattleBackdrop(
          throwingRec.ctx,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(blitted).toBe(false);
      }
      expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);

      expect(
        allocatedBackdropCanvases.length,
        'tripped breaker stops allocating dead canvases',
      ).toBe(allocsAfterTrip);
      expect(
        backdropDrawImageAttempts,
        'tripped breaker stops calling throwing ctx.drawImage on backdrop',
      ).toBe(5);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropBreaker.failures).toBe(5);
    } finally {
      scene.dispose();
    }
  });

  it('recovers cleanly and resets battleBackdropBreaker.failures to 0 when ctx.drawImage succeeds after 4 transient failures', () => {
    const { scene, access, env } = bootLiveScene('?new=1&seed=94022');
    try {
      const allocatedCanvases: FakeElement[] = [];
      let tracking = false;
      const origCreate = env.docObj.createElement;
      env.docObj.createElement = (tag: string): unknown => {
        const el = origCreate(tag);
        if (tracking && tag.toLowerCase() === 'canvas' && el instanceof FakeElement) {
          allocatedCanvases.push(el);
        }
        return el;
      };
      const warmupRec = createRecordedCanvas2D();
      access.drawCachedBattleBackdrop(warmupRec.ctx, VIEWPORT.width, VIEWPORT.height);
      access.clearBattleBackdropCache();
      tracking = true;

      const throwingRec = createRecordedCanvas2D({
        throwOnDrawImage: (src) => src === access.battleBackdropCanvas,
      });
      for (let i = 1; i <= 4; i += 1) {
        const blitted = access.drawCachedBattleBackdrop(
          throwingRec.ctx,
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(access.battleBackdropBreaker.failures).toBe(i);
        expect(access.battleBackdropCanvas).toBeNull();
        expect(blitted).toBe(false);
      }
      expect(allocatedCanvases.length).toBe(4);
      for (const dead of allocatedCanvases) {
        expect(dead.width).toBe(0);
        expect(dead.height).toBe(0);
      }

      // Attempt 5 with healthy ctx recovers, resets breaker failures to 0, and keeps cache live
      const healthyRec = createRecordedCanvas2D();
      expect(
        access.drawCachedBattleBackdrop(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height),
      ).toBe(true);
      expect(access.battleBackdropBreaker.failures).toBe(0);
      expect(access.battleBackdropCanvas).not.toBeNull();
      expect(access.battleBackdropCanvas?.width).toBe(VIEWPORT.width);
      expect(access.battleBackdropCanvas?.height).toBe(VIEWPORT.height);
      expect(allocatedCanvases.length).toBe(5);

      // Attempt 6 hits cached backdrop with 0 additional allocations
      expect(
        access.drawCachedBattleBackdrop(healthyRec.ctx, VIEWPORT.width, VIEWPORT.height),
      ).toBe(true);
      expect(allocatedCanvases.length).toBe(5);
      expect(healthyRec.drawImageCalls.length).toBe(2);
    } finally {
      scene.dispose();
    }
  });
});
