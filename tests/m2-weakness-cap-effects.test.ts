import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  dischargePendingEcho,
  executeStructuredSkillEffects,
} from '../src/sim/battle/effects';
import {
  MAX_PASSIVE_DEPTH,
  triggerHitAndBreakPassives,
  triggerUnitPassives,
  type PassiveExecutionState,
} from '../src/sim/battle/passives';
import {
  STATUS_CORRODE,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  STATUS_WEAKNESS,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import type {
  ContentPack,
  CreatureInstance,
  SimEvent,
  SimSkillEffect,
  SkillDef,
} from '../src/sim/types';

function makeUnit(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'unit_1',
    speciesId: 'corrode_silt',
    element: 'water',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 80,
    maxHp: 80,
    shield: 0,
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

function makePassiveSkill(overrides: Partial<SkillDef> & Pick<SkillDef, 'id' | 'trigger' | 'effects'>): SkillDef {
  return {
    name: overrides.id,
    description: overrides.id,
    element: 'water',
    target: 'enemy_active',
    effect: 'apply_weakness',
    power: 0,
    cost: { type: 'none', amount: 0 },
    ...overrides,
  };
}

function withSkills(skills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...skills],
  };
}

describe('[M2-B-1] weaknessAttemptedTargetUids passthrough in effects.ts & passives.ts', () => {
  describe('1. Player structured skills & echo discharge record attempts on living 5/5-weakness enemies', () => {
    it('records target uid for apply_status (target & enemy_all) at 5/5 weakness cap while ignoring non-weakness statuses', () => {
      const player = makeUnit({ uid: 'player_1' });
      const enemyA = makeUnit({ uid: 'enemy_a', weakness: 5 });
      const enemyB = makeUnit({ uid: 'enemy_b', weakness: 5, row: 'back' });
      const events: SimEvent[] = [];
      const attemptedSingle = new Set<string>();

      const resSingle = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_weakness_single',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 2, target: 'target' },
        ],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemyA, enemyB],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events,
        weaknessAttemptedTargetUids: attemptedSingle,
      });

      expect(resSingle.enemies[0]!.weakness).toBe(5);
      expect(events.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
      expect(attemptedSingle.has('enemy_a')).toBe(true);
      expect(attemptedSingle.has('enemy_b')).toBe(false);

      const attemptedAll = new Set<string>();
      const eventsAll: SimEvent[] = [];
      const resAll = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_weakness_all',
        skillElement: 'water',
        skillTarget: 'enemy_all',
        targetIndices: [0, 1],
        effects: [
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' },
        ],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemyA, enemyB],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: eventsAll,
        weaknessAttemptedTargetUids: attemptedAll,
      });

      expect(resAll.enemies[0]!.weakness).toBe(5);
      expect(resAll.enemies[1]!.weakness).toBe(5);
      expect(eventsAll.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
      expect(attemptedAll.has('enemy_a')).toBe(true);
      expect(attemptedAll.has('enemy_b')).toBe(true);

      // Non-weakness status must NOT populate weaknessAttemptedTargetUids
      const attemptedNonWeak = new Set<string>();
      executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_corrode_only',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [
          { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 2, target: 'target' },
        ],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemyA],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        weaknessAttemptedTargetUids: attemptedNonWeak,
      });
      expect(attemptedNonWeak.size).toBe(0);
    });

    it('records target uid for detonate_status (from self & from target) with bonusEffect: weakness at 5/5 cap', () => {
      const playerWithEmber = setStatusStacks(makeUnit({ uid: 'player_1', atk: 12 }), STATUS_EMBER, 2);
      const enemyAtCap = setStatusStacks(
        makeUnit({ uid: 'enemy_det_self', hp: 120, maxHp: 120, weakness: 5 }),
        STATUS_CORRODE,
        2,
      );

      const attemptedSelfDet = new Set<string>();
      const eventsSelfDet: SimEvent[] = [];
      const resSelf = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_detonate_self_weak',
        skillElement: 'fire',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [
          {
            kind: 'detonate_status',
            statusId: STATUS_EMBER,
            from: 'self',
            consumeAll: true,
            powerPerStack: 20,
            bonusEffect: 'weakness',
          },
        ],
        partyMembers: [playerWithEmber],
        activeIndex: 0,
        enemies: [enemyAtCap],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: eventsSelfDet,
        weaknessAttemptedTargetUids: attemptedSelfDet,
      });

      expect(resSelf.enemies[0]!.hp).toBeGreaterThan(0);
      expect(resSelf.enemies[0]!.weakness).toBe(5);
      expect(eventsSelfDet.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
      expect(attemptedSelfDet.has('enemy_det_self')).toBe(true);

      const enemyTargetDet = setStatusStacks(
        makeUnit({ uid: 'enemy_det_target', hp: 120, maxHp: 120, weakness: 5 }),
        STATUS_CORRODE,
        2,
      );
      const attemptedTargetDet = new Set<string>();
      const eventsTargetDet: SimEvent[] = [];
      const resTarget = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_detonate_target_weak',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [
          {
            kind: 'detonate_status',
            statusId: STATUS_CORRODE,
            from: 'target',
            consumeAll: true,
            powerPerStack: 20,
            bonusEffect: 'weakness',
          },
        ],
        partyMembers: [makeUnit({ uid: 'player_1', atk: 12 })],
        activeIndex: 0,
        enemies: [enemyTargetDet],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: eventsTargetDet,
        weaknessAttemptedTargetUids: attemptedTargetDet,
      });

      expect(resTarget.enemies[0]!.hp).toBeGreaterThan(0);
      expect(resTarget.enemies[0]!.weakness).toBe(5);
      expect(eventsTargetDet.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
      expect(attemptedTargetDet.has('enemy_det_target')).toBe(true);
    });

    it('records enemy uid (and never caster uid) on shield break weakness via damage & strip_shield at 5/5 cap', () => {
      const player = makeUnit({ uid: 'player_1', atk: 20 });
      const enemyDmgBreak = makeUnit({
        uid: 'enemy_dmg_break',
        hp: 120,
        maxHp: 120,
        shield: 5,
        weakness: 5,
      });
      const attemptedDmgBreak = new Set<string>();
      const eventsDmgBreak: SimEvent[] = [];

      const resDmgBreak = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_break_damage',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [{ kind: 'damage', power: 60 }],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemyDmgBreak],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: eventsDmgBreak,
        breakWeaknessEnemyStacks: 1,
        breakWeaknessSelfStacks: 1,
        weaknessAttemptedTargetUids: attemptedDmgBreak,
      });

      expect(resDmgBreak.enemyShieldBroken).toBe(true);
      expect(resDmgBreak.enemies[0]!.hp).toBeGreaterThan(0);
      expect(resDmgBreak.enemies[0]!.weakness).toBe(5);
      expect(resDmgBreak.partyMembers[0]!.weakness).toBe(1);
      expect(attemptedDmgBreak.has('enemy_dmg_break')).toBe(true);
      expect(attemptedDmgBreak.has('player_1')).toBe(false);

      const enemyStripBreak = makeUnit({
        uid: 'enemy_strip_break',
        hp: 100,
        maxHp: 100,
        shield: 12,
        weakness: 5,
      });
      const attemptedStripBreak = new Set<string>();
      const resStripBreak = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_strip_break',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [{ kind: 'strip_shield' }],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemyStripBreak],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        breakWeaknessEnemyStacks: 2,
        breakWeaknessSelfStacks: 1,
        weaknessAttemptedTargetUids: attemptedStripBreak,
      });

      expect(resStripBreak.enemyShieldBroken).toBe(true);
      expect(resStripBreak.enemies[0]!.weakness).toBe(5);
      expect(resStripBreak.partyMembers[0]!.weakness).toBe(1);
      expect(attemptedStripBreak.has('enemy_strip_break')).toBe(true);
      expect(attemptedStripBreak.has('player_1')).toBe(false);
    });

    it('records enemy uid (and never player uid) when dischargePendingEcho breaks shield at 5/5 weakness cap', () => {
      const playerEcho = setStatusStacks(makeUnit({ uid: 'player_echo' }), STATUS_PENDING_ECHO, 15);
      const enemy = makeUnit({
        uid: 'enemy_echo_break',
        hp: 100,
        maxHp: 100,
        shield: 10,
        weakness: 5,
      });
      const attempted = new Set<string>();
      const events: SimEvent[] = [];

      const res = dischargePendingEcho({
        sourceSide: 'player',
        sourceIndex: 0,
        partyMembers: [playerEcho],
        activeIndex: 0,
        enemies: [enemy],
        enemyShieldBroken: false,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events,
        breakWeaknessEnemyStacks: 1,
        breakWeaknessSelfStacks: 1,
        weaknessAttemptedTargetUids: attempted,
      });

      expect(res.discharged).toBe(true);
      expect(res.enemyShieldBroken).toBe(true);
      expect(res.enemies[0]!.hp).toBeGreaterThan(0);
      expect(res.enemies[0]!.weakness).toBe(5);
      expect(res.partyMembers[0]!.weakness).toBe(1);
      expect(attempted.has('enemy_echo_break')).toBe(true);
      expect(attempted.has('player_echo')).toBe(false);
    });
  });

  describe('2. Safety guards: mid-cast caster death, dead target, self weakness, enemy->player weakness never record', () => {
    it('does not record if caster faints mid-skill before apply_status executes', () => {
      const player = makeUnit({ uid: 'player_fragile', hp: 10, maxHp: 80 });
      const enemy = makeUnit({ uid: 'enemy_thorns', hp: 100, maxHp: 100, weakness: 5 });
      const attempted = new Set<string>();

      const effects: SimSkillEffect[] = [
        { kind: 'damage', power: 40 },
        { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 2, target: 'target' },
      ];

      const res = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_midcast_ko',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects,
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        weaknessAttemptedTargetUids: attempted,
        onImmediateBreakOrHit: (snap) => ({
          ...snap,
          partyMembers: snap.partyMembers.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
          creaturesLost: snap.creaturesLost + 1,
          activeFainted: true,
        }),
      });

      expect(res.partyMembers[0]!.hp).toBe(0);
      expect(attempted.size).toBe(0);
    });

    it('does not record for already-dead enemy or enemy killed by shield-breaking hit / echo', () => {
      const player = makeUnit({ uid: 'player_1', atk: 40 });
      const deadEnemy = makeUnit({ uid: 'enemy_dead', hp: 0, maxHp: 80, weakness: 5 });
      const attemptedDead = new Set<string>();

      executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_dead_target',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 2, target: 'target' },
        ],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [deadEnemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        weaknessAttemptedTargetUids: attemptedDead,
      });
      expect(attemptedDead.size).toBe(0);

      // Enemy killed on the same hit that breaks shield must not record break weakness
      const fragileEnemy = makeUnit({
        uid: 'enemy_overkilled',
        hp: 5,
        maxHp: 80,
        shield: 3,
        weakness: 5,
      });
      const attemptedOverkill = new Set<string>();
      const resOverkill = executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_overkill_break',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [{ kind: 'damage', power: 100 }],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [fragileEnemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        breakWeaknessEnemyStacks: 2,
        weaknessAttemptedTargetUids: attemptedOverkill,
      });
      expect(resOverkill.enemies[0]!.hp).toBe(0);
      expect(attemptedOverkill.size).toBe(0);

      // Echo discharge killing enemy on shield break must not record
      const playerEcho = setStatusStacks(makeUnit({ uid: 'player_echo' }), STATUS_PENDING_ECHO, 50);
      const attemptedEchoKill = new Set<string>();
      const resEchoKill = dischargePendingEcho({
        sourceSide: 'player',
        sourceIndex: 0,
        partyMembers: [playerEcho],
        activeIndex: 0,
        enemies: [fragileEnemy],
        enemyShieldBroken: false,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        breakWeaknessEnemyStacks: 2,
        weaknessAttemptedTargetUids: attemptedEchoKill,
      });
      expect(resEchoKill.enemies[0]!.hp).toBe(0);
      expect(attemptedEchoKill.size).toBe(0);
    });

    it('does not record self or ally_all weakness applications', () => {
      const playerA = makeUnit({ uid: 'player_a', weakness: 5 });
      const playerB = makeUnit({ uid: 'player_b', weakness: 5, row: 'back' });
      const enemy = makeUnit({ uid: 'enemy_1', weakness: 5 });
      const attempted = new Set<string>();

      executeStructuredSkillEffects({
        casterSide: 'player',
        casterIndex: 0,
        skillId: 'test_self_and_ally_weakness',
        skillElement: 'fire',
        skillTarget: 'self',
        targetIndices: [0],
        effects: [
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'self' },
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'ally_all' },
        ],
        partyMembers: [playerA, playerB],
        activeIndex: 0,
        enemies: [enemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        weaknessAttemptedTargetUids: attempted,
      });

      expect(attempted.size).toBe(0);
    });

    it('does not record when enemy applies weakness to player (apply_status, detonate_status, or echo break)', () => {
      const player = setStatusStacks(
        makeUnit({ uid: 'player_1', hp: 120, maxHp: 120, shield: 5, weakness: 5 }),
        STATUS_CORRODE,
        2,
      );
      const enemy = setStatusStacks(
        setStatusStacks(
          makeUnit({ uid: 'enemy_caster', atk: 12 }),
          STATUS_EMBER,
          2,
        ),
        STATUS_PENDING_ECHO,
        15,
      );
      const attempted = new Set<string>();

      executeStructuredSkillEffects({
        casterSide: 'enemy',
        casterIndex: 0,
        skillId: 'test_enemy_weakness',
        skillElement: 'water',
        skillTarget: 'enemy_active',
        targetIndices: [0],
        effects: [
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 2, target: 'target' },
          { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'enemy_all' },
          {
            kind: 'detonate_status',
            statusId: STATUS_EMBER,
            from: 'self',
            consumeAll: true,
            powerPerStack: 15,
            bonusEffect: 'weakness',
          },
          {
            kind: 'detonate_status',
            statusId: STATUS_CORRODE,
            from: 'target',
            consumeAll: true,
            powerPerStack: 15,
            bonusEffect: 'weakness',
          },
        ],
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemy],
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        breakWeaknessEnemyStacks: 2,
        weaknessAttemptedTargetUids: attempted,
      });

      dischargePendingEcho({
        sourceSide: 'enemy',
        sourceIndex: 0,
        partyMembers: [player],
        activeIndex: 0,
        enemies: [enemy],
        enemyShieldBroken: false,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        events: [],
        breakWeaknessEnemyStacks: 2,
        weaknessAttemptedTargetUids: attempted,
      });

      expect(attempted.size).toBe(0);
    });
  });

  describe('3. triggerUnitPassives passthrough (on_enter, on_hit, on_turn_end, cost & depth guards)', () => {
    const passiveEnter = makePassiveSkill({
      id: 'p_enter_weak',
      trigger: 'on_enter',
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'target' }],
    });
    const passiveHit = makePassiveSkill({
      id: 'p_hit_weak',
      trigger: 'on_hit',
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'target' }],
    });
    const passiveTurnEnd = makePassiveSkill({
      id: 'p_turn_end_weak',
      trigger: 'on_turn_end',
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'target' }],
    });
    const passiveExpensive = makePassiveSkill({
      id: 'p_costly_weak',
      trigger: 'on_turn_end',
      cost: { type: 'charge', amount: 3 },
      effects: [{ kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'target' }],
    });
    const enemyHitTriggerPassive = makePassiveSkill({
      id: 'e_turn_end_poke',
      trigger: 'on_turn_end',
      effects: [
        { kind: 'damage', power: 20 },
        { kind: 'apply_status', statusId: STATUS_WEAKNESS, stacks: 1, target: 'target' },
      ],
    });
    const testContent = withSkills([
      passiveEnter,
      passiveHit,
      passiveTurnEnd,
      passiveExpensive,
      enemyHitTriggerPassive,
    ]);

    function makePassiveState(
      partyMembers: readonly CreatureInstance[],
      enemies: readonly CreatureInstance[],
      weaknessAttemptedTargetUids: Set<string>,
    ): PassiveExecutionState {
      return {
        partyMembers,
        activeIndex: 0,
        enemies,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        damageDealt: 0,
        damageTaken: 0,
        creaturesLost: 0,
        activeFainted: false,
        events: [],
        onHitTriggeredUids: new Set<string>(),
        weaknessAttemptedTargetUids,
      };
    }

    it('records 5/5 enemy weakness attempts for player on_enter, on_hit, and on_turn_end passives', () => {
      for (const [trigger, skillId] of [
        ['on_enter', 'p_enter_weak'],
        ['on_hit', 'p_hit_weak'],
        ['on_turn_end', 'p_turn_end_weak'],
      ] as const) {
        const player = makeUnit({ uid: 'player_passive', skillIds: [skillId] });
        const enemy = makeUnit({ uid: `enemy_${trigger}`, weakness: 5 });
        const attempted = new Set<string>();
        const state = makePassiveState([player], [enemy], attempted);

        const next = triggerUnitPassives({
          state,
          ownerSide: 'player',
          ownerIndex: 0,
          trigger,
          primaryOpponentIndex: 0,
          depth: 0,
          content: testContent,
        });

        expect(next.enemies[0]!.weakness).toBe(5);
        expect(next.events.filter((e) => e.type === 'weakness_applied')).toHaveLength(0);
        expect(attempted.has(`enemy_${trigger}`)).toBe(true);
      }
    });

    it('preserves weaknessAttemptedTargetUids through nested onImmediateBreakOrHit cascade (enemy passive -> player on_hit counter)', () => {
      const player = makeUnit({
        uid: 'player_counter',
        hp: 100,
        maxHp: 100,
        weakness: 5,
        skillIds: ['p_hit_weak'],
      });
      const enemy = makeUnit({
        uid: 'enemy_poker',
        hp: 100,
        maxHp: 100,
        weakness: 5,
        skillIds: ['e_turn_end_poke'],
      });
      const attempted = new Set<string>();
      const state = makePassiveState([player], [enemy], attempted);

      const next = triggerUnitPassives({
        state,
        ownerSide: 'enemy',
        ownerIndex: 0,
        trigger: 'on_turn_end',
        primaryOpponentIndex: 0,
        depth: 0,
        content: testContent,
      });

      expect(next.damageTaken).toBeGreaterThan(0);
      // Player's on_hit passive triggered via onImmediateBreakOrHit and attempted weakness on enemy
      expect(attempted.has('enemy_poker')).toBe(true);
      // Enemy's own apply_status weakness against player must NOT be recorded
      expect(attempted.has('player_counter')).toBe(false);
    });

    it('does not record when passive cost is unaffordable, depth exceeds MAX_PASSIVE_DEPTH, or enemy owns the passive', () => {
      // Unaffordable charge cost (charge: 1 < cost: 3)
      const poorPlayer = makeUnit({ uid: 'player_poor', charge: 1, skillIds: ['p_costly_weak'] });
      const enemy = makeUnit({ uid: 'enemy_target', weakness: 5 });
      const attemptedCost = new Set<string>();
      triggerUnitPassives({
        state: makePassiveState([poorPlayer], [enemy], attemptedCost),
        ownerSide: 'player',
        ownerIndex: 0,
        trigger: 'on_turn_end',
        primaryOpponentIndex: 0,
        depth: 0,
        content: testContent,
      });
      expect(attemptedCost.size).toBe(0);

      // Depth exceeds MAX_PASSIVE_DEPTH
      const richPlayer = makeUnit({ uid: 'player_deep', charge: 4, skillIds: ['p_turn_end_weak'] });
      const attemptedDepth = new Set<string>();
      triggerUnitPassives({
        state: makePassiveState([richPlayer], [enemy], attemptedDepth),
        ownerSide: 'player',
        ownerIndex: 0,
        trigger: 'on_turn_end',
        primaryOpponentIndex: 0,
        depth: MAX_PASSIVE_DEPTH + 1,
        content: testContent,
      });
      expect(attemptedDepth.size).toBe(0);

      // Enemy passive applying weakness to player must never record
      const enemyPassiveOwner = makeUnit({ uid: 'enemy_passive', skillIds: ['p_enter_weak'] });
      const playerTarget = makeUnit({ uid: 'player_victim', weakness: 5 });
      const attemptedEnemy = new Set<string>();
      triggerUnitPassives({
        state: makePassiveState([playerTarget], [enemyPassiveOwner], attemptedEnemy),
        ownerSide: 'enemy',
        ownerIndex: 0,
        trigger: 'on_enter',
        primaryOpponentIndex: 0,
        depth: 0,
        content: testContent,
      });
      expect(attemptedEnemy.size).toBe(0);

      // triggerHitAndBreakPassives at depth > MAX_PASSIVE_DEPTH must not record
      const attemptedCascadeDepth = new Set<string>();
      const hitPlayer = makeUnit({ uid: 'player_hit_deep', skillIds: ['p_hit_weak'] });
      triggerHitAndBreakPassives({
        state: makePassiveState([hitPlayer], [enemy], attemptedCascadeDepth),
        attackerSide: 'enemy',
        attackerIndex: 0,
        brokenTargetIndices: [],
        damagedTargetIndices: [0],
        depth: MAX_PASSIVE_DEPTH + 1,
        content: testContent,
      });
      expect(attemptedCascadeDepth.size).toBe(0);
    });
  });
});
