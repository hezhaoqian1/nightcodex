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
import type { BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Canvas2D & Controllable rAF Harness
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
  readonly docObj: { createElement: (tag: string) => unknown };
  setGlobalRaf: (
    raf: ((cb: FrameRequestCallback) => number) | undefined,
    caf: ((id: number) => void) | undefined,
  ) => void;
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

function installEnv(search = '?new=1&seed=92001'): InstalledEnv {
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
    setGlobalRaf: (raf, caf) => {
      setGlobal('requestAnimationFrame', raf);
      setGlobal('cancelAnimationFrame', caf);
      winObj.requestAnimationFrame = raf as typeof rafImpl;
      winObj.cancelAnimationFrame = caf as typeof cafImpl;
    },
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

interface ExploreSceneR92Access {
  cleanedUp: boolean;
  sceneCreated: boolean;
  currentVm: UiViewModel;
  stageDungeonView: unknown;
  uiContainer: FakeElement | null;
  cachedSynergyDomContainer: unknown;
  cachedSynergyHudEl: unknown;
  cachedRelicPanelEl: unknown;
  battleEntrance: unknown;
  battleSynergyHudBoundsDirty: boolean;
  battleSynergyHudBoundsRafId: number | null;
  battleSynergyHudBoundsRafGen: number;
  hasResolvedBattleSynergyHudBounds: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  lastSynergyHudLayoutSig: string;
  stageDirty: boolean;
  battleSpotlightCanvas: FakeElement | null;
  battleBackdropCanvas: FakeElement | null;
  battleBackdropKey: string;
  battleBackdropDungeonRef: UiViewModel['dungeon'] | null;
  battleBackdropSeed: number | string;
  battleBackdropWidth: number;
  battleBackdropHeight: number;
  battleBackdropSecretRoomsRef: readonly unknown[] | undefined;
  battleBackdropSecretBits: number;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  railSpriteCache: Map<string, FakeElement>;
  stageTextWidthCache: Map<string, Map<string, number>>;
  baseCampOpen: boolean;
  game: { canvas: { getBoundingClientRect: () => DOMRect } | null };

  teardownResources(disposeAudio: boolean): void;
  ensureBattleSpotlightCanvas(width: number, height: number): FakeElement | null;
  bakeBattleBackdropCanvas(width: number, height: number): boolean;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  renderSettlementStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void;
  markSynergyHudBoundsDirtyIfLayoutChanged(
    vm: UiViewModel,
    battleHudAlpha: number,
    clearCachedOnChange?: boolean,
  ): boolean;
  buildSynergyHudLayoutSignature(vm: UiViewModel, battleHudAlpha: number): string;
  resolveCachedSynergyDomEl(kind: 'hud' | 'panel'): Element | null;
  scheduleBattleRelicSynergyHudBoundsRefresh(): boolean;
  getCachedBattleRelicSynergyHudBounds(): { x: number; y: number; width: number; height: number } | null;
  clearBattleBackdropCache(): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  handleRestartRequest(seedOverride?: number): void;
  prewarmFloorAssets(): void;
  redrawStage(): void;
}

function bootLiveScene(search = '?new=1&seed=92001'): {
  env: InstalledEnv;
  scene: ExploreScene;
  access: ExploreSceneR92Access;
} {
  const env = installEnv(search);
  phaserMockState.nextStageCtx = createMockCanvas2D();
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();
  return {
    env,
    scene,
    access: scene as unknown as ExploreSceneR92Access,
  };
}

// =============================================================================
// [R92-1][P1]: Offscreen circuit breaker helpers null/undefined guard on stubs
// =============================================================================

describe('[R92-1][P1] Offscreen circuit breaker helpers guard undefined breakers on prototype stubs', () => {
  it('does not throw TypeError in teardownResources(false) on Object.create(ExploreScene.prototype)', () => {
    installEnv();
    const stub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;
    stub.cleanedUp = true;

    expect(() => stub.teardownResources(false)).not.toThrow();
    expect(stub.sceneCreated).toBe(false);
  });

  it('does not throw TypeError across all 4 offscreen breaker runtime paths (success & failure) when breakers are undefined on Object.create(ExploreScene.prototype)', () => {
    const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const previewBattle = previewBattleVm.battle!;
    const drawCtx = createMockCanvas2D();

    // Seed a valid dungeon view from a real booted scene once, then dispose it
    const seedBoot = bootLiveScene('?new=1&seed=92002');
    const env = seedBoot.env;
    const validStageDungeonView = seedBoot.access.stageDungeonView;
    const validVm = seedBoot.access.currentVm;
    seedBoot.scene.dispose();

    const makeProtoStub = (): ExploreSceneR92Access => {
      const stub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;
      stub.currentVm = validVm;
      stub.stageDungeonView = validStageDungeonView;
      stub.battleSpotlightCanvas = null;
      stub.battleBackdropCanvas = null;
      stub.battleBackdropKey = '';
      stub.settlementBackdropCanvas = null;
      stub.settlementBackdropKey = '';
      stub.railSpriteCache = new Map();
      stub.stageTextWidthCache = new Map();
      return stub;
    };

    // 1. Healthy createElement -> exercises isOffscreenBreakerTripped + recordOffscreenBreakerSuccess
    const healthyStub = makeProtoStub();
    expect(() => healthyStub.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(healthyStub.battleSpotlightCanvas).not.toBeNull();

    expect(() => healthyStub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(healthyStub.battleBackdropCanvas).not.toBeNull();

    expect(() =>
      healthyStub.drawFixedTurnOrderRail(drawCtx, previewBattle, previewBattle.foes[0] ?? null, false),
    ).not.toThrow();
    expect(healthyStub.railSpriteCache.size).toBeGreaterThan(0);

    expect(() =>
      healthyStub.renderSettlementStage(drawCtx, validVm, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
    expect(healthyStub.settlementBackdropCanvas).not.toBeNull();

    // 2. Failing createElement -> exercises isOffscreenBreakerTripped + recordOffscreenBreakerFailure
    env.docObj.createElement = () => {
      throw new Error('hostile offscreen createElement');
    };
    const failingStub = makeProtoStub();
    expect(() => failingStub.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(failingStub.battleSpotlightCanvas).toBeNull();

    expect(() => failingStub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(failingStub.battleBackdropCanvas).toBeNull();

    expect(() =>
      failingStub.drawFixedTurnOrderRail(drawCtx, previewBattle, previewBattle.foes[0] ?? null, false),
    ).not.toThrow();

    expect(() =>
      failingStub.renderSettlementStage(drawCtx, validVm, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
    expect(failingStub.settlementBackdropCanvas).toBeNull();
  });
});

// =============================================================================
// [R92-4][P2]: Synergy HUD prototype-stub guards & non-finite rAF gen bump
// =============================================================================

describe('[R92-4][P2] Synergy HUD layout signature, DOM cache lookup, and non-finite rAF handle invalidation', () => {
  it('guards undefined battleEntrance in buildSynergyHudLayoutSignature / markSynergyHudBoundsDirtyIfLayoutChanged on Object.create(ExploreScene.prototype)', () => {
    installEnv();
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    const bareStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;

    // 1. buildSynergyHudLayoutSignature / markSynergyHudBoundsDirtyIfLayoutChanged with undefined battleEntrance
    expect(() => bareStub.markSynergyHudBoundsDirtyIfLayoutChanged(battleVm, 1, false)).not.toThrow();
    expect(bareStub.lastSynergyHudLayoutSig).toContain('|idle|');
    // Identical second call returns false (stable signature)
    expect(bareStub.markSynergyHudBoundsDirtyIfLayoutChanged(battleVm, 1, false)).toBe(false);

    // Partial battleEntrance with isActive() === true but missing getSnapshot() falls back cleanly to 'idle'
    bareStub.battleEntrance = { isActive: () => true };
    expect(bareStub.buildSynergyHudLayoutSignature(battleVm, 1)).toContain('|idle|');

    // Active battleEntrance with snapshot phase propagates phase accurately
    bareStub.battleEntrance = { isActive: () => true, getSnapshot: () => ({ phase: 'wipe' }) };
    expect(bareStub.buildSynergyHudLayoutSignature(battleVm, 1)).toContain('|wipe|');
  });

  it('guards undefined uiContainer in resolveCachedSynergyDomEl on Object.create(ExploreScene.prototype)', () => {
    installEnv();
    const domStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;
    expect(domStub.uiContainer).toBeUndefined();
    expect(() => domStub.resolveCachedSynergyDomEl('hud')).not.toThrow();
    expect(domStub.resolveCachedSynergyDomEl('hud')).toBeNull();
    expect(domStub.resolveCachedSynergyDomEl('panel')).toBeNull();
    expect(domStub.cachedSynergyDomContainer).toBeNull();
    expect(domStub.cachedSynergyHudEl).toBeNull();
    expect(domStub.cachedRelicPanelEl).toBeNull();
  });

  it('invalidates scheduledGen before returning false when stubbed requestAnimationFrame queues asynchronously yet returns non-numeric/non-finite handles (or throws)', () => {
    const env = installEnv();
    const invalidHandles: ReadonlyArray<{ readonly label: string; readonly handle: unknown }> = [
      { label: 'undefined', handle: undefined },
      { label: 'null', handle: null },
      { label: 'NaN', handle: Number.NaN },
      { label: 'Infinity', handle: Number.POSITIVE_INFINITY },
      { label: 'object', handle: { fake: true } },
    ];

    for (const { label, handle } of invalidHandles) {
      const stub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;
      stub.sceneCreated = true;
      stub.cleanedUp = false;
      stub.battleSynergyHudBoundsDirty = true;
      stub.battleSynergyHudBoundsRafGen = 10;

      let hudRectCalls = 0;
      const fakeHudEl = new FakeElement('div');
      fakeHudEl.setAttribute('data-relic-synergy-hud', 'active');
      fakeHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return makeDomRect(904, 68, 328, 144);
      };
      const fakeContainer = new FakeElement('div');
      fakeContainer.appendChild(fakeHudEl);
      fakeContainer.querySelector = (sel: string) =>
        sel === '.nc-relic-synergy-hud' ? fakeHudEl : null;
      stub.uiContainer = fakeContainer;
      stub.game = {
        canvas: { getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720) },
      };

      const orphanedCallbacks: FrameRequestCallback[] = [];
      env.setGlobalRaf(
        ((cb: FrameRequestCallback) => {
          orphanedCallbacks.push(cb);
          return handle as number;
        }) as (cb: FrameRequestCallback) => number,
        () => {},
      );

      const scheduled = stub.scheduleBattleRelicSynergyHudBoundsRefresh();
      expect(scheduled, `non-finite handle (${label}) must return false`).toBe(false);
      expect(orphanedCallbacks, `callback queued for (${label})`).toHaveLength(1);
      // Generation MUST have been bumped BEFORE returning false
      expect(stub.battleSynergyHudBoundsRafGen, `gen bumped for (${label})`).toBe(11);

      // Even if a subsequent valid rAF is scheduled (handle 42) and dirty is still true,
      // firing the orphaned callback later MUST be a complete no-op and preserve handle 42!
      stub.battleSynergyHudBoundsRafId = 42;
      stub.battleSynergyHudBoundsDirty = true;
      const redrawSpy = vi.spyOn(stub, 'redrawStage');

      expect(() => orphanedCallbacks[0]!(16.7)).not.toThrow();
      expect(hudRectCalls, `orphaned cb (${label}) must perform 0 layout reads`).toBe(0);
      expect(stub.battleSynergyHudBoundsRafId, `orphaned cb (${label}) must preserve handle 42`).toBe(
        42,
      );
      expect(stub.battleSynergyHudBoundsDirty, `orphaned cb (${label}) must not clear dirty`).toBe(
        true,
      );
      expect(redrawSpy).not.toHaveBeenCalled();
    }

    // Throwing requestAnimationFrame that queued callback before throwing must also invalidate gen
    const throwStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;
    throwStub.sceneCreated = true;
    throwStub.cleanedUp = false;
    throwStub.battleSynergyHudBoundsDirty = true;
    throwStub.battleSynergyHudBoundsRafGen = 20;
    const queuedBeforeThrow: FrameRequestCallback[] = [];
    env.setGlobalRaf(
      ((cb: FrameRequestCallback) => {
        queuedBeforeThrow.push(cb);
        throw new Error('rAF threw after queueing');
      }) as (cb: FrameRequestCallback) => number,
      () => {},
    );
    expect(throwStub.scheduleBattleRelicSynergyHudBoundsRefresh()).toBe(false);
    expect(throwStub.battleSynergyHudBoundsRafGen).toBe(21);
    throwStub.battleSynergyHudBoundsRafId = 99;
    expect(() => queuedBeforeThrow[0]!(33.3)).not.toThrow();
    expect(throwStub.battleSynergyHudBoundsRafId).toBe(99);
  });
});

// =============================================================================
// [R92-5][P2]: openBaseCampFromSettlement() & launchHubRun() / restartRun()
//              release & zero battleBackdropCanvas and all 8 backdrop fields
// =============================================================================

describe('[R92-5][P2] openBaseCampFromSettlement() and restart/launchHubRun() release battleBackdropCanvas via clearBattleBackdropCache()', () => {
  it('openBaseCampFromSettlement() zeroes and releases battleBackdropCanvas and clears all 8 backdrop fields', () => {
    const { scene, access } = bootLiveScene('?new=1&seed=92005');
    try {
      const staleCanvas = new FakeElement('canvas');
      staleCanvas.width = VIEWPORT.width;
      staleCanvas.height = VIEWPORT.height;
      const fakeSecretRooms = [{ id: 'sr_r92', revealed: true, claimed: false }];

      access.battleBackdropCanvas = staleCanvas;
      access.battleBackdropKey = 'stale-basecamp-key';
      access.battleBackdropDungeonRef = access.currentVm.dungeon;
      access.battleBackdropSeed = 92005;
      access.battleBackdropWidth = VIEWPORT.width;
      access.battleBackdropHeight = VIEWPORT.height;
      access.battleBackdropSecretRoomsRef = fakeSecretRooms;
      access.battleBackdropSecretBits = 7;

      const clearSpy = vi.spyOn(access, 'clearBattleBackdropCache');
      access.openBaseCampFromSettlement();

      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(staleCanvas.width).toBe(0);
      expect(staleCanvas.height).toBe(0);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleBackdropDungeonRef).toBeNull();
      expect(access.battleBackdropSeed).toBe('');
      expect(access.battleBackdropWidth).toBe(0);
      expect(access.battleBackdropHeight).toBe(0);
      expect(access.battleBackdropSecretRoomsRef).toBeUndefined();
      expect(access.battleBackdropSecretBits).toBe(0);
      expect(access.baseCampOpen).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('handleRestartRequest() / launchHubRun() zeroes and releases stale battleBackdropCanvas and clears all 8 backdrop fields before prewarmFloorAssets()', () => {
    const { scene, access } = bootLiveScene('?new=1&seed=92006');
    try {
      const staleCanvas = new FakeElement('canvas');
      staleCanvas.width = VIEWPORT.width;
      staleCanvas.height = VIEWPORT.height;
      const fakeSecretRooms = [{ id: 'sr_restart', revealed: true, claimed: true }];

      access.battleBackdropCanvas = staleCanvas;
      access.battleBackdropKey = 'stale-restart-key';
      access.battleBackdropDungeonRef = access.currentVm.dungeon;
      access.battleBackdropSeed = 92006;
      access.battleBackdropWidth = VIEWPORT.width;
      access.battleBackdropHeight = VIEWPORT.height;
      access.battleBackdropSecretRoomsRef = fakeSecretRooms;
      access.battleBackdropSecretBits = 13;

      let canvasAtPrewarmEntry: FakeElement | null | undefined = staleCanvas;
      const prewarmSpy = vi.spyOn(access, 'prewarmFloorAssets').mockImplementation(() => {
        canvasAtPrewarmEntry = access.battleBackdropCanvas;
      });
      const clearSpy = vi.spyOn(access, 'clearBattleBackdropCache');

      access.handleRestartRequest(92007);

      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(prewarmSpy).toHaveBeenCalledTimes(1);
      expect(staleCanvas.width).toBe(0);
      expect(staleCanvas.height).toBe(0);
      expect(canvasAtPrewarmEntry).toBeNull();
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleBackdropDungeonRef).toBeNull();
      expect(access.battleBackdropSeed).toBe('');
      expect(access.battleBackdropWidth).toBe(0);
      expect(access.battleBackdropHeight).toBe(0);
      expect(access.battleBackdropSecretRoomsRef).toBeUndefined();
      expect(access.battleBackdropSecretBits).toBe(0);

      // Even with real prewarmFloorAssets() active, launchHubRun() zeroes the old canvas and allocates a fresh one
      prewarmSpy.mockRestore();
      const secondStale = new FakeElement('canvas');
      secondStale.width = VIEWPORT.width;
      secondStale.height = VIEWPORT.height;
      access.battleBackdropCanvas = secondStale;
      access.battleBackdropKey = 'stale-restart-2';
      access.battleBackdropSeed = 92007;
      access.battleBackdropWidth = VIEWPORT.width;
      access.battleBackdropHeight = VIEWPORT.height;
      access.battleBackdropSecretBits = 9;

      access.launchHubRun({ ensureMeta: false, seedOverride: 92008 });

      expect(secondStale.width).toBe(0);
      expect(secondStale.height).toBe(0);
      expect(access.battleBackdropCanvas).not.toBe(secondStale);
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleBackdropDungeonRef).toBeNull();
      expect(access.battleBackdropSeed).toBe('');
      expect(access.battleBackdropWidth).toBe(0);
      expect(access.battleBackdropHeight).toBe(0);
      expect(access.battleBackdropSecretRoomsRef).toBeUndefined();
      expect(access.battleBackdropSecretBits).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('clearBattleBackdropCache() is safe on bare Object.create(ExploreScene.prototype) stubs', () => {
    const bareStub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR92Access;
    expect(() => bareStub.clearBattleBackdropCache()).not.toThrow();
    expect(bareStub.battleBackdropCanvas).toBeNull();
    expect(bareStub.battleBackdropKey).toBe('');
    expect(bareStub.battleBackdropDungeonRef).toBeNull();
    expect(bareStub.battleBackdropSeed).toBe('');
    expect(bareStub.battleBackdropWidth).toBe(0);
    expect(bareStub.battleBackdropHeight).toBe(0);
    expect(bareStub.battleBackdropSecretRoomsRef).toBeUndefined();
    expect(bareStub.battleBackdropSecretBits).toBe(0);
  });
});
