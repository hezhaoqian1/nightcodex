import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with controllable live-rAF loop & spyable CanvasTexture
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
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import { releaseBossStageContextCaches } from '../src/render/bossStage';
import * as storageModule from '../src/save/storage';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  type MetaProgress,
} from '../src/save/storage';
import {
  ExploreScene,
  type DeferredBattleTurnAction,
} from '../src/scenes/ExploreScene';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type Direction,
  type EncounterNode,
  type Input,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM, Canvas2D & Storage Harness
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
  public querySelector(sel: string): FakeElement | null {
    const matches = this.querySelectorAll(sel);
    return matches[0] ?? null;
  }
  public querySelectorAll(sel: string): FakeElement[] {
    const result: FakeElement[] = [];
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (cls !== null && child.classList.contains(cls)) {
          result.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return result;
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, this.width || 64, this.height || 24);
  }
  public getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' ? createMockCanvas2D() : null;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly doc: {
    hidden: boolean;
    visibilityState: 'visible' | 'hidden';
    activeElement: unknown;
    body: FakeElement;
    createElement: (tag: string) => FakeElement;
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  };
  readonly store: Map<string, string>;
  readonly setItemKeys: string[];
  readonly removeItemKeys: string[];
  restore(): void;
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'localStorage',
  'HTMLElement',
  'HTMLButtonElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: InstalledEnv | null = null;

function installEnv(search = '?new=1&seed=16001'): InstalledEnv {
  activeEnv?.restore();
  activeEnv = null;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);

  const store = new Map<string, string>();
  const setItemKeys: string[] = [];
  const removeItemKeys: string[] = [];
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setItemKeys.push(k);
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      removeItemKeys.push(k);
      store.delete(k);
    },
  };

  let rafSeq = 1;
  const rafMap = new Map<number, FrameRequestCallback>();
  const requestAnimationFrameFn = (cb: FrameRequestCallback): number => {
    const id = rafSeq++;
    rafMap.set(id, cb);
    return id;
  };
  const cancelAnimationFrameFn = (id: number): void => {
    rafMap.delete(id);
  };

  const doc = {
    hidden: false,
    visibilityState: 'visible' as 'visible' | 'hidden',
    activeElement: body as unknown,
    body,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    location: { search },
    localStorage: storage,
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: requestAnimationFrameFn,
    cancelAnimationFrame: cancelAnimationFrameFn,
  };

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: requestAnimationFrameFn,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: cancelAnimationFrameFn,
    configurable: true,
    writable: true,
  });

  let restored = false;
  const env: InstalledEnv = {
    host,
    doc,
    store,
    setItemKeys,
    removeItemKeys,
    restore() {
      if (restored) {
        return;
      }
      restored = true;
      rafMap.clear();
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
      if (activeEnv === env) {
        activeEnv = null;
      }
    },
  };
  activeEnv = env;
  return env;
}

interface ExploreSceneR160Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  isPreview: boolean;
  sceneCreated: boolean;
  cleanedUp: boolean;
  stageDirty: boolean;
  runSaveDirty: boolean;
  runSaveFailed: boolean;
  metaSaveDirty: boolean;
  metaSaveFailed: boolean;
  saveWriteFailed: boolean;
  pendingRunSaveTimer: ReturnType<typeof setTimeout> | null;
  pendingMetaSaveTimer: ReturnType<typeof setTimeout> | null;
  battleTurnCadenceRemainingSec: number;
  battleTurnCadenceArmedSec: number;
  battleTurnCadenceStateKey: string | null;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  pendingFloorPrewarmSpecs: unknown[];
  pendingFloorPrewarmIndex: number;
  deferredWarmupPauseFrames: number;
  update(time: number, delta: number): void;
  redrawStage(): void;
  refreshViewModel(): void;
  flushDeferredBattleTurnAction(): void;
  hasDeferredBossPhaseTransitionEvent(state: RunState | null | undefined): boolean;
  persistProgressAfterStep(prevState: RunState, nextState: RunState, input: Input): void;
  handlePageHide: () => void;
  handleVisibilityChange: () => void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function bootLiveScene(loopRunning = true): {
  readonly env: InstalledEnv;
  readonly scene: ExploreScene;
  readonly access: ExploreSceneR160Access;
} {
  const env = installEnv('?new=1&seed=16001');
  phaserMockState.loopRunning = loopRunning;
  phaserMockState.nextStageCtx = createMockCanvas2D();
  phaserMockState.refreshCount = 0;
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
  const access = scene as unknown as ExploreSceneR160Access;
  return { env, scene, access };
}

/**
 * Descends cleanly from Floor 1 -> Floor 5 via real sim steps, enters a genuine
 * Floor 5 `f5_warden_brazier` boss encounter (`leadSpeciesIds[0]`), and advances
 * real Phase 1 battle turns to produce:
 * - `highHpState`: a real Phase 1 state where `use_skill(0)` stays in Phase 1 (routine turn)
 * - `preP2State`: the exact real Phase 1 state where `use_skill(0)` crosses <= 60% HP and
 *   emits `boss_phase_changed(1->2)` + `boss_element_shifted` + `boss_summoned(ember_candle)`,
 *   100% valid for `saveRunState()` / `loadRunSave()` anti-forgery verification!
 */
let cachedF5BossStates: {
  readonly highHpState: RunState;
  readonly preP2State: RunState;
  readonly p2SkillInput: Input;
} | null = null;

function getRealF5WardenBrazierStates(): {
  readonly highHpState: RunState;
  readonly preP2State: RunState;
  readonly p2SkillInput: Input;
} {
  if (cachedF5BossStates !== null) {
    return cachedF5BossStates;
  }
  const spec = getBossArchetypeSpec('f5_warden_brazier')!;
  const leadSpeciesId = spec.leadSpeciesIds[0]!;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];

  let state = createRun(16055, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });

  for (let f = 1; f < 5; f += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }

  // Ensure ember_candle (f5_warden_brazier P2 summon) is genuinely unseen before P2
  const cleanedEntries = { ...state.codex.entries };
  delete cleanedEntries.ember_candle;
  state = {
    ...state,
    codex: {
      ...state.codex,
      entries: cleanedEntries,
    },
    party: {
      ...state.party,
      members: state.party.members.map((m) => ({
        ...m,
        hp: m.maxHp,
      })),
    },
  };

  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error('Missing unresolved Floor 5 boss encounter');
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const { width, height, tiles } = state.dungeon;
  let entered: RunState | null = null;
  for (const d of dirs) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const candidate = step(
      { ...state, dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters } },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (
      candidate.phase === 'battle' &&
      candidate.battle?.bossState?.archetypeId === 'f5_warden_brazier'
    ) {
      entered = candidate;
      break;
    }
  }
  if (entered === null) {
    throw new Error('Failed to enter Floor 5 f5_warden_brazier boss battle');
  }

  const highHpState = entered;
  // Find the exact boss HP just above the 65% Phase 2 threshold so one real use_skill(0)
  // cleanly crosses P1->P2 (emitting boss_phase_changed + boss_element_shifted + boss_summoned)
  // without triggering an ally faint on the same turn.
  const leadBoss = entered.battle!.enemies[0]!;
  const p2ThresholdHp = Math.floor((leadBoss.maxHp * 6500) / 10000);
  const preP2Candidate: RunState = {
    ...entered,
    party: {
      ...entered.party,
      members: entered.party.members.map((m) => ({
        ...m,
        hp: m.maxHp,
        shield: 120,
      })),
    },
    battle: {
      ...entered.battle!,
      enemies: entered.battle!.enemies.map((e, idx) =>
        idx === 0
          ? {
              ...e,
              hp: p2ThresholdHp + 2,
              shield: 0,
            }
          : e,
      ),
    },
  };
  const skillInput: Input = { type: 'use_skill', skillIndex: 0 };
  const probeNext = step(preP2Candidate, skillInput, CONTENT_PACK);
  if (
    probeNext.phase !== 'battle' ||
    probeNext.battle?.bossState?.phase !== 2 ||
    !probeNext.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 2) ||
    !probeNext.lastEvents.some((e) => e.type === 'boss_summoned') ||
    probeNext.lastEvents.some(
      (e) =>
        e.type === 'unit_fainted' ||
        e.type === 'pact_resolved' ||
        e.type === 'boss_defeated',
    )
  ) {
    throw new Error(
      `Unexpected Floor 5 f5_warden_brazier P1->P2 probe outcome: phase=${probeNext.phase}, bossPhase=${probeNext.battle?.bossState?.phase}, events=${probeNext.lastEvents.map((e) => e.type).join(',')}`,
    );
  }
  cachedF5BossStates = {
    highHpState,
    preP2State: preP2Candidate,
    p2SkillInput: skillInput,
  };
  return cachedF5BossStates;
}

function armDeferredBattleFlush(
  access: ExploreSceneR160Access,
  runState: RunState,
  action: DeferredBattleTurnAction = { kind: 'skill', skillIndex: 0 },
): void {
  access.runState = runState;
  access.refreshViewModel();
  access.battleTurnCadenceRemainingSec = 0.01;
  access.battleTurnCadenceArmedSec = 0.18;
  access.battleTurnCadenceStateKey = null;
  access.deferredBattleTurnAction = action;
  access.stageDirty = false;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  disposeCreatureCaches();
  releaseBossStageContextCaches();
  activeEnv?.restore();
  activeEnv = null;
  phaserMockState.nextStageCtx = null;
  phaserMockState.canvas = null;
  phaserMockState.refreshCount = 0;
  phaserMockState.loopRunning = true;
});

// =============================================================================
// 1. Fix #1: Deferred mid-battle boss phase transition 2-frame split
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] Fix #1: deferred mid-battle boss phase transition frame split', () => {
  it('splits redrawStage() to Frame N+1 on real F5 f5_warden_brazier P1->P2 deferred turn when live rAF is running, and emits zero sync localStorage writes on Frame N', () => {
    vi.useFakeTimers();
    const { env, scene, access } = bootLiveScene(true);
    try {
      const { preP2State: preP2Run } = getRealF5WardenBrazierStates();
      // Verify the real sim step stays in battle and emits boss_phase_changed + boss_element_shifted + boss_summoned
      const previewStep = step(preP2Run, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(previewStep.phase).toBe('battle');
      expect(previewStep.lastEvents.some((e) => e.type === 'boss_phase_changed')).toBe(true);
      expect(previewStep.lastEvents.some((e) => e.type === 'boss_element_shifted')).toBe(true);
      expect(previewStep.lastEvents.some((e) => e.type === 'boss_summoned')).toBe(true);
      expect(previewStep.codex.entries.ember_candle?.seenCount).toBe(1);

      // Seed metaProgress at bestFloor=5 (as after descending to F5) so seen-only ember_candle stays non-critical
      access.persistRun = true;
      access.persistMeta = true;
      access.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        bestFloor: 5,
        codex: preP2Run.codex,
      };
      armDeferredBattleFlush(access, preP2Run, { kind: 'skill', skillIndex: 0 });
      access.pendingFloorPrewarmSpecs = [{ speciesId: 'echo_eave' }];
      access.pendingFloorPrewarmIndex = 0;
      access.deferredWarmupPauseFrames = 0;

      const redrawSpy = vi.spyOn(access, 'redrawStage');
      env.setItemKeys.length = 0;

      // Frame N (flush tick): dispatch() executes P1->P2, but redrawStage() MUST split to Frame N+1
      // AND zero synchronous RUN/META localStorage writes may run on the hot rAF tick!
      access.update(5000, 25);
      expect(access.runState?.phase).toBe('battle');
      expect(access.runState?.battle?.bossState?.phase).toBe(2);
      expect(access.deferredBattleTurnAction).toBeNull();
      expect(
        redrawSpy,
        'Deferred mid-battle F5 boss phase transition must skip same-tick redrawStage() on Frame N',
      ).toHaveBeenCalledTimes(0);
      expect(access.stageDirty).toBe(true);
      expect(
        access.pendingFloorPrewarmIndex,
        'Split boss phase transition tick must not drain deferred boot warmup',
      ).toBe(0);
      expect(
        env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY),
        'Live-rAF mid-battle boss_phase_changed-only turn must NOT synchronously write RUN_STORAGE_KEY',
      ).toHaveLength(0);
      expect(
        env.setItemKeys.filter((k) => k === META_STORAGE_KEY),
        'Live-rAF first-time seen ember_candle summon must NOT synchronously write META_STORAGE_KEY',
      ).toHaveLength(0);
      expect(access.runSaveDirty).toBe(true);
      expect(access.pendingRunSaveTimer).not.toBeNull();

      // Frame N+1 (16.7ms later): stageDirty === true executes redrawStage() cleanly once
      access.update(5017, 17);
      expect(
        redrawSpy,
        'Next rAF tick (Frame N+1) after deferred boss phase flush must run redrawStage() once',
      ).toHaveBeenCalledTimes(1);
      expect(access.stageDirty).toBe(false);

      // 350ms debounce flush persists both RUN and META cleanly
      vi.advanceTimersByTime(360);
      expect(env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY)).toHaveLength(1);
      expect(env.setItemKeys.filter((k) => k === META_STORAGE_KEY)).toHaveLength(1);
      expect(access.runSaveDirty).toBe(false);
      expect(access.metaSaveDirty).toBe(false);
      const loadedRun = loadRunSave();
      expect(loadedRun.status).toBe('ok');
      if (loadedRun.status === 'ok') {
        expect(loadedRun.data.state.battle?.bossState?.phase).toBe(2);
      }
      const loadedMeta = loadMetaSave();
      expect(loadedMeta.status).toBe('ok');
      if (loadedMeta.status === 'ok') {
        expect(loadedMeta.data.codex.entries.ember_candle?.seenCount).toBe(1);
      }
    } finally {
      scene.dispose();
    }
  });

  it('splits redrawStage() individually for boss_phase_changed, boss_summoned, and boss_element_shifted when live rAF is running', () => {
    const eventsToTest: readonly [string, SimEvent][] = [
      [
        'boss_phase_changed',
        {
          type: 'boss_phase_changed',
          bossUid: 'boss_f5_warden_brazier_0',
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 18,
          spdDelta: 2,
        },
      ],
      [
        'boss_summoned',
        {
          type: 'boss_summoned',
          bossUid: 'boss_f5_warden_brazier_0',
          summonedUid: 'summon_0',
          speciesId: 'ember_candle',
          row: 'back',
          scaleBp: 5400,
        },
      ],
      [
        'boss_element_shifted',
        {
          type: 'boss_element_shifted',
          bossUid: 'boss_f5_warden_brazier_0',
          fromElement: 'metal',
          toElement: 'fire',
          phase: 2,
        },
      ],
    ];

    for (const [label, ev] of eventsToTest) {
      const { scene, access } = bootLiveScene(true);
      try {
        const { highHpState: baseRun } = getRealF5WardenBrazierStates();
        armDeferredBattleFlush(access, baseRun);

        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = {
            ...baseRun,
            tick: baseRun.tick + 1,
            lastEvents: [ev],
          };
          access.stageDirty = true;
        });
        const redrawSpy = vi.spyOn(access, 'redrawStage');

        // Frame N: deferred boss transition event splits redrawStage() off Frame N
        access.update(6000, 25);
        expect(redrawSpy, `${label} must skip redrawStage() on Frame N`).toHaveBeenCalledTimes(0);
        expect(access.stageDirty, `${label} must retain stageDirty=true for Frame N+1`).toBe(true);

        // Frame N+1: redrawStage() runs cleanly once
        access.update(6017, 17);
        expect(redrawSpy, `${label} must execute redrawStage() once on Frame N+1`).toHaveBeenCalledTimes(1);
        expect(access.stageDirty).toBe(false);
      } finally {
        scene.dispose();
      }
    }
  });

  it('keeps routine non-phase-shift deferred battle -> battle turns immediate on Frame N AND keeps non-live (loopRunning=false) boss phase turns immediate', () => {
    // 1. Routine non-phase-shift deferred battle -> battle turn with live rAF running -> MUST redraw on Frame N
    {
      const { scene, access } = bootLiveScene(true);
      try {
        // Boss at full HP (300/300) so one basic skill stays in Phase 1 with NO phase shift
        const { highHpState: highHpRun } = getRealF5WardenBrazierStates();
        const preview = step(highHpRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        expect(preview.phase).toBe('battle');
        expect(
          preview.lastEvents.some(
            (e) =>
              e.type === 'boss_phase_changed' ||
              e.type === 'boss_summoned' ||
              e.type === 'boss_element_shifted',
          ),
        ).toBe(false);

        armDeferredBattleFlush(access, highHpRun, { kind: 'skill', skillIndex: 0 });
        const redrawSpy = vi.spyOn(access, 'redrawStage');

        access.update(7000, 25);
        expect(access.runState?.phase).toBe('battle');
        expect(access.deferredBattleTurnAction).toBeNull();
        expect(
          redrawSpy,
          'Routine non-phase-shift deferred battle -> battle turn must redraw immediately on Frame N',
        ).toHaveBeenCalledTimes(1);
        expect(access.stageDirty).toBe(false);
      } finally {
        scene.dispose();
      }
    }

    // 2. Non-live (isLiveRafLoopRunning() === false) deferred boss phase transition -> MUST redraw immediately on Frame N
    {
      const { scene, access } = bootLiveScene(false);
      try {
        const { preP2State: preP2Run } = getRealF5WardenBrazierStates();
        armDeferredBattleFlush(access, preP2Run, { kind: 'skill', skillIndex: 0 });
        const redrawSpy = vi.spyOn(access, 'redrawStage');

        access.update(8000, 25);
        expect(access.runState?.phase).toBe('battle');
        expect(access.runState?.battle?.bossState?.phase).toBe(2);
        expect(
          redrawSpy,
          'Non-live (loopRunning=false) deferred boss phase transition must stay immediate on Frame N',
        ).toHaveBeenCalledTimes(1);
        expect(access.stageDirty).toBe(false);
      } finally {
        scene.dispose();
      }
    }
  });
});

// =============================================================================
// 2. Fix #2: Live-rAF mid-battle boss_phase_changed-only saveRunState() deferral
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] Fix #2: live-rAF mid-battle boss_phase_changed saveRunState() deferral', () => {
  const BOSS_PHASE_EV: SimEvent = {
    type: 'boss_phase_changed',
    bossUid: 'boss_f5_warden_brazier_0',
    archetypeId: 'f5_warden_brazier',
    fromPhase: 1,
    toPhase: 2,
    shieldGained: 18,
    spdDelta: 2,
  };

  it('defers boss_phase_changed-only mid-battle saveRunState() off live rAF and flushes cleanly on debounce timer, pagehide, visibilitychange(hidden), and dispose', () => {
    const flushModes = ['timer', 'pagehide', 'visibilitychange', 'dispose'] as const;

    for (const mode of flushModes) {
      vi.useFakeTimers();
      const { env, scene, access } = bootLiveScene(true);
      try {
        const { preP2State: prevState } = getRealF5WardenBrazierStates();
        const nextState = step(prevState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        expect(nextState.phase).toBe('battle');
        expect(nextState.battle?.bossState?.phase).toBe(2);
        expect(nextState.lastEvents.some((e) => e.type === 'boss_phase_changed')).toBe(true);
        expect(
          nextState.lastEvents.some(
            (e) =>
              e.type === 'unit_fainted' ||
              e.type === 'pact_resolved' ||
              e.type === 'boss_defeated',
          ),
        ).toBe(false);

        access.isPreview = false;
        access.persistRun = true;
        access.persistMeta = false;
        access.runState = nextState;
        env.store.clear();
        env.setItemKeys.length = 0;

        access.persistProgressAfterStep(prevState, nextState, {
          type: 'use_skill',
          skillIndex: 0,
        });

        expect(
          env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY),
          `mode=${mode}: live-rAF mid-battle boss_phase_changed-only step must NOT write synchronously`,
        ).toHaveLength(0);
        expect(access.runSaveDirty).toBe(true);
        expect(access.pendingRunSaveTimer).not.toBeNull();

        if (mode === 'timer') {
          vi.advanceTimersByTime(360);
        } else if (mode === 'pagehide') {
          access.handlePageHide();
        } else if (mode === 'visibilitychange') {
          env.doc.hidden = true;
          env.doc.visibilityState = 'hidden';
          access.handleVisibilityChange();
        } else {
          scene.dispose();
        }

        expect(
          env.setItemKeys.filter((k) => k === RUN_STORAGE_KEY),
          `mode=${mode}: deferred boss_phase_changed save must persist cleanly on flush`,
        ).toHaveLength(1);
        expect(access.runSaveDirty).toBe(false);
        expect(access.pendingRunSaveTimer).toBeNull();

        const loaded = loadRunSave();
        expect(loaded.status, `mode=${mode}: persisted save must load ok`).toBe('ok');
        if (loaded.status === 'ok') {
          expect(loaded.data.state.tick).toBe(nextState.tick);
          expect(loaded.data.state.battle?.bossState?.phase).toBe(2);
        }
      } finally {
        scene.dispose();
      }
      vi.useRealTimers();
    }
  });

  it('keeps synchronous saveRunState() for non-live (loopRunning=false), unbooted (sceneCreated=false), phase/floor transitions, and any co-occurring critical event', () => {
    vi.useFakeTimers();

    // 1. Non-live booted scene (isLiveRafLoopRunning() === false) -> synchronous
    {
      const { scene, access } = bootLiveScene(false);
      const saveRunSpy = vi.spyOn(storageModule, 'saveRunState');
      try {
        const { preP2State: prevState } = getRealF5WardenBrazierStates();
        const nextState: RunState = {
          ...prevState,
          tick: prevState.tick + 1,
          lastEvents: [BOSS_PHASE_EV],
        };
        access.persistRun = true;
        access.persistMeta = false;
        access.runState = nextState;
        saveRunSpy.mockClear();

        access.persistProgressAfterStep(prevState, nextState, {
          type: 'use_skill',
          skillIndex: 2,
        });
        expect(
          saveRunSpy,
          'Non-live (loopRunning=false) boss_phase_changed must persist synchronously',
        ).toHaveBeenCalledTimes(1);
        expect(access.pendingRunSaveTimer).toBeNull();
      } finally {
        saveRunSpy.mockRestore();
        scene.dispose();
      }
    }

    // 2. Unbooted scene (sceneCreated === false, matching r123 direct unit-test contract) -> synchronous
    {
      installEnv('?new=1&seed=16002');
      phaserMockState.loopRunning = true;
      const scene = new ExploreScene();
      const access = scene as unknown as ExploreSceneR160Access;
      const saveRunSpy = vi.spyOn(storageModule, 'saveRunState');
      try {
        const { preP2State: prevState } = getRealF5WardenBrazierStates();
        const nextState: RunState = {
          ...prevState,
          tick: prevState.tick + 1,
          lastEvents: [BOSS_PHASE_EV],
        };
        access.isPreview = false;
        access.persistRun = true;
        access.persistMeta = false;
        access.runState = nextState;
        expect(access.sceneCreated).toBe(false);
        saveRunSpy.mockClear();

        access.persistProgressAfterStep(prevState, nextState, {
          type: 'use_skill',
          skillIndex: 2,
        });
        expect(
          saveRunSpy,
          'Unbooted scene (sceneCreated=false, no lifecycle listeners attached) must persist synchronously',
        ).toHaveBeenCalledTimes(1);
        expect(access.pendingRunSaveTimer).toBeNull();
      } finally {
        saveRunSpy.mockRestore();
        scene.dispose();
      }
    }

    // 3. Live booted scene with co-occurring critical events / phase change / floor change -> synchronous
    {
      const { scene, access } = bootLiveScene(true);
      const saveRunSpy = vi.spyOn(storageModule, 'saveRunState');
      try {
        const { preP2State: prevState } = getRealF5WardenBrazierStates();
        access.persistRun = true;
        access.persistMeta = false;

        const coCriticalEvents: readonly [string, SimEvent][] = [
          ['unit_fainted', { type: 'unit_fainted', uid: 'ally_0', side: 'player' }],
          [
            'pact_resolved',
            {
              type: 'pact_resolved',
              speciesId: 'ember_candle',
              succeeded: false,
              chanceBp: 3500,
              enraged: true,
            },
          ],
          [
            'boss_defeated',
            {
              type: 'boss_defeated',
              bossUid: 'boss_f5_warden_brazier_0',
              archetypeId: 'f5_warden_brazier',
              floor: 5,
              finalPhase: 2,
              outcome: 'slain',
              partyHealAmount: 10,
              relicRewardGranted: false,
            },
          ],
          [
            'shrine_claimed',
            {
              type: 'shrine_claimed',
              shrineId: 'shrine_0',
              relicId: 'ember_prism',
            } as unknown as SimEvent,
          ],
        ];

        for (const [label, extraEv] of coCriticalEvents) {
          const nextState: RunState = {
            ...prevState,
            tick: prevState.tick + 1,
            lastEvents: [BOSS_PHASE_EV, extraEv],
          };
          access.runState = nextState;
          saveRunSpy.mockClear();
          access.persistProgressAfterStep(prevState, nextState, {
            type: 'use_skill',
            skillIndex: 2,
          });
          expect(
            saveRunSpy,
            `Live-rAF boss_phase_changed + ${label} must persist synchronously`,
          ).toHaveBeenCalledTimes(1);
          expect(access.pendingRunSaveTimer).toBeNull();
        }

        // Phase change (battle -> explore) with boss_phase_changed -> synchronous
        const exitedBattle: RunState = {
          ...prevState,
          phase: 'explore',
          battle: null,
          tick: prevState.tick + 2,
          lastEvents: [BOSS_PHASE_EV],
        };
        access.runState = exitedBattle;
        saveRunSpy.mockClear();
        access.persistProgressAfterStep(prevState, exitedBattle, {
          type: 'use_skill',
          skillIndex: 2,
        });
        expect(saveRunSpy, 'battle -> explore transition must persist synchronously').toHaveBeenCalledTimes(1);

        // Floor transition with boss_phase_changed -> synchronous
        const floorChanged: RunState = {
          ...prevState,
          floor: prevState.floor + 1,
          tick: prevState.tick + 3,
          lastEvents: [BOSS_PHASE_EV],
        };
        access.runState = floorChanged;
        saveRunSpy.mockClear();
        access.persistProgressAfterStep(prevState, floorChanged, {
          type: 'use_skill',
          skillIndex: 2,
        });
        expect(saveRunSpy, 'floor transition must persist synchronously').toHaveBeenCalledTimes(1);
      } finally {
        saveRunSpy.mockRestore();
        scene.dispose();
      }
    }
  });
});

// =============================================================================
// 3. Adversarial safety: sparse new Array(1e7) & revoked Proxy lastEvents
// =============================================================================

describe('[QA-Perf-F5WardenBrazierP2-54ms] Adversarial boss-phase check safety & protected anchors', () => {
  it('never throws or stalls on sparse new Array(1e7), revoked Proxy lastEvents, revoked Proxy element, or throwing getters', () => {
    const { scene, access } = bootLiveScene(true);
    try {
      const { highHpState: baseRun } = getRealF5WardenBrazierStates();

      // 1. Huge empty sparse new Array(1e7) -> bounded <= 64 scan, < 50ms, no throw, no false split
      {
        const sparseHuge = new Array<SimEvent>(1e7);
        sparseHuge[9_999_999] = {
          type: 'boss_phase_changed',
          bossUid: 'boss_0',
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 10,
          spdDelta: 1,
        };
        armDeferredBattleFlush(access, baseRun);
        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = {
            ...baseRun,
            tick: baseRun.tick + 1,
            lastEvents: sparseHuge,
          };
          access.stageDirty = true;
        });
        const redrawSpy = vi.spyOn(access, 'redrawStage');
        const t0 = performance.now();
        expect(() => access.update(9000, 25)).not.toThrow();
        const elapsedMs = performance.now() - t0;
        expect(elapsedMs, 'sparse 1e7 scan must finish well under 50ms').toBeLessThan(50);
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        redrawSpy.mockRestore();
      }

      // 2. Sparse array with boss_phase_changed within first 64 indices -> still splits safely
      {
        const sparseWithinCap = new Array<SimEvent>(1e7);
        sparseWithinCap[12] = {
          type: 'boss_phase_changed',
          bossUid: 'boss_0',
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 10,
          spdDelta: 1,
        };
        armDeferredBattleFlush(access, baseRun);
        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = {
            ...baseRun,
            tick: baseRun.tick + 2,
            lastEvents: sparseWithinCap,
          };
          access.stageDirty = true;
        });
        const redrawSpy = vi.spyOn(access, 'redrawStage');
        expect(() => access.update(9100, 25)).not.toThrow();
        expect(redrawSpy).toHaveBeenCalledTimes(0);
        expect(access.stageDirty).toBe(true);
        access.update(9117, 17);
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        redrawSpy.mockRestore();
      }

      // 3. Revoked Proxy postFlushState.lastEvents -> never throws, falls back to normal redraw
      {
        const revoked = Proxy.revocable<SimEvent[]>([], {});
        revoked.revoke();
        armDeferredBattleFlush(access, baseRun);
        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = {
            ...baseRun,
            tick: baseRun.tick + 3,
            lastEvents: revoked.proxy,
          };
          access.stageDirty = true;
        });
        const redrawSpy = vi.spyOn(access, 'redrawStage');
        expect(() => access.update(9200, 25)).not.toThrow();
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        redrawSpy.mockRestore();
      }

      // 4. Revoked Proxy element at index 0 + boss_summoned at index 1 -> isolates throw & still splits
      {
        const revokedEl = Proxy.revocable<Record<string, unknown>>({}, {});
        revokedEl.revoke();
        const mixedEvents = [
          revokedEl.proxy as unknown as SimEvent,
          {
            type: 'boss_summoned',
            bossUid: 'boss_0',
            summonedUid: 'summon_0',
            speciesId: 'ember_candle',
            row: 'back',
            scaleBp: 5400,
          } as SimEvent,
        ];
        armDeferredBattleFlush(access, baseRun);
        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = {
            ...baseRun,
            tick: baseRun.tick + 4,
            lastEvents: mixedEvents,
          };
          access.stageDirty = true;
        });
        const redrawSpy = vi.spyOn(access, 'redrawStage');
        expect(() => access.update(9300, 25)).not.toThrow();
        expect(redrawSpy).toHaveBeenCalledTimes(0);
        expect(access.stageDirty).toBe(true);
        access.update(9317, 17);
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        redrawSpy.mockRestore();
      }

      // 5. Throwing getter on postFlushState.lastEvents and throwing getter on ev.type -> never throws
      {
        const throwingLastEventsRun = { ...baseRun, tick: baseRun.tick + 5 } as RunState;
        Object.defineProperty(throwingLastEventsRun, 'lastEvents', {
          get() {
            throw new Error('hostile lastEvents getter');
          },
          configurable: true,
        });
        armDeferredBattleFlush(access, baseRun);
        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = throwingLastEventsRun;
          access.stageDirty = true;
        });
        const redrawSpy = vi.spyOn(access, 'redrawStage');
        expect(() => access.update(9400, 25)).not.toThrow();
        expect(redrawSpy).toHaveBeenCalledTimes(1);
        redrawSpy.mockRestore();

        const throwingTypeEv = {} as SimEvent;
        Object.defineProperty(throwingTypeEv, 'type', {
          get() {
            throw new Error('hostile ev.type getter');
          },
          configurable: true,
        });
        armDeferredBattleFlush(access, baseRun);
        vi.spyOn(access, 'flushDeferredBattleTurnAction').mockImplementation(() => {
          access.deferredBattleTurnAction = null;
          access.runState = {
            ...baseRun,
            tick: baseRun.tick + 6,
            lastEvents: [
              throwingTypeEv,
              {
                type: 'boss_element_shifted',
                bossUid: 'boss_0',
                fromElement: 'metal',
                toElement: 'fire',
                phase: 2,
              },
            ],
          };
          access.stageDirty = true;
        });
        const redrawSpy2 = vi.spyOn(access, 'redrawStage');
        expect(() => access.update(9500, 25)).not.toThrow();
        expect(redrawSpy2).toHaveBeenCalledTimes(0);
        expect(access.stageDirty).toBe(true);
        access.update(9517, 17);
        expect(redrawSpy2).toHaveBeenCalledTimes(1);
        redrawSpy2.mockRestore();
      }

      // 6. Direct hasDeferredBossPhaseTransitionEvent checks: revoked Proxy `state` & Symbol `ev.type`
      {
        const revokedState = Proxy.revocable<RunState>(baseRun, {});
        revokedState.revoke();
        expect(() => access.hasDeferredBossPhaseTransitionEvent(revokedState.proxy)).not.toThrow();
        expect(access.hasDeferredBossPhaseTransitionEvent(revokedState.proxy)).toBe(false);

        const symbolTypeState = {
          ...baseRun,
          lastEvents: [
            { type: Symbol('boss_phase_changed') } as unknown as SimEvent,
          ],
        };
        expect(() => access.hasDeferredBossPhaseTransitionEvent(symbolTypeState)).not.toThrow();
        expect(access.hasDeferredBossPhaseTransitionEvent(symbolTypeState)).toBe(false);
      }
    } finally {
      scene.dispose();
    }

    // 7. Verify multi-boot installEnv() restores globalThis descriptors cleanly (no leaked fake window)
    const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    activeEnv?.restore();
    const baselineWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const envA = installEnv('?new=1&seed=16091');
    const envB = installEnv('?new=1&seed=16092');
    expect(Object.getOwnPropertyDescriptor(globalThis, 'window')).not.toBeUndefined();
    envB.restore();
    envA.restore(); // idempotent no-op after envB already restored before re-installing
    expect(Object.getOwnPropertyDescriptor(globalThis, 'window')).toEqual(baselineWindowDesc);
    expect(origWindowDesc).not.toBeUndefined();
  });

  it('preserves protected ExploreScene anchors and contains zero forbidden terms or literal stars', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        'tests/r160-qa-perf-f5-boss-phase-frame-split-and-save-defer.test.ts',
      ),
      'utf8',
    );

    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();
    expect(sceneSrc).not.toContain('\u2605');
    expect(testSrc).not.toContain('\u2605');

    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    expect(dispatchIdx).toBeGreaterThan(0);
    const dispatchSlice = sceneSrc.slice(dispatchIdx, dispatchIdx + 470);
    expect(dispatchSlice).toContain('this.boundOutroUnitIds.clear();');

    const flushDeferredIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    expect(flushDeferredIdx).toBeGreaterThan(0);
    const flushDeferredSlice = sceneSrc.slice(flushDeferredIdx, flushDeferredIdx + 700);
    expect(flushDeferredSlice).toContain("typeof this.shrineOfferModal?.isOpen === 'function'");
  });
});
