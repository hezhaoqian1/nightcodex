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
import { SANCTUARY_UNLOCK_RULES } from '../src/data/unlocks';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  computeMetaHash,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  resolvePackDifficulties,
  resolvePackUnlockRules,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  updateHubSelection,
  type MetaProgress,
  type MetaSavePayload,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene, deriveEmbarkSeed } from '../src/scenes/ExploreScene';
import { createRun, type CodexSnapshot, type ContentPack, type RunState } from '../src/sim/index';
import type { BaseCampView } from '../src/ui/baseCampView';
import type { SaveNoticeView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + localStorage Harness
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

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeEl | null {
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (n: FakeEl): void => {
      if (sel.startsWith('.') && n.classList.contains(sel.slice(1))) out.push(n);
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

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly throwOnRemoveKeys = new Set<string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  public removeItem(key: string): void {
    if (this.throwOnRemoveKeys.has(key)) {
      throw new Error(`Simulated removeItem failure on ${key}`);
    }
    this.store.delete(key);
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
  readonly storage: Map<string, string>;
  readonly throwOnRemoveKeys: Set<string>;
  readonly emitWindowEvent: (type: string) => void;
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
  const throwOnRemoveKeys = new Set<string>();
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();

  const localStorageMock = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      if (throwOnRemoveKeys.has(k)) {
        throw new Error(`Simulated SecurityError on removeItem(${k})`);
      }
      storage.delete(k);
    },
    clear: () => storage.clear(),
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
    location: { search: initialSearch },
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
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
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
    storage,
    throwOnRemoveKeys,
    emitWindowEvent: (type: string) => {
      for (const fn of windowListeners.get(type) ?? []) {
        fn({ type });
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

function makeCodexWithSpecies(speciesIds: readonly string[]): CodexSnapshot {
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of speciesIds) {
    entries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
  }
  const totalSpeciesCount = CONTENT_PACK.species.length;
  const pactedSpeciesCount = Object.keys(entries).length;
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp: Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount)),
  };
}

interface ScenePriv {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  baseCampOpen: boolean;
  preRunBestFloor: number;
  preRunUnlockedRelicIds: readonly string[];
  preRunUnboundStarterIds: readonly string[];
  lastRunPrevCodexCount: number | null;
  saveWriteFailed: boolean;
  saveNotice: SaveNoticeView | null;
  currentVm: UiViewModel;
  embarkFromBaseCamp: () => void;
  openBaseCampFromSettlement: () => void;
  buildCurrentBaseCampView: () => BaseCampView;
  persistProgressAfterStep: (prev: RunState, next: RunState, input: { type: string }) => void;
  flushSaveManually: () => void;
  flushSaveSilently: () => void;
  scheduleDebouncedRunSave: () => void;
  refreshViewModel: () => void;
}

function bootScene(): { scene: ExploreScene; priv: ScenePriv; uiContainer: FakeEl } {
  const uiContainer = new FakeEl('div');
  const scene = new ExploreScene({
    uiContainer: uiContainer as unknown as HTMLElement,
  });
  return { scene, priv: scene as unknown as ScenePriv, uiContainer };
}

describe('mon-qa [19:08] P1: Mid-run F5 reload preserves preRunBaseline (unbound starters, bestFloor, unlockedRelicIds) and never swallows 夜巡竹灯 unlock', () => {
  it('persists preRunUnboundStarterIds across mid-run F5 reload so settling Run 2 after mid-run mergeMetaFromRun still announces 夜巡竹灯', () => {
    const env = installTestEnv('');
    const lanternRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'relic_start_night_lantern');
    if (!lanternRule || lanternRule.condition.kind !== 'codex_bound_count') {
      throw new Error('Expected codex_bound_count rule: relic_start_night_lantern');
    }
    const lanternTarget = lanternRule.condition.count;
    const r1TargetCount = lanternTarget - 1;
    const preLanternPool = [
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'echo_bamboo',
      'echo_string',
    ];
    const preRun1Species = preLanternPool.slice(0, r1TargetCount - 1);
    const r1FinalSpecies = preLanternPool.slice(0, r1TargetCount);
    const r1NewSpeciesId = r1FinalSpecies[r1FinalSpecies.length - 1]!;
    const run2EndSpecies = [
      ...r1FinalSpecies,
      'seal_stele',
      'corrode_rust',
      'corrode_silt',
      'corrode_salt',
    ];
    const run2EndCount = run2EndSpecies.length;

    // Run 1 settled at (lanternTarget - 1) -> seal_stele unlocked & UNBOUND, 夜巡竹灯 still locked
    const preRun1Meta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: makeCodexWithSpecies(preRun1Species),
      bestFloor: 2,
    };
    const r1Base = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex: preRun1Meta.codex,
    });
    const r1Terminal: RunState = {
      ...r1Base,
      phase: 'gameover',
      floor: 2,
      codex: makeCodexWithSpecies(r1FinalSpecies),
      stats: {
        ...r1Base.stats,
        maxFloorReached: 2,
        pactsSucceeded: 1,
        newlyPactedSpeciesIds: [r1NewSpeciesId],
        deathFloor: 2,
        deathCause: 'party_defeated',
      },
    };
    const r1Committed = commitSettledRunToStorage(preRun1Meta, r1Terminal, CONTENT_PACK);
    expect(r1Committed.metaWrite.ok).toBe(true);
    expect(r1Committed.meta.codex.pactedSpeciesCount).toBe(r1TargetCount);
    expect(r1Committed.meta.unlockedStarterIds).toContain('seal_stele');
    expect(r1Committed.meta.unlockedStartingRelicIds).not.toContain('relic_night_lantern');

    // Select newly unlocked UNBOUND starter `seal_stele` in Base Camp
    const picked = updateHubSelection(
      r1Committed.meta,
      { starterIds: ['seal_stele', 'echo_eave', 'corrode_moss'] },
      CONTENT_PACK,
    );
    expect(picked.ok).toBe(true);
    if (!picked.ok) throw new Error(picked.reason);
    expect(saveMetaProgress(picked.meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );

    // Boot into Base Camp and embark Run 2 -> createRun binds seal_stele (r1TargetCount -> lanternTarget)
    const { scene: sceneA, priv: privA } = bootScene();
    try {
      sceneA.create();
      expect(privA.baseCampOpen).toBe(true);
      privA.embarkFromBaseCamp();
      const run2Start = privA.runState!;
      expect(run2Start.codex.pactedSpeciesCount).toBe(lanternTarget);
      expect(privA.preRunUnboundStarterIds).toEqual(['seal_stele']);
      expect(privA.preRunBestFloor).toBe(2);

      // Simulate mid-run battle step that eagerly persists meta (writing lanternTarget + seal_stele to META_STORAGE_KEY!)
      const midRun2: RunState = {
        ...run2Start,
        floor: 3,
        dungeon: { ...run2Start.dungeon, floorIndex: 3 },
        stats: { ...run2Start.stats, maxFloorReached: 3, battlesWon: 1 },
      };
      privA.runState = midRun2;
      privA.persistProgressAfterStep(run2Start, midRun2, { type: 'interact' });

      // Confirm META_STORAGE_KEY ALREADY contains seal_stele (lanternTarget) and bestFloor=3 BEFORE F5!
      const midMetaOnDisk = loadMetaSave(undefined, { content: CONTENT_PACK });
      expect(midMetaOnDisk.status).toBe('ok');
      if (midMetaOnDisk.status === 'ok') {
        expect(midMetaOnDisk.data.codex.pactedSpeciesCount).toBe(lanternTarget);
        expect(midMetaOnDisk.data.bestFloor).toBe(3);
      }
      expect(env.storage.has(RUN_STORAGE_KEY)).toBe(true);
    } finally {
      sceneA.dispose();
    }

    // === SIMULATE MID-RUN F5 RELOAD === (Brand-new ExploreScene from localStorage ONLY!)
    const { scene: sceneB, priv: privB } = bootScene();
    try {
      sceneB.create();
      expect(privB.baseCampOpen).toBe(false);
      // MUST restore pre-run baseline across F5!
      expect(privB.preRunUnboundStarterIds).toEqual(['seal_stele']);
      expect(privB.preRunBestFloor).toBe(2);

      // Now pact 3 wild corrode species (lanternTarget -> run2EndCount) and die in gameover -> settle!
      const resumed = privB.runState!;
      const run2End: RunState = {
        ...resumed,
        phase: 'gameover',
        codex: makeCodexWithSpecies(run2EndSpecies),
        stats: {
          ...resumed.stats,
          pactsSucceeded: 3,
          newlyPactedSpeciesIds: ['corrode_rust', 'corrode_silt', 'corrode_salt'],
          deathFloor: 3,
          deathCause: 'party_defeated',
        },
      };
      privB.runState = run2End;
      privB.persistProgressAfterStep(resumed, run2End, { type: 'use_skill' });
      privB.refreshViewModel();

      // CRITICAL P1 ASSERTION: 夜巡竹灯 MUST NOT BE SWALLOWED AFTER MID-RUN F5!
      const unlockIds = (privB.metaProgress?.lastRunUnlocks ?? []).map((u) => u.id);
      const unlockTitles = (privB.metaProgress?.lastRunUnlocks ?? []).map((u) => u.title);
      expect(unlockIds).toContain('relic_start_night_lantern');
      expect(unlockTitles).toContain('夜巡竹灯');
      expect(unlockIds).toContain('starter_corrode_rust');

      // Unified codex delta: r1TargetCount -> run2EndCount across Settlement, Base Camp initial, and persisted meta!
      expect(privB.metaProgress?.lastRunSummary?.codexBoundBefore).toBe(r1TargetCount);
      expect(privB.currentVm.settlement?.previousCodexBoundCount).toBe(r1TargetCount);
      expect(privB.currentVm.settlement?.codexBoundCount).toBe(run2EndCount);
      expect(privB.currentVm.settlement?.carryoverBullets?.[0]).toContain(
        `${r1TargetCount}/${CONTENT_PACK.species.length} → ${run2EndCount}/${CONTENT_PACK.species.length}`,
      );
    } finally {
      sceneB.dispose();
    }
  });

  it('validates & rejects tampered preRunBaseline in RunSavePayload while remaining backward-compatible with legacy saves omitting it', () => {
    const storage = new MemoryStorage();
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // 1. Legacy save without preRunBaseline still loads ok
    expect(saveRunState(run, storage).ok).toBe(true);
    const legacyLoaded = loadRunSave(storage);
    expect(legacyLoaded.status).toBe('ok');
    if (legacyLoaded.status === 'ok') {
      expect(legacyLoaded.data.preRunBaseline).toBeUndefined();
    }

    // 2. Valid preRunBaseline round-trips cleanly
    expect(
      saveRunState(run, storage, undefined, {
        preRunBaseline: {
          bestFloor: 2,
          unlockedRelicIds: ['relic_night_lantern'],
          unboundStarterIds: ['echo_eave'],
        },
      }).ok,
    ).toBe(true);
    const loadedWithBaseline = loadRunSave(storage);
    expect(loadedWithBaseline.status).toBe('ok');
    if (loadedWithBaseline.status === 'ok') {
      expect(loadedWithBaseline.data.preRunBaseline).toEqual({
        bestFloor: 2,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      });
    }

    // 3. Corrupted preRunBaseline payloads are rejected cleanly
    const rawValid = JSON.parse(storage.getItem(RUN_STORAGE_KEY)!) as Record<string, unknown>;
    const badBaselines: readonly unknown[] = [
      { bestFloor: -1, unlockedRelicIds: [], unboundStarterIds: [] },
      { bestFloor: 99999, unlockedRelicIds: [], unboundStarterIds: [] },
      { bestFloor: 0, unlockedRelicIds: [], unboundStarterIds: ['a', 'b', 'c', 'd'] },
      { bestFloor: 0, unlockedRelicIds: [], unboundStarterIds: ['nonexistent_species_id'] },
      { bestFloor: 0, unlockedRelicIds: ['__proto__'], unboundStarterIds: [] },
      { bestFloor: 0, unlockedRelicIds: [], unboundStarterIds: [], extraKey: 1 },
    ];
    for (const bad of badBaselines) {
      storage.setItem(RUN_STORAGE_KEY, JSON.stringify({ ...rawValid, preRunBaseline: bad }));
      expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }
  });
});

describe('mon-qa [19:08] P2: Base Camp F5 preserves relicsCollected & keeps codex delta 100% consistent across Settlement, Base Camp initial, and Base Camp post-F5', () => {
  it('shows identical relicsCollected (4) and codex delta (0 -> 5/48) on Settlement, Base Camp initial, and Base Camp after F5 reload', () => {
    installTestEnv('');

    const { scene: scene1, priv: priv1 } = bootScene();
    try {
      scene1.create();
      const startState = priv1.runState!;
      expect(startState.codex.pactedSpeciesCount).toBe(3);

      const fourRelics = CONTENT_PACK.relics.slice(0, 4).map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: 0,
        triggeredCount: 0,
      }));
      const terminalRun1: RunState = {
        ...startState,
        phase: 'gameover',
        floor: 3,
        dungeon: { ...startState.dungeon, floorIndex: 3 },
        relics: fourRelics,
        codex: makeCodexWithSpecies([
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'echo_bamboo',
          'echo_string',
        ]),
        stats: {
          ...startState.stats,
          maxFloorReached: 3,
          battlesWon: 7,
          pactsSucceeded: 2,
          newlyPactedSpeciesIds: ['echo_bamboo', 'echo_string'],
          deathFloor: 3,
          deathCause: 'party_defeated',
        },
      };

      priv1.runState = terminalRun1;
      priv1.persistProgressAfterStep(startState, terminalRun1, { type: 'use_skill' });
      priv1.refreshViewModel();

      // 1. Settlement Overlay
      const settlement = priv1.currentVm.settlement!;
      expect(settlement).not.toBeNull();
      expect(settlement.relicsCollected).toBe(4);
      expect(settlement.previousCodexBoundCount).toBe(0);
      expect(settlement.codexBoundCount).toBe(5);
      expect(settlement.carryoverBullets?.[0]).toContain(
        `0/${CONTENT_PACK.species.length} → 5/${CONTENT_PACK.species.length}`,
      );
      expect(settlement.carryoverBullets?.[0]).toContain('含首发首次入谱 3 种');

      // 2. Base Camp initial entry (same session)
      priv1.openBaseCampFromSettlement();
      const baseCampInitial = priv1.buildCurrentBaseCampView();
      expect(baseCampInitial.lastRun?.relicsCollected).toBe(4);
      expect(baseCampInitial.lastRun?.codexBoundBefore).toBe(0);
      expect(baseCampInitial.lastRun?.codexBoundAfter).toBe(5);
    } finally {
      scene1.dispose();
    }

    // 3. Base Camp after F5 reload (brand-new ExploreScene from localStorage ONLY!)
    const { scene: scene2, priv: priv2 } = bootScene();
    try {
      scene2.create();
      expect(priv2.baseCampOpen).toBe(true);
      const baseCampAfterF5 = priv2.buildCurrentBaseCampView();
      expect(baseCampAfterF5.lastRun?.relicsCollected).toBe(4);
      expect(baseCampAfterF5.lastRun?.codexBoundBefore).toBe(0);
      expect(baseCampAfterF5.lastRun?.codexBoundAfter).toBe(5);
    } finally {
      scene2.dispose();
    }
  });

  it('remains backward-compatible with legacy meta saves lacking relicsCollected/codexBoundBefore and rejects tampered summary values', () => {
    const storage = new MemoryStorage();
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const settled = commitSettledRunToStorage(
      baseMeta,
      { ...run, phase: 'gameover' },
      CONTENT_PACK,
      storage,
      () => 1796200000000,
    );
    expect(settled.metaWrite.ok).toBe(true);

    // Strip new optional fields and recompute hash -> legacy v2 save MUST still load ok!
    const saved = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    const legacySummary = {
      outcome: saved.lastRunSummary!.outcome,
      floorReached: saved.lastRunSummary!.floorReached,
      maxFloors: saved.lastRunSummary!.maxFloors,
      newlyPactedSpeciesIds: saved.lastRunSummary!.newlyPactedSpeciesIds,
      battlesWon: saved.lastRunSummary!.battlesWon,
      difficultyId: saved.lastRunSummary!.difficultyId,
      deathCause: saved.lastRunSummary!.deathCause,
    };
    const legacyPayload = { ...saved, lastRunSummary: legacySummary };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...legacyPayload, metaHash: computeMetaHash(legacyPayload) }),
    );
    const legacyRes = loadMetaSave(storage, { content: CONTENT_PACK });
    expect(legacyRes.status).toBe('ok');

    // Tampered codexBoundBefore > pactedSpeciesCount -> tampered_meta_unlocks
    const badBefore = {
      ...saved,
      lastRunSummary: { ...saved.lastRunSummary!, codexBoundBefore: 99 },
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...badBefore, metaHash: computeMetaHash(badBefore) }),
    );
    expect(loadMetaSave(storage, { content: CONTENT_PACK })).toEqual({
      status: 'corrupted',
      reason: 'tampered_meta_unlocks',
    });

    // Tampered relicsCollected out of bounds -> invalid_meta_fields
    const badRelics = {
      ...saved,
      lastRunSummary: { ...saved.lastRunSummary!, relicsCollected: 999 },
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...badRelics, metaHash: computeMetaHash(badRelics) }),
    );
    expect(loadMetaSave(storage, { content: CONTENT_PACK })).toEqual({
      status: 'corrupted',
      reason: 'invalid_meta_fields',
    });
  });
});

describe('R24 Deep Audit P1-3, P1-4, P2-1, P2-2: Terminal clearRunSave consistency, malformed progression guards, finite order sort & seed/counter bounds', () => {
  it('[P1-3] propagates removeItem(RUN_STORAGE_KEY) failures in persistProgressAfterStep, flushSaveSilently, and scheduleDebouncedRunSave without resetting saveWriteFailed', () => {
    vi.useFakeTimers();
    const env = installTestEnv('?fresh=1&resume=1');
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    const activeRun = createRun(95101, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(activeRun).ok).toBe(true);

    const { scene, priv } = bootScene();
    try {
      scene.create();
      expect(priv.saveWriteFailed).toBe(false);

      // 1. Natural termination in persistProgressAfterStep when removeItem throws -> MUST set saveWriteFailed=true!
      env.throwOnRemoveKeys.add(RUN_STORAGE_KEY);
      const prev = priv.runState!;
      const terminal: RunState = { ...prev, phase: 'gameover' };
      priv.runState = terminal;
      priv.persistProgressAfterStep(prev, terminal, { type: 'use_skill' });
      expect(priv.saveWriteFailed).toBe(true);
      expect(priv.saveNotice?.tone).toBe('warn');

      // 2. Subsequent flushSaveSilently (pagehide) MUST keep saveWriteFailed=true (never overwrite back to false!)
      env.emitWindowEvent('pagehide');
      expect(priv.saveWriteFailed).toBe(true);

      // 3. scheduleDebouncedRunSave firing on terminal state when removeItem throws MUST keep/set saveWriteFailed=true!
      priv.saveWriteFailed = false;
      priv.scheduleDebouncedRunSave();
      vi.advanceTimersByTime(400);
      expect(priv.saveWriteFailed).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-4] guards malformed terminalState.stats, null meta in updateHubSelection, and null codex in non-terminal settleRunToMeta without throwing TypeError', () => {
    const malformedTerminal = {
      phase: 'gameover',
      floor: 1,
      maxFloors: 5,
      codex: { entries: {}, pactedSpeciesCount: 0, totalSpeciesCount: 48, globalBonusBp: 0 },
      party: { members: [] },
      relics: [],
    } as unknown as RunState;
    expect(() => settleRunToMeta(null, malformedTerminal, CONTENT_PACK)).not.toThrow();
    const settledMalformed = settleRunToMeta(null, malformedTerminal, CONTENT_PACK);
    expect(settledMalformed.lastRunSummary?.outcome).toBe('gameover');
    expect(settledMalformed.lastRunSummary?.newlyPactedSpeciesIds).toEqual([]);

    expect(() =>
      updateHubSelection(null as unknown as MetaProgress, {}, CONTENT_PACK),
    ).not.toThrow();
    const selFromNull = updateHubSelection(null as unknown as MetaProgress, {}, CONTENT_PACK);
    expect(selFromNull.ok).toBe(true);

    const nonTerminalRun = createRun(95102, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const normalized = settleRunToMeta(
      { codex: null } as unknown as MetaProgress,
      nonTerminalRun,
      CONTENT_PACK,
    );
    expect(normalized.codex).not.toBeNull();
    expect(typeof normalized.codex.entries).toBe('object');
    expect(normalized.codex.pactedSpeciesCount).toBe(0);
  });

  it('[P2-1] sorts difficulties and unlockRules deterministically regardless of input permutation when order is NaN or Infinity', () => {
    const d1 = {
      id: 'z_low',
      order: 1,
      name: 'Low',
      description: 'Low',
      enemyScaleBp: 10000,
      enemyExtraShield: 0,
      floorHostilityStart: 0,
    };
    const d2 = {
      id: 'a_nan',
      order: Number.NaN,
      name: 'NaN',
      description: 'NaN',
      enemyScaleBp: 10000,
      enemyExtraShield: 0,
      floorHostilityStart: 0,
    };
    const d3 = {
      id: 'm_high',
      order: 5,
      name: 'High',
      description: 'High',
      enemyScaleBp: 10000,
      enemyExtraShield: 0,
      floorHostilityStart: 0,
    };
    const packA: ContentPack = { ...CONTENT_PACK, difficulties: [d3, d2, d1] };
    const packB: ContentPack = { ...CONTENT_PACK, difficulties: [d1, d2, d3] };
    expect(resolvePackDifficulties(packA).map((d) => d.id)).toEqual(
      resolvePackDifficulties(packB).map((d) => d.id),
    );

    const r1 = {
      id: 'r_high',
      order: 20,
      reward: { kind: 'difficulty' as const, difficultyId: 'standard' },
      condition: { kind: 'default' as const },
      title: 'H',
      conditionLabel: 'H',
      detail: 'H',
    };
    const r2 = {
      id: 'r_nan',
      order: Number.NaN,
      reward: { kind: 'difficulty' as const, difficultyId: 'standard' },
      condition: { kind: 'default' as const },
      title: 'N',
      conditionLabel: 'N',
      detail: 'N',
    };
    const r3 = {
      id: 'r_low',
      order: 1,
      reward: { kind: 'difficulty' as const, difficultyId: 'standard' },
      condition: { kind: 'default' as const },
      title: 'L',
      conditionLabel: 'L',
      detail: 'L',
    };
    const rulePackA: ContentPack = { ...CONTENT_PACK, unlockRules: [r1, r2, r3] };
    const rulePackB: ContentPack = { ...CONTENT_PACK, unlockRules: [r3, r2, r1] };
    expect(resolvePackUnlockRules(rulePackA).map((r) => r.id)).toEqual(
      resolvePackUnlockRules(rulePackB).map((r) => r.id),
    );
  });

  it('[P2-2] bijectively wraps deriveEmbarkSeed across uint32 boundary without collision and clamps mergeMetaFromRun counters', () => {
    expect(deriveEmbarkSeed(20261128, 0)).toBe(20261128);
    expect(deriveEmbarkSeed(20261128, 1)).toBe(20261129);
    const s1 = deriveEmbarkSeed(0xffffffff, 1);
    const s2 = deriveEmbarkSeed(0xffffffff, 2);
    expect(s1).toBe(1);
    expect(s2).toBe(2);
    expect(s1).not.toBe(s2);

    const run = createRun(95103, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const merged = mergeMetaFromRun(
      {
        ...createDefaultMetaProgress(CONTENT_PACK),
        runsCompleted: Number.MAX_SAFE_INTEGER,
        runsAttempted: Number.MAX_SAFE_INTEGER,
        bestFloor: 99999,
      },
      run,
      { incrementCompleted: true, incrementAttempted: true },
    );
    expect(Number.isSafeInteger(merged.runsCompleted)).toBe(true);
    expect(Number.isSafeInteger(merged.runsAttempted)).toBe(true);
    expect(merged.runsCompleted).toBeLessThanOrEqual(1_000_000_000);
    expect(merged.runsAttempted).toBeLessThanOrEqual(1_000_000_000);
    expect(merged.bestFloor).toBeLessThanOrEqual(1000);
  });
});
