import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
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

const EOT_ALLY_ALL_CHARGE_2: SkillDef = {
  id: 'r132_eot_ally_all_charge_2',
  name: '末回全蓄',
  description: '回合末全队+2充能',
  element: 'earth',
  trigger: 'on_turn_end',
  target: 'ally_all',
  effect: 'shield',
  power: 0,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0,
  effects: [{ kind: 'gain_charge', amount: 2 }],
};

const EOT_PHASE_PUSH: SkillDef = {
  id: 'r132_eot_phase_push',
  name: '末回压阶',
  description: '回合末轻伤压入二阶',
  element: 'earth',
  trigger: 'on_turn_end',
  target: 'enemy_active',
  effect: 'damage',
  power: 15,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0,
  effects: [{ kind: 'damage', power: 15 }],
};

const ACTIVE_ZERO_CHARGE_NOOP: SkillDef = {
  id: 'r132_active_noop_shield',
  name: '静守',
  description: '小护盾且无弱化',
  element: 'earth',
  trigger: 'active',
  target: 'self',
  effect: 'shield',
  power: 5,
  cost: { type: 'none', amount: 0 },
  chargeGain: 0,
  effects: [{ kind: 'shield', power: 5 }],
};

const BENCH_ON_HIT_CHARGE_2_WEAK: SkillDef = {
  id: 'r132_bench_on_hit_c2_weak',
  name: '受击双能弱',
  description: '受击耗2充能施3层虚弱',
  element: 'earth',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'apply_weakness',
  power: 0,
  cost: { type: 'charge', amount: 2 },
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 3, target: 'target' }],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    EOT_ALLY_ALL_CHARGE_2,
    EOT_PHASE_PUSH,
    ACTIVE_ZERO_CHARGE_NOOP,
    BENCH_ON_HIT_CHARGE_2_WEAK,
  ],
};

describe('R132 Audit 4ad413e1 Finding #9 — simulateEndOfTurnOnEnemies allyAllChargeGain propagation', () => {
  const baseBattle = findFirstBattle(3);

  it('9a. propagates on_turn_end ally_all gain_charge to bench ally on Turn-1 switch EOT fallback (when switchBossUnleashes && !switchSimCoveredBossUlt) so Turn-2 Boss AoE ult triggers bench on_hit', () => {
    // Turn 1: Boss f3_kiln P1 has charge remainingTurns=1 with enemyIntents=[] -> switchBossUnleashes=true & switchSimCoveredBossUlt=false,
    // forcing computePactSetupHint through the simulateEndOfTurnOnEnemies fallback path!
    // Switching to slot 1:
    //  - slot 1's on_enter pushes Boss P1 (165/320) -> P2 (<= 160), which arms P2 kiln_inferno (remainingTurns: 1, AoE)!
    //  - Turn 1 Boss unleashes P2 kiln_inferno? Wait: P1 had remainingTurns:1, on_enter changes P1->P2 and replaces charge with P2 charge (remainingTurns:1),
    //    then Boss acts/unleashes or EOT runs -> verify exact sim progression step-by-step!
    // Even cleaner: P1 has charge remainingTurns:1, hp=165/320, boss unleashes Turn-1 ult (hits slot1 + slot0, slot0 has 0 charge so no on_hit on Turn 1!),
    // THEN Turn 1 EOT fires slot1's EOT_ALLY_ALL_CHARGE_2 (+2 charge to bench slot0) AND slot1 has high HP.
    // Wait: to get a Turn-2 AoE ult right after Turn-1 unleash without phase transition on on_enter:
    // Give slot1 an active skill (index 0) that pushes P1->P2? No, P2 charge arms at remainingTurns:1 on Turn 2 AFTER active skill, and Boss acts AFTER faster slot1 in Turn 2!
    const slot0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'f9_slot0',
      element: 'earth',
      row: 'front',
      hp: 260,
      maxHp: 260,
      atk: 12,
      def: 10,
      spd: 25,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: [ACTIVE_ZERO_CHARGE_NOOP.id, BENCH_ON_HIT_CHARGE_2_WEAK.id],
    });
    const slot1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'f9_slot1',
      element: 'earth',
      row: 'back',
      hp: 260,
      maxHp: 260,
      atk: 20,
      def: 10,
      spd: 30,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: [ACTIVE_ZERO_CHARGE_NOOP.id, EOT_ALLY_ALL_CHARGE_2.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'f9_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 165,
      maxHp: 320,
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
        turn: 2,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2000,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [],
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
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 4,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };

    // Real sim Turn 1: switch to slot 1 -> on_enter pushes Boss P1 (165/320) -> P2 (arms P2 kiln_inferno remainingTurns=2) ->
    // EOT ticks P2 charge 2->1 AND slot 1's on_turn_end grants bench slot 0 +2 charge!
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    expect(afterSwitch.battle!.bossState?.phase).toBe(2);
    expect(afterSwitch.party.members[0]!.charge).toBe(2);
    expect(afterSwitch.battle!.enemies[0]!.weakness).toBe(0);

    // Real sim Turn 2: slot 1 casts ACTIVE_ZERO_CHARGE_NOOP -> Boss unleashes P2 AoE ult (remainingTurns=1) ->
    // hits bench slot 0 -> slot 0 spends its 2 EOT charge to apply +3 weakness on Boss!
    const afterTurn2 = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      TEST_PACK,
    );
    expect(afterTurn2.battle!.enemies[0]!.weakness).toBe(3);

    // ViewModel pactSetupHint MUST propagate eotPassives.allyAllChargeGain on the Turn-1 switch fallback path -> recommends 切[2] → 静守 (+24%)!
    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
    expect(hint).toContain('静守');
    expect(hint).toContain('+24%');
  });
});
