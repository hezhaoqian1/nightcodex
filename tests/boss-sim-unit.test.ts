import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createEnemyCreatureFromSlot } from '../src/sim/battle/combat';
import {
  BP_UNIT,
  computeIntegerSkillDamage,
} from '../src/sim/battle/damage';
import {
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_ECHO,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  STATUS_SEAL,
  STATUS_VULNERABLE,
  STATUS_WEAKNESS,
  addStatusStacks,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import { BACK_ROW_DAMAGE_BP, FRONT_ROW_DAMAGE_BP } from '../src/sim/battle/wuxing';
import {
  BOSS_ARCHETYPE_REGISTRY,
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  clampBossHpToNextThreshold,
  clearBossChargeIfDefeated,
  createInitialBossBattleState,
  evaluateBossChargeInterrupt,
  getBossHpFloor,
  getNextBossPhaseThresholdHp,
  isBossPhaseLockedForPact,
  isBossReleasingUltimateThisTurn,
  resolveBossArchetype,
  resolveBossUltimateExecution,
  type BossBattleState,
  type BossChargeState,
} from '../src/sim/boss/index';
import { stateHash } from '../src/sim/hash';
import { createRngCursor, createRngState } from '../src/sim/rng';
import type { CreatureInstance, FloorEncounterEnemySlot } from '../src/sim/types';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function assertAllNumbersAreSafeIntegers(value: unknown, pathLabel = 'root'): void {
  if (typeof value === 'number') {
    expect(Number.isSafeInteger(value), `${pathLabel} must be safe int, got ${String(value)}`).toBe(true);
    expect(Object.is(value, -0), `${pathLabel} must not be -0`).toBe(false);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllNumbersAreSafeIntegers(value[i], `${pathLabel}[${String(i)}]`);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assertAllNumbersAreSafeIntegers(v, `${pathLabel}.${k}`);
    }
  }
}

function assertNoCjkStrings(value: unknown, pathLabel = 'root'): void {
  if (typeof value === 'string') {
    expect(/[\u3400-\u9fff]/.test(value), `${pathLabel} must not contain CJK prose: ${value}`).toBe(false);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoCjkStrings(value[i], `${pathLabel}[${String(i)}]`);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assertNoCjkStrings(v, `${pathLabel}.${k}`);
    }
  }
}

function createF3AbyssEncounterEnemies(): readonly CreatureInstance[] {
  const f3Entry = CONTENT_PACK.encounters.find((enc) => enc.encounterId === 'enc_f3_boss_abyss');
  expect(f3Entry?.enemySlots).toHaveLength(2);
  const slots = f3Entry!.enemySlots!;
  return [
    createEnemyCreatureFromSlot(slots[0] as FloorEncounterEnemySlot, 3, 0x10000001, CONTENT_PACK),
    createEnemyCreatureFromSlot(slots[1] as FloorEncounterEnemySlot, 3, 0x10000002, CONTENT_PACK),
  ];
}

function createF3KilnEncounterEnemies(): readonly CreatureInstance[] {
  const f3Entry = CONTENT_PACK.encounters.find((enc) => enc.encounterId === 'enc_f3_boss_kiln');
  expect(f3Entry?.enemySlots).toHaveLength(2);
  const slots = f3Entry!.enemySlots!;
  return [
    createEnemyCreatureFromSlot(slots[0] as FloorEncounterEnemySlot, 3, 0x20000001, CONTENT_PACK),
    createEnemyCreatureFromSlot(slots[1] as FloorEncounterEnemySlot, 3, 0x20000002, CONTENT_PACK),
  ];
}

function createF3FumeEncounterEnemies(): readonly CreatureInstance[] {
  const f3Entry = CONTENT_PACK.encounters.find((enc) => enc.encounterId === 'enc_f3_boss_fume');
  expect(f3Entry?.enemySlots).toHaveLength(2);
  const slots = f3Entry!.enemySlots!;
  return [
    createEnemyCreatureFromSlot(slots[0] as FloorEncounterEnemySlot, 3, 0x30000001, CONTENT_PACK),
    createEnemyCreatureFromSlot(slots[1] as FloorEncounterEnemySlot, 3, 0x30000002, CONTENT_PACK),
  ];
}

function createF5WardenBrazierEncounterEnemies(): readonly CreatureInstance[] {
  const f5Entry = CONTENT_PACK.encounters.find(
    (enc) => enc.encounterId === 'enc_f5_elite_warden_brazier',
  );
  expect(f5Entry?.enemySlots).toHaveLength(2);
  const slots = f5Entry!.enemySlots!;
  return [
    createEnemyCreatureFromSlot(slots[0] as FloorEncounterEnemySlot, 5, 0x40000001, CONTENT_PACK),
    createEnemyCreatureFromSlot(slots[1] as FloorEncounterEnemySlot, 5, 0x40000002, CONTENT_PACK),
  ];
}

function createF5AbyssFumeEncounterEnemies(): readonly CreatureInstance[] {
  const f5Entry = CONTENT_PACK.encounters.find(
    (enc) => enc.encounterId === 'enc_f5_elite_abyss_fume',
  );
  expect(f5Entry?.enemySlots).toHaveLength(2);
  const slots = f5Entry!.enemySlots!;
  return [
    createEnemyCreatureFromSlot(slots[0] as FloorEncounterEnemySlot, 5, 0x50000001, CONTENT_PACK),
    createEnemyCreatureFromSlot(slots[1] as FloorEncounterEnemySlot, 5, 0x50000002, CONTENT_PACK),
  ];
}

function createPartyMemberFromPack(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((item) => item.id === speciesId);
  expect(sp, `species ${speciesId} must exist in CONTENT_PACK`).toBeDefined();
  return {
    uid,
    speciesId: sp!.id,
    element: sp!.element,
    clan: sp!.clan,
    row,
    level: 3,
    hp: sp!.baseStats.maxHp,
    maxHp: sp!.baseStats.maxHp,
    shield: sp!.startingShield ?? 0,
    atk: sp!.baseStats.atk,
    def: sp!.baseStats.def,
    spd: sp!.baseStats.spd,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: sp!.baseHostility,
    skillIds: [...sp!.skillIds],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

describe('sim/boss: registry & f3_abyss initialization', () => {
  it('initializes f3_abyss cleanly with zero stat mutation and rejects wrong floors, unregistered bosses, and invalid UIDs', () => {
    expect(BOSS_ARCHETYPE_REGISTRY.f3_abyss).toBeDefined();
    const [lead, partner] = createF3AbyssEncounterEnemies();
    expect(partner).toBeDefined();
    expect(lead).toMatchObject({
      speciesId: 'corrode_abyss',
      maxHp: 59,
      atk: 11,
      def: 6,
      spd: 15,
      shield: 11,
      powerScaleBp: 5900,
    });

    const frozenLead = deepFreeze(lead!);
    const leadHashBefore = stateHash(frozenLead);
    const byEncounterId = createInitialBossBattleState(3, 'enc_f3_boss_abyss', frozenLead);
    expect(byEncounterId).toEqual({
      archetypeId: 'f3_abyss',
      bossUid: frozenLead.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });
    expect(stateHash(frozenLead)).toBe(leadHashBefore);
    expect(createInitialBossBattleState(3, 'enc_f3_node_boss_0', frozenLead)).toEqual(byEncounterId);

    // Rejects wrong/unsafe floors, unregistered species, and save-invalid UIDs.
    expect(createInitialBossBattleState(5, 'enc_f5_elite_abyss_fume', frozenLead)).toBeUndefined();
    expect(createInitialBossBattleState(1, 'enc_f3_boss_abyss', frozenLead)).toBeUndefined();
    expect(createInitialBossBattleState(0, 'enc_f3_boss_abyss', frozenLead)).toBeUndefined();
    expect(createInitialBossBattleState(3.5, 'enc_f3_boss_abyss', frozenLead)).toBeUndefined();
    expect(createInitialBossBattleState(Number.NaN, 'enc_f3_boss_abyss', frozenLead)).toBeUndefined();
    expect(resolveBossArchetype(Number.MAX_SAFE_INTEGER + 2, 'enc_f3_boss_abyss', 'corrode_abyss')).toBeUndefined();
    expect(resolveBossArchetype(5, 'enc_f5_elite_warden_brazier', 'ember_brazier')?.archetypeId).toBe('f5_warden_brazier');
    expect(resolveBossArchetype(4, 'enc_f5_elite_warden_brazier', 'ember_brazier')).toBeUndefined();
    expect(resolveBossArchetype(5, 'enc_f5_elite_abyss_fume', 'corrode_fume')?.archetypeId).toBe('f5_abyss_fume');
    expect(resolveBossArchetype(4, 'enc_f5_elite_abyss_fume', 'corrode_fume')).toBeUndefined();
    expect(resolveBossArchetype(5, 'enc_f5_elite_abyss_fume', 'corrode_abyss')).toBeUndefined();
    expect(resolveBossArchetype(3, 'enc_f3_boss_fume', 'corrode_fume')?.archetypeId).toBe('f3_fume');
    expect(createInitialBossBattleState(3, 'enc_f3_boss_abyss', undefined)).toBeUndefined();
    expect(createInitialBossBattleState(3, 'synth', { ...frozenLead, speciesId: 'synth_boss' })).toBeUndefined();
    expect(createInitialBossBattleState(3, 'enc_f3_boss_abyss', { ...frozenLead, uid: ' enemy_padded ' })).toBeUndefined();
    expect(createInitialBossBattleState(3, 'enc_f3_boss_abyss', { ...frozenLead, uid: '__proto__' })).toBeUndefined();
    expect(createInitialBossBattleState(3, 'enc_f3_boss_abyss', { ...frozenLead, uid: 'a'.repeat(65) })).toBeUndefined();
  });
});

describe('sim/boss: charge cadence, refresh-capped shields, interrupts & ultimate execution', () => {
  it('refreshes Phase 1 charge shield to 24 (no snowballing), follows 3-turn cadence, guards firstChargeTurn, and clears dead/expired charges', () => {
    const enemies = deepFreeze(createF3AbyssEncounterEnemies());
    const boss = enemies[0]!;
    const partner = enemies[1]!;
    const init = deepFreeze(createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!);

    // Turn 1 end refreshes 11 -> 46 (shieldGained: 35) with 2-turn telegraph (remainingTurns: 2 -> ticks to 1 at Turn 2 end).
    const t1 = advanceBossTurnEnd({ bossState: init, enemies, battleTurn: 1 });
    expect(t1.enemies[0]!.shield).toBe(46);
    expect(isBossReleasingUltimateThisTurn(t1.bossState, t1.enemies)).toBe(false);
    expect(t1.bossState.charge).toEqual({
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 150,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyWeakness: 1,
    });
    expect(t1.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'abyss_deluge',
        element: 'water',
        remainingTurns: 2,
        shieldGained: 35,
        interruptKinds: ['shield_break'],
      },
    ]);
    const t1Ticked = advanceBossTurnEnd({ bossState: t1.bossState, enemies: t1.enemies, battleTurn: 2 });
    expect(t1Ticked.bossState.charge?.remainingTurns).toBe(1);
    expect(isBossReleasingUltimateThisTurn(t1Ticked.bossState, t1Ticked.enemies)).toBe(true);

    const t1FromZero = advanceBossTurnEnd({
      bossState: init,
      enemies: [{ ...boss, shield: 0 }, partner],
      battleTurn: 1,
    });
    expect(t1FromZero.enemies[0]!.shield).toBe(46);
    expect(t1FromZero.enemies[0]!.shield - 30).toBeGreaterThan(0);
    expect(t1FromZero.enemies[0]!.shield - 46).toBeLessThanOrEqual(0);

    // Every-3-turn cadence: even if previous 46 shield remained unbroken, Turn 4 refresh stays capped at 46 (shieldGained: 0)!
    const cleared: BossBattleState = { ...t1.bossState, charge: null, turnsSinceCharge: 0 };
    const t2End = advanceBossTurnEnd({ bossState: cleared, enemies: t1.enemies, battleTurn: 2 });
    const t3End = advanceBossTurnEnd({ bossState: t2End.bossState, enemies: t2End.enemies, battleTurn: 3 });
    expect(t2End.bossState.turnsSinceCharge).toBe(1);
    expect(t3End.bossState.turnsSinceCharge).toBe(2);
    const t4End = advanceBossTurnEnd({ bossState: t3End.bossState, enemies: t3End.enemies, battleTurn: 4 });
    expect(t4End.bossState.charge?.ultimateId).toBe('abyss_deluge');
    expect(t4End.enemies[0]!.shield).toBe(46);
    expect(t4End.events[0]).toMatchObject({ type: 'boss_charge_started', shieldGained: 0 });

    // Multi-turn & fractional remainingTurns normalize to safe integers; remainingTurns === 1 expires instead of wedging.
    const fracTwo = advanceBossTurnEnd({
      bossState: { ...t1.bossState, charge: { ...t1.bossState.charge!, remainingTurns: 2.5, totalTurns: 3 } },
      enemies: t1.enemies,
      battleTurn: 5,
    });
    expect(fracTwo.bossState.charge?.remainingTurns).toBe(1);
    expect(fracTwo.enemies[0]!.shield).toBe(46);
    assertAllNumbersAreSafeIntegers(fracTwo.bossState, 'fracTwo.bossState');

    const expired = advanceBossTurnEnd({ bossState: t1Ticked.bossState, enemies: t1Ticked.enemies, battleTurn: 3 });
    expect(expired.bossState.charge).toBeNull();
    expect(expired.bossState.turnsSinceCharge).toBe(0);

    // firstChargeTurn guard & MAX_VALID_COUNTER cap.
    const beforeFirst = advanceBossTurnEnd({
      bossState: { ...init, turnsSinceCharge: 100_000 },
      enemies,
      battleTurn: 0,
    });
    expect(beforeFirst.bossState.charge).toBeNull();
    expect(beforeFirst.bossState.turnsSinceCharge).toBe(100_000);

    // Dead or pacted/missing boss clears ghost charges across every entry point.
    const party = [createPartyMemberFromPack('echo_eave', 'ally_0', 'front')];
    for (const defeatedEnemies of [deepFreeze([{ ...t1.enemies[0]!, hp: 0 }, partner]), deepFreeze([partner])]) {
      expect(isBossReleasingUltimateThisTurn(t1.bossState, defeatedEnemies)).toBe(false);
      expect(clearBossChargeIfDefeated(t1.bossState, defeatedEnemies).charge).toBeNull();
      expect(
        evaluateBossChargeInterrupt({
          bossState: t1.bossState,
          enemies: defeatedEnemies,
          bossShieldBrokenThisAction: true,
          counterElementHitThisAction: false,
        }).bossState.charge,
      ).toBeNull();
      expect(
        resolveBossUltimateExecution({
          bossState: t1.bossState,
          enemies: defeatedEnemies,
          partyMembers: party,
          activeIndex: 0,
          defenseBp: BP_UNIT,
        }).bossState.charge,
      ).toBeNull();
      expect(advanceBossTurnEnd({ bossState: t1.bossState, enemies: defeatedEnemies, battleTurn: 2 }).bossState.charge).toBeNull();
    }
  });

  it('interrupts on shield_break and extensible interruptKinds with backlash, caps, threshold lock, and NaN/Inf sanitization', () => {
    const baseEnemies = createF3AbyssEncounterEnemies();
    const boss = baseEnemies[0]!;
    const partner = baseEnemies[1]!;
    const init = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
    const started = advanceBossTurnEnd({ bossState: init, enemies: baseEnemies, battleTurn: 1 });
    const charged = advanceBossTurnEnd({ bossState: started.bossState, enemies: started.enemies, battleTurn: 2 });

    // Non-matching trigger does not interrupt.
    const noInt = evaluateBossChargeInterrupt({
      bossState: deepFreeze(charged.bossState),
      enemies: deepFreeze(charged.enemies),
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: true,
    });
    expect(noInt.interrupted).toBe(false);
    expect(noInt.bossState.charge).not.toBeNull();

    // shield_break: 1200 bp backlash = 7 dmg, +2 weakness (1->3), +2 vulnerable.
    const hitRes = evaluateBossChargeInterrupt({
      bossState: charged.bossState,
      enemies: [{ ...boss, hp: 50, shield: 0, weakness: 1 }, partner],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(hitRes.interrupted).toBe(true);
    expect(hitRes.selfDamage).toBe(7);
    expect(hitRes.enemies[0]!.hp).toBe(43);
    expect(hitRes.enemies[0]!.weakness).toBe(3);
    expect(getStatusStacks(hitRes.enemies[0]!, STATUS_VULNERABLE)).toBe(2);
    expect(hitRes.events).toEqual([
      {
        type: 'boss_charge_interrupted',
        bossUid: boss.uid,
        ultimateId: 'abyss_deluge',
        reason: 'shield_break',
        selfDamage: 7,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        phase: 1,
      },
    ]);

    // Weakness cap 5, Phase 1 threshold clamp (31 -> 29, already at 29 -> 0 selfDamage), and Phase 2 lethal backlash (3 -> 0).
    const capped = evaluateBossChargeInterrupt({
      bossState: charged.bossState,
      enemies: [{ ...boss, hp: 45, shield: 0, weakness: 4 }, partner],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(capped.enemies[0]!.weakness).toBe(5);
    expect(capped.events[0]).toMatchObject({ weaknessApplied: 1 });

    const clamped31 = evaluateBossChargeInterrupt({
      bossState: charged.bossState,
      enemies: [{ ...boss, hp: 31, shield: 0 }, partner],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(clamped31.enemies[0]!.hp).toBe(29);
    expect(clamped31.selfDamage).toBe(2);

    const locked29 = evaluateBossChargeInterrupt({
      bossState: charged.bossState,
      enemies: [{ ...boss, hp: 29, shield: 0 }, partner],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(locked29.enemies[0]!.hp).toBe(29);
    expect(locked29.selfDamage).toBe(0);
    expect(locked29.enemies[0]!.weakness).toBe(2);

    const lethalP2 = evaluateBossChargeInterrupt({
      bossState: { ...charged.bossState, phase: 2 },
      enemies: [{ ...boss, hp: 3, shield: 0 }, partner],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(lethalP2.enemies[0]!.hp).toBe(0);
    expect(lethalP2.selfDamage).toBe(3);
    expect(lethalP2.enemies[0]!.weakness).toBe(0);

    // All 4 extensible interruptKinds in priority order + NaN / fractional / Infinite sanitization.
    const extState: BossBattleState = {
      ...init,
      charge: {
        ...charged.bossState.charge!,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock', 'clear_adds'],
        interruptMinWeakness: 2,
      },
    };
    expect(
      evaluateBossChargeInterrupt({
        bossState: extState,
        enemies: [{ ...boss, weakness: 3 }, { ...partner, hp: 0 }],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: true,
      }).events[0],
    ).toMatchObject({ reason: 'counter_element' });
    expect(
      evaluateBossChargeInterrupt({
        bossState: extState,
        enemies: [{ ...boss, weakness: 2 }, partner],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
      }).events[0],
    ).toMatchObject({ reason: 'min_weakness' });
    expect(
      evaluateBossChargeInterrupt({
        bossState: extState,
        enemies: [addStatusStacks(boss, STATUS_CHARGE_LOCK, 1).updatedUnit, partner],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
      }).events[0],
    ).toMatchObject({ reason: 'charge_lock' });
    expect(
      evaluateBossChargeInterrupt({
        bossState: extState,
        enemies: [boss, { ...partner, hp: 0 }],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
      }).events[0],
    ).toMatchObject({ reason: 'clear_adds' });

    const sanitized = evaluateBossChargeInterrupt({
      bossState: {
        ...charged.bossState,
        phase: 2,
        charge: {
          ...charged.bossState.charge!,
          interruptKinds: ['min_weakness'],
          interruptMinWeakness: Number.NaN,
          backlashDamageBp: Number.POSITIVE_INFINITY,
        },
      },
      enemies: [{ ...boss, maxHp: 1e13, hp: 50, weakness: 5 }, partner],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
    });
    expect(sanitized.interrupted).toBe(true);
    assertAllNumbersAreSafeIntegers(sanitized, 'sanitized');
  });

  it('executes abyss_deluge with exact row weights, damaged/broken target indices, >=1.7x tuning, pierce, back-row, and ember scaling', () => {
    const baseEnemies = createF3AbyssEncounterEnemies();
    const boss = baseEnemies[0]!;
    const init = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
    const started = advanceBossTurnEnd({ bossState: init, enemies: baseEnemies, battleTurn: 1 });
    const charged = advanceBossTurnEnd({ bossState: started.bossState, enemies: started.enemies, battleTurn: 2 });

    // Active index 1 (front, shield 8 -> broken & survived), bench 0 (survived), bench 2 (fire 8 HP -> fainted).
    const benchZero = createPartyMemberFromPack('corrode_moss', 'ally_0', 'back', { hp: 120, maxHp: 120, shield: 0 });
    const activeOne = createPartyMemberFromPack('echo_eave', 'ally_1', 'front', { hp: 160, maxHp: 160, shield: 8 });
    const benchTwo = createPartyMemberFromPack('ember_candle', 'ally_2', 'back', { hp: 8, maxHp: 84, shield: 0 });
    const res = resolveBossUltimateExecution({
      bossState: deepFreeze(charged.bossState),
      enemies: deepFreeze(charged.enemies),
      partyMembers: deepFreeze([benchZero, activeOne, benchTwo]),
      activeIndex: 1,
      defenseBp: BP_UNIT,
    });

    const expectedFront = computeIntegerSkillDamage({
      attackerAtk: boss.atk, skillPower: 100, basePower: 150, powerScaleBp: boss.powerScaleBp,
      attackElement: 'water', defenderDef: activeOne.def, defenderElement: activeOne.element,
      defenderRow: 'front', rowWeightBp: FRONT_ROW_DAMAGE_BP, defenseBp: BP_UNIT,
    });
    const expectedBenchZero = computeIntegerSkillDamage({
      attackerAtk: boss.atk, skillPower: 100, basePower: 150, powerScaleBp: boss.powerScaleBp,
      attackElement: 'water', defenderDef: benchZero.def, defenderElement: benchZero.element,
      defenderRow: 'back', rowWeightBp: BACK_ROW_DAMAGE_BP, defenseBp: BP_UNIT,
    });
    const attackEvents = res.events.filter((ev) => ev.type === 'attack_resolved');
    expect(attackEvents.map((ev) => ev.targetUid)).toEqual(['ally_1', 'ally_0', 'ally_2']);
    expect(res.damagedTargetIndices).toEqual([1, 0]);
    expect(res.brokenTargetIndices).toEqual([1]);
    expect(res.creaturesLost).toBe(1);
    expect(res.activeFainted).toBe(false);
    expect(res.damageTaken).toBe(expectedFront.totalDamage - 8 + expectedBenchZero.totalDamage + 8);
    expect(getStatusStacks(res.partyMembers[1]!, STATUS_CORRODE)).toBe(2);
    expect(res.partyMembers[1]!.weakness).toBe(1);
    expect(res.partyMembers[2]!.hp).toBe(0);
    expect(getStatusStacks(res.partyMembers[2]!, STATUS_CORRODE)).toBe(0);

    // Tuning parity: abyss_deluge >= 1.7x corrode_miasma vs F3 echo_eave.
    const f3Eave = createPartyMemberFromPack('echo_eave', 'ally_f3', 'front', { hp: 84, maxHp: 84, atk: 17, def: 11, shield: 0 });
    const miasma = computeIntegerSkillDamage({
      attackerAtk: boss.atk, skillPower: 100, basePower: 19, powerScaleBp: boss.powerScaleBp,
      attackElement: 'water', defenderDef: f3Eave.def, defenderElement: f3Eave.element,
      defenderRow: 'front', rowWeightBp: FRONT_ROW_DAMAGE_BP, defenseBp: BP_UNIT,
    });
    const ultF3 = resolveBossUltimateExecution({
      bossState: charged.bossState, enemies: charged.enemies, partyMembers: [f3Eave], activeIndex: 0, defenseBp: BP_UNIT,
    });
    expect(ultF3.damageTaken * 10).toBeGreaterThanOrEqual(miasma.totalDamage * 17);

    // Pierce-shield + selfEmber + defenseBp, back-row target + seal/vulnerable, ember missing-HP scaling, and no-op guards.
    const tank = addStatusStacks(
      addStatusStacks(createPartyMemberFromPack('seal_stele', 'ally_tank', 'front', { hp: 80, shield: 20 }), STATUS_CORRODE, 2).updatedUnit,
      STATUS_VULNERABLE,
      2,
    ).updatedUnit;
    const pierceRes = resolveBossUltimateExecution({
      bossState: {
        ...charged.bossState,
        charge: {
          ...charged.bossState.charge!,
          targetRow: 'front',
          pierceShield: true,
          applyCorrode: undefined,
          applyWeakness: undefined,
          applySelfEmber: 2,
        },
      },
      enemies: [{ ...boss, weakness: 2 }, baseEnemies[1]!],
      partyMembers: [tank],
      activeIndex: 0,
      defenseBp: 8000,
    });
    expect(pierceRes.partyMembers[0]!.shield).toBe(20);
    expect(pierceRes.brokenTargetIndices).toEqual([]);
    expect(pierceRes.damagedTargetIndices).toEqual([0]);
    expect(getStatusStacks(pierceRes.enemies[0]!, STATUS_EMBER)).toBe(2);

    const backUlt = resolveBossUltimateExecution({
      bossState: {
        ...charged.bossState,
        charge: {
          ...charged.bossState.charge!,
          targetRow: 'back',
          applyCorrode: undefined,
          applyWeakness: undefined,
          applySeal: 2,
          applyVulnerable: 1,
        },
      },
      enemies: charged.enemies,
      partyMembers: [
        createPartyMemberFromPack('seal_stele', 'ally_f', 'front', { hp: 100, shield: 0 }),
        createPartyMemberFromPack('echo_eave', 'ally_b', 'back', { hp: 84, shield: 0 }),
      ],
      activeIndex: 0,
      defenseBp: BP_UNIT,
    });
    expect(backUlt.partyMembers[0]!.hp).toBe(100);
    expect(backUlt.damagedTargetIndices).toEqual([1]);
    expect(getStatusStacks(backUlt.partyMembers[1]!, STATUS_SEAL)).toBe(2);
    expect(getStatusStacks(backUlt.partyMembers[1]!, STATUS_VULNERABLE)).toBe(1);

    // Ember clan missing-HP & ember stack multiplier.
    const emberBossFull: CreatureInstance = { ...boss, uid: 'enemy_ember', clan: 'ember', element: 'fire', hp: 100, maxHp: 100 };
    const emberBossWounded = addStatusStacks({ ...emberBossFull, hp: 50 }, STATUS_EMBER, 2).updatedUnit;
    const emberState: BossBattleState = {
      ...init,
      archetypeId: 'f3_kiln',
      bossUid: 'enemy_ember',
      phase: 2,
      charge: { ...charged.bossState.charge!, element: 'fire', targetRow: 'front', basePower: 30 },
    };
    const dummy = createPartyMemberFromPack('corrode_moss', 'ally_d', 'front', { hp: 120, maxHp: 120, shield: 0 });
    expect(
      resolveBossUltimateExecution({ bossState: emberState, enemies: [emberBossWounded], partyMembers: [dummy], activeIndex: 0, defenseBp: BP_UNIT }).damageTaken,
    ).toBeGreaterThan(
      resolveBossUltimateExecution({ bossState: emberState, enemies: [emberBossFull], partyMembers: [dummy], activeIndex: 0, defenseBp: BP_UNIT }).damageTaken,
    );

    // Waiting (remainingTurns > 1) and all-dead party are no-ops.
    expect(
      resolveBossUltimateExecution({
        bossState: { ...charged.bossState, charge: { ...charged.bossState.charge!, remainingTurns: 2, totalTurns: 2 } },
        enemies: charged.enemies,
        partyMembers: [dummy],
        activeIndex: 0,
        defenseBp: BP_UNIT,
      }).events,
    ).toEqual([]);
    expect(
      resolveBossUltimateExecution({
        bossState: charged.bossState,
        enemies: charged.enemies,
        partyMembers: [{ ...dummy, hp: 0 }],
        activeIndex: 0,
        defenseBp: BP_UNIT,
      }).events,
    ).toEqual([]);
  });
});

describe('sim/boss: threshold clamp, getBossHpFloor, Phase 2 transition, cleanse & summon guards', () => {
  it('computes getBossHpFloor & clampBossHpToNextThreshold across burst, multi-hit, non-boss, and unregistered edges', () => {
    const [rawBoss, addEnemy] = createF3AbyssEncounterEnemies();
    const boss = rawBoss!;
    const init = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;

    expect(getNextBossPhaseThresholdHp(boss, init)).toBe(29);
    expect(getBossHpFloor(init, [boss, addEnemy!])).toEqual({ uid: boss.uid, minHp: 29 });
    expect(getBossHpFloor(init, [{ ...boss, hp: 24 }, addEnemy!])).toEqual({ uid: boss.uid, minHp: 24 });
    expect(getBossHpFloor({ ...init, phase: 2 }, [boss, addEnemy!])).toBeUndefined();
    expect(getBossHpFloor(undefined, [boss, addEnemy!])).toBeUndefined();

    expect(clampBossHpToNextThreshold(59, -150, boss, init)).toEqual({ hp: 29, crossedThreshold: true });
    expect(clampBossHpToNextThreshold(29, 0, boss, init)).toEqual({ hp: 29, crossedThreshold: false });
    expect(clampBossHpToNextThreshold(24, 5, boss, init)).toEqual({ hp: 24, crossedThreshold: false });
    expect(clampBossHpToNextThreshold(29, 0, boss, { ...init, phase: 2 })).toEqual({ hp: 0, crossedThreshold: false });
    expect(getNextBossPhaseThresholdHp(addEnemy!, init)).toBeNull();
    expect(getNextBossPhaseThresholdHp({ ...boss, maxHp: 1, hp: 1 }, init)).toBeNull();
    expect(getNextBossPhaseThresholdHp(boss, { ...init, phaseThresholdsBp: [0.5] })).toBeNull();
    expect(getNextBossPhaseThresholdHp({ ...boss, maxHp: 1e13, hp: 1_000_000 }, init)).toBe(500_000);
    expect(
      getNextBossPhaseThresholdHp(boss, {
        ...init,
        archetypeId: 'unregistered_boss' as BossBattleState['archetypeId'],
      }),
    ).toBeNull();
  });

  it('transitions to Phase 2 with refresh-capped 18 shield, +1 spd, cleanse preserving weakness/ember/echo/interrupt-vuln, 7200bp summon, and 26-shield 2-turn cadence', () => {
    const [rawBoss, partner] = createF3AbyssEncounterEnemies();
    let boss: CreatureInstance = { ...rawBoss!, hp: 29, shield: 4, weakness: 3 };
    boss = addStatusStacks(boss, STATUS_CORRODE, 4).updatedUnit;
    boss = addStatusStacks(boss, STATUS_SEAL, 3).updatedUnit;
    boss = addStatusStacks(boss, STATUS_VULNERABLE, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_CHARGE_LOCK, 1).updatedUnit;
    boss = addStatusStacks(boss, STATUS_PENDING_ECHO, 15).updatedUnit;
    boss = addStatusStacks(boss, STATUS_EMBER, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_ECHO, 1).updatedUnit;

    const init = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;
    const transitioned = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(init),
      enemies: deepFreeze([boss, partner!]),
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x000abcde,
      preserveVulnerableStacks: 1,
    });
    expect(transitioned.transitioned).toBe(true);
    expect(transitioned.summonedSpeciesId).toBe('corrode_silt');

    const p2Boss = transitioned.enemies[0]!;
    expect(p2Boss.shield).toBe(84); // refresh-capped max(4, 84) = 84
    expect(p2Boss.spd).toBe(16);
    expect(p2Boss.weakness).toBe(3);
    expect(getStatusStacks(p2Boss, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(p2Boss, STATUS_EMBER)).toBe(2);
    expect(getStatusStacks(p2Boss, STATUS_ECHO)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_SEAL)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_CHARGE_LOCK)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_PENDING_ECHO)).toBe(0);

    const summon = transitioned.enemies[2]!;
    expect(summon).toMatchObject({
      uid: 'enemy_summon_1_000abcde',
      speciesId: 'corrode_silt',
      row: 'back',
      powerScaleBp: 4248,
      maxHp: 37,
      atk: 6,
      def: 4,
      spd: 16,
      shield: 0,
    });
    expect(transitioned.events[0]).toMatchObject({
      type: 'boss_phase_changed',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 80,
      spdDelta: 1,
    });

    // High pre-existing shield (100) does not snowball past 100 on Phase 2 transition.
    const highShieldP2 = applyBossPhaseTransitionIfNeeded({
      bossState: init,
      enemies: [{ ...boss, shield: 100 }, partner!],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x1,
      preserveVulnerableStacks: Number.NaN,
    });
    expect(highShieldP2.enemies[0]!.shield).toBe(100);
    expect(getStatusStacks(highShieldP2.enemies[0]!, STATUS_VULNERABLE)).toBe(0);

    // Phase 2 charge tightens to every 2 turns and refreshes shield to 30 when chipped (NOT additive!).
    const chippedP2Enemies = [
      { ...transitioned.enemies[0]!, shield: 18 },
      ...transitioned.enemies.slice(1),
    ];
    const p2t1 = advanceBossTurnEnd({ bossState: transitioned.bossState, enemies: chippedP2Enemies, battleTurn: 2 });
    const p2t2 = advanceBossTurnEnd({ bossState: p2t1.bossState, enemies: p2t1.enemies, battleTurn: 3 });
    expect(p2t2.bossState.charge).toMatchObject({
      ultimateId: 'abyss_deluge',
      basePower: 210,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
    });
    expect(p2t2.enemies[0]!.shield).toBe(30);
    expect(p2t2.events[0]).toMatchObject({ type: 'boss_charge_started', shieldGained: 12 });

    // Repeat transition in Phase 2 is a no-op.
    expect(
      applyBossPhaseTransitionIfNeeded({
        bossState: transitioned.bossState,
        enemies: [{ ...p2Boss, hp: 5 }, partner!],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x2,
      }).transitioned,
    ).toBe(false);
  });

  it('enforces summon capacity, fallback +10 shield, UID collision suffixing, stat floors, and scale guards', () => {
    const [rawBoss, add1] = createF3AbyssEncounterEnemies();
    const boss: CreatureInstance = { ...rawBoss!, hp: 29, shield: 5 };
    const add2: CreatureInstance = { ...add1!, uid: 'enemy_extra_back', shield: 2 };
    const faintedAdd: CreatureInstance = { ...add1!, uid: 'enemy_fainted', hp: 0, shield: 0 };
    const init = createInitialBossBattleState(3, 'enc_f3_boss_abyss', boss)!;

    // Full living board (3) -> fallback +10 all-shield (boss refresh 5->84 + 10 = 94).
    let seedCalls = 0;
    const fullBoard = applyBossPhaseTransitionIfNeeded({
      bossState: init,
      enemies: [boss, add1!, add2, faintedAdd],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => {
        seedCalls += 1;
        return 0xdeadbeef;
      },
    });
    expect(seedCalls).toBe(0);
    expect(fullBoard.summonedSpeciesId).toBeNull();
    expect(fullBoard.enemies[0]!.shield).toBe(94);
    expect(fullBoard.enemies[1]!.shield).toBe(add1!.shield + 10);
    expect(fullBoard.enemies[3]!.shield).toBe(0);

    // UID collisions pick _3; summonCount === 16 and enemies.length === 16 fall back to +10 shield.
    const collisionRes = applyBossPhaseTransitionIfNeeded({
      bossState: init,
      enemies: [
        boss,
        { ...add1!, uid: 'enemy_summon_1_0000cafe', hp: 0 },
        { ...add1!, uid: 'enemy_summon_1_0000cafe_2', hp: 0 },
      ],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x0000cafe,
    });
    expect(collisionRes.enemies[3]!.uid).toBe('enemy_summon_1_0000cafe_3');
    expect(
      applyBossPhaseTransitionIfNeeded({
        bossState: { ...init, summonCount: 16 },
        enemies: [boss, add1!],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x1,
      }).summonedSpeciesId,
    ).toBeNull();
    expect(
      applyBossPhaseTransitionIfNeeded({
        bossState: init,
        enemies: [boss, ...Array.from({ length: 15 }, (_, i) => ({ ...add1!, uid: `dead_${i}`, hp: 0 }))],
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x2,
      }).summonedSpeciesId,
    ).toBeNull();

    // Fractional powerScaleBp, huge floor, and tiny base stats obey combat.ts stat floors (20/4/2/2).
    const tinyPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_silt' ? { ...sp, baseStats: { maxHp: 10, atk: 1, def: 1, spd: 1 } } : sp,
      ),
    };
    const tinyRes = applyBossPhaseTransitionIfNeeded({
      bossState: init,
      enemies: [{ ...boss, powerScaleBp: 0.5 }, add1!],
      floor: 1e12,
      content: tinyPack,
      nextUidSeed: () => 0x2468,
    });
    expect(tinyRes.enemies[2]).toMatchObject({ maxHp: 20, atk: 4, def: 2, spd: 2, powerScaleBp: 7200, level: 1_000_000 });
    assertAllNumbersAreSafeIntegers(tinyRes.enemies[2], 'tinySummon');
  });
});

describe('sim/boss: f3_kiln (ember_kiln) element shift, pierceShield ultimate & multi-counter interrupts', () => {
  it('initializes f3_kiln without stat mutation, telegraphs pierceShield kiln_inferno, and interrupts on counter_element, min_weakness, and charge_lock', () => {
    expect(BOSS_ARCHETYPE_REGISTRY.f3_kiln).toBeDefined();
    const enemies = deepFreeze(createF3KilnEncounterEnemies());
    const boss = enemies[0]!;
    const partner = enemies[1]!;

    expect(boss).toMatchObject({
      speciesId: 'ember_kiln',
      element: 'earth',
      maxHp: 71,
      atk: 14,
      def: 7,
      spd: 8,
      shield: 11,
      powerScaleBp: 5900,
    });
    expect(partner.speciesId).toBe('seal_vermilion');

    const leadHashBefore = stateHash(boss);
    const init = deepFreeze(createInitialBossBattleState(3, 'enc_f3_boss_kiln', boss)!);
    expect(init).toEqual({
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });
    expect(stateHash(boss)).toBe(leadHashBefore);
    expect(createInitialBossBattleState(3, 'enc_f3_node_boss_1', boss)).toEqual(init);
    expect(createInitialBossBattleState(5, 'enc_f5_kiln_thorn', boss)).toBeUndefined();
    expect(getNextBossPhaseThresholdHp(boss, init)).toBe(35);

    // Turn 1 EOT starts Phase 1 Earth kiln_inferno (remainingTurns: 2, pierceShield: true, refresh shield 11 -> 46).
    const t1 = advanceBossTurnEnd({ bossState: init, enemies, battleTurn: 1 });
    expect(t1.enemies[0]!.shield).toBe(46);
    expect(t1.bossState.charge).toEqual({
      ultimateId: 'kiln_inferno',
      element: 'earth',
      targetRow: 'all',
      basePower: 240,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });
    expect(t1.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'kiln_inferno',
        element: 'earth',
        remainingTurns: 2,
        shieldGained: 35,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      },
    ]);

    // Shield-break alone does NOT interrupt f3_kiln!
    const shieldBreakOnly = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [{ ...t1.enemies[0]!, shield: 0 }, partner],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(shieldBreakOnly.interrupted).toBe(false);
    expect(shieldBreakOnly.bossState.charge).not.toBeNull();

    // 1. counter_element interrupts with 800bp backlash (floor(71 * 800 / 10000) = 5), +2 weakness, +2 vulnerable.
    const byCounter = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: t1.enemies,
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: true,
    });
    expect(byCounter.interrupted).toBe(true);
    expect(byCounter.selfDamage).toBe(5);
    expect(byCounter.enemies[0]!.hp).toBe(66);
    expect(byCounter.enemies[0]!.weakness).toBe(2);
    expect(getStatusStacks(byCounter.enemies[0]!, STATUS_VULNERABLE)).toBe(2);
    expect(byCounter.events).toEqual([
      {
        type: 'boss_charge_interrupted',
        bossUid: boss.uid,
        ultimateId: 'kiln_inferno',
        reason: 'counter_element',
        selfDamage: 5,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        phase: 1,
      },
    ]);

    // 2. min_weakness >= 2 interrupts (1 weakness does NOT).
    const weak1 = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [{ ...t1.enemies[0]!, weakness: 1 }, partner],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
    });
    expect(weak1.interrupted).toBe(false);
    const weak2 = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [{ ...t1.enemies[0]!, weakness: 2 }, partner],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
    });
    expect(weak2.interrupted).toBe(true);
    expect(weak2.events[0]).toMatchObject({ reason: 'min_weakness', selfDamage: 5, weaknessApplied: 2, vulnerableApplied: 2 });
    expect(weak2.enemies[0]!.weakness).toBe(4);

    // 3. charge_lock > 0 interrupts.
    const locked = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [addStatusStacks(t1.enemies[0]!, STATUS_CHARGE_LOCK, 1).updatedUnit, partner],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
    });
    expect(locked.interrupted).toBe(true);
    expect(locked.events[0]).toMatchObject({ reason: 'charge_lock', selfDamage: 5 });

    // Uninterrupted release-turn kiln_inferno pierces heavy party shields, grants boss +2 self ember, and applies +2 vulnerable.
    const releaseReady = advanceBossTurnEnd({ bossState: t1.bossState, enemies: t1.enemies, battleTurn: 2 });
    expect(isBossReleasingUltimateThisTurn(releaseReady.bossState, releaseReady.enemies)).toBe(true);
    const shieldedTank = createPartyMemberFromPack('seal_stele', 'ally_tank', 'front', { hp: 200, maxHp: 200, shield: 30 });
    const shieldedBench = createPartyMemberFromPack('echo_eave', 'ally_bench', 'back', { hp: 160, maxHp: 160, shield: 25 });
    const ult = resolveBossUltimateExecution({
      bossState: deepFreeze(releaseReady.bossState),
      enemies: deepFreeze(releaseReady.enemies),
      partyMembers: deepFreeze([shieldedTank, shieldedBench]),
      activeIndex: 0,
      defenseBp: BP_UNIT,
    });
    expect(ult.partyMembers[0]!.shield).toBe(30);
    expect(ult.partyMembers[1]!.shield).toBe(25);
    expect(ult.partyMembers[0]!.hp).toBeLessThan(200);
    expect(ult.partyMembers[1]!.hp).toBeLessThan(160);
    expect(ult.brokenTargetIndices).toEqual([]);
    expect(ult.damagedTargetIndices).toEqual([0, 1]);
    const atkEvents = ult.events.filter((ev) => ev.type === 'attack_resolved');
    expect(atkEvents).toHaveLength(2);
    for (const ev of atkEvents) {
      expect(ev.blockedByShield).toBe(0);
      expect(ev.damage).toBeGreaterThan(0);
      expect(ev.skillId).toBe('kiln_inferno');
    }
    expect(getStatusStacks(ult.enemies[0]!, STATUS_EMBER)).toBe(2);
    expect(getStatusStacks(ult.partyMembers[0]!, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(ult.partyMembers[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(ult.events).toContainEqual({
      type: 'status_applied',
      targetUid: boss.uid,
      statusId: STATUS_EMBER,
      stacks: 2,
    });
    expect(ult.events).toContainEqual({
      type: 'boss_ultimate_unleashed',
      bossUid: boss.uid,
      ultimateId: 'kiln_inferno',
      element: 'earth',
      totalDamage: ult.damageTaken,
      targetsHit: 2,
      phase: 1,
      targetRow: 'all',
    });
  });

  it('shifts earth -> fire on Phase 2 transition, grants +2 self ember (capped at 99), upgrades carriedCharge cleanly, and tightens Phase 2 charge to 2-turn fire cadence', () => {
    const [rawBoss, partner] = createF3KilnEncounterEnemies();
    let boss: CreatureInstance = { ...rawBoss!, hp: 35, shield: 4, weakness: 2 };
    boss = addStatusStacks(boss, STATUS_CORRODE, 3).updatedUnit;
    boss = addStatusStacks(boss, STATUS_SEAL, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_CHARGE_LOCK, 1).updatedUnit;
    boss = addStatusStacks(boss, STATUS_EMBER, 1).updatedUnit;
    boss = addStatusStacks(boss, STATUS_ECHO, 2).updatedUnit;

    const init = createInitialBossBattleState(3, 'enc_f3_boss_kiln', boss)!;
    // Start Phase 1 charge first to test Finding 1 carryover into Phase 2 Fire kiln_inferno!
    const chargingP1 = advanceBossTurnEnd({ bossState: init, enemies: [boss, partner!], battleTurn: 1 });
    expect(chargingP1.bossState.charge).toMatchObject({ ultimateId: 'kiln_inferno', element: 'earth', basePower: 240, remainingTurns: 2 });

    const transitioned = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(chargingP1.bossState),
      enemies: deepFreeze([{ ...chargingP1.enemies[0]!, hp: 35, shield: 4 }, partner!]),
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x12345678,
      preserveVulnerableStacks: 1,
    });
    expect(transitioned.transitioned).toBe(true);
    expect(transitioned.summonedSpeciesId).toBeNull();
    expect(transitioned.enemies).toHaveLength(2);
    expect(transitioned.bossState.phase).toBe(2);
    expect(transitioned.bossState.summonCount).toBe(0);

    const p2Boss = transitioned.enemies[0]!;
    expect(p2Boss.element).toBe('fire');
    expect(p2Boss.shield).toBe(22);
    expect(p2Boss.spd).toBe(17);
    expect(p2Boss.weakness).toBe(2);
    expect(getStatusStacks(p2Boss, STATUS_EMBER)).toBe(3); // preserved 1 + 2 transition selfEmberGain
    expect(getStatusStacks(p2Boss, STATUS_ECHO)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(p2Boss, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_SEAL)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_CHARGE_LOCK)).toBe(0);

    // Emits both boss_phase_changed and boss_element_shifted (earth -> fire, phase: 2), zero summon event.
    expect(transitioned.events).toEqual([
      {
        type: 'boss_phase_changed',
        bossUid: boss.uid,
        archetypeId: 'f3_kiln',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 18,
        spdDelta: 9,
      },
      {
        type: 'boss_element_shifted',
        bossUid: boss.uid,
        fromElement: 'earth',
        toElement: 'fire',
        phase: 2,
      },
    ]);

    // Carried charge upgrades seamlessly from Phase 1 Earth (240) -> Phase 2 Fire (360) while keeping remainingTurns!
    expect(transitioned.bossState.charge).toEqual({
      ultimateId: 'kiln_inferno',
      element: 'fire',
      targetRow: 'all',
      basePower: 360,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });

    // Self-ember gain caps cleanly at 99 and never overflows; already-fire unit does not emit bogus self-shift.
    const cappedEmberBoss = addStatusStacks({ ...rawBoss!, hp: 35, element: 'fire' }, STATUS_EMBER, 98).updatedUnit;
    const cappedTransition = applyBossPhaseTransitionIfNeeded({
      bossState: init,
      enemies: [cappedEmberBoss, partner!],
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x2,
    });
    expect(getStatusStacks(cappedTransition.enemies[0]!, STATUS_EMBER)).toBe(99);
    expect(cappedTransition.events.some((ev) => ev.type === 'boss_element_shifted')).toBe(false);

    // Phase 2 charge cadence tightens to every 2 turns with 36 refresh-capped shield and Fire basePower 360.
    const p2NoCharge: BossBattleState = { ...transitioned.bossState, charge: null, turnsSinceCharge: 0 };
    const p2t1 = advanceBossTurnEnd({ bossState: p2NoCharge, enemies: transitioned.enemies, battleTurn: 3 });
    expect(p2t1.bossState.charge).toBeNull();
    expect(p2t1.bossState.turnsSinceCharge).toBe(1);
    const p2t2 = advanceBossTurnEnd({ bossState: p2t1.bossState, enemies: p2t1.enemies, battleTurn: 4 });
    expect(p2t2.enemies[0]!.shield).toBe(36);
    expect(p2t2.bossState.charge).toMatchObject({
      ultimateId: 'kiln_inferno',
      element: 'fire',
      basePower: 360,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
    });
    expect(p2t2.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'kiln_inferno',
        element: 'fire',
        remainingTurns: 2,
        shieldGained: 14,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      },
    ]);

    assertAllNumbersAreSafeIntegers(transitioned, 'kilnTransition');
    assertNoCjkStrings(transitioned.bossState, 'kilnBossState');
    assertNoCjkStrings(transitioned.events, 'kilnTransitionEvents');
  });
});

describe('sim/boss: f3_fume (corrode_fume) back-row snipe, clear_adds puzzle & Phase 2 corrode_moss re-arm', () => {
  it('initializes f3_fume with zero stat mutation, telegraphs back-row fume_blight, enforces action-scoped clear_adds/min_weakness/charge_lock, and snipes bench at 100% weight', () => {
    expect(BOSS_ARCHETYPE_REGISTRY.f3_fume).toBeDefined();
    const enemies = deepFreeze(createF3FumeEncounterEnemies());
    const boss = enemies[0]!;
    const escort = enemies[1]!;

    expect(boss).toMatchObject({
      speciesId: 'corrode_fume',
      element: 'fire',
      maxHp: 58,
      atk: 13,
      def: 6,
      spd: 16,
      shield: 18,
      powerScaleBp: 6000,
    });
    expect(escort).toMatchObject({
      speciesId: 'corrode_thorn',
      element: 'wood',
      row: 'back',
      maxHp: 46,
      atk: 10,
      def: 5,
      spd: 13,
      shield: 7,
      powerScaleBp: 5200,
    });

    const leadHashBefore = stateHash(boss);
    const init = deepFreeze(createInitialBossBattleState(3, 'enc_f3_boss_fume', boss)!);
    expect(init).toEqual({
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });
    expect(stateHash(boss)).toBe(leadHashBefore);
    expect(createInitialBossBattleState(3, 'enc_f3_node_boss_2', boss)).toEqual(init);
    expect(createInitialBossBattleState(5, 'enc_f5_elite_abyss_fume', boss)?.archetypeId).toBe('f5_abyss_fume');
    expect(createInitialBossBattleState(4, 'enc_f4_phosphor_fume', boss)).toBeUndefined();
    expect(getNextBossPhaseThresholdHp(boss, init)).toBe(29);

    // Turn 1 EOT starts Phase 1 Fire fume_blight targeting back row (shield refresh cap 30 -> +12 when untouched, +25 when chipped to 5).
    const t1 = advanceBossTurnEnd({ bossState: init, enemies, battleTurn: 1 });
    expect(t1.enemies[0]!.shield).toBe(30);
    expect(t1.bossState.charge).toEqual({
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'back',
      basePower: 140,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    });
    expect(t1.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'fume_blight',
        element: 'fire',
        remainingTurns: 2,
        shieldGained: 12,
        interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      },
    ]);
    const t1Chipped = advanceBossTurnEnd({
      bossState: init,
      enemies: [{ ...boss, shield: 5 }, escort],
      battleTurn: 1,
    });
    expect(t1Chipped.enemies[0]!.shield).toBe(30);
    expect(t1Chipped.events[0]).toMatchObject({ type: 'boss_charge_started', shieldGained: 25 });

    // shield_break and counter_element do NOT interrupt f3_fume!
    const nonMatch = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [{ ...t1.enemies[0]!, shield: 0 }, escort],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: true,
      weaknessAppliedThisAction: false,
      chargeLockAppliedThisAction: false,
      addDefeatedThisAction: false,
    });
    expect(nonMatch.interrupted).toBe(false);
    expect(nonMatch.bossState.charge).not.toBeNull();

    // Action-scoped clear_adds: if escort was ALREADY dead (addDefeatedThisAction: false), must NOT interrupt!
    const staleClear = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [t1.enemies[0]!, { ...escort, hp: 0 }],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: false,
      chargeLockAppliedThisAction: false,
      addDefeatedThisAction: false,
    });
    expect(staleClear.interrupted).toBe(false);

    // Killing escort THIS action (addDefeatedThisAction: true, livingAdds === 0) interrupts via clear_adds!
    const byClearAdds = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [t1.enemies[0]!, { ...escort, hp: 0 }],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: false,
      chargeLockAppliedThisAction: false,
      addDefeatedThisAction: true,
    });
    expect(byClearAdds.interrupted).toBe(true);
    expect(byClearAdds.selfDamage).toBe(6); // floor(58 * 1200 / 10000)
    expect(byClearAdds.enemies[0]!.hp).toBe(52);
    expect(byClearAdds.enemies[0]!.weakness).toBe(2);
    expect(getStatusStacks(byClearAdds.enemies[0]!, STATUS_VULNERABLE)).toBe(2);
    expect(byClearAdds.events).toEqual([
      {
        type: 'boss_charge_interrupted',
        bossUid: boss.uid,
        ultimateId: 'fume_blight',
        reason: 'clear_adds',
        selfDamage: 6,
        weaknessApplied: 2,
        vulnerableApplied: 2,
        phase: 1,
      },
    ]);

    // min_weakness >= 2 & charge_lock both interrupt when action-scoped flag is true (and NOT when false).
    expect(
      evaluateBossChargeInterrupt({
        bossState: t1.bossState,
        enemies: [{ ...t1.enemies[0]!, weakness: 2 }, escort],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: false,
        chargeLockAppliedThisAction: false,
        addDefeatedThisAction: false,
      }).interrupted,
    ).toBe(false);
    const byWeakness = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [{ ...t1.enemies[0]!, weakness: 2 }, escort],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: true,
      chargeLockAppliedThisAction: false,
      addDefeatedThisAction: false,
    });
    expect(byWeakness.interrupted).toBe(true);
    expect(byWeakness.events[0]).toMatchObject({ reason: 'min_weakness', selfDamage: 6 });

    expect(
      evaluateBossChargeInterrupt({
        bossState: t1.bossState,
        enemies: [addStatusStacks(t1.enemies[0]!, STATUS_CHARGE_LOCK, 1).updatedUnit, escort],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: false,
        chargeLockAppliedThisAction: false,
        addDefeatedThisAction: false,
      }).interrupted,
    ).toBe(false);
    const byLock = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [addStatusStacks(t1.enemies[0]!, STATUS_CHARGE_LOCK, 1).updatedUnit, escort],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: false,
      chargeLockAppliedThisAction: true,
      addDefeatedThisAction: false,
    });
    expect(byLock.interrupted).toBe(true);
    expect(byLock.events[0]).toMatchObject({ reason: 'charge_lock', selfDamage: 6 });

    // Uninterrupted Phase 1 fume_blight snipes FIRST living bench ally at full 100% FRONT_ROW_DAMAGE_BP weight while front ally is untouched!
    const releaseReady = advanceBossTurnEnd({ bossState: t1.bossState, enemies: t1.enemies, battleTurn: 2 });
    expect(isBossReleasingUltimateThisTurn(releaseReady.bossState, releaseReady.enemies)).toBe(true);
    const frontAlly = createPartyMemberFromPack('seal_stele', 'ally_front', 'front', { hp: 100, maxHp: 104, shield: 15 });
    const benchFirst = createPartyMemberFromPack('echo_well', 'ally_bench1', 'back', { hp: 90, maxHp: 96, shield: 6 });
    const benchSecond = createPartyMemberFromPack('corrode_moss', 'ally_bench2', 'back', { hp: 84, maxHp: 84, shield: 0 });
    const snipeRes = resolveBossUltimateExecution({
      bossState: deepFreeze(releaseReady.bossState),
      enemies: deepFreeze(releaseReady.enemies),
      partyMembers: deepFreeze([frontAlly, benchFirst, benchSecond]),
      activeIndex: 0,
      defenseBp: BP_UNIT,
    });
    const expectedSnipe = computeIntegerSkillDamage({
      attackerAtk: boss.atk,
      skillPower: 100,
      basePower: 140,
      powerScaleBp: boss.powerScaleBp,
      attackElement: 'fire',
      defenderDef: benchFirst.def,
      defenderElement: benchFirst.element,
      defenderRow: 'back',
      rowWeightBp: FRONT_ROW_DAMAGE_BP,
      defenseBp: BP_UNIT,
    });
    expect(snipeRes.partyMembers[0]!.hp).toBe(100);
    expect(snipeRes.partyMembers[0]!.shield).toBe(15);
    expect(snipeRes.partyMembers[2]!.hp).toBe(84);
    expect(snipeRes.damagedTargetIndices).toEqual([1]);
    expect(snipeRes.brokenTargetIndices).toEqual([1]);
    expect(snipeRes.damageTaken).toBe(expectedSnipe.totalDamage - 6);
    expect(snipeRes.partyMembers[1]!.hp).toBe(90 - (expectedSnipe.totalDamage - 6));
    expect(getStatusStacks(snipeRes.partyMembers[1]!, STATUS_CORRODE)).toBe(2);
    expect(getStatusStacks(snipeRes.partyMembers[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(snipeRes.events).toContainEqual({
      type: 'boss_ultimate_unleashed',
      bossUid: boss.uid,
      ultimateId: 'fume_blight',
      element: 'fire',
      totalDamage: snipeRes.damageTaken,
      targetsHit: 1,
      phase: 1,
      targetRow: 'back',
    });
  });

  it('transitions f3_fume to Phase 2 summoning corrode_moss (7200 bp), upgrades carriedCharge back/80 -> all/96, and re-arms clear_adds', () => {
    const [rawBoss, escort] = createF3FumeEncounterEnemies();
    let boss: CreatureInstance = { ...rawBoss!, hp: 29, shield: 4, weakness: 2 };
    boss = addStatusStacks(boss, STATUS_CORRODE, 3).updatedUnit;
    boss = addStatusStacks(boss, STATUS_SEAL, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_CHARGE_LOCK, 1).updatedUnit;

    const init = createInitialBossBattleState(3, 'enc_f3_boss_fume', boss)!;
    // Start Phase 1 charge first while escort is already dead so Phase 2 summon re-arms clear_adds!
    const chargingP1 = advanceBossTurnEnd({
      bossState: init,
      enemies: [boss, { ...escort!, hp: 0, shield: 0 }],
      battleTurn: 1,
    });
    expect(chargingP1.bossState.charge).toMatchObject({
      ultimateId: 'fume_blight',
      targetRow: 'back',
      basePower: 140,
      remainingTurns: 2,
    });

    const transitioned = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(chargingP1.bossState),
      enemies: deepFreeze([{ ...chargingP1.enemies[0]!, hp: 29, shield: 4 }, { ...escort!, hp: 0, shield: 0 }]),
      floor: 3,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x000f00de,
      preserveVulnerableStacks: 1,
    });
    expect(transitioned.transitioned).toBe(true);
    expect(transitioned.summonedSpeciesId).toBe('corrode_moss');
    expect(transitioned.bossState.phase).toBe(2);
    expect(transitioned.bossState.summonCount).toBe(1);
    expect(transitioned.enemies).toHaveLength(3);

    const p2Boss = transitioned.enemies[0]!;
    expect(p2Boss.element).toBe('fire');
    expect(p2Boss.shield).toBe(58);
    expect(p2Boss.spd).toBe(17);
    expect(p2Boss.weakness).toBe(2);
    expect(getStatusStacks(p2Boss, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(p2Boss, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_SEAL)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_CHARGE_LOCK)).toBe(0);

    const summon = transitioned.enemies[2]!;
    expect(summon).toMatchObject({
      uid: 'enemy_summon_1_000f00de',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      powerScaleBp: 4320,
      maxHp: 36,
      atk: 6,
      def: 4,
      spd: 13,
      shield: 0,
    });
    expect(transitioned.events).toEqual([
      {
        type: 'boss_phase_changed',
        bossUid: boss.uid,
        archetypeId: 'f3_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 54,
        spdDelta: 1,
      },
      {
        type: 'boss_summoned',
        bossUid: boss.uid,
        summonedUid: 'enemy_summon_1_000f00de',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 4320,
      },
    ]);

    // Carried charge seamlessly escalates from back/140 -> all/280!
    expect(transitioned.bossState.charge).toEqual({
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    });

    // Killing the newly summoned corrode_moss re-arms & triggers clear_adds interrupt in Phase 2!
    const p2ClearInterrupt = evaluateBossChargeInterrupt({
      bossState: transitioned.bossState,
      enemies: [p2Boss, transitioned.enemies[1]!, { ...summon, hp: 0 }],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: false,
      chargeLockAppliedThisAction: false,
      addDefeatedThisAction: true,
    });
    expect(p2ClearInterrupt.interrupted).toBe(true);
    expect(p2ClearInterrupt.events[0]).toMatchObject({
      type: 'boss_charge_interrupted',
      ultimateId: 'fume_blight',
      reason: 'clear_adds',
      selfDamage: 8,
    });

    // Phase 2 cadence tightens to every 2 turns with 32 refresh-capped shield and targetRow: 'all'.
    const p2Cleared: BossBattleState = { ...transitioned.bossState, charge: null, turnsSinceCharge: 0 };
    const p2t1 = advanceBossTurnEnd({
      bossState: p2Cleared,
      enemies: [{ ...p2Boss, shield: 10 }, transitioned.enemies[1]!, summon],
      battleTurn: 3,
    });
    expect(p2t1.bossState.charge).toBeNull();
    expect(p2t1.bossState.turnsSinceCharge).toBe(1);
    const p2t2 = advanceBossTurnEnd({
      bossState: p2t1.bossState,
      enemies: p2t1.enemies,
      battleTurn: 4,
    });
    expect(p2t2.enemies[0]!.shield).toBe(32);
    expect(p2t2.bossState.charge).toMatchObject({
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      remainingTurns: 2,
      totalTurns: 2,
    });
    expect(p2t2.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'fume_blight',
        element: 'fire',
        remainingTurns: 2,
        shieldGained: 22,
        interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      },
    ]);

    assertAllNumbersAreSafeIntegers(transitioned, 'fumeTransition');
    assertNoCjkStrings(transitioned.bossState, 'fumeBossState');
    assertNoCjkStrings(transitioned.events, 'fumeTransitionEvents');
  });
});

describe('sim/boss: f5_warden_brazier (ember_brazier) 3-phase climax (Metal -> Fire -> Earth), 65%/30% clamps, P2 summon & P3 finale', () => {
  it('initializes 3-phase f5_warden_brazier on Floor >= 5 without stat mutation, enforces sequential 65% -> 30% clamps, locks pact until P3, and handles P1 Metal charge & interrupts', () => {
    expect(BOSS_ARCHETYPE_REGISTRY.f5_warden_brazier).toBeDefined();
    const enemies = deepFreeze(createF5WardenBrazierEncounterEnemies());
    const boss = enemies[0]!;
    const escort = enemies[1]!;

    expect(boss).toMatchObject({
      speciesId: 'ember_brazier',
      element: 'metal',
      maxHp: 76,
      atk: 12,
      def: 7,
      spd: 8,
      shield: 13,
      powerScaleBp: 6100,
    });
    expect(escort).toMatchObject({
      speciesId: 'seal_edict',
      element: 'earth',
      row: 'back',
      maxHp: 60,
      shield: 17,
      powerScaleBp: 5200,
    });

    const leadHashBefore = stateHash(boss);
    const init = deepFreeze(
      createInitialBossBattleState(5, 'enc_f5_elite_warden_brazier', boss)!,
    );
    expect(init).toEqual({
      archetypeId: 'f5_warden_brazier',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });
    expect(stateHash(boss)).toBe(leadHashBefore);
    expect(createInitialBossBattleState(5, 'enc_f5_boss_warden_brazier', boss)).toEqual(init);
    expect(createInitialBossBattleState(5, 'enc_f5_node_boss_0', boss)).toEqual(init);
    expect(createInitialBossBattleState(6, 'enc_f6_boss_node', boss)).toEqual(init);
    expect(createInitialBossBattleState(4, 'enc_f4_brazier_shrine', boss)).toBeUndefined();
    expect(createInitialBossBattleState(4, 'enc_f5_elite_warden_brazier', boss)).toBeUndefined();

    // Pact is locked in Phase 1 and Phase 2, and unlocked ONLY in Phase 3 (final phase)!
    expect(isBossPhaseLockedForPact(init, boss)).toBe(true);
    expect(isBossPhaseLockedForPact(init, escort)).toBe(false);
    expect(isBossPhaseLockedForPact({ ...init, phase: 2 }, boss)).toBe(true);
    expect(isBossPhaseLockedForPact({ ...init, phase: 3 }, boss)).toBe(false);

    // Sequential 3-phase HP thresholds: P1 = floor(76 * 6500 / 10000) = 49; P2 = floor(76 * 3000 / 10000) = 22; P3 = null!
    expect(getNextBossPhaseThresholdHp(boss, init)).toBe(49);
    expect(getBossHpFloor(init, enemies)).toEqual({ uid: boss.uid, minHp: 49 });
    expect(clampBossHpToNextThreshold(76, -500, boss, init)).toEqual({ hp: 49, crossedThreshold: true });
    expect(clampBossHpToNextThreshold(49, 0, boss, init)).toEqual({ hp: 49, crossedThreshold: false });

    const p2Dummy: BossBattleState = { ...init, phase: 2 };
    expect(getNextBossPhaseThresholdHp({ ...boss, hp: 49 }, p2Dummy)).toBe(22);
    expect(getBossHpFloor(p2Dummy, [{ ...boss, hp: 49 }, escort])).toEqual({ uid: boss.uid, minHp: 22 });
    expect(clampBossHpToNextThreshold(49, -500, { ...boss, hp: 49 }, p2Dummy)).toEqual({ hp: 22, crossedThreshold: true });
    expect(clampBossHpToNextThreshold(22, 0, { ...boss, hp: 22 }, p2Dummy)).toEqual({ hp: 22, crossedThreshold: false });

    const p3Dummy: BossBattleState = { ...init, phase: 3 };
    expect(getNextBossPhaseThresholdHp({ ...boss, hp: 22 }, p3Dummy)).toBeNull();
    expect(getBossHpFloor(p3Dummy, [{ ...boss, hp: 22 }, escort])).toBeUndefined();
    expect(clampBossHpToNextThreshold(22, 0, { ...boss, hp: 22 }, p3Dummy)).toEqual({ hp: 0, crossedThreshold: false });

    // Turn 1 EOT starts Phase 1 Metal brazier_cataclysm (refresh shield 13 -> 56, pierceShield: false, basePower: 220).
    const t1 = advanceBossTurnEnd({ bossState: init, enemies, battleTurn: 1 });
    expect(t1.enemies[0]!.shield).toBe(56);
    expect(t1.bossState.charge).toEqual({
      ultimateId: 'brazier_cataclysm',
      element: 'metal',
      targetRow: 'all',
      basePower: 220,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
      applyVulnerable: 2,
      applySelfEmber: 1,
    });
    expect(t1.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'brazier_cataclysm',
        element: 'metal',
        remainingTurns: 2,
        shieldGained: 43,
        interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
      },
    ]);

    // P1 rejects min_weakness and clear_adds; accepts shield_break, counter_element, charge_lock (backlash = floor(76 * 800 / 10000) = 6).
    expect(
      evaluateBossChargeInterrupt({
        bossState: t1.bossState,
        enemies: [{ ...t1.enemies[0]!, weakness: 3 }, { ...escort, hp: 0 }],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: true,
        chargeLockAppliedThisAction: false,
        addDefeatedThisAction: true,
      }).interrupted,
    ).toBe(false);

    const byShieldBreak = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [{ ...t1.enemies[0]!, shield: 0 }, escort],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(byShieldBreak.interrupted).toBe(true);
    expect(byShieldBreak.selfDamage).toBe(6);
    expect(byShieldBreak.events[0]).toEqual({
      type: 'boss_charge_interrupted',
      bossUid: boss.uid,
      ultimateId: 'brazier_cataclysm',
      reason: 'shield_break',
      selfDamage: 6,
      weaknessApplied: 2,
      vulnerableApplied: 1,
      phase: 1,
    });

    const byCounter = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: t1.enemies,
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: true,
    });
    expect(byCounter.interrupted).toBe(true);
    expect(byCounter.events[0]).toMatchObject({ reason: 'counter_element', selfDamage: 6, phase: 1 });

    const byLock = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [addStatusStacks(t1.enemies[0]!, STATUS_CHARGE_LOCK, 1).updatedUnit, escort],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      chargeLockAppliedThisAction: true,
    });
    expect(byLock.interrupted).toBe(true);
    expect(byLock.events[0]).toMatchObject({ reason: 'charge_lock', selfDamage: 6, phase: 1 });
  });

  it('executes full 3-phase transitions P1->P2 (fire + defDelta +10 + spdDelta +7 + cleanse STATUS_ECHO + ember_candle summon @ 5400bp) and P2->P3 (earth + defDelta +18 + cleanse STATUS_ECHO + no summon + 2-turn 90-shield cadence) with carriedCharge upgrades & lethal P3 backlash', () => {
    const [rawBoss, escort] = createF5WardenBrazierEncounterEnemies();
    let boss: CreatureInstance = { ...rawBoss!, hp: 49, shield: 6, weakness: 2 };
    boss = addStatusStacks(boss, STATUS_CORRODE, 3).updatedUnit;
    boss = addStatusStacks(boss, STATUS_ECHO, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_SEAL, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_CHARGE_LOCK, 1).updatedUnit;
    boss = addStatusStacks(boss, STATUS_EMBER, 1).updatedUnit;

    const init = createInitialBossBattleState(5, 'enc_f5_elite_warden_brazier', boss)!;
    const p1Charging = advanceBossTurnEnd({ bossState: init, enemies: [boss, escort!], battleTurn: 1 });

    // P1 -> P2 transition while charging carries & upgrades charge from P1 Metal -> P2 Fire!
    const p2 = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(p1Charging.bossState),
      enemies: deepFreeze([{ ...p1Charging.enemies[0]!, hp: 49, shield: 6 }, escort!]),
      floor: 5,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x000b5a21,
      preserveVulnerableStacks: 1,
    });
    expect(p2.transitioned).toBe(true);
    expect(p2.summonedSpeciesId).toBe('ember_candle');
    expect(p2.bossState.phase).toBe(2);
    expect(p2.bossState.maxPhases).toBe(3);
    expect(p2.bossState.summonCount).toBe(1);
    expect(p2.enemies).toHaveLength(3);

    const p2Boss = p2.enemies[0]!;
    expect(p2Boss.element).toBe('fire');
    expect(p2Boss.shield).toBe(40);
    expect(p2Boss.spd).toBe(15); // 8 + 7
    expect(p2Boss.def).toBe(17); // 7 + 10
    expect(p2Boss.weakness).toBe(2);
    expect(getStatusStacks(p2Boss, STATUS_EMBER)).toBe(2); // 1 + 1
    expect(getStatusStacks(p2Boss, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(p2Boss, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_ECHO)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_SEAL)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_CHARGE_LOCK)).toBe(0);

    // Summoned ember_candle scaleBp = floor((6100 * 5400 + 5000) / 10000) = 3294
    const candle = p2.enemies[2]!;
    expect(candle).toMatchObject({
      uid: 'enemy_summon_1_000b5a21',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      powerScaleBp: 3294,
      maxHp: 28,
      atk: 6,
      def: 3,
      spd: 10,
      shield: 0,
    });
    expect(p2.events).toEqual([
      {
        type: 'boss_phase_changed',
        bossUid: boss.uid,
        archetypeId: 'f5_warden_brazier',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 34,
        spdDelta: 7,
      },
      {
        type: 'boss_element_shifted',
        bossUid: boss.uid,
        fromElement: 'metal',
        toElement: 'fire',
        phase: 2,
      },
      {
        type: 'boss_summoned',
        bossUid: boss.uid,
        summonedUid: 'enemy_summon_1_000b5a21',
        speciesId: 'ember_candle',
        row: 'back',
        scaleBp: 3294,
      },
    ]);
    expect(p2.bossState.charge).toEqual({
      ultimateId: 'brazier_cataclysm',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });

    // P2 rejects shield_break; accepts min_weakness >= 2 with 1200bp backlash (floor(76 * 1200 / 10000) = 9) & +2 vulnerable.
    expect(
      evaluateBossChargeInterrupt({
        bossState: p2.bossState,
        enemies: [{ ...p2Boss, shield: 0 }, escort!, candle],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: false,
        chargeLockAppliedThisAction: false,
      }).interrupted,
    ).toBe(false);
    const p2ByWeak = evaluateBossChargeInterrupt({
      bossState: p2.bossState,
      enemies: [{ ...p2Boss, weakness: 2 }, escort!, candle],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: true,
    });
    expect(p2ByWeak.interrupted).toBe(true);
    expect(p2ByWeak.events[0]).toMatchObject({
      reason: 'min_weakness',
      selfDamage: 9,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });

    // P2 -> P3 transition at 30% HP (22) cleanses STATUS_ECHO and carries & upgrades charge from P2 Fire -> P3 Earth (NO interruptMinWeakness, NO summon!).
    const p2BossWithEcho = addStatusStacks({ ...p2Boss, hp: 22, shield: 4 }, STATUS_ECHO, 3).updatedUnit;
    let p3SeedCalls = 0;
    const p3 = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(p2.bossState),
      enemies: deepFreeze([p2BossWithEcho, escort!, candle]),
      floor: 5,
      content: CONTENT_PACK,
      nextUidSeed: () => {
        p3SeedCalls += 1;
        return 0xdeadbeef;
      },
      preserveVulnerableStacks: 2,
    });
    expect(p3.transitioned).toBe(true);
    expect(p3.summonedSpeciesId).toBeNull();
    expect(p3SeedCalls).toBe(0);
    expect(p3.enemies).toHaveLength(3); // no new add summoned
    expect(p3.bossState.phase).toBe(3);
    expect(p3.bossState.summonCount).toBe(1);

    const p3Boss = p3.enemies[0]!;
    expect(p3Boss.element).toBe('earth');
    expect(p3Boss.shield).toBe(36);
    expect(p3Boss.spd).toBe(17); // 15 + 2
    expect(p3Boss.def).toBe(41); // 17 + 24
    expect(p3Boss.skillIds).toEqual(['ember_mound_pack', 'ember_smoke', 'ember_stoke']);
    expect(getStatusStacks(p3Boss, STATUS_EMBER)).toBe(4); // 2 + 2 (capped at <= 5 via maxSelfEmber: 5)
    expect(getStatusStacks(p3Boss, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(p3Boss, STATUS_ECHO)).toBe(0);
    expect(p3.events).toEqual([
      {
        type: 'boss_phase_changed',
        bossUid: boss.uid,
        archetypeId: 'f5_warden_brazier',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 32,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: boss.uid,
        fromElement: 'fire',
        toElement: 'earth',
        phase: 3,
      },
    ]);
    expect(p3.bossState.charge).toEqual({
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      targetRow: 'all',
      basePower: 360,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
      backlashDamageBp: 300,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });
    expect('interruptMinWeakness' in p3.bossState.charge!).toBe(false);

    // P3 cadence tightens to every 2 turns with 90 refresh shield.
    const p3Cleared: BossBattleState = { ...p3.bossState, charge: null, turnsSinceCharge: 0 };
    const p3t1 = advanceBossTurnEnd({
      bossState: p3Cleared,
      enemies: [{ ...p3Boss, shield: 4 }, escort!, candle],
      battleTurn: 5,
    });
    expect(p3t1.bossState.charge).toBeNull();
    expect(p3t1.bossState.turnsSinceCharge).toBe(1);
    const p3t2 = advanceBossTurnEnd({ bossState: p3t1.bossState, enemies: p3t1.enemies, battleTurn: 6 });
    expect(p3t2.enemies[0]!.shield).toBe(90);
    expect(p3t2.bossState.charge).toMatchObject({
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      basePower: 360,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
    });
    expect(p3t2.events[0]).toMatchObject({ type: 'boss_charge_started', shieldGained: 86 });

    // P3 backlash (300 bp = 2 dmg) can kill boss when hp <= 2; repeat transition in P3 is a no-op!
    const lethalP3 = evaluateBossChargeInterrupt({
      bossState: p3t2.bossState,
      enemies: [{ ...p3t2.enemies[0]!, hp: 2, shield: 0 }, escort!, candle],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(lethalP3.interrupted).toBe(true);
    expect(lethalP3.selfDamage).toBe(2);
    expect(lethalP3.enemies[0]!.hp).toBe(0);
    expect(lethalP3.events[0]).toMatchObject({ phase: 3, selfDamage: 2 });
    expect(
      applyBossPhaseTransitionIfNeeded({
        bossState: p3.bossState,
        enemies: [{ ...p3Boss, hp: 5 }, escort!, candle],
        floor: 5,
        content: CONTENT_PACK,
        nextUidSeed: () => 0x1,
      }).transitioned,
    ).toBe(false);

    // Verify resolveBossUltimateExecution carries exact phase (1 | 2 | 3) & targetRow ('all') across all 3 phases!
    const testParty: readonly CreatureInstance[] = [
      createPartyMemberFromPack('seal_vermilion', 'ally_0', 'front'),
      createPartyMemberFromPack('echo_well', 'ally_1', 'back'),
      createPartyMemberFromPack('corrode_thorn', 'ally_2', 'back'),
    ];
    for (const [phase, expectedElement, state, stateEnemies] of [
      [1, 'metal', { ...p1Charging.bossState, charge: { ...p1Charging.bossState.charge!, remainingTurns: 1 } }, p1Charging.enemies],
      [2, 'fire', { ...p2.bossState, charge: { ...p2.bossState.charge!, remainingTurns: 1 } }, p2.enemies],
      [3, 'earth', { ...p3.bossState, charge: { ...p3.bossState.charge!, remainingTurns: 1 } }, p3.enemies],
    ] as const) {
      const ult = resolveBossUltimateExecution({
        bossState: state,
        enemies: stateEnemies,
        partyMembers: testParty,
        activeIndex: 0,
        defenseBp: BP_UNIT,
      });
      const unleashed = ult.events.find((ev) => ev.type === 'boss_ultimate_unleashed');
      expect(unleashed).toEqual(
        expect.objectContaining({
          type: 'boss_ultimate_unleashed',
          bossUid: boss.uid,
          ultimateId: 'brazier_cataclysm',
          element: expectedElement,
          phase,
          targetRow: 'all',
          targetsHit: 3,
        }),
      );
      assertAllNumbersAreSafeIntegers(ult, `brazierUltP${String(phase)}`);
      assertNoCjkStrings(ult.events, `brazierUltP${String(phase)}Events`);
    }

    assertAllNumbersAreSafeIntegers(p2, 'brazierP2');
    assertAllNumbersAreSafeIntegers(p3, 'brazierP3');
    assertNoCjkStrings(p2.events, 'brazierP2Events');
    assertNoCjkStrings(p3.events, 'brazierP3Events');
  });
});

describe('sim/boss: f5_abyss_fume 3-phase climax (fire -> water -> wood) registry, transitions, skills & ultimates', () => {
  it('initializes f5_abyss_fume on Floor 5+ with zero stat mutation, exact 65%/30% thresholds (38/17), Phase 1 back-row Fire telegraph & clear_adds/counter_element/charge_lock interrupts', () => {
    expect(BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume).toBeDefined();
    const enemies = deepFreeze(createF5AbyssFumeEncounterEnemies());
    const boss = enemies[0]!;
    const escort = enemies[1]!;

    expect(boss).toMatchObject({
      speciesId: 'corrode_fume',
      element: 'fire',
      row: 'front',
      maxHp: 59,
      hp: 59,
      atk: 13,
      def: 6,
      spd: 16,
      shield: 6,
      powerScaleBp: 6100,
    });
    expect(escort).toMatchObject({
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'back',
      maxHp: 52,
      atk: 9,
      def: 6,
      spd: 15,
      shield: 7,
      powerScaleBp: 5200,
    });

    const leadHashBefore = stateHash(boss);
    const init = deepFreeze(createInitialBossBattleState(5, 'enc_f5_elite_abyss_fume', boss)!);
    expect(init).toEqual({
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });
    expect(stateHash(boss)).toBe(leadHashBefore);
    expect(createInitialBossBattleState(5, 'enc_f5_boss_abyss_fume', boss)).toEqual(init);
    expect(createInitialBossBattleState(5, 'enc_f5_node_boss_0', boss)).toEqual(init);
    expect(createInitialBossBattleState(6, 'enc_f6_boss_node', boss)).toEqual(init);
    expect(createInitialBossBattleState(3, 'enc_f3_boss_fume', boss)?.archetypeId).toBe('f3_fume');
    expect(createInitialBossBattleState(4, 'enc_f4_phosphor_fume', boss)).toBeUndefined();
    expect(createInitialBossBattleState(4, 'enc_f5_elite_abyss_fume', boss)).toBeUndefined();
    expect(createInitialBossBattleState(5, 'enc_f5_elite_abyss_fume', escort)).toBeUndefined();

    // Pact locked in Phase 1 & Phase 2, unlocked in Phase 3
    expect(isBossPhaseLockedForPact(init, boss)).toBe(true);
    expect(isBossPhaseLockedForPact({ ...init, phase: 2 }, boss)).toBe(true);
    expect(isBossPhaseLockedForPact({ ...init, phase: 3 }, boss)).toBe(false);
    expect(isBossPhaseLockedForPact(init, escort)).toBe(false);

    // 3-phase threshold clamps: 70% of 59 = 41, 45% of 59 = 26, P3 = null
    expect(getNextBossPhaseThresholdHp(boss, init)).toBe(41);
    expect(getBossHpFloor(init, enemies)).toEqual({ uid: boss.uid, minHp: 41 });
    expect(clampBossHpToNextThreshold(59, -500, boss, init)).toEqual({ hp: 41, crossedThreshold: true });
    expect(clampBossHpToNextThreshold(41, 0, boss, init)).toEqual({ hp: 41, crossedThreshold: false });

    const p2Dummy: BossBattleState = { ...init, phase: 2 };
    expect(getNextBossPhaseThresholdHp({ ...boss, hp: 41 }, p2Dummy)).toBe(26);
    expect(getBossHpFloor(p2Dummy, [{ ...boss, hp: 41 }, escort])).toEqual({ uid: boss.uid, minHp: 26 });
    expect(clampBossHpToNextThreshold(41, -500, { ...boss, hp: 41 }, p2Dummy)).toEqual({ hp: 26, crossedThreshold: true });
    expect(clampBossHpToNextThreshold(26, 0, { ...boss, hp: 26 }, p2Dummy)).toEqual({ hp: 26, crossedThreshold: false });

    const p3Dummy: BossBattleState = { ...init, phase: 3 };
    expect(getNextBossPhaseThresholdHp({ ...boss, hp: 26 }, p3Dummy)).toBeNull();
    expect(getBossHpFloor(p3Dummy, [{ ...boss, hp: 26 }, escort])).toBeUndefined();
    expect(clampBossHpToNextThreshold(26, 0, { ...boss, hp: 26 }, p3Dummy)).toEqual({ hp: 0, crossedThreshold: false });

    // Turn 1 EOT starts Phase 1 Fire back-row abyss_fume_cataclysm (refresh shield 6 -> 56, pierceShield: false, basePower: 480)
    const t1 = advanceBossTurnEnd({ bossState: init, enemies, battleTurn: 1 });
    expect(t1.enemies[0]!.shield).toBe(56);
    expect(t1.bossState.charge).toEqual({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'fire',
      targetRow: 'back',
      basePower: 480,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['clear_adds', 'counter_element'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    });
    expect(t1.events).toEqual([
      {
        type: 'boss_charge_started',
        bossUid: boss.uid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'fire',
        remainingTurns: 2,
        shieldGained: 50,
        interruptKinds: ['clear_adds', 'counter_element'],
      },
    ]);

    // P1 rejects shield_break, min_weakness & charge_lock; accepts clear_adds & counter_element (backlash = floor(59 * 800 / 10000) = 4)
    expect(
      evaluateBossChargeInterrupt({
        bossState: t1.bossState,
        enemies: [
          addStatusStacks({ ...t1.enemies[0]!, shield: 0, weakness: 3 }, STATUS_CHARGE_LOCK, 1).updatedUnit,
          escort,
        ],
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: true,
        chargeLockAppliedThisAction: true,
        addDefeatedThisAction: false,
      }).interrupted,
    ).toBe(false);

    const byClearAdds = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: [t1.enemies[0]!, { ...escort, hp: 0 }],
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: false,
      addDefeatedThisAction: true,
    });
    expect(byClearAdds.interrupted).toBe(true);
    expect(byClearAdds.selfDamage).toBe(4);
    expect(byClearAdds.events[0]).toEqual({
      type: 'boss_charge_interrupted',
      bossUid: boss.uid,
      ultimateId: 'abyss_fume_cataclysm',
      reason: 'clear_adds',
      selfDamage: 4,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });

    const byCounter = evaluateBossChargeInterrupt({
      bossState: t1.bossState,
      enemies: t1.enemies,
      bossShieldBrokenThisAction: false,
      counterElementHitThisAction: true,
    });
    expect(byCounter.interrupted).toBe(true);
    expect(byCounter.events[0]).toMatchObject({ reason: 'counter_element', selfDamage: 4, phase: 1 });
  });

  it('executes full 3-phase transitions P1->P2 (water + zero-CD pure-Water phaseSkillIds + corrode_moss @ 4800bp + defDelta +10) and P2->P3 (wood + Wood Corrode phaseSkillIds + defDelta +6 + no summon + pierceShield Wood without charge_lock) with carriedCharge upgrades & lethal P3 backlash', () => {
    const [rawBoss, escort] = createF5AbyssFumeEncounterEnemies();
    let boss: CreatureInstance = { ...rawBoss!, hp: 38, shield: 4, weakness: 2 };
    boss = addStatusStacks(boss, STATUS_CORRODE, 3).updatedUnit;
    boss = addStatusStacks(boss, STATUS_ECHO, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_SEAL, 2).updatedUnit;
    boss = addStatusStacks(boss, STATUS_CHARGE_LOCK, 1).updatedUnit;

    const init = createInitialBossBattleState(5, 'enc_f5_elite_abyss_fume', boss)!;
    const p1Charging = advanceBossTurnEnd({ bossState: init, enemies: [boss, escort!], battleTurn: 1 });

    // P1 -> P2 transition while charging carries & upgrades charge from P1 Fire (back) -> P2 Water (all)
    const p2 = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(p1Charging.bossState),
      enemies: deepFreeze([{ ...p1Charging.enemies[0]!, hp: 38, shield: 4 }, escort!]),
      floor: 5,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x000af521,
      preserveVulnerableStacks: 1,
    });
    expect(p2.transitioned).toBe(true);
    expect(p2.summonedSpeciesId).toBe('corrode_moss');
    expect(p2.bossState.phase).toBe(2);
    expect(p2.bossState.maxPhases).toBe(3);
    expect(p2.bossState.summonCount).toBe(1);
    expect(p2.enemies).toHaveLength(3);

    const p2Boss = p2.enemies[0]!;
    expect(p2Boss.element).toBe('water');
    expect(p2Boss.shield).toBe(40);
    expect(p2Boss.spd).toBe(18); // 16 + 2
    expect(p2Boss.def).toBe(16); // 6 + 10
    expect(p2Boss.skillIds).toEqual(['corrode_spout', 'seal_frost_mark', 'corrode_miasma']);
    expect(p2Boss.weakness).toBe(2);
    expect(getStatusStacks(p2Boss, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(p2Boss, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_ECHO)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_SEAL)).toBe(0);
    expect(getStatusStacks(p2Boss, STATUS_CHARGE_LOCK)).toBe(0);

    // Summoned corrode_moss scaleBp = floor((6100 * 4800 + 5000) / 10000) = 2928
    const moss = p2.enemies[2]!;
    expect(moss).toMatchObject({
      uid: 'enemy_summon_1_000af521',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      powerScaleBp: 2928,
      maxHp: 25,
      atk: 4,
      def: 3,
      spd: 13,
      shield: 0,
    });
    expect(p2.events).toEqual([
      {
        type: 'boss_phase_changed',
        bossUid: boss.uid,
        archetypeId: 'f5_abyss_fume',
        fromPhase: 1,
        toPhase: 2,
        shieldGained: 36,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: boss.uid,
        fromElement: 'fire',
        toElement: 'water',
        phase: 2,
      },
      {
        type: 'boss_summoned',
        bossUid: boss.uid,
        summonedUid: 'enemy_summon_1_000af521',
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 2928,
      },
    ]);
    expect(p2.bossState.charge).toEqual({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'water',
      targetRow: 'all',
      basePower: 480,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'],
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 0,
      applyCorrode: 2,
      applyWeakness: 1,
    });

    // P2 rejects min_weakness, clear_adds & charge_lock; accepts shield_break & counter_element (floor(59 * 1400 / 10000) = 8 dmg backlash)
    expect(
      evaluateBossChargeInterrupt({
        bossState: p2.bossState,
        enemies: [
          addStatusStacks({ ...p2Boss, weakness: 3 }, STATUS_CHARGE_LOCK, 1).updatedUnit,
          { ...escort!, hp: 0 },
          { ...moss, hp: 0 },
        ],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: true,
        chargeLockAppliedThisAction: true,
        addDefeatedThisAction: true,
      }).interrupted,
    ).toBe(false);
    const p2ByShield = evaluateBossChargeInterrupt({
      bossState: p2.bossState,
      enemies: [{ ...p2Boss, shield: 0 }, escort!, moss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
    });
    expect(p2ByShield.interrupted).toBe(true);
    expect(p2ByShield.events[0]).toMatchObject({
      reason: 'shield_break',
      selfDamage: 8,
      weaknessApplied: 2,
      vulnerableApplied: 0,
      phase: 2,
    });

    // P2 -> P3 transition at 20 HP (35%) cleanses STATUS_ECHO, shifts water -> wood, swaps to Wood Corrode skills, NO summon, upgrades carriedCharge to P3 Wood pierceShield (counter_element + shield_break only!)
    const p2BossWithEcho = addStatusStacks({ ...p2Boss, hp: 20, shield: 4 }, STATUS_ECHO, 3).updatedUnit;
    let p3SeedCalls = 0;
    const p3 = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(p2.bossState),
      enemies: deepFreeze([p2BossWithEcho, escort!, moss]),
      floor: 5,
      content: CONTENT_PACK,
      nextUidSeed: () => {
        p3SeedCalls += 1;
        return 0xdeadbeef;
      },
      preserveVulnerableStacks: 2,
    });
    expect(p3.transitioned).toBe(true);
    expect(p3.summonedSpeciesId).toBeNull();
    expect(p3SeedCalls).toBe(0);
    expect(p3.enemies).toHaveLength(3);
    expect(p3.bossState.phase).toBe(3);
    expect(p3.bossState.summonCount).toBe(1);

    const p3Boss = p3.enemies[0]!;
    expect(p3Boss.element).toBe('wood');
    expect(p3Boss.shield).toBe(24);
    expect(p3Boss.spd).toBe(20); // 18 + 2
    expect(p3Boss.def).toBe(34); // 16 + 18
    expect(p3Boss.skillIds).toEqual(['corrode_briar', 'corrode_gall', 'corrode_bloom']);
    expect(getStatusStacks(p3Boss, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(p3Boss, STATUS_ECHO)).toBe(0);
    expect(p3.events).toEqual([
      {
        type: 'boss_phase_changed',
        bossUid: boss.uid,
        archetypeId: 'f5_abyss_fume',
        fromPhase: 2,
        toPhase: 3,
        shieldGained: 20,
        spdDelta: 2,
      },
      {
        type: 'boss_element_shifted',
        bossUid: boss.uid,
        fromElement: 'water',
        toElement: 'wood',
        phase: 3,
      },
    ]);
    expect(p3.bossState.charge).toEqual({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      targetRow: 'all',
      basePower: 500,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'],
      backlashDamageBp: 750,
      backlashWeakness: 2,
      backlashVulnerable: 0,
      applyCorrode: 3,
      applyVulnerable: 2,
    });

    // P3 cadence is every 2 turns with 68 refresh shield (plus chargeOnEnter when entering uncharged); rejects min_weakness, clear_adds & charge_lock!
    const p3UnchargedEnter = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze({ ...p2.bossState, charge: null, turnsSinceCharge: 0 }),
      enemies: deepFreeze([p2BossWithEcho, escort!, moss]),
      floor: 5,
      content: CONTENT_PACK,
      nextUidSeed: () => 0xdeadbeef,
    });
    expect(p3UnchargedEnter.bossState.turnsSinceCharge).toBe(1);
    const p3Cleared: BossBattleState = { ...p3.bossState, charge: null, turnsSinceCharge: 0 };
    const p3t1 = advanceBossTurnEnd({
      bossState: p3Cleared,
      enemies: [{ ...p3Boss, shield: 4 }, escort!, moss],
      battleTurn: 5,
    });
    expect(p3t1.bossState.charge).toBeNull();
    expect(p3t1.bossState.turnsSinceCharge).toBe(1);
    const p3t2 = advanceBossTurnEnd({ bossState: p3t1.bossState, enemies: p3t1.enemies, battleTurn: 6 });
    expect(p3t2.enemies[0]!.shield).toBe(68);
    expect(p3t2.events[0]).toMatchObject({ type: 'boss_charge_started', shieldGained: 64 });

    expect(
      evaluateBossChargeInterrupt({
        bossState: p3t2.bossState,
        enemies: [
          addStatusStacks({ ...p3t2.enemies[0]!, shield: 10, weakness: 3 }, STATUS_CHARGE_LOCK, 1).updatedUnit,
          { ...escort!, hp: 0 },
          { ...moss, hp: 0 },
        ],
        bossShieldBrokenThisAction: false,
        counterElementHitThisAction: false,
        weaknessAppliedThisAction: true,
        chargeLockAppliedThisAction: true,
        addDefeatedThisAction: true,
      }).interrupted,
    ).toBe(false);

    // P3 backlash (600 bp = floor(59 * 600 / 10000) = 3 dmg) can kill boss when hp <= 3
    const lethalP3 = evaluateBossChargeInterrupt({
      bossState: p3t2.bossState,
      enemies: [{ ...p3t2.enemies[0]!, hp: 3, shield: 0 }, escort!, moss],
      bossShieldBrokenThisAction: true,
      counterElementHitThisAction: false,
      weaknessAppliedThisAction: false,
    });
    expect(lethalP3.interrupted).toBe(true);
    expect(lethalP3.selfDamage).toBe(3);
    expect(lethalP3.enemies[0]!.hp).toBe(0);
    expect(lethalP3.events[0]).toMatchObject({ reason: 'shield_break', phase: 3, selfDamage: 3 });

    // Verify resolveBossUltimateExecution across all 3 phases (P1 back, P2 all, P3 all pierceShield)
    const testParty: readonly CreatureInstance[] = [
      createPartyMemberFromPack('echo_tide', 'ally_0', 'front', { shield: 20 }),
      createPartyMemberFromPack('echo_chime', 'ally_1', 'back', { shield: 20 }),
      createPartyMemberFromPack('corrode_mercury', 'ally_2', 'back', { shield: 20 }),
    ];
    for (const [phase, expectedElement, expectedRow, expectedTargets, state, stateEnemies] of [
      [1, 'fire', 'back', 1, { ...p1Charging.bossState, charge: { ...p1Charging.bossState.charge!, remainingTurns: 1 } }, p1Charging.enemies],
      [2, 'water', 'all', 3, { ...p2.bossState, charge: { ...p2.bossState.charge!, remainingTurns: 1 } }, p2.enemies],
      [3, 'wood', 'all', 3, { ...p3.bossState, charge: { ...p3.bossState.charge!, remainingTurns: 1 } }, p3.enemies],
    ] as const) {
      const ult = resolveBossUltimateExecution({
        bossState: state,
        enemies: stateEnemies,
        partyMembers: testParty,
        activeIndex: 0,
        defenseBp: BP_UNIT,
      });
      const unleashed = ult.events.find((ev) => ev.type === 'boss_ultimate_unleashed');
      expect(unleashed).toEqual(
        expect.objectContaining({
          type: 'boss_ultimate_unleashed',
          bossUid: boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          element: expectedElement,
          phase,
          targetRow: expectedRow,
          targetsHit: expectedTargets,
        }),
      );
      if (phase === 3) {
        const attacks = ult.events.filter((ev) => ev.type === 'attack_resolved');
        expect(attacks).toHaveLength(3);
        for (const a of attacks) {
          if (a.type === 'attack_resolved') expect(a.blockedByShield).toBe(0);
        }
      }
      assertAllNumbersAreSafeIntegers(ult, `abyssFumeUltP${String(phase)}`);
      assertNoCjkStrings(ult.events, `abyssFumeUltP${String(phase)}Events`);
    }

    assertAllNumbersAreSafeIntegers(p2, 'abyssFumeP2');
    assertAllNumbersAreSafeIntegers(p3, 'abyssFumeP3');
    assertNoCjkStrings(p2.events, 'abyssFumeP2Events');
    assertNoCjkStrings(p3.events, 'abyssFumeP3Events');
  });
});

describe('sim/boss: determinism, JSON round-trip & purity hygiene', () => {
  it('replays deterministically with bit-identical stateHash and integer-only prose-free payloads', () => {
    const runSequence = (seed: number) => {
      const rng = createRngCursor(createRngState(seed));
      let enemies = createF3AbyssEncounterEnemies();
      let party: readonly CreatureInstance[] = [
        createPartyMemberFromPack('echo_eave', 'ally_0', 'front'),
        createPartyMemberFromPack('corrode_moss', 'ally_1', 'back'),
      ];
      let bossState = createInitialBossBattleState(3, 'enc_f3_boss_abyss', enemies[0])!;
      const traceHashes: string[] = [stateHash({ bossState, enemies, party })];
      const allEvents: unknown[] = [];

      const t1 = advanceBossTurnEnd({ bossState, enemies, battleTurn: 1 });
      bossState = t1.bossState;
      enemies = t1.enemies;
      allEvents.push(...t1.events);
      traceHashes.push(stateHash({ bossState, enemies, party }));

      const interrupted = evaluateBossChargeInterrupt({
        bossState,
        enemies: enemies.map((e, i) => (i === 0 ? { ...e, shield: 0 } : e)),
        bossShieldBrokenThisAction: true,
        counterElementHitThisAction: false,
      });
      bossState = interrupted.bossState;
      enemies = interrupted.enemies;
      allEvents.push(...interrupted.events);

      const clamped = clampBossHpToNextThreshold(enemies[0]!.hp, 0, enemies[0]!, bossState);
      const p2 = applyBossPhaseTransitionIfNeeded({
        bossState,
        enemies: enemies.map((e, i) => (i === 0 ? { ...e, hp: clamped.hp } : e)),
        floor: 3,
        content: CONTENT_PACK,
        nextUidSeed: () => rng.nextUint32(),
      });
      bossState = p2.bossState;
      enemies = p2.enemies;
      allEvents.push(...p2.events);
      traceHashes.push(stateHash({ bossState, enemies, party }));

      const p2t2 = advanceBossTurnEnd({ bossState, enemies, battleTurn: 2 });
      const p2t3 = advanceBossTurnEnd({ bossState: p2t2.bossState, enemies: p2t2.enemies, battleTurn: 3 });
      allEvents.push(...p2t3.events);
      const ult = resolveBossUltimateExecution({
        bossState: p2t3.bossState,
        enemies: p2t3.enemies,
        partyMembers: party,
        activeIndex: 0,
        defenseBp: BP_UNIT,
      });
      bossState = ult.bossState;
      enemies = ult.enemies;
      party = ult.partyMembers;
      allEvents.push(...ult.events);
      traceHashes.push(stateHash({ bossState, enemies, party }));
      return { bossState, allEvents, traceHashes };
    };

    const runA = runSequence(20261130);
    const runB = runSequence(20261130);
    const runOther = runSequence(20261131);
    expect(runA.traceHashes).toEqual(runB.traceHashes);
    expect(runA.traceHashes[runA.traceHashes.length - 1]).not.toBe(runOther.traceHashes[runOther.traceHashes.length - 1]);

    const restored: unknown = JSON.parse(JSON.stringify({ bossState: runA.bossState, events: runA.allEvents }));
    expect(stateHash(restored)).toBe(stateHash({ bossState: runA.bossState, events: runA.allEvents }));
    assertAllNumbersAreSafeIntegers(runA.bossState, 'bossState');
    assertAllNumbersAreSafeIntegers(runA.allEvents, 'events');
    assertNoCjkStrings(runA.bossState, 'bossState');
    assertNoCjkStrings(runA.allEvents, 'events');
  });

  it('enforces purity hygiene across src/sim/boss/* and tests/boss-sim-unit.test.ts', () => {
    const explicitAnyPattern = new RegExp(`(?::\\s*${'any'}\\b|\\bas\\s+${'any'}\\b|<${'any'}>)`);
    const tsSuppressPattern = new RegExp(`@ts-(?:${'ignore'}|${'expect-error'}|${'nocheck'})`);
    const eslintDisablePattern = new RegExp(`eslint-${'disable'}`);
    for (const relPath of [
      'src/sim/boss/types.ts',
      'src/sim/boss/registry.ts',
      'src/sim/boss/mechanics.ts',
      'src/sim/boss/index.ts',
    ]) {
      const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(findForbiddenTerm(content), `${relPath} forbidden term`).toBeNull();
      expect(content).not.toMatch(/from\s+['"]phaser['"]/i);
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/\.\.\/data/);
      expect(content).not.toMatch(/\b(window|document|localStorage)\b/);
      expect(content).not.toMatch(explicitAnyPattern);
      expect(content).not.toMatch(tsSuppressPattern);
      expect(content).not.toMatch(eslintDisablePattern);
    }
    const selfContent = readFileSync(resolve(process.cwd(), 'tests/boss-sim-unit.test.ts'), 'utf8');
    expect(findForbiddenTerm(selfContent)).toBeNull();
    expect(selfContent).not.toMatch(explicitAnyPattern);
    expect(selfContent).not.toMatch(tsSuppressPattern);
    expect(selfContent).not.toMatch(eslintDisablePattern);
  });
});
