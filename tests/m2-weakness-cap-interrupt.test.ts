import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'fire',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 3,
    hp: overrides.hp ?? 140,
    maxHp: overrides.maxHp ?? Math.max(140, overrides.hp ?? 140),
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 8,
    spd: overrides.spd ?? 12,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    powerScaleBp: overrides.powerScaleBp ?? 10000,
  };
}

function makeSkill(overrides: Partial<SkillDef> & Pick<SkillDef, 'id'>): SkillDef {
  return {
    name: overrides.id,
    description: overrides.id,
    element: 'fire',
    target: 'enemy_active',
    effect: 'damage',
    power: 0,
    cost: { type: 'none', amount: 0 },
    trigger: 'active',
    ...overrides,
  };
}

function withCustomSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function makeFumeCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: overrides.ultimateId ?? 'fume_blight',
    element: overrides.element ?? 'fire',
    targetRow: overrides.targetRow ?? 'all',
    basePower: overrides.basePower ?? 90,
    pierceShield: overrides.pierceShield ?? false,
    remainingTurns: overrides.remainingTurns ?? 2,
    totalTurns: overrides.totalTurns ?? 2,
    interruptKinds: overrides.interruptKinds ?? ['clear_adds', 'min_weakness', 'charge_lock'],
    interruptMinWeakness: overrides.interruptMinWeakness ?? 2,
    backlashDamageBp: overrides.backlashDamageBp ?? 1200,
    backlashWeakness: overrides.backlashWeakness ?? 2,
    backlashVulnerable: overrides.backlashVulnerable ?? 2,
  };
}

function makeFumeBossState(
  bossUid: string,
  charge: BossChargeState | null,
  overrides: Partial<BossBattleState> = {},
): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_fume',
    bossUid,
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge,
  };
}

function makeCleanBattleRun(opts: {
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly turn?: number;
  readonly floor?: number;
}): RunState {
  const base = createRun(20261210, {
    starterParty: [{ speciesId: 'seal_stele' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: opts.floor ?? 3,
    phase: 'battle',
    party: {
      ...base.party,
      members: opts.party,
      activeIndex: opts.activeIndex ?? 0,
    },
    battle: {
      encounterId: 'enc_f3_boss_fume',
      isBoss: true,
      turn: opts.turn ?? 2,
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
        weakness: firstLiving?.weakness ?? 0,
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

describe('[M2-B-2] 5-stack weakness cap min_weakness boss interrupt wiring', () => {
  it('1. interrupts charging Boss at 5/5 weakness when on_hit passive (real uni_rubble_ward & AoE on_hit) counters Boss', () => {
    const plainStrike = makeSkill({
      id: 'test_m2b2_plain_strike',
      element: 'fire',
      target: 'enemy_active',
      effect: 'damage',
      power: 50,
      effects: [{ kind: 'damage', power: 50 }],
    });
    const bossThorns = makeSkill({
      id: 'test_m2b2_boss_thorns',
      element: 'fire',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 60,
      effects: [{ kind: 'damage', power: 60 }],
    });
    const enemyPoke = makeSkill({
      id: 'test_m2b2_enemy_poke',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 70,
      effects: [{ kind: 'damage', power: 70 }],
    });
    const playerWaitHeal = makeSkill({
      id: 'test_m2b2_wait_heal',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 5,
      chargeGain: 0,
      effects: [{ kind: 'heal', power: 5 }],
    });
    const aoeOnHitWeak = makeSkill({
      id: 'test_m2b2_aoe_on_hit_weak',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'apply_weakness',
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'enemy_all' }],
    });
    const pack = withCustomSkills([
      plainStrike,
      bossThorns,
      enemyPoke,
      playerWaitHeal,
      aoeOnHitWeak,
    ]);

    // 1A. Real uni_rubble_ward depth-2 counter against Boss at 5/5 weakness
    const bossA = makeUnit({
      uid: 'boss_fume_1a',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 220,
      maxHp: 220,
      shield: 0,
      atk: 24,
      def: 6,
      spd: 10,
      weakness: 5,
      skillIds: ['basic_strike', bossThorns.id],
    });
    const allyA = makeUnit({
      uid: 'ally_rubble_1a',
      speciesId: 'seal_stele',
      element: 'fire',
      row: 'front',
      hp: 180,
      maxHp: 180,
      shield: 0,
      atk: 20,
      def: 6,
      spd: 30,
      skillIds: [plainStrike.id, 'uni_rubble_ward'],
    });
    const run1A = makeCleanBattleRun({
      party: [allyA],
      enemies: [bossA],
      bossState: makeFumeBossState(
        bossA.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });

    const next1A = step(run1A, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(next1A.lastEvents.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
    expect(
      next1A.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === bossA.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(next1A.battle?.bossState?.charge).toBeNull();
    // Verify uni_rubble_ward actually executed (+7 shield)
    expect(next1A.party.members[0]!.shield).toBeGreaterThanOrEqual(7);

    // 1B. Negative control: player shield absorbs Boss counter -> uni_rubble_ward does NOT trigger -> NO interrupt
    const shieldedRun1A = makeCleanBattleRun({
      party: [{ ...allyA, shield: 500 }],
      enemies: [bossA],
      bossState: makeFumeBossState(
        bossA.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const nextShielded = step(
      shieldedRun1A,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );
    expect(nextShielded.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    expect(nextShielded.battle?.bossState?.charge).not.toBeNull();

    // 1C. Enemy escort attacks player during enemy speed slot -> player AoE on_hit weakness passive interrupts 5/5 Boss
    const escort1C = makeUnit({
      uid: 'escort_1c',
      speciesId: 'corrode_thorn',
      element: 'wood',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 26,
      def: 8,
      spd: 40,
      skillIds: [enemyPoke.id],
    });
    const boss1C = makeUnit({
      uid: 'boss_fume_1c',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'back',
      hp: 220,
      maxHp: 220,
      shield: 0,
      atk: 20,
      def: 6,
      spd: 10,
      weakness: 5,
      skillIds: ['basic_strike'],
    });
    const ally1C = makeUnit({
      uid: 'ally_aoe_counter_1c',
      speciesId: 'seal_stele',
      element: 'fire',
      row: 'front',
      hp: 180,
      maxHp: 180,
      shield: 0,
      spd: 12,
      skillIds: [playerWaitHeal.id, aoeOnHitWeak.id],
    });
    const run1C = makeCleanBattleRun({
      party: [ally1C],
      enemies: [escort1C, boss1C],
      bossState: makeFumeBossState(
        boss1C.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const next1C = step(run1C, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(
      next1C.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss1C.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(next1C.battle?.bossState?.charge).toBeNull();
  });

  it('2. interrupts charging Boss at 5/5 weakness via replacement promotion on_enter passive & guards forced switch passive affordability', () => {
    const escortKillStrike = makeSkill({
      id: 'test_m2b2_escort_kill',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 200,
      effects: [{ kind: 'damage', power: 200 }],
    });
    const playerWaitHeal = makeSkill({
      id: 'test_m2b2_wait_2',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 5,
      chargeGain: 0,
      effects: [{ kind: 'heal', power: 5 }],
    });
    const enterWeakAll = makeSkill({
      id: 'test_m2b2_enter_weak_all',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_weakness',
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'enemy_all' }],
    });
    const enterWeakCostCharge3 = makeSkill({
      id: 'test_m2b2_enter_weak_charge3',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_weakness',
      cost: { type: 'charge', amount: 3 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'enemy_all' }],
    });
    const pack = withCustomSkills([
      escortKillStrike,
      playerWaitHeal,
      enterWeakAll,
      enterWeakCostCharge3,
    ]);

    // 2A. Faster escort KOs active ally -> bench replacement promotes -> on_enter applies weakness to 5/5 Boss -> interrupts!
    const escort = makeUnit({
      uid: 'escort_2a',
      speciesId: 'corrode_thorn',
      element: 'wood',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 45,
      def: 8,
      spd: 40,
      skillIds: [escortKillStrike.id],
    });
    const boss = makeUnit({
      uid: 'boss_fume_2a',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'back',
      hp: 220,
      maxHp: 220,
      shield: 0,
      spd: 10,
      weakness: 5,
      skillIds: ['basic_strike'],
    });
    const frailActive = makeUnit({
      uid: 'ally_frail_2a',
      speciesId: 'seal_stele',
      element: 'fire',
      row: 'front',
      hp: 1,
      maxHp: 100,
      shield: 0,
      spd: 10,
      skillIds: [playerWaitHeal.id],
    });
    const benchReplacer = makeUnit({
      uid: 'ally_replacer_2a',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 140,
      maxHp: 140,
      spd: 10,
      skillIds: [playerWaitHeal.id, enterWeakAll.id],
    });
    const run2A = makeCleanBattleRun({
      party: [frailActive, benchReplacer],
      activeIndex: 0,
      enemies: [escort, boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });

    const next2A = step(run2A, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(next2A.party.activeIndex).toBe(1);
    expect(next2A.lastEvents.some((e) => e.type === 'unit_fainted' && e.uid === frailActive.uid)).toBe(
      true,
    );
    expect(next2A.lastEvents.some((e) => e.type === 'active_switched' && e.toIndex === 1)).toBe(
      true,
    );
    expect(
      next2A.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(next2A.battle?.bossState?.charge).toBeNull();

    // 2B. Forced switch (handleBattleSwitch when active hp === 0):
    //     unaffordable on_enter passive (charge 0 < 3) must NOT false-positive interrupt,
    //     while affordable on_enter passive (charge 3 >= 3) MUST interrupt 5/5 Boss!
    const deadActive = { ...frailActive, hp: 0 };
    const benchUnaffordable = makeUnit({
      uid: 'ally_forced_2b',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 140,
      maxHp: 140,
      charge: 0,
      maxCharge: 4,
      skillIds: [playerWaitHeal.id, enterWeakCostCharge3.id],
    });
    const run2BNoCharge = makeCleanBattleRun({
      party: [deadActive, benchUnaffordable],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const next2BNoCharge = step(run2BNoCharge, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(next2BNoCharge.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    expect(next2BNoCharge.battle?.bossState?.charge).not.toBeNull();

    const run2BWithCharge = makeCleanBattleRun({
      party: [deadActive, { ...benchUnaffordable, charge: 3 }],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const next2BWithCharge = step(run2BWithCharge, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(
      next2BWithCharge.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(next2BWithCharge.battle?.bossState?.charge).toBeNull();
  });

  it('3. interrupts charging Boss at 5/5 weakness via EOT on_turn_end passive (and respects passive affordability)', () => {
    const playerWaitHeal = makeSkill({
      id: 'test_m2b2_wait_3',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 5,
      chargeGain: 0,
      effects: [{ kind: 'heal', power: 5 }],
    });
    const eotWeak = makeSkill({
      id: 'test_m2b2_eot_weak',
      element: 'water',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'apply_weakness',
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    });
    const eotWeakCostCharge3 = makeSkill({
      id: 'test_m2b2_eot_weak_charge3',
      element: 'water',
      trigger: 'on_turn_end',
      target: 'enemy_active',
      effect: 'apply_weakness',
      cost: { type: 'charge', amount: 3 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    });
    const pack = withCustomSkills([playerWaitHeal, eotWeak, eotWeakCostCharge3]);

    const boss = makeUnit({
      uid: 'boss_fume_3',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 220,
      maxHp: 220,
      shield: 0,
      spd: 10,
      weakness: 5,
      skillIds: ['basic_strike'],
    });
    const allyEot = makeUnit({
      uid: 'ally_eot_3',
      speciesId: 'corrode_moss',
      element: 'water',
      row: 'front',
      hp: 150,
      maxHp: 150,
      spd: 30,
      charge: 0,
      skillIds: [playerWaitHeal.id, eotWeak.id],
    });

    const run3 = makeCleanBattleRun({
      party: [allyEot],
      enemies: [boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const next3 = step(run3, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(next3.lastEvents.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
    expect(
      next3.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(next3.battle?.bossState?.charge).toBeNull();

    // Negative control: unaffordable on_turn_end passive must NOT interrupt 5/5 Boss
    const run3Unaffordable = makeCleanBattleRun({
      party: [{ ...allyEot, charge: 0, skillIds: [playerWaitHeal.id, eotWeakCostCharge3.id] }],
      enemies: [boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const next3Unaffordable = step(run3Unaffordable, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(next3Unaffordable.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
    expect(next3Unaffordable.battle?.bossState?.charge).not.toBeNull();
  });

  it('4. dead caster negative control: caster killed by enemy on_hit counter before apply_status(weakness) must NOT false-positive interrupt 5/5 Boss', () => {
    const damageThenWeakness = makeSkill({
      id: 'test_m2b2_dmg_then_weak',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      effects: [
        { kind: 'damage', power: 45 },
        { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
      ],
    });
    const bossLethalCounter = makeSkill({
      id: 'test_m2b2_boss_lethal_counter',
      element: 'fire',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 400,
      effects: [{ kind: 'damage', power: 400 }],
    });
    const passiveFreeHeal = makeSkill({
      id: 'test_m2b2_bench_heal',
      element: 'fire',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 10,
      effects: [{ kind: 'heal', power: 10 }],
    });
    const pack = withCustomSkills([damageThenWeakness, bossLethalCounter, passiveFreeHeal]);

    const boss = makeUnit({
      uid: 'boss_fume_4',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      hp: 240,
      maxHp: 240,
      shield: 0,
      atk: 45,
      def: 6,
      spd: 10,
      weakness: 5,
      skillIds: ['basic_strike', bossLethalCounter.id],
    });
    const doomedCaster = makeUnit({
      uid: 'ally_doomed_4',
      speciesId: 'seal_stele',
      element: 'fire',
      row: 'front',
      hp: 5,
      maxHp: 120,
      shield: 0,
      atk: 20,
      def: 4,
      spd: 30,
      skillIds: [damageThenWeakness.id],
    });
    const benchSurvivor = makeUnit({
      uid: 'ally_bench_4',
      speciesId: 'echo_well',
      element: 'fire',
      row: 'back',
      hp: 150,
      maxHp: 150,
      spd: 10,
      skillIds: [passiveFreeHeal.id],
    });

    const run4Dead = makeCleanBattleRun({
      party: [doomedCaster, benchSurvivor],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });

    const next4Dead = step(run4Dead, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(next4Dead.phase).toBe('battle');
    expect(next4Dead.party.members[0]!.hp).toBe(0);
    expect(next4Dead.party.activeIndex).toBe(1);
    expect(
      next4Dead.lastEvents.some((e) => e.type === 'unit_fainted' && e.uid === doomedCaster.uid),
    ).toBe(true);
    expect(next4Dead.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    expect(next4Dead.battle?.bossState?.charge).not.toBeNull();

    // Positive control: surviving caster executes effect #2 (apply_status weakness) -> interrupts 5/5 Boss!
    const run4Alive = makeCleanBattleRun({
      party: [{ ...doomedCaster, hp: 500, maxHp: 500 }, benchSurvivor],
      activeIndex: 0,
      enemies: [boss],
      bossState: makeFumeBossState(
        boss.uid,
        makeFumeCharge({ interruptKinds: ['min_weakness'], interruptMinWeakness: 2 }),
      ),
    });
    const next4Alive = step(run4Alive, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(next4Alive.party.members[0]!.hp).toBeGreaterThan(0);
    expect(
      next4Alive.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === boss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(next4Alive.battle?.bossState?.charge).toBeNull();
  });

  it('5. f3_fume escort target precision: front escort absorbing single-target weakness never interrupts back-row 5/5 Boss; direct hit on Boss interrupts accurately', () => {
    const legacyApplyWeak = makeSkill({
      id: 'test_m2b2_legacy_weak',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 2,
    });
    const enterSingleFrontWeak = makeSkill({
      id: 'test_m2b2_enter_front_weak',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'apply_weakness',
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
    });
    const enterSingleBackWeak = makeSkill({
      id: 'test_m2b2_enter_back_weak',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'apply_weakness',
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
    });
    const escortIdleHeal = makeSkill({
      id: 'test_m2b2_escort_idle',
      element: 'wood',
      trigger: 'active',
      target: 'self',
      effect: 'heal',
      power: 1,
      effects: [{ kind: 'heal', power: 1 }],
    });
    const pack = withCustomSkills([
      legacyApplyWeak,
      enterSingleFrontWeak,
      enterSingleBackWeak,
      escortIdleHeal,
    ]);

    const frontEscort = makeUnit({
      uid: 'escort_front_5',
      speciesId: 'corrode_thorn',
      element: 'wood',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 5,
      weakness: 0,
      skillIds: [escortIdleHeal.id],
    });
    const backFumeBoss = makeUnit({
      uid: 'boss_f3_fume_5',
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'back',
      hp: 240,
      maxHp: 240,
      shield: 0,
      spd: 10,
      weakness: 5,
      skillIds: ['basic_strike'],
    });
    const activeAlly = makeUnit({
      uid: 'ally_lead_5',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'front',
      hp: 160,
      maxHp: 160,
      spd: 30,
      skillIds: ['uni_moss_dew', legacyApplyWeak.id],
    });
    const benchFrontEnter = makeUnit({
      uid: 'ally_bench_front_enter_5',
      speciesId: 'echo_well',
      element: 'water',
      row: 'back',
      hp: 150,
      maxHp: 150,
      spd: 30,
      skillIds: ['uni_moss_dew', enterSingleFrontWeak.id],
    });
    const benchBackEnter = makeUnit({
      uid: 'ally_bench_back_enter_5',
      speciesId: 'echo_well',
      element: 'water',
      row: 'back',
      hp: 150,
      maxHp: 150,
      spd: 30,
      skillIds: ['uni_moss_dew', enterSingleBackWeak.id],
    });

    const baseRun = makeCleanBattleRun({
      party: [activeAlly, benchFrontEnter, benchBackEnter],
      activeIndex: 0,
      enemies: [frontEscort, backFumeBoss],
      bossState: makeFumeBossState(backFumeBoss.uid, makeFumeCharge()),
    });

    // 5A. Structured single-target uni_moss_dew hits front escort (index 0) -> MUST NOT interrupt back-row 5/5 Boss!
    const nextHitEscort = step(baseRun, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(
      nextHitEscort.lastEvents.some(
        (e) => e.type === 'weakness_applied' && e.targetUid === frontEscort.uid,
      ),
    ).toBe(true);
    expect(nextHitEscort.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(false);
    expect(nextHitEscort.battle?.bossState?.charge).not.toBeNull();

    // 5B. Structured single-target uni_moss_dew hits back-row 5/5 Boss (index 1) -> MUST interrupt!
    const nextHitBoss = step(baseRun, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, pack);
    expect(
      nextHitBoss.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === backFumeBoss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(nextHitBoss.battle?.bossState?.charge).toBeNull();

    // 5C. Legacy apply_weakness skill: hits front escort -> no interrupt; hits back Boss -> interrupts!
    const nextLegacyEscort = step(
      baseRun,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      pack,
    );
    expect(nextLegacyEscort.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
    expect(nextLegacyEscort.battle?.bossState?.charge).not.toBeNull();

    const nextLegacyBoss = step(
      baseRun,
      { type: 'use_skill', skillIndex: 1, targetIndex: 1 },
      pack,
    );
    expect(
      nextLegacyBoss.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === backFumeBoss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(nextLegacyBoss.battle?.bossState?.charge).toBeNull();

    // 5D. Switch into unit whose single-target on_enter passive (no rowTarget) is absorbed by front escort ->
    //     MUST NOT false-positive interrupt back-row 5/5 Boss!
    //     Switch into unit whose rowTarget:'back' on_enter passive hits back Boss -> MUST interrupt!
    const nextSwitchFront = step(baseRun, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(
      nextSwitchFront.lastEvents.some(
        (e) => e.type === 'weakness_applied' && e.targetUid === frontEscort.uid,
      ),
    ).toBe(true);
    expect(nextSwitchFront.lastEvents.some((e) => e.type === 'boss_charge_interrupted')).toBe(
      false,
    );
    expect(nextSwitchFront.battle?.bossState?.charge).not.toBeNull();

    const nextSwitchBack = step(baseRun, { type: 'switch_active', memberIndex: 2 }, pack);
    expect(
      nextSwitchBack.lastEvents.some(
        (e) =>
          e.type === 'boss_charge_interrupted' &&
          e.bossUid === backFumeBoss.uid &&
          e.reason === 'min_weakness',
      ),
    ).toBe(true);
    expect(nextSwitchBack.battle?.bossState?.charge).toBeNull();

    // 5E. Determinism: identical inputs produce bit-identical stateHash and lastEvents
    const replayHitBoss = step(baseRun, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, pack);
    expect(stateHash(replayHitBoss)).toBe(stateHash(nextHitBoss));
    expect(replayHitBoss.lastEvents).toEqual(nextHitBoss.lastEvents);
  });
});
