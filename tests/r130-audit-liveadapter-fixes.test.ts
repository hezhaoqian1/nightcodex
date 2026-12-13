import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function walkIntoFirstBattle(): RunState {
  let state = createRun(20261213, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: Array<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeUnit(
  base: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return {
    ...base,
    ...overrides,
  };
}

function makeRelicInst(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function estimateIntentDmg(
  attacker: CreatureInstance,
  skill: SkillDef,
  defender: CreatureInstance,
  basePower: number,
): number {
  return computeIntegerSkillDamage({
    attackerAtk: attacker.atk,
    skillPower: 100,
    basePower,
    ...(attacker.powerScaleBp !== undefined ? { powerScaleBp: attacker.powerScaleBp } : {}),
    attackElement: skill.element,
    defenderDef: defender.def,
    defenderElement: defender.element,
    defenderRow: defender.row,
    attackerClan: attacker.clan,
    ...(skill.clan !== undefined ? { skillClan: skill.clan } : {}),
    attackerHp: attacker.hp,
    attackerMaxHp: attacker.maxHp,
  }).totalDamage;
}

const PASSIVE_HP_PCT_ENTER: SkillDef = {
  id: 'r130_passive_hp_pct_enter',
  name: '燃血入阵',
  element: 'fire',
  effect: 'shield',
  target: 'self',
  power: 0,
  cost: { type: 'hp_pct', amount: 2500 },
  trigger: 'on_enter',
  effects: [{ kind: 'gain_charge', amount: 1 }],
  description: '入场燃血蓄能',
};

const PASSIVE_STACK_COST_ENTER: SkillDef = {
  id: 'r130_passive_stack_cost_enter',
  name: '耗印护体',
  element: 'earth',
  effect: 'shield',
  target: 'self',
  power: 0,
  cost: { type: 'stacks', statusId: 'ember', from: 'self', amount: 2 },
  trigger: 'on_enter',
  effects: [{ kind: 'shield', power: 2 }],
  description: '消耗自身2层烬并获小盾',
};

const PASSIVE_SECOND_STACK_ENTER: SkillDef = {
  id: 'r130_passive_second_stack_enter',
  name: '余烬成盾',
  element: 'earth',
  effect: 'shield',
  target: 'self',
  power: 0,
  cost: { type: 'stacks', statusId: 'ember', from: 'self', amount: 2 },
  trigger: 'on_enter',
  effects: [{ kind: 'shield', power: 40 }],
  description: '需2层烬生成高额护盾',
};

const PASSIVE_ON_HIT_A: SkillDef = {
  id: 'r130_passive_on_hit_a',
  name: '受击反护甲',
  element: 'earth',
  effect: 'shield',
  target: 'self',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'shield', power: 10 }],
  description: '受击时获小盾',
};

const PASSIVE_ON_HIT_B: SkillDef = {
  id: 'r130_passive_on_hit_b',
  name: '受击二次大盾',
  element: 'earth',
  effect: 'shield',
  target: 'self',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'shield', power: 80 }],
  description: '不应同回合第二次触发',
};

const STRIP_ZERO_SKILL: SkillDef = {
  id: 'r130_strip_zero',
  name: '虚晃破盾',
  element: 'metal',
  effect: 'damage',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [{ kind: 'strip_shield', power: 0 }],
  description: '零威力破盾边界',
};

const STRIP_NAN_SKILL: SkillDef = {
  id: 'r130_strip_nan',
  name: '畸形破盾',
  element: 'metal',
  effect: 'damage',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [{ kind: 'strip_shield', power: Number.NaN }],
  description: 'NaN威力破盾边界',
};

const GAIN_CHARGE_ALLY_ALL_PASSIVE: SkillDef = {
  id: 'r130_passive_gain_charge_all',
  name: '全队蓄能入阵',
  element: 'wood',
  effect: 'shield',
  target: 'ally_all',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_enter',
  effects: [{ kind: 'gain_charge', amount: 2 }],
  description: '全队存活灵兽充能+2',
};

const PASSIVE_ALLY_ON_HIT_REQUIRES_CHARGE: SkillDef = {
  id: 'r130_passive_ally_on_hit_charge',
  name: '蓄能护阵',
  element: 'earth',
  effect: 'shield',
  target: 'ally_all',
  power: 0,
  cost: { type: 'charge', amount: 2 },
  trigger: 'on_hit',
  effects: [{ kind: 'shield', power: 60 }],
  description: '耗2充能给全队大盾',
};

const ENEMY_HEAVY_STRIKE: SkillDef = {
  id: 'r130_enemy_heavy_strike',
  name: '重锤直击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 80,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [{ kind: 'damage', power: 80 }],
  description: '单体直击',
};

const ENEMY_AOE_STRIKE: SkillDef = {
  id: 'r130_enemy_aoe_strike',
  name: '震荡波',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_all',
  power: 60,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [{ kind: 'damage', power: 60 }],
  description: '群攻',
};

const ENEMY_STRIP_ZERO: SkillDef = {
  id: 'r130_enemy_strip_zero',
  name: '敌方虚破',
  element: 'metal',
  effect: 'damage',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [
    { kind: 'strip_shield', power: 0 },
    { kind: 'damage', power: 60 },
  ],
  description: '零威力破盾后直击',
};

const RELIC_SPARSE_ONCE_DAMAGE: RelicDef = {
  id: 'r130_relic_sparse_once_dmg',
  name: '缺槽一次性增伤符',
  description: '含空占位项的一次性增伤遗物',
  category: 'combat',
  rarity: 'rare',
  synergyTags: ['ember'],
  upsideSummary: '首击增伤',
  downsideSummary: '无',
  effects: [
    null as unknown as RelicDef['effects'][number],
    {
      hook: 'on_hit',
      oncePerBattle: true,
      op: { op: 'add_damage_bp', value: 5000 },
    },
  ],
};

const RELIC_NONSTRING_NAME_PACT: RelicDef = {
  id: 'r130_relic_nonstring_name',
  name: undefined as unknown as string,
  description: '非字符串名称测试',
  category: 'pact',
  rarity: 'common',
  synergyTags: ['seal'],
  upsideSummary: '结契增益',
  downsideSummary: '无',
  effects: [
    {
      hook: 'on_pact_calc',
      op: { op: 'modify_pact_bp', value: 1000 },
    },
  ],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    PASSIVE_HP_PCT_ENTER,
    PASSIVE_STACK_COST_ENTER,
    PASSIVE_SECOND_STACK_ENTER,
    PASSIVE_ON_HIT_A,
    PASSIVE_ON_HIT_B,
    STRIP_ZERO_SKILL,
    STRIP_NAN_SKILL,
    GAIN_CHARGE_ALLY_ALL_PASSIVE,
    PASSIVE_ALLY_ON_HIT_REQUIRES_CHARGE,
    ENEMY_HEAVY_STRIKE,
    ENEMY_AOE_STRIKE,
    ENEMY_STRIP_ZERO,
  ],
  relics: [
    ...CONTENT_PACK.relics,
    RELIC_SPARSE_ONCE_DAMAGE,
    RELIC_NONSTRING_NAME_PACT,
  ],
  affixes: [
    ...CONTENT_PACK.affixes,
    {
      id: 'r130_malformed_neg_pact_affix',
      name: undefined as unknown as string,
      polarity: 'negative',
      statMod: { pactBonusBp: -500 },
      summary: '畸形非字符串名称词条',
    } as unknown as ContentPack['affixes'][number],
  ],
};

describe('R130 Audit Stream A: liveAdapter passive costs/on_hit/strip_shield/gain_charge, compact relic onceKey, and malformed affix/relic name guards', () => {
  const baseBattle = walkIntoFirstBattle();

  it('1. [P1 #2a] triggerPlayerSimPassives deducts hp_pct recoil so switchForecast lethalRisk matches real step() death', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_ally_0',
      hp: 100,
      maxHp: 100,
      shield: 0,
      skillIds: ['basic_strike'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r130_ally_1',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      atk: 15,
      def: 10,
      spd: 10,
      shield: 0,
      statuses: [],
      skillIds: [PASSIVE_HP_PCT_ENTER.id, 'basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_foe_0',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 10,
      spd: 10,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_HEAVY_STRIKE.id],
    });

    const probeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: ENEMY_HEAVY_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 35,
          },
        ],
      },
    };
    const probeAfter = step(probeState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    // bench maxHp=200, 25% recoil = 50 HP; total HP lost = 200 - finalHp
    const finalHpFrom200 = probeAfter.party.members[1]!.hp;
    const totalLoss = 200 - finalHpFrom200;
    const enemyHitOnly = totalLoss - 50;
    expect(enemyHitOnly).toBeGreaterThan(0);

    // Set bench HP to enemyHitOnly + 10: survives if hp_pct recoil is ignored, DIES in real step() because 50 recoil drops HP below enemyHitOnly!
    const boundaryHp = Math.max(51, enemyHitOnly + 10);
    expect(boundaryHp - 50).toBeLessThanOrEqual(enemyHitOnly);
    const lethalState: RunState = {
      ...probeState,
      party: {
        ...probeState.party,
        members: [active, makeUnit(bench, { hp: boundaryHp })],
      },
    };
    const realAfter = step(lethalState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    expect(realAfter.party.members[1]!.hp).toBe(0);

    const vm = projectRunStateToViewModel(lethalState, { content: TEST_PACK });
    expect(vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
  });

  it('2. [P1 #2b] triggerPlayerSimPassives deducts stacks cost so second stack-cost passive cannot double-spend same stacks', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_s_ally_0',
      hp: 100,
      maxHp: 100,
      skillIds: ['basic_strike'],
    });
    // Bench has ONLY 2 ember stacks: passive #1 spends them for +2 shield, so passive #2 (+40 shield) CANNOT fire!
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r130_s_ally_1',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      def: 10,
      shield: 0,
      statuses: [{ id: 'ember', stacks: 2, duration: -1 }],
      skillIds: [PASSIVE_STACK_COST_ENTER.id, PASSIVE_SECOND_STACK_ENTER.id, 'basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_s_foe_0',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      atk: 45,
      def: 10,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_HEAVY_STRIKE.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: ENEMY_HEAVY_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: estimateIntentDmg(foe, ENEMY_HEAVY_STRIKE, active, 80),
          },
        ],
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const realNetLoss = 150 - realAfter.party.members[1]!.hp;
    expect(realNetLoss).toBeGreaterThan(15);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(realNetLoss);
  });

  it('3. [P1 #2c] on_hit passive loop enforces once-per-turn cap inside for-loop (2 on_hit passives do not double-trigger)', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_oh_ally_0',
      hp: 100,
      maxHp: 100,
      spd: 30,
      skillIds: ['basic_strike'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r130_oh_ally_1',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      def: 10,
      shield: 0,
      statuses: [],
      skillIds: [PASSIVE_ON_HIT_A.id, PASSIVE_ON_HIT_B.id, 'basic_strike'],
    });
    const foe0 = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_oh_foe_0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_HEAVY_STRIKE.id],
    });
    const foe1 = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_oh_foe_1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      spd: 12,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_HEAVY_STRIKE.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        enemies: [foe0, foe1],
        enemyIntents: [
          {
            actorUid: foe0.uid,
            skillId: ENEMY_HEAVY_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: estimateIntentDmg(foe0, ENEMY_HEAVY_STRIKE, active, 80),
          },
          {
            actorUid: foe1.uid,
            skillId: ENEMY_HEAVY_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: estimateIntentDmg(foe1, ENEMY_HEAVY_STRIKE, active, 80),
          },
        ],
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const realNetLoss = 150 - realAfter.party.members[1]!.hp;
    // Both foes acted AFTER switch_active (active.spd=30 > foe0.spd=20 > foe1.spd=12):
    // foe0 triggered ONLY PASSIVE_ON_HIT_A (+10 shield), which foe1 broke completely (0 shield left; +80 PASSIVE_ON_HIT_B did NOT fire).
    expect(realAfter.party.members[1]!.shield).toBe(0);
    expect(realNetLoss).toBeGreaterThan(40);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    // If PASSIVE_ON_HIT_B (+80 shield) erroneously fired after PASSIVE_ON_HIT_A on foe0's hit,
    // foe1's hit would be completely absorbed -> estimatedNetDamage would be much lower than realNetLoss!
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(realNetLoss);
  });

  it('4. [P1 #2d] strip_shield with power <= 0 or NaN skips stripping (no false shield break or false interruptsBossCharge)', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_ss_ally_0',
      hp: 120,
      maxHp: 120,
      skillIds: [STRIP_ZERO_SKILL.id, STRIP_NAN_SKILL.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_ss_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      shield: 1,
      statuses: [],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 180,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['shield_break'],
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 38,
          },
        ],
      },
    };
    const realAfter0 = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    expect(realAfter0.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(realAfter0.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(false);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const sk0 = vm.battle?.activeSkills?.[0];
    const sk1 = vm.battle?.activeSkills?.[1];
    expect(sk0).toBeDefined();
    expect(sk1).toBeDefined();
    expect(sk0?.castable).toBe(true);
    expect(sk1?.castable).toBe(true);
    expect(sk0?.interruptsBossCharge).not.toBe(true);
    expect(sk1?.interruptsBossCharge).not.toBe(true);
    expect(sk0?.impactPreview?.effectSummary ?? '').not.toContain('破盾');
    expect(sk1?.impactPreview?.effectSummary ?? '').not.toContain('破盾');
    expect(sk0?.impactPreview?.effectSummary ?? '').not.toContain('削盾');
    expect(sk1?.impactPreview?.effectSummary ?? '').not.toContain('削盾');
  });

  it('4b. [P1 #2d-enemy] enemy strip_shield with power <= 0 does not strip bench shield in switchForecast', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_es_ally_0',
      hp: 100,
      maxHp: 100,
      skillIds: ['basic_strike'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r130_es_ally_1',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      def: 10,
      shield: 1,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_es_foe_0',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      atk: 30,
      def: 10,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_STRIP_ZERO.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: ENEMY_STRIP_ZERO.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: estimateIntentDmg(foe, ENEMY_STRIP_ZERO, active, 60),
          },
        ],
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const realNetLoss = 150 - realAfter.party.members[1]!.hp;
    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    // Bench's 1 shield must absorb 1 damage instead of being stripped by power: 0!
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(realNetLoss);

    // Fallback path (L7104) when foe does NOT hold skill in skillIds (non-isLiveExact):
    // strip_shield with power: 0 must ALSO preserve bench's 1 shield (so hp=20 survives 20 dmg with 1 HP left)!
    const fallbackActive = makeUnit(active, { element: 'earth', def: 10 });
    const fallbackBench = makeUnit(bench, { element: 'earth', def: 10, hp: 20, shield: 1 });
    const fallbackState: RunState = {
      ...state,
      party: { ...state.party, activeIndex: 0, members: [fallbackActive, fallbackBench] },
      battle: {
        ...state.battle!,
        enemies: [makeUnit(foe, { skillIds: [] })],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: ENEMY_STRIP_ZERO.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 20,
          },
        ],
      },
    };
    const fallbackVm = projectRunStateToViewModel(fallbackState, { content: TEST_PACK });
    // With 20 incoming damage and bench shield = 1 intact (power: 0 skipped), net damage MUST be 19 (not 20) & NOT lethal
    expect(fallbackVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(19);
    expect(fallbackVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
  });

  it('5. [P1 #2e] executePlayerStructuredPassiveOnSim gain_charge with target ally_all charges surviving bench allies', () => {
    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_gc_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      def: 10,
      spd: 30,
      charge: 0,
      maxCharge: 4,
      shield: 0,
      statuses: [],
      skillIds: [PASSIVE_ALLY_ON_HIT_REQUIRES_CHARGE.id, 'basic_strike'],
    });
    const bench1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r130_gc_ally_1',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      def: 10,
      charge: 0,
      maxCharge: 4,
      shield: 0,
      statuses: [],
      skillIds: [GAIN_CHARGE_ALLY_ALL_PASSIVE.id, 'basic_strike'],
    });
    const foe0 = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_gc_foe_0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      spd: 22,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_AOE_STRIKE.id],
    });
    const foe1 = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_gc_foe_1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      spd: 12,
      shield: 0,
      statuses: [],
      skillIds: [ENEMY_HEAVY_STRIKE.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0, bench1] },
      battle: {
        ...baseBattle.battle!,
        enemies: [foe0, foe1],
        enemyIntents: [
          {
            actorUid: foe0.uid,
            skillId: ENEMY_AOE_STRIKE.id,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: estimateIntentDmg(foe0, ENEMY_AOE_STRIKE, ally0, 60),
          },
          {
            actorUid: foe1.uid,
            skillId: ENEMY_HEAVY_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: estimateIntentDmg(foe1, ENEMY_HEAVY_STRIKE, ally0, 80),
          },
        ],
      },
    };
    // When bench1 switches in (ally0.spd=30 > foe0.spd=22 > foe1.spd=12), GAIN_CHARGE_ALLY_ALL_PASSIVE gives ally0 +2 charge.
    // Then foe0's AoE hits ally0 -> ally0 spends 2 charge to trigger PASSIVE_ALLY_ON_HIT_REQUIRES_CHARGE (+60 shield to all allies),
    // blocking foe1's subsequent strike on bench1!
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const realNetLoss = 150 - realAfter.party.members[1]!.hp;
    expect(realAfter.party.members[0]!.charge).toBe(0);
    expect(realAfter.party.members[1]!.shield).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(realNetLoss);
  });

  it('6. [P1 #3] buildContentIndex uses compact index for relic onceKey matching relics.ts collectRelicEffects', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_rk_ally_0',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r130_rk_foe_0',
      element: 'earth',
      hp: 400,
      maxHp: 400,
      atk: 10,
      def: 10,
      shield: 0,
      statuses: [],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [makeRelicInst(RELIC_SPARSE_ONCE_DAMAGE.id)],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: {
        ...baseBattle.battle!,
        enemies: [foe],
        triggeredOnceKeys: [],
      },
    };
    const afterFirstHit = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    // Engine records compact index 0 despite null entry at raw index 0
    expect(afterFirstHit.battle?.triggeredOnceKeys).toContain(`relic:${RELIC_SPARSE_ONCE_DAMAGE.id}:0`);

    // On second hit, relic oncePerBattle is ALREADY exhausted
    const hpBeforeSecond = afterFirstHit.battle!.enemies[0]!.hp;
    const afterSecondHit = step(afterFirstHit, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    const actualSecondDamage = hpBeforeSecond - afterSecondHit.battle!.enemies[0]!.hp;

    const vmAfterFirst = projectRunStateToViewModel(afterFirstHit, { content: TEST_PACK });
    const preview = vmAfterFirst.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(preview).toContain(`约 ${actualSecondDamage} 伤`);
  });

  it('7. [P2 #6] collectRelicAndAffixPactBonusDetailsView survives non-string affixDef.name and relic def.name without crashing', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r130_mn_ally_0',
      hp: 100,
      maxHp: 100,
      affixes: ['r130_malformed_neg_pact_affix'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [makeRelicInst(RELIC_NONSTRING_NAME_PACT.id)],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
    };

    expect(() => projectRunStateToViewModel(state, { content: TEST_PACK })).not.toThrow();
    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const details = vm.battle?.binding?.breakdown?.relicAffixBonusDetails ?? [];
    expect(details.some((d) => d.includes('▼r130_malformed_neg_pact_affix'))).toBe(true);
    expect(details.some((d) => d.includes(`遗物「${RELIC_NONSTRING_NAME_PACT.id}」`))).toBe(true);
    expect(details.join(' ')).not.toContain('undefined');
  });
});
