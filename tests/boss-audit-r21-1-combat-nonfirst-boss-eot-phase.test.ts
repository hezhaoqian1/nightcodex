import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createInitialBattleState } from '../src/sim/battle/combat';
import {
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import {
  getBossArchetypeSpec,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
} from '../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';

function withExtraSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function makeUnit(
  overrides: Partial<CreatureInstance> & { readonly uid: string },
): CreatureInstance {
  return {
    speciesId: 'corrode_silt',
    element: 'metal',
    clan: 'corrode',
    row: 'front',
    level: 5,
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 20,
    def: 5,
    spd: 10,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['test_r21_idle_charge'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBossCharge(
  archetypeId: BossArchetypeId,
  phase: 1 | 2 | 3,
  remainingTurns = 2,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId);
  if (spec === undefined) {
    throw new Error(`Missing boss spec for ${archetypeId}`);
  }
  const chargeSpec = spec.phaseCharges[phase];
  if (chargeSpec === undefined) {
    throw new Error(`Missing phase ${String(phase)} charge spec for ${archetypeId}`);
  }
  return {
    ultimateId: chargeSpec.ultimateId,
    element: chargeSpec.element,
    targetRow: chargeSpec.targetRow,
    basePower: chargeSpec.basePower,
    pierceShield: chargeSpec.pierceShield,
    remainingTurns,
    totalTurns: chargeSpec.chargeTurns,
    interruptKinds: [...chargeSpec.interruptKinds],
    ...(chargeSpec.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: chargeSpec.interruptMinWeakness }
      : {}),
    backlashDamageBp: chargeSpec.backlashDamageBp,
    backlashWeakness: chargeSpec.backlashWeakness,
    backlashVulnerable: chargeSpec.backlashVulnerable,
    ...(chargeSpec.applyCorrode !== undefined ? { applyCorrode: chargeSpec.applyCorrode } : {}),
    ...(chargeSpec.applySeal !== undefined ? { applySeal: chargeSpec.applySeal } : {}),
    ...(chargeSpec.applyWeakness !== undefined ? { applyWeakness: chargeSpec.applyWeakness } : {}),
    ...(chargeSpec.applyVulnerable !== undefined
      ? { applyVulnerable: chargeSpec.applyVulnerable }
      : {}),
    ...(chargeSpec.applySelfEmber !== undefined
      ? { applySelfEmber: chargeSpec.applySelfEmber }
      : {}),
  };
}

function makeBattleRunState(params: {
  readonly partyMembers: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly enemies: readonly CreatureInstance[];
  readonly bossState?: BossBattleState;
  readonly content: ContentPack;
  readonly floor?: number;
}): RunState {
  const floor = params.floor ?? 5;
  const base = createRun(92101, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: [],
    content: params.content,
    maxFloors: 5,
  });
  const encounter: EncounterNode = {
    id: params.bossState !== undefined ? `enc_test_${params.bossState.archetypeId}` : 'enc_test_std',
    speciesId: params.enemies[1]?.speciesId ?? params.enemies[0]?.speciesId ?? 'corrode_fume',
    pos: { x: 1, y: 1 },
    tier: params.bossState !== undefined ? 'boss' : 'common',
    aiState: 'idle',
    aggroRadius: 0,
    resolved: false,
  };
  const party = {
    ...base.party,
    members: params.partyMembers,
    activeIndex: params.activeIndex ?? 0,
  };
  const battle = createInitialBattleState(
    encounter,
    params.enemies,
    party,
    base.floorHostility,
    params.content,
    base.relics,
  );
  return {
    ...base,
    floor,
    phase: 'battle',
    party,
    dungeon: {
      ...base.dungeon,
      encounters: [encounter],
    },
    battle: {
      ...battle,
      turn: 2,
      ...(params.bossState !== undefined ? { bossState: params.bossState } : {}),
    },
    lastEvents: [],
  };
}

const TEST_IDLE_CHARGE: SkillDef = {
  id: 'test_r21_idle_charge',
  name: '静息蓄势',
  description: '回复 1 点充能，不造成伤害也不施盾。',
  element: 'earth',
  trigger: 'active',
  target: 'self',
  effect: 'buff_atk',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'gain_charge', amount: 1 }],
};

const TEST_ON_HIT_AOE_COUNTER: SkillDef = {
  id: 'test_r21_on_hit_aoe_counter',
  name: '逆浪反震',
  description: '受击扣血时对敌方全阵造成穿盾反击伤害。',
  element: 'earth',
  trigger: 'on_hit',
  target: 'enemy_all',
  effect: 'damage',
  power: 28,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 28, pierceShield: true }],
};

const TEST_ESCORT_ON_BREAK_TAP: SkillDef = {
  id: 'test_r21_escort_on_break_tap',
  name: '碎盾追袭',
  description: '破盾后追加一次穿盾轻击，触发目标受击被动。',
  element: 'fire',
  trigger: 'on_break',
  target: 'enemy_active',
  effect: 'damage',
  power: 8,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 8, pierceShield: true }],
};

const TEST_ON_ENTER_AOE_BURST: SkillDef = {
  id: 'test_r21_on_enter_aoe_burst',
  name: '入阵惊雷',
  description: '入场时对敌方全阵造成穿盾伤害。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 28,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 28, pierceShield: true }],
};

describe('R21 #1 [P1] Enemy EOT loop runs mid-loop runBossPostAction for non-first bossUid', () => {
  it('cleanses pre-existing corrode BEFORE i=1 ticks corrode against shielded non-first boss (Failure Mode 1: no corrode chip or spurious shield_broken)', () => {
    const content = withExtraSkills([TEST_IDLE_CHARGE, TEST_ON_HIT_AOE_COUNTER]);
    // f5_abyss_fume P1->P2 at 7000bp (140/200): shieldGain=40, cleanseDebuffs=true.
    // Starting with shield=50 (> 40), pre-cleanse corrode (3 stacks) would chip shield below 50 and emit status_damage.
    const escort = makeUnit({
      uid: 'escort_mode1_i0',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 12,
      def: 4,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
    });
    const boss = makeUnit({
      uid: 'boss_shielded_mode1_i1',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 50,
      atk: 18,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [{ id: STATUS_CORRODE, stacks: 3, duration: 0 }],
    });
    const player = makeUnit({
      uid: 'player_counter_mode1',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 26,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [escort, boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    // Pre-cleanse corrode must NOT tick against boss's 50 shield.
    const bossCorrodeTicks = next.lastEvents.filter(
      (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === STATUS_CORRODE,
    );
    expect(bossCorrodeTicks).toHaveLength(0);

    const finalBoss = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(next.battle?.bossState?.phase).toBe(2);
    expect(finalBoss?.hp).toBe(140);
    // Math.max(prevShield=50, shieldGain=40) === 50 preserved intact!
    expect(finalBoss?.shield).toBe(50);
    expect(getStatusStacks(finalBoss!, STATUS_CORRODE)).toBe(0);
  });

  it('transitions non-first f5_abyss_fume (i=1) after escort (i=0) corrode_seep triggers player on_hit counter, BEFORE boss ticks corrode, runs P1 corrode_seep, or discharges pending_echo', () => {
    const content = withExtraSkills([TEST_IDLE_CHARGE, TEST_ON_HIT_AOE_COUNTER]);
    // f5_abyss_fume P1->P2 at 7000bp (140/200): shieldGain=40, cleanseDebuffs=true, shiftElementTo='water',
    // phaseSkillIds=['corrode_spout', 'seal_frost_mark', 'corrode_miasma'] (removes P1 corrode_seep).
    const escort = makeUnit({
      uid: 'escort_i0',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 12,
      def: 4,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
    });
    const boss = makeUnit({
      uid: 'boss_abyss_fume_i1',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 18,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [
        { id: STATUS_CORRODE, stacks: 3, duration: 0 },
        { id: STATUS_PENDING_ECHO, stacks: 15, duration: 0 },
      ],
    });
    const player = makeUnit({
      uid: 'player_counter',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 26,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [escort, boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const replay = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(stateHash(next)).toBe(stateHash(replay));
    expect(next.battle).not.toBeNull();

    const escortSeepIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === escort.uid && ev.skillId === 'corrode_seep',
    );
    const counterHitBossIdx = next.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === player.uid &&
        ev.targetUid === boss.uid &&
        ev.skillId === TEST_ON_HIT_AOE_COUNTER.id,
    );
    const phaseChangedIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 1 && ev.toPhase === 2,
    );

    expect(escortSeepIdx).toBeGreaterThanOrEqual(0);
    expect(counterHitBossIdx).toBeGreaterThan(escortSeepIdx);
    expect(phaseChangedIdx).toBeGreaterThan(counterHitBossIdx);

    // Mode 1: Boss must NOT tick pre-cleanse corrode against its HP or P2 shield.
    const bossCorrodeTicks = next.lastEvents.filter(
      (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === STATUS_CORRODE,
    );
    expect(bossCorrodeTicks).toHaveLength(0);

    // Mode 2: Boss must NOT execute P1 corrode_seep (removed by P2 phaseSkillIds) or discharge pre-cleanse pending_echo.
    const bossSeepEvents = next.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'corrode_seep',
    );
    expect(bossSeepEvents).toHaveLength(0);

    const bossEchoEvents = next.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'echo_discharge',
    );
    expect(bossEchoEvents).toHaveLength(0);

    const finalBoss = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(finalBoss).toBeDefined();
    expect(next.battle?.bossState?.phase).toBe(2);
    expect(finalBoss?.hp).toBe(140);
    expect(finalBoss?.shield).toBe(40);
    expect(finalBoss?.element).toBe('water');
    expect(finalBoss?.skillIds).toEqual(['corrode_spout', 'seal_frost_mark', 'corrode_miasma']);
    expect(getStatusStacks(finalBoss!, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(finalBoss!, STATUS_PENDING_ECHO)).toBe(0);
  });

  it('skips dead escort pending_echo AND resolves clear_adds interrupt + P1->P2 transition when player on_hit counter kills escort (i=0) mid-EOT', () => {
    const content = withExtraSkills([TEST_IDLE_CHARGE, TEST_ON_HIT_AOE_COUNTER]);
    const escort = makeUnit({
      uid: 'escort_fragile_i0',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'front',
      hp: 10,
      maxHp: 100,
      atk: 12,
      def: 2,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 25, duration: 0 }],
    });
    const boss = makeUnit({
      uid: 'boss_abyss_fume_clear_i1',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 18,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [
        { id: STATUS_CORRODE, stacks: 3, duration: 0 },
        { id: STATUS_PENDING_ECHO, stacks: 18, duration: 0 },
      ],
    });
    const player = makeUnit({
      uid: 'player_counter_kill',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 26,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 1,
      summonCount: 0,
      charge: makeBossCharge('f5_abyss_fume', 1, 2),
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [escort, boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    // Dead escort must NOT discharge pending_echo after dying to the counter.
    const escortEchoEvents = next.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === escort.uid && ev.skillId === 'echo_discharge',
    );
    expect(escortEchoEvents).toHaveLength(0);

    // Boss must interrupt via clear_adds AND transition P1->P2 before i=1 runs.
    const interruptIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_charge_interrupted' && ev.bossUid === boss.uid && ev.reason === 'clear_adds',
    );
    const phaseIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    expect(phaseIdx).toBeGreaterThan(interruptIdx);

    // Boss must NOT tick pre-cleanse corrode, run P1 corrode_seep, or discharge pending_echo.
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === STATUS_CORRODE,
      ),
    ).toHaveLength(0);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'corrode_seep',
      ),
    ).toHaveLength(0);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'echo_discharge',
      ),
    ).toHaveLength(0);

    const finalEscort = next.battle?.enemies.find((e) => e.uid === escort.uid);
    const finalBoss = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(finalEscort?.hp).toBe(0);
    expect(finalBoss?.hp).toBe(140);
    expect(finalBoss?.shield).toBe(40);
    expect(next.battle?.bossState?.phase).toBe(2);
    expect(next.battle?.bossState?.charge).toBeNull();
    // Same-turn interrupt backlash vulnerable (2) survives P1->P2 cleanse AND EOT decay.
    expect(getStatusStacks(finalBoss!, STATUS_VULNERABLE)).toBe(2);
  });

  it('transitions non-first boss (i=1) after escort (i=0) pending_echo -> echoBreak -> player on_hit counter BEFORE i=1 executes', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_HIT_AOE_COUNTER,
      TEST_ESCORT_ON_BREAK_TAP,
    ]);
    const escort = makeUnit({
      uid: 'escort_echo_break_i0',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 12,
      def: 4,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ESCORT_ON_BREAK_TAP.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 15, duration: 0 }],
    });
    const boss = makeUnit({
      uid: 'boss_echo_break_i1',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 18,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [
        { id: STATUS_CORRODE, stacks: 3, duration: 0 },
        { id: STATUS_PENDING_ECHO, stacks: 14, duration: 0 },
      ],
    });
    const player = makeUnit({
      uid: 'player_shield_counter',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 10,
      atk: 26,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [escort, boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    const escortEchoIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === escort.uid && ev.skillId === 'echo_discharge',
    );
    const onBreakIdx = next.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === escort.uid &&
        ev.skillId === TEST_ESCORT_ON_BREAK_TAP.id,
    );
    const phaseIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 1 && ev.toPhase === 2,
    );

    expect(escortEchoIdx).toBeGreaterThanOrEqual(0);
    expect(onBreakIdx).toBeGreaterThan(escortEchoIdx);
    expect(phaseIdx).toBeGreaterThan(onBreakIdx);

    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === STATUS_CORRODE,
      ),
    ).toHaveLength(0);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'corrode_seep',
      ),
    ).toHaveLength(0);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'echo_discharge',
      ),
    ).toHaveLength(0);

    const finalBoss = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(next.battle?.bossState?.phase).toBe(2);
    expect(finalBoss?.hp).toBe(140);
    expect(finalBoss?.shield).toBe(40);
    expect(finalBoss?.skillIds).toEqual(['corrode_spout', 'seal_frost_mark', 'corrode_miasma']);
  });

  it('transitions non-first boss (i=1) after escort (i=0) pending_echo KOs active player and promoted bench unit on_enter pushes boss to P1->P2 BEFORE i=1 executes', () => {
    const content = withExtraSkills([TEST_IDLE_CHARGE, TEST_ON_ENTER_AOE_BURST]);
    const escort = makeUnit({
      uid: 'escort_echo_ko_i0',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'front',
      hp: 150,
      maxHp: 150,
      atk: 12,
      def: 4,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 20, duration: 0 }],
    });
    const boss = makeUnit({
      uid: 'boss_echo_enter_i1',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 18,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [
        { id: STATUS_CORRODE, stacks: 3, duration: 0 },
        { id: STATUS_PENDING_ECHO, stacks: 12, duration: 0 },
      ],
    });
    const activeLead = makeUnit({
      uid: 'player_fragile_lead',
      element: 'earth',
      row: 'front',
      hp: 10,
      maxHp: 150,
      shield: 0,
      atk: 20,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const benchRepl = makeUnit({
      uid: 'player_bench_enter',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 5,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_AOE_BURST.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [activeLead, benchRepl],
      activeIndex: 0,
      enemies: [escort, boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    const enterHitBossIdx = next.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === benchRepl.uid &&
        ev.targetUid === boss.uid &&
        ev.skillId === TEST_ON_ENTER_AOE_BURST.id,
    );
    const phaseIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    expect(enterHitBossIdx).toBeGreaterThanOrEqual(0);
    expect(phaseIdx).toBeGreaterThan(enterHitBossIdx);

    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === STATUS_CORRODE,
      ),
    ).toHaveLength(0);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'corrode_seep',
      ),
    ).toHaveLength(0);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'echo_discharge',
      ),
    ).toHaveLength(0);

    const finalBoss = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(next.battle?.bossState?.phase).toBe(2);
    expect(finalBoss?.hp).toBe(140);
    expect(finalBoss?.shield).toBe(40);
  });

  it('cleanses boss pending_echo BEFORE discharge when boss-first (i=0) own EOT passive triggers player on_hit counter into P1->P2', () => {
    const content = withExtraSkills([TEST_IDLE_CHARGE, TEST_ON_HIT_AOE_COUNTER]);
    const boss = makeUnit({
      uid: 'boss_first_i0',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 18,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, 'corrode_seep'],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 22, duration: 0 }],
    });
    const player = makeUnit({
      uid: 'player_counter_boss_first',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 26,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    expect(next.battle?.bossState?.phase).toBe(2);
    expect(
      next.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss.uid && ev.skillId === 'echo_discharge',
      ),
    ).toHaveLength(0);
    const finalBoss = next.battle?.enemies.find((e) => e.uid === boss.uid);
    expect(getStatusStacks(finalBoss!, STATUS_PENDING_ECHO)).toBe(0);
  });
});

const TEST_ENEMY_EOT_PIERCE_R22: SkillDef = {
  id: 'test_r22_enemy_eot_pierce',
  name: '末息暗刺',
  description: '回合末对敌方主战造成 10 点穿盾伤害。',
  element: 'fire',
  trigger: 'on_turn_end',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10, pierceShield: true }],
};

const TEST_PLAYER_ON_HIT_LOCK_AND_VULN_R22: SkillDef = {
  id: 'test_r22_player_on_hit_lock_and_vuln',
  name: '受击锁息兼易伤',
  description: '受击时对敌全体施加 1 层封能与 1 层易伤。',
  element: 'metal',
  trigger: 'on_hit',
  target: 'enemy_all',
  effect: 'apply_status',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'enemy_all' },
    { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'enemy_all' },
  ],
};

const TEST_BOSS_ON_HIT_LETHAL_COUNTER: SkillDef = {
  id: 'test_r22_boss_on_hit_lethal_counter',
  name: '反噬烈焰',
  description: '受击扣血时对敌方主战造成 35 点穿盾反击。',
  element: 'fire',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'damage',
  power: 35,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 35, pierceShield: true }],
};

const TEST_ON_ENTER_HEAVY_PIERCE: SkillDef = {
  id: 'test_r22_on_enter_heavy_pierce',
  name: '入阵破甲斩',
  description: '入场时对敌主目标造成 45 点穿盾伤害。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45, pierceShield: true }],
};

const TEST_ON_ENTER_LOCK_TAP: SkillDef = {
  id: 'test_r22_on_enter_lock_tap',
  name: '入阵封息刺',
  description: '入场时对敌主目标施加 1 层封能并造成 6 点穿盾伤害。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 6,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'target' },
    { kind: 'damage', power: 6, pierceShield: true },
  ],
};

describe('R22 #5 [P2] Harmonized per-enemy boss EOT decay matches non-boss parity with zero double-decay', () => {
  it('decays enemies[0] unprotected vulnerable=1 at end of i=0 BEFORE enemies[1] EOT counter hits enemies[0] (1.0x vs 1.25x parity)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ENEMY_EOT_PIERCE_R22,
      TEST_ON_HIT_AOE_COUNTER,
    ]);
    const makePair = (withBoss: boolean): RunState => {
      const enemy0 = makeUnit({
        uid: 'boss_kiln_r22_5_i0',
        speciesId: 'ember_kiln',
        element: 'earth',
        clan: 'ember',
        row: 'front',
        hp: 195,
        maxHp: 200,
        shield: 0,
        atk: 12,
        def: 5,
        spd: 12,
        skillIds: [TEST_IDLE_CHARGE.id],
        statuses: [{ id: STATUS_VULNERABLE, stacks: 1, duration: 0 }],
      });
      const enemy1 = makeUnit({
        uid: 'add_r22_5_i1',
        speciesId: 'corrode_silt',
        element: 'metal',
        row: 'back',
        hp: 150,
        maxHp: 150,
        shield: 0,
        atk: 12,
        def: 5,
        spd: 8,
        skillIds: [TEST_IDLE_CHARGE.id, TEST_ENEMY_EOT_PIERCE_R22.id],
      });
      const player = makeUnit({
        uid: 'player_r22_5_counter',
        element: 'metal',
        row: 'front',
        hp: 260,
        maxHp: 260,
        shield: 0,
        atk: 26,
        def: 5,
        spd: 30,
        skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
      });
      const bossState: BossBattleState | undefined = withBoss
        ? {
            archetypeId: 'f3_kiln',
            bossUid: enemy0.uid,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          }
        : undefined;
      return makeBattleRunState({
        partyMembers: [player],
        enemies: [enemy0, enemy1],
        ...(bossState !== undefined ? { bossState } : {}),
        content,
        floor: 3,
      });
    };

    const bossStart = makePair(true);
    const stdStart = makePair(false);
    const bossRes = step(bossStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const bossReplay = step(bossStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const stdRes = step(stdStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);

    expect(stateHash(bossRes)).toBe(stateHash(bossReplay));
    expect(bossRes.battle).not.toBeNull();
    expect(stdRes.battle).not.toBeNull();

    const bossCounterEv = bossRes.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.targetUid === 'boss_kiln_r22_5_i0' &&
        ev.skillId === TEST_ON_HIT_AOE_COUNTER.id,
    );
    const stdCounterEv = stdRes.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.targetUid === 'boss_kiln_r22_5_i0' &&
        ev.skillId === TEST_ON_HIT_AOE_COUNTER.id,
    );
    expect(bossCounterEv).toBeDefined();
    expect(stdCounterEv).toBeDefined();
    if (bossCounterEv?.type === 'attack_resolved' && stdCounterEv?.type === 'attack_resolved') {
      // Exact 1.0x parity with non-boss (boss[0] decayed vulnerable 1->0 at end of i=0, NOT stale 1.25x!)
      expect(bossCounterEv.damage).toBe(stdCounterEv.damage);
    }

    const bossAfter = bossRes.battle!.enemies.find((e) => e.uid === 'boss_kiln_r22_5_i0')!;
    const stdAfter = stdRes.battle!.enemies.find((e) => e.uid === 'boss_kiln_r22_5_i0')!;
    expect(bossAfter.hp).toBe(stdAfter.hp);
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(0);
  });

  it('decays escort[0] unprotected vulnerable=1 at end of i=0 BEFORE non-first boss[1] EOT counter hits escort[0] (1.0x parity)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ENEMY_EOT_PIERCE_R22,
      TEST_ON_HIT_AOE_COUNTER,
    ]);
    const makePair = (withBoss: boolean): RunState => {
      const escort = makeUnit({
        uid: 'escort_r22_5_i0',
        speciesId: 'corrode_silt',
        element: 'metal',
        row: 'front',
        hp: 150,
        maxHp: 150,
        shield: 0,
        atk: 12,
        def: 5,
        spd: 12,
        skillIds: [TEST_IDLE_CHARGE.id],
        statuses: [{ id: STATUS_VULNERABLE, stacks: 1, duration: 0 }],
      });
      const boss = makeUnit({
        uid: 'boss_kiln_r22_5_i1',
        speciesId: 'ember_kiln',
        element: 'earth',
        clan: 'ember',
        row: 'front',
        hp: 195,
        maxHp: 200,
        shield: 0,
        atk: 12,
        def: 5,
        spd: 8,
        skillIds: [TEST_IDLE_CHARGE.id, TEST_ENEMY_EOT_PIERCE_R22.id],
      });
      const player = makeUnit({
        uid: 'player_r22_5_escort_counter',
        element: 'metal',
        row: 'front',
        hp: 260,
        maxHp: 260,
        shield: 0,
        atk: 26,
        def: 5,
        spd: 30,
        skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
      });
      const bossState: BossBattleState | undefined = withBoss
        ? {
            archetypeId: 'f3_kiln',
            bossUid: boss.uid,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          }
        : undefined;
      return makeBattleRunState({
        partyMembers: [player],
        enemies: [escort, boss],
        ...(bossState !== undefined ? { bossState } : {}),
        content,
        floor: 3,
      });
    };

    const bossRes = step(makePair(true), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const stdRes = step(makePair(false), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const bossEscortHit = bossRes.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.targetUid === 'escort_r22_5_i0' &&
        ev.skillId === TEST_ON_HIT_AOE_COUNTER.id,
    );
    const stdEscortHit = stdRes.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.targetUid === 'escort_r22_5_i0' &&
        ev.skillId === TEST_ON_HIT_AOE_COUNTER.id,
    );
    expect(bossEscortHit).toBeDefined();
    expect(stdEscortHit).toBeDefined();
    if (bossEscortHit?.type === 'attack_resolved' && stdEscortHit?.type === 'attack_resolved') {
      expect(bossEscortHit.damage).toBe(stdEscortHit.damage);
    }
    const bossEscortAfter = bossRes.battle!.enemies.find((e) => e.uid === 'escort_r22_5_i0')!;
    expect(getStatusStacks(bossEscortAfter, STATUS_VULNERABLE)).toBe(0);
  });

  it('does NOT double-decay enemies[0] multi-stack vulnerable=2 and charge_lock=2 across in-loop and post-loop passes', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ENEMY_EOT_PIERCE_R22,
      TEST_ON_HIT_AOE_COUNTER,
    ]);
    const boss = makeUnit({
      uid: 'boss_kiln_r22_5_no_double',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 195,
      maxHp: 200,
      shield: 0,
      atk: 12,
      def: 5,
      spd: 12,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [
        { id: STATUS_VULNERABLE, stacks: 2, duration: 0 },
        { id: STATUS_CHARGE_LOCK, stacks: 2, duration: 0 },
      ],
    });
    const add = makeUnit({
      uid: 'add_r22_5_no_double',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'back',
      hp: 150,
      maxHp: 150,
      shield: 0,
      atk: 12,
      def: 5,
      spd: 8,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ENEMY_EOT_PIERCE_R22.id],
    });
    const player = makeUnit({
      uid: 'player_r22_5_no_double',
      element: 'metal',
      row: 'front',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 26,
      def: 5,
      spd: 30,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_HIT_AOE_COUNTER.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [boss, add],
      bossState,
      content,
      floor: 3,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(1);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(1);
  });

  it('compound: boss[0] starts with vulnerable=2 (decayed once at i=0 -> 1) and add[1] EOT applies charge_lock=1 + vulnerable=1 + interrupt (+2 protected) -> ends with vulnerable=4 and fresh charge_lock=1 ([R23-1] no redundant post-loop decay)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ENEMY_EOT_PIERCE_R22,
      TEST_PLAYER_ON_HIT_LOCK_AND_VULN_R22,
    ]);
    const boss = makeUnit({
      uid: 'boss_kiln_r22_5_compound',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 190,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_VULNERABLE, stacks: 2, duration: 0 }],
    });
    const add = makeUnit({
      uid: 'add_r22_5_compound',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 8,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ENEMY_EOT_PIERCE_R22.id],
    });
    const player = makeUnit({
      uid: 'player_r22_5_compound',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_PLAYER_ON_HIT_LOCK_AND_VULN_R22.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 1,
      summonCount: 0,
      charge: makeBossCharge('f3_kiln', 1, 2),
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [boss, add],
      bossState,
      content,
      floor: 3,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    const addAfter = next.battle!.enemies.find((e) => e.uid === add.uid)!;
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(4);
    // [R23-1]: boss[0] already ran its own EOT decay at i=0, so fresh charge_lock=1 applied during i=1 (add[1] EOT) survives instead of being wiped by a redundant post-loop pass.
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(1);
    expect(getStatusStacks(addAfter, STATUS_VULNERABLE)).toBe(0);
    expect(getStatusStacks(addAfter, STATUS_CHARGE_LOCK)).toBe(0);
  });
});

describe('R22 #4 [P2] Free-switch handleBattleSwitch resolves boss post-action per while-loop iteration', () => {
  it('transitions boss P1->P2 after Ally A on_enter + counter KO BEFORE auto-promoted Ally B on_enter hits the Phase 2 boss (unclamped P2 floor)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_AOE_BURST,
      TEST_ON_ENTER_HEAVY_PIERCE,
      TEST_BOSS_ON_HIT_LETHAL_COUNTER,
    ]);
    // f5_abyss_fume P1->P2 at 7000bp (140/200): shieldGain=40, shiftElementTo='water', summon='corrode_moss';
    // P2->P3 at 4500bp (90/200).
    // Ally A (hp=10) on_enter pushes boss 145->140 (clamped at P1 floor), then boss on_hit counter KOs Ally A.
    // Per-iteration resolveBossPostAction MUST transition P1->P2 BEFORE Ally B enters so Ally B's pierce hits P2 boss below 140!
    const boss = makeUnit({
      uid: 'boss_f5_r22_4_phase',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 6,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
    });
    const deadLead = makeUnit({
      uid: 'ally_dead_lead_r22_4',
      element: 'earth',
      row: 'front',
      hp: 0,
      maxHp: 150,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const allyA = makeUnit({
      uid: 'ally_a_fragile_r22_4',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 150,
      atk: 26,
      def: 5,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_AOE_BURST.id],
    });
    const allyB = makeUnit({
      uid: 'ally_b_followup_r22_4',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 5,
      spd: 18,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_HEAVY_PIERCE.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [deadLead, allyA, allyB],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 5,
    });

    const next = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    const replay = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    expect(stateHash(next)).toBe(stateHash(replay));
    expect(next.battle).not.toBeNull();
    expect(next.party.activeIndex).toBe(2);

    const allyAHitIdx = next.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === allyA.uid &&
        ev.targetUid === boss.uid &&
        ev.skillId === TEST_ON_ENTER_AOE_BURST.id,
    );
    const phaseIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const allyBSwitchIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 1 && ev.toIndex === 2,
    );
    const allyBHitIdx = next.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === allyB.uid &&
        ev.targetUid === boss.uid &&
        ev.skillId === TEST_ON_ENTER_HEAVY_PIERCE.id,
    );

    const phase2To3Idx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 2 && ev.toPhase === 3,
    );

    expect(allyAHitIdx).toBeGreaterThanOrEqual(0);
    expect(phaseIdx).toBeGreaterThan(allyAHitIdx);
    expect(allyBSwitchIdx).toBeGreaterThan(phaseIdx);
    expect(allyBHitIdx).toBeGreaterThan(allyBSwitchIdx);
    expect(phase2To3Idx).toBeGreaterThan(allyBHitIdx);

    const finalBoss = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    // Iteration 1 transitioned P1->P2 (floor 140->90, summoned corrode_moss, shifted to water);
    // Iteration 2 Ally B earth pierce hit P2 water boss below 140 to 90, triggering P2->P3!
    expect(next.battle!.bossState?.phase).toBe(3);
    expect(finalBoss.element).toBe('wood');
    expect(finalBoss.hp).toBe(90);
    // P2 summoned corrode_moss add and granted 40 shield (retained via Math.max(40, 24) on P3).
    expect(finalBoss.shield).toBe(40);
    expect(next.battle!.enemies.length).toBe(2);
  });

  it('interrupts charging boss after Ally A on_enter charge_lock + counter KO BEFORE Ally B on_enter hits (1.25x backlash vuln + survives P1->P2 cleanse)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_LOCK_TAP,
      TEST_ON_ENTER_HEAVY_PIERCE,
      TEST_BOSS_ON_HIT_LETHAL_COUNTER,
    ]);
    // f3_kiln P1 (maxHp=200, threshold=100, backlash=16 dmg + 2 vulnerable, P2 cleanseDebuffs=true).
    // Starting HP=150: Ally A deals ~6 dmg (144) + charge_lock=1 -> boss counter KOs Ally A ->
    // per-iteration resolveBossPostAction interrupts boss (144 - 16 = 128, vulnerable=2 protected)!
    // Then Ally B enters and hits 128 HP boss with 1.25x vulnerable (~56 dmg -> clamps at 100 -> transitions P1->P2),
    // and the 2 protected backlash vulnerable stacks survive P1->P2 cleanseDebuffs!
    const boss = makeUnit({
      uid: 'boss_kiln_r22_4_interrupt',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 150,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 5,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
    });
    const deadLead = makeUnit({
      uid: 'ally_dead_lead_r22_4_int',
      element: 'metal',
      row: 'front',
      hp: 0,
      maxHp: 150,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const allyA = makeUnit({
      uid: 'ally_a_lock_r22_4',
      element: 'metal',
      row: 'back',
      hp: 10,
      maxHp: 150,
      atk: 20,
      def: 5,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_LOCK_TAP.id],
    });
    const allyB = makeUnit({
      uid: 'ally_b_burst_r22_4',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 5,
      spd: 18,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_HEAVY_PIERCE.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 1,
      summonCount: 0,
      charge: makeBossCharge('f3_kiln', 1, 2),
    };

    const start = makeBattleRunState({
      partyMembers: [deadLead, allyA, allyB],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 3,
    });

    const next = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    expect(next.battle).not.toBeNull();

    const interruptIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_charge_interrupted' && ev.bossUid === boss.uid && ev.reason === 'charge_lock',
    );
    const allyBHitIdx = next.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === allyB.uid &&
        ev.targetUid === boss.uid &&
        ev.skillId === TEST_ON_ENTER_HEAVY_PIERCE.id,
    );
    const phaseIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.bossUid === boss.uid && ev.fromPhase === 1 && ev.toPhase === 2,
    );

    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    expect(allyBHitIdx).toBeGreaterThan(interruptIdx);
    expect(phaseIdx).toBeGreaterThan(allyBHitIdx);

    const finalBoss = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(next.battle!.bossState?.phase).toBe(2);
    expect(next.battle!.bossState?.charge).toBeNull();
    expect(finalBoss.hp).toBe(100);
    // Same-switch interrupt backlash vulnerable (2) survives Iteration 2's P1->P2 cleanseDebuffs!
    expect(getStatusStacks(finalBoss, STATUS_VULNERABLE)).toBe(2);
  });

  it('breaks free-switch chain without firing Ally B on_enter when Ally A interrupt backlash kills final-phase boss (while promoting living Ally B)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_LOCK_TAP,
      TEST_ON_ENTER_HEAVY_PIERCE,
      TEST_BOSS_ON_HIT_LETHAL_COUNTER,
    ]);
    // Final-phase f3_kiln (phase 2/2) with hp=18/200: Ally A deals ~6 dmg (hp=12) + charge_lock=1,
    // boss counter KOs Ally A, then per-iteration interrupt backlash deals 16 dmg -> kills boss (hp=0)!
    // Loop must promote living Ally B and exit WITHOUT firing Ally B's on_enter against the dead boss.
    const boss = makeUnit({
      uid: 'boss_kiln_r22_4_backlash_kill',
      speciesId: 'ember_kiln',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 18,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 5,
      spd: 10,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
    });
    const deadLead = makeUnit({
      uid: 'ally_dead_lead_r22_4_kill',
      element: 'metal',
      row: 'front',
      hp: 0,
      maxHp: 150,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const allyA = makeUnit({
      uid: 'ally_a_lock_kill_r22_4',
      element: 'metal',
      row: 'back',
      hp: 10,
      maxHp: 150,
      atk: 20,
      def: 5,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_LOCK_TAP.id],
    });
    const allyB = makeUnit({
      uid: 'ally_b_unused_r22_4',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 5,
      spd: 18,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_HEAVY_PIERCE.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 1,
      summonCount: 0,
      charge: makeBossCharge('f3_kiln', 2, 2),
    };

    const start = makeBattleRunState({
      partyMembers: [deadLead, allyA, allyB],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 3,
    });

    const next = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    expect(next.phase).toBe('explore');
    expect(next.battle).toBeNull();
    expect(next.party.activeIndex).toBe(2);
    expect(next.party.members[next.party.activeIndex]!.hp).toBeGreaterThan(0);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    // Ally B's on_enter must NOT have fired after boss died to interrupt backlash!
    const allyBAttacks = next.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === allyB.uid,
    );
    expect(allyBAttacks).toHaveLength(0);
  });
});
