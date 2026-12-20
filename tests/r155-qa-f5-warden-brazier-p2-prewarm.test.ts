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
import {
  BOSS_STAGE_PREWARM_SLICE_COUNT,
  BossStageDirector,
  getBossPresentationMeta,
  prewarmBossStageGraphics,
  prewarmBossStageMetrics,
  releaseBossStageContextCaches,
  type BossStageArchetypeId,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches, type CreatureRenderSpec } from '../src/render/creatures';
import { PALETTE, type ElementId } from '../src/render/palette';
import { ExploreScene, collectFloorPrewarmCreatureSpecs } from '../src/scenes/ExploreScene';
import { BOSS_ARCHETYPE_REGISTRY, getBossArchetypeSpec } from '../src/sim/boss/registry';
import { createRun, type Input, type RunState } from '../src/sim/index';
import { resolveVisualClanForSpecies } from '../src/ui/liveAdapter';
import type { BattleView } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Canvas2D + Headless DOM Harness
// =============================================================================

interface ColdMeasureMiss {
  readonly font: string;
  readonly text: string;
}

interface ColdGlyphMiss {
  readonly kind: 'fill' | 'stroke';
  readonly font: string;
  readonly glyph: string;
  readonly text: string;
}

interface InstrumentedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  saveDepth: number;
  minSaveDepth: number;
  measureCalls: number;
  pixelDrawCalls: number;
  readonly measureHistory: ColdMeasureMiss[];
  readonly drawnTexts: string[];
  readonly coldGlyphMisses: ColdGlyphMiss[];
  trackingColdGlyphs: boolean;
  resetFrameTelemetry(): void;
  beginColdGlyphTracking(): void;
}

function createInstrumentedCanvas(
  sharedWarmedFill?: Set<string>,
  sharedWarmedStroke?: Set<string>,
): InstrumentedCanvas {
  const warmedFillGlyphs = sharedWarmedFill ?? new Set<string>();
  const warmedStrokeGlyphs = sharedWarmedStroke ?? new Set<string>();
  const measureHistory: ColdMeasureMiss[] = [];
  const drawnTexts: string[] = [];
  const coldGlyphMisses: ColdGlyphMiss[] = [];
  const stack: Array<{ font: string; globalAlpha: number }> = [];
  let currentFont = '600 12px sans-serif';
  let globalAlpha = 1;

  const rec: InstrumentedCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    saveDepth: 0,
    minSaveDepth: 0,
    measureCalls: 0,
    pixelDrawCalls: 0,
    measureHistory,
    drawnTexts,
    coldGlyphMisses,
    trackingColdGlyphs: false,
    resetFrameTelemetry() {
      this.measureCalls = 0;
      this.pixelDrawCalls = 0;
      this.measureHistory.length = 0;
      this.drawnTexts.length = 0;
      this.coldGlyphMisses.length = 0;
    },
    beginColdGlyphTracking() {
      this.trackingColdGlyphs = true;
      this.coldGlyphMisses.length = 0;
    },
  };

  const recordGlyphs = (kind: 'fill' | 'stroke', text: string): void => {
    const cache = kind === 'fill' ? warmedFillGlyphs : warmedStrokeGlyphs;
    for (const ch of text) {
      if (ch.trim().length === 0) continue;
      const key = `${currentFont}\0${ch}`;
      if (rec.trackingColdGlyphs) {
        if (!cache.has(key)) {
          coldGlyphMisses.push({ kind, font: currentFont, glyph: ch, text });
        }
      } else {
        cache.add(key);
      }
    }
  };

  const noop = (): void => {};
  const grad = { addColorStop: noop } as unknown as CanvasGradient;
  const raw: Record<string, unknown> = {
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    get font(): string {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    save(): void {
      rec.saveDepth += 1;
      stack.push({ font: currentFont, globalAlpha });
    },
    restore(): void {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev !== undefined) {
        currentFont = prev.font;
        globalAlpha = prev.globalAlpha;
      }
    },
    setLineDash: noop,
    getLineDash: () => [],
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
    clearRect: noop,
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    fill(): void {
      rec.pixelDrawCalls += 1;
    },
    stroke(): void {
      rec.pixelDrawCalls += 1;
    },
    fillRect(): void {
      rec.pixelDrawCalls += 1;
    },
    strokeRect(): void {
      rec.pixelDrawCalls += 1;
    },
    strokeText(text: string): void {
      rec.pixelDrawCalls += 1;
      recordGlyphs('stroke', text);
    },
    fillText(text: string): void {
      rec.pixelDrawCalls += 1;
      drawnTexts.push(text);
      recordGlyphs('fill', text);
    },
    measureText(text: string): { width: number } {
      rec.measureCalls += 1;
      measureHistory.push({ font: currentFont, text });
      const pxMatch = /(\d+(?:\.\d+)?)px/.exec(currentFont);
      const px = pxMatch !== null ? Number(pxMatch[1]) : 12;
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? px : px * 0.6;
      }
      return { width: Math.ceil(width) };
    },
  };

  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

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
      this.ctx2d = createInstrumentedCanvas().ctx;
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
  readonly createdCanvases: FakeElement[];
  restore(): void;
}

let activeEnv: InstalledEnv | null = null;

function installTestEnv(search = '?new=1&seed=15501'): InstalledEnv {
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
  const storage: Storage = {
    get length() {
      return storageMap.size;
    },
    clear: () => storageMap.clear(),
    getItem: (key: string) => storageMap.get(key) ?? null,
    key: (idx: number) => [...storageMap.keys()][idx] ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, String(value));
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
  };

  let nextRafId = 1;
  const pendingRafs = new Map<number, (ts: number) => void>();
  const rafImpl = (cb: (ts: number) => void): number => {
    const id = nextRafId;
    nextRafId += 1;
    pendingRafs.set(id, cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    pendingRafs.delete(id);
  };

  const winObj: Record<string, unknown> = {
    location: { search, href: `http://127.0.0.1/${search}` },
    localStorage: storage,
    devicePixelRatio: 1,
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    requestAnimationFrame: rafImpl,
    cancelAnimationFrame: cafImpl,
    addEventListener: () => {},
    removeEventListener: () => {},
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

  const env: InstalledEnv = {
    host,
    createdCanvases,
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

interface ExploreSceneR155Access {
  runState: RunState | null;
  stageDirty: boolean;
  usingDirectGameCanvas: boolean;
  pendingGpuWarmupStage: number;
  deferredWarmupPauseFrames: number;
  pendingFloorPrewarmSpecs: CreatureRenderSpec[];
  pendingFloorPrewarmIndex: number;
  pendingBossPhasePrewarmCount: number;
  pendingBattleBackdropPrebake: boolean;
  battleTurnCadenceRemainingSec: number;
  battleOutroRemainingSec: number;
  prewarmedStageCreatureKeys: Set<string>;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  stageCtx: CanvasRenderingContext2D | null;
  battleEntrance: {
    start(opts: Record<string, unknown>): void;
    isActive(): boolean;
    reset(): void;
  };
  vfx: {
    trigger(ev: Record<string, unknown>, opts: Record<string, unknown>): void;
    getActiveEffectCount(): number;
    clear(hard?: boolean): void;
  };
  refreshViewModel(): void;
  update(time: number, delta: number): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  buildBattleCombatantPrewarmSig(state: RunState): string;
  flushPendingPrewarmForBattle(state: RunState): void;
  enqueueUpcomingBossPhasePrewarmSpecs(state: RunState): void;
  handleDirectCanvasContextRestored(): void;
  runGpuWarmupStage(stage: number): boolean;
  dispose(): void;
}

function bootScene(): {
  env: InstalledEnv;
  scene: ExploreScene;
  access: ExploreSceneR155Access;
  stageRec: InstrumentedCanvas;
} {
  const env = installTestEnv();
  const stageRec = createInstrumentedCanvas();
  phaserMockState.loopRunning = true;
  phaserMockState.nextStageCtx = stageRec.ctx;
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
  const access = scene as unknown as ExploreSceneR155Access;
  return { env, scene, access, stageRec };
}

function buildSyntheticBossRun(archetypeId: BossStageArchetypeId): RunState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const base = createRun(15599, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const leadSpeciesId = spec.leadSpeciesIds[0]!;
  const encounterId = spec.encounterIds[0]!;
  const bossSpecies = CONTENT_PACK.species.find((s) => s.id === leadSpeciesId)!;
  const bossUid = `boss_${archetypeId}_0`;
  const phase1Element = (spec.phaseCharges[1]?.element ?? bossSpecies.element) as ElementId;

  return {
    ...base,
    floor: spec.floor,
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
          element: phase1Element,
          level: spec.floor,
          hp: 260,
          maxHp: 260,
          atk: 24,
          def: 14,
          spd: 12,
          shield: 40,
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

const ALL_ARCHETYPES: readonly BossStageArchetypeId[] = [
  'f3_abyss',
  'f3_kiln',
  'f3_fume',
  'f5_warden_brazier',
  'f5_abyss_fume',
];

afterEach(() => {
  vi.restoreAllMocks();
  disposeCreatureCaches();
  releaseBossStageContextCaches();
  activeEnv?.restore();
  activeEnv = null;
  phaserMockState.nextStageCtx = null;
  phaserMockState.canvas = null;
  phaserMockState.loopRunning = true;
});

// =============================================================================
// 1. bossStage.ts: Zero Cold CJK Glyphs & Zero Cold measureText on Phase 2/3
//    Transitions Across ALL 5 Boss Archetypes (incl. f5_warden_brazier P2)
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] 1. bossStage.ts Phase 2/3 ceremony prewarm', () => {
  it('warms f5_warden_brazier & all 5 boss archetypes Phase 2/3 ceremonies (incl. 净异留虚弱, 烛烬兽, 金→火/火→土, 熔铜镇压) with 0 cold glyphs & 0 cold measureText on live stageCtx', () => {
    const skiaFill = new Set<string>();
    const skiaStroke = new Set<string>();
    const slice1Drawn: string[] = [];
    let slice5FillChars = 0;

    expect(BOSS_STAGE_PREWARM_SLICE_COUNT).toBe(6);
    for (let s = 0; s < BOSS_STAGE_PREWARM_SLICE_COUNT; s += 1) {
      const warmRec = createInstrumentedCanvas(skiaFill, skiaStroke);
      prewarmBossStageGraphics(warmRec.ctx, VIEWPORT.width, VIEWPORT.height, s);
      expect(warmRec.saveDepth).toBe(0);
      if (s === 1) {
        slice1Drawn.push(...warmRec.drawnTexts);
      }
      if (s === 5) {
        slice5FillChars = warmRec.drawnTexts.reduce((sum, t) => sum + t.length, 0);
      }
    }

    // Respect r121 slice-5 budget (<= 520 fill chars)
    expect(slice5FillChars).toBeLessThanOrEqual(520);

    // Slice 1 must explicitly warm f5_warden_brazier ceremonies alongside f5_abyss_fume
    const slice1Joined = slice1Drawn.join('\n');
    expect(slice1Joined, 'Slice 1 must warm f5_warden_brazier Phase 2 title 赤炉焚渊').toContain(
      '赤炉焚渊',
    );
    expect(slice1Joined, 'Slice 1 must warm cleanse tag 净异留虚弱').toContain('净异留虚弱');
    expect(slice1Joined, 'Slice 1 must warm f5_warden_brazier summon 烛烬兽').toContain('烛烬兽');
    expect(slice1Joined, 'Slice 1 must warm f5_warden_brazier metal->fire shift').toContain(
      '金→火',
    );
    expect(slice1Joined, 'Slice 1 must warm f5_warden_brazier P1 interrupt 熔铜镇压').toContain(
      '熔铜镇压',
    );

    // Live stageCtx metrics warmup stays within <= 200 measureCalls and 0 pixel draws
    const stageRec = createInstrumentedCanvas(skiaFill, skiaStroke);
    prewarmBossStageMetrics(stageRec.ctx);
    expect(stageRec.pixelDrawCalls).toBe(0);
    expect(stageRec.measureCalls).toBeGreaterThan(0);
    expect(stageRec.measureCalls).toBeLessThanOrEqual(200);

    stageRec.resetFrameTelemetry();
    stageRec.beginColdGlyphTracking();

    // Render ALL 5 boss archetypes' Phase 2/3 simultaneous transitions (interrupt + phase + summon + element shift)
    const dir = new BossStageDirector({ reducedMotion: false });
    for (const archId of ALL_ARCHETYPES) {
      const spec = BOSS_ARCHETYPE_REGISTRY[archId]!;
      for (const tr of spec.phaseTransitions) {
        const meta = getBossPresentationMeta(archId, tr.phase);
        const details: string[] = [];
        if (tr.shieldGain > 0) details.push(`护盾 +${tr.shieldGain}`);
        if (tr.spdDelta > 0) details.push(`速度 +${tr.spdDelta}`);
        if (tr.cleanseDebuffs) details.push('净异留虚弱');

        dir.reset();
        dir.beginStep();
        dir.triggerPhaseChange({
          fromPhase: (tr.phase - 1) as 1 | 2,
          toPhase: tr.phase,
          phaseTitle: meta.phaseTitle,
          detailTag: details.join(' · '),
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          viewportWidth: VIEWPORT.width,
          viewportHeight: VIEWPORT.height,
          seed: 720,
        });
        if (tr.summon !== undefined) {
          const sp = CONTENT_PACK.species.find((s) => s.id === tr.summon!.speciesId);
          dir.triggerSummonArrival({
            speciesName: sp?.name ?? tr.summon.speciesId,
            slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          });
        }
        if (tr.shiftElementTo !== undefined) {
          const prevEl = spec.phaseCharges[(tr.phase - 1) as 1 | 2]?.element ?? 'metal';
          dir.triggerElementShift({
            fromElement: prevEl,
            toElement: tr.shiftElementTo,
            bossPos: BATTLE_STAGE_SLOTS.foeFront,
            seed: 720,
          });
        }
        const prevCharge = spec.phaseCharges[(tr.phase - 1) as 1 | 2];
        if (prevCharge !== undefined) {
          const prevMeta = getBossPresentationMeta(
            archId,
            (tr.phase - 1) as 1 | 2,
            prevCharge.ultimateId,
          );
          dir.triggerChargeInterrupt({
            ultimateName: prevMeta.ultimateName,
            selfDamage: 0,
            vulnerableApplied: 0,
            bossPos: BATTLE_STAGE_SLOTS.foeFront,
            seed: 720,
          });
        }
        dir.update(120);
        dir.drawOverlay(stageRec.ctx, VIEWPORT.width, VIEWPORT.height);
      }
    }

    expect(
      stageRec.coldGlyphMisses,
      `0 cold CJK fill/stroke glyphs across all 5 boss Phase 2/3 transitions (got ${stageRec.coldGlyphMisses.map((m) => `${m.kind}:${m.glyph}`).join(', ')})`,
    ).toEqual([]);

    // Static ceremony strings (phase title, detail tag, summon badge, shift badge, interrupt sub)
    // must incur 0 cold measureText misses on live stageCtx!
    const staticCeremonyMisses = stageRec.measureHistory.filter(
      (m) => !m.text.startsWith('打断成功'),
    );
    expect(
      staticCeremonyMisses,
      `0 cold measureText misses on canonical boss Phase 2/3 ceremony banners/badges (got ${staticCeremonyMisses.map((m) => m.text).join(' | ')})`,
    ).toEqual([]);
  });
});

// =============================================================================
// 2. ExploreScene.ts: Anti-Starvation Boss Phase 2/3 Prewarm Under Active
//    Battle Entrance + Continuous Combat VFX (Zero Turn-3 Sync Bake!)
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] 2. ExploreScene anti-starvation boss phase prewarm', () => {
  it('drains upcoming Phase 2/3 shifted elements & summoned minions (1 spec/frame) during active boss battle entrance/VFX across ALL 5 boss archetypes so Turn 3 incurs 0 cold prewarm/rail bakes', () => {
    for (const archId of ALL_ARCHETYPES) {
      const { env, scene, access } = bootScene();
      try {
        const spec = getBossArchetypeSpec(archId)!;
        const bossRunP1 = buildSyntheticBossRun(archId);
        const expectedShifts = spec.phaseTransitions
          .map((t) => t.shiftElementTo)
          .filter((el): el is NonNullable<typeof el> => typeof el === 'string');
        const expectedSummons = spec.phaseTransitions
          .map((t) => t.summon?.speciesId)
          .filter((id): id is string => typeof id === 'string');

        // Start completely cold for Phase 2/3 variants, with a pending GPU warmup stage
        // AND active battleEntrance + active combat VFX + active turn cadence (matching real playtest!)
        access.pendingGpuWarmupStage = 12;
        access.pendingFloorPrewarmSpecs = [];
        access.pendingFloorPrewarmIndex = 0;
        access.prewarmedStageCreatureKeys.clear();
        access.railSpriteCache.clear();
        prewarmSpyState.calls.length = 0;

        access.runState = bossRunP1;
        access.refreshViewModel();
        access.battleEntrance.start({
          isBoss: true,
          reducedMotion: false,
          enemyWorldPos: { x: 4, y: 4 },
          playerWorldPos: { x: 4, y: 5 },
          seed: 155,
          floor: spec.floor,
        });
        access.pendingBattleBackdropPrebake = false;
        access.deferredWarmupPauseFrames = 1;
        access.flushPendingPrewarmForBattle(bossRunP1);

        const initialQueuedCount =
          access.pendingFloorPrewarmSpecs.length - access.pendingFloorPrewarmIndex;
        if (expectedShifts.length > 0 || expectedSummons.length > 0) {
          expect(
            initialQueuedCount,
            `${archId}: boss entry must queue upcoming phase variants without stalling Turn-1 entry`,
          ).toBeGreaterThan(0);
        }

        // Tick 1: pause frame MUST be respected (0 specs drained on entry cooldown frame!)
        prewarmSpyState.calls.length = 0;
        access.stageDirty = false;
        access.update(1000, 16.67);
        expect(
          prewarmSpyState.calls.length,
          `${archId}: entry cooldown frame must drain 0 specs`,
        ).toBe(0);

        // Simulate realistic back-to-back active battle ticks (battleEntrance active, then VFX + cadence active!)
        for (let frame = 0; frame < 10; frame += 1) {
          if (frame === 4) {
            access.battleEntrance.reset();
            access.battleTurnCadenceRemainingSec = 0.35;
            access.vfx.trigger(
              {
                id: `hit-${archId}-${frame}`,
                kind: 'hit',
                sourceId: 'a0',
                targetId: 'f0',
                value: 22,
                effectiveness: 'advantage',
                label: '22',
              },
              {
                sourcePos: BATTLE_STAGE_SLOTS.allyFront,
                targetPos: BATTLE_STAGE_SLOTS.foeFront,
                element: 'fire',
              },
            );
          }
          prewarmSpyState.calls.length = 0;
          access.stageDirty = false;
          access.update(1020 + frame * 16.67, 16.67);
          // Strictly budgeted: at most 1 prewarm spec per frame during active battle!
          const drainedSpecsThisFrame = prewarmSpyState.calls.reduce(
            (sum, call) => sum + call.specs.length,
            0,
          );
          expect(
            drainedSpecsThisFrame,
            `${archId} frame ${frame}: must drain at most 1 boss phase spec per active frame`,
          ).toBeLessThanOrEqual(1);
        }

        // Verify ALL shifted boss elements & summoned minions are now warm BEFORE Turn 3!
        const leadSpeciesId = spec.leadSpeciesIds[0]!;
        const bossVisual = resolveVisualClanForSpecies(leadSpeciesId, CONTENT_PACK);
        for (const shiftEl of expectedShifts) {
          expect(
            access.prewarmedStageCreatureKeys.has(
              `${leadSpeciesId}|${bossVisual.clan}|${shiftEl}|1`,
            ),
            `${archId}: shifted boss element ${shiftEl} must be warm on stageCtx before Turn 3`,
          ).toBe(true);
          expect(
            access.railSpriteCache.has(`${leadSpeciesId}|${bossVisual.clan}|${shiftEl}|left`),
            `${archId}: shifted boss element ${shiftEl} rail sprite must be cached before Turn 3`,
          ).toBe(true);
        }
        for (const summonId of expectedSummons) {
          const sumVis = resolveVisualClanForSpecies(summonId, CONTENT_PACK);
          expect(
            access.prewarmedStageCreatureKeys.has(`${summonId}|${sumVis.clan}|${sumVis.element}|0`),
            `${archId}: summon ${summonId} must be warm on stageCtx before Turn 3`,
          ).toBe(true);
          expect(
            access.railSpriteCache.has(`${summonId}|${sumVis.clan}|${sumVis.element}|left`),
            `${archId}: summon ${summonId} left-facing rail sprite must be cached before Turn 3`,
          ).toBe(true);
        }

        // Simulate Turn 3 Phase 2 transition (shift element + summon minion simultaneously!)
        const firstShift = expectedShifts[0];
        const firstSummon = expectedSummons[0];
        const bossP1Enemy = bossRunP1.battle!.enemies[0]!;
        const nextEnemies = [
          firstShift !== undefined ? { ...bossP1Enemy, element: firstShift } : bossP1Enemy,
        ];
        if (firstSummon !== undefined) {
          const sumSp = CONTENT_PACK.species.find((s) => s.id === firstSummon)!;
          nextEnemies.push({
            uid: `summon_${firstSummon}_1`,
            speciesId: sumSp.id,
            clan: sumSp.clan,
            element: sumSp.element,
            level: spec.floor,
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
            skillIds: [...sumSp.skillIds],
            row: 'back',
          });
        }
        const bossRunT3: RunState = {
          ...bossRunP1,
          tick: bossRunP1.tick + 2,
          battle: {
            ...bossRunP1.battle!,
            turn: 3,
            enemies: nextEnemies,
            bossState: {
              ...bossRunP1.battle!.bossState!,
              phase: 2,
              summonCount: firstSummon !== undefined ? 1 : 0,
            },
          },
        };

        prewarmSpyState.calls.length = 0;
        const canvasesBeforeT3 = env.createdCanvases.length;
        access.runState = bossRunT3;
        access.updatePresentationState(
          { type: 'use_skill', skillIndex: 2 },
          bossRunP1,
          bossRunT3,
          null,
        );

        expect(
          prewarmSpyState.calls.length,
          `${archId}: Turn-3 Phase 2 shift+summon must perform 0 synchronous prewarmCreatureRenderer calls`,
        ).toBe(0);
        expect(
          env.createdCanvases.length - canvasesBeforeT3,
          `${archId}: Turn-3 Phase 2 shift+summon must allocate 0 cold 28x28 rail canvases`,
        ).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });

  it('still warms upcoming f5_warden_brazier P2/P3 & ember_candle stageCtx gradients (without exceeding 32 railSpriteCache entries) when railSpriteCache is already at 32/32 cap on F5 Boss entry', () => {
    const { scene, access } = bootScene();
    try {
      const bossRunP1 = buildSyntheticBossRun('f5_warden_brazier');

      // Fill railSpriteCache to 32/32 with earlier-floor roamers (contract from R132-3: cap=32 is respected)
      access.railSpriteCache.clear();
      for (let i = 0; i < 32; i += 1) {
        const c = new FakeElement('canvas');
        c.width = 28;
        c.height = 28;
        access.railSpriteCache.set(
          `stale_roamer_${i}|corrode|water|left`,
          c as unknown as HTMLCanvasElement,
        );
      }
      expect(access.railSpriteCache.size).toBe(32);

      access.pendingGpuWarmupStage = 0;
      access.prewarmedStageCreatureKeys.clear();
      access.runState = bossRunP1;
      access.refreshViewModel();
      access.pendingBattleBackdropPrebake = false;
      access.deferredWarmupPauseFrames = 0;
      access.flushPendingPrewarmForBattle(bossRunP1);

      for (let frame = 0; frame < 8; frame += 1) {
        access.stageDirty = false;
        access.update(2000 + frame * 16.67, 16.67);
      }

      // railSpriteCache never exceeds 32 entries, while stageCtx gradients for P2/P3 + summon ARE warmed!
      expect(access.railSpriteCache.size).toBeLessThanOrEqual(32);
      expect(access.prewarmedStageCreatureKeys.has('ember_brazier|ember|fire|1')).toBe(true);
      expect(access.prewarmedStageCreatureKeys.has('ember_brazier|ember|earth|1')).toBe(true);
      expect(access.prewarmedStageCreatureKeys.has('ember_candle|ember|fire|0')).toBe(true);

      // Turn 3 shift+summon incurs 0 synchronous prewarmCreatureRenderer calls!
      const sumSp = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;
      const bossRunT3: RunState = {
        ...bossRunP1,
        tick: bossRunP1.tick + 2,
        battle: {
          ...bossRunP1.battle!,
          turn: 3,
          enemies: [
            { ...bossRunP1.battle!.enemies[0]!, element: 'fire' },
            {
              uid: 'summon_ember_candle_1',
              speciesId: sumSp.id,
              clan: sumSp.clan,
              element: sumSp.element,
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
              skillIds: [...sumSp.skillIds],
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
      access.runState = bossRunT3;
      access.updatePresentationState({ type: 'use_skill', skillIndex: 2 }, bossRunP1, bossRunT3, null);
      expect(prewarmSpyState.calls.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. BattleVfxDirector Boot Warmup Covers triggerBossChargeInterrupt
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] 3. ExploreScene boot GPU warmup covers boss_interrupt_ring', () => {
  it('warms BattleVfxDirector triggerBossChargeInterrupt in Stage 17/18 without increasing GPU_WARMUP_TOTAL_STAGES', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(src).toContain('const GPU_WARMUP_TOTAL_STAGES = 27;');
    const stage17Start = src.indexOf('} else if (stage === 17) {');
    const stage19Start = src.indexOf('} else if (stage === 19) {');
    expect(stage17Start).toBeGreaterThan(0);
    expect(stage19Start).toBeGreaterThan(stage17Start);
    const vfxWarmupSlice = src.slice(stage17Start, stage19Start);
    expect(
      vfxWarmupSlice,
      'Stage 17/18 VFX warmup must prewarm triggerBossChargeInterrupt (boss_interrupt_ring)',
    ).toContain('warmVfx.triggerBossChargeInterrupt(');
  });
});

// =============================================================================
// 4. Fail-Closed Safety: Malformed / Proxy / Missing bossState or Null Summon
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] 4. Fail-closed safety on malformed/Proxy/missing bossState', () => {
  it('never throws on missing, malformed, hostile Proxy, or revoked Proxy bossState and falls back to floor+encounterId+leadSpeciesId', () => {
    const { scene, access } = bootScene();
    try {
      const validRun = buildSyntheticBossRun('f5_warden_brazier');

      // (a) Missing bossState -> still prewarms f5_warden_brazier shifted elements & ember_candle!
      const missingBossStateRun: RunState = {
        ...validRun,
        battle: {
          ...validRun.battle!,
          bossState: undefined,
        },
      };
      const specsMissing = collectFloorPrewarmCreatureSpecs(missingBossStateRun, null, CONTENT_PACK);
      expect(specsMissing.some((s) => s.speciesId === 'ember_candle' && s.facing === 'left')).toBe(
        true,
      );
      expect(
        specsMissing.some(
          (s) => s.speciesId === 'ember_brazier' && s.element === 'fire' && s.isBoss === true,
        ),
      ).toBe(true);
      expect(() => access.flushPendingPrewarmForBattle(missingBossStateRun)).not.toThrow();

      // (b) Malformed bossState fields (__proto__, null, numeric archetypeId, non-string bossUid)
      const malformedBossStateRun = {
        ...validRun,
        battle: {
          ...validRun.battle!,
          bossState: {
            bossUid: 12345,
            archetypeId: '__proto__',
            phase: Number.NaN,
          },
        },
      } as unknown as RunState;
      expect(() =>
        collectFloorPrewarmCreatureSpecs(malformedBossStateRun, null, CONTENT_PACK),
      ).not.toThrow();
      expect(() => access.flushPendingPrewarmForBattle(malformedBossStateRun)).not.toThrow();

      // (c) Hostile Proxy bossState whose getters throw
      const hostileBossState = new Proxy(
        {},
        {
          get() {
            throw new Error('hostile bossState proxy getter');
          },
        },
      );
      const hostileBossStateRun = {
        ...validRun,
        battle: {
          ...validRun.battle!,
          bossState: hostileBossState,
        },
      } as unknown as RunState;
      let hostileSpecs: CreatureRenderSpec[] = [];
      expect(() => {
        hostileSpecs = collectFloorPrewarmCreatureSpecs(hostileBossStateRun, null, CONTENT_PACK);
      }).not.toThrow();
      expect(
        hostileSpecs.some((s) => s.speciesId === 'ember_candle' && s.facing === 'left'),
        'hostile Proxy bossState must fail closed and fall back to encounterId/leadSpeciesId prewarm',
      ).toBe(true);
      expect(() => access.flushPendingPrewarmForBattle(hostileBossStateRun)).not.toThrow();
      expect(() => access.enqueueUpcomingBossPhasePrewarmSpecs(hostileBossStateRun)).not.toThrow();

      // (d) Revoked Proxy bossState + sparse/null enemies + hostile enemy entry
      const revocable = Proxy.revocable({}, {});
      revocable.revoke();
      const sparseEnemies = new Array(3);
      sparseEnemies[0] = validRun.battle!.enemies[0];
      sparseEnemies[1] = null;
      sparseEnemies[2] = new Proxy(
        {},
        {
          get() {
            throw new Error('hostile enemy proxy');
          },
        },
      );
      const revokedAndSparseRun = {
        ...validRun,
        battle: {
          ...validRun.battle!,
          bossState: revocable.proxy,
          enemies: sparseEnemies,
        },
      } as unknown as RunState;
      expect(() =>
        collectFloorPrewarmCreatureSpecs(revokedAndSparseRun, null, CONTENT_PACK),
      ).not.toThrow();
      expect(() => access.flushPendingPrewarmForBattle(revokedAndSparseRun)).not.toThrow();

      // (e) Null/missing summon species in content pack (degrades cleanly without crashing)
      const nullSummonContent = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.filter((s) => s.id !== 'ember_candle'),
      };
      expect(() =>
        collectFloorPrewarmCreatureSpecs(validRun, null, nullSummonContent),
      ).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. [Audit 5c400ba1 R1 -> R2] P1-1, P1-2, P2-1 + Coalesced P2+P3 Metrics
// =============================================================================

describe('[Audit 5c400ba1 R2] P1-1 pause-frame honoring, P1-2 revoked/sparse arrays, P2-1 lifecycle resets & coalesced metrics', () => {
  it('[P1-1] respects deferredWarmupPauseFrames=1 & 2 when battleEntrance is inactive and hasActiveVfx===false (post-skipBattleEntrance) with zero double-decrement or premature drain', () => {
    for (const initialPause of [1, 2] as const) {
      const { scene, access } = bootScene();
      try {
        const bossRun = buildSyntheticBossRun('f5_warden_brazier');
        access.pendingGpuWarmupStage = 0;
        access.pendingFloorPrewarmSpecs = [];
        access.pendingFloorPrewarmIndex = 0;
        access.prewarmedStageCreatureKeys.clear();
        access.railSpriteCache.clear();
        access.battleEntrance.reset();
        access.vfx.clear(true);
        access.pendingBattleBackdropPrebake = false;
        access.battleTurnCadenceRemainingSec = 0;
        access.battleOutroRemainingSec = 0;

        access.runState = bossRun;
        access.refreshViewModel();
        access.flushPendingPrewarmForBattle(bossRun);
        const queuedBefore = access.pendingFloorPrewarmSpecs.length;
        expect(queuedBefore).toBeGreaterThan(0);
        expect(access.pendingBossPhasePrewarmCount).toBeGreaterThan(0);

        access.deferredWarmupPauseFrames = initialPause;
        prewarmSpyState.calls.length = 0;

        // Every armed pause frame must decrement strictly by 1 and drain 0 specs!
        for (let stepIdx = 0; stepIdx < initialPause; stepIdx += 1) {
          access.stageDirty = false;
          access.update(3000 + stepIdx * 16.67, 16.67);
          expect(
            prewarmSpyState.calls.length,
            `pause=${initialPause} tick ${stepIdx + 1}: must NOT drain boss phase specs on paused cooldown frame`,
          ).toBe(0);
          expect(
            access.pendingFloorPrewarmIndex,
            `pause=${initialPause} tick ${stepIdx + 1}: queue index must stay 0 while paused`,
          ).toBe(0);
          expect(
            access.deferredWarmupPauseFrames,
            `pause=${initialPause} tick ${stepIdx + 1}: must decrement strictly by 1 (no double-decrement)`,
          ).toBe(initialPause - stepIdx - 1);
        }

        // Next non-redraw idle tick after pause frames reach 0 drains strictly 1 boss phase spec cleanly
        // (advance up to 2 ticks in case the 24Hz idle animation accumulator fired redrawStage on tick 3)
        for (let post = 0; post < 2 && access.pendingFloorPrewarmIndex === 0; post += 1) {
          access.stageDirty = false;
          access.update(3100 + post * 16.67, 16.67);
        }
        expect(
          access.pendingFloorPrewarmIndex,
          `pause=${initialPause}: post-pause tick should drain strictly 1 boss phase spec`,
        ).toBe(1);
      } finally {
        scene.dispose();
      }
    }
  });

  it('[P1-2] survives revoked enemies & party.members Proxies and completes <20ms on 20_000_000-element sparse arrays across all 4 prewarm functions', () => {
    const { scene, access } = bootScene();
    try {
      const validRun = buildSyntheticBossRun('f5_warden_brazier');

      // (a) Revoked enemies Proxy + revoked party.members Proxy
      const revEnemies = Proxy.revocable([], {});
      revEnemies.revoke();
      const revMembers = Proxy.revocable([], {});
      revMembers.revoke();
      const revokedArraysRun = {
        ...validRun,
        party: { ...validRun.party, members: revMembers.proxy },
        battle: { ...validRun.battle!, enemies: revEnemies.proxy },
      } as unknown as RunState;

      expect(() =>
        collectFloorPrewarmCreatureSpecs(revokedArraysRun, null, CONTENT_PACK),
      ).not.toThrow();
      expect(() => access.buildBattleCombatantPrewarmSig(revokedArraysRun)).not.toThrow();
      expect(() => access.flushPendingPrewarmForBattle(revokedArraysRun)).not.toThrow();
      expect(() => access.enqueueUpcomingBossPhasePrewarmSpecs(revokedArraysRun)).not.toThrow();

      // (b) Hostile Proxy element inside party.members + 20_000_000-length sparse arrays (must stay < 20ms!)
      const hugeSparseMembers = new Array(20_000_000);
      hugeSparseMembers[0] = validRun.party.members[0];
      hugeSparseMembers[1] = new Proxy(
        {},
        {
          get() {
            throw new Error('hostile party member proxy');
          },
        },
      );
      const hugeSparseEnemies = new Array(20_000_000);
      hugeSparseEnemies[0] = validRun.battle!.enemies[0];
      const sparseRun = {
        ...validRun,
        party: { ...validRun.party, members: hugeSparseMembers },
        battle: { ...validRun.battle!, enemies: hugeSparseEnemies },
      } as unknown as RunState;

      // Pre-warm surfaces/stage metrics once before timing the 20M sparse array scan itself
      // so cold first-time JIT/battle-surface setup doesn't confound O(1) bounded-loop timing.
      access.flushPendingPrewarmForBattle(validRun);

      const t0 = performance.now();
      let specs: CreatureRenderSpec[] = [];
      expect(() => {
        specs = collectFloorPrewarmCreatureSpecs(sparseRun, null, CONTENT_PACK);
      }).not.toThrow();
      expect(() => access.buildBattleCombatantPrewarmSig(sparseRun)).not.toThrow();
      expect(() => access.flushPendingPrewarmForBattle(sparseRun)).not.toThrow();
      expect(() => access.enqueueUpcomingBossPhasePrewarmSpecs(sparseRun)).not.toThrow();
      const elapsedMs = performance.now() - t0;

      expect(
        elapsedMs,
        `20M sparse party.members/battle.enemies prewarm must complete in < 20ms (took ${elapsedMs.toFixed(2)}ms)`,
      ).toBeLessThan(20);
      expect(specs.some((s) => s.speciesId === 'ember_candle' && s.facing === 'left')).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1] resets pendingBossPhasePrewarmCount cleanly on non-terminal battle->explore exit, empty-upcoming re-enqueue, and direct canvas contextrestored', () => {
    const { scene, access } = bootScene();
    try {
      const bossRun = buildSyntheticBossRun('f5_warden_brazier');

      // (a) Non-terminal battle -> explore exit clears pendingBossPhasePrewarmCount
      access.prewarmedStageCreatureKeys.clear();
      access.railSpriteCache.clear();
      access.runState = bossRun;
      access.refreshViewModel();
      access.flushPendingPrewarmForBattle(bossRun);
      expect(access.pendingBossPhasePrewarmCount).toBeGreaterThan(0);

      const exploreExitRun: RunState = {
        ...bossRun,
        phase: 'explore',
        battle: null,
        lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 0 }],
      };
      access.runState = exploreExitRun;
      access.updatePresentationState({ type: 'flee' }, bossRun, exploreExitRun, null);
      expect(
        access.pendingBossPhasePrewarmCount,
        'battle -> explore exit must reset pendingBossPhasePrewarmCount to 0',
      ).toBe(0);

      // (b) enqueueUpcomingBossPhasePrewarmSpecs early return (upcoming.length === 0) clears stale count
      access.runState = bossRun;
      access.refreshViewModel();
      access.flushPendingPrewarmForBattle(bossRun);
      // Mark all boss specs warm on stageCtx & railSpriteCache, then seed a stale positive count
      const bossOnlyState: RunState = {
        ...bossRun,
        party: { ...bossRun.party, members: [] },
        dungeon: { ...bossRun.dungeon, encounters: [], eliteTrials: [] },
      };
      for (const spec of collectFloorPrewarmCreatureSpecs(bossOnlyState, null, CONTENT_PACK)) {
        access.prewarmedStageCreatureKeys.add(
          `${spec.speciesId}|${spec.clan}|${spec.element}|${spec.isBoss ? 1 : 0}`,
        );
        const railFacing = spec.facing === 'right' ? 'right' : 'left';
        access.railSpriteCache.set(
          `${spec.speciesId}|${spec.clan}|${spec.element}|${railFacing}`,
          new FakeElement('canvas') as unknown as HTMLCanvasElement,
        );
      }
      access.pendingBossPhasePrewarmCount = 3;
      access.enqueueUpcomingBossPhasePrewarmSpecs(bossRun);
      expect(
        access.pendingBossPhasePrewarmCount,
        'enqueueUpcomingBossPhasePrewarmSpecs with 0 upcoming specs must reset pendingBossPhasePrewarmCount to 0',
      ).toBe(0);

      // (c) handleDirectCanvasContextRestored clears pendingFloorPrewarmSpecs, index, and pendingBossPhasePrewarmCount
      access.usingDirectGameCanvas = true;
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
      access.pendingBossPhasePrewarmCount = 1;
      access.handleDirectCanvasContextRestored();
      expect(access.pendingFloorPrewarmSpecs).toHaveLength(0);
      expect(access.pendingFloorPrewarmIndex).toBe(0);
      expect(access.pendingBossPhasePrewarmCount).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[Bonus] prewarmBossStageMetrics covers coalesced P2+P3 phase plaques & cleanse detail tags within <= 200 measureText calls', () => {
    const skiaFill = new Set<string>();
    const skiaStroke = new Set<string>();
    for (let s = 0; s < BOSS_STAGE_PREWARM_SLICE_COUNT; s += 1) {
      const warmRec = createInstrumentedCanvas(skiaFill, skiaStroke);
      prewarmBossStageGraphics(warmRec.ctx, VIEWPORT.width, VIEWPORT.height, s);
    }

    const stageRec = createInstrumentedCanvas(skiaFill, skiaStroke);
    prewarmBossStageMetrics(stageRec.ctx);
    expect(stageRec.measureCalls).toBeLessThanOrEqual(200);

    stageRec.resetFrameTelemetry();
    stageRec.beginColdGlyphTracking();

    const dir = new BossStageDirector({ reducedMotion: false });
    // Coalesced P1->P2->P3 for f5_warden_brazier
    dir.reset();
    dir.beginStep();
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '赤炉焚渊',
      detailTag: '护盾 +40 · 速度 +7 · 净异留虚弱',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 1,
    });
    dir.triggerPhaseChange({
      fromPhase: 2,
      toPhase: 3,
      phaseTitle: '终夜融炉',
      detailTag: '护盾 +36 · 速度 +2 · 净异留虚弱',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 2,
    });
    dir.update(120);
    dir.drawOverlay(stageRec.ctx, VIEWPORT.width, VIEWPORT.height);

    // Coalesced P1->P2->P3 for f5_abyss_fume
    dir.reset();
    dir.beginStep();
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '浊潮返噬',
      detailTag: '护盾 +40 · 速度 +2 · 净异留虚弱',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 3,
    });
    dir.triggerPhaseChange({
      fromPhase: 2,
      toPhase: 3,
      phaseTitle: '终夜归瘴',
      detailTag: '护盾 +24 · 速度 +2 · 净异留虚弱',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 4,
    });
    dir.update(120);
    dir.drawOverlay(stageRec.ctx, VIEWPORT.width, VIEWPORT.height);

    expect(stageRec.coldGlyphMisses).toEqual([]);
    expect(
      stageRec.measureHistory,
      `0 cold measureText misses on coalesced F5 P2+P3 banners (got ${stageRec.measureHistory.map((m) => m.text).join(' | ')})`,
    ).toEqual([]);
  });
});
