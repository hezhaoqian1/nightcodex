import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { clearBossChargeIfDefeated } from '../src/sim/boss/mechanics';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BattleState,
  type BossArchetypeId,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';
import { formatBossCaptureRafLine } from '../tools/playtest/boss-capture';
import {
  LOW_HZ_NON_COMPARABLE_TAG,
  SHOTS_ON_NON_COMPARABLE_TAG,
} from '../tools/playtest/cdp';
import type { FramePacingSummary } from '../tools/playtest/probe';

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
    charge: 2,
    maxCharge: 4,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    statuses: [],
    affixes: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function buildBossFixture(params: {
  readonly archetypeId: BossArchetypeId;
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossUid: string;
  readonly phase?: 1 | 2 | 3;
  readonly maxPhases?: 2 | 3;
  readonly turnsSinceCharge?: number;
  readonly bossShieldBroken?: boolean;
  readonly pactConditionMet?: boolean;
  readonly charge?: NonNullable<NonNullable<BattleState['bossState']>['charge']> | null;
  readonly selectedTargetIndex?: number;
  readonly content?: ContentPack;
}): { readonly state: RunState; readonly vm: UiViewModel } {
  const content = params.content ?? CONTENT_PACK;
  const base = createRun(31050, {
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
      phaseThresholdsBp: maxPhases === 3 ? [7000, 4500] : [5000],
      turnsSinceCharge: params.turnsSinceCharge ?? 0,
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
  });

  return { state, vm };
}

describe('[R31-2][P2] clearBossChargeIfDefeated resets stale turnsSinceCharge when charge === null', () => {
  it('clears turnsSinceCharge to 0 when boss is slain with charge === null while an add lives (both unit & live step())', () => {
    const lead = mkUnit('p_lead', 'echo_eave', 'front', {
      hp: 160,
      maxHp: 160,
      atk: 90,
      spd: 40,
      skillIds: ['corrode_rend'],
    });
    const boss = mkUnit('boss_fume_0', 'corrode_fume', 'front', {
      hp: 5,
      maxHp: 220,
      shield: 0,
      element: 'wood',
      spd: 8,
    });
    const livingAdd = mkUnit('add_moss_1', 'corrode_moss', 'back', {
      hp: 260,
      maxHp: 260,
      shield: 0,
      spd: 6,
    });
    const { state } = buildBossFixture({
      archetypeId: 'f5_abyss_fume',
      party: [lead],
      enemies: [boss, livingAdd],
      bossUid: 'boss_fume_0',
      phase: 3,
      maxPhases: 3,
      turnsSinceCharge: 1,
      charge: null,
    });

    // Direct helper check: boss dead with charge === null & turnsSinceCharge === 2 -> must reset to 0
    const deadBossList = [
      { ...boss, hp: 0 },
      livingAdd,
    ];
    const cleared = clearBossChargeIfDefeated(
      { ...state.battle!.bossState!, turnsSinceCharge: 2, charge: null },
      deadBossList,
    );
    expect(cleared.charge).toBeNull();
    expect(cleared.turnsSinceCharge).toBe(0);

    // Living boss control: turnsSinceCharge must remain untouched while boss is alive
    const unchanged = clearBossChargeIfDefeated(
      { ...state.battle!.bossState!, turnsSinceCharge: 2, charge: null },
      [boss, livingAdd],
    );
    expect(unchanged.turnsSinceCharge).toBe(2);

    // Live step() check: killing boss while add survives leaves battle active with turnsSinceCharge === 0
    const next = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.battle!.enemies.find((e) => e.uid === 'boss_fume_0')?.hp).toBe(0);
    expect(next.battle!.enemies.find((e) => e.uid === 'add_moss_1')?.hp).toBeGreaterThan(0);
    expect(next.battle!.bossState?.charge).toBeNull();
    expect(next.battle!.bossState?.turnsSinceCharge).toBe(0);
  });
});

describe('[R31-5][P1] Snapshot-only (content=undefined) coach preserves [Tab]-lock counter & counter-shield hints without false positives from back add', () => {
  it('guides [Tab] boss lock for water back-snipe ember_wisp vs front Fire boss when content is omitted (both counter_element & shield_break)', () => {
    const phosphorLead = mkUnit('p_phosphor', 'ember_phosphor', 'front', {
      hp: 140,
      maxHp: 140,
      element: 'water',
      skillIds: ['ember_wisp'], // Water, rowTarget='back', cost='none'
    });
    const bench = mkUnit('p_bench', 'seal_stele', 'back', {
      hp: 140,
      maxHp: 140,
      skillIds: ['seal_bulwark'],
    });
    const fireBoss = mkUnit('boss_fume_0', 'corrode_fume', 'front', {
      hp: 200,
      maxHp: 240,
      shield: 40,
      element: 'fire',
    });
    const backWoodAdd = mkUnit('add_moss_1', 'corrode_moss', 'back', {
      hp: 80,
      maxHp: 80,
      element: 'wood',
    });

    // Case A: wantsCounterElement
    const counterFix = buildBossFixture({
      archetypeId: 'f3_fume',
      party: [phosphorLead, bench],
      enemies: [fireBoss, backWoodAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: {
        ultimateId: 'fume_blight',
        element: 'fire',
        targetRow: 'all',
        basePower: 42,
        pierceShield: true,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: ['counter_element'],
        backlashDamageBp: 800,
        backlashWeakness: 2,
        backlashVulnerable: 1,
      },
    });
    const withPackCounter = resolveBossBattleTacticalHint(
      counterFix.state,
      counterFix.vm,
      CONTENT_PACK,
      false,
    );
    const noPackCounter = resolveBossBattleTacticalHint(
      counterFix.state,
      counterFix.vm,
      undefined,
      false,
    );
    expect(withPackCounter?.text).toContain('先按 [Tab] 锁定镇守');
    expect(noPackCounter).not.toBeNull();
    expect(noPackCounter!.stepTag).toBe('蓄力打断');
    expect(noPackCounter!.highlightAction).toBeNull();
    expect(noPackCounter!.text).toContain('先按 [Tab] 锁定镇守');
    expect(noPackCounter!.text).toContain('水行克制技');
    assertCleanCoachCopy(noPackCounter!.stepTag, noPackCounter!.text, 'R31-5 counter no-pack');

    // Case B: wantsShieldBreak (counter-shield fallback)
    const shieldFix = buildBossFixture({
      archetypeId: 'f3_fume',
      party: [phosphorLead, bench],
      enemies: [fireBoss, backWoodAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: {
        ultimateId: 'fume_blight',
        element: 'fire',
        targetRow: 'all',
        basePower: 42,
        pierceShield: false,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: ['shield_break'],
        backlashDamageBp: 800,
        backlashWeakness: 2,
        backlashVulnerable: 1,
      },
    });
    const noPackShield = resolveBossBattleTacticalHint(
      shieldFix.state,
      shieldFix.vm,
      undefined,
      false,
    );
    expect(noPackShield).not.toBeNull();
    expect(noPackShield!.stepTag).toBe('蓄力打断');
    expect(noPackShield!.highlightAction).toBeNull();
    expect(noPackShield!.text).toContain('先按 [Tab] 锁定镇守');
    expect(noPackShield!.text).toContain('施放克制技');
    assertCleanCoachCopy(noPackShield!.stepTag, noPackShield!.text, 'R31-5 shield no-pack');

    // Case C (Anti-false-positive): Metal echo_eave (echo_bell rowTarget='back') has advantage vs back Wood add,
    // NOT against front Fire boss! Snapshot-only path must NOT be fooled by back-add impactPreview matchupTone!
    const metalLead = mkUnit('p_eave', 'echo_eave', 'front', {
      hp: 140,
      maxHp: 140,
      element: 'metal',
      skillIds: ['echo_bell'],
    });
    const falsePosFix = buildBossFixture({
      archetypeId: 'f3_fume',
      party: [metalLead, bench],
      enemies: [fireBoss, backWoodAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: counterFix.state.battle!.bossState!.charge,
    });
    expect(falsePosFix.vm.battle?.activeSkills?.[0]?.impactPreview?.matchupTone).toBe('advantage');
    const noPackFalsePos = resolveBossBattleTacticalHint(
      falsePosFix.state,
      falsePosFix.vm,
      undefined,
      false,
    );
    expect(noPackFalsePos).not.toBeNull();
    expect(noPackFalsePos!.text).not.toContain('先按 [Tab] 锁定镇守');
    expect(noPackFalsePos!.text).not.toContain('以水行克制技');

    // Case D (Anti-false-positive #2): Zero-damage ('零伤') back-row debuff skill with matching element
    // must NOT be recommended under content=undefined for counter_element or shield_break!
    const zeroDmgBackSkill: SkillDef = {
      id: 'test_r31_5_zero_dmg_back_hex',
      name: '寒咒轻点',
      description: '越排向后排目标施加 2 层虚弱。',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
    };
    const zeroDmgPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, zeroDmgBackSkill],
    };
    const zeroDmgLead = mkUnit(
      'p_zero_water',
      'ember_phosphor',
      'front',
      { hp: 140, maxHp: 140, element: 'water', skillIds: [zeroDmgBackSkill.id] },
      zeroDmgPack,
    );
    const zeroDmgCounterFix = buildBossFixture({
      archetypeId: 'f3_fume',
      party: [zeroDmgLead, bench],
      enemies: [fireBoss, backWoodAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: counterFix.state.battle!.bossState!.charge,
      content: zeroDmgPack,
    });
    expect(zeroDmgCounterFix.vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary).toContain('零伤');
    const noPackZeroCounter = resolveBossBattleTacticalHint(
      zeroDmgCounterFix.state,
      zeroDmgCounterFix.vm,
      undefined,
      false,
    );
    expect(noPackZeroCounter).not.toBeNull();
    expect(noPackZeroCounter!.text).not.toContain('先按 [Tab] 锁定镇守');
    expect(noPackZeroCounter!.text).not.toContain('寒咒轻点');

    const zeroDmgShieldFix = buildBossFixture({
      archetypeId: 'f3_fume',
      party: [zeroDmgLead, bench],
      enemies: [fireBoss, backWoodAdd],
      bossUid: 'boss_fume_0',
      phase: 2,
      maxPhases: 2,
      charge: shieldFix.state.battle!.bossState!.charge,
      content: zeroDmgPack,
    });
    const noPackZeroShield = resolveBossBattleTacticalHint(
      zeroDmgShieldFix.state,
      zeroDmgShieldFix.vm,
      undefined,
      false,
    );
    expect(noPackZeroShield).not.toBeNull();
    expect(noPackZeroShield!.text).not.toContain('先按 [Tab] 锁定镇守');
    expect(noPackZeroShield!.text).not.toContain('寒咒轻点');

    // Case E (Anti-false-positive #3): Real shipped pure-piercing back-row skill `corrode_prick` (Metal, pierceShield=true)
    // vs front shielded Wood boss + 0-shield back add -> effectSummary omits '穿盾' because back add has 0 shield,
    // yet snapshot-only path MUST reject it for shield_break (matching content=CONTENT_PACK)!
    const prickLead = mkUnit('p_prick_metal', 'echo_eave', 'front', {
      hp: 140,
      maxHp: 140,
      element: 'metal',
      skillIds: ['corrode_prick'],
    });
    const woodBossShielded = mkUnit('boss_wood_0', 'corrode_fume', 'front', {
      hp: 200,
      maxHp: 240,
      shield: 44,
      element: 'wood',
    });
    const zeroShieldBackAdd = mkUnit('add_moss_0sh', 'corrode_moss', 'back', {
      hp: 80,
      maxHp: 80,
      shield: 0,
      element: 'wood',
    });
    const pierceShieldFix = buildBossFixture({
      archetypeId: 'f5_abyss_fume',
      party: [prickLead, bench],
      enemies: [woodBossShielded, zeroShieldBackAdd],
      bossUid: 'boss_wood_0',
      phase: 3,
      maxPhases: 3,
      charge: {
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        targetRow: 'all',
        basePower: 42,
        pierceShield: true,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: ['shield_break'],
        backlashDamageBp: 800,
        backlashWeakness: 2,
        backlashVulnerable: 1,
      },
    });
    expect(
      pierceShieldFix.vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '',
    ).not.toContain('穿盾');
    const withPackPierce = resolveBossBattleTacticalHint(
      pierceShieldFix.state,
      pierceShieldFix.vm,
      CONTENT_PACK,
      false,
    );
    const noPackPierce = resolveBossBattleTacticalHint(
      pierceShieldFix.state,
      pierceShieldFix.vm,
      undefined,
      false,
    );
    expect(withPackPierce?.text ?? '').not.toContain('先按 [Tab] 锁定镇守');
    expect(noPackPierce).not.toBeNull();
    expect(noPackPierce!.text).not.toContain('先按 [Tab] 锁定镇守');
    expect(noPackPierce!.text).not.toContain('穿针刺蚀');
  });
});

describe('[R31-6][P2] Bench back-row strip_shield allies emit [Tab]-lock guidance across P0.5, P1, and P4', () => {
  const BACK_STRIP_SKILL: SkillDef = {
    id: 'test_r31_6_back_strip',
    name: '穿羽裂盾',
    description: '越排击碎目标护盾。',
    element: 'metal',
    trigger: 'active',
    target: 'enemy_active',
    rowTarget: 'back',
    effect: 'strip_shield',
    power: 35,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield', power: 35 }],
  };
  const DIRECT_STRIP_SKILL: SkillDef = {
    id: 'test_r31_6_direct_strip',
    name: '直锋破甲',
    description: '直接击碎目标护盾。',
    element: 'metal',
    trigger: 'active',
    target: 'enemy_active',
    rowTarget: 'front',
    effect: 'strip_shield',
    power: 35,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield', power: 35 }],
  };
  const customContent: ContentPack = {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, BACK_STRIP_SKILL, DIRECT_STRIP_SKILL],
  };

  it('guides switching to back-row strip_shield bench ally + [Tab] lock at P0.5, P1, and P4, while preferring direct strip bench ally and skipping lock when already manual', () => {
    const neutralLead = mkUnit(
      'p_stele',
      'seal_stele',
      'front',
      { hp: 160, maxHp: 160, skillIds: ['seal_bulwark'] },
      customContent,
    );
    const backStripBench = mkUnit(
      'p_back_strip',
      'echo_eave',
      'back',
      { hp: 160, maxHp: 160, skillIds: [BACK_STRIP_SKILL.id] },
      customContent,
    );
    const directStripBench = mkUnit(
      'p_direct_strip',
      'corrode_rust',
      'back',
      { hp: 160, maxHp: 160, skillIds: [DIRECT_STRIP_SKILL.id] },
      customContent,
    );
    const frontBoss = mkUnit(
      'boss_abyss_0',
      'corrode_abyss',
      'front',
      { hp: 180, maxHp: 220, shield: 36, element: 'water' },
      customContent,
    );
    const backAdd = mkUnit(
      'add_silt_1',
      'corrode_silt',
      'back',
      { hp: 70, maxHp: 70, element: 'water' },
      customContent,
    );

    // P0.5: charging shield_break with remainingTurns=2 -> switch [2] + 后按 [Tab] 锁定镇守，
    const p05Fix = buildBossFixture({
      archetypeId: 'f3_abyss',
      party: [neutralLead, backStripBench],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 2,
      maxPhases: 2,
      charge: {
        ultimateId: 'abyss_undertow',
        element: 'water',
        targetRow: 'all',
        basePower: 40,
        pierceShield: false,
        remainingTurns: 2,
        totalTurns: 2,
        interruptKinds: ['shield_break'],
        backlashDamageBp: 1000,
        backlashWeakness: 2,
        backlashVulnerable: 2,
      },
      selectedTargetIndex: 0,
      content: customContent,
    });
    const hP05 = resolveBossBattleTacticalHint(p05Fix.state, p05Fix.vm, customContent, false);
    expect(hP05).not.toBeNull();
    expect(hP05!.stepTag).toBe('蓄力打断');
    expect(hP05!.text).toContain('切出');
    expect(hP05!.text).toContain('后按 [Tab] 锁定镇守，');
    expect(hP05!.text).toContain('穿羽裂盾');
    assertCleanCoachCopy(hP05!.stepTag, hP05!.text, 'R31-6 P0.5 bench back-strip');

    // P1: non-charging intact shield -> switch [2] + 后按 [Tab] 锁定镇守，
    const p1Fix = buildBossFixture({
      archetypeId: 'f3_abyss',
      party: [neutralLead, backStripBench],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      charge: null,
      selectedTargetIndex: 0,
      content: customContent,
    });
    const hP1 = resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, customContent, false);
    expect(hP1).not.toBeNull();
    expect(hP1!.stepTag).toBe('镇守破盾');
    expect(hP1!.text).toContain('后按 [Tab] 锁定镇守，');
    expect(hP1!.text).toContain('穿羽裂盾');
    assertCleanCoachCopy(hP1!.stepTag, hP1!.text, 'R31-6 P1 bench back-strip');

    // Manual-lock control: when already locked on Boss, no redundant 锁定镇守!
    const hP1Locked = resolveBossBattleTacticalHint(p1Fix.state, p1Fix.vm, customContent, true);
    expect(hP1Locked).not.toBeNull();
    expect(hP1Locked!.text).toContain('穿羽裂盾');
    expect(hP1Locked!.text).not.toContain('锁定镇守');

    // P4: re-shielded after prior shield break -> switch [2] + 后按 [Tab] 锁定镇守，
    const p4Fix = buildBossFixture({
      archetypeId: 'f3_abyss',
      party: [neutralLead, backStripBench],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 1,
      maxPhases: 2,
      bossShieldBroken: true,
      pactConditionMet: false,
      charge: null,
      selectedTargetIndex: 0,
      content: customContent,
    });
    const hP4 = resolveBossBattleTacticalHint(p4Fix.state, p4Fix.vm, customContent, false);
    expect(hP4).not.toBeNull();
    expect(hP4!.stepTag).toBe('镇守破盾');
    expect(hP4!.text).toContain('后按 [Tab] 锁定镇守，');
    expect(hP4!.text).toContain('穿羽裂盾');
    assertCleanCoachCopy(hP4!.stepTag, hP4!.text, 'R31-6 P4 bench back-strip');

    // Priority control: when slot 3 owns a direct front strip_shield, slot 3 wins over slot 2's Tab-lock back-strip
    const prioFix = buildBossFixture({
      archetypeId: 'f3_abyss',
      party: [neutralLead, backStripBench, directStripBench],
      enemies: [frontBoss, backAdd],
      bossUid: 'boss_abyss_0',
      phase: 2,
      maxPhases: 2,
      bossShieldBroken: false,
      charge: null,
      selectedTargetIndex: 0,
      content: customContent,
    });
    const hPrio = resolveBossBattleTacticalHint(prioFix.state, prioFix.vm, customContent, false);
    expect(hPrio).not.toBeNull();
    expect(hPrio!.text).toContain('[3]');
    expect(hPrio!.text).toContain('直锋破甲');
    expect(hPrio!.text).not.toContain('锁定镇守');
  });
});

describe('[@mon-qa QA-BossCapture-PerfCaliberTags][P2] boss-capture rAF line includes non-comparable perf caliber tags', () => {
  const baseFp60: FramePacingSummary = {
    totalFrames: 240,
    medianMs: 16.7,
    effectiveHz: 60,
    maxFrameMs: 25.0,
    p95Ms: 16.8,
    p99Ms: 16.9,
    over20ms: 1,
    over33ms: 0,
    over50ms: 0,
    droppedFramesVsMedian: 1,
    maxExcessOverMedianMs: 8.3,
    bootFrames: 20,
    bootMaxFrameMs: 80.0,
    slowFramesOver50ms: [],
  };

  it('appends SHOTS_ON tag when screenshotsEnabled=true and LOW_HZ tag when frame pacing is <50Hz, omitting both for clean 60Hz', () => {
    const lineShots60 = formatBossCaptureRafLine({
      fp: baseFp60,
      gpu: false,
      p99Pass: true,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      longTaskPass: true,
      resumeTimeoutCount: 0,
      screenshotsEnabled: true,
    });
    expect(lineShots60).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    expect(lineShots60).not.toContain(LOW_HZ_NON_COMPARABLE_TAG);

    const lineShots24 = formatBossCaptureRafLine({
      fp: { ...baseFp60, medianMs: 41.7, effectiveHz: 24, p99Ms: 45.0 },
      gpu: true,
      p99Pass: true,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      longTaskPass: true,
      resumeTimeoutCount: 0,
      screenshotsEnabled: true,
    });
    expect(lineShots24).toContain(LOW_HZ_NON_COMPARABLE_TAG);
    expect(lineShots24).toContain(SHOTS_ON_NON_COMPARABLE_TAG);

    const lineClean60 = formatBossCaptureRafLine({
      fp: baseFp60,
      gpu: false,
      p99Pass: true,
      longTasksSupported: true,
      gameplayLongTasks: 0,
      longTaskPass: true,
      resumeTimeoutCount: 0,
      screenshotsEnabled: false,
    });
    expect(lineClean60).not.toContain(LOW_HZ_NON_COMPARABLE_TAG);
    expect(lineClean60).not.toContain(SHOTS_ON_NON_COMPARABLE_TAG);
  });
});
