import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  computePactFactors,
  handleAttemptPact,
  isBossTargetEnemy,
} from '../src/sim/battle/combat';
import {
  createRun,
  type BattleState,
  type CreatureInstance,
  type RunState,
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
  overrides: Partial<CreatureInstance> & { uid: string },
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
    hp: overrides.hp ?? 100,
    maxHp: overrides.maxHp ?? 100,
    atk: overrides.atk ?? 10,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 10,
    shield: overrides.shield ?? (species.startingShield ?? 0),
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 3,
    skillIds: overrides.skillIds ?? [...species.skillIds],
    statuses: overrides.statuses ?? [],
    affixes: overrides.affixes ?? [],
    level: overrides.level ?? 1,
  };
}

function makeBossBattleState(
  seed: number,
  enemies: CreatureInstance[],
  pactTargetUid: string | null,
): RunState {
  const baseRun = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const boostedPartyMembers = baseRun.party.members.map((member, idx) =>
    idx === baseRun.party.activeIndex
      ? { ...member, hp: 500, maxHp: 500, spd: 999 }
      : member,
  );
  const battle: BattleState = {
    encounterId: 'enc_r94_boss_identity_parity',
    turn: 2,
    isBoss: true,
    enemies,
    pactTargetUid,
    pactAttempts: 0,
    maxPactAttempts: 3,
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    brokenEnemyUids: [],
    enemyAdvantageHits: 0,
    enemyAdvantageHitsByUid: {},
    enemyIntents: [],
    pactFactors: {
      weakness: 0,
      sameClanCount: 0,
      hostility: 0,
      chanceBp: 2500,
      breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition: { kind: 'shield_broken' },
      conditionMet: false,
    },
    awaitingAction: 'player',
    skillCooldowns: {},
    triggeredOnceKeys: [],
  };
  return {
    ...baseRun,
    party: {
      ...baseRun.party,
      members: boostedPartyMembers,
    },
    phase: 'battle',
    battle,
  };
}

describe('R94 Core Sim Parity: isBossTargetEnemy identity & blank/missing UID semantics', () => {
  const noCondSpecies = findUnboundNoCondSpecies();

  it('separates distinct blank-UID boss vs escort in sparse & dense boss arrays with 3-way combat/handleAttemptPact/liveAdapter parity', () => {
    const bossBlankUid = makeEnemy(noCondSpecies.id, {
      uid: '',
      row: 'front',
      hp: 150,
      maxHp: 180,
      shield: 25,
    });
    const escortBlankUid = makeEnemy(noCondSpecies.id, {
      uid: '',
      row: 'back',
      hp: 70,
      maxHp: 90,
      shield: 0,
    });

    const denseEnemies = [bossBlankUid, escortBlankUid];
    const sparseNullEnemies = [null as unknown as CreatureInstance, bossBlankUid, escortBlankUid];
    const sparseHoleEnemies: CreatureInstance[] = [];
    sparseHoleEnemies[1] = bossBlankUid;
    sparseHoleEnemies[2] = escortBlankUid;

    for (const enemies of [denseEnemies, sparseNullEnemies, sparseHoleEnemies]) {
      expect(isBossTargetEnemy(true, enemies, bossBlankUid)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, escortBlankUid)).toBe(false);
    }

    // 3-way parity on sparse `[hole, bossBlankUid, escortBlankUid]` AND dense `[bossBlankUid, escortBlankUid]`
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly enemies: CreatureInstance[];
      readonly bossIdx: number;
      readonly escortIdx: number;
    }> = [
      { label: 'dense', enemies: denseEnemies, bossIdx: 0, escortIdx: 1 },
      { label: 'sparse_null', enemies: sparseNullEnemies, bossIdx: 1, escortIdx: 2 },
      { label: 'sparse_hole', enemies: sparseHoleEnemies, bossIdx: 1, escortIdx: 2 },
    ];

    for (const c of cases) {
      const state = makeBossBattleState(9401, c.enemies, '');

      // 1. computePactFactors parity with isBossTargetEnemy
      const bossFactors = computePactFactors(
        bossBlankUid,
        state.party,
        state.floorHostility,
        isBossTargetEnemy(true, c.enemies, bossBlankUid),
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
      );
      const escortFactors = computePactFactors(
        escortBlankUid,
        state.party,
        state.floorHostility,
        isBossTargetEnemy(true, c.enemies, escortBlankUid),
        false,
        2,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
      );
      expect(bossFactors.bondCondition, `${c.label}: boss condition`).toEqual({
        kind: 'shield_broken',
      });
      expect(bossFactors.conditionMet, `${c.label}: boss conditionMet`).toBe(false);
      expect(escortFactors.bondCondition, `${c.label}: escort condition`).toBeNull();
      expect(escortFactors.conditionMet, `${c.label}: escort conditionMet`).toBe(true);

      // 2. handleAttemptPact parity: boss rejected by shield_broken, escort allowed to attempt pact
      const bossAttempt = handleAttemptPact(
        state,
        { type: 'attempt_pact', targetIndex: c.bossIdx },
        state.tick + 1,
        CONTENT_PACK,
      );
      expect(
        bossAttempt.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
        ),
        `${c.label}: boss pact must be rejected`,
      ).toBe(true);

      const escortAttempt = handleAttemptPact(
        state,
        { type: 'attempt_pact', targetIndex: c.escortIdx },
        state.tick + 1,
        CONTENT_PACK,
      );
      expect(
        escortAttempt.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
        ),
        `${c.label}: escort pact must NOT be rejected as boss shield_broken`,
      ).toBe(false);
      expect(
        escortAttempt.lastEvents.some((ev) => ev.type === 'pact_attempted'),
        `${c.label}: escort pact must execute`,
      ).toBe(true);

      // 3. liveAdapter.ts parity
      const vmBoss = projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        selectedTargetIndex: c.bossIdx,
      });
      expect(vmBoss.battle?.foes[0]?.isBoss).toBe(true);
      expect(vmBoss.battle?.foes[1]?.isBoss).toBe(false);
      expect(vmBoss.battle?.binding?.bondConditionLabel).toBe(
        formatBondConditionLabel({ kind: 'shield_broken' }),
      );
      expect(vmBoss.battle?.binding?.conditionMet).toBe(false);

      const vmEscort = projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        selectedTargetIndex: c.escortIdx,
      });
      expect(vmEscort.battle?.foes[0]?.isBoss).toBe(true);
      expect(vmEscort.battle?.foes[1]?.isBoss).toBe(false);
      expect(vmEscort.battle?.binding?.bondConditionLabel).toBeNull();
      expect(vmEscort.battle?.binding?.conditionMet).toBe(true);
    }
  });

  it('uses object identity only for whitespace-only, undefined, null, or non-string UIDs without false collisions', () => {
    const malformedUids: readonly unknown[] = ['   ', '\t\n ', '\u3000', undefined, null, 123];

    for (const badUid of malformedUids) {
      const bossBad = makeEnemy(noCondSpecies.id, {
        uid: badUid as string,
        row: 'front',
        hp: 150,
        maxHp: 180,
        shield: 20,
      });
      const escortBad = makeEnemy(noCondSpecies.id, {
        uid: badUid as string,
        row: 'back',
        hp: 70,
        maxHp: 90,
        shield: 0,
      });
      const clonedBossBad: CreatureInstance = { ...bossBad, hp: 140 };

      const dense = [bossBad, escortBad];
      const sparse = [null as unknown as CreatureInstance, bossBad, escortBad];

      for (const enemies of [dense, sparse]) {
        expect(isBossTargetEnemy(true, enemies, bossBad)).toBe(true);
        expect(isBossTargetEnemy(true, enemies, escortBad)).toBe(false);
        expect(isBossTargetEnemy(true, enemies, clonedBossBad)).toBe(false);
      }

      // handleAttemptPact must allow escort pact even with whitespace/undefined UID
      const state = makeBossBattleState(9402, sparse, null);
      const escortRes = handleAttemptPact(
        state,
        { type: 'attempt_pact', targetIndex: 2 },
        state.tick + 1,
        CONTENT_PACK,
      );
      expect(
        escortRes.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'pact_condition_not_met',
        ),
      ).toBe(false);
      expect(escortRes.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);
    }

    // Verify undefined UID also matches liveAdapter.ts object-identity parity
    const bossUndef = makeEnemy(noCondSpecies.id, {
      uid: undefined as unknown as string,
      row: 'front',
      hp: 150,
      maxHp: 180,
      shield: 20,
    });
    const escortUndef = makeEnemy(noCondSpecies.id, {
      uid: undefined as unknown as string,
      row: 'back',
      hp: 70,
      maxHp: 90,
      shield: 0,
    });
    const undefState = makeBossBattleState(
      9403,
      [null as unknown as CreatureInstance, bossUndef, escortUndef],
      null,
    );
    const vmUndefEscort = projectRunStateToViewModel(undefState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 2,
    });
    expect(vmUndefEscort.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmUndefEscort.battle?.foes[1]?.isBoss).toBe(false);
    expect(vmUndefEscort.battle?.binding?.bondConditionLabel).toBeNull();
    expect(vmUndefEscort.battle?.binding?.conditionMet).toBe(true);
  });

  it('preserves save/immutability safety for cloned boss & escort copies with valid non-empty UIDs', () => {
    const boss = makeEnemy(noCondSpecies.id, {
      uid: 'boss_1',
      row: 'front',
      hp: 150,
      maxHp: 180,
      shield: 30,
    });
    const escort = makeEnemy(noCondSpecies.id, {
      uid: 'escort_1',
      row: 'back',
      hp: 70,
      maxHp: 90,
      shield: 0,
    });

    const bossClone: CreatureInstance = { ...boss, hp: 50 };
    const escortClone: CreatureInstance = { ...escort, hp: 40 };

    const dense = [boss, escort];
    const sparse = [null as unknown as CreatureInstance, boss, escort];

    for (const enemies of [dense, sparse]) {
      expect(isBossTargetEnemy(true, enemies, boss)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, bossClone)).toBe(true);
      expect(isBossTargetEnemy(true, enemies, escort)).toBe(false);
      expect(isBossTargetEnemy(true, enemies, escortClone)).toBe(false);
    }
  });

  it('returns false for non-boss battles, null targets, and empty or all-null enemy arrays', () => {
    const boss = makeEnemy(noCondSpecies.id, {
      uid: 'boss_1',
      row: 'front',
      hp: 150,
      maxHp: 180,
      shield: 30,
    });
    const allNull = [
      null as unknown as CreatureInstance,
      undefined as unknown as CreatureInstance,
    ];
    const allHoles = new Array<CreatureInstance>(3);

    expect(isBossTargetEnemy(false, [boss], boss)).toBe(false);
    expect(isBossTargetEnemy(false, [null as unknown as CreatureInstance, boss], boss)).toBe(false);
    expect(isBossTargetEnemy(true, [boss], null)).toBe(false);
    expect(isBossTargetEnemy(true, [boss], undefined as unknown as CreatureInstance | null)).toBe(false);
    expect(isBossTargetEnemy(true, [], boss)).toBe(false);
    expect(isBossTargetEnemy(true, allNull, boss)).toBe(false);
    expect(isBossTargetEnemy(true, allHoles, boss)).toBe(false);
  });
});
