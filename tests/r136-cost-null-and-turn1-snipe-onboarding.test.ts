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
import {
  resolveBackRowSnipeTargetIndex,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import { findForbiddenTerm } from '../src/data/index';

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

describe('R136 [R136-1][P2] SkillDef.cost === null & single-snapshot hardening across liveAdapter.ts', () => {
  const baseBattle = findFirstBattle(3);

  it('1. Player & enemy skills with deserialized cost: null never throw TypeError across projectUnitSkills, simulateSkillImpact, switchSim enemy AI, and pactSetupHint', () => {
    const playerNullCostSkill: SkillDef = {
      id: 'r136_player_null_cost',
      name: '空费施弱',
      description: '反序列化缺失费用对象的挂弱技',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 12,
      cost: null as unknown as SkillDef['cost'],
      effects: [
        { kind: 'damage', power: 12 },
        { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
      ],
    };
    const enemyNullCostSkill: SkillDef = {
      id: 'r136_enemy_null_cost',
      name: '空费敌袭',
      description: '敌方反序列化 cost:null 攻击技',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 14,
      cost: null as unknown as SkillDef['cost'],
      effects: [{ kind: 'damage', power: 14 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, playerNullCostSkill, enemyNullCostSkill],
    };
    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r136_ally_0',
      hp: 140,
      maxHp: 140,
      charge: 0,
      maxCharge: 4,
      skillIds: [playerNullCostSkill.id],
    });
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r136_ally_1',
      row: 'back',
      hp: 140,
      maxHp: 140,
      charge: 0,
      maxCharge: 4,
      skillIds: [playerNullCostSkill.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r136_foe_0',
      hp: 180,
      maxHp: 180,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      skillIds: ['echo_shatter', enemyNullCostSkill.id],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        pactTargetUid: foe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2500,
          weakness: 0,
          conditionMet: true,
        },
        // Include both an explicit intent AND a second foe with stale intent to exercise isTurnStartSkillLegalForFoe,
        // isSimEnemySkillLegal, pickBestSimEnemySkill, and deductAndExecuteLiveEnemySkill!
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: enemyNullCostSkill.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 16,
          },
        ],
      },
    };

    const vm = projectRunStateToViewModel(state, { content: customPack });
    const projectedSkill = vm.party[0]?.skills?.[0];
    expect(projectedSkill?.id).toBe(playerNullCostSkill.id);
    expect(projectedSkill?.castable).toBe(true);
    expect(vm.battle?.binding?.pactSetupHint).toContain('空费施弱');

    // Also exercise pickBestSimEnemySkill + isSimEnemySkillLegal + deductAndExecuteLiveEnemySkill when the
    // telegraphed intent is uncastable (echo_shatter requires charge:2 while foe.charge===0) so AI falls back to enemyNullCostSkill!
    const staleIntentState: RunState = {
      ...state,
      battle: {
        ...state.battle!,
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'echo_shatter',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 0,
          },
        ],
      },
    };
    const staleVm = projectRunStateToViewModel(staleIntentState, { content: customPack });
    expect(staleVm.party[1]?.switchForecast?.estimatedIncomingDamage ?? 0).toBeGreaterThan(0);
  });

  it('2. [Audit P2 #4/#6] Flaky/mutating def.cost getter across both parity phases, on_break passives (L3008), and enemy hp_pct sim (L4486/L6083) never throws', () => {
    const makeFlakySkill = (
      id: string,
      phaseOffset: number,
      extra: Partial<SkillDef> = {},
    ): SkillDef => {
      let reads = phaseOffset;
      return {
        id,
        name: '瞬变费用技',
        description: '测试单次快照防 TOCTOU',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 16,
        get cost(): SkillDef['cost'] {
          reads += 1;
          return reads % 2 === 1
            ? { type: 'hp_pct', amount: 1000 }
            : (null as unknown as SkillDef['cost']);
        },
        effects: [{ kind: 'damage', power: 16 }],
        ...extra,
      };
    };

    for (const phaseOffset of [0, 1]) {
      const playerActiveFlaky = makeFlakySkill(`r136_toctou_p_${phaseOffset}`, phaseOffset);
      const playerOnBreakFlaky = makeFlakySkill(`r136_toctou_ob_${phaseOffset}`, phaseOffset, {
        trigger: 'on_break',
        effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
      });
      const enemyHpPctFlaky = makeFlakySkill(`r136_toctou_e_${phaseOffset}`, phaseOffset, {
        effects: [{ kind: 'damage', power: 18 }],
      });
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, playerActiveFlaky, playerOnBreakFlaky, enemyHpPctFlaky],
      };
      const ally0 = makeUnit(baseBattle.party.members[0]!, {
        uid: `r136_toctou_a0_${phaseOffset}`,
        hp: 140,
        maxHp: 140,
        atk: 40,
        skillIds: [playerActiveFlaky.id, playerOnBreakFlaky.id],
      });
      const ally1 = makeUnit(baseBattle.party.members[1]!, {
        uid: `r136_toctou_a1_${phaseOffset}`,
        row: 'back',
        hp: 140,
        maxHp: 140,
        skillIds: [playerActiveFlaky.id],
      });
      // Give foe thin shield=1 so simulateSkillImpact triggers on_break passive (L3008)!
      const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
        uid: `r136_toctou_f_${phaseOffset}`,
        hp: 180,
        maxHp: 180,
        shield: 1,
        skillIds: [enemyHpPctFlaky.id],
      });
      const state: RunState = {
        ...baseBattle,
        party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
        battle: {
          ...baseBattle.battle!,
          isBoss: false,
          bossState: undefined,
          enemies: [foe],
          enemyIntents: [
            {
              actorUid: foe.uid,
              skillId: enemyHpPctFlaky.id,
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 18,
            },
          ],
        },
      };
      const vm = projectRunStateToViewModel(state, { content: customPack });
      expect(vm.battle?.activeSkills?.[0]?.id).toBe(playerActiveFlaky.id);
      expect(vm.battle?.activeSkills?.[0]?.castable).toBe(true);
      expect(vm.party[1]?.switchForecast).toBeDefined();
      expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThan(0);
    }
  });

  it('2b. [Audit P1 #1] When enemy-triggered ally on_hit interrupts Boss remainingTurns:1 charge during switch, switchEotCharge clears & simTurnsSinceCharge resets (no phantom EoT backlash)', () => {
    // Fast add hits switched-in slot 1 -> slot 1's on_hit (weakness +3 on enemy_all) interrupts Boss kiln_inferno (min_weakness: 3)!
    // Backlash adds +2 weakness (total 5 -> +40% = +40%, wait: Boss starts at 0 weakness -> 3 weakness from on_hit + 2 backlash = 5 weakness!).
    // Give slot 1 ALSO an on_turn_end passive that applies +1 weakness (if switchEotCharge remained zombie, EoT would fire a SECOND phantom backlash!).
    // Better yet: Boss starts at 0 weakness, interruptMinWeakness: 2, backlashWeakness: 2 ->
    //  - Fast add hits slot 1 -> slot 1 on_hit applies +2 weakness to enemy_all -> interrupts Boss (weakness 2 + backlash 2 = 4)!
    //  - Slot 1 has NO weakness-applying active skill, ONLY an on_turn_end skill applying +0? Even cleaner:
    //    interruptMinWeakness: 1, backlashWeakness: 2, slot 1 on_hit applies +1 weakness -> interrupts Boss (+1 + 2 backlash = 3 total!).
    //    If switchEotCharge stayed non-null, slot 1's on_turn_end (+1 weakness) triggers a SECOND phantom interrupt (+2 MORE backlash = 5 total instead of 4)!
    const allyOnHitLock: SkillDef = {
      id: 'r136_p1_on_hit_lock',
      name: '反震封能',
      description: '受击给全体敌兽+1封能打断蓄力',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'enemy_all' }],
    };
    const allyEotWeak1: SkillDef = {
      id: 'r136_p1_eot_weak1',
      name: '末回施弱',
      description: '回合末给全体敌兽+1虚弱',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'enemy_all' }],
    };
    const activeNoop: SkillDef = {
      id: 'r136_p1_active_noop',
      name: '稳守',
      description: '自盾不挂弱',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const activeWeak1: SkillDef = {
      id: 'r136_p1_active_weak1',
      name: '轻压破绽',
      description: '施加1层虚弱',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    };
    const fastAddStrike: SkillDef = {
      id: 'r136_p1_fast_add_strike',
      name: '随从轻袭',
      description: '随从单体直伤',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        allyOnHitLock,
        allyEotWeak1,
        activeNoop,
        activeWeak1,
        fastAddStrike,
      ],
    };
    const slot0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'p1_slot0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      def: 10,
      spd: 20,
      shield: 0,
      skillIds: [activeNoop.id],
    });
    const slot1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'p1_slot1',
      element: 'earth',
      row: 'back',
      hp: 240,
      maxHp: 240,
      def: 10,
      spd: 20,
      shield: 0,
      skillIds: [activeWeak1.id, allyOnHitLock.id, allyEotWeak1.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'p1_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      row: 'front',
      hp: 320,
      maxHp: 320,
      atk: 20,
      def: 12,
      spd: 10,
      shield: 0,
      powerScaleBp: 10000,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const fastAdd = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'p1_fast_add',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'back',
      hp: 140,
      maxHp: 140,
      atk: 16,
      def: 10,
      spd: 15,
      shield: 0,
      powerScaleBp: 10000,
      weakness: 0,
      statuses: [],
      skillIds: [fastAddStrike.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [slot0, slot1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        turn: 2,
        enemies: [boss, fastAdd],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2000,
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
          {
            actorUid: fastAdd.uid,
            skillId: fastAddStrike.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 21,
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
            interruptKinds: ['charge_lock', 'min_weakness'],
            interruptMinWeakness: 1,
            backlashDamageBp: 1200,
            backlashWeakness: 1,
            backlashVulnerable: 2,
          },
        },
      },
    };
    // Real sim Turn 1: switch to slot 1 -> fastAdd hits slot 1 -> on_hit (charge_lock) interrupts Boss (+1 backlash weak) -> Turn-1 EoT (+1 weak = 2, NOT 3!).
    // Real sim Turn 2: slot 1 casts activeWeak1 (+1 weak = 3) -> Turn-2 EoT (+1 weak = 4 -> +32% pact chance, NOT +40% from phantom EoT backlash!).
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(afterSwitch.battle!.bossState?.charge).toBeNull();
    expect(afterSwitch.battle!.enemies[0]!.weakness).toBe(2);
    expect(afterSwitch.battle!.bossState?.turnsSinceCharge).toBe(1);
    const afterTurn2 = step(afterSwitch, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack);
    expect(afterTurn2.battle!.enemies[0]!.weakness).toBe(4);

    const vm = projectRunStateToViewModel(state, { content: customPack });
    expect(vm.party[1]?.switchForecast?.interruptsBossCharge).toBe(true);
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    // Real sim total weakness gain = +1 (Turn-1 interrupt backlash) + +1 (Turn-1 EoT) + +1 (Turn-2 active) + +1 (Turn-2 EoT) = +4 (+32%).
    // Without bossInterruptedPreUlt clearing switchEotCharge, Turn-1 EoT would trigger a phantom second backlash (+1 -> +5 = +40%)!
    expect(hint).toContain('轻压破绽');
    expect(hint).toContain('+32%');
    expect(hint).not.toContain('+40%');
  });
});

describe('R136 [R135-Play-2] Turn-1 Target / Back-Snipe / [Tab] Unified Onboarding Hint (sceneHelpers.ts)', () => {
  const baseBattle = findFirstBattle(3);
  const cleanCodex = {
    entries: {},
    pactedSpeciesCount: 0,
    totalSpeciesCount: CONTENT_PACK.species.length,
    globalBonusBp: 0,
  };

  it('3. Starter lead echo_eave ([J] echo_bell rowTarget:back) facing 2 foes on Turn 1 surfaces unified 越排直击后排 + 先按 [Tab] 锁前排 guidance across bench/gated/fallback branches', () => {
    const eaveLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 't1_eave',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'front',
      hp: 120,
      maxHp: 120,
      charge: 0,
      maxCharge: 4,
      skillIds: ['echo_bell', 'echo_chime_wave'],
    });
    const mossBench = makeUnit(baseBattle.party.members[1]!, {
      uid: 't1_moss',
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      hp: 120,
      maxHp: 120,
    });
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 't1_front_foe',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      weakness: 0,
    });
    const backFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 't1_back_foe',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      hp: 110,
      maxHp: 110,
      weakness: 0,
    });
    const twoFoeState: RunState = {
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: { ...baseBattle.party, activeIndex: 0, members: [eaveLead, mossBench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [frontFoe, backFoe],
        pactTargetUid: frontFoe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    };

    // 3a. Unlocked Turn 1 with bench weakness ally (corrode_moss)
    const vmUnlocked = projectRunStateToViewModel(twoFoeState, { content: CONTENT_PACK });
    const hintBench = resolveExploreOnboardingHint(twoFoeState, vmUnlocked, 0, false, CONTENT_PACK);
    const backName = vmUnlocked.battle?.foes[1]?.name ?? '烛烬兽';
    expect(hintBench?.stepTag).toBe('首战指引 · 2/2');
    expect(hintBench?.text).toContain(`越排直击后排「${backName}」`);
    expect(hintBench?.text).toContain('先按 [Tab] 锁前排');
    expect(hintBench?.text).not.toContain('双敌按 [Tab] 切目标');

    // 3b. Unlocked Turn 1 fallback branch (no bench weakness ally, no active weakness skill)
    const fallbackState: RunState = {
      ...twoFoeState,
      party: { ...twoFoeState.party, activeIndex: 0, members: [eaveLead] },
    };
    const vmFallback = projectRunStateToViewModel(fallbackState, { content: CONTENT_PACK });
    const hintFallback = resolveExploreOnboardingHint(
      fallbackState,
      vmFallback,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintFallback?.text).toContain(`越排直击后排「${backName}」`);
    expect(hintFallback?.text).toContain('先按 [Tab] 锁前排');
    expect(hintFallback?.text).not.toContain('双敌按 [Tab] 切目标');

    // 3c. Manual target ALREADY locked (selectedTargetIndex: 0 -> hasExplicitTarget: true):
    // [J] now hits locked front foe, so MUST NOT claim 越排直击后排!
    const vmLocked = projectRunStateToViewModel(fallbackState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const hintLocked = resolveExploreOnboardingHint(
      fallbackState,
      vmLocked,
      0,
      false,
      CONTENT_PACK,
    );
    expect(hintLocked?.text).not.toContain('越排直击后排');
  });

  it('4. Solo-foe Turn 1 omits misleading 双敌按 [Tab] 切目标 and 越排直击后排 clauses', () => {
    const eaveLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 't1_solo_eave',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'front',
      hp: 120,
      maxHp: 120,
      skillIds: ['echo_bell'],
    });
    const soloFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 't1_solo_foe',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      weakness: 0,
    });
    const soloState: RunState = {
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: { ...baseBattle.party, activeIndex: 0, members: [eaveLead] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [soloFoe],
        pactTargetUid: soloFoe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    };
    const vmSolo = projectRunStateToViewModel(soloState, { content: CONTENT_PACK });
    const hintSolo = resolveExploreOnboardingHint(soloState, vmSolo, 0, false, CONTENT_PACK);
    expect(hintSolo?.text).toContain('先按 [J]');
    expect(hintSolo?.text).not.toContain('双敌');
    expect(hintSolo?.text).not.toContain('[Tab]');
    expect(hintSolo?.text).not.toContain('越排直击后排');
  });

  it('5. Charge-gated weakness branch surfaces unified back-snipe + lock-front guidance, and fainted back foe omits back-snipe & [Tab]', () => {
    const gatedWeakSkill: SkillDef = {
      id: 'r136_gated_weak_charge2',
      name: '蓄能破势',
      description: '耗2充能挂弱',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 2,
      cost: { type: 'charge', amount: 2 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, gatedWeakSkill],
    };
    const eaveLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 't1_gated_eave',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'front',
      hp: 120,
      maxHp: 120,
      charge: 0,
      maxCharge: 4,
      skillIds: ['echo_bell', gatedWeakSkill.id],
    });
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 't1_gated_front',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      weakness: 0,
    });
    const backFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 't1_gated_back',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      hp: 110,
      maxHp: 110,
      weakness: 0,
    });
    const gatedState: RunState = {
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: { ...baseBattle.party, activeIndex: 0, members: [eaveLead] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [frontFoe, backFoe],
        pactTargetUid: frontFoe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    };
    const vmGated = projectRunStateToViewModel(gatedState, { content: customPack });
    const backName = vmGated.battle?.foes[1]?.name ?? '烛烬兽';
    const hintGated = resolveExploreOnboardingHint(gatedState, vmGated, 0, false, customPack);
    expect(hintGated?.text).toContain(`越排直击后排「${backName}」蓄能（想改打前排先按 [Tab] 锁前排）`);
    expect(hintGated?.text).toContain('蓄能破势');

    // Fainted back foe -> only 1 living foe -> must NOT claim 越排直击后排 or 双敌按 [Tab]
    const deadBackState: RunState = {
      ...gatedState,
      battle: {
        ...gatedState.battle!,
        enemies: [frontFoe, makeUnit(backFoe, { hp: 0 })],
      },
    };
    const vmDeadBack = projectRunStateToViewModel(deadBackState, { content: customPack });
    const hintDeadBack = resolveExploreOnboardingHint(deadBackState, vmDeadBack, 0, false, customPack);
    expect(hintDeadBack?.text).toContain('先按 [J] 出招蓄能');
    expect(hintDeadBack?.text).not.toContain('越排直击后排');
    expect(hintDeadBack?.text).not.toContain('[Tab]');
  });

  it('6. [Audit P1 #2/#3 & P2 #5/#6] skips leading passive at skillIds[0], falls back to snapshot when content omitted, matches back foe by uid on reordered/malformed snapshot, ignores enemy_all rowTarget & Infinity HP, and covers activeCastable solo vs 2-foe + copy hygiene', () => {
    const leadingPassive: SkillDef = {
      id: 'r136_leading_passive',
      name: '先导被动',
      description: '槽0被动',
      element: 'metal',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 5 }],
    };
    const aoeWithBackTag: SkillDef = {
      id: 'r136_aoe_with_back_row',
      name: '全攻带后排标记',
      description: '群攻非单体越排',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      rowTarget: 'back',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10 }],
    };
    const castableWeak: SkillDef = {
      id: 'r136_castable_weak_front',
      name: '前排破势',
      description: '可用前排挂弱技',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      weaknessStacks: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, leadingPassive, aoeWithBackTag, castableWeak],
    };
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'p23_front',
      speciesId: 'seal_ward',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      weakness: 0,
    });
    const backFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'p23_back',
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      hp: 110,
      maxHp: 110,
      weakness: 0,
    });

    // 6a. Leading passive at skillIds[0] + echo_bell at skillIds[1] -> [J] IS echo_bell -> MUST detect back-snipe!
    const passiveLead = makeUnit(baseBattle.party.members[0]!, {
      uid: 'p23_ally_passive0',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'front',
      hp: 120,
      maxHp: 120,
      skillIds: [leadingPassive.id, 'echo_bell'],
    });
    const passiveLeadState: RunState = {
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: { ...baseBattle.party, activeIndex: 0, members: [passiveLead] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [frontFoe, backFoe],
        pactTargetUid: frontFoe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    };
    const vmPassiveLead = projectRunStateToViewModel(passiveLeadState, { content: customPack });
    const backName = vmPassiveLead.battle?.foes[1]?.name ?? '烛烬兽';
    const frontName = vmPassiveLead.battle?.foes[0]?.name ?? '印卫兽';
    const hintPassive0 = resolveExploreOnboardingHint(
      passiveLeadState,
      vmPassiveLead,
      0,
      false,
      customPack,
    );
    expect(hintPassive0?.text).toContain(`越排直击后排「${backName}」`);
    expect(findForbiddenTerm(hintPassive0?.text ?? '')).toBeNull();

    // 6b. Omitted content + reordered snapshot.battle.foes ([backView, frontView]) ->
    // MUST match backFoe by uid (never print frontName!) and still detect back-snipe from snapshot!
    const reorderedVm = {
      ...vmPassiveLead,
      battle: {
        ...vmPassiveLead.battle!,
        foes: [vmPassiveLead.battle!.foes[1]!, vmPassiveLead.battle!.foes[0]!],
      },
    };
    const hintNoContentReordered = resolveExploreOnboardingHint(
      passiveLeadState,
      reorderedVm,
      0,
      false,
      undefined,
    );
    expect(hintNoContentReordered?.text).toContain(`越排直击后排「${backName}」`);
    expect(hintNoContentReordered?.text).not.toContain(`越排直击后排「${frontName}」`);

    // 6c. Non-string malformed name in snapshot.battle.foes must never throw .trim() TypeError
    const malformedNameVm = {
      ...vmPassiveLead,
      battle: {
        ...vmPassiveLead.battle!,
        foes: [
          vmPassiveLead.battle!.foes[0]!,
          { ...vmPassiveLead.battle!.foes[1]!, name: 123 as unknown as string },
        ],
      },
    };
    expect(() =>
      resolveExploreOnboardingHint(passiveLeadState, malformedNameVm, 0, false, undefined),
    ).not.toThrow();

    // 6d. enemy_all skill with rowTarget:'back' must NOT claim single-target 越排直击后排
    const aoeLeadState: RunState = {
      ...passiveLeadState,
      party: {
        ...passiveLeadState.party,
        members: [makeUnit(passiveLead, { skillIds: [aoeWithBackTag.id] })],
      },
    };
    const vmAoe = projectRunStateToViewModel(aoeLeadState, { content: customPack });
    const hintAoe = resolveExploreOnboardingHint(aoeLeadState, vmAoe, 0, false, customPack);
    expect(hintAoe?.text).not.toContain('越排直击后排');

    // 6e. resolveBackRowSnipeTargetIndex treats hp: Infinity as non-living (matching livingFoeCount)
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: [
          { hp: 100, row: 'front' },
          { hp: Number.POSITIVE_INFINITY, row: 'back' },
        ],
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).toBeNull();

    // 6f. activeCastable branch: 2-foe mentions 双敌按 [Tab] 切目标, solo-foe omits [Tab]
    const castable2FoeState: RunState = {
      ...passiveLeadState,
      party: {
        ...passiveLeadState.party,
        members: [makeUnit(passiveLead, { skillIds: [castableWeak.id] })],
      },
    };
    const vmCast2 = projectRunStateToViewModel(castable2FoeState, { content: customPack });
    const hintCast2 = resolveExploreOnboardingHint(castable2FoeState, vmCast2, 0, false, customPack);
    expect(hintCast2?.text).toContain('双敌按 [Tab] 切目标');
    expect(findForbiddenTerm(hintCast2?.text ?? '')).toBeNull();

    const castableSoloState: RunState = {
      ...castable2FoeState,
      battle: { ...castable2FoeState.battle!, enemies: [frontFoe] },
    };
    const vmCast1 = projectRunStateToViewModel(castableSoloState, { content: customPack });
    const hintCast1 = resolveExploreOnboardingHint(castableSoloState, vmCast1, 0, false, customPack);
    expect(hintCast1?.text).not.toContain('双敌');
    expect(hintCast1?.text).not.toContain('[Tab]');
  });
});
