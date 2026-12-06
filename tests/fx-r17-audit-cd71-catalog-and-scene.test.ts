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
import { findForbiddenTerm } from '../src/data/index';
import type { BossStageDirector } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import {
  buildSkillVfxCatalog,
  classifySkillVfxProfile,
} from '../src/render/fxSkillCatalog';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  type RunState,
  type SimEvent,
  type SkillDef,
  type TrapKind,
} from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM / MatchMedia Harness for ExploreScene
// =============================================================================

function createMinimalCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    setTransform: noop,
    resetTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    drawImage: noop,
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
    clip: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    setLineDash: noop,
    measureText: (text: string) => ({ width: text.length * 8 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  } as unknown as CanvasRenderingContext2D;
}

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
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
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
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
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public getContext(): CanvasRenderingContext2D {
    return createMinimalCtx();
  }
}

interface BurstState {
  x: number;
  y: number;
  elapsedSec: number;
  durationSec: number;
}

interface TrapBurstState extends BurstState {
  kind: TrapKind;
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  audio: NightcodexAudio;
  bossStageDirector: BossStageDirector;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  shrineBurst: BurstState | null;
  trapBurst: TrapBurstState | null;
  tideSurgeBurst: BurstState | null;
  altarBurst: BurstState | null;
  secretRevealBurst: BurstState | null;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  pendingBossCeremonies: Array<{ remainingSec: number; run: () => void }>;
  toggleMotionMode(): void;
  syncMotionStimulusMode(): void;
  updatePresentationState(
    input: unknown,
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

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledEnv {
  readonly host: FakeDomElement;
  readonly triggerOsReducedMotion: (matches: boolean) => void;
  readonly restore: () => void;
}

let activeEnv: InstalledEnv | null = null;

function installEnv(options?: { readonly osReducedMotion?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  let osReduced = Boolean(options?.osReducedMotion);
  const mediaListeners = new Set<(ev: { readonly matches: boolean }) => void>();
  const host = new FakeDomElement('div');
  const fakeDoc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeDomElement('body'),
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=20261205' },
    localStorage: storage,
    matchMedia: (q: string) => {
      const isReducedQuery = q.includes('prefers-reduced-motion: reduce');
      return {
        get matches() {
          return isReducedQuery && osReduced;
        },
        media: q,
        addEventListener: (_type: string, fn: (ev: { readonly matches: boolean }) => void) => {
          if (isReducedQuery) mediaListeners.add(fn);
        },
        removeEventListener: (_type: string, fn: (ev: { readonly matches: boolean }) => void) => {
          mediaListeners.delete(fn);
        },
      };
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const setG = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeDomElement);
  setG('Element', FakeDomElement);
  setG('HTMLElement', FakeDomElement);
  setG('HTMLButtonElement', FakeDomElement);
  setG('HTMLCanvasElement', FakeDomElement);
  setG('document', fakeDoc);
  setG('window', fakeWin);
  setG('localStorage', storage);

  const env: InstalledEnv = {
    host,
    triggerOsReducedMotion: (matches: boolean) => {
      osReduced = matches;
      for (const fn of mediaListeners) {
        fn({ matches });
      }
    },
    restore: () => {
      for (const k of DOM_KEYS) {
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

function createBootedScene(options?: { readonly osReducedMotion?: boolean }): {
  readonly scene: SceneInternals;
  readonly env: InstalledEnv;
} {
  const env = installEnv(options);
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return { scene, env };
}

function makeUnit(overrides?: Partial<UnitView>): UnitView {
  return {
    instanceId: 'a0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 80,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    spd: 12,
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBossBattleView(recentEvents: readonly BattleEventView[]): BattleView {
  return {
    turn: 4,
    isBoss: true,
    allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front' })],
    foes: [
      makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isBoss: true,
        isActive: true,
        hp: 20,
        maxHp: 140,
      }),
      makeUnit({
        instanceId: 'f1',
        speciesId: 'corrode_moss',
        name: '腐苔兽',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'back',
        isBoss: false,
        isActive: false,
        hp: 10,
        maxHp: 60,
      }),
    ],
    activeSkills: [],
    binding: {
      targetInstanceId: 'f0',
      targetSpeciesId: 'corrode_abyss',
      targetName: '渊蚀兽',
      chancePct: 80,
      breakdown: {
        basePct: 50,
        weaknessBonusPct: 30,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: null,
      conditionMet: true,
    },
    recentEvents,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [cd71-2][P1] fxSkillCatalog — Stop Over-Promoting Routine/Support/Passive
// =============================================================================

describe('[cd71-2][P1] fxSkillCatalog tier calibration without over-promotion', () => {
  it('caps all non-active passives at light (including on_enter strip_shield ember_quench)', () => {
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);

    // Real on_enter strip_shield passive ember_quench MUST stay light
    expect(catalog.get('ember_quench')?.tier).toBe('light');

    // Every non-active passive skill in CONTENT_PACK MUST be capped at light
    const nonActiveSkills = CONTENT_PACK.skills.filter((s) => s.trigger !== 'active');
    expect(nonActiveSkills.length).toBeGreaterThan(10);
    for (const passive of nonActiveSkills) {
      expect(catalog.get(passive.id)?.tier, `passive ${passive.id} (${passive.trigger})`).toBe(
        'light',
      );
    }

    // Synthetic passive even with high power / detonate_status / charge cost stays light
    const syntheticPassive: SkillDef = {
      id: 'synth_passive_det',
      name: '被动试技',
      description: 'test',
      element: 'fire',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'strip_shield',
      power: 240,
      cost: { type: 'charge', amount: 2 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'ember',
          from: 'self',
          consumeAll: true,
          powerPerStack: 8,
          bonusEffect: 'damage',
        },
      ],
    };
    expect(classifySkillVfxProfile(syntheticPassive).tier).toBe('light');
  });

  it('keeps zero-cost routine [J] shield-chippers at light while preserving paid/high-power strip_shield and locked corrode_rend', () => {
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);

    for (const id of [
      'echo_surge',
      'seal_pillar_press',
      'seal_sear',
      'corrode_briar',
      'echo_clapper',
      'echo_anvil_tap',
      'ember_rake_coal',
    ] as const) {
      expect(catalog.get(id)?.tier, `zero-cost shield-chipper ${id}`).toBe('light');
    }

    // Locked single-blow heavy shield-cleave corrode_rend stays heavy
    expect(catalog.get('corrode_rend')?.tier).toBe('heavy');

    // Paid strip_shield skills remain heavy/ultimate
    expect(catalog.get('seal_clamp')?.tier).toBe('heavy');
    expect(catalog.get('seal_lock_bolt')?.tier).toBe('heavy');
    expect(catalog.get('corrode_dissolve')?.tier).toBe('ultimate');

    // Synthetic zero-cost strip_shield below 145 power stays light; >= 145 or paid promotes to heavy
    const baseStrip: SkillDef = {
      id: 'synth_strip',
      name: '剥盾试技',
      description: 'test',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 96,
      cost: { type: 'none', amount: 0 },
    };
    expect(classifySkillVfxProfile(baseStrip).tier).toBe('light');
    expect(classifySkillVfxProfile({ ...baseStrip, power: 145 }).tier).toBe('heavy');
    expect(
      classifySkillVfxProfile({ ...baseStrip, cost: { type: 'charge', amount: 1 } }).tier,
    ).toBe('heavy');
  });

  it('prevents non-damaging ally_all supports and charge:1/hp_pct AoEs from promoting to ultimate while preserving locked AoE ultimates', () => {
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);

    // All 8 paid ally_all party supports drop from ultimate -> heavy
    for (const id of [
      'echo_lullaby',
      'seal_scroll',
      'echo_chorus',
      'corrode_distill',
      'seal_rime_ward',
      'corrode_fen',
      'seal_charm_array',
      'echo_shell_hymn',
    ] as const) {
      expect(catalog.get(id)?.tier, `ally_all support ${id}`).toBe('heavy');
    }

    // Zero-cost non-damaging ally_all support stays light
    const freeSupport: SkillDef = {
      id: 'synth_free_ally_all',
      name: '群护试技',
      description: 'test',
      element: 'wood',
      trigger: 'active',
      target: 'ally_all',
      effect: 'heal',
      power: 0,
      cost: { type: 'none', amount: 0 },
    };
    expect(classifySkillVfxProfile(freeSupport).tier).toBe('light');

    // Charge-1 / hp_pct offensive AoEs under 160 power (without offensive detonate) land in heavy
    for (const id of [
      'seal_scorch',
      'corrode_ashfall',
      'corrode_collapse',
      'ember_incense_haze',
      'ember_sap',
    ] as const) {
      expect(catalog.get(id)?.tier, `mid-tier offensive AoE ${id}`).toBe('heavy');
    }

    // True offensive AoE ultimates stay ultimate (including locked corrode_miasma & synthetic cooldown AoE)
    expect(catalog.get('corrode_miasma')?.tier).toBe('ultimate');
    expect(catalog.get('corrode_sulfur')?.tier).toBe('ultimate');
    expect(catalog.get('seal_gavel')?.tier).toBe('ultimate');
    expect(
      classifySkillVfxProfile({
        id: 'synth_aoe_cd',
        name: '群攻冷却',
        description: 'test',
        element: 'water',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 80,
        cost: { type: 'cooldown', amount: 1 },
      }).tier,
    ).toBe('ultimate');
  });

  it('excludes shield-only detonate_status (bonusEffect: shield) from ultimate promotion while preserving damaging detonators', () => {
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);

    // Shield-only detonators drop from ultimate -> heavy while keeping isDetonate === true
    for (const id of [
      'corrode_siphon',
      'echo_wall',
      'ember_hearth_wall',
      'ember_char',
      'corrode_collapse',
      'seal_ridge',
      'echo_hollow',
    ] as const) {
      const profile = catalog.get(id);
      expect(profile?.isDetonate, `${id} keeps isDetonate flag`).toBe(true);
      expect(profile?.tier, `shield-only detonate ${id}`).toBe('heavy');
    }

    // Damaging / weakness detonators and charge-2 offensive detonators stay ultimate
    for (const id of [
      'seal_cinnabar',
      'corrode_bloom',
      'ember_pyre',
      'corrode_gall',
      'echo_shatter',
      'seal_gavel',
      'ember_crack',
    ] as const) {
      expect(catalog.get(id)?.tier, `damaging/offensive detonate ${id}`).toBe('ultimate');
    }
  });
});

// =============================================================================
// 2. [cd71-6][P2] ExploreScene Calm Burst Clamping & toggleMotionMode Audio Order
// =============================================================================

describe('[cd71-6][P2] ExploreScene explore burst calm-mode clamping and toggleMotionMode audio sync', () => {
  it('clamps active shrineBurst, trapBurst, and tideSurgeBurst durations to <= 0.24s when OS prefers-reduced-motion switches on mid-burst', () => {
    const { scene, env } = createBootedScene({ osReducedMotion: false });
    try {
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(false);

      // Seed active full-motion bursts
      scene.shrineBurst = { x: 3, y: 3, elapsedSec: 0.04, durationSec: 0.48 };
      scene.trapBurst = { x: 4, y: 3, kind: 'spike_plate', elapsedSec: 0.04, durationSec: 0.42 };
      scene.tideSurgeBurst = { x: 5, y: 3, elapsedSec: 0.04, durationSec: 0.46 };
      scene.altarBurst = { x: 6, y: 3, elapsedSec: 0.04, durationSec: 0.5 };
      scene.secretRevealBurst = { x: 7, y: 3, elapsedSec: 0.04, durationSec: 0.44 };

      // OS switches prefers-reduced-motion: reduce ON (reducedStimulus=true, reducedMotion=false)
      env.triggerOsReducedMotion(true);

      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.shrineBurst?.durationSec).toBeLessThanOrEqual(0.24);
      expect(scene.trapBurst?.durationSec).toBeLessThanOrEqual(0.24);
      expect(scene.tideSurgeBurst?.durationSec).toBeLessThanOrEqual(0.24);
      expect(scene.altarBurst?.durationSec).toBeLessThanOrEqual(0.24);
      expect(scene.secretRevealBurst?.durationSec).toBeLessThanOrEqual(0.22);
    } finally {
      scene.dispose();
    }
  });

  it('calls syncMotionStimulusMode() before playing ui-click confirm cue inside toggleMotionMode()', () => {
    const { scene } = createBootedScene({ osReducedMotion: false });
    try {
      const order: string[] = [];
      const audioReducedAtClick: boolean[] = [];

      const origSync = scene.syncMotionStimulusMode.bind(scene);
      const syncSpy = vi.spyOn(scene, 'syncMotionStimulusMode').mockImplementation(() => {
        order.push('sync');
        origSync();
      });
      const playCueSpy = vi
        .spyOn(scene.audio, 'playCue')
        .mockImplementation((cue: string, opts?: { readonly variant?: string }) => {
          if (cue === 'ui-click' && opts?.variant === 'confirm') {
            order.push('playCue');
            audioReducedAtClick.push(scene.audio.isReducedStimulus());
          }
          return true;
        });

      // Toggle 1: full -> reduced (click MUST observe reducedStimulus === true)
      scene.toggleMotionMode();
      expect(order).toEqual(['sync', 'playCue']);
      expect(audioReducedAtClick).toEqual([true]);
      expect(scene.reducedMotion).toBe(true);

      // Toggle 2: reduced -> full (click MUST observe reducedStimulus === false)
      order.length = 0;
      audioReducedAtClick.length = 0;
      scene.toggleMotionMode();
      expect(order).toEqual(['sync', 'playCue']);
      expect(audioReducedAtClick).toEqual([false]);
      expect(scene.reducedMotion).toBe(false);

      expect(syncSpy).toHaveBeenCalledTimes(2);
      expect(playCueSpy).toHaveBeenCalledTimes(2);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [cd71-9b][P2] Preserve boss_defeated Ceremony When hadPactSuccess === true
// =============================================================================

describe('[cd71-9b][P2] ExploreScene preserves delayed boss_defeated ceremony during pact-success outro', () => {
  it('extends battleOutroRemainingSec past bossDefeatCueDelayMs when hadPactSuccess is true so update() never wipes the pending boss_defeated ceremony', () => {
    const { scene } = createBootedScene({ osReducedMotion: false });
    try {
      // Reduced motion pact outro without bind_attempt starts at 0.46s.
      // Beat-3 escort hit lands at 420ms -> unit_fainted defeatDelayMs = 455ms (0.455s).
      // At 50ms frame step 10 (t = 500ms), an unextended 0.46s outro expires at line 4925 and calls
      // clearPendingBossCeremonies() BEFORE line 5242 can fire the 0.455s boss_defeated ceremony!
      scene.reducedMotion = true;
      scene.reducedStimulus = true;

      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');
      const runBase = createRun(20261205, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const closingBattle = makeBossBattleView([
        {
          id: 'sim_50_0',
          kind: 'hit',
          sourceId: 'f0',
          targetId: 'a0',
          value: 10,
          effectiveness: 'neutral',
          label: '10',
        },
        {
          id: 'sim_50_1',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'f1',
          value: 18,
          effectiveness: 'neutral',
          label: '18',
        },
        {
          id: 'sim_50_2',
          kind: 'hit',
          sourceId: 'f1',
          targetId: 'a0',
          value: 8,
          effectiveness: 'neutral',
          label: '8',
        },
        {
          id: 'sim_50_3',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'f1',
          value: 24,
          effectiveness: 'advantage',
          label: '24',
        },
        {
          id: 'sim_50_4',
          kind: 'bind_success',
          sourceId: null,
          targetId: null,
          value: null,
          effectiveness: null,
          label: '结契成功',
        },
      ]);

      const lastEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'corrode_spore',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f1',
          skillId: 'echo_bell',
          damage: 18,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f1',
          targetUid: 'a0',
          skillId: 'corrode_spore',
          damage: 8,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f1',
          skillId: 'echo_bell',
          damage: 24,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'unit_fainted',
          uid: 'f1',
          side: 'enemy',
        },
        {
          type: 'pact_resolved',
          speciesId: 'corrode_abyss',
          succeeded: true,
          chanceBp: 8000,
          enraged: false,
        },
        {
          type: 'boss_defeated',
          bossUid: 'f0',
          archetypeId: 'f3_abyss',
          floor: 3,
          finalPhase: 2,
          outcome: 'pacted',
          partyHealAmount: 20,
          relicRewardGranted: false,
        },
      ];

      const prevBattleRun: RunState = { ...runBase, tick: 49, phase: 'battle', battle: null };
      const postPactRun: RunState = {
        ...runBase,
        tick: 50,
        phase: 'explore',
        battle: null,
        lastEvents,
      };

      scene.updatePresentationState({ type: 'attempt_pact' }, prevBattleRun, postPactRun, closingBattle);
      // Sanity check: before triggerFeedbackForStep, reduced-motion pact outro without bind_attempt is 0.46s
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.46, 4);

      scene.triggerFeedbackForStep(
        postPactRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        closingBattle,
      );

      // Pending boss_defeated ceremony is scheduled at 0.455s -> outro MUST be extended to >= 0.875s!
      expect(scene.pendingBossCeremonies.length).toBe(1);
      const scheduledDelaySec = scene.pendingBossCeremonies[0]!.remainingSec;
      expect(scheduledDelaySec).toBeCloseTo(0.455, 3);
      expect(scene.battleOutroRemainingSec).toBeGreaterThanOrEqual(scheduledDelaySec + 0.42 - 1e-4);

      // Step frame-by-frame (50ms) across 0.55s: ceremony MUST fire cleanly at 500ms and NOT be wiped at 0.46s!
      for (let i = 1; i <= 11; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(scene.pendingBossCeremonies.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Hard Code-Quality & Redline Checks on Owned Files
// =============================================================================

describe('R17 audit redlines on modified files', () => {
  it('keeps fxSkillCatalog.ts free of any/ts-ignore/eslint-disable/Math.random and forbidden terms', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/fxSkillCatalog.ts'), 'utf8');
    expect(src).not.toMatch(/(?::\s*any\b|\bas\s+any\b|<any>)/);
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toContain('Math.random');
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
