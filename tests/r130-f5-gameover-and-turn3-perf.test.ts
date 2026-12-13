import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser + Spyable prewarmCreatureRenderer
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const phaserMockState: {
  nextStageCtx: CanvasRenderingContext2D | null;
  refreshCount: number;
  loopRunning: boolean;
  canvas: { width: number; height: number; getBoundingClientRect: () => DOMRect; parentElement?: unknown } | null;
} = {
  nextStageCtx: null,
  refreshCount: 0,
  loopRunning: true,
  canvas: null,
};

const prewarmSpyState: {
  calls: Array<{
    specs: ReadonlyArray<{
      speciesId: string;
      clan: string;
      element: string;
      facing?: string;
      isBoss?: boolean;
    }>;
    sizes: readonly number[];
  }>;
} = {
  calls: [],
};

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    prewarmCreatureRenderer: (
      specs: Parameters<typeof actual.prewarmCreatureRenderer>[0],
      sizes?: Parameters<typeof actual.prewarmCreatureRenderer>[1],
      targetCtx?: Parameters<typeof actual.prewarmCreatureRenderer>[2],
    ) => {
      prewarmSpyState.calls.push({
        specs: specs.map((s) => ({
          speciesId: s.speciesId,
          clan: s.clan,
          element: s.element,
          ...(s.facing !== undefined ? { facing: s.facing } : {}),
          ...(s.isBoss !== undefined ? { isBoss: s.isBoss } : {}),
        })),
        sizes: sizes ? [...sizes] : [64],
      });
      return actual.prewarmCreatureRenderer(specs, sizes, targetCtx);
    },
  };
});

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
      public readonly game = {
        get canvas() {
          return phaserMockState.canvas;
        },
        set canvas(val) {
          phaserMockState.canvas = val;
        },
        loop: {
          get running() {
            return phaserMockState.loopRunning;
          },
          set running(val: boolean) {
            phaserMockState.loopRunning = val;
          },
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
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches, type CreatureRenderSpec } from '../src/render/creatures';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  ONBOARDING_FUNNEL_STORAGE_KEY,
  loadOnboardingFunnel,
} from '../src/save/onboardingFunnel';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
} from '../src/save/storage';
import * as storageModule from '../src/save/storage';
import { getBossArchetypeSpec } from '../src/sim/boss';
import { createRun, type Input, type RunState } from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Headless DOM, Canvas2D, rAF & Storage Test Harness
// =============================================================================

function makeDomRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({ x, y, width, height }),
  } as DOMRect;
}

function createMockCanvas2D(): CanvasRenderingContext2D {
  let currentFont = '600 12px monospace';
  let currentAlpha = 1;
  const noop = () => {};
  const grad = { addColorStop: noop } as unknown as CanvasGradient;
  return {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    transform: noop,
    setTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) as DOMMatrix,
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
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    setLineDash: noop,
    getLineDash: () => [],
    measureText: (text: string) => ({ width: String(text).length * 7.2 }) as TextMetrics,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  } as unknown as CanvasRenderingContext2D;
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  public add(...names: string[]): void {
    for (const n of names) {
      if (n) this.tokens.add(n);
    }
  }
  public remove(...names: string[]): void {
    for (const n of names) {
      this.tokens.delete(n);
    }
  }
  public toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(name)) {
        this.tokens.delete(name);
        return false;
      }
      this.tokens.add(name);
      return true;
    }
    if (force) {
      this.tokens.add(name);
      return true;
    }
    this.tokens.delete(name);
    return false;
  }
  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
  public toString(): string {
    return [...this.tokens].join(' ');
  }
  public setFromString(value: string): void {
    this.tokens.clear();
    for (const part of value.split(/\s+/)) {
      if (part) this.tokens.add(part);
    }
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public isConnected = true;
  public hidden = false;
  public disabled = false;
  public value = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      this.style[k] = v;
    }) as unknown as string,
    removeProperty: ((k: string) => {
      delete this.style[k];
    }) as unknown as string,
  };
  public readonly dataset: Record<string, string> = {};
  public readonly classList = new FakeClassList();
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private _textContent = '';
  private ctx2d: CanvasRenderingContext2D | null = null;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(value: string) {
    this.classList.setFromString(value);
  }
  public get textContent(): string {
    return this._textContent;
  }
  public set textContent(value: string) {
    this._textContent = value ?? '';
    if (this._textContent === '') {
      this.children.length = 0;
    }
  }
  public get innerHTML(): string {
    return '';
  }
  public set innerHTML(_v: string) {
    this.children.length = 0;
  }
  public appendChild(child: FakeElement): FakeElement {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }
  public append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n !== 'string') this.appendChild(n);
    }
  }
  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    child.isConnected = false;
    return child;
  }
  public remove(): void {
    this.parentElement?.removeChild(this);
  }
  public replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    this.append(...nodes);
  }
  public contains(node: FakeElement | null): boolean {
    if (node === null) return false;
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'class') this.className = String(value);
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  public hasAttribute(name: string): boolean {
    return this.attrs.has(name);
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
    return makeDomRect(0, 0, 0, 0);
  }
  public getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') return null;
    if (this.ctx2d === null) {
      this.ctx2d = createMockCanvas2D();
    }
    return this.ctx2d;
  }
  public querySelector(selector: string): FakeElement | null {
    const all = this.querySelectorAll(selector);
    return all[0] ?? null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    const walk = (el: FakeElement): void => {
      for (const c of el.children) {
        if (cls !== null) {
          if (c.classList.contains(cls)) out.push(c);
        } else if (c.tagName.toLowerCase() === selector.toLowerCase()) {
          out.push(c);
        }
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storageMap: Map<string, string>;
  readonly setItemCalls: Array<{ key: string; value: string }>;
  readonly removeItemCalls: string[];
  readonly throwOnSetKeys: Set<string>;
  readonly throwOnRemoveKeys: Set<string>;
  readonly pendingRafs: Map<number, (ts: number) => void>;
  readonly cancelledRafIds: number[];
  readonly createdCanvases: FakeElement[];
  emitWindowEvent(type: string): void;
  flushAllRafs(): number;
  restore(): void;
}

let activeEnv: InstalledEnv | null = null;

function installTestEnv(search = '?new=1&seed=13001'): InstalledEnv {
  activeEnv?.restore();
  prewarmSpyState.calls.length = 0;

  const GLOBAL_KEYS = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLCanvasElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const setGlobal = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, {
      value: v,
      configurable: true,
      writable: true,
    });
  };

  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);
  const createdCanvases: FakeElement[] = [];

  const storageMap = new Map<string, string>();
  const setItemCalls: Array<{ key: string; value: string }> = [];
  const removeItemCalls: string[] = [];
  const throwOnSetKeys = new Set<string>();
  const throwOnRemoveKeys = new Set<string>();

  const storage: Storage = {
    get length() {
      return storageMap.size;
    },
    clear: () => {
      storageMap.clear();
    },
    getItem: (key: string) => storageMap.get(key) ?? null,
    key: (idx: number) => [...storageMap.keys()][idx] ?? null,
    setItem: (key: string, value: string) => {
      setItemCalls.push({ key, value: String(value) });
      if (throwOnSetKeys.has(key)) {
        const err = new Error(`QuotaExceededError on ${key}`);
        err.name = 'QuotaExceededError';
        throw err;
      }
      storageMap.set(key, String(value));
    },
    removeItem: (key: string) => {
      removeItemCalls.push(key);
      if (throwOnRemoveKeys.has(key)) {
        throw new Error(`Injected removeItem failure on ${key}`);
      }
      storageMap.delete(key);
    },
  };

  let nextRafId = 1;
  const pendingRafs = new Map<number, (ts: number) => void>();
  const cancelledRafIds: number[] = [];
  const rafImpl = (cb: (ts: number) => void): number => {
    const id = nextRafId;
    nextRafId += 1;
    pendingRafs.set(id, cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    cancelledRafIds.push(id);
    pendingRafs.delete(id);
  };

  const winListeners = new Map<string, Set<() => void>>();
  const winObj: Record<string, unknown> = {
    location: { search, href: `http://127.0.0.1/${search}` },
    localStorage: storage,
    devicePixelRatio: 1,
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    requestAnimationFrame: rafImpl,
    cancelAnimationFrame: cafImpl,
    addEventListener: (type: string, fn: () => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  const fakeDoc = {
    body,
    hidden: false,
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

  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('document', fakeDoc);
  setGlobal('window', winObj);
  setGlobal('localStorage', storage);
  setGlobal('requestAnimationFrame', rafImpl);
  setGlobal('cancelAnimationFrame', cafImpl);

  const flushAllRafs = (): number => {
    let total = 0;
    let guard = 0;
    while (pendingRafs.size > 0 && guard < 20) {
      guard += 1;
      const entries = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of entries) {
        total += 1;
        cb(16.67 * total);
      }
    }
    return total;
  };

  const env: InstalledEnv = {
    host,
    storageMap,
    setItemCalls,
    removeItemCalls,
    throwOnSetKeys,
    throwOnRemoveKeys,
    pendingRafs,
    cancelledRafIds,
    createdCanvases,
    emitWindowEvent: (type: string) => {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn();
      }
    },
    flushAllRafs,
    restore: () => {
      for (const k of GLOBAL_KEYS) {
        const desc = saved.get(k);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, k);
        } else {
          Object.defineProperty(globalThis, k, desc);
        }
      }
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreSceneR130Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  metaProgress: MetaProgress | null;
  isPreview: boolean;
  persistRun: boolean;
  persistMeta: boolean;
  stageDirty: boolean;
  sceneCreated: boolean;
  cleanedUp: boolean;
  baseCampOpen: boolean;
  pendingGpuWarmupStage: number;
  deferredWarmupPauseFrames: number;
  pendingFloorPrewarmSpecs: CreatureRenderSpec[];
  pendingFloorPrewarmIndex: number;
  prewarmedStageCreatureKeys: Set<string>;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  battleSurfacePrewarmAttempted: boolean;
  lastFlushedBattleCombatantSig: string;
  stageCtx: CanvasRenderingContext2D | null;
  uiContainer: FakeElement | null;
  cachedSynergyHudInBattle: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  hasResolvedBattleSynergyHudBounds: boolean;
  battleSynergyHudBoundsDirty: boolean;
  battleSynergyHudBoundsRafId: number | null;
  pendingExploreSynergyHudMeasure: boolean;
  synergyOverflowWatchFrames: number;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  runSaveDirty: boolean;
  runSaveFailed: boolean;
  metaSaveDirty: boolean;
  metaSaveFailed: boolean;
  saveWriteFailed: boolean;
  saveNotice: { readonly tone: string; readonly text: string } | null;
  refreshViewModel(): void;
  syncHudPresentation(battleHudAlphaOverride?: number): void;
  syncEliteTrialOverlay(): void;
  redrawStage(): void;
  update(time: number, delta: number): void;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  observeFunnelStep(
    prevState: RunState,
    nextState: RunState,
    input: Input,
    deathCauseName?: string | null,
  ): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  flushPendingPrewarmForBattle(state: RunState): void;
  scheduleBattleRelicSynergyHudBoundsRefresh(): boolean;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function bootScene(loopRunning = true, search = '?new=1&seed=13001'): {
  env: InstalledEnv;
  scene: ExploreScene;
  access: ExploreSceneR130Access;
} {
  const env = installTestEnv(search);
  phaserMockState.loopRunning = loopRunning;
  phaserMockState.nextStageCtx = createMockCanvas2D();
  phaserMockState.canvas = {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    getBoundingClientRect: () => makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height),
    parentElement: env.host,
  };
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  });
  scene.create();
  const access = scene as unknown as ExploreSceneR130Access;
  return { env, scene, access };
}

function buildSyntheticBossBattleRun(
  archetypeId: 'f5_warden_brazier' | 'f5_abyss_fume',
): RunState {
  const base = createRun(13099, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const spec = getBossArchetypeSpec(archetypeId)!;
  const leadSpeciesId = spec.leadSpeciesIds[0]!;
  const encounterId = spec.encounterIds[0]!;
  const bossSpecies = CONTENT_PACK.species.find((s) => s.id === leadSpeciesId)!;
  const bossUid = `boss_${archetypeId}_0`;
  return {
    ...base,
    floor: 5,
    phase: 'battle',
    battle: {
      encounterId,
      isBoss: true,
      turn: 1,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: bossUid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 2500,
        breakdown: {
          baseBp: 2500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: null,
        conditionMet: false,
      },
      awaitingAction: 'player',
      enemies: [
        {
          uid: bossUid,
          speciesId: bossSpecies.id,
          clan: bossSpecies.clan,
          element: bossSpecies.element,
          level: 5,
          hp: 260,
          maxHp: 260,
          atk: 24,
          def: 14,
          spd: 12,
          shield: 20,
          charge: 0,
          maxCharge: 3,
          weakness: 0,
          hostility: 0,
          affixes: [],
          statuses: [],
          skillIds: [...bossSpecies.skillIds],
          row: 'front',
        },
      ],
      bossState: {
        bossUid,
        archetypeId,
        phase: 1,
        maxPhases: spec.maxPhases,
        phaseThresholdsBp: [...spec.phaseThresholdsBp],
        charge: null,
        turnsSinceCharge: 0,
        summonCount: 0,
      },
      enemyAdvantageHitsByUid: {},
      brokenEnemyUids: [],
      hostilityReliefByUid: {},
      triggeredOnceKeys: [],
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  disposeCreatureCaches();
  activeEnv?.restore();
  activeEnv = null;
  phaserMockState.nextStageCtx = null;
  phaserMockState.canvas = null;
  phaserMockState.loopRunning = true;
});

// =============================================================================
// 1. Skip Wasted Post-Battle Synergy getBoundingClientRect rAF on gameover/victory
// =============================================================================

describe('R130-1: zero synergy-bounds rAF or getBoundingClientRect on gameover/victory', () => {
  it('clears synergy bounds state, cancels queued synergy rAF, and executes 0 getBoundingClientRect calls on battle->gameover & battle->victory', () => {
    for (const terminalPhase of ['gameover', 'victory'] as const) {
      const { env, scene, access } = bootScene(true);
      try {
        let rectCalls = 0;
        const fakeHudEl = new FakeElement('div');
        fakeHudEl.className = 'nc-relic-synergy-hud';
        fakeHudEl.setAttribute('data-relic-synergy-hud', 'active');
        fakeHudEl.getBoundingClientRect = () => {
          rectCalls += 1;
          return makeDomRect(900, 64, 320, 120);
        };
        const fakePanelEl = new FakeElement('section');
        fakePanelEl.className = 'nc-relic-panel';
        fakePanelEl.getBoundingClientRect = () => {
          rectCalls += 1;
          return makeDomRect(20, 600, 320, 60);
        };
        env.host.appendChild(fakeHudEl);
        env.host.appendChild(fakePanelEl);

        // Seed active battle synergy HUD state + an already-queued synergy bounds rAF
        access.cachedSynergyHudInBattle = true;
        access.hasResolvedBattleSynergyHudBounds = true;
        access.battleSynergyHudBoundsDirty = true;
        access.battleOutroView = null;
        access.scheduleBattleRelicSynergyHudBoundsRefresh();
        expect(access.battleSynergyHudBoundsRafId).not.toBeNull();

        env.pendingRafs.clear();
        rectCalls = 0;

        const scheduleSpy = vi.spyOn(access, 'scheduleBattleRelicSynergyHudBoundsRefresh');
        const baseVm = createPreviewViewModelSource('battle').getSnapshot();
        const terminalVm: UiViewModel = {
          ...baseVm,
          phase: terminalPhase,
          battle: null,
        };
        access.currentVm = terminalVm;
        access.syncHudPresentation();
        access.syncEliteTrialOverlay();

        expect(access.cachedSynergyHudInBattle).toBe(false);
        expect(access.battleSynergyHudBoundsDirty).toBe(false);
        expect(access.battleSynergyHudBoundsRafId).toBeNull();
        expect(access.pendingExploreSynergyHudMeasure).toBe(false);
        expect(access.synergyOverflowWatchFrames).toBe(0);
        expect(
          scheduleSpy,
          `${terminalPhase} syncHudPresentation/syncEliteTrialOverlay must NOT call scheduleBattleRelicSynergyHudBoundsRefresh()`,
        ).toHaveBeenCalledTimes(0);

        env.flushAllRafs();
        expect(
          rectCalls,
          `${terminalPhase} must perform 0 getBoundingClientRect() reads`,
        ).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });
});

// =============================================================================
// 2. Single localStorage.removeItem(RUN_STORAGE_KEY) on Terminal Settlement
//    + Deferred Onboarding Funnel Persistence on Live rAF
// =============================================================================

describe('R130-2: single removeItem(RUN_STORAGE_KEY) on terminal meta commit & live-rAF deferred funnel write', () => {
  it('calls removeItem(RUN_STORAGE_KEY) strictly ONCE when persistMeta=true & persistRun=true succeed on terminal transition', () => {
    const { env, scene, access } = bootScene(true);
    try {
      const meta = createDefaultMetaProgress(CONTENT_PACK);
      saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK });
      const prevRun = createRun(13099, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(prevRun).ok).toBe(true);
      expect(env.storageMap.has(RUN_STORAGE_KEY)).toBe(true);

      access.isPreview = false;
      access.persistRun = true;
      access.persistMeta = true;
      access.metaProgress = meta;
      access.runState = prevRun;

      const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
      access.runState = terminalRun;

      env.removeItemCalls.length = 0;
      env.setItemCalls.length = 0;

      access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

      const runRemoves = env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY);
      expect(
        runRemoves.length,
        'terminal transition with persistMeta=true must execute strictly 1 removeItem(RUN_STORAGE_KEY), not 2',
      ).toBe(1);
      expect(env.storageMap.has(RUN_STORAGE_KEY)).toBe(false);
      expect(env.storageMap.has(META_STORAGE_KEY)).toBe(true);
      expect(access.runSaveFailed).toBe(false);
      expect(access.metaSaveFailed).toBe(false);
      expect(access.saveWriteFailed).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('clears RUN_STORAGE_KEY via fallback when meta commit fails without clearing, handles quota retry cleanly, and propagates removeItem failure', () => {
    // Sub-case A: meta setItem throws QuotaExceededError -> commitSettledRunToStorage clears RUN_STORAGE_KEY once during retry
    {
      const { env, scene, access } = bootScene(true);
      try {
        const meta = createDefaultMetaProgress(CONTENT_PACK);
        const prevRun = createRun(13098, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(prevRun).ok).toBe(true);

        access.isPreview = false;
        access.persistRun = true;
        access.persistMeta = true;
        access.metaProgress = meta;

        const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
        access.runState = terminalRun;

        env.throwOnSetKeys.add(META_STORAGE_KEY);
        env.removeItemCalls.length = 0;

        access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

        const runRemoves = env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY);
        expect(runRemoves.length).toBe(1);
        expect(env.storageMap.has(RUN_STORAGE_KEY)).toBe(false);
        expect(access.metaSaveFailed).toBe(true);
        expect(access.runSaveFailed).toBe(false);
        expect(access.saveWriteFailed).toBe(true);
      } finally {
        scene.dispose();
      }
    }

    // Sub-case B: meta setItem succeeds, but removeItem(RUN_STORAGE_KEY) throws -> strictly 1 attempt & saveWriteFailed=true
    {
      const { env, scene, access } = bootScene(true);
      try {
        const meta = createDefaultMetaProgress(CONTENT_PACK);
        const prevRun = createRun(13098, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(prevRun).ok).toBe(true);

        access.isPreview = false;
        access.persistRun = true;
        access.persistMeta = true;
        access.metaProgress = meta;

        const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
        access.runState = terminalRun;

        env.throwOnRemoveKeys.add(RUN_STORAGE_KEY);
        env.removeItemCalls.length = 0;

        access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

        const runRemoves = env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY);
        expect(runRemoves.length).toBe(1);
        expect(access.runSaveDirty).toBe(true);
        expect(access.runSaveFailed).toBe(true);
        expect(access.saveWriteFailed).toBe(true);
        expect(access.saveNotice?.tone).toBe('warn');
      } finally {
        scene.dispose();
      }
    }

    // Sub-case C: commitSettledRunToStorage fails with non-quota reason (no internal clear) -> fallback tryClearRunSave clears RUN_STORAGE_KEY!
    {
      const { env, scene, access } = bootScene(true);
      try {
        const meta = createDefaultMetaProgress(CONTENT_PACK);
        const prevRun = createRun(13098, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        expect(saveRunState(prevRun).ok).toBe(true);

        access.isPreview = false;
        access.persistRun = true;
        access.persistMeta = true;
        access.metaProgress = meta;

        const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
        access.runState = terminalRun;

        const commitSpy = vi.spyOn(storageModule, 'commitSettledRunToStorage').mockReturnValue({
          meta,
          metaWrite: { ok: false, reason: 'invalid_meta_fields' },
        });
        env.removeItemCalls.length = 0;

        access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

        expect(commitSpy).toHaveBeenCalledTimes(1);
        const runRemoves = env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY);
        expect(
          runRemoves.length,
          'fallback tryClearRunSave must still clear RUN_STORAGE_KEY when meta commit fails without removing it',
        ).toBe(1);
        expect(env.storageMap.has(RUN_STORAGE_KEY)).toBe(false);
        expect(access.runSaveFailed).toBe(false);
        expect(access.metaSaveFailed).toBe(true);
        expect(access.saveWriteFailed).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });

  it('defers optional saveOnboardingFunnel off hot live-rAF gameover ticks (flushing on timer/pagehide/teardown) while keeping headless writes immediate', () => {
    vi.useFakeTimers();
    // Live rAF: defers localStorage.setItem(ONBOARDING_FUNNEL_STORAGE_KEY) off hot tick, keeps in-memory state immediate
    {
      const { env, scene, access } = bootScene(true, '');
      try {
        vi.advanceTimersByTime(300);
        const prevRun = buildSyntheticBossBattleRun('f5_warden_brazier');
        const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
        env.setItemCalls.length = 0;

        access.observeFunnelStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 }, '烬炉守卫');

        const syncFunnelWrites = env.setItemCalls.filter(
          (c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY,
        );
        expect(
          syncFunnelWrites.length,
          'live rAF gameover tick must NOT synchronously write onboarding funnel to localStorage',
        ).toBe(0);
        // In-memory state is immediately updated
        expect(scene.getOnboardingFunnelState()?.milestones.first_run_ended).toBeDefined();

        // Timer flush persists cleanly to localStorage
        vi.advanceTimersByTime(250);
        const flushedFunnelWrites = env.setItemCalls.filter(
          (c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY,
        );
        expect(flushedFunnelWrites.length).toBe(1);
        expect(loadOnboardingFunnel()?.milestones.first_run_ended).toBeDefined();
      } finally {
        scene.dispose();
      }
    }

    // Live rAF pagehide flushes pending deferred funnel write immediately before tab unload
    {
      const { env, scene, access } = bootScene(true, '');
      try {
        vi.advanceTimersByTime(300);
        const prevRun = buildSyntheticBossBattleRun('f5_warden_brazier');
        const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
        env.setItemCalls.length = 0;

        access.observeFunnelStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 }, '烬炉守卫');
        expect(
          env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY).length,
        ).toBe(0);

        env.emitWindowEvent('pagehide');
        expect(
          env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY).length,
        ).toBe(1);
      } finally {
        scene.dispose();
      }
    }

    // Headless (non-live rAF): preserves immediate synchronous persistence
    {
      const { env, scene, access } = bootScene(false, '');
      try {
        const prevRun = buildSyntheticBossBattleRun('f5_warden_brazier');
        const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
        env.setItemCalls.length = 0;

        access.observeFunnelStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 }, '烬炉守卫');
        expect(
          env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY).length,
        ).toBe(1);
      } finally {
        scene.dispose();
      }
    }
  });
});

// =============================================================================
// 3. Companion F5 Boss Turn-3 Relief: Deferred Boss Phase 2/3 Shifted Elements & Summons
// =============================================================================

describe('R130-3: deferred F5 Boss Phase 2/3 shifted elements & summon prewarm eliminates Turn-3 sync burst', () => {
  it('queues dynamic Boss Phase 2/3 shifted elements & summons on Boss entry, drains incrementally on idle battle ticks, and incurs 0 sync prewarmCreatureRenderer calls on Turn-3 shift+summon', () => {
    for (const archetypeId of ['f5_warden_brazier', 'f5_abyss_fume'] as const) {
      const { env, scene, access } = bootScene(true);
      try {
        const spec = getBossArchetypeSpec(archetypeId)!;
        const bossRunP1 = buildSyntheticBossBattleRun(archetypeId);

        // Start completely cold for Phase 2/3 variants
        access.pendingGpuWarmupStage = 0;
        access.pendingFloorPrewarmSpecs = [];
        access.pendingFloorPrewarmIndex = 0;
        access.deferredWarmupPauseFrames = 0;
        access.prewarmedStageCreatureKeys.clear();
        access.railSpriteCache.clear();
        prewarmSpyState.calls.length = 0;

        access.runState = bossRunP1;
        access.refreshViewModel();
        access.flushPendingPrewarmForBattle(bossRunP1);

        // Expected upcoming shifted elements & summons read dynamically from BOSS_ARCHETYPE_REGISTRY
        const expectedShifts = spec.phaseTransitions
          .map((t) => t.shiftElementTo)
          .filter((el): el is NonNullable<typeof el> => typeof el === 'string');
        const expectedSummons = spec.phaseTransitions
          .map((t) => t.summon?.speciesId)
          .filter((id): id is string => typeof id === 'string');

        expect(expectedShifts.length).toBeGreaterThan(0);
        expect(expectedSummons.length).toBeGreaterThan(0);

        const queuedUpcoming = access.pendingFloorPrewarmSpecs.slice(
          access.pendingFloorPrewarmIndex,
        );
        expect(
          queuedUpcoming.length,
          `${archetypeId}: Boss entry must queue upcoming Phase 2/3 shifted elements & summons into deferred idle prewarm`,
        ).toBeGreaterThan(0);

        for (const shiftEl of expectedShifts) {
          expect(
            queuedUpcoming.some((s) => s.isBoss === true && s.element === shiftEl),
            `${archetypeId}: must queue shifted boss element ${shiftEl}`,
          ).toBe(true);
        }
        for (const summonId of expectedSummons) {
          expect(
            queuedUpcoming.some((s) => s.speciesId === summonId && s.isBoss === false),
            `${archetypeId}: must queue boss summon ${summonId}`,
          ).toBe(true);
        }

        // Drain deferred prewarm across idle battle frames
        let guard = 0;
        let ts = 3000;
        while (access.pendingFloorPrewarmIndex < access.pendingFloorPrewarmSpecs.length && guard < 20) {
          guard += 1;
          ts += 16.67;
          access.stageDirty = false;
          access.deferredWarmupPauseFrames = 0;
          access.update(ts, 16.67);
        }
        expect(access.pendingFloorPrewarmSpecs.length).toBe(0);

        // Simulate Turn 3: Boss shifts element + summons add!
        const firstShiftEl = expectedShifts[0]!;
        const firstSummonId = expectedSummons[0]!;
        const summonSpecies = CONTENT_PACK.species.find((s) => s.id === firstSummonId)!;
        const bossP1Enemy = bossRunP1.battle!.enemies[0]!;
        const bossRunTurn3: RunState = {
          ...bossRunP1,
          tick: bossRunP1.tick + 2,
          battle: {
            ...bossRunP1.battle!,
            turn: 3,
            enemies: [
              { ...bossP1Enemy, element: firstShiftEl },
              {
                uid: `summon_${firstSummonId}_1`,
                speciesId: summonSpecies.id,
                clan: summonSpecies.clan,
                element: summonSpecies.element,
                level: 5,
                hp: 80,
                maxHp: 80,
                atk: 16,
                def: 8,
                spd: 10,
                shield: 0,
                charge: 0,
                maxCharge: 3,
                weakness: 0,
                hostility: 0,
                affixes: [],
                statuses: [],
                skillIds: [...summonSpecies.skillIds],
                row: 'back',
              },
            ],
            bossState: {
              ...bossRunP1.battle!.bossState!,
              phase: 2,
              summonCount: 1,
            },
          },
        };

        prewarmSpyState.calls.length = 0;
        const canvasesBeforeTurn3 = env.createdCanvases.length;

        access.runState = bossRunTurn3;
        access.updatePresentationState(
          { type: 'use_skill', skillIndex: 0 },
          bossRunP1,
          bossRunTurn3,
          null,
        );

        expect(
          prewarmSpyState.calls.length,
          `${archetypeId}: Turn-3 shift+summon must incur 0 synchronous prewarmCreatureRenderer calls`,
        ).toBe(0);
        expect(
          env.createdCanvases.length - canvasesBeforeTurn3,
          `${archetypeId}: Turn-3 shift+summon must create 0 cold 28x28 rail canvases`,
        ).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });
});

// =============================================================================
// 4. Protected ExploreScene.ts Anchors & R63 Window Guard
// =============================================================================

describe('R130-4: ExploreScene.ts preserves all 14 protected anchors and R63 pactReplaceModal window', () => {
  it('keeps zero regressions on protected anchors and strictly one non-slot .width/.height = 0 site', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(src).toContain('mono12WidthCache.clear()');
    expect(src).toContain('stageTextWidthCache.clear()');
    expect(src).toContain('foeTrailHpByUid.clear()');
    expect(src).toContain('foeTrailToneByUid.clear()');
    expect(src).toContain('boundOutroUnitIds.clear()');
    expect(src).toContain('railSpriteCache.clear()');
    expect(src).toContain('altarBurst');
    expect(src).toContain('lastResolvedBattleRef = null');
    expect(src).not.toContain('secretRoomMode === false');
    expect(src).toContain('this.vfx.clear(true);');
    expect(src).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(src).toContain('chronicleModal?.destroy()');

    const nonSlotZeroW = src.match(/(?<!\bslot)\.width = 0/g) ?? [];
    const nonSlotZeroH = src.match(/(?<!\bslot)\.height = 0/g) ?? [];
    expect(nonSlotZeroW.length).toBe(1);
    expect(nonSlotZeroH.length).toBe(1);

    const openIdx = src.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(600);
    expect(src.slice(openIdx - 600, openIdx)).toContain('this.currentVm.codex.entries');
  });
});
