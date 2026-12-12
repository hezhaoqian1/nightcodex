import { describe, expect, it, vi } from 'vitest';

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
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type CreatureInstance,
  type Input as SimInput,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView } from '../src/ui/viewModel';
import {
  decideBossBattleAction,
  prepareFloor3BossCheckpoint,
} from '../tools/playtest/boss-capture';
import {
  BattleUiMirror,
  computeBattleTabPresses,
  getActiveSkillSlots,
  hasAutoBackRowSnipeDivergence,
  resolveSkillDispatchTargetIndex,
  type BotActionPlan,
} from '../tools/playtest/strategy';

interface ExploreSceneTargetAccess {
  isPreview: boolean;
  runState: RunState | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  resolveSelectedTargetIndex(battle: BattleView | null): number;
  cycleBattleTarget(): void;
  refreshViewModel: () => void;
  redrawStage: () => void;
}

function mkUnit(
  uid: string,
  speciesId: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown speciesId in test fixture: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    row,
    level: 3,
    maxHp: sp.baseStats.maxHp,
    hp: sp.baseStats.maxHp,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    shield: 0,
    weakness: 0,
    charge: 0,
    maxCharge: 4,
    hostility: 0,
    skillIds: [...sp.skillIds],
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function makeBossBattleState(params: {
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState?: NonNullable<BattleState['bossState']>;
  readonly encounterId?: string;
}): RunState {
  const base = createRun(42, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_rust' }, { speciesId: 'seal_stele' }],
    content: CONTENT_PACK,
    maxFloors: 5,
    shrineChoiceMode: true,
    sanctuaryMode: true,
  });
  const boss = params.enemies[0];
  const defaultBossState: NonNullable<BattleState['bossState']> = {
    archetypeId: 'f3_abyss',
    bossUid: boss?.uid ?? 'boss_abyss_0',
    phase: 2,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 1,
    summonCount: 1,
    charge: null,
  };
  const battle: BattleState = {
    encounterId: params.encounterId ?? 'enc_f3_boss_abyss',
    isBoss: true,
    turn: 4,
    enemies: [...params.enemies],
    enemyIntents: [],
    pactTargetUid: boss?.uid ?? 'boss_abyss_0',
    pactFactors: {
      weakness: 0,
      sameClanCount: 0,
      hostility: 0,
      chanceBp: 0,
      breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition: null,
      conditionMet: false,
    },
    pactAttempts: 0,
    maxPactAttempts: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    awaitingAction: 'player',
    skillCooldowns: {},
    bossState: params.bossState ?? defaultBossState,
  };
  return {
    ...base,
    floor: 3,
    phase: 'battle',
    party: {
      ...base.party,
      members: [...params.party],
      activeIndex: params.activeIndex ?? 0,
    },
    battle,
  };
}

function createHeadlessExploreScene(): ExploreSceneTargetAccess {
  const scene = new ExploreScene() as unknown as ExploreSceneTargetAccess;
  scene.isPreview = false;
  scene.refreshViewModel = () => {};
  scene.redrawStage = () => {};
  return scene;
}

interface BilateralReplayResult {
  readonly tabCount: number;
  readonly sceneSelectedTargetIndex: number;
  readonly sceneHasManualTargetSelection: boolean;
  readonly domInput: SimInput;
  readonly shadowNextState: RunState;
  readonly domNextState: RunState;
}

/**
 * Replays a `decideBossBattleAction` plan's exact key sequence directly through live
 * `ExploreScene.cycleBattleTarget()`, `ExploreScene.resolveSelectedTargetIndex()`, and
 * `resolveSkillDispatchTargetIndex()`, then asserts 1:1 bilateral parity against `mirror`
 * and `plan.simInput`.
 */
function replayPlanOnLiveExploreScene(
  scene: ExploreSceneTargetAccess,
  state: RunState,
  startSelectedIdx: number,
  startManual: boolean,
  plan: BotActionPlan,
): BilateralReplayResult {
  scene.runState = state;
  scene.selectedTargetIndex = startSelectedIdx;
  scene.hasManualTargetSelection = startManual;

  const vmBefore = projectRunStateToViewModel(state, { content: CONTENT_PACK });
  scene.resolveSelectedTargetIndex(vmBefore.battle);

  let tabCount = 0;
  let actionKey: string | null = null;
  for (const key of plan.keys) {
    if (key === 'Tab') {
      tabCount += 1;
      scene.cycleBattleTarget();
    } else {
      actionKey = key;
    }
  }

  let domInput: SimInput;
  if (actionKey === 'Digit1' || actionKey === 'Digit2' || actionKey === 'Digit3') {
    domInput = {
      type: 'switch_active',
      memberIndex: Number.parseInt(actionKey.slice(5), 10) - 1,
    };
  } else {
    const active = state.party.members[state.party.activeIndex];
    if (active === undefined) {
      throw new Error('replayPlanOnLiveExploreScene: missing active party member');
    }
    const slots = getActiveSkillSlots(active);
    const slotPos = actionKey === 'KeyJ' ? 0 : actionKey === 'KeyK' ? 1 : actionKey === 'KeyL' ? 2 : -1;
    const slot = slots[slotPos];
    if (slot === undefined) {
      throw new Error(`replayPlanOnLiveExploreScene: unmapped action key ${String(actionKey)}`);
    }
    const vmAfterTabs = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const resolvedIdx = scene.resolveSelectedTargetIndex(vmAfterTabs.battle);
    const targetIndex = resolveSkillDispatchTargetIndex({
      ...(slot.rowTarget !== undefined ? { skillRowTarget: slot.rowTarget } : {}),
      selectedTargetIndex: resolvedIdx,
      hasManualTargetSelection: scene.hasManualTargetSelection,
    });
    domInput = {
      type: 'use_skill',
      skillIndex: slot.skillIndex,
      ...(targetIndex !== undefined ? { targetIndex } : {}),
    };
  }

  const shadowNextState = step(state, plan.simInput, CONTENT_PACK);
  const domNextState = step(state, domInput, CONTENT_PACK);

  return {
    tabCount,
    sceneSelectedTargetIndex: scene.selectedTargetIndex,
    sceneHasManualTargetSelection: scene.hasManualTargetSelection,
    domInput,
    shadowNextState,
    domNextState,
  };
}

describe('[QA-BossCapture-R105TabDrift][P1] boss-capture decideBossBattleAction bilateral R105 Tab parity', () => {
  it('1. f3_abyss with echo_eave unlocked targeting back add emits 2 Tabs (Tab 1 locks front boss, Tab 2 cycles to back add) with 100% ExploreScene parity', () => {
    const state = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 2,
          skillIds: ['echo_bell', 'corrode_dissolve', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
          hp: 260,
          maxHp: 300,
          shield: 0,
        }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', {
          hp: 18,
          maxHp: 70,
          shield: 20,
        }),
      ],
    });

    expect(hasAutoBackRowSnipeDivergence(state, state.battle!.enemies, 0, false)).toBe(true);
    expect(computeBattleTabPresses(state, state.battle!.enemies, 0, 1, false)).toBe(2);

    const mirror = new BattleUiMirror();
    const plan = decideBossBattleAction(state, mirror);
    const scene = createHeadlessExploreScene();
    const replay = replayPlanOnLiveExploreScene(scene, state, 0, false, plan);

    expect(replay.tabCount).toBe(2);
    expect(plan.keys).toEqual(['Tab', 'Tab', 'KeyK']);
    expect(plan.simInput).toEqual({ type: 'use_skill', skillIndex: 1, targetIndex: 1 });
    expect(mirror.selectedTargetIndex).toBe(1);
    expect(mirror.hasManualTargetSelection).toBe(true);
    expect(replay.sceneSelectedTargetIndex).toBe(mirror.selectedTargetIndex);
    expect(replay.sceneHasManualTargetSelection).toBe(mirror.hasManualTargetSelection);
    expect(replay.domInput).toEqual(plan.simInput);
    expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));
    expect(replay.domNextState.battle?.enemies[1]?.hp ?? 0).toBe(0);
  });

  it('2. unlocked front-boss manual-lock with echo_bell emits 1 Tab to lock front boss (and 0 Tabs when auto-sniping back add scores higher)', () => {
    // 2a: Front boss is at lethal HP (18 HP — survives turn-end echo discharge, dies to direct echo_bell)
    // while back add is healthy -> locking front boss 0 with 1 Tab (`['Tab', 'KeyJ']`, `targetIndex: 0`)
    // kills the boss directly for the +650 kill bonus and avoids the boss counterattack!
    const lockFrontState = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 0,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
          hp: 18,
          maxHp: 300,
          shield: 0,
        }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', {
          hp: 75,
          maxHp: 75,
          shield: 0,
        }),
      ],
    });

    expect(hasAutoBackRowSnipeDivergence(lockFrontState, lockFrontState.battle!.enemies, 0, false)).toBe(true);
    expect(computeBattleTabPresses(lockFrontState, lockFrontState.battle!.enemies, 0, 0, false)).toBe(1);

    const mirrorLock = new BattleUiMirror();
    const lockPlan = decideBossBattleAction(lockFrontState, mirrorLock);
    const scene = createHeadlessExploreScene();
    const lockReplay = replayPlanOnLiveExploreScene(scene, lockFrontState, 0, false, lockPlan);

    expect(lockReplay.tabCount).toBe(1);
    expect(lockPlan.keys).toEqual(['Tab', 'KeyJ']);
    expect(lockPlan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    expect(mirrorLock.selectedTargetIndex).toBe(0);
    expect(mirrorLock.hasManualTargetSelection).toBe(true);
    expect(lockReplay.sceneSelectedTargetIndex).toBe(mirrorLock.selectedTargetIndex);
    expect(lockReplay.sceneHasManualTargetSelection).toBe(mirrorLock.hasManualTargetSelection);
    expect(lockReplay.domInput).toEqual(lockPlan.simInput);
    expect(stateHash(lockReplay.domNextState)).toBe(stateHash(lockReplay.shadowNextState));
    expect(lockReplay.domNextState.battle?.enemies[0]?.hp ?? 0).toBe(0);
    expect(
      lockReplay.domNextState.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === 'boss_abyss_0',
      ),
    ).toBe(true);

    // 2b: Complementary auto-snipe preference: when killing the back add interrupts `clear_adds`
    // while front boss is healthy, unlocked `echo_bell` MUST stay at 0 Tabs (`['KeyJ']`,
    // `targetIndex: undefined`, `hasManualTargetSelection: false`) instead of wasting 2 Tabs.
    const autoSnipeState = makeBossBattleState({
      encounterId: 'enc_f3_boss_fume',
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 0,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_fume_0', 'corrode_fume', 'front', {
          hp: 260,
          maxHp: 300,
          shield: 20,
        }),
        mkUnit('add_moss_1', 'corrode_moss', 'back', {
          hp: 10,
          maxHp: 70,
          shield: 0,
        }),
      ],
      bossState: {
        archetypeId: 'f3_fume',
        bossUid: 'boss_fume_0',
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: {
          ultimateId: 'fume_blight',
          element: 'wood',
          targetRow: 'all',
          basePower: 40,
          pierceShield: true,
          remainingTurns: 1,
          totalTurns: 2,
          interruptKinds: ['clear_adds'],
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 1,
        },
      },
    });

    const mirrorAuto = new BattleUiMirror();
    const autoPlan = decideBossBattleAction(autoSnipeState, mirrorAuto);
    const autoReplay = replayPlanOnLiveExploreScene(scene, autoSnipeState, 0, false, autoPlan);

    expect(autoReplay.tabCount).toBe(0);
    expect(autoPlan.keys).toEqual(['KeyJ']);
    expect(autoPlan.simInput).toEqual({ type: 'use_skill', skillIndex: 0 });
    expect(mirrorAuto.selectedTargetIndex).toBe(0);
    expect(mirrorAuto.hasManualTargetSelection).toBe(false);
    expect(autoReplay.sceneSelectedTargetIndex).toBe(mirrorAuto.selectedTargetIndex);
    expect(autoReplay.sceneHasManualTargetSelection).toBe(mirrorAuto.hasManualTargetSelection);
    expect(autoReplay.domInput).toEqual(autoPlan.simInput);
    expect(stateHash(autoReplay.domNextState)).toBe(stateHash(autoReplay.shadowNextState));
    expect(autoReplay.domNextState.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
  });

  it('3. already-locked hasManualTargetSelection=true with echo_eave emits 1 Tab (no extra divergence Tab) to reach back add', () => {
    const state = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 0,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
          hp: 260,
          maxHp: 300,
          shield: 20,
        }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', {
          hp: 20,
          maxHp: 70,
          shield: 0,
        }),
      ],
    });

    expect(hasAutoBackRowSnipeDivergence(state, state.battle!.enemies, 0, true)).toBe(false);
    expect(computeBattleTabPresses(state, state.battle!.enemies, 0, 1, true)).toBe(1);

    const mirror = new BattleUiMirror();
    mirror.selectedTargetIndex = 0;
    mirror.hasManualTargetSelection = true;

    const plan = decideBossBattleAction(state, mirror);
    const scene = createHeadlessExploreScene();
    const replay = replayPlanOnLiveExploreScene(scene, state, 0, true, plan);

    expect(replay.tabCount).toBe(1);
    expect(plan.keys).toEqual(['Tab', 'KeyJ']);
    expect(plan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 1 });
    expect(mirror.selectedTargetIndex).toBe(1);
    expect(mirror.hasManualTargetSelection).toBe(true);
    expect(replay.sceneSelectedTargetIndex).toBe(mirror.selectedTargetIndex);
    expect(replay.sceneHasManualTargetSelection).toBe(mirror.hasManualTargetSelection);
    expect(replay.domInput).toEqual(plan.simInput);
    expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));
    expect(replay.domNextState.battle?.enemies[1]?.hp ?? 0).toBe(0);
  });

  it('4. non-back-snipe unit (seal_stele) unlocked on front boss emits 1 Tab to target back add with 100% ExploreScene parity', () => {
    const state = makeBossBattleState({
      party: [
        mkUnit('p_stele', 'seal_stele', 'front', {
          hp: 104,
          maxHp: 104,
          charge: 0,
          skillIds: ['seal_etch', 'seal_bulwark', 'seal_rebound'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
          hp: 260,
          maxHp: 300,
          shield: 20,
        }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', {
          hp: 12,
          maxHp: 70,
          shield: 0,
        }),
      ],
    });

    expect(hasAutoBackRowSnipeDivergence(state, state.battle!.enemies, 0, false)).toBe(false);
    expect(computeBattleTabPresses(state, state.battle!.enemies, 0, 1, false)).toBe(1);

    const mirror = new BattleUiMirror();
    const plan = decideBossBattleAction(state, mirror);
    const scene = createHeadlessExploreScene();
    const replay = replayPlanOnLiveExploreScene(scene, state, 0, false, plan);

    expect(replay.tabCount).toBe(1);
    expect(plan.keys).toEqual(['Tab', 'KeyJ']);
    expect(plan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 1 });
    expect(mirror.selectedTargetIndex).toBe(1);
    expect(mirror.hasManualTargetSelection).toBe(true);
    expect(replay.sceneSelectedTargetIndex).toBe(mirror.selectedTargetIndex);
    expect(replay.sceneHasManualTargetSelection).toBe(mirror.hasManualTargetSelection);
    expect(replay.domInput).toEqual(plan.simInput);
    expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));
    expect(replay.domNextState.battle?.enemies[1]?.hp ?? 0).toBe(0);
  });

  it('5. 3-enemy living array (Boss + 2 adds) and dead-middle array emit exact R105 divergence Tabs with 100% ExploreScene parity', () => {
    const scene = createHeadlessExploreScene();

    // 5a: [frontBoss(0), backAdd1(1, healthy), backAdd2(2, lethal)] with unmodified echo_eave unlocked.
    // Auto-snipe (0 Tabs) hits backAdd1(1) without killing; reaching backAdd2(2) kills it for +950!
    // Must emit 3 Tabs (Tab 1 locks 0, Tab 2 -> 1, Tab 3 -> 2).
    const threeLivingState = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 0,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', { hp: 260, maxHp: 300, shield: 12 }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', { hp: 75, maxHp: 75, shield: 0 }),
        mkUnit('add_silt_2', 'corrode_silt', 'back', { hp: 10, maxHp: 75, shield: 0 }),
      ],
    });

    expect(hasAutoBackRowSnipeDivergence(threeLivingState, threeLivingState.battle!.enemies, 0, false)).toBe(true);
    expect(computeBattleTabPresses(threeLivingState, threeLivingState.battle!.enemies, 0, 2, false)).toBe(3);

    const mirror3 = new BattleUiMirror();
    const plan3 = decideBossBattleAction(threeLivingState, mirror3);
    const replay3 = replayPlanOnLiveExploreScene(scene, threeLivingState, 0, false, plan3);

    expect(replay3.tabCount).toBe(3);
    expect(plan3.keys).toEqual(['Tab', 'Tab', 'Tab', 'KeyJ']);
    expect(plan3.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 2 });
    expect(mirror3.selectedTargetIndex).toBe(2);
    expect(mirror3.hasManualTargetSelection).toBe(true);
    expect(replay3.sceneSelectedTargetIndex).toBe(mirror3.selectedTargetIndex);
    expect(replay3.sceneHasManualTargetSelection).toBe(mirror3.hasManualTargetSelection);
    expect(replay3.domInput).toEqual(plan3.simInput);
    expect(stateHash(replay3.domNextState)).toBe(stateHash(replay3.shadowNextState));
    expect(replay3.domNextState.battle?.enemies[2]?.hp ?? 0).toBe(0);

    // 5b: Same 3-enemy layout when ALREADY manually locked on 0 -> 2 Tabs (0 -> 1 -> 2, no extra lock Tab)
    const mirror3Locked = new BattleUiMirror();
    mirror3Locked.selectedTargetIndex = 0;
    mirror3Locked.hasManualTargetSelection = true;
    const plan3Locked = decideBossBattleAction(threeLivingState, mirror3Locked);
    const replay3Locked = replayPlanOnLiveExploreScene(scene, threeLivingState, 0, true, plan3Locked);

    expect(replay3Locked.tabCount).toBe(2);
    expect(plan3Locked.keys).toEqual(['Tab', 'Tab', 'KeyJ']);
    expect(plan3Locked.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 2 });
    expect(mirror3Locked.selectedTargetIndex).toBe(2);
    expect(mirror3Locked.hasManualTargetSelection).toBe(true);
    expect(replay3Locked.sceneSelectedTargetIndex).toBe(mirror3Locked.selectedTargetIndex);
    expect(replay3Locked.sceneHasManualTargetSelection).toBe(mirror3Locked.hasManualTargetSelection);
    expect(replay3Locked.domInput).toEqual(plan3Locked.simInput);
    expect(stateHash(replay3Locked.domNextState)).toBe(stateHash(replay3Locked.shadowNextState));

    // 5c: Dead-middle 4-slot enemy array [frontBoss(0), deadAdd(1), backAdd1(2), backAdd2(3, lethal)]
    // Living indices = [0, 2, 3]; unlocked echo_eave must emit 3 Tabs (lock 0 -> skip dead 1 to 2 -> 3).
    const deadMiddleState = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 0,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', { hp: 260, maxHp: 300, shield: 12 }),
        mkUnit('add_dead_1', 'corrode_silt', 'back', { hp: 0, maxHp: 75, shield: 0 }),
        mkUnit('add_silt_2', 'corrode_silt', 'back', { hp: 75, maxHp: 75, shield: 0 }),
        mkUnit('add_silt_3', 'corrode_silt', 'back', { hp: 10, maxHp: 75, shield: 0 }),
      ],
    });
    const mirrorDeadMid = new BattleUiMirror();
    const planDeadMid = decideBossBattleAction(deadMiddleState, mirrorDeadMid);
    const replayDeadMid = replayPlanOnLiveExploreScene(scene, deadMiddleState, 0, false, planDeadMid);

    expect(replayDeadMid.tabCount).toBe(3);
    expect(planDeadMid.keys).toEqual(['Tab', 'Tab', 'Tab', 'KeyJ']);
    expect(planDeadMid.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 3 });
    expect(mirrorDeadMid.selectedTargetIndex).toBe(3);
    expect(mirrorDeadMid.hasManualTargetSelection).toBe(true);
    expect(replayDeadMid.sceneSelectedTargetIndex).toBe(mirrorDeadMid.selectedTargetIndex);
    expect(replayDeadMid.sceneHasManualTargetSelection).toBe(mirrorDeadMid.hasManualTargetSelection);
    expect(replayDeadMid.domInput).toEqual(planDeadMid.simInput);
    expect(stateHash(replayDeadMid.domNextState)).toBe(stateHash(replayDeadMid.shadowNextState));

    // 5d: Non-divergence manual-lock wrap-around: selected foe is back-row index 1 (dead front 0,
    // healthy backAdd 0, lethal backAdd 1) with echo_eave unlocked (`hasAutoBackRowSnipeDivergence === false`).
    // Auto-snipe (0 Tabs) hits first living back foe (index 0); manually locking selected index 1 requires
    // `livingIndices.length === 2` wrap-around Tabs (`1 -> 0 -> 1`)!
    const twoBackWrapState = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 0,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('add_back_0', 'corrode_silt', 'back', { hp: 75, maxHp: 75, shield: 0 }),
        mkUnit('add_back_1', 'corrode_silt', 'back', { hp: 18, maxHp: 75, shield: 0 }),
      ],
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: 'add_back_0',
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 1,
        summonCount: 1,
        charge: null,
      },
    });
    expect(hasAutoBackRowSnipeDivergence(twoBackWrapState, twoBackWrapState.battle!.enemies, 1, false)).toBe(false);
    expect(computeBattleTabPresses(twoBackWrapState, twoBackWrapState.battle!.enemies, 1, 1, false)).toBe(2);

    const mirrorWrap = new BattleUiMirror();
    mirrorWrap.selectedTargetIndex = 1;
    mirrorWrap.hasManualTargetSelection = false;
    const planWrap = decideBossBattleAction(twoBackWrapState, mirrorWrap);
    const replayWrap = replayPlanOnLiveExploreScene(scene, twoBackWrapState, 1, false, planWrap);

    expect(replayWrap.tabCount).toBe(2);
    expect(planWrap.keys).toEqual(['Tab', 'Tab', 'KeyJ']);
    expect(planWrap.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 1 });
    expect(mirrorWrap.selectedTargetIndex).toBe(1);
    expect(mirrorWrap.hasManualTargetSelection).toBe(true);
    expect(replayWrap.sceneSelectedTargetIndex).toBe(mirrorWrap.selectedTargetIndex);
    expect(replayWrap.sceneHasManualTargetSelection).toBe(mirrorWrap.hasManualTargetSelection);
    expect(replayWrap.domInput).toEqual(planWrap.simInput);
    expect(stateHash(replayWrap.domNextState)).toBe(stateHash(replayWrap.shadowNextState));
  });

  it('6. target-independent AoE (echo_shatter) and self/ally skills emit 0 Tabs and preserve unlocked mirror state even under R105 divergence', () => {
    const scene = createHeadlessExploreScene();

    // 6a: AoE `echo_shatter` (`enemy_all`) with heavy echo stacks on both front boss & back add
    const aoeState = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 92,
          maxHp: 92,
          charge: 3,
          skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
          hp: 240,
          maxHp: 300,
          statuses: [{ id: 'echo', stacks: 5, duration: 3 }],
        }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', {
          hp: 40,
          maxHp: 75,
          statuses: [{ id: 'echo', stacks: 5, duration: 3 }],
        }),
      ],
    });
    expect(hasAutoBackRowSnipeDivergence(aoeState, aoeState.battle!.enemies, 0, false)).toBe(true);

    const mirrorAoe = new BattleUiMirror();
    const aoePlan = decideBossBattleAction(aoeState, mirrorAoe);
    const aoeReplay = replayPlanOnLiveExploreScene(scene, aoeState, 0, false, aoePlan);

    expect(aoeReplay.tabCount).toBe(0);
    expect(aoePlan.keys).toEqual(['KeyK']);
    expect(aoePlan.simInput.type).toBe('use_skill');
    if (aoePlan.simInput.type === 'use_skill') {
      expect(aoePlan.simInput.skillIndex).toBe(1);
    }
    expect(mirrorAoe.selectedTargetIndex).toBe(0);
    expect(mirrorAoe.hasManualTargetSelection).toBe(false);
    expect(aoeReplay.sceneSelectedTargetIndex).toBe(mirrorAoe.selectedTargetIndex);
    expect(aoeReplay.sceneHasManualTargetSelection).toBe(mirrorAoe.hasManualTargetSelection);
    expect(aoeReplay.domInput).toEqual(aoePlan.simInput);
    expect(stateHash(aoeReplay.domNextState)).toBe(stateHash(aoeReplay.shadowNextState));

    // 6b: `self` skill (`seal_bulwark`) prevents gameover (-10000 penalty) under divergence -> 0 Tabs
    const selfSkillState = makeBossBattleState({
      party: [
        mkUnit('p_eave', 'echo_eave', 'front', {
          hp: 16,
          maxHp: 92,
          def: 9,
          shield: 0,
          charge: 0,
          skillIds: ['echo_bell', 'seal_bulwark', 'echo_wind'],
        }),
      ],
      enemies: [
        mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
          hp: 260,
          maxHp: 300,
          shield: 80,
          atk: 14,
          skillIds: ['corrode_spore'],
        }),
        mkUnit('add_silt_1', 'corrode_silt', 'back', {
          hp: 80,
          maxHp: 80,
          shield: 80,
          atk: 12,
          skillIds: ['corrode_spout'],
        }),
      ],
    });
    expect(hasAutoBackRowSnipeDivergence(selfSkillState, selfSkillState.battle!.enemies, 0, false)).toBe(true);

    const mirrorSelf = new BattleUiMirror();
    const selfPlan = decideBossBattleAction(selfSkillState, mirrorSelf);
    const selfReplay = replayPlanOnLiveExploreScene(scene, selfSkillState, 0, false, selfPlan);

    expect(selfReplay.tabCount).toBe(0);
    expect(selfPlan.keys).toEqual(['KeyK']);
    expect(mirrorSelf.selectedTargetIndex).toBe(0);
    expect(mirrorSelf.hasManualTargetSelection).toBe(false);
    expect(selfReplay.sceneSelectedTargetIndex).toBe(mirrorSelf.selectedTargetIndex);
    expect(selfReplay.sceneHasManualTargetSelection).toBe(mirrorSelf.hasManualTargetSelection);
    expect(selfReplay.domInput).toEqual(selfPlan.simInput);
    expect(stateHash(selfReplay.domNextState)).toBe(stateHash(selfReplay.shadowNextState));
  });

  it('7. real multi-turn f3_abyss & f3_fume boss simulations maintain 100% turn-by-turn ExploreScene bilateral parity', () => {
    const scene = createHeadlessExploreScene();
    for (const bossId of ['f3_abyss', 'f3_fume'] as const) {
      const cp = prepareFloor3BossCheckpoint(null, bossId);
      let state = step(cp.preBossState, { type: 'move', dir: cp.entryDir }, CONTENT_PACK);
      expect(state.phase).toBe('battle');

      const mirror = new BattleUiMirror();
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;

      let turns = 0;
      let sawMultiEnemyTurn = false;
      while (state.phase === 'battle' && turns < 35) {
        turns += 1;
        const livingCount =
          state.battle?.enemies.filter((e) => e != null && Number.isFinite(e.hp) && e.hp > 0).length ?? 0;
        if (livingCount >= 2) {
          sawMultiEnemyTurn = true;
        }
        const preSelected = scene.selectedTargetIndex;
        const preManual = scene.hasManualTargetSelection;
        const plan = decideBossBattleAction(state, mirror);
        const replay = replayPlanOnLiveExploreScene(scene, state, preSelected, preManual, plan);

        expect(replay.sceneSelectedTargetIndex).toBe(mirror.selectedTargetIndex);
        expect(replay.sceneHasManualTargetSelection).toBe(mirror.hasManualTargetSelection);
        expect(replay.domInput).toEqual(plan.simInput);
        expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));

        state = replay.shadowNextState;
        if (state.phase === 'battle' && state.battle !== null) {
          // Mirror post-turn refreshViewModel target normalization (identical to boss-capture.ts & ExploreScene.ts)
          const postVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
          scene.runState = state;
          scene.resolveSelectedTargetIndex(postVm.battle);
          mirror.resolveSelectedTargetIndex(state.battle);
          expect(scene.selectedTargetIndex).toBe(mirror.selectedTargetIndex);
          expect(scene.hasManualTargetSelection).toBe(mirror.hasManualTargetSelection);
        }
      }

      expect(sawMultiEnemyTurn).toBe(true);
      expect(state.phase).not.toBe('gameover');
    }
  });
});
