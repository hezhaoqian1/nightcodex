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
      public readonly game = { canvas: null };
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

import type { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type EncounterNode, type Input, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, BossStageHudView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless Scene Harness (strict TS, zero `any`)
// =============================================================================

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public value = '';
  public htmlFor = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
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

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeDomElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === 'id') this.id = v;
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  private readonly listeners = new Map<string, Set<(ev?: unknown) => void>>();

  public addEventListener(type: string, fn: (ev?: unknown) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatchEvent(type: string, ev: unknown = { preventDefault() {}, stopPropagation() {} }): void {
    const set = this.listeners.get(type);
    if (set === undefined) return;
    for (const fn of [...set]) {
      fn(ev);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public focus(): void {}
  public blur(): void {}
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public querySelectorAll(): FakeDomElement[] {
    return [];
  }
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect(): {
    x: number;
    y: number;
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  currentVm: UiViewModel;
  runState: RunState | null;
  knownChasingEncounterIds: Set<string>;
  pendingNewChaseAlert: boolean;
  trapBurst: { x: number; y: number; kind: string; elapsedSec: number; durationSec: number } | null;
  altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  uiContainer: FakeDomElement | null;
  dispatch(input: Input): void;
  onKeyDown(event: KeyboardEvent): void;
  refreshViewModel(): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  teardownResources(disposeAudio: boolean): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const installedKeys = ['document', 'window', 'localStorage', 'HTMLElement', 'Element'] as const;

function installHeadlessGlobals(): FakeDomElement {
  if (savedGlobals.size === 0) {
    for (const key of installedKeys) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const host = new FakeDomElement('div');
  const doc = {
    body: host,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  const win = {
    location: { search: '' },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeDomElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeDomElement,
    configurable: true,
    writable: true,
  });
  return host;
}

afterEach(() => {
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, desc);
    }
  }
  savedGlobals.clear();
  vi.restoreAllMocks();
});

function createBootedScene(): SceneInternals {
  const host = installHeadlessGlobals();
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
}

function makeBaseRun(seed = 20261210, overrides: Partial<RunState> = {}): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  return {
    ...base,
    ...overrides,
  };
}

function makeExploreVm(scene: SceneInternals): UiViewModel {
  return {
    ...scene.currentVm,
    phase: 'explore',
    battle: null,
  };
}

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'a0',
    speciesId: 'echo_eave',
    name: '檐鸣',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    hp: 90,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    spd: 12,
    affixes: [],
    statuses: [],
    isActive: true,
    isBoss: false,
    ...overrides,
  };
}

function makeBossStage(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '蚀渊古主',
    bossTitle: '沉渊古主',
    clan: 'corrode',
    element: 'water',
    hp: 240,
    maxHp: 300,
    shield: 0,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '水瘴涌渊',
    phaseThresholdsBp: [5500],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 25,
    statuses: [],
    charge: null,
    intentSummary: null,
    ...overrides,
  };
}

function makeBattleView(overrides: Partial<BattleView> = {}): BattleView {
  return {
    turn: 1,
    isBoss: false,
    allies: [
      makeUnit({
        instanceId: 'a0',
        speciesId: 'echo_eave',
        name: '檐鸣',
        clan: 'echo',
        element: 'metal',
        side: 'ally',
        row: 'front',
        isActive: true,
      }),
    ],
    foes: [
      makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_moss',
        name: '蚀苔',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        hp: 80,
        maxHp: 80,
        isActive: true,
      }),
    ],
    activeSkills: [],
    binding: null,
    recentEvents: [],
    ...overrides,
  };
}

function makeEncounter(overrides: Partial<EncounterNode> = {}): EncounterNode {
  return {
    id: 'enc_test_1',
    speciesId: 'corrode_moss',
    tier: 'common',
    pos: { x: 4, y: 4 },
    aiState: 'idle',
    aggroRadius: 3,
    resolved: false,
    ...overrides,
  };
}

// =============================================================================
// Hook 5: shrine_claimed + reward_chosen + battle_reward_offered
// =============================================================================

describe('Wave 2B Hook 5 — shrine_claimed, reward_chosen, and battle_reward_offered', () => {
  it('plays heal on plain healing shrine and unlock-chime once on shrine relic claim regardless of event order', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const base = makeBaseRun(5001);
      const vm = makeExploreVm(scene);

      // 1. Plain healing shrine (no reward_chosen) -> heal only
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'shrine_claimed', shrineId: 'shrine_heal', pos: { x: 2, y: 2 } }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('heal');

      // 2. Shrine relic offer claimed: [reward_chosen(0), shrine_claimed] -> unlock-chime ONCE (no heal)
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            { type: 'reward_chosen', optionIndex: 0 },
            { type: 'shrine_claimed', shrineId: 'shrine_relic', pos: { x: 3, y: 2 } },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // 3. Reversed event order: [shrine_claimed, reward_chosen(1)] -> STILL unlock-chime ONCE
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            { type: 'shrine_claimed', shrineId: 'shrine_relic_2', pos: { x: 4, y: 2 } },
            { type: 'reward_chosen', optionIndex: 1 },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
    } finally {
      scene.dispose();
    }
  });

  it('handles reward_chosen skip (-1) and claim (>=0) with battle_reward dedup', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const base = makeBaseRun(5002);
      const vm = makeExploreVm(scene);
      const firstRelic = CONTENT_PACK.relics[0]!;

      // 1. Shrine offer skip: reward_chosen(-1) -> ui-click focus ONCE
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'reward_chosen', optionIndex: -1 }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 2. Battle reward skip co-emitted with reward_chosen(-1) under battleRewardMode -> focus click ONCE (no double click)
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'reward_chosen', optionIndex: -1 },
            { type: 'battle_reward_skipped', encounterId: 'e1', source: 'elite' },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 3. Battle reward claimed co-emitted with reward_chosen(0) under battleRewardMode -> unlock-chime ONCE
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'reward_chosen', optionIndex: 0 },
            { type: 'battle_reward_claimed', encounterId: 'e1', source: 'elite', relicId: firstRelic.id },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // 4. Standalone reward_chosen(>=0) without shrine_claimed / battle_reward_claimed -> unlock-chime ONCE
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'reward_chosen', optionIndex: 2 }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
    } finally {
      scene.dispose();
    }
  });

  it('mode-gates battle_reward_offered strictly, aligns delay to defeat/bind timing, and deduplicates against boss_defeated / elite_trial_resolved / other chimes', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const base = makeBaseRun(5003);
      const vm = makeExploreVm(scene);
      const firstRelic = CONTENT_PACK.relics[0]!;

      // 1. Mode gate OFF (R46 locked): battle_reward_offered is completely silent
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: false,
          phase: 'explore',
          lastEvents: [
            { type: 'battle_reward_offered', encounterId: 'e1', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).not.toHaveBeenCalled();

      // 2. Mode gate ON, immediate (no defeat/bind delay): plays 1-arg playCue('unlock-chime')
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'battle_reward_offered', encounterId: 'e1', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // 3. Mode gate ON after lethal battle outro (maxDefeatDelayMs > 0): delays unlock-chime cleanly (<= 0.85s)
      cueSpy.mockClear();
      const prevBattle = makeBattleView({
        foes: [
          makeUnit({
            instanceId: 'f0',
            speciesId: 'corrode_moss',
            side: 'foe',
            hp: 20,
            maxHp: 80,
          }),
        ],
      });
      const hitEvents: readonly BattleEventView[] = [
        {
          id: 'ev_hit_1',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'f0',
          value: 20,
          effectiveness: 'neutral',
          label: '攻击',
        },
      ];
      const nextBattleVm: UiViewModel = {
        ...scene.currentVm,
        phase: 'battle',
        battle: makeBattleView({
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_moss',
              side: 'foe',
              hp: 0,
              maxHp: 80,
            }),
          ],
          recentEvents: hitEvents,
        }),
      };
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            { type: 'battle_reward_offered', encounterId: 'e1', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        nextBattleVm,
        prevBattle,
      );
      const unlockCallsWithDelay = cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime');
      expect(unlockCallsWithDelay).toHaveLength(1);
      const delayOpts = unlockCallsWithDelay[0]?.[1] as { delaySec?: number } | undefined;
      expect(delayOpts?.delaySec).toBeGreaterThan(0);
      expect(delayOpts?.delaySec).toBeLessThanOrEqual(0.85);

      // 3b. Mode gate ON after staged pact success (bindSuccessDelayMs > 0): delays unlock-chime cleanly
      cueSpy.mockClear();
      const pactBattleVm: UiViewModel = {
        ...scene.currentVm,
        phase: 'battle',
        battle: makeBattleView({
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_moss',
              side: 'foe',
              hp: 15,
              maxHp: 80,
            }),
          ],
          recentEvents: [
            {
              id: 'ev_bind_try',
              kind: 'bind_attempt',
              sourceId: 'a0',
              targetId: 'f0',
              value: null,
              effectiveness: null,
              label: '尝试结契',
            },
            {
              id: 'ev_bind_ok',
              kind: 'bind_success',
              sourceId: 'a0',
              targetId: 'f0',
              value: null,
              effectiveness: null,
              label: '结契成功',
            },
          ],
        }),
      };
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'pact_resolved', speciesId: 'corrode_moss', succeeded: true, chanceBp: 8000, enraged: false },
            { type: 'battle_reward_offered', encounterId: 'e1', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        pactBattleVm,
        prevBattle,
      );
      const pactUnlockCalls = cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime');
      expect(pactUnlockCalls).toHaveLength(1);
      const pactDelayOpts = pactUnlockCalls[0]?.[1] as { delaySec?: number } | undefined;
      expect(pactDelayOpts?.delaySec).toBeGreaterThan(0);
      expect(pactDelayOpts?.delaySec).toBeLessThanOrEqual(0.85);

      // 4. Dedup against boss_defeated: only ONE unlock-chime total
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          floor: 3,
          maxFloors: 5,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'boss_defeated',
              bossUid: 'f0',
              archetypeId: 'f3_abyss',
              floor: 3,
              finalPhase: 2,
              outcome: 'slain',
              partyHealAmount: 20,
              relicRewardGranted: false,
            },
            { type: 'battle_reward_offered', encounterId: 'boss_3', source: 'boss', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);

      // 5. Dedup against elite_trial_resolved (accept with relicId OR high_bond_sigil), even if battle_reward_offered comes first
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          eliteTrialMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'battle_reward_offered', encounterId: 'et_1', source: 'elite', relicIds: [firstRelic.id] },
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_1',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'accept',
              relicId: firstRelic.id,
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);

      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          eliteTrialMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'battle_reward_offered', encounterId: 'et_2', source: 'elite', relicIds: [firstRelic.id] },
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_2',
              kind: 'echo_duel',
              rewardKind: 'high_bond_sigil',
              choice: 'accept',
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);

      // 6. When elite_trial_resolved has NO relicId and rewardKind !== 'high_bond_sigil', battle_reward_offered owns the chime
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          battleRewardMode: true,
          eliteTrialMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'elite_trial_resolved',
              eliteTrialId: 'et_3',
              kind: 'echo_duel',
              rewardKind: 'rare_relic',
              choice: 'accept',
            },
            { type: 'battle_reward_offered', encounterId: 'et_3', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);

      // 7. Dedup against vault_resolved(relic), altar_resolved(non-left), and secret_room_claimed(relic)
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          vaultMode: true,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'vault_resolved', vaultId: 'v1', choice: 'skim', relicId: firstRelic.id, hostilityDelta: 0 },
            { type: 'battle_reward_offered', encounterId: 'e2', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);

      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          altarMode: true,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'altar_resolved',
              altarId: 'a1',
              kind: 'vitality_pact',
              choice: 'offer',
              hpSacrificed: 10,
              effect: 'vitality_boost',
            },
            { type: 'battle_reward_offered', encounterId: 'e3', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);

      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: true,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sr1',
              kind: 'relic_cache',
              pos: { x: 2, y: 2 },
              relicId: firstRelic.id,
            },
            { type: 'battle_reward_offered', encounterId: 'e4', source: 'elite', relicIds: [firstRelic.id] },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Hook 6: move_blocked, player-facing action_ignored, failed fled
// =============================================================================

describe('Wave 2B Hook 6 — move_blocked, action_ignored, and failed fled -> playBlockedThudSfx', () => {
  it('routes move_blocked to wall thud and fled succeeded/failed to unit-swap vs rejected thud', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);
      const base = makeBaseRun(6001);
      const vm = makeExploreVm(scene);

      // 1. move_blocked -> wall thud
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'move_blocked', dir: 'right', pos: { x: 2, y: 2 } }],
        },
        vm,
        null,
      );
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'wall' });
      expect(cueSpy).not.toHaveBeenCalled();

      // 2. fled succeeded: true -> unit-swap focus, NO blocked thud
      cueSpy.mockClear();
      thudSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 4 }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { variant: 'focus' });
      expect(thudSpy).not.toHaveBeenCalled();

      // 3. fled succeeded: false -> rejected thud ONLY (no ui-click)
      cueSpy.mockClear();
      thudSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
        },
        vm,
        null,
      );
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      expect(cueSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('layers rejected thud with locked ui-click focus on pact rejections, fires allowlisted & mode-gated rejections, and silences non-player reasons', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);
      const base = makeBaseRun(6002);
      const vm = makeExploreVm(scene);

      // 1. Locked pact rejection pair: BOTH playCue('ui-click', { variant: 'focus' }) AND playBlockedThudSfx({ kind: 'rejected' })
      for (const reason of ['pact_condition_not_met', 'pact_attempts_exhausted'] as const) {
        cueSpy.mockClear();
        thudSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'battle',
            lastEvents: [{ type: 'action_ignored', inputType: 'attempt_pact', reason }],
          },
          vm,
          null,
        );
        expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
        expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      }

      // 2. Always-active player-facing rejection reasons -> rejected thud only
      const alwaysActiveReasons = [
        'insufficient_charge',
        'insufficient_stacks',
        'insufficient_hp',
        'skill_on_cooldown',
        'passive_skill_not_castable',
        'boss_locks_stairs',
        'target_fainted',
        'member_fainted',
        'member_already_active',
        'cannot_flee_encounter',
        'stacks_lost_mid_turn',
        'pact_condition_invalidated_mid_turn',
      ] as const;
      for (const reason of alwaysActiveReasons) {
        cueSpy.mockClear();
        thudSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'battle',
            lastEvents: [{ type: 'action_ignored', inputType: 'use_skill', reason }],
          },
          vm,
          null,
        );
        expect(thudSpy, `reason=${reason}`).toHaveBeenCalledTimes(1);
        expect(thudSpy, `reason=${reason}`).toHaveBeenCalledWith({ kind: 'rejected' });
        expect(cueSpy, `reason=${reason}`).not.toHaveBeenCalled();
      }

      // 3. shrine_offer_pending: gated on pendingShrineOffer != null
      cueSpy.mockClear();
      thudSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: 'shrine_offer_pending' }],
        },
        vm,
        null,
      );
      expect(thudSpy).not.toHaveBeenCalled();

      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          pendingShrineOffer: {
            shrineId: 'sh_1',
            relicIds: [CONTENT_PACK.relics[0]!.id],
          },
          lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: 'shrine_offer_pending' }],
        },
        vm,
        null,
      );
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });

      // 4. Strictly mode-gated rejection reasons (R46 locked!)
      const modeGatedCases: ReadonlyArray<{
        readonly reason: string;
        readonly modePatch: Partial<RunState>;
      }> = [
        { reason: 'sanctuary_choice_pending', modePatch: { sanctuaryMode: true } },
        { reason: 'vault_choice_pending', modePatch: { vaultMode: true } },
        { reason: 'altar_choice_pending', modePatch: { altarMode: true } },
        { reason: 'pending_elite_trial_choice', modePatch: { eliteTrialMode: true } },
        { reason: 'cannot_flee_elite_trial', modePatch: { eliteTrialMode: true } },
        { reason: 'battle_reward_pending', modePatch: { battleRewardMode: true } },
      ];
      for (const tc of modeGatedCases) {
        // Off -> silent
        thudSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'explore',
            lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: tc.reason }],
          },
          vm,
          null,
        );
        expect(thudSpy, `${tc.reason} mode=off`).not.toHaveBeenCalled();

        // On -> rejected thud
        thudSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            ...tc.modePatch,
            phase: 'explore',
            lastEvents: [{ type: 'action_ignored', inputType: 'move', reason: tc.reason }],
          },
          vm,
          null,
        );
        expect(thudSpy, `${tc.reason} mode=on`).toHaveBeenCalledTimes(1);
        expect(thudSpy, `${tc.reason} mode=on`).toHaveBeenCalledWith({ kind: 'rejected' });
      }

      // 5. Non-player-facing / unknown reasons -> silent
      const silentReasons = [
        'not_in_battle',
        'not_in_battle_phase',
        'not_in_explore',
        'not_in_explore_phase',
        'run_ended',
        'not_on_stairs',
        'unknown_input',
        'invalid_seed',
        'some_unrecognized_reason',
      ] as const;
      for (const reason of silentReasons) {
        cueSpy.mockClear();
        thudSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'explore',
            lastEvents: [{ type: 'action_ignored', inputType: 'wait', reason }],
          },
          vm,
          null,
        );
        expect(thudSpy, `silent reason=${reason}`).not.toHaveBeenCalled();
        expect(cueSpy, `silent reason=${reason}`).not.toHaveBeenCalled();
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Hook 7: encounter_triggered -> playEncounterStartSfx
// =============================================================================

describe('Wave 2B Hook 7 — encounter_triggered -> playEncounterStartSfx', () => {
  it('maps sim tiers (common->normal, elite, boss) and initiatedBy, survives on_enter battle audio, and avoids muddying boss-gong', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent').mockReturnValue(true);
      const startSpy = vi.spyOn(scene.audio, 'playEncounterStartSfx').mockReturnValue(true);
      const base = makeBaseRun(7001);
      const vm = makeExploreVm(scene);

      // 1. Common encounter + on_enter battle passive (playedBattleAudio = true) -> STILL plays normal/player!
      const passiveEntryVm: UiViewModel = {
        ...scene.currentVm,
        phase: 'battle',
        battle: makeBattleView({
          recentEvents: [
            {
              id: 'ev_on_enter_1',
              kind: 'weakness_add',
              sourceId: 'a0',
              targetId: 'f0',
              value: 1,
              effectiveness: null,
              label: '进场施加破绽',
            },
          ],
        }),
      };
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_c1',
              speciesId: 'corrode_moss',
              tier: 'common',
              initiatedBy: 'player',
            },
          ],
        },
        passiveEntryVm,
        null,
      );
      expect(battleEvSpy).toHaveBeenCalled();
      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).toHaveBeenCalledWith({ tier: 'normal', initiatedBy: 'player' });
      expect(cueSpy).not.toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      // 2. Enemy ambush on elite -> { tier: 'elite', initiatedBy: 'enemy' }
      startSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_e1',
              speciesId: 'corrode_salt',
              tier: 'elite',
              initiatedBy: 'enemy',
            },
          ],
        },
        vm,
        null,
      );
      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).toHaveBeenCalledWith({ tier: 'elite', initiatedBy: 'enemy' });

      // 3. Boss encounter WITHOUT boss_intro (playedBossGong === false) -> plays { tier: 'boss', initiatedBy: 'player' }
      startSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_b1',
              speciesId: 'corrode_abyss',
              tier: 'boss',
              initiatedBy: 'player',
            },
          ],
        },
        vm,
        null,
      );
      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(startSpy).toHaveBeenCalledWith({ tier: 'boss', initiatedBy: 'player' });

      // 4. Boss encounter WITH boss_intro (playedBossGong === true) -> skips playEncounterStartSfx so boss-gong stays clean
      startSpy.mockClear();
      battleEvSpy.mockClear();
      const bossIntroVm: UiViewModel = {
        ...scene.currentVm,
        phase: 'battle',
        battle: makeBattleView({
          isBoss: true,
          bossStage: makeBossStage(),
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_abyss',
              side: 'foe',
              isBoss: true,
            }),
          ],
          recentEvents: [
            {
              id: 'ev_boss_intro',
              kind: 'boss_intro',
              sourceId: 'f0',
              targetId: null,
              value: null,
              effectiveness: null,
              label: '镇守现身',
            },
          ],
        }),
      };
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_b2',
              speciesId: 'corrode_abyss',
              tier: 'boss',
              initiatedBy: 'player',
            },
          ],
        },
        bossIntroVm,
        null,
      );
      expect(battleEvSpy).toHaveBeenCalled();
      expect(startSpy).not.toHaveBeenCalled();

      // 5. Deferred battle start flush MUST NOT re-fire encounter_triggered
      startSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_c2',
              speciesId: 'corrode_moss',
              tier: 'common',
              initiatedBy: 'enemy',
            },
          ],
        },
        vm,
        null,
        true,
      );
      expect(startSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Hook 8: vault_resolved plunder alarm + first-chase alert -> playVaultAlarmSfx
// =============================================================================

describe('Wave 2B Hook 8 — vault plunder alarm and first-chase alert -> playVaultAlarmSfx', () => {
  it('fires plunder alarm strictly under vaultMode, suppresses duplicate chase alert for plunder-alerted encounters, and keeps skim/leave quiet', () => {
    const scene = createBootedScene();
    try {
      const alarmSpy = vi.spyOn(scene.audio, 'playVaultAlarmSfx').mockReturnValue(true);
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const base = makeBaseRun(8001, { vaultMode: true });
      const vm = makeExploreVm(scene);
      const firstRelic = CONTENT_PACK.relics[0]!;

      // 1. vaultMode OFF (R46 locked) -> plunder plays NOTHING
      const offPrev = makeBaseRun(8001, { vaultMode: false });
      const offNext: RunState = {
        ...offPrev,
        phase: 'explore',
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v1',
            choice: 'plunder',
            relicId: firstRelic.id,
            hostilityDelta: 10,
            alertedEncounterIds: [],
          },
        ],
      };
      scene.updatePresentationState({ type: 'choose_vault', choice: 'plunder' }, offPrev, offNext, null);
      scene.triggerFeedbackForStep(offNext, vm, null);
      expect(alarmSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // 2. vaultMode ON + plunder alerting enc_1 (plus sparse null in alertedEncounterIds / encounters):
      //    fires plunder alarm ONCE + unlock-chime, does NOT double-fire chase alarm on plunder tick OR next chase tick
      alarmSpy.mockClear();
      cueSpy.mockClear();
      const encIdle = makeEncounter({ id: 'enc_plunder_1', aiState: 'idle' });
      const encChasing = makeEncounter({ id: 'enc_plunder_1', aiState: 'chasing' });
      const prevVaultState: RunState = {
        ...base,
        dungeon: { ...base.dungeon, encounters: [encIdle] },
      };
      const nextPlunderState: RunState = {
        ...base,
        tick: base.tick + 1,
        phase: 'explore',
        dungeon: {
          ...base.dungeon,
          encounters: [null as unknown as EncounterNode, encChasing],
        },
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'v1',
            choice: 'plunder',
            relicId: firstRelic.id,
            hostilityDelta: 10,
            alertedEncounterIds: [null as unknown as string, 'enc_plunder_1'],
          },
        ],
      };
      scene.updatePresentationState(
        { type: 'choose_vault', choice: 'plunder' },
        prevVaultState,
        nextPlunderState,
        null,
      );
      expect(scene.pendingNewChaseAlert).toBe(false);
      expect(scene.knownChasingEncounterIds.has('enc_plunder_1')).toBe(true);
      scene.triggerFeedbackForStep(nextPlunderState, vm, null);
      expect(alarmSpy).toHaveBeenCalledTimes(1);
      expect(alarmSpy).toHaveBeenCalledWith({ kind: 'plunder' });
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // Subsequent tick where enc_plunder_1 continues chasing -> silent (already known!)
      alarmSpy.mockClear();
      const followChaseState: RunState = {
        ...nextPlunderState,
        tick: nextPlunderState.tick + 1,
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_plunder_1',
            from: { x: 4, y: 4 },
            to: { x: 4, y: 3 },
            aiState: 'chasing',
          },
        ],
      };
      scene.updatePresentationState({ type: 'wait' }, nextPlunderState, followChaseState, null);
      scene.triggerFeedbackForStep(followChaseState, vm, null);
      expect(alarmSpy).not.toHaveBeenCalled();

      // 3. vaultMode ON + skim / leave -> NO vault alarm
      alarmSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            { type: 'vault_resolved', vaultId: 'v2', choice: 'skim', healed: 12, hostilityDelta: 0 },
            { type: 'vault_resolved', vaultId: 'v3', choice: 'leave', hostilityDelta: 0 },
          ],
        },
        vm,
        null,
      );
      expect(alarmSpy).not.toHaveBeenCalled();
      expect(cueSpy).toHaveBeenCalledWith('heal');
    } finally {
      scene.dispose();
    }
  });

  it('fires first-chase alert once on aggro, suppresses repeat ticks, re-alerts after de-aggro, and respects encounter_triggered suppression', () => {
    const scene = createBootedScene();
    try {
      const alarmSpy = vi.spyOn(scene.audio, 'playVaultAlarmSfx').mockReturnValue(true);
      const base = makeBaseRun(8002);
      const vm = makeExploreVm(scene);

      const encIdle = makeEncounter({ id: 'enc_a', aiState: 'idle' });
      const encChasing = makeEncounter({ id: 'enc_a', aiState: 'chasing' });

      const s0: RunState = { ...base, dungeon: { ...base.dungeon, encounters: [encIdle] } };
      const s1: RunState = {
        ...base,
        tick: base.tick + 1,
        phase: 'explore',
        dungeon: { ...base.dungeon, encounters: [encChasing] },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_a',
            from: { x: 4, y: 4 },
            to: { x: 3, y: 4 },
            aiState: 'chasing',
          },
        ],
      };

      // Step 1: First aggro -> chase alarm ONCE
      scene.updatePresentationState({ type: 'move', dir: 'right' }, s0, s1, null);
      expect(scene.pendingNewChaseAlert).toBe(true);
      scene.triggerFeedbackForStep(s1, vm, null);
      expect(scene.pendingNewChaseAlert).toBe(false);
      expect(alarmSpy).toHaveBeenCalledTimes(1);
      expect(alarmSpy).toHaveBeenCalledWith({ kind: 'chase' });

      // Step 2: Still chasing -> SILENT
      alarmSpy.mockClear();
      const s2: RunState = { ...s1, tick: s1.tick + 1 };
      scene.updatePresentationState({ type: 'wait' }, s1, s2, null);
      scene.triggerFeedbackForStep(s2, vm, null);
      expect(alarmSpy).not.toHaveBeenCalled();

      // Step 3: De-aggro -> pruned from knownChasingEncounterIds
      const s3: RunState = {
        ...s2,
        tick: s2.tick + 1,
        dungeon: { ...s2.dungeon, encounters: [encIdle] },
        lastEvents: [{ type: 'waited', tick: s2.tick + 1 }],
      };
      scene.updatePresentationState({ type: 'wait' }, s2, s3, null);
      expect(scene.knownChasingEncounterIds.has('enc_a')).toBe(false);
      scene.triggerFeedbackForStep(s3, vm, null);
      expect(alarmSpy).not.toHaveBeenCalled();

      // Step 4: Re-aggro -> alerts freshly!
      const s4: RunState = {
        ...s3,
        tick: s3.tick + 1,
        dungeon: { ...s3.dungeon, encounters: [encChasing] },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_a',
            from: { x: 4, y: 4 },
            to: { x: 3, y: 4 },
            aiState: 'chasing',
          },
        ],
      };
      scene.updatePresentationState({ type: 'move', dir: 'left' }, s3, s4, null);
      scene.triggerFeedbackForStep(s4, vm, null);
      expect(alarmSpy).toHaveBeenCalledTimes(1);
      expect(alarmSpy).toHaveBeenCalledWith({ kind: 'chase' });

      // Step 5: Direct triggerFeedbackForStep fallback (without updatePresentationState)
      alarmSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_direct_1',
              from: { x: 5, y: 5 },
              to: { x: 4, y: 5 },
              aiState: 'chasing',
            },
          ],
        },
        vm,
        null,
      );
      expect(alarmSpy).toHaveBeenCalledTimes(1);
      expect(alarmSpy).toHaveBeenCalledWith({ kind: 'chase' });

      // Repeat direct call for same encounterId -> silent
      alarmSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_direct_1',
              from: { x: 4, y: 5 },
              to: { x: 3, y: 5 },
              aiState: 'chasing',
            },
          ],
        },
        vm,
        null,
      );
      expect(alarmSpy).not.toHaveBeenCalled();

      // Co-emitted with encounter_triggered -> suppressed
      alarmSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_direct_ambush',
              from: { x: 2, y: 2 },
              to: { x: 1, y: 2 },
              aiState: 'chasing',
            },
            {
              type: 'encounter_triggered',
              encounterId: 'enc_direct_ambush',
              speciesId: 'corrode_moss',
              tier: 'common',
              initiatedBy: 'enemy',
            },
          ],
        },
        vm,
        null,
      );
      expect(alarmSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('clears knownChasingEncounterIds and pendingNewChaseAlert at all 4 chasingTrails lifecycle reset sites', () => {
    const scene = createBootedScene();
    try {
      const base = makeBaseRun(8003);

      // Site 1: updatePresentationState on floor_descended
      scene.knownChasingEncounterIds.add('enc_f1');
      scene.pendingNewChaseAlert = true;
      const descendedNext: RunState = {
        ...base,
        floor: 2,
        dungeon: { ...base.dungeon, encounters: [] },
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      };
      scene.updatePresentationState({ type: 'interact' }, base, descendedNext, null);
      expect(scene.knownChasingEncounterIds.size).toBe(0);
      expect(scene.pendingNewChaseAlert).toBe(false);

      // Site 2: openBaseCampFromSettlement
      scene.knownChasingEncounterIds.add('enc_camp');
      scene.pendingNewChaseAlert = true;
      scene.openBaseCampFromSettlement();
      expect(scene.knownChasingEncounterIds.size).toBe(0);
      expect(scene.pendingNewChaseAlert).toBe(false);

      // Site 3: launchHubRun
      scene.knownChasingEncounterIds.add('enc_hub');
      scene.pendingNewChaseAlert = true;
      scene.launchHubRun({ ensureMeta: false, seedOverride: 8004 });
      expect(scene.knownChasingEncounterIds.size).toBe(0);
      expect(scene.pendingNewChaseAlert).toBe(false);

      // Site 4: teardownResources
      scene.knownChasingEncounterIds.add('enc_teardown');
      scene.pendingNewChaseAlert = true;
      scene.teardownResources(false);
      expect(scene.knownChasingEncounterIds.size).toBe(0);
      expect(scene.pendingNewChaseAlert).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Hook 9: corrode_tide_surge
// =============================================================================

describe('Wave 2B Hook 9 — corrode_tide_surge layered audio + floorThemeMode gate', () => {
  it('layers playCorrodeTideSurgeSfx alongside locked water weakness-add strictly under floorThemeMode', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const surgeSpy = vi.spyOn(scene.audio, 'playCorrodeTideSurgeSfx').mockReturnValue(true);
      const base = makeBaseRun(9001);
      const vm = makeExploreVm(scene);
      const surgeEvent: SimEvent = {
        type: 'corrode_tide_surge',
        pos: { x: 2, y: 2 },
        actorUid: 'a0',
        damage: 4,
        floorTurn: 3,
      };

      // 1. floorThemeMode OFF (R46 locked) -> plays NEITHER
      scene.triggerFeedbackForStep(
        { ...base, floorThemeMode: false, phase: 'explore', lastEvents: [surgeEvent] },
        vm,
        null,
      );
      expect(cueSpy).not.toHaveBeenCalled();
      expect(surgeSpy).not.toHaveBeenCalled();

      // 2. floorThemeMode ON -> plays BOTH locked weakness-add(water) AND playCorrodeTideSurgeSfx
      scene.triggerFeedbackForStep(
        { ...base, floorThemeMode: true, phase: 'explore', lastEvents: [surgeEvent] },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('weakness-add', { element: 'water' });
      expect(surgeSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Hook 10: waited -> playWaitSettleSfx
// =============================================================================

describe('Wave 2B Hook 10 — waited -> playWaitSettleSfx', () => {
  it('plays wait settle cue in calm explore turns and suppresses on dramatic co-events or non-explore phases', () => {
    const scene = createBootedScene();
    try {
      const waitSpy = vi.spyOn(scene.audio, 'playWaitSettleSfx').mockReturnValue(true);
      const base = makeBaseRun(10001);
      const vm = makeExploreVm(scene);

      // 1. Calm explore wait -> plays playWaitSettleSfx once
      scene.triggerFeedbackForStep(
        { ...base, phase: 'explore', lastEvents: [{ type: 'waited', tick: 2 }] },
        vm,
        null,
      );
      expect(waitSpy).toHaveBeenCalledTimes(1);

      // 2. Explore wait with calm patrol movement -> still plays playWaitSettleSfx once
      waitSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          lastEvents: [
            { type: 'waited', tick: 3 },
            {
              type: 'encounter_moved',
              encounterId: 'enc_idle_roam',
              from: { x: 5, y: 5 },
              to: { x: 5, y: 6 },
              aiState: 'idle',
            },
          ],
        },
        vm,
        null,
      );
      expect(waitSpy).toHaveBeenCalledTimes(1);

      // 3. Suppressed when co-emitted with corrode_tide_surge, encounter_triggered, trap_triggered, or phase_changed
      const suppressors: ReadonlyArray<{ readonly label: string; readonly event: SimEvent }> = [
        {
          label: 'corrode_tide_surge',
          event: { type: 'corrode_tide_surge', pos: { x: 1, y: 1 }, actorUid: 'a0', damage: 4, floorTurn: 3 },
        },
        {
          label: 'encounter_triggered',
          event: {
            type: 'encounter_triggered',
            encounterId: 'enc_1',
            speciesId: 'corrode_moss',
            tier: 'common',
            initiatedBy: 'enemy',
          },
        },
        {
          label: 'trap_triggered',
          event: {
            type: 'trap_triggered',
            trapId: 'tr_1',
            kind: 'spike_plate',
            pos: { x: 1, y: 1 },
            actorUid: 'a0',
            damage: 5,
            chargeGained: 0,
            hostilityDelta: 0,
          },
        },
        {
          label: 'phase_changed',
          event: { type: 'phase_changed', from: 'explore', to: 'battle' },
        },
      ];
      for (const sup of suppressors) {
        waitSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            floorThemeMode: true,
            trapMode: true,
            phase: 'explore',
            lastEvents: [{ type: 'waited', tick: 4 }, sup.event],
          },
          vm,
          null,
        );
        expect(waitSpy, `suppressed by ${sup.label}`).not.toHaveBeenCalled();
      }

      // 4. Suppressed in non-explore phases
      for (const phase of ['battle', 'gameover', 'victory'] as const) {
        waitSpy.mockClear();
        scene.triggerFeedbackForStep(
          { ...base, phase, lastEvents: [{ type: 'waited', tick: 5 }] },
          vm,
          null,
        );
        expect(waitSpy, `suppressed in phase=${phase}`).not.toHaveBeenCalled();
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Empty `{}` audio stub safety across ALL Wave 2B Hooks (5-10)
// =============================================================================

describe('Wave 2B Hooks 5-10 — empty {} audio stub safety', () => {
  it('never throws across every Hook 5-10 event branch when scene.audio is an empty {} stub', () => {
    const scene = createBootedScene();
    try {
      const base = makeBaseRun(11001, {
        battleRewardMode: true,
        vaultMode: true,
        sanctuaryMode: true,
        altarMode: true,
        eliteTrialMode: true,
        floorThemeMode: true,
        trapMode: true,
        pendingShrineOffer: {
          shrineId: 'sh_1',
          relicIds: [CONTENT_PACK.relics[0]!.id],
        },
      });
      const vm = makeExploreVm(scene);
      const firstRelic = CONTENT_PACK.relics[0]!;
      scene.audio = {} as unknown as NightcodexAudio;

      const batches: readonly (readonly SimEvent[])[] = [
        [
          { type: 'reward_chosen', optionIndex: 0 },
          { type: 'shrine_claimed', shrineId: 'sh_1', pos: { x: 1, y: 1 } },
        ],
        [{ type: 'reward_chosen', optionIndex: -1 }],
        [{ type: 'battle_reward_offered', encounterId: 'e1', source: 'elite', relicIds: [firstRelic.id] }],
        [
          { type: 'move_blocked', dir: 'left', pos: { x: 1, y: 1 } },
          { type: 'fled', succeeded: false, hostilityDelta: 0 },
          { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
          { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
          { type: 'action_ignored', inputType: 'move', reason: 'shrine_offer_pending' },
          { type: 'action_ignored', inputType: 'move', reason: 'vault_choice_pending' },
        ],
        [
          {
            type: 'encounter_triggered',
            encounterId: 'e1',
            speciesId: 'corrode_moss',
            tier: 'common',
            initiatedBy: 'enemy',
          },
        ],
        [
          {
            type: 'vault_resolved',
            vaultId: 'v1',
            choice: 'plunder',
            relicId: firstRelic.id,
            hostilityDelta: 10,
            alertedEncounterIds: ['e_chase'],
          },
        ],
        [
          {
            type: 'encounter_moved',
            encounterId: 'e_chase_fresh',
            from: { x: 2, y: 2 },
            to: { x: 2, y: 3 },
            aiState: 'chasing',
          },
        ],
        [{ type: 'corrode_tide_surge', pos: { x: 1, y: 1 }, actorUid: 'a0', damage: 4, floorTurn: 3 }],
        [{ type: 'waited', tick: 9 }],
      ];

      for (const events of batches) {
        expect(() => {
          scene.triggerFeedbackForStep(
            { ...base, phase: 'explore', lastEvents: events },
            vm,
            null,
          );
        }).not.toThrow();
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Wave 2B Review Fixes: Live Shrine/Battle Reward Skip Dedup & Non-Explore Chase Guard
// =============================================================================

describe('Wave 2B Review Fixes (#1 live reward skip dedup & #3 non-explore chase leak guard)', () => {
  function findNodeByClass(root: FakeDomElement, cls: string): FakeDomElement | null {
    if (root.className.split(/\s+/).includes(cls)) {
      return root;
    }
    for (const child of root.children) {
      const found = findNodeByClass(child, cls);
      if (found !== null) return found;
    }
    return null;
  }

  it('Wave 2B #1 (P1): live shrineOfferModal.onSkip AND keyboard KeyS skip emit ui-click(focus) ONCE (not twice) for shrine & battle rewards, and keyboard skip survives empty {} audio stub', () => {
    const scene = createBootedScene();
    try {
      const firstRelic = CONTENT_PACK.relics[0]!;
      const secondRelic = CONTENT_PACK.relics[1] ?? firstRelic;
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);

      // 1. Live shrineOfferModal.onSkip button click on a real pendingShrineOffer -> ui-click(focus) ONCE
      scene.runState = makeBaseRun(12001, {
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'sh_live_1',
          relicIds: [firstRelic.id, secondRelic.id],
        },
      });
      scene.refreshViewModel();
      const skipBtn = findNodeByClass(scene.uiContainer!, 'nc-shrine-skip-btn');
      expect(skipBtn).not.toBeNull();

      cueSpy.mockClear();
      skipBtn!.dispatchEvent('click');
      const modalSkipFocusCalls = cueSpy.mock.calls.filter(
        ([cue, opts]) => cue === 'ui-click' && opts?.variant === 'focus',
      );
      expect(modalSkipFocusCalls).toHaveLength(1);

      // 2. Live keyboard KeyS skip on a real pendingBattleReward -> ui-click(focus) ONCE
      scene.runState = makeBaseRun(12002, {
        phase: 'explore',
        battleRewardMode: true,
        pendingBattleReward: {
          encounterId: 'e_live_1',
          source: 'elite',
          relicIds: [firstRelic.id, secondRelic.id],
        },
      });
      scene.refreshViewModel();
      cueSpy.mockClear();
      scene.onKeyDown({
        code: 'KeyS',
        key: 's',
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as KeyboardEvent);
      const keySkipFocusCalls = cueSpy.mock.calls.filter(
        ([cue, opts]) => cue === 'ui-click' && opts?.variant === 'focus',
      );
      expect(keySkipFocusCalls).toHaveLength(1);

      // 3. Keyboard KeyS skip with empty {} audio stub never throws (L11525 optional chain)
      scene.runState = makeBaseRun(12003, {
        phase: 'explore',
        pendingShrineOffer: {
          shrineId: 'sh_live_2',
          relicIds: [firstRelic.id],
        },
      });
      scene.refreshViewModel();
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.onKeyDown({
          code: 'KeyS',
          key: 's',
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as KeyboardEvent);
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('Wave 2B #3 (P2): non-explore updatePresentationState with a newly chasing encounter keeps pendingNewChaseAlert=false and never leaks chase alarm onto a later explore turn', () => {
    const scene = createBootedScene();
    try {
      const alarmSpy = vi.spyOn(scene.audio, 'playVaultAlarmSfx').mockReturnValue(true);
      const base = makeBaseRun(12004);
      const patrollingEnc = {
        ...base.dungeon.encounters[0]!,
        id: 'enc_non_explore_chase',
        resolved: false,
        aiState: 'idle' as const,
      };
      const chasingEnc = {
        ...patrollingEnc,
        aiState: 'chasing' as const,
      };
      const prevState: RunState = {
        ...base,
        phase: 'battle',
        dungeon: { ...base.dungeon, encounters: [patrollingEnc] },
      };
      const nextBattleState: RunState = {
        ...base,
        phase: 'battle',
        dungeon: { ...base.dungeon, encounters: [chasingEnc] },
      };

      scene.pendingNewChaseAlert = false;
      scene.knownChasingEncounterIds.clear();
      scene.updatePresentationState({ type: 'wait' }, prevState, nextBattleState, null);
      expect(scene.pendingNewChaseAlert).toBe(false);
      expect(scene.knownChasingEncounterIds.has('enc_non_explore_chase')).toBe(true);

      // Subsequent explore turn with no new chase transition must NOT fire a leaked chase alarm
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'explore',
          dungeon: { ...base.dungeon, encounters: [chasingEnc] },
          lastEvents: [{ type: 'waited', tick: 20 }],
        },
        makeExploreVm(scene),
        null,
      );
      expect(alarmSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('R8 #4 (P2): seeds knownChasingEncounterIds on create()/restore so an already-chasing encounter does not false-alarm on the first step after reload', () => {
    const scene = createBootedScene();
    try {
      const base = makeBaseRun(12005);
      const alreadyChasing = {
        ...base.dungeon.encounters[0]!,
        id: 'enc_restored_chasing',
        resolved: false,
        aiState: 'chasing' as const,
      };
      const restoredState: RunState = {
        ...base,
        phase: 'explore',
        dungeon: { ...base.dungeon, encounters: [alreadyChasing] },
      };

      // Simulate recreate / boot with an already-chasing encounter in runState
      scene.teardownResources(false);
      scene.runState = restoredState;
      scene.knownChasingEncounterIds.clear();
      scene.pendingNewChaseAlert = false;
      scene.create();

      expect(scene.knownChasingEncounterIds.has('enc_restored_chasing')).toBe(true);

      const alarmSpy = vi.spyOn(scene.audio, 'playVaultAlarmSfx').mockReturnValue(true);
      const nextState: RunState = {
        ...restoredState,
        tick: restoredState.tick + 1,
        lastEvents: [{ type: 'waited', tick: restoredState.tick + 1 }],
      };
      scene.updatePresentationState({ type: 'wait' }, restoredState, nextState, null);
      scene.triggerFeedbackForStep(nextState, makeExploreVm(scene), null);
      expect(alarmSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Feature C: Trap Trigger & Landmark Ritual ExploreScene Wiring
// =============================================================================

describe('Feature C — ExploreScene trap_triggered & landmark ritual audio wiring', () => {
  it('routes trap_triggered (spike_plate, ember_vent, corrode_snare) to playTrapTriggerSfx under trapMode, keeps trapBurst & wait suppression, and supports partial/empty stubs', () => {
    const scene = createBootedScene();
    try {
      const trapSpy = vi.spyOn(scene.audio, 'playTrapTriggerSfx').mockReturnValue(true);
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const waitSpy = vi.spyOn(scene.audio, 'playWaitSettleSfx').mockReturnValue(true);
      const base = makeBaseRun(13001);
      const vm = makeExploreVm(scene);

      // 1. trapMode OFF (R46 locked) -> plays NEITHER playTrapTriggerSfx NOR playCue, trapBurst stays null
      scene.trapBurst = null;
      scene.triggerFeedbackForStep(
        {
          ...base,
          trapMode: false,
          phase: 'explore',
          lastEvents: [
            {
              type: 'trap_triggered',
              trapId: 'tr_off',
              kind: 'spike_plate',
              pos: { x: 2, y: 2 },
              actorUid: 'a0',
              damage: 5,
              chargeGained: 0,
              hostilityDelta: 0,
            },
          ],
        },
        vm,
        null,
      );
      expect(trapSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();
      expect(scene.trapBurst).toBeNull();

      // 2. trapMode ON -> all 3 trap kinds call playTrapTriggerSfx({ kind }), preserve locked playCue & trapBurst, and suppress waited
      const trapCases: readonly {
        readonly kind: 'spike_plate' | 'ember_vent' | 'corrode_snare';
        readonly expectedCue: string;
        readonly expectedElem: string;
      }[] = [
        { kind: 'spike_plate', expectedCue: 'hit-light', expectedElem: 'metal' },
        { kind: 'ember_vent', expectedCue: 'hit-light', expectedElem: 'fire' },
        { kind: 'corrode_snare', expectedCue: 'weakness-add', expectedElem: 'wood' },
      ];
      for (const tc of trapCases) {
        trapSpy.mockClear();
        cueSpy.mockClear();
        waitSpy.mockClear();
        scene.trapBurst = null;
        scene.triggerFeedbackForStep(
          {
            ...base,
            trapMode: true,
            phase: 'explore',
            lastEvents: [
              { type: 'waited', tick: 7 },
              {
                type: 'trap_triggered',
                trapId: `tr_${tc.kind}`,
                kind: tc.kind,
                pos: { x: 3, y: 2 },
                actorUid: 'a0',
                damage: 6,
                chargeGained: 0,
                hostilityDelta: 0,
              },
            ],
          },
          vm,
          null,
        );
        expect(trapSpy).toHaveBeenCalledTimes(1);
        expect(trapSpy).toHaveBeenCalledWith({ kind: tc.kind });
        expect(cueSpy).toHaveBeenCalledWith(tc.expectedCue, { element: tc.expectedElem });
        expect(waitSpy).not.toHaveBeenCalled();
        expect(scene.trapBurst).toMatchObject({ kind: tc.kind });
      }

      // 3. Legacy partial stub without playTrapTriggerSfx falls back cleanly to playCue; empty {} stub never throws
      const legacyCueSpy = vi.fn().mockReturnValue(true);
      scene.audio = { playCue: legacyCueSpy } as unknown as NightcodexAudio;
      scene.triggerFeedbackForStep(
        {
          ...base,
          trapMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'trap_triggered',
              trapId: 'tr_legacy',
              kind: 'ember_vent',
              pos: { x: 2, y: 3 },
              actorUid: 'a0',
              damage: 4,
              chargeGained: 0,
              hostilityDelta: 0,
            },
          ],
        },
        vm,
        null,
      );
      expect(legacyCueSpy).toHaveBeenCalledWith('hit-light', { element: 'fire' });

      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...base,
            trapMode: true,
            phase: 'explore',
            lastEvents: [
              {
                type: 'trap_triggered',
                trapId: 'tr_empty',
                kind: 'corrode_snare',
                pos: { x: 2, y: 3 },
                actorUid: 'a0',
                damage: 4,
                chargeGained: 0,
                hostilityDelta: 0,
              },
            ],
          },
          vm,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('routes sanctuary_entered, sanctuary_resolved (kindle/meditate/leave), vault_entered, altar_entered, and altar_resolved (blood pact + reward dedupe) cleanly with mode gates and stub fallbacks', () => {
    const scene = createBootedScene();
    try {
      const ritualSpy = vi.spyOn(scene.audio, 'playLandmarkRitualSfx').mockReturnValue(true);
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const base = makeBaseRun(13002);
      const vm = makeExploreVm(scene);
      const firstRelic = CONTENT_PACK.relics[0]!;

      // 1. Mode gates OFF -> zero calls
      scene.triggerFeedbackForStep(
        {
          ...base,
          sanctuaryMode: false,
          vaultMode: false,
          altarMode: false,
          phase: 'explore',
          lastEvents: [
            { type: 'sanctuary_entered', sanctuaryId: 's0', pos: { x: 1, y: 1 } },
            { type: 'sanctuary_resolved', sanctuaryId: 's0', choice: 'kindle', hostilityDelta: 0 },
            { type: 'vault_entered', vaultId: 'v0', pos: { x: 2, y: 1 }, alertRadius: 4 },
            { type: 'altar_entered', altarId: 'a0', kind: 'vitality_pact', pos: { x: 3, y: 1 }, hpCostPct: 20 },
            {
              type: 'altar_resolved',
              altarId: 'a0',
              kind: 'vitality_pact',
              choice: 'offer',
              hpSacrificed: 10,
              effect: 'vitality_boost',
            },
          ],
        },
        vm,
        null,
      );
      expect(ritualSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // 2. sanctuary_entered -> sanctuary_enter (no redundant ui-click when playLandmarkRitualSfx exists)
      ritualSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          sanctuaryMode: true,
          phase: 'explore',
          lastEvents: [{ type: 'sanctuary_entered', sanctuaryId: 's1', pos: { x: 1, y: 1 } }],
        },
        vm,
        null,
      );
      expect(ritualSpy).toHaveBeenCalledTimes(1);
      expect(ritualSpy).toHaveBeenCalledWith({ kind: 'sanctuary_enter' });
      expect(cueSpy).not.toHaveBeenCalled();

      // 3. sanctuary_resolved: kindle -> sanctuary_kindle; meditate -> sanctuary_meditate; leave -> quiet (no double-fire)
      for (const [choice, expectedKind] of [
        ['kindle', 'sanctuary_kindle'],
        ['meditate', 'sanctuary_meditate'],
      ] as const) {
        ritualSpy.mockClear();
        cueSpy.mockClear();
        scene.triggerFeedbackForStep(
          {
            ...base,
            sanctuaryMode: true,
            phase: 'explore',
            lastEvents: [
              { type: 'sanctuary_resolved', sanctuaryId: 's1', choice, hostilityDelta: 0 },
            ],
          },
          vm,
          null,
        );
        expect(ritualSpy).toHaveBeenCalledTimes(1);
        expect(ritualSpy).toHaveBeenCalledWith({ kind: expectedKind });
        expect(cueSpy).not.toHaveBeenCalled();
      }

      ritualSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          sanctuaryMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'sanctuary_resolved', sanctuaryId: 's1', choice: 'leave', hostilityDelta: 0 },
          ],
        },
        vm,
        null,
      );
      expect(ritualSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // 4. vault_entered -> vault_enter (no redundant ui-click when playLandmarkRitualSfx exists)
      ritualSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          vaultMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'vault_entered', vaultId: 'v1', pos: { x: 2, y: 1 }, alertRadius: 5 },
          ],
        },
        vm,
        null,
      );
      expect(ritualSpy).toHaveBeenCalledTimes(1);
      expect(ritualSpy).toHaveBeenCalledWith({ kind: 'vault_enter' });
      expect(cueSpy).not.toHaveBeenCalled();

      // 5. altar_entered -> altar_enter AND locked ui-click focus (r52 parity)
      ritualSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          altarMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'altar_entered',
              altarId: 'a1',
              kind: 'charge_pact',
              pos: { x: 3, y: 1 },
              hpCostPct: 20,
            },
          ],
        },
        vm,
        null,
      );
      expect(ritualSpy).toHaveBeenCalledTimes(1);
      expect(ritualSpy).toHaveBeenCalledWith({ kind: 'altar_enter' });
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 6. altar_resolved blood pact (hpSacrificed > 0) + battle_reward_offered dedupe ->
      //    fires altar_blood_pact + unlock-chime ONCE + altarBurst
      ritualSpy.mockClear();
      cueSpy.mockClear();
      scene.altarBurst = null;
      scene.triggerFeedbackForStep(
        {
          ...base,
          altarMode: true,
          battleRewardMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'altar_resolved',
              altarId: 'a1',
              kind: 'charge_pact',
              choice: 'offer',
              hpSacrificed: 12,
              effect: 'charge_and_relic',
              relicId: firstRelic.id,
            },
            {
              type: 'battle_reward_offered',
              encounterId: 'e_dedupe',
              source: 'elite',
              relicIds: [firstRelic.id],
            },
          ],
        },
        vm,
        null,
      );
      expect(ritualSpy).toHaveBeenCalledTimes(1);
      expect(ritualSpy).toHaveBeenCalledWith({ kind: 'altar_blood_pact' });
      expect(cueSpy.mock.calls.filter(([c]) => c === 'unlock-chime')).toHaveLength(1);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.altarBurst).not.toBeNull();

      // 7. altar_resolved leave -> ui-click focus only (NO altar_blood_pact, NO unlock-chime)
      ritualSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          altarMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'altar_resolved',
              altarId: 'a1',
              kind: 'charge_pact',
              choice: 'leave',
              hpSacrificed: 0,
              effect: 'left',
            },
          ],
        },
        vm,
        null,
      );
      expect(ritualSpy).not.toHaveBeenCalled();
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(cueSpy).not.toHaveBeenCalledWith('unlock-chime');

      // 8. Legacy partial stub (no playLandmarkRitualSfx) falls back cleanly for sanctuary/vault/altar; empty {} never throws
      const legacyCueSpy = vi.fn().mockReturnValue(true);
      scene.audio = { playCue: legacyCueSpy } as unknown as NightcodexAudio;
      scene.triggerFeedbackForStep(
        {
          ...base,
          sanctuaryMode: true,
          vaultMode: true,
          altarMode: true,
          phase: 'explore',
          lastEvents: [
            { type: 'sanctuary_entered', sanctuaryId: 's2', pos: { x: 1, y: 1 } },
            { type: 'sanctuary_resolved', sanctuaryId: 's2', choice: 'kindle', hostilityDelta: 0 },
            { type: 'sanctuary_resolved', sanctuaryId: 's3', choice: 'meditate', hostilityDelta: -15 },
            { type: 'vault_entered', vaultId: 'v2', pos: { x: 2, y: 1 }, alertRadius: 4 },
            { type: 'altar_entered', altarId: 'a2', kind: 'vitality_pact', pos: { x: 3, y: 1 }, hpCostPct: 20 },
          ],
        },
        vm,
        null,
      );
      expect(
        legacyCueSpy.mock.calls.filter(
          ([cue, opts]) =>
            cue === 'ui-click' && (opts as { variant?: string } | undefined)?.variant === 'confirm',
        ),
      ).toHaveLength(2);
      expect(
        legacyCueSpy.mock.calls.filter(
          ([cue, opts]) =>
            cue === 'ui-click' && (opts as { variant?: string } | undefined)?.variant === 'focus',
        ),
      ).toHaveLength(1);
      expect(legacyCueSpy.mock.calls.filter(([cue]) => cue === 'heal')).toHaveLength(2);

      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...base,
            sanctuaryMode: true,
            vaultMode: true,
            altarMode: true,
            phase: 'explore',
            lastEvents: [
              { type: 'sanctuary_entered', sanctuaryId: 's4', pos: { x: 1, y: 1 } },
              { type: 'sanctuary_resolved', sanctuaryId: 's4', choice: 'kindle', hostilityDelta: 0 },
              { type: 'vault_entered', vaultId: 'v4', pos: { x: 2, y: 1 }, alertRadius: 4 },
              { type: 'altar_entered', altarId: 'a4', kind: 'vitality_pact', pos: { x: 3, y: 1 }, hpCostPct: 20 },
              {
                type: 'altar_resolved',
                altarId: 'a4',
                kind: 'vitality_pact',
                choice: 'offer',
                hpSacrificed: 8,
                effect: 'vitality_boost',
              },
            ],
          },
          vm,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R100-Play-1 + 2F Stele Brazier — ExploreScene fled, lore_vault & brazier audio
// =============================================================================

describe('R100-Play-1 + 2F Stele Brazier — ExploreScene fled, lore_vault & stele_brazier_ignited audio wiring', () => {
  it('layers playEvadeWhooshSfx (using active party member element) alongside locked unit-swap focus on successful flee, keeps failed flee on rejected thud only, and survives partial/empty stubs', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const evadeSpy = vi.spyOn(scene.audio, 'playEvadeWhooshSfx').mockReturnValue(true);
      const thudSpy = vi.spyOn(scene.audio, 'playBlockedThudSfx').mockReturnValue(true);
      const base = makeBaseRun(7101);
      const vm = makeExploreVm(scene);

      // 1. Successful flee with activeIndex=1 resolves member[1].element
      const activeIdx = base.party.members.length > 1 ? 1 : 0;
      const expectedEl = base.party.members[activeIdx]?.element;
      scene.triggerFeedbackForStep(
        {
          ...base,
          party: { ...base.party, activeIndex: activeIdx },
          phase: 'explore',
          lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 4 }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { variant: 'focus' });
      expect(evadeSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledWith({ element: expectedEl });
      expect(thudSpy).not.toHaveBeenCalled();

      // 2. Successful flee with empty/missing party members falls back to bare playEvadeWhooshSfx()
      cueSpy.mockClear();
      evadeSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          party: { ...base.party, activeIndex: 0, members: [] },
          phase: 'explore',
          lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 2 }],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { variant: 'focus' });
      expect(evadeSpy).toHaveBeenCalledTimes(1);
      expect(evadeSpy).toHaveBeenCalledWith();

      // 3. Failed flee -> rejected thud ONLY (no unit-swap, no evade whoosh)
      cueSpy.mockClear();
      evadeSpy.mockClear();
      thudSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          phase: 'battle',
          lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
        },
        vm,
        null,
      );
      expect(thudSpy).toHaveBeenCalledTimes(1);
      expect(thudSpy).toHaveBeenCalledWith({ kind: 'rejected' });
      expect(cueSpy).not.toHaveBeenCalled();
      expect(evadeSpy).not.toHaveBeenCalled();

      // 4. Empty {} audio stub never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...base,
            phase: 'explore',
            lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 4 }],
          },
          vm,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('layers playLoreVaultChimeSfx on secret_room_claimed lore_vault (preserving locked relic/heal/confirm cues), excludes non-lore secret rooms, respects secretRoomMode & mute, and survives partial/empty stubs', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const loreSpy = vi.spyOn(scene.audio, 'playLoreVaultChimeSfx').mockReturnValue(true);
      const base = makeBaseRun(7102);
      const vm = makeExploreVm(scene);
      const firstRelic = CONTENT_PACK.relics[0]!;

      // 1. lore_vault without relicId/healAmount -> locked ui-click confirm + playLoreVaultChimeSfx()
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_lore_1',
              kind: 'lore_vault',
              pos: { x: 4, y: 2 },
              hostilityDelta: -10,
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
      expect(loreSpy).toHaveBeenCalledTimes(1);

      // 2. lore_vault with relicId -> locked unlock-chime + playLoreVaultChimeSfx()
      cueSpy.mockClear();
      loreSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_lore_2',
              kind: 'lore_vault',
              pos: { x: 4, y: 2 },
              relicId: firstRelic.id,
              hostilityDelta: -10,
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(loreSpy).toHaveBeenCalledTimes(1);

      // 3. lore_vault with healAmount > 0 -> locked heal + playLoreVaultChimeSfx()
      cueSpy.mockClear();
      loreSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_lore_3',
              kind: 'lore_vault',
              pos: { x: 4, y: 2 },
              healAmount: 18,
            },
          ],
        },
        vm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('heal');
      expect(loreSpy).toHaveBeenCalledTimes(1);

      // 4. Non-lore secret rooms (relic_cache & shrine_alcove) MUST NOT call playLoreVaultChimeSfx
      cueSpy.mockClear();
      loreSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_rc',
              kind: 'relic_cache',
              pos: { x: 5, y: 2 },
              relicId: firstRelic.id,
            },
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_sa',
              kind: 'shrine_alcove',
              pos: { x: 6, y: 2 },
              healAmount: 0,
            },
          ],
        },
        vm,
        null,
      );
      expect(loreSpy).not.toHaveBeenCalled();
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      // 5. Mode gate & mute gate suppress playLoreVaultChimeSfx
      cueSpy.mockClear();
      loreSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: false,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_off',
              kind: 'lore_vault',
              pos: { x: 4, y: 2 },
            },
          ],
        },
        vm,
        null,
      );
      expect(loreSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      scene.audio.setMuted(true);
      scene.triggerFeedbackForStep(
        {
          ...base,
          secretRoomMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_muted',
              kind: 'lore_vault',
              pos: { x: 4, y: 2 },
            },
          ],
        },
        vm,
        null,
      );
      expect(loreSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // 6. Empty {} audio stub never throws
      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...base,
            secretRoomMode: true,
            phase: 'explore',
            lastEvents: [
              {
                type: 'secret_room_claimed',
                secretRoomId: 'sec_empty',
                kind: 'lore_vault',
                pos: { x: 4, y: 2 },
              },
            ],
          },
          vm,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });

  it('routes stele_brazier_ignited (2F) to playSteleBrazierIgniteSfx({ alertedEnemies }) under floorThemeMode, preserves unlock-chime dedupe, falls back on partial stubs, and suppresses when floorThemeMode is off', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockReturnValue(true);
      const brazierSpy = vi.spyOn(scene.audio, 'playSteleBrazierIgniteSfx').mockReturnValue(true);
      const waitSpy = vi.spyOn(scene.audio, 'playWaitSettleSfx').mockReturnValue(true);
      const base = makeBaseRun(7103);
      const vm = makeExploreVm(scene);

      // 1. Quiet ignition (alertedEncounterIds: []) -> playSteleBrazierIgniteSfx({ alertedEnemies: false }), no unlock-chime, suppresses wait settle
      scene.triggerFeedbackForStep(
        {
          ...base,
          floorThemeMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'stele_brazier_ignited',
              brazierId: 'brazier_0',
              pos: { x: 3, y: 3 },
              lightRadius: 4,
              durationTurns: 6,
              alertedEncounterIds: [],
              floorTurn: 2,
            },
            { type: 'waited', tick: 2 },
          ],
        },
        vm,
        null,
      );
      expect(brazierSpy).toHaveBeenCalledTimes(1);
      expect(brazierSpy).toHaveBeenCalledWith({ alertedEnemies: false });
      expect(cueSpy).not.toHaveBeenCalledWith('unlock-chime');
      expect(waitSpy).not.toHaveBeenCalled();

      // 2. Alerted ignition (alertedEncounterIds: ['enc_1']) -> playSteleBrazierIgniteSfx({ alertedEnemies: true })
      brazierSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          floorThemeMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'stele_brazier_ignited',
              brazierId: 'brazier_1',
              pos: { x: 4, y: 3 },
              lightRadius: 4,
              durationTurns: 6,
              alertedEncounterIds: ['enc_1'],
              floorTurn: 3,
            },
          ],
        },
        vm,
        null,
      );
      expect(brazierSpy).toHaveBeenCalledTimes(1);
      expect(brazierSpy).toHaveBeenCalledWith({ alertedEnemies: true });
      expect(cueSpy).not.toHaveBeenCalledWith('unlock-chime');

      // 3. Mode gate: floorThemeMode: false -> zero audio
      brazierSpy.mockClear();
      cueSpy.mockClear();
      scene.triggerFeedbackForStep(
        {
          ...base,
          floorThemeMode: false,
          phase: 'explore',
          lastEvents: [
            {
              type: 'stele_brazier_ignited',
              brazierId: 'brazier_off',
              pos: { x: 4, y: 3 },
              lightRadius: 4,
              durationTurns: 6,
              alertedEncounterIds: ['enc_1'],
              floorTurn: 4,
            },
          ],
        },
        vm,
        null,
      );
      expect(brazierSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // 4. Legacy partial stub (only playCue) falls back to unlock-chime; empty {} never throws
      const legacyCueSpy = vi.fn().mockReturnValue(true);
      scene.audio = { playCue: legacyCueSpy } as unknown as NightcodexAudio;
      scene.triggerFeedbackForStep(
        {
          ...base,
          floorThemeMode: true,
          phase: 'explore',
          lastEvents: [
            {
              type: 'stele_brazier_ignited',
              brazierId: 'brazier_stub',
              pos: { x: 4, y: 3 },
              lightRadius: 4,
              durationTurns: 6,
              alertedEncounterIds: [],
              floorTurn: 5,
            },
          ],
        },
        vm,
        null,
      );
      expect(legacyCueSpy).toHaveBeenCalledWith('unlock-chime');

      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...base,
            floorThemeMode: true,
            phase: 'explore',
            lastEvents: [
              {
                type: 'stele_brazier_ignited',
                brazierId: 'brazier_empty',
                pos: { x: 4, y: 3 },
                lightRadius: 4,
                durationTurns: 6,
                alertedEncounterIds: ['enc_2'],
                floorTurn: 6,
              },
            ],
          },
          vm,
          null,
        );
      }).not.toThrow();
    } finally {
      scene.dispose();
    }
  });
});
