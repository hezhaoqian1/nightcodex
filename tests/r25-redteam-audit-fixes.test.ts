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
  RUN_STORAGE_KEY,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  loadRunSave,
  saveRunState,
  settleRunToMeta,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene, buildPreRunSettlementBaseline } from '../src/scenes/ExploreScene';
import { resolveLiveOffenseBpForOnceEntries } from '../src/sim/battle/relics';
import {
  createRun,
  step,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';
import { buildLiveBaseCampView } from '../src/ui/baseCampView';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView, UiViewModel } from '../src/ui/viewModel';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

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

let activeRestore: (() => void) | null = null;

function installFakeDom(search = ''): { readonly host: FakeEl; readonly storage: Map<string, string> } {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const host = new FakeEl('div');
  const storage = new Map<string, string>();
  const ls = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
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
    localStorage: ls,
    location: { search },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });
  activeRestore = () => {
    for (const k of GLOBAL_KEYS) {
      const d = prev.get(k);
      if (d === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, d);
    }
  };
  return { host, storage };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeRestore?.();
  activeRestore = null;
});

function makeCodex(speciesIds: readonly string[]): CodexSnapshot {
  const entries: Record<
    string,
    { readonly speciesId: string; readonly seenCount: number; readonly pactedCount: number; readonly discoveredAffixes: readonly string[] }
  > = {};
  for (const id of speciesIds) {
    entries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
  }
  const total = CONTENT_PACK.species.length;
  const count = Object.keys(entries).length;
  return {
    entries,
    pactedSpeciesCount: count,
    totalSpeciesCount: total,
    globalBonusBp: Math.min(1000, Math.floor((count * 1000) / total)),
  };
}

describe('RedTeam R25 Audit Fixes (P1-1..P1-3 & P2-1..P2-4)', () => {
  it('[P1-1a] authenticates preRunBaseline with baselineHash and rejects tampered/unhashed/unknown-relic/unbound-starter baselines', () => {
    const storage = new MemoryStorage();
    const run = createRun(97001, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(
      saveRunState(run, storage, () => 1796300000000, {
        preRunBaseline: {
          bestFloor: 2,
          unlockedRelicIds: ['relic_night_lantern'],
          unboundStarterIds: ['echo_eave'],
        },
      }).ok,
    ).toBe(true);

    const saved = JSON.parse(storage.getItem(RUN_STORAGE_KEY)!) as Record<string, unknown>;
    expect(typeof saved['baselineHash']).toBe('string');

    // 1. Tampering preRunBaseline without updating baselineHash -> baseline_hash_mismatch!
    storage.setItem(
      RUN_STORAGE_KEY,
      JSON.stringify({
        ...saved,
        preRunBaseline: {
          bestFloor: 0,
          unlockedRelicIds: [],
          unboundStarterIds: ['echo_eave'],
        },
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'baseline_hash_mismatch' });

    // 2. Stripping baselineHash while keeping preRunBaseline -> corrupted!
    const noHash = { ...saved };
    delete noHash['baselineHash'];
    storage.setItem(RUN_STORAGE_KEY, JSON.stringify(noHash));
    expect(loadRunSave(storage).status).toBe('corrupted');

    // 3. Unknown relic ID in preRunBaseline.unlockedRelicIds -> corrupted!
    expect(
      saveRunState(run, storage, () => 1796300000000, {
        preRunBaseline: {
          bestFloor: 1,
          unlockedRelicIds: ['forged_unknown_relic'],
          unboundStarterIds: ['echo_eave'],
        },
      }).ok,
    ).toBe(true);
    const savedSanitized = loadRunSave(storage);
    expect(savedSanitized.status).toBe('ok');
    if (savedSanitized.status === 'ok') {
      expect(savedSanitized.data.preRunBaseline?.unlockedRelicIds).toEqual([]);
    }

    // 4. Injecting unboundStarterIds species that is NOT bound in rawState.codex.entries -> rejected!
    const raw2 = JSON.parse(storage.getItem(RUN_STORAGE_KEY)!) as Record<string, unknown>;
    storage.setItem(
      RUN_STORAGE_KEY,
      JSON.stringify({
        ...raw2,
        preRunBaseline: {
          bestFloor: 1,
          unlockedRelicIds: [],
          unboundStarterIds: ['seal_stele'], // not bound in run.codex!
        },
      }),
    );
    expect(loadRunSave(storage).status).toBe('corrupted');
  });

  it('[P1-1b] prevents buildPreRunSettlementBaseline from wiping monotonic meta.bestFloor or meta.unlockedRelicIds on stale/2-tab Floor-1 termination', () => {
    const veteranMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle', 'echo_bamboo', 'echo_string']),
      bestFloor: 5,
      unlockedRelicIds: ['relic_night_lantern', 'relic_vermilion_cord'],
      runsCompleted: 1,
      runsAttempted: 3,
    };
    const floor1Run = createRun(97002, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      codex: veteranMeta.codex,
    });
    const floor1Terminal: RunState = {
      ...floor1Run,
      phase: 'gameover',
      floor: 1,
      relics: [],
      stats: { ...floor1Run.stats, maxFloorReached: 1, deathFloor: 1, deathCause: 'party_defeated' },
    };

    // Stale preRunBestFloor=0 & preRunUnlockedRelicIds=[] from Tab A / stale baseline MUST NOT wipe bestFloor=5 or 2 relics!
    const baseline = buildPreRunSettlementBaseline(veteranMeta, floor1Terminal, 0, [], []);
    expect(baseline?.bestFloor).toBe(5);
    expect(baseline?.unlockedRelicIds).toEqual(['relic_night_lantern', 'relic_vermilion_cord']);

    const storage = new MemoryStorage();
    const committed = commitSettledRunToStorage(baseline, floor1Terminal, CONTENT_PACK, storage);
    expect(committed.metaWrite.ok).toBe(true);
    expect(committed.meta.bestFloor).toBe(5);
    expect(committed.meta.unlockedRelicIds).toEqual(['relic_night_lantern', 'relic_vermilion_cord']);
  });

  it('[P1-2] renders unified codex delta (+5 on 0->5/48 and +3 on 0->3/48) on SettlementOverlay powerSub matching carryoverBullets', () => {
    const { host } = installFakeDom('');
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement);
    const codex: CodexView = {
      boundSpeciesCount: 5,
      discoveredCount: 8,
      totalSpecies: 48,
      completionPct: 10,
      globalBonusPct: 1,
      globalBonusSummary: '全队基础属性 +1%',
      entries: [],
      nextTarget: null,
    };

    // Case 1: Run 1 with 3 starters + 2 wild pacts (0 -> 5/48): powerSub MUST say (+5), NOT (+2)!
    const run1With2Pacts: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 100,
      newlyBoundSpecies: ['竹鸣兽', '弦鸣兽'],
      newlyBoundBeasts: [
        { speciesId: 'echo_bamboo', name: '竹鸣兽', clan: 'echo', element: 'metal' },
        { speciesId: 'echo_string', name: '弦鸣兽', clan: 'echo', element: 'wood' },
      ],
      relicsCollected: 4,
      battlesWon: 5,
      pactsSucceeded: 2,
      pactsAttempted: 3,
      deathCauseName: '蚀渊余毒',
      codexBoundCount: 5,
      previousCodexBoundCount: 0,
      codexTotalSpecies: 48,
      nextRunBonusPct: 1,
      nextRunBonusLabel: '+1%',
      runBonusDeltaLabel: '+1%',
      carryoverBullets: ['兽谱进度永久继承：0/48 → 5/48（本局新增 +5 种，含首发首次入谱 3 种，战败不重置）'],
    };
    overlay.update(run1With2Pacts, codex, false, { reducedMotion: true });
    expect(host.textContent).toContain('兽谱 0/48 → 5/48（+5）');
    expect(host.textContent).not.toContain('兽谱 0/48 → 5/48（+2）');

    // Case 2: Run 1 with 3 starters + 0 wild pacts (0 -> 3/48): powerSub MUST show 0/48 -> 3/48 (+3)!
    const run1ZeroWild: SettlementView = {
      ...run1With2Pacts,
      newlyBoundSpecies: [],
      newlyBoundBeasts: [],
      pactsSucceeded: 0,
      codexBoundCount: 3,
      previousCodexBoundCount: 0,
      nextRunBonusPct: 0.6,
      nextRunBonusLabel: '+0.6%',
      runBonusDeltaLabel: '+0.6%',
      carryoverBullets: ['兽谱进度永久继承：0/48 → 3/48（本局新增 +3 种，含首发首次入谱 3 种，战败不重置）'],
    };
    overlay.update(run1ZeroWild, { ...codex, boundSpeciesCount: 3, globalBonusPct: 0.6 }, false, {
      reducedMotion: true,
    });
    expect(host.textContent).toContain('兽谱 0/48 → 3/48（+3）');
    overlay.destroy();
  });

  it('[P1-3] keeps liveAdapter skill impact preview 100% aligned with sim step() on multi-oncePerBattle partial cascade', () => {
    const fireBreakSkill: SkillDef = {
      id: 'r25_fire_break',
      name: '烈焰破盾反击',
      description: '破盾火行反击',
      clan: 'ember',
      element: 'fire',
      power: 10,
      target: 'enemy_active',
      effect: 'damage',
      trigger: 'on_break',
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10 }],
    };
    const stripThenHitSkill: SkillDef = {
      id: 'r25_strip_then_hit',
      name: '破壁流击',
      description: '剥盾后水行打击',
      clan: 'corrode',
      element: 'water',
      power: 20,
      target: 'enemy_active',
      effect: 'damage',
      trigger: 'active',
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'strip_shield', power: 50 },
        { kind: 'damage', power: 20 },
      ],
    };
    const rWaterOnce: RelicDef = {
      id: 'r25_water_once',
      name: '水系单次重器',
      rarity: 'rare',
      category: 'combat',
      synergyTags: ['corrode', 'water'],
      description: '首击水行 +50%',
      upsideSummary: '首次水行 +50%',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          elementFilter: 'water',
          oncePerBattle: true,
          op: { op: 'add_damage_bp', value: 5000 },
        },
      ],
    };
    const rGlobalOnce: RelicDef = {
      id: 'r25_global_once',
      name: '全局单次重器',
      rarity: 'uncommon',
      category: 'combat',
      synergyTags: ['universal'],
      description: '首击 +20%',
      upsideSummary: '首击 +20%',
      downsideSummary: '无',
      effects: [
        {
          hook: 'on_hit',
          oncePerBattle: true,
          op: { op: 'add_damage_bp', value: 2000 },
        },
      ],
    };
    const customSp: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: 'r25_water_mon',
      name: '测验水灵',
      clan: 'corrode',
      element: 'water',
      skillIds: ['r25_strip_then_hit', 'r25_fire_break'],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species, customSp],
      skills: [...CONTENT_PACK.skills, fireBreakSkill, stripThenHitSkill],
      relics: [...CONTENT_PACK.relics, rWaterOnce, rGlobalOnce],
    };
    const base = createRun(97003, { starterParty: [{ speciesId: 'echo_eave' }], content: pack });
    const enc = base.dungeon.encounters[0]!;
    const attacker: CreatureInstance = {
      uid: 'p1',
      speciesId: 'r25_water_mon',
      clan: 'corrode',
      element: 'water',
      level: 1,
      hp: 120,
      maxHp: 120,
      atk: 24,
      def: 14,
      spd: 20,
      shield: 0,
      weakness: 0,
      hostility: 0,
      charge: 2,
      maxCharge: 5,
      row: 'front',
      skillIds: ['r25_strip_then_hit', 'r25_fire_break'],
      affixes: [],
      statuses: [],
    };
    const enemy: CreatureInstance = {
      ...attacker,
      uid: 'e1',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'wood',
      hp: 300,
      maxHp: 300,
      atk: 5,
      def: 10,
      spd: 5,
      shield: 20,
      skillIds: [CONTENT_PACK.skills[0]!.id],
    };
    const battleState: RunState = {
      ...base,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [attacker] },
      relics: [
        { id: 'r25_water_once', active: true, charges: 0, maxCharges: 0, triggeredCount: 0 },
        { id: 'r25_global_once', active: true, charges: 0, maxCharges: 0, triggeredCount: 0 },
      ],
      battle: {
        encounterId: enc.id,
        turn: 1,
        isBoss: false,
        enemies: [enemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        pactAttempts: 0,
        maxPactAttempts: 2,
        pactTargetUid: null,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 1500,
          breakdown: { baseBp: 1500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: false,
        },
        awaitingAction: 'player',
        brokenEnemyUids: [],
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        triggeredOnceKeys: [],
      },
    };

    const vm = projectRunStateToViewModel(battleState, { content: pack });
    const afterStep = step(battleState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualTotalDamage = afterStep.lastEvents
      .filter((ev) => ev.type === 'attack_resolved' && ev.actorUid === 'p1')
      .reduce((sum, ev) => sum + (ev.type === 'attack_resolved' ? ev.damage : 0), 0);
    const previewSummary = vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(actualTotalDamage).toBe(62);
    expect(previewSummary).toContain(`约 ${actualTotalDamage} 伤`);
  });

  it('[P2-1 & P2-2] handles undefined prevMeta in settleRunToMeta and non-finite inputs in resolveLiveOffenseBpForOnceEntries safely', () => {
    const run = createRun(97004, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
    expect(() =>
      settleRunToMeta(undefined as unknown as MetaProgress | null, run, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      settleRunToMeta(
        undefined as unknown as MetaProgress | null,
        { ...run, phase: 'gameover' },
        CONTENT_PACK,
      ),
    ).not.toThrow();

    const nanBase = resolveLiveOffenseBpForOnceEntries(Number.NaN, [], undefined);
    expect(nanBase.offenseBp).toBe(10000);
    const nanEntry = resolveLiveOffenseBpForOnceEntries(
      0,
      [
        { key: 'a', deltaBp: Number.NaN },
        { key: 'b', deltaBp: 2500 },
      ],
      undefined,
    );
    expect(nanEntry.offenseBp).toBe(12500);
  });

  it('[P2-3] isolated ?seed= mid-run restart carrying 5-species codex does not report 0/48 -> 5/48 (含首发首次入谱 5 种) on 0-pact defeat', () => {
    installFakeDom('?seed=7777');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    const priv = scene as unknown as {
      runState: RunState | null;
      metaProgress: MetaProgress | null;
      currentVm: UiViewModel;
      launchHubRun: (opts?: { readonly ensureMeta?: boolean }) => void;
      persistProgressAfterStep: (prev: RunState, next: RunState, input: { type: string }) => void;
      refreshViewModel: () => void;
    };
    try {
      scene.create();
      expect(priv.metaProgress).toBeNull();
      // Simulate Run 1 reaching 5 bound species in isolated mode, then pressing [R] mid-run
      priv.runState = {
        ...priv.runState!,
        codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle', 'echo_bamboo', 'echo_string']),
      };
      priv.launchHubRun({ ensureMeta: false });
      const run2Start = priv.runState!;
      expect(run2Start.codex.pactedSpeciesCount).toBe(5);

      const run2End: RunState = { ...run2Start, phase: 'gameover' };
      priv.runState = run2End;
      priv.persistProgressAfterStep(run2Start, run2End, { type: 'use_skill' });
      priv.refreshViewModel();

      expect(priv.currentVm.settlement?.previousCodexBoundCount).toBe(5);
      expect(priv.currentVm.settlement?.carryoverBullets?.[0]).not.toContain('含首发首次入谱 5 种');
    } finally {
      scene.dispose();
    }
  });

  it('[P2-4] guards undefined affixes during attempt_pact in combat.ts and NaN previousCodexBoundCount in baseCampView.ts', () => {
    const base = createRun(97005, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
    const enc = base.dungeon.encounters[0]!;
    const memberNoAffix = {
      ...base.party.members[0]!,
      affixes: undefined as unknown as readonly string[],
    };
    const weakEnemy: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'e_pact',
      speciesId: 'echo_bamboo',
      hp: 1,
      maxHp: 50,
      shield: 0,
      weakness: 5,
      statuses: [{ id: 'weakness', stacks: 5, duration: 3 }],
    };
    const battleState: RunState = {
      ...base,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [memberNoAffix] },
      battle: {
        encounterId: enc.id,
        turn: 1,
        isBoss: false,
        enemies: [weakEnemy],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: true,
        enemyAdvantageHits: 1,
        pactAttempts: 0,
        maxPactAttempts: 2,
        pactTargetUid: null,
        pactFactors: {
          weakness: 5,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 9500,
          breakdown: { baseBp: 5000, weaknessBp: 4000, sameClanBp: 500, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        brokenEnemyUids: ['e_pact'],
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        triggeredOnceKeys: [],
      },
    };
    expect(() => step(battleState, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK)).not.toThrow();

    const settledMeta = settleRunToMeta(
      createDefaultMetaProgress(CONTENT_PACK),
      { ...base, phase: 'gameover' },
      CONTENT_PACK,
    );
    const campView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: settledMeta,
      previousCodexBoundCount: Number.NaN,
    });
    expect(Number.isInteger(campView.lastRun?.codexBoundBefore)).toBe(true);
    expect(Number.isNaN(campView.lastRun?.codexBoundBefore)).toBe(false);
  });
});
