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
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label}: leaked __proto__`).not.toContain('__proto__');
}

function parseSinglePreviewDamage(effectSummary: string): number {
  const match = /^约 (\d+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected single-target damage preview, got: "${effectSummary}"`);
  }
  return Number.parseInt(match[1]!, 10);
}

function sumPlayerSideDamageToEnemy(
  after: RunState,
  partyUids: readonly string[],
  targetUid: string,
): number {
  const partySet = new Set(partyUids);
  let total = 0;
  for (const ev of after.lastEvents) {
    if (
      ev.type === 'attack_resolved' &&
      partySet.has(ev.actorUid) &&
      ev.targetUid === targetUid &&
      ev.skillId !== 'echo_discharge'
    ) {
      total += ev.damage;
    }
  }
  return total;
}

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'water',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 200,
    maxHp: overrides.maxHp ?? 200,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? species?.baseStats.atk ?? 20,
    def: overrides.def ?? species?.baseStats.def ?? 10,
    spd: overrides.spd ?? 30,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

function withSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function makeBattleRun(opts: {
  readonly members: readonly CreatureInstance[];
  readonly activeIndex: number;
  readonly enemies: readonly CreatureInstance[];
  readonly content?: ContentPack;
}): RunState {
  const content = opts.content ?? CONTENT_PACK;
  const base = createRun(20261220, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: 3,
    phase: 'battle',
    relics: [],
    lastEvents: [],
    party: {
      ...base.party,
      activeIndex: opts.activeIndex,
      members: [...opts.members],
    },
    battle: {
      encounterId: 'enc_r153_1_depth2',
      isBoss: false,
      turn: 1,
      enemies: [...opts.enemies],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLiving?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 2500,
        breakdown: {
          baseBp: 3000,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
    },
  };
}

describe('[R153-1][P1] Part 1A — Enemy on_hit damage breaking player shield triggers enemy on_break (depth-2 cascade)', () => {
  const twoHitHeavy: SkillDef = {
    id: 'test_r153_1a_two_hit',
    name: '重锋双斩',
    description: '造成两段高额伤害',
    element: 'water',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 50,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 50, hits: 2 }],
  };

  const enemyOnHitCounterDmg: SkillDef = {
    id: 'test_r153_1a_enemy_on_hit_dmg',
    name: '裂甲反击',
    description: '受击时反击攻方',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 18,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 18 }],
  };

  const enemyOnHitPierceDmg: SkillDef = {
    id: 'test_r153_1a_enemy_on_hit_pierce',
    name: '穿甲反刺',
    description: '受击时穿盾反刺攻方',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 18,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 18, pierceShield: true }],
  };

  const enemyOnBreakHugeShield: SkillDef = {
    id: 'test_r153_1a_enemy_on_break_shield',
    name: '破盾厚壁',
    description: '破盾后为自身施加60点护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'self',
    effect: 'shield',
    power: 60,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 60 }],
  };

  const enemyOnBreakWeakness: SkillDef = {
    id: 'test_r153_1a_enemy_on_break_weak',
    name: '破盾震慑',
    description: '破盾后对目标施加2层虚弱',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'enemy_active',
    effect: 'apply_status',
    power: 0,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
  };

  const enemyOnBreakChargeCostShield: SkillDef = {
    id: 'test_r153_1a_enemy_on_break_cost_shield',
    name: '蓄破厚壁',
    description: '消耗2点充能，破盾后获得40护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'self',
    effect: 'shield',
    power: 40,
    cost: { type: 'charge', amount: 2 },
    effects: [{ kind: 'shield', power: 40 }],
  };

  const enemyOnBreakLethalFinish: SkillDef = {
    id: 'test_r153_1a_enemy_on_break_finish',
    name: '破盾绝斩',
    description: '破盾后追击高额伤害',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'enemy_active',
    effect: 'damage',
    power: 40,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 40 }],
  };

  const playerOnHitCounter: SkillDef = {
    id: 'test_r153_1a_player_on_hit',
    name: '回澜反震',
    description: '受击时反击敌方',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 35,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 35 }],
  };

  const enemySelfGuard: SkillDef = {
    id: 'test_r153_1a_enemy_guard',
    name: '自守一息',
    description: '回合行动仅微幅护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'active',
    target: 'self',
    effect: 'shield',
    power: 1,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 1 }],
  };

  const pack = withSkills([
    twoHitHeavy,
    enemyOnHitCounterDmg,
    enemyOnHitPierceDmg,
    enemyOnBreakHugeShield,
    enemyOnBreakWeakness,
    enemyOnBreakChargeCostShield,
    enemyOnBreakLethalFinish,
    playerOnHitCounter,
    enemySelfGuard,
  ]);

  it('triggers enemy on_break shield gain when enemy on_hit damage breaks player shield, matching step() exact 2-hit damage', () => {
    const active = makeUnit({
      uid: 'p_1a_shield',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [twoHitHeavy.id],
    });
    const foe = makeUnit({
      uid: 'e_1a_shield',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitCounterDmg.id, enemyOnBreakHugeShield.id],
    });
    const run = makeBattleRun({ members: [active], activeIndex: 0, enemies: [foe], content: pack });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid], foe.uid);
    // Shield breaks on enemy on_hit -> enemy on_break grants +60 shield -> Hit #2 is completely blocked!
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === active.uid)).toBe(true);
    expect(actualDmg).toBeLessThan(65);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_1a_shield_break_on_break');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('does NOT fire enemy on_break when enemy on_hit damage has pierceShield: true', () => {
    const active = makeUnit({
      uid: 'p_1a_pierce',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [twoHitHeavy.id],
    });
    const foe = makeUnit({
      uid: 'e_1a_pierce',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      skillIds: [enemySelfGuard.id, enemyOnHitPierceDmg.id, enemyOnBreakHugeShield.id],
    });
    const run = makeBattleRun({ members: [active], activeIndex: 0, enemies: [foe], content: pack });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid], foe.uid);
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === active.uid)).toBe(false);
    expect(actualDmg).toBeGreaterThan(95);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_1a_pierce_no_on_break');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('triggers multiple enemy on_break passives in order and respects passive cost affordability', () => {
    const active = makeUnit({
      uid: 'p_1a_multi',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [twoHitHeavy.id],
    });
    // Enemy with charge=2: BOTH on_break weakness AND on_break charge-cost shield fire!
    const foeCharged = makeUnit({
      uid: 'e_1a_charged',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      charge: 2,
      maxCharge: 4,
      skillIds: [
        'basic_strike',
        enemyOnHitCounterDmg.id,
        enemyOnBreakWeakness.id,
        enemyOnBreakChargeCostShield.id,
      ],
    });
    const runCharged = makeBattleRun({
      members: [active],
      activeIndex: 0,
      enemies: [foeCharged],
      content: pack,
    });
    const afterCharged = step(runCharged, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualCharged = sumPlayerSideDamageToEnemy(afterCharged, [active.uid], foeCharged.uid);
    const vmCharged = projectRunStateToViewModel(runCharged, { content: pack });
    const sumCharged = vmCharged.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(sumCharged, 'r153_1a_multi_charged');
    expect(parseSinglePreviewDamage(sumCharged)).toBe(actualCharged);

    // Enemy with charge=1: ONLY on_break weakness fires; charge-cost shield (needs 2) is skipped!
    const foeLowCharge = { ...foeCharged, uid: 'e_1a_low_charge', charge: 1 };
    const runLow = makeBattleRun({
      members: [active],
      activeIndex: 0,
      enemies: [foeLowCharge],
      content: pack,
    });
    const afterLow = step(runLow, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualLow = sumPlayerSideDamageToEnemy(afterLow, [active.uid], foeLowCharge.uid);
    expect(actualLow).toBeGreaterThan(actualCharged);
    const vmLow = projectRunStateToViewModel(runLow, { content: pack });
    const sumLow = vmLow.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(sumLow, 'r153_1a_multi_low_charge');
    expect(parseSinglePreviewDamage(sumLow)).toBe(actualLow);
  });

  it('executes enemy on_break BEFORE player on_hit so a lethal enemy on_break prevents player on_hit and Hit #2', () => {
    const active = makeUnit({
      uid: 'p_1a_order',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 45,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [twoHitHeavy.id, playerOnHitCounter.id],
    });
    const bench = makeUnit({
      uid: 'p_1a_bench_alive',
      speciesId: 'seal_stele',
      row: 'back',
      hp: 180,
      maxHp: 180,
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit({
      uid: 'e_1a_order',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitCounterDmg.id, enemyOnBreakLethalFinish.id],
    });
    const run = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, bench.uid], foe.uid);
    // Enemy on_hit breaks shield & leaves active alive -> enemy on_break kills active FIRST -> neither player on_hit nor Hit #2 fires!
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === playerOnHitCounter.id,
      ),
    ).toBe(false);
    expect(
      after.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === twoHitHeavy.id,
      ).length,
    ).toBe(1);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_1a_on_break_before_on_hit');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });
});

describe('[R153-1][P1] Part 1B — Enemy on_hit strip_shield triggers enemy on_break & enforces MAX_PASSIVE_DEPTH = 2', () => {
  const twoHitStrike: SkillDef = {
    id: 'test_r153_1b_two_hit',
    name: '双段水刃',
    description: '两段水系攻击',
    element: 'water',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 45,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 45, hits: 2 }],
  };

  const stripThenDamage: SkillDef = {
    id: 'test_r153_1b_strip_then_dmg',
    name: '先剥再斩',
    description: '先破敌盾再造成两段伤害',
    element: 'water',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 45,
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'strip_shield' },
      { kind: 'damage', power: 45, hits: 2 },
    ],
  };

  const playerOnBreakStrike: SkillDef = {
    id: 'test_r153_1b_player_on_break_hit',
    name: '破盾追击',
    description: '破盾后追加一段伤害',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_break',
    target: 'enemy_active',
    effect: 'damage',
    power: 12,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 12 }],
  };

  const enemyOnHitStripActive: SkillDef = {
    id: 'test_r153_1b_enemy_strip_active',
    name: '碎壁反击',
    description: '受击时直接击碎攻方护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'strip_shield',
    power: 0,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield' }],
  };

  const enemyOnHitStripAll: SkillDef = {
    id: 'test_r153_1b_enemy_strip_all',
    name: '群壁崩解',
    description: '受击时击碎我方全队护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'strip_shield',
    power: 0,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield' }],
  };

  const enemyOnBreakFortify: SkillDef = {
    id: 'test_r153_1b_enemy_on_break_fortify',
    name: '破盾凝甲',
    description: '破盾时获得55点护盾并对目标施加1层虚弱',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'enemy_active',
    effect: 'shield',
    power: 55,
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'shield', power: 55 },
      { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
    ],
  };

  const pack = withSkills([
    twoHitStrike,
    stripThenDamage,
    playerOnBreakStrike,
    enemyOnHitStripActive,
    enemyOnHitStripAll,
    enemyOnBreakFortify,
  ]);

  it('triggers enemy on_break when enemy on_hit strip_shield breaks active player shield', () => {
    const active = makeUnit({
      uid: 'p_1b_strip',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 20,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [twoHitStrike.id],
    });
    const foe = makeUnit({
      uid: 'e_1b_strip',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitStripActive.id, enemyOnBreakFortify.id],
    });
    const run = makeBattleRun({ members: [active], activeIndex: 0, enemies: [foe], content: pack });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid], foe.uid);
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === active.uid)).toBe(true);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_1b_strip_shield_on_break');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('triggers enemy on_break when enemy on_hit enemy_all strip_shield breaks living bench ally shield', () => {
    const active = makeUnit({
      uid: 'p_1b_active_noshield',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [twoHitStrike.id],
    });
    const bench = makeUnit({
      uid: 'p_1b_bench_shielded',
      speciesId: 'seal_stele',
      row: 'back',
      hp: 180,
      maxHp: 180,
      shield: 15,
      skillIds: ['basic_strike'],
    });
    const foe = makeUnit({
      uid: 'e_1b_strip_all',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitStripAll.id, enemyOnBreakFortify.id],
    });
    const run = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, bench.uid], foe.uid);
    // Bench ally's shield breaks -> enemy on_break grants +55 shield (and applies weakness to bench, NOT active) -> Hit #2 blocked by +55 shield!
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bench.uid)).toBe(true);
    expect(after.party.members[0]!.weakness).toBe(0);
    expect(after.party.members[1]!.weakness).toBe(1);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_1b_strip_all_bench_on_break');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('respects MAX_PASSIVE_DEPTH = 2: depth-2 enemy on_hit breaking player shield does NOT cascade to depth-3 enemy on_break', () => {
    const active = makeUnit({
      uid: 'p_1b_depth2',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 20,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [stripThenDamage.id, playerOnBreakStrike.id],
    });
    const foe = makeUnit({
      uid: 'e_1b_depth2',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 260,
      maxHp: 260,
      shield: 10,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitStripActive.id, enemyOnBreakFortify.id],
    });
    const run = makeBattleRun({ members: [active], activeIndex: 0, enemies: [foe], content: pack });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid], foe.uid);
    // Depth 0 strip_shield breaks foe shield -> Depth 1 player on_break damages foe -> Depth 2 enemy on_hit strips player shield
    // -> Depth 3 enemy on_break MUST NOT FIRE! So subsequent 2-hit damage lands with NO +55 enemy shield and NO weakness!
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === active.uid)).toBe(true);
    expect(after.party.members[0]!.weakness).toBe(0);
    expect(actualDmg).toBeGreaterThan(100);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_1b_depth2_cap');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });
});

describe('[R153-1][P1] Part 2A — Enemy on_hit enemy_all damage hits living bench allies & triggers bench on_hit counters', () => {
  const activeTwoHitWithRider: SkillDef = {
    id: 'test_r153_2a_active_two_hit',
    name: '叠浪双袭',
    description: '两段水击后挂2层蚀',
    element: 'water',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 48,
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'damage', power: 48, hits: 2 },
      { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
    ],
  };

  const activeSingleHitWithRider: SkillDef = {
    id: 'test_r153_2a_active_single',
    name: '沧澜重击',
    description: '造成高额单段伤害后挂2层蚀',
    element: 'earth',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 120,
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'damage', power: 120 },
      { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 2 },
    ],
  };

  const enemyOnHitAoeDmg: SkillDef = {
    id: 'test_r153_2a_enemy_aoe_dmg',
    name: '震岳群反',
    description: '受击时反震敌方全队',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'damage',
    power: 20,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 20 }],
  };

  const enemyOnHitAoeTwoHits: SkillDef = {
    id: 'test_r153_2a_enemy_aoe_2hit',
    name: '连震群反',
    description: '受击时对敌方全队连震两段',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'damage',
    power: 16,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 16, hits: 2 }],
  };

  const benchOnHitHeavyStrike: SkillDef = {
    id: 'test_r153_2a_bench_heavy',
    name: '烬刃援反',
    description: '受击时对攻方施以重创',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 120,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 120 }],
  };

  const benchOnHitCorrodeVuln: SkillDef = {
    id: 'test_r153_2a_bench_debuff',
    name: '蚀裂援反',
    description: '受击时对攻方施加蚀与易伤并反击',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 24,
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'apply_status', target: 'target', statusId: 'corrode', stacks: 3 },
      { kind: 'apply_status', target: 'target', statusId: 'vulnerable', stacks: 2 },
      { kind: 'damage', power: 24 },
    ],
  };

  const pack = withSkills([
    activeTwoHitWithRider,
    activeSingleHitWithRider,
    enemyOnHitAoeDmg,
    enemyOnHitAoeTwoHits,
    benchOnHitHeavyStrike,
    benchOnHitCorrodeVuln,
  ]);

  it('triggers living bench ally on_hit counter on enemy_all damage, matching step() exact total damage and lethal state', () => {
    const active = makeUnit({
      uid: 'p0_2a_active',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 30,
      def: 10,
      spd: 30,
      skillIds: [activeSingleHitWithRider.id],
    });
    const bench = makeUnit({
      uid: 'p1_2a_bench',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 180,
      maxHp: 180,
      atk: 30,
      def: 10,
      spd: 20,
      skillIds: ['basic_strike', benchOnHitHeavyStrike.id],
    });
    const foe = makeUnit({
      uid: 'e_2a_lethal',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      hp: 222,
      maxHp: 300,
      shield: 0,
      atk: 24,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitAoeDmg.id],
    });
    const run = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, bench.uid], foe.uid);
    // Bench Ember unit took enemy_all damage (boosting Ember missing-health bonus!) and countered for lethal!
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === bench.uid && ev.skillId === benchOnHitHeavyStrike.id,
      ),
    ).toBe(true);

    // Also test non-overkill enemy so exact raw damage === exact step() HP damage
    const foeTank = { ...foe, uid: 'e_2a_tank', hp: 400, maxHp: 400 };
    const runTank = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foeTank],
      content: pack,
    });
    const afterTank = step(runTank, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualTankDmg = sumPlayerSideDamageToEnemy(afterTank, [active.uid, bench.uid], foeTank.uid);
    expect(actualTankDmg).toBeGreaterThan(200);

    const vmTank = projectRunStateToViewModel(runTank, { content: pack });
    const summaryTank = vmTank.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summaryTank, 'r153_2a_bench_counter_exact');
    expect(parseSinglePreviewDamage(summaryTank)).toBe(actualTankDmg);

    // On lethal enemy (hp <= actualTankDmg), post-hit +2 蚀 rider must NOT appear because enemy died!
    const foeExactLethal = { ...foe, uid: 'e_2a_exact_lethal', hp: actualTankDmg, maxHp: 400 };
    const runLethal = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foeExactLethal],
      content: pack,
    });
    const afterLethal = step(runLethal, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterLethal.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.uid === foeExactLethal.uid)).toBe(true);
    expect(
      afterLethal.lastEvents.some(
        (ev) => ev.type === 'status_applied' && ev.targetUid === foeExactLethal.uid && ev.statusId === 'corrode',
      ),
    ).toBe(false);
    const summaryLethal = projectRunStateToViewModel(runLethal, { content: pack })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summaryLethal, 'r153_2a_bench_lethal_no_rider');
    expect(parseSinglePreviewDamage(summaryLethal)).toBe(actualTankDmg);
    expect(summaryLethal).not.toContain('+2 蚀');
    expect(actualDmg).toBeGreaterThan(0);
  });

  it('respects back-row 6000 bp mitigation on enemy_all bench hits, party order (activeIndex=1), debuff amplification, and per-member on_hit dedupe', () => {
    // Subcase 1: bench is in back row, active is in front row.
    // Enemy on_hit power 20 vs back-row bench (def 10, rowBp 6000) deals 17 dmg; front-row would deal 28 dmg.
    // Giving bench shield=18 blocks ALL back-row damage (0 health loss -> bench on_hit MUST NOT fire!).
    const activeFront = makeUnit({
      uid: 'p1_2a_front',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [activeTwoHitWithRider.id],
    });
    const benchBackShielded = makeUnit({
      uid: 'p0_2a_back_shielded',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'corrode',
      row: 'back',
      hp: 180,
      maxHp: 180,
      shield: 18,
      atk: 26,
      def: 10,
      spd: 20,
      skillIds: ['basic_strike', benchOnHitCorrodeVuln.id],
    });
    const foe = makeUnit({
      uid: 'e_2a_rowbp',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 400,
      maxHp: 400,
      shield: 0,
      atk: 24,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyOnHitAoeDmg.id],
    });
    const runBackBlocked = makeBattleRun({
      members: [benchBackShielded, activeFront],
      activeIndex: 1,
      enemies: [foe],
      content: pack,
    });
    const afterBackBlocked = step(
      runBackBlocked,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );
    expect(
      afterBackBlocked.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === benchBackShielded.uid,
      ),
    ).toBe(false);
    const actualBackBlocked = sumPlayerSideDamageToEnemy(
      afterBackBlocked,
      [benchBackShielded.uid, activeFront.uid],
      foe.uid,
    );
    const sumBackBlocked = projectRunStateToViewModel(runBackBlocked, { content: pack })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(sumBackBlocked, 'r153_2a_back_row_blocked');
    expect(parseSinglePreviewDamage(sumBackBlocked)).toBe(actualBackBlocked);

    // Subcase 2: bench (index 0, no shield) takes 2-hit enemy_all damage -> bench on_hit fires ONCE (deduped!),
    // applies +3 corrode & +2 vulnerable to foe -> Hit #2 of activeFront deals amplified damage!
    const benchUnshielded = { ...benchBackShielded, uid: 'p0_2a_back_open', shield: 0 };
    const foe2Hit = {
      ...foe,
      uid: 'e_2a_2hit',
      skillIds: ['basic_strike', enemyOnHitAoeTwoHits.id],
    };
    const runOpen = makeBattleRun({
      members: [benchUnshielded, activeFront],
      activeIndex: 1,
      enemies: [foe2Hit],
      content: pack,
    });
    const afterOpen = step(runOpen, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const benchCounterEvents = afterOpen.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === benchUnshielded.uid,
    );
    expect(benchCounterEvents.length).toBe(1);
    const actualOpen = sumPlayerSideDamageToEnemy(
      afterOpen,
      [benchUnshielded.uid, activeFront.uid],
      foe2Hit.uid,
    );
    expect(actualOpen).toBeGreaterThan(actualBackBlocked);

    const sumOpen = projectRunStateToViewModel(runOpen, { content: pack })
      .battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(sumOpen, 'r153_2a_bench_debuff_and_dedupe');
    expect(parseSinglePreviewDamage(sumOpen)).toBe(actualOpen);
  });
});

describe('[R153-1][P1] Part 2B — Enemy on_hit enemy_all non-shield detonate_status (from: self & target) hits bench & cascades', () => {
  const activeTwoHit: SkillDef = {
    id: 'test_r153_2b_two_hit',
    name: '双流击',
    description: '两段水伤',
    element: 'water',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 44,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 44, hits: 2 }],
  };

  const enemyDetSelfAoeWeak: SkillDef = {
    id: 'test_r153_2b_det_self_aoe',
    name: '自爆群衰',
    description: '受击引爆自身烬层冲击全队并施虚弱',
    element: 'fire',
    clan: 'ember',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'damage',
    power: 10,
    cost: { type: 'none', amount: 0 },
    effects: [
      {
        kind: 'detonate_status',
        from: 'self',
        statusId: 'ember',
        consumeAll: true,
        powerPerStack: 14,
        bonusEffect: 'weakness',
      },
    ],
  };

  const enemyDetTargetAoeWeak: SkillDef = {
    id: 'test_r153_2b_det_target_aoe',
    name: '群蚀引爆',
    description: '受击引爆我方全队蚀层造成伤害并施虚弱',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'damage',
    power: 10,
    cost: { type: 'none', amount: 0 },
    effects: [
      {
        kind: 'detonate_status',
        from: 'target',
        statusId: 'corrode',
        consumeAll: true,
        powerPerStack: 14,
        bonusEffect: 'weakness',
      },
    ],
  };

  const enemyDetPendingEchoSelfAoe: SkillDef = {
    id: 'test_r153_2b_det_pending_echo',
    name: '余鸣震爆',
    description: '受击引爆自身余鸣层冲击全队',
    element: 'water',
    clan: 'echo',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'damage',
    power: 10,
    cost: { type: 'none', amount: 0 },
    effects: [
      {
        kind: 'detonate_status',
        from: 'self',
        statusId: 'pending_echo',
        consumeAll: true,
        powerPerStack: 1,
        bonusEffect: 'damage',
      },
    ],
  };

  const enemyOnBreakShield35: SkillDef = {
    id: 'test_r153_2b_on_break_shield35',
    name: '破盾凝壁',
    description: '破盾后为自身施加35点护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'self',
    effect: 'shield',
    power: 35,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 35 }],
  };

  const benchCounterDmg: SkillDef = {
    id: 'test_r153_2b_bench_counter',
    name: '后阵回击',
    description: '受击时反击敌方',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 60,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 60 }],
  };

  const pack = withSkills([
    activeTwoHit,
    enemyDetSelfAoeWeak,
    enemyDetTargetAoeWeak,
    enemyDetPendingEchoSelfAoe,
    enemyOnBreakShield35,
    benchCounterDmg,
  ]);

  it('from: self + enemy_all detonate_status hits living bench ally, breaks bench shield (-> enemy on_break), and fires bench on_hit matching step()', () => {
    const active = makeUnit({
      uid: 'p0_2b_self',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [activeTwoHit.id],
    });
    const bench = makeUnit({
      uid: 'p1_2b_self',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 180,
      maxHp: 180,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 20,
      skillIds: ['basic_strike', benchCounterDmg.id],
    });
    const foe = makeUnit({
      uid: 'e_2b_self',
      speciesId: 'ember_candle',
      element: 'water',
      clan: 'ember',
      hp: 400,
      maxHp: 400,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      statuses: [{ id: 'ember', stacks: 2, duration: 2 }],
      skillIds: ['basic_strike', enemyDetSelfAoeWeak.id, enemyOnBreakShield35.id],
    });
    const run = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, bench.uid], foe.uid);
    // Both bench shield_broken (triggering enemy +35 shield) AND bench on_hit counter fire!
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bench.uid)).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === bench.uid && ev.skillId === benchCounterDmg.id,
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_2b_det_self_aoe');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('from: target + enemy_all detonate_status detonates bench stacks, breaks bench shield (-> enemy on_break), and fires bench on_hit matching step()', () => {
    const active = makeUnit({
      uid: 'p0_2b_target',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 30,
      statuses: [],
      skillIds: [activeTwoHit.id],
    });
    const bench = makeUnit({
      uid: 'p1_2b_target',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 180,
      maxHp: 180,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 20,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
      skillIds: ['basic_strike', benchCounterDmg.id],
    });
    const foe = makeUnit({
      uid: 'e_2b_target',
      speciesId: 'corrode_salt',
      element: 'water',
      clan: 'corrode',
      hp: 400,
      maxHp: 400,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyDetTargetAoeWeak.id, enemyOnBreakShield35.id],
    });
    const run = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, bench.uid], foe.uid);
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bench.uid)).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === bench.uid && ev.skillId === benchCounterDmg.id,
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_2b_det_target_aoe');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('preserves pending_echo stacks > 99 (up to 1_000_000 cap) on enemy detonate_status matching step()', () => {
    // Bench has shield=105; pending_echo=140 deals > 105 (breaking bench shield & killing/damaging bench),
    // whereas truncating pending_echo to 99 would deal < 105 and fail to break bench shield!
    const active = makeUnit({
      uid: 'p0_2b_echo',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 30,
      skillIds: [activeTwoHit.id],
    });
    const bench = makeUnit({
      uid: 'p1_2b_echo',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 105,
      atk: 26,
      def: 10,
      spd: 20,
      skillIds: ['basic_strike', benchCounterDmg.id],
    });
    const foe = makeUnit({
      uid: 'e_2b_echo',
      speciesId: 'echo_tide',
      element: 'water',
      clan: 'echo',
      hp: 400,
      maxHp: 400,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      statuses: [{ id: 'pending_echo', stacks: 140, duration: 1 }],
      skillIds: ['basic_strike', enemyDetPendingEchoSelfAoe.id, enemyOnBreakShield35.id],
    });
    const run = makeBattleRun({
      members: [active, bench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, bench.uid], foe.uid);
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bench.uid)).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === bench.uid && ev.skillId === benchCounterDmg.id,
      ),
    ).toBe(true);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_2b_pending_echo_cap');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });
});

describe('[R153-1][P1] Boundary & hostile input hardening (dead bench, sparse 10M partyMembers, revoked/throwing Proxy)', () => {
  const activeTwoHit: SkillDef = {
    id: 'test_r153_bnd_two_hit',
    name: '双段试锋',
    description: '两段水系攻击',
    element: 'water',
    clan: 'corrode',
    trigger: 'active',
    target: 'enemy_active',
    effect: 'damage',
    power: 40,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 40, hits: 2 }],
  };

  const enemyAoeHit: SkillDef = {
    id: 'test_r153_bnd_enemy_aoe',
    name: '群震反击',
    description: '受击时群伤并破盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'enemy_all',
    effect: 'damage',
    power: 20,
    cost: { type: 'none', amount: 0 },
    effects: [
      { kind: 'damage', power: 20 },
      { kind: 'strip_shield' },
    ],
  };

  const enemyOnBreakShield: SkillDef = {
    id: 'test_r153_bnd_enemy_break',
    name: '破盾固壁',
    description: '破盾时获30护盾',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'self',
    effect: 'shield',
    power: 30,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 30 }],
  };

  const benchCounter: SkillDef = {
    id: 'test_r153_bnd_bench_counter',
    name: '替补反击',
    description: '受击时反击敌方',
    element: 'water',
    clan: 'corrode',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'damage',
    power: 55,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 55 }],
  };

  const pack = withSkills([activeTwoHit, enemyAoeHit, enemyOnBreakShield, benchCounter]);

  it('skips dead bench ally (hp=0) on enemy_all damage & strip_shield (no bench on_hit, no enemy on_break)', () => {
    const active = makeUnit({
      uid: 'p0_bnd_alive',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      skillIds: [activeTwoHit.id],
    });
    const deadBench = makeUnit({
      uid: 'p1_bnd_dead',
      speciesId: 'corrode_moss',
      hp: 0,
      maxHp: 180,
      shield: 15,
      atk: 26,
      def: 10,
      skillIds: ['basic_strike', benchCounter.id],
    });
    const foe = makeUnit({
      uid: 'e_bnd_dead_bench',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyAoeHit.id, enemyOnBreakShield.id],
    });
    const run = makeBattleRun({
      members: [active, deadBench],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });

    const after = step(run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    const actualDmg = sumPlayerSideDamageToEnemy(after, [active.uid, deadBench.uid], foe.uid);
    expect(after.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(false);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === deadBench.uid,
      ),
    ).toBe(false);

    const vm = projectRunStateToViewModel(run, { content: pack });
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_bnd_dead_bench');
    expect(parseSinglePreviewDamage(summary)).toBe(actualDmg);
  });

  it('survives revoked Proxy, throwing getters on bench fields, and 10_000_000 sparse partyMembers without throwing or hanging', () => {
    const active = makeUnit({
      uid: 'p0_bnd_hostile',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      skillIds: [activeTwoHit.id],
    });
    const foe = makeUnit({
      uid: 'e_bnd_hostile',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike', enemyAoeHit.id, enemyOnBreakShield.id],
    });

    const revocable = Proxy.revocable(
      makeUnit({ uid: 'p1_revoked', speciesId: 'corrode_moss', hp: 100 }),
      {},
    );
    revocable.revoke();

    const throwingBench = new Proxy(
      makeUnit({
        uid: 'p2_throwing',
        speciesId: 'corrode_moss',
        hp: 120,
        maxHp: 120,
        shield: 5,
        skillIds: [benchCounter.id],
      }),
      {
        get(target, prop, receiver) {
          if (
            prop === 'def' ||
            prop === 'element' ||
            prop === 'row' ||
            prop === 'shield' ||
            prop === 'skillIds' ||
            prop === 'statuses' ||
            prop === 'affixes'
          ) {
            throw new Error(`hostile-getter-${String(prop)}`);
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );

    const throwingHpBench = new Proxy(
      makeUnit({ uid: 'p3_throwing_hp', speciesId: 'corrode_moss', hp: 100 }),
      {
        get(target, prop, receiver) {
          if (prop === 'hp') {
            throw new Error('hostile-getter-hp');
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );

    const sparseMembers: CreatureInstance[] = [];
    sparseMembers.length = 10_000_000;
    sparseMembers[0] = active;
    sparseMembers[1] = revocable.proxy;
    sparseMembers[2] = throwingBench;
    sparseMembers[3] = throwingHpBench;

    const baseRun = makeBattleRun({
      members: [active],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });
    const hostileRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: sparseMembers,
      },
    };

    const t0 = performance.now();
    const vm = projectRunStateToViewModel(hostileRun, { content: pack });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(200);
    const summary = vm.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    assertCleanPlayerCopy(summary, 'r153_bnd_hostile_sparse');
    expect(parseSinglePreviewDamage(summary)).toBeGreaterThan(0);
  });
});

describe('Round-2 Audit [P1-1]..[P1-4] & [P2-1] closure (e1cc40d2 R1 findings)', () => {
  it('[P1-1] switch-out pending_echo depth-1 on_break blocks illegal depth-3 enemy on_break heal matching step()', () => {
    const p0OnBreakDmg: SkillDef = {
      id: 'test_r153_r2_p0_on_break',
      name: '破盾震击',
      description: '破盾后追加伤害',
      element: 'water',
      clan: 'echo',
      trigger: 'on_break',
      target: 'enemy_active',
      effect: 'damage',
      power: 30,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 30 }],
    };
    const p1WeakStrike: SkillDef = {
      id: 'test_r153_r2_p1_weak_strike',
      name: '弱击',
      description: '伤害并施加2层虚弱',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 50,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 50 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
      ],
    };
    const enemyStripOnHit: SkillDef = {
      id: 'test_r153_r2_e0_on_hit_strip',
      name: '卸盾反制',
      description: '受击时削减攻方护盾',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 30,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield', power: 30 }],
    };
    const enemyHealOnBreak: SkillDef = {
      id: 'test_r153_r2_e0_on_break_heal',
      name: '破盾愈体',
      description: '破盾后恢复80气血',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_break',
      target: 'self',
      effect: 'heal',
      power: 80,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'heal', power: 80 }],
    };
    const enemyPassiveGuard: SkillDef = {
      id: 'test_r153_r2_e0_guard',
      name: '静守',
      description: '仅获1点护盾',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 1 }],
    };
    const pack = withSkills([
      p0OnBreakDmg,
      p1WeakStrike,
      enemyStripOnHit,
      enemyHealOnBreak,
      enemyPassiveGuard,
    ]);

    const p0 = makeUnit({
      uid: 'p0_r2_p11',
      speciesId: 'echo_eave',
      element: 'water',
      clan: 'echo',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 5,
      atk: 26,
      def: 10,
      spd: 25,
      statuses: [{ id: 'pending_echo', stacks: 20, duration: 2 }],
      skillIds: [enemyPassiveGuard.id, p0OnBreakDmg.id],
    });
    const p1 = makeUnit({
      uid: 'p1_r2_p11',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 25,
      skillIds: [p1WeakStrike.id],
    });
    const foe = makeUnit({
      uid: 'e0_r2_p11',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'front',
      hp: 60,
      maxHp: 200,
      shield: 10,
      atk: 16,
      def: 10,
      spd: 5,
      skillIds: [enemyPassiveGuard.id, enemyStripOnHit.id, enemyHealOnBreak.id],
    });
    const run = makeBattleRun({
      members: [p0, p1],
      activeIndex: 0,
      enemies: [foe],
      content: pack,
    });
    // Ensure foe is not already pacted in codex so pactSetupHint evaluates switch candidate
    const unpactedRun: RunState = {
      ...run,
      codex: { ...run.codex, entries: {} },
    };

    // Real step(): switch_active(1) discharges pending_echo -> breaks foe shield -> p0 on_break (depth 1)
    // -> e0 on_hit strip_shield (depth 2) breaks p0 shield -> depth-3 e0 on_break heal BLOCKED!
    // Then p1 casts 弱击 and kills foe -> phase returns to 'explore' (cannot set up pact!).
    const afterSwitch = step(unpactedRun, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.battle!.enemies[0]!.hp).toBeLessThan(35);
    const afterCast = step(afterSwitch, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(afterCast.phase).toBe('explore');

    const vm = projectRunStateToViewModel(unpactedRun, { content: pack });
    expect(vm.battle!.binding!.pactSetupHint).toBeNull();
  });

  it('[P1-2] computePactSetupHint passes post-switch row-synced simParty (no dead outgoing ally or stale front-row on_hit false pactSetupHint)', () => {
    const allyGuard: SkillDef = {
      id: 'test_r153_r2_p12_guard',
      name: '静守微壁',
      description: '获1盾',
      element: 'water',
      clan: 'echo',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 1 }],
    };
    const p0OnHitWeak3: SkillDef = {
      id: 'test_r153_r2_p12_on_hit_weak3',
      name: '受击施弱',
      description: '受击时对敌施加3层虚弱',
      element: 'water',
      clan: 'echo',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 3 }],
    };
    const p1FlatStrike: SkillDef = {
      id: 'test_r153_r2_p12_flat',
      name: '平击',
      description: '普通攻击',
      element: 'water',
      clan: 'echo',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 20,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 20 }],
    };
    const enemyAoe8: SkillDef = {
      id: 'test_r153_r2_p12_aoe8',
      name: '全体震反',
      description: '受击时全体反击',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 8 }],
    };
    const enemyAoe16: SkillDef = {
      ...enemyAoe8,
      id: 'test_r153_r2_p12_aoe16',
      element: 'water',
      power: 16,
      effects: [{ kind: 'damage', power: 16 }],
    };
    const pack = withSkills([allyGuard, p0OnHitWeak3, p1FlatStrike, enemyAoe8, enemyAoe16]);

    // Repro 2A: outgoing p0 dies to corrode EOT during switch turn -> cannot counter-apply weakness on next turn!
    const p0Dying = makeUnit({
      uid: 'p0_r2_2a',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 20,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 20,
      statuses: [{ id: 'corrode', stacks: 10, duration: 3 }],
      skillIds: [allyGuard.id, p0OnHitWeak3.id],
    });
    const p1A = makeUnit({
      uid: 'p1_r2_2a',
      speciesId: 'echo_eave',
      element: 'water',
      clan: 'echo',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 20,
      skillIds: [p1FlatStrike.id],
    });
    const foeA = makeUnit({
      uid: 'e0_r2_2a',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: [allyGuard.id, enemyAoe8.id],
    });
    const base2A = makeBattleRun({ members: [p0Dying, p1A], activeIndex: 0, enemies: [foeA], content: pack });
    const run2A: RunState = {
      ...base2A,
      codex: { ...base2A.codex, entries: {} },
    };
    const sw2A = step(run2A, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(sw2A.party.members[0]!.hp).toBe(0);
    const cast2A = step(sw2A, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(cast2A.battle!.enemies[0]!.weakness).toBe(0);
    expect(projectRunStateToViewModel(run2A, { content: pack }).battle!.binding!.pactSetupHint).toBeNull();

    // Repro 2B: outgoing p0 moves from 'front' -> 'back' (6000 bp mitigation), so shield=14 absorbs enemyAoe16 completely!
    const p0BackShield = makeUnit({
      uid: 'p0_r2_2b',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 14,
      atk: 20,
      def: 10,
      spd: 20,
      skillIds: [allyGuard.id, p0OnHitWeak3.id],
    });
    const foeB = makeUnit({
      uid: 'e0_r2_2b',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'front',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 5,
      skillIds: [allyGuard.id, enemyAoe16.id],
    });
    const base2B = makeBattleRun({ members: [p0BackShield, p1A], activeIndex: 0, enemies: [foeB], content: pack });
    const run2B: RunState = {
      ...base2B,
      codex: { ...base2B.codex, entries: {} },
    };
    const sw2B = step(run2B, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(sw2B.party.members[0]!.row).toBe('back');
    const cast2B = step(sw2B, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(cast2B.battle!.enemies[0]!.weakness).toBe(0);
    expect(projectRunStateToViewModel(run2B, { content: pack }).battle!.binding!.pactSetupHint).toBeNull();
  });

  it('[P1-3] simulateUnitPassivesForTrigger threads row-synced partyMembers so on_enter -> enemy enemy_all on_hit -> bench on_hit KO suppresses false pactSetupHint', () => {
    const allyGuard: SkillDef = {
      id: 'test_r153_r2_p13_guard',
      name: '静守',
      description: '获1盾',
      element: 'water',
      clan: 'ember',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 1,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'shield', power: 1 }],
    };
    const p0MassiveOnHit: SkillDef = {
      id: 'test_r153_r2_p13_p0_on_hit',
      name: '烈焰绝反',
      description: '受击时高额反击',
      element: 'fire',
      clan: 'ember',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 250,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 250 }],
    };
    const p1OnEnterDmg: SkillDef = {
      id: 'test_r153_r2_p13_p1_on_enter',
      name: '入场突袭',
      description: '入场打击敌方',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 25,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 25 }],
    };
    const p1ApplyWeak: SkillDef = {
      id: 'test_r153_r2_p13_p1_weak',
      name: '施弱',
      description: '施加2层虚弱',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 }],
    };
    const enemyAoe18: SkillDef = {
      id: 'test_r153_r2_p13_e0_aoe',
      name: '全场反浪',
      description: '受击时全体反击',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 18,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 18 }],
    };
    const pack = withSkills([allyGuard, p0MassiveOnHit, p1OnEnterDmg, p1ApplyWeak, enemyAoe18]);

    const p0 = makeUnit({
      uid: 'p0_r2_p13',
      speciesId: 'ember_candle',
      element: 'fire',
      clan: 'ember',
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 30,
      def: 10,
      spd: 20,
      skillIds: [allyGuard.id, p0MassiveOnHit.id],
    });
    const p1 = makeUnit({
      uid: 'p1_r2_p13',
      speciesId: 'corrode_moss',
      element: 'water',
      clan: 'corrode',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 26,
      def: 10,
      spd: 20,
      skillIds: [p1ApplyWeak.id, p1OnEnterDmg.id],
    });
    const foe = makeUnit({
      uid: 'e0_r2_p13',
      speciesId: 'seal_stele',
      element: 'water',
      clan: 'seal',
      row: 'front',
      hp: 150,
      maxHp: 300,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      skillIds: [allyGuard.id, enemyAoe18.id],
    });
    const base13 = makeBattleRun({ members: [p0, p1], activeIndex: 0, enemies: [foe], content: pack });
    const run: RunState = {
      ...base13,
      codex: { ...base13.codex, entries: {} },
    };

    // Real step(): switch_active(1) fires p1 on_enter -> e0 on_hit enemy_all -> bench p0 on_hit KOs e0!
    const afterSwitch = step(run, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(afterSwitch.phase).toBe('explore');

    const vm = projectRunStateToViewModel(run, { content: pack });
    expect(vm.battle!.binding!.pactSetupHint).toBeNull();
  });

  it('[P1-4] survives throwing party.members.length Proxy and hostile bench on_hit SkillDef Proxy without crashing', () => {
    const enemyAoe: SkillDef = {
      id: 'test_r153_r2_p14_aoe',
      name: '全反',
      description: '全体反击',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const activeStrike: SkillDef = {
      id: 'test_r153_r2_p14_strike',
      name: '正击',
      description: '攻击',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 30,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 30 }],
    };
    const hostileBenchSkill = new Proxy(
      {
        id: 'test_r153_r2_p14_hostile_bench_sk',
        name: '坏损反技',
        description: '测试',
        element: 'water',
        clan: 'corrode',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 30,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 30 }],
      } as SkillDef,
      {
        get(target, prop, receiver) {
          if (prop === 'effects' || prop === 'cost') {
            throw new Error(`BOOM_${String(prop)}`);
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const pack = withSkills([enemyAoe, activeStrike, hostileBenchSkill]);
    const active = makeUnit({
      uid: 'p0_r2_p14',
      speciesId: 'corrode_moss',
      hp: 200,
      maxHp: 200,
      skillIds: [activeStrike.id],
    });
    const bench = makeUnit({
      uid: 'p1_r2_p14',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 200,
      maxHp: 200,
      skillIds: [hostileBenchSkill.id],
    });
    const foe = makeUnit({
      uid: 'e0_r2_p14',
      speciesId: 'seal_stele',
      hp: 240,
      maxHp: 240,
      skillIds: ['basic_strike', enemyAoe.id],
    });
    const baseRun = makeBattleRun({ members: [active, bench], activeIndex: 0, enemies: [foe], content: pack });

    // 4a. Throwing party.members.length Proxy MUST NOT crash projectRunStateToViewModel
    const throwingLengthMembers = new Proxy([active, bench], {
      get(target, prop, receiver) {
        if (prop === 'length') {
          throw new Error('BOOM_LENGTH');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      projectRunStateToViewModel(
        { ...baseRun, party: { ...baseRun.party, members: throwingLengthMembers } },
        { content: pack },
      ),
    ).not.toThrow();

    // 4b. Hostile bench on_hit SkillDef Proxy MUST NOT crash computePactSetupHint or triggerSimBenchPlayerOnHit
    expect(() =>
      projectRunStateToViewModel({ ...baseRun, codex: { ...baseRun.codex, entries: {} } }, { content: pack }),
    ).not.toThrow();
  });

  it('[P2-1] getBenchMemberSimCharge does not clamp negative finite bench charge up to 0 for charge: 0 passive gates', () => {
    const activeStrike: SkillDef = {
      id: 'test_r153_r2_p21_strike',
      name: '正击',
      description: '攻击',
      element: 'water',
      clan: 'corrode',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 30,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 30 }],
    };
    const enemyAoe: SkillDef = {
      id: 'test_r153_r2_p21_aoe',
      name: '全反',
      description: '全体反击',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 16,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 16 }],
    };
    const benchCharge0Counter: SkillDef = {
      id: 'test_r153_r2_p21_bench_ch0',
      name: '零能反击',
      description: '需0能触发高伤反击',
      element: 'water',
      clan: 'corrode',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 60,
      cost: { type: 'charge', amount: 0 },
      effects: [{ kind: 'damage', power: 60 }],
    };
    const pack = withSkills([activeStrike, enemyAoe, benchCharge0Counter]);
    const active = makeUnit({
      uid: 'p0_r2_p21',
      speciesId: 'corrode_moss',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      skillIds: [activeStrike.id],
    });
    const benchZero = makeUnit({
      uid: 'p1_r2_p21',
      speciesId: 'echo_eave',
      row: 'back',
      hp: 200,
      maxHp: 200,
      atk: 24,
      def: 10,
      charge: 0,
      skillIds: [benchCharge0Counter.id],
    });
    const benchNeg = { ...benchZero, charge: -5 };
    const foe = makeUnit({
      uid: 'e0_r2_p21',
      speciesId: 'seal_stele',
      hp: 300,
      maxHp: 300,
      atk: 20,
      def: 10,
      skillIds: ['basic_strike', enemyAoe.id],
    });

    const vmZero = projectRunStateToViewModel(
      makeBattleRun({ members: [active, benchZero], activeIndex: 0, enemies: [foe], content: pack }),
      { content: pack },
    );
    const vmNeg = projectRunStateToViewModel(
      makeBattleRun({ members: [active, benchNeg], activeIndex: 0, enemies: [foe], content: pack }),
      { content: pack },
    );
    const dmgZero = parseSinglePreviewDamage(vmZero.battle!.activeSkills![0]!.impactPreview!.effectSummary);
    const dmgNeg = parseSinglePreviewDamage(vmNeg.battle!.activeSkills![0]!.impactPreview!.effectSummary);
    // charge = 0 satisfies charge: 0 (fires 60-power counter); negative finite charge (-5) fails -5 >= 0 (no counter)
    expect(dmgZero).toBeGreaterThan(dmgNeg);
  });
});
