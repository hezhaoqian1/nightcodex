import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Minimal Phaser Mock + Spyable prewarmCreatureRenderer
// =============================================================================

interface MockCanvasTexture {
  readonly getContext: () => CanvasRenderingContext2D;
  readonly refresh: () => void;
}

const phaserMockState: {
  nextStageCtx: CanvasRenderingContext2D | null;
  refreshCount: number;
  loopRunning: boolean;
  canvas: {
    width: number;
    height: number;
    getBoundingClientRect: () => DOMRect;
    parentElement?: unknown;
  } | null;
} = {
  nextStageCtx: null,
  refreshCount: 0,
  loopRunning: true,
  canvas: null,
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
import {
  ONBOARDING_FUNNEL_STORAGE_KEY,
  loadOnboardingFunnel,
  type OnboardingFunnelState,
} from '../src/save/onboardingFunnel';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  saveRunState,
  type MetaProgress,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { collectFloorPrewarmCreatureSpecs } from '../src/scenes/exploreSceneHelpers';
import * as simApi from '../src/sim/index';
import {
  createRun,
  step,
  type DungeonFloor,
  type Input,
  type Point,
  type RunState,
  type TileKind,
} from '../src/sim/index';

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
  const noop = (): void => {};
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
  readonly pendingRafs: Map<number, (ts: number) => void>;
  readonly docObj: {
    hidden: boolean;
    visibilityState: string;
    createElement: (tag: string) => FakeElement;
  };
  emitDocumentEvent(type: string): void;
  restore(): void;
}

let activeEnv: InstalledEnv | null = null;

function installTestEnv(search = '?new=1&seed=13301'): InstalledEnv {
  activeEnv?.restore();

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

  const storageMap = new Map<string, string>();
  const setItemCalls: Array<{ key: string; value: string }> = [];
  const removeItemCalls: string[] = [];
  const throwOnSetKeys = new Set<string>();
  const localStorageStub = {
    get length() {
      return storageMap.size;
    },
    key: (i: number) => [...storageMap.keys()][i] ?? null,
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      setItemCalls.push({ key, value: String(value) });
      if (throwOnSetKeys.has(key)) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      storageMap.set(key, String(value));
    },
    removeItem: (key: string) => {
      removeItemCalls.push(key);
      storageMap.delete(key);
    },
    clear: () => {
      storageMap.clear();
    },
  };

  const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);

  const docObj = {
    hidden: false,
    visibilityState: 'visible',
    body,
    activeElement: null as FakeElement | null,
    createElement: (tag: string): FakeElement => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      docListeners.get(type)?.delete(fn);
    },
  };

  const pendingRafs = new Map<number, (ts: number) => void>();
  let nextRafId = 1;
  const raf = (cb: (ts: number) => void): number => {
    const id = nextRafId;
    nextRafId += 1;
    pendingRafs.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    pendingRafs.delete(id);
  };

  const winObj = {
    location: { search },
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    localStorage: localStorageStub,
    document: docObj,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('localStorage', localStorageStub);
  setGlobal('document', docObj);
  setGlobal('window', winObj);
  setGlobal('requestAnimationFrame', raf);
  setGlobal('cancelAnimationFrame', caf);

  const stageCtx = createMockCanvas2D();
  phaserMockState.nextStageCtx = stageCtx;
  phaserMockState.refreshCount = 0;
  phaserMockState.loopRunning = true;
  phaserMockState.canvas = {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    getBoundingClientRect: () => makeDomRect(0, 0, VIEWPORT.width, VIEWPORT.height),
    parentElement: host,
  };

  const env: InstalledEnv = {
    host,
    storageMap,
    setItemCalls,
    removeItemCalls,
    throwOnSetKeys,
    pendingRafs,
    docObj,
    emitDocumentEvent(type: string) {
      const set = docListeners.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        fn({});
      }
    },
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = saved.get(k);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, desc);
        }
      }
      phaserMockState.nextStageCtx = null;
      phaserMockState.canvas = null;
      disposeCreatureCaches();
    },
  };
  activeEnv = env;
  return env;
}

interface SceneAccess {
  isPreview: boolean;
  cleanedUp: boolean;
  persistRun: boolean;
  persistMeta: boolean;
  runProtected: boolean;
  hasSavedProgress: boolean;
  runSaveDirty: boolean;
  metaSaveDirty: boolean;
  runSaveFailed: boolean;
  metaSaveFailed: boolean;
  saveWriteFailed: boolean;
  saveNotice: { tone: string; text: string } | null;
  metaProgress: MetaProgress | null;
  runState: RunState | null;
  baseCampOpen: boolean;
  stageDirty: boolean;
  pendingGpuWarmupStage: number;
  deferredWarmupPauseFrames: number;
  pendingFloorPrewarmSpecs: CreatureRenderSpec[];
  pendingFloorPrewarmIndex: number;
  prewarmedStageCreatureKeys: Set<string>;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  railSpriteBreaker: { factory: unknown; failures: number };
  onboardingFunnel: OnboardingFunnelState | null;
  onboardingFunnelDirty: boolean;
  pendingOnboardingFunnelTimer: ReturnType<typeof setTimeout> | null;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  commitOnboardingFunnel(next: OnboardingFunnelState): void;
  observeFunnelStep(
    prevState: RunState,
    nextState: RunState,
    input: Input,
    deathCauseName?: string | null,
  ): void;
  enqueueUpcomingBossPhasePrewarmSpecs(state: RunState): void;
  openBaseCampFromSettlement(): void;
  shouldPauseDeferredWarmup(
    wasStageDirty: boolean,
    hasActiveVfx: boolean,
    entranceUpdated: boolean,
  ): boolean;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: unknown,
  ): void;
  update(time: number, delta: number): void;
}

function bootScene(liveRaf = true, search = '?new=1&seed=13301') {
  const env = installTestEnv(search);
  phaserMockState.loopRunning = liveRaf;
  const scene = new ExploreScene({ uiContainer: env.host as unknown as HTMLElement });
  scene.create();
  const access = scene as unknown as SceneAccess;
  return { env, scene, access };
}

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function buildSyntheticF5BossRun(options: {
  readonly bossAtIndex1: boolean;
  readonly speciesId: 'ember_brazier' | 'corrode_fume';
  readonly includeArchetypeId: boolean;
  readonly archetypeIdOverride?: 'f5_warden_brazier' | 'f5_abyss_fume';
  readonly includeBossState: boolean;
  readonly encounterId?: string;
}): RunState {
  const base = createRun(13305, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const bossSpecies = CONTENT_PACK.species.find((s) => s.id === options.speciesId)!;
  const minionSpecies = CONTENT_PACK.species.find((s) => s.id === 'echo_eave')!;
  const bossEnemy = {
    uid: 'boss_f5_uid',
    speciesId: bossSpecies.id,
    clan: bossSpecies.clan,
    element: bossSpecies.element,
    level: 5,
    hp: 300,
    maxHp: 300,
    atk: 30,
    def: 15,
    spd: 12,
    shield: 0,
    charge: 0,
    maxCharge: 3,
    weakness: 0,
    hostility: 0,
    affixes: [],
    statuses: [],
    skillIds: [...bossSpecies.skillIds],
    row: 'front' as const,
    ...(options.includeBossState ? {} : { isBoss: true }),
  } as NonNullable<RunState['battle']>['enemies'][number];
  const minionEnemy: NonNullable<RunState['battle']>['enemies'][number] = {
    uid: 'minion_slot0_uid',
    speciesId: minionSpecies.id,
    clan: minionSpecies.clan,
    element: minionSpecies.element,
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
    skillIds: [...minionSpecies.skillIds],
    row: 'back',
  };

  const bossState = options.includeBossState
    ? ({
        bossUid: bossEnemy.uid,
        phase: 1,
        maxPhases: 3,
        phaseThresholdsBp: [6600, 3300],
        charge: null,
        turnsSinceCharge: 0,
        summonCount: 0,
        ...(options.includeArchetypeId
          ? {
              archetypeId:
                options.archetypeIdOverride ??
                (options.speciesId === 'ember_brazier' ? 'f5_warden_brazier' : 'f5_abyss_fume'),
            }
          : {}),
      } as NonNullable<NonNullable<RunState['battle']>['bossState']>)
    : undefined;

  return {
    ...base,
    floor: 5,
    phase: 'battle',
    battle: {
      encounterId: options.encounterId ?? 'enc_custom_boss_unknown',
      isBoss: true,
      turn: 1,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: bossEnemy.uid,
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
      enemies: options.bossAtIndex1 ? [minionEnemy, bossEnemy] : [bossEnemy],
      ...(bossState !== undefined ? { bossState } : {}),
    },
  };
}

function buildInteractFloorRun(
  mode: 'shrine' | 'secret' | 'secret_reveal' | 'brazier',
  stepsTaken: number,
  options: { readonly shrineChoiceMode?: boolean; readonly floorThemeTurn?: number } = {},
): RunState {
  const base = createRun(13309, {
    starterParty: DEFAULT_STARTERS,
    maxFloors: 5,
    floorThemeMode: true,
    shrineChoiceMode: options.shrineChoiceMode ?? true,
    secretRoomMode: true,
    content: CONTENT_PACK,
  });
  const width = 9;
  const height = 7;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  for (let y = 1; y <= 5; y += 1) {
    for (let x = 1; x <= 7; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const targetPos: Point = { x: 4, y: 3 };
  tiles[1 * width + 7] = 'stairs_down';
  if (mode === 'secret_reveal') {
    // Cracked wall directly east of targetPos leading to a hidden chamber tile
    tiles[3 * width + 5] = 'wall';
  }

  const dungeon: DungeonFloor = {
    width,
    height,
    floorIndex: 2,
    tiles,
    rooms: [{ id: 0, x: 1, y: 1, width: 7, height: 5, center: targetPos, kind: 'spawn' }],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    stairsPos: { x: 7, y: 1 },
    stairsUnlocked: true,
    isBossFloor: false,
    playerPos: targetPos,
    visionRadius: 6,
    encounters: [],
    shrines: mode === 'shrine' ? [{ id: 'shrine_r133', pos: targetPos, claimed: false }] : [],
    secretRooms:
      mode === 'secret'
        ? [
            {
              id: 'secret_r133',
              kind: 'relic_cache',
              pos: targetPos,
              crackedWallPos: { x: 3, y: 3 },
              chamberTiles: [targetPos],
              revealed: true,
              claimed: false,
            },
          ]
        : mode === 'secret_reveal'
          ? [
              {
                id: 'secret_reveal_r133',
                kind: 'relic_cache',
                pos: { x: 6, y: 3 },
                crackedWallPos: { x: 5, y: 3 },
                chamberTiles: [{ x: 6, y: 3 }],
                revealed: false,
                claimed: false,
              },
            ]
          : [],
  };

  return {
    ...base,
    floor: 2,
    phase: 'explore',
    battle: null,
    floorThemeMode: true,
    shrineChoiceMode: options.shrineChoiceMode ?? true,
    secretRoomMode: true,
    stats: {
      ...base.stats,
      stepsTaken,
    },
    dungeon,
    floorTheme: {
      ruleId: 'stele_mist',
      turn: options.floorThemeTurn ?? 2,
      ...(mode === 'brazier'
        ? {
            steleBraziers: [
              {
                id: 'brazier_r133',
                pos: targetPos,
                roomId: 0,
                state: 'unlit' as const,
                turnsRemaining: 0,
                lightRadius: 5,
                alertRadius: 4,
              },
            ],
          }
        : {}),
    },
    lastEvents: [],
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R132-1][P1] Protected RUN_STORAGE_KEY preserved when persistRun=false & persistMeta=true
// =============================================================================

describe('[R132-1][P1] Protected RUN_STORAGE_KEY is never cleared when persistRun=false && persistMeta=true', () => {
  it('preserves protected RUN_STORAGE_KEY on both gameover and victory settlement while committing meta progress', () => {
    for (const terminalPhase of ['gameover', 'victory'] as const) {
      const { env, scene, access } = bootScene(true);
      try {
        const protectedPayload = '{"corruptedOrProtectedRun":true,"keepMe":133}';
        env.storageMap.set(RUN_STORAGE_KEY, protectedPayload);

        const meta = createDefaultMetaProgress(CONTENT_PACK);
        const prevRun = createRun(13311, {
          starterParty: DEFAULT_STARTERS,
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        const terminalRun: RunState = { ...prevRun, phase: terminalPhase, battle: null };

        access.isPreview = false;
        access.persistRun = false;
        access.runProtected = true;
        access.persistMeta = true;
        access.metaProgress = meta;
        access.runState = terminalRun;

        env.removeItemCalls.length = 0;

        access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

        expect(
          env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY),
          `${terminalPhase}: must NOT call removeItem(RUN_STORAGE_KEY) when persistRun===false`,
        ).toHaveLength(0);
        expect(
          env.storageMap.get(RUN_STORAGE_KEY),
          `${terminalPhase}: protected RUN_STORAGE_KEY payload must remain untouched`,
        ).toBe(protectedPayload);
        expect(env.storageMap.has(META_STORAGE_KEY)).toBe(true);
        expect(access.hasSavedProgress).toBe(true);
        expect(access.metaSaveFailed).toBe(false);
        expect(access.metaSaveDirty).toBe(false);
        expect(access.saveWriteFailed).toBe(false);
      } finally {
        scene.dispose();
      }
    }
  });

  it('preserves protected RUN_STORAGE_KEY even on QuotaExceededError retry during commitSettledRunToStorage', () => {
    const { env, scene, access } = bootScene(true);
    try {
      const protectedPayload = '{"protectedRun":"survives-quota-retry"}';
      env.storageMap.set(RUN_STORAGE_KEY, protectedPayload);
      env.throwOnSetKeys.add(META_STORAGE_KEY);

      const meta = createDefaultMetaProgress(CONTENT_PACK);
      const prevRun = createRun(13312, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };

      access.isPreview = false;
      access.persistRun = false;
      access.runProtected = true;
      access.persistMeta = true;
      access.metaProgress = meta;
      access.runState = terminalRun;

      env.removeItemCalls.length = 0;

      access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

      expect(
        env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY),
        'quota retry inside commitSettledRunToStorage must NOT remove protected RUN_STORAGE_KEY',
      ).toHaveLength(0);
      expect(env.storageMap.get(RUN_STORAGE_KEY)).toBe(protectedPayload);
      expect(access.metaSaveFailed).toBe(true);
      expect(access.metaSaveDirty).toBe(true);
      expect(access.saveWriteFailed).toBe(true);
      expect(access.saveNotice?.tone).toBe('warn');
    } finally {
      scene.dispose();
    }
  });

  it('handles unavailable storage (resolveDefaultStorage() === null) cleanly when persistRun=false && persistMeta=true', () => {
    const { scene, access } = bootScene(true);
    try {
      const meta = createDefaultMetaProgress(CONTENT_PACK);
      const prevRun = createRun(13313, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };

      access.isPreview = false;
      access.persistRun = false;
      access.runProtected = true;
      access.persistMeta = true;
      access.metaProgress = meta;
      access.runState = terminalRun;

      // Simulate restricted environment where localStorage access throws
      Object.defineProperty(globalThis, 'localStorage', {
        get() {
          throw new Error('SecurityError');
        },
        configurable: true,
      });

      expect(() =>
        access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 }),
      ).not.toThrow();
      expect(access.metaSaveFailed).toBe(true);
      expect(access.metaSaveDirty).toBe(true);
      expect(access.saveWriteFailed).toBe(true);
      expect(access.metaProgress?.runsAttempted).toBeGreaterThanOrEqual(1);
    } finally {
      scene.dispose();
    }
  });

  it('still clears RUN_STORAGE_KEY exactly once on normal terminal settlement when persistRun=true', () => {
    const { env, scene, access } = bootScene(true);
    try {
      const meta = createDefaultMetaProgress(CONTENT_PACK);
      const prevRun = createRun(13314, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(prevRun).ok).toBe(true);
      const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };

      access.isPreview = false;
      access.persistRun = true;
      access.persistMeta = true;
      access.metaProgress = meta;
      access.runState = terminalRun;

      env.removeItemCalls.length = 0;

      access.persistProgressAfterStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 });

      expect(env.removeItemCalls.filter((k) => k === RUN_STORAGE_KEY)).toHaveLength(1);
      expect(env.storageMap.has(RUN_STORAGE_KEY)).toBe(false);
      expect(env.storageMap.has(META_STORAGE_KEY)).toBe(true);
      expect(access.saveWriteFailed).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R132-2][P2] Deferred saveOnboardingFunnel guards & visibilitychange flush
// =============================================================================

describe('[R132-2][P2] Deferred saveOnboardingFunnel cleanedUp guard, setTimeout try/catch fallback, and visibilitychange flush', () => {
  it('returns immediately from commitOnboardingFunnel when cleanedUp === true without scheduling timer or writing storage', () => {
    const { env, scene, access } = bootScene(true, '');
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const sampleFunnel = scene.getOnboardingFunnelState()!;
      expect(sampleFunnel).not.toBeNull();
      const nextFunnel: OnboardingFunnelState = {
        ...sampleFunnel,
        runsObserved: sampleFunnel.runsObserved + 1,
      };

      scene.dispose();
      expect(access.cleanedUp).toBe(true);

      access.isPreview = false;
      access.persistMeta = true;
      env.setItemCalls.length = 0;
      setTimeoutSpy.mockClear();

      access.commitOnboardingFunnel(nextFunnel);

      expect(setTimeoutSpy).not.toHaveBeenCalled();
      expect(access.pendingOnboardingFunnelTimer).toBeNull();
      expect(access.onboardingFunnelDirty).toBe(false);
      expect(
        env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY),
      ).toHaveLength(0);
    } finally {
      scene.dispose();
    }
  });

  it('catches throwing setTimeout in commitOnboardingFunnel, clears timer/dirty flags, and synchronously persists funnel', () => {
    const { env, scene, access } = bootScene(true, '');
    const origSetTimeout = globalThis.setTimeout;
    try {
      const prevRun = buildSyntheticF5BossRun({
        bossAtIndex1: false,
        speciesId: 'ember_brazier',
        includeArchetypeId: true,
        includeBossState: true,
      });
      const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
      env.setItemCalls.length = 0;

      // Stub setTimeout to throw
      Object.defineProperty(globalThis, 'setTimeout', {
        value: () => {
          throw new Error('timer_denied');
        },
        configurable: true,
        writable: true,
      });

      expect(() =>
        access.observeFunnelStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 }, '烬炉守卫'),
      ).not.toThrow();

      expect(access.pendingOnboardingFunnelTimer).toBeNull();
      expect(access.onboardingFunnelDirty).toBe(false);
      expect(
        env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY),
      ).toHaveLength(1);
      expect(loadOnboardingFunnel()?.milestones.first_run_ended).toBeDefined();
    } finally {
      Object.defineProperty(globalThis, 'setTimeout', {
        value: origSetTimeout,
        configurable: true,
        writable: true,
      });
      scene.dispose();
    }
  });

  it('flushes pending deferred onboarding funnel on document visibilitychange -> hidden', () => {
    vi.useFakeTimers();
    const { env, scene, access } = bootScene(true, '');
    try {
      vi.advanceTimersByTime(300);
      const prevRun = buildSyntheticF5BossRun({
        bossAtIndex1: false,
        speciesId: 'ember_brazier',
        includeArchetypeId: true,
        includeBossState: true,
      });
      const terminalRun: RunState = { ...prevRun, phase: 'gameover', battle: null };
      env.setItemCalls.length = 0;

      access.observeFunnelStep(prevRun, terminalRun, { type: 'use_skill', skillIndex: 0 }, '烬炉守卫');

      expect(
        env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY),
        'live rAF tick must defer onboarding funnel write',
      ).toHaveLength(0);
      expect(access.onboardingFunnelDirty).toBe(true);

      // Hide tab via visibilitychange
      env.docObj.hidden = true;
      env.docObj.visibilityState = 'hidden';
      env.emitDocumentEvent('visibilitychange');

      expect(
        env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY),
        'visibilitychange -> hidden must immediately flush pending onboarding funnel',
      ).toHaveLength(1);
      expect(access.onboardingFunnelDirty).toBe(false);
      expect(access.pendingOnboardingFunnelTimer).toBeNull();
      expect(loadOnboardingFunnel()?.milestones.first_run_ended).toBeDefined();

      // Advancing timers after flush must not double-write
      vi.advanceTimersByTime(500);
      expect(
        env.setItemCalls.filter((c) => c.key === ONBOARDING_FUNNEL_STORAGE_KEY),
      ).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R132-3][P2] Boss phase prewarm enemies[1], railWarm cap/breaker, queue clear & Base Camp pause
// =============================================================================

describe('[R132-3][P2] Boss phase prewarm index>=1 lookup, railWarm cap/breaker match, and stale queue cleanup/pause', () => {
  it('collectFloorPrewarmCreatureSpecs resolves boss phase shift & summon specs when boss sits at enemies[1] without archetypeId', () => {
    // Case A: boss at enemies[1] identified via bossState.bossUid & isBoss:true, no archetypeId, non-matching encounterId
    const bossRunBrazier = buildSyntheticF5BossRun({
      bossAtIndex1: true,
      speciesId: 'ember_brazier',
      includeArchetypeId: false,
      includeBossState: true,
      encounterId: 'enc_custom_slot1',
    });
    const specsBrazier = collectFloorPrewarmCreatureSpecs(bossRunBrazier, null, CONTENT_PACK);
    expect(
      specsBrazier.some(
        (s) => s.speciesId === 'ember_brazier' && s.isBoss === true && s.element === 'earth',
      ),
      'must collect shifted earth element for ember_brazier at enemies[1]',
    ).toBe(true);
    expect(
      specsBrazier.some(
        (s) => s.speciesId === 'ember_brazier' && s.isBoss === true && s.element === 'fire',
      ),
      'must collect shifted fire element for ember_brazier at enemies[1]',
    ).toBe(true);
    expect(
      specsBrazier.some((s) => s.speciesId === 'ember_candle' && s.isBoss === false),
      'must collect ember_candle summon for ember_brazier at enemies[1]',
    ).toBe(true);

    // Case B: boss at enemies[1] identified solely via enemy.isBoss===true (no bossState at all)
    const bossRunFume = buildSyntheticF5BossRun({
      bossAtIndex1: true,
      speciesId: 'corrode_fume',
      includeArchetypeId: false,
      includeBossState: false,
      encounterId: 'enc_custom_slot1_fume',
    });
    const specsFume = collectFloorPrewarmCreatureSpecs(bossRunFume, null, CONTENT_PACK);
    expect(
      specsFume.some(
        (s) => s.speciesId === 'corrode_fume' && s.isBoss === true && s.element === 'water',
      ),
      'must collect shifted water element for corrode_fume at enemies[1] without bossState',
    ).toBe(true);
    expect(
      specsFume.some(
        (s) => s.speciesId === 'corrode_fume' && s.isBoss === true && s.element === 'wood',
      ),
      'must collect shifted wood element for corrode_fume at enemies[1] without bossState',
    ).toBe(true);
    expect(
      specsFume.some((s) => s.speciesId === 'corrode_moss' && s.isBoss === false),
      'must collect corrode_moss summon for corrode_fume at enemies[1] without bossState',
    ).toBe(true);

    // Case C: valid archetypeId coalesces with ?? without pulling unrelated encounterId specs
    const bossRunCoalesced = buildSyntheticF5BossRun({
      bossAtIndex1: false,
      speciesId: 'corrode_fume',
      includeArchetypeId: true,
      archetypeIdOverride: 'f5_abyss_fume',
      includeBossState: true,
      encounterId: 'enc_f5_boss_warden_brazier',
    });
    const specsCoalesced = collectFloorPrewarmCreatureSpecs(bossRunCoalesced, null, CONTENT_PACK);
    expect(
      specsCoalesced.some((s) => s.speciesId === 'ember_brazier'),
      'archetypeId hit must coalesce via ?? instead of also merging unrelated encounterId boss specs',
    ).toBe(false);
    expect(
      specsCoalesced.some((s) => s.speciesId === 'corrode_moss' && s.isBoss === false),
    ).toBe(true);
  });

  it('enqueueUpcomingBossPhasePrewarmSpecs treats railWarm as true when railSpriteCache hits 32-entry cap, breaker is tripped, or document is absent', () => {
    const { env, scene, access } = bootScene(true);
    try {
      const bossRun = buildSyntheticF5BossRun({
        bossAtIndex1: false,
        speciesId: 'ember_brazier',
        includeArchetypeId: true,
        includeBossState: true,
      });

      // Mark all boss-only stage keys as already warm so only railWarm determines re-enqueueing
      const bossOnlyState: RunState = {
        ...bossRun,
        party: { ...bossRun.party, members: [] },
        dungeon: { ...bossRun.dungeon, encounters: [], eliteTrials: [] },
      };
      const expectedBossSpecs = collectFloorPrewarmCreatureSpecs(bossOnlyState, null, CONTENT_PACK);
      expect(expectedBossSpecs.length).toBeGreaterThan(0);

      const markAllStageWarm = (): void => {
        access.prewarmedStageCreatureKeys.clear();
        for (const spec of expectedBossSpecs) {
          access.prewarmedStageCreatureKeys.add(
            `${spec.speciesId}|${spec.clan}|${spec.element}|${spec.isBoss ? 1 : 0}`,
          );
        }
      };

      // Sub-case A: railSpriteCache at 32-entry cap with unrelated keys -> must NOT re-enqueue
      markAllStageWarm();
      access.railSpriteCache.clear();
      for (let i = 0; i < 32; i += 1) {
        access.railSpriteCache.set(
          `cap_dummy_${i}|echo|metal|left`,
          new FakeElement('canvas') as unknown as HTMLCanvasElement,
        );
      }
      access.pendingFloorPrewarmSpecs = [];
      access.pendingFloorPrewarmIndex = 0;

      access.enqueueUpcomingBossPhasePrewarmSpecs(bossRun);
      expect(
        access.pendingFloorPrewarmSpecs,
        '32-entry full railSpriteCache must treat railWarm as true and enqueue 0 specs',
      ).toHaveLength(0);

      // Sub-case B: tripped railSpriteBreaker -> must NOT re-enqueue
      markAllStageWarm();
      access.railSpriteCache.clear();
      access.railSpriteBreaker.factory = env.docObj.createElement;
      access.railSpriteBreaker.failures = 5;
      access.pendingFloorPrewarmSpecs = [];
      access.pendingFloorPrewarmIndex = 0;

      access.enqueueUpcomingBossPhasePrewarmSpecs(bossRun);
      expect(
        access.pendingFloorPrewarmSpecs,
        'tripped railSpriteBreaker must treat railWarm as true and enqueue 0 specs',
      ).toHaveLength(0);

      // Sub-case C: document === undefined -> must NOT re-enqueue
      markAllStageWarm();
      access.railSpriteCache.clear();
      access.railSpriteBreaker.failures = 0;
      access.pendingFloorPrewarmSpecs = [];
      access.pendingFloorPrewarmIndex = 0;
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      try {
        Object.defineProperty(globalThis, 'document', {
          value: undefined,
          configurable: true,
          writable: true,
        });
        access.enqueueUpcomingBossPhasePrewarmSpecs(bossRun);
        expect(
          access.pendingFloorPrewarmSpecs,
          'missing document must treat railWarm as true and enqueue 0 specs',
        ).toHaveLength(0);
      } finally {
        if (savedDoc !== undefined) {
          Object.defineProperty(globalThis, 'document', savedDoc);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('clears stale pendingFloorPrewarmSpecs immediately on floor descent before deferred 2-rAF fires', () => {
    const { env, scene, access } = bootScene(true);
    try {
      const floor1 = createRun(13320, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const readyToDescend: RunState = {
        ...floor1,
        phase: 'explore',
        battle: null,
        dungeon: {
          ...floor1.dungeon,
          playerPos: { ...floor1.dungeon.stairsPos },
          stairsUnlocked: true,
          encounters: floor1.dungeon.encounters.map((e) =>
            e.tier === 'boss' ? { ...e, resolved: true } : e,
          ),
        },
      };
      const floor2 = step(readyToDescend, { type: 'descend' }, CONTENT_PACK);
      expect(floor2.floor).toBe(2);

      // Seed stale specs from floor 1
      access.pendingFloorPrewarmSpecs = [
        {
          speciesId: 'ember_brazier',
          clan: 'ember',
          element: 'earth',
          facing: 'left',
          isBoss: true,
        },
      ];
      access.pendingFloorPrewarmIndex = 0;
      env.pendingRafs.clear();

      access.runState = floor2;
      access.updatePresentationState({ type: 'descend' }, readyToDescend, floor2, null);

      // Before deferred rAF runs, stale Floor-1 specs MUST already be cleared!
      expect(
        access.pendingFloorPrewarmSpecs,
        'floor descent must immediately clear stale pendingFloorPrewarmSpecs',
      ).toHaveLength(0);
      expect(access.pendingFloorPrewarmIndex).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('clears pendingFloorPrewarmSpecs in openBaseCampFromSettlement and pauses deferred warmup while baseCampOpen === true', () => {
    const { scene, access } = bootScene(true);
    try {
      access.isPreview = false;
      access.pendingFloorPrewarmSpecs = [
        {
          speciesId: 'corrode_fume',
          clan: 'corrode',
          element: 'water',
          facing: 'left',
          isBoss: true,
        },
      ];
      access.pendingFloorPrewarmIndex = 0;

      access.openBaseCampFromSettlement();

      expect(access.baseCampOpen).toBe(true);
      expect(
        access.pendingFloorPrewarmSpecs,
        'openBaseCampFromSettlement must clear stale pendingFloorPrewarmSpecs',
      ).toHaveLength(0);
      expect(access.pendingFloorPrewarmIndex).toBe(0);

      // Re-seed pending GPU warmup & rail specs while Base Camp is open -> must stay paused
      access.pendingGpuWarmupStage = 2;
      access.pendingFloorPrewarmSpecs = [
        {
          speciesId: 'ember_candle',
          clan: 'ember',
          element: 'fire',
          facing: 'left',
          isBoss: false,
        },
      ];
      access.pendingFloorPrewarmIndex = 0;
      access.deferredWarmupPauseFrames = 0;
      access.stageDirty = false;

      expect(access.shouldPauseDeferredWarmup(false, false, false)).toBe(true);

      for (let i = 0; i < 6; i += 1) {
        access.stageDirty = false;
        access.update(500 + i * 20, 16.67);
      }
      expect(
        access.pendingGpuWarmupStage,
        'deferred GPU warmup must stay paused while baseCampOpen === true',
      ).toBe(2);
      expect(
        access.pendingFloorPrewarmSpecs,
        'pendingFloorPrewarmSpecs must not drain while baseCampOpen === true',
      ).toHaveLength(1);

      // Closing Base Camp resumes warmup cleanly
      access.baseCampOpen = false;
      expect(access.shouldPauseDeferredWarmup(false, false, false)).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. [R132-4][P2] Sanitize state.stats.stepsTaken + 1 on interact shrine & secret claim
// =============================================================================

describe('[R132-4][P2] step() sanitizes state.stats.stepsTaken + 1 on interact shrine & secret claim', () => {
  it('keeps simApi public exports strictly [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  const cases: ReadonlyArray<{
    readonly label: string;
    readonly inputSteps: number;
    readonly floorThemeTurn: number;
    readonly expectedSteps: number;
    readonly expectedThemeTurn: number;
  }> = [
    { label: 'NaN', inputSteps: Number.NaN, floorThemeTurn: Number.NaN, expectedSteps: 1, expectedThemeTurn: 1 },
    { label: 'Infinity', inputSteps: Number.POSITIVE_INFINITY, floorThemeTurn: Number.POSITIVE_INFINITY, expectedSteps: 1, expectedThemeTurn: 1 },
    { label: '-Infinity', inputSteps: Number.NEGATIVE_INFINITY, floorThemeTurn: -10, expectedSteps: 1, expectedThemeTurn: 1 },
    { label: 'negative (-5)', inputSteps: -5, floorThemeTurn: -5, expectedSteps: 1, expectedThemeTurn: 1 },
    { label: 'high valid counter (5_000_000, monotonic)', inputSteps: 5_000_000, floorThemeTurn: 10, expectedSteps: 5_000_001, expectedThemeTurn: 11 },
    { label: 'MAX_SAFE_INTEGER', inputSteps: Number.MAX_SAFE_INTEGER, floorThemeTurn: Number.MAX_SAFE_INTEGER, expectedSteps: Number.MAX_SAFE_INTEGER, expectedThemeTurn: 1_000_001 },
    { label: 'normal (7)', inputSteps: 7, floorThemeTurn: 4, expectedSteps: 8, expectedThemeTurn: 5 },
  ];

  for (const mode of ['shrine', 'secret', 'secret_reveal', 'brazier'] as const) {
    for (const c of cases) {
      it(`sanitizes stepsTaken=${c.label} on interact ${mode}`, () => {
        const state = buildInteractFloorRun(mode, c.inputSteps, {
          shrineChoiceMode: true,
          floorThemeTurn: c.floorThemeTurn,
        });
        const next = step(state, { type: 'interact' }, CONTENT_PACK);
        expect(Number.isSafeInteger(next.stats.stepsTaken)).toBe(true);
        expect(next.stats.stepsTaken).toBe(c.expectedSteps);
        expect(next.floorTheme?.turn).toBe(c.expectedThemeTurn);
        expect(next.stats.stepsTaken).toBeGreaterThanOrEqual(next.floorTheme?.turn ?? 0);
      });
    }
  }

  it('also sanitizes stepsTaken on interact shrine claim with shrineChoiceMode=false', () => {
    const state = buildInteractFloorRun('shrine', Number.NaN, {
      shrineChoiceMode: false,
      floorThemeTurn: Number.NaN,
    });
    const next = step(state, { type: 'interact' }, CONTENT_PACK);
    expect(Number.isSafeInteger(next.stats.stepsTaken)).toBe(true);
    expect(next.stats.stepsTaken).toBe(1);
    expect(next.floorTheme?.turn).toBe(1);
  });
});

// =============================================================================
// 5. Protected ExploreScene.ts Anchors & R63 Window Guard
// =============================================================================

describe('R133 Anchor Guard: ExploreScene.ts preserves all protected anchors and R63 pactReplaceModal window', () => {
  it('preserves all 14 protected anchors, dispatch + 500 boundOutroUnitIds.clear(), and R63 pactReplaceModal window', () => {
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

    const dispatchIdx = src.indexOf('private dispatch(');
    expect(dispatchIdx).toBeGreaterThan(0);
    expect(src.slice(dispatchIdx, dispatchIdx + 500)).toContain('this.boundOutroUnitIds.clear();');

    const onUseSkillIdx = src.indexOf('onUseSkill: (skillIndex: number) => {');
    expect(onUseSkillIdx).toBeGreaterThan(0);
    expect(src.slice(onUseSkillIdx, onUseSkillIdx + 700)).toContain('this.settlementOverlay?.isOpen()');

    const openIdx = src.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(600);
    expect(src.slice(openIdx - 600, openIdx)).toContain('this.currentVm.codex.entries');
  });
});
