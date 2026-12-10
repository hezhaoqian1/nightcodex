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
import {
  DEFAULT_STARTER_SPECIES_IDS,
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  computePreRunBaselineHash,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type RunPreRunBaseline,
} from '../src/save/storage';
import { ExploreScene, resolveBootSaveNotice } from '../src/scenes/ExploreScene';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type Direction,
  type Point,
  type RunState,
} from '../src/sim/index';
import type { SaveNoticeView } from '../src/ui/viewModel';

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
  readonly storage: Map<string, string>;
  readonly throwOnSetKeys: Set<string>;
  readonly setCalls: string[];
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
  const throwOnSetKeys = new Set<string>();
  const setCalls: string[] = [];
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();
  let search = initialSearch;

  const localStorageMock = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      setCalls.push(k);
      if (throwOnSetKeys.has(k)) {
        const err = new Error(`Simulated QuotaExceededError on ${k}`);
        err.name = 'QuotaExceededError';
        throw err;
      }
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
    storage,
    throwOnSetKeys,
    setCalls,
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

interface ScenePriv {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  persistRun: boolean;
  persistMeta: boolean;
  saveWriteFailed: boolean;
  saveNotice: SaveNoticeView | null;
  openBaseCampOnCreate: boolean;
}

function bootExploreScene(): { scene: ExploreScene; priv: ScenePriv } {
  const uiContainer = new FakeEl('div');
  const scene = new ExploreScene({
    uiContainer: uiContainer as unknown as HTMLElement,
  });
  return { scene, priv: scene as unknown as ScenePriv };
}

function buildLegacyV1MetaJson(totalSpeciesCount: number): string {
  const chosen = CONTENT_PACK.species.slice(0, 4).map((s) => s.id);
  const firstId = chosen[0]!;
  const entries: Record<string, CodexEntry> = {};
  for (const id of chosen) {
    entries[id] = {
      speciesId: id,
      seenCount: 3,
      pactedCount: 1,
      discoveredAffixes:
        id === firstId
          ? ['affix_stone_shell', 'affix_deep_miasma']
          : [],
    };
  }
  const codex: CodexSnapshot = {
    entries,
    pactedSpeciesCount: chosen.length,
    totalSpeciesCount,
    globalBonusBp: Math.min(1000, Math.floor((chosen.length * 1000) / totalSpeciesCount)),
  };
  return JSON.stringify({
    schemaVersion: 1,
    savedAt: 1795500000000,
    codex,
    unlockedRelicIds: ['relic_vermilion_cord', 'relic_night_lantern'],
    bestFloor: 3,
    runsCompleted: 0,
    runsAttempted: 2,
  });
}

function enterFirstBattleWithOmittedBonusBp(seed: number): RunState {
  const run = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] }],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
  const candidates: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  let from: Point | null = null;
  let dir: Direction = 'right';
  for (const c of candidates) {
    const x = enc.pos.x + c.dx;
    const y = enc.pos.y + c.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < run.dungeon.width &&
      y < run.dungeon.height &&
      run.dungeon.tiles[y * run.dungeon.width + x] !== 'wall' &&
      !run.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      from = { x, y };
      dir = c.dir;
      break;
    }
  }
  const positionedDungeon = updateFloorVisibility({
    ...run.dungeon,
    playerPos: from!,
    encounters: run.dungeon.encounters.map((e) =>
      e.id === enc.id ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
    ),
  });
  const battle = step({ ...run, dungeon: positionedDungeon }, { type: 'move', dir }, CONTENT_PACK);
  const { bonusBp: _stripped, ...legacyBreakdown } = battle.battle!.pactFactors.breakdown;
  void _stripped;
  return {
    ...battle,
    battle: {
      ...battle.battle!,
      pactFactors: {
        ...battle.battle!.pactFactors,
        breakdown: legacyBreakdown,
      },
    },
  };
}

describe('ExploreScene Boot Migration Persistence & HUD Notice (Gap D)', () => {
  it('resolveBootSaveNotice formats explicit v1->v2 migration notices without forbidden terms', () => {
    const state = createRun(9701, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const notices = [
      resolveBootSaveNotice('meta_loaded', false, false, state, true, { metaMigratedFromVersion: 1 }),
      resolveBootSaveNotice('resumed', false, false, state, true, { metaMigratedFromVersion: 1 }),
      resolveBootSaveNotice('run_degraded', false, true, state, true, { metaMigratedFromVersion: 1 }),
    ];

    expect(notices[0]?.tone).toBe('saved');
    expect(notices[0]?.text).toContain('v1 迁移至 v2');
    expect(notices[1]?.tone).toBe('saved');
    expect(notices[1]?.text).toContain('已续接存档');
    expect(notices[1]?.text).toContain('v1 迁移至 v2');
    expect(notices[2]?.tone).toBe('warn');
    expect(notices[2]?.text).toContain('v1 迁移至 v2');

    const decode = (codes: readonly number[]): string => String.fromCharCode(...codes);
    const forbidden = new RegExp(
      [
        decode([112, 111, 107, 101, 109, 111, 110]),
        decode([112, 111, 107, 233, 109, 111, 110]),
        `\\b${decode([112, 111, 107, 101])}`,
        decode([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
        decode([31934, 28789, 29699]),
        decode([22823, 24072, 29699]),
        decode([37326, 20861]),
        decode([25910, 26381]),
        decode([39535, 20861]),
        decode([25429, 20861]),
        decode([31934, 28789]),
        decode([25429, 33719]),
        decode([25429, 25417]),
        decode([25235, 25429]),
        decode([22270, 37492]),
        decode([36947, 39302]),
        decode([35757, 32451, 23478]),
        decode([35757, 32451, 24072]),
      ].join('|'),
      'i',
    );
    for (const notice of notices) {
      expect(notice?.text ?? '').not.toMatch(forbidden);
    }
  });

  it('persists v1->v2 meta upgrade immediately on fresh boot even when totalSpeciesCount already matches CONTENT_PACK and displays migration notice once', () => {
    const env = installTestEnv('');
    env.storage.set(META_STORAGE_KEY, buildLegacyV1MetaJson(CONTENT_PACK.species.length));

    const first = bootExploreScene();
    try {
      expect(first.priv.persistMeta).toBe(true);
      expect(first.priv.saveWriteFailed).toBe(false);
      expect(first.priv.saveNotice?.tone).toBe('saved');
      expect(first.priv.saveNotice?.text).toContain('v1 迁移至 v2');

      // Storage MUST now hold schemaVersion: 2 with canonical sorted affixes and valid metaHash
      const rawPersisted = JSON.parse(env.storage.get(META_STORAGE_KEY)!) as Record<string, unknown>;
      expect(rawPersisted['schemaVersion']).toBe(META_SCHEMA_VERSION);
      expect(typeof rawPersisted['metaHash']).toBe('string');

      const loadedV2 = loadMetaSave();
      expect(loadedV2.status).toBe('ok');
      if (loadedV2.status === 'ok') {
        expect(loadedV2.data.migratedFromVersion).toBeUndefined();
        const firstSpeciesId = CONTENT_PACK.species[0]!.id;
        expect(loadedV2.data.codex.entries[firstSpeciesId]?.discoveredAffixes).toEqual([
          'affix_deep_miasma',
          'affix_stone_shell',
        ]);
      }
    } finally {
      first.scene.dispose();
    }

    // Second boot without run save should NOT re-show migration notice
    env.storage.delete(RUN_STORAGE_KEY);
    const second = bootExploreScene();
    try {
      expect(second.priv.saveNotice?.tone).toBe('saved');
      expect(second.priv.saveNotice?.text).not.toContain('v1 迁移至 v2');
      expect(second.priv.saveNotice?.text).toContain('已恢复兽谱');
    } finally {
      second.scene.dispose();
    }
  });

  it('persists both v1->v2 meta and legacy omitted-bonusBp battle run immediately on resume boot', () => {
    const env = installTestEnv('');
    env.storage.set(META_STORAGE_KEY, buildLegacyV1MetaJson(CONTENT_PACK.species.length));
    const legacyBattle = enterFirstBattleWithOmittedBonusBp(9702);
    env.storage.set(
      RUN_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1796000000000,
        stateHash: stateHash(legacyBattle),
        state: legacyBattle,
      }),
    );

    const { scene, priv } = bootExploreScene();
    try {
      expect(priv.saveWriteFailed).toBe(false);
      expect(priv.runState?.battle?.pactFactors.breakdown.bonusBp).toBe(500);
      expect(priv.saveNotice?.tone).toBe('saved');
      expect(priv.saveNotice?.text).toContain('已续接存档');
      expect(priv.saveNotice?.text).toContain('v1 迁移至 v2');

      // Verify both slots are persisted in upgraded format
      const persistedMeta = loadMetaSave();
      expect(persistedMeta.status).toBe('ok');
      if (persistedMeta.status === 'ok') {
        expect(persistedMeta.data.migratedFromVersion).toBeUndefined();
      }
      const persistedRun = loadRunSave();
      expect(persistedRun.status).toBe('ok');
      if (persistedRun.status === 'ok') {
        expect(persistedRun.data.migratedLegacyFields).toBeUndefined();
        expect(persistedRun.data.state.battle?.pactFactors.breakdown.bonusBp).toBe(500);
      }
    } finally {
      scene.dispose();
    }
  });

  it('does not overwrite v1 meta or claim migration on ?fresh=1&resume=1, and reports truthful write failure on quota error', () => {
    // 1. ?fresh=1&resume=1 must not persist or claim v1->v2 meta migration
    {
      const env = installTestEnv('?fresh=1&resume=1');
      const v1Raw = buildLegacyV1MetaJson(CONTENT_PACK.species.length);
      env.storage.set(META_STORAGE_KEY, v1Raw);
      const run = createRun(9703, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      env.storage.set(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1796000001000,
          stateHash: stateHash(run),
          state: run,
        }),
      );

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.persistMeta).toBe(false);
        expect(env.storage.get(META_STORAGE_KEY)).toBe(v1Raw);
        expect(priv.saveNotice?.text ?? '').not.toContain('v1 迁移至 v2');
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. QuotaExceededError when persisting v1->v2 meta surfaces truthful write failure warning
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, buildLegacyV1MetaJson(CONTENT_PACK.species.length));
      env.throwOnSetKeys.add(META_STORAGE_KEY);

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.saveWriteFailed).toBe(true);
        expect(priv.saveNotice).toEqual({
          tone: 'warn',
          text: '▲ 本地存储不可用 · 进度仅暂存内存',
        });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });

  it('[Audit #4 & #6] reports accurate migrated meta codex counts (not starter-inflated runState count), heals stale-denominator v1 meta, preserves preRunBaseline on legacy run upgrade, and warns on RUN_STORAGE_KEY quota error', () => {
    // 1. v1 Meta with 4 NON-starter species at authoritative totalSpeciesCount (84):
    //    fresh boot creates runState with 7 bound species (4 + 3 auto-bound starters),
    //    while persisted meta stays 4/84 -> HUD migration notice MUST report 4/84, NOT 7/84!
    {
      const env = installTestEnv('');
      const starterSet = new Set<string>(DEFAULT_STARTER_SPECIES_IDS);
      const nonStarters = CONTENT_PACK.species
        .filter((s) => !starterSet.has(s.id))
        .slice(0, 4)
        .map((s) => s.id);
      const entries: Record<string, CodexEntry> = {};
      for (const id of nonStarters) {
        entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
      }
      const total = CONTENT_PACK.species.length;
      env.storage.set(
        META_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1795500001000,
          codex: {
            entries,
            pactedSpeciesCount: 4,
            totalSpeciesCount: total,
            globalBonusBp: Math.floor((4 * 1000) / total),
          },
          unlockedRelicIds: [],
          bestFloor: 2,
          runsCompleted: 0,
          runsAttempted: 1,
        }),
      );

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.metaProgress?.codex.pactedSpeciesCount).toBe(4);
        expect(priv.runState?.codex.pactedSpeciesCount).toBe(7);
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toContain(`4/${total}`);
        expect(priv.saveNotice?.text).not.toContain(`7/${total}`);
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. Stale-denominator v1 Meta (48) + corrupted RUN_STORAGE_KEY -> cleans run, upgrades meta to v2/authoritative total, surfaces combined warning notice
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, buildLegacyV1MetaJson(48));
      env.storage.set(RUN_STORAGE_KEY, '{"schemaVersion":1,"broken":true');

      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.saveNotice?.tone).toBe('warn');
        expect(priv.saveNotice?.text).toContain('局内存档异常已清理');
        expect(priv.saveNotice?.text).toContain('v1 迁移至 v2');
        const reloadedMeta = loadMetaSave();
        expect(reloadedMeta.status).toBe('ok');
        if (reloadedMeta.status === 'ok') {
          expect(reloadedMeta.data.migratedFromVersion).toBeUndefined();
          expect(reloadedMeta.data.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3. Resume boot of legacy omitted-bonusBp run WITH preRunBaseline preserves baseline & recomputes baselineHash;
    //    QuotaExceededError on RUN_STORAGE_KEY during healed-run write sets saveWriteFailed = true!
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, buildLegacyV1MetaJson(CONTENT_PACK.species.length));
      const legacyBattle = enterFirstBattleWithOmittedBonusBp(9704);
      const baseline: RunPreRunBaseline = {
        bestFloor: 3,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      };
      const rawHash = stateHash(legacyBattle);
      env.storage.set(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1796000002000,
          stateHash: rawHash,
          state: legacyBattle,
          preRunBaseline: baseline,
          baselineHash: computePreRunBaselineHash(rawHash, baseline),
        }),
      );

      const first = bootExploreScene();
      try {
        expect(first.priv.saveWriteFailed).toBe(false);
        const persisted = loadRunSave();
        expect(persisted.status).toBe('ok');
        if (persisted.status === 'ok') {
          expect(persisted.data.preRunBaseline).toEqual(baseline);
          expect(persisted.data.baselineHash).toBe(
            computePreRunBaselineHash(persisted.data.stateHash, baseline),
          );
          expect(persisted.data.state.battle?.pactFactors.breakdown.bonusBp).toBe(500);
        }
      } finally {
        first.scene.dispose();
        env.restore();
        activeEnv = null;
      }

      // Now inject QuotaExceededError on RUN_STORAGE_KEY during healed-run resume
      const quotaEnv = installTestEnv('');
      quotaEnv.storage.set(META_STORAGE_KEY, buildLegacyV1MetaJson(CONTENT_PACK.species.length));
      quotaEnv.storage.set(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1796000003000,
          stateHash: rawHash,
          state: legacyBattle,
        }),
      );
      quotaEnv.throwOnSetKeys.add(RUN_STORAGE_KEY);
      const second = bootExploreScene();
      try {
        expect(second.priv.saveWriteFailed).toBe(true);
        expect(second.priv.saveNotice).toEqual({
          tone: 'warn',
          text: '▲ 本地存储不可用 · 进度仅暂存内存',
        });
      } finally {
        second.scene.dispose();
        quotaEnv.restore();
        activeEnv = null;
      }
    }
  });

  it('[RedTeam P1-1] heals stale-denominator (48) v1 meta on fresh & resume boot without leaking unplayed starters into nightcodex.meta.v1', () => {
    const starterSet = new Set<string>(DEFAULT_STARTER_SPECIES_IDS);
    const nonStarters = CONTENT_PACK.species
      .filter((s) => !starterSet.has(s.id))
      .slice(0, 4)
      .map((s) => s.id);
    const buildNonStarterStaleV1 = (staleTotal: number): string => {
      const entries: Record<string, CodexEntry> = {};
      for (const id of nonStarters) {
        entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
      }
      return JSON.stringify({
        schemaVersion: 1,
        savedAt: 1795500005000,
        codex: {
          entries,
          pactedSpeciesCount: 4,
          totalSpeciesCount: staleTotal,
          globalBonusBp: Math.floor((4 * 1000) / staleTotal),
        },
        unlockedRelicIds: [],
        bestFloor: 2,
        runsCompleted: 0,
        runsAttempted: 1,
      });
    };
    const authTotal = CONTENT_PACK.species.length;

    // 1. Fresh boot with stale denominator (48) & 4 non-starter species:
    //    MUST heal denominator 48 -> 84 WITHOUT leaking the 3 unplayed starters into meta!
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, buildNonStarterStaleV1(48));
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.metaProgress?.codex.totalSpeciesCount).toBe(authTotal);
        expect(priv.metaProgress?.codex.pactedSpeciesCount).toBe(4);
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toContain(`4/${authTotal}`);
        expect(priv.saveNotice?.text).not.toContain(`7/${authTotal}`);

        const persisted = loadMetaSave();
        expect(persisted.status).toBe('ok');
        if (persisted.status === 'ok') {
          expect(persisted.data.codex.totalSpeciesCount).toBe(authTotal);
          expect(persisted.data.codex.pactedSpeciesCount).toBe(4);
          expect(Object.keys(persisted.data.codex.entries).sort()).toEqual([...nonStarters].sort());
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 2. Resume boot with stale denominator (48) v1 meta & active run carrying auto-bound starters:
    //    MUST heal meta denominator 48 -> 84 WITHOUT leaking active run starters into meta!
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, buildNonStarterStaleV1(48));
      const run = createRun(9709, {
        starterParty: DEFAULT_STARTER_SPECIES_IDS.map((speciesId) => ({ speciesId })),
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      env.storage.set(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1796000009000,
          stateHash: stateHash(run),
          state: run,
        }),
      );
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.metaProgress?.codex.totalSpeciesCount).toBe(authTotal);
        expect(priv.metaProgress?.codex.pactedSpeciesCount).toBe(4);
        expect(priv.saveNotice?.tone).toBe('saved');
        expect(priv.saveNotice?.text).toContain(`4/${authTotal}`);

        const persisted = loadMetaSave();
        expect(persisted.status).toBe('ok');
        if (persisted.status === 'ok') {
          expect(persisted.data.codex.totalSpeciesCount).toBe(authTotal);
          expect(persisted.data.codex.pactedSpeciesCount).toBe(4);
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3. [RedTeam R2 P2-1 & P2-4] bootIntoBaseCamp path (lastRunSummary != null):
    //    - preserves forward-compatible expanded-roster totalSpeciesCount (> authTotal)
    //    - heals stale denominator (48 -> authTotal) without leaking unplayed starters
    {
      const expandedTotal = authTotal + 16;
      const expandedEntries: Record<string, CodexEntry> = {};
      for (const id of nonStarters) {
        expandedEntries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
      }
      expandedEntries['future_expansion_beast'] = {
        speciesId: 'future_expansion_beast',
        seenCount: 1,
        pactedCount: 0,
        discoveredAffixes: [],
      };
      const baseMetaForCamp: MetaProgress = {
        codex: {
          entries: expandedEntries,
          pactedSpeciesCount: 4,
          totalSpeciesCount: expandedTotal,
          globalBonusBp: Math.floor((4 * 1000) / expandedTotal),
        },
        unlockedRelicIds: [],
        bestFloor: 3,
        runsCompleted: 0,
        runsAttempted: 1,
        lastRunSummary: {
          outcome: 'gameover',
          floorReached: 3,
          maxFloors: 5,
          newlyPactedSpeciesIds: [],
          battlesWon: 4,
          difficultyId: 'standard',
          deathCause: null,
        },
      };
      const env = installTestEnv('');
      expect(saveMetaProgress(baseMetaForCamp, undefined, () => 1795500010000)).toEqual({
        ok: true,
      });
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.openBaseCampOnCreate).toBe(true);
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.metaProgress?.codex.totalSpeciesCount).toBe(expandedTotal);
        expect(priv.metaProgress?.codex.pactedSpeciesCount).toBe(4);
        // [420a1e5 Audit P1-1 & P2-7] runState.codex MUST preserve forward-compat totalSpeciesCount (not downgrade to 84!)
        expect(priv.runState?.codex.totalSpeciesCount).toBe(expandedTotal);
        expect(priv.runState?.codex.globalBonusBp).toBe(
          Math.floor((priv.runState!.codex.pactedSpeciesCount * 1000) / expandedTotal),
        );
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 3b. [420a1e5 Audit P1-1] Resume boot on a forward-compatible expanded-roster run save
    //     (totalSpeciesCount = authTotal + 16, all 84 known pacted + 2 future pacted + 1 future seen-only):
    //     MUST preserve totalSpeciesCount without downgrading or triggering saveWriteFailed!
    {
      const expandedTotal = authTotal + 16;
      const expandedRunEntries: Record<string, CodexEntry> = {};
      for (const sp of CONTENT_PACK.species) {
        expandedRunEntries[sp.id] = {
          speciesId: sp.id,
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      expandedRunEntries['future_sp_alpha'] = {
        speciesId: 'future_sp_alpha',
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      };
      expandedRunEntries['future_sp_beta'] = {
        speciesId: 'future_sp_beta',
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      };
      expandedRunEntries['future_sp_seen_only'] = {
        speciesId: 'future_sp_seen_only',
        seenCount: 1,
        pactedCount: 0,
        discoveredAffixes: [],
      };
      const expandedPacted = authTotal + 2;
      const expandedCodex: CodexSnapshot = {
        entries: expandedRunEntries,
        pactedSpeciesCount: expandedPacted,
        totalSpeciesCount: expandedTotal,
        globalBonusBp: Math.floor((expandedPacted * 1000) / expandedTotal),
      };
      const baseRun = createRun(77123, {
        starterParty: [{ speciesId: DEFAULT_STARTER_SPECIES_IDS[0]! }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const forwardRun: RunState = {
        ...baseRun,
        codex: expandedCodex,
      };
      const forwardMeta: MetaProgress = {
        codex: expandedCodex,
        unlockedRelicIds: [],
        bestFloor: 3,
        runsCompleted: 1,
        runsAttempted: 2,
      };
      const env = installTestEnv('');
      expect(saveMetaProgress(forwardMeta, undefined, () => 1795500015000)).toEqual({ ok: true });
      expect(saveRunState(forwardRun, undefined, () => 1795500015100)).toEqual({ ok: true });
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.runState?.codex.totalSpeciesCount).toBe(expandedTotal);
        expect(priv.runState?.codex.globalBonusBp).toBe(
          Math.floor((expandedPacted * 1000) / expandedTotal),
        );
        expect(priv.metaProgress?.codex.totalSpeciesCount).toBe(expandedTotal);
        // Immediate re-save of resumed forward-compat run MUST still succeed cleanly!
        expect(saveRunState(priv.runState!, undefined, () => 1795500015200)).toEqual({ ok: true });
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }

    // 4. [RedTeam R3 P2-1] bootIntoBaseCamp path with stale denominator (48 -> authTotal):
    //    MUST enter Base Camp and heal denominator without leaking unplayed starters!
    {
      const staleEntries: Record<string, CodexEntry> = {};
      for (const id of nonStarters) {
        staleEntries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
      }
      const staleCampMeta: MetaProgress = {
        codex: {
          entries: staleEntries,
          pactedSpeciesCount: 4,
          totalSpeciesCount: 48,
          globalBonusBp: Math.floor((4 * 1000) / 48),
        },
        unlockedRelicIds: [],
        bestFloor: 3,
        runsCompleted: 0,
        runsAttempted: 1,
        lastRunSummary: {
          outcome: 'gameover',
          floorReached: 3,
          maxFloors: 5,
          newlyPactedSpeciesIds: [],
          battlesWon: 4,
          difficultyId: 'standard',
          deathCause: null,
        },
      };
      const env = installTestEnv('');
      expect(saveMetaProgress(staleCampMeta, undefined, () => 1795500011000)).toEqual({
        ok: true,
      });
      const { scene, priv } = bootExploreScene();
      try {
        expect(priv.openBaseCampOnCreate).toBe(true);
        expect(priv.saveWriteFailed).toBe(false);
        expect(priv.metaProgress?.codex.totalSpeciesCount).toBe(authTotal);
        expect(priv.metaProgress?.codex.pactedSpeciesCount).toBe(4);
        const persisted = loadMetaSave();
        expect(persisted.status).toBe('ok');
        if (persisted.status === 'ok') {
          expect(persisted.data.codex.totalSpeciesCount).toBe(authTotal);
          expect(persisted.data.codex.pactedSpeciesCount).toBe(4);
          expect(Object.keys(persisted.data.codex.entries).sort()).toEqual([...nonStarters].sort());
        }
      } finally {
        scene.dispose();
        env.restore();
        activeEnv = null;
      }
    }
  });
});
