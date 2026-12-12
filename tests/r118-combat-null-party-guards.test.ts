import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { computePactFactors, createInitialBattleState } from '../src/sim/battle/combat';
import {
  type BossBattleState,
  type CreatureInstance,
  type EncounterNode,
  type PartyState,
} from '../src/sim/index';

function makeCreature(overrides: Partial<CreatureInstance> & { readonly uid: string }): CreatureInstance {
  return {
    speciesId: 'corrode_moss',
    element: 'wood',
    clan: 'corrode',
    row: 'front',
    level: 1,
    hp: 40,
    maxHp: 40,
    shield: 0,
    atk: 9,
    def: 4,
    spd: 8,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['corrode_spores'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeEncounter(overrides?: Partial<EncounterNode>): EncounterNode {
  return {
    id: 'enc_r118_1',
    speciesId: 'corrode_moss',
    pos: { x: 4, y: 4 },
    tier: 'common',
    aiState: 'idle',
    aggroRadius: 3,
    resolved: false,
    ...overrides,
  };
}

function makeChargingBossState(
  bossUid: string,
  targetRow: 'front' | 'back' | 'all',
): BossBattleState {
  return {
    archetypeId: 'f3_abyss',
    bossUid,
    phase: 1,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 1,
    summonCount: 0,
    charge: {
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow,
      basePower: 28,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 1500,
      backlashWeakness: 1,
      backlashVulnerable: 1,
    },
  };
}

describe('[R118-4] combat.ts null / malformed party guards', () => {
  it('computePactFactors handles null, undefined, and { members: undefined } party without TypeError and matches empty-party baseline', () => {
    const enemy = makeCreature({ uid: 'enemy_r118_1', speciesId: 'corrode_moss', clan: 'corrode', weakness: 1, hostility: 20 });
    const emptyParty: PartyState = { members: [], activeIndex: 0, maxSize: 3 };
    const baseline = computePactFactors(enemy, emptyParty, 0, false, false, 1, CONTENT_PACK);

    const malformedParties: readonly PartyState[] = [
      null as unknown as PartyState,
      undefined as unknown as PartyState,
      { members: undefined } as unknown as PartyState,
      { members: null } as unknown as PartyState,
      { members: 'not_an_array' } as unknown as PartyState,
    ];

    for (const badParty of malformedParties) {
      let result: ReturnType<typeof computePactFactors> | undefined;
      expect(() => {
        result = computePactFactors(enemy, badParty, 0, false, false, 1, CONTENT_PACK);
      }).not.toThrow();

      expect(result).toEqual(baseline);
      expect(result?.sameClanCount).toBe(0);
      expect(result?.breakdown.sameClanBp).toBe(0);
      expect(Number.isInteger(result?.chanceBp)).toBe(true);
      expect(result?.chanceBp).toBeGreaterThanOrEqual(500);
      expect(result?.chanceBp).toBeLessThanOrEqual(9500);

      // Deterministic repeatability
      const repeated = computePactFactors(enemy, badParty, 0, false, false, 1, CONTENT_PACK);
      expect(repeated).toEqual(result);
    }
  });

  it('computePactFactors handles targetEnemy === null and targetEnemy === undefined cleanly (including boss bond conditions)', () => {
    const sameClanAlly = makeCreature({ uid: 'ally_null_target', clan: 'corrode', hp: 30 });
    const validParty: PartyState = { members: [sameClanAlly], activeIndex: 0, maxSize: 3 };

    const nullNonBoss = computePactFactors(null, validParty, 10, false, false, 0, CONTENT_PACK);
    const undefNonBoss = computePactFactors(
      undefined as unknown as CreatureInstance | null,
      validParty,
      10,
      false,
      false,
      0,
      CONTENT_PACK,
    );
    expect(nullNonBoss.sameClanCount).toBe(0);
    expect(nullNonBoss.weakness).toBe(0);
    expect(nullNonBoss.hostility).toBe(10);
    expect(nullNonBoss.bondCondition).toBeNull();
    expect(nullNonBoss.conditionMet).toBe(true);
    expect(undefNonBoss).toEqual(nullNonBoss);

    const nullBoss = computePactFactors(
      null,
      null as unknown as PartyState,
      0,
      true,
      false,
      0,
      CONTENT_PACK,
      0,
      0,
      ['boss_r118'],
    );
    const undefBoss = computePactFactors(
      undefined as unknown as CreatureInstance | null,
      null as unknown as PartyState,
      0,
      true,
      false,
      0,
      CONTENT_PACK,
      0,
      0,
      ['boss_r118'],
    );
    expect(nullBoss.sameClanCount).toBe(0);
    expect(nullBoss.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(nullBoss.conditionMet).toBe(false);
    expect(undefBoss).toEqual(nullBoss);
  });

  it('computePactFactors preserves valid same-clan counting and skips fainted, negative, NaN, Infinity, null, and sparse-hole slots', () => {
    const enemy = makeCreature({ uid: 'enemy_r118_2', speciesId: 'corrode_moss', clan: 'corrode' });
    const livingSameClan = makeCreature({ uid: 'ally_1', clan: 'corrode', hp: 25 });
    const faintedSameClan = makeCreature({ uid: 'ally_2', clan: 'corrode', hp: 0 });
    const negativeHpSameClan = makeCreature({ uid: 'ally_neg', clan: 'corrode', hp: -1 });
    const nanHpSameClan = makeCreature({ uid: 'ally_3', clan: 'corrode', hp: Number.NaN });
    const infHpSameClan = makeCreature({ uid: 'ally_inf', clan: 'corrode', hp: Number.POSITIVE_INFINITY });
    const otherClan = makeCreature({ uid: 'ally_4', clan: 'ember', hp: 30 });

    const sparseMembers: CreatureInstance[] = [];
    sparseMembers[1] = livingSameClan;
    sparseMembers[2] = faintedSameClan;
    sparseMembers[3] = negativeHpSameClan;
    sparseMembers[4] = nanHpSameClan;
    sparseMembers[5] = infHpSameClan;
    sparseMembers[6] = null as unknown as CreatureInstance;
    sparseMembers[8] = otherClan;

    const party = {
      members: sparseMembers,
      activeIndex: 1,
      maxSize: 3,
    } as unknown as PartyState;

    const factors = computePactFactors(enemy, party, 0, false, false, 1, CONTENT_PACK);
    expect(factors.sameClanCount).toBe(1);
    expect(factors.breakdown.sameClanBp).toBe(800);
  });

  it('createInitialBattleState handles null, { members: undefined, activeIndex: NaN }, and { members: [], activeIndex: -1 } deterministically without TypeError', () => {
    const enc = makeEncounter();
    const enemy = makeCreature({ uid: 'enemy_r118_3', speciesId: 'corrode_moss', clan: 'corrode' });
    const emptyParty: PartyState = { members: [], activeIndex: 0, maxSize: 3 };
    const baseline = createInitialBattleState(enc, [enemy], emptyParty, 0, CONTENT_PACK);

    const malformedParties: readonly PartyState[] = [
      null as unknown as PartyState,
      undefined as unknown as PartyState,
      { members: undefined, activeIndex: Number.NaN } as unknown as PartyState,
      { members: [], activeIndex: -1 } as unknown as PartyState,
      { members: [null as unknown as CreatureInstance], activeIndex: 0 } as unknown as PartyState,
    ];

    for (const badParty of malformedParties) {
      let state: ReturnType<typeof createInitialBattleState> | undefined;
      expect(() => {
        state = createInitialBattleState(enc, [enemy], badParty, 0, CONTENT_PACK);
      }).not.toThrow();

      expect(state).toEqual(baseline);
      expect(state?.turn).toBe(1);
      expect(state?.encounterId).toBe(enc.id);
      expect(state?.awaitingAction).toBe('player');
      expect(state?.isBoss).toBe(false);
      expect(state?.enemies).toHaveLength(1);
      expect(state?.enemies[0]?.uid).toBe(enemy.uid);
      expect(state?.pactTargetUid).toBe(enemy.uid);
      expect(state?.pactFactors.sameClanCount).toBe(0);
      expect(state?.pactFactors.breakdown.sameClanBp).toBe(0);
      expect(state?.enemyIntents).toHaveLength(1);
      expect(state?.enemyIntents[0]?.actorUid).toBe(enemy.uid);
      expect(Number.isInteger(state?.enemyIntents[0]?.estimatedDamage)).toBe(true);
      expect(state?.enemyIntents[0]?.estimatedDamage).toBeGreaterThanOrEqual(0);

      // Deterministic repeatability
      const repeated = createInitialBattleState(enc, [enemy], badParty, 0, CONTENT_PACK);
      expect(repeated).toEqual(state);
    }
  });

  it('createInitialBattleState handles real JS sparse-array holes for both normal and charging-boss intents without TypeError', () => {
    const normalEnc = makeEncounter({ id: 'enc_r118_sparse_normal' });
    const enemy = makeCreature({ uid: 'enemy_r118_sparse', speciesId: 'corrode_moss', clan: 'corrode' });
    const sameClanAlly = makeCreature({ uid: 'ally_r118_sparse', speciesId: 'corrode_moss', clan: 'corrode', row: 'front', hp: 40 });
    const backRowAlly = makeCreature({ uid: 'ally_r118_sparse_back', speciesId: 'corrode_moss', clan: 'corrode', row: 'back', hp: 40, def: 12 });

    // Real JS sparse array with an uninitialized hole at index 0 (0 in sparse === false)
    const sparseFront: CreatureInstance[] = [];
    sparseFront[1] = sameClanAlly;
    expect(0 in sparseFront).toBe(false);

    const sparsePartyActive1 = {
      members: sparseFront,
      activeIndex: 1,
      maxSize: 3,
    } as unknown as PartyState;
    const denseFrontParty: PartyState = {
      members: [sameClanAlly],
      activeIndex: 0,
      maxSize: 3,
    };

    const sparseNormalState = createInitialBattleState(normalEnc, [enemy], sparsePartyActive1, 0, CONTENT_PACK);
    const denseNormalState = createInitialBattleState(normalEnc, [enemy], denseFrontParty, 0, CONTENT_PACK);
    expect(sparseNormalState.pactFactors).toEqual(denseNormalState.pactFactors);
    expect(sparseNormalState.enemyIntents).toEqual(denseNormalState.enemyIntents);

    // Boss charging ultimate with remainingTurns === 1:
    // (a) targetRow === 'front' when activeIndex points at the hole (0) -> buildBossUltimateIntent scans partyMembers.find(m => m.hp > 0)
    const bossEnc = makeEncounter({ id: 'enc_r118_sparse_boss', tier: 'boss' });
    const boss = makeCreature({ uid: 'boss_r118_sparse', speciesId: 'corrode_moss', clan: 'corrode', hp: 160, maxHp: 160, atk: 18 });
    const sparsePartyHoleActive = {
      members: sparseFront,
      activeIndex: 0,
      maxSize: 3,
    } as unknown as PartyState;
    const frontCharge = makeChargingBossState(boss.uid, 'front');
    const sparseBossFront = createInitialBattleState(
      bossEnc,
      [boss],
      sparsePartyHoleActive,
      0,
      CONTENT_PACK,
      undefined,
      undefined,
      0,
      frontCharge,
    );
    const denseBossFront = createInitialBattleState(
      bossEnc,
      [boss],
      denseFrontParty,
      0,
      CONTENT_PACK,
      undefined,
      undefined,
      0,
      frontCharge,
    );
    expect(sparseBossFront.enemyIntents).toEqual(denseBossFront.enemyIntents);
    expect(sparseBossFront.enemyIntents[0]?.skillId).toBe('abyss_deluge');
    expect(sparseBossFront.enemyIntents[0]?.estimatedDamage).toBeGreaterThan(0);

    // (b) targetRow === 'back' with sparse hole at index 0 and back-row ally at index 1
    const sparseBack: CreatureInstance[] = [];
    sparseBack[1] = backRowAlly;
    expect(0 in sparseBack).toBe(false);
    const backCharge = makeChargingBossState(boss.uid, 'back');
    const sparseBossBack = createInitialBattleState(
      bossEnc,
      [boss],
      { members: sparseBack, activeIndex: 1, maxSize: 3 } as unknown as PartyState,
      0,
      CONTENT_PACK,
      undefined,
      undefined,
      0,
      backCharge,
    );
    const denseBossBack = createInitialBattleState(
      bossEnc,
      [boss],
      { members: [backRowAlly], activeIndex: 0, maxSize: 3 },
      0,
      CONTENT_PACK,
      undefined,
      undefined,
      0,
      backCharge,
    );
    expect(sparseBossBack.enemyIntents).toEqual(denseBossBack.enemyIntents);
    expect(sparseBossBack.enemyIntents[0]?.targetRow).toBe('back');
  });

  it('createInitialBattleState handles NaN/fractional activeIndex, non-finite/negative member HP, and preserves valid-party calculations', () => {
    const enc = makeEncounter();
    const enemy = makeCreature({ uid: 'enemy_r118_4', speciesId: 'corrode_moss', clan: 'corrode' });
    const sameClanAlly = makeCreature({ uid: 'ally_r118_1', speciesId: 'corrode_moss', clan: 'corrode', hp: 40 });
    const infHpAlly = makeCreature({ uid: 'ally_r118_inf', speciesId: 'corrode_moss', clan: 'corrode', hp: Number.POSITIVE_INFINITY });
    const negHpAlly = makeCreature({ uid: 'ally_r118_neg', speciesId: 'corrode_moss', clan: 'corrode', hp: -1 });

    const nanIndexParty: PartyState = {
      members: [sameClanAlly],
      activeIndex: Number.NaN,
      maxSize: 3,
    };
    const fractionalIndexParty: PartyState = {
      members: [sameClanAlly],
      activeIndex: 0.5,
      maxSize: 3,
    };
    const nanIndexState = createInitialBattleState(enc, [enemy], nanIndexParty, 0, CONTENT_PACK);
    const fractionalIndexState = createInitialBattleState(enc, [enemy], fractionalIndexParty, 0, CONTENT_PACK);
    expect(nanIndexState.pactFactors.sameClanCount).toBe(1);
    expect(nanIndexState.enemyIntents).toHaveLength(1);
    expect(fractionalIndexState).toEqual(nanIndexState);

    // Non-finite (+Infinity) and negative (-1) HP members must not be counted as living/same-clan
    const badHpParty: PartyState = {
      members: [infHpAlly, negHpAlly],
      activeIndex: 0,
      maxSize: 3,
    };
    const badHpState = createInitialBattleState(enc, [enemy], badHpParty, 0, CONTENT_PACK);
    expect(badHpState.pactFactors.sameClanCount).toBe(0);
    expect(badHpState.pactFactors.breakdown.sameClanBp).toBe(0);

    const sparseValidParty = {
      members: [null as unknown as CreatureInstance, sameClanAlly],
      activeIndex: 1,
      maxSize: 3,
    } as unknown as PartyState;
    const sparseValidState = createInitialBattleState(enc, [enemy], sparseValidParty, 0, CONTENT_PACK);
    expect(sparseValidState.pactFactors.sameClanCount).toBe(1);
    expect(sparseValidState.enemyIntents).toHaveLength(1);

    const normalParty: PartyState = {
      members: [sameClanAlly],
      activeIndex: 0,
      maxSize: 3,
    };
    const normalState = createInitialBattleState(enc, [enemy], normalParty, 0, CONTENT_PACK);
    expect(normalState.pactFactors.sameClanCount).toBe(1);
    expect(normalState.pactFactors.breakdown.sameClanBp).toBe(800);
    expect(normalState.enemyIntents).toEqual(sparseValidState.enemyIntents);
  });
});
