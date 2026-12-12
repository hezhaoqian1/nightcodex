import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createInitialBattleState } from '../src/sim/battle/combat';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import {
  STATUS_ECHO,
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
    skillIds: ['test_r24_1_idle_charge'],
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
  readonly bossState: BossBattleState;
  readonly content: ContentPack;
  readonly floor: number;
  readonly seed?: number;
}): RunState {
  const base = createRun(params.seed ?? 92401, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: [],
    content: params.content,
    maxFloors: 5,
  });
  const encounter: EncounterNode = {
    id: `enc_test_${params.bossState.archetypeId}`,
    speciesId: params.enemies[0]?.speciesId ?? 'corrode_fume',
    pos: { x: 1, y: 1 },
    tier: 'boss',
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
    undefined,
    0,
    params.bossState,
  );
  return {
    ...base,
    floor: params.floor,
    phase: 'battle',
    party,
    dungeon: {
      ...base.dungeon,
      encounters: [encounter],
    },
    battle: {
      ...battle,
      turn: 2,
      bossState: params.bossState,
    },
    lastEvents: [],
  };
}

const TEST_IDLE_CHARGE: SkillDef = {
  id: 'test_r24_1_idle_charge',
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

const TEST_ON_ENTER_EARTH_PIERCE_DEBUFF: SkillDef = {
  id: 'test_r24_1_on_enter_earth_pierce_debuff',
  name: '入阵土穿印',
  description: '入阵时以土属性穿盾打击敌方主战，并施加 3 层易伤与 2 层余响。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 20,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 20, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 3, target: 'target' },
    { kind: 'apply_status', statusId: STATUS_ECHO, stacks: 2, target: 'target' },
  ],
};

const TEST_ON_ENTER_METAL_PIERCE: SkillDef = {
  id: 'test_r24_1_on_enter_metal_pierce',
  name: '入阵金穿刺',
  description: '入阵时以金属性穿盾打击敌方主战。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 30,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 30, pierceShield: true }],
};

const TEST_ON_ENTER_SELF_COST_STRIKE: SkillDef = {
  id: 'test_r24_1_on_enter_self_cost_strike',
  name: '入阵燃血斩',
  description: '入阵时耗血 10%，穿盾打击敌方主战并回复 2 点充能。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 25,
  cost: { type: 'hp_pct', amount: 1000 },
  effects: [
    { kind: 'damage', power: 25, pierceShield: true },
    { kind: 'gain_charge', amount: 2 },
  ],
};

describe('[R24-1][P1] Manual switch_active resolves boss post-action between outgoing pending_echo and incoming on_enter', () => {
  it('Case 1: outgoing pending_echo pushes Phase-1 f5_abyss_fume (fire->water) to P1 threshold -> P1->P2 transitions BEFORE incoming on_enter (unclamped, earth vs water advantage, debuffs survive P2 cleanseDebuffs)', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_EARTH_PIERCE_DEBUFF,
    ]);
    // f5_abyss_fume: maxPhases=3, phaseThresholdsBp=[7000, 4500] -> P1 threshold=140, P2 threshold=90.
    // Boss starts Phase 1 (fire) at hp=150/200, shield=0.
    // Outgoing slot 0 has pending_echo=30 -> clamps boss at P1 threshold 140 (10 hpDamage).
    // P1->P2 MUST resolve BEFORE incoming slot 1 on_enter fires:
    //   - Boss shifts fire -> water, def +10 (5 -> 15), shield 40, summons corrode_moss, cleanses P1 debuffs.
    //   - Incoming slot 1's earth pierce on_enter hits P2 WATER boss with relation='advantage' (NOT neutral vs fire!),
    //     unclamped (hp drops strictly below 140, NOT clamped to 0 by stale P1 floor!),
    //     and applies vulnerable=3 (decays to 2 at enemy EOT) + echo=2 (survives, NOT wiped by P2 cleanseDebuffs!).
    const boss = makeUnit({
      uid: 'boss_r24_1_case1',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 150,
      maxHp: 200,
      shield: 0,
      def: 5,
      spd: 6,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const outgoing = makeUnit({
      uid: 'ally_out_r24_1_case1',
      element: 'metal',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 30, duration: 1 }],
    });
    const incoming = makeUnit({
      uid: 'ally_in_r24_1_case1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 25,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_EARTH_PIERCE_DEBUFF.id],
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
      partyMembers: [outgoing, incoming],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 5,
    });

    const next = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    expect(next.phase).toBe('battle');
    expect(next.battle).not.toBeNull();
    expect(next.party.activeIndex).toBe(1);
    expect(next.battle!.bossState?.phase).toBe(2);

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(bossAfter.element).toBe('water');

    const echoIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge',
    );
    const phaseIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const shiftIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_element_shifted' && ev.fromElement === 'fire' && ev.toElement === 'water',
    );
    const switchIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
    );
    const enterAtkIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === TEST_ON_ENTER_EARTH_PIERCE_DEBUFF.id,
    );

    expect(echoIdx).toBeGreaterThanOrEqual(0);
    expect(phaseIdx).toBeGreaterThan(echoIdx);
    expect(shiftIdx).toBeGreaterThan(phaseIdx);
    expect(switchIdx).toBeGreaterThan(shiftIdx);
    expect(enterAtkIdx).toBeGreaterThan(switchIdx);

    const enterAtkEv = next.lastEvents[enterAtkIdx];
    expect(enterAtkEv?.type).toBe('attack_resolved');
    if (enterAtkEv?.type === 'attack_resolved') {
      const expectedCalc = computeIntegerSkillDamage({
        attackerAtk: incoming.atk,
        skillPower: 20,
        basePower: 20,
        attackElement: 'earth',
        defenderDef: 15, // P1 def=5 + P2 defDelta=10
        defenderElement: 'water',
        defenderRow: 'front',
      });
      expect(enterAtkEv.relation).toBe('advantage');
      expect(enterAtkEv.damage).toBe(expectedCalc.totalDamage);
      expect(enterAtkEv.damage).toBeGreaterThan(0);
      expect(bossAfter.hp).toBe(140 - expectedCalc.totalDamage);
    }

    // Incoming on_enter debuffs MUST survive P2 transition (NOT wiped by P2 cleanseDebuffs!):
    // vulnerable 3 -> decays by 1 at enemy EOT -> 2; echo 2 does not decay -> 2.
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(bossAfter, STATUS_ECHO)).toBe(2);
  });

  it('Case 2: outgoing pending_echo breaks Phase-1 charging boss shield -> charge interrupt resolves BEFORE incoming on_enter -> backlash vulnerable boosts incoming on_enter damage', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_METAL_PIERCE,
    ]);
    // f3_abyss P1 charge: interruptKinds=['shield_break'], backlashDamageBp=1200 (24 dmg on maxHp=200),
    // backlashWeakness=2, backlashVulnerable=2.
    // Outgoing pending_echo=12 breaks shield=12 exactly -> charge interrupt MUST fire BEFORE incoming on_enter,
    // so incoming on_enter metal pierce hits boss WITH 2 stacks of backlash vulnerable (+24% dmg)!
    const boss = makeUnit({
      uid: 'boss_r24_1_case2',
      speciesId: 'corrode_abyss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 12,
      def: 10,
      spd: 6,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const outgoing = makeUnit({
      uid: 'ally_out_r24_1_case2',
      element: 'metal',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 12, duration: 1 }],
    });
    const incoming = makeUnit({
      uid: 'ally_in_r24_1_case2',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 20,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_METAL_PIERCE.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 1, 2),
    };

    const start = makeBattleRunState({
      partyMembers: [outgoing, incoming],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 3,
    });

    const unboosted = computeIntegerSkillDamage({
      attackerAtk: incoming.atk,
      skillPower: 30,
      basePower: 30,
      attackElement: 'metal',
      defenderDef: boss.def,
      defenderElement: 'water',
      defenderRow: 'front',
      defenderVulnerableStacks: 0,
    }).totalDamage;
    const boosted = computeIntegerSkillDamage({
      attackerAtk: incoming.atk,
      skillPower: 30,
      basePower: 30,
      attackElement: 'metal',
      defenderDef: boss.def,
      defenderElement: 'water',
      defenderRow: 'front',
      defenderVulnerableStacks: 2,
    }).totalDamage;
    expect(boosted).toBeGreaterThan(unboosted);

    const next = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    expect(next.phase).toBe('battle');
    expect(next.battle).not.toBeNull();
    expect(next.battle!.bossState?.charge).toBeNull();

    const shieldBreakIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'shield_broken' && ev.targetUid === boss.uid,
    );
    const interruptIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'boss_charge_interrupted' && ev.bossUid === boss.uid && ev.reason === 'shield_break',
    );
    const switchIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
    );
    const enterAtkIdx = next.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === TEST_ON_ENTER_METAL_PIERCE.id,
    );

    expect(shieldBreakIdx).toBeGreaterThanOrEqual(0);
    expect(interruptIdx).toBeGreaterThan(shieldBreakIdx);
    expect(switchIdx).toBeGreaterThan(interruptIdx);
    expect(enterAtkIdx).toBeGreaterThan(switchIdx);

    const enterAtkEv = next.lastEvents[enterAtkIdx];
    expect(enterAtkEv?.type).toBe('attack_resolved');
    if (enterAtkEv?.type === 'attack_resolved') {
      expect(enterAtkEv.damage).toBe(boosted);
    }

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    // 200 - 24 backlash - boosted on_enter damage (still above P1 threshold 100)
    expect(bossAfter.hp).toBe(200 - 24 - boosted);
    // Backlash vulnerable stacks (2) are protected through enemy EOT!
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(bossAfter.weakness).toBe(2);
  });

  it('Case 3: outgoing pending_echo breaks final-phase charging boss shield whose backlash KILLS sole boss -> incoming on_enter does NOT fire against dead boss and battle wins cleanly with deterministic stateHash', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_SELF_COST_STRIKE,
    ]);
    // f3_abyss Phase 2 (final phase, maxPhases=2): charge backlashDamageBp=2000 -> 40 self-damage on maxHp=200.
    // Sole boss has hp=20, shield=12.
    // Outgoing pending_echo=12 breaks shield=12 with 0 HP damage (boss still at hp=20 after dischargePendingEcho),
    // then post-action charge interrupt backlash deals 20 lethal self-damage -> boss dies (hp=0)!
    // Incoming ally has hp_pct cost + attack + gain_charge on_enter: MUST NOT fire against dead boss!
    const boss = makeUnit({
      uid: 'boss_r24_1_case3',
      speciesId: 'corrode_abyss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 20,
      maxHp: 200,
      shield: 12,
      def: 10,
      spd: 6,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const outgoing = makeUnit({
      uid: 'ally_out_r24_1_case3',
      element: 'metal',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 12, duration: 1 }],
    });
    const incoming = makeUnit({
      uid: 'ally_in_r24_1_case3',
      element: 'metal',
      row: 'back',
      hp: 100,
      maxHp: 100,
      charge: 0,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_SELF_COST_STRIKE.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_abyss',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: makeBossCharge('f3_abyss', 2, 2),
    };

    const start = makeBattleRunState({
      partyMembers: [outgoing, incoming],
      activeIndex: 0,
      enemies: [boss],
      bossState,
      content,
      floor: 3,
    });

    const nextA = step(start, { type: 'switch_active', memberIndex: 1 }, content);
    const nextB = step(start, { type: 'switch_active', memberIndex: 1 }, content);

    expect(nextA.phase).toBe('explore');
    expect(nextA.battle).toBeNull();
    expect(nextA.stats.battlesWon).toBe(start.stats.battlesWon + 1);
    expect(stateHash(nextA)).toBe(stateHash(nextB));

    const interruptEv = nextA.lastEvents.find(
      (ev) => ev.type === 'boss_charge_interrupted' && ev.bossUid === boss.uid && ev.reason === 'shield_break',
    );
    expect(interruptEv).toBeDefined();
    expect(
      nextA.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.uid === boss.uid && ev.side === 'enemy',
      ),
    ).toBe(true);
    expect(nextA.lastEvents.some((ev) => ev.type === 'boss_defeated')).toBe(true);

    // Incoming on_enter MUST NOT fire against dead boss (no attack, no hp_pct recoil, no +2 charge!)
    expect(
      nextA.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === TEST_ON_ENTER_SELF_COST_STRIKE.id,
      ),
    ).toBe(false);
    expect(
      nextA.lastEvents.some(
        (ev) => ev.type === 'status_damage' && ev.statusId === 'ember_recoil' && ev.targetUid === incoming.uid,
      ),
    ).toBe(false);
    const incomingAfter = nextA.party.members.find((m) => m.uid === incoming.uid)!;
    expect(incomingAfter.hp).toBe(100);
    expect(incomingAfter.charge).toBe(0);
  });

  it('Case 4 (Control): outgoing pending_echo === 0 (no discharge) preserves exact existing behavior and zero extra RNG', () => {
    const content = withExtraSkills([
      TEST_IDLE_CHARGE,
      TEST_ON_ENTER_EARTH_PIERCE_DEBUFF,
      TEST_ON_ENTER_METAL_PIERCE,
    ]);

    // 4a: No threshold crossed and pending_echo === 0 -> ZERO RNG consumed, exact switch -> on_enter flow
    const bossCalm = makeUnit({
      uid: 'boss_r24_1_ctrl_a',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 195,
      maxHp: 200,
      shield: 0,
      def: 5,
      spd: 6,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const outgoingZero = makeUnit({
      uid: 'ally_out_r24_1_ctrl',
      element: 'metal',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 20,
      skillIds: [TEST_IDLE_CHARGE.id],
      statuses: [],
    });
    const incomingCalm = makeUnit({
      uid: 'ally_in_r24_1_ctrl_a',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 20,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_METAL_PIERCE.id],
    });
    const bossStateCalm: BossBattleState = {
      archetypeId: 'f5_abyss_fume',
      bossUid: bossCalm.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [7000, 4500],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };

    const startCalm = makeBattleRunState({
      partyMembers: [outgoingZero, incomingCalm],
      activeIndex: 0,
      enemies: [bossCalm],
      bossState: bossStateCalm,
      content,
      floor: 5,
    });

    const nextCalm = step(startCalm, { type: 'switch_active', memberIndex: 1 }, content);
    expect(nextCalm.phase).toBe('battle');
    expect(nextCalm.battle!.bossState?.phase).toBe(1);
    expect(nextCalm.rngState).toEqual(startCalm.rngState);
    expect(
      nextCalm.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge'),
    ).toBe(false);
    expect(nextCalm.lastEvents[0]).toEqual({ type: 'active_switched', fromIndex: 0, toIndex: 1 });
    expect(
      nextCalm.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === TEST_ON_ENTER_METAL_PIERCE.id,
      ),
    ).toBe(true);

    // 4b: pending_echo === 0 where incoming on_enter itself pushes P1 boss (hp=150) to P1 threshold (140):
    //     on_enter hits Phase-1 fire boss (neutral, clamped to 140) and THEN P1->P2 transitions & cleanses P1 debuffs.
    const bossThreshold = makeUnit({
      uid: 'boss_r24_1_ctrl_b',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 150,
      maxHp: 200,
      shield: 0,
      def: 5,
      spd: 6,
      skillIds: [TEST_IDLE_CHARGE.id],
    });
    const incomingThreshold = makeUnit({
      uid: 'ally_in_r24_1_ctrl_b',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 25,
      spd: 15,
      skillIds: [TEST_IDLE_CHARGE.id, TEST_ON_ENTER_EARTH_PIERCE_DEBUFF.id],
    });
    const startThreshold = makeBattleRunState({
      partyMembers: [outgoingZero, incomingThreshold],
      activeIndex: 0,
      enemies: [bossThreshold],
      bossState: { ...bossStateCalm, bossUid: bossThreshold.uid },
      content,
      floor: 5,
    });

    const nextThreshold = step(startThreshold, { type: 'switch_active', memberIndex: 1 }, content);
    expect(nextThreshold.battle!.bossState?.phase).toBe(2);
    const swIdx = nextThreshold.lastEvents.findIndex((ev) => ev.type === 'active_switched');
    const atkIdx = nextThreshold.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === TEST_ON_ENTER_EARTH_PIERCE_DEBUFF.id,
    );
    const phIdx = nextThreshold.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
    expect(swIdx).toBe(0);
    expect(atkIdx).toBeGreaterThan(swIdx);
    expect(phIdx).toBeGreaterThan(atkIdx);
    const atkEv = nextThreshold.lastEvents[atkIdx];
    if (atkEv?.type === 'attack_resolved') {
      expect(atkEv.relation).toBe('neutral'); // earth vs P1 fire
      expect(atkEv.damage).toBe(10); // clamped from 150 -> 140
    }
    const bossAfterB = nextThreshold.battle!.enemies.find((e) => e.uid === bossThreshold.uid)!;
    expect(bossAfterB.hp).toBe(140);
    expect(getStatusStacks(bossAfterB, STATUS_VULNERABLE)).toBe(0);
    expect(getStatusStacks(bossAfterB, STATUS_ECHO)).toBe(0);
  });
});
