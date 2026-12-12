import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserLoopState = {
  running: false,
  canvas: null as { width: number; height: number; getBoundingClientRect: () => DOMRect } | null,
  nextStageCtx: null as CanvasRenderingContext2D | null,
  refreshCount: 0,
};

const tileMockState = {
  drawDungeonViewportCalls: 0,
};

vi.mock('../src/render/tiles', async () => {
  const actual = await vi.importActual<typeof import('../src/render/tiles')>('../src/render/tiles');
  return {
    ...actual,
    drawDungeonViewport: (
      ctx: CanvasRenderingContext2D,
      dungeon: Parameters<typeof actual.drawDungeonViewport>[1],
      width: number,
      height: number,
      elapsedSec?: number,
      options?: Parameters<typeof actual.drawDungeonViewport>[5],
    ) => {
      tileMockState.drawDungeonViewportCalls += 1;
      return actual.drawDungeonViewport(ctx, dungeon, width, height, elapsedSec, options);
    },
  };
});

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => {
          if (phaserLoopState.nextStageCtx === null) {
            return null;
          }
          const ctx = phaserLoopState.nextStageCtx;
          return {
            getContext: () => ctx,
            refresh: () => {
              phaserLoopState.refreshCount += 1;
            },
          };
        },
      };
      public readonly add = {
        image: () => ({
          setOrigin: () => ({ setDepth: () => ({ destroy: () => {} }) }),
          destroy: () => {},
        }),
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
        get canvas() {
          return phaserLoopState.canvas;
        },
        set canvas(
          val: { width: number; height: number; getBoundingClientRect: () => DOMRect } | null,
        ) {
          phaserLoopState.canvas = val;
        },
        get loop(): { readonly running: boolean } {
          return { running: phaserLoopState.running };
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
import { PALETTE, withAlpha } from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import { META_STORAGE_KEY, type MetaProgress } from '../src/save/storage';
import {
  ExploreScene,
  computeExploreAutoWalkPath,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Input,
  type RunState,
  type TileKind,
} from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, RelicSynergyBadgeView, RelicView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Canvas2D & Storage Harness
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

class FakeClassList {
  private readonly tokens = new Set<string>();
  public add(...items: string[]): void {
    for (const item of items) {
      if (item) this.tokens.add(item);
    }
  }
  public remove(...items: string[]): void {
    for (const item of items) {
      this.tokens.delete(item);
    }
  }
  public toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.tokens.add(token);
      return true;
    }
    if (force === false) {
      this.tokens.delete(token);
      return false;
    }
    if (this.tokens.has(token)) {
      this.tokens.delete(token);
      return false;
    }
    this.tokens.add(token);
    return true;
  }
  public contains(token: string): boolean {
    return this.tokens.has(token);
  }
  public toString(): string {
    return [...this.tokens].join(' ');
  }
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly drawImageSources: unknown[];
  readonly fillRectFills: string[];
  getSaveDepth(): number;
}

function createCanvasRecorder(options?: {
  readonly throwOnDrawImage?: (src: unknown) => boolean;
}): CanvasRecorder {
  const drawImageSources: unknown[] = [];
  const fillRectFills: string[] = [];
  let saveDepth = 0;
  let currentFillStyle: string | CanvasGradient | CanvasPattern = '#000000';

  const noop = (): void => {};
  const gradStub = { addColorStop: noop };

  const ctxObj: Record<string, unknown> = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    strokeStyle: '#000000',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    save: () => {
      saveDepth += 1;
    },
    restore: () => {
      saveDepth -= 1;
    },
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    clearRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    getLineDash: () => [],
    measureText: (t: string) => ({ width: Math.max(4, String(t ?? '').length * 7) }),
    createLinearGradient: () => gradStub,
    createRadialGradient: () => gradStub,
    createPattern: () => null,
    fillRect: () => {
      if (typeof currentFillStyle === 'string') {
        fillRectFills.push(currentFillStyle);
      }
    },
    drawImage: (src: unknown) => {
      if (options?.throwOnDrawImage?.(src) === true) {
        throw new Error('hostile drawImage');
      }
      drawImageSources.push(src);
    },
  };

  Object.defineProperty(ctxObj, 'fillStyle', {
    get: () => currentFillStyle,
    set: (v: string | CanvasGradient | CanvasPattern) => {
      currentFillStyle = v;
    },
    enumerable: true,
  });

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    drawImageSources,
    fillRectFills,
    getSaveDepth: () => saveDepth,
  };
}

class FakeElement {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public isConnected = true;
  public width = 0;
  public height = 0;
  public textContent = '';
  public title = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public rect: DOMRect = makeDomRect(0, 0, 0, 0);
  public canvasRec: CanvasRecorder | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(value: string) {
    for (const tok of this.classList.toString().split(/\s+/)) {
      if (tok) this.classList.remove(tok);
    }
    for (const tok of value.split(/\s+/)) {
      if (tok) this.classList.add(tok);
    }
  }

  public get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  public get lastElementChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }
  public set innerHTML(_v: string) {
    this.children.length = 0;
  }
  public appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  public append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') {
        this.appendChild(n);
      }
    }
  }
  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  public remove(): void {
    if (this.parentElement !== null) {
      this.parentElement.removeChild(this);
    }
  }
  public replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.children.length = 0;
    this.append(...nodes);
  }
  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const child of this.children) {
      if (child.contains(node)) return true;
    }
    return false;
  }
  public setAttribute(name: string, value: string): void {
    const s = String(value);
    this.attrs.set(name, s);
    if (name === 'class') this.className = s;
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
  public removeAttribute(name: string): void {
    this.attrs.delete(name);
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
  public getBoundingClientRect(): DOMRect {
    return this.rect;
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    if (this.canvasRec === null) {
      this.canvasRec = createCanvasRecorder();
    }
    return this.canvasRec.ctx;
  }
  public querySelector(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested !== null) return nested;
    }
    return null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    for (const child of this.children) {
      if (cls !== null && child.classList.contains(cls)) {
        out.push(child);
      }
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }
}

interface InstalledTestEnv {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly scheduledRafIds: number[];
  readonly storage: Map<string, string>;
  readonly setItemKeys: string[];
  flushAllRafs(nowMs?: number): number;
  setGlobalRaf(
    raf: ((cb: FrameRequestCallback) => number) | undefined,
    caf: ((id: number) => void) | undefined,
  ): void;
  restore(): void;
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'HTMLElement',
  'localStorage',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: InstalledTestEnv | null = null;

function installTestEnv(search = '?new=1&seed=11201'): InstalledTestEnv {
  activeEnv?.restore();

  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const createdCanvases: FakeElement[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const scheduledRafIds: number[] = [];
  let nextRafId = 1;

  const storage = new Map<string, string>();
  const setItemKeys: string[] = [];
  const fakeLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setItemKeys.push(k);
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  const defaultRaf = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    scheduledRafIds.push(id);
    pendingRafs.set(id, cb);
    return id;
  };
  const defaultCaf = (id: number): void => {
    pendingRafs.delete(id);
  };

  const docObj = {
    body: new FakeElement('body'),
    head: new FakeElement('head'),
    hidden: false,
    visibilityState: 'visible',
    activeElement: null as FakeElement | null,
    createElement: (tag: string): FakeElement => {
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

  const winObj: Record<string, unknown> = {
    location: { search },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: docObj,
    localStorage: fakeLocalStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: defaultRaf,
    cancelAnimationFrame: defaultCaf,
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

  setGlobal('window', winObj);
  setGlobal('document', docObj);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('localStorage', fakeLocalStorage);
  setGlobal('requestAnimationFrame', defaultRaf);
  setGlobal('cancelAnimationFrame', defaultCaf);

  const env: InstalledTestEnv = {
    host,
    createdCanvases,
    pendingRafs,
    scheduledRafIds,
    storage,
    setItemKeys,
    flushAllRafs: (nowMs = 16.7): number => {
      let ran = 0;
      const entries = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of entries) {
        ran += 1;
        cb(nowMs);
      }
      return ran;
    },
    setGlobalRaf: (raf, caf) => {
      setGlobal('requestAnimationFrame', raf);
      setGlobal('cancelAnimationFrame', caf);
      winObj['requestAnimationFrame'] = raf;
      winObj['cancelAnimationFrame'] = caf;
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
      phaserLoopState.running = false;
      phaserLoopState.canvas = null;
      phaserLoopState.nextStageCtx = null;
      phaserLoopState.refreshCount = 0;
      tileMockState.drawDungeonViewportCalls = 0;
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreSceneR112Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  uiContainer: FakeElement | null;
  hud: { update(vm: UiViewModel, opts?: unknown): void } | null;
  settlementOverlay: unknown;
  stageCtx: CanvasRenderingContext2D | null;
  stageDirty: boolean;
  readonly vfx: BattleVfxDirector;
  readonly battleEntrance: {
    isActive(): boolean;
    getSnapshot(): {
      readonly active: boolean;
      readonly phase: string;
      readonly renderScene: 'explore' | 'battle';
      readonly elapsedMs: number;
    };
  };
  battleSynergyHudBoundsDirty: boolean;
  hasResolvedBattleSynergyHudBounds: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  battleSynergyHudBoundsRafId: number | null;
  battleBackdropCanvas: FakeElement | null;
  battleBackdropKey: string;
  pendingBattleBackdropPrebake: boolean;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  dispatch(input: Input): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  syncHudPresentation(): void;
  redrawStage(): void;
  persistProgressAfterStep(prev: RunState, next: RunState, input: Input): void;
  flushSaveSilently(): void;
  getBackdropDungeonKey(width: number, height: number): string;
  bakeBattleBackdropCanvas(width: number, height: number, resetBreaker?: boolean): boolean;
  drawCachedBattleBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): boolean;
  renderSettlementStage(ctx: CanvasRenderingContext2D, vm: UiViewModel, width: number, height: number): void;
  releaseSettlementBackdropCanvas(): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function makeSynergy(tag: 'corrode' | 'seal', count: number, tier: 1 | 2): RelicSynergyBadgeView {
  return {
    tag,
    label: tag === 'corrode' ? '蚀印' : '刻印',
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

function positionPlayerAdjacentToFirstEncounter(state: RunState): {
  readonly positionedState: RunState;
  readonly triggerDir: Direction;
  readonly encounter: EncounterNode;
} {
  const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
  expect(targetEnc).toBeDefined();
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'right', dx: -1, dy: 0 },
    { dir: 'left', dx: 1, dy: 0 },
    { dir: 'down', dx: 0, dy: -1 },
    { dir: 'up', dx: 0, dy: 1 },
  ];
  for (const c of dirs) {
    const px = targetEnc!.pos.x + c.dx;
    const py = targetEnc!.pos.y + c.dy;
    if (
      px >= 0 &&
      py >= 0 &&
      px < state.dungeon.width &&
      py < state.dungeon.height &&
      state.dungeon.tiles[py * state.dungeon.width + px] === 'floor'
    ) {
      return {
        positionedState: {
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: { x: px, y: py },
          },
        },
        triggerDir: c.dir,
        encounter: targetEnc!,
      };
    }
  }
  throw new Error('Could not find walkable tile adjacent to unresolved encounter');
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// [R112-1a][P1] Cold-start 1F first-battle Write->Sync-Read FSL elimination
// =============================================================================

describe('[R112-1a][P1] getCachedBattleRelicSynergyHudBounds avoids cold-start Write->Sync-Read FSL under live rAF', () => {
  it('defers cold-cache measurement to post-layout rAF under live rAF (0 sync getBoundingClientRect after hud.update), while preserving sync fallback when non-live or rAF unavailable', () => {
    const env = installTestEnv('?new=1&seed=11211');
    const stageRec = createCanvasRecorder();
    phaserLoopState.nextStageCtx = stageRec.ctx;
    phaserLoopState.running = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR112Access;

    try {
      const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();
      const battleVm: UiViewModel = {
        ...previewBattleVm,
        phase: 'battle',
        relics: [makeRelic('r1')],
        relicSynergies: [makeSynergy('corrode', 2, 1)],
      };

      let hudRectCalls = 0;
      let canvasRectCalls = 0;
      const fakeHudEl = new FakeElement('div');
      fakeHudEl.getAttribute = (k: string) => (k === 'data-relic-synergy-hud' ? 'active' : null);
      fakeHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return makeDomRect(912, 64, 336, 148);
      };
      const instrumentedContainer = new FakeElement('div');
      instrumentedContainer.querySelector = (sel: string) =>
        sel === '.nc-relic-synergy-hud' ? fakeHudEl : null;
      instrumentedContainer.appendChild(fakeHudEl);

      access.uiContainer = instrumentedContainer;
      phaserLoopState.canvas = {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        getBoundingClientRect: () => {
          canvasRectCalls += 1;
          return makeDomRect(0, 0, 1280, 720);
        },
      };
      if (access.hud !== null) {
        vi.spyOn(access.hud, 'update').mockImplementation(() => {
          fakeHudEl.setAttribute('data-write-frame', '1');
        });
      }
      if (access.runState !== null) {
        access.runState = { ...access.runState, relicSynergyMode: true };
      }

      // Cold first-battle state: bounds have NEVER been resolved yet
      access.currentVm = battleVm;
      access.hasResolvedBattleSynergyHudBounds = false;
      access.hasCachedBattleSynergyHudRect = false;
      access.battleSynergyHudBoundsDirty = true;
      env.pendingRafs.clear();
      env.scheduledRafIds.length = 0;

      const setBoundsSpy = vi.spyOn(access.vfx, 'setRelicSynergyHudBounds');

      // Same-frame write -> render under live rAF MUST NOT invoke getBoundingClientRect() synchronously!
      access.syncHudPresentation();
      access.redrawStage();

      expect(
        hudRectCalls,
        'cold 1F battle frame under live rAF must perform 0 sync hud getBoundingClientRect() calls',
      ).toBe(0);
      expect(
        canvasRectCalls,
        'cold 1F battle frame under live rAF must perform 0 sync canvas getBoundingClientRect() calls',
      ).toBe(0);
      expect(access.hasResolvedBattleSynergyHudBounds).toBe(false);
      expect(env.pendingRafs.size).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(null);

      // Next rAF pure-read frame resolves once cleanly and pushes exact bounds to vfx
      env.flushAllRafs();
      expect(hudRectCalls).toBe(1);
      expect(canvasRectCalls).toBe(1);
      expect(access.hasResolvedBattleSynergyHudBounds).toBe(true);
      expect(access.battleSynergyHudBoundsDirty).toBe(false);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 912,
        y: 64,
        width: 336,
        height: 148,
      });

      // Fallback 1: Non-live headless environment (game.loop.running === false) keeps sync cold read
      phaserLoopState.running = false;
      access.hasResolvedBattleSynergyHudBounds = false;
      access.hasCachedBattleSynergyHudRect = false;
      access.battleSynergyHudBoundsDirty = true;
      hudRectCalls = 0;
      canvasRectCalls = 0;
      access.redrawStage();
      expect(hudRectCalls, 'headless non-live environment keeps sync cold fallback').toBe(1);
      expect(canvasRectCalls).toBe(1);
      expect(access.hasResolvedBattleSynergyHudBounds).toBe(true);

      // Fallback 2: Live rAF loop with missing requestAnimationFrame degrades safely to sync read
      phaserLoopState.running = true;
      env.setGlobalRaf(undefined, undefined);
      access.hasResolvedBattleSynergyHudBounds = false;
      access.hasCachedBattleSynergyHudRect = false;
      access.battleSynergyHudBoundsDirty = true;
      hudRectCalls = 0;
      canvasRectCalls = 0;
      access.redrawStage();
      expect(hudRectCalls, 'missing rAF falls back cleanly instead of stranding dirty flag').toBe(1);
      expect(access.hasResolvedBattleSynergyHudBounds).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R112-1b][P1] Slice pendingBattleBackdropPrebake out of sync dispatch hot path
// =============================================================================

describe('[R112-1b][P1] pendingBattleBackdropPrebake slices out of encounter-collision dispatch() under live rAF', () => {
  it('defers 1280x720 bakeBattleBackdropCanvas out of sync dispatch() during explore-half battleEntrance, bakes cleanly before wipe midpoint, and keeps headless sync path intact', () => {
    const env = installTestEnv('?new=1&seed=11212');
    const stageRec = createCanvasRecorder();
    phaserLoopState.nextStageCtx = stageRec.ctx;
    phaserLoopState.running = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR112Access;

    try {
      // Ensure battleBackdropCanvas backing is present (as after boot micro-stage 2) with stale key
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(access.battleBackdropCanvas).not.toBeNull();

      const { positionedState, triggerDir } = positionPlayerAdjacentToFirstEncounter(access.runState!);
      access.runState = positionedState;
      access.refreshViewModel();
      access.battleBackdropKey = '';

      const bakeSpy = vi.spyOn(access, 'bakeBattleBackdropCanvas');
      tileMockState.drawDungeonViewportCalls = 0;

      // 1. Live-rAF encounter collision dispatch(): MUST NOT bake 1280x720 backdrop synchronously!
      access.dispatch({ type: 'move', dir: triggerDir });

      expect(access.currentVm.phase).toBe('battle');
      expect(access.battleEntrance.isActive()).toBe(true);
      expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');
      expect(
        bakeSpy,
        'live-rAF dispatch() during explore-half entrance must not call bakeBattleBackdropCanvas synchronously',
      ).toHaveBeenCalledTimes(0);
      expect(
        tileMockState.drawDungeonViewportCalls,
        'live-rAF dispatch() must not run 1280x720 drawDungeonViewport synchronously',
      ).toBe(0);
      expect(access.pendingBattleBackdropPrebake).toBe(true);

      // 2. Advance explore-half entrance rAF frames -> bakes cleanly BEFORE wipe midpoint!
      let clockMs = 1000;
      let bakedBeforeWipe = false;
      for (let frame = 0; frame < 6; frame += 1) {
        clockMs += 16.67;
        access.update(clockMs, 16.67);
        if (access.battleBackdropKey !== '') {
          expect(access.battleEntrance.getSnapshot().renderScene).toBe('explore');
          bakedBeforeWipe = true;
          break;
        }
      }
      expect(bakedBeforeWipe, 'deferred backdrop prebake must finish during explore-half entrance ticks').toBe(
        true,
      );
      expect(access.pendingBattleBackdropPrebake).toBe(false);
      expect(access.battleBackdropKey).toBe(
        access.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height),
      );

      // 3. Wipe-midpoint battle render hits cache with 0 drawDungeonViewport calls!
      tileMockState.drawDungeonViewportCalls = 0;
      const battleRec = createCanvasRecorder();
      expect(access.drawCachedBattleBackdrop(battleRec.ctx, VIEWPORT.width, VIEWPORT.height)).toBe(true);
      expect(tileMockState.drawDungeonViewportCalls).toBe(0);

      // 4. Non-live headless mode keeps synchronous pre-bake inside dispatch()
      phaserLoopState.running = false;
      access.runState = positionedState;
      access.refreshViewModel();
      access.battleBackdropKey = '';
      bakeSpy.mockClear();
      tileMockState.drawDungeonViewportCalls = 0;

      access.dispatch({ type: 'move', dir: triggerDir });
      expect(access.currentVm.phase).toBe('battle');
      expect(bakeSpy).toHaveBeenCalledTimes(1);
      expect(access.pendingBattleBackdropPrebake).toBe(false);
      expect(access.battleBackdropKey).toBe(
        access.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height),
      );
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R112-1c][P1] Seen-only species sighting defers saveMetaProgress under live rAF
// =============================================================================

describe('[R112-1c][P1] non-terminal seen-only species codex update defers saveMetaProgress out of live-rAF dispatch', () => {
  it('updates metaProgress in memory immediately while deferring META_STORAGE_KEY disk write for seen-only changes under live rAF, and still flushes on debounce/teardown/critical writes', () => {
    vi.useFakeTimers();
    const env = installTestEnv('');
    phaserLoopState.running = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR112Access;

    try {
      expect(access.persistMeta).toBe(true);
      const base = access.runState!;
      const unseenSpecies = CONTENT_PACK.species.find(
        (sp) => (base.codex.entries[sp.id]?.seenCount ?? 0) === 0,
      );
      expect(unseenSpecies).toBeDefined();

      // Ensure metaProgress.bestFloor >= base.floor so floor isn't a critical meta delta
      if (access.metaProgress !== null && access.metaProgress.bestFloor < base.floor) {
        access.metaProgress = { ...access.metaProgress, bestFloor: base.floor };
      }

      const seenOnlyNext: RunState = {
        ...base,
        tick: base.tick + 1,
        codex: {
          ...base.codex,
          entries: {
            ...base.codex.entries,
            [unseenSpecies!.id]: {
              speciesId: unseenSpecies!.id,
              seenCount: 1,
              pactedCount: 0,
              discoveredAffixes: [],
            },
          },
        },
        lastEvents: [],
      };

      env.setItemKeys.length = 0;
      access.persistProgressAfterStep(base, seenOnlyNext, { type: 'move', dir: 'right' });

      // In-memory metaProgress is immediately updated, but META_STORAGE_KEY is NOT written synchronously!
      expect(access.metaProgress?.codex.entries[unseenSpecies!.id]?.seenCount).toBe(1);
      expect(
        env.setItemKeys.filter((k) => k === META_STORAGE_KEY).length,
        'live-rAF seen-only codex delta must defer synchronous META_STORAGE_KEY write',
      ).toBe(0);

      // Debounce timer flushes cleanly to META_STORAGE_KEY after 350ms
      vi.advanceTimersByTime(400);
      expect(
        env.setItemKeys.filter((k) => k === META_STORAGE_KEY).length,
        'debounced meta save must flush seen species to META_STORAGE_KEY',
      ).toBeGreaterThanOrEqual(1);

      // Critical codex change (new pact) STILL writes synchronously immediately even under live rAF!
      const pactNext: RunState = {
        ...seenOnlyNext,
        tick: seenOnlyNext.tick + 1,
        codex: {
          ...seenOnlyNext.codex,
          pactedSpeciesCount: seenOnlyNext.codex.pactedSpeciesCount + 1,
          entries: {
            ...seenOnlyNext.codex.entries,
            [unseenSpecies!.id]: {
              speciesId: unseenSpecies!.id,
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
        },
        lastEvents: [],
      };
      env.setItemKeys.length = 0;
      access.persistProgressAfterStep(seenOnlyNext, pactNext, { type: 'attempt_pact' });
      expect(
        env.setItemKeys.filter((k) => k === META_STORAGE_KEY).length,
        'pact codex delta must still write META_STORAGE_KEY synchronously',
      ).toBeGreaterThanOrEqual(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R112-2][P1] Settlement first frame avoids sync 1280x720 settlementBackdropCanvas alloc+redraw
// =============================================================================

describe('[R112-2][P1] renderSettlementStage reuses battleBackdropCanvas or draws directly without sync 1280x720 settlementBackdropCanvas allocation under live rAF', () => {
  it('reuses valid matching battleBackdropCanvas with 0 canvas allocs and 0 drawDungeonViewport calls, falls back to direct draw on trap death with 0 offscreen allocs, and survives hostile drawImage', () => {
    const env = installTestEnv('?new=1&seed=11221');
    phaserLoopState.running = true;

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as ExploreSceneR112Access;

    try {
      const settlementVeilFill = withAlpha(PALETTE.bgAbyss, 0.78);
      const settlementVm: UiViewModel = { ...access.currentVm, phase: 'gameover', battle: null };

      // (a) Battle -> Settlement: pre-baked matching battleBackdropCanvas is reused directly!
      expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
      const existingBattleBg = access.battleBackdropCanvas;
      expect(existingBattleBg).not.toBeNull();
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';

      const canvasCountBeforeBattleSettle = env.createdCanvases.length;
      tileMockState.drawDungeonViewportCalls = 0;
      const battleSettleRec = createCanvasRecorder();

      access.renderSettlementStage(battleSettleRec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);

      expect(
        env.createdCanvases.length - canvasCountBeforeBattleSettle,
        'battle->settlement must allocate 0 new canvases',
      ).toBe(0);
      expect(
        tileMockState.drawDungeonViewportCalls,
        'battle->settlement must run 0 drawDungeonViewport redraws when reusing battleBackdropCanvas',
      ).toBe(0);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(battleSettleRec.drawImageSources).toContain(existingBattleBg);
      expect(battleSettleRec.fillRectFills).toContain(settlementVeilFill);
      expect(battleSettleRec.getSaveDepth()).toBe(0);

      // (b) Explore trap death -> Settlement (no valid matching battleBackdropCanvas):
      //     draws directly onto ctx with 0 offscreen canvas allocation!
      access.battleBackdropKey = '';
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      const canvasCountBeforeTrapSettle = env.createdCanvases.length;
      tileMockState.drawDungeonViewportCalls = 0;
      const trapSettleRec = createCanvasRecorder();

      access.renderSettlementStage(trapSettleRec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height);

      expect(
        env.createdCanvases.length - canvasCountBeforeTrapSettle,
        'explore trap->settlement must allocate 0 offscreen settlement canvases',
      ).toBe(0);
      expect(tileMockState.drawDungeonViewportCalls).toBe(1);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(trapSettleRec.fillRectFills).toContain(settlementVeilFill);
      expect(trapSettleRec.getSaveDepth()).toBe(0);

      // (c) Hostile ctx.drawImage throwing on battleBackdropCanvas falls back cleanly with 0 offscreen allocs
      expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
      const canvasCountBeforeHostile = env.createdCanvases.length;
      tileMockState.drawDungeonViewportCalls = 0;
      const hostileRec = createCanvasRecorder({
        throwOnDrawImage: (src) => src === access.battleBackdropCanvas,
      });

      expect(() =>
        access.renderSettlementStage(hostileRec.ctx, settlementVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(env.createdCanvases.length - canvasCountBeforeHostile).toBe(0);
      expect(tileMockState.drawDungeonViewportCalls).toBe(1);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(hostileRec.fillRectFills).toContain(settlementVeilFill);
      expect(hostileRec.getSaveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// [R112-5][P2] computeExploreAutoWalkPath same-tile multi-encounter grace Math.min
// =============================================================================

describe('[R112-5][P2] computeExploreAutoWalkPath takes Math.min grace cap across overlapping encounters on the same tile', () => {
  function buildCorridorDungeon(encounters: readonly EncounterNode[]): DungeonFloor {
    // 7x3 straight corridor:
    //  y=0: #######
    //  y=1: #P...S#   P=(1,1), (2,1), (3,1), (4,1), S=(5,1)
    //  y=2: #######
    const width = 7;
    const height = 3;
    const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
    for (let x = 1; x <= 5; x += 1) {
      tiles[1 * width + x] = x === 5 ? 'stairs_down' : 'floor';
    }
    const explored = new Array<boolean>(width * height).fill(true);
    const visible = new Array<boolean>(width * height).fill(true);
    return {
      width,
      height,
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles,
      rooms: [{ id: 0, x: 1, y: 1, width: 5, height: 1, center: { x: 3, y: 1 }, kind: 'spawn' }],
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 5, y: 1 },
      encounters,
      shrines: [],
      visionRadius: 6,
      visible,
      explored,
    };
  }

  function makeGraceEncounter(id: string, x: number, y: number, grace?: number): EncounterNode {
    return {
      id,
      speciesId: 'echo_eave',
      pos: { x, y },
      tier: 'elite',
      aiState: 'idle',
      aggroRadius: 5,
      resolved: false,
      ...(grace !== undefined ? { disengageGraceSteps: grace } : {}),
    };
  }

  it('never lets a looser grace=3 encounter overwrite a stricter grace=2 encounter on the same tile at distance 2 regardless of encounter array order', () => {
    // Tile (3, 1) is at BFS step distance 2 from P=(1, 1).
    // grace=2 => maxStep = 1 (step 2 is BLOCKED); grace=3 => maxStep = 2 (step 2 would be allowed).
    // Strict min across both encounters MUST be maxStep = 1 -> path to (5, 1) MUST be 0 (unreachable) in BOTH orders!
    const strictThenLoose = buildCorridorDungeon([
      makeGraceEncounter('enc-strict', 3, 1, 2),
      makeGraceEncounter('enc-loose', 3, 1, 3),
    ]);
    const looseThenStrict = buildCorridorDungeon([
      makeGraceEncounter('enc-loose', 3, 1, 3),
      makeGraceEncounter('enc-strict', 3, 1, 2),
    ]);
    const outDirs = new Uint8Array(16);

    expect(
      computeExploreAutoWalkPath(strictThenLoose, 5, 1, outDirs),
      'order [grace=2, grace=3] must keep strict maxStep=1 and block distance-2 crossing',
    ).toBe(0);
    expect(
      computeExploreAutoWalkPath(looseThenStrict, 5, 1, outDirs),
      'order [grace=3, grace=2] must keep strict maxStep=1 and block distance-2 crossing',
    ).toBe(0);
  });

  it('still allows crossing when distance <= Math.min(grace - 1), and blocks when any co-located encounter has 0 grace', () => {
    // Tile (2, 1) is at distance 1 from P=(1, 1): Math.min(2 - 1, 3 - 1) = 1 -> allowed (4 steps right)!
    const passableBothOrders = [
      buildCorridorDungeon([
        makeGraceEncounter('enc-strict', 2, 1, 2),
        makeGraceEncounter('enc-loose', 2, 1, 3),
      ]),
      buildCorridorDungeon([
        makeGraceEncounter('enc-loose', 2, 1, 3),
        makeGraceEncounter('enc-strict', 2, 1, 2),
      ]),
    ];
    for (const d of passableBothOrders) {
      const outDirs = new Uint8Array(16);
      const len = computeExploreAutoWalkPath(d, 5, 1, outDirs);
      expect(len).toBe(4);
      expect(Array.from(outDirs.slice(0, len))).toEqual([3, 3, 3, 3]);
    }

    // Co-located grace=0 + grace=3 at distance 1 MUST be blocked in both orders!
    const zeroAndLoose = [
      buildCorridorDungeon([
        makeGraceEncounter('enc-zero', 2, 1),
        makeGraceEncounter('enc-loose', 2, 1, 3),
      ]),
      buildCorridorDungeon([
        makeGraceEncounter('enc-loose', 2, 1, 3),
        makeGraceEncounter('enc-zero', 2, 1),
      ]),
    ];
    for (const d of zeroAndLoose) {
      const outDirs = new Uint8Array(16);
      expect(computeExploreAutoWalkPath(d, 5, 1, outDirs)).toBe(0);
    }
  });
});
