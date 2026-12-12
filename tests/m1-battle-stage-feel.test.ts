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

import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector, type VfxTriggerContext } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface SceneInternals {
  vfx: BattleVfxDirector;
  audio: {
    playCue(cue: string, opts?: Record<string, unknown>): boolean;
    playBattleEvent(ev: unknown, elem?: unknown, delaySec?: number): boolean;
    playElementalCombatSfx(params: Record<string, unknown>): boolean;
  };
  currentVm: UiViewModel;
  foeTrailHpByUid: Map<string, number>;
  foeTrailHoldRemainingSecByUid?: Map<string, number>;
  hasActiveFoeTrail: boolean;
  reducedMotion: boolean;
  battleEntrance: { isActive(): boolean; getSnapshot(): { phase: string } };
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  update(time: number, delta: number): void;
}

function makeUnit(overrides: Partial<UnitView> & { readonly instanceId: string }): UnitView {
  return {
    speciesId: 'ember_candle',
    name: '烛灵',
    side: 'ally',
    element: 'fire',
    clan: 'ember',
    hp: 100,
    maxHp: 100,
    shield: 0,
    charge: 0,
    maxCharge: 3,
    weakness: 0,
    hostility: 0,
    isActive: true,
    row: 'front',
    isBoss: false,
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBattleView(overrides?: Partial<BattleView>): BattleView {
  const ally = makeUnit({ instanceId: 'ally_1', name: '青灯', element: 'water', isActive: true });
  const foe = makeUnit({
    instanceId: 'foe_1',
    name: '蚀苔',
    element: 'fire',
    isActive: true,
    hp: 120,
    maxHp: 120,
  });
  return {
    turn: 2,
    allies: [ally],
    foes: [foe],
    activeSkills: [],
    enemyIntents: [],
    binding: null,
    recentEvents: [],
    ...overrides,
  };
}

function makeVm(battle: BattleView): UiViewModel {
  return {
    phase: 'battle',
    floor: 1,
    maxFloors: 5,
    seed: 12345,
    tick: 10,
    party: battle.allies,
    relics: [],
    latestEventLine: '',
    whisper: null,
    battle,
    dungeon: {
      width: 5,
      height: 5,
      playerX: 1,
      playerY: 1,
      floorHostility: 0,
      visionRadius: 4,
      cells: [],
      entities: [],
      stairsUnlocked: false,
      floorThemeId: 'floor_1',
      floorThemeLabel: '旧廊',
    },
    codex: {
      totalSpecies: 24,
      boundCount: 1,
      seenCount: 2,
      entries: [],
    },
    settlement: null,
  } as unknown as UiViewModel;
}

function makeBattleRunState(lastEvents: readonly SimEvent[] = []): RunState {
  const base = createRun(20261210, {
    starterParty: [{ speciesId: 'ember_candle' }],
    content: CONTENT_PACK,
  });
  return {
    ...base,
    phase: 'battle',
    tick: 12,
    lastEvents,
    battle: {
      turn: 2,
      enemies: [
        {
          uid: 'foe_1',
          speciesId: 'ember_candle',
          name: '烛灵',
          element: 'fire',
          clan: 'ember',
          hp: 80,
          maxHp: 120,
          atk: 18,
          def: 8,
          spd: 10,
          shield: 0,
          charge: 0,
          maxCharge: 3,
          weakness: 0,
          statuses: [],
          row: 'front',
          skillIds: ['basic_strike'],
          cooldowns: {},
          hostility: 0,
          level: 3,
          exp: 0,
          affixes: [],
        },
      ],
      enemyIntents: [],
      selectedTargetIndex: 0,
      fleeAttempts: 0,
      pactAttempts: 0,
      brokenEnemyUids: [],
      enemyAdvantageHitsByUid: {},
      triggeredOnceKeys: [],
      pendingEchoes: [],
      turnEvents: [],
      isBoss: false,
      bossState: undefined,
    } as unknown as RunState['battle'],
  };
}

function createScene(): SceneInternals {
  const scene = new ExploreScene() as unknown as SceneInternals;
  return scene;
}

describe('Phase 1 Slice 1B — ExploreScene Battle Feel & Utility Feedback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. enables preserveEchoCallout: true on ExploreScene BattleVfxDirector so cyan 回声 callouts stay distinct from direct hits', () => {
    const scene = createScene();
    scene.vfx.trigger(
      {
        id: 'ev_hit_0',
        kind: 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 30,
        effectiveness: 'neutral',
        label: '30',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 0,
      },
    );
    scene.vfx.trigger(
      {
        id: 'ev_echo_0',
        kind: 'echo_discharge',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 14,
        effectiveness: null,
        label: '回声 14',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        delayMs: 0,
      },
    );

    const callouts = (
      scene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }
    ).callouts;
    expect(callouts.length).toBe(2);
    expect(callouts.some((c) => c.text.includes('回声') && (c.color === PALETTE.elMetal || c.color === PALETTE.clanEcho))).toBe(true);
  });

  it('2. keeps beats 0-3 locked at 0/200/400/420ms while separating beats 4-5 at 510/600ms (and beat-5 faint at 635ms) without collapsing at 420ms', () => {
    const scene = createScene();
    const triggerSpy = vi.spyOn(scene.vfx, 'trigger');
    const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');

    const a1 = makeUnit({ instanceId: 'ally_1', isActive: true, row: 'front' });
    const a2 = makeUnit({ instanceId: 'ally_2', isActive: false, row: 'back' });
    const f1 = makeUnit({ instanceId: 'foe_1', isActive: true, row: 'front', hp: 100, maxHp: 100 });
    const f2 = makeUnit({ instanceId: 'foe_2', isActive: false, row: 'back', hp: 80, maxHp: 80 });
    const f3 = makeUnit({ instanceId: 'foe_3', isActive: false, row: 'back', hp: 80, maxHp: 80 });

    const recentEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 20, effectiveness: 'neutral', label: '20' },
      { id: 'sim_12_1', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 12, effectiveness: 'neutral', label: '12' },
      { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_1', value: 12, effectiveness: 'neutral', label: '12' },
      { id: 'sim_12_3', kind: 'hit', sourceId: 'foe_3', targetId: 'ally_1', value: 12, effectiveness: 'neutral', label: '12' },
      { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 14, effectiveness: 'neutral', label: '14' },
      { id: 'sim_12_5', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 99, effectiveness: 'neutral', label: '99' },
    ];
    const prevBattle = makeBattleView({ allies: [a1, a2], foes: [f1, f2, f3], recentEvents: [] });
    const nextBattle = makeBattleView({
      allies: [{ ...a1, hp: 0 }, a2],
      foes: [f1, f2, f3],
      recentEvents,
    });
    const state = makeBattleRunState([{ type: 'unit_fainted', uid: 'ally_1', side: 'player' } as SimEvent]);

    scene.triggerFeedbackForStep(state, makeVm(nextBattle), prevBattle);

    const delays = triggerSpy.mock.calls.map(([, ctx]) => (ctx as VfxTriggerContext | undefined)?.delayMs ?? 0);
    expect(delays).toEqual([0, 200, 400, 420, 510, 600]);
    expect(defeatSpy).toHaveBeenCalledTimes(1);
    expect(defeatSpy.mock.calls[0]?.[2]).toBe(635);

    // Reduced motion retains the compact 420ms ceiling and 455ms defeat fade
    const calmScene = createScene();
    calmScene.reducedMotion = true;
    const calmTriggerSpy = vi.spyOn(calmScene.vfx, 'trigger');
    const calmDefeatSpy = vi.spyOn(calmScene.vfx, 'triggerUnitDefeat');
    calmScene.triggerFeedbackForStep(state, makeVm(nextBattle), prevBattle);
    const calmDelays = calmTriggerSpy.mock.calls.map(([, ctx]) => (ctx as VfxTriggerContext | undefined)?.delayMs ?? 0);
    expect(calmDelays).toEqual([0, 200, 400, 420, 420, 420]);
    expect(calmDefeatSpy.mock.calls[0]?.[2]).toBe(455);
  });

  it('3. wires boss_charge_interrupted to vfx.triggerBossChargeInterrupt with boss element, selfDamage, and interruptDelayMs even when shield_break already played', () => {
    const scene = createScene();
    const interruptSpy = vi.spyOn(scene.vfx, 'triggerBossChargeInterrupt');

    const ally = makeUnit({ instanceId: 'ally_1', isActive: true, row: 'front' });
    const boss = makeUnit({
      instanceId: 'boss_1',
      name: '焚渊主',
      element: 'water',
      isActive: true,
      isBoss: true,
      hp: 180,
      maxHp: 300,
    });
    const recentEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'boss_1', value: 35, effectiveness: 'advantage', label: '35' },
      { id: 'sim_12_1', kind: 'shield_break', sourceId: 'ally_1', targetId: 'boss_1', value: 0, effectiveness: null, label: '破盾' },
    ];
    const prevBattle = makeBattleView({ allies: [ally], foes: [{ ...boss, hp: 250, shield: 20 }] });
    const nextBattle = makeBattleView({ allies: [ally], foes: [boss], recentEvents });
    const state = makeBattleRunState([
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_1',
        ultimateId: 'abyss_deluge',
        reason: 'shield_break',
        selfDamage: 35,
        vulnerableApplied: 2,
      } as SimEvent,
    ]);

    scene.triggerFeedbackForStep(state, makeVm(nextBattle), prevBattle);

    expect(interruptSpy).toHaveBeenCalledTimes(1);
    const [bossUid, , delayMs, opts] = interruptSpy.mock.calls[0]!;
    expect(bossUid).toBe('boss_1');
    expect(delayMs).toBe(0);
    expect(opts?.element).toBe('water');
    expect(opts?.selfDamage).toBe(35);
  });

  it('4. routes deterministic tactical highlights (isDetonate -> 引爆▲, advantage + vulnerable -> 破绽▲) to crit-grade VFX & audio without altering plain hits', () => {
    const scene = createScene();
    const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
    const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');

    const ally = makeUnit({ instanceId: 'ally_1', element: 'water', isActive: true });
    const vulnFoe = makeUnit({
      instanceId: 'foe_1',
      element: 'fire',
      isActive: true,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 2, duration: 2, tone: 'debuff' }],
    });
    const plainFoe = makeUnit({
      instanceId: 'foe_2',
      element: 'fire',
      isActive: false,
      row: 'back',
      statuses: [],
    });

    const recentEvents: BattleEventView[] = [
      // Event 0: corrode_bloom (isDetonate: true) -> tacticalHighlight: 'detonate'
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 44, effectiveness: 'neutral', label: '44' },
      // Event 1: advantage hit into vulnerable target -> tacticalHighlight: 'exploit'
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 50, effectiveness: 'advantage', label: '50' },
      // Event 2: advantage hit into non-vulnerable target -> undefined
      { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 30, effectiveness: 'advantage', label: '30' },
    ];
    const prevBattle = makeBattleView({ allies: [ally], foes: [vulnFoe, plainFoe] });
    const nextBattle = makeBattleView({ allies: [ally], foes: [vulnFoe, plainFoe], recentEvents });
    const state = makeBattleRunState([
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: 'corrode_bloom', damage: 44 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'basic_strike', damage: 50 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: 'basic_strike', damage: 30 } as unknown as SimEvent,
    ]);

    scene.triggerFeedbackForStep(state, makeVm(nextBattle), prevBattle);

    expect((vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
    expect((vfxSpy.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect((vfxSpy.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();

    // Audio elevates detonate & exploit highlights to isCrit: true while keeping plain advantage hit isCrit: false
    expect(sfxSpy.mock.calls[0]?.[0]?.isCrit).toBe(true);
    expect(sfxSpy.mock.calls[1]?.[0]?.isCrit).toBe(true);
    expect(sfxSpy.mock.calls[2]?.[0]?.isCrit).toBe(false);
  });

  it('5. holds enemy & boss HP trail steady until motionDelayMs + hitstop expires, then eases down cleanly', () => {
    const scene = createScene();
    const a1 = makeUnit({ instanceId: 'ally_1', isActive: true, hp: 100, maxHp: 100 });
    const foe = makeUnit({ instanceId: 'foe_1', isActive: true, hp: 120, maxHp: 120 });

    // Beat 0: foe_1 hits ally_1 (0ms); Beat 1: ally_1 counter-hits foe_1 (200ms) -> foe_1 HP 120 -> 70
    const recentEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 15, effectiveness: 'neutral', label: '15' },
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 50, effectiveness: 'neutral', label: '50' },
    ];
    const prevBattle = makeBattleView({ allies: [a1], foes: [foe] });
    const nextBattle = makeBattleView({
      allies: [{ ...a1, hp: 85 }],
      foes: [{ ...foe, hp: 70 }],
      recentEvents,
    });
    const vm = makeVm(nextBattle);
    scene.currentVm = vm;
    scene.foeTrailHpByUid.set('foe_1', 120);
    scene.hasActiveFoeTrail = true;

    scene.triggerFeedbackForStep(makeBattleRunState([]), vm, prevBattle);

    // At t=120ms (6 x 20ms frames, < 245ms motionDelayMs + hitstop), foe trail MUST STILL hold at 120!
    for (let f = 0; f < 6; f += 1) {
      scene.update(1000 + f * 20, 20);
    }
    expect(scene.foeTrailHpByUid.get('foe_1')).toBe(120);

    // After +260ms (13 x 20ms frames -> total 380ms > 245ms), foe trail MUST begin easing down toward 70!
    for (let f = 0; f < 13; f += 1) {
      scene.update(1120 + f * 20, 20);
    }
    const afterTrail = scene.foeTrailHpByUid.get('foe_1')!;
    expect(afterTrail).toBeLessThan(120);
    expect(afterTrail).toBeGreaterThanOrEqual(70);
  });

  it('6. synthesizes silent utility skill feedback (盾+N, 充能+N, 剥盾 -N) with proper jade/amber labels when recentEvents is empty, without spamming normal attacks', () => {
    // 6a. Silent ally shield + charge gain (e.g. seal_bulwark / full-HP echo_lullaby, recentEvents: [])
    const scene = createScene();
    const playCueSpy = vi.spyOn(scene.audio, 'playCue');
    const prevAlly = makeUnit({ instanceId: 'ally_1', element: 'wood', shield: 0, charge: 0 });
    const nextAlly = makeUnit({ instanceId: 'ally_1', element: 'wood', shield: 18, charge: 2 });
    const prevFoe = makeUnit({ instanceId: 'foe_1', element: 'earth', shield: 30 });
    const nextFoe = makeUnit({ instanceId: 'foe_1', element: 'earth', shield: 15 });

    const prevBattle = makeBattleView({ allies: [prevAlly], foes: [prevFoe], recentEvents: [] });
    const nextBattle = makeBattleView({ allies: [nextAlly], foes: [nextFoe], recentEvents: [] });

    scene.triggerFeedbackForStep(makeBattleRunState([]), makeVm(nextBattle), prevBattle);

    const callouts = (
      scene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }
    ).callouts;
    expect(callouts.some((c) => c.text === '盾+18' && c.color === PALETTE.jadeBright)).toBe(true);
    expect(callouts.some((c) => c.text === '充能+2' && c.color === PALETTE.amberBright)).toBe(true);
    expect(callouts.some((c) => c.text === '剥盾 -15' && c.color === PALETTE.amberPrimary)).toBe(true);
    expect(callouts.some((c) => c.text.startsWith('弱+'))).toBe(false);
    expect(playCueSpy).toHaveBeenCalled();

    // 6b. Normal attack that already emitted a hit event must NOT spam +1 post-cast charge callout
    const normalScene = createScene();
    const nPrevAlly = makeUnit({ instanceId: 'ally_1', charge: 0 });
    const nNextAlly = makeUnit({ instanceId: 'ally_1', charge: 1 });
    const nFoe = makeUnit({ instanceId: 'foe_1', hp: 90, maxHp: 120 });
    const hitEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 30, effectiveness: 'neutral', label: '30' },
    ];
    normalScene.triggerFeedbackForStep(
      makeBattleRunState([]),
      makeVm(makeBattleView({ allies: [nNextAlly], foes: [nFoe], recentEvents: hitEvents })),
      makeBattleView({ allies: [nPrevAlly], foes: [{ ...nFoe, hp: 120 }], recentEvents: [] }),
    );
    const normalCallouts = (
      normalScene.vfx as unknown as { callouts: Array<{ text: string }> }
    ).callouts;
    expect(normalCallouts.some((c) => c.text.startsWith('充能+'))).toBe(false);
  });

  it('7. [Audit b7a7ab7f P1-1/P1-2] guards 0-stack hybrid detonates, shield-conversion detonates, and prevBattleView=null opening-turn exploit false positives', () => {
    const scene = createScene();
    const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
    const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');

    const emberAlly = makeUnit({
      instanceId: 'ally_1',
      element: 'fire',
      isActive: true,
      statuses: [{ id: 'ember', shortLabel: '烬', stacks: 3, duration: 2, tone: 'ember' }],
    });
    const cleanFoe = makeUnit({ instanceId: 'foe_1', element: 'wood', isActive: true, statuses: [] });
    const corrodedFoe = makeUnit({
      instanceId: 'foe_2',
      element: 'wood',
      isActive: false,
      row: 'back',
      statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'debuff' }],
    });

    const recentEvents: BattleEventView[] = [
      // 0: corrode_gall on 0-corrode foe -> NO detonate highlight
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 22, effectiveness: 'neutral', label: '22' },
      // 1-2: corrode_gall on corroded foe (stacks=2) emits [base pierce hit, detonate hit] -> ONLY hit #2 is 'detonate'!
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 18, effectiveness: 'neutral', label: '18' },
      { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 42, effectiveness: 'neutral', label: '42' },
      // 3: ember_char (bonusEffect: 'shield') even with 3 ember on caster -> NO detonate highlight
      { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 26, effectiveness: 'neutral', label: '26' },
    ];
    const prevBattle = makeBattleView({ allies: [emberAlly], foes: [cleanFoe, corrodedFoe] });
    const nextBattle = makeBattleView({ allies: [emberAlly], foes: [cleanFoe, corrodedFoe], recentEvents });
    const state = makeBattleRunState([
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_gall', damage: 22 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: 'corrode_gall', damage: 18 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: 'corrode_gall', damage: 42 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'ember_char', damage: 26 } as unknown as SimEvent,
    ]);

    scene.triggerFeedbackForStep(state, makeVm(nextBattle), prevBattle);

    expect((vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect((vfxSpy.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect((vfxSpy.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
    expect((vfxSpy.mock.calls[3]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpy.mock.calls[0]?.[0]?.isCrit).toBe(false);
    expect(sfxSpy.mock.calls[1]?.[0]?.isCrit).toBe(false);
    expect(sfxSpy.mock.calls[2]?.[0]?.isCrit).toBe(true);
    expect(sfxSpy.mock.calls[3]?.[0]?.isCrit).toBe(false);

    // Opening turn (prevBattleView === null): echo_spark_in applies vulnerable: 2 AFTER advantage hit -> MUST NOT trigger 'exploit'!
    vfxSpy.mockClear();
    sfxSpy.mockClear();
    const postEnterVulnFoe = makeUnit({
      instanceId: 'foe_1',
      element: 'wood',
      isActive: true,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 2, duration: 2, tone: 'debuff' }],
    });
    const openEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'advantage', label: '12' },
    ];
    const openBattle = makeBattleView({ allies: [emberAlly], foes: [postEnterVulnFoe], recentEvents: openEvents });
    const openState = makeBattleRunState([
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_spark_in', damage: 12 } as unknown as SimEvent,
    ]);
    scene.triggerFeedbackForStep(openState, makeVm(openBattle), null);
    expect((vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpy.mock.calls[0]?.[0]?.isCrit).toBe(false);
  });

  it('8. [Audit b7a7ab7f P1-3/P2] staggers silent 盾+N past same-turn 2-token debuffs, calls beginTurnStep on silent turns, snaps heal trail, and guards cross-battle synthesis', () => {
    // 8a. Beat-0 enemy applies 蚀+2 + 易+2 onto ally_1 (fills 2-token status slot at ageMs=0), then ally_1 casts seal_bulwark (+22 shield)
    const scene = createScene();
    const prevAlly = makeUnit({ instanceId: 'ally_1', element: 'earth', shield: 0 });
    const nextAlly = makeUnit({ instanceId: 'ally_1', element: 'earth', shield: 22 });
    const foe = makeUnit({ instanceId: 'foe_1', element: 'wood' });
    const debuffEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'weakness_add', sourceId: 'foe_1', targetId: 'ally_1', value: 2, effectiveness: null, label: '蚀+2' },
      { id: 'sim_12_1', kind: 'weakness_add', sourceId: 'foe_1', targetId: 'ally_1', value: 2, effectiveness: null, label: '易+2' },
    ];
    scene.triggerFeedbackForStep(
      makeBattleRunState([]),
      makeVm(makeBattleView({ allies: [nextAlly], foes: [foe], recentEvents: debuffEvents })),
      makeBattleView({ allies: [prevAlly], foes: [foe], recentEvents: [] }),
    );
    const callouts = (
      scene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }
    ).callouts;
    expect(
      callouts.some((c) => c.text === '盾+22' && c.color === PALETTE.jadeBright),
      '盾+22 must stagger past same-turn 2-token debuff callout instead of being swallowed',
    ).toBe(true);

    // 8b. Pure silent utility turn (recentEvents: []) MUST invoke vfx.beginTurnStep() to prune prior-turn unshown delayed effects
    const silentScene = createScene();
    const beginSpy = vi.spyOn(silentScene.vfx, 'beginTurnStep');
    silentScene.triggerFeedbackForStep(
      makeBattleRunState([]),
      makeVm(makeBattleView({ allies: [nextAlly], foes: [foe], recentEvents: [] })),
      makeBattleView({ allies: [prevAlly], foes: [foe], recentEvents: [] }),
    );
    expect(beginSpy).toHaveBeenCalledTimes(1);

    // 8c. Cross-battle encounter_triggered skips stale utility synthesis
    const crossScene = createScene();
    crossScene.triggerFeedbackForStep(
      makeBattleRunState([{ type: 'encounter_triggered', encounterId: 'enc_2', tier: 'common' } as unknown as SimEvent]),
      makeVm(makeBattleView({ allies: [nextAlly], foes: [foe], recentEvents: [] })),
      makeBattleView({ allies: [prevAlly], foes: [foe], recentEvents: [] }),
    );
    const crossCallouts = (crossScene.vfx as unknown as { callouts: Array<{ text: string }> }).callouts;
    expect(crossCallouts.some((c) => c.text === '盾+22')).toBe(false);

    // 8d. Healing immediately snaps foeTrailHpByUid & clears hold
    const healScene = createScene();
    const healedFoe = makeUnit({ instanceId: 'foe_1', hp: 110, maxHp: 120 });
    healScene.currentVm = makeVm(makeBattleView({ foes: [healedFoe] }));
    healScene.foeTrailHpByUid.set('foe_1', 90);
    healScene.foeTrailHoldRemainingSecByUid?.set('foe_1', 0.4);
    healScene.hasActiveFoeTrail = true;
    healScene.update(1000, 16);
    expect(healScene.foeTrailHpByUid.get('foe_1')).toBe(110);
    expect(healScene.foeTrailHoldRemainingSecByUid?.has('foe_1')).toBe(false);
  });

  it('9. [Audit b7a7ab7f P1-2/P2-1] prevents non-overrunning Beat-0 multi-hit from snowballing Beat 3/4/5 and staggers Beat-5 silent shield past 600ms status window', () => {
    // 9a. Beat-0 2-hit echo_bell (0 / 45ms) does NOT overrun Beat 1 (200ms) -> Beats 1..5 MUST stay 200/400/420/510/600ms
    const scene = createScene();
    const triggerSpy = vi.spyOn(scene.vfx, 'trigger');
    const a1 = makeUnit({ instanceId: 'ally_1', isActive: true, row: 'front' });
    const a2 = makeUnit({ instanceId: 'ally_2', isActive: false, row: 'back' });
    const f1 = makeUnit({ instanceId: 'foe_1', isActive: true, row: 'front', hp: 100, maxHp: 100 });
    const f2 = makeUnit({ instanceId: 'foe_2', isActive: false, row: 'back', hp: 80, maxHp: 80 });
    const f3 = makeUnit({ instanceId: 'foe_3', isActive: false, row: 'back', hp: 80, maxHp: 80 });

    const recentEvents: BattleEventView[] = [
      // Beat 0: ally_1 2-hit echo_bell (0ms, 45ms) -> floor=90ms (<= 200ms Beat 1, NO overrun!)
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 8, effectiveness: 'neutral', label: '8' },
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 8, effectiveness: 'neutral', label: '8' },
      // Beat 1: foe_1 -> 200ms
      { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 10, effectiveness: 'neutral', label: '10' },
      // Beat 2: foe_2 -> 400ms
      { id: 'sim_12_3', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_1', value: 10, effectiveness: 'neutral', label: '10' },
      // Beat 3: foe_3 -> MUST remain 420ms (NOT 490ms!)
      { id: 'sim_12_4', kind: 'hit', sourceId: 'foe_3', targetId: 'ally_1', value: 10, effectiveness: 'neutral', label: '10' },
      // Beat 4: ally_2 -> MUST remain 510ms (NOT 580ms!)
      { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 10, effectiveness: 'neutral', label: '10' },
      // Beat 5: foe_1 -> MUST remain 600ms (NOT 670ms!), plus 2 debuffs on ally_1 at 600ms
      { id: 'sim_12_6', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 10, effectiveness: 'neutral', label: '10' },
      { id: 'sim_12_7', kind: 'weakness_add', sourceId: 'foe_1', targetId: 'ally_1', value: 2, effectiveness: null, label: '蚀+2' },
      { id: 'sim_12_8', kind: 'weakness_add', sourceId: 'foe_1', targetId: 'ally_1', value: 2, effectiveness: null, label: '易+2' },
    ];
    const simEvents: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_bell', damage: 8 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_bell', damage: 8 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'basic_strike', damage: 10 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_2', targetUid: 'ally_1', skillId: 'basic_strike', damage: 10 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_3', targetUid: 'ally_1', skillId: 'basic_strike', damage: 10 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_2', targetUid: 'foe_1', skillId: 'basic_strike', damage: 10 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'basic_strike', damage: 10 } as unknown as SimEvent,
    ];
    const prevBattle = makeBattleView({ allies: [a1, a2], foes: [f1, f2, f3], recentEvents: [] });
    const nextBattle = makeBattleView({
      allies: [{ ...a1, shield: 22 }, a2],
      foes: [f1, f2, f3],
      recentEvents,
    });
    scene.triggerFeedbackForStep(makeBattleRunState(simEvents), makeVm(nextBattle), prevBattle);

    const hitDelays = triggerSpy.mock.calls.slice(0, 7).map(([, ctx]) => (ctx as VfxTriggerContext | undefined)?.delayMs ?? 0);
    expect(hitDelays).toEqual([0, 45, 200, 400, 420, 510, 600]);

    // 9b. [P2-1] Silent 盾+22 after 600ms debuff pair MUST stagger to 710ms (> 600 + 90ms merge window) and survive as jadeBright callout!
    const synthCall = triggerSpy.mock.calls.find(([ev]) => (ev as BattleEventView).label === '盾+22');
    expect((synthCall?.[1] as VfxTriggerContext | undefined)?.delayMs).toBe(710);
    const callouts = (scene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }).callouts;
    expect(callouts.some((c) => c.text === '盾+22' && c.color === PALETTE.jadeBright)).toBe(true);

    // 9c. True overrun: Beat-2 3-hit echo_flute (400/445/490ms) pushes Beat 3 to 535ms AND cascades Beat 4 to 625ms (zero 535ms collision)
    const overrunScene = createScene();
    const overrunSpy = vi.spyOn(overrunScene.vfx, 'trigger');
    const overrunEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 8, effectiveness: 'neutral', label: '8' },
      { id: 'sim_12_1', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 8, effectiveness: 'neutral', label: '8' },
      { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 6, effectiveness: 'neutral', label: '6' },
      { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 6, effectiveness: 'neutral', label: '6' },
      { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 6, effectiveness: 'neutral', label: '6' },
      { id: 'sim_12_5', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_1', value: 9, effectiveness: 'neutral', label: '9' },
      { id: 'sim_12_6', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 9, effectiveness: 'neutral', label: '9' },
    ];
    const overrunSim: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'basic_strike', damage: 8 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'basic_strike', damage: 8 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_flute', damage: 6 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_flute', damage: 6 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_flute', damage: 6 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_2', targetUid: 'ally_1', skillId: 'basic_strike', damage: 9 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_2', targetUid: 'foe_1', skillId: 'basic_strike', damage: 9 } as unknown as SimEvent,
    ];
    const overrunBattle = makeBattleView({ allies: [a1, a2], foes: [f1, f2, f3], recentEvents: overrunEvents });
    overrunScene.triggerFeedbackForStep(makeBattleRunState(overrunSim), makeVm(overrunBattle), prevBattle);
    const overrunDelays = overrunSpy.mock.calls.map(([, ctx]) => (ctx as VfxTriggerContext | undefined)?.delayMs ?? 0);
    expect(overrunDelays).toEqual([0, 200, 400, 445, 490, 535, 625]);
  });

  it('10. [Audit c910e9b2 P2-A] highlights hybrid detonate hit #2 even when stacks were gained mid-turn or prevBattleView is null', () => {
    const scene = createScene();
    const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
    const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');

    // Ally starts turn with ember=0 (e.g. gains ember mid-turn via ember_flare on_hit before casting ember_cauldron)
    const zeroEmberAlly = makeUnit({ instanceId: 'ally_1', element: 'fire', isActive: true, statuses: [] });
    const foe = makeUnit({ instanceId: 'foe_1', element: 'wood', isActive: true, statuses: [] });

    const midTurnEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 18, effectiveness: 'neutral', label: '18' },
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 28, effectiveness: 'neutral', label: '28' },
    ];
    const simEvs: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'ember_cauldron', damage: 18 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'ember_cauldron', damage: 28 } as unknown as SimEvent,
    ];
    const prevBattle = makeBattleView({ allies: [zeroEmberAlly], foes: [foe] });
    const nextBattle = makeBattleView({ allies: [zeroEmberAlly], foes: [foe], recentEvents: midTurnEvents });

    scene.triggerFeedbackForStep(makeBattleRunState(simEvs), makeVm(nextBattle), prevBattle);
    expect((vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect((vfxSpy.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
    expect(sfxSpy.mock.calls[0]?.[0]?.isCrit).toBe(false);
    expect(sfxSpy.mock.calls[1]?.[0]?.isCrit).toBe(true);

    // Opening turn (prevBattleView === null): 2-hit ember_cauldron still highlights detonate hit #2 (never base hit #1)
    vfxSpy.mockClear();
    sfxSpy.mockClear();
    scene.triggerFeedbackForStep(makeBattleRunState(simEvs), makeVm(nextBattle), null);
    expect((vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect((vfxSpy.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
    expect(sfxSpy.mock.calls[0]?.[0]?.isCrit).toBe(false);
    expect(sfxSpy.mock.calls[1]?.[0]?.isCrit).toBe(true);
  });

  it('11. [Audit f2c73365 P1-1/P1-3] detects mid-turn vulnerable exploits without post-hit false positives, and preserves boss interrupt strip/shield callouts while suppressing boss phase shield gain', () => {
    // 11a-i: Foe starts with vulnerable=0; uni_root_crack applies status_applied(vulnerable) at simIdx=1 before advantage hit at simIdx=2
    const sceneA = createScene();
    const vfxSpyA = vi.spyOn(sceneA.vfx, 'trigger');
    const sfxSpyA = vi.spyOn(sceneA.audio, 'playElementalCombatSfx');

    const ally = makeUnit({ instanceId: 'ally_1', element: 'water', isActive: true });
    const cleanFoe = makeUnit({ instanceId: 'foe_1', element: 'fire', isActive: true, statuses: [] });
    const vulnFoeAfter = makeUnit({
      instanceId: 'foe_1',
      element: 'fire',
      isActive: true,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 2, duration: 2, tone: 'debuff' }],
    });
    const midTurnVulnEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 10, effectiveness: 'advantage', label: '10' },
      { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 45, effectiveness: 'advantage', label: '45' },
    ];
    const midTurnVulnSim: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'uni_root_crack', damage: 10 } as unknown as SimEvent,
      { type: 'status_applied', targetUid: 'foe_1', statusId: 'vulnerable', stacks: 2 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'basic_strike', damage: 45 } as unknown as SimEvent,
    ];
    sceneA.triggerFeedbackForStep(
      makeBattleRunState(midTurnVulnSim),
      makeVm(makeBattleView({ allies: [ally], foes: [vulnFoeAfter], recentEvents: midTurnVulnEvents })),
      makeBattleView({ allies: [ally], foes: [cleanFoe] }),
    );
    expect((vfxSpyA.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpyA.mock.calls[0]?.[0]?.isCrit).toBe(false);
    expect((vfxSpyA.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyA.mock.calls[1]?.[0]?.isCrit).toBe(true);

    // 11a-ii: Boss starts with vulnerable=0; boss_charge_interrupted(vulnerableApplied: 2) at simIdx=0 enables exploit at simIdx=1,
    // while a subsequent non-interrupt boss_phase_changed at simIdx=2 cleanses vulnerable before simIdx=3
    const sceneB = createScene();
    const vfxSpyB = vi.spyOn(sceneB.vfx, 'trigger');
    const sfxSpyB = vi.spyOn(sceneB.audio, 'playElementalCombatSfx');
    const cleanBoss = makeUnit({
      instanceId: 'boss_1',
      name: '渊蚀主',
      element: 'fire',
      isActive: true,
      isBoss: true,
      hp: 260,
      maxHp: 300,
      statuses: [],
    });
    const bossExploitEvents: BattleEventView[] = [
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'boss_1', value: 48, effectiveness: 'advantage', label: '48' },
      { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_1', targetId: 'boss_1', value: 30, effectiveness: 'advantage', label: '30' },
    ];
    const bossExploitSim: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_1',
        ultimateId: 'abyss_deluge',
        reason: 'shield_break',
        selfDamage: 35,
        weaknessApplied: 2,
        vulnerableApplied: 2,
      } as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'boss_1', skillId: 'basic_strike', damage: 48 } as unknown as SimEvent,
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_1',
        archetypeId: 'f3_abyss',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 50,
        spdDelta: 2,
      } as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'boss_1', skillId: 'basic_strike', damage: 30 } as unknown as SimEvent,
    ];
    sceneB.triggerFeedbackForStep(
      makeBattleRunState(bossExploitSim),
      makeVm(makeBattleView({ allies: [ally], foes: [{ ...cleanBoss, hp: 147, shield: 50 }], recentEvents: bossExploitEvents })),
      makeBattleView({ allies: [ally], foes: [cleanBoss] }),
    );
    expect((vfxSpyB.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyB.mock.calls[0]?.[0]?.isCrit).toBe(true);
    expect((vfxSpyB.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpyB.mock.calls[1]?.[0]?.isCrit).toBe(false);

    // 11a-iii: Same-action boss_charge_interrupted immediately followed by boss_phase_changed preserves interrupt vulnerable
    const sceneC = createScene();
    const vfxSpyC = vi.spyOn(sceneC.vfx, 'trigger');
    const sfxSpyC = vi.spyOn(sceneC.audio, 'playElementalCombatSfx');
    const preservedEvents: BattleEventView[] = [
      { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'boss_1', value: 52, effectiveness: 'advantage', label: '52' },
    ];
    const preservedSim: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_1',
        ultimateId: 'abyss_deluge',
        reason: 'shield_break',
        selfDamage: 35,
        weaknessApplied: 2,
        vulnerableApplied: 2,
      } as SimEvent,
      {
        type: 'boss_phase_changed',
        bossUid: 'boss_1',
        archetypeId: 'f3_abyss',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 50,
        spdDelta: 2,
      } as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'boss_1', skillId: 'basic_strike', damage: 52 } as unknown as SimEvent,
    ];
    sceneC.triggerFeedbackForStep(
      makeBattleRunState(preservedSim),
      makeVm(makeBattleView({ allies: [ally], foes: [{ ...cleanBoss, hp: 140, shield: 50 }], recentEvents: preservedEvents })),
      makeBattleView({ allies: [ally], foes: [cleanBoss] }),
    );
    expect((vfxSpyC.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyC.mock.calls[0]?.[0]?.isCrit).toBe(true);

    // 11a-iv: echo_spark_in applies vulnerable at simIdx+1 (AFTER its own hit at simIdx=0) -> MUST remain undefined / isCrit=false
    const sceneD = createScene();
    const vfxSpyD = vi.spyOn(sceneD.vfx, 'trigger');
    const sfxSpyD = vi.spyOn(sceneD.audio, 'playElementalCombatSfx');
    const sparkEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'advantage', label: '12' },
    ];
    const sparkSim: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_spark_in', damage: 12 } as unknown as SimEvent,
      { type: 'status_applied', targetUid: 'foe_1', statusId: 'vulnerable', stacks: 2 } as unknown as SimEvent,
    ];
    sceneD.triggerFeedbackForStep(
      makeBattleRunState(sparkSim),
      makeVm(makeBattleView({ allies: [ally], foes: [vulnFoeAfter], recentEvents: sparkEvents })),
      makeBattleView({ allies: [ally], foes: [cleanFoe] }),
    );
    expect((vfxSpyD.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpyD.mock.calls[0]?.[0]?.isCrit).toBe(false);
    vfxSpyD.mockClear();
    sfxSpyD.mockClear();
    sceneD.triggerFeedbackForStep(
      makeBattleRunState(sparkSim),
      makeVm(makeBattleView({ allies: [ally], foes: [vulnFoeAfter], recentEvents: sparkEvents })),
      null,
    );
    expect((vfxSpyD.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpyD.mock.calls[0]?.[0]?.isCrit).toBe(false);

    // 11b-i: boss_charge_interrupted + partial strip (shield 30 -> 20, recentEvents: []) MUST emit 剥盾 -10
    const stripScene = createScene();
    const boss30 = makeUnit({
      instanceId: 'boss_1',
      name: '渊蚀主',
      element: 'water',
      isActive: true,
      isBoss: true,
      hp: 220,
      maxHp: 300,
      shield: 30,
    });
    const interruptOnlySim: SimEvent[] = [
      {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_1',
        ultimateId: 'abyss_deluge',
        reason: 'charge_lock',
        selfDamage: 30,
        weaknessApplied: 1,
        vulnerableApplied: 2,
      } as SimEvent,
    ];
    stripScene.triggerFeedbackForStep(
      makeBattleRunState(interruptOnlySim),
      makeVm(makeBattleView({ allies: [ally], foes: [{ ...boss30, shield: 20 }], recentEvents: [] })),
      makeBattleView({ allies: [ally], foes: [boss30] }),
    );
    const stripCallouts = (
      stripScene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }
    ).callouts;
    expect(stripCallouts.some((c) => c.text === '剥盾 -10' && c.color === PALETTE.amberPrimary)).toBe(true);

    // 11b-ii: boss_charge_interrupted + self shield gain (shield 0 -> 15, recentEvents: []) MUST emit 盾+15
    const gainScene = createScene();
    const boss0 = { ...boss30, shield: 0 };
    gainScene.triggerFeedbackForStep(
      makeBattleRunState(interruptOnlySim),
      makeVm(makeBattleView({ allies: [ally], foes: [{ ...boss0, shield: 15 }], recentEvents: [] })),
      makeBattleView({ allies: [ally], foes: [boss0] }),
    );
    const gainCallouts = (
      gainScene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }
    ).callouts;
    expect(gainCallouts.some((c) => c.text === '盾+15' && c.color === PALETTE.jadeBright)).toBe(true);

    // 11b-iii: boss_phase_changed(shieldGained: 84) still suppresses duplicate 盾+84,
    // while boss_charge_started(shieldGained: 30) NEVER suppresses negative deltaShield (剥盾 -10)
    const phaseScene = createScene();
    phaseScene.triggerFeedbackForStep(
      makeBattleRunState([
        {
          type: 'boss_phase_changed',
          bossUid: 'boss_1',
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 84,
          spdDelta: 2,
        } as SimEvent,
      ]),
      makeVm(makeBattleView({ allies: [ally], foes: [{ ...boss0, shield: 84 }], recentEvents: [] })),
      makeBattleView({ allies: [ally], foes: [boss0] }),
    );
    const phaseCallouts = (
      phaseScene.vfx as unknown as { callouts: Array<{ text: string }> }
    ).callouts;
    expect(phaseCallouts.some((c) => c.text === '盾+84')).toBe(false);

    const chargeStripScene = createScene();
    chargeStripScene.triggerFeedbackForStep(
      makeBattleRunState([
        {
          type: 'boss_charge_started',
          bossUid: 'boss_1',
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 30,
          interruptKinds: ['shield_break'],
        } as SimEvent,
      ]),
      makeVm(makeBattleView({ allies: [ally], foes: [{ ...boss30, shield: 20 }], recentEvents: [] })),
      makeBattleView({ allies: [ally], foes: [boss30] }),
    );
    const chargeStripCallouts = (
      chargeStripScene.vfx as unknown as { callouts: Array<{ text: string; color: string }> }
    ).callouts;
    expect(chargeStripCallouts.some((c) => c.text === '剥盾 -10' && c.color === PALETTE.amberPrimary)).toBe(true);
  });

  it('12. [Audit f2c73365 P2-1/P2-2] accounts for player EOT vulnerable decay before enemy on_turn_end hits and mid-turn status_applied for post-detonate damage skills', async () => {
    // 12a-i: Ally starts with vulnerable: 1 -> player EOT decays it 1 -> 0 before enemy on_turn_end (corrode_seep) hits with advantage -> MUST NOT mark 'exploit'
    const sceneDecayZero = createScene();
    const vfxSpyZero = vi.spyOn(sceneDecayZero.vfx, 'trigger');
    const sfxSpyZero = vi.spyOn(sceneDecayZero.audio, 'playElementalCombatSfx');

    const vuln1Ally = makeUnit({
      instanceId: 'ally_1',
      element: 'wood',
      isActive: true,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 1, tone: 'debuff' }],
    });
    const cleanAllyAfter = makeUnit({
      instanceId: 'ally_1',
      element: 'wood',
      isActive: true,
      statuses: [],
    });
    const corrodeFumeFoe = makeUnit({
      instanceId: 'foe_1',
      speciesId: 'corrode_fume',
      name: '瘴蚀兽',
      element: 'fire',
      isActive: true,
    });
    const enemyEotEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 14, effectiveness: 'advantage', label: '14' },
    ];
    const enemyEotSim: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 14 } as unknown as SimEvent,
    ];
    sceneDecayZero.triggerFeedbackForStep(
      makeBattleRunState(enemyEotSim),
      makeVm(makeBattleView({ allies: [cleanAllyAfter], foes: [corrodeFumeFoe], recentEvents: enemyEotEvents })),
      makeBattleView({ allies: [vuln1Ally], foes: [corrodeFumeFoe] }),
    );
    expect((vfxSpyZero.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpyZero.mock.calls[0]?.[0]?.isCrit).toBe(false);

    // 12a-ii: Ally starts with vulnerable: 2 -> player EOT decays 2 -> 1 > 0 -> enemy on_turn_end advantage hit MUST still mark 'exploit'
    const sceneDecayKeep = createScene();
    const vfxSpyKeep = vi.spyOn(sceneDecayKeep.vfx, 'trigger');
    const sfxSpyKeep = vi.spyOn(sceneDecayKeep.audio, 'playElementalCombatSfx');
    const vuln2Ally = makeUnit({
      instanceId: 'ally_1',
      element: 'wood',
      isActive: true,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 2, duration: 2, tone: 'debuff' }],
    });
    sceneDecayKeep.triggerFeedbackForStep(
      makeBattleRunState(enemyEotSim),
      makeVm(makeBattleView({ allies: [vuln1Ally], foes: [corrodeFumeFoe], recentEvents: enemyEotEvents })),
      makeBattleView({ allies: [vuln2Ally], foes: [corrodeFumeFoe] }),
    );
    expect((vfxSpyKeep.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyKeep.mock.calls[0]?.[0]?.isCrit).toBe(true);

    // 12a-iii: Ally starts with vulnerable: 0, enemy active skill stacks vulnerable: 2 mid-turn -> player EOT decays 2 -> 1 > 0 -> enemy on_turn_end advantage hit MUST mark 'exploit'
    const sceneMidTurnStack = createScene();
    const vfxSpyMid = vi.spyOn(sceneMidTurnStack.vfx, 'trigger');
    const sfxSpyMid = vi.spyOn(sceneMidTurnStack.audio, 'playElementalCombatSfx');
    const stackedEotEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 18, effectiveness: 'neutral', label: '18' },
      { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 14, effectiveness: 'advantage', label: '14' },
    ];
    const stackedEotSim: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_sulfur', damage: 18 } as unknown as SimEvent,
      { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 2 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 14 } as unknown as SimEvent,
    ];
    sceneMidTurnStack.triggerFeedbackForStep(
      makeBattleRunState(stackedEotSim),
      makeVm(makeBattleView({ allies: [vuln1Ally], foes: [corrodeFumeFoe], recentEvents: stackedEotEvents })),
      makeBattleView({ allies: [cleanAllyAfter], foes: [corrodeFumeFoe] }),
    );
    expect((vfxSpyMid.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyMid.mock.calls[1]?.[0]?.isCrit).toBe(true);

    // 12a-iv: Action-phase active hit into vulnerable: 1 ally still marks 'exploit', while same-turn subsequent enemy on_turn_end hit does NOT;
    //         and player on_turn_end hitting a vulnerable: 1 enemy still marks 'exploit' (enemy decays AFTER player EOT)
    const sceneOrder = createScene();
    const vfxSpyOrder = vi.spyOn(sceneOrder.vfx, 'trigger');
    const sfxSpyOrder = vi.spyOn(sceneOrder.audio, 'playElementalCombatSfx');
    const vuln1Foe = makeUnit({
      instanceId: 'foe_1',
      speciesId: 'corrode_fume',
      name: '瘴蚀兽',
      element: 'fire',
      isActive: true,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 1, tone: 'debuff' }],
    });
    const mixedOrderEvents: BattleEventView[] = [
      { id: 'sim_12_0', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 24, effectiveness: 'advantage', label: '24' },
      { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'advantage', label: '12' },
      { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 10, effectiveness: 'advantage', label: '10' },
    ];
    const mixedOrderSim: SimEvent[] = [
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'basic_strike', damage: 24 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_seep', damage: 12 } as unknown as SimEvent,
      { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 10 } as unknown as SimEvent,
    ];
    sceneOrder.triggerFeedbackForStep(
      makeBattleRunState(mixedOrderSim),
      makeVm(makeBattleView({ allies: [cleanAllyAfter], foes: [corrodeFumeFoe], recentEvents: mixedOrderEvents })),
      makeBattleView({ allies: [vuln1Ally], foes: [vuln1Foe] }),
    );
    expect((vfxSpyOrder.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyOrder.mock.calls[0]?.[0]?.isCrit).toBe(true);
    expect((vfxSpyOrder.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
    expect(sfxSpyOrder.mock.calls[1]?.[0]?.isCrit).toBe(true);
    expect((vfxSpyOrder.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
    expect(sfxSpyOrder.mock.calls[2]?.[0]?.isCrit).toBe(false);

    // 12b: hasPostDetonateDamage === true skill with mid-turn status_applied, opening-turn prevBattleView === null, and boss_phase_changed cleanse
    const postDetSkillId = 'test_post_detonate_strike';
    vi.resetModules();
    vi.doMock('../src/data/content-pack', async () => {
      const actual = await vi.importActual<typeof import('../src/data/content-pack')>(
        '../src/data/content-pack',
      );
      return {
        ...actual,
        CONTENT_PACK: {
          ...actual.CONTENT_PACK,
          skills: [
            ...actual.CONTENT_PACK.skills,
            {
              id: postDetSkillId,
              name: '蚀裂余击',
              description: '测试用先引爆再普攻技能',
              element: 'water' as const,
              clan: 'corrode' as const,
              trigger: 'active' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'corrode',
                  from: 'target' as const,
                  consumeAll: true,
                  powerPerStack: 10,
                  bonusEffect: 'damage' as const,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
          ],
        },
      };
    });

    try {
      const { ExploreScene: ReloadedExploreScene } = await import('../src/scenes/ExploreScene');
      const createReloadedScene = (): SceneInternals =>
        new ReloadedExploreScene() as unknown as SceneInternals;

      const ally = makeUnit({ instanceId: 'ally_1', element: 'water', isActive: true });
      const cleanFoe = makeUnit({ instanceId: 'foe_1', element: 'fire', isActive: true, statuses: [] });
      const postDetEvents: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 28, effectiveness: 'neutral', label: '28' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 14, effectiveness: 'neutral', label: '14' },
      ];
      const midTurnApplySim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetSkillId, damage: 28 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetSkillId, damage: 14 } as unknown as SimEvent,
      ];

      // 12b-i: prevBattleView has corrode=0; mid-turn status_applied(corrode) before cast -> hit #1 'detonate' (isCrit: true), hit #2 undefined (isCrit: false)
      const scenePostDetMid = createReloadedScene();
      const vfxMidDet = vi.spyOn(scenePostDetMid.vfx, 'trigger');
      const sfxMidDet = vi.spyOn(scenePostDetMid.audio, 'playElementalCombatSfx');
      scenePostDetMid.triggerFeedbackForStep(
        makeBattleRunState(midTurnApplySim),
        makeVm(makeBattleView({ allies: [ally], foes: [cleanFoe], recentEvents: postDetEvents })),
        makeBattleView({ allies: [ally], foes: [cleanFoe] }),
      );
      expect((vfxMidDet.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxMidDet.mock.calls[0]?.[0]?.isCrit).toBe(true);
      expect((vfxMidDet.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxMidDet.mock.calls[1]?.[0]?.isCrit).toBe(false);

      // 12b-ii: Opening turn (prevBattleView === null) with prior status_applied -> hit #1 'detonate', hit #2 undefined;
      //         without prior status_applied -> single post-detonate plain hit remains undefined
      const scenePostDetOpenHit = createReloadedScene();
      const vfxOpenHit = vi.spyOn(scenePostDetOpenHit.vfx, 'trigger');
      const sfxOpenHit = vi.spyOn(scenePostDetOpenHit.audio, 'playElementalCombatSfx');
      scenePostDetOpenHit.triggerFeedbackForStep(
        makeBattleRunState(midTurnApplySim),
        makeVm(makeBattleView({ allies: [ally], foes: [cleanFoe], recentEvents: postDetEvents })),
        null,
      );
      expect((vfxOpenHit.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxOpenHit.mock.calls[0]?.[0]?.isCrit).toBe(true);
      expect((vfxOpenHit.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxOpenHit.mock.calls[1]?.[0]?.isCrit).toBe(false);

      const scenePostDetOpenPlain = createReloadedScene();
      const vfxOpenPlain = vi.spyOn(scenePostDetOpenPlain.vfx, 'trigger');
      const sfxOpenPlain = vi.spyOn(scenePostDetOpenPlain.audio, 'playElementalCombatSfx');
      const plainOnlyEvents: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 14, effectiveness: 'neutral', label: '14' },
      ];
      const plainOnlySim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetSkillId, damage: 14 } as unknown as SimEvent,
      ];
      scenePostDetOpenPlain.triggerFeedbackForStep(
        makeBattleRunState(plainOnlySim),
        makeVm(makeBattleView({ allies: [ally], foes: [cleanFoe], recentEvents: plainOnlyEvents })),
        null,
      );
      expect((vfxOpenPlain.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxOpenPlain.mock.calls[0]?.[0]?.isCrit).toBe(false);

      // 12b-iii: Boss starts with corrode=2, non-interrupt boss_phase_changed cleanses it before cast -> post-detonate plain hit MUST NOT mark 'detonate'
      const scenePostDetCleanse = createReloadedScene();
      const vfxCleanse = vi.spyOn(scenePostDetCleanse.vfx, 'trigger');
      const sfxCleanse = vi.spyOn(scenePostDetCleanse.audio, 'playElementalCombatSfx');
      const corrodedBoss = makeUnit({
        instanceId: 'boss_1',
        name: '渊蚀主',
        element: 'fire',
        isActive: true,
        isBoss: true,
        hp: 200,
        maxHp: 300,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'debuff' }],
      });
      const cleanseEvents: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'boss_1', value: 14, effectiveness: 'neutral', label: '14' },
      ];
      const cleanseSim: SimEvent[] = [
        {
          type: 'boss_phase_changed',
          bossUid: 'boss_1',
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 50,
          spdDelta: 2,
        } as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'boss_1', skillId: postDetSkillId, damage: 14 } as unknown as SimEvent,
      ];
      scenePostDetCleanse.triggerFeedbackForStep(
        makeBattleRunState(cleanseSim),
        makeVm(makeBattleView({ allies: [ally], foes: [{ ...corrodedBoss, statuses: [], shield: 50 }], recentEvents: cleanseEvents })),
        makeBattleView({ allies: [ally], foes: [corrodedBoss] }),
      );
      expect((vfxCleanse.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxCleanse.mock.calls[0]?.[0]?.isCrit).toBe(false);
    } finally {
      vi.doUnmock('../src/data/content-pack');
      vi.resetModules();
    }
  });

  it('13. [Audit b3e4af64 P2-3/P2-4] preserves enemy EOT vulnerable exploits (pre-damage/vuln-only/echo-promotion) and deducts prior detonate consumption before post-detonate plain hits', async () => {
    const eotVulnBeforeDmgSkillId = 'test_eot_vuln_before_dmg';
    const postDetCorrodeSkillId = 'test_post_detonate_corrode_p24';
    const postDetEmberSelfSkillId = 'test_post_detonate_ember_self_p24';
    const shieldDetBeforeDmgSkillId = 'test_shield_det_before_dmg_p24';
    const shieldDetReapplyBeforeDmgSkillId = 'test_shield_det_reapply_before_dmg_p25';
    const shieldDetTargetReapplySkillId = 'test_shield_det_target_reapply_p25';
    const shieldDetAoeReapplySkillId = 'test_shield_det_aoe_reapply_p1';
    const shieldDetAoe2HitReapplySkillId = 'test_shield_det_aoe_2hit_reapply_p1';
    const partialDetCorrodeOnBreakSkillId = 'test_partial_det_corrode_on_break_p2';
    vi.resetModules();
    vi.doMock('../src/data/content-pack', async () => {
      const actual = await vi.importActual<typeof import('../src/data/content-pack')>(
        '../src/data/content-pack',
      );
      return {
        ...actual,
        CONTENT_PACK: {
          ...actual.CONTENT_PACK,
          skills: [
            ...actual.CONTENT_PACK.skills,
            {
              id: eotVulnBeforeDmgSkillId,
              name: '夜末裂甲',
              description: '测试用敌方回合末先挂易伤再伤害技能',
              element: 'fire' as const,
              clan: 'corrode' as const,
              trigger: 'on_turn_end' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 10,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'apply_status' as const,
                  statusId: 'vulnerable',
                  stacks: 1,
                  target: 'target' as const,
                },
                { kind: 'damage' as const, power: 10 },
              ],
            },
            {
              id: postDetCorrodeSkillId,
              name: '蚀裂余击',
              description: '测试用先引爆腐蚀再普攻技能',
              element: 'water' as const,
              clan: 'corrode' as const,
              trigger: 'active' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'corrode',
                  from: 'target' as const,
                  consumeAll: true,
                  powerPerStack: 10,
                  bonusEffect: 'damage' as const,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
            {
              id: postDetEmberSelfSkillId,
              name: '余烬残击',
              description: '测试用先引爆自身余烬再普攻技能',
              element: 'fire' as const,
              clan: 'ember' as const,
              trigger: 'active' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'ember',
                  from: 'self' as const,
                  consumeAll: true,
                  powerPerStack: 10,
                  bonusEffect: 'damage' as const,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
            {
              id: shieldDetBeforeDmgSkillId,
              name: '护烬先盾后击',
              description: '测试用0前置伤害护盾引爆后接伤害技能',
              element: 'fire' as const,
              clan: 'ember' as const,
              trigger: 'active' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'ember',
                  from: 'self' as const,
                  consumeAll: true,
                  powerPerStack: 8,
                  bonusEffect: 'shield' as const,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
            {
              id: shieldDetReapplyBeforeDmgSkillId,
              name: '护烬重燃打击',
              description: '测试用先盾引爆烬再补2层烬后接伤害技能',
              element: 'fire' as const,
              clan: 'ember' as const,
              trigger: 'active' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'ember',
                  from: 'self' as const,
                  consumeAll: true,
                  powerPerStack: 8,
                  bonusEffect: 'shield' as const,
                },
                {
                  kind: 'apply_status' as const,
                  target: 'self' as const,
                  statusId: 'ember',
                  stacks: 2,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
            {
              id: shieldDetTargetReapplySkillId,
              name: '蚀盾重蚀打击',
              description: '测试用先盾引爆目标蚀再补2层蚀后接伤害技能',
              element: 'water' as const,
              clan: 'corrode' as const,
              trigger: 'active' as const,
              target: 'enemy_single' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'corrode',
                  from: 'target' as const,
                  consumeAll: true,
                  powerPerStack: 8,
                  bonusEffect: 'shield' as const,
                },
                {
                  kind: 'apply_status' as const,
                  target: 'target' as const,
                  statusId: 'corrode',
                  stacks: 2,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
            {
              id: shieldDetAoeReapplySkillId,
              name: '群蚀盾重蚀扫击',
              description: '测试用群体先盾引爆蚀再群体补2层蚀后接伤害技能',
              element: 'water' as const,
              clan: 'corrode' as const,
              trigger: 'active' as const,
              target: 'enemy_all' as const,
              effect: 'damage' as const,
              power: 12,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'corrode',
                  from: 'target' as const,
                  consumeAll: true,
                  powerPerStack: 8,
                  bonusEffect: 'shield' as const,
                },
                {
                  kind: 'apply_status' as const,
                  target: 'enemy_all' as const,
                  statusId: 'corrode',
                  stacks: 2,
                },
                { kind: 'damage' as const, power: 12 },
              ],
            },
            {
              id: shieldDetAoe2HitReapplySkillId,
              name: '群蚀盾双段重蚀扫击',
              description: '测试用群体先盾引爆蚀再群体补2层蚀后接2段伤害技能',
              element: 'water' as const,
              clan: 'corrode' as const,
              trigger: 'active' as const,
              target: 'enemy_all' as const,
              effect: 'damage' as const,
              power: 10,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'corrode',
                  from: 'target' as const,
                  consumeAll: true,
                  powerPerStack: 8,
                  bonusEffect: 'shield' as const,
                },
                {
                  kind: 'apply_status' as const,
                  target: 'enemy_all' as const,
                  statusId: 'corrode',
                  stacks: 2,
                },
                { kind: 'damage' as const, power: 10, hits: 2 },
              ],
            },
            {
              id: partialDetCorrodeOnBreakSkillId,
              name: '蚀裂碎盾追击',
              description: '测试用非清空局部引爆目标1层蚀的破盾被动',
              element: 'water' as const,
              clan: 'corrode' as const,
              trigger: 'on_break' as const,
              target: 'enemy_all' as const,
              effect: 'damage' as const,
              power: 10,
              cost: { type: 'none' as const, amount: 0 },
              effects: [
                {
                  kind: 'detonate_status' as const,
                  statusId: 'corrode',
                  from: 'target' as const,
                  consumeAll: false,
                  powerPerStack: 6,
                  bonusEffect: 'damage' as const,
                },
              ],
            },
          ],
        },
      };
    });

    try {
      const { ExploreScene: ReloadedExploreScene } = await import('../src/scenes/ExploreScene');
      const createReloadedScene = (): SceneInternals =>
        new ReloadedExploreScene() as unknown as SceneInternals;

      // --- 13a-i: [P2-3 Path A1] Enemy on_turn_end [apply_status(vulnerable, 1), damage] must NOT lose its fresh vulnerable to player EOT decay ---
      const cleanWoodAlly = makeUnit({
        instanceId: 'ally_1',
        element: 'wood',
        isActive: true,
        statuses: [],
      });
      const vuln1WoodAlly = makeUnit({
        instanceId: 'ally_1',
        element: 'wood',
        isActive: true,
        statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 1, tone: 'debuff' }],
      });
      const fireFoe1 = makeUnit({
        instanceId: 'foe_1',
        speciesId: 'corrode_fume',
        name: '瘴蚀兽',
        element: 'fire',
        isActive: true,
      });
      const fireFoe2 = makeUnit({
        instanceId: 'foe_2',
        speciesId: 'corrode_fume',
        name: '瘴蚀兽乙',
        element: 'fire',
        isActive: false,
        row: 'back',
      });

      const sceneA1 = createReloadedScene();
      const vfxA1 = vi.spyOn(sceneA1.vfx, 'trigger');
      const sfxA1 = vi.spyOn(sceneA1.audio, 'playElementalCombatSfx');
      const a1Events: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 18, effectiveness: 'advantage', label: '18' },
      ];
      const a1Sim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: eotVulnBeforeDmgSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneA1.triggerFeedbackForStep(
        makeBattleRunState(a1Sim),
        makeVm(makeBattleView({ allies: [vuln1WoodAlly], foes: [fireFoe1], recentEvents: a1Events })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1] }),
      );
      expect((vfxA1.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
      expect(sfxA1.mock.calls[0]?.[0]?.isCrit).toBe(true);

      // Even if post-turn view omits statuses (e.g. gameover / stale mock) or action-phase also applied vulnerable: 1,
      // pre-damage enemy on_turn_end vulnerable still highlights 'exploit' via skill-effect boundary detection.
      const sceneA1Boundary = createReloadedScene();
      const vfxA1Boundary = vi.spyOn(sceneA1Boundary.vfx, 'trigger');
      const a1BoundaryEvents: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 18, effectiveness: 'neutral', label: '18' },
        { id: 'sim_12_3', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 18, effectiveness: 'advantage', label: '18' },
      ];
      const a1BoundarySim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_sulfur', damage: 18 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 1 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: eotVulnBeforeDmgSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneA1Boundary.triggerFeedbackForStep(
        makeBattleRunState(a1BoundarySim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1], recentEvents: a1BoundaryEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1] }),
      );
      expect((vfxA1Boundary.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');

      // --- 13a-ii: [P2-3 Path A2] Prior enemy on_turn_end only applies vulnerable: 1, next enemy on_turn_end (corrode_seep) hits ally with advantage ---
      const sceneA2 = createReloadedScene();
      const vfxA2 = vi.spyOn(sceneA2.vfx, 'trigger');
      const sfxA2 = vi.spyOn(sceneA2.audio, 'playElementalCombatSfx');
      const a2Events: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_1', value: 16, effectiveness: 'advantage', label: '16' },
      ];
      const a2Sim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_2', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 16 } as unknown as SimEvent,
      ];
      sceneA2.triggerFeedbackForStep(
        makeBattleRunState(a2Sim),
        makeVm(makeBattleView({ allies: [vuln1WoodAlly], foes: [fireFoe1, fireFoe2], recentEvents: a2Events })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1, fireFoe2] }),
      );
      expect((vfxA2.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
      expect(sfxA2.mock.calls[0]?.[0]?.isCrit).toBe(true);

      // --- 13a-iii: Control — action-phase vulnerable: 1 decays 1 -> 0 before enemy on_turn_end (corrode_seep) ---
      const sceneA3 = createReloadedScene();
      const vfxA3 = vi.spyOn(sceneA3.vfx, 'trigger');
      const sfxA3 = vi.spyOn(sceneA3.audio, 'playElementalCombatSfx');
      const a3Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 18, effectiveness: 'neutral', label: '18' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 14, effectiveness: 'advantage', label: '14' },
      ];
      const a3Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_sulfur', damage: 18 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 14 } as unknown as SimEvent,
      ];
      sceneA3.triggerFeedbackForStep(
        makeBattleRunState(a3Sim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1], recentEvents: a3Events })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1] }),
      );
      expect((vfxA3.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxA3.mock.calls[1]?.[0]?.isCrit).toBe(false);

      // --- 13b-i: [P2-3 Path B] Player EOT echo_discharge triggers enemy on_break counter KO -> promoted substitute keeps vulnerable: 1 ---
      const sceneB1 = createReloadedScene();
      const vfxB1 = vi.spyOn(sceneB1.vfx, 'trigger');
      const sfxB1 = vi.spyOn(sceneB1.audio, 'playElementalCombatSfx');
      const frontAlly = makeUnit({ instanceId: 'ally_1', element: 'water', isActive: true, row: 'front', hp: 10, maxHp: 100, statuses: [] });
      const benchVulnAlly = makeUnit({
        instanceId: 'ally_2',
        element: 'wood',
        isActive: false,
        row: 'back',
        hp: 100,
        maxHp: 100,
        statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 1, tone: 'debuff' }],
      });
      const b1Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'echo_discharge', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: null, label: '回声 12' },
        { id: 'sim_12_1', kind: 'shield_break', sourceId: 'ally_1', targetId: 'foe_1', value: 0, effectiveness: null, label: '破盾' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 20, effectiveness: 'neutral', label: '20' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_2', value: 16, effectiveness: 'advantage', label: '16' },
      ];
      const b1Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_discharge', damage: 12 } as unknown as SimEvent,
        { type: 'shield_broken', targetUid: 'foe_1' } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'uni_root_crack', damage: 20 } as unknown as SimEvent,
        { type: 'unit_fainted', uid: 'ally_1', side: 'player' } as unknown as SimEvent,
        { type: 'active_switched', fromIndex: 0, toIndex: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_2', skillId: 'corrode_seep', damage: 16 } as unknown as SimEvent,
      ];
      sceneB1.triggerFeedbackForStep(
        makeBattleRunState(b1Sim),
        makeVm(
          makeBattleView({
            allies: [{ ...frontAlly, hp: 0, isActive: false }, { ...benchVulnAlly, isActive: true, row: 'front' }],
            foes: [fireFoe1],
            recentEvents: b1Events,
          }),
        ),
        makeBattleView({ allies: [frontAlly, benchVulnAlly], foes: [{ ...fireFoe1, shield: 10 }] }),
      );
      expect((vfxB1.mock.calls[3]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
      expect(sfxB1.mock.calls[1]?.[0]?.isCrit).toBe(true);

      // --- 13b-ii: Control — voluntary switch_active echo_discharge (no player faint) does NOT skip player EOT decay on switched-in ally ---
      const sceneB2 = createReloadedScene();
      const vfxB2 = vi.spyOn(sceneB2.vfx, 'trigger');
      const sfxB2 = vi.spyOn(sceneB2.audio, 'playElementalCombatSfx');
      const b2Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'echo_discharge', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: null, label: '回声 12' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_2', value: 14, effectiveness: 'advantage', label: '14' },
      ];
      const b2Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'echo_discharge', damage: 12 } as unknown as SimEvent,
        { type: 'active_switched', fromIndex: 0, toIndex: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_2', skillId: 'corrode_seep', damage: 14 } as unknown as SimEvent,
      ];
      sceneB2.triggerFeedbackForStep(
        makeBattleRunState(b2Sim),
        makeVm(
          makeBattleView({
            allies: [{ ...frontAlly, isActive: false, row: 'back' }, { ...benchVulnAlly, isActive: true, row: 'front', statuses: [] }],
            foes: [fireFoe1],
            recentEvents: b2Events,
          }),
        ),
        makeBattleView({ allies: [frontAlly, benchVulnAlly], foes: [fireFoe1] }),
      );
      expect((vfxB2.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxB2.mock.calls[0]?.[0]?.isCrit).toBe(false);

      // --- 13c-i: [P2-4] Prior corrode_bloom clears corrode: 2 -> 0 -> subsequent [detonate_status(corrode), damage] plain hit MUST NOT mark 'detonate' ---
      const sceneC1 = createReloadedScene();
      const vfxC1 = vi.spyOn(sceneC1.vfx, 'trigger');
      const sfxC1 = vi.spyOn(sceneC1.audio, 'playElementalCombatSfx');
      const ally1 = makeUnit({ instanceId: 'ally_1', element: 'water', isActive: true });
      const ally2 = makeUnit({ instanceId: 'ally_2', element: 'water', isActive: false, row: 'back' });
      const corrodedFoe = makeUnit({
        instanceId: 'foe_1',
        element: 'fire',
        isActive: true,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'debuff' }],
      });
      const c1Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 28, effectiveness: 'neutral', label: '28' },
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 14, effectiveness: 'neutral', label: '14' },
      ];
      const c1Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_bloom', damage: 28 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_2', targetUid: 'foe_1', skillId: postDetCorrodeSkillId, damage: 14 } as unknown as SimEvent,
      ];
      sceneC1.triggerFeedbackForStep(
        makeBattleRunState(c1Sim),
        makeVm(makeBattleView({ allies: [ally1, ally2], foes: [{ ...corrodedFoe, statuses: [] }], recentEvents: c1Events })),
        makeBattleView({ allies: [ally1, ally2], foes: [corrodedFoe] }),
      );
      expect((vfxC1.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC1.mock.calls[0]?.[0]?.isCrit).toBe(true);
      expect((vfxC1.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC1.mock.calls[1]?.[0]?.isCrit).toBe(false);

      // --- 13c-ii: [P2-4] Partial consumption (corrode_gall consumeAll: false) on corrode: 2 leaves 1 stack -> next post-detonate skill STILL detonates; on corrode: 1 clears -> 0 ---
      const sceneC2Keep = createReloadedScene();
      const vfxC2Keep = vi.spyOn(sceneC2Keep.vfx, 'trigger');
      const c2KeepEvents: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 14, effectiveness: 'neutral', label: '14' },
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 20, effectiveness: 'neutral', label: '20' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 18, effectiveness: 'neutral', label: '18' },
        { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c2KeepSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_gall', damage: 14 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_gall', damage: 20 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_2', targetUid: 'foe_1', skillId: postDetCorrodeSkillId, damage: 18 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_2', targetUid: 'foe_1', skillId: postDetCorrodeSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC2Keep.triggerFeedbackForStep(
        makeBattleRunState(c2KeepSim),
        makeVm(makeBattleView({ allies: [ally1, ally2], foes: [{ ...corrodedFoe, statuses: [] }], recentEvents: c2KeepEvents })),
        makeBattleView({ allies: [ally1, ally2], foes: [corrodedFoe] }),
      );
      expect((vfxC2Keep.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect((vfxC2Keep.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect((vfxC2Keep.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect((vfxC2Keep.mock.calls[3]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();

      const sceneC2Zero = createReloadedScene();
      const vfxC2Zero = vi.spyOn(sceneC2Zero.vfx, 'trigger');
      const corrode1Foe = {
        ...corrodedFoe,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 1, duration: 2, tone: 'debuff' as const }],
      };
      const c2ZeroEvents: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 14, effectiveness: 'neutral', label: '14' },
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c2ZeroSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_gall', damage: 14 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'corrode_gall', damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_2', targetUid: 'foe_1', skillId: postDetCorrodeSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC2Zero.triggerFeedbackForStep(
        makeBattleRunState(c2ZeroSim),
        makeVm(makeBattleView({ allies: [ally1, ally2], foes: [{ ...corrode1Foe, statuses: [] }], recentEvents: c2ZeroEvents })),
        makeBattleView({ allies: [ally1, ally2], foes: [corrode1Foe] }),
      );
      expect((vfxC2Zero.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();

      // --- 13c-iii: [P2-4] Self-detonate (ember_pyre consumeAll: true, from: 'self') clears caster ember: 2 -> 0 before post-detonate self skill ---
      const sceneC3 = createReloadedScene();
      const vfxC3 = vi.spyOn(sceneC3.vfx, 'trigger');
      const sfxC3 = vi.spyOn(sceneC3.audio, 'playElementalCombatSfx');
      const emberAlly = makeUnit({
        instanceId: 'ally_1',
        element: 'fire',
        isActive: true,
        statuses: [{ id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' }],
      });
      const c3Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16, effectiveness: 'neutral', label: '16' },
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 24, effectiveness: 'neutral', label: '24' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c3Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'ember_pyre', damage: 16 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'ember_pyre', damage: 24 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetEmberSelfSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC3.triggerFeedbackForStep(
        makeBattleRunState(c3Sim),
        makeVm(makeBattleView({ allies: [{ ...emberAlly, statuses: [] }], foes: [fireFoe1], recentEvents: c3Events })),
        makeBattleView({ allies: [emberAlly], foes: [fireFoe1] }),
      );
      expect((vfxC3.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect((vfxC3.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect((vfxC3.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC3.mock.calls[2]?.[0]?.isCrit).toBe(false);

      // --- 13c-iv: [P2-4] Shield-conversion detonate (ember_char consumeAll: true, from: 'self') also clears ember: 2 -> 0 before post-detonate self skill ---
      const sceneC4 = createReloadedScene();
      const vfxC4 = vi.spyOn(sceneC4.vfx, 'trigger');
      const sfxC4 = vi.spyOn(sceneC4.audio, 'playElementalCombatSfx');
      const c4Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 15, effectiveness: 'neutral', label: '15' },
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c4Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: 'ember_char', damage: 15 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetEmberSelfSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC4.triggerFeedbackForStep(
        makeBattleRunState(c4Sim),
        makeVm(makeBattleView({ allies: [{ ...emberAlly, statuses: [] }], foes: [fireFoe1], recentEvents: c4Events })),
        makeBattleView({ allies: [emberAlly], foes: [fireFoe1] }),
      );
      expect((vfxC4.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect((vfxC4.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC4.mock.calls[1]?.[0]?.isCrit).toBe(false);

      // --- 13a-iv: [Audit 9568a795 P2] Lethal enemy EOT wipe (state.phase === 'gameover', vm.battle === null) preserves exploit highlight ---
      const sceneA4 = createReloadedScene();
      const vfxA4 = vi.spyOn(sceneA4.vfx, 'trigger');
      const sfxA4 = vi.spyOn(sceneA4.audio, 'playElementalCombatSfx');
      const wipedVulnWoodAlly = makeUnit({
        instanceId: 'ally_1',
        element: 'wood',
        isActive: true,
        hp: 0,
        maxHp: 100,
        statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 1, tone: 'debuff' }],
      });
      const a4Events: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'foe_2', targetId: 'ally_1', value: 16, effectiveness: 'advantage', label: '16' },
      ];
      const a4Sim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'vulnerable', stacks: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_2', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 16 } as unknown as SimEvent,
        { type: 'unit_fainted', uid: 'ally_1', side: 'player' } as unknown as SimEvent,
        { type: 'phase_changed', from: 'battle', to: 'gameover' } as unknown as SimEvent,
      ];
      const outroBattleA4 = makeBattleView({
        allies: [wipedVulnWoodAlly],
        foes: [fireFoe1, fireFoe2],
        recentEvents: a4Events,
      });
      (sceneA4 as unknown as { battleOutroView: BattleView | null }).battleOutroView = outroBattleA4;
      const prevBattleA4 = makeBattleView({ allies: [cleanWoodAlly], foes: [fireFoe1, fireFoe2] });
      const gameoverVmA4: UiViewModel = {
        ...makeVm(prevBattleA4),
        phase: 'gameover',
        battle: null,
        party: [wipedVulnWoodAlly],
      };
      const gameoverStateA4: RunState = {
        ...makeBattleRunState(a4Sim),
        phase: 'gameover',
        battle: null,
      };
      sceneA4.triggerFeedbackForStep(gameoverStateA4, gameoverVmA4, prevBattleA4);
      expect((vfxA4.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('exploit');
      expect(sfxA4.mock.calls[0]?.[0]?.isCrit).toBe(true);

      // --- 13c-v: [Audit 9568a795 P2] Non-offensive [detonate_status(shield), damage] (baseDamageHitsBeforeDetonate === 0) deducts ember: 2 -> 0 ---
      const sceneC5 = createReloadedScene();
      const vfxC5 = vi.spyOn(sceneC5.vfx, 'trigger');
      const sfxC5 = vi.spyOn(sceneC5.audio, 'playElementalCombatSfx');
      const c5Events: BattleEventView[] = [
        { id: 'sim_12_0', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c5Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetBeforeDmgSkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetEmberSelfSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC5.triggerFeedbackForStep(
        makeBattleRunState(c5Sim),
        makeVm(makeBattleView({ allies: [{ ...emberAlly, statuses: [] }], foes: [fireFoe1], recentEvents: c5Events })),
        makeBattleView({ allies: [emberAlly], foes: [fireFoe1] }),
      );
      expect((vfxC5.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect((vfxC5.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC5.mock.calls[1]?.[0]?.isCrit).toBe(false);

      // --- 13c-vi: [RedTeam 5640f7dd Bug 3] [detonate_status(shield, consumeAll:true), apply_status(same,+2), damage] must NOT wipe the post-detonate +2 stacks ---
      const sceneC6 = createReloadedScene();
      const vfxC6 = vi.spyOn(sceneC6.vfx, 'trigger');
      const sfxC6 = vi.spyOn(sceneC6.audio, 'playElementalCombatSfx');
      const c6Events: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16, effectiveness: 'neutral', label: '16' },
        { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c6Sim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'ally_1', statusId: 'ember', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetReapplyBeforeDmgSkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetEmberSelfSkillId, damage: 16 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetEmberSelfSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC6.triggerFeedbackForStep(
        makeBattleRunState(c6Sim),
        makeVm(makeBattleView({ allies: [{ ...emberAlly, statuses: [] }], foes: [fireFoe1], recentEvents: c6Events })),
        makeBattleView({ allies: [emberAlly], foes: [fireFoe1] }),
      );
      expect((vfxC6.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      // Hit 1 of postDetEmberSelfSkillId MUST still get 'detonate' because post-detonate +2 ember was preserved!
      expect((vfxC6.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC6.mock.calls[1]?.[0]?.isCrit).toBe(true);
      expect((vfxC6.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();

      // Target-owned variant: [detonate_status(corrode, target, shield, consumeAll:true), apply_status(target, corrode, +2), damage]
      const sceneC7 = createReloadedScene();
      const vfxC7 = vi.spyOn(sceneC7.vfx, 'trigger');
      const sfxC7 = vi.spyOn(sceneC7.audio, 'playElementalCombatSfx');
      const corrodeFoe = makeUnit({
        instanceId: 'foe_1',
        element: 'fire',
        isActive: true,
        hp: 100,
        maxHp: 100,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 3, tone: 'debuff' }],
      });
      const c7Events: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 16, effectiveness: 'neutral', label: '16' },
        { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
      ];
      const c7Sim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetTargetReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetCorrodeSkillId, damage: 16 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: postDetCorrodeSkillId, damage: 12 } as unknown as SimEvent,
      ];
      sceneC7.triggerFeedbackForStep(
        makeBattleRunState(c7Sim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [{ ...corrodeFoe, statuses: [] }], recentEvents: c7Events })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe] }),
      );
      expect((vfxC7.mock.calls[0]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect((vfxC7.mock.calls[1]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC7.mock.calls[1]?.[0]?.isCrit).toBe(true);
      expect((vfxC7.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();

      // --- 13c-vii: [RedTeam 6bc9cd06 P1 Triggers A/B/C] AoE [detonate(corrode, target, shield, consumeAll:true), apply_status(enemy_all, corrode, +2), damage] ---
      // Trigger A: foe_1 faints mid-wave (unit_fainted between foe_1 hit and foe_2 hit) -> foe_2 MUST keep reapplied +2 corrode!
      const corrodeFoe2 = makeUnit({
        instanceId: 'foe_2',
        element: 'fire',
        isActive: false,
        row: 'back',
        hp: 100,
        maxHp: 100,
        statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 3, tone: 'debuff' }],
      });
      const sceneC8A = createReloadedScene();
      const vfxC8A = vi.spyOn(sceneC8A.vfx, 'trigger');
      const sfxC8A = vi.spyOn(sceneC8A.audio, 'playElementalCombatSfx');
      const c8AEvents: BattleEventView[] = [
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 18, effectiveness: 'neutral', label: '18' },
      ];
      const c8ASim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'unit_fainted', uid: 'foe_1', side: 'enemy' } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneC8A.triggerFeedbackForStep(
        makeBattleRunState(c8ASim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [{ ...corrodeFoe, hp: 0, statuses: [] }, { ...corrodeFoe2, statuses: [] }], recentEvents: c8AEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe, corrodeFoe2] }),
      );
      expect((vfxC8A.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC8A.mock.calls[2]?.[0]?.isCrit).toBe(true);

      // Trigger B: foe_1 triggers mid-wave on_hit passive attack_resolved before foe_2 is hit -> foe_2 MUST keep reapplied +2 corrode!
      const sceneC8B = createReloadedScene();
      const vfxC8B = vi.spyOn(sceneC8B.vfx, 'trigger');
      const sfxC8B = vi.spyOn(sceneC8B.audio, 'playElementalCombatSfx');
      const c8BEvents: BattleEventView[] = [
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_3', kind: 'hit', sourceId: 'foe_1', targetId: 'ally_1', value: 8, effectiveness: 'neutral', label: '8' },
        { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 18, effectiveness: 'neutral', label: '18' },
      ];
      const c8BSim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'foe_1', targetUid: 'ally_1', skillId: 'corrode_seep', damage: 8 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneC8B.triggerFeedbackForStep(
        makeBattleRunState(c8BSim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [{ ...corrodeFoe, statuses: [] }, { ...corrodeFoe2, statuses: [] }], recentEvents: c8BEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe, corrodeFoe2] }),
      );
      expect((vfxC8B.mock.calls[3]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC8B.mock.calls[3]?.[0]?.isCrit).toBe(true);

      // Trigger C: foe_1 shield_broken triggers mid-wave pure-status on_break (+1 corrode to foe_2), then -1 EOT corrode tick -> foe_2 MUST retain 2+1-1 = 2 stacks (NOT 1-1 = 0) and trigger 'detonate'!
      const sceneC8C = createReloadedScene();
      const vfxC8C = vi.spyOn(sceneC8C.vfx, 'trigger');
      const sfxC8C = vi.spyOn(sceneC8C.audio, 'playElementalCombatSfx');
      const c8CEvents: BattleEventView[] = [
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_7', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 18, effectiveness: 'neutral', label: '18' },
      ];
      const c8CSim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'shield_broken', targetUid: 'foe_1' } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 1 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneC8C.triggerFeedbackForStep(
        makeBattleRunState(c8CSim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [{ ...corrodeFoe, statuses: [] }, { ...corrodeFoe2, statuses: [] }], recentEvents: c8CEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe, corrodeFoe2] }),
      );
      expect((vfxC8C.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC8C.mock.calls[2]?.[0]?.isCrit).toBe(true);

      // --- 13c-viii: [RedTeam e3f52ac5 P1 Repro 1 & Repro 2 + P2] ---
      // Repro 1: Single-target [detonate(shield, consumeAll:true), apply_status(+2), damage] cast twice by same actor (foe_1 then foe_2)
      // with intervening status_applied(foe_2, +2): Cast #2 consumes pre-Cast-#2 +2 -> 0, reapplies +2 -> 2, then two EOT ticks (-2 -> 0).
      // Must NOT reuse Cast #1 firstHitIdx to miscount pre-Cast-#2 +2 as post-detonate reapply!
      const cleanFoe1 = makeUnit({ instanceId: 'foe_1', element: 'fire', isActive: true, hp: 100, maxHp: 100, statuses: [] });
      const cleanFoe2 = makeUnit({ instanceId: 'foe_2', element: 'fire', isActive: false, row: 'back', hp: 100, maxHp: 100, statuses: [] });
      const sceneC9A = createReloadedScene();
      const vfxC9A = vi.spyOn(sceneC9A.vfx, 'trigger');
      const sfxC9A = vi.spyOn(sceneC9A.audio, 'playElementalCombatSfx');
      const c9AEvents: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_7', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 16, effectiveness: 'neutral', label: '16' },
      ];
      const c9ASim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetTargetReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetTargetReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 16 } as unknown as SimEvent,
      ];
      sceneC9A.triggerFeedbackForStep(
        makeBattleRunState(c9ASim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2], recentEvents: c9AEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2] }),
      );
      expect((vfxC9A.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC9A.mock.calls[2]?.[0]?.isCrit).toBe(false);

      // Repro 2: Intervening boss_phase_changed between Cast #1 (foe_1) and Cast #2 (foe_2 boss) MUST NOT skip Cast #2 consumption!
      const sceneC9B = createReloadedScene();
      const vfxC9B = vi.spyOn(sceneC9B.vfx, 'trigger');
      const sfxC9B = vi.spyOn(sceneC9B.audio, 'playElementalCombatSfx');
      const c9BEvents: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_8', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 16, effectiveness: 'neutral', label: '16' },
      ];
      const c9BSim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetTargetReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'boss_phase_changed', bossUid: 'foe_2', phase: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetTargetReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 16 } as unknown as SimEvent,
      ];
      sceneC9B.triggerFeedbackForStep(
        makeBattleRunState(c9BSim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2], recentEvents: c9BEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2] }),
      );
      expect((vfxC9B.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC9B.mock.calls[2]?.[0]?.isCrit).toBe(false);

      // [P2]: AoE mid-wave partial detonate (consumeAll: false, -1) on foe_2 between foe_1 hit and foe_2 hit
      // foe_2 starts with 2 -> AoE consumes 2->0, reapplies +2 -> mid-wave partial detonate consumes 1 (2->1) -> EOT tick (1->0) -> NO false 'detonate'!
      const sceneC9C = createReloadedScene();
      const vfxC9C = vi.spyOn(sceneC9C.vfx, 'trigger');
      const sfxC9C = vi.spyOn(sceneC9C.audio, 'playElementalCombatSfx');
      const c9CEvents: BattleEventView[] = [
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 10, effectiveness: 'neutral', label: '10' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_7', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 16, effectiveness: 'neutral', label: '16' },
      ];
      const c9CSim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'shield_broken', targetUid: 'foe_1' } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: partialDetCorrodeOnBreakSkillId, damage: 10 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 16 } as unknown as SimEvent,
      ];
      sceneC9C.triggerFeedbackForStep(
        makeBattleRunState(c9CSim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2], recentEvents: c9CEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe, corrodeFoe2] }),
      );
      expect((vfxC9C.mock.calls[3]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC9C.mock.calls[3]?.[0]?.isCrit).toBe(false);

      // --- 13c-ix: [RedTeam 4d127b2a P1 #1, P1 #2, P2 #3] ---
      // [P1 #1]: Multi-hit AoE (hits: 2) must NOT reset priorCastFirstHitIdxByKey on foe_1 hit #2 and wipe foe_2's reapplied +2 corrode!
      const sceneC10A = createReloadedScene();
      const vfxC10A = vi.spyOn(sceneC10A.vfx, 'trigger');
      const sfxC10A = vi.spyOn(sceneC10A.audio, 'playElementalCombatSfx');
      const c10AEvents: BattleEventView[] = [
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 10, effectiveness: 'neutral', label: '10' },
        { id: 'sim_12_3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 10, effectiveness: 'neutral', label: '10' },
        { id: 'sim_12_4', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 10, effectiveness: 'neutral', label: '10' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 10, effectiveness: 'neutral', label: '10' },
        { id: 'sim_12_6', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 18, effectiveness: 'neutral', label: '18' },
      ];
      const c10ASim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoe2HitReapplySkillId, damage: 10 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoe2HitReapplySkillId, damage: 10 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoe2HitReapplySkillId, damage: 10 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoe2HitReapplySkillId, damage: 10 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneC10A.triggerFeedbackForStep(
        makeBattleRunState(c10ASim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2], recentEvents: c10AEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe, corrodeFoe2] }),
      );
      expect((vfxC10A.mock.calls[4]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC10A.mock.calls.at(-1)?.[0]?.isCrit).toBe(true);

      // [P1 #2]: Mid-wave consumeAll:true detonate WITH post-detonate reapply (+2) must emit -1 cleanse sentinel so outer AoE does NOT double-deduct!
      const sceneC10B = createReloadedScene();
      const vfxC10B = vi.spyOn(sceneC10B.vfx, 'trigger');
      const sfxC10B = vi.spyOn(sceneC10B.audio, 'playElementalCombatSfx');
      const c10BEvents: BattleEventView[] = [
        { id: 'sim_12_2', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_6', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_7', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 18, effectiveness: 'neutral', label: '18' },
      ];
      const c10BSim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'shield_broken', targetUid: 'foe_1' } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetTargetReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 18 } as unknown as SimEvent,
      ];
      sceneC10B.triggerFeedbackForStep(
        makeBattleRunState(c10BSim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2], recentEvents: c10BEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [corrodeFoe, corrodeFoe2] }),
      );
      expect((vfxC10B.mock.calls[3]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBe('detonate');
      expect(sfxC10B.mock.calls.at(-1)?.[0]?.isCrit).toBe(true);

      // [P2 #3]: AoE Cast #1 (foe_1) -> boss_phase_changed(foe_2) -> pre-Cast-#2 +2 -> AoE Cast #2 (foe_2) -> two EOT ticks -> NO false 'detonate'
      // Exercises post-action boundary clearing of priorCastFirstHitIdxByKey on AoE skills directly!
      const sceneC10C = createReloadedScene();
      const vfxC10C = vi.spyOn(sceneC10C.vfx, 'trigger');
      const sfxC10C = vi.spyOn(sceneC10C.audio, 'playElementalCombatSfx');
      const c10CEvents: BattleEventView[] = [
        { id: 'sim_12_1', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_1', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_5', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 12, effectiveness: 'neutral', label: '12' },
        { id: 'sim_12_8', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_2', value: 16, effectiveness: 'neutral', label: '16' },
      ];
      const c10CSim: SimEvent[] = [
        { type: 'status_applied', targetUid: 'foe_1', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_1', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'boss_phase_changed', bossUid: 'foe_2', phase: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'status_applied', targetUid: 'foe_2', statusId: 'corrode', stacks: 2 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: shieldDetAoeReapplySkillId, damage: 12 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'status_damage', targetUid: 'foe_2', statusId: 'corrode', damage: 6 } as unknown as SimEvent,
        { type: 'attack_resolved', actorUid: 'ally_1', targetUid: 'foe_2', skillId: postDetCorrodeSkillId, damage: 16 } as unknown as SimEvent,
      ];
      sceneC10C.triggerFeedbackForStep(
        makeBattleRunState(c10CSim),
        makeVm(makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2], recentEvents: c10CEvents })),
        makeBattleView({ allies: [cleanWoodAlly], foes: [cleanFoe1, cleanFoe2] }),
      );
      expect((vfxC10C.mock.calls[2]?.[1] as VfxTriggerContext | undefined)?.tacticalHighlight).toBeUndefined();
      expect(sfxC10C.mock.calls[2]?.[0]?.isCrit).toBe(false);
    } finally {
      vi.doUnmock('../src/data/content-pack');
      vi.resetModules();
    }
  });
});
