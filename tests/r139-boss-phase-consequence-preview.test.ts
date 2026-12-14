import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const SLANG_RE = /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池)/;
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);

function assertCleanCopy(text: string): void {
  expect(text).not.toContain('NaN');
  expect(text).not.toContain('Infinity');
  expect(text).not.toContain('\u2605');
  expect(text).not.toMatch(SLANG_RE);
  expect(text).not.toMatch(ENG_STAT_RE);
  expect(findForbiddenTerm(text)).toBeNull();
}

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'water',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 180,
    maxHp: overrides.maxHp ?? 180,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 28,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

function makeBossState(overrides: Partial<BossBattleState> = {}): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_abyss',
    bossUid: overrides.bossUid ?? 'boss_r139',
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge ?? null,
  };
}

function makeCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: overrides.ultimateId ?? 'abyss_fume_cataclysm',
    element: overrides.element ?? 'water',
    targetRow: overrides.targetRow ?? 'all',
    basePower: overrides.basePower ?? 200,
    pierceShield: overrides.pierceShield ?? false,
    remainingTurns: overrides.remainingTurns ?? 2,
    totalTurns: overrides.totalTurns ?? 2,
    interruptKinds: overrides.interruptKinds ?? ['counter_element', 'shield_break'],
    backlashDamageBp: overrides.backlashDamageBp ?? 1400,
    backlashWeakness: overrides.backlashWeakness ?? 2,
    backlashVulnerable: overrides.backlashVulnerable ?? 0,
    ...(overrides.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: overrides.interruptMinWeakness }
      : {}),
  };
}

function makeBossBattleRun(opts: {
  readonly attacker: CreatureInstance;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly floor?: number;
  readonly encounterId?: string;
  readonly turn?: number;
  readonly lastEvents?: readonly SimEvent[];
}): RunState {
  const base = createRun(20261213, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: opts.floor ?? 3,
    phase: 'battle',
    relics: [],
    lastEvents: opts.lastEvents ?? [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [opts.attacker],
    },
    battle: {
      encounterId: opts.encounterId ?? 'enc_f3_boss_kiln',
      isBoss: true,
      turn: opts.turn ?? 1,
      enemies: opts.enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLiving?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 2500,
        breakdown: {
          baseBp: 3000,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      bossState: opts.bossState,
    },
  };
}

function withSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

const PLAIN_WATER_STRIKE: SkillDef = {
  id: 'test_r139_plain_water_strike',
  name: '净潮直击',
  description: '测试用纯伤害水行招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45 }],
};

const PLAIN_EARTH_STRIKE: SkillDef = {
  id: 'test_r139_plain_earth_strike',
  name: '厚土直击',
  description: '测试用纯伤害土行招式',
  element: 'earth',
  clan: 'seal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45 }],
};

const PLAIN_FIRE_STRIKE: SkillDef = {
  id: 'test_r139_plain_fire_strike',
  name: '素焰直击',
  description: '测试用纯伤害火行招式',
  element: 'fire',
  clan: 'ember',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45 }],
};

const WATER_CORRODE_STRIKE: SkillDef = {
  id: 'test_r139_water_corrode_strike',
  name: '蚀潮直击',
  description: '测试用附带腐蚀的水行招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 45 },
    { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
  ],
};

const TEST_PACK = withSkills([
  PLAIN_WATER_STRIKE,
  PLAIN_EARTH_STRIKE,
  PLAIN_FIRE_STRIKE,
  WATER_CORRODE_STRIKE,
]);

describe('Wave R139 — Boss Phase Transition Consequence Preview & Cleanse Battle Log', () => {
  it('1. f3_kiln P1->P2 previews 转阶转火惧水 when clean and 转阶转火惧水/清异留弱 when Boss has corrode', () => {
    const cleanKiln = makeUnit({
      uid: 'boss_kiln',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 112,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      statuses: [],
    });
    const runClean = makeBossBattleRun({
      attacker: makeUnit({
        uid: 'ally_1',
        speciesId: 'corrode_abyss',
        element: 'water',
        atk: 24,
        skillIds: [PLAIN_WATER_STRIKE.id],
      }),
      enemies: [cleanKiln],
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: cleanKiln.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
      }),
    });

    const hashBefore = stateHash(runClean);
    const vmClean = projectRunStateToViewModel(runClean, { content: TEST_PACK });
    expect(stateHash(runClean)).toBe(hashBefore);
    const cleanSummary = vmClean.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(cleanSummary).toMatch(/^约 \d+ 伤（触转阶线）/);
    expect(cleanSummary).toContain('转阶转火惧水');
    expect(cleanSummary).not.toContain('清异留弱');
    expect(cleanSummary.split(' · ').length).toBeLessThanOrEqual(4);
    assertCleanCopy(cleanSummary);

    // With pre-existing corrode stacks -> adds /清异留弱
    const corrodedKiln = {
      ...cleanKiln,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    };
    const runCorroded = makeBossBattleRun({
      attacker: runClean.party.members[0]!,
      enemies: [corrodedKiln],
      bossState: runClean.battle!.bossState!,
    });
    const vmCorroded = projectRunStateToViewModel(runCorroded, { content: TEST_PACK });
    const corrodedSummary = vmCorroded.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(corrodedSummary).toMatch(/^约 \d+ 伤（触转阶线）/);
    expect(corrodedSummary).toContain('转阶转火惧水/清异留弱');
    expect(corrodedSummary.split(' · ').length).toBeLessThanOrEqual(4);
    assertCleanCopy(corrodedSummary);
  });

  it('2. f5_warden_brazier previews 转火惧水 on P1->P2 and 转土惧木 on P2->P3', () => {
    const attacker = makeUnit({
      uid: 'ally_2',
      speciesId: 'ember_candle',
      element: 'fire',
      atk: 26,
      skillIds: [PLAIN_FIRE_STRIKE.id],
    });

    // P1 -> P2: metal -> fire (65% of 200 = 130)
    const brazierP1 = makeUnit({
      uid: 'boss_brazier',
      speciesId: 'ember_brazier',
      element: 'metal',
      hp: 138,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
    });
    const runP1 = makeBossBattleRun({
      attacker,
      enemies: [brazierP1],
      floor: 5,
      encounterId: 'enc_f5_boss_warden_brazier',
      bossState: makeBossState({
        archetypeId: 'f5_warden_brazier',
        bossUid: brazierP1.uid,
        phase: 1,
        maxPhases: 3,
        phaseThresholdsBp: [6500, 3000],
      }),
    });
    const p1Summary = projectRunStateToViewModel(runP1, { content: TEST_PACK }).battle!
      .activeSkills![0]!.impactPreview!.effectSummary;
    expect(p1Summary).toContain('触转阶线');
    expect(p1Summary).toContain('转阶转火惧水');
    expect(p1Summary).not.toContain('即蓄力');
    assertCleanCopy(p1Summary);

    // P2 -> P3: fire -> earth (30% of 200 = 60)
    const brazierP2 = makeUnit({
      uid: 'boss_brazier',
      speciesId: 'ember_brazier',
      element: 'fire',
      hp: 68,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
    });
    const runP2 = makeBossBattleRun({
      attacker,
      enemies: [brazierP2],
      floor: 5,
      encounterId: 'enc_f5_boss_warden_brazier',
      bossState: makeBossState({
        archetypeId: 'f5_warden_brazier',
        bossUid: brazierP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [6500, 3000],
      }),
    });
    const p2Summary = projectRunStateToViewModel(runP2, { content: TEST_PACK }).battle!
      .activeSkills![0]!.impactPreview!.effectSummary;
    expect(p2Summary).toContain('触转阶线');
    expect(p2Summary).toContain('转阶转土惧木');
    expect(p2Summary).not.toContain('即蓄力');
    assertCleanCopy(p2Summary);
  });

  it('3. f5_abyss_fume previews 转水惧土 on P1->P2, and on P2->P3 shows 转木惧金/即蓄力 (when uncharged or interrupted) vs 转木惧金 (when carrying uninterrupted charge)', () => {
    const attacker = makeUnit({
      uid: 'ally_3',
      speciesId: 'seal_stele',
      element: 'earth',
      atk: 26,
      skillIds: [PLAIN_EARTH_STRIKE.id, PLAIN_FIRE_STRIKE.id],
    });

    // P1 -> P2: fire -> water (70% of 200 = 140)
    const fumeP1 = makeUnit({
      uid: 'boss_fume',
      speciesId: 'corrode_fume',
      element: 'fire',
      hp: 148,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
    });
    const runP1 = makeBossBattleRun({
      attacker,
      enemies: [fumeP1],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP1.uid,
        phase: 1,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
      }),
    });
    const p1Summary = projectRunStateToViewModel(runP1, { content: TEST_PACK }).battle!
      .activeSkills![0]!.impactPreview!.effectSummary;
    expect(p1Summary).toContain('转阶转水惧土');
    expect(p1Summary).not.toContain('即蓄力');
    assertCleanCopy(p1Summary);

    // P2 -> P3: water -> wood (45% of 200 = 90)
    const fumeP2 = makeUnit({
      uid: 'boss_fume',
      speciesId: 'corrode_fume',
      element: 'water',
      hp: 98,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
    });

    // 3a. Not charging -> shows 转木惧金/即蓄力
    const runP2NoCharge = makeBossBattleRun({
      attacker,
      enemies: [fumeP2],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        charge: null,
      }),
    });
    const noChargeSummary = projectRunStateToViewModel(runP2NoCharge, { content: TEST_PACK })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(noChargeSummary).toContain('转阶转木惧金/即蓄力');
    assertCleanCopy(noChargeSummary);

    // 3b. Charging in P2:
    //   - Slot 0 (PLAIN_EARTH_STRIKE, earth counters water -> interrupts Boss charge!) -> 转木惧金/即蓄力
    //   - Slot 1 (PLAIN_FIRE_STRIKE, fire does NOT counter water, no shield break -> carries charge!) -> 转木惧金 (NO 即蓄力)
    const runP2Charging = makeBossBattleRun({
      attacker,
      enemies: [fumeP2],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        charge: makeCharge({
          ultimateId: 'abyss_fume_cataclysm',
          element: 'water',
          remainingTurns: 2,
          totalTurns: 2,
          interruptKinds: ['counter_element', 'shield_break'],
        }),
      }),
    });
    const vmCharging = projectRunStateToViewModel(runP2Charging, { content: TEST_PACK });
    const [interruptSlot, nonInterruptSlot] = vmCharging.battle!.activeSkills!;
    expect(interruptSlot!.interruptsBossCharge).toBe(true);
    expect(interruptSlot!.impactPreview!.effectSummary).toContain('转阶转木惧金/即蓄力');
    assertCleanCopy(interruptSlot!.impactPreview!.effectSummary);

    expect(nonInterruptSlot!.interruptsBossCharge).toBeUndefined();
    expect(nonInterruptSlot!.impactPreview!.effectSummary).toContain('转阶转木惧金');
    expect(nonInterruptSlot!.impactPreview!.effectSummary).not.toContain('即蓄力');
    assertCleanCopy(nonInterruptSlot!.impactPreview!.effectSummary);
  });

  it('4. f3_abyss cleanse preview: excludes weakness-only, flags all 6 cleansable debuffs & skill-applied debuffs, and avoids false 清异留弱 when echo_shatter consumes all echo', () => {
    const attacker = makeUnit({
      uid: 'ally_4',
      speciesId: 'corrode_abyss',
      element: 'earth',
      atk: 26,
      skillIds: [PLAIN_EARTH_STRIKE.id, WATER_CORRODE_STRIKE.id],
    });
    const baseAbyss = makeUnit({
      uid: 'boss_abyss',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 110,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
    });
    const abyssBossState = makeBossState({
      archetypeId: 'f3_abyss',
      bossUid: baseAbyss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
    });

    // 4a. ONLY weakness (and ember) -> NO 清异留弱, NO 转阶 rider
    const runWeaknessOnly = makeBossBattleRun({
      attacker,
      enemies: [
        {
          ...baseAbyss,
          weakness: 3,
          statuses: [{ id: 'ember', stacks: 2, duration: 3 }],
        },
      ],
      bossState: abyssBossState,
    });
    const vmWeakness = projectRunStateToViewModel(runWeaknessOnly, { content: TEST_PACK });
    const plainWeakSummary = vmWeakness.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(plainWeakSummary).toMatch(/^约 \d+ 伤（触转阶线）$/);
    expect(plainWeakSummary).not.toContain('清异留弱');
    // Slot 1 applies corrode during the cast -> SHOULD emit 转阶清异留弱
    const applyCorrodeSummary = vmWeakness.battle!.activeSkills![1]!.impactPreview!.effectSummary;
    expect(applyCorrodeSummary).toContain('转阶清异留弱');
    assertCleanCopy(applyCorrodeSummary);

    // 4b. Each of the 6 cleansable statuses individually triggers 转阶清异留弱
    const cleansableIds = [
      'corrode',
      'echo',
      'seal',
      'vulnerable',
      'charge_lock',
      'pending_echo',
    ] as const;
    for (const statusId of cleansableIds) {
      const runWithDebuff = makeBossBattleRun({
        attacker,
        enemies: [
          {
            ...baseAbyss,
            statuses: [{ id: statusId, stacks: 2, duration: 2 }],
          },
        ],
        bossState: abyssBossState,
      });
      const summary = projectRunStateToViewModel(runWithDebuff, { content: TEST_PACK }).battle!
        .activeSkills![0]!.impactPreview!.effectSummary;
      expect(summary, `Expected 转阶清异留弱 for ${statusId}`).toContain('转阶清异留弱');
      assertCleanCopy(summary);
    }

    // 4c. echo_shatter consumes ALL echo stacks (leaving 0 echo + 1 weakness) -> NO false 清异留弱
    const runEchoShatter = makeBossBattleRun({
      attacker: makeUnit({
        uid: 'ally_echo_shatter',
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'metal',
        atk: 26,
        charge: 4,
        skillIds: ['echo_shatter'],
      }),
      enemies: [
        {
          ...baseAbyss,
          hp: 105,
          statuses: [{ id: 'echo', stacks: 3, duration: 3 }],
        },
      ],
      bossState: abyssBossState,
    });
    const shatterSummary = projectRunStateToViewModel(runEchoShatter, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(shatterSummary).toContain('触转阶线');
    expect(shatterSummary).not.toContain('清异留弱');
    assertCleanCopy(shatterSummary);
  });

  it('5. Crowded damaging, enemy zero-damage, and non-enemy skills hitting phase floor keep split(" · ").length <= 4 and preserve +N 封能 / +N 易伤', () => {
    const crowdedDamageBothPriority: SkillDef = {
      id: 'test_r139_crowded_dmg_both',
      name: '重压双控',
      description: '伤害+虚弱+护盾+回血+封能+易伤',
      element: 'water',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 45 },
        { kind: 'shield', power: 10 },
        { kind: 'heal', power: 8 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 2 },
        { kind: 'apply_status', target: 'target', statusId: 'vulnerable', stacks: 3 },
      ],
    };
    const crowdedEnemyZeroLockVuln: SkillDef = {
      id: 'test_r139_crowded_enemy_zero',
      name: '零伤双控',
      description: '护盾+回血+虚弱+封能+易伤',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 10 },
        { kind: 'heal', power: 8 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 2 },
        { kind: 'apply_status', target: 'target', statusId: 'vulnerable', stacks: 2 },
      ],
    };
    const crowdedSelfInterrupt: SkillDef = {
      id: 'test_r139_crowded_self_interrupt',
      name: '护阵双锁',
      description: '护盾+回血+充能+敌方全体封能+易伤',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 12 },
        { kind: 'heal', power: 10 },
        { kind: 'gain_charge', amount: 1 },
        { kind: 'apply_status', target: 'enemy_all', statusId: 'charge_lock', stacks: 1 },
        { kind: 'apply_status', target: 'enemy_all', statusId: 'vulnerable', stacks: 2 },
      ],
    };
    const crowdedPack = withSkills([
      crowdedDamageBothPriority,
      crowdedEnemyZeroLockVuln,
      crowdedSelfInterrupt,
    ]);

    const kiln = makeUnit({
      uid: 'boss_crowded_kiln',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 110,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
    });
    const runCrowded = makeBossBattleRun({
      attacker: makeUnit({
        uid: 'ally_crowded',
        speciesId: 'seal_stele',
        element: 'water',
        atk: 26,
        charge: 4,
        skillIds: [
          crowdedDamageBothPriority.id,
          crowdedEnemyZeroLockVuln.id,
          crowdedSelfInterrupt.id,
        ],
      }),
      enemies: [kiln],
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: kiln.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: makeCharge({
          ultimateId: 'kiln_inferno',
          element: 'earth',
          interruptKinds: ['charge_lock'],
          backlashDamageBp: 1000,
        }),
      }),
    });

    const vmCrowded = projectRunStateToViewModel(runCrowded, { content: crowdedPack });
    const [dmgSlot, enemyZeroSlot, selfSlot] = vmCrowded.battle!.activeSkills!;

    const dmgSummary = dmgSlot!.impactPreview!.effectSummary;
    expect(dmgSummary).toContain('（触转阶线）');
    expect(dmgSummary).toContain('+2 封能');
    expect(dmgSummary).toContain('+3 易伤');
    expect(dmgSummary).toContain('转阶转火惧水/清异留弱');
    expect(dmgSummary.split(' · ').length).toBeLessThanOrEqual(4);
    assertCleanCopy(dmgSummary);

    const enemyZeroSummary = enemyZeroSlot!.impactPreview!.effectSummary;
    expect(enemyZeroSummary).toContain('零伤（首领触转阶线）');
    expect(enemyZeroSummary).toContain('+2 封能');
    expect(enemyZeroSummary).toContain('+2 易伤');
    expect(enemyZeroSummary).toContain('转阶转火惧水/清异留弱');
    expect(enemyZeroSummary.split(' · ').length).toBeLessThanOrEqual(4);
    assertCleanCopy(enemyZeroSummary);

    const selfSummary = selfSlot!.impactPreview!.effectSummary;
    expect(selfSummary).toContain('+1 封能');
    expect(selfSummary).toContain('+2 易伤');
    expect(selfSummary).toContain('首领触转阶线(转火惧水/清异留弱)');
    expect(selfSummary.split(' · ').length).toBeLessThanOrEqual(4);
    assertCleanCopy(selfSummary);
  });

  it('6. Corrupted/unknown archetypeId, phase: NaN, and hostile TOCTOU bossState getters never throw', () => {
    const boss = makeUnit({
      uid: 'boss_corrupt',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 110,
      maxHp: 200,
      def: 10,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    });
    const attacker = makeUnit({
      uid: 'ally_corrupt',
      speciesId: 'corrode_abyss',
      element: 'water',
      atk: 26,
      skillIds: [PLAIN_WATER_STRIKE.id],
    });

    // 6a. Unknown archetype & prototype keys & phase: NaN
    for (const badState of [
      makeBossState({
        archetypeId: 'unknown_boss' as BossArchetypeId,
        bossUid: boss.uid,
      }),
      makeBossState({
        archetypeId: '__proto__' as BossArchetypeId,
        bossUid: boss.uid,
      }),
      makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: Number.NaN as unknown as 1,
      }),
      makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        maxPhases: Number.NaN as unknown as 2,
      }),
    ]) {
      const runBad = makeBossBattleRun({
        attacker,
        enemies: [boss],
        bossState: badState,
      });
      expect(() => projectRunStateToViewModel(runBad, { content: TEST_PACK })).not.toThrow();
      const summary = projectRunStateToViewModel(runBad, { content: TEST_PACK }).battle!
        .activeSkills![0]!.impactPreview!.effectSummary;
      expect(summary).not.toContain('转阶转');
      expect(summary).not.toContain('清异留弱');
      expect(summary).not.toContain('触转阶线');
      assertCleanCopy(summary);
    }

    // 6b. [369f1412 F2 & F4] phaseThresholdsBp double-read TOCTOU & flipping phase/archetypeId never throw and reach resolveBossPhaseTransitionConsequenceTag cleanly
    let thresholdsReads = 0;
    const flipThresholdsBossState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
      get phaseThresholdsBp() {
        thresholdsReads += 1;
        return thresholdsReads % 2 === 1 ? [5000] : (null as unknown as readonly number[]);
      },
    } as unknown as BossBattleState;
    const runFlipThresholds = makeBossBattleRun({
      attacker,
      enemies: [boss],
      bossState: flipThresholdsBossState,
    });
    const flipThresholdsVm = projectRunStateToViewModel(runFlipThresholds, { content: TEST_PACK });
    expect(thresholdsReads).toBeGreaterThan(0);
    assertCleanCopy(flipThresholdsVm.battle!.activeSkills![0]!.impactPreview!.effectSummary);

    // Ensure resolveBossPhaseTransitionConsequenceTag actually runs when hpFloor > 0 and archetypeId/charge flip across reads
    let archReads = 0;
    const flipArchBossState = {
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
      get archetypeId() {
        archReads += 1;
        // Stay 'f3_kiln' during initial floor calculation, flip to '__proto__' later -> never throws
        return archReads <= 2 ? 'f3_kiln' : '__proto__';
      },
    } as unknown as BossBattleState;
    const runFlipArch = makeBossBattleRun({
      attacker,
      enemies: [boss],
      bossState: flipArchBossState,
    });
    const flipArchVm = projectRunStateToViewModel(runFlipArch, { content: TEST_PACK });
    expect(archReads).toBeGreaterThanOrEqual(2);
    assertCleanCopy(flipArchVm.battle!.activeSkills![0]!.impactPreview!.effectSummary);
  });

  it('7. boss_phase_changed battle log includes 净异留虚弱 for all registered archetypes and stays clean for unknown archetype / TOCTOU getter', () => {
    const bossUnit = makeUnit({
      uid: 'boss_log_uid',
      speciesId: 'corrode_abyss',
      element: 'water',
    });
    const attacker = makeUnit({
      uid: 'ally_log',
      speciesId: 'seal_stele',
    });

    const registeredCases: ReadonlyArray<{
      readonly archetypeId: BossArchetypeId;
      readonly toPhase: 2 | 3;
      readonly expectedPrefix: string;
    }> = [
      { archetypeId: 'f3_abyss', toPhase: 2, expectedPrefix: '进入二阶（转阶 · 护盾 +84 · 速度 +1' },
      { archetypeId: 'f3_kiln', toPhase: 2, expectedPrefix: '进入二阶（转阶 · 护盾 +84 · 速度 +1' },
      { archetypeId: 'f3_fume', toPhase: 2, expectedPrefix: '进入二阶（转阶 · 护盾 +84 · 速度 +1' },
      { archetypeId: 'f5_warden_brazier', toPhase: 2, expectedPrefix: '进入二阶（转阶 · 护盾 +84 · 速度 +1' },
      { archetypeId: 'f5_warden_brazier', toPhase: 3, expectedPrefix: '进入三阶（转阶 · 护盾 +84 · 速度 +1' },
      { archetypeId: 'f5_abyss_fume', toPhase: 2, expectedPrefix: '进入二阶（转阶 · 护盾 +84 · 速度 +1' },
      { archetypeId: 'f5_abyss_fume', toPhase: 3, expectedPrefix: '进入三阶（转阶 · 护盾 +84 · 速度 +1' },
    ];

    for (const c of registeredCases) {
      const run = makeBossBattleRun({
        attacker,
        enemies: [bossUnit],
        bossState: makeBossState({
          archetypeId: c.archetypeId,
          bossUid: bossUnit.uid,
          phase: c.toPhase,
          maxPhases: c.toPhase === 3 ? 3 : 2,
        }),
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: bossUnit.uid,
            archetypeId: c.archetypeId,
            fromPhase: c.toPhase === 3 ? 2 : 1,
            toPhase: c.toPhase,
            shieldGained: 84,
            spdDelta: 1,
          },
        ],
      });
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      const logEv = vm.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'));
      expect(logEv, `Missing battle log for ${c.archetypeId} P${c.toPhase}`).toBeDefined();
      expect(logEv!.label.startsWith(c.expectedPrefix)).toBe(true);
      expect(logEv!.label).toContain('净异留虚弱');
      assertCleanCopy(logEv!.label);
    }

    // Unknown archetype & prototype key stay clean without 净异留虚弱
    for (const badArch of ['unknown_boss', '__proto__', 'constructor'] as const) {
      const runUnknown = makeBossBattleRun({
        attacker,
        enemies: [bossUnit],
        bossState: makeBossState({ bossUid: bossUnit.uid }),
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: bossUnit.uid,
            archetypeId: badArch as BossArchetypeId,
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 40,
            spdDelta: 2,
          },
        ],
      });
      const vmUnknown = projectRunStateToViewModel(runUnknown, { content: CONTENT_PACK });
      const logEv = vmUnknown.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'));
      expect(logEv).toBeDefined();
      expect(logEv!.label).toBe('进入二阶（转阶 · 护盾 +40 · 速度 +2）');
      expect(logEv!.label).not.toContain('净异留虚弱');
      assertCleanCopy(logEv!.label);
    }

    // [369f1412 F4] TOCTOU getter on ev.archetypeId: single projectRunStateToViewModel call reads ev.archetypeId
    // strictly once inside projectSingleBossMilestoneLogEvent (preserving 净异留虚弱 even when read #2 flips to 12345)
    let evArchReads = 0;
    const toctouEv = {
      type: 'boss_phase_changed',
      bossUid: bossUnit.uid,
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 22,
      spdDelta: 9,
      get archetypeId() {
        evArchReads += 1;
        return evArchReads === 1 ? 'f3_kiln' : 12345;
      },
    } as unknown as SimEvent;
    const runEvToctou = makeBossBattleRun({
      attacker,
      enemies: [bossUnit],
      bossState: makeBossState({ bossUid: bossUnit.uid }),
      lastEvents: [toctouEv],
    });
    const vmEvToctou = projectRunStateToViewModel(runEvToctou, { content: CONTENT_PACK });
    const toctouLog = vmEvToctou.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'));
    expect(toctouLog).toBeDefined();
    expect(toctouLog!.label).toContain('净异留虚弱');
    // Verify a second call (where read #1 is already non-string 12345) also never throws and omits 净异留虚弱
    const vmEvToctou2 = projectRunStateToViewModel(runEvToctou, { content: CONTENT_PACK });
    const toctouLog2 = vmEvToctou2.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'));
    expect(toctouLog2).toBeDefined();
    expect(toctouLog2!.label).not.toContain('净异留虚弱');
    assertCleanCopy(toctouLog!.label);
    assertCleanCopy(toctouLog2!.label);
  });

  it('8. Real step() parity: f3_kiln P1->P2 and f5_abyss_fume P2->P3 match previewed element shift, debuff cleanse (preserving weakness), immediate charge, and battle log', () => {
    // 8a. f3_kiln P1->P2 with corrode + weakness
    const kiln = makeUnit({
      uid: 'boss_kiln_parity',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 110,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      weakness: 2,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const runKiln = makeBossBattleRun({
      attacker: makeUnit({
        uid: 'ally_kiln_parity',
        speciesId: 'corrode_abyss',
        element: 'water',
        hp: 300,
        maxHp: 300,
        atk: 26,
        spd: 30,
        skillIds: [PLAIN_WATER_STRIKE.id],
      }),
      enemies: [kiln],
      floor: 3,
      encounterId: 'enc_f3_boss_kiln',
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: kiln.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
      }),
    });

    const vmKilnBefore = projectRunStateToViewModel(runKiln, { content: TEST_PACK });
    const kilnPreview = vmKilnBefore.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(kilnPreview).toContain('触转阶线');
    expect(kilnPreview).toContain('转阶转火惧水/清异留弱');

    const afterKiln = step(runKiln, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    expect(afterKiln.battle!.bossState!.phase).toBe(2);
    const kilnAfter = afterKiln.battle!.enemies.find((e) => e.uid === kiln.uid)!;
    expect(kilnAfter.element).toBe('fire');
    expect(kilnAfter.weakness).toBe(2);
    expect(kilnAfter.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0).toBe(0);

    const vmKilnAfter = projectRunStateToViewModel(afterKiln, { content: TEST_PACK });
    const kilnPhaseLog = vmKilnAfter.battle!.combatLogEvents!.find((e) => e.label.includes('进入二阶'));
    expect(kilnPhaseLog).toBeDefined();
    expect(kilnPhaseLog!.label).toContain('净异留虚弱');
    assertCleanCopy(kilnPhaseLog!.label);

    // 8b. f5_abyss_fume P2->P3 uncharged -> preview shows 转木惧金/清异留弱/即蓄力 & real step arms P3 charge
    const fumeP2 = makeUnit({
      uid: 'boss_fume_parity',
      speciesId: 'corrode_fume',
      element: 'water',
      hp: 96,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      weakness: 1,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const runFumeNoCharge = makeBossBattleRun({
      attacker: makeUnit({
        uid: 'ally_fume_parity',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 320,
        maxHp: 320,
        atk: 26,
        spd: 30,
        skillIds: [PLAIN_EARTH_STRIKE.id, PLAIN_FIRE_STRIKE.id],
      }),
      enemies: [fumeP2],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        charge: null,
      }),
    });

    const vmFumeBefore = projectRunStateToViewModel(runFumeNoCharge, { content: TEST_PACK });
    expect(vmFumeBefore.battle!.activeSkills![0]!.impactPreview!.effectSummary).toContain(
      '转阶转木惧金/清异留弱/即蓄力',
    );

    const afterFume = step(
      runFumeNoCharge,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      TEST_PACK,
    );
    expect(afterFume.battle!.bossState!.phase).toBe(3);
    const fumeAfter = afterFume.battle!.enemies.find((e) => e.uid === fumeP2.uid)!;
    expect(fumeAfter.element).toBe('wood');
    expect(fumeAfter.weakness).toBe(1);
    expect(fumeAfter.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0).toBe(0);
    expect(afterFume.battle!.bossState!.charge).not.toBeNull();
    expect(afterFume.lastEvents.some((e) => e.type === 'boss_charge_started')).toBe(true);

    const vmFumeAfter = projectRunStateToViewModel(afterFume, { content: TEST_PACK });
    const fumePhaseLog = vmFumeAfter.battle!.combatLogEvents!.find((e) => e.label.includes('进入三阶'));
    expect(fumePhaseLog).toBeDefined();
    expect(fumePhaseLog!.label).toContain('净异留虚弱');
    assertCleanCopy(fumePhaseLog!.label);

    // 8c. f5_abyss_fume P2->P3 carrying uninterrupted charge -> preview omits 即蓄力 & real step carries charge (no new boss_charge_started)
    const runFumeCarried = makeBossBattleRun({
      attacker: runFumeNoCharge.party.members[0]!,
      enemies: [{ ...fumeP2, statuses: [] }],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        charge: makeCharge({
          ultimateId: 'abyss_fume_cataclysm',
          element: 'water',
          remainingTurns: 2,
          totalTurns: 2,
          interruptKinds: ['counter_element', 'shield_break'],
        }),
      }),
    });
    const carriedPreview = projectRunStateToViewModel(runFumeCarried, { content: TEST_PACK })
      .battle!.activeSkills![1]!.impactPreview!.effectSummary;
    expect(carriedPreview).toContain('转阶转木惧金');
    expect(carriedPreview).not.toContain('即蓄力');

    const afterCarried = step(
      runFumeCarried,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      TEST_PACK,
    );
    expect(afterCarried.battle!.bossState!.phase).toBe(3);
    expect(afterCarried.lastEvents.some((e) => e.type === 'boss_charge_started')).toBe(false);
    expect(afterCarried.battle!.bossState!.charge).not.toBeNull();

    // 8d. f5_abyss_fume P2->P3 charging AND interrupted by counter_element cast -> preview shows 即蓄力 & real step interrupts then starts fresh P3 charge
    const interruptedPreview = projectRunStateToViewModel(runFumeCarried, { content: TEST_PACK })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(interruptedPreview).toContain('转阶转木惧金/即蓄力');

    const afterInterrupted = step(
      runFumeCarried,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      TEST_PACK,
    );
    expect(afterInterrupted.battle!.bossState!.phase).toBe(3);
    expect(afterInterrupted.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(true);
    expect(afterInterrupted.lastEvents.some((e) => e.type === 'boss_charge_started')).toBe(true);
    expect(afterInterrupted.battle!.bossState!.charge).not.toBeNull();
  });

  it('9. [369f1412 F1] snapshots bossState.charge once across projectUnitSkills -> interrupt/backlash/consequence (no impossible 即蓄力 omission on null->charge flip & throwing charge safe)', () => {
    const fumeP2 = makeUnit({
      uid: 'boss_f1_toctou',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 98,
      maxHp: 200,
      shield: 0,
      def: 10,
      statuses: [],
    });
    const waterCharge = makeCharge({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'water',
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'],
    });
    const attacker = makeUnit({
      uid: 'ally_f1_earth',
      speciesId: 'seal_stele',
      element: 'earth',
      atk: 30,
      skillIds: [PLAIN_EARTH_STRIKE.id],
    });

    // Across EVERY possible flip boundary N (0..8), Earth strike MUST emit '转阶转木惧金/即蓄力'
    // because BOTH charge === null AND charge === waterCharge (interrupted by Earth) trigger chargeOnEnter!
    for (let flipAfter = 0; flipAfter <= 8; flipAfter += 1) {
      let reads = 0;
      const flippingBossState = {
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        turnsSinceCharge: 0,
        summonCount: 0,
        get charge() {
          reads += 1;
          return reads <= flipAfter ? null : waterCharge;
        },
      } as unknown as BossBattleState;
      const runFlip = makeBossBattleRun({
        attacker,
        enemies: [fumeP2],
        floor: 5,
        encounterId: 'enc_f5_boss_abyss_fume',
        bossState: flippingBossState,
      });
      const summary = projectRunStateToViewModel(runFlip, { content: TEST_PACK }).battle!
        .activeSkills![0]!.impactPreview!.effectSummary;
      expect(summary, `flipAfter=${flipAfter} dropped 即蓄力 due to multi-read TOCTOU`).toContain(
        '转阶转木惧金/即蓄力',
      );
      assertCleanCopy(summary);
    }

    // Verify projectUnitSkills reads bossState.charge at most ONCE regardless of skill slot count (1 skill vs 3 skills -> 0 extra reads!)
    const countBossChargeReads = (skillIds: readonly string[]): number => {
      let reads = 0;
      const countedBossState = {
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        turnsSinceCharge: 0,
        summonCount: 0,
        get charge() {
          reads += 1;
          return waterCharge;
        },
      } as unknown as BossBattleState;
      const baseRunCounted = makeBossBattleRun({
        attacker: makeUnit({ ...attacker, skillIds }),
        enemies: [fumeP2],
        floor: 5,
        encounterId: 'enc_f5_boss_abyss_fume',
        bossState: countedBossState,
      });
      // Short-circuit computePactSetupHint so we measure ONLY projectUnitSkills reads per skill slot
      const runCounted: RunState = {
        ...baseRunCounted,
        battle: {
          ...baseRunCounted.battle!,
          pactFactors: { ...baseRunCounted.battle!.pactFactors!, conditionMet: false },
        },
      };
      projectRunStateToViewModel(runCounted, { content: TEST_PACK });
      return reads;
    };
    const readsFor1Skill = countBossChargeReads([PLAIN_EARTH_STRIKE.id]);
    const readsFor3Skills = countBossChargeReads([
      PLAIN_EARTH_STRIKE.id,
      PLAIN_FIRE_STRIKE.id,
      PLAIN_WATER_STRIKE.id,
    ]);
    expect(readsFor3Skills - readsFor1Skill).toBe(0);

    // Throwing bossState.charge getter must not crash projectUnitSkills
    const throwingChargeBossState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: fumeP2.uid,
      phase: 2,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      get charge(): BossChargeState | null {
        throw new Error('hostile charge getter');
      },
    } as unknown as BossBattleState;
    const runThrow = makeBossBattleRun({
      attacker,
      enemies: [fumeP2],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: throwingChargeBossState,
    });
    // Ensure safe fallback when bossState.charge throws inside projectUnitSkills / bossStage
    expect(() => projectRunStateToViewModel(runThrow, { content: TEST_PACK })).not.toThrow();
  });

  it('10. [369f1412 F3] uncastable (castable === false) counter-element skill crossing f5_abyss_fume P2->P3 floor while charging still previews /即蓄力 while keeping interruptsBossCharge gated', () => {
    const fumeP2 = makeUnit({
      uid: 'boss_f3_uncastable',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 96,
      maxHp: 200,
      shield: 0,
      def: 10,
      statuses: [],
    });
    const attacker = makeUnit({
      uid: 'ally_f3_lowcharge',
      speciesId: 'seal_stele',
      element: 'earth',
      atk: 30,
      charge: 0,
      maxCharge: 4,
      skillIds: ['seal_gavel'],
    });
    const runUncastable = makeBossBattleRun({
      attacker,
      enemies: [fumeP2],
      floor: 5,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: fumeP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 4500],
        charge: makeCharge({
          ultimateId: 'abyss_fume_cataclysm',
          element: 'water',
          remainingTurns: 2,
          totalTurns: 2,
          interruptKinds: ['counter_element', 'shield_break'],
        }),
      }),
    });
    const slot = projectRunStateToViewModel(runUncastable, { content: CONTENT_PACK }).battle!
      .activeSkills![0]!;
    expect(slot.id).toBe('seal_gavel');
    expect(slot.castable).toBe(false);
    expect(slot.interruptsBossCharge).toBeUndefined();
    const summary = slot.impactPreview!.effectSummary;
    // seal_gavel also applies charge_lock (cleansable), so all 3 tags appear: 转木惧金/清异留弱/即蓄力
    expect(summary).toContain('转阶转木惧金/清异留弱/即蓄力');
    assertCleanCopy(summary);
  });
});
