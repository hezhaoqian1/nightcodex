import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label}: leaked __proto__`).not.toContain('__proto__');
  expect(text, `${label}: leaked constructor`).not.toContain('constructor');
  expect(text, `${label}: leaked star`).not.toContain('★');
}

function enterFirstBattle(
  seed = 14101,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'seal_edict' },
    { speciesId: 'corrode_moss' },
  ],
  content: ContentPack = CONTENT_PACK,
): RunState {
  const state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one unresolved encounter');
  }
  const dirs = [
    { dir: 'right' as const, dx: 1, dy: 0 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'up' as const, dx: 0, dy: -1 },
  ];
  for (const stepDir of dirs) {
    const ax = enc.pos.x - stepDir.dx;
    const ay = enc.pos.y - stepDir.dy;
    if (
      ax >= 0 &&
      ay >= 0 &&
      ax < d.width &&
      ay < d.height &&
      d.tiles[ay * d.width + ax] !== 'wall'
    ) {
      const positioned: RunState = {
        ...state,
        dungeon: { ...d, playerPos: { x: ax, y: ay } },
      };
      const next = step(positioned, { type: 'move', dir: stepDir.dir }, content);
      if (next.phase === 'battle') {
        return next;
      }
    }
  }
  throw new Error('Failed to enter battle');
}

function makeForcedSwitchState(battleState: RunState): RunState {
  return {
    ...battleState,
    party: {
      ...battleState.party,
      activeIndex: 0,
      members: battleState.party.members.map((m, idx) =>
        idx === 0 ? { ...m, hp: 0 } : m,
      ),
    },
  };
}

function getStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  if (statusId === 'weakness') return unit.weakness;
  return unit.statuses
    .filter((st) => st.id === statusId)
    .reduce((sum, st) => sum + st.stacks, 0);
}

describe('Wave R141 — Switch Forecast on_enter Passive Clarity', () => {
  describe('(a) All 7 real on_enter skills from CONTENT_PACK', () => {
    const ALL_REAL_ON_ENTER_CASES: ReadonlyArray<{
      readonly speciesId: string;
      readonly skillId: string;
      readonly skillName: string;
      readonly expectedSummary: string;
    }> = [
      {
        speciesId: 'echo_chime',
        skillId: 'echo_toll',
        skillName: '石磬沉响',
        expectedSummary: '入场「石磬沉响」(群伤/+1鸣)',
      },
      {
        speciesId: 'seal_edict',
        skillId: 'seal_decree',
        skillName: '敕令镇殿',
        expectedSummary: '入场「敕令镇殿」(获盾/+2印/降敌意8)',
      },
      {
        speciesId: 'echo_bamboo',
        skillId: 'echo_rustle',
        skillName: '寒篁惊风',
        expectedSummary: '入场「寒篁惊风」(入场伤/+2鸣/+2易伤)',
      },
      {
        speciesId: 'corrode_silt',
        skillId: 'corrode_ambush',
        skillName: '伏淤蚀踪',
        expectedSummary: '入场「伏淤蚀踪」(越排伤/+2蚀/降敌意6)',
      },
      {
        speciesId: 'ember_forge',
        skillId: 'ember_quench',
        skillName: '淬火入阵',
        expectedSummary: '入场「淬火入阵」(破盾/+1烬/+2易伤)',
      },
      {
        speciesId: 'echo_torch',
        skillId: 'echo_spark_in',
        skillName: '燃炬惊阵',
        expectedSummary: '入场「燃炬惊阵」(穿盾伤/+1鸣/+2易伤)',
      },
      {
        speciesId: 'ember_billow',
        skillId: 'ember_steam_surge',
        skillName: '沧澜炙涛',
        expectedSummary: '入场「沧澜炙涛」(群伤/获盾/+1烬)',
      },
    ];

    it('covers every on_enter skill present in CONTENT_PACK', () => {
      const packOnEnterIds = CONTENT_PACK.skills
        .filter((sk) => sk.trigger === 'on_enter')
        .map((sk) => sk.id)
        .sort();
      const testedIds = ALL_REAL_ON_ENTER_CASES.map((c) => c.skillId).sort();
      expect(testedIds).toEqual(packOnEnterIds);
    });

    for (const tc of ALL_REAL_ON_ENTER_CASES) {
      it(`surfaces exact tag summary ${tc.expectedSummary} for ${tc.speciesId} in both normal and forced switch`, () => {
        const normalState = enterFirstBattle(14101, [
          { speciesId: 'echo_eave' },
          { speciesId: tc.speciesId },
          { speciesId: 'corrode_moss' },
        ]);
        const normalVm = projectRunStateToViewModel(normalState, { content: CONTENT_PACK });
        const normalForecast = normalVm.party[1]?.switchForecast;
        expect(normalForecast).toBeDefined();
        expect(normalForecast!.isForcedSwitch).toBe(false);
        expect(normalForecast!.tooltip).toContain(` · ${tc.expectedSummary} · 招式：`);
        assertCleanPlayerCopy(normalForecast!.tooltip, `normal:${tc.skillId}`);

        // Forced switch must place onEnterSummary right before skillsSummary
        const forcedState = makeForcedSwitchState(normalState);
        const forcedVm = projectRunStateToViewModel(forcedState, { content: CONTENT_PACK });
        const forcedForecast = forcedVm.party[1]?.switchForecast;
        expect(forcedForecast).toBeDefined();
        expect(forcedForecast!.isForcedSwitch).toBe(true);
        expect(forcedForecast!.tooltip).toContain(` · ${tc.expectedSummary} · 招式：`);
        assertCleanPlayerCopy(forcedForecast!.tooltip, `forced:${tc.skillId}`);
      });
    }
  });

  describe('(b) Zero regression for bench allies with NO on_enter passive', () => {
    it('emits ZERO 入场「 text for standard starters without on_enter passives in both normal and forced switch', () => {
      const battleState = enterFirstBattle(14102, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const normalVm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });
      expect(normalVm.party[0]?.switchForecast).toBeUndefined();
      expect(normalVm.party[1]?.switchForecast?.tooltip).toBeDefined();
      expect(normalVm.party[1]?.switchForecast?.tooltip).not.toContain('入场「');
      expect(normalVm.party[1]?.switchForecast?.tooltip).toContain(' · 招式：');
      expect(normalVm.party[2]?.switchForecast?.tooltip).toBeDefined();
      expect(normalVm.party[2]?.switchForecast?.tooltip).not.toContain('入场「');
      expect(normalVm.party[2]?.switchForecast?.tooltip).toContain(' · 招式：');

      const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(battleState), {
        content: CONTENT_PACK,
      });
      expect(forcedVm.party[1]?.switchForecast?.tooltip).not.toContain('入场「');
      expect(forcedVm.party[2]?.switchForecast?.tooltip).not.toContain('入场「');
    });
  });

  describe('(c) Unaffordable on_enter passives are NOT advertised (matching real step())', () => {
    function makeCustomPackWithPassives(extraSkills: readonly SkillDef[]): ContentPack {
      return {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, ...extraSkills],
      };
    }

    it('hides charge-gated, hp_pct-gated, and stacks-gated on_enter passives when unmet, and advertises when met', () => {
      const chargePassive: SkillDef = {
        id: 'test_r141_charge_enter',
        name: '蓄雷入阵',
        description: '需2充能入场',
        element: 'metal',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 80,
        basePower: 10,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'damage', power: 10 }],
      };
      const hpPctPassive: SkillDef = {
        id: 'test_r141_hp_enter',
        name: '焚血破阵',
        description: '需30%血入场',
        element: 'fire',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'heal',
        power: 8,
        cost: { type: 'hp_pct', amount: 3000 },
        effects: [
          { kind: 'shield', power: 6 },
          { kind: 'heal', power: 8 },
          { kind: 'gain_charge', amount: 1 },
        ],
      };
      const backStackPassive: SkillDef = {
        id: 'test_r141_back_stack_enter',
        name: '引印越袭',
        description: '需敌后排2层印记',
        element: 'water',
        trigger: 'on_enter',
        target: 'enemy_active',
        rowTarget: 'back',
        effect: 'damage',
        power: 80,
        basePower: 10,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'damage',
          },
          { kind: 'gain_charge', amount: 2 },
        ],
      };
      const customPack = makeCustomPackWithPassives([
        chargePassive,
        hpPctPassive,
        backStackPassive,
      ]);

      const base = enterFirstBattle(14103, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const templateEnemy = base.battle!.enemies[0]!;
      const frontEnemy: CreatureInstance = {
        ...templateEnemy,
        uid: 'r141_front',
        row: 'front',
        hp: 120,
        maxHp: 120,
        spd: 1,
        statuses: [{ id: 'seal', stacks: 3, duration: -1 }],
      };
      const backEnemyNoSeal: CreatureInstance = {
        ...templateEnemy,
        uid: 'r141_back',
        row: 'back',
        hp: 120,
        maxHp: 120,
        spd: 1,
        statuses: [],
      };

      // 1. All 3 passives UNMET:
      // - charge=1 < 2
      // - hp=30 <= floor(100 * 3000 / 10000) = 30
      // - backEnemy has 0 seal (even though frontEnemy has 3 seal! rowTarget='back' checks back enemy!)
      const unmetState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 100, maxHp: 100 },
            {
              ...base.party.members[1]!,
              hp: 30,
              maxHp: 100,
              charge: 1,
              skillIds: [
                'corrode_ooze',
                'test_r141_charge_enter',
                'test_r141_hp_enter',
                'test_r141_back_stack_enter',
              ],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [frontEnemy, backEnemyNoSeal],
          enemyIntents: [],
        },
      };

      const unmetVm = projectRunStateToViewModel(unmetState, { content: customPack });
      const unmetTooltip = unmetVm.party[1]?.switchForecast?.tooltip ?? '';
      expect(unmetTooltip).not.toContain('入场「');
      expect(unmetTooltip).not.toContain('蓄雷入阵');
      expect(unmetTooltip).not.toContain('焚血破阵');
      expect(unmetTooltip).not.toContain('引印越袭');

      // Real step() parity: switching in must NOT trigger any of the 3 unmet passives!
      const afterUnmetStep = step(unmetState, { type: 'switch_active', memberIndex: 1 }, customPack);
      const firedPassiveEvents = afterUnmetStep.lastEvents.filter(
        (ev) =>
          (ev.type === 'attack_resolved' &&
            (ev.skillId === 'test_r141_charge_enter' ||
              ev.skillId === 'test_r141_back_stack_enter')) ||
          ev.type === 'heal_resolved',
      );
      expect(firedPassiveEvents).toHaveLength(0);
      expect(afterUnmetStep.party.members[1]!.charge).toBe(1);

      // 2. All 3 passives MET (charge=2, hp=31 > 30, backEnemy has 2 seal):
      const metState: RunState = {
        ...unmetState,
        party: {
          ...unmetState.party,
          members: [
            unmetState.party.members[0]!,
            { ...unmetState.party.members[1]!, hp: 31, maxHp: 100, charge: 2 },
            unmetState.party.members[2]!,
          ],
        },
        battle: {
          ...unmetState.battle!,
          enemies: [
            frontEnemy,
            { ...backEnemyNoSeal, statuses: [{ id: 'seal', stacks: 2, duration: -1 }] },
          ],
        },
      };
      const metVm = projectRunStateToViewModel(metState, { content: customPack });
      const metTooltip = metVm.party[1]?.switchForecast?.tooltip ?? '';
      expect(metTooltip).toContain(
        '入场「蓄雷入阵」(入场伤)、入场「焚血破阵」(全队护盾/全队回血/全队充能)、入场「引印越袭」(越排伤/+2充能)',
      );
      assertCleanPlayerCopy(metTooltip, 'met-multi-passives');
      // [F5] Real step() parity on metState: all 3 independent-resource passives fire!
      const afterMetStep = step(metState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(
        afterMetStep.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === 'test_r141_charge_enter',
        ),
      ).toBe(true);
      expect(afterMetStep.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(true);
      expect(
        afterMetStep.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === 'test_r141_back_stack_enter',
        ),
      ).toBe(true);
    });
  });

  describe('(d) Real step() parity for 敕令镇殿 (seal_decree)', () => {
    it('switching in seal_edict actually grants shield, applies +2 seal, and reduces enemy hostility by 8 matching tooltip tags', () => {
      const base = enterFirstBattle(14104, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
      ]);
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: base.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, spd: 30, hp: 100, maxHp: 100 }
              : idx === 1
                ? { ...m, shield: 10, hp: 116, maxHp: 116 }
                : m,
          ),
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({
            ...e,
            hp: 120,
            maxHp: 120,
            spd: 1,
            hostility: 25,
            statuses: [],
          })),
          enemyIntents: [],
        },
      };

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const tooltip = vm.party[1]?.switchForecast?.tooltip ?? '';
      expect(tooltip).toContain('入场「敕令镇殿」(获盾/+2印/降敌意8)');
      assertCleanPlayerCopy(tooltip, 'seal_decree-parity');

      // Forced switch parity: enemies do NOT act on forced switch turn, so all 3 tags show exact deltas
      const forcedState = makeForcedSwitchState(state);
      const forcedVm = projectRunStateToViewModel(forcedState, { content: CONTENT_PACK });
      expect(forcedVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        '入场「敕令镇殿」(获盾/+2印/降敌意8)',
      );
      const afterForced = step(forcedState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(afterForced.phase).toBe('battle');
      expect(afterForced.party.activeIndex).toBe(1);
      // 1. 获盾: shield increases by exact +8 (10 -> 18)
      expect(afterForced.party.members[1]!.shield).toBe(18);
      // 2. +2印 & 3. 降敌意8 on every living enemy
      for (const foe of afterForced.battle!.enemies) {
        if (foe.hp <= 0) continue;
        expect(getStatusStacks(foe, 'seal')).toBe(2);
        expect(foe.hostility).toBe(17); // 25 - 8
      }

      // Normal switch parity: shield +8 absorbs enemy attack cleanly, +2 seal & -8 hostility still land
      const afterNormal = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(afterNormal.phase).toBe('battle');
      expect(afterNormal.party.activeIndex).toBe(1);
      expect(afterNormal.party.members[1]!.hp).toBe(116); // full 18 shield absorbed incoming hit
      for (const foe of afterNormal.battle!.enemies) {
        if (foe.hp <= 0) continue;
        expect(getStatusStacks(foe, 'seal')).toBe(2);
        expect(foe.hostility).toBe(17); // 25 - 8
      }
    });
  });

  describe('(e) Hostile & malformed effects, prototype keys, and flipping def.cost getters', () => {
    it('handles NaN/Infinity/-0 stacks & delta, null effect entry, statusId=__proto__, empty name, and max-3 tag cap safely without throwing', () => {
      const malformedSkill: SkillDef = {
        id: 'test_r141_malformed',
        name: '   ',
        description: 'malformed passive',
        element: 'earth',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          null as unknown as NonNullable<SkillDef['effects']>[number],
          { kind: 'apply_status', statusId: '__proto__', stacks: 3, target: 'target' },
          { kind: 'apply_status', statusId: 'constructor', stacks: 2, target: 'target' },
          { kind: 'apply_status', statusId: 'prototype', stacks: 2, target: 'target' },
          { kind: 'apply_status', statusId: 'seal', stacks: Number.NaN, target: 'target' },
          { kind: 'apply_status', statusId: 'echo', stacks: Number.POSITIVE_INFINITY, target: 'target' },
          { kind: 'apply_status', statusId: 'corrode', stacks: -0, target: 'target' },
          { kind: 'calm_hostility', delta: Number.NaN },
          { kind: 'calm_hostility', delta: Number.NEGATIVE_INFINITY },
          { kind: 'calm_hostility', delta: -0 },
          { kind: 'gain_charge', amount: Number.NaN },
          { kind: 'gain_charge', amount: -0 },
        ],
      };

      const overflowTagsSkill: SkillDef = {
        id: 'test_r141_cap3',
        name: '五重入阵',
        description: 'more than 3 tags',
        element: 'fire',
        trigger: 'on_enter',
        target: 'enemy_all',
        effect: 'damage',
        power: 40,
        basePower: 5,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'damage', power: 5 },
          { kind: 'shield', power: 4 },
          { kind: 'heal', power: 4 },
          { kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'enemy_all' },
          { kind: 'calm_hostility', delta: -5 },
        ],
      };

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, malformedSkill, overflowTagsSkill],
      };

      const base = enterFirstBattle(14105, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            base.party.members[0]!,
            {
              ...base.party.members[1]!,
              skillIds: ['corrode_ooze', 'test_r141_malformed'],
            },
            {
              ...base.party.members[2]!,
              skillIds: ['ember_kindle', 'test_r141_cap3'],
            },
          ],
        },
      };

      const vm = projectRunStateToViewModel(state, { content: customPack });

      // Empty/whitespace name falls back to skillId; 0 recognized valid tags -> no parentheses!
      const malformedTooltip = vm.party[1]?.switchForecast?.tooltip ?? '';
      expect(malformedTooltip).toContain('入场「test_r141_malformed」');
      expect(malformedTooltip).not.toContain('入场「test_r141_malformed」(');
      assertCleanPlayerCopy(malformedTooltip, 'malformed-effects');

      // Cap at max 3 tags (群伤 / 获盾 / 回血, drops +2印 & 降敌意5)
      const capTooltip = vm.party[2]?.switchForecast?.tooltip ?? '';
      expect(capTooltip).toContain('入场「五重入阵」(群伤/获盾/回血)');
      expect(capTooltip).not.toContain('降敌意5');
      assertCleanPlayerCopy(capTooltip, 'cap3-effects');
    });

    it('keeps flipping and throwing def.cost getters single-read clean without TOCTOU divergence or crashes', () => {
      let flipReadsInSwitchForecast = 0;
      const flipSkill: SkillDef = {
        id: 'test_r141_flip_cost',
        name: '瞬变入阵',
        description: 'flipping cost getter',
        element: 'earth',
        trigger: 'on_enter',
        target: 'enemy_all',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 8 },
          { kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'enemy_all' },
        ],
      };
      // First read inside computeUnitSwitchForecast returns unaffordable charge:3;
      // any subsequent read flips to free none:0! Single-read discipline must observe
      // charge:3 strictly once across simulateUnitSwitchIncoming + formatBenchOnEnterPassiveSummary.
      Object.defineProperty(flipSkill, 'cost', {
        enumerable: true,
        get() {
          const stack = new Error().stack ?? '';
          if (stack.includes('computeUnitSwitchForecast')) {
            flipReadsInSwitchForecast += 1;
            return flipReadsInSwitchForecast === 1
              ? { type: 'charge', amount: 3 }
              : { type: 'none', amount: 0 };
          }
          return { type: 'charge', amount: 3 };
        },
      });

      const throwSkill: SkillDef = {
        id: 'test_r141_throw_cost',
        name: '断链入阵',
        description: 'throwing cost getter',
        element: 'water',
        trigger: 'on_enter',
        target: 'enemy_all',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(throwSkill, 'cost', {
        enumerable: true,
        get() {
          throw new Error('hostile cost getter');
        },
      });

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, flipSkill, throwSkill],
      };

      const base = enterFirstBattle(14106, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 100, maxHp: 100 },
            {
              ...base.party.members[1]!,
              charge: 0,
              shield: 0,
              skillIds: ['corrode_ooze', 'test_r141_flip_cost'],
            },
            {
              ...base.party.members[2]!,
              charge: 0,
              shield: 0,
              skillIds: ['ember_kindle', 'test_r141_throw_cost'],
            },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({ ...e, spd: 1, hp: 100, maxHp: 100 })),
          enemyIntents: [],
        },
      };

      const vm = projectRunStateToViewModel(state, { content: customPack });
      expect(flipReadsInSwitchForecast).toBe(1);
      expect(vm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('瞬变入阵');
      expect(vm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('断链入阵');
      assertCleanPlayerCopy(vm.party[1]?.switchForecast?.tooltip ?? '', 'flip-cost');
      assertCleanPlayerCopy(vm.party[2]?.switchForecast?.tooltip ?? '', 'throw-cost');

      // Forced switch (where simulateUnitSwitchIncoming skips body without boss charge):
      // formatBenchOnEnterPassiveSummary itself must also read def.cost strictly ONCE!
      flipReadsInSwitchForecast = 0;
      const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(state), {
        content: customPack,
      });
      expect(flipReadsInSwitchForecast).toBe(1);
      expect(forcedVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('瞬变入阵');
      expect(forcedVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('断链入阵');
    });

    it('supports shield detonate, duplicate status merging, passive-only bench unit formatting, and single-read flipping effect getters', () => {
      let statusIdReads = 0;
      let stacksReads = 0;
      let deltaReads = 0;
      const flippingStatusEff: Record<string, unknown> = { kind: 'apply_status', target: 'target' };
      Object.defineProperty(flippingStatusEff, 'statusId', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnEnterPassiveSummary')) {
            statusIdReads += 1;
            return statusIdReads === 1 ? 'echo' : '__proto__';
          }
          return 'echo';
        },
      });
      Object.defineProperty(flippingStatusEff, 'stacks', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnEnterPassiveSummary')) {
            stacksReads += 1;
            return stacksReads === 1 ? 1 : Number.NaN;
          }
          return 1;
        },
      });
      const flippingCalmEff: Record<string, unknown> = { kind: 'calm_hostility' };
      Object.defineProperty(flippingCalmEff, 'delta', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnEnterPassiveSummary')) {
            deltaReads += 1;
            return deltaReads === 1 ? -5 : Number.NaN;
          }
          return -5;
        },
      });

      const shieldDetonateSkill: SkillDef = {
        id: 'test_r141_detonate_shield_and_dedup',
        name: '化盾叠鸣',
        description: 'detonate shield + duplicate echo + flipping calm',
        element: 'earth',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'shield',
          },
          flippingStatusEff as unknown as NonNullable<SkillDef['effects']>[number],
          { kind: 'apply_status', statusId: 'echo', stacks: 2, target: 'target' },
          flippingCalmEff as unknown as NonNullable<SkillDef['effects']>[number],
        ],
      };

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, shieldDetonateSkill],
      };

      const base = enterFirstBattle(14107, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      // Bench unit with ONLY an on_enter passive (no active skills -> skillsSummary is empty!)
      const passiveOnlyState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            base.party.members[0]!,
            {
              ...base.party.members[1]!,
              skillIds: ['test_r141_detonate_shield_and_dedup'],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({
            ...e,
            statuses: [{ id: 'seal', stacks: 1, duration: -1 }],
          })),
        },
      };

      const vm = projectRunStateToViewModel(passiveOnlyState, { content: customPack });
      expect(statusIdReads).toBe(1);
      expect(stacksReads).toBe(1);
      expect(deltaReads).toBe(1);
      const tooltip = vm.party[1]?.switchForecast?.tooltip ?? '';
      expect(tooltip).toMatch(/ · 入场「化盾叠鸣」\(获盾\/\+3鸣\/降敌意5\)$/);
      expect(tooltip).not.toContain('招式：');
      assertCleanPlayerCopy(tooltip, 'passive-only-normal');

      statusIdReads = 0;
      stacksReads = 0;
      deltaReads = 0;
      const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(passiveOnlyState), {
        content: customPack,
      });
      expect(statusIdReads).toBe(1);
      expect(stacksReads).toBe(1);
      expect(deltaReads).toBe(1);
      const forcedTooltip = forcedVm.party[1]?.switchForecast?.tooltip ?? '';
      expect(forcedTooltip).toMatch(/ · 入场「化盾叠鸣」\(获盾\/\+3鸣\/降敌意5\)$/);
      expect(forcedTooltip).not.toContain('招式：');
      assertCleanPlayerCopy(forcedTooltip, 'passive-only-forced');
    });
  });

  describe('(f) [F1] Pre-switch turn disruption & sequential multi-passive state parity', () => {
    it('omits 入场「敕令镇殿」 when faster enemy KOs active ally (auto-promoting slot 1 so slot 2 never enters) or KOs bench ally', () => {
      const base = enterFirstBattle(14108, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_edict' },
      ]);
      const baseEnemy = base.battle!.enemies[0]!;
      const fastEnemy: CreatureInstance = {
        ...baseEnemy,
        uid: 'f1_fast_foe',
        speciesId: 'ember_candle',
        row: 'front',
        hp: 120,
        maxHp: 120,
        atk: 45,
        spd: 30,
        statuses: [],
      };
      // 1. Faster enemy KOs active ally [0] -> sim auto-promotes [1] corrode_moss and skips switch_active(2)
      const koActiveState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, hp: 5, maxHp: 100, shield: 0, spd: 1 },
            { ...base.party.members[1]!, hp: 100, maxHp: 100, shield: 0, spd: 10 },
            { ...base.party.members[2]!, hp: 100, maxHp: 100, shield: 0, spd: 10 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [fastEnemy],
          enemyIntents: [
            {
              actorUid: fastEnemy.uid,
              skillId: fastEnemy.skillIds[0] ?? 'ember_kindle',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 35,
            },
          ],
        },
      };
      const afterKoActive = step(koActiveState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
      expect(afterKoActive.party.activeIndex).toBe(1);
      expect(afterKoActive.party.members[2]!.shield).toBe(0);
      expect(getStatusStacks(afterKoActive.battle!.enemies[0]!, 'seal')).toBe(0);
      const koActiveVm = projectRunStateToViewModel(koActiveState, { content: CONTENT_PACK });
      expect(koActiveVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('入场「敕令镇殿」');

      // 2. Faster enemy AoE (corrode_miasma) KOs bench ally [1] seal_edict before switch slot
      const koBenchState: RunState = {
        ...koActiveState,
        party: {
          ...koActiveState.party,
          members: [
            { ...base.party.members[0]!, hp: 100, maxHp: 100, shield: 0, spd: 1 },
            { ...base.party.members[2]!, hp: 5, maxHp: 100, shield: 0, spd: 10, row: 'back' },
          ],
        },
        battle: {
          ...koActiveState.battle!,
          enemies: [{ ...fastEnemy, charge: 5, skillIds: ['corrode_miasma'] }],
          enemyIntents: [
            {
              actorUid: fastEnemy.uid,
              skillId: 'corrode_miasma',
              targetSide: 'player',
              targetRow: 'all',
              estimatedDamage: 35,
            },
          ],
        },
      };
      const afterKoBench = step(koBenchState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(afterKoBench.party.members[1]!.hp).toBe(0);
      expect(getStatusStacks(afterKoBench.battle!.enemies[0]!, 'seal')).toBe(0);
      const koBenchVm = projectRunStateToViewModel(koBenchState, { content: CONTENT_PACK });
      expect(koBenchVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(koBenchVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('入场「敕令镇殿」');
    });

    it('omits 入场「敕令镇殿」 when outgoing active pending_echo KOs sole enemy before bench enters', () => {
      const base = enterFirstBattle(14109, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
      ]);
      const weakSoleEnemy: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'f1_sole_echo_victim',
        hp: 10,
        maxHp: 60,
        shield: 0,
        spd: 1,
        statuses: [],
      };
      const echoKillState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            {
              ...base.party.members[0]!,
              hp: 100,
              maxHp: 100,
              spd: 30,
              statuses: [{ id: 'pending_echo', stacks: 40, duration: -1 }],
            },
            { ...base.party.members[1]!, hp: 100, maxHp: 100, shield: 0 },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [weakSoleEnemy],
          enemyIntents: [],
        },
      };
      const afterEchoKill = step(echoKillState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(afterEchoKill.party.members[1]!.shield).toBe(0);
      const echoKillVm = projectRunStateToViewModel(echoKillState, { content: CONTENT_PACK });
      expect(echoKillVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('入场「敕令镇殿」');
    });

    it('tracks sequential charge exhaustion across multiple on_enter passives (normal & forced switch) and pre-switch damage breaking hp_pct affordability', () => {
      const seq1: SkillDef = {
        id: 'test_r141_seq_1',
        name: '先手入阵',
        description: '耗 2 充能获盾',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const seq2: SkillDef = {
        id: 'test_r141_seq_2',
        name: '后继入阵',
        description: '同耗 2 充能回血',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'heal',
        power: 8,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'heal', power: 8 }],
      };
      const hpGatedEnter: SkillDef = {
        id: 'test_r141_pre_dmg_hp_enter',
        name: '血誓入阵',
        description: '耗 30% 血量获盾',
        element: 'fire',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 12,
        cost: { type: 'hp_pct', amount: 3000 },
        effects: [{ kind: 'shield', power: 12 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, seq1, seq2, hpGatedEnter],
      };

      const base = enterFirstBattle(14110, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const slowEnemy: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'f1_slow_foe',
        hp: 120,
        maxHp: 120,
        spd: 1,
        statuses: [],
      };
      const seqState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, hp: 100, maxHp: 100, spd: 30 },
            {
              ...base.party.members[1]!,
              hp: 80,
              maxHp: 100,
              shield: 0,
              charge: 2,
              skillIds: ['test_r141_seq_1', 'test_r141_seq_2'],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [slowEnemy],
          enemyIntents: [],
        },
      };

      // Real step() fires seq1 (shield +8, charge 2->0) and skips seq2 (no heal_resolved)
      const afterSeqNormal = step(seqState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(afterSeqNormal.party.members[1]!.charge).toBe(0);
      expect(afterSeqNormal.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(false);
      const normalSeqTooltip =
        projectRunStateToViewModel(seqState, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(normalSeqTooltip).toContain('入场「先手入阵」(获盾)');
      expect(normalSeqTooltip).not.toContain('入场「后继入阵」');

      const forcedSeqState = makeForcedSwitchState(seqState);
      const afterSeqForced = step(forcedSeqState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(afterSeqForced.party.members[1]!.charge).toBe(0);
      expect(afterSeqForced.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(false);
      const forcedSeqTooltip =
        projectRunStateToViewModel(forcedSeqState, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(forcedSeqTooltip).toContain('入场「先手入阵」(获盾)');
      expect(forcedSeqTooltip).not.toContain('入场「后继入阵」');

      // Faster enemy AoE (corrode_miasma) drops bench hp from 38 -> <= 30 (maxHp 100) before switch, blocking 30% hp_pct passive
      const fastAoeFoe: CreatureInstance = {
        ...slowEnemy,
        uid: 'f1_fast_aoe',
        atk: 26,
        spd: 30,
        charge: 5,
        skillIds: ['corrode_miasma'],
      };
      const preDmgState: RunState = {
        ...seqState,
        party: {
          ...seqState.party,
          members: [
            { ...base.party.members[0]!, hp: 120, maxHp: 120, spd: 1 },
            {
              ...base.party.members[1]!,
              hp: 38,
              maxHp: 100,
              def: 10,
              shield: 0,
              skillIds: ['test_r141_pre_dmg_hp_enter'],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...seqState.battle!,
          enemies: [fastAoeFoe],
          enemyIntents: [
            {
              actorUid: fastAoeFoe.uid,
              skillId: 'corrode_miasma',
              targetSide: 'player',
              targetRow: 'all',
              estimatedDamage: 20,
            },
          ],
        },
      };
      const afterPreDmg = step(preDmgState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(afterPreDmg.party.members[1]!.hp).toBeGreaterThan(0);
      expect(afterPreDmg.party.members[1]!.hp).toBeLessThanOrEqual(30);
      expect(afterPreDmg.party.members[1]!.shield).toBe(0);
      const preDmgTooltip =
        projectRunStateToViewModel(preDmgState, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(preDmgTooltip).not.toContain('入场「血誓入阵」');
    });
  });

  describe('(g) [F2] CONTENT_PACK clan_status_bonus relics & oncePerBattle bonusStatus affixes', () => {
    it('reflects relic_seal_tablet (+2 seal -> +4印) and relic_corrode_censer (+1 corrode -> +3蚀) in normal & forced switch matching step()', () => {
      const base = enterFirstBattle(14111, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_silt' },
      ]);
      const state: RunState = {
        ...base,
        relics: [
          { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: {
          ...base.party,
          activeIndex: 0,
          members: base.party.members.map((m, idx) =>
            idx === 0 ? { ...m, spd: 30, hp: 120, maxHp: 120 } : { ...m, hp: 120, maxHp: 120 },
          ),
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({
            ...e,
            hp: 140,
            maxHp: 140,
            spd: 1,
            hostility: 25,
            statuses: [],
          })),
          enemyIntents: [],
        },
      };

      const afterForcedSeal = step(
        makeForcedSwitchState(state),
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(getStatusStacks(afterForcedSeal.battle!.enemies[0]!, 'seal')).toBe(4);
      const normalVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(state), {
        content: CONTENT_PACK,
      });
      expect(normalVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        '入场「敕令镇殿」(获盾/+4印/降敌意8)',
      );
      expect(forcedVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        '入场「敕令镇殿」(获盾/+4印/降敌意8)',
      );

      const afterForcedCorrode = step(
        makeForcedSwitchState(state),
        { type: 'switch_active', memberIndex: 2 },
        CONTENT_PACK,
      );
      // corrode_ambush targets back row (fallback front if solo)
      const corrodeTarget =
        afterForcedCorrode.battle!.enemies.find((e) => e.row === 'back' && e.hp > 0) ??
        afterForcedCorrode.battle!.enemies[0]!;
      expect(getStatusStacks(corrodeTarget, 'corrode')).toBe(3);
      expect(normalVm.party[2]?.switchForecast?.tooltip ?? '').toContain(
        '入场「伏淤蚀踪」(越排伤/+3蚀/降敌意6)',
      );
      expect(forcedVm.party[2]?.switchForecast?.tooltip ?? '').toContain(
        '入场「伏淤蚀踪」(越排伤/+3蚀/降敌意6)',
      );
    });

    it('reflects oncePerBattle bonusStatus affix (affix_carved_vein) before vs after triggeredOnceKeys consumption', () => {
      const base = enterFirstBattle(14112, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
      ]);
      const freshState: RunState = {
        ...base,
        relics: [],
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              affixes: ['affix_carved_vein'],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          triggeredOnceKeys: [],
          enemies: base.battle!.enemies.map((e) => ({
            ...e,
            hp: 140,
            maxHp: 140,
            spd: 1,
            statuses: [],
          })),
          enemyIntents: [],
        },
      };

      const afterFresh = step(
        makeForcedSwitchState(freshState),
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(getStatusStacks(afterFresh.battle!.enemies[0]!, 'seal')).toBe(3);
      const consumedKeys = afterFresh.battle!.triggeredOnceKeys ?? [];
      expect(consumedKeys.length).toBeGreaterThan(0);

      // Before consumption -> +3印 in normal & forced switch
      expect(
        projectRunStateToViewModel(freshState, { content: CONTENT_PACK }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('入场「敕令镇殿」(获盾/+3印/降敌意8)');
      expect(
        projectRunStateToViewModel(makeForcedSwitchState(freshState), { content: CONTENT_PACK })
          .party[1]?.switchForecast?.tooltip ?? '',
      ).toContain('入场「敕令镇殿」(获盾/+3印/降敌意8)');

      // After consumption -> drops back to +2印 in normal & forced switch
      const consumedState: RunState = {
        ...freshState,
        battle: {
          ...freshState.battle!,
          triggeredOnceKeys: consumedKeys,
        },
      };
      expect(
        projectRunStateToViewModel(consumedState, { content: CONTENT_PACK }).party[1]
          ?.switchForecast?.tooltip ?? '',
      ).toContain('入场「敕令镇殿」(获盾/+2印/降敌意8)');
      expect(
        projectRunStateToViewModel(makeForcedSwitchState(consumedState), { content: CONTENT_PACK })
          .party[1]?.switchForecast?.tooltip ?? '',
      ).toContain('入场「敕令镇殿」(获盾/+2印/降敌意8)');
    });
  });

  describe('(h) [F3] Duplicate-ID cost TOCTOU, throwing/flipping effects/target in normal switch, isPassiveSimAffordable boundaries & zero-cost-read non-on_enter fast path', () => {
    it('reads def.cost strictly once for duplicate skillIds in both normal & forced switch and never crashes on flipping/throwing effects or target getters', () => {
      let dupCostReads = 0;
      const dupFlipSkill: SkillDef = {
        id: 'test_r141_dup_flip',
        name: '重影入阵',
        description: '重复 ID 翻转费用',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 3 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(dupFlipSkill, 'cost', {
        enumerable: true,
        get() {
          const stack = new Error().stack ?? '';
          if (stack.includes('computeUnitSwitchForecast')) {
            dupCostReads += 1;
            return dupCostReads === 1 ? { type: 'charge', amount: 3 } : { type: 'none', amount: 0 };
          }
          return { type: 'charge', amount: 3 };
        },
      });

      let effectsReads = 0;
      const flippingEffectsSkill: SkillDef = {
        id: 'test_r141_flip_effects',
        name: '裂效入阵',
        description: '翻转 effects getter',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(flippingEffectsSkill, 'effects', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            effectsReads += 1;
            if (effectsReads === 1) {
              return [{ kind: 'shield', power: 8 }];
            }
            throw new Error('hostile second effects read');
          }
          return [{ kind: 'shield', power: 8 }];
        },
      });

      const throwingTargetSkill: SkillDef = {
        id: 'test_r141_throw_target',
        name: '断标入阵',
        description: '抛错 target getter',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(throwingTargetSkill, 'target', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            throw new Error('hostile target getter');
          }
          return 'self';
        },
      });

      let nonOnEnterCostReads = 0;
      const trackedActiveSkill: SkillDef = {
        id: 'test_r141_tracked_active',
        name: '纯主动技',
        description: '不应在入场被动摘要中被读取费用',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'charge', amount: 1 },
        effects: [{ kind: 'damage', power: 10 }],
      };
      Object.defineProperty(trackedActiveSkill, 'cost', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnEnterPassiveSummary')) {
            nonOnEnterCostReads += 1;
          }
          return { type: 'charge', amount: 1 };
        },
      });

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          dupFlipSkill,
          flippingEffectsSkill,
          throwingTargetSkill,
          trackedActiveSkill,
        ],
      };

      const base = enterFirstBattle(14113, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const dupState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 100,
              maxHp: 100,
              charge: 0,
              skillIds: ['test_r141_dup_flip', 'test_r141_dup_flip'],
            },
            {
              ...base.party.members[2]!,
              hp: 100,
              maxHp: 100,
              skillIds: ['test_r141_tracked_active'],
            },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({ ...e, spd: 1 })),
          enemyIntents: [],
        },
      };

      dupCostReads = 0;
      nonOnEnterCostReads = 0;
      const normalDupVm = projectRunStateToViewModel(dupState, { content: customPack });
      expect(dupCostReads).toBe(1);
      expect(nonOnEnterCostReads).toBe(0);
      expect(normalDupVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('重影入阵');

      dupCostReads = 0;
      nonOnEnterCostReads = 0;
      const forcedDupVm = projectRunStateToViewModel(makeForcedSwitchState(dupState), {
        content: customPack,
      });
      expect(dupCostReads).toBe(1);
      expect(nonOnEnterCostReads).toBe(0);
      expect(forcedDupVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('重影入阵');

      // Throwing/flipping effects & target getters in normal and forced switch must never throw
      const hostileState: RunState = {
        ...dupState,
        party: {
          ...dupState.party,
          members: [
            dupState.party.members[0]!,
            {
              ...dupState.party.members[1]!,
              skillIds: ['test_r141_flip_effects', 'test_r141_throw_target'],
            },
            dupState.party.members[2]!,
          ],
        },
      };
      effectsReads = 0;
      expect(() => projectRunStateToViewModel(hostileState, { content: customPack })).not.toThrow();
      effectsReads = 0;
      expect(() =>
        projectRunStateToViewModel(makeForcedSwitchState(hostileState), { content: customPack }),
      ).not.toThrow();
    });

    it('matches passives.ts affordability boundaries for maxHp=0 hp_pct, charge=Infinity, and charge=NaN with amount=0', () => {
      const hpEnter: SkillDef = {
        id: 'test_r141_zero_maxhp_enter',
        name: '零顶入阵',
        description: 'maxHp=0 时 hp_pct 免费触发',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'hp_pct', amount: 3000 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const charge2Enter: SkillDef = {
        id: 'test_r141_inf_charge_enter',
        name: '限能入阵',
        description: '需有限充能 >= 2',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const charge0Enter: SkillDef = {
        id: 'test_r141_nan_charge0_enter',
        name: '零能入阵',
        description: 'amount=0 仍校验 charge 有限',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, hpEnter, charge2Enter, charge0Enter],
      };
      const base = enterFirstBattle(14114, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const baseZeroMaxHp: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 100, maxHp: 100 },
            {
              ...base.party.members[1]!,
              hp: 1,
              maxHp: 0,
              shield: 0,
              skillIds: ['test_r141_zero_maxhp_enter'],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({ ...e, spd: 1 })),
          enemyIntents: [],
        },
      };
      // passives.ts:96,120 & isSimPassiveAffordable: maxHp=0 -> hpCost=0 -> affordable in both normal & forced switch!
      expect(
        projectRunStateToViewModel(baseZeroMaxHp, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('入场「零顶入阵」(获盾)');
      expect(
        projectRunStateToViewModel(makeForcedSwitchState(baseZeroMaxHp), { content: customPack })
          .party[1]?.switchForecast?.tooltip ?? '',
      ).toContain('入场「零顶入阵」(获盾)');

      // charge: Infinity with charge: 2 -> step() rejects -> tooltips MUST hide
      const infChargeState: RunState = {
        ...baseZeroMaxHp,
        party: {
          ...baseZeroMaxHp.party,
          members: [
            baseZeroMaxHp.party.members[0]!,
            {
              ...base.party.members[1]!,
              hp: 100,
              maxHp: 100,
              shield: 0,
              charge: Number.POSITIVE_INFINITY,
              skillIds: ['test_r141_inf_charge_enter'],
            },
            baseZeroMaxHp.party.members[2]!,
          ],
        },
      };
      const afterInfCharge = step(
        makeForcedSwitchState(infChargeState),
        { type: 'switch_active', memberIndex: 1 },
        customPack,
      );
      expect(afterInfCharge.party.members[1]!.shield).toBe(0);
      expect(
        projectRunStateToViewModel(infChargeState, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).not.toContain('入场「限能入阵」');
      expect(
        projectRunStateToViewModel(makeForcedSwitchState(infChargeState), { content: customPack })
          .party[1]?.switchForecast?.tooltip ?? '',
      ).not.toContain('入场「限能入阵」');

      // charge: NaN with charge: 0 -> passives.ts:116 rejects non-finite charge -> normal & forced tooltips MUST hide
      const nanCharge0State: RunState = {
        ...baseZeroMaxHp,
        party: {
          ...baseZeroMaxHp.party,
          members: [
            baseZeroMaxHp.party.members[0]!,
            {
              ...base.party.members[1]!,
              hp: 100,
              maxHp: 100,
              shield: 0,
              charge: Number.NaN,
              skillIds: ['test_r141_nan_charge0_enter'],
            },
            baseZeroMaxHp.party.members[2]!,
          ],
        },
      };
      expect(
        projectRunStateToViewModel(nanCharge0State, { content: customPack }).party[1]
          ?.switchForecast?.tooltip ?? '',
      ).not.toContain('入场「零能入阵」');
      expect(
        projectRunStateToViewModel(makeForcedSwitchState(nanCharge0State), { content: customPack })
          .party[1]?.switchForecast?.tooltip ?? '',
      ).not.toContain('入场「零能入阵」');
    });
  });

  describe('(i) [F4] detonate_status shield/weakness, top-level chargeGain & weakness 5-stack cap', () => {
    it('renders self-only 获盾 (not 全队护盾) for ally_all detonate shield, includes top-level chargeGain, emits 虚弱 for detonate weakness, and caps weakness at +5', () => {
      const detShieldAllyAll: SkillDef = {
        id: 'test_r141_f4_det_shield',
        name: '引印自护',
        description: 'ally_all 技能上的 detonate shield 仅给施法者加盾',
        element: 'earth',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'shield',
          },
        ],
      };
      const topChargeGainSkill: SkillDef = {
        id: 'test_r141_f4_top_charge',
        name: '聚气入阵',
        description: '顶层 chargeGain=2',
        element: 'water',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 5,
        chargeGain: 2,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 5 }],
      };
      const weakCapSkill: SkillDef = {
        id: 'test_r141_f4_weak_cap',
        name: '压虚入阵',
        description: '8 层虚弱封顶 5 层',
        element: 'wood',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 8, target: 'target' }],
      };
      const detWeakSkill: SkillDef = {
        id: 'test_r141_f4_det_weak',
        name: '引蚀致虚',
        description: '引爆附虚弱',
        element: 'wood',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 5,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'corrode',
            from: 'target',
            consumeAll: true,
            powerPerStack: 5,
            bonusEffect: 'weakness',
          },
        ],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          detShieldAllyAll,
          topChargeGainSkill,
          weakCapSkill,
          detWeakSkill,
        ],
      };

      const base = enterFirstBattle(14115, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: [
                'test_r141_f4_det_shield',
                'test_r141_f4_top_charge',
                'test_r141_f4_weak_cap',
              ],
            },
            {
              ...base.party.members[2]!,
              hp: 120,
              maxHp: 120,
              skillIds: ['test_r141_f4_det_weak'],
            },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({
            ...e,
            hp: 140,
            maxHp: 140,
            spd: 1,
            statuses: [
              { id: 'seal', stacks: 2, duration: -1 },
              { id: 'corrode', stacks: 2, duration: 2 },
            ],
          })),
          enemyIntents: [],
        },
      };

      for (const s of [state, makeForcedSwitchState(state)]) {
        const vm = projectRunStateToViewModel(s, { content: customPack });
        const t1 = vm.party[1]?.switchForecast?.tooltip ?? '';
        expect(t1).toContain('入场「引印自护」(获盾)');
        expect(t1).not.toContain('全队护盾');
        expect(t1).toContain('入场「聚气入阵」(入场伤/+2充能)');
        expect(t1).toContain('入场「压虚入阵」(+5虚弱)');
        expect(t1).not.toContain('+8虚弱');
        const t2 = vm.party[2]?.switchForecast?.tooltip ?? '';
        expect(t2).toContain('入场「引蚀致虚」(入场伤/虚弱)');
      }
    });
  });

  describe('(j) [R3-F1] Unsimulated forced-switch sequential status mutations & weakness single-source parity', () => {
    it('tracks apply_status producer -> stack consumer, detonate_status consumeAll exhaustion, and ignores statuses[{id:weakness}] in forced switch', () => {
      const seal2Consumer: SkillDef = {
        id: 'test_r141_r3_seal2_consumer',
        name: '承印追击',
        description: '耗敌2印打伤',
        element: 'earth',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        effects: [{ kind: 'damage', power: 10 }],
      };
      const detAllEmberNone: SkillDef = {
        id: 'test_r141_r3_det_all_ember_none',
        name: '燃烬全爆',
        description: '全耗自身烬打伤',
        element: 'fire',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'ember',
            from: 'self',
            consumeAll: true,
            powerPerStack: 6,
          },
        ],
      };
      const detAllEmberCost1: SkillDef = {
        ...detAllEmberNone,
        id: 'test_r141_r3_det_all_ember_cost1',
        name: '耗烬全爆',
        cost: { type: 'stacks', amount: 1, statusId: 'ember', from: 'self' },
      };
      const cost2EmberEnter: SkillDef = {
        id: 'test_r141_r3_cost2_ember',
        name: '余烬护体',
        description: '需自身2烬获盾',
        element: 'fire',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 12,
        cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'self' },
        effects: [{ kind: 'shield', power: 12 }],
      };
      const cost2WeaknessEnter: SkillDef = {
        id: 'test_r141_r3_cost2_weakness',
        name: '趁虚袭阵',
        description: '需敌2虚弱打伤',
        element: 'wood',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 12,
        cost: { type: 'stacks', amount: 2, statusId: 'weakness', from: 'target' },
        effects: [{ kind: 'damage', power: 12 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          seal2Consumer,
          detAllEmberNone,
          detAllEmberCost1,
          cost2EmberEnter,
          cost2WeaknessEnter,
        ],
      };

      const base = enterFirstBattle(14121, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'ember_candle' },
      ]);
      const cleanEnemies = base.battle!.enemies.map((e) => ({
        ...e,
        hp: 160,
        maxHp: 160,
        shield: 0,
        spd: 1,
        weakness: 0,
        statuses: [],
      }));

      // 1. Producer (seal_decree +2 seal) -> Consumer (cost 2 target seal) on 0-seal enemy
      const prodConsState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: ['seal_decree', 'test_r141_r3_seal2_consumer'],
            },
            base.party.members[2]!,
          ],
        },
        battle: { ...base.battle!, enemies: cleanEnemies, enemyIntents: [] },
      };
      const forcedProdCons = makeForcedSwitchState(prodConsState);
      const afterProdCons = step(forcedProdCons, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(
        afterProdCons.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === 'test_r141_r3_seal2_consumer',
        ),
      ).toBe(true);
      const forcedProdConsTooltip =
        projectRunStateToViewModel(forcedProdCons, { content: customPack }).party[1]
          ?.switchForecast?.tooltip ?? '';
      expect(forcedProdConsTooltip).toContain('入场「敕令镇殿」(获盾/+2印/降敌意8)');
      expect(forcedProdConsTooltip).toContain('入场「承印追击」(入场伤)');

      // 2. Detonate consumeAll (both cost:none & cost:1 ember) drains all 3 ember -> second cost:2 ember passive MUST NOT appear
      for (const detId of ['test_r141_r3_det_all_ember_none', 'test_r141_r3_det_all_ember_cost1']) {
        const detState: RunState = {
          ...prodConsState,
          party: {
            ...prodConsState.party,
            members: [
              prodConsState.party.members[0]!,
              {
                ...base.party.members[1]!,
                hp: 120,
                maxHp: 120,
                shield: 0,
                statuses: [{ id: 'ember', stacks: 3, duration: -1 }],
                skillIds: [detId, 'test_r141_r3_cost2_ember'],
              },
              prodConsState.party.members[2]!,
            ],
          },
        };
        const forcedDet = makeForcedSwitchState(detState);
        const afterDet = step(forcedDet, { type: 'switch_active', memberIndex: 1 }, customPack);
        expect(afterDet.party.members[1]!.shield).toBe(0);
        const forcedDetTooltip =
          projectRunStateToViewModel(forcedDet, { content: customPack }).party[1]?.switchForecast
            ?.tooltip ?? '';
        expect(forcedDetTooltip, detId).not.toContain('入场「余烬护体」');
      }

      // 3. Enemy weakness: 0 with stray statuses: [{ id: 'weakness', stacks: 2 }] -> statuses.ts reads 0 < 2 -> MUST hide!
      const strayWeakState: RunState = {
        ...prodConsState,
        party: {
          ...prodConsState.party,
          members: [
            prodConsState.party.members[0]!,
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: ['test_r141_r3_cost2_weakness'],
            },
            prodConsState.party.members[2]!,
          ],
        },
        battle: {
          ...prodConsState.battle!,
          enemies: cleanEnemies.map((e) => ({
            ...e,
            weakness: 0,
            statuses: [{ id: 'weakness', stacks: 2, duration: -1 }],
          })),
        },
      };
      const forcedStrayWeak = makeForcedSwitchState(strayWeakState);
      const afterStrayWeak = step(
        forcedStrayWeak,
        { type: 'switch_active', memberIndex: 1 },
        customPack,
      );
      expect(
        afterStrayWeak.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === 'test_r141_r3_cost2_weakness',
        ),
      ).toBe(false);
      expect(
        projectRunStateToViewModel(forcedStrayWeak, { content: customPack }).party[1]
          ?.switchForecast?.tooltip ?? '',
      ).not.toContain('入场「趁虚袭阵」');
    });
  });

  describe('(k) [R3-F2] Single-read rowTarget, throwing element/clan abort without phantom tags & throwing affixes fallback', () => {
    it('reads rowTarget strictly once when undefined, aborts cleanly on throwing element/clan without phantom tooltip, and preserves base status on throwing affixes', () => {
      let rowTargetReads = 0;
      const singleRowTargetSkill: SkillDef = {
        id: 'test_r141_r3_single_rowtarget',
        name: '单读行标',
        description: 'rowTarget 为 undefined 仅读一次',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(singleRowTargetSkill, 'rowTarget', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            rowTargetReads += 1;
            if (rowTargetReads === 1) return undefined;
            throw new Error('hostile second rowTarget read');
          }
          return undefined;
        },
      });

      const throwingElementSkill: SkillDef = {
        id: 'test_r141_r3_throw_elem',
        name: '裂行入阵',
        description: 'element getter 抛错',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(throwingElementSkill, 'element', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            throw new Error('hostile element getter');
          }
          return 'earth';
        },
      });

      const throwingClanSkill: SkillDef = {
        id: 'test_r141_r3_throw_clan',
        name: '裂族入阵',
        description: 'clan getter 抛错',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(throwingClanSkill, 'clan', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            throw new Error('hostile clan getter');
          }
          return 'seal';
        },
      });

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          singleRowTargetSkill,
          throwingElementSkill,
          throwingClanSkill,
        ],
      };

      const base = enterFirstBattle(14122, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
      ]);
      const baseEnemies = base.battle!.enemies.map((e) => ({ ...e, spd: 1, hp: 140, maxHp: 140 }));

      // 1. rowTarget === undefined read strictly once in normal switch
      const rtState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: ['test_r141_r3_single_rowtarget'],
            },
            base.party.members[2]!,
          ],
        },
        battle: { ...base.battle!, enemies: baseEnemies, enemyIntents: [] },
      };
      rowTargetReads = 0;
      const rtVm = projectRunStateToViewModel(rtState, { content: customPack });
      expect(rowTargetReads).toBe(1);
      expect(rtVm.party[1]?.switchForecast?.tooltip ?? '').toContain('入场「单读行标」(获盾)');

      // 2. Throwing element & clan emit NO phantom 入场「...」 in normal OR forced switch
      const throwMetaState: RunState = {
        ...rtState,
        party: {
          ...rtState.party,
          members: [
            rtState.party.members[0]!,
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: ['test_r141_r3_throw_elem', 'test_r141_r3_throw_clan'],
            },
            rtState.party.members[2]!,
          ],
        },
      };
      for (const s of [throwMetaState, makeForcedSwitchState(throwMetaState)]) {
        const vm = projectRunStateToViewModel(s, { content: customPack });
        const tip = vm.party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).not.toContain('裂行入阵');
        expect(tip).not.toContain('裂族入阵');
      }

      // 3. Throwing affixes getter on forced switch still preserves base +2印 on seal_decree
      const throwingAffixMember: CreatureInstance = {
        ...base.party.members[1]!,
        hp: 120,
        maxHp: 120,
      };
      Object.defineProperty(throwingAffixMember, 'affixes', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnEnterPassiveSummary')) {
            throw new Error('hostile affixes getter');
          }
          return [];
        },
      });
      const throwAffixState: RunState = {
        ...rtState,
        party: {
          ...rtState.party,
          members: [rtState.party.members[0]!, throwingAffixMember, rtState.party.members[2]!],
        },
      };
      const forcedAffixTooltip =
        projectRunStateToViewModel(makeForcedSwitchState(throwAffixState), {
          content: CONTENT_PACK,
        }).party[1]?.switchForecast?.tooltip ?? '';
      expect(forcedAffixTooltip).toContain('入场「敕令镇殿」(获盾/+2印/降敌意8)');
    });
  });

  describe('(l) [R3-F3] Negative charge, NaN/negative charge repaired by earlier passive & fractional maxHp boundary', () => {
    it('rejects negative charge on amount=0, repairs NaN/negative charge after earlier gain_charge/chargeGain, and enforces fractional maxHp>0 hp_pct cost', () => {
      const charge0Enter: SkillDef = {
        id: 'test_r141_r3_neg_charge0',
        name: '零能校验',
        description: 'charge=-1 不可触发 amount=0',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const gain2Enter: SkillDef = {
        id: 'test_r141_r3_gain2',
        name: '回元聚能',
        description: '无条件回充能 2',
        element: 'water',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 4,
        chargeGain: 2,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 4 }],
      };
      const spend1Enter: SkillDef = {
        id: 'test_r141_r3_spend1',
        name: '耗能成盾',
        description: '耗 1 充能获盾',
        element: 'water',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'charge', amount: 1 },
        effects: [{ kind: 'shield', power: 10 }],
      };
      const fracHpEnter: SkillDef = {
        id: 'test_r141_r3_frac_hp',
        name: '微顶血契',
        description: 'maxHp=0.5 hp=1 仍需 1 血不可触发',
        element: 'fire',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'hp_pct', amount: 3000 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, charge0Enter, gain2Enter, spend1Enter, fracHpEnter],
      };

      const base = enterFirstBattle(14123, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const slowEnemies = base.battle!.enemies.map((e) => ({ ...e, spd: 1, hp: 140, maxHp: 140 }));

      // 1. charge: -1 with amount: 0 -> hidden in BOTH normal & forced switch
      const negChargeState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 100,
              maxHp: 100,
              charge: -1,
              skillIds: ['test_r141_r3_neg_charge0'],
            },
            base.party.members[2]!,
          ],
        },
        battle: { ...base.battle!, enemies: slowEnemies, enemyIntents: [] },
      };
      for (const s of [negChargeState, makeForcedSwitchState(negChargeState)]) {
        expect(
          projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast
            ?.tooltip ?? '',
        ).not.toContain('入场「零能校验」');
      }

      // 2. charge: NaN and charge: -2 repaired by gain2 -> unlocks spend1 in BOTH normal & forced switch!
      for (const initCharge of [Number.NaN, -2]) {
        const repairState: RunState = {
          ...negChargeState,
          party: {
            ...negChargeState.party,
            members: [
              negChargeState.party.members[0]!,
              {
                ...base.party.members[1]!,
                hp: 100,
                maxHp: 100,
                charge: initCharge,
                maxCharge: 3,
                skillIds: ['test_r141_r3_gain2', 'test_r141_r3_spend1'],
              },
              negChargeState.party.members[2]!,
            ],
          },
        };
        for (const s of [repairState, makeForcedSwitchState(repairState)]) {
          const tip =
            projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast
              ?.tooltip ?? '';
          expect(tip, `initCharge=${initCharge}`).toContain('入场「回元聚能」(获盾/+2充能)');
          expect(tip, `initCharge=${initCharge}`).toContain('入场「耗能成盾」(获盾)');
        }
      }

      // 3. Fractional maxHp=0.5, hp=1 with hp_pct=3000 -> hpCost=1, 1>1 is false -> hidden in BOTH normal & forced switch!
      const fracHpState: RunState = {
        ...negChargeState,
        party: {
          ...negChargeState.party,
          members: [
            negChargeState.party.members[0]!,
            {
              ...base.party.members[1]!,
              hp: 1,
              maxHp: 0.5,
              skillIds: ['test_r141_r3_frac_hp'],
            },
            negChargeState.party.members[2]!,
          ],
        },
      };
      for (const s of [fracHpState, makeForcedSwitchState(fracHpState)]) {
        expect(
          projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast
            ?.tooltip ?? '',
        ).not.toContain('入场「微顶血契」');
      }
    });
  });

  describe('(m) [R3-F4] Zero-closure / zero-Map fast path on non-on_enter bench units', () => {
    it('hoists formatSingleOnEnterEntry & buildLocalOnEnterStatusMap and returns immediately on benchOnEnterSimulated with no triggered passives', () => {
      const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
      const fnStart = src.indexOf('function formatBenchOnEnterPassiveSummary(');
      expect(fnStart).toBeGreaterThan(0);
      const fnHead = src.slice(fnStart, fnStart + 500);
      expect(fnHead).toContain('if (simResult.benchOnEnterSimulated === true)');
      expect(fnHead).not.toContain('const formatSingleEntry =');
      expect(src).toContain('function formatSingleOnEnterEntry(');
      expect(src).toContain('function buildLocalOnEnterStatusMap(');
    });
  });

  describe('Static redline verification on src/ui/liveAdapter.ts', () => {
    it('maintains zero English stat abbrevs, zero deep sim imports, zero any/ts-ignore, and zero forbidden terms', () => {
      const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
      expect(src).not.toMatch(ENG_STAT_RE);
      expect(src).not.toMatch(SLANG_RE);
      expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
      expect(src).not.toMatch(/\bMath\.random\b/);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
      expect(src).not.toContain('★');
      expect(findForbiddenTerm(src)).toBeNull();
    });
  });
});
