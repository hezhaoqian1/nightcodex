import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RelicDef,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import { isActiveBackSnipeSkillCastableNow } from '../src/scenes/exploreSceneHelpers';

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

describe('R138 Strict Audit c7d03fa3 Findings F1-F6', () => {
  const baseBattle = findFirstBattle(3);

  it('[F2] repairs maxCharge <= 0 and non-finite maxCharge to 3 matching repairCreature across liveAdapter gain_charge paths', () => {
    const eotCharge2: SkillDef = {
      id: 'r138_f2_eot_charge_2',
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
    const noopActive: SkillDef = {
      id: 'r138_f2_noop_active',
      name: '静守',
      description: '小盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 5,
      cost: { type: 'none', amount: 0 },
      chargeGain: 0,
      effects: [{ kind: 'shield', power: 5 }],
    };
    const benchOnHitWeakC2: SkillDef = {
      id: 'r138_f2_bench_on_hit_c2',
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
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, eotCharge2, noopActive, benchOnHitWeakC2],
    };

    for (const badMaxCharge of [0, Number.NaN, -2]) {
      const slot0 = makeUnit(baseBattle.party.members[0]!, {
        uid: 'r138_f2_s0',
        element: 'earth',
        row: 'front',
        hp: 260,
        maxHp: 260,
        atk: 12,
        def: 10,
        spd: 25,
        shield: 0,
        charge: 0,
        maxCharge: badMaxCharge,
        statuses: [],
        skillIds: [noopActive.id, benchOnHitWeakC2.id],
      });
      const slot1 = makeUnit(baseBattle.party.members[1]!, {
        uid: 'r138_f2_s1',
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
        skillIds: [noopActive.id, eotCharge2.id],
      });
      const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
        uid: 'r138_f2_boss',
        speciesId: 'ember_kiln',
        element: 'earth',
        row: 'front',
        hp: 240,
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

      // Real sim repairs maxCharge <= 0 / NaN -> 3, so slot0 receives +2 charge at Turn-1 EOT and triggers +3 weakness on Turn-2 ult!
      const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterSwitch.party.members[0]!.maxCharge).toBe(3);
      expect(afterSwitch.party.members[0]!.charge).toBe(2);
      const afterTurn2 = step(afterSwitch, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(afterTurn2.battle!.enemies[0]!.weakness).toBe(3);

      // ViewModel pactSetupHint MUST match sim parity on BOTH fast switchSim path AND cloning-getter fallback path (L20698)!
      const vmFast = projectRunStateToViewModel(state, { content: pack });
      expect(vmFast.battle?.binding?.pactSetupHint).toContain('切[2]');
      expect(vmFast.battle?.binding?.pactSetupHint).toContain('+24%');

      const cloningPartyState: RunState = {
        ...state,
        party: {
          maxSize: baseBattle.party.maxSize,
          activeIndex: 0,
          get members() {
            return [{ ...slot0 }, { ...slot1 }];
          },
        },
      };
      const vmFallback = projectRunStateToViewModel(cloningPartyState, { content: pack });
      expect(vmFallback.battle?.binding?.pactSetupHint).toContain('切[2]');
      expect(vmFallback.battle?.binding?.pactSetupHint).toContain('+24%');
    }
  });

  it('[F3] clears Boss charge for remainingTurns >= 2 AND propagates switch-turn on_hit interrupt backlash into Turn-2 pactSetupHint', () => {
    const noopActive: SkillDef = {
      id: 'r138_f3_noop',
      name: '静守',
      description: '纯防御无增益',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 4,
      cost: { type: 'none', amount: 0 },
      chargeGain: 0,
      effects: [{ kind: 'shield', power: 4 }],
    };
    const onHitChargeLock: SkillDef = {
      id: 'r138_f3_on_hit_lock',
      name: '受击封能',
      description: '受击对敌方全体施加封能',
      element: 'earth',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'enemy_all' }],
    };
    const fastAddStrike: SkillDef = {
      id: 'r138_f3_add_strike',
      name: '轻击',
      description: '普通轻击',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10 }],
    };
    const activeWeak1: SkillDef = {
      id: 'r138_f3_weak1',
      name: '轻弱一',
      description: '施加1层虚弱',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, noopActive, onHitChargeLock, fastAddStrike, activeWeak1],
    };

    const slot0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r138_f3_s0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: [noopActive.id],
    });
    const slot1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r138_f3_s1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      spd: 25,
      shield: 0,
      statuses: [],
      skillIds: [activeWeak1.id, onHitChargeLock.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f3_boss',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 260,
      maxHp: 300,
      atk: 18,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const add = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f3_add',
      speciesId: 'corrode_silt',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      atk: 12,
      def: 8,
      spd: 12,
      shield: 0,
      weakness: 0,
      powerScaleBp: 10000,
      statuses: [],
      skillIds: [fastAddStrike.id],
    });

    // F3(a)+F3(b): Boss charge has remainingTurns: 2 (NOT 1!). During switch to slot1, add hits slot1 ->
    // slot1's on_hit applies charge_lock -> interrupts Boss charge -> applies +2 backlashWeakness AND clears charge!
    // Then Turn 2 slot1 casts activeWeak1 (+1 weakness) -> total weakness = 3 (+24% pact chance), NOT +1 (+8%) AND NOT a false Turn-2 Boss Ult!
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [slot0, slot1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        turn: 2,
        enemies: [boss, add],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2000,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: add.uid,
            skillId: fastAddStrike.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 12,
          },
        ],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            basePower: 250,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['charge_lock'],
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };

    // Real sim parity check: Turn 1 switch interrupts Boss (remainingTurns=2 -> charge=null, weakness=2),
    // Turn 2 activeWeak1 brings weakness to 3 (+24% pact chance).
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterSwitch.battle!.bossState?.charge).toBeNull();
    expect(afterSwitch.battle!.enemies[0]!.weakness).toBe(2);
    const afterTurn2 = step(afterSwitch, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterTurn2.battle!.enemies[0]!.weakness).toBe(3);

    const vm = projectRunStateToViewModel(state, { content: pack });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
    expect(hint).toContain('轻弱一');
    expect(hint).toContain('+24%');
  });

  it('[F4] guards def.cost TOCTOU getters across sceneHelpers & exploreSceneHelpers & liveAdapter passives, and aligns NaN cost.amount with sanitizeSkillCost (free)', () => {
    const makeFlippingCostSkill = (id: string, extra: Partial<SkillDef> = {}): SkillDef => {
      let reads = 0;
      return {
        id,
        name: '瞬变费技',
        description: '测试 TOCTOU',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        rowTarget: 'back',
        effect: 'damage',
        power: 16,
        get cost(): SkillDef['cost'] {
          reads += 1;
          // Reads 1 & 2 return an object, read 3 flips to null!
          // Old `def.cost != null && typeof def.cost === 'object' ? def.cost : undefined` returns null and crashes!
          return reads % 3 === 0
            ? (null as unknown as SkillDef['cost'])
            : { type: 'stacks', amount: 1, statusId: 'seal', from: 'target' };
        },
        effects: [
          { kind: 'damage', power: 16 },
          { kind: 'detonate_status', statusId: 'seal', from: 'target', powerPerStack: 8, consumeAll: true },
        ],
        ...extra,
      };
    };

    const nanCostSkill: SkillDef = {
      id: 'r138_f4_nan_cost',
      name: '非数费技',
      description: 'cost.amount 为 NaN 时按 sanitizeSkillCost 视为 0 费可施放',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 14,
      cost: { type: 'charge', amount: Number.NaN },
      effects: [{ kind: 'damage', power: 14 }],
    };

    const flipActive = makeFlippingCostSkill('r138_f4_flip_active');
    const flipPassive = makeFlippingCostSkill('r138_f4_flip_passive', {
      trigger: 'on_hit',
    });
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, flipActive, flipPassive, nanCostSkill],
    };

    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r138_f4_a0',
      hp: 150,
      maxHp: 150,
      charge: 0,
      maxCharge: 4,
      skillIds: [flipActive.id, nanCostSkill.id],
    });
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r138_f4_a1',
      row: 'back',
      hp: 150,
      maxHp: 150,
      charge: 0,
      maxCharge: 4,
      skillIds: [flipActive.id, flipPassive.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f4_boss',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 20,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const backAdd = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f4_add',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'back',
      hp: 80,
      maxHp: 80,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const bossState: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss, backAdd],
        pactTargetUid: boss.uid,
        enemyIntents: [
          {
            actorUid: backAdd.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 10,
          },
        ],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: boss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            basePower: 150,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['counter_element', 'clear_adds'],
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };

    const vm = projectRunStateToViewModel(bossState, { content: pack });
    expect(vm.battle?.activeSkills?.[0]?.id).toBe(flipActive.id);
    expect(vm.battle?.activeSkills?.[0]?.castable).toBe(true);
    const bossHint = resolveBossBattleTacticalHint(bossState, vm, pack, false);
    expect(bossHint).not.toBeNull();
    resolveExploreOnboardingHint(bossState, vm, 0, false, pack);
    expect(
      isActiveBackSnipeSkillCastableNow(ally0, flipActive, bossState.battle!.skillCooldowns, backAdd),
    ).toBe(true);

    // Non-finite cost.amount aligns with combat.ts sanitizeSkillCost (0 cost -> castable)!
    expect(
      isActiveBackSnipeSkillCastableNow(ally0, nanCostSkill, bossState.battle!.skillCooldowns, backAdd),
    ).toBe(true);
    const afterNanCast = step(bossState, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack);
    expect(afterNanCast.lastEvents.some((e) => e.type === 'attack_resolved')).toBe(true);
  });

  it('[F5] suppresses back-snipe onboarding hint when no living front foe exists, omits rowTarget on enemy_all SkillSlotView, and accepts trigger:undefined as active', () => {
    const cleanCodex = {
      ...baseBattle.codex,
      pactedSpeciesCount: 1,
      seenSpeciesIds: [] as const,
      boundSpeciesIds: [] as const,
    };
    const aoeWithBackTag: SkillDef = {
      id: 'r138_f5_aoe_back',
      name: '群风后标',
      description: '群攻但带后排标记',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_all',
      rowTarget: 'back',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const undefTriggerBackSnipe: SkillDef = {
      id: 'r138_f5_undef_trigger_back',
      name: '缺省触发越排',
      description: 'trigger 未填时按 combat.ts 视为 active 越排',
      element: 'metal',
      trigger: undefined as unknown as SkillDef['trigger'],
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, aoeWithBackTag, undefTriggerBackSnipe],
    };

    const backFoeA = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f5_back_a',
      speciesId: 'ember_candle',
      row: 'back',
      hp: 100,
      maxHp: 100,
      weakness: 0,
    });
    const backFoeB = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f5_back_b',
      speciesId: 'corrode_moss',
      row: 'back',
      hp: 100,
      maxHp: 100,
      weakness: 0,
    });
    const deadFront = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f5_dead_front',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 0,
      maxHp: 100,
      weakness: 0,
    });
    const frontFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f5_front',
      speciesId: 'seal_stele',
      row: 'front',
      hp: 100,
      maxHp: 100,
      weakness: 0,
    });

    // F5(a): [backFoeA, backFoeB] (both living, untouched, NO living front foe) -> MUST NOT emit 越排直击后排 / 锁前排!
    const allBackState: RunState = {
      ...baseBattle,
      floor: 1,
      codex: cleanCodex,
      stats: { ...baseBattle.stats, battlesWon: 0, pactsAttempted: 0, pactsSucceeded: 0 },
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [makeUnit(baseBattle.party.members[0]!, { skillIds: ['echo_bell'] })],
      },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [backFoeA, backFoeB],
        pactTargetUid: backFoeA.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2800,
          weakness: 0,
          conditionMet: true,
        },
      },
    };
    const vmAllBack = projectRunStateToViewModel(allBackState, { content: pack });
    const hintAllBack = resolveExploreOnboardingHint(allBackState, vmAllBack, 0, false, pack);
    expect(hintAllBack).not.toBeNull();
    expect(hintAllBack!.text).not.toContain('越排直击后排');
    expect(hintAllBack!.text).not.toContain('锁前排');

    // Also verify [deadFront, backFoeA, backFoeB] when chancePct < 40 never crashes or emits 越排直击后排
    const deadFrontState: RunState = {
      ...allBackState,
      battle: {
        ...allBackState.battle!,
        enemies: [deadFront, backFoeA, backFoeB],
      },
    };
    const vmDeadFront = projectRunStateToViewModel(deadFrontState, { content: pack });
    const hintDeadFront = resolveExploreOnboardingHint(deadFrontState, vmDeadFront, 0, false, pack);
    expect(hintDeadFront?.text ?? '').not.toContain('越排直击后排');

    // F5(b): enemy_all skill with rowTarget:'back' MUST NOT emit rowTarget:'back' on SkillSlotView,
    // so even when content is omitted, resolveExploreOnboardingHint does NOT falsely say 越排直击后排!
    const aoeState: RunState = {
      ...allBackState,
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [makeUnit(baseBattle.party.members[0]!, { skillIds: [aoeWithBackTag.id] })],
      },
      battle: {
        ...allBackState.battle!,
        enemies: [frontFoe, backFoeA],
        pactTargetUid: frontFoe.uid,
      },
    };
    const vmAoe = projectRunStateToViewModel(aoeState, { content: pack });
    expect(vmAoe.battle?.activeSkills?.[0]?.rowTarget).toBeUndefined();
    const hintAoeNoContent = resolveExploreOnboardingHint(aoeState, vmAoe, 0, false, undefined);
    expect(hintAoeNoContent?.text).not.toContain('越排直击后排');

    // F5(c): trigger:undefined active back-snipe skill is recognized as active [J]
    const undefTriggerState: RunState = {
      ...aoeState,
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [makeUnit(baseBattle.party.members[0]!, { skillIds: [undefTriggerBackSnipe.id] })],
      },
    };
    const vmUndef = projectRunStateToViewModel(undefTriggerState, { content: pack });
    const hintUndef = resolveExploreOnboardingHint(undefTriggerState, vmUndef, 0, false, pack);
    expect(hintUndef?.text).toContain('越排直击后排');
  });

  it('[F6] applies player defenseBp and enemy hp_pct recoil to fallback detonate intent damage preview matching combat.ts', () => {
    const enemyApplyAndDetonateHpPct: SkillDef = {
      id: 'r138_f6_hp_pct_detonate',
      name: '燃血爆蚀',
      description: '自耗20%气血施蚀并立即引爆',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'detonate_status', statusId: 'corrode', from: 'target', powerPerStack: 30, consumeAll: true },
      ],
    };
    const defenseRelic: RelicDef = {
      id: 'r138_f6_def_relic',
      name: '厚甲护符',
      description: '受击减伤30%',
      category: 'combat',
      rarity: 'common',
      synergyTags: [],
      upsideSummary: '受击减伤30%',
      downsideSummary: '无',
      effects: [{ hook: 'on_damaged', op: { op: 'reduce_damage_taken_bp', value: 3000 } }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enemyApplyAndDetonateHpPct],
      relics: [...CONTENT_PACK.relics, defenseRelic],
    };

    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r138_f6_a0',
      element: 'earth',
      row: 'front',
      hp: 300,
      maxHp: 300,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_f6_foe',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 40,
      def: 10,
      spd: 40,
      shield: 0,
      statuses: [{ id: 'ember', stacks: 4, duration: -1 }],
      skillIds: [enemyApplyAndDetonateHpPct.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [{ id: defenseRelic.id, active: true, charges: 0, maxCharges: 0, triggeredCount: 0 }],
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: enemyApplyAndDetonateHpPct.id,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      },
    };

    // Actual sim damage when enemy casts r138_f6_hp_pct_detonate (hp_pct recoil 200->160 boosts Ember missing-HP, defenseBp=7000 reduces by 30%)!
    // Note: enemy spd=40 acts first, casts r138_f6_hp_pct_detonate (consumeAll:true clears corrode so 0 EOT DoT),
    // and ally0 has shield=0 so (300 - afterTurn.hp) is the exact detonate damage!
    const afterTurn = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualSimDamage = 300 - afterTurn.party.members[0]!.hp;
    expect(actualSimDamage).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: pack });
    const intent = vm.battle?.enemyIntents?.[0];
    expect(intent?.estimatedDamage).toBe(actualSimDamage);
    expect(intent?.label).toContain(`预计 ${actualSimDamage} 伤`);
  });

  it('[977f8209 F1] preserves Turn-1 EoT-only Boss interrupt backlash when remainingTurns >= 2 (bossInterruptPreTurnEndSnapshot === undefined)', () => {
    const noopActive: SkillDef = {
      id: 'r138_977f_f1_noop',
      name: '静守',
      description: '纯护盾',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 4,
      cost: { type: 'none', amount: 0 },
      chargeGain: 0,
      effects: [{ kind: 'shield', power: 4 }],
    };
    const eotChargeLock: SkillDef = {
      id: 'r138_977f_f1_eot_lock',
      name: '末回封能',
      description: '回合末对敌方全体施加封能',
      element: 'earth',
      trigger: 'on_turn_end',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'enemy_all' }],
    };
    const activeWeak1: SkillDef = {
      id: 'r138_977f_f1_weak1',
      name: '轻弱一',
      description: '施加1层虚弱',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, noopActive, eotChargeLock, activeWeak1],
    };
    const slot0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r138_977f_f1_s0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: [noopActive.id],
    });
    const slot1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r138_977f_f1_s1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      spd: 25,
      shield: 0,
      statuses: [],
      skillIds: [activeWeak1.id, eotChargeLock.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_977f_f1_boss',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 260,
      maxHp: 300,
      atk: 18,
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
          archetypeId: 'f3_abyss',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            basePower: 210,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['charge_lock'],
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };

    // Real sim: Turn-1 switch has NO enemy attack & NO on_enter interrupt; ONLY Turn-1 EoT eotChargeLock interrupts Boss (+2 backlash weakness)!
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterSwitch.battle!.bossState?.charge).toBeNull();
    expect(afterSwitch.battle!.enemies[0]!.weakness).toBe(2);
    const afterTurn2 = step(afterSwitch, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterTurn2.battle!.enemies[0]!.weakness).toBe(3);

    const vm = projectRunStateToViewModel(state, { content: pack });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
    expect(hint).toContain('轻弱一');
    expect(hint).toContain('+24%');
  });

  it('[977f8209 F2] snapshots inner cost.statusId / cost.amount / cost.from once across liveAdapter passives, sceneHelpers, and exploreSceneHelpers', () => {
    const makeInnerFlipCostSkill = (id: string, extra: Partial<SkillDef> = {}): SkillDef => {
      let statusIdReads = 0;
      let amountReads = 0;
      const hostileCost = {
        type: 'stacks' as const,
        from: 'target' as const,
        get statusId(): string {
          statusIdReads += 1;
          // Reads 1-2 return 'seal', read 3 flips to null (old code called cost.statusId!.trim() on read 3 and threw TypeError!)
          return statusIdReads % 3 === 0 ? (null as unknown as string) : 'seal';
        },
        get amount(): number {
          amountReads += 1;
          return amountReads % 4 === 0 ? Number.NaN : 1;
        },
      };
      return {
        id,
        name: '内层瞬变费技',
        description: '测试 cost 内层字段单读快照',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        rowTarget: 'back',
        effect: 'damage',
        power: 16,
        cost: hostileCost,
        effects: [
          { kind: 'damage', power: 16 },
          { kind: 'detonate_status', statusId: 'seal', from: 'target', powerPerStack: 8, consumeAll: true },
        ],
        ...extra,
      };
    };

    const innerFlipActive = makeInnerFlipCostSkill('r138_977f_f2_active');
    const innerFlipPassive = makeInnerFlipCostSkill('r138_977f_f2_passive', { trigger: 'on_hit' });
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, innerFlipActive, innerFlipPassive],
    };
    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r138_977f_f2_a0',
      hp: 160,
      maxHp: 160,
      charge: 0,
      maxCharge: 4,
      skillIds: [innerFlipActive.id],
    });
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r138_977f_f2_a1',
      row: 'back',
      hp: 160,
      maxHp: 160,
      charge: 0,
      maxCharge: 4,
      skillIds: [innerFlipActive.id, innerFlipPassive.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_977f_f2_boss',
      speciesId: 'corrode_abyss',
      element: 'water',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 20,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const backAdd = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_977f_f2_add',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'back',
      hp: 80,
      maxHp: 80,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [ally0, ally1] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss, backAdd],
        pactTargetUid: boss.uid,
        enemyIntents: [
          {
            actorUid: backAdd.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 10,
          },
        ],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: boss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            basePower: 150,
            pierceShield: false,
            targetRow: 'all',
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['counter_element', 'clear_adds'],
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };

    const vm = projectRunStateToViewModel(state, { content: pack });
    expect(vm.battle?.activeSkills?.[0]?.id).toBe(innerFlipActive.id);
    expect(vm.battle?.activeSkills?.[0]?.castable).toBe(true);
    expect(resolveBossBattleTacticalHint(state, vm, pack, false)).not.toBeNull();
    resolveExploreOnboardingHint(state, vm, 0, false, pack);
    expect(
      isActiveBackSnipeSkillCastableNow(ally0, innerFlipActive, state.battle!.skillCooldowns, backAdd),
    ).toBe(true);

    // Exhaustively check 2nd-read-flipping getters for ALL 4 inner fields (type, from, statusId, amount)
    let fTypeReads = 0;
    let fFromReads = 0;
    let fStatusReads = 0;
    let fAmtReads = 0;
    const allFieldsFlipSkill: SkillDef = {
      ...innerFlipActive,
      id: 'r138_977f_f2_all_fields_flip',
      cost: {
        get type(): SkillDef['cost']['type'] {
          fTypeReads += 1;
          return fTypeReads === 1 ? 'stacks' : ('none' as SkillDef['cost']['type']);
        },
        get from(): SkillDef['cost']['from'] {
          fFromReads += 1;
          return fFromReads === 1 ? 'target' : ('self' as SkillDef['cost']['from']);
        },
        get statusId(): string {
          fStatusReads += 1;
          return fStatusReads === 1 ? 'seal' : (null as unknown as string);
        },
        get amount(): number {
          fAmtReads += 1;
          return fAmtReads === 1 ? 1 : Number.NaN;
        },
      },
    };
    expect(
      isActiveBackSnipeSkillCastableNow(ally0, allFieldsFlipSkill, state.battle!.skillCooldowns, backAdd),
    ).toBe(true);
    expect(fTypeReads).toBe(1);
    expect(fFromReads).toBe(1);
    expect(fStatusReads).toBe(1);
    expect(fAmtReads).toBe(1);

    // Also exhaustively check phase offsets [0, 1, 2] for cost.statusId in liveAdapter + sceneHelpers
    for (const statusOffset of [0, 1, 2]) {
      let sReads = statusOffset;
      const directFlipSkill: SkillDef = {
        ...innerFlipActive,
        id: `r138_977f_f2_direct_${statusOffset}`,
        cost: {
          type: 'stacks',
          from: 'target',
          amount: 1,
          get statusId(): string {
            sReads += 1;
            return sReads % 3 === 0 ? (null as unknown as string) : 'seal';
          },
        },
      };
      const directPack: ContentPack = { ...CONTENT_PACK, skills: [...CONTENT_PACK.skills, directFlipSkill] };
      const directAlly0 = makeUnit(ally0, { skillIds: [directFlipSkill.id] });
      const directState: RunState = {
        ...state,
        party: { ...state.party, members: [directAlly0, ally1] },
      };
      const directVm = projectRunStateToViewModel(directState, { content: directPack });
      expect(directVm.battle?.activeSkills?.[0]?.id).toBe(directFlipSkill.id);
      expect(resolveBossBattleTacticalHint(directState, directVm, directPack, false)).not.toBeNull();
    }

    let amtReads = 0;
    const singleAmtSkill: SkillDef = {
      id: 'r138_977f_f2_single_amt',
      name: '单读额技',
      description: '验证 cost.amount 仅单次读取',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: {
        type: 'charge',
        get amount(): number {
          amtReads += 1;
          return amtReads === 1 ? 2 : Number.NaN;
        },
      },
      effects: [{ kind: 'damage', power: 10 }],
    };
    expect(isActiveBackSnipeSkillCastableNow(ally0, singleAmtSkill, undefined, null)).toBe(false);
    expect(amtReads).toBe(1);
  });

  it('[977f8209 F3] snapshots enemy actor.hp and actor.maxHp once during fallback detonate hp_pct recoil calculation', () => {
    const enemyHpPctDetonate: SkillDef = {
      id: 'r138_977f_f3_hp_pct_detonate',
      name: '单读燃血爆蚀',
      description: '测试 actor.hp/maxHp 单读快照',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'detonate_status', statusId: 'corrode', from: 'target', powerPerStack: 30, consumeAll: true },
      ],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enemyHpPctDetonate],
    };
    const ally0 = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r138_977f_f3_a0',
      element: 'earth',
      row: 'front',
      hp: 300,
      maxHp: 300,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const stableFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r138_977f_f3_foe',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 40,
      def: 10,
      spd: 40,
      shield: 0,
      statuses: [{ id: 'ember', stacks: 4, duration: -1 }],
      skillIds: [enemyHpPctDetonate.id],
    });
    const baselineVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        relics: [],
        party: { ...baseBattle.party, activeIndex: 0, members: [ally0] },
        battle: {
          ...baseBattle.battle!,
          isBoss: false,
          bossState: undefined,
          enemies: [stableFoe],
          enemyIntents: [
            {
              actorUid: stableFoe.uid,
              skillId: enemyHpPctDetonate.id,
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 0,
            },
          ],
        },
      },
      { content: pack },
    );
    const baselineDmg = baselineVm.battle!.enemyIntents![0]!.estimatedDamage;
    expect(baselineDmg).toBeGreaterThan(0);

    // Verify collectEnemyIntentEffectTags reads actor.hp and actor.maxHp AT MOST ONCE each:
    // comparing cost:none (1 detonate) vs cost:hp_pct (2 detonates) at estDmg=0 must add 0 extra reads of actor.hp & actor.maxHp!
    const enemyFreeDetonate: SkillDef = {
      ...enemyHpPctDetonate,
      id: 'r138_977f_f3_free_detonate',
      cost: { type: 'none', amount: 0 },
    };
    const enemyDoubleHpPctDetonate: SkillDef = {
      ...enemyHpPctDetonate,
      id: 'r138_977f_f3_double_hp_pct_detonate',
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
        { kind: 'detonate_status', statusId: 'corrode', from: 'target', powerPerStack: 15, consumeAll: false },
        { kind: 'detonate_status', statusId: 'corrode', from: 'target', powerPerStack: 15, consumeAll: true },
      ],
    };
    const packReads: ContentPack = {
      ...pack,
      skills: [...pack.skills, enemyFreeDetonate, enemyDoubleHpPctDetonate],
    };
    const countActorHpReads = (skillId: string) => {
      let hpReads = 0;
      let maxHpReads = 0;
      const countedFoe: CreatureInstance = {
        ...stableFoe,
        // Keep foe's own projected skillIds identical so only projectEnemyIntent -> collectEnemyIntentEffectTags varies
        skillIds: ['basic_strike'],
        get hp(): number {
          hpReads += 1;
          return 200;
        },
        get maxHp(): number {
          maxHpReads += 1;
          return 200;
        },
      };
      projectRunStateToViewModel(
        {
          ...baseBattle,
          relics: [],
          party: { ...baseBattle.party, activeIndex: 0, members: [ally0] },
          battle: {
            ...baseBattle.battle!,
            isBoss: false,
            bossState: undefined,
            // Short-circuit computePactSetupHint so only projectEnemyIntent -> collectEnemyIntentEffectTags reads actor hp/maxHp for enemyIntents
            pactFactors: {
              ...baseBattle.battle!.pactFactors!,
              conditionMet: false,
            },
            enemies: [countedFoe],
            enemyIntents: [
              {
                actorUid: stableFoe.uid,
                skillId,
                targetSide: 'player',
                targetRow: 'front',
                estimatedDamage: 0,
              },
            ],
          },
        },
        { content: packReads },
      );
      return { hpReads, maxHpReads };
    };
    const freeSingle = countActorHpReads(enemyFreeDetonate.id);
    const hpPctSingle = countActorHpReads(enemyHpPctDetonate.id);
    const hpPctDouble = countActorHpReads(enemyDoubleHpPctDetonate.id);
    // hp_pct recoil adds 0 extra reads of actor.hp / actor.maxHp vs cost:none; 2nd detonate adds 0 extra reads of actor.maxHp!
    expect(hpPctSingle.hpReads - freeSingle.hpReads).toBe(0);
    expect(hpPctSingle.maxHpReads - freeSingle.maxHpReads).toBe(0);
    expect(hpPctDouble.maxHpReads - hpPctSingle.maxHpReads).toBe(0);

    // Also verify 2-ally switchForecast -> resolveEnemySimActorHpView + estimateEnemyStructuredDamageView single-read parity
    const ally1 = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r138_977f_f3_a1',
      element: 'earth',
      row: 'back',
      hp: 300,
      maxHp: 300,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const singleSwitchStrike: SkillDef = {
      ...enemyHpPctDetonate,
      id: 'r138_977f_f3_sw_single',
      effects: [{ kind: 'damage', power: 20 }],
    };
    const doubleSwitchStrike: SkillDef = {
      ...enemyHpPctDetonate,
      id: 'r138_977f_f3_sw_double',
      effects: [
        { kind: 'damage', power: 20 },
        { kind: 'damage', power: 20 },
      ],
    };
    const switchPack: ContentPack = {
      ...packReads,
      skills: [...packReads.skills, singleSwitchStrike, doubleSwitchStrike],
    };
    const measureSwitchHpReads = (skillId: string, estDamage: number) => {
      let hpReads = 0;
      let maxHpReads = 0;
      const countedFoe: CreatureInstance = {
        ...stableFoe,
        spd: 1,
        skillIds: ['basic_strike'],
        get hp(): number {
          hpReads += 1;
          return 200;
        },
        get maxHp(): number {
          maxHpReads += 1;
          return 200;
        },
      };
      const swVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          relics: [],
          party: {
            ...baseBattle.party,
            activeIndex: 0,
            members: [
              makeUnit(ally0, { spd: 20, statuses: [{ id: 'corrode', stacks: 2, duration: -1 }] }),
              makeUnit(ally1, { spd: 20 }),
            ],
          },
          battle: {
            ...baseBattle.battle!,
            isBoss: false,
            bossState: undefined,
            pactFactors: { ...baseBattle.battle!.pactFactors!, conditionMet: false },
            enemies: [countedFoe],
            enemyIntents: [
              {
                actorUid: stableFoe.uid,
                skillId,
                targetSide: 'player',
                targetRow: 'front',
                estimatedDamage: estDamage,
              },
            ],
          },
        },
        { content: switchPack },
      );
      return { hpReads, maxHpReads, incoming: swVm.party[1]?.switchForecast?.estimatedIncomingDamage ?? 0 };
    };
    const computeExactSkillDmg = (skillId: string): number => {
      const probeRes = step(
        {
          ...baseBattle,
          relics: [],
          party: {
            ...baseBattle.party,
            activeIndex: 0,
            members: [
              makeUnit(ally0, { spd: 20, statuses: [{ id: 'corrode', stacks: 2, duration: -1 }] }),
            ],
          },
          battle: {
            ...baseBattle.battle!,
            isBoss: false,
            bossState: undefined,
            enemies: [makeUnit(stableFoe, { spd: 1, skillIds: [skillId] })],
            enemyIntents: [
              {
                actorUid: stableFoe.uid,
                skillId,
                targetSide: 'player',
                targetRow: 'front',
                estimatedDamage: 1,
              },
            ],
          },
        },
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        switchPack,
      );
      return probeRes.lastEvents
        .filter((ev) => ev.type === 'attack_resolved' && ev.actorUid === stableFoe.uid)
        .reduce((sum, ev) => (ev.type === 'attack_resolved' ? sum + ev.damage : sum), 0);
    };
    const sExact = computeExactSkillDmg(singleSwitchStrike.id);
    const dExact = computeExactSkillDmg(doubleSwitchStrike.id);
    expect(sExact).toBeGreaterThan(0);
    expect(dExact).toBeGreaterThan(sExact);
    const sRes = measureSwitchHpReads(singleSwitchStrike.id, sExact);
    const dRes = measureSwitchHpReads(doubleSwitchStrike.id, dExact);
    expect(sRes.incoming).toBeGreaterThan(0);
    expect(dRes.incoming).toBeGreaterThan(sRes.incoming);
    expect(dRes.hpReads - sRes.hpReads).toBe(0);
    expect(dRes.maxHpReads - sRes.maxHpReads).toBe(0);
  });
});
