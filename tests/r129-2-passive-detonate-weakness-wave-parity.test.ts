import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import {
  createRun,
  step,
  type AffixDef,
  type ContentPack,
  type CreatureInstance,
  type EnemyIntent,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const FORBIDDEN_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);

const FOE_HEAVY_STRIKE: SkillDef = {
  id: 'r129_2_foe_heavy_strike',
  name: '重锤直击',
  description: '对前排造成重击，用于验证虚弱层数对承伤与致死判定的影响。',
  element: 'earth',
  clan: 'seal',
  trigger: 'active',
  target: 'enemy_active',
  rowTarget: 'front',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45, hits: 1 }],
};

const SELF_DETONATE_WEAK_PASSIVE: SkillDef = {
  id: 'r129_2_on_enter_self_detonate_weak',
  name: '入阵自引虚弱',
  description: '入场引爆自身余响对全体敌方造成伤害并施加虚弱。',
  element: 'metal',
  clan: 'echo',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'echo',
      from: 'self',
      consumeAll: true,
      powerPerStack: 6,
      bonusEffect: 'weakness',
    },
  ],
};

const SELF_DETONATE_WEAK_SECOND_WAVE_PASSIVE: SkillDef = {
  id: 'r129_2_on_enter_self_detonate_weak_wave2',
  name: '入阵二段自引虚弱',
  description: '入场引爆自身封印对全体敌方造成伤害并施加虚弱。',
  element: 'metal',
  clan: 'echo',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'seal',
      from: 'self',
      consumeAll: true,
      powerPerStack: 6,
      bonusEffect: 'weakness',
    },
  ],
};

const SELF_DETONATE_WEAK_FRONT_PASSIVE: SkillDef = {
  id: 'r129_2_on_enter_self_detonate_weak_front',
  name: '入阵斩首自引虚弱',
  description: '入场引爆自身余响打击前排，若前排当场击倒则不应消耗首波虚弱遗物次数。',
  element: 'metal',
  clan: 'echo',
  trigger: 'on_enter',
  target: 'enemy_active',
  rowTarget: 'front',
  effect: 'damage',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'echo',
      from: 'self',
      consumeAll: true,
      powerPerStack: 6,
      bonusEffect: 'weakness',
    },
  ],
};

const TARGET_DETONATE_WEAK_PASSIVE: SkillDef = {
  id: 'r129_2_on_enter_target_detonate_weak',
  name: '入阵敌引虚弱',
  description: '入场引爆全体敌方身上的余响并施加虚弱。',
  element: 'metal',
  clan: 'echo',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'echo',
      from: 'target',
      consumeAll: true,
      powerPerStack: 6,
      bonusEffect: 'weakness',
    },
  ],
};

const TARGET_DETONATE_WEAK_SECOND_WAVE_PASSIVE: SkillDef = {
  id: 'r129_2_on_enter_target_detonate_weak_wave2',
  name: '入阵二段敌引虚弱',
  description: '入场引爆全体敌方身上的封印并施加虚弱。',
  element: 'metal',
  clan: 'echo',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [
    {
      kind: 'detonate_status',
      statusId: 'seal',
      from: 'target',
      consumeAll: true,
      powerPerStack: 6,
      bonusEffect: 'weakness',
    },
  ],
};

const ONCE_WEAKNESS_RELIC_3: RelicDef = {
  id: 'r129_2_once_weak_relic_3',
  name: '初蚀虚印',
  description: '每战一次：施加虚弱时额外附加3层虚弱。',
  category: 'combat',
  rarity: 'rare',
  synergyTags: ['echo'],
  upsideSummary: '首波虚弱额外+3层',
  downsideSummary: '每战限一次',
  effects: [
    {
      hook: 'on_hit',
      oncePerBattle: true,
      triggerStatusId: 'weakness',
      op: { op: 'apply_weakness', target: 'enemy', stacks: 3 },
    },
  ],
};

const ONCE_WEAKNESS_RELIC_2: RelicDef = {
  id: 'r129_2_once_weak_relic_2',
  name: '初蚀薄印',
  description: '每战一次：施加虚弱时额外附加2层虚弱。',
  category: 'combat',
  rarity: 'rare',
  synergyTags: ['echo'],
  upsideSummary: '首波虚弱额外+2层',
  downsideSummary: '每战限一次',
  effects: [
    {
      hook: 'on_hit',
      oncePerBattle: true,
      triggerStatusId: 'weakness',
      op: { op: 'apply_weakness', target: 'enemy', stacks: 2 },
    },
  ],
};

const ONCE_WEAKNESS_AFFIX_3: AffixDef = {
  id: 'r129_2_once_weak_affix_3',
  name: '初虚刻纹',
  description: '每战一次：施加虚弱时额外附加3层虚弱。',
  rarity: 'rare',
  effects: [
    {
      hook: 'on_hit',
      oncePerBattle: true,
      triggerStatusId: 'weakness',
      op: { op: 'apply_status', target: 'enemy', statusId: 'weakness', stacks: 3, duration: 0 },
    },
  ],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    FOE_HEAVY_STRIKE,
    SELF_DETONATE_WEAK_PASSIVE,
    SELF_DETONATE_WEAK_SECOND_WAVE_PASSIVE,
    SELF_DETONATE_WEAK_FRONT_PASSIVE,
    TARGET_DETONATE_WEAK_PASSIVE,
    TARGET_DETONATE_WEAK_SECOND_WAVE_PASSIVE,
  ],
  relics: [...CONTENT_PACK.relics, ONCE_WEAKNESS_RELIC_3, ONCE_WEAKNESS_RELIC_2],
  affixes: [...CONTENT_PACK.affixes, ONCE_WEAKNESS_AFFIX_3],
};

function makeActiveRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function walkIntoFirstBattle(seed = 20261213): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: TEST_PACK,
    maxFloors: 5,
  });
  const dirs = ['up', 'right', 'down', 'left'] as const;
  for (let i = 0; i < 240 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) break;
    const dx = enc.pos.x - state.dungeon.playerPos.x;
    const dy = enc.pos.y - state.dungeon.playerPos.y;
    const pref: Array<(typeof dirs)[number]> = [];
    if (dx > 0) pref.push('right');
    if (dx < 0) pref.push('left');
    if (dy > 0) pref.push('down');
    if (dy < 0) pref.push('up');
    for (const d of dirs) {
      if (!pref.includes(d)) pref.push(d);
    }
    for (const dir of pref) {
      const next = step(state, { type: 'move', dir }, TEST_PACK);
      if (
        next.phase !== 'explore' ||
        next.dungeon.playerPos.x !== state.dungeon.playerPos.x ||
        next.dungeon.playerPos.y !== state.dungeon.playerPos.y
      ) {
        state = next;
        break;
      }
    }
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle for R129-2 test fixture');
  }
  return state;
}

interface ScenarioConfig {
  readonly benchOverride: Partial<CreatureInstance>;
  readonly enemiesOverride: readonly Partial<CreatureInstance>[];
  readonly relics?: readonly RelicInstance[];
  readonly triggeredOnceKeys?: readonly string[];
}

function buildSwitchScenario(base: RunState, cfg: ScenarioConfig): RunState {
  const baseActive = base.party.members[0]!;
  const baseBench = base.party.members[1]!;
  const baseThird = base.party.members[2]!;
  const baseEnemy = base.battle!.enemies[0]!;

  const activeMember: CreatureInstance = {
    ...baseActive,
    row: 'front',
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 15,
    def: 10,
    spd: 40,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    affixes: [],
    statuses: [],
    skillIds: ['basic_strike'],
  };

  const benchMember: CreatureInstance = {
    ...baseBench,
    uid: 'r129_2_bench_unit',
    row: 'back',
    element: 'metal',
    clan: 'echo',
    hp: 260,
    maxHp: 260,
    shield: 0,
    atk: 20,
    def: 10,
    spd: 20,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    affixes: [],
    statuses: [],
    skillIds: ['basic_strike'],
    ...cfg.benchOverride,
  };

  const thirdMember: CreatureInstance = {
    ...baseThird,
    row: 'back',
    hp: 200,
    maxHp: 200,
    shield: 0,
    affixes: [],
    statuses: [],
    skillIds: ['basic_strike'],
  };

  const enemies: CreatureInstance[] = cfg.enemiesOverride.map((ov, idx) => ({
    ...baseEnemy,
    uid: `r129_2_foe_${idx}`,
    speciesId: idx === 0 ? 'seal_stele' : 'seal_slip',
    clan: 'seal',
    element: 'earth',
    row: idx === 0 ? 'front' : 'back',
    hp: 300,
    maxHp: 300,
    shield: 0,
    atk: 55,
    def: 10,
    spd: 10,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    affixes: [],
    statuses: [],
    skillIds: [FOE_HEAVY_STRIKE.id],
    powerScaleBp: 10000,
    ...ov,
  }));

  const enemyIntents: EnemyIntent[] = enemies.map((e) => ({
    actorUid: e.uid,
    skillId: FOE_HEAVY_STRIKE.id,
    targetSide: 'player',
    targetRow: 'front',
    estimatedDamage: computeIntegerSkillDamage({
      attackerAtk: e.atk,
      skillPower: 100,
      basePower: 45,
      ...(e.powerScaleBp !== undefined ? { powerScaleBp: e.powerScaleBp } : {}),
      attackElement: FOE_HEAVY_STRIKE.element,
      defenderDef: activeMember.def,
      defenderElement: activeMember.element,
      defenderRow: activeMember.row,
      attackerClan: e.clan,
      ...(FOE_HEAVY_STRIKE.clan !== undefined ? { skillClan: FOE_HEAVY_STRIKE.clan } : {}),
      attackerHp: e.hp,
      attackerMaxHp: e.maxHp,
    }).totalDamage,
  }));

  return {
    ...base,
    relics: cfg.relics ? [...cfg.relics] : [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [activeMember, benchMember, thirdMember],
    },
    battle: {
      ...base.battle!,
      isBoss: false,
      bossState: undefined,
      enemies,
      enemyIntents,
      pactTargetUid: enemies[0]?.uid ?? null,
      skillCooldowns: {},
      ...(cfg.triggeredOnceKeys !== undefined
        ? { triggeredOnceKeys: [...cfg.triggeredOnceKeys] }
        : { triggeredOnceKeys: undefined }),
    },
  };
}

function sumActualIncomingDamageToUnit(nextState: RunState, targetUid: string): number {
  let total = 0;
  for (const ev of nextState.lastEvents) {
    if (ev.type === 'attack_resolved' && ev.targetUid === targetUid) {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

function assertCleanForecastCopy(tooltip: string | undefined): void {
  if (tooltip === undefined) return;
  expect(tooltip).not.toContain('\u2605');
  expect(tooltip).not.toContain('掉' + '血');
  expect(tooltip).not.toMatch(FORBIDDEN_STAT_RE);
  expect(findForbiddenTerm(tooltip)).toBeNull();
}

describe('R129-2 [P1]: executePlayerStructuredPassiveOnSim detonate_status weakness wave-cache parity', () => {
  const baseBattle = walkIntoFirstBattle();

  it('from: self on_enter enemy_all detonate_status (bonusEffect: weakness) with oncePerBattle relic caches bonus across all living targets (damage + lethalRisk parity)', () => {
    const initial = buildSwitchScenario(baseBattle, {
      benchOverride: {
        hp: 260,
        maxHp: 260,
        statuses: [{ id: 'echo', stacks: 1, duration: -1 }],
        skillIds: [SELF_DETONATE_WEAK_PASSIVE.id, 'basic_strike'],
      },
      enemiesOverride: [{ uid: 'r129_2_foe_0' }, { uid: 'r129_2_foe_1' }],
      relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
    });

    const realAfter = step(initial, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');

    // Engine applies 1 + 3 = 4 weakness to BOTH living enemies in the same wave.
    expect(realAfter.battle?.enemies[0]?.weakness).toBe(4);
    expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);
    expect(realAfter.battle?.triggeredOnceKeys).toContain(`relic:${ONCE_WEAKNESS_RELIC_3.id}:0`);

    // Probe lethalRisk right above true incoming damage (+1 buffer): true execution survives,
    // while uncached target #1 over-predicts damage and falsely flags lethalRisk.
    const lethalBoundaryState = buildSwitchScenario(baseBattle, {
      benchOverride: {
        hp: actualIncoming + 1,
        maxHp: 260,
        statuses: [{ id: 'echo', stacks: 1, duration: -1 }],
        skillIds: [SELF_DETONATE_WEAK_PASSIVE.id, 'basic_strike'],
      },
      enemiesOverride: [{ uid: 'r129_2_foe_0' }, { uid: 'r129_2_foe_1' }],
      relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
    });
    const realBoundary = step(lethalBoundaryState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const realSurvived = (realBoundary.party.members[1]?.hp ?? 0) > 0;
    expect(realSurvived).toBe(true);

    const vm = projectRunStateToViewModel(lethalBoundaryState, { content: TEST_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);
    expect(forecast!.lethalRisk).toBe(false);
    assertCleanForecastCopy(forecast!.tooltip);
  });

  it('from: target on_enter enemy_all detonate_status (bonusEffect: weakness) with oncePerBattle relic caches bonus across all living targets (damage + lethalRisk parity)', () => {
    const initial = buildSwitchScenario(baseBattle, {
      benchOverride: {
        hp: 260,
        maxHp: 260,
        skillIds: [TARGET_DETONATE_WEAK_PASSIVE.id, 'basic_strike'],
      },
      enemiesOverride: [
        { uid: 'r129_2_foe_0', statuses: [{ id: 'echo', stacks: 1, duration: -1 }] },
        { uid: 'r129_2_foe_1', statuses: [{ id: 'echo', stacks: 1, duration: -1 }] },
      ],
      relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
    });

    const realAfter = step(initial, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');

    expect(realAfter.battle?.enemies[0]?.weakness).toBe(4);
    expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);
    expect(realAfter.battle?.triggeredOnceKeys).toContain(`relic:${ONCE_WEAKNESS_RELIC_3.id}:0`);

    const lethalBoundaryState = buildSwitchScenario(baseBattle, {
      benchOverride: {
        hp: actualIncoming + 1,
        maxHp: 260,
        skillIds: [TARGET_DETONATE_WEAK_PASSIVE.id, 'basic_strike'],
      },
      enemiesOverride: [
        { uid: 'r129_2_foe_0', statuses: [{ id: 'echo', stacks: 1, duration: -1 }] },
        { uid: 'r129_2_foe_1', statuses: [{ id: 'echo', stacks: 1, duration: -1 }] },
      ],
      relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
    });
    const realBoundary = step(lethalBoundaryState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    expect((realBoundary.party.members[1]?.hp ?? 0) > 0).toBe(true);

    const vm = projectRunStateToViewModel(lethalBoundaryState, { content: TEST_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);
    expect(forecast!.lethalRisk).toBe(false);
    assertCleanForecastCopy(forecast!.tooltip);
  });

  it('oncePerBattle creature affix weakness bonus shares wave cache across both living targets for from: self and from: target', () => {
    for (const mode of ['self', 'target'] as const) {
      const passive = mode === 'self' ? SELF_DETONATE_WEAK_PASSIVE : TARGET_DETONATE_WEAK_PASSIVE;
      const state = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: 260,
          maxHp: 260,
          affixes: [ONCE_WEAKNESS_AFFIX_3.id],
          statuses: mode === 'self' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          skillIds: [passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_1',
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
        ],
      });

      const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
      const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');
      expect(realAfter.battle?.enemies[0]?.weakness).toBe(4);
      expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);
      expect(realAfter.battle?.triggeredOnceKeys).toContain(
        `r129_2_bench_unit:affix:${ONCE_WEAKNESS_AFFIX_3.id}:0`,
      );

      const boundary = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: actualIncoming + 1,
          maxHp: 260,
          affixes: [ONCE_WEAKNESS_AFFIX_3.id],
          statuses: mode === 'self' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          skillIds: [passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_1',
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
        ],
      });
      const vm = projectRunStateToViewModel(boundary, { content: TEST_PACK });
      const forecast = vm.party[1]?.switchForecast;
      expect(forecast).toBeDefined();
      expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);
      expect(forecast!.lethalRisk).toBe(false);
      assertCleanForecastCopy(forecast!.tooltip);
    }
  });

  it('lazy consumption edge case: first target dies on hit (hp <= 0), second and third targets survive with dealt > 0 -> bonus fires lazily on #2 and reuses cache on #3', () => {
    for (const mode of ['self', 'target'] as const) {
      const passive = mode === 'self' ? SELF_DETONATE_WEAK_PASSIVE : TARGET_DETONATE_WEAK_PASSIVE;
      const state = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: 300,
          maxHp: 300,
          statuses: mode === 'self' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          skillIds: [passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            row: 'front',
            hp: 1,
            maxHp: 100,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_1',
            row: 'back',
            hp: 300,
            maxHp: 300,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_2',
            row: 'back',
            hp: 300,
            maxHp: 300,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
        ],
        relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
      });

      const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
      const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');

      // Target #0 died on the detonate hit; bonus MUST NOT be wasted on target #0.
      expect(realAfter.battle?.enemies[0]?.hp).toBe(0);
      expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);
      expect(realAfter.battle?.enemies[2]?.weakness).toBe(4);
      expect(realAfter.battle?.triggeredOnceKeys).toContain(`relic:${ONCE_WEAKNESS_RELIC_3.id}:0`);

      const boundary = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: actualIncoming + 1,
          maxHp: 300,
          statuses: mode === 'self' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          skillIds: [passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            row: 'front',
            hp: 1,
            maxHp: 100,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_1',
            row: 'back',
            hp: 300,
            maxHp: 300,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_2',
            row: 'back',
            hp: 300,
            maxHp: 300,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
        ],
        relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
      });
      const vm = projectRunStateToViewModel(boundary, { content: TEST_PACK });
      const forecast = vm.party[1]?.switchForecast;
      expect(forecast).toBeDefined();
      expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);
      expect(forecast!.lethalRisk).toBe(false);
    }
  });

  it('from: target skips target #0 with 0 detonatable stacks (0 damage) without consuming onceKey, then caches bonus across #1 and #2', () => {
    const state = buildSwitchScenario(baseBattle, {
      benchOverride: {
        hp: 300,
        maxHp: 300,
        skillIds: [TARGET_DETONATE_WEAK_PASSIVE.id, 'basic_strike'],
      },
      enemiesOverride: [
        { uid: 'r129_2_foe_0', row: 'front', hp: 300, statuses: [] },
        {
          uid: 'r129_2_foe_1',
          row: 'back',
          hp: 300,
          statuses: [{ id: 'echo', stacks: 1, duration: -1 }],
        },
        {
          uid: 'r129_2_foe_2',
          row: 'back',
          hp: 300,
          statuses: [{ id: 'echo', stacks: 1, duration: -1 }],
        },
      ],
      relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
    });

    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');

    expect(realAfter.battle?.enemies[0]?.weakness).toBe(0);
    expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);
    expect(realAfter.battle?.enemies[2]?.weakness).toBe(4);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);
  });

  it('subsequent wave / 2nd passive trigger after onceKey consumption gets bonusW === 0 (no double-apply across waves)', () => {
    for (const mode of ['self', 'target'] as const) {
      const wave1Passive =
        mode === 'self' ? SELF_DETONATE_WEAK_PASSIVE : TARGET_DETONATE_WEAK_PASSIVE;
      const wave2Passive =
        mode === 'self'
          ? SELF_DETONATE_WEAK_SECOND_WAVE_PASSIVE
          : TARGET_DETONATE_WEAK_SECOND_WAVE_PASSIVE;

      // Wave 1 (echo): 1 + 2 = 3 weakness on both enemies, consumes onceKey.
      // Wave 2 (seal): 1 + 0 = 1 weakness on both enemies -> final weakness = 4 (NOT 5).
      const state = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: 300,
          maxHp: 300,
          statuses:
            mode === 'self'
              ? [
                  { id: 'echo', stacks: 1, duration: -1 },
                  { id: 'seal', stacks: 1, duration: -1 },
                ]
              : [],
          skillIds: [wave1Passive.id, wave2Passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            statuses:
              mode === 'target'
                ? [
                    { id: 'echo', stacks: 1, duration: -1 },
                    { id: 'seal', stacks: 1, duration: -1 },
                  ]
                : [],
          },
          {
            uid: 'r129_2_foe_1',
            statuses:
              mode === 'target'
                ? [
                    { id: 'echo', stacks: 1, duration: -1 },
                    { id: 'seal', stacks: 1, duration: -1 },
                  ]
                : [],
          },
        ],
        relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_2.id)],
      });

      const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
      const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');

      // Both enemies end at 4 weakness (3 from wave 1 + 1 from wave 2), never 5 (double-apply) or 2 (missed wave 1).
      expect(realAfter.battle?.enemies[0]?.weakness).toBe(4);
      expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);

      const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
      const forecast = vm.party[1]?.switchForecast;
      expect(forecast).toBeDefined();
      expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);

      // Also verify pre-consumed onceKey in triggeredOnceKeys yields bonusW === 0 on both enemies.
      const preConsumed = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: 300,
          maxHp: 300,
          statuses: mode === 'self' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          skillIds: [wave1Passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_1',
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
        ],
        relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_2.id)],
        triggeredOnceKeys: [`relic:${ONCE_WEAKNESS_RELIC_2.id}:0`],
      });
      const realPreConsumed = step(preConsumed, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
      const preConsumedIncoming = sumActualIncomingDamageToUnit(
        realPreConsumed,
        'r129_2_bench_unit',
      );
      expect(realPreConsumed.battle?.enemies[0]?.weakness).toBe(1);
      expect(realPreConsumed.battle?.enemies[1]?.weakness).toBe(1);

      const vmPreConsumed = projectRunStateToViewModel(preConsumed, { content: TEST_PACK });
      expect(vmPreConsumed.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(
        preConsumedIncoming,
      );
    }
  });

  it('does not waste onceKey when Wave 1 kills its only detonated target on hit, preserving onceKey for Wave 2 across surviving foes (from: self & from: target)', () => {
    for (const mode of ['self', 'target'] as const) {
      const wave1Passive =
        mode === 'self' ? SELF_DETONATE_WEAK_FRONT_PASSIVE : TARGET_DETONATE_WEAK_PASSIVE;
      const wave2Passive =
        mode === 'self'
          ? SELF_DETONATE_WEAK_SECOND_WAVE_PASSIVE
          : TARGET_DETONATE_WEAK_SECOND_WAVE_PASSIVE;

      const state = buildSwitchScenario(baseBattle, {
        benchOverride: {
          hp: 300,
          maxHp: 300,
          statuses:
            mode === 'self'
              ? [
                  { id: 'echo', stacks: 1, duration: -1 },
                  { id: 'seal', stacks: 1, duration: -1 },
                ]
              : [],
          skillIds: [wave1Passive.id, wave2Passive.id, 'basic_strike'],
        },
        enemiesOverride: [
          {
            uid: 'r129_2_foe_0',
            row: 'front',
            hp: 1,
            maxHp: 100,
            statuses: mode === 'target' ? [{ id: 'echo', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_1',
            row: 'back',
            hp: 300,
            maxHp: 300,
            statuses: mode === 'target' ? [{ id: 'seal', stacks: 1, duration: -1 }] : [],
          },
          {
            uid: 'r129_2_foe_2',
            row: 'back',
            hp: 300,
            maxHp: 300,
            statuses: mode === 'target' ? [{ id: 'seal', stacks: 1, duration: -1 }] : [],
          },
        ],
        relics: [makeActiveRelic(ONCE_WEAKNESS_RELIC_3.id)],
      });

      const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
      const actualIncoming = sumActualIncomingDamageToUnit(realAfter, 'r129_2_bench_unit');

      expect(realAfter.battle?.enemies[0]?.hp).toBe(0);
      expect(realAfter.battle?.enemies[1]?.weakness).toBe(4);
      expect(realAfter.battle?.enemies[2]?.weakness).toBe(4);

      const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
      const forecast = vm.party[1]?.switchForecast;
      expect(forecast).toBeDefined();
      expect(forecast!.estimatedIncomingDamage).toBe(actualIncoming);
    }
  });
});
