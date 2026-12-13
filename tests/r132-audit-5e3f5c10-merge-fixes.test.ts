import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillCost,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function findFirstBattle(seed: number): RunState {
  let state = createRun(seed, {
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
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      for (const dir of cur.path) {
        state = step(state, { type: 'move', dir }, CONTENT_PACK);
        if (state.phase === 'battle' && state.battle !== null) {
          return state;
        }
      }
      break;
    }
    for (const e of dirs) {
      const nx = cur.x + e.dx;
      const ny = cur.y + e.dy;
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
        q.push({ x: nx, y: ny, path: [...cur.path, e.dir] });
      }
    }
  }
  throw new Error(`No battle found for seed ${seed}`);
}

function makeUnit(
  base: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return { ...base, ...overrides };
}

const ADD_ZERO_STRIP_STRIKE: SkillDef = {
  id: 'r132_add_zero_strip_strike',
  name: '空剥轻击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 10,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [
    { kind: 'strip_shield', power: 0 },
    { kind: 'damage', power: 10 },
  ],
  description: '零力剥盾后轻击',
};

const ALLY_ON_HIT_WEAK_FREE: SkillDef = {
  id: 'r132_ally_on_hit_weak_free',
  name: '受击施弱',
  element: 'earth',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
  description: '受击给攻击者施2层虚弱',
};

const ALLY_ON_HIT_ALLY_ALL_CHARGE: SkillDef = {
  id: 'r132_ally_on_hit_ally_all_charge',
  name: '共鸣回能',
  element: 'earth',
  effect: 'shield',
  target: 'ally_all',
  power: 0,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'gain_charge', amount: 1 }],
  description: '受击为全队回复1点充能',
};

const ACTIVE_STRUCTURED_WEAK_1: SkillDef = {
  id: 'r132_active_structured_weak_1',
  name: '定印施弱',
  element: 'earth',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0,
  trigger: 'active',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
  description: '施1层虚弱',
};

const ALLY_ON_HIT_CHARGE_1_WEAK: SkillDef = {
  id: 'r132_ally_on_hit_c1_weak',
  name: '充能反弱',
  element: 'earth',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'charge', amount: 1 },
  trigger: 'on_hit',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
  description: '受击耗1充能施2层虚弱',
};

const ALLY_ON_HIT_POKE: SkillDef = {
  id: 'r132_ally_on_hit_poke',
  name: '轻触反击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 10,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'damage', power: 10 }],
  description: '受击轻反',
};

const BOSS_ON_HIT_AOE_COUNTER: SkillDef = {
  id: 'r132_boss_on_hit_aoe_counter',
  name: '焚阵反震',
  element: 'fire',
  effect: 'damage',
  target: 'enemy_all',
  power: 35,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'damage', power: 35 }],
  description: '受击反震全阵',
};

const ALLY_ON_HIT_LETHAL: SkillDef = {
  id: 'r132_ally_on_hit_lethal',
  name: '绝命反斩',
  element: 'fire',
  effect: 'damage',
  target: 'enemy_active',
  power: 120,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'damage', power: 120 }],
  description: '受击反斩敌首',
};

const ACTIVE_MISSING_COST: SkillDef = {
  id: 'r132_active_missing_cost',
  name: '缺费测试技',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 10,
  cost: undefined as unknown as SkillCost,
  trigger: 'active',
  effects: [{ kind: 'damage', power: 10 }],
  description: '测试缺失cost不崩',
};

const PASSIVE_MISSING_COST: SkillDef = {
  id: 'r132_passive_missing_cost',
  name: '缺费测试被动',
  element: 'earth',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: undefined as unknown as SkillCost,
  trigger: 'on_enter',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
  description: '测试缺失cost被动不崩',
};

const ACTIVE_LEGACY_HALF_CHARGE: SkillDef = {
  id: 'r132_active_legacy_half_charge',
  name: '半能轻击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 100,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0.5,
  trigger: 'active',
  description: '小数充能应向下取整为0',
};

const ACTIVE_LEGACY_NEG_CHARGE: SkillDef = {
  id: 'r132_active_legacy_neg_charge',
  name: '负能轻击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 100,
  cost: { type: 'none', amount: 0 },
  chargeGain: -1,
  trigger: 'active',
  description: '负数充能按未定义回退默认+1',
};

const PASSIVE_ON_BREAK_C1_WEAK: SkillDef = {
  id: 'r132_passive_on_break_c1_weak',
  name: '破盾充能施弱',
  element: 'earth',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'charge', amount: 1 },
  trigger: 'on_break',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
  description: '破盾耗1充能施2层虚弱',
};

const ACTIVE_ALLY_ALL_CHARGE_2: SkillDef = {
  id: 'r132_active_ally_all_charge_2',
  name: '全队蓄能',
  element: 'earth',
  effect: 'shield',
  target: 'ally_all',
  power: 0,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0,
  trigger: 'active',
  effects: [{ kind: 'gain_charge', amount: 2 }],
  description: '全队未封能单位+2充能',
};

const ALLY_ON_HIT_CHARGE_2_WEAK: SkillDef = {
  id: 'r132_ally_on_hit_c2_weak',
  name: '满能反弱',
  element: 'earth',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'charge', amount: 2 },
  trigger: 'on_hit',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
  description: '受击耗2充能施2层虚弱',
};

const ACTIVE_ALLY_ALL_DETONATE_SELF_SHIELD: SkillDef = {
  id: 'r132_active_ally_all_detonate_self_shield',
  name: '燃薪独盾',
  element: 'fire',
  effect: 'shield',
  target: 'ally_all',
  power: 0,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0,
  trigger: 'active',
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'ember',
      from: 'self',
      consumeAll: true,
      powerPerStack: 40,
      bonusEffect: 'shield',
    },
  ],
  description: '引爆自身烬仅为主战凝盾（不广播放给替补）',
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    ADD_ZERO_STRIP_STRIKE,
    ALLY_ON_HIT_WEAK_FREE,
    ALLY_ON_HIT_ALLY_ALL_CHARGE,
    ACTIVE_STRUCTURED_WEAK_1,
    ALLY_ON_HIT_CHARGE_1_WEAK,
    ALLY_ON_HIT_POKE,
    BOSS_ON_HIT_AOE_COUNTER,
    ALLY_ON_HIT_LETHAL,
    ACTIVE_MISSING_COST,
    PASSIVE_MISSING_COST,
    ACTIVE_LEGACY_HALF_CHARGE,
    ACTIVE_LEGACY_NEG_CHARGE,
    PASSIVE_ON_BREAK_C1_WEAK,
    ACTIVE_ALLY_ALL_CHARGE_2,
    ALLY_ON_HIT_CHARGE_2_WEAK,
    ACTIVE_ALLY_ALL_DETONATE_SELF_SHIELD,
  ],
};

describe('R132 Audit 5e3f5c10 (3 P1 + 1 P2): merge-intersection & boundary fixes on b1d46314', () => {
  const baseBattle = findFirstBattle(3);

  it('1. [P1 #1] collectPreUltConsumedOnHitMembers skips strip_shield when power <= 0 so add does not falsely consume on_hit', () => {
    const activeProbe = makeUnit(baseBattle.party.members[0]!, {
      uid: 'm1_ally_0',
      element: 'earth',
      hp: 200,
      maxHp: 200,
      atk: 12,
      def: 12,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike', ALLY_ON_HIT_WEAK_FREE.id],
    });
    const add = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm1_add',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 18,
      def: 10,
      spd: 30,
      shield: 0,
      statuses: [],
      skillIds: [ADD_ZERO_STRIP_STRIKE.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm1_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      atk: 24,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    // Measure exact add damage on activeProbe
    const addDmgProbeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeProbe] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [add],
        pactTargetUid: add.uid,
        enemyIntents: [
          {
            actorUid: add.uid,
            skillId: ADD_ZERO_STRIP_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 12,
          },
        ],
      },
    };
    const addProbeAfter = step(addDmgProbeState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    const addHit = addProbeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === add.uid && ev.targetUid === activeProbe.uid,
    );
    const exactAddDmg = addHit?.type === 'attack_resolved' ? addHit.damage + addHit.blockedByShield : 0;
    expect(exactAddDmg).toBeGreaterThan(0);

    // Give active shield === exactAddDmg: strip_shield(power: 0) must NOT strip 1 shield, so add deals 0 HP dmg
    // and Boss ult triggers ALLY_ON_HIT_WEAK_FREE (+2 weakness on Boss!)
    const active = makeUnit(activeProbe, { shield: exactAddDmg });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [add, boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: add.uid,
            skillId: ADD_ZERO_STRIP_STRIKE.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: exactAddDmg,
          },
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 30,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 30,
            pierceShield: false,
            targetRow: 'front',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, TEST_PACK);
    expect(realAfter.battle!.enemies[1]!.weakness).toBe(2);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK, selectedTargetIndex: 1 });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('基础击');
  });

  it('2a. [P1 #2a] bossUltOnHitDamagedActors captures each actor sequentially so front ally_all gain_charge unlocks bench on_hit passive', () => {
    // Active (slot 0) will become bench after switching to slot 1!
    // Slot 0 has 0 charge & ALLY_ON_HIT_CHARGE_1_WEAK (+2 weakness); slot 1 (switches to front) has ALLY_ON_HIT_ALLY_ALL_CHARGE (+1 charge to all allies).
    const slot0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'm2a_ally_0',
      element: 'earth',
      row: 'front',
      hp: 240,
      maxHp: 240,
      def: 10,
      spd: 30,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: ['basic_strike', ALLY_ON_HIT_CHARGE_1_WEAK.id],
    });
    const slot1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'm2a_ally_1',
      element: 'earth',
      row: 'back',
      hp: 240,
      maxHp: 240,
      def: 10,
      spd: 20,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: [ACTIVE_STRUCTURED_WEAK_1.id, ALLY_ON_HIT_ALLY_ALL_CHARGE.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm2a_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      atk: 24,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [slot0, slot1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    // Slot 1 (new front) fires ALLY_ON_HIT_ALLY_ALL_CHARGE (+1 charge to slot 0) -> slot 0 fires ALLY_ON_HIT_CHARGE_1_WEAK (+2 weakness on Boss!)
    expect(realAfter.battle!.enemies[0]!.weakness).toBe(2);
    const realAfterFollowup = step(
      realAfter,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      TEST_PACK,
    );
    expect(realAfterFollowup.battle!.enemies[0]!.weakness).toBe(5);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    // Switching to slot 1 unlocks slot 0's on_hit (+2 weakness) so next-turn 定印施弱 interrupts P2 charge -> 5 weakness (+40%)
    expect(hint).toContain('切[2]');
    expect(hint).toContain('定印施弱');
    expect(hint).toContain('+40%');
  });

  it('2b. [P1 #2b] bossUltOnHitDamagedActors skips bench ally KOed by enemy on_hit counter triggered by front ally on_hit', () => {
    // Switch to slot 1 -> Boss AoE ult hits [slot1 (front), slot0 (back, low HP)].
    // Slot 1's on_hit pokes Boss -> Boss's on_hit AoE counter KOs slot 0 -> slot 0's lethal on_hit MUST NOT fire -> Boss survives!
    const slot0Probe = makeUnit(baseBattle.party.members[0]!, {
      uid: 'm2b_ally_0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 45,
      def: 10,
      spd: 30,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike', ALLY_ON_HIT_LETHAL.id],
    });
    const slot1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'm2b_ally_1',
      element: 'earth',
      row: 'back',
      hp: 260,
      maxHp: 260,
      atk: 12,
      def: 10,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: ['probe_weakness', ALLY_ON_HIT_POKE.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm2b_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 40,
      maxHp: 260,
      atk: 24,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike', BOSS_ON_HIT_AOE_COUNTER.id],
    });
    // Measure exact Boss AoE ult damage on back-row slot 0 so slot 0 survives ult with 1 HP, then dies to BOSS_ON_HIT_AOE_COUNTER
    const probeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [slot0Probe, slot1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const probeAfter = step(probeState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const ultHitOnSlot0 = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'kiln_inferno' && ev.targetUid === slot0Probe.uid,
    );
    const ultDmgOnSlot0 = ultHitOnSlot0?.type === 'attack_resolved' ? ultHitOnSlot0.damage : 0;
    expect(ultDmgOnSlot0).toBeGreaterThan(0);

    const state: RunState = {
      ...probeState,
      party: {
        ...probeState.party,
        members: [makeUnit(slot0Probe, { hp: ultDmgOnSlot0 + 1 }), slot1],
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    // Slot 0 survived ult with 1 HP -> slot 1 poked Boss -> Boss counter KOed slot 0 -> slot 0's lethal on_hit did NOT fire -> Boss survives!
    expect(realAfter.party.members[0]!.hp).toBe(0);
    expect(realAfter.battle!.enemies[0]!.hp).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
  });

  it('3. [P1 #3] malformed missing cost does not throw, and fractional/negative chargeGain matches combat.ts:420-425', () => {
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm3_foe',
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 10,
      shield: 5,
      weakness: 0,
      statuses: [],
    });
    // 3a. Malformed missing cost on active & passive skills must not throw
    const activeMalformed = makeUnit(baseBattle.party.members[0]!, {
      uid: 'm3a_ally',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      atk: 20,
      spd: 30,
      charge: 0,
      maxCharge: 4,
      skillIds: [ACTIVE_MISSING_COST.id, PASSIVE_MISSING_COST.id],
    });
    const benchMalformed = makeUnit(baseBattle.party.members[1]!, {
      uid: 'm3a_bench',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      spd: 20,
      skillIds: [PASSIVE_MISSING_COST.id, 'probe_weakness'],
    });
    const malformedState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeMalformed, benchMalformed] },
      battle: { ...baseBattle.battle!, enemies: [foe], pactTargetUid: foe.uid, enemyIntents: [] },
    };
    expect(() => projectRunStateToViewModel(malformedState, { content: TEST_PACK })).not.toThrow();

    // 3b. chargeGain: 0.5 floors to 0 -> does NOT grant charge -> on_break(charge:1) does NOT fire
    const activeHalf = makeUnit(activeMalformed, {
      uid: 'm3b_ally',
      skillIds: [ACTIVE_LEGACY_HALF_CHARGE.id, PASSIVE_ON_BREAK_C1_WEAK.id],
    });
    const halfState: RunState = {
      ...malformedState,
      party: { ...malformedState.party, members: [activeHalf] },
    };
    const realHalf = step(halfState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    expect(realHalf.battle!.enemies[0]!.weakness).toBe(0);
    const vmHalf = projectRunStateToViewModel(halfState, { content: TEST_PACK });
    expect(vmHalf.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '').not.toContain('虚弱');

    // 3c. chargeGain: -1 treated as undefined -> default +1 on cost.type==='none' -> on_break(charge:1) FIRES
    const activeNeg = makeUnit(activeMalformed, {
      uid: 'm3c_ally',
      skillIds: [ACTIVE_LEGACY_NEG_CHARGE.id, PASSIVE_ON_BREAK_C1_WEAK.id],
    });
    const negState: RunState = {
      ...malformedState,
      party: { ...malformedState.party, members: [activeNeg] },
    };
    const realNeg = step(negState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    expect(realNeg.battle!.enemies[0]!.weakness).toBe(2);
    const vmNeg = projectRunStateToViewModel(negState, { content: TEST_PACK });
    expect(vmNeg.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '').toContain('+2 虚弱');
  });

  it('4a. [P2 #4a] ally_all gain_charge still charges unlocked bench allies when caster has charge_lock', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'm4a_ally_0',
      element: 'earth',
      row: 'front',
      hp: 220,
      maxHp: 220,
      def: 10,
      spd: 30,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [{ id: 'charge_lock', stacks: 1, duration: -1 }],
      skillIds: [ACTIVE_ALLY_ALL_CHARGE_2.id],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'm4a_ally_1',
      element: 'earth',
      row: 'back',
      hp: 220,
      maxHp: 220,
      def: 10,
      spd: 20,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: ['basic_strike', ALLY_ON_HIT_CHARGE_2_WEAK.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm4a_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      atk: 24,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    // Unlocked bench gained +2 charge despite caster's charge_lock -> Boss ult triggered bench's 2-charge on_hit (+2 weakness!)
    expect(realAfter.battle!.enemies[0]!.weakness).toBe(2);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('全队蓄能');
  });

  it('4b. [P2 #4b] ally_all skill with caster-only detonate_status(bonus:shield) does NOT broadcast shield to bench allies', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'm4b_ally_0',
      element: 'fire',
      row: 'front',
      hp: 220,
      maxHp: 220,
      def: 10,
      spd: 30,
      shield: 0,
      statuses: [{ id: 'ember', stacks: 2, duration: -1 }],
      skillIds: [ACTIVE_ALLY_ALL_DETONATE_SELF_SHIELD.id],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'm4b_ally_1',
      element: 'earth',
      row: 'back',
      hp: 220,
      maxHp: 220,
      def: 10,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike', ALLY_ON_HIT_WEAK_FREE.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'm4b_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      atk: 24,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    // Bench received 0 shield -> Boss AoE ult damaged bench HP -> bench on_hit applied +2 weakness to Boss!
    expect(realAfter.battle!.enemies[0]!.weakness).toBe(2);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('燃薪独盾');
  });
});
