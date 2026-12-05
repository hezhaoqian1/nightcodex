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

import { NightcodexAudio } from '../src/audio/synth';
import type { ElementId } from '../src/render/palette';
import { CONTENT_PACK } from '../src/data/content-pack';
import type { BossStageHudView } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & ExploreScene Harness (strict TS, zero `any`)
// =============================================================================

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
  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  currentVm: UiViewModel;
  audio: NightcodexAudio;
  reducedMotion: boolean;
  reducedStimulus: boolean;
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

let activeRestoreEnv: (() => void) | null = null;

function installEnv(): FakeDomElement {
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
    matchMedia: (q: string) => ({
      matches: false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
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

  activeRestoreEnv = () => {
    for (const k of DOM_KEYS) {
      const desc = saved.get(k);
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, k);
      } else {
        Object.defineProperty(globalThis, k, desc);
      }
    }
  };
  return host;
}

function createBootedScene(): SceneInternals {
  const host = installEnv();
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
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

function makeBossStage(overrides?: Partial<BossStageHudView>): BossStageHudView {
  return {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉',
    clan: 'ember',
    element: 'metal',
    hp: 120,
    maxHp: 200,
    shield: 12,
    phase: 1,
    maxPhases: 3,
    phaseTitle: '古炉初燃',
    phaseThresholdsBp: [6500, 3000],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 30,
    statuses: [],
    charge: null,
    intentSummary: null,
    ...overrides,
  };
}

function makeBossBattleView(overrides?: Partial<BattleView>): BattleView {
  return {
    turn: 2,
    isBoss: true,
    allies: [
      makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true }),
      makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
      }),
    ],
    foes: [
      makeUnit({
        instanceId: 'boss_0',
        speciesId: 'ember_brazier',
        name: '炉烬兽',
        clan: 'ember',
        element: 'metal',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 120,
        maxHp: 200,
        shield: 12,
      }),
    ],
    activeSkills: [],
    binding: null,
    recentEvents: [],
    bossStage: makeBossStage(),
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeRestoreEnv?.();
  activeRestoreEnv = null;
});

// =============================================================================
// R14 Track A — 1. boss_ultimate_unleashed AoE sweep acoustic flag (`isAoe`)
// =============================================================================

describe('R14 Track A [1]: boss_ultimate_unleashed forwards isAoe: true strictly for all-row ultimates', () => {
  it('passes isAoe: true for brazier_cataclysm (P1/P2/P3) and abyss_deluge while preserving tier, element, shield flags, and delaySec', () => {
    const scene = createBootedScene();
    try {
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = createRun(1401, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      // (a) Floor 5 brazier_cataclysm P2 (fire, piercesShield, targetRow: 'all') on Beat 1
      const brazierPrev = makeBossBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', shield: 14 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false, shield: 10 }),
        ],
        bossStage: makeBossStage({
          archetypeId: 'f5_warden_brazier',
          element: 'fire',
          phase: 2,
          charge: {
            ultimateId: 'brazier_cataclysm',
            ultimateName: '熔炉倾覆',
            element: 'fire',
            remainingTurns: 1,
            interruptLabel: '水克/虚弱',
            targetSummary: '我方全体',
            targetRow: 'all',
            pierceShield: true,
          },
        }),
      });
      const brazierNext = makeBossBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', hp: 48, shield: 14 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false, hp: 52, shield: 10 }),
        ],
        recentEvents: [
          { id: 'sim_10_0', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_10_1', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 32, effectiveness: 'neutral', label: '32' },
          { id: 'sim_10_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 28, effectiveness: 'neutral', label: '28' },
        ],
      });
      const brazierEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'brazier_cataclysm', damage: 32, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'brazier_cataclysm', damage: 28, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'brazier_cataclysm',
          element: 'fire',
          totalDamage: 60,
          targetsHit: 2,
          phase: 2,
          targetRow: 'all',
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 10, phase: 'battle', lastEvents: brazierEvents },
        { ...scene.currentVm, phase: 'battle', battle: brazierNext },
        brazierPrev,
      );

      const brazierUltCall = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(brazierUltCall?.[0]).toEqual({
        element: 'fire',
        tier: 'ultimate',
        isAoe: true,
        piercesShield: true,
        delaySec: 0.2,
      });

      // (b) Floor 3 abyss_deluge (water, default targetRow -> 'all')
      elemSfxSpy.mockClear();
      const abyssBattle = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'corrode_abyss',
            name: '渊蚀兽',
            clan: 'corrode',
            element: 'water',
            side: 'foe',
            row: 'front',
            isBoss: true,
          }),
        ],
        bossStage: makeBossStage({
          archetypeId: 'f3_abyss',
          bossName: '渊蚀兽',
          bossTitle: '渊蚀守坛',
          clan: 'corrode',
          element: 'water',
          phase: 1,
          maxPhases: 2,
        }),
        recentEvents: [
          { id: 'sim_11_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 26, effectiveness: 'neutral', label: '26' },
          { id: 'sim_11_1', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 24, effectiveness: 'neutral', label: '24' },
        ],
      });
      const abyssEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 26, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'abyss_deluge', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 50,
          targetsHit: 2,
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 11, phase: 'battle', lastEvents: abyssEvents },
        { ...scene.currentVm, phase: 'battle', battle: abyssBattle },
        abyssBattle,
      );

      const abyssUltCall = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(abyssUltCall?.[0]).toEqual({
        element: 'water',
        tier: 'ultimate',
        isAoe: true,
      });
    } finally {
      scene.dispose();
    }
  });

  it('omits isAoe for f3_fume Phase 1 back-row targeted fume_blight and enables isAoe: true in Phase 2 all-row fume_blight', () => {
    const scene = createBootedScene();
    try {
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = createRun(1402, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const fumeP1Prev = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'corrode_fume',
            name: '瘴蚀兽',
            clan: 'corrode',
            element: 'fire',
            side: 'foe',
            row: 'front',
            isBoss: true,
          }),
        ],
        bossStage: makeBossStage({
          archetypeId: 'f3_fume',
          bossName: '瘴蚀兽',
          bossTitle: '赤瘴荆坛',
          clan: 'corrode',
          element: 'fire',
          phase: 1,
          maxPhases: 2,
          charge: {
            ultimateId: 'fume_blight',
            ultimateName: '赤瘴狙阵',
            element: 'wood',
            remainingTurns: 1,
            interruptLabel: '清护卫/虚弱>=2',
            targetSummary: '我方后排',
            targetRow: 'back',
          },
        }),
      });
      const fumeP1Next = makeBossBattleView({
        ...fumeP1Prev,
        recentEvents: [
          { id: 'sim_12_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 26, effectiveness: 'neutral', label: '26' },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 12,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'fume_blight', damage: 26, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'boss_0',
              ultimateId: 'fume_blight',
              element: 'wood',
              totalDamage: 26,
              targetsHit: 1,
              phase: 1,
              targetRow: 'back',
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: fumeP1Next },
        fumeP1Prev,
      );

      const fumeP1Call = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(fumeP1Call).toBeDefined();
      expect(fumeP1Call?.[0]).toEqual({
        element: 'wood',
        tier: 'ultimate',
      });
      expect('isAoe' in (fumeP1Call?.[0] ?? {})).toBe(false);

      // Phase 2 fume_blight targets 'all' -> MUST include isAoe: true
      elemSfxSpy.mockClear();
      const fumeP2Prev = makeBossBattleView({
        ...fumeP1Prev,
        bossStage: makeBossStage({
          archetypeId: 'f3_fume',
          bossName: '瘴蚀兽',
          bossTitle: '赤瘴荆坛',
          clan: 'corrode',
          element: 'fire',
          phase: 2,
          maxPhases: 2,
          charge: {
            ultimateId: 'fume_blight',
            ultimateName: '焦瘴覆阵',
            element: 'fire',
            remainingTurns: 1,
            interruptLabel: '清护卫/虚弱>=2',
            targetSummary: '我方全体',
            targetRow: 'all',
          },
        }),
      });
      const fumeP2Next = makeBossBattleView({
        ...fumeP2Prev,
        recentEvents: [
          { id: 'sim_13_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 24, effectiveness: 'neutral', label: '24' },
          { id: 'sim_13_1', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 24, effectiveness: 'neutral', label: '24' },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 13,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'fume_blight', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'fume_blight', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            {
              type: 'boss_ultimate_unleashed',
              bossUid: 'boss_0',
              ultimateId: 'fume_blight',
              element: 'fire',
              totalDamage: 48,
              targetsHit: 2,
              phase: 2,
              targetRow: 'all',
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: fumeP2Next },
        fumeP2Prev,
      );

      const fumeP2Call = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(fumeP2Call?.[0]).toEqual({
        element: 'fire',
        tier: 'ultimate',
        isAoe: true,
      });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R14 Track A — 2. boss_summoned elemental `unit-swap` cue wiring
// =============================================================================

describe('R14 Track A [2]: boss_summoned forwards summoned species WuXing element to unit-swap cue', () => {
  it('forwards element: fire for ember_brazier -> ember_candle and element: wood for f3_fume -> corrode_moss while clamping delaySec <= 0.85', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(1403, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      // (a) Beat-0 summon: ember_brazier summons ember_candle (fire) -> element: 'fire', no delaySec
      const brazierBeat0 = makeBossBattleView({ recentEvents: [] });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 20,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_candle_1',
              speciesId: 'ember_candle',
              row: 'back',
              scaleBp: 5400,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: brazierBeat0 },
        brazierBeat0,
      );

      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { element: 'fire' });

      // (b) Beat-1 delayed summon: f3_fume summons corrode_moss (wood) at 200ms -> { element: 'wood', delaySec: 0.2 }
      cueSpy.mockClear();
      const fumeBeat1 = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'corrode_fume',
            name: '瘴蚀兽',
            clan: 'corrode',
            element: 'fire',
            side: 'foe',
            row: 'front',
            isBoss: true,
          }),
        ],
        recentEvents: [
          { id: 'sim_21_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_21_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 26, effectiveness: 'advantage', label: '26' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 21,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_spores', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 26, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_moss_1',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 7200,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: fumeBeat1 },
        fumeBeat1,
      );

      expect(cueSpy).toHaveBeenCalledWith('unit-swap', { element: 'wood', delaySec: 0.2 });

      // (c) Clamping check: post-failed-pact (600ms) + two sequential phase shifts (+260ms -> 860ms > 850ms) clamps delaySec to 0.85
      cueSpy.mockClear();
      const heavyDelayBattle = makeBossBattleView({
        recentEvents: [
          { id: 'sim_22_0', kind: 'bind_attempt', sourceId: null, targetId: 'boss_0', value: null, effectiveness: null, label: '结契' },
          { id: 'sim_22_1', kind: 'bind_fail_rage', sourceId: null, targetId: 'boss_0', value: 1, effectiveness: null, label: '结契失败' },
          { id: 'sim_22_2', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 60, effectiveness: 'advantage', label: '60' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 22,
          phase: 'battle',
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'ember_brazier', targetUid: 'boss_0', chanceBp: 2500 },
            { type: 'pact_resolved', speciesId: 'ember_brazier', succeeded: false, chanceBp: 2500, enraged: true },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 60, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            { type: 'boss_phase_changed', bossUid: 'boss_0', archetypeId: 'f5_warden_brazier', fromPhase: 1, toPhase: 2, shieldGained: 40, spdDelta: 7 },
            { type: 'boss_phase_changed', bossUid: 'boss_0', archetypeId: 'f5_warden_brazier', fromPhase: 2, toPhase: 3, shieldGained: 50, spdDelta: 2 },
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_candle_2',
              speciesId: 'ember_candle',
              row: 'back',
              scaleBp: 5400,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: heavyDelayBattle },
        heavyDelayBattle,
      );

      const clampedSwapCall = cueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(clampedSwapCall).toBeDefined();
      expect(clampedSwapCall?.[1]).toEqual({ element: 'fire', delaySec: 0.85 });
      expect((clampedSwapCall?.[1]?.delaySec ?? 0)).toBeLessThanOrEqual(0.85);
    } finally {
      scene.dispose();
    }
  });

  it('handles unknown speciesId gracefully on boss_summoned by omitting element at both Beat 0 and Beat 1', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(1404, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // Beat 0: unknown speciesId -> playCue('unit-swap') with no options (no element)
      const beat0Battle = makeBossBattleView({ recentEvents: [] });
      expect(() => {
        scene.triggerFeedbackForStep(
          {
            ...runBase,
            tick: 23,
            phase: 'battle',
            lastEvents: [
              {
                type: 'boss_summoned',
                bossUid: 'boss_0',
                summonedUid: 'add_unknown_0',
                speciesId: 'nonexistent_spectral_beast',
                row: 'back',
                scaleBp: 6000,
              },
            ],
          },
          { ...scene.currentVm, phase: 'battle', battle: beat0Battle },
          beat0Battle,
        );
      }).not.toThrow();

      const beat0SwapCall = cueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(beat0SwapCall).toBeDefined();
      expect(beat0SwapCall?.[1]).toBeUndefined();

      // Beat 1: unknown speciesId with 200ms delay -> { delaySec: 0.2 } with element omitted
      cueSpy.mockClear();
      const beat1Battle = makeBossBattleView({
        recentEvents: [
          { id: 'sim_24_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_24_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 20, effectiveness: 'neutral', label: '20' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 24,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'ember_sear', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 20, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            {
              type: 'boss_summoned',
              bossUid: 'boss_0',
              summonedUid: 'add_unknown_1',
              speciesId: 'nonexistent_spectral_beast',
              row: 'back',
              scaleBp: 6000,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: beat1Battle },
        beat1Battle,
      );

      const beat1SwapCall = cueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(beat1SwapCall).toBeDefined();
      expect(beat1SwapCall?.[1]).toEqual({ delaySec: 0.2 });
      expect('element' in (beat1SwapCall?.[1] ?? {})).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R14 Track A — 3. boss_charge_interrupted elemental `shield-break` cue wiring
// =============================================================================

describe('R14 Track A [3]: boss_charge_interrupted tints shield-break cue to boss WuXing element', () => {
  it('forwards boss element on weakness and clear_adds interrupts with bounded delaySec <= 0.85', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(1405, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      // (a) weakness interrupt on Beat 0 (f3_kiln earth, no shield_break in recentEvents)
      const kilnBattle = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'ember_kiln',
            name: '窑烬兽',
            clan: 'ember',
            element: 'earth',
            side: 'foe',
            row: 'front',
            isBoss: true,
          }),
        ],
        bossStage: makeBossStage({
          archetypeId: 'f3_kiln',
          bossName: '窑烬兽',
          bossTitle: '古窑残主',
          clan: 'ember',
          element: 'earth',
          phase: 1,
          maxPhases: 2,
        }),
        recentEvents: [
          { id: 'sim_30_0', kind: 'weakness_add', sourceId: 'a0', targetId: 'boss_0', value: 2, effectiveness: null, label: '虚弱 +2' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 30,
          phase: 'battle',
          lastEvents: [
            { type: 'status_applied', targetUid: 'boss_0', statusId: 'weakness', stacks: 2 },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'kiln_inferno',
              reason: 'min_weakness',
              selfDamage: 14,
              weaknessApplied: 1,
              vulnerableApplied: 2,
              phase: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: kilnBattle },
        kilnBattle,
      );

      expect(cueSpy).toHaveBeenCalledWith('shield-break', { element: 'earth' });

      // (b) clear_adds interrupt on Beat 1 (f3_fume fire, killing add -> defeatDelayMs = 235ms -> delaySec = 0.235 <= 0.85)
      cueSpy.mockClear();
      const fumeClearAddsBattle = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'corrode_fume',
            name: '瘴蚀兽',
            clan: 'corrode',
            element: 'fire',
            side: 'foe',
            row: 'front',
            isBoss: true,
          }),
          makeUnit({
            instanceId: 'add_1',
            speciesId: 'corrode_moss',
            name: '苔蚀兽',
            clan: 'corrode',
            element: 'wood',
            side: 'foe',
            row: 'back',
            isActive: false,
            hp: 0,
          }),
        ],
        bossStage: makeBossStage({
          archetypeId: 'f3_fume',
          bossName: '瘴蚀兽',
          bossTitle: '赤瘴荆坛',
          clan: 'corrode',
          element: 'fire',
          phase: 1,
          maxPhases: 2,
        }),
        recentEvents: [
          { id: 'sim_31_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_31_1', kind: 'hit', sourceId: 'a0', targetId: 'add_1', value: 30, effectiveness: 'advantage', label: '30' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 31,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_spores', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'add_1', skillId: 'echo_bell', damage: 30, relation: 'advantage', isCrit: false, blockedByShield: 0 },
            { type: 'unit_fainted', uid: 'add_1', side: 'enemy' },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'fume_blight',
              reason: 'clear_adds',
              selfDamage: 16,
              weaknessApplied: 2,
              vulnerableApplied: 1,
              phase: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: fumeClearAddsBattle },
        fumeClearAddsBattle,
      );

      const clearAddsBreakCall = cueSpy.mock.calls.find(([cue]) => cue === 'shield-break');
      expect(clearAddsBreakCall).toBeDefined();
      expect(clearAddsBreakCall?.[1]?.element).toBe('fire');
      expect(clearAddsBreakCall?.[1]?.delaySec).toBeCloseTo(0.235, 5);
      expect(clearAddsBreakCall?.[1]?.delaySec ?? 0).toBeLessThanOrEqual(0.85);

      // (c) Empty recentEvents fallback resolves boss element from prevBattleView.bossStage.element cleanly
      cueSpy.mockClear();
      const emptyRecentPrev = makeBossBattleView({
        foes: [],
        recentEvents: [],
        bossStage: makeBossStage({
          archetypeId: 'f5_warden_brazier',
          element: 'metal',
          phase: 1,
        }),
      });
      const emptyRecentNext = makeBossBattleView({
        foes: [],
        recentEvents: [],
        bossStage: undefined,
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 32,
          phase: 'battle',
          lastEvents: [
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'brazier_cataclysm',
              reason: 'counter_element',
              selfDamage: 12,
              weaknessApplied: 1,
              vulnerableApplied: 1,
              phase: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: emptyRecentNext },
        emptyRecentPrev,
      );

      expect(cueSpy).toHaveBeenCalledWith('shield-break', { element: 'metal' });
    } finally {
      scene.dispose();
    }
  });

  it('still skips duplicate shield-break cue when playedShieldBreakInStep is already true', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const runBase = createRun(1406, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const shieldBreakBattle = makeBossBattleView({
        foes: [
          makeUnit({
            instanceId: 'boss_0',
            speciesId: 'ember_brazier',
            name: '炉烬兽',
            clan: 'ember',
            element: 'metal',
            side: 'foe',
            row: 'front',
            isBoss: true,
          }),
        ],
        recentEvents: [
          { id: 'sim_33_0', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 18, effectiveness: 'advantage', label: '18' },
          { id: 'sim_33_1', kind: 'shield_break', sourceId: 'a0', targetId: 'boss_0', value: null, effectiveness: null, label: '破盾' },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 33,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 18, relation: 'advantage', isCrit: false, blockedByShield: 12 },
            { type: 'shield_broken', targetUid: 'boss_0' },
            {
              type: 'boss_charge_interrupted',
              bossUid: 'boss_0',
              ultimateId: 'brazier_cataclysm',
              reason: 'shield_break',
              selfDamage: 12,
              weaknessApplied: 2,
              vulnerableApplied: 1,
              phase: 1,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: shieldBreakBattle },
        shieldBreakBattle,
      );

      // Shield break was already played once via playBattleEvent -> boss_charge_interrupted MUST NOT fire a second 'shield-break' cue
      expect(battleEvSpy.mock.calls.some(([ev]) => ev.kind === 'shield_break')).toBe(true);
      expect(cueSpy.mock.calls.filter(([cue]) => cue === 'shield-break')).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R14 5-Category Audit Fixes — [Audit-S1][P1] & [R54-2][P2]
// =============================================================================

describe('R14 5-Category Audit Audio & Scene Fixes — [Audit-S1] & [R54-2]', () => {
  it('[Audit-S1][P1] advances exchangeBeat when opposing actor opens counter-attack with ember_recoil while keeping same-actor ember_recoil->hit on Beat 0', () => {
    const scene = createBootedScene();
    try {
      const battleEvSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const vfxRef = (scene as unknown as { vfx: { trigger: (...args: unknown[]) => void } }).vfx;
      const vfxSpy = vi.spyOn(vfxRef, 'trigger');
      const runBase = createRun(1407, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      // (a) Ally hits first (Beat 0), then Enemy counters with an hp_pct Ember skill:
      // [hit(a0->e0), ember_recoil(e0), hit(e0->a0)] -> ember_recoil(e0) MUST advance to Beat 1 (>=200ms)!
      const counterBattle = makeBossBattleView({
        isBoss: false,
        bossStage: undefined,
        foes: [
          makeUnit({
            instanceId: 'e0',
            speciesId: 'ember_candle',
            name: '烛烬兽',
            clan: 'ember',
            element: 'fire',
            side: 'foe',
            row: 'front',
            isActive: true,
            isBoss: false,
            hp: 65,
            maxHp: 100,
          }),
        ],
        recentEvents: [
          { id: 'sim_40_0', kind: 'hit', sourceId: 'a0', targetId: 'e0', value: 18, effectiveness: 'neutral', label: '18' },
          { id: 'sim_40_1', kind: 'ember_recoil', sourceId: 'e0', targetId: 'e0', value: 10, effectiveness: null, label: '燃血 -10' },
          { id: 'sim_40_2', kind: 'hit', sourceId: 'e0', targetId: 'a0', value: 24, effectiveness: 'neutral', label: '24' },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 40,
          phase: 'battle',
          lastEvents: [
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'e0', skillId: 'echo_bell', damage: 18, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'status_damage', targetUid: 'e0', statusId: 'ember_recoil', damage: 10, blockedByShield: 0, remainingHp: 55, stacks: 1 },
            { type: 'attack_resolved', actorUid: 'e0', targetUid: 'a0', skillId: 'ember_sear', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: counterBattle },
        counterBattle,
      );

      const recoilAudioCall = battleEvSpy.mock.calls.find(([ev]) => ev.kind === 'ember_recoil');
      expect(recoilAudioCall, 'enemy counter ember_recoil must fire audio').toBeDefined();
      expect(
        recoilAudioCall?.[2],
        'enemy counter ember_recoil audioDelaySec must land on Beat 1 (>= 0.2s), not leak onto Beat 0',
      ).toBeCloseTo(0.2, 4);

      const recoilVfxCall = vfxSpy.mock.calls.find(
        ([ev]) => (ev as { kind?: string } | undefined)?.kind === 'ember_recoil',
      );
      expect(recoilVfxCall, 'enemy counter ember_recoil must trigger VFX').toBeDefined();
      expect(
        (recoilVfxCall?.[1] as { delayMs?: number } | undefined)?.delayMs,
        'enemy counter ember_recoil VFX delayMs must land on Beat 1 (200ms)',
      ).toBe(200);

      // (b) Both actors pay ember_recoil in the same exchange:
      // [ember_recoil(a0), hit(a0->e0), ember_recoil(e0), hit(e0->a0)]
      // Same-actor a0 stays on Beat 0 (0ms); opposing-actor e0 advances to Beat 1 (200ms) and is NOT dedup-dropped!
      battleEvSpy.mockClear();
      vfxSpy.mockClear();
      const dualEmberBattle = makeBossBattleView({
        ...counterBattle,
        recentEvents: [
          { id: 'sim_41_0', kind: 'ember_recoil', sourceId: 'a0', targetId: 'a0', value: 8, effectiveness: null, label: '燃血 -8' },
          { id: 'sim_41_1', kind: 'hit', sourceId: 'a0', targetId: 'e0', value: 22, effectiveness: 'neutral', label: '22' },
          { id: 'sim_41_2', kind: 'ember_recoil', sourceId: 'e0', targetId: 'e0', value: 10, effectiveness: null, label: '燃血 -10' },
          { id: 'sim_41_3', kind: 'hit', sourceId: 'e0', targetId: 'a0', value: 24, effectiveness: 'neutral', label: '24' },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 41,
          phase: 'battle',
          lastEvents: [
            { type: 'status_damage', targetUid: 'a0', statusId: 'ember_recoil', damage: 8, blockedByShield: 0, remainingHp: 72, stacks: 1 },
            { type: 'attack_resolved', actorUid: 'a0', targetUid: 'e0', skillId: 'ember_sear', damage: 22, relation: 'neutral', isCrit: false, blockedByShield: 0 },
            { type: 'status_damage', targetUid: 'e0', statusId: 'ember_recoil', damage: 10, blockedByShield: 0, remainingHp: 55, stacks: 1 },
            { type: 'attack_resolved', actorUid: 'e0', targetUid: 'a0', skillId: 'ember_sear', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: dualEmberBattle },
        dualEmberBattle,
      );

      const recoilAudios = battleEvSpy.mock.calls.filter(([ev]) => ev.kind === 'ember_recoil');
      expect(recoilAudios, 'both ally Beat-0 and enemy Beat-1 ember_recoil must fire audio without Beat-0 dedup collision').toHaveLength(2);
      expect(recoilAudios[0]?.[0].value).toBe(8);
      expect(recoilAudios[0]?.[2] ?? 0).toBeCloseTo(0, 4);
      expect(recoilAudios[1]?.[0].value).toBe(10);
      expect(recoilAudios[1]?.[2]).toBeCloseTo(0.2, 4);

      // Same-actor hit(a0) right after ember_recoil(a0) must remain Beat 0 (delayMs=0)
      const allyHitVfx = vfxSpy.mock.calls.find(
        ([ev]) => (ev as { id?: string } | undefined)?.id === 'sim_41_1',
      );
      expect((allyHitVfx?.[1] as { delayMs?: number } | undefined)?.delayMs ?? 0).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R54-2][P2] guards getElementFilterMultiplier via isValidElementId so malformed/prototype element strings never emit NaN filter frequencies or silently drop voices', () => {
    const filterFreqCalls: number[] = [];
    const nonFiniteParamViolations: string[] = [];
    let startedOscillators = 0;
    let fakeTimeSec = 2.0;
    const makeParam = (initial: number, record?: (v: number) => void) => {
      let cur = initial;
      return {
        get value() {
          return cur;
        },
        set value(v: number) {
          if (!Number.isFinite(v)) {
            nonFiniteParamViolations.push(`value=${String(v)}`);
            throw new TypeError(`Non-finite AudioParam.value: ${String(v)}`);
          }
          cur = v;
        },
        setValueAtTime: (v: number) => {
          if (!Number.isFinite(v)) {
            nonFiniteParamViolations.push(`setValueAtTime(${String(v)})`);
            throw new TypeError(`Non-finite AudioParam value: ${String(v)}`);
          }
          cur = v;
          record?.(v);
        },
        linearRampToValueAtTime: (v: number) => {
          if (!Number.isFinite(v)) {
            nonFiniteParamViolations.push(`linearRampToValueAtTime(${String(v)})`);
            throw new TypeError(`Non-finite AudioParam value: ${String(v)}`);
          }
          cur = v;
          record?.(v);
        },
        exponentialRampToValueAtTime: (v: number) => {
          if (!Number.isFinite(v) || v <= 0) {
            nonFiniteParamViolations.push(`exponentialRampToValueAtTime(${String(v)})`);
            throw new TypeError(`Invalid exponential AudioParam value: ${String(v)}`);
          }
          cur = v;
          record?.(v);
        },
        cancelScheduledValues: () => {},
        cancelAndHoldAtTime: () => {},
      };
    };

    const mockCtx = {
      state: 'running',
      get currentTime() {
        return fakeTimeSec;
      },
      sampleRate: 44100,
      destination: {},
      resume: () => Promise.resolve(),
      createGain: () => ({
        gain: makeParam(1),
        connect: () => {},
        disconnect: () => {},
      }),
      createBiquadFilter: () => ({
        type: 'lowpass',
        frequency: makeParam(1000, (v) => filterFreqCalls.push(v)),
        Q: makeParam(1),
        connect: () => {},
        disconnect: () => {},
      }),
      createOscillator: () => ({
        type: 'triangle',
        frequency: makeParam(440),
        detune: makeParam(0),
        connect: () => {},
        disconnect: () => {},
        start: () => {
          startedOscillators += 1;
        },
        stop: () => {},
      }),
      createBuffer: (_ch: number, len: number) => ({
        getChannelData: () => new Float32Array(len),
      }),
      createBufferSource: () => ({
        buffer: null,
        loop: false,
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: () => {},
      }),
      createDynamicsCompressor: () => ({
        threshold: makeParam(-12),
        knee: makeParam(12),
        ratio: makeParam(4),
        attack: makeParam(0.003),
        release: makeParam(0.15),
        connect: () => {},
        disconnect: () => {},
      }),
    } as unknown as AudioContext;

    const audio = new NightcodexAudio({
      createContext: () => mockCtx,
    });
    audio.unlock();

    const malformedElements = ['__proto__', 'constructor', 'void', ''] as unknown as ElementId[];
    for (const badEl of malformedElements) {
      fakeTimeSec += 1.0;
      filterFreqCalls.length = 0;
      nonFiniteParamViolations.length = 0;
      startedOscillators = 0;
      const cuePlayed = audio.playCue('shield-break', { element: badEl });
      expect(cuePlayed, `playCue('shield-break', { element: '${String(badEl)}' }) must succeed safely`).toBe(true);
      expect(
        nonFiniteParamViolations,
        `playCue('shield-break', { element: '${String(badEl)}' }) must emit 0 NaN AudioParam calls`,
      ).toEqual([]);
      expect(
        startedOscillators,
        `playCue('shield-break', { element: '${String(badEl)}' }) must not silently abort chime oscillators`,
      ).toBeGreaterThan(0);
      expect(filterFreqCalls.length, `expected finite filter frequency calls for '${String(badEl)}'`).toBeGreaterThan(0);
      expect(
        filterFreqCalls.every((f) => Number.isFinite(f) && f > 0),
        `all filter frequencies for '${String(badEl)}' must be strictly finite positive`,
      ).toBe(true);

      fakeTimeSec += 1.0;
      nonFiniteParamViolations.length = 0;
      startedOscillators = 0;
      const clanPlayed = audio.playBattleEvent(
        {
          kind: 'ember_recoil',
          value: 9,
          effectiveness: null,
          label: '燃血 -9',
        },
        badEl,
      );
      expect(clanPlayed, `playBattleEvent('ember_recoil', '${String(badEl)}') must succeed safely`).toBe(true);
      expect(
        nonFiniteParamViolations,
        `playBattleEvent('ember_recoil', '${String(badEl)}') must emit 0 NaN AudioParam calls`,
      ).toEqual([]);
      expect(startedOscillators, `ember_recoil voice must genuinely render for '${String(badEl)}'`).toBeGreaterThan(0);
    }
    audio.dispose();
  });
});
