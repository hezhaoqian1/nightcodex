import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

const mockCanvasStyle: { cursor: string } = { cursor: '' };
const mockCanvasObj = {
  style: mockCanvasStyle,
  parentElement: null as unknown,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserTexturesState.exists,
        remove: () => {
          phaserTexturesState.exists = false;
        },
        createCanvas: () => {
          phaserTexturesState.exists = true;
          return {
            getContext: () => phaserTexturesState.nextCtx,
            refresh: () => {},
          };
        },
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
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
      public readonly game = { canvas: mockCanvasObj };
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
import { disposeTileCaches } from '../src/render/tiles';
import {
  ONBOARDING_FUNNEL_STORAGE_KEY,
  clearOnboardingFunnel,
  loadOnboardingFunnel,
  summarizeOnboardingFunnel,
  type OnboardingFunnelReport,
  type OnboardingFunnelState,
} from '../src/save/onboardingFunnel';
import { type MetaProgress } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  stateHash,
  type Direction,
  type EncounterNode,
  type Input,
  type RunState,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless Canvas / DOM / Tracked LocalStorage Harness
// =============================================================================

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return new Proxy(
    {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) {
          return target[prop as keyof typeof target];
        }
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => grad;
        }
        if (prop === 'measureText') {
          return (t: string) => ({ width: String(t).length * 7 });
        }
        if (prop === 'getLineDash') {
          return () => [];
        }
        if (prop === 'getTransform') {
          return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        }
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public disabled = false;
  public readOnly = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public rows = 0;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _hidden = false;
  private _text = '';
  private readonly _styleBacking: Record<string, string> = {};

  public writeStats = {
    textContent: 0,
    hidden: 0,
    setAttribute: 0,
    removeAttribute: 0,
    style: 0,
    replaceChildren: 0,
    appendChild: 0,
    classToggle: 0,
  };

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      this.writeStats.classToggle += 1;
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.style = new Proxy(this._styleBacking, {
      set: (target, prop, value) => {
        this.writeStats.style += 1;
        target[String(prop)] = String(value);
        return true;
      },
      get: (target, prop) => target[String(prop)],
    });
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(v: boolean) {
    this.writeStats.hidden += 1;
    this._hidden = Boolean(v);
  }

  public get textContent(): string {
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this.writeStats.textContent += 1;
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public resetWriteStatsDeep(): void {
    this.writeStats = {
      textContent: 0,
      hidden: 0,
      setAttribute: 0,
      removeAttribute: 0,
      style: 0,
      replaceChildren: 0,
      appendChild: 0,
      classToggle: 0,
    };
    for (const c of this.children) {
      c.resetWriteStatsDeep();
    }
  }

  public totalWritesDeep(): number {
    const s = this.writeStats;
    let sum =
      s.textContent +
      s.hidden +
      s.setAttribute +
      s.removeAttribute +
      s.style +
      s.replaceChildren +
      s.appendChild +
      s.classToggle;
    for (const c of this.children) {
      sum += c.totalWritesDeep();
    }
    return sum;
  }

  public appendChild<T extends FakeElement>(c: T): T {
    this.writeStats.appendChild += 1;
    c.parentNode = this;
    this.children.push(c);
    return c;
  }

  public removeChild(c: FakeElement): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.writeStats.replaceChildren += 1;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(k: string, v: string): void {
    this.writeStats.setAttribute += 1;
    this.attributes.set(k, String(v));
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.writeStats.removeAttribute += 1;
    this.attributes.delete(k);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (sel === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (n: FakeElement): void => {
      if (sel === '[role="dialog"]' && n.getAttribute('role') === 'dialog') out.push(n);
      else if (sel.startsWith('.') && n.classList.contains(sel.slice(1))) out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (n: FakeElement): void => {
      if (pred(n)) out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getContext(): CanvasRenderingContext2D {
    return createNoopCanvasCtx();
  }
}

interface TrackedStorage {
  readonly data: Map<string, string>;
  readonly getKeys: string[];
  readonly setKeys: string[];
  readonly removeKeys: string[];
  readonly api: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    clear(): void;
  };
  throwOnSetKey: ((key: string) => Error | null) | null;
  throwOnGetKey: ((key: string) => Error | null) | null;
  resetCounts(): void;
}

function createTrackedStorage(initial?: Readonly<Record<string, string>>): TrackedStorage {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  const getKeys: string[] = [];
  const setKeys: string[] = [];
  const removeKeys: string[] = [];
  const tracker: TrackedStorage = {
    data,
    getKeys,
    setKeys,
    removeKeys,
    throwOnSetKey: null,
    throwOnGetKey: null,
    api: {
      getItem(key: string): string | null {
        getKeys.push(key);
        const err = tracker.throwOnGetKey?.(key);
        if (err) throw err;
        return data.has(key) ? data.get(key)! : null;
      },
      setItem(key: string, value: string): void {
        setKeys.push(key);
        const err = tracker.throwOnSetKey?.(key);
        if (err) throw err;
        data.set(key, String(value));
      },
      removeItem(key: string): void {
        removeKeys.push(key);
        data.delete(key);
      },
      clear(): void {
        data.clear();
      },
    },
    resetCounts(): void {
      getKeys.length = 0;
      setKeys.length = 0;
      removeKeys.length = 0;
    },
  };
  return tracker;
}

const DOM_GLOBALS = [
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'document',
  'window',
  'localStorage',
] as const;

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: TrackedStorage;
  setSearch(search: string): void;
  restore(): void;
}

let activeEnv: InstalledEnv | null = null;
const createdScenes: Array<{ dispose(): void }> = [];

function installHeadlessEnv(options?: {
  readonly search?: string;
  readonly storage?: TrackedStorage;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const storage = options?.storage ?? createTrackedStorage();
  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    head: new FakeElement('head'),
    body: host,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    querySelectorAll: (sel: string) => host.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '' },
    localStorage: storage.api,
    matchMedia: () => ({
      matches: true, // reduced motion for fast deterministic headless tests
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
  };

  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeElement);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storage.api);

  const env: InstalledEnv = {
    host,
    storage,
    setSearch(search: string) {
      win.location.search = search;
    },
    restore() {
      for (const s of createdScenes.splice(0, createdScenes.length)) {
        try {
          s.dispose();
        } catch {
          // ignore teardown errors in cleanup
        }
      }
      phaserTexturesState.exists = false;
      phaserTexturesState.nextCtx = null;
      mockCanvasStyle.cursor = '';
      disposeTileCaches();
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
  activeEnv = env;
  return env;
}

interface HeadlessExploreSceneHandle {
  create(): void;
  dispose(): void;
  handleSceneShutdown(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  openBaseCampFromSettlement(): void;
  embarkFromBaseCamp(): void;
  handleRestartRequest(seedOverride?: number): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  openChronicle(): void;
  refreshViewModel(): void;
  getOnboardingFunnelState(): OnboardingFunnelState | null;
  getOnboardingFunnelReportForChronicle(): OnboardingFunnelReport | null;
  chronicleModal: { isOpen(): boolean; close(): void } | null;
  currentVm: UiViewModel;
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  isPreview: boolean;
  persistMeta: boolean;
  persistRun: boolean;
  baseCampOpen: boolean;
  openBaseCampOnCreate: boolean;
  saveWriteFailed: boolean;
  saveNotice: { readonly tone: string; readonly text: string } | null;
}

function mountScene(env: InstalledEnv, search?: string): HeadlessExploreSceneHandle {
  if (search !== undefined) {
    env.setSearch(search);
  }
  phaserTexturesState.nextCtx = createNoopCanvasCtx();
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  }) as unknown as HeadlessExploreSceneHandle;
  createdScenes.push(scene);
  scene.create();
  return scene;
}

// =============================================================================
// Deterministic Dungeon Navigation Helpers for Real ExploreScene.dispatch()
// =============================================================================

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function findSafeExploreMoveDir(state: RunState): Direction {
  const { width, height, tiles, playerPos, encounters, shrines, traps } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(traps ?? []).filter((t) => !t.disarmed).map((t) => `${t.pos.x},${t.pos.y}`),
  ]);
  for (const d of DIRS) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] !== 'wall' && !blocked.has(`${nx},${ny}`)) {
      return d.dir;
    }
  }
  throw new Error('Expected at least one safe walkable tile adjacent to player');
}

function positionAdjacentAndDispatchInto(
  scene: HeadlessExploreSceneHandle,
  targetPos: { readonly x: number; readonly y: number },
  excludeEncounterId?: string,
): void {
  const state = scene.runState!;
  const { width, height, tiles, encounters, shrines } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== excludeEncounterId)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines
      .filter((s) => !s.claimed && (s.pos.x !== targetPos.x || s.pos.y !== targetPos.y))
      .map((s) => `${s.pos.x},${s.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = targetPos.x - d.dx;
    const py = targetPos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    scene.runState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    scene.refreshViewModel();
    scene.dispatch({ type: 'move', dir: d.dir });
    return;
  }
  throw new Error(`Could not find walkable neighbor for (${targetPos.x}, ${targetPos.y})`);
}

function descendFloorViaDispatch(scene: HeadlessExploreSceneHandle): void {
  const state = scene.runState!;
  scene.runState = {
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  scene.refreshViewModel();
  scene.dispatch({ type: 'interact' });
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Full Run-1 -> BaseCamp -> Run-2 Lifecycle & Steady-Step Zero-Write Fast-Path
// =============================================================================

describe('M5-1 ExploreScene 14-step local onboarding funnel wiring (F-09)', () => {
  it('records all 14 funnel milestones across Run 1 -> BaseCamp -> Run 2 with zero writes on steady explore steps', () => {
    let nowMs = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const advance = (ms: number): void => {
      nowMs += ms;
    };

    const env = installHeadlessEnv({ search: '' });
    const scene = mountScene(env);

    expect(scene.isPreview).toBe(false);
    expect(scene.persistMeta).toBe(true);
    expect(scene.runState).not.toBeNull();

    // Step 1: Boot immediately persists run1_started in localStorage
    const afterBootStored = loadOnboardingFunnel(env.storage.api);
    const afterBootMem = scene.getOnboardingFunnelState();
    expect(afterBootMem).not.toBeNull();
    expect(Object.isFrozen(afterBootMem)).toBe(true);
    expect(afterBootStored).toEqual(afterBootMem);
    expect(afterBootStored.milestones.run1_started).toBeDefined();
    expect(afterBootStored.milestones.run1_started?.runNumber).toBe(1);
    expect(afterBootStored.milestones.run1_started?.elapsedFromStartMs).toBe(0);
    expect(afterBootStored.milestones.second_night_started).toBeUndefined();
    expect(afterBootStored.runsObserved).toBe(1);

    // Step 2: First move records first_move with exactly 1 funnel storage write
    env.storage.resetCounts();
    advance(1_500);
    const dir1 = findSafeExploreMoveDir(scene.runState!);
    scene.dispatch({ type: 'move', dir: dir1 });

    const funnelWritesAfterFirstMove = env.storage.setKeys.filter(
      (k) => k === ONBOARDING_FUNNEL_STORAGE_KEY,
    );
    expect(funnelWritesAfterFirstMove.length).toBe(1);
    const afterMove1 = loadOnboardingFunnel(env.storage.api);
    expect(afterMove1.milestones.first_move).toBeDefined();
    expect(afterMove1.milestones.first_move?.elapsedFromStartMs).toBe(1_500);

    // Steady-step fast-path: subsequent normal explore move MUST perform 0 localStorage.setItem writes!
    const funnelBeforeSteadyMove = scene.getOnboardingFunnelState();
    env.storage.resetCounts();
    advance(1_000);
    const dir2 = findSafeExploreMoveDir(scene.runState!);
    scene.dispatch({ type: 'move', dir: dir2 });

    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
    expect(env.storage.setKeys).toEqual([]);
    expect(scene.getOnboardingFunnelState()).toBe(funnelBeforeSteadyMove);

    // Step 3: Enter first battle -> records first_battle_entered without false skill/switch
    const firstEnc: EncounterNode | undefined = scene.runState!.dungeon.encounters.find(
      (e) => !e.resolved,
    );
    expect(firstEnc).toBeDefined();
    advance(3_000);
    positionAdjacentAndDispatchInto(scene, firstEnc!.pos, firstEnc!.id);
    expect(scene.runState!.phase).toBe('battle');

    const afterBattleEnter = loadOnboardingFunnel(env.storage.api);
    expect(afterBattleEnter.milestones.first_battle_entered).toBeDefined();
    expect(afterBattleEnter.milestones.first_skill_cast).toBeUndefined();
    expect(afterBattleEnter.milestones.first_party_switch).toBeUndefined();

    // Step 4: Manual party switch to [2] 苔蚀兽 -> records first_party_switch without false skill
    advance(1_200);
    scene.dispatch({ type: 'switch_active', memberIndex: 1 });
    const afterSwitch = loadOnboardingFunnel(env.storage.api);
    expect(afterSwitch.milestones.first_party_switch).toBeDefined();
    expect(afterSwitch.milestones.first_skill_cast).toBeUndefined();

    // Steps 5 & 6: Cast 苔蚀兽's 冷苔润契 -> records first_skill_cast + first_weakness_applied
    const activeSkills = scene.runState!.party.members[scene.runState!.party.activeIndex]!.skillIds;
    const weakSkillId = CONTENT_PACK.skills.find((s) => s.name === '冷苔润契')?.id ?? '';
    const weakSkillIdx = activeSkills.indexOf(weakSkillId);
    expect(weakSkillIdx).toBeGreaterThanOrEqual(0);

    advance(2_000);
    scene.dispatch({ type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 });
    const afterSkill = loadOnboardingFunnel(env.storage.api);
    expect(afterSkill.milestones.first_skill_cast).toBeDefined();
    expect(afterSkill.milestones.first_weakness_applied).toBeDefined();

    // Steps 7 & 8: Stack weakness + genuine attempt_pact -> records first_pact_attempted + first_pact_succeeded
    for (let stack = 0; stack < 2; stack += 1) {
      if (scene.runState!.phase !== 'battle' || !scene.runState!.battle) break;
      const foe = scene.runState!.battle.enemies[0];
      if (!foe || foe.weakness >= 2) break;
      advance(1_000);
      scene.dispatch({ type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 });
    }
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (
        scene.runState!.phase !== 'battle' ||
        !scene.runState!.battle ||
        scene.runState!.stats.pactsSucceeded >= 1
      ) {
        break;
      }
      advance(1_500);
      scene.dispatch({ type: 'attempt_pact', targetIndex: 0 });
    }
    // If RNG resisted in first few attempts, stack one more weakness and try again (pure real sim!)
    for (let retry = 0; retry < 4 && scene.runState!.stats.pactsSucceeded < 1; retry += 1) {
      if (scene.runState!.phase !== 'battle' || !scene.runState!.battle) break;
      advance(1_000);
      scene.dispatch({ type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 });
      if (scene.runState!.phase !== 'battle' || !scene.runState!.battle) break;
      advance(1_000);
      scene.dispatch({ type: 'attempt_pact', targetIndex: 0 });
    }

    const afterPact = loadOnboardingFunnel(env.storage.api);
    expect(afterPact.milestones.first_pact_attempted).toBeDefined();
    expect(afterPact.milestones.first_pact_succeeded).toBeDefined();

    // If a battle reward offer is pending, claim option 0 (which may also grant a relic); otherwise claim a shrine
    if (scene.runState!.pendingShrineOffer != null) {
      advance(1_500);
      scene.dispatch({ type: 'choose_reward', optionIndex: 0 });
    }

    // Step 9: Claim a shrine relic if not yet claimed via reward
    if (!loadOnboardingFunnel(env.storage.api).milestones.first_relic_claimed) {
      const shrine = scene.runState!.dungeon.shrines.find((s) => !s.claimed);
      expect(shrine).toBeDefined();
      advance(2_000);
      positionAdjacentAndDispatchInto(scene, shrine!.pos);
      if (scene.runState!.pendingShrineOffer != null) {
        advance(1_000);
        scene.dispatch({ type: 'choose_reward', optionIndex: 0 });
      }
    }
    expect(loadOnboardingFunnel(env.storage.api).milestones.first_relic_claimed).toBeDefined();

    // Step 10: Descend to Floor 2 -> records first_floor_descended
    advance(2_500);
    descendFloorViaDispatch(scene);
    expect(scene.runState!.floor).toBe(2);
    expect(loadOnboardingFunnel(env.storage.api).milestones.first_floor_descended).toBeDefined();

    // Step 11: Descend to Floor 3 Boss & enter Boss encounter -> records first_boss_encountered
    advance(2_500);
    descendFloorViaDispatch(scene);
    expect(scene.runState!.floor).toBe(3);
    const bossNode = scene.runState!.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(bossNode).toBeDefined();
    advance(2_500);
    positionAdjacentAndDispatchInto(scene, bossNode!.pos, bossNode!.id);
    expect(scene.runState!.phase).toBe('battle');
    expect(scene.runState!.battle?.isBoss).toBe(true);
    expect(loadOnboardingFunnel(env.storage.api).milestones.first_boss_encountered).toBeDefined();

    // Step 12: Settle Run 1 via genuine defeat in Boss battle (1-HP party falls on real dispatch)
    const bossState = scene.runState!;
    scene.runState = {
      ...bossState,
      party: {
        ...bossState.party,
        activeIndex: 0,
        members: bossState.party.members.map((m, idx) => ({
          ...m,
          hp: idx === 0 ? 1 : 0,
          shield: 0,
          spd: 1,
        })),
      },
    };
    scene.refreshViewModel();
    advance(3_000);
    scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    expect(scene.runState!.phase).toBe('gameover');

    const afterRun1End = loadOnboardingFunnel(env.storage.api);
    expect(afterRun1End.milestones.first_run_ended).toBeDefined();
    expect(afterRun1End.firstRunOutcome).toBe('defeat');
    expect(afterRun1End.firstRunFloorReached).toBeGreaterThanOrEqual(3);
    const expectedLocalizedDeathCause = scene.currentVm?.settlement?.deathCauseName;
    expect(typeof expectedLocalizedDeathCause).toBe('string');
    expect(expectedLocalizedDeathCause!.trim().length).toBeGreaterThan(0);
    expect(afterRun1End.firstRunDeathCause).toBe(expectedLocalizedDeathCause);
    expect(afterRun1End.firstRunDeathCause).toMatch(/[\u4e00-\u9fff]/);
    expect(afterRun1End.firstRunDeathCause).not.toMatch(/^[a-z][a-z0-9_]*$/);
    expect(scene.runState!.stats.deathCause).toBeTruthy();
    expect(afterRun1End.firstRunDeathCause).not.toBe(scene.runState!.stats.deathCause);
    expect(afterRun1End.milestones.first_basecamp_visited).toBeUndefined();
    expect(afterRun1End.milestones.second_night_started).toBeUndefined();

    // Step 13: Open Base Camp from Settlement -> records first_basecamp_visited
    advance(2_000);
    scene.openBaseCampFromSettlement();
    expect(scene.baseCampOpen).toBe(true);
    const afterBaseCamp = loadOnboardingFunnel(env.storage.api);
    expect(afterBaseCamp.milestones.first_basecamp_visited).toBeDefined();
    expect(afterBaseCamp.milestones.first_basecamp_visited?.detail).toBe('post_run');
    expect(afterBaseCamp.milestones.second_night_started).toBeUndefined();

    // Calling openBaseCampFromSettlement again performs 0 funnel storage writes
    env.storage.resetCounts();
    advance(500);
    scene.openBaseCampFromSettlement();
    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);

    // Step 14: Embark Run 2 from Base Camp -> records second_night_started
    advance(3_000);
    scene.embarkFromBaseCamp();
    expect(scene.baseCampOpen).toBe(false);
    expect(scene.runState!.phase).toBe('explore');

    const finalFunnel = loadOnboardingFunnel(env.storage.api);
    expect(finalFunnel.milestones.second_night_started).toBeDefined();
    expect(finalFunnel.milestones.second_night_started?.runNumber).toBe(2);
    expect(finalFunnel.runsObserved).toBe(2);

    const report = summarizeOnboardingFunnel(finalFunnel);
    expect(report.completedCount).toBe(14);
    expect(report.totalSteps).toBe(14);
    expect(report.completionPct).toBe(100);
    expect(report.missingSteps).toEqual([]);
    expect(report.firstMissingStep).toBeNull();
  });

  // ===========================================================================
  // 2. Run-1 Mid-Run [R] Restart Must NOT Falsely Trigger second_night_started
  // ===========================================================================

  it('does NOT falsely record second_night_started on Run-1 mid-run [R] restart or mid-run resume, and records Base Camp boot cleanly', () => {
    let nowMs = 1_700_010_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const env = installHeadlessEnv({ search: '' });
    const scene = mountScene(env);
    const run1Seed = scene.runState!.seed;

    const afterInitialBoot = loadOnboardingFunnel(env.storage.api);
    expect(afterInitialBoot.runsObserved).toBe(1);
    expect(afterInitialBoot.milestones.run1_started).toBeDefined();
    expect(afterInitialBoot.milestones.run1_started?.detail).toBe(`seed:${run1Seed}`);
    expect(afterInitialBoot.milestones.second_night_started).toBeUndefined();

    // Mid-Run-1 [R] quick restart via dispatch({ type: 'restart' })
    env.storage.resetCounts();
    nowMs += 2_000;
    scene.dispatch({ type: 'restart' });
    expect(scene.runState!.seed).not.toBe(run1Seed);
    expect(scene.metaProgress?.runsAttempted ?? 0).toBe(0);
    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);

    const afterRestart1 = loadOnboardingFunnel(env.storage.api);
    expect(afterRestart1.runsObserved).toBe(1);
    expect(afterRestart1.milestones.run1_started).toEqual(afterInitialBoot.milestones.run1_started);
    expect(afterRestart1.milestones.first_run_ended).toBeUndefined();
    expect(afterRestart1.milestones.second_night_started).toBeUndefined();

    // Mid-Run-1 restart via handleRestartRequest()
    env.storage.resetCounts();
    nowMs += 2_000;
    scene.handleRestartRequest();
    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
    const afterRestart2 = loadOnboardingFunnel(env.storage.api);
    expect(afterRestart2.runsObserved).toBe(1);
    expect(afterRestart2.milestones.run1_started).toEqual(afterInitialBoot.milestones.run1_started);
    expect(afterRestart2.milestones.second_night_started).toBeUndefined();

    // Same-seed restart while Run 1 is still active
    env.storage.resetCounts();
    nowMs += 2_000;
    scene.dispatch({ type: 'restart', seed: run1Seed });
    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
    const afterSameSeedRestart = loadOnboardingFunnel(env.storage.api);
    expect(afterSameSeedRestart.runsObserved).toBe(1);
    expect(afterSameSeedRestart.milestones.second_night_started).toBeUndefined();
    expect(afterSameSeedRestart.milestones.first_party_switch).toBeUndefined();
    expect(afterSameSeedRestart.milestones.first_relic_claimed).toBeUndefined();

    // Page reload resuming active Run 1 MUST NOT bump runsObserved or write redundantly
    const runsObservedBeforeResume = afterSameSeedRestart.runsObserved;
    expect(runsObservedBeforeResume).toBe(1);
    scene.dispose();
    env.storage.resetCounts();
    nowMs += 2_000;
    const resumedScene = mountScene(env, '');
    expect(resumedScene.runState!.seed).toBe(run1Seed);
    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
    expect(loadOnboardingFunnel(env.storage.api).runsObserved).toBe(1);
    expect(loadOnboardingFunnel(env.storage.api).milestones.second_night_started).toBeUndefined();

    // End Run 1 -> clear run save -> boot a fresh session into Base Camp (bootIntoBaseCamp === true)
    const firstEnc = resumedScene.runState!.dungeon.encounters.find((e) => !e.resolved)!;
    positionAdjacentAndDispatchInto(resumedScene, firstEnc.pos, firstEnc.id);
    const battleState = resumedScene.runState!;
    resumedScene.runState = {
      ...battleState,
      party: {
        ...battleState.party,
        activeIndex: 0,
        members: battleState.party.members.map((m, idx) => ({
          ...m,
          hp: idx === 0 ? 1 : 0,
          shield: 0,
          spd: 1,
        })),
      },
    };
    resumedScene.refreshViewModel();
    nowMs += 3_000;
    resumedScene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    expect(resumedScene.runState!.phase).toBe('gameover');
    expect(loadOnboardingFunnel(env.storage.api).milestones.first_run_ended).toBeDefined();
    expect(loadOnboardingFunnel(env.storage.api).milestones.first_basecamp_visited).toBeUndefined();
    resumedScene.dispose();

    // Fresh boot after Run 1 settlement lands directly in Base Camp -> records first_basecamp_visited, NOT second_night_started yet!
    nowMs += 5_000;
    const baseCampBootScene = mountScene(env, '');
    expect(baseCampBootScene.baseCampOpen).toBe(true);
    const afterBootBaseCamp = loadOnboardingFunnel(env.storage.api);
    expect(afterBootBaseCamp.milestones.first_basecamp_visited).toBeDefined();
    expect(afterBootBaseCamp.milestones.second_night_started).toBeUndefined();

    // Clicking Embark from Base Camp now records second_night_started with exact Run-2 metadata!
    nowMs += 2_000;
    baseCampBootScene.embarkFromBaseCamp();
    const afterEmbark = loadOnboardingFunnel(env.storage.api);
    expect(afterEmbark.runsObserved).toBe(2);
    expect(afterEmbark.milestones.second_night_started).toBeDefined();
    expect(afterEmbark.milestones.second_night_started?.runNumber).toBe(2);
    expect(afterEmbark.milestones.second_night_started?.detail).toBe('run:2');

    // Reloading mid-Run-2 MUST NOT falsely inflate runsObserved!
    baseCampBootScene.dispose();
    env.storage.resetCounts();
    nowMs += 2_000;
    const resumedRun2 = mountScene(env, '');
    expect(resumedRun2.baseCampOpen).toBe(false);
    expect(env.storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
    expect(loadOnboardingFunnel(env.storage.api).runsObserved).toBe(2);
  });

  // ===========================================================================
  // 3. Preview & Non-Persistent Isolation (Zero Storage Reads/Writes)
  // ===========================================================================

  it('NEVER reads or writes ONBOARDING_FUNNEL_STORAGE_KEY in preview mode or non-persistent (?seed= / ?fresh=1) boots', () => {
    const sentinel = JSON.stringify({ sentinel: true });

    // (a) ?preview=dungeon, ?preview=battle, ?preview=base_camp
    for (const previewSearch of ['?preview=dungeon', '?preview=battle', '?preview=base_camp']) {
      const storage = createTrackedStorage({ [ONBOARDING_FUNNEL_STORAGE_KEY]: sentinel });
      const env = installHeadlessEnv({ search: previewSearch, storage });
      const scene = mountScene(env);

      expect(scene.isPreview).toBe(true);
      expect(scene.persistMeta).toBe(false);
      expect(scene.getOnboardingFunnelState()).toBeNull();

      scene.dispatch({ type: 'move', dir: 'right' });
      scene.openBaseCampFromSettlement();
      scene.launchHubRun({ ensureMeta: true });

      expect(storage.getKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.removeKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.data.get(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(sentinel);

      env.restore();
      activeEnv = null;
    }

    // (b) Isolated non-persistent boots (?seed=7001 and ?fresh=1)
    for (const isolatedSearch of ['?seed=7001', '?fresh=1']) {
      const storage = createTrackedStorage({ [ONBOARDING_FUNNEL_STORAGE_KEY]: sentinel });
      const env = installHeadlessEnv({ search: isolatedSearch, storage });
      const scene = mountScene(env);

      expect(scene.isPreview).toBe(false);
      expect(scene.persistMeta).toBe(false);
      expect(scene.getOnboardingFunnelState()).toBeNull();

      const dir = findSafeExploreMoveDir(scene.runState!);
      scene.dispatch({ type: 'move', dir });
      scene.openBaseCampFromSettlement();
      scene.embarkFromBaseCamp();
      scene.dispatch({ type: 'restart' });

      expect(storage.getKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.removeKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.data.get(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(sentinel);

      env.restore();
      activeEnv = null;
    }
  });

  // ===========================================================================
  // 4. Determinism & stateHash Invariance
  // ===========================================================================

  it('preserves bit-identical RunState and stateHash between funnel-enabled and funnel-disabled runs', () => {
    let nowMs = 1_700_020_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      nowMs += 777;
      return nowMs;
    });

    // Run A: funnel ENABLED (live persistent boot with default seed)
    const envA = installHeadlessEnv({ search: '' });
    const sceneA = mountScene(envA);
    expect(sceneA.persistMeta).toBe(true);
    const seed = sceneA.runState!.seed;
    const hashesA: string[] = [stateHash(sceneA.runState!)];

    const moveDir1 = findSafeExploreMoveDir(sceneA.runState!);
    sceneA.dispatch({ type: 'move', dir: moveDir1 });
    hashesA.push(stateHash(sceneA.runState!));

    const moveDir2 = findSafeExploreMoveDir(sceneA.runState!);
    sceneA.dispatch({ type: 'move', dir: moveDir2 });
    hashesA.push(stateHash(sceneA.runState!));

    const encA = sceneA.runState!.dungeon.encounters.find((e) => !e.resolved)!;
    positionAdjacentAndDispatchInto(sceneA, encA.pos, encA.id);
    hashesA.push(stateHash(sceneA.runState!));

    sceneA.dispatch({ type: 'switch_active', memberIndex: 1 });
    hashesA.push(stateHash(sceneA.runState!));

    sceneA.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    hashesA.push(stateHash(sceneA.runState!));

    const finalStateA = structuredClone(sceneA.runState!);
    const funnelA = loadOnboardingFunnel(envA.storage.api);
    expect(funnelA.milestones.run1_started).toBeDefined();
    expect(funnelA.milestones.first_move).toBeDefined();
    expect(funnelA.milestones.first_battle_entered).toBeDefined();
    expect(funnelA.milestones.first_party_switch).toBeDefined();
    expect(funnelA.milestones.first_skill_cast).toBeDefined();
    envA.restore();
    activeEnv = null;

    // Run B: funnel DISABLED (?seed=<sameSeed>, persistMeta: false) with completely different wall clock
    nowMs = 1_999_999_999_000;
    const envB = installHeadlessEnv({ search: `?seed=${seed}` });
    const sceneB = mountScene(envB);
    expect(sceneB.persistMeta).toBe(false);
    expect(sceneB.getOnboardingFunnelState()).toBeNull();
    const hashesB: string[] = [stateHash(sceneB.runState!)];

    sceneB.dispatch({ type: 'move', dir: moveDir1 });
    hashesB.push(stateHash(sceneB.runState!));

    sceneB.dispatch({ type: 'move', dir: moveDir2 });
    hashesB.push(stateHash(sceneB.runState!));

    const encB = sceneB.runState!.dungeon.encounters.find((e) => !e.resolved)!;
    positionAdjacentAndDispatchInto(sceneB, encB.pos, encB.id);
    hashesB.push(stateHash(sceneB.runState!));

    sceneB.dispatch({ type: 'switch_active', memberIndex: 1 });
    hashesB.push(stateHash(sceneB.runState!));

    sceneB.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    hashesB.push(stateHash(sceneB.runState!));

    const finalStateB = structuredClone(sceneB.runState!);

    expect(hashesA).toEqual(hashesB);
    expect(finalStateA).toEqual(finalStateB);
    expect(JSON.stringify(finalStateA)).not.toContain('1700020');
    expect(JSON.stringify(finalStateA)).not.toContain('1999999');
  });

  // ===========================================================================
  // 5. Throwing localStorage Resilience (Zero Crash & Zero False saveWriteFailed)
  // ===========================================================================

  it('continues smoothly without throwing or setting saveWriteFailed when funnel localStorage.setItem throws QuotaExceededError', () => {
    const quotaError = (): Error => {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      return err;
    };

    // (a) Funnel-only storage quota failure: run/meta saves succeed, funnel write throws
    const storage = createTrackedStorage();
    storage.throwOnSetKey = (key) => (key === ONBOARDING_FUNNEL_STORAGE_KEY ? quotaError() : null);

    const env = installHeadlessEnv({ search: '', storage });
    let scene!: HeadlessExploreSceneHandle;
    expect(() => {
      scene = mountScene(env);
    }).not.toThrow();

    expect(scene.persistMeta).toBe(true);
    expect(scene.saveWriteFailed).toBe(false);
    expect(scene.saveNotice).toBeNull();
    expect(scene.getOnboardingFunnelState()?.milestones.run1_started).toBeDefined();

    // Move step + Base Camp + Embark all continue normally with saveWriteFailed === false
    const moveDir = findSafeExploreMoveDir(scene.runState!);
    expect(() => scene.dispatch({ type: 'move', dir: moveDir })).not.toThrow();
    expect(scene.saveWriteFailed).toBe(false);
    expect(scene.saveNotice).toBeNull();
    expect(scene.getOnboardingFunnelState()?.milestones.first_move).toBeDefined();

    expect(() => scene.openBaseCampFromSettlement()).not.toThrow();
    expect(scene.saveWriteFailed).toBe(false);
    expect(scene.getOnboardingFunnelState()?.milestones.first_basecamp_visited).toBeDefined();

    expect(() => scene.embarkFromBaseCamp()).not.toThrow();
    expect(scene.saveWriteFailed).toBe(false);

    env.restore();
    activeEnv = null;

    // (b) Total storage failure (both getItem and setItem throw on funnel key) never crashes ExploreScene
    const hostileStorage = createTrackedStorage();
    hostileStorage.throwOnGetKey = (key) =>
      key === ONBOARDING_FUNNEL_STORAGE_KEY ? new Error('SecurityError') : null;
    hostileStorage.throwOnSetKey = () => quotaError();

    const envHostile = installHeadlessEnv({ search: '', storage: hostileStorage });
    let hostileScene!: HeadlessExploreSceneHandle;
    expect(() => {
      hostileScene = mountScene(envHostile);
    }).not.toThrow();
    const hostileMoveDir = findSafeExploreMoveDir(hostileScene.runState!);
    expect(() => hostileScene.dispatch({ type: 'move', dir: hostileMoveDir })).not.toThrow();
    expect(() => hostileScene.openBaseCampFromSettlement()).not.toThrow();
    expect(() => hostileScene.embarkFromBaseCamp()).not.toThrow();
  });

  // ===========================================================================
  // 6. Teardown Cache Invalidation (Shutdown / Dispose -> Clear Storage -> Re-create)
  // ===========================================================================

  it('resets cached onboardingFunnel on shutdown/dispose so a re-created scene reloads cleared storage cleanly', () => {
    let nowMs = 1_700_030_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const env = installHeadlessEnv({ search: '' });
    const scene = mountScene(env);

    // Boot records run1_started; first explore step records first_move
    expect(scene.getOnboardingFunnelState()?.milestones.run1_started).toBeDefined();
    expect(scene.getOnboardingFunnelState()?.milestones.first_move).toBeUndefined();

    nowMs += 1_500;
    scene.dispatch({ type: 'move', dir: findSafeExploreMoveDir(scene.runState!) });

    const preShutdown = scene.getOnboardingFunnelState();
    expect(preShutdown?.milestones.run1_started).toBeDefined();
    expect(preShutdown?.milestones.first_move).toBeDefined();
    expect(preShutdown?.milestones.first_move?.reachedAtMs).toBe(1_700_030_001_500);
    expect(loadOnboardingFunnel(env.storage.api)).toEqual(preShutdown);

    // (a) Phaser SHUTDOWN teardown -> external clearOnboardingFunnel -> re-create same scene instance
    scene.handleSceneShutdown();
    expect(clearOnboardingFunnel(env.storage.api)).toBe(true);
    expect(env.storage.data.has(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(false);

    nowMs += 5_000;
    scene.create();

    const afterShutdownRecreate = scene.getOnboardingFunnelState();
    expect(afterShutdownRecreate).not.toBeNull();
    expect(afterShutdownRecreate?.milestones.first_move).toBeUndefined();
    expect(afterShutdownRecreate?.milestones.run1_started).toBeUndefined();
    expect(afterShutdownRecreate?.runsObserved).toBe(0);
    expect(afterShutdownRecreate).toEqual(loadOnboardingFunnel(env.storage.api));

    // A move after re-create records against fresh storage (does NOT retain stale pre-shutdown timestamp)
    nowMs += 1_000;
    scene.dispatch({ type: 'move', dir: findSafeExploreMoveDir(scene.runState!) });
    const afterFreshMove = scene.getOnboardingFunnelState();
    expect(afterFreshMove?.milestones.first_move).toBeDefined();
    expect(afterFreshMove?.milestones.first_move?.reachedAtMs).toBe(nowMs);
    expect(afterFreshMove?.milestones.first_move?.reachedAtMs).not.toBe(
      preShutdown?.milestones.first_move?.reachedAtMs,
    );
    expect(loadOnboardingFunnel(env.storage.api)).toEqual(afterFreshMove);

    // (b) Full dispose() teardown (including after an earlier shutdown cache read) -> clear -> re-create
    scene.handleSceneShutdown();
    // Re-populate in-memory cache while already cleanedUp, then ensure dispose() still clears it
    expect(scene.getOnboardingFunnelState()?.milestones.first_move).toBeDefined();
    scene.dispose();
    expect(clearOnboardingFunnel(env.storage.api)).toBe(true);

    nowMs += 5_000;
    scene.create();

    const afterDisposeRecreate = scene.getOnboardingFunnelState();
    expect(afterDisposeRecreate).not.toBeNull();
    expect(afterDisposeRecreate?.milestones.first_move).toBeUndefined();
    expect(afterDisposeRecreate?.milestones.run1_started).toBeUndefined();
    expect(afterDisposeRecreate?.runsObserved).toBe(0);
    expect(afterDisposeRecreate).toEqual(loadOnboardingFunnel(env.storage.api));
  });

  // ===========================================================================
  // 7. M4-2C: Live 14-Step Onboarding Funnel Wiring into [H] 夜行志 Chronicle Modal
  // ===========================================================================

  it('wires memoized 14-step onboarding funnel report into Chronicle modal on open/refresh, hides it in preview/isolated boots, and clears cache on shutdown', () => {
    let nowMs = 1_700_040_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    // (a) Persistent mode: boot -> openChronicle() -> 1/14 · 7% & 首次移动探索 -> live move update -> 2/14 · 14% -> zero redundant DOM writes
    const env = installHeadlessEnv({ search: '' });
    const scene = mountScene(env);

    expect(scene.isPreview).toBe(false);
    expect(scene.persistMeta).toBe(true);

    scene.openChronicle();
    expect(scene.chronicleModal?.isOpen()).toBe(true);

    const dialog = env.host.findByClass('nc-chronicle-card')!;
    const onboarding = env.host.findByClass('nc-chronicle-onboarding')!;
    const countEl = env.host.findByClass('nc-chronicle-onboarding-count')!;
    const trackEl = env.host.findByClass('nc-chronicle-onboarding-track')!;
    const fillEl = env.host.findByClass('nc-chronicle-onboarding-fill')!;
    const nextEl = env.host.findByClass('nc-chronicle-onboarding-next')!;

    expect(onboarding).not.toBeNull();
    expect(onboarding.hidden).toBe(false);
    expect(countEl.textContent).toBe('1/14 · 7%');
    expect(trackEl.getAttribute('aria-valuemin')).toBe('0');
    expect(trackEl.getAttribute('aria-valuemax')).toBe('14');
    expect(trackEl.getAttribute('aria-valuenow')).toBe('1');
    expect(fillEl.style.width).toBe('7%');
    expect(nextEl.textContent).toBe('下一步可体验：首次移动探索');

    // Reference memoization & zero redundant DOM writes on repeated refreshViewModel() while open
    expect(typeof scene.getOnboardingFunnelReportForChronicle).toBe('function');
    const memoReportBefore = scene.getOnboardingFunnelReportForChronicle();
    expect(memoReportBefore).toBeTruthy();
    dialog.resetWriteStatsDeep();
    scene.refreshViewModel();
    scene.refreshViewModel();
    scene.refreshViewModel();
    expect(onboarding.totalWritesDeep()).toBe(0);
    expect(dialog.totalWritesDeep()).toBe(0);
    expect(scene.getOnboardingFunnelReportForChronicle()).toBe(memoReportBefore);

    // Moving 1 step while Chronicle stays open updates live via commitOnboardingFunnel() -> 2/14 · 14%
    nowMs += 1_500;
    const dir1 = findSafeExploreMoveDir(scene.runState!);
    scene.dispatch({ type: 'move', dir: dir1 });

    expect(onboarding.hidden).toBe(false);
    expect(countEl.textContent).toBe('2/14 · 14%');
    expect(trackEl.getAttribute('aria-valuenow')).toBe('2');
    expect(fillEl.style.width).toBe('14%');
    expect(nextEl.textContent).toBe('下一步可体验：首次遭遇战斗');

    // Memoized reference updates cleanly and repeated refreshViewModel() does 0 redundant DOM writes
    const memoReportAfterMove = scene.getOnboardingFunnelReportForChronicle();
    expect(memoReportAfterMove).toBeTruthy();
    expect(memoReportAfterMove).not.toBe(memoReportBefore);
    dialog.resetWriteStatsDeep();
    scene.refreshViewModel();
    scene.refreshViewModel();
    expect(onboarding.totalWritesDeep()).toBe(0);
    expect(dialog.totalWritesDeep()).toBe(0);
    expect(scene.getOnboardingFunnelReportForChronicle()).toBe(memoReportAfterMove);

    // Close and reopen via openChronicle() -> preserves live 2/14 · 14% cleanly
    scene.chronicleModal!.close();
    expect(scene.chronicleModal?.isOpen()).toBe(false);
    expect(onboarding.hidden).toBe(true);

    scene.openChronicle();
    expect(scene.chronicleModal?.isOpen()).toBe(true);
    expect(onboarding.hidden).toBe(false);
    expect(countEl.textContent).toBe('2/14 · 14%');
    expect(nextEl.textContent).toBe('下一步可体验：首次遭遇战斗');

    // (c) handleSceneShutdown() -> clearOnboardingFunnel() -> create() -> openChronicle() shows fresh 0/14 · 0%
    scene.handleSceneShutdown();
    expect(clearOnboardingFunnel(env.storage.api)).toBe(true);
    expect(env.storage.data.has(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(false);

    nowMs += 5_000;
    scene.create();
    scene.openChronicle();
    expect(scene.chronicleModal?.isOpen()).toBe(true);

    const freshOnboarding = env.host.findByClass('nc-chronicle-onboarding')!;
    const freshCountEl = env.host.findByClass('nc-chronicle-onboarding-count')!;
    const freshTrackEl = env.host.findByClass('nc-chronicle-onboarding-track')!;
    const freshFillEl = env.host.findByClass('nc-chronicle-onboarding-fill')!;
    const freshNextEl = env.host.findByClass('nc-chronicle-onboarding-next')!;

    expect(freshOnboarding.hidden).toBe(false);
    expect(freshCountEl.textContent).toBe('0/14 · 0%');
    expect(freshTrackEl.getAttribute('aria-valuenow')).toBe('0');
    expect(freshFillEl.style.width).toBe('0%');
    expect(freshNextEl.textContent).toBe('下一步可体验：首夜启程');

    // Moving after fresh create (with Chronicle closed) then reopening updates cleanly to 1/14 · 7%
    scene.chronicleModal!.close();
    nowMs += 1_000;
    scene.dispatch({ type: 'move', dir: findSafeExploreMoveDir(scene.runState!) });
    scene.openChronicle();
    expect(freshOnboarding.hidden).toBe(false);
    expect(freshCountEl.textContent).toBe('1/14 · 7%');

    // (d) Double-teardown cache reset: handleSceneShutdown() -> re-populate report cache while cleanedUp === true -> dispose() -> clearOnboardingFunnel() -> create() -> openChronicle() shows fresh 0/14 · 0%
    scene.handleSceneShutdown();
    const staleReportWhileCleanedUp = scene.getOnboardingFunnelReportForChronicle();
    expect(staleReportWhileCleanedUp).toBeTruthy();
    expect(staleReportWhileCleanedUp!.completedCount).toBe(1);
    scene.dispose();
    expect(clearOnboardingFunnel(env.storage.api)).toBe(true);
    expect(env.storage.data.has(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(false);

    nowMs += 5_000;
    scene.create();
    scene.openChronicle();
    expect(scene.chronicleModal?.isOpen()).toBe(true);

    const postDisposeOnboarding = env.host.findByClass('nc-chronicle-onboarding')!;
    const postDisposeCountEl = env.host.findByClass('nc-chronicle-onboarding-count')!;
    const postDisposeTrackEl = env.host.findByClass('nc-chronicle-onboarding-track')!;
    const postDisposeFillEl = env.host.findByClass('nc-chronicle-onboarding-fill')!;
    const postDisposeNextEl = env.host.findByClass('nc-chronicle-onboarding-next')!;

    expect(postDisposeOnboarding.hidden).toBe(false);
    expect(postDisposeCountEl.textContent).toBe('0/14 · 0%');
    expect(postDisposeTrackEl.getAttribute('aria-valuenow')).toBe('0');
    expect(postDisposeFillEl.style.width).toBe('0%');
    expect(postDisposeNextEl.textContent).toBe('下一步可体验：首夜启程');

    env.restore();
    activeEnv = null;

    // (b) Preview mode (isPreview: true) & isolated ?seed= / ?fresh=1 boots:
    //     opening Chronicle keeps .nc-chronicle-onboarding hidden with 0 funnel storage reads/writes
    const sentinel = JSON.stringify({ sentinel: true });
    for (const isolatedCase of [
      { search: '?preview=dungeon', expectPreview: true },
      { search: '?preview=base_camp', expectPreview: true },
      { search: '?seed=7001', expectPreview: false },
      { search: '?fresh=1', expectPreview: false },
    ]) {
      const storage = createTrackedStorage({ [ONBOARDING_FUNNEL_STORAGE_KEY]: sentinel });
      const isolatedEnv = installHeadlessEnv({ search: isolatedCase.search, storage });
      const isolatedScene = mountScene(isolatedEnv);

      expect(isolatedScene.isPreview).toBe(isolatedCase.expectPreview);
      expect(isolatedScene.persistMeta).toBe(false);

      isolatedScene.openChronicle();
      expect(isolatedScene.chronicleModal?.isOpen()).toBe(true);

      const isolatedOnboarding = isolatedEnv.host.findByClass('nc-chronicle-onboarding')!;
      expect(isolatedOnboarding).not.toBeNull();
      expect(isolatedOnboarding.hidden).toBe(true);

      isolatedScene.refreshViewModel();
      expect(isolatedOnboarding.hidden).toBe(true);

      expect(storage.getKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.setKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.removeKeys.filter((k) => k === ONBOARDING_FUNNEL_STORAGE_KEY)).toEqual([]);
      expect(storage.data.get(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(sentinel);

      isolatedEnv.restore();
      activeEnv = null;
    }
  });
});
