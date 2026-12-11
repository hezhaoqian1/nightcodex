import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  computePactFactors,
  createInitialBattleState,
  handleAttemptPact,
  handleBattleSwitch,
  handleUseSkill,
  isBossTargetEnemy,
} from '../src/sim/battle/combat';
import { isBossPhaseLockedForPact, type BossBattleState } from '../src/sim/boss/index';
import {
  createRun,
  type BattleState,
  type CreatureInstance,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  formatBondConditionLabel,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

function findUnboundNoCondSpecies() {
  const species = CONTENT_PACK.species.find(
    (s) =>
      s.bondCondition === undefined &&
      s.id !== 'echo_eave' &&
      s.id !== 'corrode_moss',
  );
  if (species === undefined) {
    throw new Error('Expected at least one unbound species without explicit bondCondition');
  }
  return species;
}

function makeEnemy(
  speciesId: string,
  overrides: Partial<CreatureInstance> & { readonly uid: string },
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (species === undefined) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    uid: overrides.uid,
    speciesId: species.id,
    clan: overrides.clan ?? species.clan,
    element: overrides.element ?? species.element,
    row: overrides.row ?? 'front',
    hp: overrides.hp ?? 120,
    maxHp: overrides.maxHp ?? 120,
    atk: overrides.atk ?? 10,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 8,
    shield: overrides.shield ?? 20,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 3,
    skillIds: overrides.skillIds ?? [...species.skillIds],
    statuses: overrides.statuses ?? [],
    affixes: overrides.affixes ?? [],
    level: overrides.level ?? 3,
  };
}

function makeBossState(
  bossUid: string,
  overrides?: Partial<BossBattleState>,
): BossBattleState {
  return {
    archetypeId: 'f3_kiln',
    bossUid,
    phase: 2,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: null,
    ...overrides,
  };
}

const TAP_SKILL: SkillDef = {
  id: 'test_nonfirst_tap',
  name: 'Test Tap',
  clan: 'echo',
  element: 'water',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 5,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 5 }],
  description: 'Low-damage single-target probe skill.',
};

const EXECUTE_SKILL: SkillDef = {
  id: 'test_nonfirst_execute',
  name: 'Test Execute',
  clan: 'echo',
  element: 'water',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 500,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 500 }],
  description: 'High-damage single-target probe skill.',
};

const TEST_CONTENT = {
  ...CONTENT_PACK,
  skills: [...CONTENT_PACK.skills, TAP_SKILL, EXECUTE_SKILL],
};

function makeNonFirstBossRunState(params: {
  readonly seed?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly brokenEnemyUids?: readonly string[];
  readonly enemyShieldBroken?: boolean;
  readonly activeFainted?: boolean;
}): RunState {
  const baseRun = createRun(params.seed ?? 15013, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: TEST_CONTENT,
    maxFloors: 5,
  });
  const members = baseRun.party.members.map((member, idx) =>
    idx === 0
      ? {
          ...member,
          hp: params.activeFainted === true ? 0 : 600,
          maxHp: 600,
          atk: 50,
          spd: 999,
          skillIds: [TAP_SKILL.id, EXECUTE_SKILL.id],
        }
      : {
          ...member,
          hp: 600,
          maxHp: 600,
          atk: 50,
          spd: 999,
          skillIds: [TAP_SKILL.id, EXECUTE_SKILL.id],
        },
  );
  const party = {
    ...baseRun.party,
    activeIndex: 0,
    members,
  };
  const encounter: EncounterNode = {
    id: 'enc_r15_nonfirst_bossuid',
    speciesId: params.enemies[1]?.speciesId ?? params.enemies[0]?.speciesId ?? 'ember_kiln',
    pos: { x: 1, y: 1 },
    tier: 'boss',
    aiState: 'idle',
    aggroRadius: 0,
    resolved: false,
  };
  const initBattle = createInitialBattleState(
    encounter,
    params.enemies,
    party,
    baseRun.floorHostility,
    TEST_CONTENT,
    baseRun.relics,
    false,
    0,
    params.bossState,
  );
  const battle: BattleState = {
    ...initBattle,
    turn: 2,
    bossState: params.bossState,
    enemyShieldBroken: params.enemyShieldBroken ?? (params.brokenEnemyUids?.length ?? 0) > 0,
    brokenEnemyUids: params.brokenEnemyUids ?? [],
    enemyAdvantageHits: 0,
    enemyAdvantageHitsByUid: {},
  };
  return {
    ...baseRun,
    floor: 3,
    phase: 'battle',
    party,
    dungeon: {
      ...baseRun.dungeon,
      encounters: [encounter],
    },
    battle,
    lastEvents: [],
  };
}

describe('Boss Audit R15 [QA-Sim-NonFirstBossUid]: non-first bossUid parity across combat & liveAdapter', () => {
  const noCondSpecies = findUnboundNoCondSpecies();

  it('resolves boss identity by bossUid when escort occupies enemies[0] (dense & sparse)', () => {
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'enemy_escort_0',
      row: 'front',
      hp: 90,
      maxHp: 90,
      shield: 15,
    });
    const boss = makeEnemy(noCondSpecies.id, {
      uid: 'enemy_boss_1',
      row: 'back',
      hp: 260,
      maxHp: 260,
      shield: 40,
    });
    const escortClone: CreatureInstance = { ...escort, hp: 45 };
    const bossClone: CreatureInstance = { ...boss, hp: 180 };

    const dense = [escort, boss];
    const sparse = [null as unknown as CreatureInstance, escort, boss];

    for (const enemies of [dense, sparse]) {
      expect(isBossTargetEnemy(true, enemies, boss, boss.uid)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, bossClone, boss.uid)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, escort, boss.uid)).toBe(false);
      expect(isBossTargetEnemy(true, enemies, escortClone, boss.uid)).toBe(false);
      expect(isBossTargetEnemy(false, enemies, boss, boss.uid)).toBe(false);
      expect(isBossTargetEnemy(false, enemies, escort, boss.uid)).toBe(false);
      expect(isBossTargetEnemy(true, enemies, null, boss.uid)).toBe(false);
    }
  });

  it('aligns createInitialBattleState, computePactFactors, handleAttemptPact, turn-end pactFactors, and handleBattleSwitch when enemies = [escort, boss]', () => {
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'escort_front',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
    });
    const boss = makeEnemy(noCondSpecies.id, {
      uid: 'boss_back',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 35,
    });
    const bossState = makeBossState(boss.uid, { phase: 2, maxPhases: 2 });
    const state = makeNonFirstBossRunState({
      enemies: [escort, boss],
      bossState,
    });

    // 1. createInitialBattleState (L1896): primaryEnemy is escort -> NOT boss, no shield_broken gate
    expect(state.battle?.pactTargetUid).toBe(escort.uid);
    expect(state.battle?.pactFactors.bondCondition).toBeNull();
    expect(state.battle?.pactFactors.conditionMet).toBe(true);

    // 2. computePactFactors directly with bossUid
    const escortFactors = computePactFactors(
      escort,
      state.party,
      state.floorHostility,
      isBossTargetEnemy(true, [escort, boss], escort, bossState.bossUid),
      false,
      2,
      TEST_CONTENT,
      0,
      0,
      [],
      {},
      isBossPhaseLockedForPact(bossState, escort),
    );
    const bossFactors = computePactFactors(
      boss,
      state.party,
      state.floorHostility,
      isBossTargetEnemy(true, [escort, boss], boss, bossState.bossUid),
      false,
      2,
      TEST_CONTENT,
      0,
      0,
      [],
      {},
      isBossPhaseLockedForPact(bossState, boss),
    );
    expect(escortFactors.bondCondition).toBeNull();
    expect(escortFactors.conditionMet).toBe(true);
    expect(bossFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(bossFactors.conditionMet).toBe(false);

    // 3. handleAttemptPact (L4005 + mid-turn L2758):
    //    - targeting escort (index 0) MUST execute pact_attempted (not rejected as boss)
    const escortPactRes = handleAttemptPact(
      state,
      { type: 'attempt_pact', targetIndex: 0 },
      state.tick + 1,
      TEST_CONTENT,
    );
    expect(
      escortPactRes.lastEvents.some((ev) => ev.type === 'action_ignored'),
      'escort pact must not be ignored',
    ).toBe(false);
    expect(
      escortPactRes.lastEvents.some(
        (ev) => ev.type === 'pact_attempted' && ev.targetUid === escort.uid,
      ),
      'escort pact must execute',
    ).toBe(true);

    //    - targeting boss (index 1, final phase, unbroken shield) MUST be rejected with pact_condition_not_met
    const bossPactRes = handleAttemptPact(
      state,
      { type: 'attempt_pact', targetIndex: 1 },
      state.tick + 1,
      TEST_CONTENT,
    );
    expect(
      bossPactRes.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
      'unbroken boss at enemies[1] must be rejected by shield_broken condition',
    ).toBe(true);
    expect(bossPactRes.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(false);

    // 4. Turn-end nextBattle.pactFactors (L3821):
    //    - non-lethal tap keeps escort as primaryEnemy -> bondCondition remains null, conditionMet true
    const afterTap = handleUseSkill(
      state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      state.tick + 1,
      TEST_CONTENT,
    );
    expect(afterTap.battle?.pactTargetUid).toBe(escort.uid);
    expect(afterTap.battle?.pactFactors.bondCondition).toBeNull();
    expect(afterTap.battle?.pactFactors.conditionMet).toBe(true);

    //    - lethal hit kills escort -> boss becomes primaryEnemy -> bondCondition flips to shield_broken (unmet)
    const afterKillEscort = handleUseSkill(
      state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      state.tick + 1,
      TEST_CONTENT,
    );
    expect(afterKillEscort.battle?.pactTargetUid).toBe(boss.uid);
    expect(afterKillEscort.battle?.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(afterKillEscort.battle?.pactFactors.conditionMet).toBe(false);

    // 5. Forced replacement handleBattleSwitch (L4296): primaryEnemy is escort -> NOT boss
    const faintedActiveState = makeNonFirstBossRunState({
      enemies: [escort, boss],
      bossState,
      activeFainted: true,
    });
    const afterSwitch = handleBattleSwitch(
      faintedActiveState,
      1,
      faintedActiveState.tick + 1,
      TEST_CONTENT,
    );
    expect(afterSwitch.battle?.pactTargetUid).toBe(escort.uid);
    expect(afterSwitch.battle?.pactFactors.bondCondition).toBeNull();
    expect(afterSwitch.battle?.pactFactors.conditionMet).toBe(true);
  });

  it('matches liveAdapter projectRunStateToViewModel for both escort (index 0) and boss (index 1) across phase-locked, unbroken, and broken states', () => {
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'escort_live_0',
      row: 'front',
      hp: 85,
      maxHp: 85,
      shield: 0,
    });
    const boss = makeEnemy(noCondSpecies.id, {
      uid: 'boss_live_1',
      row: 'back',
      hp: 260,
      maxHp: 260,
      shield: 40,
    });

    // Case A: Final phase, boss shield unbroken
    const finalUnbroken = makeNonFirstBossRunState({
      enemies: [escort, boss],
      bossState: makeBossState(boss.uid, { phase: 2, maxPhases: 2 }),
      brokenEnemyUids: [],
    });
    const vmEscortA = projectRunStateToViewModel(finalUnbroken, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmEscortA.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmEscortA.battle?.foes[1]?.isBoss).toBe(true);
    expect(vmEscortA.battle?.binding?.targetInstanceId).toBe(escort.uid);
    expect(vmEscortA.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmEscortA.battle?.binding?.conditionMet).toBe(true);

    const simEscortA = handleAttemptPact(
      finalUnbroken,
      { type: 'attempt_pact', targetIndex: 0 },
      finalUnbroken.tick + 1,
      TEST_CONTENT,
    );
    expect(simEscortA.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(
      vmEscortA.battle?.binding?.conditionMet,
    );

    const vmBossA = projectRunStateToViewModel(finalUnbroken, {
      content: TEST_CONTENT,
      selectedTargetIndex: 1,
    });
    expect(vmBossA.battle?.binding?.targetInstanceId).toBe(boss.uid);
    expect(vmBossA.battle?.binding?.bondConditionLabel).toBe(
      formatBondConditionLabel({ kind: 'shield_broken' }),
    );
    expect(vmBossA.battle?.binding?.conditionMet).toBe(false);

    const simBossA = handleAttemptPact(
      finalUnbroken,
      { type: 'attempt_pact', targetIndex: 1 },
      finalUnbroken.tick + 1,
      TEST_CONTENT,
    );
    expect(simBossA.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(
      vmBossA.battle?.binding?.conditionMet,
    );

    // Case B: Phase 1 (locked) even if boss shield was broken
    const phase1Broken = makeNonFirstBossRunState({
      enemies: [escort, { ...boss, shield: 0 }],
      bossState: makeBossState(boss.uid, { phase: 1, maxPhases: 2 }),
      brokenEnemyUids: [boss.uid],
      enemyShieldBroken: true,
    });
    const vmEscortB = projectRunStateToViewModel(phase1Broken, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmEscortB.battle?.binding?.conditionMet).toBe(true);
    const simEscortB = handleAttemptPact(
      phase1Broken,
      { type: 'attempt_pact', targetIndex: 0 },
      phase1Broken.tick + 1,
      TEST_CONTENT,
    );
    expect(simEscortB.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);

    const vmBossB = projectRunStateToViewModel(phase1Broken, {
      content: TEST_CONTENT,
      selectedTargetIndex: 1,
    });
    expect(vmBossB.battle?.binding?.conditionMet).toBe(false);
    const simBossB = handleAttemptPact(
      phase1Broken,
      { type: 'attempt_pact', targetIndex: 1 },
      phase1Broken.tick + 1,
      TEST_CONTENT,
    );
    expect(
      simBossB.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);

    // Case C: Final phase, boss shield broken -> both liveAdapter & combat allow boss pact
    const finalBroken = makeNonFirstBossRunState({
      enemies: [escort, { ...boss, shield: 0 }],
      bossState: makeBossState(boss.uid, { phase: 2, maxPhases: 2 }),
      brokenEnemyUids: [boss.uid],
      enemyShieldBroken: true,
    });
    const vmBossC = projectRunStateToViewModel(finalBroken, {
      content: TEST_CONTENT,
      selectedTargetIndex: 1,
    });
    expect(vmBossC.battle?.binding?.conditionMet).toBe(true);
    const simBossC = handleAttemptPact(
      finalBroken,
      { type: 'attempt_pact', targetIndex: 1 },
      finalBroken.tick + 1,
      TEST_CONTENT,
    );
    expect(
      simBossC.lastEvents.some((ev) => ev.type === 'pact_attempted' && ev.targetUid === boss.uid),
    ).toBe(true);
  });

  it('preserves 3-arg legacy fallback and blank/null/missing bossUid fallback to lead enemy', () => {
    const first = makeEnemy(noCondSpecies.id, { uid: 'lead_0', row: 'front' });
    const second = makeEnemy(noCondSpecies.id, { uid: 'other_1', row: 'back' });
    const firstClone: CreatureInstance = { ...first, hp: 55 };
    const dense = [first, second];
    const sparse = [null as unknown as CreatureInstance, first, second];

    // 3-arg legacy calls
    for (const enemies of [dense, sparse]) {
      expect(isBossTargetEnemy(true, enemies, first)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, firstClone)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, second)).toBe(false);
    }

    // Blank, null, undefined, and non-existent bossUid all safely fall back to lead enemy
    const fallbackBossUids: ReadonlyArray<string | null | undefined> = [
      undefined,
      null,
      '',
      '   ',
      '\t\n ',
      '\u3000',
      'nonexistent_boss_uid',
    ];
    for (const badBossUid of fallbackBossUids) {
      for (const enemies of [dense, sparse]) {
        expect(isBossTargetEnemy(true, enemies, first, badBossUid)).toBe(true);
        expect(isBossTargetEnemy(true, enemies, firstClone, badBossUid)).toBe(true);
        expect(isBossTargetEnemy(true, enemies, second, badBossUid)).toBe(false);
      }
    }

    // Blank-UID lead still uses object identity when bossUid is missing/non-matching
    const blankLead = makeEnemy(noCondSpecies.id, { uid: '', row: 'front' });
    const blankEscort = makeEnemy(noCondSpecies.id, { uid: '', row: 'back' });
    expect(isBossTargetEnemy(true, [blankLead, blankEscort], blankLead, 'missing_uid')).toBe(true);
    expect(isBossTargetEnemy(true, [blankLead, blankEscort], blankEscort, 'missing_uid')).toBe(false);
    expect(
      isBossTargetEnemy(true, [blankLead, blankEscort], { ...blankLead, hp: 10 }, 'missing_uid'),
    ).toBe(false);
  });

  it('does not misclassify a living escort as boss when the boss matching bossUid is already defeated (hp = 0)', () => {
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'living_escort',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
    });
    const deadBoss = makeEnemy(noCondSpecies.id, {
      uid: 'dead_boss',
      row: 'back',
      hp: 0,
      maxHp: 260,
      shield: 0,
    });
    const bossState = makeBossState(deadBoss.uid, { phase: 2, maxPhases: 2 });

    // Both orderings: [escort, deadBoss] (escort at enemies[0]) and [deadBoss, escort]
    const escortFirst = [escort, deadBoss];
    const deadBossFirst = [deadBoss, escort];

    expect(isBossTargetEnemy(true, escortFirst, escort, deadBoss.uid)).toBe(false);
    expect(isBossTargetEnemy(true, escortFirst, deadBoss, deadBoss.uid)).toBe(true);
    expect(isBossTargetEnemy(true, deadBossFirst, escort, deadBoss.uid)).toBe(false);
    expect(isBossTargetEnemy(true, deadBossFirst, deadBoss, deadBoss.uid)).toBe(true);

    // Full battle + liveAdapter parity when enemies = [livingEscort, deadBoss]
    const stateEscortFirst = makeNonFirstBossRunState({
      enemies: escortFirst,
      bossState,
    });
    expect(stateEscortFirst.battle?.pactTargetUid).toBe(escort.uid);
    expect(stateEscortFirst.battle?.pactFactors.bondCondition).toBeNull();
    expect(stateEscortFirst.battle?.pactFactors.conditionMet).toBe(true);

    const vmEscortFirst = projectRunStateToViewModel(stateEscortFirst, {
      content: TEST_CONTENT,
      selectedTargetIndex: 0,
    });
    expect(vmEscortFirst.battle?.foes[0]?.isBoss).toBe(false);
    expect(vmEscortFirst.battle?.foes[1]?.isBoss).toBe(true);
    expect(vmEscortFirst.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmEscortFirst.battle?.binding?.conditionMet).toBe(true);

    const pactRes = handleAttemptPact(
      stateEscortFirst,
      { type: 'attempt_pact', targetIndex: 0 },
      stateEscortFirst.tick + 1,
      TEST_CONTENT,
    );
    expect(
      pactRes.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(false);
    expect(
      pactRes.lastEvents.some((ev) => ev.type === 'pact_attempted' && ev.targetUid === escort.uid),
    ).toBe(true);

    // Post-switch and post-turn pactFactors also keep living escort non-boss
    const afterTapDeadBoss = handleUseSkill(
      stateEscortFirst,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      stateEscortFirst.tick + 1,
      TEST_CONTENT,
    );
    expect(afterTapDeadBoss.battle?.pactFactors.bondCondition).toBeNull();
    expect(afterTapDeadBoss.battle?.pactFactors.conditionMet).toBe(true);

    const faintedSwitchState = makeNonFirstBossRunState({
      enemies: escortFirst,
      bossState,
      activeFainted: true,
    });
    const afterSwitchDeadBoss = handleBattleSwitch(
      faintedSwitchState,
      1,
      faintedSwitchState.tick + 1,
      TEST_CONTENT,
    );
    expect(afterSwitchDeadBoss.battle?.pactFactors.bondCondition).toBeNull();
    expect(afterSwitchDeadBoss.battle?.pactFactors.conditionMet).toBe(true);
  });
});
