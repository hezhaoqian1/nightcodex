import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import {
  dischargePendingEcho,
  executeStructuredSkillEffects,
  type StructuredSkillParams,
} from '../src/sim/battle/effects';
import {
  triggerUnitPassives,
  type PassiveExecutionState,
} from '../src/sim/battle/passives';
import {
  STATUS_CORRODE,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  addStatusStacks,
} from '../src/sim/battle/statuses';
import {
  WUXING_ADVANTAGE_BP,
  WUXING_DISADVANTAGE_BP,
  WUXING_NEUTRAL_BP,
  resolveWuXingRelation,
  wuxingMultiplierBp,
} from '../src/sim/battle/wuxing';
import {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  createInitialBossBattleState,
  evaluateBossChargeInterrupt,
} from '../src/sim/boss/mechanics';
import type { BossBattleState, BossChargeState } from '../src/sim/boss/types';
import type {
  ContentPack,
  CreatureInstance,
  Element,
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
    shield: 0,
    atk: 18,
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

function makeStructuredParams(
  overrides: Partial<StructuredSkillParams> = {},
): StructuredSkillParams {
  return {
    casterSide: 'enemy',
    casterIndex: 0,
    skillId: 'test_strike',
    skillElement: 'water',
    skillTarget: 'enemy_active',
    targetIndices: [0],
    effects: [{ kind: 'damage', power: 25 }],
    partyMembers: [makeUnit({ uid: 'p1', hp: 60, maxHp: 60, shield: 0 })],
    activeIndex: 0,
    enemies: [makeUnit({ uid: 'e1', hp: 60, maxHp: 60, atk: 20, shield: 0 })],
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    damageDealt: 0,
    damageTaken: 0,
    creaturesLost: 0,
    events: [],
    ...overrides,
  };
}

function makePassiveState(overrides: Partial<PassiveExecutionState> = {}): PassiveExecutionState {
  return {
    partyMembers: [makeUnit({ uid: 'p1', hp: 60, maxHp: 60, atk: 18 })],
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

function makeAbyssBoss(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return makeUnit({
    uid: 'enemy_boss_abyss',
    speciesId: 'corrode_abyss',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 90,
    maxHp: 100,
    shield: 0,
    atk: 18,
    def: 10,
    spd: 14,
    powerScaleBp: 6000,
    ...overrides,
  });
}

function makeReadyCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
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

describe('[R155-1][P0] Fractional-HP (0 < hp < 1) silent KO & float recoil leak (effects.ts + passives.ts)', () => {
  const onEnterHpCostSkill: SkillDef = {
    id: 'r155_1_on_enter_hp_cost',
    name: 'R155 Recoil Passive',
    description: 'Pays 10% maxHp on enter and deals damage.',
    element: 'fire',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'damage',
    power: 20,
    cost: { type: 'hp_pct', amount: 1000 },
    effects: [{ kind: 'damage', power: 20 }],
  };

  const testPack: ContentPack = {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, onEnterHpCostSkill],
  };

  it('1a. executeStructuredSkillEffects properly KOs unshielded 0 < hp < 1 active player with integer damage, creaturesLost, activeFainted, and unit_fainted', () => {
    const events: SimEvent[] = [];
    const res = executeStructuredSkillEffects(
      makeStructuredParams({
        casterSide: 'enemy',
        partyMembers: [makeUnit({ uid: 'p_frac', hp: 0.5, maxHp: 60, shield: 0 })],
        activeIndex: 0,
        enemies: [makeUnit({ uid: 'e1', hp: 60, maxHp: 60, atk: 20 })],
        events,
      }),
    );

    expect(res.partyMembers[0]!.hp).toBe(0);
    expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);
    expect(res.damageTaken).toBe(1);
    expect(Number.isSafeInteger(res.damageTaken)).toBe(true);
    expect(res.creaturesLost).toBe(1);
    expect(res.activeFainted).toBe(true);

    const attackEvents = events.filter(
      (e): e is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
        e.type === 'attack_resolved',
    );
    expect(attackEvents).toHaveLength(1);
    expect(attackEvents[0]!.damage).toBe(1);
    expect(Number.isSafeInteger(attackEvents[0]!.damage)).toBe(true);

    const faintEvents = events.filter(
      (e): e is Extract<SimEvent, { readonly type: 'unit_fainted' }> =>
        e.type === 'unit_fainted',
    );
    expect(faintEvents).toEqual([{ type: 'unit_fainted', uid: 'p_frac', side: 'player' }]);
  });

  it('1b. executeStructuredSkillEffects properly KOs unshielded 0 < hp < 1 enemy with integer damageDealt and unit_fainted', () => {
    const events: SimEvent[] = [];
    const res = executeStructuredSkillEffects(
      makeStructuredParams({
        casterSide: 'player',
        partyMembers: [makeUnit({ uid: 'p1', hp: 60, maxHp: 60, atk: 20 })],
        enemies: [makeUnit({ uid: 'e_frac', hp: 0.25, maxHp: 60, shield: 0 })],
        events,
      }),
    );

    expect(res.enemies[0]!.hp).toBe(0);
    expect(res.damageDealt).toBe(1);
    const faintEvents = events.filter(
      (e): e is Extract<SimEvent, { readonly type: 'unit_fainted' }> =>
        e.type === 'unit_fainted',
    );
    expect(faintEvents).toEqual([{ type: 'unit_fainted', uid: 'e_frac', side: 'enemy' }]);
  });

  it('1c. executeStructuredSkillEffects does NOT phantom-kill or leak float HP when shield absorbs 100% of damage on 0 < hp < 1 target', () => {
    const events: SimEvent[] = [];
    const res = executeStructuredSkillEffects(
      makeStructuredParams({
        casterSide: 'enemy',
        partyMembers: [makeUnit({ uid: 'p_shield_frac', hp: 0.5, maxHp: 60, shield: 500 })],
        activeIndex: 0,
        enemies: [makeUnit({ uid: 'e1', hp: 60, maxHp: 60, atk: 20 })],
        effects: [{ kind: 'damage', power: 20, pierceShield: false }],
        events,
      }),
    );

    expect(res.partyMembers[0]!.hp).toBe(1);
    expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);
    expect(res.damageTaken).toBe(0);
    expect(res.creaturesLost).toBe(0);
    expect(res.activeFainted).toBe(false);
    expect(events.filter((e) => e.type === 'unit_fainted')).toEqual([]);
  });

  it('1d. dischargePendingEcho handles unshielded and shielded 0 < hp < 1 targets without silent KO or float HP leak', () => {
    const echoEnemy = addStatusStacks(
      makeUnit({ uid: 'e_echo', hp: 60, maxHp: 60 }),
      STATUS_PENDING_ECHO,
      15,
      1,
    ).updatedUnit;

    // Unshielded 0.5 HP active player -> clean KO with integer damage=1, creaturesLost=1, activeFainted=true, unit_fainted
    const koEvents: SimEvent[] = [];
    const koRes = dischargePendingEcho({
      sourceSide: 'enemy',
      sourceIndex: 0,
      partyMembers: [makeUnit({ uid: 'p_echo_frac', hp: 0.5, maxHp: 60, shield: 0 })],
      activeIndex: 0,
      enemies: [echoEnemy],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: koEvents,
    });

    expect(koRes.discharged).toBe(true);
    expect(koRes.partyMembers[0]!.hp).toBe(0);
    expect(koRes.damageTaken).toBe(1);
    expect(koRes.creaturesLost).toBe(1);
    expect(koRes.activeFainted).toBe(true);
    expect(koEvents.filter((e) => e.type === 'unit_fainted')).toEqual([
      { type: 'unit_fainted', uid: 'p_echo_frac', side: 'player' },
    ]);

    // Shielded 0.5 HP active player (shield 50 > echo 15) -> survives at integer HP 1, NO phantom KO
    const shieldEvents: SimEvent[] = [];
    const shieldRes = dischargePendingEcho({
      sourceSide: 'enemy',
      sourceIndex: 0,
      partyMembers: [makeUnit({ uid: 'p_echo_sh', hp: 0.5, maxHp: 60, shield: 50 })],
      activeIndex: 0,
      enemies: [echoEnemy],
      enemyShieldBroken: false,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: shieldEvents,
    });

    expect(shieldRes.discharged).toBe(true);
    expect(shieldRes.partyMembers[0]!.hp).toBe(1);
    expect(Number.isSafeInteger(shieldRes.partyMembers[0]!.hp)).toBe(true);
    expect(shieldRes.partyMembers[0]!.shield).toBe(35);
    expect(shieldRes.damageTaken).toBe(0);
    expect(shieldRes.creaturesLost).toBe(0);
    expect(shieldRes.activeFainted).toBe(false);
    expect(shieldEvents.filter((e) => e.type === 'unit_fainted')).toEqual([]);
  });

  it('1e. executeStructuredSkillEffects heal lifts 0 < hp < 1 living unit cleanly to integer HP', () => {
    const events: SimEvent[] = [];
    const res = executeStructuredSkillEffects(
      makeStructuredParams({
        casterSide: 'player',
        skillTarget: 'self',
        targetIndices: [0],
        partyMembers: [makeUnit({ uid: 'p_heal_frac', hp: 0.5, maxHp: 60 })],
        enemies: [makeUnit({ uid: 'e1', hp: 60, maxHp: 60 })],
        effects: [{ kind: 'heal', power: 10 }],
        events,
      }),
    );

    expect(res.partyMembers[0]!.hp).toBe(11);
    expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);
    expect(events).toContainEqual({
      type: 'heal_resolved',
      actorUid: 'p_heal_frac',
      targetUid: 'p_heal_frac',
      amount: 10,
      resultingHp: 11,
    });
  });

  it('1f. passives.ts hp_pct cost floors fractional owner HP to integer (10.5 -> nextHp 9, NOT 9.5) and rejects unaffordable 1.5/0.5 HP', () => {
    const events: SimEvent[] = [];
    const owner = makeUnit({
      uid: 'p_recoil_frac',
      hp: 10.5,
      maxHp: 10,
      atk: 18,
      skillIds: [onEnterHpCostSkill.id],
    });

    const res = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [owner],
        enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
        events,
      }),
      ownerSide: 'player',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: testPack,
    });

    expect(res.partyMembers[0]!.hp).toBe(9);
    expect(Number.isSafeInteger(res.partyMembers[0]!.hp)).toBe(true);

    const recoilEvents = events.filter(
      (e): e is Extract<SimEvent, { readonly type: 'status_damage' }> =>
        e.type === 'status_damage' && e.statusId === 'ember_recoil',
    );
    expect(recoilEvents).toHaveLength(1);
    expect(recoilEvents[0]!.damage).toBe(1);
    expect(Number.isSafeInteger(recoilEvents[0]!.damage)).toBe(true);
    expect(recoilEvents[0]!.remainingHp).toBe(9);
    expect(Number.isSafeInteger(recoilEvents[0]!.remainingHp)).toBe(true);

    // Owner with hp: 10.5 and bossHpFloor minHp: 10 normalizes hp to integer 10 with 0 recoil
    const flooredEvents: SimEvent[] = [];
    const flooredEnemyOwner = makeUnit({
      uid: 'e_floor_frac',
      hp: 10.5,
      maxHp: 10,
      atk: 18,
      skillIds: [onEnterHpCostSkill.id],
    });
    const flooredRes = triggerUnitPassives({
      state: makePassiveState({
        partyMembers: [makeUnit({ uid: 'p1', hp: 80, maxHp: 80, shield: 0 })],
        enemies: [flooredEnemyOwner],
        bossHpFloor: { uid: 'e_floor_frac', minHp: 10 },
        events: flooredEvents,
      }),
      ownerSide: 'enemy',
      ownerIndex: 0,
      trigger: 'on_enter',
      primaryOpponentIndex: 0,
      depth: 0,
      content: testPack,
    });
    expect(flooredRes.enemies[0]!.hp).toBe(10);
    expect(Number.isSafeInteger(flooredRes.enemies[0]!.hp)).toBe(true);
    expect(flooredEvents.filter((e) => e.type === 'status_damage')).toEqual([]);

    // Owner with hp: 1.5 (floored living HP = 1) cannot afford hpCost = 1 (must not trigger for free!)
    for (const lowHp of [1.5, 0.5]) {
      const lowEvents: SimEvent[] = [];
      const lowOwner = makeUnit({
        uid: 'p_low_frac',
        hp: lowHp,
        maxHp: 10,
        atk: 18,
        skillIds: [onEnterHpCostSkill.id],
      });
      const lowRes = triggerUnitPassives({
        state: makePassiveState({
          partyMembers: [lowOwner],
          enemies: [makeUnit({ uid: 'e1', hp: 80, maxHp: 80, shield: 0 })],
          events: lowEvents,
        }),
        ownerSide: 'player',
        ownerIndex: 0,
        trigger: 'on_enter',
        primaryOpponentIndex: 0,
        depth: 0,
        content: testPack,
      });
      expect(lowRes.damageDealt).toBe(0);
      expect(lowEvents).toEqual([]);
    }
  });
});

describe('[R155-3][P1] boss/mechanics.ts safeSetStatusStacks TOCTOU double-read, duplicate statuses, float stacks & silent backlash abort', () => {
  it('2a. flipping id getter + float stacks on sibling status does NOT double-read, duplicate vulnerable, or leak float stacks', () => {
    let idReads = 0;
    const flippingSibling = {
      get id() {
        idReads += 1;
        return idReads === 1 ? STATUS_CORRODE : STATUS_VULNERABLE;
      },
      stacks: 2.7,
      duration: 1.8,
    } as unknown as StatusEffectState;

    const boss = makeAbyssBoss({
      hp: 90,
      maxHp: 100,
      statuses: [flippingSibling],
    });
    const bossState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
      charge: makeReadyCharge({ backlashVulnerable: 2, backlashWeakness: 1 }),
    };

    const res = evaluateBossChargeInterrupt({
      bossState,
      enemies: [boss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });

    expect(res.interrupted).toBe(true);
    expect(idReads).toBe(1);

    const updatedBoss = res.enemies[0]!;
    const vulnEntries = updatedBoss.statuses.filter((s) => s.id === STATUS_VULNERABLE);
    const corrodeEntries = updatedBoss.statuses.filter((s) => s.id === STATUS_CORRODE);

    expect(vulnEntries).toEqual([{ id: STATUS_VULNERABLE, stacks: 2, duration: 0 }]);
    expect(corrodeEntries).toEqual([{ id: STATUS_CORRODE, stacks: 2, duration: 1 }]);
    expect(updatedBoss.statuses).toHaveLength(2);
    // Materialized entries must be plain cloned objects, NOT the live getter object
    expect(updatedBoss.statuses[0]).not.toBe(flippingSibling);
    expect(Object.getOwnPropertyDescriptor(updatedBoss.statuses[0]!, 'id')?.get).toBeUndefined();
    for (const st of updatedBoss.statuses) {
      expect(Number.isSafeInteger(st.stacks)).toBe(true);
      expect(Number.isSafeInteger(st.duration)).toBe(true);
    }

    const intEvent = res.events.find(
      (e): e is Extract<typeof e, { readonly type: 'boss_charge_interrupted' }> =>
        e.type === 'boss_charge_interrupted',
    );
    expect(intEvent?.vulnerableApplied).toBe(2);
  });

  it('2b. sibling status whose id throws or returns Symbol on 2nd read (inside sort) NEVER silently aborts backlash vulnerable', () => {
    for (const secondReadMode of ['throw', 'symbol'] as const) {
      let reads = 0;
      const hostileSibling = {
        get id() {
          reads += 1;
          if (reads === 1) {
            return STATUS_CORRODE;
          }
          if (secondReadMode === 'throw') {
            throw new Error('boom_on_sort');
          }
          return Symbol('boom_symbol');
        },
        stacks: 3.9,
        duration: 0,
      } as unknown as StatusEffectState;

      const boss = makeAbyssBoss({
        hp: 90,
        maxHp: 100,
        statuses: [hostileSibling],
      });
      const bossState: BossBattleState = {
        ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
        charge: makeReadyCharge({ backlashVulnerable: 2 }),
      };

      const res = evaluateBossChargeInterrupt({
        bossState,
        enemies: [boss],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
      });

      expect(res.interrupted).toBe(true);
      expect(reads).toBe(1);
      const updatedBoss = res.enemies[0]!;
      expect(updatedBoss.statuses).toEqual([
        { id: STATUS_CORRODE, stacks: 3, duration: 0 },
        { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
      ]);
      const intEvent = res.events.find(
        (e): e is Extract<typeof e, { readonly type: 'boss_charge_interrupted' }> =>
          e.type === 'boss_charge_interrupted',
      );
      expect(intEvent?.vulnerableApplied).toBe(2);
    }
  });

  it('2c. sibling status whose id throws or returns Symbol on 1st read is dropped cleanly without aborting backlash', () => {
    const throwingFirst = {
      get id() {
        throw new Error('boom_first');
      },
      stacks: 2,
      duration: 0,
    } as unknown as StatusEffectState;
    const symbolFirst = {
      id: Symbol('sym_id'),
      stacks: 2,
      duration: 0,
    } as unknown as StatusEffectState;

    const boss = makeAbyssBoss({
      hp: 90,
      maxHp: 100,
      statuses: [throwingFirst, symbolFirst],
    });
    const bossState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
      charge: makeReadyCharge({ backlashVulnerable: 2 }),
    };

    const res = evaluateBossChargeInterrupt({
      bossState,
      enemies: [boss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });

    expect(res.interrupted).toBe(true);
    expect(res.enemies[0]!.statuses).toEqual([
      { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
    ]);
  });

  it('2d. deduplicates duplicate sibling statuses, floors float stacks, and strips unsafe/empty status IDs across interrupt and turn-end collapse', () => {
    const dirtyStatuses: readonly StatusEffectState[] = [
      { id: STATUS_CORRODE, stacks: 2.7, duration: 0 },
      { id: STATUS_CORRODE, stacks: 1.9, duration: 2.4 },
      { id: '__proto__', stacks: 4, duration: 0 },
      { id: 'constructor', stacks: 3, duration: 0 },
      { id: '', stacks: 2, duration: 0 },
    ];

    const boss = makeAbyssBoss({ hp: 90, maxHp: 100, statuses: dirtyStatuses });
    const bossState: BossBattleState = {
      ...createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!,
      charge: makeReadyCharge({ backlashVulnerable: 2 }),
    };

    const intRes = evaluateBossChargeInterrupt({
      bossState,
      enemies: [boss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(intRes.enemies[0]!.statuses).toEqual([
      { id: STATUS_CORRODE, stacks: 3, duration: 2 },
      { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
    ]);

    // Also test advanceBossTurnEnd dead-boss add collapse path calling safeSetStatusStacks
    const deadBoss = makeAbyssBoss({ hp: 0, maxHp: 100 });
    const addWithDirtyStatuses = makeUnit({
      uid: 'enemy_add_1',
      hp: 40,
      maxHp: 40,
      shield: 5,
      statuses: dirtyStatuses,
    });
    const turnEndRes = advanceBossTurnEnd({
      bossState: createInitialBossBattleState(3, 'enc_f3_boss_abyss', deadBoss)!,
      enemies: [deadBoss, addWithDirtyStatuses],
      battleTurn: 2,
    });
    expect(turnEndRes.enemies[1]!.statuses).toEqual([
      { id: STATUS_CORRODE, stacks: 3, duration: 2 },
      { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
    ]);

    // Also test applyBossPhaseTransitionIfNeeded cleanse + preserveVulnerableStacks with hostile sibling
    let phaseReads = 0;
    const phaseHostileSibling = {
      get id() {
        phaseReads += 1;
        if (phaseReads === 1) {
          return 'ember';
        }
        throw new Error('boom_phase_cleanse_sort');
      },
      stacks: 2.9,
      duration: 1.4,
    } as unknown as StatusEffectState;
    const phaseBoss = makeAbyssBoss({
      hp: 50,
      maxHp: 100,
      statuses: [phaseHostileSibling, { id: STATUS_CORRODE, stacks: 3.5, duration: 0 }],
    });
    const phaseRes = applyBossPhaseTransitionIfNeeded({
      bossState: createInitialBossBattleState(3, 'enc_f3_boss_abyss', phaseBoss)!,
      enemies: [phaseBoss],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x1553,
      preserveVulnerableStacks: 2,
    });
    expect(phaseRes.transitioned).toBe(true);
    expect(phaseReads).toBe(1);
    expect(phaseRes.enemies[0]!.statuses).toEqual([
      { id: 'ember', stacks: 2, duration: 1 },
      { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
    ]);
  });
});

describe('[R155-4][P1] Invalid / undefined / prototype elements in wuxing.ts & damage.ts', () => {
  it('3a. resolveWuXingRelation returns neutral with 0 throws for undefined, null, unknown, prototype-key, Symbol, and null-proto inputs', () => {
    const invalidPairs: ReadonlyArray<readonly [unknown, unknown]> = [
      [undefined, undefined],
      ['bogus', undefined],
      [undefined, 'bogus'],
      ['bogus', 'bogus'],
      [null, undefined],
      [undefined, null],
      [null, null],
      ['neutral', 'fire'],
      ['fire', 'neutral'],
      ['neutral', 'neutral'],
      ['toString', Object.prototype.toString],
      [Object.prototype.toString, 'toString'],
      ['__proto__', Object.prototype],
      ['constructor', Object],
      ['valueOf', Object.prototype.valueOf],
      ['hasOwnProperty', Object.prototype.hasOwnProperty],
      [Symbol('fire'), 'metal'],
      ['fire', Symbol('metal')],
      [Symbol('a'), Symbol('a')],
      [Object.create(null), 'fire'],
      ['fire', Object.create(null)],
      [Object.create(null), Object.create(null)],
      [{ toString() { throw new Error('boom'); } }, 'fire'],
      ['fire', { toString() { throw new Error('boom'); } }],
    ];

    for (const [atk, def] of invalidPairs) {
      let rel: ReturnType<typeof resolveWuXingRelation> | undefined;
      expect(() => {
        rel = resolveWuXingRelation(atk as Element, def as Element);
      }).not.toThrow();
      expect(rel).toBe('neutral');
      expect(wuxingMultiplierBp(rel!)).toBe(WUXING_NEUTRAL_BP);
    }

    // Valid 5-element WuXing cycle remains intact
    const cycle: readonly (readonly [Element, Element])[] = [
      ['metal', 'wood'],
      ['wood', 'earth'],
      ['earth', 'water'],
      ['water', 'fire'],
      ['fire', 'metal'],
    ];
    for (const [strong, weak] of cycle) {
      expect(resolveWuXingRelation(strong, weak)).toBe('advantage');
      expect(wuxingMultiplierBp(resolveWuXingRelation(strong, weak))).toBe(WUXING_ADVANTAGE_BP);
      expect(resolveWuXingRelation(weak, strong)).toBe('disadvantage');
      expect(wuxingMultiplierBp(resolveWuXingRelation(weak, strong))).toBe(WUXING_DISADVANTAGE_BP);
      expect(resolveWuXingRelation(strong, strong)).toBe('neutral');
    }
  });

  it('3b. computeIntegerSkillDamage treats invalid/undefined/prototype/Symbol/null-proto elements as neutral (10000 bp) with 0 throws', () => {
    const neutralBaseline = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      attackElement: 'water',
      defenderDef: 10,
      defenderElement: 'water',
      defenderRow: 'front',
    });
    expect(neutralBaseline.relation).toBe('neutral');

    const advantageBaseline = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      attackElement: 'water',
      defenderDef: 10,
      defenderElement: 'fire',
      defenderRow: 'front',
    });
    expect(advantageBaseline.relation).toBe('advantage');
    expect(advantageBaseline.totalDamage).toBeGreaterThan(neutralBaseline.totalDamage);

    const invalidPairs: ReadonlyArray<readonly [unknown, unknown]> = [
      [undefined, undefined],
      ['bogus', undefined],
      [undefined, 'bogus'],
      ['toString', Object.prototype.toString],
      ['__proto__', Object.prototype],
      ['constructor', Object],
      [Symbol('x'), 'fire'],
      [Object.create(null), 'fire'],
    ];

    for (const [atkEl, defEl] of invalidPairs) {
      const calc = computeIntegerSkillDamage({
        attackerAtk: 20,
        skillPower: 100,
        basePower: 30,
        attackElement: atkEl as Element,
        defenderDef: 10,
        defenderElement: defEl as Element,
        defenderRow: 'front',
      });
      expect(calc.relation).toBe('neutral');
      expect(calc.totalDamage).toBe(neutralBaseline.totalDamage);
    }

    // Null params fail closed without throwing
    expect(() => computeIntegerSkillDamage(null as unknown as Parameters<typeof computeIntegerSkillDamage>[0])).not.toThrow();
    expect(computeIntegerSkillDamage(null as unknown as Parameters<typeof computeIntegerSkillDamage>[0])).toEqual({
      relation: 'neutral',
      totalDamage: 1,
    });
  });

  it('3c. executeStructuredSkillEffects does NOT award advantage damage or enemyAdvantageHits for invalid/undefined elements', () => {
    const validNeutralEvents: SimEvent[] = [];
    const validNeutralRes = executeStructuredSkillEffects(
      makeStructuredParams({
        casterSide: 'player',
        skillElement: 'water',
        partyMembers: [makeUnit({ uid: 'p1', element: 'water', atk: 20 })],
        enemies: [makeUnit({ uid: 'e1', element: 'water', hp: 80, maxHp: 80, def: 10 })],
        effects: [{ kind: 'damage', power: 30 }],
        events: validNeutralEvents,
      }),
    );

    const bogusEvents: SimEvent[] = [];
    const advByUid = new Map<string, number>();
    const bogusRes = executeStructuredSkillEffects(
      makeStructuredParams({
        casterSide: 'player',
        skillElement: 'bogus' as unknown as Element,
        partyMembers: [makeUnit({ uid: 'p1', element: 'bogus' as unknown as Element, atk: 20 })],
        enemies: [makeUnit({ uid: 'e_undef', element: undefined as unknown as Element, hp: 80, maxHp: 80, def: 10 })],
        effects: [{ kind: 'damage', power: 30 }],
        enemyAdvantageHitsByUid: advByUid,
        events: bogusEvents,
      }),
    );

    expect(bogusRes.damageDealt).toBe(validNeutralRes.damageDealt);
    expect(bogusRes.enemyAdvantageHits).toBe(0);
    expect(advByUid.size).toBe(0);
    const atkEvt = bogusEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
        e.type === 'attack_resolved',
    );
    expect(atkEvt?.relation).toBe('neutral');
  });

  it('3d. [R2 P1-1] computeIntegerSkillDamage fails closed on revoked Proxy params, throwing getters, mid-call revocation, and enforces single-read TOCTOU', () => {
    // 1. Revoked Proxy params fail closed with 0 throws
    const { proxy: revokedParams, revoke } = Proxy.revocable(
      {
        attackerAtk: 20,
        skillPower: 100,
        basePower: 30,
        attackElement: 'water' as Element,
        defenderDef: 10,
        defenderElement: 'fire' as Element,
        defenderRow: 'front' as const,
      },
      {},
    );
    revoke();
    expect(() =>
      computeIntegerSkillDamage(revokedParams as Parameters<typeof computeIntegerSkillDamage>[0]),
    ).not.toThrow();
    expect(
      computeIntegerSkillDamage(revokedParams as Parameters<typeof computeIntegerSkillDamage>[0]),
    ).toEqual({
      relation: 'neutral',
      totalDamage: 1,
    });

    // 2. Non-object / array params fail closed
    for (const bad of [null, undefined, 0, 'bad', true, []]) {
      expect(
        computeIntegerSkillDamage(bad as unknown as Parameters<typeof computeIntegerSkillDamage>[0]),
      ).toEqual({
        relation: 'neutral',
        totalDamage: 1,
      });
    }

    // 3. Throwing attackerAtk, attackElement, defenderElement getters fail closed without throwing
    const throwingAtkParams = {
      get attackerAtk() {
        throw new Error('boom_atk');
      },
      skillPower: 100,
      basePower: 30,
      attackElement: 'water' as Element,
      defenderDef: 10,
      defenderElement: 'fire' as Element,
      defenderRow: 'front' as const,
    } as unknown as Parameters<typeof computeIntegerSkillDamage>[0];
    let atkThrowRes: ReturnType<typeof computeIntegerSkillDamage> | undefined;
    expect(() => {
      atkThrowRes = computeIntegerSkillDamage(throwingAtkParams);
    }).not.toThrow();
    expect(atkThrowRes!.relation).toBe('advantage');
    expect(Number.isSafeInteger(atkThrowRes!.totalDamage)).toBe(true);
    expect(atkThrowRes!.totalDamage).toBeGreaterThanOrEqual(1);

    const throwingAtkElParams = {
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      get attackElement() {
        throw new Error('boom_el');
      },
      defenderDef: 10,
      defenderElement: 'fire' as Element,
      defenderRow: 'front' as const,
    } as unknown as Parameters<typeof computeIntegerSkillDamage>[0];
    let elThrowRes: ReturnType<typeof computeIntegerSkillDamage> | undefined;
    expect(() => {
      elThrowRes = computeIntegerSkillDamage(throwingAtkElParams);
    }).not.toThrow();
    expect(elThrowRes!.relation).toBe('neutral');
    expect(Number.isSafeInteger(elThrowRes!.totalDamage)).toBe(true);
    expect(elThrowRes!.totalDamage).toBeGreaterThanOrEqual(1);

    const throwingDefElParams = {
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      attackElement: 'water' as Element,
      defenderDef: 10,
      get defenderElement() {
        throw new Error('boom_def_el');
      },
      defenderRow: 'front' as const,
    } as unknown as Parameters<typeof computeIntegerSkillDamage>[0];
    let defElThrowRes: ReturnType<typeof computeIntegerSkillDamage> | undefined;
    expect(() => {
      defElThrowRes = computeIntegerSkillDamage(throwingDefElParams);
    }).not.toThrow();
    expect(defElThrowRes!.relation).toBe('neutral');
    expect(Number.isSafeInteger(defElThrowRes!.totalDamage)).toBe(true);
    expect(defElThrowRes!.totalDamage).toBeGreaterThanOrEqual(1);

    // 4. Mid-call self-revoking Proxy fails closed without throwing
    let selfRevoke: (() => void) | undefined;
    const midRevoke = Proxy.revocable(
      {
        attackerAtk: 20,
        skillPower: 100,
        basePower: 30,
        attackElement: 'water' as Element,
        defenderDef: 10,
        defenderElement: 'fire' as Element,
        defenderRow: 'front' as const,
      },
      {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver);
          if (prop === 'attackerAtk' && selfRevoke !== undefined) {
            selfRevoke();
          }
          return val;
        },
      },
    );
    selfRevoke = midRevoke.revoke;
    let midRes: ReturnType<typeof computeIntegerSkillDamage> | undefined;
    expect(() => {
      midRes = computeIntegerSkillDamage(
        midRevoke.proxy as Parameters<typeof computeIntegerSkillDamage>[0],
      );
    }).not.toThrow();
    expect(midRes!.relation).toBe('neutral');
    expect(Number.isSafeInteger(midRes!.totalDamage)).toBe(true);
    expect(midRes!.totalDamage).toBeGreaterThanOrEqual(1);

    // 5. Flipping attackElement / defenderElement / attackerHp getters are read strictly ONCE (TOCTOU)
    let atkElReads = 0;
    let defElReads = 0;
    let hpReads = 0;
    const flippingParams = {
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      get attackElement(): Element {
        atkElReads += 1;
        return atkElReads === 1 ? 'water' : 'fire';
      },
      defenderDef: 10,
      get defenderElement(): Element {
        defElReads += 1;
        return defElReads === 1 ? 'fire' : 'wood';
      },
      defenderRow: 'front' as const,
      attackerClan: 'ember' as const,
      attackerMaxHp: 100,
      get attackerHp(): number {
        hpReads += 1;
        return hpReads === 1 ? 10 : 100;
      },
      attackerEmberStacks: 2,
    };
    const flipRes = computeIntegerSkillDamage(flippingParams);
    const expectedRes = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      attackElement: 'water',
      defenderDef: 10,
      defenderElement: 'fire',
      defenderRow: 'front',
      attackerClan: 'ember',
      attackerMaxHp: 100,
      attackerHp: 10,
      attackerEmberStacks: 2,
    });
    expect(atkElReads).toBe(1);
    expect(defElReads).toBe(1);
    expect(hpReads).toBe(1);
    expect(flipRes).toEqual(expectedRes);

    // 6. Throwing later getter (offenseBp) does NOT re-read earlier flipping getters or re-throw
    let partialAtkElReads = 0;
    let partialDefElReads = 0;
    let partialThrowReads = 0;
    const partialThrowParams = {
      attackerAtk: 20,
      skillPower: 100,
      basePower: 30,
      get attackElement(): Element {
        partialAtkElReads += 1;
        return partialAtkElReads === 1 ? 'water' : 'fire';
      },
      defenderDef: 10,
      get defenderElement(): Element {
        partialDefElReads += 1;
        return partialDefElReads === 1 ? 'fire' : 'wood';
      },
      defenderRow: 'front' as const,
      get offenseBp(): number {
        partialThrowReads += 1;
        throw new Error('boom_offense');
      },
    };
    const partialRes = computeIntegerSkillDamage(partialThrowParams);
    expect(partialAtkElReads).toBe(1);
    expect(partialDefElReads).toBe(1);
    expect(partialThrowReads).toBe(1);
    expect(partialRes.relation).toBe('advantage');
    expect(partialRes.totalDamage).toBeGreaterThanOrEqual(1);
  });
});
