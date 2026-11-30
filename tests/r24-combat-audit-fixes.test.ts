import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  applyBattleStartRelicAndAffixHooks,
  collectCreatureAffixOnHitOps,
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from '../src/sim/battle/relics';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';

function buildCustomCombatPack(): ContentPack {
  const fireBreakSkill: SkillDef = {
    id: 'test_fire_break',
    name: '烈焰破盾反击',
    description: '破盾触发火行反击',
    clan: 'ember',
    element: 'fire',
    power: 10,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'on_break',
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 10 }],
  };
  const stripThenHitSkill: SkillDef = {
    id: 'test_strip_then_hit',
    name: '破壁流击',
    description: '剥盾后水行打击',
    clan: 'corrode',
    element: 'water',
    power: 20,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'active',
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'strip_shield', power: 50 },
      { kind: 'damage', power: 20 },
    ],
  };
  const stripThenDetonateSkill: SkillDef = {
    id: 'test_strip_then_detonate',
    name: '破壁引蚀',
    description: '剥盾后引爆蚀层',
    clan: 'corrode',
    element: 'water',
    power: 20,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'active',
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'strip_shield', power: 50 },
      { kind: 'detonate_status', statusId: 'corrode', from: 'target', consumeAll: true, powerPerStack: 10 },
    ],
  };
  const enterPokeSkill: SkillDef = {
    id: 'test_enter_poke',
    name: '入阵轻刺',
    description: '入阵触发金行轻击',
    clan: 'echo',
    element: 'metal',
    power: 8,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'on_enter',
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 8 }],
  };
  const enemyThorns1: SkillDef = {
    id: 'test_enemy_thorns_1',
    name: '铁棘反震壹',
    description: '受击反震壹',
    clan: 'seal',
    element: 'earth',
    power: 35,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'on_hit',
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 35 }],
  };
  const enemyThorns2: SkillDef = {
    id: 'test_enemy_thorns_2',
    name: '铁棘反震贰',
    description: '受击反震贰',
    clan: 'seal',
    element: 'earth',
    power: 20,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'on_hit',
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 20 }],
  };
  const basicHitSkill: SkillDef = {
    id: 'test_basic_hit',
    name: '常规一击',
    description: '常规一击',
    clan: 'echo',
    element: 'metal',
    power: 12,
    target: 'enemy_active',
    effect: 'damage',
    trigger: 'active',
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 12 }],
  };

  const rWaterOnce: RelicDef = {
    id: 'test_r_water_once',
    name: '水系单次重器',
    rarity: 'rare',
    category: 'combat',
    synergyTags: ['corrode', 'water'],
    description: '每战首次水行命中伤害 +50%',
    upsideSummary: '首次水行伤害 +50%',
    downsideSummary: '无',
    effects: [
      {
        hook: 'on_hit',
        elementFilter: 'water',
        oncePerBattle: true,
        op: { op: 'add_damage_bp', value: 5000 },
      },
    ],
  };
  const rGlobalOnce: RelicDef = {
    id: 'test_r_global_once',
    name: '全局单次重器',
    rarity: 'uncommon',
    category: 'combat',
    synergyTags: ['universal'],
    description: '每战首次命中伤害 +20%',
    upsideSummary: '首次伤害 +20%',
    downsideSummary: '无',
    effects: [
      {
        hook: 'on_hit',
        oncePerBattle: true,
        op: { op: 'add_damage_bp', value: 2000 },
      },
    ],
  };

  const testSpecies: SpeciesDef = {
    ...CONTENT_PACK.species[0]!,
    id: 'test_cascade_mon',
    name: '测验水灵',
    clan: 'corrode',
    element: 'water',
    rarity: 'common',
    skillIds: ['test_strip_then_hit', 'test_strip_then_detonate', 'test_fire_break'],
  };

  return {
    ...CONTENT_PACK,
    species: [...CONTENT_PACK.species, testSpecies],
    skills: [
      ...CONTENT_PACK.skills,
      fireBreakSkill,
      stripThenHitSkill,
      stripThenDetonateSkill,
      enterPokeSkill,
      enemyThorns1,
      enemyThorns2,
      basicHitSkill,
    ],
    relics: [...CONTENT_PACK.relics, rWaterOnce, rGlobalOnce],
  };
}

function makeBattleRunState(
  pack: ContentPack,
  opts: {
    readonly members: readonly CreatureInstance[];
    readonly activeIndex: number;
    readonly enemies: readonly CreatureInstance[];
    readonly relicIds?: readonly string[];
  },
): RunState {
  const base = createRun(96001, {
    starterParty: [{ speciesId: 'echo_eave' }],
    maxFloors: 5,
    content: pack,
  });
  const enc = base.dungeon.encounters[0]!;
  return {
    ...base,
    phase: 'battle',
    party: {
      activeIndex: opts.activeIndex,
      maxSize: 3,
      members: opts.members,
    },
    relics: (opts.relicIds ?? []).map((id) => ({
      id,
      active: true,
      charges: 0,
      maxCharges: 0,
      triggeredCount: 0,
    })),
    battle: {
      encounterId: enc.id,
      turn: 1,
      isBoss: false,
      enemies: opts.enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactAttempts: 0,
      maxPactAttempts: 2,
      pactTargetUid: null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 1500,
        breakdown: {
          baseBp: 1500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: null,
        conditionMet: false,
      },
      awaitingAction: 'player',
      brokenEnemyUids: [],
      enemyAdvantageHitsByUid: {},
      skillCooldowns: {},
      triggeredOnceKeys: [],
    },
  };
}

function makeCreature(overrides: Partial<CreatureInstance> & { readonly uid: string }): CreatureInstance {
  return {
    speciesId: 'test_cascade_mon',
    clan: 'corrode',
    element: 'water',
    level: 1,
    hp: 120,
    maxHp: 120,
    atk: 24,
    def: 14,
    spd: 20,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 2,
    maxCharge: 5,
    row: 'front',
    skillIds: ['test_basic_hit'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

describe('R24 Deep Audit Combat Fixes (P1-1, P1-2, P1-5 relics.ts, P2-3)', () => {
  it('[P1-1] preserves remaining unconsumed oncePerBattle damage relic bonus after an earlier cascade consumes only a subset of keys (direct damage & detonate_status)', () => {
    const pack = buildCustomCombatPack();
    const attacker = makeCreature({
      uid: 'p1',
      skillIds: ['test_strip_then_hit', 'test_strip_then_detonate', 'test_fire_break'],
    });
    const enemy = makeCreature({
      uid: 'e1',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'wood',
      hp: 300,
      maxHp: 300,
      atk: 5,
      def: 10,
      spd: 5,
      shield: 20,
      skillIds: ['test_basic_hit'],
    });

    // Baseline: ONLY test_r_water_once (+5000bp water oncePerBattle)
    const stateWaterOnly = makeBattleRunState(pack, {
      members: [attacker],
      activeIndex: 0,
      enemies: [enemy],
      relicIds: ['test_r_water_once'],
    });
    const afterWaterOnly = step(
      stateWaterOnly,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );
    const waterOnlyMainHit = afterWaterOnly.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'p1' && ev.skillId === 'test_strip_then_hit',
    );
    expect(waterOnlyMainHit?.type).toBe('attack_resolved');

    // Dual-relic: test_r_water_once (+5000bp water) + test_r_global_once (+2000bp global)
    // Prior strip_shield triggers fire_break (fire element) which consumes ONLY test_r_global_once!
    // The follow-up water damage effect MUST STILL receive test_r_water_once (+5000bp) and consume it!
    const stateBoth = makeBattleRunState(pack, {
      members: [attacker],
      activeIndex: 0,
      enemies: [enemy],
      relicIds: ['test_r_water_once', 'test_r_global_once'],
    });
    const afterBoth = step(
      stateBoth,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );
    const bothMainHit = afterBoth.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'p1' && ev.skillId === 'test_strip_then_hit',
    );
    expect(bothMainHit?.type).toBe('attack_resolved');
    if (waterOnlyMainHit?.type === 'attack_resolved' && bothMainHit?.type === 'attack_resolved') {
      expect(bothMainHit.damage).toBe(waterOnlyMainHit.damage);
    }
    expect(afterBoth.battle?.triggeredOnceKeys).toContain('relic:test_r_global_once:0');
    expect(afterBoth.battle?.triggeredOnceKeys).toContain('relic:test_r_water_once:0');

    // Same partial-consumption invariant on detonate_status!
    const enemyWithCorrode = makeCreature({
      ...enemy,
      statuses: [{ id: 'corrode', stacks: 3, duration: 3 }],
    });
    const detWaterOnly = step(
      makeBattleRunState(pack, {
        members: [attacker],
        activeIndex: 0,
        enemies: [enemyWithCorrode],
        relicIds: ['test_r_water_once'],
      }),
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      pack,
    );
    const detBoth = step(
      makeBattleRunState(pack, {
        members: [attacker],
        activeIndex: 0,
        enemies: [enemyWithCorrode],
        relicIds: ['test_r_water_once', 'test_r_global_once'],
      }),
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      pack,
    );
    const detOnlyHit = detWaterOnly.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'p1' && ev.skillId === 'test_strip_then_detonate',
    );
    const detBothHit = detBoth.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'p1' && ev.skillId === 'test_strip_then_detonate',
    );
    expect(detOnlyHit?.type).toBe('attack_resolved');
    expect(detBothHit?.type).toBe('attack_resolved');
    if (detOnlyHit?.type === 'attack_resolved' && detBothHit?.type === 'attack_resolved') {
      expect(detBothHit.damage).toBe(detOnlyHit.damage);
    }
    expect(detBoth.battle?.triggeredOnceKeys).toContain('relic:test_r_water_once:0');
    expect(detBoth.battle?.triggeredOnceKeys).toContain('relic:test_r_global_once:0');
  });

  it('[P1-2] hoists onHitTriggeredUids across handleBattleSwitch forced-replacement chain so enemy on_hit fires at most once per step', () => {
    const pack = buildCustomCombatPack();
    const deadLead = makeCreature({ uid: 'p0', hp: 0, row: 'front', skillIds: ['test_basic_hit'] });
    const fragileBench = makeCreature({
      uid: 'p1',
      hp: 1,
      maxHp: 60,
      row: 'back',
      skillIds: ['test_enter_poke'],
    });
    const sturdyBench = makeCreature({
      uid: 'p2',
      hp: 80,
      maxHp: 80,
      row: 'back',
      skillIds: ['test_enter_poke'],
    });
    const thornsEnemy = makeCreature({
      uid: 'e1',
      hp: 200,
      maxHp: 200,
      atk: 30,
      def: 10,
      spd: 10,
      row: 'front',
      skillIds: ['test_enemy_thorns_1'],
    });

    const state = makeBattleRunState(pack, {
      members: [deadLead, fragileBench, sturdyBench],
      activeIndex: 0,
      enemies: [thornsEnemy],
    });
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, pack);

    // Enemy e1 fires on_hit counter ONCE against p1 (KO'ing p1 and auto-promoting p2),
    // then p2's on_enter hits e1, and e1 MUST NOT fire on_hit a second time in the same switch step!
    const thornsHits = afterSwitch.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'e1' && ev.skillId === 'test_enemy_thorns_1',
    );
    expect(thornsHits).toHaveLength(1);
    expect(afterSwitch.party.activeIndex).toBe(2);
    expect(afterSwitch.party.members[2]?.hp).toBe(80);
  });

  it('[P1-5] guards malformed undefined affixes in computeRelicCombatProfile, resolveAttackerRelicModifiers, collectCreatureAffixOnHitOps, and applyBattleStartRelicAndAffixHooks', () => {
    const base = createRun(96002, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const malformedMember = {
      ...base.party.members[0]!,
      affixes: undefined as unknown as readonly string[],
    };
    const malformedParty = { ...base.party, members: [malformedMember] };

    expect(() => computeRelicCombatProfile([], malformedParty, CONTENT_PACK)).not.toThrow();
    expect(() =>
      resolveAttackerRelicModifiers([], malformedMember, 'metal', CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      collectCreatureAffixOnHitOps(malformedMember, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      applyBattleStartRelicAndAffixHooks({
        relics: [],
        party: malformedParty,
        enemies: [malformedMember],
        events: [],
        content: CONTENT_PACK,
      }),
    ).not.toThrow();
  });

  it('[P2-3] caps a unit carrying 2+ on_hit passives to at most 1 on_hit passive execution per hit/turn', () => {
    const pack = buildCustomCombatPack();
    const attacker = makeCreature({
      uid: 'p0',
      hp: 200,
      maxHp: 200,
      spd: 30,
      skillIds: ['test_basic_hit'],
    });
    const doubleThornsEnemy = makeCreature({
      uid: 'e1',
      hp: 200,
      maxHp: 200,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: ['test_enemy_thorns_1', 'test_enemy_thorns_2'],
    });

    const state = makeBattleRunState(pack, {
      members: [attacker],
      activeIndex: 0,
      enemies: [doubleThornsEnemy],
    });
    const afterHit = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const enemyOnHitEvents = afterHit.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === 'e1' &&
        (ev.skillId === 'test_enemy_thorns_1' || ev.skillId === 'test_enemy_thorns_2'),
    );
    expect(enemyOnHitEvents).toHaveLength(1);
    expect(enemyOnHitEvents[0]?.type === 'attack_resolved' && enemyOnHitEvents[0].skillId).toBe(
      'test_enemy_thorns_1',
    );
  });
});
