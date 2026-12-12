import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { computePactFactors, createInitialBattleState } from '../src/sim/battle/combat';
import {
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

  it('computePactFactors preserves valid same-clan counting and skips fainted, null, or NaN-hp slots', () => {
    const enemy = makeCreature({ uid: 'enemy_r118_2', speciesId: 'corrode_moss', clan: 'corrode' });
    const livingSameClan = makeCreature({ uid: 'ally_1', clan: 'corrode', hp: 25 });
    const faintedSameClan = makeCreature({ uid: 'ally_2', clan: 'corrode', hp: 0 });
    const nanHpSameClan = makeCreature({ uid: 'ally_3', clan: 'corrode', hp: Number.NaN });
    const otherClan = makeCreature({ uid: 'ally_4', clan: 'ember', hp: 30 });

    const party = {
      members: [livingSameClan, faintedSameClan, nanHpSameClan, null as unknown as CreatureInstance, otherClan],
      activeIndex: 0,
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

  it('createInitialBattleState handles valid members with out-of-range or NaN activeIndex and preserves valid-party calculations', () => {
    const enc = makeEncounter();
    const enemy = makeCreature({ uid: 'enemy_r118_4', speciesId: 'corrode_moss', clan: 'corrode' });
    const sameClanAlly = makeCreature({ uid: 'ally_r118_1', speciesId: 'corrode_moss', clan: 'corrode', hp: 40 });

    const badIndexParty: PartyState = {
      members: [sameClanAlly],
      activeIndex: Number.NaN,
      maxSize: 3,
    };
    const badIndexState = createInitialBattleState(enc, [enemy], badIndexParty, 0, CONTENT_PACK);
    expect(badIndexState.pactFactors.sameClanCount).toBe(1);
    expect(badIndexState.enemyIntents).toHaveLength(1);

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
