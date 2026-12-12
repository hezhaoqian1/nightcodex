import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createInitialBattleState } from '../src/sim/battle/combat';
import {
  STATUS_CHARGE_LOCK,
  STATUS_PENDING_ECHO,
  STATUS_VULNERABLE,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import {
  getBossArchetypeSpec,
  type BossArchetypeId,
  type BossBattleState,
  type BossChargeState,
} from '../src/sim/boss';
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
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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
    skillIds: ['test_r23_idle_charge'],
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
  const base = createRun(92301, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: [],
    content: params.content,
    maxFloors: 5,
  });
  const encounter: EncounterNode = {
    id: params.bossState !== undefined ? `enc_test_${params.bossState.archetypeId}` : 'enc_test_std',
    speciesId: params.enemies[0]?.speciesId ?? 'corrode_fume',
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
  id: 'test_r23_idle_charge',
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

const TEST_ACTIVE_LOCK_TAP: SkillDef = {
  id: 'test_r23_active_lock_tap',
  name: '封脉轻击',
  description: '对前排造成轻击并施加 1 层封脉。',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 4,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'target' },
    { kind: 'damage', power: 4, pierceShield: true },
  ],
};

const TEST_ON_ENTER_APPLY_VULN_AND_LOCK: SkillDef = {
  id: 'test_r23_on_enter_vuln_lock',
  name: '入阵破势',
  description: '入阵时对敌全阵挂 2 层易伤与 1 层封脉。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'apply_status',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 2, target: 'enemy_all' },
    { kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'enemy_all' },
  ],
};

const TEST_ENEMY_LETHAL_STRIKE: SkillDef = {
  id: 'test_r23_enemy_lethal_strike',
  name: '重锤绝击',
  description: '对主战造成穿盾重击。',
  element: 'fire',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 60,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 60, pierceShield: true }],
};

const TEST_BOSS_ON_HIT_LETHAL_COUNTER: SkillDef = {
  id: 'test_r23_boss_on_hit_counter',
  name: '炽窑反灼',
  description: '受击扣血时对攻击者造成致命穿盾反击。',
  element: 'fire',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'damage',
  power: 40,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 40, pierceShield: true }],
};

const TEST_ON_ENTER_LOCK_TAP: SkillDef = {
  id: 'test_r23_on_enter_lock_tap',
  name: '入阵封脉',
  description: '入阵时对前排造成轻击并施加 1 层封脉。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 4,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'target' },
    { kind: 'damage', power: 4, pierceShield: true },
  ],
};

const TEST_ON_ENTER_PHASE_PUSH: SkillDef = {
  id: 'test_r23_on_enter_phase_push',
  name: '入阵断潮',
  description: '入阵时对敌全阵造成穿盾冲击。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 16,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 16, pierceShield: true }],
};

const TEST_ON_ENTER_HEAVY_PIERCE: SkillDef = {
  id: 'test_r23_on_enter_heavy_pierce',
  name: '入阵穿心',
  description: '入阵时对敌前排造成强力穿盾伤害。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 35,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 35, pierceShield: true }],
};

describe('[R23-1][P1] Enemy EOT does not run a redundant post-loop decay pass on earlier enemies', () => {
  it('preserves fresh vulnerable and charge_lock applied to enemies[0] (boss) by a replacement on_enter triggered during enemies[1] EOT (matches non-boss parity)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_APPLY_VULN_AND_LOCK,
    ]);
    // enemies[0] = boss (starts with 0 vulnerable, 0 charge_lock, no charge).
    // enemies[1] = escort with pending_echo=30 that KOs fragile active lead (hp=5) at enemy EOT i=1,
    // promoting bench ally whose on_enter applies +2 vulnerable and +1 charge_lock to all enemies.
    // Because i=0 already ran its EOT decay, boss MUST keep vulnerable=2 and charge_lock=1 (not stripped by post-loop 2nd pass!).
    const boss = makeUnit({
      uid: 'boss_r23_1_a',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 180,
      maxHp: 200,
      spd: 8,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const escort = makeUnit({
      uid: 'escort_r23_1_a',
      speciesId: 'corrode_moss',
      element: 'wood',
      clan: 'corrode',
      row: 'back',
      hp: 120,
      maxHp: 120,
      spd: 7,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 30, duration: 0 }],
    });
    const fragileLead = makeUnit({
      uid: 'ally_lead_r23_1_a',
      element: 'metal',
      row: 'front',
      hp: 5,
      maxHp: 100,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const benchBuffer = makeUnit({
      uid: 'ally_bench_r23_1_a',
      element: 'metal',
      row: 'back',
      hp: 150,
      maxHp: 150,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_APPLY_VULN_AND_LOCK.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const bossStart = makeBattleRunState({
      partyMembers: [fragileLead, benchBuffer],
      activeIndex: 0,
      enemies: [boss, escort],
      bossState,
      content,
      floor: 3,
    });
    const stdStart = makeBattleRunState({
      partyMembers: [fragileLead, benchBuffer],
      activeIndex: 0,
      enemies: [boss, escort],
      content,
      floor: 3,
    });

    const bossNext = step(bossStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const stdNext = step(stdStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(bossNext.battle).not.toBeNull();
    expect(stdNext.battle).not.toBeNull();
    expect(bossNext.party.activeIndex).toBe(1);

    const bossAfter = bossNext.battle!.enemies.find((e) => e.uid === boss.uid)!;
    const stdLeadAfter = stdNext.battle!.enemies.find((e) => e.uid === boss.uid)!;

    expect(getStatusStacks(stdLeadAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(stdLeadAfter, STATUS_CHARGE_LOCK)).toBe(1);
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(1);
  });

  it('preserves fresh vulnerable added during enemies[1] EOT on top of boss protected backlash vulnerable (2 protected + 2 fresh = 4, not stripped to 3)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ACTIVE_LOCK_TAP,
      TEST_ON_ENTER_APPLY_VULN_AND_LOCK,
    ]);
    // Turn action: fragileLead casts TEST_ACTIVE_LOCK_TAP -> interrupts f3_kiln charge (+2 protected vulnerable).
    // Enemy EOT i=0 (boss): protected vulnerable stays 2 (not strictly decreased), charge_lock decays 1->0.
    // Enemy EOT i=1 (escort): pending_echo=30 KOs fragileLead -> promotes benchBuffer -> on_enter applies +2 vulnerable (2->4) & +1 charge_lock (0->1).
    // Post-loop MUST NOT strip boss 4->3 or 1->0!
    const boss = makeUnit({
      uid: 'boss_r23_1_b',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 180,
      maxHp: 200,
      spd: 8,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const escort = makeUnit({
      uid: 'escort_r23_1_b',
      speciesId: 'corrode_moss',
      element: 'wood',
      clan: 'corrode',
      row: 'back',
      hp: 120,
      maxHp: 120,
      spd: 7,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 30, duration: 0 }],
    });
    const fragileLead = makeUnit({
      uid: 'ally_lead_r23_1_b',
      element: 'metal',
      row: 'front',
      hp: 5,
      maxHp: 100,
      spd: 20,
      skillIds: [TEST_ACTIVE_LOCK_TAP.id],
    });
    const benchBuffer = makeUnit({
      uid: 'ally_bench_r23_1_b',
      element: 'metal',
      row: 'back',
      hp: 150,
      maxHp: 150,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_APPLY_VULN_AND_LOCK.id],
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
      partyMembers: [fragileLead, benchBuffer],
      activeIndex: 0,
      enemies: [boss, escort],
      bossState,
      content,
      floor: 3,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const replay = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(stateHash(next)).toBe(stateHash(replay));
    expect(next.battle).not.toBeNull();
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(4);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(1);
  });
});

describe('[R23-2][P1] promoteReplacementIfNeeded resolves boss post-action per while-loop iteration', () => {
  it('prevents false gameover when Ally A on_enter interrupts & kills final-phase boss via backlash while dying to on_hit counter (Ally B must NOT fire on_enter into dead boss)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_BOSS_ON_HIT_LETHAL_COUNTER,
      TEST_ON_ENTER_LOCK_TAP,
    ]);
    // Lead (hp=1, corrode=1) dies to player-turn corrode EOT while sole charging boss (hp=18, rem=2) is active ->
    // promoteReplacementIfNeeded:
    // Iteration 1: Ally A (hp 10) enters -> applies charge_lock=1 + ~6 dmg (boss 18->12) -> boss on_hit counter KOs Ally A.
    // Per-iteration runBossPostAction MUST interrupt boss charge (backlash -16 -> boss hp=0, slain!) BEFORE Iteration 2!
    // Iteration 2: Ally B (hp 10, fragile!) is promoted to activeIndex=2 WITHOUT firing on_enter against the already-dead boss.
    const boss = makeUnit({
      uid: 'boss_r23_2_kill',
      speciesId: 'ember_kiln',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 18,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 5,
      spd: 8,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
    });
    const lead = makeUnit({
      uid: 'ally_lead_r23_2_kill',
      element: 'metal',
      row: 'front',
      hp: 1,
      maxHp: 150,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: 'corrode', stacks: 1, duration: 0 }],
    });
    const allyA = makeUnit({
      uid: 'ally_a_r23_2_kill',
      element: 'metal',
      row: 'back',
      hp: 10,
      maxHp: 150,
      atk: 20,
      def: 5,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_LOCK_TAP.id],
    });
    const allyB = makeUnit({
      uid: 'ally_b_r23_2_fragile',
      element: 'metal',
      row: 'back',
      hp: 10,
      maxHp: 150,
      atk: 20,
      def: 5,
      spd: 12,
      // Deals 4 pierce (non-lethal to 12 HP boss), so if Ally B's on_enter fires into the boss before
      // Ally A's interrupt backlash kills the boss, boss's on_hit counter KOs Ally B -> FALSE gameover!
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_LOCK_TAP.id],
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
      partyMembers: [lead, allyA, allyB],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 3,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const replay = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(stateHash(next)).toBe(stateHash(replay));

    // Must WIN (not false gameover!) with Ally B alive (healed by f3 boss victory reward) and zero attacks fired by Ally B.
    expect(next.phase).not.toBe('gameover');
    expect(next.battle).toBeNull();
    expect(next.party.activeIndex).toBe(2);
    expect(next.party.members[2]!.hp).toBeGreaterThan(0);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_defeated')).toBe(true);
    expect(
      next.lastEvents.filter((ev) => ev.type === 'attack_resolved' && ev.actorUid === allyB.uid),
    ).toHaveLength(0);
  });

  it('transitions boss P1->P2 after Ally A on_enter + counter KO inside promoteReplacementIfNeeded BEFORE Ally B on_enter hits (unclamped P2 floor)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ENEMY_LETHAL_STRIKE,
      TEST_BOSS_ON_HIT_LETHAL_COUNTER,
      TEST_ON_ENTER_PHASE_PUSH,
      TEST_ON_ENTER_HEAVY_PIERCE,
    ]);
    // f5_abyss_fume P1->P2 at 7000bp (140/200), P2->P3 at 4500bp (90/200).
    // Boss acts first (spd 30), KOs lead (hp 10) -> promoteReplacementIfNeeded:
    // Iteration 1: Ally A (hp 10) on_enter pushes boss 145->140 (P1 clamp), boss counter KOs Ally A ->
    // per-iteration runBossPostAction transitions P1->P2 BEFORE Iteration 2!
    // Iteration 2: Ally B (hp 200) on_enter pierce hits P2 boss below 140 down to 90 (P2->P3)!
    const boss = makeUnit({
      uid: 'boss_r23_2_phase',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 145,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 6,
      spd: 30,
      skillIds: [TEST_ENEMY_LETHAL_STRIKE.id, TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
    });
    const lead = makeUnit({
      uid: 'ally_lead_r23_2_phase',
      element: 'earth',
      row: 'front',
      hp: 10,
      maxHp: 150,
      spd: 5,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const allyA = makeUnit({
      uid: 'ally_a_r23_2_phase',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 150,
      atk: 26,
      def: 5,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_PHASE_PUSH.id],
    });
    const allyB = makeUnit({
      uid: 'ally_b_r23_2_phase',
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
      partyMembers: [lead, allyA, allyB],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 5,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();
    expect(next.party.activeIndex).toBe(2);

    const allyAHitIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === allyA.uid && ev.targetUid === boss.uid,
    );
    const phase12Idx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const allyBSwitchIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 1 && ev.toIndex === 2,
    );
    const allyBHitIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === allyB.uid && ev.targetUid === boss.uid,
    );
    const phase23Idx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
    );

    expect(allyAHitIdx).toBeGreaterThanOrEqual(0);
    expect(phase12Idx).toBeGreaterThan(allyAHitIdx);
    expect(allyBSwitchIdx).toBeGreaterThan(phase12Idx);
    expect(allyBHitIdx).toBeGreaterThan(allyBSwitchIdx);
    expect(phase23Idx).toBeGreaterThan(allyBHitIdx);

    const finalBoss = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(next.battle!.bossState?.phase).toBe(3);
    expect(finalBoss.hp).toBe(90);
    expect(finalBoss.element).toBe('wood');
  });
});

describe('[R23-3][P2] refineAlreadyMetWeaknessInterruptLabel clamps boss weakness at MAX_WEAKNESS_STACKS (5)', () => {
  it('clamps legacy/malformed boss.weakness > 5 to 5 in both HUD charge strip and boss_charge_started whisper', () => {
    const charge = makeBossCharge('f3_kiln', 2, 2); // interruptKinds includes min_weakness (2)
    const boss = makeUnit({
      uid: 'boss_r23_3_weak_cap',
      speciesId: 'ember_kiln',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 120,
      maxHp: 200,
      weakness: 8, // malformed legacy > 5
      skillIds: ['corrode_spore'],
    });
    const lead = makeUnit({
      uid: 'ally_lead_r23_3',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      skillIds: ['corrode_spore'],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge,
    };
    const baseState = makeBattleRunState({
      partyMembers: [lead],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content: CONTENT_PACK,
      floor: 3,
    });
    const stateWithEvent: RunState = {
      ...baseState,
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid: boss.uid,
          ultimateId: charge.ultimateId,
          element: charge.element,
          remainingTurns: charge.remainingTurns,
          shieldGained: 20,
          interruptKinds: [...charge.interruptKinds],
          ...(charge.interruptMinWeakness !== undefined
            ? { interruptMinWeakness: charge.interruptMinWeakness }
            : {}),
        },
      ],
    };

    const vm = projectRunStateToViewModel(stateWithEvent, { content: CONTENT_PACK });
    const hudInterruptLabel = vm.battle?.bossStage?.charge?.interruptLabel ?? '';
    expect(hudInterruptLabel).toContain('蓄力期再施弱即破(已有5层)');
    expect(hudInterruptLabel).not.toContain('已有8层');

    const chargeWhisper = vm.latestEventLine ?? '';
    expect(chargeWhisper).toContain('蓄力期再施弱即破(已有5层)');
    expect(chargeWhisper).not.toContain('已有8层');
  });
});
