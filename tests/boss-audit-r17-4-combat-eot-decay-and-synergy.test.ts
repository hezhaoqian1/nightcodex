import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createInitialBattleState,
  resolveBossVictoryRewards,
} from '../src/sim/battle/combat';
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
  type RelicDef,
  type RunState,
  type SimEvent,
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
  readonly relicSynergyMode?: boolean;
  readonly battleRewardMode?: boolean;
  readonly floor?: number;
  readonly maxFloors?: number;
}): RunState {
  const base = createRun(91704, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: [],
    content: params.content,
    maxFloors: params.maxFloors ?? 5,
    ...(params.relicSynergyMode !== undefined
      ? { relicSynergyMode: params.relicSynergyMode }
      : {}),
    ...(params.battleRewardMode !== undefined
      ? { battleRewardMode: params.battleRewardMode }
      : {}),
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
    params.relicSynergyMode,
  );
  return {
    ...base,
    floor: params.floor ?? 3,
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

const TEST_GUARD_SELF: SkillDef = {
  id: 'test_r17_4_guard_self',
  name: '稳息自守',
  description: '为自身施加 5 点护盾。',
  element: 'metal',
  trigger: 'active',
  target: 'self',
  effect: 'shield',
  power: 5,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'shield', power: 5 }],
};

const TEST_PIERCE_FINISHER: SkillDef = {
  id: 'test_r17_4_pierce_finisher',
  name: '破阵直击',
  description: '造成 120 点穿透伤害。',
  element: 'metal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 120,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 120, pierceShield: true }],
};

const TEST_ON_ENTER_FINISHER: SkillDef = {
  id: 'test_r17_4_on_enter_finisher',
  name: '登阵裂击',
  description: '入场时对敌主目标造成 120 点穿透伤害。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 120,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 120, pierceShield: true }],
};

const TEST_ENEMY_EOT_PIERCE: SkillDef = {
  id: 'test_r17_4_enemy_eot_pierce',
  name: '末息灼刺',
  description: '回合末对敌方主战造成 10 点穿透伤害。',
  element: 'fire',
  trigger: 'on_turn_end',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10, pierceShield: true }],
};

const TEST_ENEMY_ON_BREAK_PIERCE: SkillDef = {
  id: 'test_r17_4_enemy_on_break_pierce',
  name: '碎盾回灼',
  description: '破盾时造成 10 点穿透伤害。',
  element: 'fire',
  trigger: 'on_break',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10, pierceShield: true }],
};

const TEST_PLAYER_ON_HIT_LOCK: SkillDef = {
  id: 'test_r17_4_player_on_hit_lock',
  name: '受击锁息',
  description: '受击时对敌全体施加 1 层封能。',
  element: 'metal',
  trigger: 'on_hit',
  target: 'enemy_all',
  effect: 'apply_status',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'enemy_all' }],
};

const TEST_PLAYER_ON_HIT_LOCK_AND_VULN: SkillDef = {
  id: 'test_r17_4_player_on_hit_lock_and_vuln',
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

function makeInstrumentedTrophyContent(extraSkills: readonly SkillDef[] = []): {
  readonly content: ContentPack;
  readonly trophyRelicId: string;
  readonly getSynergyTagReads: () => number;
  readonly resetSynergyTagReads: () => void;
} {
  const trophyRelicId = 'relic_test_r20_trophy_vision';
  let synergyTagReads = 0;
  const trophyRelic: RelicDef = {
    id: trophyRelicId,
    name: '观测仪奖章',
    description: '测试用稀有首领奖章：视野 +1，附带 burst 共鸣标签。',
    category: 'dungeon',
    rarity: 'rare',
    upsideSummary: '地牢视野 +1',
    downsideSummary: '无',
    effects: [],
    dungeonMod: { visionRadiusDelta: 1 },
    get synergyTags() {
      synergyTagReads += 1;
      return ['burst'] as const;
    },
  };
  const content: ContentPack = {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
    relics: [trophyRelic],
  };
  return {
    content,
    trophyRelicId,
    getSynergyTagReads: () => synergyTagReads,
    resetSynergyTagReads: () => {
      synergyTagReads = 0;
    },
  };
}

describe('R17 #4 [P2] Enemy EOT transient status decay runs AFTER runBossPostAction(enemyEotBossSnap) and BEFORE advanceBossTurnEnd', () => {
  it('interrupts charging boss when boss on_turn_end passive triggers player on_hit charge_lock (not prematurely decayed before runBossPostAction)', () => {
    const content = withExtraSkills([
      TEST_GUARD_SELF,
      TEST_ENEMY_EOT_PIERCE,
      TEST_PLAYER_ON_HIT_LOCK,
    ]);
    // f3_kiln Phase 1: interruptKinds includes charge_lock; backlashDamageBp=800 (16 dmg -> 190 -> 174 > 100), backlashVulnerable=2
    const boss = makeUnit({
      uid: 'boss_kiln_eot_passive_lock',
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
      skillIds: [TEST_GUARD_SELF.id, TEST_ENEMY_EOT_PIERCE.id],
    });
    const player = makeUnit({
      uid: 'player_eot_passive_lock',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id, TEST_PLAYER_ON_HIT_LOCK.id],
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

    const interruptEv = next.lastEvents.find((ev) => ev.type === 'boss_charge_interrupted');
    expect(interruptEv).toBeDefined();
    if (interruptEv?.type === 'boss_charge_interrupted') {
      expect(interruptEv.reason).toBe('charge_lock');
      expect(interruptEv.vulnerableApplied).toBe(2);
    }
    expect(next.battle!.bossState?.charge).toBeNull();

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    // Newly applied interrupt vulnerable (2) is protected by bossInterruptVulnProtected, while charge_lock (1) decays to 0
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(0);

    // Next turn (Turn 3, no new interrupt): vulnerable decays cleanly 2 -> 1
    const turn3Start: RunState = {
      ...next,
      party: {
        ...next.party,
        members: next.party.members.map((m) => ({ ...m, skillIds: [TEST_GUARD_SELF.id] })),
      },
      battle: {
        ...next.battle!,
        enemies: next.battle!.enemies.map((e) => ({ ...e, skillIds: [TEST_GUARD_SELF.id] })),
      },
    };
    const turn3 = step(turn3Start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(turn3.battle).not.toBeNull();
    const bossAfterT3 = turn3.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfterT3, STATUS_VULNERABLE)).toBe(1);
  });

  it('interrupts charging boss via boss pending_echo -> on_break -> player on_hit charge_lock AND preserves backlash vulnerable across same-call cleanseDebuffs phase transition', () => {
    const content = withExtraSkills([
      TEST_GUARD_SELF,
      TEST_ENEMY_ON_BREAK_PIERCE,
      TEST_PLAYER_ON_HIT_LOCK,
    ]);
    // Boss HP=110/200 (threshold=100). pending_echo=15 breaks player's shield (5 from start + 5 from TEST_GUARD_SELF = 10 -> broken!),
    // boss on_break deals 10 pierce dmg -> player on_hit applies charge_lock=1 -> runBossPostAction interrupts (16 backlash -> clamps 110->100)
    // -> transitions to Phase 2 (cleanseDebuffs=true, preserves interrupt vulnerable=2) -> decay protects vulnerable=2 and clears charge_lock=0!
    const boss = makeUnit({
      uid: 'boss_kiln_eot_echo_lock',
      speciesId: 'ember_kiln',
      element: 'earth',
      clan: 'ember',
      row: 'front',
      hp: 110,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 10,
      skillIds: [TEST_GUARD_SELF.id, TEST_ENEMY_ON_BREAK_PIERCE.id],
      statuses: [{ id: STATUS_PENDING_ECHO, stacks: 15, duration: 0 }],
    });
    const player = makeUnit({
      uid: 'player_eot_echo_lock',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      shield: 5,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id, TEST_PLAYER_ON_HIT_LOCK.id],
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
    const phaseIdx = next.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
    expect(interruptIdx).toBeGreaterThanOrEqual(0);
    expect(phaseIdx).toBeGreaterThan(interruptIdx);
    expect(next.battle!.bossState?.phase).toBe(2);
    expect(next.battle!.bossState?.charge).toBeNull();

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(bossAfter.hp).toBe(100);
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(2);
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(0);
  });

  it('preserves fresh charge_lock/vulnerable applied to boss[0] during add[1] EOT ([R23-1] single-pass parity) and decays them when add[0] precedes boss[1] (with deterministic stateHash)', () => {
    const content = withExtraSkills([
      TEST_GUARD_SELF,
      TEST_ENEMY_EOT_PIERCE,
      TEST_PLAYER_ON_HIT_LOCK_AND_VULN,
    ]);
    // Case A: enemies = [boss[0], add[1]]. boss[0] already ran its own EOT decay at i=0;
    // during add[1] EOT, player on_hit applies charge_lock=1 + vulnerable=1 to enemy_all and interrupts boss (+2 protected vuln).
    // Per [R23-1] single-pass parity with non-boss EOT, boss[0] keeps fresh charge_lock=1 and vulnerable=3, while add[1] decays to 0/0.
    const boss = makeUnit({
      uid: 'boss_kiln_add_eot_order',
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
      skillIds: [TEST_GUARD_SELF.id],
    });
    const add = makeUnit({
      uid: 'add_eot_trigger',
      speciesId: 'corrode_silt',
      element: 'metal',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 8,
      skillIds: [TEST_GUARD_SELF.id, TEST_ENEMY_EOT_PIERCE.id],
    });
    const player = makeUnit({
      uid: 'player_add_eot_counter',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id, TEST_PLAYER_ON_HIT_LOCK_AND_VULN.id],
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

    const runA = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const runB = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(stateHash(runA)).toBe(stateHash(runB));
    expect(runA.battle).not.toBeNull();
    expect(runA.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);

    const bossAfter = runA.battle!.enemies.find((e) => e.uid === boss.uid)!;
    const addAfter = runA.battle!.enemies.find((e) => e.uid === add.uid)!;
    expect(getStatusStacks(bossAfter, STATUS_CHARGE_LOCK)).toBe(1);
    expect(getStatusStacks(bossAfter, STATUS_VULNERABLE)).toBe(3);
    expect(getStatusStacks(addAfter, STATUS_CHARGE_LOCK)).toBe(0);
    expect(getStatusStacks(addAfter, STATUS_VULNERABLE)).toBe(0);

    // Case B: enemies = [add[0], boss[1]]. add[0] EOT triggers player on_hit -> interrupts boss[1] (+2 protected vuln)
    // BEFORE boss[1]'s i=1 EOT decay runs -> boss[1] decays charge_lock 1->0 and unprotected vulnerable 3->2 (protecting 2).
    const startNonFirst = makeBattleRunState({
      partyMembers: [player],
      enemies: [{ ...add, row: 'front' }, { ...boss, row: 'back' }],
      bossState,
      content,
    });
    const runNF = step(startNonFirst, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(runNF.battle).not.toBeNull();
    expect(runNF.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const bossAfterNF = runNF.battle!.enemies.find((e) => e.uid === boss.uid)!;
    expect(getStatusStacks(bossAfterNF, STATUS_CHARGE_LOCK)).toBe(0);
    expect(getStatusStacks(bossAfterNF, STATUS_VULNERABLE)).toBe(2);
  });

  it('control: runs decay BEFORE advanceBossTurnEnd so boss EOT corrode death still collapses living add to vulnerable=2 and shield=0', () => {
    const content = withExtraSkills([TEST_GUARD_SELF]);
    // Boss in final Phase 2 with hp=3 and corrode=3 (9 dmg > 5 shield from TEST_GUARD_SELF + 3 hp -> kills boss at EOT).
    // Living add has shield=15 and vulnerable=1; decay must run BEFORE advanceBossTurnEnd sets collapse vulnerable=2!
    const boss = makeUnit({
      uid: 'boss_fume_corrode_death',
      speciesId: 'corrode_fume',
      element: 'fire',
      clan: 'corrode',
      row: 'front',
      hp: 3,
      maxHp: 200,
      shield: 0,
      atk: 10,
      def: 4,
      spd: 10,
      skillIds: [TEST_GUARD_SELF.id],
      statuses: [{ id: STATUS_CORRODE, stacks: 3, duration: 0 }],
    });
    const add = makeUnit({
      uid: 'add_collapse_check',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 15,
      atk: 10,
      def: 4,
      spd: 8,
      skillIds: [TEST_GUARD_SELF.id],
      statuses: [{ id: STATUS_VULNERABLE, stacks: 1, duration: 0 }],
    });
    const player = makeUnit({
      uid: 'player_collapse_check',
      element: 'metal',
      row: 'front',
      hp: 250,
      maxHp: 250,
      atk: 20,
      def: 5,
      spd: 25,
      skillIds: [TEST_GUARD_SELF.id],
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 1,
      charge: null,
    };

    const start = makeBattleRunState({
      partyMembers: [player],
      enemies: [boss, add],
      bossState,
      content,
    });

    const next = step(start, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(next.battle).not.toBeNull();

    const bossAfter = next.battle!.enemies.find((e) => e.uid === boss.uid)!;
    const addAfter = next.battle!.enemies.find((e) => e.uid === add.uid)!;
    expect(bossAfter.hp).toBe(0);
    expect(addAfter.shield).toBe(0);
    expect(getStatusStacks(addAfter, STATUS_VULNERABLE)).toBe(2);
  });
});

describe('R20 minor hygiene: resolveBossVictoryRewards forwards relicSynergyMode into computeRelicCombatProfile', () => {
  it('forwards params.relicSynergyMode in direct resolveBossVictoryRewards calls (and skips synergy evaluation when false/omitted)', () => {
    const { content, trophyRelicId, getSynergyTagReads, resetSynergyTagReads } =
      makeInstrumentedTrophyContent();
    const run = createRun(92001, {
      starterParty: [{ speciesId: 'corrode_silt' }],
      startingRelicIds: [],
      content,
      maxFloors: 5,
      relicSynergyMode: true,
      battleRewardMode: false,
    });
    const bossState: BossBattleState = {
      archetypeId: 'f3_kiln',
      bossUid: 'boss_r20_direct',
      phase: 2,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    };
    const baseVision = run.dungeon.visionRadius;

    resetSynergyTagReads();
    const eventsOn: SimEvent[] = [];
    const resOn = resolveBossVictoryRewards({
      bossState,
      party: run.party,
      relics: run.relics,
      rngState: run.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: run.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: eventsOn,
      content,
      dungeon: run.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
      altarMode: false,
      relicSynergyMode: true,
    });
    expect(resOn.relics.some((r) => r.id === trophyRelicId)).toBe(true);
    expect(resOn.dungeon.visionRadius).toBe(baseVision + 1);
    expect(getSynergyTagReads()).toBeGreaterThan(0);

    // Control: relicSynergyMode=false must NOT evaluate relic synergies
    resetSynergyTagReads();
    const eventsOff: SimEvent[] = [];
    const resOff = resolveBossVictoryRewards({
      bossState,
      party: run.party,
      relics: run.relics,
      rngState: run.rngState,
      floor: 3,
      maxFloors: 5,
      floorHostility: run.floorHostility,
      bossPacted: false,
      standardHealAmount: 0,
      events: eventsOff,
      content,
      dungeon: run.dungeon,
      floorThemeMode: false,
      battleRewardMode: false,
      altarMode: false,
      relicSynergyMode: false,
    });
    expect(resOff.relics.some((r) => r.id === trophyRelicId)).toBe(true);
    expect(resOff.dungeon.visionRadius).toBe(baseVision + 1);
    expect(getSynergyTagReads()).toBe(0);
  });

  it('forwards state.relicSynergyMode on real step(use_skill) boss victory in resolveSpeedOrderedBattleTurn', () => {
    const { content, trophyRelicId, getSynergyTagReads, resetSynergyTagReads } =
      makeInstrumentedTrophyContent([TEST_PIERCE_FINISHER, TEST_GUARD_SELF]);
    const makeState = (relicSynergyMode: boolean): RunState => {
      const boss = makeUnit({
        uid: 'boss_r20_use_skill',
        speciesId: 'ember_kiln',
        element: 'fire',
        clan: 'ember',
        row: 'front',
        hp: 1,
        maxHp: 200,
        shield: 0,
        atk: 10,
        def: 4,
        spd: 8,
        skillIds: [TEST_GUARD_SELF.id],
      });
      const player = makeUnit({
        uid: 'player_r20_use_skill',
        element: 'metal',
        row: 'front',
        hp: 250,
        maxHp: 250,
        atk: 40,
        def: 5,
        spd: 25,
        skillIds: [TEST_PIERCE_FINISHER.id],
      });
      return makeBattleRunState({
        partyMembers: [player],
        enemies: [boss],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
        content,
        relicSynergyMode,
        battleRewardMode: false,
        floor: 3,
        maxFloors: 5,
      });
    };

    const startOn = makeState(true);
    const baseVision = startOn.dungeon.visionRadius;
    resetSynergyTagReads();
    const winA = step(startOn, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const readsAfterA = getSynergyTagReads();
    resetSynergyTagReads();
    const winB = step(startOn, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);

    expect(stateHash(winA)).toBe(stateHash(winB));
    expect(winA.phase).toBe('explore');
    expect(winA.battle).toBeNull();
    expect(winA.relics.some((r) => r.id === trophyRelicId)).toBe(true);
    expect(winA.dungeon.visionRadius).toBe(baseVision + 1);
    expect(readsAfterA).toBeGreaterThan(0);

    // Control: relicSynergyMode=false
    const startOff = makeState(false);
    resetSynergyTagReads();
    const winOff = step(startOff, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(winOff.phase).toBe('explore');
    expect(winOff.relics.some((r) => r.id === trophyRelicId)).toBe(true);
    expect(getSynergyTagReads()).toBe(0);
  });

  it('forwards state.relicSynergyMode on real step(switch_active) on_enter boss victory in handleBattleSwitch', () => {
    const { content, trophyRelicId, getSynergyTagReads, resetSynergyTagReads } =
      makeInstrumentedTrophyContent([TEST_ON_ENTER_FINISHER, TEST_GUARD_SELF]);
    const makeState = (relicSynergyMode: boolean): RunState => {
      const boss = makeUnit({
        uid: 'boss_r20_switch_kill',
        speciesId: 'ember_kiln',
        element: 'fire',
        clan: 'ember',
        row: 'front',
        hp: 1,
        maxHp: 200,
        shield: 0,
        atk: 10,
        def: 4,
        spd: 8,
        skillIds: [TEST_GUARD_SELF.id],
      });
      const lead = makeUnit({
        uid: 'player_r20_switch_lead',
        element: 'metal',
        row: 'front',
        hp: 250,
        maxHp: 250,
        atk: 20,
        def: 5,
        spd: 25,
        skillIds: [TEST_GUARD_SELF.id],
      });
      const striker = makeUnit({
        uid: 'player_r20_switch_striker',
        element: 'metal',
        row: 'back',
        hp: 250,
        maxHp: 250,
        atk: 40,
        def: 5,
        spd: 25,
        skillIds: [TEST_GUARD_SELF.id, TEST_ON_ENTER_FINISHER.id],
      });
      return makeBattleRunState({
        partyMembers: [lead, striker],
        activeIndex: 0,
        enemies: [boss],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
        content,
        relicSynergyMode,
        battleRewardMode: false,
        floor: 3,
        maxFloors: 5,
      });
    };

    const startOn = makeState(true);
    const baseVision = startOn.dungeon.visionRadius;
    resetSynergyTagReads();
    const winOn = step(startOn, { type: 'switch_active', memberIndex: 1 }, content);
    expect(winOn.phase).toBe('explore');
    expect(winOn.battle).toBeNull();
    expect(winOn.relics.some((r) => r.id === trophyRelicId)).toBe(true);
    expect(winOn.dungeon.visionRadius).toBe(baseVision + 1);
    expect(getSynergyTagReads()).toBeGreaterThan(0);

    // Control: relicSynergyMode=false
    const startOff = makeState(false);
    resetSynergyTagReads();
    const winOff = step(startOff, { type: 'switch_active', memberIndex: 1 }, content);
    expect(winOff.phase).toBe('explore');
    expect(winOff.relics.some((r) => r.id === trophyRelicId)).toBe(true);
    expect(getSynergyTagReads()).toBe(0);
  });
});
