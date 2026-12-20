import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';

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
  seed = 14701,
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
      members: battleState.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
    },
  };
}

function makePackWithSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function withMaxChargeGetter(
  unit: CreatureInstance,
  getter: () => number,
): CreatureInstance {
  const clone: CreatureInstance = { ...unit };
  Object.defineProperty(clone, 'maxCharge', {
    enumerable: true,
    configurable: true,
    get: getter,
  });
  return clone;
}

function makeBossCharge(): BossChargeState {
  const spec = getBossArchetypeSpec('f3_abyss')!;
  const ch = spec.phaseCharges[1]!;
  return {
    ultimateId: ch.ultimateId,
    element: ch.element,
    targetRow: ch.targetRow,
    basePower: ch.basePower,
    pierceShield: ch.pierceShield,
    remainingTurns: 2,
    totalTurns: ch.chargeTurns,
    interruptKinds: [...ch.interruptKinds],
    backlashDamageBp: ch.backlashDamageBp,
    backlashWeakness: ch.backlashWeakness,
    backlashVulnerable: ch.backlashVulnerable,
  };
}

describe('Ticket [AUD-11R-1][P1] — benchUnit.maxCharge safety/single-read & detonate_status on_enter parity', () => {
  describe('REPRO1A / REPRO8 — Throwing benchUnit.maxCharge getter never crashes projectRunStateToViewModel', () => {
    it('does not crash on throwing benchUnit.maxCharge in voluntary and forced switch (single & multi on_enter, non-on_enter, and boss charge)', () => {
      const gainChargePassive: SkillDef = {
        id: 'test_r147_gain_charge_enter',
        name: '聚能入阵',
        description: '入场获2充能并含顶层chargeGain',
        element: 'water',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 6,
        chargeGain: 1,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 6 },
          { kind: 'gain_charge', amount: 2 },
        ],
      };
      const spendChargePassive: SkillDef = {
        id: 'test_r147_spend_charge_enter',
        name: '释能入阵',
        description: '耗3充能获盾',
        element: 'water',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'charge', amount: 3 },
        effects: [{ kind: 'shield', power: 10 }],
      };
      const allyAllChargePassive: SkillDef = {
        id: 'test_r147_ally_all_charge_enter',
        name: '全队聚能',
        description: '全队+1充能',
        element: 'earth',
        trigger: 'on_enter',
        target: 'ally_all',
        effect: 'shield',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'gain_charge', amount: 1 }],
      };
      const pack = makePackWithSkills([
        gainChargePassive,
        spendChargePassive,
        allyAllChargePassive,
      ]);

      const base = enterFirstBattle(14701, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
      ]);
      const slowEnemies = base.battle!.enemies.map((e) => ({
        ...e,
        hp: 140,
        maxHp: 140,
        spd: 1,
        statuses: [],
      }));

      // 1. Standard seal_edict + multi-passive on_enter + non-on_enter bench with throwing maxCharge
      const throwingBench1 = withMaxChargeGetter(
        {
          ...base.party.members[1]!,
          hp: 100,
          maxHp: 100,
          charge: 0,
          skillIds: [
            'seal_decree',
            'test_r147_gain_charge_enter',
            'test_r147_spend_charge_enter',
            'test_r147_ally_all_charge_enter',
            'corrode_ooze',
          ],
        },
        () => {
          throw new Error('BOOM benchUnit.maxCharge');
        },
      );
      const throwingBench2 = withMaxChargeGetter(
        {
          ...base.party.members[2]!,
          hp: 100,
          maxHp: 100,
          charge: 0,
        },
        () => {
          throw new Error('BOOM bench2.maxCharge');
        },
      );

      const voluntaryState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            throwingBench1,
            throwingBench2,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: slowEnemies,
          enemyIntents: [],
        },
      };
      const forcedState = makeForcedSwitchState(voluntaryState);

      for (const [label, st] of [
        ['voluntary', voluntaryState],
        ['forced', forcedState],
      ] as const) {
        let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
        expect(
          () => {
            vm = projectRunStateToViewModel(st, { content: pack });
          },
          `${label} should not crash on throwing benchUnit.maxCharge`,
        ).not.toThrow();
        expect(vm).toBeDefined();
        expect(vm!.party[1]?.maxCharge).toBeNull();
        expect(vm!.party[2]?.maxCharge).toBeNull();
        const tip1 = vm!.party[1]?.switchForecast?.tooltip ?? '';
        expect(tip1, `${label} bench1 tooltip`).toContain('入场「敕令镇殿」(获盾/+2印/降敌意8)');
        expect(tip1, `${label} repaired fallback maxCharge=3 allows 0+2+1=3 -> unlocks 释能入阵`).toContain(
          '入场「释能入阵」(获盾)',
        );
        assertCleanPlayerCopy(tip1, `${label}-bench1`);
        const tip2 = vm!.party[2]?.switchForecast?.tooltip ?? '';
        expect(tip2, `${label} bench2 tooltip`).not.toContain('入场「');
        assertCleanPlayerCopy(tip2, `${label}-bench2`);
      }

      // 2. Forced switch with active boss charge (simulates forcedPostEnterSnapshot path)
      const bossEnemy = slowEnemies[0]!;
      const bossForcedState: RunState = {
        ...forcedState,
        battle: {
          ...forcedState.battle!,
          isBoss: true,
          bossState: {
            archetypeId: 'f3_abyss',
            bossUid: bossEnemy.uid,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 1,
            summonCount: 0,
            charge: makeBossCharge(),
          },
        },
      };
      expect(() => projectRunStateToViewModel(bossForcedState, { content: pack })).not.toThrow();

      // 3. Explore phase + createLiveViewModelSource with throwing benchUnit.maxCharge
      const exploreRun = createRun(14702, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_edict' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const exploreThrowingState: RunState = {
        ...exploreRun,
        party: {
          ...exploreRun.party,
          members: [
            exploreRun.party.members[0]!,
            withMaxChargeGetter(exploreRun.party.members[1]!, () => {
              throw new Error('BOOM explore.maxCharge');
            }),
          ],
        },
      };
      let exploreCurrent = exploreThrowingState;
      const source = createLiveViewModelSource(() => exploreCurrent, { content: CONTENT_PACK });
      expect(() => source.getSnapshot()).not.toThrow();
      // Force re-evaluation through walkExplorePartySnap cache check with a new state object
      exploreCurrent = { ...exploreThrowingState };
      expect(() => source.getSnapshot()).not.toThrow();

      // 4. Throwing activeUnit.maxCharge and enemy.maxCharge never crash voluntary or forced switch
      const throwingAllMaxChargeState: RunState = {
        ...voluntaryState,
        party: {
          ...voluntaryState.party,
          members: [
            withMaxChargeGetter(voluntaryState.party.members[0]!, () => {
              throw new Error('BOOM active.maxCharge');
            }),
            throwingBench1,
            throwingBench2,
          ],
        },
        battle: {
          ...voluntaryState.battle!,
          enemies: voluntaryState.battle!.enemies.map((e) =>
            withMaxChargeGetter(e, () => {
              throw new Error('BOOM enemy.maxCharge');
            }),
          ),
        },
      };
      expect(() =>
        projectRunStateToViewModel(throwingAllMaxChargeState, { content: pack }),
      ).not.toThrow();
      const forcedThrowingAll: RunState = {
        ...throwingAllMaxChargeState,
        party: {
          ...throwingAllMaxChargeState.party,
          members: [
            withMaxChargeGetter({ ...voluntaryState.party.members[0]!, hp: 0 }, () => {
              throw new Error('BOOM forced-active.maxCharge');
            }),
            throwingBench1,
            throwingBench2,
          ],
        },
      };
      expect(() =>
        projectRunStateToViewModel(forcedThrowingAll, {
          content: pack,
        }),
      ).not.toThrow();
    });
  });

  describe('REPRO1B — benchUnit.maxCharge is read at most ONCE per projectRunStateToViewModel call', () => {
    it('reads benchUnit.maxCharge <= 1 time in voluntary switch, forced switch, multi-passive on_enter, non-on_enter, and boss charge', () => {
      const gain1: SkillDef = {
        id: 'test_r147_repro1b_gain1',
        name: '聚气一式',
        description: '入场获2充能并含chargeGain=1',
        element: 'water',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 4,
        chargeGain: 1,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 4 },
          { kind: 'gain_charge', amount: 2 },
        ],
      };
      const spend2: SkillDef = {
        id: 'test_r147_repro1b_spend2',
        name: '聚气二式',
        description: '耗2充能获盾',
        element: 'water',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const pack = makePackWithSkills([gain1, spend2]);

      const base = enterFirstBattle(14703, [
        { speciesId: 'echo_eave' },
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
      ]);
      const slowEnemies = base.battle!.enemies.map((e) => ({
        ...e,
        hp: 140,
        maxHp: 140,
        spd: 1,
        statuses: [],
      }));

      const scenarios: ReadonlyArray<{
        readonly label: string;
        readonly forced: boolean;
        readonly skillIds: readonly string[];
        readonly withBossCharge?: boolean;
      }> = [
        {
          label: 'voluntary-seal_edict',
          forced: false,
          skillIds: base.party.members[1]!.skillIds,
        },
        {
          label: 'forced-seal_edict',
          forced: true,
          skillIds: base.party.members[1]!.skillIds,
        },
        {
          label: 'voluntary-multi-on_enter-charge',
          forced: false,
          skillIds: ['test_r147_repro1b_gain1', 'test_r147_repro1b_spend2', 'corrode_ooze'],
        },
        {
          label: 'forced-multi-on_enter-charge',
          forced: true,
          skillIds: ['test_r147_repro1b_gain1', 'test_r147_repro1b_spend2', 'corrode_ooze'],
        },
        {
          label: 'voluntary-non-on_enter',
          forced: false,
          skillIds: base.party.members[2]!.skillIds,
        },
        {
          label: 'forced-non-on_enter',
          forced: true,
          skillIds: base.party.members[2]!.skillIds,
        },
        {
          label: 'forced-boss-charge-on_enter',
          forced: true,
          skillIds: ['test_r147_repro1b_gain1', 'test_r147_repro1b_spend2'],
          withBossCharge: true,
        },
      ];

      for (const sc of scenarios) {
        let reads = 0;
        const trackedBench = withMaxChargeGetter(
          {
            ...base.party.members[1]!,
            hp: 100,
            maxHp: 100,
            charge: 0,
            skillIds: [...sc.skillIds],
          },
          () => {
            reads += 1;
            if (reads > 1) {
              throw new Error(`BOOM second read (${reads}) on ${sc.label}`);
            }
            return 3;
          },
        );

        const state: RunState = {
          ...base,
          party: {
            ...base.party,
            activeIndex: 0,
            members: [
              { ...base.party.members[0]!, spd: 30, hp: sc.forced ? 0 : 120, maxHp: 120 },
              trackedBench,
              base.party.members[2]!,
            ],
          },
          battle: {
            ...base.battle!,
            enemies: slowEnemies,
            enemyIntents: [],
            ...(sc.withBossCharge
              ? {
                  isBoss: true,
                  bossState: {
                    archetypeId: 'f3_abyss' as const,
                    bossUid: slowEnemies[0]!.uid,
                    phase: 1 as const,
                    maxPhases: 2 as const,
                    phaseThresholdsBp: [5000],
                    turnsSinceCharge: 1,
                    summonCount: 0,
                    charge: makeBossCharge(),
                  },
                }
              : {}),
          },
        };

        let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
        expect(() => {
          vm = projectRunStateToViewModel(state, { content: pack });
        }, `${sc.label} must not throw on read #2`).not.toThrow();
        expect(reads, `${sc.label} benchUnit.maxCharge read count`).toBeLessThanOrEqual(1);
        expect(vm!.party[1]?.maxCharge).toBe(3);
      }
    });
  });

  describe('REPRO7 — Zero-stack vs >=1-stack detonate_status on_enter parity (forced & voluntary switch vs real step())', () => {
    const detTargetWeakness: SkillDef = {
      id: 'test_r147_det_target_weak',
      name: '引爆破绽',
      description: '引爆目标侵蚀造成伤害并附虚弱',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'weakness',
        },
      ],
    };
    const detTargetDamage: SkillDef = {
      id: 'test_r147_det_target_dmg',
      name: '引蚀破甲',
      description: '引爆目标侵蚀造成伤害',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'damage',
        },
      ],
    };
    const detSelfDamage: SkillDef = {
      id: 'test_r147_det_self_dmg',
      name: '燃烬入袭',
      description: '引爆自身烬造成伤害',
      element: 'fire',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'ember',
          from: 'self',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'damage',
        },
      ],
    };
    const detTargetShieldOnly: SkillDef = {
      id: 'test_r147_det_target_shield_only',
      name: '引印化盾',
      description: '引爆目标印记获盾',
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
      ],
    };
    const detSelfShieldOnly: SkillDef = {
      id: 'test_r147_det_self_shield_only',
      name: '自燃护体',
      description: '引爆自身烬获盾',
      element: 'fire',
      trigger: 'on_enter',
      target: 'self',
      effect: 'shield',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'ember',
          from: 'self',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'shield',
        },
      ],
    };
    const detMixedWithEcho: SkillDef = {
      id: 'test_r147_det_mixed_shield_echo',
      name: '引印叠鸣',
      description: '引爆目标印记获盾并施加2层鸣',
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
        { kind: 'apply_status', statusId: 'echo', stacks: 2, target: 'target' },
      ],
    };
    const sameSkillApplyThenDetonate: SkillDef = {
      id: 'test_r147_same_skill_apply_det',
      name: '先蚀后爆',
      description: '先施加1层侵蚀再引爆附虚弱',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'corrode', stacks: 1, target: 'target' },
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'weakness',
        },
      ],
    };
    const applyCorrodeFirst: SkillDef = {
      id: 'test_r147_apply_corrode_first',
      name: '布蚀先行',
      description: '施加1层侵蚀',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', statusId: 'corrode', stacks: 1, target: 'target' }],
    };
    const detAoeTarget: SkillDef = {
      id: 'test_r147_det_aoe_target',
      name: '群蚀引爆',
      description: '引爆全体敌方侵蚀',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'damage',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'damage',
        },
      ],
    };
    const detBackTarget: SkillDef = {
      id: 'test_r147_det_back_target',
      name: '越排引蚀',
      description: '引爆后排敌方侵蚀',
      element: 'wood',
      trigger: 'on_enter',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 6,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 6,
          bonusEffect: 'damage',
        },
      ],
    };
    const pack = makePackWithSkills([
      detTargetWeakness,
      detTargetDamage,
      detSelfDamage,
      detTargetShieldOnly,
      detSelfShieldOnly,
      detMixedWithEcho,
      sameSkillApplyThenDetonate,
      applyCorrodeFirst,
      detAoeTarget,
      detBackTarget,
    ]);

    function makeBattleState(params: {
      readonly benchSkillIds: readonly string[];
      readonly benchStatuses?: CreatureInstance['statuses'];
      readonly enemyStatusesList?: readonly CreatureInstance['statuses'][];
    }): RunState {
      const base = enterFirstBattle(14704, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const templateEnemy = base.battle!.enemies[0]!;
      const enemies: CreatureInstance[] = (params.enemyStatusesList ?? [[]]).map((sts, idx) => ({
        ...templateEnemy,
        uid: `r147_foe_${idx}`,
        row: idx === 0 ? 'front' : 'back',
        hp: 150,
        maxHp: 150,
        shield: 0,
        weakness: 0,
        spd: 1,
        statuses: sts,
      }));
      return {
        ...base,
        relics: [],
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120, shield: 0 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              shield: 0,
              statuses: params.benchStatuses ?? [],
              skillIds: [...params.benchSkillIds],
            },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies,
          enemyIntents: [],
        },
      };
    }

    it('omits zero-stack 引爆破绽 (corrode target weakness) completely matching step() emitting only active_switched, and advertises it at >=1 stack', () => {
      // 0 stacks
      const zeroState = makeBattleState({
        benchSkillIds: ['corrode_ooze', 'test_r147_det_target_weak'],
        enemyStatusesList: [[]],
      });
      const zeroForced = makeForcedSwitchState(zeroState);
      const afterZeroForced = step(zeroForced, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterZeroForced.lastEvents.map((e) => e.type)).toEqual(['active_switched']);
      expect(afterZeroForced.battle!.enemies[0]!.hp).toBe(150);
      expect(afterZeroForced.battle!.enemies[0]!.weakness).toBe(0);

      const afterZeroVoluntary = step(zeroState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterZeroVoluntary.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_det_target_weak',
        ),
      ).toBe(false);
      expect(afterZeroVoluntary.battle!.enemies[0]!.weakness).toBe(0);

      for (const [label, st] of [
        ['forced-0', zeroForced],
        ['voluntary-0', zeroState],
      ] as const) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip, `${label} must omit fizzled 引爆破绽`).not.toContain('引爆破绽');
        expect(tip, `${label} must not emit empty 入场「`).not.toContain('入场「');
        assertCleanPlayerCopy(tip, label);
      }

      // >= 1 stack
      const stackedState = makeBattleState({
        benchSkillIds: ['corrode_ooze', 'test_r147_det_target_weak'],
        enemyStatusesList: [[{ id: 'corrode', stacks: 2, duration: 2 }]],
      });
      const stackedForced = makeForcedSwitchState(stackedState);
      const afterStackedForced = step(
        stackedForced,
        { type: 'switch_active', memberIndex: 1 },
        pack,
      );
      expect(
        afterStackedForced.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_det_target_weak',
        ),
      ).toBe(true);
      expect(afterStackedForced.battle!.enemies[0]!.weakness).toBeGreaterThan(0);

      for (const [label, st] of [
        ['forced-2', stackedForced],
        ['voluntary-2', stackedState],
      ] as const) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip, `${label} must advertise active 引爆破绽`).toContain(
          '入场「引爆破绽」(入场伤/虚弱)',
        );
        assertCleanPlayerCopy(tip, label);
      }
    });

    it('matches real step() for 0-stack vs >=1-stack target/self damage & shield detonates (standalone and mixed with other effects)', () => {
      // 1. Target & self damage detonates at 0 vs 1 stack
      const dmgCases = [
        {
          skillId: 'test_r147_det_target_dmg',
          name: '引蚀破甲',
          zeroBench: [] as CreatureInstance['statuses'],
          zeroEnemy: [] as CreatureInstance['statuses'],
          activeBench: [] as CreatureInstance['statuses'],
          activeEnemy: [{ id: 'corrode', stacks: 1, duration: 2 }] as CreatureInstance['statuses'],
        },
        {
          skillId: 'test_r147_det_self_dmg',
          name: '燃烬入袭',
          zeroBench: [] as CreatureInstance['statuses'],
          zeroEnemy: [] as CreatureInstance['statuses'],
          activeBench: [{ id: 'ember', stacks: 1, duration: -1 }] as CreatureInstance['statuses'],
          activeEnemy: [] as CreatureInstance['statuses'],
        },
      ] as const;

      for (const dc of dmgCases) {
        const zeroState = makeBattleState({
          benchSkillIds: [dc.skillId],
          benchStatuses: dc.zeroBench,
          enemyStatusesList: [dc.zeroEnemy],
        });
        const zeroForced = makeForcedSwitchState(zeroState);
        expect(
          step(zeroForced, { type: 'switch_active', memberIndex: 1 }, pack).lastEvents.map(
            (e) => e.type,
          ),
        ).toEqual(['active_switched']);
        for (const st of [zeroState, zeroForced]) {
          const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
            ?.tooltip ?? '';
          expect(tip, `${dc.skillId} 0-stack`).not.toContain(dc.name);
        }

        const activeState = makeBattleState({
          benchSkillIds: [dc.skillId],
          benchStatuses: dc.activeBench,
          enemyStatusesList: [dc.activeEnemy],
        });
        const activeForced = makeForcedSwitchState(activeState);
        expect(
          step(activeForced, { type: 'switch_active', memberIndex: 1 }, pack).lastEvents.some(
            (e) => e.type === 'attack_resolved' && e.skillId === dc.skillId,
          ),
        ).toBe(true);
        for (const st of [activeState, activeForced]) {
          const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
            ?.tooltip ?? '';
          expect(tip, `${dc.skillId} 1-stack`).toContain(`入场「${dc.name}」(入场伤)`);
        }
      }

      // 2. Target & self shield-only detonates at 0 vs 1 stack
      const shieldCases = [
        {
          skillId: 'test_r147_det_target_shield_only',
          name: '引印化盾',
          zeroBench: [] as CreatureInstance['statuses'],
          zeroEnemy: [] as CreatureInstance['statuses'],
          activeBench: [] as CreatureInstance['statuses'],
          activeEnemy: [{ id: 'seal', stacks: 1, duration: -1 }] as CreatureInstance['statuses'],
        },
        {
          skillId: 'test_r147_det_self_shield_only',
          name: '自燃护体',
          zeroBench: [] as CreatureInstance['statuses'],
          zeroEnemy: [] as CreatureInstance['statuses'],
          activeBench: [{ id: 'ember', stacks: 1, duration: -1 }] as CreatureInstance['statuses'],
          activeEnemy: [] as CreatureInstance['statuses'],
        },
      ] as const;

      for (const sc of shieldCases) {
        const zeroState = makeBattleState({
          benchSkillIds: [sc.skillId],
          benchStatuses: sc.zeroBench,
          enemyStatusesList: [sc.zeroEnemy],
        });
        const zeroForced = makeForcedSwitchState(zeroState);
        const afterZero = step(zeroForced, { type: 'switch_active', memberIndex: 1 }, pack);
        expect(afterZero.lastEvents.map((e) => e.type)).toEqual(['active_switched']);
        expect(afterZero.party.members[1]!.shield).toBe(0);
        for (const st of [zeroState, zeroForced]) {
          const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
            ?.tooltip ?? '';
          expect(tip, `${sc.skillId} 0-stack`).not.toContain(sc.name);
        }

        const activeState = makeBattleState({
          benchSkillIds: [sc.skillId],
          benchStatuses: sc.activeBench,
          enemyStatusesList: [sc.activeEnemy],
        });
        const activeForced = makeForcedSwitchState(activeState);
        const afterActive = step(activeForced, { type: 'switch_active', memberIndex: 1 }, pack);
        expect(afterActive.party.members[1]!.shield).toBeGreaterThan(0);
        for (const st of [activeState, activeForced]) {
          const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
            ?.tooltip ?? '';
          expect(tip, `${sc.skillId} 1-stack`).toContain(`入场「${sc.name}」(获盾)`);
        }
      }

      // 3. Mixed passive (detonate shield + apply_status echo +2):
      // At 0 seal stacks -> omits 获盾, keeps +2鸣 (matching step() shield === 0)!
      const mixedZero = makeBattleState({
        benchSkillIds: ['test_r147_det_mixed_shield_echo'],
        enemyStatusesList: [[]],
      });
      const mixedZeroForced = makeForcedSwitchState(mixedZero);
      const afterMixedZero = step(mixedZeroForced, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterMixedZero.party.members[1]!.shield).toBe(0);
      for (const st of [mixedZero, mixedZeroForced]) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip).toContain('入场「引印叠鸣」(+2鸣)');
        expect(tip).not.toContain('获盾');
      }

      // At 1 seal stack -> emits 获盾/+2鸣 (matching step() shield > 0)!
      const mixedOne = makeBattleState({
        benchSkillIds: ['test_r147_det_mixed_shield_echo'],
        enemyStatusesList: [[{ id: 'seal', stacks: 1, duration: -1 }]],
      });
      const mixedOneForced = makeForcedSwitchState(mixedOne);
      const afterMixedOne = step(mixedOneForced, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterMixedOne.party.members[1]!.shield).toBeGreaterThan(0);
      for (const st of [mixedOne, mixedOneForced]) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip).toContain('入场「引印叠鸣」(获盾/+2鸣)');
      }
    });

    it('handles same-skill apply_status -> detonate_status, cross-skill producer -> detonate, consumeAll exhaustion, enemy_all, and rowTarget=back', () => {
      // 1. Same-skill [apply_status corrode 1, detonate_status corrode weakness] at 0 initial stacks
      const sameSkillState = makeBattleState({
        benchSkillIds: ['test_r147_same_skill_apply_det'],
        enemyStatusesList: [[]],
      });
      const sameSkillForced = makeForcedSwitchState(sameSkillState);
      const afterSame = step(sameSkillForced, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterSame.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_same_skill_apply_det',
        ),
      ).toBe(true);
      expect(afterSame.battle!.enemies[0]!.weakness).toBeGreaterThan(0);
      for (const st of [sameSkillState, sameSkillForced]) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip).toContain('入场「先蚀后爆」(入场伤/+1蚀/虚弱)');
      }

      // 2. Cross-skill producer (apply_status corrode 1) -> consumer (detonate_status corrode weakness) at 0 initial stacks
      const chainState = makeBattleState({
        benchSkillIds: ['test_r147_apply_corrode_first', 'test_r147_det_target_weak'],
        enemyStatusesList: [[]],
      });
      const chainForced = makeForcedSwitchState(chainState);
      const afterChain = step(chainForced, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterChain.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_det_target_weak',
        ),
      ).toBe(true);
      for (const st of [chainState, chainForced]) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip).toContain('入场「布蚀先行」(+1蚀)、入场「引爆破绽」(入场伤/虚弱)');
      }

      // 3. Cross-skill consumeAll exhaustion: first detonate consumes all corrode -> second detonate fizzles!
      const drainState = makeBattleState({
        benchSkillIds: ['test_r147_det_target_dmg', 'test_r147_det_target_weak'],
        enemyStatusesList: [[{ id: 'corrode', stacks: 2, duration: 2 }]],
      });
      const drainForced = makeForcedSwitchState(drainState);
      const afterDrain = step(drainForced, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterDrain.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_det_target_dmg',
        ),
      ).toBe(true);
      expect(
        afterDrain.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_det_target_weak',
        ),
      ).toBe(false);
      for (const st of [drainState, drainForced]) {
        const tip = projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip).toContain('入场「引蚀破甲」(入场伤)');
        expect(tip).not.toContain('引爆破绽');
      }

      // 4. enemy_all detonate: enemy[0] has 0 stacks, enemy[1] has 1 stack -> fires 群伤! Both 0 -> omitted!
      const aoeOneStacked = makeBattleState({
        benchSkillIds: ['test_r147_det_aoe_target'],
        enemyStatusesList: [[], [{ id: 'corrode', stacks: 1, duration: 2 }]],
      });
      const aoeOneForced = makeForcedSwitchState(aoeOneStacked);
      expect(
        step(aoeOneForced, { type: 'switch_active', memberIndex: 1 }, pack).lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'test_r147_det_aoe_target',
        ),
      ).toBe(true);
      for (const st of [aoeOneStacked, aoeOneForced]) {
        expect(
          projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '',
        ).toContain('入场「群蚀引爆」(群伤)');
      }
      const aoeNoneStacked = makeBattleState({
        benchSkillIds: ['test_r147_det_aoe_target'],
        enemyStatusesList: [[], []],
      });
      for (const st of [aoeNoneStacked, makeForcedSwitchState(aoeNoneStacked)]) {
        expect(
          projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '',
        ).not.toContain('群蚀引爆');
      }

      // 5. rowTarget: 'back': front has 2 corrode, back has 0 -> fizzles! Back has 1 -> 越排伤!
      const backZeroState = makeBattleState({
        benchSkillIds: ['test_r147_det_back_target'],
        enemyStatusesList: [[{ id: 'corrode', stacks: 2, duration: 2 }], []],
      });
      const backZeroForced = makeForcedSwitchState(backZeroState);
      expect(
        step(backZeroForced, { type: 'switch_active', memberIndex: 1 }, pack).lastEvents.map(
          (e) => e.type,
        ),
      ).toEqual(['active_switched']);
      for (const st of [backZeroState, backZeroForced]) {
        expect(
          projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '',
        ).not.toContain('越排引蚀');
      }
      const backOneState = makeBattleState({
        benchSkillIds: ['test_r147_det_back_target'],
        enemyStatusesList: [[], [{ id: 'corrode', stacks: 1, duration: 2 }]],
      });
      for (const st of [backOneState, makeForcedSwitchState(backOneState)]) {
        expect(
          projectRunStateToViewModel(st, { content: pack }).party[1]?.switchForecast?.tooltip ?? '',
        ).toContain('入场「越排引蚀」(越排伤)');
      }
    });

    it('sanitizes unsafe rawName/skillId labels (__proto__, undefined, NaN, constructor) in formatSingleOnEnterEntry', () => {
      const unsafeNameSkill: SkillDef = {
        id: 'test_r147_unsafe_name',
        name: '__proto__',
        description: 'unsafe name',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 6 }],
      };
      const unsafeBothSkill: SkillDef = {
        id: 'constructor',
        name: 'undefined',
        description: 'unsafe name and id',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 6 }],
      };
      const unsafeNaNSkill: SkillDef = {
        id: 'NaN',
        name: 'Infinity',
        description: 'literal NaN/Infinity',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 6 }],
      };
      const customPack = makePackWithSkills([unsafeNameSkill, unsafeBothSkill, unsafeNaNSkill]);
      const st = makeBattleState({
        benchSkillIds: ['test_r147_unsafe_name', 'constructor', 'NaN'],
      });
      for (const s of [st, makeForcedSwitchState(st)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '';
        expect(tip).toContain('入场「test_r147_unsafe_name」(获盾)');
        expect(tip).toContain('入场「入场被动」(获盾)');
        assertCleanPlayerCopy(tip, 'unsafe-labels');
      }
    });

    it('[F4] propagates weakness applied by detonate_status(bonusEffect=weakness) into subsequent forced-switch detonate chains (matching voluntary & step())', () => {
      const detCorrodeToWeak: SkillDef = {
        id: 'test_r147_f4_det_corrode_weak',
        name: '蚀裂致虚',
        description: '引爆蚀层造成伤害并施加虚弱',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            from: 'target',
            statusId: 'corrode',
            powerPerStack: 10,
            bonusEffect: 'weakness',
            consumeAll: true,
          },
        ],
      };
      const detWeakToShield: SkillDef = {
        id: 'test_r147_f4_det_weak_shield',
        name: '噬虚凝盾',
        description: '引爆目标虚弱为自身获盾',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            from: 'target',
            statusId: 'weakness',
            powerPerStack: 15,
            bonusEffect: 'shield',
            consumeAll: true,
          },
        ],
      };
      const singleSkillChain: SkillDef = {
        id: 'test_r147_f4_single_chain',
        name: '连环引虚',
        description: '先引爆蚀层致虚再引爆虚弱获盾',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            from: 'target',
            statusId: 'corrode',
            powerPerStack: 10,
            bonusEffect: 'weakness',
            consumeAll: true,
          },
          {
            kind: 'detonate_status',
            from: 'target',
            statusId: 'weakness',
            powerPerStack: 15,
            bonusEffect: 'shield',
            consumeAll: true,
          },
        ],
      };
      const f4Pack = makePackWithSkills([detCorrodeToWeak, detWeakToShield, singleSkillChain]);

      // 1. Multi-skill chain: detCorrodeToWeak -> detWeakToShield
      const multiVol = makeBattleState({
        benchSkillIds: [detCorrodeToWeak.id, detWeakToShield.id],
        enemyStatusesList: [[{ id: 'corrode', stacks: 2, duration: 3 }]],
      });
      const multiForced = makeForcedSwitchState(multiVol);
      const afterMulti = step(multiForced, { type: 'switch_active', memberIndex: 1 }, f4Pack);
      expect(afterMulti.party.members[1]!.shield).toBeGreaterThanOrEqual(20);
      const multiVolTip =
        projectRunStateToViewModel(multiVol, { content: f4Pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      const multiForcedTip =
        projectRunStateToViewModel(multiForced, { content: f4Pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(multiVolTip).toContain('入场「蚀裂致虚」(入场伤/虚弱)');
      expect(multiVolTip).toContain('入场「噬虚凝盾」(获盾)');
      expect(multiForcedTip).toContain('入场「蚀裂致虚」(入场伤/虚弱)');
      expect(multiForcedTip).toContain('入场「噬虚凝盾」(获盾)');

      // 2. Single-skill chain: Effect 0 detonate(corrode->weakness) + Effect 1 detonate(weakness->shield)
      const singleVol = makeBattleState({
        benchSkillIds: [singleSkillChain.id],
        enemyStatusesList: [[{ id: 'corrode', stacks: 2, duration: 3 }]],
      });
      const singleForced = makeForcedSwitchState(singleVol);
      const afterSingle = step(singleForced, { type: 'switch_active', memberIndex: 1 }, f4Pack);
      expect(afterSingle.party.members[1]!.shield).toBeGreaterThanOrEqual(20);
      const singleVolTip =
        projectRunStateToViewModel(singleVol, { content: f4Pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      const singleForcedTip =
        projectRunStateToViewModel(singleForced, { content: f4Pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(singleVolTip).toContain('入场「连环引虚」(入场伤/获盾/虚弱)');
      expect(singleForcedTip).toContain('入场「连环引虚」(入场伤/获盾/虚弱)');
    });
  });
});
