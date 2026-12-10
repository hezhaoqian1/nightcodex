import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  dischargePendingEcho,
  executeStructuredSkillEffects,
} from '../src/sim/battle/effects';
import { triggerUnitPassives } from '../src/sim/battle/passives';
import {
  STATUS_CORRODE,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  addStatusStacks,
  applyCorrodeEndOfTurn,
  clearBattleStatuses,
  hasMalformedPartyMember,
  sanitizeNonNullCreaturesInPlace,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  clearBossChargeIfDefeated,
  createInitialBossBattleState,
  evaluateBossChargeInterrupt,
  getBossHpFloor,
  isBossPhaseLockedForPact,
  resolveBossUltimateExecution,
} from '../src/sim/boss/mechanics';
import type { BossBattleState, BossChargeState } from '../src/sim/boss/types';
import type {
  ContentPack,
  CreatureInstance,
  SimEvent,
  SimSkillEffect,
  SkillDef,
  SpeciesDef,
} from '../src/sim/types';

function makeUnit(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'unit_1',
    speciesId: 'corrode_silt',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 60,
    maxHp: 60,
    shield: 10,
    atk: 14,
    def: 8,
    spd: 12,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: 30,
    skillIds: ['basic_strike'],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function makeAbyssBoss(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return makeUnit({
    uid: 'enemy_boss_abyss',
    speciesId: 'corrode_abyss',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 50,
    maxHp: 100,
    shield: 12,
    atk: 16,
    def: 10,
    spd: 14,
    powerScaleBp: 6000,
    ...overrides,
  });
}

function makeFumeBoss(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return makeUnit({
    uid: 'enemy_boss_fume',
    speciesId: 'corrode_fume',
    element: 'fire',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 80,
    maxHp: 100,
    shield: 10,
    atk: 15,
    def: 9,
    spd: 12,
    powerScaleBp: 6000,
    ...overrides,
  });
}

function makeReadyUltimateCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: 'abyss_deluge',
    element: 'water',
    targetRow: 'all',
    basePower: 150,
    pierceShield: false,
    remainingTurns: 1,
    totalTurns: 2,
    interruptKinds: ['shield_break'],
    backlashDamageBp: 1200,
    backlashWeakness: 2,
    backlashVulnerable: 2,
    ...overrides,
  };
}

describe('[P1-4] src/sim/boss/mechanics.ts hardening', () => {
  it('A1: guards malformed ContentPack and malformed summon SpeciesDef during phase transition', () => {
    const boss = makeAbyssBoss({ hp: 50, maxHp: 100 });
    const bossState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss);
    expect(bossState).toBeDefined();

    // 1a. Missing / non-array / hole-filled content.species must not crash
    const malformedContents: readonly ContentPack[] = [
      {} as unknown as ContentPack,
      { species: null } as unknown as ContentPack,
      { species: 'invalid' } as unknown as ContentPack,
      { species: [null, undefined, [], 42] } as unknown as ContentPack,
    ];

    for (const badContent of malformedContents) {
      const res = applyBossPhaseTransitionIfNeeded({
        bossState: bossState!,
        enemies: [boss],
        floor: 3,
        content: badContent,
        nextUidSeed: () => 0x1234,
      });
      expect(res.transitioned).toBe(true);
      expect(res.bossState.phase).toBe(2);
      expect(res.summonedSpeciesId).toBeNull();
      expect(res.enemies).toHaveLength(1);
      // Fallback shield (+10) applied cleanly when summon cannot resolve
      expect(Number.isSafeInteger(res.enemies[0]!.shield)).toBe(true);
    }

    // 1b. Matched summon species with baseStats: null, startingShield: NaN, skillIds: null
    const baseSilt = CONTENT_PACK.species.find((sp) => sp.id === 'corrode_silt')!;
    const nullStatsSpecies = {
      ...baseSilt,
      baseStats: null,
      startingShield: Number.NaN,
      skillIds: null,
    } as unknown as SpeciesDef;

    const resNullStats = applyBossPhaseTransitionIfNeeded({
      bossState: bossState!,
      enemies: [boss],
      floor: 3,
      content: { ...CONTENT_PACK, species: [nullStatsSpecies] },
      nextUidSeed: () => 0xabcd,
    });
    expect(resNullStats.transitioned).toBe(true);
    expect(resNullStats.summonedSpeciesId).toBe('corrode_silt');
    expect(resNullStats.enemies).toHaveLength(2);
    const summoned1 = resNullStats.enemies[1]!;
    expect(Number.isSafeInteger(summoned1.hp) && summoned1.hp > 0).toBe(true);
    expect(Number.isSafeInteger(summoned1.maxHp) && summoned1.maxHp > 0).toBe(true);
    expect(summoned1.hp).toBe(summoned1.maxHp);
    expect(Number.isSafeInteger(summoned1.atk) && summoned1.atk > 0).toBe(true);
    expect(Number.isSafeInteger(summoned1.def) && summoned1.def > 0).toBe(true);
    expect(Number.isSafeInteger(summoned1.spd) && summoned1.spd > 0).toBe(true);
    expect(Number.isSafeInteger(summoned1.shield) && summoned1.shield >= 0).toBe(true);
    expect(summoned1.skillIds).toEqual(['basic_strike']);

    // 1c. Matched summon species with NaN/negative/Infinity baseStats and dirty skillIds array
    const nanStatsSpecies = {
      ...baseSilt,
      baseStats: {
        maxHp: Number.NaN,
        atk: -10,
        def: Number.POSITIVE_INFINITY,
        spd: Number.NaN,
      },
      startingShield: -5,
      skillIds: ['', '   ', null, 123, 'corrode_spray'],
    } as unknown as SpeciesDef;

    const resNanStats = applyBossPhaseTransitionIfNeeded({
      bossState: bossState!,
      enemies: [boss],
      floor: 3,
      content: { ...CONTENT_PACK, species: [nanStatsSpecies] },
      nextUidSeed: () => 0xdcba,
    });
    expect(resNanStats.transitioned).toBe(true);
    const summoned2 = resNanStats.enemies[1]!;
    expect(Number.isSafeInteger(summoned2.hp) && summoned2.hp > 0).toBe(true);
    expect(Number.isSafeInteger(summoned2.maxHp) && summoned2.maxHp > 0).toBe(true);
    expect(Number.isSafeInteger(summoned2.atk) && summoned2.atk > 0).toBe(true);
    expect(Number.isSafeInteger(summoned2.def) && summoned2.def > 0).toBe(true);
    expect(Number.isSafeInteger(summoned2.spd) && summoned2.spd > 0).toBe(true);
    expect(summoned2.shield).toBe(0);
    expect(summoned2.skillIds).toEqual(['corrode_spray']);
  });

  it('A2: tolerates sparse/null/undefined holes in enemies and partyMembers across all mechanics helpers', () => {
    const abyssBoss = makeAbyssBoss({ hp: 50, maxHp: 100 });
    const abyssState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', abyssBoss)!;
    const sparseEnemies = [null, abyssBoss, undefined] as unknown as readonly CreatureInstance[];

    // findBossIndex via clearBossChargeIfDefeated & getBossHpFloor
    const chargedAbyss: BossBattleState = {
      ...abyssState,
      charge: makeReadyUltimateCharge(),
    };
    expect(clearBossChargeIfDefeated(chargedAbyss, sparseEnemies).charge).not.toBeNull();
    expect(getBossHpFloor(abyssState, sparseEnemies)).toEqual({
      uid: abyssBoss.uid,
      minHp: 50,
    });

    // evaluateBossChargeInterrupt clear_adds traversal (L458-460)
    const fumeBoss = makeFumeBoss({ hp: 80, maxHp: 100 });
    const fumeState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_fume', fumeBoss)!,
      charge: makeReadyUltimateCharge({
        ultimateId: 'fume_blight',
        interruptKinds: ['clear_adds'],
      }),
    };
    const sparseFumeEnemies = [null, fumeBoss, undefined] as unknown as readonly CreatureInstance[];
    const interruptRes = evaluateBossChargeInterrupt({
      bossState: fumeState,
      enemies: sparseFumeEnemies,
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      addDefeatedThisAction: true,
    });
    expect(interruptRes.interrupted).toBe(true);

    // applyBossPhaseTransitionIfNeeded summon path (L725 livingCount & L737 usedUids)
    const phaseSummonRes = applyBossPhaseTransitionIfNeeded({
      bossState: abyssState,
      enemies: sparseEnemies,
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x5555,
    });
    expect(phaseSummonRes.transitioned).toBe(true);
    expect(phaseSummonRes.summonedSpeciesId).toBe('corrode_silt');

    // applyBossPhaseTransitionIfNeeded fallback shield path (L764-765)
    const phaseFallbackRes = applyBossPhaseTransitionIfNeeded({
      bossState: abyssState,
      enemies: sparseEnemies,
      floor: 3,
      content: { ...CONTENT_PACK, species: [] },
      nextUidSeed: () => 0x5556,
    });
    expect(phaseFallbackRes.transitioned).toBe(true);
    expect(phaseFallbackRes.summonedSpeciesId).toBeNull();
    expect(phaseFallbackRes.enemies[1]!.shield).toBeGreaterThanOrEqual(84);

    // resolveBossUltimateExecution with sparse partyMembers across all/front/back targetRow (L863, L893, L901, L933)
    const allyFront = makeUnit({ uid: 'ally_1', row: 'front', hp: 80, maxHp: 80, shield: 5 });
    const allyBack = makeUnit({ uid: 'ally_2', row: 'back', hp: 70, maxHp: 70, shield: 5 });
    const sparsePartyAll = [null, allyFront, undefined, allyBack] as unknown as readonly CreatureInstance[];

    const ultAll = resolveBossUltimateExecution({
      bossState: chargedAbyss,
      enemies: sparseEnemies,
      partyMembers: sparsePartyAll,
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(ultAll.damageTaken).toBeGreaterThan(0);
    expect(Number.isSafeInteger(ultAll.damageTaken)).toBe(true);

    const ultFront = resolveBossUltimateExecution({
      bossState: {
        ...abyssState,
        charge: makeReadyUltimateCharge({ targetRow: 'front' }),
      },
      enemies: sparseEnemies,
      partyMembers: sparsePartyAll,
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(ultFront.damageTaken).toBeGreaterThan(0);
    expect(Number.isSafeInteger(ultFront.damageTaken)).toBe(true);

    const ultBack = resolveBossUltimateExecution({
      bossState: {
        ...abyssState,
        charge: makeReadyUltimateCharge({ targetRow: 'back' }),
      },
      enemies: sparseEnemies,
      partyMembers: [allyFront, null, allyBack] as unknown as readonly CreatureInstance[],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(ultBack.damageTaken).toBeGreaterThan(0);
    expect(Number.isSafeInteger(ultBack.damageTaken)).toBe(true);

    // advanceBossTurnEnd dead-boss add collapse loop with sparse enemies (L1090)
    const deadBoss = makeAbyssBoss({ hp: 0 });
    const livingAdd = makeUnit({ uid: 'enemy_add_1', hp: 30, maxHp: 30, shield: 8 });
    const turnEndRes = advanceBossTurnEnd({
      bossState: chargedAbyss,
      enemies: [null, deadBoss, livingAdd, undefined] as unknown as readonly CreatureInstance[],
      battleTurn: 3,
    });
    expect(turnEndRes.bossState.charge).toBeNull();
    expect(turnEndRes.enemies[2]!.shield).toBe(0);
  });

  it('A3: normalizes target shield/hp in resolveBossUltimateExecution so NaN or negative shield cannot pollute or amplify damage', () => {
    const boss = makeAbyssBoss({ hp: 90, maxHp: 100 });
    const bossState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
      charge: makeReadyUltimateCharge({ targetRow: 'front', pierceShield: false }),
    };

    const baselineTarget = makeUnit({ uid: 'ally_base', hp: 120, maxHp: 120, shield: 0 });
    const baseline = resolveBossUltimateExecution({
      bossState,
      enemies: [boss],
      partyMembers: [baselineTarget],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(baseline.damageTaken).toBeGreaterThan(0);

    // shield: NaN must not poison damageTaken / nextHp / events with NaN
    const nanShieldTarget = makeUnit({
      uid: 'ally_nan',
      hp: 120,
      maxHp: 120,
      shield: Number.NaN,
    });
    const resNan = resolveBossUltimateExecution({
      bossState,
      enemies: [boss],
      partyMembers: [nanShieldTarget],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(resNan.damageTaken).toBe(baseline.damageTaken);
    expect(resNan.partyMembers[0]!.shield).toBe(0);
    expect(resNan.partyMembers[0]!.hp).toBe(baseline.partyMembers[0]!.hp);
    const nanAttackEvt = resNan.events.find((e) => e.type === 'attack_resolved');
    expect(nanAttackEvt?.type === 'attack_resolved' && nanAttackEvt.blockedByShield).toBe(0);
    expect(nanAttackEvt?.type === 'attack_resolved' && nanAttackEvt.damage).toBe(baseline.damageTaken);

    // shield: -5 must not produce negative blockedByShield or reverse-amplify hpDamage
    const negShieldTarget = makeUnit({
      uid: 'ally_neg',
      hp: 120,
      maxHp: 120,
      shield: -5,
    });
    const resNeg = resolveBossUltimateExecution({
      bossState,
      enemies: [boss],
      partyMembers: [negShieldTarget],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(resNeg.damageTaken).toBe(baseline.damageTaken);
    expect(resNeg.partyMembers[0]!.shield).toBe(0);
    expect(resNeg.partyMembers[0]!.hp).toBe(baseline.partyMembers[0]!.hp);
    const negAttackEvt = resNeg.events.find((e) => e.type === 'attack_resolved');
    expect(negAttackEvt?.type === 'attack_resolved' && negAttackEvt.blockedByShield).toBe(0);
    expect(negAttackEvt?.type === 'attack_resolved' && negAttackEvt.damage).toBe(baseline.damageTaken);

    // pierceShield: true also cleanses corrupted shield to 0
    const pierceRes = resolveBossUltimateExecution({
      bossState: {
        ...bossState,
        charge: makeReadyUltimateCharge({ targetRow: 'front', pierceShield: true }),
      },
      enemies: [boss],
      partyMembers: [makeUnit({ uid: 'ally_pierce', hp: 120, maxHp: 120, shield: Number.NaN })],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(pierceRes.partyMembers[0]!.shield).toBe(0);
    expect(pierceRes.damageTaken).toBe(baseline.damageTaken);

    // Normal positive shield parity check: exact absorption and shield_broken flag
    const normalShieldTarget = makeUnit({ uid: 'ally_shielded', hp: 120, maxHp: 120, shield: 12 });
    const resNormal = resolveBossUltimateExecution({
      bossState,
      enemies: [boss],
      partyMembers: [normalShieldTarget],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(resNormal.damageTaken).toBe(Math.max(0, baseline.damageTaken - 12));
    expect(resNormal.partyMembers[0]!.shield).toBe(0);
    expect(resNormal.brokenTargetIndices).toEqual([0]);
    const normalEvt = resNormal.events.find((e) => e.type === 'attack_resolved');
    expect(normalEvt?.type === 'attack_resolved' && normalEvt.blockedByShield).toBe(12);
  });

  it('A4: guards null, undefined, and non-object inputs in isBossPhaseLockedForPact', () => {
    const boss = makeAbyssBoss();
    const bossState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;

    expect(isBossPhaseLockedForPact(bossState, boss)).toBe(true);
    expect(isBossPhaseLockedForPact({ ...bossState, phase: 2 }, boss)).toBe(false);

    // Runtime null/undefined/primitive inputs must safely return false instead of throwing TypeError
    expect(isBossPhaseLockedForPact(null as unknown as undefined, boss)).toBe(false);
    expect(isBossPhaseLockedForPact(bossState, undefined as unknown as null)).toBe(false);
    expect(
      isBossPhaseLockedForPact(
        'bad' as unknown as BossBattleState,
        123 as unknown as CreatureInstance,
      ),
    ).toBe(false);
    expect(
      isBossPhaseLockedForPact(
        {} as unknown as BossBattleState,
        {} as unknown as CreatureInstance,
      ),
    ).toBe(false);
  });
});

describe('[P1-5] src/sim/battle/effects.ts hardening', () => {
  it('B1: normalizes target shield/hp in applyRawDamageToUnit (damage skill & echo discharge) against NaN and negative shield', () => {
    const caster = makeUnit({ uid: 'player_1', atk: 20 });
    const baseEnemy = makeUnit({ uid: 'enemy_1', hp: 100, maxHp: 100, shield: 0 });

    const runDamage = (enemy: CreatureInstance, pierceShield = false) => {
      const events: SimEvent[] = [];
      const res = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_strike',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [{ kind: 'damage', power: 40, pierceShield }],
        partyMembers: [caster],
        activeIndex: 0,
        enemies: [enemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events,
      });
      return { res, events };
    };

    const baseline = runDamage(baseEnemy);
    expect(baseline.res.damageDealt).toBeGreaterThan(0);

    // shield: NaN must not poison HP/damageDealt/events
    const nanCase = runDamage(makeUnit({ uid: 'enemy_nan', hp: 100, maxHp: 100, shield: Number.NaN }));
    expect(nanCase.res.damageDealt).toBe(baseline.res.damageDealt);
    expect(nanCase.res.enemies[0]!.shield).toBe(0);
    expect(nanCase.res.enemies[0]!.hp).toBe(baseline.res.enemies[0]!.hp);
    const nanEvt = nanCase.events.find((e) => e.type === 'attack_resolved');
    expect(nanEvt?.type === 'attack_resolved' && nanEvt.blockedByShield).toBe(0);
    expect(nanEvt?.type === 'attack_resolved' && nanEvt.damage).toBe(baseline.res.damageDealt);

    // shield: -5 must not yield negative blockedByShield or reverse-amplify damage
    const negCase = runDamage(makeUnit({ uid: 'enemy_neg', hp: 100, maxHp: 100, shield: -5 }));
    expect(negCase.res.damageDealt).toBe(baseline.res.damageDealt);
    expect(negCase.res.enemies[0]!.shield).toBe(0);
    expect(negCase.res.enemies[0]!.hp).toBe(baseline.res.enemies[0]!.hp);
    const negEvt = negCase.events.find((e) => e.type === 'attack_resolved');
    expect(negEvt?.type === 'attack_resolved' && negEvt.blockedByShield).toBe(0);

    // dischargePendingEcho also exercises applyRawDamageToUnit
    const echoSource = addStatusStacks(caster, STATUS_PENDING_ECHO, 15, 1).updatedUnit;
    const echoEvents: SimEvent[] = [];
    const echoRes = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [echoSource],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_echo', hp: 100, maxHp: 100, shield: -5 })],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: echoEvents,
    });
    expect(echoRes.discharged).toBe(true);
    expect(echoRes.damageDealt).toBe(15);
    expect(echoRes.enemies[0]!.shield).toBe(0);
    expect(echoRes.enemies[0]!.hp).toBe(85);
    const echoEvt = echoEvents.find((e) => e.type === 'attack_resolved');
    expect(echoEvt?.type === 'attack_resolved' && echoEvt.blockedByShield).toBe(0);
  });

  it('B2: guards heal against NaN / non-positive / infinite maxHp so living units never get NaN HP', () => {
    const caster = makeUnit({ uid: 'ally_1', hp: 30, maxHp: Number.NaN });
    const infMaxAlly = makeUnit({ uid: 'ally_2', hp: 30, maxHp: Number.POSITIVE_INFINITY });
    const validAlly = makeUnit({ uid: 'ally_3', hp: 30, maxHp: 50 });
    const events: SimEvent[] = [];

    const res = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_heal',
      skillElement: 'wood',
      skillTarget: 'ally_all',
      targetIndices: [],
      effects: [{ kind: 'heal', power: 10 }],
      partyMembers: [caster, infMaxAlly, validAlly],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_1' })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events,
    });

    // Living unit with maxHp: NaN or Infinity must NOT have HP turned into NaN or healed past unknown cap
    expect(res.partyMembers[0]!.hp).toBe(30);
    expect(res.partyMembers[1]!.hp).toBe(30);
    // Valid ally still heals normally
    expect(res.partyMembers[2]!.hp).toBe(40);
    const healEvents = events.filter((e) => e.type === 'heal_resolved');
    expect(healEvents).toHaveLength(1);
    expect(healEvents[0]).toEqual({
      type: 'heal_resolved',
      actorUid: 'ally_1',
      targetUid: 'ally_3',
      amount: 10,
      resultingHp: 40,
    });
  });

  it('B3: normalizes opp.shield in strip_shield so Infinity full-strip sets shield=0 (no NaN) and NaN/negative are skipped', () => {
    const caster = makeUnit({ uid: 'player_1' });

    // 3a. Full strip (power: undefined) on Infinity shield -> shield === 0, shield_broken emitted, no NaN
    const infFullEvents: SimEvent[] = [];
    const infFullRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_strip_all',
      skillElement: 'metal',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [{ kind: 'strip_shield' }],
      partyMembers: [caster],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_inf', shield: Number.POSITIVE_INFINITY })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: infFullEvents,
    });
    expect(infFullRes.enemies[0]!.shield).toBe(0);
    expect(infFullRes.enemyShieldBroken).toBe(true);
    expect(infFullEvents.some((e) => e.type === 'shield_broken')).toBe(true);

    // 3b. Partial strip (power: 15) on Infinity shield -> finite non-negative integer
    const infPartRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_strip_part',
      skillElement: 'metal',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [{ kind: 'strip_shield', power: 15 }],
      partyMembers: [caster],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_inf_part', shield: Number.POSITIVE_INFINITY })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(Number.isSafeInteger(infPartRes.enemies[0]!.shield)).toBe(true);
    expect(infPartRes.enemies[0]!.shield).toBeGreaterThanOrEqual(0);

    // 3c. NaN / negative shield skipped cleanly without emitting shield_broken or leaving NaN hit
    const nanEvents: SimEvent[] = [];
    const nanRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_strip_nan',
      skillElement: 'metal',
      skillTarget: 'enemy_all',
      targetIndices: [0, 1],
      effects: [{ kind: 'strip_shield' }],
      partyMembers: [caster],
      activeIndex: 0,
      enemies: [
        makeUnit({ uid: 'enemy_nan', shield: Number.NaN }),
        makeUnit({ uid: 'enemy_neg', shield: -5 }),
      ],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: nanEvents,
    });
    expect(nanRes.hitTargetUids).toEqual([]);
    expect(nanRes.enemyShieldBroken).toBe(false);
    expect(nanEvents).toEqual([]);

    // 3d. Normal positive shield parity checks (partial & full strip)
    const normalPartRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_strip_normal_part',
      skillElement: 'metal',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [{ kind: 'strip_shield', power: 8 }],
      partyMembers: [caster],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_normal', shield: 20 })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(normalPartRes.enemies[0]!.shield).toBe(12);
    expect(normalPartRes.enemyShieldBroken).toBe(false);

    const normalFullEvents: SimEvent[] = [];
    const normalFullRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_strip_normal_full',
      skillElement: 'metal',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [{ kind: 'strip_shield' }],
      partyMembers: [caster],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_normal_full', shield: 20 })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: normalFullEvents,
    });
    expect(normalFullRes.enemies[0]!.shield).toBe(0);
    expect(normalFullRes.enemyShieldBroken).toBe(true);
    expect(normalFullEvents.some((e) => e.type === 'shield_broken')).toBe(true);
  });

  it('B4: normalizes charge/maxCharge in gain_charge and hostility in calm_hostility against NaN/negative/Infinity', () => {
    const casterNanCharge = makeUnit({ uid: 'ally_1', charge: Number.NaN, maxCharge: 4 });
    const allyNegCharge = makeUnit({ uid: 'ally_2', charge: -5, maxCharge: 4 });
    const allyNanMax = makeUnit({ uid: 'ally_3', charge: 2, maxCharge: Number.NaN });
    const allyNegMax = makeUnit({ uid: 'ally_4', charge: 2, maxCharge: -2 });
    const allyInfMax = makeUnit({ uid: 'ally_5', charge: 2, maxCharge: Number.POSITIVE_INFINITY });

    const chargeRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_charge',
      skillElement: 'wood',
      skillTarget: 'ally_all',
      targetIndices: [],
      effects: [{ kind: 'gain_charge', amount: 1 }],
      partyMembers: [casterNanCharge, allyNegCharge, allyNanMax, allyNegMax, allyInfMax],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'enemy_1' })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });

    expect(chargeRes.partyMembers[0]!.charge).toBe(1);
    expect(chargeRes.partyMembers[1]!.charge).toBe(1);
    expect(chargeRes.partyMembers[2]!.charge).toBe(0);
    expect(chargeRes.partyMembers[3]!.charge).toBe(0);
    expect(Number.isSafeInteger(chargeRes.partyMembers[4]!.charge)).toBe(true);
    expect(chargeRes.partyMembers[4]!.charge).toBeGreaterThanOrEqual(0);

    const calmRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_calm',
      skillElement: 'water',
      skillTarget: 'enemy_all',
      targetIndices: [0, 1, 2, 3],
      effects: [{ kind: 'calm_hostility', delta: -10 }],
      partyMembers: [makeUnit({ uid: 'player_1' })],
      activeIndex: 0,
      enemies: [
        makeUnit({ uid: 'enemy_nan', hostility: Number.NaN }),
        makeUnit({ uid: 'enemy_inf', hostility: Number.POSITIVE_INFINITY }),
        makeUnit({ uid: 'enemy_neg', hostility: -5 }),
        makeUnit({ uid: 'enemy_ok', hostility: 30 }),
      ],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });

    expect(calmRes.enemies[0]!.hostility).toBe(0);
    expect(calmRes.enemies[1]!.hostility).toBe(0);
    expect(calmRes.enemies[2]!.hostility).toBe(0);
    expect(calmRes.enemies[3]!.hostility).toBe(20);
  });
});

describe('[Audit 3ac64cc7][P1-3][P1-4] effects/passives/mechanics regression guards', () => {
  it('[P1-3] tolerates sparse/null/non-object effects in executeStructuredSkillEffects and triggerUnitPassives', () => {
    const sparseDamageEffects = new Array<SimSkillEffect>(5);
    sparseDamageEffects[1] = null as unknown as SimSkillEffect;
    sparseDamageEffects[2] = 'bad_effect' as unknown as SimSkillEffect;
    sparseDamageEffects[3] = 42 as unknown as SimSkillEffect;
    sparseDamageEffects[4] = { kind: 'damage', power: 30 };

    const damageEvents: SimEvent[] = [];
    const damageRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'sparse_damage',
      skillElement: 'water',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: sparseDamageEffects,
      partyMembers: [makeUnit({ uid: 'p1', atk: 20 })],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e1', hp: 100, maxHp: 100, shield: 0 })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: damageEvents,
    });
    expect(damageRes.damageDealt).toBeGreaterThan(0);
    expect(damageRes.enemies[0]!.hp).toBeLessThan(100);

    // Passive with stacks cost + sparse/null/non-object effects exercises passives.ts:131 + effects.ts:633
    const sparseDetonateEffects = new Array<SimSkillEffect>(4);
    sparseDetonateEffects[1] = null as unknown as SimSkillEffect;
    sparseDetonateEffects[2] = 'not_an_object' as unknown as SimSkillEffect;
    sparseDetonateEffects[3] = {
      kind: 'detonate_status',
      from: 'target',
      statusId: STATUS_CORRODE,
      powerPerStack: 25,
      consumeAll: true,
    };
    const passiveSkill: SkillDef = {
      id: 'audit_sparse_passive_detonate',
      name: 'Audit Sparse Detonate',
      description: 'Audit sparse detonate test passive.',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 25,
      cost: { type: 'stacks', from: 'target', statusId: STATUS_CORRODE, amount: 1 },
      effects: sparseDetonateEffects,
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, passiveSkill],
    };
    const owner = makeUnit({ uid: 'p_passive', atk: 20, skillIds: [passiveSkill.id] });
    const corrodedEnemy = addStatusStacks(
      makeUnit({ uid: 'e_corroded', hp: 100, maxHp: 100, shield: 0 }),
      STATUS_CORRODE,
      2,
    ).updatedUnit;

    const passiveRes = triggerUnitPassives({
      state: {
        partyMembers: [owner],
        activeIndex: 0,
        enemies: [corrodedEnemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        activeFainted: false,
        events: [],
        onHitTriggeredUids: new Set(),
      },
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: customPack,
    });
    expect(passiveRes.damageDealt).toBeGreaterThan(0);
    expect(passiveRes.enemies[0]!.hp).toBeLessThan(100);
  });

  it('[P1-3] keeps shield: +Infinity semantics 100% symmetric across addSafeShield, applyRawDamageToUnit, and strip_shield', () => {
    const MAX_SHIELD = 1_000_000;

    // 1. shield (addSafeShield): +Infinity + 10 -> MAX_SHIELD (not dropped to 10)
    const shieldRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_shield_inf',
      skillElement: 'earth',
      skillTarget: 'self',
      targetIndices: [],
      effects: [{ kind: 'shield', power: 10 }],
      partyMembers: [makeUnit({ uid: 'p1', shield: Number.POSITIVE_INFINITY })],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e1' })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(shieldRes.partyMembers[0]!.shield).toBe(MAX_SHIELD);

    // 2. damage (applyRawDamageToUnit): +Infinity absorbs damage up to MAX_SHIELD instead of acting as 0
    const dmgEvents: SimEvent[] = [];
    const dmgRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_dmg_inf',
      skillElement: 'water',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [{ kind: 'damage', power: 40 }],
      partyMembers: [makeUnit({ uid: 'p1', atk: 20 })],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e1', hp: 100, maxHp: 100, shield: Number.POSITIVE_INFINITY })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: dmgEvents,
    });
    const attackEvt = dmgEvents.find((e) => e.type === 'attack_resolved');
    expect(attackEvt?.type).toBe('attack_resolved');
    if (attackEvt?.type === 'attack_resolved') {
      expect(attackEvt.blockedByShield).toBeGreaterThan(0);
      expect(attackEvt.damage).toBe(0);
      expect(dmgRes.enemies[0]!.shield).toBe(MAX_SHIELD - attackEvt.blockedByShield);
    }
    expect(dmgRes.enemies[0]!.hp).toBe(100);
    expect(dmgRes.damageDealt).toBe(0);
    expect(dmgRes.enemyShieldBroken).toBe(false);

    // 3. dischargePendingEcho (applyRawDamageToUnit): +Infinity absorbs 15 echo damage cleanly
    const echoSource = addStatusStacks(makeUnit({ uid: 'p_echo' }), STATUS_PENDING_ECHO, 15, 1).updatedUnit;
    const echoEvents: SimEvent[] = [];
    const echoRes = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [echoSource],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e_echo', hp: 100, maxHp: 100, shield: Number.POSITIVE_INFINITY })],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: echoEvents,
    });
    expect(echoRes.enemies[0]!.shield).toBe(MAX_SHIELD - 15);
    expect(echoRes.enemies[0]!.hp).toBe(100);
    expect(echoRes.damageDealt).toBe(0);
    const echoEvt = echoEvents.find((e) => e.type === 'attack_resolved');
    expect(echoEvt?.type === 'attack_resolved' && echoEvt.blockedByShield).toBe(15);

    // 4. strip_shield partial (power: 15) on +Infinity -> MAX_SHIELD - 15 (exact match with damage/echo)
    const stripRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'test_strip_inf',
      skillElement: 'metal',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [{ kind: 'strip_shield', power: 15 }],
      partyMembers: [makeUnit({ uid: 'p1' })],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e1', shield: Number.POSITIVE_INFINITY })],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(stripRes.enemies[0]!.shield).toBe(MAX_SHIELD - 15);
  });

  it('[P1-3] skips strip_shield when eff.power is 0, negative, NaN, or non-finite without triggering shield_broken', () => {
    const invalidPowers = [0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const badPower of invalidPowers) {
      const events: SimEvent[] = [];
      const res = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_strip_noop',
        skillElement: 'metal',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [{ kind: 'strip_shield', power: badPower }],
        partyMembers: [makeUnit({ uid: 'p1' })],
        activeIndex: 0,
        enemies: [makeUnit({ uid: 'e1', shield: 1 })],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events,
      });
      expect(res.enemies[0]!.shield).toBe(1);
      expect(res.enemyShieldBroken).toBe(false);
      expect(res.hitTargetUids).toEqual([]);
      expect(events).toEqual([]);
    }
  });

  it('[P1-4] sanitizes boss spd/def in applyBossPhaseTransitionIfNeeded to prevent NaN and negative over-cap spdDelta', () => {
    // 1. NaN spd & def must sanitize to 0 before applying deltas (f3_abyss P2: spdDelta=1, defDelta=16)
    const nanBoss = makeAbyssBoss({ hp: 50, maxHp: 100, spd: Number.NaN, def: Number.NaN });
    const nanState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', nanBoss)!;
    const nanRes = applyBossPhaseTransitionIfNeeded({
      bossState: nanState,
      enemies: [nanBoss],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x1111,
    });
    expect(nanRes.transitioned).toBe(true);
    expect(nanRes.enemies[0]!.spd).toBe(1);
    expect(nanRes.enemies[0]!.def).toBe(16);
    const nanPhaseEvt = nanRes.events.find((e) => e.type === 'boss_phase_changed');
    expect(nanPhaseEvt?.type === 'boss_phase_changed' && nanPhaseEvt.spdDelta).toBe(1);

    // 2. Over-cap spd & def (> 1_000_000) must clamp base first so spdDelta is 0, never negative
    const overCapBoss = makeAbyssBoss({ hp: 50, maxHp: 100, spd: 1_500_000, def: 1_500_000 });
    const overCapState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', overCapBoss)!;
    const overCapRes = applyBossPhaseTransitionIfNeeded({
      bossState: overCapState,
      enemies: [overCapBoss],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x2222,
    });
    expect(overCapRes.transitioned).toBe(true);
    expect(overCapRes.enemies[0]!.spd).toBe(1_000_000);
    expect(overCapRes.enemies[0]!.def).toBe(1_000_000);
    const overCapEvt = overCapRes.events.find((e) => e.type === 'boss_phase_changed');
    expect(overCapEvt?.type === 'boss_phase_changed' && overCapEvt.spdDelta).toBe(0);

    // 3. Negative spd & def sanitize to 0 before applying deltas
    const negBoss = makeAbyssBoss({ hp: 50, maxHp: 100, spd: -10, def: -5 });
    const negState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', negBoss)!;
    const negRes = applyBossPhaseTransitionIfNeeded({
      bossState: negState,
      enemies: [negBoss],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x3333,
    });
    expect(negRes.transitioned).toBe(true);
    expect(negRes.enemies[0]!.spd).toBe(1);
    expect(negRes.enemies[0]!.def).toBe(16);
    const negEvt = negRes.events.find((e) => e.type === 'boss_phase_changed');
    expect(negEvt?.type === 'boss_phase_changed' && negEvt.spdDelta).toBe(1);
  });

  it('[P1-4] guards non-array charge.interruptKinds and normalizes boss.hp in evaluateBossChargeInterrupt', () => {
    const boss = makeAbyssBoss({ hp: 80, maxHp: 100 });
    const baseState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;

    // 1. Non-array interruptKinds (null / string / object) must not throw
    for (const badKinds of [null, undefined, 'shield_break', 42]) {
      const malformedCharge: BossChargeState = {
        ...makeReadyUltimateCharge(),
        interruptKinds: badKinds as unknown as BossChargeState['interruptKinds'],
      };
      const res = evaluateBossChargeInterrupt({
        bossState: { ...baseState, charge: malformedCharge },
        enemies: [boss],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: true,
      });
      expect(res.interrupted).toBe(false);
      expect(res.selfDamage).toBe(0);
      expect(res.events).toEqual([]);
    }

    // 2. Over-cap boss.hp (> 1_000_000) with backlashDamageBp: 0 must report selfDamage === 0
    const overCapBoss = makeAbyssBoss({ hp: 1_500_000, maxHp: 1_500_000 });
    const overCapState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', overCapBoss)!,
      phase: 2,
      charge: makeReadyUltimateCharge({ backlashDamageBp: 0 }),
    };
    const overCapInt = evaluateBossChargeInterrupt({
      bossState: overCapState,
      enemies: [overCapBoss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(overCapInt.interrupted).toBe(true);
    expect(overCapInt.selfDamage).toBe(0);
    expect(overCapInt.enemies[0]!.hp).toBe(1_000_000);

    // 3. Fractional boss.hp (80.7) with backlashDamageBp: 0 reports selfDamage === 0 & integer hp
    const fracZeroBoss = makeAbyssBoss({ hp: 80.7, maxHp: 100 });
    const fracZeroState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', fracZeroBoss)!,
      phase: 2,
      charge: makeReadyUltimateCharge({ backlashDamageBp: 0 }),
    };
    const fracZeroInt = evaluateBossChargeInterrupt({
      bossState: fracZeroState,
      enemies: [fracZeroBoss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(fracZeroInt.interrupted).toBe(true);
    expect(fracZeroInt.selfDamage).toBe(0);
    expect(fracZeroInt.enemies[0]!.hp).toBe(80);

    // 4. Fractional boss.hp (80.7) with backlashDamageBp: 1200 reports exact integer selfDamage === 12
    const fracBacklashState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', fracZeroBoss)!,
      phase: 2,
      charge: makeReadyUltimateCharge({ backlashDamageBp: 1200 }),
    };
    const fracBacklashInt = evaluateBossChargeInterrupt({
      bossState: fracBacklashState,
      enemies: [fracZeroBoss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(fracBacklashInt.interrupted).toBe(true);
    expect(fracBacklashInt.selfDamage).toBe(12);
    expect(Number.isInteger(fracBacklashInt.selfDamage)).toBe(true);
    expect(fracBacklashInt.enemies[0]!.hp).toBe(68);
  });
});

describe('[Audit c43eacc6][P1-3][P2-3] mechanics & statuses shield normalization hardening', () => {
  it('[P1-3] advanceBossTurnEnd dead-boss collapse zeroes dirty add shields (+Infinity/-Infinity/NaN/negative/fractional) even when vulnerable >= 2', () => {
    const deadBoss = makeAbyssBoss({ hp: 0, maxHp: 100 });
    const bossState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', deadBoss)!;

    const dirtyShields: readonly number[] = [
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      -7,
      0.5,
      12,
    ];

    const addsWithVuln2 = dirtyShields.map((shield, idx) =>
      setStatusStacks(
        makeUnit({ uid: `add_v2_${idx}`, hp: 30, maxHp: 30, shield }),
        STATUS_VULNERABLE,
        2,
      ),
    );
    const addsWithoutVuln = dirtyShields.map((shield, idx) =>
      makeUnit({ uid: `add_v0_${idx}`, hp: 30, maxHp: 30, shield }),
    );

    const res = advanceBossTurnEnd({
      bossState,
      enemies: [deadBoss, ...addsWithVuln2, ...addsWithoutVuln],
      battleTurn: 4,
    });

    for (let i = 1; i < res.enemies.length; i += 1) {
      const add = res.enemies[i]!;
      expect(Object.is(add.shield, 0)).toBe(true);
      expect(add.statuses.find((s) => s.id === STATUS_VULNERABLE)?.stacks).toBe(2);
    }

    // Fast-path parity: clean shield===0 + vulnerable===2 keeps identical array reference
    const cleanAdd = setStatusStacks(
      makeUnit({ uid: 'add_clean', hp: 30, maxHp: 30, shield: 0 }),
      STATUS_VULNERABLE,
      2,
    );
    const cleanEnemies = [deadBoss, cleanAdd] as const;
    const cleanRes = advanceBossTurnEnd({
      bossState,
      enemies: cleanEnemies,
      battleTurn: 4,
    });
    expect(cleanRes.enemies).toBe(cleanEnemies);
  });

  it('[P1-3] normalizes +Infinity shield consistently across resolveBossUltimateExecution, applyBossPhaseTransitionIfNeeded, and advanceBossTurnEnd', () => {
    const MAX_SHIELD = 1_000_000;

    // 1. resolveBossUltimateExecution: +Infinity shield absorbs damage up to MAX_SHIELD (never treated as 0)
    const boss = makeAbyssBoss({ hp: 90, maxHp: 100 });
    const bossState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
      charge: makeReadyUltimateCharge({ targetRow: 'front', pierceShield: false }),
    };
    const infTarget = makeUnit({
      uid: 'ally_inf',
      hp: 120,
      maxHp: 120,
      shield: Number.POSITIVE_INFINITY,
    });
    const ultRes = resolveBossUltimateExecution({
      bossState,
      enemies: [boss],
      partyMembers: [infTarget],
      activeIndex: 0,
      defenseBp: 10000,
    });
    const ultEvt = ultRes.events.find((e) => e.type === 'attack_resolved');
    expect(ultEvt?.type).toBe('attack_resolved');
    if (ultEvt?.type === 'attack_resolved') {
      expect(ultEvt.blockedByShield).toBeGreaterThan(0);
      expect(ultEvt.damage).toBe(0);
      expect(ultRes.partyMembers[0]!.shield).toBe(MAX_SHIELD - ultEvt.blockedByShield);
    }
    expect(ultRes.damageTaken).toBe(0);
    expect(ultRes.partyMembers[0]!.hp).toBe(120);
    expect(ultRes.brokenTargetIndices).toEqual([]);

    // 1b. Piercing ultimate preserves normalized +Infinity shield at MAX_SHIELD while dealing HP damage
    const pierceRes = resolveBossUltimateExecution({
      bossState: {
        ...bossState,
        charge: makeReadyUltimateCharge({ targetRow: 'front', pierceShield: true }),
      },
      enemies: [boss],
      partyMembers: [infTarget],
      activeIndex: 0,
      defenseBp: 10000,
    });
    expect(pierceRes.damageTaken).toBeGreaterThan(0);
    expect(pierceRes.partyMembers[0]!.shield).toBe(MAX_SHIELD);

    // 2. applyBossPhaseTransitionIfNeeded: boss with +Infinity shield normalizes to MAX_SHIELD (shieldGained === 0)
    const infBoss = makeAbyssBoss({ hp: 50, maxHp: 100, shield: Number.POSITIVE_INFINITY });
    const infBossState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', infBoss)!;
    const infAdd = makeUnit({
      uid: 'add_inf_fallback',
      hp: 40,
      maxHp: 40,
      shield: Number.POSITIVE_INFINITY,
    });
    const phaseRes = applyBossPhaseTransitionIfNeeded({
      bossState: infBossState,
      enemies: [infBoss, infAdd],
      floor: 3,
      content: { ...CONTENT_PACK, species: [] },
      nextUidSeed: () => 0x4444,
    });
    expect(phaseRes.transitioned).toBe(true);
    expect(phaseRes.enemies[0]!.shield).toBe(MAX_SHIELD);
    expect(phaseRes.enemies[1]!.shield).toBe(MAX_SHIELD);
    const phaseEvt = phaseRes.events.find((e) => e.type === 'boss_phase_changed');
    expect(phaseEvt?.type === 'boss_phase_changed' && phaseEvt.shieldGained).toBe(0);

    // 3. advanceBossTurnEnd charge start: boss with +Infinity shield normalizes to MAX_SHIELD (shieldGained === 0)
    const healthyInfBoss = makeAbyssBoss({ hp: 100, maxHp: 100, shield: Number.POSITIVE_INFINITY });
    const chargeStartState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', healthyInfBoss)!;
    const chargeStartRes = advanceBossTurnEnd({
      bossState: chargeStartState,
      enemies: [healthyInfBoss],
      battleTurn: 1,
    });
    expect(chargeStartRes.bossState.charge).not.toBeNull();
    expect(chargeStartRes.enemies[0]!.shield).toBe(MAX_SHIELD);
    const startEvt = chargeStartRes.events.find((e) => e.type === 'boss_charge_started');
    expect(startEvt?.type === 'boss_charge_started' && startEvt.shieldGained).toBe(0);
  });

  it('[P2-3] normalizes +Infinity, fractional, negative, and over-cap shields in statuses.ts (applyCorrodeEndOfTurn & repairCreature)', () => {
    const MAX_SHIELD = 1_000_000;
    const withCorrode = (shield: number) =>
      addStatusStacks(makeUnit({ uid: 'u_corr', hp: 60, maxHp: 60, shield }), STATUS_CORRODE, 2)
        .updatedUnit;

    // 1. applyCorrodeEndOfTurn: +Infinity absorbs full DoT (enemy 2 stacks = 6) -> shield = MAX_SHIELD - 6
    const infTick = applyCorrodeEndOfTurn(withCorrode(Number.POSITIVE_INFINITY), 'enemy');
    expect(infTick.damageTotal).toBe(6);
    expect(infTick.blockedByShield).toBe(6);
    expect(infTick.hpDamage).toBe(0);
    expect(infTick.shieldBroken).toBe(false);
    expect(infTick.updatedUnit.shield).toBe(MAX_SHIELD - 6);
    expect(infTick.updatedUnit.hp).toBe(60);

    // 2. applyCorrodeEndOfTurn: fractional shield 2.7 floors to 2 -> pure integer hpDamage === 4
    const fracTick = applyCorrodeEndOfTurn(withCorrode(2.7), 'enemy');
    expect(fracTick.blockedByShield).toBe(2);
    expect(fracTick.hpDamage).toBe(4);
    expect(fracTick.shieldBroken).toBe(true);
    expect(fracTick.updatedUnit.shield).toBe(0);
    expect(fracTick.updatedUnit.hp).toBe(56);

    // 3. applyCorrodeEndOfTurn: sub-1 fractional shield 0.7 floors to 0 -> no fake shield_broken
    const subOneTick = applyCorrodeEndOfTurn(withCorrode(0.7), 'enemy');
    expect(subOneTick.blockedByShield).toBe(0);
    expect(subOneTick.hpDamage).toBe(6);
    expect(subOneTick.shieldBroken).toBe(false);
    expect(subOneTick.updatedUnit.shield).toBe(0);
    expect(subOneTick.updatedUnit.hp).toBe(54);

    // 4. applyCorrodeEndOfTurn: over-cap shield 1_500_000 clamps to MAX_SHIELD before absorption
    const overCapTick = applyCorrodeEndOfTurn(withCorrode(1_500_000), 'enemy');
    expect(overCapTick.blockedByShield).toBe(6);
    expect(overCapTick.hpDamage).toBe(0);
    expect(overCapTick.updatedUnit.shield).toBe(MAX_SHIELD - 6);

    // 5. Normal integer shield parity (byte-identical to existing behavior)
    const normalTick = applyCorrodeEndOfTurn(withCorrode(4), 'enemy');
    expect(normalTick.blockedByShield).toBe(4);
    expect(normalTick.hpDamage).toBe(2);
    expect(normalTick.shieldBroken).toBe(true);
    expect(normalTick.updatedUnit.shield).toBe(0);
    expect(normalTick.updatedUnit.hp).toBe(58);

    // 6. repairCreature via sanitizeNonNullCreaturesInPlace: +Infinity -> MAX_SHIELD, fractional -> floor, over-cap -> MAX_SHIELD, neg/NaN -> 0
    const dirtyUnits: readonly CreatureInstance[] = [
      makeUnit({ uid: 'r_inf', shield: Number.POSITIVE_INFINITY }),
      makeUnit({ uid: 'r_frac', shield: 12.9 }),
      makeUnit({ uid: 'r_over', shield: 1_500_000 }),
      makeUnit({ uid: 'r_neg', shield: -5 }),
      makeUnit({ uid: 'r_nan', shield: Number.NaN }),
      makeUnit({ uid: 'r_ninf', shield: Number.NEGATIVE_INFINITY }),
    ];
    const repaired = sanitizeNonNullCreaturesInPlace(dirtyUnits);
    expect(repaired[0]!.shield).toBe(MAX_SHIELD);
    expect(repaired[1]!.shield).toBe(12);
    expect(repaired[2]!.shield).toBe(MAX_SHIELD);
    expect(repaired[3]!.shield).toBe(0);
    expect(repaired[4]!.shield).toBe(0);
    expect(repaired[5]!.shield).toBe(0);

    // Zero-allocation fast path preserved for normal non-negative integer shields
    const cleanUnits: readonly CreatureInstance[] = [makeUnit({ uid: 'r_clean', shield: 15 })];
    expect(sanitizeNonNullCreaturesInPlace(cleanUnits)).toBe(cleanUnits);
  });

  it('[Audit 5553ceee P1-3] normalizes negative-zero (-0) shield in hasMalformedPartyMember, sanitizeNonNullCreaturesInPlace, and clearBattleStatuses while preserving +0 fast path', () => {
    const negZeroUnit = makeUnit({ uid: 'u_neg_zero', shield: -0, statuses: [], weakness: 0 });
    const posZeroUnit = makeUnit({ uid: 'u_pos_zero', shield: 0, statuses: [], weakness: 0 });
    const posIntUnit = makeUnit({ uid: 'u_pos_int', shield: 12, statuses: [], weakness: 0 });

    // 1. hasMalformedPartyMember flags -0, accepts +0 and positive integers
    expect(hasMalformedPartyMember([negZeroUnit])).toBe(true);
    expect(hasMalformedPartyMember([posZeroUnit])).toBe(false);
    expect(hasMalformedPartyMember([posIntUnit])).toBe(false);

    // 2. sanitizeNonNullCreaturesInPlace repairs -0 to +0, preserves original array reference for +0 / positive int
    const negZeroArr: readonly CreatureInstance[] = [negZeroUnit];
    const repairedNegZero = sanitizeNonNullCreaturesInPlace(negZeroArr);
    expect(repairedNegZero).not.toBe(negZeroArr);
    expect(Object.is(repairedNegZero[0]!.shield, 0)).toBe(true);

    const posZeroArr: readonly CreatureInstance[] = [posZeroUnit, posIntUnit];
    const fastPathRes = sanitizeNonNullCreaturesInPlace(posZeroArr);
    expect(fastPathRes).toBe(posZeroArr);
    expect(fastPathRes[0]).toBe(posZeroUnit);
    expect(Object.is(fastPathRes[0]!.shield, 0)).toBe(true);

    // 3. clearBattleStatuses repairs -0 to +0, preserves original object reference for +0
    const clearedNegZero = clearBattleStatuses(negZeroUnit);
    expect(clearedNegZero).not.toBe(negZeroUnit);
    expect(Object.is(clearedNegZero.shield, 0)).toBe(true);

    const clearedPosZero = clearBattleStatuses(posZeroUnit);
    expect(clearedPosZero).toBe(posZeroUnit);
    expect(Object.is(clearedPosZero.shield, 0)).toBe(true);
  });
});
