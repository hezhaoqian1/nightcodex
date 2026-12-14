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
