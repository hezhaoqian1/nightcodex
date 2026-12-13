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
import { findForbiddenTerm } from '../src/data/index';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type BossArchetypeId,
  type ContentPack,
  type CreatureInstance,
  type Input as SimInput,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';
import { decideBossBattleAction } from '../tools/playtest/boss-capture';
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

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

function assertCleanCoachCopy(stepTag: string, text: string, label: string): void {
  const combined = `${stepTag} ${text}`;
  expect(findForbiddenTerm(combined), `${label}: forbidden term`).toBeNull();
  expect(combined, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(combined, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(combined, `${label}: leaked undefined`).not.toContain('undefined');
  expect(combined, `${label}: leaked NaN`).not.toContain('NaN');
  expect(
    text.length,
    `${label}: coach text exceeds 90 chars (${text.length}): "${text}"`,
  ).toBeLessThanOrEqual(90);
}

function createHeadlessExploreScene(): ExploreSceneTargetAccess {
  const scene = new ExploreScene() as unknown as ExploreSceneTargetAccess;
  scene.isPreview = false;
  scene.refreshViewModel = () => {};
  scene.redrawStage = () => {};
  return scene;
}

function countLiveSceneTabsToTarget(
  state: RunState,
  startSelectedIdx: number,
  startManual: boolean,
  desiredIdx: number,
): number {
  const scene = createHeadlessExploreScene();
  scene.runState = state;
  scene.selectedTargetIndex = startSelectedIdx;
  scene.hasManualTargetSelection = startManual;
  const vm = projectRunStateToViewModel(state, {
    content: CONTENT_PACK,
    selectedTargetIndex: startSelectedIdx,
  });
  scene.resolveSelectedTargetIndex(vm.battle);

  for (let presses = 1; presses <= 8; presses += 1) {
    scene.cycleBattleTarget();
    if (scene.selectedTargetIndex === desiredIdx && scene.hasManualTargetSelection) {
      return presses;
    }
  }
  throw new Error(
    `ExploreScene.cycleBattleTarget never locked desiredIdx=${desiredIdx} from (${startSelectedIdx}, ${String(startManual)})`,
  );
}

function mkUnit(
  uid: string,
  speciesId: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
  content: ContentPack = CONTENT_PACK,
): CreatureInstance {
  const sp = content.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown speciesId in test fixture: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    row,
    level: 5,
    maxHp: sp.baseStats.maxHp,
    hp: sp.baseStats.maxHp,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    shield: sp.startingShield ?? 0,
    weakness: 0,
    charge: 0,
    maxCharge: 4,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    statuses: [],
    affixes: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function buildBossStateAndVm(params: {
  readonly archetypeId: BossArchetypeId;
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossUid: string;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly phaseThresholdsBp?: readonly number[];
  readonly bossShieldBroken?: boolean;
  readonly pactConditionMet?: boolean;
  readonly charge?: NonNullable<NonNullable<BattleState['bossState']>['charge']> | null;
  readonly selectedTargetIndex?: number;
  readonly hasManualTargetSelection?: boolean;
  readonly content?: ContentPack;
}): { readonly state: RunState; readonly vm: UiViewModel } {
  const content = params.content ?? CONTENT_PACK;
  const base = createRun(26013, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_rust' },
      { speciesId: 'seal_jade' },
    ],
    content,
    maxFloors: 5,
    shrineChoiceMode: true,
    sanctuaryMode: true,
  });
  const spec = getBossArchetypeSpec(params.archetypeId);
  const maxPhases = params.maxPhases ?? (spec?.maxPhases === 3 ? 3 : 2);
  const phase = params.phase ?? maxPhases;
  const boss = params.enemies.find((e) => e.uid === params.bossUid) ?? params.enemies[0]!;
  const bossSpecies = content.species.find((s) => s.id === boss.speciesId);
  const bondCondition = bossSpecies?.bondCondition ?? { kind: 'shield_broken' as const };
  const bossShieldBroken = params.bossShieldBroken ?? false;
  const conditionMet = params.pactConditionMet ?? (phase === maxPhases && bossShieldBroken);

  const battle: BattleState = {
    encounterId: `enc_${params.archetypeId}`,
    isBoss: true,
    turn: 4,
    enemies: [...params.enemies],
    enemyIntents: [],
    pactTargetUid: params.bossUid,
    pactFactors: {
      weakness: boss.weakness,
      sameClanCount: 0,
      hostility: boss.hostility,
      chanceBp: 5500,
      breakdown: { baseBp: 3500, weaknessBp: 2000, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition,
      conditionMet,
    },
    pactAttempts: 0,
    maxPactAttempts: 2,
    enemyShieldBroken: bossShieldBroken,
    brokenEnemyUids: bossShieldBroken ? [params.bossUid] : [],
    enemyAdvantageHits: 0,
    enemyEnrageStacks: 0,
    awaitingAction: 'player',
    skillCooldowns: {},
    bossState: {
      archetypeId: params.archetypeId,
      bossUid: params.bossUid,
      phase,
      maxPhases,
      phaseThresholdsBp:
        params.phaseThresholdsBp !== undefined
          ? [...params.phaseThresholdsBp]
          : maxPhases === 3
            ? [6500, 3000]
            : [5000],
      turnsSinceCharge: 1,
      summonCount: Math.max(0, params.enemies.length - 1),
      charge: params.charge ?? null,
    },
  };

  const state: RunState = {
    ...base,
    floor: maxPhases === 3 ? 5 : 3,
    phase: 'battle',
    party: {
      ...base.party,
      members: [...params.party],
      activeIndex: params.activeIndex ?? 0,
    },
    battle,
  };

  const vm = projectRunStateToViewModel(state, {
    content,
    ...(params.selectedTargetIndex !== undefined
      ? { selectedTargetIndex: params.selectedTargetIndex }
      : {}),
    ...(params.hasManualTargetSelection !== undefined
      ? { hasExplicitTarget: params.hasManualTargetSelection }
      : {}),
  });

  return { state, vm };
}

interface BilateralReplayResult {
  readonly tabCount: number;
  readonly sceneSelectedTargetIndex: number;
  readonly sceneHasManualTargetSelection: boolean;
  readonly domInput: SimInput;
  readonly shadowNextState: RunState;
  readonly domNextState: RunState;
}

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

describe('[R26-1][P1] Coach [Tab] count under [R105-Play-1] auto-back-snipe divergence', () => {
  it('1a (clear_adds): unlocked unit matches [R110-5] castability gate (charge=0 uncastable -> 1 Tab; charge=1 castable -> 0-Tab back-snipe on sole back add & 2-Tab multi-[Tab] on 2-add front guard) across live ExploreScene, computeBattleTabPresses, and coach', () => {
    // [J] corrode_rend (Metal, single-target) + [K] uni_jade_bolt (Wood, rowTarget='back', charge=1):
    // when charge=0, [K] is uncastable -> coach falls back to [J] (1 Tab straight to guard).
    // when charge=1 on sole back add, coach prefers direct 0-Tab back-snipe [K]; when a front guard (idx 1)
    // is the lowest-HP target alongside a back add (idx 2), coach targets front guard (idx 1) via [J] while
    // castable [K] triggers [R110-5] divergence on front Boss(0) -> 2 Tabs (先点击或连按 [Tab])!
    const sealJadeUncastable = mkUnit('p_seal_jade', 'seal_jade', 'front', {
      hp: 140,
      maxHp: 140,
      atk: 30,
      charge: 0, // [K] uni_jade_bolt uncastable under [R110-5] -> 1st Tab cycles 0 -> 1 directly
      skillIds: ['corrode_rend', 'uni_jade_bolt'],
    });
    const sealJadeCastable = mkUnit('p_seal_jade', 'seal_jade', 'front', {
      hp: 140,
      maxHp: 140,
      atk: 30,
      charge: 1, // [K] uni_jade_bolt castable -> 1st Tab locks front Boss(0), 2nd Tab cycles 0 -> 1
      skillIds: ['corrode_rend', 'uni_jade_bolt'],
    });
    const bench = mkUnit('p_bench', 'seal_stele', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const boss = mkUnit('boss_fume_0', 'corrode_fume', 'front', {
      hp: 200,
      maxHp: 240,
      shield: 0,
      element: 'fire',
    });
    const backAdd = mkUnit('add_moss_1', 'corrode_moss', 'back', {
      hp: 22,
      maxHp: 60,
      shield: 0,
    });
    const clearAddsCharge = {
      ultimateId: 'fume_blight',
      element: 'fire' as const,
      targetRow: 'all' as const,
      basePower: 42,
      pierceShield: true,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['clear_adds' as const],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
    };

    // [R110-5] Case 0: charge=0 -> [K] uni_jade_bolt uncastable -> 1 Tab straight to guard
    const uncastableFix = buildBossStateAndVm({
      archetypeId: 'f3_fume',
      party: [sealJadeUncastable, bench],
      enemies: [boss, backAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: clearAddsCharge,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(
      hasAutoBackRowSnipeDivergence(uncastableFix.state, uncastableFix.state.battle!.enemies, 0, false),
    ).toBe(false);
    expect(
      computeBattleTabPresses(uncastableFix.state, uncastableFix.state.battle!.enemies, 0, 1, false),
    ).toBe(1);
    expect(countLiveSceneTabsToTarget(uncastableFix.state, 0, false, 1)).toBe(1);
    const hintUncastable = resolveBossBattleTacticalHint(
      uncastableFix.state,
      uncastableFix.vm,
      CONTENT_PACK,
      false,
    );
    expect(hintUncastable).not.toBeNull();
    expect(hintUncastable!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
    expect(hintUncastable!.text).not.toContain('连按 [Tab]');
    const hintUncastableNoPack = resolveBossBattleTacticalHint(
      uncastableFix.state,
      uncastableFix.vm,
      undefined,
      false,
    );
    expect(hintUncastableNoPack).not.toBeNull();
    expect(hintUncastableNoPack!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
    expect(hintUncastableNoPack!.text).not.toContain('连按 [Tab]');

    // [R110-5] Case 1: charge=1 -> [K] uni_jade_bolt castable -> ExploreScene/strategy have back-snipe divergence (2 Tabs to cycle),
    // while Coach smartly recommends 0-Tab direct back-snipe [K] without requiring [Tab]!
    const { state, vm } = buildBossStateAndVm({
      archetypeId: 'f3_fume',
      party: [sealJadeCastable, bench],
      enemies: [boss, backAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: clearAddsCharge,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });

    // Live ExploreScene & strategy parity: 1st Tab locks front Boss(0), 2nd Tab moves 0 -> 1 (backAdd)
    expect(hasAutoBackRowSnipeDivergence(state, state.battle!.enemies, 0, false)).toBe(true);
    expect(computeBattleTabPresses(state, state.battle!.enemies, 0, 1, false)).toBe(2);
    expect(countLiveSceneTabsToTarget(state, 0, false, 1)).toBe(2);

    const hintUnlocked = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK, false);
    expect(hintUnlocked).not.toBeNull();
    expect(hintUnlocked!.stepTag).toBe('蓄力打断');
    expect(hintUnlocked!.highlightAction).toBe('skill1');
    expect(hintUnlocked!.text).not.toContain('[Tab]');
    assertCleanCoachCopy(hintUnlocked!.stepTag, hintUnlocked!.text, 'R26-1a seal_jade castable 0-tab');

    // [R110-5] Case 1b (2-add clear_adds positive multi-[Tab] coverage):
    // [frontBoss(0), frontAdd(1, hp=20), backAdd(2, hp=80)] -> coach targets frontAdd(1) via [J] (cyclicDelta=1).
    // charge=0 ([K] uncastable) -> 1 Tab -> 先按 [Tab] 切至护卫;
    // charge=1 ([K] castable)   -> 2 Tabs (1st Tab locks Boss 0, 2nd Tab -> frontAdd 1) -> 先点击或连按 [Tab] 切至护卫!
    const frontAddLow = mkUnit('add_front_low_1', 'corrode_rust', 'front', {
      hp: 20,
      maxHp: 70,
      shield: 0,
    });
    const backAddHeavy = mkUnit('add_back_heavy_2', 'corrode_moss', 'back', {
      hp: 80,
      maxHp: 80,
      shield: 0,
    });
    const twoAddUncastable = buildBossStateAndVm({
      archetypeId: 'f3_fume',
      party: [sealJadeUncastable, bench],
      enemies: [boss, frontAddLow, backAddHeavy],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: clearAddsCharge,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(
      computeBattleTabPresses(
        twoAddUncastable.state,
        twoAddUncastable.state.battle!.enemies,
        0,
        1,
        false,
      ),
    ).toBe(1);
    expect(countLiveSceneTabsToTarget(twoAddUncastable.state, 0, false, 1)).toBe(1);
    for (const pack of [CONTENT_PACK, undefined] as const) {
      const h = resolveBossBattleTacticalHint(
        twoAddUncastable.state,
        twoAddUncastable.vm,
        pack,
        false,
      );
      expect(h).not.toBeNull();
      expect(h!.highlightAction).toBeNull();
      expect(h!.text).toContain('先按 [Tab] 切至护卫');
      expect(h!.text).not.toContain('连按 [Tab]');
    }

    const twoAddCastable = buildBossStateAndVm({
      archetypeId: 'f3_fume',
      party: [sealJadeCastable, bench],
      enemies: [boss, frontAddLow, backAddHeavy],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: clearAddsCharge,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(
      hasAutoBackRowSnipeDivergence(
        twoAddCastable.state,
        twoAddCastable.state.battle!.enemies,
        0,
        false,
      ),
    ).toBe(true);
    expect(
      computeBattleTabPresses(
        twoAddCastable.state,
        twoAddCastable.state.battle!.enemies,
        0,
        1,
        false,
      ),
    ).toBe(2);
    expect(countLiveSceneTabsToTarget(twoAddCastable.state, 0, false, 1)).toBe(2);
    for (const pack of [CONTENT_PACK, undefined] as const) {
      const h = resolveBossBattleTacticalHint(
        twoAddCastable.state,
        twoAddCastable.vm,
        pack,
        false,
      );
      expect(h).not.toBeNull();
      expect(h!.stepTag).toBe('蓄力打断');
      expect(h!.highlightAction).toBeNull();
      expect(h!.text).toContain('先点击或连按 [Tab] 切至护卫');
      assertCleanCoachCopy(h!.stepTag, h!.text, `R26-1a 2-add castable pack=${String(pack !== undefined)}`);
    }

    // Control 1: once manually locked on Boss(0), only 1 Tab is needed -> singular 先按 [Tab]
    expect(computeBattleTabPresses(state, state.battle!.enemies, 0, 1, true)).toBe(1);
    expect(countLiveSceneTabsToTarget(state, 0, true, 1)).toBe(1);
    const hintLocked = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK, true);
    expect(hintLocked).not.toBeNull();
    expect(hintLocked!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
    expect(hintLocked!.text).not.toContain('连按 [Tab]');

    // Control 2: active unit with only a PASSIVE back-row skill (echo_wind) -> 1 Tab -> singular 先按 [Tab]
    const passiveOnlyLead = mkUnit('p_moss_passive', 'corrode_moss', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_spore', 'echo_wind'],
    });
    const passiveFix = buildBossStateAndVm({
      archetypeId: 'f3_fume',
      party: [passiveOnlyLead, bench],
      enemies: [boss, backAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: state.battle!.bossState!.charge,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(hasAutoBackRowSnipeDivergence(passiveFix.state, passiveFix.state.battle!.enemies, 0, false)).toBe(false);
    expect(computeBattleTabPresses(passiveFix.state, passiveFix.state.battle!.enemies, 0, 1, false)).toBe(1);
    expect(countLiveSceneTabsToTarget(passiveFix.state, 0, false, 1)).toBe(1);
    const hintPassive = resolveBossBattleTacticalHint(passiveFix.state, passiveFix.vm, CONTENT_PACK, false);
    expect(hintPassive).not.toBeNull();
    expect(hintPassive!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
    expect(hintPassive!.text).not.toContain('连按 [Tab]');

    // Control 3 ([R110-5] 3-slot boundary + cooldown): back-snipe in 4th active slot OR on active cooldown -> 1 Tab
    const fourthSlotLead = mkUnit('p_slot4', 'corrode_moss', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_spore', 'corrode_rend', 'seal_vine', 'echo_bell'],
    });
    const slot4Fix = buildBossStateAndVm({
      archetypeId: 'f3_fume',
      party: [fourthSlotLead, bench],
      enemies: [boss, backAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: clearAddsCharge,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(hasAutoBackRowSnipeDivergence(slot4Fix.state, slot4Fix.state.battle!.enemies, 0, false)).toBe(false);
    expect(countLiveSceneTabsToTarget(slot4Fix.state, 0, false, 1)).toBe(1);
    const hintSlot4 = resolveBossBattleTacticalHint(slot4Fix.state, slot4Fix.vm, CONTENT_PACK, false);
    expect(hintSlot4).not.toBeNull();
    expect(hintSlot4!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
    expect(hintSlot4!.text).not.toContain('连按 [Tab]');

    const cdBlockedState: RunState = {
      ...state,
      battle: {
        ...state.battle!,
        skillCooldowns: { [`${sealJadeCastable.uid}:uni_jade_bolt`]: 2 },
      },
    };
    const cdBlockedVm = projectRunStateToViewModel(cdBlockedState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(
      hasAutoBackRowSnipeDivergence(cdBlockedState, cdBlockedState.battle!.enemies, 0, false),
    ).toBe(false);
    expect(countLiveSceneTabsToTarget(cdBlockedState, 0, false, 1)).toBe(1);
    const hintCdBlocked = resolveBossBattleTacticalHint(
      cdBlockedState,
      cdBlockedVm,
      CONTENT_PACK,
      false,
    );
    expect(hintCdBlocked).not.toBeNull();
    expect(hintCdBlocked!.text).toContain('先按 [Tab] 切至护卫「苔蚀兽」');
    expect(hintCdBlocked!.text).not.toContain('连按 [Tab]');
  });

  it('1b (unlocked front add before back Boss): [frontAdd(0), backBoss(1)] with back-snipe unit emits multi-[Tab] 切回镇守 across P0.5/P1/P3, while locked or non-back-snipe unit stays single [Tab]', () => {
    const frontAdd = mkUnit('add_front_0', 'corrode_rust', 'front', {
      hp: 70,
      maxHp: 70,
      shield: 0,
    });
    const bench = mkUnit('p_bench', 'seal_stele', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });

    // Case A (P1 intact shield): seal_jade (charge=1 so uni_jade_bolt castable) against back-row Boss
    const sealJade = mkUnit('p_seal_jade', 'seal_jade', 'front', {
      hp: 140,
      maxHp: 140,
      charge: 1,
    });
    const backBossShielded = mkUnit('boss_back_1', 'seal_edict', 'back', {
      hp: 180,
      maxHp: 220,
      shield: 24,
    });
    const p1Fix = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [sealJade, bench],
      enemies: [frontAdd, backBossShielded],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });

    expect(hasAutoBackRowSnipeDivergence(p1Fix.state, p1Fix.state.battle!.enemies, 0, false)).toBe(true);
    expect(computeBattleTabPresses(p1Fix.state, p1Fix.state.battle!.enemies, 0, 1, false)).toBe(2);
    expect(countLiveSceneTabsToTarget(p1Fix.state, 0, false, 1)).toBe(2);

    const hP1Unlocked = resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, CONTENT_PACK, false);
    expect(hP1Unlocked).not.toBeNull();
    expect(hP1Unlocked!.stepTag).toBe('镇守破盾');
    expect(hP1Unlocked!.highlightAction).toBeNull();
    expect(hP1Unlocked!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
    assertCleanCoachCopy(hP1Unlocked!.stepTag, hP1Unlocked!.text, 'R26-1b P1 frontAdd->backBoss unlocked');

    // Omitted-ContentPack fallback must also detect castable back-snipe divergence via SkillSlotView.rowTarget & castable
    const hP1UnlockedNoPack = resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, undefined, false);
    expect(hP1UnlockedNoPack).not.toBeNull();
    expect(hP1UnlockedNoPack!.highlightAction).toBeNull();
    expect(hP1UnlockedNoPack!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
    assertCleanCoachCopy(
      hP1UnlockedNoPack!.stepTag,
      hP1UnlockedNoPack!.text,
      'R26-1b P1 frontAdd->backBoss no-pack',
    );

    // [R110-5] Control: same seal_jade at charge=0 (uni_jade_bolt uncastable) -> 1 Tab -> singular 先按 [Tab] 切回镇守
    const sealJadeZeroCharge = mkUnit('p_seal_jade', 'seal_jade', 'front', {
      hp: 140,
      maxHp: 140,
      charge: 0,
    });
    const p1ZeroFix = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [sealJadeZeroCharge, bench],
      enemies: [frontAdd, backBossShielded],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(hasAutoBackRowSnipeDivergence(p1ZeroFix.state, p1ZeroFix.state.battle!.enemies, 0, false)).toBe(false);
    expect(computeBattleTabPresses(p1ZeroFix.state, p1ZeroFix.state.battle!.enemies, 0, 1, false)).toBe(1);
    expect(countLiveSceneTabsToTarget(p1ZeroFix.state, 0, false, 1)).toBe(1);
    const hP1Zero = resolveBossBattleTacticalHint(p1ZeroFix.state, p1ZeroFix.vm, CONTENT_PACK, false);
    expect(hP1Zero).not.toBeNull();
    expect(hP1Zero!.text).toContain('先按 [Tab] 切回镇守');
    expect(hP1Zero!.text).not.toContain('连按 [Tab]');
    const hP1ZeroNoPack = resolveBossBattleTacticalHint(p1ZeroFix.state, p1ZeroFix.vm, undefined, false);
    expect(hP1ZeroNoPack).not.toBeNull();
    expect(hP1ZeroNoPack!.text).toContain('先按 [Tab] 切回镇守');
    expect(hP1ZeroNoPack!.text).not.toContain('连按 [Tab]');

    // Control: locked on frontAdd -> 1 Tab -> singular 先按 [Tab] 切回镇守
    expect(computeBattleTabPresses(p1Fix.state, p1Fix.state.battle!.enemies, 0, 1, true)).toBe(1);
    expect(countLiveSceneTabsToTarget(p1Fix.state, 0, true, 1)).toBe(1);
    const hP1Locked = resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, CONTENT_PACK, true);
    expect(hP1Locked).not.toBeNull();
    expect(hP1Locked!.text).toContain('先按 [Tab] 切回镇守');
    expect(hP1Locked!.text).not.toContain('连按 [Tab]');

    // Case B (P3 post-shield-break pact): echo_eave (owns echo_bell) targeting unlocked frontAdd(0) before backBoss(1)
    const echoEave = mkUnit('p_eave', 'echo_eave', 'front', {
      hp: 140,
      maxHp: 140,
      charge: 0,
    });
    const backBossBroken = mkUnit('boss_back_1', 'seal_edict', 'back', {
      hp: 140,
      maxHp: 220,
      shield: 0,
      weakness: 2,
    });
    const p3Fix = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [echoEave, bench],
      enemies: [frontAdd, backBossBroken],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: true,
      pactConditionMet: true,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(computeBattleTabPresses(p3Fix.state, p3Fix.state.battle!.enemies, 0, 1, false)).toBe(2);
    expect(countLiveSceneTabsToTarget(p3Fix.state, 0, false, 1)).toBe(2);
    const hP3Unlocked = resolveBossBattleTacticalHint(p3Fix.state, p3Fix.vm, CONTENT_PACK, false);
    expect(hP3Unlocked).not.toBeNull();
    expect(hP3Unlocked!.stepTag).toBe('破盾契机');
    expect(hP3Unlocked!.highlightAction).toBeNull();
    expect(hP3Unlocked!.text).toContain('先点击镇守或连按 [Tab] 切回镇守');
    assertCleanCoachCopy(hP3Unlocked!.stepTag, hP3Unlocked!.text, 'R26-1b P3 frontAdd->backBoss unlocked');

    // Case C (non-back-snipe active unit corrode_rust): unlocked frontAdd(0) -> backBoss(1) is 1 Tab!
    const rustLead = mkUnit('p_rust', 'corrode_rust', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_rend'],
    });
    const rustFix = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [rustLead, bench],
      enemies: [frontAdd, backBossShielded],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(computeBattleTabPresses(rustFix.state, rustFix.state.battle!.enemies, 0, 1, false)).toBe(1);
    expect(countLiveSceneTabsToTarget(rustFix.state, 0, false, 1)).toBe(1);
    const hRust = resolveBossBattleTacticalHint(rustFix.state, rustFix.vm, CONTENT_PACK, false);
    expect(hRust).not.toBeNull();
    expect(hRust!.text).toContain('先按 [Tab] 切回镇守');
    expect(hRust!.text).not.toContain('连按 [Tab]');
  });

  it('1c (bench switch parity): post-switch [Tab] count reflects the switched-in bench unit divergence rather than the outgoing active unit', () => {
    const frontAdd = mkUnit('add_front_0', 'corrode_rust', 'front', {
      hp: 70,
      maxHp: 70,
      shield: 0,
    });
    const backBossShielded = mkUnit('boss_back_1', 'seal_edict', 'back', {
      hp: 180,
      maxHp: 220,
      shield: 24,
    });

    // Outgoing active seal_stele has NO back-snipe, bench [2] seal_jade DOES -> post-switch takes 2 Tabs!
    const steleLead = mkUnit('p_stele', 'seal_stele', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const jadeBench = mkUnit('p_jade_bench', 'seal_jade', 'back', {
      hp: 140,
      maxHp: 140,
      charge: 1,
    });
    const toBackSnipeFix = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [steleLead, jadeBench],
      enemies: [frontAdd, backBossShielded],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    const afterSwitchToJade: RunState = {
      ...toBackSnipeFix.state,
      party: { ...toBackSnipeFix.state.party, activeIndex: 1 },
    };
    expect(countLiveSceneTabsToTarget(afterSwitchToJade, 0, false, 1)).toBe(2);
    const hToJade = resolveBossBattleTacticalHint(
      toBackSnipeFix.state,
      toBackSnipeFix.vm,
      CONTENT_PACK,
      false,
    );
    expect(hToJade).not.toBeNull();
    expect(hToJade!.text).toContain('后点击镇守或连按 [Tab] 切回镇守，');
    assertCleanCoachCopy(hToJade!.stepTag, hToJade!.text, 'R26-1c bench switch to seal_jade');

    // [R110-5] Bench switch negative + turnAdvanceOnSwitch cooldown parity (both CONTENT_PACK and omitted pack):
    // 1) jadeBench charge=0 -> post-switch uni_jade_bolt uncastable -> 1 Tab
    const jadeBenchZero = mkUnit('p_jade_bench', 'seal_jade', 'back', {
      hp: 140,
      maxHp: 140,
      charge: 0,
    });
    const toJadeZero = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [steleLead, jadeBenchZero],
      enemies: [frontAdd, backBossShielded],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    for (const pack of [CONTENT_PACK, undefined] as const) {
      const h = resolveBossBattleTacticalHint(toJadeZero.state, toJadeZero.vm, pack, false);
      expect(h).not.toBeNull();
      expect(h!.text).toContain('后按 [Tab] 切回镇守，');
      expect(h!.text).not.toContain('连按 [Tab]');
    }

    // 2) Living switch with bench cd=1 -> turnAdvanceOnSwitch decays cd 1->0 -> castable -> 2 Tabs (CONTENT_PACK & no-pack!)
    const cd1State: RunState = {
      ...toBackSnipeFix.state,
      battle: {
        ...toBackSnipeFix.state.battle!,
        skillCooldowns: { [`${jadeBench.uid}:uni_jade_bolt`]: 1 },
      },
    };
    const cd1Vm = projectRunStateToViewModel(cd1State, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    for (const pack of [CONTENT_PACK, undefined] as const) {
      const h = resolveBossBattleTacticalHint(cd1State, cd1Vm, pack, false);
      expect(h).not.toBeNull();
      expect(h!.text).toContain('后点击镇守或连按 [Tab] 切回镇守，');
    }

    // 3) Living switch with bench cd=2 (stays 1 after turn advance) or NaN cooldown -> uncastable -> 1 Tab (CONTENT_PACK & no-pack!)
    for (const badCd of [2, Number.NaN] as const) {
      const badCdState: RunState = {
        ...toBackSnipeFix.state,
        battle: {
          ...toBackSnipeFix.state.battle!,
          skillCooldowns: { [`${jadeBench.uid}:uni_jade_bolt`]: badCd },
        },
      };
      const badCdVm = projectRunStateToViewModel(badCdState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      for (const pack of [CONTENT_PACK, undefined] as const) {
        const h = resolveBossBattleTacticalHint(badCdState, badCdVm, pack, false);
        expect(h).not.toBeNull();
        expect(h!.text).toContain('后按 [Tab] 切回镇守，');
        expect(h!.text).not.toContain('连按 [Tab]');
      }
    }

    // 4) Fainted lead forced switch (hp=0 -> turnAdvanceOnSwitch=false) with bench cd=1 -> cd does NOT decay -> 1 Tab!
    const deadLeadCd1State: RunState = {
      ...cd1State,
      party: {
        ...cd1State.party,
        members: cd1State.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    const deadLeadCd1Vm = projectRunStateToViewModel(deadLeadCd1State, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    for (const pack of [CONTENT_PACK, undefined] as const) {
      const h = resolveBossBattleTacticalHint(deadLeadCd1State, deadLeadCd1Vm, pack, false);
      expect(h).not.toBeNull();
      expect(h!.text).toContain('后按 [Tab] 切回镇守，');
      expect(h!.text).not.toContain('连按 [Tab]');
    }

    // Outgoing active echo_eave HAS back-snipe, bench [2] corrode_rust does NOT -> post-switch takes 1 Tab!
    const eaveLead = mkUnit('p_eave', 'echo_eave', 'front', {
      hp: 140,
      maxHp: 140,
      skillIds: ['echo_bell'],
    });
    const rustBench = mkUnit('p_rust_bench', 'corrode_rust', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['corrode_rend'],
    });
    const toNonBackSnipeFix = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [eaveLead, rustBench],
      enemies: [frontAdd, backBossShielded],
      bossUid: 'boss_back_1',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    const afterSwitchToRust: RunState = {
      ...toNonBackSnipeFix.state,
      party: { ...toNonBackSnipeFix.state.party, activeIndex: 1 },
    };
    expect(countLiveSceneTabsToTarget(afterSwitchToRust, 0, false, 1)).toBe(1);
    const hToRust = resolveBossBattleTacticalHint(
      toNonBackSnipeFix.state,
      toNonBackSnipeFix.vm,
      CONTENT_PACK,
      false,
    );
    expect(hToRust).not.toBeNull();
    expect(hToRust!.text).toContain('后按 [Tab] 切回镇守，');
    expect(hToRust!.text).not.toContain('连按 [Tab]');
    assertCleanCoachCopy(hToRust!.stepTag, hToRust!.text, 'R26-1c bench switch to corrode_rust');
  });
});

describe('[R26-3][P1] boss-capture decideBossBattleAction isSameTargetBackLock guard', () => {
  it('2a (echo_snap solo ally): allows 2-Tab wrap front-lock when 0-Tab auto-back-snipe fails with action_ignored (Boss echo:3, Add echo:0) instead of looping cast_fallback', () => {
    const snapSolo = mkUnit('p_snap_solo', 'echo_chime', 'front', {
      hp: 120,
      maxHp: 120,
      charge: 0,
      skillIds: ['echo_snap'], // rowTarget='back', cost: target echo >= 2
    });
    const frontBoss = mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
      hp: 260,
      maxHp: 300,
      shield: 0,
      statuses: [{ id: 'echo', stacks: 3, duration: 3 }],
    });
    const backAdd = mkUnit('add_silt_1', 'corrode_silt', 'back', {
      hp: 75,
      maxHp: 75,
      shield: 0,
      statuses: [],
    });

    const { state } = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [snapSolo],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 2,
      maxPhases: 2,
      charge: null,
    });

    // Confirm 0-Tab auto-back-snipe is illegal (insufficient_stacks on backAdd)
    const zeroTabRes = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(zeroTabRes.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(true);

    const mirror = new BattleUiMirror();
    const plan = decideBossBattleAction(state, mirror);
    const scene = createHeadlessExploreScene();
    const replay = replayPlanOnLiveExploreScene(scene, state, 0, false, plan);

    expect(plan.reason).not.toContain('cast_fallback');
    // Under [R110-5], echo_snap is uncastable on backAdd (echo:0 < 2), so 1st Tab cycles 0->1 and 2nd Tab wraps 1->0 (locked)
    expect(plan.keys).toEqual(['Tab', 'Tab', 'KeyJ']);
    expect(plan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(true);
    expect(replay.tabCount).toBe(2);
    expect(replay.sceneSelectedTargetIndex).toBe(0);
    expect(replay.sceneHasManualTargetSelection).toBe(true);
    expect(replay.domInput).toEqual(plan.simInput);
    expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));
    expect(replay.domNextState.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(replay.domNextState.battle!.enemies[0]!.hp).toBeLessThan(frontBoss.hp);
  });

  it('2b (phase-transitioning illegal-zero-tab front-lock): allows 2-Tab echo_snap wrap front-lock to trigger boss_phase_changed despite bossHpFloor keeping targetHp > 0 when 0-Tab back-snipe fails insufficient_stacks', () => {
    const snapLead = mkUnit('p_snap_p2', 'echo_eave', 'front', {
      hp: 120,
      maxHp: 120,
      atk: 30,
      charge: 0,
      skillIds: ['echo_snap'],
    });
    // Phase 1/2 with 50% threshold (floor = 150 HP): 155 HP with echo:3 -> 0-Tab hits add (echo:0 -> action_ignored),
    // while 2-Tab wrap front-lock hits front Boss, triggers boss_phase_changed, and clamps at 150 HP (> 0).
    const frontBoss = mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
      hp: 155,
      maxHp: 300,
      shield: 0,
      def: 8,
      statuses: [{ id: 'echo', stacks: 3, duration: 2 }],
    });
    const backAdd = mkUnit('add_silt_1', 'corrode_silt', 'back', {
      hp: 75,
      maxHp: 75,
      shield: 0,
      statuses: [],
    });

    const { state } = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [snapLead],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      charge: null,
    });

    // Confirm 0-Tab auto-back-snipe is illegal (insufficient_stacks) while direct front hit triggers boss_phase_changed
    const zeroTabPreview = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(zeroTabPreview.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(true);
    const directPreview = step(
      state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(directPreview.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);
    expect(directPreview.battle!.enemies[0]!.hp).toBeGreaterThan(0);

    const mirror = new BattleUiMirror();
    const plan = decideBossBattleAction(state, mirror);
    const scene = createHeadlessExploreScene();
    const replay = replayPlanOnLiveExploreScene(scene, state, 0, false, plan);

    expect(plan.keys).toEqual(['Tab', 'Tab', 'KeyJ']);
    expect(plan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(true);
    expect(replay.tabCount).toBe(2);
    expect(replay.domInput).toEqual(plan.simInput);
    expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));
    expect(replay.domNextState.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);
  });

  it('2c (negative control): non-decisive echo_bell front-lock (no charge, no KO, no phase transition, 0-Tab legal) remains suppressed to preserve auto-back-snipe', () => {
    const eaveLead = mkUnit('p_eave', 'echo_eave', 'front', {
      hp: 120,
      maxHp: 120,
      charge: 0,
      skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
    });
    // Phase 2/2 (no phase transition), Boss unshielded (high HP chip rawScore) vs shielded back add (0 add-shield rawScore):
    // without the guard, 1-Tab front-lock would outscore 0-Tab auto-snipe; WITH the guard it MUST stay 0-Tab!
    const frontBoss = mkUnit('boss_abyss_0', 'corrode_abyss', 'front', {
      hp: 260,
      maxHp: 300,
      shield: 0,
    });
    const backAdd = mkUnit('add_silt_1', 'corrode_silt', 'back', {
      hp: 75,
      maxHp: 75,
      shield: 30,
    });

    const { state } = buildBossStateAndVm({
      archetypeId: 'f3_abyss',
      party: [eaveLead],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 2,
      maxPhases: 2,
      charge: null,
    });

    const mirror = new BattleUiMirror();
    const plan = decideBossBattleAction(state, mirror);
    const scene = createHeadlessExploreScene();
    const replay = replayPlanOnLiveExploreScene(scene, state, 0, false, plan);

    expect(plan.keys).toEqual(['KeyJ']);
    expect(plan.simInput).toEqual({ type: 'use_skill', skillIndex: 0 });
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(false);
    expect(replay.tabCount).toBe(0);
    expect(replay.domInput).toEqual(plan.simInput);
    expect(stateHash(replay.domNextState)).toBe(stateHash(replay.shadowNextState));
  });
});
