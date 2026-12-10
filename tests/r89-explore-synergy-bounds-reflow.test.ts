import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with real event emitter & spyable CanvasTexture so redrawStage()
// executes the full drawStageFrame() -> renderBattleStage() pipeline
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

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  RelicSynergyBadgeView,
  RelicView,
  UiViewModel,
} from '../src/ui/viewModel';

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
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly cancelledRafIds: number[];
  readonly scheduledRafIds: number[];
  readonly capturedCallbacks: FrameRequestCallback[];
  readonly winObj: Record<string, unknown>;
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

function installEnv(): InstalledEnv {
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
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const winObj: Record<string, unknown> = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=89001' },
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

  const env: InstalledEnv = {
    host,
    pendingRafs,
    cancelledRafIds,
    scheduledRafIds,
    capturedCallbacks,
    winObj,
    flushAllRafs: () => {
      let ran = 0;
      while (pendingRafs.size > 0 && ran < 20) {
        const entries = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of entries) {
          cb(16.7 * (ran + 1));
          ran += 1;
        }
      }
      return ran;
    },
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

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  uiContainer: FakeElement | null;
  hud: {
    update(vm: UiViewModel, opts?: unknown): void;
  } | null;
  readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null };
  readonly vfx: BattleVfxDirector;
  battleSynergyHudBoundsDirty: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  cachedSynergyHudInBattle: boolean;
  battleSynergyHudBoundsRafId: number | null;
  battleSynergyHudBoundsRafGen: number;
  sceneCreated: boolean;
  cleanedUp: boolean;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  stageDirty: boolean;
  syncHudPresentation(): void;
  syncEliteTrialOverlay(): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(opts?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  invalidateSynergyHudBoundsCache(clearRect?: boolean): void;
  cancelBattleRelicSynergyHudBoundsRefresh(): void;
  scheduleBattleRelicSynergyHudBoundsRefresh(): boolean;
  flushBattleRelicSynergyHudBoundsRefresh(allowImmediateRedraw: boolean): void;
  redrawStage(): void;
  resolveBattleRelicSynergyHudBounds(): { x: number; y: number; width: number; height: number } | null;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function makeSynergy(tag: 'corrode' | 'seal' | 'ember', count: number, tier: 1 | 2): RelicSynergyBadgeView {
  return {
    tag,
    label: tag === 'corrode' ? '蚀印' : tag === 'seal' ? '刻印' : '残薪',
    count,
    tier,
    nextThreshold: tier === 1 ? 3 : null,
    pillLabel: `${tag} ${count}`,
    activeBonusSummary: '测试增益',
    nextBonusSummary: null,
    tooltip: `${tag} ${count}`,
  };
}

function makeRelic(id: string): RelicView {
  return {
    id,
    name: `遗物_${id}`,
    category: 'combat',
    upside: '攻击+5%',
    downside: '无',
    charges: null,
    active: true,
  };
}

interface InstrumentedSceneSetup {
  readonly env: InstalledEnv;
  readonly scene: ExploreScene;
  readonly access: ExploreSceneTestAccess;
  readonly battleVm: UiViewModel;
  readonly getRectCounts: () => {
    readonly hud: number;
    readonly panel: number;
    readonly canvas: number;
    readonly total: number;
  };
  readonly resetRectCounts: () => void;
  readonly setHudRect: (rect: DOMRect) => void;
  readonly setHudActive: (active: boolean) => void;
  readonly setPanelRect: (rect: DOMRect, hidden: boolean) => void;
}

function createBattleSceneHarness(options?: { readonly stubHudUpdate?: boolean }): InstrumentedSceneSetup {
  const env = installEnv();
  phaserMockState.nextStageCtx = createMockCanvas2D();
  phaserMockState.refreshCount = 0;

  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();

  const access = scene as unknown as ExploreSceneTestAccess;
  const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();
  const battleVm: UiViewModel = {
    ...previewBattleVm,
    phase: 'battle',
    relics: [makeRelic('r1')],
    relicSynergies: [makeSynergy('corrode', 2, 1)],
  };

  let hudRectCalls = 0;
  let panelRectCalls = 0;
  let canvasRectCalls = 0;
  let hudActive = true;
  let currentHudRect = makeDomRect(920, 64, 320, 140);
  let currentPanelRect = makeDomRect(0, 0, 0, 0);

  const fakeHudEl = new FakeElement('div');
  fakeHudEl.getAttribute = (k: string) =>
    k === 'data-relic-synergy-hud' ? (hudActive ? 'active' : 'empty') : null;
  fakeHudEl.getBoundingClientRect = () => {
    hudRectCalls += 1;
    return currentHudRect;
  };

  const fakePanelEl = new FakeElement('section');
  fakePanelEl.hidden = true;
  fakePanelEl.getBoundingClientRect = () => {
    panelRectCalls += 1;
    return currentPanelRect;
  };

  const instrumentedContainer = new FakeElement('div');
  instrumentedContainer.querySelector = (sel: string) => {
    if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
    if (sel === '.nc-relic-panel') return fakePanelEl;
    return null;
  };
  instrumentedContainer.appendChild(fakeHudEl);
  instrumentedContainer.appendChild(fakePanelEl);

  access.uiContainer = instrumentedContainer;
  access.game.canvas = {
    getBoundingClientRect: () => {
      canvasRectCalls += 1;
      return makeDomRect(0, 0, 1280, 720);
    },
  };
  if (access.runState !== null) {
    access.runState = {
      ...access.runState,
      relicSynergyMode: true,
    };
  }
  access.currentVm = battleVm;
  if (options?.stubHudUpdate && access.hud !== null) {
    vi.spyOn(access.hud, 'update').mockImplementation(() => {
      // Simulate DOM writes without scheduling hud.ts's independent synergy strip overflow rAF
      fakeHudEl.setAttribute('data-sync-write', '1');
    });
  }

  // Clear any rAFs scheduled during create()
  env.flushAllRafs();
  env.scheduledRafIds.length = 0;
  env.cancelledRafIds.length = 0;
  env.capturedCallbacks.length = 0;
  phaserMockState.refreshCount = 0;

  return {
    env,
    scene,
    access,
    battleVm,
    getRectCounts: () => ({
      hud: hudRectCalls,
      panel: panelRectCalls,
      canvas: canvasRectCalls,
      total: hudRectCalls + panelRectCalls + canvasRectCalls,
    }),
    resetRectCounts: () => {
      hudRectCalls = 0;
      panelRectCalls = 0;
      canvasRectCalls = 0;
    },
    setHudRect: (rect: DOMRect) => {
      currentHudRect = rect;
    },
    setHudActive: (active: boolean) => {
      hudActive = active;
    },
    setPanelRect: (rect: DOMRect, hidden: boolean) => {
      currentPanelRect = rect;
      fakePanelEl.hidden = hidden;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  phaserMockState.nextStageCtx = null;
  phaserMockState.refreshCount = 0;
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R89-1][P1] ExploreScene coalesced post-layout rAF for battle relic synergy HUD bounds', () => {
  it('invokes 0 synchronous getBoundingClientRect() calls on syncHudPresentation() -> same-frame redrawStage() after initial cache, then updates cleanly in coalesced rAF', () => {
    const h = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      const setBoundsSpy = vi.spyOn(h.access.vfx, 'setRelicSynergyHudBounds');

      // 1. Initial baseline measurement (cold cache -> computes once synchronously)
      h.resetRectCounts();
      h.access.redrawStage();
      expect(h.getRectCounts().hud).toBe(1);
      expect(h.getRectCounts().canvas).toBe(1);
      expect(h.access.hasCachedBattleSynergyHudRect).toBe(true);
      expect(h.access.battleSynergyHudBoundsDirty).toBe(false);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 920,
        y: 64,
        width: 320,
        height: 140,
      });

      // 2. DOM-write frame: layout-changing syncHudPresentation() followed immediately by same-frame redrawStage()
      //    Must perform ZERO synchronous getBoundingClientRect() calls (no forced layout reflow!)
      h.setHudRect(makeDomRect(884, 72, 356, 158));
      h.access.currentVm = {
        ...h.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2')],
        relicSynergies: [makeSynergy('corrode', 3, 2)],
      };
      h.resetRectCounts();
      h.env.scheduledRafIds.length = 0;
      phaserMockState.refreshCount = 0;
      setBoundsSpy.mockClear();

      h.access.syncHudPresentation();
      h.access.redrawStage();

      expect(
        h.getRectCounts().total,
        'syncHudPresentation() -> same-frame redrawStage() must NOT call getBoundingClientRect() synchronously',
      ).toBe(0);
      expect(h.env.pendingRafs.size).toBe(1);
      expect(h.env.scheduledRafIds.length).toBe(1);
      // During the write frame, cached rect is preserved without stalling layout
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 920,
        y: 64,
        width: 320,
        height: 140,
      });

      // 3. Flush coalesced rAF post-layout -> measures cleanly once and triggers lightweight redraw since delta >= 1px
      phaserMockState.refreshCount = 0;
      h.env.flushAllRafs();

      expect(h.getRectCounts().hud).toBe(1);
      expect(h.getRectCounts().canvas).toBe(1);
      expect(h.access.battleSynergyHudBoundsDirty).toBe(false);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 884,
        y: 72,
        width: 356,
        height: 158,
      });
      expect(phaserMockState.refreshCount).toBe(1);

      // 4. Sub-pixel (< 1px) change on next DOM write: still 0 sync reads, and post-layout rAF skips redundant redraw
      h.setHudRect(makeDomRect(884.4, 72.3, 356.2, 158.1));
      h.access.currentVm = {
        ...h.access.currentVm,
        relics: [makeRelic('r1'), makeRelic('r2'), makeRelic('r3')],
      };
      h.resetRectCounts();
      phaserMockState.refreshCount = 0;

      h.access.syncHudPresentation();
      h.access.redrawStage();
      expect(h.getRectCounts().total).toBe(0);
      expect(h.env.pendingRafs.size).toBe(1);

      phaserMockState.refreshCount = 0;
      h.env.flushAllRafs();
      expect(h.getRectCounts().hud).toBe(1);
      expect(phaserMockState.refreshCount).toBe(0);

      // 5. Steady frames when !dirty perform 0 DOM reads and schedule 0 rAFs
      h.resetRectCounts();
      h.env.scheduledRafIds.length = 0;
      for (let i = 0; i < 5; i += 1) {
        h.access.redrawStage();
      }
      expect(h.getRectCounts().total).toBe(0);
      expect(h.env.scheduledRafIds.length).toBe(0);
    } finally {
      h.scene.dispose();
    }
  });

  it('coalesces repeated syncHudPresentation() calls in the same frame into a single rAF handle', () => {
    const h = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      // Seed initial cached bounds
      h.access.redrawStage();
      expect(h.access.hasCachedBattleSynergyHudRect).toBe(true);

      h.resetRectCounts();
      h.env.scheduledRafIds.length = 0;
      h.setHudRect(makeDomRect(870, 68, 370, 162));

      // Trigger 4 distinct layout-changing syncHudPresentation() calls in the exact same frame
      for (let i = 0; i < 4; i += 1) {
        h.access.currentVm = {
          ...h.battleVm,
          relics: Array.from({ length: i + 2 }, (_, idx) => makeRelic(`r_${idx}`)),
          relicSynergies: [makeSynergy('corrode', 2 + (i % 2), (i % 2 === 0 ? 1 : 2))],
        };
        h.access.syncHudPresentation();
      }
      // Plus same-frame redrawStage()
      h.access.redrawStage();

      expect(h.getRectCounts().total).toBe(0);
      expect(h.env.scheduledRafIds.length).toBe(1);
      expect(h.env.pendingRafs.size).toBe(1);

      // Single flush resolves the latest rect once
      h.env.flushAllRafs();
      expect(h.getRectCounts().hud).toBe(1);
      expect(h.getRectCounts().canvas).toBe(1);
      expect(h.env.pendingRafs.size).toBe(0);
    } finally {
      h.scene.dispose();
    }
  });

  it('avoids forced synchronous reflow on 5F Boss victory -> battle outro / settlement transition even when clearCachedOnExit clears cached rect', () => {
    const h = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      // Seed initial cached battle rect during 5F Boss fight
      h.access.redrawStage();
      expect(h.access.hasCachedBattleSynergyHudRect).toBe(true);
      expect(h.access.cachedSynergyHudInBattle).toBe(true);

      // Simulate 5F Boss defeat: phase transitions battle -> victory while battleOutroView renders
      const baseRun =
        h.access.runState ??
        createRun(89005, {
          starterParty: [{ speciesId: 'echo_eave' }],
          content: CONTENT_PACK,
          relicSynergyMode: true,
        });
      h.setHudActive(false);
      h.setPanelRect(makeDomRect(740, 530, 528, 178), false);
      h.access.battleOutroView = h.battleVm.battle;
      h.access.battleOutroRemainingSec = 0.8;
      h.access.currentVm = {
        ...h.battleVm,
        phase: 'victory',
        battle: null,
      };

      h.resetRectCounts();
      h.env.scheduledRafIds.length = 0;

      // Exact dispatch() sequence on 5F Boss kill: syncHudPresentation -> triggerFeedbackForStep -> redrawStage
      h.access.syncHudPresentation();
      h.access.triggerFeedbackForStep(
        { ...baseRun, phase: 'victory', lastEvents: [] },
        h.access.currentVm,
        h.battleVm.battle,
      );
      h.access.redrawStage();

      expect(
        h.getRectCounts().total,
        '5F Boss kill -> Settlement outro must perform 0 sync getBoundingClientRect() calls',
      ).toBe(0);
      expect(h.env.scheduledRafIds.length).toBe(1);
      expect(h.env.pendingRafs.size).toBe(1);

      // Post-layout rAF resolves cleanly once after browser layout settles
      phaserMockState.refreshCount = 0;
      h.env.flushAllRafs();
      expect(h.getRectCounts().panel).toBe(1);
      expect(h.getRectCounts().canvas).toBe(1);
      expect(h.access.battleSynergyHudBoundsDirty).toBe(false);
      expect(h.access.hasCachedBattleSynergyHudRect).toBe(true);
      expect(phaserMockState.refreshCount).toBe(1);
    } finally {
      h.scene.dispose();
    }
  });

  it('cancels pending rAF handle on teardownResources(false) and dispose() with zero leaks or late callback execution', () => {
    // Sub-case A: teardownResources(false)
    const h1 = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      h1.access.redrawStage();
      h1.resetRectCounts();
      h1.env.scheduledRafIds.length = 0;
      h1.env.cancelledRafIds.length = 0;
      h1.env.capturedCallbacks.length = 0;

      h1.access.currentVm = {
        ...h1.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2')],
      };
      h1.access.syncHudPresentation();
      expect(h1.env.pendingRafs.size).toBe(1);
      const pendingId = h1.env.scheduledRafIds[0]!;
      const capturedCb = h1.env.capturedCallbacks[0]!;

      h1.access.teardownResources(false);

      expect(h1.env.cancelledRafIds).toContain(pendingId);
      expect(h1.env.pendingRafs.size).toBe(0);

      // Even if a stale callback fires late, it must be a complete no-op
      h1.resetRectCounts();
      expect(() => capturedCb(33.4)).not.toThrow();
      expect(h1.getRectCounts().total).toBe(0);
    } finally {
      h1.scene.dispose();
      h1.env.restore();
      activeEnv = null;
    }

    // Sub-case B: dispose()
    const h2 = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      h2.access.redrawStage();
      h2.resetRectCounts();
      h2.env.scheduledRafIds.length = 0;
      h2.env.cancelledRafIds.length = 0;
      h2.env.capturedCallbacks.length = 0;

      h2.access.currentVm = {
        ...h2.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2'), makeRelic('r3')],
      };
      h2.access.syncHudPresentation();
      expect(h2.env.pendingRafs.size).toBe(1);
      const pendingId = h2.env.scheduledRafIds[0]!;
      const capturedCb = h2.env.capturedCallbacks[0]!;

      h2.scene.dispose();

      expect(h2.env.cancelledRafIds).toContain(pendingId);
      expect(h2.env.pendingRafs.size).toBe(0);

      h2.resetRectCounts();
      expect(() => capturedCb(50.1)).not.toThrow();
      expect(h2.getRectCounts().total).toBe(0);
    } finally {
      h2.scene.dispose();
    }
  });

  it('degrades cleanly with zero throw when requestAnimationFrame/cancelAnimationFrame are missing, throwing, or synchronous', () => {
    const h = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      const setBoundsSpy = vi.spyOn(h.access.vfx, 'setRelicSynergyHudBounds');

      // Seed initial cache
      h.access.redrawStage();
      expect(h.access.hasCachedBattleSynergyHudRect).toBe(true);

      // 1. Missing requestAnimationFrame & cancelAnimationFrame -> synchronous fallback, zero throw
      h.env.setGlobalRaf(undefined, undefined);
      h.setHudRect(makeDomRect(900, 70, 340, 148));
      h.access.currentVm = {
        ...h.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2')],
      };
      h.resetRectCounts();
      expect(() => {
        h.access.syncHudPresentation();
        h.access.redrawStage();
      }).not.toThrow();
      expect(h.getRectCounts().hud).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 900,
        y: 70,
        width: 340,
        height: 148,
      });

      // 2. Throwing requestAnimationFrame -> synchronous fallback, zero throw
      h.env.setGlobalRaf(
        () => {
          throw new Error('stubbed rAF failure');
        },
        undefined,
      );
      h.setHudRect(makeDomRect(890, 74, 348, 152));
      h.access.currentVm = {
        ...h.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2'), makeRelic('r3')],
      };
      h.resetRectCounts();
      expect(() => {
        h.access.syncHudPresentation();
        h.access.redrawStage();
      }).not.toThrow();
      expect(h.getRectCounts().hud).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 890,
        y: 74,
        width: 348,
        height: 152,
      });

      // 3. Synchronous requestAnimationFrame -> does not wedge handle or recurse redrawStage
      let syncRafId = 0;
      h.env.setGlobalRaf(
        (cb: FrameRequestCallback) => {
          syncRafId += 1;
          cb(16.7 * syncRafId);
          return syncRafId;
        },
        undefined,
      );
      h.setHudRect(makeDomRect(876, 76, 352, 154));
      h.access.currentVm = {
        ...h.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2'), makeRelic('r3'), makeRelic('r4')],
      };
      h.resetRectCounts();
      expect(() => {
        h.access.syncHudPresentation();
        h.access.redrawStage();
      }).not.toThrow();
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 876,
        y: 76,
        width: 352,
        height: 154,
      });

      // 4. Async rAF with missing/throwing cancelAnimationFrame -> teardown/dispose never throws and late callback is ignored
      let lateCb: FrameRequestCallback | null = null;
      h.env.setGlobalRaf(
        (cb: FrameRequestCallback) => {
          lateCb = cb;
          return 77;
        },
        () => {
          throw new Error('stubbed cancelAnimationFrame failure');
        },
      );
      h.access.currentVm = {
        ...h.battleVm,
        relics: [makeRelic('r1')],
      };
      h.access.syncHudPresentation();
      expect(lateCb).not.toBeNull();
      expect(() => h.scene.dispose()).not.toThrow();

      h.resetRectCounts();
      expect(() => lateCb?.(100)).not.toThrow();
      expect(h.getRectCounts().total).toBe(0);
    } finally {
      h.scene.dispose();
    }
  });

  it('handles Object.create(ExploreScene.prototype) stubs cleanly with 0 cancelAnimationFrame(undefined), finite gen, handle 0 support, and missing vfx/battleEntrance/scratchSynergyHudRect', () => {
    const env = installEnv();
    const cancelledRawArgs: unknown[] = [];
    const queuedCallbacks = new Map<number, FrameRequestCallback>();
    let nextHandle = 0; // Start at 0 to prove numeric handle 0 is preserved & cancelled

    env.setGlobalRaf(
      (cb: FrameRequestCallback): number => {
        const id = nextHandle++;
        queuedCallbacks.set(id, cb);
        return id;
      },
      (id: number): void => {
        cancelledRawArgs.push(id);
        queuedCallbacks.delete(id);
      },
    );

    // Construct a bare prototype stub where NO class field initializers ran
    const stub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneTestAccess;
    expect(stub.battleSynergyHudBoundsRafId).toBeUndefined();
    expect(stub.battleSynergyHudBoundsRafGen).toBeUndefined();

    // 1. cancel / invalidate / direct resolve MUST NOT call cancelAnimationFrame(undefined) or produce NaN gen
    expect(() => stub.cancelBattleRelicSynergyHudBoundsRefresh()).not.toThrow();
    expect(cancelledRawArgs).toEqual([]);
    expect(Number.isFinite(stub.battleSynergyHudBoundsRafGen)).toBe(true);
    expect(stub.battleSynergyHudBoundsRafGen).toBe(1);

    expect(() => stub.invalidateSynergyHudBoundsCache(true)).not.toThrow();
    expect(cancelledRawArgs).toEqual([]);
    expect(Number.isFinite(stub.battleSynergyHudBoundsRafGen)).toBe(true);

    expect(() => stub.resolveBattleRelicSynergyHudBounds()).not.toThrow();
    expect(cancelledRawArgs).toEqual([]);

    // 2. Fresh prototype stub: scheduleBattleRelicSynergyHudBoundsRefresh() must NOT misinterpret undefined rafId as already-scheduled
    const stub2 = Object.create(ExploreScene.prototype) as unknown as ExploreSceneTestAccess & {
      uiContainer: FakeElement | null;
      game?: { canvas?: { getBoundingClientRect: () => DOMRect } | null };
    };
    stub2.sceneCreated = true;
    stub2.cleanedUp = false;
    stub2.battleSynergyHudBoundsDirty = true;

    let hudRectCalls = 0;
    const fakeHudEl = new FakeElement('div');
    fakeHudEl.setAttribute('data-relic-synergy-hud', 'active');
    fakeHudEl.getBoundingClientRect = () => {
      hudRectCalls += 1;
      return makeDomRect(904, 68, 328, 144);
    };
    const fakeContainer = new FakeElement('div');
    fakeContainer.querySelector = (sel: string) =>
      sel === '.nc-relic-synergy-hud' ? fakeHudEl : null;
    fakeContainer.appendChild(fakeHudEl);
    stub2.uiContainer = fakeContainer;
    stub2.game = {
      canvas: { getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720) },
    };

    // First schedule acquires handle 0 (and normalizes undefined gen -> finite 0)
    expect(stub2.scheduleBattleRelicSynergyHudBoundsRefresh()).toBe(true);
    expect(queuedCallbacks.size).toBe(1);
    expect(stub2.battleSynergyHudBoundsRafId).toBe(0);
    expect(Number.isFinite(stub2.battleSynergyHudBoundsRafGen)).toBe(true);

    // Second schedule coalesces on handle 0
    expect(stub2.scheduleBattleRelicSynergyHudBoundsRefresh()).toBe(true);
    expect(queuedCallbacks.size).toBe(1);

    // Flushing callback on bare stub (missing vfx, battleEntrance, scratchSynergyHudRect, currentVm) must NOT throw!
    const cb0 = queuedCallbacks.get(0)!;
    queuedCallbacks.delete(0);
    expect(() => cb0(16.7)).not.toThrow();
    expect(hudRectCalls).toBe(1);
    expect(stub2.battleSynergyHudBoundsDirty).toBe(false);
    expect(stub2.battleSynergyHudBoundsRafId).toBeNull();

    // 3. Re-schedule with handle 0 and cancel -> MUST call cancelAnimationFrame(0) (not skip 0!)
    nextHandle = 0;
    stub2.battleSynergyHudBoundsDirty = true;
    expect(stub2.scheduleBattleRelicSynergyHudBoundsRefresh()).toBe(true);
    expect(stub2.battleSynergyHudBoundsRafId).toBe(0);
    stub2.cancelBattleRelicSynergyHudBoundsRefresh();
    expect(cancelledRawArgs).toEqual([0]);
    expect(queuedCallbacks.size).toBe(0);
  });

  it('coalesces repeated syncEliteTrialOverlay() calls and same-frame redrawStage() into a single rAF with 0 sync getBoundingClientRect() calls', () => {
    const h = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      // Seed initial baseline measurement
      h.access.redrawStage();
      expect(h.access.hasCachedBattleSynergyHudRect).toBe(true);

      h.resetRectCounts();
      h.env.scheduledRafIds.length = 0;
      h.setHudRect(makeDomRect(872, 66, 368, 164));

      // Repeated syncEliteTrialOverlay() calls + same-frame redrawStage() must coalesce to 1 rAF and 0 sync reads
      h.access.syncEliteTrialOverlay();
      h.access.syncEliteTrialOverlay();
      h.access.syncEliteTrialOverlay();
      h.access.redrawStage();

      expect(h.getRectCounts().total).toBe(0);
      expect(h.env.scheduledRafIds.length).toBe(1);
      expect(h.env.pendingRafs.size).toBe(1);

      const setBoundsSpy = vi.spyOn(h.access.vfx, 'setRelicSynergyHudBounds');
      h.env.flushAllRafs();
      expect(h.getRectCounts().hud).toBe(1);
      expect(h.getRectCounts().canvas).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 872,
        y: 66,
        width: 368,
        height: 164,
      });
    } finally {
      h.scene.dispose();
    }
  });

  it('cancels pending synergy HUD bounds rAF handle on openBaseCampFromSettlement() and launchHubRun()', () => {
    // Sub-case A: openBaseCampFromSettlement()
    const h1 = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      h1.access.redrawStage();
      h1.resetRectCounts();
      h1.env.scheduledRafIds.length = 0;
      h1.env.cancelledRafIds.length = 0;
      h1.env.capturedCallbacks.length = 0;

      h1.access.currentVm = {
        ...h1.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2')],
      };
      h1.access.syncHudPresentation();
      expect(h1.env.pendingRafs.size).toBe(1);
      const pendingId = h1.env.scheduledRafIds[0]!;
      const capturedCb = h1.env.capturedCallbacks[0]!;

      h1.access.openBaseCampFromSettlement();

      expect(h1.env.cancelledRafIds).toContain(pendingId);
      expect(h1.access.battleSynergyHudBoundsRafId).toBeNull();
      expect(h1.env.pendingRafs.has(pendingId)).toBe(false);

      // Late invocation of stale callback must be a no-op
      h1.resetRectCounts();
      expect(() => capturedCb(33.4)).not.toThrow();
      expect(h1.getRectCounts().total).toBe(0);
    } finally {
      h1.scene.dispose();
      h1.env.restore();
      activeEnv = null;
    }

    // Sub-case B: launchHubRun()
    const h2 = createBattleSceneHarness({ stubHudUpdate: true });
    try {
      h2.access.redrawStage();
      h2.resetRectCounts();
      h2.env.scheduledRafIds.length = 0;
      h2.env.cancelledRafIds.length = 0;
      h2.env.capturedCallbacks.length = 0;

      h2.access.currentVm = {
        ...h2.battleVm,
        relics: [makeRelic('r1'), makeRelic('r2'), makeRelic('r3')],
      };
      h2.access.syncHudPresentation();
      expect(h2.env.pendingRafs.size).toBe(1);
      const pendingId = h2.env.scheduledRafIds[0]!;
      const capturedCb = h2.env.capturedCallbacks[0]!;

      h2.access.launchHubRun({ ensureMeta: false, seedOverride: 89012 });

      expect(h2.env.cancelledRafIds).toContain(pendingId);
      expect(h2.access.battleSynergyHudBoundsRafId).toBeNull();
      expect(h2.env.pendingRafs.has(pendingId)).toBe(false);

      h2.resetRectCounts();
      expect(() => capturedCb(50.1)).not.toThrow();
      expect(h2.getRectCounts().total).toBe(0);
    } finally {
      h2.scene.dispose();
    }
  });
});
