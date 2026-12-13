import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type Element,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';
import {
  formatBondConditionLabel,
  projectRunStateToViewModel,
  type FormatBondConditionLabelOptions,
} from '../src/ui/liveAdapter';
import { formatPactConditionBlockedWhisper } from '../src/scenes/exploreSceneHelpers';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';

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

function makeAdvPactFactors(value: number, conditionMet: boolean) {
  return {
    weakness: 0,
    sameClanCount: 0,
    hostility: 20,
    chanceBp: 3500,
    breakdown: {
      baseBp: 3500,
      weaknessBp: 0,
      sameClanBp: 0,
      hostilityPenaltyBp: 0,
    },
    bondCondition: { kind: 'advantage_hits' as const, value },
    conditionMet,
  };
}

describe('R132 [R134-Play-3][P2] advantage_hits Countering Element & Impossible-Unlock Hint', () => {
  const baseBattle = findFirstBattle(3);
  const echoTideSpecies = CONTENT_PACK.species.find((s) => s.id === 'echo_tide')!;

  it('1. 1-arg formatBondConditionLabel remains backward-compatible for Codex & R45 whisper contracts', () => {
    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: 1 })).toBe(
      '需以五行克制命中 1 次',
    );
    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: 2 })).toBe(
      '需以五行克制命中 2 次',
    );
  });

  it('2. Water foe (echo_tide) with NO living earth damaging skill surfaces 水惧土 AND 全队无土行技，本战无法解锁', () => {
    const fireMember = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_fire',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      skillIds: ['ember_spark'],
    });
    const deadEarthMember = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_dead_earth',
      element: 'earth',
      hp: 0,
      maxHp: 100,
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_tide',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
      shield: 0,
      weakness: 3,
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [fireMember, deadEarthMember] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.conditionMet).toBe(false);
    expect(vm.battle?.binding?.bondConditionLabel).toBe(
      '需以五行克制命中 1 次（水惧土 · 全队无土行技，本战无法解锁）',
    );
    expect(vm.battle?.binding?.pactSetupHint).toBeNull();
  });

  it('3. Water foe with a living bench ally owning an earth damaging skill surfaces 水惧土 WITHOUT 无法解锁', () => {
    const fireActive = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_fire_active',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      skillIds: ['ember_spark'],
    });
    const earthBench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_earth_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_tide_2',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [fireActive, earthBench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.conditionMet).toBe(false);
    expect(vm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');
    expect(vm.battle?.binding?.bondConditionLabel).not.toContain('无法解锁');
  });

  it('4. Non-damaging earth skill (shield/heal/apply_status/strip_shield/detonate_shield) does NOT count as unlocking advantage_hits', () => {
    const earthSupportOnlySkills: readonly SkillDef[] = [
      {
        id: 'test_earth_shield',
        name: '土盾',
        description: '仅护盾',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 15,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 15 }],
      },
      {
        id: 'test_earth_strip_only',
        name: '土剥盾',
        description: '仅剥盾',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 12,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 12 }],
      },
      {
        id: 'test_earth_detonate_shield',
        name: '土印盾',
        description: '仅爆盾',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'self',
            consumeAll: false,
            powerPerStack: 6,
            bonusEffect: 'shield',
          },
        ],
      },
    ];
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, ...earthSupportOnlySkills],
    };
    const earthSupportAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_earth_support',
      element: 'earth',
      hp: 100,
      maxHp: 100,
      skillIds: ['test_earth_shield', 'test_earth_strip_only', 'test_earth_detonate_shield'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_tide_3',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
      shield: 20,
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [earthSupportAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    // Verify real sim parity: casting structured strip_shield does NOT increment enemyAdvantageHitsByUid
    const afterStrip = step(
      state,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      customPack,
    );
    expect(afterStrip.battle?.enemyAdvantageHitsByUid?.[foe.uid] ?? 0).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: customPack });
    expect(vm.battle?.binding?.bondConditionLabel).toBe(
      '需以五行克制命中 1 次（水惧土 · 全队无土行技，本战无法解锁）',
    );
  });

  it('5. Covers all 5 Wu Xing pairings AND omits 无法解锁 once conditionMet is true (even if countering ally fainted)', () => {
    const pairings: ReadonlyArray<{
      readonly targetEl: Element;
      readonly counterEl: Element;
      readonly expectedPair: string;
      readonly counterLabel: string;
    }> = [
      { targetEl: 'metal', counterEl: 'fire', expectedPair: '金惧火', counterLabel: '火' },
      { targetEl: 'wood', counterEl: 'metal', expectedPair: '木惧金', counterLabel: '金' },
      { targetEl: 'earth', counterEl: 'wood', expectedPair: '土惧木', counterLabel: '木' },
      { targetEl: 'water', counterEl: 'earth', expectedPair: '水惧土', counterLabel: '土' },
      { targetEl: 'fire', counterEl: 'water', expectedPair: '火惧水', counterLabel: '水' },
    ];
    for (const p of pairings) {
      const customSpecies: SpeciesDef = {
        ...echoTideSpecies,
        id: `test_adv_${p.targetEl}`,
        element: p.targetEl,
        bondCondition: { kind: 'advantage_hits', value: 2 },
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        species: [...CONTENT_PACK.species, customSpecies],
      };
      // Ally has same element as target (neutral, never counters)
      const neutralAlly = makeUnit(baseBattle.party.members[0]!, {
        uid: `ally_neutral_${p.targetEl}`,
        element: p.targetEl,
        hp: 100,
        maxHp: 100,
        skillIds: ['basic_strike'],
      });
      const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
        uid: `foe_${p.targetEl}`,
        speciesId: customSpecies.id,
        element: p.targetEl,
        hp: 160,
        maxHp: 160,
      });
      const unmetState: RunState = {
        ...baseBattle,
        party: { ...baseBattle.party, activeIndex: 0, members: [neutralAlly] },
        battle: {
          ...baseBattle.battle!,
          isBoss: false,
          bossState: undefined,
          pactFactors: makeAdvPactFactors(2, false),
          enemies: [foe],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
        },
      };
      const unmetVm = projectRunStateToViewModel(unmetState, { content: customPack });
      expect(unmetVm.battle?.binding?.bondConditionLabel).toBe(
        `需以五行克制命中 2 次（${p.expectedPair} · 全队无${p.counterLabel}行技，本战无法解锁）`,
      );

      // Once met (2/2), warning MUST vanish even though living party still lacks countering element
      const metState: RunState = {
        ...unmetState,
        battle: {
          ...unmetState.battle!,
          pactFactors: makeAdvPactFactors(2, true),
          enemyAdvantageHits: 2,
          enemyAdvantageHitsByUid: { [foe.uid]: 2 },
        },
      };
      const metVm = projectRunStateToViewModel(metState, { content: customPack });
      expect(metVm.battle?.binding?.conditionMet).toBe(true);
      expect(metVm.battle?.binding?.bondConditionLabel).toBe(
        `需以五行克制命中 2 次（${p.expectedPair}）`,
      );
    }
  });

  it('6. Malformed targetElement / missing skillIds / NaN condition.value never crash', () => {
    expect(
      formatBondConditionLabel(
        { kind: 'advantage_hits', value: Number.NaN },
        {
          targetElement: 'invalid_el' as unknown as Element,
          partyHasCounterSkill: false,
          conditionMet: false,
        },
      ),
    ).toBe('需以五行克制命中 1 次');

    const malformedAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_no_skills',
      element: 'earth',
      hp: 100,
      maxHp: 100,
      skillIds: undefined as unknown as readonly string[],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_malformed',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
    });
    const state: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [malformedAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    // Earth ally with missing skillIds falls back to basic_strike/probe_weakness (earth damage) -> CAN unlock!
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');
  });

  it('7. Sole-living active ally with ONLY an on_enter earth passive cannot re-trigger it, whereas 2-living-ally party CAN switch to re-trigger', () => {
    const earthOnEnterSkill: SkillDef = {
      id: 'test_earth_on_enter_dmg',
      name: '土落震',
      description: '入场土伤',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10 }],
    };
    const fireOnlySkill: SkillDef = {
      id: 'test_fire_only_strike',
      name: '火击',
      description: '火伤',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 10 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, earthOnEnterSkill, fireOnlySkill],
    };
    const activeAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_on_enter_only',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      skillIds: ['test_fire_only_strike', 'test_earth_on_enter_dmg'],
    });
    const benchAlly = makeUnit(baseBattle.party.members[1]!, {
      uid: 'ally_bench_fire',
      element: 'fire',
      row: 'back',
      hp: 100,
      maxHp: 100,
      skillIds: ['test_fire_only_strike'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_on_enter',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
    });
    const soloState: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [activeAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    const soloVm = projectRunStateToViewModel(soloState, { content: customPack });
    expect(soloVm.battle?.binding?.bondConditionLabel).toBe(
      '需以五行克制命中 1 次（水惧土 · 全队无土行技，本战无法解锁）',
    );

    const duoState: RunState = {
      ...soloState,
      party: { ...baseBattle.party, activeIndex: 0, members: [activeAlly, benchAlly] },
    };
    const duoVm = projectRunStateToViewModel(duoState, { content: customPack });
    expect(duoVm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');
  });

  it('8. [Audit #1 P1] formatPactConditionBlockedWhisper preserves live (0/1) / (1/2) progress alongside （水惧土） & impossible-unlock labels while never duplicating boss phase progress', () => {
    const baseWhisper = '#272 尚未满足稀有结契条件';
    const waterUnlockable = formatPactConditionBlockedWhisper(baseWhisper, {
      targetInstanceId: 'foe_1',
      targetSpeciesId: 'echo_tide',
      targetName: '汐鸣兽',
      targetElement: 'water',
      targetRow: 'front',
      targetShield: 0,
      targetHp: 120,
      targetMaxHp: 120,
      chancePct: 50,
      breakdown: {
        basePct: 50,
        weaknessBonusPct: 0,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: '需以五行克制命中 1 次（水惧土）',
      bondConditionProgress: '0/1',
      conditionMet: false,
      attemptsRemaining: 2,
      maxAttempts: 2,
      enrageStacks: 0,
      effectiveHostility: 20,
    });
    expect(waterUnlockable).toBe(
      '#272 尚未满足稀有结契条件 · 汐鸣兽（0/1）：需以五行克制命中 1 次（水惧土）',
    );

    const waterImpossible = formatPactConditionBlockedWhisper(baseWhisper, {
      targetInstanceId: 'foe_1',
      targetSpeciesId: 'echo_tide',
      targetName: '汐鸣兽',
      targetElement: 'water',
      targetRow: 'front',
      targetShield: 0,
      targetHp: 120,
      targetMaxHp: 120,
      chancePct: 50,
      breakdown: {
        basePct: 50,
        weaknessBonusPct: 0,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: '需以五行克制命中 1 次（水惧土 · 全队无土行技，本战无法解锁）',
      bondConditionProgress: '0/1',
      conditionMet: false,
      attemptsRemaining: 2,
      maxAttempts: 2,
      enrageStacks: 0,
      effectiveHostility: 20,
    });
    expect(waterImpossible).toBe(
      '#272 尚未满足稀有结契条件 · 汐鸣兽（0/1）：需以五行克制命中 1 次（水惧土 · 全队无土行技，本战无法解锁）',
    );

    // Boss phase progress already embedded in parens must still NOT duplicate （1/2阶）
    const bossPhase = formatPactConditionBlockedWhisper(baseWhisper, {
      targetInstanceId: 'boss_1',
      targetSpeciesId: 'ember_kiln',
      targetName: '残薪镇守',
      targetElement: 'fire',
      targetRow: 'front',
      targetShield: 0,
      targetHp: 200,
      targetMaxHp: 300,
      chancePct: 35,
      breakdown: {
        basePct: 35,
        weaknessBonusPct: 0,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: '需先将镇守压入终阶（当前 1/2 阶）',
      bondConditionProgress: '1/2阶',
      conditionMet: false,
      attemptsRemaining: 2,
      maxAttempts: 2,
      enrageStacks: 0,
      effectiveHostility: 40,
    });
    expect(bossPhase).toBe(
      '#272 尚未满足稀有结契条件 · 残薪镇守：需先将镇守压入终阶（当前 1/2 阶）',
    );
  });

  it('9. [Audit #2 P1] resolveExploreOnboardingHint & resolveBossBattleTacticalHint retain 33-char impossible-unlock label and never advise stacking weakness', () => {
    const fireAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_fire_onboard',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      skillIds: ['ember_spark'],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_onboard',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
      shield: 0,
      weakness: 1,
    });
    const state: RunState = {
      ...baseBattle,
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
      party: { ...baseBattle.party, activeIndex: 0, members: [fireAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const onboardHint = resolveExploreOnboardingHint(state, vm, 0, false, CONTENT_PACK);
    expect(onboardHint?.text).toContain('水惧土 · 全队无土行技，本战无法解锁');
    expect(onboardHint?.text).not.toContain('先达成左侧条件');
    expect(onboardHint?.text).not.toContain('并叠高虚弱');

    // Boss variant with advantage_hits and no countering skill
    const bossSpecies: SpeciesDef = {
      ...echoTideSpecies,
      id: 'test_water_adv_boss',
      name: '汐渊镇守',
      element: 'water',
      bondCondition: { kind: 'advantage_hits', value: 1 },
    };
    const bossPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species, bossSpecies],
    };
    const bossUnit = makeUnit(foe, {
      uid: 'boss_water_adv',
      speciesId: bossSpecies.id,
      shield: 0,
    });
    const bossState: RunState = {
      ...state,
      battle: {
        ...state.battle!,
        isBoss: true,
        enemies: [bossUnit],
        pactTargetUid: bossUnit.uid,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: bossUnit.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const bossVm = projectRunStateToViewModel(bossState, { content: bossPack });
    const bossHint = resolveBossBattleTacticalHint(bossState, bossVm, bossPack);
    expect(bossHint?.text).toContain('水惧土 · 全队无土行技，本战无法解锁');
    expect(bossHint?.text).not.toContain('先以五行克制命中满足结契条件');
  });

  it('10. [Audit #5/#6/#7/#8 P2] rejects unpayable charge/stacks costs & bogus structured trigger, aligns empty/non-string skillIds with combat.ts, handles null options, cross-element/legacy skills & boss phase lock', () => {
    // (a) options = null must never throw
    expect(
      formatBondConditionLabel(
        { kind: 'advantage_hits', value: 2 },
        null as unknown as FormatBondConditionLabelOptions,
      ),
    ).toBe('需以五行克制命中 2 次');

    const unpayableSkills: readonly SkillDef[] = [
      {
        id: 'test_earth_charge_6',
        name: '高耗土击',
        description: '需6充能',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 20,
        cost: { type: 'charge', amount: 6 },
        effects: [{ kind: 'damage', power: 20 }],
      },
      {
        id: 'test_earth_weak_stack_6',
        name: '超限弱引爆',
        description: '需6虚弱',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 20,
        cost: { type: 'stacks', statusId: 'weakness', from: 'target', amount: 6 },
        effects: [{ kind: 'damage', power: 20 }],
      },
      {
        id: 'test_earth_seal_stack_100',
        name: '超限印引爆',
        description: '需100印',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 20,
        cost: { type: 'stacks', statusId: 'seal', from: 'target', amount: 100 },
        effects: [{ kind: 'damage', power: 20 }],
      },
      {
        id: 'test_earth_bogus_trigger',
        name: '无效触发土击',
        description: '无效触发器',
        element: 'earth',
        trigger: 'invalid_trigger' as unknown as SkillDef['trigger'],
        target: 'enemy_active',
        effect: 'damage',
        power: 20,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 20 }],
      },
      {
        id: 'test_cross_el_earth_dmg',
        name: '跨行土击',
        description: '火兽带土伤',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 15,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 15 }],
      },
      {
        id: 'test_legacy_earth_strip',
        name: '旧式土破盾',
        description: '旧式破盾可克制',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 15,
        cost: { type: 'none', amount: 0 },
      },
      {
        id: 'test_legacy_earth_weak_only',
        name: '旧式纯弱',
        description: '旧式纯弱无伤害',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'apply_weakness',
        power: 0,
        cost: { type: 'none', amount: 0 },
      },
    ];
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, ...unpayableSkills],
    };
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_edge',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
    });
    const makeStateForAlly = (ally: CreatureInstance): RunState => ({
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [ally] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    });

    // (b) Unpayable costs + bogus trigger + legacy non-damage -> all impossible
    const unpayableAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_unpayable',
      element: 'earth',
      hp: 100,
      maxHp: 100,
      charge: 0,
      maxCharge: 4,
      skillIds: [
        'test_earth_charge_6',
        'test_earth_weak_stack_6',
        'test_earth_seal_stack_100',
        'test_earth_bogus_trigger',
        'test_legacy_earth_weak_only',
      ],
    });
    const unpayableVm = projectRunStateToViewModel(makeStateForAlly(unpayableAlly), {
      content: customPack,
    });
    expect(unpayableVm.battle?.binding?.bondConditionLabel).toBe(
      '需以五行克制命中 1 次（水惧土 · 全队无土行技，本战无法解锁）',
    );

    // (c) Empty-string / non-string skillId slot falls back to active earth damage in combat.ts:483 -> unlockable!
    const emptySlotAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_empty_slot',
      element: 'earth',
      hp: 100,
      maxHp: 100,
      skillIds: [''],
    });
    const emptySlotAfter = step(
      makeStateForAlly(emptySlotAlly),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      customPack,
    );
    expect(emptySlotAfter.battle?.enemyAdvantageHitsByUid?.[foe.uid] ?? 0).toBe(1);
    const emptySlotVm = projectRunStateToViewModel(makeStateForAlly(emptySlotAlly), {
      content: customPack,
    });
    expect(emptySlotVm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');

    // (d) Cross-element skill (fire ally with earth damaging skill) -> unlockable!
    const crossElAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_cross_el',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      skillIds: ['test_cross_el_earth_dmg'],
    });
    const crossElVm = projectRunStateToViewModel(makeStateForAlly(crossElAlly), {
      content: customPack,
    });
    expect(crossElVm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');

    // (e) Legacy strip_shield damage enters calculateAttackDamage in combat.ts:2656 -> unlockable!
    const legacyStripAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_legacy_strip',
      element: 'fire',
      hp: 100,
      maxHp: 100,
      skillIds: ['test_legacy_earth_strip'],
    });
    const legacyStripVm = projectRunStateToViewModel(makeStateForAlly(legacyStripAlly), {
      content: customPack,
    });
    expect(legacyStripVm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');

    // (f) Boss phase lock with already-met advantage_hits -> shows phase lock label, not advantage_hits label
    const phaseLockedBossState: RunState = {
      ...makeStateForAlly(unpayableAlly),
      battle: {
        ...makeStateForAlly(unpayableAlly).battle!,
        isBoss: true,
        pactFactors: makeAdvPactFactors(1, true),
        enemyAdvantageHits: 1,
        enemyAdvantageHitsByUid: { [foe.uid]: 1 },
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: foe.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const phaseLockedVm = projectRunStateToViewModel(phaseLockedBossState, { content: customPack });
    expect(phaseLockedVm.battle?.binding?.bondConditionLabel).toBe('需先将镇守压入终阶（当前 1/2 阶）');
  });

  it('11. [Audit R2 P2 #1/#2] non-finite member.charge repairs to 0 (not permanently impossible) & Object.create(null) in skillIds never crashes', () => {
    const earthCharge2: SkillDef = {
      id: 'test_earth_charge_2_r2',
      name: '二能土击',
      description: '耗2充能土伤',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 16,
      cost: { type: 'charge', amount: 2 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, earthCharge2],
    };
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_water_r2',
      speciesId: echoTideSpecies.id,
      element: 'water',
      clan: echoTideSpecies.clan,
      hp: 160,
      maxHp: 160,
    });
    // R2 P2 #1: NaN charge with maxCharge 4 repairs to 0 in step() -> can still charge to 2 and cast -> unlockable!
    const nanChargeAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'ally_nan_charge',
      element: 'earth',
      hp: 100,
      maxHp: 100,
      charge: Number.NaN,
      maxCharge: 4,
      skillIds: [earthCharge2.id],
    });
    const nanChargeState: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [nanChargeAlly] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        pactFactors: makeAdvPactFactors(1, false),
        enemies: [foe],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
      },
    };
    const nanChargeVm = projectRunStateToViewModel(nanChargeState, { content: customPack });
    expect(nanChargeVm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');

    // R2 P2 #2: Object.create(null) inside skillIds must NOT throw TypeError and falls back to active earth damage in combat.ts:483
    const nullProtoObj = Object.create(null) as unknown as string;
    const nullProtoAlly = makeUnit(nanChargeAlly, {
      uid: 'ally_null_proto_skill',
      charge: 0,
      skillIds: [nullProtoObj],
    });
    const nullProtoVm = projectRunStateToViewModel(
      {
        ...nanChargeState,
        party: { ...baseBattle.party, activeIndex: 0, members: [nullProtoAlly] },
      },
      { content: customPack },
    );
    expect(nullProtoVm.battle?.binding?.bondConditionLabel).toBe('需以五行克制命中 1 次（水惧土）');
  });
});
