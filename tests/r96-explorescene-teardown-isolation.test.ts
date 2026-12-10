import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser + Cache Disposal Spies so ExploreScene runs headless & isolated
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const mockControl = vi.hoisted(() => ({
  nextStageCtx: null as CanvasRenderingContext2D | null,
  throwOnDisposeTileCaches: false,
  throwOnDisposeCreatureCaches: false,
  throwOnDisposeEmblemCaches: false,
  disposeTileCachesCalls: 0,
  disposeCreatureCachesCalls: 0,
  disposeEmblemCachesCalls: 0,
  reset() {
    this.nextStageCtx = null;
    this.throwOnDisposeTileCaches = false;
    this.throwOnDisposeCreatureCaches = false;
    this.throwOnDisposeEmblemCaches = false;
    this.disposeTileCachesCalls = 0;
    this.disposeCreatureCachesCalls = 0;
    this.disposeEmblemCachesCalls = 0;
  },
}));

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    disposeTileCaches: () => {
      mockControl.disposeTileCachesCalls += 1;
      if (mockControl.throwOnDisposeTileCaches) {
        throw new Error('simulated disposeTileCaches failure');
      }
      actual.disposeTileCaches();
    },
  };
});

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    disposeCreatureCaches: () => {
      mockControl.disposeCreatureCachesCalls += 1;
      if (mockControl.throwOnDisposeCreatureCaches) {
        throw new Error('simulated disposeCreatureCaches failure');
      }
      actual.disposeCreatureCaches();
    },
  };
});

vi.mock('../src/render/emblems', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/emblems')>();
  return {
    ...actual,
    disposeEmblemCaches: () => {
      mockControl.disposeEmblemCachesCalls += 1;
      if (mockControl.throwOnDisposeEmblemCaches) {
        throw new Error('simulated disposeEmblemCaches failure');
      }
      actual.disposeEmblemCaches();
    },
  };
});

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textureMap = new Map<string, MockCanvasTexture>();
      private readonly eventMap = new Map<string, Set<() => void>>();

      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          if (mockControl.nextStageCtx === null) {
            return null;
          }
          const ctx = mockControl.nextStageCtx;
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

const STAGE_TEXTURE_KEY = 'nightcodex-stage';

// =============================================================================
// Minimal Headless DOM + Canvas2D Harness (strict TS, zero `any`)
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
      return createMockCanvas2D();
    }
    return null;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly docObj: {
    removeEventListener: (type: string, fn: (...args: unknown[]) => void, capture?: boolean) => void;
    [key: string]: unknown;
  };
  readonly winObj: {
    removeEventListener: (type: string, fn: (...args: unknown[]) => void, capture?: boolean) => void;
    [key: string]: unknown;
  };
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

function installEnv(search = '?new=1&seed=96001'): InstalledEnv {
  activeEnv?.restore();
  activeEnv = null;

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
  const rafImpl = (_cb: FrameRequestCallback): number => nextRafId++;
  const cafImpl = (_id: number): void => {};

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
    winObj,
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          delete g[key];
        } else {
          Object.defineProperty(g, key, desc);
        }
      }
      mockControl.reset();
      if (activeEnv === env) {
        activeEnv = null;
      }
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
  mockControl.reset();
});

interface DestroyableHandle {
  destroy(): void;
}

interface RemovableHandle {
  remove(): void;
}

interface ExploreSceneR96Access {
  cleanedUp: boolean;
  sceneCreated: boolean;
  runSaveDirty: boolean;
  audioDisposed: boolean;
  uiContainer: FakeElement | null;
  hud: DestroyableHandle | null;
  shrineOfferModal: DestroyableHandle | null;
  sanctuaryModal: DestroyableHandle | null;
  vaultOfferModal: DestroyableHandle | null;
  altarOfferModal: DestroyableHandle | null;
  eliteTrialModal: DestroyableHandle | null;
  synergyHudCompatEl: RemovableHandle | null;
  settlementOverlay: DestroyableHandle | null;
  baseCampOverlay: DestroyableHandle | null;
  baseCampOpen: boolean;
  pactReplaceModal: DestroyableHandle | null;
  codexModal: DestroyableHandle | null;
  chronicleModal: DestroyableHandle | null;
  battleBackdropCanvas: FakeElement | null;
  battleSpotlightCanvas: FakeElement | null;
  gpuWarmupCanvas: FakeElement | null;
  settlementBackdropCanvas: FakeElement | null;
  directCanvasTarget: FakeElement | null;
  stageImage: DestroyableHandle | null;
  reducedMotionMql: {
    removeEventListener?: (type: string, fn: (...args: unknown[]) => void) => void;
  } | null;
  input: {
    off: (event: string, fn: (...args: unknown[]) => void) => void;
  };
  audio: {
    dispose?: () => void;
    stopAmbience?: () => void;
    stopAllSfx?: () => void;
  };
  vfx: {
    clear: (resetAll?: boolean) => void;
  };
  textures: {
    exists: (key: string) => boolean;
    remove: (key: string) => void;
  };
  flushPendingAudioPreferences(): void;
  flushSaveSilently(): void;
  teardownResources(disposeAudio: boolean): void;
}

interface SeededTeardownFixtures {
  readonly env: InstalledEnv;
  readonly scene: ExploreScene;
  readonly access: ExploreSceneR96Access;
  readonly battleBackdropCanvas: FakeElement;
  readonly battleSpotlightCanvas: FakeElement;
  readonly gpuWarmupCanvas: FakeElement;
  readonly settlementBackdropCanvas: FakeElement;
  readonly directCanvasTarget: FakeElement;
  readonly modalSpies: Record<string, ReturnType<typeof vi.fn<() => void>>>;
  readonly audioDisposeSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly audioStopAmbienceSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly audioStopAllSfxSpy: ReturnType<typeof vi.fn<() => void>>;
  readonly vfxClearSpy: ReturnType<typeof vi.spyOn>;
  readonly directRemoveListenerSpy: ReturnType<typeof vi.fn<(type: string, fn: (...args: unknown[]) => void) => void>>;
  readonly stageImageDestroySpy: ReturnType<typeof vi.fn<() => void>>;
  readonly textureRemoveSpy: ReturnType<typeof vi.spyOn>;
}

function bootSceneWithFullTeardownFixtures(search = '?new=1&seed=96001'): SeededTeardownFixtures {
  const env = installEnv(search);
  mockControl.nextStageCtx = createMockCanvas2D();
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();
  const access = scene as unknown as ExploreSceneR96Access;

  // Replace every UI/modal/overlay handle with fresh spy-backed handles so we can
  // assert exact invocation & detachment independently of modal DOM internals.
  const modalSpies: Record<string, ReturnType<typeof vi.fn<() => void>>> = {
    hud: vi.fn<() => void>(),
    shrineOfferModal: vi.fn<() => void>(),
    sanctuaryModal: vi.fn<() => void>(),
    vaultOfferModal: vi.fn<() => void>(),
    altarOfferModal: vi.fn<() => void>(),
    eliteTrialModal: vi.fn<() => void>(),
    synergyHudCompatEl: vi.fn<() => void>(),
    settlementOverlay: vi.fn<() => void>(),
    baseCampOverlay: vi.fn<() => void>(),
    pactReplaceModal: vi.fn<() => void>(),
    codexModal: vi.fn<() => void>(),
    chronicleModal: vi.fn<() => void>(),
  };

  access.hud = { destroy: modalSpies.hud! };
  access.shrineOfferModal = { destroy: modalSpies.shrineOfferModal! };
  access.sanctuaryModal = { destroy: modalSpies.sanctuaryModal! };
  access.vaultOfferModal = { destroy: modalSpies.vaultOfferModal! };
  access.altarOfferModal = { destroy: modalSpies.altarOfferModal! };
  access.eliteTrialModal = { destroy: modalSpies.eliteTrialModal! };
  access.synergyHudCompatEl = { remove: modalSpies.synergyHudCompatEl! };
  access.settlementOverlay = { destroy: modalSpies.settlementOverlay! };
  access.baseCampOverlay = { destroy: modalSpies.baseCampOverlay! };
  access.baseCampOpen = true;
  access.pactReplaceModal = { destroy: modalSpies.pactReplaceModal! };
  access.codexModal = { destroy: modalSpies.codexModal! };
  access.chronicleModal = { destroy: modalSpies.chronicleModal! };

  const makeSizedCanvas = (w: number, h: number): FakeElement => {
    const c = new FakeElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const battleBackdropCanvas = makeSizedCanvas(VIEWPORT.width, VIEWPORT.height);
  const battleSpotlightCanvas = makeSizedCanvas(VIEWPORT.width, VIEWPORT.height);
  const gpuWarmupCanvas = makeSizedCanvas(256, 256);
  const settlementBackdropCanvas = makeSizedCanvas(VIEWPORT.width, VIEWPORT.height);

  access.battleBackdropCanvas = battleBackdropCanvas;
  access.battleSpotlightCanvas = battleSpotlightCanvas;
  access.gpuWarmupCanvas = gpuWarmupCanvas;
  access.settlementBackdropCanvas = settlementBackdropCanvas;

  const directCanvasTarget = new FakeElement('canvas');
  const directRemoveListenerSpy = vi.fn<(type: string, fn: (...args: unknown[]) => void) => void>();
  directCanvasTarget.removeEventListener = directRemoveListenerSpy;
  access.directCanvasTarget = directCanvasTarget;

  const stageImageDestroySpy = vi.fn<() => void>();
  access.stageImage = { destroy: stageImageDestroySpy };

  const audioDisposeSpy = vi.fn<() => void>();
  const audioStopAmbienceSpy = vi.fn<() => void>();
  const audioStopAllSfxSpy = vi.fn<() => void>();
  access.audio = {
    dispose: audioDisposeSpy,
    stopAmbience: audioStopAmbienceSpy,
    stopAllSfx: audioStopAllSfxSpy,
  };

  const vfxClearSpy = vi.spyOn(access.vfx, 'clear');
  const textureRemoveSpy = vi.spyOn(access.textures, 'remove');

  // Reset global cache counters after create() prewarm so we measure teardown cleanly
  mockControl.disposeTileCachesCalls = 0;
  mockControl.disposeCreatureCachesCalls = 0;
  mockControl.disposeEmblemCachesCalls = 0;

  return {
    env,
    scene,
    access,
    battleBackdropCanvas,
    battleSpotlightCanvas,
    gpuWarmupCanvas,
    settlementBackdropCanvas,
    directCanvasTarget,
    modalSpies,
    audioDisposeSpy,
    audioStopAmbienceSpy,
    audioStopAllSfxSpy,
    vfxClearSpy,
    directRemoveListenerSpy,
    stageImageDestroySpy,
    textureRemoveSpy,
  };
}

function expectFullTeardownCompleted(fixtures: SeededTeardownFixtures): void {
  const {
    access,
    battleBackdropCanvas,
    battleSpotlightCanvas,
    gpuWarmupCanvas,
    settlementBackdropCanvas,
    modalSpies,
    audioDisposeSpy,
    vfxClearSpy,
    directRemoveListenerSpy,
    stageImageDestroySpy,
    textureRemoveSpy,
  } = fixtures;

  expect(access.cleanedUp).toBe(true);
  expect(access.sceneCreated).toBe(false);
  expect(access.uiContainer).toBeNull();
  expect(access.baseCampOpen).toBe(false);

  // Every UI/modal/overlay handle must have been invoked AND detached to null
  for (const [name, spy] of Object.entries(modalSpies)) {
    expect(spy, `${name} teardown must have been called`).toHaveBeenCalledTimes(1);
  }
  expect(access.hud).toBeNull();
  expect(access.shrineOfferModal).toBeNull();
  expect(access.sanctuaryModal).toBeNull();
  expect(access.vaultOfferModal).toBeNull();
  expect(access.altarOfferModal).toBeNull();
  expect(access.eliteTrialModal).toBeNull();
  expect(access.synergyHudCompatEl).toBeNull();
  expect(access.settlementOverlay).toBeNull();
  expect(access.baseCampOverlay).toBeNull();
  expect(access.pactReplaceModal).toBeNull();
  expect(access.codexModal).toBeNull();
  expect(access.chronicleModal).toBeNull();

  // All 4 offscreen canvases must be zeroed (0x0) and detached
  expect(battleBackdropCanvas.width).toBe(0);
  expect(battleBackdropCanvas.height).toBe(0);
  expect(access.battleBackdropCanvas).toBeNull();

  expect(battleSpotlightCanvas.width).toBe(0);
  expect(battleSpotlightCanvas.height).toBe(0);
  expect(access.battleSpotlightCanvas).toBeNull();

  expect(gpuWarmupCanvas.width).toBe(0);
  expect(gpuWarmupCanvas.height).toBe(0);
  expect(access.gpuWarmupCanvas).toBeNull();

  expect(settlementBackdropCanvas.width).toBe(0);
  expect(settlementBackdropCanvas.height).toBe(0);
  expect(access.settlementBackdropCanvas).toBeNull();

  // Audio, global caches, VFX, directCanvasTarget, stageImage, and STAGE_TEXTURE_KEY
  expect(audioDisposeSpy).toHaveBeenCalledTimes(1);
  expect(access.audioDisposed).toBe(true);
  expect(mockControl.disposeTileCachesCalls).toBe(1);
  expect(mockControl.disposeCreatureCachesCalls).toBe(1);
  expect(mockControl.disposeEmblemCachesCalls).toBe(1);
  expect(vfxClearSpy).toHaveBeenCalledWith(true);
  expect(directRemoveListenerSpy).toHaveBeenCalledWith('contextrestored', expect.any(Function));
  expect(access.directCanvasTarget).toBeNull();
  expect(stageImageDestroySpy).toHaveBeenCalledTimes(1);
  expect(access.stageImage).toBeNull();
  expect(textureRemoveSpy).toHaveBeenCalledWith(STAGE_TEXTURE_KEY);
  expect(access.textures.exists(STAGE_TEXTURE_KEY)).toBe(false);
}

// =============================================================================
// [FX-R29-5][P1] ExploreScene.teardownResources fault-isolation tests
// =============================================================================

describe('[FX-R29-5][P1] ExploreScene.teardownResources fault isolation', () => {
  it('1a. completes all UI/modal, canvas, audio, cache, VFX, listener, and texture cleanup when flushPendingAudioPreferences throws', () => {
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96011');
    fixtures.access.runSaveDirty = true;
    const flushSaveSpy = vi.spyOn(fixtures.access, 'flushSaveSilently');
    vi.spyOn(fixtures.access, 'flushPendingAudioPreferences').mockImplementation(() => {
      throw new Error('simulated flushPendingAudioPreferences failure');
    });

    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expect(flushSaveSpy).toHaveBeenCalledTimes(1);
    expectFullTeardownCompleted(fixtures);
  });

  it('1b. completes all UI/modal, canvas, audio, cache, VFX, listener, and texture cleanup when flushSaveSilently throws', () => {
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96012');
    fixtures.access.runSaveDirty = true;
    vi.spyOn(fixtures.access, 'flushSaveSilently').mockImplementation(() => {
      throw new Error('simulated flushSaveSilently failure');
    });

    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expectFullTeardownCompleted(fixtures);
  });

  it('2a. detaches & completes every remaining teardown step when early hud.destroy() throws, and survives re-entry', () => {
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96021');
    fixtures.modalSpies.hud!.mockImplementation(() => {
      throw new Error('simulated hud.destroy failure');
    });

    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expectFullTeardownCompleted(fixtures);

    // Re-entering teardownResources(true) (e.g. SHUTDOWN -> DESTROY or double DESTROY) must be safe
    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expect(fixtures.modalSpies.hud).toHaveBeenCalledTimes(1);
    expect(fixtures.audioDisposeSpy).toHaveBeenCalledTimes(1);
  });

  it('2b. detaches & completes every remaining teardown step when codexModal.destroy() and uiContainer listener removal throw, and survives re-entry', () => {
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96022');
    const host = fixtures.access.uiContainer!;
    host.removeEventListener = () => {
      throw new Error('simulated uiContainer.removeEventListener failure');
    };
    fixtures.modalSpies.codexModal!.mockImplementation(() => {
      throw new Error('simulated codexModal.destroy failure');
    });

    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expectFullTeardownCompleted(fixtures);

    // Re-entering teardownResources(true) must remain safe and not re-invoke destroyed handles
    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expect(fixtures.modalSpies.codexModal).toHaveBeenCalledTimes(1);
  });

  it('3. isolates throwing audio.dispose() and throwing global cache disposal inside the cleanedUp === true early-exit path', () => {
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96031');

    // First perform a SHUTDOWN (disposeAudio = false), setting cleanedUp = true while audioDisposed remains false
    expect(() => fixtures.access.teardownResources(false)).not.toThrow();
    expect(fixtures.access.cleanedUp).toBe(true);
    expect(fixtures.access.audioDisposed).toBe(false);

    // Reset spies & inject throws on audio.dispose() and disposeTileCaches() for the DESTROY early-exit branch
    fixtures.audioDisposeSpy.mockReset();
    fixtures.audioDisposeSpy.mockImplementation(() => {
      throw new Error('simulated audio.dispose failure in early-exit');
    });
    fixtures.vfxClearSpy.mockClear();
    mockControl.disposeTileCachesCalls = 0;
    mockControl.disposeCreatureCachesCalls = 0;
    mockControl.disposeEmblemCachesCalls = 0;
    mockControl.throwOnDisposeTileCaches = true;

    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expect(fixtures.audioDisposeSpy).toHaveBeenCalledTimes(1);
    expect(fixtures.access.audioDisposed).toBe(true);
    expect(mockControl.disposeTileCachesCalls).toBe(1);
    expect(mockControl.disposeCreatureCachesCalls).toBe(1);
    expect(mockControl.disposeEmblemCachesCalls).toBe(1);
    expect(fixtures.vfxClearSpy).toHaveBeenCalledWith(true);
  });

  it('4. preserves bare Object.create(ExploreScene.prototype) stub safety across cleanedUp true/false and disposeAudio true/false', () => {
    installEnv('?new=1&seed=96041');

    // 4a. Early-exit path with cleanedUp = true (disposeAudio = false & true)
    const cleanedStubFalse = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR96Access;
    cleanedStubFalse.cleanedUp = true;
    expect(() => cleanedStubFalse.teardownResources(false)).not.toThrow();
    expect(cleanedStubFalse.sceneCreated).toBe(false);

    const cleanedStubTrue = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR96Access;
    cleanedStubTrue.cleanedUp = true;
    expect(() => cleanedStubTrue.teardownResources(true)).not.toThrow();
    expect(cleanedStubTrue.sceneCreated).toBe(false);
    expect(cleanedStubTrue.audioDisposed).toBe(true);

    // 4b. Full teardown path on completely bare Object.create(ExploreScene.prototype) (cleanedUp undefined)
    const bareStubFalse = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR96Access;
    expect(() => bareStubFalse.teardownResources(false)).not.toThrow();
    expect(bareStubFalse.cleanedUp).toBe(true);
    expect(bareStubFalse.sceneCreated).toBe(false);

    const bareStubTrue = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR96Access;
    expect(() => bareStubTrue.teardownResources(true)).not.toThrow();
    expect(bareStubTrue.cleanedUp).toBe(true);
    expect(bareStubTrue.sceneCreated).toBe(false);
    expect(bareStubTrue.audioDisposed).toBe(true);
  });

  it('5. guards synchronous nested re-entrancy on audioDisposed (no double dispose; no stopAmbience/stopAllSfx after nested dispose)', () => {
    // 5a. Outer teardownResources(true) with hud.destroy() synchronously calling teardownResources(true)
    const fixturesTrue = bootSceneWithFullTeardownFixtures('?new=1&seed=96051');
    fixturesTrue.modalSpies.hud!.mockImplementation(() => {
      fixturesTrue.access.teardownResources(true);
    });

    expect(() => fixturesTrue.access.teardownResources(true)).not.toThrow();
    expect(fixturesTrue.audioDisposeSpy).toHaveBeenCalledTimes(1);
    expect(fixturesTrue.access.audioDisposed).toBe(true);
    expect(fixturesTrue.audioStopAmbienceSpy).not.toHaveBeenCalled();
    expect(fixturesTrue.audioStopAllSfxSpy).not.toHaveBeenCalled();
    expect(fixturesTrue.access.chronicleModal).toBeNull();
    expect(fixturesTrue.modalSpies.chronicleModal).toHaveBeenCalledTimes(1);
    expect(fixturesTrue.access.textures.exists(STAGE_TEXTURE_KEY)).toBe(false);

    // 5b. Outer teardownResources(false) with hud.destroy() synchronously calling teardownResources(true)
    const fixturesFalse = bootSceneWithFullTeardownFixtures('?new=1&seed=96052');
    fixturesFalse.modalSpies.hud!.mockImplementation(() => {
      fixturesFalse.access.teardownResources(true);
    });

    expect(() => fixturesFalse.access.teardownResources(false)).not.toThrow();
    expect(fixturesFalse.audioDisposeSpy).toHaveBeenCalledTimes(1);
    expect(fixturesFalse.access.audioDisposed).toBe(true);
    expect(fixturesFalse.audioStopAmbienceSpy).not.toHaveBeenCalled();
    expect(fixturesFalse.audioStopAllSfxSpy).not.toHaveBeenCalled();
    expect(fixturesFalse.access.chronicleModal).toBeNull();
    expect(fixturesFalse.modalSpies.chronicleModal).toHaveBeenCalledTimes(1);
    expect(fixturesFalse.access.textures.exists(STAGE_TEXTURE_KEY)).toBe(false);
  });

  it('6. isolates window, document, reducedMotionMql, input, and uiContainer listener/class/dataset cleanup including throwing getters', () => {
    const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96061');
    const removedWindowEvents: string[] = [];
    const removedDocEvents: string[] = [];
    const removedInputEvents: string[] = [];

    fixtures.env.winObj.removeEventListener = (type: string) => {
      removedWindowEvents.push(type);
      if (type === 'pagehide') {
        throw new Error('simulated pagehide removeEventListener failure');
      }
    };
    fixtures.env.docObj.removeEventListener = (type: string) => {
      removedDocEvents.push(type);
    };
    const inputOffSpy = vi.spyOn(fixtures.access.input, 'off').mockImplementation((ev: string) => {
      removedInputEvents.push(ev);
      if (ev === 'pointerdown') {
        throw new Error('simulated input.off pointerdown failure');
      }
    });
    const mqlRemoveSpy = vi.fn<(type: string, fn: (...args: unknown[]) => void) => void>();
    fixtures.access.reducedMotionMql = { removeEventListener: mqlRemoveSpy };

    const host = fixtures.access.uiContainer!;
    host.classList.add('nc-motion--reduced', 'nc-motion--full');
    host.dataset.ncMotion = 'reduced';
    host.removeEventListener = () => {
      throw new Error('simulated uiContainer.removeEventListener failure');
    };

    expect(() => fixtures.access.teardownResources(true)).not.toThrow();
    expect(removedWindowEvents).toEqual([
      'pagehide',
      'blur',
      'contextmenu',
      'resize',
      'keydown',
      'keyup',
    ]);
    expect(removedDocEvents).toEqual(['visibilitychange']);
    expect(inputOffSpy).toHaveBeenCalledTimes(4);
    expect(removedInputEvents).toEqual(['pointerdown', 'pointermove', 'pointerout', 'gameout']);
    expect(mqlRemoveSpy).toHaveBeenCalledWith('change', expect.any(Function));
    expect(fixtures.access.reducedMotionMql).toBeNull();
    expect(host.classList.contains('nc-motion--reduced')).toBe(false);
    expect(host.classList.contains('nc-motion--full')).toBe(false);
    expect(host.dataset.ncMotion).toBeUndefined();
    expectFullTeardownCompleted(fixtures);

    // 6b. Hostile throwing getters for window.removeEventListener & document.removeEventListener must not abort teardown
    const fixturesGetter = bootSceneWithFullTeardownFixtures('?new=1&seed=96062');
    Object.defineProperty(fixturesGetter.env.winObj, 'removeEventListener', {
      configurable: true,
      get() {
        throw new Error('hostile window.removeEventListener getter');
      },
    });
    Object.defineProperty(fixturesGetter.env.docObj, 'removeEventListener', {
      configurable: true,
      get() {
        throw new Error('hostile document.removeEventListener getter');
      },
    });

    expect(() => fixturesGetter.access.teardownResources(true)).not.toThrow();
    expectFullTeardownCompleted(fixturesGetter);

    // Consecutive bootSceneWithFullTeardownFixtures() calls must never leak prior fake globals past restore()
    fixturesGetter.env.restore();
    expect(Object.getOwnPropertyDescriptor(globalThis, 'window')).toEqual(origWindowDesc);
    expect(Object.getOwnPropertyDescriptor(globalThis, 'document')).toEqual(origDocDesc);
  });

  it('7. isolates disposeAudio=false (stopAmbience throws -> stopAllSfx still runs) and hostile directCanvasTarget.removeEventListener getter + throwing stageImage.destroy()', () => {
    const fixtures = bootSceneWithFullTeardownFixtures('?new=1&seed=96071');
    fixtures.audioStopAmbienceSpy.mockImplementation(() => {
      throw new Error('simulated stopAmbience failure');
    });
    Object.defineProperty(fixtures.directCanvasTarget, 'removeEventListener', {
      configurable: true,
      get() {
        throw new Error('hostile directCanvasTarget.removeEventListener getter');
      },
    });
    fixtures.stageImageDestroySpy.mockImplementation(() => {
      throw new Error('simulated stageImage.destroy failure');
    });

    expect(() => fixtures.access.teardownResources(false)).not.toThrow();

    // Audio stopAllSfx still ran despite stopAmbience throwing, while audio remains undisposed
    expect(fixtures.audioStopAmbienceSpy).toHaveBeenCalledTimes(1);
    expect(fixtures.audioStopAllSfxSpy).toHaveBeenCalledTimes(1);
    expect(fixtures.audioDisposeSpy).not.toHaveBeenCalled();
    expect(fixtures.access.audioDisposed).toBe(false);

    // Hostile directCanvasTarget getter & throwing stageImage.destroy did not block detach or STAGE_TEXTURE_KEY removal
    expect(fixtures.access.directCanvasTarget).toBeNull();
    expect(fixtures.stageImageDestroySpy).toHaveBeenCalledTimes(1);
    expect(fixtures.access.stageImage).toBeNull();
    expect(fixtures.textureRemoveSpy).toHaveBeenCalledWith(STAGE_TEXTURE_KEY);
    expect(fixtures.access.textures.exists(STAGE_TEXTURE_KEY)).toBe(false);
  });
});
