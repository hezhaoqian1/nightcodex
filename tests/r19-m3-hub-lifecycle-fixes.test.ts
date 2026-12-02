import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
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
import { SANCTUARY_UNLOCK_RULES, findForbiddenTerm } from '../src/data/index';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  updateHubSelection,
  type MetaProgress,
} from '../src/save/storage';
import { ExploreScene, deriveEmbarkSeed } from '../src/scenes/ExploreScene';
import { createRun, type CreatureInstance, type RunState } from '../src/sim/index';

// =============================================================================
// Headless DOM + localStorage Harness
// =============================================================================

class FakeEl {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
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
  }

  public get textContent(): string {
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeEl>(c: T): T {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }

  public removeChild(c: FakeEl): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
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

  public click(): void {
    if (this.disabled) {
      return;
    }
    for (const fn of this.listeners.get('click') ?? []) {
      fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
    }
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}

  public closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (sel === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (n: FakeEl): void => {
      if (sel === '[role="dialog"]' && n.getAttribute('role') === 'dialog') out.push(n);
      else if (sel.startsWith('.') && n.classList.contains(sel.slice(1))) out.push(n);
      else if (sel.toLowerCase() === 'button' && n.tagName === 'BUTTON') out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    };
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'Node',
] as const;

interface TestEnv {
  readonly host: FakeEl;
  readonly storage: Map<string, string>;
  readonly windowListeners: Map<string, Set<(ev: unknown) => void>>;
  readonly setSearch: (search: string) => void;
  readonly emitWindowEvent: (type: string, ev?: unknown) => void;
  readonly restore: () => void;
}

let activeEnv: TestEnv | null = null;

function installTestEnv(initialSearch = ''): TestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const host = new FakeEl('div');
  const storage = new Map<string, string>();
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
  let search = initialSearch;

  const localStorageMock = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  const doc = {
    activeElement: null as FakeEl | null,
    head: new FakeEl('head'),
    body: host,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    querySelectorAll: (sel: string) => host.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    localStorage: localStorageMock,
    location: {
      get search() {
        return search;
      },
      set search(v: string) {
        search = v;
      },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageMock,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });

  const env: TestEnv = {
    host,
    storage,
    windowListeners,
    setSearch: (next: string) => {
      search = next;
    },
    emitWindowEvent: (type: string, ev: unknown = {}) => {
      for (const fn of [...(windowListeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    restore: () => {
      for (const k of GLOBAL_KEYS) {
        const d = prev.get(k);
        if (d === undefined) {
          Reflect.deleteProperty(globalThis, k);
        } else {
          Object.defineProperty(globalThis, k, d);
        }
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
});

function makeMetaWithBoundSpecies(
  boundIds: readonly string[],
  opts?: { runsAttempted?: number; runsCompleted?: number; bestFloor?: number },
): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  for (const id of boundIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  const globalBonusBp = Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount));
  const runsCompleted = opts?.runsCompleted ?? 0;
  const runsAttempted = Math.max(runsCompleted, opts?.runsAttempted ?? 0);
  const meta: MetaProgress = {
    ...base,
    codex: {
      entries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    },
    bestFloor: opts?.bestFloor ?? (runsCompleted > 0 ? 5 : 3),
    runsAttempted,
    runsCompleted,
  };
  const evaluated = evaluateMetaProgress(meta, CONTENT_PACK);
  return {
    ...meta,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
  };
}

function makeKeyEvent(code: string, extra?: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    code,
    key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
    stopPropagation() {},
    ...extra,
  } as unknown as KeyboardEvent;
}

function makeLockedSpeciesMember(speciesId: string, uid = 'beast_locked_wild'): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'front',
    level: 3,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 1,
    maxCharge: 3,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
  };
}

function makeSettledMetaInStorage(env: TestEnv): {
  readonly settledMeta: MetaProgress;
  readonly chosenStarters: readonly string[];
  readonly chosenRelicId: string;
  readonly chosenDifficultyId: string;
} {
  // 3 corrode + 3 others = 6 bound unlocks corrode_rust + relic_night_lantern; 1 win unlocks abyssal
  const corrodeIds = CONTENT_PACK.species
    .filter((s) => s.clan === 'corrode')
    .slice(0, 3)
    .map((s) => s.id);
  const preMeta = makeMetaWithBoundSpecies(
    [corrodeIds[0]!, corrodeIds[1]!, 'echo_eave', 'ember_candle', 'seal_stele'],
    { runsAttempted: 0, runsCompleted: 0, bestFloor: 4 },
  );
  const run1Base = createRun(20261128, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    codex: preMeta.codex,
  });
  const sixBoundMeta = makeMetaWithBoundSpecies(
    [...corrodeIds, 'echo_eave', 'ember_candle', 'seal_stele'],
    { runsAttempted: 0, runsCompleted: 0, bestFloor: 5 },
  );
  const terminalVictory: RunState = {
    ...run1Base,
    phase: 'victory',
    floor: 5,
    codex: sixBoundMeta.codex,
    stats: {
      ...run1Base.stats,
      maxFloorReached: 5,
      battlesWon: 9,
      newlyPactedSpeciesIds: [corrodeIds[2]!],
    },
  };

  // Settle Run 1 -> writes nightcodex.meta.v1 (v2) with lastRunSummary & lastRunUnlocks, clears run.v1
  const committed = commitSettledRunToStorage(preMeta, terminalVictory, CONTENT_PACK);
  expect(committed.metaWrite.ok).toBe(true);
  expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);

  const chosenStarters = ['corrode_rust', 'echo_eave', 'corrode_moss'] as const;
  const chosenRelicId = 'relic_night_lantern';
  const chosenDifficultyId = 'abyssal';
  const selRes = updateHubSelection(
    committed.meta,
    {
      starterIds: chosenStarters,
      startingRelicId: chosenRelicId,
      difficultyId: chosenDifficultyId,
    },
    CONTENT_PACK,
  );
  expect(selRes.ok).toBe(true);
  if (!selRes.ok) {
    throw new Error(`Unexpected selection rejection: ${selRes.reason}`);
  }
  const writeRes = saveMetaProgress(selRes.meta, undefined, undefined, { content: CONTENT_PACK });
  expect(writeRes.ok).toBe(true);

  return {
    settledMeta: selRes.meta,
    chosenStarters,
    chosenRelicId,
    chosenDifficultyId,
  };
}

// =============================================================================
// R19 Finding 1 [P0] — M3 Base Camp / Fresh-Boot Persistence Break
// =============================================================================

describe('R19 Finding 1 [P0]: M3 Base Camp F5 reload & fresh-boot loadout/seed/baseline fidelity', () => {
  it('F5 after run settlement reopens Base Camp with preserved harvest/unlocks/loadout, skips overwriting run.v1, survives second F5, and embarks cleanly with chosen M3 loadout & non-repeating seed', () => {
    const env = installTestEnv();
    const { chosenStarters, chosenRelicId, chosenDifficultyId } = makeSettledMetaInStorage(env);

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      baseCampOpen: boolean;
      baseCampOverlay: { isOpen: () => boolean } | null;
      embarkFromBaseCamp: () => void;
    };

    try {
      // Constructor MUST NOT overwrite nightcodex.run.v1 while player is in Base Camp!
      expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);
      expect(loadRunSave().status).toBe('empty');

      // Backing runState must be valid and honor M3 Hub loadout + deterministic non-repeating seed
      expect(priv.runState).not.toBeNull();
      expect(priv.runState!.party.members.map((m) => m.speciesId)).toEqual([...chosenStarters]);
      expect(priv.runState!.startingRelicIds).toEqual([chosenRelicId]);
      expect(priv.runState!.relics.some((r) => r.id === chosenRelicId)).toBe(true);
      expect(priv.runState!.difficultyId).toBe(chosenDifficultyId);
      expect(priv.runState!.seed).not.toBe(20261128);

      // create() MUST automatically open Base Camp overlay displaying preserved lastRunSummary/unlocks/loadout
      scene.create();
      expect(priv.baseCampOpen).toBe(true);
      expect(priv.baseCampOverlay?.isOpen()).toBe(true);
      expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);

      const backdrop = uiContainer.querySelectorAll('.nc-basecamp-backdrop')[0];
      expect(backdrop).toBeDefined();
      expect(backdrop!.hidden).toBe(false);
      expect(uiContainer.textContent).toContain('锈蚀兽');
      expect(uiContainer.textContent).toContain('夜巡竹灯');
      expect(uiContainer.textContent).toContain('渊夜试炼');

      // Simulating pagehide / second F5 before embark MUST NOT leak backing runState to nightcodex.run.v1
      env.emitWindowEvent('pagehide');
      expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);

      // Embarking from Base Camp closes Base Camp, writes run.v1, and launches chosen M3 loadout + distinct seed
      priv.embarkFromBaseCamp();
      expect(priv.baseCampOpen).toBe(false);
      expect(priv.baseCampOverlay?.isOpen()).toBe(false);
      expect(priv.runState!.phase).toBe('explore');
      expect(priv.runState!.floor).toBe(1);
      expect(priv.runState!.party.members.map((m) => m.speciesId)).toEqual([...chosenStarters]);
      expect(priv.runState!.startingRelicIds).toEqual([chosenRelicId]);
      expect(priv.runState!.relics.some((r) => r.id === chosenRelicId)).toBe(true);
      expect(priv.runState!.difficultyId).toBe(chosenDifficultyId);
      expect(priv.runState!.seed).not.toBe(20261128);

      // Now nightcodex.run.v1 IS persisted and matches embarked M3 run
      const savedRun = loadRunSave();
      expect(savedRun.status).toBe('ok');
      if (savedRun.status === 'ok') {
        expect(savedRun.data.state.party.members.map((m) => m.speciesId)).toEqual([
          ...chosenStarters,
        ]);
        expect(savedRun.data.state.startingRelicIds).toEqual([chosenRelicId]);
        expect(savedRun.data.state.difficultyId).toBe(chosenDifficultyId);
        expect(savedRun.data.state.seed).toBe(priv.runState!.seed);
      }
    } finally {
      scene.dispose();
    }
  });

  it('fresh boot with saved meta (lastRunSummary=null, runsAttempted>0) honors M3 Hub loadout, non-repeating seed, and actual unbound starter baseline', () => {
    const env = installTestEnv();
    // 5 bound species WITHOUT pacting seal_stele -> unlocks seal_stele as unbound starter!
    // Also 3 corrode + 1 win -> unlocks corrode_rust + abyssal; add 1 more non-seal_stele for 6 bound -> relic_night_lantern
    const corrodeIds = CONTENT_PACK.species
      .filter((s) => s.clan === 'corrode')
      .slice(0, 3)
      .map((s) => s.id);
    const metaBase = makeMetaWithBoundSpecies(
      [...corrodeIds, 'echo_eave', 'ember_candle', 'echo_well'],
      { runsAttempted: 2, runsCompleted: 1, bestFloor: 5 },
    );
    expect(metaBase.codex.entries['seal_stele']?.pactedCount ?? 0).toBe(0);
    const selRes = updateHubSelection(
      metaBase,
      {
        starterIds: ['seal_stele', 'corrode_rust', 'echo_eave'],
        startingRelicId: 'relic_night_lantern',
        difficultyId: 'abyssal',
      },
      CONTENT_PACK,
    );
    expect(selRes.ok).toBe(true);
    if (!selRes.ok) throw new Error(selRes.reason);
    const metaNoSummary: MetaProgress = { ...selRes.meta, lastRunSummary: null, lastRunUnlocks: [] };
    expect(saveMetaProgress(metaNoSummary, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      baseCampOpen: boolean;
      preRunUnboundStarterIds: readonly string[];
    };

    try {
      scene.create();
      expect(priv.baseCampOpen).toBe(false);
      expect(priv.runState!.party.members.map((m) => m.speciesId)).toEqual([
        'seal_stele',
        'corrode_rust',
        'echo_eave',
      ]);
      expect(priv.runState!.startingRelicIds).toEqual(['relic_night_lantern']);
      expect(priv.runState!.relics.some((r) => r.id === 'relic_night_lantern')).toBe(true);
      expect(priv.runState!.difficultyId).toBe('abyssal');
      expect(priv.runState!.seed).not.toBe(20261128);
      // preRunUnboundStarterIds computed from ACTUAL loadout.starterParty (seal_stele), not DEFAULT_STARTER_PARTY
      expect(priv.preRunUnboundStarterIds).toEqual(['seal_stele']);
      expect(env.storage.has(RUN_STORAGE_KEY)).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('preserves unbound selected starter across F5-in-Base-Camp without premature meta merge so embarking & settling still unlocks the milestone', () => {
    const env = installTestEnv();
    const lanternRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'relic_start_night_lantern');
    if (!lanternRule || lanternRule.condition.kind !== 'codex_bound_count') {
      throw new Error('Expected codex_bound_count rule: relic_start_night_lantern');
    }
    const lanternTarget = lanternRule.condition.count;
    const r1TargetCount = lanternTarget - 1;
    const pool = ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'corrode_rust'];
    const preMetaSpecies = pool.slice(0, r1TargetCount - 1);
    const r1FinalSpecies = pool.slice(0, r1TargetCount);
    const r1NewSpeciesId = r1FinalSpecies[r1FinalSpecies.length - 1]!;

    // (lanternTarget - 1) bound species -> unlocks seal_stele as UNBOUND starter, NOT yet 夜巡竹灯
    const preMeta = makeMetaWithBoundSpecies(preMetaSpecies, {
      runsAttempted: 0,
      runsCompleted: 0,
      bestFloor: 2,
    });
    const run1 = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex: preMeta.codex,
    });
    const r1BoundCodex = makeMetaWithBoundSpecies(r1FinalSpecies).codex;
    const settled = commitSettledRunToStorage(
      preMeta,
      {
        ...run1,
        phase: 'gameover',
        codex: r1BoundCodex,
        stats: { ...run1.stats, newlyPactedSpeciesIds: [r1NewSpeciesId] },
      },
      CONTENT_PACK,
    );
    expect(settled.metaWrite.ok).toBe(true);
    // Select newly unlocked UNBOUND starter seal_stele in Base Camp before hitting F5
    const picked = updateHubSelection(
      settled.meta,
      { starterIds: ['seal_stele', 'echo_eave', 'corrode_moss'] },
      CONTENT_PACK,
    );
    expect(picked.ok).toBe(true);
    if (!picked.ok) throw new Error(picked.reason);
    expect(saveMetaProgress(picked.meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );

    // Hit F5 in Base Camp
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      baseCampOpen: boolean;
      lastRunPrevCodexCount: number | null;
      embarkFromBaseCamp: () => void;
      persistProgressAfterStep: (prev: RunState, next: RunState, input: { type: string }) => void;
    };

    try {
      scene.create();
      expect(priv.baseCampOpen).toBe(true);
      // Disk meta MUST still have seal_stele pactedCount === 0 before embark!
      const loadedMeta = loadMetaSave();
      expect(loadedMeta.status).toBe('ok');
      if (loadedMeta.status === 'ok') {
        expect(loadedMeta.data.codex.entries['seal_stele']?.pactedCount ?? 0).toBe(0);
        expect(loadedMeta.data.codex.pactedSpeciesCount).toBe(r1TargetCount);
      }

      // Embark Run 2 with seal_stele -> codex grows r1TargetCount -> lanternTarget -> gameover -> 夜巡竹灯 MUST unlock!
      priv.embarkFromBaseCamp();
      const embarked = priv.runState!;
      expect(embarked.codex.pactedSpeciesCount).toBe(lanternTarget);
      priv.persistProgressAfterStep(
        embarked,
        { ...embarked, phase: 'gameover' },
        { type: 'use_skill' },
      );

      expect(priv.lastRunPrevCodexCount).toBe(r1TargetCount);
      expect((priv.metaProgress?.lastRunUnlocks ?? []).map((u) => u.title)).toContain('夜巡竹灯');
    } finally {
      scene.dispose();
    }
  });

  it('brand-new Run 1 keeps deterministic seed 20261128 and tracks unbound default starters for accurate lastRunPrevCodexCount=0; isolated ?seed= / ?fresh=1 stays isolated', () => {
    // Part A: Brand-new Run 1
    const env1 = installTestEnv('');
    const scene1 = new ExploreScene();
    const priv1 = scene1 as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      baseCampOpen: boolean;
      preRunUnboundStarterIds: readonly string[];
      lastRunPrevCodexCount: number | null;
      persistProgressAfterStep: (prev: RunState, next: RunState, input: { type: string }) => void;
    };
    try {
      scene1.create();
      expect(priv1.baseCampOpen).toBe(false);
      expect(priv1.runState!.seed).toBe(20261128);
      expect(priv1.runState!.party.members.map((m) => m.speciesId)).toEqual([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
      ]);
      // Before Run 1, disk meta had 0 bound species -> all 3 starters are preRunUnboundStarterIds
      expect(priv1.preRunUnboundStarterIds).toEqual([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
      ]);

      // Settling Run 1 reports lastRunPrevCodexCount === 0 (0 -> 3 bound)
      const r1 = priv1.runState!;
      priv1.persistProgressAfterStep(r1, { ...r1, phase: 'gameover' }, { type: 'use_skill' });
      expect(priv1.lastRunPrevCodexCount).toBe(0);
    } finally {
      scene1.dispose();
    }

    // Part B: Isolated ?seed=7777 does NOT load or overwrite disk meta/run or open Base Camp
    const metaBeforeIsolated = env1.storage.get(META_STORAGE_KEY);
    env1.setSearch('?seed=7777');
    const sceneIso = new ExploreScene();
    const privIso = sceneIso as unknown as {
      runState: RunState | null;
      baseCampOpen: boolean;
      persistRun: boolean;
      persistMeta: boolean;
    };
    try {
      sceneIso.create();
      expect(privIso.baseCampOpen).toBe(false);
      expect(privIso.persistRun).toBe(false);
      expect(privIso.persistMeta).toBe(false);
      expect(privIso.runState!.seed).toBe(7777);
      expect(env1.storage.get(META_STORAGE_KEY)).toBe(metaBeforeIsolated);
      expect(env1.storage.has(RUN_STORAGE_KEY)).toBe(false);
    } finally {
      sceneIso.dispose();
    }
  });
});

// =============================================================================
// R19 Finding 2 [P1] — Settlement [R] Quick-Relaunch & Complete baseCampOpen Guards
// =============================================================================

describe('R19 Finding 2 [P1]: Settlement [R] enforces M3 starter unlock rules & baseCampOpen guards all HUD/hold-move inputs', () => {
  it('blocks locked wild/Boss species smuggling on Settlement [R] button click AND KeyR, launching validated unlocked Hub squad, starting relic, difficulty, and next seed', () => {
    const env = installTestEnv();
    const { settledMeta, chosenStarters, chosenRelicId, chosenDifficultyId } =
      makeSettledMetaInStorage(env);

    // Pick a real Boss encounter species guaranteed NOT to be in unlockedStarterIds
    const unlockedSet = new Set(evaluateMetaProgress(settledMeta, CONTENT_PACK).unlockedStarterIds);
    const bossEncounter = CONTENT_PACK.encounters.find(
      (e) => e.tier === 'boss' && !unlockedSet.has(e.speciesId),
    )!;
    const lockedBoss = CONTENT_PACK.species.find((s) => s.id === bossEncounter.speciesId)!;
    expect(lockedBoss).toBeDefined();

    // Test both triggers: (1) clicking [R] 原阵快速再潜 on SettlementOverlay, (2) pressing KeyR
    for (const triggerMode of ['button', 'keyR'] as const) {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      });
      const priv = scene as unknown as {
        runState: RunState | null;
        metaProgress: MetaProgress | null;
        baseCampOpen: boolean;
        openBaseCampOnCreate: boolean;
        settlementOverlay: { isOpen: () => boolean } | null;
        refreshViewModel: () => void;
        onKeyDown: (ev: KeyboardEvent) => void;
      };

      try {
        scene.create();
        // Put scene in terminal Settlement view with a caught locked Boss sitting in party.members[0]!
        const prevSeed = 20261128;
        const baseRun = createRun(prevSeed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          content: CONTENT_PACK,
          codex: settledMeta.codex,
        });
        const terminalWithCaughtBoss: RunState = {
          ...baseRun,
          phase: triggerMode === 'button' ? 'gameover' : 'victory',
          party: {
            ...baseRun.party,
            members: [
              makeLockedSpeciesMember(lockedBoss.id),
              baseRun.party.members[1]!,
              baseRun.party.members[2]!,
            ],
          },
        };
        priv.baseCampOpen = false;
        priv.openBaseCampOnCreate = false;
        priv.metaProgress = settledMeta;
        priv.runState = terminalWithCaughtBoss;
        priv.refreshViewModel();
        expect(priv.settlementOverlay?.isOpen()).toBe(true);

        if (triggerMode === 'button') {
          const buttons = uiContainer.querySelectorAll('button');
          const restartBtn = buttons.find((b) => b.textContent.includes('[R]'));
          expect(restartBtn).toBeDefined();
          restartBtn!.click();
        } else {
          priv.onKeyDown(makeKeyEvent('KeyR'));
        }

        // Launched run MUST be fresh Floor 1 with validated Hub squad (ZERO locked Boss species!),
        // starting relic, difficulty, non-repeating seed, settlement closed, baseCamp closed!
        const nextRun = priv.runState!;
        expect(nextRun.phase).toBe('explore');
        expect(nextRun.floor).toBe(1);
        expect(nextRun.party.members.map((m) => m.speciesId)).toEqual([...chosenStarters]);
        expect(nextRun.party.members.some((m) => m.speciesId === lockedBoss.id)).toBe(false);
        expect(nextRun.startingRelicIds).toEqual([chosenRelicId]);
        expect(nextRun.relics.some((r) => r.id === chosenRelicId)).toBe(true);
        expect(nextRun.difficultyId).toBe(chosenDifficultyId);
        expect(nextRun.seed).not.toBe(prevSeed);
        expect(priv.baseCampOpen).toBe(false);
        expect(priv.settlementOverlay?.isOpen()).toBe(false);
      } finally {
        scene.dispose();
      }
    }
  });

  it('isolated ?seed= / null-meta terminal [R] quick-relaunch also refuses to leak locked Boss species into Floor 1', () => {
    const env = installTestEnv('?seed=4242');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      refreshViewModel: () => void;
      onKeyDown: (ev: KeyboardEvent) => void;
    };

    try {
      scene.create();
      const bossEncounter = CONTENT_PACK.encounters.find((e) => e.tier === 'boss')!;
      const lockedBoss = CONTENT_PACK.species.find((s) => s.id === bossEncounter.speciesId)!;
      const baseRun = priv.runState!;
      priv.metaProgress = null;
      priv.runState = {
        ...baseRun,
        phase: 'gameover',
        party: {
          ...baseRun.party,
          members: [
            makeLockedSpeciesMember(lockedBoss.id),
            baseRun.party.members[1]!,
            baseRun.party.members[2]!,
          ],
        },
      };
      priv.refreshViewModel();
      priv.onKeyDown(makeKeyEvent('KeyR'));

      const nextRun = priv.runState!;
      expect(nextRun.phase).toBe('explore');
      expect(nextRun.floor).toBe(1);
      expect(nextRun.party.members.map((m) => m.speciesId)).toEqual([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
      ]);
      expect(nextRun.party.members.some((m) => m.speciesId === lockedBoss.id)).toBe(false);
      expect(nextRun.seed).not.toBe(4242);
      expect(env.storage.has(RUN_STORAGE_KEY)).toBe(false);
      expect(env.storage.has(META_STORAGE_KEY)).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('guards ALL HUD callbacks, keyboard inputs, and hold-to-move loop against baseCampOpen (even headless when baseCampOverlay is null) and resets baseCampOpen=false on restart in updatePresentationState', () => {
    installTestEnv('?fresh=1');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });

    type SceneInternals = {
      runState: RunState | null;
      baseCampOpen: boolean;
      baseCampOverlay: { isOpen: () => boolean; destroy: () => void } | null;
      heldMoveDirs: Array<{ readonly code: string; readonly dir: 'up' | 'down' | 'left' | 'right' }>;
      heldMoveCooldownSec: number;
      isAnyModalOrPendingChoiceOpen: () => boolean;
      mapKeyToInput: (code: string, isRepeat: boolean) => unknown;
      onKeyDown: (ev: KeyboardEvent) => void;
      dispatch: (input: { type: string; [k: string]: unknown }) => void;
      cycleBattleTarget: () => void;
      requestAttemptPact: () => void;
      updatePresentationState: (
        input: { type: string },
        prev: RunState,
        next: RunState,
        prevBattle: unknown,
      ) => void;
      refreshViewModel: () => void;
    };

    const priv = scene as unknown as SceneInternals;

    try {
      scene.create();
      // Mount a battle-phase state so battle HUD buttons (skills, target cycle, pact, flee, party slots) exist in DOM
      const baseExplore = priv.runState!;
      const dispatchSpy = vi.spyOn(priv, 'dispatch');
      const cycleSpy = vi.spyOn(priv, 'cycleBattleTarget');
      const pactSpy = vi.spyOn(priv, 'requestAttemptPact');

      // Case 1: Explore phase with baseCampOpen=true AND baseCampOverlay=null (headless edge case!)
      priv.baseCampOverlay?.destroy();
      priv.baseCampOverlay = null;
      priv.baseCampOpen = true;

      expect(priv.isAnyModalOrPendingChoiceOpen()).toBe(true);
      expect(priv.mapKeyToInput('KeyW', false)).toBeNull();
      expect(priv.mapKeyToInput('Digit2', false)).toBeNull();
      expect(priv.mapKeyToInput('KeyR', false)).toBeNull();

      // Hold-to-move loop in update() MUST NOT dispatch move and MUST clear heldMoveDirs!
      priv.heldMoveDirs = [{ code: 'KeyD', dir: 'right' }];
      priv.heldMoveCooldownSec = 0;
      scene.update(1000, 160);
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(priv.heldMoveDirs).toHaveLength(0);

      // Explore party slot click ([2]) MUST NOT dispatch switch_active!
      const partySlots = uiContainer.querySelectorAll('.nc-party-slot');
      expect(partySlots.length).toBeGreaterThanOrEqual(2);
      partySlots[1]!.disabled = false;
      partySlots[1]!.click();
      expect(dispatchSpy).not.toHaveBeenCalled();

      // Keyboard WASD / KeyR / Digit2 MUST NOT dispatch when baseCampOpen=true!
      priv.onKeyDown(makeKeyEvent('KeyD'));
      priv.onKeyDown(makeKeyEvent('Digit2'));
      priv.onKeyDown(makeKeyEvent('KeyR'));
      expect(dispatchSpy).not.toHaveBeenCalled();

      // Case 2: Synthesize active battle buttons while baseCampOpen=true -> skill / target / pact / flee / restart all blocked!
      const enemyUnit = makeLockedSpeciesMember('corrode_moss', 'foe_1');
      const enemyUnit2 = makeLockedSpeciesMember('seal_stele', 'foe_2');
      priv.runState = {
        ...baseExplore,
        phase: 'battle',
        battle: {
          encounterId: 'enc_guard_test',
          isBoss: false,
          turn: 1,
          enemies: [enemyUnit, { ...enemyUnit2, row: 'back' }],
          enemyIntents: [],
          pactTargetUid: enemyUnit.uid,
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          awaitingAction: 'player',
          pactFactors: {
            weakness: 1,
            sameClanCount: 1,
            hostility: 0,
            chanceBp: 5500,
            bondCondition: null,
            conditionMet: true,
            breakdown: {
              baseBp: 2500,
              weaknessBp: 800,
              sameClanBp: 800,
              hostilityPenaltyBp: 0,
            },
          },
          triggeredOnceKeys: [],
        },
      };
      priv.refreshViewModel();
      // Keep baseCampOpen=true (and overlay null) and force-enable HUD buttons to test Scene-level guards directly
      const allButtons = uiContainer.querySelectorAll('button');
      const skillBtn = allButtons.find((b) => b.textContent.includes('[J]'));
      const targetBtn = allButtons.find((b) => b.textContent.includes('[Tab]'));
      const pactBtn = allButtons.find((b) => b.textContent.includes('[P]'));
      const fleeBtn = allButtons.find((b) => b.textContent.includes('[F]'));
      expect(skillBtn).toBeDefined();
      expect(targetBtn).toBeDefined();
      expect(pactBtn).toBeDefined();
      expect(fleeBtn).toBeDefined();
      for (const btn of [skillBtn!, targetBtn!, pactBtn!, fleeBtn!]) {
        btn.disabled = false;
        btn.click();
      }
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(cycleSpy).not.toHaveBeenCalled();
      expect(pactSpy).not.toHaveBeenCalled();

      // Case 3: updatePresentationState resets baseCampOpen=false when input.type === 'restart'
      expect(priv.baseCampOpen).toBe(true);
      priv.updatePresentationState({ type: 'restart' }, baseExplore, baseExplore, null);
      expect(priv.baseCampOpen).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('preserves ExploreScene.ts architectural redlines (zero forbidden terms, zero deep sim imports) & deterministic deriveEmbarkSeed progression', () => {
    const src = fs.readFileSync(path.resolve('src/scenes/ExploreScene.ts'), 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/);

    expect(deriveEmbarkSeed(20261128, 0)).toBe(20261128);
    expect(deriveEmbarkSeed(20261128, 1)).toBe(20261129);
    expect(deriveEmbarkSeed(20261128, 2)).toBe(20261130);
    expect(deriveEmbarkSeed(0xffffffff, 1)).toBe(1);
  });

  it('also blocks locked Boss smuggling on mid-run KeyR and direct terminal dispatch({ type: restart })', () => {
    const env = installTestEnv();
    const { settledMeta, chosenStarters } = makeSettledMetaInStorage(env);
    const bossEnc = CONTENT_PACK.encounters.find((e) => e.tier === 'boss')!;
    const lockedBoss = CONTENT_PACK.species.find((s) => s.id === bossEnc.speciesId)!;

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      baseCampOpen: boolean;
      openBaseCampOnCreate: boolean;
      refreshViewModel: () => void;
      onKeyDown: (ev: KeyboardEvent) => void;
      dispatch: (input: { type: 'restart' }) => void;
    };

    try {
      scene.create();
      priv.baseCampOpen = false;
      priv.openBaseCampOnCreate = false;
      priv.metaProgress = settledMeta;

      // Mid-run KeyR with caught locked Boss in party.members[0]
      const midRun = priv.runState!;
      priv.runState = {
        ...midRun,
        phase: 'explore',
        floor: 2,
        party: {
          ...midRun.party,
          members: [
            makeLockedSpeciesMember(lockedBoss.id),
            midRun.party.members[1]!,
            midRun.party.members[2]!,
          ],
        },
      };
      priv.refreshViewModel();
      priv.onKeyDown(makeKeyEvent('KeyR'));
      expect(priv.runState!.floor).toBe(1);
      expect(priv.runState!.party.members.map((m) => m.speciesId)).toEqual([...chosenStarters]);
      expect(priv.runState!.party.members.some((m) => m.speciesId === lockedBoss.id)).toBe(false);

      // Direct terminal dispatch({ type: 'restart' }) with caught locked Boss
      const runBeforeTerminal = priv.runState!;
      priv.runState = {
        ...runBeforeTerminal,
        phase: 'gameover',
        party: {
          ...runBeforeTerminal.party,
          members: [
            makeLockedSpeciesMember(lockedBoss.id),
            runBeforeTerminal.party.members[1]!,
            runBeforeTerminal.party.members[2]!,
          ],
        },
      };
      priv.dispatch({ type: 'restart' });
      expect(priv.runState!.phase).toBe('explore');
      expect(priv.runState!.floor).toBe(1);
      expect(priv.runState!.party.members.map((m) => m.speciesId)).toEqual([...chosenStarters]);
      expect(priv.runState!.party.members.some((m) => m.speciesId === lockedBoss.id)).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('RedTeam R1 #1: 3 consecutive mid-run [R] presses with runsAttempted=1 produce strictly monotonic distinct seeds (20261129 -> 20261130 -> 20261131 -> 20261132) with zero ping-pong and never rewind after terminal settlement', () => {
    const env = installTestEnv();
    const { settledMeta } = makeSettledMetaInStorage(env);
    expect(settledMeta.runsAttempted).toBe(1);

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      embarkFromBaseCamp: () => void;
      onKeyDown: (ev: KeyboardEvent) => void;
    };

    try {
      scene.create();
      // Embark Run 2 from Base Camp -> deterministic seed 20261129
      priv.embarkFromBaseCamp();
      expect(priv.runState!.seed).toBe(20261129);

      // 3 consecutive mid-run [R] presses MUST monotonically advance 20261130 -> 20261131 -> 20261132
      const observedSeeds: number[] = [priv.runState!.seed];
      for (let i = 0; i < 3; i += 1) {
        priv.onKeyDown(makeKeyEvent('KeyR'));
        observedSeeds.push(priv.runState!.seed);
      }
      expect(observedSeeds).toEqual([20261129, 20261130, 20261131, 20261132]);
      expect(new Set(observedSeeds).size).toBe(4);

      // Settling after those mid-run restarts (runsAttempted=2, prevSeed=20261132) MUST NOT rewind to 20261130!
      priv.metaProgress = { ...settledMeta, runsAttempted: 2 };
      priv.runState = { ...priv.runState!, phase: 'gameover' };
      priv.onKeyDown(makeKeyEvent('KeyR'));
      expect(priv.runState!.seed).toBe(20261133);
    } finally {
      scene.dispose();
    }
  });

  it('RedTeam R1 #2: direct mid-run dispatch({ type: restart }) with caught locked Boss in party launches validated Hub loadout (zero smuggling)', () => {
    const env = installTestEnv();
    const { settledMeta, chosenStarters, chosenRelicId, chosenDifficultyId } =
      makeSettledMetaInStorage(env);
    const bossEnc = CONTENT_PACK.encounters.find((e) => e.tier === 'boss')!;
    const lockedBoss = CONTENT_PACK.species.find((s) => s.id === bossEnc.speciesId)!;

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      baseCampOpen: boolean;
      openBaseCampOnCreate: boolean;
      dispatch: (input: { type: 'restart'; seed?: number }) => void;
    };

    try {
      scene.create();
      priv.baseCampOpen = false;
      priv.openBaseCampOnCreate = false;
      priv.metaProgress = settledMeta;

      const midRun = priv.runState!;
      priv.runState = {
        ...midRun,
        phase: 'explore',
        floor: 3,
        party: {
          ...midRun.party,
          members: [
            makeLockedSpeciesMember(lockedBoss.id),
            midRun.party.members[1]!,
            midRun.party.members[2]!,
          ],
        },
      };

      // Direct mid-run dispatch({ type: 'restart' }) MUST NOT smuggle lockedBoss into Floor 1!
      priv.dispatch({ type: 'restart' });
      const restarted = priv.runState!;
      expect(restarted.phase).toBe('explore');
      expect(restarted.floor).toBe(1);
      expect(restarted.party.members.map((m) => m.speciesId)).toEqual([...chosenStarters]);
      expect(restarted.party.members.some((m) => m.speciesId === lockedBoss.id)).toBe(false);
      expect(restarted.startingRelicIds).toEqual([chosenRelicId]);
      expect(restarted.difficultyId).toBe(chosenDifficultyId);
    } finally {
      scene.dispose();
    }
  });
});
