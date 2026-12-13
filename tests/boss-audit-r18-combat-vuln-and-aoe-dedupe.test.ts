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

function makeUnit(overrides: Partial<CreatureInstance> & { readonly uid: string }): CreatureInstance {
  return {
    speciesId: 'corrode_silt',
    element: 'metal',
    clan: 'corrode',
    row: 'front',
    level: 3,
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 15,
    def: 5,
    spd: 10,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['corrode_rend'],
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
}): RunState {
  const base = createRun(91801, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: [],
    content: params.content,
    maxFloors: 5,
  });
  const encounter: EncounterNode = {
    id: params.bossState !== undefined ? `enc_test_${params.bossState.archetypeId}` : 'enc_test_std',
    speciesId: params.enemies[0]?.speciesId ?? 'ember_kiln',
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
    floor: 3,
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

const TEST_LOCK_ONLY: SkillDef = {
  id: 'test_r18_lock_only',
  name: '锁息试印',
  description: '施加 1 层封能。',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'apply_status',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'target' }],
};

const TEST_LIGHT_TAP: SkillDef = {
  id: 'test_r18_light_tap',
  name: '轻叩',
  description: '造成少量伤害。',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10, pierceShield: true }],
};

const TEST_GUARD_SELF: SkillDef = {
  id: 'test_r18_guard_self',
  name: '稳息护甲',
  description: '为自身施加少量护盾。',
  element: 'metal',
  trigger: 'active',
  target: 'self',
  effect: 'shield',
  power: 5,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'shield', power: 5 }],
};

describe('R18 #1 [P1] Same-turn interrupt backlash vulnerable survives same-turn EOT cleanseDebuffs phase transition', () => {
  it('preserves interrupt vulnerable (2) across same-turn player EOT pending_echo phase transition while cleansing corrode/charge_lock', () => {
    const content = withExtraSkills([TEST_LOCK_ONLY, TEST_LIGHT_TAP]);
    // f3_kiln phase 1: backlashDamageBp=800 (16 dmg on 200 maxHp -> 120 -> 104 > 100), backlashVulnerable=2, cleanseDebuffs=true
    const boss = makeUnit({
      uid: 'boss_kiln_echo',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 120,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 10,
      skillIds: [TEST_LIGHT_TAP.id],
      statuses: [{ id: STATUS_CORRODE, stacks: 2, duration: 0 }],
    });
    const player = makeUnit({
      uid: 'player_echo',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_LOCK_ONLY.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 20, duration: 0 }],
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
      enemies: [boss],
      bossState,
      content,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    const interruptIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
    const echoIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge' && ev.targetUid === boss.uid,
    );
    const phaseIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');

    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    expect(echoIdx).toBeGreaterThan(interruptIdx);
    expect(phaseIdx).toBeGreaterThan(echoIdx);
    expect(next.battle!.bossState?.phase).toBe(2);

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(bossAfter, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(0);
  });

  it('preserves interrupt vulnerable (2) across same-turn boss EOT corrode phase transition while cleansing remaining corrode/charge_lock', () => {
    const content = withExtraSkills([TEST_LOCK_ONLY, TEST_LIGHT_TAP]);
    // 120 - 16 (backlash) = 104 > 100; corrode=3 deals 9 EOT dmg -> 95 <= 100 -> phase 2 cleanseDebuffs
    const boss = makeUnit({
      uid: 'boss_kiln_corrode',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 120,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 10,
      skillIds: [TEST_LIGHT_TAP.id],
      statuses: [{ id: STATUS_CORRODE, stacks: 3, duration: 0 }],
    });
    const player = makeUnit({
      uid: 'player_corrode',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_LOCK_ONLY.id],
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
      enemies: [boss],
      bossState,
      content,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    const interruptIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
    const corrodeIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'status_damage' && ev.targetUid === boss.uid && ev.statusId === STATUS_CORRODE,
    );
    const phaseIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');

    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    expect(corrodeIdx).toBeGreaterThan(interruptIdx);
    expect(phaseIdx).toBeGreaterThan(corrodeIdx);
    expect(next.battle!.bossState?.phase).toBe(2);

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(bossAfter, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(0);
  });

  it('positive non-cleanse control: does not double-count bossInterruptVulnProtected across sub-steps and decays normally next turn', () => {
    const testEotAddVuln: SkillDef = {
      id: 'test_r18_eot_add_vuln',
      name: '末息添易',
      description: '回合末对敌全体施加 1 层易伤。',
      element: 'metal',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 1, target: 'enemy_all' }],
    };
    const content = withExtraSkills([TEST_LOCK_ONLY, TEST_LIGHT_TAP, TEST_GUARD_SELF, testEotAddVuln]);
    const boss = makeUnit({
      uid: 'boss_kiln_nocleanse',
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
      skillIds: [TEST_LIGHT_TAP.id],
    });
    const add = makeUnit({
      uid: 'enemy_add_nocleanse',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'back',
      hp: 120,
      maxHp: 120,
      atk: 10,
      def: 4,
      spd: 15,
      skillIds: [TEST_LIGHT_TAP.id],
    });
    const player = makeUnit({
      uid: 'player_nocleanse',
      element: 'metal',
      row: 'front',
      hp: 300,
      maxHp: 300,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_LOCK_ONLY.id, TEST_GUARD_SELF.id, testEotAddVuln.id],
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
    });

    // Turn 2: interrupt (+2 protected vuln), add acts (non-cleanse runBossPostAction), boss acts (non-cleanse),
    // player EOT adds +1 non-interrupt vuln (=3 total), boss EOT decays 3 -> 2 (proves NO double-count to 4!).
    const turn2 = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(turn2.battle).not.toBeNull();
    expect(turn2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    expect(turn2.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(false);
    const bossAfterT2 = turn2.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfterT2, STATUS_VULNERABLE)).toBe(2);

    // Turn 3 (no new interrupt, strip player's EOT vuln passive to observe pure decay): 2 -> 1.
    const turn3Start: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        members: turn2.party.members.map((m) => ({ ...m, skillIds: [TEST_GUARD_SELF.id] })),
      },
    };
    const turn3 = step(turn3Start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(turn3.battle).not.toBeNull();
    const bossAfterT3 = turn3.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfterT3, STATUS_VULNERABLE)).toBe(1);
  });
});

describe('R18 #5 [P2] Deduplicate remapped effective*Broken indices on KO+promotion and align boss ult cascade depth: 1', () => {
  it('fires boss on_break passive EXACTLY ONCE on promoted slot 1 after AoE boss ultimate KO + simultaneous bench shield break, with deterministic stateHash', () => {
    const bossOnBreakMark: SkillDef = {
      id: 'test_r18_boss_on_break_mark',
      name: '破盾蚀印',
      description: '击破护盾时对主目标施加 1 层腐蚀并造成 5 点伤害。',
      element: 'water',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 5, pierceShield: true },
        { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 1, target: 'target' },
      ],
    };
    const content = withExtraSkills([TEST_GUARD_SELF, TEST_LIGHT_TAP, bossOnBreakMark]);

    // f3_abyss phase 1 abyss_deluge: targetRow='all', pierceShield=false, basePower=150, remainingTurns=1 -> fires this turn!
    const boss = makeUnit({
      uid: 'boss_abyss_ult_dedupe',
      speciesId: 'corrode_abyss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 40,
      def: 5,
      spd: 10,
      skillIds: [TEST_LIGHT_TAP.id, bossOnBreakMark.id],
    });
    const slot0 = makeUnit({
      uid: 'ally_slot0_ko',
      element: 'metal',
      row: 'front',
      hp: 5,
      maxHp: 100,
      shield: 5,
      atk: 10,
      def: 2,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id],
    });
    const slot1 = makeUnit({
      uid: 'ally_slot1_promoted',
      element: 'metal',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 5,
      atk: 10,
      def: 5,
      spd: 12,
      skillIds: [TEST_GUARD_SELF.id],
    });

    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 2,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 1, 1),
    };

    const start = makeBattleRunState({
      partyMembers: [slot0, slot1],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
    });

    const runA = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const runB = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);

    expect(stateHash(runA)).toBe(stateHash(runB));
    expect(runA.battle).not.toBeNull();
    expect(runA.party.activeIndex).toBe(1);
    expect(runA.party.members[0]!.hp).toBe(0);
    expect(runA.party.members[1]!.hp).toBeGreaterThan(0);

    // Both shields were broken by the AoE boss ultimate
    const brokenUids = runA.lastEvents
      .filter((ev) => ev.type === 'shield_broken')
      .map((ev) => ev.targetUid);
    expect(brokenUids).toContain(slot0.uid);
    expect(brokenUids).toContain(slot1.uid);

    // Boss on_break passive MUST fire EXACTLY ONCE on promoted slot 1 (not twice from remapped [1, 1])
    const onBreakHitsOnSlot1 = runA.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === boss.uid &&
        ev.targetUid === slot1.uid &&
        ev.skillId === bossOnBreakMark.id,
    );
    expect(onBreakHitsOnSlot1).toHaveLength(1);
  });

  it('aligns boss ultimate cascade depth to 1 so a 3-hop passive chain stops at MAX_PASSIVE_DEPTH=2', () => {
    // Chain: boss ult -> (depth 1) boss on_break damages slot1 -> (depth 2) slot1 on_hit damages boss -> (depth 3 > 2) boss on_hit MUST NOT fire!
    const bossOnBreakHit: SkillDef = {
      id: 'test_r18_depth_boss_on_break',
      name: '破盾反击',
      description: '破盾后追击。',
      element: 'water',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10, pierceShield: true }],
    };
    const slot1OnHitCounter: SkillDef = {
      id: 'test_r18_depth_slot1_on_hit',
      name: '受击回刺',
      description: '受击时反击敌方。',
      element: 'metal',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10, pierceShield: true }],
    };
    const bossOnHitThirdHop: SkillDef = {
      id: 'test_r18_depth_boss_on_hit_3rd',
      name: '三跳反震',
      description: '受击时反震目标。',
      element: 'water',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10, pierceShield: true }],
    };
    const content = withExtraSkills([
      TEST_GUARD_SELF,
      TEST_LIGHT_TAP,
      bossOnBreakHit,
      slot1OnHitCounter,
      bossOnHitThirdHop,
    ]);

    const boss = makeUnit({
      uid: 'boss_abyss_depth',
      speciesId: 'corrode_abyss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 40,
      def: 5,
      spd: 10,
      skillIds: [TEST_LIGHT_TAP.id, bossOnBreakHit.id, bossOnHitThirdHop.id],
    });
    const slot0 = makeUnit({
      uid: 'ally_depth_0',
      element: 'metal',
      row: 'front',
      hp: 5,
      maxHp: 100,
      shield: 5,
      atk: 10,
      def: 2,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id],
    });
    // Give slot1 enough shield so the ult ONLY breaks slot1's shield without dealing HP damage directly;
    // then boss's on_break (depth 1) deals HP damage to slot1, triggering slot1's on_hit (depth 2) -> boss.
    // With depth: 1 on ultCascade, boss's on_hit would be depth 3 (> MAX_PASSIVE_DEPTH=2) and MUST NOT fire!
    const slot1 = makeUnit({
      uid: 'ally_depth_1',
      element: 'metal',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 5,
      atk: 20,
      def: 5,
      spd: 12,
      skillIds: [TEST_GUARD_SELF.id, slot1OnHitCounter.id],
    });

    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 2,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 1, 1),
    };

    // Wait: if slot1 took HP dmg from abyss_deluge, slot1's on_hit would already fire at depth 1 (inside ultCascade).
    // Give slot1 shield = 9999? No, then slot1's shield won't break. Give slot0 shield = 5 (breaks & KOs -> remaps to slot1!),
    // and slot1 shield = 500 so slot1 takes 0 HP dmg from ult, then boss's on_break (pierceShield: true) hits slot1!
    const slot1HighShield: CreatureInstance = { ...slot1, shield: 500 };

    const start = makeBattleRunState({
      partyMembers: [slot0, slot1HighShield],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    // Hop 1 (depth 1): boss on_break fires on promoted slot1
    expect(
      next.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === bossOnBreakHit.id && ev.targetUid === slot1.uid,
      ),
    ).toBe(true);
    // Hop 2 (depth 2): slot1 on_hit counters boss
    expect(
      next.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === slot1OnHitCounter.id && ev.targetUid === boss.uid,
      ),
    ).toBe(true);
    // Hop 3 (depth 3 > MAX_PASSIVE_DEPTH=2): boss on_hit MUST NOT fire (fails under old depth: 0!)
    expect(
      next.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === bossOnHitThirdHop.id,
      ),
    ).toBe(false);
  });

  it('fires non-ultimate enemy AoE on_break passive EXACTLY ONCE on promoted slot 1 after KO + simultaneous bench shield break (L3067-3069)', () => {
    const enemyAoeAttack: SkillDef = {
      id: 'test_r18_enemy_aoe_crush',
      name: '群压重击',
      description: '对全体目标造成非穿透伤害。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 160,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 160, pierceShield: false }],
    };
    const enemyOnBreakFollow: SkillDef = {
      id: 'test_r18_enemy_on_break_follow',
      name: '碎盾追袭',
      description: '击破护盾时对主目标追加一次穿透攻击。',
      element: 'metal',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 8, pierceShield: true }],
    };
    const content = withExtraSkills([TEST_GUARD_SELF, enemyAoeAttack, enemyOnBreakFollow]);

    const enemy = makeUnit({
      uid: 'enemy_aoe_breaker',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 45,
      def: 5,
      spd: 10,
      skillIds: [enemyAoeAttack.id, enemyOnBreakFollow.id],
    });
    const slot0 = makeUnit({
      uid: 'ally_std_slot0_ko',
      element: 'metal',
      row: 'front',
      hp: 5,
      maxHp: 100,
      shield: 5,
      atk: 10,
      def: 2,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id],
    });
    const slot1 = makeUnit({
      uid: 'ally_std_slot1_promoted',
      element: 'metal',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 5,
      atk: 10,
      def: 5,
      spd: 12,
      skillIds: [TEST_GUARD_SELF.id],
    });

    const start = makeBattleRunState({
      partyMembers: [slot0, slot1],
      activeIndex: 0,
      enemies: [enemy],
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    expect(next.party.activeIndex).toBe(1);
    expect(next.party.members[0]!.hp).toBe(0);
    expect(next.party.members[1]!.hp).toBeGreaterThan(0);

    const brokenUids = next.lastEvents
      .filter((ev) => ev.type === 'shield_broken')
      .map((ev) => ev.targetUid);
    expect(brokenUids).toContain(slot0.uid);
    expect(brokenUids).toContain(slot1.uid);

    const followUps = next.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === enemy.uid &&
        ev.targetUid === slot1.uid &&
        ev.skillId === enemyOnBreakFollow.id,
    );
    expect(followUps).toHaveLength(1);
  });

  it('fires legacy enemy AoE on_break passive EXACTLY ONCE on promoted slot 1 after KO + simultaneous bench shield break (L3373-3375)', () => {
    const enemyLegacyAoeAttack: SkillDef = {
      id: 'test_r18_enemy_legacy_aoe_crush',
      name: '旧式群压',
      description: '旧版无 effects 全体伤害。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      effect: 'damage',
      power: 160,
      cost: { type: 'none', amount: 0 },
    };
    const enemyOnBreakFollow: SkillDef = {
      id: 'test_r18_legacy_on_break_follow',
      name: '旧式碎盾追袭',
      description: '击破护盾时对主目标追加一次穿透攻击。',
      element: 'metal',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 8, pierceShield: true }],
    };
    const content = withExtraSkills([TEST_GUARD_SELF, enemyLegacyAoeAttack, enemyOnBreakFollow]);

    const enemy = makeUnit({
      uid: 'enemy_legacy_aoe_breaker',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 45,
      def: 5,
      spd: 10,
      skillIds: [enemyLegacyAoeAttack.id, enemyOnBreakFollow.id],
    });
    const slot0 = makeUnit({
      uid: 'ally_legacy_slot0_ko',
      element: 'metal',
      row: 'front',
      hp: 5,
      maxHp: 100,
      shield: 5,
      atk: 10,
      def: 2,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id],
    });
    const slot1 = makeUnit({
      uid: 'ally_legacy_slot1_promoted',
      element: 'metal',
      row: 'back',
      hp: 250,
      maxHp: 250,
      shield: 5,
      atk: 10,
      def: 5,
      spd: 12,
      skillIds: [TEST_GUARD_SELF.id],
    });

    const start = makeBattleRunState({
      partyMembers: [slot0, slot1],
      activeIndex: 0,
      enemies: [enemy],
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    expect(next.party.activeIndex).toBe(1);
    expect(next.party.members[0]!.hp).toBe(0);
    expect(next.party.members[1]!.hp).toBeGreaterThan(0);

    const brokenUids = next.lastEvents
      .filter((ev) => ev.type === 'shield_broken')
      .map((ev) => ev.targetUid);
    expect(brokenUids).toContain(slot0.uid);
    expect(brokenUids).toContain(slot1.uid);

    const followUps = next.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === enemy.uid &&
        ev.targetUid === slot1.uid &&
        ev.skillId === enemyOnBreakFollow.id,
    );
    expect(followUps).toHaveLength(1);
  });

  it('preserves legitimate multi-hit structured re-breaks on a surviving target without KO-remap', () => {
    const enemyDoubleHit: SkillDef = {
      id: 'test_r18_enemy_double_hit',
      name: '二连破甲',
      description: '连续造成两次伤害。',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 40,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 40, hits: 2, pierceShield: false }],
    };
    const enemyOnBreakFollow: SkillDef = {
      id: 'test_r18_multihit_on_break_follow',
      name: '碎盾追袭',
      description: '击破护盾时对主目标追加一次穿透攻击。',
      element: 'metal',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 5, pierceShield: true }],
    };
    const allyOnHitReShield: SkillDef = {
      id: 'test_r18_ally_on_hit_reshield',
      name: '受击续盾',
      description: '受击时为自身补充少量护盾。',
      element: 'metal',
      trigger: 'on_hit',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const content = withExtraSkills([
      TEST_GUARD_SELF,
      enemyDoubleHit,
      enemyOnBreakFollow,
      allyOnHitReShield,
    ]);

    const enemy = makeUnit({
      uid: 'enemy_multihit_breaker',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 30,
      def: 5,
      spd: 10,
      skillIds: [enemyDoubleHit.id, enemyOnBreakFollow.id],
    });
    const slot0 = makeUnit({
      uid: 'ally_multihit_survivor',
      element: 'metal',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 5,
      atk: 10,
      def: 5,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id, allyOnHitReShield.id],
    });

    const start = makeBattleRunState({
      partyMembers: [slot0],
      activeIndex: 0,
      enemies: [enemy],
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    expect(next.party.members[0]!.hp).toBeGreaterThan(0);

    const breaksOnSlot0 = next.lastEvents.filter(
      (ev) => ev.type === 'shield_broken' && ev.targetUid === slot0.uid,
    );
    expect(breaksOnSlot0).toHaveLength(2);

    const followUps = next.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === enemy.uid &&
        ev.targetUid === slot0.uid &&
        ev.skillId === enemyOnBreakFollow.id,
    );
    expect(followUps).toHaveLength(2);
  });
});
