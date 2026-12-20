import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  countDetonatedStacksForCost,
  dischargePendingEcho,
  executeStructuredSkillEffects,
  resolveRowTargetIndices,
  type DetonateConsumption,
  type EchoDischargeParams,
  type StructuredSkillParams,
} from '../src/sim/battle/effects';
import {
  triggerHitAndBreakPassives,
  triggerUnitPassives,
  type HitAndBreakCascadeParams,
  type PassiveExecutionState,
  type TriggerPassiveParams,
} from '../src/sim/battle/passives';
import {
  STATUS_CORRODE,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  addStatusStacks,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import type {
  ContentPack,
  CreatureInstance,
  SimEvent,
  SkillDef,
  StatusEffectState,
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
    atk: 16,
    def: 8,
    spd: 12,
    charge: 2,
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

function makeStructuredParams(
  overrides: Partial<StructuredSkillParams> = {},
): StructuredSkillParams {
  return {
    casterSide: 'player',
    casterIndex: 0,
    skillId: 'test_skill',
    skillElement: 'water',
    skillTarget: 'enemy_active',
    targetIndices: [0],
    effects: [{ kind: 'damage', power: 25 }],
    partyMembers: [makeUnit({ uid: 'p1', atk: 20 })],
    activeIndex: 0,
    enemies: [makeUnit({ uid: 'e1', hp: 60, maxHp: 60, shield: 5 })],
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    events: [],
    ...overrides,
  };
}

function makeEchoParams(overrides: Partial<EchoDischargeParams> = {}): EchoDischargeParams {
  const source = addStatusStacks(makeUnit({ uid: 'e_echo' }), STATUS_PENDING_ECHO, 20, 1).updatedUnit;
  return {
    sourceSide: 'enemy',
    sourceIndex: 0,
    partyMembers: [makeUnit({ uid: 'p1', hp: 60, maxHp: 60, shield: 5 })],
    activeIndex: 0,
    enemies: [source],
    enemyShieldBroken: false,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    events: [],
    ...overrides,
  };
}

function makePassiveState(overrides: Partial<PassiveExecutionState> = {}): PassiveExecutionState {
  return {
    partyMembers: [makeUnit({ uid: 'p1', atk: 18 })],
    activeIndex: 0,
    enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    activeFainted: false,
    events: [],
    onHitTriggeredUids: new Set<string>(),
    ...overrides,
  };
}

describe('[R151-6] effects.ts null/non-array/sparse guards & dischargePendingEcho stack preservation', () => {
  it('1. executeStructuredSkillEffects fails closed on null/undefined/non-array partyMembers, enemies, and params', () => {
    const badArrays: readonly unknown[] = [null, undefined, 'not_an_array', 42, {}];

    for (const bad of badArrays) {
      for (const casterSide of ['player', 'enemy'] as const) {
        const resParty = executeStructuredSkillEffects(
          makeStructuredParams({
            casterSide,
            partyMembers: bad as unknown as readonly CreatureInstance[],
          }),
        );
        expect(Array.isArray(resParty.partyMembers)).toBe(true);
        expect(Array.isArray(resParty.enemies)).toBe(true);
        expect(resParty.damageDealt).toBe(0);
        expect(resParty.damageTaken).toBe(0);

        const resEnemies = executeStructuredSkillEffects(
          makeStructuredParams({
            casterSide,
            enemies: bad as unknown as readonly CreatureInstance[],
          }),
        );
        expect(Array.isArray(resEnemies.partyMembers)).toBe(true);
        expect(Array.isArray(resEnemies.enemies)).toBe(true);
        expect(resEnemies.damageDealt).toBe(0);
        expect(resEnemies.damageTaken).toBe(0);
      }
    }

    const nullRes = executeStructuredSkillEffects(null as unknown as StructuredSkillParams);
    expect(nullRes.partyMembers).toEqual([]);
    expect(nullRes.enemies).toEqual([]);
    expect(nullRes.damageDealt).toBe(0);
  });

  it('2. executeStructuredSkillEffects guards null/undefined/non-array/sparse targetIndices across all targeting effect kinds', () => {
    const selfEmber = addStatusStacks(makeUnit({ uid: 'p1', atk: 20 }), STATUS_EMBER, 2).updatedUnit;
    const corrodedEnemy = addStatusStacks(
      makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 10, hostility: 30 }),
      STATUS_CORRODE,
      2,
    ).updatedUnit;

    const allTargetingEffects: StructuredSkillParams['effects'] = [
      { kind: 'damage', power: 20 },
      { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'target' },
      { kind: 'detonate_status', statusId: STATUS_EMBER, from: 'self', consumeAll: true, powerPerStack: 15 },
      { kind: 'detonate_status', statusId: STATUS_CORRODE, from: 'target', consumeAll: true, powerPerStack: 15 },
      { kind: 'strip_shield', power: 5 },
      { kind: 'calm_hostility', delta: -10 },
    ];

    for (const badTargets of [null, undefined, '0', 123, {}]) {
      const res = executeStructuredSkillEffects(
        makeStructuredParams({
          partyMembers: [selfEmber],
          enemies: [corrodedEnemy],
          targetIndices: badTargets as unknown as readonly number[],
          effects: allTargetingEffects,
        }),
      );
      expect(res.damageDealt).toBe(0);
      expect(res.enemies[0]!.hp).toBe(80);
      expect(res.enemies[0]!.shield).toBe(10);
      expect(res.enemies[0]!.hostility).toBe(30);
      expect(getStatusStacks(res.enemies[0]!, STATUS_VULNERABLE)).toBe(0);
      expect(getStatusStacks(res.enemies[0]!, STATUS_CORRODE)).toBe(2);
      expect(getStatusStacks(res.partyMembers[0]!, STATUS_EMBER)).toBe(2);
    }

    // Sparse + dirty targetIndices keeps ONLY valid non-negative integer index 0
    const sparseTargets = new Array<number>(7);
    sparseTargets[1] = null as unknown as number;
    sparseTargets[2] = undefined as unknown as number;
    sparseTargets[3] = -1;
    sparseTargets[4] = 1.5;
    sparseTargets[5] = '0' as unknown as number;
    sparseTargets[6] = 0;

    const sparseRes = executeStructuredSkillEffects(
      makeStructuredParams({
        partyMembers: [makeUnit({ uid: 'p1', atk: 20 })],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
        targetIndices: sparseTargets,
        effects: [{ kind: 'damage', power: 20 }],
      }),
    );
    expect(sparseRes.damageDealt).toBeGreaterThan(0);
    expect(sparseRes.hitTargetUids).toEqual(['e1']);
    expect(sparseRes.enemies[0]!.hp).toBe(80 - sparseRes.damageDealt);
  });

  it('3. executeStructuredSkillEffects guards null/undefined/non-array events and malformed tracking Sets/Maps/callbacks', () => {
    for (const badEvents of [null, undefined, {}, 'events', 99]) {
      const dmgRes = executeStructuredSkillEffects(
        makeStructuredParams({
          partyMembers: [makeUnit({ uid: 'p1', hp: 30, maxHp: 60, atk: 30 })],
          enemies: [makeUnit({ uid: 'e1', hp: 20, maxHp: 60, shield: 3 })],
          effects: [
            { kind: 'heal', power: 10 },
            { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'target' },
            { kind: 'strip_shield', power: 3 },
            { kind: 'damage', power: 40 },
          ],
          events: badEvents as unknown as SimEvent[],
          triggeredOnceKeys: null as unknown as Set<string>,
          brokenEnemyUids: {} as unknown as Set<string>,
          weaknessAttemptedUids: 'bad' as unknown as Set<string>,
          weaknessAttemptedTargetUids: 123 as unknown as Set<string>,
          enemyAdvantageHitsByUid: null as unknown as Map<string, number>,
          hostilityReliefByUid: {} as unknown as Map<string, number>,
          statusBonusByStatusId: null as unknown as Readonly<Record<string, number>>,
          statusBonusEntriesByStatusId: null as unknown as StructuredSkillParams['statusBonusEntriesByStatusId'],
          directDamageOnceKeys: [null, 'k1'] as unknown as readonly string[],
          onImmediateBreakOrHit: null as unknown as StructuredSkillParams['onImmediateBreakOrHit'],
        }),
      );
      expect(dmgRes.partyMembers[0]!.hp).toBe(40);
      expect(dmgRes.enemyShieldBroken).toBe(true);
      expect(dmgRes.enemies[0]!.hp).toBe(0);
      expect(dmgRes.damageDealt).toBe(20);
    }
  });

  it('4. executeStructuredSkillEffects guards null/non-array/sparse/toxic unit status arrays without TypeError', () => {
    const toxicStatus = {
      id: Object.create(null) as unknown as string,
      stacks: 2,
      duration: 0,
    };
    const sparseStatuses = new Array<StatusEffectState>(4);
    sparseStatuses[1] = null as unknown as StatusEffectState;
    sparseStatuses[2] = toxicStatus;
    sparseStatuses[3] = { id: STATUS_CORRODE, stacks: 2, duration: 0 };

    const nullStatusCaster = makeUnit({
      uid: 'p_null_st',
      atk: 20,
      statuses: null as unknown as readonly StatusEffectState[],
    });
    const toxicStatusEnemy = makeUnit({
      uid: 'e_toxic_st',
      hp: 80,
      maxHp: 80,
      shield: 0,
      statuses: sparseStatuses,
    });

    const res = executeStructuredSkillEffects(
      makeStructuredParams({
        partyMembers: [nullStatusCaster],
        enemies: [toxicStatusEnemy],
        effects: [
          { kind: 'damage', power: 20, echoRatioBp: 5000 },
          { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'target' },
          { kind: 'detonate_status', statusId: STATUS_CORRODE, from: 'target', consumeAll: true, powerPerStack: 10 },
        ],
      }),
    );
    expect(res.damageDealt).toBeGreaterThan(0);
    expect(getStatusStacks(res.partyMembers[0]!, STATUS_PENDING_ECHO)).toBeGreaterThan(0);
    expect(getStatusStacks(res.enemies[0]!, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(res.enemies[0]!, STATUS_CORRODE)).toBe(0);
  });

  it('5. countDetonatedStacksForCost and resolveRowTargetIndices guard null/non-array/sparse/primitive entries', () => {
    expect(countDetonatedStacksForCost(null as unknown as readonly DetonateConsumption[], 'self', STATUS_EMBER)).toBe(0);
    expect(countDetonatedStacksForCost(undefined as unknown as readonly DetonateConsumption[], 'self', STATUS_EMBER)).toBe(0);
    expect(countDetonatedStacksForCost('bad' as unknown as readonly DetonateConsumption[], 'self', STATUS_EMBER)).toBe(0);

    const sparseConsumed = new Array<DetonateConsumption>(5);
    sparseConsumed[1] = null as unknown as DetonateConsumption;
    sparseConsumed[2] = { from: 'self', statusId: STATUS_EMBER, consumed: Number.NaN };
    sparseConsumed[3] = { from: 'self', statusId: STATUS_EMBER, consumed: -3 };
    sparseConsumed[4] = { from: 'self', statusId: STATUS_EMBER, consumed: 2 };
    expect(countDetonatedStacksForCost(sparseConsumed, 'self', STATUS_EMBER)).toBe(2);

    const dirtyOpponents = [null, 42, 'x', makeUnit({ uid: 'e_ok', hp: 30, row: 'back' })] as unknown as readonly CreatureInstance[];
    expect(resolveRowTargetIndices(dirtyOpponents, 'enemy_active', 'back', -1)).toEqual([3]);
    expect(resolveRowTargetIndices(dirtyOpponents, 'enemy_active', 'front', 99)).toEqual([3]);
    expect(resolveRowTargetIndices(null as unknown as readonly CreatureInstance[], 'enemy_all')).toEqual([]);
  });

  it('6. dischargePendingEcho guards null/undefined/non-array params, partyMembers, enemies, events, and toxic statuses', () => {
    const nullRes = dischargePendingEcho(null as unknown as EchoDischargeParams);
    expect(nullRes.discharged).toBe(false);
    expect(nullRes.partyMembers).toEqual([]);
    expect(nullRes.enemies).toEqual([]);

    for (const bad of [null, undefined, 'bad', 42, {}]) {
      const resBadParty = dischargePendingEcho(
        makeEchoParams({ partyMembers: bad as unknown as readonly CreatureInstance[] }),
      );
      expect(resBadParty.discharged).toBe(false);
      expect(Array.isArray(resBadParty.partyMembers)).toBe(true);
      expect(getStatusStacks(resBadParty.enemies[0]!, STATUS_PENDING_ECHO)).toBe(20);

      const resBadEnemies = dischargePendingEcho(
        makeEchoParams({ enemies: bad as unknown as readonly CreatureInstance[] }),
      );
      expect(resBadEnemies.discharged).toBe(false);
      expect(Array.isArray(resBadEnemies.enemies)).toBe(true);
    }

    // Valid discharge with null/non-array events, non-Set tracking sets, and toxic extra status entry
    const toxicStatuses = [
      null,
      { id: Object.create(null) as unknown as string, stacks: 1, duration: 0 },
      { id: STATUS_PENDING_ECHO, stacks: 12, duration: 1 },
    ] as unknown as readonly StatusEffectState[];
    const sourceWithToxic = makeUnit({ uid: 'p_echo', statuses: toxicStatuses });
    const resNullEvents = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [sourceWithToxic],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e1', hp: 50, maxHp: 50, shield: 4 })],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: null as unknown as SimEvent[],
      brokenEnemyUids: {} as unknown as Set<string>,
      weaknessAttemptedUids: null as unknown as Set<string>,
      breakWeaknessEnemyStacks: 1,
      breakWeaknessSelfStacks: 1,
    });
    expect(resNullEvents.discharged).toBe(true);
    expect(resNullEvents.damageDealt).toBe(8);
    expect(resNullEvents.enemyShieldBroken).toBe(true);
    expect(resNullEvents.enemies[0]!.hp).toBe(42);
    expect(getStatusStacks(resNullEvents.partyMembers[0]!, STATUS_PENDING_ECHO)).toBe(0);
  });

  it('7. dischargePendingEcho preserves pending_echo stacks (20 -> 20) when target is dead/missing and ONLY clears on actual discharge', () => {
    // 7a. Enemy echo (20) vs dead active player (hp: 0) -> discharged: false, pending_echo PRESERVED at 20!
    const deadTargetEvents: SimEvent[] = [];
    const deadPlayerRes = dischargePendingEcho(
      makeEchoParams({
        partyMembers: [makeUnit({ uid: 'p_dead', hp: 0, maxHp: 60, shield: 0 })],
        activeIndex: 0,
        events: deadTargetEvents,
      }),
    );
    expect(deadPlayerRes.discharged).toBe(false);
    expect(deadPlayerRes.damageTaken).toBe(0);
    expect(deadTargetEvents).toEqual([]);
    expect(getStatusStacks(deadPlayerRes.enemies[0]!, STATUS_PENDING_ECHO)).toBe(20);

    // 7b. Enemy echo (20) vs null/OOB/NaN activeIndex player -> discharged: false, pending_echo PRESERVED at 20!
    for (const [partyMembers, activeIndex] of [
      [[null as unknown as CreatureInstance], 0],
      [[makeUnit({ uid: 'p1', hp: 60 })], 5],
      [[makeUnit({ uid: 'p1', hp: 60 })], -1],
      [[makeUnit({ uid: 'p1', hp: 60 })], Number.NaN],
    ] as const) {
      const missingRes = dischargePendingEcho(
        makeEchoParams({
          partyMembers,
          activeIndex,
          events: [],
        }),
      );
      expect(missingRes.discharged).toBe(false);
      expect(missingRes.damageTaken).toBe(0);
      expect(getStatusStacks(missingRes.enemies[0]!, STATUS_PENDING_ECHO)).toBe(20);
    }

    // 7c. Player echo (20) vs all-dead / empty enemies -> discharged: false, pending_echo PRESERVED at 20!
    const playerEchoUnit = addStatusStacks(
      makeUnit({ uid: 'p_echo' }),
      STATUS_PENDING_ECHO,
      20,
      1,
    ).updatedUnit;
    const deadEnemyRes = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [playerEchoUnit],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e_dead', hp: 0, maxHp: 60, shield: 0 })],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(deadEnemyRes.discharged).toBe(false);
    expect(deadEnemyRes.damageDealt).toBe(0);
    expect(getStatusStacks(deadEnemyRes.partyMembers[0]!, STATUS_PENDING_ECHO)).toBe(20);

    // 7d. Valid living target (enemy -> active player AND player -> enemy): consumes 20 -> 0 and deals full damage
    const enemyLiveEvents: SimEvent[] = [];
    const enemyLiveRes = dischargePendingEcho(makeEchoParams({ events: enemyLiveEvents }));
    expect(enemyLiveRes.discharged).toBe(true);
    expect(enemyLiveRes.damageTaken).toBe(15);
    expect(enemyLiveRes.partyMembers[0]!.shield).toBe(0);
    expect(enemyLiveRes.partyMembers[0]!.hp).toBe(45);
    expect(getStatusStacks(enemyLiveRes.enemies[0]!, STATUS_PENDING_ECHO)).toBe(0);
    expect(enemyLiveEvents.some((e) => e.type === 'attack_resolved')).toBe(true);
    expect(enemyLiveEvents.some((e) => e.type === 'shield_broken')).toBe(true);

    const playerLiveEvents: SimEvent[] = [];
    const playerLiveRes = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [playerEchoUnit],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e_live', hp: 60, maxHp: 60, shield: 5 })],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: playerLiveEvents,
    });
    expect(playerLiveRes.discharged).toBe(true);
    expect(playerLiveRes.damageDealt).toBe(15);
    expect(playerLiveRes.enemyShieldBroken).toBe(true);
    expect(playerLiveRes.enemies[0]!.shield).toBe(0);
    expect(playerLiveRes.enemies[0]!.hp).toBe(45);
    expect(getStatusStacks(playerLiveRes.partyMembers[0]!, STATUS_PENDING_ECHO)).toBe(0);
  });
});

describe('[R151-6] passives.ts null/non-Set/non-array/sparse input guards', () => {
  const onHitCounterSkill: SkillDef = {
    id: 'r151_6_test_on_hit_counter',
    name: 'Test On Hit Counter',
    description: 'Deals counter damage on hit.',
    element: 'fire',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 20,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 20 }],
  };

  const onEnterHpCostSkill: SkillDef = {
    id: 'r151_6_test_on_enter_recoil',
    name: 'Test On Enter Recoil',
    description: 'Pays hp_pct and damages enemy.',
    element: 'fire',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'damage',
    power: 20,
    cost: { type: 'hp_pct', amount: 1000 },
    effects: [{ kind: 'damage', power: 20 }],
  };

  const onBreakSkill: SkillDef = {
    id: 'r151_6_test_on_break',
    name: 'Test On Break',
    description: 'Deals bonus damage on shield break.',
    element: 'metal',
    trigger: 'on_break',
    target: 'enemy_active',
    effect: 'damage',
    power: 25,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 25 }],
  };

  const customPack: ContentPack = {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, onHitCounterSkill, onEnterHpCostSkill, onBreakSkill],
  };

  it('8. triggerUnitPassives and triggerHitAndBreakPassives guard null/undefined/non-Set onHitTriggeredUids without TypeError', () => {
    const owner = makeUnit({ uid: 'p_counter', atk: 18, skillIds: [onHitCounterSkill.id] });
    const enemy = makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 });

    for (const badSet of [null, undefined, {}, [], 'not_a_set']) {
      // Direct triggerUnitPassives(on_hit) with malformed onHitTriggeredUids (passives.ts:200)
      const directRes = triggerUnitPassives({
        state: makePassiveState({
          partyMembers: [owner],
          enemies: [enemy],
          onHitTriggeredUids: badSet as unknown as Set<string>,
        }),
        ownerSide: 'player',
        ownerIndex: 0,
        trigger: 'on_hit',
        primaryOpponentIndex: 0,
        depth: 0,
        content: customPack,
      });
      expect(directRes.damageDealt).toBeGreaterThan(0);
      expect(directRes.enemies[0]!.hp).toBe(80 - directRes.damageDealt);

      // triggerHitAndBreakPassives(damagedTargetIndices: [0, 0]) must not throw AND must still fire on_hit at most once
      const cascadeRes = triggerHitAndBreakPassives({
        state: makePassiveState({
          partyMembers: [owner],
          enemies: [enemy],
          onHitTriggeredUids: badSet as unknown as Set<string>,
        }),
        attackerSide: 'enemy',
        attackerIndex: 0,
        brokenTargetIndices: [],
        damagedTargetIndices: [0, 0],
        depth: 0,
        content: customPack,
      });
      expect(cascadeRes.damageDealt).toBe(directRes.damageDealt);
      expect(cascadeRes.enemies[0]!.hp).toBe(80 - directRes.damageDealt);
    }
  });

  it('9. triggerUnitPassives guards null/non-array events, null/NaN bossHpFloor, and non-Set triggeredOnceKeys on hp_pct recoil passives', () => {
    const recoilOwner = makeUnit({
      uid: 'e_recoil',
      hp: 80,
      maxHp: 80,
      atk: 16,
      skillIds: [onEnterHpCostSkill.id],
    });
    const playerTarget = makeUnit({ uid: 'p1', hp: 80, maxHp: 80, shield: 0 });

    for (const badEvents of [null, undefined, {}, 'events']) {
      const resNullFloor = triggerUnitPassives({
        state: makePassiveState({
          partyMembers: [playerTarget],
          enemies: [recoilOwner],
          events: badEvents as unknown as SimEvent[],
          bossHpFloor: null as unknown as PassiveExecutionState['bossHpFloor'],
          triggeredOnceKeys: null as unknown as Set<string>,
        }),
        ownerSide: 'enemy',
        ownerIndex: 0,
        trigger: 'on_enter',
        primaryOpponentIndex: 0,
        depth: 0,
        content: customPack,
      });
      expect(resNullFloor.enemies[0]!.hp).toBe(72); // 80 - floor(80 * 1000 / 10000) = 72
      expect(resNullFloor.damageTaken).toBeGreaterThan(0);
    }

    const resNanFloor = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [playerTarget],
        enemies: [recoilOwner],
        bossHpFloor: { uid: 'e_recoil', minHp: Number.NaN },
      }),
      ownerSide: 'enemy',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: customPack,
    });
    expect(Number.isInteger(resNanFloor.enemies[0]!.hp)).toBe(true);
    expect(resNanFloor.enemies[0]!.hp).toBe(72);
  });

  it('10. triggerUnitPassives and triggerHitAndBreakPassives fail closed on null params/state/arrays and skip sparse/invalid indices', () => {
    expect(() => triggerUnitPassives(null as unknown as TriggerPassiveParams)).not.toThrow();
    expect(() => triggerHitAndBreakPassives(null as unknown as HitAndBreakCascadeParams)).not.toThrow();

    const attackerWithBreak = makeUnit({
      uid: 'p_break',
      atk: 20,
      skillIds: [onBreakSkill.id],
      statuses: null as unknown as readonly StatusEffectState[],
    });
    const enemy = makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 });

    // Sparse / invalid brokenTargetIndices must NOT falsely fire on_break
    const sparseBroken = new Array<number>(5);
    sparseBroken[1] = null as unknown as number;
    sparseBroken[2] = -1;
    sparseBroken[3] = 1.5;
    sparseBroken[4] = Number.NaN;

    const noBreakRes = triggerHitAndBreakPassives({
      state: makePassiveState({
        partyMembers: [attackerWithBreak],
        enemies: [enemy],
      }),
      attackerSide: 'player',
      attackerIndex: 0,
      brokenTargetIndices: sparseBroken,
      damagedTargetIndices: sparseBroken,
      depth: 0,
      content: customPack,
    });
    expect(noBreakRes.damageDealt).toBe(0);
    expect(noBreakRes.enemies[0]!.hp).toBe(80);
  });
});

describe('[R151-6 R2] 02fc367f red-team hardening (4 P1 + 4 P2)', () => {
  const r2OnEnterSkill: SkillDef = {
    id: 'r151_6_r2_on_enter',
    name: 'R2 On Enter',
    description: 'Deals damage on enter.',
    element: 'water',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'damage',
    power: 20,
    cost: { type: 'hp_pct', amount: 1000 },
    effects: [{ kind: 'damage', power: 20 }],
  };

  const r2OnHitSkill: SkillDef = {
    id: 'r151_6_r2_on_hit',
    name: 'R2 On Hit',
    description: 'Counters on hit.',
    element: 'fire',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 15,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 15 }],
  };

  const r2Pack: ContentPack = {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, r2OnEnterSkill, r2OnHitSkill],
  };

  it('11. [P1-1] bounds 1e8 sparse arrays and prevents 200k-element splice stack overflow across effects & passives', () => {
    const startMs = Date.now();
    const sparseParty = new Array<CreatureInstance>(100_000_000);
    const sparseStatuses = new Array<StatusEffectState>(100_000_000);
    sparseStatuses[50_000_000] = { id: STATUS_PENDING_ECHO, stacks: 15, duration: 1 };
    const caster = makeUnit({ uid: 'p_sparse', atk: 20, statuses: sparseStatuses, skillIds: [r2OnEnterSkill.id] });
    sparseParty[0] = caster;

    const sparseEnemies = new Array<CreatureInstance>(100_000_000);
    const enemy = makeUnit({ uid: 'e_sparse', hp: 80, maxHp: 80, shield: 5 });
    sparseEnemies[0] = enemy;

    const sparseTargets = new Array<number>(100_000_000);
    sparseTargets[50_000_000] = 0;

    const sparseEffects = new Array<StructuredSkillParams['effects'][number]>(100_000_000);
    sparseEffects[50_000_000] = { kind: 'damage', power: 20 };

    // 11a. executeStructuredSkillEffects on 1e8 sparse arrays + 200k dense return from onImmediateBreakOrHit
    const hugeDenseEnemies = new Array<CreatureInstance>(200_000).fill(
      makeUnit({ uid: 'e_dense', hp: 50, maxHp: 50, shield: 0 }),
    );
    const execRes = executeStructuredSkillEffects(
      makeStructuredParams({
        partyMembers: sparseParty,
        enemies: sparseEnemies,
        targetIndices: sparseTargets,
        effects: sparseEffects,
        onImmediateBreakOrHit: (snap) => ({
          ...snap,
          enemies: hugeDenseEnemies,
        }),
      }),
    );
    expect(execRes.damageDealt).toBeGreaterThan(0);
    expect(execRes.enemies.length).toBeLessThanOrEqual(256);

    // 11b. dischargePendingEcho on 1e8 sparse party + 1e8 sparse statuses
    const echoRes = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: sparseParty,
      activeIndex: 0,
      enemies: sparseEnemies,
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(echoRes.discharged).toBe(true);
    expect(echoRes.damageDealt).toBe(10); // 15 echo - 5 shield
    expect(getStatusStacks(echoRes.partyMembers[0]!, STATUS_PENDING_ECHO)).toBe(0);

    // 11c. countDetonatedStacksForCost & resolveRowTargetIndices on 1e8 sparse arrays
    const sparseConsumed = new Array<DetonateConsumption>(100_000_000);
    sparseConsumed[50_000_000] = { from: 'self', statusId: STATUS_EMBER, consumed: 3 };
    expect(countDetonatedStacksForCost(sparseConsumed, 'self', STATUS_EMBER)).toBe(3);

    const sparseOpps = new Array<CreatureInstance>(100_000_000);
    sparseOpps[50_000_000] = makeUnit({ uid: 'e_far', hp: 40, row: 'back' });
    expect(resolveRowTargetIndices(sparseOpps, 'enemy_active', 'back')).toEqual([50_000_000]);

    // 11d. triggerUnitPassives with 1e8 sparse content.skills & skillIds
    const sparseSkills = new Array<SkillDef>(100_000_000);
    sparseSkills[50_000_000] = r2OnEnterSkill;
    const sparseSkillIds = new Array<string>(100_000_000);
    sparseSkillIds[50_000_000] = r2OnEnterSkill.id;
    const sparsePassiveOwner = makeUnit({ uid: 'p_sp_owner', atk: 20, skillIds: sparseSkillIds });
    const passRes = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [sparsePassiveOwner],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
      }),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: { ...CONTENT_PACK, skills: sparseSkills },
    });
    expect(passRes.damageDealt).toBeGreaterThan(0);

    // Must complete well under 1 second (no 1e8 scan!)
    expect(Date.now() - startMs).toBeLessThan(1500);
  });

  it('12. [P1-2] rejects fake Object.create(Set/Map.prototype) brand bypasses, normalizes corrupted Map values, and guards brokenEnemyUids', () => {
    const fakeSet = Object.create(Set.prototype) as Set<string>;
    const fakeMap = Object.create(Map.prototype) as Map<string, number>;

    // 12a. executeStructuredSkillEffects with fake Set/Map on advantage + shield break + hostility calm
    const resFake = executeStructuredSkillEffects(
      makeStructuredParams({
        skillElement: 'water',
        partyMembers: [makeUnit({ uid: 'p1', element: 'water', atk: 25 })],
        enemies: [makeUnit({ uid: 'e_fire', element: 'fire', hp: 80, maxHp: 80, shield: 5, hostility: 30 })],
        effects: [
          { kind: 'damage', power: 25 },
          { kind: 'calm_hostility', delta: -10 },
        ],
        triggeredOnceKeys: fakeSet,
        brokenEnemyUids: fakeSet,
        weaknessAttemptedUids: fakeSet,
        weaknessAttemptedTargetUids: fakeSet,
        enemyAdvantageHitsByUid: fakeMap,
        hostilityReliefByUid: fakeMap,
        directDamageOnceKeys: ['once_k1'],
        breakWeaknessEnemyStacks: 1,
        breakWeaknessSelfStacks: 1,
      }),
    );
    expect(resFake.enemyShieldBroken).toBe(true);
    expect(resFake.enemyAdvantageHits).toBe(1);

    // 12b. Non-numeric / Object.create(null) / NaN values inside genuine enemyAdvantageHitsByUid Map
    const dirtyAdvMap = new Map<string, number>();
    dirtyAdvMap.set('e_fire', Object.create(null) as unknown as number);
    dirtyAdvMap.set('e_nan', Number.NaN);
    const brokenUids = new Set<string>();
    executeStructuredSkillEffects(
      makeStructuredParams({
        skillElement: 'water',
        targetIndices: [0, 1],
        partyMembers: [makeUnit({ uid: 'p1', element: 'water', atk: 25 })],
        enemies: [
          makeUnit({ uid: 'e_fire', element: 'fire', hp: 80, maxHp: 80, shield: 0 }),
          makeUnit({ uid: 'e_nan', element: 'fire', hp: 80, maxHp: 80, shield: 0 }),
        ],
        effects: [{ kind: 'damage', power: 20 }],
        enemyAdvantageHitsByUid: dirtyAdvMap,
        brokenEnemyUids: brokenUids,
      }),
    );
    expect(dirtyAdvMap.get('e_fire')).toBe(1);
    expect(dirtyAdvMap.get('e_nan')).toBe(1);

    // 12c. Non-string target.uid must NOT be added to brokenEnemyUids
    executeStructuredSkillEffects(
      makeStructuredParams({
        partyMembers: [makeUnit({ uid: 'p1', atk: 25 })],
        enemies: [makeUnit({ uid: 123 as unknown as string, hp: 80, maxHp: 80, shield: 3 })],
        effects: [{ kind: 'strip_shield', power: 3 }],
        brokenEnemyUids: brokenUids,
      }),
    );
    expect(brokenUids.size).toBe(0);

    // 12d. dischargePendingEcho + triggerUnitPassives + triggerHitAndBreakPassives with fakeSet
    const echoSrc = addStatusStacks(makeUnit({ uid: 'p_echo' }), STATUS_PENDING_ECHO, 15, 1).updatedUnit;
    const echoRes = dischargePendingEcho({
      sourceSide: 'player',
      sourceIndex: 0,
      partyMembers: [echoSrc],
      activeIndex: 0,
      enemies: [makeUnit({ uid: 'e1', hp: 60, maxHp: 60, shield: 5 })],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
      brokenEnemyUids: fakeSet,
      weaknessAttemptedUids: fakeSet,
      weaknessAttemptedTargetUids: fakeSet,
      breakWeaknessEnemyStacks: 1,
      breakWeaknessSelfStacks: 1,
    });
    expect(echoRes.discharged).toBe(true);
    expect(echoRes.enemyShieldBroken).toBe(true);

    const onHitOwner = makeUnit({ uid: 'p_oh', atk: 18, skillIds: [r2OnHitSkill.id] });
    const pRes = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [onHitOwner],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
        onHitTriggeredUids: fakeSet,
        triggeredOnceKeys: fakeSet,
        brokenEnemyUids: fakeSet,
        enemyAdvantageHitsByUid: fakeMap,
        hostilityReliefByUid: fakeMap,
      }),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_hit',
      primaryOpponentIndex: 0,
      depth: 0,
      content: r2Pack,
    });
    expect(pRes.damageDealt).toBeGreaterThan(0);

    const cRes = triggerHitAndBreakPassives({
      state: makePassiveState({
        partyMembers: [onHitOwner],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
        onHitTriggeredUids: fakeSet,
      }),
      attackerSide: 'enemy',
      attackerIndex: 0,
      brokenTargetIndices: [],
      damagedTargetIndices: [0, 0],
      depth: 0,
      content: r2Pack,
    });
    expect(cRes.damageDealt).toBe(pRes.damageDealt);
  });

  it('13. [P1-3] sanitizes malformed statusBonusEntriesByStatusId and guards non-coercible numeric fields & NaN echoRatioDeltaBp', () => {
    const nullProtoObj = Object.create(null) as unknown as number;

    // 13a. Malformed statusBonusEntriesByStatusId values (null, non-iterable array-like, null entry, non-string onceKey)
    const badEntryMaps: readonly unknown[] = [
      { 'enemy:vulnerable': null },
      { 'enemy:vulnerable': { length: 3 } },
      { 'enemy:vulnerable': [null, undefined, { stacks: 2, onceKey: null }] },
      { 'enemy:vulnerable': [{ stacks: 1, onceKey: 123 }] },
    ];
    for (const badMap of badEntryMaps) {
      const res = executeStructuredSkillEffects(
        makeStructuredParams({
          effects: [
            {
              kind: 'apply_status',
              statusId: STATUS_VULNERABLE,
              stacks: nullProtoObj,
              target: 'target',
            },
          ],
          statusBonusEntriesByStatusId:
            badMap as unknown as StructuredSkillParams['statusBonusEntriesByStatusId'],
        }),
      );
      expect(getStatusStacks(res.enemies[0]!, STATUS_VULNERABLE)).toBe(1);
    }

    // 13b. echoRatioDeltaBp: NaN or Object.create(null) must NOT wipe baseEchoRatioBp: 5000
    for (const badDelta of [Number.NaN, nullProtoObj]) {
      const res = executeStructuredSkillEffects(
        makeStructuredParams({
          effects: [{ kind: 'damage', power: 30, echoRatioBp: 5000 }],
          echoRatioDeltaBp: badDelta,
          permanentOffenseBp: nullProtoObj,
          permanentDetonateOffenseBp: nullProtoObj,
          directDamageOnceEntries: [{ key: 'k_once', deltaBp: 1000 }],
          triggeredOnceKeys: new Set(['k_once']),
        }),
      );
      expect(res.damageDealt).toBeGreaterThan(0);
      expect(getStatusStacks(res.partyMembers[0]!, STATUS_PENDING_ECHO)).toBeGreaterThan(0);
    }
  });

  it('14. [P1-4] survives revoked Proxies & throwing getters across all 6 entry points and eliminates TOCTOU double-reads', () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    const revoked = rev.proxy;

    expect(() => resolveRowTargetIndices(revoked as unknown as readonly CreatureInstance[], 'enemy_all')).not.toThrow();
    expect(() => executeStructuredSkillEffects(revoked as unknown as StructuredSkillParams)).not.toThrow();
    expect(() => countDetonatedStacksForCost(revoked as unknown as readonly DetonateConsumption[], 'self', STATUS_EMBER)).not.toThrow();
    expect(() => dischargePendingEcho(revoked as unknown as EchoDischargeParams)).not.toThrow();
    expect(() => triggerUnitPassives(revoked as unknown as TriggerPassiveParams)).not.toThrow();
    expect(() => triggerHitAndBreakPassives(revoked as unknown as HitAndBreakCascadeParams)).not.toThrow();

    // 14a. TOCTOU flipping st.id getter in unit.statuses (passes check on read 1, returns Object.create(null) on read 2)
    let idReads = 0;
    const flippingStatus = {
      get id() {
        idReads += 1;
        return idReads === 1 ? STATUS_CORRODE : (Object.create(null) as unknown as string);
      },
      stacks: 2,
      duration: 0,
    } as unknown as StatusEffectState;

    const toctouEnemy = makeUnit({
      uid: 'e_toctou',
      hp: 80,
      maxHp: 80,
      shield: 0,
      statuses: [flippingStatus],
    });
    const toctouRes = executeStructuredSkillEffects(
      makeStructuredParams({
        enemies: [toctouEnemy],
        effects: [{ kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'target' }],
      }),
    );
    expect(getStatusStacks(toctouRes.enemies[0]!, STATUS_VULNERABLE)).toBe(1);
    expect(idReads).toBeLessThanOrEqual(1);

    // 14b. Single-read verification on params.activeIndex in dischargePendingEcho
    let activeIndexReads = 0;
    const echoBase = makeEchoParams();
    const echoParamsWithCounter = Object.create(null) as Record<string, unknown>;
    Object.assign(echoParamsWithCounter, echoBase);
    Object.defineProperty(echoParamsWithCounter, 'activeIndex', {
      enumerable: true,
      get() {
        activeIndexReads += 1;
        return 0;
      },
    });
    const singleReadEcho = dischargePendingEcho(
      echoParamsWithCounter as unknown as EchoDischargeParams,
    );
    expect(singleReadEcho.discharged).toBe(true);
    expect(activeIndexReads).toBe(1);

    // 14c. Single-read verification on state.bossHpFloor in triggerUnitPassives
    let bossFloorReads = 0;
    const recoilEnemy = makeUnit({
      uid: 'e_boss_rec',
      hp: 80,
      maxHp: 80,
      atk: 16,
      skillIds: [r2OnEnterSkill.id],
    });
    const stateBase = makePassiveState({
      partyMembers: [makeUnit({ uid: 'p1', hp: 80, maxHp: 80, shield: 0 })],
      enemies: [recoilEnemy],
    });
    const stateWithCounter = { ...stateBase } as Record<string, unknown>;
    Object.defineProperty(stateWithCounter, 'bossHpFloor', {
      enumerable: true,
      get() {
        bossFloorReads += 1;
        return { uid: 'e_boss_rec', minHp: 75 };
      },
    });
    const floorRes = triggerUnitPassives({
      state: stateWithCounter as unknown as PassiveExecutionState,
      ownerSide: 'enemy',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: r2Pack,
    });
    expect(floorRes.enemies[0]!.hp).toBe(75);
    expect(bossFloorReads).toBe(1);
  });

  it('15. [P2-1] triggerUnitPassives/triggerHitAndBreakPassives return fail-closed PassiveExecutionState on null and persist fallback Set/events', () => {
    const nullUnitRes = triggerUnitPassives(null as unknown as TriggerPassiveParams);
    expect(nullUnitRes).toBeDefined();
    expect(Array.isArray(nullUnitRes.partyMembers)).toBe(true);
    expect(Array.isArray(nullUnitRes.enemies)).toBe(true);
    expect(Array.isArray(nullUnitRes.events)).toBe(true);
    expect(nullUnitRes.onHitTriggeredUids).toBeInstanceOf(Set);

    const nullCascadeRes = triggerHitAndBreakPassives(null as unknown as HitAndBreakCascadeParams);
    expect(nullCascadeRes).toBeDefined();
    expect(Array.isArray(nullCascadeRes.partyMembers)).toBe(true);
    expect(Array.isArray(nullCascadeRes.enemies)).toBe(true);
    expect(Array.isArray(nullCascadeRes.events)).toBe(true);
    expect(nullCascadeRes.onHitTriggeredUids).toBeInstanceOf(Set);

    const owner = makeUnit({ uid: 'p_persist', atk: 18, skillIds: [r2OnHitSkill.id] });
    const persistRes = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [owner],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
        onHitTriggeredUids: null as unknown as Set<string>,
        events: null as unknown as SimEvent[],
      }),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_hit',
      primaryOpponentIndex: 0,
      depth: 0,
      content: r2Pack,
    });
    expect(persistRes.onHitTriggeredUids).toBeInstanceOf(Set);
    expect(persistRes.onHitTriggeredUids.has('p_persist')).toBe(true);
    expect(Array.isArray(persistRes.events)).toBe(true);
    expect(persistRes.events.length).toBeGreaterThan(0);
  });

  it('16. [P2-2] guards frozen / non-extensible events = Object.freeze([]) across effects and passives', () => {
    const frozenEvents = Object.freeze([]) as unknown as SimEvent[];

    const execRes = executeStructuredSkillEffects(
      makeStructuredParams({
        partyMembers: [makeUnit({ uid: 'p1', hp: 30, maxHp: 60, atk: 25 })],
        enemies: [makeUnit({ uid: 'e1', hp: 20, maxHp: 60, shield: 3 })],
        effects: [
          { kind: 'heal', power: 10 },
          { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'target' },
          { kind: 'strip_shield', power: 3 },
          { kind: 'damage', power: 30 },
        ],
        events: frozenEvents,
      }),
    );
    expect(execRes.partyMembers[0]!.hp).toBe(40);
    expect(execRes.enemies[0]!.hp).toBe(0);

    const echoRes = dischargePendingEcho(makeEchoParams({ events: frozenEvents }));
    expect(echoRes.discharged).toBe(true);
    expect(echoRes.damageTaken).toBe(15);

    const recoilOwner = makeUnit({ uid: 'p_rec', hp: 60, maxHp: 60, atk: 18, skillIds: [r2OnEnterSkill.id] });
    const passRes = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [recoilOwner],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
        events: frozenEvents,
      }),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: r2Pack,
    });
    expect(passRes.partyMembers[0]!.hp).toBe(54);
    expect(passRes.damageDealt).toBeGreaterThan(0);
    expect(Object.isExtensible(passRes.events)).toBe(true);
  });

  it('17. [P2-3] rejects prototype-key statusIds (__proto__/constructor/prototype) and normalizes -0 to +0', () => {
    for (const protoKey of ['__proto__', 'constructor', 'prototype']) {
      const evts: SimEvent[] = [];
      const res = executeStructuredSkillEffects(
        makeStructuredParams({
          effects: [
            { kind: 'apply_status', statusId: protoKey, stacks: 2, target: 'target' },
            { kind: 'detonate_status', statusId: protoKey, from: 'target', consumeAll: true, powerPerStack: 20 },
          ],
          events: evts,
        }),
      );
      expect(evts).toEqual([]);
      expect(res.damageDealt).toBe(0);
      expect(res.enemies[0]!.statuses).toEqual([]);
    }

    // -0 normalization in executeStructuredSkillEffects and dischargePendingEcho
    const negZeroExec = executeStructuredSkillEffects(
      makeStructuredParams({
        effects: [],
        damageDealt: -0,
        damageTaken: -0,
        creaturesLost: -0,
        enemyAdvantageHits: -0,
      }),
    );
    expect(Object.is(negZeroExec.damageDealt, 0)).toBe(true);
    expect(Object.is(negZeroExec.damageTaken, 0)).toBe(true);
    expect(Object.is(negZeroExec.creaturesLost, 0)).toBe(true);
    expect(Object.is(negZeroExec.enemyAdvantageHits, 0)).toBe(true);

    const negZeroEcho = dischargePendingEcho(
      makeEchoParams({
        partyMembers: [makeUnit({ uid: 'p_dead', hp: 0 })],
        damageDealt: -0,
        damageTaken: -0,
        creaturesLost: -0,
      }),
    );
    expect(Object.is(negZeroEcho.damageDealt, 0)).toBe(true);
    expect(Object.is(negZeroEcho.damageTaken, 0)).toBe(true);
    expect(Object.is(negZeroEcho.creaturesLost, 0)).toBe(true);
  });

  it('18. [P2-4] strips empty-id status entries cleanly and preserves exact array refs on dischargePendingEcho early exit', () => {
    const party = [makeUnit({ uid: 'p_dead', hp: 0 })] as const;
    const enemies = [
      addStatusStacks(makeUnit({ uid: 'e_echo' }), STATUS_PENDING_ECHO, 20, 1).updatedUnit,
    ] as const;
    const earlyRes = dischargePendingEcho({
      sourceSide: 'enemy',
      sourceIndex: 0,
      partyMembers: party,
      activeIndex: 0,
      enemies,
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(earlyRes.discharged).toBe(false);
    expect(earlyRes.partyMembers).toBe(party);
    expect(earlyRes.enemies).toBe(enemies);
    expect(getStatusStacks(earlyRes.enemies[0]!, STATUS_PENDING_ECHO)).toBe(20);

    // Empty-id status entry is stripped consistently on status mutation
    const dirtyUnit = makeUnit({
      uid: 'e_empty_id',
      hp: 80,
      maxHp: 80,
      statuses: [{ id: '', stacks: 5, duration: 0 }],
    });
    const cleanedRes = executeStructuredSkillEffects(
      makeStructuredParams({
        enemies: [dirtyUnit],
        effects: [{ kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'target' }],
      }),
    );
    expect(cleanedRes.enemies[0]!.statuses).toEqual([{ id: STATUS_VULNERABLE, stacks: 1, duration: 0 }]);
  });

  it('19. [P2-R2-1] guards throwing enumerable getters on unit spreads and applyEnemyHostilityDelta across effects & passives', () => {
    const makeThrowingUnit = (overrides: Partial<CreatureInstance> = {}): CreatureInstance => {
      const unit = makeUnit(overrides);
      Object.defineProperty(unit, 'hostileTrap', {
        enumerable: true,
        get() {
          throw new Error('throwing_enumerable_getter');
        },
      });
      return unit;
    };

    // 19a. effects.ts: shield (ally_all & self), heal, detonate_status (self & target shield), gain_charge, strip_shield, calm_hostility (player & enemy)
    const throwingCaster = makeThrowingUnit({
      uid: 'p_trap',
      hp: 30,
      maxHp: 60,
      shield: 5,
      charge: 1,
      maxCharge: 4,
      statuses: [{ id: STATUS_EMBER, stacks: 2, duration: 0 }],
    });
    const throwingEnemy = makeThrowingUnit({
      uid: 'e_trap',
      hp: 60,
      maxHp: 60,
      shield: 10,
      hostility: 30,
      statuses: [{ id: STATUS_CORRODE, stacks: 2, duration: 0 }],
    });

    expect(() =>
      executeStructuredSkillEffects(
        makeStructuredParams({
          skillTarget: 'ally_all',
          partyMembers: [throwingCaster],
          enemies: [throwingEnemy],
          effects: [
            { kind: 'shield', power: 10 },
            { kind: 'heal', power: 10 },
            { kind: 'gain_charge', amount: 1 },
            { kind: 'detonate_status', statusId: STATUS_EMBER, from: 'self', consumeAll: true, powerPerStack: 5, bonusEffect: 'shield' },
            { kind: 'detonate_status', statusId: STATUS_CORRODE, from: 'target', consumeAll: true, powerPerStack: 5, bonusEffect: 'shield' },
            { kind: 'strip_shield', power: 5 },
            { kind: 'calm_hostility', delta: -10 },
          ],
        }),
      ),
    ).not.toThrow();

    expect(() =>
      executeStructuredSkillEffects(
        makeStructuredParams({
          casterSide: 'enemy',
          skillTarget: 'enemy_active',
          partyMembers: [throwingCaster],
          enemies: [throwingEnemy],
          effects: [
            { kind: 'shield', power: 5 },
            { kind: 'calm_hostility', delta: -10 },
          ],
        }),
      ),
    ).not.toThrow();

    // 19b. passives.ts: charge cost, hp_pct cost, and explicit chargeGain on a unit with a throwing enumerable getter
    const chargeCostPassive: SkillDef = {
      id: 'r151_6_r3_charge_passive',
      name: 'R3 Charge Passive',
      description: 'Spends charge and grants chargeGain.',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 15,
      chargeGain: 1,
      cost: { type: 'charge', amount: 1 },
      effects: [{ kind: 'damage', power: 15 }],
    };
    const hpCostPassive: SkillDef = {
      id: 'r151_6_r3_hp_passive',
      name: 'R3 HP Passive',
      description: 'Spends hp_pct and grants chargeGain.',
      element: 'fire',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 15,
      chargeGain: 1,
      cost: { type: 'hp_pct', amount: 1000 },
      effects: [{ kind: 'damage', power: 15 }],
    };
    const r3Pack: ContentPack = {
      ...r2Pack,
      skills: [...r2Pack.skills, chargeCostPassive, hpCostPassive],
    };

    const throwingPassivePlayer = makeThrowingUnit({
      uid: 'p_trap_pass',
      hp: 60,
      maxHp: 60,
      charge: 2,
      maxCharge: 4,
      skillIds: [chargeCostPassive.id, hpCostPassive.id],
    });
    const throwingPassiveEnemy = makeThrowingUnit({
      uid: 'e_trap_pass',
      hp: 80,
      maxHp: 80,
      charge: 2,
      maxCharge: 4,
      skillIds: [chargeCostPassive.id],
    });

    expect(() =>
      triggerUnitPassives({
        state: makePassiveState({
          partyMembers: [throwingPassivePlayer],
          enemies: [makeUnit({ uid: 'e_ok', hp: 80, maxHp: 80, shield: 0 })],
        }),
        ownerSide: 'player',
        ownerIndex: 0,
        trigger: 'on_enter',
        primaryOpponentIndex: 0,
        depth: 0,
        content: r3Pack,
      }),
    ).not.toThrow();

    expect(() =>
      triggerUnitPassives({
        state: makePassiveState({
          partyMembers: [makeUnit({ uid: 'p_ok', hp: 80, maxHp: 80, shield: 0 })],
          enemies: [throwingPassiveEnemy],
        }),
        ownerSide: 'enemy',
        ownerIndex: 0,
        trigger: 'on_enter',
        primaryOpponentIndex: 0,
        depth: 0,
        content: r3Pack,
      }),
    ).not.toThrow();
  });

  it('20. [P2-R2-2] triggerHitAndBreakPassives reads partyMembers/enemies safely when state getters throw on subsequent reads', () => {
    const party = [makeUnit({ uid: 'p1', hp: 60, maxHp: 60, skillIds: [] })];
    const enemies = [makeUnit({ uid: 'e1', hp: 60, maxHp: 60, skillIds: [] })];

    let partyReads = 0;
    let enemyReads = 0;
    const hostileState = {
      activeIndex: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      activeFainted: false,
      events: [] as SimEvent[],
      onHitTriggeredUids: new Set<string>(),
      get partyMembers() {
        partyReads += 1;
        if (partyReads > 1) {
          throw new Error('second_party_read_boom');
        }
        return party;
      },
      get enemies() {
        enemyReads += 1;
        if (enemyReads > 1) {
          throw new Error('second_enemy_read_boom');
        }
        return enemies;
      },
    } as unknown as PassiveExecutionState;

    expect(() =>
      triggerHitAndBreakPassives({
        state: hostileState,
        attackerSide: 'player',
        attackerIndex: 0,
        brokenTargetIndices: [0],
        damagedTargetIndices: [0],
        depth: 0,
        content: r2Pack,
      }),
    ).not.toThrow();
  });
});
